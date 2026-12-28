mod browser;
mod http;
mod report;
mod service;

use std::env;
use std::io::{self, Write as _};
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};

use flate2::Compression;
use flate2::write::GzEncoder;
use serde_json::{Value, json};

use browser::BrowserProbe;
use http::{RpcError, RpcReply};
use report::Report;
use service::{Service, TempWorkspace};

#[cfg(target_os = "macos")]
use std::fs;

const TODAY: &str = "2026-12-19";
const INDEX_RUNS: usize = 3;
const PING_SAMPLES: usize = 30;
const SNAPSHOT_SAMPLES: usize = 7;
#[cfg(target_os = "macos")]
const MUTATION_SAMPLES: usize = 20;
const RPC_SURFACE_SAMPLES: usize = 20;
const IDLE_SECONDS: u64 = 3;
const KB: f64 = 1024.0;
const MB: f64 = 1024.0 * 1024.0;
const SHELL_BUDGET_KB: f64 = 500.0;
const SHELL_ASSET_PATHS: [&str; 23] = [
    "/",
    "/sw.js",
    "/asset-version.json",
    "/app.js",
    "/SOLID-LICENSE.txt",
    "/pwa-policy.js",
    "/boot.js",
    "/favicon.ico",
    "/app.css",
    "/manifest.webmanifest",
    "/icons/icon.svg",
    "/icons/icon-192.png",
    "/icons/icon-512.png",
    "/icons/icon-maskable-512.png",
    "/icons/NOTICE.txt",
    "/fonts/IBMPlexSans-Regular.woff2",
    "/fonts/IBMPlexSans-Medium.woff2",
    "/fonts/IBMPlexSans-SemiBold.woff2",
    "/fonts/IBMPlexMono-Regular.woff2",
    "/fonts/IBMPlexMono-Medium.woff2",
    "/fonts/IBMPlexMono-SemiBold.woff2",
    "/fonts/OFL.txt",
    "/fonts/NOTICE.txt",
];

const USAGE: &str = "usage: web_perf [--no-browser] [--json]";

struct BenchOptions {
    no_browser: bool,
    json: bool,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.first().map(String::as_str) == Some("--service-child") {
        let (vault, coordination) = parse_child_args(&args[1..])?;
        return service::run_service_child(&vault, coordination.as_deref());
    }
    let options = parse_bench_args(&args)?;
    if cfg!(debug_assertions) {
        eprintln!(
            "warning: debug build; reference budgets expect a release build (cargo run --release --example web_perf)"
        );
    }
    let report = run_bench(&options)?;
    if options.json {
        println!("{}", serde_json::to_string_pretty(&report)?);
    } else {
        report.print_human();
    }
    if report.failure_count() > 0 {
        return Err(format!(
            "{} web performance budget check(s) failed",
            report.failure_count()
        )
        .into());
    }
    Ok(())
}

fn parse_bench_args(args: &[String]) -> Result<BenchOptions, Box<dyn std::error::Error>> {
    let mut options = BenchOptions {
        no_browser: false,
        json: false,
    };
    for argument in args {
        match argument.as_str() {
            "-h" | "--help" => {
                println!("{USAGE}");
                std::process::exit(0);
            }
            "--no-browser" => options.no_browser = true,
            "--json" => options.json = true,
            _ => return Err(format!("unknown argument: {argument}\n{USAGE}").into()),
        }
    }
    Ok(options)
}

fn parse_child_args(
    args: &[String],
) -> Result<(PathBuf, Option<PathBuf>), Box<dyn std::error::Error>> {
    let mut vault = None;
    let mut coordination = None;
    let mut iter = args.iter();
    while let Some(argument) = iter.next() {
        match argument.as_str() {
            "--vault" => {
                let value = iter.next().ok_or("missing path after --vault")?;
                vault = Some(PathBuf::from(value));
            }
            "--lock-dir" => {
                let value = iter.next().ok_or("missing path after --lock-dir")?;
                coordination = Some(PathBuf::from(value));
            }
            other => {
                if let Some(value) = other.strip_prefix("--vault=") {
                    vault = Some(PathBuf::from(value));
                } else if let Some(value) = other.strip_prefix("--lock-dir=") {
                    coordination = Some(PathBuf::from(value));
                } else {
                    return Err(format!("unknown service-child argument: {other}").into());
                }
            }
        }
    }
    Ok((
        vault.ok_or("--vault is required for --service-child")?,
        coordination,
    ))
}

fn run_bench(options: &BenchOptions) -> Result<Report, Box<dyn std::error::Error>> {
    let mut report = Report::default();
    report.info_text(
        "harness_build",
        if cfg!(debug_assertions) {
            "debug build (budgets expect release)"
        } else {
            "release build"
        },
    );

    let tasks = TempWorkspace::create(exponential_index::fixtures::FixtureKind::TasksOneFile)?;
    let mixed = TempWorkspace::create(exponential_index::fixtures::FixtureKind::Mixed)?;
    report.info(
        "fixture_tasks_10k_bytes",
        tasks.total_bytes as f64,
        "bytes",
        format!(
            "{} file, 10,000 tasks, deterministic fixture in a temporary directory",
            tasks.file_count
        ),
    );
    report.info(
        "fixture_mixed_bytes",
        mixed.total_bytes as f64,
        "bytes",
        format!(
            "{} files, 240 tasks plus projects/notes, Unicode, CRLF/LF and custom workflows, temporary",
            mixed.file_count
        ),
    );

    let coordination = if cfg!(target_os = "macos") {
        Some(tasks.coordination())
    } else {
        None
    };
    let mut tasks_service = Service::spawn(tasks.vault(), coordination)?;
    let mut mixed_service = Service::spawn(mixed.vault(), None)?;

    report.info(
        "service_startup_ms",
        tasks_service.startup_ms,
        "ms",
        "process spawn to READY line on the 10k fixture (server bound, no vault index loaded)",
    );
    report.unavailable(
        "cold_process_usable_10k",
        "ms",
        "service child reaches READY quickly; the S1 paged workspace connects on 10k (see browser_10k_connection), but cold process usable timing including browser launch is not measured by this harness",
    );

    measure_shell(&mut report, tasks_service.addr)?;
    measure_index(
        &mut report,
        exponential_index::fixtures::FixtureKind::TasksOneFile,
    )?;
    measure_index(
        &mut report,
        exponential_index::fixtures::FixtureKind::TasksThousandFiles,
    )?;
    measure_index(&mut report, exponential_index::fixtures::FixtureKind::Mixed)?;
    measure_ping(&mut report, &tasks_service)?;
    measure_snapshot_10k(&mut report, &tasks_service)?;
    measure_rpc_surfaces(&mut report, &tasks_service)?;
    measure_mutation(&mut report, &tasks_service, tasks.vault())?;
    measure_mixed_snapshot(&mut report, &mixed_service, mixed.file_count)?;

    let tasks_url = format!("http://{}", tasks_service.addr);
    let mixed_url = format!("http://{}", mixed_service.addr);
    let main_probe = if options.no_browser {
        BrowserProbe::unavailable("browser probe disabled by --no-browser")
    } else {
        browser::probe(&tasks_url, &tasks_service.token, "tasks-10k")
    };
    measure_browser_main(&mut report, &main_probe);
    let mixed_probe = if options.no_browser {
        BrowserProbe::unavailable("browser probe disabled by --no-browser")
    } else {
        browser::probe(&mixed_url, &mixed_service.token, "mixed")
    };
    measure_browser_mixed(&mut report, &mixed_probe);

    measure_service_resources(&mut report, &tasks_service, &mixed_service)?;

    tasks_service.stop();
    mixed_service.stop();
    Ok(report)
}

