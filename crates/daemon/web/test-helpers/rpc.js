"use strict";

const DEFAULT_ASSET_VERSION = "test-asset-version";
const DEFAULT_ACTOR = "shared-rpc-credential";
const DEFAULT_WORKFLOW_DECLARATION = "#+TODO: TODO | DONE";

const DEFAULT_LIMITS = Object.freeze({
  request_bytes: 64 * 1024,
  response_bytes: 1024 * 1024,
  batch_requests: 64,
  view_page_default: 50,
  view_page_max: 200,
  search_page_default: 50,
  search_page_max: 50,
  search_total_max: 500,
  search_query_bytes: 1024,
  query_bytes: 8192,
  query_depth: 16,
  detail_items_max: 200,
  detail_text_chars: 4096,
  batch_items: 64,
  body_bytes: 32 * 1024,
  preview_bytes: 256 * 1024,
  history_entries: 200,
  history_bytes: 20 * 1024 * 1024,
});

const DEFAULT_FILE_META = Object.freeze({
  capture_state: "TODO",
  active_states: ["TODO"],
  terminal_states: ["DONE"],
  workflow_supported: true,
});

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function rpcResponse(result, id = 1) {
  return {
    ok: true,
    status: 200,
    async json() {
      return { jsonrpc: "2.0", result: clone(result), id };
    },
  };
}

function rpcError(code, message, data, id = 1) {
  return {
    ok: true,
    status: 200,
    async json() {
      return {
        jsonrpc: "2.0",
        error: { code, message, ...(data !== undefined ? { data: clone(data) } : {}) },
        id,
      };
    },
  };
}

function makeCapabilities(overrides = {}) {
  const methods = Array.from(
    new Set(
      overrides.methods || [
        "system.capabilities",
        "vault.snapshot",
        "mutations.retry_scope",
        "node.edit_title",
        "command.preview",
      ]
    )
  ).sort();
  const has = (method) => methods.includes(method);
  const editingAllowed = overrides.editing !== undefined ? Boolean(overrides.editing) : true;
  const editing =
    editingAllowed &&
    has("mutations.retry_scope") &&
    (has("node.edit_title") || has("inbox.capture") || has("node.create"));

  return {
    protocol_version: 1,
    asset_version: overrides.asset_version || DEFAULT_ASSET_VERSION,
    vault_id: overrides.vault_id || "vault-1",
    vault: overrides.vault || "TestVault",
    editing,
    previews:
      overrides.previews !== undefined
        ? Boolean(overrides.previews)
        : has("batch.preview") || has("command.preview"),
    undo:
      overrides.undo !== undefined
        ? Boolean(overrides.undo)
        : has("history.undo") || has("undo.apply"),
    notifications:
      overrides.notifications !== undefined
        ? Boolean(overrides.notifications)
        : has("notifications.list") || has("preferences.get"),
    search: overrides.search !== undefined ? Boolean(overrides.search) : has("search.query"),
    changeFeed:
      overrides.changeFeed !== undefined
        ? Boolean(overrides.changeFeed)
        : has("changes.subscribe") && has("changes.poll"),
    methods,
    limits: {
      ...DEFAULT_LIMITS,
      ...(overrides.limits || {}),
    },
  };
}

function makeFileRecord(path, revision, overrides = {}) {
  return {
    path,
    revision,
    capture_state:
      overrides.capture_state !== undefined
        ? overrides.capture_state
        : DEFAULT_FILE_META.capture_state,
    active_states: clone(overrides.active_states || DEFAULT_FILE_META.active_states),
    terminal_states: clone(overrides.terminal_states || DEFAULT_FILE_META.terminal_states),
    workflow_supported:
      overrides.workflow_supported !== undefined
        ? Boolean(overrides.workflow_supported)
        : DEFAULT_FILE_META.workflow_supported,
  };
}

function makeNode(overrides = {}) {
  return {
    path: "TODO.org",
    line: 2,
    byte_start: 10,
    byte_end: 20,
    level: 1,
    id: overrides.id === null ? null : overrides.id || "task-1",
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
    ...overrides,
  };
}

