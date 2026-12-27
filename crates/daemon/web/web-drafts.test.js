"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createApp } = require("./app.js");

const DRAFT_KEY = "exponential.web.drafts.vault-1";
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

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
    for (const listener of (this.listeners.get("click") || []).slice()) {
      await listener(event);
    }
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
      ["modal-root", "div", {}],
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
    const listeners = this.listeners.get(type) || [];
    this.listeners.set(
      type,
      listeners.filter((entry) => entry !== listener)
    );
  }

  emit(type, event) {
    for (const listener of (this.listeners.get(type) || []).slice()) listener(event);
  }

  byId(id) {
    return this.elements.get(id);
  }
}

function allText(node) {
  if (typeof node === "string") return node;
  if (!node) return "";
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

function byClass(node, className) {
  return allElements(node, (element) => element.classList && element.classList.contains(className));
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
    editing: true,
    files: [{ path: "TODO.org", revision }],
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

function createServer(snapshot, options = {}) {
  const state = {
    snapshot,
    calls: [],
    ledger: new Map(),
    writes: 0,
    vaultId: options.vaultId || "vault-1",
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
        return rpcResponse({ commands: ["node.edit_title"] });
      case "system.capabilities":
        return rpcResponse({
          protocol: 1,
          vault: state.snapshot.vault,
          vault_id: state.vaultId,
          flags: { editing: true, previews: true },
          methods: ["vault.snapshot", "mutations.retry_scope", "node.edit_title", "command.preview"],
          limits: {},
        });
      case "mutations.retry_scope":
        return rpcResponse({ retry_scope: "scope-1" });
      case "diagnostics.list":
        return rpcResponse({
          vault: state.snapshot.vault,
          coordination_checked: true,
          count: 0,
          diagnostics: [],
        });
      case "vault.snapshot":
        if (
          request.params &&
          request.params.known_revision === state.snapshot.snapshot_revision
        ) {
          return rpcResponse({
            unchanged: true,
            snapshot_revision: state.snapshot.snapshot_revision,
            today: state.snapshot.today,
          });
        }
        return rpcResponse(state.snapshot);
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
        const file = node
          ? state.snapshot.files.find((entry) => entry.path === node.path)
          : null;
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
        const file = node
          ? state.snapshot.files.find((entry) => entry.path === node.path)
          : null;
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
    pending() {
      return tasks.size;
    },
  };
}

function createChannelBus() {
  const channels = new Set();
  class Channel {
    constructor() {
      this.listeners = [];
      channels.add(this);
    }
    addEventListener(type, listener) {
      if (type === "message") this.listeners.push(listener);
    }
    postMessage(data) {
      for (const channel of Array.from(channels)) {
        if (channel === this) continue;
        for (const listener of channel.listeners.slice()) listener({ data });
      }
    }
    close() {
      channels.delete(this);
    }
  }
  return { Channel, channels };
}

async function settle() {
  for (let index = 0; index < 16; index += 1) await Promise.resolve();
}

function setup(server, options = {}) {
  const doc = new FakeDocument();
  const clock = options.clock || createClock();
  const storage = options.storage || memoryStorage();
  const clipboard = options.clipboard || {
    writes: [],
    async writeText(value) {
      this.writes.push(String(value));
    },
  };
  let retryCounter = 0;
  const prefix = options.retryPrefix || "retry";
  const winListeners = new Map();
  const win = {
    navigator: { platform: "MacIntel", clipboard },
    crypto: {
      randomUUID: () => {
        retryCounter += 1;
        return `${prefix}-${retryCounter}`;
      },
    },
    addEventListener(type, listener) {
      const list = winListeners.get(type) || [];
      list.push(listener);
      winListeners.set(type, list);
    },
    removeEventListener(type, listener) {
      const list = winListeners.get(type) || [];
      winListeners.set(
        type,
        list.filter((entry) => entry !== listener)
      );
    },
    dispatchEvent(event) {
      for (const listener of (winListeners.get(event.type) || []).slice()) listener(event);
      return true;
    },
  };
  if (options.storageAccessThrows) {
    Object.defineProperty(win, "localStorage", {
      configurable: true,
      get() {
        throw new Error("storage access denied");
      },
    });
  } else {
    win.localStorage = storage;
  }
  if (options.bus) win.BroadcastChannel = options.bus.Channel;
  const app = createApp({
    document: doc,
    window: win,
    fetch: (url, init) => {
      const request = JSON.parse(init.body);
      return server.handle(request);
    },
    schedule: () => ({ callback: () => {} }),
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: options.now || (() => new Date(2026, 11, 27, 12, 0, 0)),
  });
  return { doc, app, clock, storage, win, clipboard, server };
}

async function connect(harness) {
  harness.doc.byId("token").value = "secret-token";
  await harness.doc.byId("connect").click();
  await settle();
}

async function selectTask(harness) {
  const tab = harness.doc
    .byId("tabs")
    .children.find((button) => button.textContent === "Outline");
  assert.ok(tab, "missing Outline tab");
  await tab.click();
  const node = byClass(harness.doc.byId("view"), "node")[0];
  assert.ok(node, "missing task row");
  await node.click();
  assert.equal(harness.doc.byId("edit-panel").hidden, false);
}

async function openEditor(harness) {
  await harness.app.executeCommand(
    "node.edit_title",
    { kind: "nodes", ids: ["task-1"], count: 1 },
    { source: "key", args: {} }
  );
  assert.equal(harness.app.engine.topLayer().kind, "editor");
}

function typeTitle(harness, value) {
  const input = harness.doc.byId("edit-title");
  input.value = value;
  input.emit("input", { target: input });
}

function storedEnvelope(storage, key = DRAFT_KEY) {
  const raw = storage.getItem(key);
  return raw === null ? null : JSON.parse(raw);
}

function seedDrafts(storage, drafts, key = DRAFT_KEY) {
  storage.setItem(
    key,
    JSON.stringify({
      schema: "exponential.web.drafts",
      schemaVersion: 1,
      drafts,
    })
  );
}

function countCalls(server, method) {
  return server.state.calls.filter((call) => call.method === method).length;
}

function draftButton(doc, action) {
  return allElements(
    doc.byId("drafts-list"),
    (element) =>
      typeof element.getAttribute === "function" &&
      element.getAttribute("data-draft-action") === action
  )[0];
}

test("edit drafts debounce 300 ms, store only non-empty text locally and never write vault bytes", async () => {
  const server = createServer(makeSnapshot());
  const harness = setup(server);
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);

  typeTitle(harness, "Draft title");
  assert.equal(harness.clock.pending(), 1);
  assert.equal(harness.storage.getItem(DRAFT_KEY), null);
  assert.equal(harness.doc.byId("drafts-section").hidden, true);

  harness.clock.advance(299);
  assert.equal(harness.storage.getItem(DRAFT_KEY), null);
  assert.equal(harness.doc.byId("drafts-section").hidden, true);
  harness.clock.advance(1);

  const envelope = storedEnvelope(harness.storage);
  assert.ok(envelope);
  assert.equal(envelope.schema, "exponential.web.drafts");
  assert.equal(envelope.schemaVersion, 1);
  assert.equal(envelope.drafts.length, 1);
  const draft = envelope.drafts[0];
  assert.equal(draft.kind, "edit");
  assert.equal(draft.target, "task-1");
  assert.equal(draft.field, "title");
  assert.equal(draft.content, "Draft title");
  assert.deepEqual(draft.base_revisions, { "TODO.org": "file-rev-1" });
  assert.equal(draft.expires_at - draft.updated_at, SEVEN_DAYS_MS);
  assert.equal(new Set(harness.storage.data.keys()).size, 1);
  const raw = harness.storage.getItem(DRAFT_KEY);
  for (const forbidden of [
    "secret-token",
    "snapshot_revision",
    "\"nodes\"",
    "\"views\"",
    "Alpha",
  ]) {
    assert.equal(raw.includes(forbidden), false, `draft storage leaked ${forbidden}`);
  }
  assert.equal(countCalls(server, "command.preview"), 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);
  assert.equal(server.state.writes, 0);

  assert.equal(harness.doc.byId("drafts-section").hidden, false);
  const text = allText(harness.doc.byId("drafts-list"));
  assert.match(text, /Draft title/);
  assert.match(text, /Draft saved locally/);
  assert.ok(draftButton(harness.doc, "recover"));
  assert.equal(draftButton(harness.doc, "compare"), undefined);

  typeTitle(harness, "");
  assert.equal(harness.clock.pending(), 0);
  assert.equal(harness.storage.getItem(DRAFT_KEY), null);
  assert.equal(harness.doc.byId("drafts-section").hidden, true);
  assert.equal(harness.app.state.localDrafts.has("task-1"), false);
  assert.equal(server.state.writes, 0);
});

test("saved drafts recover across reload and restart, then expire after seven days", async () => {
  let currentTime = new Date(2026, 11, 27, 12, 0, 0).getTime();
  let server = createServer(makeSnapshot());
  const storage = memoryStorage();
  const first = setup(server, { storage, now: () => new Date(currentTime) });
  await connect(first);
  await selectTask(first);
  await openEditor(first);
  typeTitle(first, "Recover me");
  first.clock.advance(300);
  assert.equal(storedEnvelope(storage).drafts[0].content, "Recover me");
  assert.equal(server.state.writes, 0);

  server = createServer(makeSnapshot());
  const restarted = setup(server, { storage, now: () => new Date(currentTime) });
  await connect(restarted);
  assert.equal(restarted.doc.byId("drafts-section").hidden, false);
  assert.match(allText(restarted.doc.byId("drafts-list")), /Recover me/);
  assert.equal(restarted.app.state.localDrafts.get("task-1"), "Recover me");
  await selectTask(restarted);
  await openEditor(restarted);
  assert.equal(restarted.doc.byId("edit-title").value, "Recover me");
  assert.match(restarted.doc.byId("edit-status").textContent, /Recovered local draft/);
  assert.equal(countCalls(server, "node.edit_title"), 0);
  assert.equal(server.state.writes, 0);

  currentTime += SEVEN_DAYS_MS;
  server = createServer(makeSnapshot());
  const expired = setup(server, { storage, now: () => new Date(currentTime) });
  await connect(expired);
  assert.equal(expired.app.state.drafts.length, 0);
  assert.equal(expired.doc.byId("drafts-section").hidden, true);
  assert.equal(storage.getItem(DRAFT_KEY), null);
  await selectTask(expired);
  await openEditor(expired);
  assert.equal(expired.doc.byId("edit-title").value, "Alpha");
  assert.equal(server.state.writes, 0);
});

test("external edit marks a draft stale with compare, copy and never auto-applies before explicit reload and reapply", async () => {
  const server = createServer(makeSnapshot());
  const harness = setup(server);
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);
  typeTitle(harness, "Draft");
  harness.clock.advance(300);

  server.state.snapshot = makeSnapshot({
    title: "External",
    revision: "file-rev-2",
    snapshotRevision: "snap-2",
  });
  await harness.app.checkConnection();
  await settle();
  assert.equal(harness.app.state.stale, true);
  assert.equal(harness.doc.byId("edit-title").value, "Draft");
  assert.equal(harness.app.state.localDrafts.get("task-1"), "Draft");
  assert.equal(storedEnvelope(harness.storage).drafts[0].base_revisions["TODO.org"], "file-rev-1");
  assert.equal(harness.doc.byId("drafts-section").hidden, false);
  const staleItem = allElements(
    harness.doc.byId("drafts-list"),
    (element) => element.getAttribute && element.getAttribute("data-draft-stale") === "true"
  )[0];
  assert.ok(staleItem, "stale draft marker");
  assert.equal(draftButton(harness.doc, "recover"), undefined);
  assert.ok(draftButton(harness.doc, "compare"));
  assert.ok(draftButton(harness.doc, "copy"));
  assert.ok(draftButton(harness.doc, "discard"));
  assert.equal(countCalls(server, "node.edit_title"), 0);
  assert.equal(server.state.writes, 0);

  const callsBeforeCompare = server.state.calls.length;
  await draftButton(harness.doc, "compare").click();
  assert.equal(harness.doc.byId("draft-compare").hidden, false);
  const compareText = allText(harness.doc.byId("draft-compare"));
  assert.match(compareText, /Draft/);
  assert.match(compareText, /Alpha/);
  assert.match(compareText, /TODO\.org: draft file-rev-1/);
  assert.match(compareText, /not be applied automatically/);
  assert.equal(server.state.calls.length, callsBeforeCompare);
  assert.equal(server.state.writes, 0);

  await draftButton(harness.doc, "copy").click();
  await settle();
  assert.deepEqual(harness.clipboard.writes, ["Draft"]);
  assert.equal(harness.doc.byId("announcer").textContent, "Draft text copied.");

  await harness.doc.byId("reload").click();
  await settle();
  assert.equal(harness.app.state.stale, false);
  assert.ok(allText(harness.doc.byId("view")).includes("External"));
  assert.equal(harness.doc.byId("edit-title").value, "Draft");
  assert.equal(harness.app.state.localDrafts.get("task-1"), "Draft");
  assert.equal(storedEnvelope(harness.storage).drafts[0].base_revisions["TODO.org"], "file-rev-1");
  assert.equal(countCalls(server, "node.edit_title"), 0);
  assert.equal(server.state.writes, 0);

  assert.equal(harness.doc.byId("draft-compare").hidden, false);
  const refreshedCompare = allText(harness.doc.byId("draft-compare"));
  assert.match(refreshedCompare, /Current authoritative title/);
  assert.match(refreshedCompare, /External/);
  assert.match(refreshedCompare, /draft file-rev-1 · current file-rev-2/);

  await harness.doc.byId("save-title").click();
  await settle();
  const previewCalls = server.state.calls.filter((call) => call.method === "command.preview");
  const applyCalls = server.state.calls.filter((call) => call.method === "node.edit_title");
  assert.equal(previewCalls.length, 1);
  assert.equal(applyCalls.length, 1);
  assert.equal(applyCalls[0].params.expected_revision, "file-rev-2");
  assert.equal(applyCalls[0].params.title, "Draft");
  assert.equal(server.state.snapshot.nodes[0].title, "Draft");
  assert.equal(server.state.writes, 1);
  assert.ok(allText(harness.doc.byId("view")).includes("Draft"));
  assert.equal(harness.app.state.localDrafts.has("task-1"), false);
  assert.equal(harness.storage.getItem(DRAFT_KEY), null);
  assert.equal(harness.doc.byId("drafts-section").hidden, true);
});

