"use strict";

const assert = require("node:assert/strict");
const { test } = require("./test-helpers/test.js");
const {
  allElements,
  allText,
  byClass,
  click,
  configureWindow,
  createClock,
  createDocument,
  fire,
  memoryStorage,
  settle,
} = require("./test-helpers/dom.js");

const { createApp } = require("./test-helpers/client.js");

const {
  clone,
  createMockServer,
  makeSnapshot: makeBaseSnapshot,
  rpcError,
  rpcResponse,
} = require("./test-helpers/rpc.js");

const DRAFT_KEY = "exponential.web.drafts.vault-1";
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function makeSnapshot(options = {}) {
  return makeBaseSnapshot({ today: "2026-12-27", ...options });
}

function createServer(snapshot, options = {}) {
  return createMockServer(snapshot, options);
}

function createChannelBus() {
  const channels = new Set();
  class Channel {
    constructor() {
      this.listeners = [];
      channels.add(this);
    }
    addEventListener(type, listener) {
      if (type === "message") this.listeners.push(listener);
    }
    postMessage(data) {
      for (const channel of Array.from(channels)) {
        if (channel === this) continue;
        for (const listener of channel.listeners.slice()) listener({ data });
      }
    }
    close() {
      channels.delete(this);
    }
  }
  return { Channel, channels };
}

function setup(server, options = {}) {
  const doc = createDocument();
  const clock = options.clock || createClock();
  const storage = options.storage || memoryStorage();
  const clipboard = options.clipboard || {
    writes: [],
    async writeText(value) {
      this.writes.push(String(value));
    },
  };
  const win = configureWindow(doc, {
    storage,
    storageAccessThrows: options.storageAccessThrows,
    BroadcastChannel: options.bus?.Channel,
    retryPrefix: options.retryPrefix || "retry",
    clipboard,
  });
  const app = createApp({
    document: doc,
    window: win,
    fetch: (url, init) => {
      const request = JSON.parse(init.body);
      return server.handle(request);
    },
    schedule: () => ({ callback: () => {} }),
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: options.now || (() => new Date(2026, 11, 27, 12, 0, 0)),
  });
  return { doc, app, clock, storage, win, clipboard, server };
}

async function connect(harness) {
  harness.doc.getElementById("token").value = "secret-token";
  await click(harness.doc.getElementById("connect"));
  await settle();
}

async function selectTask(harness) {
  const tab = Array.from(harness.doc
    .getElementById("tabs")
    .children).find((button) => button.textContent === "Outline");
  assert.ok(tab, "missing Outline tab");
  await click(tab);
  const node = byClass(harness.doc.getElementById("view"), "node")[0];
  assert.ok(node, "missing task row");
  await click(node);
  assert.equal(harness.doc.getElementById("edit-panel").hidden, false);
}

async function openEditor(harness) {
  await harness.app.executeCommand(
    "node.edit_title",
    { kind: "nodes", ids: ["task-1"], count: 1 },
    { source: "key", args: {} }
  );
  assert.equal(harness.app.engine.topLayer().kind, "editor");
}

function typeTitle(harness, value) {
  const input = harness.doc.getElementById("edit-title");
  input.value = value;
  fire(input, "input");
}

function storedEnvelope(storage, key = DRAFT_KEY) {
  const raw = storage.getItem(key);
  return raw === null ? null : JSON.parse(raw);
}

function seedDrafts(storage, drafts, key = DRAFT_KEY) {
  storage.setItem(
    key,
    JSON.stringify({
      schema: "exponential.web.drafts",
      schemaVersion: 1,
      drafts,
    })
  );
}

function countCalls(server, method) {
  return server.state.calls.filter((call) => call.method === method).length;
}

function draftButton(doc, action) {
  return allElements(
    doc.getElementById("drafts-list"),
    (element) =>
      typeof element.getAttribute === "function" &&
      element.getAttribute("data-draft-action") === action
  )[0];
}

