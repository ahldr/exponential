"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("./test-helpers/test.js");
const {
  allElements,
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

const {
  clone,
  createGate,
  createGatedClient,
  createMockServer,
  makeCommandPreview,
  makeFileRecord,
  makeNode,
  makeNodeDetail,
  makeSnapshot,
  rpcError,
  rpcResponse,
} = require("./test-helpers/rpc.js");

function boardNode(overrides) {
  return makeNode({
    path: "a.org",
    line: 1,
    byte_start: 0,
    byte_end: 10,
    level: 1,
    id: null,
    parent_id: null,
    parent_is_external: false,
    title: "Untitled",
    kind: "task",
    keyword: "OPEN",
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
    epic: "",
    ...overrides,
  });
}

function makeBoardNodes(options = {}) {
  const ranks = options.ranks || {};
  const tags = options.tags || {};
  return [
    boardNode({ id: "w1", path: "a.org", title: "Alpha", keyword: "OPEN", rank: ranks.w1 === undefined ? "A" : ranks.w1, exp_key: "W-1", line: 2, byte_start: 0, tags: tags.w1 || [] }),
    boardNode({ id: "w2", path: "a.org", title: "Hidden", keyword: "OPEN", rank: ranks.w2 === undefined ? "C" : ranks.w2, exp_key: "W-2", line: 6, byte_start: 100, tags: tags.w2 || [] }),
    boardNode({ id: "w3", path: "a.org", title: "Gamma", keyword: "OPEN", rank: ranks.w3 === undefined ? "E" : ranks.w3, exp_key: "W-3", line: 10, byte_start: 200, tags: tags.w3 || [] }),
    boardNode({ id: "w4", path: "a.org", title: "Beta", keyword: "WORK", rank: ranks.w4 === undefined ? "M" : ranks.w4, exp_key: "W-4", line: 14, byte_start: 300, tags: tags.w4 || [] }),
    boardNode({ id: "w5", path: "a.org", title: "Delta", keyword: "WORK", rank: ranks.w5 === undefined ? "N" : ranks.w5, exp_key: "W-5", line: 18, byte_start: 400, tags: tags.w5 || [] }),
    boardNode({ id: "o1", path: "b.org", title: "Other", keyword: "OPEN", rank: ranks.o1 === undefined ? "Z" : ranks.o1, exp_key: "O-1", line: 2, byte_start: 0, tags: tags.o1 || [] }),
  ];
}

function createBoardServer(options = {}) {
  let state = {
    nodes: makeBoardNodes(options),
    files: [
      {
        path: "a.org",
        rev: 1,
        bytes: 520,
        capture_state: null,
        active_states: ["OPEN", "WORK"],
        terminal_states: ["SHIPPED"],
        workflow_supported: true,
      },
      {
        path: "b.org",
        rev: 1,
        bytes: 80,
        capture_state: null,
        active_states: ["OPEN"],
        terminal_states: ["SHIPPED"],
        workflow_supported: true,
      },
    ],
    snapshotRev: 1,
    editing: options.editing !== false,
    undo: [],
    redo: [],
  };
  function revisionOf(filePath) {
    const file = state.files.find((entry) => entry.path === filePath);
    return `file-rev-${filePath}-${file ? file.rev : 0} (${file ? file.bytes : 0} bytes)`;
  }
  function bumpRevision(filePath) {
    const file = state.files.find((entry) => entry.path === filePath);
    if (file) {
      file.rev += 1;
      file.bytes += 7;
    }
    state.snapshotRev += 1;
    return revisionOf(filePath);
  }
  function nodeById(id) {
    return state.nodes.find((item) => item.id === id) || null;
  }
  function fileForPath(filePath) {
    return state.files.find((item) => item.path === filePath) || null;
  }
  function fileRecordFor(filePath) {
    const file = fileForPath(filePath);
    return makeFileRecord(filePath, revisionOf(filePath), {
      capture_state: file ? file.capture_state : null,
      active_states: file ? file.active_states : [],
      terminal_states: file ? file.terminal_states : [],
      workflow_supported: file ? file.workflow_supported : false,
    });
  }
  function declaredStates(filePath) {
    const file = fileForPath(filePath);
    if (!file || !file.workflow_supported) return null;
    return [...file.active_states, ...file.terminal_states];
  }
  function isTerminalState(filePath, keyword) {
    const file = fileForPath(filePath);
    return Boolean(file && file.terminal_states.includes(keyword));
  }
  function captures() {
    return {
      nodes: clone(state.nodes),
      files: clone(state.files),
      snapshotRev: state.snapshotRev,
    };
  }
  function restore(snapshot) {
    state.nodes = clone(snapshot.nodes);
    state.files = clone(snapshot.files);
    state.snapshotRev = snapshot.snapshotRev;
  }
  function validateState(item, keyword) {
    const declared = declaredStates(item.path);
    if (declared === null) return "file has an unsupported workflow declaration";
    if (!declared.includes(keyword)) {
      return `unknown workflow state "${keyword}"; declared workflow states: ${declared.join(", ")}`;
    }
    if (item.is_terminal && isTerminalState(item.path, keyword) && keyword !== item.keyword) {
      return "invalid workflow transition";
    }
    return null;
  }
  function mutate(method, params, baseRevisions) {
    const item = nodeById(params.id);
    if (!item) return { error: { code: -32602, message: `unknown node id ${params.id}` } };
    const expected = params.expected_revisions || {};
    const checkRev = baseRevisions ? baseRevisions[item.path] : revisionOf(item.path);
    if (expected[item.path] !== checkRev) {
      return {
        error: {
          code: -32003,
          message: `files changed externally: ${item.path}`,
          data: { paths: [item.path] },
        },
      };
    }
    if (method === "node.set_parent") {
      const parent = nodeById(params.parent);
      if (!parent) return { error: { code: -32602, message: `unknown parent id ${params.parent}` } };
      if (parent.id === item.id) {
        return { error: { code: -32602, message: "node cannot be its own parent" } };
      }
      if (parent.path !== item.path) {
        return { error: { code: -32602, message: "parent must be in the same file" } };
      }
      const changed = item.parent_id !== parent.id;
      const beforeRevision = revisionOf(item.path);
      if (changed) item.parent_id = parent.id;
      const afterRevision = changed ? bumpRevision(item.path) : beforeRevision;
      return {
        changed,
        result: {
          changed,
          id: item.id,
          path: item.path,
          parent: parent.id,
          revision: afterRevision,
          files: [{ path: item.path, before_revision: beforeRevision, after_revision: afterRevision, changed }],
          actor: "shared-rpc-credential",
          actor_label: params.actor_label || null,
        },
      };
    }
    if (method === "node.set_workflow_state") {
      const invalid = validateState(item, params.state);
      if (invalid) return { error: { code: -32602, message: invalid } };
      const changed = item.keyword !== params.state;
      const beforeRevision = revisionOf(item.path);
      const previous = item.keyword;
      if (changed) {
        item.keyword = params.state;
        item.is_terminal = isTerminalState(item.path, params.state);
      }
      const afterRevision = changed ? bumpRevision(item.path) : beforeRevision;
      return {
        changed,
        result: {
          changed,
          id: item.id,
          path: item.path,
          previous_state: previous,
          state: params.state,
          revision: afterRevision,
          files: [{ path: item.path, before_revision: beforeRevision, after_revision: afterRevision, changed }],
          actor: "shared-rpc-credential",
          actor_label: params.actor_label || null,
        },
      };
    }
    if (method === "node.set_rank") {
      if (typeof params.rank !== "string" || !/^[0-9A-Za-z]{1,64}$/.test(params.rank)) {
        return { error: { code: -32602, message: "rank must be 1-64 ASCII alphanumeric bytes" } };
      }
      const changed = item.rank !== params.rank;
      const beforeRevision = revisionOf(item.path);
      if (changed) item.rank = params.rank;
      const afterRevision = changed ? bumpRevision(item.path) : beforeRevision;
      return {
        changed,
        result: {
          changed,
          id: item.id,
          path: item.path,
          rank: params.rank,
          revision: afterRevision,
          files: [{ path: item.path, before_revision: beforeRevision, after_revision: afterRevision, changed }],
          actor: "shared-rpc-credential",
          actor_label: params.actor_label || null,
        },
      };
    }
    return { error: { code: -32602, message: `unregistered command method ${method}` } };
  }
  function validateEnvelope(params) {
    if (params.retry_scope !== "scope-board") return { code: -32004, message: "retry scope does not match" };
    if (typeof params.retry_key !== "string" || !params.retry_key) {
      return { code: -32602, message: "retry_key is required" };
    }
    return null;
  }
  function recordUndo(before) {
    const entry = { before, after: captures() };
    state.undo.push(entry);
    state.redo = [];
    return `undo-${state.undo.length}`;
  }
  function applyBoardMutation(request, sharedState) {
    if (!sharedState.editing) return rpcError(-32011, "read-only vault");
    const params = request.params || {};
    const invalidEnvelope = validateEnvelope(params);
    if (invalidEnvelope) return rpcError(invalidEnvelope.code, invalidEnvelope.message);
    const fingerprint = JSON.stringify({ method: request.method, params });
    const prior = sharedState.ledger.get(params.retry_key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) return rpcError(-32004, "retry key already used for a different request");
      return rpcResponse(prior.result);
    }
    const before = captures();
    const outcome = mutate(request.method, params, null);
    if (outcome.error) return rpcError(outcome.error.code, outcome.error.message, outcome.error.data);
    let result = outcome.result;
    if (outcome.changed) result = { ...result, undo_token: recordUndo(before) };
    else result = { ...result, undo_token: null };
    sharedState.ledger.set(params.retry_key, { fingerprint, result });
    return rpcResponse(result);
  }
  function applyBatch(request, sharedState) {
    if (!sharedState.editing) return rpcError(-32011, "read-only vault");
    const params = request.params || {};
    const invalidEnvelope = validateEnvelope(params);
    if (invalidEnvelope) return rpcError(invalidEnvelope.code, invalidEnvelope.message);
    if (!Array.isArray(params.items) || params.items.length === 0 || params.items.length > 64) {
      return rpcError(-32602, "batch.apply requires 1 to 64 items");
    }
    const normalized = JSON.stringify({ method: "batch.apply", params });
    const prior = sharedState.ledger.get(params.retry_key);
    if (prior) {
      if (prior.fingerprint !== normalized) return rpcError(-32004, "retry key already used for a different request");
      return rpcResponse(prior.result);
    }
    const baseRevisions = {};
    for (const file of state.files) baseRevisions[file.path] = revisionOf(file.path);
    const before = captures();
    const results = [];
    let changed = false;
    let stopped = false;
    for (let index = 0; index < params.items.length; index += 1) {
      const item = params.items[index];
      if (stopped) {
        results.push({ index, method: item.method, status: "skipped", reason: "stopped after revision conflict" });
        continue;
      }
      if (!["node.set_workflow_state", "node.set_rank"].includes(item.method)) {
        results.push({ index, method: item.method, status: "rejected", error: { code: -32602, message: "unregistered command method" } });
        continue;
      }
      const outcome = mutate(item.method, item.params || {}, baseRevisions);
      if (outcome.error) {
        results.push({ index, method: item.method, status: "rejected", error: outcome.error });
        if (outcome.error.code === -32003) stopped = true;
        continue;
      }
      if (outcome.changed) changed = true;
      results.push({ index, method: item.method, status: "applied", changed: outcome.changed, result: outcome.result });
    }
    let undoToken = null;
    if (changed) undoToken = recordUndo(before);
    const result = {
      changed,
      stopped,
      results,
      actor: "shared-rpc-credential",
      actor_label: params.actor_label || null,
      undo_token: undoToken,
    };
    sharedState.ledger.set(params.retry_key, { fingerprint: normalized, result });
    return rpcResponse(result);
  }
  function historyStep(undo, params, sharedState) {
    if (!sharedState.editing) return rpcError(-32011, "read-only vault");
    const invalidEnvelope = validateEnvelope(params);
    if (invalidEnvelope) return rpcError(invalidEnvelope.code, invalidEnvelope.message);
    const entry = undo ? state.undo.pop() : state.redo.pop();
    if (!entry) return rpcError(-32602, undo ? "nothing to undo" : "nothing to redo");
    const beforeSide = undo ? entry.before : entry.after;
    const afterSide = undo ? entry.after : entry.before;
    const current = captures();
    if (JSON.stringify(current.nodes) !== JSON.stringify(afterSide.nodes)) {
      if (undo) state.undo.push(entry);
      else state.redo.push(entry);
      return rpcError(-32003, "files changed externally: a.org", { paths: ["a.org"] });
    }
    const preRevision = new Map(
      afterSide.files.map((file) => [file.path, revisionOf(file.path)])
    );
    restore(beforeSide);
    if (undo) state.redo.push(entry);
    else state.undo.push(entry);
    const files = afterSide.files
      .map((file) => ({
        path: file.path,
        before_revision: preRevision.get(file.path),
        after_revision: revisionOf(file.path),
        changed: true,
      }))
      .filter((file) => file.before_revision !== file.after_revision);
    return rpcResponse({
      changed: true,
      files,
      actor: "shared-rpc-credential",
      actor_label: params.actor_label || null,
    });
  }
  function previewBoardCommand(request, sharedState) {
    if (!sharedState.editing) return rpcError(-32601, "method not found");
    const params = request.params || {};
    const command = params.command;
    const body = params.params || {};
    if (!["node.set_workflow_state", "node.set_rank", "node.set_parent"].includes(command)) {
      return rpcError(-32602, "unregistered command method");
    }
    if ("retry_scope" in body || "retry_key" in body) {
      return rpcError(-32602, "preview must not contain a retry envelope");
    }
    const item = nodeById(body.id);
    if (!item) return rpcError(-32602, `unknown node id ${body.id}`);
    const expected = body.expected_revisions || {};
    if (expected[item.path] !== revisionOf(item.path)) {
      return rpcError(-32003, `files changed externally: ${item.path}`, { paths: [item.path] });
    }
    let changed;
    let extras = { id: item.id };
    if (command === "node.set_parent") {
      const parent = nodeById(body.parent);
      if (!parent) return rpcError(-32602, `unknown parent id ${body.parent}`);
      if (parent.id === item.id) return rpcError(-32602, "node cannot be its own parent");
      if (parent.path !== item.path) return rpcError(-32602, "parent must be in the same file");
      changed = item.parent_id !== parent.id;
      extras = { id: item.id, parent: parent.id };
    } else if (command === "node.set_workflow_state") {
      const invalid = validateState(item, body.state);
      if (invalid) return rpcError(-32602, invalid);
      changed = item.keyword !== body.state;
      extras = { id: item.id };
    } else {
      if (typeof body.rank !== "string" || !/^[0-9A-Za-z]{1,64}$/.test(body.rank)) {
        return rpcError(-32602, "rank must be 1-64 ASCII alphanumeric bytes");
      }
      changed = item.rank !== body.rank;
      extras = { id: item.id };
    }
    const file = fileForPath(item.path);
    const revision = revisionOf(item.path);
    return rpcResponse(
      makeCommandPreview(
        command,
        [
          {
            path: item.path,
            revision,
            after_revision: changed ? `preview-after-${item.path}-${(file ? file.rev : 0) + 1}` : revision,
            changed,
            hunks: [],
          },
        ],
        extras
      )
    );
  }
  const methods = [
    "system.capabilities",
    "system.commands",
    "system.ping",
    "view.query",
    "node.detail",
    "search.query",
    "diagnostics.list",
    "changes.poll",
  ];
  if (state.editing) {
    methods.push(
      "mutations.retry_scope",
      "node.edit_title",
      "node.set_workflow_state",
      "node.set_rank",
      "node.set_parent",
      "node.complete",
      "node.reopen",
      "command.preview",
      "batch.apply",
      "history.undo",
      "history.redo"
    );
  }
  const snapshot = makeSnapshot({
    vault: "BoardVault",
    snapshotRevision: "snap-1",
    today: "2026-12-27",
    path: "a.org",
    files: state.files.map((file) => ({
      path: file.path,
      revision: revisionOf(file.path),
      capture_state: file.capture_state,
      active_states: file.active_states,
      terminal_states: file.terminal_states,
      workflow_supported: file.workflow_supported,
    })),
    nodes: state.nodes,
    views: [],
  });
  const server = createMockServer(snapshot, {
    commands: [
      "node.create",
      "inbox.capture",
      "node.set_workflow_state",
      "node.set_parent",
      "node.set_rank",
      "relationship.add",
      "node.edit_title",
      "node.archive",
      "node.delete",
    ],
    retryScope: "scope-board",
    capabilities: {
      vault: "BoardVault",
      vault_id: "vault-board",
      editing: state.editing,
      methods,
      limits: { view_page_default: 50, history_entries: 200, history_bytes: 20 * 1024 * 1024 },
    },
    handlers: {
      "view.query": (request, sharedState) => {
        const params = request.params || {};
        let nodes = clone(sharedState.nodes);
        const query = params.query || "kind:task archived:false";
        if (params.query) {
          if (params.query.includes("ZeroMatch")) {
            nodes = [];
          } else if (params.query.includes("tag:visible")) {
            nodes = nodes.filter((item) => Array.isArray(item.tags) && item.tags.includes("visible"));
          } else if (params.query.includes('"Alpha"')) {
            nodes = nodes.filter((item) => item.title === "Alpha");
          } else if (params.query.includes("state:OPEN")) {
            nodes = nodes.filter((item) => item.keyword === "OPEN");
          }
        }
        const labels = [...new Set(sharedState.files.flatMap((file) => [...file.active_states, ...file.terminal_states]))];
        const groups = labels.map((label) => {
          const groupNodes = nodes
            .filter((item) => item.keyword === label)
            .sort((left, right) => {
              const lr = left.rank === null || left.rank === undefined ? null : String(left.rank);
              const rr = right.rank === null || right.rank === undefined ? null : String(right.rank);
              if (lr !== null && rr !== null && lr !== rr) return lr < rr ? -1 : 1;
              if (lr !== null && rr === null) return -1;
              if (lr === null && rr !== null) return 1;
              if (left.path !== right.path) return left.path < right.path ? -1 : 1;
              return left.byte_start - right.byte_start;
            });
          return { label, total: groupNodes.length, nodes: groupNodes };
        });
        const flat = nodes;
        const files = sharedState.files.map((file) => fileRecordFor(file.path));
        const response = {
          view: params.view || null,
          label: "Board",
          layout: options.flatFiltered && params.query ? null : "board",
          query,
          today: "2026-12-27",
          known_revision: `snap-${sharedState.snapshotRev}`,
          snapshot_revision: `snap-${sharedState.snapshotRev}`,
          files,
          total: flat.length,
          offset: 0,
          limit: 50,
          returned: flat.length,
          has_more: false,
          next_cursor: null,
          grouped: !(options.flatFiltered && params.query),
        };
        if (options.flatFiltered && params.query) {
          response.nodes = flat;
        } else {
          response.groups = groups;
        }
        if (params.known_revision === response.snapshot_revision) {
          return rpcResponse({
            unchanged: true,
            snapshot_revision: response.snapshot_revision,
            known_revision: response.snapshot_revision,
            today: "2026-12-27",
          });
        }
        return rpcResponse(response);
      },
      "node.detail": (request) => {
        const params = request.params || {};
        const item = nodeById(params.id || params.key);
        if (!item) return rpcError(-32009, `node id not found: ${params.id || params.key}`);
        const file = fileForPath(item.path);
        const checklists = [
          {
            state: "unchecked",
            text: "Checklist item",
            line: item.line + 1,
            offset: 0,
            byte_start: 0,
            byte_end: 10,
            marker_byte_start: 0,
            marker_byte_end: 3,
          },
        ];
        return rpcResponse(
          makeNodeDetail(item, fileRecordFor(item.path), {
            vault: "BoardVault",
            body: { text: "Body text", editable: true, reason: null },
            checklists,
            workflow: {
              supported: file ? file.workflow_supported : false,
              declaration: "#+TODO: OPEN WORK | SHIPPED",
              active: file && file.workflow_supported ? file.active_states.slice() : [],
              terminal: file && file.workflow_supported ? file.terminal_states.slice() : [],
            },
          })
        );
      },
      "command.preview": (request, sharedState) => previewBoardCommand(request, sharedState),
      "node.set_workflow_state": (request, sharedState) => applyBoardMutation(request, sharedState),
      "node.set_rank": (request, sharedState) => applyBoardMutation(request, sharedState),
      "node.set_parent": (request, sharedState) => applyBoardMutation(request, sharedState),
      "batch.apply": (request, sharedState) => applyBatch(request, sharedState),
      "history.undo": (request, sharedState) => historyStep(true, request.params || {}, sharedState),
      "history.redo": (request, sharedState) => historyStep(false, request.params || {}, sharedState),
      "vault.snapshot": () => rpcError(-32601, "method not found"),
      "node.edit_title": () => rpcError(-32601, "method not found"),
    },
  });
  Object.assign(server.state, state);
  state = server.state;
  Object.assign(server, { revisionOf, bumpRevision });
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

async function selectBoardTask(harness) {
  const tab = Array.from(harness.doc
    .getElementById("tabs")
    .children).find((button) => button.textContent === "Board");
  assert.ok(tab, "missing Board tab");
  await click(tab);
  const card = byClass(harness.doc.getElementById("view"), "exp-board-card")[0];
  assert.ok(card, "missing board card");
  await click(card);
}

function keydown(doc, target, code, extras = {}) {
  return press(target, code, extras);
}

function countSent(client, method) {
  return client.sent.filter((entry) => entry.method === method).length;
}

function boardCards(doc) {
  return byClass(doc.getElementById("view"), "exp-card-wrap");
}

function boardCardFor(doc, id) {
  return boardCards(doc).find((card) => card.getAttribute("data-id") === id) || null;
}

function boardCardButton(doc, id) {
  const wrapper = boardCardFor(doc, id);
  return wrapper ? byClass(wrapper, "exp-board-card")[0] : null;
}

function boardColumn(doc, label) {
  return allElements(
    doc.getElementById("view"),
    (node) =>
      node.classList &&
      node.classList.contains("exp-board-column") &&
      node.getAttribute("data-board-column") === label
  )[0] || null;
}

function boardColumnIds(doc, label) {
  const column = boardColumn(doc, label);
  if (!column) return [];
  return byClass(column, "exp-card-wrap").map((wrapper) => wrapper.getAttribute("data-id"));
}

function boardIds(doc) {
  return boardCards(doc).map((wrapper) => wrapper.getAttribute("data-id"));
}

async function openBoard(harness) {
  await connect(harness);
  if (harness.app.state.route && harness.app.state.route.path !== "/board") {
    await harness.app.navigate("/board");
    await settle();
  }
}

async function selectBoardCard(harness, id) {
  const button = boardCardButton(harness.doc, id);
  assert.ok(button, `missing board card ${id}`);
  await click(button);
  await settle();
}

function choosePaletteCommand(harness, text) {
  keydown(harness.doc, harness.doc.getElementById("view"), "KeyK", { key: "k", metaKey: true });
  return settle()
    .then(() => {
      const input = harness.doc.getElementById("palette-input");
      input.value = text;
      fire(input, "input");
      return settle();
    })
    .then(() => {
      const input = harness.doc.getElementById("palette-input");
      keydown(harness.doc, input, "Enter", { key: "Enter" });
      return settle();
    });
}

test("keyboard state+rank move previews both commands, applies one batch, refreshes and undoes exact board order", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w2", "w3", "o1"]);
  assert.deepEqual(boardColumnIds(doc, "WORK"), ["w4", "w5"]);
  assert.deepEqual(boardColumnIds(doc, "SHIPPED"), []);
  await selectBoardCard(harness, "w1");
  const capturedRevision = server.revisionOf("a.org");
  const announcer = doc.getElementById("announcer");
  keydown(doc, doc.getElementById("view"), "KeyL", { key: "L", shiftKey: true });
  await settle();
  await settle();
  await settle();
  const previewCalls = server.state.calls.filter((call) => call.method === "command.preview");
  assert.equal(previewCalls.length, 2);
  assert.deepEqual(previewCalls[0].params, {
    command: "node.set_workflow_state",
    params: { id: "w1", state: "WORK", expected_revisions: { "a.org": capturedRevision } },
  });
  assert.equal(previewCalls[1].params.command, "node.set_rank");
  assert.equal(previewCalls[1].params.params.id, "w1");
  assert.equal(previewCalls[1].params.params.rank, "O");
  assert.deepEqual(previewCalls[1].params.params.expected_revisions, { "a.org": capturedRevision });
  const batchCalls = server.state.calls.filter((call) => call.method === "batch.apply");
  assert.equal(batchCalls.length, 1);
  const batch = batchCalls[0].params;
  assert.equal(batch.retry_scope, "scope-board");
  assert.ok(batch.retry_key);
  assert.equal(batch.actor_label, "browser-preview");
  assert.deepEqual(
    batch.items.map((item) => [item.method, item.params.id, item.params.state || item.params.rank]),
    [
      ["node.set_workflow_state", "w1", "WORK"],
      ["node.set_rank", "w1", "O"],
    ]
  );
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_workflow_state").length, 0);
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_rank").length, 0);
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "WORK");
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank, "O");
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w2", "w3", "o1"]);
  assert.deepEqual(boardColumnIds(doc, "WORK"), ["w4", "w5", "w1"]);
  assert.match(announcer.textContent, /Moved “Alpha” to WORK/);
  assert.equal(harness.app.state.history.canUndo(), true);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("exp-board-card"));
  assert.equal(doc.activeElement.getAttribute("aria-label").includes("Alpha"), true);
  assert.equal(allText(doc.getElementById("toast-viewport")).includes("Undo"), true);

  await click(doc.getElementById("history-undo"));
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "OPEN");
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank, "A");
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w2", "w3", "o1"]);
  assert.deepEqual(boardColumnIds(doc, "WORK"), ["w4", "w5"]);
  assert.match(doc.getElementById("history-feedback").textContent, /Undid/);
  assert.equal(harness.app.state.history.canRedo(), true);
  await click(doc.getElementById("history-redo"));
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "WORK");
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank, "O");
  assert.deepEqual(boardColumnIds(doc, "WORK"), ["w4", "w5", "w1"]);
  assert.match(doc.getElementById("history-feedback").textContent, /Redid/);
});

