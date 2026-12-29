"use strict";

const assert = require("node:assert/strict");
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
  settle,
} = require("./test-helpers/dom.js");
const { createApp } = require("./test-helpers/client.js");
const {
  createMockServer,
  makeCapabilities,
  makeNode,
  makeSnapshot,
  rpcResponse,
} = require("./test-helpers/rpc.js");

const HOSTILE = '<img src=x onerror="boom()"><script>alert(1)</script>';

function pagedNode() {
  return makeNode({
    path: "paged.org",
    id: "task-1",
    exp_key: "PAGED-1",
    title: "Paged task",
  });
}

async function flush() {
  for (let index = 0; index < 12; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function setupPaged(options = {}) {
  const doc = createDocument(options.path || "/tasks");
  const clock = createClock();
  const storage = options.storage || memoryStorage();
  const win = configureWindow(doc, {
    storage,
    retryPrefix: "retry",
    innerWidth: options.innerWidth,
    matchMedia: () => ({ matches: false }),
  });
  const node = options.node || pagedNode();
  const snapshot = makeSnapshot({
    path: "paged.org",
    nodes: [node],
    files: [{ path: "paged.org", revision: "file-rev-1" }],
  });
  const server = createMockServer(snapshot, {
    paged: true,
    pagedNode: node,
    pagedPath: "paged.org",
    capabilities: options.capabilities,
    handlers: options.handlers || {},
  });
  const app = createApp({
    document: doc,
    window: win,
    fetch: server.fetch,
    schedule: () => ({ cancel() {} }),
    cancelSchedule: () => {},
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: () => new Date(2026, 11, 29, 12, 0, 0),
  });
  if (!options.skipConnect) {
    doc.getElementById("token").value = "secret-token";
    await click(doc.getElementById("connect"));
    await flush();
  }
  return { doc, win, clock, storage, server, app, node };
}

function noForbiddenElements(root) {
  for (const tag of ["img", "script", "iframe", "object", "embed", "video"]) {
    assert.equal(byTag(root, tag).length, 0, `unexpected ${tag}`);
  }
  for (const element of allElements(root, () => true)) {
    for (const name of element.getAttributeNames()) {
      assert.equal(/^on/i.test(name), false, `event attribute leaked: ${name}`);
      assert.notEqual(name, "style");
    }
  }
}

test("Solid route chrome, drafts, secondary routes and view dialogs own their shell boundaries", async () => {
  const { doc, app } = await setupPaged();
  const legacySelector =
    "[data-legacy-view-host], [data-legacy-modal], .exp-legacy-host, [data-selection-toolbar-host]";
  assert.equal(doc.querySelector(legacySelector), null);
  for (const id of [
    "view-header",
    "filter-bar",
    "tabs",
    "view-menu",
    "view-export-menu",
    "mode-indicator",
    "drafts-section",
  ]) {
    const node = doc.getElementById(id);
    assert.ok(node, `missing #${id}`);
    const host = node.closest("[data-legacy-view-host]");
    assert.equal(host, null, `#${id} must not render in the legacy view host`);
  }
  assert.ok(doc.getElementById("drafts-section").closest("#sidebar"));
  assert.equal(doc.querySelector(legacySelector), null);

  await app.navigate("/settings");
  await flush();
  const settings = byClass(doc.getElementById("view"), "exp-settings");
  assert.equal(settings.length, 1);
  assert.equal(settings[0].parentNode, doc.getElementById("view"));
  assert.equal(doc.querySelector(legacySelector), null);

  await app.navigate("/views");
  await flush();
  const views = byClass(doc.getElementById("view"), "exp-views-list");
  assert.equal(views.length, 1);
  assert.equal(views[0].parentNode, doc.getElementById("view"));
  assert.equal(doc.querySelector(legacySelector), null);

  await app.navigate("/conflicts");
  await flush();
  const conflicts = byClass(doc.getElementById("view"), "exp-conflicts");
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].parentNode, doc.getElementById("view"));
  assert.equal(doc.querySelector(legacySelector), null);

  await app.navigate("/tasks");
  await flush();
  await click(doc.getElementById("display-toggle"));
  await flush();
  const displayDialog = doc.querySelector("#modal-root .exp-display-dialog");
  assert.ok(displayDialog);
  assert.equal(displayDialog.closest("#modal-root"), doc.getElementById("modal-root"));
  assert.equal(doc.querySelector("[data-legacy-modal]"), null);
  fire(displayDialog, "keydown", { key: "Escape" });
  await flush();
  assert.equal(doc.querySelector("#modal-root .exp-display-dialog"), null);

  await app.executeCommand("view.save", { kind: "view" }, { source: "key" });
  await flush();
  const saveDialog = doc.querySelector("#modal-root .exp-display-dialog");
  assert.ok(saveDialog);
  assert.equal(saveDialog.closest("#modal-root"), doc.getElementById("modal-root"));
  assert.equal(doc.querySelector("[data-legacy-modal]"), null);
  assert.ok(doc.getElementById("save-view-label"));
  fire(doc.getElementById("save-view-label"), "keydown", { key: "Escape" });
  await flush();
  assert.equal(doc.querySelector("#modal-root .exp-display-dialog"), null);
});

