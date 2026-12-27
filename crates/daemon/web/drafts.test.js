"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const Drafts = require("./drafts.js");

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
  };
}

test("drafts store capture and edit records per vault with base revisions and expiry", () => {
  const storage = memoryStorage();
  const t0 = Date.UTC(2026, 11, 27, 12, 0, 0);
  const store = Drafts.createDraftStore({
    storage,
    vault: "Vault A",
    now: () => t0,
  });
  assert.equal(store.key, "exponential.web.drafts.Vault_A");
  const savedEdit = store.save({
    kind: "edit",
    target: "task-1",
    field: "title",
    content: "Draft title",
    base_revisions: { "TODO.org": "file-rev-1" },
  });
  assert.equal(savedEdit.ok, true);
  assert.equal(savedEdit.draft.id, "edit:task-1:title");
  assert.equal(savedEdit.draft.content, "Draft title");
  assert.deepEqual(savedEdit.draft.base_revisions, { "TODO.org": "file-rev-1" });
  assert.equal(savedEdit.draft.created_at, t0);
  assert.equal(savedEdit.draft.updated_at, t0);
  assert.equal(savedEdit.draft.expires_at, t0 + Drafts.DEFAULT_RETENTION_MS);
  assert.equal(Drafts.DEFAULT_RETENTION_DAYS, 7);
  assert.equal(Drafts.DEBOUNCE_MS, 300);

  const savedCapture = store.save({
    kind: "capture",
    content: "Buy milk",
    fields: { description: "two liters" },
    base_revisions: { "inbox.org": "rev-9" },
  });
  assert.equal(savedCapture.ok, true);
  assert.equal(savedCapture.draft.target, "new");
  assert.equal(savedCapture.draft.id, "capture:new:capture");
  assert.deepEqual(savedCapture.draft.fields, { description: "two liters" });

  const raw = storage.getItem("exponential.web.drafts.Vault_A");
  assert.equal(raw.includes("token"), false);
  assert.equal(raw.includes("nodes"), false);
  assert.equal(raw.includes("snapshot"), false);
  const parsed = JSON.parse(raw);
  assert.equal(parsed.schema, "exponential.web.drafts");
  assert.equal(parsed.schemaVersion, 1);
  assert.equal(parsed.drafts.length, 2);

  const other = Drafts.createDraftStore({
    storage,
    vault: "Vault B",
    now: () => t0,
  });
  assert.equal(other.load().drafts.length, 0);
  assert.equal(storage.data.has(other.key), false);

  const loaded = store.load();
  assert.equal(loaded.ok, true);
  assert.equal(loaded.drafts.length, 2);
  assert.equal(loaded.drafts.some((draft) => draft.content === "Buy milk"), true);
});

test("drafts hide and remove empty content and prune entries after seven days", () => {
  const storage = memoryStorage();
  let now = 1_000_000;
  const store = Drafts.createDraftStore({ storage, vault: "Vault A", now: () => now });
  store.save({
    kind: "edit",
    target: "task-1",
    content: "Draft",
    base_revisions: { "TODO.org": "rev-1" },
  });
  const empty = store.save({ kind: "edit", target: "task-1", content: "" });
  assert.equal(empty.ok, true);
  assert.equal(empty.removed, true);
  assert.equal(store.load().drafts.length, 0);
  assert.equal(storage.getItem(store.key), null);

  store.save({
    kind: "capture",
    content: "Local text",
    base_revisions: { "inbox.org": "rev-1" },
  });
  assert.equal(store.load().drafts.length, 1);

  now += Drafts.DEFAULT_RETENTION_MS - 1;
  assert.equal(store.load().drafts.length, 1);
  now += 1;
  const expired = store.load();
  assert.equal(expired.ok, true);
  assert.equal(expired.drafts.length, 0);
  assert.equal(expired.pruned, 1);
  assert.equal(storage.getItem(store.key), null);

  const thirtyDays = Drafts.createDraftStore({
    storage,
    vault: "Vault A",
    now: () => now,
    retentionDays: 30,
  });
  thirtyDays.save({
    kind: "edit",
    target: "task-2",
    content: "Longer",
    base_revisions: { "TODO.org": "rev-1" },
  });
  now += Drafts.DEFAULT_RETENTION_MS;
  assert.equal(thirtyDays.load().drafts.length, 1);
});

test("drafts require non-empty base revisions when saving", () => {
  const storage = memoryStorage();
  const store = Drafts.createDraftStore({ storage, vault: "Vault A", now: () => 1 });
  for (const input of [
    { kind: "edit", target: "task-1", content: "Draft" },
    { kind: "edit", target: "task-1", content: "Draft", base_revisions: {} },
    { kind: "capture", content: "Capture" },
    { kind: "capture", content: "Capture", base_revisions: { "inbox.org": "" } },
  ]) {
    const result = store.save(input);
    assert.equal(result.ok, false);
    assert.equal(result.draft, null);
    assert.match(result.error, /base revisions are required/i);
  }
  assert.equal(storage.getItem(store.key), null);
  assert.equal(store.load().drafts.length, 0);
});

test("drafts reject invalid records, surface unavailable storage and keep corrupt reads inert", () => {
  const storeNoStorage = Drafts.createDraftStore({ vault: "Vault A", now: () => 1 });
  assert.equal(storeNoStorage.load().ok, false);
  assert.equal(storeNoStorage.save({ kind: "edit", target: "task-1", content: "x" }).ok, false);

  const storage = memoryStorage({ "exponential.web.drafts.Vault_A": "{broken" });
  const store = Drafts.createDraftStore({ storage, vault: "Vault A", now: () => 1 });
  const corrupt = store.load();
  assert.equal(corrupt.ok, false);
  assert.equal(corrupt.corrupt, true);
  assert.equal(storage.getItem("exponential.web.drafts.Vault_A"), "{broken");
  assert.equal(store.save({ kind: "bogus", target: "x", content: "Draft" }).ok, false);
  assert.equal(store.save({ kind: "edit", target: "x", content: "" }).ok, true);
});

test("base revision matching distinguishes current and older drafts", () => {
  const storage = memoryStorage();
  const store = Drafts.createDraftStore({ storage, vault: "Vault A", now: () => 1 });
  const { draft } = store.save({
    kind: "edit",
    target: "task-1",
    content: "Draft",
    base_revisions: { "TODO.org": "rev-1" },
  });
  assert.equal(Drafts.baseRevisionsMatch(draft, { "TODO.org": "rev-1" }), true);
  assert.equal(Drafts.baseRevisionsMatch(draft, { "TODO.org": "rev-2" }), false);
  assert.equal(Drafts.isStaleDraft(draft, { "TODO.org": "rev-2" }), true);
  assert.equal(Drafts.isStaleDraft(draft, null), true);
  const capture = { base_revisions: {} };
  assert.equal(Drafts.baseRevisionsMatch(capture, null), false);
  assert.equal(Drafts.baseRevisionsMatch(capture, { "TODO.org": "rev-1" }), false);
  assert.equal(Drafts.isStaleDraft(capture, { "TODO.org": "rev-1" }), true);
  assert.equal(Drafts.isEmptyDraft({ content: "" }), true);
  assert.equal(Drafts.isEmptyDraft({ content: "x" }), false);
});
