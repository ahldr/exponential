"use strict";

const assert = require("node:assert/strict");
const { test } = require("./test-helpers/test.js");
const {
  allElements,
  byClass,
  click,
  configureWindow,
  createClock,
  createDocument,
  fire,
  memoryStorage,
  press,
  settle,
} = require("./test-helpers/dom.js");

const { createApp } = require("./test-helpers/client.js");

const {
  clone,
  createGatedClient,
  createMockServer,
  makeSnapshot,
  rpcError,
  rpcResponse,
} = require("./test-helpers/rpc.js");

function setup(server, options = {}) {
  const doc = createDocument(options.pathname || "/");
  const clock = createClock();
  const client = createGatedClient(server, options);
  const win = configureWindow(doc, {
    platform: options.platform,
    storage: options.storage,
    retryPrefix: options.retryPrefix || "retry",
    innerWidth: options.innerWidth,
    clipboard: {
      writes: [],
      async writeText(value) { this.writes.push(String(value)); },
    },
  });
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
  harness.doc.getElementById("token").value = "secret-token";
  await click(harness.doc.getElementById("connect"));
  await settle();
}

function keydown(doc, target, code, extras = {}) {
  return press(target, code, extras);
}

function countSent(client, method) {
  return client.sent.filter((entry) => entry.method === method).length;
}

