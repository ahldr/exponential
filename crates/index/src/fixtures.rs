use std::fs;
use std::io;
use std::path::Path;

pub const TASK_COUNT: usize = 10_000;
pub const THOUSAND_FILE_TASKS_PER_FILE: usize = 10;
pub const MIXED_FILE_COUNT: usize = 24;
pub const MIXED_TASKS_PER_FILE: usize = 10;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FixtureKind {
    TasksOneFile,
    TasksThousandFiles,
    Mixed,
}

impl FixtureKind {
    pub fn name(self) -> &'static str {
        match self {
            Self::TasksOneFile => "tasks-10k",
            Self::TasksThousandFiles => "tasks-1k-files",
            Self::Mixed => "mixed",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FixtureFile {
    pub path: String,
    pub source: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Fixture {
    pub files: Vec<FixtureFile>,
}

impl Fixture {
    pub fn generate(kind: FixtureKind) -> Self {
        let files = match kind {
            FixtureKind::TasksOneFile => task_files(TASK_COUNT, TASK_COUNT),
            FixtureKind::TasksThousandFiles => task_files(THOUSAND_FILE_TASKS_PER_FILE, TASK_COUNT),
            FixtureKind::Mixed => mixed_files(),
        };
        Self { files }
    }

    pub fn total_bytes(&self) -> usize {
        self.files.iter().map(|file| file.source.len()).sum()
    }

    pub fn write_to(&self, root: &Path) -> io::Result<()> {
        for file in &self.files {
            let path = root.join(&file.path);
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent)?;
            }
            fs::write(path, file.source.as_bytes())?;
        }
        Ok(())
    }
}

fn task_files(per_file: usize, task_count: usize) -> Vec<FixtureFile> {
    (0..task_count / per_file)
        .map(|file| {
            let mut source = String::new();
            for id in file * per_file..(file + 1) * per_file {
                let day = if id.is_multiple_of(2) { "19" } else { "26" };
                source.push_str(&format!(
                    "* TODO Task {id} :work:\nSCHEDULED: <2026-12-{day}> DEADLINE: <2026-12-{day}>\n:PROPERTIES:\n:ID: task-{id}\n:END:\nNotes for task {id}.\n"
                ));
            }
            FixtureFile {
                path: format!("file-{file}.org"),
                source,
            }
        })
        .collect()
}

struct LineWriter {
    source: String,
    file: usize,
    line: usize,
}

impl LineWriter {
    fn new(file: usize) -> Self {
        Self {
            source: String::new(),
            file,
            line: 0,
        }
    }

