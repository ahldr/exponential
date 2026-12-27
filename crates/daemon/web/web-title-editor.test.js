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
    previewError: null,
    paged: Boolean(options.paged),
    pagedEditing: options.pagedEditing !== false,
    pagedNode: options.pagedNode ? clone(options.pagedNode) : null,
  };
  function pagedRevision() {
    return `file-rev-paged-${state.writes + 1}`;
  }
  function pagedSnapshotRevision() {
    return `rev-paged-${state.writes + 1}`;
  }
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
                editing: state.pagedEditing,
                previews: state.pagedEditing,
                methods:
                  [
                    "system.capabilities",
                    "view.query",
                    "node.detail",
                    "search.query",
                    "diagnostics.list",
                    ...(state.pagedEditing
                      ? ["mutations.retry_scope", "node.edit_title", "command.preview"]
                      : []),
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
        if (state.paged && !state.pagedEditing) {
          return rpcError(-32601, "method not found");
        }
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
          known_revision: pagedSnapshotRevision(),
          snapshot_revision: pagedSnapshotRevision(),
          files: [{ path: "paged.org", revision: pagedRevision() }],
          total: 1,
          offset: 0,
          limit: 50,
          returned: 1,
          has_more: false,
          next_cursor: null,
          grouped: true,
          groups: [{ label: isBoard ? "TO DO" : "Paged", total: 1, nodes: [clone(node)] }],
        });
      }
      case "node.detail": {
        const node = clone(state.pagedNode);
        return rpcResponse({
          vault: "TestVault",
          node,
          file: { path: "paged.org", revision: pagedRevision() },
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
        if (state.previewError) return rpcError(state.previewError.code, state.previewError.message);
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
        let node;
        let file;
        if (state.paged) {
          node = state.pagedNode && state.pagedNode.id === body.id ? state.pagedNode : null;
          file = node ? { path: "paged.org", revision: pagedRevision() } : null;
        } else {
          node = state.snapshot.nodes.find((entry) => entry.id === body.id);
          file = node ? state.snapshot.files.find((entry) => entry.path === node.path) : null;
        }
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
              after_revision: changed
                ? state.paged
                  ? `file-rev-paged-${state.writes + 2}`
                  : `file-rev-${state.writes + 2}`
                : file.revision,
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
        if (state.paged) {
          const node = state.pagedNode && state.pagedNode.id === params.id ? state.pagedNode : null;
          const file = node ? { path: "paged.org", revision: pagedRevision() } : null;
          if (!node || !file || params.expected_revision !== file.revision) {
            const error = rpcError(-32003, "source revision changed; inspect the source again");
            state.ledger.set(params.retry_key, { fingerprint, error });
            return error;
          }
          const changed = params.title !== node.title;
          if (changed) {
            state.writes += 1;
            state.pagedNode = { ...state.pagedNode, title: params.title };
          }
          const result = {
            changed,
            id: params.id,
            path: "paged.org",
            revision: pagedRevision(),
            files: [
              {
                path: "paged.org",
                before_revision: file.revision,
                after_revision: pagedRevision(),
                changed,
              },
            ],
          };
          state.ledger.set(params.retry_key, { fingerprint, result });
          return rpcResponse(result);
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

function draftButton(doc, action) {
  return allElements(
    doc.byId("drafts-list"),
    (element) =>
      typeof element.getAttribute === "function" &&
      element.getAttribute("data-draft-action") === action
  )[0];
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
  const server = createServer(makeSnapshot(), {
    paged: true,
    pagedEditing: false,
    pagedNode,
  });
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
    byClass(doc.byId("view"), "exp-row").find(
      (row) => row.getAttribute("data-id") === id
    ) || null
  );
}

test("paged row editor previews and applies with the view file revision, refreshes through view.query and restores row focus", async () => {
  const gates = [];
  const harness = await setupPagedEditing({ gates });
  assert.equal(harness.app.state.mode, "paged");
  const doc = harness.doc;
  const view = doc.byId("view");
  const main = doc.byId("main-content");
  main.scrollTop = 44;
  const row = rowForPaged(doc);
  assert.ok(row);
  const rowOpen = byClass(row, "node")[0];
  assert.ok(rowOpen);
  await rowOpen.click();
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
  const input = doc.byId("edit-title");
  assert.equal(doc.activeElement, input);
  assert.equal(input.value, "Paged task");
  assert.match(doc.byId("vault-label").textContent, /title editing/i);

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
  assert.equal(doc.byId("announcer").textContent.includes("Saved"), false);
  assert.equal(doc.byId("title-feedback").hidden, true);
  refreshGate.release();
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "confirmed");
  assert.equal(inlineEditorFor(doc, "row"), null);
  assert.ok(allText(view).includes("Paged renamed"));
  assert.match(doc.byId("edit-status").textContent, /file-rev-paged-2/);
  assert.equal(doc.byId("title-feedback").hidden, false);
  assert.equal(doc.byId("title-feedback").getAttribute("role"), "status");
  assert.equal(doc.byId("title-feedback").getAttribute("aria-live"), "polite");
  assert.equal(doc.byId("title-feedback").getAttribute("data-kind"), "success");
  assert.match(doc.byId("title-feedback").textContent, /file-rev-paged-2/);
  assert.equal(doc.byId("announcer").textContent, "Saved.");
  assert.equal(harness.app.engine.getLayers().length, 0);
  assert.ok(doc.activeElement.classList.contains("node"));
  assert.equal(harness.app.state.selectedKey, key);
  assert.equal(main.scrollTop, 44);

  const nextRowOpen = byClass(rowForPaged(doc), "node")[0];
  await nextRowOpen.click();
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
  const boardTab = doc
    .byId("tabs")
    .children.find((button) => button.textContent === "Board");
  await boardTab.click();
  await settle();
  const view = doc.byId("view");
  const card = byClass(view, "exp-board-card")[0];
  assert.ok(card);
  await card.click();
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  const editor = inlineEditorFor(doc, "board-card");
  assert.ok(editor);
  const editingCard = byClass(view, "exp-board-card")[0];
  assert.ok(byClass(editingCard, "exp-inline-title-editor").includes(editor));
  const input = doc.byId("edit-title");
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
  assert.match(doc.byId("edit-status").textContent, /file-rev-paged-2/);
  assert.equal(doc.byId("title-feedback").hidden, false);
  assert.match(doc.byId("title-feedback").textContent, /file-rev-paged-2/);
});

test("paged peek inline editor uses the detail revision, refreshes peek and view, and restores peek focus", async () => {
  const harness = await setupPagedEditing();
  const doc = harness.doc;
  const view = doc.byId("view");
  const peekButton = byClass(rowForPaged(doc), "exp-row-peek")[0];
  assert.ok(peekButton);
  await peekButton.click();
  await settle();
  await settle();
  assert.equal(harness.app.state.peekOpen, true);
  const peek = allElements(
    doc.byId("peek-region"),
    (node) => node.classList && node.classList.contains("exp-peek")
  )[0];
  assert.ok(peek);
  keydown(doc, peek, "KeyE", { key: "e" });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "editor");
  const editor = inlineEditorFor(doc, "peek");
  assert.ok(editor);
  assert.ok(allText(peek).includes("Paged task"));
  const input = doc.byId("edit-title");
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
  assert.ok(allText(doc.byId("peek-region")).includes("Peek renamed"));
  assert.ok(allText(view).includes("Peek renamed"));
  assert.ok(doc.activeElement.classList.contains("exp-peek-title"));
  assert.match(doc.byId("edit-status").textContent, /file-rev-paged-2/);
  assert.equal(doc.byId("title-feedback").hidden, false);
  assert.match(doc.byId("title-feedback").textContent, /file-rev-paged-2/);
});

test("paged detail inline editor uses the detail model revision, refreshes through node.detail and restores title focus", async () => {
  const harness = await setupPagedEditing();
  const doc = harness.doc;
  await harness.app.navigate("/tasks/task-paged");
  await settle();
  await settle();
  const view = doc.byId("view");
  assert.ok(allText(view).includes("Paged task"));
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "editor");
  const editor = inlineEditorFor(doc, "detail");
  assert.ok(editor);
  assert.ok(byClass(view, "exp-detail-title").length === 1);
  const input = doc.byId("edit-title");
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
  assert.match(doc.byId("edit-status").textContent, /file-rev-paged-2/);
  assert.equal(doc.byId("title-feedback").hidden, false);
  assert.match(doc.byId("title-feedback").textContent, /file-rev-paged-2/);
});

