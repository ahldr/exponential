"use strict";

const assert = require("node:assert/strict");
const { test } = require("./test-helpers/test.js");
const {
  allText,
  byClass,
  click,
  configureWindow,
  createClock,
  createDocument,
  fire,
  press,
  settle,
} = require("./test-helpers/dom.js");

const { createApp } = require("./test-helpers/client.js");
const Commands = require("./commands.js");
const Keys = require("./keys.js");
const Palette = require("./palette.js");
const Help = require("./help.js");

const {
  createGate,
  createGatedClient,
  createMockServer,
  makeNode,
  makeSnapshot,
  rpcError,
  rpcResponse,
} = require("./test-helpers/rpc.js");

function revision(counter, bytes = 128) {
  return `${String(counter).padStart(64, "0")} (${bytes} bytes)`;
}

function makeFallbackSnapshot(options = {}) {
  const title = options.title || "Alpha";
  const revisionToken = options.revision || revision(1);
  return makeSnapshot({
    vault: "TestVault",
    snapshotRevision: "snap-1",
    today: "2026-12-27",
    editing: options.editing !== false,
    files: [{ path: "TODO.org", revision: revisionToken }],
    nodes: [
      makeNode({
        id: "task-1",
        path: "TODO.org",
        title,
        line: 2,
        byte_start: 10,
        byte_end: 20,
        priority: "A",
        exp_key: "T-1",
        tags: ["ops"],
      }),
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
  });
}

function pagedNode(title, revisionToken) {
  return makeNode({
    id: "task-paged",
    path: "paged.org",
    title,
    line: 2,
    byte_start: 10,
    byte_end: 20,
    priority: "A",
    exp_key: "P-1",
    tags: [],
    revision: revisionToken,
  });
}

function createServer(options = {}) {
  const paged = Boolean(options.paged);
  const editing = options.editing !== false;
  const undoCapability = options.undoCapability !== false;
  const initial = {
    paged,
    editing,
    undoCapability,
    title: options.title || (paged ? "Paged task" : "Alpha"),
    revisionCounter: 1,
    snapshotCounter: 1,
    revision: revision(1),
    fileRevisions: {},
    ledger: new Map(),
    undo: [],
    redo: [],
    historyErrors: [],
    writes: 0,
    nextToken: 1,
    limits: options.limits || {},
    retryScope: "scope-1",
    minimalTitleResponse: Boolean(options.minimalTitleResponse),
  };

  function capabilityMethods() {
    const methods = paged
      ? [
          "system.capabilities",
          "view.query",
          "node.detail",
          "search.query",
          "diagnostics.list",
        ]
      : ["vault.snapshot"];
    if (initial.editing) {
      methods.push("mutations.retry_scope", "node.edit_title", "command.preview");
    }
    if (initial.undoCapability) methods.push("history.undo", "history.redo");
    return methods;
  }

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
      editing: state.editing,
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

  function previewEdit(request) {
    const params = request.params || {};
    if (!state.editing) return rpcError(-32601, "method not found");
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

  function editTitle(request) {
    if (!state.editing) return rpcError(-32601, "method not found");
    const params = request.params || {};
    if (params.retry_scope !== state.retryScope) {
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
      result = state.minimalTitleResponse
        ? {
            changed: true,
            id: params.id,
            path,
            revision: applied.afterRevision,
            actor: "shared-rpc-credential",
            actor_label: "browser-preview",
          }
        : {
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
      if (!state.minimalTitleResponse) state.nextToken += 1;
    } else {
      result = {
        changed: false,
        id: params.id,
        path,
        revision: currentRevision(),
        ...(state.minimalTitleResponse
          ? {}
          : {
              files: [
                {
                  path,
                  before_revision: currentRevision(),
                  after_revision: currentRevision(),
                  changed: false,
                },
              ],
            }),
      };
    }
    state.ledger.set(params.retry_key, { fingerprint, result });
    return rpcResponse(result);
  }

  function historyRequest(undo, request) {
    if (!state.undoCapability) return rpcError(-32601, "method not found");
    const params = request.params || {};
    const allowed = new Set(["retry_scope", "retry_key", "actor_label"]);
    for (const key of Object.keys(params)) {
      if (!allowed.has(key)) {
        return rpcError(-32602, "history step accepts only retry parameters");
      }
    }
    if (params.retry_scope !== state.retryScope) {
      return rpcError(-32004, "retry scope does not match");
    }
    if (typeof params.retry_key !== "string" || !params.retry_key) {
      return rpcError(-32602, "retry_key is required");
    }
    const historyFingerprint = JSON.stringify({ method: request.method, params });
    const prior = state.ledger.get(params.retry_key);
    if (prior) {
      if (prior.fingerprint !== historyFingerprint) {
        return rpcError(-32004, "retry key already used for a different request");
      }
      if (prior.error) return prior.error;
      return rpcResponse(prior.result);
    }
    if (state.historyErrors.length > 0) {
      const queued = state.historyErrors.shift();
      const error = rpcError(
        queued.code || -32003,
        queued.message || "cannot undo",
        queued.data
      );
      state.ledger.set(params.retry_key, { fingerprint: historyFingerprint, error });
      return error;
    }
    const step = historyStep(undo);
    if (step.error) {
      state.ledger.set(params.retry_key, { fingerprint: historyFingerprint, error: step.error });
      return step.error;
    }
    state.ledger.set(params.retry_key, { fingerprint: historyFingerprint, result: step.result });
    return rpcResponse(step.result);
  }

  let state;
  const server = createMockServer(makeFallbackSnapshot({ editing }), {
    vaultId: paged ? "vault-paged" : "vault-1",
    retryScope: "scope-1",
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
      vault_id: paged ? "vault-paged" : "vault-1",
      editing: state.editing,
      previews: state.editing,
      undo: state.undoCapability,
      methods: capabilityMethods(),
      limits: {
        view_page_default: 50,
        history_entries: 200,
        history_bytes: 20971520,
        ...state.limits,
      },
    }),
    handlers: {
      "vault.snapshot": (request) => {
        const snapshot = currentSnapshot();
        if (request.params && request.params.known_revision === snapshot.snapshot_revision) {
          return rpcResponse({
            unchanged: true,
            snapshot_revision: snapshot.snapshot_revision,
            today: snapshot.today,
          });
        }
        return rpcResponse(snapshot);
      },
      "view.query": (request) => {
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
      },
      "node.detail": () => {
        const node = currentNode();
        return rpcResponse({
          vault: "TestVault",
          node,
          file: { path: "paged.org", revision: currentRevision() },
          location: {
            path: "paged.org",
            line: node.line,
            byte_start: node.byte_start,
            byte_end: node.byte_end,
            level: 1,
          },
          span: {
            byte_start: node.byte_start,
            byte_end: node.byte_end,
            subtree_byte_start: node.byte_start,
            subtree_byte_end: node.byte_end,
          },
          body: {
            byte_start: node.byte_start,
            byte_end: node.byte_end,
            line_start: node.line,
            line_end: node.line,
            length_bytes: 0,
          },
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
      },
      "command.preview": previewEdit,
      "node.edit_title": editTitle,
      "history.undo": (request) => historyRequest(true, request),
      "history.redo": (request) => historyRequest(false, request),
    },
  });
  state = server.state;
  Object.assign(state, initial);
  return server;
}

function setup(server, options = {}) {
  const doc = createDocument(options.pathname || "/");
  const clock = createClock();
  const client = createGatedClient(server, options);
  const win = configureWindow(doc, {
    platform: options.platform,
    storage: options.storage,
    retryPrefix: options.retryPrefix || "retry",
    innerWidth: options.innerWidth,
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
  return { doc, app, clock, win, client, sent: client.sent };
}

async function connect(harness) {
  harness.doc.getElementById("token").value = "secret-token";
  await click(harness.doc.getElementById("connect"));
  await settle(24);
}

function keydown(doc, target, code, extras = {}) {
  return press(target, code, extras);
}

function countSent(server, method) {
  return server.state.calls.filter((entry) => entry.method === method).length;
}

function typeInto(doc, input, value) {
  input.value = value;
  fire(input, "input");
}

async function selectOutlineTask(harness) {
  const tab = Array.from(harness.doc
    .getElementById("tabs")
    .children).find((button) => button.textContent === "Outline");
  assert.ok(tab, "missing Outline tab");
  await click(tab);
  await settle(24);
  const node = byClass(harness.doc.getElementById("view"), "node")[0];
  assert.ok(node, "missing task row");
  await click(node);
  await settle(24);
}

async function editFallbackTitle(harness, title) {
  const doc = harness.doc;
  const node = byClass(doc.getElementById("view"), "node")[0];
  assert.ok(node, "missing task row");
  await click(node);
  await settle(24);
  doc.getElementById("edit-title").value = title;
  await click(doc.getElementById("save-title"));
  await settle(24);
  await settle(24);
}

function rowForPaged(doc) {
  return byClass(doc.getElementById("view"), "exp-list-row")[0] || doc.getElementById("view");
}

async function editPagedTitle(harness, title) {
  const doc = harness.doc;
  const view = doc.getElementById("view");
  const row = rowForPaged(doc);
  const open = byClass(row, "node")[0];
  assert.ok(open, "missing paged row node");
  await click(open);
  await settle(24);
  keydown(doc, view, "KeyE", { key: "e" });
  await settle(24);
  assert.equal(harness.app.engine.topLayer().kind, "editor");
  const input = doc.getElementById("edit-title");
  typeInto(doc, input, title);
  keydown(doc, input, "Enter", { key: "Enter" });
  await settle(24);
  await settle(24);
  await settle(24);
}

test("fallback multi-step undo/redo restores titles and revisions, clears redo on mutation and updates controls", async () => {
  const server = createServer();
  const harness = setup(server);
  const { doc, app } = harness;
  await connect(harness);
  await selectOutlineTask(harness);

  assert.equal(doc.getElementById("history-undo").disabled, false);
  assert.equal(doc.getElementById("history-undo").getAttribute("aria-disabled"), "true");
  assert.equal(doc.getElementById("history-undo").getAttribute("aria-describedby"), "history-undo-reason");
  assert.equal(doc.getElementById("history-undo").getAttribute("title"), "Nothing to undo.");
  assert.equal(doc.getElementById("history-undo-reason").textContent, "Nothing to undo.");
  assert.equal(doc.getElementById("history-redo").disabled, false);
  assert.equal(doc.getElementById("history-redo").getAttribute("aria-disabled"), "true");
  assert.equal(doc.getElementById("history-redo-reason").textContent, "Nothing to redo.");

  await editFallbackTitle(harness, "Beta");
  assert.equal(server.state.title, "Beta");
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(doc.getElementById("history-undo").disabled, false);
  assert.equal(doc.getElementById("history-undo").getAttribute("aria-disabled"), "false");
  assert.match(doc.getElementById("history-undo").getAttribute("title"), /Undo \(⌘Z\)/);
  assert.match(doc.getElementById("history-undo-reason").textContent, /Undo \(⌘Z\)/);
  assert.equal(doc.getElementById("history-redo").getAttribute("aria-disabled"), "true");

  await editFallbackTitle(harness, "Gamma");
  assert.equal(server.state.title, "Gamma");
  assert.equal(app.state.history.undoCount(), 2);

  const snapshotsBeforeUndo = countSent(server, "vault.snapshot");
  const undoEvent = keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  assert.equal(undoEvent.defaultPrevented, true);
  await settle(24);
  await settle(24);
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
  assert.equal(doc.getElementById("history-feedback").hidden, false);
  assert.equal(doc.getElementById("history-feedback").textContent, "Undid Edit title.");
  assert.equal(doc.getElementById("history-feedback").getAttribute("data-kind"), "success");
  assert.equal(doc.getElementById("announcer").textContent, "Undid Edit title.");
  assert.equal(doc.getElementById("history-undo").getAttribute("aria-disabled"), "false");
  assert.equal(doc.getElementById("history-redo").getAttribute("aria-disabled"), "false");
  assert.equal(app.state.selectedKey, "TODO.org\u000010");
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Alpha");
  assert.equal(app.state.history.undoCount(), 0);
  assert.equal(app.state.history.redoCount(), 2);
  assert.equal(doc.getElementById("history-undo").getAttribute("aria-disabled"), "true");
  assert.equal(doc.getElementById("history-undo").getAttribute("title"), "Nothing to undo.");

  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true, shiftKey: true });
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Beta");
  assert.equal(countSent(server, "history.redo"), 1);
  assert.equal(doc.getElementById("history-feedback").textContent, "Redid Edit title.");
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(app.state.history.redoCount(), 1);

  await editFallbackTitle(harness, "Delta");
  assert.equal(server.state.title, "Delta");
  assert.equal(app.state.history.undoCount(), 2);
  assert.equal(app.state.history.redoCount(), 0);
  assert.equal(doc.getElementById("history-redo").getAttribute("aria-disabled"), "true");
  const redoBefore = countSent(server, "history.redo");
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true, shiftKey: true });
  await settle(24);
  assert.equal(countSent(server, "history.redo"), redoBefore);
  assert.equal(doc.getElementById("announcer").textContent, "Nothing to redo.");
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

  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  await settle(24);
  assert.equal(server.state.writes, writesBefore);
  assert.equal(countSent(server, "vault.snapshot"), snapshotsBefore);
  assert.equal(app.state.stale, true);
  assert.match(doc.getElementById("stale").textContent, /Undo refused; files changed externally: TODO\.org/);
  assert.match(doc.getElementById("history-feedback").textContent, /Undo refused; files changed externally: TODO\.org/);
  assert.equal(doc.getElementById("history-feedback").getAttribute("data-kind"), "danger");
  assert.match(doc.getElementById("live-assertive").textContent, /Undo refused; files changed externally: TODO\.org/);
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(server.state.undo.length, 1);

  const undoBefore = countSent(server, "history.undo");
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  assert.equal(countSent(server, "history.undo"), undoBefore);
  assert.match(doc.getElementById("announcer").textContent, /stale/);

  await click(doc.getElementById("reload"));
  await settle(24);
  await settle(24);
  assert.equal(app.state.stale, false);
  assert.equal(server.state.title, "External");
  assert.equal(app.state.history.undoCount(), 1);

  const redoServer = createServer();
  const redoHarness = setup(redoServer);
  await connect(redoHarness);
  await selectOutlineTask(redoHarness);
  await editFallbackTitle(redoHarness, "Beta");
  keydown(redoHarness.doc, redoHarness.doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  await settle(24);
  assert.equal(redoServer.state.title, "Alpha");
  assert.equal(redoHarness.app.state.history.redoCount(), 1);
  redoServer.state.title = "External again";
  redoServer.state.revisionCounter += 1;
  redoServer.state.revision = revision(redoServer.state.revisionCounter, 150);
  const redoWritesBefore = redoServer.state.writes;
  keydown(redoHarness.doc, redoHarness.doc.getElementById("view"), "KeyZ", {
    key: "z",
    metaKey: true,
    shiftKey: true,
  });
  await settle(24);
  await settle(24);
  assert.equal(redoServer.state.writes, redoWritesBefore);
  assert.match(redoHarness.doc.getElementById("stale").textContent, /Redo refused; files changed externally: TODO\.org/);
  assert.match(redoHarness.doc.getElementById("history-feedback").textContent, /Redo refused; files changed externally: TODO\.org/);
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
  await settle(24);
  assert.equal(outcome.kind, "stale");
  assert.equal(server.state.writes, writesBefore);
  assert.equal(countSent(server, "vault.snapshot"), snapshotsBefore);
  assert.match(doc.getElementById("stale").textContent, /files changed externally: a\.org, b\.org/);
  assert.match(doc.getElementById("history-feedback").textContent, /a\.org, b\.org/);
  assert.equal(doc.getElementById("history-feedback").getAttribute("data-kind"), "danger");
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

  app.state.selectedKey = null;
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Beta");
  assert.equal(doc.getElementById("history-feedback").textContent, "Undid a change made in another tab.");
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(app.state.history.redoCount(), 0);
  assert.equal(server.state.undo.length, 1);
  assert.equal(app.state.selectedKey, null);

  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Alpha");
  assert.equal(doc.getElementById("history-feedback").textContent, "Undid Edit title.");
  assert.equal(app.state.history.undoCount(), 0);
  assert.equal(app.state.history.redoCount(), 1);
  assert.equal(app.state.selectedKey, "TODO.org\u000010");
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
  assert.equal(doc.getElementById("history-undo").getAttribute("aria-disabled"), "false");

  const queriesBefore = countSent(server, "view.query");
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Paged task");
  assert.equal(countSent(server, "history.undo"), 1);
  assert.ok(countSent(server, "view.query") > queriesBefore);
  assert.ok(allText(doc.getElementById("view")).includes("Paged task"));
  assert.equal(doc.getElementById("history-feedback").textContent, "Undid Edit title.");
  assert.equal(app.state.history.redoCount(), 1);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  assert.equal(app.state.selectedKey, "paged.org\u000010");

  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true, shiftKey: true });
  await settle(24);
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Paged renamed");
  assert.ok(allText(doc.getElementById("view")).includes("Paged renamed"));
  assert.equal(doc.getElementById("history-feedback").textContent, "Redid Edit title.");

  const readOnlyServer = createServer({ paged: true, editing: false, undoCapability: false });
  const readOnly = setup(readOnlyServer, { pathname: "/tasks" });
  await connect(readOnly);
  assert.equal(readOnly.doc.getElementById("history-undo").disabled, false);
  assert.equal(readOnly.doc.getElementById("history-undo").getAttribute("aria-disabled"), "true");
  assert.equal(readOnly.doc.getElementById("history-undo").getAttribute("title"), "Vault is read-only.");
  assert.equal(readOnly.doc.getElementById("history-undo-reason").textContent, "Vault is read-only.");
  keydown(readOnly.doc, readOnly.doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  assert.match(readOnly.doc.getElementById("announcer").textContent, /Vault is read-only/);
  assert.equal(countSent(readOnlyServer, "history.undo"), 0);

  const noHistoryServer = createServer({ paged: true, undoCapability: false });
  const noHistory = setup(noHistoryServer, { pathname: "/tasks" });
  await connect(noHistory);
  assert.equal(noHistory.doc.getElementById("history-undo").disabled, false);
  assert.equal(noHistory.doc.getElementById("history-undo").getAttribute("aria-disabled"), "true");
  assert.equal(
    noHistory.doc.getElementById("history-undo").getAttribute("title"),
    "Undo is not available from this service yet."
  );
  assert.equal(
    noHistory.doc.getElementById("history-undo-reason").textContent,
    "Undo is not available from this service yet."
  );
  keydown(noHistory.doc, noHistory.doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  assert.match(noHistory.doc.getElementById("announcer").textContent, /not available from this service/);
  assert.equal(countSent(noHistoryServer, "history.undo"), 0);
});

test("Windows/Linux uses Ctrl+Y for redo, never intercepts Ctrl+R, and editable or IME keys stay native", async () => {
  const server = createServer();
  const harness = setup(server, { platform: "Linux x86_64" });
  const { doc, app } = harness;
  await connect(harness);
  await selectOutlineTask(harness);
  await editFallbackTitle(harness, "Beta");

  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", ctrlKey: true });
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Alpha");
  assert.equal(countSent(server, "history.undo"), 1);

  const redo = keydown(doc, doc.getElementById("view"), "KeyY", { key: "y", ctrlKey: true });
  assert.equal(redo.defaultPrevented, true);
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Beta");
  assert.equal(countSent(server, "history.redo"), 1);

  const callsBefore = server.state.calls.length;
  const logBefore = app.state.commandLog.length;
  const reloadKey = keydown(doc, doc.getElementById("view"), "KeyR", { key: "r", ctrlKey: true });
  assert.equal(reloadKey.defaultPrevented, false);
  assert.equal(server.state.calls.length, callsBefore);
  assert.equal(app.state.commandLog.length, logBefore);

  const composing = keydown(doc, doc.getElementById("view"), "KeyZ", {
    key: "z",
    metaKey: true,
    isComposing: true,
  });
  assert.equal(composing.defaultPrevented, false);
  assert.equal(countSent(server, "history.undo"), 1);

  keydown(doc, doc.getElementById("view"), "KeyE", { key: "e" });
  await settle(24);
  assert.equal(app.engine.topLayer().kind, "editor");
  const editableUndo = keydown(doc, doc.getElementById("edit-title"), "KeyZ", { key: "z", metaKey: true });
  assert.equal(editableUndo.defaultPrevented, false);
  assert.equal(countSent(server, "history.undo"), 1);
  keydown(doc, doc.getElementById("edit-title"), "Escape", { key: "Escape" });
  await settle(24);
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
  assert.equal(doc.getElementById("history-feedback").hidden, false);
  assert.equal(doc.getElementById("history-feedback").textContent, "A deleted item can no longer be undone because history was evicted.");
  assert.equal(doc.getElementById("history-feedback").getAttribute("data-kind"), "warning");
  assert.match(doc.getElementById("live-assertive").textContent, /deleted item can no longer be undone/);

  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Alpha");
  assert.equal(app.state.history.undoCount(), 0);
  assert.equal(
    doc.getElementById("history-feedback").textContent,
    "Undid Edit title. A deleted item can no longer be undone because history was evicted."
  );
  assert.equal(doc.getElementById("history-feedback").getAttribute("data-kind"), "warning");
  assert.equal(doc.getElementById("history-undo").getAttribute("aria-disabled"), "true");
  assert.match(doc.getElementById("history-undo").getAttribute("title"), /deleted item can no longer be undone/);
  assert.match(doc.getElementById("history-undo-reason").textContent, /deleted item can no longer be undone/);
  const callsBefore = server.state.calls.length;
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  assert.equal(server.state.calls.length, callsBefore);
  assert.match(doc.getElementById("announcer").textContent, /deleted item can no longer be undone/);
});

test("oversized delete warning is accessible and included in disabled undo reasons", async () => {
  const server = createServer({ limits: { history_bytes: 50 } });
  const harness = setup(server);
  const { doc, app } = harness;
  await connect(harness);
  assert.equal(app.state.history.limits().maxBytes, 50);
  app.recordAppliedMutation(
    "node.delete",
    {
      changed: true,
      files: [
        {
          path: "TODO.org",
          before_revision: revision(1, 80),
          after_revision: revision(2, 40),
        },
      ],
    },
    { label: "Delete large task", delete: true }
  );
  assert.equal(doc.getElementById("history-feedback").hidden, false);
  assert.equal(
    doc.getElementById("history-feedback").textContent,
    "A deleted item can no longer be undone because it exceeds the history limit."
  );
  assert.equal(doc.getElementById("history-feedback").getAttribute("data-kind"), "warning");
  assert.equal(doc.getElementById("history-undo").disabled, false);
  assert.equal(doc.getElementById("history-undo").getAttribute("aria-disabled"), "true");
  assert.equal(
    doc.getElementById("history-undo").getAttribute("title"),
    "Nothing to undo; a deleted item can no longer be undone because it exceeds the history limit."
  );
  assert.equal(
    doc.getElementById("history-undo-reason").textContent,
    "Nothing to undo; a deleted item can no longer be undone because it exceeds the history limit."
  );
  const callsBefore = server.state.calls.length;
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  assert.equal(server.state.calls.length, callsBefore);
  assert.match(doc.getElementById("announcer").textContent, /exceeds the history limit/);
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
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await gate.entered;
  assert.equal(harness.sent.filter((call) => call.method === "history.undo").length, 1);
  assert.equal(server.state.title, "Beta");
  assert.equal(doc.getElementById("history-undo").disabled, false);
  assert.equal(doc.getElementById("history-undo").getAttribute("aria-disabled"), "true");
  assert.equal(doc.getElementById("history-undo").getAttribute("title"), "Undo is already in progress.");
  assert.equal(doc.getElementById("history-undo-reason").textContent, "Undo is already in progress.");
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  assert.equal(harness.sent.filter((call) => call.method === "history.undo").length, 1);
  gate.release();
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Alpha");
  assert.equal(app.state.history.undoCount(), 0);
  assert.equal(app.state.history.redoCount(), 1);

  await editFallbackTitle(harness, "Gamma");
  assert.equal(app.state.history.undoCount(), 1);
  const failure = createGate("history.undo", "fail-before");
  gates.push(failure);
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await failure.entered;
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Gamma");
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(app.state.stale, true);
  assert.equal(doc.getElementById("history-feedback").textContent, "We couldn’t confirm the undo. Check the file before trying again.");
  assert.equal(doc.getElementById("history-feedback").getAttribute("data-kind"), "danger");
  assert.match(doc.getElementById("live-assertive").textContent, /We couldn’t confirm the undo/);
  const callsBefore = server.state.calls.length;
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  assert.equal(server.state.calls.length, callsBefore);
  assert.match(doc.getElementById("announcer").textContent, /Not connected|Reload|stale/);

  await click(doc.getElementById("reload"));
  await settle(24);
  await settle(24);
  assert.equal(app.state.stale, false);
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(doc.getElementById("history-undo").getAttribute("aria-disabled"), "false");
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Alpha");
  assert.equal(harness.sent.filter((call) => call.method === "history.undo").length, 3);
  assert.equal(app.state.history.redoCount(), 1);
  assert.equal(doc.getElementById("history-feedback").textContent, "Undid Edit title.");
});

test("global undo and redo shortcuts resolve from focused board cards and topbar controls on mac and Windows/Linux", async () => {
  const macServer = createServer();
  const mac = setup(macServer);
  await connect(mac);
  await selectOutlineTask(mac);
  await editFallbackTitle(mac, "Beta");
  const boardTab = Array.from(mac.doc
    .getElementById("tabs")
    .children).find((button) => button.textContent === "Board");
  assert.ok(boardTab);
  await click(boardTab);
  await settle(24);
  const card = byClass(mac.doc.getElementById("view"), "exp-board-card")[0];
  assert.ok(card && card.tagName === "BUTTON");
  card.focus();
  assert.equal(mac.doc.activeElement, card);
  const undoFromCard = keydown(mac.doc, card, "KeyZ", { key: "z", metaKey: true });
  assert.equal(undoFromCard.defaultPrevented, true);
  await settle(24);
  await settle(24);
  assert.equal(macServer.state.title, "Alpha");
  assert.equal(countSent(macServer, "history.undo"), 1);

  const redoButton = mac.doc.getElementById("history-redo");
  assert.equal(redoButton.disabled, false);
  assert.equal(redoButton.getAttribute("aria-disabled"), "false");
  redoButton.focus();
  assert.equal(mac.doc.activeElement, redoButton);
  const redoFromButton = keydown(mac.doc, redoButton, "KeyZ", {
    key: "z",
    metaKey: true,
    shiftKey: true,
  });
  assert.equal(redoFromButton.defaultPrevented, true);
  await settle(24);
  await settle(24);
  assert.equal(macServer.state.title, "Beta");
  assert.equal(countSent(macServer, "history.redo"), 1);

  const linuxServer = createServer();
  const linux = setup(linuxServer, { platform: "Linux x86_64" });
  await connect(linux);
  await selectOutlineTask(linux);
  await editFallbackTitle(linux, "Beta");
  const linuxBoardTab = Array.from(linux.doc
    .getElementById("tabs")
    .children).find((button) => button.textContent === "Board");
  await click(linuxBoardTab);
  await settle(24);
  const linuxCard = byClass(linux.doc.getElementById("view"), "exp-board-card")[0];
  assert.ok(linuxCard && linuxCard.tagName === "BUTTON");
  linuxCard.focus();
  const linuxUndo = keydown(linux.doc, linuxCard, "KeyZ", { key: "z", ctrlKey: true });
  assert.equal(linuxUndo.defaultPrevented, true);
  await settle(24);
  await settle(24);
  assert.equal(linuxServer.state.title, "Alpha");
  const restoredCard = byClass(linux.doc.getElementById("view"), "exp-board-card")[0];
  restoredCard.focus();
  const linuxRedoFromCard = keydown(linux.doc, restoredCard, "KeyY", { key: "y", ctrlKey: true });
  assert.equal(linuxRedoFromCard.defaultPrevented, true);
  await settle(24);
  await settle(24);
  assert.equal(linuxServer.state.title, "Beta");
  const linuxUndoButton = linux.doc.getElementById("history-undo");
  linuxUndoButton.focus();
  assert.equal(linux.doc.activeElement, linuxUndoButton);
  const linuxUndoFromButton = keydown(linux.doc, linuxUndoButton, "KeyZ", {
    key: "z",
    ctrlKey: true,
  });
  assert.equal(linuxUndoFromButton.defaultPrevented, true);
  await settle(24);
  await settle(24);
  assert.equal(linuxServer.state.title, "Alpha");
  const linuxRedoButton = linux.doc.getElementById("history-redo");
  linuxRedoButton.focus();
  const linuxRedoFromButton = keydown(linux.doc, linuxRedoButton, "KeyY", {
    key: "y",
    ctrlKey: true,
  });
  assert.equal(linuxRedoFromButton.defaultPrevented, true);
  await settle(24);
  await settle(24);
  assert.equal(linuxServer.state.title, "Beta");
  assert.equal(countSent(linuxServer, "history.redo"), 2);
});

test("disabled history controls stay focusable, expose reasons through aria-describedby and guard activation", async () => {
  const server = createServer();
  const harness = setup(server);
  const { doc, app } = harness;
  const undoButton = doc.getElementById("history-undo");
  assert.equal(undoButton.disabled, false);
  assert.equal(undoButton.getAttribute("aria-disabled"), "true");
  assert.equal(undoButton.getAttribute("aria-describedby"), "history-undo-reason");
  assert.equal(doc.getElementById("history-undo-reason").textContent, "Not connected to the local service.");
  assert.equal(undoButton.getAttribute("title"), "Not connected to the local service.");
  undoButton.focus();
  assert.equal(doc.activeElement, undoButton);
  await click(undoButton);
  assert.equal(doc.getElementById("announcer").textContent, "Not connected to the local service.");
  assert.equal(countSent(server, "history.undo"), 0);

  await connect(harness);
  assert.equal(undoButton.getAttribute("aria-disabled"), "true");
  assert.equal(doc.getElementById("history-undo-reason").textContent, "Nothing to undo.");
  await click(undoButton);
  assert.equal(doc.getElementById("announcer").textContent, "Nothing to undo.");
  assert.equal(countSent(server, "history.undo"), 0);

  await selectOutlineTask(harness);
  await editFallbackTitle(harness, "Beta");
  assert.equal(undoButton.getAttribute("aria-disabled"), "false");
  assert.match(doc.getElementById("history-undo-reason").textContent, /Undo \(⌘Z\)/);
  undoButton.focus();
  await click(undoButton);
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Alpha");
  assert.equal(countSent(server, "history.undo"), 1);
});

test("missing-file and comma-path refusals name only the changed or unavailable path", async () => {
  const missingServer = createServer();
  const missing = setup(missingServer);
  await connect(missing);
  missing.app.state.history.record({
    command: "batch.apply",
    label: "Edit two files",
    files: [
      { path: "present.org", before_revision: revision(11, 10), after_revision: revision(12, 10) },
      { path: "missing.org", before_revision: revision(13, 10), after_revision: revision(14, 10) },
    ],
  });
  missingServer.state.historyErrors.push({
    code: -32003,
    message: "missing.org changed or unavailable: No such file or directory (os error 2)",
  });
  const missingOutcome = await missing.app.executeCommand(
    "edit.undo",
    { kind: "app", ids: [], count: 1 },
    { source: "pointer" }
  );
  await settle(24);
  assert.equal(missingOutcome.kind, "stale");
  assert.match(missing.doc.getElementById("stale").textContent, /files changed externally: missing\.org\./);
  assert.equal(missing.doc.getElementById("stale").textContent.includes("present.org"), false);
  assert.match(missing.doc.getElementById("history-feedback").textContent, /missing\.org/);
  assert.equal(missing.doc.getElementById("history-feedback").textContent.includes("present.org"), false);

  const commaServer = createServer();
  const comma = setup(commaServer);
  await connect(comma);
  comma.app.state.history.record({
    command: "batch.apply",
    label: "Edit comma paths",
    files: [
      { path: "dir/a,b.org", before_revision: revision(21, 10), after_revision: revision(22, 10) },
      { path: "other.org", before_revision: revision(23, 10), after_revision: revision(24, 10) },
    ],
  });
  commaServer.state.historyErrors.push({
    code: -32003,
    message: "cannot undo; files changed externally: dir/a,b.org",
  });
  const commaOutcome = await comma.app.executeCommand(
    "edit.undo",
    { kind: "app", ids: [], count: 1 },
    { source: "pointer" }
  );
  await settle(24);
  assert.equal(commaOutcome.kind, "stale");
  assert.match(
    comma.doc.getElementById("history-feedback").textContent,
    /files changed externally: dir\/a,b\.org\. Nothing was changed\./
  );
  assert.equal(comma.doc.getElementById("history-feedback").textContent.includes("other.org"), false);
});

test("held history step blocks title edits and saving until the step finishes", async () => {
  const gates = [];
  const server = createServer();
  const harness = setup(server, { gates });
  const { doc, app } = harness;
  await connect(harness);
  await selectOutlineTask(harness);
  await editFallbackTitle(harness, "Beta");
  const gate = createGate("history.undo", "before");
  gates.push(gate);
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await gate.entered;
  assert.equal(app.state.historyPending, true);
  assert.equal(doc.getElementById("history-undo").getAttribute("aria-disabled"), "true");
  assert.equal(doc.getElementById("history-undo-reason").textContent, "Undo is already in progress.");
  const callsBefore = server.state.calls.length;
  const sentBefore = harness.sent.length;
  doc.getElementById("edit-title").value = "Concurrent";
  await app.saveTitle();
  await settle(24);
  assert.equal(server.state.calls.length, callsBefore);
  assert.equal(harness.sent.length, sentBefore);
  assert.match(doc.getElementById("edit-status").textContent, /active undo\/redo step/);
  assert.match(doc.getElementById("announcer").textContent, /active undo\/redo step/);
  const editKey = keydown(doc, doc.getElementById("view"), "KeyE", { key: "e" });
  assert.equal(editKey.defaultPrevented, true);
  assert.equal(app.engine.topLayer(), null);
  assert.match(doc.getElementById("announcer").textContent, /active undo\/redo step/);
  assert.equal(server.state.title, "Beta");
  gate.release();
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Alpha");
  assert.equal(app.state.historyPending, false);
  assert.equal(app.state.history.redoCount(), 1);
});

test("minimal node.edit_title response shape still records history from captured and returned revisions", async () => {
  const server = createServer({ minimalTitleResponse: true });
  const harness = setup(server);
  const { doc, app } = harness;
  await connect(harness);
  await selectOutlineTask(harness);
  await editFallbackTitle(harness, "Beta");
  assert.equal(server.state.title, "Beta");
  assert.equal(app.state.history.undoCount(), 1);
  const entry = app.state.history.peekUndo();
  assert.equal(entry.files.length, 1);
  assert.equal(entry.files[0].path, "TODO.org");
  assert.equal(entry.files[0].before_revision, revision(1));
  assert.equal(entry.files[0].after_revision, server.state.revision);
  assert.equal(entry.undo_token, null);
  assert.equal(doc.getElementById("history-undo").getAttribute("aria-disabled"), "false");
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Alpha");
  assert.equal(countSent(server, "history.undo"), 1);
  assert.equal(doc.getElementById("history-feedback").textContent, "Undid Edit title.");
});

test("uncertain history retry keys are scoped per entry and new mutations clear history retry state", async () => {
  const gates = [];
  const server = createServer();
  const harness = setup(server, { gates });
  const { doc, app } = harness;
  await connect(harness);
  await selectOutlineTask(harness);
  await editFallbackTitle(harness, "Beta");
  const lost = createGate("history.undo", "lose-after");
  gates.push(lost);
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await lost.entered;
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Alpha");
  assert.equal(app.state.stale, true);
  const firstKey = server.state.calls
    .filter((call) => call.method === "history.undo")
    .at(-1).params.retry_key;
  assert.equal(server.state.ledger.has(firstKey), true);

  await click(doc.getElementById("reload"));
  await settle(24);
  await settle(24);
  assert.equal(app.state.stale, false);
  await editFallbackTitle(harness, "Gamma");
  assert.equal(server.state.title, "Gamma");
  assert.equal(app.state.history.undoCount(), 2);
  assert.equal(app.state.history.redoCount(), 0);

  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  await settle(24);
  const undoParams = server.state.calls
    .filter((call) => call.method === "history.undo")
    .map((call) => call.params.retry_key);
  assert.equal(undoParams.length, 2);
  assert.notEqual(undoParams[1], firstKey);
  assert.equal(server.state.title, "Alpha");
  assert.equal(doc.getElementById("history-feedback").textContent, "Undid Edit title.");
  assert.equal(app.state.history.undoCount(), 1);
});

test("active inline editor blocks history commands and keeps native text undo", async () => {
  const server = createServer();
  const harness = setup(server);
  const { doc, app } = harness;
  await connect(harness);
  await selectOutlineTask(harness);
  await editFallbackTitle(harness, "Beta");
  keydown(doc, doc.getElementById("view"), "KeyE", { key: "e" });
  await settle(24);
  assert.equal(app.engine.topLayer().kind, "editor");
  const undoButton = doc.getElementById("history-undo");
  assert.equal(undoButton.disabled, false);
  assert.equal(undoButton.getAttribute("aria-disabled"), "true");
  assert.equal(undoButton.getAttribute("title"), "Finish or cancel the active edit before changing history.");
  assert.equal(
    doc.getElementById("history-undo-reason").textContent,
    "Finish or cancel the active edit before changing history."
  );
  await click(undoButton);
  await settle(24);
  assert.equal(countSent(server, "history.undo"), 0);
  assert.match(doc.getElementById("announcer").textContent, /active edit/);
  const nativeUndo = keydown(doc, doc.getElementById("edit-title"), "KeyZ", { key: "z", metaKey: true });
  assert.equal(nativeUndo.defaultPrevented, false);
  assert.equal(app.engine.getContext().editorActive, true);
  assert.equal(
    Commands.commandStatus(harness.app.registry.get("edit.undo"), {
      connected: true,
      stale: false,
      readOnly: false,
      conflict: false,
      capabilities: { undo: true, redo: true },
      undoAvailable: true,
      redoAvailable: true,
      editorActive: true,
    }).reason,
    "Finish or cancel the active edit before changing history."
  );
  keydown(doc, doc.getElementById("edit-title"), "Escape", { key: "Escape" });
  await settle(24);
  assert.equal(app.engine.topLayer(), null);
  assert.equal(undoButton.getAttribute("aria-disabled"), "false");
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Alpha");
  assert.equal(countSent(server, "history.undo"), 1);
});

test("native-control undo shortcuts stay suppressed inside palette, help and modal overlays", async () => {
  const server = createServer();
  const harness = setup(server);
  const { doc } = harness;
  await connect(harness);
  await selectOutlineTask(harness);
  await editFallbackTitle(harness, "Beta");
  keydown(doc, doc.getElementById("view"), "KeyK", { key: "k", metaKey: true });
  await settle(24);
  assert.equal(doc.getElementById("palette-layer").hidden, false);
  const paletteClose = doc.getElementById("palette-close");
  paletteClose.focus();
  const paletteUndo = keydown(doc, paletteClose, "KeyZ", { key: "z", metaKey: true });
  assert.equal(paletteUndo.defaultPrevented, false);
  assert.equal(countSent(server, "history.undo"), 0);
  keydown(doc, doc.getElementById("palette-input"), "Escape", { key: "Escape" });
  await settle(24);
  assert.equal(doc.getElementById("palette-layer").hidden, true);

  keydown(doc, doc.getElementById("view"), "Slash", { key: "?", shiftKey: true });
  await settle(24);
  assert.equal(doc.getElementById("help-layer").hidden, false);
  const helpClose = doc.getElementById("help-close");
  helpClose.focus();
  const helpUndo = keydown(doc, helpClose, "KeyZ", { key: "z", metaKey: true });
  assert.equal(helpUndo.defaultPrevented, false);
  assert.equal(countSent(server, "history.undo"), 0);
  keydown(doc, doc.getElementById("help-search"), "Escape", { key: "Escape" });
  await settle(24);

  harness.app.engine.openLayer({
    kind: "modal",
    scope: "modal",
    returnTarget: null,
    data: {},
  });
  const modalTarget = doc.getElementById("reload");
  modalTarget.focus();
  const modalUndo = keydown(doc, modalTarget, "KeyZ", { key: "z", metaKey: true });
  assert.equal(modalUndo.defaultPrevented, false);
  assert.equal(countSent(server, "history.undo"), 0);
  harness.app.engine.closeLayer({ restoreFocus: false });

  doc.getElementById("view").focus();
  const normalUndo = keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  assert.equal(normalUndo.defaultPrevented, true);
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Alpha");
  assert.equal(countSent(server, "history.undo"), 1);
});

test("new mutations clear transient history feedback while keeping eviction warnings", async () => {
  const server = createServer();
  const harness = setup(server);
  const { doc } = harness;
  await connect(harness);
  await selectOutlineTask(harness);
  await editFallbackTitle(harness, "Beta");
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  await settle(24);
  assert.equal(doc.getElementById("history-feedback").hidden, false);
  assert.equal(doc.getElementById("history-feedback").textContent, "Undid Edit title.");
  await editFallbackTitle(harness, "Gamma");
  assert.equal(doc.getElementById("history-feedback").hidden, true);
});

test("uncertain history retry keys are verified against refreshed revisions before reuse across tabs", async () => {
  const server = createServer();
  const gates = [];
  const tabA = setup(server, { gates });
  await connect(tabA);
  await selectOutlineTask(tabA);
  await editFallbackTitle(tabA, "Beta");
  const lost = createGate("history.undo", "lose-after");
  gates.push(lost);
  keydown(tabA.doc, tabA.doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await lost.entered;
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Alpha");
  const firstKey = server.state.calls
    .filter((call) => call.method === "history.undo")
    .at(-1).params.retry_key;
  assert.equal(server.state.ledger.has(firstKey), true);

  const tabB = setup(server, { retryPrefix: "tab-b-retry" });
  await connect(tabB);
  await selectOutlineTask(tabB);
  await editFallbackTitle(tabB, "Gamma");
  assert.equal(server.state.title, "Gamma");

  await click(tabA.doc.getElementById("reload"));
  await settle(24);
  await settle(24);
  assert.equal(tabA.app.state.stale, false);
  keydown(tabA.doc, tabA.doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  await settle(24);
  const undoKeys = server.state.calls
    .filter((call) => call.method === "history.undo")
    .map((call) => call.params.retry_key);
  assert.equal(undoKeys.length, 2);
  assert.notEqual(undoKeys[1], firstKey);
  assert.equal(server.state.title, "Alpha");
  assert.equal(tabA.doc.getElementById("history-feedback").textContent, "Undid a change made in another tab.");
  assert.equal(tabA.app.state.history.undoCount(), 1);
});

test("oversized unrecorded changed mutations still forget the history retry key", async () => {
  const gates = [];
  const server = createServer();
  const harness = setup(server, { gates });
  const { doc, app } = harness;
  await connect(harness);
  await selectOutlineTask(harness);
  await editFallbackTitle(harness, "Beta");
  const lost = createGate("history.undo", "lose-after");
  gates.push(lost);
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await lost.entered;
  await settle(24);
  await settle(24);
  const firstKey = server.state.calls
    .filter((call) => call.method === "history.undo")
    .at(-1).params.retry_key;
  await click(doc.getElementById("reload"));
  await settle(24);
  await settle(24);
  const oversized = app.recordAppliedMutation(
    "node.edit_title",
    {
      changed: true,
      files: [
        {
          path: "TODO.org",
          before_revision: revision(1, 11 * 1024 * 1024),
          after_revision: revision(2, 11 * 1024 * 1024),
        },
      ],
    },
    { targetId: "task-1", label: "Edit title" }
  );
  assert.equal(oversized.recorded, false);
  assert.equal(app.state.history.undoCount(), 1);
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  await settle(24);
  const undoKeys = server.state.calls
    .filter((call) => call.method === "history.undo")
    .map((call) => call.params.retry_key);
  assert.equal(undoKeys.length, 2);
  assert.notEqual(undoKeys[1], firstKey);
  assert.equal(
    doc.getElementById("history-feedback").textContent,
    "Nothing to undo; the service history has no matching entry."
  );
  assert.equal(app.state.history.undoCount(), 0);
});

test("remapping Mod+Z away from edit.undo stays off native controls and dispatches from board cards", async () => {
  const server = createServer();
  const harness = setup(server);
  const { doc, app } = harness;
  await connect(harness);
  await selectOutlineTask(harness);
  await editFallbackTitle(harness, "Beta");
  assert.equal(app.keymap.unmapChord("Mod+Z", { scope: "global" }).ok, true);
  const added = app.keymap.addBinding("help.open", "Mod+Z", { scope: "global" });
  assert.equal(added.ok, true);
  assert.equal(added.functional, true);

  const undoButton = doc.getElementById("history-undo");
  undoButton.focus();
  const logBefore = app.state.commandLog.length;
  const fromButton = keydown(doc, undoButton, "KeyZ", { key: "z", metaKey: true });
  assert.equal(fromButton.defaultPrevented, false);
  assert.equal(app.state.commandLog.length, logBefore);
  assert.equal(server.state.title, "Beta");
  assert.equal(countSent(server, "history.undo"), 0);

  const boardTab = Array.from(doc
    .getElementById("tabs")
    .children).find((button) => button.textContent === "Board");
  await click(boardTab);
  await settle(24);
  const card = byClass(doc.getElementById("view"), "exp-board-card")[0];
  assert.ok(card);
  card.focus();
  const cardLogBefore = app.state.commandLog.length;
  const fromCard = keydown(doc, card, "KeyZ", { key: "z", metaKey: true });
  assert.equal(fromCard.defaultPrevented, true);
  assert.equal(app.state.commandLog.length, cardLogBefore + 1);
  assert.equal(
    app.state.commandLog[app.state.commandLog.length - 1].commandId,
    "help.open"
  );
  assert.equal(doc.getElementById("help-layer").hidden, false);
  assert.equal(server.state.title, "Beta");
  assert.equal(countSent(server, "history.undo"), 0);
  keydown(doc, doc.getElementById("help-search"), "Escape", { key: "Escape" });
  await settle(24);
  assert.equal(doc.getElementById("help-layer").hidden, true);

  const viewLogBefore = app.state.commandLog.length;
  const fromView = keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  assert.equal(fromView.defaultPrevented, true);
  assert.equal(app.state.commandLog.length, viewLogBefore + 1);
  assert.equal(
    app.state.commandLog[app.state.commandLog.length - 1].commandId,
    "help.open"
  );
  assert.equal(doc.getElementById("help-layer").hidden, false);
  assert.equal(countSent(server, "history.undo"), 0);
});

test("paged reload refreshes a replaced retry scope before history and editing requests", async () => {
  const server = createServer({ paged: true });
  const harness = setup(server, { pathname: "/tasks" });
  const { doc, app } = harness;
  await connect(harness);
  assert.equal(app.state.retryScope, "scope-1");
  await editPagedTitle(harness, "Paged renamed");
  assert.equal(app.state.history.undoCount(), 1);
  server.state.retryScope = "scope-2";
  await click(doc.getElementById("reload"));
  await settle(24);
  await settle(24);
  await settle(24);
  assert.equal(app.state.retryScope, "scope-2");
  assert.equal(
    harness.sent.filter((call) => call.method === "mutations.retry_scope").length >= 2,
    true
  );
  keydown(doc, doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await settle(24);
  await settle(24);
  await settle(24);
  assert.equal(server.state.title, "Paged task");
  const undoCall = server.state.calls.filter((call) => call.method === "history.undo").at(-1);
  assert.equal(undoCall.params.retry_scope, "scope-2");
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
    Commands.commandStatus(undo, {
      ...context,
      undoAvailable: false,
      undoDeleteWarning: "A deleted item can no longer be undone because history was evicted.",
    }).reason,
    "Nothing to undo; a deleted item can no longer be undone because history was evicted."
  );
  assert.equal(
    Commands.commandStatus(undo, {
      ...context,
      undoAvailable: false,
      undoDeleteWarning: "A deleted item can no longer be undone because it exceeds the history limit.",
    }).reason,
    "Nothing to undo; a deleted item can no longer be undone because it exceeds the history limit."
  );
  assert.equal(
    Commands.commandStatus(undo, { ...context, readOnly: true }).reason,
    "Vault is read-only."
  );
});
