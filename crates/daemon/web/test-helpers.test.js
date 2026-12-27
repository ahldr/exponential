"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { createDocument, parseHtmlTree } = require("./test-helpers/dom.js");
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

const INDEX_HTML_PATH = path.join(__dirname, "index.html");

test("test-helpers/dom parses full index.html with unique IDs and no dangling for/aria references", () => {
  const html = fs.readFileSync(INDEX_HTML_PATH, "utf8");
  const ast = parseHtmlTree(html);
  const rawIds = [];
  const rawRefs = [];
  const visitAst = (node) => {
    if (!node || typeof node !== "object") return;
    const attrMap = new Map(node.attrs || []);
    if (attrMap.has("id")) rawIds.push(attrMap.get("id"));
    for (const refAttr of ["for", "aria-controls", "aria-labelledby", "aria-describedby"]) {
      const value = attrMap.get(refAttr);
      if (value && value.trim()) {
        for (const token of value.trim().split(/\s+/)) {
          rawRefs.push({ tag: node.tag, attr: refAttr, target: token });
        }
      }
    }
    for (const child of node.children || []) visitAst(child);
  };
  visitAst(ast);

  assert.ok(rawIds.length >= 60, `expected full index.html IDs, got ${rawIds.length}`);
  assert.equal(new Set(rawIds).size, rawIds.length, "index.html must have no duplicate IDs");

  const doc = createDocument();
  assert.equal(doc.documentElement.getAttribute("lang"), "en");
  assert.equal(doc.documentElement.getAttribute("data-theme"), "dark");
  assert.equal(doc.byId("status").textContent, "Not connected");
  assert.equal(doc.byId("mode-indicator").textContent, "NORMAL");
  assert.equal(doc.byId("reload").disabled, true);
  assert.equal(doc.byId("save-title").disabled, true);
  assert.equal(doc.byId("edit-panel").hidden, true);
  assert.equal(doc.byId("connection-gate").hidden, false);
  assert.equal(doc.byId("token").type, "password");
  assert.ok(doc.body.contains(doc.byId("view")));
  assert.equal(doc.querySelector("#app-shell #view"), doc.byId("view"));
  assert.equal(doc.querySelector('a.exp-nav-item[href="/conflicts"]'), doc.byId("conflicts-nav"));

  for (const id of rawIds) {
    assert.ok(doc.getElementById(id), `missing parsed #${id}`);
  }
  for (const ref of rawRefs) {
    assert.ok(
      doc.getElementById(ref.target),
      `dangling ${ref.attr}="${ref.target}" on <${ref.tag}>`
    );
  }
});

test("test-helpers/dom enforces connection-aware live ID indexing and removeChild", () => {
  const doc = createDocument();
  const host = doc.byId("view");

  const detached = doc.createElement("div");
  detached.setAttribute("id", "detached-only");
  assert.equal(detached.isConnected, false);
  assert.equal(doc.getElementById("detached-only"), null);
  assert.equal(doc.byId("detached-only"), null);

  host.append(detached);
  assert.equal(detached.isConnected, true);
  assert.equal(doc.getElementById("detached-only"), detached);

  const direct = doc.createElement("span");
  host.append(direct);
  direct.id = "direct-prop-id";
  assert.equal(doc.getElementById("direct-prop-id"), direct);
  direct.id = "renamed-id";
  assert.equal(doc.getElementById("direct-prop-id"), null);
  assert.equal(doc.getElementById("renamed-id"), direct);

  const removed = host.removeChild(direct);
  assert.equal(removed, direct);
  assert.equal(direct.parentNode, null);
  assert.equal(doc.getElementById("renamed-id"), null);
  assert.throws(() => host.removeChild(direct), /not a child/);

  const nested = doc.createElement("p");
  nested.id = "nested-id";
  detached.append(nested);
  assert.equal(doc.getElementById("nested-id"), nested);
  detached.remove();
  assert.equal(doc.getElementById("detached-only"), null);
  assert.equal(doc.getElementById("nested-id"), null);

  const replacement = doc.createElement("div");
  replacement.id = "replaced-id";
  host.append(replacement);
  assert.equal(doc.getElementById("replaced-id"), replacement);
  host.replaceChildren();
  assert.equal(doc.getElementById("replaced-id"), null);
});