test("stale preview keeps stored draft and editor content across explicit reload and resubmit", async () => {
  const server = createServer(makeSnapshot());
  const harness = setup(server);
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);
  typeTitle(harness, "Draft");
  harness.clock.advance(300);

  server.state.snapshot = makeSnapshot({
    title: "External",
    revision: "file-rev-2",
    snapshotRevision: "snap-2",
  });
  await harness.doc.byId("save-title").click();
  await settle();
  assert.equal(countCalls(server, "command.preview"), 1);
  assert.equal(countCalls(server, "node.edit_title"), 0);
  assert.equal(harness.app.state.commandFeedback.phase, "stale");
  assert.equal(harness.doc.byId("edit-title").value, "Draft");
  assert.equal(harness.app.state.localDrafts.get("task-1"), "Draft");
  assert.equal(storedEnvelope(harness.storage).drafts[0].content, "Draft");
  assert.equal(storedEnvelope(harness.storage).drafts[0].base_revisions["TODO.org"], "file-rev-1");
  assert.equal(harness.doc.byId("edit-status").textContent, "This file changed. Your draft is here.");
  assert.equal(harness.doc.byId("drafts-section").hidden, false);
  const staleItem = allElements(
    harness.doc.byId("drafts-list"),
    (element) => element.getAttribute && element.getAttribute("data-draft-stale") === "true"
  )[0];
  assert.ok(staleItem);
  assert.ok(draftButton(harness.doc, "compare"));
  assert.equal(draftButton(harness.doc, "recover"), undefined);
  assert.equal(server.state.writes, 0);

  await harness.doc.byId("reload").click();
  await settle();
  assert.equal(harness.doc.byId("stale").hidden, true);
  assert.ok(allText(harness.doc.byId("view")).includes("External"));
  assert.equal(harness.doc.byId("edit-title").value, "Draft");
  assert.equal(harness.app.state.localDrafts.get("task-1"), "Draft");
  assert.equal(storedEnvelope(harness.storage).drafts[0].base_revisions["TODO.org"], "file-rev-1");

  await harness.doc.byId("save-title").click();
  await settle();
  assert.equal(countCalls(server, "node.edit_title"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "Draft");
  assert.equal(harness.storage.getItem(DRAFT_KEY), null);
  assert.equal(harness.doc.byId("drafts-section").hidden, true);
});

