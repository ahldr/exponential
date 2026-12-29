"use strict";

const assert = require("node:assert/strict");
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
const Commands = require("./commands.js");
const Keys = require("./keys.js");
const Palette = require("./palette.js");
const Help = require("./help.js");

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

function fullRevision(counter, bytes = 128) {
  return `${String(counter).padStart(64, "0")} (${bytes} bytes)`;
}

function allCapabilities(overrides = {}) {
  return {
    palette: true,
    commandLine: true,
    help: true,
    navigation: true,
    selection: true,
    layout: true,
    visual: true,
    undo: true,
    redo: true,
    delete: true,
    duplicate: true,
    copyText: true,
    ...overrides,
  };
}

function baseContext(overrides = {}) {
  return {
    connected: true,
    stale: false,
    readOnly: false,
    conflict: false,
    capabilities: allCapabilities(),
    layout: "list",
    surface: "list",
    viewId: "view-1",
    ids: ["parent", "child", "sibling"],
    activeId: "parent",
    selectedIds: [],
    anchorId: null,
    hasSelectionAnchor: false,
    hasSelection: false,
    selectionCount: 0,
    hasTarget: true,
    targetIds: ["parent"],
    hasView: true,
    undoAvailable: false,
    redoAvailable: false,
    viewDirty: false,
    editorActive: false,
    dragging: false,
    filterOpen: false,
    frozenTargets: false,
    ...overrides,
  };
}

function makeTreeNodes(options = {}) {
  const base = (overrides) => makeNode({
    path: "tasks.org",
    line: 2,
    byte_start: 10,
    byte_end: 40,
    level: 1,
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
    workflow: {
      supported: true,
      declaration: "#+TODO: TODO | DONE",
      active: ["TODO"],
      terminal: ["DONE"],
    },
    lifecycle: { habit: false, repeating: false },
    children: [],
    open_subtasks: 0,
    activity: [],
    properties: [],
    ...overrides,
  });
  const nodes = [
    base({ id: "parent", parent_id: null, parent_is_external: false, title: "Parent task", exp_key: "P-1", line: 2, byte_start: 10, byte_end: 90 }),
    base({ id: "child", parent_id: "parent", parent_is_external: false, title: "Child task", level: 2, line: 6, byte_start: 40, byte_end: 60 }),
    base({ id: "sibling", parent_id: null, parent_is_external: false, title: "Sibling task", exp_key: "S-1", line: 10, byte_start: 100, byte_end: 140 }),
  ];
  if (options.large) {
    for (let index = 0; index < 21; index += 1) {
      nodes.splice(1 + index, 0, base({
        id: `child-${index}`,
        parent_id: "parent",
        parent_is_external: false,
        title: `Child ${index}`,
        level: 2,
        line: 6 + index,
        byte_start: 40 + index * 20,
        byte_end: 55 + index * 20,
      }));
    }
  }
  if (options.unmanaged) {
    nodes.push(base({
      id: null,
      parent_id: null,
      parent_is_external: false,
      title: "Unmanaged note",
      exp_key: null,
      level: 1,
      line: 20,
      byte_start: 300,
      byte_end: 330,
    }));
  }
  return nodes.map((node) => clone(node));
}