test("Solid filter/display controls keep node identity, caret, IME suppression and inline display reset", async () => {
  const storage = memoryStorage();
  const { doc, app, clock, server } = await setupPaged({ storage });
  const input = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  input.focus();
  fire(input, "compositionstart");
  input.value = "state:ACTIVE";
  fire(input, "input", { isComposing: true });
  const composingEnter = fire(input, "keydown", { key: "Enter", isComposing: true });
  assert.equal(composingEnter.defaultPrevented, false);
  assert.equal(doc.getElementById("filter-bar").querySelector("#view-filter-input"), input);
  fire(input, "compositionend");
  clock.advance(150);
  await flush();
  assert.equal(
    server.state.calls.filter((call) => call.method === "view.query").at(-1).params.query,
    "kind:task archived:false state:ACTIVE"
  );
  const sameInput = doc.getElementById("filter-bar").querySelector("#view-filter-input");
  assert.equal(sameInput, input);
  assert.equal(doc.activeElement, input);
  assert.equal(sameInput.value, "state:ACTIVE");
  sameInput.value = "state:ACTIVE title:Paged";
  sameInput.setSelectionRange(2, 5);
  fire(sameInput, "input");
  clock.advance(150);
  await flush();
  assert.equal(doc.getElementById("filter-bar").querySelector("#view-filter-input"), input);
  assert.equal(doc.activeElement, input);
  assert.equal(sameInput.value, "state:ACTIVE title:Paged");
  assert.equal(sameInput.selectionStart, 2);
  assert.equal(sameInput.selectionEnd, 5);

  await click(doc.getElementById("display-toggle"));
  await flush();
  const modal = doc.getElementById("modal-root");
  const groupButton = byClass(modal, "exp-display-option").find(
    (button) => allText(button) === "State"
  );
  assert.ok(groupButton);
  await click(groupButton);
  await flush();
  const sameGroup = byClass(modal, "exp-display-option").find(
    (button) => allText(button) === "State"
  );
  assert.equal(sameGroup, groupButton, "display option nodes stay mounted across updates");
  assert.equal(sameGroup.getAttribute("aria-pressed"), "true");
  const stored = JSON.parse(storage.getItem("exponential.web.display.vault-paged"));
  assert.equal(stored["view:list"].group, "state");
  fire(sameGroup, "keydown", { key: "Escape" });
  await flush();
  assert.equal(doc.getElementById("modal-root").children.length, 0);

  const reset = byClass(doc.getElementById("filter-bar"), "exp-filterbar-more").find(
    (button) => allText(button) === "Reset display overrides"
  );
  assert.ok(reset, "inline reset display override control missing");
  await click(reset);
  await flush();
  assert.equal(app.state.display.group, null);
  const persistedAfterReset = JSON.parse(storage.getItem("exponential.web.display.vault-paged"));
  assert.equal(persistedAfterReset["view:list"].group, null);
  assert.equal(
    byClass(doc.getElementById("filter-bar"), "exp-filterbar-more").some(
      (button) => allText(button) === "Reset display overrides"
    ),
    false
  );
});

