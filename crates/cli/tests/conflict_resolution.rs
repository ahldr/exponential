use std::{
    fs,
    path::PathBuf,
    process::Command,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct Fixture(PathBuf);

impl Fixture {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("exp-conflict-{}-{nonce}-{seq}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn displays_sources_and_creates_resolution_without_overwriting() {
    let f = Fixture::new();
    let left = f.0.join("left.org");
    let right = f.0.join("right.org");
    let merged = f.0.join("merged");
    let dest = f.0.join("resolved.org");
    fs::write(&left, b"* Left\r\n:OTHER:\r\n  keep  \r\n").unwrap();
    fs::write(&right, b"* Right\n# unknown\n").unwrap();
    fs::write(&merged, b"* Chosen\r\n# exact  \r\n").unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .arg("conflict-sources")
        .arg(&left)
        .arg(&right)
        .output()
        .unwrap();
    assert!(output.status.success());
    let text = String::from_utf8(output.stdout).unwrap();
    assert!(text.contains("* Left\r\n:OTHER:\r\n  keep  \r\n"));
    assert!(text.contains("* Right\n# unknown\n"));
    let revisions: Vec<_> = text
        .lines()
        .filter_map(|line| line.strip_prefix("revision: "))
        .collect();
    assert_eq!(revisions.len(), 2);
    let run = |destination: &PathBuf| {
        Command::new(env!("CARGO_BIN_EXE_exp"))
            .arg("conflict-resolve")
            .arg(&left)
            .arg(revisions[0])
            .arg(&right)
            .arg(revisions[1])
            .arg(&merged)
            .arg(destination)
            .output()
            .unwrap()
    };
    assert!(run(&dest).status.success());
    assert_eq!(fs::read(&dest).unwrap(), b"* Chosen\r\n# exact  \r\n");
    assert!(!run(&dest).status.success());
    assert_eq!(
        fs::read(&left).unwrap(),
        b"* Left\r\n:OTHER:\r\n  keep  \r\n"
    );
    assert_eq!(fs::read(&right).unwrap(), b"* Right\n# unknown\n");
    assert_eq!(fs::read(&dest).unwrap(), b"* Chosen\r\n# exact  \r\n");
    fs::write(&right, b"external edit").unwrap();
    let stale_dest = f.0.join("stale.org");
    let stale = run(&stale_dest);
    assert_eq!(stale.status.code(), Some(5));
    assert!(!stale_dest.exists());
    assert_eq!(fs::read(&right).unwrap(), b"external edit");
    assert_eq!(fs::read_dir(&f.0).unwrap().count(), 4);
}

#[test]
fn resolution_can_preserve_a_backlog_copy_with_same_source_on_both_sides() {
    let f = Fixture::new();
    let backlog = f.0.join("TODO.org");
    let merged = f.0.join("manual");
    let dest = f.0.join("resolved");
    let original = include_bytes!("../../../TODO.org");
    fs::write(&backlog, original).unwrap();
    fs::write(&merged, original).unwrap();
    let display = Command::new(env!("CARGO_BIN_EXE_exp"))
        .arg("conflict-sources")
        .arg(&backlog)
        .arg(&backlog)
        .output()
        .unwrap();
    assert!(display.status.success());
    let text = String::from_utf8(display.stdout).unwrap();
    let revision = text
        .lines()
        .find_map(|line| line.strip_prefix("revision: "))
        .unwrap();
    let result = Command::new(env!("CARGO_BIN_EXE_exp"))
        .arg("conflict-resolve")
        .arg(&backlog)
        .arg(revision)
        .arg(&backlog)
        .arg(revision)
        .arg(&merged)
        .arg(&dest)
        .output()
        .unwrap();
    assert!(result.status.success());
    assert_eq!(fs::read(&backlog).unwrap(), original);
    assert_eq!(fs::read(&dest).unwrap(), original);
}
