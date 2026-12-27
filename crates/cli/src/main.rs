mod capture;
mod cli;
mod conflict;
mod context;
mod coord;
mod copy_branch;
mod create_task;
mod date;
mod diagnose;
mod exit;
mod files;
mod git;
mod git_links;
mod mcp;
mod move_journal;
mod mutate;
mod output;
mod read;
mod schema;
mod summary;
mod template;
mod vault;
mod views;

use std::{
    env,
    io::{self, Write},
    process::ExitCode,
};

use serde::Serialize;

use crate::{
    cli::{Invocation, ParsedInvocation, USAGE},
    exit::{CliError, ExitStatus},
    output::{JSON_SCHEMA_VERSION, OutputFormat},
};

#[derive(Serialize)]
struct VersionReport {
    name: &'static str,
    version: &'static str,
    json_schema_version: u32,
}

fn main() -> ExitCode {
    let parsed = match cli::parse_args(env::args_os().skip(1)) {
        Ok(parsed) => parsed,
        Err(failure) => return report_error(failure.format, failure.command, &failure.error),
    };

    let command = parsed.invocation.command_name();
    let format = parsed.format;
    match execute(parsed) {
        Ok(()) => ExitStatus::Ok.into(),
        Err(error) => report_error(format, command, &error),
    }
}

