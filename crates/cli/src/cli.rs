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

struct OptionScanner<'r, 'a> {
    command: &'static str,
    iter: &'r mut std::slice::Iter<'a, OsString>,
    format: Option<OutputFormat>,
    allow_format: bool,
    allow_double_dash: bool,
    options_ended: bool,
}

enum ScanItem<'a> {
    Help,
    Option(&'a OsString),
    Positional(&'a OsString),
}

impl<'r, 'a> OptionScanner<'r, 'a> {
    fn new(
        command: &'static str,
        iter: &'r mut std::slice::Iter<'a, OsString>,
        format: Option<OutputFormat>,
        allow_format: bool,
        allow_double_dash: bool,
    ) -> Self {
        Self {
            command,
            iter,
            format,
            allow_format,
            allow_double_dash,
            options_ended: false,
        }
    }

    fn next_item(&mut self) -> Result<Option<ScanItem<'a>>, ParseFailure> {
        while let Some(arg) = self.iter.next() {
            let option = arg.to_string_lossy();
            if !self.options_ended {
                if matches!(option.as_ref(), "--help" | "-h") {
                    return Ok(Some(ScanItem::Help));
                }
                if self.allow_double_dash && option.as_ref() == "--" {
                    self.options_ended = true;
                    continue;
                }
                if self.allow_format {
                    match try_parse_format_flag(option.as_ref(), self.iter, &mut self.format) {
                        Ok(true) => continue,
                        Ok(false) => {}
                        Err(error) => return Err(self.fail(error)),
                    }
                }
                if option.starts_with('-') {
                    return Ok(Some(ScanItem::Option(arg)));
                }
            }
            return Ok(Some(ScanItem::Positional(arg)));
        }
        Ok(None)
    }

    fn fail(&self, error: CliError) -> ParseFailure {
        ParseFailure {
            format: resolve_error_format(self.format, self.iter.as_slice()),
            command: Some(self.command),
            error,
        }
    }

    fn fail_eof(&self, error: CliError) -> ParseFailure {
        ParseFailure {
            format: self.format.unwrap_or_default(),
            command: Some(self.command),
            error,
        }
    }

    fn take_once_path(
        &mut self,
        slot: &mut Option<PathBuf>,
        flag: &str,
    ) -> Result<(), ParseFailure> {
        if slot.is_some() {
            return Err(self.fail(CliError::usage(format!("specify {flag} only once"))));
        }
        let path = next_path(self.iter, flag).map_err(|error| self.fail(error))?;
        *slot = Some(path);
        Ok(())
    }

    fn take_once_parsed<T>(
        &mut self,
        slot: &mut Option<T>,
        flag: &str,
        expected: &str,
        parse: impl FnOnce(&str) -> Result<T, CliError>,
    ) -> Result<(), ParseFailure> {
        if slot.is_some() {
            return Err(self.fail(CliError::usage(format!("specify {flag} only once"))));
        }
        let value = next_str(self.iter, flag, expected).map_err(|error| self.fail(error))?;
        let parsed = parse(value).map_err(|error| self.fail(error))?;
        *slot = Some(parsed);
        Ok(())
    }

    fn take_once_str(
        &mut self,
        slot: &mut Option<String>,
        flag: &str,
        expected: &str,
    ) -> Result<(), ParseFailure> {
        self.take_once_parsed(slot, flag, expected, |value| Ok(value.to_owned()))
    }

    fn take_once_flag(&mut self, slot: &mut bool, flag: &str) -> Result<(), ParseFailure> {
        if *slot {
            return Err(self.fail(CliError::usage(format!("specify {flag} only once"))));
        }
        *slot = true;
        Ok(())
    }

    fn utf8_positional(&self, arg: &'a OsString) -> Result<&'a str, ParseFailure> {
        arg.to_str().ok_or_else(|| {
            self.fail(CliError::usage(format!(
                "non-UTF-8 argument {:?}",
                arg.to_string_lossy()
            )))
        })
    }

    fn unknown_option(&self, raw: &str) -> ParseFailure {
        self.fail(CliError::usage(format!("unknown option {raw:?}\n{USAGE}")))
    }

    fn unexpected_arg(&self, raw: &str) -> ParseFailure {
        self.fail(CliError::usage(format!(
            "unexpected argument {raw:?}\n{USAGE}"
        )))
    }

    fn format(&self) -> OutputFormat {
        self.format.unwrap_or_default()
    }
}

#[derive(Default)]
struct VaultFlags {
    vault: Option<PathBuf>,
    excludes: Vec<PathBuf>,
}

impl VaultFlags {
    fn try_parse(
        &mut self,
        option: &str,
        scanner: &mut OptionScanner<'_, '_>,
        allow_exclude: bool,
    ) -> Result<bool, ParseFailure> {
        match option {
            "--vault" => {
                scanner.take_once_path(&mut self.vault, "--vault")?;
                Ok(true)
            }
            "--exclude" if allow_exclude => {
                let path =
                    next_path(scanner.iter, "--exclude").map_err(|error| scanner.fail(error))?;
                let normalized =
                    files::normalize_exclude(path).map_err(|error| scanner.fail(error))?;
                self.excludes.push(normalized);
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    fn into_files_request(self) -> FilesRequest {
        FilesRequest {
            vault: self.vault.unwrap_or_else(|| PathBuf::from(".")),
            excludes: self.excludes,
        }
    }
}

fn help_invocation() -> ParsedInvocation {
    ParsedInvocation {
        format: OutputFormat::Human,
        invocation: Invocation::Help,
    }
}

fn parse_preview_args(
    iter: &mut std::slice::Iter<'_, OsString>,
    format: Option<OutputFormat>,
) -> Result<ParsedInvocation, ParseFailure> {
    let mut scanner = OptionScanner::new("preview", iter, format, true, true);
    let mut vault_flags = VaultFlags::default();
    let mut positionals = Vec::new();
    while let Some(item) = scanner.next_item()? {
        match item {
            ScanItem::Help => return Ok(help_invocation()),
            ScanItem::Option(arg) => {
                let option = arg.to_string_lossy();
                if !vault_flags.try_parse(option.as_ref(), &mut scanner, false)? {
                    return Err(scanner.unknown_option(option.as_ref()));
                }
            }
            ScanItem::Positional(arg) => {
                let text = scanner.utf8_positional(arg)?;
                positionals.push(text.to_owned());
                if positionals.len() > 2 {
                    return Err(scanner.unexpected_arg(text));
                }
            }
        }
    }
    if positionals.is_empty() {
        return Err(scanner.fail_eof(CliError::usage(format!(
            "preview requires METHOD [PARAMS_JSON]\n{USAGE}"
        ))));
    }
    let method = positionals.remove(0);
    let params = positionals.pop();
    Ok(ParsedInvocation {
        format: scanner.format(),
        invocation: Invocation::Preview(PreviewRequest {
            vault: vault_flags.into_files_request().vault,
            method,
            params,
        }),
    })
}

fn parse_index_rebuild_args(
    iter: &mut std::slice::Iter<'_, OsString>,
    format: Option<OutputFormat>,
) -> Result<ParsedInvocation, ParseFailure> {
    let mut scanner = OptionScanner::new("index-rebuild", iter, format, true, false);
    let mut vault_flags = VaultFlags::default();
    let mut index = None;
    while let Some(item) = scanner.next_item()? {
        match item {
            ScanItem::Help => return Ok(help_invocation()),
            ScanItem::Option(arg) => {
                let option = arg.to_string_lossy();
                if vault_flags.try_parse(option.as_ref(), &mut scanner, true)? {
                    continue;
                }
                match option.as_ref() {
                    "--index" => scanner.take_once_path(&mut index, "--index")?,
                    raw => return Err(scanner.unknown_option(raw)),
                }
            }
            ScanItem::Positional(arg) => {
                return Err(scanner.unexpected_arg(arg.to_string_lossy().as_ref()));
            }
        }
    }
    let Some(index) = index else {
        return Err(scanner.fail_eof(CliError::usage(format!(
            "index rebuild requires --index PATH\n{USAGE}"
        ))));
    };
    Ok(ParsedInvocation {
        format: scanner.format(),
        invocation: Invocation::IndexRebuild(IndexRebuildRequest {
            files: vault_flags.into_files_request(),
            index,
        }),
    })
}

fn parse_git_links_args(
    iter: &mut std::slice::Iter<'_, OsString>,
    format: Option<OutputFormat>,
) -> Result<ParsedInvocation, ParseFailure> {
    let mut scanner = OptionScanner::new("git-links", iter, format, true, false);
    let mut vault_flags = VaultFlags::default();
    let mut repo = None;
    let mut cache = None;
    let mut task = None;
    let mut max_commits = None;
    let mut refresh = false;
    while let Some(item) = scanner.next_item()? {
        match item {
            ScanItem::Help => return Ok(help_invocation()),
            ScanItem::Option(arg) => {
                let option = arg.to_string_lossy();
                if vault_flags.try_parse(option.as_ref(), &mut scanner, true)? {
                    continue;
                }
                match option.as_ref() {
                    "--repo" => scanner.take_once_path(&mut repo, "--repo")?,
                    "--cache" => scanner.take_once_path(&mut cache, "--cache")?,
                    "--task" => scanner.take_once_str(&mut task, "--task", "an ID or EXP_KEY")?,
                    "--max-commits" => scanner.take_once_parsed(
                        &mut max_commits,
                        "--max-commits",
                        "a positive integer",
                        |value| {
                            value.parse::<usize>().map_err(|_| {
                                CliError::validation(format!("invalid max commits {value:?}"))
                            })
                        },
                    )?,
                    "--refresh" => scanner.take_once_flag(&mut refresh, "--refresh")?,
                    raw => return Err(scanner.unknown_option(raw)),
                }
            }
            ScanItem::Positional(arg) => {
                return Err(scanner.unexpected_arg(arg.to_string_lossy().as_ref()));
            }
        }
    }
    let mut request = GitLinksRequest::new(vault_flags.into_files_request());
    request.repo = repo;
    request.cache = cache;
    request.refresh = refresh;
    request.task = task;
    request.max_commits = max_commits.unwrap_or(DEFAULT_MAX_COMMITS);
    Ok(ParsedInvocation {
        format: scanner.format(),
        invocation: Invocation::GitLinks(request),
    })
}

fn parse_copy_branch_args(
    iter: &mut std::slice::Iter<'_, OsString>,
    format: Option<OutputFormat>,
) -> Result<ParsedInvocation, ParseFailure> {
    let mut scanner = OptionScanner::new("copy-branch", iter, format, true, true);
    let mut vault_flags = VaultFlags::default();
    let mut repo = None;
    let mut slug = None;
    let mut selector = None;
    while let Some(item) = scanner.next_item()? {
        match item {
            ScanItem::Help => return Ok(help_invocation()),
            ScanItem::Option(arg) => {
                let option = arg.to_string_lossy();
                if vault_flags.try_parse(option.as_ref(), &mut scanner, true)? {
                    continue;
                }
                match option.as_ref() {
                    "--repo" => scanner.take_once_path(&mut repo, "--repo")?,
                    "--slug" => scanner.take_once_str(&mut slug, "--slug", "a branch slug")?,
                    raw => return Err(scanner.unknown_option(raw)),
                }
            }
            ScanItem::Positional(arg) => {
                let text = scanner.utf8_positional(arg)?;
                if selector.is_some() {
                    return Err(scanner.unexpected_arg(text));
                }
                selector = Some(text.to_owned());
            }
        }
    }
    let Some(selector) = selector else {
        return Err(scanner.fail_eof(CliError::usage(format!(
            "copy-branch requires <ID_OR_KEY>\n{USAGE}"
        ))));
    };
    Ok(ParsedInvocation {
        format: scanner.format(),
        invocation: Invocation::CopyBranch(CopyBranchRequest {
            files: vault_flags.into_files_request(),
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
    let mut scanner = OptionScanner::new("mcp", iter, format, false, false);
    if format.is_some() {
        return Err(scanner.fail(CliError::usage(
            "mcp uses the stdio JSON-RPC protocol and does not accept --json or --format",
        )));
    }
    let mut vault_flags = VaultFlags::default();
    let mut lock_dir = None;
    while let Some(item) = scanner.next_item()? {
        match item {
            ScanItem::Help => return Ok(help_invocation()),
            ScanItem::Option(arg) => {
                let option = arg.to_string_lossy();
                if vault_flags.try_parse(option.as_ref(), &mut scanner, true)? {
                    continue;
                }
                match option.as_ref() {
                    "--lock-dir" => scanner.take_once_path(&mut lock_dir, "--lock-dir")?,
                    raw => return Err(scanner.unknown_option(raw)),
                }
            }
            ScanItem::Positional(arg) => {
                return Err(scanner.unexpected_arg(arg.to_string_lossy().as_ref()));
            }
        }
    }
    let Some(lock_dir) = lock_dir else {
        return Err(scanner.fail_eof(CliError::usage(format!(
            "mcp requires --lock-dir PATH\n{USAGE}"
        ))));
    };
    Ok(ParsedInvocation {
        format: OutputFormat::Human,
        invocation: Invocation::Mcp(crate::mcp::Config {
            files: vault_flags.into_files_request(),
            lock_dir,
        }),
    })
}

fn parse_template_preview(
    iter: &mut std::slice::Iter<'_, OsString>,
    format: Option<OutputFormat>,
) -> Result<ParsedInvocation, ParseFailure> {
    let name = "template-preview";
    let mut scanner = OptionScanner::new(name, iter, format, true, true);
    let mut vault_flags = VaultFlags::default();
    let mut positional = Vec::new();
    while let Some(item) = scanner.next_item()? {
        match item {
            ScanItem::Help => return Ok(help_invocation()),
            ScanItem::Option(arg) => {
                let option = arg.to_string_lossy();
                if !vault_flags.try_parse(option.as_ref(), &mut scanner, true)? {
                    return Err(scanner.unknown_option(option.as_ref()));
                }
            }
            ScanItem::Positional(arg) => {
                let text = scanner.utf8_positional(arg)?;
                positional.push(text.to_owned());
            }
        }
    }
    if !(3..=4).contains(&positional.len()) {
        return Err(scanner.fail_eof(CliError::usage(format!(
            "{name} requires TEMPLATE FILE TITLE [STATE]\n{USAGE}"
        ))));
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
        format: scanner.format(),
        invocation: Invocation::TemplatePreview(TemplatePreviewRequest {
            files: vault_flags.into_files_request(),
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
    format: Option<OutputFormat>,
) -> Result<Option<ParsedVaultArgs>, ParseFailure> {
    let mut scanner = OptionScanner::new(spec.name, iter, format, true, true);
    let mut vault_flags = VaultFlags::default();
    let mut today = None;
    let mut positional = None;

    while let Some(item) = scanner.next_item()? {
        match item {
            ScanItem::Help => return Ok(None),
            ScanItem::Option(arg) => {
                let option = arg.to_string_lossy();
                if vault_flags.try_parse(option.as_ref(), &mut scanner, true)? {
                    continue;
                }
                match option.as_ref() {
                    "--today" if spec.allow_today => scanner.take_once_parsed(
                        &mut today,
                        "--today",
                        "a YYYY-MM-DD date",
                        date::parse_iso_date,
                    )?,
                    raw => return Err(scanner.unknown_option(raw)),
                }
            }
            ScanItem::Positional(arg) => match spec.positional {
                PositionalArg::None => {
                    return Err(scanner.unknown_option(arg.to_string_lossy().as_ref()));
                }
                PositionalArg::Optional | PositionalArg::Required(_) if positional.is_none() => {
                    positional = Some(scanner.utf8_positional(arg)?.to_owned());
                }
                PositionalArg::Optional | PositionalArg::Required(_) => {
                    return Err(scanner.unexpected_arg(arg.to_string_lossy().as_ref()));
                }
            },
        }
    }

    if let PositionalArg::Required(label) = spec.positional
        && positional.is_none()
    {
        return Err(scanner.fail_eof(CliError::usage(format!(
            "{} requires <{label}>\n{USAGE}",
            spec.name
        ))));
    }

    Ok(Some(ParsedVaultArgs {
        format: scanner.format(),
        files: vault_flags.into_files_request(),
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
            Some(
                "--vault" | "--exclude" | "--today" | "--index" | "--repo" | "--cache" | "--task"
                | "--max-commits" | "--slug" | "--lock-dir",
            ) => {
                index += 2;
                continue;
            }
            _ => {}
        }
        index += 1;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<ParsedInvocation, ParseFailure> {
        parse_args(args.iter().map(OsString::from))
    }

    #[test]
    fn shared_option_scanner_preserves_flag_and_positional_contracts() {
        let parsed = parse(&[
            "preview",
            "--vault",
            "v",
            "--json",
            "--",
            "node.edit_title",
            "{}",
        ])
        .unwrap();
        assert_eq!(parsed.format, OutputFormat::Json);
        assert_eq!(
            parsed.invocation,
            Invocation::Preview(PreviewRequest {
                vault: PathBuf::from("v"),
                method: "node.edit_title".into(),
                params: Some("{}".into()),
            })
        );
        assert!(
            parse(&["preview", "--vault", "a", "--vault", "b", "m"])
                .unwrap_err()
                .error
                .message()
                .contains("specify --vault only once")
        );
        assert!(
            parse(&["preview", "--exclude", "x", "m"])
                .unwrap_err()
                .error
                .message()
                .contains("unknown option \"--exclude\"")
        );

        let rebuild = parse(&[
            "index",
            "rebuild",
            "--vault",
            "v",
            "--exclude",
            "./archive/",
            "--index",
            "idx.sqlite",
            "--format",
            "json",
        ])
        .unwrap();
        assert_eq!(rebuild.format, OutputFormat::Json);
        assert_eq!(
            rebuild.invocation,
            Invocation::IndexRebuild(IndexRebuildRequest {
                files: FilesRequest {
                    vault: PathBuf::from("v"),
                    excludes: vec![PathBuf::from("archive")],
                },
                index: PathBuf::from("idx.sqlite"),
            })
        );
        assert!(
            parse(&["index-rebuild", "--index", "a", "--index", "b"])
                .unwrap_err()
                .error
                .message()
                .contains("specify --index only once")
        );
        assert!(
            parse(&["index-rebuild", "--", "--index", "a"])
                .unwrap_err()
                .error
                .message()
                .contains("unknown option \"--\"")
        );

        let links = parse(&[
            "git-links",
            "--vault",
            "v",
            "--repo",
            "r",
            "--cache",
            "c",
            "--task",
            "EXP-1",
            "--max-commits",
            "25",
            "--refresh",
        ])
        .unwrap();
        match links.invocation {
            Invocation::GitLinks(req) => {
                assert_eq!(req.files.vault, PathBuf::from("v"));
                assert_eq!(req.repo, Some(PathBuf::from("r")));
                assert_eq!(req.cache, Some(PathBuf::from("c")));
                assert_eq!(req.task.as_deref(), Some("EXP-1"));
                assert_eq!(req.max_commits, 25);
                assert!(req.refresh);
            }
            other => panic!("unexpected invocation: {other:?}"),
        }
        assert!(
            parse(&["git-links", "--refresh", "--refresh"])
                .unwrap_err()
                .error
                .message()
                .contains("specify --refresh only once")
        );

        let branch = parse(&[
            "copy-branch",
            "--repo",
            "r",
            "--slug",
            "fix",
            "--",
            "-literal",
        ])
        .unwrap();
        assert_eq!(
            branch.invocation,
            Invocation::CopyBranch(CopyBranchRequest {
                files: FilesRequest {
                    vault: PathBuf::from("."),
                    excludes: Vec::new(),
                },
                selector: "-literal".into(),
                slug: Some("fix".into()),
                repo: Some(PathBuf::from("r")),
            })
        );

        let mcp = parse(&["mcp", "--vault", "v", "--lock-dir", "locks"]).unwrap();
        assert_eq!(
            mcp.invocation,
            Invocation::Mcp(crate::mcp::Config {
                files: FilesRequest {
                    vault: PathBuf::from("v"),
                    excludes: Vec::new(),
                },
                lock_dir: PathBuf::from("locks"),
            })
        );
        assert!(
            parse(&["--json", "mcp", "--lock-dir", "locks"])
                .unwrap_err()
                .error
                .message()
                .contains("does not accept --json or --format")
        );
        assert!(
            parse(&["mcp", "--json", "--lock-dir", "locks"])
                .unwrap_err()
                .error
                .message()
                .contains("unknown option \"--json\"")
        );

        let tpl = parse(&["template-preview", "--vault", "v", "tpl", "a.org", "Title"]).unwrap();
        assert_eq!(
            tpl.invocation,
            Invocation::TemplatePreview(TemplatePreviewRequest {
                files: FilesRequest {
                    vault: PathBuf::from("v"),
                    excludes: Vec::new(),
                },
                template: "tpl".into(),
                file: "a.org".into(),
                title: "Title".into(),
                state: None,
            })
        );

        let list = parse(&["list", "--today", "2026-12-27", "--json"]).unwrap();
        assert_eq!(list.format, OutputFormat::Json);
        assert!(matches!(list.invocation, Invocation::List(_)));
        assert!(
            parse(&["files", "--today", "2026-12-27"])
                .unwrap_err()
                .error
                .message()
                .contains("unknown option \"--today\"")
        );
        assert!(
            parse(&["files", "unexpected"])
                .unwrap_err()
                .error
                .message()
                .contains("unknown option \"unexpected\"")
        );
    }

    #[test]
    fn duplicate_flags_and_error_format_resolution_stay_consistent_across_parsers() {
        let cases: &[(&[&str], &str, OutputFormat)] = &[
            (
                &["preview", "--vault", "a", "--vault", "b", "--json", "m"],
                "specify --vault only once",
                OutputFormat::Json,
            ),
            (
                &[
                    "index-rebuild",
                    "--index",
                    "a",
                    "--index",
                    "b",
                    "--format",
                    "json",
                ],
                "specify --index only once",
                OutputFormat::Json,
            ),
            (
                &["git-links", "--repo", "a", "--repo", "b", "--json"],
                "specify --repo only once",
                OutputFormat::Json,
            ),
            (
                &["git-links", "--cache", "a", "--cache", "b", "--json"],
                "specify --cache only once",
                OutputFormat::Json,
            ),
            (
                &["git-links", "--task", "A", "--task", "B", "--json"],
                "specify --task only once",
                OutputFormat::Json,
            ),
            (
                &[
                    "git-links",
                    "--max-commits",
                    "5",
                    "--max-commits",
                    "10",
                    "--json",
                ],
                "specify --max-commits only once",
                OutputFormat::Json,
            ),
            (
                &["git-links", "--refresh", "--refresh", "--json"],
                "specify --refresh only once",
                OutputFormat::Json,
            ),
            (
                &[
                    "copy-branch",
                    "--repo",
                    "a",
                    "--repo",
                    "b",
                    "--json",
                    "EXP-1",
                ],
                "specify --repo only once",
                OutputFormat::Json,
            ),
            (
                &[
                    "copy-branch",
                    "--slug",
                    "a",
                    "--slug",
                    "b",
                    "--format",
                    "json",
                    "EXP-1",
                ],
                "specify --slug only once",
                OutputFormat::Json,
            ),
            (
                &["mcp", "--lock-dir", "a", "--lock-dir", "b"],
                "specify --lock-dir only once",
                OutputFormat::Human,
            ),
            (
                &[
                    "template-preview",
                    "--vault",
                    "a",
                    "--vault",
                    "b",
                    "--json",
                    "tpl",
                    "a.org",
                    "T",
                ],
                "specify --vault only once",
                OutputFormat::Json,
            ),
            (
                &[
                    "list",
                    "--today",
                    "2026-12-27",
                    "--today",
                    "2026-12-28",
                    "--json",
                ],
                "specify --today only once",
                OutputFormat::Json,
            ),
            (
                &["list", "--format", "human", "--json"],
                "specify output format only once",
                OutputFormat::Json,
            ),
            (
                &["list", "--format", "human", "--format", "human"],
                "specify output format only once",
                OutputFormat::Human,
            ),
            (
                &["query", "--json", "--format", "json", "state:TODO"],
                "specify output format only once",
                OutputFormat::Json,
            ),
        ];

        for (args, expected_msg, expected_format) in cases {
            let err = parse(args).unwrap_err();
            assert!(
                err.error.message().contains(expected_msg),
                "args={args:?}: expected {expected_msg:?} in {:?}",
                err.error.message()
            );
            assert_eq!(err.format, *expected_format, "args={args:?}");
        }
    }

    #[test]
    fn has_json_flag_skips_option_values_for_all_value_taking_flags() {
        for flag in [
            "--vault",
            "--exclude",
            "--today",
            "--index",
            "--repo",
            "--cache",
            "--task",
            "--max-commits",
            "--slug",
            "--lock-dir",
        ] {
            let as_value: Vec<OsString> = [flag, "--json"].into_iter().map(Into::into).collect();
            assert!(
                !has_json_flag(&as_value),
                "{flag} should consume --json as its value, not as an output flag"
            );

            let followed_by_json: Vec<OsString> = [flag, "val", "--json"]
                .into_iter()
                .map(Into::into)
                .collect();
            assert!(
                has_json_flag(&followed_by_json),
                "--json after {flag} val should be detected"
            );
        }

        let err = parse(&["git-links", "--unknown", "--task", "--json"]).unwrap_err();
        assert_eq!(err.format, OutputFormat::Human);
    }
}
