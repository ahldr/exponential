"use strict";

const assert = require("node:assert/strict");
const { test } = require("./test-helpers/test.js");
const {
  allElements,
  allText,
  click,
  configureWindow,
  createClock,
  createDocument,
  fire,
  memoryStorage,
  press,
  settle,
} = require("./test-helpers/dom.js");

const { createApp, RECONNECT_INTERVAL_MS } = require("./test-helpers/client.js");

const {
  clone,
  createGate,
  createGatedClient,
  createMockServer,
  makeFileRecord,
  makeNode,
  makeNodeDetail,
  makeSnapshot,
  rpcError,
  rpcResponse,
} = require("./test-helpers/rpc.js");

const INITIAL_TASKS = "* TODO Existing task\n:PROPERTIES:\n:ID: task-1\n:END:\n";
const INITIAL_INBOX = "#+TODO: INBOX TODO | DONE\r\n* INBOX Existing\r\n";

const DEFAULT_CAPTURE_METHODS = [
  "vault.snapshot",
  "vault.files",
  "mutations.retry_scope",
  "node.edit_title",
  "inbox.capture",
  "node.create",
  "command.preview",
  "history.undo",
  "history.redo",
];

function captureSnapshot(options = {}) {
  const inboxRevision = options.inboxRevision || "rev-inbox-1";
  const tasksRevision = options.tasksRevision || "rev-tasks-1";
  return makeSnapshot({
    vault: "TestVault",
    snapshotRevision: options.snapshotRevision || "snap-1",
    today: "2026-12-27",
    editing: options.editing !== false,
    files: [
      makeFileRecord("inbox.org", inboxRevision, {
        capture_state: "INBOX",
        active_states: ["INBOX", "TODO"],
      }),
      makeFileRecord("tasks.org", tasksRevision, {
        capture_state: "TODO",
        active_states: ["TODO", "NEXT", "DONE"],
      }),
    ],
    nodes: options.nodes || [
      makeNode({
        path: "inbox.org",
        line: 2,
        byte_start: 37,
        byte_end: 48,
        level: 1,
        id: "task-inbox",
        title: "Existing",
        keyword: "INBOX",
        priority: null,
        exp_key: null,
        tags: [],
        epic: "",
      }),
      makeNode({
        path: "tasks.org",
        line: 1,
        byte_start: 0,
        byte_end: 24,
        level: 1,
        id: "task-1",
        title: "Existing task",
        keyword: "TODO",
        priority: null,
        exp_key: null,
        tags: [],
        epic: "",
      }),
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
        sections: [{ label: "inbox.org", items: [0] }, { label: "tasks.org", items: [1] }],
      },
      {
        id: "list",
        label: "List",
        query: "kind:task archived:false",
        layout: "list",
        sections: [{ label: null, items: [0, 1] }],
      },
    ],
  });
}

function currentRevision(state, path) {
  const file = state.snapshot.files.find((entry) => entry.path === path);
  return file ? file.revision : null;
}

function planCapture(state, method, params, id) {
  const path = params.path;
  const source = state.contents[path];
  if (source === undefined) {
    return { error: { code: -32602, message: `Org file not found in vault: ${path}` } };
  }
  const expected = params.expected_revisions && params.expected_revisions[path];
  if (!expected || expected !== currentRevision(state, path)) {
    return {
      error: { code: -32003, message: `${path} changed; inspect the source again` },
    };
  }
  if (method === "inbox.capture") {
    const file = state.snapshot.files.find((entry) => entry.path === path);
    const keyword =
      file && file.capture_state === "TODO"
        ? "TODO"
        : file && file.capture_state === "INBOX"
          ? "INBOX"
          : "TODO";
    const duplicate = state.snapshot.nodes.some(
      (node) =>
        node.path === path &&
        node.title === params.title &&
        node.keyword === keyword &&
        node.level === 1 &&
        !node.parent_id &&
        !node.id
    );
    const eol = source.includes("\r\n") ? "\r\n" : "\n";
    const separator = source === "" || source.endsWith("\n") ? "" : eol;
    const after = duplicate ? source : `${source}${separator}* ${keyword} ${params.title}${eol}`;
    return {
      changed: !duplicate,
      path,
      keyword,
      title: params.title,
      after,
      revision: "rev-pending",
    };
  }
  if (method === "node.create") {
    if (
      params.id &&
      (state.snapshot.nodes.some((node) => node.id === params.id) ||
        source.includes(`:ID: ${params.id}\n`))
    ) {
      const existing = state.snapshot.nodes.find((node) => node.id === params.id);
      const existingPath = (existing && existing.path) || path;
      const existingLine = (existing && existing.line) || 1;
      return {
        error: {
          code: -32003,
          message: `generated task ID already exists at ${existingPath}:${existingLine}`,
        },
      };
    }
    const file = state.snapshot.files.find((entry) => entry.path === path);
    const active = file && Array.isArray(file.active_states) ? file.active_states : ["TODO"];
    if (!active.includes(params.state)) {
      return {
        error: {
          code: -32602,
          message: `state ${JSON.stringify(params.state)} is not a declared active workflow state`,
        },
      };
    }
    const idValue =
      params.id ||
      `01940000-0000-7000-8000-${String(state.snapshot.nodes.length).padStart(12, "0")}`;
    const eol = source.includes("\r\n") ? "\r\n" : "\n";
    const priorityFlag = params.priority
      ? ` [#${params.priority === "high" ? "A" : params.priority === "medium" ? "B" : "C"}]`
      : "";
    const managedBlock = (level) =>
      `${"*".repeat(level)} ${params.state}${priorityFlag} ${params.title}${eol}` +
      `:PROPERTIES:${eol}:ID: ${idValue}${eol}:EXP_TYPE: task${eol}:END:${eol}`;
    const placement = params.placement || "end_of_file";
    let after;
    let insertedLevel = 1;
    if (placement === "end_of_file") {
      const separator = source === "" || source.endsWith("\n") ? "" : eol;
      after = `${source}${separator}${managedBlock(1)}`;
    } else {
      if (!params.anchor_id || !source.includes(`:ID: ${params.anchor_id}`)) {
        return { error: { code: -32602, message: "create anchor was not found in the file" } };
      }
      const spans = [];
      let start = 0;
      while (start < source.length) {
        const nl = source.indexOf("\n", start);
        const end = nl === -1 ? source.length : nl + 1;
        const contentEnd =
          nl === -1 ? source.length : nl > start && source[nl - 1] === "\r" ? nl - 1 : nl;
        spans.push({ start, end, content: source.slice(start, contentEnd) });
        if (nl === -1) break;
        start = nl + 1;
      }
      const idLine = spans.findIndex((span) =>
        span.content.trim().startsWith(`:ID: ${params.anchor_id}`)
      );
      let anchorIndex = -1;
      for (let index = idLine; index >= 0; index -= 1) {
        if (/^\*+ /.test(spans[index].content)) {
          anchorIndex = index;
          break;
        }
      }
      if (anchorIndex < 0) {
        return { error: { code: -32602, message: "create anchor was not found in the file" } };
      }
      const anchorLevel = /^\*+/.exec(spans[anchorIndex].content)[0].length;
      let subtreeEnd = source.length;
      for (let index = anchorIndex + 1; index < spans.length; index += 1) {
        const match = /^(\*+) /.exec(spans[index].content);
        if (match && match[1].length <= anchorLevel) {
          subtreeEnd = spans[index].start;
          break;
        }
      }
      insertedLevel = placement === "last_child" ? anchorLevel + 1 : anchorLevel;
      const insertAt = placement === "before" ? spans[anchorIndex].start : subtreeEnd;
      const prefix = insertAt > 0 && !source.slice(0, insertAt).endsWith("\n") ? eol : "";
      after =
        source.slice(0, insertAt) + prefix + managedBlock(insertedLevel) + source.slice(insertAt);
    }
    return {
      changed: true,
      path,
      keyword: params.state,
      title: params.title,
      id: idValue,
      priority: params.priority || null,
      after,
      revision: "rev-pending",
      level: insertedLevel,
    };
  }
  return { error: { code: -32601, message: "method not found" } };
}

function applyCapturePlan(state, method, params, plan) {
  const beforeSnapshot = clone(state.snapshot);
  const beforeContents = clone(state.contents);
  const beforeRevision = currentRevision(state, params.path);
  state.writes += 1;
  const next = `rev-${state.writes + 1}`;
  state.contents[params.path] = plan.after;
  const snapshot = clone(state.snapshot);
  snapshot.snapshot_revision = `snap-${state.writes + 1}`;
  const file = snapshot.files.find((entry) => entry.path === params.path);
  file.revision = next;
  if (method === "inbox.capture") {
    const linesBefore = plan.after.split(/\r?\n/).length;
    snapshot.nodes.push(
      makeNode({
        path: params.path,
        line: Math.max(1, linesBefore - 2),
        byte_start: plan.after.length - plan.title.length,
        byte_end: plan.after.length,
        level: 1,
        id: null,
        title: params.title,
        keyword: plan.keyword,
        priority: null,
        exp_key: null,
        tags: [],
        epic: "",
      })
    );
  } else if (method === "node.create") {
    snapshot.nodes.push(
      makeNode({
        path: params.path,
        line: 1,
        byte_start: plan.after.length,
        byte_end: plan.after.length,
        level: plan.level || 1,
        id: plan.id,
        title: params.title,
        keyword: params.state,
        priority:
          params.priority === "high"
            ? "A"
            : params.priority === "medium"
              ? "B"
              : params.priority === "low"
                ? "C"
                : null,
        exp_key: null,
        tags: [],
        epic: "",
      })
    );
  }
  state.snapshot = snapshot;
  const files = [
    {
      path: params.path,
      before_revision: beforeRevision,
      after_revision: next,
      changed: true,
    },
  ];
  state.undo.push({
    snapshot: beforeSnapshot,
    contents: beforeContents,
    files,
    path: params.path,
    beforeRevision,
    afterRevision: next,
  });
  state.redo = [];
  const result = {
    changed: true,
    path: params.path,
    revision: next,
    files,
    undo_token: `undo-${state.writes}`,
    title: params.title,
    state: plan.keyword,
  };
  if (method === "node.create") {
    result.id = plan.id;
    if (params.priority) result.priority = params.priority;
  }
  return result;
}