test("Solid settings, views and drafts render hostile text as inert text and persist only device-local state", async () => {
  const storage = memoryStorage();
  const diagnosticsReport = {
    vault: "TestVault",
    coordination_checked: true,
    count: 1,
    diagnostics: [
      {
        kind: "malformed_org",
        scope: "vault",
        path: HOSTILE + ".org",
        line: 2,
        byte_start: 0,
        byte_end: 3,
        message: HOSTILE,
        guidance: HOSTILE,
      },
    ],
  };
  const capabilities = makeCapabilities({
    vault: HOSTILE,
    vault_id: "vault-1",
    asset_version: HOSTILE,
    methods: [
      "system.capabilities",
      "view.query",
      "node.detail",
      "search.query",
      "diagnostics.list",
      "mutations.retry_scope",
      "node.edit_title",
      "command.preview",
    ],
  });
  const serverHandlers = {
    "diagnostics.list": () => rpcResponse(diagnosticsReport),
  };
  const draftKey = "exponential.web.drafts.vault-1";
  const now = new Date(2026, 11, 29, 12, 0, 0).getTime();
  storage.setItem(
    draftKey,
    JSON.stringify({
      schema: "exponential.web.drafts",
      schemaVersion: 1,
      drafts: [
        {
          id: "edit:task-1:title",
          kind: "edit",
          target: "task-1",
          field: "title",
          content: HOSTILE,
          base_revisions: { "paged.org": "older-revision" },
          created_at: now,
          updated_at: now,
          expires_at: now + 7 * 24 * 60 * 60 * 1000,
        },
      ],
    })
  );
  const { doc, app, server, win } = await setupPaged({
    path: "/settings",
    storage,
    capabilities,
    handlers: serverHandlers,
  });
  const view = doc.getElementById("view");
  assert.ok(allText(view).includes(HOSTILE));
  assert.ok(allText(view).includes("Diagnostics"));
  noForbiddenElements(view);

  const beforeCalls = server.state.calls.length;
  const buttons = byClass(view, "exp-btn");
  const theme = buttons.find((button) => allText(button).includes("Theme:"));
  const density = buttons.find((button) => allText(button).includes("Density:"));
  assert.ok(theme && density);
  theme.focus();
  await click(theme);
  assert.equal(theme.isConnected, true);
  assert.equal(doc.activeElement, theme);
  assert.ok(allText(theme).includes("Theme: Light"));
  await click(density);
  assert.equal(doc.documentElement.getAttribute("data-theme"), "light");
  assert.equal(doc.documentElement.getAttribute("data-density"), "dense");
  assert.deepEqual(JSON.parse(storage.getItem("exponential.web.preferences.vault-1")), {
    theme: "light",
    density: "dense",
  });
  assert.equal(storage.getItem("exponential.web.active-vault"), "vault-1");
  assert.equal(
    server.state.calls.slice(beforeCalls).some((call) =>
      ["command.preview", "node.edit_title", "batch.apply", "undo.apply"].includes(call.method)
    ),
    false
  );

  // Hostile drafts sidebar content stays text-only and Compare opens its read-only pane.
  await app.navigate("/tasks");
  await flush();
  const draftsList = doc.getElementById("drafts-list");
  assert.equal(doc.getElementById("drafts-section").hidden, false);
  assert.ok(allText(draftsList).includes(HOSTILE));
  noForbiddenElements(draftsList);
  const compare = byClass(draftsList, "exp-btn").find((button) => allText(button) === "Compare");
  assert.ok(compare);
  await click(compare);
  await flush();
  assert.equal(doc.getElementById("draft-compare").hidden, false);
  assert.ok(allText(doc.getElementById("draft-compare")).includes(HOSTILE));
  noForbiddenElements(doc.getElementById("draft-compare"));
  assert.equal(server.state.writes, 0);
  assert.equal(
    server.state.calls.some((call) =>
      ["command.preview", "node.edit_title", "batch.apply", "undo.apply"].includes(call.method)
    ),
    false
  );

  // Hostile saved view label is rendered as text and removal persists device-locally.
  doc.getElementById("view").focus();
  await app.executeCommand("view.save", { kind: "view" }, { source: "key" });
  await flush();
  const input = doc.getElementById("save-view-label");
  assert.ok(input);
  input.focus();
  input.value = HOSTILE;
  input.setSelectionRange(3, 5);
  fire(input, "keydown", { key: "Enter" });
  await flush();
  assert.equal(doc.getElementById("modal-root").children.length, 0);
  const storedViews = JSON.parse(storage.getItem("exponential.web.views.vault-1"));
  assert.equal(storedViews.length, 1);
  assert.equal(storedViews[0].label, HOSTILE);
  assert.equal(win.location.pathname.startsWith("/views/local-"), true);

  await app.navigate("/views");
  await flush();
  const viewsList = byClass(doc.getElementById("view"), "exp-views-list")[0];
  assert.ok(viewsList);
  assert.ok(allText(viewsList).includes(HOSTILE));
  noForbiddenElements(viewsList);
  const remove = byClass(viewsList, "exp-btn").find(
    (button) => allText(button) === "Remove"
  );
  assert.ok(remove);
  await click(remove);
  await flush();
  assert.deepEqual(JSON.parse(storage.getItem("exponential.web.views.vault-1")), []);
  assert.match(doc.getElementById("announcer").textContent, /Removed device-local view/);
  assert.equal(
    server.state.calls.some((call) =>
      ["command.preview", "node.edit_title", "batch.apply", "undo.apply"].includes(call.method)
    ),
    false
  );

  await app.navigate("/views/missing-view");
  await flush();
  const missing = byClass(doc.getElementById("view"), "exp-error-state")[0];
  assert.ok(missing);
  assert.ok(allText(missing).includes("View not found"));
  assert.equal(missing.parentNode, doc.getElementById("view"));
  assert.equal(
    doc.querySelector("[data-legacy-view-host], [data-legacy-modal], .exp-legacy-host, [data-selection-toolbar-host]"),
    null
  );
});