test("discarding a stale draft removes it locally and leaves the vault unchanged", async () => {
  const server = createServer(makeSnapshot());
  const harness = setup(server);
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);
  typeTitle(harness, "Draft");
  harness.clock.advance(300);
  server.state.snapshot = makeSnapshot({
    title: "External",
    revision: "file-rev-2",
    snapshotRevision: "snap-2",
  });
  await harness.app.checkConnection();
  await settle();
  assert.equal(harness.app.state.stale, true);
  assert.equal(harness.doc.byId("drafts-section").hidden, false);

  await draftButton(harness.doc, "discard").click();
  await settle();
  assert.equal(harness.storage.getItem(DRAFT_KEY), null);
  assert.equal(harness.doc.byId("drafts-section").hidden, true);
  assert.equal(harness.app.state.localDrafts.has("task-1"), false);
  assert.equal(harness.doc.byId("edit-title").value, "Alpha");
  assert.equal(server.state.snapshot.nodes[0].title, "External");
  assert.equal(server.state.writes, 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);
});

test("multi-tab writes invalidate a stale draft without overwriting the dirty editor or auto-applying", async () => {
  const storage = memoryStorage();
  const bus = createChannelBus();
  const server = createServer(makeSnapshot());
  const tabA = setup(server, { storage, bus, retryPrefix: "retry-A" });
  const tabB = setup(server, { storage, bus, retryPrefix: "retry-B" });
  await connect(tabA);
  await connect(tabB);
  await selectTask(tabA);
  await selectTask(tabB);
  await openEditor(tabA);
  await openEditor(tabB);

  typeTitle(tabA, "From A");
  tabA.clock.advance(300);
  assert.equal(storedEnvelope(storage).drafts[0].content, "From A");
  assert.equal(tabB.doc.byId("drafts-section").hidden, false);
  assert.match(allText(tabB.doc.byId("drafts-list")), /From A/);
  assert.equal(server.state.writes, 0);

  typeTitle(tabB, "From B");
  await tabB.doc.byId("save-title").click();
  await settle();
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "From B");
  assert.equal(tabA.doc.byId("edit-title").value, "From A");
  assert.equal(tabA.app.state.localDrafts.get("task-1"), "From A");
  assert.equal(countCalls(server, "node.edit_title"), 1);

  await tabA.app.checkConnection();
  await settle();
  assert.equal(tabA.app.state.stale, true);
  assert.equal(tabA.doc.byId("edit-title").value, "From A");
  assert.equal(tabA.app.state.localDrafts.get("task-1"), "From A");
  const restored = storedEnvelope(storage);
  assert.equal(restored.drafts.length, 1);
  assert.equal(restored.drafts[0].content, "From A");
  assert.deepEqual(restored.drafts[0].base_revisions, { "TODO.org": "file-rev-1" });
  assert.equal(tabA.doc.byId("drafts-section").hidden, false);
  assert.ok(draftButton(tabA.doc, "compare"));
  assert.equal(draftButton(tabA.doc, "recover"), undefined);
  assert.equal(server.state.writes, 1);

  await tabA.doc.byId("reload").click();
  await settle();
  assert.ok(allText(tabA.doc.byId("view")).includes("From B"));
  assert.equal(tabA.doc.byId("edit-title").value, "From A");
  assert.equal(tabA.app.state.localDrafts.get("task-1"), "From A");
  assert.equal(storedEnvelope(storage).drafts[0].content, "From A");
  assert.equal(server.state.snapshot.nodes[0].title, "From B");
  assert.equal(server.state.writes, 1);
  assert.equal(tabA.doc.byId("drafts-section").hidden, false);
  assert.ok(draftButton(tabA.doc, "compare"));
  assert.equal(draftButton(tabA.doc, "recover"), undefined);
});