test("edit drafts debounce 300 ms, store only non-empty text locally and never write vault bytes", async () => {
  const server = createServer(makeSnapshot());
  const harness = setup(server);
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);

  typeTitle(harness, "Draft title");
  assert.equal(harness.clock.pending(), 1);
  assert.equal(harness.storage.getItem(DRAFT_KEY), null);
  assert.equal(harness.doc.getElementById("drafts-section").hidden, true);

  harness.clock.advance(299);
  assert.equal(harness.storage.getItem(DRAFT_KEY), null);
  assert.equal(harness.doc.getElementById("drafts-section").hidden, true);
  harness.clock.advance(1);

  const envelope = storedEnvelope(harness.storage);
  assert.ok(envelope);
  assert.equal(envelope.schema, "exponential.web.drafts");
  assert.equal(envelope.schemaVersion, 1);
  assert.equal(envelope.drafts.length, 1);
  const draft = envelope.drafts[0];
  assert.equal(draft.kind, "edit");
  assert.equal(draft.target, "task-1");
  assert.equal(draft.field, "title");
  assert.equal(draft.content, "Draft title");
  assert.deepEqual(draft.base_revisions, { "TODO.org": "file-rev-1" });
  assert.equal(draft.expires_at - draft.updated_at, SEVEN_DAYS_MS);
  assert.equal(new Set(harness.storage.data.keys()).size, 1);
  const raw = harness.storage.getItem(DRAFT_KEY);
  for (const forbidden of [
    "secret-token",
    "snapshot_revision",
    "\"nodes\"",
    "\"views\"",
    "Alpha",
  ]) {
    assert.equal(raw.includes(forbidden), false, `draft storage leaked ${forbidden}`);
  }
  assert.equal(countCalls(server, "command.preview"), 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);
  assert.equal(server.state.writes, 0);

  assert.equal(harness.doc.getElementById("drafts-section").hidden, false);
  const text = allText(harness.doc.getElementById("drafts-list"));
  assert.match(text, /Draft title/);
  assert.match(text, /Draft saved locally/);
  assert.ok(draftButton(harness.doc, "recover"));
  assert.equal(draftButton(harness.doc, "compare"), undefined);

  typeTitle(harness, "");
  assert.equal(harness.clock.pending(), 0);
  assert.equal(harness.storage.getItem(DRAFT_KEY), null);
  assert.equal(harness.doc.getElementById("drafts-section").hidden, true);
  assert.equal(harness.app.state.localDrafts.has("task-1"), false);
  assert.equal(server.state.writes, 0);
});

test("saved drafts recover across reload and restart, then expire after seven days", async () => {
  let currentTime = new Date(2026, 11, 27, 12, 0, 0).getTime();
  let server = createServer(makeSnapshot());
  const storage = memoryStorage();
  const first = setup(server, { storage, now: () => new Date(currentTime) });
  await connect(first);
  await selectTask(first);
  await openEditor(first);
  typeTitle(first, "Recover me");
  first.clock.advance(300);
  assert.equal(storedEnvelope(storage).drafts[0].content, "Recover me");
  assert.equal(server.state.writes, 0);

  server = createServer(makeSnapshot());
  const restarted = setup(server, { storage, now: () => new Date(currentTime) });
  await connect(restarted);
  assert.equal(restarted.doc.getElementById("drafts-section").hidden, false);
  assert.match(allText(restarted.doc.getElementById("drafts-list")), /Recover me/);
  assert.equal(restarted.app.state.localDrafts.get("task-1"), "Recover me");
  await selectTask(restarted);
  await openEditor(restarted);
  assert.equal(restarted.doc.getElementById("edit-title").value, "Recover me");
  assert.match(restarted.doc.getElementById("edit-status").textContent, /Recovered local draft/);
  assert.equal(countCalls(server, "node.edit_title"), 0);
  assert.equal(server.state.writes, 0);

  currentTime += SEVEN_DAYS_MS;
  server = createServer(makeSnapshot());
  const expired = setup(server, { storage, now: () => new Date(currentTime) });
  await connect(expired);
  assert.equal(expired.app.state.drafts.length, 0);
  assert.equal(expired.doc.getElementById("drafts-section").hidden, true);
  assert.equal(storage.getItem(DRAFT_KEY), null);
  await selectTask(expired);
  await openEditor(expired);
  assert.equal(expired.doc.getElementById("edit-title").value, "Alpha");
  assert.equal(server.state.writes, 0);
});

