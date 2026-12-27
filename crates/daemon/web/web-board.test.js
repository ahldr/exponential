"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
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
      ["filter-bar", "div", { hidden: true }],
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
        if (failure.afterWrite) {
          await server.handle(request);
          throw new Error(failure.message || "network error");
        }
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

function node(overrides) {
  return {
    path: "a.org",
    line: 1,
    byte_start: 0,
    byte_end: 10,
    level: 1,
    id: null,
    parent_id: null,
    parent_is_external: false,
    title: "Untitled",
    kind: "task",
    keyword: "OPEN",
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
    epic: "",
    ...overrides,
  };
}

function makeBoardNodes(options = {}) {
  const ranks = options.ranks || {};
  const tags = options.tags || {};
  return [
    node({ id: "w1", path: "a.org", title: "Alpha", keyword: "OPEN", rank: ranks.w1 === undefined ? "A" : ranks.w1, exp_key: "W-1", line: 2, byte_start: 0, tags: tags.w1 || [] }),
    node({ id: "w2", path: "a.org", title: "Hidden", keyword: "OPEN", rank: ranks.w2 === undefined ? "C" : ranks.w2, exp_key: "W-2", line: 6, byte_start: 100, tags: tags.w2 || [] }),
    node({ id: "w3", path: "a.org", title: "Gamma", keyword: "OPEN", rank: ranks.w3 === undefined ? "E" : ranks.w3, exp_key: "W-3", line: 10, byte_start: 200, tags: tags.w3 || [] }),
    node({ id: "w4", path: "a.org", title: "Beta", keyword: "WORK", rank: ranks.w4 === undefined ? "M" : ranks.w4, exp_key: "W-4", line: 14, byte_start: 300, tags: tags.w4 || [] }),
    node({ id: "w5", path: "a.org", title: "Delta", keyword: "WORK", rank: ranks.w5 === undefined ? "N" : ranks.w5, exp_key: "W-5", line: 18, byte_start: 400, tags: tags.w5 || [] }),
    node({ id: "o1", path: "b.org", title: "Other", keyword: "OPEN", rank: ranks.o1 === undefined ? "Z" : ranks.o1, exp_key: "O-1", line: 2, byte_start: 0, tags: tags.o1 || [] }),
  ];
}