test("storage events refresh drafts across tabs only when non-empty", async () => {
  const storage = memoryStorage();
  const server = createServer(makeSnapshot());
  const tabA = setup(server, { storage });
  const tabB = setup(server, { storage });
  await connect(tabA);
  await connect(tabB);
  await selectTask(tabA);
  await openEditor(tabA);
  typeTitle(tabA, "Cross-tab");
  tabA.clock.advance(300);
  assert.equal(tabB.doc.byId("drafts-section").hidden, true);

  tabB.win.dispatchEvent({ type: "storage", key: DRAFT_KEY });
  assert.equal(tabB.doc.byId("drafts-section").hidden, false);
  assert.match(allText(tabB.doc.byId("drafts-list")), /Cross-tab/);

  await draftButton(tabA.doc, "discard").click();
  assert.equal(storage.getItem(DRAFT_KEY), null);
  tabB.win.dispatchEvent({ type: "storage", key: DRAFT_KEY });
  assert.equal(tabB.doc.byId("drafts-section").hidden, true);
  assert.equal(server.state.writes, 0);
});

test("multi-tab save events re-persist a dirty draft before reload without polling", async () => {
  const storage = memoryStorage();
  const bus = createChannelBus();
  const server = createServer(makeSnapshot());
  const tabA = setup(server, { storage, bus, retryPrefix: "retry-A" });
  const tabB = setup(server, { storage, bus, retryPrefix: "retry-B" });
  await connect(tabA);
  await connect(tabB);
  await selectTask(tabA);
  await selectTask(tabB);
  await openEditor(tabA);
  await openEditor(tabB);

  typeTitle(tabA, "From A");
  tabA.clock.advance(300);
  assert.equal(storedEnvelope(storage).drafts[0].content, "From A");

  typeTitle(tabB, "From B");
  await tabB.doc.byId("save-title").click();
  await settle();
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "From B");
  assert.equal(countCalls(server, "node.edit_title"), 1);
  assert.equal(tabA.app.state.stale, true);
  assert.match(tabA.doc.byId("stale").textContent, /changed in another tab/);
  assert.equal(tabA.doc.byId("edit-title").value, "From A");
  assert.equal(tabA.app.state.localDrafts.get("task-1"), "From A");
  const afterEvents = storedEnvelope(storage);
  assert.equal(afterEvents.drafts.length, 1);
  assert.equal(afterEvents.drafts[0].content, "From A");
  assert.deepEqual(afterEvents.drafts[0].base_revisions, { "TODO.org": "file-rev-1" });
  assert.equal(tabA.doc.byId("drafts-section").hidden, false);
  assert.match(allText(tabA.doc.byId("drafts-list")), /From A/);

  await tabA.doc.byId("reload").click();
  await settle();
  assert.ok(allText(tabA.doc.byId("view")).includes("From B"));
  assert.equal(tabA.doc.byId("edit-title").value, "From A");
  assert.equal(tabA.app.state.localDrafts.get("task-1"), "From A");
  assert.equal(storedEnvelope(storage).drafts[0].content, "From A");
  assert.equal(tabA.doc.byId("drafts-section").hidden, false);
  const staleItem = allElements(
    tabA.doc.byId("drafts-list"),
    (element) => element.getAttribute && element.getAttribute("data-draft-stale") === "true"
  )[0];
  assert.ok(staleItem);
  assert.equal(server.state.writes, 1);

  const restarted = setup(server, { storage, bus, retryPrefix: "restart" });
  await connect(restarted);
  assert.equal(restarted.doc.byId("drafts-section").hidden, false);
  assert.match(allText(restarted.doc.byId("drafts-list")), /From A/);
  assert.equal(server.state.writes, 1);
});