test("external edit marks a draft stale with compare, copy and never auto-applies before explicit reload and reapply", async () => {
  const server = createServer(makeSnapshot());
  const harness = setup(server);
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);
  typeTitle(harness, "Draft");
  harness.clock.advance(300);

  server.state.snapshot = makeSnapshot({
    title: "External",
    revision: "file-rev-2",
    snapshotRevision: "snap-2",
  });
  await harness.app.checkConnection();
  await settle();
  assert.equal(harness.app.state.stale, true);
  assert.equal(harness.doc.getElementById("edit-title").value, "Draft");
  assert.equal(harness.app.state.localDrafts.get("task-1"), "Draft");
  assert.equal(storedEnvelope(harness.storage).drafts[0].base_revisions["TODO.org"], "file-rev-1");
  assert.equal(harness.doc.getElementById("drafts-section").hidden, false);
  const staleItem = allElements(
    harness.doc.getElementById("drafts-list"),
    (element) => element.getAttribute && element.getAttribute("data-draft-stale") === "true"
  )[0];
  assert.ok(staleItem, "stale draft marker");
  assert.equal(draftButton(harness.doc, "recover"), undefined);
  assert.ok(draftButton(harness.doc, "compare"));
  assert.ok(draftButton(harness.doc, "copy"));
  assert.ok(draftButton(harness.doc, "discard"));
  assert.equal(countCalls(server, "node.edit_title"), 0);
  assert.equal(server.state.writes, 0);

  const callsBeforeCompare = server.state.calls.length;
  await click(draftButton(harness.doc, "compare"));
  assert.equal(harness.doc.getElementById("draft-compare").hidden, false);
  const compareText = allText(harness.doc.getElementById("draft-compare"));
  assert.match(compareText, /Draft/);
  assert.match(compareText, /Alpha/);
  assert.match(compareText, /TODO\.org: draft file-rev-1/);
  assert.match(compareText, /not be applied automatically/);
  assert.equal(server.state.calls.length, callsBeforeCompare);
  assert.equal(server.state.writes, 0);

  await click(draftButton(harness.doc, "copy"));
  await settle();
  assert.deepEqual(harness.clipboard.writes, ["Draft"]);
  assert.equal(harness.doc.getElementById("announcer").textContent, "Draft text copied.");

  await click(harness.doc.getElementById("reload"));
  await settle();
  assert.equal(harness.app.state.stale, false);
  assert.ok(allText(harness.doc.getElementById("view")).includes("External"));
  assert.equal(harness.doc.getElementById("edit-title").value, "Draft");
  assert.equal(harness.app.state.localDrafts.get("task-1"), "Draft");
  assert.equal(storedEnvelope(harness.storage).drafts[0].base_revisions["TODO.org"], "file-rev-1");
  assert.equal(countCalls(server, "node.edit_title"), 0);
  assert.equal(server.state.writes, 0);

  assert.equal(harness.doc.getElementById("draft-compare").hidden, false);
  const refreshedCompare = allText(harness.doc.getElementById("draft-compare"));
  assert.match(refreshedCompare, /Current authoritative title/);
  assert.match(refreshedCompare, /External/);
  assert.match(refreshedCompare, /draft file-rev-1 · current file-rev-2/);

  await click(harness.doc.getElementById("save-title"));
  await settle();
  const previewCalls = server.state.calls.filter((call) => call.method === "command.preview");
  const applyCalls = server.state.calls.filter((call) => call.method === "node.edit_title");
  assert.equal(previewCalls.length, 1);
  assert.equal(applyCalls.length, 1);
  assert.equal(applyCalls[0].params.expected_revision, "file-rev-2");
  assert.equal(applyCalls[0].params.title, "Draft");
  assert.equal(server.state.snapshot.nodes[0].title, "Draft");
  assert.equal(server.state.writes, 1);
  assert.ok(allText(harness.doc.getElementById("view")).includes("Draft"));
  assert.equal(harness.app.state.localDrafts.has("task-1"), false);
  assert.equal(harness.storage.getItem(DRAFT_KEY), null);
  assert.equal(harness.doc.getElementById("drafts-section").hidden, true);
});

test("stale preview keeps stored draft and editor content across explicit reload and resubmit", async () => {
  const server = createServer(makeSnapshot());
  const harness = setup(server);
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);
  typeTitle(harness, "Draft");
  harness.clock.advance(300);

  server.state.snapshot = makeSnapshot({
    title: "External",
    revision: "file-rev-2",
    snapshotRevision: "snap-2",
  });
  await click(harness.doc.getElementById("save-title"));
  await settle();
  assert.equal(countCalls(server, "command.preview"), 1);
  assert.equal(countCalls(server, "node.edit_title"), 0);
  assert.equal(harness.app.state.commandFeedback.phase, "stale");
  assert.equal(harness.doc.getElementById("edit-title").value, "Draft");
  assert.equal(harness.app.state.localDrafts.get("task-1"), "Draft");
  assert.equal(storedEnvelope(harness.storage).drafts[0].content, "Draft");
  assert.equal(storedEnvelope(harness.storage).drafts[0].base_revisions["TODO.org"], "file-rev-1");
  assert.equal(harness.doc.getElementById("edit-status").textContent, "This file changed. Your draft is here.");
  assert.equal(harness.doc.getElementById("drafts-section").hidden, false);
  const staleItem = allElements(
    harness.doc.getElementById("drafts-list"),
    (element) => element.getAttribute && element.getAttribute("data-draft-stale") === "true"
  )[0];
  assert.ok(staleItem);
  assert.ok(draftButton(harness.doc, "compare"));
  assert.equal(draftButton(harness.doc, "recover"), undefined);
  assert.equal(server.state.writes, 0);

  await click(harness.doc.getElementById("reload"));
  await settle();
  assert.equal(harness.doc.getElementById("stale").hidden, true);
  assert.ok(allText(harness.doc.getElementById("view")).includes("External"));
  assert.equal(harness.doc.getElementById("edit-title").value, "Draft");
  assert.equal(harness.app.state.localDrafts.get("task-1"), "Draft");
  assert.equal(storedEnvelope(harness.storage).drafts[0].base_revisions["TODO.org"], "file-rev-1");

  await click(harness.doc.getElementById("save-title"));
  await settle();
  assert.equal(countCalls(server, "node.edit_title"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "Draft");
  assert.equal(harness.storage.getItem(DRAFT_KEY), null);
  assert.equal(harness.doc.getElementById("drafts-section").hidden, true);
});

