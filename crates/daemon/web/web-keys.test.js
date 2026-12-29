"use strict";

const assert = require("node:assert/strict");
const { test } = require("./test-helpers/test.js");
const {
  allElements,
  allText,
  byClass,
  click,
  configureWindow,
  createDocument,
  fire,
  press,
} = require("./test-helpers/dom.js");

const { createApp } = require("./test-helpers/client.js");

const {
  createMockServer,
  makeNode,
  makeSnapshot,
} = require("./test-helpers/rpc.js");

function snapshot(title = "Alpha", snapshotRevision = "snap-1") {
  return makeSnapshot({
    snapshotRevision,
    nodes: [
      makeNode({ id: "task-1", title, line: 2, byte_start: 10, byte_end: 20, priority: "A", exp_key: "T-1", tags: ["ops"] }),
      makeNode({ id: "task-2", title: "Beta", line: 5, byte_start: 40, byte_end: 50, level: 2, parent_id: "task-1", priority: "B", exp_key: "T-2", tags: [] }),
      makeNode({ id: "task-3", title: "Gamma", line: 8, byte_start: 70, byte_end: 80, priority: "C", exp_key: "T-3", tags: [] }),
    ],
    views: [
      {
        id: "inbox",
        label: "Inbox",
        query: "kind:task state:INBOX",
        layout: "list",
        sections: [{ label: null, items: [0, 1, 2] }],
      },
      {
        id: "backlog",
        label: "Backlog",
        query: "kind:task archived:false",
        layout: "backlog",
        sections: [{ label: null, items: [0, 1, 2] }],
      },
      {
        id: "outline",
        label: "Outline",
        query: "archived:false",
        layout: "outline",
        sections: [{ label: "TODO.org", items: [0, 1, 2] }],
      },
      {
        id: "list",
        label: "List",
        query: "kind:task archived:false",
        layout: "list",
        sections: [{ label: null, items: [0, 1, 2] }],
      },
      {
        id: "board",
        label: "Board",
        query: "kind:task archived:false",
        layout: "board",
        sections: [
          { label: "TO DO", items: [0] },
          { label: "DONE", items: [1, 2] },
        ],
      },
    ],
  });
}

function createServer() {
  return createMockServer(snapshot(), {
    commands: [
      "node.create",
      "node.set_workflow_state",
      "node.set_parent",
      "node.set_rank",
      "relationship.add",
      "node.edit_title",
      "node.archive",
      "node.delete",
    ],
    capabilities: {
      methods: [
        "system.capabilities",
        "vault.snapshot",
        "mutations.retry_scope",
        "node.create",
        "node.edit_title",
        "history.undo",
      ],
    },
  });
}

async function setup(options = {}) {
  const doc = createDocument();
  const server = createServer();
  const app = createApp({
    document: doc,
    window: configureWindow(doc, { platform: options.platform, retryPrefix: options.retryPrefix || "retry", storageAccessThrows: true }),
    fetch: server.fetch,
    schedule: () => ({ cancel() {} }),
    now: () => new Date(2026, 11, 23, 12, 0, 0),
  });
  doc.getElementById("token").value = "secret-token";
  await click(doc.getElementById("connect"));
  doc.getElementById("view").focus();
  return { doc, server, app };
}


function keydown(doc, target, code, extras = {}) {
  return press(target, code, extras);
}