test("discarding a stored draft keeps a newer dirty editor draft and persists it", async () => {
  const storage = memoryStorage();
  const server = createServer(makeSnapshot());
  const harness = setup(server, { storage });
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);
  typeTitle(harness, "Older draft");
  harness.clock.advance(300);
  assert.equal(storedEnvelope(storage).drafts[0].content, "Older draft");

  typeTitle(harness, "Newer draft");
  await draftButton(harness.doc, "discard").click();
  assert.equal(harness.doc.byId("edit-title").value, "Newer draft");
  assert.equal(harness.app.state.localDrafts.get("task-1"), "Newer draft");
  assert.equal(harness.app.state.editBases.has("task-1"), true);
  assert.equal(storage.getItem(DRAFT_KEY), null);
  assert.match(harness.doc.byId("announcer").textContent, /newer editor draft kept/);

  harness.clock.advance(300);
  assert.equal(storedEnvelope(storage).drafts[0].content, "Newer draft");
  assert.equal(server.state.writes, 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);
});

test("switching vault identity clears session draft and base state before loading the new vault", async () => {
  const storage = memoryStorage();
  const server = createServer(makeSnapshot());
  const harness = setup(server, { storage });
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);
  typeTitle(harness, "Vault one draft");
  harness.clock.advance(300);
  assert.ok(storedEnvelope(storage, "exponential.web.drafts.vault-1"));

  server.state.vaultId = "vault-2";
  server.state.snapshot = makeSnapshot({
    vault: "OtherVault",
    title: "Other title",
    revision: "file-rev-other",
    snapshotRevision: "snap-other",
  });
  await connect(harness);
  assert.equal(harness.app.state.draftVaultKey, "vault-2");
  assert.equal(harness.app.state.localDrafts.size, 0);
  assert.equal(harness.app.state.editBases.size, 0);
  assert.equal(harness.app.state.drafts.length, 0);
  assert.equal(harness.doc.byId("drafts-section").hidden, true);
  assert.equal(harness.doc.byId("edit-title").value, "Other title");
  assert.equal(harness.doc.byId("edit-title").value.includes("Vault one draft"), false);
  assert.ok(storedEnvelope(storage, "exponential.web.drafts.vault-1"));
  assert.equal(storage.getItem("exponential.web.drafts.vault-2"), null);

  await openEditor(harness);
  typeTitle(harness, "Vault two draft");
  harness.clock.advance(300);
  const second = storedEnvelope(storage, "exponential.web.drafts.vault-2");
  assert.equal(second.drafts[0].content, "Vault two draft");
  assert.deepEqual(second.drafts[0].base_revisions, { "TODO.org": "file-rev-other" });
  const first = storedEnvelope(storage, "exponential.web.drafts.vault-1");
  assert.equal(first.drafts[0].content, "Vault one draft");
  assert.match(allText(harness.doc.byId("drafts-list")), /Vault two draft/);
});

