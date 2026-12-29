"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { test } = require("./test-helpers/test.js");
const {
  allElements,
  allText,
  byClass,
  click,
  configureWindow,
  createDocument,
  fire,
  press,
  settle,
} = require("./test-helpers/dom.js");

const { createApp } = require("./test-helpers/client.js");
const Bulk = require("./bulk.js");
const Commands = require("./commands.js");

const {
  clone,
  createGate,
  createGatedClient,
  createMockServer,
  makeFileRecord,
  makeNode,
  makeSnapshot,
  rpcError,
  rpcResponse,
} = require("./test-helpers/rpc.js");

function keydown(doc, target, code, extras = {}) {
  return press(target, code, extras);
}

// Fixture vault with line-oriented Org blocks for exact preview/receipts tests.
function hashRevision(text) {
  return `${crypto.createHash("sha256").update(text).digest("hex")} (${Buffer.byteLength(text)} bytes)`;
}

function makeOrgServer(options = {}) {
  const settings = options || {};
  const customHandlers = settings.handlers || {};
  const scope = "scope-bulk";
  const fixture = {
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
    showArchived: Boolean(settings.showArchived),
    previews: [],
    batches: [],
    mutations: [],
    ledger: new Map(),
    undo: [],
    redo: [],
    pageRevisionMismatch: Boolean(settings.pageRevisionMismatch),
    failBatchOnce: Boolean(settings.failBatchOnce),
    failBatchCode: settings.failBatchCode || -32602,
    failBatchMessage: settings.failBatchMessage || "forced batch failure",
    failReloadAfterBatch: Boolean(settings.failReloadAfterBatch),
    failViewOnce: false,
    docs: new Map(),
    revisionCounter: 1,
  };
  let state = fixture;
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
  if (settings.extraDocs && typeof settings.extraDocs === "object") {
    for (const [path, items] of Object.entries(settings.extraDocs)) {
      addDoc(path, items);
    }
  }
  function renderBlock(item) {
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
      nodes.push(
        makeNode({
          path,
          line,
          byte_start: start,
          byte_end: end,
          id: item.id,
          parent_id: item.parent_id,
          title: item.title,
          keyword: item.keyword,
          is_terminal: ["DONE", "CANCELLED"].includes(item.keyword),
          priority: item.priority,
          exp_key: null,
          energy: item.energy || null,
          scheduled: item.scheduled || null,
          deadline: item.deadline || null,
          tags: item.tags.slice(),
          archived: item.tags.includes("ARCHIVE"),
          epic: "Work",
        })
      );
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
      return makeFileRecord(path, render.revision, {
        active_states: ["TODO", "NEXT", "ACTIVE", "WAITING"],
      });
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
  function validateExpected(params, baseMap) {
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
    const validated = validateExpected(params, baseMap);
    if (validated) {
      const conflict = /changed|removed/.test(validated);
      return { error: { code: conflict ? -32003 : -32602, message: validated } };
    }
    const found = findNode(params.id);
    if (!found) return { error: { code: -32602, message: "node ID not found in vault" } };
    const before = found.render;
    const item = found.item;
    let changed = false;
    switch (method) {
      case "node.set_priority": {
        const raw = { high: "A", medium: "B", low: "C" }[params.priority];
        if (!raw) return { error: { code: -32602, message: "priority must be high, medium or low" } };
        changed = item.priority !== raw;
        item.priority = raw;
        break;
      }
      case "node.set_workflow_state": {
        if (!params.state || params.state === "INVALID") {
          return { error: { code: -32602, message: `invalid workflow state ${JSON.stringify(params.state)}` } };
        }
        changed = item.keyword !== params.state;
        item.keyword = params.state;
        break;
      }
      case "node.set_tags": {
        if (!Array.isArray(params.tags)) return { error: { code: -32602, message: "tags must be an array" } };
        changed = JSON.stringify(item.tags.filter((tag) => tag !== "ARCHIVE")) !== JSON.stringify(params.tags);
        item.tags = params.tags.slice();
        break;
      }
      case "node.set_scheduled":
      case "node.set_deadline": {
        const field = method === "node.set_scheduled" ? "scheduled" : "deadline";
        changed = item[field] !== params.timestamp;
        item[field] = params.timestamp;
        break;
      }
      case "node.set_effort": {
        if (!/^\d+:\d{2}$/.test(params.effort || "")) {
          return { error: { code: -32602, message: "effort must use H:MM" } };
        }
        changed = item.effort !== params.effort;
        item.effort = params.effort;
        break;
      }
      case "node.set_energy": {
        if (!["low", "medium", "high"].includes(params.energy)) {
          return { error: { code: -32602, message: "energy must be low, medium or high" } };
        }
        changed = item.energy !== params.energy;
        item.energy = params.energy;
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
    };
  }
  function previewCommand(method, params) {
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
          hunks: outcome.changed ? makeHunk(outcome.hunkBefore, outcome.hunkAfter) : [],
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
  function validateEnvelope(params) {
    if (!params || params.retry_scope !== state.scope) {
      return { error: { code: -32004, message: "retry scope does not match" } };
    }
    if (typeof params.retry_key !== "string" || !params.retry_key) {
      return { error: { code: -32602, message: "retry_key is required" } };
    }
    return null;
  }
  function editItems(patches) {
    const beforeFiles = filesList();
    const beforeSnapshot = docsSnapshot();
    for (const [id, patch] of Object.entries(patches)) {
      const found = findNode(id);
      if (!found) throw new Error(`missing ${id}`);
      if (patch.delete === true) {
        found.doc.items = found.doc.items.filter((candidate) => candidate.id !== id);
        continue;
      }
      Object.assign(found.item, patch);
    }
    const afterFiles = filesList();
    const files = afterFiles
      .map((after) => {
        const before = beforeFiles.find((file) => file.path === after.path);
        if (!before || before.revision === after.revision) return null;
        return {
          path: after.path,
          before_revision: before.revision,
          after_revision: after.revision,
        };
      })
      .filter(Boolean);
    let undoToken = null;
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
    return { undoToken, files };
  }
  function batchResponse(request, result) {
    const params = request.params || {};
    const envelope = validateEnvelope(params);
    if (envelope) return rpcError(envelope.error.code, envelope.error.message);
    const items = Array.isArray(params.items) ? params.items : [];
    if (items.length < 1 || items.length > 64) {
      return rpcError(-32602, "batch.apply requires 1 to 64 items");
    }
    state.batches.push(clone(params));
    state.mutations.push({ method: "batch.apply", params: clone(params) });
    const fingerprint = JSON.stringify(params.items);
    const prior = state.ledger.get(params.retry_key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        return rpcError(-32004, "retry key already used for a different request");
      }
      if (prior.error) {
        return rpcError(prior.error.code, prior.error.message, prior.error.data);
      }
      return rpcResponse(clone(prior.result));
    }
    state.ledger.set(params.retry_key, { fingerprint, result });
    if (state.failReloadAfterBatch && result.changed) {
      state.failReloadAfterBatch = false;
      state.failViewOnce = true;
    }
    return rpcResponse(result);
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
    const sourceNodes = params.view
      ? all
      : all.filter((node) => {
          const query = String(params.query || "");
          if (query.includes("state:INBOX") && node.keyword !== "INBOX") return false;
          if (!state.showArchived && query.includes("archived:false") && node.archived) return false;
          const match = /"([^"]+)"/.exec(query);
          if (match && !node.title.includes(match[1])) return false;
          return true;
        });
    filtered.push(...sourceNodes);
    const total = filtered.length;
    const limit = Number(params.limit) || state.pageSize;
    let offset = 0;
    if (params.cursor) offset = Number(String(params.cursor).replace(/^cursor-/, "")) || 0;
    else if (params.offset) offset = Number(params.offset) || 0;
    const page = filtered.slice(offset, offset + limit);
    const hasMore = offset + page.length < total;
    let snapshotRevision = `snap-${filesList()
      .map((file) => file.revision)
      .join("|")}`;
    if (params.cursor && state.pageRevisionMismatch) {
      snapshotRevision = `${snapshotRevision}-changed`;
    }
    const base = {
      view: params.view || null,
      label: params.view === "list" || (!params.view && !params.query) ? "List" : "Tasks",
      layout: "list",
      query: params.query || "kind:task archived:false",
      today: "2026-12-27",
      known_revision: snapshotRevision,
      snapshot_revision: snapshotRevision,
      files: filesList(),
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

  const snapshot = makeSnapshot({
    vault: "BulkVault",
    snapshotRevision: "snap-initial",
    today: "2026-12-27",
    editing: state.editing,
    files: Array.from(state.docs.keys()).map((path) => ({
      path,
      revision: renderDoc(path).revision,
    })),
    nodes: allNodes(),
    views: [
      {
        id: "list",
        label: "List",
        query: "kind:task archived:false",
        layout: "list",
        sections: [{ label: null, items: allNodes().map((_, index) => index) }],
      },
    ],
  });
  const server = createMockServer(snapshot, {
    vaultId: "vault-bulk-1",
    retryScope: scope,
    commands: state.methods.slice(),
    capabilities: () => ({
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
    }),
    handlers: {
      ...customHandlers,
      "diagnostics.list": () =>
        rpcResponse({ vault: "BulkVault", coordination_checked: true, count: 0, diagnostics: [] }),
      "changes.poll": () =>
        rpcResponse({ stream: "s", cursor: 1, events: [], has_more: false }),
      "view.query": (request) => {
        if (state.failViewOnce) {
          state.failViewOnce = false;
          return rpcError(-32006, "service unavailable during forced reload");
        }
        const result = viewResponse(request.params || {});
        if (result.error) return rpcError(result.error.code, result.error.message);
        return rpcResponse(result.result);
      },
      "command.preview": (request) => {
        if (!state.editing || !state.methods.includes("command.preview")) {
          return rpcError(-32601, "method not found");
        }
        const params = request.params || {};
        const body = params.params || {};
        if (
          Object.prototype.hasOwnProperty.call(body, "retry_key") ||
          Object.prototype.hasOwnProperty.call(body, "retry_scope")
        ) {
          return rpcError(-32602, "preview must not contain a retry envelope");
        }
        state.previews.push(clone(params));
        const outcome = previewCommand(params.command, body);
        if (outcome.error) return rpcError(outcome.error.code, outcome.error.message);
        return rpcResponse(outcome.preview);
      },
      "batch.apply": (request, state) => {
        if (state.failBatchOnce) {
          state.failBatchOnce = false;
          return rpcError(state.failBatchCode, state.failBatchMessage);
        }
        if (typeof customHandlers["batch.apply"] !== "function") {
          return rpcError(-32602, "batch.apply handler is not scripted");
        }
        return customHandlers["batch.apply"](request, state);
      },
      "history.undo": (request) => {
        if (!state.methods.includes("history.undo")) return rpcError(-32601, "method not found");
        const outcome = historyStep(true, request.params || {});
        if (outcome.error) return rpcError(outcome.error.code, outcome.error.message, outcome.error.data);
        return rpcResponse(outcome.result);
      },
      "history.redo": (request) => {
        if (!state.methods.includes("history.redo")) return rpcError(-32601, "method not found");
        const outcome = historyStep(false, request.params || {});
        if (outcome.error) return rpcError(outcome.error.code, outcome.error.message, outcome.error.data);
        return rpcResponse(outcome.result);
      },
    },
  });
  state = server.state;
  Object.assign(state, fixture);
  state.editItems = editItems;
  state.batchResponse = batchResponse;
  server.files = filesList;
  server.revision = revisionForPath;
  server.text = (path) => {
    const render = renderDoc(path);
    return render ? render.text : "";
  };
  server.nodes = allNodes;
  server.externalSetTitle = (id, title) => {
    const found = findNode(id);
    if (!found) throw new Error(`missing ${id}`);
    found.item.title = title;
    return revisionForPath(found.path);
  };
  return server;
}

async function setup(options = {}) {
  const doc = createDocument(options.path || "/tasks");
  const win = configureWindow(doc, { ...options, retryPrefix: "uuid" });
  const server = makeOrgServer({
    ...(options.server || {}),
    ...(options.handlers ? { handlers: options.handlers } : {}),
  });
  const client = createGatedClient(server, {
    gates: options.gates || [],
    failures: options.failures || [],
  });
  const app = createApp({
    document: doc,
    window: win,
    fetch: client.fetch,
    schedule: () => ({ cancel() {} }),
    now: () => new Date(2026, 11, 27, 12, 0, 0),
    setTimeout: options.setTimeout || (() => 0),
    clearTimeout: options.clearTimeout || (() => {}),
  });
  doc.getElementById("token").value = "secret-token";
  await click(doc.getElementById("connect"));
  await settle();
  return { doc, win, server, app, client };
}

function callsOf(server, method) {
  return server.state.calls.filter((call) => call.method === method);
}
function selectionToolbar(doc) {
  return doc.getElementById("selection-toolbar") || null;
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
  return doc.getElementById("modal-root");
}
function modalButton(doc, id) {
  const root = modal(doc);
  return allElements(root, (node) => node.id === id)[0] || null;
}
function rowFor(doc, id) {
  const rows = allElements(
    doc.getElementById("view"),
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
  return click(box, Object.keys(event).length ? event : undefined);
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
  await click(priorityAction);
  await settle();
  assert.ok(modal(doc).children.length > 0);
  assert.equal(app.state.bulkDialog.phase, "pick");
  assert.match(allText(modal(doc)), /Set priority for 2 tasks/);
  assert.match(allText(modal(doc)), /Mixed/);
  await click(modalButton(doc, "bulk-cancel"));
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
  const input = doc.getElementById("palette-input");
  input.value = "Set priority for selection";
  fire(input, "input");
  const paletteText = allText(doc.getElementById("palette-listbox"));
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
  const context = fire(rowThree.querySelector(".node"), "contextmenu", { button: 2 });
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
  fire(rowFor(doc, "task-one").querySelector(".node"), "contextmenu", { button: 2 });
  await settle();
  assert.deepEqual(app.state.selectedKeys, ["task-one", "task-two"]);
  assert.match(allText(host), /2 selected tasks/);
  assert.equal(doc.activeElement && doc.activeElement.getAttribute("role"), "menuitem");
  keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.state.contextMenu, null);
  assert.equal(host.hidden, true);

  // Shift+F10 opens the same menu from keyboard focus.
  const first = rowFor(doc, "task-one").querySelector(".node");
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
  const { doc, server, app } = await setup({
    handlers: {
      "batch.apply": (request, state) => {
        if (request.params.items[0].method === "node.set_priority") {
          const applied = state.editItems({
            "task-one": { priority: "C" },
            "task-two": { priority: "C" },
          });
          const file = applied.files[0];
          return state.batchResponse(request, {
            changed: true,
            stopped: false,
            results: [
              {
                index: 0,
                method: "node.set_priority",
                status: "applied",
                changed: true,
                result: {
                  changed: true,
                  id: "task-one",
                  path: "work.org",
                  revision: file.after_revision,
                  files: [
                    {
                      path: "work.org",
                      before_revision: file.before_revision,
                      after_revision: file.after_revision,
                      changed: true,
                    },
                  ],
                },
              },
              {
                index: 1,
                method: "node.set_priority",
                status: "applied",
                changed: true,
                result: {
                  changed: true,
                  id: "task-two",
                  path: "work.org",
                  revision: file.after_revision,
                  files: [
                    {
                      path: "work.org",
                      before_revision: file.before_revision,
                      after_revision: file.after_revision,
                      changed: true,
                    },
                  ],
                },
              },
            ],
            actor: "shared-rpc-credential",
            actor_label: request.params.actor_label,
            undo_token: applied.undoToken,
          });
        }
        const applied = state.editItems({
          "task-two": { keyword: "DONE" },
          "task-three": { keyword: "DONE" },
        });
        const file = applied.files[0];
        return state.batchResponse(request, {
          changed: true,
          stopped: false,
          results: [
            {
              index: 0,
              method: "node.set_workflow_state",
              status: "applied",
              changed: true,
              result: {
                changed: true,
                id: "task-two",
                path: "work.org",
                revision: file.after_revision,
                files: [
                  {
                    path: "work.org",
                    before_revision: file.before_revision,
                    after_revision: file.after_revision,
                    changed: true,
                  },
                ],
              },
            },
            {
              index: 1,
              method: "node.set_workflow_state",
              status: "applied",
              changed: true,
              result: {
                changed: true,
                id: "task-three",
                path: "work.org",
                revision: file.after_revision,
                files: [
                  {
                    path: "work.org",
                    before_revision: file.before_revision,
                    after_revision: file.after_revision,
                    changed: true,
                  },
                ],
              },
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: request.params.actor_label,
          undo_token: applied.undoToken,
        });
      },
    },
  });
  await selectRow(doc, "task-one");
  await selectRow(doc, "task-two");
  const beforeFile = server.text("work.org");
  const beforeRevision = server.revision("work.org");

  await click(selectionAction(doc, "bulk.setPriority"));
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  assert.ok(select);
  select.value = "low";
  fire(select, "change");
  await click(modalButton(doc, "bulk-preview-submit"));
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
  assert.match(previewText, /multi-item file preview/);
  assert.equal(app.state.bulkDialog.preview.files[0].after_revision, "");
  assert.equal(app.state.bulkDialog.preview.files[0].itemCount, 2);
  assert.equal(app.state.bulkDialog.preview.files[0].hunkCount, 2);
  assert.doesNotMatch(previewText, /→ predicted [0-9a-f]{64}/);

  await click(modalButton(doc, "bulk-apply"));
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
  assert.ok(doc.getElementById("toast-viewport").children.length > 0);
  assert.match(allText(doc.getElementById("toast-viewport")), /Set priority for 2 tasks/);
  const undoButton = modalButton(doc, "bulk-undo");
  assert.ok(undoButton);
  await click(undoButton);
  await settle();
  assert.equal(callsOf(server, "history.undo").length, 1);
  assert.equal(server.text("work.org"), beforeFile);
  assert.equal(server.revision("work.org"), beforeRevision);
  assert.ok(allText(doc.getElementById("history-feedback")).includes("Undid Set priority for 2 tasks."));
  const firstTarget = server.nodes().find((node) => node.id === "task-one");
  assert.equal(app.state.selectedKey, `${firstTarget.path}\u0000${firstTarget.byte_start}`);
  const restoredRow = rowFor(doc, "task-one");
  assert.equal(restoredRow.getAttribute("data-active"), "true");
  assert.equal(doc.activeElement, byClass(restoredRow, "node")[0]);
  assert.deepEqual(app.state.selectedKeys, []);

  // State preview and apply.
  await selectRow(doc, "task-two");
  await selectRow(doc, "task-three");
  await click(selectionAction(doc, "bulk.setStatus"));
  await settle();
  const stateSelect = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "status"
  )[0];
  assert.ok(stateSelect);
  stateSelect.value = "DONE";
  fire(stateSelect, "change");
  await click(modalButton(doc, "bulk-preview-submit"));
  await settle();
  const statePreviewText = allText(modal(doc));
  assert.match(statePreviewText, /-\* NEXT \[#B\] Beta task/);
  assert.match(statePreviewText, /\+\* DONE \[#B\] Beta task/);
  assert.equal(callsOf(server, "batch.apply").length, 1);
  await click(modalButton(doc, "bulk-apply"));
  await settle();
  assert.equal(callsOf(server, "batch.apply").length, 2);
  assert.match(server.text("work.org"), /\* DONE \[#B\] Beta task/);
  assert.match(server.text("work.org"), /\* DONE \[#C\] Gamma task/);
  assert.match(allText(modal(doc)), /2 applied/);
  await click(modalButton(doc, "bulk-close"));
  await settle();
  assert.equal(app.state.selectedKeys.length, 0);
});

test("archive and delete previews list targets, receipts and undo; oversized delete warns", async () => {
  const { doc, server, app } = await setup({
    handlers: {
      "batch.apply": (request, state) => {
        if (request.params.items[0].method === "node.archive") {
          const applied = state.editItems({ "task-one": { tags: ["ops", "ARCHIVE"] } });
          const file = applied.files[0];
          return state.batchResponse(request, {
            changed: true,
            stopped: false,
            results: [
              {
                index: 0,
                method: "node.archive",
                status: "applied",
                changed: true,
                result: {
                  changed: true,
                  id: "task-one",
                  path: "work.org",
                  revision: file.after_revision,
                  files: [
                    {
                      path: "work.org",
                      before_revision: file.before_revision,
                      after_revision: file.after_revision,
                      changed: true,
                    },
                  ],
                },
              },
            ],
            actor: "shared-rpc-credential",
            actor_label: request.params.actor_label,
            undo_token: applied.undoToken,
          });
        }
        const applied = state.editItems({ "task-two": { delete: true } });
        const file = applied.files[0];
        return state.batchResponse(request, {
          changed: true,
          stopped: false,
          results: [
            {
              index: 0,
              method: "node.delete",
              status: "applied",
              changed: true,
              result: {
                changed: true,
                id: "task-two",
                path: "work.org",
                revision: file.after_revision,
                files: [
                  {
                    path: "work.org",
                    before_revision: file.before_revision,
                    after_revision: file.after_revision,
                    changed: true,
                  },
                ],
              },
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: request.params.actor_label,
          undo_token: applied.undoToken,
        });
      },
    },
  });
  const before = server.text("work.org");
  await selectRow(doc, "task-one");
  await click(selectionAction(doc, "bulk.archive"));
  await settle();
  assert.equal(app.state.bulkDialog.phase, "preview");
  const archiveText = allText(modal(doc));
  assert.match(archiveText, /work\.org/);
  assert.match(archiveText, /Alpha task/);
  assert.match(archiveText, /\+\* TODO \[#A\] Alpha task :ops:ARCHIVE:/);
  assert.equal(server.state.batches.length, 0);
  await click(modalButton(doc, "bulk-apply"));
  await settle();
  assert.match(server.text("work.org"), /:ops:ARCHIVE:/);
  assert.match(allText(modal(doc)), /1 applied/);
  await click(modalButton(doc, "bulk-undo"));
  await settle();
  assert.equal(server.text("work.org"), before);

  // Delete preview shows exact removal and undo restores exact bytes.
  await selectRow(doc, "task-two");
  await click(selectionAction(doc, "bulk.delete"));
  await settle();
  const deleteText = allText(modal(doc));
  assert.match(deleteText, /Beta task/);
  assert.match(deleteText, /-\* NEXT \[#B\] Beta task/);
  assert.equal(server.state.batches.length, 1);
  await click(modalButton(doc, "bulk-apply"));
  await settle();
  assert.equal(server.text("work.org").includes("Beta task"), false);
  assert.match(allText(modal(doc)), /1 applied/);
  await click(modalButton(doc, "bulk-undo"));
  await settle();
  assert.equal(server.text("work.org"), before);

  // A delete too large to record warns visibly and is non-undoable.
  const evict = await setup({
    server: { historyBytes: 80 },
    handlers: {
      "batch.apply": (request, state) => {
        const applied = state.editItems({ "task-two": { delete: true } });
        const file = applied.files[0];
        return state.batchResponse(request, {
          changed: true,
          stopped: false,
          results: [
            {
              index: 0,
              method: "node.delete",
              status: "applied",
              changed: true,
              result: {
                changed: true,
                id: "task-two",
                path: "work.org",
                revision: file.after_revision,
                files: [
                  {
                    path: "work.org",
                    before_revision: file.before_revision,
                    after_revision: file.after_revision,
                    changed: true,
                  },
                ],
              },
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: request.params.actor_label,
          undo_token: applied.undoToken,
        });
      },
    },
  });
  await selectRow(evict.doc, "task-two");
  await click(selectionAction(evict.doc, "bulk.delete"));
  await settle();
  await click(modalButton(evict.doc, "bulk-apply"));
  await settle();
  assert.equal(evict.server.text("work.org").includes("Beta task"), false);
  assert.match(allText(modal(evict.doc)), /1 applied/);
  assert.match(
    allText(evict.doc.getElementById("history-feedback")),
    /deleted item can no longer be undone/
  );
  assert.equal(modalButton(evict.doc, "bulk-undo"), null);
  await click(modalButton(evict.doc, "bulk-close"));
  await settle();
  assert.equal(evict.app.state.selectedKeys.length, 0);
  assert.equal(app.state.selectedKeys.length, 0);
});

test("delete parent with children and archive already-archived node refuse with zero writes", async () => {
  const deleteParent = await setup();
  deleteParent.server.state.docs.get("work.org").items.push({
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
  await deleteParent.app.reloadCurrentRoute();
  await settle();
  await selectRow(deleteParent.doc, "task-one");
  const beforeDelete = deleteParent.server.text("work.org");
  await click(selectionAction(deleteParent.doc, "bulk.delete"));
  await settle();
  const deletePreview = allText(modal(deleteParent.doc));
  assert.match(deletePreview, /refused/i);
  assert.match(deletePreview, /child/i);
  const deleteApply = modalButton(deleteParent.doc, "bulk-apply");
  assert.equal(deleteApply.disabled, true);
  assert.match(deleteApply.getAttribute("title"), /refused/i);
  assert.equal(deleteParent.server.state.batches.length, 0);
  assert.equal(callsOf(deleteParent.server, "batch.apply").length, 0);
  assert.equal(deleteParent.server.text("work.org"), beforeDelete);

  const archived = await setup({ server: { showArchived: true } });
  archived.server.state.docs.get("work.org").items.find((item) => item.id === "task-one").tags.push("ARCHIVE");
  await archived.app.reloadCurrentRoute();
  await settle();
  await selectRow(archived.doc, "task-one");
  const beforeArchive = archived.server.text("work.org");
  await click(selectionAction(archived.doc, "bulk.archive"));
  await settle();
  const archivePreview = allText(modal(archived.doc));
  assert.match(archivePreview, /refused/i);
  assert.match(archivePreview, /already archived/i);
  const archiveApply = modalButton(archived.doc, "bulk-apply");
  assert.equal(archiveApply.disabled, true);
  assert.match(archiveApply.getAttribute("title"), /refused/i);
  assert.equal(archived.server.state.batches.length, 0);
  assert.equal(callsOf(archived.server, "batch.apply").length, 0);
  assert.equal(archived.server.text("work.org"), beforeArchive);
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
  fire(readOnly.doc.getElementById("view"), "contextmenu");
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
  const withChild = await setup();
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
  await click(selectionAction(withChild.doc, "bulk.archive"));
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
  const view = doc.getElementById("view");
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
  await click(modalButton(doc, "selection-scope-confirm"));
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
  mismatch.doc.getElementById("view").focus();
  keydown(mismatch.doc, mismatch.doc.getElementById("view"), "KeyA", { key: "a", metaKey: true });
  await settle();
  await click(modalButton(mismatch.doc, "selection-scope-confirm"));
  await settle();
  assert.ok(mismatch.app.state.selectionDialog);
  assert.equal(mismatch.app.state.selectionDialog.kind, "loaded-subset");
  const subsetText = allText(modal(mismatch.doc));
  assert.match(subsetText, /Select only the 50 loaded results/);
  assert.match(subsetText, /50 loaded results/);
  await click(modalButton(mismatch.doc, "selection-loaded-confirm"));
  await settle();
  assert.equal(mismatch.app.state.selectionDialog, null);
  assert.equal(mismatch.app.state.selectedKeys.length, 50);
  assert.match(allText(selectionToolbar(mismatch.doc)), /50 checked/);
  assert.match(allText(selectionToolbar(mismatch.doc)), /201 results/);

  // Cancelling keeps the selection unchanged and makes no writes.
  const cancelRun = await setup({ server: { count: 201, pageSize: 50 } });
  await selectRow(cancelRun.doc, "task-001");
  cancelRun.doc.getElementById("view").focus();
  keydown(cancelRun.doc, cancelRun.doc.getElementById("view"), "KeyA", { key: "a", metaKey: true });
  await settle();
  await click(modalButton(cancelRun.doc, "selection-scope-cancel"));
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
    doc.getElementById("view"),
    (node) => node.classList && node.classList.contains("exp-more-button")
  )[0];
  assert.ok(more);
  const beforeMore = callsOf(server, "view.query").length;
  await click(more);
  await settle();
  assert.equal(callsOf(server, "view.query").length, beforeMore + 1);
  assert.ok(rowFor(doc, "task-060"));
  await selectRow(doc, "task-060");
  assert.deepEqual(app.state.selectedKeys, ["task-001", "task-060"]);
  assert.deepEqual(orderedIds(app), ["task-001", "task-060"]);

  // Collapse the group: selected IDs remain checked and toolbar still counts them.
  const header = allElements(
    doc.getElementById("view"),
    (node) => node.classList && node.classList.contains("exp-group-header-title")
  )[0];
  assert.ok(header);
  await click(header);
  await settle();
  assert.equal(rowFor(doc, "task-001"), null);
  assert.equal(app.state.selectedKeys.length, 2);
  assert.match(allText(selectionToolbar(doc)), /2 checked/);
  assert.match(allText(selectionToolbar(doc)), /80 results/);

  // Preview includes both selected rows, including the collapsed group member.
  await click(selectionAction(doc, "bulk.setPriority"));
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  fire(select, "change");
  await click(modalButton(doc, "bulk-preview-submit"));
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
  const { doc, server, app } = await setup({
    handlers: {
      "batch.apply": (request, state) =>
        state.batchResponse(request, {
          changed: false,
          stopped: true,
          results: [
            {
              index: 0,
              method: "node.set_priority",
              status: "rejected",
              error: {
                code: -32003,
                message: "files changed; reload and re-preview against fresh bytes",
              },
            },
            {
              index: 1,
              method: "node.set_priority",
              status: "skipped",
              reason: "stopped after revision conflict",
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: request.params.actor_label,
          undo_token: null,
        }),
    },
  });
  await selectRow(doc, "task-one");
  await selectRow(doc, "task-two");
  const originalRevision = server.revision("work.org");
  await click(selectionAction(doc, "bulk.setPriority"));
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  fire(select, "change");
  await click(modalButton(doc, "bulk-preview-submit"));
  await settle();
  assert.equal(app.state.bulkDialog.phase, "preview");
  const oldPreview = app.state.bulkDialog.preview;
  assert.equal(callsOf(server, "command.preview").length, 2);

  server.externalSetTitle("task-one", "Alpha changed externally");
  const changedRevision = server.revision("work.org");
  assert.notEqual(changedRevision, originalRevision);
  await click(modalButton(doc, "bulk-apply"));
  await settle();
  assert.equal(server.state.batches.length, 1);
  assert.equal(app.state.bulkDialog.phase, "stale");
  assert.deepEqual(app.state.selectedKeys, ["task-one", "task-two"]);
  const staleText = allText(modal(doc));
  assert.match(staleText, /Nothing was written/i);
  assert.match(staleText, /Reload latest/);
  assert.match(staleText, /-\* TODO \[#A\] Alpha task/);
  assert.equal(doc.getElementById("stale").hidden, false);
  assert.match(allText(doc.getElementById("live-assertive")), /Nothing was written/i);
  assert.equal(rowFor(doc, "task-one").getAttribute("data-pending"), "false");
  assert.equal(rowFor(doc, "task-one").getAttribute("aria-busy"), "false");
  const staleIds = allElements(modal(doc), (node) => node.id).map((node) => node.id);
  assert.equal(new Set(staleIds).size, staleIds.length);
  assert.ok(app.state.bulkDialog.preview);
  assert.equal(app.state.bulkDialog.preview, oldPreview);
  assert.equal(server.text("work.org").includes("Alpha changed externally"), true);
  assert.match(server.text("work.org"), /Alpha changed externally[^\n]*\n:PROPERTIES:/);
  assert.equal(/\[\#C\].*Alpha changed/.test(server.text("work.org")), false);

  await click(modalButton(doc, "bulk-reload"));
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
  await click(modalButton(doc, "bulk-cancel"));
  await settle();
  assert.equal(app.state.bulkDialog, null);
  assert.deepEqual(app.state.selectedKeys, ["task-one", "task-two"]);
  assert.equal(server.state.batches.length, 1);
});

test("stopped batch reports per-item receipts, retains unresolved selection, never replays the prefix and undoes applied items", async () => {
  const { doc, server, app } = await setup({
    handlers: {
      "batch.apply": (request, state) => {
        const applied = state.editItems({ "task-one": { priority: "C" } });
        const file = applied.files[0];
        return state.batchResponse(request, {
          changed: true,
          stopped: true,
          results: [
            {
              index: 0,
              method: "node.set_priority",
              status: "applied",
              changed: true,
              result: {
                changed: true,
                id: "task-one",
                path: "work.org",
                revision: file.after_revision,
                files: [
                  {
                    path: "work.org",
                    before_revision: file.before_revision,
                    after_revision: file.after_revision,
                    changed: true,
                  },
                ],
              },
            },
            {
              index: 1,
              method: "node.set_priority",
              status: "rejected",
              error: {
                code: -32003,
                message: "stale file revision; reload and re-preview",
              },
            },
            {
              index: 2,
              method: "node.set_priority",
              status: "skipped",
              reason: "stopped after revision conflict",
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: request.params.actor_label,
          undo_token: applied.undoToken,
        });
      },
    },
  });
  const before = server.text("work.org");
  await selectRow(doc, "task-one");
  await selectRow(doc, "task-two");
  await selectRow(doc, "task-three");
  await click(selectionAction(doc, "bulk.setPriority"));
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  fire(select, "change");
  await click(modalButton(doc, "bulk-preview-submit"));
  await settle();
  await click(modalButton(doc, "bulk-apply"));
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
  assert.equal(doc.getElementById("stale").hidden, false);
  const resultIds = allElements(modal(doc), (node) => node.id).map((node) => node.id);
  assert.equal(new Set(resultIds).size, resultIds.length);
  assert.equal(
    allElements(modal(doc), (node) => node.getAttribute && node.getAttribute("role") === "alert").length,
    1
  );
  assert.equal(rowFor(doc, "task-two").getAttribute("data-pending"), "false");
  assert.equal(rowFor(doc, "task-two").getAttribute("aria-busy"), "false");
  assert.equal(rowFor(doc, "task-three").getAttribute("data-pending"), "false");
  assert.match(server.text("work.org"), /Alpha task/);
  assert.match(server.text("work.org"), /TODO \[#C\] Alpha task/);
  assert.match(server.text("work.org"), /NEXT \[#B\] Beta task/);
  // Stale refusal blocks further mutations until explicit Reload; kept undo token then restores the applied prefix.
  assert.equal(app.state.stale, true);
  assert.ok(modalButton(doc, "bulk-reload"));
  await click(modalButton(doc, "bulk-reload"));
  await settle();
  assert.equal(app.state.stale, false);
  assert.equal(app.state.bulkDialog, null);
  await app.executeCommand("edit.undo", { kind: "app" }, { source: "key" });
  await settle();
  assert.equal(server.state.batches.length, 1);
  assert.equal(server.text("work.org"), before);
  assert.match(allText(doc.getElementById("history-feedback")), /Undid Set priority for 1 task/);
});

test("bulk dialog keyboard, IME, focus, Modal accessibility and query invalidation", async () => {
  const { doc, server, app } = await setup();
  await selectRow(doc, "task-one");
  await click(selectionAction(doc, "bulk.setTags"));
  await settle();
  const dialog = modal(doc).querySelector(".exp-bulk-dialog");
  assert.ok(dialog);
  assert.equal(dialog.getAttribute("role"), "dialog");
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  assert.equal(dialog.getAttribute("aria-labelledby"), "bulk-dialog-title");
  assert.equal(doc.activeElement && doc.activeElement.id, "bulk-input");
  const input = modalButton(doc, "bulk-input") || doc.activeElement;
  input.value = "ops, urgent";
  fire(input, "input");
  fire(input, "compositionstart");
  keydown(doc, input, "Enter", {
    key: "Enter",
    isComposing: true,
    keyCode: 229,
  });
  await settle();
  assert.equal(callsOf(server, "command.preview").length, 0);
  assert.equal(app.state.bulkDialog.phase, "pick");
  fire(input, "compositionend");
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
  assert.equal(server.state.mutations.length, 0);
  assert.equal(server.text("work.org").includes("urgent"), false);

  // Filter/query changes invalidate preview and clear selection.
  await click(selectionAction(doc, "bulk.setPriority"));
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  fire(select, "change");
  await click(modalButton(doc, "bulk-preview-submit"));
  await settle();
  assert.equal(app.state.bulkDialog.phase, "preview");
  await app.applyViewFilter("Alpha");
  await settle();
  assert.equal(app.state.bulkDialog, null);
  assert.equal(app.state.selectedKeys.length, 0);
  assert.match(allText(doc.getElementById("announcer")), /filter changed|Selection cleared/i);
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
  doc.getElementById("view").focus();
  keydown(doc, doc.getElementById("view"), "KeyA", { key: "a", metaKey: true });
  await settle();
  assert.equal(app.state.selectedKeys.length, 25);
  await click(selectionAction(doc, "bulk.delete"));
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
  fire(checkbox, "change");
  await settle();
  const after = modalButton(doc, "bulk-apply");
  assert.equal(after.disabled, false);
  assert.equal(server.state.batches.length, 0);
});

test("held batch.apply marks pending rows without optimistic writes, blocks duplicate apply and Esc until settled", async () => {
  const gates = [];
  const harness = await setup({
    gates,
    handlers: {
      "batch.apply": (request, state) => {
        const applied = state.editItems({ "task-one": { priority: "C" } });
        const file = applied.files[0];
        return state.batchResponse(request, {
          changed: true,
          stopped: false,
          results: [
            {
              index: 0,
              method: "node.set_priority",
              status: "applied",
              changed: true,
              result: {
                changed: true,
                id: "task-one",
                path: "work.org",
                revision: file.after_revision,
                files: [
                  {
                    path: "work.org",
                    before_revision: file.before_revision,
                    after_revision: file.after_revision,
                    changed: true,
                  },
                ],
              },
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: request.params.actor_label,
          undo_token: applied.undoToken,
        });
      },
    },
  });
  const { doc, server, app, client } = harness;
  const gate = createGate("batch.apply", "before");
  gates.push(gate);
  const batchCalls = () => client.sent.filter((entry) => entry.method === "batch.apply").length;
  const before = server.text("work.org");
  await selectRow(doc, "task-one");
  await click(selectionAction(doc, "bulk.setPriority"));
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  fire(select, "change");
  await click(modalButton(doc, "bulk-preview-submit"));
  await settle();
  const apply = modalButton(doc, "bulk-apply");
  await click(apply);
  await settle();
  await gate.entered;
  assert.equal(app.state.bulkDialog.phase, "applying");
  assert.equal(server.text("work.org"), before);
  assert.equal(batchCalls(), 1);
  assert.equal(server.state.batches.length, 0);
  const pendingApply = modalButton(doc, "bulk-apply");
  assert.equal(pendingApply.disabled, true);
  assert.ok(doc.activeElement && doc.activeElement !== doc.body);
  assert.equal(doc.activeElement.id, "bulk-dialog-title");
  assert.equal(pendingApply.getAttribute("data-pending"), "true");
  assert.equal(pendingApply.getAttribute("aria-busy"), "true");
  assert.equal(rowFor(doc, "task-one").getAttribute("data-pending"), "true");
  assert.deepEqual(app.state.selectedKeys, ["task-one"]);
  // A second click cannot dispatch another batch while pending.
  await click(pendingApply);
  await settle();
  assert.equal(batchCalls(), 1);
  const escape = keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  assert.ok(app.state.bulkDialog);
  assert.equal(app.state.bulkPending !== null, true);
  gate.release();
  await settle();
  await settle();
  assert.equal(app.state.bulkPending, null);
  assert.equal(app.state.bulkDialog.phase, "result");
  assert.match(server.text("work.org"), /TODO \[#C\] Alpha task/);
  assert.match(allText(modal(doc)), /1 applied/);
  assert.equal(server.state.batches.length, 1);
  assert.equal(batchCalls(), 1);
});

test("reconnect clears a held batch.apply back to an actionable preview and closed modal", async () => {
  const gates = [];
  const harness = await setup({
    gates,
    handlers: {
      "batch.apply": (request, state) => {
        const applied = state.editItems({ "task-one": { priority: "C" } });
        const file = applied.files[0];
        return state.batchResponse(request, {
          changed: true,
          stopped: false,
          results: [
            {
              index: 0,
              method: "node.set_priority",
              status: "applied",
              changed: true,
              result: {
                changed: true,
                id: "task-one",
                path: "work.org",
                revision: file.after_revision,
                files: [
                  {
                    path: "work.org",
                    before_revision: file.before_revision,
                    after_revision: file.after_revision,
                    changed: true,
                  },
                ],
              },
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: request.params.actor_label,
          undo_token: applied.undoToken,
        });
      },
    },
  });
  const { doc, server, app, client } = harness;
  const gate = createGate("batch.apply", "before");
  gates.push(gate);
  const batchCalls = () => client.sent.filter((entry) => entry.method === "batch.apply").length;
  await selectRow(doc, "task-one");
  await click(selectionAction(doc, "bulk.setPriority"));
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  fire(select, "change");
  await click(modalButton(doc, "bulk-preview-submit"));
  await settle();
  await click(modalButton(doc, "bulk-apply"));
  await settle();
  await gate.entered;
  assert.equal(app.state.bulkDialog.phase, "applying");
  assert.equal(app.state.bulkPending === null, false);
  assert.equal(rowFor(doc, "task-one").getAttribute("data-pending"), "true");

  await app.connectToVault();
  await settle();
  assert.equal(app.state.connected, true);
  assert.equal(doc.getElementById("status").textContent, "Connected");
  assert.equal(app.state.bulkPending, null);
  assert.equal(app.state.bulkDialog.phase, "preview");
  assert.match(allText(modal(doc)), /3 selected|1 selected|Preview/);
  assert.equal(allText(modal(doc)).includes("Applying"), false);
  const reapply = modalButton(doc, "bulk-apply");
  assert.ok(reapply);
  assert.equal(reapply.disabled, false);
  assert.equal(rowFor(doc, "task-one").getAttribute("data-pending"), "false");
  assert.equal(rowFor(doc, "task-one").getAttribute("aria-busy"), "false");
  assert.equal(
    allElements(
      selectionToolbar(doc),
      (node) => node.classList && node.classList.contains("exp-selection-pending")
    ).length,
    0
  );

  const escape = keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  await settle();
  assert.equal(app.state.bulkDialog, null);
  assert.equal(app.state.bulkPending, null);
  assert.equal(modal(doc).children.length, 0);

  gate.release();
  await settle();
  await settle();
  assert.equal(app.state.connected, true);
  assert.equal(app.state.stale, false);
  assert.equal(doc.getElementById("status").textContent, "Connected");
  assert.equal(app.state.bulkDialog, null);
  assert.equal(app.state.bulkPending, null);
  assert.equal(batchCalls(), 1);
  assert.equal(server.state.batches.length, 1);
});

test("uncertain batch outcome keeps unknown receipts, selection and preview, never auto-retries and reconciles only after Reload", async () => {
  const gates = [];
  const harness = await setup({
    gates,
    handlers: {
      "batch.apply": (request, state) => {
        const applied = state.editItems({ "task-one": { priority: "C" } });
        const file = applied.files[0];
        return state.batchResponse(request, {
          changed: true,
          stopped: false,
          results: [
            {
              index: 0,
              method: "node.set_priority",
              status: "applied",
              changed: true,
              result: {
                changed: true,
                id: "task-one",
                path: "work.org",
                revision: file.after_revision,
                files: [
                  {
                    path: "work.org",
                    before_revision: file.before_revision,
                    after_revision: file.after_revision,
                    changed: true,
                  },
                ],
              },
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: request.params.actor_label,
          undo_token: applied.undoToken,
        });
      },
    },
  });
  const { doc, server, app, client } = harness;
  const batchRequests = () => client.sent.filter((entry) => entry.method === "batch.apply").length;
  await selectRow(doc, "task-one");
  await click(selectionAction(doc, "bulk.setPriority"));
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  fire(select, "change");
  await click(modalButton(doc, "bulk-preview-submit"));
  await settle();
  const gate = createGate("batch.apply", "lose-after");
  gates.push(gate);
  await click(modalButton(doc, "bulk-apply"));
  await gate.entered;
  await settle();
  assert.equal(gate.used, true);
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
  assert.equal(doc.getElementById("stale").hidden, false);
  assert.equal(rowFor(doc, "task-one").getAttribute("data-pending"), "false");
  assert.equal(rowFor(doc, "task-one").getAttribute("aria-busy"), "false");
  assert.match(server.text("work.org"), /TODO \[#C\] Alpha task/);
  assert.equal(server.state.batches.length, 1);
  assert.equal(batchRequests(), 1);
  // Reconnect checks must not replay the uncertain batch.
  await app.checkConnection();
  await settle();
  await click(doc.getElementById("connect"));
  await settle();
  assert.equal(server.state.batches.length, 1);
  assert.equal(batchRequests(), 1);
  assert.equal(callsOf(server, "batch.apply").length, 1);
  assert.ok(modalButton(doc, "bulk-reload"));
  await click(modalButton(doc, "bulk-reload"));
  await settle();
  assert.equal(app.state.bulkDialog, null);
  assert.equal(app.state.stale, false);
  assert.deepEqual(app.state.selectedKeys, ["task-one"]);
  assert.equal(server.state.batches.length, 1);
});

test("context-menu action closes the picker layer before opening and cancelling its modal", async () => {
  const { doc, server, app } = await setup();
  await selectRow(doc, "task-one");
  const row = rowFor(doc, "task-one");
  fire(doc.getElementById("view"), "contextmenu");
  await settle();
  assert.equal(app.engine.topLayer().kind, "picker");
  const host = doc.body.querySelector("#context-menu");
  const menuItems = allElements(host, (node) => node.getAttribute && node.getAttribute("role") === "menuitem");
  const priorityItem = menuItems.find((node) => node.getAttribute("data-command-id") === "bulk.setPriority");
  assert.ok(priorityItem);
  await click(priorityItem);
  await settle();
  assert.equal(app.state.bulkDialog.phase, "pick");
  assert.equal(app.engine.topLayer().kind, "modal");
  await click(modalButton(doc, "bulk-cancel"));
  await settle();
  assert.equal(app.state.bulkDialog, null);
  assert.equal(app.engine.topLayer(), null);
  assert.deepEqual(app.state.selectedKeys, ["task-one"]);

  // Delete context action opens an immediate preview modal and closes cleanly.
  fire(doc.getElementById("view"), "contextmenu");
  await settle();
  const deleteItem = allElements(
    doc.body.querySelector("#context-menu"),
    (node) => node.getAttribute && node.getAttribute("data-command-id") === "bulk.delete"
  )[0];
  await click(deleteItem);
  await settle();
  assert.equal(app.state.bulkDialog.actionId, "bulk.delete");
  assert.equal(app.engine.topLayer().kind, "modal");
  await click(modalButton(doc, "bulk-cancel"));
  await settle();
  assert.equal(app.engine.topLayer(), null);
  assert.equal(callsOf(server, "batch.apply").length, 0);
});

test("modal scrim cancel pops bulk and selection layers cleanly", async () => {
  const bulkRun = await setup();
  await selectRow(bulkRun.doc, "task-one");
  await click(selectionAction(bulkRun.doc, "bulk.archive"));
  await settle();
  assert.equal(bulkRun.app.engine.topLayer().kind, "modal");
  const scrim = byClass(modal(bulkRun.doc), "exp-scrim")[0];
  assert.ok(scrim);
  await click(scrim);
  await settle();
  assert.equal(bulkRun.app.state.bulkDialog, null);
  assert.equal(bulkRun.app.engine.topLayer(), null);
  assert.deepEqual(bulkRun.app.state.selectedKeys, ["task-one"]);
  assert.equal(bulkRun.server.state.batches.length, 0);

  const selectionRun = await setup({ server: { count: 201, pageSize: 50 } });
  selectionRun.doc.getElementById("view").focus();
  keydown(selectionRun.doc, selectionRun.doc.getElementById("view"), "KeyA", { key: "a", metaKey: true });
  await settle();
  assert.equal(selectionRun.app.engine.topLayer().kind, "modal");
  const selectionScrim = byClass(modal(selectionRun.doc), "exp-scrim")[0];
  assert.ok(selectionScrim);
  await click(selectionScrim);
  await settle();
  assert.equal(selectionRun.app.state.selectionDialog, null);
  assert.equal(selectionRun.app.engine.topLayer(), null);
});

test("query, filter, display and popstate changes clear selection and close preview layers", async () => {
  const run = await setup();
  await selectRow(run.doc, "task-one");
  await click(selectionAction(run.doc, "bulk.setPriority"));
  await settle();
  const select = allElements(
    modal(run.doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  fire(select, "change");
  await click(modalButton(run.doc, "bulk-preview-submit"));
  await settle();
  assert.equal(run.app.engine.topLayer().kind, "modal");
  await run.app.executeCommand("view.query", { kind: "view" }, { source: "command", args: { query: "Alpha" } });
  await settle();
  assert.equal(run.app.state.bulkDialog, null);
  assert.equal(run.app.engine.topLayer(), null);
  assert.deepEqual(run.app.state.selectedKeys, []);
  assert.match(allText(run.doc.getElementById("announcer")), /Preview invalidated and selection cleared because the view query changed/);

  const displayRun = await setup();
  await selectRow(displayRun.doc, "task-one");
  await click(selectionAction(displayRun.doc, "bulk.setPriority"));
  await settle();
  const displaySelect = allElements(
    modal(displayRun.doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  displaySelect.value = "low";
  fire(displaySelect, "change");
  await click(modalButton(displayRun.doc, "bulk-preview-submit"));
  await settle();
  await displayRun.app.applyDisplayChange({
    ...displayRun.app.state.display,
    sort: "title",
    direction: "asc",
  });
  await settle();
  assert.equal(displayRun.app.state.bulkDialog, null);
  assert.equal(displayRun.app.engine.topLayer(), null);
  assert.deepEqual(displayRun.app.state.selectedKeys, []);
  assert.match(allText(displayRun.doc.getElementById("announcer")), /Preview invalidated and selection cleared because grouping or sort changed/);

  const popRun = await setup();
  await selectRow(popRun.doc, "task-one");
  await click(selectionAction(popRun.doc, "bulk.setPriority"));
  await settle();
  const popSelect = allElements(
    modal(popRun.doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  popSelect.value = "low";
  fire(popSelect, "change");
  await click(modalButton(popRun.doc, "bulk-preview-submit"));
  await settle();
  popRun.win.history.replaceState(null, "", "?filter=Alpha");
  await popRun.app.handleRoute({ reason: "popstate" });
  await settle();
  assert.equal(popRun.app.state.bulkDialog, null);
  assert.equal(popRun.app.engine.topLayer(), null);
  assert.deepEqual(popRun.app.state.selectedKeys, []);
  assert.match(allText(popRun.doc.getElementById("announcer")), /Preview invalidated and selection cleared because the view query or filter changed/);
  assert.match(allText(popRun.doc.getElementById("view")), /Alpha task/);
  assert.equal(allText(popRun.doc.getElementById("view")).includes("Beta task"), false);

  const pathRun = await setup();
  await selectRow(pathRun.doc, "task-one");
  await click(selectionAction(pathRun.doc, "bulk.setPriority"));
  await settle();
  const pathSelect = allElements(
    modal(pathRun.doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  pathSelect.value = "low";
  fire(pathSelect, "change");
  await click(modalButton(pathRun.doc, "bulk-preview-submit"));
  await settle();
  pathRun.win.history.replaceState(null, "", "/board");
  await pathRun.app.handleRoute({ reason: "popstate" });
  await settle();
  assert.equal(pathRun.app.state.bulkDialog, null);
  assert.equal(pathRun.app.engine.topLayer(), null);
  assert.deepEqual(pathRun.app.state.selectedKeys, []);
});

test("terminal failure paths clear pending row attributes and keep live modal focus", async () => {
  const failed = await setup({ server: { failBatchOnce: true, failBatchCode: -32602 } });
  await selectRow(failed.doc, "task-one");
  await click(selectionAction(failed.doc, "bulk.setPriority"));
  await settle();
  const select = allElements(
    modal(failed.doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  fire(select, "change");
  await click(modalButton(failed.doc, "bulk-preview-submit"));
  await settle();
  await click(modalButton(failed.doc, "bulk-apply"));
  await settle();
  assert.equal(failed.app.state.bulkPending, null);
  assert.equal(failed.app.state.bulkDialog.phase, "preview");
  assert.match(allText(modal(failed.doc)), /Batch refused: forced batch failure/);
  assert.equal(rowFor(failed.doc, "task-one").getAttribute("data-pending"), "false");
  assert.equal(rowFor(failed.doc, "task-one").getAttribute("aria-busy"), "false");
  assert.deepEqual(failed.app.state.selectedKeys, ["task-one"]);
  assert.equal(failed.server.state.batches.length, 0);
  assert.ok(failed.doc.activeElement && failed.doc.activeElement !== failed.doc.body);

  const refreshFailed = await setup({
    server: { failReloadAfterBatch: true },
    handlers: {
      "batch.apply": (request, state) => {
        const applied = state.editItems({ "task-one": { priority: "C" } });
        const file = applied.files[0];
        return state.batchResponse(request, {
          changed: true,
          stopped: false,
          results: [
            {
              index: 0,
              method: "node.set_priority",
              status: "applied",
              changed: true,
              result: {
                changed: true,
                id: "task-one",
                path: "work.org",
                revision: file.after_revision,
                files: [
                  {
                    path: "work.org",
                    before_revision: file.before_revision,
                    after_revision: file.after_revision,
                    changed: true,
                  },
                ],
              },
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: request.params.actor_label,
          undo_token: applied.undoToken,
        });
      },
    },
  });
  await selectRow(refreshFailed.doc, "task-one");
  await click(selectionAction(refreshFailed.doc, "bulk.setPriority"));
  await settle();
  const refreshSelect = allElements(
    modal(refreshFailed.doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  refreshSelect.value = "low";
  fire(refreshSelect, "change");
  await click(modalButton(refreshFailed.doc, "bulk-preview-submit"));
  await settle();
  await click(modalButton(refreshFailed.doc, "bulk-apply"));
  await settle();
  assert.equal(refreshFailed.app.state.bulkPending, null);
  assert.equal(refreshFailed.app.state.bulkDialog.phase, "result");
  assert.equal(refreshFailed.app.state.bulkDialog.refreshFailed, true);
  assert.match(allText(modal(refreshFailed.doc)), /reloading the vault failed/);
  assert.equal(rowFor(refreshFailed.doc, "task-one").getAttribute("data-pending"), "false");
  assert.equal(rowFor(refreshFailed.doc, "task-one").getAttribute("aria-busy"), "false");
  assert.ok(refreshFailed.doc.activeElement && refreshFailed.doc.activeElement !== refreshFailed.doc.body);
});

test("selection dialog resolving focus stays on cancel, not body", async () => {
  const gates = [];
  const run = await setup({ server: { count: 201, pageSize: 50 }, gates });
  run.doc.getElementById("view").focus();
  keydown(run.doc, run.doc.getElementById("view"), "KeyA", { key: "a", metaKey: true });
  await settle();
  const gate = createGate("view.query", "before");
  gates.push(gate);
  const confirm = modalButton(run.doc, "selection-scope-confirm");
  const clickPromise = click(confirm);
  await gate.entered;
  assert.equal(run.app.state.selectionDialog && run.app.state.selectionDialog.busy, true);
  assert.ok(run.doc.activeElement && run.doc.activeElement !== run.doc.body);
  assert.equal(run.doc.activeElement.id, "selection-scope-cancel");
  gate.release();
  await clickPromise;
  await settle();
  assert.equal(run.app.state.selectionDialog, null);
  assert.equal(run.app.state.selectedKeys.length, 201);
});

test("cross-page selection survives stale Reload and updates expected revisions for re-preview", async () => {
  const run = await setup({
    server: { count: 30, pageSize: 25 },
    handlers: {
      "batch.apply": (request, state) =>
        state.batchResponse(request, {
          changed: false,
          stopped: true,
          results: [
            {
              index: 0,
              method: "node.set_priority",
              status: "rejected",
              error: {
                code: -32003,
                message: "files changed; reload and re-preview against fresh bytes",
              },
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: request.params.actor_label,
          undo_token: null,
        }),
    },
  });
  run.doc.getElementById("view").focus();
  keydown(run.doc, run.doc.getElementById("view"), "KeyA", { key: "a", metaKey: true });
  await settle();
  assert.equal(run.app.state.selectedKeys.length, 30);
  await click(selectionAction(run.doc, "bulk.setPriority"));
  await settle();
  const select = allElements(
    modal(run.doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  fire(select, "change");
  await click(modalButton(run.doc, "bulk-preview-submit"));
  await settle();
  assert.equal(callsOf(run.server, "command.preview").length, 30);
  const oldRevision = run.server.revision("generated.org");
  run.server.externalSetTitle("task-030", "Changed external 30");
  const newRevision = run.server.revision("generated.org");
  assert.notEqual(newRevision, oldRevision);
  await click(modalButton(run.doc, "bulk-apply"));
  await settle();
  assert.equal(run.app.state.bulkDialog.phase, "stale");
  assert.equal(run.app.state.selectedKeys.length, 30);
  assert.equal(run.server.text("generated.org").includes("Changed external 30"), true);
  // Reload latest re-previews all 30 with the fresh revision, not just the first reloaded page.
  await click(modalButton(run.doc, "bulk-reload"));
  await settle();
  assert.equal(run.app.state.selectedKeys.length, 30);
  assert.equal(run.app.state.bulkDialog.phase, "preview");
  const previews = callsOf(run.server, "command.preview");
  assert.equal(previews.length, 60);
  assert.ok(
    previews.slice(30).every(
      (call) => call.params.params.expected_revisions["generated.org"] === newRevision
    )
  );
  const selectedAfter = run.app.state.selectedKeys.slice().sort();
  assert.equal(selectedAfter.length, 30);
  assert.equal(selectedAfter[0], "task-001");
  assert.equal(selectedAfter[29], "task-030");
});

test("structure, title/field save and capture pending block bulk actions with reasons", async () => {
  const { doc, server, app } = await setup();
  await selectRow(doc, "task-one");
  const target = { kind: "view" };
  const flags = [
    ["structurePending", true, "Wait for the active structure edit"],
    ["treePending", { id: "task-one" }, "Wait for the active subtree edit"],
    ["boardPending", { id: "task-one", method: "node.set_workflow_state" }, "Wait for the active board move"],
    ["saving", true, "Wait for the current save"],
    ["composer", { open: true, pending: true }, "Wait for the active capture"],
    ["composer", { open: true }, "Wait for the active capture"],
  ];
  for (const [key, value, pattern] of flags) {
    const previous = app.state[key];
    app.state[key] = value;
    const outcome = await app.executeCommand("bulk.setPriority", target, { source: "pointer" });
    assert.equal(outcome && outcome.kind, "disabled", key);
    assert.match(outcome.reason, new RegExp(pattern, "i"), key);
    assert.equal(callsOf(server, "command.preview").length, 0, key);
    app.state[key] = previous;
  }
  app.state.commandFeedback = { phase: "pending" };
  const pendingOutcome = await app.executeCommand("bulk.setPriority", target, { source: "pointer" });
  assert.equal(pendingOutcome.kind, "disabled");
  assert.match(pendingOutcome.reason, /Wait for the current save/);
  app.state.commandFeedback = null;
  assert.equal(server.state.batches.length, 0);
});

test("preview skipping empty hunk sides and qualifying multi-item file predicted revisions", () => {
  const action = Bulk.action("bulk.setPriority");
  const targets = [
    { id: "a", title: "A", path: "work.org", revision: "rev-base" },
    { id: "b", title: "B", path: "work.org", revision: "rev-base" },
  ];
  const results = [
    {
      preview: {
        changed: true,
        files: [
          {
            path: "work.org",
            revision: "rev-base",
            after_revision: "rev-after-a",
            changed: true,
            hunks: [{ before_start: 0, before_end: 0, after_start: 0, after_end: 3, before: "", after: "ADD" }],
          },
        ],
      },
    },
    {
      preview: {
        changed: true,
        files: [
          {
            path: "work.org",
            revision: "rev-base",
            after_revision: "rev-after-b",
            changed: true,
            hunks: [{ before_start: 4, before_end: 7, after_start: 4, after_end: 4, before: "OLD", after: "" }],
          },
        ],
      },
    },
  ];
  const combined = Bulk.combinePreview(action, targets, results);
  assert.equal(combined.files[0].itemCount, 2);
  assert.equal(combined.files[0].hunkCount, 2);
  assert.equal(combined.files[0].after_revision, "");
  assert.equal(combined.files[0].combinedMultiItem, true);
  assert.equal(combined.files[0].items.length, 2);
  assert.equal(combined.files[0].items[0].after_revision, "rev-after-a");
  assert.equal(combined.files[0].items[1].after_revision, "rev-after-b");
});

test("pointer context menu anchors to the invoked row and flips/clamps at viewport edges", async () => {
  const { doc, win, app } = await setup();
  win.innerWidth = 800;
  win.innerHeight = 600;
  await selectRow(doc, "task-one");
  const row = rowFor(doc, "task-one");
  row.getBoundingClientRect = () => ({ left: 10, right: 210, top: 40, bottom: 70, width: 200, height: 30 });
  fire(doc.getElementById("view"), "contextmenu");
  await settle();
  const host = doc.body.querySelector("#context-menu");
  assert.ok(host);
  assert.equal(host.closest("#app-root"), doc.getElementById("app-root"));
  assert.equal(row.getAttribute("data-context-anchor"), "true");
  host.getBoundingClientRect = () => ({ left: 0, right: 240, top: 0, bottom: 300, width: 240, height: 300 });
  // Re-open after installing host geometry.
  fire(doc.getElementById("view"), "contextmenu");
  await settle();
  assert.equal(host.getAttribute("data-placement"), "below");
  assert.equal(host.getAttribute("data-align"), "start");
  keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
  await settle();
  assert.equal(row.getAttribute("data-context-anchor"), null);

  const rowEdge = rowFor(doc, "task-one");
  rowEdge.getBoundingClientRect = () => ({ left: 700, right: 900, top: 560, bottom: 590, width: 200, height: 30 });
  fire(doc.getElementById("view"), "contextmenu");
  await settle();
  assert.equal(host.getAttribute("data-placement"), "above");
  assert.equal(host.getAttribute("data-align"), "end");
  assert.equal(rowEdge.getAttribute("data-context-anchor"), "true");
  keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.engine.topLayer(), null);
});

test("multi-file batch apply combines per-file history and undo restores exact bytes in both files", async () => {
  const { doc, server, app } = await setup({
    server: {
      extraDocs: {
        "other.org": [
          { id: "other-one", title: "Other task", keyword: "TODO", priority: "B", tags: ["side"] },
        ],
      },
    },
    handlers: {
      "batch.apply": (request, state) => {
        const applied = state.editItems({
          "task-one": { priority: "C" },
          "other-one": { priority: "C" },
        });
        const work = applied.files.find((file) => file.path === "work.org");
        const other = applied.files.find((file) => file.path === "other.org");
        return state.batchResponse(request, {
          changed: true,
          stopped: false,
          results: [
            {
              index: 0,
              method: "node.set_priority",
              status: "applied",
              changed: true,
              result: {
                changed: true,
                id: "task-one",
                path: "work.org",
                revision: work.after_revision,
                files: [
                  {
                    path: "work.org",
                    before_revision: work.before_revision,
                    after_revision: work.after_revision,
                    changed: true,
                  },
                ],
              },
            },
            {
              index: 1,
              method: "node.set_priority",
              status: "applied",
              changed: true,
              result: {
                changed: true,
                id: "other-one",
                path: "other.org",
                revision: other.after_revision,
                files: [
                  {
                    path: "other.org",
                    before_revision: other.before_revision,
                    after_revision: other.after_revision,
                    changed: true,
                  },
                ],
              },
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: request.params.actor_label,
          undo_token: applied.undoToken,
        });
      },
    },
  });
  const beforeWork = server.text("work.org");
  const beforeOther = server.text("other.org");
  await selectRow(doc, "task-one");
  await selectRow(doc, "other-one");
  assert.deepEqual(app.state.selectedKeys, ["task-one", "other-one"]);
  await click(selectionAction(doc, "bulk.setPriority"));
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  fire(select, "change");
  await click(modalButton(doc, "bulk-preview-submit"));
  await settle();
  assert.equal(app.state.bulkDialog.preview.files.length, 2);
  assert.ok(app.state.bulkDialog.preview.files.some((file) => file.path === "work.org"));
  assert.ok(app.state.bulkDialog.preview.files.some((file) => file.path === "other.org"));
  await click(modalButton(doc, "bulk-apply"));
  await settle();
  assert.match(server.text("work.org"), /TODO \[#C\] Alpha task/);
  assert.match(server.text("other.org"), /TODO \[#C\] Other task/);
  const entry = app.state.history.peekUndo();
  assert.ok(entry);
  assert.deepEqual(entry.files.map((file) => file.path).sort(), ["other.org", "work.org"]);
  await click(modalButton(doc, "bulk-undo"));
  await settle();
  assert.equal(server.text("work.org"), beforeWork);
  assert.equal(server.text("other.org"), beforeOther);
});

test("scheduled, deadline, effort and energy previews use shared command shapes and exact hunks", async () => {
  const { doc, server, app } = await setup();
  await selectRow(doc, "task-two");
  const cases = [
    { actionId: "bulk.setScheduled", field: "scheduled", value: "2026-12-28", paramValue: "<2026-12-28 Mon>", command: "node.set_scheduled", expected: "SCHEDULED: <2026-12-28 Mon>", param: "timestamp" },
    { actionId: "bulk.setDeadline", field: "deadline", value: "2026-12-30", paramValue: "<2026-12-30 Wed>", command: "node.set_deadline", expected: "DEADLINE: <2026-12-30 Wed>", param: "timestamp" },
    { actionId: "bulk.setEffort", field: "effort", value: "1:30", command: "node.set_effort", expected: ":EFFORT: 1:30", param: "effort" },
    { actionId: "bulk.setEnergy", field: "energy", value: "medium", command: "node.set_energy", expected: ":EXP_ENERGY: medium", param: "energy", select: true },
  ];
  for (const item of cases) {
    const beforeCalls = callsOf(server, "command.preview").length;
    await click(selectionAction(doc, item.actionId));
    await settle();
    const input = allElements(
      modal(doc),
      (node) => node.getAttribute && node.getAttribute("data-bulk-input") === item.field
    )[0];
    assert.ok(input, item.actionId);
    input.value = item.value;
    fire(input, item.select ? "change" : "input");
    await click(modalButton(doc, "bulk-preview-submit"));
    await settle();
    const previews = callsOf(server, "command.preview");
    assert.equal(previews.length, beforeCalls + 1, item.actionId);
    const call = previews[previews.length - 1];
    assert.equal(call.params.command, item.command);
    assert.equal(call.params.params[item.param], item.paramValue || item.value);
    assert.equal(call.params.params.id, "task-two");
    assert.equal(call.params.params.expected_revisions["work.org"], server.revision("work.org"));
    assert.ok(app.state.bulkDialog.preview.files[0].hunks[0].after.includes(item.expected), item.actionId);
    assert.match(allText(modal(doc)), new RegExp(`\\+${item.expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    await click(modalButton(doc, "bulk-cancel"));
    await settle();
    assert.deepEqual(app.state.selectedKeys, ["task-two"]);
  }
  assert.equal(server.state.batches.length, 0);
  assert.equal(server.text("work.org").includes("SCHEDULED: <2026-12-28 Mon>"), false);
});

test("delete history eviction warning triggers after a later applied batch evicts the delete entry", async () => {
  const { doc, server, app } = await setup({
    server: { historyEntries: 1 },
    handlers: {
      "batch.apply": (request, state) => {
        if (request.params.items[0].method === "node.delete") {
          const applied = state.editItems({ "task-two": { delete: true } });
          const file = applied.files[0];
          return state.batchResponse(request, {
            changed: true,
            stopped: false,
            results: [
              {
                index: 0,
                method: "node.delete",
                status: "applied",
                changed: true,
                result: {
                  changed: true,
                  id: "task-two",
                  path: "work.org",
                  revision: file.after_revision,
                  files: [
                    {
                      path: "work.org",
                      before_revision: file.before_revision,
                      after_revision: file.after_revision,
                      changed: true,
                    },
                  ],
                },
              },
            ],
            actor: "shared-rpc-credential",
            actor_label: request.params.actor_label,
            undo_token: applied.undoToken,
          });
        }
        const applied = state.editItems({ "task-three": { tags: ["ARCHIVE"] } });
        const file = applied.files[0];
        return state.batchResponse(request, {
          changed: true,
          stopped: false,
          results: [
            {
              index: 0,
              method: "node.archive",
              status: "applied",
              changed: true,
              result: {
                changed: true,
                id: "task-three",
                path: "work.org",
                revision: file.after_revision,
                files: [
                  {
                    path: "work.org",
                    before_revision: file.before_revision,
                    after_revision: file.after_revision,
                    changed: true,
                  },
                ],
              },
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: request.params.actor_label,
          undo_token: applied.undoToken,
        });
      },
    },
  });
  await selectRow(doc, "task-two");
  await click(selectionAction(doc, "bulk.delete"));
  await settle();
  await click(modalButton(doc, "bulk-apply"));
  await settle();
  assert.equal(server.text("work.org").includes("Beta task"), false);
  assert.equal(allText(doc.getElementById("history-feedback")).includes("evicted"), false);
  await click(modalButton(doc, "bulk-close"));
  await settle();
  await selectRow(doc, "task-three");
  await click(selectionAction(doc, "bulk.archive"));
  await settle();
  await click(modalButton(doc, "bulk-apply"));
  await settle();
  assert.match(allText(doc.getElementById("history-feedback")), /deleted item can no longer be undone because history was evicted/);
  assert.equal(modalButton(doc, "bulk-undo") !== null, true);
});

test("Display dialog grouping, ordering and direction UI changes clear selection and close preview layers", async () => {
  const run = await setup();
  await selectRow(run.doc, "task-one");
  assert.deepEqual(run.app.state.selectedKeys, ["task-one"]);
  await click(run.doc.getElementById("display-toggle"));
  await settle();
  const displayDialog = () => byClass(modal(run.doc), "exp-display-dialog")[0];
  assert.ok(displayDialog());
  const displayOption = (label) =>
    byClass(modal(run.doc), "exp-display-option").find((button) => allText(button) === label);
  await click(displayOption("Title"));
  await settle();
  assert.deepEqual(run.app.state.selectedKeys, []);
  assert.match(allText(run.doc.getElementById("announcer")), /Selection cleared because grouping or sort changed/);
  assert.equal(run.app.state.display.sort, "title");
  // Reselect and change grouping through the actual dialog controls.
  await selectRow(run.doc, "task-one");
  assert.deepEqual(run.app.state.selectedKeys, ["task-one"]);
  const groupButton = byClass(modal(run.doc), "exp-display-option").find((button) => allText(button) === "State");
  // "State" appears under Grouping and Ordering; use the first in the Grouping row.
  const groupingButtons = allElements(modal(run.doc), (node) =>
    node.getAttribute && node.getAttribute("data-focus-key") === "display:group:state"
  );
  const groupingButton = groupingButtons[0] || groupButton;
  assert.ok(groupingButton);
  await click(groupingButton);
  await settle();
  assert.deepEqual(run.app.state.selectedKeys, []);
  assert.equal(run.app.state.display.group, "state");
  // Reselect and change direction through the actual dialog controls.
  await selectRow(run.doc, "task-one");
  assert.deepEqual(run.app.state.selectedKeys, ["task-one"]);
  const directionButton = allElements(modal(run.doc), (node) =>
    node.getAttribute && node.getAttribute("data-focus-key") === "display:direction:desc"
  )[0];
  assert.ok(directionButton);
  await click(directionButton);
  await settle();
  assert.deepEqual(run.app.state.selectedKeys, []);
  assert.equal(run.app.state.display.direction, "desc");
  assert.match(allText(run.doc.getElementById("announcer")), /Selection cleared because grouping or sort changed/);
  // Closing the display dialog leaves no stale layer.
  const close = byClass(modal(run.doc), "exp-modal-close")[0];
  assert.ok(close);
  await click(close);
  await settle();
  assert.equal(run.app.engine.topLayer(), null);
  assert.equal(run.server.state.batches.length, 0);
  assert.equal(callsOf(run.server, "command.preview").length, 0);
});

test("bulk result undo is tied to the returned history entry rather than a newer mutation", async () => {
  const { doc, server, app } = await setup({
    handlers: {
      "batch.apply": (request, state) => {
        const applied = state.editItems({ "task-one": { priority: "C" } });
        const file = applied.files[0];
        return state.batchResponse(request, {
          changed: true,
          stopped: false,
          results: [
            {
              index: 0,
              method: "node.set_priority",
              status: "applied",
              changed: true,
              result: {
                changed: true,
                id: "task-one",
                path: "work.org",
                revision: file.after_revision,
                files: [
                  {
                    path: "work.org",
                    before_revision: file.before_revision,
                    after_revision: file.after_revision,
                    changed: true,
                  },
                ],
              },
            },
          ],
          actor: "shared-rpc-credential",
          actor_label: request.params.actor_label,
          undo_token: applied.undoToken,
        });
      },
    },
  });
  await selectRow(doc, "task-one");
  await click(selectionAction(doc, "bulk.setPriority"));
  await settle();
  const select = allElements(
    modal(doc),
    (node) => node.getAttribute && node.getAttribute("data-bulk-input") === "priority"
  )[0];
  select.value = "low";
  fire(select, "change");
  await click(modalButton(doc, "bulk-preview-submit"));
  await settle();
  await click(modalButton(doc, "bulk-apply"));
  await settle();
  assert.equal(app.state.bulkDialog.phase, "result");
  assert.ok(modalButton(doc, "bulk-undo"));
  const revision = server.revision("work.org");
  const newer = app.state.history.record({
    command: "node.edit_title",
    label: "Edit title",
    files: [
      {
        path: "work.org",
        before_revision: revision,
        after_revision: revision,
        changed: true,
      },
    ],
  });
  assert.equal(newer.recorded, true);
  assert.notEqual(app.state.history.peekUndo().id, app.state.bulkDialog.historyEntryId);
  await click(modalButton(doc, "bulk-undo"));
  await settle();
  assert.equal(callsOf(server, "history.undo").length, 0);
  assert.match(doc.getElementById("announcer").textContent, /no longer the latest undo step/);
  assert.equal(server.state.batches.length, 1);
});

test("disposing the app removes the Solid context menu host and owned overlays", async () => {
  const { doc, app } = await setup();
  await selectRow(doc, "task-one");
  fire(doc.getElementById("view"), "contextmenu");
  await settle();
  const host = doc.body.querySelector("#context-menu");
  assert.ok(host);
  assert.equal(host.hidden, false);
  app.dispose();
  assert.equal(doc.body.querySelector("#context-menu"), null);
  assert.equal(doc.getElementById("selection-toolbar"), null);
  assert.equal(doc.getElementById("app-shell"), null);
});

test("late Select All resolution is ignored after cancel and never reopens subset on revision mismatch", async () => {
  const gates = [];
  const successRun = await setup({ server: { count: 201, pageSize: 50 }, gates });
  await selectRow(successRun.doc, "task-001");
  successRun.doc.getElementById("view").focus();
  keydown(successRun.doc, successRun.doc.getElementById("view"), "KeyA", { key: "a", metaKey: true });
  await settle();
  const successGate = createGate("view.query", "before");
  gates.push(successGate);
  const confirm = modalButton(successRun.doc, "selection-scope-confirm");
  const pendingClick = click(confirm);
  await successGate.entered;
  assert.equal(successRun.app.state.selectionDialog.busy, true);
  await click(modalButton(successRun.doc, "selection-scope-cancel"));
  await settle();
  const focusAfterCancel = successRun.doc.activeElement;
  assert.equal(successRun.app.state.selectionDialog, null);
  assert.equal(successRun.app.state.selectionBusy, false);
  successGate.release();
  await pendingClick;
  await settle();
  await settle();
  assert.deepEqual(successRun.app.state.selectedKeys, ["task-001"]);
  assert.equal(successRun.app.state.selectionDialog, null);
  assert.equal(successRun.doc.activeElement, focusAfterCancel);
  assert.equal(modal(successRun.doc).children.length, 0);
  assert.match(allText(successRun.doc.getElementById("announcer")), /Select all cancelled/);
  assert.equal(allText(successRun.doc.getElementById("announcer")).includes("Selected all"), false);

  const mismatchGates = [];
  const mismatch = await setup({
    server: { count: 201, pageSize: 50, pageRevisionMismatch: true },
    gates: mismatchGates,
  });
  await selectRow(mismatch.doc, "task-001");
  mismatch.doc.getElementById("view").focus();
  keydown(mismatch.doc, mismatch.doc.getElementById("view"), "KeyA", { key: "a", metaKey: true });
  await settle();
  const mismatchGate = createGate("view.query", "before");
  mismatchGates.push(mismatchGate);
  const mismatchClick = click(modalButton(mismatch.doc, "selection-scope-confirm"));
  await mismatchGate.entered;
  await click(modalButton(mismatch.doc, "selection-scope-cancel"));
  await settle();
  const mismatchFocus = mismatch.doc.activeElement;
  mismatchGate.release();
  await mismatchClick;
  await settle();
  await settle();
  assert.equal(mismatch.app.state.selectionDialog, null);
  assert.equal(mismatch.app.state.selectionBusy, false);
  assert.deepEqual(mismatch.app.state.selectedKeys, ["task-001"]);
  assert.equal(mismatch.doc.activeElement, mismatchFocus);
  assert.equal(modal(mismatch.doc).children.length, 0);
  assert.equal(allText(mismatch.doc.getElementById("announcer")).includes("Could not resolve all"), false);
});

test("late Select All resolution ignores 30-result success when Display opens during the read", async () => {
  const gates = [];
  const { doc, app, server } = await setup({
    server: { count: 30, pageSize: 25 },
    gates,
  });
  const view = doc.getElementById("view");
  view.focus();
  const gate = createGate("view.query", "before");
  gates.push(gate);
  keydown(doc, view, "KeyA", { key: "a", metaKey: true });
  await gate.entered;
  assert.equal(app.state.selectionDialog, null);
  await click(doc.getElementById("display-toggle"));
  await settle();
  assert.ok(app.state.displayModal);
  const displayClose = doc.activeElement;
  assert.ok(displayClose && displayClose.classList.contains("exp-modal-close"));
  gate.release();
  await settle();
  await settle();
  assert.deepEqual(app.state.selectedKeys, []);
  assert.equal(app.state.selectionDialog, null);
  assert.equal(app.state.displayModal !== null, true);
  assert.equal(doc.activeElement, displayClose);
  assert.equal(byClass(modal(doc), "exp-display-dialog").length, 1);
  assert.equal(byClass(modal(doc), "exp-selection-dialog").length, 0);
  assert.equal(byClass(modal(doc), "exp-delete-confirm").length, 0);
  assert.equal(allText(doc.getElementById("announcer")).includes("Selected all"), false);
  assert.equal(server.state.batches.length, 0);
  const escape = keydown(doc, displayClose, "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  await settle();
  assert.equal(app.state.displayModal, null);
  assert.equal(doc.activeElement, doc.getElementById("display-toggle"));
});

test("cancelled Select All resolution does not clear a newer confirmation busy state", async () => {
  const gates = [];
  const run = await setup({ server: { count: 201, pageSize: 50 }, gates });
  run.doc.getElementById("view").focus();
  keydown(run.doc, run.doc.getElementById("view"), "KeyA", { key: "a", metaKey: true });
  await settle();
  const firstGate = createGate("view.query", "before");
  gates.push(firstGate);
  const firstClick = click(modalButton(run.doc, "selection-scope-confirm"));
  await firstGate.entered;
  await click(modalButton(run.doc, "selection-scope-cancel"));
  await settle();
  assert.equal(run.app.state.selectionDialog, null);
  // Start a fresh request while the old cancelled request is still held.
  run.doc.getElementById("view").focus();
  keydown(run.doc, run.doc.getElementById("view"), "KeyA", { key: "a", metaKey: true });
  await settle();
  assert.equal(run.app.state.selectionDialog.kind, "confirm-scope");
  const secondGate = createGate("view.query", "before");
  gates.push(secondGate);
  const secondClick = click(modalButton(run.doc, "selection-scope-confirm"));
  await secondGate.entered;
  assert.equal(run.app.state.selectionDialog.busy, true);
  firstGate.release();
  await firstClick;
  await settle();
  await settle();
  assert.equal(run.app.state.selectionDialog.kind, "confirm-scope");
  assert.equal(run.app.state.selectionDialog.busy, true);
  assert.equal(run.app.state.selectionBusy, true);
  assert.deepEqual(run.app.state.selectedKeys, []);
  secondGate.release();
  await secondClick;
  await settle();
  await settle();
  assert.equal(run.app.state.selectionDialog, null);
  assert.equal(run.app.state.selectionBusy, false);
  assert.equal(run.app.state.selectedKeys.length, 201);
});

test("pending Reload supersedes a busy Select All confirmation and closes the obsolete dialog", async () => {
  const gates = [];
  const run = await setup({ server: { count: 201, pageSize: 50 }, gates });
  const { doc, app } = run;
  doc.getElementById("view").focus();
  const reloadGate = createGate("system.ping", "before");
  gates.push(reloadGate);
  const reloading = app.reloadVault();
  await reloadGate.entered;
  keydown(doc, doc.getElementById("view"), "KeyA", { key: "a", metaKey: true });
  await settle();
  assert.equal(app.state.selectionDialog.kind, "confirm-scope");
  const queryGate = createGate("view.query", "before");
  gates.push(queryGate);
  const confirming = click(modalButton(doc, "selection-scope-confirm"));
  await queryGate.entered;
  assert.equal(app.state.selectionDialog.busy, true);
  reloadGate.release();
  await reloading;
  await settle();
  queryGate.release();
  await confirming;
  await settle();
  await settle();
  assert.equal(app.state.selectionDialog, null);
  assert.equal(app.state.selectionBusy, false);
  assert.equal(modal(doc).children.length, 0);
  assert.equal(app.engine.topLayer(), null);
  assert.equal(app.state.backgroundInert, false);
  assert.deepEqual(app.state.selectedKeys, []);
  assert.equal(allText(doc.getElementById("announcer")).includes("Could not resolve all"), false);
  const focused = doc.activeElement;
  assert.ok(focused && focused !== doc.body);
  const view = doc.getElementById("view");
  assert.ok(
    focused === view ||
      focused === doc.getElementById("view-title") ||
      allElements(view, (node) => node === focused).length === 1,
    `expected focus on a live row or view, got ${focused && focused.outerHTML}`
  );
});

test("background Select All revision mismatch opens the subset dialog with loaded-cancel focus", async () => {
  const run = await setup({
    server: { count: 30, pageSize: 25, pageRevisionMismatch: true },
  });
  const { doc, app } = run;
  doc.getElementById("view").focus();
  keydown(doc, doc.getElementById("view"), "KeyA", { key: "a", metaKey: true });
  await settle();
  await settle();
  assert.ok(app.state.selectionDialog);
  assert.equal(app.state.selectionDialog.kind, "loaded-subset");
  assert.equal(doc.activeElement && doc.activeElement.id, "selection-loaded-cancel");
  assert.match(allText(modal(doc)), /Select only the 25 loaded results\?/);
  await click(doc.getElementById("selection-loaded-cancel"));
  await settle();
  assert.equal(app.state.selectionDialog, null);
  assert.deepEqual(app.state.selectedKeys, []);
  assert.equal(modal(doc).children.length, 0);
});
