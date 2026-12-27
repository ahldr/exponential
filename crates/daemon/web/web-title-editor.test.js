"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createApp } = require("./app.js");
const Surfaces = require("./surfaces.js");

class FakeElement {
  constructor(tagName, id = "") {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.hidden = false;
    this.disabled = false;
    this.type = "";
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
    this.ownerDocument = null;
    this.parentNode = null;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.selectionDirection = "none";
    const element = this;
    this.classList = {
      add(...classes) {
        const current = element.className ? element.className.split(/\s+/).filter(Boolean) : [];
        for (const name of classes) if (name && !current.includes(name)) current.push(name);
        element.className = current.join(" ");
      },
      remove(...classes) {
        element.className = element.className
          .split(/\s+/)
          .filter((name) => name && !classes.includes(name))
          .join(" ");
      },
      contains(name) {
        return element.className.split(/\s+/).includes(name);
      },
    };
  }

  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }

  setSelectionRange(start, end, direction) {
    this.selectionStart = start;
    this.selectionEnd = end;
    if (direction) this.selectionDirection = direction;
  }

  setAttribute(name, value) {
    const text = String(value);
    this.attributes.set(name, text);
    if (name === "id") {
      this.id = text;
      if (this.ownerDocument && this.ownerDocument.elements) {
        this.ownerDocument.elements.set(this.id, this);
      }
    }
    if (name === "class") this.className = text;
    if (name === "disabled") this.disabled = true;
    if (name === "hidden") this.hidden = true;
    if (name === "value") this.value = text;
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "hidden") this.hidden = false;
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node && typeof node === "object") node.parentNode = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    this.listeners.set(
      type,
      listeners.filter((entry) => entry !== listener)
    );
  }

  emit(type, extra = {}) {
    const event = {
      type,
      target: this,
      defaultPrevented: false,
      stopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      },
      ...extra,
    };
    for (const listener of (this.listeners.get(type) || []).slice()) listener(event);
    return event;
  }

  async click() {
    const event = {
      type: "click",
      target: this,
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      defaultPrevented: false,
      stopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      },
    };
    for (const listener of (this.listeners.get("click") || []).slice()) await listener(event);
    return event;
  }

  set innerHTML(value) {
    throw new Error(`innerHTML is forbidden: ${value}`);
  }

  get innerHTML() {
    throw new Error("innerHTML is forbidden");
  }

  set outerHTML(value) {
    throw new Error(`outerHTML is forbidden: ${value}`);
  }

  insertAdjacentHTML() {
    throw new Error("insertAdjacentHTML is forbidden");
  }
}

class FakeDocument {
  constructor() {
    this.elements = new Map();
    this.listeners = new Map();
    this.activeElement = null;
    this.body = new FakeElement("body");
    this.body.ownerDocument = this;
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
      ["view", "div", {}],
      ["edit-panel", "section", { hidden: true }],
      ["selection-label", "p", {}],
      ["edit-title", "input", {}],
      ["save-title", "button", {}],
      ["edit-status", "p", {}],
      ["commands", "ul", {}],
      ["app-shell", "div", {}],
      ["connection-pill", "div", {}],
      ["banner-region", "div", {}],
      ["connection-gate", "section", { hidden: false }],
      ["sidebar", "nav", {}],
      ["sidebar-toggle", "button", {}],
      ["drawer-scrim", "div", { hidden: true }],
      ["new-task", "button", { disabled: true }],
      ["new-task-reason", "span", {}],
      ["conflicts-nav", "a", {}],
      ["conflicts-count", "span", { hidden: true }],
      ["view-count", "span", {}],
      ["export-csv", "button", { disabled: true }],
      ["export-markdown", "button", { disabled: true }],
      ["peek-region", "div", {}],
      ["modal-root", "div", {}],
      ["toast-viewport", "div", {}],
      ["announcer", "p", {}],
      ["live-polite", "div", {}],
      ["live-assertive", "div", {}],
      ["drafts-section", "section", { hidden: true }],
      ["drafts-list", "ul", {}],
      ["draft-compare", "div", { hidden: true }],
      ["draft-storage-status", "p", { hidden: true }],
    ]) {
      const element = new FakeElement(tag, id);
      Object.assign(element, initial);
      element.ownerDocument = this;
      this.elements.set(id, element);
    }
  }

  querySelector(selector) {
    const id = selector.startsWith("#") ? selector.slice(1) : selector;
    return this.elements.get(id) || null;
  }

  createElement(tagName) {
    const element = new FakeElement(tagName);
    element.ownerDocument = this;
    return element;
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.listeners.set(
      type,
      (this.listeners.get(type) || []).filter((entry) => entry !== listener)
    );
  }

  emit(type, event) {
    for (const listener of (this.listeners.get(type) || []).slice()) listener(event);
  }

  byId(id) {
    return this.elements.get(id);
  }
}