async function rawRpc(client, method, params) {
  const response = await client.fetch("http://127.0.0.1:4321/rpc", {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return response.json();
}

function makeNodes() {
  const base = (overrides) => ({
    path: "work.org",
    line: 1,
    byte_start: 0,
    byte_end: 10,
    level: 1,
    id: null,
    parent_id: null,
    parent_is_external: false,
    title: "Untitled",
    kind: "task",
    keyword: "TODO",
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
    epic: "Work",
    ...overrides,
  });
  return [
    base({ id: "one", exp_key: "ONE-1", title: "One", line: 2, byte_start: 0, byte_end: 10 }),
    base({ id: "two", exp_key: "TWO-1", title: "Two", line: 10, byte_start: 100, byte_end: 110 }),
    base({
      id: "child",
      exp_key: "CHILD-1",
      title: "Child",
      level: 2,
      parent_id: "two",
      line: 20,
      byte_start: 200,
      byte_end: 210,
    }),
    base({ id: "three", exp_key: "THREE-1", title: "Three", keyword: "NEXT", line: 30, byte_start: 300, byte_end: 310 }),
    base({
      id: "other",
      exp_key: "OTHER-1",
      title: "Other file task",
      path: "notes.org",
      line: 2,
      byte_start: 0,
      byte_end: 10,
      epic: "",
    }),
  ];
}

function createStructureServer(options = {}) {
  const fallback = Boolean(options.fallback);
  const snapshot = makeSnapshot({
    vault: "TestVault",
    snapshotRevision: "rev-paged-1",
    today: "2026-12-27",
    nodes: makeNodes(),
    views: [],
  });
  let state;
  function capabilityMethods() {
    if (fallback) {
      return ["vault.snapshot", "mutations.retry_scope", "command.preview", "node.promote_subtree"];
    }
    return [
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
            ...(state.titleEditing ? ["node.edit_title"] : []),
            "command.preview",
            "history.undo",
            "history.redo",
            "node.promote_subtree",
            "node.demote_subtree",
            "node.reorder_subtree",
            "node.set_parent",
          ]
        : []),
    ];
  }
  function fileRevision() {
    return `file-rev-paged-${state.revision}`;
  }
  function bump() {
    state.revision += 1;
    state.snapshotRevision = `rev-paged-${state.revision}`;
  }
  function nodeById(id) {
    return state.nodes.find((node) => node.id === id) || null;
  }
  function subtreeIds(id) {
    const result = new Set([id]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const node of state.nodes) {
        if (node.parent_id && result.has(node.parent_id) && !result.has(node.id)) {
          result.add(node.id);
          changed = true;
        }
      }
    }
    return result;
  }
  function applyStructure(command, params) {
    if (command === "node.reorder_subtree") {
      const source = nodeById(params.id);
      const anchor = nodeById(params.before || params.after);
      if (!source || !anchor) return false;
      const moving = subtreeIds(source.id);
      const movingNodes = state.nodes.filter((node) => moving.has(node.id));
      const remaining = state.nodes.filter((node) => !moving.has(node.id));
      const anchorIndex = remaining.findIndex((node) => node.id === anchor.id);
      let insertAt = params.before ? anchorIndex : anchorIndex + 1;
      const firstSourceIndex = state.nodes.findIndex((node) => node.id === source.id);
      const anchorOriginalIndex = state.nodes.findIndex((node) => node.id === anchor.id);
      if (params.before && firstSourceIndex < anchorOriginalIndex) insertAt = anchorIndex;
      if (params.after && firstSourceIndex > anchorOriginalIndex) insertAt = anchorIndex + 1;
      if (params.after && firstSourceIndex + 1 === anchorOriginalIndex) return false;
      if (params.before && anchorOriginalIndex + 1 === firstSourceIndex) return false;
      remaining.splice(insertAt, 0, ...movingNodes);
      state.nodes = remaining;
    } else if (command === "node.set_parent") {
      const source = nodeById(params.id);
      const parent = nodeById(params.parent);
      if (!source || !parent) return false;
      source.parent_id = parent.id;
      source.level = parent.level + 1;
    } else if (command === "node.promote_subtree" || command === "node.demote_subtree") {
      const source = nodeById(params.id);
      if (!source) return false;
      const delta = command === "node.demote_subtree" ? 1 : -1;
      const ids = subtreeIds(source.id);
      for (const node of state.nodes) {
        if (ids.has(node.id)) {
          if (node.level + delta < 1) return null;
          node.level += delta;
        }
      }
    } else {
      return null;
    }
    for (const path of new Set(state.nodes.map((node) => node.path))) {
      const fileNodes = state.nodes.filter((node) => node.path === path);
      fileNodes.forEach((node, index) => {
        node.byte_start = index * 100;
        node.byte_end = node.byte_start + 10;
      });
    }
    bump();
    return true;
  }
  function structureCommand(request) {
    if (!state.editing) return rpcError(-32011, "read-only vault");
    const params = request.params || {};
    if (params.retry_scope !== "scope-structure") {
      return rpcError(-32004, "retry scope does not match");
    }
    if (typeof params.retry_key !== "string" || !params.retry_key) {
      return rpcError(-32602, "retry_key is required");
    }
    const fingerprint = JSON.stringify({ method: request.method, params });
    const prior = state.ledger.get(params.retry_key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        return rpcError(-32004, "retry key already used for a different request");
      }
      if (prior.error) return prior.error;
      return rpcResponse(prior.result);
    }
    const node = nodeById(params.id);
    const expected = params.expected_revisions || {};
    if (!node || expected[node.path] !== fileRevision()) {
      const error = rpcError(-32003, "source revision changed; inspect the source again");
      state.ledger.set(params.retry_key, { fingerprint, error });
      return error;
    }
    const beforeRevision = fileRevision();
    const beforeRevisionNumber = state.revision;
    const beforeNodes = clone(state.nodes);
    const beforeSnapshot = state.snapshotRevision;
    const outcome = applyStructure(request.method, params);
    if (outcome === null) {
      const error = rpcError(-32003, "invalid structure change");
      state.ledger.set(params.retry_key, { fingerprint, error });
      return error;
    }
    const changed = Boolean(outcome);
    if (changed) {
      state.history.push({
        command: request.method,
        path: node.path,
        beforeRevision,
        afterRevision: fileRevision(),
        beforeRevisionNumber,
        afterRevisionNumber: state.revision,
        beforeNodes,
        afterNodes: clone(state.nodes),
        beforeSnapshot,
        afterSnapshot: state.snapshotRevision,
      });
    }
    const result = {
      changed,
      id: params.id,
      path: node.path,
      revision: fileRevision(),
      files: [
        {
          path: node.path,
          before_revision: changed ? beforeRevision : fileRevision(),
          after_revision: fileRevision(),
          changed,
        },
      ],
      actor: "shared-rpc-credential",
      actor_label: "browser-preview",
      undo_token: changed ? `undo-${state.history.length}` : null,
    };
    state.ledger.set(params.retry_key, { fingerprint, result });
    return rpcResponse(result);
  }
  function historyStep(undo, request) {
    const params = request.params || {};
    if (params.retry_scope !== "scope-structure") {
      return rpcError(-32004, "retry scope does not match");
    }
    if (typeof params.retry_key !== "string" || !params.retry_key) {
      return rpcError(-32602, "retry_key is required");
    }
    const fingerprint = JSON.stringify({ method: request.method, params });
    const prior = state.ledger.get(params.retry_key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        return rpcError(-32004, "retry key already used for a different request");
      }
      if (prior.error) return prior.error;
      return rpcResponse(clone(prior.result));
    }
    const stack = undo ? state.history : state.historyRedo;
    const entry = stack.pop();
    if (!entry) {
      const error = rpcError(-32602, undo ? "nothing to undo" : "nothing to redo");
      state.ledger.set(params.retry_key, { fingerprint, error });
      return error;
    }
    state.nodes = clone(undo ? entry.beforeNodes : entry.afterNodes);
    state.revision = undo ? entry.beforeRevisionNumber : entry.afterRevisionNumber;
    state.snapshotRevision = undo ? entry.beforeSnapshot : entry.afterSnapshot;
    (undo ? state.historyRedo : state.history).push(entry);
    const result = {
      changed: true,
      files: [
        {
          path: entry.path,
          before_revision: undo ? entry.afterRevision : entry.beforeRevision,
          after_revision: undo ? entry.beforeRevision : entry.afterRevision,
          changed: true,
        },
      ],
      actor: "shared-rpc-credential",
      actor_label: "browser-preview",
    };
    state.ledger.set(params.retry_key, { fingerprint, result });
    return rpcResponse(result);
  }
  const server = createMockServer(snapshot, {
    vaultId: "vault-structure",
    retryScope: "scope-structure",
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
    capabilities: () => ({
      protocol_version: 1,
      vault: "TestVault",
      vault_id: fallback ? "vault-fallback" : "vault-structure",
      editing: state.editing,
      previews: state.editing,
      undo: state.editing,
      methods: capabilityMethods(),
      limits: { view_page_default: 50, history_entries: 200, history_bytes: 20 * 1024 * 1024 },
      ...(fallback ? { protocol: 1 } : {}),
    }),
    handlers: {
      "changes.poll": () =>
        rpcResponse({ events: [], cursor: "cursor-1", resync_required: false }),
      "vault.snapshot": (request) => {
        const revision = fileRevision();
        const snapshotRevision = `snap-fallback-${state.revision}`;
        if (request.params && request.params.known_revision === snapshotRevision) {
          return rpcResponse({ unchanged: true, snapshot_revision: snapshotRevision, today: "2026-12-27" });
        }
        const fileNodes = state.nodes.filter((node) => node.path === "work.org");
        return rpcResponse({
          vault: "TestVault",
          snapshot_revision: snapshotRevision,
          today: "2026-12-27",
          editing: true,
          files: [{ path: "work.org", revision }],
          nodes: fileNodes,
          views: [
            {
              id: "outline",
              label: "Outline",
              query: "archived:false",
              layout: "outline",
              sections: [
                { label: "work.org", items: fileNodes.map((_, index) => index) },
              ],
            },
          ],
        });
      },
      "view.query": (request) => {
        const params = request.params || {};
        let layout = "list";
        let label = "List";
        let groups = null;
        if (params.view === "outline") {
          layout = "outline";
          label = "Outline";
          groups = [
            {
              label: "work.org",
              total: state.nodes.filter((n) => n.path === "work.org").length,
              nodes: state.nodes.filter((n) => n.path === "work.org"),
            },
            {
              label: "notes.org",
              total: state.nodes.filter((n) => n.path === "notes.org").length,
              nodes: state.nodes.filter((n) => n.path === "notes.org"),
            },
          ].filter((group) => group.nodes.length > 0);
        } else if (params.view === "board") {
          layout = "board";
          label = "Board";
          groups = [
            {
              label: "TO DO",
              total: state.nodes.filter((n) => n.keyword === "TODO").length,
              nodes: state.nodes.filter((n) => n.keyword === "TODO"),
            },
          ];
        } else if (params.view === "list" || params.view === "all-tasks") {
          layout = "list";
          label = "List";
        } else {
          layout = "list";
          label = "Outline";
          groups = [
            {
              label: "work.org",
              total: state.nodes.filter((n) => n.path === "work.org").length,
              nodes: state.nodes.filter((n) => n.path === "work.org"),
            },
          ];
        }
        const nodes = clone(state.nodes);
        const response = {
          view: params.view || null,
          label,
          layout,
          query: "archived:false",
          today: "2026-12-27",
          known_revision: state.snapshotRevision,
          snapshot_revision: state.snapshotRevision,
          files: [
            { path: "work.org", revision: fileRevision() },
            { path: "notes.org", revision: fileRevision() },
          ],
          total: nodes.length,
          offset: 0,
          limit: 50,
          returned: nodes.length,
          has_more: false,
          next_cursor: null,
          grouped: Boolean(groups),
        };
        if (groups) response.groups = clone(groups);
        else response.nodes = nodes;
        return rpcResponse(response);
      },
      "command.preview": (request) => {
        const params = request.params || {};
        const command = params.command;
        const body = params.params || {};
        if (!["node.promote_subtree", "node.demote_subtree", "node.reorder_subtree", "node.set_parent"].includes(command)) {
          return rpcError(-32602, "unregistered command method");
        }
        if ("retry_scope" in body || "retry_key" in body) {
          return rpcError(-32602, "preview must not contain a retry envelope");
        }
        const node = nodeById(body.id);
        const expected = body.expected_revisions || {};
        if (!node || expected[node.path] !== fileRevision()) {
          return rpcError(-32003, "source revision changed; inspect the source again");
        }
        return rpcResponse({
          command,
          changed: true,
          id: body.id,
          files: [
            {
              path: node.path,
              revision: fileRevision(),
              after_revision: `file-rev-paged-${state.revision + 1}`,
              changed: true,
              hunks: [],
            },
          ],
        });
      },
      "node.promote_subtree": structureCommand,
      "node.demote_subtree": structureCommand,
      "node.reorder_subtree": structureCommand,
      "node.set_parent": structureCommand,
      "history.undo": (request) => historyStep(true, request),
      "history.redo": (request) => historyStep(false, request),
    },
  });
  state = server.state;
  Object.assign(state, {
    nodes: makeNodes(),
    revision: 1,
    snapshotRevision: "rev-paged-1",
    editing: options.editing !== false,
    titleEditing: options.titleEditing !== false,
    history: [],
    historyRedo: [],
  });
  return server;
}