function createBoardServer(options = {}) {
  const state = {
    nodes: makeBoardNodes(options),
    files: [
      {
        path: "a.org",
        rev: 1,
        bytes: 520,
        capture_state: null,
        active_states: ["OPEN", "WORK"],
        terminal_states: ["SHIPPED"],
        workflow_supported: true,
      },
      {
        path: "b.org",
        rev: 1,
        bytes: 80,
        capture_state: null,
        active_states: ["OPEN"],
        terminal_states: ["SHIPPED"],
        workflow_supported: true,
      },
    ],
    snapshotRev: 1,
    editing: options.editing !== false,
    calls: [],
    ledger: new Map(),
    undo: [],
    redo: [],
    previews: 0,
  };
  const revisionOf = (path) => {
    const file = state.files.find((entry) => entry.path === path);
    return `file-rev-${path}-${file ? file.rev : 0} (${file ? file.bytes : 0} bytes)`;
  };
  const bumpRevision = (path) => {
    const file = state.files.find((entry) => entry.path === path);
    if (file) {
      file.rev += 1;
      file.bytes += 7;
    }
    state.snapshotRev += 1;
    return revisionOf(path);
  };
  const nodeById = (id) => state.nodes.find((item) => item.id === id) || null;
  const fileForPath = (path) => state.files.find((item) => item.path === path) || null;
  const declaredStates = (path) => {
    const file = fileForPath(path);
    if (!file || !file.workflow_supported) return null;
    return [...file.active_states, ...file.terminal_states];
  };
  const isTerminalState = (path, keyword) => {
    const file = fileForPath(path);
    return Boolean(file && file.terminal_states.includes(keyword));
  };
  const columns = () => {
    const labels = [];
    for (const file of state.files) {
      for (const keyword of [...file.active_states, ...file.terminal_states]) {
        if (!labels.includes(keyword)) labels.push(keyword);
      }
    }
    return labels.map((label) => {
      const nodes = state.nodes
        .filter((item) => item.keyword === label)
        .sort((left, right) => {
          const lr = left.rank === null || left.rank === undefined ? null : String(left.rank);
          const rr = right.rank === null || right.rank === undefined ? null : String(right.rank);
          if (lr !== null && rr !== null && lr !== rr) return lr < rr ? -1 : 1;
          if (lr !== null && rr === null) return -1;
          if (lr === null && rr !== null) return 1;
          if (left.path !== right.path) return left.path < right.path ? -1 : 1;
          return left.byte_start - right.byte_start;
        });
      return { label, total: nodes.length, nodes };
    });
  };
  const captures = () => ({
    nodes: clone(state.nodes),
    files: clone(state.files),
    snapshotRev: state.snapshotRev,
  });
  const restore = (snapshot) => {
    state.nodes = clone(snapshot.nodes);
    state.files = clone(snapshot.files);
    state.snapshotRev = snapshot.snapshotRev;
  };
  const validateState = (item, keyword) => {
    const declared = declaredStates(item.path);
    if (declared === null) return "file has an unsupported workflow declaration";
    if (!declared.includes(keyword)) {
      return `unknown workflow state "${keyword}"; declared workflow states: ${declared.join(", ")}`;
    }
    if (item.is_terminal && isTerminalState(item.path, keyword) && keyword !== item.keyword) {
      return "invalid workflow transition";
    }
    return null;
  };
  const mutate = (method, params, baseRevisions) => {
    const item = nodeById(params.id);
    if (!item) return { error: { code: -32602, message: `unknown node id ${params.id}` } };
    const expected = params.expected_revisions || {};
    const checkRev = baseRevisions ? baseRevisions[item.path] : revisionOf(item.path);
    if (expected[item.path] !== checkRev) {
      return {
        error: {
          code: -32003,
          message: `files changed externally: ${item.path}`,
          data: { paths: [item.path] },
        },
      };
    }
    if (method === "node.set_parent") {
      const parent = nodeById(params.parent);
      if (!parent) return { error: { code: -32602, message: `unknown parent id ${params.parent}` } };
      if (parent.id === item.id) {
        return { error: { code: -32602, message: "node cannot be its own parent" } };
      }
      if (parent.path !== item.path) {
        return { error: { code: -32602, message: "parent must be in the same file" } };
      }
      const changed = item.parent_id !== parent.id;
      const beforeRevision = revisionOf(item.path);
      if (changed) item.parent_id = parent.id;
      const afterRevision = changed ? bumpRevision(item.path) : beforeRevision;
      return {
        changed,
        result: {
          changed,
          id: item.id,
          path: item.path,
          parent: parent.id,
          revision: afterRevision,
          files: [{ path: item.path, before_revision: beforeRevision, after_revision: afterRevision, changed }],
          actor: "shared-rpc-credential",
          actor_label: params.actor_label || null,
        },
      };
    }
    if (method === "node.set_workflow_state") {
      const invalid = validateState(item, params.state);
      if (invalid) return { error: { code: -32602, message: invalid } };
      const changed = item.keyword !== params.state;
      const beforeRevision = revisionOf(item.path);
      const previous = item.keyword;
      if (changed) {
        item.keyword = params.state;
        item.is_terminal = isTerminalState(item.path, params.state);
      }
      const afterRevision = changed ? bumpRevision(item.path) : beforeRevision;
      return {
        changed,
        result: {
          changed,
          id: item.id,
          path: item.path,
          previous_state: previous,
          state: params.state,
          revision: afterRevision,
          files: [{ path: item.path, before_revision: beforeRevision, after_revision: afterRevision, changed }],
          actor: "shared-rpc-credential",
          actor_label: params.actor_label || null,
        },
      };
    }
    if (method === "node.set_rank") {
      if (typeof params.rank !== "string" || !/^[0-9A-Za-z]{1,64}$/.test(params.rank)) {
        return { error: { code: -32602, message: "rank must be 1-64 ASCII alphanumeric bytes" } };
      }
      const changed = item.rank !== params.rank;
      const beforeRevision = revisionOf(item.path);
      if (changed) item.rank = params.rank;
      const afterRevision = changed ? bumpRevision(item.path) : beforeRevision;
      return {
        changed,
        result: {
          changed,
          id: item.id,
          path: item.path,
          rank: params.rank,
          revision: afterRevision,
          files: [{ path: item.path, before_revision: beforeRevision, after_revision: afterRevision, changed }],
          actor: "shared-rpc-credential",
          actor_label: params.actor_label || null,
        },
      };
    }
    return { error: { code: -32602, message: `unregistered command method ${method}` } };
  };
  const validateEnvelope = (params) => {
    if (params.retry_scope !== "scope-board") return { code: -32004, message: "retry scope does not match" };
    if (typeof params.retry_key !== "string" || !params.retry_key) {
      return { code: -32602, message: "retry_key is required" };
    }
    return null;
  };
  const recordUndo = (before) => {
    const entry = { before, after: captures() };
    state.undo.push(entry);
    state.redo = [];
    return `undo-${state.undo.length}`;
  };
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
            "inbox.capture",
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
          vault: "BoardVault",
          vault_id: "vault-board",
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
                  "node.edit_title",
                  "node.set_workflow_state",
                  "node.set_rank",
                  "node.set_parent",
                  "node.complete",
                  "node.reopen",
                  "command.preview",
                  "batch.apply",
                  "history.undo",
                  "history.redo",
                ]
              : []),
          ],
          limits: { view_page_default: 50, history_entries: 200, history_bytes: 20 * 1024 * 1024 },
        });
      case "mutations.retry_scope":
        if (!state.editing) return rpcError(-32601, "method not found");
        return rpcResponse({ retry_scope: "scope-board" });
      case "diagnostics.list":
        return rpcResponse({ vault: "BoardVault", coordination_checked: true, count: 0, diagnostics: [] });
      case "changes.poll":
        return rpcResponse({ events: [], cursor: "cursor-1", resync_required: false });
      case "node.detail": {
        const item = nodeById(params.id || params.key);
        if (!item) return rpcError(-32009, `node id not found: ${params.id || params.key}`);
        const file = fileForPath(item.path) || {
          path: item.path,
          revision: revisionOf(item.path),
          capture_state: null,
          active_states: [],
          terminal_states: [],
          workflow_supported: false,
        };
        return rpcResponse({
          vault: "BoardVault",
          node: clone(item),
          file: {
            path: file.path,
            revision: revisionOf(item.path),
            capture_state: file.capture_state,
            active_states: file.active_states.slice(),
            terminal_states: file.terminal_states.slice(),
            workflow_supported: file.workflow_supported,
          },
          location: {
            path: item.path,
            line: item.line,
            byte_start: item.byte_start,
            byte_end: item.byte_end,
            level: item.level,
          },
          span: {
            byte_start: item.byte_start,
            byte_end: item.byte_end,
            subtree_byte_start: item.byte_start,
            subtree_byte_end: item.byte_end,
          },
          body: {
            byte_start: item.byte_start,
            byte_end: item.byte_end,
            line_start: item.line,
            line_end: item.line,
            length_bytes: 0,
            text: "Body text",
            editable: true,
            reason: null,
          },
          tags: Array.isArray(item.tags) ? item.tags.slice() : [],
          local_tags: Array.isArray(item.tags) ? item.tags.slice() : [],
          inherited_tags: [],
          properties: [],
          planning: [],
          checklists: [
            {
              state: "unchecked",
              text: "Checklist item",
              line: item.line + 1,
              offset: 0,
              byte_start: 0,
              byte_end: 10,
              marker_byte_start: 0,
              marker_byte_end: 3,
            },
          ],
          relations: { outgoing: [], incoming: [] },
          activity: [],
          activity_recorded: false,
          workflow: {
            supported: file.workflow_supported,
            declaration: "#+TODO: OPEN WORK | SHIPPED",
            active: file.workflow_supported ? file.active_states.slice() : [],
            terminal: file.workflow_supported ? file.terminal_states.slice() : [],
          },
          lifecycle: { habit: false, repeating: false },
          children: [],
          open_subtasks: 0,
          diagnostics: [],
          truncated: false,
        });
      }
      case "view.query": {
        let nodes = clone(state.nodes);
        const query = params.query || "kind:task archived:false";
        if (params.query) {
          if (params.query.includes("ZeroMatch")) {
            nodes = [];
          } else if (params.query.includes("tag:visible")) {
            nodes = nodes.filter((item) => Array.isArray(item.tags) && item.tags.includes("visible"));
          } else if (params.query.includes('"Alpha"')) {
            nodes = nodes.filter((item) => item.title === "Alpha");
          } else if (params.query.includes("state:OPEN")) {
            nodes = nodes.filter((item) => item.keyword === "OPEN");
          }
        }
        const labels = [...new Set(state.files.flatMap((file) => [...file.active_states, ...file.terminal_states]))];
        const groups = labels.map((label) => {
          const groupNodes = nodes
            .filter((item) => item.keyword === label)
            .sort((left, right) => {
              const lr = left.rank === null || left.rank === undefined ? null : String(left.rank);
              const rr = right.rank === null || right.rank === undefined ? null : String(right.rank);
              if (lr !== null && rr !== null && lr !== rr) return lr < rr ? -1 : 1;
              if (lr !== null && rr === null) return -1;
              if (lr === null && rr !== null) return 1;
              if (left.path !== right.path) return left.path < right.path ? -1 : 1;
              return left.byte_start - right.byte_start;
            });
          return { label, total: groupNodes.length, nodes: groupNodes };
        });
        const flat = nodes;
        const files = state.files.map((file) => ({
          path: file.path,
          revision: revisionOf(file.path),
          capture_state: file.capture_state,
          active_states: file.active_states.slice(),
          terminal_states: file.terminal_states.slice(),
          workflow_supported: file.workflow_supported,
        }));
        const response = {
          view: params.view || null,
          label: "Board",
          layout: options.flatFiltered && params.query ? null : "board",
          query,
          today: "2026-12-27",
          known_revision: `snap-${state.snapshotRev}`,
          snapshot_revision: `snap-${state.snapshotRev}`,
          files,
          total: flat.length,
          offset: 0,
          limit: 50,
          returned: flat.length,
          has_more: false,
          next_cursor: null,
          grouped: !(options.flatFiltered && params.query),
        };
        if (options.flatFiltered && params.query) {
          response.nodes = flat;
        } else {
          response.groups = groups;
        }
        if (params.known_revision === response.snapshot_revision) {
          return rpcResponse({
            unchanged: true,
            snapshot_revision: response.snapshot_revision,
            known_revision: response.snapshot_revision,
            today: "2026-12-27",
          });
        }
        return rpcResponse(response);
      }
      case "command.preview": {
        const command = params.command;
        const body = params.params || {};
        if (!["node.set_workflow_state", "node.set_rank", "node.set_parent"].includes(command)) {
          return rpcError(-32602, "unregistered command method");
        }
        if ("retry_scope" in body || "retry_key" in body) {
          return rpcError(-32602, "preview must not contain a retry envelope");
        }
        state.previews += 1;
        const item = nodeById(body.id);
        if (!item) return rpcError(-32602, `unknown node id ${body.id}`);
        const expected = body.expected_revisions || {};
        if (expected[item.path] !== revisionOf(item.path)) {
          return rpcError(-32003, `files changed externally: ${item.path}`, { paths: [item.path] });
        }
        if (command === "node.set_parent") {
          const parent = nodeById(body.parent);
          if (!parent) return rpcError(-32602, `unknown parent id ${body.parent}`);
          if (parent.id === item.id) return rpcError(-32602, "node cannot be its own parent");
          if (parent.path !== item.path) return rpcError(-32602, "parent must be in the same file");
          const changed = item.parent_id !== parent.id;
          return rpcResponse({
            command,
            changed,
            id: item.id,
            parent: parent.id,
            files: [
              {
                path: item.path,
                revision: revisionOf(item.path),
                after_revision: changed ? `preview-after-${item.path}-${state.files.find((f) => f.path === item.path).rev + 1}` : revisionOf(item.path),
                changed,
                hunks: [],
              },
            ],
          });
        }
        if (command === "node.set_workflow_state") {
          const invalid = validateState(item, body.state);
          if (invalid) return rpcError(-32602, invalid);
          const changed = item.keyword !== body.state;
          return rpcResponse({
            command,
            changed,
            id: item.id,
            files: [
              {
                path: item.path,
                revision: revisionOf(item.path),
                after_revision: changed ? `preview-after-${item.path}-${state.files.find((f) => f.path === item.path).rev + 1}` : revisionOf(item.path),
                changed,
                hunks: [],
              },
            ],
          });
        }
        if (typeof body.rank !== "string" || !/^[0-9A-Za-z]{1,64}$/.test(body.rank)) {
          return rpcError(-32602, "rank must be 1-64 ASCII alphanumeric bytes");
        }
        const changed = item.rank !== body.rank;
        return rpcResponse({
          command,
          changed,
          id: item.id,
          files: [
            {
              path: item.path,
              revision: revisionOf(item.path),
              after_revision: changed ? `preview-after-${item.path}-${state.files.find((f) => f.path === item.path).rev + 1}` : revisionOf(item.path),
              changed,
              hunks: [],
            },
          ],
        });
      }
      case "node.set_workflow_state":
      case "node.set_rank":
      case "node.set_parent": {
        if (!state.editing) return rpcError(-32011, "read-only vault");
        const invalidEnvelope = validateEnvelope(params);
        if (invalidEnvelope) return rpcError(invalidEnvelope.code, invalidEnvelope.message);
        const fingerprint = JSON.stringify({ method: request.method, params });
        const prior = state.ledger.get(params.retry_key);
        if (prior) {
          if (prior.fingerprint !== fingerprint) return rpcError(-32004, "retry key already used for a different request");
          return rpcResponse(prior.result);
        }
        const before = captures();
        const outcome = mutate(request.method, params, null);
        if (outcome.error) return rpcError(outcome.error.code, outcome.error.message, outcome.error.data);
        let result = outcome.result;
        if (outcome.changed) result = { ...result, undo_token: recordUndo(before) };
        else result = { ...result, undo_token: null };
        state.ledger.set(params.retry_key, { fingerprint, result });
        return rpcResponse(result);
      }
      case "batch.apply": {
        if (!state.editing) return rpcError(-32011, "read-only vault");
        const invalidEnvelope = validateEnvelope(params);
        if (invalidEnvelope) return rpcError(invalidEnvelope.code, invalidEnvelope.message);
        if (!Array.isArray(params.items) || params.items.length === 0 || params.items.length > 64) {
          return rpcError(-32602, "batch.apply requires 1 to 64 items");
        }
        const normalized = JSON.stringify({ method: "batch.apply", params });
        const prior = state.ledger.get(params.retry_key);
        if (prior) {
          if (prior.fingerprint !== normalized) return rpcError(-32004, "retry key already used for a different request");
          return rpcResponse(prior.result);
        }
        const baseRevisions = {};
        for (const file of state.files) baseRevisions[file.path] = revisionOf(file.path);
        const before = captures();
        const results = [];
        let changed = false;
        let stopped = false;
        for (let index = 0; index < params.items.length; index += 1) {
          const item = params.items[index];
          if (stopped) {
            results.push({ index, method: item.method, status: "skipped", reason: "stopped after revision conflict" });
            continue;
          }
          if (!["node.set_workflow_state", "node.set_rank"].includes(item.method)) {
            results.push({ index, method: item.method, status: "rejected", error: { code: -32602, message: "unregistered command method" } });
            continue;
          }
          const outcome = mutate(item.method, item.params || {}, baseRevisions);
          if (outcome.error) {
            results.push({ index, method: item.method, status: "rejected", error: outcome.error });
            if (outcome.error.code === -32003) stopped = true;
            continue;
          }
          if (outcome.changed) changed = true;
          results.push({ index, method: item.method, status: "applied", changed: outcome.changed, result: outcome.result });
        }
        let undoToken = null;
        if (changed) undoToken = recordUndo(before);
        const result = {
          changed,
          stopped,
          results,
          actor: "shared-rpc-credential",
          actor_label: params.actor_label || null,
          undo_token: undoToken,
        };
        state.ledger.set(params.retry_key, { fingerprint: normalized, result });
        return rpcResponse(result);
      }
      case "history.undo":
      case "history.redo": {
        if (!state.editing) return rpcError(-32011, "read-only vault");
        const invalidEnvelope = validateEnvelope(params);
        if (invalidEnvelope) return rpcError(invalidEnvelope.code, invalidEnvelope.message);
        const undo = request.method === "history.undo";
        const entry = undo ? state.undo.pop() : state.redo.pop();
        if (!entry) return rpcError(-32602, undo ? "nothing to undo" : "nothing to redo");
        const beforeSide = undo ? entry.before : entry.after;
        const afterSide = undo ? entry.after : entry.before;
        const current = captures();
        if (JSON.stringify(current.nodes) !== JSON.stringify(afterSide.nodes)) {
          if (undo) state.undo.push(entry);
          else state.redo.push(entry);
          return rpcError(-32003, "files changed externally: a.org", { paths: ["a.org"] });
        }
        const preRevision = new Map(
          afterSide.files.map((file) => [file.path, revisionOf(file.path)])
        );
        restore(beforeSide);
        if (undo) state.redo.push(entry);
        else state.undo.push(entry);
        const files = afterSide.files
          .map((file) => ({
            path: file.path,
            before_revision: preRevision.get(file.path),
            after_revision: revisionOf(file.path),
            changed: true,
          }))
          .filter((file) => file.before_revision !== file.after_revision);
        return rpcResponse({
          changed: true,
          files,
          actor: "shared-rpc-credential",
          actor_label: params.actor_label || null,
        });
      }
      default:
        return rpcError(-32601, "method not found");
    }
  }
  return { state, handle, revisionOf, bumpRevision };
}