test("equal ranks between neighbors trigger one previewed normalization batch limited to the column and undo restores", async () => {
  const server = createBoardServer({ ranks: { w1: "A", w2: "A", w3: "A" } });
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w2", "w3", "o1"]);
  await selectBoardCard(harness, "w3");
  keydown(doc, doc.getElementById("view"), "KeyK", { key: "K", shiftKey: true });
  await settle();
  await settle();
  await settle();
  const previews = server.state.calls.filter((call) => call.method === "command.preview");
  assert.equal(previews.length, 4);
  assert.ok(previews.every((call) => call.params.command === "node.set_rank"));
  const batches = server.state.calls.filter((call) => call.method === "batch.apply");
  assert.equal(batches.length, 1);
  assert.deepEqual(
    batches[0].params.items.map((item) => [item.method, item.params.id, item.params.rank]),
    [
      ["node.set_rank", "w1", "001024"],
      ["node.set_rank", "w3", "002048"],
      ["node.set_rank", "w2", "003072"],
      ["node.set_rank", "o1", "004096"],
    ]
  );
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w3", "w2", "o1"]);
  assert.equal(server.state.nodes.find((item) => item.id === "w4").rank, "M");
  assert.ok(allText(doc.getElementById("toast-viewport")).includes("Ranks recomputed"));
  assert.ok(allText(doc.getElementById("toast-viewport")).includes("Undo"));
  await click(doc.getElementById("history-undo"));
  await settle();
  await settle();
  await settle();
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w2", "w3", "o1"]);
  assert.deepEqual(
    ["w1", "w2", "w3"].map((id) => server.state.nodes.find((item) => item.id === id).rank),
    ["A", "A", "A"]
  );
});

