# Index and agenda benchmark

**Task:** IDX-6
**Environment:** Apple M1, 16 GB RAM, macOS 27.3 (26C62), pinned Nix
toolchain; release build, local process, 19 December 2026.

Run from the repository root:

```sh
nix develop -c cargo run --release --locked -p exponential-index --example agenda_bench
```

The deterministic synthetic fixture contains 10,000 TODO tasks, each with a
unique ID, tag, body, scheduled date and deadline. Half are dated 2026-12-19
and half 2026-12-26. The same 1,256,670 bytes are arranged as one large file
or 1,000 files of ten tasks each. Generation happens before timing. Each of
three runs constructs a new in-memory SQLite index, including schema setup,
parsing and ingestion. Each query is then executed ten times on that index;
the table shows the range of the three per-run averages. Result counts are
checked against the fixture, using 2026-12-19 as today.

| Layout | Build, ms | Scheduled today, ms | Deadline +7d, ms | All TODO sorted by deadline, ms |
| --- | ---: | ---: | ---: | ---: |
| One file | 109.3–114.0 | 16.6–17.1 | 16.6–23.1 | 18.3–19.3 |
| 1,000 files | 754.3–797.3 | 18.2–19.8 | 18.2–18.7 | 19.8–20.2 |

The first two queries each return 5,000 nodes; the sorted query returns
10,000. Fragmentation increased index construction time roughly sevenfold
in this synthetic case, while these query timings were similar. This identifies
fragmented ingestion as worth investigating, not a performance guarantee.

These are cold **index** builds from already resident strings, not cold disk
or filesystem-cache measurements. They exclude discovery, file reads, process
startup, CLI output, persistent SQLite and UI rendering. Query timings include
query parsing and result materialization but not rebuilding the index. The
current CLI rebuilds its in-memory index on each read, so its end-to-end
latency is not the query-only time above. The repeated identical synthetic
tasks do not represent all real vaults; results are single-machine measurements
without memory profiling, latency percentiles or a performance target.

Both this example and the [web performance harness](web-performance.md)
generate their fixtures through `exponential_index::fixtures`. The mixed
Unicode/CRLF fixture and browser/service budget checks live in that harness.