test("paged stale commit keeps the draft, Reload latest refreshes the view, and explicit resubmit uses the refreshed revision", async () => {
  const harness = await setupPagedEditing({ storage: memoryStorage() });
  const doc = harness.doc;
  const view = doc.byId("view");
  const rowOpen = byClass(rowForPaged(doc), "node")[0];
  await rowOpen.click();
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  const input = doc.byId("edit-title");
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
  assert.equal(doc.byId("edit-status").textContent, "This file changed. Your draft is here.");
  const reload = byClass(view, "exp-inline-title-reload")[0];
  assert.ok(reload);
  assert.equal(reload.hidden, false);
  await reload.click();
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
  assert.match(doc.byId("edit-status").textContent, /file-rev-paged-3/);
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
    const view = doc.byId("view");
    const rowOpen = byClass(rowForPaged(doc), "node")[0];
    await rowOpen.click();
    await settle();
    keydown(doc, view, "KeyE", { key: "e" });
    await settle();
    const input = doc.byId("edit-title");
    typeInto(doc, input, "Uncertain paged title");
    keydown(doc, input, "Enter", { key: "Enter" });
    await settle();
    await settle();
    assert.equal(harness.app.state.commandFeedback.phase, "uncertain", name);
    assert.equal(harness.app.state.stale, true, name);
    assert.equal(doc.byId("stale").hidden, false, name);
    assert.equal(countSent(harness.client, "node.edit_title"), 1, name);
    assert.equal(harness.server.state.writes, 0, name);

    const reloaded = await harness.app.reloadCurrentRoute();
    await settle();
    assert.equal(reloaded, true, name);
    assert.equal(harness.app.state.stale, false, name);
    assert.equal(doc.byId("stale").hidden, true, name);
    assert.equal(doc.byId("status").textContent, "Connected", name);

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
  const view = doc.byId("view");
  await byClass(rowForPaged(doc), "node")[0].click();
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  const input = doc.byId("edit-title");
  typeInto(doc, input, "Uncertain paged title");
  keydown(doc, input, "Enter", { key: "Enter" });
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "uncertain");
  assert.equal(harness.app.state.stale, true);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  keydown(doc, input, "Escape", { key: "Escape" });
  await settle();

  await doc.byId("connect").click();
  await settle();
  assert.equal(harness.app.state.mode, "paged");
  assert.equal(harness.app.state.stale, false);
  assert.equal(doc.byId("status").textContent, "Connected");

  await byClass(rowForPaged(doc), "node")[0].click();
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  typeInto(doc, doc.byId("edit-title"), "Recovered paged title");
  keydown(doc, doc.byId("edit-title"), "Enter", { key: "Enter", metaKey: true });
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
    const view = doc.byId("view");
    await byClass(rowForPaged(doc), "node")[0].click();
    await settle();
    keydown(doc, view, "KeyE", { key: "e" });
    await settle();
    const input = doc.byId("edit-title");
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
    assert.equal(doc.byId("stale").hidden, false, name);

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
  const view = doc.byId("view");
  await byClass(rowForPaged(doc), "node")[0].click();
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  const input = doc.byId("edit-title");
  typeInto(doc, input, "Uncertain paged title");
  keydown(doc, input, "Enter", { key: "Enter" });
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "uncertain");
  const staleText = doc.byId("stale").textContent;

  await doc.byId("connect").click();
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "editor");
  assert.equal(harness.app.state.connected, true);
  assert.equal(harness.app.state.stale, true);
  assert.equal(doc.byId("stale").hidden, false);
  assert.equal(doc.byId("stale").textContent, staleText);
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
  const view = doc.byId("view");
  await byClass(rowForPaged(doc), "node")[0].click();
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  const input = doc.byId("edit-title");
  typeInto(doc, input, "Uncertain paged title");
  keydown(doc, input, "Enter", { key: "Enter" });
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "uncertain");
  const staleText = doc.byId("stale").textContent;
  keydown(doc, input, "Escape", { key: "Escape" });
  await settle();

  harness.client.failures.push({
    method: "view.query",
    code: -32006,
    message: "vault unavailable",
  });
  await doc.byId("connect").click();
  await settle();
  assert.equal(harness.app.state.mode, "paged");
  assert.equal(harness.app.state.connected, true);
  assert.equal(harness.app.state.stale, true);
  assert.equal(doc.byId("stale").hidden, false);
  assert.equal(doc.byId("stale").textContent, staleText);
  assert.ok(harness.app.state.viewError);

  harness.app.state.stale = false;
  await harness.app.navigate("/tasks");
  await settle();
  await byClass(rowForPaged(doc), "node")[0].click();
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  typeInto(doc, doc.byId("edit-title"), "Another paged title");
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
  const view = doc.byId("view");
  await byClass(rowForPaged(doc), "node")[0].click();
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  const input = doc.byId("edit-title");
  typeInto(doc, input, "Uncertain paged title");
  keydown(doc, input, "Enter", { key: "Enter" });
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "uncertain");
  const staleText = doc.byId("stale").textContent;
  keydown(doc, input, "Escape", { key: "Escape" });
  await settle();

  harness.client.failures.push({
    method: "diagnostics.list",
    code: -32006,
    message: "diagnostics unavailable",
  });
  await doc.byId("connect").click();
  await settle();
  assert.equal(harness.app.state.connected, true);
  assert.equal(harness.app.state.stale, true);
  assert.equal(doc.byId("stale").hidden, false);
  assert.equal(doc.byId("stale").textContent, staleText);

  harness.app.state.stale = false;
  await byClass(rowForPaged(doc), "node")[0].click();
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  typeInto(doc, doc.byId("edit-title"), "Another paged title");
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
  await byClass(firstRow, "node")[0].click();
  await settle();
  const input = first.doc.byId("edit-title");
  keydown(first.doc, first.doc.byId("view"), "KeyE", { key: "e" });
  typeInto(first.doc, input, "Stored paged draft");
  first.clock.advance(300);
  const stored = JSON.parse(storage.getItem("exponential.web.drafts.vault-paged"));
  assert.equal(stored.drafts[0].content, "Stored paged draft");
  assert.deepEqual(stored.drafts[0].base_revisions, {
    "paged.org": "file-rev-paged-1",
  });

  const restarted = setup(server, { pathname: "/tasks", storage });
  await connect(restarted);
  assert.equal(restarted.doc.byId("drafts-section").hidden, false);
  assert.match(allText(restarted.doc.byId("drafts-list")), /Stored paged draft/);
  const recover = draftButton(restarted.doc, "recover");
  assert.ok(recover);
  await recover.click();
  await settle();
  const editor = inlineEditorFor(restarted.doc, "row");
  assert.ok(editor);
  assert.equal(restarted.doc.byId("edit-title").value, "Stored paged draft");
  assert.match(restarted.doc.byId("edit-status").textContent, /Recovered local draft/);
  assert.equal(countSent(restarted.client, "node.edit_title"), 0);

  server.state.pagedNode = { ...server.state.pagedNode, title: "After external" };
  server.state.writes = 1;
  const stale = setup(server, { pathname: "/tasks", storage });
  await connect(stale);
  const staleItem = allElements(
    stale.doc.byId("drafts-list"),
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
  const tab = harness.doc.byId("tabs").children.find((button) => button.textContent === "Outline");
  await tab.click();
  const view = harness.doc.byId("view");
  const rows = byClass(view, "exp-row");
  await byClass(rows[0], "node")[0].click();
  await settle();
  keydown(harness.doc, view, "KeyE", { key: "e" });
  const input = harness.doc.byId("edit-title");
  typeInto(harness.doc, input, "Captured draft");
  const originalSelected = harness.app.state.selectedKey;
  const otherRow = byClass(view, "exp-row")[1];
  await byClass(otherRow, "node")[0].click();
  await settle();
  assert.equal(harness.app.state.selectedKey, originalSelected);
  assert.equal(harness.app.state.selectedKey.includes("TODO.org"), true);
  assert.equal(input.value, "Captured draft");
  assert.ok(inlineEditorFor(harness.doc, "row"));
  assert.match(harness.doc.byId("announcer").textContent, /Finish or cancel title editing/);
  const otherCheckbox = byClass(otherRow, "exp-row-checkbox")[0];
  await otherCheckbox.click();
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
  const reopenInput = harness.doc.byId("edit-title");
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
  await byClass(row, "node")[0].click();
  await settle();
  keydown(doc, doc.byId("view"), "KeyE", { key: "e" });
  const input = doc.byId("edit-title");
  typeInto(doc, input, "Paged captured");
  const checkbox = byClass(rowForPaged(doc), "exp-row-checkbox")[0];
  await checkbox.click();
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
  const view = harness.doc.byId("view");
  keydown(harness.doc, view, "KeyE", { key: "e" });
  const input = harness.doc.byId("edit-title");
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
  assert.equal(harness.doc.byId("announcer").textContent.includes("Edit cancelled"), false);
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
  assert.equal(harness.doc.byId("announcer").textContent.includes("Edit cancelled"), false);
  refreshGate.release();
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "confirmed");
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "Beta");
  assert.ok(allText(view).includes("Beta"));
  assert.equal(harness.doc.byId("announcer").textContent, "Saved.");
});