test("discarding a stale draft removes it locally and leaves the vault unchanged", async () => {
  const server = createServer(makeSnapshot());
  const harness = setup(server);
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);
  typeTitle(harness, "Draft");
  harness.clock.advance(300);
  server.state.snapshot = makeSnapshot({
    title: "External",
    revision: "file-rev-2",
    snapshotRevision: "snap-2",
  });
  await harness.app.checkConnection();
  await settle();
  assert.equal(harness.app.state.stale, true);
  assert.equal(harness.doc.getElementById("drafts-section").hidden, false);

  await click(draftButton(harness.doc, "discard"));
  await settle();
  assert.equal(harness.storage.getItem(DRAFT_KEY), null);
  assert.equal(harness.doc.getElementById("drafts-section").hidden, true);
  assert.equal(harness.app.state.localDrafts.has("task-1"), false);
  assert.equal(harness.doc.getElementById("edit-title").value, "Alpha");
  assert.equal(server.state.snapshot.nodes[0].title, "External");
  assert.equal(server.state.writes, 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);
});

test("multi-tab writes invalidate a stale draft without overwriting the dirty editor or auto-applying", async () => {
  const storage = memoryStorage();
  const bus = createChannelBus();
  const server = createServer(makeSnapshot());
  const tabA = setup(server, { storage, bus, retryPrefix: "retry-A" });
  const tabB = setup(server, { storage, bus, retryPrefix: "retry-B" });
  await connect(tabA);
  await connect(tabB);
  await selectTask(tabA);
  await selectTask(tabB);
  await openEditor(tabA);
  await openEditor(tabB);

  typeTitle(tabA, "From A");
  tabA.clock.advance(300);
  assert.equal(storedEnvelope(storage).drafts[0].content, "From A");
  assert.equal(tabB.doc.getElementById("drafts-section").hidden, false);
  assert.match(allText(tabB.doc.getElementById("drafts-list")), /From A/);
  assert.equal(server.state.writes, 0);

  typeTitle(tabB, "From B");
  await click(tabB.doc.getElementById("save-title"));
  await settle();
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "From B");
  assert.equal(tabA.doc.getElementById("edit-title").value, "From A");
  assert.equal(tabA.app.state.localDrafts.get("task-1"), "From A");
  assert.equal(countCalls(server, "node.edit_title"), 1);

  await tabA.app.checkConnection();
  await settle();
  assert.equal(tabA.app.state.stale, true);
  assert.equal(tabA.doc.getElementById("edit-title").value, "From A");
  assert.equal(tabA.app.state.localDrafts.get("task-1"), "From A");
  const restored = storedEnvelope(storage);
  assert.equal(restored.drafts.length, 1);
  assert.equal(restored.drafts[0].content, "From A");
  assert.deepEqual(restored.drafts[0].base_revisions, { "TODO.org": "file-rev-1" });
  assert.equal(tabA.doc.getElementById("drafts-section").hidden, false);
  assert.ok(draftButton(tabA.doc, "compare"));
  assert.equal(draftButton(tabA.doc, "recover"), undefined);
  assert.equal(server.state.writes, 1);

  await click(tabA.doc.getElementById("reload"));
  await settle();
  assert.ok(allText(tabA.doc.getElementById("view")).includes("From B"));
  assert.equal(tabA.doc.getElementById("edit-title").value, "From A");
  assert.equal(tabA.app.state.localDrafts.get("task-1"), "From A");
  assert.equal(storedEnvelope(storage).drafts[0].content, "From A");
  assert.equal(server.state.snapshot.nodes[0].title, "From B");
  assert.equal(server.state.writes, 1);
  assert.equal(tabA.doc.getElementById("drafts-section").hidden, false);
  assert.ok(draftButton(tabA.doc, "compare"));
  assert.equal(draftButton(tabA.doc, "recover"), undefined);
});

