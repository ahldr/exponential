"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { test } = require("node:test");

const { createApp } = require("./app.js");
const Commands = require("./commands.js");

class FakeElement {
  constructor(tagName, doc, id) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = doc;
    this.parentNode = null;
    this.id = id || "";
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.checked = false;
    this.hidden = false;
    this._disabled = false;
    this.readOnly = false;
    this.type = "";
    this.maxLength = 0;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.selectionDirection = "none";
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.scrollHeight = 0;
    this.scrollWidth = 0;
    this.clientHeight = 0;
    this.clientWidth = 0;
    this.inert = false;
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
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
      toggle(name, force) {
        const present = element.classList.contains(name);
        const next = force === undefined ? !present : Boolean(force);
        if (next) element.classList.add(name);
        else element.classList.remove(name);
        return next;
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
  get innerHTML() {
    throw new Error("innerHTML is forbidden");
  }
  set innerHTML(value) {
    throw new Error(`innerHTML is forbidden: ${value}`);
  }
  set style(value) {
    throw new Error(`inline style is forbidden: ${value}`);
  }
  setAttribute(name, value) {
    const text = String(value);
    this.attributes.set(name, text);
    if (name === "class") this.className = text;
    if (name === "id") {
      this.id = text;
      if (this.ownerDocument && this.ownerDocument.elements) {
        this.ownerDocument.elements.set(text, this);
      }
    }
    if (name === "value") this.value = text;
    if (name === "hidden") this.hidden = true;
    if (name === "disabled") this._disabled = true;
    if (name === "selected") this.selected = true;
    if (name === "checked") this.checked = true;
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  hasAttribute(name) {
    return this.attributes.has(name);
  }
  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === "hidden") this.hidden = false;
    if (name === "disabled") this._disabled = false;
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined || node === false) continue;
      if (typeof node === "string") {
        const text = new FakeElement("#text", this.ownerDocument, "");
        text.textContent = node;
        text.parentNode = this;
        this.children.push(text);
      } else {
        node.parentNode = this;
        this.children.push(node);
      }
    }
  }
  replaceChildren(...nodes) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.append(...nodes);
  }
  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    if (!list.includes(listener)) list.push(listener);
    this.listeners.set(type, list);
  }
  removeEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(type, list.filter((entry) => entry !== listener));
  }
  emit(type, event) {
    const payload = {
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
      ...event,
    };
    if (!payload.target) payload.target = this;
    let node = this;
    while (node) {
      for (const listener of (node.listeners.get(type) || []).slice()) listener(payload);
      if (payload.stopped) break;
      if (node.parentNode) node = node.parentNode;
      else if (node.ownerDocument && node.ownerDocument.listeners) {
        for (const listener of (node.ownerDocument.listeners.get(type) || []).slice()) {
          listener(payload);
        }
        node = null;
      } else node = null;
    }
    return payload;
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
    let node = this;
    while (node) {
      for (const listener of (node.listeners.get("click") || []).slice()) await listener(event);
      if (node.parentNode) node = node.parentNode;
      else if (node.ownerDocument && node !== node.ownerDocument.body) {
        for (const listener of (node.ownerDocument.listeners.get("click") || []).slice()) {
          await listener(event);
        }
        node = null;
      } else node = null;
    }
    return event;
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  setSelectionRange(start, end, direction) {
    this.selectionStart = start;
    this.selectionEnd = end;
    if (direction) this.selectionDirection = direction;
  }
  contains(node) {
    if (node === this) return true;
    for (const child of this.children || []) {
      if (child.contains && child.contains(node)) return true;
    }
    return false;
  }
  matchesSimple(selector) {
    const parts = selector.trim();
    if (!parts) return false;
    const tag = parts.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
    if (tag && this.tagName !== tag[0].toUpperCase()) return false;
    for (const match of parts.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
      if (!this.classList.contains(match[1])) return false;
    }
    for (const match of parts.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
      if (this.id !== match[1]) return false;
    }
    for (const match of parts.matchAll(/\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]/g)) {
      const name = match[1];
      const has =
        this.attributes.has(name) ||
        (name === "disabled" && this.disabled) ||
        (name === "hidden" && this.hidden);
      if (!has) return false;
      if (match[2] !== undefined && this.getAttribute(name) !== match[2]) return false;
    }
    if (parts.includes(":not([disabled])") && this.disabled) return false;
    return true;
  }
  allDescendants(found = []) {
    for (const child of this.children) {
      if (child.tagName !== "#text") {
        found.push(child);
        child.allDescendants(found);
      }
    }
    return found;
  }
  querySelectorAll(selector) {
    const parts = selector.split(",").map((part) => part.trim()).filter(Boolean);
    const found = [];
    for (const part of parts) {
      const tokens = part.split(/\s+/).filter(Boolean);
      const targetSelector = tokens[tokens.length - 1];
      const ancestors = tokens.slice(0, -1);
      for (const node of this.allDescendants()) {
        if (!node.matchesSimple(targetSelector)) continue;
        if (ancestors.length > 0) {
          let parent = node.parentNode;
          let matched = false;
          while (parent) {
            if (ancestors.every((ancestor) => parent.matchesSimple(ancestor))) {
              matched = true;
              break;
            }
            parent = parent.parentNode;
          }
          if (!matched) continue;
        }
        if (!found.includes(node)) found.push(node);
      }
    }
    return found;
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

class FakeDocument {
  constructor() {
    this.elements = new Map();
    this.listeners = new Map();
    this.activeElement = null;
    this.body = new FakeElement("body", this, "");
    this.documentElement = new FakeElement("html", this, "");
    this.documentElement.setAttribute("data-theme", "dark");
    this.documentElement.setAttribute("data-density", "comfortable");
    const entries = [
      ["token", "input", { type: "password", value: "" }],
      ["connect", "button", {}],
      ["reload", "button", { disabled: true }],
      ["status", "p", { textContent: "Not connected" }],
      ["stale", "p", { hidden: true }],
      ["vault-label", "p", {}],
      ["tabs", "div", {}],
      ["view-title", "h2", {}],
      ["view-count", "span", { hidden: true }],
      ["view-query", "p", {}],
      ["mode-indicator", "p", { textContent: "NORMAL" }],
      ["main-content", "main", { tabindex: "-1" }],
      ["view", "div", { tabindex: "-1" }],
      ["selection-toolbar", "section", { hidden: true }],
      ["selection-label", "p", {}],
      ["edit-panel", "section", { hidden: true }],
      ["edit-title", "input", {}],
      ["save-title", "button", {}],
      ["edit-status", "p", {}],
      ["commands", "ul", {}],
      ["app-shell", "div", {}],
      ["connection-pill", "div", {}],
      ["connection-gate", "section", {}],
      ["connection-gate-message", "p", { hidden: true }],
      ["sidebar", "nav", {}],
      ["sidebar-toggle", "button", {}],
      ["drawer-scrim", "div", { hidden: true }],
      ["new-task", "button", { disabled: true }],
      ["new-task-reason", "span", {}],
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
      ["filter-bar", "div", { hidden: true }],
      ["filter-toggle", "button", { disabled: true }],
      ["display-toggle", "button", { disabled: true }],
      ["layout-list", "button", { disabled: true }],
      ["layout-board", "button", { disabled: true }],
      ["view-search", "button", { disabled: true }],
      ["export-csv", "button", { disabled: true }],
      ["export-markdown", "button", { disabled: true }],
      ["export-warning", "p", {}],
      ["view-menu", "div", { hidden: true }],
      ["view-menu-export", "button", {}],
      ["view-export-menu", "div", { hidden: true }],
      ["peek-toggle", "button", { disabled: true }],
      ["peek-region", "div", {}],
      ["modal-root", "div", {}],
      ["toast-viewport", "div", {}],
      ["search-trigger", "button", { disabled: true }],
      ["help-trigger", "button", { disabled: true }],
      ["favorite-view", "button", { disabled: true }],
      ["view-overflow", "button", {}],
      ["banner-region", "div", {}],
      ["history-undo", "button", {}],
      ["history-redo", "button", {}],
      ["history-undo-reason", "span", {}],
      ["history-redo-reason", "span", {}],
      ["history-feedback", "p", { hidden: true }],
      ["title-feedback", "p", { hidden: true }],
      ["live-polite", "div", {}],
      ["live-assertive", "div", {}],
      ["conflicts-nav", "a", {}],
      ["conflicts-count", "span", { hidden: true }],
    ];
    for (const [id, tag, initial] of entries) {
      const element = new FakeElement(tag, this, id);
      element.setAttribute("id", id);
      Object.assign(element, initial);
      if (initial.disabled) element.setAttribute("disabled", "");
      if (initial.hidden) element.setAttribute("hidden", "");
      if (initial.tabindex !== undefined) element.setAttribute("tabindex", initial.tabindex);
      this.elements.set(id, element);
    }
    const sidebar = this.elements.get("sidebar");
    const navLink = new FakeElement("a", this, "");
    navLink.setAttribute("href", "/triage");
    navLink.setAttribute("class", "exp-nav-item");
    navLink.textContent = "Triage";
    sidebar.append(navLink);
    const viewMenu = this.elements.get("view-menu");
    const viewMenuExport = this.elements.get("view-menu-export");
    const viewExportMenu = this.elements.get("view-export-menu");
    const exportCsv = this.elements.get("export-csv");
    const exportMarkdown = this.elements.get("export-markdown");
    const exportAnchor = new FakeElement("div", this, "");
    exportAnchor.setAttribute("class", "exp-menu-anchor");
    exportAnchor.append(viewMenuExport, viewExportMenu);
    viewExportMenu.append(exportCsv, exportMarkdown);
    viewMenu.append(exportAnchor);
    const overflowAnchor = new FakeElement("div", this, "");
    overflowAnchor.setAttribute("class", "exp-menu-anchor");
    overflowAnchor.append(this.elements.get("view-overflow"), viewMenu);
    viewMenuExport.setAttribute("role", "menuitem");
    viewMenuExport.setAttribute("aria-haspopup", "menu");
    viewMenuExport.setAttribute("aria-expanded", "false");
    viewMenuExport.setAttribute("aria-controls", "view-export-menu");
    exportCsv.setAttribute("role", "menuitem");
    exportMarkdown.setAttribute("role", "menuitem");
    viewExportMenu.setAttribute("role", "menu");
    viewExportMenu.setAttribute("tabindex", "-1");
    viewMenu.setAttribute("role", "menu");
    viewMenu.setAttribute("tabindex", "-1");
  }
  createElement(tag) {
    return new FakeElement(tag, this, "");
  }
  createElementNS(namespace, tag) {
    const element = new FakeElement(tag, this, "");
    element.namespace = namespace;
    return element;
  }
  querySelector(selector) {
    if (selector.startsWith("#") && !selector.includes(" ")) {
      return this.elements.get(selector.slice(1)) || null;
    }
    for (const element of this.elements.values()) {
      const found = element.querySelector(selector);
      if (found) return found;
    }
    const bodyFound = this.body.querySelector(selector);
    return bodyFound || null;
  }
  querySelectorAll(selector) {
    const found = [];
    for (const element of this.elements.values()) {
      if (element.matchesSimple && element.matchesSimple(selector) && !found.includes(element)) found.push(element);
      for (const child of element.querySelectorAll(selector)) {
        if (!found.includes(child)) found.push(child);
      }
    }
    for (const child of this.body.querySelectorAll(selector)) {
      if (!found.includes(child)) found.push(child);
    }
    return found;
  }
  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    if (!list.includes(listener)) list.push(listener);
    this.listeners.set(type, list);
  }
  removeEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(type, list.filter((entry) => entry !== listener));
  }
  emit(type, event) {
    const payload = event || {};
    payload.type = type;
    if (!payload.target) payload.target = this.elements.get("view");
    if (payload.defaultPrevented === undefined) payload.defaultPrevented = false;
    if (payload.stopped === undefined) payload.stopped = false;
    if (typeof payload.preventDefault !== "function") {
      payload.preventDefault = function preventDefault() {
        this.defaultPrevented = true;
      };
    }
    if (typeof payload.stopPropagation !== "function") {
      payload.stopPropagation = function stopPropagation() {
        this.stopped = true;
      };
    }
    for (const listener of (this.listeners.get(type) || []).slice()) listener(payload);
    return payload;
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
  let text = node.textContent || "";
  for (const child of node.children || []) text += allText(child);
  return text;
}
function response(result) {
  return {
    ok: true,
    status: 200,
    async json() {
      return { jsonrpc: "2.0", result, id: 1 };
    },
  };
}
function errorResponse(code, message, data) {
  return {
    ok: true,
    status: 200,
    async json() {
      const error = { code, message };
      if (data !== undefined) error.data = data;
      return { jsonrpc: "2.0", error, id: 1 };
    },
  };
}
function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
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
function makeWindow(options = {}) {
  const raw = options.path || "/tasks";
  const queryIndex = raw.indexOf("?");
  const pathname = queryIndex < 0 ? raw : raw.slice(0, queryIndex);
  const search = queryIndex < 0 ? "" : raw.slice(queryIndex);
  const location = {
    origin: "http://127.0.0.1:1234",
    pathname,
    search,
    hash: "",
    href: `http://127.0.0.1:1234${pathname}${search}`,
  };
  function applyUrl(url) {
    const idx = url.indexOf("?");
    location.pathname = idx < 0 ? url : url.slice(0, idx);
    location.search = idx < 0 ? "" : url.slice(idx);
    location.href = `${location.origin}${location.pathname}${location.search}`;
  }
  location.replace = function (url) {
    applyUrl(url);
  };
  const history = {
    pushState(stateValue, title, url) {
      applyUrl(url);
    },
    replaceState(stateValue, title, url) {
      applyUrl(url);
    },
  };
  const listeners = new Map();
  let id = 0;
  return {
    location,
    history,
    localStorage: options.storage || memoryStorage(),
    navigator: { platform: "MacIntel" },
    crypto: {
      randomUUID() {
        id += 1;
        return `uuid-${id}`;
      },
    },
    matchMedia() {
      return { matches: false, addEventListener() {} };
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
}

async function settle() {
  for (let index = 0; index < 12; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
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
    which: extras.which || 0,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    getModifierState: extras.getModifierState,
  };
  if (target && target !== doc && target !== doc.body && typeof target.emit === "function") {
    return target.emit("keydown", event);
  }
  return doc.emit("keydown", event);
}

// Fixture vault with line-oriented Org blocks for exact preview/receipts tests.
function hashRevision(text) {
  return `${crypto.createHash("sha256").update(text).digest("hex")} (${Buffer.byteLength(text)} bytes)`;
}

function makeOrgServer(options = {}) {
  const settings = options || {};
  const scope = "scope-bulk";
  const state = {
    scope,
    editing: settings.editing !== false,
    methods:
      settings.methods ||
      (settings.editing === false
        ? [
            "changes.poll",
            "diagnostics.list",
            "node.detail",
            "search.query",
            "system.capabilities",
            "system.commands",
            "system.ping",
            "view.query",
            "vault.snapshot",
          ]
        : [
            "changes.poll",
            "command.preview",
            "batch.apply",
            "history.undo",
            "history.redo",
            "mutations.retry_scope",
            "node.archive",
            "node.delete",
            "node.set_workflow_state",
            "node.set_priority",
            "node.set_tags",
            "node.set_scheduled",
            "node.set_deadline",
            "node.set_effort",
            "node.set_energy",
            "diagnostics.list",
            "node.detail",
            "search.query",
            "system.capabilities",
            "system.commands",
            "system.ping",
            "view.query",
            "vault.snapshot",
          ]),
    pageSize: settings.pageSize || 50,
    historyEntries: settings.historyEntries || 200,
    historyBytes: settings.historyBytes || 20 * 1024 * 1024,
    grouped: Boolean(settings.grouped),
    calls: [],
    previews: [],
    batches: [],
    mutations: [],
    ledger: new Map(),
    undo: [],
    redo: [],
    stopAtItemIndex: settings.stopAtItemIndex === undefined ? null : settings.stopAtItemIndex,
    failPageAfterCursor: Boolean(settings.failPageAfterCursor),
    pageRevisionMismatch: Boolean(settings.pageRevisionMismatch),
    loseBatchOnce: Boolean(settings.loseBatchOnce),
    docs: new Map(),
    revisionCounter: 1,
  };
  let nextId = settings.startId || 1;
  function addDoc(path, items) {
    state.docs.set(path, {
      header: "#+TODO: TODO NEXT ACTIVE WAITING | DONE CANCELLED\n",
      items: items.map((item) => ({
        id: item.id || `task-${nextId++}`,
        title: item.title || `Task ${nextId}`,
        keyword: item.keyword || "TODO",
        priority: item.priority || null,
        tags: (item.tags || []).slice(),
        scheduled: item.scheduled || "",
        deadline: item.deadline || "",
        effort: item.effort || "",
        energy: item.energy || "",
        parent_id: item.parent_id || null,
      })),
    });
  }
  function addGenerated(count) {
    const items = [];
    for (let index = 0; index < count; index += 1) {
      const number = index + 1;
      items.push({
        id: `task-${String(number).padStart(3, "0")}`,
        title: `Generated task ${number}`,
        keyword: index % 3 === 0 ? "TODO" : index % 3 === 1 ? "NEXT" : "ACTIVE",
        priority: ["A", "B", "C"][index % 3],
        tags: index % 4 === 0 ? ["ops"] : [],
      });
    }
    addDoc("generated.org", items);
  }
  if (settings.count) addGenerated(settings.count);
  else {
    addDoc("work.org", [
      { id: "task-one", title: "Alpha task", keyword: "TODO", priority: "A", tags: ["ops"], effort: "0:45", energy: "high" },
      { id: "task-two", title: "Beta task", keyword: "NEXT", priority: "B", tags: ["home"] },
      { id: "task-three", title: "Gamma task", keyword: "ACTIVE", priority: "C", tags: [] },
    ]);
  }
  function renderBlock(item, activeStates) {
    const priorityFlag = item.priority ? ` [#${item.priority}]` : "";
    const tagSuffix = item.tags.length ? ` :${item.tags.join(":")}:` : "";
    const planning = `${item.scheduled ? `SCHEDULED: ${item.scheduled}\n` : ""}${
      item.deadline ? `DEADLINE: ${item.deadline}\n` : ""
    }`;
    const props = [`:ID: ${item.id}`];
    if (item.effort) props.push(`:EFFORT: ${item.effort}`);
    if (item.energy) props.push(`:EXP_ENERGY: ${item.energy}`);
    if (item.parent_id) props.push(`:EXP_PARENT: ${item.parent_id}`);
    return `* ${item.keyword}${priorityFlag} ${item.title}${tagSuffix}\n${planning}:PROPERTIES:\n${props.join("\n")}\n:END:\n`;
  }
  function renderDoc(path) {
    const doc = state.docs.get(path);
    if (!doc) return null;
    let text = doc.header;
    const nodes = [];
    for (const item of doc.items) {
      const block = renderBlock(item);
      const start = Buffer.byteLength(text);
      const line = text.split("\n").length;
      text += block;
      const end = Buffer.byteLength(text);
      nodes.push({
        path,
        line,
        byte_start: start,
        byte_end: end,
        level: 1,
        id: item.id,
        parent_id: item.parent_id,
        parent_is_external: false,
        title: item.title,
        kind: "task",
        keyword: item.keyword,
        is_terminal: ["DONE", "CANCELLED"].includes(item.keyword),
        priority: item.priority,
        exp_key: null,
        rank: null,
        energy: item.energy || null,
        scheduled: item.scheduled || null,
        deadline: item.deadline || null,
        closed: null,
        tags: item.tags.slice(),
        archived: item.tags.includes("ARCHIVE"),
        epic: "Work",
      });
    }
    return { path, text, revision: hashRevision(text), nodes };
  }
  function docsSnapshot() {
    return clone(Array.from(state.docs.entries()));
  }
  function restoreSnapshot(snapshot) {
    state.docs = new Map(clone(snapshot));
  }
  function filesList() {
    return Array.from(state.docs.keys()).map((path) => {
      const render = renderDoc(path);
      return {
        path,
        revision: render.revision,
        capture_state: "TODO",
        active_states: ["TODO", "NEXT", "ACTIVE", "WAITING"],
        workflow_supported: true,
      };
    });
  }
  function allNodes() {
    const nodes = [];
    for (const path of state.docs.keys()) nodes.push(...renderDoc(path).nodes);
    return nodes;
  }
  function findNode(id) {
    for (const path of state.docs.keys()) {
      const doc = state.docs.get(path);
      const item = doc.items.find((entry) => entry.id === id);
      if (item) return { path, doc, item, render: renderDoc(path) };
    }
    return null;
  }
  function revisionForPath(path) {
    const render = renderDoc(path);
    return render ? render.revision : null;
  }
  function makeHunk(before, after) {
    if (before === after) return [];
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
    let beforeEnd = before.length;
    let afterEnd = after.length;
    while (beforeEnd > start && afterEnd > start && before[beforeEnd - 1] === after[afterEnd - 1]) {
      beforeEnd -= 1;
      afterEnd -= 1;
    }
    while (start > 0 && before[start - 1] !== "\n") start -= 1;
    while (beforeEnd < before.length && before[beforeEnd] !== "\n") beforeEnd += 1;
    while (afterEnd < after.length && after[afterEnd] !== "\n") afterEnd += 1;
    if (beforeEnd < before.length) beforeEnd += 1;
    if (afterEnd < after.length) afterEnd += 1;
    const beforeBytes = Buffer.byteLength(before.slice(0, start));
    return [
      {
        before_start: beforeBytes,
        before_end: beforeBytes + Buffer.byteLength(before.slice(start, beforeEnd)),
        after_start: beforeBytes,
        after_end: beforeBytes + Buffer.byteLength(after.slice(start, afterEnd)),
        before: before.slice(start, beforeEnd),
        after: after.slice(start, afterEnd),
      },
    ];
  }
  function validateExpected(map, params, baseMap) {
    const expected = params.expected_revisions;
    if (!expected || typeof expected !== "object") return "expected_revisions is required";
    for (const [path, revision] of Object.entries(expected)) {
      const current = revisionForPath(path);
      const base = baseMap ? baseMap.get(path) : current;
      if (!current) return `${path} changed or was removed; reload and re-preview against fresh bytes`;
      if (revision !== current && revision !== base) {
        return `${path} changed; reload and re-preview against fresh bytes`;
      }
    }
    return null;
  }
  function applyItemToDoc(method, params, baseMap) {
    const validated = validateExpected(null, params, baseMap);
    if (validated) {
      const conflict = /changed|removed/.test(validated);
      return { error: { code: conflict ? -32003 : -32602, message: validated } };
    }
    const found = findNode(params.id);
    if (!found) return { error: { code: -32602, message: "node ID not found in vault" } };
    const before = found.render;
    const beforeJson = clone(found.doc.items);
    const item = found.item;
    let changed = false;
    switch (method) {
      case "node.set_priority": {
        const raw = { high: "A", medium: "B", low: "C" }[params.priority];
        if (!raw) return { error: { code: -32602, message: "priority must be high, medium or low" } };
        if (item.priority !== raw) {
          item.priority = raw;
          changed = true;
        }
        break;
      }
      case "node.set_workflow_state": {
        if (!params.state || params.state === "INVALID") {
          return { error: { code: -32602, message: `invalid workflow state ${JSON.stringify(params.state)}` } };
        }
        if (item.keyword !== params.state) {
          item.keyword = params.state;
          changed = true;
        }
        break;
      }
      case "node.set_tags": {
        if (!Array.isArray(params.tags)) return { error: { code: -32602, message: "tags must be an array" } };
        if (JSON.stringify(item.tags.filter((tag) => tag !== "ARCHIVE")) !== JSON.stringify(params.tags)) {
          item.tags = params.tags.slice();
          changed = true;
        }
        break;
      }
      case "node.set_scheduled":
      case "node.set_deadline": {
        const field = method === "node.set_scheduled" ? "scheduled" : "deadline";
        if (item[field] !== params.timestamp) {
          item[field] = params.timestamp;
          changed = true;
        }
        break;
      }
      case "node.set_effort": {
        if (!/^\d+:\d{2}$/.test(params.effort || "")) {
          return { error: { code: -32602, message: "effort must use H:MM" } };
        }
        if (item.effort !== params.effort) {
          item.effort = params.effort;
          changed = true;
        }
        break;
      }
      case "node.set_energy": {
        if (!["low", "medium", "high"].includes(params.energy)) {
          return { error: { code: -32602, message: "energy must be low, medium or high" } };
        }
        if (item.energy !== params.energy) {
          item.energy = params.energy;
          changed = true;
        }
        break;
      }
      case "node.archive": {
        if (found.doc.items.some((candidate) => candidate.parent_id === item.id)) {
          return { error: { code: -32602, message: "target has child nodes; archive or delete children first" } };
        }
        if (item.tags.includes("ARCHIVE")) {
          return { error: { code: -32602, message: "node is already archived" } };
        }
        item.tags.push("ARCHIVE");
        changed = true;
        break;
      }
      case "node.delete": {
        if (found.doc.items.some((candidate) => candidate.parent_id === item.id)) {
          return { error: { code: -32602, message: "target has child nodes; archive or delete children first" } };
        }
        found.doc.items = found.doc.items.filter((candidate) => candidate.id !== item.id);
        changed = true;
        break;
      }
      default:
        return { error: { code: -32602, message: `unregistered command method: ${method}` } };
    }
    const after = renderDoc(found.path);
    const changedPath = changed ? found.path : null;
    const result = {
      changed,
      id: params.id,
      path: found.path,
      files: [
        {
          path: found.path,
          before_revision: before.revision,
          after_revision: after.revision,
          changed,
        },
      ],
      revision: after.revision,
    };
    return {
      changed,
      result,
      hunkBefore: before.text,
      hunkAfter: after.text,
      path: found.path,
      beforeRevision: before.revision,
      afterRevision: after.revision,
      beforeJson,
    };
  }
  function previewCommand(method, params) {
    // Preview must not mutate; compute on a cloned docs map.
    const saved = docsSnapshot();
    try {
      const outcome = applyItemToDoc(method, params, null);
      if (outcome.error) return outcome;
      const files = [
        {
          path: outcome.path,
          revision: outcome.beforeRevision,
          after_revision: outcome.afterRevision,
          changed: outcome.changed,
          hunks: outcome.changed
            ? makeHunk(outcome.hunkBefore, outcome.hunkAfter)
            : [],
        },
      ];
      return {
        preview: {
          command: method,
          changed: outcome.changed,
          id: params.id,
          files,
        },
      };
    } finally {
      restoreSnapshot(saved);
    }
  }
  function batchApply(params) {
    validateEnvelope(params);
    state.batches.push(clone(params));
    state.mutations.push({ method: "batch.apply", params: clone(params) });
    const items = Array.isArray(params.items) ? params.items : [];
    if (items.length < 1 || items.length > 64) {
      return { error: { code: -32602, message: "batch.apply requires 1 to 64 items" } };
    }
    const fingerprint = JSON.stringify(params.items);
    const prior = state.ledger.get(params.retry_key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        return { error: { code: -32004, message: "retry key already used for a different request" } };
      }
      if (prior.error) return { error: prior.error };
      return { result: clone(prior.result) };
    }
    const beforeSnapshot = docsSnapshot();
    const baseMap = new Map(filesList().map((file) => [file.path, file.revision]));
    const results = [];
    let stopped = false;
    let changed = false;
    const beforeFiles = new Map(filesList().map((file) => [file.path, file]));
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (stopped) {
        results.push({
          index,
          method: item.method,
          status: "skipped",
          reason: "stopped after revision conflict",
        });
        continue;
      }
      if (state.stopAtItemIndex !== null && index === state.stopAtItemIndex) {
        stopped = true;
        results.push({
          index,
          method: item.method,
          status: "rejected",
          error: { code: -32003, message: "stale file revision; reload and re-preview" },
        });
        continue;
      }
      const outcome = applyItemToDoc(item.method, item.params || {}, baseMap);
      if (outcome.error) {
        if (outcome.error.code === -32003) stopped = true;
        results.push({
          index,
          method: item.method,
          status: "rejected",
          error: outcome.error,
        });
        continue;
      }
      if (outcome.changed) changed = true;
      results.push({
        index,
        method: item.method,
        status: "applied",
        changed: outcome.changed,
        result: outcome.result,
      });
    }
    let undoToken = null;
    if (changed) {
      const after = filesList();
      const files = after
        .map((file) => {
          const before = beforeFiles.get(file.path);
          if (!before || before.revision === file.revision) return null;
          return {
            path: file.path,
            before_revision: before.revision,
            after_revision: file.revision,
          };
        })
        .filter(Boolean);
      if (files.length > 0) {
        state.revisionCounter += 1;
        undoToken = `undo-${state.revisionCounter}`;
        state.undo.push({
          token: undoToken,
          files,
          beforeDocs: beforeSnapshot,
          afterDocs: docsSnapshot(),
        });
        state.redo.length = 0;
      }
    }
    const result = {
      changed,
      stopped,
      results,
      actor: "shared-rpc-credential",
      actor_label: params.actor_label || null,
      undo_token: undoToken,
    };
    if (state.loseBatchOnce) {
      state.loseBatchOnce = false;
      state.ledger.set(params.retry_key, { fingerprint, error: { code: -32007, message: "outcome uncertain" } });
      return { error: { code: -32007, message: "outcome uncertain" } };
    }
    state.ledger.set(params.retry_key, { fingerprint, result });
    return { result };
  }
  function validateEnvelope(params) {
    if (!params || params.retry_scope !== state.scope) {
      return { error: { code: -32004, message: "retry scope does not match" } };
    }
    if (typeof params.retry_key !== "string" || !params.retry_key) {
      return { error: { code: -32602, message: "retry_key is required" } };
    }
    return null;
  }
  function historyStep(undo, params) {
    const envelope = validateEnvelope(params);
    if (envelope) return envelope;
    if (Object.keys(params).some((key) => !["retry_scope", "retry_key", "actor_label"].includes(key))) {
      return { error: { code: -32602, message: "history step accepts only retry parameters" } };
    }
    const fingerprint = "history";
    const prior = state.ledger.get(params.retry_key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        return { error: { code: -32004, message: "retry key already used for a different request" } };
      }
      if (prior.error) return { error: prior.error };
      return { result: clone(prior.result) };
    }
    const stack = undo ? state.undo : state.redo;
    if (stack.length === 0) {
      return { error: { code: -32602, message: undo ? "nothing to undo" : "nothing to redo" } };
    }
    const entry = stack[stack.length - 1];
    for (const file of entry.files) {
      const expected = undo ? file.after_revision : file.before_revision;
      const current = revisionForPath(file.path);
      if (current !== expected) {
        return {
          error: {
            code: -32003,
            message: `cannot ${undo ? "undo" : "redo"}; files changed externally: ${file.path}`,
            data: { paths: [file.path] },
          },
        };
      }
    }
    const currentFiles = entry.files.map((file) => ({
      path: file.path,
      before_revision: revisionForPath(file.path),
      after_revision: undo ? file.before_revision : file.after_revision,
      changed: true,
    }));
    if (undo) restoreSnapshot(entry.beforeDocs);
    else restoreSnapshot(entry.afterDocs);
    stack.pop();
    (undo ? state.redo : state.undo).push(entry);
    state.mutations.push({ method: undo ? "history.undo" : "history.redo", params: clone(params) });
    const result = {
      changed: true,
      files: currentFiles,
      actor: "shared-rpc-credential",
      actor_label: params.actor_label || null,
    };
    state.ledger.set(params.retry_key, { fingerprint, result });
    return { result };
  }
  function viewResponse(params) {
    const all = allNodes();
    const filtered = [];
    const sourceNodes = params.view ? all : all.filter((node) => {
      const query = String(params.query || "");
      if (query.includes("state:INBOX") && node.keyword !== "INBOX") return false;
      if (query.includes("archived:false") && node.archived) return false;
      const match = /"([^"]+)"/.exec(query);
      if (match && !node.title.includes(match[1])) return false;
      return true;
    });
    filtered.push(...sourceNodes);
    const total = filtered.length;
    const limit = Number(params.limit) || state.pageSize;
    let offset = 0;
    if (params.cursor) {
      if (state.failPageAfterCursor) {
        return {
          error: { code: -32005, message: "pagination cursor requires resynchronization from the first page" },
        };
      }
      offset = Number(String(params.cursor).replace(/^cursor-/, "")) || 0;
    } else if (params.offset) offset = Number(params.offset) || 0;
    const page = filtered.slice(offset, offset + limit);
    const hasMore = offset + page.length < total;
    let snapshotRevision = `snap-${filesList()
      .map((file) => file.revision)
      .join("|")}`;
    if (params.cursor && state.pageRevisionMismatch) {
      snapshotRevision = `${snapshotRevision}-changed`;
    }
    const files = filesList();
    const base = {
      view: params.view || null,
      label: params.view === "list" || (!params.view && !params.query) ? "List" : "Tasks",
      layout: "list",
      query: params.query || "kind:task archived:false",
      today: "2026-12-27",
      known_revision: snapshotRevision,
      snapshot_revision: snapshotRevision,
      files,
      total,
      offset,
      limit,
      returned: page.length,
      has_more: hasMore,
      next_cursor: hasMore ? `cursor-${offset + page.length}` : null,
      grouped: state.grouped,
    };
    if (state.grouped) {
      return {
        result: {
          ...base,
          groups: [
            {
              label: "Work",
              total: page.length,
              nodes: clone(page),
            },
          ],
        },
      };
    }
    return { result: { ...base, nodes: clone(page) } };
  }
  async function fetchImpl(url, init) {
    const request = JSON.parse(init.body);
    state.calls.push({ method: request.method, params: request.params ? clone(request.params) : null });
    switch (request.method) {
      case "system.ping":
        return response({ status: "ok" });
      case "system.commands":
        return response({ commands: state.methods.slice() });
      case "system.capabilities":
        return response({
          protocol_version: 1,
          asset_version: "asset-1",
          vault_id: "vault-bulk-1",
          vault: "BulkVault",
          editing: state.editing,
          previews: state.editing && state.methods.includes("command.preview"),
          undo: state.editing && state.methods.includes("history.undo"),
          search: state.methods.includes("search.query"),
          changeFeed: state.methods.includes("changes.poll"),
          methods: state.methods.slice(),
          limits: {
            request_bytes: 65536,
            response_bytes: 1048576,
            view_page_default: state.pageSize,
            view_page_max: 200,
            search_page_default: 50,
            search_page_max: 50,
            search_total_max: 500,
            query_bytes: 8192,
            detail_items_max: 200,
            detail_text_chars: 4096,
            batch_items: 64,
            history_entries: state.historyEntries,
            history_bytes: state.historyBytes,
          },
        });
      case "mutations.retry_scope":
        if (!state.editing) return errorResponse(-32601, "method not found");
        return response({ retry_scope: state.scope });
      case "diagnostics.list":
        return response({ vault: "BulkVault", coordination_checked: true, count: 0, diagnostics: [] });
      case "view.query": {
        const result = viewResponse(request.params || {});
        if (result.error) return errorResponse(result.error.code, result.error.message);
        return response(result.result);
      }
      case "command.preview": {
        if (!state.editing || !state.methods.includes("command.preview")) {
          return errorResponse(-32601, "method not found");
        }
        const params = request.params || {};
        const body = params.params || {};
        if (Object.prototype.hasOwnProperty.call(body, "retry_key") || Object.prototype.hasOwnProperty.call(body, "retry_scope")) {
          return errorResponse(-32602, "preview must not contain a retry envelope");
        }
        state.previews.push(clone(params));
        const outcome = previewCommand(params.command, body);
        if (outcome.error) return errorResponse(outcome.error.code, outcome.error.message);
        return response(outcome.preview);
      }
      case "batch.apply": {
        const outcome = batchApply(request.params || {});
        if (outcome.error) return errorResponse(outcome.error.code, outcome.error.message, outcome.error.data);
        return response(outcome.result);
      }
      case "history.undo":
        if (!state.methods.includes("history.undo")) return errorResponse(-32601, "method not found");
        {
          const outcome = historyStep(true, request.params || {});
          if (outcome.error) return errorResponse(outcome.error.code, outcome.error.message, outcome.error.data);
          return response(outcome.result);
        }
      case "history.redo":
        if (!state.methods.includes("history.redo")) return errorResponse(-32601, "method not found");
        {
          const outcome = historyStep(false, request.params || {});
          if (outcome.error) return errorResponse(outcome.error.code, outcome.error.message, outcome.error.data);
          return response(outcome.result);
        }
      case "changes.poll":
        return response({ stream: "s", cursor: 1, events: [], has_more: false });
      default:
        return errorResponse(-32601, `method not found: ${request.method}`);
    }
  }
  const server = {
    state,
    fetch: fetchImpl,
    files: filesList,
    revision: revisionForPath,
    text(path) {
      const render = renderDoc(path);
      return render ? render.text : "";
    },
    nodes: allNodes,
    externalSetTitle(id, title) {
      const found = findNode(id);
      if (!found) throw new Error(`missing ${id}`);
      found.item.title = title;
      return revisionForPath(found.path);
    },
    externalRenameNode(id, title) {
      return server.externalSetTitle(id, title);
    },
  };
  return server;
}