test("failed preview preserves inline focus without disabling the field and retries explicitly", async () => {
  const server = createServer(makeSnapshot());
  const harness = setup(server);
  await connect(harness);
  await selectOutlineTask(harness);
  const view = harness.doc.byId("view");
  keydown(harness.doc, view, "KeyE", { key: "e" });
  const input = harness.doc.byId("edit-title");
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
  assert.match(harness.doc.byId("edit-status").textContent, /Save refused: invalid title preview/);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  server.state.previewError = null;
  keydown(harness.doc, input, "Enter", { key: "Enter", metaKey: true });
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "confirmed");
  assert.ok(allText(view).includes("Beta"));
  assert.equal(harness.doc.byId("announcer").textContent, "Saved.");
});

test("read-only refresh closes the live inline editor and direct commit refuses without RPC", async () => {
  const server = createServer(makeSnapshot());
  const harness = setup(server);
  await connect(harness);
  await selectOutlineTask(harness);
  const view = harness.doc.byId("view");
  keydown(harness.doc, view, "KeyE", { key: "e" });
  const input = harness.doc.byId("edit-title");
  typeInto(harness.doc, input, "Draft before read-only");
  server.state.snapshot = makeSnapshot({ editing: false });
  await harness.app.reloadVault();
  await settle();
  assert.equal(harness.app.state.inlineEditor, null);
  assert.equal(inlineEditorFor(harness.doc, "row"), null);
  assert.equal(harness.app.engine.getLayers().length, 0);
  assert.equal(input.disabled, true);
  assert.match(harness.doc.byId("announcer").textContent, /read-only/i);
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
  keydown(raced.doc, raced.doc.byId("view"), "KeyE", { key: "e" });
  const racedInput = raced.doc.byId("edit-title");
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
  assert.match(raced.doc.byId("announcer").textContent, /read-only/i);
});

