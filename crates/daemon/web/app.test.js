"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const {
  createApp,
  createCommandHandlerMap,
  RECONNECT_INTERVAL_MS,
} = require("./app.js");
const Commands = require("./commands.js");
const { createPwaController } = require("./pwa.js");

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
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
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
    const removeFromDocument = (node) => {
      if (
        node.id &&
        node.ownerDocument &&
        node.ownerDocument.elements &&
        node.ownerDocument.elements.get(node.id) === node
      ) {
        node.ownerDocument.elements.delete(node.id);
      }
      for (const child of node.children || []) removeFromDocument(child);
    };
    removeFromDocument(this);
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
      ["announcer", "p", {}],
      ["live-assertive", "p", {}],
    ]) {
      const element = new FakeElement(tag, id);
      Object.assign(element, initial);
      element.ownerDocument = this;
      this.elements.set(id, element);
    }
    const sidebar = this.elements.get("sidebar");
    const firstLink = new FakeElement("a", "sidebar-first");
    const lastLink = new FakeElement("a", "sidebar-last");
    firstLink.ownerDocument = this;
    lastLink.ownerDocument = this;
    sidebar.append(firstLink, lastLink);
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

  byId(id) {
    return this.elements.get(id);
  }
}

function allText(node) {
  if (typeof node === "string") return node;
  let text = node.textContent || "";
  for (const child of node.children || []) {
    text += allText(child);
  }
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
  return allElements(node, (element) => element.classList.contains(className));
}

function byTag(node, tagName) {
  return allElements(node, (element) => element.tagName === tagName.toUpperCase());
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

function errorResponse(code, message) {
  return {
    ok: true,
    status: 200,
    async json() {
      return { jsonrpc: "2.0", error: { code, message }, id: 1 };
    },
  };
}

function createServer(snapshot) {
  const state = {
    snapshot,
    calls: [],
    failures: [],
    editError: null,
    editResult: null,
    afterEdit: null,
    diagnosticsReport: null,
    diagnosticsError: null,
  };
  return {
    state,
    failNext(method, message) {
      state.failures.push({ method, message });
    },
    async fetch(url, init) {
      const request = JSON.parse(init.body);
      state.calls.push({ url, init, request });
      const index = state.failures.findIndex(
        (failure) => failure.method === undefined || failure.method === request.method
      );
      if (index >= 0) {
        const [failure] = state.failures.splice(index, 1);
        throw new TypeError(failure.message);
      }
      switch (request.method) {
        case "system.ping":
          return response({ status: "ok" });
        case "system.commands":
          return response({ commands: ["node.edit_title"] });
        case "mutations.retry_scope":
          return response({ retry_scope: "scope-1" });
        case "diagnostics.list":
          if (state.diagnosticsError) {
            return errorResponse(
              state.diagnosticsError.code,
              state.diagnosticsError.message
            );
          }
          return response(
            state.diagnosticsReport || {
              vault: state.snapshot ? state.snapshot.vault : "TestVault",
              coordination_checked: true,
              count: 0,
              diagnostics: [],
            }
          );
        case "vault.snapshot":
          if (
            request.params &&
            request.params.known_revision === state.snapshot.snapshot_revision
          ) {
            return response({
              unchanged: true,
              snapshot_revision: state.snapshot.snapshot_revision,
              today: state.snapshot.today,
            });
          }
          return response(state.snapshot);
        case "node.edit_title":
          if (state.editError) {
            return errorResponse(state.editError.code, state.editError.message);
          }
          if (state.afterEdit) {
            state.snapshot = state.afterEdit(state.snapshot, request.params);
          }
          return response(state.editResult || { changed: true, revision: "file-rev-2" });
        default:
          return errorResponse(-32601, "method not found");
      }
    },
  };
}

function makeSnapshot(overrides = {}) {
  return {
    vault: "TestVault",
    snapshot_revision: "snap-1",
    today: "2026-12-23",
    editing: false,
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
      {
        path: "TODO.org",
        line: 5,
        byte_start: 40,
        byte_end: 50,
        level: 1,
        id: null,
        parent_id: null,
        parent_is_external: false,
        title: "Scratch",
        kind: "note",
        keyword: null,
        is_terminal: null,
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
      },
    ],
    views: [
      {
        id: "inbox",
        label: "Inbox",
        query: "kind:task state:INBOX",
        layout: "list",
        sections: [{ label: null, items: [0] }],
      },
      {
        id: "outline",
        label: "Outline",
        query: "archived:false",
        layout: "outline",
        sections: [{ label: "TODO.org", items: [0, 1] }],
      },
      {
        id: "board",
        label: "Board",
        query: "kind:task archived:false",
        layout: "board",
        sections: [
          { label: "TO DO", items: [0] },
          { label: "COMPLETE", items: [] },
        ],
      },
    ],
    ...overrides,
  };
}

function changedSnapshot() {
  const snapshot = makeSnapshot({
    snapshot_revision: "snap-2",
    editing: true,
    files: [{ path: "TODO.org", revision: "file-rev-2" }],
  });
  snapshot.nodes[0].title = "Beta";
  return snapshot;
}

function setup(snapshot, overrides = {}) {
  const doc = new FakeDocument();
  const server = createServer(snapshot);
  let retryCounter = 0;
  const windowOverrides = overrides.window || {};
  const win = {
    crypto: {
      randomUUID: () => {
        retryCounter += 1;
        return `retry-${retryCounter}`;
      },
    },
    ...windowOverrides,
  };
  const app = createApp({
    document: doc,
    window: win,
    fetch: server.fetch,
    schedule: (callback, milliseconds) => {
      assert.equal(milliseconds, RECONNECT_INTERVAL_MS);
      return { callback };
    },
    now: () => new Date(2026, 11, 23, 12, 0, 0),
    ...(overrides.download ? { download: overrides.download } : {}),
    ...(overrides.confirm ? { confirm: overrides.confirm } : {}),
  });
  return { doc, server, app, win };
}

function createEventWindow() {
  const listeners = new Map();
  const events = [];
  const location = {
    reloadCalls: 0,
    reload() {
      this.reloadCalls += 1;
    },
  };
  class FakeCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }
  return {
    location,
    events,
    CustomEvent: FakeCustomEvent,
    addEventListener(type, listener) {
      const list = listeners.get(type) || [];
      list.push(listener);
      listeners.set(type, list);
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type) || [];
      listeners.set(
        type,
        list.filter((entry) => entry !== listener)
      );
    },
    dispatchEvent(event) {
      events.push(event);
      for (const listener of listeners.get(event.type) || []) listener(event);
      return true;
    },
  };
}

async function connect(harness) {
  harness.doc.byId("token").value = "secret-token";
  await harness.doc.byId("connect").click();
}

function selectView(doc, label) {
  const tab = doc.byId("tabs").children.find((button) => button.textContent === label);
  assert.ok(tab, `missing tab ${label}`);
  return tab.click();
}

test("connect renders vault text as text and builds safe DOM", async () => {
  const snapshot = makeSnapshot();
  snapshot.nodes[0].title = '<img src=x onerror="boom()">';
  snapshot.nodes[0].path = "TODO<img src=x onerror=path()>.org";
  snapshot.nodes[0].exp_key = '"><script>boom()</script>';
  snapshot.nodes[0].tags = ["<marquee onstart=boom()>"];
  snapshot.nodes[0].epic = '<iframe src="javascript:boom()"></iframe>';
  snapshot.nodes[0].deadline = "<video onerror=boom()>2026-12-24</video>";
  const { doc, server } = setup(snapshot);
  await connect({ doc, server, app: null });

  assert.equal(doc.byId("status").textContent, "Connected");
  assert.equal(doc.byId("reload").disabled, false);
  assert.equal(doc.byId("stale").hidden, true);
  assert.ok(allText(doc.byId("view")).includes('<img src=x onerror="boom()">'));
  for (const tag of ["img", "script", "marquee", "iframe", "video"]) {
    assert.equal(byTag(doc.byId("view"), tag).length, 0, `unexpected ${tag}`);
  }
  assert.ok(doc.byId("vault-label").textContent.includes("TestVault"));
  assert.ok(doc.byId("vault-label").textContent.includes("2026-12-23"));
  assert.equal(server.state.calls[0].url, "/api");
  assert.equal(
    server.state.calls.find((call) => call.request.method === "vault.snapshot").request.params
      .today,
    "2026-12-23"
  );

  const source = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
  for (const forbidden of [
    "innerHTML",
    "outerHTML",
    "insertAdjacentHTML",
    "document.write",
    "eval(",
    "new Function",
  ]) {
    assert.equal(source.includes(forbidden), false, `app.js must not use ${forbidden}`);
  }
});