function rowForNode(doc, id) {
  return allElements(doc.getElementById("view"), (node) => node.classList && node.classList.contains("exp-row") && node.getAttribute("data-id") === id)[0] || null;
}

function rowIds(doc) {
  return allElements(doc.getElementById("view"), (node) => node.classList && node.classList.contains("exp-row")).map((row) => row.getAttribute("data-id"));
}

function chooseTab(harness, label) {
  return Array.from(harness.doc.getElementById("tabs").children).find((button) => button.textContent === label);
}

async function openView(harness, label, pathname) {
  await connect(harness);
  if (pathname) {
    await harness.app.navigate(pathname);
    await settle();
  } else if (label) {
    const tab = chooseTab(harness, label);
    assert.ok(tab, `missing tab ${label}`);
    await click(tab);
    await settle();
  }
}

test("fold toggle via keyboard, group header and palette persists device-locally per view and announces collapsed branches", async () => {
  const server = createStructureServer();
  const storage = memoryStorage();
  const harness = setup(server, { pathname: "/outline", storage });
  await openView(harness);
  const doc = harness.doc;
  assert.equal(doc.getElementById("vault-label").textContent.includes("structure edits"), true);
  assert.ok(rowForNode(doc, "child"));

  keydown(doc, doc.getElementById("view"), "KeyG", { key: "g" });
  keydown(doc, doc.getElementById("view"), "KeyG", { key: "g" });
  await settle();
  // active first row one has no children; z a toggles its group
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z" });
  keydown(doc, doc.getElementById("view"), "KeyA", { key: "a" });
  await settle();
  assert.equal(rowForNode(doc, "one"), null);
  assert.equal(doc.getElementById("announcer").textContent, "Collapsed group work.org.");
  const header = byClass(doc.getElementById("view"), "exp-group-header-title")[0];
  assert.equal(header.getAttribute("aria-expanded"), "false");
  assert.equal(header.getAttribute("data-group"), "work.org");
  const stored = JSON.parse(storage.getItem("exponential.web.display.vault-structure").replace(/^$/, "{}") || storage.data.get("exponential.web.display.vault-structure"));
  assert.ok(Array.isArray(stored["view:outline"].collapsed));
  assert.ok(stored["view:outline"].collapsed.includes("group:work.org"));

  // Clicking the header expands it through the same command.
  await click(header);
  await settle();
  assert.ok(rowForNode(doc, "child"));

  // Select branch parent "two" and collapse its branch with z a, then expand.
  const twoRow = rowForNode(doc, "two");
  await click(byClass(twoRow, "node")[0]);
  await settle();
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z" });
  keydown(doc, doc.getElementById("view"), "KeyA", { key: "a" });
  await settle();
  assert.ok(rowForNode(doc, "two"));
  assert.equal(rowForNode(doc, "child"), null);
  assert.equal(doc.getElementById("announcer").textContent, "Collapsed Two branch.");
  const foldButton = byClass(rowForNode(doc, "two"), "exp-row-fold")[0];
  assert.ok(foldButton);
  assert.equal(foldButton.getAttribute("aria-expanded"), "false");
  await click(foldButton);
  await settle();
  assert.ok(rowForNode(doc, "child"));
  assert.equal(doc.getElementById("announcer").textContent, "Expanded Two branch.");
  assert.equal(countSent(harness.client, "node.promote_subtree"), 0);

  // Device storage persists a fresh session's folded state for the same view.
  keydown(doc, doc.getElementById("view"), "KeyG", { key: "g" });
  await settle();
  const twoAgain = rowForNode(doc, "two");
  await click(byClass(twoAgain, "node")[0]);
  await settle();
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z" });
  keydown(doc, doc.getElementById("view"), "KeyA", { key: "a" });
  await settle();
  assert.equal(rowForNode(doc, "child"), null);
  const restarted = setup(createStructureServer(), { pathname: "/outline", storage });
  await openView(restarted);
  assert.equal(rowForNode(restarted.doc, "child"), null);
  assert.equal(rowForNode(restarted.doc, "two").getAttribute("aria-expanded"), null);

  // Palette parity runs fold.toggle on the active item without RPC writes.
  const paletteHarness = setup(createStructureServer(), { pathname: "/outline", storage: memoryStorage() });
  await openView(paletteHarness);
  const pdoc = paletteHarness.doc;
  await click(byClass(rowForNode(pdoc, "two"), "node")[0]);
  await settle();
  keydown(pdoc, pdoc.getElementById("view"), "KeyK", { key: "k", metaKey: true });
  await settle();
  pdoc.getElementById("palette-input").value = "fold";
  fire(pdoc.getElementById("palette-input"), "input");
  await settle();
  keydown(pdoc, pdoc.getElementById("palette-input"), "Enter", { key: "Enter" });
  await settle();
  assert.equal(rowForNode(pdoc, "child"), null);
  assert.match(pdoc.getElementById("announcer").textContent, /Collapsed Two branch/);
  assert.equal(countSent(paletteHarness.client, "command.preview"), 0);
});