fn execute(parsed: ParsedInvocation) -> Result<(), CliError> {
    if let Invocation::Mcp(config) = parsed.invocation {
        return mcp::run(config);
    }
    let mut stdout = io::stdout().lock();
    match parsed.invocation {
        Invocation::Help => writeln!(stdout, "{USAGE}")
            .map_err(|error| CliError::io(format!("cannot write usage: {error}"))),
        Invocation::Version => {
            let report = VersionReport {
                name: "exp",
                version: env!("CARGO_PKG_VERSION"),
                json_schema_version: JSON_SCHEMA_VERSION,
            };
            match parsed.format {
                OutputFormat::Human => writeln!(stdout, "{} {}", report.name, report.version)
                    .map_err(|error| CliError::io(format!("cannot write version: {error}"))),
                OutputFormat::Json => output::write_success(&mut stdout, "version", &report),
            }
        }
        Invocation::Schema => {
            let document = schema::build();
            match parsed.format {
                OutputFormat::Human => schema::write_human(&mut stdout, &document),
                OutputFormat::Json => output::write_success(&mut stdout, "schema", &document),
            }
        }
        Invocation::Files(request) => {
            let report = files::run(&request)?;
            match parsed.format {
                OutputFormat::Human => files::write_human(&mut stdout, &report),
                OutputFormat::Json => output::write_success(&mut stdout, "files", &report),
            }
        }
        Invocation::Diagnose(request) => {
            let report = diagnose::run(&request)?;
            match parsed.format {
                OutputFormat::Human => diagnose::write_human(&mut stdout, &report),
                OutputFormat::Json => output::write_success(&mut stdout, "diagnose", &report),
            }
        }
        Invocation::ConflictSources(args) => conflict::show(&args, &mut stdout),
        Invocation::ConflictResolve(args) => conflict::resolve(&args, &mut stdout),
        Invocation::Capture(args) => {
            let report = capture::run(&args)?;
            capture::write_result(&mut stdout, parsed.format, &args[0], &report)
        }
        Invocation::EditTitle(args) => {
            let report = mutate::run(mutate::MutationKind::EditTitle, &args)?;
            mutate::write_result(&mut stdout, parsed.format, "edit-title", &args[0], &report)
        }
        Invocation::CreateTask(args) => {
            let report = create_task::run(&args)?;
            create_task::write_result(&mut stdout, parsed.format, &args[0], &report)
        }
        Invocation::TemplateValidate(request) => {
            let report = template::validate(&request)?;
            template::write_validate_result(&mut stdout, parsed.format, &report)
        }
        Invocation::TemplatePreview(request) => {
            let report = template::preview(&request)?;
            template::write_plan_result(
                &mut stdout,
                parsed.format,
                "template-preview",
                &report,
                false,
            )
        }
        Invocation::TemplateInstantiate(args) => {
            let report = template::instantiate(&args)?;
            template::write_plan_result(
                &mut stdout,
                parsed.format,
                "template-instantiate",
                &report,
                true,
            )
        }
        Invocation::SetRank(args) => {
            let report = mutate::run(mutate::MutationKind::SetRank, &args)?;
            mutate::write_result(&mut stdout, parsed.format, "set-rank", &args[0], &report)
        }
        Invocation::Complete(args) => {
            let report = mutate::run(mutate::MutationKind::Complete, &args)?;
            mutate::write_result(&mut stdout, parsed.format, "complete", &args[0], &report)
        }
        Invocation::Reopen(args) => {
            let report = mutate::run(mutate::MutationKind::Reopen, &args)?;
            mutate::write_result(&mut stdout, parsed.format, "reopen", &args[0], &report)
        }
        Invocation::Refile(args) => {
            let report = mutate::run(mutate::MutationKind::Refile, &args)?;
            mutate::write_result(&mut stdout, parsed.format, "refile", &args[0], &report)
        }
        Invocation::Move(args) => {
            let report = mutate::cross_file::run_move(&args)?;
            mutate::cross_file::write_move_result(&mut stdout, parsed.format, &args[1], &report)
        }
        Invocation::MoveInspect(args) => move_journal::inspect(&args, &mut stdout),
        Invocation::MoveLegacyInspect(args) => move_journal::inspect_legacy(&args, &mut stdout),
        Invocation::MoveAdopt(args) => move_journal::adopt(&args, &mut stdout),
        Invocation::MoveRecover(args) => move_journal::recover(&args, &mut stdout),
        Invocation::MoveAck(args) => move_journal::acknowledge(&args, &mut stdout),
        Invocation::List(request) => {
            let report = read::run_list(&request)?;
            match parsed.format {
                OutputFormat::Human => read::write_node_list_human(&mut stdout, &report.nodes),
                OutputFormat::Json => output::write_success(&mut stdout, "list", &report),
            }
        }
        Invocation::Show(request) => {
            let report = read::run_show(&request)?;
            match parsed.format {
                OutputFormat::Human => read::write_show_human(&mut stdout, &report),
                OutputFormat::Json => output::write_success(&mut stdout, "show", &report),
            }
        }
        Invocation::Search(request) => {
            let report = read::run_search(&request)?;
            match parsed.format {
                OutputFormat::Human => read::write_node_list_human(&mut stdout, &report.nodes),
                OutputFormat::Json => output::write_success(&mut stdout, "search", &report),
            }
        }
        Invocation::Query(request) => {
            let report = read::run_query(&request)?;
            match parsed.format {
                OutputFormat::Human => read::write_query_human(&mut stdout, &report),
                OutputFormat::Json => output::write_success(&mut stdout, "query", &report),
            }
        }
        Invocation::Summary(request) => {
            let report = summary::run(&request)?;
            match parsed.format {
                OutputFormat::Human => summary::write_human(&mut stdout, &report),
                OutputFormat::Json => output::write_success(&mut stdout, "summary", &report),
            }
        }
        Invocation::Context(request) => {
            let report = read::run_context(&request)?;
            match parsed.format {
                OutputFormat::Human => read::write_context_human(&mut stdout, &report),
                OutputFormat::Json => output::write_success(&mut stdout, "context", &report),
            }
        }
        Invocation::Views(request) => {
            let report = views::run(&request)?;
            match parsed.format {
                OutputFormat::Human => views::write_human(&mut stdout, &report),
                OutputFormat::Json => output::write_success(&mut stdout, "views", &report),
            }
        }
        Invocation::GitLinks(request) => {
            let report = git_links::run_git_links(&request)?;
            match parsed.format {
                OutputFormat::Human => git_links::write_human(&mut stdout, &report),
                OutputFormat::Json => output::write_success(&mut stdout, "git-links", &report),
            }
        }
        Invocation::CopyBranch(request) => {
            let report = copy_branch::run_copy_branch(&request)?;
            match parsed.format {
                OutputFormat::Human => copy_branch::write_human(&mut stdout, &report),
                OutputFormat::Json => output::write_success(&mut stdout, "copy-branch", &report),
            }
        }
        Invocation::Mcp(_) => unreachable!("MCP server handled before stdout lock"),
    }
}

fn report_error(format: OutputFormat, command: Option<&'static str>, error: &CliError) -> ExitCode {
    if error.stderr_only() {
        eprintln!("exp: {}", error.message());
        return error.status().into();
    }
    match format {
        OutputFormat::Human => {
            eprintln!("exp: {}", error.message());
            error.status().into()
        }
        OutputFormat::Json => {
            let mut stdout = io::stdout().lock();
            if let Err(write_error) = output::write_error(&mut stdout, command, error) {
                eprintln!("exp: {}", write_error.message());
                return write_error.status().into();
            }
            error.status().into()
        }
    }
}
