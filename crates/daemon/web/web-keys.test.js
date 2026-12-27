"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createApp } = require("./app.js");

class FakeElement {
  constructor(tagName, id, doc) {
    this.tagName = tagName.toUpperCase();
    this.id = id || "";
    this.doc = doc;
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.hidden = false;
    this.disabled = false;
    this.type = "";
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
    this.classList = {
      add: (...classes) => {
        const current = this.className ? this.className.split(" ") : [];
        for (const name of classes) {
          if (!current.includes(name)) current.push(name);
        }
        this.className = current.join(" ");
      },
      contains: (name) => this.className.split(" ").includes(name),
    };
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  append(...nodes) {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }

  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(type, list.filter((entry) => entry !== listener));
  }

  focus() {
    if (this.doc) this.doc.activeElement = this;
  }

  async click() {
    for (const listener of this.listeners.get("click") || []) {
      await listener({ type: "click", target: this });
    }
  }

  emit(type, event) {
    for (const listener of this.listeners.get(type) || []) listener(event);
  }
}

class FakeDocument {
  constructor() {
    this.elements = new Map();
    this.listeners = new Map();
    this.activeElement = null;
    for (const [id, tag, initial] of [
      ["token", "input", { value: "" }],
      ["connect", "button", {}],
      ["reload", "button", { disabled: true }],
      ["status", "p", { textContent: "Not connected" }],
      ["stale", "p", { hidden: true }],
      ["vault-label", "p", {}],
      ["tabs", "div", {}],
      ["view-title", "h2", {}],
      ["view-query", "p", {}],
      ["mode-indicator", "p", { textContent: "NORMAL" }],
      ["view", "div", {}],
      ["edit-panel", "section", { hidden: true }],
      ["selection-label", "p", {}],
      ["edit-title", "input", {}],
      ["save-title", "button", {}],
      ["edit-status", "p", {}],
      ["commands", "ul", {}],
      ["palette-layer", "div", { hidden: true }],
      ["palette-input", "input", {}],
      ["palette-listbox", "ul", {}],
      ["palette-footer", "div", {}],
      ["palette-close", "button", {}],
      ["palette-status", "p", {}],
      ["help-layer", "div", { hidden: true }],
      ["help-search", "input", {}],
      ["help-content", "div", {}],
      ["help-close", "button", {}],
      ["announcer", "p", {}],
    ]) {
      const element = new FakeElement(tag, id, this);
      Object.assign(element, initial);
      this.elements.set(id, element);
    }
  }

  querySelector(selector) {
    const id = selector.startsWith("#") ? selector.slice(1) : selector;
    return this.elements.get(id) || null;
  }

  createElement(tagName) {
    return new FakeElement(tagName, "", this);
  }

  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(type, list.filter((entry) => entry !== listener));
  }

  emit(type, event) {
    for (const listener of this.listeners.get(type) || []) listener(event);
  }

  byId(id) {
    return this.elements.get(id);
  }
}