test("stored drafts with missing base revisions or missing targets are stale and never recoverable", async () => {
  const storage = memoryStorage();
  const now = 1_790_000_000_000;
  seedDrafts(storage, [
    {
      kind: "edit",
      target: "task-1",
      field: "title",
      content: "Legacy draft",
      created_at: now,
      updated_at: now,
      expires_at: 4_102_444_800_000,
    },
    {
      kind: "edit",
      target: "missing-node",
      field: "title",
      content: "Missing node draft",
      base_revisions: { "TODO.org": "file-rev-1" },
      created_at: now,
      updated_at: now,
      expires_at: 4_102_444_800_000,
    },
  ]);
  const server = createServer(makeSnapshot());
  const harness = setup(server, { storage });
  await connect(harness);
  assert.equal(harness.doc.byId("drafts-section").hidden, false);
  const staleItems = allElements(
    harness.doc.byId("drafts-list"),
    (element) => element.getAttribute && element.getAttribute("data-draft-stale") === "true"
  );
  assert.equal(staleItems.length, 2);
  assert.equal(draftButton(harness.doc, "recover"), undefined);
  assert.equal(allElements(harness.doc.byId("drafts-list"), (el) => el.getAttribute && el.getAttribute("data-draft-action") === "compare").length, 2);
  assert.equal(allElements(harness.doc.byId("drafts-list"), (el) => el.getAttribute && el.getAttribute("data-draft-action") === "copy").length, 2);
  assert.equal(allElements(harness.doc.byId("drafts-list"), (el) => el.getAttribute && el.getAttribute("data-draft-action") === "discard").length, 2);
  const text = allText(harness.doc.byId("drafts-list"));
  assert.match(text, /Based on an older revision/);
  assert.equal(text.includes("Draft saved locally"), false);
  assert.equal(server.state.writes, 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);
});