fn measure_shell(
    report: &mut Report,
    addr: std::net::SocketAddr,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut raw_total = 0usize;
    let mut gzip_total = 0usize;
    let mut font_gzip = 0usize;
    let mut details = Vec::new();
    let mut remote_references = Vec::new();
    for path in SHELL_ASSET_PATHS {
        let response = http::get(addr, path)?;
        if response.status != 200 {
            return Err(format!("asset {path} returned HTTP {}", response.status).into());
        }
        let compressed = gzip_len(&response.body)?;
        raw_total += response.body.len();
        gzip_total += compressed;
        if path.ends_with(".woff2") {
            font_gzip += compressed;
        }
        details.push(format!(
            "{path} {} B raw / {} B gzip",
            response.body.len(),
            compressed
        ));
        let scanned = path == "/"
            || path.ends_with(".js")
            || path.ends_with(".css")
            || path.ends_with(".webmanifest");
        if scanned {
            let text = std::str::from_utf8(&response.body)
                .map_err(|error| format!("asset {path} is not UTF-8: {error}"))?;
            if text.contains("http://") || text.contains("https://") {
                remote_references.push(path);
            }
        }
    }
    report.at_most(
        "shell_transfer_compressed",
        gzip_total as f64 / KB,
        SHELL_BUDGET_KB,
        "KB",
        format!(
            "{} served shell assets gzip (default level), including HTML, all JS modules, CSS, PWA manifest/icons, favicon, notices and 6 WOFF2 fonts ({} B gzip for fonts, already compressed); {}",
            SHELL_ASSET_PATHS.len(),
            font_gzip,
            details.join("; ")
        ),
    );
    report.at_most(
        "shell_remote_asset_references",
        remote_references.len() as f64,
        0.0,
        "references",
        if remote_references.is_empty() {
            "no http:// or https:// references in bundled HTML, JS, CSS and manifest assets"
                .to_owned()
        } else {
            format!("remote references in {}", remote_references.join(", "))
        },
    );
    report.info(
        "shell_assets_tested",
        SHELL_ASSET_PATHS.len() as f64,
        "files",
        "all shell HTML/CSS/JS, PWA static assets, favicon, license notices and 6 WOFF2 fonts served by the local service".to_owned(),
    );
    report.info(
        "shell_transfer_raw",
        raw_total as f64,
        "bytes",
        format!(
            "uncompressed bytes across {} served shell assets; gzip total {gzip_total} bytes",
            SHELL_ASSET_PATHS.len()
        ),
    );
    Ok(())
}

fn gzip_len(bytes: &[u8]) -> io::Result<usize> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(bytes)?;
    Ok(encoder.finish()?.len())
}

fn measure_index(
    report: &mut Report,
    kind: exponential_index::fixtures::FixtureKind,
) -> Result<(), Box<dyn std::error::Error>> {
    let fixture = exponential_index::fixtures::Fixture::generate(kind);
    let mut timings = Vec::with_capacity(INDEX_RUNS);
    let mut nodes = 0usize;
    for _ in 0..INDEX_RUNS {
        let started = Instant::now();
        let index = exponential_index::Index::from_files(
            fixture
                .files
                .iter()
                .map(|file| (file.path.as_str(), file.source.as_str())),
        )?;
        let elapsed = started.elapsed().as_secs_f64() * 1000.0;
        let build_nodes = index.all_nodes()?.len();
        if nodes == 0 {
            nodes = build_nodes;
        } else if nodes != build_nodes {
            return Err("index node count changed between runs".into());
        }
        timings.push(elapsed);
    }
    let p95 = p95_or_err(&timings, "index timing")?;
    let detail = format!(
        "in-memory Index::from_files over generated fixture, {nodes} nodes, {} runs, {}; source strings resident before timing",
        INDEX_RUNS,
        range_text(&timings)
    );
    match kind {
        exponential_index::fixtures::FixtureKind::TasksOneFile => {
            report.at_most("cold_index_one_file_p95_ms", p95, 250.0, "ms", detail);
        }
        exponential_index::fixtures::FixtureKind::TasksThousandFiles => {
            report.at_most("cold_index_1000_files_p95_ms", p95, 1_000.0, "ms", detail);
        }
        exponential_index::fixtures::FixtureKind::Mixed => {
            report.info("index_mixed_p95_ms", p95, "ms", detail);
        }
    }
    Ok(())
}

fn measure_ping(report: &mut Report, service: &Service) -> Result<(), Box<dyn std::error::Error>> {
    match http::rpc(service.addr, &service.token, "system.ping", None)? {
        RpcReply::Ok(value) if value["status"] == "ok" => {}
        RpcReply::Ok(value) => return Err(format!("unexpected ping response: {value}").into()),
        RpcReply::Error(error) => {
            return Err(format!("ping failed: {} {}", error.code, error.message).into());
        }
    }
    let (timings, _) = repeated_rpc(service, "system.ping", None, PING_SAMPLES)?;
    report.info(
        "rpc_ping_p95_ms",
        p95_or_err(&timings, "ping timing")?,
        "ms",
        format!(
            "warm loopback HTTP JSON-RPC, {} samples, {}",
            timings.len(),
            range_text(&timings)
        ),
    );
    Ok(())
}

