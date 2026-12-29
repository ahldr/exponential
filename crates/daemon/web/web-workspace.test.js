"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("./test-helpers/test.js");
const {
  allElements,
  allText,
  byClass,
  byTag,
  click,
  configureWindow,
  createClock,
  createDocument,
  fire,
  memoryStorage,
  press,
} = require("./test-helpers/dom.js");

const { createApp } = require("./test-helpers/client.js");

const {
  createGate,
  createGatedClient,
  createMockServer,
  makeFileRecord,
  makeNode,
  makeSnapshot: makeBaseSnapshot,
  rpcError,
  rpcResponse,
} = require("./test-helpers/rpc.js");

const response = rpcResponse;
const errorResponse = rpcError;

function fixtureNodes() {
  const base = (overrides) => makeNode({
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
  return {
    mail: base({
      id: "task-mail",
      exp_key: "IN-1",
      title: "Triage mail",
      keyword: "INBOX",
      priority: "A",
      tags: ["ops"],
      deadline: "<2026-12-24 Thu>",
      line: 10,
      byte_start: 100,
      byte_end: 120,
    }),
    plan: base({
      id: "task-plan",
      exp_key: "PLAN-1",
      title: "Plan launch",
      keyword: "TODO",
      priority: "B",
      tags: ["ops"],
      deadline: "<2026-12-26 Sat>",
      line: 20,
      byte_start: 200,
      byte_end: 220,
    }),
    active: base({
      id: "task-active",
      exp_key: "ACT-1",
      title: "Active solar guide",
      keyword: "ACTIVE",
      priority: "A",
      scheduled: "<2026-12-22 Tue>",
      line: 30,
      byte_start: 300,
      byte_end: 320,
    }),
    done: base({
      id: "task-done",
      title: "Finished work",
      keyword: "DONE",
      is_terminal: true,
      priority: null,
      line: 40,
      byte_start: 400,
      byte_end: 420,
    }),
    waiting: base({
      id: "task-wait",
      exp_key: "WAIT-1",
      title: "Waiting on input",
      keyword: "WAITING",
      priority: "C",
      line: 50,
      byte_start: 500,
      byte_end: 520,
    }),
    archived: base({
      id: "task-archive",
      title: "Archived work",
      keyword: "TODO",
      tags: ["ARCHIVE"],
      archived: true,
      line: 60,
      byte_start: 600,
      byte_end: 620,
    }),
    note: base({
      id: "note-1",
      kind: "note",
      keyword: null,
      title: "Plain note",
      path: "notes.org",
      line: 1,
      byte_start: 10,
      byte_end: 20,
      epic: "",
    }),
  };
}

function detailFor(node, overrides = {}) {
  return {
    vault: "TestVault",
    node,
    file: makeFileRecord(node.path, "file-rev-1"),
    location: { path: node.path, line: node.line, byte_start: node.byte_start, byte_end: node.byte_end, level: node.level },
    span: { byte_start: node.byte_start, byte_end: node.byte_end, subtree_byte_start: node.byte_start, subtree_byte_end: node.byte_end },
    body: { byte_start: node.byte_start + 30, byte_end: node.byte_end + 80, line_start: node.line + 1, line_end: node.line + 3, length_bytes: 50 },
    tags: node.tags,
    local_tags: node.tags,
    properties: [
      { name: "ID", value: node.id || "", line: node.line + 1, byte_start: 1, byte_end: 2, value_byte_start: 1, value_byte_end: 2 },
      { name: "EFFORT", value: "0:45", line: node.line + 2, byte_start: 3, byte_end: 4, value_byte_start: 3, value_byte_end: 4 },
    ],
    planning: [{ kind: "deadline", timestamp: node.deadline || "", line: node.line + 3, byte_start: 5, byte_end: 6, timestamp_byte_start: 5, timestamp_byte_end: 6 }],
    checklists: [{ state: "checked", text: "- [X] Draft copy", line: node.line + 4, byte_start: 7, byte_end: 8, marker_byte_start: 7, marker_byte_end: 8 }],
    relations: {
      outgoing: [
        {
          relationship: "depends_on",
          target_id: "task-plan",
          resolution: "resolved",
          targets: [fixtureNodes().plan],
          line: node.line + 5,
          byte_start: 9,
          byte_end: 10,
        },
      ],
      incoming: [],
    },
    activity: [{ kind: "state_log", timestamp: "2026-12-20 10:00", text: 'State "TODO" from "INBOX"', line: node.line + 6, byte_start: 11, byte_end: 12 }],
    activity_recorded: true,
    diagnostics: [],
    truncated: false,
    ...overrides,
  };
}

function makeSnapshot(overrides = {}) {
  const fixtures = fixtureNodes();
  return makeBaseSnapshot({
    vault: "TestVault",
    snapshotRevision: "snap-1",
    today: "2026-12-23",
    editing: false,
    path: "work.org",
    revision: "file-rev-1",
    files: [makeFileRecord("work.org", "file-rev-1")],
    nodes: [fixtures.mail, fixtures.plan, fixtures.done],
    views: [
      { id: "inbox", label: "Inbox", query: "kind:task state:INBOX", layout: "list", sections: [{ label: null, items: [0] }] },
      { id: "outline", label: "Outline", query: "archived:false", layout: "outline", sections: [{ label: "work.org", items: [0, 1, 2] }] },
      { id: "board", label: "Board", query: "kind:task archived:false", layout: "board", sections: [{ label: "TO DO", items: [0, 1] }, { label: "COMPLETE", items: [2] }] },
    ],
    ...overrides,
  });
}

function pagedCapabilities() {
  return {
    vault: "TestVault",
    vault_id: "vault-test-1",
    asset_version: "asset-1",
    editing: false,
    methods: [
      "changes.poll",
      "diagnostics.list",
      "node.detail",
      "search.query",
      "system.capabilities",
      "system.commands",
      "system.ping",
      "view.query",
      "vault.snapshot",
    ],
    limits: {
      view_page_default: 50,
      view_page_max: 200,
      search_page_default: 50,
      search_page_max: 50,
      search_total_max: 500,
      query_bytes: 8192,
      detail_items_max: 200,
      detail_text_chars: 4096,
    },
  };
}

function createPagedServer(settings = {}) {
  const fixtures = fixtureNodes();
  const detailFixtures = {
    "task-mail": detailFor(fixtures.mail, {
      diagnostics: [
        {
          kind: "duplicate_key",
          scope: "vault",
          path: "work.org",
          line: 3,
          byte_start: 1,
          byte_end: 2,
          message: "duplicate key IN-1",
          guidance: "Every duplicate location is listed.",
        },
      ],
    }),
    "task-plan": detailFor(fixtures.plan, { relations: { outgoing: [], incoming: [] } }),
    "task-active": detailFor(fixtures.active),
    "task-done": detailFor(fixtures.done, { body: undefined, properties: [], checklists: [], activity: [], activity_recorded: false }),
    "task-archive": detailFor(fixtures.archived, {
      tags: ["ARCHIVE"],
      local_tags: ["ARCHIVE"],
    }),
    "note-1": detailFor(fixtures.note, { node: { ...fixtures.note, keyword: null, kind: "note" } }),
  };
  let state = {
    revision: settings.revision || "rev-1",
    capabilitiesRejected: Boolean(settings.capabilitiesRejected),
    viewRejected: Boolean(settings.viewRejected),
    details: settings.details || detailFixtures,
    keys: { "IN-1": "task-mail", "PLAN-1": "task-plan", DUP: null, BROKEN: null },
    duplicateMatches: [
      { path: "work.org", line: 2, byte_start: 10, byte_end: 20, title: "Duplicate first", id: "dup-1", exp_key: "DUP" },
      { path: "other.org", line: 4, byte_start: 30, byte_end: 40, title: "Duplicate second", id: "dup-1", exp_key: "DUP" },
    ],
    diagnostics:
      settings.diagnostics || {
        vault: "TestVault",
        coordination_checked: true,
        count: 1,
        diagnostics: [
          {
            kind: "duplicate_key",
            scope: "vault",
            path: "work.org",
            line: 3,
            byte_start: 10,
            byte_end: 20,
            message: "duplicate key IN-1",
            guidance: "Every duplicate location is listed; commands refuse ambiguous keys.",
          },
        ],
      },
    viewOverride: settings.viewOverride || null,
    detailError: settings.detailError || null,
    snapshotEnabled: Boolean(settings.snapshot),
    previews: [],
    mutations: [],
    failures: [],
  };

  function viewResponseOf(params) {
    const today = params.today || "2026-12-23";
    if (params.known_revision && params.known_revision === state.revision) {
      return response({ unchanged: true, snapshot_revision: state.revision, known_revision: state.revision, today });
    }
    if (state.viewOverride) {
      const overridden = state.viewOverride(params, state);
      if (overridden) return overridden;
    }
    let nodes;
    let groups = null;
    let label = null;
    let layout = null;
    if (params.view === "inbox") {
      nodes = [fixtures.mail];
      label = "Inbox";
      layout = "list";
    } else if (params.view === "backlog") {
      nodes = [fixtures.plan, fixtures.mail, fixtures.active];
      groups = [{ label: "Work", total: nodes.length, nodes }];
      label = "Backlog";
      layout = "backlog";
    } else if (params.view === "outline") {
      nodes = [fixtures.plan, fixtures.mail, fixtures.note];
      groups = [
        { label: "work.org", total: 2, nodes: [fixtures.plan, fixtures.mail] },
        { label: "notes.org", total: 1, nodes: [fixtures.note] },
      ];
      label = "Outline";
      layout = "outline";
    } else if (params.view === "board") {
      nodes = [fixtures.mail, fixtures.plan, fixtures.done];
      groups = [
        { label: "TO DO", total: 2, nodes: [fixtures.mail, fixtures.plan] },
        { label: "IN PROGRESS", total: 0, nodes: [] },
        { label: "WAITING", total: 0, nodes: [] },
        { label: "COMPLETE", total: 1, nodes: [fixtures.done] },
      ];
      label = "Board";
      layout = "board";
    } else if (params.view === "list") {
      nodes = [fixtures.mail, fixtures.plan, fixtures.done];
      label = "List";
      layout = "list";
    } else if (typeof params.query === "string") {
      const query = params.query;
      if (query.includes("NOT state:INBOX") && query.includes("terminal:false")) {
        nodes = [fixtures.plan, fixtures.active, fixtures.waiting];
      } else if (query.includes("deadline:-36500d")) {
        nodes = [fixtures.plan, fixtures.mail, fixtures.active];
      } else if (query.includes("state:WAITING")) {
        nodes = [fixtures.waiting];
      } else if (query.includes("state:TODO OR state:SOMEDAY")) {
        nodes = [fixtures.plan];
      } else if (query.includes("tag:")) {
        nodes = [fixtures.mail, fixtures.plan];
      } else if (query.includes('"Launch"') || query.includes('"launch"')) {
        nodes = [fixtures.plan];
      } else if (query.includes("state:INBOX")) {
        nodes = [fixtures.mail];
      } else if (query.includes("nothing")) {
        nodes = [];
      } else if (query.includes("broken")) {
        nodes = null;
      } else if (query.includes("priority:B")) {
        nodes = [fixtures.plan];
      } else {
        nodes = [fixtures.plan, fixtures.mail, fixtures.done];
      }
      label = null;
      layout = null;
      if (params.group && params.group !== "none") {
        groups = [{ label: params.group === "priority" ? "PRIORITY A" : "TODO", total: nodes.length, nodes }];
      }
    } else {
      return response({ error: "missing view or query" });
    }
    if (typeof params.query === "string" && params.query.includes("broken")) {
      return errorResponse(-32602, "invalid query; unknown clause", { start: 5, end: 8 });
    }
    if (nodes === null) {
      return errorResponse(-32602, "invalid query; unknown clause", { start: 5, end: 8 });
    }
    const total = nodes.length;
    const offset = params.offset !== undefined ? Number(params.offset) : params.cursor ? Number(String(params.cursor).replace("cursor-", "")) || 0 : 0;
    const limit = Number(params.limit) || 50;
    if (groups) {
      const grouped = groups.map((group) => {
        const start = Math.max(0, offset);
        const groupNodes = group.nodes.slice(0, Math.max(0, limit));
        return { label: group.label, total: group.total, nodes: groupNodes };
      });
      return response({
        view: params.view || null,
        label,
        layout,
        query: params.query || (params.view === "inbox" ? "kind:task state:INBOX" : "kind:task archived:false"),
        today,
        known_revision: state.revision,
        snapshot_revision: state.revision,
        files: [makeFileRecord("work.org", "file-rev-1")],
        total,
        offset: 0,
        limit,
        returned: nodes.length,
        has_more: false,
        next_cursor: null,
        grouped: true,
        groups: grouped,
      });
    }
    const page = nodes.slice(offset, offset + limit);
    const hasMore = offset + page.length < total;
    return response({
      view: params.view || null,
      label,
      layout,
      query: params.query || (params.view ? "kind:task archived:false" : ""),
      today,
      known_revision: state.revision,
      snapshot_revision: state.revision,
      files: [makeFileRecord("work.org", "file-rev-1")],
      total,
      offset,
      limit,
      returned: page.length,
      has_more: hasMore,
      next_cursor: hasMore ? `cursor-${offset + page.length}` : null,
      grouped: false,
      nodes: page,
    });
  }

  function searchResponseOf(params) {
    const today = params.today || "2026-12-23";
    const q = params.query || "";
    if (q === "error" || q === "broken") {
      return errorResponse(-32602, "invalid query: unclosed quote", { start: 0, end: 3 });
    }
    if (q === "big") {
      return errorResponse(-32013, "search query exceeds 1024 bytes", { field: "query", max_bytes: 1024, bytes: 1040 });
    }
    const base = {
      query: q,
      scope: params.scope || "vault",
      archived: false,
      sort: "relevance",
      direction: null,
      today,
      known_revision: state.revision,
      snapshot_revision: state.revision,
      files: [makeFileRecord("work.org", "file-rev-1")],
      total: 0,
      truncated: false,
      offset: 0,
      limit: Number(params.limit) || 50,
      returned: 0,
      has_more: false,
      next_cursor: null,
      hits: [],
    };
    if (!q.trim()) return response(base);
    if (q === "DUP") {
      const hits = state.duplicateMatches.map((match) => ({
        ...fixtures.plan,
        id: "dup-1",
        exp_key: "DUP",
        title: match.title,
        path: match.path,
        line: match.line,
        exact: "key",
        ambiguous: true,
        matched_fields: ["key"],
        snippets: [{ field: "key", text: "DUP", ranges: [{ start: 0, end: 3 }] }],
      }));
      return response({ ...base, total: 2, returned: 2, hits });
    }
    if (q === "TASK-MAIL") {
      return response({
        ...base,
        total: 1,
        returned: 1,
        hits: [
          {
            ...fixtures.mail,
            exact: "id",
            ambiguous: false,
            matched_fields: ["id"],
            snippets: [{ field: "id", text: "task-mail", ranges: [{ start: 0, end: 9 }] }],
          },
        ],
      });
    }
    if (q === "page") {
      const cursor = params.cursor;
      const hits = cursor === "page-2"
        ? [{ ...fixtures.plan, id: "task-plan", title: "Second page", exact: null, ambiguous: false, matched_fields: ["title"], snippets: [{ field: "title", text: "Second page", ranges: [{ start: 0, end: 6 }] }] }]
        : [{ ...fixtures.plan, id: "task-plan", title: "First page", exact: null, ambiguous: false, matched_fields: ["title"], snippets: [{ field: "title", text: "First page", ranges: [{ start: 0, end: 5 }] }] }];
      return response({
        ...base,
        total: 2,
        returned: 1,
        has_more: !cursor,
        next_cursor: cursor ? null : "page-2",
        hits,
      });
    }
    if (q === "xss") {
      return response({
        ...base,
        total: 1,
        returned: 1,
        hits: [
          {
            ...fixtures.plan,
            id: "task-plan",
            title: '<img src=x onerror="boom()">',
            exact: null,
            ambiguous: false,
            matched_fields: ["title"],
            snippets: [{ field: "title", text: '<script>alert(1)</script> solar', ranges: [{ start: 8, end: 17 }] }],
          },
        ],
      });
    }
    if (q === "empty") {
      return response(base);
    }
    if (q === "solar") {
      return response({
        ...base,
        total: 2,
        returned: 2,
        hits: [
          {
            ...fixtures.active,
            exact: null,
            ambiguous: false,
            matched_fields: ["title", "body"],
            snippets: [
              { field: "title", text: "Active solar guide", ranges: [{ start: 7, end: 12 }] },
              { field: "body", text: "Café solar ☀ solar", ranges: [{ start: 6, end: 11 }, { start: 16, end: 21 }] },
            ],
          },
          {
            ...fixtures.archived,
            archived: true,
            exact: null,
            ambiguous: false,
            matched_fields: ["body"],
            snippets: [{ field: "body", text: "Archived solar body", ranges: [{ start: 9, end: 14 }] }],
          },
        ],
      });
    }
    const hits = [
      {
        ...fixtures.plan,
        exact: null,
        ambiguous: false,
        matched_fields: ["title"],
        snippets: [{ field: "title", text: fixtures.plan.title, ranges: [] }],
      },
    ];
    return response({
      ...base,
      total: 1,
      returned: 1,
      hits: q === "none" ? [] : hits,
    });
  }

  const handlers = {
    "view.query": (request, serverState) => {
      if (serverState.viewRejected) return errorResponse(-32601, "method not found");
      return viewResponseOf(request.params || {});
    },
    "search.query": (request) => searchResponseOf(request.params || {}),
    "node.detail": (request, serverState) => {
      if (serverState.detailError) {
        return errorResponse(serverState.detailError.code, serverState.detailError.message, serverState.detailError.data);
      }
      const params = request.params || {};
      if (params.id) {
        if (params.id === "dup-1") {
          return errorResponse(-32010, "ambiguous node id dup-1 matches 2 locations", {
            kind: "id",
            selector: params.id,
            matches: serverState.duplicateMatches,
          });
        }
        const detail = serverState.details[params.id];
        if (detail) return response(detail);
        return errorResponse(-32009, `node id not found: ${params.id}`, { kind: "id", selector: params.id });
      }
      if (params.key) {
        if (params.key === "DUP" || params.key === "BROKEN") {
          return errorResponse(-32010, `ambiguous node key ${params.key} matches 2 locations`, {
            kind: "key",
            selector: params.key,
            matches: serverState.duplicateMatches,
          });
        }
        const id = serverState.keys[params.key];
        if (id && serverState.details[id]) return response(serverState.details[id]);
        return errorResponse(-32009, `node key not found: ${params.key}`, { kind: "key", selector: params.key });
      }
      return errorResponse(-32602, "id or key is required");
    },
    "diagnostics.list": (request, serverState) => response(serverState.diagnostics),
    "vault.snapshot": (request, serverState) => {
      if (!serverState.snapshotEnabled) return errorResponse(-32601, "snapshot unavailable");
      if (request.params && request.params.known_revision === serverState.snapshot.snapshot_revision) {
        return response({
          unchanged: true,
          snapshot_revision: serverState.snapshot.snapshot_revision,
          today: serverState.snapshot.today,
        });
      }
      return response(serverState.snapshot);
    },
    "command.preview": (request, serverState) => {
      serverState.previews.push(request.params);
      return errorResponse(-32601, "method not found");
    },
    "node.edit_title": (request, serverState) => {
      serverState.mutations.push(request.params);
      return response({ changed: true, revision: "file-rev-2" });
    },
  };
  if (settings.capabilitiesRejected) {
    handlers["system.capabilities"] = () => errorResponse(-32601, "method not found");
  }

  const server = createMockServer(settings.snapshot || makeSnapshot(), {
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
    capabilities: settings.capabilities || pagedCapabilities(),
    handlers,
  });
  Object.assign(server.state, state);
  state = server.state;
  return server;
}

function makeWindow(doc, options) {
  const win = configureWindow(doc, {
    storage: options.storage || memoryStorage(),
    retryPrefix: "uuid",
    clipboard: { text: "", async writeText(value) { this.text = String(value); } },
    matchMedia: options.matchMedia || ((query) => ({ matches: !!options.compact && query.includes("max-width: 1023px") })),
  });
  win.historyCalls = [];
  for (const method of ["pushState", "replaceState"]) {
    const apply = win.history[method].bind(win.history);
    win.history[method] = (state, title, url) => {
      win.historyCalls.push({ type: method, url });
      if (method === "replaceState" && options.failReplaceState) throw new Error("replaceState failed");
      if (method !== "replaceState" || !options.noopReplaceState) apply(state, title, url);
    };
  }
  if (options.missingReplaceState) win.history.replaceState = undefined;
  return win;
}

// jsdom does not implement full-page navigation. Model only the reload request,
// keeping the real URL and history up to that boundary.
function withLocationReplace(win, options) {
  if (!(options.failReplaceState || options.noopReplaceState || options.missingReplaceState)) return win;
  const replaceCalls = [];
  const replaceState = Object.getPrototypeOf(win.history).replaceState.bind(win.history);
  return new Proxy(win, {
    get(target, key) {
      if (key !== "location") {
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      }
      return {
        get href() { return win.location.href; },
        get origin() { return win.location.origin; },
        get pathname() { return win.location.pathname; },
        get search() { return win.location.search; },
        get hash() { return win.location.hash; },
        replaceCalls,
        replace: options.missingLocationReplace ? undefined : (url) => {
          replaceCalls.push(url);
          replaceState(null, "", url);
        },
      };
    },
  });
}

async function flush() {
  for (let index = 0; index < 10; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function setup(options = {}) {
  const url = new URL(options.path || "/my-work", "http://127.0.0.1:1234");
  if (options.search) url.search = options.search;
  const doc = createDocument(url.href);
  const clock = options.clock || createClock();
  const win = makeWindow(doc, options);
  const browser = withLocationReplace(win, options);
  const server = createPagedServer(options.server || {});
  const client = createGatedClient(server, {
    failures: server.state.failures,
    gates: options.gates || [],
  });
  const requests = [];
  const recordedFetch = async (url, init) => {
    const request = JSON.parse(init.body);
    requests.push({ url, method: request.method, params: request.params || null, init });
    return client.fetch(url, init);
  };
  const fetchImpl =
    typeof options.wrapFetch === "function"
      ? options.wrapFetch(recordedFetch, server)
      : recordedFetch;
  const app = createApp({
    document: doc,
    window: browser,
    fetch: fetchImpl,
    schedule: () => ({ cancel() {} }),
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: () => new Date(2026, 11, 23, 12, 0, 0),
    ...(options.confirm ? { confirm: options.confirm } : {}),
    ...(options.download ? { download: options.download } : {}),
  });
  if (!options.skipConnect) {
    doc.getElementById("token").value = "secret-token";
    await click(doc.getElementById("connect"));
  }
  await flush();
  return { doc, win: browser, server, app, client, clock, requests };
}

function keydown(doc, target, code, extras = {}) {
  return press(target, code, extras);
}

function callsOf(server, method) {
  return server.state.calls.filter((call) => call.method === method);
}

function peekTestNode(overrides) {
  return makeNode({
    path: "peek.org",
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
    epic: "Field notes",
    ...overrides,
  });
}

test("paged connect uses capabilities, view.query and diagnostics.list without vault.snapshot or writes", async () => {
  const { doc, server, app } = await setup({ path: "/triage" });
  assert.equal(app.state.mode, "paged");
  assert.equal(doc.getElementById("status").textContent, "Connected");
  assert.equal(doc.getElementById("stale").hidden, true);
  assert.equal(callsOf(server, "vault.snapshot").length, 0);
  assert.equal(callsOf(server, "command.preview").length, 0);
  assert.equal(callsOf(server, "node.edit_title").length, 0);
  assert.equal(server.state.previews.length, 0);
  assert.equal(server.state.mutations.length, 0);
  assert.equal(callsOf(server, "system.capabilities").length, 1);
  assert.equal(callsOf(server, "view.query").length, 1);
  assert.deepEqual(callsOf(server, "view.query")[0].params.view, "inbox");
  assert.equal(callsOf(server, "diagnostics.list").length, 1);
  assert.match(doc.getElementById("vault-label").textContent, /TestVault/);
  assert.match(doc.getElementById("vault-label").textContent, /read-only S1/);
  assert.ok(allText(doc.getElementById("view")).includes("Triage mail"));
  assert.equal(doc.getElementById("new-task").disabled, true);
  assert.match(doc.getElementById("new-task").getAttribute("title"), /Read-only/i);
  assert.equal(doc.getElementById("edit-panel").hidden, true);
  assert.equal(doc.getElementById("search-trigger").disabled, false);
  assert.equal(doc.getElementById("help-trigger").disabled, false);
  assert.equal(doc.getElementById("filter-toggle").disabled, false);
  assert.equal(doc.getElementById("display-toggle").disabled, false);
  assert.equal(doc.getElementById("peek-toggle").disabled, false);
  const tabs = byClass(doc.getElementById("tabs"), "exp-tab");
  assert.deepEqual(
    tabs.map((tab) => allText(tab)),
    ["Triage", "Backlog", "Outline", "List", "Board"]
  );
  assert.equal(tabs[0].getAttribute("aria-selected"), "true");
  assert.equal(doc.getElementById("view-title").textContent, "Triage");
  assert.equal(doc.getElementById("view-count").textContent, "1");
  assert.match(doc.getElementById("view-query").textContent, /kind:task state:INBOX/);
  const currentNav = allElements(
    doc.getElementById("sidebar"),
    (element) => element.tagName === "A" && element.getAttribute("href") === "/triage"
  )[0];
  assert.ok(currentNav);
  assert.equal(currentNav.getAttribute("aria-current"), "page");
});

test("launch token on the root auto-connects, fills the token property and leaves no URL or storage trace", async () => {
  const storage = memoryStorage();
  const { doc, win, server, app, requests } = await setup({
    path: "/?token=secret-token",
    storage,
    skipConnect: true,
  });
  assert.equal(app.state.mode, "paged");
  assert.equal(app.state.connected, true);
  assert.equal(doc.getElementById("status").textContent, "Connected");
  assert.equal(doc.getElementById("token").value, "secret-token");
  assert.equal(doc.getElementById("token").getAttribute("value"), null);
  assert.equal(win.location.search.includes("token"), false);
  assert.equal(win.location.href.includes("secret-token"), false);
  for (const call of win.historyCalls) {
    assert.equal(call.url.includes("token"), false, `history ${call.type} leaked ${call.url}`);
    assert.equal(call.url.includes("secret-token"), false, `history ${call.type} leaked ${call.url}`);
  }
  for (const [key, value] of storage.data) {
    assert.equal(key.includes("secret-token"), false, `storage key leaked ${key}`);
    assert.equal(String(value).includes("secret-token"), false, `storage value leaked ${value}`);
  }
  for (const element of doc.querySelectorAll("*")) {
    assert.equal(String(element.textContent).includes("secret-token"), false);
    for (const { name, value } of element.attributes) {
      assert.equal(String(value).includes("secret-token"), false, `DOM attribute ${name} leaked token`);
    }
  }
  assert.ok(callsOf(server, "system.ping").length >= 1);
  for (const call of requests) {
    assert.equal(call.url, "/api");
    assert.equal(call.url.includes("secret-token"), false);
    assert.equal(JSON.stringify(call.params || {}).includes("secret-token"), false);
  }
  assert.ok(allText(doc.getElementById("view-title")));
});

test("launch token strips itself while preserving route query parameters and the hash", async () => {
  const { doc, win, app } = await setup({
    path: "/triage?filter=state%3ATODO&token=secret-token&tab=due#focus",
    skipConnect: true,
  });
  assert.equal(app.state.connected, true);
  assert.equal(doc.getElementById("status").textContent, "Connected");
  assert.equal(doc.getElementById("connection-gate").hidden, true);
  assert.equal(win.location.pathname, "/triage");
  assert.equal(win.location.search, "?filter=state%3ATODO&tab=due");
  assert.equal(win.location.hash, "#focus");
  assert.equal(
    win.historyCalls.find((call) => call.type === "replaceState").url,
    "/triage?filter=state%3ATODO&tab=due#focus"
  );
  assert.ok(app.state.connected);
});

test("invalid launch token reports the normal connection error and allows manual retry", async () => {
  const { doc, win, server } = await setup({
    path: "/tasks?token=wrong-token&filter=state:TODO",
    skipConnect: true,
    wrapFetch: (fetch) => async (url, init) => {
      if (init.headers.Authorization !== "Bearer secret-token") {
        return { ok: false, status: 401, async json() { return {}; } };
      }
      return fetch(url, init);
    },
  });
  assert.equal(doc.getElementById("status").textContent, "Disconnected: HTTP 401");
  assert.equal(doc.getElementById("connection-gate").hidden, false);
  assert.equal(doc.getElementById("connect").disabled, false);
  assert.equal(doc.getElementById("token").value, "wrong-token");
  assert.equal(doc.getElementById("token").getAttribute("value"), null);
  assert.equal(win.location.pathname, "/tasks");
  assert.equal(win.location.search, "?filter=state:TODO");
  assert.equal(win.location.href.includes("wrong-token"), false);
  assert.equal(callsOf(server, "system.capabilities").length, 0);
  assert.equal(callsOf(server, "view.query").length, 0);

  doc.getElementById("token").value = "secret-token";
  await click(doc.getElementById("connect"));
  await flush();
  assert.equal(doc.getElementById("status").textContent, "Connected");
  assert.equal(doc.getElementById("connection-gate").hidden, true);
  assert.equal(callsOf(server, "system.capabilities").length, 1);
  assert.equal(callsOf(server, "view.query").length, 1);
});

test("paged connect hides connection gate across status polls and submits on non-composing Enter", async () => {
  const { doc, server, app } = await setup({
    path: "/",
    skipConnect: true,
  });
  const token = doc.getElementById("token");
  const gate = doc.getElementById("connection-gate");
  assert.equal(gate.hidden, false);

  token.value = "secret-token";
  fire(token, "keydown", { key: "Enter", isComposing: true });
  await flush();
  assert.equal(app.state.connected, false);
  assert.equal(gate.hidden, false);

  fire(token, "keydown", { key: "Enter", keyCode: 229 });
  await flush();
  assert.equal(app.state.connected, false);
  assert.equal(gate.hidden, false);

  fire(token, "compositionstart");
  fire(token, "keydown", { key: "Enter" });
  await flush();
  assert.equal(app.state.connected, false);
  assert.equal(gate.hidden, false);
  fire(token, "compositionend");

  const submitEvent = fire(token, "keydown", { key: "Enter" });
  await flush();
  assert.equal(submitEvent.defaultPrevented, true);
  assert.equal(app.state.connected, true);
  assert.equal(doc.getElementById("status").textContent, "Connected");
  assert.equal(gate.hidden, true);

  await app.checkConnection();
  assert.equal(doc.getElementById("status").textContent, "Connected");
  assert.equal(gate.hidden, true);

  server.state.revision = "rev-next";
  await app.checkConnection();
  assert.equal(app.state.stale, true);
  assert.equal(gate.hidden, true);
});

test("launch token on the root preserves query parameters and hash across the redirect", async () => {
  const storage = memoryStorage();
  const { doc, win, server, app } = await setup({
    path: "/?filter=state%3ATODO&token=secret-token&tab=due#focus",
    storage,
    skipConnect: true,
  });
  assert.equal(app.state.connected, true);
  assert.equal(doc.getElementById("status").textContent, "Connected");
  assert.equal(win.location.pathname, "/my-work");
  assert.equal(win.location.search, "?filter=state%3ATODO&tab=due");
  assert.equal(win.location.hash, "#focus");
  assert.equal(win.location.href.includes("secret-token"), false);
  assert.deepEqual(
    win.historyCalls.map((call) => call.url),
    ["/?filter=state%3ATODO&tab=due#focus", "/my-work?filter=state%3ATODO&tab=due#focus"]
  );
  for (const call of win.historyCalls) assert.equal(call.url.includes("token"), false);
  assert.equal(app.state.route.path, "/my-work");
  assert.equal(app.state.route.filter, "state:TODO");
  assert.ok(
    callsOf(server, "view.query").some((call) => String(call.params && call.params.query).includes("state:TODO"))
  );
  for (const [key, value] of storage.data) {
    assert.equal(key.includes("secret-token"), false);
    assert.equal(String(value).includes("secret-token"), false);
  }
});

test("root redirect strips token from a previously stored last route", async () => {
  const storage = memoryStorage();
  storage.setItem(
    "exponential.web.last-route.vault-test-1",
    JSON.stringify("/triage?token=secret-token&filter=state%3ATODO")
  );
  const { doc, win, app } = await setup({
    path: "/",
    storage,
    skipConnect: true,
  });
  doc.getElementById("token").value = "secret-token";
  await click(doc.getElementById("connect"));
  await flush();
  assert.equal(app.state.connected, true);
  assert.equal(win.location.pathname, "/triage");
  assert.equal(win.location.search, "?filter=state%3ATODO");
  assert.equal(win.location.href.includes("secret-token"), false);
  assert.equal(
    storage.getItem("exponential.web.last-route.vault-test-1"),
    JSON.stringify("/triage?filter=state%3ATODO")
  );
});

test("launch token percent-decodes without turning plus into space", async () => {
  const { doc, win, server, app, requests } = await setup({
    path: "/?token=a%2Bb%2Fc%3Dd%20e&x=1",
    skipConnect: true,
  });
  assert.equal(app.state.connected, true);
  assert.equal(doc.getElementById("token").value, "a+b/c=d e");
  assert.equal(doc.getElementById("token").getAttribute("value"), null);
  assert.equal(win.location.search, "?x=1");
  assert.equal(
    requests.find((call) => call.method === "system.ping").init.headers.Authorization,
    "Bearer a+b/c=d e"
  );
});

test("launch token fails closed and reloads a stripped URL when replaceState fails", async () => {
  for (const scenario of [
    { failReplaceState: true },
    { noopReplaceState: true },
    { missingReplaceState: true },
  ]) {
    const storage = memoryStorage();
    const { doc, win, server, app } = await setup({
      path: "/triage?filter=state%3ATODO&token=secret-token#focus",
      storage,
      skipConnect: true,
      ...scenario,
    });
    assert.equal(app.state.attempted, false);
    assert.equal(doc.getElementById("status").textContent, "Not connected");
    assert.equal(doc.getElementById("token").value, "");
    assert.equal(doc.getElementById("token").getAttribute("value"), null);
    assert.deepEqual(win.location.replaceCalls, ["/triage?filter=state%3ATODO#focus"]);
    assert.equal(win.location.pathname, "/triage");
    assert.equal(win.location.search, "?filter=state%3ATODO");
    assert.equal(win.location.hash, "#focus");
    assert.equal(win.location.href.includes("secret-token"), false);
    assert.equal(server.state.calls.length, 0);
    for (const call of win.historyCalls) {
      assert.equal(call.url.includes("token"), false, `history ${call.type} leaked ${call.url}`);
    }

    doc.getElementById("token").value = "secret-token";
    await click(doc.getElementById("connect"));
    await flush();
    assert.equal(doc.getElementById("status").textContent, "Connected");
    for (const [key, value] of storage.data) {
      assert.equal(key.includes("secret-token"), false);
      assert.equal(String(value).includes("secret-token"), false);
    }
  }
});

test("launch token without history.replaceState or location.replace never auto-connects or persists", async () => {
  const storage = memoryStorage();
  const { doc, win, server, app } = await setup({
    path: "/triage?filter=state%3ATODO&token=secret-token#focus",
    storage,
    skipConnect: true,
    missingReplaceState: true,
    missingLocationReplace: true,
  });
  assert.equal(app.state.attempted, false);
  assert.equal(doc.getElementById("status").textContent, "Not connected");
  assert.equal(doc.getElementById("token").value, "");
  assert.equal(server.state.calls.length, 0);
  assert.equal(win.location.search, "?filter=state%3ATODO&token=secret-token");

  doc.getElementById("token").value = "secret-token";
  await click(doc.getElementById("connect"));
  await flush();
  assert.equal(doc.getElementById("status").textContent, "Connected");
  assert.equal(app.state.route.url.includes("secret-token"), false);
  await app.navigate("/my-work");
  for (const call of win.historyCalls) {
    assert.equal(call.url.includes("token"), false, `history ${call.type} leaked ${call.url}`);
  }
  for (const [key, value] of storage.data) {
    assert.equal(key.includes("secret-token"), false);
    assert.equal(String(value).includes("secret-token"), false);
  }
  const storedRoutes = Array.from(storage.data.entries())
    .filter(([key]) => key.includes(".last-route."))
    .map(([, value]) => JSON.parse(value));
  assert.deepEqual(storedRoutes, ["/my-work"]);
});

test("paged S1 edit attempts and reloads send zero preview or mutation RPCs", async () => {
  const { doc, server, app } = await setup({ path: "/tasks" });
  assert.equal(app.state.mode, "paged");
  await doc.getElementById("view").focus();
  keydown(doc, doc.getElementById("view"), "KeyJ", { key: "j" });
  assert.equal(app.state.selectedKey.includes("work.org"), true);
  const before = server.state.calls.length;
  await app.saveTitle();
  await app.executeCommand(
    "node.edit_title",
    { kind: "nodes", ids: ["task-plan"], count: 1 },
    { source: "key", args: { action: "commit" } }
  );
  keydown(doc, doc.getElementById("view"), "KeyE", { key: "e" });
  await flush();
  assert.equal(doc.getElementById("edit-panel").hidden, true);
  assert.equal(doc.getElementById("save-title").disabled, true);
  await click(doc.getElementById("reload"));
  await flush();
  assert.equal(callsOf(server, "command.preview").length, 0);
  assert.equal(callsOf(server, "node.edit_title").length, 0);
  assert.equal(server.state.previews.length, 0);
  assert.equal(server.state.mutations.length, 0);
  const sent = server.state.calls.slice(before).map((call) => call.method);
  assert.equal(sent.includes("command.preview"), false);
  assert.equal(sent.includes("node.edit_title"), false);
});

test("built-in routes query the shared built-in view semantics and render list, board, outline and backlog layouts", async () => {
  const { doc, server, app } = await setup({ path: "/tasks" });
  assert.equal(callsOf(server, "view.query")[0].params.view, "list");
  assert.ok(allText(doc.getElementById("view")).includes("Plan launch"));
  assert.equal(byClass(doc.getElementById("view"), "exp-row").length, 3);
  assert.equal(byClass(doc.getElementById("view"), "exp-board-column").length, 0);

  const boardTab = byClass(doc.getElementById("tabs"), "exp-tab").find((tab) => allText(tab) === "Board");
  await click(boardTab);
  await flush();
  assert.equal(app.state.route.path, "/board");
  assert.equal(callsOf(server, "view.query").at(-1).params.view, "board");
  assert.equal(doc.getElementById("view-title").textContent, "Board");
  const columns = byClass(doc.getElementById("view"), "exp-board-column");
  assert.equal(columns.length, 4);
  assert.equal(byClass(doc.getElementById("view"), "exp-card").length, 3);
  assert.ok(allText(doc.getElementById("view")).includes("IN PROGRESS"));
  assert.ok(allText(doc.getElementById("view")).includes("No tasks"));

  await doc.getElementById("view").focus();
  const toggle = keydown(doc, doc.getElementById("view"), "KeyB", { metaKey: true, key: "b" });
  assert.equal(toggle.defaultPrevented, true);
  await flush();
  assert.equal(app.state.route.path, "/tasks");
  assert.equal(callsOf(server, "view.query").at(-1).params.view, "list");

  await app.navigate("/outline");
  await flush();
  assert.equal(callsOf(server, "view.query").at(-1).params.view, "outline");
  assert.ok(allText(doc.getElementById("view")).includes("notes.org"));
  assert.equal(byClass(doc.getElementById("view"), "exp-group").length, 2);

  await app.navigate("/backlog");
  await flush();
  assert.equal(callsOf(server, "view.query").at(-1).params.view, "backlog");
  assert.ok(allText(doc.getElementById("view")).includes("Work"));

  await app.navigate("/active");
  await flush();
  assert.match(callsOf(server, "view.query").at(-1).params.query, /state:TODO OR state:SOMEDAY/);
  assert.equal(doc.getElementById("view-title").textContent, "Active");
});

test("my work tabs, tags, placeholders, inbox notifications and views index are explicit read-only routes", async () => {
  const { doc, server, app } = await setup({ path: "/my-work" });
  assert.equal(app.state.mode, "paged");
  assert.equal(callsOf(server, "view.query")[0].params.query.includes("terminal:false"), true);
  assert.equal(callsOf(server, "view.query")[0].params.query.includes("NOT state:INBOX"), true);
  const labels = byClass(doc.getElementById("view"), "exp-group-header-label").map((node) => allText(node));
  assert.deepEqual(labels, ["Active", "Upcoming", "Waiting"]);
  assert.ok(allText(doc.getElementById("view")).includes("Plan launch"));

  await app.navigate("/my-work?tab=due");
  await flush();
  assert.equal(callsOf(server, "view.query").at(-1).params.query.includes("deadline:-36500d"), true);
  await app.navigate("/my-work?tab=triage");
  await flush();
  assert.equal(callsOf(server, "view.query").at(-1).params.view, "inbox");
  await app.navigate("/my-work?tab=activity");
  await flush();
  assert.ok(allText(doc.getElementById("view")).includes("No activity feed"));

  await app.navigate("/tags/ops");
  await flush();
  assert.equal(callsOf(server, "view.query").at(-1).params.query, "kind:task archived:false tag:ops");
  assert.equal(doc.getElementById("view-title").textContent, "Tag #ops");
  await app.navigate("/tags");
  await flush();
  assert.equal(app.state.route.kind, "placeholder");
  assert.equal(app.state.route.label, "Tags");
  assert.ok(allText(doc.getElementById("view")).includes("Tags is not available in the S1 read-only workspace"));
  assert.equal(allText(doc.getElementById("view")).includes("Page not found"), false);

  await app.navigate("/inbox");
  await flush();
  assert.ok(allText(doc.getElementById("view")).includes("Inbox is empty"));
  assert.ok(allText(doc.getElementById("view")).includes("Triage task queue"));
  await app.navigate("/projects");
  await flush();
  assert.ok(allText(doc.getElementById("view")).includes("not available in the S1 read-only workspace"));
  assert.equal(callsOf(server, "vault.snapshot").length, 0);

  await app.navigate("/views");
  await flush();
  const viewsText = allText(doc.getElementById("view"));
  assert.ok(viewsText.includes("Built-in · read-only"));
  assert.ok(viewsText.includes("Triage"));
  assert.ok(viewsText.includes("Backlog"));
});

test("deep links use node.detail by ID and key, render fixed fields, and list ambiguous matches without selecting one", async () => {
  const { doc, server, app } = await setup({ path: "/tasks/task-mail" });
  assert.equal(app.state.route.kind, "detail");
  const detailCalls = callsOf(server, "node.detail");
  assert.deepEqual(detailCalls[0].params, { id: "task-mail" });
  assert.equal(callsOf(server, "vault.snapshot").length, 0);
  const labels = byClass(doc.getElementById("view"), "exp-property-label").map((node) => allText(node));
  assert.deepEqual(labels, [
    "State",
    "Priority",
    "Project",
    "Milestone",
    "Cycle",
    "Labels",
    "Scheduled",
    "Deadline",
    "Effort",
    "Energy",
    "Parent",
    "Blocked by",
    "Blocking",
    "Duplicate of",
    "Duplicated by",
    "Related to",
    "Links & attachments",
    "Source & timestamps",
  ]);
  const text = allText(doc.getElementById("view"));
  assert.ok(text.includes("Triage mail"));
  assert.ok(text.includes("IN-1"));
  assert.ok(text.includes("Blocked by"));
  assert.ok(text.includes("Plan launch"));
  assert.ok(text.includes("Draft copy"));
  assert.ok(text.includes("State \"TODO\" from \"INBOX\""));
  assert.ok(text.includes("duplicate key IN-1"));
  assert.ok(text.includes("Body text is not returned by node.detail"));
  assert.equal(text.toLowerCase().includes("assignee"), false);
  assert.equal(text.toLowerCase().includes("comment"), false);

  await app.navigate("/keys/PLAN-1");
  await flush();
  assert.deepEqual(callsOf(server, "node.detail").at(-1).params, { key: "PLAN-1" });
  assert.equal(app.state.route.kind, "detail");
  assert.equal(app.state.route.path, "/tasks/task-plan");
  assert.equal(doc.getElementById("view-title").textContent, "Plan launch");

  await app.navigate("/keys/DUP");
  await flush();
  assert.equal(app.state.route.kind, "key");
  assert.equal(app.state.selectedKey, null);
  const ambiguous = allText(doc.getElementById("view"));
  assert.ok(ambiguous.includes("Ambiguous node"));
  assert.ok(ambiguous.includes("work.org:2"));
  assert.ok(ambiguous.includes("other.org:4"));
  assert.ok(ambiguous.includes("Duplicate first"));
  assert.ok(ambiguous.includes("Duplicate second"));
  assert.equal(byClass(doc.getElementById("view"), "exp-row").length, 0);

  await app.navigate("/tasks/task-archive");
  await flush();
  assert.ok(allText(doc.getElementById("view")).includes("Archived task"));
  assert.ok(allText(doc.getElementById("view")).includes("Archived work"));

  await app.navigate("/tasks/does-not-exist");
  await flush();
  assert.ok(allText(doc.getElementById("view")).includes("Not found"));
  assert.ok(allText(doc.getElementById("view")).includes("does-not-exist"));
});

test("detail Back restores the list route, selection and focus", async () => {
  const { doc, server, app } = await setup({ path: "/tasks" });
  const rows = byClass(doc.getElementById("view"), "node");
  await click(rows[1]);
  await flush();
  assert.equal(app.state.selectedKey.includes("work.org"), true);
  const selectedId = app.state.selectedKey;
  await doc.getElementById("view").focus();
  const enter = keydown(doc, doc.getElementById("view"), "Enter", { key: "Enter" });
  assert.equal(enter.defaultPrevented, true);
  await flush();
  assert.equal(app.state.route.path, "/tasks/task-plan");
  assert.equal(callsOf(server, "node.detail").length, 1);
  const back = byClass(doc.getElementById("view"), "exp-btn").find((button) => allText(button) === "Back");
  assert.ok(back, "detail Back button missing");
  await click(back);
  await flush();
  assert.equal(app.state.route.path, "/tasks");
  assert.equal(app.state.selectedKey, selectedId);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
});

test("route navigation commands and History API cover g routes, search, views, settings and popstate", async () => {
  const { doc, server, app, win } = await setup({ path: "/tasks" });
  await doc.getElementById("view").focus();
  keydown(doc, doc.getElementById("view"), "KeyG", { key: "g" });
  keydown(doc, doc.getElementById("view"), "KeyT", { key: "t" });
  await flush();
  assert.equal(app.state.route.path, "/triage");
  assert.equal(callsOf(server, "view.query").at(-1).params.view, "inbox");
  keydown(doc, doc.getElementById("view"), "KeyG", { key: "g" });
  keydown(doc, doc.getElementById("view"), "KeyB", { key: "b" });
  await flush();
  assert.equal(app.state.route.path, "/backlog");
  keydown(doc, doc.getElementById("view"), "KeyG", { key: "g" });
  keydown(doc, doc.getElementById("view"), "KeyV", { key: "v" });
  await flush();
  assert.equal(app.state.route.path, "/views");
  keydown(doc, doc.getElementById("view"), "KeyG", { key: "g" });
  keydown(doc, doc.getElementById("view"), "KeyA", { key: "a" });
  await flush();
  assert.equal(app.state.route.path, "/tasks");
  const triageNav = allElements(
    doc.getElementById("sidebar"),
    (element) => element.tagName === "A" && element.getAttribute("href") === "/triage"
  )[0];
  assert.ok(triageNav);
  await click(triageNav);
  await flush();
  assert.equal(app.state.route.path, "/triage");
  assert.ok(win.historyCalls.some((call) => call.type === "pushState" && call.url === "/triage"));

  keydown(doc, doc.getElementById("view"), "Comma", { metaKey: true, key: "," });
  await flush();
  assert.equal(app.state.route.path, "/settings");
  assert.ok(allText(doc.getElementById("view")).includes("Read-only S1 workspace"));
  assert.ok(allText(doc.getElementById("view")).includes("duplicate key IN-1"));
  assert.ok(allText(doc.getElementById("view")).includes("work.org:3"));

  await app.navigate("/tasks");
  await flush();
  win.history.replaceState(null, "", "/board");
  fire(win, "popstate");
  await flush();
  assert.equal(app.state.route.path, "/board");
  assert.equal(callsOf(server, "view.query").at(-1).params.view, "board");
});

test("settings theme and density preferences persist device-locally without vault writes", async () => {
  const storage = memoryStorage();
  const { doc, server, app, win } = await setup({ path: "/settings", storage });
  const buttons = byClass(doc.getElementById("view"), "exp-btn");
  const theme = buttons.find((button) => allText(button).includes("Theme"));
  const density = buttons.find((button) => allText(button).includes("Density"));
  await click(theme);
  await click(density);
  await flush();
  assert.equal(doc.documentElement.getAttribute("data-theme"), "light");
  assert.equal(doc.documentElement.getAttribute("data-density"), "dense");
  const saved = JSON.parse(win.localStorage.getItem("exponential.web.preferences.vault-test-1"));
  assert.equal(saved.theme, "light");
  assert.equal(saved.density, "dense");
  assert.equal(win.localStorage.getItem("exponential.web.preferences"), null);
  assert.equal(win.localStorage.getItem("exponential.web.active-vault"), "vault-test-1");
  assert.equal(callsOf(server, "command.preview").length, 0);
  assert.equal(callsOf(server, "node.edit_title").length, 0);
  assert.equal(server.state.previews.length, 0);
  assert.equal(server.state.mutations.length, 0);
});

test("in-view filter sends shared view.query requests, preserves filter in URL and handles invalid clauses inline", async () => {
  const { doc, server, app, win } = await setup({ path: "/tasks" });
  const input = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  assert.ok(input, "filter input missing");
  assert.ok(allText(doc.getElementById("filter-bar")).includes("View query: kind:task archived:false"));
  assert.equal(input.getAttribute("aria-describedby"), "view-query");
  assert.match(doc.getElementById("view-query").textContent, /kind:task archived:false/);
  input.value = "Launch";
  fire(input, "input");
  const enter = fire(input, "keydown", { key: "Enter" });
  assert.equal(enter.defaultPrevented, true);
  await flush();
  const filteredCall = callsOf(server, "view.query").at(-1);
  assert.equal(filteredCall.params.query, 'kind:task archived:false "Launch"');
  assert.ok(win.location.search.includes("filter=Launch"));
  assert.ok(allText(doc.getElementById("view")).includes("Plan launch"));
  assert.equal(byClass(doc.getElementById("view"), "exp-row").length, 1);
  const chip = byClass(doc.getElementById("filter-bar"), "exp-filter-chip");
  assert.equal(chip.length, 1);
  assert.ok(allText(chip[0]).includes("Temporary filter"));
  const remove = byClass(doc.getElementById("filter-bar"), "exp-filter-chip-remove")[0];
  await click(remove);
  await flush();
  assert.equal(callsOf(server, "view.query").at(-1).params.view, "list");
  assert.equal(win.location.search, "");

  const input2 = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  input2.value = "state:INBOX";
  fire(input2, "keydown", { key: "Enter" });
  await flush();
  assert.equal(callsOf(server, "view.query").at(-1).params.query, "kind:task archived:false state:INBOX");
  assert.ok(allText(doc.getElementById("view")).includes("Triage mail"));

  const input3 = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  input3.value = "broken:";
  fire(input3, "keydown", { key: "Enter" });
  await flush();
  assert.ok(allText(doc.getElementById("filter-bar")).includes("invalid query; unknown clause"));
  assert.ok(allText(doc.getElementById("filter-bar")).includes("bytes 5–8"));
  assert.ok(app.state.workspace, "invalid filter keeps the last valid workspace");
  assert.equal(app.state.filterError !== null, true);
  assert.equal(doc.getElementById("filter-toggle").disabled, false);
  assert.equal(byClass(doc.getElementById("view"), "exp-row").length, 1);
  assert.ok(allText(doc.getElementById("view")).includes("Triage mail"));
  assert.equal(doc.getElementById("filter-bar").querySelector("#view-filter-input"), input3);
});

test("in-view filter empty result shows a named empty state with Clear filters", async () => {
  const { doc, server, app } = await setup({ path: "/tasks" });
  const input = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  input.value = "nothing matches";
  fire(input, "keydown", { key: "Enter" });
  await flush();
  const text = allText(doc.getElementById("view"));
  assert.ok(text.includes("No tasks match"));
  assert.ok(text.includes("Clear filters"));
  const clear = byClass(doc.getElementById("view"), "exp-btn").find((button) => allText(button) === "Clear filters");
  await click(clear);
  await flush();
  assert.equal(callsOf(server, "view.query").at(-1).params.view, "list");
});

test("display dialog submits grouping/sort parameters, toggles properties, persists overrides and restores focus", async () => {
  const storage = memoryStorage();
  const { doc, server, app, win } = await setup({ path: "/tasks", storage });
  await click(doc.getElementById("display-toggle"));
  await flush();
  const modal = doc.getElementById("modal-root");
  const dialog = modal.querySelector(".exp-display-dialog");
  assert.ok(dialog);
  assert.equal(dialog.getAttribute("role"), "dialog");
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  const buttons = byClass(modal, "exp-display-option");
  const stateGroup = buttons.find((button) => allText(button) === "State");
  await click(stateGroup);
  await flush();
  const groupedCall = callsOf(server, "view.query").at(-1);
  assert.equal(groupedCall.params.view, "list");
  assert.equal(groupedCall.params.group, "state");
  assert.equal(app.state.display.group, "state");
  const stored = JSON.parse(win.localStorage.getItem("exponential.web.display.vault-test-1"));
  assert.equal(stored["view:list"].group, "state");
  const disabled = byClass(modal, "exp-display-option").find((button) => allText(button) === "Created date");
  assert.equal(disabled.disabled, true);
  assert.match(disabled.getAttribute("title"), /IDX-9/);
  const labelsButton = byClass(modal, "exp-display-option").find((button) => allText(button) === "Labels");
  assert.equal(labelsButton.getAttribute("aria-pressed"), "false");
  await click(labelsButton);
  await flush();
  const labelsAfter = byClass(modal, "exp-display-option").find((button) => allText(button) === "Labels");
  assert.equal(labelsAfter.getAttribute("aria-pressed"), "true");
  assert.equal(app.state.display.props.labels, true);
  const reset = byClass(modal, "exp-btn").find((button) => allText(button) === "Reset display overrides");
  await click(reset);
  await flush();
  assert.equal(app.state.display.group, null);
  assert.equal(callsOf(server, "view.query").at(-1).params.group, undefined);
  const focusEvent = keydown(doc, doc.activeElement || doc.getElementById("modal-root"), "Escape", { key: "Escape" });
  assert.equal(focusEvent.defaultPrevented, true);
  await flush();
  assert.equal(modal.children.length, 0);
  assert.equal(doc.activeElement, doc.getElementById("display-toggle"));
});

test("global search route opens from slash, queries search.query with debounce, renders safe snippets and exact hits", async () => {
  const { doc, server, app, win, clock } = await setup({ path: "/tasks" });
  await doc.getElementById("view").focus();
  const slash = keydown(doc, doc.getElementById("view"), "Slash", { key: "/" });
  assert.equal(slash.defaultPrevented, true);
  await flush();
  assert.equal(app.state.route.path, "/search");
  assert.equal(callsOf(server, "search.query").length, 0);
  const input = doc.getElementById("view").querySelector("#search-input");
  assert.ok(input);
  assert.equal(doc.activeElement, input);
  input.focus();
  input.value = "solar";
  fire(input, "input");
  clock.advance(190);
  await flush();
  const searchCalls = callsOf(server, "search.query");
  assert.equal(searchCalls.length, 1);
  assert.equal(searchCalls[0].params.query, "solar");
  assert.equal(searchCalls[0].params.scope, "vault");
  assert.equal(searchCalls[0].params.limit, 50);
  assert.ok(win.location.search.includes("q=solar"));
  const view = doc.getElementById("view");
  assert.ok(allText(view).includes("Active solar guide"));
  assert.ok(allText(view).includes("Archived"));
  assert.ok(allText(view).includes("work.org:30"));
  const marks = byTag(view, "MARK");
  assert.ok(marks.length >= 2);
  assert.ok(marks.some((mark) => mark.textContent === "solar"));
  assert.ok(allText(view).includes("1 shown of 2") || allText(view).includes("2 shown of 2"));
  const currentInput = view.querySelector("#search-input");
  assert.equal(doc.activeElement, currentInput);

  currentInput.value = "xss";
  fire(currentInput, "input");
  clock.advance(190);
  await flush();
  assert.equal(byTag(doc.getElementById("view"), "IMG").length, 0);
  assert.equal(byTag(doc.getElementById("view"), "SCRIPT").length, 0);
  assert.ok(allText(doc.getElementById("view")).includes('<img src=x onerror="boom()">'));
  assert.ok(allText(doc.getElementById("view")).includes('<script>alert(1)</script> solar'));

  const input3 = doc.getElementById("view").querySelector("#search-input");
  input3.value = "TASK-MAIL";
  const form = byTag(doc.getElementById("view"), "FORM")[0];
  fire(input3, "input");
  fire(form, "submit");
  await flush();
  assert.equal(callsOf(server, "search.query").at(-1).params.query, "TASK-MAIL");
  const open = byClass(doc.getElementById("view"), "exp-search-hit-open")[0];
  assert.ok(open);
  assert.equal(open.getAttribute("data-hit-id"), "task-mail");
  await click(open);
  await flush();
  assert.equal(app.state.route.path, "/tasks/task-mail");
  assert.equal(callsOf(server, "node.detail").at(-1).params.id, "task-mail");
});

test("search detail open focuses heading, Escape restores hit focus, and detail reload refreshes the snapshot revision", async () => {
  const { doc, app } = await setup({ path: "/search?q=TASK-MAIL" });
  await flush();
  const hit = byClass(doc.getElementById("view"), "exp-search-hit-open")[0];
  assert.ok(hit);
  assert.equal(hit.getAttribute("data-hit-id"), "task-mail");
  await click(hit);
  await flush();
  assert.equal(app.state.route.kind, "detail");
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("exp-detail-title"));
  const escape = keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  await flush();
  assert.equal(app.state.route.path, "/search");
  assert.equal(app.state.route.q, "TASK-MAIL");
  const restored = byClass(doc.getElementById("view"), "exp-search-hit-open")[0];
  assert.ok(restored);
  assert.equal(doc.activeElement, restored);
  assert.equal(doc.activeElement.getAttribute("data-hit-id"), "task-mail");

  const detail = await setup({ path: "/tasks/task-mail" });
  await flush();
  assert.equal(detail.app.state.snapshotRevision, "rev-1");
  detail.server.state.revision = "rev-2";
  const reloaded = await detail.app.reloadCurrentRoute();
  assert.equal(reloaded, true);
  assert.equal(detail.app.state.snapshotRevision, "rev-2");
  await detail.app.checkConnection();
  assert.equal(detail.app.state.stale, false);
  assert.equal(detail.doc.getElementById("stale").hidden, true);
});

test("search handles ambiguous hits, empty results, paging, scopes and server errors", async () => {
  const { doc, server, app } = await setup({ path: "/search?q=DUP" });
  await flush();
  assert.equal(callsOf(server, "search.query").length, 1);
  const text = allText(doc.getElementById("view"));
  assert.ok(text.includes("Ambiguous match; select none"));
  assert.ok(text.includes("work.org:2"));
  assert.ok(text.includes("other.org:4"));
  assert.equal(byClass(doc.getElementById("view"), "exp-search-hit-open").length, 0);

  await app.navigate("/search?q=empty");
  await flush();
  assert.ok(allText(doc.getElementById("view")).includes("No matches for"));
  await app.navigate("/search?q=page&scope=task");
  await flush();
  assert.equal(callsOf(server, "search.query").at(-1).params.scope, "task");
  assert.ok(allText(doc.getElementById("view")).includes("First page"));
  const more = byClass(doc.getElementById("view"), "exp-btn").find((button) => allText(button) === "More results");
  assert.ok(more);
  await click(more);
  await flush();
  assert.equal(callsOf(server, "search.query").at(-1).params.cursor, "page-2");
  assert.ok(allText(doc.getElementById("view")).includes("First page"));
  assert.ok(allText(doc.getElementById("view")).includes("Second page"));

  await app.navigate("/search?q=broken");
  await flush();
  assert.ok(allText(doc.getElementById("view")).includes("Search failed"));
  assert.ok(allText(doc.getElementById("view")).includes("unclosed quote"));
  await app.navigate("/search?q=big");
  await flush();
  assert.ok(allText(doc.getElementById("view")).includes("exceeds 1024 bytes"));

  await app.navigate("/search");
  await flush();
  const recents = byClass(doc.getElementById("view"), "exp-recent-searches")[0];
  assert.ok(recents);
  const scope = doc.getElementById("view").querySelector("#search-scope");
  const input = doc.getElementById("view").querySelector("#search-input");
  input.value = "solar";
  scope.value = "task";
  fire(scope, "change");
  await flush();
  assert.equal(callsOf(server, "search.query").at(-1).params.scope, "task");
});

test("Space opens read-only peek with details and stack back, Escape and Space restore row focus, and x is disabled", async () => {
  const { doc, server, app } = await setup({ path: "/tasks" });
  const rows = byClass(doc.getElementById("view"), "node");
  await click(rows[0]);
  await flush();
  await doc.getElementById("view").focus();
  const space = keydown(doc, doc.activeElement || doc.getElementById("view"), "Space", { key: " " });
  assert.equal(space.defaultPrevented, true);
  await flush();
  assert.equal(app.state.peekOpen, true);
  assert.equal(callsOf(server, "node.detail").at(-1).params.id, "task-mail");
  const peek = doc.getElementById("peek-region").querySelector(".exp-peek");
  assert.ok(peek);
  assert.ok(allText(peek).includes("Triage mail"));
  assert.ok(allText(peek).includes("Blocked by"));
  assert.ok(allText(peek).includes("Draft copy"));
  assert.equal(byClass(peek, "exp-peek-back").length, 0);
  const close = doc.getElementById("peek-region").querySelector(".exp-peek-close");
  close.focus();
  const escape = keydown(doc, close, "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  await flush();
  assert.equal(app.state.peekOpen, false);
  assert.equal(doc.getElementById("peek-region").children.length, 0);
  assert.equal(app.engine.getLayers().length, 0);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  const peekButtons = byClass(doc.getElementById("view"), "exp-row-peek");
  await click(peekButtons[0]);
  await flush();
  assert.equal(app.state.peekOpen, true);
  await click(peekButtons[1]);
  await flush();
  assert.equal(app.state.peekStack.length, 1);
  assert.equal(callsOf(server, "node.detail").at(-1).params.id, "task-plan");
  const back = doc.getElementById("peek-region").querySelector(".exp-peek-back");
  assert.ok(back);
  await click(back);
  await flush();
  assert.ok(allText(doc.getElementById("peek-region")).includes("Triage mail"));
  assert.equal(app.state.peekStack.length, 0);
  const closeButton = doc.getElementById("peek-region").querySelector(".exp-peek-close");
  await click(closeButton);
  await flush();
  assert.equal(app.state.peekOpen, false);

  await app.navigate("/tasks/task-mail");
  await flush();
  await doc.getElementById("view").focus();
  const beforeCalls = server.state.calls.length;
  const x = keydown(doc, doc.getElementById("view"), "KeyX", { key: "x" });
  assert.equal(x.defaultPrevented, true);
  assert.match(doc.getElementById("announcer").textContent, /read-only/i);
  assert.equal(server.state.calls.length, beforeCalls);
  assert.equal(server.state.mutations.length, 0);
});

test("stale poll preserves data, blocks reads until explicit reload, and disconnect reconnect requires reload", async () => {
  const { doc, server, app } = await setup({ path: "/tasks" });
  assert.ok(allText(doc.getElementById("view")).includes("Triage mail"));
  server.state.revision = "rev-2";
  await app.checkConnection();
  assert.equal(app.state.stale, true);
  assert.equal(app.state.connected, true);
  assert.equal(doc.getElementById("stale").hidden, false);
  assert.match(doc.getElementById("stale").textContent, /vault state or local date changed/i);
  assert.equal(doc.getElementById("status").textContent, "Connected — vault changed");
  assert.ok(allText(doc.getElementById("view")).includes("Triage mail"));
  assert.equal(callsOf(server, "view.query").at(-1).params.known_revision, "rev-1");

  const callsBeforeFilter = server.state.calls.length;
  const filterInput = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  filterInput.value = "Launch";
  fire(filterInput, "keydown", { key: "Enter" });
  await flush();
  assert.equal(server.state.calls.length, callsBeforeFilter);
  assert.ok(allText(doc.getElementById("view")).includes("Triage mail"));

  const nonKnownBefore = callsOf(server, "view.query").filter((call) => !call.params.known_revision).length;
  const callsBeforeSearch = server.state.calls.length;
  await app.navigate("/search?q=solar");
  await flush();
  assert.equal(callsOf(server, "search.query").length, 0);
  assert.ok(allText(doc.getElementById("view")).includes("stale"));
  assert.equal(server.state.calls.length, callsBeforeSearch);
  await app.navigate("/tasks");
  await flush();
  assert.ok(allText(doc.getElementById("view")).includes("Triage mail"));
  assert.equal(callsOf(server, "view.query").filter((call) => !call.params.known_revision).length, nonKnownBefore);

  await click(doc.getElementById("reload"));
  await flush();
  assert.equal(app.state.stale, false);
  assert.equal(doc.getElementById("stale").hidden, true);
  assert.equal(doc.getElementById("status").textContent, "Connected");
  assert.equal(server.state.revision, "rev-2");

  server.state.revision = "rev-3";
  server.state.failures.push({ method: "view.query", transport: true, message: "offline" });
  await app.checkConnection();
  assert.equal(app.state.connected, false);
  assert.match(doc.getElementById("status").textContent, /^Disconnected:/);
  assert.equal(doc.getElementById("stale").hidden, false);
  assert.ok(doc.getElementById("stale").textContent.includes("last loaded vault data"));
  assert.ok(allText(doc.getElementById("view")).includes("Triage mail"));
  assert.equal(doc.getElementById("reload").disabled, false);

  const callsBeforePing = server.state.calls.length;
  await app.checkConnection();
  const newCalls = server.state.calls.slice(callsBeforePing).map((call) => call.method);
  assert.deepEqual(newCalls, ["system.ping"]);
  assert.equal(app.state.connected, true);
  assert.equal(doc.getElementById("status").textContent, "Connected — reload required");
  assert.ok(allText(doc.getElementById("view")).includes("Triage mail"));

  server.state.failures.push({ method: "view.query", transport: true, message: "still offline" });
  await click(doc.getElementById("reload"));
  await flush();
  assert.equal(doc.getElementById("stale").hidden, false);
  assert.match(doc.getElementById("stale").textContent, /Reload failed/);
  assert.ok(allText(doc.getElementById("view")).includes("Triage mail"));
  assert.equal(doc.getElementById("reload").disabled, false);
  await click(doc.getElementById("reload"));
  await flush();
  assert.equal(doc.getElementById("stale").hidden, true);
  assert.equal(doc.getElementById("status").textContent, "Connected");
});

test("manual reload keeps paged data and handles initial capability absence with a named snapshot fallback", async () => {
  const fallback = await setup({
    path: "/tasks",
    server: { capabilitiesRejected: true, snapshot: makeSnapshot() },
  });
  assert.equal(fallback.app.state.mode, "fallback");
  assert.equal(callsOf(fallback.server, "vault.snapshot").length, 1);
  assert.equal(callsOf(fallback.server, "view.query").length, 0);
  assert.match(fallback.doc.getElementById("vault-label").textContent, /snapshot fallback/);
  assert.equal(fallback.doc.getElementById("status").textContent, "Connected");

  const fallback2 = await setup({
    path: "/tasks",
    server: {
      capabilities: {
        protocol_version: 1,
        vault_id: "v",
        vault: "TestVault",
        methods: ["system.ping", "system.commands", "view.query"],
        limits: {},
      },
      snapshot: makeSnapshot(),
    },
  });
  assert.equal(fallback2.app.state.mode, "fallback");
  assert.equal(callsOf(fallback2.server, "vault.snapshot").length, 1);
  assert.equal(callsOf(fallback2.server, "view.query").length, 0);

  const rejected = await setup({
    path: "/tasks",
    server: { viewRejected: true, snapshot: makeSnapshot() },
  });
  assert.equal(rejected.app.state.mode, "fallback");
  assert.equal(callsOf(rejected.server, "vault.snapshot").length, 1);
  assert.match(rejected.doc.getElementById("vault-label").textContent, /snapshot fallback/);
  assert.equal(rejected.server.state.mutations.length, 0);
});

test("empty views, placeholder routes, view not found and initial connection failure render honest states", async () => {
  const emptyServer = await setup({
    path: "/tasks",
    server: {
      viewOverride(params) {
        if (params.view === "list") {
          return response({
            view: "list",
            label: "List",
            layout: "list",
            query: "kind:task archived:false",
            today: "2026-12-23",
            known_revision: "rev-1",
            snapshot_revision: "rev-1",
            files: [],
            total: 0,
            offset: 0,
            limit: 50,
            returned: 0,
            has_more: false,
            next_cursor: null,
            grouped: false,
            nodes: [],
          });
        }
        return null;
      },
    },
  });
  await flush();
  assert.ok(allText(emptyServer.doc.getElementById("view")).includes("No tasks in List"));

  await emptyServer.app.navigate("/views/unknown");
  await flush();
  assert.ok(allText(emptyServer.doc.getElementById("view")).includes("View not found"));

  await emptyServer.app.navigate("/missing-page");
  await flush();
  assert.ok(allText(emptyServer.doc.getElementById("view")).includes("Page not found"));

  // Connection failure test with a failing ping during connect.
  const doc = createDocument("/tasks");
  const clock = createClock();
  const win = makeWindow(doc, {});
  const server = createPagedServer();
  server.state.failures.push({ method: "system.ping", transport: true, message: "service offline" });
  const client = createGatedClient(server, { failures: server.state.failures });
  const app = createApp({
    document: doc,
    window: win,
    fetch: client.fetch,
    schedule: () => ({ cancel() {} }),
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: () => new Date(2026, 11, 23, 12, 0, 0),
  });
  doc.getElementById("token").value = "secret-token";
  await click(doc.getElementById("connect"));
  await flush();
  assert.equal(app.state.connected, false);
  assert.match(doc.getElementById("status").textContent, /^Disconnected: service offline/);
  assert.equal(doc.getElementById("connect").disabled, false);
});

test("saved device views validate labels, persist device-locally, query view.query and never write the vault", async () => {
  const storage = memoryStorage();
  const { doc, server, app, win } = await setup({ path: "/tasks", storage });
  const filterInput = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  filterInput.value = "priority:B";
  fire(filterInput, "keydown", { key: "Enter" });
  await flush();
  doc.getElementById("view").focus();
  keydown(doc, doc.getElementById("view"), "KeyV", { altKey: true, key: "v" });
  await flush();
  const modal = doc.getElementById("modal-root");
  const input = modal.querySelector("#save-view-label");
  assert.ok(input);
  assert.ok(
    byTag(modal, "use").some((node) => node.getAttribute("href") === "#i-save-view"),
    "save view modal uses the bundled save-view icon"
  );
  input.value = "Triage";
  const save = byClass(modal, "exp-btn").find((button) => allText(button) === "Save device-local view");
  await click(save);
  await flush();
  assert.ok(allText(modal).includes("built-in view already uses"));
  input.value = "Plan review";
  await click(save);
  await flush();
  const stored = JSON.parse(win.localStorage.getItem("exponential.web.views.vault-test-1"));
  assert.equal(stored.length, 1);
  assert.equal(stored[0].label, "Plan review");
  assert.equal(stored[0].query, "kind:task archived:false priority:B");
  assert.equal(app.state.route.path.startsWith("/views/local-"), true);
  const savedCall = callsOf(server, "view.query").at(-1);
  assert.equal(savedCall.params.query, "kind:task archived:false priority:B");
  assert.ok(allText(doc.getElementById("view")).includes("Plan launch"));
  assert.match(doc.getElementById("view-query").textContent, /This device only/);

  await app.navigate("/views");
  await flush();
  const viewsText = allText(doc.getElementById("view"));
  assert.ok(viewsText.includes("Plan review"));
  assert.ok(viewsText.includes("This device only · Not synced"));
  const remove = byClass(doc.getElementById("view"), "exp-btn").find((button) => allText(button) === "Remove");
  await click(remove);
  await flush();
  assert.equal(byClass(doc.getElementById("view"), "exp-btn").some((button) => allText(button) === "Plan review"), false);
  assert.equal(server.state.mutations.length, 0);
  assert.equal(byTag(doc.getElementById("view"), "SCRIPT").length, 0);
});

test("save view modal dismiss returns focus to the invoking control", async () => {
  const { doc, app } = await setup({ path: "/tasks" });
  const rowOpen = doc.getElementById("view").querySelector(".exp-row-open");
  assert.ok(rowOpen);
  rowOpen.focus();
  assert.equal(doc.activeElement, rowOpen);
  await app.executeCommand("view.save", { kind: "view" }, { source: "key" });
  await flush();
  const modal = doc.getElementById("modal-root");
  assert.ok(modal.querySelector("#save-view-label"));
  assert.ok(byTag(modal, "use").some((node) => node.getAttribute("href") === "#i-save-view"));
  assert.equal(doc.activeElement, modal.querySelector("#save-view-label"));
  keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
  await flush();
  assert.equal(modal.children.length, 0);
  assert.equal(doc.activeElement, rowOpen);

  await app.executeCommand("view.save", { kind: "view" }, { source: "pointer" });
  await flush();
  assert.ok(modal.querySelector("#save-view-label"));
  const close = byClass(modal, "exp-modal-close")[0];
  assert.ok(close);
  await click(close);
  await flush();
  assert.equal(modal.children.length, 0);
  assert.equal(doc.activeElement, rowOpen);
});

test("keyboard selection, counts, palette and help operate on paged rows with read-only disabled reasons", async () => {
  const { doc, server, app } = await setup({ path: "/tasks" });
  await doc.getElementById("view").focus();
  const j = keydown(doc, doc.getElementById("view"), "KeyJ", { key: "j" });
  assert.equal(j.defaultPrevented, true);
  assert.equal(app.state.selectedKey.includes("work.org"), true);
  const first = doc.activeElement;
  assert.ok(first && first.classList.contains("node"));
  await flush();
  keydown(doc, doc.getElementById("view"), "KeyJ", { key: "j" });
  assert.notEqual(doc.activeElement, first);
  keydown(doc, doc.getElementById("view"), "Digit2", { key: "2" });
  assert.equal(doc.getElementById("mode-indicator").textContent, "NORMAL 2");
  keydown(doc, doc.getElementById("view"), "KeyJ", { key: "j" });
  assert.equal(doc.getElementById("mode-indicator").textContent, "NORMAL");
  assert.ok(allText(doc.getElementById("view")).includes("Triage mail"));

  keydown(doc, doc.getElementById("view"), "KeyK", { metaKey: true, key: "k" });
  await flush();
  assert.equal(doc.getElementById("palette-layer").hidden, false);
  const palette = doc.getElementById("palette-listbox");
  const options = byClass(palette, "palette-item");
  assert.ok(options.some((option) => allText(option).includes("Go to Triage")));
  const disabled = options.find((option) => allText(option).includes("New task"));
  assert.ok(disabled);
  assert.equal(disabled.getAttribute("aria-disabled"), "true");
  assert.match(allText(disabled), /read-only|not available/i);
  doc.getElementById("palette-input").focus();
  keydown(doc, doc.getElementById("palette-input"), "Escape", { key: "Escape" });
  await flush();
  assert.equal(doc.getElementById("palette-layer").hidden, true);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  await doc.getElementById("view").focus();
  keydown(doc, doc.getElementById("view"), "Slash", { shiftKey: true, key: "?" });
  await flush();
  assert.equal(doc.getElementById("help-layer").hidden, false);
  assert.ok(allText(doc.getElementById("help-content")).includes("Go to Triage"));
  doc.getElementById("help-close").focus();
  await click(doc.getElementById("help-close"));
  await flush();
  assert.equal(doc.getElementById("help-layer").hidden, true);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));

  const filterKey = keydown(doc, doc.getElementById("view"), "KeyF", { metaKey: true, key: "f" });
  assert.equal(filterKey.defaultPrevented, true);
  assert.equal(doc.activeElement.id, "view-filter-input");
  assert.equal(server.state.mutations.length, 0);
});

test("paged view load more fetches the next cursor and keeps rows bounded", async () => {
  const { doc, server, app } = await setup({
    path: "/tasks",
    server: {
      viewOverride(params) {
        if (params.query) return null;
        if (params.view !== "list") return null;
        const nodes = [
          { path: "work.org", line: 1, byte_start: 1, byte_end: 5, level: 1, id: "a", title: "Alpha", kind: "task", keyword: "TODO", is_terminal: false, priority: "A", exp_key: "A-1", rank: null, energy: null, scheduled: null, deadline: null, closed: null, tags: [], archived: false, epic: "Work" },
          { path: "work.org", line: 2, byte_start: 10, byte_end: 15, level: 1, id: "b", title: "Beta", kind: "task", keyword: "TODO", is_terminal: false, priority: "B", exp_key: "B-1", rank: null, energy: null, scheduled: null, deadline: null, closed: null, tags: [], archived: false, epic: "Work" },
          { path: "work.org", line: 3, byte_start: 20, byte_end: 25, level: 1, id: "c", title: "Gamma", kind: "task", keyword: "TODO", is_terminal: false, priority: "C", exp_key: "C-1", rank: null, energy: null, scheduled: null, deadline: null, closed: null, tags: [], archived: false, epic: "Work" },
        ];
        const offset = params.cursor === "cursor-2" ? 2 : 0;
        const page = nodes.slice(offset, offset + 2);
        return response({
          view: "list",
          label: "List",
          layout: "list",
          query: "kind:task archived:false",
          today: "2026-12-23",
          known_revision: "rev-1",
          snapshot_revision: "rev-1",
          files: [],
          total: 3,
          offset,
          limit: 2,
          returned: page.length,
          has_more: offset + page.length < 3,
          next_cursor: offset + page.length < 3 ? `cursor-${offset + page.length}` : null,
          grouped: false,
          nodes: page,
        });
      },
    },
  });
  assert.equal(byClass(doc.getElementById("view"), "exp-row").length, 2);
  assert.equal(doc.getElementById("view-count").textContent, "2 / 3");
  const more = byClass(doc.getElementById("view"), "exp-btn").find((button) => allText(button).startsWith("Load more"));
  assert.ok(more);
  await click(more);
  await flush();
  assert.equal(callsOf(server, "view.query").at(-1).params.cursor, "cursor-2");
  assert.equal(byClass(doc.getElementById("view"), "exp-row").length, 3);
  assert.ok(allText(doc.getElementById("view")).includes("Gamma"));
  assert.equal(doc.getElementById("view-count").textContent, "3");
});

test("paged failure mapping keeps invalid query and oversized search errors distinct without crashes", async () => {
  const { doc, server, app } = await setup({ path: "/search?q=big" });
  await flush();
  assert.equal(callsOf(server, "search.query").length, 1);
  assert.ok(allText(doc.getElementById("view")).includes("Search failed"));
  assert.ok(allText(doc.getElementById("view")).includes("bytes 1024"));

  const detail = await setup({ path: "/tasks/task-plan" });
  detail.server.state.detailError = { code: -32006, message: "vault unavailable" };
  await detail.app.navigate("/tasks/task-mail");
  await flush();
  assert.ok(allText(detail.doc.getElementById("view")).includes("Could not load task detail"));
  assert.ok(allText(detail.doc.getElementById("view")).includes("vault unavailable"));
  assert.equal(detail.server.state.mutations.length, 0);
});

test("stale poll blocks detail and peek reads without dropping retained data", async () => {
  const { doc, server, app } = await setup({ path: "/tasks" });
  server.state.revision = "rev-2";
  await app.checkConnection();
  assert.equal(app.state.stale, true);
  const detailCalls = callsOf(server, "node.detail").length;
  await app.navigate("/tasks/task-mail");
  await flush();
  assert.equal(callsOf(server, "node.detail").length, detailCalls);
  assert.equal(app.state.stale, true);
  assert.ok(allText(doc.getElementById("view")).includes("Stale snapshot"));
  assert.equal(doc.getElementById("stale").hidden, false);

  await app.navigate("/tasks");
  await flush();
  const rows = byClass(doc.getElementById("view"), "node");
  assert.ok(rows.length > 0);
  await click(rows[0]);
  await flush();
  await doc.getElementById("view").focus();
  keydown(doc, doc.getElementById("view"), "Space", { key: " " });
  await flush();
  assert.equal(callsOf(server, "node.detail").length, detailCalls);
  assert.equal(app.state.stale, true);
  assert.ok(allText(doc.getElementById("peek-region")).toLowerCase().includes("stale"));
});

test("failed reload on JSON-RPC errors retains data and stale until retry succeeds", async () => {
  const view = await setup({ path: "/tasks" });
  view.server.state.revision = "rev-2";
  await view.app.checkConnection();
  assert.equal(view.app.state.stale, true);
  view.server.state.failures.push({ method: "view.query", code: -32006, message: "vault unavailable" });
  await click(view.doc.getElementById("reload"));
  await flush();
  assert.equal(view.app.state.stale, true);
  assert.equal(view.doc.getElementById("stale").hidden, false);
  assert.match(view.doc.getElementById("stale").textContent, /Reload failed/);
  assert.ok(allText(view.doc.getElementById("view")).includes("Triage mail"));
  assert.ok(allText(view.doc.getElementById("view")).includes("Plan launch"));
  assert.equal(view.doc.getElementById("reload").disabled, false);
  await click(view.doc.getElementById("reload"));
  await flush();
  assert.equal(view.app.state.stale, false);
  assert.equal(view.doc.getElementById("stale").hidden, true);
  assert.equal(view.doc.getElementById("status").textContent, "Connected");

  const detail = await setup({ path: "/tasks/task-mail" });
  detail.server.state.revision = "rev-2";
  await detail.app.checkConnection();
  const detailCalls = callsOf(detail.server, "node.detail").length;
  detail.server.state.failures.push({ method: "node.detail", code: -32001, message: "server error" });
  await click(detail.doc.getElementById("reload"));
  await flush();
  assert.equal(detail.app.state.stale, true);
  assert.match(detail.doc.getElementById("stale").textContent, /Reload failed/);
  assert.ok(allText(detail.doc.getElementById("view")).includes("Triage mail"));
  assert.ok(allText(detail.doc.getElementById("view")).includes("IN-1"));
  assert.equal(detail.requests.filter((call) => call.method === "node.detail").length, detailCalls + 1);
  await click(detail.doc.getElementById("reload"));
  await flush();
  assert.equal(detail.app.state.stale, false);
  assert.equal(detail.doc.getElementById("status").textContent, "Connected");

  const search = await setup({ path: "/search?q=solar" });
  await flush();
  search.server.state.revision = "rev-2";
  await search.app.checkConnection();
  search.server.state.failures.push({ method: "search.query", code: -32006, message: "vault unavailable" });
  await click(search.doc.getElementById("reload"));
  await flush();
  assert.equal(search.app.state.stale, true);
  assert.match(search.doc.getElementById("stale").textContent, /Reload failed/);
  assert.ok(allText(search.doc.getElementById("view")).includes("Active solar guide"));
  await click(search.doc.getElementById("reload"));
  await flush();
  assert.equal(search.app.state.stale, false);
  assert.equal(search.doc.getElementById("status").textContent, "Connected");
  assert.ok(allText(search.doc.getElementById("view")).includes("Active solar guide"));
});

test("route query strings persist through back navigation, anchors and last-route storage", async () => {
  const storage = memoryStorage();
  const { doc, win, server, app } = await setup({ path: "/my-work?tab=due", storage });
  assert.equal(app.state.route.search, "?tab=due");
  assert.equal(app.state.route.tab, "due");
  const row = byClass(doc.getElementById("view"), "node")[0];
  assert.ok(row);
  await click(row);
  await flush();
  await doc.getElementById("view").focus();
  keydown(doc, doc.getElementById("view"), "Enter", { key: "Enter" });
  await flush();
  assert.equal(app.state.route.kind, "detail");
  assert.ok(app.state.route.path.startsWith("/tasks/"));
  const back = byClass(doc.getElementById("view"), "exp-btn").find((button) => allText(button) === "Back");
  assert.ok(back);
  await click(back);
  await flush();
  assert.equal(app.state.route.path, "/my-work");
  assert.equal(app.state.route.search, "?tab=due");
  assert.equal(app.state.route.tab, "due");
  assert.ok(allText(doc.getElementById("view")).includes("Plan launch"));
  assert.equal(
    JSON.parse(win.localStorage.getItem("exponential.web.last-route.vault-test-1")),
    "/my-work?tab=due"
  );

  const anchor = doc.createElement("a");
  anchor.setAttribute("href", "/search?q=solar");
  doc.body.append(anchor);
  fire(anchor, "click", { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false });
  await flush();
  assert.equal(app.state.route.path, "/search");
  assert.equal(app.state.route.search, "?q=solar");
  assert.equal(app.state.route.q, "solar");
  assert.equal(callsOf(server, "search.query").at(-1).params.query, "solar");
  assert.equal(
    JSON.parse(win.localStorage.getItem("exponential.web.last-route.vault-test-1")),
    "/search?q=solar"
  );

  win.history.replaceState(null, "", "/");
  fire(win, "popstate");
  await flush();
  assert.equal(app.state.route.path, "/search");
  assert.equal(app.state.route.search, "?q=solar");
  assert.equal(app.state.route.q, "solar");
  assert.ok(win.historyCalls.some((call) => call.type === "replaceState" && call.url === "/search?q=solar"));
});

test("in-view filter and display modal preserve focus and selection across updates", async () => {
  const { doc, app } = await setup({ path: "/tasks" });
  const input = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  input.focus();
  input.value = "Launch";
  input.setSelectionRange(2, 4);
  fire(input, "input");
  await flush();
  const nextInput = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  assert.equal(nextInput, input, "focused filter input stays mounted");
  assert.equal(doc.activeElement, nextInput);
  assert.equal(nextInput.value, "Launch");
  assert.equal(nextInput.selectionStart, 2);
  assert.equal(nextInput.selectionEnd, 4);
  fire(nextInput, "keydown", { key: "Enter" });
  await flush();
  const afterEnter = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  assert.equal(afterEnter, input);
  assert.equal(doc.activeElement, afterEnter);
  assert.equal(afterEnter.selectionStart, 2);
  assert.equal(afterEnter.selectionEnd, 4);

  await click(doc.getElementById("display-toggle"));
  await flush();
  const labelsButton = byClass(doc.getElementById("modal-root"), "exp-display-option").find(
    (button) => allText(button) === "Labels"
  );
  assert.ok(labelsButton);
  labelsButton.focus();
  assert.equal(doc.activeElement, labelsButton);
  await click(labelsButton);
  await flush();
  const labelsAfter = byClass(doc.getElementById("modal-root"), "exp-display-option").find(
    (button) => allText(button) === "Labels"
  );
  assert.equal(labelsAfter.getAttribute("aria-pressed"), "true");
  assert.equal(doc.activeElement, labelsAfter);
  assert.equal(doc.activeElement === doc.getElementById("display-toggle"), false);
  assert.equal(doc.getElementById("sidebar").hasAttribute("inert"), true);
  await flush();
  assert.equal(doc.activeElement, labelsAfter);
});

test("active row cursor is separate from checked selection state in paged rows", async () => {
  const { doc, app } = await setup({ path: "/tasks" });
  const row = byClass(doc.getElementById("view"), "node")[0];
  assert.ok(row);
  await click(row);
  await flush();
  const container = row.parentNode;
  const checkbox = () => container.querySelector(".exp-row-checkbox");
  assert.equal(container.getAttribute("data-state"), "peek-current");
  assert.equal(checkbox().getAttribute("aria-checked"), "false");
  assert.equal(row.getAttribute("aria-pressed"), "false");
  assert.deepEqual(app.state.selectedKeys, []);

  await app.executeCommand("selection.toggle", { kind: "view" }, { source: "key" });
  await flush();
  assert.deepEqual(app.state.selectedKeys, ["task-mail"]);
  assert.equal(checkbox().getAttribute("aria-checked"), "true");
  assert.equal(checkbox().getAttribute("aria-pressed"), "true");
  assert.equal(row.getAttribute("aria-pressed"), "true");
  assert.ok(checkbox().children.length > 0);

  await app.executeCommand("selection.toggle", { kind: "view" }, { source: "key" });
  await flush();
  assert.equal(checkbox().getAttribute("aria-checked"), "false");
  assert.equal(checkbox().getAttribute("aria-pressed"), "false");
  assert.equal(row.getAttribute("aria-pressed"), "false");
  assert.equal(checkbox().children.length, 0);

  await app.executeCommand("selection.toggle", { kind: "view" }, { source: "key" });
  await flush();
  await app.executeCommand("selection.clear", { kind: "view" }, { source: "key" });
  await flush();
  assert.equal(container.getAttribute("data-state"), "peek-current");
  assert.equal(checkbox().getAttribute("aria-checked"), "false");
  assert.equal(row.getAttribute("aria-pressed"), "false");
});

test("vault preferences migrate legacy storage and stay isolated per vault", async () => {
  const storage = memoryStorage();
  storage.setItem("exponential.web.preferences", JSON.stringify({ theme: "light", density: "dense" }));
  const first = await setup({ path: "/settings", storage });
  assert.equal(first.doc.documentElement.getAttribute("data-theme"), "light");
  assert.equal(first.doc.documentElement.getAttribute("data-density"), "dense");
  assert.equal(storage.getItem("exponential.web.preferences"), null);
  assert.deepEqual(JSON.parse(storage.getItem("exponential.web.preferences.vault-test-1")), {
    theme: "light",
    density: "dense",
  });
  assert.equal(storage.getItem("exponential.web.active-vault"), "vault-test-1");

  const otherCaps = {
    protocol_version: 1,
    vault_id: "vault-other",
    vault: "OtherVault",
    methods: [
      "diagnostics.list",
      "node.detail",
      "search.query",
      "system.capabilities",
      "system.commands",
      "system.ping",
      "view.query",
    ],
    limits: { view_page_default: 50, search_page_max: 50 },
  };
  const second = await setup({ path: "/settings", storage, server: { capabilities: otherCaps } });
  assert.equal(second.doc.documentElement.getAttribute("data-theme"), "dark");
  assert.equal(second.doc.documentElement.getAttribute("data-density"), "comfortable");
  assert.equal(storage.getItem("exponential.web.active-vault"), "vault-other");
  assert.equal(JSON.parse(storage.getItem("exponential.web.preferences.vault-test-1")).theme, "light");
  assert.equal(storage.getItem("exponential.web.preferences.vault-other"), null);
});

test("paged workspace exports displayed or selected rows locally without RPC writes", async () => {
  const downloads = [];
  const confirmations = [];
  const doc = createDocument("/tasks");
  const win = makeWindow(doc, {});
  const server = createPagedServer({});
  const app = createApp({
    document: doc,
    window: win,
    fetch: server.fetch,
    schedule: () => ({ cancel() {} }),
    now: () => new Date(2026, 11, 23, 12, 0, 0),
    confirm(message) {
      confirmations.push(message);
      return true;
    },
    download(payload) {
      downloads.push(payload);
      return true;
    },
  });
  doc.getElementById("token").value = "secret-token";
  await click(doc.getElementById("connect"));
  await flush();
  assert.equal(doc.getElementById("export-csv").disabled, false);
  assert.equal(doc.getElementById("export-markdown").disabled, false);
  const callsBefore = server.state.calls.length;
  await click(doc.getElementById("export-csv"));
  assert.equal(confirmations.length, 1);
  assert.match(confirmations[0], /Exports leave the protected vault/);
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].filename, "exponential-list-2026-12-23.csv");
  assert.ok(downloads[0].text.includes("Plan launch"));
  assert.ok(!downloads[0].text.includes("secret-token"));
  assert.equal(server.state.calls.length, callsBefore);
  await app.executeCommand("selection.toggle", { kind: "view" }, { source: "key" });
  assert.deepEqual(app.state.selectedKeys, ["task-mail"]);
  await click(doc.getElementById("export-markdown"));
  assert.equal(downloads.length, 2);
  assert.equal(downloads[1].filename, "exponential-list-2026-12-23-selected.md");
  assert.ok(downloads[1].text.includes("Triage mail"));
  assert.ok(!downloads[1].text.includes("Plan launch"));
  assert.equal(server.state.calls.length, callsBefore);
  assert.equal(server.state.mutations.length, 0);
});