test("promote and demote keyboard and palette commands preview, apply with captured revision, refresh and undo", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  const childRow = rowForNode(doc, "child");
  await click(byClass(childRow, "node")[0]);
  await settle();
  keydown(doc, doc.getElementById("view"), "Comma", { key: "<", shiftKey: true });
  keydown(doc, doc.getElementById("view"), "Comma", { key: "<", shiftKey: true });
  await settle();
  await settle();
  await settle();
  const previewCall = harness.client.sent.find((entry) => entry.method === "command.preview");
  const applyCall = harness.client.sent.find((entry) => entry.method === "node.promote_subtree");
  assert.deepEqual(previewCall.params, {
    command: "node.promote_subtree",
    params: { id: "child", expected_revisions: { "work.org": "file-rev-paged-1" } },
  });
  assert.deepEqual(applyCall.params, {
    retry_scope: "scope-structure",
    retry_key: "retry-1",
    id: "child",
    expected_revisions: { "work.org": "file-rev-paged-1" },
    actor_label: "browser-preview",
  });
  assert.equal(server.state.nodes.find((node) => node.id === "child").level, 1);
  assert.equal(doc.getElementById("announcer").textContent, "Promote task saved.");
  // Selection and focus stay on the promoted row after refresh.
  assert.equal(harness.app.state.selectedKey, "work.org\u0000200");
  assert.equal(doc.activeElement, byClass(rowForNode(doc, "child"), "node")[0]);
  assert.equal(harness.app.state.history.canUndo(), true);

  // Palette parity runs demote.
  keydown(doc, doc.getElementById("view"), "KeyK", { key: "k", metaKey: true });
  await settle();
  doc.getElementById("palette-input").value = "demote";
  fire(doc.getElementById("palette-input"), "input");
  await settle();
  keydown(doc, doc.getElementById("palette-input"), "Enter", { key: "Enter" });
  await settle();
  await settle();
  await settle();
  const demoteApply = harness.client.sent.find((entry) => entry.method === "node.demote_subtree");
  assert.equal(demoteApply.params.id, "child");
  assert.equal(server.state.nodes.find((node) => node.id === "child").level, 2);
  const wrongScope = await rawRpc(harness.client, "history.undo", {
    retry_scope: "wrong-scope",
    retry_key: "retry-wrong-scope",
  });
  assert.equal(wrongScope.error.code, -32004);
  const missingKey = await rawRpc(harness.client, "history.redo", {
    retry_scope: "scope-structure",
  });
  assert.equal(missingKey.error.code, -32602);
  assert.equal(server.state.nodes.find((node) => node.id === "child").level, 2);

  // Undo restores the previous level through history.undo and refreshes.
  await harness.app.executeCommand("edit.undo", { kind: "app", ids: [], count: 1 }, { source: "key", args: {} });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((node) => node.id === "child").level, 1);
  assert.match(doc.getElementById("history-feedback").textContent, /Undid/);
  assert.equal(harness.app.state.selectedKey, "work.org\u0000200");
  assert.equal(doc.activeElement, byClass(rowForNode(doc, "child"), "node")[0]);
});

