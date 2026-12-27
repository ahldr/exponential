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
      ["palette-layer", "div", { hidden: true }],
      ["palette-input", "input", {}],
      ["palette-listbox", "div", {}],
      ["palette-footer", "div", {}],
      ["palette-close", "button", {}],
      ["palette-status", "p", {}],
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


// Field tests start here.

function fieldFixture(overrides = {}) {
  const base = {
    id: "task-paged",
    title: "Paged task",
    priority: "B",
    localTags: ["ops"],
    inheritedTags: [
      { tag: "home", source: "file tags (#+FILETAGS)" },
      { tag: "parent", source: 'parent task "Parent task"' },
    ],
    scheduled: "<2026-12-20 Sun 09:30>",
    deadline: "<2026-12-24 Thu>",
    effort: "0:45",
    localEnergy: "high",
    effectiveEnergy: "high",
    bodyText: "Line one\n- [ ] first\n- [X] second\n",
    bodyEditable: true,
    bodyReason: null,
    checklists: [
      { offset: 120, state: "unchecked", text: "- [ ] first" },
      { offset: 134, state: "checked", text: "- [X] second" },
    ],
  };
  const result = { ...base, ...overrides };
  result.inheritedTags = (overrides.inheritedTags || base.inheritedTags).map((entry) => ({ ...entry }));
  result.localTags = (overrides.localTags || base.localTags).slice();
  result.checklists = (overrides.checklists || base.checklists).map((entry) => ({ ...entry }));
  return result;
}