test("storage events refresh drafts across tabs only when non-empty", async () => {
  const storage = memoryStorage();
  const server = createServer(makeSnapshot());
  const tabA = setup(server, { storage });
  const tabB = setup(server, { storage });
  await connect(tabA);
  await connect(tabB);
  await selectTask(tabA);
  await openEditor(tabA);
  typeTitle(tabA, "Cross-tab");
  tabA.clock.advance(300);
  assert.equal(tabB.doc.getElementById("drafts-section").hidden, true);

  fire(tabB.win, "storage", { key: DRAFT_KEY });
  assert.equal(tabB.doc.getElementById("drafts-section").hidden, false);
  assert.match(allText(tabB.doc.getElementById("drafts-list")), /Cross-tab/);

  await click(draftButton(tabA.doc, "discard"));
  assert.equal(storage.getItem(DRAFT_KEY), null);
  fire(tabB.win, "storage", { key: DRAFT_KEY });
  assert.equal(tabB.doc.getElementById("drafts-section").hidden, true);
  assert.equal(server.state.writes, 0);
});

test("multi-tab save events re-persist a dirty draft before reload without polling", async () => {
  const storage = memoryStorage();
  const bus = createChannelBus();
  const server = createServer(makeSnapshot());
  const tabA = setup(server, { storage, bus, retryPrefix: "retry-A" });
  const tabB = setup(server, { storage, bus, retryPrefix: "retry-B" });
  await connect(tabA);
  await connect(tabB);
  await selectTask(tabA);
  await selectTask(tabB);
  await openEditor(tabA);
  await openEditor(tabB);

  typeTitle(tabA, "From A");
  tabA.clock.advance(300);
  assert.equal(storedEnvelope(storage).drafts[0].content, "From A");

  typeTitle(tabB, "From B");
  await click(tabB.doc.getElementById("save-title"));
  await settle();
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "From B");
  assert.equal(countCalls(server, "node.edit_title"), 1);
  assert.equal(tabA.app.state.stale, true);
  assert.match(tabA.doc.getElementById("stale").textContent, /changed in another tab/);
  assert.equal(tabA.doc.getElementById("edit-title").value, "From A");
  assert.equal(tabA.app.state.localDrafts.get("task-1"), "From A");
  const afterEvents = storedEnvelope(storage);
  assert.equal(afterEvents.drafts.length, 1);
  assert.equal(afterEvents.drafts[0].content, "From A");
  assert.deepEqual(afterEvents.drafts[0].base_revisions, { "TODO.org": "file-rev-1" });
  assert.equal(tabA.doc.getElementById("drafts-section").hidden, false);
  assert.match(allText(tabA.doc.getElementById("drafts-list")), /From A/);

  await click(tabA.doc.getElementById("reload"));
  await settle();
  assert.ok(allText(tabA.doc.getElementById("view")).includes("From B"));
  assert.equal(tabA.doc.getElementById("edit-title").value, "From A");
  assert.equal(tabA.app.state.localDrafts.get("task-1"), "From A");
  assert.equal(storedEnvelope(storage).drafts[0].content, "From A");
  assert.equal(tabA.doc.getElementById("drafts-section").hidden, false);
  const staleItem = allElements(
    tabA.doc.getElementById("drafts-list"),
    (element) => element.getAttribute && element.getAttribute("data-draft-stale") === "true"
  )[0];
  assert.ok(staleItem);
  assert.equal(server.state.writes, 1);

  const restarted = setup(server, { storage, bus, retryPrefix: "restart" });
  await connect(restarted);
  assert.equal(restarted.doc.getElementById("drafts-section").hidden, false);
  assert.match(allText(restarted.doc.getElementById("drafts-list")), /From A/);
  assert.equal(server.state.writes, 1);
});

test("discarding a stored draft keeps a newer dirty editor draft and persists it", async () => {
  const storage = memoryStorage();
  const server = createServer(makeSnapshot());
  const harness = setup(server, { storage });
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);
  typeTitle(harness, "Older draft");
  harness.clock.advance(300);
  assert.equal(storedEnvelope(storage).drafts[0].content, "Older draft");

  typeTitle(harness, "Newer draft");
  await click(draftButton(harness.doc, "discard"));
  assert.equal(harness.doc.getElementById("edit-title").value, "Newer draft");
  assert.equal(harness.app.state.localDrafts.get("task-1"), "Newer draft");
  assert.equal(harness.app.state.editBases.has("task-1"), true);
  assert.equal(storage.getItem(DRAFT_KEY), null);
  assert.match(harness.doc.getElementById("announcer").textContent, /newer editor draft kept/);

  harness.clock.advance(300);
  assert.equal(storedEnvelope(storage).drafts[0].content, "Newer draft");
  assert.equal(server.state.writes, 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);
});