function snapshot(title = "Alpha") {
  return {
    vault: "TestVault",
    snapshot_revision: "snap-1",
    today: "2026-12-23",
    editing: true,
    files: [{ path: "TODO.org", revision: "file-rev-1" }],
    nodes: [
      {
        path: "TODO.org",
        line: 2,
        byte_start: 10,
        byte_end: 20,
        level: 1,
        id: "task-1",
        parent_id: null,
        parent_is_external: false,
        title,
        kind: "task",
        keyword: "TODO",
        is_terminal: false,
        priority: "A",
        exp_key: "T-1",
        rank: null,
        energy: null,
        scheduled: null,
        deadline: null,
        closed: null,
        tags: ["ops"],
        archived: false,
        epic: "Work",
      },
      {
        path: "TODO.org",
        line: 5,
        byte_start: 40,
        byte_end: 50,
        level: 2,
        id: "task-2",
        parent_id: "task-1",
        parent_is_external: false,
        title: "Beta",
        kind: "task",
        keyword: "TODO",
        is_terminal: false,
        priority: "B",
        exp_key: "T-2",
        rank: null,
        energy: null,
        scheduled: null,
        deadline: null,
        closed: null,
        tags: [],
        archived: false,
        epic: "Work",
      },
      {
        path: "TODO.org",
        line: 8,
        byte_start: 70,
        byte_end: 80,
        level: 1,
        id: "task-3",
        parent_id: null,
        parent_is_external: false,
        title: "Gamma",
        kind: "task",
        keyword: "TODO",
        is_terminal: false,
        priority: "C",
        exp_key: "T-3",
        rank: null,
        energy: null,
        scheduled: null,
        deadline: null,
        closed: null,
        tags: [],
        archived: false,
        epic: "Work",
      },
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
  };
}

function createServer() {
  const state = { snapshot: snapshot(), calls: [], editParams: null };
  return {
    state,
    async fetch(url, init) {
      const request = JSON.parse(init.body);
      state.calls.push(request);
      const respond = (result) => ({
        ok: true,
        status: 200,
        async json() {
          return { jsonrpc: "2.0", result, id: 1 };
        },
      });
      switch (request.method) {
        case "system.ping":
          return respond({ status: "ok" });
        case "system.commands":
          return respond({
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
          });
        case "mutations.retry_scope":
          return respond({ retry_scope: "scope-1" });
        case "vault.snapshot":
          return respond(state.snapshot);
        case "node.edit_title":
          state.editParams = request.params;
          state.snapshot = snapshot(request.params.title);
          return respond({ changed: true, revision: "file-rev-2" });
        default:
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                jsonrpc: "2.0",
                error: { code: -32601, message: "method not found" },
                id: 1,
              };
            },
          };
      }
    },
  };
}

function domEvent(target, code, extras = {}) {
  return {
    type: "keydown",
    target,
    code,
    key: extras.key || "",
    keyCode: extras.keyCode || 0,
    ctrlKey: Boolean(extras.ctrlKey),
    metaKey: Boolean(extras.metaKey),
    altKey: Boolean(extras.altKey),
    shiftKey: Boolean(extras.shiftKey),
    isComposing: Boolean(extras.isComposing),
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    getModifierState: extras.getModifierState,
  };
}

function allText(node) {
  if (typeof node === "string") return node;
  let text = node.textContent || "";
  for (const child of node.children || []) text += allText(child);
  return text;
}

function allElements(node, predicate, found = []) {
  if (node && typeof node === "object") {
    if (predicate(node)) found.push(node);
    for (const child of node.children || []) allElements(child, predicate, found);
  }
  return found;
}

async function setup(options = {}) {
  const doc = new FakeDocument();
  const server = createServer();
  let retry = 0;
  const app = createApp({
    document: doc,
    window: {
      navigator: { platform: options.platform || "MacIntel" },
      crypto: {
        randomUUID: () => {
          retry += 1;
          return `retry-${retry}`;
        },
      },
    },
    fetch: server.fetch,
    schedule: () => ({ cancel() {} }),
    now: () => new Date(2026, 11, 23, 12, 0, 0),
  });
  doc.byId("token").value = "secret-token";
  await doc.byId("connect").click();
  doc.activeElement = doc.byId("view");
  return { doc, server, app };
}


function keydown(doc, target, code, extras = {}) {
  const event = domEvent(target, code, extras);
  doc.emit("keydown", event);
  return event;
}

