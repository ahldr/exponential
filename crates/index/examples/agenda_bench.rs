use std::time::Instant;

use exponential_index::{Index, local_date_from_ymd};

const TASKS: usize = 10_000;
const RUNS: usize = 3;
const QUERY_RUNS: usize = 10;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let today = local_date_from_ymd(2026, 12, 19).ok_or("invalid date")?;
    for (label, per_file) in [("large", TASKS), ("fragmented", 10)] {
        let files = fixture(per_file);
        let bytes: usize = files.iter().map(|(_, source)| source.len()).sum();
        println!(
            "{label}: {} files, {TASKS} tasks, {bytes} bytes",
            files.len()
        );
        for run in 1..=RUNS {
            let start = Instant::now();
            let index = Index::from_files(files.iter().map(|(p, s)| (p.as_str(), s.as_str())))?;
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
    Ok(())
}

fn fixture(per_file: usize) -> Vec<(String, String)> {
    (0..TASKS / per_file)
        .map(|file| {
            let mut source = String::new();
            for id in file * per_file..(file + 1) * per_file {
                let day = if id % 2 == 0 { "19" } else { "26" };
                source.push_str(&format!(
                    "* TODO Task {id} :work:\nSCHEDULED: <2026-12-{day}> DEADLINE: <2026-12-{day}>\n:PROPERTIES:\n:ID: task-{id}\n:END:\nNotes for task {id}.\n"
                ));
            }
            (format!("file-{file}.org"), source)
        })
        .collect()
}