test("selection and edit gating hide the panel for read-only and unmanaged nodes", async () => {
  const editable = setup(makeSnapshot({ editing: true }));
  await connect(editable);

  assert.equal(editable.doc.byId("edit-panel").hidden, true);
  await selectView(editable.doc, "Outline");
  let nodes = byClass(editable.doc.byId("view"), "node");
  await nodes[1].click();
  assert.equal(editable.doc.byId("edit-panel").hidden, true);

  await byClass(editable.doc.byId("view"), "node")[0].click();
  assert.equal(editable.doc.byId("edit-panel").hidden, false);
  assert.equal(editable.doc.byId("edit-title").value, "Alpha");
  assert.equal(editable.doc.byId("edit-title").disabled, false);
  assert.equal(
    byClass(editable.doc.byId("view"), "node")[0].getAttribute("aria-pressed"),
    "true"
  );

  const readOnly = setup(makeSnapshot({ editing: false }));
  await connect(readOnly);
  await selectView(readOnly.doc, "Outline");
  await byClass(readOnly.doc.byId("view"), "node")[0].click();
  assert.equal(readOnly.doc.byId("edit-panel").hidden, true);
});

test("saving sends the snapshot revision and reloads the updated vault", async () => {
  const snapshot = changedSnapshot();
  snapshot.snapshot_revision = "snap-1";
  snapshot.files[0].revision = "file-rev-1";
  snapshot.nodes[0].title = "Alpha";
  const harness = setup(makeSnapshot({ editing: true }));
  await connect(harness);
  await selectView(harness.doc, "Outline");
  await byClass(harness.doc.byId("view"), "node")[0].click();
  harness.doc.byId("edit-title").value = "Beta";
  harness.server.state.afterEdit = () => changedSnapshot();
  harness.server.state.editResult = { changed: true, revision: "file-rev-2" };

  await harness.doc.byId("save-title").click();

  const editCall = harness.server.state.calls.find(
    (call) => call.request.method === "node.edit_title"
  );
  assert.deepEqual(editCall.request.params, {
    retry_scope: "scope-1",
    retry_key: "retry-1",
    id: "task-1",
    expected_revision: "file-rev-1",
    title: "Beta",
    actor_label: "browser-preview",
  });
  assert.equal(harness.doc.byId("status").textContent, "Connected");
  assert.ok(allText(harness.doc.byId("view")).includes("Beta"));
  assert.equal(harness.doc.byId("edit-title").value, "Beta");
  assert.ok(harness.doc.byId("edit-status").textContent.includes("Saved"));
});

test("session tokens and vault text stay out of storage urls and DOM attributes", async () => {
  const storage = memoryStorage();
  const location = { href: "http://127.0.0.1:4321/" };
  const harness = setup(makeSnapshot({ editing: true }), {
    window: { localStorage: storage, location },
  });
  await connect(harness);
  await selectView(harness.doc, "Outline");
  await byClass(harness.doc.byId("view"), "node")[0].click();
  harness.doc.byId("edit-title").value = "Beta";
  harness.server.state.editResult = { changed: true, revision: "file-rev-2" };
  harness.server.state.afterEdit = () => changedSnapshot();
  await harness.doc.byId("save-title").click();
  await harness.doc.byId("sidebar-toggle").click();

  assert.equal(storage.data.size, 1);
  for (const [key, value] of storage.data) {
    assert.equal(key, "exponential.web.sidebar.TestVault");
    assert.deepEqual(JSON.parse(value), { collapsed: true });
    for (const forbidden of ["secret-token", "Alpha", "Beta", "TODO.org", "Vault body"]) {
      assert.equal(key.includes(forbidden), false, `storage key leaked ${forbidden}`);
      assert.equal(value.includes(forbidden), false, `storage value leaked ${forbidden}`);
    }
  }
  assert.equal(location.href, "http://127.0.0.1:4321/");
  for (const call of harness.server.state.calls) {
    assert.equal(call.url, "/api");
    assert.equal(call.url.includes("secret-token"), false);
  }
  for (const element of harness.doc.elements.values()) {
    assert.equal(String(element.textContent).includes("secret-token"), false);
    for (const [name, value] of element.attributes) {
      assert.equal(
        String(value).includes("secret-token"),
        false,
        `DOM attribute ${name} leaked token`
      );
    }
  }
  assert.equal(harness.doc.byId("token").getAttribute("value"), null);
});

test("uncertain save outcomes stay stale, preserve drafts and are never replayed", async () => {
  const scenarios = [
    {
      name: "uncertain outcome",
      status: /Connected — uncertain save/,
      stale: /outcome is uncertain/,
      configure(server) {
        server.state.editError = {
          code: -32007,
          message: "mutation is incomplete or outcome is unknown",
        };
      },
    },
    {
      name: "retry conflict",
      status: /Connected — retry conflict/,
      stale: /Retry conflict/,
      configure(server) {
        server.state.editError = {
          code: -32004,
          message: "retry key already used for a different request",
        };
      },
    },
    {
      name: "disconnect during save",
      status: /^Disconnected:/,
      stale: /outcome is uncertain/,
      configure(server) {
        server.failNext("node.edit_title", "connection reset");
      },
    },
  ];
  for (const scenario of scenarios) {
    const harness = setup(makeSnapshot({ editing: true }));
    await connect(harness);
    await selectView(harness.doc, "Outline");
    await byClass(harness.doc.byId("view"), "node")[0].click();
    harness.doc.byId("edit-title").value = "Draft";
    scenario.configure(harness.server);

    await harness.doc.byId("save-title").click();

    const editCalls = () =>
      harness.server.state.calls.filter((call) => call.request.method === "node.edit_title")
        .length;
    assert.equal(editCalls(), 1, scenario.name);
    assert.equal(harness.doc.byId("edit-title").value, "Draft", scenario.name);
    if (scenario.name !== "retry conflict") {
      assert.equal(
        harness.doc.byId("live-assertive").textContent,
        "We couldn’t confirm the save. Check the file before trying again.",
        scenario.name
      );
    }
    assert.equal(harness.doc.byId("stale").hidden, false, scenario.name);
    assert.match(harness.doc.byId("stale").textContent, scenario.stale, scenario.name);
    assert.match(harness.doc.byId("status").textContent, scenario.status, scenario.name);
    assert.ok(allText(harness.doc.byId("view")).includes("Alpha"), scenario.name);

    await harness.app.checkConnection();
    assert.equal(editCalls(), 1, `${scenario.name} auto-retried`);
    assert.equal(harness.doc.byId("edit-title").value, "Draft", scenario.name);
    assert.equal(harness.doc.byId("stale").hidden, false, scenario.name);
  }
});

test("stale edit conflict is refused, marks stale, and preserves the draft across reload", async () => {
  const harness = setup(makeSnapshot({ editing: true }));
  await connect(harness);
  await selectView(harness.doc, "Outline");
  await byClass(harness.doc.byId("view"), "node")[0].click();
  harness.doc.byId("edit-title").value = "Draft";
  harness.server.state.editError = {
    code: -32003,
    message: "source revision changed; inspect the source again",
  };

  await harness.doc.byId("save-title").click();

  assert.equal(harness.doc.byId("status").textContent, "Connected — stale edit conflict");
  assert.equal(harness.doc.byId("stale").hidden, false);
  assert.ok(harness.doc.byId("stale").textContent.includes("Stale edit conflict"));
  assert.equal(
    harness.doc.byId("live-assertive").textContent,
    "This file changed. Your draft is here."
  );
  assert.ok(allText(harness.doc.byId("view")).includes("Alpha"));
  assert.equal(harness.doc.byId("edit-title").value, "Draft");
  assert.equal(harness.doc.byId("save-title").disabled, true);

  harness.server.state.snapshot = changedSnapshot();
  await harness.doc.byId("reload").click();
  assert.equal(harness.doc.byId("status").textContent, "Connected");
  assert.equal(harness.doc.byId("stale").hidden, true);
  assert.ok(allText(harness.doc.byId("view")).includes("Beta"));
  assert.equal(harness.doc.byId("edit-title").value, "Draft");
  assert.equal(harness.doc.byId("edit-title").disabled, false);
});

test("failed reload re-enables Reload and keeps stale data and draft", async () => {
  const harness = setup(makeSnapshot({ editing: true }));
  await connect(harness);
  await selectView(harness.doc, "Outline");
  await byClass(harness.doc.byId("view"), "node")[0].click();
  harness.doc.byId("edit-title").value = "Unsaved draft";
  harness.server.state.snapshot = changedSnapshot();
  harness.server.failNext("vault.snapshot", "connection reset");

  await harness.doc.byId("reload").click();

  assert.ok(harness.doc.byId("status").textContent.startsWith("Disconnected:"));
  assert.equal(harness.doc.byId("stale").hidden, false);
  assert.ok(harness.doc.byId("stale").textContent.includes("Reload failed"));
  assert.equal(harness.doc.byId("reload").disabled, false);
  assert.ok(allText(harness.doc.byId("view")).includes("Alpha"));
  assert.equal(harness.doc.byId("edit-title").value, "Unsaved draft");

  await harness.doc.byId("reload").click();
  assert.equal(harness.doc.byId("status").textContent, "Connected");
  assert.equal(harness.doc.byId("stale").hidden, true);
  assert.ok(allText(harness.doc.byId("view")).includes("Beta"));
  assert.equal(harness.doc.byId("edit-title").value, "Unsaved draft");
  assert.equal(harness.doc.byId("reload").disabled, false);
});

