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
  press,
  settle,
} = require("./test-helpers/dom.js");

const { createApp } = require("./test-helpers/client.js");

const {
  clone,
  createGate,
  createGatedClient,
  createMockServer,
  makeSnapshot: makeBaseSnapshot,
  rpcError,
  rpcResponse,
} = require("./test-helpers/rpc.js");

function makeSnapshot(options = {}) {
  return makeBaseSnapshot({
    today: "2026-12-27",
    views: [
      {
        id: "outline",
        label: "Outline",
        query: "archived:false",
        layout: "outline",
        sections: [{ label: "TODO.org", items: [0] }],
      },
      {
        id: "inbox",
        label: "Inbox",
        query: "kind:task state:INBOX",
        layout: "list",
        sections: [{ label: null, items: [0] }],
      },
      {
        id: "board",
        label: "Board",
        query: "kind:task archived:false",
        layout: "board",
        sections: [
          { label: "TO DO", items: [0] },
          { label: "DONE", items: [] },
        ],
      },
    ],
    ...options,
  });
}

function createServer(snapshot, options = {}) {
  return createMockServer(snapshot, {
    commands: options.paged
      ? ["node.edit_title"]
      : [
          "node.create",
          "node.set_workflow_state",
          "node.set_parent",
          "node.set_rank",
          "relationship.add",
          "node.edit_title",
          "node.archive",
          "node.delete",
        ],
    ...options,
  });
}

function setup(server, options = {}) {
  const doc = createDocument(options.pathname || "/");
  const clock = createClock();
  const client = createGatedClient(server, options);
  const win = configureWindow(doc, {
    platform: options.platform,
    storage: options.storage,
    retryPrefix: options.retryPrefix || "retry",
    innerWidth: options.innerWidth,
    clipboard: {
      writes: [],
      async writeText(value) { this.writes.push(String(value)); },
    },
  });
  const app = createApp({
    document: doc,
    window: win,
    fetch: client.fetch,
    schedule: () => ({ callback: () => {} }),
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: () => new Date(2026, 11, 27, 12, 0, 0),
  });
  return { doc, app, client, clock, win };
}

async function connect(harness) {
  harness.doc.getElementById("token").value = "secret-token";
  await click(harness.doc.getElementById("connect"));
  await settle();
}

async function selectOutlineTask(harness) {
  const tab = Array.from(harness.doc
    .getElementById("tabs")
    .children).find((button) => button.textContent === "Outline");
  assert.ok(tab, "missing Outline tab");
  await click(tab);
  const node = byClass(harness.doc.getElementById("view"), "node")[0];
  assert.ok(node, "missing task row");
  await click(node);
}

async function selectBoardTask(harness) {
  const tab = Array.from(harness.doc
    .getElementById("tabs")
    .children).find((button) => button.textContent === "Board");
  assert.ok(tab, "missing Board tab");
  await click(tab);
  const card = byClass(harness.doc.getElementById("view"), "exp-board-card")[0];
  assert.ok(card, "missing board card");
  await click(card);
}

function keydown(doc, target, code, extras = {}) {
  return press(target, code, extras);
}

function countSent(client, method) {
  return client.sent.filter((entry) => entry.method === method).length;
}

function inlineEditorFor(doc, surface) {
  const roots = [doc.getElementById("view"), doc.getElementById("peek-region")];
  for (const root of roots) {
    const found = byClass(root, "exp-inline-title-editor").find(
      (element) => element.getAttribute("data-surface") === surface
    );
    if (found) return found;
  }
  return null;
}

function inClass(node, className) {
  return byClass(node, className)[0] || null;
}

function draftButton(doc, action) {
  return allElements(
    doc.getElementById("drafts-list"),
    (element) =>
      typeof element.getAttribute === "function" &&
      element.getAttribute("data-draft-action") === action
  )[0];
}

function typeInto(doc, input, value) {
  input.value = value;
  input.selectionStart = value.length;
  input.selectionEnd = value.length;
  fire(input, "input");
}

test("inline row editor is IME-safe, previews and applies with captured revision, suppresses duplicates and confirms only after refresh", async () => {
  const server = createServer(makeSnapshot());
  const gates = [];
  const harness = setup(server, { gates });
  await connect(harness);
  await selectOutlineTask(harness);
  const view = harness.doc.getElementById("view");

  keydown(harness.doc, view, "KeyE", { key: "e" });
  assert.equal(harness.app.engine.topLayer().kind, "editor");
  const editor = inlineEditorFor(harness.doc, "row");
  assert.ok(editor, "expected inline row title editor");
  const row = byClass(view, "exp-row")[0];
  assert.ok(byClass(row, "exp-inline-title-editor").includes(editor));
  const input = harness.doc.getElementById("edit-title");
  assert.equal(harness.doc.activeElement, input);
  assert.equal(input.value, "Alpha");
  assert.equal(editor.getAttribute("data-node-id"), "task-1");

  typeInto(harness.doc, input, "Beta");
  const logBefore = harness.app.state.commandLog.length;
  fire(harness.doc, "compositionstart");
  const composingEnter = keydown(harness.doc, input, "Enter", { key: "Enter", isComposing: true });
  const composingEsc = keydown(harness.doc, input, "Escape", { key: "Escape", isComposing: true });
  assert.equal(composingEnter.defaultPrevented, false);
  assert.equal(composingEsc.defaultPrevented, false);
  fire(harness.doc, "compositionend");
  keydown(harness.doc, input, "KeyProcess", { key: "Process", keyCode: 229 });
  keydown(harness.doc, input, "Enter", { key: "Enter", keyCode: 229 });
  keydown(harness.doc, input, "Dead", { key: "Dead" });
  keydown(harness.doc, input, "KeyE", { key: "e" });
  keydown(harness.doc, input, "Enter", {
    key: "Enter",
    ctrlKey: true,
    altKey: true,
    modifierAltGraph: true,
  });
  for (const code of ["KeyJ", "KeyK", "KeyX", "Backspace", "ArrowLeft", "KeyA"]) {
    keydown(harness.doc, input, code, {
      key: code === "KeyJ" ? "j" : code === "KeyK" ? "k" : code === "KeyX" ? "x" : code === "KeyA" ? "a" : "",
      metaKey: code === "KeyA",
    });
  }
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(harness.app.engine.topLayer().kind, "editor");
  assert.equal(input.value, "Beta");
  assert.equal(harness.app.state.commandLog.length, logBefore);

  const previewGate = createGate("command.preview", "before");
  const applyGate = createGate("node.edit_title", "after");
  gates.push(previewGate, applyGate);
  const firstEnter = keydown(harness.doc, input, "Enter", { key: "Enter" });
  assert.equal(firstEnter.defaultPrevented, true);
  await previewGate.entered;
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(input.disabled, false);
  assert.equal(input.readOnly, true);
  assert.equal(input.getAttribute("aria-disabled"), "true");
  assert.equal(harness.doc.activeElement, input);
  assert.equal(editor.getAttribute("data-pending"), "true");
  assert.equal(editor.getAttribute("aria-busy"), "true");
  assert.notEqual(inClass(editor, "exp-inline-title-status").textContent, "Saving…");
  assert.ok(allText(view).includes("Alpha"));
  assert.equal(allText(view).includes("Beta"), false);

  keydown(harness.doc, input, "Enter", { key: "Enter" });
  keydown(harness.doc, input, "Enter", { key: "Enter", metaKey: true });
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  harness.clock.advance(299);
  assert.notEqual(inClass(editor, "exp-inline-title-status").textContent, "Saving…");
  harness.clock.advance(1);
  assert.equal(inClass(editor, "exp-inline-title-status").textContent, "Saving…");
  assert.equal(harness.doc.getElementById("edit-status").textContent, "Saving…");

  previewGate.release();
  await applyGate.entered;
  const applyCall = harness.client.sent.find((entry) => entry.method === "node.edit_title");
  const previewCall = harness.client.sent.find((entry) => entry.method === "command.preview");
  assert.deepEqual(previewCall.params, {
    command: "node.edit_title",
    params: { id: "task-1", expected_revision: "file-rev-1", title: "Beta" },
  });
  assert.deepEqual(applyCall.params, {
    retry_scope: "scope-1",
    retry_key: "retry-1",
    id: "task-1",
    expected_revision: "file-rev-1",
    title: "Beta",
    actor_label: "browser-preview",
  });
  assert.equal(allText(view).includes("Beta"), false);

  const refreshGate = createGate("vault.snapshot", "before");
  gates.push(refreshGate);
  applyGate.release();
  await refreshGate.entered;
  const pendingEditor = inlineEditorFor(harness.doc, "row");
  assert.match(
    inClass(pendingEditor, "exp-inline-title-status").textContent,
    /^Save accepted; refreshing/
  );
  assert.equal(inClass(pendingEditor, "exp-inline-title-status").textContent.includes("Saved"), false);
  assert.equal(harness.doc.getElementById("announcer").textContent.includes("Saved"), false);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);

  refreshGate.release();
  await firstEnter;
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "confirmed");
  assert.equal(inlineEditorFor(harness.doc, "row"), null);
  assert.ok(allText(view).includes("Beta"));
  assert.ok(harness.doc.getElementById("edit-status").textContent.includes("Saved and reloaded current vault. File revision file-rev-2."));
  assert.equal(harness.doc.getElementById("announcer").textContent, "Saved.");
  assert.equal(harness.app.engine.getLayers().length, 0);
  assert.ok(harness.doc.activeElement.classList.contains("node"));
  assert.equal(harness.app.state.selectedKey.includes("TODO.org"), true);
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);

  keydown(harness.doc, view, "KeyE", { key: "e" });
  typeInto(harness.doc, input, "Gamma");
  keydown(harness.doc, input, "Enter", { key: "Enter", metaKey: true });
  await settle();
  await settle();
  const applyKeys = harness.client.sent
    .filter((entry) => entry.method === "node.edit_title")
    .map((entry) => entry.params.retry_key);
  assert.deepEqual(applyKeys, ["retry-1", "retry-2"]);
  assert.equal(
    harness.client.sent.filter((entry) => entry.method === "node.edit_title")[1].params
      .expected_revision,
    "file-rev-2"
  );
  assert.ok(allText(view).includes("Gamma"));
});