test("test-helpers/dom enforces capture/bubble order, stopPropagation vs stopImmediatePropagation, defaultPrevented, and disabled ancestors", async () => {
  const doc = createDocument();
  const host = doc.byId("view");
  const outer = doc.createElement("div");
  const inner = doc.createElement("button");
  const childIcon = doc.createElement("span");
  inner.append(childIcon);
  outer.append(inner);
  host.append(outer);

  const order = [];
  doc.addEventListener("click", () => order.push("doc-capture"), true);
  outer.addEventListener("click", () => order.push("outer-capture"), true);
  inner.addEventListener("click", () => order.push("inner-1"));
  inner.addEventListener("click", () => order.push("inner-2"));
  outer.addEventListener("click", () => order.push("outer-bubble"));
  doc.addEventListener("click", () => order.push("doc-bubble"));

  const full = await childIcon.click();
  assert.equal(full.defaultPrevented, false);
  assert.deepEqual(order, [
    "doc-capture",
    "outer-capture",
    "inner-1",
    "inner-2",
    "outer-bubble",
    "doc-bubble",
  ]);

  // stopPropagation in capture must run remaining capture listeners on the same node, then stop deeper nodes.
  const captureDoc = createDocument();
  const cHost = captureDoc.byId("view");
  const cOuter = captureDoc.createElement("div");
  const cInner = captureDoc.createElement("button");
  cOuter.append(cInner);
  cHost.append(cOuter);
  const captureOrder = [];
  cOuter.addEventListener(
    "click",
    (event) => {
      captureOrder.push("outer-cap-1");
      event.stopPropagation();
    },
    true
  );
  cOuter.addEventListener(
    "click",
    () => {
      captureOrder.push("outer-cap-2");
    },
    true
  );
  cInner.addEventListener("click", () => captureOrder.push("inner-should-not-run"));
  await cInner.click();
  assert.deepEqual(captureOrder, ["outer-cap-1", "outer-cap-2"]);

  // stopImmediatePropagation stops remaining same-node listeners immediately.
  const immDoc = createDocument();
  const iHost = immDoc.byId("view");
  const iOuter = immDoc.createElement("div");
  const iInner = immDoc.createElement("button");
  iOuter.append(iInner);
  iHost.append(iOuter);
  const immOrder = [];
  iOuter.addEventListener(
    "click",
    (event) => {
      immOrder.push("outer-cap-1");
      event.stopImmediatePropagation();
      event.preventDefault();
    },
    true
  );
  iOuter.addEventListener("click", () => immOrder.push("outer-cap-2"), true);
  const immEvent = await iInner.click();
  assert.equal(immEvent.defaultPrevented, true);
  assert.deepEqual(immOrder, ["outer-cap-1"]);

  // Clicking or focusing a child inside a disabled button or fieldset must not fire.
  inner.focus();
  assert.equal(doc.activeElement, inner);
  inner.disabled = true;
  assert.equal(doc.activeElement, doc.body);
  order.length = 0;
  await childIcon.click();
  assert.deepEqual(order, []);
  childIcon.focus();
  assert.equal(doc.activeElement, doc.body);
});

test("test-helpers/dom forbids unsafe HTML and inline style sinks", () => {
  const doc = createDocument();
  const el = doc.createElement("div");
  assert.throws(() => {
    el.innerHTML = "<b>x</b>";
  }, /innerHTML is forbidden/);
  assert.throws(() => el.innerHTML, /innerHTML is forbidden/);
  assert.throws(() => {
    el.outerHTML = "<b>x</b>";
  }, /outerHTML is forbidden/);
  assert.throws(() => el.insertAdjacentHTML("beforeend", "<b>x</b>"), /insertAdjacentHTML is forbidden/);
  assert.throws(() => {
    el.style = "color: red";
  }, /inline style is forbidden/);
});

