use std::{ffi::OsString, path::PathBuf};

use exponential_core::LocalDate;

use crate::{
    command::PreviewRequest,
    copy_branch::CopyBranchRequest,
    date,
    exit::CliError,
    files::{self, FilesRequest},
    git::DEFAULT_MAX_COMMITS,
    git_links::GitLinksRequest,
    index::IndexRebuildRequest,
    output::OutputFormat,
    read::{ContextRequest, ListRequest, QueryRequest, SearchRequest, ShowRequest},
    summary::SummaryRequest,
    template::{TemplatePreviewRequest, TemplateValidateRequest},
};

pub const USAGE: &str = "\
Usage:
  exp files [--vault PATH] [--exclude PATH]... [--json | --format human|json]
  exp diagnose [--vault PATH] [--exclude PATH]... [--json | --format human|json]
  exp validate [--vault PATH] [--exclude PATH]... [--json | --format human|json]
  exp index rebuild [--vault PATH] [--exclude PATH]... --index PATH [--json | --format human|json]
  exp index-rebuild [--vault PATH] [--exclude PATH]... --index PATH [--json | --format human|json]
  exp conflict-sources LEFT RIGHT
  exp conflict-resolve LEFT LEFT_REV RIGHT RIGHT_REV RESOLUTION DEST
  exp preview [--vault PATH] [--json | --format human|json] METHOD [PARAMS_JSON]
  exp apply [--json | --format human|json] VAULT LOCK_DIR METHOD PARAMS_JSON [--json | --format human|json]
  exp batch [--json | --format human|json] VAULT LOCK_DIR ITEMS_JSON [--json | --format human|json]
  exp undo [--json | --format human|json] VAULT LOCK_DIR [--json | --format human|json]
  exp redo [--json | --format human|json] VAULT LOCK_DIR [--json | --format human|json]
  exp capture [--json | --format human|json] VAULT LOCK_DIR FILE REVISION TITLE [--json | --format human|json]
  exp edit-title [--json | --format human|json] VAULT LOCK_DIR ID_OR_KEY REVISION TITLE [--json | --format human|json]
  exp create-task [--json | --format human|json] VAULT LOCK_DIR FILE REVISION STATE TITLE [--json | --format human|json]
  exp template-validate [TEMPLATE_ID_OR_KEY] [--vault PATH] [--exclude PATH]... [--json | --format human|json]
  exp template-preview TEMPLATE_ID_OR_KEY FILE TITLE [STATE] [--vault PATH] [--exclude PATH]... [--json | --format human|json]
  exp template-instantiate [--json | --format human|json] VAULT LOCK_DIR TEMPLATE_ID_OR_KEY FILE REVISION TITLE [STATE] [--json | --format human|json]
  exp set-rank [--json | --format human|json] VAULT LOCK_DIR ID_OR_KEY REVISION RANK [--json | --format human|json]
  exp complete [--json | --format human|json] VAULT LOCK_DIR ID_OR_KEY REVISION [STATE] --at \"YYYY-MM-DD HH:MM\" [--json | --format human|json]
  exp reopen [--json | --format human|json] VAULT LOCK_DIR ID_OR_KEY REVISION [STATE] --at \"YYYY-MM-DD HH:MM\" [--json | --format human|json]
  exp refile [--json | --format human|json] VAULT LOCK_DIR ID_OR_KEY REVISION PARENT_ID_OR_KEY [--json | --format human|json]
  exp move [--json | --format human|json] VAULT LOCK_DIR ID_OR_KEY SOURCE_REV PARENT_ID_OR_KEY DEST_REV [--json | --format human|json]
  exp move-inspect STATE_DIR
  exp move-legacy-inspect STATE_DIR
  exp move-adopt STATE_DIR JOURNAL_REV SOURCE DEST --confirm
  exp move-recover STATE_DIR
  exp move-ack STATE_DIR JOURNAL_REV SOURCE_REV DEST_REV
  exp list [--vault PATH] [--exclude PATH]... [--today YYYY-MM-DD] [--json | --format human|json]
  exp show <ID_OR_KEY> [--vault PATH] [--exclude PATH]... [--json | --format human|json]
  exp search <TEXT> [--vault PATH] [--exclude PATH]... [--json | --format human|json]
  exp query <QUERY> [--vault PATH] [--exclude PATH]... [--today YYYY-MM-DD] [--json | --format human|json]
  exp summary [<PROJECT_ID_OR_KEY>] [--vault PATH] [--exclude PATH]... [--json | --format human|json]
  exp context <ID_OR_KEY> [--vault PATH] [--exclude PATH]... [--json | --format human|json]
  exp views [--vault PATH] [--exclude PATH]... [--json | --format human|json]
  exp git-links [--vault PATH] [--exclude PATH]... [--repo PATH] [--cache PATH] [--task ID_OR_KEY] [--max-commits N] [--refresh] [--json | --format human|json]
  exp copy-branch [--vault PATH] [--exclude PATH]... [--repo PATH] [--slug SLUG] [--json | --format human|json] <ID_OR_KEY>
  exp mcp --vault PATH --lock-dir PATH [--exclude PATH]...
  exp schema [--json | --format human|json]
  exp version [--json | --format human|json]
  exp --version [--json | --format human|json]";

#[derive(Debug, Eq, PartialEq)]
pub enum Invocation {
    Help,
    Version,
    Schema,
    Files(FilesRequest),
    Diagnose(FilesRequest),
    Validate(FilesRequest),
    IndexRebuild(IndexRebuildRequest),
    Preview(PreviewRequest),
    Apply(Vec<OsString>),
    Batch(Vec<OsString>),
    Undo(Vec<OsString>),
    Redo(Vec<OsString>),
    ConflictSources(Vec<OsString>),
    ConflictResolve(Vec<OsString>),
    Capture(Vec<OsString>),
    EditTitle(Vec<OsString>),
    CreateTask(Vec<OsString>),
    TemplateValidate(TemplateValidateRequest),
    TemplatePreview(TemplatePreviewRequest),
    TemplateInstantiate(Vec<OsString>),
    SetRank(Vec<OsString>),
    Complete(Vec<OsString>),
    Reopen(Vec<OsString>),
    Refile(Vec<OsString>),
    Move(Vec<OsString>),
    MoveInspect(Vec<OsString>),
    MoveLegacyInspect(Vec<OsString>),
    MoveAdopt(Vec<OsString>),
    MoveRecover(Vec<OsString>),
    MoveAck(Vec<OsString>),
    List(ListRequest),
    Show(ShowRequest),
    Search(SearchRequest),
    Query(QueryRequest),
    Summary(SummaryRequest),
    Context(ContextRequest),
    Views(FilesRequest),
    GitLinks(GitLinksRequest),
    CopyBranch(CopyBranchRequest),
    Mcp(crate::mcp::Config),
}