function boardCards(doc) {
  return byClass(doc.byId("view"), "exp-card-wrap");
}

function boardCardFor(doc, id) {
  return boardCards(doc).find((card) => card.getAttribute("data-id") === id) || null;
}

function boardCardButton(doc, id) {
  const wrapper = boardCardFor(doc, id);
  return wrapper ? byClass(wrapper, "exp-board-card")[0] : null;
}

function boardColumn(doc, label) {
  return allElements(
    doc.byId("view"),
    (node) =>
      node.classList &&
      node.classList.contains("exp-board-column") &&
      node.getAttribute("data-board-column") === label
  )[0] || null;
}

function boardColumnIds(doc, label) {
  const column = boardColumn(doc, label);
  if (!column) return [];
  return byClass(column, "exp-card-wrap").map((wrapper) => wrapper.getAttribute("data-id"));
}

function boardIds(doc) {
  return boardCards(doc).map((wrapper) => wrapper.getAttribute("data-id"));
}

async function openBoard(harness) {
  await connect(harness);
  if (harness.app.state.route && harness.app.state.route.path !== "/board") {
    await harness.app.navigate("/board");
    await settle();
  }
}

async function selectBoardCard(harness, id) {
  const button = boardCardButton(harness.doc, id);
  assert.ok(button, `missing board card ${id}`);
  await button.click();
  await settle();
}