test("stale preview and read-only capabilities refuse structure edits with zero writes", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  await click(byClass(rowForNode(doc, "two"), "node")[0]);
  await settle();
  // External change bumps revision; old UI revision is now stale at preview.
  server.state.revision += 1;
  server.state.snapshotRevision = `rev-paged-${server.state.revision}`;
  keydown(doc, doc.getElementById("view"), "Comma", { key: "<", shiftKey: true });
  keydown(doc, doc.getElementById("view"), "Comma", { key: "<", shiftKey: true });
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.promote_subtree"), 0);
  assert.equal(doc.getElementById("stale").hidden, false);
  assert.match(doc.getElementById("stale").textContent, /Reload/i);
  assert.equal(server.state.nodes.find((node) => node.id === "two").level, 1);

  const readOnly = createStructureServer({ editing: false });
  const roHarness = setup(readOnly, { pathname: "/outline" });
  await openView(roHarness);
  const rdoc = roHarness.doc;
  await click(byClass(rowForNode(rdoc, "two"), "node")[0]);
  await settle();
  keydown(rdoc, rdoc.getElementById("view"), "Comma", { key: "<", shiftKey: true });
  keydown(rdoc, rdoc.getElementById("view"), "Comma", { key: "<", shiftKey: true });
  await settle();
  assert.match(rdoc.getElementById("announcer").textContent, /read-only|not available/i);
  assert.equal(roHarness.app.engine.getContext().capabilities.promote, false);
  assert.equal(roHarness.app.engine.getContext().capabilities.reorder, false);
  assert.equal(roHarness.app.engine.getContext().capabilities.move, false);
  assert.equal(roHarness.client.sent.filter((entry) => entry.method === "command.preview" || entry.method.endsWith("_subtree")).length, 0);
  const roBefore = clone(readOnly.state.nodes);
  const readOnlyRefusal = await rawRpc(roHarness.client, "node.promote_subtree", {
    retry_scope: "scope-structure",
    retry_key: "retry-read-only",
    id: "two",
    expected_revisions: { "work.org": "file-rev-paged-1" },
  });
  assert.equal(readOnlyRefusal.error.code, -32011);
  assert.deepEqual(readOnly.state.nodes, roBefore);
  const roPalette = setup(createStructureServer({ editing: false }), { pathname: "/outline" });
  await openView(roPalette);
  const rpd = roPalette.doc;
  await click(byClass(rowForNode(rpd, "two"), "node")[0]);
  await settle();
  keydown(rpd, rpd.getElementById("view"), "KeyK", { key: "k", metaKey: true });
  await settle();
  rpd.getElementById("palette-input").value = "promote";
  fire(rpd.getElementById("palette-input"), "input");
  await settle();
  keydown(rpd, rpd.getElementById("palette-input"), "Enter", { key: "Enter" });
  await settle();
  assert.equal(countSent(roPalette.client, "command.preview"), 0);
  assert.deepEqual(readOnly.state.nodes, roBefore);
});

test("reorder and move subtree share keyboard, palette and drag/drop commands with preview and zero cross-file writes", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  // Keyboard reorder down: select "two", Alt+Shift+J moves after sibling "three".
  await click(byClass(rowForNode(doc, "two"), "node")[0]);
  await settle();
  keydown(doc, doc.getElementById("view"), "KeyJ", { key: "j", altKey: true, shiftKey: true });
  await settle();
  await settle();
  await settle();
  const reorderApply = harness.client.sent.find((entry) => entry.method === "node.reorder_subtree");
  assert.deepEqual(reorderApply.params, {
    retry_scope: "scope-structure",
    retry_key: "retry-1",
    id: "two",
    after: "three",
    expected_revisions: { "work.org": "file-rev-paged-1" },
    actor_label: "browser-preview",
  });
  const orderAfter = rowIds(doc).filter((id) => id !== "other");
  assert.deepEqual(orderAfter, ["one", "three", "two", "child"]);
  assert.equal(doc.getElementById("announcer").textContent, "Reorder task saved.");

  // Palette reorder opens a keyboard-only picker, chooses an option and runs the same command.
  await click(byClass(rowForNode(doc, "one"), "node")[0]);
  await settle();
  keydown(doc, doc.getElementById("view"), "KeyK", { key: "k", metaKey: true });
  await settle();
  doc.getElementById("palette-input").value = "Reorder task in file";
  fire(doc.getElementById("palette-input"), "input");
  await settle();
  keydown(doc, doc.getElementById("palette-input"), "Enter", { key: "Enter" });
  await settle();
  assert.ok(doc.getElementById("modal-root").children.length > 0);
  const beforePickerEscape = harness.client.sent.length;
  keydown(doc, doc.getElementById("modal-root"), "Escape", { key: "Escape" });
  await settle();
  assert.equal(doc.getElementById("modal-root").children.length, 0);
  assert.equal(harness.client.sent.length, beforePickerEscape);
  assert.equal(doc.activeElement, byClass(rowForNode(doc, "one"), "node")[0]);
  keydown(doc, doc.getElementById("view"), "KeyK", { key: "k", metaKey: true });
  await settle();
  doc.getElementById("palette-input").value = "Reorder task in file";
  fire(doc.getElementById("palette-input"), "input");
  await settle();
  keydown(doc, doc.getElementById("palette-input"), "Enter", { key: "Enter" });
  await settle();
  const pickerOptions = byClass(doc.getElementById("modal-root"), "exp-structure-option");
  assert.ok(pickerOptions.length >= 2);
  await click(pickerOptions[pickerOptions.length - 1]);
  await settle();
  await settle();
  await settle();
  const reorderCalls = harness.client.sent.filter((entry) => entry.method === "node.reorder_subtree");
  assert.equal(reorderCalls.length, 2);

  // Move subtree via keyboard picker (m p) uses node.set_parent.
  const threeRow = rowForNode(doc, "three");
  await click(byClass(threeRow, "node")[0]);
  await settle();
  keydown(doc, doc.getElementById("view"), "KeyM", { key: "m" });
  keydown(doc, doc.getElementById("view"), "KeyP", { key: "p" });
  await settle();
  const moveOptions = byClass(doc.getElementById("modal-root"), "exp-structure-option");
  assert.ok(moveOptions.length > 0);
  const oneOption = moveOptions.find((button) => button.textContent.includes("Move under One"));
  assert.ok(oneOption);
  await click(oneOption);
  await settle();
  await settle();
  await settle();
  const moveApply = harness.client.sent.filter((entry) => entry.method === "node.set_parent").at(-1);
  assert.equal(moveApply.params.parent, "one");
  assert.equal(server.state.nodes.find((node) => node.id === "three").parent_id, "one");
  assert.equal(doc.getElementById("announcer").textContent, "Move task saved.");

  // Drag/drop emits the same named reorder command; Esc cancels with no mutation.
  const beforeDragCalls = harness.client.sent.length;
  const sourceRow = rowForNode(doc, "one");
  const targetRow = rowForNode(doc, "child");
  assert.ok(sourceRow && targetRow);
  const grip = byClass(sourceRow, "exp-row-grip")[0];
  const rect = (element) => {
    element.getBoundingClientRect = () => ({ top: 0, left: 0, width: 100, height: 40 });
  };
  doc.elementFromPoint = (x, y) => (x >= 50 ? targetRow : sourceRow);
  fire(grip, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
  fire(targetRow, "pointermove", { clientX: 60, clientY: 20 });
  await settle();
  assert.match(doc.getElementById("announcer").textContent, /Drop to move One/);
  fire(targetRow, "pointerup", { clientX: 60, clientY: 20 });
  await settle();
  await settle();
  await settle();
  const dragReorder = harness.client.sent.filter((entry) => entry.method === "node.reorder_subtree").at(-1);
  assert.ok(dragReorder);
  assert.equal(dragReorder.params.id, "one");
  assert.ok(dragReorder.params.before || dragReorder.params.after);

  const dragBefore = harness.client.sent.length;
  const source2 = rowForNode(doc, "child");
  const target2 = rowForNode(doc, "two");
  doc.elementFromPoint = () => target2;
  const grip2 = byClass(source2, "exp-row-grip")[0];
  fire(grip2, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 2 });
  fire(target2, "pointermove", { clientX: 60, clientY: 20 });
  await settle();
  keydown(doc, doc.getElementById("view"), "Escape", { key: "Escape" });
  await settle();
  assert.equal(harness.client.sent.length, dragBefore);
  assert.match(doc.getElementById("announcer").textContent, /Drag cancelled/);

  // Cross-file drop is refused with no preview or mutation.
  const crossBefore = harness.client.sent.length;
  const source3 = rowForNode(doc, "two");
  const otherRow = rowForNode(doc, "other");
  doc.elementFromPoint = () => otherRow;
  const grip3 = byClass(source3, "exp-row-grip")[0];
  fire(grip3, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 3 });
  fire(otherRow, "pointermove", { clientX: 60, clientY: 20 });
  await settle();
  assert.match(doc.getElementById("announcer").textContent, /Cross-file moves/);
  fire(otherRow, "pointerup", { clientX: 60, clientY: 20 });
  await settle();
  assert.equal(harness.client.sent.length, crossBefore);
});

