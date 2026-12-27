use std::io::Write;

use exponential_commands::COMMAND_METHODS;
use exponential_core::CommandName;
use serde::Serialize;

use crate::{
    exit::{CliError, ExitStatus},
    output::{JSON_SCHEMA_VERSION, OutputFormat},
};

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct SchemaDocument {
    pub cli_version: &'static str,
    pub json_schema_version: u32,
    pub output_formats: Vec<&'static str>,
    pub global_flags: Vec<FlagSpec>,
    pub commands: Vec<CommandSpec>,
    pub domain_commands: Vec<DomainCommandSpec>,
    pub command_methods: Vec<&'static str>,
    pub exit_codes: Vec<ExitCodeSpec>,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct FlagSpec {
    pub name: &'static str,
    pub value: Option<&'static str>,
    pub repeatable: bool,
    pub description: &'static str,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct CommandSpec {
    pub name: &'static str,
    pub summary: &'static str,
    pub read_only: bool,
    pub flags: Vec<FlagSpec>,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct DomainCommandSpec {
    pub name: &'static str,
    pub summary: &'static str,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct ExitCodeSpec {
    pub code: u8,
    pub name: &'static str,
    pub description: &'static str,
}

pub fn build() -> SchemaDocument {
    let mut command_methods: Vec<&'static str> = COMMAND_METHODS.to_vec();
    command_methods.push("node.edit_title");
    command_methods.sort_unstable();
    SchemaDocument {
        cli_version: env!("CARGO_PKG_VERSION"),
        json_schema_version: JSON_SCHEMA_VERSION,
        output_formats: OutputFormat::ALL
            .iter()
            .map(|format| format.as_str())
            .collect(),
        global_flags: vec![
            FlagSpec {
                name: "--format",
                value: Some("human|json"),
                repeatable: false,
                description: "Select output format (default: human)",
            },
            FlagSpec {
                name: "--json",
                value: None,
                repeatable: false,
                description: "Shorthand for --format json",
            },
            FlagSpec {
                name: "--help",
                value: None,
                repeatable: false,
                description: "Print CLI usage (alias: -h)",
            },
        ],
        commands: vec![
            CommandSpec {
                name: "apply",
                summary: "Apply one validated web command with expected revisions and record undo history",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "batch",
                summary: "Apply an ordered JSON batch of validated commands with per-item results",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "capture",
                summary: "Append an inbox task to an Org file with an expected revision",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "complete",
                summary: "Complete a workflow-bearing headline with an expected file revision",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "conflict-resolve",
                summary: "Create a separate resolution without replacing conflicting sources",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "conflict-sources",
                summary: "Display conflicting sources and their revisions",
                read_only: true,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "context",
                summary: "Retrieve bounded node, goal, blocker, link and activity context",
                read_only: true,
                flags: vault_flags(),
            },
            CommandSpec {
                name: "copy-branch",
                summary: "Suggest a local branch name for a task without changing Git or Org",
                read_only: true,
                flags: {
                    let mut flags = vault_flags();
                    flags.push(FlagSpec {
                        name: "--repo",
                        value: Some("PATH"),
                        repeatable: false,
                        description: "Local Git repository used only to reject an existing branch",
                    });
                    flags.push(FlagSpec {
                        name: "--slug",
                        value: Some("SLUG"),
                        repeatable: false,
                        description: "Explicit branch slug instead of one derived from the task title",
                    });
                    flags
                },
            },
            CommandSpec {
                name: "create-task",
                summary: "Create a managed task in an existing Org file",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "diagnose",
                summary: "Report Org diagnostics and source conflicts without changing files",
                read_only: true,
                flags: vault_flags(),
            },
            CommandSpec {
                name: "edit-title",
                summary: "Edit a node title with an expected file revision",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "files",
                summary: "List Org files in a vault without modifying files",
                read_only: true,
                flags: vault_flags(),
            },
            CommandSpec {
                name: "git-links",
                summary: "Derive read-only local Git branch and commit links from exact vault keys and IDs",
                read_only: true,
                flags: {
                    let mut flags = vault_flags();
                    flags.push(FlagSpec {
                        name: "--repo",
                        value: Some("PATH"),
                        repeatable: false,
                        description: "Local Git repository to read instead of the vault directory",
                    });
                    flags.push(FlagSpec {
                        name: "--cache",
                        value: Some("PATH"),
                        repeatable: false,
                        description: "Disposable versioned link cache file outside the vault and repository",
                    });
                    flags.push(FlagSpec {
                        name: "--task",
                        value: Some("ID_OR_KEY"),
                        repeatable: false,
                        description: "Limit results to one exact node selector and report lookup diagnostics",
                    });
                    flags.push(FlagSpec {
                        name: "--max-commits",
                        value: Some("N"),
                        repeatable: false,
                        description: "Maximum local commits to scan (1–2000; default 500)",
                    });
                    flags.push(FlagSpec {
                        name: "--refresh",
                        value: None,
                        repeatable: false,
                        description: "Ignore an existing cache and rebuild it from local Git",
                    });
                    flags
                },
            },
            CommandSpec {
                name: "index-rebuild",
                summary: "Rebuild a disposable SQLite index file outside the vault from Org files",
                read_only: false,
                flags: {
                    let mut flags = vault_flags();
                    flags.push(FlagSpec {
                        name: "--index",
                        value: Some("PATH"),
                        repeatable: false,
                        description: "SQLite index file to rebuild outside the vault",
                    });
                    flags
                },
            },
            CommandSpec {
                name: "list",
                summary: "List indexed nodes in a vault",
                read_only: true,
                flags: vault_and_today_flags(),
            },
            CommandSpec {
                name: "mcp",
                summary: "Serve local MCP over stdin/stdout for shared vault queries and validated mutations",
                read_only: false,
                flags: {
                    let mut flags = vault_flags();
                    flags.push(FlagSpec {
                        name: "--lock-dir",
                        value: Some("PATH"),
                        repeatable: false,
                        description: "Existing private coordination directory outside the vault for retry keys and writes",
                    });
                    flags
                },
            },
            CommandSpec {
                name: "move",
                summary: "Move a subtree to a headline in another file with both expected revisions",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "move-ack",
                summary: "Acknowledge an inspected and reconciled move journal",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "move-adopt",
                summary: "Adopt an inspected legacy coordination directory",
                read_only: false,
                flags: vec![FlagSpec {
                    name: "--confirm",
                    value: None,
                    repeatable: false,
                    description: "Confirm the inspected coordination directory and journal identity",
                }],
            },
            CommandSpec {
                name: "move-inspect",
                summary: "Inspect a retained move journal and current file revisions",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "move-legacy-inspect",
                summary: "Inspect a legacy journal without changing its directory",
                read_only: true,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "move-recover",
                summary: "Recover an interrupted move while retaining its journal",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "preview",
                summary: "Preview one validated web command as exact byte hunks without writing",
                read_only: true,
                flags: vault_only_flags(),
            },
            CommandSpec {
                name: "query",
                summary: "Evaluate a declarative query against indexed vault nodes",
                read_only: true,
                flags: vault_and_today_flags(),
            },
            CommandSpec {
                name: "redo",
                summary: "Redo the last undone CLI history entry when current revisions match",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "refile",
                summary: "Move a subtree under a headline in the same file with an expected revision",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "reopen",
                summary: "Reopen a terminal headline with an expected file revision",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "schema",
                summary: "Describe CLI commands, flags, exit codes and shared domain commands",
                read_only: true,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "search",
                summary: "Full-text search indexed vault nodes",
                read_only: true,
                flags: vault_flags(),
            },
            CommandSpec {
                name: "set-rank",
                summary: "Set a node rank with an expected file revision",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "show",
                summary: "Show a node by exact ID or EXP_KEY",
                read_only: true,
                flags: vault_flags(),
            },
            CommandSpec {
                name: "summary",
                summary: "Summarize projects, epics and node counts across a vault or project",
                read_only: true,
                flags: vault_flags(),
            },
            CommandSpec {
                name: "template-instantiate",
                summary: "Instantiate one inert Org template into a destination file with fresh UUIDv7 IDs and an expected revision",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "template-preview",
                summary: "Preview exact template insertion bytes, created IDs and rewritten internal links without writing",
                read_only: true,
                flags: vault_flags(),
            },
            CommandSpec {
                name: "template-validate",
                summary: "Validate inert Org template definitions in templates.org without writing",
                read_only: true,
                flags: vault_flags(),
            },
            CommandSpec {
                name: "undo",
                summary: "Undo the last CLI history entry when current revisions match",
                read_only: false,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "validate",
                summary: "Validate Org files, templates, saved views and identities; exit 3 on findings",
                read_only: true,
                flags: vault_flags(),
            },
            CommandSpec {
                name: "version",
                summary: "Print CLI and JSON schema versions (alias: --version)",
                read_only: true,
                flags: Vec::new(),
            },
            CommandSpec {
                name: "views",
                summary: "List valid saved-view definitions from inert Org notes and report diagnostics",
                read_only: true,
                flags: vault_flags(),
            },
        ],
        domain_commands: CommandName::ALL
            .iter()
            .copied()
            .map(domain_command_spec)
            .collect(),
        command_methods,
        exit_codes: ExitStatus::ALL
            .iter()
            .copied()
            .map(|status| ExitCodeSpec {
                code: status.code(),
                name: status.name(),
                description: status.description(),
            })
            .collect(),
    }
}

pub fn write_human(writer: &mut impl Write, schema: &SchemaDocument) -> Result<(), CliError> {
    let write_err = |error| CliError::io(format!("cannot write schema: {error}"));
    writeln!(
        writer,
        "exp {} (json schema v{})",
        schema.cli_version, schema.json_schema_version
    )
    .map_err(write_err)?;
    writeln!(
        writer,
        "Output formats: {}",
        schema.output_formats.join(", ")
    )
    .map_err(write_err)?;

    writeln!(writer, "\nGlobal flags:").map_err(write_err)?;
    for flag in &schema.global_flags {
        write_flag(writer, flag, "  ")?;
    }

    writeln!(writer, "\nCLI commands:").map_err(write_err)?;
    for command in &schema.commands {
        let access = if command.read_only {
            "read-only"
        } else {
            "mutating"
        };
        writeln!(writer, "  {} ({access}): {}", command.name, command.summary)
            .map_err(write_err)?;
        for flag in &command.flags {
            write_flag(writer, flag, "    ")?;
        }
    }

    writeln!(writer, "\nDomain commands:").map_err(write_err)?;
    for command in &schema.domain_commands {
        writeln!(writer, "  {}: {}", command.name, command.summary).map_err(write_err)?;
    }

    writeln!(writer, "\nValidated command methods:").map_err(write_err)?;
    writeln!(writer, "  {}", schema.command_methods.join(", ")).map_err(write_err)?;

    writeln!(writer, "\nExit codes:").map_err(write_err)?;
    for exit_code in &schema.exit_codes {
        writeln!(
            writer,
            "  {} ({}): {}",
            exit_code.code, exit_code.name, exit_code.description
        )
        .map_err(write_err)?;
    }

    Ok(())
}

fn vault_only_flags() -> Vec<FlagSpec> {
    vec![FlagSpec {
        name: "--vault",
        value: Some("PATH"),
        repeatable: false,
        description: "Vault root directory (default: .)",
    }]
}

fn vault_flags() -> Vec<FlagSpec> {
    vec![
        FlagSpec {
            name: "--vault",
            value: Some("PATH"),
            repeatable: false,
            description: "Vault root directory (default: .)",
        },
        FlagSpec {
            name: "--exclude",
            value: Some("PATH"),
            repeatable: true,
            description: "Exclude a vault-relative file or directory",
        },
    ]
}

fn vault_and_today_flags() -> Vec<FlagSpec> {
    let mut flags = vault_flags();
    flags.push(FlagSpec {
        name: "--today",
        value: Some("YYYY-MM-DD"),
        repeatable: false,
        description: "Calendar date for relative date evaluation (default: current UTC date)",
    });
    flags
}

fn write_flag(writer: &mut impl Write, flag: &FlagSpec, indent: &str) -> Result<(), CliError> {
    let value = flag.value.map(|v| format!(" {v}")).unwrap_or_default();
    let repeatable = if flag.repeatable { " (repeatable)" } else { "" };
    writeln!(
        writer,
        "{indent}{}{value}{repeatable}: {}",
        flag.name, flag.description
    )
    .map_err(|error| CliError::io(format!("cannot write schema: {error}")))
}

const fn domain_command_spec(name: CommandName) -> DomainCommandSpec {
    let summary = match name {
        CommandName::CreateNode => {
            "Create a node with identity, title, entity type and optional parent"
        }
        CommandName::SetWorkflowState => "Set a node's workflow state",
        CommandName::SetParent => "Set or clear a node's parent",
        CommandName::SetRank => "Set or clear a node's manual board rank",
        CommandName::AddRelationship => "Add a typed relationship between two nodes",
        CommandName::EditTitle => "Replace a node's headline title",
        CommandName::ArchiveNode => "Archive a node",
        CommandName::DeleteNode => "Delete a node",
    };
    DomainCommandSpec {
        name: name.as_str(),
        summary,
    }
}