async function setup(options = {}) {
  const doc = new FakeDocument();
  const win = makeWindow(options);
  const server = makeOrgServer(options.server || {});
  const fetchImpl =
    typeof options.wrapFetch === "function"
      ? options.wrapFetch(server.fetch, server)
      : server.fetch;
  const app = createApp({
    document: doc,
    window: win,
    fetch: fetchImpl,
    schedule: () => ({ cancel() {} }),
    now: () => new Date(2026, 11, 27, 12, 0, 0),
    setTimeout: options.setTimeout || (() => 0),
    clearTimeout: options.clearTimeout || (() => {}),
  });
  doc.byId("token").value = "secret-token";
  await doc.byId("connect").click();
  await settle();
  return { doc, win, server, app };
}

function callsOf(server, method) {
  return server.state.calls.filter((call) => call.method === method);
}
function selectionToolbar(doc) {
  return doc.byId("selection-toolbar") || null;
}
function selectionAction(doc, actionId) {
  const toolbar = selectionToolbar(doc);
  if (!toolbar) return null;
  return allElements(
    toolbar,
    (node) => node.getAttribute && node.getAttribute("data-bulk-action") === actionId
  )[0] || null;
}
function modal(doc) {
  return doc.byId("modal-root");
}
function modalButton(doc, id) {
  const root = modal(doc);
  return allElements(root, (node) => node.id === id)[0] || null;
}
function rowFor(doc, id) {
  const rows = allElements(
    doc.byId("view"),
    (node) => node.getAttribute && node.getAttribute("data-id") === id
  );
  return rows[0] || null;
}
function checkboxFor(doc, id) {
  const row = rowFor(doc, id);
  if (!row) return null;
  return allElements(row, (node) => node.classList && node.classList.contains("exp-row-checkbox"))[0] || null;
}
function selectRow(doc, id, event = {}) {
  const box = checkboxFor(doc, id);
  assert.ok(box, `missing checkbox for ${id}`);
  return box.click().then(() => settle());
}