    fn push(&mut self, line: &str) {
        let ending = match self.file % 5 {
            0 => "\r\n",
            1 if self.line.is_multiple_of(2) => "\r\n",
            _ => "\n",
        };
        self.source.push_str(line);
        self.source.push_str(ending);
        self.line += 1;
    }
}

fn mixed_files() -> Vec<FixtureFile> {
    (0..MIXED_FILE_COUNT).map(mixed_file).collect()
}

fn mixed_file(file: usize) -> FixtureFile {
    let mut writer = LineWriter::new(file);
    writer.push(&format!(
        "#+TITLE: Mixed fixture {file} — 试验 / تجربة / 🚀"
    ));
    match file % 4 {
        0 => writer.push("#+TODO: OPEN REVIEW REWORK | SHIPPED REJECTED"),
        1 => writer.push("#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED"),
        2 => writer.push(
            "#+TODO: INBOX TODO(t) NEXT(n) ACTIVE(a) WAITING(w) SOMEDAY(s) | DONE(d) CANCELLED(c)",
        ),
        _ => {}
    }
    if file.is_multiple_of(2) {
        writer.push("#+FILETAGS: :mixed:unicode:");
    }

    let project_id = format!("mixed-project-{file}");
    if file.is_multiple_of(6) {
        writer.push(&format!("* Project 项目 {file}"));
        writer.push(":PROPERTIES:");
        writer.push(&format!(":ID: {project_id}"));
        writer.push(":EXP_TYPE: project");
        writer.push(&format!(":EXP_KEY: MIXP-{file}"));
        writer.push(":END:");
    }
    if file % 6 == 2 {
        writer.push(&format!("* Note 備忘 {file} :notes:"));
        writer.push(":PROPERTIES:");
        writer.push(&format!(":ID: mixed-note-{file}"));
        writer.push(":EXP_TYPE: note");
        writer.push(":END:");
        writer.push("Background notes with café, 日本語 and checklist-free text.");
    }

    let states = workflow_states(file % 4);
    for task in 0..MIXED_TASKS_PER_FILE {
        let state = states[(file + task) % states.len()];
        let level = if file.is_multiple_of(6) { 2 } else { 1 };
        let priority = match (file + task) % 4 {
            0 => " [#A]",
            1 => " [#B]",
            2 => " [#C]",
            _ => "",
        };
        let tags = if (file + task).is_multiple_of(5) {
            " :work:ops:"
        } else if (file + task) % 7 == 3 {
            " :work:ARCHIVE:"
        } else {
            " :work:unicode:"
        };
        let title = if task == 3 && file.is_multiple_of(7) {
            format!("long title padding {}", "x".repeat(112))
        } else if task == 5 && file % 7 == 1 {
            format!("unbroken-{}", "a".repeat(80))
        } else {
            mixed_title(file, task)
        };
        writer.push(&format!(
            "{stars} {state}{priority} {title}{tags}",
            stars = "*".repeat(level)
        ));
        if (file + task).is_multiple_of(3) {
            writer.push("SCHEDULED: <2026-12-19 Sat> DEADLINE: <2026-12-26 Sat>");
        }
        writer.push(":PROPERTIES:");
        writer.push(&format!(":ID: mixed-task-{file}-{task}"));
        writer.push(&format!(":EXP_KEY: MIX-{file}-{task}"));
        writer.push(":EFFORT: 0:45");
        writer.push(&format!(":EXP_RANK: a{file:02}{task:02}"));
        if (file + task) % 4 == 2 {
            writer.push(":EXP_ENERGY: high");
        }
        writer.push(":END:");
        if file.is_multiple_of(6) {
            writer.push(&format!("Part of: [[id:{project_id}]]"));
        }
        if task > 0 && (file + task).is_multiple_of(4) {
            writer.push(&format!(
                "Depends on: [[id:mixed-task-{file}-{}][Previous task]]",
                task - 1
            ));
        }
        if (file + task) % 6 == 5 {
            writer.push("Related to: [[id:mixed-note-0][Background notes]]");
        }
        if (file + task) % 3 != 1 {
            writer.push("Description with Unicode: café, 设计, 한국어, العربية, 🚀.");
        }
        if task.is_multiple_of(4) {
            writer.push("- [ ] First checklist item");
            writer.push("- [X] Completed checklist item");
        }
        if (file + task) % 5 == 2 {
            writer.push(":LOGBOOK:");
            writer.push("CLOCK: [2026-12-18 Fri 09:00]--[2026-12-18 Fri 10:30] =>  1:30");
            writer.push(":END:");
        }
        if (file + task) % 8 == 3 {
            writer.push("#+BEGIN_SRC text");
            writer.push("This source block is inert vault content.");
            writer.push("#+END_SRC");
        }
        if (file + task) % 9 == 4 {
            writer.push(&format!(
                "Long context paragraph {}",
                "lorem ipsum dolor sit amet ".repeat(24)
            ));
        }
    }
    FixtureFile {
        path: mixed_path(file),
        source: writer.source,
    }
}

fn mixed_path(file: usize) -> String {
    if file.is_multiple_of(6) {
        format!("projects/project-{file:02}.org")
    } else if file % 6 == 2 {
        format!("notes/note-{file:02}.org")
    } else {
        format!("mixed-{file:02}.org")
    }
}

fn workflow_states(workflow: usize) -> &'static [&'static str] {
    match workflow {
        0 => &["OPEN", "REVIEW", "REWORK", "SHIPPED", "REJECTED"],
        1 => &[
            "INBOX",
            "TODO",
            "NEXT",
            "ACTIVE",
            "WAITING",
            "SOMEDAY",
            "DONE",
            "CANCELLED",
        ],
        2 => &[
            "INBOX",
            "TODO",
            "NEXT",
            "ACTIVE",
            "WAITING",
            "SOMEDAY",
            "DONE",
            "CANCELLED",
        ],
        _ => &["TODO", "DONE"],
    }
}

