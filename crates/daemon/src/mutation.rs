mod command;
mod diff;
mod history;

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::{Arc, Mutex};

use exponential_core::{Command, CommandName, NodeId};
use exponential_index::{VaultConfig, discover_org_files};
use exponential_org::{
    BatchWrite, Edit, EditError, EditTarget, FileRevision, RecordedMove, WriteCoordinator,
    WriteError, WriterGuard, count_id_occurrences, edit, is_syncthing_conflict_copy, read_revision,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::changes::{unavailable, validate_label};
use crate::{ChangeFeed, MethodRegistry, RegistryError, RpcError};
use exponential_retry::{Claim, RetryLedger};

use history::{History, HistoryFile, MoveHistory};

const RETRY_SCOPE: &str = "mutations.retry_scope";
const EDIT_TITLE: &str = CommandName::EditTitle.as_str();
pub(crate) const ACTOR: &str = "shared-rpc-credential";
pub(crate) const REVISION_CONFLICT: i32 = -32003;
pub(crate) const RETRY_CONFLICT: i32 = -32004;

type Outcome = Result<Value, RpcError>;
const UNCERTAIN_OUTCOME: i32 = -32007;

const BATCH_APPLY: &str = "batch.apply";
const COMMAND_PREVIEW: &str = "command.preview";
const HISTORY_UNDO: &str = "history.undo";
const HISTORY_REDO: &str = "history.redo";

pub struct VaultMutations {
    vault: VaultConfig,
    coordinator: WriteCoordinator,
    ledger: Mutex<RetryLedger>,
    scope: String,
    feed: ChangeFeed,
    gate: Mutex<()>,
    history: Mutex<History>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct EditTitleRequest {
    retry_scope: String,
    retry_key: String,
    id: String,
    expected_revision: String,
    title: String,
    actor_label: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PreviewRequest {
    command: String,
    params: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BatchRequest {
    retry_scope: String,
    retry_key: String,
    actor_label: Option<String>,
    items: Vec<BatchItemRequest>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BatchItemRequest {
    method: String,
    params: Value,
}

pub(crate) enum ApplyError {
    Rejected(RpcError),
    Uncertain,
}

impl From<RpcError> for ApplyError {
    fn from(error: RpcError) -> Self {
        Self::Rejected(error)
    }
}

enum Reserved {
    New,
    Finished(Outcome),
}

struct Envelope {
    scope: String,
    key: String,
    actor_label: Option<String>,
}

impl VaultMutations {
    pub fn open(vault: &Path, coordination_dir: &Path, feed: ChangeFeed) -> io::Result<Self> {
        let vault = fs::canonicalize(vault)?;
        let canonical_coordination = fs::canonicalize(coordination_dir)?;
        let supplied_coordination = std::path::absolute(coordination_dir)?;
        let metadata = canonical_coordination.metadata()?;
        if !vault.is_dir()
            || !metadata.is_dir()
            || metadata.permissions().mode() & 0o077 != 0
            || canonical_coordination.starts_with(&vault)
        {
            return Err(io::Error::other(
                "expected a vault directory and a private coordination directory outside it",
            ));
        }
        let vault_name = vault
            .to_str()
            .ok_or_else(|| io::Error::other("expected a UTF-8 vault path"))?;
        let ledger = RetryLedger::open(&canonical_coordination, vault_name)?;
        let scope = ledger.scope.clone();
        let coordinator = WriteCoordinator::new(&canonical_coordination)
            .with_move_sync_dir(supplied_coordination)
            .with_vault_root(&vault);
        coordinator
            .recover_pending_batch_write()
            .map_err(|error| io::Error::other(error.to_string()))?;
        Ok(Self {
            vault: VaultConfig::new(vault),
            coordinator,
            ledger: Mutex::new(ledger),
            scope,
            feed,
            gate: Mutex::new(()),
            history: Mutex::new(History::default()),
        })
    }

    pub fn register(self, registry: &mut MethodRegistry) -> Result<(), RegistryError> {
        let mut names = vec![
            RETRY_SCOPE,
            EDIT_TITLE,
            COMMAND_PREVIEW,
            BATCH_APPLY,
            HISTORY_UNDO,
            HISTORY_REDO,
        ];
        names.extend(command::COMMAND_METHODS.iter().copied());
        registry.ensure_available(&names)?;
        let service = Arc::new(self);
        let scope = service.scope.clone();
        registry.register(RETRY_SCOPE, move |params| {
            crate::server::expect_no_params(params)?;
            Ok(json!({ "retry_scope": scope }))
        })?;
        let edit_title = Arc::clone(&service);
        registry.register(EDIT_TITLE, move |params| {
            let request = serde_json::from_value(params.unwrap_or(Value::Null))
                .map_err(|_| RpcError::invalid_params("expected title-edit parameters"))?;
            edit_title.edit_title(request)
        })?;
        let preview = Arc::clone(&service);
        registry.register(COMMAND_PREVIEW, move |params| preview.preview(params))?;
        let batch = Arc::clone(&service);
        registry.register(BATCH_APPLY, move |params| batch.batch_apply(params))?;
        let undo = Arc::clone(&service);
        registry.register(HISTORY_UNDO, move |params| undo.history_step(params, true))?;
        let redo = Arc::clone(&service);
        registry.register(HISTORY_REDO, move |params| redo.history_step(params, false))?;
        for method in command::COMMAND_METHODS {
            let service = Arc::clone(&service);
            registry.register(*method, move |params| service.apply_command(method, params))?;
        }
        Ok(())
    }

    fn reserve(&self, scope: &str, key: &str, normalized: &str) -> Result<Reserved, RpcError> {
        if scope != self.scope {
            return Err(command::retry_scope_error());
        }
        let claim: Claim<Outcome> = self
            .ledger
            .lock()
            .map_err(|_| unavailable())?
            .claim(key, normalized)
            .map_err(|_| unavailable())?;
        match claim {
            Claim::Finished(outcome) => Ok(Reserved::Finished(outcome)),
            Claim::DifferentRequest => Err(RpcError::new(
                RETRY_CONFLICT,
                "retry key already used for a different request",
            )),
            Claim::Pending => Err(uncertain()),
            Claim::New => Ok(Reserved::New),
        }
    }

    fn finish_attempt(&self, key: &str, outcome: Outcome) -> Outcome {
        if self
            .ledger
            .lock()
            .is_ok_and(|ledger| ledger.finish(key, &outcome))
        {
            outcome
        } else {
            Err(uncertain())
        }
    }

    fn recover_for_attempt(&self, writer: &WriterGuard<'_>) -> Result<(), ApplyError> {
        self.coordinator
            .recover_pending_batch_write_locked(writer)
            .map_err(write_error)?;
        self.coordinator
            .ensure_no_pending_move_locked(writer)
            .map_err(write_error)
    }

    fn edit_title(&self, request: EditTitleRequest) -> Outcome {
        let id = request.validate()?;
        let normalized = serde_json::to_string(&request).map_err(|_| unavailable())?;
        match self.reserve(&request.retry_scope, &request.retry_key, &normalized)? {
            Reserved::Finished(outcome) => return outcome,
            Reserved::New => {}
        }
        #[cfg(test)]
        tests::interrupt_at("reserved");
        let outcome = (|| -> Result<Value, ApplyError> {
            let _gate = self
                .gate
                .lock()
                .map_err(|_| ApplyError::Rejected(unavailable()))?;
            let writer = self.coordinator.lock_writer().map_err(write_error)?;
            self.apply_title(&request, &id, &writer)
        })();
        let outcome = match outcome {
            Ok(result) => Ok(result),
            Err(ApplyError::Rejected(error)) => Err(error),
            Err(ApplyError::Uncertain) => return Err(uncertain()),
        };
        #[cfg(test)]
        if outcome.is_ok() {
            tests::interrupt_at("written");
        }
        let outcome = self.finish_attempt(&request.retry_key, outcome);
        #[cfg(test)]
        tests::interrupt_at("finished");
        outcome
    }

    fn apply_title(
        &self,
        request: &EditTitleRequest,
        id: &NodeId,
        writer: &WriterGuard<'_>,
    ) -> Result<Value, ApplyError> {
        self.recover_for_attempt(writer)?;
        let (relative, revision, source) = locate(&self.vault, id)?;
        if request.expected_revision != revision.to_string() {
            return Err(conflict("source revision changed; inspect the source again").into());
        }
        let updated = edit(
            &source,
            &source,
            EditTarget::Id(id.as_str()),
            Edit::Title(&request.title),
        )
        .map_err(edit_error)?;
        let rev = self
            .coordinator
            .write_durable_with_metadata_guard_locked(
                writer,
                &self.vault.root().join(&relative),
                revision,
                updated.as_bytes(),
            )
            .map_err(write_error)?;
        let changed = updated != source;
        if changed {
            if let Ok(mut history) = self.history.lock() {
                history.push(vec![HistoryFile {
                    path: relative.clone(),
                    before_bytes: source.into_bytes(),
                    after_bytes: updated.clone().into_bytes(),
                    before_revision: revision,
                    after_revision: rev,
                }]);
            }
            self.feed
                .publish(
                    ACTOR,
                    json!({
                        "kind": "vault.invalidated", "actor_label": request.actor_label,
                    }),
                )
                .map_err(|_| ApplyError::Uncertain)?;
        }
        Ok(json!({
            "path": relative, "id": id.as_str(), "revision": rev.to_string(), "changed": changed,
            "actor": ACTOR, "actor_label": request.actor_label,
        }))
    }

    fn apply_command(&self, method: &str, params: Option<Value>) -> Result<Value, RpcError> {
        let params_value = params.unwrap_or(Value::Null);
        let Value::Object(mut map) = params_value.clone() else {
            return Err(RpcError::invalid_params(
                "expected command parameters object",
            ));
        };
        let normalized = serde_json::to_string(&json!({
            "method": method,
            "params": params_value,
        }))
        .map_err(|_| unavailable())?;
        let envelope = take_envelope(&mut map)?;
        command::validate_envelope(
            &envelope.scope,
            &envelope.key,
            envelope.actor_label.as_deref(),
        )?;
        let spec = command::parse_spec_map(method, map)?;
        match self.reserve(&envelope.scope, &envelope.key, &normalized)? {
            Reserved::Finished(outcome) => return outcome,
            Reserved::New => {}
        }
        #[cfg(test)]
        tests::interrupt_at("command-reserved");
        let outcome = (|| -> Result<Value, ApplyError> {
            let _gate = self
                .gate
                .lock()
                .map_err(|_| ApplyError::Rejected(unavailable()))?;
            let writer = self.coordinator.lock_writer().map_err(write_error)?;
            self.recover_for_attempt(&writer)?;
            let mut plan = command::plan(&self.vault, &spec).map_err(ApplyError::Rejected)?;
            command::execute(&mut plan, &self.coordinator, &self.vault, &writer)?;
            #[cfg(test)]
            tests::interrupt_at("command-written");
            let changed = plan.changed();
            let mut undo_token = None;
            if changed {
                self.record_history(&plan, &mut undo_token);
                if self
                    .feed
                    .publish(
                        ACTOR,
                        json!({
                            "kind": "vault.invalidated",
                            "actor_label": envelope.actor_label,
                            "command": plan.method,
                        }),
                    )
                    .is_err()
                {
                    return Err(ApplyError::Uncertain);
                }
            }
            Ok(build_apply_response(
                &plan,
                envelope.actor_label,
                undo_token,
            ))
        })();
        match outcome {
            Ok(result) => self.finish_attempt(&envelope.key, Ok(result)),
            Err(ApplyError::Rejected(error)) => self.finish_attempt(&envelope.key, Err(error)),
            Err(ApplyError::Uncertain) => Err(uncertain()),
        }
    }

    fn record_history(&self, plan: &command::Plan, token: &mut Option<String>) {
        let Ok(mut history) = self.history.lock() else {
            return;
        };
        let files = plan
            .files
            .iter()
            .filter(|file| file.changed())
            .map(|file| HistoryFile {
                path: file.path.clone(),
                before_bytes: file.before.clone().into_bytes(),
                after_bytes: file.after.clone().into_bytes(),
                before_revision: file.before_revision,
                after_revision: file.after_revision,
            })
            .collect();
        let move_operation = plan.move_pair().map(|(source, destination)| MoveHistory {
            source,
            destination,
        });
        *token = history.push_with_move(files, move_operation);
    }

    fn preview(&self, params: Option<Value>) -> Result<Value, RpcError> {
        let request: PreviewRequest = serde_json::from_value(params.unwrap_or(Value::Null))
            .map_err(|_| RpcError::invalid_params("expected command and params"))?;
        if !command::is_command_method(&request.command) {
            return Err(RpcError::invalid_params("unregistered command method"));
        }
        let spec = command::parse_spec(&request.command, Some(request.params))?;
        command::preview(&self.vault, &spec)
    }

    fn batch_apply(&self, params: Option<Value>) -> Result<Value, RpcError> {
        let params_value = params.clone().unwrap_or(Value::Null);
        let normalized = serde_json::to_string(&json!({
            "method": BATCH_APPLY,
            "params": params_value,
        }))
        .map_err(|_| unavailable())?;
        let request: BatchRequest = serde_json::from_value(params_value)
            .map_err(|_| RpcError::invalid_params("expected batch.apply parameters"))?;
        command::validate_envelope(
            &request.retry_scope,
            &request.retry_key,
            request.actor_label.as_deref(),
        )?;
        if request.items.is_empty() || request.items.len() > 64 {
            return Err(RpcError::invalid_params(
                "batch.apply requires 1 to 64 items",
            ));
        }
        let mut specs = Vec::with_capacity(request.items.len());
        for item in &request.items {
            if !command::is_command_method(&item.method) {
                return Err(RpcError::invalid_params(format!(
                    "unregistered command method: {}",
                    item.method
                )));
            }
            let spec = command::parse_spec(&item.method, Some(item.params.clone()))?;
            specs.push(spec);
        }
        match self.reserve(&request.retry_scope, &request.retry_key, &normalized)? {
            Reserved::Finished(outcome) => return outcome,
            Reserved::New => {}
        }
        let outcome = (|| -> Result<Value, ApplyError> {
            let _gate = self
                .gate
                .lock()
                .map_err(|_| ApplyError::Rejected(unavailable()))?;
            let writer = self.coordinator.lock_writer().map_err(write_error)?;
            self.recover_for_attempt(&writer)?;
            let mut snapshot =
                command::Snapshot::load(&self.vault).map_err(ApplyError::Rejected)?;
            let base_revisions = snapshot.base_revisions();
            if specs.len() > 1
                && specs
                    .iter()
                    .any(|spec| command::is_cross_file_move(&snapshot, spec))
            {
                return Err(ApplyError::Rejected(RpcError::invalid_params(
                    "batch.apply cannot combine a potentially cross-file move with other items",
                )));
            }
            let mut offset_transforms: BTreeMap<String, Vec<(String, String)>> = BTreeMap::new();
            let mut results = Vec::with_capacity(specs.len());
            let mut history_files: Vec<HistoryFile> = Vec::new();
            let mut move_operation: Option<MoveHistory> = None;
            let mut changed = false;
            let mut stopped = false;
            for (index, spec) in specs.iter().enumerate() {
                let method = spec.method();
                if stopped {
                    results.push(json!({
                        "index": index,
                        "method": method,
                        "status": "skipped",
                        "reason": "stopped after revision conflict",
                    }));
                    continue;
                }
                let mut translated = spec.clone();
                if let Err(error) = command::precheck_spec(&snapshot, &base_revisions, &translated)
                {
                    record_batch_error(&mut results, &mut stopped, index, method, error);
                    continue;
                }
                if let Err(error) = command::translate_offsets(
                    &snapshot,
                    &base_revisions,
                    &mut translated,
                    &offset_transforms,
                ) {
                    record_batch_error(&mut results, &mut stopped, index, method, error);
                    continue;
                }
                let mut plan =
                    match command::plan_in_snapshot(&snapshot, &translated, &base_revisions) {
                        Ok(plan) => plan,
                        Err(error) => {
                            record_batch_error(&mut results, &mut stopped, index, method, error);
                            continue;
                        }
                    };
                if specs.len() > 1 && plan.move_pair().is_some() {
                    record_batch_error(
                        &mut results,
                        &mut stopped,
                        index,
                        method,
                        RpcError::invalid_params(
                            "batch.apply cannot combine a cross-file move with other items",
                        ),
                    );
                    continue;
                }
                if let Err(error) =
                    command::execute(&mut plan, &self.coordinator, &self.vault, &writer)
                {
                    match error {
                        ApplyError::Rejected(error) => {
                            if error.code == REVISION_CONFLICT {
                                stopped = true;
                            }
                            results.push(json!({
                                "index": index,
                                "method": method,
                                "status": "rejected",
                                "error": error,
                            }));
                            continue;
                        }
                        ApplyError::Uncertain => {
                            self.record_uncertain_batch_history(
                                &request,
                                history_files,
                                move_operation,
                                changed,
                            );
                            return Err(ApplyError::Uncertain);
                        }
                    }
                }
                for file in plan.files.iter().filter(|file| file.changed()) {
                    offset_transforms
                        .entry(file.path.clone())
                        .or_default()
                        .push((file.before.clone(), file.after.clone()));
                }
                if let Some((source, destination)) = plan.move_pair() {
                    move_operation = Some(MoveHistory {
                        source,
                        destination,
                    });
                }
                if command::apply_plan_in_memory(&mut snapshot, &plan).is_err() {
                    merge_plan_history(&mut history_files, &plan);
                    let applied = changed || plan.changed();
                    self.record_uncertain_batch_history(
                        &request,
                        history_files,
                        move_operation,
                        applied,
                    );
                    return Err(ApplyError::Uncertain);
                }
                if plan.changed() {
                    changed = true;
                }
                merge_plan_history(&mut history_files, &plan);
                let item_result = build_apply_response(&plan, request.actor_label.clone(), None);
                results.push(json!({
                    "index": index,
                    "method": method,
                    "status": "applied",
                    "changed": plan.changed(),
                    "result": item_result,
                }));
                #[cfg(test)]
                tests::after_batch_item(&self.vault, index);
            }
            let mut undo_token = None;
            if changed {
                if let Ok(mut history) = self.history.lock() {
                    undo_token = history.push_with_move(history_files, move_operation);
                }
                if self
                    .feed
                    .publish(
                        ACTOR,
                        json!({
                            "kind": "vault.invalidated",
                            "actor_label": request.actor_label,
                            "command": BATCH_APPLY,
                        }),
                    )
                    .is_err()
                {
                    return Err(ApplyError::Uncertain);
                }
            }
            Ok(json!({
                "changed": changed,
                "stopped": stopped,
                "results": results,
                "actor": ACTOR,
                "actor_label": request.actor_label,
                "undo_token": undo_token,
            }))
        })();
        match outcome {
            Ok(result) => self.finish_attempt(&request.retry_key, Ok(result)),
            Err(ApplyError::Rejected(error)) => self.finish_attempt(&request.retry_key, Err(error)),
            Err(ApplyError::Uncertain) => Err(uncertain()),
        }
    }

    fn record_uncertain_batch_history(
        &self,
        request: &BatchRequest,
        history_files: Vec<HistoryFile>,
        move_operation: Option<MoveHistory>,
        changed: bool,
    ) {
        if history_files.is_empty() {
            return;
        }
        if let Ok(mut history) = self.history.lock() {
            history.push_with_move(history_files, move_operation);
        }
        if changed {
            let _ = self.feed.publish(
                ACTOR,
                json!({
                    "kind": "vault.invalidated",
                    "actor_label": request.actor_label,
                    "command": BATCH_APPLY,
                }),
            );
        }
    }

    fn history_step(&self, params: Option<Value>, undo: bool) -> Result<Value, RpcError> {
        let params_value = params.clone().unwrap_or(Value::Null);
        let normalized = serde_json::to_string(&json!({
            "method": if undo { HISTORY_UNDO } else { HISTORY_REDO },
            "params": params_value,
        }))
        .map_err(|_| unavailable())?;
        let Value::Object(mut map) = params_value else {
            return Err(RpcError::invalid_params(
                "expected history step parameters object",
            ));
        };
        let envelope = take_envelope(&mut map)?;
        if !map.is_empty() {
            return Err(RpcError::invalid_params(
                "history step accepts only retry parameters",
            ));
        }
        command::validate_envelope(
            &envelope.scope,
            &envelope.key,
            envelope.actor_label.as_deref(),
        )?;
        match self.reserve(&envelope.scope, &envelope.key, &normalized)? {
            Reserved::Finished(outcome) => return outcome,
            Reserved::New => {}
        }
        let outcome = (|| -> Result<Value, ApplyError> {
            let _gate = self
                .gate
                .lock()
                .map_err(|_| ApplyError::Rejected(unavailable()))?;
            let writer = self.coordinator.lock_writer().map_err(write_error)?;
            self.apply_history_step(&envelope, undo, &writer)
        })();
        match outcome {
            Ok(result) => self.finish_attempt(&envelope.key, Ok(result)),
            Err(ApplyError::Rejected(error)) => self.finish_attempt(&envelope.key, Err(error)),
            Err(ApplyError::Uncertain) => Err(uncertain()),
        }
    }

    fn apply_history_step(
        &self,
        envelope: &Envelope,
        undo: bool,
        writer: &WriterGuard<'_>,
    ) -> Result<Value, ApplyError> {
        self.recover_for_attempt(writer)?;
        let (entry_files, move_operation) = {
            let history = self
                .history
                .lock()
                .map_err(|_| ApplyError::Rejected(unavailable()))?;
            let entry = if undo {
                history.last_undo()
            } else {
                history.last_redo()
            }
            .ok_or_else(|| {
                RpcError::invalid_params(if undo {
                    "nothing to undo"
                } else {
                    "nothing to redo"
                })
            })?;
            (entry.files.clone(), entry.move_operation.clone())
        };
        let mut changed_paths = Vec::new();
        for file in &entry_files {
            let path = self.vault.root().join(&file.path);
            let snapshot = read_revision(&path).map_err(|error| {
                conflict(format!("{} changed or unavailable: {error}", file.path))
            })?;
            let (expected_rev, expected_bytes) = if undo {
                (file.after_revision, &file.after_bytes)
            } else {
                (file.before_revision, &file.before_bytes)
            };
            if snapshot.revision != expected_rev || snapshot.bytes != *expected_bytes {
                changed_paths.push(file.path.clone());
            }
        }
        if !changed_paths.is_empty() {
            return Err(conflict(format!(
                "cannot {}; files changed externally: {}",
                if undo { "undo" } else { "redo" },
                changed_paths.join(", ")
            ))
            .into());
        }
        let journal_retained = if let Some(move_operation) = &move_operation {
            if entry_files.len() != 2 {
                return Err(conflict(
                    "cannot replay undo history mixing a cross-file move with other files",
                )
                .into());
            }
            let source = entry_files
                .iter()
                .find(|file| file.path == move_operation.source)
                .ok_or_else(|| conflict("cross-file move source missing from history"))?;
            let destination = entry_files
                .iter()
                .find(|file| file.path == move_operation.destination)
                .ok_or_else(|| conflict("cross-file move destination missing from history"))?;
            let source_path = self.vault.root().join(&move_operation.source);
            let destination_path = self.vault.root().join(&move_operation.destination);
            let (request_source, request_destination) = if undo {
                (&destination_path, &source_path)
            } else {
                (&source_path, &destination_path)
            };
            let (source_before, source_after, destination_before, destination_after) = if undo {
                (
                    destination.after_bytes.as_slice(),
                    destination.before_bytes.as_slice(),
                    source.after_bytes.as_slice(),
                    source.before_bytes.as_slice(),
                )
            } else {
                (
                    source.before_bytes.as_slice(),
                    source.after_bytes.as_slice(),
                    destination.before_bytes.as_slice(),
                    destination.after_bytes.as_slice(),
                )
            };
            self.coordinator
                .replay_recorded_move_locked(
                    writer,
                    RecordedMove {
                        source: request_source,
                        destination: request_destination,
                        source_before,
                        source_after,
                        destination_before,
                        destination_after,
                    },
                )
                .map_err(command::move_error)?;
            true
        } else {
            let paths: Vec<_> = entry_files
                .iter()
                .map(|file| self.vault.root().join(&file.path))
                .collect();
            let writes: Vec<BatchWrite<'_>> = entry_files
                .iter()
                .zip(&paths)
                .map(|(file, path)| {
                    let (expected, bytes) = if undo {
                        (file.after_revision, file.before_bytes.as_slice())
                    } else {
                        (file.before_revision, file.after_bytes.as_slice())
                    };
                    BatchWrite {
                        path,
                        expected,
                        contents: bytes,
                    }
                })
                .collect();
            if let Err(error) = self
                .coordinator
                .write_batch_durable_with_metadata_guard_locked(writer, &writes)
            {
                return Err(write_error(error));
            }
            false
        };
        {
            let mut history = self
                .history
                .lock()
                .map_err(|_| ApplyError::Rejected(unavailable()))?;
            if undo {
                history.finish_undo();
            } else {
                history.finish_redo();
            }
        }
        if self
            .feed
            .publish(
                ACTOR,
                json!({
                    "kind": "vault.invalidated",
                    "actor_label": envelope.actor_label,
                    "undo": true,
                }),
            )
            .is_err()
        {
            return Err(ApplyError::Uncertain);
        }
        let files: Vec<Value> = entry_files
            .iter()
            .map(|file| {
                let (before, after) = if undo {
                    (file.after_revision, file.before_revision)
                } else {
                    (file.before_revision, file.after_revision)
                };
                json!({
                    "path": file.path,
                    "before_revision": before.to_string(),
                    "after_revision": after.to_string(),
                    "changed": true,
                })
            })
            .collect();
        let mut result = json!({
            "changed": true,
            "files": files,
            "actor": ACTOR,
            "actor_label": envelope.actor_label,
        });
        if journal_retained && let Some(map) = result.as_object_mut() {
            map.insert("journal_retained".into(), json!(true));
        }
        Ok(result)
    }
}

fn record_batch_error(
    results: &mut Vec<Value>,
    stopped: &mut bool,
    index: usize,
    method: &str,
    error: RpcError,
) {
    if error.code == REVISION_CONFLICT {
        *stopped = true;
    }
    results.push(json!({
        "index": index,
        "method": method,
        "status": "rejected",
        "error": error,
    }));
}

fn merge_plan_history(history_files: &mut Vec<HistoryFile>, plan: &command::Plan) {
    for file in plan.files.iter().filter(|file| file.changed()) {
        if let Some(existing) = history_files
            .iter_mut()
            .find(|existing| existing.path == file.path)
        {
            existing.after_bytes = file.after.clone().into_bytes();
            existing.after_revision = file.after_revision;
        } else {
            history_files.push(HistoryFile {
                path: file.path.clone(),
                before_bytes: file.before.clone().into_bytes(),
                after_bytes: file.after.clone().into_bytes(),
                before_revision: file.before_revision,
                after_revision: file.after_revision,
            });
        }
    }
}

fn build_apply_response(
    plan: &command::Plan,
    actor_label: Option<String>,
    undo_token: Option<String>,
) -> Value {
    let mut result = Map::new();
    result.insert("changed".into(), json!(plan.changed()));
    result.insert("files".into(), command::response_files(plan));
    if plan.files.len() == 1 {
        result.insert(
            "revision".into(),
            json!(plan.files[0].after_revision.to_string()),
        );
    }
    result.insert("actor".into(), json!(ACTOR));
    result.insert("actor_label".into(), json!(actor_label));
    if let Some(token) = undo_token {
        result.insert("undo_token".into(), json!(token));
    }
    if plan.journal_retained {
        result.insert("journal_retained".into(), json!(true));
    }
    for (key, value) in &plan.extras {
        result.insert(key.clone(), value.clone());
    }
    Value::Object(result)
}

fn take_envelope(map: &mut Map<String, Value>) -> Result<Envelope, RpcError> {
    let scope = take_required_string(map, "retry_scope")?;
    let key = take_required_string(map, "retry_key")?;
    let actor_label = match map.remove("actor_label") {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) => Some(value),
        Some(_) => {
            return Err(RpcError::invalid_params("actor_label must be a string"));
        }
    };
    Ok(Envelope {
        scope,
        key,
        actor_label,
    })
}

fn take_required_string(map: &mut Map<String, Value>, name: &str) -> Result<String, RpcError> {
    match map.remove(name) {
        Some(Value::String(value)) => Ok(value),
        _ => Err(RpcError::invalid_params(format!(
            "missing or invalid {name}"
        ))),
    }
}

impl EditTitleRequest {
    fn validate(&self) -> Result<NodeId, RpcError> {
        validate_rpc_label(&self.retry_key, "retry_key")?;
        if let Some(label) = &self.actor_label {
            validate_rpc_label(label, "actor_label")?;
        }
        if self.id.len() > 256 || self.expected_revision.len() > 96 || self.title.len() > 4096 {
            return Err(RpcError::invalid_params(
                "id, revision or title exceeds byte limit",
            ));
        }
        if self.id.trim() != self.id || contains_control(&self.id) {
            return Err(RpcError::invalid_params(
                "id must be trimmed and contain no control characters",
            ));
        }
        if !is_full_revision(&self.expected_revision) {
            return Err(RpcError::invalid_params(
                "expected_revision must be a full file revision",
            ));
        }
        if self.title.trim() != self.title || contains_control(&self.title) {
            return Err(RpcError::invalid_params(
                "title must be trimmed and contain no control characters",
            ));
        }
        let id =
            NodeId::parse(&self.id).map_err(|_| RpcError::invalid_params("expected node ID"))?;
        Command::EditTitle {
            target: id.clone().into(),
            title: self.title.clone(),
        }
        .validate()
        .map_err(|error| RpcError::invalid_params(format!("invalid title: {error:?}")))?;
        Ok(id)
    }
}

fn validate_rpc_label(value: &str, name: &str) -> Result<(), RpcError> {
    validate_label(value, name)?;
    if contains_control(value) {
        return Err(RpcError::invalid_params(format!(
            "{name} must not contain control characters"
        )));
    }
    Ok(())
}

pub(crate) fn contains_control(value: &str) -> bool {
    value.chars().any(char::is_control)
}

pub(crate) fn is_full_revision(value: &str) -> bool {
    let Some((hex, rest)) = value.split_once(" (") else {
        return false;
    };
    let Some(bytes) = rest.strip_suffix(" bytes)") else {
        return false;
    };
    let valid_hex = hex.len() == 64
        && hex
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
    let valid_len = !bytes.is_empty()
        && bytes.bytes().all(|byte| byte.is_ascii_digit())
        && bytes
            .parse::<u64>()
            .is_ok_and(|parsed| parsed.to_string() == bytes);
    valid_hex && valid_len
}

fn locate(vault: &VaultConfig, id: &NodeId) -> Result<(String, FileRevision, String), RpcError> {
    let paths =
        discover_org_files(vault).map_err(|error| RpcError::new(-32006, error.to_string()))?;
    let mut matched = None;
    for relative in paths {
        let path = vault.root().join(&relative);
        if !path
            .parent()
            .is_some_and(|parent| fs::canonicalize(parent).ok().as_deref() == Some(parent))
        {
            return Err(conflict(
                "vault directory changed; inspect the source again",
            ));
        }
        let snapshot = read_revision(&path).map_err(|error| match error {
            WriteError::SymlinkRefused { .. }
            | WriteError::NotRegularFile { .. }
            | WriteError::InvalidPath { .. } => conflict("target path is not a regular file"),
            other => RpcError::new(-32006, other.to_string()),
        })?;
        let source = String::from_utf8(snapshot.bytes)
            .map_err(|_| conflict(format!("{relative} is not valid UTF-8")))?;
        match count_id_occurrences(&source, id.as_str()) {
            0 => continue,
            1 if matched.is_none() && !is_syncthing_conflict_copy(&relative) => {
                matched = Some((relative, snapshot.revision, source));
            }
            _ => return Err(conflict("duplicate node ID or Syncthing conflict copy")),
        }
    }
    matched.ok_or_else(|| RpcError::invalid_params("node ID not found in vault"))
}

pub(crate) fn edit_error(error: EditError) -> RpcError {
    match error {
        EditError::StaleRevision | EditError::Ambiguous(_) | EditError::Unsupported(_) => {
            conflict(error.to_string())
        }
        EditError::TargetNotFound | EditError::Invalid(_) => {
            RpcError::invalid_params(error.to_string())
        }
    }
}

fn conflict(message: impl Into<String>) -> RpcError {
    RpcError::new(REVISION_CONFLICT, message)
}

fn uncertain() -> RpcError {
    RpcError::new(
        UNCERTAIN_OUTCOME,
        "mutation is incomplete or outcome is unknown; inspect the vault, do not resubmit with a new key",
    )
}

pub(crate) fn write_error(error: WriteError) -> ApplyError {
    match error {
        WriteError::StaleRevision { .. }
        | WriteError::PendingMove { .. }
        | WriteError::PendingTransaction { .. }
        | WriteError::SymlinkRefused { .. }
        | WriteError::NotRegularFile { .. }
        | WriteError::InvalidPath { .. }
        | WriteError::UnsafeLockFile { .. }
        | WriteError::UnsupportedMetadata { .. } => {
            ApplyError::Rejected(conflict(error.to_string()))
        }
        WriteError::Io { .. } => ApplyError::Uncertain,
    }
}

#[cfg(test)]
mod tests;