test("drag/drop moves a subtree in the same file through node.set_parent and refuses cross-file drops", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  const sourceRow = rowForNode(doc, "child");
  const targetRow = rowForNode(doc, "one");
  const sourceGrip = byClass(sourceRow, "exp-row-grip")[0];
  doc.elementFromPoint = () => targetRow;
  fire(sourceGrip, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 7 });
  fire(targetRow, "pointermove", { clientX: 60, clientY: 20 });
  await settle();
  assert.match(doc.getElementById("announcer").textContent, /Drop to move Child under One/);
  assert.equal(targetRow.getAttribute("data-drop-target"), "inside");
  fire(targetRow, "pointerup", { clientX: 60, clientY: 20 });
  await settle();
  await settle();
  await settle();
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  assert.deepEqual(preview.params, {
    command: "node.set_parent",
    params: { id: "child", parent: "one", expected_revisions: { "work.org": "file-rev-paged-1" } },
  });
  const apply = harness.client.sent.find((entry) => entry.method === "node.set_parent");
  assert.equal(apply.params.id, "child");
  assert.equal(apply.params.parent, "one");
  assert.equal(server.state.nodes.find((node) => node.id === "child").parent_id, "one");
  assert.equal(doc.getElementById("announcer").textContent, "Move task saved.");

  // Row drag onto a same-parent sibling reorders using the same named command as keyboard.
  const twoRow = rowForNode(doc, "two");
  const oneRow = rowForNode(doc, "one");
  const twoGrip = byClass(twoRow, "exp-row-grip")[0];
  doc.elementFromPoint = () => oneRow;
  fire(twoGrip, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 8 });
  fire(oneRow, "pointermove", { clientX: 60, clientY: 20 });
  await settle();
  assert.match(doc.getElementById("announcer").textContent, /Drop to move Two before One/);
  fire(oneRow, "pointerup", { clientX: 60, clientY: 20 });
  await settle();
  await settle();
  await settle();
  const reorder = harness.client.sent.filter((entry) => entry.method === "node.reorder_subtree").at(-1);
  assert.equal(reorder.params.id, "two");
  assert.equal(reorder.params.before, "one");

  // Dropping a parent on its own descendant is refused without a preview or mutation.
  const parentRow = rowForNode(doc, "one");
  const descendantRow = rowForNode(doc, "child");
  assert.ok(parentRow && descendantRow);
  const parentGrip = byClass(parentRow, "exp-row-grip")[0];
  const beforeRefusal = harness.client.sent.length;
  doc.elementFromPoint = () => descendantRow;
  fire(parentGrip, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 9 });
  fire(descendantRow, "pointermove", { clientX: 60, clientY: 20 });
  await settle();
  assert.match(doc.getElementById("announcer").textContent, /own subtree/);
  fire(descendantRow, "pointerup", { clientX: 60, clientY: 20 });
  await settle();
  assert.equal(harness.client.sent.length, beforeRefusal);
});

test("row fold button toggles the clicked unselected row while selection stays put", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  const oneRow = rowForNode(doc, "one");
  await click(byClass(oneRow, "node")[0]);
  await settle();
  const selectedBefore = harness.app.state.selectedKey;
  assert.equal(selectedBefore, "work.org\u00000");
  const twoFold = byClass(rowForNode(doc, "two"), "exp-row-fold")[0];
  assert.ok(twoFold);
  assert.equal(twoFold.getAttribute("aria-expanded"), "true");
  await click(twoFold);
  await settle();
  assert.equal(rowForNode(doc, "child"), null);
  assert.ok(rowForNode(doc, "two"));
  assert.equal(harness.app.state.selectedKey, selectedBefore);
  assert.equal(byClass(rowForNode(doc, "two"), "exp-row-fold")[0].getAttribute("aria-expanded"), "false");
  assert.equal(doc.getElementById("announcer").textContent, "Collapsed Two branch.");
  await click(byClass(rowForNode(doc, "two"), "exp-row-fold")[0]);
  await settle();
  assert.ok(rowForNode(doc, "child"));
  assert.equal(harness.app.state.selectedKey, selectedBefore);
  assert.equal(doc.getElementById("announcer").textContent, "Expanded Two branch.");
});