test("typing after a clean editor reload uses the accepted snapshot revision as draft base", async () => {
  const storage = memoryStorage();
  const server = createServer(makeSnapshot());
  const harness = setup(server, { storage });
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);
  assert.equal(harness.app.state.editBases.size, 0);

  server.state.snapshot = makeSnapshot({
    title: "External",
    revision: "file-rev-2",
    snapshotRevision: "snap-2",
  });
  await harness.doc.byId("reload").click();
  await settle();
  assert.equal(harness.doc.byId("edit-title").value, "External");
  assert.equal(harness.app.state.editBases.has("task-1"), false);

  typeTitle(harness, "Fresh after reload");
  harness.clock.advance(300);
  const draft = storedEnvelope(storage).drafts[0];
  assert.equal(draft.content, "Fresh after reload");
  assert.deepEqual(draft.base_revisions, { "TODO.org": "file-rev-2" });
  const item = allElements(
    harness.doc.byId("drafts-list"),
    (element) => element.getAttribute && element.getAttribute("data-draft-id")
  )[0];
  assert.equal(item.getAttribute("data-draft-stale"), "false");
  assert.match(allText(harness.doc.byId("drafts-list")), /Draft saved locally/);
  assert.equal(allText(harness.doc.byId("drafts-list")).includes("older revision"), false);
});

test("cancelled dirty title copy reflects whether the draft reached device storage", async () => {
  const storage = memoryStorage();
  const server = createServer(makeSnapshot());
  const harness = setup(server, { storage });
  await connect(harness);
  await selectTask(harness);
  await openEditor(harness);
  typeTitle(harness, "Cancel draft");
  assert.equal(harness.clock.pending(), 1);
  await harness.app.executeCommand(
    "editor.cancel",
    { kind: "editor", ids: ["task-1"], count: 1 },
    { source: "key", args: {} }
  );
  assert.equal(harness.clock.pending(), 0);
  assert.equal(harness.doc.byId("edit-title").value, "Alpha");
  assert.equal(storedEnvelope(storage).drafts[0].content, "Cancel draft");
  assert.match(harness.doc.byId("edit-status").textContent, /Draft saved locally/);
  assert.equal(harness.doc.byId("announcer").textContent, "Edit cancelled; draft saved locally.");
  assert.equal(harness.doc.byId("draft-storage-status").hidden, true);
  assert.equal(server.state.writes, 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);
});

test("corrupt draft storage is untouched on read and surfaced, then explicit draft save replaces it", async () => {
  const storage = memoryStorage();
  storage.setItem(DRAFT_KEY, "{broken");
  const server = createServer(makeSnapshot());
  const harness = setup(server, { storage });
  await connect(harness);
  assert.equal(harness.doc.byId("drafts-section").hidden, true);
  assert.equal(harness.doc.byId("draft-storage-status").hidden, false);
  assert.equal(
    harness.doc.byId("draft-storage-status").textContent,
    "Stored local drafts could not be read and were left untouched; saving a new draft will replace them."
  );
  assert.equal(storage.getItem(DRAFT_KEY), "{broken");
  assert.equal(server.state.writes, 0);
  assert.equal(countCalls(server, "command.preview"), 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);

  await selectTask(harness);
  await openEditor(harness);
  typeTitle(harness, "Fresh draft");
  harness.clock.advance(300);
  const envelope = storedEnvelope(storage);
  assert.equal(envelope.drafts[0].content, "Fresh draft");
  assert.equal(envelope.drafts[0].base_revisions["TODO.org"], "file-rev-1");
  assert.equal(harness.doc.byId("draft-storage-status").hidden, true);
  assert.equal(harness.doc.byId("drafts-section").hidden, false);
  assert.equal(server.state.writes, 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);
});