function makeSnapshot(options = {}) {
  const title = options.title || "Alpha";
  const revision = options.revision || "file-rev-1";
  const snapshotRevision = options.snapshotRevision || "snap-1";
  const path = options.path || "TODO.org";
  const nodes = options.nodes
    ? clone(options.nodes)
    : [
        makeNode({
          path,
          id: options.id === null ? null : options.id || "task-1",
          title,
        }),
      ];
  const files = options.files
    ? clone(options.files).map((file) => makeFileRecord(file.path, file.revision, file))
    : [makeFileRecord(path, revision)];
  const views = options.views
    ? clone(options.views)
    : [
        {
          id: "outline",
          label: "Outline",
          query: "archived:false",
          layout: "outline",
          sections: [{ label: path, items: nodes.map((_, index) => index) }],
        },
        {
          id: "inbox",
          label: "Inbox",
          query: "kind:task state:INBOX",
          layout: "list",
          sections: [{ label: null, items: nodes.map((_, index) => index) }],
        },
      ];

  return {
    vault: options.vault || "TestVault",
    snapshot_revision: snapshotRevision,
    today: options.today || "2026-12-23",
    editing: options.editing !== false,
    files,
    nodes,
    views,
  };
}

function makeCommandPreview(command, files, extras = {}) {
  const normalizedFiles = files.map((file) => ({
    path: file.path,
    revision: file.revision,
    after_revision: file.after_revision,
    changed: Boolean(file.changed),
    hunks: clone(file.hunks || []),
  }));
  return {
    command,
    changed: normalizedFiles.some((file) => file.changed),
    files: normalizedFiles,
    ...clone(extras),
  };
}

function makeEditTitleResult({
  id,
  path,
  beforeRevision,
  afterRevision,
  changed,
  actor = DEFAULT_ACTOR,
  actorLabel = null,
  undoToken = null,
}) {
  const result = {
    path,
    id,
    revision: afterRevision,
    changed: Boolean(changed),
    files: [
      {
        path,
        before_revision: beforeRevision,
        after_revision: afterRevision,
        changed: Boolean(changed),
      },
    ],
    actor,
    actor_label: actorLabel,
  };
  if (changed && undoToken) {
    result.undo_token = undoToken;
  }
  return result;
}