function createServer(options = {}) {
  const capabilities =
    options.capabilities ||
    {
      vault: "TestVault",
      vault_id: "vault-1",
      editing: options.editing !== false,
      previews: true,
      undo: true,
      methods: DEFAULT_CAPTURE_METHODS,
      limits: { history_entries: 200, history_bytes: 20 * 1024 * 1024 },
    };
  const handlers = {
    "view.query": (request, state) => {
      if (
        request.params &&
        request.params.known_revision === state.snapshot.snapshot_revision
      ) {
        return rpcResponse(
          {
            unchanged: true,
            snapshot_revision: state.snapshot.snapshot_revision,
            today: "2026-12-27",
          },
          request.id
        );
      }
      const hidden = Boolean(options.hideInboxFromView);
      const files = hidden
        ? state.snapshot.files.filter((file) => file.path !== "inbox.org")
        : state.snapshot.files;
      let nodes = hidden
        ? state.snapshot.nodes.filter((node) => node.path !== "inbox.org")
        : state.snapshot.nodes;
      if (options.omitNodeTitle) {
        nodes = nodes.filter((node) => node.title !== options.omitNodeTitle);
      }
      return rpcResponse(
        {
          snapshot_revision: state.snapshot.snapshot_revision,
          known_revision: state.snapshot.snapshot_revision,
          today: "2026-12-27",
          files,
          query: "archived:false",
          total: nodes.length,
          returned: nodes.length,
          has_more: false,
          grouped: false,
          nodes,
        },
        request.id
      );
    },
    "vault.files": (request, state) => {
      if (options.filesError) {
        return rpcError(-32008, options.filesError, undefined, request.id);
      }
      return rpcResponse(
        {
          vault: "TestVault",
          snapshot_revision: state.snapshot.snapshot_revision,
          today: "2026-12-27",
          files: state.snapshot.files,
        },
        request.id
      );
    },
    "node.detail": (request, state) => {
      const id = request.params && (request.params.id || request.params.key);
      const node = state.snapshot.nodes.find((entry) => entry.id === id);
      if (!node) return rpcError(-32009, `node id not found: ${id}`, undefined, request.id);
      const file =
        state.snapshot.files.find((entry) => entry.path === node.path) ||
        makeFileRecord(node.path, currentRevision(state, node.path));
      return rpcResponse(
        makeNodeDetail(node, file, {
          vault: "TestVault",
          workflow: {
            supported: true,
            declaration: "#+TODO: OPEN REVIEW | DONE",
            active: ["OPEN", "REVIEW"],
            terminal: ["DONE"],
          },
        }),
        request.id
      );
    },
    "command.preview": (request, state) => {
      const params = request.params || {};
      if (
        params.params &&
        (Object.prototype.hasOwnProperty.call(params.params, "retry_key") ||
          Object.prototype.hasOwnProperty.call(params.params, "retry_scope"))
      ) {
        return rpcError(-32602, "preview must not contain a retry envelope", undefined, request.id);
      }
      if (!["inbox.capture", "node.create"].includes(params.command)) {
        return rpcError(-32602, "unregistered command method", undefined, request.id);
      }
      const plan = planCapture(state, params.command, params.params || {}, request.id);
      if (plan.error) return rpcError(plan.error.code, plan.error.message, undefined, request.id);
      const beforeLength = state.contents[plan.path].length;
      return rpcResponse(
        {
          command: params.command,
          changed: plan.changed,
          path: plan.path,
          state: plan.keyword,
          title: plan.title,
          ...(plan.id ? { id: plan.id } : {}),
          files: [
            {
              path: plan.path,
              revision: currentRevision(state, plan.path),
              after_revision: plan.changed ? "preview-rev" : currentRevision(state, plan.path),
              changed: plan.changed,
              hunks: plan.changed
                ? [
                    {
                      before_start: beforeLength,
                      before_end: beforeLength,
                      after_start: beforeLength,
                      after_end: plan.after.length,
                      before: "",
                      after: plan.after.slice(beforeLength),
                    },
                  ]
                : [],
            },
          ],
        },
        request.id
      );
    },
    "inbox.capture": (request, state) => applyCaptureRequest(request, state),
    "node.create": (request, state) => applyCaptureRequest(request, state),
    "history.undo": (request, state) => applyHistoryRequest(request, state, true),
    "history.redo": (request, state) => applyHistoryRequest(request, state, false),
  };
  if (options.snapshotTooLarge) {
    handlers["vault.snapshot"] = (request) =>
      rpcError(-32008, "response too large; request may have executed", undefined, request.id);
  }
  const server = createMockServer(captureSnapshot(options), {
    vaultId: "vault-1",
    retryScope: "scope-1",
    commands: ["node.create", "inbox.capture", "node.edit_title", "node.set_workflow_state"],
    capabilities,
    handlers,
  });
  server.state.contents = {
    "inbox.org":
      options.inboxContent !== undefined ? options.inboxContent : INITIAL_INBOX,
    "tasks.org":
      options.tasksContent !== undefined ? options.tasksContent : INITIAL_TASKS,
  };
  server.state.undo = [];
  server.state.redo = [];
  return server;
}

function applyCaptureRequest(request, state) {
  const params = request.params || {};
  if (params.retry_scope !== "scope-1") {
    return rpcError(-32004, "retry scope does not match", undefined, request.id);
  }
  if (typeof params.retry_key !== "string" || !params.retry_key) {
    return rpcError(-32602, "retry_key is required", undefined, request.id);
  }
  const fingerprint = JSON.stringify({ method: request.method, params });
  const prior = state.ledger.get(params.retry_key);
  if (prior) {
    if (prior.fingerprint !== fingerprint) {
      return rpcError(
        -32004,
        "retry key already used for a different request",
        undefined,
        request.id
      );
    }
    if (prior.error) {
      return rpcError(prior.error.code, prior.error.message, prior.error.data, request.id);
    }
    return rpcResponse(prior.result, request.id);
  }
  const plan = planCapture(state, request.method, params, request.id);
  if (plan.error) {
    state.ledger.set(params.retry_key, { fingerprint, error: plan.error });
    return rpcError(plan.error.code, plan.error.message, plan.error.data, request.id);
  }
  if (!plan.changed) {
    const result = {
      changed: false,
      path: params.path,
      state: plan.keyword,
      title: params.title,
      revision: currentRevision(state, params.path),
      files: [
        {
          path: params.path,
          before_revision: currentRevision(state, params.path),
          after_revision: currentRevision(state, params.path),
          changed: false,
        },
      ],
    };
    state.ledger.set(params.retry_key, { fingerprint, result });
    return rpcResponse(result, request.id);
  }
  const result = applyCapturePlan(state, request.method, params, plan);
  state.ledger.set(params.retry_key, { fingerprint, result });
  return rpcResponse(result, request.id);
}

function applyHistoryRequest(request, state, undo) {
  const params = request.params || {};
  if (params.retry_scope !== "scope-1") {
    return rpcError(-32004, "retry scope does not match", undefined, request.id);
  }
  if (typeof params.retry_key !== "string") {
    return rpcError(-32602, "retry_key is required", undefined, request.id);
  }
  const fingerprint = JSON.stringify({ method: request.method, params });
  const prior = state.ledger.get(params.retry_key);
  if (prior) {
    if (prior.fingerprint !== fingerprint) {
      return rpcError(-32004, "retry key reused", undefined, request.id);
    }
    if (prior.error) {
      return rpcError(prior.error.code, prior.error.message, prior.error.data, request.id);
    }
    return rpcResponse(prior.result, request.id);
  }
  const from = undo ? state.undo : state.redo;
  const to = undo ? state.redo : state.undo;
  const entry = from.pop();
  if (!entry) {
    const error = {
      code: -32602,
      message: undo ? "nothing to undo" : "nothing to redo",
    };
    state.ledger.set(params.retry_key, { fingerprint, error });
    return rpcError(error.code, error.message, error.data, request.id);
  }
  state.snapshot = clone(entry.snapshot);
  state.contents = clone(entry.contents);
  to.push(entry);
  const result = {
    changed: true,
    files: entry.files.map((file) => ({
      path: file.path,
      before_revision: undo ? file.after_revision : file.before_revision,
      after_revision: undo ? file.before_revision : file.after_revision,
      changed: true,
    })),
  };
  state.ledger.set(params.retry_key, { fingerprint, result });
  return rpcResponse(result, request.id);
}

function setup(server, options = {}) {
  const doc = createDocument(options.pathname || "/");
  const clock = createClock();
  const storage = options.storage || memoryStorage();
  const client = createGatedClient(server, options);
  const win = configureWindow(doc, {
    platform: options.platform,
    storage: storage,
    retryPrefix: options.retryPrefix || "retry",
    innerWidth: options.innerWidth,
  });
  let randomCounter = 0;
  win.crypto.getRandomValues = (bytes) => {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = (++randomCounter * 17) % 256;
    return bytes;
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
    now: () => new Date(2026, 11, 27, 12, 0, 0),
  });
  return { doc, app, client, clock, storage, win };
}

async function connect(harness) {
  harness.doc.getElementById("token").value = "secret-token";
  await click(harness.doc.getElementById("connect"));
  await settle();
}

function countSent(client, method) {
  return client.sent.filter((entry) => entry.method === method).length;
}

function keydown(doc, target, code, extras = {}) {
  return press(target, code, extras);
}

function openViaKey(harness) {
  const view = harness.doc.getElementById("view");
  view.focus();
  const event = keydown(harness.doc, view, "KeyC", { key: "c" });
  assert.equal(event.defaultPrevented, true);
  return event;
}

function typeTitle(harness, value) {
  const input = harness.doc.getElementById("composer-title");
  assert.ok(input, "missing composer title input");
  input.value = value;
  input.selectionStart = value.length;
  input.selectionEnd = value.length;
  fire(input, "input");
}

function selectValue(element, value) {
  element.value = value;
  fire(element, "change");
}

function composerText(harness) {
  return allText(harness.doc.getElementById("modal-root"));
}

function pressModEnter(harness) {
  const input = harness.doc.getElementById("composer-title");
  return keydown(harness.doc, input, "Enter", { key: "Enter", metaKey: true });
}

test("c and New task open the accessible composer focused on Title with destination and keyword shown before submit", async () => {
  const server = createServer();
  const harness = setup(server);
  await connect(harness);
  const newTask = harness.doc.getElementById("new-task");
  assert.equal(newTask.disabled, false);
  const firstRow = allElements(
    harness.doc.getElementById("view"),
    (entry) => entry.classList && entry.classList.contains("node")
  )[0];
  await click(firstRow);
  await settle();
  const selectedBefore = harness.app.state.selectedKey;

  await click(newTask);
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  const dialog = harness.doc.getElementById("composer-dialog");
  assert.ok(dialog);
  assert.equal(dialog.getAttribute("role"), "dialog");
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  assert.equal(harness.doc.activeElement, harness.doc.getElementById("composer-title"));
  assert.ok(composerText(harness).includes("Goes to INBOX"));
  assert.ok(composerText(harness).includes("inbox.org"));
  assert.equal(harness.doc.getElementById("composer-priority"), null, "secondary fields stay folded");
  assert.equal(harness.doc.getElementById("composer-state"), null);

  harness.doc.getElementById("composer-properties-toggle").click();
  await settle();
  assert.ok(harness.doc.getElementById("composer-priority"));
  assert.ok(harness.doc.getElementById("composer-state"));
  selectValue(harness.doc.getElementById("composer-priority"), "high");
  assert.ok(composerText(harness).includes("Managed task"));
  assert.ok(composerText(harness).includes("UUIDv7"));

  selectValue(harness.doc.getElementById("composer-destination"), "tasks.org");
  assert.ok(composerText(harness).includes("Goes to TODO"));
  assert.equal(harness.doc.getElementById("composer-priority").value, "high");

  typeTitle(harness, "Fresh title");
  const escape = keydown(harness.doc, harness.doc.activeElement, "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  assert.ok(composerText(harness).includes("Save draft"));
  assert.ok(composerText(harness).includes("Discard"));
  assert.ok(composerText(harness).includes("Continue editing"));
  await click(harness.doc.getElementById("composer-continue"));
  await settle();
  assert.equal(harness.doc.activeElement, harness.doc.getElementById("composer-title"));
  // Clear the dirty content so Esc closes cleanly and returns to the interrupted view.
  typeTitle(harness, "");
  selectValue(harness.doc.getElementById("composer-priority"), "");
  typeTitle(harness, "");
  const closeEsc = keydown(harness.doc, harness.doc.getElementById("composer-title"), "Escape", { key: "Escape" });
  assert.equal(closeEsc.defaultPrevented, true);
  await settle();
  assert.equal(harness.app.engine.topLayer(), null);
  assert.equal(harness.doc.getElementById("modal-root").children.length, 0);
  assert.equal(harness.app.state.selectedKey, selectedBefore);
  assert.equal(harness.doc.activeElement.classList.contains("node"), true);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);
  assert.equal(server.state.writes, 0);
});