test("disconnect probing updates connection state without replacing stale data", async () => {
  const harness = setup(makeSnapshot({ editing: true }));
  await connect(harness);
  await selectView(harness.doc, "Outline");
  await byClass(harness.doc.byId("view"), "node")[0].click();
  harness.doc.byId("edit-title").value = "Unsaved draft";
  harness.server.state.snapshot = changedSnapshot();
  harness.server.failNext("vault.snapshot", "offline");

  await harness.app.checkConnection();
  assert.equal(harness.app.state.connected, false);
  assert.ok(harness.doc.byId("status").textContent.startsWith("Disconnected:"));
  assert.equal(harness.doc.byId("stale").hidden, false);

  const before = harness.server.state.calls.length;
  await harness.app.checkConnection();

  assert.equal(harness.app.state.connected, true);
  assert.equal(harness.doc.byId("status").textContent, "Connected — reload required");
  assert.equal(harness.doc.byId("stale").hidden, false);
  assert.ok(allText(harness.doc.byId("view")).includes("Alpha"));
  assert.equal(harness.doc.byId("edit-title").value, "Unsaved draft");
  assert.equal(harness.doc.byId("reload").disabled, false);
  assert.deepEqual(
    harness.server.state.calls.slice(before).map((call) => call.request.method),
    ["system.ping"]
  );

  await harness.doc.byId("reload").click();
  assert.equal(harness.doc.byId("status").textContent, "Connected");
  assert.equal(harness.doc.byId("stale").hidden, true);
  assert.ok(allText(harness.doc.byId("view")).includes("Beta"));
  assert.equal(harness.doc.byId("edit-title").value, "Unsaved draft");
});

test("stale polling marks external changes without applying them", async () => {
  const harness = setup(makeSnapshot({ editing: true }));
  await connect(harness);
  await selectView(harness.doc, "Outline");
  await byClass(harness.doc.byId("view"), "node")[0].click();
  harness.doc.byId("edit-title").value = "Unsaved draft";
  harness.server.state.snapshot = changedSnapshot();

  await harness.app.checkConnection();

  assert.equal(harness.app.state.connected, true);
  assert.equal(harness.doc.byId("status").textContent, "Connected — vault changed");
  assert.equal(harness.doc.byId("stale").hidden, false);
  assert.ok(harness.doc.byId("stale").textContent.includes("vault state or local date changed"));
  assert.ok(allText(harness.doc.byId("view")).includes("Alpha"));
  assert.equal(harness.doc.byId("edit-title").value, "Unsaved draft");
  assert.equal(harness.doc.byId("save-title").disabled, true);

  await harness.doc.byId("reload").click();
  assert.equal(harness.doc.byId("status").textContent, "Connected");
  assert.equal(harness.doc.byId("stale").hidden, true);
  assert.ok(allText(harness.doc.byId("view")).includes("Beta"));
});

test("empty views render an explicit empty state", async () => {
  const snapshot = makeSnapshot({
    views: [
      {
        id: "inbox",
        label: "Inbox",
        query: "kind:task state:INBOX",
        layout: "list",
        sections: [{ label: null, items: [] }],
      },
      {
        id: "outline",
        label: "Outline",
        query: "archived:false",
        layout: "outline",
        sections: [],
      },
      {
        id: "board",
        label: "Board",
        query: "kind:task archived:false",
        layout: "board",
        sections: [
          { label: "TO DO", items: [] },
          { label: "COMPLETE", items: [] },
        ],
      },
    ],
  });
  const { doc, server } = setup(snapshot);
  await connect({ doc, server, app: null });

  assert.ok(allText(doc.byId("view")).includes("No matching items."));

  await selectView(doc, "Outline");
  assert.ok(allText(doc.byId("view")).includes("No matching items."));

  await selectView(doc, "Board");
  assert.ok(allText(doc.byId("view")).includes("TO DO"));
  assert.ok(allText(doc.byId("view")).includes("COMPLETE"));
  assert.equal(byClass(doc.byId("view"), "column").length, 2);
});

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
  };
}

test("connection gate stays hidden once a snapshot exists through disconnect and failed reload", async () => {
  const harness = setup(makeSnapshot({ editing: true }));
  await connect(harness);
  assert.equal(harness.doc.byId("connection-gate").hidden, true);
  assert.equal(harness.doc.byId("stale").hidden, true);

  await selectView(harness.doc, "Outline");
  await byClass(harness.doc.byId("view"), "node")[0].click();
  harness.doc.byId("edit-title").value = "Unsaved draft";
  harness.server.state.snapshot = changedSnapshot();
  harness.server.failNext("vault.snapshot", "offline");
  await harness.app.checkConnection();

  assert.equal(harness.doc.byId("connection-gate").hidden, true);
  const stale = harness.doc.byId("stale");
  assert.equal(stale.hidden, false);
  assert.equal(stale.getAttribute("data-kind"), "stale");
  assert.ok(stale.textContent.includes("last loaded vault data"));
  assert.ok(allText(harness.doc.byId("view")).includes("Alpha"));
  assert.equal(harness.doc.byId("edit-panel").hidden, false);
  assert.equal(harness.doc.byId("edit-title").value, "Unsaved draft");
  assert.equal(harness.doc.byId("edit-title").disabled, true);
  assert.equal(harness.doc.byId("save-title").disabled, true);

  harness.server.failNext("vault.snapshot", "still offline");
  await harness.doc.byId("reload").click();

  assert.equal(harness.doc.byId("connection-gate").hidden, true);
  assert.equal(stale.hidden, false);
  assert.equal(stale.getAttribute("data-kind"), "stale");
  assert.ok(stale.textContent.includes("Reload failed"));
  assert.ok(allText(harness.doc.byId("view")).includes("Alpha"));
  assert.equal(harness.doc.byId("edit-panel").hidden, false);
  assert.equal(harness.doc.byId("edit-title").value, "Unsaved draft");
  assert.equal(harness.doc.byId("reload").disabled, false);
});

test("tabs use roving tabindex with arrow, Home and End keys", async () => {
  const harness = setup(makeSnapshot());
  await connect(harness);
  const tabs = harness.doc.byId("tabs");
  assert.equal(tabs.children.length, 3);
  assert.equal(tabs.children[0].getAttribute("tabindex"), "0");
  assert.equal(tabs.children[1].getAttribute("tabindex"), "-1");
  tabs.children[0].focus();
  assert.equal(harness.doc.activeElement, tabs.children[0]);

  const right = tabs.children[0].dispatchEvent("keydown", { key: "ArrowRight" });
  assert.equal(right.defaultPrevented, true);
  assert.equal(harness.app.state.activeView, "outline");
  assert.equal(tabs.children[1].getAttribute("aria-selected"), "true");
  assert.equal(tabs.children[1].getAttribute("tabindex"), "0");
  assert.equal(tabs.children[0].getAttribute("tabindex"), "-1");
  assert.equal(harness.doc.activeElement, tabs.children[1]);

  tabs.children[1].dispatchEvent("keydown", { key: "End" });
  assert.equal(harness.app.state.activeView, "board");
  assert.equal(tabs.children[2].getAttribute("aria-selected"), "true");
  assert.equal(harness.doc.activeElement, tabs.children[2]);

  tabs.children[2].dispatchEvent("keydown", { key: "ArrowRight" });
  assert.equal(harness.app.state.activeView, "inbox");
  assert.equal(tabs.children[0].getAttribute("aria-selected"), "true");
  assert.equal(harness.doc.activeElement, tabs.children[0]);

  tabs.children[0].dispatchEvent("keydown", { key: "ArrowLeft" });
  assert.equal(harness.app.state.activeView, "board");
  tabs.children[2].dispatchEvent("keydown", { key: "Home" });
  assert.equal(harness.app.state.activeView, "inbox");
});