test("view overflow menu is keyboard accessible, returns focus and keeps export parity", async () => {
  const downloads = [];
  const confirmations = [];
  const doc = createDocument("/tasks");
  const win = makeWindow(doc, {});
  const server = createPagedServer({});
  const app = createApp({
    document: doc,
    window: win,
    fetch: server.fetch,
    schedule: () => ({ cancel() {} }),
    now: () => new Date(2026, 11, 23, 12, 0, 0),
    confirm(message) {
      confirmations.push(message);
      return true;
    },
    download(payload) {
      downloads.push(payload);
      return true;
    },
  });
  doc.getElementById("token").value = "secret-token";
  await click(doc.getElementById("connect"));
  await flush();
  const overflow = doc.getElementById("view-overflow");
  const menu = doc.getElementById("view-menu");
  const exportItem = doc.getElementById("view-menu-export");
  const exportMenu = doc.getElementById("view-export-menu");
  const csv = doc.getElementById("export-csv");
  const markdown = doc.getElementById("export-markdown");
  assert.equal(overflow.disabled, false);
  assert.equal(menu.hidden, true);
  assert.equal(exportMenu.hidden, true);
  assert.equal(overflow.getAttribute("aria-expanded"), "false");

  await click(overflow);
  assert.equal(menu.hidden, false);
  assert.equal(overflow.getAttribute("aria-expanded"), "true");
  assert.equal(doc.activeElement, exportItem);
  assert.equal(exportMenu.hidden, true);

  keydown(doc, exportItem, "ArrowRight", { key: "ArrowRight" });
  assert.equal(exportMenu.hidden, false);
  assert.equal(exportItem.getAttribute("aria-expanded"), "true");
  assert.equal(doc.activeElement, csv);
  keydown(doc, csv, "ArrowDown", { key: "ArrowDown" });
  assert.equal(doc.activeElement, markdown);
  keydown(doc, markdown, "ArrowUp", { key: "ArrowUp" });
  assert.equal(doc.activeElement, csv);

  keydown(doc, csv, "Escape", { key: "Escape" });
  await flush();
  assert.equal(menu.hidden, false);
  assert.equal(exportMenu.hidden, true);
  assert.equal(exportItem.getAttribute("aria-expanded"), "false");
  assert.equal(doc.activeElement, exportItem);
  keydown(doc, exportItem, "Escape", { key: "Escape" });
  await flush();
  assert.equal(menu.hidden, true);
  assert.equal(overflow.getAttribute("aria-expanded"), "false");
  assert.equal(doc.activeElement, overflow);
  assert.equal(doc.getElementById("mode-indicator").textContent, "NORMAL");

  // Open from the keyboard, activate CSV from More -> Export, and compare with the named command.
  overflow.focus();
  keydown(doc, overflow, "ArrowDown", { key: "ArrowDown" });
  assert.equal(menu.hidden, false);
  assert.equal(doc.activeElement, exportItem);
  keydown(doc, exportItem, "ArrowRight", { key: "ArrowRight" });
  assert.equal(doc.activeElement, csv);
  const callsBefore = server.state.calls.length;
  await click(csv);
  await flush();
  assert.equal(menu.hidden, true);
  assert.equal(exportMenu.hidden, true);
  assert.equal(doc.activeElement, overflow);
  assert.equal(confirmations.length, 1);
  assert.match(confirmations[0], /Exports leave the protected vault/);
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].filename, "exponential-list-2026-12-23.csv");
  assert.equal(server.state.calls.length, callsBefore);
  await app.executeCommand("view.exportCsv", { kind: "view" }, { source: "key" });
  await flush();
  assert.equal(downloads.length, 2);
  assert.deepEqual(downloads[1], downloads[0]);

  await click(overflow);
  assert.equal(doc.activeElement, exportItem);
  keydown(doc, exportItem, "ArrowRight", { key: "ArrowRight" });
  await click(markdown);
  await flush();
  assert.equal(downloads.length, 3);
  assert.equal(downloads[2].filename, "exponential-list-2026-12-23.md");
  await app.executeCommand("view.exportMarkdown", { kind: "view" }, { source: "key" });
  await flush();
  assert.equal(downloads.length, 4);
  assert.deepEqual(downloads[3], downloads[2]);
  assert.equal(server.state.calls.length, callsBefore);
  assert.equal(server.state.mutations.length, 0);

  // Escape closes submenu focus cleanly, and outside clicks dismiss without stealing focus.
  await click(overflow);
  keydown(doc, exportItem, "ArrowRight", { key: "ArrowRight" });
  fire(doc.body, "click");
  assert.equal(menu.hidden, true);
  assert.equal(exportMenu.hidden, true);
  assert.equal(overflow.getAttribute("aria-expanded"), "false");

  // Tab dismisses the menu without suppressing default focus advancement.
  await click(overflow);
  assert.equal(doc.activeElement, exportItem);
  const tabEvent = keydown(doc, exportItem, "Tab", { key: "Tab" });
  assert.equal(tabEvent.defaultPrevented, false);
  assert.equal(menu.hidden, true);
  assert.equal(doc.activeElement, overflow);
  await click(overflow);
  const shiftTabEvent = keydown(doc, exportItem, "Tab", { key: "Tab", shiftKey: true });
  assert.equal(shiftTabEvent.defaultPrevented, false);
  assert.equal(menu.hidden, true);
  assert.equal(doc.activeElement, overflow);

  // Menu placement opens below/start and flips above/end at viewport edges.
  win.innerWidth = 1280;
  win.innerHeight = 800;
  overflow.getBoundingClientRect = () => ({ left: 1200, right: 1224, top: 760, bottom: 784, width: 24, height: 24 });
  menu.getBoundingClientRect = () => ({ width: 216, height: 180 });
  await click(overflow);
  assert.equal(menu.getAttribute("data-placement"), "above");
  assert.equal(menu.getAttribute("data-align"), "end");
  overflow.getBoundingClientRect = () => ({ left: 40, right: 64, top: 60, bottom: 84, width: 24, height: 24 });
  await click(overflow);
  assert.equal(menu.hidden, true);
  await click(overflow);
  assert.equal(menu.getAttribute("data-placement"), "below");
  assert.equal(menu.getAttribute("data-align"), "start");
  keydown(doc, exportItem, "Escape", { key: "Escape" });
  await flush();
  assert.equal(menu.hidden, true);
});