test("switching vault identity clears session draft and base state before loading the new vault", async () => {
  const storage = memoryStorage();
  const server = createServer(makeSnapshot());
  const harness = setup(server, { storage });
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);
  typeTitle(harness, "Vault one draft");
  harness.clock.advance(300);
  assert.ok(storedEnvelope(storage, "exponential.web.drafts.vault-1"));

  server.state.vaultId = "vault-2";
  server.state.snapshot = makeSnapshot({
    vault: "OtherVault",
    title: "Other title",
    revision: "file-rev-other",
    snapshotRevision: "snap-other",
  });
  await connect(harness);
  assert.equal(harness.app.state.draftVaultKey, "vault-2");
  assert.equal(harness.app.state.localDrafts.size, 0);
  assert.equal(harness.app.state.editBases.size, 0);
  assert.equal(harness.app.state.drafts.length, 0);
  assert.equal(harness.doc.getElementById("drafts-section").hidden, true);
  assert.equal(harness.doc.getElementById("edit-title").value, "Other title");
  assert.equal(harness.doc.getElementById("edit-title").value.includes("Vault one draft"), false);
  assert.ok(storedEnvelope(storage, "exponential.web.drafts.vault-1"));
  assert.equal(storage.getItem("exponential.web.drafts.vault-2"), null);

  await openEditor(harness);
  typeTitle(harness, "Vault two draft");
  harness.clock.advance(300);
  const second = storedEnvelope(storage, "exponential.web.drafts.vault-2");
  assert.equal(second.drafts[0].content, "Vault two draft");
  assert.deepEqual(second.drafts[0].base_revisions, { "TODO.org": "file-rev-other" });
  const first = storedEnvelope(storage, "exponential.web.drafts.vault-1");
  assert.equal(first.drafts[0].content, "Vault one draft");
  assert.match(allText(harness.doc.getElementById("drafts-list")), /Vault two draft/);
});

test("stored drafts with missing base revisions or missing targets are stale and never recoverable", async () => {
  const storage = memoryStorage();
  const now = 1_790_000_000_000;
  seedDrafts(storage, [
    {
      kind: "edit",
      target: "task-1",
      field: "title",
      content: "Legacy draft",
      created_at: now,
      updated_at: now,
      expires_at: 4_102_444_800_000,
    },
    {
      kind: "edit",
      target: "missing-node",
      field: "title",
      content: "Missing node draft",
      base_revisions: { "TODO.org": "file-rev-1" },
      created_at: now,
      updated_at: now,
      expires_at: 4_102_444_800_000,
    },
  ]);
  const server = createServer(makeSnapshot());
  const harness = setup(server, { storage });
  await connect(harness);
  assert.equal(harness.doc.getElementById("drafts-section").hidden, false);
  const staleItems = allElements(
    harness.doc.getElementById("drafts-list"),
    (element) => element.getAttribute && element.getAttribute("data-draft-stale") === "true"
  );
  assert.equal(staleItems.length, 2);
  assert.equal(draftButton(harness.doc, "recover"), undefined);
  assert.equal(allElements(harness.doc.getElementById("drafts-list"), (el) => el.getAttribute && el.getAttribute("data-draft-action") === "compare").length, 2);
  assert.equal(allElements(harness.doc.getElementById("drafts-list"), (el) => el.getAttribute && el.getAttribute("data-draft-action") === "copy").length, 2);
  assert.equal(allElements(harness.doc.getElementById("drafts-list"), (el) => el.getAttribute && el.getAttribute("data-draft-action") === "discard").length, 2);
  const text = allText(harness.doc.getElementById("drafts-list"));
  assert.match(text, /Based on an older revision/);
  assert.equal(text.includes("Draft saved locally"), false);
  assert.equal(server.state.writes, 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);
});

test("typing after a clean editor reload uses the accepted snapshot revision as draft base", async () => {
  const storage = memoryStorage();
  const server = createServer(makeSnapshot());
  const harness = setup(server, { storage });
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);
  assert.equal(harness.app.state.editBases.size, 0);

  server.state.snapshot = makeSnapshot({
    title: "External",
    revision: "file-rev-2",
    snapshotRevision: "snap-2",
  });
  await click(harness.doc.getElementById("reload"));
  await settle();
  assert.equal(harness.doc.getElementById("edit-title").value, "External");
  assert.equal(harness.app.state.editBases.has("task-1"), false);

  typeTitle(harness, "Fresh after reload");
  harness.clock.advance(300);
  const draft = storedEnvelope(storage).drafts[0];
  assert.equal(draft.content, "Fresh after reload");
  assert.deepEqual(draft.base_revisions, { "TODO.org": "file-rev-2" });
  const item = allElements(
    harness.doc.getElementById("drafts-list"),
    (element) => element.getAttribute && element.getAttribute("data-draft-id")
  )[0];
  assert.equal(item.getAttribute("data-draft-stale"), "false");
  assert.match(allText(harness.doc.getElementById("drafts-list")), /Draft saved locally/);
  assert.equal(allText(harness.doc.getElementById("drafts-list")).includes("older revision"), false);
});