fn measure_snapshot_10k(
    report: &mut Report,
    service: &Service,
) -> Result<(), Box<dyn std::error::Error>> {
    let started = Instant::now();
    let reply = http::rpc(
        service.addr,
        &service.token,
        "vault.snapshot",
        Some(json!({"today": TODAY})),
    )?;
    let elapsed = started.elapsed().as_secs_f64() * 1000.0;
    match reply {
        RpcReply::Ok(value) => {
            let nodes = value["nodes"].as_array().map_or(0, Vec::len);
            report.info(
                "vault_snapshot_10k_ms",
                elapsed,
                "ms",
                format!("full snapshot returned {nodes} nodes; this is not a paged view read"),
            );
        }
        RpcReply::Error(error) => {
            report.info_text(
                "vault_snapshot_10k",
                format!(
                    "full snapshot on 10k returned error {} after {:.2} ms: {} (the S1 workspace uses paged reads instead)",
                    error.code, elapsed, error.message
                ),
            );
        }
    }
    Ok(())
}

fn measure_rpc_surfaces(
    report: &mut Report,
    service: &Service,
) -> Result<(), Box<dyn std::error::Error>> {
    measure_registered_surface(
        report,
        service,
        "view.query",
        json!({"query": "state:TODO", "limit": 50, "today": TODAY}),
        "rpc_view_page_50_p95_ms",
        100.0,
        "paged view.query",
    )?;
    measure_registered_surface(
        report,
        service,
        "node.detail",
        json!({"id": "task-0"}),
        "rpc_node_detail_p95_ms",
        20.0,
        "node.detail",
    )?;
    let search_params = json!({"query": "Task 123", "limit": 50, "today": TODAY});
    match probe_method(service, "search.query", &search_params)? {
        MethodProbe::Available => {
            let (timings, _) = repeated_rpc(
                service,
                "search.query",
                Some(search_params),
                RPC_SURFACE_SAMPLES,
            )?;
            report.at_most(
                "rpc_search_page_p95_ms",
                p95_or_err(&timings, "search timing")?,
                150.0,
                "ms",
                format!(
                    "search.query page (query \"Task 123\", limit 50) over 10k fixture, {} samples, {}; paged request limit 50",
                    timings.len(),
                    range_text(&timings)
                ),
            );
            report.unavailable(
                "rpc_search_first_result_ms",
                "ms",
                "the single-paged search RPC returns the complete first page; first-result <=100 ms cannot be separated without streaming",
            );
        }
        MethodProbe::Missing(error) => {
            report.unavailable(
                "rpc_search_page_p95_ms",
                "ms",
                format!(
                    "search.query is not registered ({}); web read RPC is unavailable",
                    error.code
                ),
            );
            report.unavailable(
                "rpc_search_first_result_ms",
                "ms",
                format!(
                    "search.query is not registered ({}); web read RPC is unavailable",
                    error.code
                ),
            );
        }
        MethodProbe::Rejected(error) => {
            let reason = format!(
                "search.query rejected the harness probe parameters ({}: {}); update probe when the RPC contract changes",
                error.code, error.message
            );
            report.unavailable("rpc_search_page_p95_ms", "ms", reason.clone());
            report.unavailable("rpc_search_first_result_ms", "ms", reason);
        }
    }
    report.unavailable(
        "mutation_pending_ui_ms",
        "ms",
        "pending control timing (immediate data-pending/aria-busy and 300 ms Saving label) is exercised by the deterministic DOM tests; this loopback harness does not capture browser paint/input latency",
    );
    Ok(())
}

fn measure_registered_surface(
    report: &mut Report,
    service: &Service,
    method: &str,
    params: Value,
    metric: &str,
    budget_ms: f64,
    label: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    match probe_method(service, method, &params)? {
        MethodProbe::Available => {
            let (timings, _) = repeated_rpc(service, method, Some(params), RPC_SURFACE_SAMPLES)?;
            report.at_most(
                metric,
                p95_or_err(&timings, label)?,
                budget_ms,
                "ms",
                format!(
                    "{method} over 10k fixture, {} samples, {}",
                    timings.len(),
                    range_text(&timings)
                ),
            );
        }
        MethodProbe::Missing(error) => report.unavailable(
            metric,
            "ms",
            format!(
                "{method} is not registered ({}); web read RPC is unavailable",
                error.code
            ),
        ),
        MethodProbe::Rejected(error) => report.unavailable(
            metric,
            "ms",
            format!(
                "{method} rejected the harness probe parameters ({}: {}); update probe when the RPC contract lands",
                error.code, error.message
            ),
        ),
    }
    Ok(())
}

enum MethodProbe {
    Available,
    Missing(RpcError),
    Rejected(RpcError),
}

fn probe_method(
    service: &Service,
    method: &str,
    params: &Value,
) -> Result<MethodProbe, Box<dyn std::error::Error>> {
    match http::rpc(service.addr, &service.token, method, Some(params.clone()))? {
        RpcReply::Ok(_) => Ok(MethodProbe::Available),
        RpcReply::Error(error) if error.code == -32601 => Ok(MethodProbe::Missing(error)),
        RpcReply::Error(error) => Ok(MethodProbe::Rejected(error)),
    }
}

fn repeated_rpc(
    service: &Service,
    method: &str,
    params: Option<Value>,
    samples: usize,
) -> Result<(Vec<f64>, Option<Value>), Box<dyn std::error::Error>> {
    let mut timings = Vec::with_capacity(samples);
    let mut last = None;
    for _ in 0..samples {
        let started = Instant::now();
        let reply = http::rpc(service.addr, &service.token, method, params.clone())?;
        let elapsed = started.elapsed().as_secs_f64() * 1000.0;
        match reply {
            RpcReply::Ok(value) => {
                timings.push(elapsed);
                last = Some(value);
            }
            RpcReply::Error(error) => {
                return Err(format!("{method} failed: {} {}", error.code, error.message).into());
            }
        }
    }
    Ok((timings, last))
}