test("board card inline editor commits with Mod-Enter, Esc restores and saves the draft", async () => {
  const storage = memoryStorage();
  const server = createServer(makeSnapshot());
  const harness = setup(server, { storage });
  await connect(harness);
  await selectBoardTask(harness);
  const view = harness.doc.getElementById("view");
  const input = harness.doc.getElementById("edit-title");

  keydown(harness.doc, view, "KeyE", { key: "e" });
  const editor = inlineEditorFor(harness.doc, "board-card");
  assert.ok(editor);
  const card = byClass(view, "exp-board-card")[0];
  assert.ok(byClass(card, "exp-inline-title-editor").includes(editor));
  assert.equal(harness.doc.activeElement, input);
  typeInto(harness.doc, input, "Card draft");

  const escape = keydown(harness.doc, input, "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  assert.equal(inlineEditorFor(harness.doc, "board-card"), null);
  assert.ok(allText(view).includes("Alpha"));
  assert.equal(allText(view).includes("Card draft"), false);
  assert.equal(harness.doc.getElementById("edit-title").value, "Alpha");
  assert.equal(harness.app.state.localDrafts.get("task-1"), "Card draft");
  assert.equal(server.state.calls.filter((call) => call.method === "command.preview").length, 0);
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 0);
  assert.ok(harness.doc.activeElement.classList.contains("exp-board-card"));

  keydown(harness.doc, view, "KeyE", { key: "e" });
  const reopened = inlineEditorFor(harness.doc, "board-card");
  assert.ok(reopened);
  assert.equal(harness.doc.getElementById("edit-title").value, "Card draft");
  assert.match(harness.doc.getElementById("edit-status").textContent, /Recovered local draft/);
  typeInto(harness.doc, input, "Card committed");
  const metaEnter = keydown(harness.doc, input, "Enter", { key: "Enter", metaKey: true });
  assert.equal(metaEnter.defaultPrevented, true);
  await settle();
  await settle();
  const preview = server.state.calls.find((call) => call.method === "command.preview");
  const apply = server.state.calls.find((call) => call.method === "node.edit_title");
  assert.equal(preview.params.params.title, "Card committed");
  assert.equal(apply.params.expected_revision, "file-rev-1");
  assert.equal(apply.params.title, "Card committed");
  assert.equal(server.state.writes, 1);
  assert.equal(inlineEditorFor(harness.doc, "board-card"), null);
  assert.ok(allText(view).includes("Card committed"));
  assert.ok(harness.doc.activeElement.classList.contains("exp-board-card"));
});

test("stale inline commit keeps the draft, offers Reload latest and explicit resubmit uses the refreshed revision", async () => {
  const server = createServer(makeSnapshot());
  const harness = setup(server, { storage: memoryStorage() });
  await connect(harness);
  await selectOutlineTask(harness);
  const view = harness.doc.getElementById("view");
  const input = harness.doc.getElementById("edit-title");
  keydown(harness.doc, view, "KeyE", { key: "e" });
  typeInto(harness.doc, input, "Draft keeps text");
  input.setSelectionRange(3, 7, "forward");

  server.state.snapshot = makeSnapshot({
    title: "External",
    revision: "file-rev-2",
    snapshotRevision: "snap-2",
  });
  server.state.writes = 1;
  keydown(harness.doc, input, "Enter", { key: "Enter" });
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(server.state.writes, 1);
  assert.equal(harness.app.state.commandFeedback.phase, "stale");
  assert.equal(input.value, "Draft keeps text");
  assert.equal(harness.doc.getElementById("edit-status").textContent, "This file changed. Your draft is here.");
  assert.equal(harness.doc.getElementById("live-assertive").textContent, "This file changed. Your draft is here.");
  assert.equal(inlineEditorFor(harness.doc, "row") !== null, true);
  const reload = byClass(view, "exp-inline-title-reload")[0];
  assert.ok(reload);
  assert.equal(reload.hidden, false);
  assert.equal(reload.textContent, "Reload latest");
  const copyMine = byClass(view, "exp-inline-title-copy")[0];
  assert.ok(copyMine);
  await click(copyMine);
  await settle();
  assert.deepEqual(harness.win.navigator.clipboard.writes, ["Draft keeps text"]);

  await click(reload);
  await settle();
  assert.equal(harness.app.state.stale, false);
  assert.equal(harness.doc.getElementById("stale").hidden, true);
  assert.equal(input.value, "Draft keeps text");
  assert.equal(input.disabled, false);
  assert.equal(harness.doc.activeElement, input);
  assert.equal(input.selectionStart, 3);
  assert.equal(input.selectionEnd, 7);
  assert.ok(allText(view).includes("External"));
  assert.equal(countSent(harness.client, "node.edit_title"), 0);

  keydown(harness.doc, input, "Enter", { key: "Enter", metaKey: true });
  await settle();
  await settle();
  const apply = harness.client.sent.filter((entry) => entry.method === "node.edit_title");
  assert.equal(apply.length, 1);
  assert.equal(apply[0].params.expected_revision, "file-rev-2");
  assert.equal(apply[0].params.title, "Draft keeps text");
  assert.equal(server.state.writes, 2);
  assert.ok(allText(view).includes("Draft keeps text"));
  assert.ok(harness.doc.getElementById("edit-status").textContent.includes("file-rev-3"));
});

test("read-only snapshots and unmanaged nodes refuse title editing with no RPC or DOM editor", async () => {
  const readOnlyServer = createServer(makeSnapshot({ editing: false }));
  const readOnly = setup(readOnlyServer);
  await connect(readOnly);
  await selectOutlineTask(readOnly);
  keydown(readOnly.doc, readOnly.doc.getElementById("view"), "KeyE", { key: "e" });
  await settle();
  assert.match(readOnly.doc.getElementById("announcer").textContent, /read-only/i);
  assert.equal(inlineEditorFor(readOnly.doc, "row"), null);
  assert.equal(countSent(readOnly.client, "command.preview"), 0);
  assert.equal(countSent(readOnly.client, "node.edit_title"), 0);
  assert.equal(readOnly.app.engine.getLayers().length, 0);

  const unmanagedServer = createServer(makeSnapshot({ id: null }));
  const unmanaged = setup(unmanagedServer);
  await connect(unmanaged);
  await selectOutlineTask(unmanaged);
  keydown(unmanaged.doc, unmanaged.doc.getElementById("view"), "KeyE", { key: "e" });
  await settle();
  assert.match(unmanaged.doc.getElementById("announcer").textContent, /no Org ID/i);
  assert.match(unmanaged.doc.getElementById("announcer").textContent, /no changes were written/i);
  assert.equal(inlineEditorFor(unmanaged.doc, "row"), null);
  assert.equal(countSent(unmanaged.client, "command.preview"), 0);
  assert.equal(countSent(unmanaged.client, "node.edit_title"), 0);
  assert.equal(unmanaged.app.engine.getLayers().length, 0);
});

test("paged read-only rows, cards, peek and detail refuse title edits with zero preview or mutation calls", async () => {
  const pagedNode = {
    path: "paged.org",
    line: 1,
    byte_start: 0,
    byte_end: 20,
    level: 1,
    id: "task-paged",
    parent_id: null,
    parent_is_external: false,
    title: "Paged task",
    kind: "task",
    keyword: "TODO",
    is_terminal: false,
    priority: null,
    exp_key: "PAGE-1",
    rank: null,
    energy: null,
    scheduled: null,
    deadline: null,
    closed: null,
    tags: [],
    archived: false,
    epic: "Work",
  };
  const server = createServer(makeSnapshot(), {
    paged: true,
    pagedEditing: false,
    pagedNode,
  });
  const harness = setup(server, { pathname: "/tasks" });
  await connect(harness);
  assert.equal(harness.app.state.mode, "paged");
  const view = harness.doc.getElementById("view");
  await view.focus();
  keydown(harness.doc, view, "KeyJ", { key: "j" });
  keydown(harness.doc, view, "KeyE", { key: "e" });
  await settle();
  assert.match(harness.doc.getElementById("announcer").textContent, /read-only/i);
  assert.equal(inlineEditorFor(harness.doc, "row"), null);

  const boardTab = Array.from(harness.doc
    .getElementById("tabs")
    .children).find((button) => button.textContent === "Board");
  await click(boardTab);
  await settle();
  assert.equal(harness.app.state.mode, "paged");
  const card = byClass(harness.doc.getElementById("view"), "exp-board-card")[0];
  assert.ok(card);
  await click(card);
  keydown(harness.doc, harness.doc.getElementById("view"), "KeyE", { key: "e" });
  await settle();
  assert.equal(inlineEditorFor(harness.doc, "board-card"), null);

  const peekButton = byClass(harness.doc.getElementById("view"), "exp-card-peek")[0];
  await click(peekButton);
  await settle();
  await settle();
  assert.equal(harness.app.state.peekOpen, true);
  const peek = harness.doc.getElementById("peek-region").children[0];
  assert.ok(peek);
  keydown(harness.doc, peek, "KeyE", { key: "e" });
  await settle();
  assert.match(harness.doc.getElementById("announcer").textContent, /read-only/i);
  assert.equal(inlineEditorFor(harness.doc, "peek"), null);

  await harness.app.executeCommand(
    "detail.open",
    { kind: "nodes", ids: ["task-paged"], count: 1 },
    { source: "key", args: {} }
  );
  await settle();
  await settle();
  assert.ok(allText(harness.doc.getElementById("view")).includes("Paged task"));
  harness.doc.getElementById("view").focus();
  keydown(harness.doc, harness.doc.getElementById("view"), "KeyE", { key: "e" });
  await settle();
  assert.match(harness.doc.getElementById("announcer").textContent, /read-only/i);
  assert.equal(inlineEditorFor(harness.doc, "detail"), null);

  const forbidden = harness.client.sent.filter(
    (entry) => entry.method === "command.preview" || entry.method === "node.edit_title"
  );
  assert.equal(forbidden.length, 0);
  assert.equal(server.state.calls.filter((call) => call.method === "command.preview").length, 0);
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 0);
});