test("quick capture previews then applies one CRLF unmanaged append without ID or drawer, saves history and restores focus", async () => {
  const gates = [];
  const server = createServer();
  const harness = setup(server, { gates });
  await connect(harness);
  // Select a row first so focus returns to the interrupted view.
  const view = harness.doc.getElementById("view");
  const node = allElements(view, (entry) => entry.classList && entry.classList.contains("node"))[0];
  await click(node);
  await settle();
  const before = server.state.contents["inbox.org"];

  openViaKey(harness);
  await settle();
  typeTitle(harness, "  Buy milk  ");
  const gate = createGate("inbox.capture", "after");
  const previewGate = createGate("command.preview", "before");
  gates.push(gate, previewGate);

  pressModEnter(harness);
  await previewGate.entered;
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);
  assert.equal(harness.doc.getElementById("composer-submit").disabled, true);
  assert.equal(harness.doc.getElementById("composer-dialog").getAttribute("aria-busy"), "true");
  assert.equal(harness.doc.getElementById("composer-status").textContent.includes("Saving"), false);

  // Duplicate submits are suppressed while pending.
  pressModEnter(harness);
  await click(harness.doc.getElementById("composer-submit"));
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);

  harness.clock.advance(299);
  assert.equal(harness.doc.getElementById("composer-status").textContent.includes("Saving…"), false);
  harness.clock.advance(1);
  assert.equal(harness.doc.getElementById("composer-status").textContent, "Saving…");

  previewGate.release();
  await gate.entered;
  const previewCall = harness.client.sent.find((entry) => entry.method === "command.preview");
  const applyCall = harness.client.sent.find((entry) => entry.method === "inbox.capture");
  assert.deepEqual(previewCall.params, {
    command: "inbox.capture",
    params: {
      path: "inbox.org",
      title: "Buy milk",
      expected_revisions: { "inbox.org": "rev-inbox-1" },
    },
  });
  assert.equal(applyCall.params.retry_scope, "scope-1");
  assert.equal(applyCall.params.retry_key, "retry-1");
  assert.equal(applyCall.params.path, "inbox.org");
  assert.equal(applyCall.params.title, "Buy milk");
  assert.deepEqual(applyCall.params.expected_revisions, { "inbox.org": "rev-inbox-1" });
  assert.equal(harness.doc.getElementById("composer-status").textContent, "Saving…");
  assert.equal(server.state.writes, 1);
  pressModEnter(harness);
  await click(harness.doc.getElementById("composer-submit"));
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.equal(server.state.writes, 1);

  gate.release();
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.equal(
    server.state.contents["inbox.org"],
    `${before}* INBOX Buy milk\r\n`
  );
  assert.equal(server.state.contents["inbox.org"].includes(":PROPERTIES:"), false);
  assert.equal(server.state.contents["inbox.org"].includes(":ID:"), false);
  assert.equal(harness.app.engine.topLayer(), null);
  assert.equal(harness.doc.getElementById("modal-root").children.length, 0);
  assert.equal(harness.app.state.history.canUndo(), true);
  assert.match(allText(harness.doc.getElementById("composer-feedback")), /Captured “Buy milk” in inbox\.org \(INBOX\)/);
  assert.ok(allText(harness.doc.getElementById("composer-feedback")).includes("Review in Triage"));
  assert.match(harness.doc.getElementById("announcer").textContent, /Captured/);
  assert.equal(harness.doc.activeElement.classList.contains("node"), true);

  // Undo through the shared history command restores the exact bytes.
  await click(harness.doc.getElementById("history-undo"));
  await settle();
  await settle();
  assert.equal(server.state.contents["inbox.org"], before);
  assert.equal(harness.doc.getElementById("history-feedback").textContent, "Undid Capture task.");
  assert.equal(harness.app.state.history.canUndo(), false);
  assert.equal(harness.doc.getElementById("composer-feedback").hidden, true);
  assert.equal(allText(harness.doc.getElementById("composer-feedback")), "");

  assert.equal(harness.app.state.history.canRedo(), true);
  await click(harness.doc.getElementById("history-redo"));
  await settle();
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "history.redo"), 1);
  assert.equal(harness.doc.getElementById("history-feedback").textContent, "Redid Capture task.");
  assert.equal(harness.app.state.history.canUndo(), true);
  assert.equal(harness.doc.getElementById("composer-feedback").hidden, true);
  assert.equal(allText(harness.doc.getElementById("composer-feedback")), "");
});

test("managed property path allocates a fresh UUIDv7 ID and sends state and priority through node.create", async () => {
  const server = createServer();
  const harness = setup(server);
  await connect(harness);
  openViaKey(harness);
  await settle();
  harness.doc.getElementById("composer-properties-toggle").click();
  await settle();
  selectValue(harness.doc.getElementById("composer-priority"), "high");
  typeTitle(harness, "Call bank");
  assert.ok(composerText(harness).includes("Goes to INBOX"));
  assert.ok(composerText(harness).includes("Managed task"));
  pressModEnter(harness);
  await settle();
  await settle();

  assert.equal(countSent(harness.client, "inbox.capture"), 0);
  assert.equal(countSent(harness.client, "node.create"), 1);
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(preview.params.command, "node.create");
  assert.equal(preview.params.params.path, "inbox.org");
  assert.equal(preview.params.params.state, "INBOX");
  assert.equal(preview.params.params.priority, "high");
  assert.equal(preview.params.params.title, "Call bank");
  assert.match(
    apply.params.id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  );
  assert.equal(apply.params.id, preview.params.params.id);
  assert.equal(apply.params.retry_key, "retry-1");
  assert.equal(apply.params.actor_label, "browser-capture");
  assert.equal(
    server.state.contents["inbox.org"].includes(
      `\r\n* INBOX [#A] Call bank\r\n:PROPERTIES:\r\n:ID: ${apply.params.id}\r\n:EXP_TYPE: task\r\n:END:\r\n`
    ),
    true
  );
  assert.equal(harness.app.state.history.canUndo(), true);
  assert.equal(harness.app.engine.topLayer(), null);
});


test("paged editing services capture through bounded vault.files destination metadata, preview/apply and view.query refresh", async () => {
  const server = createServer({
    capabilities: {
      protocol_version: 1,
      vault: "TestVault",
      vault_id: "vault-paged",
      editing: true,
      previews: true,
      undo: true,
      methods: [
        "system.capabilities",
        "view.query",
        "node.detail",
        "search.query",
        "diagnostics.list",
        "vault.files",
        "mutations.retry_scope",
        "node.edit_title",
        "inbox.capture",
        "node.create",
        "command.preview",
        "history.undo",
        "history.redo",
      ],
      limits: { view_page_default: 50, history_entries: 200, history_bytes: 20 * 1024 * 1024 },
    },
  });
  const harness = setup(server);
  await connect(harness);
  assert.equal(harness.app.state.mode, "paged");
  assert.equal(harness.doc.getElementById("new-task").disabled, false);
  await harness.app.navigate("/triage");
  await settle();
  openViaKey(harness);
  await settle();
  typeTitle(harness, "Paged capture");
  assert.ok(composerText(harness).includes("Goes to INBOX"));
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.equal(server.state.writes, 1);
  assert.ok(server.state.calls.some((call) => call.method === "view.query"));
  assert.equal(harness.app.engine.topLayer(), null);
  assert.ok(allText(harness.doc.getElementById("view")).includes("Paged capture"));
  assert.equal(harness.doc.getElementById("composer-feedback").hidden, false);
  assert.match(allText(harness.doc.getElementById("composer-feedback")), /Paged capture/);
  await click(harness.doc.getElementById("reload"));
  await settle();
  await settle();
  assert.equal(harness.doc.getElementById("composer-feedback").hidden, true);
  assert.equal(allText(harness.doc.getElementById("composer-feedback")), "");
});

test("empty titles and empty/invalid destinations never send preview or mutation RPCs", async () => {
  const server = createServer();
  const harness = setup(server);
  await connect(harness);
  openViaKey(harness);
  await settle();
  typeTitle(harness, "   ");
  await click(harness.doc.getElementById("composer-submit"));
  await settle();
  assert.equal(harness.doc.getElementById("composer-error").textContent, "Title must not be blank.");
  assert.equal(harness.doc.getElementById("composer-dialog").hidden, false);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);
  assert.equal(countSent(harness.client, "node.create"), 0);
  assert.equal(server.state.writes, 0);

  // Clear the title; a missing default destination prompts another existing file.
  typeTitle(harness, "");
  selectValue(harness.doc.getElementById("composer-destination"), "tasks.org");
  // Changing destination keeps validation local; metadata-like titles are refused too.
  typeTitle(harness, "* Oops");
  pressModEnter(harness);
  await settle();
  assert.match(harness.doc.getElementById("composer-error").textContent, /must not start with \*/);
  assert.equal(countSent(harness.client, "command.preview"), 0);
});

test("IME composition never submits or sends commands; Enter and Mod-Enter submit only after composition ends", async () => {
  const server = createServer();
  const harness = setup(server);
  await connect(harness);
  openViaKey(harness);
  await settle();
  const input = harness.doc.getElementById("composer-title");
  typeTitle(harness, "Buy milk");
  const logBefore = harness.app.state.commandLog.length;
  fire(input, "compositionstart");
  const composingEnter = keydown(harness.doc, input, "Enter", {
    key: "Enter",
    isComposing: true,
  });
  const composingMod = keydown(harness.doc, input, "Enter", {
    key: "Enter",
    metaKey: true,
    isComposing: true,
  });
  const composingEsc = keydown(harness.doc, input, "Escape", {
    key: "Escape",
    isComposing: true,
  });
  keydown(harness.doc, input, "Process", { key: "Process", keyCode: 229 });
  assert.equal(composingEnter.defaultPrevented, false);
  assert.equal(composingMod.defaultPrevented, false);
  assert.equal(composingEsc.defaultPrevented, false);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);
  assert.equal(harness.app.state.commandLog.length, logBefore);
  fire(input, "compositionend");
  await settle();
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
});

test("explicit capture draft resume survives reload, debounces 300 ms, never auto-swaps fresh typing and clears on confirmation", async () => {
  const storage = memoryStorage();
  const server = createServer();
  const harness = setup(server, { storage });
  await connect(harness);
  openViaKey(harness);
  await settle();
  typeTitle(harness, "Draft capture");
  assert.equal(harness.clock.pending(), 1);
  assert.equal(storage.getItem("exponential.web.drafts.vault-1"), null);
  harness.clock.advance(299);
  assert.equal(storage.getItem("exponential.web.drafts.vault-1"), null);
  harness.clock.advance(1);
  const envelope = JSON.parse(storage.getItem("exponential.web.drafts.vault-1"));
  assert.equal(envelope.drafts.length, 1);
  assert.equal(envelope.drafts[0].kind, "capture");
  assert.equal(envelope.drafts[0].content, "Draft capture");
  assert.equal(envelope.drafts[0].fields.destination, "inbox.org");
  assert.deepEqual(envelope.drafts[0].base_revisions, { "inbox.org": "rev-inbox-1" });
  assert.equal(envelope.drafts[0].content.includes("secret-token"), false);

  // A dirty Esc guard saves explicitly and closes; reopening offers Resume draft with age and destination.
  const esc = keydown(harness.doc, harness.doc.getElementById("composer-title"), "Escape", { key: "Escape" });
  assert.equal(esc.defaultPrevented, true);
  await click(harness.doc.getElementById("composer-save-draft"));
  await settle();
  assert.equal(harness.app.engine.topLayer(), null);
  assert.match(harness.doc.getElementById("announcer").textContent, /Draft saved locally/);

  // Simulate reload/restart with the same storage in a new app instance.
  const secondServer = createServer();
  const second = setup(secondServer, { storage });
  await connect(second);
  const newTask = second.doc.getElementById("new-task");
  assert.equal(newTask.disabled, false);
  openViaKey(second);
  await settle();
  const offer = second.doc.getElementById("composer-resume-offer");
  assert.ok(offer, "expected resume draft offer");
  assert.ok(composerText(second).includes("Resume draft"));
  assert.ok(composerText(second).includes("inbox.org"));
  assert.match(composerText(second), /just now|minutes? ago/);
  assert.equal(second.doc.getElementById("composer-title").value, "", "fresh capture starts blank");

  // Fresh typing must not swap in the old title.
  typeTitle(second, "Brand new");
  assert.equal(second.doc.getElementById("composer-title").value, "Brand new");
  assert.equal(second.doc.getElementById("composer-resume-offer").hidden, true);

  // A new page instance resumes explicitly from the sidebar Drafts list.
  const thirdServer = createServer();
  const third = setup(thirdServer, { storage });
  await connect(third);
  const resumeButton = allElements(
    third.doc.getElementById("drafts-list"),
    (node) => node.getAttribute && node.getAttribute("data-draft-action") === "recover"
  )[0];
  assert.ok(resumeButton, "expected capture Resume draft button in Drafts");
  assert.ok(allText(third.doc.getElementById("drafts-list")).includes("Resume draft"));
  assert.ok(allText(third.doc.getElementById("drafts-list")).includes("inbox.org"));
  await click(resumeButton);
  await settle();
  assert.equal(third.doc.getElementById("composer-title").value, "Draft capture");
  assert.equal(third.app.engine.topLayer().kind, "composer");

  pressModEnter(third);
  await settle();
  await settle();
  assert.equal(countSent(third.client, "inbox.capture"), 1);
  assert.equal(thirdServer.state.writes, 1);
  const envelopes = JSON.parse(storage.getItem("exponential.web.drafts.vault-1") || "null");
  assert.ok(
    envelopes === null || envelopes.drafts.every((draft) => draft.kind !== "capture"),
    "confirmed capture removes its local draft"
  );
  assert.equal(third.doc.getElementById("drafts-section").hidden, true);
});