test("palette Set status and next-column actions use the same board move and empty column", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  await choosePaletteCommand(harness, "Set status");
  assert.ok(byClass(doc.getElementById("modal-root"), "exp-structure-picker").length === 1);
  const options = byClass(doc.getElementById("modal-root"), "exp-structure-option");
  assert.deepEqual(
    options.map((option) => option.textContent),
    ["OPEN (current)", "WORK", "SHIPPED"]
  );
  assert.equal(doc.activeElement, options[0]);
  const shipped = options.find((option) => option.textContent === "SHIPPED");
  await click(shipped);
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "SHIPPED");
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank, "V");
  assert.deepEqual(boardColumnIds(doc, "SHIPPED"), ["w1"]);
  assert.equal(server.state.calls.filter((call) => call.method === "command.preview").length, 2);
  assert.equal(server.state.calls.filter((call) => call.method === "batch.apply").length, 1);

  await selectBoardCard(harness, "w4");
  await choosePaletteCommand(harness, "next column");
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w4").keyword, "SHIPPED");
  assert.deepEqual(boardColumnIds(doc, "SHIPPED"), ["w1", "w4"]);
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_workflow_state").length, 0);
});

test("custom workflow columns refuse undeclared states with valid keywords and zero RPC", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "o1");
  const callsBefore = server.state.calls.length;
  keydown(doc, doc.getElementById("view"), "KeyL", { key: "L", shiftKey: true });
  await settle();
  assert.match(doc.getElementById("announcer").textContent, /b\.org declares workflow states OPEN, SHIPPED/);
  assert.equal(
    server.state.calls.slice(callsBefore).filter((call) => call.method === "command.preview" || call.method === "batch.apply").length,
    0
  );
  assert.equal(server.state.nodes.find((item) => item.id === "o1").keyword, "OPEN");
  assert.equal(server.state.nodes.find((item) => item.id === "o1").rank, "Z");
});

