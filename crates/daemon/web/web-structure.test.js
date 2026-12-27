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
    this._disabled = false;
    this.readOnly = false;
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

  get disabled() {
    return Boolean(this._disabled);
  }

  set disabled(value) {
    const next = Boolean(value);
    const becameDisabled = next && !this._disabled;
    this._disabled = next;
    if (
      becameDisabled &&
      this.ownerDocument &&
      this.ownerDocument.activeElement === this
    ) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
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
      ["main-content", "main", {}],
      ["edit-panel", "section", { hidden: true }],
      ["selection-label", "p", {}],
      ["edit-title", "input", {}],
      ["save-title", "button", {}],
      ["edit-status", "p", {}],
      ["commands", "ul", {}],
      ["app-shell", "div", {}],
      ["connection-pill", "div", {}],
      ["banner-region", "div", {}],
      ["title-feedback", "p", { hidden: true }],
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
      ["peek-toggle", "button", {}],
      ["modal-root", "div", {}],
      ["toast-viewport", "div", {}],
      ["announcer", "p", {}],
      ["live-polite", "div", {}],
      ["live-assertive", "div", {}],
      ["drafts-section", "section", { hidden: true }],
      ["drafts-list", "ul", {}],
      ["draft-compare", "div", { hidden: true }],
      ["draft-storage-status", "p", { hidden: true }],
      ["history-feedback", "p", { hidden: true }],
      ["history-undo", "button", {}],
      ["history-redo", "button", {}],
      ["history-undo-reason", "span", {}],
      ["history-redo-reason", "span", {}],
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
      ["mode-indicator", "p", { textContent: "NORMAL" }],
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
  const failures = options.failures || [];
  const sent = [];
  return {
    sent,
    failures,
    async fetch(url, init) {
      const request = JSON.parse(init.body);
      sent.push({ method: request.method, params: request.params ? clone(request.params) : null });
      const failure = failures.find((entry) => entry.method === request.method && !entry.used);
      if (failure) {
        failure.used = true;
        if (failure.status) {
          return {
            ok: false,
            status: failure.status,
            async json() {
              return {};
            },
          };
        }
        if (failure.transport) throw new Error(failure.message || "network error");
        return rpcError(failure.code, failure.message, failure.data);
      }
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
  const listeners = new Map();
  const historyCalls = [];
  const pathname = options.pathname || "/";
  const location = {
    origin: "http://127.0.0.1:4321",
    pathname,
    search: "",
    href: `http://127.0.0.1:4321${pathname}`,
  };
  const updateLocation = (url) => {
    const text = String(url);
    const index = text.indexOf("?");
    location.pathname = index < 0 ? text : text.slice(0, index);
    location.search = index < 0 ? "" : text.slice(index);
    location.href = `${location.origin}${text}`;
  };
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
    location,
    historyCalls,
    history: {
      pushState(state, title, url) {
        historyCalls.push({ type: "pushState", url });
        updateLocation(url);
      },
      replaceState(state, title, url) {
        historyCalls.push({ type: "replaceState", url });
        updateLocation(url);
      },
    },
    addEventListener(type, listener) {
      const list = listeners.get(type) || [];
      list.push(listener);
      listeners.set(type, list);
    },
    emit(type, event) {
      for (const listener of (listeners.get(type) || []).slice()) listener(event || { type });
    },
  };
  if (typeof options.innerWidth === "number") win.innerWidth = options.innerWidth;
  if (options.storage) win.localStorage = options.storage;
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


function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function makeNodes() {
  const base = (overrides) => ({
    path: "work.org",
    line: 1,
    byte_start: 0,
    byte_end: 10,
    level: 1,
    id: null,
    parent_id: null,
    parent_is_external: false,
    title: "Untitled",
    kind: "task",
    keyword: "TODO",
    is_terminal: false,
    priority: null,
    exp_key: null,
    rank: null,
    energy: null,
    scheduled: null,
    deadline: null,
    closed: null,
    tags: [],
    archived: false,
    epic: "Work",
    ...overrides,
  });
  return [
    base({ id: "one", exp_key: "ONE-1", title: "One", line: 2, byte_start: 0, byte_end: 10 }),
    base({ id: "two", exp_key: "TWO-1", title: "Two", line: 10, byte_start: 100, byte_end: 110 }),
    base({
      id: "child",
      exp_key: "CHILD-1",
      title: "Child",
      level: 2,
      parent_id: "two",
      line: 20,
      byte_start: 200,
      byte_end: 210,
    }),
    base({ id: "three", exp_key: "THREE-1", title: "Three", keyword: "NEXT", line: 30, byte_start: 300, byte_end: 310 }),
    base({
      id: "other",
      exp_key: "OTHER-1",
      title: "Other file task",
      path: "notes.org",
      line: 2,
      byte_start: 0,
      byte_end: 10,
      epic: "",
    }),
  ];
}

function createStructureServer(options = {}) {
  const state = {
    nodes: makeNodes(),
    revision: 1,
    snapshotRevision: "rev-paged-1",
    editing: options.editing !== false,
    titleEditing: options.titleEditing !== false,
    calls: [],
    ledger: new Map(),
    history: [],
    previewResult: null,
  };
  const canWrite = () => state.editing;
  function fileRevision() {
    return `file-rev-paged-${state.revision}`;
  }
  function bump() {
    state.revision += 1;
    state.snapshotRevision = `rev-paged-${state.revision}`;
  }
  function nodeById(id) {
    return state.nodes.find((node) => node.id === id) || null;
  }
  function subtreeIds(id) {
    const result = new Set([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const node of state.nodes) {
        if (node.parent_id && result.has(node.parent_id) && !result.has(node.id)) {
          result.add(node.id);
          changed = true;
        }
      }
    }
    return result;
  }
  function applyStructure(command, params) {
    if (command === "node.reorder_subtree") {
      const source = nodeById(params.id);
      const anchor = nodeById(params.before || params.after);
      if (!source || !anchor) return false;
      const moving = subtreeIds(source.id);
      const movingNodes = state.nodes.filter((node) => moving.has(node.id));
      const remaining = state.nodes.filter((node) => !moving.has(node.id));
      const anchorIndex = remaining.findIndex((node) => node.id === anchor.id);
      let insertAt = params.before ? anchorIndex : anchorIndex + 1;
      const firstSourceIndex = state.nodes.findIndex((node) => node.id === source.id);
      const anchorOriginalIndex = state.nodes.findIndex((node) => node.id === anchor.id);
      if ((params.before && firstSourceIndex > anchorOriginalIndex) || (params.after && firstSourceIndex < anchorOriginalIndex)) {
        // no-op direction check handled by placement below using original order
      }
      if (params.before && firstSourceIndex < anchorOriginalIndex) insertAt = anchorIndex;
      if (params.after && firstSourceIndex > anchorOriginalIndex) insertAt = anchorIndex + 1;
      // For reordering source before anchor when source already before, backend returns no-op; emulate revision unchanged.
      if (params.after && firstSourceIndex + 1 === anchorOriginalIndex) return false;
      if (params.before && anchorOriginalIndex + 1 === firstSourceIndex) return false;
      remaining.splice(insertAt, 0, ...movingNodes);
      state.nodes = remaining;
    } else if (command === "node.set_parent") {
      const source = nodeById(params.id);
      const parent = nodeById(params.parent);
      if (!source || !parent) return false;
      source.parent_id = parent.id;
      source.level = parent.level + 1;
    } else if (command === "node.promote_subtree" || command === "node.demote_subtree") {
      const source = nodeById(params.id);
      if (!source) return false;
      const delta = command === "node.demote_subtree" ? 1 : -1;
      const ids = subtreeIds(source.id);
      for (const node of state.nodes) {
        if (ids.has(node.id)) {
          if (node.level + delta < 1) return null;
          node.level += delta;
        }
      }
    } else {
      return null;
    }
    // Reassign source-order byte positions.
    for (const path of new Set(state.nodes.map((node) => node.path))) {
      const fileNodes = state.nodes.filter((node) => node.path === path);
      fileNodes.forEach((node, index) => {
        node.byte_start = index * 100;
        node.byte_end = node.byte_start + 10;
      });
    }
    bump();
    return true;
  }
  async function handle(request) {
    state.calls.push({ method: request.method, params: request.params ? clone(request.params) : null });
    const params = request.params || {};
    switch (request.method) {
      case "system.ping":
        return rpcResponse({ status: "ok" });
      case "system.commands":
        return rpcResponse({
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
      case "system.capabilities":
        return rpcResponse({
          protocol_version: 1,
          vault: "TestVault",
          vault_id: "vault-structure",
          editing: state.editing,
          previews: state.editing,
          undo: state.editing,
          methods: [
            "system.capabilities",
            "system.commands",
            "system.ping",
            "view.query",
            "node.detail",
            "search.query",
            "diagnostics.list",
            "changes.poll",
            ...(state.editing
              ? [
                  "mutations.retry_scope",
                  ...(state.titleEditing ? ["node.edit_title"] : []),
                  "command.preview",
                  "history.undo",
                  "history.redo",
                  "node.promote_subtree",
                  "node.demote_subtree",
                  "node.reorder_subtree",
                  "node.set_parent",
                ]
              : []),
          ],
          limits: { view_page_default: 50, history_entries: 200, history_bytes: 20 * 1024 * 1024 },
        });
      case "mutations.retry_scope":
        if (!state.editing) return rpcError(-32601, "method not found");
        return rpcResponse({ retry_scope: "scope-structure" });
      case "diagnostics.list":
        return rpcResponse({ vault: "TestVault", coordination_checked: true, count: 0, diagnostics: [] });
      case "changes.poll":
        return rpcResponse({ events: [], cursor: "cursor-1", resync_required: false });
      case "view.query": {
        const view = params.view || (params.query && params.query.includes("kind:task") ? "list" : "outline");
        let layout = "list";
        let label = "List";
        let groups = null;
        if (params.view === "outline") {
          layout = "outline";
          label = "Outline";
          groups = [
            { label: "work.org", total: state.nodes.filter((n) => n.path === "work.org").length, nodes: state.nodes.filter((n) => n.path === "work.org") },
            { label: "notes.org", total: state.nodes.filter((n) => n.path === "notes.org").length, nodes: state.nodes.filter((n) => n.path === "notes.org") },
          ].filter((group) => group.nodes.length > 0);
        } else if (params.view === "board") {
          layout = "board";
          label = "Board";
          groups = [{ label: "TO DO", total: state.nodes.filter((n) => n.keyword === "TODO").length, nodes: state.nodes.filter((n) => n.keyword === "TODO") }];
        } else if (params.view === "list" || params.view === "all-tasks") {
          layout = "list";
          label = "List";
        } else {
          layout = "list";
          label = "Outline";
          groups = [{ label: "work.org", total: state.nodes.filter((n) => n.path === "work.org").length, nodes: state.nodes.filter((n) => n.path === "work.org") }];
        }
        const nodes = clone(state.nodes);
        const response = {
          view: params.view || null,
          label,
          layout,
          query: "archived:false",
          today: "2026-12-27",
          known_revision: state.snapshotRevision,
          snapshot_revision: state.snapshotRevision,
          files: [{ path: "work.org", revision: fileRevision() }, { path: "notes.org", revision: fileRevision() }],
          total: nodes.length,
          offset: 0,
          limit: 50,
          returned: nodes.length,
          has_more: false,
          next_cursor: null,
          grouped: Boolean(groups),
        };
        if (groups) {
          response.groups = clone(groups);
        } else {
          response.nodes = nodes;
        }
        return rpcResponse(response);
      }
      case "command.preview": {
        const command = params.command;
        const body = params.params || {};
        if (!["node.promote_subtree", "node.demote_subtree", "node.reorder_subtree", "node.set_parent"].includes(command)) {
          return rpcError(-32602, "unregistered command method");
        }
        if ("retry_scope" in body || "retry_key" in body) {
          return rpcError(-32602, "preview must not contain a retry envelope");
        }
        const node = nodeById(body.id);
        const expected = body.expected_revisions || {};
        if (!node || expected[node.path] !== fileRevision()) {
          return rpcError(-32003, "source revision changed; inspect the source again");
        }
        const changed = true;
        return rpcResponse({
          command,
          changed,
          id: body.id,
          files: [
            {
              path: node.path,
              revision: fileRevision(),
              after_revision: `file-rev-paged-${state.revision + 1}`,
              changed,
              hunks: [],
            },
          ],
        });
      }
      case "node.promote_subtree":
      case "node.demote_subtree":
      case "node.reorder_subtree":
      case "node.set_parent": {
        if (!canWrite()) return rpcError(-32011, "read-only vault");
        if (params.retry_scope !== "scope-structure") {
          return rpcError(-32004, "retry scope does not match");
        }
        if (typeof params.retry_key !== "string" || !params.retry_key) {
          return rpcError(-32602, "retry_key is required");
        }
        const fingerprint = JSON.stringify({ method: request.method, params });
        const prior = state.ledger.get(params.retry_key);
        if (prior) {
          if (prior.fingerprint !== fingerprint) {
            return rpcError(-32004, "retry key already used for a different request");
          }
          return rpcResponse(prior.result);
        }
        const node = nodeById(params.id);
        const expected = params.expected_revisions || {};
        if (!node || expected[node.path] !== fileRevision()) {
          const error = rpcError(-32003, "source revision changed; inspect the source again");
          state.ledger.set(params.retry_key, { fingerprint, error });
          return error;
        }
        const beforeRevision = fileRevision();
        const beforeNodes = clone(state.nodes);
        const beforeSnapshot = state.snapshotRevision;
        const outcome = applyStructure(request.method, params);
        if (outcome === null) {
          const error = rpcError(-32003, "invalid structure change");
          state.ledger.set(params.retry_key, { fingerprint, error });
          return error;
        }
        const changed = Boolean(outcome);
        if (changed) {
          state.history.push({
            command: request.method,
            path: node.path,
            beforeRevision,
            afterRevision: fileRevision(),
            beforeNodes,
            afterNodes: clone(state.nodes),
            beforeSnapshot,
            afterSnapshot: state.snapshotRevision,
          });
        }
        const result = {
          changed,
          id: params.id,
          path: node.path,
          revision: fileRevision(),
          files: [
            {
              path: node.path,
              before_revision: changed ? beforeRevision : fileRevision(),
              after_revision: fileRevision(),
              changed,
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: "browser-preview",
          undo_token: changed ? `undo-${state.history.length}` : null,
        };
        state.ledger.set(params.retry_key, { fingerprint, result });
        return rpcResponse(result);
      }
      case "history.undo":
      case "history.redo": {
        if (params.retry_scope !== "scope-structure") return rpcError(-32004, "retry scope does not match");
        const undo = request.method === "history.undo";
        const entry = undo ? state.history.pop() : null;
        if (!entry) return rpcError(-32602, undo ? "nothing to undo" : "nothing to redo");
        if (undo) {
          state.nodes = clone(entry.beforeNodes);
          state.snapshotRevision = entry.beforeSnapshot;
          state.revision -= 1;
        }
        return rpcResponse({
          changed: true,
          files: [
            {
              path: entry.path,
              before_revision: undo ? entry.afterRevision : entry.beforeRevision,
              after_revision: undo ? entry.beforeRevision : entry.afterRevision,
              changed: true,
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: "browser-preview",
        });
      }
      default:
        return rpcError(-32601, "method not found");
    }
  }
  return { state, handle };
}

function rowForNode(doc, id) {
  return allElements(doc.byId("view"), (node) => node.classList && node.classList.contains("exp-row") && node.getAttribute("data-id") === id)[0] || null;
}

function rowIds(doc) {
  return allElements(doc.byId("view"), (node) => node.classList && node.classList.contains("exp-row")).map((row) => row.getAttribute("data-id"));
}

function chooseTab(harness, label) {
  return harness.doc.byId("tabs").children.find((button) => button.textContent === label);
}

async function openView(harness, label, pathname) {
  await connect(harness);
  if (pathname) {
    await harness.app.navigate(pathname);
    await settle();
  } else if (label) {
    const tab = chooseTab(harness, label);
    assert.ok(tab, `missing tab ${label}`);
    await tab.click();
    await settle();
  }
}

test("fold toggle via keyboard, group header and palette persists device-locally per view and announces collapsed branches", async () => {
  const server = createStructureServer();
  const storage = memoryStorage();
  const harness = setup(server, { pathname: "/outline", storage });
  await openView(harness);
  const doc = harness.doc;
  assert.equal(doc.byId("vault-label").textContent.includes("structure edits"), true);
  assert.ok(rowForNode(doc, "child"));

  keydown(doc, doc.byId("view"), "KeyG", { key: "g" });
  keydown(doc, doc.byId("view"), "KeyG", { key: "g" });
  await settle();
  // active first row one has no children; z a toggles its group
  keydown(doc, doc.byId("view"), "KeyZ", { key: "z" });
  keydown(doc, doc.byId("view"), "KeyA", { key: "a" });
  await settle();
  assert.equal(rowForNode(doc, "one"), null);
  assert.equal(doc.byId("announcer").textContent, "Collapsed group work.org.");
  const header = byClass(doc.byId("view"), "exp-group-header-title")[0];
  assert.equal(header.getAttribute("aria-expanded"), "false");
  assert.equal(header.getAttribute("data-group"), "work.org");
  const stored = JSON.parse(storage.getItem("exponential.web.display.vault-structure").replace(/^$/, "{}") || storage.data.get("exponential.web.display.vault-structure"));
  assert.ok(Array.isArray(stored["view:outline"].collapsed));
  assert.ok(stored["view:outline"].collapsed.includes("group:work.org"));

  // Clicking the header expands it through the same command.
  await header.click();
  await settle();
  assert.ok(rowForNode(doc, "child"));

  // Select branch parent "two" and collapse its branch with z a, then expand.
  const twoRow = rowForNode(doc, "two");
  await byClass(twoRow, "node")[0].click();
  await settle();
  keydown(doc, doc.byId("view"), "KeyZ", { key: "z" });
  keydown(doc, doc.byId("view"), "KeyA", { key: "a" });
  await settle();
  assert.ok(rowForNode(doc, "two"));
  assert.equal(rowForNode(doc, "child"), null);
  assert.equal(doc.byId("announcer").textContent, "Collapsed Two branch.");
  const foldButton = byClass(rowForNode(doc, "two"), "exp-row-fold")[0];
  assert.ok(foldButton);
  assert.equal(foldButton.getAttribute("aria-expanded"), "false");
  await foldButton.click();
  await settle();
  assert.ok(rowForNode(doc, "child"));
  assert.equal(doc.byId("announcer").textContent, "Expanded Two branch.");
  assert.equal(countSent(harness.client, "node.promote_subtree"), 0);

  // Device storage persists a fresh session's folded state for the same view.
  keydown(doc, doc.byId("view"), "KeyG", { key: "g" });
  await settle();
  const twoAgain = rowForNode(doc, "two");
  await byClass(twoAgain, "node")[0].click();
  await settle();
  keydown(doc, doc.byId("view"), "KeyZ", { key: "z" });
  keydown(doc, doc.byId("view"), "KeyA", { key: "a" });
  await settle();
  assert.equal(rowForNode(doc, "child"), null);
  const restarted = setup(createStructureServer(), { pathname: "/outline", storage });
  await openView(restarted);
  assert.equal(rowForNode(restarted.doc, "child"), null);
  assert.equal(rowForNode(restarted.doc, "two").getAttribute("aria-expanded"), null);

  // Palette parity runs fold.toggle on the active item without RPC writes.
  const paletteHarness = setup(createStructureServer(), { pathname: "/outline", storage: memoryStorage() });
  await openView(paletteHarness);
  const pdoc = paletteHarness.doc;
  await byClass(rowForNode(pdoc, "two"), "node")[0].click();
  await settle();
  keydown(pdoc, pdoc.byId("view"), "KeyK", { key: "k", metaKey: true });
  await settle();
  pdoc.byId("palette-input").value = "fold";
  pdoc.byId("palette-input").emit("input", { target: pdoc.byId("palette-input") });
  await settle();
  keydown(pdoc, pdoc.byId("palette-input"), "Enter", { key: "Enter" });
  await settle();
  assert.equal(rowForNode(pdoc, "child"), null);
  assert.match(pdoc.byId("announcer").textContent, /Collapsed Two branch/);
  assert.equal(countSent(paletteHarness.client, "command.preview"), 0);
});

test("promote and demote keyboard and palette commands preview, apply with captured revision, refresh and undo", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  const childRow = rowForNode(doc, "child");
  await byClass(childRow, "node")[0].click();
  await settle();
  keydown(doc, doc.byId("view"), "Comma", { key: "<", shiftKey: true });
  keydown(doc, doc.byId("view"), "Comma", { key: "<", shiftKey: true });
  await settle();
  await settle();
  await settle();
  const previewCall = harness.client.sent.find((entry) => entry.method === "command.preview");
  const applyCall = harness.client.sent.find((entry) => entry.method === "node.promote_subtree");
  assert.deepEqual(previewCall.params, {
    command: "node.promote_subtree",
    params: { id: "child", expected_revisions: { "work.org": "file-rev-paged-1" } },
  });
  assert.deepEqual(applyCall.params, {
    retry_scope: "scope-structure",
    retry_key: "retry-1",
    id: "child",
    expected_revisions: { "work.org": "file-rev-paged-1" },
    actor_label: "browser-preview",
  });
  assert.equal(server.state.nodes.find((node) => node.id === "child").level, 1);
  assert.equal(doc.byId("announcer").textContent, "Promote task saved.");
  // Selection and focus stay on the promoted row after refresh.
  assert.equal(harness.app.state.selectedKey, "work.org\u0000200");
  assert.equal(doc.activeElement, byClass(rowForNode(doc, "child"), "node")[0]);
  assert.equal(harness.app.state.history.canUndo(), true);

  // Palette parity runs demote.
  keydown(doc, doc.byId("view"), "KeyK", { key: "k", metaKey: true });
  await settle();
  doc.byId("palette-input").value = "demote";
  doc.byId("palette-input").emit("input", { target: doc.byId("palette-input") });
  await settle();
  keydown(doc, doc.byId("palette-input"), "Enter", { key: "Enter" });
  await settle();
  await settle();
  await settle();
  const demoteApply = harness.client.sent.find((entry) => entry.method === "node.demote_subtree");
  assert.equal(demoteApply.params.id, "child");
  assert.equal(server.state.nodes.find((node) => node.id === "child").level, 2);

  // Undo restores the previous level through history.undo and refreshes.
  await harness.app.executeCommand("edit.undo", { kind: "app", ids: [], count: 1 }, { source: "key", args: {} });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((node) => node.id === "child").level, 1);
  assert.match(doc.byId("history-feedback").textContent, /Undid/);
});

test("stale preview and read-only capabilities refuse structure edits with zero writes", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  await byClass(rowForNode(doc, "two"), "node")[0].click();
  await settle();
  // External change bumps revision; old UI revision is now stale at preview.
  server.state.revision += 1;
  server.state.snapshotRevision = `rev-paged-${server.state.revision}`;
  keydown(doc, doc.byId("view"), "Comma", { key: "<", shiftKey: true });
  keydown(doc, doc.byId("view"), "Comma", { key: "<", shiftKey: true });
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.promote_subtree"), 0);
  assert.equal(doc.byId("stale").hidden, false);
  assert.match(doc.byId("stale").textContent, /Reload/i);
  assert.equal(server.state.nodes.find((node) => node.id === "two").level, 1);

  const readOnly = createStructureServer({ editing: false });
  const roHarness = setup(readOnly, { pathname: "/outline" });
  await openView(roHarness);
  const rdoc = roHarness.doc;
  await byClass(rowForNode(rdoc, "two"), "node")[0].click();
  await settle();
  keydown(rdoc, rdoc.byId("view"), "Comma", { key: "<", shiftKey: true });
  keydown(rdoc, rdoc.byId("view"), "Comma", { key: "<", shiftKey: true });
  await settle();
  assert.match(rdoc.byId("announcer").textContent, /read-only|not available/i);
  assert.equal(roHarness.app.engine.getContext().capabilities.promote, false);
  assert.equal(roHarness.app.engine.getContext().capabilities.reorder, false);
  assert.equal(roHarness.app.engine.getContext().capabilities.move, false);
  assert.equal(roHarness.client.sent.filter((entry) => entry.method === "command.preview" || entry.method.endsWith("_subtree")).length, 0);
  const roBefore = clone(readOnly.state.nodes);
  const roPalette = setup(createStructureServer({ editing: false }), { pathname: "/outline" });
  await openView(roPalette);
  const rpd = roPalette.doc;
  await byClass(rowForNode(rpd, "two"), "node")[0].click();
  await settle();
  keydown(rpd, rpd.byId("view"), "KeyK", { key: "k", metaKey: true });
  await settle();
  rpd.byId("palette-input").value = "promote";
  rpd.byId("palette-input").emit("input", { target: rpd.byId("palette-input") });
  await settle();
  keydown(rpd, rpd.byId("palette-input"), "Enter", { key: "Enter" });
  await settle();
  assert.equal(countSent(roPalette.client, "command.preview"), 0);
  assert.deepEqual(readOnly.state.nodes, roBefore);
});

test("reorder and move subtree share keyboard, palette and drag/drop commands with preview and zero cross-file writes", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  // Keyboard reorder down: select "two", Alt+Shift+J moves after sibling "three".
  await byClass(rowForNode(doc, "two"), "node")[0].click();
  await settle();
  keydown(doc, doc.byId("view"), "KeyJ", { key: "j", altKey: true, shiftKey: true });
  await settle();
  await settle();
  await settle();
  const reorderApply = harness.client.sent.find((entry) => entry.method === "node.reorder_subtree");
  assert.deepEqual(reorderApply.params, {
    retry_scope: "scope-structure",
    retry_key: "retry-1",
    id: "two",
    after: "three",
    expected_revisions: { "work.org": "file-rev-paged-1" },
    actor_label: "browser-preview",
  });
  const orderAfter = rowIds(doc).filter((id) => id !== "other");
  assert.deepEqual(orderAfter, ["one", "three", "two", "child"]);
  assert.equal(doc.byId("announcer").textContent, "Reorder task saved.");

  // Palette reorder opens a keyboard-only picker, chooses an option and runs the same command.
  await byClass(rowForNode(doc, "one"), "node")[0].click();
  await settle();
  keydown(doc, doc.byId("view"), "KeyK", { key: "k", metaKey: true });
  await settle();
  doc.byId("palette-input").value = "Reorder task in file";
  doc.byId("palette-input").emit("input", { target: doc.byId("palette-input") });
  await settle();
  keydown(doc, doc.byId("palette-input"), "Enter", { key: "Enter" });
  await settle();
  assert.ok(doc.byId("modal-root").children.length > 0);
  const beforePickerEscape = harness.client.sent.length;
  keydown(doc, doc.byId("modal-root"), "Escape", { key: "Escape" });
  await settle();
  assert.equal(doc.byId("modal-root").children.length, 0);
  assert.equal(harness.client.sent.length, beforePickerEscape);
  assert.equal(doc.activeElement, byClass(rowForNode(doc, "one"), "node")[0]);
  keydown(doc, doc.byId("view"), "KeyK", { key: "k", metaKey: true });
  await settle();
  doc.byId("palette-input").value = "Reorder task in file";
  doc.byId("palette-input").emit("input", { target: doc.byId("palette-input") });
  await settle();
  keydown(doc, doc.byId("palette-input"), "Enter", { key: "Enter" });
  await settle();
  const pickerOptions = byClass(doc.byId("modal-root"), "exp-structure-option");
  assert.ok(pickerOptions.length >= 2);
  await pickerOptions[pickerOptions.length - 1].click();
  await settle();
  await settle();
  await settle();
  const reorderCalls = harness.client.sent.filter((entry) => entry.method === "node.reorder_subtree");
  assert.equal(reorderCalls.length, 2);

  // Move subtree via keyboard picker (m p) uses node.set_parent.
  const threeRow = rowForNode(doc, "three");
  await byClass(threeRow, "node")[0].click();
  await settle();
  keydown(doc, doc.byId("view"), "KeyM", { key: "m" });
  keydown(doc, doc.byId("view"), "KeyP", { key: "p" });
  await settle();
  const moveOptions = byClass(doc.byId("modal-root"), "exp-structure-option");
  assert.ok(moveOptions.length > 0);
  const oneOption = moveOptions.find((button) => button.textContent.includes("Move under One"));
  assert.ok(oneOption);
  await oneOption.click();
  await settle();
  await settle();
  await settle();
  const moveApply = harness.client.sent.filter((entry) => entry.method === "node.set_parent").at(-1);
  assert.equal(moveApply.params.parent, "one");
  assert.equal(server.state.nodes.find((node) => node.id === "three").parent_id, "one");
  assert.equal(doc.byId("announcer").textContent, "Move task saved.");

  // Drag/drop emits the same named reorder command; Esc cancels with no mutation.
  const beforeDragCalls = harness.client.sent.length;
  const sourceRow = rowForNode(doc, "one");
  const targetRow = rowForNode(doc, "child");
  assert.ok(sourceRow && targetRow);
  const grip = byClass(sourceRow, "exp-row-grip")[0];
  const rect = (element) => {
    element.getBoundingClientRect = () => ({ top: 0, left: 0, width: 100, height: 40 });
  };
  doc.elementFromPoint = (x, y) => (x >= 50 ? targetRow : sourceRow);
  grip.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
  doc.emit("pointermove", { clientX: 60, clientY: 20, target: targetRow });
  await settle();
  assert.match(doc.byId("announcer").textContent, /Drop to move One/);
  doc.emit("pointerup", { clientX: 60, clientY: 20, target: targetRow });
  await settle();
  await settle();
  await settle();
  const dragReorder = harness.client.sent.filter((entry) => entry.method === "node.reorder_subtree").at(-1);
  assert.ok(dragReorder);
  assert.equal(dragReorder.params.id, "one");
  assert.ok(dragReorder.params.before || dragReorder.params.after);

  const dragBefore = harness.client.sent.length;
  const source2 = rowForNode(doc, "child");
  const target2 = rowForNode(doc, "two");
  doc.elementFromPoint = () => target2;
  const grip2 = byClass(source2, "exp-row-grip")[0];
  grip2.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 2 });
  doc.emit("pointermove", { clientX: 60, clientY: 20, target: target2 });
  await settle();
  keydown(doc, doc.byId("view"), "Escape", { key: "Escape" });
  await settle();
  assert.equal(harness.client.sent.length, dragBefore);
  assert.match(doc.byId("announcer").textContent, /Drag cancelled/);

  // Cross-file drop is refused with no preview or mutation.
  const crossBefore = harness.client.sent.length;
  const source3 = rowForNode(doc, "two");
  const otherRow = rowForNode(doc, "other");
  doc.elementFromPoint = () => otherRow;
  const grip3 = byClass(source3, "exp-row-grip")[0];
  grip3.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 3 });
  doc.emit("pointermove", { clientX: 60, clientY: 20, target: otherRow });
  await settle();
  assert.match(doc.byId("announcer").textContent, /Cross-file moves/);
  doc.emit("pointerup", { clientX: 60, clientY: 20, target: otherRow });
  await settle();
  assert.equal(harness.client.sent.length, crossBefore);
});