test("unavailable or throwing localStorage falls back to session drafts, surfaces status and still saves explicitly", async () => {
  const blocked = setup(createServer(makeSnapshot()), { storageAccessThrows: true });
  await connect(blocked);
  await selectTask(blocked);
  await openEditor(blocked);
  assert.equal(blocked.doc.byId("draft-storage-status").hidden, false);
  assert.match(blocked.doc.byId("draft-storage-status").textContent, /unavailable/);
  assert.equal(blocked.doc.byId("drafts-section").hidden, true);
  typeTitle(blocked, "Session draft");
  blocked.clock.advance(300);
  assert.equal(blocked.app.state.localDrafts.get("task-1"), "Session draft");
  assert.equal(blocked.doc.byId("drafts-section").hidden, true);
  await blocked.app.executeCommand(
    "editor.cancel",
    { kind: "editor", ids: ["task-1"], count: 1 },
    { source: "key", args: {} }
  );
  assert.equal(blocked.doc.byId("edit-title").value, "Alpha");
  assert.match(blocked.doc.byId("edit-status").textContent, /Draft kept in this session/);
  assert.equal(blocked.doc.byId("announcer").textContent, "Edit cancelled; draft kept in this session.");
  assert.equal(blocked.app.state.localDrafts.get("task-1"), "Session draft");
  if (blocked.app.engine.topLayer() && blocked.app.engine.topLayer().kind === "editor") {
    blocked.app.engine.closeLayer({ restoreFocus: false });
  }
  await openEditor(blocked);
  assert.equal(blocked.doc.byId("edit-title").value, "Session draft");
  assert.match(blocked.doc.byId("edit-status").textContent, /Recovered local draft/);
  blocked.doc.byId("edit-title").value = "Explicit session save";
  blocked.doc.byId("edit-title").emit("input", { target: blocked.doc.byId("edit-title") });
  await blocked.doc.byId("save-title").click();
  await settle();
  assert.equal(blocked.server.state.writes, 1);
  assert.equal(blocked.server.state.snapshot.nodes[0].title, "Explicit session save");
  assert.equal(blocked.app.state.localDrafts.has("task-1"), false);
  assert.equal(blocked.doc.byId("drafts-section").hidden, true);

  const throwingStorage = {
    getItem() {
      throw new Error("read denied");
    },
    setItem() {
      throw new Error("write denied");
    },
    removeItem() {
      throw new Error("remove denied");
    },
  };
  const server = createServer(makeSnapshot());
  const throwing = setup(server, { storage: throwingStorage });
  await connect(throwing);
  assert.equal(throwing.doc.byId("draft-storage-status").hidden, false);
  assert.match(throwing.doc.byId("draft-storage-status").textContent, /unavailable/);
  assert.equal(server.state.writes, 0);
  await selectTask(throwing);
  await openEditor(throwing);
  typeTitle(throwing, "Throw fallback");
  throwing.clock.advance(300);
  assert.equal(throwing.app.state.localDrafts.get("task-1"), "Throw fallback");
  assert.equal(throwing.doc.byId("draft-storage-status").hidden, false);
  await throwing.app.executeCommand(
    "editor.cancel",
    { kind: "editor", ids: ["task-1"], count: 1 },
    { source: "key", args: {} }
  );
  assert.match(throwing.doc.byId("edit-status").textContent, /Draft kept in this session/);
  assert.equal(throwing.doc.byId("announcer").textContent, "Edit cancelled; draft kept in this session.");
  assert.equal(throwing.app.state.localDrafts.get("task-1"), "Throw fallback");
  assert.equal(server.state.writes, 0);
  assert.equal(countCalls(server, "command.preview"), 0);
  assert.equal(countCalls(server, "node.edit_title"), 0);
});

test("BroadcastChannel vault markers require exact identity, carry no vault content and preserve drafts", async () => {
  const storage = memoryStorage();
  const bus = createChannelBus();
  const server = createServer(makeSnapshot());
  const tabA = setup(server, { storage, bus, retryPrefix: "retry-A" });
  await connect(tabA);
  await selectTask(tabA);
  await openEditor(tabA);
  typeTitle(tabA, "Local draft");
  tabA.clock.advance(300);
  assert.equal(storedEnvelope(storage).drafts[0].content, "Local draft");
  const sender = new bus.Channel();
  const callsBefore = server.state.calls.length;
  const malformed = [
    { type: "vault-changed" },
    { type: "vault-changed", vault: "" },
    { type: "vault-changed", vault: null },
    { type: "vault-changed", vault: 42 },
    { type: "vault-changed", vault: "other-vault" },
  ];
  for (const message of malformed) {
    sender.postMessage(message);
    await settle();
    assert.equal(tabA.app.state.stale, false, JSON.stringify(message));
    assert.equal(tabA.doc.byId("edit-title").value, "Local draft", JSON.stringify(message));
    assert.equal(tabA.app.state.localDrafts.get("task-1"), "Local draft", JSON.stringify(message));
    assert.equal(storedEnvelope(storage).drafts[0].content, "Local draft", JSON.stringify(message));
    assert.equal(server.state.calls.length, callsBefore, JSON.stringify(message));
  }

  const received = [];
  sender.addEventListener("message", (event) => received.push(event.data));
  const tabB = setup(server, { storage, bus, retryPrefix: "retry-B" });
  await connect(tabB);
  await selectTask(tabB);
  await openEditor(tabB);
  typeTitle(tabB, "From B");
  await tabB.doc.byId("save-title").click();
  await settle();
  await settle();
  const markers = received.filter((message) => message && message.type === "vault-changed");
  assert.ok(markers.length >= 1);
  for (const marker of markers) {
    assert.deepEqual(Object.keys(marker).sort(), ["type", "vault"]);
    assert.equal(typeof marker.vault, "string");
    assert.ok(marker.vault.length > 0);
    const serialized = JSON.stringify(marker);
    assert.equal(serialized.includes("secret-token"), false);
    assert.equal(serialized.includes("Local draft"), false);
    assert.equal(serialized.includes("From B"), false);
    assert.equal(serialized.includes("TestVault"), false);
  }
  assert.equal(tabA.app.state.stale, true);
  assert.match(tabA.doc.byId("stale").textContent, /changed in another tab/);
  assert.equal(tabA.doc.byId("edit-title").value, "Local draft");
  assert.equal(tabA.app.state.localDrafts.get("task-1"), "Local draft");
  assert.equal(storedEnvelope(storage).drafts[0].content, "Local draft");
  assert.equal(server.state.writes, 1);
  assert.ok(allText(tabA.doc.byId("view")).includes("From B") === false);
});