test("Peek close, scrim, Open, toolbar toggle and peek.close command are blocked while editing a paged Peek title", async () => {
  const harness = await setupPagedEditing({ innerWidth: 900 });
  const doc = harness.doc;
  const peekButton = byClass(rowForPaged(doc), "exp-row-peek")[0];
  await peekButton.click();
  await settle();
  await settle();
  assert.equal(harness.app.state.peekOpen, true);
  const peek = allElements(
    doc.byId("peek-region"),
    (node) => node.classList && node.classList.contains("exp-peek")
  )[0];
  assert.ok(peek);
  keydown(doc, peek, "KeyE", { key: "e" });
  await settle();
  const input = doc.byId("edit-title");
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
      allElements(doc.byId("peek-region"), (node) => node === editor).length === 1,
      label
    );
    assert.equal(input.value, "Peek draft", label);
    assert.equal(doc.activeElement, input, label);
    assert.match(doc.byId("announcer").textContent, /Finish or cancel title editing/, label);
  };

  const close = allElements(
    doc.byId("peek-region"),
    (node) => node.classList && node.classList.contains("exp-peek-close")
  )[0];
  assert.ok(close);
  await close.click();
  await settle();
  assertPeekEditing("close button");

  const scrim = allElements(
    doc.byId("peek-region"),
    (node) => node.classList && node.classList.contains("exp-scrim")
  )[0];
  assert.ok(scrim);
  await scrim.click();
  await settle();
  assertPeekEditing("narrow scrim");

  const open = allElements(
    doc.byId("peek-region"),
    (node) => node.classList && node.classList.contains("exp-peek-open")
  )[0];
  assert.ok(open);
  await open.click();
  await settle();
  assert.equal(harness.app.state.route.path, "/tasks");
  assert.equal(harness.app.state.detail, null);
  assertPeekEditing("Open button");

  await doc.byId("peek-toggle").click();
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
  const detailView = detailRun.doc.byId("view");
  keydown(detailRun.doc, detailView, "KeyE", { key: "e" });
  await settle();
  const detailInput = detailRun.doc.byId("edit-title");
  typeInto(detailRun.doc, detailInput, "Detail popstate draft");
  assert.equal(detailRun.app.state.route.path, "/tasks/task-paged");
  detailRun.win.location.pathname = "/tasks";
  detailRun.win.location.search = "";
  detailRun.win.location.href = "http://127.0.0.1:4321/tasks";
  detailRun.win.emit("popstate", {});
  await settle();
  assert.equal(detailRun.app.state.route.path, "/tasks/task-paged");
  assert.equal(detailRun.win.location.pathname, "/tasks/task-paged");
  assert.ok(detailRun.app.state.detail);
  assert.ok(detailRun.app.state.inlineEditor);
  assert.equal(detailRun.app.state.inlineEditor.surface, "detail");
  assert.equal(detailRun.app.engine.topLayer().kind, "editor");
  assert.equal(detailInput.value, "Detail popstate draft");
  assert.ok(inlineEditorFor(detailRun.doc, "detail"));
  assert.match(detailRun.doc.byId("announcer").textContent, /Finish or cancel title editing/);
  assert.equal(countSent(detailRun.client, "node.edit_title"), 0);

  const peekRun = await setupPagedEditing();
  const peekButton = byClass(rowForPaged(peekRun.doc), "exp-row-peek")[0];
  await peekButton.click();
  await settle();
  await settle();
  const peek = allElements(
    peekRun.doc.byId("peek-region"),
    (node) => node.classList && node.classList.contains("exp-peek")
  )[0];
  keydown(peekRun.doc, peek, "KeyE", { key: "e" });
  await settle();
  const peekInput = peekRun.doc.byId("edit-title");
  typeInto(peekRun.doc, peekInput, "Peek popstate draft");
  assert.equal(peekRun.app.state.route.path, "/tasks");
  peekRun.win.location.pathname = "/board";
  peekRun.win.location.search = "";
  peekRun.win.location.href = "http://127.0.0.1:4321/board";
  peekRun.win.emit("popstate", {});
  await settle();
  assert.equal(peekRun.app.state.route.path, "/tasks");
  assert.equal(peekRun.win.location.pathname, "/tasks");
  assert.equal(peekRun.app.state.peekOpen, true);
  assert.ok(peekRun.app.state.inlineEditor);
  assert.equal(peekRun.app.state.inlineEditor.surface, "peek");
  assert.equal(peekRun.app.engine.topLayer().kind, "editor");
  assert.equal(peekInput.value, "Peek popstate draft");
  assert.ok(inlineEditorFor(peekRun.doc, "peek"));
  assert.match(peekRun.doc.byId("announcer").textContent, /Finish or cancel title editing/);
  assert.equal(countSent(peekRun.client, "node.edit_title"), 0);
});

