"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const History = require("./history.js");

function revision(size, tag) {
  return `${String(tag || "a").repeat(64).slice(0, 64)} (${size} bytes)`;
}

function file(path, beforeSize, afterSize, options = {}) {
  return {
    path,
    before_revision: options.before_revision || revision(beforeSize, options.beforeTag || "a"),
    after_revision: options.after_revision || revision(afterSize, options.afterTag || "b"),
  };
}

test("history records labels, revisions and byte sizes, clears redo and enforces entry and byte caps", () => {
  const store = History.createHistory({ maxEntries: 3, maxBytes: 1000 });
  const first = store.record({
    command: "node.edit_title",
    label: "Edit title",
    targetId: "task-1",
    undo_token: "undo-1",
    files: [file("TODO.org", 100, 110)],
  });
  assert.equal(first.recorded, true);
  assert.equal(first.entry.label, "Edit title");
  assert.equal(first.entry.files[0].before_size, 100);
  assert.equal(first.entry.files[0].after_size, 110);
  assert.equal(first.entry.undo_token, "undo-1");
  assert.equal(store.bytes(), 210);

  store.record({
    command: "node.set_priority",
    label: "Set priority",
    files: [file("TODO.org", 110, 120)],
  });
  store.record({
    command: "node.set_tags",
    label: "Edit labels",
    files: [file("TODO.org", 120, 130)],
  });
  assert.equal(store.undoCount(), 3);
  assert.equal(store.peekUndo().label, "Edit labels");

  assert.equal(store.commitUndo(-1), null);
  assert.equal(store.undoCount(), 3);
  assert.equal(store.canRedo(), false);
  assert.equal(store.commitUndo().label, "Edit labels");
  assert.equal(store.canRedo(), true);
  assert.equal(store.peekRedo().label, "Edit labels");
  assert.equal(store.commitRedo(-1), null);
  assert.equal(store.peekRedo().label, "Edit labels");
  assert.equal(store.commitRedo().label, "Edit labels");
  assert.equal(store.canRedo(), false);

  store.commitUndo();
  assert.equal(store.peekUndo().label, "Set priority");
  const fourth = store.record({
    command: "node.set_deadline",
    label: "Set deadline",
    files: [file("TODO.org", 130, 140)],
  });
  assert.equal(fourth.recorded, true);
  assert.equal(fourth.evicted.length, 0);
  assert.equal(store.canRedo(), false, "new mutation clears redo");
  assert.equal(store.undoCount(), 3);
  const fifth = store.record({
    command: "node.set_priority",
    label: "Set priority",
    files: [file("TODO.org", 140, 150)],
  });
  assert.equal(fifth.evicted.length, 1);
  assert.equal(fifth.evicted[0].label, "Edit title");
  assert.equal(store.undoCount(), 3);

  const byteLimited = History.createHistory({ maxEntries: 10, maxBytes: 500 });
  byteLimited.record({
    command: "node.set_priority",
    label: "Set priority",
    files: [file("a.org", 100, 100)],
  });
  const evictedByBytes = byteLimited.record({
    command: "node.set_priority",
    label: "Set priority",
    files: [file("b.org", 200, 200)],
  });
  assert.equal(evictedByBytes.evicted.length, 1);
  assert.equal(evictedByBytes.evicted[0].files[0].path, "a.org");
  assert.equal(byteLimited.bytes(), 400);
  assert.equal(store.snapshot().undo[0].label, "Set priority");
});