test("Solid save view validation keeps focus and input with no legacy markers", async () => {
  const storage = memoryStorage();
  const { doc, app } = await setupPaged({ storage });
  doc.getElementById("view").focus();
  await app.executeCommand("view.save", { kind: "view" }, { source: "key" });
  await flush();
  const input = doc.getElementById("save-view-label");
  assert.ok(input);
  input.focus();
  input.value = "Triage";
  fire(input, "keydown", { key: "Enter" });
  await flush();
  const error = byClass(doc.getElementById("modal-root"), "exp-field-error")[0];
  assert.ok(error);
  assert.equal(error.hidden, false);
  assert.match(allText(error), /built-in view already uses that label/);
  assert.equal(doc.getElementById("save-view-label"), input);
  assert.equal(doc.activeElement, input);
  assert.equal(input.value, "Triage");
  assert.equal(storage.getItem("exponential.web.views.vault-paged"), null);
  assert.equal(
    doc.querySelector("[data-legacy-modal], .exp-legacy-host, [data-selection-toolbar-host]"),
    null,
    "Solid dialogs never use legacy modal layers or hosts"
  );
});

test("Solid route chrome document listeners are disposed with the app", async () => {
  const { doc, app } = await setupPaged();
  await click(doc.getElementById("view-overflow"));
  assert.equal(doc.getElementById("view-menu").hidden, false);
  app.dispose();
  app.dispose();
  assert.equal(doc.getElementById("app-root").children.length, 0);
  app.state.viewMenuOpen = true;
  fire(doc.body, "click");
  assert.equal(app.state.viewMenuOpen, true, "disposed route chrome listener must be removed");
  fire(doc.defaultView, "resize");
  assert.equal(app.state.viewMenuOpen, true);
});