impl Invocation {
    pub const fn command_name(&self) -> Option<&'static str> {
        match self {
            Self::Help => None,
            Self::Version => Some("version"),
            Self::Schema => Some("schema"),
            Self::Files(_) => Some("files"),
            Self::Diagnose(_) => Some("diagnose"),
            Self::Validate(_) => Some("validate"),
            Self::IndexRebuild(_) => Some("index-rebuild"),
            Self::Preview(_) => Some("preview"),
            Self::Apply(_) => Some("apply"),
            Self::Batch(_) => Some("batch"),
            Self::Undo(_) => Some("undo"),
            Self::Redo(_) => Some("redo"),
            Self::ConflictSources(_) => Some("conflict-sources"),
            Self::ConflictResolve(_) => Some("conflict-resolve"),
            Self::Capture(_) => Some("capture"),
            Self::EditTitle(_) => Some("edit-title"),
            Self::CreateTask(_) => Some("create-task"),
            Self::TemplateValidate(_) => Some("template-validate"),
            Self::TemplatePreview(_) => Some("template-preview"),
            Self::TemplateInstantiate(_) => Some("template-instantiate"),
            Self::SetRank(_) => Some("set-rank"),
            Self::Complete(_) => Some("complete"),
            Self::Reopen(_) => Some("reopen"),
            Self::Refile(_) => Some("refile"),
            Self::Move(_) => Some("move"),
            Self::MoveInspect(_) => Some("move-inspect"),
            Self::MoveLegacyInspect(_) => Some("move-legacy-inspect"),
            Self::MoveAdopt(_) => Some("move-adopt"),
            Self::MoveRecover(_) => Some("move-recover"),
            Self::MoveAck(_) => Some("move-ack"),
            Self::List(_) => Some("list"),
            Self::Show(_) => Some("show"),
            Self::Search(_) => Some("search"),
            Self::Query(_) => Some("query"),
            Self::Summary(_) => Some("summary"),
            Self::Context(_) => Some("context"),
            Self::Views(_) => Some("views"),
            Self::GitLinks(_) => Some("git-links"),
            Self::CopyBranch(_) => Some("copy-branch"),
            Self::Mcp(_) => Some("mcp"),
        }
    }
}

#[derive(Debug, Eq, PartialEq)]
pub struct ParsedInvocation {
    pub format: OutputFormat,
    pub invocation: Invocation,
}

#[derive(Debug, Eq, PartialEq)]
pub struct ParseFailure {
    pub format: OutputFormat,
    pub command: Option<&'static str>,
    pub error: CliError,
}