test("view menu keyboard covers Home/End, submenu back, and Enter/Space activation", async () => {
  const downloads = [];
  const confirmations = [];
  const { doc, server } = await setup({
    path: "/tasks",
    confirm(message) {
      confirmations.push(message);
      return true;
    },
    download(payload) {
      downloads.push(payload);
      return true;
    },
  });
  const overflow = doc.getElementById("view-overflow");
  const menu = doc.getElementById("view-menu");
  const exportItem = doc.getElementById("view-menu-export");
  const exportMenu = doc.getElementById("view-export-menu");
  const csv = doc.getElementById("export-csv");
  const markdown = doc.getElementById("export-markdown");

  await click(overflow);
  assert.equal(doc.activeElement, exportItem);
  keydown(doc, exportItem, "Enter", { key: "Enter" });
  assert.equal(exportMenu.hidden, false);
  assert.equal(doc.activeElement, csv);
  keydown(doc, csv, "End", { key: "End" });
  assert.equal(doc.activeElement, markdown);
  keydown(doc, markdown, "Home", { key: "Home" });
  assert.equal(doc.activeElement, csv);
  keydown(doc, csv, "ArrowLeft", { key: "ArrowLeft" });
  assert.equal(exportMenu.hidden, true);
  assert.equal(menu.hidden, false);
  assert.equal(doc.activeElement, exportItem);

  keydown(doc, exportItem, " ", { key: " " });
  assert.equal(exportMenu.hidden, false);
  assert.equal(doc.activeElement, csv);
  keydown(doc, doc.getElementById("view"), "Escape", { key: "Escape" });
  // The doc-level Escape closes the submenu back to Export, then the menu.
  assert.equal(exportItem.getAttribute("aria-expanded"), "false");
  keydown(doc, exportItem, "Escape", { key: "Escape" });
  await flush();
  assert.equal(menu.hidden, true);
  assert.equal(doc.activeElement, overflow);

  await click(overflow);
  keydown(doc, exportItem, "Enter", { key: "Enter" });
  keydown(doc, csv, "Enter", { key: "Enter" });
  await flush();
  assert.equal(confirmations.length, 1);
  assert.match(confirmations[0], /Exports leave the protected vault/);
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].filename, "exponential-list-2026-12-23.csv");
  assert.equal(menu.hidden, true);
  assert.equal(doc.activeElement, overflow);

  await click(overflow);
  keydown(doc, exportItem, " ", { key: " " });
  assert.equal(doc.activeElement, csv);
  keydown(doc, csv, "ArrowDown", { key: "ArrowDown" });
  assert.equal(doc.activeElement, markdown);
  keydown(doc, markdown, " ", { key: " " });
  await flush();
  assert.equal(confirmations.length, 2);
  assert.equal(downloads.length, 2);
  assert.equal(downloads[1].filename, "exponential-list-2026-12-23.md");
  assert.equal(menu.hidden, true);
  assert.equal(doc.activeElement, overflow);
  assert.equal(server.state.calls.filter((call) => call.method === "view.query").length > 0, true);
  assert.equal(server.state.mutations.length, 0);
});