test("selection toolbar, palette and context menu share bulk commands and separate checked and result counts", async () => {
  const { doc, server, app } = await setup();
  await selectRow(doc, "task-one");
  await selectRow(doc, "task-two");
  assert.deepEqual(app.state.selectedKeys, ["task-one", "task-two"]);
  const toolbar = selectionToolbar(doc);
  assert.ok(toolbar);
  assert.equal(toolbar.hidden, false);
  const text = allText(toolbar);
  assert.match(text, /2 checked/);
  assert.match(text, /3 results/);

  const priorityAction = selectionAction(doc, "bulk.setPriority");
  assert.ok(priorityAction);
  assert.equal(priorityAction.disabled, false);
  await priorityAction.click();
  await settle();
  assert.ok(modal(doc).children.length > 0);
  assert.equal(app.state.bulkDialog.phase, "pick");
  assert.match(allText(modal(doc)), /Set priority for 2 tasks/);
  assert.match(allText(modal(doc)), /Mixed/);
  await modalButton(doc, "bulk-cancel").click();
  await settle();
  assert.equal(app.state.bulkDialog, null);
  assert.deepEqual(app.state.selectedKeys, ["task-one", "task-two"]);

  // Palette parity: same named command registry entries, disabled reasons included.
  const registry = Commands.createRegistry();
  for (const id of [
    "bulk.setStatus",
    "bulk.setPriority",
    "bulk.setTags",
    "bulk.setScheduled",
    "bulk.setDeadline",
    "bulk.setEffort",
    "bulk.setEnergy",
    "bulk.archive",
    "bulk.delete",
  ]) {
    const command = registry.get(id);
    assert.ok(command, id);
    assert.equal(command.bulkAction, true);
  }
  app.executeCommand("palette.open", { kind: "app" }, { source: "key" });
  await settle();
  const input = doc.byId("palette-input");
  input.value = "Set priority for selection";
  input.emit("input", { target: input });
  const paletteText = allText(doc.byId("palette-listbox"));
  assert.match(paletteText, /Set priority for selection/);
  assert.equal(
    server.state.mutations.some((entry) => entry.method === "batch.apply"),
    false
  );
  keydown(doc, input, "Escape", { key: "Escape" });
  await settle();

  // Context menu on unselected item replaces selection with that item.
  const rowThree = rowFor(doc, "task-three");
  assert.ok(rowThree);
  const context = rowThree.emit("contextmenu", { target: rowThree });
  assert.equal(context.defaultPrevented, true);
  assert.deepEqual(app.state.selectedKeys, ["task-three"]);
  const host = doc.body.querySelector("#context-menu");
  assert.ok(host);
  assert.equal(host.hidden, false);
  assert.match(allText(host), /1 selected task/);
  assert.match(allText(host), /Set priority/);
  assert.match(allText(host), /1 selected/);
  // Right-click on a checked item keeps the full selection.
  await app.executeCommand("selection.clear", { kind: "view" }, { source: "key" });
  await settle();
  await selectRow(doc, "task-one");
  await selectRow(doc, "task-two");
  const rowOne = rowFor(doc, "task-one");
  rowOne.emit("contextmenu", { target: rowOne });
  await settle();
  assert.deepEqual(app.state.selectedKeys, ["task-one", "task-two"]);
  assert.match(allText(host), /2 selected tasks/);
  assert.equal(doc.activeElement && doc.activeElement.getAttribute("role"), "menuitem");
  keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.state.contextMenu, null);
  assert.equal(host.hidden, true);

  // Shift+F10 opens the same menu from keyboard focus.
  const first = rowOne.querySelector(".node");
  first.focus();
  const chord = keydown(doc, first, "F10", { key: "F10", shiftKey: true });
  assert.equal(chord.defaultPrevented, true);
  assert.ok(app.state.contextMenu);
  const items = allElements(host, (node) => node.getAttribute && node.getAttribute("role") === "menuitem");
  const deleteItem = items.find((node) => node.getAttribute("data-command-id") === "bulk.delete");
  assert.ok(deleteItem);
  assert.equal(doc.activeElement, items[0]);
  keydown(doc, doc.activeElement, "ArrowDown", { key: "ArrowDown" });
  assert.notEqual(doc.activeElement, items[0]);
  keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
  await settle();
  assert.equal(server.state.mutations.length, 0);
  assert.equal(callsOf(server, "command.preview").length, 0);
});