test("confirmed paged title feedback clears on navigation, reload and stale transitions", async () => {
  const harness = await setupPagedEditing();
  const doc = harness.doc;
  const view = doc.byId("view");
  const confirmCard = async (label) => {
    const card = byClass(doc.byId("view"), "exp-board-card")[0] || byClass(doc.byId("view"), "node")[0];
    assert.ok(card, label);
    await card.click();
    await settle();
    keydown(doc, doc.byId("view"), "KeyE", { key: "e" });
    await settle();
    const input = doc.byId("edit-title");
    typeInto(doc, input, label);
    keydown(doc, input, "Enter", { key: "Enter" });
    await settle();
    await settle();
    await settle();
    assert.equal(doc.byId("title-feedback").hidden, false, label);
    assert.match(doc.byId("title-feedback").textContent, /File revision file-rev-paged-/);
  };

  await confirmCard("First clear");
  assert.equal(doc.byId("title-feedback").hidden, false);
  await harness.app.navigate("/board");
  await settle();
  assert.equal(harness.app.state.route.path, "/board");
  assert.equal(doc.byId("title-feedback").hidden, true);
  assert.equal(doc.byId("title-feedback").textContent, "");

  await confirmCard("Second clear");
  assert.equal(doc.byId("title-feedback").hidden, false);
  await harness.app.reloadVault();
  await settle();
  assert.equal(doc.byId("title-feedback").hidden, true);

  await confirmCard("Third clear");
  assert.equal(doc.byId("title-feedback").hidden, false);
  harness.server.state.writes += 1;
  await harness.app.checkConnection();
  await settle();
  assert.equal(harness.app.state.stale, true);
  assert.equal(doc.byId("title-feedback").hidden, true);
});