function createTreeServer(options = {}) {
  const initialNodes = makeTreeNodes(options);
  let state = {
    nodes: clone(initialNodes),
    fileRevisions: new Map([["tasks.org", fullRevision(1, 240)]]),
    revisionCounter: 1,
    snapshotCounter: 1,
    writes: 0,
    scope: options.scope || "scope-1",
    editing: options.editing !== false,
    methods: options.methods || null,
    previewError: options.previewError || null,
    nextIdCounter: 0,
  };
  function fileRevision() {
    return state.fileRevisions.get("tasks.org");
  }
  function bumpRevision() {
    state.revisionCounter += 1;
    state.snapshotCounter += 1;
    const next = fullRevision(state.revisionCounter, 400);
    state.fileRevisions.set("tasks.org", next);
    return next;
  }
  function subtree(nodeId) {
    const result = [];
    const root = state.nodes.find((node) => node.id === nodeId);
    if (!root) return result;
    result.push(root);
    let cursor = 0;
    while (cursor < result.length) {
      const current = result[cursor];
      for (const node of state.nodes) {
        if (node.parent_id === current.id && !result.includes(node)) result.push(node);
      }
      cursor += 1;
    }
    return result;
  }
  function subtreeText(nodeId) {
    return subtree(nodeId)
      .map((node) => `${"*".repeat(node.level)} ${node.keyword || "TODO"} ${node.title}\n`)
      .join("");
  }
  function nextUuid() {
    state.nextIdCounter += 1;
    return `0190f0f0-0000-7000-8000-${String(state.nextIdCounter).padStart(12, "0")}`;
  }
  function detailForNode(node) {
    const revision = fileRevision();
    const children = state.nodes
      .filter((candidate) => candidate.parent_id === node.id)
      .map((candidate) => ({ id: candidate.id, title: candidate.title, keyword: candidate.keyword, is_terminal: false }));
    return {
      vault: "TestVault",
      node: clone(node),
      file: makeFileRecord("tasks.org", revision),
      location: { path: "tasks.org", line: node.line, byte_start: node.byte_start, byte_end: node.byte_end, level: node.level },
      span: { byte_start: node.byte_start, byte_end: node.byte_end, subtree_byte_start: node.byte_start, subtree_byte_end: node.byte_end },
      body: { byte_start: node.byte_end, byte_end: node.byte_end, line_start: node.line, line_end: node.line, length_bytes: 0 },
      tags: clone(node.tags || []),
      local_tags: clone(node.tags || []),
      properties: clone(node.properties || []),
      planning: [],
      checklists: [],
      relations: { outgoing: [], incoming: [] },
      activity: [],
      activity_recorded: false,
      workflow: clone(node.workflow),
      lifecycle: clone(node.lifecycle),
      children,
      open_subtasks: children.length,
      diagnostics: [],
      truncated: false,
    };
  }
  function validateTreeParams(body, kind) {
    const node = state.nodes.find((candidate) => candidate.id === body.id);
    if (!node) return rpcError(-32602, "node ID not found in vault");
    const expected = body.expected_revisions && body.expected_revisions["tasks.org"];
    if (!expected || expected !== fileRevision()) {
      return rpcError(-32003, "tasks.org changed; reload and re-preview against fresh bytes", { files: ["tasks.org"] });
    }
    if (kind === "duplicate") {
      if (body.anchor_id) {
        const anchor = state.nodes.find((candidate) => candidate.id === body.anchor_id);
        if (!anchor || anchor.path !== node.path) {
          return rpcError(-32602, "duplicate target and anchor must be in the same Org file");
        }
      }
      if (node.externalLink || options.externalLink) {
        return rpcError(-32602, "copied subtree contains an external or unresolved id link");
      }
    }
    return null;
  }
  function previewFor(command, body) {
    const error = validateTreeParams(body, command === "node.duplicate_subtree" ? "duplicate" : "delete");
    if (error) return { error };
    const members = subtree(body.id);
    const revision = fileRevision();
    const before = subtreeText(body.id);
    if (command === "node.delete" && members.length > 1) {
      return { error: rpcError(-32602, "target has child nodes; archive or delete children first") };
    }
    if (command === "node.delete_subtree" || command === "node.delete") {
      const count = members.length;
      return {
        result: {
          command,
          changed: true,
          files: [{
            path: "tasks.org",
            revision,
            after_revision: fullRevision(state.revisionCounter + 1, 300),
            changed: true,
            hunks: [{ before_start: 10, before_end: 10 + before.length, after_start: 10, after_end: 10, before, after: "" }],
          }],
          id: body.id,
          path: "tasks.org",
          deleted_count: count,
          deleted_ids: members.map((node) => node.id),
          deleted_titles: members.map((node) => node.title),
          titles_truncated: false,
          has_children: count > 1,
          risky: count > 1,
          large: count > 20,
          requires_confirmation: count > 1 || count > 20,
        },
      };
    }
    const ids = members.map((node) => ({ old_id: node.id, new_id: nextUuid() }));
    const copied = members
      .map((node) => {
        const mapped = ids.find((entry) => entry.old_id === node.id);
        return `:ID: ${mapped.new_id}\n`;
      })
      .join("");
    return {
      result: {
        command,
        changed: true,
        files: [{
          path: "tasks.org",
          revision,
          after_revision: fullRevision(state.revisionCounter + 1, 500),
          changed: true,
          hunks: [{ before_start: 90, before_end: 90, after_start: 90, after_end: 90 + before.length, before: "", after: before + copied }],
        }],
        id: body.id,
        path: "tasks.org",
        placement: body.placement || "after",
        anchor_id: body.anchor_id || body.id,
        new_id: ids[0].new_id,
        new_ids: ids,
        copied_count: members.length,
      },
    };
  }
  function recordHistory(command, beforeNodes, beforeRevision, afterNodes, afterRevision, targetId) {
    state.undo.push({
      id: state.undo.length + 1,
      command,
      targetId,
      beforeNodes: clone(beforeNodes),
      afterNodes: clone(afterNodes),
      beforeRevision,
      afterRevision,
    });
    state.redo = [];
  }
  function applyTree(command, body) {
    const error = validateTreeParams(body, command === "node.duplicate_subtree" ? "duplicate" : "delete");
    if (error) return { error };
    const beforeNodes = clone(state.nodes);
    const beforeRevision = fileRevision();
    let result;
    if (command === "node.delete_subtree" || command === "node.delete") {
      const members = subtree(body.id);
      const ids = new Set(members.map((node) => node.id));
      state.nodes = state.nodes.filter((node) => !ids.has(node.id));
      const afterRevision = bumpRevision();
      state.writes += 1;
      recordHistory(command, beforeNodes, beforeRevision, state.nodes, afterRevision, body.id);
      result = {
        changed: true,
        files: [{ path: "tasks.org", before_revision: beforeRevision, after_revision: afterRevision, changed: true }],
        revision: afterRevision,
        id: body.id,
        path: "tasks.org",
        deleted_count: members.length,
        deleted_ids: members.map((node) => node.id),
        deleted_titles: members.map((node) => node.title),
        has_children: members.length > 1,
        risky: members.length > 1,
        large: members.length > 20,
        requires_confirmation: members.length > 1 || members.length > 20,
      };
    } else {
      const source = state.nodes.find((node) => node.id === body.id);
      const members = subtree(body.id);
      const insertAt = state.nodes.indexOf(source) + 1;
      const map = new Map();
      for (const node of members) map.set(node.id, nextUuid());
      const copied = members.map((node, index) => ({
        ...clone(node),
        id: map.get(node.id),
        parent_id: node.id === source.id ? source.parent_id : map.get(node.parent_id),
        byte_start: 5000 + state.writes * 100 + index * 10,
        byte_end: 5005 + state.writes * 100 + index * 10,
        line: 100 + index,
      }));
      state.nodes.splice(insertAt, 0, ...copied);
      const afterRevision = bumpRevision();
      state.writes += 1;
      recordHistory(command, beforeNodes, beforeRevision, state.nodes, afterRevision, body.id);
      result = {
        changed: true,
        files: [{ path: "tasks.org", before_revision: beforeRevision, after_revision: afterRevision, changed: true }],
        revision: afterRevision,
        id: body.id,
        path: "tasks.org",
        placement: body.placement || "after",
        anchor_id: body.anchor_id || body.id,
        new_id: map.get(source.id),
        new_ids: members.map((node) => ({ old_id: node.id, new_id: map.get(node.id) })),
        copied_count: members.length,
      };
    }
    return { result };
  }
  function historyStep(undo, params) {
    if (!params || params.retry_scope !== state.scope) {
      return rpcError(-32004, "retry scope does not match");
    }
    const stack = undo ? state.undo : state.redo;
    if (stack.length === 0) return rpcError(-32602, undo ? "nothing to undo" : "nothing to redo");
    const entry = stack[stack.length - 1];
    const expectedRevision = undo ? entry.afterRevision : entry.beforeRevision;
    if (expectedRevision !== fileRevision()) {
      return rpcError(-32003, `cannot ${undo ? "undo" : "redo"}; files changed externally: tasks.org`, { files: ["tasks.org"] });
    }
    const beforeRevision = fileRevision();
    state.nodes = clone(undo ? entry.beforeNodes : entry.afterNodes);
    const afterRevision = undo ? entry.beforeRevision : entry.afterRevision;
    state.fileRevisions.set("tasks.org", afterRevision);
    state.snapshotCounter += 1;
    stack.pop();
    (undo ? state.redo : state.undo).push(entry);
    return rpcResponse({
      changed: true,
      files: [{ path: "tasks.org", before_revision: beforeRevision, after_revision: afterRevision, changed: true }],
      actor: "shared-rpc-credential",
      actor_label: params.actor_label || null,
    });
  }
  state.undo = [];
  state.redo = [];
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
    methods.push("mutations.retry_scope", "command.preview", "history.undo", "history.redo", "node.edit_title");
    const treeMethods = state.methods || ["node.delete_subtree", "node.duplicate_subtree", "node.delete"];
    for (const method of treeMethods) if (!methods.includes(method)) methods.push(method);
  }
  const snapshot = makeSnapshot({
    vault: "TestVault",
    snapshotRevision: "snap-1",
    today: "2026-12-27",
    path: "tasks.org",
    revision: fullRevision(1, 240),
    nodes: initialNodes,
    views: [],
  });
  const server = createMockServer(snapshot, {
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
    retryScope: state.scope,
    capabilities: {
      vault: "TestVault",
      vault_id: "vault-tree",
      editing: state.editing,
      methods,
      limits: { view_page_default: 50, history_entries: 200, history_bytes: 20971520 },
    },
    handlers: {
      "view.query": (request, sharedState) => {
        const params = request.params || {};
        const isBoard = params.view === "board";
        return rpcResponse({
          view: params.view,
          label: isBoard ? "Board" : "List",
          layout: isBoard ? "board" : "list",
          query: "kind:task archived:false",
          today: "2026-12-27",
          known_revision: `snap-${sharedState.snapshotCounter}`,
          snapshot_revision: `snap-${sharedState.snapshotCounter}`,
          files: [makeFileRecord("tasks.org", fileRevision())],
          total: sharedState.nodes.length,
          offset: 0,
          limit: 50,
          returned: sharedState.nodes.length,
          has_more: false,
          next_cursor: null,
          grouped: true,
          groups: [{ label: isBoard ? "TO DO" : "Tasks", total: sharedState.nodes.length, nodes: sharedState.nodes.map((node) => clone(node)) }],
        });
      },
      "node.detail": (request, sharedState) => {
        const params = request.params || {};
        const node = sharedState.nodes.find((candidate) => candidate.id === params.id);
        if (!node) return rpcError(-32009, `node not found: ${params.id}`, { kind: "id", selector: params.id });
        return rpcResponse(detailForNode(node));
      },
      "command.preview": (request, sharedState) => {
        if (!sharedState.editing) return rpcError(-32601, "method not found");
        if (sharedState.previewError) {
          const error = sharedState.previewError;
          sharedState.previewError = null;
          return rpcError(error.code, error.message, error.data);
        }
        const params = request.params || {};
        const body = params.params || {};
        if (!["node.delete_subtree", "node.duplicate_subtree", "node.delete"].includes(params.command)) {
          return rpcError(-32602, "unregistered command method");
        }
        if (Object.prototype.hasOwnProperty.call(body, "retry_key") || Object.prototype.hasOwnProperty.call(body, "retry_scope")) {
          return rpcError(-32602, "preview must not contain a retry envelope");
        }
        const preview = previewFor(params.command, body);
        if (preview.error) return preview.error;
        return rpcResponse(preview.result);
      },
      "node.delete_subtree": (request, sharedState) => applyTreeMutation(request, sharedState),
      "node.duplicate_subtree": (request, sharedState) => applyTreeMutation(request, sharedState),
      "node.delete": (request, sharedState) => applyTreeMutation(request, sharedState),
      "history.undo": (request) => historyStep(true, request.params),
      "history.redo": (request) => historyStep(false, request.params),
      "vault.snapshot": () => rpcError(-32601, "method not found"),
      "node.edit_title": () => rpcError(-32601, "method not found"),
    },
  });

  function applyTreeMutation(request, sharedState) {
    if (!sharedState.editing) return rpcError(-32601, "method not found");
    const params = request.params || {};
    if (typeof params.retry_scope !== "string" || typeof params.retry_key !== "string") {
      return rpcError(-32602, "missing retry envelope");
    }
    if (params.retry_scope !== sharedState.scope) return rpcError(-32004, "retry scope does not match");
    const applied = applyTree(request.method, params);
    if (applied.error) return applied.error;
    return rpcResponse(applied.result);
  }

  Object.assign(server.state, state);
  state = server.state;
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
  return { doc, app, client, clock, win, server };
}

