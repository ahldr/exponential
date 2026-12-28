"use strict";

const assert = require("node:assert/strict");
const { test } = require("./test-helpers/test.js");
const {
  configureWindow,
  createDocument,
} = require("./test-helpers/dom.js");
const { createApp } = require("./test-helpers/client.js");

const {
  DEFAULT_ACTOR,
  DEFAULT_LIMITS,
  DEFAULT_WORKFLOW_DECLARATION,
  createGatedClient,
  createMockServer,
  makeCapabilities,
  makeCommandPreview,
  makeEditTitleResult,
  makeNode,
  makeNodeDetail,
  makeSnapshot,
} = require("./test-helpers/rpc.js");

test("the document loads the real shell without running its scripts or fetching resources", () => {
  const doc = createDocument();
  configureWindow(doc, {});
  const rawHtml = doc.documentElement.outerHTML;
  assert.equal(doc.defaultView.Exponential, undefined);
  assert.equal(doc.getElementById("app-shell"), null);
  assert.ok(doc.getElementById("app-root"));
  createApp({
    document: doc,
    window: doc.defaultView,
    fetch: async () => {
      throw new Error("shell rendering must not fetch");
    },
    schedule: () => ({ callback() {} }),
    cancelSchedule: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  const rawIds = Array.from(doc.querySelectorAll("[id]"), (element) => element.id);
  const attrs = ["for", "aria-controls", "aria-labelledby", "aria-describedby"];
  const rawRefs = [...doc.querySelectorAll(attrs.map((name) => `[${name}]`).join(","))]
    .flatMap((element) => attrs.flatMap((attr) => (element.getAttribute(attr) || "")
      .split(/\s+/).filter(Boolean).map((target) => ({ attr, target, tag: element.tagName }))));
  assert.equal(doc.defaultView.Exponential, undefined);
  assert.ok(rawIds.length >= 60, `expected full rendered shell IDs, got ${rawIds.length}`);
  assert.equal(new Set(rawIds).size, rawIds.length, "rendered shell must have no duplicate IDs");

  assert.equal(doc.documentElement.getAttribute("lang"), "en");
  assert.equal(doc.documentElement.getAttribute("data-theme"), "dark");
  assert.equal(doc.getElementById("status").textContent, "Not connected");
  assert.equal(doc.getElementById("mode-indicator").textContent, "NORMAL");
  assert.equal(doc.getElementById("reload").disabled, true);
  assert.equal(doc.getElementById("save-title").disabled, true);
  assert.equal(doc.getElementById("edit-panel").hidden, true);
  assert.equal(doc.getElementById("connection-gate").hidden, false);
  assert.equal(doc.getElementById("token").type, "password");
  assert.ok(doc.body.contains(doc.getElementById("view")));
  assert.equal(doc.querySelector("#app-shell #view"), doc.getElementById("view"));
  assert.equal(doc.querySelector('a.exp-nav-item[href="/conflicts"]'), doc.getElementById("conflicts-nav"));

  for (const id of rawIds) {
    assert.ok(doc.getElementById(id), `missing rendered #${id}`);
  }
  for (const ref of rawRefs) {
    assert.ok(
      doc.getElementById(ref.target),
      `dangling ${ref.attr}="${ref.target}" on <${ref.tag}>`
    );
  }
  assert.ok(rawHtml.includes("app-root"));
});

test("test-helpers/rpc emits schema-accurate daemon capabilities, preview, detail, workflow, and edit_title payloads", async () => {
  const caps = makeCapabilities({
    methods: [
      "system.capabilities",
      "vault.snapshot",
      "mutations.retry_scope",
      "node.edit_title",
      "command.preview",
      "history.undo",
      "search.query",
      "changes.subscribe",
      "changes.poll",
    ],
  });
  assert.equal(caps.protocol_version, 1);
  assert.equal("protocol" in caps, false);
  assert.equal("flags" in caps, false);
  assert.equal(caps.editing, true);
  assert.equal(caps.previews, true);
  assert.equal(caps.undo, true);
  assert.equal(caps.search, true);
  assert.equal(caps.changeFeed, true);
  assert.deepEqual(caps.limits, DEFAULT_LIMITS);
  assert.equal(Object.keys(caps.limits).length, 18);

  const preview = makeCommandPreview("node.edit_title", [
    { path: "TODO.org", revision: "rev-1", after_revision: "rev-2", changed: true, hunks: [] },
  ]);
  assert.equal(preview.files[0].revision, "rev-1");
  assert.equal("current_revision" in preview.files[0], false);

  const detail = makeNodeDetail(makeNode(), { path: "TODO.org", revision: "rev-1" });
  assert.ok(Array.isArray(detail.planning));
  assert.deepEqual(detail.planning, []);
  assert.deepEqual(detail.workflow, {
    supported: true,
    declaration: DEFAULT_WORKFLOW_DECLARATION,
    active: ["TODO"],
    terminal: ["DONE"],
  });
  assert.equal("kind" in detail.workflow, false);

  const customDetail = makeNodeDetail(
    makeNode(),
    { path: "TODO.org", revision: "rev-1" },
    {
      workflow: {
        supported: true,
        declaration: "#+TODO: NEXT | DONE",
        active: ["NEXT"],
        terminal: ["DONE"],
      },
    }
  );
  assert.equal(customDetail.workflow.declaration, "#+TODO: NEXT | DONE");

  const edit = makeEditTitleResult({
    id: "task-1",
    path: "TODO.org",
    beforeRevision: "rev-1",
    afterRevision: "rev-2",
    changed: true,
    undoToken: "undo-1",
  });
  assert.equal(edit.actor, DEFAULT_ACTOR);
  assert.equal(edit.actor, "shared-rpc-credential");
  assert.equal(edit.path, "TODO.org");
  assert.equal(edit.revision, "rev-2");
  assert.equal(edit.undo_token, "undo-1");
  assert.equal(edit.files[0].before_revision, "rev-1");
  assert.equal(edit.files[0].after_revision, "rev-2");
});

test("test-helpers/rpc mock enforces capabilities, UTF-8 preview bytes, node.detail selectors, canonical retry idempotency, and client failures", async () => {
  const snap = makeSnapshot({
    nodes: [
      makeNode({ id: "task-1", exp_key: "T-1", title: "Alpha", byte_start: 10, byte_end: 15 }),
      makeNode({ id: "task-2", exp_key: "T-2", title: "Beta", byte_start: 40, byte_end: 44 }),
    ],
  });
  const server = createMockServer(snap, {
    capabilities: {
      methods: [
        "system.capabilities",
        "vault.snapshot",
        "node.detail",
        "mutations.retry_scope",
        "node.edit_title",
        "command.preview",
      ],
    },
  });

  // UTF-8 byte length in preview after_end (emoji is 4 UTF-8 bytes, 2 UTF-16 code units).
  const multibyteTitle = "🚀日本語";
  const previewRes = await (
    await server.handle({
      method: "command.preview",
      params: {
        command: "node.edit_title",
        params: { id: "task-1", title: multibyteTitle, expected_revision: "file-rev-1" },
      },
    })
  ).json();
  assert.equal(previewRes.result.files[0].revision, "file-rev-1");
  assert.equal(
    previewRes.result.files[0].hunks[0].after_end,
    10 + Buffer.byteLength(multibyteTitle, "utf8")
  );
  assert.notEqual(previewRes.result.files[0].hunks[0].after_end, 10 + multibyteTitle.length);

  // node.detail selector validation and lookup by id & key.
  const badDetail = await (await server.handle({ method: "node.detail", params: {} })).json();
  assert.equal(badDetail.error.code, -32602);
  const bothDetail = await (
    await server.handle({ method: "node.detail", params: { id: "task-1", key: "T-1" } })
  ).json();
  assert.equal(bothDetail.error.code, -32602);
  const missingDetail = await (
    await server.handle({ method: "node.detail", params: { id: "missing" } })
  ).json();
  assert.equal(missingDetail.error.code, -32009);
  const byKey = await (
    await server.handle({ method: "node.detail", params: { key: "T-2" } })
  ).json();
  assert.equal(byKey.result.node.id, "task-2");

  // Canonical retry fingerprint: reordered keys and omitted vs null actor_label replay idempotently.
  const firstEdit = await (
    await server.handle({
      method: "node.edit_title",
      params: {
        retry_scope: "scope-1",
        retry_key: "rk-1",
        id: "task-1",
        expected_revision: "file-rev-1",
        title: "Renamed",
      },
    })
  ).json();
  assert.equal(firstEdit.result.actor, "shared-rpc-credential");
  assert.equal(firstEdit.result.changed, true);

  const replayedEdit = await (
    await server.handle({
      method: "node.edit_title",
      params: {
        title: "Renamed",
        actor_label: null,
        expected_revision: "file-rev-1",
        id: "task-1",
        retry_key: "rk-1",
        retry_scope: "scope-1",
      },
    })
  ).json();
  assert.deepEqual(replayedEdit.result, firstEdit.result);

  const conflictingRetry = await (
    await server.handle({
      method: "node.edit_title",
      params: {
        retry_scope: "scope-1",
        retry_key: "rk-1",
        id: "task-1",
        expected_revision: "file-rev-1",
        title: "Different",
      },
    })
  ).json();
  assert.equal(conflictingRetry.error.code, -32004);

  const badScope = await (
    await server.handle({
      method: "node.edit_title",
      params: {
        retry_scope: "wrong-scope",
        retry_key: "rk-2",
        id: "task-1",
        expected_revision: "file-rev-2",
        title: "Other",
      },
    })
  ).json();
  assert.equal(badScope.error.code, -32004);

  // Advertised capabilities method-absent guards for command.preview and node.edit_title.
  const readOnlyServer = createMockServer(makeSnapshot(), {
    capabilities: { methods: ["system.capabilities", "vault.snapshot"], editing: false },
  });
  const noPreview = await (
    await readOnlyServer.handle({
      method: "command.preview",
      params: { command: "node.edit_title", params: { id: "task-1", title: "X", expected_revision: "file-rev-1" } },
    })
  ).json();
  assert.equal(noPreview.error.code, -32601);
  const noEdit = await (
    await readOnlyServer.handle({
      method: "node.edit_title",
      params: { retry_scope: "scope-1", retry_key: "rk-ro", id: "task-1", expected_revision: "file-rev-1", title: "X" },
    })
  ).json();
  assert.equal(noEdit.error.code, -32601);

  // createGatedClient failure injection (HTTP status, transport throw, RPC error).
  const client = createGatedClient(server, {
    failures: [
      { method: "system.ping", status: 503 },
      { method: "system.ping", transport: true, message: "reset" },
      { method: "system.ping", code: -32006, message: "busy" },
    ],
  });
  const req = { body: JSON.stringify({ method: "system.ping" }) };
  const httpFail = await client.fetch("/api", req);
  assert.equal(httpFail.ok, false);
  assert.equal(httpFail.status, 503);
  await assert.rejects(() => client.fetch("/api", req), /reset/);
  const rpcFail = await (await client.fetch("/api", req)).json();
  assert.equal(rpcFail.error.code, -32006);
});
