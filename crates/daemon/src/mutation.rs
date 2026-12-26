use std::fs;
use std::io;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::sync::Mutex;

use exponential_core::{Command, CommandName, NodeId};
use exponential_index::{VaultConfig, discover_org_files};
use exponential_org::{
    Edit, EditError, EditTarget, FileRevision, WriteCoordinator, WriteError, count_id_occurrences,
    edit, is_syncthing_conflict_copy, read_revision,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::changes::{unavailable, validate_label};
use crate::{ChangeFeed, MethodRegistry, RegistryError, RpcError};
use exponential_retry::{Claim, RetryLedger};

const RETRY_SCOPE: &str = "mutations.retry_scope";
const EDIT_TITLE: &str = CommandName::EditTitle.as_str();
const ACTOR: &str = "shared-rpc-credential";

type Outcome = Result<Value, RpcError>;
const REVISION_CONFLICT: i32 = -32003;
const RETRY_CONFLICT: i32 = -32004;
const UNCERTAIN_OUTCOME: i32 = -32007;

pub struct VaultMutations {
    vault: VaultConfig,
    coordinator: WriteCoordinator,
    ledger: Mutex<RetryLedger>,
    scope: String,
    feed: ChangeFeed,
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

enum ApplyError {
    Rejected(RpcError),
    Uncertain,
}

impl From<RpcError> for ApplyError {
    fn from(error: RpcError) -> Self {
        Self::Rejected(error)
    }
}

impl VaultMutations {
    pub fn open(vault: &Path, coordination_dir: &Path, feed: ChangeFeed) -> io::Result<Self> {
        let vault = fs::canonicalize(vault)?;
        let coordination_dir = fs::canonicalize(coordination_dir)?;
        let metadata = coordination_dir.metadata()?;
        if !vault.is_dir()
            || !metadata.is_dir()
            || metadata.permissions().mode() & 0o077 != 0
            || coordination_dir.starts_with(&vault)
        {
            return Err(io::Error::other(
                "expected a vault directory and a private coordination directory outside it",
            ));
        }
        let vault_name = vault
            .to_str()
            .ok_or_else(|| io::Error::other("expected a UTF-8 vault path"))?;
        let ledger = RetryLedger::open(&coordination_dir, vault_name)?;
        let scope = ledger.scope.clone();
        Ok(Self {
            vault: VaultConfig::new(vault),
            coordinator: WriteCoordinator::new(coordination_dir),
            ledger: Mutex::new(ledger),
            scope,
            feed,
        })
    }

    pub fn register(self, registry: &mut MethodRegistry) -> Result<(), RegistryError> {
        registry.ensure_available(&[RETRY_SCOPE, EDIT_TITLE])?;
        let scope = self.scope.clone();
        registry.register(RETRY_SCOPE, move |params| {
            crate::server::expect_no_params(params)?;
            Ok(json!({ "retry_scope": scope }))
        })?;
        registry.register(EDIT_TITLE, move |params| {
            let request = serde_json::from_value(params.unwrap_or(Value::Null))
                .map_err(|_| RpcError::invalid_params("expected title-edit parameters"))?;
            self.edit_title(request)
        })
    }

    fn edit_title(&self, request: EditTitleRequest) -> Outcome {
        let id = request.validate()?;
        if request.retry_scope != self.scope {
            return Err(RpcError::new(
                RETRY_CONFLICT,
                "retry scope does not match; inspect the vault before submitting a new mutation",
            ));
        }
        let normalized = serde_json::to_string(&request).map_err(|_| unavailable())?;
        let claim: Claim<Outcome> = self
            .ledger
            .lock()
            .map_err(|_| unavailable())?
            .claim(&request.retry_key, &normalized)
            .map_err(|_| unavailable())?;
        match claim {
            Claim::Finished(outcome) => return outcome,
            Claim::DifferentRequest => {
                return Err(RpcError::new(
                    RETRY_CONFLICT,
                    "retry key already used for a different request",
                ));
            }
            Claim::Pending => return Err(uncertain()),
            Claim::New => {}
        }
        #[cfg(test)]
        tests::interrupt_at("reserved");
        let outcome = match self.apply_title(&request, &id) {
            Ok(result) => Ok(result),
            Err(ApplyError::Rejected(error)) => Err(error),
            Err(ApplyError::Uncertain) => return Err(uncertain()),
        };
        #[cfg(test)]
        if outcome.is_ok() {
            tests::interrupt_at("written");
        }
        if !self
            .ledger
            .lock()
            .is_ok_and(|ledger| ledger.finish(&request.retry_key, &outcome))
        {
            return Err(uncertain());
        }
        #[cfg(test)]
        tests::interrupt_at("finished");
        outcome
    }

    fn apply_title(&self, request: &EditTitleRequest, id: &NodeId) -> Result<Value, ApplyError> {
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
            .write_durable_with_metadata_guard(
                &self.vault.root().join(&relative),
                revision,
                updated.as_bytes(),
            )
            .map_err(write_error)?;
        let changed = updated != source;
        if changed {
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
}

#[cfg(test)]
mod tests;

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

fn contains_control(value: &str) -> bool {
    value.chars().any(char::is_control)
}

fn is_full_revision(value: &str) -> bool {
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
            .is_some_and(|parent| fs::canonicalize(parent).as_deref().ok() == Some(parent))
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

fn edit_error(error: EditError) -> RpcError {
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

fn write_error(error: WriteError) -> ApplyError {
    match error {
        WriteError::StaleRevision { .. }
        | WriteError::PendingMove { .. }
        | WriteError::SymlinkRefused { .. }
        | WriteError::NotRegularFile { .. }
        | WriteError::InvalidPath { .. }
        | WriteError::UnsupportedMetadata { .. } => conflict(error.to_string()).into(),
        WriteError::Io { .. } => ApplyError::Uncertain,
    }
}