test("save view opened from palette or command line restores a live opener after modal dismissal", async () => {
  const { doc, app } = await setup({ path: "/tasks" });
  const filterInput = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  filterInput.value = "priority:B";
  fire(filterInput, "keydown", { key: "Enter" });
  await flush();
  assert.equal(doc.getElementById("view").querySelector(".exp-row-open") !== null, true);

  // Palette accept opens the modal; modal focus must stay in the modal.
  const view = doc.getElementById("view");
  view.focus();
  keydown(doc, view, "KeyK", { metaKey: true, key: "k" });
  await flush();
  const paletteInput = doc.getElementById("palette-input");
  paletteInput.focus();
  paletteInput.value = "save current view";
  fire(paletteInput, "input");
  assert.equal(app.paletteModel.snapshot().activeItem.commandId, "view.save");
  keydown(doc, paletteInput, "Enter", { key: "Enter" });
  await flush();
  const modalInput = doc.getElementById("modal-root").querySelector("#save-view-label");
  assert.ok(modalInput);
  assert.equal(doc.activeElement, modalInput);
  keydown(doc, modalInput, "Escape", { key: "Escape" });
  await flush();
  assert.equal(doc.getElementById("modal-root").children.length, 0);
  assert.notEqual(doc.activeElement, paletteInput);
  assert.notEqual(doc.activeElement, doc.body);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("exp-row-open"));

  // Command line :save follows the same path and restores a live control.
  doc.getElementById("view").focus();
  const colon = keydown(doc, doc.getElementById("view"), "Semicolon", { shiftKey: true, key: ":" });
  assert.equal(colon.defaultPrevented, true);
  const lineInput = doc.getElementById("palette-input");
  lineInput.value = ":save";
  fire(lineInput, "input");
  keydown(doc, lineInput, "Enter", { key: "Enter" });
  await flush();
  const lineModalInput = doc.getElementById("modal-root").querySelector("#save-view-label");
  assert.ok(lineModalInput);
  assert.equal(doc.activeElement, lineModalInput);
  assert.equal(doc.getElementById("modal-root").children.length, 1);
  keydown(doc, lineModalInput, "Escape", { key: "Escape" });
  await flush();
  assert.equal(doc.getElementById("modal-root").children.length, 0);
  assert.notEqual(doc.activeElement, lineInput);
  assert.notEqual(doc.activeElement, doc.body);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("exp-row-open"));
});