function choosePaletteCommand(harness, text) {
  keydown(harness.doc, harness.doc.byId("view"), "KeyK", { key: "k", metaKey: true });
  return settle()
    .then(() => {
      const input = harness.doc.byId("palette-input");
      input.value = text;
      input.emit("input", { target: input });
      return settle();
    })
    .then(() => {
      const input = harness.doc.byId("palette-input");
      keydown(harness.doc, input, "Enter", { key: "Enter" });
      return settle();
    });
}

test("keyboard state+rank move previews both commands, applies one batch, refreshes and undoes exact board order", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w2", "w3", "o1"]);
  assert.deepEqual(boardColumnIds(doc, "WORK"), ["w4", "w5"]);
  assert.deepEqual(boardColumnIds(doc, "SHIPPED"), []);
  await selectBoardCard(harness, "w1");
  const capturedRevision = server.revisionOf("a.org");
  const announcer = doc.byId("announcer");
  keydown(doc, doc.byId("view"), "KeyL", { key: "L", shiftKey: true });
  await settle();
  await settle();
  await settle();
  const previewCalls = server.state.calls.filter((call) => call.method === "command.preview");
  assert.equal(previewCalls.length, 2);
  assert.deepEqual(previewCalls[0].params, {
    command: "node.set_workflow_state",
    params: { id: "w1", state: "WORK", expected_revisions: { "a.org": capturedRevision } },
  });
  assert.equal(previewCalls[1].params.command, "node.set_rank");
  assert.equal(previewCalls[1].params.params.id, "w1");
  assert.equal(previewCalls[1].params.params.rank, "O");
  assert.deepEqual(previewCalls[1].params.params.expected_revisions, { "a.org": capturedRevision });
  const batchCalls = server.state.calls.filter((call) => call.method === "batch.apply");
  assert.equal(batchCalls.length, 1);
  const batch = batchCalls[0].params;
  assert.equal(batch.retry_scope, "scope-board");
  assert.ok(batch.retry_key);
  assert.equal(batch.actor_label, "browser-preview");
  assert.deepEqual(
    batch.items.map((item) => [item.method, item.params.id, item.params.state || item.params.rank]),
    [
      ["node.set_workflow_state", "w1", "WORK"],
      ["node.set_rank", "w1", "O"],
    ]
  );
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_workflow_state").length, 0);
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_rank").length, 0);
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "WORK");
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank, "O");
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w2", "w3", "o1"]);
  assert.deepEqual(boardColumnIds(doc, "WORK"), ["w4", "w5", "w1"]);
  assert.match(announcer.textContent, /Moved “Alpha” to WORK/);
  assert.equal(harness.app.state.history.canUndo(), true);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("exp-board-card"));
  assert.equal(doc.activeElement.getAttribute("aria-label").includes("Alpha"), true);
  assert.equal(allText(doc.byId("toast-viewport")).includes("Undo"), true);

  await doc.byId("history-undo").click();
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "OPEN");
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank, "A");
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w2", "w3", "o1"]);
  assert.deepEqual(boardColumnIds(doc, "WORK"), ["w4", "w5"]);
  assert.match(doc.byId("history-feedback").textContent, /Undid/);
  assert.equal(harness.app.state.history.canRedo(), true);
  await doc.byId("history-redo").click();
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "WORK");
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank, "O");
  assert.deepEqual(boardColumnIds(doc, "WORK"), ["w4", "w5", "w1"]);
  assert.match(doc.byId("history-feedback").textContent, /Redid/);
});

test("equal ranks between neighbors trigger one previewed normalization batch limited to the column and undo restores", async () => {
  const server = createBoardServer({ ranks: { w1: "A", w2: "A", w3: "A" } });
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w2", "w3", "o1"]);
  await selectBoardCard(harness, "w3");
  keydown(doc, doc.byId("view"), "KeyK", { key: "K", shiftKey: true });
  await settle();
  await settle();
  await settle();
  const previews = server.state.calls.filter((call) => call.method === "command.preview");
  assert.equal(previews.length, 4);
  assert.ok(previews.every((call) => call.params.command === "node.set_rank"));
  const batches = server.state.calls.filter((call) => call.method === "batch.apply");
  assert.equal(batches.length, 1);
  assert.deepEqual(
    batches[0].params.items.map((item) => [item.method, item.params.id, item.params.rank]),
    [
      ["node.set_rank", "w1", "001024"],
      ["node.set_rank", "w3", "002048"],
      ["node.set_rank", "w2", "003072"],
      ["node.set_rank", "o1", "004096"],
    ]
  );
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w3", "w2", "o1"]);
  assert.equal(server.state.nodes.find((item) => item.id === "w4").rank, "M");
  assert.ok(allText(doc.byId("toast-viewport")).includes("Ranks recomputed"));
  assert.ok(allText(doc.byId("toast-viewport")).includes("Undo"));
  await doc.byId("history-undo").click();
  await settle();
  await settle();
  await settle();
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w2", "w3", "o1"]);
  assert.deepEqual(
    ["w1", "w2", "w3"].map((id) => server.state.nodes.find((item) => item.id === id).rank),
    ["A", "A", "A"]
  );
});

test("palette Set status and next-column actions use the same board move and empty column", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  await choosePaletteCommand(harness, "Set status");
  assert.ok(byClass(doc.byId("modal-root"), "exp-structure-picker").length === 1);
  const options = byClass(doc.byId("modal-root"), "exp-structure-option");
  assert.deepEqual(
    options.map((option) => option.textContent),
    ["OPEN (current)", "WORK", "SHIPPED"]
  );
  assert.equal(doc.activeElement, options[0]);
  const shipped = options.find((option) => option.textContent === "SHIPPED");
  await shipped.click();
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "SHIPPED");
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank, "V");
  assert.deepEqual(boardColumnIds(doc, "SHIPPED"), ["w1"]);
  assert.equal(server.state.calls.filter((call) => call.method === "command.preview").length, 2);
  assert.equal(server.state.calls.filter((call) => call.method === "batch.apply").length, 1);

  await selectBoardCard(harness, "w4");
  await choosePaletteCommand(harness, "next column");
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w4").keyword, "SHIPPED");
  assert.deepEqual(boardColumnIds(doc, "SHIPPED"), ["w1", "w4"]);
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_workflow_state").length, 0);
});