function tabByName(doc, label) {
  return allElements(
    doc.getElementById("tabs"),
    (node) => node.tagName === "BUTTON" && node.textContent === label
  )[0];
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

test("app wires the key engine, palette, help and pointer commands to named commands with explicit targets", async () => {
  const { doc, server, app } = await setup();
  assert.equal(app.domAdapter.attached, true);
  assert.equal(app.state.domainParity.ok, true);
  assert.equal(doc.getElementById("mode-indicator").textContent, "NORMAL");
  assert.equal(app.engine.getIndicator(), "NORMAL");
  assert.equal(doc.getElementById("palette-layer").hidden, true);
  assert.equal(doc.getElementById("help-layer").hidden, true);

  const view = doc.getElementById("view");
  const keydown = (code, extras = {}, target = view) => {
    const event = press(target, code, extras);
    return event;
  };

  const j = keydown("KeyJ");
  assert.equal(j.defaultPrevented, true);
  let command = app.state.commandLog[app.state.commandLog.length - 1];
  assert.equal(command.commandId, "motion.next");
  assert.equal(command.source, "key");
  assert.equal(command.target.kind, "view");
  assert.equal(command.target.viewId, "inbox");
  const selected = app.state.selectedKey;
  assert.ok(selected && selected.startsWith("TODO.org"));
  assert.equal(doc.getElementById("edit-panel").hidden, false);

  const createEvent = keydown("KeyC");
  assert.equal(createEvent.defaultPrevented, true);
  assert.equal(app.engine.topLayer().kind, "composer");
  assert.equal(doc.activeElement.getAttribute("id"), "composer-title");
  assert.match(doc.getElementById("announcer").textContent, /Title focused/);
  const escapeComposer = press(doc.activeElement, "Escape", {});
  assert.equal(app.engine.topLayer(), null);
  assert.equal(doc.getElementById("mode-indicator").textContent, "NORMAL");

  const paletteEvent = keydown("KeyK", { metaKey: true });
  assert.equal(paletteEvent.defaultPrevented, true);
  assert.equal(doc.getElementById("palette-layer").hidden, false);
  assert.equal(doc.getElementById("palette-input").getAttribute("aria-expanded"), "true");
  assert.equal(doc.activeElement, doc.getElementById("palette-input"));
  assert.equal(app.engine.topLayer().kind, "palette");
  const options = allElements(
    doc.getElementById("palette-listbox"),
    (node) => node.getAttribute("role") === "option"
  );
  assert.ok(options.length > 0);
  assert.ok(doc.getElementById("palette-input").getAttribute("aria-activedescendant"));
  const beforeDown = app.state.commandLog.length;
  const downEvent = keydown("ArrowDown", {}, doc.getElementById("palette-input"));
  assert.equal(downEvent.defaultPrevented, true);
  assert.equal(app.state.commandLog[beforeDown].commandId, "palette.moveNext");
  const typedInPalette = keydown("KeyJ", {}, doc.getElementById("palette-input"));
  assert.equal(typedInPalette.defaultPrevented, false);
  assert.equal(app.state.commandLog.length, beforeDown + 1);

  doc.getElementById("palette-input").value = "status";
  fire(doc.getElementById("palette-input"), "input");
  const disabledOptions = allElements(
    doc.getElementById("palette-listbox"),
    (node) => node.getAttribute("role") === "option" && node.getAttribute("aria-disabled") === "true"
  );
  assert.ok(disabledOptions.length > 0);
  const beforeDisabled = app.state.commandLog.length;
  keydown("Enter", {}, doc.getElementById("palette-input"));
  assert.ok(app.state.commandLog.slice(beforeDisabled).some((entry) => entry.commandId === "palette.accept"));
  assert.match(doc.getElementById("announcer").textContent, /not available/);
  assert.equal(app.engine.topLayer().kind, "palette");

  const escapePalette = keydown("Escape", {}, doc.getElementById("palette-input"));
  assert.equal(escapePalette.defaultPrevented, true);
  assert.equal(doc.getElementById("palette-layer").hidden, true);
  assert.equal(app.engine.getLayers().length, 0);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  const helpEvent = keydown("Slash", { shiftKey: true });
  assert.equal(helpEvent.defaultPrevented, true);
  assert.equal(doc.getElementById("help-layer").hidden, false);
  assert.equal(doc.activeElement, doc.getElementById("help-search"));
  const helpText = allText(doc.getElementById("help-content"));
  assert.match(helpText, /Remap shortcuts/);
  assert.match(helpText, /Context differences/);
  assert.match(helpText, /Browser-reserved conflicts/);
  assert.match(helpText, /Mod\+W|⌘W/);
  const beforeHelpType = app.state.commandLog.length;
  doc.getElementById("help-search").value = "status";
  fire(doc.getElementById("help-search"), "input");
  const filteredHelp = allText(doc.getElementById("help-content"));
  assert.match(filteredHelp, /Set status/);
  assert.ok(app.state.commandLog.length === beforeHelpType);
  const escapeHelp = keydown("Escape", {}, doc.getElementById("help-search"));
  assert.equal(escapeHelp.defaultPrevented, true);
  assert.equal(doc.getElementById("help-layer").hidden, true);
  assert.equal(app.engine.getLayers().length, 0);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  const editEvent = keydown("KeyE");
  assert.equal(editEvent.defaultPrevented, true);
  assert.equal(app.engine.topLayer().kind, "editor");
  assert.equal(doc.getElementById("mode-indicator").textContent, "EDIT");
  assert.equal(doc.activeElement, doc.getElementById("edit-title"));
  doc.getElementById("edit-title").value = "Gamma";
  const commitEvent = keydown("Enter", {}, doc.getElementById("edit-title"));
  assert.equal(commitEvent.defaultPrevented, true);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  const editCall = server.state.calls.find((call) => call.method === "node.edit_title");
  assert.ok(editCall);
  assert.equal(editCall.params.id, "task-1");
  assert.equal(editCall.params.title, "Gamma");
  assert.equal(editCall.params.expected_revision, "file-rev-1");
  assert.equal(app.engine.getLayers().length, 0);
  assert.equal(app.engine.getIndicator(), "NORMAL");
  const keyTitle = app.state.commandLog.find((entry) => entry.commandId === "node.edit_title");
  assert.deepEqual(keyTitle.target.ids, ["task-1"]);

  doc.getElementById("view").focus();
  await click(doc.getElementById("save-title"));
  await new Promise((resolve) => setImmediate(resolve));
  const pointerTitle = app.state.commandLog
    .filter((entry) => entry.commandId === "node.edit_title")
    .find((entry) => entry.source === "pointer");
  assert.ok(pointerTitle);
  assert.deepEqual(pointerTitle.target.ids, ["task-1"]);
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 2);

  const tab = allElements(
    doc.getElementById("tabs"),
    (node) => node.tagName === "BUTTON" && node.textContent === "Outline"
  )[0];
  await click(tab);
  const viewCommand = app.state.commandLog[app.state.commandLog.length - 1];
  assert.equal(viewCommand.commandId, "view.select");
  assert.equal(viewCommand.source, "pointer");
  assert.equal(viewCommand.target.viewId, "outline");

  const beforeIme = app.state.commandLog.length;
  fire(doc, "compositionstart");
  for (const event of [
    press(doc.getElementById("view"), "Enter", { isComposing: true }),
    press(doc.getElementById("view"), "Escape", { isComposing: true }),
    press(doc.getElementById("view"), "KeyJ", { isComposing: true }),
    press(doc.getElementById("view"), "KeyK", { metaKey: true, isComposing: true }),
  ]) {
    assert.equal(event.defaultPrevented, false);
  }
  fire(doc, "compositionend");
  assert.equal(app.state.commandLog.length, beforeIme);
  assert.equal(app.engine.getLayers().length, 0);
});