test("drag/drop moves a subtree in the same file through node.set_parent and refuses cross-file drops", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  const sourceRow = rowForNode(doc, "child");
  const targetRow = rowForNode(doc, "one");
  const sourceGrip = byClass(sourceRow, "exp-row-grip")[0];
  doc.elementFromPoint = () => targetRow;
  sourceGrip.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 7 });
  doc.emit("pointermove", { clientX: 60, clientY: 20, target: targetRow });
  await settle();
  assert.match(doc.byId("announcer").textContent, /Drop to move Child under One/);
  assert.equal(targetRow.getAttribute("data-drop-target"), "inside");
  doc.emit("pointerup", { clientX: 60, clientY: 20, target: targetRow });
  await settle();
  await settle();
  await settle();
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  assert.deepEqual(preview.params, {
    command: "node.set_parent",
    params: { id: "child", parent: "one", expected_revisions: { "work.org": "file-rev-paged-1" } },
  });
  const apply = harness.client.sent.find((entry) => entry.method === "node.set_parent");
  assert.equal(apply.params.id, "child");
  assert.equal(apply.params.parent, "one");
  assert.equal(server.state.nodes.find((node) => node.id === "child").parent_id, "one");
  assert.equal(doc.byId("announcer").textContent, "Move task saved.");

  // Row drag onto a same-parent sibling reorders using the same named command as keyboard.
  const twoRow = rowForNode(doc, "two");
  const oneRow = rowForNode(doc, "one");
  const twoGrip = byClass(twoRow, "exp-row-grip")[0];
  doc.elementFromPoint = () => oneRow;
  twoGrip.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 8 });
  doc.emit("pointermove", { clientX: 60, clientY: 20, target: oneRow });
  await settle();
  assert.match(doc.byId("announcer").textContent, /Drop to move Two before One/);
  doc.emit("pointerup", { clientX: 60, clientY: 20, target: oneRow });
  await settle();
  await settle();
  await settle();
  const reorder = harness.client.sent.filter((entry) => entry.method === "node.reorder_subtree").at(-1);
  assert.equal(reorder.params.id, "two");
  assert.equal(reorder.params.before, "one");

  // Dropping a parent on its own descendant is refused without a preview or mutation.
  const parentRow = rowForNode(doc, "one");
  const descendantRow = rowForNode(doc, "child");
  assert.ok(parentRow && descendantRow);
  const parentGrip = byClass(parentRow, "exp-row-grip")[0];
  const beforeRefusal = harness.client.sent.length;
  doc.elementFromPoint = () => descendantRow;
  parentGrip.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 9 });
  doc.emit("pointermove", { clientX: 60, clientY: 20, target: descendantRow });
  await settle();
  assert.match(doc.byId("announcer").textContent, /own subtree/);
  doc.emit("pointerup", { clientX: 60, clientY: 20, target: descendantRow });
  await settle();
  assert.equal(harness.client.sent.length, beforeRefusal);
});