test("peek and detail title headings host the shared inline editor control", async () => {
  const harness = await setupPagedEditing();
  const { doc, app } = harness;
  await app.navigate("/tasks/task-paged");
  await settle();
  await settle();
  const detailView = doc.getElementById("view");
  keydown(doc, detailView, "KeyE", { key: "e" });
  await settle();
  const detailHeading = byClass(detailView, "exp-inline-title-heading")[0];
  assert.ok(detailHeading);
  assert.ok(detailHeading.classList.contains("exp-detail-title"));
  assert.equal(byClass(detailView, "exp-detail-title").length, 1);
  const detailInput = doc.getElementById("edit-title");
  assert.ok(detailHeading.contains(detailInput));
  assert.equal(allElements(detailView, (element) => element === detailInput).length, 1);
  press(detailInput, "Escape", { key: "Escape" });
  await settle();
  assert.equal(inlineEditorFor(doc, "detail"), null);

  await app.navigate("/tasks");
  await settle();
  await click(byClass(rowForPaged(doc), "exp-row-peek")[0]);
  await settle();
  await settle();
  const peekRegion = doc.getElementById("peek-region");
  const peek = byClass(peekRegion, "exp-peek")[0];
  keydown(doc, peek, "KeyE", { key: "e" });
  await settle();
  const peekHeading = byClass(peekRegion, "exp-inline-title-heading")[0];
  assert.ok(peekHeading);
  assert.ok(peekHeading.classList.contains("exp-peek-title"));
  const peekInput = doc.getElementById("edit-title");
  assert.equal(peekInput, detailInput, "shared title control stays one node");
  assert.ok(peekHeading.contains(peekInput));
  assert.equal(allElements(peekRegion, (element) => element === peekInput).length, 1);
});

function pagedTaskNode(overrides = {}) {
  return {
    path: "paged.org",
    line: 1,
    byte_start: 0,
    byte_end: 20,
    level: 1,
    id: "task-paged",
    parent_id: null,
    parent_is_external: false,
    title: "Paged task",
    kind: "task",
    keyword: "TODO",
    is_terminal: false,
    priority: null,
    exp_key: "PAGE-1",
    rank: null,
    energy: null,
    scheduled: null,
    deadline: null,
    closed: null,
    tags: [],
    archived: false,
    epic: "Work",
    ...overrides,
  };
}

async function setupPagedEditing(options = {}) {
  const server = createServer(makeSnapshot(), {
    paged: true,
    pagedNode: pagedTaskNode(options.nodeOverrides || {}),
  });
  const harness = setup(server, {
    pathname: options.pathname || "/tasks",
    storage: options.storage,
    gates: options.gates || [],
    failures: options.failures || [],
    innerWidth: options.innerWidth,
  });
  await connect(harness);
  return { ...harness, server };
}

function rowForPaged(doc, id = "task-paged") {
  return (
    byClass(doc.getElementById("view"), "exp-row").find(
      (row) => row.getAttribute("data-id") === id
    ) || null
  );
}

test("paged row editor previews and applies with the view file revision, refreshes through view.query and restores row focus", async () => {
  const gates = [];
  const harness = await setupPagedEditing({ gates });
  assert.equal(harness.app.state.mode, "paged");
  const doc = harness.doc;
  const view = doc.getElementById("view");
  const main = doc.getElementById("main-content");
  main.scrollTop = 44;
  const row = rowForPaged(doc);
  assert.ok(row);
  const rowOpen = byClass(row, "node")[0];
  assert.ok(rowOpen);
  await click(rowOpen);
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "editor");
  const editor = inlineEditorFor(doc, "row");
  assert.ok(editor);
  const editingRow = rowForPaged(doc);
  assert.ok(byClass(editingRow, "exp-inline-title-editor").includes(editor));
  assert.ok(byClass(editingRow, "node").length >= 1, "editing row remains registered as node");
  const key = `${(harness.app.state.workspace.nodes[0]).path}\u0000${(harness.app.state.workspace.nodes[0]).byte_start}`;
  assert.ok(harness.app.state.nodeButtons.has(key), "editing row stays in nodeButtons");
  const input = doc.getElementById("edit-title");
  assert.equal(doc.activeElement, input);
  assert.equal(input.value, "Paged task");
  assert.match(doc.getElementById("vault-label").textContent, /title editing/i);

  typeInto(doc, input, "Paged renamed");
  const previewGate = createGate("command.preview", "before");
  const applyGate = createGate("node.edit_title", "after");
  const refreshGate = createGate("view.query", "before");
  gates.push(previewGate, applyGate, refreshGate);
  keydown(doc, input, "Enter", { key: "Enter" });
  await previewGate.entered;
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(input.readOnly, true);
  assert.equal(input.disabled, false);
  assert.equal(doc.activeElement, input);
  previewGate.release();
  await applyGate.entered;
  const previewCall = harness.client.sent.find((entry) => entry.method === "command.preview");
  const applyCall = harness.client.sent.find((entry) => entry.method === "node.edit_title");
  assert.deepEqual(previewCall.params, {
    command: "node.edit_title",
    params: { id: "task-paged", expected_revision: "file-rev-paged-1", title: "Paged renamed" },
  });
  assert.deepEqual(applyCall.params, {
    retry_scope: "scope-1",
    retry_key: "retry-1",
    id: "task-paged",
    expected_revision: "file-rev-paged-1",
    title: "Paged renamed",
    actor_label: "browser-preview",
  });
  assert.equal(allText(view).includes("Paged renamed"), false);

  applyGate.release();
  await refreshGate.entered;
  assert.equal(countSent(harness.client, "view.query"), 2);
  assert.match(
    inClass(inlineEditorFor(doc, "row"), "exp-inline-title-status").textContent,
    /^Save accepted; refreshing/
  );
  assert.equal(doc.getElementById("announcer").textContent.includes("Saved"), false);
  assert.equal(doc.getElementById("title-feedback").hidden, true);
  refreshGate.release();
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "confirmed");
  assert.equal(inlineEditorFor(doc, "row"), null);
  assert.ok(allText(view).includes("Paged renamed"));
  assert.match(doc.getElementById("edit-status").textContent, /file-rev-paged-2/);
  assert.equal(doc.getElementById("title-feedback").hidden, false);
  assert.equal(doc.getElementById("title-feedback").getAttribute("role"), "status");
  assert.equal(doc.getElementById("title-feedback").getAttribute("aria-live"), "polite");
  assert.equal(doc.getElementById("title-feedback").getAttribute("data-kind"), "success");
  assert.match(doc.getElementById("title-feedback").textContent, /file-rev-paged-2/);
  assert.equal(doc.getElementById("announcer").textContent, "Saved.");
  assert.equal(harness.app.engine.getLayers().length, 0);
  assert.ok(doc.activeElement.classList.contains("node"));
  assert.equal(harness.app.state.selectedKey, key);
  assert.equal(main.scrollTop, 44);

  const nextRowOpen = byClass(rowForPaged(doc), "node")[0];
  await click(nextRowOpen);
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  typeInto(doc, input, "Paged second");
  keydown(doc, input, "Enter", { key: "Enter", metaKey: true });
  await settle();
  await settle();
  await settle();
  const applyKeys = harness.client.sent
    .filter((entry) => entry.method === "node.edit_title")
    .map((entry) => entry.params.retry_key);
  assert.deepEqual(applyKeys, ["retry-1", "retry-2"]);
  assert.equal(
    harness.client.sent.filter((entry) => entry.method === "node.edit_title")[1].params
      .expected_revision,
    "file-rev-paged-2"
  );
  assert.ok(allText(view).includes("Paged second"));
});

test("paged board card editor commits through view.query and returns focus to the card", async () => {
  const harness = await setupPagedEditing();
  const doc = harness.doc;
  const boardTab = Array.from(doc
    .getElementById("tabs")
    .children).find((button) => button.textContent === "Board");
  await click(boardTab);
  await settle();
  const view = doc.getElementById("view");
  const card = byClass(view, "exp-board-card")[0];
  assert.ok(card);
  await click(card);
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  const editor = inlineEditorFor(doc, "board-card");
  assert.ok(editor);
  const editingCard = byClass(view, "exp-board-card")[0];
  assert.ok(byClass(editingCard, "exp-inline-title-editor").includes(editor));
  const input = doc.getElementById("edit-title");
  assert.equal(doc.activeElement, input);
  typeInto(doc, input, "Card renamed");
  const enter = keydown(doc, input, "Enter", { key: "Enter", metaKey: true });
  assert.equal(enter.defaultPrevented, true);
  await settle();
  await settle();
  await settle();
  const apply = harness.server.state.calls.find((call) => call.method === "node.edit_title");
  assert.equal(apply.params.expected_revision, "file-rev-paged-1");
  assert.equal(apply.params.title, "Card renamed");
  assert.equal(harness.server.state.pagedNode.title, "Card renamed");
  assert.ok(allText(view).includes("Card renamed"));
  assert.equal(inlineEditorFor(doc, "board-card"), null);
  assert.ok(doc.activeElement.classList.contains("exp-board-card"));
  assert.match(doc.getElementById("edit-status").textContent, /file-rev-paged-2/);
  assert.equal(doc.getElementById("title-feedback").hidden, false);
  assert.match(doc.getElementById("title-feedback").textContent, /file-rev-paged-2/);
});