test("list and board rows are native focusable buttons with wired selection states", async () => {
  const harness = setup(makeSnapshot({ editing: true }));
  await connect(harness);
  await selectView(harness.doc, "Outline");
  let view = harness.doc.byId("view");
  const list = byClass(view, "exp-group-list")[0];
  assert.equal(list.getAttribute("role"), "list");
  let rows = byClass(view, "exp-row");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].getAttribute("role"), "listitem");
  let open = byClass(view, "exp-row-open")[0];
  assert.equal(open.tagName, "BUTTON");
  assert.equal(open.getAttribute("type"), "button");
  assert.equal(open.getAttribute("tabindex"), null);
  assert.equal(open.getAttribute("aria-pressed"), "false");
  assert.equal(rows[0].getAttribute("data-state"), "rest");
  assert.equal(byClass(rows[0], "exp-row-checkbox")[0].getAttribute("aria-checked"), "false");

  await open.click();
  view = harness.doc.byId("view");
  rows = byClass(view, "exp-row");
  open = byClass(view, "exp-row-open")[0];
  assert.equal(open.getAttribute("aria-pressed"), "true");
  assert.equal(rows[0].getAttribute("data-state"), "peek-current");
  assert.equal(byClass(rows[0], "exp-row-checkbox")[0].getAttribute("aria-checked"), "true");

  await selectView(harness.doc, "Board");
  view = harness.doc.byId("view");
  const wrappers = byClass(view, "exp-card-wrap");
  assert.equal(wrappers[0].getAttribute("role"), "listitem");
  const cards = byClass(view, "exp-board-card");
  assert.equal(cards[0].tagName, "BUTTON");
  assert.equal(cards[0].getAttribute("type"), "button");
  assert.equal(cards[0].getAttribute("data-state"), "peek-current");
  assert.equal(byClass(wrappers[0], "exp-card-checkbox")[0].getAttribute("aria-checked"), "true");
});

test("compact drawer uses state-driven aria-expanded, scrim, focus trap and Escape restore", async () => {
  let compact = true;
  const listeners = [];
  const storage = memoryStorage();
  const windowMock = {
    localStorage: storage,
    matchMedia: () => ({
      get matches() {
        return compact;
      },
      addEventListener(type, listener) {
        if (type === "change") listeners.push(listener);
      },
    }),
  };
  const harness = setup(makeSnapshot({ editing: true }), { window: windowMock });
  const shell = harness.doc.byId("app-shell");
  const toggle = harness.doc.byId("sidebar-toggle");
  const scrim = harness.doc.byId("drawer-scrim");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(toggle.getAttribute("aria-label"), "Open sidebar");
  assert.equal(shell.getAttribute("data-drawer"), "closed");
  assert.equal(scrim.hidden, true);
  await connect(harness);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");

  await toggle.click();
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(toggle.getAttribute("aria-label"), "Close sidebar");
  assert.equal(shell.getAttribute("data-drawer"), "open");
  assert.equal(scrim.hidden, false);
  const sidebar = harness.doc.byId("sidebar");
  assert.equal(harness.doc.activeElement, sidebar.children[0]);

  harness.doc.activeElement = sidebar.children[sidebar.children.length - 1];
  const wrapped = sidebar.dispatchEvent("keydown", { key: "Tab", shiftKey: false });
  assert.equal(wrapped.defaultPrevented, true);
  assert.equal(harness.doc.activeElement, sidebar.children[0]);
  const reverse = sidebar.dispatchEvent("keydown", { key: "Tab", shiftKey: true });
  assert.equal(reverse.defaultPrevented, true);
  assert.equal(harness.doc.activeElement, sidebar.children[sidebar.children.length - 1]);

  const escaped = sidebar.dispatchEvent("keydown", { key: "Escape" });
  assert.equal(escaped.defaultPrevented, true);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(shell.getAttribute("data-drawer"), "closed");
  assert.equal(scrim.hidden, true);
  assert.equal(harness.doc.activeElement, toggle);

  await toggle.click();
  assert.equal(shell.getAttribute("data-drawer"), "open");
  await scrim.click();
  assert.equal(shell.getAttribute("data-drawer"), "closed");
  assert.equal(harness.doc.activeElement, toggle);

  await toggle.click();
  compact = false;
  for (const listener of listeners) listener({ matches: false });
  assert.equal(harness.app.state.compact, false);
  assert.equal(harness.app.state.drawerOpen, false);
  assert.equal(shell.getAttribute("data-drawer"), "closed");
  assert.equal(scrim.hidden, true);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
});

test("desktop sidebar collapse persists per vault identity", async () => {
  const storage = memoryStorage();
  const first = setup(makeSnapshot({ editing: true }), { window: { localStorage: storage } });
  await connect(first);
  const shell = first.doc.byId("app-shell");
  const toggle = first.doc.byId("sidebar-toggle");
  assert.equal(shell.getAttribute("data-sidebar"), "expanded");
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  await toggle.click();
  assert.equal(shell.getAttribute("data-sidebar"), "collapsed");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(toggle.getAttribute("aria-label"), "Expand sidebar");
  assert.deepEqual(
    JSON.parse(storage.getItem("exponential.web.sidebar.TestVault")),
    { collapsed: true }
  );

  const second = setup(makeSnapshot({ editing: true }), { window: { localStorage: storage } });
  await connect(second);
  assert.equal(second.doc.byId("app-shell").getAttribute("data-sidebar"), "collapsed");
  assert.equal(second.doc.byId("sidebar-toggle").getAttribute("aria-expanded"), "false");
  assert.equal(second.doc.byId("sidebar-toggle").getAttribute("aria-label"), "Expand sidebar");
  await second.doc.byId("sidebar-toggle").click();
  assert.deepEqual(
    JSON.parse(storage.getItem("exponential.web.sidebar.TestVault")),
    { collapsed: false }
  );

  const otherVault = makeSnapshot({ editing: true, vault: "OtherVault" });
  const third = setup(otherVault, { window: { localStorage: storage } });
  await connect(third);
  assert.equal(third.doc.byId("app-shell").getAttribute("data-sidebar"), "expanded");
});

test("mutation shell controls stay disabled with accurate reasons", async () => {
  const readOnly = setup(makeSnapshot({ editing: false }));
  await connect(readOnly);
  const readOnlyButton = readOnly.doc.byId("new-task");
  assert.equal(readOnlyButton.disabled, true);
  assert.match(readOnlyButton.getAttribute("title"), /read-only/i);
  assert.match(readOnly.doc.byId("new-task-reason").textContent, /read-only/i);

  const editable = setup(makeSnapshot({ editing: true }));
  await connect(editable);
  const editableButton = editable.doc.byId("new-task");
  assert.equal(editableButton.disabled, false);
  assert.match(editableButton.getAttribute("title"), /Create a task/i);
  assert.match(editable.doc.byId("new-task-reason").textContent, /Create a task/i);

  editable.server.state.snapshot = changedSnapshot();
  await editable.app.checkConnection();
  assert.equal(editable.doc.byId("stale").getAttribute("data-kind"), "stale");
  assert.match(editable.doc.byId("new-task").getAttribute("title"), /Reload the stale view/i);
});

test("pointer controls dispatch the same named commands with explicit targets and parity", async () => {
  const harness = setup(makeSnapshot({ editing: true }));
  await connect(harness);
  assert.equal(harness.app.state.domainParity.missingFromRegistry.length, 0);
  assert.equal(harness.app.engine.getContext().targetKind, "triage");

  await selectView(harness.doc, "Outline");
  const viewCommand = harness.app.state.commandLog.find(
    (entry) => entry.commandId === "view.select" && entry.source === "pointer"
  );
  assert.ok(viewCommand);
  assert.equal(viewCommand.target.viewId, "outline");

  await byClass(harness.doc.byId("view"), "node")[0].click();
  const selectCommand = harness.app.state.commandLog.find(
    (entry) => entry.commandId === "selection.activate" && entry.source === "pointer"
  );
  assert.ok(selectCommand);
  assert.deepEqual(selectCommand.target.ids, ["task-1"]);

  await harness.doc.byId("save-title").click();
  const editCommand = harness.app.state.commandLog.find(
    (entry) => entry.commandId === "node.edit_title" && entry.source === "pointer"
  );
  assert.ok(editCommand);
  assert.deepEqual(editCommand.target.ids, ["task-1"]);
});

test("command handler map rejects duplicate handlers and commands missing from the registry", () => {
  const registry = Commands.createRegistry();
  const first = () => "first";
  const second = () => "second";
  assert.throws(
    () =>
      createCommandHandlerMap(registry, {
        navigation: [["missing.command", first]],
      }),
    /Command missing\.command is missing from the command registry/
  );
  assert.throws(
    () =>
      createCommandHandlerMap(registry, {
        edit: [
          ["node.delete", first],
          ["node.delete", second],
        ],
      }),
    /Duplicate command handler for node\.delete/
  );
  assert.throws(
    () =>
      createCommandHandlerMap(registry, {
        navigation: [["motion.next", first]],
        edit: [["motion.next", second]],
      }),
    /Duplicate command handler for motion\.next/
  );
  assert.throws(
    () =>
      createCommandHandlerMap(registry, {
        edit: [["node.delete", null]],
      }),
    /Missing command handler for node\.delete in edit/
  );
  const handlers = createCommandHandlerMap(registry, {
    navigation: [["motion.next", first]],
    edit: [],
  });
  assert.equal(handlers.get("motion.next"), first);
  assert.equal(handlers.has("quickOpen.tasks"), false);
});