test("stale capture drafts show Compare/Copy/Discard, never auto-apply or offer fresh resume", async () => {
  const storage = memoryStorage();
  storage.setItem(
    "exponential.web.drafts.vault-1",
    JSON.stringify({
      schema: "exponential.web.drafts",
      schemaVersion: 1,
      drafts: [
        {
          id: "capture:new:capture",
          kind: "capture",
          target: "new",
          field: "capture",
          content: "Old draft",
          fields: { destination: "inbox.org" },
          base_revisions: { "inbox.org": "rev-inbox-old" },
          created_at: 1798372800000,
          updated_at: 1798372800000,
          expires_at: 1798372800000 + 7 * 24 * 60 * 60 * 1000,
        },
      ],
    })
  );
  const server = createServer();
  const harness = setup(server, { storage });
  await connect(harness);
  const draftsText = allText(harness.doc.getElementById("drafts-list"));
  assert.ok(draftsText.includes("Capture: Old draft"));
  assert.ok(draftsText.includes("Based on an older revision"));
  assert.ok(draftsText.includes("Compare"));
  assert.ok(draftsText.includes("Copy text"));
  assert.ok(draftsText.includes("Discard"));
  const recover = allElements(
    harness.doc.getElementById("drafts-list"),
    (node) => node.getAttribute && node.getAttribute("data-draft-action") === "recover"
  )[0];
  assert.equal(recover, undefined, "stale capture draft cannot recover automatically");

  openViaKey(harness);
  await settle();
  assert.equal(harness.doc.getElementById("composer-title").value, "");
  assert.equal(harness.doc.getElementById("composer-resume-offer"), null);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);
});

test("stale target keeps fields and draft, sends zero apply, offers Reload/Copy and explicitly resubmits with fresh revision", async () => {
  const storage = memoryStorage();
  const server = createServer();
  const tabA = setup(server, { storage, retryPrefix: "retry-A" });
  const tabB = setup(server, { storage, retryPrefix: "retry-B" });
  await connect(tabA);
  await connect(tabB);
  openViaKey(tabA);
  await settle();
  typeTitle(tabA, "From A");
  tabA.clock.advance(300);
  assert.ok(storage.getItem("exponential.web.drafts.vault-1"));

  // Tab B captures into inbox.org first, changing its revision.
  openViaKey(tabB);
  await settle();
  typeTitle(tabB, "From B");
  pressModEnter(tabB);
  await settle();
  await settle();
  assert.equal(countSent(tabB.client, "inbox.capture"), 1);
  assert.equal(server.state.writes, 1);

  pressModEnter(tabA);
  await settle();
  await settle();
  assert.equal(countSent(tabA.client, "command.preview"), 1);
  assert.equal(countSent(tabA.client, "inbox.capture"), 0);
  assert.equal(server.state.writes, 1);
  assert.equal(tabA.doc.getElementById("composer-title").value, "From A");
  assert.equal(tabA.doc.getElementById("composer-status").textContent, "This file changed. Your draft is here.");
  assert.equal(
    tabA.doc.getElementById("live-assertive").textContent,
    "This file changed. Your draft is here."
  );
  assert.equal(tabA.doc.getElementById("composer-submit").disabled, true);
  assert.ok(tabA.doc.getElementById("composer-reload"));
  assert.ok(tabA.doc.getElementById("composer-copy"));
  assert.ok(storage.getItem("exponential.web.drafts.vault-1").includes("From A"));

  // Automatic reconnect/reload does not resend anything.
  await tabA.app.checkConnection();
  pressModEnter(tabA);
  await settle();
  assert.equal(countSent(tabA.client, "inbox.capture"), 0);

  await click(tabA.doc.getElementById("composer-reload"));
  await settle();
  assert.equal(tabA.doc.getElementById("stale").hidden, true);
  assert.equal(tabA.doc.getElementById("composer-title").value, "From A");
  assert.equal(tabA.doc.getElementById("composer-submit").disabled, false);

  pressModEnter(tabA);
  await settle();
  await settle();
  const applyCalls = tabA.client.sent.filter((entry) => entry.method === "inbox.capture");
  assert.equal(applyCalls.length, 1);
  assert.equal(applyCalls[0].params.expected_revisions["inbox.org"], "rev-2");
  assert.equal(server.state.writes, 2);
  assert.match(server.state.contents["inbox.org"], /\* INBOX From B\r\n\* INBOX From A\r\n$/);
  assert.equal(tabA.app.engine.topLayer(), null);
});

test("lost capture response keeps draft, blocks automatic replay, shows possible match after Reload and never duplicates", async () => {
  const storage = memoryStorage();
  const gates = [];
  const server = createServer();
  const harness = setup(server, { storage, gates });
  await connect(harness);
  openViaKey(harness);
  await settle();
  typeTitle(harness, "Lost capture");
  const loseGate = createGate("inbox.capture", "lose-after");
  gates.push(loseGate);
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal(harness.doc.getElementById("composer-status").textContent, "We couldn’t confirm the save. Check the file before trying again.");
  assert.equal(
    harness.doc.getElementById("live-assertive").textContent,
    "We couldn’t confirm the save. Check the file before trying again."
  );
  assert.equal(harness.doc.getElementById("composer-title").value, "Lost capture");
  assert.equal(harness.doc.getElementById("composer-submit").disabled, true);
  assert.ok(storage.getItem("exponential.web.drafts.vault-1").includes("Lost capture"));

  // Repeated submit and reconnect probes send zero mutations.
  pressModEnter(harness);
  await harness.app.checkConnection();
  await harness.app.checkConnection();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);

  await click(harness.doc.getElementById("composer-reload"));
  await settle();
  assert.equal(harness.doc.getElementById("stale").hidden, true);
  assert.match(harness.doc.getElementById("composer-status").textContent, /Possible match: inbox\.org:\d+/);
  assert.equal(harness.doc.getElementById("composer-title").value, "Lost capture");
  assert.equal(harness.doc.getElementById("composer-submit").disabled, false);

  // Explicit resubmit previews the already-present capture as unchanged and performs no apply.
  pressModEnter(harness);
  await settle();
  await settle();
  const applies = harness.client.sent.filter((entry) => entry.method === "inbox.capture");
  assert.equal(applies.length, 1, "no second apply after reload reconciliation");
  assert.equal(server.state.writes, 1);
  assert.equal(
    (server.state.contents["inbox.org"].match(/\* INBOX Lost capture/g) || []).length,
    1
  );
  assert.equal(harness.app.engine.topLayer(), null);
  assert.match(harness.doc.getElementById("announcer").textContent, /already exists|no change/i);
});

test("reconnect clears a held composer submit and lets a later submit proceed without the expired response", async () => {
  const gates = [];
  const server = createServer();
  const harness = setup(server, { gates });
  await connect(harness);
  openViaKey(harness);
  await settle();
  typeTitle(harness, "Held capture");
  const gate = createGate("inbox.capture", "before");
  gates.push(gate);
  pressModEnter(harness);
  await settle();
  await gate.entered;
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.equal(harness.app.state.composer.pending, true);
  assert.equal(harness.app.state.composer.phase, "pending");
  assert.equal(harness.doc.getElementById("composer-dialog").getAttribute("aria-busy"), "true");
  assert.equal(harness.doc.getElementById("composer-submit").disabled, true);

  await harness.app.connectToVault();
  await settle();
  assert.equal(harness.app.state.connected, true);
  assert.equal(harness.doc.getElementById("status").textContent, "Connected");
  assert.equal(harness.app.state.composer.pending, false);
  assert.equal(harness.app.state.composer.phase, "idle");
  assert.equal(harness.doc.getElementById("composer-title").value, "Held capture");
  assert.equal(harness.doc.getElementById("composer-dialog").getAttribute("aria-busy"), "false");
  assert.equal(harness.doc.getElementById("composer-submit").disabled, false);

  pressModEnter(harness);
  await settle();
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 2);
  assert.equal(server.state.writes, 1);
  gate.release();
  await settle();
  assert.equal(harness.app.state.connected, true);
  assert.equal(harness.app.state.stale, false);
  assert.equal(harness.app.state.composer, null);
  assert.equal(server.state.writes, 1);
});

test("transport failure before capture write blocks replay, preserves draft and resubmits with the same retry key after reload", async () => {
  const gates = [];
  const server = createServer();
  const harness = setup(server, { gates });
  await connect(harness);
  openViaKey(harness);
  await settle();
  typeTitle(harness, "Retry capture");
  const failGate = createGate("inbox.capture", "fail-before");
  gates.push(failGate);
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.equal(server.state.writes, 0);
  assert.equal(harness.doc.getElementById("composer-status").textContent, "We couldn’t confirm the save. Check the file before trying again.");
  const firstKey = harness.client.sent.find((entry) => entry.method === "inbox.capture").params.retry_key;
  pressModEnter(harness);
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);

  await click(harness.doc.getElementById("composer-reload"));
  await settle();
  assert.equal(harness.doc.getElementById("composer-submit").disabled, false);
  pressModEnter(harness);
  await settle();
  await settle();
  const applies = harness.client.sent.filter((entry) => entry.method === "inbox.capture");
  assert.equal(applies.length, 2);
  assert.equal(applies[0].params.retry_key, firstKey);
  assert.equal(applies[1].params.retry_key, firstKey);
  assert.equal(server.state.writes, 1);
  assert.equal(harness.app.engine.topLayer(), null);
});

test("read-only and S1 services without editing capabilities refuse composer with zero preview/mutation calls or bytes", async () => {
  // Read-only snapshot fallback.
  const readOnlyServer = createServer({
    editing: false,
    capabilities: {
      protocol: 1,
      vault: "TestVault",
      vault_id: "vault-ro",
      editing: false,
      methods: ["vault.snapshot", "system.capabilities"],
      limits: {},
    },
  });
  const readOnly = setup(readOnlyServer);
  await connect(readOnly);
  assert.equal(readOnly.doc.getElementById("new-task").disabled, true);
  assert.match(readOnly.doc.getElementById("new-task").getAttribute("title"), /read-only/i);
  await click(readOnly.doc.getElementById("new-task"));
  openViaKey(readOnly);
  await settle();
  assert.equal(readOnly.app.engine.topLayer(), null);
  assert.equal(readOnly.doc.getElementById("modal-root").children.length, 0);
  assert.equal(countSent(readOnly.client, "command.preview"), 0);
  assert.equal(countSent(readOnly.client, "inbox.capture"), 0);
  assert.equal(countSent(readOnly.client, "node.create"), 0);
  assert.equal(readOnlyServer.state.writes, 0);
  assert.equal(readOnlyServer.state.contents["inbox.org"], INITIAL_INBOX);

  // Paged S1 service with reads but no editing capability.
  const pagedServer = createServer({
    capabilities: {
      protocol_version: 1,
      vault: "TestVault",
      vault_id: "vault-s1",
      editing: false,
      methods: [
        "system.capabilities",
        "view.query",
        "node.detail",
        "search.query",
        "diagnostics.list",
        "vault.snapshot",
      ],
      limits: { view_page_default: 50 },
    },
  });
  const paged = setup(pagedServer);
  await connect(paged);
  assert.equal(paged.app.state.mode, "paged");
  assert.equal(paged.doc.getElementById("new-task").disabled, true);
  assert.match(paged.doc.getElementById("new-task").getAttribute("title"), /read-only/i);
  await click(paged.doc.getElementById("new-task"));
  openViaKey(paged);
  await settle();
  assert.equal(paged.app.engine.topLayer(), null);
  assert.equal(countSent(paged.client, "command.preview"), 0);
  assert.equal(countSent(paged.client, "inbox.capture"), 0);
  assert.equal(countSent(paged.client, "node.create"), 0);
  assert.equal(pagedServer.state.writes, 0);
  assert.equal(pagedServer.state.contents["inbox.org"], INITIAL_INBOX);
});