test("paged peek inline editor uses the detail revision, refreshes peek and view, and restores peek focus", async () => {
  const harness = await setupPagedEditing();
  const doc = harness.doc;
  const view = doc.getElementById("view");
  const peekButton = byClass(rowForPaged(doc), "exp-row-peek")[0];
  assert.ok(peekButton);
  await click(peekButton);
  await settle();
  await settle();
  assert.equal(harness.app.state.peekOpen, true);
  const peek = allElements(
    doc.getElementById("peek-region"),
    (node) => node.classList && node.classList.contains("exp-peek")
  )[0];
  assert.ok(peek);
  keydown(doc, peek, "KeyE", { key: "e" });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "editor");
  const editor = inlineEditorFor(doc, "peek");
  assert.ok(editor);
  assert.ok(allText(peek).includes("Paged task"));
  const input = doc.getElementById("edit-title");
  assert.equal(doc.activeElement, input);
  typeInto(doc, input, "Peek renamed");
  const enter = keydown(doc, input, "Enter", { key: "Enter" });
  assert.equal(enter.defaultPrevented, true);
  await settle();
  await settle();
  await settle();
  const preview = harness.server.state.calls.find((call) => call.method === "command.preview");
  const apply = harness.server.state.calls.find((call) => call.method === "node.edit_title");
  assert.equal(preview.params.params.expected_revision, "file-rev-paged-1");
  assert.equal(apply.params.expected_revision, "file-rev-paged-1");
  assert.equal(apply.params.title, "Peek renamed");
  assert.equal(harness.app.state.peekOpen, true);
  assert.equal(inlineEditorFor(doc, "peek"), null);
  assert.ok(allText(doc.getElementById("peek-region")).includes("Peek renamed"));
  assert.ok(allText(view).includes("Peek renamed"));
  assert.ok(doc.activeElement.classList.contains("exp-peek-title"));
  assert.match(doc.getElementById("edit-status").textContent, /file-rev-paged-2/);
  assert.equal(doc.getElementById("title-feedback").hidden, false);
  assert.match(doc.getElementById("title-feedback").textContent, /file-rev-paged-2/);
});

test("paged detail inline editor uses the detail model revision, refreshes through node.detail and restores title focus", async () => {
  const harness = await setupPagedEditing();
  const doc = harness.doc;
  await harness.app.navigate("/tasks/task-paged");
  await settle();
  await settle();
  const view = doc.getElementById("view");
  assert.ok(allText(view).includes("Paged task"));
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "editor");
  const editor = inlineEditorFor(doc, "detail");
  assert.ok(editor);
  assert.ok(byClass(view, "exp-detail-title").length === 1);
  const input = doc.getElementById("edit-title");
  assert.equal(doc.activeElement, input);
  typeInto(doc, input, "Detail renamed");
  const enter = keydown(doc, input, "Enter", { key: "Enter" });
  assert.equal(enter.defaultPrevented, true);
  await settle();
  await settle();
  await settle();
  const apply = harness.server.state.calls.find((call) => call.method === "node.edit_title");
  assert.equal(apply.params.expected_revision, "file-rev-paged-1");
  assert.equal(apply.params.title, "Detail renamed");
  assert.equal(inlineEditorFor(doc, "detail"), null);
  assert.ok(allText(view).includes("Detail renamed"));
  assert.ok(doc.activeElement.classList.contains("exp-detail-title"));
  assert.match(doc.getElementById("edit-status").textContent, /file-rev-paged-2/);
  assert.equal(doc.getElementById("title-feedback").hidden, false);
  assert.match(doc.getElementById("title-feedback").textContent, /file-rev-paged-2/);
});

test("paged stale commit keeps the draft, Reload latest refreshes the view, and explicit resubmit uses the refreshed revision", async () => {
  const harness = await setupPagedEditing({ storage: memoryStorage() });
  const doc = harness.doc;
  const view = doc.getElementById("view");
  const rowOpen = byClass(rowForPaged(doc), "node")[0];
  await click(rowOpen);
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  const input = doc.getElementById("edit-title");
  typeInto(doc, input, "Paged draft");
  input.setSelectionRange(2, 6, "forward");
  harness.server.state.pagedNode = {
    ...harness.server.state.pagedNode,
    title: "Paged external",
  };
  harness.server.state.writes = 1;
  keydown(doc, input, "Enter", { key: "Enter" });
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(harness.app.state.commandFeedback.phase, "stale");
  assert.equal(input.value, "Paged draft");
  assert.equal(input.readOnly, true);
  assert.equal(doc.getElementById("edit-status").textContent, "This file changed. Your draft is here.");
  const reload = byClass(view, "exp-inline-title-reload")[0];
  assert.ok(reload);
  assert.equal(reload.hidden, false);
  await click(reload);
  await settle();
  await settle();
  assert.equal(harness.app.state.stale, false);
  assert.equal(input.value, "Paged draft");
  assert.equal(input.readOnly, false);
  assert.equal(input.disabled, false);
  assert.equal(doc.activeElement, input);
  assert.equal(input.selectionStart, 2);
  assert.equal(input.selectionEnd, 6);
  assert.ok(allText(view).includes("Paged external"));
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  keydown(doc, input, "Enter", { key: "Enter", metaKey: true });
  await settle();
  await settle();
  await settle();
  const apply = harness.client.sent.filter((entry) => entry.method === "node.edit_title");
  assert.equal(apply.length, 1);
  assert.equal(apply[0].params.expected_revision, "file-rev-paged-2");
  assert.equal(apply[0].params.title, "Paged draft");
  assert.ok(allText(view).includes("Paged draft"));
  assert.match(doc.getElementById("edit-status").textContent, /file-rev-paged-3/);
});

test("paged explicit reload reconciles transport and uncertain save outcomes so a new save is allowed", async () => {
  for (const [name, failure] of [
    ["transport drop", { method: "node.edit_title", transport: true, message: "connection reset" }],
    [
      "uncertain rpc",
      {
        method: "node.edit_title",
        code: -32007,
        message: "mutation is incomplete or outcome is unknown",
      },
    ],
  ]) {
    const harness = await setupPagedEditing({ failures: [failure] });
    const doc = harness.doc;
    const view = doc.getElementById("view");
    const rowOpen = byClass(rowForPaged(doc), "node")[0];
    await click(rowOpen);
    await settle();
    keydown(doc, view, "KeyE", { key: "e" });
    await settle();
    const input = doc.getElementById("edit-title");
    typeInto(doc, input, "Uncertain paged title");
    keydown(doc, input, "Enter", { key: "Enter" });
    await settle();
    await settle();
    assert.equal(harness.app.state.commandFeedback.phase, "uncertain", name);
    assert.equal(harness.app.state.stale, true, name);
    assert.equal(doc.getElementById("stale").hidden, false, name);
    assert.equal(countSent(harness.client, "node.edit_title"), 1, name);
    assert.equal(harness.server.state.writes, 0, name);

    const reloaded = await harness.app.reloadCurrentRoute();
    await settle();
    assert.equal(reloaded, true, name);
    assert.equal(harness.app.state.stale, false, name);
    assert.equal(doc.getElementById("stale").hidden, true, name);
    assert.equal(doc.getElementById("status").textContent, "Connected", name);

    typeInto(doc, input, "Recovered paged title");
    keydown(doc, input, "Enter", { key: "Enter", metaKey: true });
    await settle();
    await settle();
    await settle();
    assert.equal(countSent(harness.client, "node.edit_title"), 2, name);
    assert.equal(harness.server.state.writes, 1, name);
    assert.equal(harness.server.state.pagedNode.title, "Recovered paged title", name);
    assert.equal(harness.app.state.commandFeedback.phase, "confirmed", name);
    assert.ok(allText(view).includes("Recovered paged title"), name);
  }
});

test("paged reconnect after a successful initial load reconciles an uncertain save", async () => {
  const harness = await setupPagedEditing({
    failures: [
      {
        method: "node.edit_title",
        code: -32007,
        message: "mutation is incomplete or outcome is unknown",
      },
    ],
  });
  const doc = harness.doc;
  const view = doc.getElementById("view");
  await click(byClass(rowForPaged(doc), "node")[0]);
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  const input = doc.getElementById("edit-title");
  typeInto(doc, input, "Uncertain paged title");
  keydown(doc, input, "Enter", { key: "Enter" });
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "uncertain");
  assert.equal(harness.app.state.stale, true);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  keydown(doc, input, "Escape", { key: "Escape" });
  await settle();

  await click(doc.getElementById("connect"));
  await settle();
  assert.equal(harness.app.state.mode, "paged");
  assert.equal(harness.app.state.stale, false);
  assert.equal(doc.getElementById("status").textContent, "Connected");

  await click(byClass(rowForPaged(doc), "node")[0]);
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  typeInto(doc, doc.getElementById("edit-title"), "Recovered paged title");
  keydown(doc, doc.getElementById("edit-title"), "Enter", { key: "Enter", metaKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.edit_title"), 2);
  assert.equal(harness.server.state.writes, 1);
  assert.equal(harness.server.state.pagedNode.title, "Recovered paged title");
  assert.equal(harness.app.state.commandFeedback.phase, "confirmed");
  assert.ok(allText(view).includes("Recovered paged title"));
});

test("failed paged reload keeps the uncertain save locked for transport and route errors", async () => {
  for (const [name, failure] of [
    ["transport drop", { method: "view.query", transport: true, message: "connection reset" }],
    [
      "route error",
      { method: "view.query", code: -32006, message: "vault unavailable" },
    ],
  ]) {
    const harness = await setupPagedEditing({
      failures: [
        {
          method: "node.edit_title",
          code: -32007,
          message: "mutation is incomplete or outcome is unknown",
        },
      ],
    });
    const doc = harness.doc;
    const view = doc.getElementById("view");
    await click(byClass(rowForPaged(doc), "node")[0]);
    await settle();
    keydown(doc, view, "KeyE", { key: "e" });
    await settle();
    const input = doc.getElementById("edit-title");
    typeInto(doc, input, "Uncertain paged title");
    keydown(doc, input, "Enter", { key: "Enter" });
    await settle();
    await settle();
    assert.equal(harness.app.state.commandFeedback.phase, "uncertain", name);

    harness.client.failures.push(failure);
    const reloaded = await harness.app.reloadCurrentRoute();
    await settle();
    assert.equal(failure.used, true, name);
    assert.equal(reloaded, false, name);
    assert.equal(harness.app.state.stale, true, name);
    assert.equal(doc.getElementById("stale").hidden, false, name);

    harness.app.state.connected = true;
    harness.app.state.stale = false;
    const blocked = await harness.app.saveTitle();
    assert.equal(blocked.kind, "blocked", name);
    assert.equal(countSent(harness.client, "node.edit_title"), 1, name);
  }
});

test("active-editor reconnect preserves stale and keeps the uncertain save locked", async () => {
  const harness = await setupPagedEditing({
    failures: [
      {
        method: "node.edit_title",
        code: -32007,
        message: "mutation is incomplete or outcome is unknown",
      },
    ],
  });
  const doc = harness.doc;
  const view = doc.getElementById("view");
  await click(byClass(rowForPaged(doc), "node")[0]);
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  const input = doc.getElementById("edit-title");
  typeInto(doc, input, "Uncertain paged title");
  keydown(doc, input, "Enter", { key: "Enter" });
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "uncertain");
  const staleText = doc.getElementById("stale").textContent;

  await click(doc.getElementById("connect"));
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "editor");
  assert.equal(harness.app.state.connected, true);
  assert.equal(harness.app.state.stale, true);
  assert.equal(doc.getElementById("stale").hidden, false);
  assert.equal(doc.getElementById("stale").textContent, staleText);
  assert.equal(input.readOnly, true);
  const editorStatus = byClass(inlineEditorFor(doc, "row"), "exp-inline-title-status")[0];
  assert.ok(editorStatus);
  assert.match(editorStatus.textContent, /couldn’t confirm|stale|Reload/i);

  harness.app.state.stale = false;
  const blocked = await harness.app.saveTitle();
  assert.equal(blocked.kind, "blocked");
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
});