test("single-key preference and composed input suppress app shortcuts end to end", async () => {
  const { doc, server, app } = await setup();
  const view = doc.getElementById("view");
  const logLength = () => app.state.commandLog.length;
  app.keymap.setSingleKeyNavigation(false);
  const before = logLength();
  for (const [code, extras] of [
    ["KeyG", { key: "G", shiftKey: true }],
    ["ArrowDown", { key: "ArrowDown" }],
    ["Space", { key: " " }],
    ["PageDown", { key: "PageDown" }],
    ["Enter", { key: "Enter" }],
    ["Tab", { key: "Tab" }],
  ]) {
    const event = keydown(doc, view, code, extras);
    assert.equal(event.defaultPrevented, false, code);
  }
  assert.equal(logLength(), before);

  const paletteEvent = keydown(doc, view, "KeyK", { metaKey: true, key: "k" });
  assert.equal(paletteEvent.defaultPrevented, true);
  assert.equal(doc.getElementById("palette-layer").hidden, false);
  assert.equal(doc.activeElement, doc.getElementById("palette-input"));
  keydown(doc, doc.getElementById("palette-input"), "Escape", { key: "Escape" });
  assert.equal(doc.getElementById("palette-layer").hidden, true);

  const commandLine = keydown(doc, view, "Semicolon", { shiftKey: true, key: ":" });
  assert.equal(commandLine.defaultPrevented, true);
  assert.equal(app.paletteModel.getState().commandLine, true);
  keydown(doc, doc.getElementById("palette-input"), "Escape", { key: "Escape" });

  const undo = keydown(doc, view, "KeyZ", { metaKey: true, key: "z" });
  assert.equal(undo.defaultPrevented, true);
  assert.match(doc.getElementById("announcer").textContent, /Nothing to undo/);
  assert.equal(app.state.commandLog.some((entry) => entry.commandId === "motion.next"), false);
  app.keymap.setSingleKeyNavigation(true);

  const afterPreference = logLength();
  for (const [code, extras] of [
    ["KeyJ", { key: "あ" }],
    ["KeyE", { key: "é" }],
    ["KeyN", { key: "ñ", altKey: true }],
    ["KeyJ", { key: "k" }],
  ]) {
    const event = keydown(doc, view, code, extras);
    assert.equal(event.defaultPrevented, false, `${code}/${extras.key}`);
  }
  assert.equal(logLength(), afterPreference);
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 0);

  const valid = keydown(doc, view, "KeyJ", { key: "j" });
  assert.equal(valid.defaultPrevented, true);
  assert.equal(app.state.commandLog[app.state.commandLog.length - 1].commandId, "motion.next");
});