test("cancelled dirty title copy reflects whether the draft reached device storage", async () => {
  const storage = memoryStorage();
  const server = createServer(makeSnapshot());
  const harness = setup(server, { storage });
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);
  typeTitle(harness, "Cancel draft");
  assert.equal(harness.clock.pending(), 1);
  await harness.app.executeCommand(
    "editor.cancel",
    { kind: "editor", ids: ["task-1"], count: 1 },
    { source: "key", args: {} }
  );
  assert.equal(harness.clock.pending(), 0);
  assert.equal(harness.doc.getElementById("edit-title").value, "Alpha");
  assert.equal(storedEnvelope(storage).drafts[0].content, "Cancel draft");
  assert.match(harness.doc.getElementById("edit-status").textContent, /Draft saved locally/);
  assert.equal(harness.doc.getElementById("announcer").textContent, "Edit cancelled; draft saved locally.");
  assert.equal(harness.doc.getElementById("draft-storage-status").hidden, true);
  assert.equal(server.state.writes, 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);
});

test("corrupt draft storage is untouched on read and surfaced, then explicit draft save replaces it", async () => {
  const storage = memoryStorage();
  storage.setItem(DRAFT_KEY, "{broken");
  const server = createServer(makeSnapshot());
  const harness = setup(server, { storage });
  await connect(harness);
  assert.equal(harness.doc.getElementById("drafts-section").hidden, true);
  assert.equal(harness.doc.getElementById("draft-storage-status").hidden, false);
  assert.equal(
    harness.doc.getElementById("draft-storage-status").textContent,
    "Stored local drafts could not be read and were left untouched; saving a new draft will replace them."
  );
  assert.equal(storage.getItem(DRAFT_KEY), "{broken");
  assert.equal(server.state.writes, 0);
  assert.equal(countCalls(server, "command.preview"), 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);

  await selectTask(harness);
  await openEditor(harness);
  typeTitle(harness, "Fresh draft");
  harness.clock.advance(300);
  const envelope = storedEnvelope(storage);
  assert.equal(envelope.drafts[0].content, "Fresh draft");
  assert.equal(envelope.drafts[0].base_revisions["TODO.org"], "file-rev-1");
  assert.equal(harness.doc.getElementById("draft-storage-status").hidden, true);
  assert.equal(harness.doc.getElementById("drafts-section").hidden, false);
  assert.equal(server.state.writes, 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);
});

test("unavailable or throwing localStorage falls back to session drafts, surfaces status and still saves explicitly", async () => {
  const blocked = setup(createServer(makeSnapshot()), { storageAccessThrows: true });
  await connect(blocked);
  await selectTask(blocked);
  await openEditor(blocked);
  assert.equal(blocked.doc.getElementById("draft-storage-status").hidden, false);
  assert.match(blocked.doc.getElementById("draft-storage-status").textContent, /unavailable/);
  assert.equal(blocked.doc.getElementById("drafts-section").hidden, true);
  typeTitle(blocked, "Session draft");
  blocked.clock.advance(300);
  assert.equal(blocked.app.state.localDrafts.get("task-1"), "Session draft");
  assert.equal(blocked.doc.getElementById("drafts-section").hidden, true);
  await blocked.app.executeCommand(
    "editor.cancel",
    { kind: "editor", ids: ["task-1"], count: 1 },
    { source: "key", args: {} }
  );
  assert.equal(blocked.doc.getElementById("edit-title").value, "Alpha");
  assert.match(blocked.doc.getElementById("edit-status").textContent, /Draft kept in this session/);
  assert.equal(blocked.doc.getElementById("announcer").textContent, "Edit cancelled; draft kept in this session.");
  assert.equal(blocked.app.state.localDrafts.get("task-1"), "Session draft");
  if (blocked.app.engine.topLayer() && blocked.app.engine.topLayer().kind === "editor") {
    blocked.app.engine.closeLayer({ restoreFocus: false });
  }
  await openEditor(blocked);
  assert.equal(blocked.doc.getElementById("edit-title").value, "Session draft");
  assert.match(blocked.doc.getElementById("edit-status").textContent, /Recovered local draft/);
  blocked.doc.getElementById("edit-title").value = "Explicit session save";
  fire(blocked.doc.getElementById("edit-title"), "input");
  await click(blocked.doc.getElementById("save-title"));
  await settle();
  assert.equal(blocked.server.state.writes, 1);
  assert.equal(blocked.server.state.snapshot.nodes[0].title, "Explicit session save");
  assert.equal(blocked.app.state.localDrafts.has("task-1"), false);
  assert.equal(blocked.doc.getElementById("drafts-section").hidden, true);

  const throwingStorage = {
    getItem() {
      throw new Error("read denied");
    },
    setItem() {
      throw new Error("write denied");
    },
    removeItem() {
      throw new Error("remove denied");
    },
  };
  const server = createServer(makeSnapshot());
  const throwing = setup(server, { storage: throwingStorage });
  await connect(throwing);
  assert.equal(throwing.doc.getElementById("draft-storage-status").hidden, false);
  assert.match(throwing.doc.getElementById("draft-storage-status").textContent, /unavailable/);
  assert.equal(server.state.writes, 0);
  await selectTask(throwing);
  await openEditor(throwing);
  typeTitle(throwing, "Throw fallback");
  throwing.clock.advance(300);
  assert.equal(throwing.app.state.localDrafts.get("task-1"), "Throw fallback");
  assert.equal(throwing.doc.getElementById("draft-storage-status").hidden, false);
  await throwing.app.executeCommand(
    "editor.cancel",
    { kind: "editor", ids: ["task-1"], count: 1 },
    { source: "key", args: {} }
  );
  assert.match(throwing.doc.getElementById("edit-status").textContent, /Draft kept in this session/);
  assert.equal(throwing.doc.getElementById("announcer").textContent, "Edit cancelled; draft kept in this session.");
  assert.equal(throwing.app.state.localDrafts.get("task-1"), "Throw fallback");
  assert.equal(server.state.writes, 0);
  assert.equal(countCalls(server, "command.preview"), 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);
});