test("missing default destination prompts for an existing file; TODO destination bypasses intake without Review in Triage", async () => {
  const server = createServer();
  server.state.snapshot = captureSnapshot();
  server.state.snapshot.files = [
    {
      path: "tasks.org",
      revision: "rev-tasks-1",
      capture_state: "TODO",
      active_states: ["TODO", "NEXT", "DONE"],
    },
  ];
  server.state.snapshot.nodes = server.state.snapshot.nodes.filter((node) => node.path === "tasks.org");
  const harness = setup(server);
  await connect(harness);
  openViaKey(harness);
  await settle();
  assert.match(harness.doc.getElementById("composer-missing-destination").textContent, /inbox\.org is not an existing Org file/);
  assert.equal(harness.doc.getElementById("composer-submit").disabled, true);
  assert.equal(harness.doc.getElementById("composer-destination").value, "");
  typeTitle(harness, "Existing target");
  selectValue(harness.doc.getElementById("composer-destination"), "tasks.org");
  assert.ok(composerText(harness).includes("Goes to TODO"));
  assert.equal(harness.doc.getElementById("composer-submit").disabled, false);
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.ok(server.state.contents["tasks.org"].endsWith("* TODO Existing target\n"));
  const feedback = allText(harness.doc.getElementById("composer-feedback"));
  assert.match(feedback, /Captured “Existing target” in tasks\.org \(TODO\)/);
  assert.equal(feedback.includes("Review in Triage"), false);
  assert.equal(harness.doc.getElementById("composer-review-triage"), null);
});

const PAGED_EDITING_CAPABILITIES = Object.freeze({
  protocol_version: 1,
  vault: "TestVault",
  vault_id: "vault-paged",
  editing: true,
  previews: true,
  undo: true,
  methods: [
    "system.capabilities",
    "view.query",
    "node.detail",
    "search.query",
    "diagnostics.list",
    "vault.files",
    "mutations.retry_scope",
    "node.edit_title",
    "inbox.capture",
    "node.create",
    "command.preview",
    "history.undo",
    "history.redo",
  ],
  limits: { view_page_default: 50, history_entries: 200, history_bytes: 20 * 1024 * 1024 },
});

test("paged capture uses bounded vault.files metadata when full snapshot exceeds the response limit and inbox.org is outside the current view", async () => {
  const server = createServer({
    snapshotTooLarge: true,
    hideInboxFromView: true,
    capabilities: PAGED_EDITING_CAPABILITIES,
  });
  const harness = setup(server);
  await connect(harness);
  assert.equal(harness.app.state.mode, "paged");
  assert.equal(harness.doc.getElementById("new-task").disabled, false);

  openViaKey(harness);
  await settle();
  assert.equal(countSent(harness.client, "vault.files"), 1);
  assert.equal(countSent(harness.client, "vault.snapshot"), 0);
  const destination = harness.doc.getElementById("composer-destination");
  assert.ok(destination);
  assert.equal(destination.value, "inbox.org");
  const optionValues = allElements(
    destination,
    (node) => node.tagName === "OPTION"
  ).map((node) => node.value);
  assert.ok(optionValues.includes("inbox.org"));
  assert.ok(allText(harness.doc.getElementById("composer-footer")).includes("Goes to INBOX"));
  typeTitle(harness, "Outside view capture");
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.equal(countSent(harness.client, "vault.snapshot"), 0);
  assert.equal(server.state.writes, 1);
  assert.ok(server.state.contents["inbox.org"].includes("* INBOX Outside view capture\r\n"));
  assert.equal(harness.app.engine.topLayer(), null);
});

test("bounded metadata failures surface the real error without a partial destination list", async () => {
  const server = createServer({
    filesError: "vault file metadata failed: response too large",
    capabilities: PAGED_EDITING_CAPABILITIES,
  });
  const harness = setup(server);
  await connect(harness);
  openViaKey(harness);
  await settle();
  assert.equal(harness.doc.getElementById("composer-error").hidden, false);
  assert.match(
    harness.doc.getElementById("composer-error").textContent,
    /Could not load vault files: vault file metadata failed: response too large/
  );
  assert.equal(harness.app.state.captureFiles.length, 0);
  assert.equal(harness.doc.getElementById("composer-submit").disabled, true);
  typeTitle(harness, "No partial list");
  pressModEnter(harness);
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);
  assert.equal(server.state.writes, 0);
});

test("external edits while the composer is open mark the view stale without overwriting snapshotRevision, block submit and reconcile on Reload", async () => {
  const server = createServer({ capabilities: PAGED_EDITING_CAPABILITIES });
  const harness = setup(server);
  await connect(harness);
  await harness.app.navigate("/triage");
  await settle();
  const loadedRevision = harness.app.state.snapshotRevision;
  assert.equal(loadedRevision, "snap-1");
  openViaKey(harness);
  await settle();
  assert.equal(harness.app.state.snapshotRevision, loadedRevision);
  assert.ok(allText(harness.doc.getElementById("composer-footer")).includes("Goes to INBOX"));

  // Another tab edits inbox.org after this tab loaded the view and opened the composer.
  server.state.snapshot.snapshot_revision = "snap-2";
  server.state.snapshot.files.find((file) => file.path === "inbox.org").revision = "rev-inbox-2";
  await harness.app.checkConnection();
  await settle();
  assert.equal(harness.app.state.stale, true);
  assert.equal(harness.app.state.snapshotRevision, loadedRevision);
  assert.equal(harness.doc.getElementById("stale").hidden, false);
  assert.equal(harness.doc.getElementById("composer-submit").disabled, true);
  assert.equal(harness.doc.getElementById("composer-recovery").hidden, false);
  assert.equal(harness.doc.getElementById("composer-reload").hidden, false);
  assert.match(harness.doc.getElementById("composer-status").textContent, /Reload/i);

  typeTitle(harness, "After external edit");
  pressModEnter(harness);
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);

  await click(harness.doc.getElementById("composer-reload"));
  await settle();
  assert.equal(harness.doc.getElementById("stale").hidden, true);
  assert.equal(harness.app.state.snapshotRevision, "snap-2");
  assert.equal(harness.doc.getElementById("composer-submit").disabled, false);
  pressModEnter(harness);
  await settle();
  await settle();
  const apply = harness.client.sent.find((entry) => entry.method === "inbox.capture");
  assert.ok(apply);
  assert.equal(apply.params.expected_revisions["inbox.org"], "rev-inbox-2");
  assert.equal(server.state.writes, 1);
});

test("metadata snapshot revision mismatch on composer open marks stale instead of advancing the workspace revision", async () => {
  const server = createServer({ capabilities: PAGED_EDITING_CAPABILITIES });
  const harness = setup(server);
  await connect(harness);
  assert.equal(harness.app.state.snapshotRevision, "snap-1");
  server.state.snapshot.snapshot_revision = "snap-meta-2";
  server.state.snapshot.files.find((file) => file.path === "inbox.org").revision = "rev-meta-2";
  openViaKey(harness);
  await settle();
  assert.equal(harness.app.state.snapshotRevision, "snap-1");
  assert.equal(harness.app.state.stale, true);
  assert.equal(harness.doc.getElementById("stale").hidden, false);
  assert.equal(harness.doc.getElementById("composer-submit").disabled, true);
  assert.equal(harness.doc.getElementById("composer-recovery").hidden, false);
  assert.match(harness.doc.getElementById("composer-status").textContent, /Reload/i);
  await harness.app.checkConnection();
  assert.equal(harness.app.state.snapshotRevision, "snap-1");
  assert.equal(harness.app.state.stale, true);
});

test("held metadata refresh preserves focus and selection and revalidates a stale resume-draft offer", async () => {
  const storage = memoryStorage();
  storage.setItem(
    "exponential.web.drafts.vault-paged",
    JSON.stringify({
      schema: "exponential.web.drafts",
      schemaVersion: 1,
      drafts: [
        {
          id: "capture:new:capture",
          kind: "capture",
          target: "new",
          field: "capture",
          content: "Resume me",
          fields: { destination: "inbox.org" },
          base_revisions: { "inbox.org": "rev-inbox-1" },
          created_at: 1798372800000,
          updated_at: 1798372800000,
          expires_at: 1798372800000 + 7 * 24 * 60 * 60 * 1000,
        },
      ],
    })
  );
  const gates = [];
  const server = createServer({ capabilities: PAGED_EDITING_CAPABILITIES });
  const harness = setup(server, { storage, gates });
  await connect(harness);
  assert.match(allText(harness.doc.getElementById("drafts-list")), /Resume draft/);
  // Change the authoritative file revision while the metadata fetch is held.
  server.state.snapshot.files.find((file) => file.path === "inbox.org").revision = "rev-inbox-2";
  const gate = createGate("vault.files", "before");
  gates.push(gate);
  openViaKey(harness);
  await gate.entered;
  assert.ok(harness.doc.getElementById("composer-resume-offer"));
  const destination = harness.doc.getElementById("composer-destination");
  destination.focus();
  assert.equal(harness.doc.activeElement, destination);
  gate.release();
  await settle();
  assert.equal(
    allElements(harness.doc.getElementById("modal-root"), (node) => node.id === "composer-resume-offer")[0] ||
      allElements(harness.doc.getElementById("modal-root"), (node) => node.getAttribute && node.getAttribute("id") === "composer-resume-offer")[0],
    undefined
  );
  assert.equal(harness.app.state.composer.resumeDraftId, null);
  assert.equal(harness.doc.activeElement.getAttribute("id"), "composer-destination");
  assert.match(allText(harness.doc.getElementById("drafts-list")), /Based on an older revision/);

  // A fresh composer preserves title focus and selection across a held metadata refresh.
  const freshGates = [];
  const freshServer = createServer({ capabilities: PAGED_EDITING_CAPABILITIES });
  const fresh = setup(freshServer, { gates: freshGates });
  await connect(fresh);
  const freshGate = createGate("vault.files", "before");
  freshGates.push(freshGate);
  openViaKey(fresh);
  await freshGate.entered;
  const title = fresh.doc.getElementById("composer-title");
  title.focus();
  fresh.doc.getElementById("composer-title").value = "Focus text";
  fire(fresh.doc.getElementById("composer-title"), "input");
  fresh.doc.getElementById("composer-title").setSelectionRange(2, 4, "forward");
  freshGate.release();
  await settle();
  assert.equal(fresh.doc.activeElement.getAttribute("id"), "composer-title");
  assert.equal(fresh.doc.getElementById("composer-title").selectionStart, 2);
  assert.equal(fresh.doc.getElementById("composer-title").selectionEnd, 4);
  assert.ok(allText(fresh.doc.getElementById("composer-footer")).includes("Goes to INBOX"));
});