test("title save trims outer whitespace and rejects control characters before preview or apply", async () => {
  const harness = await setupPagedEditing();
  const doc = harness.doc;
  const view = doc.byId("view");
  await byClass(rowForPaged(doc), "node")[0].click();
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  const input = doc.byId("edit-title");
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
  await byClass(rowForPaged(controlDoc), "node")[0].click();
  await settle();
  keydown(controlDoc, controlDoc.byId("view"), "KeyE", { key: "e" });
  await settle();
  const controlInput = controlDoc.byId("edit-title");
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
  await byClass(rowForPaged(firstDoc), "node")[0].click();
  await settle();
  keydown(firstDoc, firstDoc.byId("view"), "KeyE", { key: "e" });
  await settle();
  typeInto(firstDoc, firstDoc.byId("edit-title"), "Off-view draft");
  first.clock.advance(300);
  assert.ok(storage.getItem("exponential.web.drafts.vault-paged"));

  const harness = await setupPagedEditing({ storage, pathname: "/settings" });
  const doc = harness.doc;
  assert.equal(harness.app.state.workspace, null);
  assert.equal(harness.app.state.localDrafts.size, 0);
  const item = () =>
    allElements(
      doc.byId("drafts-list"),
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
  await draftButton(doc, "open-task").click();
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

  await draftButton(doc, "recover").click();
  await settle();
  assert.equal(doc.byId("edit-title").value, "Off-view draft");
  assert.ok(inlineEditorFor(doc, "detail"));
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(harness.server.state.writes, 0);
});

test("paged connection poll preserves a draft typed within the debounce window before marking stale", async () => {
  const storage = memoryStorage();
  const harness = await setupPagedEditing({ storage });
  const doc = harness.doc;
  const view = doc.byId("view");
  await byClass(rowForPaged(doc), "node")[0].click();
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  const input = doc.byId("edit-title");
  typeInto(doc, input, "Debounce window draft");
  assert.equal(storage.getItem("exponential.web.drafts.vault-paged"), null);
  harness.server.state.writes = 1;
  await harness.app.checkConnection();
  await settle();
  assert.equal(harness.app.state.stale, true);
  assert.equal(harness.app.state.connected, true);
  assert.equal(doc.byId("stale").hidden, false);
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
    const view = doc.byId("view");
    await byClass(rowForPaged(doc), "node")[0].click();
    await settle();
    keydown(doc, view, "KeyE", { key: "e" });
    await settle();
    const input = doc.byId("edit-title");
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
    assert.equal(doc.byId("connection-gate").hidden, expected.gateHidden, `${name} gate visibility`);
    assert.match(doc.byId("status").textContent, expected.status, name);
    assert.equal(harness.app.state.history.undoCount(), 1, `${name} acknowledged history entry`);
    assert.equal(harness.app.state.localDrafts.has("task-paged"), false, `${name} session draft`);
  }
});