test("paged /conflicts route preserves the read-only conflict centre, navigation and stale reload", async () => {
  const { doc, server, app } = await setup({ path: "/conflicts" });
  assert.equal(app.state.mode, "paged");
  assert.equal(app.state.route.kind, "conflicts");
  assert.equal(callsOf(server, "diagnostics.list").length, 1);
  const view = doc.getElementById("view");
  const root = byClass(view, "exp-conflicts")[0];
  assert.ok(root);
  assert.equal(root.getAttribute("data-state"), "ready");
  assert.ok(allText(view).includes("Conflicts & diagnostics"));
  assert.ok(allText(view).includes("duplicate key IN-1"));
  assert.equal(byClass(doc.getElementById("tabs"), "exp-tab").length, 0);
  assert.equal(doc.getElementById("filter-toggle").disabled, true);
  assert.equal(doc.getElementById("export-csv").disabled, true);
  assert.match(doc.getElementById("export-csv").getAttribute("title"), /read-only conflicts view/);
  assert.equal(doc.getElementById("conflicts-count").textContent, "1");
  assert.equal(doc.getElementById("conflicts-count").hidden, false);
  assert.equal(doc.getElementById("conflicts-nav").getAttribute("aria-current"), "page");

  const callsBefore = server.state.calls.length;
  await app.executeCommand("selection.toggle", { kind: "view" }, { source: "key" });
  await app.executeCommand("motion.next", { kind: "view", count: 1 }, { source: "key", args: { count: 1 } });
  assert.match(doc.getElementById("announcer").textContent, /Read-only conflicts view/);
  const rows = byClass(view, "exp-conflicts-row");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].getAttribute("aria-current"), "true");
  assert.equal(server.state.calls.length, callsBefore);

  await click(doc.getElementById("conflicts-nav"));
  await flush();
  server.state.revision = "rev-2";
  await app.checkConnection();
  assert.equal(app.state.stale, true);
  const staleRoot = byClass(doc.getElementById("view"), "exp-conflicts")[0];
  assert.equal(staleRoot.getAttribute("data-state"), "stale");
  await click(doc.getElementById("reload"));
  await flush();
  assert.equal(app.state.stale, false);
  assert.equal(doc.getElementById("status").textContent, "Connected");
  assert.equal(byClass(doc.getElementById("view"), "exp-conflicts")[0].getAttribute("data-state"), "ready");
  assert.equal(server.state.mutations.length, 0);
});


function makePeekFixture(options = {}) {
  const nodes = options.nodes || [
    peekTestNode({
      id: "task-a",
      exp_key: "A-1",
      title: "Pack spare batteries",
      byte_start: 100,
      byte_end: 120,
      line: 10,
    }),
    peekTestNode({
      id: "task-b",
      exp_key: "B-1",
      title: "Pack spare batteries",
      byte_start: 200,
      byte_end: 220,
      line: 20,
    }),
    peekTestNode({
      id: "task-c",
      exp_key: "C-1",
      title: "Call the plumber",
      keyword: "NEXT",
      priority: "A",
      byte_start: 300,
      byte_end: 320,
      line: 30,
    }),
  ];
  const details = {};
  for (const node of nodes) {
    if (!node.id) continue;
    details[node.id] = detailFor(node, {
      relations: { outgoing: [], incoming: [] },
      activity: [
        {
          kind: "state_log",
          timestamp: "2026-12-23 09:00",
          text: `State log for ${node.id}`,
          line: node.line,
          byte_start: 0,
          byte_end: 1,
        },
      ],
    });
  }
  const removed = new Set();
  const fixture = {
    nodes,
    removed,
    revision: "rev-1",
    fileRevision: "file-rev-1",
    details,
  };
  const paths = Array.from(new Set(nodes.map((node) => node.path)));
  const listGroupOf = (node) => node.peekGroup || "Field notes";
  const listGroups =
    options.listGroups || Array.from(new Set(nodes.map((node) => listGroupOf(node))));
  fixture.serverOptions = {
    details,
    viewOverride(params) {
      if (params.view !== "list" && params.view !== "board") return null;
      const visible = fixture.nodes.filter((node) => !removed.has(node.id));
      const isBoard = params.view === "board";
      const groups = isBoard
        ? [
            {
              label: "TO DO",
              total: visible.filter((node) => !node.is_terminal).length,
              nodes: visible.filter((node) => !node.is_terminal),
            },
            {
              label: "DONE",
              total: visible.filter((node) => node.is_terminal).length,
              nodes: visible.filter((node) => node.is_terminal),
            },
          ]
        : listGroups.map((label) => {
            const groupNodes = visible.filter((node) => listGroupOf(node) === label);
            return { label, total: groupNodes.length, nodes: groupNodes };
          });
      return response({
        view: params.view,
        label: isBoard ? "Board" : "List",
        layout: isBoard ? "board" : "list",
        query: "kind:task archived:false",
        today: "2026-12-23",
        known_revision: fixture.revision,
        snapshot_revision: fixture.revision,
        files: paths.map((path) => makeFileRecord(path, fixture.fileRevision)),
        total: visible.length,
        offset: 0,
        limit: 50,
        returned: visible.length,
        has_more: false,
        next_cursor: null,
        grouped: true,
        groups,
      });
    },
  };
  return fixture;
}

function rowFor(doc, id) {
  return (
    byClass(doc.getElementById("view"), "exp-row").find((row) => row.getAttribute("data-id") === id) ||
    null
  );
}

function cardFor(doc, id) {
  return (
    byClass(doc.getElementById("view"), "exp-card-wrap").find((row) => row.getAttribute("data-id") === id) ||
    null
  );
}

function rowPeekButton(doc, id) {
  const row = rowFor(doc, id);
  return row ? byClass(row, "exp-row-peek")[0] : null;
}

function cardPeekButton(doc, id) {
  const card = cardFor(doc, id);
  return card ? byClass(card, "exp-card-peek")[0] : null;
}

function peekPanel(doc) {
  return doc.getElementById("peek-region").querySelector(".exp-peek");
}

function peekBody(doc) {
  const panel = peekPanel(doc);
  return panel ? panel.querySelector(".exp-peek-body") : null;
}

function installViewGeometry(doc, rowHeight) {
  const main = doc.getElementById("main-content");
  main.getBoundingClientRect = () => ({
    top: 0,
    left: 0,
    width: 800,
    height: 600,
    bottom: 600,
    right: 800,
  });
  const rectFor = function () {
    const isRow = this.classList && this.classList.contains("exp-row-main");
    const isCard = this.classList && this.classList.contains("exp-board-card");
    if (!isRow && !isCard) {
      return { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 };
    }
    const container = this.parentNode;
    const peers = isRow
      ? byClass(doc.getElementById("view"), "exp-row")
      : byClass(doc.getElementById("view"), "exp-card-wrap");
    const index = Math.max(0, peers.indexOf(container));
    const height = rowHeight || 40;
    const base = 260 + index * height;
    const top = base - (Number(main.scrollTop) || 0);
    return {
      top,
      left: 40,
      width: 300,
      height,
      bottom: top + height,
      right: 340,
    };
  };
  for (const node of allElements(
    doc.getElementById("view"),
    (element) =>
      element.classList &&
      (element.classList.contains("exp-row-main") || element.classList.contains("exp-board-card"))
  )) {
    node.getBoundingClientRect = rectFor;
  }
  const originalCreate = doc.createElement.bind(doc);
  doc.createElement = function patchedCreate(tag) {
    const created = originalCreate(tag);
    created.getBoundingClientRect = rectFor;
    return created;
  };
  return { main, rectFor };
}