test("unknown and metadata-only command ids announce unavailable without RPC", async () => {
  const harness = setup(makeSnapshot({ editing: true }));
  await connect(harness);
  const callsBefore = harness.server.state.calls.length;
  const unknown = await harness.app.executeCommand(
    "no.such.command",
    { kind: "view" },
    { source: "key" }
  );
  assert.equal(unknown, undefined);
  assert.equal(
    harness.doc.byId("announcer").textContent,
    "no.such.command is not available in this preview yet."
  );
  const metadataOnly = await harness.app.executeCommand(
    "quickOpen.tasks",
    { kind: "view" },
    { source: "key" }
  );
  assert.equal(metadataOnly, undefined);
  assert.equal(
    harness.doc.byId("announcer").textContent,
    "Quick-open tasks is not available in this preview yet."
  );
  assert.equal(harness.server.state.calls.length, callsBefore);
});

test("PWA availability and app connection checks share state without fighting over gate status or pill", async () => {
  const harness = setup(null, { window: createEventWindow() });
  const pwaVersion = "a".repeat(64);
  let pwaOnline = false;
  const pwaCalls = [];
  const pwaFetch = async (url, init) => {
    pwaCalls.push({ url, init });
    if (!pwaOnline) throw new TypeError("local service unreachable");
    return {
      ok: true,
      status: 200,
      async json() {
        return { version: pwaVersion };
      },
    };
  };
  const controller = createPwaController({
    window: harness.win,
    document: harness.doc,
    navigator: {},
    fetch: pwaFetch,
    location: harness.win.location,
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
  });

  harness.doc.byId("token").value = "secret-token";
  harness.server.failNext("system.ping", "connection refused");
  await harness.doc.byId("connect").click();
  assert.equal(harness.app.state.attempted, true);
  assert.equal(harness.app.state.connected, false);
  assert.match(harness.doc.byId("status").textContent, /^Disconnected:/);
  assert.equal(harness.doc.byId("connection-gate").hidden, false);

  await controller.start();
  assert.equal(controller.state.serviceAvailable, false);
  assert.equal(harness.app.state.serviceUnavailable, true);
  assert.equal(harness.doc.byId("status").textContent, "Local service unavailable");
  assert.equal(harness.doc.byId("connection-pill").getAttribute("data-state"), "offline");
  assert.equal(harness.doc.byId("app-shell").getAttribute("data-connection"), "offline");
  assert.equal(harness.doc.byId("connection-gate").hidden, true);
  const unavailable = harness.doc.byId("service-unavailable");
  assert.equal(unavailable.tagName, "DIV");
  assert.equal(unavailable.getAttribute("role"), "alert");
  assert.ok(allText(unavailable).includes("Local service unavailable"));
  assert.ok(allText(unavailable).includes("exp CLI"));
  assert.equal(allText(unavailable).match(/Retry/)[0], "Retry");

  harness.server.failNext("system.ping", "still offline");
  await harness.app.checkConnection();
  assert.equal(harness.app.state.serviceUnavailable, true);
  assert.equal(harness.doc.byId("status").textContent, "Local service unavailable");
  assert.equal(harness.doc.byId("connection-pill").getAttribute("data-state"), "offline");
  assert.equal(harness.doc.byId("app-shell").getAttribute("data-connection"), "offline");
  assert.equal(harness.doc.byId("connection-gate").hidden, true, "periodic app probe must not reopen gate offline");

  pwaOnline = true;
  await controller.refresh();
  assert.equal(controller.state.serviceAvailable, true);
  assert.equal(harness.app.state.serviceUnavailable, false);
  assert.equal(harness.doc.byId("service-unavailable"), undefined);
  assert.equal(harness.doc.byId("status").textContent, "Disconnected: still offline");
  assert.equal(harness.doc.byId("connection-pill").getAttribute("data-state"), "offline");
  assert.equal(harness.doc.byId("app-shell").getAttribute("data-connection"), "offline");
  assert.equal(harness.doc.byId("connection-gate").hidden, false, "gate returns after service recovers");

  harness.server.state.snapshot = makeSnapshot({ editing: true });
  await harness.doc.byId("connect").click();
  assert.equal(harness.app.state.connected, true);
  assert.equal(harness.doc.byId("status").textContent, "Connected");
  assert.equal(harness.doc.byId("connection-pill").getAttribute("data-state"), "connected");
  assert.equal(harness.doc.byId("app-shell").getAttribute("data-connection"), "connected");
  assert.equal(harness.doc.byId("connection-gate").hidden, true);

  pwaOnline = false;
  await controller.refresh();
  assert.equal(harness.app.state.serviceUnavailable, true);
  assert.equal(harness.doc.byId("status").textContent, "Local service unavailable");
  assert.equal(harness.doc.byId("connection-pill").getAttribute("data-state"), "offline");
  assert.equal(harness.doc.byId("connection-gate").hidden, true);
  assert.equal(harness.doc.byId("stale").hidden, true, "service failure does not invent stale vault data");

  harness.server.failNext("vault.snapshot", "connection lost");
  await harness.app.checkConnection();
  assert.equal(harness.app.state.connected, false);
  assert.equal(harness.doc.byId("status").textContent, "Local service unavailable");
  assert.equal(harness.doc.byId("connection-pill").getAttribute("data-state"), "offline");
  assert.equal(harness.doc.byId("connection-gate").hidden, true);
  assert.equal(harness.doc.byId("stale").hidden, false, "app retains its stale banner");

  pwaOnline = true;
  await controller.refresh();
  assert.equal(harness.doc.byId("service-unavailable"), undefined);
  assert.equal(harness.doc.byId("status").textContent, harness.app.state.statusText);
  assert.match(harness.doc.byId("status").textContent, /^Disconnected:/);
  assert.equal(
    harness.doc.byId("connection-pill").getAttribute("data-state"),
    harness.app.state.connectionState
  );
  assert.equal(harness.doc.byId("connection-gate").hidden, true);
  assert.equal(harness.doc.byId("stale").hidden, false);
  controller.stop();
});

test("web view export downloads CSV and Markdown only after explicit confirmation", async () => {
  const downloads = [];
  const confirmations = [];
  const harness = setup(makeSnapshot(), {
    download(payload) {
      downloads.push(payload);
      return true;
    },
    confirm(message) {
      confirmations.push(message);
      return true;
    },
  });
  assert.equal(harness.doc.byId("export-csv").disabled, true);
  assert.equal(harness.doc.byId("export-markdown").disabled, true);
  await connect(harness);
  assert.equal(harness.doc.byId("export-csv").disabled, false);
  assert.equal(harness.doc.byId("export-markdown").disabled, false);
  assert.match(harness.doc.byId("export-csv").getAttribute("title"), /leave the protected vault/);

  const callsBefore = harness.server.state.calls.length;
  await harness.doc.byId("export-csv").click();
  assert.equal(confirmations.length, 1);
  assert.match(confirmations[0], /Exports leave the protected vault/);
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].filename, "exponential-inbox-2026-12-23.csv");
  assert.equal(downloads[0].mimeType, "text/csv;charset=utf-8");
  assert.equal(downloads[0].text.split("\r\n")[0], [
    "id", "key", "type", "title", "state", "priority", "tags", "effort",
    "scheduled", "deadline", "closed", "created", "parent_id", "project_id",
    "relations", "file_path", "archived",
  ].join(","));
  assert.ok(downloads[0].text.includes("Alpha"));
  assert.ok(!downloads[0].text.includes("Scratch"));
  assert.ok(!downloads[0].text.includes("secret-token"));
  assert.match(harness.doc.byId("announcer").textContent, /Exported 1 item as CSV/);
  assert.match(harness.doc.byId("announcer").textContent, /Exports leave the protected vault/);
  assert.equal(harness.server.state.calls.length, callsBefore);

  await harness.doc.byId("export-markdown").click();
  assert.equal(confirmations.length, 2);
  assert.equal(downloads.length, 2);
  assert.equal(downloads[1].filename, "exponential-inbox-2026-12-23.md");
  assert.equal(downloads[1].mimeType, "text/markdown;charset=utf-8");
  assert.ok(downloads[1].text.startsWith("## Alpha (T-1)"));
  assert.ok(!downloads[1].text.includes("Scratch"));
  assert.equal(harness.server.state.calls.length, callsBefore);
  assert.equal(harness.server.state.calls.filter((call) => call.request.method === "node.edit_title").length, 0);
});

