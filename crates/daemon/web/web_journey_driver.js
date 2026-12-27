"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const { createApp } = require("./app.js");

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
    this.disabled = false;
    this.readOnly = false;
    this.type = "";
    this.selected = false;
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

  get innerHTML() {
    throw new Error("innerHTML is forbidden");
  }
  set innerHTML(value) {
    throw new Error(`innerHTML is forbidden: ${value}`);
  }
  set outerHTML(value) {
    throw new Error(`outerHTML is forbidden: ${value}`);
  }
  insertAdjacentHTML() {
    throw new Error("insertAdjacentHTML is forbidden");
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
    if (name === "disabled") this.disabled = true;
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
    if (name === "disabled") this.disabled = false;
    if (name === "selected") this.selected = false;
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
    let node = this;
    while (node) {
      for (const listener of (node.listeners.get("click") || []).slice()) await listener(event);
      if (node.parentNode) {
        node = node.parentNode;
      } else if (node.ownerDocument && node !== node.ownerDocument.body) {
        for (const listener of (node.ownerDocument.listeners.get("click") || []).slice()) {
          await listener(event);
        }
        node = null;
      } else {
        node = null;
      }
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
    for (const child of this.children) {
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
      if (!this.attributes.has(name) && !(name === "disabled" && this.disabled) && !(name === "hidden" && this.hidden)) return false;
      if (match[2] !== undefined && this.attributes.get(name) !== match[2]) return false;
    }
    if (parts.includes(":not([disabled])") && this.disabled) return false;
    if (parts.includes(":not([tabindex=\"-1\"])") && this.getAttribute("tabindex") === "-1") return false;
    if (parts === "[tabindex]") return this.attributes.has("tabindex");
    if (parts === "[tabindex]:not([tabindex=\"-1\"])") {
      return this.attributes.has("tabindex") && this.getAttribute("tabindex") !== "-1";
    }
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
      ["edit-panel", "section", { hidden: true }],
      ["selection-label", "p", {}],
      ["edit-title", "input", {}],
      ["save-title", "button", {}],
      ["edit-status", "p", {}],
      ["commands", "ul", {}],
      ["app-shell", "div", {}],
      ["connection-pill", "div", {}],
      ["connection-gate", "section", {}],
      ["connection-gate-message", "p", { hidden: true }],
      ["banner-region", "div", {}],
      ["title-feedback", "p", { hidden: true }],
      ["composer-feedback", "div", { hidden: true }],
      ["history-feedback", "p", { hidden: true }],
      ["history-undo", "button", { disabled: false }],
      ["history-redo", "button", { disabled: false }],
      ["history-undo-reason", "span", {}],
      ["history-redo-reason", "span", {}],
      ["drafts-section", "section", { hidden: true }],
      ["drafts-list", "ul", {}],
      ["draft-compare", "div", { hidden: true }],
      ["draft-storage-status", "p", { hidden: true }],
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
    return null;
  }
  querySelectorAll(selector) {
    const found = [];
    for (const element of this.elements.values()) {
      if (element.matchesSimple && element.matchesSimple(selector) && !found.includes(element)) found.push(element);
      for (const child of element.querySelectorAll(selector)) {
        if (!found.includes(child)) found.push(child);
      }
    }
    return found;
  }
  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) || []).filter((entry) => entry !== listener));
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
    return this.elements.get(id) || null;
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
function findById(root, id) {
  return allElements(root, (element) => element && element.id === id)[0] || null;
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

class ChannelBus {
  constructor() {
    this.channels = [];
    const bus = this;
    this.Channel = function JourneyBroadcastChannel() {
      return bus.channel();
    };
  }
  channel() {
    const bus = this;
    const entry = { listeners: [], muted: false };
    bus.channels.push(entry);
    return {
      addEventListener(type, listener) {
        if (type === "message") entry.listeners.push(listener);
      },
      postMessage(message) {
        const serialized = JSON.stringify(message);
        for (const other of bus.channels) {
          if (other === entry || other.muted) continue;
          setTimeout(() => {
            for (const listener of other.listeners.slice()) {
              listener({ data: JSON.parse(serialized) });
            }
          }, 0);
        }
      },
      close() {
        entry.listeners = [];
      },
      _entry: entry,
    };
  }
}

function makeWindow(options) {
  const rawInput = options.path || "/outline";
  const hashIndex = rawInput.indexOf("#");
  const rawPath = hashIndex < 0 ? rawInput : rawInput.slice(0, hashIndex);
  const initialHash = hashIndex < 0 ? "" : rawInput.slice(hashIndex);
  const queryIndex = rawPath.indexOf("?");
  const location = {
    origin: options.origin,
    pathname: queryIndex < 0 ? rawPath : rawPath.slice(0, queryIndex),
    search: queryIndex < 0 ? "" : rawPath.slice(queryIndex),
    hash: initialHash,
    href: "",
  };
  function applyUrl(url) {
    const nextHashIndex = url.indexOf("#");
    const beforeHash = nextHashIndex < 0 ? url : url.slice(0, nextHashIndex);
    const nextHash = nextHashIndex < 0 ? "" : url.slice(nextHashIndex);
    const index = beforeHash.indexOf("?");
    location.pathname = index < 0 ? beforeHash : beforeHash.slice(0, index);
    location.search = index < 0 ? "" : beforeHash.slice(index);
    location.hash = nextHash;
    location.href = `${location.origin}${location.pathname}${location.search}${location.hash}`;
  }
  location.replace = function (url) {
    applyUrl(url);
  };
  const historyCalls = [];
  const history = {
    pushState(stateValue, title, url) {
      historyCalls.push({ type: "pushState", url });
      applyUrl(url);
    },
    replaceState(stateValue, title, url) {
      historyCalls.push({ type: "replaceState", url });
      applyUrl(url);
    },
  };
  const storage = options.storage;
  const listeners = new Map();
  let retryCounter = 0;
  let randomCounter = 0;
  const win = {
    location,
    history,
    historyCalls,
    localStorage: storage,
    navigator: {
      platform: "MacIntel",
      clipboard: {
        text: "",
        async writeText(value) {
          this.text = String(value);
        },
      },
    },
    crypto: {
      randomUUID() {
        retryCounter += 1;
        return `${options.retryPrefix || "retry"}-${retryCounter}`;
      },
      getRandomValues(bytes) {
        for (let index = 0; index < bytes.length; index += 1) {
          randomCounter += 1;
          bytes[index] = (randomCounter * 17 + 3) % 256;
        }
        return bytes;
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
  if (options.bus) win.BroadcastChannel = options.bus.Channel;
  return win;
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

async function flush(turns = 8) {
  for (let index = 0; index < turns; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function waitFor(label, predicate, timeoutMs = 8000) {
  const started = Date.now();
  for (;;) {
    let value = false;
    try {
      value = await predicate();
    } catch (error) {
      value = false;
    }
    if (value) return value;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function createTab(env, options) {
  const doc = new FakeDocument();
  const win = makeWindow({
    origin: env.baseUrl,
    storage: env.storage,
    bus: options.bus === false ? null : env.bus,
    path: options.path || "/outline",
    retryPrefix: options.retryPrefix || "retry",
  });
  const clock = createClock();
  const tab = { doc, win, clock, requests: [], label: options.label || "tab" };
  tab.fetch = async (url, init) => {
    const request = JSON.parse(init.body);
    tab.requests.push({
      method: request.method,
      params: request.params ? JSON.parse(JSON.stringify(request.params)) : null,
    });
    const target = new URL(url, env.baseUrl).toString();
    const headers = { ...(init.headers || {}), Origin: env.baseUrl };
    const response = await global.fetch(target, {
      method: init.method || "POST",
      headers,
      body: init.body,
    });
    if (env.fallbackReadOnly && request.method === "system.capabilities") {
      const payload = await response.json();
      if (payload.result && Array.isArray(payload.result.methods)) {
        payload.result.methods = payload.result.methods.filter(
          (method) => !["view.query", "node.detail", "search.query"].includes(method)
        );
        payload.result.editing = false;
        payload.result.undo = false;
      }
      return new Response(JSON.stringify(payload), {
        status: response.status,
        headers: { "Content-Type": "application/json" },
      });
    }
    return response;
  };
  tab.app = createApp({
    document: doc,
    window: win,
    fetch: tab.fetch,
    schedule: () => ({ cancel() {} }),
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: () => new Date(2026, 11, 27, 12, 0, 0),
  });
  return tab;
}

function keydownEvent(tab, target, code, extras = {}) {
  const event = {
    type: "keydown",
    target,
    code,
    key: extras.key || "",
    keyCode: extras.keyCode || 0,
    which: extras.which || 0,
    ctrlKey: Boolean(extras.ctrlKey),
    metaKey: Boolean(extras.metaKey),
    altKey: Boolean(extras.altKey),
    shiftKey: Boolean(extras.shiftKey),
    repeat: Boolean(extras.repeat),
    isComposing: Boolean(extras.isComposing),
    defaultPrevented: false,
    stopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
    getModifierState: extras.getModifierState,
  };
  let node = target && target.emit ? target : tab.doc.byId("view");
  while (node && node !== tab.doc) {
    for (const listener of (node.listeners.get("keydown") || []).slice()) listener(event);
    if (event.stopped) return event;
    if (node.parentNode) node = node.parentNode;
    else if (node !== tab.doc.body) node = tab.doc;
    else node = tab.doc;
  }
  if (!event.stopped) {
    for (const listener of (tab.doc.listeners.get("keydown") || []).slice()) listener(event);
  }
  return event;
}

function keydown(tab, target, code, extras = {}) {
  return keydownEvent(tab, target, code, extras);
}

function input(tab, element, value) {
  element.value = value;
  element.selectionStart = value.length;
  element.selectionEnd = value.length;
  element.emit("input", { target: element });
}

function change(tab, element, value) {
  element.value = value;
  element.emit("change", { target: element });
}

async function pressEnterOnFocused(tab) {
  const active = tab.doc.activeElement;
  if (!active) return;
  const event = keydown(tab, active, "Enter", { key: "Enter" });
  if (!event.defaultPrevented && active.tagName === "BUTTON" && !active.disabled) {
    await active.click();
  }
}

function hashRevision(bytes) {
  return `${crypto.createHash("sha256").update(bytes).digest("hex")} (${bytes.length} bytes)`;
}

function readStage(vaultPath) {
  const files = {};
  for (const relative of ["inbox.org", "work.org"]) {
    const bytes = fs.readFileSync(path.join(vaultPath, relative));
    files[relative] = {
      bytes: bytes.length,
      text: bytes.toString("utf8"),
      revision: hashRevision(bytes),
    };
  }
  return files;
}

function recordStage(stages, vaultPath, label) {
  stages[label] = readStage(vaultPath);
}

async function rawRpc(env, method, params) {
  const response = await global.fetch(`${env.baseUrl}/api`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.token}`,
      Origin: env.baseUrl,
    },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
  });
  assert.equal(response.status, 200);
  const payload = await response.json();
  if (payload.error) throw new Error(`${method}: ${payload.error.code} ${payload.error.message}`);
  return payload.result;
}

async function connectTab(tab, env, expectedMode = "paged") {
  tab.doc.byId("token").value = env.token;
  await tab.doc.byId("connect").click();
  await waitFor(
    `${tab.label} connected`,
    () =>
      tab.app.state.connected &&
      tab.app.state.mode === expectedMode &&
      (expectedMode === "fallback"
        ? Boolean(tab.app.state.snapshot)
        : Boolean(tab.app.state.workspace || tab.app.state.detail))
  );
  await flush();
}

function workspaceNodeByTitle(tab, title) {
  const workspace = tab.app.state.workspace;
  if (!workspace || !Array.isArray(workspace.nodes)) return null;
  return workspace.nodes.find((node) => node && node.title === title) || null;
}

function workspaceNodeById(tab, id) {
  const workspace = tab.app.state.workspace;
  if (!workspace || !Array.isArray(workspace.nodes)) return null;
  return workspace.nodes.find((node) => node && String(node.id || "") === String(id)) || null;
}

function nodeKey(node) {
  return `${node.path}\u0000${Number(node.byte_start) || 0}`;
}

async function selectRowByKeyboard(tab, id) {
  const view = tab.doc.byId("view");
  view.focus();
  keydown(tab, view, "KeyG", { key: "g" });
  keydown(tab, view, "KeyG", { key: "g" });
  await flush();
  for (let guard = 0; guard < 60; guard += 1) {
    const node = workspaceNodeById(tab, id);
    if (node && tab.app.state.selectedKey === nodeKey(node)) {
      await flush();
      return node;
    }
    keydown(tab, view, "KeyJ", { key: "j" });
    await flush(2);
  }
  throw new Error(`could not select row ${id}`);
}

function activeElementInfo(tab) {
  const active = tab.doc.activeElement;
  if (!active) return null;
  return {
    tag: active.tagName,
    id: active.id,
    className: active.className,
    text: String(active.textContent || "").slice(0, 120),
  };
}

async function fallbackCheck(env, stages) {
  const tab = createTab(env, { label: "fallback", path: "/outline", retryPrefix: "fb" });
  recordStage(stages, env.vaultPath, "initial");
  await connectTab(tab, env, "fallback");
  assert.equal(tab.app.state.mode, "fallback");
  assert.match(tab.doc.byId("vault-label").textContent, /read-only/i);
  const doc = tab.doc;
  const view = doc.byId("view");
  assert.equal(doc.byId("new-task").disabled, true);
  assert.match(doc.byId("new-task").getAttribute("title") || "", /read-only/i);
  assert.equal(doc.byId("edit-panel").hidden, true);
  const firstRow = allElements(view, (element) => element.classList && element.classList.contains("node"))[0];
  assert.ok(firstRow, "fallback snapshot should render a row");
  await firstRow.click();
  await flush();
  view.focus();
  keydown(tab, view, "KeyC", { key: "c" });
  await flush();
  assert.match(doc.byId("announcer").textContent, /read-only|not available/i);
  keydown(tab, view, "KeyE", { key: "e" });
  await flush();
  assert.match(doc.byId("announcer").textContent, /read-only/i);
  keydown(tab, view, "KeyS", { key: "s" });
  await flush();
  assert.match(doc.byId("announcer").textContent, /read-only|not available/i);
  keydown(tab, view, "KeyP", { key: "p" });
  await flush();
  assert.match(doc.byId("announcer").textContent, /detail|Peek|not available/i);
  keydown(tab, view, "KeyD", { key: "d" });
  keydown(tab, view, "KeyD", { key: "d" });
  await flush();
  assert.match(doc.byId("announcer").textContent, /available|read-only|paged/i);
  keydown(tab, view, "KeyZ", { key: "z", metaKey: true });
  await flush();
  assert.match(doc.byId("announcer").textContent, /read-only|not available/i);
  await flush();
  recordStage(stages, env.vaultPath, "afterAttempts");
  const mutationRequests = tab.requests.filter(
    (entry) =>
      entry.method === "command.preview" ||
      entry.method === "batch.apply" ||
      entry.method === "mutations.retry_scope" ||
      entry.method.startsWith("history.") ||
      entry.method.startsWith("node.") ||
      entry.method.startsWith("inbox.")
  );
  assert.deepEqual(mutationRequests, []);
  assert.equal(
    stages.afterAttempts["inbox.org"].text,
    stages.initial["inbox.org"].text
  );
  assert.equal(
    stages.afterAttempts["work.org"].text,
    stages.initial["work.org"].text
  );
  return {
    mode: "fallback",
    mutationRequests,
    newTaskDisabled: doc.byId("new-task").disabled,
    stages,
  };
}

async function main() {
  const [baseUrl, token, vaultPath, mode] = process.argv.slice(2);
  if (!baseUrl || !token || !vaultPath) {
    throw new Error("usage: web_journey_driver.js BASE_URL TOKEN VAULT_PATH [fallback]");
  }
  const env = {
    baseUrl,
    token,
    vaultPath,
    storage: memoryStorage(),
    bus: new ChannelBus(),
    fallbackReadOnly: mode === "fallback",
  };
  const stages = {};
  if (mode === "fallback") {
    const result = await fallbackCheck(env, stages);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  const tab = createTab(env, { label: "A", path: "/outline", retryPrefix: "A" });
  recordStage(stages, vaultPath, "initial");
  await connectTab(tab, env);
  assert.equal(tab.app.state.mode, "paged");
  assert.equal(tab.doc.byId("status").textContent, "Connected");
  assert.match(tab.doc.byId("vault-label").textContent, /title editing/);
  assert.equal(tab.app.state.capabilities.editing, true);

  const view = tab.doc.byId("view");
  const main = tab.doc.byId("main-content");

  // 1. Quick capture parity (unmanaged append, no ID/drawer), then undo to initial bytes.
  view.focus();
  keydown(tab, view, "KeyC", { key: "c" });
  await waitFor(
    "composer open",
    () => tab.app.state.composer && tab.app.state.composer.ui && tab.app.state.composer.loading === false && tab.app.state.captureFiles.length > 0
  );
  await flush();
  assert.equal(tab.doc.activeElement, tab.doc.byId("composer-title"));
  input(tab, tab.doc.byId("composer-title"), "Quick parity note");
  keydown(tab, tab.doc.byId("composer-title"), "Enter", { key: "Enter", metaKey: true });
  await waitFor("quick capture confirmed", () => !tab.app.state.composer);
  await flush();
  recordStage(stages, vaultPath, "quickCapture");
  const quickText = stages.quickCapture["inbox.org"].text;
  assert.ok(quickText.endsWith("* INBOX Quick parity note\r\n"));
  assert.equal(quickText.includes("Quick parity note"), true);
  keydown(tab, view, "KeyZ", { key: "z", metaKey: true });
  await waitFor(
    "quick capture restored",
    () =>
      tab.app.state.history.canUndo() === false &&
      !tab.app.state.historyPending &&
      readStage(vaultPath)["inbox.org"].text === stages.initial["inbox.org"].text
  );
  await flush();
  recordStage(stages, vaultPath, "quickUndo");
  assert.equal(stages.quickUndo["inbox.org"].text, stages.initial["inbox.org"].text);

  // 2. Managed capture using the composer with State/Priority, exact append with CRLF.
  view.focus();
  keydown(tab, view, "KeyC", { key: "c" });
  await waitFor(
    "composer reopened",
    () => tab.app.state.composer && tab.app.state.composer.ui && tab.app.state.composer.loading === false && tab.app.state.captureFiles.length > 0
  );
  await flush();
  input(tab, tab.doc.byId("composer-title"), "Captured journey task");
  await tab.doc.byId("composer-properties-toggle").click();
  await flush();
  change(tab, tab.doc.byId("composer-priority"), "high");
  change(tab, tab.doc.byId("composer-state"), "INBOX");
  assert.match(allText(tab.doc.byId("modal-root")), /Managed task/);
  assert.match(allText(tab.doc.byId("modal-root")), /Goes to INBOX/);
  keydown(tab, tab.doc.byId("composer-title"), "Enter", { key: "Enter", metaKey: true });
  await waitFor("managed capture confirmed", () => !tab.app.state.composer && Boolean(workspaceNodeByTitle(tab, "Captured journey task")));
  await flush();
  const captured = workspaceNodeByTitle(tab, "Captured journey task");
  assert.ok(captured && captured.id);
  const capturedId = String(captured.id);
  assert.match(capturedId, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  recordStage(stages, vaultPath, "managedCapture");
  assert.ok(stages.managedCapture["inbox.org"].text.includes(`:ID: ${capturedId}\r\n`));
  assert.equal(stages.managedCapture["work.org"].text, stages.initial["work.org"].text);

  // 3. Select the captured row by keyboard, edit title with e, verify focus/selection/status.
  await selectRowByKeyboard(tab, capturedId);
  keydown(tab, view, "KeyE", { key: "e" });
  await waitFor("title editor open", () => tab.app.state.inlineEditor && tab.doc.byId("edit-title").value === "Captured journey task");
  input(tab, tab.doc.byId("edit-title"), "Renamed journey task");
  keydown(tab, tab.doc.byId("edit-title"), "Enter", { key: "Enter", metaKey: true });
  await waitFor(
    "title edit confirmed",
    () =>
      !tab.app.state.inlineEditor &&
      tab.app.state.workspace &&
      tab.app.state.workspace.nodes.some((node) => node && node.id === capturedId && node.title === "Renamed journey task")
  );
  await flush();
  recordStage(stages, vaultPath, "titleEdit");
  assert.equal(tab.doc.byId("title-feedback").hidden, false);
  assert.match(tab.doc.byId("title-feedback").textContent, /file revision|File revision/i);
  assert.equal(tab.app.state.selectedKey, nodeKey(workspaceNodeById(tab, capturedId)));
  assert.ok(tab.doc.activeElement && tab.doc.activeElement !== tab.doc.body);
  const selectedAfterTitle = workspaceNodeById(tab, capturedId);
  assert.ok(selectedAfterTitle && selectedAfterTitle.title === "Renamed journey task");

  // 4. Open detail via Enter, set state with s picker, priority and dates via detail fields.
  view.focus();
  keydown(tab, view, "Enter", { key: "Enter" });
  await waitFor("detail loaded", () => tab.app.state.route.kind === "detail" && tab.app.state.detail && tab.app.state.detail.model);
  await flush();
  assert.equal(tab.app.state.detail.model.node.id, capturedId);
  const detailStateTrigger = tab.doc.byId("detail-state-trigger");
  assert.equal(detailStateTrigger.disabled, false);
  console.error("dbg before click");
  await detailStateTrigger.click();
  console.error("dbg after click", Boolean(tab.app.state.structurePicker));
  await waitFor(
    "detail state trigger picker",
    () => tab.app.state.structurePicker && tab.app.state.structurePicker.commandId === "node.set_workflow_state"
  );
  console.error("dbg picker open", tab.doc.activeElement && tab.doc.activeElement.textContent);
  keydown(tab, tab.doc.activeElement, "Escape", { key: "Escape" });
  console.error("dbg after escape");
  await waitFor("detail state picker cancelled", () => tab.app.state.structurePicker === null);
  console.error("dbg cancelled");
  await flush();
  console.error("dbg flushed", JSON.stringify(activeElementInfo(tab)), tab.doc.activeElement === detailStateTrigger);

  keydown(tab, view, "KeyS", { key: "s" });
  console.error("dbg s sent");
  await waitFor("status picker open", () => tab.app.state.structurePicker && tab.app.state.structurePicker.commandId === "node.set_workflow_state");
  const firstOption = tab.doc.activeElement;
  assert.ok(firstOption && firstOption.getAttribute("role") === "option");
  keydown(tab, firstOption, "ArrowDown", { key: "ArrowDown" });
  const secondOption = tab.doc.activeElement;
  assert.ok(secondOption && secondOption !== firstOption);
  assert.match(allText(secondOption), /TODO/);
  await pressEnterOnFocused(tab);
  await waitFor(
    "status change confirmed",
    () => tab.app.state.detail && tab.app.state.detail.model && tab.app.state.detail.model.keyword === "TODO"
  );
  await flush();
  recordStage(stages, vaultPath, "stateTodo");
  assert.equal(tab.doc.activeElement, tab.doc.byId("detail-state-trigger"));

  main.scrollTop = 64;
  main.scrollLeft = 3;
  keydown(tab, view, "KeyP", { key: "p" });
  await waitFor("priority field editor", () => tab.app.state.fieldEditor && tab.app.state.fieldEditor.field === "priority");
  change(tab, tab.doc.byId("detail-priority-editor"), "medium");
  keydown(tab, tab.doc.byId("detail-priority-editor"), "Enter", { key: "Enter" });
  await waitFor(
    "priority confirmed",
    () => !tab.app.state.fieldEditor && tab.app.state.detail && tab.app.state.detail.model.node.priority === "B"
  );
  await flush();
  recordStage(stages, vaultPath, "priorityMedium");
  assert.equal(main.scrollTop, 64);
  assert.equal(main.scrollLeft, 3);
  assert.equal(tab.doc.activeElement.getAttribute("data-field-trigger"), "priority");

  keydown(tab, view, "KeyS", { key: "S", shiftKey: true });
  await waitFor("scheduled field editor", () => tab.app.state.fieldEditor && tab.app.state.fieldEditor.field === "scheduled");
  input(tab, tab.doc.byId("detail-scheduled-editor"), "tomorrow");
  keydown(tab, tab.doc.byId("detail-scheduled-editor"), "Enter", { key: "Enter" });
  await waitFor(
    "scheduled confirmed",
    () => !tab.app.state.fieldEditor && tab.app.state.detail && tab.app.state.detail.model.node.scheduled
  );
  await flush();
  recordStage(stages, vaultPath, "scheduled");
  assert.equal(main.scrollTop, 64);

  keydown(tab, view, "KeyD", { key: "D", shiftKey: true });
  await waitFor("deadline field editor", () => tab.app.state.fieldEditor && tab.app.state.fieldEditor.field === "deadline");
  input(tab, tab.doc.byId("detail-deadline-editor"), "2026-12-31");
  keydown(tab, tab.doc.byId("detail-deadline-editor"), "Enter", { key: "Enter" });
  await waitFor(
    "deadline confirmed",
    () => !tab.app.state.fieldEditor && tab.app.state.detail && tab.app.state.detail.model.node.deadline
  );
  await flush();
  recordStage(stages, vaultPath, "deadline");
  assert.equal(main.scrollTop, 64);

  // 5. Move to project (same-file parent) from detail via m p picker.
  keydown(tab, view, "KeyM", { key: "m" });
  keydown(tab, view, "KeyP", { key: "p" });
  await waitFor("move picker open", () => tab.app.state.structurePicker && tab.app.state.structurePicker.commandId === "node.set_parent");
  const moveOption = allElements(
    tab.doc.byId("modal-root"),
    (element) => element.classList && element.classList.contains("exp-structure-option") && /Project launch/.test(allText(element))
  )[0];
  assert.ok(moveOption, "missing project move option");
  moveOption.focus();
  await pressEnterOnFocused(tab);
  await waitFor(
    "move confirmed",
    () =>
      tab.app.state.structurePending === false &&
      tab.app.state.detail &&
      tab.app.state.detail.model &&
      tab.app.state.detail.model.node.parent_id === "project-launch"
  );
  await flush();
  recordStage(stages, vaultPath, "moveToProject");
  assert.equal(tab.app.state.route.kind, "detail");
  assert.ok(
    tab.doc.activeElement === tab.doc.byId("detail-state-trigger") ||
      tab.doc.activeElement.classList.contains("exp-detail-title") ||
      allElements(tab.doc.byId("view"), (node) => node === tab.doc.activeElement).length > 0,
    `focus lost after structure edit: ${JSON.stringify(activeElementInfo(tab))}`
  );

  keydown(tab, view, "KeyE", { key: "E", shiftKey: true });
  await waitFor("effort field editor", () => tab.app.state.fieldEditor && tab.app.state.fieldEditor.field === "effort");
  input(tab, tab.doc.byId("detail-effort-editor"), "0:45");
  keydown(tab, tab.doc.byId("detail-effort-editor"), "Enter", { key: "Enter" });
  await waitFor(
    "effort confirmed",
    () => !tab.app.state.fieldEditor && tab.app.state.detail && tab.app.state.detail.model.effort === "0:45"
  );
  await flush();
  recordStage(stages, vaultPath, "effort");

  // 6. Complete and reopen from detail with x.
  keydown(tab, view, "KeyX", { key: "x" });
  await waitFor(
    "complete confirmed",
    () =>
      tab.app.state.lifecyclePending === null &&
      tab.app.state.detail &&
      tab.app.state.detail.model &&
      tab.app.state.detail.model.keyword === "DONE"
  );
  await flush();
  recordStage(stages, vaultPath, "completed");
  assert.equal(tab.doc.byId("lifecycle-feedback") ? tab.doc.byId("lifecycle-feedback").hidden : false, false);
  assert.equal(tab.doc.activeElement.classList.contains("exp-detail-title"), true);

  keydown(tab, view, "KeyX", { key: "x" });
  await waitFor(
    "reopen confirmed",
    () =>
      tab.app.state.lifecyclePending === null &&
      tab.app.state.detail &&
      tab.app.state.detail.model &&
      tab.app.state.detail.model.keyword === "TODO"
  );
  await flush();
  recordStage(stages, vaultPath, "reopened");
  assert.equal(tab.app.state.detail.model.node.id, capturedId);

  // 7. Duplicate subtree from detail with Alt+P (fresh UUIDv7, internal links/bytes preserved).
  keydown(tab, view, "KeyP", { key: "π", altKey: true });
  await waitFor(
    "duplicate confirmed",
    () =>
      tab.app.state.treePending === null &&
      tab.app.state.route.kind === "detail" &&
      tab.app.state.detail &&
      tab.app.state.detail.model &&
      tab.app.state.detail.model.node.id !== capturedId
  );
  await flush();
  const duplicateId = String(tab.app.state.detail.model.node.id);
  assert.notEqual(duplicateId, capturedId);
  assert.match(duplicateId, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  recordStage(stages, vaultPath, "duplicated");
  assert.ok(stages.duplicated["inbox.org"].text.includes(`:ID: ${duplicateId}\r\n`));
  assert.equal(tab.doc.activeElement !== tab.doc.body, true);

  // 8. Delete duplicate from detail with d d after preview confirmation; undo/redo exact bytes.
  keydown(tab, view, "KeyD", { key: "d" });
  keydown(tab, view, "KeyD", { key: "d" });
  await waitFor("delete confirm dialog", () => Boolean(tab.app.state.deleteConfirm));
  await flush();
  assert.match(allText(tab.doc.byId("modal-root")), /Delete task\?/);
  assert.equal(tab.doc.activeElement.id, "delete-confirm-cancel");
  keydown(tab, tab.doc.activeElement, "Tab", { key: "Tab" });
  await flush();
  await pressEnterOnFocused(tab);
  await waitFor(
    "duplicate deleted and returned to outline",
    () =>
      tab.app.state.treePending === null &&
      tab.app.state.route.kind === "view" &&
      !workspaceNodeById(tab, duplicateId)
  );
  await flush();
  recordStage(stages, vaultPath, "duplicateDeleted");
  assert.equal(tab.app.state.selectedKey, nodeKey(workspaceNodeById(tab, capturedId)));

  keydown(tab, view, "KeyZ", { key: "z", metaKey: true });
  await waitFor("delete undo restored duplicate", () => Boolean(workspaceNodeById(tab, duplicateId)));
  await flush();
  recordStage(stages, vaultPath, "duplicateDeleteUndone");
  assert.equal(stages.duplicateDeleteUndone["inbox.org"].text, stages.duplicated["inbox.org"].text);
  assert.equal(tab.app.state.selectedKey, nodeKey(workspaceNodeById(tab, duplicateId)));

  keydown(tab, view, "KeyZ", { key: "z", metaKey: true, shiftKey: true });
  await waitFor("delete redo removed duplicate", () => !workspaceNodeById(tab, duplicateId));
  await flush();
  recordStage(stages, vaultPath, "duplicateDeleteRedone");
  assert.equal(stages.duplicateDeleteRedone["inbox.org"].text, stages.reopened["inbox.org"].text);

  keydown(tab, view, "KeyZ", { key: "z", metaKey: true });
  await waitFor("delete undone again", () => Boolean(workspaceNodeById(tab, duplicateId)));
  await flush();
  recordStage(stages, vaultPath, "duplicateRestoredAgain");
  assert.equal(stages.duplicateRestoredAgain["inbox.org"].text, stages.duplicated["inbox.org"].text);

  // 9. Delete the original captured task from outline, then full undo/redo chain checks.
  await selectRowByKeyboard(tab, capturedId);
  keydown(tab, view, "KeyD", { key: "d" });
  keydown(tab, view, "KeyD", { key: "d" });
  await waitFor("delete original confirm", () => Boolean(tab.app.state.deleteConfirm));
  await flush();
  keydown(tab, tab.doc.activeElement, "Tab", { key: "Tab" });
  await flush();
  await pressEnterOnFocused(tab);
  await waitFor("original deleted", () => tab.app.state.treePending === null && !workspaceNodeById(tab, capturedId));
  await flush();
  recordStage(stages, vaultPath, "originalDeleted");
  assert.ok(workspaceNodeById(tab, duplicateId));

  // Undo the whole mutation chain back to the initial vault bytes, checking each step.
  const chain = [
    "initial",
    "managedCapture",
    "titleEdit",
    "stateTodo",
    "priorityMedium",
    "scheduled",
    "deadline",
    "moveToProject",
    "effort",
    "completed",
    "reopened",
    "duplicated",
    "originalDeleted",
  ];
  for (let index = chain.length - 1; index >= 1; index -= 1) {
    const expected = chain[index - 1];
    keydown(tab, view, "KeyZ", { key: "z", metaKey: true });
    await waitFor(
      `undo to ${expected}`,
      () =>
        !tab.app.state.historyPending &&
        !tab.app.state.reloading &&
        readStage(vaultPath)["inbox.org"].text === stages[expected]["inbox.org"].text
    );
    await flush();
  }
  assert.equal(readStage(vaultPath)["inbox.org"].text, stages.initial["inbox.org"].text);
  assert.equal(tab.app.state.history.canUndo(), false);
  recordStage(stages, vaultPath, "allUndone");

  // Redo the entire chain back to the final deleted-original state.
  for (let index = 1; index < chain.length; index += 1) {
    const expected = chain[index];
    keydown(tab, view, "KeyZ", { key: "z", metaKey: true, shiftKey: true });
    await waitFor(
      `redo to ${expected}`,
      () =>
        !tab.app.state.historyPending &&
        !tab.app.state.reloading &&
        readStage(vaultPath)["inbox.org"].text === stages[expected]["inbox.org"].text
    );
    await flush();
  }
  assert.equal(tab.app.state.history.canRedo(), false);
  recordStage(stages, vaultPath, "allRedone");
  assert.equal(stages.allRedone["inbox.org"].text, stages.originalDeleted["inbox.org"].text);

  // 10. Stale second tab: BroadcastChannel propagation, draft preservation, explicit reload/reapply.
  const tabB = createTab(env, { label: "B", path: "/outline", retryPrefix: "B" });
  await connectTab(tabB, env);
  assert.ok(workspaceNodeById(tabB, duplicateId));
  const viewB = tabB.doc.byId("view");
  await selectRowByKeyboard(tabB, duplicateId);
  keydown(tabB, viewB, "KeyE", { key: "e" });
  await waitFor("B title editor open", () => tabB.app.state.inlineEditor && tabB.doc.byId("edit-title").value === "Renamed journey task");
  input(tabB, tabB.doc.byId("edit-title"), "Tab B draft");

  // A edits and saves the same node.
  await selectRowByKeyboard(tab, duplicateId);
  keydown(tab, view, "KeyE", { key: "e" });
  await waitFor("A title editor open", () => tab.app.state.inlineEditor && tab.doc.byId("edit-title").value === "Renamed journey task");
  input(tab, tab.doc.byId("edit-title"), "Tab A title");
  keydown(tab, tab.doc.byId("edit-title"), "Enter", { key: "Enter", metaKey: true });
  await waitFor("A title saved", () => stages && !tab.app.state.inlineEditor && readStage(vaultPath)["inbox.org"].text.includes("Tab A title"));
  await flush();
  recordStage(stages, vaultPath, "tabATitle");

  // B receives the vault-changed broadcast and marks stale without clearing its dirty draft.
  await waitFor("B marked stale by BroadcastChannel", () => tabB.app.state.stale === true);
  assert.equal(tabB.app.state.inlineEditor.draft, "Tab B draft");
  assert.equal(tabB.doc.byId("edit-title").value, "Tab B draft");
  assert.match(tabB.doc.byId("stale").textContent, /changed in another tab/i);
  const storedDraftKey = Array.from(env.storage.data.keys()).find((key) => key.startsWith("exponential.web.drafts."));
  assert.ok(storedDraftKey);
  const storedDraft = env.storage.data.get(storedDraftKey);
  assert.ok(storedDraft.includes("Tab B draft"));
  assert.equal(storedDraft.includes(token), false);
  const beforeStaleAttempt = tabB.requests.filter((entry) => entry.method === "node.edit_title").length;
  keydown(tabB, tabB.doc.byId("edit-title"), "Enter", { key: "Enter", metaKey: true });
  await flush();
  assert.equal(tabB.requests.filter((entry) => entry.method === "node.edit_title").length, beforeStaleAttempt);
  assert.ok(readStage(vaultPath)["inbox.org"].text.includes("Tab A title"));
  assert.equal(readStage(vaultPath)["inbox.org"].text.includes("Tab B draft"), false);
  recordStage(stages, vaultPath, "staleSecondTabRefused");

  // Explicit Reload latest in B keeps draft, refreshes to A's title, then explicit reapply succeeds.
  const inlineReloadB = byClass(viewB, "exp-inline-title-reload")[0];
  assert.ok(inlineReloadB && !inlineReloadB.hidden);
  inlineReloadB.focus();
  await pressEnterOnFocused(tabB);
  await waitFor("B explicit reload completed", () => tabB.app.state.stale === false && !tabB.app.state.reloading);
  await flush();
  assert.equal(tabB.doc.byId("edit-title").value, "Tab B draft");
  assert.ok(allText(viewB).includes("Tab A title"));
  recordStage(stages, vaultPath, "secondTabReloaded");
  assert.equal(stages.secondTabReloaded["inbox.org"].text, stages.tabATitle["inbox.org"].text);
  keydown(tabB, tabB.doc.byId("edit-title"), "Enter", { key: "Enter", metaKey: true });
  await waitFor("B reapply confirmed", () => !tabB.app.state.inlineEditor && readStage(vaultPath)["inbox.org"].text.includes("Tab B draft"));
  await flush();
  recordStage(stages, vaultPath, "secondTabReapplied");
  assert.equal(await tabB.doc.byId("stale").hidden, true);

  // Raw external writer (no BroadcastChannel) causes stale preview refusal in B; draft stays.
  const currentInbox = readStage(vaultPath);
  const scope = (await rawRpc(env, "mutations.retry_scope", {})).retry_scope;
  await rawRpc(env, "node.edit_title", {
    retry_scope: scope,
    retry_key: "raw-external-title",
    id: duplicateId,
    expected_revision: currentInbox["inbox.org"].revision,
    title: "Raw external title",
    actor_label: "journey-raw-writer",
  });
  recordStage(stages, vaultPath, "rawExternalTitle");
  keydown(tabB, viewB, "KeyE", { key: "e" });
  await waitFor("B editor reopened", () => tabB.app.state.inlineEditor && tabB.doc.byId("edit-title").value === "Tab B draft");
  input(tabB, tabB.doc.byId("edit-title"), "B stale conflict draft");
  const editsBefore = tabB.requests.filter((entry) => entry.method === "node.edit_title").length;
  keydown(tabB, tabB.doc.byId("edit-title"), "Enter", { key: "Enter", metaKey: true });
  await waitFor("B stale preview refused", () => tabB.app.state.stale === true && tabB.app.state.commandFeedback && tabB.app.state.commandFeedback.phase === "stale");
  await flush();
  assert.equal(tabB.requests.filter((entry) => entry.method === "node.edit_title").length, editsBefore);
  assert.equal(tabB.doc.byId("edit-title").value, "B stale conflict draft");
  assert.match(tabB.app.state.editNotice, /This file changed/);
  assert.equal(readStage(vaultPath)["inbox.org"].text.includes("B stale conflict draft"), false);
  recordStage(stages, vaultPath, "stalePreviewRefused");
  assert.equal(stages.stalePreviewRefused["inbox.org"].text, stages.rawExternalTitle["inbox.org"].text);

  // Explicit Reload latest then resubmit succeeds against fresh revision.
  const inlineReloadStaleB = byClass(viewB, "exp-inline-title-reload")[0];
  assert.ok(inlineReloadStaleB && !inlineReloadStaleB.hidden);
  inlineReloadStaleB.focus();
  await pressEnterOnFocused(tabB);
  await waitFor("B reload after stale preview", () => tabB.app.state.stale === false && !tabB.app.state.reloading);
  await flush();
  assert.equal(tabB.doc.byId("edit-title").value, "B stale conflict draft");
  keydown(tabB, tabB.doc.byId("edit-title"), "Enter", { key: "Enter", metaKey: true });
  await waitFor("B stale resubmit confirmed", () => !tabB.app.state.inlineEditor && readStage(vaultPath)["inbox.org"].text.includes("B stale conflict draft"));
  await flush();
  recordStage(stages, vaultPath, "staleResubmitted");
  assert.equal(tabB.app.state.history.canUndo(), true);

  // Undo in B restores the raw external title exactly.
  keydown(tabB, tabB.doc.byId("view"), "KeyZ", { key: "z", metaKey: true });
  await waitFor("B undo restores external title", () => readStage(vaultPath)["inbox.org"].text.includes("Raw external title"));
  await flush();
  recordStage(stages, vaultPath, "staleUndone");
  assert.equal(stages.staleUndone["inbox.org"].text, stages.rawExternalTitle["inbox.org"].text);
  assert.equal(stages.staleUndone["work.org"].text, stages.initial["work.org"].text);

  const result = {
    capturedId,
    duplicateId,
    stages,
  };
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error && error.stack ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
