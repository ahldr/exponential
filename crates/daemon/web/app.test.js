"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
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
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  append(...nodes) {
    this.children.push(...nodes);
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

  async click() {
    for (const listener of this.listeners.get("click") || []) {
      await listener({ type: "click", target: this });
    }
  }
}

class FakeDocument {
  constructor() {
    this.elements = new Map();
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
    ]) {
      const element = new FakeElement(tag, id);
      Object.assign(element, initial);
      this.elements.set(id, element);
    }
  }

  querySelector(selector) {
    const id = selector.startsWith("#") ? selector.slice(1) : selector;
    return this.elements.get(id) || null;
  }

  createElement(tagName) {
    return new FakeElement(tagName);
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

function setup(snapshot) {
  const doc = new FakeDocument();
  const server = createServer(snapshot);
  let retryCounter = 0;
  const app = createApp({
    document: doc,
    window: {
      crypto: {
        randomUUID: () => {
          retryCounter += 1;
          return `retry-${retryCounter}`;
        },
      },
    },
    fetch: server.fetch,
    schedule: (callback, milliseconds) => {
      assert.equal(milliseconds, RECONNECT_INTERVAL_MS);
      return { callback };
    },
    now: () => new Date(2026, 11, 23, 12, 0, 0),
  });
  return { doc, server, app };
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
  const { doc, server } = setup(snapshot);
  await connect({ doc, server, app: null });

  assert.equal(doc.byId("status").textContent, "Connected");
  assert.equal(doc.byId("reload").disabled, false);
  assert.equal(doc.byId("stale").hidden, true);
  assert.ok(allText(doc.byId("view")).includes('<img src=x onerror="boom()">'));
  assert.equal(byTag(doc.byId("view"), "img").length, 0);
  assert.equal(byTag(doc.byId("view"), "script").length, 0);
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

test("stale edit conflict is refused, marks stale, and preserves the old view until reload", async () => {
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
  assert.ok(allText(harness.doc.byId("view")).includes("Alpha"));
  assert.equal(harness.doc.byId("edit-title").value, "Draft");
  assert.equal(harness.doc.byId("save-title").disabled, true);

  harness.server.state.snapshot = changedSnapshot();
  await harness.doc.byId("reload").click();
  assert.equal(harness.doc.byId("status").textContent, "Connected");
  assert.equal(harness.doc.byId("stale").hidden, true);
  assert.ok(allText(harness.doc.byId("view")).includes("Beta"));
  assert.equal(harness.doc.byId("edit-title").value, "Beta");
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
  assert.equal(harness.doc.byId("edit-title").value, "Beta");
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
  assert.equal(harness.doc.byId("edit-title").value, "Beta");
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
