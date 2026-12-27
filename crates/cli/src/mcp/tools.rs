use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};

use exponential_org::{WriteError, read_revision};
use exponential_retry::Claim;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{RpcError, Server};
use crate::copy_branch::{CopyBranchRequest, run_copy_branch};
use crate::exit::{CliError, ExitStatus};
use crate::files;
use crate::git::DEFAULT_MAX_COMMITS;
use crate::git::MAX_COMMITS_LIMIT;
use crate::git_links::{GitLinksRequest, run_git_links};
use crate::read::{
    ContextRequest, ListRequest, QueryRequest, SearchRequest, ShowRequest, run_context, run_list,
    run_query, run_search, run_show,
};
use crate::summary::{SummaryRequest, run as run_summary};
use crate::template::{
    self, TemplatePlanReport, TemplatePreviewRequest, TemplateValidateReport,
    TemplateValidateRequest,
};
use crate::{capture, create_task, date, diagnose, mutate};

const ACTOR: &str = "mcp-stdio";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct StructuredError {
    code: String,
    message: String,
    exit_code: u8,
}

impl StructuredError {
    fn new(code: &str, message: impl Into<String>, exit_code: u8) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            exit_code,
        }
    }

    fn from_cli(error: CliError) -> Self {
        let (code, exit_code) = match error.status() {
            ExitStatus::Usage => ("usage_error", 2),
            ExitStatus::Validation => ("validation_error", 3),
            ExitStatus::Io => ("io_error", 4),
            ExitStatus::Conflict => ("conflict", 5),
            ExitStatus::Ok => ("ok", 0),
        };
        Self::new(code, error.message(), exit_code)
    }

    fn retry_conflict(message: impl Into<String>) -> Self {
        Self::new("retry_conflict", message, 5)
    }

    fn uncertain(message: impl Into<String>) -> Self {
        Self::new("uncertain_outcome", message, 5)
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
enum RecordedOutcome {
    Success { value: Value },
    Error { error: StructuredError },
}

impl RecordedOutcome {
    fn to_tool_result(&self) -> Value {
        match self {
            Self::Success { value } => success_tool_result(value.clone()),
            Self::Error { error } => error_tool_result(error),
        }
    }
}

#[derive(Serialize)]
struct NormalizedRequest<'a, T: Serialize> {
    tool: &'static str,
    arguments: &'a T,
}

fn success_tool_result(value: Value) -> Value {
    let text = serde_json::to_string(&value).unwrap_or_else(|_| "{}".into());
    json!({
        "content": [{ "type": "text", "text": text }],
        "structuredContent": value,
        "isError": false
    })
}

fn error_tool_result(error: &StructuredError) -> Value {
    let value = json!({ "error": error });
    let text = serde_json::to_string(&value).unwrap_or_else(|_| "{}".into());
    json!({
        "content": [{ "type": "text", "text": text }],
        "structuredContent": value,
        "isError": true
    })
}

fn read_result(result: Result<Value, CliError>) -> Result<Value, RpcError> {
    Ok(match result {
        Ok(value) => success_tool_result(value),
        Err(error) => error_tool_result(&StructuredError::from_cli(error)),
    })
}

fn parse_args<T: DeserializeOwned>(name: &str, arguments: Value) -> Result<T, RpcError> {
    serde_json::from_value(arguments)
        .map_err(|error| RpcError::invalid_params(format!("invalid arguments for {name}: {error}")))
}

pub(super) fn call(server: &mut Server, name: &str, arguments: Value) -> Result<Value, RpcError> {
    match name {
        "files" => {
            let _: EmptyArgs = parse_args(name, arguments)?;
            read_result(to_value(files::run(&server.files)))
        }
        "diagnose" => {
            let _: EmptyArgs = parse_args(name, arguments)?;
            read_result(to_value(diagnose::run(&server.files)))
        }
        "file_revision" => file_revision(server, parse_args(name, arguments)?),
        "list" => run_list_tool(server, parse_args(name, arguments)?),
        "show" => run_show_tool(server, parse_args(name, arguments)?),
        "search" => run_search_tool(server, parse_args(name, arguments)?),
        "query" => run_query_tool(server, parse_args(name, arguments)?),
        "summary" => run_summary_tool(server, parse_args(name, arguments)?),
        "context" => run_context_tool(server, parse_args(name, arguments)?),
        "git_links" => run_git_links_tool(server, parse_args(name, arguments)?),
        "copy_branch" => run_copy_branch_tool(server, parse_args(name, arguments)?),
        "retry_scope" => {
            let _: EmptyArgs = parse_args(name, arguments)?;
            Ok(success_tool_result(json!({
                "retry_scope": server.ledger.scope
            })))
        }
        "template_validate" => run_template_validate_tool(server, parse_args(name, arguments)?),
        "template_preview" => run_template_preview_tool(server, parse_args(name, arguments)?),
        "template_instantiate" => call_mutation(
            server,
            parse_args::<TemplateInstantiateArgs>(name, arguments)?,
        ),
        "capture" => call_mutation(server, parse_args::<CaptureArgs>(name, arguments)?),
        "create_task" => call_mutation(server, parse_args::<CreateTaskArgs>(name, arguments)?),
        "edit_title" => call_mutation(server, parse_args::<EditTitleArgs>(name, arguments)?),
        "set_rank" => call_mutation(server, parse_args::<SetRankArgs>(name, arguments)?),
        "complete" => call_mutation(server, parse_args::<CompleteMutationArgs>(name, arguments)?),
        "reopen" => call_mutation(server, parse_args::<ReopenMutationArgs>(name, arguments)?),
        "refile" => call_mutation(server, parse_args::<RefileArgs>(name, arguments)?),
        "move" => call_mutation(server, parse_args::<MoveArgs>(name, arguments)?),
        _ => Err(RpcError::invalid_params(format!("unknown tool: {name}"))),
    }
}

