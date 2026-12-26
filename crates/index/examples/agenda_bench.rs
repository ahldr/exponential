use std::time::Instant;

use exponential_index::fixtures::{Fixture, FixtureKind, MIXED_FILE_COUNT, MIXED_TASKS_PER_FILE};
use exponential_index::local_date_from_ymd;

const RUNS: usize = 3;
const QUERY_RUNS: usize = 10;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let today = local_date_from_ymd(2026, 12, 19).ok_or("invalid date")?;
    for (label, kind) in [
        ("large", FixtureKind::TasksOneFile),
        ("fragmented", FixtureKind::TasksThousandFiles),
    ] {
        let fixture = Fixture::generate(kind);
        println!(
            "{label}: {} files, {} tasks, {} bytes",
            fixture.files.len(),
            10_000,
            fixture.total_bytes()
        );
        for run in 1..=RUNS {
            let start = Instant::now();
            let index = index_fixture(&fixture)?;
            println!(
                "  run {run} build: {:.3} ms",
                start.elapsed().as_secs_f64() * 1000.0
            );
            for (query, expected) in [
                ("scheduled:today", 5_000),
                ("deadline:+7d archived:false", 5_000),
                ("state:TODO sort:deadline", 10_000),
            ] {
                let start = Instant::now();
                let mut count = 0;
                for _ in 0..QUERY_RUNS {
                    count = index
                        .query_str(query, today)?
                        .flat()
                        .ok_or("expected flat results")?
                        .len();
                }
                assert_eq!(count, expected, "{query}");
                println!(
                    "    {query}: {:.3} ms/query ({count} results)",
                    start.elapsed().as_secs_f64() * 1000.0 / QUERY_RUNS as f64
                );
            }
        }
    }
    let mixed = Fixture::generate(FixtureKind::Mixed);
    let start = Instant::now();
    let index = index_fixture(&mixed)?;
    println!(
        "mixed: {} files, {} tasks, {} bytes, build: {:.3} ms, {} nodes",
        mixed.files.len(),
        MIXED_FILE_COUNT * MIXED_TASKS_PER_FILE,
        mixed.total_bytes(),
        start.elapsed().as_secs_f64() * 1000.0,
        index.all_nodes()?.len()
    );
    Ok(())
}

fn index_fixture(
    fixture: &Fixture,
) -> Result<exponential_index::Index, Box<dyn std::error::Error>> {
    Ok(exponential_index::Index::from_files(
        fixture
            .files
            .iter()
            .map(|file| (file.path.as_str(), file.source.as_str())),
    )?)
}