test("route-error paged reconnect preserves stale and keeps the uncertain save locked", async () => {
  const harness = await setupPagedEditing({
    failures: [
      {
        method: "node.edit_title",
        code: -32007,
        message: "mutation is incomplete or outcome is unknown",
      },
    ],
  });
  const doc = harness.doc;
  const view = doc.getElementById("view");
  await click(byClass(rowForPaged(doc), "node")[0]);
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  const input = doc.getElementById("edit-title");
  typeInto(doc, input, "Uncertain paged title");
  keydown(doc, input, "Enter", { key: "Enter" });
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "uncertain");
  const staleText = doc.getElementById("stale").textContent;
  keydown(doc, input, "Escape", { key: "Escape" });
  await settle();

  harness.client.failures.push({
    method: "view.query",
    code: -32006,
    message: "vault unavailable",
  });
  await click(doc.getElementById("connect"));
  await settle();
  assert.equal(harness.app.state.mode, "paged");
  assert.equal(harness.app.state.connected, true);
  assert.equal(harness.app.state.stale, true);
  assert.equal(doc.getElementById("stale").hidden, false);
  assert.equal(doc.getElementById("stale").textContent, staleText);
  assert.ok(harness.app.state.viewError);

  harness.app.state.stale = false;
  await harness.app.navigate("/tasks");
  await settle();
  await click(byClass(rowForPaged(doc), "node")[0]);
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  typeInto(doc, doc.getElementById("edit-title"), "Another paged title");
  const blocked = await harness.app.saveTitle();
  assert.equal(blocked.kind, "blocked");
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
});

test("diagnostics failure on paged reconnect preserves stale and keeps the uncertain save locked", async () => {
  const harness = await setupPagedEditing({
    failures: [
      {
        method: "node.edit_title",
        code: -32007,
        message: "mutation is incomplete or outcome is unknown",
      },
    ],
  });
  const doc = harness.doc;
  const view = doc.getElementById("view");
  await click(byClass(rowForPaged(doc), "node")[0]);
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  const input = doc.getElementById("edit-title");
  typeInto(doc, input, "Uncertain paged title");
  keydown(doc, input, "Enter", { key: "Enter" });
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "uncertain");
  const staleText = doc.getElementById("stale").textContent;
  keydown(doc, input, "Escape", { key: "Escape" });
  await settle();

  harness.client.failures.push({
    method: "diagnostics.list",
    code: -32006,
    message: "diagnostics unavailable",
  });
  await click(doc.getElementById("connect"));
  await settle();
  assert.equal(harness.app.state.connected, true);
  assert.equal(harness.app.state.stale, true);
  assert.equal(doc.getElementById("stale").hidden, false);
  assert.equal(doc.getElementById("stale").textContent, staleText);

  harness.app.state.stale = false;
  await click(byClass(rowForPaged(doc), "node")[0]);
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  typeInto(doc, doc.getElementById("edit-title"), "Another paged title");
  const blocked = await harness.app.saveTitle();
  assert.equal(blocked.kind, "blocked");
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
});

test("paged drafts hydrate and recover from device storage by revision and reject stale revisions", async () => {
  const storage = memoryStorage();
  const server = createServer(makeSnapshot(), {
    paged: true,
    pagedNode: pagedTaskNode(),
  });
  const first = setup(server, { pathname: "/tasks", storage });
  await connect(first);
  const firstRow = rowForPaged(first.doc);
  await click(byClass(firstRow, "node")[0]);
  await settle();
  const input = first.doc.getElementById("edit-title");
  keydown(first.doc, first.doc.getElementById("view"), "KeyE", { key: "e" });
  typeInto(first.doc, input, "Stored paged draft");
  first.clock.advance(300);
  const stored = JSON.parse(storage.getItem("exponential.web.drafts.vault-paged"));
  assert.equal(stored.drafts[0].content, "Stored paged draft");
  assert.deepEqual(stored.drafts[0].base_revisions, {
    "paged.org": "file-rev-paged-1",
  });

  const restarted = setup(server, { pathname: "/tasks", storage });
  await connect(restarted);
  assert.equal(restarted.doc.getElementById("drafts-section").hidden, false);
  assert.match(allText(restarted.doc.getElementById("drafts-list")), /Stored paged draft/);
  const recover = draftButton(restarted.doc, "recover");
  assert.ok(recover);
  await click(recover);
  await settle();
  const editor = inlineEditorFor(restarted.doc, "row");
  assert.ok(editor);
  assert.equal(restarted.doc.getElementById("edit-title").value, "Stored paged draft");
  assert.match(restarted.doc.getElementById("edit-status").textContent, /Recovered local draft/);
  assert.equal(countSent(restarted.client, "node.edit_title"), 0);

  server.state.pagedNode = { ...server.state.pagedNode, title: "After external" };
  server.state.writes = 1;
  const stale = setup(server, { pathname: "/tasks", storage });
  await connect(stale);
  const staleItem = allElements(
    stale.doc.getElementById("drafts-list"),
    (element) => element.getAttribute && element.getAttribute("data-draft-stale") === "true"
  )[0];
  assert.ok(staleItem);
  assert.equal(draftButton(stale.doc, "recover"), undefined);
  assert.ok(draftButton(stale.doc, "compare"));
});

test("selection clicks on another row or checkbox are blocked while inline editing and commit targets the captured node", async () => {
  const snapshot = makeSnapshot();
  const second = {
    ...snapshot.nodes[0],
    id: "task-2",
    exp_key: "T-2",
    title: "Beta task",
    line: 4,
    byte_start: 30,
    byte_end: 40,
    priority: null,
    tags: [],
  };
  snapshot.nodes.push(second);
  snapshot.views = snapshot.views.map((entry) => {
    if (entry.id === "outline") return { ...entry, sections: [{ label: "TODO.org", items: [0, 1] }] };
    if (entry.id === "board") return { ...entry, sections: [{ label: "TO DO", items: [0, 1] }] };
    return entry;
  });
  const server = createServer(snapshot);
  const harness = setup(server);
  await connect(harness);
  const tab = Array.from(harness.doc.getElementById("tabs").children).find((button) => button.textContent === "Outline");
  await click(tab);
  const view = harness.doc.getElementById("view");
  const rows = byClass(view, "exp-row");
  await click(byClass(rows[0], "node")[0]);
  await settle();
  keydown(harness.doc, view, "KeyE", { key: "e" });
  const input = harness.doc.getElementById("edit-title");
  typeInto(harness.doc, input, "Captured draft");
  const originalSelected = harness.app.state.selectedKey;
  const otherRow = byClass(view, "exp-row")[1];
  await click(byClass(otherRow, "node")[0]);
  await settle();
  assert.equal(harness.app.state.selectedKey, originalSelected);
  assert.equal(harness.app.state.selectedKey.includes("TODO.org"), true);
  assert.equal(input.value, "Captured draft");
  assert.ok(inlineEditorFor(harness.doc, "row"));
  assert.match(harness.doc.getElementById("announcer").textContent, /Finish or cancel title editing/);
  const otherCheckbox = byClass(otherRow, "exp-row-checkbox")[0];
  await click(otherCheckbox);
  await settle();
  assert.deepEqual(harness.app.state.selectedKeys, []);
  assert.equal(harness.app.state.selectedKey, originalSelected);
  assert.equal(input.value, "Captured draft");
  keydown(harness.doc, input, "Escape", { key: "Escape" });
  await settle();
  assert.equal(inlineEditorFor(harness.doc, "row"), null);
  assert.equal(harness.app.engine.getLayers().length, 0);
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 0);

  // Reopen and commit; the captured target id is task-1 even though other rows were clicked.
  keydown(harness.doc, view, "KeyE", { key: "e" });
  const reopenInput = harness.doc.getElementById("edit-title");
  typeInto(harness.doc, reopenInput, "Captured commit");
  keydown(harness.doc, reopenInput, "Enter", { key: "Enter" });
  await settle();
  await settle();
  const apply = server.state.calls.find((call) => call.method === "node.edit_title");
  assert.equal(apply.params.id, "task-1");
  assert.equal(apply.params.title, "Captured commit");
  assert.equal(server.state.snapshot.nodes[0].title, "Captured commit");
  assert.equal(server.state.snapshot.nodes[1].title, "Beta task");
});