fn to_value<T: Serialize>(result: Result<T, CliError>) -> Result<Value, CliError> {
    let report = result?;
    serde_json::to_value(report)
        .map_err(|error| CliError::io(format!("cannot encode tool result: {error}")))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EmptyArgs {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FileRevisionArgs {
    path: String,
}

fn file_revision(server: &Server, args: FileRevisionArgs) -> Result<Value, RpcError> {
    validate_file_path(&args.path, "path").map_err(RpcError::invalid_params)?;
    read_result(file_revision_value(server, &args.path))
}

fn file_revision_value(server: &Server, requested: &str) -> Result<Value, CliError> {
    let discovered = files::discover_vault(&server.files)?;
    if !discovered.iter().any(|path| path == Path::new(requested)) {
        return Err(CliError::validation(format!(
            "file not found in vault: {requested}"
        )));
    }
    let path = server.vault.join(requested);
    let revision = read_revision(&path)
        .map_err(|error| match error {
            WriteError::SymlinkRefused { .. }
            | WriteError::NotRegularFile { .. }
            | WriteError::InvalidPath { .. }
            | WriteError::InvalidJournal { .. }
            | WriteError::UnsafeLockFile { .. }
            | WriteError::UnsupportedMetadata { .. } => CliError::conflict(error.to_string()),
            WriteError::StaleRevision { .. }
            | WriteError::PendingMove { .. }
            | WriteError::PendingTransaction { .. } => CliError::conflict(error.to_string()),
            WriteError::Io { .. } => CliError::io(error.to_string()),
        })?
        .revision;
    Ok(json!({ "path": requested, "revision": revision.to_string() }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ListArgs {
    today: Option<String>,
}

fn parse_today(raw: Option<String>) -> Result<Option<exponential_core::LocalDate>, RpcError> {
    raw.map(|value| {
        date::parse_iso_date(&value)
            .map_err(|error| RpcError::invalid_params(error.message().to_owned()))
    })
    .transpose()
}

fn run_list_tool(server: &Server, args: ListArgs) -> Result<Value, RpcError> {
    let today = parse_today(args.today)?;
    read_result(to_value(run_list(&ListRequest {
        files: server.files.clone(),
        today,
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SelectorArgs {
    selector: String,
}

fn validate_selector_field(value: &str, name: &str) -> Result<(), String> {
    validate_bounded_text(value, name, 256)?;
    if value.trim() != value {
        return Err(format!("{name} must be trimmed"));
    }
    Ok(())
}

fn run_show_tool(server: &Server, args: SelectorArgs) -> Result<Value, RpcError> {
    validate_selector_field(&args.selector, "selector").map_err(RpcError::invalid_params)?;
    read_result(to_value(run_show(&ShowRequest {
        files: server.files.clone(),
        selector: args.selector,
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SearchArgs {
    text: String,
}

fn validate_query_text(value: &str, name: &str) -> Result<(), String> {
    if value.is_empty() || value.len() > 4096 {
        return Err(format!("{name} must be 1–4096 UTF-8 bytes"));
    }
    if value.chars().any(char::is_control) {
        return Err(format!("{name} must not contain control characters"));
    }
    Ok(())
}

fn run_search_tool(server: &Server, args: SearchArgs) -> Result<Value, RpcError> {
    validate_query_text(&args.text, "text").map_err(RpcError::invalid_params)?;
    read_result(to_value(run_search(&SearchRequest {
        files: server.files.clone(),
        text: args.text,
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct QueryArgs {
    query: String,
    today: Option<String>,
}

fn run_query_tool(server: &Server, args: QueryArgs) -> Result<Value, RpcError> {
    validate_query_text(&args.query, "query").map_err(RpcError::invalid_params)?;
    let today = parse_today(args.today)?;
    read_result(to_value(run_query(&QueryRequest {
        files: server.files.clone(),
        query: args.query,
        today,
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GitLinksArgs {
    #[serde(default)]
    repo: Option<String>,
    #[serde(default)]
    task: Option<String>,
    #[serde(default)]
    max_commits: Option<u64>,
}

fn validate_optional_local_path(value: Option<&str>, name: &str) -> Result<(), String> {
    if let Some(value) = value {
        validate_bounded_text(value, name, 1024)?;
        if value.chars().any(char::is_control) {
            return Err(format!("{name} must not contain control characters"));
        }
    }
    Ok(())
}

fn run_git_links_tool(server: &Server, args: GitLinksArgs) -> Result<Value, RpcError> {
    if let Some(task) = &args.task {
        validate_selector_field(task, "task").map_err(RpcError::invalid_params)?;
    }
    validate_optional_local_path(args.repo.as_deref(), "repo").map_err(RpcError::invalid_params)?;
    let max_commits = match args.max_commits {
        Some(value) if (1..=MAX_COMMITS_LIMIT as u64).contains(&value) => value as usize,
        Some(_) => {
            return Err(RpcError::invalid_params(format!(
                "max_commits must be between 1 and {MAX_COMMITS_LIMIT}"
            )));
        }
        None => DEFAULT_MAX_COMMITS,
    };
    let mut request = GitLinksRequest::new(server.files.clone());
    request.repo = args.repo.map(PathBuf::from);
    request.task = args.task;
    request.max_commits = max_commits;
    read_result(to_value(run_git_links(&request)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CopyBranchArgs {
    selector: String,
    #[serde(default)]
    slug: Option<String>,
    #[serde(default)]
    repo: Option<String>,
}

fn run_copy_branch_tool(server: &Server, args: CopyBranchArgs) -> Result<Value, RpcError> {
    validate_selector_field(&args.selector, "selector").map_err(RpcError::invalid_params)?;
    if let Some(slug) = &args.slug {
        validate_bounded_text(slug, "slug", 64).map_err(RpcError::invalid_params)?;
        if slug.trim() != slug {
            return Err(RpcError::invalid_params("slug must be trimmed"));
        }
    }
    validate_optional_local_path(args.repo.as_deref(), "repo").map_err(RpcError::invalid_params)?;
    let report = run_copy_branch(&CopyBranchRequest {
        files: server.files.clone(),
        selector: args.selector,
        slug: args.slug,
        repo: args.repo.map(PathBuf::from),
    });
    read_result(to_value(report))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SummaryArgs {
    target: Option<String>,
}

fn run_summary_tool(server: &Server, args: SummaryArgs) -> Result<Value, RpcError> {
    if let Some(target) = &args.target {
        validate_selector_field(target, "target").map_err(RpcError::invalid_params)?;
    }
    read_result(to_value(run_summary(&SummaryRequest {
        files: server.files.clone(),
        target: args.target,
    })))
}

fn run_context_tool(server: &Server, args: SelectorArgs) -> Result<Value, RpcError> {
    validate_selector_field(&args.selector, "selector").map_err(RpcError::invalid_params)?;
    read_result(to_value(run_context(&ContextRequest {
        files: server.files.clone(),
        selector: args.selector,
    })))
}

trait MutationArgs: Serialize {
    const TOOL: &'static str;

    fn retry_scope(&self) -> &str;
    fn retry_key(&self) -> &str;
    fn actor_label(&self) -> Option<&str>;
    fn validate(&self) -> Result<(), String>;
    fn validate_excludes(&self, _excludes: &[PathBuf]) -> Result<(), CliError> {
        Ok(())
    }
    fn execute(&self, server: &Server) -> Result<Value, CliError>;
}

fn call_mutation<T: MutationArgs>(server: &Server, args: T) -> Result<Value, RpcError> {
    args.validate().map_err(RpcError::invalid_params)?;
    if args.retry_scope() != server.ledger.scope {
        return Ok(error_tool_result(&StructuredError::retry_conflict(
            "retry scope does not match; call retry_scope and inspect the vault before submitting a new mutation",
        )));
    }
    if let Err(error) = args.validate_excludes(&server.files.excludes) {
        return Ok(error_tool_result(&StructuredError::from_cli(error)));
    }
    let normalized = serde_json::to_string(&NormalizedRequest {
        tool: T::TOOL,
        arguments: &args,
    })
    .map_err(|_| RpcError::internal())?;
    let claim: Claim<RecordedOutcome> = match server.ledger.claim(args.retry_key(), &normalized) {
        Ok(claim) => claim,
        Err(error) => {
            return Ok(error_tool_result(&StructuredError::new(
                "io_error",
                format!(
                    "retry ledger unavailable: {error}; inspect the coordination directory before retrying"
                ),
                4,
            )));
        }
    };
    match claim {
        Claim::Finished(outcome) => Ok(outcome.to_tool_result()),
        Claim::DifferentRequest => Ok(error_tool_result(&StructuredError::retry_conflict(
            "retry key already used for a different request; keep the original parameters or use a fresh retry_key",
        ))),
        Claim::Pending => Ok(error_tool_result(&StructuredError::uncertain(
            "mutation is incomplete or outcome is unknown; inspect the vault, do not reuse this retry_key for a new operation",
        ))),
        Claim::New => {
            let outcome = match args.execute(server) {
                Ok(report) => RecordedOutcome::Success {
                    value: attach_actor(report, args.actor_label()),
                },
                Err(error) if error.outcome_uncertain() => {
                    return Ok(error_tool_result(&StructuredError::uncertain(format!(
                        "mutation outcome is uncertain: {}; inspect the vault before deciding whether to submit a new mutation with a new retry_key",
                        error.message()
                    ))));
                }
                Err(error) => RecordedOutcome::Error {
                    error: StructuredError::from_cli(error),
                },
            };
            if !server.ledger.finish(args.retry_key(), &outcome) {
                return Ok(error_tool_result(&StructuredError::uncertain(
                    "mutation receipt could not be recorded; inspect the vault before retrying",
                )));
            }
            Ok(outcome.to_tool_result())
        }
    }
}

fn attach_actor(report: Value, actor_label: Option<&str>) -> Value {
    let mut fields = match report {
        Value::Object(fields) => fields,
        other => {
            let mut fields = serde_json::Map::new();
            fields.insert("report".into(), other);
            fields
        }
    };
    fields.insert("actor".into(), json!(ACTOR));
    fields.insert("actor_label".into(), json!(actor_label));
    Value::Object(fields)
}

fn validate_bounded_text(value: &str, name: &str, max_bytes: usize) -> Result<(), String> {
    if value.is_empty() || value.len() > max_bytes {
        return Err(format!("{name} must be 1–{max_bytes} UTF-8 bytes"));
    }
    if value.chars().any(char::is_control) {
        return Err(format!("{name} must not contain control characters"));
    }
    Ok(())
}

fn validate_label(value: &str, name: &str) -> Result<(), String> {
    if value.trim().is_empty() || value.len() > 128 {
        return Err(format!("{name} must be 1–128 UTF-8 bytes"));
    }
    if value.chars().any(char::is_control) {
        return Err(format!("{name} must not contain control characters"));
    }
    Ok(())
}

fn validate_retry(scope: &str, key: &str, actor_label: Option<&str>) -> Result<(), String> {
    validate_label(scope, "retry_scope")?;
    validate_label(key, "retry_key")?;
    if let Some(label) = actor_label {
        validate_label(label, "actor_label")?;
    }
    Ok(())
}

fn validate_revision(value: &str, name: &str) -> Result<(), String> {
    if value.len() > 96 || !exponential_commands::is_full_revision(value) {
        return Err(format!(
            "{name} must be a complete file revision token from file_revision"
        ));
    }
    Ok(())
}

fn validate_title(value: &str) -> Result<(), String> {
    if value.is_empty() || value.len() > 4096 {
        return Err("title must be 1–4096 UTF-8 bytes".into());
    }
    if value.trim() != value {
        return Err("title must be trimmed".into());
    }
    if value.chars().any(char::is_control) {
        return Err("title must not contain control characters".into());
    }
    Ok(())
}

fn validate_optional_state(value: Option<&str>) -> Result<(), String> {
    if let Some(value) = value {
        if value.is_empty() || value.len() > 128 || value.trim() != value {
            return Err("state must be a trimmed non-empty keyword of at most 128 bytes".into());
        }
        if value.chars().any(char::is_control) {
            return Err("state must not contain control characters".into());
        }
    }
    Ok(())
}

fn validate_completed_at(value: &str) -> Result<(), String> {
    if exponential_core::parse_local_datetime(value).is_none() {
        return Err(
            "completed_at must be a valid local time in YYYY-MM-DD HH:MM format".to_owned(),
        );
    }
    Ok(())
}

fn validate_rank(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 128
        || !value.bytes().all(|byte| byte.is_ascii_alphanumeric())
    {
        return Err("rank must be 1–128 ASCII alphanumeric bytes".into());
    }
    Ok(())
}

fn validate_file_path(value: &str, name: &str) -> Result<(), String> {
    if value.is_empty() || value.len() > 1024 {
        return Err(format!("{name} must be 1–1024 UTF-8 bytes"));
    }
    if value.chars().any(char::is_control) {
        return Err(format!("{name} must not contain control characters"));
    }
    let path = Path::new(value);
    if !path
        .components()
        .all(|component| matches!(component, Component::Normal(_)))
        || path.extension().is_none_or(|extension| extension != "org")
    {
        return Err(format!(
            "{name} must be a vault-relative .org path without parent components"
        ));
    }
    Ok(())
}

fn mutation_args(server: &Server) -> Vec<OsString> {
    vec![
        server.vault.clone().into_os_string(),
        server.lock_dir.clone().into_os_string(),
    ]
}

fn encode_report<T: Serialize>(report: &T) -> Result<Value, CliError> {
    serde_json::to_value(report)
        .map_err(|error| CliError::io(format!("cannot encode mutation result: {error}")))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TemplateValidateArgs {
    #[serde(default)]
    selector: Option<String>,
}

fn run_template_validate_tool(
    server: &Server,
    args: TemplateValidateArgs,
) -> Result<Value, RpcError> {
    if let Some(selector) = &args.selector {
        validate_selector_field(selector, "selector").map_err(RpcError::invalid_params)?;
    }
    let report: TemplateValidateReport = match template::validate(&TemplateValidateRequest {
        files: server.files.clone(),
        selector: args.selector,
    }) {
        Ok(report) => report,
        Err(error) => return Ok(error_tool_result(&StructuredError::from_cli(error))),
    };
    read_result(
        serde_json::to_value(report)
            .map_err(|error| CliError::io(format!("cannot encode template validation: {error}"))),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TemplatePreviewArgs {
    template: String,
    file: String,
    title: String,
    #[serde(default)]
    state: Option<String>,
}

fn run_template_preview_tool(
    server: &Server,
    args: TemplatePreviewArgs,
) -> Result<Value, RpcError> {
    validate_bounded_text(&args.template, "template", 256).map_err(RpcError::invalid_params)?;
    validate_file_path(&args.file, "file").map_err(RpcError::invalid_params)?;
    validate_title(&args.title).map_err(RpcError::invalid_params)?;
    validate_optional_state(args.state.as_deref()).map_err(RpcError::invalid_params)?;
    let report: TemplatePlanReport = match template::preview(&TemplatePreviewRequest {
        files: server.files.clone(),
        template: args.template,
        file: args.file,
        title: args.title,
        state: args.state,
    }) {
        Ok(report) => report,
        Err(error) => return Ok(error_tool_result(&StructuredError::from_cli(error))),
    };
    read_result(
        serde_json::to_value(report)
            .map_err(|error| CliError::io(format!("cannot encode template preview: {error}"))),
    )
}

macro_rules! define_mutation_args {
    (
        $struct_name:ident,
        tool = $tool:literal,
        fields {
            $(
                $(#[$field_meta:meta])*
                $field:ident : $ty:ty
            ),* $(,)?
        },
        validate($val_self:ident) $validate_body:block,
        $(excludes($excl_self:ident, $excludes:ident) $excludes_body:block,)?
        execute($exec_self:ident, $server:ident, $args:ident) $exec_body:block
    ) => {
        #[derive(Clone, Deserialize, Serialize)]
        #[serde(deny_unknown_fields)]
        struct $struct_name {
            retry_scope: String,
            retry_key: String,
            #[serde(default)]
            actor_label: Option<String>,
            $(
                $(#[$field_meta])*
                $field: $ty,
            )*
        }

        impl MutationArgs for $struct_name {
            const TOOL: &'static str = $tool;

            fn retry_scope(&self) -> &str {
                &self.retry_scope
            }

            fn retry_key(&self) -> &str {
                &self.retry_key
            }

            fn actor_label(&self) -> Option<&str> {
                self.actor_label.as_deref()
            }

            fn validate(&self) -> Result<(), String> {
                validate_retry(&self.retry_scope, &self.retry_key, self.actor_label())?;
                let $val_self = self;
                $validate_body
            }

            $(
                fn validate_excludes(&self, $excludes: &[PathBuf]) -> Result<(), CliError> {
                    let $excl_self = self;
                    $excludes_body
                }
            )?

            fn execute(&self, $server: &Server) -> Result<Value, CliError> {
                let $exec_self = self;
                let mut $args = mutation_args($server);
                $exec_body
            }
        }
    };
}

define_mutation_args!(
    TemplateInstantiateArgs,
    tool = "template_instantiate",
    fields {
        template: String,
        file: String,
        expected_revision: String,
        title: String,
        #[serde(default)]
        state: Option<String>,
    },
    validate(this) {
        validate_bounded_text(&this.template, "template", 256)?;
        validate_file_path(&this.file, "file")?;
        validate_revision(&this.expected_revision, "expected_revision")?;
        validate_optional_state(this.state.as_deref())?;
        validate_title(&this.title)
    },
    excludes(this, excludes) {
        files::ensure_not_excluded(Path::new(&this.file), excludes)
    },
    execute(this, server, args) {
        args.extend([
            this.template.clone().into(),
            this.file.clone().into(),
            this.expected_revision.clone().into(),
            this.title.clone().into(),
        ]);
        if let Some(state) = &this.state {
            args.push(state.clone().into());
        }
        let report = template::instantiate(&args, &server.files.excludes)?;
        encode_report(&report)
    }
);

define_mutation_args!(
    CaptureArgs,
    tool = "capture",
    fields {
        file: String,
        expected_revision: String,
        title: String,
    },
    validate(this) {
        validate_file_path(&this.file, "file")?;
        validate_revision(&this.expected_revision, "expected_revision")?;
        validate_title(&this.title)
    },
    excludes(this, excludes) {
        files::ensure_not_excluded(Path::new(&this.file), excludes)
    },
    execute(this, server, args) {
        args.extend([
            this.file.clone().into(),
            this.expected_revision.clone().into(),
            this.title.clone().into(),
        ]);
        let report = capture::run(&args, &server.files.excludes)?;
        encode_report(&report)
    }
);

define_mutation_args!(
    CreateTaskArgs,
    tool = "create_task",
    fields {
        file: String,
        expected_revision: String,
        state: String,
        title: String,
    },
    validate(this) {
        validate_file_path(&this.file, "file")?;
        validate_revision(&this.expected_revision, "expected_revision")?;
        validate_optional_state(Some(&this.state))?;
        validate_title(&this.title)
    },
    excludes(this, excludes) {
        files::ensure_not_excluded(Path::new(&this.file), excludes)
    },
    execute(this, server, args) {
        args.extend([
            this.file.clone().into(),
            this.expected_revision.clone().into(),
            this.state.clone().into(),
            this.title.clone().into(),
        ]);
        let report = create_task::run(&args, &server.files.excludes)?;
        encode_report(&report)
    }
);

define_mutation_args!(
    EditTitleArgs,
    tool = "edit_title",
    fields {
        target: String,
        expected_revision: String,
        title: String,
    },
    validate(this) {
        validate_selector_field(&this.target, "target")?;
        validate_revision(&this.expected_revision, "expected_revision")?;
        validate_title(&this.title)
    },
    execute(this, server, args) {
        args.extend([
            this.target.clone().into(),
            this.expected_revision.clone().into(),
            this.title.clone().into(),
        ]);
        let report = mutate::run(
            mutate::MutationKind::EditTitle,
            &args,
            &server.files.excludes,
        )?;
        encode_report(&report)
    }
);

define_mutation_args!(
    SetRankArgs,
    tool = "set_rank",
    fields {
        target: String,
        expected_revision: String,
        rank: String,
    },
    validate(this) {
        validate_selector_field(&this.target, "target")?;
        validate_revision(&this.expected_revision, "expected_revision")?;
        validate_rank(&this.rank)
    },
    execute(this, server, args) {
        args.extend([
            this.target.clone().into(),
            this.expected_revision.clone().into(),
            this.rank.clone().into(),
        ]);
        let report = mutate::run(mutate::MutationKind::SetRank, &args, &server.files.excludes)?;
        encode_report(&report)
    }
);

define_mutation_args!(
    CompleteMutationArgs,
    tool = "complete",
    fields {
        target: String,
        expected_revision: String,
        #[serde(default)]
        state: Option<String>,
        completed_at: String,
    },
    validate(this) {
        validate_selector_field(&this.target, "target")?;
        validate_revision(&this.expected_revision, "expected_revision")?;
        validate_optional_state(this.state.as_deref())?;
        validate_completed_at(&this.completed_at)
    },
    execute(this, server, args) {
        args.extend([
            this.target.clone().into(),
            this.expected_revision.clone().into(),
        ]);
        if let Some(state) = &this.state {
            args.push(state.clone().into());
        }
        args.push(this.completed_at.clone().into());
        let report = mutate::run(
            mutate::MutationKind::Complete,
            &args,
            &server.files.excludes,
        )?;
        encode_report(&report)
    }
);

define_mutation_args!(
    ReopenMutationArgs,
    tool = "reopen",
    fields {
        target: String,
        expected_revision: String,
        #[serde(default)]
        state: Option<String>,
        completed_at: String,
    },
    validate(this) {
        validate_selector_field(&this.target, "target")?;
        validate_revision(&this.expected_revision, "expected_revision")?;
        validate_optional_state(this.state.as_deref())?;
        validate_completed_at(&this.completed_at)
    },
    execute(this, server, args) {
        args.extend([
            this.target.clone().into(),
            this.expected_revision.clone().into(),
        ]);
        if let Some(state) = &this.state {
            args.push(state.clone().into());
        }
        args.push(this.completed_at.clone().into());
        let report = mutate::run(mutate::MutationKind::Reopen, &args, &server.files.excludes)?;
        encode_report(&report)
    }
);

define_mutation_args!(
    RefileArgs,
    tool = "refile",
    fields {
        target: String,
        expected_revision: String,
        parent: String,
    },
    validate(this) {
        validate_selector_field(&this.target, "target")?;
        validate_revision(&this.expected_revision, "expected_revision")?;
        validate_selector_field(&this.parent, "parent")
    },
    execute(this, server, args) {
        args.extend([
            this.target.clone().into(),
            this.expected_revision.clone().into(),
            this.parent.clone().into(),
        ]);
        let report = mutate::run(mutate::MutationKind::Refile, &args, &server.files.excludes)?;
        encode_report(&report)
    }
);

define_mutation_args!(
    MoveArgs,
    tool = "move",
    fields {
        target: String,
        source_revision: String,
        parent: String,
        destination_revision: String,
    },
    validate(this) {
        validate_selector_field(&this.target, "target")?;
        validate_revision(&this.source_revision, "source_revision")?;
        validate_selector_field(&this.parent, "parent")?;
        validate_revision(&this.destination_revision, "destination_revision")
    },
    execute(this, server, args) {
        args.extend([
            this.target.clone().into(),
            this.source_revision.clone().into(),
            this.parent.clone().into(),
            this.destination_revision.clone().into(),
        ]);
        let report = mutate::cross_file::run_move(&args, &server.files.excludes)?;
        encode_report(&report)
    }
);

#[cfg(test)]
mod tests {
    use super::*;
    use exponential_org::FileRevision;

    fn sample_revision() -> String {
        FileRevision::from_bytes(b"* TODO Sample\n").to_string()
    }

    fn assert_mutation_args_parity<T>(
        expected_tool: &str,
        valid_input: Value,
        expected_serialized: &str,
        invalid_input: Value,
    ) -> T
    where
        T: MutationArgs + DeserializeOwned,
    {
        assert_eq!(T::TOOL, expected_tool);
        let parsed: T = parse_args(expected_tool, valid_input.clone())
            .ok()
            .unwrap_or_else(|| panic!("{expected_tool} valid args should deserialize"));
        assert!(
            parsed.validate().is_ok(),
            "{expected_tool} valid args failed validate: {:?}",
            parsed.validate()
        );
        let serialized = serde_json::to_string(&NormalizedRequest {
            tool: T::TOOL,
            arguments: &parsed,
        })
        .unwrap();
        assert_eq!(
            serialized, expected_serialized,
            "{expected_tool} normalized JSON field order mismatch"
        );

        let mut with_extra = valid_input;
        with_extra
            .as_object_mut()
            .expect("object")
            .insert("unexpected".into(), json!(true));
        assert!(
            parse_args::<T>(expected_tool, with_extra).is_err(),
            "{expected_tool} must deny unknown fields"
        );

        let invalid: T = parse_args(expected_tool, invalid_input)
            .ok()
            .unwrap_or_else(|| panic!("{expected_tool} invalid args should deserialize"));
        assert!(
            invalid.validate().is_err(),
            "{expected_tool} invalid args should fail validate"
        );
        parsed
    }

    #[test]
    fn all_nine_mutation_args_preserve_schema_order_defaults_validation_and_excludes() {
        let rev = sample_revision();
        let excludes = [PathBuf::from("archive")];

        let tpl: TemplateInstantiateArgs = assert_mutation_args_parity(
            "template_instantiate",
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-tpl",
                "template": "tpl-1",
                "file": "archive/inbox.org",
                "expected_revision": rev,
                "title": "Weekly",
            }),
            &format!(
                r#"{{"tool":"template_instantiate","arguments":{{"retry_scope":"scope-1","retry_key":"k-tpl","actor_label":null,"template":"tpl-1","file":"archive/inbox.org","expected_revision":"{rev}","title":"Weekly","state":null}}}}"#
            ),
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-tpl",
                "template": "tpl-1",
                "file": "../escape.org",
                "expected_revision": rev,
                "title": "Weekly",
            }),
        );
        assert!(tpl.validate_excludes(&excludes).is_err());
        assert!(tpl.validate_excludes(&[PathBuf::from("other")]).is_ok());

        let capture: CaptureArgs = assert_mutation_args_parity(
            "capture",
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-cap",
                "file": "archive/inbox.org",
                "expected_revision": rev,
                "title": "Buy milk",
            }),
            &format!(
                r#"{{"tool":"capture","arguments":{{"retry_scope":"scope-1","retry_key":"k-cap","actor_label":null,"file":"archive/inbox.org","expected_revision":"{rev}","title":"Buy milk"}}}}"#
            ),
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-cap",
                "file": "archive/inbox.org",
                "expected_revision": rev,
                "title": " untrimmed ",
            }),
        );
        assert!(capture.validate_excludes(&excludes).is_err());
        assert!(capture.validate_excludes(&[PathBuf::from("other")]).is_ok());

        let create_task: CreateTaskArgs = assert_mutation_args_parity(
            "create_task",
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-create",
                "actor_label": "cli",
                "file": "archive/tasks.org",
                "expected_revision": rev,
                "state": "TODO",
                "title": "Ship fix",
            }),
            &format!(
                r#"{{"tool":"create_task","arguments":{{"retry_scope":"scope-1","retry_key":"k-create","actor_label":"cli","file":"archive/tasks.org","expected_revision":"{rev}","state":"TODO","title":"Ship fix"}}}}"#
            ),
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-create",
                "file": "archive/tasks.org",
                "expected_revision": rev,
                "state": " TODO ",
                "title": "Ship fix",
            }),
        );
        assert!(create_task.validate_excludes(&excludes).is_err());
        assert!(
            create_task
                .validate_excludes(&[PathBuf::from("other")])
                .is_ok()
        );

        let _edit_title: EditTitleArgs = assert_mutation_args_parity(
            "edit_title",
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-edit",
                "target": "EXP-1",
                "expected_revision": rev,
                "title": "Updated",
            }),
            &format!(
                r#"{{"tool":"edit_title","arguments":{{"retry_scope":"scope-1","retry_key":"k-edit","actor_label":null,"target":"EXP-1","expected_revision":"{rev}","title":"Updated"}}}}"#
            ),
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-edit",
                "target": " EXP-1 ",
                "expected_revision": rev,
                "title": "Updated",
            }),
        );

        let _set_rank: SetRankArgs = assert_mutation_args_parity(
            "set_rank",
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-rank",
                "target": "EXP-1",
                "expected_revision": rev,
                "rank": "m2",
            }),
            &format!(
                r#"{{"tool":"set_rank","arguments":{{"retry_scope":"scope-1","retry_key":"k-rank","actor_label":null,"target":"EXP-1","expected_revision":"{rev}","rank":"m2"}}}}"#
            ),
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-rank",
                "target": "EXP-1",
                "expected_revision": rev,
                "rank": "bad-rank!",
            }),
        );

        let _complete: CompleteMutationArgs = assert_mutation_args_parity(
            "complete",
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-complete",
                "target": "EXP-1",
                "expected_revision": rev,
                "completed_at": "2026-12-27 12:00",
            }),
            &format!(
                r#"{{"tool":"complete","arguments":{{"retry_scope":"scope-1","retry_key":"k-complete","actor_label":null,"target":"EXP-1","expected_revision":"{rev}","state":null,"completed_at":"2026-12-27 12:00"}}}}"#
            ),
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-complete",
                "target": "EXP-1",
                "expected_revision": "not-a-rev",
                "completed_at": "2026-12-27 12:00",
            }),
        );

        let _reopen: ReopenMutationArgs = assert_mutation_args_parity(
            "reopen",
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-reopen",
                "target": "EXP-1",
                "expected_revision": rev,
                "state": "NEXT",
                "completed_at": "2026-12-27 12:00",
            }),
            &format!(
                r#"{{"tool":"reopen","arguments":{{"retry_scope":"scope-1","retry_key":"k-reopen","actor_label":null,"target":"EXP-1","expected_revision":"{rev}","state":"NEXT","completed_at":"2026-12-27 12:00"}}}}"#
            ),
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-reopen",
                "target": "EXP-1",
                "expected_revision": rev,
                "state": "",
                "completed_at": "2026-12-27 12:00",
            }),
        );

        let _refile: RefileArgs = assert_mutation_args_parity(
            "refile",
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-refile",
                "target": "EXP-1",
                "expected_revision": rev,
                "parent": "EXP-2",
            }),
            &format!(
                r#"{{"tool":"refile","arguments":{{"retry_scope":"scope-1","retry_key":"k-refile","actor_label":null,"target":"EXP-1","expected_revision":"{rev}","parent":"EXP-2"}}}}"#
            ),
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-refile",
                "target": "EXP-1",
                "expected_revision": rev,
                "parent": "",
            }),
        );

        let moved: MoveArgs = assert_mutation_args_parity(
            "move",
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-move",
                "actor_label": "agent",
                "target": "EXP-1",
                "source_revision": rev,
                "parent": "EXP-2",
                "destination_revision": rev,
            }),
            &format!(
                r#"{{"tool":"move","arguments":{{"retry_scope":"scope-1","retry_key":"k-move","actor_label":"agent","target":"EXP-1","source_revision":"{rev}","parent":"EXP-2","destination_revision":"{rev}"}}}}"#
            ),
            json!({
                "retry_scope": "scope-1",
                "retry_key": "k-move",
                "target": "EXP-1",
                "source_revision": rev,
                "parent": "EXP-2",
                "destination_revision": "bad",
            }),
        );
        assert_eq!(moved.actor_label(), Some("agent"));
    }
}