test("context wiring reports Triage task-Inbox, Backlog counts, outline h/l and board task focus", async () => {
  const { doc, app } = await setup();
  const view = doc.getElementById("view");
  assert.equal(app.engine.getContext().targetKind, "triage");

  const inboxU = keydown(doc, view, "KeyU", { key: "u" });
  assert.equal(inboxU.defaultPrevented, false);
  assert.equal(app.engine.getLastResult().matched, false);
  const inboxBackspace = keydown(doc, view, "Backspace", { key: "Backspace" });
  assert.equal(inboxBackspace.defaultPrevented, true);
  assert.equal(app.engine.getLastResult().commandId, "node.delete");
  assert.doesNotMatch(doc.getElementById("announcer").textContent, /Dismiss notification/);

  let event = keydown(doc, view, "KeyS", { key: "s" });
  assert.equal(event.defaultPrevented, true);
  let result = app.engine.getLastResult();
  assert.equal(result.commandId, "triage.schedule");
  assert.match(doc.getElementById("announcer").textContent, /Schedule in Triage/);
  keydown(doc, view, "KeyH", { key: "h" });
  result = app.engine.getLastResult();
  assert.equal(result.commandId, "triage.snooze");
  keydown(doc, view, "Digit1", { key: "1" });
  result = app.engine.getLastResult();
  assert.equal(result.commandId, "triage.accept");
  assert.equal(app.engine.getPending().count, 0);
  assert.equal(doc.getElementById("mode-indicator").textContent, "NORMAL");

  await click(tabByName(doc, "Backlog"));
  assert.equal(app.state.activeView, "backlog");
  assert.equal(app.engine.getContext().layout, "list");
  keydown(doc, view, "Digit3", { key: "3" });
  assert.equal(doc.getElementById("mode-indicator").textContent, "NORMAL 3");
  keydown(doc, view, "KeyG", { key: "g" });
  keydown(doc, view, "KeyG", { key: "g" });
  assert.equal(app.state.commandLog[app.state.commandLog.length - 1].commandId, "motion.first");
  assert.equal(doc.getElementById("edit-title").value, "Gamma");

  keydown(doc, view, "Digit2", { key: "2" });
  keydown(doc, view, "KeyG", { key: "G", shiftKey: true });
  assert.equal(app.state.commandLog[app.state.commandLog.length - 1].commandId, "motion.last");
  assert.equal(doc.getElementById("edit-title").value, "Beta");
  keydown(doc, view, "KeyG", { key: "G", shiftKey: true });
  assert.equal(doc.getElementById("edit-title").value, "Gamma");

  await click(tabByName(doc, "Outline"));
  keydown(doc, view, "KeyG", { key: "g" });
  keydown(doc, view, "KeyG", { key: "g" });
  assert.equal(doc.getElementById("edit-title").value, "Alpha");
  keydown(doc, view, "KeyL", { key: "l" });
  assert.equal(doc.getElementById("edit-title").value, "Beta");
  keydown(doc, view, "KeyH", { key: "h" });
  assert.equal(doc.getElementById("edit-title").value, "Alpha");

  await click(tabByName(doc, "Board"));
  assert.equal(app.state.activeView, "board");
  assert.equal(app.engine.getContext().taskFocused, true);
  const boardH = keydown(doc, view, "KeyH", { key: "h" });
  assert.equal(boardH.defaultPrevented, true);
  assert.equal(app.engine.getLastResult().commandId, "task.reminder");
  assert.equal(app.engine.getLastResult().disabled, true);
  assert.match(doc.getElementById("announcer").textContent, /Set reminder/);
  keydown(doc, view, "KeyL", { key: "l" });
  assert.equal(app.state.commandLog[app.state.commandLog.length - 1].commandId, "motion.right");
  assert.equal(doc.getElementById("edit-title").value, "Beta");
  keydown(doc, view, "ArrowLeft", { key: "ArrowLeft" });
  assert.equal(app.state.commandLog[app.state.commandLog.length - 1].commandId, "motion.left");
  assert.equal(doc.getElementById("edit-title").value, "Alpha");
  keydown(doc, view, "KeyX", { key: "x" });
  assert.equal(app.state.commandLog[app.state.commandLog.length - 1].commandId, "selection.toggle");
  assert.equal(app.state.selectedKeys.length, 1);

  const layout = keydown(doc, view, "KeyB", { metaKey: true, key: "b" });
  assert.equal(layout.defaultPrevented, true);
  assert.equal(app.state.activeView, "list");
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  keydown(doc, view, "KeyB", { metaKey: true, key: "b" });
  assert.equal(app.state.activeView, "board");
});

