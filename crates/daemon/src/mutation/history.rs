use exponential_org::FileRevision;

use crate::protocol::{HISTORY_MAX_BYTES as MAX_BYTES, HISTORY_MAX_ENTRIES as MAX_ENTRIES};

#[derive(Clone)]
pub(crate) struct HistoryFile {
    pub(crate) path: String,
    pub(crate) before_bytes: Vec<u8>,
    pub(crate) after_bytes: Vec<u8>,
    pub(crate) before_revision: FileRevision,
    pub(crate) after_revision: FileRevision,
}

#[derive(Clone)]
pub(crate) struct MoveHistory {
    pub(crate) source: String,
    pub(crate) destination: String,
}

pub(crate) struct HistoryEntry {
    pub(crate) files: Vec<HistoryFile>,
    pub(crate) move_operation: Option<MoveHistory>,
}

#[derive(Default)]
pub(crate) struct History {
    entries: Vec<HistoryEntry>,
    redo: Vec<HistoryEntry>,
    bytes: usize,
    next_token: u64,
}

impl History {
    pub(crate) fn push(&mut self, files: Vec<HistoryFile>) -> Option<String> {
        self.push_with_move(files, None)
    }

    pub(crate) fn push_with_move(
        &mut self,
        files: Vec<HistoryFile>,
        move_operation: Option<MoveHistory>,
    ) -> Option<String> {
        self.clear_redo();
        if files.is_empty() {
            return None;
        }
        let size = entry_bytes(&files);
        if size > MAX_BYTES {
            return None;
        }
        self.next_token += 1;
        let token = format!("undo-{}", self.next_token);
        self.entries.push(HistoryEntry {
            files,
            move_operation,
        });
        self.bytes += size;
        while self.entries.len() + self.redo.len() > MAX_ENTRIES || self.bytes > MAX_BYTES {
            if self.entries.is_empty() {
                break;
            }
            let evicted = self.entries.remove(0);
            self.bytes -= entry_file_bytes(&evicted.files);
        }
        Some(token)
    }

    pub(crate) fn clear_redo(&mut self) {
        for entry in self.redo.drain(..) {
            self.bytes -= entry_file_bytes(&entry.files);
        }
    }

    pub(crate) fn last_undo(&self) -> Option<&HistoryEntry> {
        self.entries.last()
    }

    pub(crate) fn last_redo(&self) -> Option<&HistoryEntry> {
        self.redo.last()
    }

    pub(crate) fn finish_undo(&mut self) {
        if let Some(entry) = self.entries.pop() {
            self.redo.push(entry);
        }
    }

    pub(crate) fn finish_redo(&mut self) {
        if let Some(entry) = self.redo.pop() {
            self.entries.push(entry);
        }
    }
}

fn entry_bytes(files: &[HistoryFile]) -> usize {
    files.iter().fold(0usize, |total, file| {
        total
            .saturating_add(file.before_bytes.len())
            .saturating_add(file.after_bytes.len())
    })
}

fn entry_file_bytes(files: &[HistoryFile]) -> usize {
    entry_bytes(files)
}