test("checking the edited paged row is blocked while editing and cannot retarget the commit", async () => {
  const harness = await setupPagedEditing();
  const doc = harness.doc;
  const row = rowForPaged(doc);
  await click(byClass(row, "node")[0]);
  await settle();
  keydown(doc, doc.getElementById("view"), "KeyE", { key: "e" });
  const input = doc.getElementById("edit-title");
  typeInto(doc, input, "Paged captured");
  const checkbox = byClass(rowForPaged(doc), "exp-row-checkbox")[0];
  await click(checkbox);
  await settle();
  assert.deepEqual(harness.app.state.selectedKeys, []);
  assert.equal(input.value, "Paged captured");
  assert.ok(inlineEditorFor(doc, "row"));
  keydown(doc, input, "Enter", { key: "Enter" });
  await settle();
  await settle();
  await settle();
  const apply = harness.server.state.calls.find((call) => call.method === "node.edit_title");
  assert.equal(apply.params.id, "task-paged");
  assert.equal(apply.params.title, "Paged captured");
});

test("Esc is ignored while a save is pending or awaiting refresh and cannot cancel a write", async () => {
  const server = createServer(makeSnapshot());
  const gates = [];
  const harness = setup(server, { gates });
  await connect(harness);
  await selectOutlineTask(harness);
  const view = harness.doc.getElementById("view");
  keydown(harness.doc, view, "KeyE", { key: "e" });
  const input = harness.doc.getElementById("edit-title");
  typeInto(harness.doc, input, "Beta");
  const previewGate = createGate("command.preview", "before");
  const applyGate = createGate("node.edit_title", "after");
  const refreshGate = createGate("vault.snapshot", "before");
  gates.push(previewGate, applyGate, refreshGate);
  keydown(harness.doc, input, "Enter", { key: "Enter" });
  await previewGate.entered;
  const pendingEsc = keydown(harness.doc, input, "Escape", { key: "Escape" });
  assert.equal(pendingEsc.defaultPrevented, true);
  assert.equal(harness.app.engine.topLayer().kind, "editor");
  assert.ok(inlineEditorFor(harness.doc, "row"));
  assert.equal(input.value, "Beta");
  assert.equal(harness.doc.getElementById("announcer").textContent.includes("Edit cancelled"), false);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  const blockedCancel = await harness.app.executeCommand(
    "editor.cancel",
    { kind: "editor", ids: ["task-1"], count: 1 },
    { source: "key", args: {} }
  );
  assert.equal(blockedCancel.kind, "save-in-progress");
  assert.ok(inlineEditorFor(harness.doc, "row"));

  previewGate.release();
  await applyGate.entered;
  applyGate.release();
  await refreshGate.entered;
  assert.equal(harness.app.state.commandFeedback.phase, "acknowledged");
  const awaitingEsc = keydown(harness.doc, input, "Escape", { key: "Escape" });
  assert.equal(awaitingEsc.defaultPrevented, true);
  assert.ok(inlineEditorFor(harness.doc, "row"));
  assert.equal(harness.doc.getElementById("announcer").textContent.includes("Edit cancelled"), false);
  refreshGate.release();
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "confirmed");
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "Beta");
  assert.ok(allText(view).includes("Beta"));
  assert.equal(harness.doc.getElementById("announcer").textContent, "Saved.");
});

test("failed preview preserves inline focus without disabling the field and retries explicitly", async () => {
  const server = createServer(makeSnapshot());
  const harness = setup(server);
  await connect(harness);
  await selectOutlineTask(harness);
  const view = harness.doc.getElementById("view");
  keydown(harness.doc, view, "KeyE", { key: "e" });
  const input = harness.doc.getElementById("edit-title");
  typeInto(harness.doc, input, "Beta");
  server.state.previewError = { code: -32602, message: "invalid title preview" };
  keydown(harness.doc, input, "Enter", { key: "Enter" });
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "failed");
  assert.equal(input.disabled, false);
  assert.equal(input.readOnly, false);
  assert.equal(harness.doc.activeElement, input);
  assert.equal(input.value, "Beta");
  assert.ok(inlineEditorFor(harness.doc, "row"));
  assert.match(harness.doc.getElementById("edit-status").textContent, /Save refused: invalid title preview/);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  server.state.previewError = null;
  keydown(harness.doc, input, "Enter", { key: "Enter", metaKey: true });
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "confirmed");
  assert.ok(allText(view).includes("Beta"));
  assert.equal(harness.doc.getElementById("announcer").textContent, "Saved.");
});

test("read-only refresh closes the live inline editor and direct commit refuses without RPC", async () => {
  const server = createServer(makeSnapshot());
  const harness = setup(server);
  await connect(harness);
  await selectOutlineTask(harness);
  const view = harness.doc.getElementById("view");
  keydown(harness.doc, view, "KeyE", { key: "e" });
  const input = harness.doc.getElementById("edit-title");
  typeInto(harness.doc, input, "Draft before read-only");
  server.state.snapshot = makeSnapshot({ editing: false });
  await harness.app.reloadVault();
  await settle();
  assert.equal(harness.app.state.inlineEditor, null);
  assert.equal(inlineEditorFor(harness.doc, "row"), null);
  assert.equal(harness.app.engine.getLayers().length, 0);
  assert.equal(input.disabled, true);
  assert.match(harness.doc.getElementById("announcer").textContent, /read-only/i);
  const before = harness.client.sent.length;
  await harness.app.executeCommand(
    "node.edit_title",
    { kind: "nodes", ids: ["task-1"], count: 1 },
    { source: "key", args: { action: "commit" } }
  );
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(server.state.writes, 0);

  const raced = setup(createServer(makeSnapshot()));
  await connect(raced);
  await selectOutlineTask(raced);
  keydown(raced.doc, raced.doc.getElementById("view"), "KeyE", { key: "e" });
  const racedInput = raced.doc.getElementById("edit-title");
  typeInto(raced.doc, racedInput, "Race draft");
  raced.app.state.snapshot.editing = false;
  const refused = await raced.app.executeCommand(
    "node.edit_title",
    { kind: "nodes", ids: ["task-1"], count: 1 },
    { source: "key", args: { action: "commit" } }
  );
  assert.equal(refused, undefined);
  assert.equal(raced.app.state.inlineEditor, null);
  assert.equal(countSent(raced.client, "command.preview"), 0);
  assert.equal(countSent(raced.client, "node.edit_title"), 0);
  assert.match(raced.doc.getElementById("announcer").textContent, /read-only/i);
});

test("Peek close, scrim, Open, toolbar toggle and peek.close command are blocked while editing a paged Peek title", async () => {
  const harness = await setupPagedEditing({ innerWidth: 900 });
  const doc = harness.doc;
  const peekButton = byClass(rowForPaged(doc), "exp-row-peek")[0];
  await click(peekButton);
  await settle();
  await settle();
  assert.equal(harness.app.state.peekOpen, true);
  const peek = allElements(
    doc.getElementById("peek-region"),
    (node) => node.classList && node.classList.contains("exp-peek")
  )[0];
  assert.ok(peek);
  keydown(doc, peek, "KeyE", { key: "e" });
  await settle();
  const input = doc.getElementById("edit-title");
  typeInto(doc, input, "Peek draft");
  const assertPeekEditing = (label) => {
    assert.equal(harness.app.state.peekOpen, true, label);
    assert.ok(harness.app.state.inlineEditor, label);
    assert.equal(harness.app.state.inlineEditor.surface, "peek", label);
    assert.equal(harness.app.engine.topLayer().kind, "editor", label);
    assert.ok(
      harness.app.engine.getLayers().some((layer) => layer.kind === "peek"),
      label
    );
    const editor = inlineEditorFor(doc, "peek");
    assert.ok(editor, label);
    assert.ok(
      allElements(doc.getElementById("peek-region"), (node) => node === editor).length === 1,
      label
    );
    assert.equal(input.value, "Peek draft", label);
    assert.equal(doc.activeElement, input, label);
    assert.match(doc.getElementById("announcer").textContent, /Finish or cancel title editing/, label);
  };

  const close = allElements(
    doc.getElementById("peek-region"),
    (node) => node.classList && node.classList.contains("exp-peek-close")
  )[0];
  assert.ok(close);
  await click(close);
  await settle();
  assertPeekEditing("close button");

  const scrim = allElements(
    doc.getElementById("peek-region"),
    (node) => node.classList && node.classList.contains("exp-scrim")
  )[0];
  assert.ok(scrim);
  await click(scrim);
  await settle();
  assertPeekEditing("narrow scrim");

  const open = allElements(
    doc.getElementById("peek-region"),
    (node) => node.classList && node.classList.contains("exp-peek-open")
  )[0];
  assert.ok(open);
  await click(open);
  await settle();
  assert.equal(harness.app.state.route.path, "/tasks");
  assert.equal(harness.app.state.detail, null);
  assertPeekEditing("Open button");

  await click(doc.getElementById("peek-toggle"));
  await settle();
  assertPeekEditing("toolbar toggle");

  await harness.app.executeCommand(
    "peek.close",
    { kind: "layer", ids: [], count: 1 },
    { source: "palette", args: {} }
  );
  await settle();
  assertPeekEditing("peek.close command");

  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
});