test("filtered neighbors never normalize hidden cards and filtered duplicate ranks refuse reorder", async () => {
  const server = createBoardServer({
    flatFiltered: true,
    tags: { w1: ["visible"], w3: ["visible"] },
    ranks: { w1: "A", w2: "C", w3: "E" },
  });
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  const input = allElements(doc.getElementById("filter-bar"), (element) => element.id === "view-filter-input")[0];
  assert.ok(input, "filter input missing");
  input.value = "tag:visible";
  fire(input, "keydown", { key: "Enter" });
  await settle();
  await settle();
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w3"]);
  await selectBoardCard(harness, "w3");
  keydown(doc, doc.getElementById("view"), "KeyK", { key: "K", shiftKey: true });
  await settle();
  await settle();
  await settle();
  const single = server.state.calls.filter((call) => call.method === "node.set_rank");
  assert.equal(single.length, 1);
  assert.equal(single[0].params.rank, "5");
  assert.equal(server.state.nodes.find((item) => item.id === "w2").rank, "C");
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w3", "w1"]);

  const duplicates = createBoardServer({
    flatFiltered: true,
    tags: { w1: ["visible"], w2: ["visible"], w3: ["visible"] },
    ranks: { w1: "A", w2: "A", w3: "A" },
  });
  const blocked = setup(duplicates, { pathname: "/board" });
  await openBoard(blocked);
  const bdoc = blocked.doc;
  const binput = allElements(bdoc.getElementById("filter-bar"), (element) => element.id === "view-filter-input")[0];
  binput.value = "tag:visible";
  fire(binput, "keydown", { key: "Enter" });
  await settle();
  await settle();
  await selectBoardCard(blocked, "w3");
  const before = duplicates.state.calls.length;
  keydown(bdoc, bdoc.getElementById("view"), "KeyK", { key: "K", shiftKey: true });
  await settle();
  assert.match(bdoc.getElementById("announcer").textContent, /filtered or incomplete column/);
  assert.equal(
    duplicates.state.calls.slice(before).filter((call) => call.method === "command.preview" || call.method === "batch.apply" || call.method === "node.set_rank").length,
    0
  );
});

test("stale preview refuses with zero apply, and explicit reload allows a fresh move", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  server.bumpRevision("a.org");
  const nodesBefore = clone(server.state.nodes);
  keydown(doc, doc.getElementById("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_rank").length, 0);
  assert.equal(server.state.calls.filter((call) => call.method === "batch.apply").length, 0);
  assert.equal(doc.getElementById("stale").hidden, false);
  assert.match(doc.getElementById("stale").textContent, /Reload/);
  assert.match(doc.getElementById("live-assertive").textContent, /Nothing was changed/);
  assert.deepEqual(server.state.nodes, nodesBefore);
  assert.equal(harness.app.state.history.canUndo(), false);
  assert.equal(harness.app.state.selectedKey, "a.org\u00000");
  await harness.app.reloadCurrentRoute();
  await settle();
  await settle();
  assert.equal(doc.getElementById("stale").hidden, true);
  assert.equal(harness.app.state.selectedKey, "a.org\u00000");
  keydown(doc, doc.getElementById("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_rank").length, 1);
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w2", "w1", "w3", "o1"]);
});

test("batch stale rejection after preview refuses without writing or claiming success", async () => {
  const gate = createGate("batch.apply", "before");
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board", gates: [gate] });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  const nodesBefore = clone(server.state.nodes);
  keydown(doc, doc.getElementById("view"), "KeyL", { key: "L", shiftKey: true });
  await settle();
  await settle();
  assert.equal(server.state.calls.filter((call) => call.method === "command.preview").length, 2);
  server.bumpRevision("a.org");
  gate.enter();
  await settle();
  gate.release();
  await settle();
  await settle();
  await settle();
  assert.deepEqual(server.state.nodes, nodesBefore);
  assert.equal(doc.getElementById("stale").hidden, false);
  assert.match(doc.getElementById("live-assertive").textContent, /Nothing was changed/);
  assert.equal(harness.app.state.history.canUndo(), false);
  assert.equal(harness.app.state.history.canRedo(), false);
});

test("read-only S1 service and unmanaged cards refuse board moves with zero RPC or writes", async () => {
  const readOnly = createBoardServer({ editing: false });
  const harness = setup(readOnly, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  assert.equal(harness.app.engine.getContext().readOnly, true);
  keydown(doc, doc.getElementById("view"), "KeyL", { key: "L", shiftKey: true });
  await settle();
  assert.match(doc.getElementById("announcer").textContent, /read-only/i);
  const beforeCalls = readOnly.state.calls.length;
  const wrapper = boardCardFor(doc, "w1");
  const card = boardCardButton(doc, "w1");
  doc.elementFromPoint = () => boardColumn(doc, "WORK");
  fire(card, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 1 });
  fire(card, "pointermove", { clientX: 20, clientY: 20 });
  fire(card, "pointerup", { clientX: 20, clientY: 20 });
  await settle();
  assert.equal(wrapper.getAttribute("data-dragging"), null);
  assert.equal(
    readOnly.state.calls.slice(beforeCalls).filter((call) => call.method === "command.preview" || call.method === "node.set_rank" || call.method === "batch.apply").length,
    0
  );
  const nodesBefore = clone(readOnly.state.nodes);

  const unmanaged = createBoardServer();
  unmanaged.state.nodes.find((item) => item.id === "w1").id = null;
  const uh = setup(unmanaged, { pathname: "/board" });
  await openBoard(uh);
  const udoc = uh.doc;
  const ucard = byClass(udoc.getElementById("view"), "exp-board-card").find((button) => button.getAttribute("aria-label").includes("Alpha"));
  await click(ucard);
  await settle();
  const beforeU = unmanaged.state.calls.length;
  keydown(udoc, udoc.getElementById("view"), "KeyL", { key: "L", shiftKey: true });
  await settle();
  assert.match(udoc.getElementById("announcer").textContent, /no Org ID/i);
  assert.equal(
    unmanaged.state.calls.slice(beforeU).filter((call) => call.method === "command.preview" || call.method === "batch.apply").length,
    0
  );
  assert.deepEqual(readOnly.state.nodes, nodesBefore);
  assert.equal(unmanaged.state.nodes.find((item) => item.title === "Alpha").keyword, "OPEN");
});

test("board pointer drag starts after 4px, keeps slot height, shows drop indicator, cancels with Esc and suppresses click", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  const source = boardCardFor(doc, "w1");
  const card = boardCardButton(doc, "w1");
  source.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  card.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  const workColumn = boardColumn(doc, "WORK");
  const wrapper4 = boardCardFor(doc, "w4");
  const wrapper5 = boardCardFor(doc, "w5");
  wrapper4.getBoundingClientRect = () => ({ top: 100, left: 0, width: 240, height: 80 });
  wrapper5.getBoundingClientRect = () => ({ top: 180, left: 0, width: 240, height: 80 });
  doc.elementFromPoint = (x, y) => (y >= 120 ? wrapper5 : card);
  fire(card, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 10 });
  fire(card, "pointermove", { clientX: 3, clientY: 0 });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), null);
  assert.equal(doc.getElementById("announcer").textContent, "");
  fire(card, "pointerup", { clientX: 3, clientY: 0 });
  await settle();
  const belowClick = fire(doc.getElementById("view"), "click");
  assert.equal(belowClick.defaultPrevented, false);

  fire(card, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 11 });
  fire(wrapper5, "pointermove", { clientX: 20, clientY: 260 });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), "true");
  assert.equal(source.getAttribute("data-slot-height"), "80");
  assert.equal(card.getAttribute("data-dragging"), "true");
  assert.equal(workColumn.getAttribute("data-drop-target"), "true");
  assert.equal(workColumn.getAttribute("data-drop-insertion-index"), "2");
  const indicator = byClass(workColumn, "exp-drop-indicator")[0];
  assert.ok(indicator);
  assert.equal(indicator.hidden, false);
  assert.equal(indicator.getAttribute("data-insertion-index"), "2");
  assert.equal(indicator.getAttribute("data-after-key"), "w5");
  assert.match(doc.getElementById("announcer").textContent, /Drop to move “Alpha” to WORK/);
  const beforeCancel = server.state.calls.length;
  keydown(doc, doc.getElementById("view"), "Escape", { key: "Escape" });
  await settle();
  assert.equal(
    server.state.calls.slice(beforeCancel).filter((call) => call.method === "command.preview" || call.method === "batch.apply").length,
    0
  );
  assert.equal(source.getAttribute("data-dragging"), null);
  assert.equal(card.getAttribute("data-dragging"), null);
  assert.equal(workColumn.getAttribute("data-drop-target"), null);
  assert.equal(indicator.hidden, true);
  assert.match(doc.getElementById("announcer").textContent, /Drag cancelled/);
  assert.equal(doc.activeElement, card);
  const cancelClick = fire(doc.getElementById("view"), "click");
  assert.equal(cancelClick.defaultPrevented, true);

  // Drop now applies the same state+rank batch and keeps focus on the moved card.
  doc.elementFromPoint = (x, y) => workColumn;
  fire(card, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 12 });
  fire(workColumn, "pointermove", { clientX: 20, clientY: 260 });
  await settle();
  fire(workColumn, "pointerup", { clientX: 20, clientY: 260 });
  await settle();
  await settle();
  await settle();
  assert.deepEqual(boardColumnIds(doc, "WORK"), ["w4", "w5", "w1"]);
  assert.equal(server.state.calls.filter((call) => call.method === "batch.apply").length, 1);
  const moved = boardCardButton(doc, "w1");
  assert.equal(doc.activeElement, moved);
  assert.deepEqual(boardIds(doc), ["w2", "w3", "o1", "w4", "w5", "w1"]);
});