test("custom workflow columns refuse undeclared states with valid keywords and zero RPC", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "o1");
  const callsBefore = server.state.calls.length;
  keydown(doc, doc.byId("view"), "KeyL", { key: "L", shiftKey: true });
  await settle();
  assert.match(doc.byId("announcer").textContent, /b\.org declares workflow states OPEN, SHIPPED/);
  assert.equal(
    server.state.calls.slice(callsBefore).filter((call) => call.method === "command.preview" || call.method === "batch.apply").length,
    0
  );
  assert.equal(server.state.nodes.find((item) => item.id === "o1").keyword, "OPEN");
  assert.equal(server.state.nodes.find((item) => item.id === "o1").rank, "Z");
});

test("filtered neighbors never normalize hidden cards and filtered duplicate ranks refuse reorder", async () => {
  const server = createBoardServer({
    flatFiltered: true,
    tags: { w1: ["visible"], w3: ["visible"] },
    ranks: { w1: "A", w2: "C", w3: "E" },
  });
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  const input = allElements(doc.byId("filter-bar"), (element) => element.id === "view-filter-input")[0];
  assert.ok(input, "filter input missing");
  input.value = "tag:visible";
  input.emit("keydown", { key: "Enter" });
  await settle();
  await settle();
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w3"]);
  await selectBoardCard(harness, "w3");
  keydown(doc, doc.byId("view"), "KeyK", { key: "K", shiftKey: true });
  await settle();
  await settle();
  await settle();
  const single = server.state.calls.filter((call) => call.method === "node.set_rank");
  assert.equal(single.length, 1);
  assert.equal(single[0].params.rank, "5");
  assert.equal(server.state.nodes.find((item) => item.id === "w2").rank, "C");
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w3", "w1"]);

  const duplicates = createBoardServer({
    flatFiltered: true,
    tags: { w1: ["visible"], w2: ["visible"], w3: ["visible"] },
    ranks: { w1: "A", w2: "A", w3: "A" },
  });
  const blocked = setup(duplicates, { pathname: "/board" });
  await openBoard(blocked);
  const bdoc = blocked.doc;
  const binput = allElements(bdoc.byId("filter-bar"), (element) => element.id === "view-filter-input")[0];
  binput.value = "tag:visible";
  binput.emit("keydown", { key: "Enter" });
  await settle();
  await settle();
  await selectBoardCard(blocked, "w3");
  const before = duplicates.state.calls.length;
  keydown(bdoc, bdoc.byId("view"), "KeyK", { key: "K", shiftKey: true });
  await settle();
  assert.match(bdoc.byId("announcer").textContent, /filtered or incomplete column/);
  assert.equal(
    duplicates.state.calls.slice(before).filter((call) => call.method === "command.preview" || call.method === "batch.apply" || call.method === "node.set_rank").length,
    0
  );
});

test("stale preview refuses with zero apply, and explicit reload allows a fresh move", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  server.bumpRevision("a.org");
  const nodesBefore = clone(server.state.nodes);
  keydown(doc, doc.byId("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_rank").length, 0);
  assert.equal(server.state.calls.filter((call) => call.method === "batch.apply").length, 0);
  assert.equal(doc.byId("stale").hidden, false);
  assert.match(doc.byId("stale").textContent, /Reload/);
  assert.match(doc.byId("live-assertive").textContent, /Nothing was changed/);
  assert.deepEqual(server.state.nodes, nodesBefore);
  assert.equal(harness.app.state.history.canUndo(), false);
  await harness.app.reloadCurrentRoute();
  await settle();
  await settle();
  assert.equal(doc.byId("stale").hidden, true);
  keydown(doc, doc.byId("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_rank").length, 1);
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w2", "w1", "w3", "o1"]);
});

test("batch stale rejection after preview refuses without writing or claiming success", async () => {
  const gate = createGate("batch.apply", "before");
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board", gates: [gate] });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  const nodesBefore = clone(server.state.nodes);
  keydown(doc, doc.byId("view"), "KeyL", { key: "L", shiftKey: true });
  await settle();
  await settle();
  assert.equal(server.state.calls.filter((call) => call.method === "command.preview").length, 2);
  server.bumpRevision("a.org");
  gate.enter();
  await settle();
  gate.release();
  await settle();
  await settle();
  await settle();
  assert.deepEqual(server.state.nodes, nodesBefore);
  assert.equal(doc.byId("stale").hidden, false);
  assert.match(doc.byId("live-assertive").textContent, /Nothing was changed/);
  assert.equal(harness.app.state.history.canUndo(), false);
  assert.equal(harness.app.state.history.canRedo(), false);
});

test("read-only S1 service and unmanaged cards refuse board moves with zero RPC or writes", async () => {
  const readOnly = createBoardServer({ editing: false });
  const harness = setup(readOnly, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  assert.equal(harness.app.engine.getContext().readOnly, true);
  keydown(doc, doc.byId("view"), "KeyL", { key: "L", shiftKey: true });
  await settle();
  assert.match(doc.byId("announcer").textContent, /read-only/i);
  const beforeCalls = readOnly.state.calls.length;
  const wrapper = boardCardFor(doc, "w1");
  const card = boardCardButton(doc, "w1");
  doc.elementFromPoint = () => boardColumn(doc, "WORK");
  card.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
  doc.emit("pointermove", { clientX: 20, clientY: 20, target: card });
  doc.emit("pointerup", { clientX: 20, clientY: 20, target: card });
  await settle();
  assert.equal(wrapper.getAttribute("data-dragging"), null);
  assert.equal(
    readOnly.state.calls.slice(beforeCalls).filter((call) => call.method === "command.preview" || call.method === "node.set_rank" || call.method === "batch.apply").length,
    0
  );
  const nodesBefore = clone(readOnly.state.nodes);

  const unmanaged = createBoardServer();
  unmanaged.state.nodes.find((item) => item.id === "w1").id = null;
  const uh = setup(unmanaged, { pathname: "/board" });
  await openBoard(uh);
  const udoc = uh.doc;
  const ucard = byClass(udoc.byId("view"), "exp-board-card").find((button) => button.getAttribute("aria-label").includes("Alpha"));
  await ucard.click();
  await settle();
  const beforeU = unmanaged.state.calls.length;
  keydown(udoc, udoc.byId("view"), "KeyL", { key: "L", shiftKey: true });
  await settle();
  assert.match(udoc.byId("announcer").textContent, /no Org ID/i);
  assert.equal(
    unmanaged.state.calls.slice(beforeU).filter((call) => call.method === "command.preview" || call.method === "batch.apply").length,
    0
  );
  assert.deepEqual(readOnly.state.nodes, nodesBefore);
  assert.equal(unmanaged.state.nodes.find((item) => item.title === "Alpha").keyword, "OPEN");
});

test("board pointer drag starts after 4px, keeps slot height, shows drop indicator, cancels with Esc and suppresses click", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  const source = boardCardFor(doc, "w1");
  const card = boardCardButton(doc, "w1");
  source.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  card.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  const workColumn = boardColumn(doc, "WORK");
  const wrapper4 = boardCardFor(doc, "w4");
  const wrapper5 = boardCardFor(doc, "w5");
  wrapper4.getBoundingClientRect = () => ({ top: 100, left: 0, width: 240, height: 80 });
  wrapper5.getBoundingClientRect = () => ({ top: 180, left: 0, width: 240, height: 80 });
  doc.elementFromPoint = (x, y) => (y >= 120 ? wrapper5 : card);
  card.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 10 });
  doc.emit("pointermove", { clientX: 3, clientY: 0, target: card });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), null);
  assert.equal(doc.byId("announcer").textContent, "");
  doc.emit("pointerup", { clientX: 3, clientY: 0, target: card });
  await settle();
  const belowClick = {
    target: doc.byId("view"),
    defaultPrevented: false,
    stopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.stopped = true; },
  };
  doc.emit("click", belowClick);
  assert.equal(belowClick.defaultPrevented, false);

  card.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 11 });
  doc.emit("pointermove", { clientX: 20, clientY: 260, target: wrapper5 });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), "true");
  assert.equal(source.getAttribute("data-slot-height"), "80");
  assert.equal(card.getAttribute("data-dragging"), "true");
  assert.equal(workColumn.getAttribute("data-drop-target"), "true");
  assert.equal(workColumn.getAttribute("data-drop-insertion-index"), "2");
  const indicator = byClass(workColumn, "exp-drop-indicator")[0];
  assert.ok(indicator);
  assert.equal(indicator.hidden, false);
  assert.equal(indicator.getAttribute("data-insertion-index"), "2");
  assert.equal(indicator.getAttribute("data-after-key"), "w5");
  assert.match(doc.byId("announcer").textContent, /Drop to move “Alpha” to WORK/);
  const beforeCancel = server.state.calls.length;
  keydown(doc, doc.byId("view"), "Escape", { key: "Escape" });
  await settle();
  assert.equal(
    server.state.calls.slice(beforeCancel).filter((call) => call.method === "command.preview" || call.method === "batch.apply").length,
    0
  );
  assert.equal(source.getAttribute("data-dragging"), null);
  assert.equal(card.getAttribute("data-dragging"), null);
  assert.equal(workColumn.getAttribute("data-drop-target"), null);
  assert.equal(indicator.hidden, true);
  assert.match(doc.byId("announcer").textContent, /Drag cancelled/);
  assert.equal(doc.activeElement, card);
  const cancelClick = {
    target: doc.byId("view"),
    defaultPrevented: false,
    stopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.stopped = true; },
  };
  doc.emit("click", cancelClick);
  assert.equal(cancelClick.defaultPrevented, true);

  // Drop now applies the same state+rank batch and keeps focus on the moved card.
  doc.elementFromPoint = (x, y) => workColumn;
  card.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 12 });
  doc.emit("pointermove", { clientX: 20, clientY: 260, target: workColumn });
  await settle();
  doc.emit("pointerup", { clientX: 20, clientY: 260, target: workColumn });
  await settle();
  await settle();
  await settle();
  assert.deepEqual(boardColumnIds(doc, "WORK"), ["w4", "w5", "w1"]);
  assert.equal(server.state.calls.filter((call) => call.method === "batch.apply").length, 1);
  const moved = boardCardButton(doc, "w1");
  assert.equal(doc.activeElement, moved);
  assert.deepEqual(boardIds(doc), ["w2", "w3", "o1", "w4", "w5", "w1"]);
});

