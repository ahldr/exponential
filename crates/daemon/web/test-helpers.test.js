"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createDocument } = require("./test-helpers/dom.js");
const {
  DEFAULT_LIMITS,
  createMockServer,
  makeCapabilities,
  makeCommandPreview,
  makeEditTitleResult,
  makeNode,
  makeNodeDetail,
  makeSnapshot,
} = require("./test-helpers/rpc.js");

test("test-helpers/dom parses real index.html with initial attributes and live hierarchy", () => {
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
  assert.ok(doc.querySelector("#app-shell #view") === doc.byId("view"));
  assert.ok(doc.querySelector('a.exp-nav-item[href="/conflicts"]') === doc.byId("conflicts-nav"));
});

test("test-helpers/dom respects stopPropagation during click bubbling and disabled control semantics", async () => {
  const doc = createDocument();
  const host = doc.byId("view");
  const outer = doc.createElement("div");
  const inner = doc.createElement("button");
  const disabledButton = doc.createElement("button");
  disabledButton.disabled = true;
  outer.append(inner, disabledButton);
  host.append(outer);

  const calls = [];
  doc.addEventListener("click", () => calls.push("doc"));
  outer.addEventListener("click", () => calls.push("outer"));
  inner.addEventListener("click", (event) => {
    calls.push("inner");
    event.stopPropagation();
  });
  disabledButton.addEventListener("click", () => calls.push("disabled"));

  await inner.click();
  assert.deepEqual(calls, ["inner"]);

  await disabledButton.click();
  assert.deepEqual(calls, ["inner"]);

  inner.focus();
  assert.equal(doc.activeElement, inner);
  disabledButton.focus();
  assert.equal(doc.activeElement, inner);
  inner.disabled = true;
  assert.equal(doc.activeElement, doc.body);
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

test("test-helpers/rpc emits schema-accurate daemon capabilities, preview, detail, and edit_title payloads", async () => {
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

  const edit = makeEditTitleResult({
    id: "task-1",
    path: "TODO.org",
    beforeRevision: "rev-1",
    afterRevision: "rev-2",
    changed: true,
    undoToken: "undo-1",
  });
  assert.equal(edit.path, "TODO.org");
  assert.equal(edit.revision, "rev-2");
  assert.equal(edit.undo_token, "undo-1");
  assert.equal(edit.files[0].before_revision, "rev-1");
  assert.equal(edit.files[0].after_revision, "rev-2");

  const server = createMockServer(makeSnapshot());
  const previewRes = await (
    await server.handle({
      method: "command.preview",
      params: {
        command: "node.edit_title",
        params: { id: "task-1", title: "Beta", expected_revision: "file-rev-1" },
      },
    })
  ).json();
  assert.equal(previewRes.result.files[0].revision, "file-rev-1");
  assert.equal("current_revision" in previewRes.result.files[0], false);
});