test("history warns when a delete is evicted or too large to record", () => {
  const store = History.createHistory({ maxEntries: 2, maxBytes: 1000 });
  store.record({
    command: "node.edit_title",
    label: "Edit title",
    files: [file("TODO.org", 10, 20)],
  });
  const deleted = store.record({
    command: "node.delete",
    label: "Delete task",
    destructive: true,
    delete: true,
    files: [file("TODO.org", 20, 5)],
  });
  assert.equal(deleted.entry.delete, true);
  assert.equal(store.warning(), "");
  const evicted = store.record({
    command: "node.edit_title",
    label: "Edit title",
    files: [file("TODO.org", 5, 15)],
  });
  assert.equal(evicted.evicted.length, 1);
  assert.equal(evicted.evicted[0].delete, false);
  const evictedDelete = store.record({
    command: "node.edit_title",
    label: "Edit title",
    files: [file("TODO.org", 15, 25)],
  });
  assert.equal(evictedDelete.evicted.length, 1);
  assert.equal(evictedDelete.evicted[0].label, "Delete task");
  assert.equal(evictedDelete.evictedDeletes.length, 1);
  assert.equal(store.warning(), History.EVICTED_DELETE_WARNING);
  assert.equal(store.warningKind(), "evicted");
  assert.equal(store.evictedDeletes()[0].label, "Delete task");

  const small = History.createHistory({ maxBytes: 50 });
  const oversized = small.record({
    command: "node.delete",
    label: "Delete large task",
    delete: true,
    files: [file("TODO.org", 40, 40)],
  });
  assert.equal(oversized.recorded, false);
  assert.equal(oversized.evictedDeletes.length, 1);
  assert.equal(small.warning(), History.OVERSIZED_DELETE_WARNING);
  assert.equal(small.canUndo(), false);

  const configured = History.createHistory({ maxEntries: 3, maxBytes: 1000 });
  configured.record({
    command: "node.delete",
    label: "Delete task",
    delete: true,
    files: [file("a.org", 10, 10)],
  });
  configured.record({
    command: "node.edit_title",
    label: "Edit title",
    files: [file("a.org", 10, 10)],
  });
  const shrunk = configured.configure({ maxEntries: 1 });
  assert.equal(shrunk.evicted.length, 1);
  assert.equal(shrunk.evictedDeletes.length, 1);
  assert.equal(shrunk.warning, History.EVICTED_DELETE_WARNING);
  configured.reset();
  assert.equal(configured.warning(), "");
  assert.equal(configured.undoCount(), 0);
});

test("history response matching distinguishes multi-file undo and redo and names refused paths", () => {
  const entry = {
    id: 1,
    label: "Tag 2 tasks",
    files: [
      file("a.org", 10, 11, { beforeTag: "a", afterTag: "b" }),
      file("b.org", 20, 21, { beforeTag: "c", afterTag: "d" }),
    ],
  };
  const undoResult = {
    changed: true,
    files: [
      {
        path: "a.org",
        before_revision: entry.files[0].after_revision,
        after_revision: entry.files[0].before_revision,
      },
      {
        path: "b.org",
        before_revision: entry.files[1].after_revision,
        after_revision: entry.files[1].before_revision,
      },
    ],
  };
  assert.equal(History.matchesHistoryResponse(entry, undoResult, "undo"), true);
  assert.equal(History.matchesHistoryResponse(entry, undoResult, "redo"), false);
  assert.equal(
    History.matchesHistoryResponse(
      entry,
      { ...undoResult, files: [undoResult.files[0]] },
      "undo"
    ),
    false
  );
  const redoResult = {
    changed: true,
    files: entry.files.map((item) => ({
      path: item.path,
      before_revision: item.before_revision,
      after_revision: item.after_revision,
    })),
  };
  assert.equal(History.matchesHistoryResponse(entry, redoResult, "redo"), true);
  assert.equal(
    History.matchesHistoryResponse(
      entry,
      {
        changed: true,
        files: redoResult.files.map((item, index) =>
          index === 1 ? { ...item, after_revision: revision(99, "e") } : item
        ),
      },
      "redo"
    ),
    false
  );
  assert.deepEqual(
    History.changedPathsFromError(
      { code: -32003, message: "cannot undo; files changed externally: a.org, b.org" },
      entry.files
    ),
    ["a.org", "b.org"]
  );
  assert.deepEqual(
    History.changedPathsFromError({ code: -32003, message: "cannot redo" }, entry.files),
    ["a.org", "b.org"]
  );
  assert.deepEqual(
    History.changedPathsFromError(
      {
        code: -32003,
        message: "missing.org changed or unavailable: No such file or directory",
      },
      [{ path: "present.org" }, { path: "missing.org" }]
    ),
    ["missing.org"]
  );
  assert.deepEqual(
    History.changedPathsFromError(
      { code: -32003, message: "cannot undo; files changed externally: dir/a,b.org" },
      [{ path: "dir/a,b.org" }, { path: "other.org" }]
    ),
    ["dir/a,b.org"]
  );
  assert.deepEqual(
    History.changedPathsFromError(
      { code: -32003, message: "dir/a,b.org changed or unavailable: permission denied" },
      [{ path: "other.org" }, { path: "dir/a,b.org" }]
    ),
    ["dir/a,b.org"]
  );
  assert.deepEqual(
    History.changedPathsFromError(
      { code: -32003, message: "ba.org changed or unavailable: permission denied" },
      [{ path: "a.org" }, { path: "ba.org" }]
    ),
    ["ba.org"]
  );
  assert.deepEqual(
    History.changedPathsFromError(
      {
        code: -32003,
        message: "cannot undo; files changed externally: a.org, b.org",
        data: { paths: ["b.org", "a.org"] },
      },
      [{ path: "a.org" }, { path: "b.org" }]
    ),
    ["b.org", "a.org"]
  );
});