test("BroadcastChannel vault markers require exact identity, carry no vault content and preserve drafts", async () => {
  const storage = memoryStorage();
  const bus = createChannelBus();
  const server = createServer(makeSnapshot());
  const tabA = setup(server, { storage, bus, retryPrefix: "retry-A" });
  await connect(tabA);
  await selectTask(tabA);
  await openEditor(tabA);
  typeTitle(tabA, "Local draft");
  tabA.clock.advance(300);
  assert.equal(storedEnvelope(storage).drafts[0].content, "Local draft");
  const sender = new bus.Channel();
  const callsBefore = server.state.calls.length;
  const malformed = [
    { type: "vault-changed" },
    { type: "vault-changed", vault: "" },
    { type: "vault-changed", vault: null },
    { type: "vault-changed", vault: 42 },
    { type: "vault-changed", vault: "other-vault" },
  ];
  for (const message of malformed) {
    sender.postMessage(message);
    await settle();
    assert.equal(tabA.app.state.stale, false, JSON.stringify(message));
    assert.equal(tabA.doc.getElementById("edit-title").value, "Local draft", JSON.stringify(message));
    assert.equal(tabA.app.state.localDrafts.get("task-1"), "Local draft", JSON.stringify(message));
    assert.equal(storedEnvelope(storage).drafts[0].content, "Local draft", JSON.stringify(message));
    assert.equal(server.state.calls.length, callsBefore, JSON.stringify(message));
  }

  const received = [];
  sender.addEventListener("message", (event) => received.push(event.data));
  const tabB = setup(server, { storage, bus, retryPrefix: "retry-B" });
  await connect(tabB);
  await selectTask(tabB);
  await openEditor(tabB);
  typeTitle(tabB, "From B");
  await click(tabB.doc.getElementById("save-title"));
  await settle();
  await settle();
  const markers = received.filter((message) => message && message.type === "vault-changed");
  assert.ok(markers.length >= 1);
  for (const marker of markers) {
    assert.deepEqual(Object.keys(marker).sort(), ["type", "vault"]);
    assert.equal(typeof marker.vault, "string");
    assert.ok(marker.vault.length > 0);
    const serialized = JSON.stringify(marker);
    assert.equal(serialized.includes("secret-token"), false);
    assert.equal(serialized.includes("Local draft"), false);
    assert.equal(serialized.includes("From B"), false);
    assert.equal(serialized.includes("TestVault"), false);
  }
  assert.equal(tabA.app.state.stale, true);
  assert.match(tabA.doc.getElementById("stale").textContent, /changed in another tab/);
  assert.equal(tabA.doc.getElementById("edit-title").value, "Local draft");
  assert.equal(tabA.app.state.localDrafts.get("task-1"), "Local draft");
  assert.equal(storedEnvelope(storage).drafts[0].content, "Local draft");
  assert.equal(server.state.writes, 1);
  assert.ok(allText(tabA.doc.getElementById("view")).includes("From B") === false);
});