test("managed lost reply reconciles by confirmed ID, disables duplicate submit and offers Open task", async () => {
  const storage = memoryStorage();
  const gates = [];
  const server = createServer();
  const harness = setup(server, { storage, gates });
  await connect(harness);
  openViaKey(harness);
  await settle();
  harness.doc.getElementById("composer-properties-toggle").click();
  await settle();
  selectValue(harness.doc.getElementById("composer-priority"), "high");
  typeTitle(harness, "Lost managed");
  const loseGate = createGate("node.create", "lose-after");
  gates.push(loseGate);
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal(harness.doc.getElementById("composer-status").textContent, "We couldn’t confirm the save. Check the file before trying again.");
  const createdNode = server.state.snapshot.nodes.find((node) => node.title === "Lost managed");
  assert.ok(createdNode && createdNode.id);

  await click(harness.doc.getElementById("composer-reload"));
  await settle();
  assert.equal(harness.app.state.stale, false);
  assert.match(harness.doc.getElementById("composer-status").textContent, /Possible match: inbox\.org:\d+/);
  assert.match(harness.doc.getElementById("composer-status").textContent, /already exists/);
  assert.equal(harness.doc.getElementById("composer-submit").disabled, true);
  assert.equal(harness.doc.getElementById("composer-open-match").hidden, false);
  pressModEnter(harness);
  await click(harness.doc.getElementById("composer-submit"));
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal(
    (server.state.contents["inbox.org"].match(/Lost managed/g) || []).length,
    1
  );

  await click(harness.doc.getElementById("composer-open-match"));
  await settle();
  assert.equal(harness.app.engine.topLayer(), null);
  assert.equal(harness.doc.getElementById("modal-root").children.length, 0);
  const envelope = JSON.parse(storage.getItem("exponential.web.drafts.vault-1") || "null");
  assert.ok(
    envelope === null || envelope.drafts.every((draft) => draft.kind !== "capture")
  );
});

test("managed duplicate preview error carries path:line and reconciliation disables resubmit", async () => {
  const server = createServer();
  const harness = setup(server);
  await connect(harness);
  openViaKey(harness);
  await settle();
  harness.doc.getElementById("composer-properties-toggle").click();
  await settle();
  selectValue(harness.doc.getElementById("composer-priority"), "low");
  typeTitle(harness, "Duplicate managed");
  harness.app.state.composer.managedId = "task-inbox";
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.create"), 0);
  assert.equal(server.state.writes, 0);
  assert.match(
    harness.doc.getElementById("composer-status").textContent,
    /Possible match: inbox\.org:2 \(task already exists; no duplicate created\)/
  );
  assert.equal(harness.doc.getElementById("composer-submit").disabled, true);
  assert.equal(harness.doc.getElementById("composer-open-match").hidden, false);
  pressModEnter(harness);
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 0);
  assert.equal(countSent(harness.client, "command.preview"), 1);
  await click(harness.doc.getElementById("composer-open-match"));
  await settle();
  assert.equal(harness.app.engine.topLayer(), null);
});

test("capture-only paged capabilities without node.edit_title still allow New task and capture", async () => {
  const capabilities = {
    protocol_version: 1,
    vault: "TestVault",
    vault_id: "vault-capture-only",
    editing: true,
    previews: true,
    undo: true,
    methods: [
      "system.capabilities",
      "view.query",
      "node.detail",
      "search.query",
      "diagnostics.list",
      "vault.files",
      "mutations.retry_scope",
      "inbox.capture",
      "node.create",
      "command.preview",
      "history.undo",
      "history.redo",
    ],
    limits: { view_page_default: 50, history_entries: 200, history_bytes: 20 * 1024 * 1024 },
  };
  const server = createServer({ capabilities });
  const harness = setup(server);
  await connect(harness);
  assert.equal(harness.app.state.mode, "paged");
  assert.equal(harness.doc.getElementById("new-task").disabled, false);
  assert.match(harness.doc.getElementById("new-task").getAttribute("title"), /Create a task/i);
  openViaKey(harness);
  await settle();
  typeTitle(harness, "Capture only");
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.equal(server.state.writes, 1);
  assert.ok(server.state.contents["inbox.org"].includes("* INBOX Capture only\r\n"));
});

test("inline composer errors outside failed phase remain visible", async () => {
  const server = createServer({ capabilities: PAGED_EDITING_CAPABILITIES });
  const harness = setup(server);
  await connect(harness);
  openViaKey(harness);
  await settle();
  harness.app.state.captureFiles.find((file) => file.path === "inbox.org").revision = null;
  harness.app.state.workspace.files = [];
  harness.app.state.vaultFileRevisions = {};
  typeTitle(harness, "Missing revision");
  pressModEnter(harness);
  await settle();
  assert.equal(harness.doc.getElementById("composer-error").hidden, false);
  assert.match(harness.doc.getElementById("composer-error").textContent, /Cannot find the current file revision/);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(harness.doc.getElementById("composer-submit").disabled, false);
});

const CUSTOM_RELATIVE_SOURCE =
  "#+TODO: OPEN REVIEW | DONE\r\n" +
  "* OPEN Parent\r\n" +
  ":PROPERTIES:\r\n" +
  ":ID: parent\r\n" +
  ":END:\r\n" +
  "Parent body line\r\n" +
  "** REVIEW Child\r\n" +
  ":PROPERTIES:\r\n" +
  ":ID: child\r\n" +
  ":END:\r\n" +
  "Child body\r\n" +
  "* OPEN Sibling\r\n" +
  ":PROPERTIES:\r\n" +
  ":ID: sibling\r\n" +
  ":END:\r\n";

function relativeNode(overrides) {
  return {
    path: "tasks.org",
    line: 1,
    byte_start: 0,
    byte_end: 20,
    level: 1,
    id: null,
    parent_id: null,
    parent_is_external: false,
    title: "Task",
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
  };
}

function customRelativeServer(options = {}) {
  const server = createServer(options);
  server.state.contents["tasks.org"] = options.tasksContent ?? CUSTOM_RELATIVE_SOURCE;
  const base = captureSnapshot();
  const nodes = options.nodes || [
    relativeNode({
      line: 2,
      byte_start: 25,
      byte_end: 40,
      level: 1,
      id: "parent",
      title: "Parent",
    }),
    relativeNode({
      line: 7,
      byte_start: 120,
      byte_end: 140,
      level: 2,
      id: "child",
      parent_id: "parent",
      title: "Child",
      keyword: "REVIEW",
    }),
    relativeNode({
      line: 12,
      byte_start: 220,
      byte_end: 240,
      level: 1,
      id: "sibling",
      title: "Sibling",
    }),
  ];
  const indices = nodes.map((_, index) => index);
  server.state.snapshot = {
    ...base,
    files: [
      base.files[0],
      {
        path: "tasks.org",
        revision: options.tasksRevision || "rev-tasks-1",
        capture_state: null,
        active_states: options.activeStates || ["OPEN", "REVIEW"],
        workflow_supported: options.workflowSupported !== false,
      },
    ],
    nodes,
    views: [
      {
        id: "list",
        label: "List",
        query: "kind:task archived:false",
        layout: "list",
        sections: [{ label: null, items: indices }],
      },
      {
        id: "outline",
        label: "Outline",
        query: "archived:false",
        layout: "outline",
        sections: [{ label: "tasks.org", items: indices }],
      },
      {
        id: "inbox",
        label: "Inbox",
        query: "kind:task state:INBOX",
        layout: "list",
        sections: [],
      },
    ],
  };
  return server;
}

function relativeBlock(id, level, state, title) {
  return (
    `${"*".repeat(level)} ${state} ${title}\r\n` +
    ":PROPERTIES:\r\n" +
    `:ID: ${id}\r\n` +
    ":EXP_TYPE: task\r\n" +
    ":END:\r\n"
  );
}

function rowForTitle(root, title) {
  return allElements(
    root,
    (entry) =>
      entry.classList &&
      entry.classList.contains("node") &&
      allText(entry).includes(title)
  )[0];
}

async function selectRelativeRow(harness, title) {
  const row = rowForTitle(harness.doc.getElementById("view"), title);
  assert.ok(row, `missing row ${title}`);
  await click(row);
  await settle();
  assert.ok(harness.app.state.selectedKey, `row ${title} was not selected`);
}