test("web view export respects selection, cancellation and empty views", async () => {
  const downloads = [];
  let allow = false;
  const harness = setup(makeSnapshot(), {
    download(payload) {
      downloads.push(payload);
      return true;
    },
    confirm: () => allow,
  });
  await connect(harness);
  await harness.doc.byId("export-csv").click();
  assert.equal(downloads.length, 0);
  assert.equal(harness.doc.byId("announcer").textContent, "Export cancelled.");

  allow = true;
  await harness.app.executeCommand("selection.toggle", { kind: "view" }, { source: "key", args: { count: 1 } });
  assert.deepEqual(harness.app.state.selectedKeys, ["task-1"]);
  const selected = await harness.app.executeCommand(
    "view.exportMarkdown",
    { kind: "view", viewId: "outline" },
    { source: "key" }
  );
  assert.ok(selected);
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].filename, "exponential-inbox-2026-12-23-selected.md");
  assert.ok(downloads[0].text.startsWith("## Alpha (T-1)"));
  assert.ok(!downloads[0].text.includes("Scratch"));

  const emptySnapshot = makeSnapshot();
  emptySnapshot.views = [
    { id: "empty", label: "Empty", query: "archived:false", layout: "list", sections: [{ label: null, items: [] }] },
  ];
  const empty = setup(emptySnapshot, {
    download(payload) {
      downloads.push(payload);
      return true;
    },
    confirm: () => true,
  });
  await connect(empty);
  assert.equal(empty.doc.byId("export-csv").disabled, true);
  assert.match(empty.doc.byId("export-csv").getAttribute("title"), /No items/i);
  const result = await empty.app.executeCommand(
    "view.exportCsv",
    { kind: "view", viewId: "empty" },
    { source: "key" }
  );
  assert.equal(result, null);
  assert.equal(downloads.length, 1);
  assert.match(empty.doc.byId("announcer").textContent, /No items to export/);
});

test("web view export fails closed when confirmation is unavailable", async () => {
  const downloads = [];
  const harness = setup(makeSnapshot(), {
    download(payload) {
      downloads.push(payload);
      return true;
    },
  });
  await connect(harness);
  await harness.doc.byId("export-csv").click();
  assert.equal(downloads.length, 0);
  assert.match(harness.doc.byId("announcer").textContent, /confirmation is unavailable/);
});

test("web view export reports download failure without throwing", async () => {
  const failing = setup(makeSnapshot(), {
    download: () => false,
    confirm: () => true,
  });
  await connect(failing);
  await failing.doc.byId("export-csv").click();
  assert.equal(failing.doc.byId("announcer").textContent, "Export could not start a download.");

  const missingSelection = setup(makeSnapshot(), {
    download: () => true,
    confirm: () => true,
  });
  await connect(missingSelection);
  missingSelection.app.state.selectedKeys = ["missing-id"];
  const result = await missingSelection.app.executeCommand(
    "view.exportCsv",
    { kind: "view", viewId: "inbox" },
    { source: "key" }
  );
  assert.equal(result, null);
  assert.match(missingSelection.doc.byId("announcer").textContent, /No selected items match/);
});

function conflictDiagnosticsReport() {
  const source =
    "x".repeat(12) +
    "<<<<<<< HEAD\n";
  return {
    vault: "TestVault",
    coordination_checked: true,
    count: 7,
    diagnostics: [
      {
        kind: "git_conflict_marker",
        scope: "vault",
        path: "a.org",
        line: 7,
        byte_start: source.indexOf("<<<<<<< HEAD"),
        byte_end: source.indexOf("<<<<<<< HEAD") + 7,
        message: "Git conflict marker",
        guidance: "Resolve Git conflict markers in an editor; this service is read-only.",
      },
      {
        kind: "duplicate_id",
        scope: "vault",
        path: "a.org",
        line: 3,
        byte_start: 20,
        byte_end: 26,
        message: 'duplicate ID "shared" (2 locations)',
        guidance: "Every duplicate location is listed.",
      },
      {
        kind: "duplicate_id",
        scope: "vault",
        path: "b.org",
        line: 4,
        byte_start: 30,
        byte_end: 36,
        message: 'duplicate ID "shared" (2 locations)',
        guidance: "Every duplicate location is listed.",
      },
      {
        kind: "syncthing_conflict_copy",
        scope: "vault",
        path: "notes.sync-conflict-20261219-120001-ABC123.org",
        line: null,
        byte_start: 0,
        byte_end: 0,
        message: "Syncthing conflict copy",
        guidance: "Compare the conflict copy outside this read-only service.",
      },
      {
        kind: "pending_move_journal",
        scope: "coordination",
        path: "move.journal",
        line: null,
        byte_start: 0,
        byte_end: 0,
        message: "retained move journal present: move.journal",
        guidance: "Stop writing and inspect with move-inspect; do not delete it.",
      },
      {
        kind: "malformed_org",
        scope: "vault",
        path: "broken.org",
        line: 2,
        byte_start: 10,
        byte_end: 14,
        message: "unclosed Org structure",
        guidance: "Inspect the source location in an editor.",
      },
      {
        kind: "invalid_utf8",
        scope: "vault",
        path: "binary.org",
        line: null,
        byte_start: 0,
        byte_end: 0,
        message: "file is not valid UTF-8",
        guidance: "Inspect and repair the file encoding in an editor.",
      },
    ],
  };
}

function setupConflicts(snapshot, overrides = {}) {
  const base = setup(snapshot, {
    ...overrides,
    window: {
      location: { pathname: "/conflicts", href: "http://127.0.0.1:4321/conflicts" },
      ...(overrides.window || {}),
    },
  });
  return base;
}

test("conflicts route renders deduped diagnostics safely and navigates read-only rows by keyboard", async () => {
  const report = conflictDiagnosticsReport();
  report.diagnostics.push({ ...report.diagnostics[0] });
  report.count = report.diagnostics.length;
  const harness = setupConflicts(makeSnapshot());
  harness.server.state.diagnosticsReport = report;
  await connect(harness);

  const view = harness.doc.byId("view");
  assert.equal(harness.app.state.route, "conflicts");
  assert.equal(harness.doc.byId("conflicts-nav").getAttribute("aria-current"), "page");
  assert.equal(harness.doc.byId("tabs").children.length, 0);
  assert.equal(harness.doc.byId("edit-panel").hidden, true);
  assert.equal(harness.doc.byId("export-csv").disabled, true);
  assert.match(harness.doc.byId("export-csv").getAttribute("title"), /read-only conflicts view/);
  assert.ok(allText(view).includes("Conflicts & diagnostics"));
  assert.ok(allText(view).includes("Read-only conflict centre"));
  assert.ok(allText(view).includes("never resolves, deletes, rewrites or moves"));
  assert.ok(allText(view).includes("7 findings in"));
  assert.equal(harness.doc.byId("conflicts-count").textContent, "7");
  assert.equal(harness.doc.byId("conflicts-count").hidden, false);

  const rows = byClass(view, "exp-conflicts-row");
  assert.equal(rows.length, 7, "exact duplicate diagnostic record is deduped");
  assert.equal(rows.filter((row) => allText(row).includes('duplicate ID "shared"')).length, 2);
  assert.ok(allText(view).includes("a.org:7"));
  assert.ok(allText(view).includes("b.org:4"));
  assert.ok(allText(view).includes("bytes 12\u201319"));
  assert.ok(allText(view).includes("notes.sync-conflict-20261219-120001-ABC123.org"));
  assert.ok(allText(view).includes("retained move journal present: move.journal"));
  assert.ok(allText(view).includes("move-inspect"));
  assert.ok(allText(view).includes("binary.org"));
  assert.ok(allText(view).includes("Unsupported") === false);
  assert.ok(allText(view).includes("Schema & workflow") === false);

  // Safe text-only rendering: no markup, links or write controls in rows.
  for (const tag of ["img", "script", "a", "input", "textarea", "form"]) {
    assert.equal(byTag(view, tag).length, 0, `unexpected ${tag}`);
  }
  for (const row of rows) {
    assert.equal(byTag(row, "button").length, 0, "diagnostic rows never expose write actions");
  }
  assert.equal(rows[0].getAttribute("tabindex"), "0");
  assert.equal(rows[0].getAttribute("aria-current"), "true");
  assert.equal(rows[1].getAttribute("tabindex"), "-1");

  const methods = harness.server.state.calls.map((call) => call.request.method);
  assert.ok(methods.includes("diagnostics.list"));
  for (const forbidden of [
    "node.edit_title",
    "node.delete",
    "node.archive",
    "node.set_workflow_state",
    "batch.apply",
    "undo.apply",
  ]) {
    assert.equal(methods.includes(forbidden), false, `unexpected write ${forbidden}`);
  }

  await harness.app.executeCommand("motion.next", { kind: "view", count: 2 }, { source: "key", args: { count: 2 } });
  const movedRows = byClass(harness.doc.byId("view"), "exp-conflicts-row");
  assert.equal(movedRows[2].getAttribute("aria-current"), "true");
  assert.equal(movedRows[2].getAttribute("tabindex"), "0");
  assert.equal(movedRows[0].getAttribute("aria-current"), "false");
  assert.equal(harness.doc.activeElement, movedRows[2]);

  await harness.app.executeCommand("motion.previous", { kind: "view", count: 1 }, { source: "key", args: { count: 1 } });
  const previousRows = byClass(harness.doc.byId("view"), "exp-conflicts-row");
  assert.equal(previousRows[1].getAttribute("aria-current"), "true");
  assert.equal(harness.doc.activeElement, previousRows[1]);

  await harness.app.executeCommand("motion.last", { kind: "view" }, { source: "key", args: {} });
  assert.equal(
    byClass(harness.doc.byId("view"), "exp-conflicts-row").at(-1).getAttribute("aria-current"),
    "true"
  );
  await harness.app.executeCommand("motion.first", { kind: "view" }, { source: "key", args: {} });
  assert.equal(byClass(harness.doc.byId("view"), "exp-conflicts-row")[0].getAttribute("aria-current"), "true");

  // Mutation and selection commands are refused on the read-only route.
  const callsBefore = harness.server.state.calls.length;
  await harness.app.executeCommand(
    "node.edit_title",
    { kind: "nodes", ids: ["task-1"] },
    { source: "command-line" }
  );
  await harness.app.executeCommand(
    "selection.toggle",
    { kind: "view" },
    { source: "key" }
  );
  assert.equal(harness.server.state.calls.length, callsBefore);
  assert.match(harness.doc.byId("announcer").textContent, /Read-only conflicts view/);
  assert.equal(harness.app.engine.getContext().readOnly, true);
  assert.equal(harness.app.engine.getContext().hasView, true);
  assert.equal(harness.app.engine.getContext().activeId !== null, true);
});