test("pending board move marks card Moving then Saving after 300ms, suppresses duplicates, and uncertain replies block replay", async () => {
  const gate = createGate("node.set_rank", "before");
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board", gates: [gate] });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  keydown(doc, doc.byId("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  const wrapper = boardCardFor(doc, "w1");
  assert.equal(wrapper.getAttribute("data-pending"), "true");
  assert.equal(wrapper.getAttribute("aria-busy"), "true");
  assert.ok(allText(wrapper).includes("Moving…"));
  assert.equal(server.state.calls.filter((call) => call.method === "command.preview").length, 1);
  assert.equal(harness.client.sent.filter((call) => call.method === "node.set_rank").length, 1);
  keydown(doc, doc.byId("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  assert.equal(harness.client.sent.filter((call) => call.method === "command.preview").length, 1);
  assert.equal(harness.client.sent.filter((call) => call.method === "node.set_rank").length, 1);
  harness.clock.advance(299);
  await settle();
  assert.ok(allText(wrapper).includes("Moving…"));
  harness.clock.advance(1);
  await settle();
  assert.ok(allText(wrapper).includes("Saving…"));
  gate.enter();
  gate.release();
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank !== "A", true);
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w2", "w1", "w3", "o1"]);

  const failing = createBoardServer();
  const failingHarness = setup(failing, {
    pathname: "/board",
    failures: [{ method: "node.set_rank", transport: true, message: "connection lost" }],
  });
  await openBoard(failingHarness);
  const fdoc = failingHarness.doc;
  await selectBoardCard(failingHarness, "w1");
  keydown(fdoc, fdoc.byId("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.match(fdoc.byId("live-assertive").textContent, /couldn’t confirm the move/);
  assert.equal(fdoc.byId("stale").hidden, false);
  const beforeBlocked = failing.state.calls.filter((call) => call.method === "node.set_rank").length;
  await selectBoardCard(failingHarness, "w2");
  keydown(fdoc, fdoc.byId("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  assert.match(fdoc.byId("live-assertive").textContent, /couldn’t confirm/);
  assert.equal(failing.state.calls.filter((call) => call.method === "node.set_rank").length, beforeBlocked);
});

test("previous-column keyboard move and palette top/bottom reorder share previewed commands", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w4");
  keydown(doc, doc.byId("view"), "KeyH", { key: "H", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w4").keyword, "OPEN");
  assert.equal(server.state.nodes.find((item) => item.id === "w4").rank, "a");
  assert.deepEqual(boardColumnIds(doc, "WORK"), ["w5"]);
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w2", "w3", "o1", "w4"]);
  const previews = server.state.calls.filter((call) => call.method === "command.preview");
  assert.equal(previews.length, 2);
  assert.equal(previews[0].params.command, "node.set_workflow_state");
  assert.equal(previews[1].params.command, "node.set_rank");
  assert.equal(server.state.calls.filter((call) => call.method === "batch.apply").length, 1);

  const paletteServer = createBoardServer();
  const paletteHarness = setup(paletteServer, { pathname: "/board" });
  await openBoard(paletteHarness);
  const pdoc = paletteHarness.doc;
  await selectBoardCard(paletteHarness, "w3");
  await choosePaletteCommand(paletteHarness, "Reorder active task");
  const options = byClass(pdoc.byId("modal-root"), "exp-structure-option");
  assert.deepEqual(
    options.map((option) => option.textContent),
    ["Move to top of OPEN", "Move to bottom of OPEN"]
  );
  assert.equal(pdoc.activeElement, options[0]);
  await options[0].click();
  await settle();
  await settle();
  await settle();
  assert.equal(paletteServer.state.nodes.find((item) => item.id === "w3").rank, "5");
  assert.deepEqual(boardColumnIds(pdoc, "OPEN"), ["w3", "w1", "w2", "o1"]);
  const firstRank = paletteServer.state.calls.filter((call) => call.method === "node.set_rank").at(-1);
  assert.equal(firstRank.params.rank, "5");

  await choosePaletteCommand(paletteHarness, "Reorder active task");
  const bottomOptions = byClass(pdoc.byId("modal-root"), "exp-structure-option");
  await bottomOptions[1].click();
  await settle();
  await settle();
  await settle();
  assert.equal(paletteServer.state.nodes.find((item) => item.id === "w3").rank, "a");
  assert.deepEqual(boardColumnIds(pdoc, "OPEN"), ["w1", "w2", "o1", "w3"]);
  assert.equal(paletteServer.state.calls.filter((call) => call.method === "node.set_rank").length, 2);
});

test("drag threshold is exactly 4px and dropping on the current slot is a no-op", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  const source = boardCardFor(doc, "w1");
  const card = boardCardButton(doc, "w1");
  source.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  card.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  doc.elementFromPoint = () => card;
  const beforeCalls = server.state.calls.length;
  card.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 31 });
  doc.emit("pointermove", { clientX: 3.99, clientY: 0, target: card });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), null);
  doc.emit("pointermove", { clientX: 4, clientY: 0, target: card });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), "true");
  assert.equal(source.getAttribute("data-slot-height"), "80");
  doc.emit("pointerup", { clientX: 4, clientY: 0, target: card });
  await settle();
  await settle();
  assert.equal(server.state.calls.length, beforeCalls);
  assert.equal(doc.byId("announcer").textContent, "No change; the card stays in place.");
  assert.equal(harness.app.state.history.canUndo(), false);
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank, "A");
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "OPEN");
});