fn mixed_title(file: usize, task: usize) -> String {
    let title = match (file + task) % 8 {
        0 => "Résumé review",
        1 => "设计评审",
        2 => "日本語のタスク",
        3 => "한국어 작업",
        4 => "Cafe\u{301} backlog",
        5 => "مراجعة خطة",
        6 => "Deploy 🚀 checklist",
        _ => "Plain task",
    };
    format!("{title} {file}-{task}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn task_fixtures_are_deterministic_and_keep_the_index_benchmark_layout() {
        let one = Fixture::generate(FixtureKind::TasksOneFile);
        let again = Fixture::generate(FixtureKind::TasksOneFile);
        assert_eq!(one, again);
        assert_eq!(one.files.len(), 1);
        assert_eq!(one.total_bytes(), 1_256_670);

        let many = Fixture::generate(FixtureKind::TasksThousandFiles);
        assert_eq!(many.files.len(), 1_000);
        assert_eq!(many.total_bytes(), one.total_bytes());
        assert_eq!(
            many.files[0].source,
            one.files[0].source[..many.files[0].source.len()]
        );
        let tasks: usize = many
            .files
            .iter()
            .map(|file| file.source.matches("* TODO Task ").count())
            .sum();
        assert_eq!(tasks, TASK_COUNT);
    }

    #[test]
    fn mixed_fixture_covers_unicode_line_endings_and_workflows() {
        let fixture = Fixture::generate(FixtureKind::Mixed);
        assert_eq!(fixture, Fixture::generate(FixtureKind::Mixed));
        assert_eq!(fixture.files.len(), MIXED_FILE_COUNT);
        let crlf_only = fixture
            .files
            .iter()
            .find(|file| file.path == "mixed-05.org")
            .unwrap();
        assert!(crlf_only.source.contains("\r\n"));
        assert!(!crlf_only.source.replace("\r\n", "").contains('\n'));
        let mixed_endings = fixture
            .files
            .iter()
            .find(|file| file.path == "projects/project-06.org")
            .unwrap();
        assert!(mixed_endings.source.contains("\r\n"));
        assert!(mixed_endings.source.replace("\r\n", "").contains('\n'));
        let mixed_lines = fixture
            .files
            .iter()
            .find(|file| file.path == "mixed-01.org")
            .unwrap();
        assert!(mixed_lines.source.contains("\r\n"));
        assert!(mixed_lines.source.replace("\r\n", "").contains('\n'));
        let all = fixture
            .files
            .iter()
            .map(|file| file.source.as_str())
            .collect::<Vec<_>>()
            .join("");
        for expected in [
            "设计评审",
            "日本語のタスク",
            "한국어",
            "Cafe\u{301}",
            "🚀",
            "مراجعة",
        ] {
            assert!(all.contains(expected), "missing {expected}");
        }
        for expected in [
            "#+TODO: OPEN REVIEW",
            "#+FILETAGS:",
            "Depends on:",
            ":LOGBOOK:",
            "#+BEGIN_SRC",
        ] {
            assert!(all.contains(expected), "missing {expected}");
        }
    }

    #[test]
    fn mixed_fixture_indexes_without_errors() {
        let fixture = Fixture::generate(FixtureKind::Mixed);
        let index = crate::Index::from_files(
            fixture
                .files
                .iter()
                .map(|file| (file.path.as_str(), file.source.as_str())),
        )
        .unwrap();
        let nodes = index.all_nodes().unwrap();
        let tasks = nodes
            .iter()
            .filter(|node| node.kind == "task" && node.keyword.is_some())
            .count();
        assert_eq!(tasks, MIXED_FILE_COUNT * MIXED_TASKS_PER_FILE);
        assert_eq!(
            nodes.iter().filter(|node| node.kind == "project").count(),
            4
        );
        assert_eq!(nodes.iter().filter(|node| node.kind == "note").count(), 4);
    }
}