#[derive(Clone, Copy)]
enum PositionalArg {
    None,
    Optional,
    Required(&'static str),
}

#[derive(Clone, Copy)]
struct VaultCommandSpec {
    name: &'static str,
    allow_today: bool,
    positional: PositionalArg,
}

struct ParsedVaultArgs {
    format: OutputFormat,
    files: FilesRequest,
    today: Option<LocalDate>,
    positional: Option<String>,
}

pub fn parse_args(
    args: impl IntoIterator<Item = OsString>,
) -> Result<ParsedInvocation, ParseFailure> {
    let args: Vec<OsString> = args.into_iter().collect();
    let mut iter = args.iter();
    let mut format = None;

    let command_arg = loop {
        let Some(arg) = iter.next() else {
            return Err(ParseFailure {
                format: format.unwrap_or_default(),
                command: None,
                error: CliError::usage(USAGE),
            });
        };
        let option = arg.to_string_lossy();
        if matches!(option.as_ref(), "--help" | "-h") {
            return Ok(ParsedInvocation {
                format: OutputFormat::Human,
                invocation: Invocation::Help,
            });
        }
        match try_parse_format_flag(option.as_ref(), &mut iter, &mut format) {
            Ok(true) => continue,
            Ok(false) => break arg,
            Err(error) => {
                return Err(ParseFailure {
                    format: resolve_error_format(format, iter.as_slice()),
                    command: None,
                    error,
                });
            }
        }
    };

    match command_arg.to_str() {
        Some("version" | "--version") => {
            parse_flagless_command("version", Invocation::Version, &mut iter, format)
        }
        Some("schema") => parse_flagless_command("schema", Invocation::Schema, &mut iter, format),
        Some("validate") => parse_vault_invocation(
            VaultCommandSpec {
                name: "validate",
                allow_today: false,
                positional: PositionalArg::None,
            },
            &mut iter,
            format,
            |parsed| Invocation::Validate(parsed.files),
        ),
        Some("index" | "index-rebuild") => {
            if command_arg.to_str() == Some("index") {
                let Some(subcommand) = iter.next() else {
                    return Err(ParseFailure {
                        format: resolve_error_format(format, iter.as_slice()),
                        command: Some("index-rebuild"),
                        error: CliError::usage(format!("index requires rebuild\n{USAGE}")),
                    });
                };
                if matches!(subcommand.to_str(), Some("--help" | "-h")) {
                    return Ok(ParsedInvocation {
                        format: OutputFormat::Human,
                        invocation: Invocation::Help,
                    });
                }
                if subcommand.to_str() != Some("rebuild") {
                    return Err(ParseFailure {
                        format: resolve_error_format(format, iter.as_slice()),
                        command: Some("index-rebuild"),
                        error: CliError::usage(format!(
                            "unknown index subcommand {:?}\n{USAGE}",
                            subcommand.to_string_lossy()
                        )),
                    });
                }
            }
            parse_index_rebuild_args(&mut iter, format)
        }
        Some("preview") => parse_preview_args(&mut iter, format),
        Some("apply") => {
            parse_mutation_command("apply", 4, 4, true, &mut iter, format, Invocation::Apply)
        }
        Some("batch") => {
            parse_mutation_command("batch", 3, 3, true, &mut iter, format, Invocation::Batch)
        }
        Some("undo") => {
            parse_mutation_command("undo", 2, 2, true, &mut iter, format, Invocation::Undo)
        }
        Some("redo") => {
            parse_mutation_command("redo", 2, 2, true, &mut iter, format, Invocation::Redo)
        }
        Some("capture") => parse_mutation_command(
            "capture",
            5,
            5,
            true,
            &mut iter,
            format,
            Invocation::Capture,
        ),
        Some("edit-title") => parse_mutation_command(
            "edit-title",
            5,
            5,
            true,
            &mut iter,
            format,
            Invocation::EditTitle,
        ),
        Some("create-task") => parse_mutation_command(
            "create-task",
            6,
            6,
            true,
            &mut iter,
            format,
            Invocation::CreateTask,
        ),
        Some("template-validate") => parse_vault_invocation(
            VaultCommandSpec {
                name: "template-validate",
                allow_today: false,
                positional: PositionalArg::Optional,
            },
            &mut iter,
            format,
            |parsed| {
                Invocation::TemplateValidate(TemplateValidateRequest {
                    files: parsed.files,
                    selector: parsed.positional,
                })
            },
        ),
        Some("template-preview") => parse_template_preview(&mut iter, format),
        Some("template-instantiate") => parse_mutation_command(
            "template-instantiate",
            6,
            7,
            true,
            &mut iter,
            format,
            Invocation::TemplateInstantiate,
        ),
        Some("set-rank") => parse_mutation_command(
            "set-rank",
            5,
            5,
            false,
            &mut iter,
            format,
            Invocation::SetRank,
        ),
        Some("complete") => {
            parse_transition_command("complete", 4, 5, &mut iter, format, Invocation::Complete)
        }
        Some("reopen") => {
            parse_transition_command("reopen", 4, 5, &mut iter, format, Invocation::Reopen)
        }
        Some("move") => {
            parse_mutation_command("move", 6, 6, false, &mut iter, format, Invocation::Move)
        }
        Some("refile") => {
            parse_mutation_command("refile", 5, 5, false, &mut iter, format, Invocation::Refile)
        }
        Some(
            "move-inspect" | "move-legacy-inspect" | "move-adopt" | "move-recover" | "move-ack",
        ) => {
            let name = command_arg.to_str().unwrap_or_default();
            let args: Vec<_> = iter.cloned().collect();
            let count = match name {
                "move-ack" => 4,
                "move-adopt" => 5,
                _ => 1,
            };
            let command = match name {
                "move-inspect" => "move-inspect",
                "move-legacy-inspect" => "move-legacy-inspect",
                "move-adopt" => "move-adopt",
                "move-recover" => "move-recover",
                _ => "move-ack",
            };
            if args.len() != count || format.is_some() {
                return Err(ParseFailure {
                    format: format.unwrap_or_default(),
                    command: Some(command),
                    error: CliError::usage(USAGE),
                });
            }
            Ok(ParsedInvocation {
                format: OutputFormat::Human,
                invocation: match command {
                    "move-inspect" => Invocation::MoveInspect(args),
                    "move-legacy-inspect" => Invocation::MoveLegacyInspect(args),
                    "move-adopt" => Invocation::MoveAdopt(args),
                    "move-recover" => Invocation::MoveRecover(args),
                    _ => Invocation::MoveAck(args),
                },
            })
        }
        Some("conflict-sources" | "conflict-resolve") => {
            let name = command_arg.to_str().unwrap_or_default();
            let args: Vec<_> = iter.cloned().collect();
            let count = if name == "conflict-sources" { 2 } else { 6 };
            if args.len() != count || format.is_some() {
                return Err(ParseFailure {
                    format: format.unwrap_or_default(),
                    command: if count == 2 {
                        Some("conflict-sources")
                    } else {
                        Some("conflict-resolve")
                    },
                    error: CliError::usage(USAGE),
                });
            }
            Ok(ParsedInvocation {
                format: OutputFormat::Human,
                invocation: if count == 2 {
                    Invocation::ConflictSources(args)
                } else {
                    Invocation::ConflictResolve(args)
                },
            })
        }
        Some("files") => parse_vault_invocation(
            VaultCommandSpec {
                name: "files",
                allow_today: false,
                positional: PositionalArg::None,
            },
            &mut iter,
            format,
            |parsed| Invocation::Files(parsed.files),
        ),
        Some("diagnose") => parse_vault_invocation(
            VaultCommandSpec {
                name: "diagnose",
                allow_today: false,
                positional: PositionalArg::None,
            },
            &mut iter,
            format,
            |parsed| Invocation::Diagnose(parsed.files),
        ),
        Some("list") => parse_vault_invocation(
            VaultCommandSpec {
                name: "list",
                allow_today: true,
                positional: PositionalArg::None,
            },
            &mut iter,
            format,
            |parsed| {
                Invocation::List(ListRequest {
                    files: parsed.files,
                    today: parsed.today,
                })
            },
        ),
        Some("show") => parse_vault_invocation(
            VaultCommandSpec {
                name: "show",
                allow_today: false,
                positional: PositionalArg::Required("ID_OR_KEY"),
            },
            &mut iter,
            format,
            |parsed| {
                Invocation::Show(ShowRequest {
                    files: parsed.files,
                    selector: parsed.positional.unwrap_or_default(),
                })
            },
        ),
        Some("search") => parse_vault_invocation(
            VaultCommandSpec {
                name: "search",
                allow_today: false,
                positional: PositionalArg::Required("TEXT"),
            },
            &mut iter,
            format,
            |parsed| {
                Invocation::Search(SearchRequest {
                    files: parsed.files,
                    text: parsed.positional.unwrap_or_default(),
                })
            },
        ),
        Some("query") => parse_vault_invocation(
            VaultCommandSpec {
                name: "query",
                allow_today: true,
                positional: PositionalArg::Required("QUERY"),
            },
            &mut iter,
            format,
            |parsed| {
                Invocation::Query(QueryRequest {
                    files: parsed.files,
                    query: parsed.positional.unwrap_or_default(),
                    today: parsed.today,
                })
            },
        ),
        Some("summary") => parse_vault_invocation(
            VaultCommandSpec {
                name: "summary",
                allow_today: false,
                positional: PositionalArg::Optional,
            },
            &mut iter,
            format,
            |parsed| {
                Invocation::Summary(SummaryRequest {
                    files: parsed.files,
                    target: parsed.positional,
                })
            },
        ),
        Some("context") => parse_vault_invocation(
            VaultCommandSpec {
                name: "context",
                allow_today: false,
                positional: PositionalArg::Required("ID_OR_KEY"),
            },
            &mut iter,
            format,
            |parsed| {
                Invocation::Context(ContextRequest {
                    files: parsed.files,
                    selector: parsed.positional.unwrap_or_default(),
                })
            },
        ),
        Some("views") => parse_vault_invocation(
            VaultCommandSpec {
                name: "views",
                allow_today: false,
                positional: PositionalArg::None,
            },
            &mut iter,
            format,
            |parsed| Invocation::Views(parsed.files),
        ),
        Some("git-links") => parse_git_links_args(&mut iter, format),
        Some("copy-branch") => parse_copy_branch_args(&mut iter, format),
        Some("mcp") => parse_mcp_args(&mut iter, format),
        _ => {
            let unknown = command_arg.to_string_lossy();
            Err(ParseFailure {
                format: resolve_error_format(format, iter.as_slice()),
                command: None,
                error: CliError::usage(format!("unknown command {unknown:?}\n{USAGE}")),
            })
        }
    }
}

fn parse_preview_args(
    iter: &mut std::slice::Iter<'_, OsString>,
    mut format: Option<OutputFormat>,
) -> Result<ParsedInvocation, ParseFailure> {
    let name = "preview";
    let fail =
        |error: CliError, remaining: &[OsString], format: Option<OutputFormat>| ParseFailure {
            format: resolve_error_format(format, remaining),
            command: Some(name),
            error,
        };
    let mut vault = None;
    let mut positionals = Vec::new();
    let mut options_ended = false;
    while let Some(arg) = iter.next() {
        let option = arg.to_string_lossy();
        if !options_ended {
            if matches!(option.as_ref(), "--help" | "-h") {
                return Ok(ParsedInvocation {
                    format: OutputFormat::Human,
                    invocation: Invocation::Help,
                });
            }
            if option.as_ref() == "--" {
                options_ended = true;
                continue;
            }
            match try_parse_format_flag(option.as_ref(), iter, &mut format) {
                Ok(true) => continue,
                Ok(false) => {}
                Err(error) => return Err(fail(error, iter.as_slice(), format)),
            }
            match option.as_ref() {
                "--vault" if vault.is_none() => {
                    let path = next_path(iter, "--vault")
                        .map_err(|error| fail(error, iter.as_slice(), format))?;
                    vault = Some(path);
                    continue;
                }
                "--vault" => {
                    return Err(fail(
                        CliError::usage("specify --vault only once"),
                        iter.as_slice(),
                        format,
                    ));
                }
                raw if raw.starts_with('-') => {
                    return Err(fail(
                        CliError::usage(format!("unknown option {raw:?}\n{USAGE}")),
                        iter.as_slice(),
                        format,
                    ));
                }
                _ => {}
            }
        }
        let text = arg.to_str().ok_or_else(|| {
            fail(
                CliError::usage(format!("non-UTF-8 argument {option:?}")),
                iter.as_slice(),
                format,
            )
        })?;
        positionals.push(text.to_owned());
        if positionals.len() > 2 {
            return Err(fail(
                CliError::usage(format!("unexpected argument {text:?}\n{USAGE}")),
                iter.as_slice(),
                format,
            ));
        }
    }
    if positionals.is_empty() {
        return Err(fail(
            CliError::usage(format!("preview requires METHOD [PARAMS_JSON]\n{USAGE}")),
            &[],
            format,
        ));
    }
    let method = positionals.remove(0);
    let params = positionals.pop();
    Ok(ParsedInvocation {
        format: format.unwrap_or_default(),
        invocation: Invocation::Preview(PreviewRequest {
            vault: vault.unwrap_or_else(|| PathBuf::from(".")),
            method,
            params,
        }),
    })
}

fn parse_index_rebuild_args(
    iter: &mut std::slice::Iter<'_, OsString>,
    mut format: Option<OutputFormat>,
) -> Result<ParsedInvocation, ParseFailure> {
    let name = "index-rebuild";
    let fail =
        |error: CliError, remaining: &[OsString], format: Option<OutputFormat>| ParseFailure {
            format: resolve_error_format(format, remaining),
            command: Some(name),
            error,
        };
    let mut vault = None;
    let mut excludes = Vec::new();
    let mut index = None;
    while let Some(arg) = iter.next() {
        let option = arg.to_string_lossy();
        if matches!(option.as_ref(), "--help" | "-h") {
            return Ok(ParsedInvocation {
                format: OutputFormat::Human,
                invocation: Invocation::Help,
            });
        }
        match try_parse_format_flag(option.as_ref(), iter, &mut format) {
            Ok(true) => continue,
            Ok(false) => {}
            Err(error) => return Err(fail(error, iter.as_slice(), format)),
        }
        match option.as_ref() {
            "--vault" if vault.is_none() => {
                let path = next_path(iter, "--vault")
                    .map_err(|error| fail(error, iter.as_slice(), format))?;
                vault = Some(path);
            }
            "--vault" => {
                return Err(fail(
                    CliError::usage("specify --vault only once"),
                    iter.as_slice(),
                    format,
                ));
            }
            "--exclude" => {
                let path = next_path(iter, "--exclude")
                    .map_err(|error| fail(error, iter.as_slice(), format))?;
                let normalized = files::normalize_exclude(path)
                    .map_err(|error| fail(error, iter.as_slice(), format))?;
                excludes.push(normalized);
            }
            "--index" if index.is_none() => {
                let path = next_path(iter, "--index")
                    .map_err(|error| fail(error, iter.as_slice(), format))?;
                index = Some(path);
            }
            "--index" => {
                return Err(fail(
                    CliError::usage("specify --index only once"),
                    iter.as_slice(),
                    format,
                ));
            }
            raw if raw.starts_with('-') => {
                return Err(fail(
                    CliError::usage(format!("unknown option {raw:?}\n{USAGE}")),
                    iter.as_slice(),
                    format,
                ));
            }
            _ => {
                return Err(fail(
                    CliError::usage(format!("unexpected argument {option:?}\n{USAGE}")),
                    iter.as_slice(),
                    format,
                ));
            }
        }
    }
    let Some(index) = index else {
        return Err(fail(
            CliError::usage(format!("index rebuild requires --index PATH\n{USAGE}")),
            &[],
            format,
        ));
    };
    Ok(ParsedInvocation {
        format: format.unwrap_or_default(),
        invocation: Invocation::IndexRebuild(IndexRebuildRequest {
            files: FilesRequest {
                vault: vault.unwrap_or_else(|| PathBuf::from(".")),
                excludes,
            },
            index,
        }),
    })
}

fn parse_git_links_args(
    iter: &mut std::slice::Iter<'_, OsString>,
    mut format: Option<OutputFormat>,
) -> Result<ParsedInvocation, ParseFailure> {
    let name = "git-links";
    let mut vault = None;
    let mut excludes = Vec::new();
    let mut repo = None;
    let mut cache = None;
    let mut task = None;
    let mut max_commits = None;
    let mut refresh = false;
    while let Some(arg) = iter.next() {
        let option = arg.to_string_lossy();
        let fail =
            |error: CliError, remaining: &[OsString], format: Option<OutputFormat>| ParseFailure {
                format: resolve_error_format(format, remaining),
                command: Some(name),
                error,
            };
        if matches!(option.as_ref(), "--help" | "-h") {
            return Ok(ParsedInvocation {
                format: OutputFormat::Human,
                invocation: Invocation::Help,
            });
        }
        match try_parse_format_flag(option.as_ref(), iter, &mut format) {
            Ok(true) => continue,
            Ok(false) => {}
            Err(error) => return Err(fail(error, iter.as_slice(), format)),
        }
        match option.as_ref() {
            "--vault" if vault.is_none() => {
                let path = next_path(iter, "--vault")
                    .map_err(|error| fail(error, iter.as_slice(), format))?;
                vault = Some(path);
            }
            "--vault" => {
                return Err(fail(
                    CliError::usage("specify --vault only once"),
                    iter.as_slice(),
                    format,
                ));
            }
            "--exclude" => {
                let path = next_path(iter, "--exclude")
                    .map_err(|error| fail(error, iter.as_slice(), format))?;
                let normalized = files::normalize_exclude(path)
                    .map_err(|error| fail(error, iter.as_slice(), format))?;
                excludes.push(normalized);
            }
            "--repo" if repo.is_none() => {
                let path = next_path(iter, "--repo")
                    .map_err(|error| fail(error, iter.as_slice(), format))?;
                repo = Some(path);
            }
            "--repo" => {
                return Err(fail(
                    CliError::usage("specify --repo only once"),
                    iter.as_slice(),
                    format,
                ));
            }
            "--cache" if cache.is_none() => {
                let path = next_path(iter, "--cache")
                    .map_err(|error| fail(error, iter.as_slice(), format))?;
                cache = Some(path);
            }
            "--cache" => {
                return Err(fail(
                    CliError::usage("specify --cache only once"),
                    iter.as_slice(),
                    format,
                ));
            }
            "--task" if task.is_none() => {
                let value = next_str(iter, "--task", "an ID or EXP_KEY")
                    .map_err(|error| fail(error, iter.as_slice(), format))?;
                task = Some(value.to_owned());
            }
            "--task" => {
                return Err(fail(
                    CliError::usage("specify --task only once"),
                    iter.as_slice(),
                    format,
                ));
            }
            "--max-commits" if max_commits.is_none() => {
                let value = next_str(iter, "--max-commits", "a positive integer")
                    .map_err(|error| fail(error, iter.as_slice(), format))?;
                let parsed = value.parse::<usize>().map_err(|_| {
                    fail(
                        CliError::validation(format!("invalid max commits {value:?}")),
                        iter.as_slice(),
                        format,
                    )
                })?;
                max_commits = Some(parsed);
            }
            "--max-commits" => {
                return Err(fail(
                    CliError::usage("specify --max-commits only once"),
                    iter.as_slice(),
                    format,
                ));
            }
            "--refresh" if !refresh => refresh = true,
            "--refresh" => {
                return Err(fail(
                    CliError::usage("specify --refresh only once"),
                    iter.as_slice(),
                    format,
                ));
            }
            raw if raw.starts_with('-') => {
                return Err(fail(
                    CliError::usage(format!("unknown option {raw:?}\n{USAGE}")),
                    iter.as_slice(),
                    format,
                ));
            }
            _ => {
                return Err(fail(
                    CliError::usage(format!("unexpected argument {option:?}\n{USAGE}")),
                    iter.as_slice(),
                    format,
                ));
            }
        }
    }
    let mut request = GitLinksRequest::new(FilesRequest {
        vault: vault.unwrap_or_else(|| PathBuf::from(".")),
        excludes,
    });
    request.repo = repo;
    request.cache = cache;
    request.refresh = refresh;
    request.task = task;
    request.max_commits = max_commits.unwrap_or(DEFAULT_MAX_COMMITS);
    Ok(ParsedInvocation {
        format: format.unwrap_or_default(),
        invocation: Invocation::GitLinks(request),
    })
}

fn parse_copy_branch_args(
    iter: &mut std::slice::Iter<'_, OsString>,
    mut format: Option<OutputFormat>,
) -> Result<ParsedInvocation, ParseFailure> {
    let name = "copy-branch";
    let mut vault = None;
    let mut excludes = Vec::new();
    let mut repo = None;
    let mut slug = None;
    let mut selector = None;
    let mut options_ended = false;
    while let Some(arg) = iter.next() {
        let option = arg.to_string_lossy();
        let fail =
            |error: CliError, remaining: &[OsString], format: Option<OutputFormat>| ParseFailure {
                format: resolve_error_format(format, remaining),
                command: Some(name),
                error,
            };
        if !options_ended {
            if matches!(option.as_ref(), "--help" | "-h") {
                return Ok(ParsedInvocation {
                    format: OutputFormat::Human,
                    invocation: Invocation::Help,
                });
            }
            if option.as_ref() == "--" {
                options_ended = true;
                continue;
            }
            match try_parse_format_flag(option.as_ref(), iter, &mut format) {
                Ok(true) => continue,
                Ok(false) => {}
                Err(error) => return Err(fail(error, iter.as_slice(), format)),
            }
            match option.as_ref() {
                "--vault" if vault.is_none() => {
                    let path = next_path(iter, "--vault")
                        .map_err(|error| fail(error, iter.as_slice(), format))?;
                    vault = Some(path);
                    continue;
                }
                "--vault" => {
                    return Err(fail(
                        CliError::usage("specify --vault only once"),
                        iter.as_slice(),
                        format,
                    ));
                }
                "--exclude" => {
                    let path = next_path(iter, "--exclude")
                        .map_err(|error| fail(error, iter.as_slice(), format))?;
                    let normalized = files::normalize_exclude(path)
                        .map_err(|error| fail(error, iter.as_slice(), format))?;
                    excludes.push(normalized);
                    continue;
                }
                "--repo" if repo.is_none() => {
                    let path = next_path(iter, "--repo")
                        .map_err(|error| fail(error, iter.as_slice(), format))?;
                    repo = Some(path);
                    continue;
                }
                "--repo" => {
                    return Err(fail(
                        CliError::usage("specify --repo only once"),
                        iter.as_slice(),
                        format,
                    ));
                }
                "--slug" if slug.is_none() => {
                    let value = next_str(iter, "--slug", "a branch slug")
                        .map_err(|error| fail(error, iter.as_slice(), format))?;
                    slug = Some(value.to_owned());
                    continue;
                }
                "--slug" => {
                    return Err(fail(
                        CliError::usage("specify --slug only once"),
                        iter.as_slice(),
                        format,
                    ));
                }
                raw if raw.starts_with('-') => {
                    return Err(fail(
                        CliError::usage(format!("unknown option {raw:?}\n{USAGE}")),
                        iter.as_slice(),
                        format,
                    ));
                }
                _ => {}
            }
        }
        let text = arg.to_str().ok_or_else(|| {
            fail(
                CliError::usage(format!("non-UTF-8 argument {option:?}")),
                iter.as_slice(),
                format,
            )
        })?;
        if selector.is_some() {
            return Err(fail(
                CliError::usage(format!("unexpected argument {text:?}\n{USAGE}")),
                iter.as_slice(),
                format,
            ));
        }
        selector = Some(text.to_owned());
    }
    let Some(selector) = selector else {
        return Err(ParseFailure {
            format: format.unwrap_or_default(),
            command: Some(name),
            error: CliError::usage(format!("copy-branch requires <ID_OR_KEY>\n{USAGE}")),
        });
    };
    Ok(ParsedInvocation {
        format: format.unwrap_or_default(),
        invocation: Invocation::CopyBranch(CopyBranchRequest {
            files: FilesRequest {
                vault: vault.unwrap_or_else(|| PathBuf::from(".")),
                excludes,
            },
            selector,
            slug,
            repo,
        }),
    })
}

fn parse_mcp_args(
    iter: &mut std::slice::Iter<'_, OsString>,
    format: Option<OutputFormat>,
) -> Result<ParsedInvocation, ParseFailure> {
    let fail = |error: CliError, remaining: &[OsString]| ParseFailure {
        format: resolve_error_format(format, remaining),
        command: Some("mcp"),
        error,
    };
    if format.is_some() {
        return Err(fail(
            CliError::usage(
                "mcp uses the stdio JSON-RPC protocol and does not accept --json or --format",
            ),
            iter.as_slice(),
        ));
    }
    let mut vault = None;
    let mut excludes = Vec::new();
    let mut lock_dir = None;
    while let Some(arg) = iter.next() {
        let option = arg.to_string_lossy();
        if matches!(option.as_ref(), "--help" | "-h") {
            return Ok(ParsedInvocation {
                format: OutputFormat::Human,
                invocation: Invocation::Help,
            });
        }
        match option.as_ref() {
            "--vault" if vault.is_none() => {
                let path =
                    next_path(iter, "--vault").map_err(|error| fail(error, iter.as_slice()))?;
                vault = Some(path);
            }
            "--vault" => {
                return Err(fail(
                    CliError::usage("specify --vault only once"),
                    iter.as_slice(),
                ));
            }
            "--lock-dir" if lock_dir.is_none() => {
                let path =
                    next_path(iter, "--lock-dir").map_err(|error| fail(error, iter.as_slice()))?;
                lock_dir = Some(path);
            }
            "--lock-dir" => {
                return Err(fail(
                    CliError::usage("specify --lock-dir only once"),
                    iter.as_slice(),
                ));
            }
            "--exclude" => {
                let path =
                    next_path(iter, "--exclude").map_err(|error| fail(error, iter.as_slice()))?;
                let normalized =
                    files::normalize_exclude(path).map_err(|error| fail(error, iter.as_slice()))?;
                excludes.push(normalized);
            }
            raw if raw.starts_with('-') => {
                return Err(fail(
                    CliError::usage(format!("unknown option {raw:?}\n{USAGE}")),
                    iter.as_slice(),
                ));
            }
            _ => {
                return Err(fail(
                    CliError::usage(format!("unexpected argument {option:?}\n{USAGE}")),
                    iter.as_slice(),
                ));
            }
        }
    }
    let Some(lock_dir) = lock_dir else {
        return Err(fail(
            CliError::usage(format!("mcp requires --lock-dir PATH\n{USAGE}")),
            &[],
        ));
    };
    Ok(ParsedInvocation {
        format: OutputFormat::Human,
        invocation: Invocation::Mcp(crate::mcp::Config {
            files: FilesRequest {
                vault: vault.unwrap_or_else(|| PathBuf::from(".")),
                excludes,
            },
            lock_dir,
        }),
    })
}

fn parse_template_preview(
    iter: &mut std::slice::Iter<'_, OsString>,
    mut format: Option<OutputFormat>,
) -> Result<ParsedInvocation, ParseFailure> {
    let name = "template-preview";
    let fail = |error, remaining: &[OsString], format: Option<OutputFormat>| ParseFailure {
        format: resolve_error_format(format, remaining),
        command: Some(name),
        error,
    };
    let mut vault = None;
    let mut excludes = Vec::new();
    let mut positional = Vec::new();
    let mut options_ended = false;
    while let Some(arg) = iter.next() {
        let option = arg.to_string_lossy();
        if !options_ended {
            if matches!(option.as_ref(), "--help" | "-h") {
                return Ok(ParsedInvocation {
                    format: OutputFormat::Human,
                    invocation: Invocation::Help,
                });
            }
            if option.as_ref() == "--" {
                options_ended = true;
                continue;
            }
            match try_parse_format_flag(option.as_ref(), iter, &mut format) {
                Ok(true) => continue,
                Ok(false) => {}
                Err(error) => return Err(fail(error, iter.as_slice(), format)),
            }
            match option.as_ref() {
                "--vault" if vault.is_none() => {
                    let path = next_path(iter, "--vault")
                        .map_err(|error| fail(error, iter.as_slice(), format))?;
                    vault = Some(path);
                    continue;
                }
                "--vault" => {
                    return Err(fail(
                        CliError::usage("specify --vault only once"),
                        iter.as_slice(),
                        format,
                    ));
                }
                "--exclude" => {
                    let path = next_path(iter, "--exclude")
                        .map_err(|error| fail(error, iter.as_slice(), format))?;
                    let normalized = files::normalize_exclude(path)
                        .map_err(|error| fail(error, iter.as_slice(), format))?;
                    excludes.push(normalized);
                    continue;
                }
                raw if raw.starts_with('-') => {
                    return Err(fail(
                        CliError::usage(format!("unknown option {raw:?}\n{USAGE}")),
                        iter.as_slice(),
                        format,
                    ));
                }
                _ => {}
            }
        }
        let text = arg.to_str().ok_or_else(|| {
            fail(
                CliError::usage(format!("non-UTF-8 argument {option:?}")),
                iter.as_slice(),
                format,
            )
        })?;
        positional.push(text.to_owned());
    }
    if !(3..=4).contains(&positional.len()) {
        return Err(fail(
            CliError::usage(format!(
                "{name} requires TEMPLATE FILE TITLE [STATE]\n{USAGE}"
            )),
            &[],
            format,
        ));
    }
    let state = if positional.len() == 4 {
        positional.pop()
    } else {
        None
    };
    let title = positional.pop().expect("three positionals");
    let file = positional.pop().expect("three positionals");
    let template = positional.pop().expect("three positionals");
    Ok(ParsedInvocation {
        format: format.unwrap_or_default(),
        invocation: Invocation::TemplatePreview(TemplatePreviewRequest {
            files: FilesRequest {
                vault: vault.unwrap_or_else(|| PathBuf::from(".")),
                excludes,
            },
            template,
            file,
            title,
            state,
        }),
    })
}

fn parse_transition_command(
    name: &'static str,
    min_args: usize,
    max_args: usize,
    iter: &mut std::slice::Iter<'_, OsString>,
    mut format: Option<OutputFormat>,
    build: impl FnOnce(Vec<OsString>) -> Invocation,
) -> Result<ParsedInvocation, ParseFailure> {
    let fail =
        |error: CliError, remaining: &[OsString], format: Option<OutputFormat>| ParseFailure {
            format: resolve_error_format(format, remaining),
            command: Some(name),
            error,
        };
    let mut at: Option<String> = None;
    let mut options_ended = false;
    while let Some(arg) = iter.clone().next() {
        let option = arg.to_string_lossy();
        if matches!(option.as_ref(), "--help" | "-h") {
            return Ok(ParsedInvocation {
                format: OutputFormat::Human,
                invocation: Invocation::Help,
            });
        }
        if option == "--" {
            iter.next();
            options_ended = true;
            break;
        }
        if option == "--at" {
            iter.next();
            let value = iter
                .next()
                .and_then(|value| value.to_str())
                .ok_or_else(|| {
                    fail(
                        CliError::usage("--at requires a local time value YYYY-MM-DD HH:MM"),
                        iter.as_slice(),
                        format,
                    )
                })?;
            if at.replace(value.to_owned()).is_some() {
                return Err(fail(
                    CliError::usage("specify --at only once"),
                    iter.as_slice(),
                    format,
                ));
            }
            continue;
        }
        if option != "--json" && option != "--format" {
            break;
        }
        iter.next();
        try_parse_format_flag(&option, iter, &mut format)
            .map_err(|error| fail(error, iter.as_slice(), format))?;
    }
    let mut args: Vec<_> = iter.cloned().collect();
    if !options_ended {
        loop {
            if args
                .last()
                .is_some_and(|arg| arg == "--help" || arg == "-h")
            {
                return Ok(ParsedInvocation {
                    format: OutputFormat::Human,
                    invocation: Invocation::Help,
                });
            }
            if args.last().is_some_and(|arg| arg == "--json") {
                args.pop();
                if format.replace(OutputFormat::Json).is_some() {
                    return Err(fail(
                        CliError::usage("specify output format only once"),
                        &args,
                        format,
                    ));
                }
            } else if args.last().is_some_and(|arg| arg == "--format") {
                return Err(fail(
                    CliError::usage(format!("--format requires human or json\n{USAGE}")),
                    &args,
                    format,
                ));
            } else if args.len() >= 2 && args[args.len() - 2] == "--format" {
                let value = args.pop().unwrap_or_default();
                args.pop();
                let parsed = value
                    .to_str()
                    .and_then(OutputFormat::parse)
                    .ok_or_else(|| {
                        fail(
                            CliError::usage("expected human or json output format"),
                            &args,
                            format,
                        )
                    })?;
                if let Some(previous) = format.replace(parsed) {
                    let error_format = if matches!(previous, OutputFormat::Json)
                        || matches!(parsed, OutputFormat::Json)
                    {
                        OutputFormat::Json
                    } else {
                        parsed
                    };
                    return Err(ParseFailure {
                        format: error_format,
                        command: Some(name),
                        error: CliError::usage("specify output format only once"),
                    });
                }
            } else if args.len() >= 2 && args[args.len() - 2] == "--at" {
                let value = args.pop().unwrap_or_default();
                args.pop();
                let value = value
                    .to_str()
                    .ok_or_else(|| {
                        fail(
                            CliError::usage("--at requires a UTF-8 local time value"),
                            &args,
                            format,
                        )
                    })?
                    .to_owned();
                if at.replace(value).is_some() {
                    return Err(fail(
                        CliError::usage("specify --at only once"),
                        &args,
                        format,
                    ));
                }
            } else {
                break;
            }
        }
    }
    if !(min_args..=max_args).contains(&args.len()) {
        return Err(fail(CliError::usage(USAGE), &args, format));
    }
    let Some(at) = at else {
        return Err(fail(
            CliError::usage(format!(
                "{name} requires --at \"YYYY-MM-DD HH:MM\" explicit local completion time"
            )),
            &args,
            format,
        ));
    };
    args.push(OsString::from(at));
    Ok(ParsedInvocation {
        format: format.unwrap_or_default(),
        invocation: build(args),
    })
}

fn parse_mutation_command(
    name: &'static str,
    min_args: usize,
    max_args: usize,
    allow_literal_last_arg: bool,
    iter: &mut std::slice::Iter<'_, OsString>,
    mut format: Option<OutputFormat>,
    build: impl FnOnce(Vec<OsString>) -> Invocation,
) -> Result<ParsedInvocation, ParseFailure> {
    let mut options_ended = false;
    while let Some(arg) = iter.clone().next() {
        let option = arg.to_string_lossy();
        if matches!(option.as_ref(), "--help" | "-h") {
            return Ok(ParsedInvocation {
                format: OutputFormat::Human,
                invocation: Invocation::Help,
            });
        }
        if option == "--" {
            iter.next();
            options_ended = true;
            break;
        }
        if option != "--json" && option != "--format" {
            break;
        }
        iter.next();
        try_parse_format_flag(&option, iter, &mut format).map_err(|error| ParseFailure {
            format: resolve_error_format(format, iter.as_slice()),
            command: Some(name),
            error,
        })?;
    }
    let mut args: Vec<_> = iter.cloned().collect();
    if !options_ended {
        loop {
            let protect_last = allow_literal_last_arg && args.len() == min_args;
            if !protect_last
                && args
                    .last()
                    .is_some_and(|arg| arg == "--help" || arg == "-h")
            {
                return Ok(ParsedInvocation {
                    format: OutputFormat::Human,
                    invocation: Invocation::Help,
                });
            }
            if !protect_last && args.last().is_some_and(|arg| arg == "--json") {
                args.pop();
                if format.replace(OutputFormat::Json).is_some() {
                    return Err(ParseFailure {
                        format: OutputFormat::Json,
                        command: Some(name),
                        error: CliError::usage("specify output format only once"),
                    });
                }
            } else if !protect_last && args.last().is_some_and(|arg| arg == "--format") {
                return Err(ParseFailure {
                    format: resolve_error_format(format, &args),
                    command: Some(name),
                    error: CliError::usage(format!("--format requires human or json\n{USAGE}")),
                });
            } else if args.len() >= 2 && args[args.len() - 2] == "--format" {
                let value = args.pop().unwrap_or_default();
                args.pop();
                let parsed = value
                    .to_str()
                    .and_then(OutputFormat::parse)
                    .ok_or_else(|| ParseFailure {
                        format: resolve_error_format(format, &args),
                        command: Some(name),
                        error: CliError::usage("expected human or json output format"),
                    })?;
                if let Some(previous) = format.replace(parsed) {
                    let error_format = if matches!(previous, OutputFormat::Json)
                        || matches!(parsed, OutputFormat::Json)
                    {
                        OutputFormat::Json
                    } else {
                        parsed
                    };
                    return Err(ParseFailure {
                        format: error_format,
                        command: Some(name),
                        error: CliError::usage("specify output format only once"),
                    });
                }
            } else {
                break;
            }
        }
    }
    if !(min_args..=max_args).contains(&args.len()) {
        return Err(ParseFailure {
            format: if options_ended {
                format.unwrap_or_default()
            } else {
                resolve_error_format(format, &args)
            },
            command: Some(name),
            error: CliError::usage(USAGE),
        });
    }
    Ok(ParsedInvocation {
        format: format.unwrap_or_default(),
        invocation: build(args),
    })
}

fn parse_flagless_command(
    command: &'static str,
    invocation: Invocation,
    iter: &mut std::slice::Iter<'_, OsString>,
    mut format: Option<OutputFormat>,
) -> Result<ParsedInvocation, ParseFailure> {
    while let Some(arg) = iter.next() {
        let option = arg.to_string_lossy();
        if matches!(option.as_ref(), "--help" | "-h") {
            return Ok(ParsedInvocation {
                format: OutputFormat::Human,
                invocation: Invocation::Help,
            });
        }
        match try_parse_format_flag(option.as_ref(), iter, &mut format) {
            Ok(true) => {}
            Ok(false) => {
                return Err(ParseFailure {
                    format: resolve_error_format(format, iter.as_slice()),
                    command: Some(command),
                    error: CliError::usage(format!("unknown option {option:?}\n{USAGE}")),
                });
            }
            Err(error) => {
                return Err(ParseFailure {
                    format: resolve_error_format(format, iter.as_slice()),
                    command: Some(command),
                    error,
                });
            }
        }
    }

    Ok(ParsedInvocation {
        format: format.unwrap_or_default(),
        invocation,
    })
}

fn parse_vault_invocation(
    spec: VaultCommandSpec,
    iter: &mut std::slice::Iter<'_, OsString>,
    format: Option<OutputFormat>,
    build: impl FnOnce(ParsedVaultArgs) -> Invocation,
) -> Result<ParsedInvocation, ParseFailure> {
    match parse_vault_args(spec, iter, format)? {
        Some(parsed) => Ok(ParsedInvocation {
            format: parsed.format,
            invocation: build(parsed),
        }),
        None => Ok(ParsedInvocation {
            format: OutputFormat::Human,
            invocation: Invocation::Help,
        }),
    }
}

fn parse_vault_args(
    spec: VaultCommandSpec,
    iter: &mut std::slice::Iter<'_, OsString>,
    mut format: Option<OutputFormat>,
) -> Result<Option<ParsedVaultArgs>, ParseFailure> {
    let mut vault = None;
    let mut excludes = Vec::new();
    let mut today = None;
    let mut positional = None;
    let mut options_ended = false;

    while let Some(arg) = iter.next() {
        let option = arg.to_string_lossy();
        let fail = |error, remaining: &[OsString], format: Option<OutputFormat>| ParseFailure {
            format: resolve_error_format(format, remaining),
            command: Some(spec.name),
            error,
        };

        if !options_ended {
            if matches!(option.as_ref(), "--help" | "-h") {
                return Ok(None);
            }
            if option.as_ref() == "--" {
                options_ended = true;
                continue;
            }
            match try_parse_format_flag(option.as_ref(), iter, &mut format) {
                Ok(true) => continue,
                Ok(false) => {}
                Err(error) => return Err(fail(error, iter.as_slice(), format)),
            }

            match option.as_ref() {
                "--vault" if vault.is_none() => {
                    let path = next_path(iter, "--vault")
                        .map_err(|error| fail(error, iter.as_slice(), format))?;
                    vault = Some(path);
                    continue;
                }
                "--vault" => {
                    return Err(fail(
                        CliError::usage("specify --vault only once"),
                        iter.as_slice(),
                        format,
                    ));
                }
                "--exclude" => {
                    let path = next_path(iter, "--exclude")
                        .map_err(|error| fail(error, iter.as_slice(), format))?;
                    let normalized = files::normalize_exclude(path)
                        .map_err(|error| fail(error, iter.as_slice(), format))?;
                    excludes.push(normalized);
                    continue;
                }
                "--today" if spec.allow_today && today.is_none() => {
                    let value = next_str(iter, "--today", "a YYYY-MM-DD date")
                        .map_err(|error| fail(error, iter.as_slice(), format))?;
                    let parsed_date = date::parse_iso_date(value)
                        .map_err(|error| fail(error, iter.as_slice(), format))?;
                    today = Some(parsed_date);
                    continue;
                }
                "--today" if spec.allow_today => {
                    return Err(fail(
                        CliError::usage("specify --today only once"),
                        iter.as_slice(),
                        format,
                    ));
                }
                raw if raw.starts_with('-') => {
                    return Err(fail(
                        CliError::usage(format!("unknown option {raw:?}\n{USAGE}")),
                        iter.as_slice(),
                        format,
                    ));
                }
                _ => {}
            }
        }

        match spec.positional {
            PositionalArg::None => {
                return Err(fail(
                    CliError::usage(format!("unknown option {option:?}\n{USAGE}")),
                    iter.as_slice(),
                    format,
                ));
            }
            PositionalArg::Optional | PositionalArg::Required(_) if positional.is_none() => {
                let text = arg.to_str().ok_or_else(|| {
                    fail(
                        CliError::usage(format!("non-UTF-8 argument {option:?}")),
                        iter.as_slice(),
                        format,
                    )
                })?;
                positional = Some(text.to_owned());
            }
            PositionalArg::Optional | PositionalArg::Required(_) => {
                return Err(fail(
                    CliError::usage(format!("unexpected argument {option:?}\n{USAGE}")),
                    iter.as_slice(),
                    format,
                ));
            }
        }
    }

    if let PositionalArg::Required(label) = spec.positional
        && positional.is_none()
    {
        return Err(ParseFailure {
            format: format.unwrap_or_default(),
            command: Some(spec.name),
            error: CliError::usage(format!("{} requires <{label}>\n{USAGE}", spec.name)),
        });
    }

    Ok(Some(ParsedVaultArgs {
        format: format.unwrap_or_default(),
        files: FilesRequest {
            vault: vault.unwrap_or_else(|| PathBuf::from(".")),
            excludes,
        },
        today,
        positional,
    }))
}

fn next_path(iter: &mut std::slice::Iter<'_, OsString>, option: &str) -> Result<PathBuf, CliError> {
    iter.next()
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| CliError::usage(format!("{option} requires a path\n{USAGE}")))
}