test("peek return captures context, restores focus/scroll/selection by ID with duplicate titles", async () => {
  const fixture = makePeekFixture();
  const { doc, app, server } = await setup({ path: "/tasks", server: fixture.serverOptions });
  const main = doc.getElementById("main-content");
  main.scrollTop = 120;
  const rowA = rowFor(doc, "task-a");
  await click(byClass(rowA, "node")[0]);
  await flush();
  await app.executeCommand("selection.toggle", { kind: "view" }, { source: "key" });
  assert.deepEqual(app.state.selectedKeys, ["task-a"]);
  main.scrollTop = 120;
  const rowB = rowFor(doc, "task-b");
  const rowBOpen = byClass(rowB, "node")[0];
  rowBOpen.focus();
  await click(rowPeekButton(doc, "task-b"));
  await flush();
  assert.equal(app.state.peekOpen, true);
  assert.equal(app.state.peekContext.itemId, "task-b");
  assert.equal(app.state.peekContext.group, "Field notes");
  assert.match(app.state.peekContext.route, /^\/tasks/);
  assert.match(app.state.peekContext.query, /kind:task/);
  assert.deepEqual(app.state.peekContext.checkedIds, ["task-a"]);
  assert.deepEqual(app.state.peekContext.orderedIds, ["task-a", "task-b", "task-c"]);
  assert.equal(app.state.peekCurrentId, "task-b");
  assert.ok(allText(peekPanel(doc)).includes("B-1"));
  assert.equal(app.engine.getContext().surface, "peek");
  assert.equal(peekPanel(doc).getAttribute("role"), "complementary");
  assert.equal(peekPanel(doc).getAttribute("aria-modal"), "false");
  assert.equal(byClass(doc.getElementById("peek-region"), "exp-scrim").length, 0);
  assert.equal(doc.getElementById("view").hasAttribute("inert"), false);
  assert.equal(doc.getElementById("app-shell").getAttribute("data-peek"), "open");
  assert.equal(doc.activeElement, peekPanel(doc));

  const escape = keydown(doc, doc.activeElement || peekPanel(doc), "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  await flush();
  assert.equal(app.state.peekOpen, false);
  assert.equal(doc.getElementById("peek-region").children.length, 0);
  assert.equal(app.state.selectedKey, "peek.org\u0000200");
  const focusedRow = doc.activeElement && doc.activeElement.parentNode;
  assert.equal(focusedRow.getAttribute("data-id"), "task-b");
  assert.equal(rowFor(doc, "task-b").getAttribute("data-state"), "peek-current");
  assert.deepEqual(app.state.selectedKeys, ["task-a"]);
  const checkedBox = byClass(rowFor(doc, "task-a"), "exp-row-checkbox")[0];
  assert.equal(checkedBox.getAttribute("aria-checked"), "true");
  assert.equal(main.scrollTop, 120);
  assert.equal(server.state.mutations.length, 0);
  assert.equal(doc.getElementById("app-shell").getAttribute("data-peek"), "closed");
});

test("peek stacks A to B to C with per-frame scroll, back command, and ignores late B replies", async () => {
  const fixture = makePeekFixture();
  const gates = new Map();
  const { doc, app } = await setup({
    path: "/tasks",
    server: fixture.serverOptions,
    wrapFetch: (baseFetch) => (url, init) => {
      const request = JSON.parse(init.body);
      if (request.method === "node.detail" && request.params && gates.has(request.params.id)) {
        const gate = gates.get(request.params.id);
        return gate.promise.then(() => baseFetch(url, init));
      }
      return baseFetch(url, init);
    },
  });
  await click(rowPeekButton(doc, "task-a"));
  await flush();
  assert.equal(app.state.peekCurrentId, "task-a");
  peekBody(doc).scrollTop = 140;
  await click(rowPeekButton(doc, "task-b"));
  await flush();
  assert.equal(app.state.peekCurrentId, "task-b");
  assert.equal(app.state.peekStack.length, 1);
  peekBody(doc).scrollTop = 60;
  await click(rowPeekButton(doc, "task-c"));
  await flush();
  assert.equal(app.state.peekCurrentId, "task-c");
  assert.equal(app.state.peekStack.length, 2);
  peekBody(doc).scrollTop = 25;

  const backKey = keydown(doc, doc.activeElement || peekPanel(doc), "BracketLeft", { key: "[" });
  assert.equal(backKey.defaultPrevented, true);
  assert.equal(app.state.commandLog[app.state.commandLog.length - 1].commandId, "peek.back");
  await flush();
  assert.equal(app.state.peekCurrentId, "task-b");
  assert.equal(app.state.peekStack.length, 1);
  assert.equal(peekBody(doc).scrollTop, 60);
  const back = byClass(peekPanel(doc), "exp-peek-back")[0];
  assert.ok(back);
  await click(back);
  await flush();
  assert.equal(app.state.peekCurrentId, "task-a");
  assert.equal(app.state.peekStack.length, 0);
  assert.equal(peekBody(doc).scrollTop, 140);
  assert.equal(byClass(peekPanel(doc), "exp-peek-back").length, 0);

  let releaseB;
  gates.set("task-b", {
    promise: new Promise((resolve) => {
      releaseB = resolve;
    }),
  });
  await click(rowPeekButton(doc, "task-b"));
  await flush();
  assert.equal(app.state.peekCurrentId, "task-b");
  await click(rowPeekButton(doc, "task-c"));
  await flush();
  assert.equal(app.state.peekCurrentId, "task-c");
  assert.ok(allText(peekPanel(doc)).includes("C-1"));
  releaseB();
  gates.delete("task-b");
  await flush();
  assert.equal(app.state.peekCurrentId, "task-c");
  assert.ok(allText(peekPanel(doc)).includes("C-1"));
  assert.equal(allText(peekPanel(doc)).includes("B-1"), false);

  const backAfterLate = byClass(peekPanel(doc), "exp-peek-back")[0];
  await click(backAfterLate);
  await flush();
  assert.equal(app.state.peekCurrentId, "task-b");
  assert.ok(allText(peekPanel(doc)).includes("B-1"));
  const escape = keydown(doc, peekPanel(doc), "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  await flush();
  assert.equal(app.state.peekOpen, false);
  assert.equal(app.state.peekCurrentId, null);
  assert.equal(rowFor(doc, "task-a").getAttribute("data-state"), "peek-current");
  assert.equal(doc.activeElement.parentNode.getAttribute("data-id"), "task-a");
});

test("desktop peek scrolls independently and restores board focus and both-axis scroll; narrow peek traps focus and inerts background", async () => {
  const fixture = makePeekFixture();
  const desktop = await setup({ path: "/board", server: fixture.serverOptions });
  const board = desktop.doc.getElementById("view").querySelector(".exp-board");
  assert.ok(board);
  board.scrollLeft = 90;
  board.scrollTop = 30;
  const cardB = cardFor(desktop.doc, "task-b");
  byClass(cardB, "exp-board-card")[0].focus();
  await click(cardPeekButton(desktop.doc, "task-b"));
  await flush();
  assert.equal(desktop.app.state.peekOpen, true);
  assert.equal(desktop.app.state.peekContext.layout, "board");
  assert.equal(desktop.app.state.peekContext.group, "TO DO");
  assert.equal(desktop.app.state.peekContext.boardScrollLeft, 90);
  assert.equal(desktop.app.state.peekContext.boardScrollTop, 30);
  assert.equal(desktop.doc.getElementById("view").hasAttribute("inert"), false);
  const body = peekBody(desktop.doc);
  body.scrollTop = 75;
  assert.equal(board.scrollLeft, 90);
  assert.equal(board.scrollTop, 30);
  board.scrollLeft = 140;
  assert.equal(body.scrollTop, 75);
  body.scrollTop = 80;
  assert.equal(board.scrollLeft, 140);
  board.scrollLeft = 90;
  await click(byClass(peekPanel(desktop.doc), "exp-peek-close")[0]);
  await flush();
  assert.equal(desktop.app.state.peekOpen, false);
  assert.equal(desktop.app.state.selectedKey, "peek.org\u0000200");
  assert.equal(desktop.doc.activeElement, byClass(cardFor(desktop.doc, "task-b"), "exp-board-card")[0]);
  assert.equal(board.scrollLeft, 90);
  assert.equal(board.scrollTop, 30);

  const css = fs.readFileSync(path.join(__dirname, "app.css"), "utf8");
  assert.match(css, /\.exp-main \{[^}]*overflow-y: auto;[^}]*overscroll-behavior: contain;/s);
  assert.match(css, /\.exp-peek-body \{[^}]*overflow-y: auto;[^}]*overscroll-behavior: contain;/s);
  assert.match(css, /\.exp-board \{[^}]*overflow-x: auto;[^}]*overscroll-behavior: contain;/s);
  assert.match(
    css,
    /@media \(min-width: 1024px\) \{\s*\.exp-shell\[data-peek="open"\] \.exp-view \{\s*clip-path: inset\(0 calc\(var\(--peek-w\) - var\(--view-pad-x\)\) 0 0\);/s
  );
  assert.match(css, /@media \(max-width: 1023px\)[\s\S]*?\.exp-peek-resize \{\s*display: none;/);
  assert.equal(
    allElements(desktop.doc.getElementById("view"), (element) => element === peekPanel(desktop.doc)).length,
    0
  );

  const compact = await setup({ path: "/tasks", server: fixture.serverOptions, compact: true });
  await click(rowPeekButton(compact.doc, "task-b"));
  await flush();
  const narrowPanel = peekPanel(compact.doc);
  assert.equal(narrowPanel.getAttribute("role"), "dialog");
  assert.equal(narrowPanel.getAttribute("aria-modal"), "true");
  assert.equal(compact.doc.getElementById("app-shell").getAttribute("data-peek-mode"), "narrow");
  assert.ok(byClass(compact.doc.getElementById("peek-region"), "exp-peek-layer")[0]);
  assert.equal(byClass(compact.doc.getElementById("peek-region"), "exp-scrim").length, 1);
  assert.equal(byClass(narrowPanel, "exp-peek-resize").length, 0, "narrow modal omits resize endpoint");
  assert.ok(narrowPanel.contains(compact.doc.activeElement), "initial focus is inside dialog");
  for (const id of ["view", "main-content", "sidebar", "tabs"]) {
    assert.equal(compact.doc.getElementById(id).hasAttribute("inert"), true, `${id} inert`);
    assert.equal(compact.doc.getElementById(id).inert, true, `${id}.inert`);
  }
  // Open a nested frame so the modal trap includes real header Back and Close controls.
  await click(rowPeekButton(compact.doc, "task-c"));
  await flush();
  const nestedPanel = peekPanel(compact.doc);
  assert.equal(compact.app.state.peekStack.length, 1);
  const backButton = byClass(nestedPanel, "exp-peek-back")[0];
  const closeButton = byClass(nestedPanel, "exp-peek-close")[0];
  assert.ok(backButton && closeButton);
  assert.equal(byClass(nestedPanel, "exp-peek-resize").length, 0);
  assert.ok(nestedPanel.contains(compact.doc.activeElement));
  closeButton.focus();
  const forward = keydown(compact.doc, closeButton, "Tab", { key: "Tab" });
  assert.equal(forward.defaultPrevented, true);
  assert.equal(compact.doc.activeElement, backButton);
  backButton.focus();
  const backward = keydown(compact.doc, backButton, "Tab", { key: "Tab", shiftKey: true });
  assert.equal(backward.defaultPrevented, true);
  assert.equal(compact.doc.activeElement, closeButton);

  const scrim = byClass(compact.doc.getElementById("peek-region"), "exp-scrim")[0];
  await click(scrim);
  await flush();
  assert.equal(compact.app.state.peekOpen, false);
  assert.equal(compact.doc.getElementById("peek-region").children.length, 0);
  assert.equal(compact.doc.activeElement.parentNode.getAttribute("data-id"), "task-b");
  for (const id of ["view", "main-content", "sidebar", "tabs"]) {
    assert.equal(compact.doc.getElementById(id).hasAttribute("inert"), false, `${id} inert cleared`);
    assert.equal(compact.doc.getElementById(id).inert, false, `${id}.inert cleared`);
  }
  assert.equal(compact.doc.getElementById("app-shell").getAttribute("data-peek-mode"), "closed");

  await click(rowPeekButton(compact.doc, "task-c"));
  await flush();
  const secondPanel = peekPanel(compact.doc);
  assert.ok(secondPanel.contains(compact.doc.activeElement));
  const escape = keydown(compact.doc, secondPanel, "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  await flush();
  assert.equal(compact.app.state.peekOpen, false);
  assert.equal(compact.doc.activeElement.parentNode.getAttribute("data-id"), "task-c");
  assert.equal(compact.doc.getElementById("view").hasAttribute("inert"), false);
  assert.equal(compact.doc.getElementById("app-shell").getAttribute("data-peek"), "closed");
});

test("explicit reload keeps peek, focus and pixel offset by ID, and deletion selects neighbors on list and board", async () => {
  const fixture = makePeekFixture();
  const list = await setup({ path: "/tasks", server: fixture.serverOptions });
  installViewGeometry(list.doc, 40);
  const main = list.doc.getElementById("main-content");
  main.scrollTop = 160;
  const mainRect = main.getBoundingClientRect();
  const rowC = rowFor(list.doc, "task-c");
  const rowCOpen = byClass(rowC, "node")[0];
  rowCOpen.focus();
  const beforeOffset = rowCOpen.getBoundingClientRect().top - mainRect.top;
  await click(rowPeekButton(list.doc, "task-c"));
  await flush();
  assert.equal(list.app.state.peekOpen, true);
  assert.equal(list.app.state.peekCurrentId, "task-c");
  peekBody(list.doc).scrollTop = 48;
  fixture.removed.add("task-a");
  fixture.revision = "rev-2";
  fixture.fileRevision = "file-rev-2";
  await list.app.reloadCurrentRoute();
  await flush();
  assert.equal(list.app.state.peekOpen, true, "peek stays open while its target survives reload");
  assert.equal(list.app.state.peekCurrentId, "task-c");
  assert.equal(peekBody(list.doc).scrollTop, 48);
  assert.equal(list.app.state.selectedKey, "peek.org\u0000300");
  assert.ok(peekPanel(list.doc).contains(list.doc.activeElement));
  await click(byClass(peekPanel(list.doc), "exp-peek-close")[0]);
  await flush();
  const afterRowC = byClass(rowFor(list.doc, "task-c"), "node")[0];
  const afterRect = afterRowC.getBoundingClientRect();
  const afterMainRect = main.getBoundingClientRect();
  const afterOffset = afterRect.top - afterMainRect.top;
  assert.ok(Math.abs(afterOffset - beforeOffset) <= 1, `same visible ID within 1px: ${beforeOffset} vs ${afterOffset}`);
  assert.equal(list.doc.activeElement, afterRowC);

  const second = makePeekFixture();
  const list2 = await setup({ path: "/tasks", server: second.serverOptions });
  await click(byClass(rowFor(list2.doc, "task-a"), "node")[0]);
  await flush();
  await list2.app.executeCommand("selection.toggle", { kind: "view" }, { source: "key" });
  await click(byClass(rowFor(list2.doc, "task-b"), "node")[0]);
  await flush();
  await list2.app.executeCommand("selection.toggle", { kind: "view" }, { source: "key" });
  await click(rowPeekButton(list2.doc, "task-b"));
  await flush();
  second.removed.add("task-b");
  second.revision = "rev-2";
  second.fileRevision = "file-rev-2";
  const focusBefore = byClass(rowFor(list2.doc, "task-b"), "node")[0];
  focusBefore.focus();
  await list2.app.reloadCurrentRoute();
  await flush();
  assert.equal(list2.app.state.peekOpen, false);
  assert.equal(list2.app.state.selectedKey, "peek.org\u0000300");
  assert.equal(list2.doc.getElementById("announcer").textContent, "Moved out of this view.");
  assert.deepEqual(list2.app.state.selectedKeys, ["task-a"]);
  assert.equal(byClass(rowFor(list2.doc, "task-a"), "exp-row-checkbox")[0].getAttribute("aria-checked"), "true");
  assert.equal(list2.doc.activeElement.parentNode.getAttribute("data-id"), "task-c");

  const third = makePeekFixture();
  const list3 = await setup({ path: "/tasks", server: third.serverOptions });
  await click(rowPeekButton(list3.doc, "task-c"));
  await flush();
  third.removed.add("task-c");
  third.revision = "rev-2";
  await list3.app.reloadCurrentRoute();
  await flush();
  assert.equal(list3.app.state.peekOpen, false);
  assert.equal(list3.app.state.selectedKey, "peek.org\u0000200");
  assert.equal(list3.doc.getElementById("announcer").textContent, "Moved out of this view.");
  assert.equal(list3.doc.activeElement.parentNode.getAttribute("data-id"), "task-b");

  const boardFixture = makePeekFixture();
  const boardRun = await setup({ path: "/board", server: boardFixture.serverOptions });
  let boardEl = boardRun.doc.getElementById("view").querySelector(".exp-board");
  boardEl.scrollLeft = 77;
  boardEl.scrollTop = 22;
  await click(cardPeekButton(boardRun.doc, "task-a"));
  await flush();
  boardFixture.removed.add("task-a");
  boardFixture.revision = "rev-2";
  boardRun.doc.activeElement.focus();
  await boardRun.app.reloadCurrentRoute();
  await flush();
  boardEl = boardRun.doc.getElementById("view").querySelector(".exp-board");
  assert.equal(boardRun.app.state.peekOpen, false);
  assert.equal(boardRun.app.state.selectedKey, "peek.org\u0000200");
  assert.equal(boardRun.doc.getElementById("announcer").textContent, "Moved out of this view.");
  assert.equal(boardRun.doc.activeElement, byClass(cardFor(boardRun.doc, "task-b"), "exp-board-card")[0]);
  assert.equal(boardEl.scrollLeft, 77);
  assert.equal(boardEl.scrollTop, 22);
});

test("peek ignores late replies on board and unmanaged return requires exact source revision and span", async () => {
  const fixture = makePeekFixture();
  const gates = new Map();
  const { doc, app } = await setup({
    path: "/board",
    server: fixture.serverOptions,
    wrapFetch: (baseFetch) => (url, init) => {
      const request = JSON.parse(init.body);
      if (request.method === "node.detail" && request.params && gates.has(request.params.id)) {
        const gate = gates.get(request.params.id);
        return gate.promise.then(() => baseFetch(url, init));
      }
      return baseFetch(url, init);
    },
  });
  let releaseB;
  gates.set("task-b", {
    promise: new Promise((resolve) => {
      releaseB = resolve;
    }),
  });
  await click(cardPeekButton(doc, "task-a"));
  await flush();
  assert.equal(app.state.peekCurrentId, "task-a");
  await click(cardPeekButton(doc, "task-b"));
  await flush();
  assert.equal(app.state.peekCurrentId, "task-b");
  await click(cardPeekButton(doc, "task-c"));
  await flush();
  assert.equal(app.state.peekCurrentId, "task-c");
  releaseB();
  gates.delete("task-b");
  await flush();
  assert.equal(app.state.peekCurrentId, "task-c");
  assert.ok(allText(peekPanel(doc)).includes("C-1"));
  assert.equal(allText(peekPanel(doc)).includes("B-1"), false);

  const unmanaged = peekTestNode({
    id: null,
    exp_key: null,
    title: "Loose captured line",
    path: "inbox.org",
    line: 4,
    byte_start: 40,
    byte_end: 65,
  });
  const managed = peekTestNode({
    id: "task-m",
    exp_key: "M-1",
    title: "Managed task",
    path: "inbox.org",
    line: 9,
    byte_start: 100,
    byte_end: 120,
  });
  const unmanagedFixture = makePeekFixture({ nodes: [unmanaged, managed] });
  const run = await setup({ path: "/tasks", server: unmanagedFixture.serverOptions });
  const looseRow = byClass(run.doc.getElementById("view"), "exp-row")[0];
  assert.ok(looseRow);
  await click(byClass(looseRow, "node")[0]);
  await flush();
  assert.equal(run.app.state.selectedKey, "inbox.org\u000040");
  unmanagedFixture.fileRevision = "file-rev-2";
  unmanagedFixture.revision = "rev-2";
  await run.app.reloadCurrentRoute();
  await flush();
  assert.match(run.doc.getElementById("announcer").textContent, /reselect/i);
  assert.equal(run.app.state.selectedKey, null);
  assert.equal(run.app.state.selectedKeys.length, 0);
});

test("reload keeps a manually scrolled-offscreen cursor from pulling the viewport back", async () => {
  const fixture = makePeekFixture();
  const { doc, app } = await setup({ path: "/tasks", server: fixture.serverOptions });
  installViewGeometry(doc, 40);
  const main = doc.getElementById("main-content");
  const rowA = rowFor(doc, "task-a");
  await click(byClass(rowA, "node")[0]);
  await flush();
  main.scrollTop = 1400;
  assert.equal(app.state.selectedKey, "peek.org\u0000100");
  await app.reloadCurrentRoute();
  await flush();
  assert.equal(main.scrollTop, 1400);
  assert.equal(app.state.selectedKey, "peek.org\u0000100");
  assert.equal(app.state.peekOpen, false);
  assert.equal(doc.getElementById("announcer").textContent.includes("Moved out"), false);
});


test("reload reconciles every nested peek frame and folds detail reload failures", async () => {
  const fixture = makePeekFixture();
  const { doc, app, server } = await setup({ path: "/tasks", server: fixture.serverOptions });
  await click(rowPeekButton(doc, "task-a"));
  await flush();
  await click(rowPeekButton(doc, "task-b"));
  await flush();
  assert.equal(app.state.peekCurrentId, "task-b");
  assert.equal(app.state.peekStack.length, 1);
  fixture.removed.add("task-b");
  fixture.revision = "rev-2";
  fixture.fileRevision = "file-rev-2";
  const detailCalls = callsOf(server, "node.detail").length;
  await app.reloadCurrentRoute();
  await flush();
  assert.equal(app.state.peekOpen, true);
  assert.equal(app.state.peekCurrentId, "task-a");
  assert.equal(app.state.peekStack.length, 0);
  assert.ok(allText(peekPanel(doc)).includes("A-1"));
  assert.equal(allText(peekPanel(doc)).includes("B-1"), false);
  assert.equal(app.state.selectedKey, "peek.org\u0000100");
  assert.equal(doc.getElementById("announcer").textContent.includes("Moved out"), false);
  assert.equal(callsOf(server, "node.detail").length, detailCalls + 1);
  assert.equal(callsOf(server, "node.detail").at(-1).params.id, "task-a");
  assert.equal(app.state.stale, false);

  const missing = makePeekFixture();
  const missingRun = await setup({ path: "/tasks", server: missing.serverOptions });
  await click(rowPeekButton(missingRun.doc, "task-a"));
  await flush();
  missingRun.server.state.detailError = { code: -32009, message: "node id not found: task-a" };
  await missingRun.app.reloadCurrentRoute();
  await flush();
  assert.equal(missingRun.app.state.stale, true);
  assert.equal(missingRun.app.state.peekOpen, true);
  const missingText = allText(peekPanel(missingRun.doc));
  assert.ok(missingText.includes("no longer present"));
  assert.equal(missingText.includes("A-1"), false);
  assert.equal(missingRun.doc.getElementById("stale").hidden, false);

  const disconnected = makePeekFixture();
  const disconnectRun = await setup({ path: "/tasks", server: disconnected.serverOptions });
  await click(rowPeekButton(disconnectRun.doc, "task-a"));
  await flush();
  disconnectRun.server.state.failures.push({ method: "node.detail", transport: true, message: "network down" });
  await disconnectRun.app.reloadCurrentRoute();
  await flush();
  assert.equal(disconnectRun.app.state.connected, false);
  assert.equal(disconnectRun.app.state.stale, true);
  const disconnectText = allText(peekPanel(disconnectRun.doc));
  assert.ok(disconnectText.includes("Disconnected while reading peek detail."));
  assert.equal(disconnectText.includes("A-1"), false);
});

test("peek restores the exact invoking control before falling back to the row", async () => {
  const fixture = makePeekFixture();
  const { doc, app } = await setup({ path: "/tasks", server: fixture.serverOptions });
  await click(byClass(rowFor(doc, "task-a"), "node")[0]);
  await flush();
  const toggle = doc.getElementById("peek-toggle");
  toggle.focus();
  await click(toggle);
  await flush();
  assert.equal(app.state.peekOpen, true);
  assert.equal(app.state.peekContext.invokingControl.triggerId, "peek-toggle");
  assert.equal(app.state.peekContext.invokingControl.role, "peek-toggle");
  keydown(doc, peekPanel(doc), "Escape", { key: "Escape" });
  await flush();
  assert.equal(app.state.peekOpen, false);
  assert.ok(doc.activeElement === toggle);

  const checkbox = byClass(rowFor(doc, "task-b"), "exp-row-checkbox")[0];
  checkbox.focus();
  await click(rowPeekButton(doc, "task-b"));
  await flush();
  assert.equal(app.state.peekOpen, true);
  assert.equal(app.state.peekContext.invokingControl.role, "row-checkbox");
  keydown(doc, peekPanel(doc), "Escape", { key: "Escape" });
  await flush();
  assert.equal(app.state.peekOpen, false);
  assert.ok(doc.activeElement === checkbox);

  const peekButton = rowPeekButton(doc, "task-c");
  peekButton.focus();
  await click(peekButton);
  await flush();
  assert.equal(app.state.peekOpen, true);
  assert.equal(app.state.peekContext.invokingControl.role, "peek-button");
  keydown(doc, peekPanel(doc), "Escape", { key: "Escape" });
  await flush();
  assert.equal(app.state.peekOpen, false);
  assert.ok(doc.activeElement === peekButton);

  const genericTrigger = doc.getElementById("view-overflow");
  genericTrigger.focus();
  const nodeC = app.state.workspace.nodes.find((node) => node.id === "task-c");
  const nodeCKey = `${nodeC.path}\u0000${nodeC.byte_start}`;
  app.executeCommand(
    "peek.open",
    { kind: "nodes", ids: ["task-c"], activeId: "task-c", nodeKey: nodeCKey, count: 1 },
    { source: "key", args: { nodeKey: nodeCKey } }
  );
  await flush();
  assert.equal(app.state.peekOpen, true);
  assert.equal(app.state.peekContext.invokingControl.triggerId, "view-overflow");
  keydown(doc, peekPanel(doc), "Escape", { key: "Escape" });
  await flush();
  assert.equal(app.state.peekOpen, false);
  assert.ok(doc.activeElement === genericTrigger);
});

test("reload deletion falls back to the group header, board column title or empty-view heading", async () => {
  const listNodes = [
    peekTestNode({
      id: "task-a",
      exp_key: "A-1",
      title: "Alpha",
      byte_start: 100,
      byte_end: 120,
      line: 10,
      peekGroup: "Field notes",
    }),
    peekTestNode({
      id: "task-b",
      exp_key: "B-1",
      title: "Beta",
      byte_start: 200,
      byte_end: 220,
      line: 20,
      peekGroup: "Field notes",
    }),
    peekTestNode({
      id: "task-c",
      exp_key: "C-1",
      title: "Gamma",
      byte_start: 300,
      byte_end: 320,
      line: 30,
      peekGroup: "House repairs",
    }),
  ];
  const grouped = makePeekFixture({
    nodes: listNodes,
    listGroups: ["Field notes", "House repairs"],
  });
  const groupedRun = await setup({ path: "/tasks", server: grouped.serverOptions });
  await click(rowPeekButton(groupedRun.doc, "task-a"));
  await flush();
  grouped.removed.add("task-a");
  grouped.removed.add("task-b");
  grouped.revision = "rev-2";
  grouped.fileRevision = "file-rev-2";
  await groupedRun.app.reloadCurrentRoute();
  await flush();
  assert.equal(groupedRun.app.state.peekOpen, false);
  assert.equal(groupedRun.app.state.selectedKey, null);
  assert.equal(groupedRun.doc.getElementById("announcer").textContent, "Moved out of this view.");
  assert.ok(groupedRun.doc.activeElement.classList.contains("exp-group-header-title"));
  assert.ok(allText(groupedRun.doc.activeElement).includes("Field notes"));

  const emptyList = makePeekFixture({ nodes: listNodes.slice(0, 2) });
  const emptyListRun = await setup({ path: "/tasks", server: emptyList.serverOptions });
  await click(rowPeekButton(emptyListRun.doc, "task-a"));
  await flush();
  emptyList.removed.add("task-a");
  emptyList.removed.add("task-b");
  emptyList.revision = "rev-2";
  await emptyListRun.app.reloadCurrentRoute();
  await flush();
  assert.equal(emptyListRun.app.state.peekOpen, false);
  assert.equal(emptyListRun.app.state.selectedKey, null);
  assert.equal(emptyListRun.doc.getElementById("announcer").textContent, "Moved out of this view.");
  assert.ok(emptyListRun.doc.activeElement.classList.contains("exp-state-title"));
  assert.ok(allText(emptyListRun.doc.activeElement).includes("No tasks in List"));

  const boardNodes = [
    peekTestNode({
      id: "task-a",
      exp_key: "A-1",
      title: "Alpha",
      byte_start: 100,
      byte_end: 120,
      line: 10,
    }),
    peekTestNode({
      id: "task-b",
      exp_key: "B-1",
      title: "Beta",
      byte_start: 200,
      byte_end: 220,
      line: 20,
    }),
    peekTestNode({
      id: "task-d",
      exp_key: "D-1",
      title: "Done thing",
      keyword: "DONE",
      is_terminal: true,
      byte_start: 400,
      byte_end: 420,
      line: 40,
    }),
  ];
  const boardColumns = makePeekFixture({ nodes: boardNodes });
  const boardRun = await setup({ path: "/board", server: boardColumns.serverOptions });
  await click(cardPeekButton(boardRun.doc, "task-a"));
  await flush();
  boardColumns.removed.add("task-a");
  boardColumns.removed.add("task-b");
  boardColumns.revision = "rev-2";
  await boardRun.app.reloadCurrentRoute();
  await flush();
  assert.equal(boardRun.app.state.peekOpen, false);
  assert.equal(boardRun.app.state.selectedKey, null);
  assert.equal(boardRun.doc.getElementById("announcer").textContent, "Moved out of this view.");
  assert.ok(boardRun.doc.activeElement.classList.contains("exp-board-column-title"));
  assert.equal(allText(boardRun.doc.activeElement), "TO DO");

  const emptyBoard = makePeekFixture({ nodes: boardNodes.slice(0, 2) });
  const emptyBoardRun = await setup({ path: "/board", server: emptyBoard.serverOptions });
  await click(cardPeekButton(emptyBoardRun.doc, "task-a"));
  await flush();
  emptyBoard.removed.add("task-a");
  emptyBoard.removed.add("task-b");
  emptyBoard.revision = "rev-2";
  await emptyBoardRun.app.reloadCurrentRoute();
  await flush();
  assert.equal(emptyBoardRun.app.state.peekOpen, false);
  assert.equal(emptyBoardRun.app.state.selectedKey, null);
  assert.equal(emptyBoardRun.doc.getElementById("announcer").textContent, "Moved out of this view.");
  assert.ok(emptyBoardRun.doc.activeElement.classList.contains("exp-state-title"));
  assert.ok(allText(emptyBoardRun.doc.activeElement).includes("No tasks in Board"));
});

test("unmanaged peek return requires exact revision and span, never title matching", async () => {
  const makeUnmanaged = () =>
    peekTestNode({
      id: null,
      exp_key: null,
      title: "Loose captured line",
      path: "inbox.org",
      line: 4,
      byte_start: 40,
      byte_end: 65,
    });
  const managed = peekTestNode({
    id: "task-m",
    exp_key: "M-1",
    title: "Managed task",
    path: "inbox.org",
    line: 9,
    byte_start: 100,
    byte_end: 120,
  });
  const fixture = makePeekFixture({ nodes: [makeUnmanaged(), managed] });
  const run = await setup({ path: "/tasks", server: fixture.serverOptions });
  const looseRow = byClass(run.doc.getElementById("view"), "exp-row")[0];
  const looseOpen = byClass(looseRow, "node")[0];
  const peekButton = byClass(looseRow, "exp-row-peek")[0];
  looseOpen.focus();
  await click(peekButton);
  await flush();
  assert.equal(run.app.state.peekOpen, true);
  assert.equal(run.app.state.peekContext.selector.id, null);
  assert.equal(run.app.state.peekContext.selector.path, "inbox.org");
  assert.equal(run.app.state.peekContext.selector.byteStart, 40);
  assert.equal(run.app.state.peekContext.selector.byteEnd, 65);
  assert.equal(run.app.state.peekContext.selector.sourceRevision, "file-rev-1");
  keydown(run.doc, peekPanel(run.doc), "Escape", { key: "Escape" });
  await flush();
  assert.equal(run.app.state.peekOpen, false);
  assert.equal(run.app.state.selectedKey, "inbox.org\u000040");
  assert.ok(run.doc.activeElement === looseOpen);

  await click(peekButton);
  await flush();
  fixture.fileRevision = "file-rev-2";
  fixture.revision = "rev-2";
  await run.app.reloadCurrentRoute();
  await flush();
  assert.equal(run.app.state.peekOpen, false);
  assert.equal(run.app.state.selectedKey, null);
  assert.match(run.doc.getElementById("announcer").textContent, /reselect/i);
  assert.notEqual(run.app.state.selectedKey, "inbox.org\u000040");
  assert.equal(allText(run.doc.getElementById("view")).includes("Loose captured line"), true);

  const spanManaged = peekTestNode({
    id: "task-m",
    exp_key: "M-1",
    title: "Managed task",
    path: "inbox.org",
    line: 9,
    byte_start: 100,
    byte_end: 120,
  });
  const spanUnmanaged = makeUnmanaged();
  const spanFixture = makePeekFixture({ nodes: [spanUnmanaged, spanManaged] });
  const spanRun = await setup({ path: "/tasks", server: spanFixture.serverOptions });
  const spanRow = byClass(spanRun.doc.getElementById("view"), "exp-row")[0];
  const spanPeek = byClass(spanRow, "exp-row-peek")[0];
  await click(spanPeek);
  await flush();
  assert.equal(spanRun.app.state.peekOpen, true);
  spanUnmanaged.byte_start = 41;
  spanUnmanaged.byte_end = 66;
  spanFixture.revision = "rev-2";
  await spanRun.app.reloadCurrentRoute();
  await flush();
  assert.equal(spanRun.app.state.peekOpen, false);
  assert.equal(spanRun.app.state.selectedKey, null);
  assert.match(spanRun.doc.getElementById("announcer").textContent, /reselect/i);
  assert.notEqual(spanRun.app.state.selectedKey, "inbox.org\u000041");
});


test("reload pruning a non-current nested peek frame keeps the current frame scroll and refreshes detail", async () => {
  const fixture = makePeekFixture();
  const { doc, app, server } = await setup({ path: "/tasks", server: fixture.serverOptions });
  const main = doc.getElementById("main-content");
  main.getBoundingClientRect = () => ({
    top: 0,
    left: 0,
    width: 800,
    height: 600,
    bottom: 600,
    right: 800,
  });
  const rectFor = function () {
    if (
      !this.classList ||
      (!this.classList.contains("exp-row-main") && !this.classList.contains("exp-board-card"))
    ) {
      return { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 };
    }
    const titleNode =
      this.querySelector(".exp-row-title") || this.querySelector(".exp-card-title");
    const title = titleNode ? titleNode.textContent : "";
    const base = title === "Call the plumber" ? 300 : 260;
    const top = base - (Number(main.scrollTop) || 0);
    return { top, left: 40, width: 300, height: 40, bottom: top + 40, right: 340 };
  };
  for (const node of allElements(
    doc.getElementById("view"),
    (element) =>
      element.classList &&
      (element.classList.contains("exp-row-main") || element.classList.contains("exp-board-card"))
  )) {
    node.getBoundingClientRect = rectFor;
  }
  const originalCreate = doc.createElement.bind(doc);
  doc.createElement = function patchedCreate(tag) {
    const created = originalCreate(tag);
    created.getBoundingClientRect = rectFor;
    return created;
  };
  main.scrollTop = 30;
  await click(rowPeekButton(doc, "task-a"));
  await flush();
  await click(rowPeekButton(doc, "task-b"));
  await flush();
  await click(rowPeekButton(doc, "task-c"));
  await flush();
  assert.equal(app.state.peekCurrentId, "task-c");
  assert.equal(app.state.peekStack.length, 2);
  fixture.removed.add("task-b");
  fixture.revision = "rev-2";
  fixture.fileRevision = "file-rev-2";
  const detailCalls = callsOf(server, "node.detail").length;
  await app.reloadCurrentRoute();
  await flush();
  assert.equal(app.state.peekOpen, true);
  assert.equal(app.state.peekCurrentId, "task-c");
  assert.equal(app.state.peekStack.length, 1);
  assert.equal(app.state.peekStack[0].id, "task-a");
  assert.ok(allText(peekPanel(doc)).includes("C-1"));
  assert.equal(app.state.selectedKey, "peek.org\u0000300");
  assert.equal(main.scrollTop, 30, "middle-frame prune must not jump view scroll");
  assert.equal(doc.getElementById("announcer").textContent.includes("Moved out"), false);
  assert.equal(callsOf(server, "node.detail").length, detailCalls + 1);
  assert.equal(callsOf(server, "node.detail").at(-1).params.id, "task-c");
});

function pagedOverviewNode(id, title, byteStart) {
  return makeNode({
    path: "work.org",
    line: Math.max(1, byteStart / 10),
    byte_start: byteStart,
    byte_end: byteStart + 10,
    level: 1,
    id,
    parent_id: null,
    parent_is_external: false,
    title,
    kind: "task",
    keyword: "TODO",
    is_terminal: false,
    priority: null,
    exp_key: id.toUpperCase(),
    rank: null,
    energy: null,
    scheduled: null,
    deadline: null,
    closed: null,
    tags: [],
    archived: false,
    epic: "Work",
  });
}

test("in-view filter debounces input and preserves raw focused text while a reply is in flight", async () => {
  const timers = createClock();
  let release = null;
  let held = false;
  const { doc, server, app } = await setup({
    path: "/tasks",
    clock: timers,
    wrapFetch: (baseFetch) => (url, init) => {
      const request = JSON.parse(init.body);
      if (
        request.method === "view.query" &&
        request.params &&
        typeof request.params.query === "string" &&
        request.params.query.includes('"Launch"') &&
        !held
      ) {
        held = true;
        return new Promise((resolve) => {
          release = () => resolve(baseFetch(url, init));
        });
      }
      return baseFetch(url, init);
    },
  });
  const input = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  input.focus();
  const initialCalls = callsOf(server, "view.query").length;
  input.value = "Launch ";
  fire(input, "input");
  assert.equal(callsOf(server, "view.query").length, initialCalls);
  assert.equal(app.state.filterText, "Launch ");
  timers.advance(149);
  assert.equal(callsOf(server, "view.query").length, initialCalls);
  timers.advance(1);
  await flush();
  assert.equal(typeof release, "function", "debounced query is in flight");
  assert.equal(callsOf(server, "view.query").length, initialCalls);
  assert.equal(doc.activeElement, input);

  input.value = "Launch now";
  fire(input, "input");
  assert.equal(app.state.filterText, "Launch now");
  release();
  await flush();
  assert.equal(callsOf(server, "view.query").length, initialCalls + 1);
  assert.equal(callsOf(server, "view.query").at(-1).params.query, 'kind:task archived:false "Launch"');
  const sameInput = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  assert.equal(sameInput, input, "focused filter input is not rebuilt on reply");
  assert.equal(doc.activeElement, input);
  assert.equal(input.value, "Launch now");
  assert.equal(app.state.filterText, "Launch now");
  timers.advance(150);
  await flush();
  assert.equal(callsOf(server, "view.query").length, initialCalls + 2);
  assert.equal(callsOf(server, "view.query").at(-1).params.query, 'kind:task archived:false "Launch now"');
});

test("in-view filter keeps the workspace and shows an inline validation error for partial clauses", async () => {
  const { doc, server, app } = await setup({
    path: "/tasks",
    wrapFetch: (baseFetch) => (url, init) => {
      const request = JSON.parse(init.body);
      if (
        request.method === "view.query" &&
        request.params &&
        typeof request.params.query === "string" &&
        request.params.query.includes("tag:")
      ) {
        return Promise.resolve({
          ok: true,
          status: 200,
          async json() {
            return {
              jsonrpc: "2.0",
              id: 1,
              error: { code: -32602, message: "invalid query; incomplete clause", data: { start: 0, end: 4 } },
            };
          },
        });
      }
      return baseFetch(url, init);
    },
  });
  const rowsBefore = byClass(doc.getElementById("view"), "exp-row").length;
  assert.equal(rowsBefore, 3);
  const input = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  input.focus();
  input.value = "tag:";
  const enter = fire(input, "keydown", { key: "Enter" });
  assert.equal(enter.defaultPrevented, true);
  await flush();
  assert.ok(app.state.workspace, "partial clause must not clear the loaded workspace");
  assert.equal(app.state.viewError, null);
  assert.equal(doc.getElementById("filter-toggle").disabled, false);
  assert.equal(byClass(doc.getElementById("view"), "exp-row").length, rowsBefore);
  const error = allElements(
    doc.getElementById("filter-bar"),
    (node) => node.getAttribute && node.getAttribute("data-filter-error") === "true"
  )[0];
  assert.ok(error);
  assert.equal(error.hidden, false);
  assert.equal(error.getAttribute("role"), "alert");
  assert.match(allText(error), /incomplete clause/);
  assert.equal(input.getAttribute("aria-invalid"), "true");
  assert.equal(doc.getElementById("filter-bar").querySelector("#view-filter-input"), input);
  assert.equal(doc.activeElement, input);
  assert.equal(byClass(doc.getElementById("filter-bar"), "exp-filter-chip-invalid").length, 1);
});

test("filter IME compositionend triggers the debounced query and Enter is ignored while composing", async () => {
  const { doc, server, app, clock: timers } = await setup({ path: "/tasks" });
  const input = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  input.focus();
  const initial = callsOf(server, "view.query").length;
  const composingEnter = fire(input, "keydown", { key: "Enter", isComposing: true });
  assert.equal(composingEnter.defaultPrevented, false);
  const code229 = fire(input, "keydown", { key: "Enter", keyCode: 229 });
  assert.equal(code229.defaultPrevented, false);
  await flush();
  assert.equal(callsOf(server, "view.query").length, initial);

  fire(input, "compositionstart");
  input.value = "state:INBOX";
  fire(input, "input", { isComposing: true });
  assert.equal(callsOf(server, "view.query").length, initial);
  fire(input, "compositionend");
  timers.advance(150);
  await flush();
  assert.equal(callsOf(server, "view.query").length, initial + 1);
  assert.equal(callsOf(server, "view.query").at(-1).params.query, "kind:task archived:false state:INBOX");
  assert.ok(allText(doc.getElementById("view")).includes("Triage mail"));
});

test("search compositionend triggers a debounced search.query", async () => {
  const { doc, server, clock: timers } = await setup({ path: "/search" });
  const input = doc.getElementById("view").querySelector("#search-input");
  assert.ok(input);
  input.focus();
  fire(input, "compositionstart");
  input.value = "solar";
  fire(input, "input", { isComposing: true });
  assert.equal(callsOf(server, "search.query").length, 0);
  fire(input, "compositionend");
  timers.advance(150);
  await flush();
  assert.equal(callsOf(server, "search.query").length, 1);
  assert.equal(callsOf(server, "search.query")[0].params.query, "solar");
  assert.ok(allText(doc.getElementById("view")).includes("Active solar guide"));
});

test("load more guards duplicate clicks and seeds seen from existing workspace nodes", async () => {
  let release = null;
  let cursorAttempts = 0;
  const alpha = pagedOverviewNode("task-a", "Alpha", 10);
  const beta = pagedOverviewNode("task-b", "Beta", 20);
  const gamma = pagedOverviewNode("task-g", "Gamma", 30);
  const { doc, server, app } = await setup({
    path: "/tasks",
    server: {
      viewOverride(params) {
        if (params.view !== "list") return null;
        const second = params.cursor === "cursor-2";
        return response({
          view: "list",
          label: "List",
          layout: "list",
          query: "kind:task archived:false",
          today: "2026-12-23",
          known_revision: "rev-1",
          snapshot_revision: "rev-1",
          files: [makeFileRecord("work.org", "file-rev-1")],
          total: 3,
          offset: second ? 2 : 0,
          limit: 2,
          returned: 2,
          has_more: !second,
          next_cursor: second ? null : "cursor-2",
          grouped: false,
          nodes: second ? [alpha, gamma] : [alpha, beta],
        });
      },
    },
    wrapFetch: (baseFetch) => (url, init) => {
      const request = JSON.parse(init.body);
      if (request.method === "view.query" && request.params && request.params.cursor === "cursor-2") {
        cursorAttempts += 1;
        return new Promise((resolve) => {
          release = () => resolve(baseFetch(url, init));
        });
      }
      return baseFetch(url, init);
    },
  });
  const loadMoreButton = () => byClass(doc.getElementById("view"), "exp-btn").find((button) => allText(button).startsWith("Load more"));
  assert.equal(byClass(doc.getElementById("view"), "exp-row").length, 2);
  await click(loadMoreButton());
  await click(loadMoreButton());
  await flush();
  assert.equal(cursorAttempts, 1, "double click sends one paged request");
  assert.equal(app.state.loadingMore, true);
  release();
  await flush();
  assert.equal(callsOf(server, "view.query").filter((call) => call.params.cursor === "cursor-2").length, 1);
  assert.equal(app.state.loadingMore, false);
  assert.equal(app.state.workspace.nodes.length, 3);
  assert.deepEqual(app.state.workspace.nodes.map((node) => node.id), ["task-a", "task-b", "task-g"]);
  assert.equal(byClass(doc.getElementById("view"), "exp-row").length, 3);
});

test("load more ignores replies after navigating to another route", async () => {
  let release = null;
  const alpha = pagedOverviewNode("task-a", "Alpha", 10);
  const beta = pagedOverviewNode("task-b", "Beta", 20);
  const gamma = pagedOverviewNode("task-g", "Gamma", 30);
  const { doc, server, app } = await setup({
    path: "/tasks",
    server: {
      viewOverride(params) {
        if (params.view !== "list") return null;
        const second = params.cursor === "cursor-2";
        return response({
          view: "list",
          label: "List",
          layout: "list",
          query: "kind:task archived:false",
          today: "2026-12-23",
          known_revision: "rev-1",
          snapshot_revision: "rev-1",
          files: [makeFileRecord("work.org", "file-rev-1")],
          total: 3,
          offset: second ? 2 : 0,
          limit: 2,
          returned: 2,
          has_more: !second,
          next_cursor: second ? null : "cursor-2",
          grouped: false,
          nodes: second ? [alpha, gamma] : [alpha, beta],
        });
      },
    },
    wrapFetch: (baseFetch) => (url, init) => {
      const request = JSON.parse(init.body);
      if (request.method === "view.query" && request.params && request.params.cursor === "cursor-2") {
        return new Promise((resolve) => {
          release = () => resolve(baseFetch(url, init));
        });
      }
      return baseFetch(url, init);
    },
  });
  const more = byClass(doc.getElementById("view"), "exp-btn").find((button) => allText(button).startsWith("Load more"));
  await click(more);
  await flush();
  assert.equal(typeof release, "function");
  await app.navigate("/triage");
  await flush();
  assert.equal(app.state.route.viewId, "inbox");
  assert.equal(app.state.workspace.label, "Triage");
  assert.equal(app.state.workspace.nodes.length, 1);
  release();
  await flush();
  assert.equal(app.state.route.viewId, "inbox");
  assert.equal(app.state.workspace.label, "Triage");
  assert.deepEqual(app.state.workspace.nodes.map((node) => node.id), ["task-mail"]);
  assert.equal(allText(doc.getElementById("view")).includes("Gamma"), false);
  assert.equal(callsOf(server, "view.query").some((call) => call.params.cursor === "cursor-2"), true);
});

test("an older load-more page resolving after a new query cannot replace the new rows", async () => {
  const alpha = pagedOverviewNode("task-a", "Alpha", 10);
  const beta = pagedOverviewNode("task-b", "Beta", 20);
  const gamma = pagedOverviewNode("task-g", "Gamma", 30);
  let release = null;
  const { doc, server, app } = await setup({
    path: "/tasks",
    server: {
      viewOverride(params) {
        if (params.view !== "list" || params.query) return null;
        const second = params.cursor === "cursor-2";
        return response({
          view: "list",
          label: "List",
          layout: "list",
          query: "kind:task archived:false",
          today: "2026-12-23",
          known_revision: "rev-1",
          snapshot_revision: "rev-1",
          files: [makeFileRecord("work.org", "file-rev-1")],
          total: 3,
          offset: second ? 2 : 0,
          limit: 2,
          returned: 2,
          has_more: !second,
          next_cursor: second ? null : "cursor-2",
          grouped: false,
          nodes: second ? [alpha, gamma] : [alpha, beta],
        });
      },
    },
    wrapFetch: (baseFetch) => (url, init) => {
      const request = JSON.parse(init.body);
      if (request.method === "view.query" && request.params && request.params.cursor === "cursor-2") {
        return new Promise((resolve) => {
          release = () => resolve(baseFetch(url, init));
        });
      }
      return baseFetch(url, init);
    },
  });
  const more = byClass(doc.getElementById("view"), "exp-btn").find((button) => allText(button).startsWith("Load more"));
  assert.ok(more);
  await click(more);
  await flush();
  assert.equal(typeof release, "function", "next page request is in flight");
  const input = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  input.value = "priority:B";
  fire(input, "keydown", { key: "Enter" });
  await flush();
  assert.deepEqual(app.state.workspace.nodes.map((node) => node.id), ["task-plan"]);
  assert.ok(allText(doc.getElementById("view")).includes("Plan launch"));
  assert.equal(allText(doc.getElementById("view")).includes("Gamma"), false);
  release();
  await flush();
  assert.deepEqual(app.state.workspace.nodes.map((node) => node.id), ["task-plan"]);
  assert.equal(allText(doc.getElementById("view")).includes("Plan launch"), true);
  assert.equal(allText(doc.getElementById("view")).includes("Gamma"), false);
  assert.equal(
    callsOf(server, "view.query").some((call) => call.params.cursor === "cursor-2"),
    true
  );
});

test("detail navigation ignores out-of-order replies and never rewrites the route back", async () => {
  const gates = new Map();
  const { doc, server, app } = await setup({
    path: "/tasks",
    wrapFetch: (baseFetch) => (url, init) => {
      const request = JSON.parse(init.body);
      if (request.method === "node.detail" && request.params && gates.has(request.params.id)) {
        const gate = gates.get(request.params.id);
        return gate.promise.then(() => baseFetch(url, init));
      }
      return baseFetch(url, init);
    },
  });
  let releaseMail;
  gates.set("task-mail", {
    promise: new Promise((resolve) => {
      releaseMail = resolve;
    }),
  });
  const mailNavigation = app.navigate("/tasks/task-mail");
  await flush();
  await app.navigate("/tasks/task-plan");
  await flush();
  assert.equal(app.state.route.kind, "detail");
  assert.equal(app.state.route.orgId, "task-plan");
  assert.equal(app.state.detail.model.node.id, "task-plan");
  assert.ok(allText(doc.getElementById("view")).includes("Plan launch"));
  releaseMail();
  gates.delete("task-mail");
  await mailNavigation;
  await flush();
  assert.equal(app.state.route.kind, "detail");
  assert.equal(app.state.route.orgId, "task-plan");
  assert.equal(app.state.detail.model.node.id, "task-plan");
  assert.ok(allText(doc.getElementById("view")).includes("Plan launch"));
  assert.equal(allText(doc.getElementById("view")).includes("Triage mail"), false);

  let releaseActive;
  gates.set("task-active", {
    promise: new Promise((resolve) => {
      releaseActive = resolve;
    }),
  });
  const activeNavigation = app.navigate("/tasks/task-active");
  await flush();
  await app.navigate("/tasks");
  await flush();
  assert.equal(app.state.route.kind, "view");
  releaseActive();
  gates.delete("task-active");
  await activeNavigation;
  await flush();
  assert.equal(app.state.route.kind, "view");
  assert.equal(app.state.workspace.label, "List");
  assert.equal(allText(doc.getElementById("view")).includes("Plan launch"), true);
  assert.equal(callsOf(server, "node.detail").filter((call) => call.params.id === "task-active").length, 1);
});

test("paged row Enter opens detail once and ignores composing or modified activation", async () => {
  const { doc, win, server, app } = await setup({ path: "/tasks" });
  const row = byClass(doc.getElementById("view"), "exp-row")[0];
  const openButton = byClass(row, "node")[0];
  assert.ok(openButton);
  await click(openButton);
  await flush();
  openButton.focus();
  const event = press(openButton, "Enter", { key: "Enter", keyCode: 13 });
  assert.equal(event.defaultPrevented, true);
  await flush();
  assert.equal(
    win.historyCalls.filter((call) => call.type === "pushState" && call.url === "/tasks/task-mail").length,
    1
  );
  assert.equal(callsOf(server, "node.detail").length, 1);
  assert.equal(app.state.route.kind, "detail");

  await app.navigate("/tasks");
  await flush();
  const secondRow = byClass(doc.getElementById("view"), "exp-row")[0];
  const secondOpen = byClass(secondRow, "node")[0];
  const detailCalls = callsOf(server, "node.detail").length;
  const composing = press(secondOpen, "Enter", { key: "Enter", isComposing: true });
  await flush();
  assert.equal(composing.defaultPrevented, false);
  assert.equal(callsOf(server, "node.detail").length, detailCalls);
  const modified = { ...composing, isComposing: false, altKey: true };
  fire(doc, "keydown", modified);
  fire(secondOpen, "keydown", modified);
  await flush();
  assert.equal(callsOf(server, "node.detail").length, detailCalls);
});

test("layout segments are explicit and never toggle when clicking the active segment", async () => {
  const { doc, win, server, app } = await setup({ path: "/tasks" });
  const listButton = doc.getElementById("layout-list");
  const boardButton = doc.getElementById("layout-board");
  assert.equal(listButton.getAttribute("aria-pressed"), "true");
  assert.equal(boardButton.getAttribute("aria-pressed"), "false");
  const callsBefore = callsOf(server, "view.query").length;
  const historyBefore = win.historyCalls.length;
  await click(listButton);
  await flush();
  assert.equal(callsOf(server, "view.query").length, callsBefore);
  assert.equal(win.historyCalls.length, historyBefore);
  assert.equal(app.state.route.viewId, "list");

  await click(boardButton);
  await flush();
  assert.equal(app.state.route.path, "/board");
  assert.equal(app.state.route.viewId, "board");
  assert.equal(app.state.workspace.layout, "board");
  assert.equal(callsOf(server, "view.query").at(-1).params.view, "board");
  assert.equal(listButton.getAttribute("aria-pressed"), "false");
  assert.equal(boardButton.getAttribute("aria-pressed"), "true");

  const boardCalls = callsOf(server, "view.query").length;
  const boardHistory = win.historyCalls.length;
  await click(boardButton);
  await flush();
  assert.equal(callsOf(server, "view.query").length, boardCalls);
  assert.equal(win.historyCalls.length, boardHistory);
  assert.equal(app.state.route.viewId, "board");

  await click(listButton);
  await flush();
  assert.equal(app.state.route.path, "/tasks");
  assert.equal(app.state.route.viewId, "list");
  assert.equal(app.state.workspace.layout, "list");
  assert.equal(listButton.getAttribute("aria-pressed"), "true");
  assert.equal(boardButton.getAttribute("aria-pressed"), "false");
});

test("paged conflicts route polls diagnostics in the background when the revision is unchanged", async () => {
  const { doc, server, app } = await setup({ path: "/conflicts" });
  const before = callsOf(server, "diagnostics.list").length;
  await app.checkConnection();
  await flush();
  assert.equal(app.state.stale, false);
  assert.equal(callsOf(server, "diagnostics.list").length, before + 1);
  assert.equal(doc.getElementById("status").textContent, "Connected");
});

test("HTTP 401 reveals token re-authentication, pauses polling and trims the submitted token", async () => {
  let reject = false;
  const { doc, server, app, requests } = await setup({
    path: "/tasks",
    skipConnect: true,
    wrapFetch: (baseFetch) => (url, init) => {
      if (reject) {
        return Promise.resolve({
          ok: false,
          status: 401,
          async json() {
            return {};
          },
        });
      }
      return baseFetch(url, init);
    },
  });
  const token = doc.getElementById("token");
  token.value = "  spaced-token  ";
  await click(doc.getElementById("connect"));
  await flush();
  assert.equal(app.state.connected, true);
  const ping = requests.find((call) => call.method === "system.ping");
  assert.equal(ping.init.headers.Authorization, "Bearer spaced-token");

  reject = true;
  await app.checkConnection();
  await flush();
  assert.equal(app.state.authRequired, true);
  assert.equal(app.state.connected, false);
  assert.equal(doc.getElementById("connection-gate").hidden, false);
  const gateMessage = doc.getElementById("connection-gate-message");
  assert.equal(gateMessage.hidden, false);
  assert.match(gateMessage.textContent, /token changed/i);
  assert.match(doc.getElementById("status").textContent, /Disconnected: HTTP 401/);

  const callsWhilePaused = server.state.calls.length;
  await app.checkConnection();
  await flush();
  assert.equal(server.state.calls.length, callsWhilePaused, "polling is paused until re-authenticated");

  reject = false;
  token.value = " new-token ";
  await click(doc.getElementById("connect"));
  await flush();
  assert.equal(app.state.authRequired, false);
  assert.equal(app.state.connected, true);
  assert.equal(doc.getElementById("connection-gate").hidden, true);
  assert.equal(doc.getElementById("connection-gate-message").hidden, true);
  assert.equal(doc.getElementById("status").textContent, "Connected");
  const newPing = requests.filter((call) => call.method === "system.ping").at(-1);
  assert.equal(newPing.init.headers.Authorization, "Bearer new-token");

  const callsAfterReconnect = server.state.calls.length;
  await app.checkConnection();
  await flush();
  assert.ok(server.state.calls.length > callsAfterReconnect, "polling resumes after reconnect");
});

test("macOS Option letter glyphs reach workspace commands without breaking editable text", async () => {
  const storage = memoryStorage();
  const { doc, app } = await setup({ path: "/tasks", storage });
  const filterInput = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  filterInput.value = "priority:B";
  fire(filterInput, "keydown", { key: "Enter" });
  await flush();
  doc.getElementById("view").focus();
  const optionV = keydown(doc, doc.getElementById("view"), "KeyV", { altKey: true, key: "√" });
  assert.equal(optionV.defaultPrevented, true);
  await flush();
  const modal = doc.getElementById("modal-root");
  assert.ok(modal.querySelector("#save-view-label"), "Option+V opens Save view");
  keydown(doc, doc.getElementById("view"), "Escape", { key: "Escape" });
  await flush();

  await app.navigate("/inbox");
  await flush();
  doc.getElementById("view").focus();
  const optionU = keydown(doc, doc.getElementById("view"), "KeyU", { altKey: true, key: "Dead" });
  assert.equal(optionU.defaultPrevented, true);
  assert.equal(app.engine.getLastResult().commandId, "inbox.markAllRead");
  assert.equal(app.engine.getLastResult().dispatched, true);

  const logBefore = app.state.commandLog.length;
  const editableOption = keydown(doc, filterInput, "KeyV", { altKey: true, key: "√" });
  assert.equal(editableOption.defaultPrevented, false);
  assert.equal(app.state.commandLog.length, logBefore);
});

test("save view modal ignores composing Enter and saves on plain Enter", async () => {
  const storage = memoryStorage();
  const { doc, win, app } = await setup({ path: "/tasks", storage });
  const filterInput = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  filterInput.value = "priority:B";
  fire(filterInput, "keydown", { key: "Enter" });
  await flush();
  doc.getElementById("view").focus();
  await app.executeCommand("view.save", { kind: "view" }, { source: "key" });
  await flush();
  const modal = doc.getElementById("modal-root");
  const input = modal.querySelector("#save-view-label");
  assert.ok(input);
  input.focus();
  input.value = "IME review";
  const composing = fire(input, "keydown", { key: "Enter", isComposing: true });
  assert.equal(composing.defaultPrevented, false);
  await flush();
  assert.ok(modal.querySelector("#save-view-label"));
  assert.equal(win.localStorage.getItem("exponential.web.views.vault-test-1"), null);
  const code229 = fire(input, "keydown", { key: "Enter", keyCode: 229 });
  assert.equal(code229.defaultPrevented, false);
  await flush();
  assert.ok(modal.querySelector("#save-view-label"));
  assert.equal(win.localStorage.getItem("exponential.web.views.vault-test-1"), null);
  const plain = fire(input, "keydown", { key: "Enter" });
  assert.equal(plain.defaultPrevented, true);
  await flush();
  assert.equal(modal.children.length, 0);
  const stored = JSON.parse(win.localStorage.getItem("exponential.web.views.vault-test-1"));
  assert.equal(stored[0].label, "IME review");
});

test("compact drawer Escape ignores defaultPrevented events consumed by overlays", async () => {
  const { doc, app } = await setup({ path: "/tasks", compact: true });
  const toggle = doc.getElementById("sidebar-toggle");
  await click(toggle);
  await flush();
  assert.equal(app.state.drawerOpen, true);
  doc.getElementById("view").focus();
  keydown(doc, doc.getElementById("view"), "KeyK", { metaKey: true, key: "k" });
  await flush();
  assert.equal(app.state.paletteModel ? true : true, true);
  assert.equal(app.paletteModel.getState().open, true);
  const overlayEscape = keydown(doc, doc.getElementById("palette-input"), "Escape", { key: "Escape" });
  assert.equal(overlayEscape.defaultPrevented, true);
  await flush();
  assert.equal(app.paletteModel.getState().open, false);
  assert.equal(app.state.drawerOpen, true, "drawer stays open when an overlay consumes Escape");
  keydown(doc, doc.getElementById("view"), "Escape", { key: "Escape" });
  await flush();
  assert.equal(app.state.drawerOpen, false);
});

test("same-path filter route changes clear inline errors and cancel pending debounce on popstate", async () => {
  const timers = createClock();
  const { doc, server, win, app } = await setup({
    path: "/tasks?filter=priority:B",
    clock: timers,
    wrapFetch: (baseFetch) => (url, init) => {
      const request = JSON.parse(init.body);
      if (
        request.method === "view.query" &&
        request.params &&
        typeof request.params.query === "string" &&
        request.params.query.includes("tag:")
      ) {
        return Promise.resolve({
          ok: true,
          status: 200,
          async json() {
            return {
              jsonrpc: "2.0",
              id: 1,
              error: {
                code: -32602,
                message: "invalid query; incomplete clause",
                data: { start: 0, end: 4 },
              },
            };
          },
        });
      }
      return baseFetch(url, init);
    },
  });
  assert.equal(app.state.route.path, "/tasks");
  assert.equal(app.state.route.filter, "priority:B");
  assert.ok(allText(doc.getElementById("view")).includes("Plan launch"));
  const input = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  input.focus();
  input.value = "tag:";
  fire(input, "keydown", { key: "Enter" });
  await flush();
  assert.ok(app.state.filterError);
  assert.equal(input.getAttribute("aria-invalid"), "true");
  const error = allElements(
    doc.getElementById("filter-bar"),
    (node) => node.getAttribute && node.getAttribute("data-filter-error") === "true"
  )[0];
  assert.equal(error.hidden, false);

  win.history.replaceState(null, "", "/tasks?filter=priority:B");
  fire(win, "popstate");
  await flush();
  assert.equal(app.state.route.path, "/tasks");
  assert.equal(app.state.route.filter, "priority:B");
  assert.equal(app.state.filterError, null);
  assert.equal(input.getAttribute("aria-invalid"), null);
  assert.equal(error.hidden, true);
  assert.equal(input.value, "priority:B");
  assert.ok(allText(doc.getElementById("view")).includes("Plan launch"));
  assert.equal(doc.getElementById("filter-toggle").disabled, false);

  input.focus();
  input.value = "Launch";
  fire(input, "input");
  win.history.replaceState(null, "", "/tasks?filter=state%3AINBOX");
  fire(win, "popstate");
  await flush();
  const queriesBeforeAdvance = callsOf(server, "view.query").length;
  timers.advance(200);
  await flush();
  assert.equal(callsOf(server, "view.query").length, queriesBeforeAdvance);
  assert.equal(
    callsOf(server, "view.query").some(
      (call) => typeof call.params.query === "string" && call.params.query.includes("Launch")
    ),
    false
  );
  assert.equal(input.value, "state:INBOX");
  assert.equal(app.state.route.filter, "state:INBOX");
  assert.ok(allText(doc.getElementById("view")).includes("Triage mail"));
});

test("paged reads never downgrade to snapshot on malformed data, authentication or transport failures", async () => {
  const malformedView = await setup({
    path: "/tasks",
    server: {
      viewOverride() {
        return response({ unexpected: true });
      },
    },
  });
  assert.equal(malformedView.app.state.mode, "paged");
  assert.equal(malformedView.app.state.source.mode, "paged");
  assert.equal(callsOf(malformedView.server, "vault.snapshot").length, 0);
  assert.equal(malformedView.doc.getElementById("vault-label").textContent.includes("snapshot fallback"), false);

  const malformedDetail = await setup({
    path: "/tasks/task-mail",
    server: { details: { "task-mail": { unexpected: true } } },
  });
  assert.equal(malformedDetail.app.state.mode, "paged");
  assert.equal(malformedDetail.app.state.source.mode, "paged");
  assert.equal(callsOf(malformedDetail.server, "vault.snapshot").length, 0);
  assert.equal(malformedDetail.doc.getElementById("vault-label").textContent.includes("snapshot fallback"), false);

  let rejectView = false;
  const authenticated = await setup({
    path: "/tasks",
    wrapFetch: (baseFetch) => async (url, init) => {
      const request = JSON.parse(init.body);
      if (rejectView && request.method === "view.query") {
        return {
          ok: false,
          status: 401,
          async json() {
            return {};
          },
        };
      }
      return baseFetch(url, init);
    },
  });
  rejectView = true;
  await authenticated.app.reloadCurrentRoute();
  await flush();
  assert.equal(authenticated.app.state.mode, "paged");
  assert.equal(authenticated.app.state.source.mode, "paged");
  assert.equal(authenticated.app.state.authRequired, true);
  assert.equal(callsOf(authenticated.server, "vault.snapshot").length, 0);
  assert.equal(authenticated.doc.getElementById("vault-label").textContent.includes("snapshot fallback"), false);

  const transport = await setup({ path: "/tasks" });
  transport.server.state.failures.push({
    method: "view.query",
    transport: true,
    message: "connection reset",
  });
  await transport.app.reloadCurrentRoute();
  await flush();
  assert.equal(transport.app.state.mode, "paged");
  assert.equal(transport.app.state.source.mode, "paged");
  assert.equal(transport.app.state.connected, false);
  assert.equal(callsOf(transport.server, "vault.snapshot").length, 0);
  assert.equal(transport.doc.getElementById("vault-label").textContent.includes("snapshot fallback"), false);
});

test("reconnect renegotiates capabilities, disposes the old source and preserves fallback write restrictions", async () => {
  const capabilities = pagedCapabilities();
  const { doc, server, app } = await setup({
    path: "/tasks",
    server: { capabilities, snapshot: makeSnapshot() },
  });
  assert.equal(app.state.mode, "paged");
  const oldSource = app.state.source;
  assert.equal(oldSource.mode, "paged");
  assert.equal(oldSource.can("write"), false);
  const viewQueriesBefore = callsOf(server, "view.query").length;

  capabilities.methods = capabilities.methods.filter(
    (method) => !["view.query", "node.detail", "search.query"].includes(method)
  );
  await click(doc.getElementById("connect"));
  await flush();
  assert.equal(app.state.mode, "fallback");
  assert.notEqual(app.state.source, oldSource);
  assert.ok(oldSource.generation >= 1);
  assert.equal(oldSource.can("write"), false);
  assert.equal(app.state.source.mode, "snapshot");
  assert.equal(callsOf(server, "vault.snapshot").length, 1);
  assert.equal(callsOf(server, "view.query").length, viewQueriesBefore);
  assert.match(doc.getElementById("vault-label").textContent, /snapshot fallback/);
  assert.equal(app.state.source.can("pagedTitleEditing"), false);
  assert.equal(app.state.source.can("complete"), false);
  assert.equal(app.state.source.can("fields"), false);
  assert.equal(app.state.source.can("bulk"), false);
  assert.equal(app.state.source.can("treeMethod", "node.delete_subtree"), false);
  assert.equal(app.state.source.can("write"), false);
  assert.equal(doc.getElementById("new-task").disabled, true);

  capabilities.methods = pagedCapabilities().methods;
  await click(doc.getElementById("connect"));
  await flush();
  assert.equal(app.state.mode, "paged");
  assert.equal(app.state.source.mode, "paged");
  assert.equal(callsOf(server, "vault.snapshot").length, 1);
  assert.equal(doc.getElementById("vault-label").textContent.includes("snapshot fallback"), false);
});

test("stale responses from a disposed connection cannot populate the new workspace", async () => {
  const gate = createGate("view.query", "before");
  let viewCalls = 0;
  const run = await setup({
    path: "/tasks",
    skipConnect: true,
    gates: [gate],
    server: {
      viewOverride(params) {
        viewCalls += 1;
        const node = {
          ...fixtureNodes().plan,
          title: viewCalls === 1 ? "Fresh workspace" : "Stale old connection",
        };
        return response({
          view: params.view,
          label: "List",
          layout: "list",
          query: "kind:task archived:false",
          today: "2026-12-23",
          known_revision: "rev-1",
          snapshot_revision: "rev-1",
          files: [makeFileRecord("work.org", "file-rev-1")],
          total: 1,
          offset: 0,
          limit: 50,
          returned: 1,
          has_more: false,
          next_cursor: null,
          grouped: false,
          nodes: [node],
        });
      },
    },
  });
  const doc = run.doc;
  doc.getElementById("token").value = "secret-token";
  const firstConnect = click(doc.getElementById("connect"));
  await gate.entered;
  const oldSource = run.app.state.source;
  assert.equal(oldSource.mode, "paged");
  const reconnect = run.app.connectToVault();
  await reconnect;
  await flush();
  assert.equal(viewCalls, 1);
  assert.ok(allText(doc.getElementById("view")).includes("Fresh workspace"));
  gate.release();
  await firstConnect;
  await flush();
  assert.equal(viewCalls, 2);
  assert.notEqual(run.app.state.source, oldSource);
  assert.equal(run.app.state.source.mode, "paged");
  assert.ok(allText(doc.getElementById("view")).includes("Fresh workspace"));
  assert.equal(allText(doc.getElementById("view")).includes("Stale old connection"), false);
});

test("reconnect keeps the paged source when capability negotiation fails with authentication, malformed data or transport errors", async () => {
  for (const mode of ["transport", "auth", "malformed"]) {
    let failCapabilities = false;
    const run = await setup({
      path: "/tasks",
      wrapFetch: (baseFetch) => async (url, init) => {
        const request = JSON.parse(init.body);
        if (failCapabilities && request.method === "system.capabilities") {
          if (mode === "transport") throw new TypeError("capabilities offline");
          if (mode === "auth") {
            return {
              ok: false,
              status: 401,
              async json() {
                return {};
              },
            };
          }
          return {
            ok: true,
            status: 200,
            async json() {
              return { jsonrpc: "2.0", result: { methods: "view.query" }, id: request.id };
            },
          };
        }
        return baseFetch(url, init);
      },
    });
    const source = run.app.state.source;
    assert.equal(source.mode, "paged");
    failCapabilities = true;
    await click(run.doc.getElementById("connect"));
    await flush();
    assert.equal(run.app.state.mode, "paged", mode);
    assert.equal(run.app.state.source, source, mode);
    assert.equal(source.mode, "paged", mode);
    assert.equal(callsOf(run.server, "vault.snapshot").length, 0, mode);
    assert.equal(run.doc.getElementById("vault-label").textContent.includes("snapshot fallback"), false, mode);
    assert.ok(allText(run.doc.getElementById("view")).includes("Triage mail"), mode);
  }
});

test("paged structure, tree and board method capabilities require a working retry scope", async () => {
  const capabilities = pagedCapabilities();
  capabilities.editing = true;
  capabilities.methods = [
    ...capabilities.methods,
    "mutations.retry_scope",
    "node.edit_title",
    "node.promote_subtree",
    "node.delete_subtree",
    "node.set_rank",
    "node.set_workflow_state",
  ];
  const run = await setup({
    path: "/tasks",
    skipConnect: true,
    server: { capabilities },
  });
  run.server.state.failures.push({
    method: "mutations.retry_scope",
    code: -32006,
    message: "retry scope unavailable",
  });
  run.doc.getElementById("token").value = "secret-token";
  await click(run.doc.getElementById("connect"));
  await flush();
  assert.equal(run.app.state.retryScope, null);
  assert.equal(run.app.state.source.can("structureMethod", "node.promote_subtree"), false);
  assert.equal(run.app.state.source.can("treeMethod", "node.delete_subtree"), false);
  assert.equal(run.app.state.source.can("boardMethod", "node.set_rank"), false);
  const engineCaps = run.app.engine.getContext().capabilities;
  assert.equal(engineCaps.move, false);
  assert.equal(engineCaps.promote, false);
  assert.equal(engineCaps.delete, false);
  assert.equal(engineCaps.rank, false);

  run.app.state.retryScope = "scope-1";
  assert.equal(run.app.state.source.can("structureMethod", "node.promote_subtree"), true);
  assert.equal(run.app.state.source.can("treeMethod", "node.delete_subtree"), true);
  assert.equal(run.app.state.source.can("boardMethod", "node.set_rank"), true);
});

test("disposed connection page reads cannot merge old rows into selection resolution", async () => {
  let releaseOldPage;
  const oldPageReleased = new Promise((resolve) => {
    releaseOldPage = resolve;
  });
  let markPageEntered;
  const pageEntered = new Promise((resolve) => {
    markPageEntered = resolve;
  });
  const pageResponse = (nodes, hasMore, nextCursor, offset) =>
    response({
      view: "list",
      label: "List",
      layout: "list",
      query: "kind:task archived:false",
      today: "2026-12-23",
      known_revision: "rev-1",
      snapshot_revision: "rev-1",
      files: [makeFileRecord("work.org", "file-rev-1")],
      total: 2,
      offset,
      limit: 50,
      returned: nodes.length,
      has_more: hasMore,
      next_cursor: nextCursor,
      grouped: false,
      nodes,
    });
  const run = await setup({
    path: "/tasks",
    skipConnect: true,
    wrapFetch: (baseFetch) => async (url, init) => {
      const request = JSON.parse(init.body);
      if (request.method === "view.query" && request.params && request.params.cursor === "page-2") {
        markPageEntered();
        await oldPageReleased;
      }
      return baseFetch(url, init);
    },
    server: {
      viewOverride(params) {
        if (params.cursor === "page-2") {
          return pageResponse(
            [{ ...fixtureNodes().active, id: "task-old", title: "Old page task" }],
            false,
            null,
            1
          );
        }
        return pageResponse([fixtureNodes().plan], true, "page-2", 0);
      },
    },
  });
  const doc = run.doc;
  doc.getElementById("token").value = "secret-token";
  await click(doc.getElementById("connect"));
  await flush();
  assert.ok(allText(doc.getElementById("view")).includes("Plan launch"));

  const selecting = run.app.executeCommand(
    "selection.selectAll",
    { kind: "view", ids: [], count: 1 },
    { source: "key" }
  );
  await pageEntered;
  await run.app.connectToVault();
  await flush();
  releaseOldPage();
  const outcome = await selecting;
  await flush();
  assert.equal(outcome.kind, "unavailable");
  assert.equal(run.app.state.selectedKeys.length, 0);
  assert.equal(run.app.state.selectedKeys.includes("task-old"), false);
  assert.equal(allText(doc.getElementById("view")).includes("Old page task"), false);
  assert.ok(allText(doc.getElementById("view")).includes("Plan launch"));
});

test("disposed connection revision probe cannot overwrite the new snapshot revision", async () => {
  let markOldEntered;
  const oldEntered = new Promise((resolve) => {
    markOldEntered = resolve;
  });
  let releaseOld;
  const oldReleased = new Promise((resolve) => {
    releaseOld = resolve;
  });
  let viewQueries = 0;
  const probeResponse = (revision, id) => ({
    ok: true,
    status: 200,
    async json() {
      return {
        jsonrpc: "2.0",
        result: {
          view: null,
          label: "",
          layout: "list",
          query: "archived:false",
          today: "2026-12-23",
          known_revision: revision,
          snapshot_revision: revision,
          files: [],
          total: 0,
          offset: 0,
          limit: 1,
          returned: 0,
          has_more: false,
          next_cursor: null,
          grouped: false,
          nodes: [],
        },
        id,
      };
    },
  });
  const run = await setup({
    path: "/settings",
    skipConnect: true,
    wrapFetch: (baseFetch) => async (url, init) => {
      const request = JSON.parse(init.body);
      if (request.method === "view.query") {
        viewQueries += 1;
        if (viewQueries === 1) {
          markOldEntered();
          await oldReleased;
          return probeResponse("rev-old", request.id);
        }
        return probeResponse("rev-new", request.id);
      }
      return baseFetch(url, init);
    },
  });
  const doc = run.doc;
  doc.getElementById("token").value = "secret-token";
  const firstConnect = click(doc.getElementById("connect"));
  await oldEntered;
  const oldSource = run.app.state.source;
  await run.app.connectToVault();
  await flush();
  assert.equal(run.app.state.snapshotRevision, "rev-new");
  releaseOld();
  await firstConnect;
  await flush();
  assert.notEqual(run.app.state.source, oldSource);
  assert.equal(run.app.state.snapshotRevision, "rev-new");
});

test("snapshot fallback routes detail and search reads through the snapshot source", async () => {
  const run = await setup({
    path: "/tasks",
    server: { capabilitiesRejected: true, snapshot: makeSnapshot() },
  });
  assert.equal(run.app.state.mode, "fallback");
  await run.app.navigate("/search?q=Triage");
  await flush();
  assert.ok(allText(run.doc.getElementById("view")).includes("Triage mail"));
  assert.equal(callsOf(run.server, "search.query").length, 0);
  await run.app.navigate("/tasks/task-mail");
  await flush();
  assert.ok(allText(run.doc.getElementById("view")).includes("Triage mail"));
  assert.equal(callsOf(run.server, "node.detail").length, 0);
  assert.equal(callsOf(run.server, "view.query").length, 0);
});

test("snapshot fallback handles initial search and detail deep links through the source", async () => {
  const searchRun = await setup({
    path: "/search?q=Triage",
    server: { capabilitiesRejected: true, snapshot: makeSnapshot() },
  });
  assert.equal(searchRun.app.state.mode, "fallback");
  assert.equal(searchRun.app.state.route.kind, "search");
  assert.equal(searchRun.app.state.route.q, "Triage");
  assert.ok(searchRun.app.state.search.hits.length > 0);
  assert.ok(allText(searchRun.doc.getElementById("view")).includes("Triage mail"));
  assert.equal(callsOf(searchRun.server, "search.query").length, 0);
  assert.equal(searchRun.doc.getElementById("search-trigger").disabled, false);

  const detailRun = await setup({
    path: "/tasks/task-mail",
    server: { capabilitiesRejected: true, snapshot: makeSnapshot() },
  });
  assert.equal(detailRun.app.state.mode, "fallback");
  assert.equal(detailRun.app.state.route.kind, "detail");
  assert.equal(detailRun.app.state.route.orgId, "task-mail");
  assert.equal(detailRun.app.state.detail.model.node.id, "task-mail");
  assert.ok(allText(detailRun.doc.getElementById("view")).includes("Triage mail"));
  assert.ok(allText(detailRun.doc.getElementById("view")).includes("Field editing is available on paged task detail and Peek."));
  assert.equal(callsOf(detailRun.server, "node.detail").length, 0);
});

test("snapshot fallback view routes switch the active source view and reject query and tag routes", async () => {
  const run = await setup({
    path: "/",
    server: { capabilitiesRejected: true, snapshot: makeSnapshot() },
  });
  assert.equal(run.app.state.activeView, "inbox");
  await run.app.navigate("/outline");
  await flush();
  assert.equal(run.app.state.route.kind, "view");
  assert.equal(run.app.state.route.viewId, "outline");
  assert.equal(run.app.state.activeView, "outline");
  assert.equal(run.doc.getElementById("view-title").textContent, "Outline");
  assert.ok(allText(run.doc.getElementById("view")).includes("work.org"));

  await run.app.navigate("/triage");
  await flush();
  assert.equal(run.app.state.activeView, "inbox");
  assert.equal(run.doc.getElementById("view-title").textContent, "Inbox");
  assert.ok(allText(run.doc.getElementById("view")).includes("Triage mail"));

  await run.app.navigate("/active");
  await flush();
  assert.equal(run.app.state.route.kind, "query");
  assert.equal(run.app.state.viewError.kind, "snapshot_unsupported");
  assert.equal(run.app.state.viewError.code, -32602);
  assert.ok(allText(run.doc.getElementById("view")).includes("Snapshot fallback does not support"));
  assert.ok(allText(run.doc.getElementById("view")).includes("snapshot_unsupported"));

  await run.app.navigate("/tags/ops");
  await flush();
  assert.equal(run.app.state.route.kind, "tag");
  assert.equal(run.app.state.viewError.kind, "snapshot_unsupported");
  assert.ok(allText(run.doc.getElementById("view")).includes("Snapshot fallback does not support"));
  assert.ok(allText(run.doc.getElementById("view")).includes("snapshot_unsupported"));

  const rejected = await setup({
    path: "/active",
    server: { capabilitiesRejected: true, snapshot: makeSnapshot() },
  });
  assert.equal(rejected.app.state.mode, "fallback");
  assert.equal(rejected.app.state.viewError.kind, "snapshot_unsupported");
  assert.ok(allText(rejected.doc.getElementById("view")).includes("snapshot_unsupported"));
});

test("snapshot fallback search hits open detail and Back restores the search route", async () => {
  const run = await setup({
    path: "/search?q=Triage",
    server: { capabilitiesRejected: true, snapshot: makeSnapshot() },
  });
  const hit = byClass(run.doc.getElementById("view"), "exp-search-hit-open")[0];
  assert.ok(hit, "snapshot search hit button missing");
  await click(hit);
  await flush();
  assert.equal(run.app.state.route.kind, "detail");
  assert.equal(run.app.state.route.orgId, "task-mail");
  assert.ok(allText(run.doc.getElementById("view")).includes("Triage mail"));
  const back = byClass(run.doc.getElementById("view"), "exp-btn").find((button) => allText(button) === "Back");
  assert.ok(back, "snapshot detail Back button missing");
  await click(back);
  await flush();
  assert.equal(run.app.state.route.kind, "search");
  assert.equal(run.app.state.route.q, "Triage");
  assert.equal(run.win.location.pathname, "/search");
  assert.equal(run.win.location.search, "?q=Triage");
  assert.ok(run.app.state.search.hits.length > 0);
  assert.ok(allText(run.doc.getElementById("view")).includes("Triage mail"));

  await run.app.navigate("/outline");
  await flush();
  await click(byClass(run.doc.getElementById("view"), "node")[0]);
  await flush();
  await run.app.executeCommand(
    "detail.open",
    { kind: "view", ids: [], count: 1 },
    { source: "key" }
  );
  await flush();
  assert.equal(run.app.state.route.kind, "detail");

  const triggerRun = await setup({
    path: "/",
    server: { capabilitiesRejected: true, snapshot: makeSnapshot() },
  });
  assert.equal(triggerRun.doc.getElementById("search-trigger").disabled, false);
  await click(triggerRun.doc.getElementById("search-trigger"));
  await flush();
  assert.equal(triggerRun.app.state.route.kind, "search");
});

test("snapshot fallback rejects URL filters with a named unsupported error and clears stale filters on reconnect", async () => {
  for (const path of ["/outline?filter=priority:A", "/list?filter=priority:A"]) {
    const run = await setup({
      path,
      server: { capabilitiesRejected: true, snapshot: makeSnapshot() },
    });
    assert.equal(run.app.state.mode, "fallback");
    assert.notEqual(run.app.state.filterText, "");
    assert.equal(run.app.state.viewError.kind, "snapshot_unsupported");
    assert.equal(run.app.state.viewError.code, -32602);
    assert.ok(allText(run.doc.getElementById("view")).includes("Snapshot fallback does not support view filters"));
    assert.ok(allText(run.doc.getElementById("view")).includes("snapshot_unsupported"));
  }

  const navigated = await setup({
    path: "/",
    server: { capabilitiesRejected: true, snapshot: makeSnapshot() },
  });
  await navigated.app.navigate("/outline?filter=priority:A");
  await flush();
  assert.equal(navigated.app.state.route.kind, "view");
  assert.equal(navigated.app.state.filterText, "priority:A");
  assert.equal(navigated.app.state.viewError.kind, "snapshot_unsupported");
  assert.ok(allText(navigated.doc.getElementById("view")).includes("Snapshot fallback does not support view filters"));

  const capabilities = pagedCapabilities();
  const reconnected = await setup({
    path: "/tasks",
    server: {
      capabilities,
      snapshot: makeSnapshot({
        views: [
          {
            id: "list",
            label: "List",
            query: "kind:task archived:false",
            layout: "list",
            sections: [{ label: null, items: [0, 1, 2] }],
          },
        ],
      }),
    },
  });
  reconnected.app.state.filterText = "priority:B";
  capabilities.methods = capabilities.methods.filter(
    (method) => !["view.query", "node.detail", "search.query"].includes(method)
  );
  await click(reconnected.doc.getElementById("connect"));
  await flush();
  assert.equal(reconnected.app.state.mode, "fallback");
  assert.equal(reconnected.app.state.filterText, "");
  assert.equal(reconnected.app.state.viewError, null);
  assert.ok(allText(reconnected.doc.getElementById("view")).includes("Triage mail"));
});