test("conflicts route renders empty, loading, unavailable, stale and disconnected states", async () => {
  const empty = setupConflicts(makeSnapshot());
  empty.server.state.diagnosticsReport = {
    vault: "TestVault",
    coordination_checked: false,
    count: 0,
    diagnostics: [],
  };
  await connect(empty);
  assert.ok(allText(empty.doc.byId("view")).includes("No conflicts or diagnostics found"));
  assert.ok(allText(empty.doc.byId("view")).includes("Coordination directory was not checked"));
  assert.equal(empty.doc.byId("conflicts-count").hidden, true);
  assert.equal(empty.doc.byId("conflicts-count").textContent, "0");
  assert.equal(byClass(empty.doc.byId("view"), "exp-conflicts")[0].getAttribute("data-state"), "ready");

  const unavailable = setupConflicts(makeSnapshot());
  unavailable.server.state.diagnosticsError = {
    code: -32601,
    message: "method not found",
  };
  await connect(unavailable);
  const unavailableRoot = byClass(unavailable.doc.byId("view"), "exp-conflicts")[0];
  assert.equal(unavailableRoot.getAttribute("data-state"), "error");
  assert.ok(allText(unavailable.doc.byId("view")).includes("Diagnostics are not available from this service"));
  assert.ok(allText(unavailable.doc.byId("view")).includes("exp diagnose"));
  assert.ok(allText(unavailable.doc.byId("view")).includes("never resolves, deletes, rewrites or moves"));
  assert.equal(unavailable.doc.byId("conflicts-count").hidden, true);
  assert.equal(unavailable.app.state.connected, true);

  const tooLarge = setupConflicts(makeSnapshot());
  tooLarge.server.state.diagnosticsError = {
    code: -32008,
    message: "response too large",
  };
  await connect(tooLarge);
  assert.ok(allText(tooLarge.doc.byId("view")).includes("Diagnostics response is too large"));
  assert.ok(allText(tooLarge.doc.byId("view")).includes("exp diagnose"));

  // Loading state while diagnostics.list is pending.
  const snapshot = makeSnapshot();
  const report = conflictDiagnosticsReport();
  const loadingDoc = new FakeDocument();
  const loadingServer = createServer(snapshot);
  loadingServer.state.diagnosticsReport = report;
  let releaseDiagnostics = null;
  const loadingApp = createApp({
    document: loadingDoc,
    window: { location: { pathname: "/conflicts" } },
    fetch: async (url, init) => {
      const request = JSON.parse(init.body);
      if (request.method === "diagnostics.list") {
        await new Promise((resolve) => {
          releaseDiagnostics = resolve;
        });
      }
      return loadingServer.fetch(url, init);
    },
    schedule: () => ({ callback() {} }),
    now: () => new Date(2026, 11, 23, 12, 0, 0),
  });
  loadingDoc.byId("token").value = "secret-token";
  const connecting = loadingDoc.byId("connect").click();
  for (let attempt = 0; attempt < 20 && !releaseDiagnostics; attempt += 1) {
    await Promise.resolve();
  }
  assert.ok(releaseDiagnostics, "diagnostics request should be pending");
  const loadingRoot = byClass(loadingDoc.byId("view"), "exp-conflicts")[0];
  assert.equal(loadingRoot.getAttribute("data-state"), "loading");
  assert.equal(loadingRoot.getAttribute("aria-busy"), "true");
  assert.ok(allText(loadingDoc.byId("view")).includes("Loading diagnostics"));
  releaseDiagnostics();
  await connecting;
  assert.equal(byClass(loadingDoc.byId("view"), "exp-conflicts")[0].getAttribute("data-state"), "ready");
  assert.equal(byClass(loadingDoc.byId("view"), "exp-conflicts")[0].getAttribute("aria-busy"), "false");
  assert.ok(allText(loadingDoc.byId("view")).includes("a.org:7"));

  // A failed refresh keeps the last loaded report visibly stale in the connected state.
  const stale = setupConflicts(makeSnapshot());
  stale.server.state.diagnosticsReport = report;
  await connect(stale);
  stale.server.state.diagnosticsError = {
    code: -32006,
    message: "vault changed after scan",
  };
  await byClass(stale.doc.byId("view"), "exp-conflicts-refresh")[0].click();
  const staleRoot = byClass(stale.doc.byId("view"), "exp-conflicts")[0];
  assert.equal(staleRoot.getAttribute("data-state"), "stale");
  const staleBanner = byClass(stale.doc.byId("view"), "exp-banner")[0];
  assert.ok(staleBanner);
  assert.equal(staleBanner.getAttribute("role"), "alert");
  assert.ok(allText(stale.doc.byId("view")).includes("Diagnostics may be stale"));
  assert.ok(allText(stale.doc.byId("view")).includes("a.org:7"));
  assert.equal(stale.app.state.connected, true);
  assert.equal(byClass(stale.doc.byId("view"), "exp-conflicts-row").length, 7);

  // External vault change marks the route stale until explicit Reload.
  stale.server.state.diagnosticsError = null;
  stale.server.state.snapshot = changedSnapshot();
  await stale.app.checkConnection();
  const vaultStaleRoot = byClass(stale.doc.byId("view"), "exp-conflicts")[0];
  assert.equal(vaultStaleRoot.getAttribute("data-state"), "stale");
  assert.ok(allText(stale.doc.byId("view")).includes("Findings are stale; reload to refresh."));
  assert.equal(stale.doc.byId("stale").hidden, false);
  await stale.doc.byId("reload").click();
  assert.equal(byClass(stale.doc.byId("view"), "exp-conflicts")[0].getAttribute("data-state"), "ready");
  assert.equal(stale.doc.byId("stale").hidden, true);

  // Network loss during a diagnostics refresh keeps the view and labels it disconnected.
  stale.server.failNext("diagnostics.list", "connection reset");
  await byClass(stale.doc.byId("view"), "exp-conflicts-refresh")[0].click();
  const disconnectedRoot = byClass(stale.doc.byId("view"), "exp-conflicts")[0];
  assert.equal(disconnectedRoot.getAttribute("data-state"), "disconnected");
  assert.ok(allText(stale.doc.byId("view")).includes("Disconnected"));
  assert.ok(allText(stale.doc.byId("view")).includes("a.org:7"));
  assert.equal(stale.app.state.connected, false);
  assert.equal(stale.doc.byId("stale").hidden, false);
});

test("conflicts route escapes hostile diagnostic text and never derives links", async () => {
  const harness = setupConflicts(makeSnapshot());
  const hostile = '<img src=x onerror="boom()"><script>alert(1)</script>';
  harness.server.state.diagnosticsReport = {
    vault: "TestVault",
    coordination_checked: true,
    count: 2,
    diagnostics: [
      {
        kind: "unknown_future_kind",
        scope: "vault",
        path: hostile + ".org",
        line: 3,
        byte_start: 4,
        byte_end: 10,
        message: hostile,
        guidance: hostile,
      },
      {
        kind: "git_conflict_marker",
        scope: "vault",
        path: "javascript:alert(1).org",
        line: 1,
        byte_start: 0,
        byte_end: 7,
        message: "Git conflict marker",
        guidance: "Open https://example.invalid in an editor.",
      },
    ],
  };
  await connect(harness);
  const view = harness.doc.byId("view");
  for (const tag of ["img", "script", "a", "iframe"]) {
    assert.equal(byTag(view, tag).length, 0, `unexpected ${tag}`);
  }
  assert.ok(allText(view).includes(hostile));
  assert.ok(allText(view).includes("Unknown future kind"));
  assert.ok(allText(view).includes("Other diagnostics"));
  assert.ok(allText(view).includes("javascript:alert(1).org"));
  assert.equal(harness.doc.byId("conflicts-count").textContent, "2");
});