test("board layout refuses fold toggle without persisting or hiding cards", async () => {
  const storage = memoryStorage();
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/board", storage });
  await openView(harness);
  const doc = harness.doc;
  const cardFor = (id) =>
    allElements(
      doc.getElementById("view"),
      (node) => node.classList && node.classList.contains("exp-card-wrap") && node.getAttribute("data-id") === id
    )[0] || null;
  const twoCard = cardFor("two");
  assert.ok(twoCard);
  await click(byClass(twoCard, "exp-board-card")[0]);
  await settle();
  const cardsBefore = byClass(doc.getElementById("view"), "exp-board-card").length;
  assert.ok(cardsBefore >= 3);
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z" });
  keydown(doc, doc.getElementById("view"), "KeyA", { key: "a" });
  await settle();
  assert.equal(doc.getElementById("announcer").textContent, "Folding is not available on the board layout.");
  assert.equal(byClass(doc.getElementById("view"), "exp-board-card").length, cardsBefore);
  assert.equal(harness.app.state.display.collapsed.length, 0);
  assert.equal(storage.getItem("exponential.web.display.vault-structure"), null);
  assert.equal(countSent(harness.client, "command.preview"), 0);
});

test("structure-only paged capabilities enable structure commands, disable other mutations and refresh retry scope on reload", async () => {
  const server = createStructureServer({ titleEditing: false });
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  const ctx = harness.app.engine.getContext();
  assert.equal(ctx.readOnly, false);
  assert.equal(ctx.capabilities.promote, true);
  assert.equal(ctx.capabilities.demote, true);
  assert.equal(ctx.capabilities.reorder, true);
  assert.equal(ctx.capabilities.move, true);
  assert.equal(ctx.capabilities.create, false);
  assert.equal(ctx.capabilities.workflow, false);
  assert.equal(ctx.capabilities.priority, false);
  assert.match(doc.getElementById("vault-label").textContent, /structure edits/);
  assert.equal(doc.getElementById("vault-label").textContent.includes("title editing"), false);
  assert.match(doc.getElementById("new-task").getAttribute("title"), /structure edits/);
  assert.equal(countSent(harness.client, "mutations.retry_scope"), 1);

  // Title editing remains unavailable when node.edit_title is missing.
  const childRow = rowForNode(doc, "child");
  await click(byClass(childRow, "node")[0]);
  await settle();
  keydown(doc, doc.getElementById("view"), "KeyE", { key: "e" });
  await settle();
  assert.match(doc.getElementById("announcer").textContent, /read-only|not available|unavailable/i);
  assert.equal(doc.getElementById("edit-title").getAttribute("data-inline-title-editor"), null);

  keydown(doc, doc.getElementById("view"), "Comma", { key: "<", shiftKey: true });
  keydown(doc, doc.getElementById("view"), "Comma", { key: "<", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.promote_subtree"), 1);
  assert.equal(server.state.nodes.find((node) => node.id === "child").level, 1);

  await harness.app.reloadCurrentRoute();
  await settle();
  assert.equal(countSent(harness.client, "mutations.retry_scope"), 2);
});

test("structure picker is styled, traps keys, traverses options and restores row focus on stale refusal", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  await click(byClass(rowForNode(doc, "one"), "node")[0]);
  await settle();
  keydown(doc, doc.getElementById("view"), "KeyK", { key: "k", metaKey: true });
  await settle();
  doc.getElementById("palette-input").value = "Reorder task in file";
  fire(doc.getElementById("palette-input"), "input");
  await settle();
  keydown(doc, doc.getElementById("palette-input"), "Enter", { key: "Enter" });
  await settle();
  const layer = doc.getElementById("modal-root").children[0];
  assert.ok(layer);
  assert.equal(layer.classList.contains("exp-picker-layer"), true);
  assert.equal(layer.classList.contains("exp-structure-layer"), true);
  const dialog = byClass(layer, "exp-structure-picker")[0];
  assert.ok(dialog);
  assert.equal(dialog.getAttribute("role"), "dialog");
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  const listbox = byClass(dialog, "exp-structure-options")[0];
  assert.equal(listbox.getAttribute("role"), "listbox");
  const options = byClass(dialog, "exp-structure-option");
  assert.ok(options.length >= 2);
  assert.equal(doc.activeElement, options[0]);
  const pressOnOption = (element, key) => {
    const event = fire(element, "keydown", { key });
    return event;
  };
  pressOnOption(options[0], "ArrowDown");
  assert.equal(doc.activeElement, options[1]);
  pressOnOption(options[1], "End");
  assert.equal(doc.activeElement, options[options.length - 1]);
  pressOnOption(options[options.length - 1], "Home");
  assert.equal(doc.activeElement, options[0]);
  pressOnOption(options[0], "ArrowUp");
  assert.equal(doc.activeElement, options[options.length - 1]);

  // Stale preview refuses without apply and restores focus to the source row.
  server.state.revision += 1;
  server.state.snapshotRevision = `rev-paged-${server.state.revision}`;
  const previewsBefore = countSent(harness.client, "command.preview");
  await click(options[options.length - 1]);
  await settle();
  await settle();
  assert.equal(doc.getElementById("modal-root").children.length, 0);
  assert.equal(countSent(harness.client, "command.preview"), previewsBefore + 1);
  assert.equal(countSent(harness.client, "node.reorder_subtree"), 0);
  assert.equal(doc.getElementById("stale").hidden, false);
  assert.equal(doc.activeElement, byClass(rowForNode(doc, "one"), "node")[0]);
});

test("drag threshold, slot height, Esc cancel and immediate post-drag click suppression", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const doc = harness.doc;
  const source = rowForNode(doc, "two");
  source.getBoundingClientRect = () => ({ top: 0, left: 0, width: 100, height: 42 });
  const grip = byClass(source, "exp-row-grip")[0];
  fire(grip, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 21 });
  fire(source, "pointermove", { clientX: 3, clientY: 0 });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), null);
  assert.equal(doc.getElementById("announcer").textContent, "");
  fire(source, "pointerup", { clientX: 3, clientY: 0 });
  await settle();
  const belowThresholdClick = fire(doc.getElementById("view"), "click");
  assert.equal(belowThresholdClick.defaultPrevented, false);

  fire(grip, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 22 });
  fire(source, "pointermove", { clientX: 12, clientY: 0 });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), "true");
  assert.equal(source.getAttribute("data-slot-height"), "42");
  assert.equal(harness.app.engine.getContext().dragging, true);
  assert.match(doc.getElementById("announcer").textContent, /Dragging Two/);
  fire(source, "pointerup", { clientX: 12, clientY: 0 });
  await settle();
  assert.equal(doc.getElementById("announcer").textContent, "Drag cancelled.");
  let reachedTarget = false;
  doc.getElementById("view").addEventListener("click", () => { reachedTarget = true; }, { once: true });
  const sameGestureClick = fire(doc.getElementById("view"), "click");
  assert.equal(sameGestureClick.defaultPrevented, true);
  assert.equal(reachedTarget, false, "suppressed click does not reach the row");

  // A new pointerdown clears any leftover suppression before the next click.
  const grip2 = byClass(rowForNode(doc, "two"), "exp-row-grip")[0];
  fire(grip2, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 23 });
  fire(rowForNode(doc, "two"), "pointermove", { clientX: 12, clientY: 0 });
  await settle();
  keydown(doc, doc.getElementById("view"), "Escape", { key: "Escape" });
  await settle();
  assert.match(doc.getElementById("announcer").textContent, /Drag cancelled/);
  fire(doc.getElementById("view"), "pointerdown");
  const afterPointerdownClick = fire(doc.getElementById("view"), "click");
  assert.equal(afterPointerdownClick.defaultPrevented, false);

  // The zero-delay timer also clears suppression without a pointerdown.
  const grip3 = byClass(rowForNode(doc, "two"), "exp-row-grip")[0];
  fire(grip3, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 24 });
  fire(rowForNode(doc, "two"), "pointermove", { clientX: 12, clientY: 0 });
  await settle();
  keydown(doc, doc.getElementById("view"), "Escape", { key: "Escape" });
  await settle();
  harness.clock.advance(0);
  const timerClick = fire(doc.getElementById("view"), "click");
  assert.equal(timerClick.defaultPrevented, false);
});