fn next_str<'a>(
    iter: &mut std::slice::Iter<'a, OsString>,
    option: &str,
    expected: &str,
) -> Result<&'a str, CliError> {
    iter.next()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| CliError::usage(format!("{option} requires {expected}\n{USAGE}")))
}

fn try_parse_format_flag(
    option: &str,
    iter: &mut std::slice::Iter<'_, OsString>,
    format: &mut Option<OutputFormat>,
) -> Result<bool, CliError> {
    let parsed = match option {
        "--json" => OutputFormat::Json,
        "--format" => {
            let value = next_str(iter, "--format", "human or json")?;
            OutputFormat::parse(value).ok_or_else(|| {
                CliError::usage(format!(
                    "unsupported output format {value:?}; expected human or json"
                ))
            })?
        }
        _ => return Ok(false),
    };
    if format.replace(parsed).is_some() {
        return Err(CliError::usage("specify output format only once"));
    }
    Ok(true)
}

fn resolve_error_format(parsed: Option<OutputFormat>, remaining: &[OsString]) -> OutputFormat {
    match parsed {
        Some(format) => format,
        None if has_json_flag(remaining) => OutputFormat::Json,
        None => OutputFormat::Human,
    }
}

fn has_json_flag(args: &[OsString]) -> bool {
    let mut index = 0;
    while index < args.len() {
        match args[index].to_str() {
            Some("--") => break,
            Some("--json") => return true,
            Some("--format") => {
                if args.get(index + 1).and_then(|arg| arg.to_str()) == Some("json") {
                    return true;
                }
                index += 2;
                continue;
            }
            Some("--vault" | "--exclude" | "--today") => {
                index += 2;
                continue;
            }
            _ => {}
        }
        index += 1;
    }
    false
}