test("test-helpers/dom synchronizes select/option, toggles checkbox/radio, and activates label targets", async () => {
  const doc = createDocument();
  const host = doc.byId("view");

  const select = doc.createElement("select");
  const optA = doc.createElement("option");
  optA.value = "vault";
  optA.textContent = "All vault";
  const optB = doc.createElement("option");
  optB.value = "tasks";
  optB.textContent = "Tasks";
  optB.selected = true;
  select.append(optA, optB);
  host.append(select);
  assert.equal(select.options.length, 2);
  assert.equal(select.value, "tasks");
  select.value = "vault";
  assert.equal(optA.selected, true);
  assert.equal(optB.selected, false);
  optB.selected = true;
  assert.equal(select.value, "tasks");
  assert.equal(optA.selected, false);

  const checkLabel = doc.createElement("label");
  checkLabel.setAttribute("for", "opt-check");
  const checkbox = doc.createElement("input");
  checkbox.type = "checkbox";
  checkbox.id = "opt-check";
  let checkChanges = 0;
  checkbox.addEventListener("change", () => {
    checkChanges += 1;
  });
  const labelText = doc.createElement("span");
  labelText.textContent = "Enable";
  checkLabel.append(checkbox, labelText);
  host.append(checkLabel);

  assert.equal(checkbox.checked, false);
  await labelText.click();
  assert.equal(checkbox.checked, true);
  assert.equal(checkChanges, 1);
  assert.equal(doc.activeElement, checkbox);

  // preventDefault on checkbox click reverts checked and skips change.
  checkbox.addEventListener("click", (event) => event.preventDefault());
  await checkbox.click();
  assert.equal(checkbox.checked, true);
  assert.equal(checkChanges, 1);

  const radioA = doc.createElement("input");
  radioA.type = "radio";
  radioA.setAttribute("name", "grp");
  const radioB = doc.createElement("input");
  radioB.type = "radio";
  radioB.setAttribute("name", "grp");
  host.append(radioA, radioB);
  await radioA.click();
  assert.equal(radioA.checked, true);
  assert.equal(radioB.checked, false);
  await radioB.click();
  assert.equal(radioA.checked, false);
  assert.equal(radioB.checked, true);
});

test("test-helpers/dom evaluates :not([disabled]) and multi-ancestor selectors accurately", () => {
  const doc = createDocument();
  const root = doc.byId("view");
  const section = doc.createElement("section");
  section.className = "alpha";
  const group = doc.createElement("div");
  group.className = "beta";
  const enabled = doc.createElement("button");
  enabled.className = "item";
  const disabled = doc.createElement("button");
  disabled.className = "item";
  disabled.disabled = true;
  const focusable = doc.createElement("div");
  focusable.setAttribute("tabindex", "0");
  const nonFocusable = doc.createElement("div");
  nonFocusable.setAttribute("tabindex", "-1");
  group.append(enabled, disabled, focusable, nonFocusable);
  section.append(group);
  root.append(section);

  assert.deepEqual(root.querySelectorAll("button:not([disabled])"), [enabled]);
  assert.deepEqual(root.querySelectorAll('[tabindex]:not([tabindex="-1"])'), [focusable]);
  assert.deepEqual(root.querySelectorAll(".alpha .beta .item:not([disabled])"), [enabled]);
  assert.deepEqual(root.querySelectorAll(".beta .alpha .item"), []);
  assert.deepEqual(root.querySelectorAll(".alpha > .beta > button:not([disabled])"), [enabled]);
  assert.deepEqual(root.querySelectorAll(".alpha > button"), []);
  assert.equal(enabled.closest(".alpha"), section);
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