test("pending board move marks card Moving then Saving after 300ms, suppresses duplicates, and uncertain replies block replay", async () => {
  const gate = createGate("node.set_rank", "before");
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board", gates: [gate] });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  keydown(doc, doc.getElementById("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  const wrapper = boardCardFor(doc, "w1");
  assert.equal(wrapper.getAttribute("data-pending"), "true");
  assert.equal(wrapper.getAttribute("aria-busy"), "true");
  assert.ok(allText(wrapper).includes("Moving…"));
  assert.equal(server.state.calls.filter((call) => call.method === "command.preview").length, 1);
  assert.equal(harness.client.sent.filter((call) => call.method === "node.set_rank").length, 1);
  keydown(doc, doc.getElementById("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  assert.equal(harness.client.sent.filter((call) => call.method === "command.preview").length, 1);
  assert.equal(harness.client.sent.filter((call) => call.method === "node.set_rank").length, 1);
  harness.clock.advance(299);
  await settle();
  assert.ok(allText(wrapper).includes("Moving…"));
  harness.clock.advance(1);
  await settle();
  assert.ok(allText(wrapper).includes("Saving…"));
  gate.enter();
  gate.release();
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank !== "A", true);
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w2", "w1", "w3", "o1"]);

  const failing = createBoardServer();
  const failingHarness = setup(failing, {
    pathname: "/board",
    failures: [{ method: "node.set_rank", transport: true, message: "connection lost" }],
  });
  await openBoard(failingHarness);
  const fdoc = failingHarness.doc;
  await selectBoardCard(failingHarness, "w1");
  keydown(fdoc, fdoc.getElementById("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.match(fdoc.getElementById("live-assertive").textContent, /couldn’t confirm the move/);
  assert.equal(fdoc.getElementById("stale").hidden, false);
  const beforeBlocked = failing.state.calls.filter((call) => call.method === "node.set_rank").length;
  await selectBoardCard(failingHarness, "w2");
  keydown(fdoc, fdoc.getElementById("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  assert.match(fdoc.getElementById("live-assertive").textContent, /couldn’t confirm/);
  assert.equal(failing.state.calls.filter((call) => call.method === "node.set_rank").length, beforeBlocked);
});

test("previous-column keyboard move and palette top/bottom reorder share previewed commands", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w4");
  keydown(doc, doc.getElementById("view"), "KeyH", { key: "H", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w4").keyword, "OPEN");
  assert.equal(server.state.nodes.find((item) => item.id === "w4").rank, "a");
  assert.deepEqual(boardColumnIds(doc, "WORK"), ["w5"]);
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w2", "w3", "o1", "w4"]);
  const previews = server.state.calls.filter((call) => call.method === "command.preview");
  assert.equal(previews.length, 2);
  assert.equal(previews[0].params.command, "node.set_workflow_state");
  assert.equal(previews[1].params.command, "node.set_rank");
  assert.equal(server.state.calls.filter((call) => call.method === "batch.apply").length, 1);

  const paletteServer = createBoardServer();
  const paletteHarness = setup(paletteServer, { pathname: "/board" });
  await openBoard(paletteHarness);
  const pdoc = paletteHarness.doc;
  await selectBoardCard(paletteHarness, "w3");
  await choosePaletteCommand(paletteHarness, "Reorder active task");
  const options = byClass(pdoc.getElementById("modal-root"), "exp-structure-option");
  assert.deepEqual(
    options.map((option) => option.textContent),
    ["Move to top of OPEN", "Move to bottom of OPEN"]
  );
  assert.equal(pdoc.activeElement, options[0]);
  await click(options[0]);
  await settle();
  await settle();
  await settle();
  assert.equal(paletteServer.state.nodes.find((item) => item.id === "w3").rank, "5");
  assert.deepEqual(boardColumnIds(pdoc, "OPEN"), ["w3", "w1", "w2", "o1"]);
  const firstRank = paletteServer.state.calls.filter((call) => call.method === "node.set_rank").at(-1);
  assert.equal(firstRank.params.rank, "5");

  await choosePaletteCommand(paletteHarness, "Reorder active task");
  const bottomOptions = byClass(pdoc.getElementById("modal-root"), "exp-structure-option");
  await click(bottomOptions[1]);
  await settle();
  await settle();
  await settle();
  assert.equal(paletteServer.state.nodes.find((item) => item.id === "w3").rank, "a");
  assert.deepEqual(boardColumnIds(pdoc, "OPEN"), ["w1", "w2", "o1", "w3"]);
  assert.equal(paletteServer.state.calls.filter((call) => call.method === "node.set_rank").length, 2);
});

test("drag threshold is exactly 4px and dropping on the current slot is a no-op", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  const source = boardCardFor(doc, "w1");
  const card = boardCardButton(doc, "w1");
  source.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  card.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  doc.elementFromPoint = () => card;
  const beforeCalls = server.state.calls.length;
  fire(card, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 31 });
  fire(card, "pointermove", { clientX: 3.99, clientY: 0 });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), null);
  fire(card, "pointermove", { clientX: 4, clientY: 0 });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), "true");
  assert.equal(source.getAttribute("data-slot-height"), "80");
  fire(card, "pointerup", { clientX: 4, clientY: 0 });
  await settle();
  await settle();
  assert.equal(server.state.calls.length, beforeCalls);
  assert.equal(doc.getElementById("announcer").textContent, "No change; the card stays in place.");
  assert.equal(harness.app.state.history.canUndo(), false);
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank, "A");
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "OPEN");
});

test("drag drop into an empty column previews state and rank and focuses the moved card", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  const source = boardCardFor(doc, "w1");
  const card = boardCardButton(doc, "w1");
  source.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  card.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  const shipped = boardColumn(doc, "SHIPPED");
  doc.elementFromPoint = () => shipped;
  fire(card, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 32 });
  fire(shipped, "pointermove", { clientX: 20, clientY: 120 });
  await settle();
  assert.equal(shipped.getAttribute("data-drop-target"), "true");
  assert.equal(shipped.getAttribute("data-drop-insertion-index"), "0");
  const indicator = byClass(shipped, "exp-drop-indicator")[0];
  assert.equal(indicator.hidden, false);
  assert.equal(indicator.getAttribute("data-insertion-index"), "0");
  assert.match(doc.getElementById("announcer").textContent, /Drop to move “Alpha” to SHIPPED/);
  fire(shipped, "pointerup", { clientX: 20, clientY: 120 });
  await settle();
  await settle();
  await settle();
  const moved = server.state.nodes.find((item) => item.id === "w1");
  assert.equal(moved.keyword, "SHIPPED");
  assert.equal(moved.rank, "V");
  assert.deepEqual(boardColumnIds(doc, "SHIPPED"), ["w1"]);
  assert.equal(doc.activeElement, boardCardButton(doc, "w1"));
  assert.equal(server.state.calls.filter((call) => call.method === "batch.apply").length, 1);
});

test("stale poll during an active drag cancels the drag with zero drop mutation", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  const source = boardCardFor(doc, "w1");
  const card = boardCardButton(doc, "w1");
  source.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  card.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  const work = boardColumn(doc, "WORK");
  doc.elementFromPoint = () => work;
  fire(card, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 33 });
  fire(work, "pointermove", { clientX: 20, clientY: 120 });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), "true");
  const indicator = byClass(work, "exp-drop-indicator")[0];
  assert.equal(indicator.hidden, false);
  server.bumpRevision("a.org");
  const callsBeforePoll = server.state.calls.length;
  await harness.app.checkConnection();
  await settle();
  assert.equal(source.getAttribute("data-dragging"), null);
  assert.equal(work.getAttribute("data-drop-target"), null);
  assert.equal(indicator.hidden, true);
  assert.equal(doc.getElementById("stale").hidden, false);
  const postPollMutations = server.state.calls
    .slice(callsBeforePoll)
    .filter((call) => call.method !== "view.query");
  assert.equal(postPollMutations.length, 0);
  fire(work, "pointerup", { clientX: 20, clientY: 120 });
  await settle();
  assert.equal(server.state.calls.filter((call) => call.method === "command.preview").length, 0);
  assert.equal(server.state.calls.filter((call) => call.method === "batch.apply").length, 0);
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "OPEN");
});

test("touch long-press starts board drag after 300ms and movement before it cancels", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  const source = boardCardFor(doc, "w1");
  const card = boardCardButton(doc, "w1");
  source.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  card.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  const work = boardColumn(doc, "WORK");
  doc.elementFromPoint = () => work;

  fire(card, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 41, pointerType: "touch" });
  fire(card, "pointermove", { clientX: 12, clientY: 0, pointerType: "touch" });
  await settle();
  harness.clock.advance(300);
  await settle();
  assert.equal(source.getAttribute("data-dragging"), null);
  fire(card, "pointerup", { clientX: 12, clientY: 0, pointerType: "touch" });
  await settle();
  assert.equal(server.state.calls.filter((call) => call.method === "command.preview").length, 0);

  fire(card, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 42, pointerType: "touch" });
  await settle();
  harness.clock.advance(299);
  await settle();
  assert.equal(source.getAttribute("data-dragging"), null);
  harness.clock.advance(1);
  await settle();
  assert.equal(source.getAttribute("data-dragging"), "true");
  fire(work, "pointermove", { clientX: 20, clientY: 120, pointerType: "touch" });
  await settle();
  fire(work, "pointerup", { clientX: 20, clientY: 120, pointerType: "touch" });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "WORK");
  assert.deepEqual(boardColumnIds(doc, "WORK"), ["w4", "w5", "w1"]);
});