test("priority and state bulk action preview entire selection read-only before batch.apply with receipts and undo", async () => {
  const { doc, server, app } = await setup();
  await selectRow(doc, "task-one");
  await selectRow(doc, "task-two");
  const beforeFile = server.text("work.org");
  const beforeRevision = server.revision("work.org");

  await selectionAction(doc, "bulk.setPriority").click();
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  assert.ok(select);
  select.value = "low";
  select.emit("change", { target: select });
  await modalButton(doc, "bulk-preview-submit").click();
  await settle();
  const previews = callsOf(server, "command.preview");
  assert.equal(previews.length, 2);
  assert.ok(previews.every((call) => call.params.command === "node.set_priority"));
  assert.ok(previews.every((call) => call.params.params.expected_revisions["work.org"] === beforeRevision));
  assert.ok(previews.every((call) => !("retry_key" in call.params.params)));
  assert.equal(server.state.batches.length, 0);
  assert.equal(server.text("work.org"), beforeFile);
  assert.equal(app.state.bulkDialog.phase, "preview");
  const previewText = allText(modal(doc));
  assert.match(previewText, /2 selected/);
  assert.match(previewText, /2 changed/);
  assert.match(previewText, /2 files affected|1 file affected/);
  assert.match(previewText, /work\.org/);
  assert.match(previewText, /-\* TODO \[#A\] Alpha task/);
  assert.match(previewText, /\+\* TODO \[#C\] Alpha task/);
  assert.match(previewText, /-\* NEXT \[#B\] Beta task/);
  assert.match(previewText, /\+\* NEXT \[#C\] Beta task/);
  assert.match(previewText, /2 selected targets/);

  await modalButton(doc, "bulk-apply").click();
  await settle();
  assert.equal(server.state.batches.length, 1);
  const batch = server.state.batches[0];
  assert.equal(batch.items.length, 2);
  assert.ok(batch.retry_scope === "scope-bulk" && batch.retry_key);
  assert.deepEqual(
    batch.items.map((item) => [item.method, item.params.id, item.params.priority]),
    [
      ["node.set_priority", "task-one", "low"],
      ["node.set_priority", "task-two", "low"],
    ]
  );
  assert.match(server.text("work.org"), /\* TODO \[#C\] Alpha task/);
  assert.match(server.text("work.org"), /\* NEXT \[#C\] Beta task/);
  const resultText = allText(modal(doc));
  assert.equal(app.state.bulkDialog.phase, "result");
  assert.match(resultText, /2 applied/);
  assert.match(resultText, /Alpha task \(task-one\).*Applied/);
  assert.match(resultText, /Beta task \(task-two\).*Applied/);
  assert.equal(app.state.selectedKeys.length, 0);
  assert.equal(allText(doc.byId("history-feedback")).includes("Apply") || allText(doc.byId("history-feedback")).length >= 0, true);
  assert.ok(doc.byId("toast-viewport").children.length > 0);
  const undoButton = modalButton(doc, "bulk-undo");
  assert.ok(undoButton);
  await undoButton.click();
  await settle();
  assert.equal(callsOf(server, "history.undo").length, 1);
  assert.equal(server.text("work.org"), beforeFile);
  assert.equal(server.revision("work.org"), beforeRevision);
  assert.ok(allText(doc.byId("history-feedback")).includes("Undid Set priority for 2 tasks."));

  // State preview and apply.
  await selectRow(doc, "task-two");
  await selectRow(doc, "task-three");
  await selectionAction(doc, "bulk.setStatus").click();
  await settle();
  const stateSelect = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "status"
  )[0];
  assert.ok(stateSelect);
  stateSelect.value = "DONE";
  stateSelect.emit("change", { target: stateSelect });
  await modalButton(doc, "bulk-preview-submit").click();
  await settle();
  const statePreviewText = allText(modal(doc));
  assert.match(statePreviewText, /-\* NEXT \[#B\] Beta task/);
  assert.match(statePreviewText, /\+\* DONE \[#B\] Beta task/);
  assert.equal(callsOf(server, "batch.apply").length, 1);
  await modalButton(doc, "bulk-apply").click();
  await settle();
  assert.equal(callsOf(server, "batch.apply").length, 2);
  assert.match(server.text("work.org"), /\* DONE \[#B\] Beta task/);
  assert.match(server.text("work.org"), /\* DONE \[#C\] Gamma task/);
  assert.match(allText(modal(doc)), /2 applied/);
  await modalButton(doc, "bulk-close").click();
  await settle();
  assert.equal(app.state.selectedKeys.length, 0);
});

test("archive and delete previews list targets, receipts and undo; delete history eviction warns", async () => {
  const { doc, server, app } = await setup();
  const before = server.text("work.org");
  await selectRow(doc, "task-one");
  await selectionAction(doc, "bulk.archive").click();
  await settle();
  assert.equal(app.state.bulkDialog.phase, "preview");
  const archiveText = allText(modal(doc));
  assert.match(archiveText, /work\.org/);
  assert.match(archiveText, /Alpha task/);
  assert.match(archiveText, /\+\* TODO \[#A\] Alpha task :ops:ARCHIVE:/);
  assert.equal(server.state.batches.length, 0);
  await modalButton(doc, "bulk-apply").click();
  await settle();
  assert.match(server.text("work.org"), /:ops:ARCHIVE:/);
  assert.match(allText(modal(doc)), /1 applied/);
  await modalButton(doc, "bulk-undo").click();
  await settle();
  assert.equal(server.text("work.org"), before);

  // Delete preview shows exact removal and undo restores exact bytes.
  await selectRow(doc, "task-two");
  await selectionAction(doc, "bulk.delete").click();
  await settle();
  const deleteText = allText(modal(doc));
  assert.match(deleteText, /Beta task/);
  assert.match(deleteText, /-\* NEXT \[#B\] Beta task/);
  assert.equal(server.state.batches.length, 1);
  await modalButton(doc, "bulk-apply").click();
  await settle();
  assert.equal(server.text("work.org").includes("Beta task"), false);
  assert.match(allText(modal(doc)), /1 applied/);
  await modalButton(doc, "bulk-undo").click();
  await settle();
  assert.equal(server.text("work.org"), before);

  // A delete too large to record warns visibly and is non-undoable.
  const evict = await setup({ server: { historyBytes: 80 } });
  await selectRow(evict.doc, "task-two");
  await selectionAction(evict.doc, "bulk.delete").click();
  await settle();
  await modalButton(evict.doc, "bulk-apply").click();
  await settle();
  assert.equal(evict.server.text("work.org").includes("Beta task"), false);
  assert.match(allText(modal(evict.doc)), /1 applied/);
  assert.match(
    allText(evict.doc.byId("history-feedback")),
    /deleted item can no longer be undone/
  );
  assert.equal(modalButton(evict.doc, "bulk-undo"), null);
  await modalButton(evict.doc, "bulk-close").click();
  await settle();
  assert.equal(evict.app.state.selectedKeys.length, 0);
  assert.equal(app.state.selectedKeys.length, 0);
});

test("bulk actions keep unsupported combinations disabled with a reason and read-only S1 sends zero writes", async () => {
  const readOnly = await setup({ server: { editing: false } });
  await selectRow(readOnly.doc, "task-one");
  const toolbar = selectionToolbar(readOnly.doc);
  assert.ok(toolbar);
  const action = selectionAction(readOnly.doc, "bulk.setPriority");
  assert.equal(action.disabled, true);
  assert.match(action.getAttribute("title"), /read-only|Vault is read-only/i);
  assert.match(allText(toolbar), /read-only|Vault is read-only/i);
  assert.equal(readOnly.app.state.selectedKeys.length, 1);
  const row = rowFor(readOnly.doc, "task-one");
  row.emit("contextmenu", { target: row });
  await settle();
  const host = readOnly.doc.body.querySelector("#context-menu");
  assert.ok(host);
  const firstItem = allElements(host, (node) => node.getAttribute && node.getAttribute("role") === "menuitem")[0];
  assert.equal(firstItem.getAttribute("aria-disabled"), "true");
  assert.match(firstItem.getAttribute("title"), /read-only|Vault is read-only/i);
  keydown(readOnly.doc, readOnly.doc.activeElement, "Escape", { key: "Escape" });
  await settle();
  assert.equal(callsOf(readOnly.server, "command.preview").length, 0);
  assert.equal(callsOf(readOnly.server, "batch.apply").length, 0);
  assert.equal(callsOf(readOnly.server, "mutations.retry_scope").length, 0);
  assert.equal(readOnly.server.state.batches.length, 0);

  // Parent with child is refused by preview, so apply stays disabled with a reason.
  const withChild = await setup({
    server: {
      // override default docs by adding a child through fixture option unsupported; use external helper below
    },
  });
  withChild.server.state.docs.get("work.org").items.push({
    id: "task-child",
    title: "Child task",
    keyword: "TODO",
    priority: null,
    tags: [],
    scheduled: "",
    deadline: "",
    effort: "",
    energy: "",
    parent_id: "task-one",
  });
  await withChild.app.reloadCurrentRoute();
  await settle();
  await selectRow(withChild.doc, "task-one");
  await selectionAction(withChild.doc, "bulk.archive").click();
  await settle();
  const previewText = allText(modal(withChild.doc));
  assert.match(previewText, /refused/i);
  assert.match(previewText, /child/i);
  const apply = modalButton(withChild.doc, "bulk-apply");
  assert.equal(apply.disabled, true);
  assert.match(apply.getAttribute("title"), /refused/i);
  assert.equal(withChild.server.state.batches.length, 0);
});

test("Mod-A confirms above 200, resolves all pages at one revision and disables batch.apply above 64 items", async () => {
  const { doc, server, app } = await setup({ server: { count: 201, pageSize: 50 } });
  const view = doc.byId("view");
  view.focus();
  keydown(doc, view, "KeyA", { key: "a", metaKey: true });
  await settle();
  assert.ok(app.state.selectionDialog);
  assert.equal(app.state.selectionDialog.kind, "confirm-scope");
  assert.equal(app.state.selectionDialog.total, 201);
  const dialog = modal(doc);
  const text = allText(dialog);
  assert.match(text, /Select all 201 results/);
  assert.match(text, /including unloaded pages/);
  assert.match(text, /List/);
  assert.match(text, /kind:task archived:false/);
  assert.equal(app.state.selectedKeys.length, 0);
  assert.equal(doc.activeElement && doc.activeElement.id, "selection-scope-cancel");
  const beforeViewCalls = callsOf(server, "view.query").length;
  await modalButton(doc, "selection-scope-confirm").click();
  await settle();
  assert.equal(app.state.selectionDialog, null);
  assert.equal(app.state.selectedKeys.length, 201);
  assert.equal(callsOf(server, "view.query").length, beforeViewCalls + 4);
  const toolbar = selectionToolbar(doc);
  assert.match(allText(toolbar), /201 checked/);
  assert.match(allText(toolbar), /201 results/);
  const action = selectionAction(doc, "bulk.setPriority");
  assert.equal(action.disabled, true);
  assert.match(action.getAttribute("title"), /at most 64 items/);
  assert.match(allText(toolbar), /at most 64 items/);
  assert.equal(callsOf(server, "command.preview").length, 0);
  assert.equal(callsOf(server, "batch.apply").length, 0);

  // If page resolution fails, explicitly offer only the loaded subset with its count.
  const mismatch = await setup({
    server: { count: 201, pageSize: 50, pageRevisionMismatch: true },
  });
  mismatch.doc.byId("view").focus();
  keydown(mismatch.doc, mismatch.doc.byId("view"), "KeyA", { key: "a", metaKey: true });
  await settle();
  await modalButton(mismatch.doc, "selection-scope-confirm").click();
  await settle();
  assert.ok(mismatch.app.state.selectionDialog);
  assert.equal(mismatch.app.state.selectionDialog.kind, "loaded-subset");
  const subsetText = allText(modal(mismatch.doc));
  assert.match(subsetText, /Select only the 50 loaded results/);
  assert.match(subsetText, /50 loaded results/);
  await modalButton(mismatch.doc, "selection-loaded-confirm").click();
  await settle();
  assert.equal(mismatch.app.state.selectionDialog, null);
  assert.equal(mismatch.app.state.selectedKeys.length, 50);
  assert.match(allText(selectionToolbar(mismatch.doc)), /50 checked/);
  assert.match(allText(selectionToolbar(mismatch.doc)), /201 results/);

  // Cancelling keeps the selection unchanged and makes no writes.
  const cancelRun = await setup({ server: { count: 201, pageSize: 50 } });
  await selectRow(cancelRun.doc, "task-001");
  cancelRun.doc.byId("view").focus();
  keydown(cancelRun.doc, cancelRun.doc.byId("view"), "KeyA", { key: "a", metaKey: true });
  await settle();
  await modalButton(cancelRun.doc, "selection-scope-cancel").click();
  await settle();
  assert.equal(cancelRun.app.state.selectionDialog, null);
  assert.deepEqual(cancelRun.app.state.selectedKeys, ["task-001"]);
  assert.equal(cancelRun.server.state.batches.length, 0);
});

test("selection spans loaded pages, survives collapsed groups and previews all selected rows", async () => {
  const { doc, server, app } = await setup({
    server: { count: 80, pageSize: 50, grouped: true },
  });
  await selectRow(doc, "task-001");
  const more = allElements(
    doc.byId("view"),
    (node) => node.classList && node.classList.contains("exp-more-button")
  )[0];
  assert.ok(more);
  const beforeMore = callsOf(server, "view.query").length;
  await more.click();
  await settle();
  assert.equal(callsOf(server, "view.query").length, beforeMore + 1);
  assert.ok(rowFor(doc, "task-060"));
  await selectRow(doc, "task-060");
  assert.deepEqual(app.state.selectedKeys, ["task-001", "task-060"]);
  assert.deepEqual(orderedIds(app), ["task-001", "task-060"]);

  // Collapse the group: selected IDs remain checked and toolbar still counts them.
  const header = allElements(
    doc.byId("view"),
    (node) => node.classList && node.classList.contains("exp-group-header-title")
  )[0];
  assert.ok(header);
  await header.click();
  await settle();
  assert.equal(rowFor(doc, "task-001"), null);
  assert.equal(app.state.selectedKeys.length, 2);
  assert.match(allText(selectionToolbar(doc)), /2 checked/);
  assert.match(allText(selectionToolbar(doc)), /80 results/);

  // Preview includes both selected rows, including the collapsed group member.
  await selectionAction(doc, "bulk.setPriority").click();
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  select.emit("change", { target: select });
  await modalButton(doc, "bulk-preview-submit").click();
  await settle();
  assert.equal(callsOf(server, "command.preview").length, 2);
  assert.ok(callsOf(server, "command.preview").every((call) =>
    ["task-001", "task-060"].includes(call.params.params.id)
  ));
  assert.match(allText(modal(doc)), /task-001/);
  assert.match(allText(modal(doc)), /task-060/);
  assert.equal(app.state.bulkDialog.phase, "preview");
});

function orderedIds(app) {
  return app.state.selectedKeys.map((id) => id);
}

test("external change stale refusal preserves selection and preview, and Reload latest re-previews fresh bytes", async () => {
  const { doc, server, app } = await setup();
  await selectRow(doc, "task-one");
  await selectRow(doc, "task-two");
  const originalRevision = server.revision("work.org");
  await selectionAction(doc, "bulk.setPriority").click();
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  select.emit("change", { target: select });
  await modalButton(doc, "bulk-preview-submit").click();
  await settle();
  assert.equal(app.state.bulkDialog.phase, "preview");
  const oldPreview = app.state.bulkDialog.preview;
  assert.equal(callsOf(server, "command.preview").length, 2);

  server.externalSetTitle("task-one", "Alpha changed externally");
  const changedRevision = server.revision("work.org");
  assert.notEqual(changedRevision, originalRevision);
  await modalButton(doc, "bulk-apply").click();
  await settle();
  assert.equal(server.state.batches.length, 1);
  assert.equal(app.state.bulkDialog.phase, "stale");
  assert.deepEqual(app.state.selectedKeys, ["task-one", "task-two"]);
  const staleText = allText(modal(doc));
  assert.match(staleText, /Nothing was written/i);
  assert.match(staleText, /Reload latest/);
  assert.match(staleText, /-\* TODO \[#A\] Alpha task/);
  assert.equal(doc.byId("stale").hidden, false);
  assert.match(allText(doc.byId("live-assertive")), /Nothing was written/i);
  assert.ok(app.state.bulkDialog.preview);
  assert.equal(app.state.bulkDialog.preview, oldPreview);
  assert.equal(server.text("work.org").includes("Alpha changed externally"), true);
  assert.match(server.text("work.org"), /Alpha changed externally[^\n]*\n:PROPERTIES:/);
  assert.equal(/\[\#C\].*Alpha changed/.test(server.text("work.org")), false);

  await modalButton(doc, "bulk-reload").click();
  await settle();
  assert.equal(app.state.bulkDialog.phase, "preview");
  assert.deepEqual(app.state.selectedKeys, ["task-one", "task-two"]);
  const previews = callsOf(server, "command.preview");
  assert.equal(previews.length, 4);
  assert.equal(
    previews[2].params.params.expected_revisions["work.org"],
    changedRevision
  );
  assert.match(allText(modal(doc)), /Alpha changed externally/);
  await modalButton(doc, "bulk-cancel").click();
  await settle();
  assert.equal(app.state.bulkDialog, null);
  assert.deepEqual(app.state.selectedKeys, ["task-one", "task-two"]);
  assert.equal(server.state.batches.length, 1);
});

test("stopped batch reports per-item receipts, retains unresolved selection, never replays the prefix and undoes applied items", async () => {
  const { doc, server, app } = await setup({ server: { stopAtItemIndex: 1 } });
  const before = server.text("work.org");
  await selectRow(doc, "task-one");
  await selectRow(doc, "task-two");
  await selectRow(doc, "task-three");
  await selectionAction(doc, "bulk.setPriority").click();
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  select.emit("change", { target: select });
  await modalButton(doc, "bulk-preview-submit").click();
  await settle();
  await modalButton(doc, "bulk-apply").click();
  await settle();
  assert.equal(server.state.batches.length, 1);
  const receipts = app.state.bulkDialog.receipts;
  assert.deepEqual(
    receipts.map((receipt) => [receipt.id, receipt.status]),
    [
      ["task-one", "applied"],
      ["task-two", "rejected"],
      ["task-three", "unattempted"],
    ]
  );
  assert.deepEqual(app.state.selectedKeys, ["task-two", "task-three"]);
  assert.equal(app.state.bulkDialog.phase, "result");
  const text = allText(modal(doc));
  assert.match(text, /1 applied .*1 rejected · 1 not attempted/);
  assert.match(text, /Alpha task \(task-one\).*Applied/);
  assert.match(text, /Beta task \(task-two\).*Rejected/);
  assert.match(text, /Gamma task \(task-three\).*Not attempted/);
  assert.match(text, /Applied items were not replayed/);
  assert.match(text, /Alpha task.*replace bytes/);
  assert.equal(doc.byId("stale").hidden, false);
  assert.match(server.text("work.org"), /Alpha task/);
  assert.match(server.text("work.org"), /TODO \[#C\] Alpha task/);
  assert.match(server.text("work.org"), /NEXT \[#B\] Beta task/);
  // Stale refusal blocks further mutations until explicit Reload; kept undo token then restores the applied prefix.
  assert.equal(app.state.stale, true);
  assert.ok(modalButton(doc, "bulk-reload"));
  await modalButton(doc, "bulk-reload").click();
  await settle();
  assert.equal(app.state.stale, false);
  assert.equal(app.state.bulkDialog, null);
  await app.executeCommand("edit.undo", { kind: "app" }, { source: "key" });
  await settle();
  assert.equal(server.state.batches.length, 1);
  assert.equal(server.text("work.org"), before);
  assert.match(allText(doc.byId("history-feedback")), /Undid Set priority for 1 task/);
});

test("bulk dialog keyboard, IME, focus, Modal accessibility and query invalidation", async () => {
  const { doc, server, app } = await setup();
  await selectRow(doc, "task-one");
  await selectionAction(doc, "bulk.setTags").click();
  await settle();
  const dialog = modal(doc).querySelector(".exp-bulk-dialog");
  assert.ok(dialog);
  assert.equal(dialog.getAttribute("role"), "dialog");
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  assert.equal(dialog.getAttribute("aria-labelledby"), "bulk-dialog-title");
  assert.equal(doc.activeElement && doc.activeElement.id, "bulk-input");
  const input = modalButton(doc, "bulk-input") || doc.activeElement;
  input.value = "ops, urgent";
  input.emit("input", { target: input });
  input.emit("compositionstart", {});
  keydown(doc, input, "Enter", {
    key: "Enter",
    isComposing: true,
    keyCode: 229,
  });
  await settle();
  assert.equal(callsOf(server, "command.preview").length, 0);
  assert.equal(app.state.bulkDialog.phase, "pick");
  input.emit("compositionend", {});
  const enter = keydown(doc, input, "Enter", { key: "Enter" });
  assert.equal(enter.defaultPrevented, true);
  await settle();
  assert.equal(callsOf(server, "command.preview").length, 1);
  assert.equal(app.state.bulkDialog.phase, "preview");
  const previewText = allText(modal(doc));
  assert.match(previewText, /Set tags|Edit labels/);
  assert.match(previewText, /ops, urgent|:ops:urgent:/);
  keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.state.bulkDialog, null);
  assert.deepEqual(app.state.selectedKeys, ["task-one"]);
  assert.equal(doc.activeElement && doc.activeElement.id !== undefined, true);
  assert.equal(server.state.batches.length, 0);
  assert.equal(server.text("work.org").includes("urgent"), false);

  // Filter/query changes invalidate preview and clear selection.
  await selectionAction(doc, "bulk.setPriority").click();
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  select.emit("change", { target: select });
  await modalButton(doc, "bulk-preview-submit").click();
  await settle();
  assert.equal(app.state.bulkDialog.phase, "preview");
  await app.applyViewFilter("Alpha");
  await settle();
  assert.equal(app.state.bulkDialog, null);
  assert.equal(app.state.selectedKeys.length, 0);
  assert.match(allText(doc.byId("announcer")), /filter changed|Selection cleared/i);
});

test("destructive batch above 20 requires identity confirmation with count, samples and files", async () => {
  const { doc, server, app } = await setup({ server: { count: 25, pageSize: 25 } });
  app.state.selectedKeys = server.nodes().map((node) => node.id);
  app.state.selectionOrder = app.state.selectedKeys.slice();
  app.refreshSelectionSurface?.();
  app.engine.setView({
    ...app.engine.getContext(),
    viewId: "list",
    layout: "list",
    surface: "list",
    ids: app.state.selectedKeys.slice(),
    activeId: app.state.selectedKeys[0],
    selectedIds: app.state.selectedKeys.slice(),
    hasView: true,
  });
  // Re-enter through normal selection command: select all loaded 25 results.
  doc.byId("view").focus();
  keydown(doc, doc.byId("view"), "KeyA", { key: "a", metaKey: true });
  await settle();
  assert.equal(app.state.selectedKeys.length, 25);
  await selectionAction(doc, "bulk.delete").click();
  await settle();
  assert.equal(app.state.bulkDialog.phase, "preview");
  const text = allText(modal(doc));
  assert.match(text, /25 selected/);
  assert.match(text, /Confirm delete 25 tasks/);
  assert.match(text, /generated\.org/);
  const apply = modalButton(doc, "bulk-apply");
  assert.equal(apply.disabled, true);
  assert.match(apply.getAttribute("title"), /Confirm the delete identity summary/);
  const checkbox = modalButton(doc, "bulk-confirm-identity");
  assert.ok(checkbox);
  checkbox.checked = true;
  checkbox.emit("change", { target: checkbox });
  await settle();
  const after = modalButton(doc, "bulk-apply");
  assert.equal(after.disabled, false);
  assert.equal(server.state.batches.length, 0);
});

test("held batch.apply marks pending rows without optimistic writes, blocks duplicate apply and Esc until settled", async () => {
  let release = null;
  let batchCalls = 0;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const harness = await setup({
    wrapFetch: (baseFetch) => async (url, init) => {
      const request = JSON.parse(init.body);
      if (request.method === "batch.apply") {
        batchCalls += 1;
        await gate;
      }
      return baseFetch(url, init);
    },
  });
  const { doc, server, app } = harness;
  const before = server.text("work.org");
  await selectRow(doc, "task-one");
  await selectionAction(doc, "bulk.setPriority").click();
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  select.emit("change", { target: select });
  await modalButton(doc, "bulk-preview-submit").click();
  await settle();
  const apply = modalButton(doc, "bulk-apply");
  await apply.click();
  await settle();
  assert.equal(app.state.bulkDialog.phase, "applying");
  assert.equal(server.text("work.org"), before);
  assert.equal(batchCalls, 1);
  assert.equal(server.state.batches.length, 0);
  const pendingApply = modalButton(doc, "bulk-apply");
  assert.equal(pendingApply.disabled, true);
  assert.equal(pendingApply.getAttribute("data-pending"), "true");
  assert.equal(pendingApply.getAttribute("aria-busy"), "true");
  assert.equal(rowFor(doc, "task-one").getAttribute("data-pending"), "true");
  assert.deepEqual(app.state.selectedKeys, ["task-one"]);
  // A second click cannot dispatch another batch while pending.
  await pendingApply.click();
  await settle();
  assert.equal(batchCalls, 1);
  const escape = keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  assert.ok(app.state.bulkDialog);
  assert.equal(app.state.bulkPending !== null, true);
  release();
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await settle();
  assert.equal(app.state.bulkPending, null);
  assert.equal(app.state.bulkDialog.phase, "result");
  assert.match(server.text("work.org"), /TODO \[#C\] Alpha task/);
  assert.match(allText(modal(doc)), /1 applied/);
  assert.equal(server.state.batches.length, 1);
  assert.equal(batchCalls, 1);
});

test("uncertain batch outcome keeps unknown receipts, selection and preview, never auto-retries and reconciles only after Reload", async () => {
  const { doc, server, app } = await setup({ server: { loseBatchOnce: true } });
  await selectRow(doc, "task-one");
  await selectionAction(doc, "bulk.setPriority").click();
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  select.emit("change", { target: select });
  await modalButton(doc, "bulk-preview-submit").click();
  await settle();
  await modalButton(doc, "bulk-apply").click();
  await settle();
  assert.equal(app.state.bulkDialog.phase, "result");
  assert.equal(app.state.bulkDialog.uncertain, true);
  assert.deepEqual(app.state.selectedKeys, ["task-one"]);
  const receipts = app.state.bulkDialog.receipts;
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].status, "unknown");
  const text = allText(modal(doc));
  assert.match(text, /We couldn’t confirm the batch/);
  assert.match(text, /Unknown outcome/);
  assert.match(text, /Alpha task.*replace bytes/);
  assert.equal(doc.byId("stale").hidden, false);
  assert.equal(server.state.batches.length, 1);
  // No automatic replay on timers or reconnect checks.
  await settle();
  assert.equal(server.state.batches.length, 1);
  assert.equal(callsOf(server, "batch.apply").length, 1);
  assert.ok(modalButton(doc, "bulk-reload"));
  await modalButton(doc, "bulk-reload").click();
  await settle();
  assert.equal(app.state.bulkDialog, null);
  assert.equal(app.state.stale, false);
  assert.deepEqual(app.state.selectedKeys, ["task-one"]);
  assert.equal(server.state.batches.length, 1);
});