async function connect(harness) {
  harness.doc.getElementById("token").value = "secret-token";
  await click(harness.doc.getElementById("connect"));
  await settle();
  await settle();
}

function keydown(doc, target, code, extras = {}) {
  return press(target, code, extras);
}

function countSent(client, method) {
  return client.sent.filter((entry) => entry.method === method).length;
}

function sentOf(client, method) {
  return client.sent.filter((entry) => entry.method === method);
}

function selectedNodeId(app) {
  const key = app.state.selectedKey;
  const node = (app.state.workspace && app.state.workspace.nodes || []).find(
    (candidate) => candidate && `${candidate.path}\u0000${candidate.byte_start}` === key
  );
  return node ? node.id : null;
}

function selectRowByTitle(doc, title) {
  const rows = byClass(doc.getElementById("view"), "exp-row-open");
  const row = rows.find((candidate) => allText(candidate).includes(title));
  assert.ok(row, `row not found: ${title}`);
  return row;
}

test("registry, keys, palette and help separate subtree duplicate, delete and text copy without clashes", () => {
  const registry = Commands.createRegistry();
  const duplicate = registry.get("node.duplicate_subtree");
  const copy = registry.get("clipboard.copyText");
  const remove = registry.get("node.delete");
  assert.ok(duplicate && copy && remove);
  assert.equal(duplicate.mutation, true);
  assert.equal(copy.mutation, false);
  assert.equal(remove.destructive, true);
  assert.equal(remove.sharedDomain, true);
  assert.deepEqual(duplicate.bindings.map((b) => [b.chord, b.scope]), [["Alt+P", "global"]]);
  assert.deepEqual(copy.bindings.map((b) => [b.chord, b.scope]), [["y", "view"], ["y", "task"]]);
  assert.deepEqual(remove.bindings.map((b) => b.chord), ["Backspace", "d d"]);
  assert.equal(Commands.verifyDomainParity(Commands.SHARED_DOMAIN_COMMANDS).ok, true);
  const keymap = Keys.createKeymap({ registry, platform: "mac" });
  const effective = keymap.effective();
  assert.equal(effective.find((b) => b.chord === "Alt+P" && b.scope === "global").commandId, "node.duplicate_subtree");
  assert.equal(effective.find((b) => b.chord === "y" && b.scope === "view").commandId, "clipboard.copyText");
  assert.equal(effective.find((b) => b.chord === "p" && b.scope === "view").commandId, "node.set_priority");
  assert.equal(effective.find((b) => b.chord === "d d" && b.scope === "global").commandId, "node.delete");
  const context = baseContext({
    capabilities: allCapabilities({ delete: true, duplicate: true, copyText: true }),
    hasTarget: true,
    activeId: "parent",
  });
  const palette = Palette.createPaletteModel({
    registry,
    keymap,
    platform: "mac",
    getContext: () => context,
    onAnnounce: () => {},
  });
  palette.open();
  palette.setQuery("duplicate");
  assert.ok(palette.snapshot().results.visibleItems.some((item) => item.commandId === "node.duplicate_subtree"));
  palette.setQuery("copy task text");
  assert.ok(palette.snapshot().results.visibleItems.some((item) => item.commandId === "clipboard.copyText"));
  palette.setQuery("delete");
  assert.ok(palette.snapshot().results.visibleItems.some((item) => item.commandId === "node.delete"));
  const help = Help.buildHelpModel({ registry, keymap, context, platform: "mac" });
  const entry = (id) => help.entries.find((item) => item.commandId === id);
  assert.equal(entry("node.delete").enabled, true);
  assert.equal(entry("node.duplicate_subtree").enabled, true);
  assert.equal(entry("clipboard.copyText").enabled, true);
  assert.equal(entry("node.duplicate_subtree").keysLabel.includes("P"), true);
  assert.ok(help.contextNotes.some((note) => note.key.includes("d d") && /subtree/i.test(note.note)));
  assert.ok(help.contextNotes.some((note) => note.key === "Alt+P" && /UUIDv7/.test(note.note)));
  assert.ok(help.contextNotes.some((note) => note.key === "y" && /clipboard/i.test(note.note)));
});