test("uncertain pre-write board move reconciles on Reload and explicit retry reuses its retry key; lost reply reloads without replay", async () => {
  const server = createBoardServer();
  const harness = setup(server, {
    pathname: "/board",
    failures: [{ method: "node.set_rank", transport: true, message: "connection lost" }],
  });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  keydown(doc, doc.getElementById("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.match(doc.getElementById("live-assertive").textContent, /couldn’t confirm the move/);
  assert.equal(doc.getElementById("stale").hidden, false);
  const firstRankCalls = harness.client.sent.filter((call) => call.method === "node.set_rank");
  assert.equal(firstRankCalls.length, 1);
  const firstRetryKey = firstRankCalls[0].params.retry_key;
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank, "A");
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_rank").length, 0);
  await harness.app.reloadCurrentRoute();
  await settle();
  await settle();
  assert.equal(doc.getElementById("stale").hidden, true);
  keydown(doc, doc.getElementById("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  await settle();
  const retryRankCalls = harness.client.sent.filter((call) => call.method === "node.set_rank");
  assert.equal(retryRankCalls.length, 2);
  assert.equal(retryRankCalls[1].params.retry_key, firstRetryKey);
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank, "D");
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w2", "w1", "w3", "o1"]);

  const lostServer = createBoardServer();
  const lostGate = createGate("node.set_rank", "lose-after", "lost reply");
  const lostHarness = setup(lostServer, { pathname: "/board", gates: [lostGate] });
  await openBoard(lostHarness);
  const ldoc = lostHarness.doc;
  await selectBoardCard(lostHarness, "w1");
  keydown(ldoc, ldoc.getElementById("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.match(ldoc.getElementById("live-assertive").textContent, /couldn’t confirm the move/);
  assert.equal(lostServer.state.nodes.find((item) => item.id === "w1").rank, "D");
  assert.deepEqual(boardColumnIds(ldoc, "OPEN"), ["w1", "w2", "w3", "o1"]);
  assert.equal(lostHarness.client.sent.filter((call) => call.method === "node.set_rank").length, 1);
  await lostHarness.app.reloadCurrentRoute();
  await settle();
  await settle();
  assert.equal(ldoc.getElementById("stale").hidden, true);
  assert.deepEqual(boardColumnIds(ldoc, "OPEN"), ["w2", "w1", "w3", "o1"]);
  assert.equal(lostHarness.client.sent.filter((call) => call.method === "node.set_rank").length, 1);
  assert.equal(lostHarness.app.state.history.canUndo(), false);
});

test("multi-selection refuses state commands and drag readiness with zero RPC", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  await click(byClass(boardCardFor(doc, "w2"), "exp-card-checkbox")[0]);
  await settle();
  await click(byClass(boardCardFor(doc, "w1"), "exp-card-checkbox")[0]);
  await settle();
  assert.equal(harness.app.state.selectedKeys.length, 2);
  const before = server.state.calls.length;
  keydown(doc, doc.getElementById("view"), "KeyS", { key: "s" });
  await settle();
  assert.equal(doc.getElementById("modal-root").children.length, 0);
  assert.match(doc.getElementById("announcer").textContent, /one card at a time/);
  await choosePaletteCommand(harness, "Set status");
  assert.equal(doc.getElementById("modal-root").children.length, 0);
  assert.equal(harness.client.sent.filter((call) => call.method === "command.preview").length, 0);
  assert.equal(boardCardButton(doc, "w1").getAttribute("data-draggable"), "false");
  const card = boardCardButton(doc, "w1");
  fire(card, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 44 });
  fire(card, "pointermove", { clientX: 20, clientY: 20 });
  fire(card, "pointerup", { clientX: 20, clientY: 20 });
  await settle();
  assert.equal(boardCardFor(doc, "w1").getAttribute("data-dragging"), null);
  assert.equal(
    server.state.calls.slice(before).filter((call) => call.method === "command.preview" || call.method === "batch.apply").length,
    0
  );
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "OPEN");
});

test("filtered move-out selects the next neighbor, focuses it and announces once; data-draggable matches CSS", async () => {
  const server = createBoardServer({ flatFiltered: true });
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  assert.equal(boardCardButton(doc, "w1").getAttribute("data-draggable"), "true");
  assert.equal(boardCardFor(doc, "w1").getAttribute("data-draggable"), null);
  const css = fs.readFileSync(path.join(__dirname, "app.css"), "utf8");
  assert.ok(css.includes('.exp-board-card[data-draggable="true"]'));
  const announcer = doc.getElementById("announcer");
  const messages = [];
  let announcerText = announcer.textContent;
  Object.defineProperty(announcer, "textContent", {
    configurable: true,
    get() {
      return announcerText;
    },
    set(value) {
      announcerText = String(value);
      if (announcerText) messages.push(announcerText);
    },
  });
  const input = allElements(doc.getElementById("filter-bar"), (element) => element.id === "view-filter-input")[0];
  input.value = "state:OPEN";
  fire(input, "keydown", { key: "Enter" });
  await settle();
  await settle();
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w2", "w3", "o1"]);
  await selectBoardCard(harness, "w1");
  keydown(doc, doc.getElementById("view"), "KeyL", { key: "L", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "WORK");
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w2", "w3", "o1"]);
  assert.deepEqual(boardColumnIds(doc, "WORK"), []);
  assert.equal(harness.app.state.selectedKey, "a.org\u0000100");
  assert.equal(doc.activeElement, boardCardButton(doc, "w2"));
  const movedOutMessages = messages.filter((message) => /Moved out of this view/.test(message));
  assert.equal(movedOutMessages.length, 1);
  assert.match(movedOutMessages[0], /Moved “Alpha” to WORK\. Moved out of this view\./);

  const zeroServer = createBoardServer({ flatFiltered: true });
  const zeroHarness = setup(zeroServer, { pathname: "/board" });
  await openBoard(zeroHarness);
  const zdoc = zeroHarness.doc;
  const zinput = allElements(zdoc.getElementById("filter-bar"), (element) => element.id === "view-filter-input")[0];
  zinput.value = "ZeroMatch";
  fire(zinput, "keydown", { key: "Enter" });
  await settle();
  await settle();
  assert.deepEqual(
    zeroHarness.app.state.workspace.sections.map((section) => section.label),
    ["OPEN", "WORK", "SHIPPED"]
  );
  assert.match(allText(zdoc.getElementById("view")), /No tasks match/);
  assert.equal(allText(zdoc.getElementById("view")).includes("TO DO"), false);
});

test("pending board overlay is absolutely positioned and data-draggable targets the board card CSS", async () => {
  const gate = createGate("node.set_rank", "before");
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board", gates: [gate] });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  keydown(doc, doc.getElementById("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  const wrapper = boardCardFor(doc, "w1");
  const pending = byClass(wrapper, "exp-board-move-pending")[0];
  assert.ok(pending);
  assert.ok(allText(pending).includes("Moving…"));
  const css = fs.readFileSync(path.join(__dirname, "app.css"), "utf8");
  assert.match(css, /\.exp-card-wrap \.exp-board-move-pending\s*\{[^}]*position:\s*absolute;/);
  assert.match(css, /\.exp-card-wrap \.exp-board-move-pending\s*\{[^}]*pointer-events:\s*none;/);
  assert.ok(css.includes('.exp-board-card[data-draggable="true"]'));
  assert.ok(css.includes("cursor: grab;"));
  gate.enter();
  gate.release();
  await settle();
  await settle();
  await settle();
  assert.equal(byClass(wrapper, "exp-board-move-pending").length, 0);
});

test("non-board row state picker uses shared workflow command with focus, status and undo", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/tasks" });
  await connect(harness);
  await settle();
  await settle();
  const doc = harness.doc;
  const view = doc.getElementById("view");
  assert.equal(harness.app.state.route.kind, "view");
  assert.equal(harness.app.state.workspace.layout, "list");
  const row = allElements(
    view,
    (element) => element.classList && element.classList.contains("node") && /Alpha/.test(element.getAttribute("aria-label") || "")
  )[0];
  assert.ok(row, "missing row for w1");
  await click(row);
  await settle();
  assert.equal(harness.app.state.selectedKey, "a.org\u00000");
  const revision = server.revisionOf("a.org");

  keydown(doc, view, "KeyS", { key: "s" });
  await settle();
  assert.ok(harness.app.state.structurePicker);
  assert.equal(harness.app.state.structurePicker.commandId, "node.set_workflow_state");
  const options = byClass(doc.getElementById("modal-root"), "exp-structure-option");
  assert.ok(options.some((option) => /OPEN \(current\)/.test(allText(option))));
  const work = options.find((option) => allText(option) === "WORK");
  assert.ok(work, "missing WORK option");
  await click(work);
  await settle();
  await settle();
  await settle();

  const preview = server.state.calls.filter((call) => call.method === "command.preview");
  assert.equal(preview.length, 1);
  assert.deepEqual(preview[0].params, {
    command: "node.set_workflow_state",
    params: {
      id: "w1",
      state: "WORK",
      expected_revisions: { "a.org": revision },
    },
  });
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_workflow_state").length, 1);
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_rank").length, 0);
  assert.equal(server.state.calls.filter((call) => call.method === "batch.apply").length, 0);
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "WORK");
  assert.equal(harness.app.state.selectedKey, "a.org\u00000");
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  assert.match(doc.activeElement.getAttribute("aria-label") || "", /Alpha/);
  assert.match(allText(doc.getElementById("toast-viewport")), /Undo/);
  assert.equal(harness.app.state.history.canUndo(), true);
  const feedback = doc.getElementById("lifecycle-feedback") || allElements(
    doc.getElementById("banner-region"),
    (element) => element.getAttribute && element.getAttribute("id") === "lifecycle-feedback"
  )[0];
  assert.ok(feedback);
  assert.match(allText(feedback), /Moved “Alpha” to WORK\./);

  keydown(doc, view, "KeyZ", { key: "z", metaKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "OPEN");
  assert.equal(harness.app.state.selectedKey, "a.org\u00000");
  assert.match(doc.getElementById("history-feedback").textContent, /Undid Set status\./);
});

test("board move failed refresh offers reload without success or automatic replay", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  await selectBoardCard(harness, "w1");
  const selectedBefore = harness.app.state.selectedKey;
  assert.equal(selectedBefore, "a.org\u00000");
  harness.client.failures.push({
    method: "view.query",
    code: -32602,
    message: "refresh rejected",
  });

  keydown(doc, doc.getElementById("view"), "KeyJ", { key: "J", shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_rank").length, 1);
  assert.equal(server.state.nodes.find((item) => item.id === "w1").rank, "D");
  assert.equal(harness.client.sent.filter((call) => call.method === "node.set_rank").length, 1);
  assert.equal(harness.app.state.selectedKey, selectedBefore);
  assert.equal(harness.app.state.stale, true);
  assert.equal(harness.app.state.connected, true);
  assert.equal(harness.app.state.lifecycleNoticeKind, "danger");
  assert.equal(
    doc.getElementById("lifecycle-feedback").textContent,
    "Move completed, but reloading the vault failed. Reconnect and reload before trying again."
  );
  assert.ok(
    doc.getElementById("stale").textContent.includes(
      "Move completed, but reloading the vault failed. Reconnect and reload before trying again."
    )
  );
  assert.equal(
    doc.getElementById("live-assertive").textContent,
    "Move completed, but reloading the vault failed. Reconnect and reload before trying again."
  );
  assert.equal(doc.getElementById("status").textContent, "Connected — reload failed");
  assert.equal(harness.app.state.history.canUndo(), true);
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w2", "w3", "o1"]);
  assert.equal(byClass(doc.getElementById("view"), "exp-board-move-pending").length, 0);
  assert.equal(doc.getElementById("lifecycle-feedback").textContent.includes("Moved"), false);

  await harness.app.checkConnection();
  await settle();
  assert.equal(harness.client.sent.filter((call) => call.method === "node.set_rank").length, 1);
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_rank").length, 1);

  await harness.app.reloadCurrentRoute();
  await settle();
  await settle();
  assert.equal(doc.getElementById("stale").hidden, true);
  assert.equal(doc.getElementById("status").textContent, "Connected");
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w2", "w1", "w3", "o1"]);
  assert.equal(harness.client.sent.filter((call) => call.method === "node.set_rank").length, 1);
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_rank").length, 1);
  assert.equal(harness.app.state.history.canUndo(), true);
});

test("workflow state change blocks duplicate submits during delayed apply and failed refresh offers reload", async () => {
  const server = createBoardServer();
  const gate = createGate("node.set_workflow_state", "before");
  const harness = setup(server, { pathname: "/tasks", gates: [gate] });
  await connect(harness);
  await settle();
  await settle();
  const doc = harness.doc;
  const view = doc.getElementById("view");
  const row = allElements(
    view,
    (element) =>
      element.classList &&
      element.classList.contains("node") &&
      /Alpha/.test(element.getAttribute("aria-label") || "")
  )[0];
  assert.ok(row, "missing row for w1");
  await click(row);
  await settle();
  const selectedBefore = harness.app.state.selectedKey;
  assert.equal(selectedBefore, "a.org\u00000");

  keydown(doc, view, "KeyS", { key: "s" });
  await settle();
  const work = byClass(doc.getElementById("modal-root"), "exp-structure-option").find(
    (option) => allText(option) === "WORK"
  );
  assert.ok(work);
  const choice = click(work);
  await gate.entered;
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.set_workflow_state"), 1);
  assert.equal(
    server.state.calls.filter((call) => call.method === "node.set_workflow_state").length,
    0
  );
  assert.equal(harness.app.state.lifecyclePending.saving, false);
  keydown(doc, view, "KeyS", { key: "s" });
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.set_workflow_state"), 1);
  harness.clock.advance(300);
  await settle();
  assert.equal(harness.app.state.lifecyclePending.saving, true);
  assert.equal(byClass(view, "exp-lifecycle-pending").length, 1);

  harness.client.failures.push({
    method: "view.query",
    code: -32602,
    message: "refresh rejected",
  });
  gate.release();
  await choice;
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "WORK");
  assert.equal(
    server.state.calls.filter((call) => call.method === "node.set_workflow_state").length,
    1
  );
  assert.equal(harness.app.state.selectedKey, selectedBefore);
  assert.equal(harness.app.state.stale, true);
  assert.equal(harness.app.state.connected, true);
  assert.equal(harness.app.state.lifecycleNoticeKind, "danger");
  assert.equal(
    harness.app.state.lifecycleNotice,
    "Status changed, but reloading the vault failed. Reconnect and reload before trying again."
  );
  assert.equal(
    doc.getElementById("live-assertive").textContent,
    "Status changed, but reloading the vault failed. Reconnect and reload before trying again."
  );
  assert.equal(doc.getElementById("status").textContent, "Connected — reload failed");
  assert.equal(harness.app.state.history.canUndo(), true);
  assert.equal(harness.app.state.lifecyclePending, null);

  await harness.app.checkConnection();
  await settle();
  assert.equal(
    harness.client.sent.filter((call) => call.method === "node.set_workflow_state").length,
    1
  );

  await harness.app.reloadCurrentRoute();
  await settle();
  await settle();
  assert.equal(doc.getElementById("stale").hidden, true);
  assert.equal(doc.getElementById("status").textContent, "Connected");
  assert.equal(harness.app.state.selectedKey, selectedBefore);
  assert.equal(
    harness.client.sent.filter((call) => call.method === "node.set_workflow_state").length,
    1
  );
  assert.equal(
    server.state.calls.filter((call) => call.method === "node.set_workflow_state").length,
    1
  );
});

test("workflow state change dropped response never retries automatically and reuses its retry key on explicit resubmit", async () => {
  const server = createBoardServer();
  const harness = setup(server, {
    pathname: "/tasks",
    failures: [
      { method: "node.set_workflow_state", transport: true, message: "connection lost" },
    ],
  });
  await connect(harness);
  await settle();
  await settle();
  const doc = harness.doc;
  const view = doc.getElementById("view");
  const row = allElements(
    view,
    (element) =>
      element.classList &&
      element.classList.contains("node") &&
      /Alpha/.test(element.getAttribute("aria-label") || "")
  )[0];
  assert.ok(row, "missing row for w1");
  await click(row);
  await settle();
  const selectedBefore = harness.app.state.selectedKey;

  const submitWorkflowState = async () => {
    keydown(doc, view, "KeyS", { key: "s" });
    await settle();
    const option = byClass(doc.getElementById("modal-root"), "exp-structure-option").find(
      (candidate) => allText(candidate) === "WORK"
    );
    assert.ok(option, "missing WORK option");
    await click(option);
    await settle();
    await settle();
    await settle();
  };

  await submitWorkflowState();
  assert.equal(harness.client.sent.filter((call) => call.method === "node.set_workflow_state").length, 1);
  assert.equal(harness.client.sent.filter((call) => call.method === "command.preview").length, 1);
  assert.equal(
    server.state.calls.filter((call) => call.method === "node.set_workflow_state").length,
    0
  );
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "OPEN");
  assert.equal(harness.app.state.stale, true);
  assert.equal(harness.app.state.connected, false);
  assert.equal(doc.getElementById("status").textContent, "Disconnected: network error");
  assert.equal(
    doc.getElementById("live-assertive").textContent,
    "We couldn’t confirm the status change. Check the file before trying again."
  );
  assert.equal(harness.app.state.selectedKey, selectedBefore);
  const firstRetryKey = harness.client.sent.find(
    (call) => call.method === "node.set_workflow_state"
  ).params.retry_key;

  await harness.app.reloadCurrentRoute();
  await settle();
  await settle();
  assert.equal(doc.getElementById("stale").hidden, true);
  assert.equal(doc.getElementById("status").textContent, "Connected");
  assert.equal(harness.app.state.selectedKey, selectedBefore);
  assert.equal(harness.client.sent.filter((call) => call.method === "node.set_workflow_state").length, 1);
  assert.equal(
    server.state.calls.filter((call) => call.method === "node.set_workflow_state").length,
    0
  );

  await submitWorkflowState();
  const applyCalls = harness.client.sent.filter(
    (call) => call.method === "node.set_workflow_state"
  );
  assert.equal(applyCalls.length, 2);
  assert.equal(applyCalls[0].params.retry_key, firstRetryKey);
  assert.equal(applyCalls[1].params.retry_key, firstRetryKey);
  assert.equal(
    server.state.calls.filter((call) => call.method === "node.set_workflow_state").length,
    1
  );
  assert.equal(server.state.nodes.find((item) => item.id === "w1").keyword, "WORK");
  assert.equal(doc.getElementById("stale").hidden, true);
  assert.match(harness.app.state.lifecycleNotice, /Moved “Alpha” to WORK\./);
  assert.equal(harness.app.state.selectedKey, selectedBefore);
  assert.equal(harness.app.state.history.canUndo(), true);
});