test("row fold button toggles the clicked unselected row while selection stays put", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  const oneRow = rowForNode(doc, "one");
  await byClass(oneRow, "node")[0].click();
  await settle();
  const selectedBefore = harness.app.state.selectedKey;
  assert.equal(selectedBefore, "work.org\u00000");
  const twoFold = byClass(rowForNode(doc, "two"), "exp-row-fold")[0];
  assert.ok(twoFold);
  assert.equal(twoFold.getAttribute("aria-expanded"), "true");
  await twoFold.click();
  await settle();
  assert.equal(rowForNode(doc, "child"), null);
  assert.ok(rowForNode(doc, "two"));
  assert.equal(harness.app.state.selectedKey, selectedBefore);
  assert.equal(byClass(rowForNode(doc, "two"), "exp-row-fold")[0].getAttribute("aria-expanded"), "false");
  assert.equal(doc.byId("announcer").textContent, "Collapsed Two branch.");
  await byClass(rowForNode(doc, "two"), "exp-row-fold")[0].click();
  await settle();
  assert.ok(rowForNode(doc, "child"));
  assert.equal(harness.app.state.selectedKey, selectedBefore);
  assert.equal(doc.byId("announcer").textContent, "Expanded Two branch.");
});

test("board layout refuses fold toggle without persisting or hiding cards", async () => {
  const storage = memoryStorage();
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/board", storage });
  await openView(harness);
  const doc = harness.doc;
  const cardFor = (id) =>
    allElements(
      doc.byId("view"),
      (node) => node.classList && node.classList.contains("exp-card-wrap") && node.getAttribute("data-id") === id
    )[0] || null;
  const twoCard = cardFor("two");
  assert.ok(twoCard);
  await byClass(twoCard, "exp-board-card")[0].click();
  await settle();
  const cardsBefore = byClass(doc.byId("view"), "exp-board-card").length;
  assert.ok(cardsBefore >= 3);
  keydown(doc, doc.byId("view"), "KeyZ", { key: "z" });
  keydown(doc, doc.byId("view"), "KeyA", { key: "a" });
  await settle();
  assert.equal(doc.byId("announcer").textContent, "Folding is not available on the board layout.");
  assert.equal(byClass(doc.byId("view"), "exp-board-card").length, cardsBefore);
  assert.equal(harness.app.state.display.collapsed.length, 0);
  assert.equal(storage.getItem("exponential.web.display.vault-structure"), null);
  assert.equal(countSent(harness.client, "command.preview"), 0);
});