test("popstate route changes are blocked and restore the previous URL while editing paged detail or Peek", async () => {
  const detailRun = await setupPagedEditing();
  await detailRun.app.navigate("/tasks/task-paged");
  await settle();
  await settle();
  const detailView = detailRun.doc.getElementById("view");
  keydown(detailRun.doc, detailView, "KeyE", { key: "e" });
  await settle();
  const detailInput = detailRun.doc.getElementById("edit-title");
  typeInto(detailRun.doc, detailInput, "Detail popstate draft");
  assert.equal(detailRun.app.state.route.path, "/tasks/task-paged");
  detailRun.win.history.replaceState(null, "", "/tasks");
  fire(detailRun.win, "popstate");
  await settle();
  assert.equal(detailRun.app.state.route.path, "/tasks/task-paged");
  assert.equal(detailRun.win.location.pathname, "/tasks/task-paged");
  assert.ok(detailRun.app.state.detail);
  assert.ok(detailRun.app.state.inlineEditor);
  assert.equal(detailRun.app.state.inlineEditor.surface, "detail");
  assert.equal(detailRun.app.engine.topLayer().kind, "editor");
  assert.equal(detailInput.value, "Detail popstate draft");
  assert.ok(inlineEditorFor(detailRun.doc, "detail"));
  assert.match(detailRun.doc.getElementById("announcer").textContent, /Finish or cancel title editing/);
  assert.equal(countSent(detailRun.client, "node.edit_title"), 0);

  const peekRun = await setupPagedEditing();
  const peekButton = byClass(rowForPaged(peekRun.doc), "exp-row-peek")[0];
  await click(peekButton);
  await settle();
  await settle();
  const peek = allElements(
    peekRun.doc.getElementById("peek-region"),
    (node) => node.classList && node.classList.contains("exp-peek")
  )[0];
  keydown(peekRun.doc, peek, "KeyE", { key: "e" });
  await settle();
  const peekInput = peekRun.doc.getElementById("edit-title");
  typeInto(peekRun.doc, peekInput, "Peek popstate draft");
  assert.equal(peekRun.app.state.route.path, "/tasks");
  peekRun.win.history.replaceState(null, "", "/board");
  fire(peekRun.win, "popstate");
  await settle();
  assert.equal(peekRun.app.state.route.path, "/tasks");
  assert.equal(peekRun.win.location.pathname, "/tasks");
  assert.equal(peekRun.app.state.peekOpen, true);
  assert.ok(peekRun.app.state.inlineEditor);
  assert.equal(peekRun.app.state.inlineEditor.surface, "peek");
  assert.equal(peekRun.app.engine.topLayer().kind, "editor");
  assert.equal(peekInput.value, "Peek popstate draft");
  assert.ok(inlineEditorFor(peekRun.doc, "peek"));
  assert.match(peekRun.doc.getElementById("announcer").textContent, /Finish or cancel title editing/);
  assert.equal(countSent(peekRun.client, "node.edit_title"), 0);
});

test("confirmed paged title feedback clears on navigation, reload and stale transitions", async () => {
  const harness = await setupPagedEditing();
  const doc = harness.doc;
  const view = doc.getElementById("view");
  const confirmCard = async (label) => {
    const card = byClass(doc.getElementById("view"), "exp-board-card")[0] || byClass(doc.getElementById("view"), "node")[0];
    assert.ok(card, label);
    await click(card);
    await settle();
    keydown(doc, doc.getElementById("view"), "KeyE", { key: "e" });
    await settle();
    const input = doc.getElementById("edit-title");
    typeInto(doc, input, label);
    keydown(doc, input, "Enter", { key: "Enter" });
    await settle();
    await settle();
    await settle();
    assert.equal(doc.getElementById("title-feedback").hidden, false, label);
    assert.match(doc.getElementById("title-feedback").textContent, /File revision file-rev-paged-/);
  };

  await confirmCard("First clear");
  assert.equal(doc.getElementById("title-feedback").hidden, false);
  await harness.app.navigate("/board");
  await settle();
  assert.equal(harness.app.state.route.path, "/board");
  assert.equal(doc.getElementById("title-feedback").hidden, true);
  assert.equal(doc.getElementById("title-feedback").textContent, "");

  await confirmCard("Second clear");
  assert.equal(doc.getElementById("title-feedback").hidden, false);
  await harness.app.reloadVault();
  await settle();
  assert.equal(doc.getElementById("title-feedback").hidden, true);

  await confirmCard("Third clear");
  assert.equal(doc.getElementById("title-feedback").hidden, false);
  harness.server.state.writes += 1;
  await harness.app.checkConnection();
  await settle();
  assert.equal(harness.app.state.stale, true);
  assert.equal(doc.getElementById("title-feedback").hidden, true);
});

test("title save trims outer whitespace and rejects control characters before preview or apply", async () => {
  const harness = await setupPagedEditing();
  const doc = harness.doc;
  const view = doc.getElementById("view");
  await click(byClass(rowForPaged(doc), "node")[0]);
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  const input = doc.getElementById("edit-title");
  typeInto(doc, input, "  Trimmed paged title  ");
  const outcome = await harness.app.saveTitle();
  await settle();
  assert.equal(outcome.kind, "confirmed");
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  const apply = harness.client.sent.find((entry) => entry.method === "node.edit_title");
  assert.equal(preview.params.params.title, "Trimmed paged title");
  assert.equal(apply.params.title, "Trimmed paged title");
  assert.equal(harness.server.state.pagedNode.title, "Trimmed paged title");
  assert.equal(input.value, "Trimmed paged title");

  const control = await setupPagedEditing();
  const controlDoc = control.doc;
  await click(byClass(rowForPaged(controlDoc), "node")[0]);
  await settle();
  keydown(controlDoc, controlDoc.getElementById("view"), "KeyE", { key: "e" });
  await settle();
  const controlInput = controlDoc.getElementById("edit-title");
  typeInto(controlDoc, controlInput, "Bad\u0007title");
  await control.app.saveTitle();
  await settle();
  assert.equal(countSent(control.client, "command.preview"), 0);
  assert.equal(countSent(control.client, "node.edit_title"), 0);
  assert.equal(control.server.state.writes, 0);
  assert.match(
    byClass(inlineEditorFor(controlDoc, "row"), "exp-inline-title-status")[0].textContent,
    /control characters/
  );
  typeInto(controlDoc, controlInput, "   ");
  await control.app.saveTitle();
  await settle();
  assert.equal(countSent(control.client, "command.preview"), 0);
  assert.equal(countSent(control.client, "node.edit_title"), 0);
  assert.equal(control.server.state.writes, 0);
  assert.match(
    byClass(inlineEditorFor(controlDoc, "row"), "exp-inline-title-status")[0].textContent,
    /must not be blank/
  );
});

test("paged off-view drafts offer Open task, hydrate after node.detail verification and recover", async () => {
  const storage = memoryStorage();
  const first = await setupPagedEditing({ storage });
  const firstDoc = first.doc;
  await click(byClass(rowForPaged(firstDoc), "node")[0]);
  await settle();
  keydown(firstDoc, firstDoc.getElementById("view"), "KeyE", { key: "e" });
  await settle();
  typeInto(firstDoc, firstDoc.getElementById("edit-title"), "Off-view draft");
  first.clock.advance(300);
  assert.ok(storage.getItem("exponential.web.drafts.vault-paged"));

  const harness = await setupPagedEditing({ storage, pathname: "/settings" });
  const doc = harness.doc;
  assert.equal(harness.app.state.workspace, null);
  assert.equal(harness.app.state.localDrafts.size, 0);
  const item = () =>
    allElements(
      doc.getElementById("drafts-list"),
      (element) =>
        element.getAttribute &&
        element.getAttribute("data-draft-id") === "edit:task-paged:title"
    )[0];
  assert.ok(item());
  assert.equal(item().getAttribute("data-draft-status"), "off-view");
  assert.equal(item().getAttribute("data-draft-stale"), "false");
  assert.match(allText(item()), /Task not in the current view/);
  assert.ok(draftButton(doc, "open-task"));
  assert.equal(draftButton(doc, "compare"), undefined);
  assert.equal(draftButton(doc, "recover"), undefined);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);

  const detailCalls = countSent(harness.client, "node.detail");
  await click(draftButton(doc, "open-task"));
  await settle();
  await settle();
  assert.equal(harness.app.state.route.kind, "detail");
  assert.equal(harness.app.state.detail.model.node.id, "task-paged");
  assert.equal(countSent(harness.client, "node.detail"), detailCalls + 1);
  assert.equal(item().getAttribute("data-draft-status"), "current");
  assert.equal(item().getAttribute("data-draft-stale"), "false");
  assert.match(allText(item()), /Draft saved locally/);
  assert.ok(draftButton(doc, "recover"));
  assert.equal(draftButton(doc, "open-task"), undefined);
  assert.equal(harness.app.state.localDrafts.get("task-paged"), "Off-view draft");

  await click(draftButton(doc, "recover"));
  await settle();
  assert.equal(doc.getElementById("edit-title").value, "Off-view draft");
  assert.ok(inlineEditorFor(doc, "detail"));
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(harness.server.state.writes, 0);
});

test("paged connection poll preserves a draft typed within the debounce window before marking stale", async () => {
  const storage = memoryStorage();
  const harness = await setupPagedEditing({ storage });
  const doc = harness.doc;
  const view = doc.getElementById("view");
  await click(byClass(rowForPaged(doc), "node")[0]);
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  const input = doc.getElementById("edit-title");
  typeInto(doc, input, "Debounce window draft");
  assert.equal(storage.getItem("exponential.web.drafts.vault-paged"), null);
  harness.server.state.writes = 1;
  await harness.app.checkConnection();
  await settle();
  assert.equal(harness.app.state.stale, true);
  assert.equal(harness.app.state.connected, true);
  assert.equal(doc.getElementById("stale").hidden, false);
  assert.equal(input.value, "Debounce window draft");
  assert.equal(harness.app.state.localDrafts.get("task-paged"), "Debounce window draft");
  const envelope = JSON.parse(storage.getItem("exponential.web.drafts.vault-paged"));
  assert.equal(envelope.drafts.length, 1);
  assert.equal(envelope.drafts[0].content, "Debounce window draft");
  assert.deepEqual(envelope.drafts[0].base_revisions, {
    "paged.org": "file-rev-paged-1",
  });
  assert.equal(harness.server.state.writes, 1);
});