fn measure_mutation(
    report: &mut Report,
    service: &Service,
    vault: &std::path::Path,
) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(target_os = "macos")]
    {
        let scope = match http::rpc(service.addr, &service.token, "mutations.retry_scope", None)? {
            RpcReply::Ok(value) => value["retry_scope"]
                .as_str()
                .ok_or("missing retry_scope")?
                .to_owned(),
            RpcReply::Error(error) => {
                return Err(format!(
                    "mutations.retry_scope failed: {} {}",
                    error.code, error.message
                )
                .into());
            }
        };
        let path = vault.join("file-0.org");
        let mut revision = exponential_org::FileRevision::from_bytes(&fs::read(&path)?).to_string();
        let before_preview = fs::read(&path)?;
        match http::rpc(
            service.addr,
            &service.token,
            "command.preview",
            Some(json!({
                "command": "node.edit_title",
                "params": {
                    "id": "task-0",
                    "expected_revision": revision,
                    "title": "Task 0 preview",
                },
            })),
        )? {
            RpcReply::Ok(_) => {
                let mut preview_samples = Vec::with_capacity(MUTATION_SAMPLES);
                for index in 0..MUTATION_SAMPLES {
                    let started = Instant::now();
                    let reply = http::rpc(
                        service.addr,
                        &service.token,
                        "command.preview",
                        Some(json!({
                            "command": "node.edit_title",
                            "params": {
                                "id": "task-0",
                                "expected_revision": revision,
                                "title": format!("Task 0 preview {index}"),
                            },
                        })),
                    )?;
                    let elapsed = started.elapsed().as_secs_f64() * 1000.0;
                    match reply {
                        RpcReply::Ok(value) if value["changed"] == true => {
                            preview_samples.push(elapsed);
                        }
                        RpcReply::Ok(value) => {
                            return Err(
                                format!("preview {index} unexpected result: {value}").into()
                            );
                        }
                        RpcReply::Error(error) => {
                            return Err(format!(
                                "command.preview failed: {} {}",
                                error.code, error.message
                            )
                            .into());
                        }
                    }
                }
                if fs::read(&path)? != before_preview {
                    return Err("command.preview mutated the vault file".into());
                }
                report.at_most(
                    "preview_round_trip_p95_ms",
                    p95_or_err(&preview_samples, "preview timing")?,
                    100.0,
                    "ms",
                    format!(
                        "command.preview node.edit_title over loopback on 10k single-file fixture, {} samples, {}; read-only exact diff, zero vault bytes written",
                        preview_samples.len(),
                        range_text(&preview_samples)
                    ),
                );
            }
            RpcReply::Error(error) => {
                report.unavailable(
                    "preview_round_trip_p95_ms",
                    "ms",
                    format!(
                        "command.preview rejected the contract-valid probe ({}: {}); no preview latency recorded",
                        error.code, error.message
                    ),
                );
            }
        }
        match http::rpc(
            service.addr,
            &service.token,
            "command.preview",
            Some(json!({
                "command": "node.set_priority",
                "params": {
                    "id": "task-0",
                    "priority": "high",
                    "expected_revisions": {"file-0.org": revision},
                },
            })),
        )? {
            RpcReply::Ok(_) => {
                let mut preview_samples = Vec::with_capacity(MUTATION_SAMPLES);
                for index in 0..MUTATION_SAMPLES {
                    let priority = if index.is_multiple_of(2) {
                        "high"
                    } else {
                        "medium"
                    };
                    let started = Instant::now();
                    let reply = http::rpc(
                        service.addr,
                        &service.token,
                        "command.preview",
                        Some(json!({
                            "command": "node.set_priority",
                            "params": {
                                "id": "task-0",
                                "priority": priority,
                                "expected_revisions": {"file-0.org": revision},
                            },
                        })),
                    )?;
                    let elapsed = started.elapsed().as_secs_f64() * 1000.0;
                    match reply {
                        RpcReply::Ok(value) if value["changed"] == true => {
                            preview_samples.push(elapsed);
                        }
                        RpcReply::Ok(value) => {
                            return Err(format!(
                                "field preview {index} unexpected result: {value}"
                            )
                            .into());
                        }
                        RpcReply::Error(error) => {
                            return Err(format!(
                                "command.preview node.set_priority failed: {} {}",
                                error.code, error.message
                            )
                            .into());
                        }
                    }
                }
                if fs::read(&path)? != before_preview {
                    return Err("field command.preview mutated the vault file".into());
                }
                report.at_most(
                    "preview_field_round_trip_p95_ms",
                    p95_or_err(&preview_samples, "field preview timing")?,
                    100.0,
                    "ms",
                    format!(
                        "command.preview node.set_priority over loopback on 10k single-file fixture, {} samples, {}; read-only exact diff",
                        preview_samples.len(),
                        range_text(&preview_samples)
                    ),
                );
            }
            RpcReply::Error(error) => {
                report.unavailable(
                    "preview_field_round_trip_p95_ms",
                    "ms",
                    format!(
                        "command.preview node.set_priority rejected the contract-valid probe ({}: {}); no field preview latency recorded",
                        error.code, error.message
                    ),
                );
            }
        }
        let mut samples = Vec::with_capacity(MUTATION_SAMPLES);
        for index in 0..MUTATION_SAMPLES {
            let title = format!("Task 0 updated {index}");
            let params = json!({
                "retry_scope": scope,
                "retry_key": format!("web-perf-{index}-{}", std::process::id()),
                "id": "task-0",
                "expected_revision": revision,
                "title": title,
                "actor_label": "web-perf",
            });
            let started = Instant::now();
            let reply = http::rpc(
                service.addr,
                &service.token,
                "node.edit_title",
                Some(params),
            )?;
            let elapsed = started.elapsed().as_secs_f64() * 1000.0;
            match reply {
                RpcReply::Ok(value) => {
                    if value["changed"] != true {
                        return Err(format!("mutation {index} reported no change").into());
                    }
                    revision = value["revision"]
                        .as_str()
                        .ok_or("mutation response missing revision")?
                        .to_owned();
                    samples.push(elapsed);
                }
                RpcReply::Error(error) => {
                    return Err(format!(
                        "node.edit_title failed: {} {}",
                        error.code, error.message
                    )
                    .into());
                }
            }
        }
        report.at_most(
            "mutation_title_including_write_p95_ms",
            p95_or_err(&samples, "mutation timing")?,
            150.0,
            "ms",
            format!(
                "node.edit_title over loopback on 10k single-file fixture, {} samples, {}; includes HTTP, validation, atomic write and fsync",
                samples.len(),
                range_text(&samples)
            ),
        );

        let mut field_samples = Vec::with_capacity(MUTATION_SAMPLES);
        for index in 0..MUTATION_SAMPLES {
            let priority = if index.is_multiple_of(2) {
                "high"
            } else {
                "medium"
            };
            let params = json!({
                "retry_scope": scope,
                "retry_key": format!("web-perf-priority-{index}-{}", std::process::id()),
                "id": "task-0",
                "priority": priority,
                "expected_revisions": {"file-0.org": revision},
                "actor_label": "web-perf",
            });
            let started = Instant::now();
            let reply = http::rpc(
                service.addr,
                &service.token,
                "node.set_priority",
                Some(params),
            )?;
            let elapsed = started.elapsed().as_secs_f64() * 1000.0;
            match reply {
                RpcReply::Ok(value) => {
                    if value["changed"] != true {
                        return Err(format!("field mutation {index} reported no change").into());
                    }
                    revision = value["revision"]
                        .as_str()
                        .ok_or("field mutation response missing revision")?
                        .to_owned();
                    field_samples.push(elapsed);
                }
                RpcReply::Error(error) => {
                    return Err(format!(
                        "node.set_priority failed: {} {}",
                        error.code, error.message
                    )
                    .into());
                }
            }
        }
        report.at_most(
            "mutation_priority_including_write_p95_ms",
            p95_or_err(&field_samples, "field mutation timing")?,
            150.0,
            "ms",
            format!(
                "node.set_priority over loopback on 10k single-file fixture, {} samples, {}; includes HTTP, validation, atomic write and fsync",
                field_samples.len(),
                range_text(&field_samples)
            ),
        );

        let mut undo_samples = Vec::with_capacity(MUTATION_SAMPLES);
        for index in 0..MUTATION_SAMPLES {
            let expected_before_bytes = fs::read(&path)?;
            let expected_before_revision =
                exponential_org::FileRevision::from_bytes(&expected_before_bytes).to_string();
            let apply = http::rpc(
                service.addr,
                &service.token,
                "node.edit_title",
                Some(json!({
                    "retry_scope": scope,
                    "retry_key": format!("web-perf-undo-setup-{index}-{}", std::process::id()),
                    "id": "task-0",
                    "expected_revision": expected_before_revision,
                    "title": format!("Task 0 undo sample {index}"),
                    "actor_label": "web-perf",
                })),
            )?;
            if !matches!(apply, RpcReply::Ok(ref value) if value["changed"] == true) {
                return Err(format!("undo setup mutation {index} did not change the task").into());
            }
            let params = json!({
                "retry_scope": scope,
                "retry_key": format!("web-perf-undo-{index}-{}", std::process::id()),
                "actor_label": "web-perf",
            });
            let started = Instant::now();
            let reply = http::rpc(service.addr, &service.token, "history.undo", Some(params))?;
            let elapsed = started.elapsed().as_secs_f64() * 1000.0;
            match reply {
                RpcReply::Ok(value) => {
                    if value["changed"] != true {
                        return Err(format!("undo {index} reported no change").into());
                    }
                    if fs::read(&path)? != expected_before_bytes {
                        return Err(format!("undo {index} did not restore exact bytes").into());
                    }
                    undo_samples.push(elapsed);
                }
                RpcReply::Error(error) => {
                    return Err(
                        format!("history.undo failed: {} {}", error.code, error.message).into(),
                    );
                }
            }
        }
        report.at_most(
            "undo_fresh_p95_ms",
            p95_or_err(&undo_samples, "undo timing")?,
            150.0,
            "ms",
            format!(
                "history.undo over loopback after a fresh title edit on 10k single-file fixture, {} samples, {}; includes HTTP, revision check, atomic restore and fsync, verifies exact restored bytes",
                undo_samples.len(),
                range_text(&undo_samples)
            ),
        );
        report.unavailable(
            "mutation_excluding_fsync_ms",
            "ms",
            "the service write path always performs the durable atomic replacement; isolating a non-fsync latency needs a separate write path",
        );
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (service, vault);
        for name in [
            "preview_round_trip_p95_ms",
            "preview_field_round_trip_p95_ms",
            "mutation_title_including_write_p95_ms",
            "mutation_priority_including_write_p95_ms",
            "undo_fresh_p95_ms",
            "mutation_excluding_fsync_ms",
        ] {
            report.unavailable(name, "ms", "VaultMutations is compiled only on macOS");
        }
    }
    Ok(())
}