test("dd deletes a subtree after exact preview confirmation and refreshes selection and undo history", async () => {
  const server = createTreeServer();
  const harness = setup(server, { pathname: "/tasks" });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.getElementById("view");
  await click(selectRowByTitle(doc, "Parent task"));
  await settle();
  const revision = fullRevision(1, 240);

  keydown(doc, view, "KeyD", { key: "d" });
  keydown(doc, view, "KeyD", { key: "d" });
  await settle();
  await settle();
  const preview = sentOf(client, "command.preview");
  assert.equal(preview.length, 1);
  assert.deepEqual(preview[0].params, {
    command: "node.delete_subtree",
    params: { id: "parent", expected_revisions: { "tasks.org": revision } },
  });
  assert.equal(sentOf(client, "node.delete_subtree").length, 0);
  assert.equal(server.state.writes, 0);
  const dialog = byClass(doc.getElementById("modal-root"), "exp-delete-confirm")[0];
  assert.ok(dialog);
  assert.equal(dialog.getAttribute("role"), "alertdialog");
  assert.equal(doc.getElementById("delete-confirm-title").textContent, "Delete task and sub-tasks?");
  assert.match(allText(dialog), /Delete “Parent task” and 1 descendant from tasks\.org/);
  assert.match(allText(dialog), /Risky selection/);
  const before = byClass(dialog, "exp-diff-before")[0];
  assert.ok(before);
  assert.match(before.textContent, /Parent task/);
  assert.match(before.textContent, /Child task/);
  assert.equal(doc.activeElement.id, "delete-confirm-cancel");
  await click(doc.getElementById("delete-confirm-cancel"));
  await settle();
  assert.equal(sentOf(client, "node.delete_subtree").length, 0);
  assert.equal(server.state.writes, 0);
  assert.equal(byClass(doc.getElementById("modal-root"), "exp-delete-confirm").length, 0);
  assert.match(doc.getElementById("announcer").textContent, /Delete cancelled/);
  assert.equal(selectedNodeId(app), "parent");

  keydown(doc, view, "KeyD", { key: "d" });
  keydown(doc, view, "KeyD", { key: "d" });
  await settle();
  await settle();
  await click(doc.getElementById("delete-confirm-accept"));
  await settle();
  await settle();
  await settle();
  const apply = sentOf(client, "node.delete_subtree");
  assert.equal(apply.length, 1);
  assert.equal(apply[0].params.retry_scope, "scope-1");
  assert.match(apply[0].params.retry_key, /^retry-/);
  assert.equal(apply[0].params.id, "parent");
  assert.equal(apply[0].params.actor_label, "browser-preview");
  assert.equal(apply[0].params.expected_revisions["tasks.org"], revision);
  assert.equal(
    server.state.nodes.some((node) => node.id === "parent" || node.id === "child"),
    false
  );
  assert.equal(server.state.nodes.length, 1);
  assert.equal(server.state.writes, 1);
  assert.ok(countSent(client, "view.query") >= 2);
  assert.equal(selectedNodeId(app), "sibling");
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(app.state.history.peekUndo().command, "node.delete_subtree");
  assert.equal(app.state.history.peekUndo().delete, true);
  assert.match(doc.getElementById("announcer").textContent, /Deleted “Parent task”/);
  const toast = byClass(doc.getElementById("toast-viewport"), "exp-toast")[0];
  assert.ok(toast);
  assert.match(allText(toast), /Deleted “Parent task”/);
  const undo = byClass(toast, "exp-toast-action")[0];
  assert.ok(undo);
  await click(undo);
  await settle();
  await settle();
  await settle();
  assert.equal(sentOf(client, "history.undo").length, 1);
  assert.equal(server.state.nodes.length, 3);
  assert.equal(app.state.history.undoCount(), 0);
  assert.equal(app.state.history.redoCount(), 1);
  assert.equal(selectedNodeId(app), "parent");
});

