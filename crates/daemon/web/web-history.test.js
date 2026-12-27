"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createApp } = require("./app.js");
const Commands = require("./commands.js");
const Keys = require("./keys.js");
const Palette = require("./palette.js");
const Help = require("./help.js");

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
    if (becameDisabled && this.ownerDocument && this.ownerDocument.activeElement === this) {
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
    this.listeners.set(
      type,
      (this.listeners.get(type) || []).filter((entry) => entry !== listener)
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
      ["history-feedback", "p", { hidden: true }],
      ["history-undo", "button", { disabled: true }],
      ["history-redo", "button", { disabled: true }],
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

function revision(counter, bytes = 128) {
  return `${String(counter).padStart(64, "0")} (${bytes} bytes)`;
}

function makeFallbackSnapshot(options = {}) {
  const title = options.title || "Alpha";
  const revisionToken = options.revision || revision(1);
  return {
    vault: "TestVault",
    snapshot_revision: "snap-1",
    today: "2026-12-27",
    editing: options.editing !== false,
    files: [{ path: "TODO.org", revision: revisionToken }],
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
    ],
  };
}

function pagedNode(title, revisionToken) {
  return {
    path: "paged.org",
    line: 2,
    byte_start: 10,
    byte_end: 20,
    level: 1,
    id: "task-paged",
    parent_id: null,
    parent_is_external: false,
    title,
    kind: "task",
    keyword: "TODO",
    is_terminal: false,
    priority: "A",
    exp_key: "P-1",
    rank: null,
    energy: null,
    scheduled: null,
    deadline: null,
    closed: null,
    tags: [],
    archived: false,
    epic: "Work",
    revision: revisionToken,
  };
}

function createServer(options = {}) {
  const paged = Boolean(options.paged);
  const editing = options.editing !== false;
  const undoCapability = options.undoCapability !== false;
  const state = {
    paged,
    editing,
    undoCapability,
    title: options.title || (paged ? "Paged task" : "Alpha"),
    revisionCounter: 1,
    snapshotCounter: 1,
    revision: revision(1),
    fileRevisions: {},
    calls: [],
    ledger: new Map(),
    undo: [],
    redo: [],
    writes: 0,
    nextToken: 1,
    limits: options.limits || {},
  };

  function currentRevision() {
    return state.revision;
  }

  function fileRevision(path) {
    if (Object.prototype.hasOwnProperty.call(state.fileRevisions, path)) {
      return state.fileRevisions[path];
    }
    if (path === (paged ? "paged.org" : "TODO.org")) return currentRevision();
    return undefined;
  }

  function setFileRevision(path, nextRevision) {
    if (path === (paged ? "paged.org" : "TODO.org")) state.revision = nextRevision;
    else state.fileRevisions[path] = nextRevision;
  }

  function currentSnapshot() {
    const snapshot = makeFallbackSnapshot({
      title: state.title,
      revision: currentRevision(),
      editing,
    });
    snapshot.snapshot_revision = `snap-${state.snapshotCounter}`;
    return snapshot;
  }

  function currentNode() {
    return pagedNode(state.title, currentRevision());
  }

  function applyEdit(title) {
    const beforeRevision = currentRevision();
    state.revisionCounter += 1;
    const afterRevision = revision(state.revisionCounter, 128 + title.length);
    const beforeTitle = state.title;
    state.title = title;
    state.revision = afterRevision;
    state.snapshotCounter += 1;
    state.writes += 1;
    const entry = {
      files: [
        {
          path: paged ? "paged.org" : "TODO.org",
          before_revision: beforeRevision,
          after_revision: afterRevision,
          before_title: beforeTitle,
          after_title: title,
        },
      ],
    };
    state.undo.push(entry);
    state.redo.length = 0;
    return { beforeRevision, afterRevision, beforeTitle, title, entry };
  }

  function historyStep(undo) {
    const stack = undo ? state.undo : state.redo;
    if (stack.length === 0) {
      return { error: rpcError(-32602, undo ? "nothing to undo" : "nothing to redo") };
    }
    const entry = stack[stack.length - 1];
    const changedPaths = [];
    for (const file of entry.files) {
      const expected = undo ? file.after_revision : file.before_revision;
      if (fileRevision(file.path) !== expected) changedPaths.push(file.path);
    }
    if (changedPaths.length > 0) {
      return {
        error: rpcError(
          -32003,
          `cannot ${undo ? "undo" : "redo"}; files changed externally: ${changedPaths.join(", ")}`
        ),
      };
    }
    for (const file of entry.files) {
      const next = undo ? file.before_revision : file.after_revision;
      setFileRevision(file.path, next);
      if (file.path === (paged ? "paged.org" : "TODO.org")) {
        state.title = undo ? file.before_title : file.after_title;
      }
    }
    state.snapshotCounter += 1;
    state.writes += 1;
    stack.pop();
    (undo ? state.redo : state.undo).push(entry);
    return {
      result: {
        changed: true,
        files: entry.files.map((file) => ({
          path: file.path,
          before_revision: undo ? file.after_revision : file.before_revision,
          after_revision: undo ? file.before_revision : file.after_revision,
          changed: true,
        })),
        actor: "shared-rpc-credential",
        actor_label: "browser-preview",
      },
    };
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
      case "system.capabilities": {
        const methods = paged
          ? [
              "system.capabilities",
              "view.query",
              "node.detail",
              "search.query",
              "diagnostics.list",
            ]
          : ["vault.snapshot"];
        if (editing) {
          methods.push("mutations.retry_scope", "node.edit_title", "command.preview");
        }
        if (undoCapability) methods.push("history.undo", "history.redo");
        return rpcResponse({
          protocol_version: 1,
          vault: "TestVault",
          vault_id: paged ? "vault-paged" : "vault-1",
          editing,
          previews: editing,
          undo: undoCapability,
          methods,
          limits: {
            view_page_default: 50,
            history_entries: 200,
            history_bytes: 20971520,
            ...state.limits,
          },
        });
      }
      case "mutations.retry_scope":
        if (!editing) return rpcError(-32601, "method not found");
        return rpcResponse({ retry_scope: "scope-1" });
      case "diagnostics.list":
        return rpcResponse({
          vault: "TestVault",
          coordination_checked: true,
          count: 0,
          diagnostics: [],
        });
      case "view.query": {
        const node = currentNode();
        const isBoard = request.params && request.params.view === "board";
        return rpcResponse({
          view: request.params && request.params.view,
          label: isBoard ? "Board" : "List",
          layout: isBoard ? "board" : "list",
          query: "kind:task archived:false",
          today: "2026-12-27",
          known_revision: `rev-paged-${state.revisionCounter}`,
          snapshot_revision: `rev-paged-${state.revisionCounter}`,
          files: [{ path: "paged.org", revision: currentRevision() }],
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
        const node = currentNode();
        return rpcResponse({
          vault: "TestVault",
          node,
          file: { path: "paged.org", revision: currentRevision() },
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
        const snapshot = currentSnapshot();
        if (request.params && request.params.known_revision === snapshot.snapshot_revision) {
          return rpcResponse({
            unchanged: true,
            snapshot_revision: snapshot.snapshot_revision,
            today: snapshot.today,
          });
        }
        return rpcResponse(snapshot);
      }
      case "command.preview": {
        if (!editing) return rpcError(-32601, "method not found");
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
        const path = paged ? "paged.org" : "TODO.org";
        const id = paged ? "task-paged" : "task-1";
        if (body.id !== id || body.expected_revision !== currentRevision()) {
          return rpcError(-32003, "source revision changed; inspect the source again");
        }
        const changed = body.title !== state.title;
        return rpcResponse({
          command: "node.edit_title",
          changed,
          files: [
            {
              path,
              current_revision: currentRevision(),
              after_revision: changed ? revision(state.revisionCounter + 1) : currentRevision(),
              changed,
              hunks: changed
                ? [
                    {
                      before_start: 10,
                      before_end: 10 + state.title.length,
                      after_start: 10,
                      after_end: 10 + body.title.length,
                      before: state.title,
                      after: body.title,
                    },
                  ]
                : [],
            },
          ],
        });
      }
      case "node.edit_title": {
        if (!editing) return rpcError(-32601, "method not found");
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
        const id = paged ? "task-paged" : "task-1";
        const path = paged ? "paged.org" : "TODO.org";
        if (params.id !== id || params.expected_revision !== currentRevision()) {
          const error = rpcError(-32003, "source revision changed; inspect the source again");
          state.ledger.set(params.retry_key, { fingerprint, error });
          return error;
        }
        const changed = params.title !== state.title;
        let result;
        if (changed) {
          const applied = applyEdit(params.title);
          result = {
            changed: true,
            id: params.id,
            path,
            revision: applied.afterRevision,
            files: [
              {
                path,
                before_revision: applied.beforeRevision,
                after_revision: applied.afterRevision,
                changed: true,
              },
            ],
            undo_token: `undo-${state.nextToken}`,
          };
          state.nextToken += 1;
        } else {
          result = {
            changed: false,
            id: params.id,
            path,
            revision: currentRevision(),
            files: [
              {
                path,
                before_revision: currentRevision(),
                after_revision: currentRevision(),
                changed: false,
              },
            ],
          };
        }
        state.ledger.set(params.retry_key, { fingerprint, result });
        return rpcResponse(result);
      }
      case "history.undo":
      case "history.redo": {
        if (!undoCapability) return rpcError(-32601, "method not found");
        const params = request.params || {};
        const allowed = new Set(["retry_scope", "retry_key", "actor_label"]);
        for (const key of Object.keys(params)) {
          if (!allowed.has(key)) {
            return rpcError(-32602, "history step accepts only retry parameters");
          }
        }
        if (params.retry_scope !== "scope-1") {
          return rpcError(-32004, "retry scope does not match");
        }
        if (typeof params.retry_key !== "string" || !params.retry_key) {
          return rpcError(-32602, "retry_key is required");
        }
        const step = historyStep(request.method === "history.undo");
        if (step.error) return step.error;
        return rpcResponse(step.result);
      }
      default:
        return rpcError(-32601, "method not found");
    }
  }

  return { state, handle };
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

async function settle() {
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
}

function setup(server, options = {}) {
  const doc = new FakeDocument();
  const clock = createClock();
  let retryCounter = 0;
  const listeners = new Map();
  const location = {
    origin: "http://127.0.0.1:4321",
    pathname: options.pathname || "/",
    search: "",
    href: `http://127.0.0.1:4321${options.pathname || "/"}`,
  };
  const updateLocation = (url) => {
    const text = String(url);
    const index = text.indexOf("?");
    location.pathname = index < 0 ? text : text.slice(0, index);
    location.search = index < 0 ? "" : text.slice(index);
    location.href = `${location.origin}${text}`;
  };
  const win = {
    navigator: { platform: options.platform || "MacIntel" },
    crypto: {
      randomUUID: () => {
        retryCounter += 1;
        return `retry-${retryCounter}`;
      },
    },
    location,
    history: {
      pushState(state, title, url) {
        updateLocation(url);
      },
      replaceState(state, title, url) {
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
  const gates = options.gates || [];
  const sent = [];
  const app = createApp({
    document: doc,
    window: win,
    fetch: async (url, init) => {
      const request = JSON.parse(init.body);
      sent.push({ method: request.method, params: request.params ? clone(request.params) : null });
      const gate = gates.find((entry) => entry.method === request.method && !entry.used);
      if (gate) gate.used = true;
      if (gate && gate.mode === "before") {
        gate.enter();
        await gate.released;
      }
      if (gate && gate.mode === "fail-before") {
        gate.enter();
        throw new TypeError("connection reset");
      }
      if (gate && gate.mode === "lose-after") {
        await server.handle(request);
        gate.enter();
        throw new TypeError("connection reset");
      }
      return server.handle(request);
    },
    schedule: () => ({ callback: () => {} }),
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: () => new Date(2026, 11, 27, 12, 0, 0),
  });
  return { doc, app, clock, win, sent };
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

async function connect(harness) {
  harness.doc.byId("token").value = "secret-token";
  await harness.doc.byId("connect").click();
  await settle();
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

function countSent(server, method) {
  return server.state.calls.filter((entry) => entry.method === method).length;
}

function typeInto(doc, input, value) {
  input.value = value;
  input.emit("input", { target: input });
}

async function selectOutlineTask(harness) {
  const tab = harness.doc
    .byId("tabs")
    .children.find((button) => button.textContent === "Outline");
  assert.ok(tab, "missing Outline tab");
  await tab.click();
  await settle();
  const node = byClass(harness.doc.byId("view"), "node")[0];
  assert.ok(node, "missing task row");
  await node.click();
  await settle();
}

async function editFallbackTitle(harness, title) {
  const doc = harness.doc;
  doc.byId("edit-title").value = title;
  await doc.byId("save-title").click();
  await settle();
  await settle();
}

function rowForPaged(doc) {
  return byClass(doc.byId("view"), "exp-list-row")[0] || doc.byId("view");
}

async function editPagedTitle(harness, title) {
  const doc = harness.doc;
  const view = doc.byId("view");
  const row = rowForPaged(doc);
  const open = byClass(row, "node")[0];
  assert.ok(open, "missing paged row node");
  await open.click();
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "editor");
  const input = doc.byId("edit-title");
  typeInto(doc, input, title);
  keydown(doc, input, "Enter", { key: "Enter" });
  await settle();
  await settle();
  await settle();
}

test("fallback multi-step undo/redo restores titles and revisions, clears redo on mutation and updates controls", async () => {
  const server = createServer();
  const harness = setup(server);
  const { doc, app } = harness;
  await connect(harness);
  await selectOutlineTask(harness);

  assert.equal(doc.byId("history-undo").disabled, true);
  assert.equal(doc.byId("history-undo").getAttribute("title"), "Nothing to undo.");
  assert.equal(doc.byId("history-redo").disabled, true);
  assert.equal(doc.byId("history-redo").getAttribute("title"), "Nothing to redo.");

  await editFallbackTitle(harness, "Beta");
  assert.equal(server.state.title, "Beta");
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(doc.byId("history-undo").disabled, false);
  assert.match(doc.byId("history-undo").getAttribute("title"), /Undo \(⌘Z\)/);
  assert.equal(doc.byId("history-redo").disabled, true);

  await editFallbackTitle(harness, "Gamma");
  assert.equal(server.state.title, "Gamma");
  assert.equal(app.state.history.undoCount(), 2);

  const snapshotsBeforeUndo = countSent(server, "vault.snapshot");
  const undoEvent = keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  assert.equal(undoEvent.defaultPrevented, true);
  await settle();
  await settle();
  assert.equal(server.state.title, "Beta");
  assert.equal(countSent(server, "history.undo"), 1);
  const undoCall = server.state.calls.find((call) => call.method === "history.undo");
  assert.deepEqual(Object.keys(undoCall.params).sort(), ["actor_label", "retry_key", "retry_scope"]);
  assert.equal(undoCall.params.retry_scope, "scope-1");
  assert.equal(undoCall.params.actor_label, "browser-preview");
  assert.match(undoCall.params.retry_key, /^retry-\d+$/);
  assert.ok(countSent(server, "vault.snapshot") > snapshotsBeforeUndo);
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(app.state.history.redoCount(), 1);
  assert.equal(doc.byId("history-feedback").hidden, false);
  assert.equal(doc.byId("history-feedback").textContent, "Undid Edit title.");
  assert.equal(doc.byId("history-feedback").getAttribute("data-kind"), "success");
  assert.equal(doc.byId("announcer").textContent, "Undid Edit title.");
  assert.equal(doc.byId("history-undo").disabled, false);
  assert.equal(doc.byId("history-redo").disabled, false);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await settle();
  await settle();
  assert.equal(server.state.title, "Alpha");
  assert.equal(app.state.history.undoCount(), 0);
  assert.equal(app.state.history.redoCount(), 2);
  assert.equal(doc.byId("history-undo").disabled, true);
  assert.equal(doc.byId("history-undo").getAttribute("title"), "Nothing to undo.");

  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true, shiftKey: true });
  await settle();
  await settle();
  assert.equal(server.state.title, "Beta");
  assert.equal(countSent(server, "history.redo"), 1);
  assert.equal(doc.byId("history-feedback").textContent, "Redid Edit title.");
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(app.state.history.redoCount(), 1);

  await editFallbackTitle(harness, "Delta");
  assert.equal(server.state.title, "Delta");
  assert.equal(app.state.history.undoCount(), 2);
  assert.equal(app.state.history.redoCount(), 0);
  assert.equal(doc.byId("history-redo").disabled, true);
  const redoBefore = countSent(server, "history.redo");
  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true, shiftKey: true });
  await settle();
  assert.equal(countSent(server, "history.redo"), redoBefore);
  assert.equal(doc.byId("announcer").textContent, "Nothing to redo.");
  assert.equal(server.state.title, "Delta");
});

test("undo refusal names changed paths, marks stale, keeps history and writes nothing; redo also refuses", async () => {
  const server = createServer();
  const harness = setup(server);
  const { doc, app } = harness;
  await connect(harness);
  await selectOutlineTask(harness);
  await editFallbackTitle(harness, "Beta");
  assert.equal(app.state.history.undoCount(), 1);

  server.state.title = "External";
  server.state.revisionCounter += 1;
  server.state.revision = revision(server.state.revisionCounter, 140);
  server.state.snapshotCounter += 1;
  const writesBefore = server.state.writes;
  const snapshotsBefore = countSent(server, "vault.snapshot");

  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await settle();
  await settle();
  assert.equal(server.state.writes, writesBefore);
  assert.equal(countSent(server, "vault.snapshot"), snapshotsBefore);
  assert.equal(app.state.stale, true);
  assert.match(doc.byId("stale").textContent, /Undo refused; files changed externally: TODO\.org/);
  assert.match(doc.byId("history-feedback").textContent, /Undo refused; files changed externally: TODO\.org/);
  assert.equal(doc.byId("history-feedback").getAttribute("data-kind"), "danger");
  assert.match(doc.byId("live-assertive").textContent, /Undo refused; files changed externally: TODO\.org/);
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(server.state.undo.length, 1);

  const undoBefore = countSent(server, "history.undo");
  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await settle();
  assert.equal(countSent(server, "history.undo"), undoBefore);
  assert.match(doc.byId("announcer").textContent, /stale/);

  await doc.byId("reload").click();
  await settle();
  await settle();
  assert.equal(app.state.stale, false);
  assert.equal(server.state.title, "External");
  assert.equal(app.state.history.undoCount(), 1);

  const redoServer = createServer();
  const redoHarness = setup(redoServer);
  await connect(redoHarness);
  await selectOutlineTask(redoHarness);
  await editFallbackTitle(redoHarness, "Beta");
  keydown(redoHarness.doc, redoHarness.doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await settle();
  await settle();
  assert.equal(redoServer.state.title, "Alpha");
  assert.equal(redoHarness.app.state.history.redoCount(), 1);
  redoServer.state.title = "External again";
  redoServer.state.revisionCounter += 1;
  redoServer.state.revision = revision(redoServer.state.revisionCounter, 150);
  const redoWritesBefore = redoServer.state.writes;
  keydown(redoHarness.doc, redoHarness.doc.byId("view"), "KeyZ", {
    key: "z",
    metaKey: true,
    shiftKey: true,
  });
  await settle();
  await settle();
  assert.equal(redoServer.state.writes, redoWritesBefore);
  assert.match(redoHarness.doc.byId("stale").textContent, /Redo refused; files changed externally: TODO\.org/);
  assert.match(redoHarness.doc.byId("history-feedback").textContent, /Redo refused; files changed externally: TODO\.org/);
  assert.equal(redoHarness.app.state.history.redoCount(), 1);
  assert.equal(redoServer.state.redo.length, 1);
});

test("multi-file undo refusal names every changed path and changes zero bytes", async () => {
  const server = createServer();
  const harness = setup(server);
  const { app, doc } = harness;
  await connect(harness);
  const revA0 = revision(11, 10);
  const revA1 = revision(12, 12);
  const revB0 = revision(13, 20);
  const revB1 = revision(14, 22);
  server.state.undo.push({
    files: [
      { path: "a.org", before_revision: revA0, after_revision: revA1 },
      { path: "b.org", before_revision: revB0, after_revision: revB1 },
    ],
  });
  server.state.fileRevisions["a.org"] = revision(21, 30);
  server.state.fileRevisions["b.org"] = revision(22, 31);
  const recorded = app.state.history.record({
    command: "batch.apply",
    label: "Edit titles in 2 files",
    files: [
      { path: "a.org", before_revision: revA0, after_revision: revA1 },
      { path: "b.org", before_revision: revB0, after_revision: revB1 },
    ],
  });
  assert.equal(recorded.recorded, true);
  const writesBefore = server.state.writes;
  const snapshotsBefore = countSent(server, "vault.snapshot");
  const outcome = await app.executeCommand("edit.undo", { kind: "app", ids: [], count: 1 }, { source: "pointer" });
  await settle();
  assert.equal(outcome.kind, "stale");
  assert.equal(server.state.writes, writesBefore);
  assert.equal(countSent(server, "vault.snapshot"), snapshotsBefore);
  assert.match(doc.byId("stale").textContent, /files changed externally: a\.org, b\.org/);
  assert.match(doc.byId("history-feedback").textContent, /a\.org, b\.org/);
  assert.equal(doc.byId("history-feedback").getAttribute("data-kind"), "danger");
  assert.equal(server.state.undo.length, 1);
  assert.equal(app.state.history.undoCount(), 1);
});

test("two tabs sharing service history detect another tab's undo without popping the local entry", async () => {
  const server = createServer();
  const harness = setup(server);
  const { doc, app } = harness;
  await connect(harness);
  await selectOutlineTask(harness);
  await editFallbackTitle(harness, "Beta");
  assert.equal(app.state.history.undoCount(), 1);

  const beforeOther = server.state.revision;
  server.state.revisionCounter += 1;
  const afterOther = revision(server.state.revisionCounter, 130);
  server.state.undo.push({
    files: [
      {
        path: "TODO.org",
        before_revision: beforeOther,
        after_revision: afterOther,
        before_title: "Beta",
        after_title: "Gamma",
      },
    ],
  });
  server.state.title = "Gamma";
  server.state.revision = afterOther;
  server.state.snapshotCounter += 1;

  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await settle();
  await settle();
  assert.equal(server.state.title, "Beta");
  assert.equal(doc.byId("history-feedback").textContent, "Undid a change made in another tab.");
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(app.state.history.redoCount(), 0);
  assert.equal(server.state.undo.length, 1);

  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await settle();
  await settle();
  assert.equal(server.state.title, "Alpha");
  assert.equal(doc.byId("history-feedback").textContent, "Undid Edit title.");
  assert.equal(app.state.history.undoCount(), 0);
  assert.equal(app.state.history.redoCount(), 1);
});

test("paged undo/redo refreshes view.query and restores selection; read-only and missing history capabilities refuse", async () => {
  const server = createServer({ paged: true });
  const harness = setup(server, { pathname: "/tasks" });
  const { doc, app } = harness;
  await connect(harness);
  assert.equal(app.state.mode, "paged");
  await editPagedTitle(harness, "Paged renamed");
  assert.equal(server.state.title, "Paged renamed");
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(doc.byId("history-undo").disabled, false);

  const queriesBefore = countSent(server, "view.query");
  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.title, "Paged task");
  assert.equal(countSent(server, "history.undo"), 1);
  assert.ok(countSent(server, "view.query") > queriesBefore);
  assert.ok(allText(doc.byId("view")).includes("Paged task"));
  assert.equal(doc.byId("history-feedback").textContent, "Undid Edit title.");
  assert.equal(app.state.history.redoCount(), 1);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  assert.equal(app.state.selectedKey, "paged.org\u000010");

  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true, shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.title, "Paged renamed");
  assert.ok(allText(doc.byId("view")).includes("Paged renamed"));
  assert.equal(doc.byId("history-feedback").textContent, "Redid Edit title.");

  const readOnlyServer = createServer({ paged: true, editing: false, undoCapability: false });
  const readOnly = setup(readOnlyServer, { pathname: "/tasks" });
  await connect(readOnly);
  assert.equal(readOnly.doc.byId("history-undo").disabled, true);
  assert.equal(readOnly.doc.byId("history-undo").getAttribute("title"), "Vault is read-only.");
  keydown(readOnly.doc, readOnly.doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await settle();
  assert.match(readOnly.doc.byId("announcer").textContent, /Vault is read-only/);
  assert.equal(countSent(readOnlyServer, "history.undo"), 0);

  const noHistoryServer = createServer({ paged: true, undoCapability: false });
  const noHistory = setup(noHistoryServer, { pathname: "/tasks" });
  await connect(noHistory);
  assert.equal(noHistory.doc.byId("history-undo").disabled, true);
  assert.equal(
    noHistory.doc.byId("history-undo").getAttribute("title"),
    "Undo is not available from this service yet."
  );
  keydown(noHistory.doc, noHistory.doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await settle();
  assert.match(noHistory.doc.byId("announcer").textContent, /not available from this service/);
  assert.equal(countSent(noHistoryServer, "history.undo"), 0);
});

test("Windows/Linux uses Ctrl+Y for redo, never intercepts Ctrl+R, and editable or IME keys stay native", async () => {
  const server = createServer();
  const harness = setup(server, { platform: "Linux x86_64" });
  const { doc, app } = harness;
  await connect(harness);
  await selectOutlineTask(harness);
  await editFallbackTitle(harness, "Beta");

  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", ctrlKey: true });
  await settle();
  await settle();
  assert.equal(server.state.title, "Alpha");
  assert.equal(countSent(server, "history.undo"), 1);

  const redo = keydown(doc, doc.byId("view"), "KeyY", { key: "y", ctrlKey: true });
  assert.equal(redo.defaultPrevented, true);
  await settle();
  await settle();
  assert.equal(server.state.title, "Beta");
  assert.equal(countSent(server, "history.redo"), 1);

  const callsBefore = server.state.calls.length;
  const logBefore = app.state.commandLog.length;
  const reloadKey = keydown(doc, doc.byId("view"), "KeyR", { key: "r", ctrlKey: true });
  assert.equal(reloadKey.defaultPrevented, false);
  assert.equal(server.state.calls.length, callsBefore);
  assert.equal(app.state.commandLog.length, logBefore);

  const composing = keydown(doc, doc.byId("view"), "KeyZ", {
    key: "z",
    metaKey: true,
    isComposing: true,
  });
  assert.equal(composing.defaultPrevented, false);
  assert.equal(countSent(server, "history.undo"), 1);

  keydown(doc, doc.byId("view"), "KeyE", { key: "e" });
  await settle();
  assert.equal(app.engine.topLayer().kind, "editor");
  const editableUndo = keydown(doc, doc.byId("edit-title"), "KeyZ", { key: "z", metaKey: true });
  assert.equal(editableUndo.defaultPrevented, false);
  assert.equal(countSent(server, "history.undo"), 1);
  keydown(doc, doc.byId("edit-title"), "Escape", { key: "Escape" });
  await settle();
});

test("history eviction warns when a delete can no longer be undone", async () => {
  const server = createServer({ limits: { history_entries: 1 } });
  const harness = setup(server);
  const { doc, app } = harness;
  await connect(harness);
  await selectOutlineTask(harness);
  assert.equal(app.state.history.limits().maxEntries, 1);
  app.state.history.record({
    command: "node.delete",
    label: "Delete task",
    delete: true,
    files: [
      {
        path: "TODO.org",
        before_revision: revision(1, 128),
        after_revision: revision(2, 100),
      },
    ],
  });
  await editFallbackTitle(harness, "Beta");
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(doc.byId("history-feedback").hidden, false);
  assert.equal(doc.byId("history-feedback").textContent, "A deleted item can no longer be undone because history was evicted.");
  assert.equal(doc.byId("history-feedback").getAttribute("data-kind"), "warning");
  assert.match(doc.byId("live-assertive").textContent, /deleted item can no longer be undone/);

  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await settle();
  await settle();
  assert.equal(server.state.title, "Alpha");
  assert.equal(app.state.history.undoCount(), 0);
  assert.equal(doc.byId("history-undo").disabled, true);
  assert.match(doc.byId("history-undo").getAttribute("title"), /deleted item can no longer be undone/);
  const callsBefore = server.state.calls.length;
  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await settle();
  assert.equal(server.state.calls.length, callsBefore);
  assert.match(doc.byId("announcer").textContent, /deleted item can no longer be undone/);
});

test("delayed undo transport suppresses duplicates and uncertain history stays blocked until explicit reload", async () => {
  const gates = [];
  const server = createServer();
  const harness = setup(server, { gates });
  const { doc, app } = harness;
  await connect(harness);
  await selectOutlineTask(harness);
  await editFallbackTitle(harness, "Beta");

  const gate = createGate("history.undo", "before");
  gates.push(gate);
  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await gate.entered;
  assert.equal(harness.sent.filter((call) => call.method === "history.undo").length, 1);
  assert.equal(server.state.title, "Beta");
  assert.equal(doc.byId("history-undo").disabled, true);
  assert.equal(doc.byId("history-undo").getAttribute("title"), "Undo is already in progress.");
  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await settle();
  assert.equal(harness.sent.filter((call) => call.method === "history.undo").length, 1);
  gate.release();
  await settle();
  await settle();
  assert.equal(server.state.title, "Alpha");
  assert.equal(app.state.history.undoCount(), 0);
  assert.equal(app.state.history.redoCount(), 1);

  await editFallbackTitle(harness, "Gamma");
  assert.equal(app.state.history.undoCount(), 1);
  const failure = createGate("history.undo", "fail-before");
  gates.push(failure);
  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await failure.entered;
  await settle();
  await settle();
  assert.equal(server.state.title, "Gamma");
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(app.state.stale, true);
  assert.equal(doc.byId("history-feedback").textContent, "We couldn’t confirm the undo. Check the file before trying again.");
  assert.equal(doc.byId("history-feedback").getAttribute("data-kind"), "danger");
  assert.match(doc.byId("live-assertive").textContent, /We couldn’t confirm the undo/);
  const callsBefore = server.state.calls.length;
  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await settle();
  assert.equal(server.state.calls.length, callsBefore);
  assert.match(doc.byId("announcer").textContent, /Reload|stale/);

  await doc.byId("reload").click();
  await settle();
  await settle();
  assert.equal(app.state.stale, false);
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(doc.byId("history-undo").disabled, false);
  keydown(doc, doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await settle();
  await settle();
  assert.equal(server.state.title, "Alpha");
  assert.equal(harness.sent.filter((call) => call.method === "history.undo").length, 3);
  assert.equal(app.state.history.redoCount(), 1);
  assert.equal(doc.byId("history-feedback").textContent, "Undid Edit title.");
});

test("command registry, palette, keymap and Help expose Undo/Redo parity and capability reasons", () => {
  const registry = Commands.createRegistry();
  const undo = registry.get("edit.undo");
  const redo = registry.get("edit.redo");
  assert.equal(undo.capability, "undo");
  assert.equal(redo.capability, "redo");
  assert.equal(
    undo.bindings.some((binding) => binding.chord === "Mod+Z" && binding.scope === "global"),
    true
  );
  assert.equal(
    redo.bindings.some((binding) => binding.chord === "Mod+Shift+Z" && binding.scope === "global"),
    true
  );
  assert.equal(
    redo.bindings.some(
      (binding) =>
        binding.chord === "Mod+Y" &&
        Array.isArray(binding.platforms) &&
        binding.platforms.includes("non-mac")
    ),
    true
  );
  const macMap = Keys.createKeymap({ registry, platform: "mac" });
  const pcMap = Keys.createKeymap({ registry, platform: "non-mac" });
  for (const map of [macMap, pcMap]) {
    for (const binding of map.effective()) {
      assert.notEqual(binding.chord, "Mod+R");
      assert.notEqual(binding.chord, "Ctrl+R");
    }
  }
  const context = {
    connected: true,
    stale: false,
    readOnly: false,
    capabilities: { undo: true, redo: true },
    undoAvailable: true,
    redoAvailable: true,
    layout: "list",
    surface: "list",
    hasView: true,
  };
  const palette = Palette.buildPaletteResults({
    registry,
    keymap: macMap,
    context,
    input: "redo",
    platform: "mac",
  });
  const redoRow = palette.visibleItems.find((item) => item.commandId === "edit.redo");
  assert.ok(redoRow);
  assert.equal(redoRow.enabled, true);
  assert.equal(redoRow.keys, "⌘⇧Z");
  const help = Help.buildHelpModel({
    registry,
    keymap: pcMap,
    context,
    platform: "non-mac",
  });
  const redoHelp = help.entries.find((entry) => entry.commandId === "edit.redo");
  assert.equal(redoHelp.keysLabel, "Ctrl+Shift+Z / Ctrl+Y");
  assert.ok(help.contextNotes.some((note) => /Ctrl\+R stays browser reload/.test(note.note)));
  assert.equal(
    Commands.commandStatus(redo, { ...context, capabilities: { undo: true } }).reason,
    "Redo is not available from this service yet."
  );
  assert.equal(
    Commands.commandStatus(undo, { ...context, undoAvailable: false, undoEvictedDelete: true }).reason,
    "Nothing to undo; a deleted item can no longer be undone because history was evicted."
  );
  assert.equal(
    Commands.commandStatus(undo, { ...context, readOnly: true }).reason,
    "Vault is read-only."
  );
});