test("m o opens a managed sibling-below composer with custom workflow state, exact CRLF bytes, selection, toast undo and history", async () => {
  const server = customRelativeServer();
  const harness = setup(server);
  await connect(harness);
  const before = server.state.contents["tasks.org"];
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.getElementById("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  assert.equal(harness.doc.getElementById("composer-destination").value, "tasks.org");
  assert.equal(harness.app.state.composer.stateValue, "OPEN");
  assert.equal(harness.app.state.composer.relative.placement, "after");
  assert.equal(harness.app.state.composer.relative.anchorId, "parent");
  const footer = allText(harness.doc.getElementById("composer-footer"));
  assert.match(footer, /Managed task/);
  assert.match(footer, /Position: sibling below “Parent”/);
  assert.match(footer, /Goes to OPEN/);
  assert.match(composerText(harness), /New sibling below/);
  assert.ok(composerText(harness).includes("ID: fresh UUIDv7 ID") || footer.includes("fresh UUIDv7 ID"));
  typeTitle(harness, "New sibling");
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(preview.params.params.placement, "after");
  assert.equal(preview.params.params.anchor_id, "parent");
  assert.equal(preview.params.params.state, "OPEN");
  assert.equal(apply.params.placement, "after");
  assert.equal(apply.params.anchor_id, "parent");
  assert.equal(apply.params.state, "OPEN");
  const expected =
    before.slice(0, before.indexOf("* OPEN Sibling")) +
    relativeBlock(apply.params.id, 1, "OPEN", "New sibling") +
    before.slice(before.indexOf("* OPEN Sibling"));
  assert.equal(server.state.contents["tasks.org"], expected);
  assert.equal(server.state.contents["tasks.org"].includes("\r\n"), true);
  const created = server.state.snapshot.nodes.find((node) => node.id === apply.params.id);
  assert.ok(created);
  assert.equal(harness.app.state.selectedKey, `${created.path}\u0000${created.byte_start}`);
  assert.equal(harness.app.engine.topLayer(), null);
  assert.match(allText(harness.doc.getElementById("composer-feedback")), /Created “New sibling” in tasks\.org \(OPEN\)/);
  assert.equal(harness.app.state.history.canUndo(), true);
  const toast = allElements(harness.doc.getElementById("toast-viewport"), (node) => node.classList && node.classList.contains("exp-toast"))[0];
  assert.ok(toast);
  assert.match(allText(toast), /Created “New sibling”/);
  const undo = allElements(toast, (node) => node.classList && node.classList.contains("exp-toast-action"))[0];
  assert.ok(undo);
  await click(undo);
  await settle();
  await settle();
  assert.equal(server.state.contents["tasks.org"], before);
  assert.equal(harness.doc.getElementById("history-feedback").textContent, "Undid Create task.");
});

test("m O opens a sibling-above composer inheriting the selected custom active state and inserts before the subtree", async () => {
  const server = customRelativeServer();
  const harness = setup(server);
  await connect(harness);
  const before = server.state.contents["tasks.org"];
  await selectRelativeRow(harness, "Child");
  const view = harness.doc.getElementById("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "O", shiftKey: true });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  assert.equal(harness.app.state.composer.stateValue, "REVIEW");
  assert.equal(harness.app.state.composer.relative.placement, "before");
  assert.match(allText(harness.doc.getElementById("composer-footer")), /Position: sibling above “Child”/);
  assert.match(composerText(harness), /New sibling above/);
  typeTitle(harness, "Above child");
  pressModEnter(harness);
  await settle();
  await settle();
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(preview.params.params.placement, "before");
  assert.equal(preview.params.params.anchor_id, "child");
  assert.equal(preview.params.params.state, "REVIEW");
  const expected =
    before.slice(0, before.indexOf("** REVIEW Child")) +
    relativeBlock(apply.params.id, 2, "REVIEW", "Above child") +
    before.slice(before.indexOf("** REVIEW Child"));
  assert.equal(server.state.contents["tasks.org"], expected);
});

test("Shift+O opens a managed sub-task composer defaulting to the first active non-INBOX state and inserts as last child", async () => {
  const server = customRelativeServer();
  const harness = setup(server);
  await connect(harness);
  const before = server.state.contents["tasks.org"];
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.getElementById("view");
  keydown(harness.doc, view, "KeyO", { key: "O", shiftKey: true });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  assert.equal(harness.app.state.composer.stateValue, "OPEN");
  assert.equal(harness.app.state.composer.relative.placement, "last_child");
  assert.match(allText(harness.doc.getElementById("composer-footer")), /Position: sub-task under “Parent”/);
  assert.match(composerText(harness), /New sub-task/);
  typeTitle(harness, "New child");
  pressModEnter(harness);
  await settle();
  await settle();
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(preview.params.params.placement, "last_child");
  assert.equal(preview.params.params.anchor_id, "parent");
  assert.equal(preview.params.params.state, "OPEN");
  const expected =
    before.slice(0, before.indexOf("* OPEN Sibling")) +
    relativeBlock(apply.params.id, 2, "OPEN", "New child") +
    before.slice(before.indexOf("* OPEN Sibling"));
  assert.equal(server.state.contents["tasks.org"], expected);
});

test("paged sibling create refreshes view.query, selects and focuses the created row, and records history", async () => {
  const server = customRelativeServer({ capabilities: PAGED_EDITING_CAPABILITIES });
  const harness = setup(server);
  await connect(harness);
  assert.equal(harness.app.state.mode, "paged");
  await harness.app.navigate("/tasks");
  await settle();
  const before = server.state.contents["tasks.org"];
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.getElementById("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  typeTitle(harness, "Paged sibling");
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  assert.ok(countSent(harness.client, "view.query") >= 2);
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(apply.params.placement, "after");
  assert.equal(apply.params.anchor_id, "parent");
  const expected =
    before.slice(0, before.indexOf("* OPEN Sibling")) +
    relativeBlock(apply.params.id, 1, "OPEN", "Paged sibling") +
    before.slice(before.indexOf("* OPEN Sibling"));
  assert.equal(server.state.contents["tasks.org"], expected);
  const created = server.state.snapshot.nodes.find((node) => node.id === apply.params.id);
  assert.ok(created);
  assert.equal(harness.app.state.selectedKey, `${created.path}\u0000${created.byte_start}`);
  assert.ok(allText(harness.doc.getElementById("view")).includes("Paged sibling"));
  assert.equal(harness.doc.activeElement.classList.contains("node"), true);
  assert.ok(allText(harness.doc.activeElement).includes("Paged sibling"));
  assert.equal(harness.app.state.history.canUndo(), true);
  assert.equal(harness.app.state.mode, "paged");
});

test("file nodes fall back to appending top-level tasks for both sibling-below and sibling-above", async () => {
  const fileNode = relativeNode({
    line: 1,
    byte_start: 0,
    byte_end: 20,
    level: 0,
    id: "tasks-file",
    title: "tasks.org",
    kind: "note",
    keyword: null,
    is_terminal: null,
  });
  const server = customRelativeServer({
    nodes: [
      fileNode,
      relativeNode({ line: 2, byte_start: 25, level: 1, id: "parent", title: "Parent" }),
    ],
  });
  const harness = setup(server);
  await connect(harness);
  const before = server.state.contents["tasks.org"];
  await selectRelativeRow(harness, "tasks.org");
  const view = harness.doc.getElementById("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  assert.equal(harness.app.state.composer.relative.placement, "end_of_file");
  assert.equal(harness.app.state.composer.relative.anchorId, null);
  assert.match(allText(harness.doc.getElementById("composer-footer")), /Position: end of file \(top level\)/);
  assert.match(composerText(harness), /New task/);
  assert.doesNotMatch(composerText(harness), /New sibling (below|above)/);
  typeTitle(harness, "Top level one");
  pressModEnter(harness);
  await settle();
  await settle();
  const firstApply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(firstApply.params.placement, "end_of_file");
  assert.equal(firstApply.params.anchor_id, undefined);
  const firstExpected = `${before}${relativeBlock(firstApply.params.id, 1, "OPEN", "Top level one")}`;
  assert.equal(server.state.contents["tasks.org"], firstExpected);

  await selectRelativeRow(harness, "tasks.org");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "O", shiftKey: true });
  await settle();
  assert.equal(harness.app.state.composer.relative.placement, "end_of_file");
  typeTitle(harness, "Top level two");
  pressModEnter(harness);
  await settle();
  await settle();
  const applies = harness.client.sent.filter((entry) => entry.method === "node.create");
  assert.equal(applies.length, 2);
  assert.equal(applies[1].params.placement, "end_of_file");
  assert.equal(
    server.state.contents["tasks.org"],
    `${firstExpected}${relativeBlock(applies[1].params.id, 1, "OPEN", "Top level two")}`
  );
});

test("relative composer refuses empty titles, preserves fields across stale refusal, reloads and resubmits with fresh revision and same ID", async () => {
  const server = customRelativeServer();
  const harness = setup(server);
  await connect(harness);
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.getElementById("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  pressModEnter(harness);
  await settle();
  assert.equal(harness.doc.getElementById("composer-error").textContent, "Title must not be blank.");
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "node.create"), 0);
  assert.equal(server.state.writes, 0);
  typeTitle(harness, "Stale sibling");
  // External edit changes tasks.org after this snapshot loaded.
  server.state.contents["tasks.org"] += "* OPEN External\r\n";
  server.state.snapshot.files.find((file) => file.path === "tasks.org").revision = "rev-tasks-2";
  server.state.snapshot.snapshot_revision = "snap-external";
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 0);
  assert.equal(server.state.writes, 0);
  assert.equal(harness.doc.getElementById("composer-title").value, "Stale sibling");
  assert.equal(harness.app.state.composer.relative.placement, "after");
  assert.equal(harness.app.state.composer.relative.anchorId, "parent");
  assert.equal(harness.doc.getElementById("composer-status").textContent, "This file changed. Your draft is here.");
  const firstPreview = harness.client.sent.find((entry) => entry.method === "command.preview");
  assert.equal(firstPreview.params.params.expected_revisions["tasks.org"], "rev-tasks-1");
  await click(harness.doc.getElementById("composer-reload"));
  await settle();
  await settle();
  assert.equal(harness.doc.getElementById("composer-status").textContent.includes("saved"), false);
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(apply.params.expected_revisions["tasks.org"], "rev-tasks-2");
  assert.equal(apply.params.id, firstPreview.params.params.id);
  assert.equal(apply.params.placement, "after");
  assert.equal(apply.params.anchor_id, "parent");
  const updated = server.state.contents["tasks.org"];
  const beforeApply = `${CUSTOM_RELATIVE_SOURCE}* OPEN External\r\n`;
  const marker = "* OPEN Sibling";
  const expected =
    beforeApply.slice(0, beforeApply.indexOf(marker)) +
    relativeBlock(apply.params.id, 1, "OPEN", "Stale sibling") +
    beforeApply.slice(beforeApply.indexOf(marker));
  assert.equal(updated, expected);
});