test("Alt+P duplicates with fresh IDs, selects the copy, and keeps y text copy separate", async () => {
  const server = createTreeServer();
  const harness = setup(server, { pathname: "/tasks" });
  const { doc, app, client, win } = harness;
  await connect(harness);
  const view = doc.getElementById("view");
  await click(selectRowByTitle(doc, "Parent task"));
  await settle();
  const originalRevision = fullRevision(1, 240);

  keydown(doc, view, "KeyP", { key: "π", altKey: true });
  await settle();
  await settle();
  await settle();
  const preview = sentOf(client, "command.preview");
  assert.equal(preview.length, 1);
  assert.deepEqual(preview[0].params, {
    command: "node.duplicate_subtree",
    params: { id: "parent", placement: "after", expected_revisions: { "tasks.org": originalRevision } },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(preview[0].params.params, "retry_key"), false);
  const apply = sentOf(client, "node.duplicate_subtree");
  assert.equal(apply.length, 1);
  assert.equal(apply[0].params.retry_scope, "scope-1");
  assert.match(apply[0].params.retry_key, /^retry-/);
  assert.equal(apply[0].params.placement, "after");
  assert.equal(apply[0].params.actor_label, "browser-preview");
  assert.equal(server.state.nodes.length, 5);
  const copyRoot = server.state.nodes.find((node) => !["parent", "child", "sibling"].includes(node.id));
  assert.ok(copyRoot);
  assert.match(copyRoot.id, /^0190f0f0-0000-7000-8000-/);
  const copyChild = server.state.nodes.find((node) => node.parent_id === copyRoot.id);
  assert.ok(copyChild);
  assert.notEqual(copyRoot.id, copyChild.id);
  assert.equal(selectedNodeId(app), copyRoot.id);
  assert.ok(allText(view).includes("Parent task"));
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(app.state.history.peekUndo().command, "node.duplicate_subtree");
  assert.equal(app.state.history.peekUndo().label, "Duplicate task");
  assert.match(doc.getElementById("announcer").textContent, /Duplicated “Parent task”/);
  const toast = byClass(doc.getElementById("toast-viewport"), "exp-toast")[0];
  assert.ok(toast);
  assert.match(allText(toast), /Duplicated “Parent task”/);
  assert.ok(byClass(toast, "exp-toast-action")[0]);

  // Text copy is separate: no preview/apply/write, only clipboard text.
  const beforeCopyCalls = client.sent.length;
  await click(selectRowByTitle(doc, "Sibling task"));
  await settle();
  keydown(doc, view, "KeyY", { key: "y" });
  await settle();
  assert.equal(client.sent.length, beforeCopyCalls);
  assert.equal(server.state.writes, 1);
  assert.equal(win.navigator.clipboard.writes.length, 1);
  assert.match(win.navigator.clipboard.writes[0], /Sibling task/);
  assert.match(win.navigator.clipboard.writes[0], /sibling/);
  assert.equal(sentOf(client, "node.duplicate_subtree").length, 1);

  // Editable, IME and modifier contexts do not trigger structural or text commands.
  const input = doc.getElementById("edit-title");
  input.value = "Sibling draft";
  input.focus();
  keydown(doc, input, "KeyY", { key: "y", editable: true });
  keydown(doc, input, "KeyD", { key: "d", editable: true });
  keydown(doc, input, "KeyD", { key: "d", editable: true });
  keydown(doc, view, "KeyD", { key: "d", isComposing: true });
  await settle();
  assert.equal(win.navigator.clipboard.writes.length, 1);
  assert.equal(sentOf(client, "node.delete_subtree").length, 0);
  assert.equal(server.state.writes, 1);

  // The shared row context menu exposes duplicate, copy text and delete items.
  const parentRow = byClass(view, "exp-row").find((row) => allText(row).includes("Parent task"));
  assert.ok(parentRow);
  const overflow = byClass(parentRow, "exp-row-overflow")[0];
  assert.ok(overflow);
  await click(overflow);
  await settle();
  const menu = doc.getElementById("context-menu");
  assert.ok(menu);
  assert.equal(menu.hidden, false);
  assert.equal(menu.getAttribute("role"), "menu");
  const commandIds = (host) =>
    allElements(host, (item) => item.getAttribute && item.getAttribute("role") === "menuitem").map(
      (item) => item.getAttribute("data-command-id")
    );
  const ids = commandIds(menu);
  assert.ok(ids.includes("node.duplicate_subtree"));
  assert.ok(ids.includes("clipboard.copyText"));
  assert.ok(ids.includes("node.delete"));
  const deleteItem = allElements(
    menu,
    (item) => item.getAttribute && item.getAttribute("data-command-id") === "node.delete"
  )[0];
  assert.ok(deleteItem);
  await click(deleteItem);
  await settle();
  await settle();
  assert.equal(sentOf(client, "command.preview").length, 2);
  assert.ok(byClass(doc.getElementById("modal-root"), "exp-delete-confirm")[0]);
  await click(doc.getElementById("delete-confirm-cancel"));
  await settle();
  const parentOpen = byClass(doc.getElementById("view"), "node").find((node) => allText(node).includes("Parent"));
  fire(parentOpen, "contextmenu", { button: 2 });
  await settle();
  const secondMenu = doc.getElementById("context-menu");
  assert.equal(secondMenu.hidden, false);
  const copyItem = allElements(
    secondMenu,
    (item) => item.getAttribute && item.getAttribute("data-command-id") === "clipboard.copyText"
  )[0];
  assert.ok(copyItem);
  await click(copyItem);
  await settle();
  assert.equal(win.navigator.clipboard.writes.length, 2);
  assert.match(win.navigator.clipboard.writes[1], /Parent task/);
  assert.equal(secondMenu.hidden, true);
  assert.equal(sentOf(client, "node.duplicate_subtree").length, 1);
});

test("held delete preview discards when another modal takes ownership and leaves Display focus and Escape intact", async () => {
  const server = createTreeServer({ large: false });
  const gates = [];
  const harness = setup(server, { pathname: "/tasks", gates });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.getElementById("view");
  await click(selectRowByTitle(doc, "Parent task"));
  await settle();
  const gate = createGate("command.preview", "before");
  gates.push(gate);
  keydown(doc, view, "KeyD", { key: "d" });
  keydown(doc, view, "KeyD", { key: "d" });
  await gate.entered;
  assert.equal(app.state.treePending && app.state.treePending.phase, "preview");
  await click(doc.getElementById("display-toggle"));
  await settle();
  assert.ok(app.state.displayModal);
  const modal = doc.getElementById("modal-root");
  assert.equal(byClass(modal, "exp-display-dialog").length, 1);
  assert.equal(byClass(modal, "exp-delete-confirm").length, 0);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("exp-modal-close"));
  const displayClose = doc.activeElement;

  gate.release();
  await settle();
  await settle();
  assert.equal(app.state.deleteConfirm, null);
  assert.equal(app.state.treePending, null);
  assert.equal(byClass(modal, "exp-delete-confirm").length, 0);
  assert.equal(byClass(modal, "exp-display-dialog").length, 1);
  assert.equal(doc.activeElement, displayClose);
  assert.match(doc.getElementById("announcer").textContent, /discarded because another dialog opened/);
  assert.equal(sentOf(client, "node.delete_subtree").length, 0);
  assert.equal(server.state.writes, 0);

  keydown(doc, doc.activeElement, "Tab", { key: "Tab" });
  assert.equal(Boolean(doc.activeElement.closest(".exp-display-dialog")), true);
  const escape = keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  await settle();
  assert.equal(app.state.displayModal, null);
  assert.equal(modal.children.length, 0);
  assert.equal(app.engine.topLayer(), null);
  assert.equal(app.state.backgroundInert, false);
  assert.equal(doc.activeElement, doc.getElementById("display-toggle"));
});