function tabByName(doc, label) {
  return allElements(
    doc.byId("tabs"),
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
  assert.equal(doc.byId("mode-indicator").textContent, "NORMAL");
  assert.equal(app.engine.getIndicator(), "NORMAL");
  assert.equal(doc.byId("palette-layer").hidden, true);
  assert.equal(doc.byId("help-layer").hidden, true);

  const view = doc.byId("view");
  const keydown = (code, extras = {}, target = view) => {
    const event = domEvent(target, code, extras);
    doc.emit("keydown", event);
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
  assert.equal(doc.byId("edit-panel").hidden, false);

  const createEvent = keydown("KeyC");
  assert.equal(createEvent.defaultPrevented, true);
  assert.equal(app.engine.topLayer().kind, "composer");
  assert.equal(doc.activeElement.getAttribute("id"), "composer-title");
  assert.match(doc.byId("announcer").textContent, /Title focused/);
  const escapeComposer = domEvent(doc.activeElement, "Escape", {});
  doc.emit("keydown", escapeComposer);
  assert.equal(app.engine.topLayer(), null);
  assert.equal(doc.byId("mode-indicator").textContent, "NORMAL");

  const paletteEvent = keydown("KeyK", { metaKey: true });
  assert.equal(paletteEvent.defaultPrevented, true);
  assert.equal(doc.byId("palette-layer").hidden, false);
  assert.equal(doc.byId("palette-input").getAttribute("aria-expanded"), "true");
  assert.equal(doc.activeElement, doc.byId("palette-input"));
  assert.equal(app.engine.topLayer().kind, "palette");
  const options = allElements(
    doc.byId("palette-listbox"),
    (node) => node.getAttribute("role") === "option"
  );
  assert.ok(options.length > 0);
  assert.ok(doc.byId("palette-input").getAttribute("aria-activedescendant"));
  const beforeDown = app.state.commandLog.length;
  const downEvent = keydown("ArrowDown", {}, doc.byId("palette-input"));
  assert.equal(downEvent.defaultPrevented, true);
  assert.equal(app.state.commandLog[beforeDown].commandId, "palette.moveNext");
  const typedInPalette = keydown("KeyJ", {}, doc.byId("palette-input"));
  assert.equal(typedInPalette.defaultPrevented, false);
  assert.equal(app.state.commandLog.length, beforeDown + 1);

  doc.byId("palette-input").value = "status";
  doc.byId("palette-input").emit("input", { target: doc.byId("palette-input") });
  const disabledOptions = allElements(
    doc.byId("palette-listbox"),
    (node) => node.getAttribute("role") === "option" && node.getAttribute("aria-disabled") === "true"
  );
  assert.ok(disabledOptions.length > 0);
  const beforeDisabled = app.state.commandLog.length;
  keydown("Enter", {}, doc.byId("palette-input"));
  assert.ok(app.state.commandLog.slice(beforeDisabled).some((entry) => entry.commandId === "palette.accept"));
  assert.match(doc.byId("announcer").textContent, /not available/);
  assert.equal(app.engine.topLayer().kind, "palette");

  const escapePalette = keydown("Escape", {}, doc.byId("palette-input"));
  assert.equal(escapePalette.defaultPrevented, true);
  assert.equal(doc.byId("palette-layer").hidden, true);
  assert.equal(app.engine.getLayers().length, 0);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  const helpEvent = keydown("Slash", { shiftKey: true });
  assert.equal(helpEvent.defaultPrevented, true);
  assert.equal(doc.byId("help-layer").hidden, false);
  assert.equal(doc.activeElement, doc.byId("help-search"));
  const helpText = allText(doc.byId("help-content"));
  assert.match(helpText, /Remap shortcuts/);
  assert.match(helpText, /Context differences/);
  assert.match(helpText, /Browser-reserved conflicts/);
  assert.match(helpText, /Mod\+W|⌘W/);
  const beforeHelpType = app.state.commandLog.length;
  doc.byId("help-search").value = "status";
  doc.byId("help-search").emit("input", { target: doc.byId("help-search") });
  const filteredHelp = allText(doc.byId("help-content"));
  assert.match(filteredHelp, /Set status/);
  assert.ok(app.state.commandLog.length === beforeHelpType);
  const escapeHelp = keydown("Escape", {}, doc.byId("help-search"));
  assert.equal(escapeHelp.defaultPrevented, true);
  assert.equal(doc.byId("help-layer").hidden, true);
  assert.equal(app.engine.getLayers().length, 0);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  const editEvent = keydown("KeyE");
  assert.equal(editEvent.defaultPrevented, true);
  assert.equal(app.engine.topLayer().kind, "editor");
  assert.equal(doc.byId("mode-indicator").textContent, "EDIT");
  assert.equal(doc.activeElement, doc.byId("edit-title"));
  doc.byId("edit-title").value = "Gamma";
  const commitEvent = keydown("Enter", {}, doc.byId("edit-title"));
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

  doc.activeElement = doc.byId("view");
  await doc.byId("save-title").click();
  await new Promise((resolve) => setImmediate(resolve));
  const pointerTitle = app.state.commandLog
    .filter((entry) => entry.commandId === "node.edit_title")
    .find((entry) => entry.source === "pointer");
  assert.ok(pointerTitle);
  assert.deepEqual(pointerTitle.target.ids, ["task-1"]);
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 2);

  const tab = allElements(
    doc.byId("tabs"),
    (node) => node.tagName === "BUTTON" && node.textContent === "Outline"
  )[0];
  await tab.click();
  const viewCommand = app.state.commandLog[app.state.commandLog.length - 1];
  assert.equal(viewCommand.commandId, "view.select");
  assert.equal(viewCommand.source, "pointer");
  assert.equal(viewCommand.target.viewId, "outline");

  const beforeIme = app.state.commandLog.length;
  doc.emit("compositionstart", {});
  for (const event of [
    domEvent(doc.byId("view"), "Enter", { isComposing: true }),
    domEvent(doc.byId("view"), "Escape", { isComposing: true }),
    domEvent(doc.byId("view"), "KeyJ", { isComposing: true }),
    domEvent(doc.byId("view"), "KeyK", { metaKey: true, isComposing: true }),
  ]) {
    doc.emit("keydown", event);
    assert.equal(event.defaultPrevented, false);
  }
  doc.emit("compositionend", {});
  assert.equal(app.state.commandLog.length, beforeIme);
  assert.equal(app.engine.getLayers().length, 0);
});