function makeNodeDetail(node, file, overrides = {}) {
  const clonedNode = clone(node);
  const fileRecord = makeFileRecord(file.path, file.revision, file);
  const bodyText =
    overrides.body && overrides.body.text !== undefined
      ? overrides.body.text
      : clonedNode.id
        ? ""
        : null;
  const bodyEditable =
    overrides.body && overrides.body.editable !== undefined
      ? Boolean(overrides.body.editable)
      : Boolean(clonedNode.id);
  const bodyReason =
    overrides.body && overrides.body.reason !== undefined
      ? overrides.body.reason
      : clonedNode.id
        ? null
        : "this node has no Org ID; body editing requires a managed ID";

  return {
    vault: overrides.vault || "TestVault",
    node: clonedNode,
    file: fileRecord,
    location: {
      path: fileRecord.path,
      line: clonedNode.line,
      byte_start: clonedNode.byte_start,
      byte_end: clonedNode.byte_end,
      level: clonedNode.level,
      ...(overrides.location || {}),
    },
    span: {
      byte_start: clonedNode.byte_start,
      byte_end: clonedNode.byte_end,
      subtree_byte_start: clonedNode.byte_start,
      subtree_byte_end: clonedNode.byte_end,
      ...(overrides.span || {}),
    },
    body: {
      byte_start: clonedNode.byte_end,
      byte_end: clonedNode.byte_end,
      line_start: clonedNode.line,
      line_end: clonedNode.line,
      length_bytes: 0,
      text: bodyText,
      editable: bodyEditable,
      reason: bodyReason,
      ...(overrides.body || {}),
    },
    tags: clone(overrides.tags || clonedNode.tags || []),
    local_tags: clone(overrides.local_tags || clonedNode.tags || []),
    inherited_tags: clone(overrides.inherited_tags || []),
    properties: clone(overrides.properties || []),
    planning: clone(overrides.planning || []),
    checklists: clone(overrides.checklists || []),
    relations: clone(overrides.relations || { outgoing: [], incoming: [] }),
    activity: clone(overrides.activity || []),
    activity_recorded:
      overrides.activity_recorded !== undefined
        ? Boolean(overrides.activity_recorded)
        : Boolean(overrides.activity && overrides.activity.length > 0),
    workflow: clone(
      overrides.workflow || {
        supported: true,
        declaration: DEFAULT_WORKFLOW_DECLARATION,
        active: ["TODO"],
        terminal: ["DONE"],
      }
    ),
    lifecycle: clone(overrides.lifecycle || { habit: false, repeating: false }),
    children: clone(overrides.children || []),
    open_subtasks: overrides.open_subtasks || 0,
    diagnostics: clone(overrides.diagnostics || []),
    truncated: Boolean(overrides.truncated),
  };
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

function createGatedClient(server, options = {}) {
  const gates = options.gates || [];
  const failures = options.failures || [];
  const sent = [];
  return {
    sent,
    failures,
    async fetch(_url, init) {
      const request = JSON.parse(init.body);
      sent.push({
        method: request.method,
        params: request.params ? clone(request.params) : null,
      });
      const failure = failures.find((entry) => entry.method === request.method && !entry.used);
      if (failure) {
        failure.used = true;
        if (failure.status) {
          return {
            ok: false,
            status: failure.status,
            async json() {
              return {};
            },
          };
        }
        if (failure.transport) throw new Error(failure.message || "network error");
        return rpcError(failure.code, failure.message, failure.data);
      }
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

function canonicalEditTitleFingerprint(params) {
  return JSON.stringify({
    retry_scope: params.retry_scope,
    retry_key: params.retry_key,
    id: params.id,
    expected_revision: params.expected_revision,
    title: params.title,
    actor_label: params.actor_label ?? null,
  });
}

function validateNodeDetailSelector(params) {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return { error: rpcError(-32602, "expected node.detail parameters") };
  }
  const unknown = Object.keys(params).filter((key) => key !== "id" && key !== "key");
  if (unknown.length > 0) {
    return { error: rpcError(-32602, "expected node.detail parameters") };
  }
  const hasId = params.id !== undefined && params.id !== null;
  const hasKey = params.key !== undefined && params.key !== null;
  if (hasId && hasKey) {
    return { error: rpcError(-32602, "provide either id or key, not both") };
  }
  if (!hasId && !hasKey) {
    return { error: rpcError(-32602, "id or key is required") };
  }
  const kind = hasId ? "id" : "key";
  const value = params[kind];
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    return { error: rpcError(-32602, `${kind} must be a non-empty single-line selector`) };
  }
  return { kind, value };
}

function createMockServer(snapshot, options = {}) {
  const state = {
    snapshot,
    calls: [],
    ledger: new Map(),
    writes: 0,
    nextWrite: null,
    previewError: null,
    vaultId: options.vaultId || "vault-1",
    retryScope: options.retryScope || "scope-1",
    commands: options.commands ? clone(options.commands) : ["node.edit_title"],
    paged: Boolean(options.paged),
    pagedEditing: options.pagedEditing !== false,
    pagedNode: options.pagedNode ? clone(options.pagedNode) : null,
    pagedPath: options.pagedPath || "paged.org",
    editParams: null,
  };

  function pagedRevision() {
    return `file-rev-paged-${state.writes + 1}`;
  }

  function pagedSnapshotRevision() {
    return `rev-paged-${state.writes + 1}`;
  }

  function capabilitiesPayload() {
    if (options.capabilities) {
      return typeof options.capabilities === "function"
        ? options.capabilities(state)
        : makeCapabilities(options.capabilities);
    }
    if (state.paged) {
      return makeCapabilities({
        vault: state.snapshot.vault,
        vault_id: options.vaultId || "vault-paged",
        editing: state.pagedEditing,
        previews: state.pagedEditing,
        methods: [
          "system.capabilities",
          "view.query",
          "node.detail",
          "search.query",
          "diagnostics.list",
          ...(state.pagedEditing
            ? ["mutations.retry_scope", "node.edit_title", "command.preview"]
            : []),
        ],
      });
    }
    return makeCapabilities({
      vault: state.snapshot.vault,
      vault_id: state.vaultId,
      editing: state.snapshot.editing !== false,
      methods: [
        "system.capabilities",
        "vault.snapshot",
        "mutations.retry_scope",
        "node.edit_title",
        "command.preview",
      ],
    });
  }

  function findTarget(id) {
    if (state.paged) {
      const node = state.pagedNode && state.pagedNode.id === id ? state.pagedNode : null;
      const file = node ? makeFileRecord(state.pagedPath, pagedRevision()) : null;
      return { node, file };
    }
    const node = state.snapshot.nodes.find((entry) => entry.id === id) || null;
    const file = node
      ? state.snapshot.files.find((entry) => entry.path === node.path) || null
      : null;
    return { node, file };
  }

  async function handle(request) {
    state.calls.push({
      method: request.method,
      params: request.params ? clone(request.params) : null,
    });
    if (options.handlers && typeof options.handlers[request.method] === "function") {
      return options.handlers[request.method](request, state);
    }
    switch (request.method) {
      case "system.ping":
        return rpcResponse({ status: "ok" });
      case "system.commands":
        return rpcResponse({ commands: clone(state.commands) });
      case "system.capabilities":
        return rpcResponse(capabilitiesPayload());
      case "mutations.retry_scope":
        if (!capabilitiesPayload().methods.includes("mutations.retry_scope")) {
          return rpcError(-32601, "method not found");
        }
        return rpcResponse({ retry_scope: state.retryScope });
      case "diagnostics.list":
        return rpcResponse({
          vault: state.snapshot.vault,
          coordination_checked: true,
          count: 0,
          diagnostics: [],
        });
      case "view.query": {
        const node = state.pagedNode;
        const isBoard = Boolean(request.params && request.params.view === "board");
        return rpcResponse({
          view: request.params && request.params.view,
          label: isBoard ? "Board" : "List",
          layout: isBoard ? "board" : "list",
          query: "kind:task archived:false",
          today: state.snapshot.today,
          known_revision: pagedSnapshotRevision(),
          snapshot_revision: pagedSnapshotRevision(),
          files: [makeFileRecord(state.pagedPath, pagedRevision())],
          total: node ? 1 : 0,
          offset: 0,
          limit: DEFAULT_LIMITS.view_page_default,
          returned: node ? 1 : 0,
          has_more: false,
          next_cursor: null,
          grouped: true,
          groups: node
            ? [{ label: isBoard ? "TO DO" : "Paged", total: 1, nodes: [clone(node)] }]
            : [],
        });
      }
      case "node.detail": {
        if (!capabilitiesPayload().methods.includes("node.detail")) {
          return rpcError(-32601, "method not found");
        }
        const selector = validateNodeDetailSelector(request.params);
        if (selector.error) return selector.error;
        const pool = state.paged
          ? state.pagedNode
            ? [state.pagedNode]
            : []
          : state.snapshot.nodes;
        const matches = pool.filter((entry) =>
          selector.kind === "id" ? entry.id === selector.value : entry.exp_key === selector.value
        );
        if (matches.length === 0) {
          return rpcError(-32009, `node ${selector.kind} not found: ${selector.value}`, {
            kind: selector.kind,
            selector: selector.value,
          });
        }
        if (matches.length > 1) {
          const locations = matches.map((entry) => ({
            path: entry.path,
            line: entry.line,
            byte_start: entry.byte_start,
            title: entry.title,
          }));
          return rpcError(
            -32010,
            `ambiguous node ${selector.kind} ${JSON.stringify(selector.value)} matches ${matches.length} locations`,
            {
              kind: selector.kind,
              selector: selector.value,
              matches: locations,
            }
          );
        }
        const node = matches[0];
        const file = state.paged
          ? makeFileRecord(state.pagedPath, pagedRevision())
          : state.snapshot.files.find((entry) => entry.path === node.path) ||
            makeFileRecord(node.path, "file-rev-1");
        return rpcResponse(makeNodeDetail(node, file, { vault: state.snapshot.vault }));
      }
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
        if (!capabilitiesPayload().methods.includes("command.preview")) {
          return rpcError(-32601, "method not found");
        }
        if (state.previewError) {
          return rpcError(state.previewError.code, state.previewError.message);
        }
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
        const { node, file } = findTarget(body.id);
        if (!node || !file || body.expected_revision !== file.revision) {
          return rpcError(-32003, "source revision changed; inspect the source again");
        }
        const changed = body.title !== node.title;
        const afterRevision = changed
          ? state.paged
            ? `file-rev-paged-${state.writes + 2}`
            : `file-rev-${state.writes + 2}`
          : file.revision;
        return rpcResponse(
          makeCommandPreview("node.edit_title", [
            {
              path: node.path,
              revision: file.revision,
              after_revision: afterRevision,
              changed,
              hunks: changed
                ? [
                    {
                      before_start: node.byte_start,
                      before_end: node.byte_end,
                      after_start: node.byte_start,
                      after_end: node.byte_start + Buffer.byteLength(body.title, "utf8"),
                      before: node.title,
                      after: body.title,
                    },
                  ]
                : [],
            },
          ])
        );
      }
      case "node.edit_title": {
        if (!capabilitiesPayload().methods.includes("node.edit_title")) {
          return rpcError(-32601, "method not found");
        }
        const params = request.params || {};
        state.editParams = clone(params);
        if (options.validateRetryScope !== false && params.retry_scope !== state.retryScope) {
          return rpcError(-32004, "retry scope does not match");
        }
        if (typeof params.retry_key !== "string" || !params.retry_key) {
          return rpcError(-32602, "retry_key is required");
        }
        const fingerprint = canonicalEditTitleFingerprint(params);
        const prior = state.ledger.get(params.retry_key);
        if (prior) {
          if (prior.fingerprint !== fingerprint) {
            return rpcError(-32004, "retry key already used for a different request");
          }
          if (prior.error) return prior.error;
          return rpcResponse(prior.result);
        }
        const { node, file } = findTarget(params.id);
        if (!node || !file || params.expected_revision !== file.revision) {
          const error = rpcError(-32003, "source revision changed; inspect the source again");
          state.ledger.set(params.retry_key, { fingerprint, error });
          return error;
        }
        const beforeRevision = file.revision;
        const changed = params.title !== node.title;
        let afterRevision = beforeRevision;
        if (changed) {
          if (state.nextWrite) {
            state.nextWrite(state.snapshot, params);
            afterRevision = state.paged
              ? pagedRevision()
              : (state.snapshot.files.find((entry) => entry.path === node.path) || state.snapshot.files[0])
                  .revision;
          } else if (state.paged) {
            state.writes += 1;
            state.pagedNode.title = params.title;
            afterRevision = pagedRevision();
          } else {
            const next = clone(state.snapshot);
            state.writes += 1;
            next.snapshot_revision = `snap-${state.writes + 1}`;
            const targetFile = next.files.find((entry) => entry.path === node.path) || next.files[0];
            targetFile.revision = `file-rev-${state.writes + 1}`;
            const targetNode = next.nodes.find((entry) => entry.id === params.id);
            if (targetNode) targetNode.title = params.title;
            state.snapshot = next;
            afterRevision = targetFile.revision;
          }
        }
        const result = makeEditTitleResult({
          id: params.id,
          path: node.path,
          beforeRevision,
          afterRevision,
          changed,
          actorLabel: params.actor_label || null,
          undoToken: changed ? `undo-${state.writes}` : null,
        });
        state.ledger.set(params.retry_key, { fingerprint, result });
        return rpcResponse(result);
      }
      default:
        return rpcError(-32601, "method not found");
    }
  }

  return {
    state,
    handle,
    async fetch(_url, init) {
      return handle(JSON.parse(init.body));
    },
  };
}

module.exports = {
  DEFAULT_ACTOR,
  DEFAULT_ASSET_VERSION,
  DEFAULT_LIMITS,
  DEFAULT_WORKFLOW_DECLARATION,
  clone,
  createGate,
  createGatedClient,
  createMockServer,
  makeCapabilities,
  makeCommandPreview,
  makeEditTitleResult,
  makeFileRecord,
  makeNode,
  makeNodeDetail,
  makeSnapshot,
  rpcError,
  rpcResponse,
};