function allElements(node, predicate, found = []) {
  if (node && typeof node === "object") {
    if (predicate(node)) found.push(node);
    for (const child of node.children || []) allElements(child, predicate, found);
  }
  return found;
}

function byClass(node, className) {
  return allElements(node, (element) => element.classList && element.classList.contains(className));
}

function allText(node) {
  if (typeof node === "string") return node;
  if (!node) return "";
  let text = node.textContent || "";
  for (const child of node.children || []) text += allText(child);
  return text;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function rpcResponse(result) {
  return {
    ok: true,
    status: 200,
    async json() {
      return { jsonrpc: "2.0", result: clone(result), id: 1 };
    },
  };
}

function rpcError(code, message, data) {
  return {
    ok: true,
    status: 200,
    async json() {
      return { jsonrpc: "2.0", error: { code, message, ...(data ? { data } : {}) }, id: 1 };
    },
  };
}

function makeSnapshot(options = {}) {
  const title = options.title || "Alpha";
  const revision = options.revision || "file-rev-1";
  const snapshotRevision = options.snapshotRevision || "snap-1";
  return {
    vault: options.vault || "TestVault",
    snapshot_revision: snapshotRevision,
    today: "2026-12-27",
    editing: options.editing !== false,
    files: [{ path: "TODO.org", revision }],
    nodes: [
      {
        path: "TODO.org",
        line: 2,
        byte_start: 10,
        byte_end: 20,
        level: 1,
        id: options.id === null ? null : options.id || "task-1",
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
    ],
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
  };
}

function createServer(snapshot, options = {}) {
  const state = {
    snapshot,
    calls: [],
    ledger: new Map(),
    writes: 0,
    paged: Boolean(options.paged),
    pagedNode: options.pagedNode || null,
  };
  async function handle(request) {
    state.calls.push({
      method: request.method,
      params: request.params ? clone(request.params) : null,
    });
    switch (request.method) {
      case "system.ping":
        return rpcResponse({ status: "ok" });
      case "system.commands":
        return rpcResponse({
          commands: state.paged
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
        });
      case "system.capabilities":
        return rpcResponse(
          state.paged
            ? {
                protocol_version: 1,
                vault: "TestVault",
                vault_id: "vault-paged",
                editing: true,
                previews: true,
                methods: [
                  "system.capabilities",
                  "view.query",
                  "node.detail",
                  "search.query",
                  "diagnostics.list",
                  "mutations.retry_scope",
                  "node.edit_title",
                  "command.preview",
                ],
                limits: { view_page_default: 50 },
              }
            : {
                protocol: 1,
                vault: "TestVault",
                vault_id: "vault-1",
                editing: true,
                previews: true,
                methods: [
                  "vault.snapshot",
                  "mutations.retry_scope",
                  "node.edit_title",
                  "command.preview",
                ],
                limits: {},
              }
        );
      case "mutations.retry_scope":
        return rpcResponse({ retry_scope: "scope-1" });
      case "diagnostics.list":
        return rpcResponse({
          vault: "TestVault",
          coordination_checked: true,
          count: 0,
          diagnostics: [],
        });
      case "view.query": {
        const node = state.pagedNode;
        const isBoard = request.params && request.params.view === "board";
        return rpcResponse({
          view: request.params && request.params.view,
          label: isBoard ? "Board" : "List",
          layout: isBoard ? "board" : "list",
          query: "kind:task archived:false",
          today: "2026-12-27",
          known_revision: "rev-paged-1",
          snapshot_revision: "rev-paged-1",
          files: [{ path: "paged.org", revision: "file-rev-paged-1" }],
          total: 1,
          offset: 0,
          limit: 50,
          returned: 1,
          has_more: false,
          next_cursor: null,
          grouped: true,
          groups: [{ label: isBoard ? "TO DO" : "Paged", total: 1, nodes: [node] }],
        });
      }
      case "node.detail": {
        const node = state.pagedNode;
        return rpcResponse({
          vault: "TestVault",
          node,
          file: { path: "paged.org", revision: "file-rev-paged-1" },
          location: { path: "paged.org", line: node.line, byte_start: node.byte_start, byte_end: node.byte_end, level: 1 },
          span: { byte_start: node.byte_start, byte_end: node.byte_end, subtree_byte_start: node.byte_start, subtree_byte_end: node.byte_end },
          body: { byte_start: node.byte_start, byte_end: node.byte_end, line_start: node.line, line_end: node.line, length_bytes: 0 },
          tags: [],
          local_tags: [],
          properties: [],
          planning: {},
          checklists: [],
          relations: { outgoing: [], incoming: [] },
          activity: [],
          activity_recorded: false,
          diagnostics: [],
          truncated: false,
        });
      }
      case "vault.snapshot": {
        if (request.params && request.params.known_revision === state.snapshot.snapshot_revision) {
          return rpcResponse({
            unchanged: true,
            snapshot_revision: state.snapshot.snapshot_revision,
            today: state.snapshot.today,
          });
        }
        return rpcResponse(state.snapshot);
      }
      case "command.preview": {
        const params = request.params || {};
        if (params.command !== "node.edit_title") {
          return rpcError(-32602, "unregistered command method");
        }
        const body = params.params || {};
        if (
          Object.prototype.hasOwnProperty.call(body, "retry_key") ||
          Object.prototype.hasOwnProperty.call(body, "retry_scope")
        ) {
          return rpcError(-32602, "preview must not contain a retry envelope");
        }
        const node = state.snapshot.nodes.find((entry) => entry.id === body.id);
        const file = node ? state.snapshot.files.find((entry) => entry.path === node.path) : null;
        if (!node || !file || body.expected_revision !== file.revision) {
          return rpcError(-32003, "source revision changed; inspect the source again");
        }
        const changed = body.title !== node.title;
        return rpcResponse({
          command: "node.edit_title",
          changed,
          files: [
            {
              path: node.path,
              current_revision: file.revision,
              after_revision: changed ? `file-rev-${state.writes + 2}` : file.revision,
              changed,
              hunks: changed
                ? [
                    {
                      before_start: node.byte_start,
                      before_end: node.byte_end,
                      after_start: node.byte_start,
                      after_end: node.byte_start + body.title.length,
                      before: node.title,
                      after: body.title,
                    },
                  ]
                : [],
            },
          ],
        });
      }
      case "node.edit_title": {
        const params = request.params || {};
        if (params.retry_scope !== "scope-1") {
          return rpcError(-32004, "retry scope does not match");
        }
        if (typeof params.retry_key !== "string" || !params.retry_key) {
          return rpcError(-32602, "retry_key is required");
        }
        const fingerprint = JSON.stringify(params);
        const prior = state.ledger.get(params.retry_key);
        if (prior) {
          if (prior.fingerprint !== fingerprint) {
            return rpcError(-32004, "retry key already used for a different request");
          }
          if (prior.error) return prior.error;
          return rpcResponse(prior.result);
        }
        const node = state.snapshot.nodes.find((entry) => entry.id === params.id);
        const file = node ? state.snapshot.files.find((entry) => entry.path === node.path) : null;
        if (!node || !file || params.expected_revision !== file.revision) {
          const error = rpcError(-32003, "source revision changed; inspect the source again");
          state.ledger.set(params.retry_key, { fingerprint, error });
          return error;
        }
        const changed = params.title !== node.title;
        if (changed) {
          const next = clone(state.snapshot);
          state.writes += 1;
          next.snapshot_revision = `snap-${state.writes + 1}`;
          next.files[0].revision = `file-rev-${state.writes + 1}`;
          next.nodes[0].title = params.title;
          state.snapshot = next;
        }
        const result = {
          changed,
          id: params.id,
          path: "TODO.org",
          revision: state.snapshot.files[0].revision,
          files: [
            {
              path: "TODO.org",
              before_revision: file.revision,
              after_revision: state.snapshot.files[0].revision,
              changed,
            },
          ],
        };
        state.ledger.set(params.retry_key, { fingerprint, result });
        return rpcResponse(result);
      }
      default:
        return rpcError(-32601, "method not found");
    }
  }
  return { state, handle };
}

function createGate(method, mode) {
  let enter;
  let release;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  const released = new Promise((resolve) => {
    release = resolve;
  });
  return { method, mode, used: false, entered, released, enter, release };
}

function createClient(server, options = {}) {
  const gates = options.gates || [];
  const sent = [];
  return {
    sent,
    async fetch(url, init) {
      const request = JSON.parse(init.body);
      sent.push({ method: request.method, params: request.params ? clone(request.params) : null });
      const gate = gates.find((entry) => entry.method === request.method && !entry.used);
      if (gate) gate.used = true;
      if (gate && gate.mode === "before") {
        gate.enter();
        await gate.released;
      }
      if (gate && gate.mode === "after") {
        const response = await server.handle(request);
        gate.enter();
        await gate.released;
        return response;
      }
      return server.handle(request);
    },
  };
}

function createClock() {
  let now = 0;
  let nextTimer = 1;
  const tasks = new Map();
  return {
    setTimeout(callback, milliseconds) {
      const id = nextTimer;
      nextTimer += 1;
      tasks.set(id, { callback, at: now + Math.max(0, Number(milliseconds) || 0) });
      return id;
    },
    clearTimeout(id) {
      tasks.delete(id);
    },
    advance(milliseconds) {
      now += milliseconds;
      const due = Array.from(tasks.entries())
        .filter(([, task]) => task.at <= now)
        .sort((left, right) => left[1].at - right[1].at);
      for (const [id, task] of due) {
        if (!tasks.has(id)) continue;
        tasks.delete(id);
        task.callback();
      }
    },
  };
}

function memoryStorage() {
  const data = new Map();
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

async function settle() {
  for (let index = 0; index < 16; index += 1) await Promise.resolve();
}

function setup(server, options = {}) {
  const doc = new FakeDocument();
  const clock = createClock();
  const client = createClient(server, options);
  let retryCounter = 0;
  const win = {
    navigator: {
      platform: "MacIntel",
      clipboard: {
        writes: [],
        async writeText(value) {
          win.navigator.clipboard.writes.push(value);
        },
      },
    },
    crypto: {
      randomUUID: () => {
        retryCounter += 1;
        return `retry-${retryCounter}`;
      },
    },
  };
  if (options.storage) win.localStorage = options.storage;
  if (options.pathname) win.location = { pathname: options.pathname, href: `http://127.0.0.1:4321${options.pathname}` };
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
  harness.doc.byId("token").value = "secret-token";
  await harness.doc.byId("connect").click();
  await settle();
}

async function selectOutlineTask(harness) {
  const tab = harness.doc
    .byId("tabs")
    .children.find((button) => button.textContent === "Outline");
  assert.ok(tab, "missing Outline tab");
  await tab.click();
  const node = byClass(harness.doc.byId("view"), "node")[0];
  assert.ok(node, "missing task row");
  await node.click();
}

async function selectBoardTask(harness) {
  const tab = harness.doc
    .byId("tabs")
    .children.find((button) => button.textContent === "Board");
  assert.ok(tab, "missing Board tab");
  await tab.click();
  const card = byClass(harness.doc.byId("view"), "exp-board-card")[0];
  assert.ok(card, "missing board card");
  await card.click();
}

function keydown(doc, target, code, extras = {}) {
  const event = {
    type: "keydown",
    target,
    code,
    key: extras.key || "",
    keyCode: extras.keyCode || 0,
    ctrlKey: Boolean(extras.ctrlKey),
    metaKey: Boolean(extras.metaKey),
    altKey: Boolean(extras.altKey),
    shiftKey: Boolean(extras.shiftKey),
    repeat: Boolean(extras.repeat),
    isComposing: Boolean(extras.isComposing),
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    getModifierState: extras.getModifierState,
  };
  doc.emit("keydown", event);
  return event;
}

function countSent(client, method) {
  return client.sent.filter((entry) => entry.method === method).length;
}

function inlineEditorFor(doc, surface) {
  const roots = [doc.byId("view"), doc.byId("peek-region")];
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

function typeInto(doc, input, value) {
  input.value = value;
  input.selectionStart = value.length;
  input.selectionEnd = value.length;
  input.emit("input", { target: input });
}

test("inline row editor is IME-safe, previews and applies with captured revision, suppresses duplicates and confirms only after refresh", async () => {
  const server = createServer(makeSnapshot());
  const gates = [];
  const harness = setup(server, { gates });
  await connect(harness);
  await selectOutlineTask(harness);
  const view = harness.doc.byId("view");

  keydown(harness.doc, view, "KeyE", { key: "e" });
  assert.equal(harness.app.engine.topLayer().kind, "editor");
  const editor = inlineEditorFor(harness.doc, "row");
  assert.ok(editor, "expected inline row title editor");
  const row = byClass(view, "exp-row")[0];
  assert.ok(byClass(row, "exp-inline-title-editor").includes(editor));
  const input = harness.doc.byId("edit-title");
  assert.equal(harness.doc.activeElement, input);
  assert.equal(input.value, "Alpha");
  assert.equal(editor.getAttribute("data-node-id"), "task-1");

  typeInto(harness.doc, input, "Beta");
  const logBefore = harness.app.state.commandLog.length;
  harness.doc.emit("compositionstart", {});
  const composingEnter = keydown(harness.doc, input, "Enter", { key: "Enter", isComposing: true });
  const composingEsc = keydown(harness.doc, input, "Escape", { key: "Escape", isComposing: true });
  assert.equal(composingEnter.defaultPrevented, false);
  assert.equal(composingEsc.defaultPrevented, false);
  harness.doc.emit("compositionend", {});
  keydown(harness.doc, input, "KeyProcess", { key: "Process", keyCode: 229 });
  keydown(harness.doc, input, "Enter", { key: "Enter", keyCode: 229 });
  keydown(harness.doc, input, "Dead", { key: "Dead" });
  keydown(harness.doc, input, "KeyE", { key: "e" });
  keydown(harness.doc, input, "Enter", {
    key: "Enter",
    ctrlKey: true,
    altKey: true,
    getModifierState: (name) => name === "AltGraph",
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
  assert.equal(input.disabled, true);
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
  assert.equal(harness.doc.byId("edit-status").textContent, "Saving…");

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
  assert.equal(harness.doc.byId("announcer").textContent.includes("Saved"), false);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);

  refreshGate.release();
  await firstEnter;
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "confirmed");
  assert.equal(inlineEditorFor(harness.doc, "row"), null);
  assert.ok(allText(view).includes("Beta"));
  assert.ok(harness.doc.byId("edit-status").textContent.includes("Saved and reloaded current vault. File revision file-rev-2."));
  assert.equal(harness.doc.byId("announcer").textContent, "Saved.");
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
  const view = harness.doc.byId("view");
  const input = harness.doc.byId("edit-title");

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
  assert.equal(harness.doc.byId("edit-title").value, "Alpha");
  assert.equal(harness.app.state.localDrafts.get("task-1"), "Card draft");
  assert.equal(server.state.calls.filter((call) => call.method === "command.preview").length, 0);
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 0);
  assert.ok(harness.doc.activeElement.classList.contains("exp-board-card"));

  keydown(harness.doc, view, "KeyE", { key: "e" });
  const reopened = inlineEditorFor(harness.doc, "board-card");
  assert.ok(reopened);
  assert.equal(harness.doc.byId("edit-title").value, "Card draft");
  assert.match(harness.doc.byId("edit-status").textContent, /Recovered local draft/);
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
  const view = harness.doc.byId("view");
  const input = harness.doc.byId("edit-title");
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
  assert.equal(harness.doc.byId("edit-status").textContent, "This file changed. Your draft is here.");
  assert.equal(harness.doc.byId("live-assertive").textContent, "This file changed. Your draft is here.");
  assert.equal(inlineEditorFor(harness.doc, "row") !== null, true);
  const reload = byClass(view, "exp-inline-title-reload")[0];
  assert.ok(reload);
  assert.equal(reload.hidden, false);
  assert.equal(reload.textContent, "Reload latest");
  const copyMine = byClass(view, "exp-inline-title-copy")[0];
  assert.ok(copyMine);
  await copyMine.click();
  await settle();
  assert.deepEqual(harness.win.navigator.clipboard.writes, ["Draft keeps text"]);

  await reload.click();
  await settle();
  assert.equal(harness.app.state.stale, false);
  assert.equal(harness.doc.byId("stale").hidden, true);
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
  assert.ok(harness.doc.byId("edit-status").textContent.includes("file-rev-3"));
});

test("read-only snapshots and unmanaged nodes refuse title editing with no RPC or DOM editor", async () => {
  const readOnlyServer = createServer(makeSnapshot({ editing: false }));
  const readOnly = setup(readOnlyServer);
  await connect(readOnly);
  await selectOutlineTask(readOnly);
  keydown(readOnly.doc, readOnly.doc.byId("view"), "KeyE", { key: "e" });
  await settle();
  assert.match(readOnly.doc.byId("announcer").textContent, /read-only/i);
  assert.equal(inlineEditorFor(readOnly.doc, "row"), null);
  assert.equal(countSent(readOnly.client, "command.preview"), 0);
  assert.equal(countSent(readOnly.client, "node.edit_title"), 0);
  assert.equal(readOnly.app.engine.getLayers().length, 0);

  const unmanagedServer = createServer(makeSnapshot({ id: null }));
  const unmanaged = setup(unmanagedServer);
  await connect(unmanaged);
  await selectOutlineTask(unmanaged);
  keydown(unmanaged.doc, unmanaged.doc.byId("view"), "KeyE", { key: "e" });
  await settle();
  assert.match(unmanaged.doc.byId("announcer").textContent, /no Org ID/i);
  assert.match(unmanaged.doc.byId("announcer").textContent, /no changes were written/i);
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
  const server = createServer(makeSnapshot(), { paged: true, pagedNode });
  const harness = setup(server, { pathname: "/tasks" });
  await connect(harness);
  assert.equal(harness.app.state.mode, "paged");
  const view = harness.doc.byId("view");
  await view.focus();
  keydown(harness.doc, view, "KeyJ", { key: "j" });
  keydown(harness.doc, view, "KeyE", { key: "e" });
  await settle();
  assert.match(harness.doc.byId("announcer").textContent, /read-only/i);
  assert.equal(inlineEditorFor(harness.doc, "row"), null);

  const boardTab = harness.doc
    .byId("tabs")
    .children.find((button) => button.textContent === "Board");
  await boardTab.click();
  await settle();
  assert.equal(harness.app.state.mode, "paged");
  const card = byClass(harness.doc.byId("view"), "exp-board-card")[0];
  assert.ok(card);
  await card.click();
  keydown(harness.doc, harness.doc.byId("view"), "KeyE", { key: "e" });
  await settle();
  assert.equal(inlineEditorFor(harness.doc, "board-card"), null);

  const peekButton = byClass(harness.doc.byId("view"), "exp-card-peek")[0];
  await peekButton.click();
  await settle();
  await settle();
  assert.equal(harness.app.state.peekOpen, true);
  const peek = harness.doc.byId("peek-region").children[0];
  assert.ok(peek);
  keydown(harness.doc, peek, "KeyE", { key: "e" });
  await settle();
  assert.match(harness.doc.byId("announcer").textContent, /read-only/i);
  assert.equal(inlineEditorFor(harness.doc, "peek"), null);

  await harness.app.executeCommand(
    "detail.open",
    { kind: "nodes", ids: ["task-paged"], count: 1 },
    { source: "key", args: {} }
  );
  await settle();
  await settle();
  assert.ok(allText(harness.doc.byId("view")).includes("Paged task"));
  harness.doc.byId("view").focus();
  keydown(harness.doc, harness.doc.byId("view"), "KeyE", { key: "e" });
  await settle();
  assert.match(harness.doc.byId("announcer").textContent, /read-only/i);
  assert.equal(inlineEditorFor(harness.doc, "detail"), null);

  const forbidden = harness.client.sent.filter(
    (entry) => entry.method === "command.preview" || entry.method === "node.edit_title"
  );
  assert.equal(forbidden.length, 0);
  assert.equal(server.state.calls.filter((call) => call.method === "command.preview").length, 0);
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 0);
});

test("peek and detail surface primitives host the provided inline title editor", () => {
  for (const render of [
    (doc, editor) =>
      Surfaces.peekPanel(doc, {
        id: "task-peek",
        title: "Peek title",
        key: "P-1",
        state: { keyword: "TODO" },
        titleEditor: editor,
      }),
    (doc, editor) => Surfaces.detailPage(doc, { title: "Detail title", titleEditor: editor }),
  ]) {
    const doc = new FakeDocument();
    const editor = doc.createElement("div");
    editor.className = "exp-inline-title-editor";
    editor.setAttribute("data-inline-title-editor", "true");
    const root = render(doc, editor);
    assert.ok(byClass(root, "exp-inline-title-heading").length === 1);
    assert.ok(
      allElements(root, (element) => element === editor).length === 1,
      "surface must host the title editor"
    );
    assert.ok(allText(root).includes("title"));
  }
});