test("relative draft saves destination, state, placement and anchor, resumes explicitly and submits relative create", async () => {
  const storage = memoryStorage();
  const server = customRelativeServer();
  const first = setup(server, { storage });
  await connect(first);
  await selectRelativeRow(first, "Parent");
  const view = first.doc.getElementById("view");
  keydown(first.doc, view, "KeyM", { key: "m" });
  keydown(first.doc, view, "KeyO", { key: "o" });
  await settle();
  typeTitle(first, "Draft sibling");
  first.clock.advance(300);
  const envelope = JSON.parse(storage.getItem("exponential.web.drafts.vault-1"));
  assert.equal(envelope.drafts.length, 1);
  assert.equal(envelope.drafts[0].kind, "capture");
  assert.equal(envelope.drafts[0].content, "Draft sibling");
  assert.equal(envelope.drafts[0].fields.destination, "tasks.org");
  assert.equal(envelope.drafts[0].fields.state, "OPEN");
  assert.equal(envelope.drafts[0].fields.placement, "after");
  assert.equal(envelope.drafts[0].fields.anchor_id, "parent");
  assert.equal(envelope.drafts[0].fields.anchor_state, "OPEN");
  const escape = keydown(first.doc, first.doc.getElementById("composer-title"), "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  await click(first.doc.getElementById("composer-save-draft"));
  await settle();
  assert.equal(first.app.engine.topLayer(), null);

  const secondServer = customRelativeServer();
  const second = setup(secondServer, { storage });
  await connect(second);
  openViaKey(second);
  await settle();
  assert.ok(second.doc.getElementById("composer-resume"));
  await click(second.doc.getElementById("composer-resume"));
  await settle();
  assert.equal(second.doc.getElementById("composer-title").value, "Draft sibling");
  assert.equal(second.app.state.composer.relative.placement, "after");
  assert.equal(second.app.state.composer.relative.anchorId, "parent");
  assert.equal(second.app.state.composer.stateValue, "OPEN");
  assert.equal(second.doc.getElementById("composer-destination").value, "tasks.org");
  const before = secondServer.state.contents["tasks.org"];
  pressModEnter(second);
  await settle();
  await settle();
  assert.equal(countSent(second.client, "node.create"), 1);
  const apply = second.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(apply.params.placement, "after");
  assert.equal(apply.params.anchor_id, "parent");
  const expected =
    before.slice(0, before.indexOf("* OPEN Sibling")) +
    relativeBlock(apply.params.id, 1, "OPEN", "Draft sibling") +
    before.slice(before.indexOf("* OPEN Sibling"));
  assert.equal(secondServer.state.contents["tasks.org"], expected);
  const remaining = JSON.parse(storage.getItem("exponential.web.drafts.vault-1") || "null");
  assert.ok(remaining === null || remaining.drafts.every((draft) => draft.kind !== "capture"));
});

test("relative lost reply never auto-replays, reconciles by confirmed ID after Reload and offers Open task", async () => {
  const gates = [];
  const server = customRelativeServer();
  const harness = setup(server, { gates });
  await connect(harness);
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.getElementById("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  typeTitle(harness, "Lost sibling");
  const loseGate = createGate("node.create", "lose-after");
  gates.push(loseGate);
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal(
    harness.doc.getElementById("composer-status").textContent,
    "We couldn’t confirm the save. Check the file before trying again."
  );
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  await click(harness.doc.getElementById("composer-reload"));
  await settle();
  assert.match(harness.doc.getElementById("composer-status").textContent, /Possible match: tasks\.org:\d+/);
  assert.match(harness.doc.getElementById("composer-status").textContent, /already exists/);
  assert.equal(harness.doc.getElementById("composer-submit").disabled, true);
  pressModEnter(harness);
  await click(harness.doc.getElementById("composer-submit"));
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal((server.state.contents["tasks.org"].match(/Lost sibling/g) || []).length, 1);
  assert.equal(harness.doc.getElementById("composer-open-match").hidden, false);
  await click(harness.doc.getElementById("composer-open-match"));
  await settle();
  assert.equal(harness.app.engine.topLayer(), null);
});

test("read-only and missing node.create capabilities refuse relative creation with zero RPCs and writes", async () => {
  const readOnlyServer = createServer({
    editing: false,
    capabilities: {
      protocol: 1,
      vault: "TestVault",
      vault_id: "vault-ro-relative",
      editing: false,
      methods: ["vault.snapshot", "system.capabilities"],
      limits: {},
    },
  });
  const readOnly = setup(readOnlyServer);
  await connect(readOnly);
  await selectRelativeRow(readOnly, "Existing");
  const roView = readOnly.doc.getElementById("view");
  keydown(readOnly.doc, roView, "KeyM", { key: "m" });
  keydown(readOnly.doc, roView, "KeyO", { key: "o" });
  await settle();
  assert.equal(readOnly.app.engine.topLayer(), null);
  assert.match(readOnly.doc.getElementById("announcer").textContent, /read-only|requires node\.create/i);
  assert.equal(countSent(readOnly.client, "command.preview"), 0);
  assert.equal(countSent(readOnly.client, "node.create"), 0);
  assert.equal(readOnlyServer.state.writes, 0);

  const captureOnly = {
    ...PAGED_EDITING_CAPABILITIES,
    vault_id: "vault-capture-only-relative",
    methods: PAGED_EDITING_CAPABILITIES.methods.filter((method) => method !== "node.create"),
  };
  const pagedServer = customRelativeServer({ capabilities: captureOnly });
  const paged = setup(pagedServer);
  await connect(paged);
  assert.equal(paged.app.state.mode, "paged");
  assert.equal(paged.app.engine.getContext().capabilities.createTask, false);
  await paged.app.navigate("/tasks");
  await settle();
  await selectRelativeRow(paged, "Parent");
  const pagedView = paged.doc.getElementById("view");
  keydown(paged.doc, pagedView, "KeyM", { key: "m" });
  keydown(paged.doc, pagedView, "KeyO", { key: "o" });
  await settle();
  assert.equal(paged.app.engine.topLayer(), null);
  assert.match(paged.doc.getElementById("announcer").textContent, /node\.create|not available/i);
  assert.equal(countSent(paged.client, "command.preview"), 0);
  assert.equal(countSent(paged.client, "node.create"), 0);
  assert.equal(pagedServer.state.writes, 0);
});


test("Mod+Shift+O from task detail creates a sub-task under the detail task and opens it with undo history", async () => {
  const server = customRelativeServer({ capabilities: PAGED_EDITING_CAPABILITIES });
  const harness = setup(server);
  await connect(harness);
  await harness.app.navigate("/tasks");
  await settle();
  await harness.app.navigate("/tasks/parent");
  await settle();
  assert.equal(harness.app.state.detail.model.node.id, "parent");
  const before = server.state.contents["tasks.org"];
  const detailView = harness.doc.getElementById("view");
  keydown(harness.doc, detailView, "KeyO", { key: "O", metaKey: true, shiftKey: true });
  await settle();
  assert.ok(harness.app.engine.topLayer());
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  assert.equal(harness.app.state.composer.relative.placement, "last_child");
  assert.equal(harness.app.state.composer.relative.anchorId, "parent");
  assert.equal(harness.app.state.composer.stateValue, "OPEN");
  typeTitle(harness, "Detail child");
  pressModEnter(harness);
  await settle();
  await settle();
  await settle();
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(preview.params.params.placement, "last_child");
  assert.equal(preview.params.params.anchor_id, "parent");
  const expected =
    before.slice(0, before.indexOf("* OPEN Sibling")) +
    relativeBlock(apply.params.id, 2, "OPEN", "Detail child") +
    before.slice(before.indexOf("* OPEN Sibling"));
  assert.equal(server.state.contents["tasks.org"], expected);
  assert.equal(harness.app.state.route.kind, "detail");
  assert.equal(harness.app.state.detail.model.node.id, apply.params.id);
  assert.equal(harness.app.state.history.canUndo(), true);
  assert.match(allText(harness.doc.getElementById("composer-feedback")), /Created “Detail child” in tasks\.org \(OPEN\)/);
  const toast = allElements(harness.doc.getElementById("toast-viewport"), (node) => node.classList && node.classList.contains("exp-toast"))[0];
  assert.ok(toast);
  assert.match(allText(toast), /Created “Detail child”/);
});


test("relative composer clearing State keeps managed placement and submits node.create with declared default state", async () => {
  const server = customRelativeServer();
  const harness = setup(server);
  await connect(harness);
  const before = server.state.contents["tasks.org"];
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.getElementById("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  harness.doc.getElementById("composer-properties-toggle").click();
  await settle();
  const stateSelect = harness.doc.getElementById("composer-state");
  assert.equal(stateSelect.value, "OPEN");
  assert.match(allText(stateSelect), /Default \(OPEN\)/);
  selectValue(stateSelect, "");
  await settle();
  assert.equal(harness.app.state.composer.stateValue, "");
  assert.equal(harness.app.state.composer.relative.placement, "after");
  const footer = allText(harness.doc.getElementById("composer-footer"));
  assert.match(footer, /Managed task/);
  assert.match(footer, /Position: sibling below “Parent”/);
  assert.match(footer, /Goes to OPEN/);
  typeTitle(harness, "Cleared state");
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 0);
  assert.equal(countSent(harness.client, "node.create"), 1);
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(preview.params.command, "node.create");
  assert.equal(preview.params.params.state, "OPEN");
  assert.equal(preview.params.params.placement, "after");
  assert.equal(preview.params.params.anchor_id, "parent");
  assert.match(
    apply.params.id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  );
  assert.equal(apply.params.state, "OPEN");
  const expected =
    before.slice(0, before.indexOf("* OPEN Sibling")) +
    relativeBlock(apply.params.id, 1, "OPEN", "Cleared state") +
    before.slice(before.indexOf("* OPEN Sibling"));
  assert.equal(server.state.contents["tasks.org"], expected);
});

test("relative create toast never binds a previous undo entry when history cannot record the new mutation", async () => {
  const capabilities = {
    protocol: 1,
    vault: "TestVault",
    vault_id: "vault-small-history",
    editing: true,
    previews: true,
    undo: true,
    methods: [
      "vault.snapshot",
      "vault.files",
      "mutations.retry_scope",
      "node.edit_title",
      "inbox.capture",
      "node.create",
      "command.preview",
      "history.undo",
      "history.redo",
    ],
    limits: { history_entries: 200, history_bytes: 50 },
  };
  const server = customRelativeServer({
    capabilities,
    tasksRevision: `${"a".repeat(64)} (100 bytes)`,
  });
  const harness = setup(server);
  await connect(harness);
  const previous = harness.app.recordAppliedMutation("node.edit_title", {
    files: [{ path: "tasks.org", before_revision: "prev-a", after_revision: "prev-b" }],
  });
  assert.equal(previous.recorded, true);
  assert.equal(harness.app.state.history.canUndo(), true);
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.getElementById("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  typeTitle(harness, "Unrecorded sibling");
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  assert.equal(harness.app.state.composer, null);
  assert.equal(allElements(harness.doc.getElementById("toast-viewport"), (node) => node.classList && node.classList.contains("exp-toast")).length, 0);
  assert.equal(harness.app.state.history.peekUndo().label, "Edit title");
  assert.match(allText(harness.doc.getElementById("composer-feedback")), /Created “Unrecorded sibling”/);
});

test("relative create outside the current filtered view restores invoking focus and offers Open task", async () => {
  const server = customRelativeServer({
    capabilities: PAGED_EDITING_CAPABILITIES,
    omitNodeTitle: "Filtered sibling",
  });
  const harness = setup(server);
  await connect(harness);
  await harness.app.navigate("/tasks");
  await settle();
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.getElementById("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  typeTitle(harness, "Filtered sibling");
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  assert.equal(harness.app.engine.topLayer(), null);
  assert.match(allText(harness.doc.getElementById("composer-feedback")), /Created “Filtered sibling”/);
  assert.equal(harness.doc.getElementById("composer-open-task").hidden, false);
  assert.equal(harness.doc.getElementById("composer-open-task").textContent, "Open task");
  assert.equal(harness.doc.activeElement.classList.contains("node"), true);
  assert.match(allText(harness.doc.activeElement), /Parent/);
  assert.notEqual(harness.doc.activeElement, harness.doc.body);
});
test("relative creation refuses unmanaged no-ID headlines locally with zero RPCs and writes", async () => {
  const server = customRelativeServer({
    nodes: [
      relativeNode({
        line: 2,
        byte_start: 25,
        byte_end: 40,
        level: 1,
        id: null,
        title: "Unmanaged task",
      }),
    ],
  });
  server.state.contents["tasks.org"] = "#+TODO: OPEN REVIEW | DONE\r\n* OPEN Unmanaged task\r\n";
  const harness = setup(server);
  await connect(harness);
  await selectRelativeRow(harness, "Unmanaged task");
  const view = harness.doc.getElementById("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  assert.equal(harness.app.engine.topLayer(), null);
  assert.match(harness.doc.getElementById("announcer").textContent, /no Org ID|identified headline/i);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "node.create"), 0);
  assert.equal(server.state.writes, 0);
});

test("pristine relative composer closes cleanly without draft prompt or local draft", async () => {
  const storage = memoryStorage();
  const server = customRelativeServer();
  const harness = setup(server, { storage });
  await connect(harness);
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.getElementById("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  assert.equal(harness.doc.getElementById("composer-save-draft"), null);
  keydown(harness.doc, harness.doc.getElementById("composer-title"), "Escape", { key: "Escape" });
  await settle();
  assert.equal(harness.app.engine.topLayer(), null);
  assert.equal(harness.doc.getElementById("modal-root").children.length, 0);
  assert.equal(storage.getItem("exponential.web.drafts.vault-1"), null);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "node.create"), 0);
  assert.equal(server.state.writes, 0);
});

test("legacy relative drafts derive anchor metadata and capture-only services refuse resume without false success", async () => {
  const legacyDraft = {
    id: "capture:new:capture",
    kind: "capture",
    target: "new",
    field: "capture",
    content: "Legacy relative draft",
    fields: {
      destination: "tasks.org",
      state: "",
      placement: "before",
      intent: "sibling-above",
      anchor_id: "child",
      anchor_title: "Child",
      anchor_path: "tasks.org",
      anchor_level: "2",
    },
    base_revisions: { "tasks.org": "rev-tasks-1" },
    created_at: 1798372800000,
    updated_at: 1798372800000,
    expires_at: 1798372800000 + 7 * 24 * 60 * 60 * 1000,
  };
  const storage = memoryStorage();
  storage.setItem(
    "exponential.web.drafts.vault-1",
    JSON.stringify({
      schema: "exponential.web.drafts",
      schemaVersion: 1,
      drafts: [legacyDraft],
    })
  );
  const server = customRelativeServer();
  const harness = setup(server, { storage });
  await connect(harness);
  openViaKey(harness);
  await settle();
  await click(harness.doc.getElementById("composer-resume"));
  await settle();
  assert.equal(harness.app.state.composer.relative.anchorState, "REVIEW");
  assert.equal(harness.app.state.composer.relative.anchorTerminal, false);
  assert.equal(harness.app.state.composer.stateValue, "REVIEW");
  const before = server.state.contents["tasks.org"];
  pressModEnter(harness);
  await settle();
  await settle();
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(apply.params.state, "REVIEW");
  assert.equal(apply.params.placement, "before");
  assert.equal(apply.params.anchor_id, "child");
  const expected =
    before.slice(0, before.indexOf("** REVIEW Child")) +
    relativeBlock(apply.params.id, 2, "REVIEW", "Legacy relative draft") +
    before.slice(before.indexOf("** REVIEW Child"));
  assert.equal(server.state.contents["tasks.org"], expected);

  const captureOnly = {
    ...PAGED_EDITING_CAPABILITIES,
    vault_id: "vault-capture-only-draft",
    methods: PAGED_EDITING_CAPABILITIES.methods.filter((method) => method !== "node.create"),
  };
  const captureOnlyStorage = memoryStorage();
  captureOnlyStorage.setItem(
    "exponential.web.drafts.vault-capture-only-draft",
    JSON.stringify({
      schema: "exponential.web.drafts",
      schemaVersion: 1,
      drafts: [legacyDraft],
    })
  );
  const restrictedServer = customRelativeServer({ capabilities: captureOnly });
  const restricted = setup(restrictedServer, { storage: captureOnlyStorage });
  await connect(restricted);
  assert.equal(restricted.app.state.mode, "paged");
  const resumeFromList = allElements(
    restricted.doc.getElementById("drafts-list"),
    (node) => node.getAttribute && node.getAttribute("data-draft-action") === "recover"
  )[0];
  assert.ok(resumeFromList);
  await click(resumeFromList);
  await settle();
  assert.equal(restricted.app.engine.topLayer(), null);
  assert.match(restricted.doc.getElementById("announcer").textContent, /requires node\.create/);
  assert.doesNotMatch(restricted.doc.getElementById("announcer").textContent, /Capture draft resumed/);
  assert.equal(countSent(restricted.client, "command.preview"), 0);
  assert.equal(countSent(restricted.client, "node.create"), 0);
  // Opening the normal composer and clicking Resume draft must also refuse
  // without mutating the composer or claiming success.
  openViaKey(restricted);
  await settle();
  const resumeButton = restricted.doc.getElementById("composer-resume");
  if (resumeButton) {
    await click(resumeButton);
    await settle();
  }
  assert.equal(restricted.app.state.composer ? restricted.app.state.composer.relative : null, null);
  assert.doesNotMatch(restricted.doc.getElementById("announcer").textContent, /Capture draft resumed/);
  assert.equal(restrictedServer.state.writes, 0);
});