fn measure_mixed_snapshot(
    report: &mut Report,
    service: &Service,
    file_count: usize,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut samples = Vec::with_capacity(SNAPSHOT_SAMPLES);
    let mut revision = String::new();
    let mut nodes = 0usize;
    for _ in 0..SNAPSHOT_SAMPLES {
        let started = Instant::now();
        let reply = http::rpc(
            service.addr,
            &service.token,
            "vault.snapshot",
            Some(json!({"today": TODAY})),
        )?;
        let elapsed = started.elapsed().as_secs_f64() * 1000.0;
        match reply {
            RpcReply::Ok(value) => {
                samples.push(elapsed);
                revision = value["snapshot_revision"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned();
                nodes = value["nodes"].as_array().map_or(0, Vec::len);
            }
            RpcReply::Error(error) => {
                return Err(
                    format!("mixed snapshot failed: {} {}", error.code, error.message).into(),
                );
            }
        }
    }
    report.info(
        "vault_snapshot_mixed_p95_ms",
        p95_or_err(&samples, "mixed snapshot timing")?,
        "ms",
        format!(
            "full snapshot of mixed fixture ({file_count} files, {nodes} nodes), {} samples, {}; diagnostic, not the paged page budget",
            samples.len(),
            range_text(&samples)
        ),
    );
    let mut known = Vec::with_capacity(SNAPSHOT_SAMPLES);
    for _ in 0..SNAPSHOT_SAMPLES {
        let started = Instant::now();
        let reply = http::rpc(
            service.addr,
            &service.token,
            "vault.snapshot",
            Some(json!({"today": TODAY, "known_revision": revision})),
        )?;
        let elapsed = started.elapsed().as_secs_f64() * 1000.0;
        match reply {
            RpcReply::Ok(value) if value["unchanged"] == true => known.push(elapsed),
            RpcReply::Ok(value) => {
                return Err(format!("known_revision snapshot changed: {value}").into());
            }
            RpcReply::Error(error) => {
                return Err(format!(
                    "known_revision snapshot failed: {} {}",
                    error.code, error.message
                )
                .into());
            }
        }
    }
    report.info(
        "vault_snapshot_known_revision_p95_ms",
        p95_or_err(&known, "known revision timing")?,
        "ms",
        format!(
            "vault.snapshot unchanged probe on mixed fixture, {} samples, {}",
            known.len(),
            range_text(&known)
        ),
    );
    Ok(())
}

fn measure_browser_main(report: &mut Report, probe: &BrowserProbe) {
    if !probe.available {
        let reason = probe.reason();
        for (name, unit) in browser_budget_names() {
            report.unavailable(name, unit, format!("browser probe unavailable: {reason}"));
        }
        return;
    }
    report.info_text(
        "browser_probe",
        format!(
            "executable: {}; {} observed requests; {} non-loopback",
            probe.browser.as_deref().unwrap_or("unknown"),
            probe.requests.len(),
            probe.non_loopback_requests.len()
        ),
    );
    if !probe.resources.is_empty() {
        let decoded: f64 = probe
            .resources
            .iter()
            .filter_map(|resource| resource.decoded_body_size)
            .sum();
        let encoded: f64 = probe
            .resources
            .iter()
            .filter_map(|resource| resource.encoded_body_size)
            .sum();
        let transfer: f64 = probe
            .resources
            .iter()
            .filter_map(|resource| resource.transfer_size)
            .sum();
        report.info(
            "browser_shell_resources_bytes",
            decoded,
            "bytes",
            format!(
                "last shell load subresource timing (JS+CSS): decoded {decoded:.0} B, encoded {encoded:.0} B, transfer {transfer:.0} B across {} resources",
                probe.resources.len()
            ),
        );
    }
    match probe.fcp_p95_ms {
        Some(fcp) => report.at_most(
            "browser_fcp_p95_ms",
            fcp,
            300.0,
            "ms",
            format!(
                "first contentful paint p95 over {} warm loopback shell loads ({}), HTTP cache disabled",
                probe.fcp_runs_ms.len(),
                range_text(&probe.fcp_runs_ms)
            ),
        ),
        None => report.unavailable(
            "browser_fcp_p95_ms",
            "ms",
            "browser did not report first-contentful-paint entries",
        ),
    }
    match probe.interactive_p95_ms {
        Some(interactive) => report.at_most(
            "browser_shell_interactive_p95_ms",
            interactive,
            1_000.0,
            "ms",
            "shell input focus and animation frame after load; connected S1 workspace interaction timings are reported in the browser rows below",
        ),
        None => report.unavailable(
            "browser_shell_interactive_p95_ms",
            "ms",
            "browser probe could not focus the shell token input",
        ),
    }
    report.at_most(
        "browser_non_loopback_requests",
        probe.non_loopback_requests.len() as f64,
        0.0,
        "requests",
        if probe.non_loopback_requests.is_empty() {
            "all observed browser requests stayed on loopback".to_owned()
        } else {
            format!(
                "non-loopback requests observed: {}",
                probe.non_loopback_requests.join(", ")
            )
        },
    );
    let connection = &probe.connected;
    report.info_text(
        "browser_10k_connection",
        format!(
            "connected={} status={} elapsed={:.2} ms",
            connection.connected,
            connection
                .status
                .clone()
                .or_else(|| connection.reason.clone())
                .unwrap_or_else(|| "unknown".into()),
            connection.connect_ms.unwrap_or(0.0)
        ),
    );
    if connection.connected {
        if let Some(state) = &probe.connected_state {
            measure_connected_browser_state(report, state);
            for (name, value, limit) in [
                ("browser_palette_open_ms", state.palette.open_p95_ms, 50.0),
                (
                    "browser_palette_keystroke_ms",
                    state.palette.filter_p95_ms,
                    30.0,
                ),
            ] {
                if let Some(value) = value.filter(|_| state.palette.samples == 50) {
                    report.at_most(
                        name,
                        value,
                        limit,
                        "ms",
                        "p95 from input to visible results; 5 warm-ups, 50 measured cycles",
                    );
                } else {
                    report.unavailable(
                        name,
                        "ms",
                        state
                            .palette
                            .reason
                            .as_deref()
                            .unwrap_or("browser probe did not complete 50 measured palette cycles"),
                    );
                }
            }
            report.unavailable(
                "browser_in_view_filter_keystroke_ms",
                "ms",
                "browser probe does not time the S1 in-view filter surface yet; DOM filter tests cover behavior",
            );
            report.unavailable(
                "browser_global_search_first_ms",
                "ms",
                "browser probe does not time the S1 global search surface yet; DOM search tests cover behavior",
            );
            report.unavailable(
                "browser_global_search_complete_ms",
                "ms",
                "browser probe does not time completed S1 global search results yet; DOM search tests cover behavior",
            );
        } else {
            mark_connected_browser_unavailable(
                report,
                "connected 10k state was not captured by the browser probe",
            );
        }
    } else {
        let status = connection
            .status
            .clone()
            .or_else(|| connection.reason.clone())
            .unwrap_or_else(|| "not connected".into());
        mark_connected_browser_unavailable(
            report,
            &format!("10k workspace did not connect in the S1 paged workspace ({status})"),
        );
    }
}

fn measure_connected_browser_state(report: &mut Report, state: &browser::ConnectedState) {
    match (
        state.view_switch.available,
        state.view_switch.view_switch_ms,
    ) {
        (true, Some(value)) => report.at_most(
            "browser_view_switch_p95_ms",
            value,
            50.0,
            "ms",
            format!(
                "click to view tab through the rendered target view, {} rendered rows",
                state
                    .view_switch
                    .rendered_rows
                    .unwrap_or(state.rendered_rows)
            ),
        ),
        (true, None) => report.unavailable(
            "browser_view_switch_p95_ms",
            "ms",
            "browser probe reported view switch available without a timing value",
        ),
        (false, _) => report.unavailable(
            "browser_view_switch_p95_ms",
            "ms",
            state
                .view_switch
                .reason
                .clone()
                .unwrap_or_else(|| "no view tabs available".into()),
        ),
    }
    match (
        state.keyboard_selection.available,
        state.keyboard_selection.changed,
        state.keyboard_selection.elapsed_ms,
    ) {
        (true, true, Some(value)) => report.at_most(
            "browser_selection_move_ms",
            value,
            16.0,
            "ms",
            "keydown j DOM update on the loaded view",
        ),
        (true, true, None) => report.unavailable(
            "browser_selection_move_ms",
            "ms",
            "browser probe reported keyboard selection movement without elapsed_ms",
        ),
        (true, false, _) => report.unavailable(
            "browser_selection_move_ms",
            "ms",
            state.keyboard_selection.reason.clone().unwrap_or_else(|| {
                "keyboard selection move did not change the active row on 'j'".into()
            }),
        ),
        (false, _, _) => report.unavailable(
            "browser_selection_move_ms",
            "ms",
            state
                .keyboard_selection
                .reason
                .clone()
                .unwrap_or_else(|| "keyboard selection measurement unavailable".into()),
        ),
    }
    if state.scroll.available {
        match state.scroll.frame_times_ms.as_deref() {
            Some(frames) if !frames.is_empty() => {
                if let Some(frame_p95) = p95(frames) {
                    let max_frame = frames.iter().copied().fold(0.0_f64, f64::max);
                    let rows = state.scroll.mounted_rows.unwrap_or(state.rendered_rows);
                    report.at_most(
                        "browser_scroll_frame_p95_ms",
                        frame_p95,
                        16.7,
                        "ms",
                        format!(
                            "{} animation frames while scrolling; max frame {:.2} ms; {} mounted rows",
                            frames.len(),
                            max_frame,
                            rows
                        ),
                    );
                    report.at_most(
                        "browser_scroll_max_task_ms",
                        max_frame,
                        50.0,
                        "ms",
                        "largest animation-frame interval during the scroll sample",
                    );
                    report.at_most(
                        "browser_scroll_mounted_rows",
                        rows as f64,
                        150.0,
                        "rows",
                        "mounted DOM rows during the scroll sample",
                    );
                } else {
                    mark_scroll_unavailable(
                        report,
                        "browser probe scroll frames had no percentile",
                    );
                }
            }
            Some(_) => {
                mark_scroll_unavailable(report, "browser probe returned empty scroll frame samples")
            }
            None => mark_scroll_unavailable(
                report,
                "browser probe reported scroll available without frame timings",
            ),
        }
    } else {
        let reason = state
            .scroll
            .reason
            .clone()
            .unwrap_or_else(|| "scroll measurement unavailable".into());
        mark_scroll_unavailable(report, &reason);
    }
    if let Some(bytes) = state.js_heap_used_bytes {
        report.at_most(
            "browser_tab_heap_10k_mb",
            bytes / MB,
            150.0,
            "MB",
            format!(
                "JS heap after loading the 10k view; {} DOM nodes",
                state.dom_nodes.unwrap_or(0.0) as u64
            ),
        );
    } else {
        report.unavailable(
            "browser_tab_heap_10k_mb",
            "MB",
            "browser probe did not report JSHeapUsedSize",
        );
    }
}

fn mark_scroll_unavailable(report: &mut Report, reason: &str) {
    for (name, unit) in [
        ("browser_scroll_frame_p95_ms", "ms"),
        ("browser_scroll_max_task_ms", "ms"),
        ("browser_scroll_mounted_rows", "rows"),
    ] {
        report.unavailable(name, unit, reason);
    }
}

fn mark_connected_browser_unavailable(report: &mut Report, reason: &str) {
    for (name, unit) in [
        ("browser_view_switch_p95_ms", "ms"),
        ("browser_selection_move_ms", "ms"),
        ("browser_scroll_frame_p95_ms", "ms"),
        ("browser_scroll_max_task_ms", "ms"),
        ("browser_scroll_mounted_rows", "rows"),
        ("browser_palette_open_ms", "ms"),
        ("browser_palette_keystroke_ms", "ms"),
        ("browser_in_view_filter_keystroke_ms", "ms"),
        ("browser_global_search_first_ms", "ms"),
        ("browser_global_search_complete_ms", "ms"),
        ("browser_tab_heap_10k_mb", "MB"),
    ] {
        report.unavailable(name, unit, reason);
    }
}

fn browser_budget_names() -> [(&'static str, &'static str); 14] {
    [
        ("browser_fcp_p95_ms", "ms"),
        ("browser_shell_interactive_p95_ms", "ms"),
        ("browser_non_loopback_requests", "requests"),
        ("browser_view_switch_p95_ms", "ms"),
        ("browser_selection_move_ms", "ms"),
        ("browser_scroll_frame_p95_ms", "ms"),
        ("browser_scroll_max_task_ms", "ms"),
        ("browser_scroll_mounted_rows", "rows"),
        ("browser_palette_open_ms", "ms"),
        ("browser_palette_keystroke_ms", "ms"),
        ("browser_in_view_filter_keystroke_ms", "ms"),
        ("browser_global_search_first_ms", "ms"),
        ("browser_global_search_complete_ms", "ms"),
        ("browser_tab_heap_10k_mb", "MB"),
    ]
}

fn measure_browser_mixed(report: &mut Report, probe: &BrowserProbe) {
    if !probe.available {
        report.info_text(
            "browser_mixed_diagnostics",
            format!("unavailable: {}", probe.reason()),
        );
        return;
    }
    let connection = &probe.connected;
    if !connection.connected {
        report.info_text(
            "browser_mixed_diagnostics",
            format!(
                "not connected: {}",
                connection
                    .status
                    .clone()
                    .or_else(|| connection.reason.clone())
                    .unwrap_or_else(|| "unknown".into())
            ),
        );
        return;
    }
    let Some(state) = &probe.connected_state else {
        return;
    };
    if let Some(ms) = connection.connect_ms {
        report.info(
            "browser_mixed_connect_ms",
            ms,
            "ms",
            "click Connect through snapshot render on the mixed fixture",
        );
    }
    report.info(
        "browser_mixed_rendered_rows",
        state.rendered_rows as f64,
        "rows",
        format!(
            "all rows mounted without virtualization on the mixed fixture ({} tabs, {} selected rows, current preview)",
            state.tabs, state.selected_rows
        ),
    );
    if let Some(ms) = state.view_switch.view_switch_ms {
        report.info(
            "browser_mixed_view_switch_ms",
            ms,
            "ms",
            format!(
                "view tab click through two animation frames on mixed fixture; {} rendered rows",
                state
                    .view_switch
                    .rendered_rows
                    .unwrap_or(state.rendered_rows)
            ),
        );
    }
    if let Some(ms) = state.click_selection.click_selection_ms {
        report.info(
            "browser_mixed_click_selection_ms",
            ms,
            "ms",
            "pointer click selection diagnostic on mixed preview; not the keyboard selection budget",
        );
    }
    if let Some(bytes) = state.js_heap_used_bytes {
        report.info(
            "browser_mixed_js_heap_mb",
            bytes / MB,
            "MB",
            format!(
                "JS heap after loading mixed fixture; {} DOM nodes",
                state.dom_nodes.unwrap_or(0.0) as u64
            ),
        );
    }
}

fn measure_service_resources(
    report: &mut Report,
    tasks_service: &Service,
    mixed_service: &Service,
) -> Result<(), Box<dyn std::error::Error>> {
    if let Some(kb) = tasks_service.rss_kilobytes() {
        report.info(
            "service_rss_after_10k_attempt_mb",
            kb as f64 / KB,
            "MB",
            "RSS after the 10k full snapshot request returned the response limit; not a resident 10k view",
        );
    }
    if let Some(kb) = mixed_service.rss_kilobytes() {
        report.info(
            "service_rss_after_mixed_snapshot_mb",
            kb as f64 / KB,
            "MB",
            "RSS of read-only service child after mixed snapshot requests",
        );
    }
    report.unavailable(
        "service_rss_10k_view_mb",
        "MB",
        "RSS is sampled after the failed 10k snapshot request; a dedicated resident 10k view RSS row is not measured separately (browser connect and heap rows cover the S1 view)",
    );
    let before = tasks_service.cpu_seconds();
    let started = Instant::now();
    thread::sleep(Duration::from_secs(IDLE_SECONDS));
    let elapsed = started.elapsed().as_secs_f64();
    let after = tasks_service.cpu_seconds();
    match (before, after) {
        (Some(before), Some(after)) if elapsed > 0.0 => {
            let delta = (after - before).max(0.0);
            let percent = delta / elapsed * 100.0;
            report.at_most(
                "service_idle_cpu_average_percent",
                percent,
                1.0,
                "%",
                format!(
                    "idle service child over {:.2} s wall time, ps CPU-time delta {:.2} s, no requests during window",
                    elapsed, delta
                ),
            );
        }
        _ => report.unavailable(
            "service_idle_cpu_average_percent",
            "%",
            "could not read child CPU time through ps",
        ),
    }
    Ok(())
}

fn p95(values: &[f64]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    let index = ((sorted.len() as f64 * 0.95).ceil() as usize)
        .saturating_sub(1)
        .min(sorted.len() - 1);
    Some(sorted[index])
}

fn p95_or_err(values: &[f64], label: &str) -> Result<f64, Box<dyn std::error::Error>> {
    p95(values).ok_or_else(|| format!("missing {label} samples").into())
}

fn range_text(values: &[f64]) -> String {
    if values.is_empty() {
        return "no samples".into();
    }
    let mut sorted = values.to_vec();
    sorted.sort_by(f64::total_cmp);
    format!("range {:.2}–{:.2} ms", sorted[0], sorted[sorted.len() - 1])
}

#[cfg(test)]
mod tests {
    use super::*;
    use report::Status;

    fn connected_probe(state: browser::ConnectedState) -> BrowserProbe {
        BrowserProbe {
            available: true,
            reason: None,
            browser: Some("test-browser".into()),
            fcp_runs_ms: vec![10.0],
            fcp_p95_ms: Some(10.0),
            interactive_p95_ms: Some(20.0),
            requests: vec!["http://127.0.0.1:1/".into()],
            non_loopback_requests: Vec::new(),
            resources: Vec::new(),
            connected: browser::ConnectResult {
                connected: true,
                connect_ms: Some(1.0),
                status: Some("Connected".into()),
                reason: None,
            },
            connected_state: Some(state),
        }
    }

    fn status_of<'a>(report: &'a Report, name: &str) -> &'a Status {
        let rows: Vec<_> = report
            .measurements
            .iter()
            .filter(|measurement| measurement.name == name)
            .collect();
        assert_eq!(rows.len(), 1, "expected exactly one row for {name}");
        &rows[0].status
    }

    fn assert_all_browser_budget_rows(report: &Report) {
        for (name, _) in browser_budget_names() {
            let count = report
                .measurements
                .iter()
                .filter(|measurement| measurement.name == name)
                .count();
            assert_eq!(count, 1, "missing or duplicate browser budget row {name}");
        }
    }

    #[test]
    fn unavailable_browser_probe_emits_every_budget_row() {
        let mut report = Report::default();
        measure_browser_main(&mut report, &BrowserProbe::unavailable("tool missing"));
        assert_all_browser_budget_rows(&report);
        for (name, _) in browser_budget_names() {
            assert_eq!(status_of(&report, name), &Status::Unavailable, "{name}");
        }
    }

    #[test]
    fn connected_state_without_timings_still_emits_every_budget_row() {
        let state = browser::ConnectedState {
            tabs: 1,
            rendered_rows: 10,
            selected_rows: 0,
            view_switch: browser::ViewSwitchProbe {
                available: true,
                reason: None,
                view_switch_ms: None,
                rendered_rows: Some(10),
            },
            keyboard_selection: browser::KeyboardSelectionProbe {
                available: true,
                reason: None,
                changed: true,
                elapsed_ms: None,
            },
            click_selection: browser::ClickSelectionProbe::default(),
            palette: browser::PaletteProbe::default(),
            scroll: browser::ScrollProbe {
                available: true,
                reason: None,
                frame_times_ms: Some(Vec::new()),
                mounted_rows: Some(10),
            },
            js_heap_used_bytes: None,
            dom_nodes: None,
        };
        let mut report = Report::default();
        measure_browser_main(&mut report, &connected_probe(state));
        assert_all_browser_budget_rows(&report);
        for name in [
            "browser_view_switch_p95_ms",
            "browser_selection_move_ms",
            "browser_scroll_frame_p95_ms",
            "browser_scroll_max_task_ms",
            "browser_scroll_mounted_rows",
            "browser_tab_heap_10k_mb",
        ] {
            assert_eq!(status_of(&report, name), &Status::Unavailable, "{name}");
        }
        assert_eq!(status_of(&report, "browser_fcp_p95_ms"), &Status::Pass);
    }

    #[test]
    fn connected_state_with_values_passes_measured_budget_rows() {
        let state = browser::ConnectedState {
            tabs: 2,
            rendered_rows: 100,
            selected_rows: 1,
            view_switch: browser::ViewSwitchProbe {
                available: true,
                reason: None,
                view_switch_ms: Some(12.0),
                rendered_rows: Some(100),
            },
            keyboard_selection: browser::KeyboardSelectionProbe {
                available: true,
                reason: None,
                changed: true,
                elapsed_ms: Some(4.0),
            },
            click_selection: browser::ClickSelectionProbe::default(),
            palette: browser::PaletteProbe {
                open_p95_ms: Some(50.0),
                filter_p95_ms: Some(30.1),
                samples: 50,
                reason: None,
            },
            scroll: browser::ScrollProbe {
                available: true,
                reason: None,
                frame_times_ms: Some(vec![6.0; 60]),
                mounted_rows: Some(100),
            },
            js_heap_used_bytes: Some(50.0 * MB),
            dom_nodes: Some(1_000.0),
        };
        let mut report = Report::default();
        measure_browser_main(&mut report, &connected_probe(state));
        assert_all_browser_budget_rows(&report);
        for name in [
            "browser_view_switch_p95_ms",
            "browser_selection_move_ms",
            "browser_scroll_frame_p95_ms",
            "browser_scroll_max_task_ms",
            "browser_scroll_mounted_rows",
            "browser_tab_heap_10k_mb",
        ] {
            assert_eq!(status_of(&report, name), &Status::Pass, "{name}");
        }
        assert_eq!(status_of(&report, "browser_palette_open_ms"), &Status::Pass);
        assert_eq!(
            status_of(&report, "browser_palette_keystroke_ms"),
            &Status::Fail
        );
        for name in [
            "browser_in_view_filter_keystroke_ms",
            "browser_global_search_first_ms",
            "browser_global_search_complete_ms",
        ] {
            assert_eq!(status_of(&report, name), &Status::Unavailable, "{name}");
        }
    }
}