test("held delete preview stale refusal keeps stale state while Display keeps focus and suppresses interrupting feedback", async () => {
  const server = createTreeServer({ large: false });
  const gates = [];
  const harness = setup(server, { pathname: "/tasks", gates });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.getElementById("view");
  await click(selectRowByTitle(doc, "Parent task"));
  await settle();
  const gate = createGate("command.preview", "before");
  gates.push(gate);
  keydown(doc, view, "KeyD", { key: "d" });
  keydown(doc, view, "KeyD", { key: "d" });
  await gate.entered;
  await click(doc.getElementById("display-toggle"));
  await settle();
  const modal = doc.getElementById("modal-root");
  assert.equal(byClass(modal, "exp-display-dialog").length, 1);
  const displayClose = doc.activeElement;
  assert.ok(displayClose && displayClose.classList.contains("exp-modal-close"));
  server.state.revisionCounter = 2;
  server.state.fileRevisions.set("tasks.org", fullRevision(2, 400));
  gate.release();
  await settle();
  await settle();
  assert.equal(app.state.stale, true);
  assert.equal(doc.getElementById("stale").hidden, false);
  assert.match(doc.getElementById("stale").textContent, /Delete refused; this file changed/);
  assert.equal(app.state.deleteConfirm, null);
  assert.equal(app.state.treePending, null);
  assert.equal(byClass(modal, "exp-display-dialog").length, 1);
  assert.equal(byClass(modal, "exp-delete-confirm").length, 0);
  assert.equal(doc.activeElement, displayClose);
  assert.equal(byClass(doc.getElementById("lifecycle-feedback"), "exp-banner-danger").length, 0);
  assert.equal(doc.getElementById("live-assertive").textContent, "");
  assert.equal(allText(doc.getElementById("announcer")).includes("Delete refused"), false);
  assert.equal(sentOf(client, "node.delete_subtree").length, 0);
  assert.equal(server.state.writes, 0);
  const escape = keydown(doc, displayClose, "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  await settle();
  assert.equal(app.state.displayModal, null);
  assert.equal(modal.children.length, 0);
  assert.equal(doc.activeElement, doc.getElementById("display-toggle"));
  assert.equal(app.state.stale, true);
});

test("large warnings, stale refusals, lost replies and dirty drafts preserve state without replay", async () => {
  const server = createTreeServer({ large: true });
  const harness = setup(server, { pathname: "/tasks" });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.getElementById("view");
  await click(selectRowByTitle(doc, "Parent task"));
  await settle();
  keydown(doc, view, "Backspace", { key: "Backspace" });
  await settle();
  await settle();
  const dialog = byClass(doc.getElementById("modal-root"), "exp-delete-confirm")[0];
  assert.ok(dialog);
  assert.equal(doc.getElementById("delete-confirm-title").textContent, "Delete task and sub-tasks?");
  assert.match(allText(dialog), /Large selection: 23 nodes/);
  assert.match(allText(dialog), /and 22 descendants/);
  assert.match(allText(dialog), /Risky selection/);
  await click(doc.getElementById("delete-confirm-cancel"));
  await settle();
  assert.equal(sentOf(client, "node.delete_subtree").length, 0);
  assert.equal(server.state.writes, 0);

  // Start a title edit; subtree commands refuse and preserve the draft text.
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  const edit = doc.getElementById("edit-title");
  edit.value = "Parent draft";
  fire(edit, "input");
  keydown(doc, view, "KeyD", { key: "d" });
  keydown(doc, view, "KeyD", { key: "d" });
  keydown(doc, view, "KeyP", { key: "π", altKey: true });
  await settle();
  assert.equal(sentOf(client, "command.preview").length, 1);
  assert.equal(sentOf(client, "node.duplicate_subtree").length, 0);
  assert.equal(edit.value, "Parent draft");
  assert.equal(app.state.inlineEditor.draft, "Parent draft");
  assert.equal(app.state.localDrafts.get("parent"), "Parent draft");
  assert.equal(server.state.writes, 0);
  keydown(doc, edit, "Escape", { key: "Escape" });
  await settle();

  // Stale delete preview writes nothing, shows stale state and keeps selection.
  const staleServer = createTreeServer({ large: false });
  const staleHarness = setup(staleServer, {
    pathname: "/tasks",
    failures: [{ method: "command.preview", code: -32003, message: "tasks.org changed; reload before editing" }],
  });
  await connect(staleHarness);
  const staleView = staleHarness.doc.getElementById("view");
  await click(selectRowByTitle(staleHarness.doc, "Parent task"));
  await settle();
  keydown(staleHarness.doc, staleView, "KeyD", { key: "d" });
  keydown(staleHarness.doc, staleView, "KeyD", { key: "d" });
  await settle();
  await settle();
  assert.equal(byClass(staleHarness.doc.getElementById("modal-root"), "exp-delete-confirm").length, 0);
  assert.equal(sentOf(staleHarness.client, "node.delete_subtree").length, 0);
  assert.equal(staleServer.state.writes, 0);
  assert.equal(staleHarness.app.state.stale, true);
  assert.equal(selectedNodeId(staleHarness.app), "parent");
  assert.match(staleHarness.doc.getElementById("stale").textContent, /Delete refused; this file changed/);

  // Lost duplicate reply: keep state, block replay until explicit reload, then allow a new action.
  const lostServer = createTreeServer({ large: false });
  const lostHarness = setup(lostServer, {
    pathname: "/tasks",
    failures: [{ method: "node.duplicate_subtree", transport: true, message: "socket closed" }],
  });
  await connect(lostHarness);
  const lostView = lostHarness.doc.getElementById("view");
  await click(selectRowByTitle(lostHarness.doc, "Parent task"));
  await settle();
  keydown(lostHarness.doc, lostView, "KeyP", { key: "π", altKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(sentOf(lostHarness.client, "node.duplicate_subtree").length, 1);
  assert.equal(lostServer.state.writes, 0);
  assert.equal(lostHarness.app.state.stale, true);
  assert.equal(selectedNodeId(lostHarness.app), "parent");
  assert.match(
    lostHarness.doc.getElementById("live-assertive").textContent,
    /We couldn’t confirm the duplicate\. Check the file before trying again\./
  );
  assert.match(lostHarness.doc.getElementById("stale").textContent, /outcome is uncertain/);
  keydown(lostHarness.doc, lostView, "KeyP", { key: "π", altKey: true });
  await settle();
  await settle();
  assert.equal(sentOf(lostHarness.client, "node.duplicate_subtree").length, 1);
  assert.equal(sentOf(lostHarness.client, "command.preview").length, 1);
  await lostHarness.app.reloadCurrentRoute();
  await settle();
  await settle();
  keydown(lostHarness.doc, lostView, "KeyP", { key: "π", altKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(sentOf(lostHarness.client, "node.duplicate_subtree").length, 2);
  assert.equal(lostServer.state.writes, 1);
  assert.equal(lostServer.state.nodes.length, 5);
});

test("read-only and missing capability services refuse subtree commands with zero previews or writes", async () => {
  const readOnlyServer = createTreeServer({ editing: false });
  const readOnlyHarness = setup(readOnlyServer, { pathname: "/tasks" });
  await connect(readOnlyHarness);
  const readOnlyView = readOnlyHarness.doc.getElementById("view");
  await click(selectRowByTitle(readOnlyHarness.doc, "Parent task"));
  await settle();
  keydown(readOnlyHarness.doc, readOnlyView, "KeyD", { key: "d" });
  keydown(readOnlyHarness.doc, readOnlyView, "KeyD", { key: "d" });
  keydown(readOnlyHarness.doc, readOnlyView, "KeyP", { key: "π", altKey: true });
  await settle();
  assert.equal(sentOf(readOnlyHarness.client, "command.preview").length, 0);
  assert.equal(sentOf(readOnlyHarness.client, "node.delete_subtree").length, 0);
  assert.equal(sentOf(readOnlyHarness.client, "node.duplicate_subtree").length, 0);
  assert.equal(readOnlyServer.state.writes, 0);
  assert.equal(byClass(readOnlyHarness.doc.getElementById("modal-root"), "exp-delete-confirm").length, 0);

  const noMethodServer = createTreeServer({ methods: [] });
  const noMethodHarness = setup(noMethodServer, { pathname: "/tasks" });
  await connect(noMethodHarness);
  const noMethodView = noMethodHarness.doc.getElementById("view");
  await click(selectRowByTitle(noMethodHarness.doc, "Parent task"));
  await settle();
  keydown(noMethodHarness.doc, noMethodView, "KeyD", { key: "d" });
  keydown(noMethodHarness.doc, noMethodView, "KeyD", { key: "d" });
  keydown(noMethodHarness.doc, noMethodView, "KeyP", { key: "π", altKey: true });
  await settle();
  assert.equal(sentOf(noMethodHarness.client, "command.preview").length, 0);
  assert.equal(sentOf(noMethodHarness.client, "node.delete_subtree").length, 0);
  assert.equal(sentOf(noMethodHarness.client, "node.duplicate_subtree").length, 0);
  assert.equal(noMethodServer.state.writes, 0);
});

test("unmanaged nodes and missing explicit targets refuse locally without retargeting", async () => {
  const server = createTreeServer({ unmanaged: true });
  const harness = setup(server, { pathname: "/tasks" });
  const { doc, app, client, win } = harness;
  await connect(harness);
  const view = doc.getElementById("view");
  await click(selectRowByTitle(doc, "Sibling task"));
  await settle();
  assert.equal(selectedNodeId(app), "sibling");

  // Right-click the unmanaged row while a managed sibling was selected.
  const unmanagedRow = byClass(view, "exp-row").find((row) =>
    allText(row).includes("Unmanaged note")
  );
  assert.ok(unmanagedRow);
  const unmanagedOpen = byClass(unmanagedRow, "node")[0];
  fire(unmanagedOpen, "contextmenu");
  await settle();
  const host = doc.getElementById("context-menu");
  assert.equal(host.hidden, false);
  const items = allElements(
    host,
    (node) => node.getAttribute && node.getAttribute("role") === "menuitem"
  );
  const duplicateItem = items.find(
    (node) => node.getAttribute("data-command-id") === "node.duplicate_subtree"
  );
  const copyItem = items.find(
    (node) => node.getAttribute("data-command-id") === "clipboard.copyText"
  );
  const deleteItem = items.find(
    (node) => node.getAttribute("data-command-id") === "node.delete"
  );
  assert.ok(duplicateItem && copyItem && deleteItem);
  assert.equal(duplicateItem.getAttribute("aria-disabled"), "true");
  assert.equal(deleteItem.getAttribute("aria-disabled"), "true");
  assert.match(duplicateItem.getAttribute("title"), /no Org ID/);
  assert.match(deleteItem.getAttribute("title"), /no Org ID/);
  await click(deleteItem);
  await settle();
  assert.equal(sentOf(client, "command.preview").length, 0);
  assert.equal(sentOf(client, "node.delete_subtree").length, 0);
  assert.equal(sentOf(client, "node.delete").length, 0);
  assert.equal(server.state.writes, 0);
  assert.match(doc.getElementById("announcer").textContent, /no Org ID/);

  // Copy text works for the unmanaged row but omits an ID and task URL.
  await click(copyItem);
  await settle();
  assert.equal(win.navigator.clipboard.writes.length, 1);
  assert.match(win.navigator.clipboard.writes[0], /Unmanaged note/);
  assert.equal(win.navigator.clipboard.writes[0].includes("http://"), false);
  assert.equal(win.navigator.clipboard.writes[0].includes("tasks.org\u0000300"), false);
  assert.equal(win.navigator.clipboard.writes[0].includes("ID"), false);

  // Keyboard shortcuts on the selected unmanaged row also refuse with zero RPCs.
  await click(unmanagedOpen);
  await settle();
  keydown(doc, view, "KeyD", { key: "d" });
  keydown(doc, view, "KeyD", { key: "d" });
  keydown(doc, view, "KeyP", { key: "π", altKey: true });
  await settle();
  assert.equal(sentOf(client, "command.preview").length, 0);
  assert.equal(sentOf(client, "node.delete").length, 0);
  assert.equal(sentOf(client, "node.duplicate_subtree").length, 0);
  assert.equal(server.state.writes, 0);
  assert.match(doc.getElementById("announcer").textContent, /no Org ID/);
  assert.ok(selectedNodeId(app) === null);

  // Explicit missing targets never fall back to the currently selected managed node.
  await click(selectRowByTitle(doc, "Sibling task"));
  await settle();
  assert.equal(selectedNodeId(app), "sibling");
  await app.executeCommand(
    "node.delete",
    { kind: "nodes", ids: ["missing"], activeId: "missing", count: 1 },
    { source: "pointer", args: { nodeId: "missing" } }
  );
  await app.executeCommand(
    "node.delete",
    { kind: "nodes", ids: ["tasks.org\u0000300"], activeId: "tasks.org\u0000300", count: 1 },
    { source: "pointer", args: { nodeKey: "tasks.org\u0000missing" } }
  );
  await settle();
  assert.equal(sentOf(client, "command.preview").length, 0);
  assert.equal(sentOf(client, "node.delete").length, 0);
  assert.equal(server.state.writes, 0);
  assert.equal(selectedNodeId(app), "sibling");
  assert.match(doc.getElementById("announcer").textContent, /Select a task/);
});

test("shared context menu keyboard navigation restores row focus for Escape, copy and duplicate", async () => {
  const server = createTreeServer();
  const harness = setup(server, { pathname: "/tasks" });
  const { doc, app, client, win } = harness;
  await connect(harness);
  const view = doc.getElementById("view");
  const parentOpen = selectRowByTitle(doc, "Parent task");
  await click(parentOpen);
  await settle();

  const openWithKeyboard = async () => {
    const row = selectRowByTitle(doc, "Parent task");
    row.focus();
    keydown(doc, row, "F10", { key: "F10", shiftKey: true });
    await settle();
    const host = doc.getElementById("context-menu");
    assert.ok(host);
    assert.equal(host.hidden, false);
    return host;
  };
  let host = await openWithKeyboard();
  assert.ok(app.state.contextMenu);
  const menuItems = () =>
    allElements(host, (node) => node.getAttribute && node.getAttribute("role") === "menuitem");
  let items = menuItems();
  assert.ok(items.length >= 3);
  const firstEnabled = items.find((item) => item.getAttribute("aria-disabled") !== "true");
  assert.ok(firstEnabled);
  assert.equal(doc.activeElement, firstEnabled);
  const startIndex = items.indexOf(firstEnabled);
  keydown(doc, doc.activeElement, "ArrowDown", { key: "ArrowDown" });
  assert.equal(doc.activeElement, items[(startIndex + 1) % items.length]);
  keydown(doc, doc.activeElement, "End", { key: "End" });
  assert.equal(doc.activeElement, items[items.length - 1]);
  keydown(doc, doc.activeElement, "Home", { key: "Home" });
  assert.equal(doc.activeElement, items[0]);
  keydown(doc, doc.activeElement, "ArrowUp", { key: "ArrowUp" });
  assert.equal(doc.activeElement, items[items.length - 1]);
  keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.state.contextMenu, null);
  assert.equal(host.hidden, true);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  assert.match(allText(doc.activeElement), /Parent task/);

  // Copy from the context menu restores focus to the row after copying text.
  host = await openWithKeyboard();
  const copyItem = allElements(
    host,
    (node) => node.getAttribute && node.getAttribute("data-command-id") === "clipboard.copyText"
  )[0];
  assert.ok(copyItem);
  await click(copyItem);
  await settle();
  assert.equal(win.navigator.clipboard.writes.length, 1);
  assert.match(win.navigator.clipboard.writes[0], /Parent task/);
  assert.equal(host.hidden, true);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  assert.match(allText(doc.activeElement), /Parent task/);
  assert.equal(sentOf(client, "node.duplicate_subtree").length, 0);

  // Duplicate from the context menu selects and focuses the created copy.
  host = await openWithKeyboard();
  const duplicateItem = allElements(
    host,
    (node) => node.getAttribute && node.getAttribute("data-command-id") === "node.duplicate_subtree"
  )[0];
  assert.ok(duplicateItem);
  await click(duplicateItem);
  await settle();
  await settle();
  await settle();
  assert.equal(sentOf(client, "node.duplicate_subtree").length, 1);
  const copyRoot = server.state.nodes.find(
    (node) => node.id && !["parent", "child", "sibling"].includes(node.id)
  );
  assert.ok(copyRoot);
  assert.equal(selectedNodeId(app), copyRoot.id);
  assert.equal(host.hidden, true);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  assert.match(allText(doc.activeElement), /Parent task/);
});

test("legacy node.delete-only and partial duplicate-only capabilities stay explicit", async () => {
  const legacyServer = createTreeServer({ methods: ["node.delete"] });
  const legacy = setup(legacyServer, { pathname: "/tasks" });
  await connect(legacy);
  const legacyView = legacy.doc.getElementById("view");
  await click(selectRowByTitle(legacy.doc, "Sibling task"));
  await settle();
  assert.equal(legacy.app.state.capabilities.methods.includes("node.delete"), true);
  assert.equal(legacy.app.state.capabilities.methods.includes("node.delete_subtree"), false);
  keydown(legacy.doc, legacyView, "Backspace", { key: "Backspace" });
  await settle();
  await settle();
  const legacyPreview = sentOf(legacy.client, "command.preview");
  assert.equal(legacyPreview.length, 1);
  assert.equal(legacyPreview[0].params.command, "node.delete");
  assert.equal(legacyPreview[0].params.params.id, "sibling");
  assert.ok(legacy.doc.getElementById("delete-confirm-accept"));
  await click(legacy.doc.getElementById("delete-confirm-accept"));
  await settle();
  await settle();
  await settle();
  assert.equal(sentOf(legacy.client, "node.delete").length, 1);
  assert.equal(legacyServer.state.nodes.some((node) => node.id === "sibling"), false);
  assert.equal(legacy.app.state.history.peekUndo().command, "node.delete");

  await click(selectRowByTitle(legacy.doc, "Parent task"));
  await settle();
  const beforeDupPreview = sentOf(legacy.client, "command.preview").length;
  keydown(legacy.doc, legacyView, "KeyP", { key: "π", altKey: true });
  await settle();
  assert.equal(sentOf(legacy.client, "command.preview").length, beforeDupPreview);
  assert.equal(sentOf(legacy.client, "node.duplicate_subtree").length, 0);

  const dupServer = createTreeServer({ methods: ["node.duplicate_subtree"] });
  const dup = setup(dupServer, { pathname: "/tasks" });
  await connect(dup);
  const dupView = dup.doc.getElementById("view");
  await click(selectRowByTitle(dup.doc, "Parent task"));
  await settle();
  keydown(dup.doc, dupView, "KeyD", { key: "d" });
  keydown(dup.doc, dupView, "KeyD", { key: "d" });
  await settle();
  assert.equal(sentOf(dup.client, "command.preview").length, 0);
  assert.equal(sentOf(dup.client, "node.delete_subtree").length, 0);
  assert.equal(sentOf(dup.client, "node.delete").length, 0);
  assert.equal(dupServer.state.writes, 0);
  keydown(dup.doc, dupView, "KeyP", { key: "π", altKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(sentOf(dup.client, "node.duplicate_subtree").length, 1);
  assert.equal(dupServer.state.writes, 1);
});

test("deleting from detail returns to the invoking view and selects the nearest neighbor instead of the first row", async () => {
  const server = createTreeServer();
  const harness = setup(server, { pathname: "/tasks" });
  const { doc, app, client } = harness;
  await connect(harness);
  await click(selectRowByTitle(doc, "Sibling task"));
  await settle();
  await app.executeCommand(
    "detail.open",
    { kind: "nodes", ids: ["sibling"], activeId: "sibling", count: 1 },
    { source: "key", args: {} }
  );
  await settle();
  await settle();
  assert.equal(app.state.route.kind, "detail");
  assert.equal(app.state.route.orgId, "sibling");
  const view = doc.getElementById("view");
  keydown(doc, view, "KeyD", { key: "d" });
  keydown(doc, view, "KeyD", { key: "d" });
  await settle();
  await settle();
  const dialog = byClass(doc.getElementById("modal-root"), "exp-delete-confirm")[0];
  assert.ok(dialog);
  await click(doc.getElementById("delete-confirm-accept"));
  await settle();
  await settle();
  await settle();
  await settle();
  assert.equal(countSent(client, "node.delete_subtree"), 1);
  assert.equal(server.state.nodes.some((node) => node.id === "sibling"), false);
  assert.equal(app.state.route.kind, "view");
  assert.equal(selectedNodeId(app), "child");
  assert.equal(doc.activeElement && doc.activeElement.classList.contains("node"), true);
  assert.equal(selectedNodeId(app) === "parent", false);
});