test("structure-only paged capabilities enable structure commands, disable other mutations and refresh retry scope on reload", async () => {
  const server = createStructureServer({ titleEditing: false });
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  const ctx = harness.app.engine.getContext();
  assert.equal(ctx.readOnly, false);
  assert.equal(ctx.capabilities.promote, true);
  assert.equal(ctx.capabilities.demote, true);
  assert.equal(ctx.capabilities.reorder, true);
  assert.equal(ctx.capabilities.move, true);
  assert.equal(ctx.capabilities.create, false);
  assert.equal(ctx.capabilities.workflow, false);
  assert.equal(ctx.capabilities.priority, false);
  assert.match(doc.byId("vault-label").textContent, /structure edits/);
  assert.equal(doc.byId("vault-label").textContent.includes("title editing"), false);
  assert.match(doc.byId("new-task").getAttribute("title"), /structure edits/);
  assert.equal(countSent(harness.client, "mutations.retry_scope"), 1);

  // Title editing remains unavailable when node.edit_title is missing.
  const childRow = rowForNode(doc, "child");
  await byClass(childRow, "node")[0].click();
  await settle();
  keydown(doc, doc.byId("view"), "KeyE", { key: "e" });
  await settle();
  assert.match(doc.byId("announcer").textContent, /read-only|not available|unavailable/i);
  assert.equal(doc.byId("edit-title").getAttribute("data-inline-title-editor"), null);

  keydown(doc, doc.byId("view"), "Comma", { key: "<", shiftKey: true });
  keydown(doc, doc.byId("view"), "Comma", { key: "<", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.promote_subtree"), 1);
  assert.equal(server.state.nodes.find((node) => node.id === "child").level, 1);

  await harness.app.reloadCurrentRoute();
  await settle();
  assert.equal(countSent(harness.client, "mutations.retry_scope"), 2);
});

test("structure picker is styled, traps keys, traverses options and restores row focus on stale refusal", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  await byClass(rowForNode(doc, "one"), "node")[0].click();
  await settle();
  keydown(doc, doc.byId("view"), "KeyK", { key: "k", metaKey: true });
  await settle();
  doc.byId("palette-input").value = "Reorder task in file";
  doc.byId("palette-input").emit("input", { target: doc.byId("palette-input") });
  await settle();
  keydown(doc, doc.byId("palette-input"), "Enter", { key: "Enter" });
  await settle();
  const layer = doc.byId("modal-root").children[0];
  assert.ok(layer);
  assert.equal(layer.classList.contains("exp-picker-layer"), true);
  assert.equal(layer.classList.contains("exp-structure-layer"), true);
  const dialog = byClass(layer, "exp-structure-picker")[0];
  assert.ok(dialog);
  assert.equal(dialog.getAttribute("role"), "dialog");
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  const listbox = byClass(dialog, "exp-structure-options")[0];
  assert.equal(listbox.getAttribute("role"), "listbox");
  const options = byClass(dialog, "exp-structure-option");
  assert.ok(options.length >= 2);
  assert.equal(doc.activeElement, options[0]);
  const pressOnOption = (element, key) => {
    const event = element.emit("keydown", { key });
    return event;
  };
  pressOnOption(options[0], "ArrowDown");
  assert.equal(doc.activeElement, options[1]);
  pressOnOption(options[1], "End");
  assert.equal(doc.activeElement, options[options.length - 1]);
  pressOnOption(options[options.length - 1], "Home");
  assert.equal(doc.activeElement, options[0]);
  pressOnOption(options[0], "ArrowUp");
  assert.equal(doc.activeElement, options[options.length - 1]);

  // Stale preview refuses without apply and restores focus to the source row.
  server.state.revision += 1;
  server.state.snapshotRevision = `rev-paged-${server.state.revision}`;
  const previewsBefore = countSent(harness.client, "command.preview");
  await options[options.length - 1].click();
  await settle();
  await settle();
  assert.equal(doc.byId("modal-root").children.length, 0);
  assert.equal(countSent(harness.client, "command.preview"), previewsBefore + 1);
  assert.equal(countSent(harness.client, "node.reorder_subtree"), 0);
  assert.equal(doc.byId("stale").hidden, false);
  assert.equal(doc.activeElement, byClass(rowForNode(doc, "one"), "node")[0]);
});

test("drag threshold, slot height, Esc cancel and immediate post-drag click suppression", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  const source = rowForNode(doc, "two");
  source.getBoundingClientRect = () => ({ top: 0, left: 0, width: 100, height: 42 });
  const grip = byClass(source, "exp-row-grip")[0];
  grip.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 21 });
  doc.emit("pointermove", { clientX: 3, clientY: 0, target: source });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), null);
  assert.equal(doc.byId("announcer").textContent, "");
  doc.emit("pointerup", { clientX: 3, clientY: 0, target: source });
  await settle();
  const belowThresholdClick = {
    target: doc.byId("view"),
    defaultPrevented: false,
    stopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
  };
  doc.emit("click", belowThresholdClick);
  assert.equal(belowThresholdClick.defaultPrevented, false);

  grip.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 22 });
  doc.emit("pointermove", { clientX: 12, clientY: 0, target: source });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), "true");
  assert.equal(source.getAttribute("data-slot-height"), "42");
  assert.equal(harness.app.engine.getContext().dragging, true);
  assert.match(doc.byId("announcer").textContent, /Dragging Two/);
  doc.emit("pointerup", { clientX: 12, clientY: 0, target: source });
  await settle();
  assert.equal(doc.byId("announcer").textContent, "Drag cancelled.");
  const sameGestureClick = {
    target: doc.byId("view"),
    defaultPrevented: false,
    stopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
  };
  doc.emit("click", sameGestureClick);
  assert.equal(sameGestureClick.defaultPrevented, true);
  assert.equal(sameGestureClick.stopped, true);

  // A new pointerdown clears any leftover suppression before the next click.
  const grip2 = byClass(rowForNode(doc, "two"), "exp-row-grip")[0];
  grip2.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 23 });
  doc.emit("pointermove", { clientX: 12, clientY: 0, target: rowForNode(doc, "two") });
  await settle();
  keydown(doc, doc.byId("view"), "Escape", { key: "Escape" });
  await settle();
  assert.match(doc.byId("announcer").textContent, /Drag cancelled/);
  doc.emit("pointerdown", { target: doc.byId("view") });
  const afterPointerdownClick = {
    target: doc.byId("view"),
    defaultPrevented: false,
    stopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
  };
  doc.emit("click", afterPointerdownClick);
  assert.equal(afterPointerdownClick.defaultPrevented, false);

  // The zero-delay timer also clears suppression without a pointerdown.
  const grip3 = byClass(rowForNode(doc, "two"), "exp-row-grip")[0];
  grip3.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 24 });
  doc.emit("pointermove", { clientX: 12, clientY: 0, target: rowForNode(doc, "two") });
  await settle();
  keydown(doc, doc.byId("view"), "Escape", { key: "Escape" });
  await settle();
  harness.clock.advance(0);
  const timerClick = {
    target: doc.byId("view"),
    defaultPrevented: false,
    stopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
  };
  doc.emit("click", timerClick);
  assert.equal(timerClick.defaultPrevented, false);
});