test("disposing during an active drag or pending touch long-press cancels timers and document drag listeners", async () => {
  const server = createBoardServer();
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  const source = boardCardFor(doc, "w1");
  const card = boardCardButton(doc, "w1");
  source.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  card.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  const wrapper5 = boardCardFor(doc, "w5");
  wrapper5.getBoundingClientRect = () => ({ top: 180, left: 0, width: 240, height: 80 });
  doc.elementFromPoint = () => wrapper5;
  fire(card, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 71 });
  fire(wrapper5, "pointermove", { clientX: 20, clientY: 260 });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), "true");
  assert.ok(harness.app.state.drag);
  const sentBeforeDispose = harness.client.sent.length;
  const callsBeforeDispose = server.state.calls.length;
  harness.app.dispose();
  assert.equal(harness.app.state.drag, null);
  assert.equal(harness.app.state.dragPending, null);
  assert.equal(source.getAttribute("data-dragging"), null);
  fire(doc.body, "pointermove", { clientX: 20, clientY: 260 });
  fire(doc.body, "pointerup", { clientX: 20, clientY: 260 });
  await settle();
  assert.equal(harness.client.sent.length, sentBeforeDispose);
  assert.equal(server.state.calls.length, callsBeforeDispose);

  const touchServer = createBoardServer();
  const touchHarness = setup(touchServer, { pathname: "/board" });
  await openBoard(touchHarness);
  const touchDoc = touchHarness.doc;
  const touchSource = boardCardFor(touchDoc, "w1");
  const touchCard = boardCardButton(touchDoc, "w1");
  fire(touchCard, "pointerdown", {
    button: 0,
    clientX: 0,
    clientY: 0,
    pointerId: 72,
    pointerType: "touch",
  });
  assert.equal(touchHarness.clock.pending(), 1);
  assert.ok(touchHarness.app.state.dragPending);
  const touchSent = touchHarness.client.sent.length;
  touchHarness.app.dispose();
  assert.equal(touchHarness.app.state.dragPending, null);
  assert.equal(touchHarness.clock.pending(), 0);
  assert.equal(touchSource.getAttribute("data-dragging"), null);
  touchHarness.clock.advance(300);
  fire(touchDoc.body, "pointerup", { clientX: 0, clientY: 0, pointerType: "touch" });
  await settle();
  assert.equal(touchHarness.client.sent.length, touchSent);
  assert.equal(touchHarness.app.state.drag, null);
});