function iterableChildren(nodes) {
  return {
    length: nodes.length,
    item(index) {
      return nodes[index] || null;
    },
    [Symbol.iterator]() {
      return nodes[Symbol.iterator]();
    },
  };
}

function wrapChildrenWithCollections(node) {
  const children = Array.from(node.children || []);
  for (const child of children) wrapChildrenWithCollections(child);
  node.children = iterableChildren(children);
  return node;
}

test("conflicts keyboard navigation focuses rows through HTMLCollection-like iterable children", async () => {
  const harness = setupConflicts(makeSnapshot());
  harness.server.state.diagnosticsReport = conflictDiagnosticsReport();
  const view = harness.doc.byId("view");
  assert.equal(byClass(view, "exp-conflicts")[0].getAttribute("data-state"), "idle");
  assert.equal(allText(view).includes("Could not load diagnostics"), false);
  assert.equal(allText(view).includes("Disconnected; diagnostics are not loaded"), false);

  await connect(harness);
  wrapChildrenWithCollections(view);
  assert.equal(Array.isArray(view.children), false);
  assert.equal(Array.isArray(byClass(view, "exp-conflicts-body")[0].children), false);
  assert.equal(harness.doc.activeElement, null);

  await harness.app.executeCommand(
    "motion.next",
    { kind: "view", count: 2 },
    { source: "key", args: { count: 2, requestedCount: 2 } }
  );
  const movedRows = byClass(view, "exp-conflicts-row");
  assert.equal(harness.doc.activeElement, movedRows[2]);
  assert.equal(movedRows[2].getAttribute("aria-current"), "true");
  assert.equal(movedRows[2].getAttribute("tabindex"), "0");

  await harness.app.executeCommand(
    "motion.previous",
    { kind: "view", count: 1 },
    { source: "key", args: { count: 1, requestedCount: 1 } }
  );
  const previousRows = byClass(view, "exp-conflicts-row");
  assert.equal(harness.doc.activeElement, previousRows[1]);
  assert.equal(previousRows[1].getAttribute("aria-current"), "true");

  const updated = conflictDiagnosticsReport();
  updated.diagnostics[0] = {
    ...updated.diagnostics[0],
    guidance: "Updated guidance after focus refresh.",
  };
  harness.server.state.diagnosticsReport = updated;
  await byClass(view, "exp-conflicts-refresh")[0].click();
  const refreshedRows = byClass(view, "exp-conflicts-row");
  assert.ok(allText(view).includes("Updated guidance after focus refresh."));
  assert.equal(harness.doc.activeElement, refreshedRows[1]);
  assert.equal(refreshedRows[1].getAttribute("aria-current"), "true");
});

test("conflicts route stays loading while snapshot applies and before diagnostics completes", async () => {
  const doc = new FakeDocument();
  const server = createServer(makeSnapshot({ editing: true }));
  server.state.diagnosticsReport = conflictDiagnosticsReport();
  let releaseRetry = null;
  const app = createApp({
    document: doc,
    window: { location: { pathname: "/conflicts" } },
    fetch: async (url, init) => {
      const request = JSON.parse(init.body);
      if (request.method === "mutations.retry_scope") {
        await new Promise((resolve) => {
          releaseRetry = resolve;
        });
      }
      return server.fetch(url, init);
    },
    schedule: () => ({ callback() {} }),
    now: () => new Date(2026, 11, 23, 12, 0, 0),
  });
  doc.byId("token").value = "secret-token";
  const connecting = doc.byId("connect").click();
  for (let attempt = 0; attempt < 50 && !releaseRetry; attempt += 1) {
    await Promise.resolve();
  }
  assert.ok(releaseRetry, "connection should pause after snapshot apply");
  const root = byClass(doc.byId("view"), "exp-conflicts")[0];
  assert.equal(root.getAttribute("data-state"), "loading");
  assert.ok(allText(doc.byId("view")).includes("Loading diagnostics"));
  assert.equal(allText(doc.byId("view")).includes("Could not load diagnostics"), false);
  assert.equal(allText(doc.byId("view")).includes("Disconnected; diagnostics are not loaded"), false);
  assert.equal(
    server.state.calls.some((call) => call.request.method === "diagnostics.list"),
    false,
    "diagnostics request has not started yet"
  );

  releaseRetry();
  await connecting;
  assert.equal(byClass(doc.byId("view"), "exp-conflicts")[0].getAttribute("data-state"), "ready");
  assert.equal(
    server.state.calls.filter((call) => call.request.method === "diagnostics.list").length,
    1
  );
  assert.equal(app.state.route, "conflicts");
});

test("conflict navigation aligns count and viewport semantics with workspace", async () => {
  const harness = setupConflicts(makeSnapshot());
  const report = conflictDiagnosticsReport();
  report.diagnostics = report.diagnostics.slice(0, 6);
  report.count = report.diagnostics.length;
  harness.server.state.diagnosticsReport = report;
  await connect(harness);

  const rows = () => byClass(harness.doc.byId("view"), "exp-conflicts-row");
  const activeIndex = () =>
    rows().findIndex((row) => row.getAttribute("aria-current") === "true");
  const run = (commandId, args = {}) =>
    harness.app.executeCommand(
      commandId,
      { kind: "view", count: args.count || 1 },
      { source: "key", args }
    );

  assert.equal(rows().length, 6);
  await run("motion.first", { count: 1, requestedCount: 0 });
  assert.equal(activeIndex(), 0);
  await run("motion.first", { count: 3, requestedCount: 3 });
  assert.equal(activeIndex(), 2, "3gg targets the third finding and clamps to the last");
  await run("motion.last", { count: 2, requestedCount: 2 });
  assert.equal(activeIndex(), 1, "2G targets the second finding like the workspace");
  await run("motion.last", { count: 1, requestedCount: 0 });
  assert.equal(activeIndex(), 5);
  await run("motion.middle");
  assert.equal(activeIndex(), 3, "even-length middle uses floor(length / 2)");
  await run("motion.top");
  assert.equal(activeIndex(), 0);
  await run("motion.bottom");
  assert.equal(activeIndex(), 5);
  await run("halfPageUp");
  assert.equal(activeIndex(), 0);
  await run("halfPageDown");
  assert.equal(activeIndex(), 5);
  await run("motion.first", { count: 99, requestedCount: 99 });
  assert.equal(activeIndex(), 5, "requested count clamps to the last finding");
  await run("motion.last", { count: 99, requestedCount: 99 });
  assert.equal(activeIndex(), 5);
  assert.equal(harness.doc.activeElement, rows()[5]);
});

test("conflicts refresh rebuilds empty state and rows when coordination or guidance changes", async () => {
  const empty = setupConflicts(makeSnapshot());
  empty.server.state.diagnosticsReport = {
    vault: "TestVault",
    coordination_checked: false,
    count: 0,
    diagnostics: [],
  };
  await connect(empty);
  assert.ok(allText(empty.doc.byId("view")).includes("Coordination directory was not checked"));
  assert.ok(allText(empty.doc.byId("view")).includes("pending move journals were not checked"));

  empty.server.state.diagnosticsReport = {
    vault: "TestVault",
    coordination_checked: true,
    count: 0,
    diagnostics: [],
  };
  const callsBefore = empty.server.state.calls.length;
  await byClass(empty.doc.byId("view"), "exp-conflicts-refresh")[0].click();
  assert.equal(empty.server.state.calls.length, callsBefore + 1);
  assert.ok(allText(empty.doc.byId("view")).includes("Coordination directory checked."));
  assert.equal(
    allText(empty.doc.byId("view")).includes("Coordination directory was not checked"),
    false
  );

  const rows = setupConflicts(makeSnapshot());
  const report = conflictDiagnosticsReport();
  rows.server.state.diagnosticsReport = report;
  await connect(rows);
  const originalGuidance = report.diagnostics[0].guidance;
  assert.ok(allText(rows.doc.byId("view")).includes(originalGuidance));

  const updated = conflictDiagnosticsReport();
  updated.diagnostics[0] = {
    ...updated.diagnostics[0],
    guidance: "Fresh guidance after retry.",
  };
  rows.server.state.diagnosticsReport = updated;
  await byClass(rows.doc.byId("view"), "exp-conflicts-refresh")[0].click();
  assert.ok(allText(rows.doc.byId("view")).includes("Fresh guidance after retry."));
  assert.equal(allText(rows.doc.byId("view")).includes(originalGuidance), false);
});