test("structure edits support the snapshot fallback and unmanaged nodes refuse without RPC", async () => {
  const fallbackServer = createStructureServer();
  // Force fallback by making capabilities reject paged read methods.
  const baseHandle = fallbackServer.handle;
  fallbackServer.handle = async (request) => {
    if (request.method === "system.capabilities") {
      return rpcResponse({
        protocol: 1,
        vault: "TestVault",
        vault_id: "vault-fallback",
        editing: true,
        previews: true,
        methods: ["vault.snapshot", "mutations.retry_scope", "command.preview", "node.promote_subtree"],
      });
    }
    if (request.method === "vault.snapshot") {
      const nodes = fallbackServer.state.nodes;
      const revision = `file-rev-paged-${fallbackServer.state.revision}`;
      return rpcResponse({
        vault: "TestVault",
        snapshot_revision: `snap-fallback-${fallbackServer.state.revision}`,
        today: "2026-12-27",
        editing: true,
        files: [{ path: "work.org", revision }],
        nodes: nodes.filter((node) => node.path === "work.org"),
        views: [
          { id: "outline", label: "Outline", query: "archived:false", layout: "outline", sections: [{ label: "work.org", items: nodes.filter((node) => node.path === "work.org").map((_, index) => index) }] },
        ],
      });
    }
    return baseHandle(request);
  };
  const harness = setup(fallbackServer, { pathname: "/" });
  await connect(harness);
  const doc = harness.doc;
  const outlineTab = doc.byId("tabs").children.find((button) => button.textContent === "Outline");
  assert.ok(outlineTab, "missing fallback Outline tab");
  await outlineTab.click();
  await settle();
  const childRow = rowForNode(doc, "child");
  assert.ok(childRow, "missing fallback structure row");
  await byClass(childRow, "node")[0].click();
  await settle();
  keydown(doc, doc.byId("view"), "Comma", { key: "<", shiftKey: true });
  keydown(doc, doc.byId("view"), "Comma", { key: "<", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.promote_subtree"), 1);
  assert.equal(fallbackServer.state.nodes.find((node) => node.id === "child").level, 1);
  assert.ok(countSent(harness.client, "vault.snapshot") >= 2);
  assert.equal(doc.byId("announcer").textContent, "Promote task saved.");

  const unmanaged = createStructureServer();
  unmanaged.state.nodes[0].id = null;
  const uh = setup(unmanaged, { pathname: "/outline" });
  await openView(uh);
  const udoc = uh.doc;
  const firstRow = byClass(udoc.byId("view"), "exp-row")[0];
  await byClass(firstRow, "node")[0].click();
  await settle();
  keydown(udoc, udoc.byId("view"), "Comma", { key: "<", shiftKey: true });
  keydown(udoc, udoc.byId("view"), "Comma", { key: "<", shiftKey: true });
  await settle();
  assert.match(udoc.byId("announcer").textContent, /no Org ID/i);
  assert.equal(countSent(uh.client, "command.preview"), 0);
});

test("pending saves and capture block structure commands with named reasons and zero RPCs", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const { doc, app, client } = harness;
  await byClass(rowForNode(doc, "two"), "node")[0].click();
  await settle();
  const target = {
    kind: "nodes",
    ids: ["two"],
    activeId: "two",
    nodeKey: "work.org\u0000200",
    selectedIds: [],
    count: 1,
  };
  const beforeNodes = clone(server.state.nodes);
  const flags = [
    ["commandFeedback", { phase: "pending" }, /Wait for the current save before changing structure/],
    ["composer", { open: true, pending: true }, /Wait for the active capture to finish before changing structure/],
    ["composer", { open: true }, /Wait for the active capture to finish before changing structure/],
  ];
  for (const [key, value, pattern] of flags) {
    const previous = app.state[key];
    app.state[key] = value;
    const previews = countSent(client, "command.preview");
    const applies =
      countSent(client, "node.promote_subtree") + countSent(client, "node.set_parent");
    const outcome = await app.executeCommand("node.promote_subtree", target, {
      source: "key",
      args: {},
    });
    assert.equal(outcome && outcome.kind, "disabled", key);
    assert.match(outcome.reason, pattern, key);
    assert.match(doc.byId("announcer").textContent, pattern, key);
    assert.equal(countSent(client, "command.preview"), previews, key);
    assert.equal(
      countSent(client, "node.promote_subtree") + countSent(client, "node.set_parent"),
      applies,
      key
    );
    app.state[key] = previous;
  }
  app.state.fieldFeedback.set("probe", { pending: true });
  const fieldOutcome = await app.executeCommand("node.promote_subtree", target, {
    source: "key",
    args: {},
  });
  assert.equal(fieldOutcome && fieldOutcome.kind, "disabled");
  assert.match(fieldOutcome.reason, /Wait for the current save before changing structure/);
  app.state.fieldFeedback.clear();
  assert.deepEqual(server.state.nodes, beforeNodes);
  assert.equal(countSent(client, "command.preview"), 0);
});