test("drag drop into an empty column previews state and rank and focuses the moved card", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  const source = boardCardFor(doc, "w1");
  const card = boardCardButton(doc, "w1");
  source.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  card.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  const shipped = boardColumn(doc, "SHIPPED");
  doc.elementFromPoint = () => shipped;
  card.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 32 });
  doc.emit("pointermove", { clientX: 20, clientY: 120, target: shipped });
  await settle();
  assert.equal(shipped.getAttribute("data-drop-target"), "true");
  assert.equal(shipped.getAttribute("data-drop-insertion-index"), "0");
  const indicator = byClass(shipped, "exp-drop-indicator")[0];
  assert.equal(indicator.hidden, false);
  assert.equal(indicator.getAttribute("data-insertion-index"), "0");
  assert.match(doc.byId("announcer").textContent, /Drop to move “Alpha” to SHIPPED/);
  doc.emit("pointerup", { clientX: 20, clientY: 120, target: shipped });
  await settle();
  await settle();
  await settle();
  const moved = server.state.nodes.find((item) => item.id === "w1");
  assert.equal(moved.keyword, "SHIPPED");
  assert.equal(moved.rank, "V");
  assert.deepEqual(boardColumnIds(doc, "SHIPPED"), ["w1"]);
  assert.equal(doc.activeElement, boardCardButton(doc, "w1"));
  assert.equal(server.state.calls.filter((call) => call.method === "batch.apply").length, 1);
});

test("stale poll during an active drag cancels the drag with zero drop mutation", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  const source = boardCardFor(doc, "w1");
  const card = boardCardButton(doc, "w1");
  source.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  card.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  const work = boardColumn(doc, "WORK");
  doc.elementFromPoint = () => work;
  card.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 33 });
  doc.emit("pointermove", { clientX: 20, clientY: 120, target: work });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), "true");
  const indicator = byClass(work, "exp-drop-indicator")[0];
  assert.equal(indicator.hidden, false);
  server.bumpRevision("a.org");
  const callsBeforePoll = server.state.calls.length;
  await harness.app.checkConnection();
  await settle();
  assert.equal(source.getAttribute("data-dragging"), null);
  assert.equal(work.getAttribute("data-drop-target"), null);
  assert.equal(indicator.hidden, true);
  assert.equal(doc.byId("stale").hidden, false);
  const postPollMutations = server.state.calls
    .slice(callsBeforePoll)
    .filter((call) => call.method !== "view.query");
  assert.equal(postPollMutations.length, 0);
  doc.emit("pointerup", { clientX: 20, clientY: 120, target: work });
  await settle();
  assert.equal(server.state.calls.filter((call) => call.method === "command.preview").length, 0);
  assert.equal(server.state.calls.filter((call) => call.method === "batch.apply").length, 0);
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "OPEN");
});

test("touch long-press starts board drag after 300ms and movement before it cancels", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  const source = boardCardFor(doc, "w1");
  const card = boardCardButton(doc, "w1");
  source.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  card.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  const work = boardColumn(doc, "WORK");
  doc.elementFromPoint = () => work;

  card.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 41, pointerType: "touch" });
  doc.emit("pointermove", { clientX: 12, clientY: 0, target: card, pointerType: "touch" });
  await settle();
  harness.clock.advance(300);
  await settle();
  assert.equal(source.getAttribute("data-dragging"), null);
  doc.emit("pointerup", { clientX: 12, clientY: 0, target: card, pointerType: "touch" });
  await settle();
  assert.equal(server.state.calls.filter((call) => call.method === "command.preview").length, 0);

  card.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 42, pointerType: "touch" });
  await settle();
  harness.clock.advance(299);
  await settle();
  assert.equal(source.getAttribute("data-dragging"), null);
  harness.clock.advance(1);
  await settle();
  assert.equal(source.getAttribute("data-dragging"), "true");
  doc.emit("pointermove", { clientX: 20, clientY: 120, target: work, pointerType: "touch" });
  await settle();
  doc.emit("pointerup", { clientX: 20, clientY: 120, target: work, pointerType: "touch" });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "WORK");
  assert.deepEqual(boardColumnIds(doc, "WORK"), ["w4", "w5", "w1"]);
});