test("inline editor syncs once per input and palette cleanup removes the editor layer by kind", async () => {
  const single = await setupPagedEditing();
  await byClass(rowForPaged(single.doc), "node")[0].click();
  await settle();
  keydown(single.doc, single.doc.byId("view"), "KeyE", { key: "e" });
  await settle();
  const engine = single.app.engine;
  let draftUpdates = 0;
  const originalUpdate = engine.updateTopLayerData.bind(engine);
  engine.updateTopLayerData = (partial) => {
    if (partial && Object.prototype.hasOwnProperty.call(partial, "draft")) draftUpdates += 1;
    return originalUpdate(partial);
  };
  typeInto(single.doc, single.doc.byId("edit-title"), "Single sync");
  assert.equal(draftUpdates, 1, "one input event must sync the editor draft once");

  const paletteHarness = await setupPagedEditing();
  const doc = paletteHarness.doc;
  await byClass(rowForPaged(doc), "node")[0].click();
  await settle();
  keydown(doc, doc.byId("view"), "KeyE", { key: "e" });
  await settle();
  const input = doc.byId("edit-title");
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
    await byClass(rowForPaged(doc), "node")[0].click();
    await settle();
    keydown(doc, doc.byId("view"), "KeyE", { key: "e" });
    await settle();
    return { harness, doc, input: doc.byId("edit-title") };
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
  await byClass(rowForPaged(first.doc), "node")[0].click();
  await settle();
  keydown(first.doc, first.doc.byId("view"), "KeyE", { key: "e" });
  await settle();
  typeInto(first.doc, first.doc.byId("edit-title"), "Missing task draft");
  first.clock.advance(300);

  const harness = await setupPagedEditing({ storage, pathname: "/settings" });
  const doc = harness.doc;
  const item = () =>
    allElements(
      doc.byId("drafts-list"),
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
  await draftButton(doc, "open-task").click();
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
  assert.ok(allText(doc.byId("view")).includes("Not found"));
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(harness.server.state.writes, 0);
  await draftButton(doc, "compare").click();
  assert.equal(doc.byId("draft-compare").hidden, false);
  assert.match(allText(doc.byId("draft-compare")), /not be applied automatically/);
});