test("Solid board owns the view host, keys same-title cards by ID and reuses card DOM on refresh", async () => {
  const server = createBoardServer();
  server.state.nodes.find((item) => item.id === "w1").title = "Same title";
  server.state.nodes.find((item) => item.id === "w2").title = "Same title";
  const harness = setup(server, { pathname: "/board" });
  await openBoard(harness);
  const doc = harness.doc;
  const view = doc.getElementById("view");
  assert.equal(
    doc.querySelector("[data-legacy-view-host], [data-legacy-modal], .exp-legacy-host, [data-selection-toolbar-host]"),
    null,
    "board renders without legacy hosts or modal markers"
  );
  const board = view.querySelector(".exp-board");
  assert.ok(board);
  assert.equal(board.parentNode, view, "board is owned by the Solid workspace view");

  const wrapperA = boardCardFor(doc, "w1");
  const wrapperB = boardCardFor(doc, "w2");
  assert.ok(wrapperA && wrapperB && wrapperA !== wrapperB);
  const buttonA = boardCardButton(doc, "w1");
  const buttonB = boardCardButton(doc, "w2");
  assert.equal(buttonA.getAttribute("aria-label").startsWith("Same title"), true);
  assert.equal(buttonB.getAttribute("aria-label").startsWith("Same title"), true);

  await click(buttonA);
  await settle();
  assert.equal(harness.app.state.selectedKey, "a.org\u00000");
  assert.equal(buttonA.getAttribute("data-state"), "peek-current");

  const reloaded = await harness.app.reloadCurrentRoute();
  await settle();
  await settle();
  assert.equal(reloaded, true);
  assert.equal(boardCardFor(doc, "w1"), wrapperA, "selected card wrapper keeps its DOM node");
  assert.equal(boardCardButton(doc, "w1"), buttonA, "selected card button keeps its DOM node");
  assert.equal(boardCardFor(doc, "w2"), wrapperB, "same-title sibling keeps its distinct DOM node");
  assert.equal(harness.app.state.selectedKey, "a.org\u00000");
  assert.equal(boardCardButton(doc, "w1").getAttribute("data-state"), "peek-current");
});

test("snapshot board drag updates and cancels through the fallback model, and drop shows snapshot pending until refresh", async () => {
  const node = (overrides) =>
    makeNode({
      path: "a.org",
      line: 2,
      byte_start: 0,
      byte_end: 10,
      level: 1,
      id: "w1",
      title: "Alpha",
      kind: "task",
      keyword: "OPEN",
      is_terminal: false,
      priority: null,
      exp_key: "W-1",
      rank: "A",
      energy: null,
      scheduled: null,
      deadline: null,
      closed: null,
      tags: [],
      archived: false,
      epic: "",
      ...overrides,
    });
  const snapshot = makeSnapshot({
    vault: "BoardVault",
    snapshotRevision: "snap-1",
    today: "2026-12-27",
    editing: true,
    path: "a.org",
    files: [
      {
        path: "a.org",
        revision: "file-rev-1",
        active_states: ["OPEN", "WORK"],
        terminal_states: ["SHIPPED"],
        workflow_supported: true,
      },
    ],
    nodes: [
      node({ id: "w1", exp_key: "W-1", title: "Alpha", rank: "A", line: 2, byte_start: 0 }),
      node({ id: "w2", exp_key: "W-2", title: "Beta", rank: "C", line: 6, byte_start: 100 }),
      node({ id: "w3", exp_key: "W-3", title: "Gamma", keyword: "WORK", rank: "M", line: 10, byte_start: 200 }),
    ],
    views: [
      {
        id: "board",
        label: "Board",
        query: "kind:task archived:false",
        layout: "board",
        sections: [
          { label: "OPEN", items: [0, 1] },
          { label: "WORK", items: [2] },
          { label: "SHIPPED", items: [] },
        ],
      },
    ],
  });
  const gate = createGate("node.set_rank", "before");
  const server = createMockServer(snapshot, {
    capabilities: {
      vault: "BoardVault",
      vault_id: "vault-board",
      editing: true,
      methods: [
        "system.capabilities",
        "vault.snapshot",
        "diagnostics.list",
        "mutations.retry_scope",
        "node.edit_title",
        "command.preview",
        "node.set_rank",
        "node.set_workflow_state",
      ],
    },
    commands: ["node.edit_title", "node.set_rank", "node.set_workflow_state"],
    retryScope: "scope-board",
    handlers: {
      "command.preview": (request, sharedState) => {
        const params = request.params || {};
        if (params.command !== "node.set_rank") {
          return rpcError(-32602, "unexpected preview command");
        }
        const body = params.params || {};
        if (body.expected_revisions?.["a.org"] !== "file-rev-1") {
          return rpcError(-32003, "files changed externally: a.org");
        }
        return rpcResponse(
          makeCommandPreview(
            "node.set_rank",
            [
              {
                path: "a.org",
                revision: "file-rev-1",
                after_revision: "file-rev-2",
                changed: true,
                hunks: [],
              },
            ],
            { id: body.id }
          )
        );
      },
      "node.set_rank": (request, sharedState) => {
        const params = request.params || {};
        if (params.retry_scope !== "scope-board" || !params.retry_key) {
          return rpcError(-32604, "retry envelope missing");
        }
        if (params.expected_revisions?.["a.org"] !== "file-rev-1") {
          return rpcError(-32003, "files changed externally: a.org");
        }
        const target = sharedState.snapshot.nodes.find((entry) => entry.id === params.id);
        if (!target) return rpcError(-32602, "unknown node");
        target.rank = params.rank;
        const openSection = sharedState.snapshot.views[0].sections[0];
        openSection.items = openSection.items.slice().sort((left, right) => {
          const leftRank = String(sharedState.snapshot.nodes[left].rank || "");
          const rightRank = String(sharedState.snapshot.nodes[right].rank || "");
          return leftRank < rightRank ? -1 : leftRank > rightRank ? 1 : left - right;
        });
        sharedState.snapshot.snapshot_revision = "snap-2";
        sharedState.snapshot.files[0].revision = "file-rev-2";
        sharedState.writes += 1;
        return rpcResponse({
          changed: true,
          id: target.id,
          path: target.path,
          rank: params.rank,
          revision: "file-rev-2",
          files: [
            {
              path: "a.org",
              before_revision: "file-rev-1",
              after_revision: "file-rev-2",
              changed: true,
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: null,
        });
      },
    },
  });
  const harness = setup(server, { pathname: "/board", gates: [gate] });
  await openBoard(harness);
  const doc = harness.doc;
  assert.equal(harness.app.state.mode, "fallback");
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w1", "w2"]);
  assert.deepEqual(boardColumnIds(doc, "WORK"), ["w3"]);
  assert.equal(boardCardButton(doc, "w1").getAttribute("data-draggable"), "true");

  const source = boardCardFor(doc, "w1");
  const card = boardCardButton(doc, "w1");
  source.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  card.getBoundingClientRect = () => ({ top: 0, left: 0, width: 240, height: 80 });
  const work = boardColumn(doc, "WORK");
  const callsBeforeCancel = server.state.calls.length;
  doc.elementFromPoint = () => work;
  fire(card, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 81 });
  fire(work, "pointermove", { clientX: 20, clientY: 120 });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), "true");
  assert.equal(work.getAttribute("data-drop-target"), "true");
  const indicator = byClass(work, "exp-drop-indicator")[0];
  assert.equal(indicator.hidden, false);
  keydown(doc, doc.getElementById("view"), "Escape", { key: "Escape" });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), null);
  assert.equal(work.getAttribute("data-drop-target"), null);
  assert.equal(indicator.hidden, true);
  assert.equal(doc.activeElement, card);
  assert.equal(
    server.state.calls
      .slice(callsBeforeCancel)
      .filter((call) => call.method === "command.preview" || call.method === "node.set_rank").length,
    0
  );

  const wrapper2 = boardCardFor(doc, "w2");
  wrapper2.getBoundingClientRect = () => ({ top: 100, left: 0, width: 240, height: 80 });
  doc.elementFromPoint = () => wrapper2;
  fire(card, "pointerdown", { button: 0, clientX: 0, clientY: 0, pointerId: 82 });
  fire(wrapper2, "pointermove", { clientX: 20, clientY: 190 });
  await settle();
  assert.equal(source.getAttribute("data-dragging"), "true");
  assert.equal(boardColumn(doc, "OPEN").getAttribute("data-drop-target"), "true");
  fire(wrapper2, "pointerup", { clientX: 20, clientY: 190 });
  await gate.entered;
  await settle();
  const pendingWrapper = boardCardFor(doc, "w1");
  assert.equal(pendingWrapper.getAttribute("data-pending"), "true");
  assert.equal(pendingWrapper.getAttribute("aria-busy"), "true");
  const pendingLabel = byClass(pendingWrapper, "exp-board-move-pending")[0];
  assert.ok(pendingLabel);
  assert.match(allText(pendingLabel), /Moving…/);
  assert.equal(server.state.calls.filter((call) => call.method === "node.set_rank").length, 0);
  gate.release();
  await settle();
  await settle();
  await settle();
  assert.deepEqual(boardColumnIds(doc, "OPEN"), ["w2", "w1"]);
  assert.equal(byClass(doc.getElementById("view"), "exp-board-move-pending").length, 0);
  assert.equal(boardCardFor(doc, "w1").getAttribute("data-pending"), "false");
  assert.equal(server.state.snapshot.nodes.find((entry) => entry.id === "w1").rank !== "A", true);
});