test("uncertain pre-write board move reconciles on Reload and explicit retry reuses its retry key; lost reply reloads without replay", async () => {
  const server = createBoardServer();
  const harness = setup(server, {
    pathname: "/board",
    failures: [{ method: "node.set_rank", transport: true, message: "connection lost" }],
  });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  keydown(doc, doc.byId("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.match(doc.byId("live-assertive").textContent, /couldn’t confirm the move/);
  assert.equal(doc.byId("stale").hidden, false);
  const firstRankCalls = harness.client.sent.filter((call) => call.method === "node.set_rank");
  assert.equal(firstRankCalls.length, 1);
  const firstRetryKey = firstRankCalls[0].params.retry_key;
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank, "A");
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_rank").length, 0);
  await harness.app.reloadCurrentRoute();
  await settle();
  await settle();
  assert.equal(doc.byId("stale").hidden, true);
  keydown(doc, doc.byId("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  await settle();
  const retryRankCalls = harness.client.sent.filter((call) => call.method === "node.set_rank");
  assert.equal(retryRankCalls.length, 2);
  assert.equal(retryRankCalls[1].params.retry_key, firstRetryKey);
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank, "D");
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w2", "w1", "w3", "o1"]);

  const lostServer = createBoardServer();
  const lostHarness = setup(lostServer, {
    pathname: "/board",
    failures: [{ method: "node.set_rank", transport: true, message: "lost reply", afterWrite: true }],
  });
  await openBoard(lostHarness);
  const ldoc = lostHarness.doc;
  await selectBoardCard(lostHarness, "w1");
  keydown(ldoc, ldoc.byId("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.match(ldoc.byId("live-assertive").textContent, /couldn’t confirm the move/);
  assert.equal(lostServer.state.nodes.find((item) => item.id === "w1").rank, "D");
  assert.deepEqual(boardColumnIds(ldoc, "OPEN"), ["w1", "w2", "w3", "o1"]);
  assert.equal(lostHarness.client.sent.filter((call) => call.method === "node.set_rank").length, 1);
  await lostHarness.app.reloadCurrentRoute();
  await settle();
  await settle();
  assert.equal(ldoc.byId("stale").hidden, true);
  assert.deepEqual(boardColumnIds(ldoc, "OPEN"), ["w2", "w1", "w3", "o1"]);
  assert.equal(lostHarness.client.sent.filter((call) => call.method === "node.set_rank").length, 1);
  assert.equal(lostHarness.app.state.history.canUndo(), false);
});

test("multi-selection refuses state commands and drag readiness with zero RPC", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  await byClass(boardCardFor(doc, "w2"), "exp-card-checkbox")[0].click();
  await settle();
  await byClass(boardCardFor(doc, "w1"), "exp-card-checkbox")[0].click();
  await settle();
  assert.equal(harness.app.state.selectedKeys.length, 2);
  const before = server.state.calls.length;
  keydown(doc, doc.byId("view"), "KeyS", { key: "s" });
  await settle();
  assert.equal(doc.byId("modal-root").children.length, 0);
  assert.match(doc.byId("announcer").textContent, /one card at a time/);
  await choosePaletteCommand(harness, "Set status");
  assert.equal(doc.byId("modal-root").children.length, 0);
  assert.equal(harness.client.sent.filter((call) => call.method === "command.preview").length, 0);
  assert.equal(boardCardButton(doc, "w1").getAttribute("data-draggable"), "false");
  const card = boardCardButton(doc, "w1");
  card.emit("pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 44 });
  doc.emit("pointermove", { clientX: 20, clientY: 20, target: card });
  doc.emit("pointerup", { clientX: 20, clientY: 20, target: card });
  await settle();
  assert.equal(boardCardFor(doc, "w1").getAttribute("data-dragging"), null);
  assert.equal(
    server.state.calls.slice(before).filter((call) => call.method === "command.preview" || call.method === "batch.apply").length,
    0
  );
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "OPEN");
});

test("filtered move-out selects the next neighbor, focuses it and announces once; data-draggable matches CSS", async () => {
  const server = createBoardServer({ flatFiltered: true });
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  assert.equal(boardCardButton(doc, "w1").getAttribute("data-draggable"), "true");
  assert.equal(boardCardFor(doc, "w1").getAttribute("data-draggable"), null);
  const css = fs.readFileSync(path.join(__dirname, "app.css"), "utf8");
  assert.ok(css.includes('.exp-board-card[data-draggable="true"]'));
  const announcer = doc.byId("announcer");
  const messages = [];
  let announcerText = announcer.textContent;
  Object.defineProperty(announcer, "textContent", {
    configurable: true,
    get() {
      return announcerText;
    },
    set(value) {
      announcerText = String(value);
      if (announcerText) messages.push(announcerText);
    },
  });
  const input = allElements(doc.byId("filter-bar"), (element) => element.id === "view-filter-input")[0];
  input.value = "state:OPEN";
  input.emit("keydown", { key: "Enter" });
  await settle();
  await settle();
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w2", "w3", "o1"]);
  await selectBoardCard(harness, "w1");
  keydown(doc, doc.byId("view"), "KeyL", { key: "L", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "WORK");
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w2", "w3", "o1"]);
  assert.deepEqual(boardColumnIds(doc, "WORK"), []);
  assert.equal(harness.app.state.selectedKey, "a.org\u0000100");
  assert.equal(doc.activeElement, boardCardButton(doc, "w2"));
  const movedOutMessages = messages.filter((message) => /Moved out of this view/.test(message));
  assert.equal(movedOutMessages.length, 1);
  assert.match(movedOutMessages[0], /Moved “Alpha” to WORK\. Moved out of this view\./);

  const zeroServer = createBoardServer({ flatFiltered: true });
  const zeroHarness = setup(zeroServer, { pathname: "/board" });
  await openBoard(zeroHarness);
  const zdoc = zeroHarness.doc;
  const zinput = allElements(zdoc.byId("filter-bar"), (element) => element.id === "view-filter-input")[0];
  zinput.value = "ZeroMatch";
  zinput.emit("keydown", { key: "Enter" });
  await settle();
  await settle();
  assert.deepEqual(
    zeroHarness.app.state.workspace.sections.map((section) => section.label),
    ["OPEN", "WORK", "SHIPPED"]
  );
  assert.match(allText(zdoc.byId("view")), /No tasks match/);
  assert.equal(allText(zdoc.byId("view")).includes("TO DO"), false);
});

test("pending board overlay is absolutely positioned and data-draggable targets the board card CSS", async () => {
  const gate = createGate("node.set_rank", "before");
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board", gates: [gate] });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  keydown(doc, doc.byId("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  const wrapper = boardCardFor(doc, "w1");
  const pending = byClass(wrapper, "exp-board-move-pending")[0];
  assert.ok(pending);
  assert.ok(allText(pending).includes("Moving…"));
  const css = fs.readFileSync(path.join(__dirname, "app.css"), "utf8");
  assert.match(css, /\.exp-card-wrap \.exp-board-move-pending\s*\{[^}]*position:\s*absolute;/);
  assert.match(css, /\.exp-card-wrap \.exp-board-move-pending\s*\{[^}]*pointer-events:\s*none;/);
  assert.ok(css.includes('.exp-board-card[data-draggable="true"]'));
  assert.ok(css.includes("cursor: grab;"));
  gate.enter();
  gate.release();
  await settle();
  await settle();
  await settle();
  assert.equal(byClass(wrapper, "exp-board-move-pending").length, 0);
});

test("non-board row state picker uses shared workflow command with focus, status and undo", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/tasks" });
  await connect(harness);
  await settle();
  await settle();
  const doc = harness.doc;
  const view = doc.byId("view");
  assert.equal(harness.app.state.route.kind, "view");
  assert.equal(harness.app.state.workspace.layout, "list");
  const row = allElements(
    view,
    (element) => element.classList && element.classList.contains("node") && /Alpha/.test(element.getAttribute("aria-label") || "")
  )[0];
  assert.ok(row, "missing row for w1");
  await row.click();
  await settle();
  assert.equal(harness.app.state.selectedKey, "a.org\u00000");
  const revision = server.revisionOf("a.org");

  keydown(doc, view, "KeyS", { key: "s" });
  await settle();
  assert.ok(harness.app.state.structurePicker);
  assert.equal(harness.app.state.structurePicker.commandId, "node.set_workflow_state");
  const options = byClass(doc.byId("modal-root"), "exp-structure-option");
  assert.ok(options.some((option) => /OPEN \(current\)/.test(allText(option))));
  const work = options.find((option) => allText(option) === "WORK");
  assert.ok(work, "missing WORK option");
  await work.click();
  await settle();
  await settle();
  await settle();

  const preview = server.state.calls.filter((call) => call.method === "command.preview");
  assert.equal(preview.length, 1);
  assert.deepEqual(preview[0].params, {
    command: "node.set_workflow_state",
    params: {
      id: "w1",
      state: "WORK",
      expected_revisions: { "a.org": revision },
    },
  });
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_workflow_state").length, 1);
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_rank").length, 0);
  assert.equal(server.state.calls.filter((call) => call.method === "batch.apply").length, 0);
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "WORK");
  assert.equal(harness.app.state.selectedKey, "a.org\u00000");
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  assert.match(doc.activeElement.getAttribute("aria-label") || "", /Alpha/);
  assert.match(allText(doc.byId("toast-viewport")), /Undo/);
  assert.equal(harness.app.state.history.canUndo(), true);
  const feedback = doc.byId("lifecycle-feedback") || allElements(
    doc.byId("banner-region"),
    (element) => element.getAttribute && element.getAttribute("id") === "lifecycle-feedback"
  )[0];
  assert.ok(feedback);
  assert.match(allText(feedback), /Moved “Alpha” to WORK\./);

  keydown(doc, view, "KeyZ", { key: "z", metaKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "OPEN");
  assert.equal(harness.app.state.selectedKey, "a.org\u00000");
  assert.match(doc.byId("history-feedback").textContent, /Undid Set status\./);
});