test("focused board cards dispatch shortcuts while list rows and native controls keep their boundaries", async () => {
  const byClass = (root, className) =>
    allElements(root, (node) => node.classList && node.classList.contains(className))[0];

  const boardCases = [
    ["KeyJ", { key: "j" }, "motion.next"],
    ["KeyK", { key: "k" }, "motion.previous"],
    ["KeyH", { key: "h" }, "task.reminder"],
    ["KeyL", { key: "l" }, "motion.right"],
    ["KeyE", { key: "e" }, "node.edit_title"],
    ["Space", { key: " " }, "peek.toggle"],
    ["Enter", { key: "Enter" }, "detail.open"],
    ["KeyX", { key: "x" }, "selection.toggle"],
    ["KeyV", { key: "v" }, "selection.visual"],
    ["Semicolon", { key: ":", shiftKey: true }, "commandLine.open"],
    ["Slash", { key: "/" }, "search.open"],
    ["Slash", { key: "?", shiftKey: true }, "help.open"],
  ];
  for (const [code, extras, commandId] of boardCases) {
    const { doc, app } = await setup();
    await click(tabByName(doc, "Board"));
    const card = byClass(doc.getElementById("view"), "exp-board-card");
    assert.ok(card, `board card missing for ${code}`);
    await click(card);
    await flush();
    const focusedCard = byClass(doc.getElementById("view"), "exp-board-card");
    focusedCard.focus();
    assert.equal(doc.activeElement, focusedCard);
    const event = keydown(doc, focusedCard, code, extras);
    const result = app.engine.getLastResult();
    assert.equal(event.defaultPrevented, true, `${code} should dispatch from a focused board card`);
    assert.notEqual(result.nativeControl, true, `${code} must not be treated as a native control`);
    assert.equal(result.commandId, commandId, code);
  }

  const list = await setup();
  await click(tabByName(list.doc, "Outline"));
  const row = byClass(list.doc.getElementById("view"), "node");
  assert.ok(row);
  row.focus();
  const rowNext = keydown(list.doc, row, "KeyJ", { key: "j" });
  assert.equal(rowNext.defaultPrevented, true);
  assert.equal(list.app.engine.getLastResult().commandId, "motion.next");

  const controls = await setup();
  await click(tabByName(controls.doc, "Board"));
  for (const control of [
    byClass(controls.doc.getElementById("view"), "exp-card-checkbox"),
    controls.doc.getElementById("reload"),
  ]) {
    assert.ok(control);
    control.focus();
    const event = keydown(controls.doc, control, "KeyJ", { key: "j" });
    assert.equal(event.defaultPrevented, false);
    assert.equal(controls.app.engine.getLastResult().nativeControl, true);
  }
});

