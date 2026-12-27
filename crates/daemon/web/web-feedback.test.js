"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createApp, RECONNECT_INTERVAL_MS } = require("./app.js");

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
    this.classList = {
      add: (...classes) => {
        const current = this.className ? this.className.split(" ") : [];
        for (const name of classes) {
          if (!current.includes(name)) current.push(name);
        }
        this.className = current.join(" ");
      },
      remove: (...classes) => {
        this.className = this.className
          .split(" ")
          .filter((name) => name && !classes.includes(name))
          .join(" ");
      },
      contains: (name) => this.className.split(" ").includes(name),
    };
  }

  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }

  dispatchEvent(type, extra = {}) {
    const event = {
      type,
      target: this,
      key: "",
      shiftKey: false,
      isComposing: false,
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
    for (const listener of this.listeners.get(type) || []) listener(event);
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

  remove() {
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    }
    this.parentNode = null;
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  async click() {
    for (const listener of this.listeners.get("click") || []) {
      await listener({ type: "click", target: this });
    }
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
      ["announcer", "p", {}],
      ["live-polite", "div", {}],
      ["live-assertive", "div", {}],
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
  let text = node.textContent || "";
  for (const child of node.children || []) text += allText(child);
  return text;
}

function byClass(node, className) {
  const found = [];
  const visit = (current) => {
    if (!current || typeof current !== "object") return;
    if (current.classList && current.classList.contains(className)) found.push(current);
    for (const child of current.children || []) visit(child);
  };
  visit(node);
  return found;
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

function makeSnapshot() {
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
        title: "Alpha",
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

function createServer(snapshot) {
  const state = {
    snapshot,
    calls: [],
    ledger: new Map(),
    writes: 0,
    nextWrite: null,
  };
  async function handle(request) {
    state.calls.push({ method: request.method, params: request.params ? clone(request.params) : null });
    switch (request.method) {
      case "system.ping":
        return rpcResponse({ status: "ok" });
      case "system.commands":
        return rpcResponse({ commands: ["node.edit_title"] });
      case "system.capabilities":
        return rpcResponse({
          protocol: 1,
          vault: "TestVault",
          vault_id: "vault-1",
          flags: { editing: true, previews: true },
          methods: ["vault.snapshot", "mutations.retry_scope", "node.edit_title", "command.preview"],
          limits: {},
        });
      case "mutations.retry_scope":
        return rpcResponse({ retry_scope: "scope-1" });
      case "diagnostics.list":
        return rpcResponse({
          vault: "TestVault",
          coordination_checked: true,
          count: 0,
          diagnostics: [],
        });
      case "vault.snapshot":
        if (request.params && request.params.known_revision === state.snapshot.snapshot_revision) {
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
        if (Object.prototype.hasOwnProperty.call(body, "retry_key") || Object.prototype.hasOwnProperty.call(body, "retry_scope")) {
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
          if (state.nextWrite) {
            state.nextWrite(state.snapshot, params);
          } else {
            const next = clone(state.snapshot);
            state.writes += 1;
            next.snapshot_revision = `snap-${state.writes + 1}`;
            next.files[0].revision = `file-rev-${state.writes + 1}`;
            next.nodes[0].title = params.title;
            state.snapshot = next;
          }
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

function createGate(method, mode, message) {
  let enter;
  let release;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  const released = new Promise((resolve) => {
    release = resolve;
  });
  return {
    method,
    mode,
    message,
    used: false,
    entered,
    released,
    enter,
    release,
  };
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
      if (gate && gate.mode === "fail-before") {
        gate.enter();
        throw new TypeError(gate.message || "connection reset");
      }
      if (gate && gate.mode === "lose-after") {
        await server.handle(request);
        gate.enter();
        throw new TypeError(gate.message || "connection reset");
      }
      const response = await server.handle(request);
      if (gate && gate.mode === "after") {
        gate.enter();
        await gate.released;
      }
      return response;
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

async function settle() {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
}

function setup(server, options = {}) {
  const doc = new FakeDocument();
  const clock = createClock();
  const client = createClient(server, options);
  let retryCounter = 0;
  const prefix = options.retryPrefix || "retry";
  const win = {
    navigator: { platform: "MacIntel" },
    crypto: {
      randomUUID: () => {
        retryCounter += 1;
        return `${prefix}-${retryCounter}`;
      },
    },
  };
  const app = createApp({
    document: doc,
    window: win,
    fetch: client.fetch,
    schedule: (callback, milliseconds) => {
      assert.equal(milliseconds, RECONNECT_INTERVAL_MS);
      return { callback };
    },
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: () => new Date(2026, 11, 23, 12, 0, 0),
  });
  return { doc, app, client, clock };
}

async function connect(harness) {
  harness.doc.byId("token").value = "secret-token";
  await harness.doc.byId("connect").click();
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

function countSent(client, method) {
  return client.sent.filter((entry) => entry.method === method).length;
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

test("title submit previews first, shows delayed pending once, suppresses duplicate submits and confirms only after refresh", async () => {
  const server = createServer(makeSnapshot());
  const gates = [];
  const harness = setup(server, { gates });
  await connect(harness);
  await selectTask(harness);
  harness.doc.byId("edit-title").value = "Beta";
  const previewGate = createGate("command.preview", "before");
  const applyGate = createGate("node.edit_title", "after");
  gates.push(previewGate, applyGate);

  const firstClick = harness.doc.byId("save-title").click();
  await previewGate.entered;
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(harness.doc.byId("save-title").disabled, true);
  assert.equal(harness.doc.byId("save-title").getAttribute("data-pending"), "true");
  assert.equal(harness.doc.byId("edit-panel").getAttribute("aria-busy"), "true");
  assert.notEqual(harness.doc.byId("edit-status").textContent, "Saving…");
  assert.ok(allText(harness.doc.byId("view")).includes("Alpha"));
  assert.equal(allText(harness.doc.byId("view")).includes("Beta"), false);

  await harness.doc.byId("save-title").click();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);

  harness.clock.advance(299);
  assert.notEqual(harness.doc.byId("edit-status").textContent, "Saving…");
  harness.clock.advance(1);
  assert.equal(harness.doc.byId("edit-status").textContent, "Saving…");
  assert.equal(harness.doc.byId("save-title").disabled, true);

  previewGate.release();
  await applyGate.entered;
  const previewCall = harness.client.sent.find((entry) => entry.method === "command.preview");
  const applyCalls = harness.client.sent.filter((entry) => entry.method === "node.edit_title");
  assert.equal(applyCalls.length, 1);
  assert.deepEqual(previewCall.params, {
    command: "node.edit_title",
    params: { id: "task-1", expected_revision: "file-rev-1", title: "Beta" },
  });
  assert.deepEqual(applyCalls[0].params, {
    retry_scope: "scope-1",
    retry_key: "retry-1",
    id: "task-1",
    expected_revision: "file-rev-1",
    title: "Beta",
    actor_label: "browser-preview",
  });
  assert.equal(server.state.snapshot.nodes[0].title, "Beta");
  assert.ok(allText(harness.doc.byId("view")).includes("Alpha"));
  assert.equal(harness.doc.byId("edit-status").textContent, "Saving…");
  assert.notEqual(harness.doc.byId("announcer").textContent, "Saved.");

  const refreshGate = createGate("vault.snapshot", "before");
  gates.push(refreshGate);
  applyGate.release();
  await refreshGate.entered;
  assert.match(harness.doc.byId("edit-status").textContent, /^Save accepted; refreshing/);
  assert.equal(harness.doc.byId("edit-status").textContent.includes("Save confirmed"), false);
  assert.equal(harness.doc.byId("edit-status").textContent.includes("Saved"), false);
  assert.equal(harness.doc.byId("save-title").disabled, true);
  assert.equal(harness.doc.byId("edit-panel").getAttribute("aria-busy"), "true");
  assert.ok(allText(harness.doc.byId("view")).includes("Alpha"));
  assert.notEqual(harness.doc.byId("announcer").textContent, "Saved.");
  assert.equal(harness.app.state.commandFeedback.phase, "acknowledged");

  refreshGate.release();
  await firstClick;
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "confirmed");
  assert.ok(allText(harness.doc.byId("view")).includes("Beta"));
  assert.equal(harness.doc.byId("edit-title").value, "Beta");
  assert.ok(harness.doc.byId("edit-status").textContent.includes("Saved"));
  assert.equal(harness.doc.byId("announcer").textContent, "Saved.");
  assert.equal(harness.doc.byId("save-title").disabled, false);
  assert.equal(harness.doc.byId("save-title").getAttribute("data-pending"), "false");
  assert.equal(harness.doc.byId("edit-panel").getAttribute("aria-busy"), "false");
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(harness.clock.pending(), 0);
});

test("two tabs: stale preview leaves the draft, sends zero apply and requires explicit reload before resubmit", async () => {
  const server = createServer(makeSnapshot());
  const tabA = setup(server, { retryPrefix: "retry-A" });
  const tabB = setup(server, { retryPrefix: "retry-B" });
  await connect(tabA);
  await connect(tabB);
  await selectTask(tabA);
  await selectTask(tabB);

  tabB.doc.byId("edit-title").value = "From B";
  await tabB.doc.byId("save-title").click();
  await settle();
  assert.equal(server.state.snapshot.nodes[0].title, "From B");
  assert.equal(server.state.writes, 1);
  assert.equal(countSent(tabB.client, "node.edit_title"), 1);

  tabA.doc.byId("edit-title").value = "From A";
  await tabA.doc.byId("save-title").click();
  await settle();
  assert.equal(countSent(tabA.client, "command.preview"), 1);
  assert.equal(countSent(tabA.client, "node.edit_title"), 0);
  assert.equal(server.state.snapshot.nodes[0].title, "From B");
  assert.equal(tabA.doc.byId("edit-title").value, "From A");
  assert.equal(tabA.doc.byId("edit-status").textContent, "This file changed. Your draft is here.");
  assert.equal(tabA.doc.byId("status").textContent, "Connected — stale edit conflict");
  assert.equal(
    tabA.doc.byId("live-assertive").textContent,
    "This file changed. Your draft is here."
  );
  assert.equal(tabA.doc.byId("stale").hidden, false);
  assert.ok(tabA.doc.byId("stale").textContent.includes("Stale edit conflict"));
  assert.ok(allText(tabA.doc.byId("view")).includes("Alpha"));
  assert.equal(tabA.doc.byId("save-title").disabled, true);

  await tabA.app.checkConnection();
  await settle();
  assert.equal(countSent(tabA.client, "node.edit_title"), 0);

  await tabA.doc.byId("reload").click();
  await settle();
  assert.equal(tabA.doc.byId("status").textContent, "Connected");
  assert.equal(tabA.doc.byId("stale").hidden, true);
  assert.ok(allText(tabA.doc.byId("view")).includes("From B"));
  assert.equal(tabA.doc.byId("edit-title").value, "From A");
  assert.equal(tabA.doc.byId("edit-title").disabled, false);
  assert.equal(tabA.doc.byId("save-title").disabled, false);
  assert.equal(countSent(tabA.client, "node.edit_title"), 0);

  await tabA.doc.byId("save-title").click();
  await settle();
  assert.equal(countSent(tabA.client, "node.edit_title"), 1);
  const retryKeys = tabA.client.sent
    .filter((entry) => entry.method === "node.edit_title")
    .map((entry) => entry.params.retry_key);
  assert.deepEqual(retryKeys, ["retry-A-1"]);
  assert.equal(server.state.snapshot.nodes[0].title, "From A");
  assert.ok(allText(tabA.doc.byId("view")).includes("From A"));
  assert.ok(tabA.doc.byId("edit-status").textContent.includes("Saved"));
  assert.equal(tabA.doc.byId("stale").hidden, true);
});

test("two tabs: a delayed apply racing another tab's write returns stale, keeps draft and never replays", async () => {
  const server = createServer(makeSnapshot());
  const applyGate = createGate("node.edit_title", "before");
  const tabA = setup(server, { retryPrefix: "retry-A", gates: [applyGate] });
  const tabB = setup(server, { retryPrefix: "retry-B" });
  await connect(tabA);
  await connect(tabB);
  await selectTask(tabA);
  await selectTask(tabB);

  tabA.doc.byId("edit-title").value = "From A";
  const saveA = tabA.doc.byId("save-title").click();
  await applyGate.entered;
  assert.equal(countSent(tabA.client, "command.preview"), 1);
  assert.equal(countSent(tabA.client, "node.edit_title"), 1);
  assert.equal(server.state.writes, 0);

  tabB.doc.byId("edit-title").value = "From B";
  await tabB.doc.byId("save-title").click();
  await settle();
  assert.equal(server.state.snapshot.nodes[0].title, "From B");
  assert.equal(tabB.doc.byId("edit-status").textContent.includes("Saved"), true);

  applyGate.release();
  await saveA;
  await settle();
  assert.equal(countSent(tabA.client, "node.edit_title"), 1);
  assert.equal(server.state.snapshot.nodes[0].title, "From B");
  assert.equal(tabA.app.state.commandFeedback.phase, "stale");
  assert.equal(tabA.doc.byId("edit-title").value, "From A");
  assert.equal(tabA.doc.byId("edit-status").textContent, "This file changed. Your draft is here.");
  assert.equal(
    tabA.doc.byId("live-assertive").textContent,
    "This file changed. Your draft is here."
  );
  assert.ok(tabA.doc.byId("stale").textContent.includes("Stale edit conflict"));
  assert.ok(allText(tabA.doc.byId("view")).includes("Alpha"));

  await tabA.app.checkConnection();
  await tabA.doc.byId("save-title").click();
  await settle();
  assert.equal(countSent(tabA.client, "node.edit_title"), 1);
  assert.equal(tabA.doc.byId("edit-title").value, "From A");

  await tabA.doc.byId("reload").click();
  await settle();
  assert.ok(allText(tabA.doc.byId("view")).includes("From B"));
  assert.equal(tabA.doc.byId("edit-title").value, "From A");
  assert.equal(tabA.doc.byId("stale").hidden, true);
});

test("lost reply after write stays uncertain, keeps draft, sends zero reconnect mutations and reconciles on explicit reload", async () => {
  const server = createServer(makeSnapshot());
  const loseGate = createGate("node.edit_title", "lose-after");
  const harness = setup(server, { retryPrefix: "retry", gates: [loseGate] });
  await connect(harness);
  await selectTask(harness);
  harness.doc.byId("edit-title").value = "Draft";

  await harness.doc.byId("save-title").click();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "Draft");
  assert.equal(harness.app.state.commandFeedback.phase, "uncertain");
  assert.equal(harness.doc.byId("edit-title").value, "Draft");
  assert.equal(
    harness.doc.byId("edit-status").textContent,
    "We couldn’t confirm the save. Check the file before trying again."
  );
  assert.equal(
    harness.doc.byId("live-assertive").textContent,
    "We couldn’t confirm the save. Check the file before trying again."
  );
  assert.ok(harness.doc.byId("stale").textContent.includes("outcome is uncertain"));
  assert.match(harness.doc.byId("status").textContent, /^Disconnected:/);
  assert.ok(allText(harness.doc.byId("view")).includes("Alpha"));
  assert.equal(harness.doc.byId("save-title").disabled, true);

  await harness.doc.byId("save-title").click();
  await harness.app.checkConnection();
  await harness.app.checkConnection();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(harness.doc.byId("edit-title").value, "Draft");
  assert.equal(harness.doc.byId("stale").hidden, false);

  await harness.doc.byId("reload").click();
  await settle();
  assert.equal(harness.doc.byId("status").textContent, "Connected");
  assert.equal(harness.doc.byId("stale").hidden, true);
  assert.ok(allText(harness.doc.byId("view")).includes("Draft"));
  assert.equal(harness.doc.byId("edit-title").value, "Draft");
  assert.equal(harness.app.state.localDrafts.has("task-1"), false);
  assert.equal(harness.doc.byId("save-title").disabled, false);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);

  await harness.doc.byId("save-title").click();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 2);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(server.state.writes, 1);
  assert.ok(harness.doc.byId("edit-status").textContent.includes("No change"));
  assert.equal(harness.doc.byId("announcer").textContent, "No change.");
});

test("transport failure before write blocks automatic replay, preserves draft and reuses the retry key only on explicit resubmit", async () => {
  const server = createServer(makeSnapshot());
  const failGate = createGate("node.edit_title", "fail-before");
  const harness = setup(server, { retryPrefix: "retry", gates: [failGate] });
  await connect(harness);
  await selectTask(harness);
  harness.doc.byId("edit-title").value = "Draft";

  await harness.doc.byId("save-title").click();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 0);
  assert.equal(server.state.writes, 0);
  assert.equal(harness.app.state.commandFeedback.phase, "uncertain");
  assert.equal(
    harness.doc.byId("edit-status").textContent,
    "We couldn’t confirm the save. Check the file before trying again."
  );
  assert.equal(
    harness.doc.byId("live-assertive").textContent,
    "We couldn’t confirm the save. Check the file before trying again."
  );
  assert.equal(harness.doc.byId("edit-title").value, "Draft");
  assert.ok(allText(harness.doc.byId("view")).includes("Alpha"));
  const firstRetryKey = harness.client.sent.find((entry) => entry.method === "node.edit_title").params
    .retry_key;
  assert.equal(firstRetryKey, "retry-1");

  await harness.doc.byId("save-title").click();
  await harness.app.checkConnection();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(harness.doc.byId("edit-title").value, "Draft");

  await harness.doc.byId("reload").click();
  await settle();
  assert.equal(harness.doc.byId("stale").hidden, true);
  assert.equal(harness.doc.byId("edit-title").value, "Draft");
  assert.ok(allText(harness.doc.byId("view")).includes("Alpha"));
  assert.equal(countSent(harness.client, "node.edit_title"), 1);

  await harness.doc.byId("save-title").click();
  await settle();
  const applyCalls = harness.client.sent.filter((entry) => entry.method === "node.edit_title");
  assert.equal(applyCalls.length, 2);
  assert.equal(applyCalls[0].params.retry_key, firstRetryKey);
  assert.equal(applyCalls[1].params.retry_key, firstRetryKey);
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 1);
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "Draft");
  assert.ok(allText(harness.doc.byId("view")).includes("Draft"));
  assert.ok(harness.doc.byId("edit-status").textContent.includes("Saved"));
  assert.equal(harness.doc.byId("announcer").textContent, "Saved.");
  assert.equal(harness.clock.pending(), 0);
});

test("keyboard Enter and Mod-Enter repeated submits send one preview and one apply", async () => {
  const server = createServer(makeSnapshot());
  const gates = [];
  const harness = setup(server, { gates });
  await connect(harness);
  await selectTask(harness);
  const view = harness.doc.byId("view");
  view.focus();
  const editEvent = keydown(harness.doc, view, "KeyE", { key: "e" });
  assert.equal(editEvent.defaultPrevented, true);
  assert.equal(harness.app.engine.topLayer().kind, "editor");
  assert.equal(harness.doc.activeElement, harness.doc.byId("edit-title"));
  harness.doc.byId("edit-title").value = "Beta";

  const previewGate = createGate("command.preview", "before");
  const applyGate = createGate("node.edit_title", "after");
  gates.push(previewGate, applyGate);
  const editTitle = harness.doc.byId("edit-title");
  const firstEnter = keydown(harness.doc, editTitle, "Enter", { key: "Enter" });
  assert.equal(firstEnter.defaultPrevented, true);
  await previewGate.entered;
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(harness.doc.byId("save-title").getAttribute("data-pending"), "true");
  assert.equal(harness.doc.byId("edit-panel").getAttribute("aria-busy"), "true");

  for (let index = 0; index < 3; index += 1) {
    keydown(harness.doc, editTitle, "Enter", { key: "Enter" });
    keydown(harness.doc, editTitle, "Enter", { key: "Enter", metaKey: true });
  }
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(harness.doc.byId("save-title").getAttribute("data-pending"), "true");
  assert.equal(harness.doc.byId("edit-panel").getAttribute("aria-busy"), "true");

  harness.clock.advance(300);
  assert.equal(harness.doc.byId("edit-status").textContent, "Saving…");
  previewGate.release();
  await applyGate.entered;
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.ok(allText(harness.doc.byId("view")).includes("Alpha"));

  const refreshGate = createGate("vault.snapshot", "before");
  gates.push(refreshGate);
  applyGate.release();
  await refreshGate.entered;
  assert.match(harness.doc.byId("edit-status").textContent, /^Save accepted; refreshing/);
  for (let index = 0; index < 3; index += 1) {
    keydown(harness.doc, editTitle, "Enter", { key: "Enter" });
    keydown(harness.doc, editTitle, "Enter", { key: "Enter", metaKey: true });
  }
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(harness.doc.byId("edit-panel").getAttribute("aria-busy"), "true");

  refreshGate.release();
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "confirmed");
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.ok(allText(harness.doc.byId("view")).includes("Beta"));
  assert.equal(harness.doc.byId("announcer").textContent, "Saved.");
  assert.equal(harness.doc.byId("edit-panel").getAttribute("aria-busy"), "false");
});

test("blocked outcome shows feedback and reconnect refresh reconciles uncertain state", async () => {
  const server = createServer(makeSnapshot());
  const failGate = createGate("node.edit_title", "fail-before");
  const harness = setup(server, { retryPrefix: "retry", gates: [failGate] });
  await connect(harness);
  await selectTask(harness);
  harness.doc.byId("edit-title").value = "Draft";
  await harness.doc.byId("save-title").click();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "uncertain");
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);

  harness.app.state.stale = false;
  harness.app.state.connected = true;
  const blocked = await harness.app.saveTitle();
  assert.equal(blocked.kind, "blocked");
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(
    harness.doc.byId("edit-status").textContent,
    "We couldn’t confirm the previous save. Check the file before trying again."
  );
  assert.equal(
    harness.doc.byId("live-assertive").textContent,
    "We couldn’t confirm the previous save. Check the file before trying again."
  );
  assert.equal(harness.doc.byId("stale").hidden, false);
  assert.ok(harness.doc.byId("stale").textContent.includes("outcome is uncertain"));

  await harness.doc.byId("connect").click();
  await settle();
  assert.equal(harness.doc.byId("status").textContent, "Connected");
  assert.equal(harness.doc.byId("stale").hidden, true);
  assert.equal(harness.doc.byId("edit-title").value, "Draft");
  assert.equal(harness.app.state.localDrafts.get("task-1"), "Draft");
  assert.equal(harness.doc.byId("save-title").disabled, false);
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 0);

  await harness.doc.byId("save-title").click();
  await settle();
  const applyCalls = harness.client.sent.filter((entry) => entry.method === "node.edit_title");
  assert.equal(applyCalls.length, 2);
  assert.equal(applyCalls[0].params.retry_key, "retry-1");
  assert.equal(applyCalls[1].params.retry_key, "retry-1");
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 1);
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "Draft");
  assert.equal(harness.app.state.localDrafts.has("task-1"), false);
  assert.equal(harness.doc.byId("announcer").textContent, "Saved.");
});

test("suppressed dispatcher outcome preserves pending state and announces progress", async () => {
  const server = createServer(makeSnapshot());
  const previewGate = createGate("command.preview", "before");
  const harness = setup(server, { gates: [previewGate] });
  await connect(harness);
  await selectTask(harness);
  harness.doc.byId("edit-title").value = "Beta";
  const firstClick = harness.doc.byId("save-title").click();
  await previewGate.entered;
  assert.equal(harness.doc.byId("save-title").getAttribute("data-pending"), "true");
  harness.app.state.saving = false;
  const suppressed = await harness.app.saveTitle();
  assert.equal(suppressed.kind, "suppressed");
  assert.equal(harness.app.state.saving, true);
  assert.equal(harness.doc.byId("announcer").textContent, "A save is already in progress.");
  assert.equal(harness.doc.byId("save-title").getAttribute("data-pending"), "true");
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  previewGate.release();
  await firstClick;
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "confirmed");
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
});