function createFieldServer(options = {}) {
  const state = {
    field: fieldFixture(options.field || {}),
    version: 1,
    writes: 0,
    calls: [],
    ledger: new Map(),
    editing: options.editing !== false,
    loseApplyOnce: Boolean(options.loseApplyOnce),
    loseApplyUsed: false,
    methods: options.methods || [
      "system.capabilities",
      "view.query",
      "node.detail",
      "search.query",
      "diagnostics.list",
      "mutations.retry_scope",
      "node.edit_title",
      "node.set_priority",
      "node.set_tags",
      "node.set_scheduled",
      "node.set_deadline",
      "node.set_effort",
      "node.set_energy",
      "node.edit_body",
      "node.toggle_checklist",
      "command.preview",
    ],
    fileLevel: Boolean(options.fileLevel),
  };
  function revision() {
    return `file-rev-paged-${state.version}`;
  }
  function effectiveTags() {
    return state.field.inheritedTags.map((entry) => entry.tag).concat(state.field.localTags);
  }
  function nodeSummary() {
    const field = state.field;
    return {
      path: "paged.org",
      line: 2,
      byte_start: 10,
      byte_end: 30,
      level: state.fileLevel ? 0 : 1,
      id: field.id,
      parent_id: null,
      parent_is_external: false,
      title: field.title,
      kind: state.fileLevel ? "project" : "task",
      keyword: state.fileLevel ? null : "TODO",
      is_terminal: false,
      priority: field.priority,
      exp_key: "PAGE-1",
      rank: null,
      energy: field.effectiveEnergy,
      scheduled: field.scheduled,
      deadline: field.deadline,
      closed: null,
      tags: effectiveTags(),
      archived: false,
      epic: "Work",
    };
  }
  function detailResponse() {
    const field = state.field;
    const properties = [];
    if (field.effort) {
      properties.push({
        name: "EFFORT",
        value: field.effort,
        line: 5,
        byte_start: 40,
        byte_end: 55,
        value_byte_start: 48,
        value_byte_end: 52,
      });
    }
    if (field.localEnergy) {
      properties.push({
        name: "EXP_ENERGY",
        value: field.localEnergy,
        line: 6,
        byte_start: 56,
        byte_end: 72,
        value_byte_start: 68,
        value_byte_end: 72,
      });
    }
    return {
      vault: "TestVault",
      node: nodeSummary(),
      file: { path: "paged.org", revision: revision() },
      location: { path: "paged.org", line: 2, byte_start: 10, byte_end: 30, level: state.fileLevel ? 0 : 1 },
      span: { byte_start: 10, byte_end: 30, subtree_byte_start: 10, subtree_byte_end: 200 },
      body: {
        byte_start: 30,
        byte_end: 90,
        line_start: 3,
        line_end: 6,
        length_bytes: 60,
        text: field.bodyEditable ? field.bodyText : null,
        editable: field.bodyEditable,
        reason: field.bodyReason,
      },
      tags: effectiveTags(),
      local_tags: field.localTags.slice(),
      inherited_tags: field.inheritedTags.map((entry) => ({ ...entry })),
      properties,
      planning: [],
      checklists: field.checklists.map((item) => ({
        state: item.state,
        text: item.text,
        line: 4,
        offset: item.offset,
        byte_start: item.offset,
        byte_end: item.offset + 20,
        marker_byte_start: item.offset + 2,
        marker_byte_end: item.offset + 5,
      })),
      relations: { outgoing: [], incoming: [] },
      activity: [],
      activity_recorded: false,
      diagnostics: [],
      truncated: false,
    };
  }
  function sameArray(left, right) {
    return left.length === right.length && left.every((value, index) => value === right[index]);
  }
  function commandChange(command, params) {
    const field = state.field;
    switch (command) {
      case "node.set_priority": {
        const raw = { high: "A", medium: "B", low: "C" }[params.priority] || null;
        return { changed: raw !== field.priority, apply: () => { field.priority = raw; } };
      }
      case "node.set_tags":
        return {
          changed: !sameArray(params.tags || [], field.localTags),
          apply: () => { field.localTags = (params.tags || []).slice(); },
        };
      case "node.set_scheduled":
        return {
          changed: params.timestamp !== field.scheduled,
          apply: () => { field.scheduled = params.timestamp; },
        };
      case "node.set_deadline":
        return {
          changed: params.timestamp !== field.deadline,
          apply: () => { field.deadline = params.timestamp; },
        };
      case "node.set_effort":
        return {
          changed: params.effort !== field.effort,
          apply: () => { field.effort = params.effort; },
        };
      case "node.set_energy":
        return {
          changed: params.energy !== field.localEnergy,
          apply: () => {
            field.localEnergy = params.energy;
            field.effectiveEnergy = params.energy;
          },
        };
      case "node.edit_body":
        return {
          changed: params.body !== field.bodyText,
          apply: () => {
            field.bodyText = params.body;
          },
        };
      case "node.toggle_checklist": {
        const item = field.checklists.find((entry) => entry.offset === params.offset);
        if (!item) return null;
        const next = params.state || (item.state === "checked" ? "unchecked" : "checked");
        return {
          changed: item.state !== next,
          apply: () => {
            item.state = next;
            item.text = item.text.replace(/\[[ X-]\]/, next === "checked" ? "[X]" : "[ ]");
          },
        };
      }
      default:
        return null;
    }
  }
  function commandChanged(command, params) {
    const result = commandChange(command, params);
    return result ? result.changed : false;
  }
  function applyCommand(command, params) {
    const result = commandChange(command, params);
    if (!result) return false;
    if (result.changed) {
      result.apply();
      state.writes += 1;
      state.version += 1;
    }
    return result.changed;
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
        return rpcResponse({ commands: ["node.edit_title"] });
      case "system.capabilities":
        return rpcResponse({
          protocol_version: 1,
          vault: "TestVault",
          vault_id: "vault-paged",
          editing: state.editing,
          previews: state.editing,
          methods: state.editing
            ? state.methods
            : [
                "system.capabilities",
                "view.query",
                "node.detail",
                "search.query",
                "diagnostics.list",
              ],
          limits: { view_page_default: 50 },
        });
      case "mutations.retry_scope":
        if (!state.editing) return rpcError(-32601, "method not found");
        return rpcResponse({ retry_scope: "scope-1" });
      case "diagnostics.list":
        return rpcResponse({
          vault: "TestVault",
          coordination_checked: true,
          count: 0,
          diagnostics: [],
        });
      case "view.query": {
        const node = nodeSummary();
        const isBoard = request.params && request.params.view === "board";
        return rpcResponse({
          view: request.params && request.params.view,
          label: isBoard ? "Board" : "List",
          layout: isBoard ? "board" : "list",
          query: "kind:task archived:false",
          today: "2026-12-27",
          known_revision: `rev-paged-${state.version}`,
          snapshot_revision: `rev-paged-${state.version}`,
          files: [{ path: "paged.org", revision: revision() }],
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
      case "node.detail":
        if (request.params && request.params.id && request.params.id !== state.field.id) {
          return rpcError(-32009, "node id not found");
        }
        return rpcResponse(detailResponse());
      case "command.preview": {
        const params = request.params || {};
        const body = params.params || {};
        if (
          Object.prototype.hasOwnProperty.call(body, "retry_key") ||
          Object.prototype.hasOwnProperty.call(body, "retry_scope")
        ) {
          return rpcError(-32602, "preview must not contain a retry envelope");
        }
        if (!state.editing) return rpcError(-32601, "method not found");
        const change = commandChange(params.command, body);
        if (!change) return rpcError(-32602, `unregistered command method ${params.command}`);
        const expected = body.expected_revisions && body.expected_revisions["paged.org"];
        if (expected !== revision()) {
          return rpcError(-32003, "source revision changed; inspect the source again");
        }
        const changed = change.changed;
        return rpcResponse({
          command: params.command,
          changed,
          files: [
            {
              path: "paged.org",
              revision: revision(),
              after_revision: changed ? `file-rev-paged-${state.version + 1}` : revision(),
              changed,
              hunks: [],
            },
          ],
        });
      }
      case "node.set_priority":
      case "node.set_tags":
      case "node.set_scheduled":
      case "node.set_deadline":
      case "node.set_effort":
      case "node.set_energy":
      case "node.edit_body":
      case "node.toggle_checklist": {
        const params = request.params || {};
        if (params.retry_scope !== "scope-1") {
          return rpcError(-32004, "retry scope does not match");
        }
        if (typeof params.retry_key !== "string" || !params.retry_key) {
          return rpcError(-32602, "retry_key is required");
        }
        if (!state.editing) return rpcError(-32601, "method not found");
        const fingerprint = JSON.stringify(params);
        const prior = state.ledger.get(params.retry_key);
        if (prior) {
          if (prior.fingerprint !== fingerprint) {
            return rpcError(-32004, "retry key already used for a different request");
          }
          if (prior.error) return prior.error;
          return rpcResponse(prior.result);
        }
        const expected = params.expected_revisions && params.expected_revisions["paged.org"];
        if (expected !== revision()) {
          const error = rpcError(-32003, "source revision changed; inspect the source again");
          state.ledger.set(params.retry_key, { fingerprint, error });
          return error;
        }
        const before = revision();
        const changed = applyCommand(request.method, params);
        const result = {
          changed,
          id: params.id,
          path: "paged.org",
          revision: revision(),
          files: [
            {
              path: "paged.org",
              before_revision: before,
              after_revision: revision(),
              changed,
            },
          ],
        };
        if (changed) result.undo_token = `undo-${state.writes}`;
        state.ledger.set(params.retry_key, { fingerprint, result });
        if (state.loseApplyOnce && !state.loseApplyUsed) {
          state.loseApplyUsed = true;
          throw new Error("connection lost after write");
        }
        return rpcResponse(result);
      }
      default:
        return rpcError(-32601, "method not found");
    }
  }
  return {
    state,
    handle,
    bumpExternal(mutator) {
      if (typeof mutator === "function") mutator(state.field);
      state.version += 1;
    },
  };
}

async function setupFields(serverOptions = {}, harnessOptions = {}) {
  const server = createFieldServer(serverOptions);
  const harness = setup(server, {
    pathname: harnessOptions.pathname || "/tasks/task-paged",
    storage: harnessOptions.storage,
    gates: harnessOptions.gates || [],
    failures: harnessOptions.failures || [],
    innerWidth: harnessOptions.innerWidth,
  });
  await connect(harness);
  return { ...harness, server };
}

function fieldControl(doc, surface, field) {
  const root = surface === "peek" ? doc.byId("peek-region") : doc.byId("view");
  return allElements(
    root,
    (node) =>
      node &&
      typeof node.getAttribute === "function" &&
      node.getAttribute("data-field-trigger") === field &&
      node.getAttribute("data-field-surface") === surface
  )[0] || null;
}

function fieldEditorInput(doc, surface, field) {
  const root = surface === "peek" ? doc.byId("peek-region") : doc.byId("view");
  return allElements(
    root,
    (node) =>
      node &&
      typeof node.getAttribute === "function" &&
      node.getAttribute("data-field-input") === field
  ).find((node) => {
    let parent = node.parentNode;
    while (parent) {
      if (
        parent.getAttribute &&
        parent.getAttribute("data-field-key") &&
        parent.getAttribute("data-field-editor") === field
      ) {
        return parent;
      }
      parent = parent.parentNode;
    }
    return false;
  }) || null;
}

function checklistButton(doc, surface, offset) {
  const root = surface === "peek" ? doc.byId("peek-region") : doc.byId("view");
  const item = allElements(
    root,
    (node) =>
      node &&
      typeof node.getAttribute === "function" &&
      node.getAttribute("data-checklist-offset") === String(offset)
  )[0];
  return item ? byClass(item, "exp-checklist-toggle")[0] || null : null;
}

test("detail fields render editable controls and commit priority through preview/apply with pending, refresh and history", async () => {
  const gates = [];
  const harness = await setupFields({}, { gates });
  const { doc, app } = harness;
  const view = doc.byId("view");
  const main = doc.byId("main-content");
  main.scrollTop = 44;
  assert.ok(allText(view).includes("Paged task"));
  const trigger = fieldControl(doc, "detail", "priority");
  assert.ok(trigger);
  assert.equal(trigger.disabled, false, allText(view));
  assert.ok(allText(view).includes("file tags (#+FILETAGS)"));
  assert.ok(allText(view).includes("parent task \"Parent task\""));
  assert.ok(allText(view).includes("#home"));
  assert.ok(allText(view).includes("#parent"));
  assert.ok(allText(view).includes("Line one"));
  const check = checklistButton(doc, "detail", 120);
  assert.ok(check);
  assert.equal(check.getAttribute("aria-checked"), "false");

  await trigger.click();
  await settle();
  assert.equal(app.engine.topLayer().kind, "editor");
  assert.equal(app.state.fieldEditor.field, "priority");
  const input = fieldEditorInput(doc, "detail", "priority");
  assert.ok(input);
  assert.equal(input.tagName, "SELECT");
  assert.equal(doc.activeElement, input);
  input.value = "high";
  input.emit("change", { target: input });

  const previewGate = createGate("command.preview", "before");
  const applyGate = createGate("node.set_priority", "after");
  const refreshGate = createGate("node.detail", "before");
  gates.push(previewGate, applyGate, refreshGate);
  const save = byClass(doc.byId("view"), "exp-field-save")[0];
  assert.ok(save);
  save.click();
  save.click();
  await previewGate.entered;
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.set_priority"), 0);
  assert.equal(input.readOnly, true);
  assert.equal(doc.activeElement, input);
  input.value = "low";
  input.emit("change", { target: input });
  assert.equal(app.state.fieldEditor.draft, "high");
  assert.equal(input.value, "high");
  assert.equal(allText(view).includes("Saving…"), false);
  harness.clock.advance(299);
  assert.equal(allText(view).includes("Saving…"), false);
  harness.clock.advance(1);
  assert.ok(allText(view).includes("Saving…"));
  previewGate.release();
  await applyGate.entered;
  const previewCall = harness.client.sent.find((entry) => entry.method === "command.preview");
  const applyCall = harness.client.sent.find((entry) => entry.method === "node.set_priority");
  assert.deepEqual(previewCall.params, {
    command: "node.set_priority",
    params: {
      id: "task-paged",
      expected_revisions: { "paged.org": "file-rev-paged-1" },
      priority: "high",
    },
  });
  assert.deepEqual(applyCall.params, {
    retry_scope: "scope-1",
    retry_key: "retry-1",
    id: "task-paged",
    expected_revisions: { "paged.org": "file-rev-paged-1" },
    priority: "high",
    actor_label: "browser-preview",
  });
  assert.equal(app.state.detail.model.node.priority, "B");
  applyGate.release();
  await refreshGate.entered;
  assert.equal(countSent(harness.client, "node.detail"), 2);
  assert.match(allText(view), /Save accepted; refreshing the current vault/);
  assert.equal(doc.byId("announcer").textContent.includes("Saved"), false);
  refreshGate.release();
  await settle();
  await settle();
  assert.equal(app.state.commandFeedback, null);
  assert.equal(app.state.fieldEditor, null);
  assert.equal(app.engine.getLayers().length, 0);
  assert.ok(allText(view).includes("High"));
  assert.equal(doc.byId("announcer").textContent, "Saved.");
  assert.equal(harness.server.state.field.priority, "A");
  assert.equal(doc.activeElement, fieldControl(doc, "detail", "priority"));
  assert.equal(main.scrollTop, 44);
  assert.equal(app.state.history.snapshot().undo.length, 1);
  assert.equal(app.state.history.snapshot().undo[0].label, "Set priority");
  assert.equal(app.state.history.snapshot().undo[0].command, "node.set_priority");
  assert.equal(allText(view).includes("Saved."), true);
});

test("Peek fields commit tags, dates, effort, energy and checklist with shared commands and preserve focus/scroll", async () => {
  const harness = await setupFields({}, { pathname: "/tasks" });
  const { doc, app } = harness;
  const view = doc.byId("view");
  const main = doc.byId("main-content");
  main.scrollTop = 44;
  const peekButton = byClass(view, "exp-row-peek")[0];
  await peekButton.click();
  await settle();
  await settle();
  assert.equal(app.state.peekOpen, true);
  const peek = doc.byId("peek-region");
  const body = allElements(peek, (node) => node.classList && node.classList.contains("exp-peek-body"))[0];
  body.scrollTop = 30;
  assert.ok(allText(peek).includes("#home"));
  assert.ok(allText(peek).includes("from file tags (#+FILETAGS)"));
  assert.ok(allText(peek).includes("0:45"));
  const tagsTrigger = fieldControl(doc, "peek", "tags");
  assert.ok(tagsTrigger);
  await tagsTrigger.click();
  await settle();
  const tagsInput = fieldEditorInput(doc, "peek", "tags");
  assert.ok(tagsInput);
  assert.equal(tagsInput.readOnly, false);
  assert.equal(tagsInput.value, "ops");
  assert.ok(!tagsInput.value.includes("home"));
  typeInto(doc, tagsInput, "ops, next");
  const enter = keydown(doc, tagsInput, "Enter", { key: "Enter" });
  assert.equal(enter.defaultPrevented, true);
  await settle();
  await settle();
  await settle();
  const tagsApply = harness.server.state.calls.find((call) => call.method === "node.set_tags");
  assert.ok(tagsApply);
  assert.deepEqual(tagsApply.params.tags, ["ops", "next"]);
  assert.notDeepEqual(tagsApply.params.tags, ["home", "ops", "next"]);
  assert.equal(app.state.fieldEditor, null);
  assert.ok(allText(peek).includes("#next"));
  assert.ok(allText(peek).includes("#home"));
  assert.equal(app.state.peekOpen, true);
  assert.equal(body.scrollTop, 30);
  assert.equal(main.scrollTop, 44);
  assert.ok(doc.activeElement === fieldControl(doc, "peek", "tags"));

  // Deadline through pointer save button, with quick date normalization.
  const deadlineTrigger = fieldControl(doc, "peek", "deadline");
  await deadlineTrigger.click();
  await settle();
  const deadlineInput = fieldEditorInput(doc, "peek", "deadline");
  typeInto(doc, deadlineInput, "2027-01-05");
  const save = byClass(peek, "exp-field-save")[0];
  await save.click();
  await settle();
  await settle();
  const deadlineApply = harness.server.state.calls.find((call) => call.method === "node.set_deadline");
  assert.equal(deadlineApply.params.timestamp, "<2027-01-05 Tue>");
  assert.ok(allText(peek).includes("<2027-01-05 Tue>"));

  // Energy select and effort input.
  const energyTrigger = fieldControl(doc, "peek", "energy");
  await energyTrigger.click();
  await settle();
  const energyInput = fieldEditorInput(doc, "peek", "energy");
  energyInput.value = "low";
  energyInput.emit("change", { target: energyInput });
  await byClass(peek, "exp-field-save")[0].click();
  await settle();
  await settle();
  const energyApply = harness.server.state.calls.find((call) => call.method === "node.set_energy");
  assert.equal(energyApply.params.energy, "low");
  assert.ok(allText(peek).includes("Low"));

  const effortTrigger = fieldControl(doc, "peek", "effort");
  await effortTrigger.click();
  await settle();
  const effortInput = fieldEditorInput(doc, "peek", "effort");
  typeInto(doc, effortInput, "1:30");
  keydown(doc, effortInput, "Enter", { key: "Enter" });
  await settle();
  await settle();
  const effortApply = harness.server.state.calls.find((call) => call.method === "node.set_effort");
  assert.equal(effortApply.params.effort, "1:30");
  assert.ok(allText(peek).includes("1:30"));

  // Checklist toggle is immediate, no optimistic write before refresh.
  const checkButton = checklistButton(doc, "peek", 120);
  assert.ok(checkButton);
  checkButton.click();
  await settle();
  await settle();
  const toggleApply = harness.server.state.calls.find((call) => call.method === "node.toggle_checklist");
  assert.ok(toggleApply);
  assert.equal(toggleApply.params.offset, 120);
  assert.equal(toggleApply.params.state, "checked");
  const updatedCheck = checklistButton(doc, "peek", 120);
  assert.equal(updatedCheck.getAttribute("aria-checked"), "true");
  assert.equal(doc.activeElement, updatedCheck);
  assert.equal(app.state.history.snapshot().undo.length, 5);
  const undoLabels = app.state.history.snapshot().undo.map((entry) => entry.label);
  for (const label of ["Edit labels", "Set deadline", "Set energy", "Set effort", "Toggle checklist"]) {
    assert.ok(undoLabels.includes(label), label);
  }
});

test("body notes editor commits Mod+Enter, cancels with draft retention, and body unsupported reason disables edit", async () => {
  const harness = await setupFields({}, { storage: memoryStorage() });
  const { doc, app } = harness;
  const view = doc.byId("view");
  const edit = byClass(view, "exp-field-edit")[0];
  assert.ok(edit);
  assert.equal(edit.disabled, false);
  await edit.click();
  await settle();
  assert.equal(app.engine.topLayer().kind, "editor");
  assert.equal(app.engine.topLayer().data.multiline, true);
  const textarea = fieldEditorInput(doc, "detail", "body");
  assert.ok(textarea);
  assert.equal(textarea.tagName, "TEXTAREA");
  typeInto(doc, textarea, "Updated body\n- [ ] first\n");
  const plainEnter = keydown(doc, textarea, "Enter", { key: "Enter" });
  assert.equal(plainEnter.defaultPrevented, false);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  const commit = keydown(doc, textarea, "Enter", { key: "Enter", metaKey: true });
  assert.equal(commit.defaultPrevented, true);
  await settle();
  await settle();
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  const apply = harness.client.sent.find((entry) => entry.method === "node.edit_body");
  assert.equal(preview.params.params.body, "Updated body\n- [ ] first\n");
  assert.equal(apply.params.body, "Updated body\n- [ ] first\n");
  assert.equal(harness.server.state.field.bodyText, "Updated body\n- [ ] first\n");
  assert.equal(app.state.history.snapshot().undo[0].label, "Edit body");
  assert.ok(allText(view).includes("Updated body"));
  assert.equal(doc.activeElement, byClass(view, "exp-field-edit")[0]);

  // Dirty cancel keeps a draft and next open recovers it.
  const editAgain = byClass(view, "exp-field-edit")[0];
  await editAgain.click();
  await settle();
  const textarea2 = fieldEditorInput(doc, "detail", "body");
  typeInto(doc, textarea2, "Draft only body");
  keydown(doc, textarea2, "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.state.fieldEditor, null);
  assert.equal(harness.server.state.field.bodyText, "Updated body\n- [ ] first\n");
  assert.match(doc.byId("announcer").textContent, /draft saved locally/i);
  assert.equal(doc.activeElement, byClass(view, "exp-field-edit")[0]);
  const editThird = byClass(view, "exp-field-edit")[0];
  await editThird.click();
  await settle();
  const textarea3 = fieldEditorInput(doc, "detail", "body");
  assert.equal(textarea3.value, "Draft only body");
  assert.match(doc.byId("announcer").textContent, /Recovered local draft/);

  const unsupported = await setupFields({ field: { bodyEditable: false, bodyReason: "unsupported Org edit: existing body has comments" } });
  const disabledEdit = byClass(unsupported.doc.byId("view"), "exp-field-edit")[0];
  assert.ok(disabledEdit.disabled);
  assert.ok(allText(unsupported.doc.byId("view")).includes("existing body has comments"));
  await disabledEdit.click();
  await settle();
  assert.equal(countSent(unsupported.client, "command.preview"), 0);
  assert.equal(countSent(unsupported.client, "node.edit_body"), 0);
});

test("stale field drafts are retained, require explicit Reload, and reapply with refreshed revision", async () => {
  const harness = await setupFields();
  const { doc, app, server } = harness;
  const trigger = fieldControl(doc, "detail", "priority");
  await trigger.click();
  await settle();
  const input = fieldEditorInput(doc, "detail", "priority");
  input.value = "high";
  input.emit("change", { target: input });
  server.bumpExternal((field) => {
    field.priority = "C";
  });
  const save = byClass(doc.byId("view"), "exp-field-save")[0];
  await save.click();
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.set_priority"), 0);
  assert.equal(app.state.stale, true);
  assert.match(doc.byId("stale").textContent, /This file changed\. Your draft is here/);
  assert.equal(app.state.fieldEditor.draft, "high");
  assert.equal(server.state.field.priority, "C");
  assert.ok(allText(doc.byId("view")).includes("This file changed. Your draft is here."));
  const reload = byClass(doc.byId("view"), "exp-field-reload").find((button) => !button.hidden);
  assert.ok(reload);
  assert.ok(byClass(doc.byId("view"), "exp-field-copy").some((button) => !button.hidden));
  await reload.click();
  await settle();
  await settle();
  assert.equal(app.state.stale, false);
  assert.equal(app.state.fieldEditor.draft, "high");
  assert.ok(allText(doc.byId("view")).includes("Latest revision loaded; save again to reapply."));
  await byClass(doc.byId("view"), "exp-field-save")[0].click();
  await settle();
  await settle();
  const apply = harness.client.sent.filter((entry) => entry.method === "node.set_priority");
  assert.equal(apply.length, 1);
  assert.equal(apply[0].params.expected_revisions["paged.org"], "file-rev-paged-2");
  assert.equal(server.state.field.priority, "A");
  assert.equal(app.state.fieldEditor, null);
  assert.equal(app.state.stale, false);
});

test("uncertain field responses keep drafts, block replay until explicit Reload, and reconcile without automatic mutations", async () => {
  const failures = [{ method: "node.set_priority", transport: true, message: "connection reset" }];
  const harness = await setupFields({}, { failures });
  const { doc, app, server } = harness;
  await fieldControl(doc, "detail", "priority").click();
  await settle();
  const input = fieldEditorInput(doc, "detail", "priority");
  input.value = "high";
  input.emit("change", { target: input });
  await byClass(doc.byId("view"), "exp-field-save")[0].click();
  await settle();
  await settle();
  assert.equal(app.state.stale, true);
  assert.equal(app.state.connected, false);
  assert.equal(app.state.fieldEditor.draft, "high");
  assert.equal(server.state.field.priority, "B");
  assert.ok(allText(doc.byId("view")).includes("We couldn’t confirm the save. Check the file before trying again."));
  const before = harness.client.sent.length;
  await app.checkConnection();
  await settle();
  assert.equal(harness.client.sent.length, before + 1);
  assert.equal(harness.client.sent[before].method, "system.ping");
  // Blocked resubmit while uncertain.
  await byClass(doc.byId("view"), "exp-field-save")[0].click();
  await settle();
  assert.equal(countSent(harness.client, "node.set_priority"), 1);
  // Explicit Reload reconciles; explicit reapply reuses the retry key for identical intent.
  const reload = byClass(doc.byId("view"), "exp-field-reload").find((button) => !button.hidden);
  assert.ok(reload);
  await reload.click();
  await settle();
  await settle();
  assert.equal(app.state.connected, true);
  assert.equal(app.state.fieldEditor.draft, "high");
  await byClass(doc.byId("view"), "exp-field-save")[0].click();
  await settle();
  await settle();
  const applies = harness.client.sent.filter((entry) => entry.method === "node.set_priority");
  assert.equal(applies.length, 2);
  assert.equal(applies[0].params.retry_key, applies[1].params.retry_key);
  assert.equal(server.state.field.priority, "A");
  assert.equal(app.state.fieldEditor, null);
});

test("read-only and missing-capability fields are disabled with explicit reasons and zero writes", async () => {
  const readOnly = await setupFields({ editing: false });
  const roView = readOnly.doc.byId("view");
  assert.ok(allText(roView).includes("Vault is read-only; field editing is unavailable and no changes were written."), allText(roView));
  const roEdit = byClass(roView, "exp-field-edit")[0];
  assert.equal(roEdit.getAttribute("aria-describedby"), "detail-description-reason");
  const roDescriptionReason = allElements(roView, (node) => node && node.id === "detail-description-reason")[0];
  assert.ok(roDescriptionReason);
  assert.equal(roDescriptionReason.textContent, "Vault is read-only; field editing is unavailable and no changes were written.");
  for (const field of ["priority", "tags", "scheduled", "deadline", "effort", "energy"]) {
    const trigger = fieldControl(readOnly.doc, "detail", field);
    assert.ok(trigger, `missing ${field} control`);
    assert.equal(trigger.disabled, true, `${field} disabled`);
  }
  const roCheck = checklistButton(readOnly.doc, "detail", 120);
  assert.ok(roCheck);
  assert.equal(roCheck.disabled, true);
  assert.equal(roCheck.getAttribute("aria-describedby"), "detail-checklist-reason");
  assert.ok(allText(roView).includes("Vault is read-only; checklist toggling is unavailable and no changes were written."));
  await roCheck.click();
  await settle();
  readOnly.doc.byId("view");
  keydown(readOnly.doc, roView, "KeyP", { key: "p" });
  keydown(readOnly.doc, roView, "KeyI", { key: "i" });
  await settle();
  assert.equal(countSent(readOnly.client, "command.preview"), 0);
  for (const method of ["node.set_priority", "node.set_tags", "node.set_scheduled", "node.set_deadline", "node.set_effort", "node.set_energy", "node.edit_body", "node.toggle_checklist"]) {
    assert.equal(countSent(readOnly.client, method), 0, method);
  }

  const limitedMethods = [
    "system.capabilities",
    "view.query",
    "node.detail",
    "search.query",
    "diagnostics.list",
    "mutations.retry_scope",
    "node.edit_title",
    "node.set_priority",
    "command.preview",
  ];
  const limited = await setupFields({ methods: limitedMethods });
  const limView = limited.doc.byId("view");
  assert.equal(fieldControl(limited.doc, "detail", "priority").disabled, false);
  assert.equal(fieldControl(limited.doc, "detail", "energy").disabled, true);
  assert.ok(allText(limView).includes("Unsupported: this service does not provide node.set_energy."));
  assert.ok(allText(limView).includes("Unsupported: this service does not provide node.set_tags."));
  keydown(limited.doc, limView, "KeyT", { key: "t" });
  await settle();
  assert.equal(limited.app.state.fieldEditor, null);
  assert.equal(countSent(limited.client, "command.preview"), 0);
});

test("keyboard shortcuts open and IME/composition does not leak into field editors", async () => {
  const harness = await setupFields();
  const { doc, app } = harness;
  const view = doc.byId("view");
  keydown(doc, view, "KeyP", { key: "p" });
  await settle();
  assert.equal(app.state.fieldEditor.field, "priority");
  assert.equal(app.engine.topLayer().kind, "editor");
  const select = fieldEditorInput(doc, "detail", "priority");
  keydown(doc, select, "Escape", { key: "Escape", isComposing: true });
  await settle();
  assert.equal(app.state.fieldEditor.field, "priority");
  keydown(doc, select, "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.state.fieldEditor, null);
  assert.ok(doc.activeElement === fieldControl(doc, "detail", "priority"), "focus should return to priority trigger");
  // i opens body; typing shortcuts stays in textarea; Mod+Enter commits.
  keydown(doc, view, "KeyI", { key: "i" });
  await settle();
  const textarea = fieldEditorInput(doc, "detail", "body");
  assert.ok(textarea);
  assert.equal(app.state.fieldEditor.field, "body");
  const leaked = keydown(doc, textarea, "KeyT", { key: "t" });
  assert.equal(leaked.defaultPrevented, false);
  assert.equal(app.state.fieldEditor.field, "body");
  keydown(doc, textarea, "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.state.fieldEditor, null);

  // IME composition suppresses commit and shortcuts until compositionend.
  await fieldControl(doc, "detail", "effort").click();
  await settle();
  const effortInput = fieldEditorInput(doc, "detail", "effort");
  typeInto(doc, effortInput, "1:30");
  const composingCommit = keydown(doc, effortInput, "Enter", {
    key: "Enter",
    metaKey: true,
    isComposing: true,
  });
  assert.equal(composingCommit.defaultPrevented, false);
  doc.emit("compositionstart", { target: effortInput });
  keydown(doc, effortInput, "Enter", { key: "Enter", metaKey: true });
  keydown(doc, effortInput, "KeyK", { key: "k", metaKey: true });
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(app.state.fieldEditor.field, "effort");
  assert.equal(app.paletteModel.getState().open, false);
  doc.emit("compositionend", { target: effortInput });
  const committed = keydown(doc, effortInput, "Enter", { key: "Enter" });
  assert.equal(committed.defaultPrevented, true);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.set_effort"), 1);
  assert.equal(app.state.fieldEditor, null);
});

test("field drafts persist locally after debounce and restore across reload without writing vault bytes", async () => {
  const storage = memoryStorage();
  const harness = await setupFields({}, { storage });
  const { doc, app, clock } = harness;
  await fieldControl(doc, "detail", "effort").click();
  await settle();
  const input = fieldEditorInput(doc, "detail", "effort");
  typeInto(doc, input, "2:00");
  clock.advance(299);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  clock.advance(1);
  await settle();
  const key = Array.from(storage.data.keys()).find((entry) => entry.startsWith("exponential.web.drafts."));
  assert.ok(key);
  const envelope = JSON.parse(storage.data.get(key));
  assert.ok(envelope.drafts.some((draft) => draft.field === "effort" && draft.content === "2:00"));
  assert.equal(JSON.stringify(envelope).includes("token"), false);
  keydown(doc, input, "Escape", { key: "Escape" });
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(app.state.fieldEditor, null);
  // Reopening recovers from session/storage.
  await fieldControl(doc, "detail", "effort").click();
  await settle();
  assert.equal(fieldEditorInput(doc, "detail", "effort").value, "2:00");
  // A restarted page with the same vault storage hydrates the field draft.
  const restarted = await setupFields({}, { storage });
  await fieldControl(restarted.doc, "detail", "effort").click();
  await settle();
  assert.equal(fieldEditorInput(restarted.doc, "detail", "effort").value, "2:00");
  assert.match(restarted.doc.byId("announcer").textContent, /Recovered local draft/);
});

test("lost reply after write keeps draft and reconciles through preview no-op without a second apply", async () => {
  const harness = await setupFields({ loseApplyOnce: true });
  const { doc, app, server } = harness;
  await fieldControl(doc, "detail", "priority").click();
  await settle();
  const input = fieldEditorInput(doc, "detail", "priority");
  input.value = "high";
  input.emit("change", { target: input });
  await byClass(doc.byId("view"), "exp-field-save")[0].click();
  await settle();
  await settle();
  assert.equal(server.state.field.priority, "A");
  assert.equal(app.state.stale, true);
  assert.equal(app.state.connected, false);
  assert.equal(app.state.fieldEditor.draft, "high");
  assert.ok(allText(doc.byId("view")).includes("We couldn’t confirm the save. Check the file before trying again."));
  const reload = byClass(doc.byId("view"), "exp-field-reload").find((button) => !button.hidden);
  await reload.click();
  await settle();
  await settle();
  assert.equal(app.state.stale, false);
  assert.equal(app.state.connected, true);
  assert.equal(app.state.fieldEditor.draft, "high");
  assert.ok(allText(doc.byId("view")).includes("Latest revision loaded; save again to reapply."));
  await byClass(doc.byId("view"), "exp-field-save")[0].click();
  await settle();
  await settle();
  const applies = harness.client.sent.filter((entry) => entry.method === "node.set_priority");
  assert.equal(applies.length, 1);
  const previews = harness.client.sent.filter((entry) => entry.method === "command.preview");
  assert.equal(previews.length, 2);
  assert.equal(previews[1].params.params.expected_revisions["paged.org"], "file-rev-paged-2");
  assert.equal(app.state.fieldEditor, null);
  assert.equal(app.state.stale, false);
  assert.equal(allText(doc.byId("view")).includes("No change; reloaded current vault."), true);
  assert.equal(server.state.writes, 1);
});

test("field validation and pointer cancel keep drafts and prevent stale writes", async () => {
  const harness = await setupFields();
  const { doc, app, server } = harness;
  await fieldControl(doc, "detail", "effort").click();
  await settle();
  let input = fieldEditorInput(doc, "detail", "effort");
  typeInto(doc, input, "1:75");
  await byClass(doc.byId("view"), "exp-field-save")[0].click();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "node.set_effort"), 0);
  assert.equal(input.getAttribute("aria-invalid"), "true");
  assert.ok(allText(doc.byId("view")).includes("Effort minutes must be between 00 and 59."));
  assert.equal(app.state.fieldEditor.draft, "1:75");
  const cancel = byClass(doc.byId("view"), "exp-field-cancel")[0];
  await cancel.click();
  await settle();
  assert.equal(app.state.fieldEditor, null);
  assert.equal(app.engine.getLayers().length, 0);
  assert.equal(doc.activeElement, fieldControl(doc, "detail", "effort"));
  // Reopen recovers the cancelled draft in session.
  await fieldControl(doc, "detail", "effort").click();
  await settle();
  input = fieldEditorInput(doc, "detail", "effort");
  assert.equal(input.value, "1:75");
  // Cancel via keyboard restores focus and does not leak the shortcut.
  keydown(doc, input, "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.state.fieldEditor, null);
  assert.equal(doc.activeElement, fieldControl(doc, "detail", "effort"));

  // Invalid tags are rejected inline; inherited tags remain out of the draft.
  await fieldControl(doc, "detail", "tags").click();
  await settle();
  const tagsInput = fieldEditorInput(doc, "detail", "tags");
  typeInto(doc, tagsInput, "ok, bad|tag");
  await byClass(doc.byId("view"), "exp-field-save")[0].click();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.ok(allText(doc.byId("view")).includes("Invalid tag"));
  assert.equal(app.state.fieldEditor.draft, "ok, bad|tag");
  keydown(doc, tagsInput, "Escape", { key: "Escape" });
  await settle();
  assert.equal(server.state.field.localTags.join(","), "ops");

  // Invalid date remains inline and does not clear or write.
  await fieldControl(doc, "detail", "deadline").click();
  await settle();
  const dateInput = fieldEditorInput(doc, "detail", "deadline");
  typeInto(doc, dateInput, "next tuesday");
  await byClass(doc.byId("view"), "exp-field-save")[0].click();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.ok(allText(doc.byId("view")).includes("Enter YYYY-MM-DD"));
  keydown(doc, dateInput, "Escape", { key: "Escape" });
  await settle();
});

test("Peek body editor commits and checklist stale state requires explicit Reload", async () => {
  const harness = await setupFields({}, { pathname: "/tasks" });
  const { doc, app, server } = harness;
  const view = doc.byId("view");
  await byClass(view, "exp-row-peek")[0].click();
  await settle();
  await settle();
  const peek = doc.byId("peek-region");
  const edit = byClass(peek, "exp-field-edit")[0];
  assert.ok(edit);
  await edit.click();
  await settle();
  const textarea = fieldEditorInput(doc, "peek", "body");
  assert.ok(textarea);
  typeInto(doc, textarea, "Peek body\n- [ ] updated\n");
  const enter = keydown(doc, textarea, "Enter", { key: "Enter", metaKey: true });
  assert.equal(enter.defaultPrevented, true);
  await settle();
  await settle();
  assert.equal(server.state.field.bodyText, "Peek body\n- [ ] updated\n");
  assert.equal(app.state.fieldEditor, null);
  assert.ok(allText(peek).includes("Peek body"));
  assert.equal(app.state.history.snapshot().undo[0].label, "Edit body");
  assert.equal(doc.activeElement, byClass(peek, "exp-field-edit")[0]);

  // Checklist stale refusal keeps old visual state, shows reload, then explicit reapply works.
  server.bumpExternal((field) => {
    field.checklists[0].state = "unchecked";
  });
  const check = checklistButton(doc, "peek", 120);
  await check.click();
  await settle();
  await settle();
  assert.equal(app.state.stale, true);
  assert.equal(server.state.field.checklists[0].state, "unchecked");
  assert.ok(allText(peek).includes("This file changed. Your draft is here."));
  assert.equal(checklistButton(doc, "peek", 120).getAttribute("aria-checked"), "false");
  const reload = byClass(peek, "exp-field-reload").find((button) => !button.hidden);
  assert.ok(reload);
  await reload.click();
  await settle();
  await settle();
  assert.equal(app.state.stale, false);
  assert.ok(allText(peek).includes("Reloaded the latest vault; the previous change was not replayed."));
  await checklistButton(doc, "peek", 120).click();
  await settle();
  await settle();
  assert.equal(server.state.field.checklists[0].state, "checked");
  assert.equal(checklistButton(doc, "peek", 120).getAttribute("aria-checked"), "true");
});

test("read-only Peek and file-level nodes disable fields with reasons and zero RPCs", async () => {
  const readOnlyPeek = await setupFields({ editing: false }, { pathname: "/tasks" });
  const doc = readOnlyPeek.doc;
  await byClass(doc.byId("view"), "exp-row-peek")[0].click();
  await settle();
  await settle();
  const peek = doc.byId("peek-region");
  assert.ok(allText(peek).includes("Vault is read-only; field editing is unavailable and no changes were written."));
  for (const field of ["priority", "tags", "scheduled", "deadline", "effort", "energy"]) {
    const trigger = fieldControl(doc, "peek", field);
    assert.ok(trigger);
    assert.equal(trigger.disabled, true);
  }
  const peekEdit = byClass(peek, "exp-field-edit")[0];
  assert.equal(peekEdit.getAttribute("aria-describedby"), "peek-description-reason");
  const check = checklistButton(doc, "peek", 120);
  assert.ok(check);
  assert.equal(check.disabled, true);
  assert.equal(check.getAttribute("aria-describedby"), "peek-checklist-reason");
  await check.click();
  keydown(doc, peek, "KeyP", { key: "p" });
  keydown(doc, peek, "KeyT", { key: "t" });
  await settle();
  assert.equal(countSent(readOnlyPeek.client, "command.preview"), 0);
  assert.equal(countSent(readOnlyPeek.client, "node.toggle_checklist"), 0);

  const fileLevel = await setupFields({ fileLevel: true });
  const view = fileLevel.doc.byId("view");
  assert.ok(allText(view).includes("Field editing requires a task headline; file-level nodes are read-only."));
  assert.equal(fieldControl(fileLevel.doc, "detail", "priority").disabled, true);
  assert.ok(allText(view).includes("Checklist toggling requires a task headline; file-level nodes are read-only."));
  keydown(fileLevel.doc, view, "KeyP", { key: "p" });
  await settle();
  assert.equal(countSent(fileLevel.client, "command.preview"), 0);
});


test("Peek renders an empty description section with Edit description and no Show more", async () => {
  const Surfaces = require("./surfaces.js");
  const doc = new FakeDocument();
  const peek = Surfaces.peekPanel(doc, {
    id: "empty-peek",
    title: "Empty task",
    state: "TODO",
    description: "",
    properties: [],
    onEditDescription: () => {},
    clamped: true,
    onToggleClamp: () => {},
  });
  assert.ok(allText(peek).includes("Description"));
  assert.ok(allText(peek).includes("No description yet."));
  const edit = byClass(peek, "exp-field-edit")[0];
  assert.ok(edit);
  assert.equal(edit.disabled, false);
  assert.equal(allText(peek).includes("Show more"), false);

  const harness = await setupFields(
    { field: { bodyText: "", bodyEditable: true } },
    { pathname: "/tasks" }
  );
  await byClass(harness.doc.byId("view"), "exp-row-peek")[0].click();
  await settle();
  await settle();
  const region = harness.doc.byId("peek-region");
  const editButton = byClass(region, "exp-field-edit")[0];
  assert.ok(editButton);
  assert.equal(editButton.disabled, false);
  await editButton.click();
  await settle();
  const textarea = fieldEditorInput(harness.doc, "peek", "body");
  assert.ok(textarea);
  assert.equal(textarea.value, "");
  typeInto(harness.doc, textarea, "First note\n");
  keydown(harness.doc, textarea, "Enter", { key: "Enter", metaKey: true });
  await settle();
  await settle();
  assert.equal(harness.server.state.field.bodyText, "First note\n");
  assert.ok(allText(region).includes("First note"));
  assert.equal(harness.app.state.fieldEditor, null);
});

test("palette over a field editor returns focus to its input and Esc keeps the field edit open", async () => {
  const harness = await setupFields();
  const { doc, app } = harness;
  await fieldControl(doc, "detail", "effort").click();
  await settle();
  const input = fieldEditorInput(doc, "detail", "effort");
  assert.ok(doc.activeElement === input, "field input focused before palette");
  keydown(doc, input, "KeyK", { key: "k", metaKey: true });
  await settle();
  assert.equal(app.paletteModel.getState().open, true);
  const paletteLayer = app.engine.topLayer();
  assert.equal(paletteLayer.kind, "palette");
  assert.equal(paletteLayer.returnTarget.fieldTrigger, "effort");
  assert.equal(paletteLayer.returnTarget.fieldSurface, "detail");
  assert.equal(paletteLayer.returnTarget.nodeId, "task-paged");
  assert.ok(doc.activeElement === doc.byId("palette-input"), "palette input focused");
  keydown(doc, doc.byId("palette-input"), "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.paletteModel.getState().open, false);
  assert.equal(app.state.fieldEditor.field, "effort");
  assert.ok(doc.activeElement === input, "field input refocused after palette close");
  assert.equal(app.engine.topLayer().kind, "editor");
  keydown(doc, input, "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.state.fieldEditor, null);
  assert.ok(doc.activeElement === fieldControl(doc, "detail", "effort"), "field trigger refocused after cancel");
});

test("field editor blocks popstate route changes on detail and Peek with draft preservation", async () => {
  const harness = await setupFields();
  const { doc, app, win } = harness;
  await fieldControl(doc, "detail", "priority").click();
  await settle();
  const input = fieldEditorInput(doc, "detail", "priority");
  input.value = "high";
  input.emit("change", { target: input });
  win.location.pathname = "/tasks";
  win.location.search = "";
  win.location.href = "http://127.0.0.1:4321/tasks";
  win.emit("popstate", {});
  await settle();
  assert.equal(app.state.route.path, "/tasks/task-paged");
  assert.equal(win.location.pathname, "/tasks/task-paged");
  assert.equal(app.state.fieldEditor.draft, "high");
  assert.equal(app.engine.topLayer().kind, "editor");
  assert.match(doc.byId("announcer").textContent, /Finish or cancel field editing/);
  assert.equal(countSent(harness.client, "command.preview"), 0);

  const peekRun = await setupFields({}, { pathname: "/tasks" });
  await byClass(peekRun.doc.byId("view"), "exp-row-peek")[0].click();
  await settle();
  await settle();
  await fieldControl(peekRun.doc, "peek", "effort").click();
  await settle();
  const peekInput = fieldEditorInput(peekRun.doc, "peek", "effort");
  typeInto(peekRun.doc, peekInput, "2:00");
  peekRun.win.location.pathname = "/board";
  peekRun.win.location.href = "http://127.0.0.1:4321/board";
  peekRun.win.emit("popstate", {});
  await settle();
  assert.equal(peekRun.app.state.route.path, "/tasks");
  assert.equal(peekRun.win.location.pathname, "/tasks");
  assert.equal(peekRun.app.state.peekOpen, true);
  assert.equal(peekRun.app.state.fieldEditor.surface, "peek");
  assert.equal(peekRun.app.state.fieldEditor.draft, "2:00");
  assert.ok(peekRun.doc.activeElement === peekInput, "peek field input keeps focus");
  assert.equal(countSent(peekRun.client, "command.preview"), 0);
});

test("field-capable service without node.edit_title fetches retry scope and edits fields", async () => {
  const methods = [
    "system.capabilities",
    "view.query",
    "node.detail",
    "search.query",
    "diagnostics.list",
    "mutations.retry_scope",
    "node.set_priority",
    "node.set_tags",
    "node.set_scheduled",
    "node.set_deadline",
    "node.set_effort",
    "node.set_energy",
    "node.edit_body",
    "node.toggle_checklist",
    "command.preview",
  ];
  const harness = await setupFields({ methods });
  const { doc, app } = harness;
  assert.equal(app.state.retryScope, "scope-1");
  assert.ok(harness.client.sent.some((entry) => entry.method === "mutations.retry_scope"));
  const priority = fieldControl(doc, "detail", "priority");
  assert.equal(priority.disabled, false);
  await priority.click();
  await settle();
  const input = fieldEditorInput(doc, "detail", "priority");
  input.value = "high";
  input.emit("change", { target: input });
  await byClass(doc.byId("view"), "exp-field-save")[0].click();
  await settle();
  await settle();
  assert.equal(harness.server.state.field.priority, "A");
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  keydown(doc, doc.byId("view"), "KeyE", { key: "e" });
  await settle();
  assert.match(doc.byId("announcer").textContent, /Title editing is unsupported|node.edit_title/);
  assert.equal(app.state.inlineEditor, null);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
});

test("scheduled and deadline commands are gated by their advertised methods", async () => {
  const base = [
    "system.capabilities",
    "view.query",
    "node.detail",
    "search.query",
    "diagnostics.list",
    "mutations.retry_scope",
    "node.edit_title",
    "node.set_priority",
    "command.preview",
  ];
  const deadlineOnly = await setupFields({ methods: [...base, "node.set_deadline"] });
  const doc = deadlineOnly.doc;
  const view = doc.byId("view");
  assert.equal(fieldControl(doc, "detail", "deadline").disabled, false);
  const scheduled = fieldControl(doc, "detail", "scheduled");
  assert.equal(scheduled.disabled, true);
  assert.ok(allText(view).includes("Unsupported: this service does not provide node.set_scheduled."));
  keydown(doc, view, "KeyS", { key: "S", shiftKey: true });
  await settle();
  assert.equal(deadlineOnly.app.state.fieldEditor, null);
  assert.match(doc.byId("announcer").textContent, /not available/i);
  const direct = limitedCommand("node.schedule", deadlineOnly);
  assert.equal(direct.kind, "unavailable");
  assert.equal(deadlineOnly.app.state.fieldEditor, null);
  assert.equal(countSent(deadlineOnly.client, "command.preview"), 0);
  keydown(doc, view, "KeyD", { key: "D", shiftKey: true });
  await settle();
  assert.equal(deadlineOnly.app.state.fieldEditor.field, "deadline");
  keydown(doc, fieldEditorInput(doc, "detail", "deadline"), "Escape", { key: "Escape" });
  await settle();

  const scheduledOnly = await setupFields({ methods: [...base, "node.set_scheduled"] });
  assert.equal(fieldControl(scheduledOnly.doc, "detail", "scheduled").disabled, false);
  assert.equal(fieldControl(scheduledOnly.doc, "detail", "deadline").disabled, true);
  assert.ok(allText(scheduledOnly.doc.byId("view")).includes("Unsupported: this service does not provide node.set_deadline."));
  keydown(scheduledOnly.doc, scheduledOnly.doc.byId("view"), "KeyS", { key: "S", shiftKey: true });
  await settle();
  assert.equal(scheduledOnly.app.state.fieldEditor.field, "scheduled");
});

test("failed apply resets select value and keeps the submitted draft without a mutation", async () => {
  const failures = [{ method: "node.set_priority", code: -32602, message: "priority refused" }];
  const harness = await setupFields({}, { failures });
  const { doc, app } = harness;
  await fieldControl(doc, "detail", "priority").click();
  await settle();
  const input = fieldEditorInput(doc, "detail", "priority");
  input.value = "high";
  input.emit("change", { target: input });
  await byClass(doc.byId("view"), "exp-field-save")[0].click();
  assert.equal(app.state.fieldEditor.draft, "high");
  input.value = "low";
  input.emit("change", { target: input });
  assert.equal(app.state.fieldEditor.draft, "high");
  assert.equal(input.value, "high");
  await settle();
  await settle();
  assert.equal(harness.server.state.field.priority, "B");
  assert.equal(app.state.fieldEditor.draft, "high");
  assert.equal(input.value, "high");
  assert.equal(app.state.stale, false);
  assert.ok(allText(doc.byId("view")).includes("Save refused: priority refused"));
  app.state.fieldEditor.shouldFocus = true;
  await byClass(doc.byId("view"), "exp-field-save")[0].click();
  await settle();
  await settle();
  assert.equal(harness.server.state.field.priority, "A");
  assert.equal(app.state.fieldEditor, null);
  const applies = harness.client.sent.filter((entry) => entry.method === "node.set_priority");
  assert.equal(applies.length, 2);
  assert.equal(applies[0].params.priority, "high");
  assert.equal(applies[1].params.priority, "high");
});

function limitedCommand(commandId, harness) {
  return harness.app.executeCommand(
    commandId,
    { kind: "nodes", ids: ["task-paged"], activeId: "task-paged", count: 1 },
    { source: "key", args: {} }
  );
}

function paletteCommandRow(doc, text) {
  return allElements(
    doc.byId("palette-listbox"),
    (node) =>
      node &&
      node.classList &&
      node.classList.contains("palette-item") &&
      allText(node).includes(text)
  )[0] || null;
}

async function runPaletteQuery(doc, query) {
  const paletteInput = doc.byId("palette-input");
  paletteInput.value = query;
  paletteInput.emit("input", { target: paletteInput });
  await settle();
  const row = paletteCommandRow(doc, query);
  assert.ok(row, `palette row for ${query}`);
  await row.click();
  await settle();
}

test("palette commands that open a field editor keep focus on the new field input", async () => {
  const harness = await setupFields();
  const { doc, app } = harness;
  const view = doc.byId("view");
  assert.ok(view);
  for (const [query, field] of [
    ["Set energy", "energy"],
    ["Set priority", "priority"],
  ]) {
    keydown(doc, view, "KeyK", { key: "k", metaKey: true });
    await settle();
    assert.equal(app.paletteModel.getState().open, true);
    await runPaletteQuery(doc, query);
    assert.equal(app.state.fieldEditor && app.state.fieldEditor.field, field);
    const input = fieldEditorInput(doc, "detail", field);
    assert.ok(input, `field input for ${field}`);
    assert.ok(doc.activeElement === input, `${query} focus stays on field input`);
    assert.notEqual(doc.activeElement, doc.byId("view-title"));
    assert.equal(app.engine.topLayer().kind, "editor");
    keydown(doc, input, "Escape", { key: "Escape" });
    await settle();
    assert.equal(app.state.fieldEditor, null);
  }
});

test("palette refused command or reload while editing a field keeps focus in the field input", async () => {
  const harness = await setupFields();
  const { doc, app } = harness;
  await fieldControl(doc, "detail", "effort").click();
  await settle();
  let input = fieldEditorInput(doc, "detail", "effort");
  typeInto(doc, input, "1:45");

  keydown(doc, input, "KeyK", { key: "k", metaKey: true });
  await settle();
  assert.equal(app.paletteModel.getState().open, true);
  await runPaletteQuery(doc, "Edit title");
  assert.equal(app.state.fieldEditor.field, "effort");
  assert.equal(doc.activeElement, input);
  assert.equal(input.value, "1:45");
  assert.equal(app.engine.topLayer().kind, "editor");
  assert.match(doc.byId("announcer").textContent, /Finish or cancel the active field edit/);

  // Command-line :reload while the field editor is open refreshes without stealing focus.
  app.executeCommand(
    "commandLine.open",
    { kind: "app", ids: [], count: 1 },
    { source: "key", args: {} }
  );
  await settle();
  const paletteInput = doc.byId("palette-input");
  assert.ok(doc.activeElement === paletteInput);
  paletteInput.value = ":reload";
  paletteInput.emit("input", { target: paletteInput });
  await settle();
  keydown(doc, paletteInput, "Enter", { key: "Enter" });
  for (let index = 0; index < 30 && app.state.reloading; index += 1) await settle();
  await settle();
  await settle();
  assert.equal(app.state.fieldEditor && app.state.fieldEditor.field, "effort");
  input = fieldEditorInput(doc, "detail", "effort");
  assert.ok(input);
  assert.equal(input.value, "1:45");
  assert.ok(doc.activeElement === input, "reload keeps focus in the field input");
  assert.notEqual(doc.activeElement, doc.byId("view-title"));
  assert.equal(app.engine.topLayer().kind, "editor");
});

test("title retry-scope refusal names retry_scope and combined editing labels include fields", async () => {
  const harness = await setupFields();
  const { doc, app } = harness;
  assert.match(doc.byId("vault-label").textContent, /title editing/);
  assert.match(doc.byId("vault-label").textContent, /field editing/);
  assert.match(doc.byId("new-task").getAttribute("title"), /title editing and field editing/);

  const methods = [
    "system.capabilities",
    "view.query",
    "node.detail",
    "search.query",
    "diagnostics.list",
    "node.edit_title",
    "command.preview",
  ];
  const missingRetry = await setupFields({ methods });
  missingRetry.app.executeCommand(
    "node.edit_title",
    { kind: "nodes", ids: ["task-paged"], activeId: "task-paged", count: 1 },
    { source: "key", args: {} }
  );
  await settle();
  assert.match(
    missingRetry.doc.byId("announcer").textContent,
    /retry_scope/
  );
  assert.equal(
    missingRetry.doc.byId("announcer").textContent.includes(
      "does not provide node.edit_title"
    ),
    false
  );
  assert.equal(missingRetry.app.state.inlineEditor, null);
  assert.equal(countSent(missingRetry.client, "node.edit_title"), 0);
});

test("pending writes block field, checklist and title edits with named reasons and zero RPCs", async () => {
  const harness = await setupFields();
  const { doc, app, client } = harness;
  const view = doc.byId("view");
  const target = {
    kind: "nodes",
    ids: ["task-paged"],
    activeId: "task-paged",
    count: 1,
  };
  const flags = [
    ["boardPending", { id: "other", method: "node.set_workflow_state" }, /board move/, true],
    ["structurePending", true, /structure edit/, true],
    ["treePending", { id: "other" }, /subtree edit/, true],
    ["bulkPending", { ids: ["task-paged"] }, /active bulk action/, true],
    ["composer", { open: true, pending: true }, /active capture/, true],
    ["composer", { open: true }, /active capture/, true],
    ["commandFeedback", { phase: "pending" }, /current save/, false],
  ];
  for (const [key, value, pattern, checkTitle] of flags) {
    const previous = app.state[key];
    app.state[key] = value;
    const previews = countSent(client, "command.preview");
    const applies =
      countSent(client, "node.set_priority") +
      countSent(client, "node.toggle_checklist") +
      countSent(client, "node.edit_title");

    app.executeCommand("node.set_priority", target, { source: "key", args: {} });
    await settle();
    assert.match(doc.byId("announcer").textContent, pattern, `field ${key}`);
    assert.equal(app.state.fieldEditor, null, `field ${key}`);

    const check = checklistButton(doc, "detail", 120);
    assert.ok(check, `checklist ${key}`);
    await check.click();
    await settle();
    assert.match(doc.byId("announcer").textContent, pattern, `checklist ${key}`);

    if (checkTitle) {
      app.executeCommand("node.edit_title", target, { source: "key", args: {} });
      await settle();
      assert.match(doc.byId("announcer").textContent, pattern, `title ${key}`);
      assert.equal(app.state.inlineEditor, null, `title ${key}`);
    }
    assert.equal(countSent(client, "command.preview"), previews, `${key} preview`);
    assert.equal(
      countSent(client, "node.set_priority") +
        countSent(client, "node.toggle_checklist") +
        countSent(client, "node.edit_title"),
      applies,
      `${key} apply`
    );
    app.state[key] = previous;
  }

  app.state.fieldFeedback.set("probe", { pending: true });
  app.executeCommand("node.set_priority", target, { source: "key", args: {} });
  await settle();
  assert.match(doc.byId("announcer").textContent, /Wait for the current field save to finish/);
  const fieldSaveCheck = checklistButton(doc, "detail", 120);
  await fieldSaveCheck.click();
  await settle();
  assert.match(doc.byId("announcer").textContent, /Save in progress; wait for the result before saving\./);
  app.state.fieldFeedback.clear();

  const bulkPrevious = app.state.bulkPending;
  app.state.bulkPending = { ids: ["task-paged"] };
  await app.reloadCurrentRoute();
  await settle();
  const blockedField = fieldControl(doc, "detail", "priority");
  assert.ok(blockedField);
  assert.equal(blockedField.disabled, true);
  const blockedCheck = checklistButton(doc, "detail", 120);
  assert.ok(blockedCheck);
  assert.equal(blockedCheck.disabled, true);
  assert.match(allText(view), /Wait for the active bulk action to finish before editing/);
  app.state.bulkPending = bulkPrevious;
  assert.equal(countSent(client, "command.preview"), 0);
  assert.equal(harness.server.state.writes, 0);
});