test("structure edits support the snapshot fallback and unmanaged nodes refuse without RPC", async () => {
  const fallbackServer = createStructureServer({ fallback: true });
  const harness = setup(fallbackServer, { pathname: "/" });
  await connect(harness);
  const doc = harness.doc;
  const outlineTab = Array.from(doc.getElementById("tabs").children).find((button) => button.textContent === "Outline");
  assert.ok(outlineTab, "missing fallback Outline tab");
  await click(outlineTab);
  await settle();
  const childRow = rowForNode(doc, "child");
  assert.ok(childRow, "missing fallback structure row");
  await click(byClass(childRow, "node")[0]);
  await settle();
  keydown(doc, doc.getElementById("view"), "Comma", { key: "<", shiftKey: true });
  keydown(doc, doc.getElementById("view"), "Comma", { key: "<", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.promote_subtree"), 1);
  assert.equal(fallbackServer.state.nodes.find((node) => node.id === "child").level, 1);
  assert.ok(countSent(harness.client, "vault.snapshot") >= 2);
  assert.equal(doc.getElementById("announcer").textContent, "Promote task saved.");

  const unmanaged = createStructureServer();
  unmanaged.state.nodes[0].id = null;
  const uh = setup(unmanaged, { pathname: "/outline" });
  await openView(uh);
  const udoc = uh.doc;
  const firstRow = byClass(udoc.getElementById("view"), "exp-row")[0];
  await click(byClass(firstRow, "node")[0]);
  await settle();
  keydown(udoc, udoc.getElementById("view"), "Comma", { key: "<", shiftKey: true });
  keydown(udoc, udoc.getElementById("view"), "Comma", { key: "<", shiftKey: true });
  await settle();
  assert.match(udoc.getElementById("announcer").textContent, /no Org ID/i);
  assert.equal(countSent(uh.client, "command.preview"), 0);
});

test("pending saves and capture block structure commands with named reasons and zero RPCs", async () => {
  const server = createStructureServer();
  const harness = setup(server, { pathname: "/outline" });
  await openView(harness);
  const { doc, app, client } = harness;
  await click(byClass(rowForNode(doc, "two"), "node")[0]);
  await settle();
  const target = {
    kind: "nodes",
    ids: ["two"],
    activeId: "two",
    nodeKey: "work.org\u0000200",
    selectedIds: [],
    count: 1,
  };
  const beforeNodes = clone(server.state.nodes);
  const flags = [
    ["commandFeedback", { phase: "pending" }, /Wait for the current save before changing structure/],
    ["composer", { open: true, pending: true }, /Wait for the active capture to finish before changing structure/],
    ["composer", { open: true }, /Wait for the active capture to finish before changing structure/],
  ];
  for (const [key, value, pattern] of flags) {
    const previous = app.state[key];
    app.state[key] = value;
    const previews = countSent(client, "command.preview");
    const applies =
      countSent(client, "node.promote_subtree") + countSent(client, "node.set_parent");
    const outcome = await app.executeCommand("node.promote_subtree", target, {
      source: "key",
      args: {},
    });
    assert.equal(outcome && outcome.kind, "disabled", key);
    assert.match(outcome.reason, pattern, key);
    assert.match(doc.getElementById("announcer").textContent, pattern, key);
    assert.equal(countSent(client, "command.preview"), previews, key);
    assert.equal(
      countSent(client, "node.promote_subtree") + countSent(client, "node.set_parent"),
      applies,
      key
    );
    app.state[key] = previous;
  }
  app.state.fieldFeedback.set("probe", { pending: true });
  const fieldOutcome = await app.executeCommand("node.promote_subtree", target, {
    source: "key",
    args: {},
  });
  assert.equal(fieldOutcome && fieldOutcome.kind, "disabled");
  assert.match(fieldOutcome.reason, /Wait for the current save before changing structure/);
  app.state.fieldFeedback.clear();
  assert.deepEqual(server.state.nodes, beforeNodes);
  assert.equal(countSent(client, "command.preview"), 0);
});