test("single-key preference and composed input suppress app shortcuts end to end", async () => {
  const { doc, server, app } = await setup();
  const view = doc.byId("view");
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
  assert.equal(doc.byId("palette-layer").hidden, false);
  assert.equal(doc.activeElement, doc.byId("palette-input"));
  keydown(doc, doc.byId("palette-input"), "Escape", { key: "Escape" });
  assert.equal(doc.byId("palette-layer").hidden, true);

  const commandLine = keydown(doc, view, "Semicolon", { shiftKey: true, key: ":" });
  assert.equal(commandLine.defaultPrevented, true);
  assert.equal(app.paletteModel.getState().commandLine, true);
  keydown(doc, doc.byId("palette-input"), "Escape", { key: "Escape" });

  const undo = keydown(doc, view, "KeyZ", { metaKey: true, key: "z" });
  assert.equal(undo.defaultPrevented, true);
  assert.match(doc.byId("announcer").textContent, /Nothing to undo/);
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
  const view = doc.byId("view");
  assert.equal(app.engine.getContext().targetKind, "triage");

  const inboxU = keydown(doc, view, "KeyU", { key: "u" });
  assert.equal(inboxU.defaultPrevented, false);
  assert.equal(app.engine.getLastResult().matched, false);
  const inboxBackspace = keydown(doc, view, "Backspace", { key: "Backspace" });
  assert.equal(inboxBackspace.defaultPrevented, true);
  assert.equal(app.engine.getLastResult().commandId, "node.delete");
  assert.doesNotMatch(doc.byId("announcer").textContent, /Dismiss notification/);

  let event = keydown(doc, view, "KeyS", { key: "s" });
  assert.equal(event.defaultPrevented, true);
  let result = app.engine.getLastResult();
  assert.equal(result.commandId, "triage.schedule");
  assert.match(doc.byId("announcer").textContent, /Schedule in Triage/);
  keydown(doc, view, "KeyH", { key: "h" });
  result = app.engine.getLastResult();
  assert.equal(result.commandId, "triage.snooze");
  keydown(doc, view, "Digit1", { key: "1" });
  result = app.engine.getLastResult();
  assert.equal(result.commandId, "triage.accept");
  assert.equal(app.engine.getPending().count, 0);
  assert.equal(doc.byId("mode-indicator").textContent, "NORMAL");

  await tabByName(doc, "Backlog").click();
  assert.equal(app.state.activeView, "backlog");
  assert.equal(app.engine.getContext().layout, "list");
  keydown(doc, view, "Digit3", { key: "3" });
  assert.equal(doc.byId("mode-indicator").textContent, "NORMAL 3");
  keydown(doc, view, "KeyG", { key: "g" });
  keydown(doc, view, "KeyG", { key: "g" });
  assert.equal(app.state.commandLog[app.state.commandLog.length - 1].commandId, "motion.first");
  assert.equal(doc.byId("edit-title").value, "Gamma");

  keydown(doc, view, "Digit2", { key: "2" });
  keydown(doc, view, "KeyG", { key: "G", shiftKey: true });
  assert.equal(app.state.commandLog[app.state.commandLog.length - 1].commandId, "motion.last");
  assert.equal(doc.byId("edit-title").value, "Beta");
  keydown(doc, view, "KeyG", { key: "G", shiftKey: true });
  assert.equal(doc.byId("edit-title").value, "Gamma");

  await tabByName(doc, "Outline").click();
  keydown(doc, view, "KeyG", { key: "g" });
  keydown(doc, view, "KeyG", { key: "g" });
  assert.equal(doc.byId("edit-title").value, "Alpha");
  keydown(doc, view, "KeyL", { key: "l" });
  assert.equal(doc.byId("edit-title").value, "Beta");
  keydown(doc, view, "KeyH", { key: "h" });
  assert.equal(doc.byId("edit-title").value, "Alpha");

  await tabByName(doc, "Board").click();
  assert.equal(app.state.activeView, "board");
  assert.equal(app.engine.getContext().taskFocused, true);
  const boardH = keydown(doc, view, "KeyH", { key: "h" });
  assert.equal(boardH.defaultPrevented, true);
  assert.equal(app.engine.getLastResult().commandId, "task.reminder");
  assert.equal(app.engine.getLastResult().disabled, true);
  assert.match(doc.byId("announcer").textContent, /Set reminder/);
  keydown(doc, view, "KeyL", { key: "l" });
  assert.equal(app.state.commandLog[app.state.commandLog.length - 1].commandId, "motion.right");
  assert.equal(doc.byId("edit-title").value, "Beta");
  keydown(doc, view, "ArrowLeft", { key: "ArrowLeft" });
  assert.equal(app.state.commandLog[app.state.commandLog.length - 1].commandId, "motion.left");
  assert.equal(doc.byId("edit-title").value, "Alpha");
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
    await tabByName(doc, "Board").click();
    const card = byClass(doc.byId("view"), "exp-board-card");
    assert.ok(card, `board card missing for ${code}`);
    await card.click();
    await flush();
    const focusedCard = byClass(doc.byId("view"), "exp-board-card");
    focusedCard.focus();
    assert.equal(doc.activeElement, focusedCard);
    const event = keydown(doc, focusedCard, code, extras);
    const result = app.engine.getLastResult();
    assert.equal(event.defaultPrevented, true, `${code} should dispatch from a focused board card`);
    assert.notEqual(result.nativeControl, true, `${code} must not be treated as a native control`);
    assert.equal(result.commandId, commandId, code);
  }

  const list = await setup();
  await tabByName(list.doc, "Outline").click();
  const row = byClass(list.doc.byId("view"), "node");
  assert.ok(row);
  row.focus();
  const rowNext = keydown(list.doc, row, "KeyJ", { key: "j" });
  assert.equal(rowNext.defaultPrevented, true);
  assert.equal(list.app.engine.getLastResult().commandId, "motion.next");

  const controls = await setup();
  await tabByName(controls.doc, "Board").click();
  for (const control of [
    byClass(controls.doc.byId("view"), "exp-card-checkbox"),
    controls.doc.byId("reload"),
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
  const view = doc.byId("view");
  keydown(doc, view, "KeyJ", { key: "j" });
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  const firstNode = doc.activeElement;

  keydown(doc, view, "KeyK", { metaKey: true, key: "k" });
  assert.equal(doc.byId("palette-layer").hidden, false);
  assert.equal(doc.activeElement, doc.byId("palette-input"));
  assert.equal(doc.byId("view").getAttribute("inert"), "");
  assert.equal(doc.byId("token").getAttribute("inert"), "");
  assert.equal(doc.byId("palette-input").getAttribute("inert"), null);

  const footerBefore = app.state.commandLog.length;
  doc.byId("palette-footer").focus();
  const footerEnter = keydown(doc, doc.byId("palette-footer"), "Enter", { key: "Enter" });
  assert.equal(footerEnter.defaultPrevented, false);
  assert.equal(app.state.commandLog.length, footerBefore);
  assert.equal(doc.byId("palette-layer").hidden, false);
  assert.equal(doc.activeElement, doc.byId("palette-footer"));
  doc.byId("palette-input").focus();

  let tab = keydown(doc, doc.byId("palette-input"), "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.byId("palette-footer"));
  tab = keydown(doc, doc.byId("palette-footer"), "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.byId("palette-close"));
  tab = keydown(doc, doc.byId("palette-close"), "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.byId("palette-input"));
  tab = keydown(doc, doc.byId("palette-input"), "Tab", { key: "Tab", shiftKey: true });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.byId("palette-close"));
  tab = keydown(doc, doc.byId("palette-close"), "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.byId("palette-input"));

  keydown(doc, doc.byId("palette-input"), "Escape", { key: "Escape" });
  assert.equal(doc.byId("palette-layer").hidden, true);
  assert.equal(doc.byId("view").getAttribute("inert"), null);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  assert.notEqual(doc.activeElement, firstNode);

  keydown(doc, view, "KeyK", { metaKey: true, key: "k" });
  const input = doc.byId("palette-input");
  input.value = "select all visible";
  input.emit("input", { target: input });
  const enter = keydown(doc, input, "Enter", { key: "Enter" });
  assert.equal(enter.defaultPrevented, true);
  assert.equal(doc.byId("palette-layer").hidden, true);
  assert.equal(doc.byId("view").getAttribute("inert"), null);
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
  assert.notEqual(doc.activeElement, oldActive);

  const oldTab = tabByName(doc, "Outline");
  await oldTab.click();
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  assert.notEqual(doc.activeElement, oldTab);

  keydown(doc, view, "Slash", { shiftKey: true, key: "?" });
  assert.equal(doc.byId("help-layer").hidden, false);
  assert.equal(doc.activeElement, doc.byId("help-search"));
  assert.equal(doc.byId("view").getAttribute("inert"), "");
  tab = keydown(doc, doc.byId("help-search"), "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  const helpRemap = allElements(
    doc.byId("help-content"),
    (node) => node.id === "help-remap-open"
  )[0];
  assert.ok(helpRemap);
  assert.equal(doc.activeElement, helpRemap);
  tab = keydown(doc, helpRemap, "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.byId("help-close"));
  tab = keydown(doc, doc.byId("help-close"), "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.byId("help-search"));
  doc.byId("help-close").focus();
  const helpSlash = keydown(doc, doc.byId("help-close"), "Slash", { key: "/" });
  assert.equal(helpSlash.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.byId("help-search"));
  tab = keydown(doc, doc.byId("help-search"), "Tab", { key: "Tab", shiftKey: true });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement, doc.byId("help-close"));
  doc.byId("help-search").value = "status";
  doc.byId("help-search").emit("input", { target: doc.byId("help-search") });
  assert.match(allText(doc.byId("help-content")), /Set status/);
  await doc.byId("help-close").click();
  assert.equal(doc.byId("help-layer").hidden, true);
  assert.equal(doc.byId("view").getAttribute("inert"), null);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  keydown(doc, view, "KeyK", { metaKey: true, key: "k" });
  await doc.byId("palette-close").click();
  assert.equal(doc.byId("palette-layer").hidden, true);
  assert.equal(doc.byId("view").getAttribute("inert"), null);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
});

test("command line routes named commands, map/unmap and reports errors without palette fallback", async () => {
  const { doc, server, app } = await setup();
  const view = doc.byId("view");
  const openColon = () => {
    doc.activeElement = view;
    const event = keydown(doc, view, "Semicolon", { shiftKey: true, key: ":" });
    assert.equal(event.defaultPrevented, true);
    assert.equal(app.paletteModel.getState().commandLine, true);
    assert.equal(doc.byId("palette-layer").hidden, false);
    return doc.byId("palette-input");
  };
  const typeAndEnter = (input, text) => {
    input.value = text;
    input.emit("input", { target: input });
    return keydown(doc, input, "Enter", { key: "Enter" });
  };

  let input = openColon();
  assert.match(input.value, /^:/);
  typeAndEnter(input, ":view outline");
  assert.equal(doc.byId("palette-layer").hidden, true);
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
  assert.equal(doc.byId("palette-layer").hidden, true);
  assert.equal(
    server.state.calls.filter((call) => call.method === "system.ping").length,
    pingBefore + 1
  );
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  input = openColon();
  typeAndEnter(input, ":map Mod+Shift+G task.moveGoal @global");
  assert.equal(doc.byId("palette-layer").hidden, true);
  assert.ok(
    app.keymap
      .bindingsForCommand("task.moveGoal")
      .some((binding) => binding.chord === "Mod+Shift+G" && binding.functional)
  );
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  input = openColon();
  typeAndEnter(input, ":unmap Mod+Shift+G @global");
  assert.equal(doc.byId("palette-layer").hidden, true);
  assert.equal(
    app.keymap.bindingsForCommand("task.moveGoal").some((binding) => binding.chord === "Mod+Shift+G"),
    false
  );

  input = openColon();
  const beforeInvalid = app.state.commandLog.length;
  typeAndEnter(input, ":bogus");
  assert.equal(doc.byId("palette-layer").hidden, false);
  assert.equal(app.paletteModel.getState().commandLine, true);
  assert.equal(doc.activeElement, doc.byId("palette-input"));
  assert.match(doc.byId("announcer").textContent, /Unknown command :bogus/);
  assert.equal(app.state.commandLog.length, beforeInvalid + 1);
  assert.equal(app.state.commandLog[app.state.commandLog.length - 1].commandId, "palette.accept");
  keydown(doc, doc.byId("palette-input"), "Escape", { key: "Escape" });
  assert.equal(doc.byId("palette-layer").hidden, true);

  input = openColon();
  typeAndEnter(input, ":query state:INBOX");
  assert.equal(doc.byId("palette-layer").hidden, true);
  assert.match(doc.byId("announcer").textContent, /Query view is not available/);

  input = openColon();
  typeAndEnter(input, ":undo");
  assert.equal(doc.byId("palette-layer").hidden, true);
  assert.match(doc.byId("announcer").textContent, /Nothing to undo/);
});

test("editor tracks dirty drafts in session memory and gates stale commits with a reason", async () => {
  const { doc, server, app } = await setup();
  const view = doc.byId("view");
  keydown(doc, view, "KeyJ", { key: "j" });
  keydown(doc, view, "KeyE", { key: "e" });
  assert.equal(app.engine.topLayer().kind, "editor");
  assert.equal(doc.activeElement, doc.byId("edit-title"));
  assert.equal(doc.byId("edit-title").value, "Alpha");

  doc.byId("edit-title").value = "Draft";
  doc.byId("edit-title").emit("input", { target: doc.byId("edit-title") });
  assert.equal(app.engine.topLayer().data.dirty, true);
  assert.equal(app.engine.topLayer().data.draft, "Draft");
  assert.equal(app.state.localDrafts.get("task-1"), "Draft");

  keydown(doc, doc.byId("edit-title"), "Escape", { key: "Escape" });
  assert.equal(app.engine.getLayers().length, 0);
  assert.equal(doc.byId("edit-title").value, "Alpha");
  assert.match(doc.byId("edit-status").textContent, /Draft kept in this session/);
  assert.match(doc.byId("announcer").textContent, /Edit cancelled; draft kept in this session/);
  assert.equal(app.state.localDrafts.get("task-1"), "Draft");
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  keydown(doc, view, "KeyE", { key: "e" });
  assert.equal(doc.byId("edit-title").value, "Draft");
  assert.match(doc.byId("edit-status").textContent, /Recovered local draft/);
  assert.equal(app.engine.topLayer().data.dirty, true);

  server.state.snapshot = snapshot("Remote");
  await app.checkConnection();
  assert.equal(app.state.stale, true);
  assert.equal(app.engine.getContext().stale, true);
  const editCallsBefore = server.state.calls.filter(
    (call) => call.method === "node.edit_title"
  ).length;
  const staleCommit = keydown(doc, doc.byId("edit-title"), "Enter", { metaKey: true, key: "Enter" });
  assert.equal(staleCommit.defaultPrevented, true);
  assert.match(doc.byId("announcer").textContent, /stale/i);
  assert.equal(
    server.state.calls.filter((call) => call.method === "node.edit_title").length,
    editCallsBefore
  );
  assert.equal(doc.byId("edit-title").value, "Draft");
  assert.equal(app.engine.topLayer().kind, "editor");
  assert.equal(app.state.localDrafts.get("task-1"), "Draft");

  const { doc: doc2, server: server2, app: app2 } = await setup();
  keydown(doc2, doc2.byId("view"), "KeyJ", { key: "j" });
  keydown(doc2, doc2.byId("view"), "KeyE", { key: "e" });
  doc2.byId("edit-title").value = "Committed draft";
  doc2.byId("edit-title").emit("input", { target: doc2.byId("edit-title") });
  assert.equal(app2.state.localDrafts.get("task-1"), "Committed draft");
  keydown(doc2, doc2.byId("edit-title"), "Enter", { metaKey: true, key: "Enter" });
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
  const view = doc.byId("view");
  keydown(doc, view, "KeyG", { key: "g" });
  assert.equal(app.engine.getIndicator(), "NORMAL g…");
  const nodes = allElements(
    doc.byId("view"),
    (node) => node.tagName === "BUTTON" && node.classList.contains("node")
  );
  await nodes[1].click();
  assert.equal(app.engine.getPending().tokens.length, 0);
  assert.equal(app.engine.getIndicator(), "NORMAL");
  assert.equal(app.state.commandLog.some((entry) => entry.commandId === "view.goTriage"), false);

  await tabByName(doc, "List").click();
  keydown(doc, view, "Digit2", { key: "2" });
  assert.equal(app.engine.getIndicator(), "NORMAL 2");
  await tabByName(doc, "Outline").click();
  assert.equal(app.engine.getPending().count, 0);
  assert.equal(app.engine.getIndicator(), "NORMAL");

  keydown(doc, view, "KeyM", { key: "m" });
  assert.equal(app.engine.getIndicator(), "NORMAL m…");
  doc.emit("focusin", { target: doc.byId("token") });
  assert.equal(app.engine.getPending().tokens.length, 0);
  assert.equal(app.engine.getIndicator(), "NORMAL");

  keydown(doc, view, "Digit4", { key: "4" });
  assert.equal(app.engine.getIndicator(), "NORMAL 4");
  doc.emit("input", { target: doc.byId("edit-title") });
  assert.equal(app.engine.getPending().count, 0);
  assert.equal(app.engine.getIndicator(), "NORMAL");

  keydown(doc, view, "KeyG", { key: "g" });
  const before = app.state.commandLog.length;
  keydown(doc, doc.byId("edit-title"), "KeyX", { key: "x" });
  assert.equal(app.engine.getPending().tokens.length, 0);
  assert.equal(app.engine.getIndicator(), "NORMAL");
  assert.equal(app.state.commandLog.length, before);
});

test("macOS Option resolution ignores non-macOS platforms and AltGraph events", async () => {
  const nonMac = await setup({ platform: "Linux x86_64" });
  const nonMacOption = keydown(
    nonMac.doc,
    nonMac.doc.byId("view"),
    "KeyV",
    { altKey: true, key: "√" }
  );
  assert.equal(nonMacOption.defaultPrevented, false);
  assert.equal(nonMac.app.engine.getLastResult().reason, "composed-key");

  const mac = await setup();
  const altGraphOption = keydown(
    mac.doc,
    mac.doc.byId("view"),
    "KeyV",
    {
      altKey: true,
      key: "√",
      getModifierState: (name) => name === "AltGraph",
    }
  );
  assert.equal(altGraphOption.defaultPrevented, false);
  assert.equal(mac.app.engine.getLastResult().reason, "altgr");
});