test("acknowledged refresh-failed keeps the written title out of stale drafts and only disconnects on transport errors", async () => {
  for (const [name, failure, expected] of [
    [
      "non-transport rpc",
      { method: "view.query", code: -32602, message: "refresh rejected" },
      {
        connected: true,
        authRequired: false,
        gateHidden: true,
        status: /^Connected — reload failed$/,
      },
    ],
    [
      "transport",
      { method: "view.query", transport: true, message: "network down" },
      {
        connected: false,
        authRequired: false,
        gateHidden: true,
        status: /^Disconnected:/,
      },
    ],
    [
      "http 401",
      { method: "view.query", status: 401, message: "HTTP 401" },
      {
        connected: false,
        authRequired: true,
        gateHidden: false,
        status: /^Disconnected: authentication required$/,
      },
    ],
  ]) {
    const storage = memoryStorage();
    const harness = await setupPagedEditing({ storage });
    const doc = harness.doc;
    const view = doc.getElementById("view");
    await click(byClass(rowForPaged(doc), "node")[0]);
    await settle();
    keydown(doc, view, "KeyE", { key: "e" });
    await settle();
    const input = doc.getElementById("edit-title");
    typeInto(doc, input, "Acknowledged title");
    harness.client.failures.push({ ...failure });
    const outcome = await harness.app.saveTitle();
    await settle();
    await settle();
    assert.equal(outcome.kind, "refresh-failed", name);
    assert.equal(harness.server.state.writes, 1, name);
    assert.equal(harness.app.state.commandFeedback.phase, "refresh-failed", name);
    assert.equal(harness.app.state.commandFeedback.acknowledged, true, name);
    assert.equal(harness.app.state.stale, true, name);
    assert.equal(harness.app.state.localDrafts.has("task-paged"), false, name);
    const raw = storage.getItem("exponential.web.drafts.vault-paged");
    const drafts = raw ? JSON.parse(raw).drafts || [] : [];
    assert.equal(
      drafts.some((draft) => draft.content === "Acknowledged title"),
      false,
      `${name} must not re-store the written title as a stale draft`
    );
    assert.equal(harness.app.state.connected, expected.connected, `${name} connection state`);
    assert.equal(harness.app.state.authRequired, expected.authRequired, `${name} auth state`);
    assert.equal(doc.getElementById("connection-gate").hidden, expected.gateHidden, `${name} gate visibility`);
    assert.match(doc.getElementById("status").textContent, expected.status, name);
    assert.equal(harness.app.state.history.undoCount(), 1, `${name} acknowledged history entry`);
    assert.equal(harness.app.state.localDrafts.has("task-paged"), false, `${name} session draft`);
  }
});

test("inline editor syncs once per input and palette cleanup removes the editor layer by kind", async () => {
  const single = await setupPagedEditing();
  await click(byClass(rowForPaged(single.doc), "node")[0]);
  await settle();
  keydown(single.doc, single.doc.getElementById("view"), "KeyE", { key: "e" });
  await settle();
  const engine = single.app.engine;
  let draftUpdates = 0;
  const originalUpdate = engine.updateTopLayerData.bind(engine);
  engine.updateTopLayerData = (partial) => {
    if (partial && Object.prototype.hasOwnProperty.call(partial, "draft")) draftUpdates += 1;
    return originalUpdate(partial);
  };
  typeInto(single.doc, single.doc.getElementById("edit-title"), "Single sync");
  assert.equal(draftUpdates, 1, "one input event must sync the editor draft once");

  const paletteHarness = await setupPagedEditing();
  const doc = paletteHarness.doc;
  await click(byClass(rowForPaged(doc), "node")[0]);
  await settle();
  keydown(doc, doc.getElementById("view"), "KeyE", { key: "e" });
  await settle();
  const input = doc.getElementById("edit-title");
  input.focus();
  keydown(doc, input, "KeyK", { metaKey: true, key: "k" });
  await settle();
  assert.deepEqual(
    paletteHarness.app.engine.getLayers().map((layer) => layer.kind),
    ["editor", "palette"]
  );
  assert.ok(paletteHarness.app.state.inlineEditor);
  paletteHarness.app.state.capabilities.editing = false;
  await paletteHarness.app.reloadCurrentRoute();
  await settle();
  assert.equal(paletteHarness.app.state.inlineEditor, null);
  const kinds = paletteHarness.app.engine.getLayers().map((layer) => layer.kind);
  assert.equal(kinds.includes("editor"), false, "editor layer beneath palette must not be orphaned");
  assert.deepEqual(kinds, ["palette"]);
});

test("title validation matches daemon C1 control, UTF-8 byte boundary and BOM whitespace parity", async () => {
  const openEditor = async () => {
    const harness = await setupPagedEditing();
    const doc = harness.doc;
    await click(byClass(rowForPaged(doc), "node")[0]);
    await settle();
    keydown(doc, doc.getElementById("view"), "KeyE", { key: "e" });
    await settle();
    return { harness, doc, input: doc.getElementById("edit-title") };
  };

  const c1 = await openEditor();
  typeInto(c1.doc, c1.input, "Bad\u0085title");
  await c1.harness.app.saveTitle();
  await settle();
  assert.equal(countSent(c1.harness.client, "command.preview"), 0);
  assert.equal(countSent(c1.harness.client, "node.edit_title"), 0);
  assert.equal(c1.harness.server.state.writes, 0);
  assert.match(
    byClass(inlineEditorFor(c1.doc, "row"), "exp-inline-title-status")[0].textContent,
    /control characters/
  );

  const exact = await openEditor();
  const title4096 = "é".repeat(2048);
  assert.equal(Buffer.byteLength(title4096, "utf8"), 4096);
  typeInto(exact.doc, exact.input, title4096);
  const accepted = await exact.harness.app.saveTitle();
  await settle();
  assert.equal(accepted.kind, "confirmed");
  assert.equal(countSent(exact.harness.client, "command.preview"), 1);
  assert.equal(countSent(exact.harness.client, "node.edit_title"), 1);
  const acceptedPreview = exact.harness.client.sent.find(
    (entry) => entry.method === "command.preview"
  );
  assert.equal(acceptedPreview.params.params.title, title4096);
  assert.equal(exact.harness.server.state.pagedNode.title, title4096);

  const over = await openEditor();
  const title4097 = "a" + "é".repeat(2048);
  assert.equal(Buffer.byteLength(title4097, "utf8"), 4097);
  typeInto(over.doc, over.input, title4097);
  await over.harness.app.saveTitle();
  await settle();
  assert.equal(countSent(over.harness.client, "command.preview"), 0);
  assert.equal(countSent(over.harness.client, "node.edit_title"), 0);
  assert.equal(over.harness.server.state.writes, 0);
  assert.match(
    byClass(inlineEditorFor(over.doc, "row"), "exp-inline-title-status")[0].textContent,
    /4096 bytes/
  );

  const unicode = await openEditor();
  typeInto(unicode.doc, unicode.input, "  Café ☕  项目  ");
  const unicodeOutcome = await unicode.harness.app.saveTitle();
  await settle();
  assert.equal(unicodeOutcome.kind, "confirmed");
  const unicodePreview = unicode.harness.client.sent.find(
    (entry) => entry.method === "command.preview"
  );
  assert.equal(unicodePreview.params.params.title, "Café ☕  项目");
  assert.equal(unicode.input.value, "Café ☕  项目");
  assert.equal(unicode.harness.server.state.pagedNode.title, "Café ☕  项目");

  const bom = await openEditor();
  typeInto(bom.doc, bom.input, " \ufeffPlan ");
  const bomOutcome = await bom.harness.app.saveTitle();
  await settle();
  assert.equal(bomOutcome.kind, "confirmed");
  const bomPreview = bom.harness.client.sent.find(
    (entry) => entry.method === "command.preview"
  );
  assert.equal(bomPreview.params.params.title, "\ufeffPlan", "BOM is not trimmed by the daemon whitespace set");

  const nel = await openEditor();
  typeInto(nel.doc, nel.input, " \u0085Plan\u0085 ");
  const nelOutcome = await nel.harness.app.saveTitle();
  await settle();
  assert.equal(nelOutcome.kind, "confirmed");
  const nelPreview = nel.harness.client.sent.find(
    (entry) => entry.method === "command.preview"
  );
  assert.equal(nelPreview.params.params.title, "Plan", "Rust whitespace trims edge U+0085");
});

test("missing task detail verification marks an off-view draft stale with Compare", async () => {
  const storage = memoryStorage();
  const first = await setupPagedEditing({ storage });
  await click(byClass(rowForPaged(first.doc), "node")[0]);
  await settle();
  keydown(first.doc, first.doc.getElementById("view"), "KeyE", { key: "e" });
  await settle();
  typeInto(first.doc, first.doc.getElementById("edit-title"), "Missing task draft");
  first.clock.advance(300);

  const harness = await setupPagedEditing({ storage, pathname: "/settings" });
  const doc = harness.doc;
  const item = () =>
    allElements(
      doc.getElementById("drafts-list"),
      (element) =>
        element.getAttribute &&
        element.getAttribute("data-draft-id") === "edit:task-paged:title"
    )[0];
  assert.equal(item().getAttribute("data-draft-status"), "off-view");
  harness.client.failures.push({
    method: "node.detail",
    code: -32009,
    message: "node id not found: task-paged",
    data: { kind: "id", selector: "task-paged" },
  });
  await click(draftButton(doc, "open-task"));
  await settle();
  await settle();
  assert.equal(harness.app.state.route.kind, "detail");
  assert.equal(harness.app.state.detail, null);
  assert.equal(harness.app.state.detailError.title, "Not found");
  assert.equal(harness.app.state.detailMissingIds.has("task-paged"), true);
  assert.equal(harness.app.state.localDrafts.has("task-paged"), false);
  assert.equal(item().getAttribute("data-draft-status"), "stale");
  assert.equal(item().getAttribute("data-draft-stale"), "true");
  assert.match(allText(item()), /Based on an older revision/);
  assert.ok(draftButton(doc, "compare"));
  assert.equal(draftButton(doc, "open-task"), undefined);
  assert.equal(draftButton(doc, "recover"), undefined);
  assert.ok(allText(doc.getElementById("view")).includes("Not found"));
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(harness.server.state.writes, 0);
  await click(draftButton(doc, "compare"));
  assert.equal(doc.getElementById("draft-compare").hidden, false);
  assert.match(allText(doc.getElementById("draft-compare")), /not be applied automatically/);
});