test("palette and help trap focus, make the background inert and restore focus after commands and selections", async () => {
  const { doc, app } = await setup();
  const view = doc.getElementById("view");
  keydown(doc, view, "KeyJ", { key: "j" });
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  const firstNode = doc.activeElement;

  keydown(doc, view, "KeyK", { metaKey: true, key: "k" });
  assert.equal(doc.getElementById("palette-layer").hidden, false);
  assert.equal(doc.activeElement, doc.getElementById("palette-input"));
  assert.equal(doc.getElementById("view").getAttribute("inert"), "");
  assert.equal(doc.getElementById("token").getAttribute("inert"), "");
  assert.equal(doc.getElementById("palette-input").getAttribute("inert"), null);

  const footerBefore = app.state.commandLog.length;
  doc.getElementById("palette-footer").focus();
  const footerEnter = keydown(doc, doc.getElementById("palette-footer"), "Enter", { key: "Enter" });
  assert.equal(footerEnter.defaultPrevented, false);
  assert.equal(app.state.commandLog.length, footerBefore);
  assert.equal(doc.getElementById("palette-layer").hidden, false);
  assert.equal(doc.activeElement, doc.getElementById("palette-footer"));
  doc.getElementById("palette-input").focus();

  let tab = keydown(doc, doc.getElementById("palette-input"), "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.getElementById("palette-footer"));
  tab = keydown(doc, doc.getElementById("palette-footer"), "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.getElementById("palette-close"));
  tab = keydown(doc, doc.getElementById("palette-close"), "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.getElementById("palette-input"));
  tab = keydown(doc, doc.getElementById("palette-input"), "Tab", { key: "Tab", shiftKey: true });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.getElementById("palette-close"));
  tab = keydown(doc, doc.getElementById("palette-close"), "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.getElementById("palette-input"));

  keydown(doc, doc.getElementById("palette-input"), "Escape", { key: "Escape" });
  assert.equal(doc.getElementById("palette-layer").hidden, true);
  assert.equal(doc.getElementById("view").getAttribute("inert"), null);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  assert.equal(doc.activeElement, firstNode, "keyed row DOM and focus are preserved across overlays");

  keydown(doc, view, "KeyK", { metaKey: true, key: "k" });
  const input = doc.getElementById("palette-input");
  input.value = "select all visible";
  fire(input, "input");
  const enter = keydown(doc, input, "Enter", { key: "Enter" });
  assert.equal(enter.defaultPrevented, true);
  assert.equal(doc.getElementById("palette-layer").hidden, true);
  assert.equal(doc.getElementById("view").getAttribute("inert"), null);
  const selectAll = app.state.commandLog.find(
    (entry) => entry.commandId === "selection.selectAll" && entry.source === "palette"
  );
  assert.ok(selectAll);
  assert.equal(app.state.selectedKeys.length, 3);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  assert.notEqual(doc.activeElement, doc.body);

  const oldActive = doc.activeElement;
  keydown(doc, view, "KeyX", { key: "x" });
  assert.equal(app.state.selectedKeys.length, 2);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  assert.equal(doc.activeElement, oldActive, "keyed row DOM stays focused across selection toggles");

  const oldTab = tabByName(doc, "Outline");
  await click(oldTab);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  assert.notEqual(doc.activeElement, oldTab);

  keydown(doc, view, "Slash", { shiftKey: true, key: "?" });
  assert.equal(doc.getElementById("help-layer").hidden, false);
  assert.equal(doc.activeElement, doc.getElementById("help-search"));
  assert.equal(doc.getElementById("view").getAttribute("inert"), "");
  tab = keydown(doc, doc.getElementById("help-search"), "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  const helpRemap = allElements(
    doc.getElementById("help-content"),
    (node) => node.id === "help-remap-open"
  )[0];
  assert.ok(helpRemap);
  assert.equal(doc.activeElement, helpRemap);
  tab = keydown(doc, helpRemap, "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.getElementById("help-close"));
  tab = keydown(doc, doc.getElementById("help-close"), "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.getElementById("help-search"));
  doc.getElementById("help-close").focus();
  const helpSlash = keydown(doc, doc.getElementById("help-close"), "Slash", { key: "/" });
  assert.equal(helpSlash.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.getElementById("help-search"));
  tab = keydown(doc, doc.getElementById("help-search"), "Tab", { key: "Tab", shiftKey: true });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.getElementById("help-close"));
  doc.getElementById("help-search").value = "status";
  fire(doc.getElementById("help-search"), "input");
  assert.match(allText(doc.getElementById("help-content")), /Set status/);
  await click(doc.getElementById("help-close"));
  assert.equal(doc.getElementById("help-layer").hidden, true);
  assert.equal(doc.getElementById("view").getAttribute("inert"), null);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  keydown(doc, view, "KeyK", { metaKey: true, key: "k" });
  await click(doc.getElementById("palette-close"));
  assert.equal(doc.getElementById("palette-layer").hidden, true);
  assert.equal(doc.getElementById("view").getAttribute("inert"), null);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
});

test("command line routes named commands, map/unmap and reports errors without palette fallback", async () => {
  const { doc, server, app } = await setup();
  const view = doc.getElementById("view");
  const openColon = () => {
    view.focus();
    const event = keydown(doc, view, "Semicolon", { shiftKey: true, key: ":" });
    assert.equal(event.defaultPrevented, true);
    assert.equal(app.paletteModel.getState().commandLine, true);
    assert.equal(doc.getElementById("palette-layer").hidden, false);
    return doc.getElementById("palette-input");
  };
  const typeAndEnter = (input, text) => {
    input.value = text;
    fire(input, "input");
    return keydown(doc, input, "Enter", { key: "Enter" });
  };

  let input = openColon();
  assert.match(input.value, /^:/);
  typeAndEnter(input, ":view outline");
  assert.equal(doc.getElementById("palette-layer").hidden, true);
  assert.equal(app.state.activeView, "outline");
  const viewCall = app.state.commandLog.find(
    (entry) => entry.commandId === "view.select" && entry.source === "command-line"
  );
  assert.ok(viewCall);
  assert.equal(viewCall.args.viewId, "outline");
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  const pingBefore = server.state.calls.filter((call) => call.method === "system.ping").length;
  input = openColon();
  typeAndEnter(input, ":reload");
  await flush();
  assert.equal(doc.getElementById("palette-layer").hidden, true);
  assert.equal(
    server.state.calls.filter((call) => call.method === "system.ping").length,
    pingBefore + 1
  );
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  input = openColon();
  typeAndEnter(input, ":map Mod+Shift+G task.moveGoal @global");
  assert.equal(doc.getElementById("palette-layer").hidden, true);
  assert.ok(
    app.keymap
      .bindingsForCommand("task.moveGoal")
      .some((binding) => binding.chord === "Mod+Shift+G" && binding.functional)
  );
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  input = openColon();
  typeAndEnter(input, ":unmap Mod+Shift+G @global");
  assert.equal(doc.getElementById("palette-layer").hidden, true);
  assert.equal(
    app.keymap.bindingsForCommand("task.moveGoal").some((binding) => binding.chord === "Mod+Shift+G"),
    false
  );

  input = openColon();
  const beforeInvalid = app.state.commandLog.length;
  typeAndEnter(input, ":bogus");
  assert.equal(doc.getElementById("palette-layer").hidden, false);
  assert.equal(app.paletteModel.getState().commandLine, true);
  assert.equal(doc.activeElement, doc.getElementById("palette-input"));
  assert.match(doc.getElementById("announcer").textContent, /Unknown command :bogus/);
  assert.equal(app.state.commandLog.length, beforeInvalid + 1);
  assert.equal(app.state.commandLog[app.state.commandLog.length - 1].commandId, "palette.accept");
  keydown(doc, doc.getElementById("palette-input"), "Escape", { key: "Escape" });
  assert.equal(doc.getElementById("palette-layer").hidden, true);

  input = openColon();
  typeAndEnter(input, ":query state:INBOX");
  assert.equal(doc.getElementById("palette-layer").hidden, true);
  assert.match(doc.getElementById("announcer").textContent, /Query view is not available/);

  input = openColon();
  typeAndEnter(input, ":undo");
  assert.equal(doc.getElementById("palette-layer").hidden, true);
  assert.match(doc.getElementById("announcer").textContent, /Nothing to undo/);
});

test("editor tracks dirty drafts in session memory and gates stale commits with a reason", async () => {
  const { doc, server, app } = await setup();
  const view = doc.getElementById("view");
  keydown(doc, view, "KeyJ", { key: "j" });
  keydown(doc, view, "KeyE", { key: "e" });
  assert.equal(app.engine.topLayer().kind, "editor");
  assert.equal(doc.activeElement, doc.getElementById("edit-title"));
  assert.equal(doc.getElementById("edit-title").value, "Alpha");

  doc.getElementById("edit-title").value = "Draft";
  fire(doc.getElementById("edit-title"), "input");
  assert.equal(app.engine.topLayer().data.dirty, true);
  assert.equal(app.engine.topLayer().data.draft, "Draft");
  assert.equal(app.state.localDrafts.get("task-1"), "Draft");

  keydown(doc, doc.getElementById("edit-title"), "Escape", { key: "Escape" });
  assert.equal(app.engine.getLayers().length, 0);
  assert.equal(doc.getElementById("edit-title").value, "Alpha");
  assert.match(doc.getElementById("edit-status").textContent, /Draft kept in this session/);
  assert.match(doc.getElementById("announcer").textContent, /Edit cancelled; draft kept in this session/);
  assert.equal(app.state.localDrafts.get("task-1"), "Draft");
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  keydown(doc, view, "KeyE", { key: "e" });
  assert.equal(doc.getElementById("edit-title").value, "Draft");
  assert.match(doc.getElementById("edit-status").textContent, /Recovered local draft/);
  assert.equal(app.engine.topLayer().data.dirty, true);

  server.state.snapshot = snapshot("Remote", "snap-remote");
  await app.checkConnection();
  assert.equal(app.state.stale, true);
  assert.equal(app.engine.getContext().stale, true);
  const editCallsBefore = server.state.calls.filter(
    (call) => call.method === "node.edit_title"
  ).length;
  const staleCommit = keydown(doc, doc.getElementById("edit-title"), "Enter", { metaKey: true, key: "Enter" });
  assert.equal(staleCommit.defaultPrevented, true);
  assert.match(doc.getElementById("announcer").textContent, /stale/i);
  assert.equal(
    server.state.calls.filter((call) => call.method === "node.edit_title").length,
    editCallsBefore
  );
  assert.equal(doc.getElementById("edit-title").value, "Draft");
  assert.equal(app.engine.topLayer().kind, "editor");
  assert.equal(app.state.localDrafts.get("task-1"), "Draft");

  const { doc: doc2, server: server2, app: app2 } = await setup();
  keydown(doc2, doc2.getElementById("view"), "KeyJ", { key: "j" });
  keydown(doc2, doc2.getElementById("view"), "KeyE", { key: "e" });
  doc2.getElementById("edit-title").value = "Committed draft";
  fire(doc2.getElementById("edit-title"), "input");
  assert.equal(app2.state.localDrafts.get("task-1"), "Committed draft");
  keydown(doc2, doc2.getElementById("edit-title"), "Enter", { metaKey: true, key: "Enter" });
  await flush();
  assert.equal(
    server2.state.calls.filter((call) => call.method === "node.edit_title")[0].params.title,
    "Committed draft"
  );
  assert.equal(app2.state.localDrafts.has("task-1"), false);
  assert.equal(app2.engine.getLayers().length, 0);
  assert.ok(doc2.activeElement && doc2.activeElement.classList.contains("node"));
});

test("pointer clicks, focus changes, input events and editable keys cancel pending prefixes and counts", async () => {
  const { doc, app } = await setup();
  const view = doc.getElementById("view");
  keydown(doc, view, "KeyG", { key: "g" });
  assert.equal(app.engine.getIndicator(), "NORMAL g…");
  const nodes = allElements(
    doc.getElementById("view"),
    (node) => node.tagName === "BUTTON" && node.classList.contains("node")
  );
  await click(nodes[1]);
  assert.equal(app.engine.getPending().tokens.length, 0);
  assert.equal(app.engine.getIndicator(), "NORMAL");
  assert.equal(app.state.commandLog.some((entry) => entry.commandId === "view.goTriage"), false);

  await click(tabByName(doc, "List"));
  keydown(doc, view, "Digit2", { key: "2" });
  assert.equal(app.engine.getIndicator(), "NORMAL 2");
  await click(tabByName(doc, "Outline"));
  assert.equal(app.engine.getPending().count, 0);
  assert.equal(app.engine.getIndicator(), "NORMAL");

  keydown(doc, view, "KeyM", { key: "m" });
  assert.equal(app.engine.getIndicator(), "NORMAL m…");
  doc.getElementById("reload").focus();
  assert.equal(app.engine.getPending().tokens.length, 0);
  assert.equal(app.engine.getIndicator(), "NORMAL");

  keydown(doc, view, "Digit4", { key: "4" });
  assert.equal(app.engine.getIndicator(), "NORMAL 4");
  fire(doc.getElementById("edit-title"), "input");
  assert.equal(app.engine.getPending().count, 0);
  assert.equal(app.engine.getIndicator(), "NORMAL");

  keydown(doc, view, "KeyG", { key: "g" });
  const before = app.state.commandLog.length;
  keydown(doc, doc.getElementById("edit-title"), "KeyX", { key: "x" });
  assert.equal(app.engine.getPending().tokens.length, 0);
  assert.equal(app.engine.getIndicator(), "NORMAL");
  assert.equal(app.state.commandLog.length, before);
});

test("keyboard, palette and pointer dispatch the same command once", async () => {
  const { doc, app } = await setup();
  const helpDispatches = () =>
    app.state.commandLog.filter((entry) => entry.commandId === "help.open");
  const closeHelp = () => {
    keydown(doc, doc.getElementById("help-search"), "Escape", { key: "Escape" });
    assert.equal(doc.getElementById("help-layer").hidden, true);
  };

  keydown(doc, doc.getElementById("view"), "Slash", { shiftKey: true, key: "?" });
  assert.equal(helpDispatches().length, 1);
  assert.equal(helpDispatches()[0].source, "key");
  assert.equal(doc.getElementById("help-layer").hidden, false);
  closeHelp();

  keydown(doc, doc.getElementById("view"), "KeyK", { metaKey: true, key: "k" });
  const input = doc.getElementById("palette-input");
  input.value = "keyboard help";
  fire(input, "input");
  keydown(doc, input, "Enter", { key: "Enter" });
  assert.equal(helpDispatches().length, 2);
  assert.equal(helpDispatches()[1].source, "palette");
  assert.equal(doc.getElementById("help-layer").hidden, false);
  closeHelp();

  await click(doc.getElementById("help-trigger"));
  assert.equal(helpDispatches().length, 3);
  assert.equal(helpDispatches()[2].source, "pointer");
  assert.equal(doc.getElementById("help-layer").hidden, false);
});

test("repeated palette open/close cycles keep one dispatch and overlays suppress IME keys", async () => {
  const { doc, app } = await setup();
  const view = doc.getElementById("view");
  const helpDispatches = () =>
    app.state.commandLog.filter((entry) => entry.commandId === "help.open");
  for (let cycle = 0; cycle < 10; cycle += 1) {
    view.focus();
    const open = keydown(doc, view, "KeyK", { metaKey: true, key: "k" });
    assert.equal(open.defaultPrevented, true);
    assert.equal(doc.getElementById("palette-layer").hidden, false);
    assert.equal(doc.activeElement, doc.getElementById("palette-input"));
    keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
    assert.equal(doc.getElementById("palette-layer").hidden, true);
  }
  const helpBefore = helpDispatches().length;
  keydown(doc, view, "KeyK", { metaKey: true, key: "k" });
  const input = doc.getElementById("palette-input");
  fire(doc, "compositionstart");
  const composingEnter = keydown(doc, input, "Enter", { key: "Enter", isComposing: true });
  assert.equal(composingEnter.defaultPrevented, false);
  assert.equal(doc.getElementById("palette-layer").hidden, false);
  fire(doc, "compositionend");
  input.value = "keyboard help";
  fire(input, "input");
  const enter = keydown(doc, input, "Enter", { key: "Enter" });
  assert.equal(enter.defaultPrevented, true);
  assert.equal(helpDispatches().length, helpBefore + 1);
  const accepts = app.state.commandLog.filter((entry) => entry.commandId === "palette.accept");
  assert.equal(accepts.length, 1);
  assert.equal(helpDispatches()[helpDispatches().length - 1].source, "palette");
  assert.equal(doc.getElementById("help-layer").hidden, false);
  fire(doc, "compositionstart");
  const composingEscape = keydown(doc, doc.getElementById("help-search"), "Escape", {
    key: "Escape",
    isComposing: true,
  });
  assert.equal(composingEscape.defaultPrevented, false);
  assert.equal(doc.getElementById("help-layer").hidden, false);
  assert.equal(helpDispatches().length, helpBefore + 1);
  fire(doc, "compositionend");
  keydown(doc, doc.getElementById("help-search"), "Escape", { key: "Escape" });
  assert.equal(doc.getElementById("help-layer").hidden, true);
});

test("macOS Option resolution ignores non-macOS platforms and AltGraph events", async () => {
  const nonMac = await setup({ platform: "Linux x86_64" });
  const nonMacOption = keydown(
    nonMac.doc,
    nonMac.doc.getElementById("view"),
    "KeyV",
    { altKey: true, key: "√" }
  );
  assert.equal(nonMacOption.defaultPrevented, false);
  assert.equal(nonMac.app.engine.getLastResult().reason, "composed-key");

  const mac = await setup();
  const altGraphOption = keydown(
    mac.doc,
    mac.doc.getElementById("view"),
    "KeyV",
    {
      altKey: true,
      key: "√",
      modifierAltGraph: true,
    }
  );
  assert.equal(altGraphOption.defaultPrevented, false);
  assert.equal(mac.app.engine.getLastResult().reason, "altgr");
});
