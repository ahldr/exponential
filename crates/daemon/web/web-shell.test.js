"use strict";

const assert = require("node:assert/strict");
const { test } = require("./test-helpers/test.js");
const {
  allText,
  byClass,
  click,
  configureWindow,
  createClock,
  createDocument,
  fire,
  memoryStorage,
  press,
  settle,
} = require("./test-helpers/dom.js");
const { createApp } = require("./test-helpers/client.js");
const {
  createGatedClient,
  createMockServer,
  makeNode,
  makeSnapshot,
} = require("./test-helpers/rpc.js");
const { createPwaController } = require("./pwa.js");

function pagedSetup(options = {}) {
  const doc = createDocument(options.path || "/tasks");
  const clock = createClock();
  const win = configureWindow(doc, {
    storage: options.storage || memoryStorage(),
    retryPrefix: "retry",
    innerWidth: options.innerWidth,
    matchMedia: options.matchMedia,
  });
  const node = makeNode({
    path: "paged.org",
    id: "task-1",
    exp_key: "PAGED-1",
    title: "Paged task",
  });
  const server = createMockServer(
    makeSnapshot({
      path: "paged.org",
      nodes: [node],
      files: [{ path: "paged.org", revision: "file-rev-1" }],
    }),
    {
      paged: true,
      pagedNode: node,
      handlers: options.handlers,
    }
  );
  const client = createGatedClient(server);
  const app = createApp({
    document: doc,
    window: win,
    fetch: client.fetch,
    schedule: () => ({}),
    cancelSchedule: () => {},
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: () => new Date(2026, 11, 28, 12, 0, 0),
    ...(options.pwa ? { pwa: options.pwa } : {}),
  });
  return { doc, win, clock, server, client, app };
}

async function connect(harness) {
  harness.doc.getElementById("token").value = "secret-token";
  await click(harness.doc.getElementById("connect"));
  await settle();
}

test("Solid shell owns navigation, history, active route and clean disposal", async () => {
  const harness = pagedSetup();
  const { doc, app, client, server } = harness;
  await connect(harness);
  assert.equal(app.state.connected, true);
  assert.equal(doc.getElementById("vault-label").textContent.includes("TestVault"), true);

  const triage = doc.querySelector('#sidebar a.exp-nav-item[href="/triage"]');
  assert.ok(triage);
  await click(triage);
  await settle();
  assert.equal(harness.win.location.pathname, "/triage");
  assert.equal(triage.getAttribute("aria-current"), "page");
  assert.equal(
    doc.querySelector('#sidebar a.exp-nav-item[href="/my-work"]').getAttribute("aria-current"),
    null
  );

  const readCalls = server.state.calls.filter(
    (call) => call.method === "view.query" || call.method === "diagnostics.list"
  ).length;
  let modifiedPrevented = null;
  const observeModified = (event) => {
    modifiedPrevented = event.defaultPrevented;
    if (typeof event.preventDefault === "function") event.preventDefault();
  };
  doc.addEventListener("click", observeModified);
  fire(triage, "click", { metaKey: true, cancelable: true, bubbles: true });
  doc.removeEventListener("click", observeModified);
  assert.equal(modifiedPrevented, false, "modified links stay browser-owned");
  assert.equal(harness.win.location.pathname, "/triage");

  await click(doc.getElementById("conflicts-nav"));
  await settle();
  assert.equal(harness.win.location.pathname, "/conflicts");
  assert.equal(doc.getElementById("conflicts-nav").getAttribute("aria-current"), "page");
  assert.equal(doc.getElementById("view-title").textContent, "Conflicts");
  assert.equal(
    doc.getElementById("conflicts-count").getAttribute("aria-label"),
    "0 findings"
  );

  fire(harness.win, "popstate");
  await settle();
  assert.equal(doc.getElementById("view-title").textContent, "Conflicts");
  assert.equal(
    server.state.calls.filter(
      (call) => call.method === "view.query" || call.method === "diagnostics.list"
    ).length > readCalls,
    true
  );
  assert.equal(
    server.state.calls.some((call) => call.method.startsWith("node.") || call.method === "batch.apply"),
    false,
    "reads never dispatch mutations"
  );

  const oldShell = doc.getElementById("app-shell");
  app.dispose();
  app.dispose();
  assert.equal(doc.getElementById("app-shell"), null);
  assert.equal(doc.getElementById("app-root").children.length, 0);
  const sentBefore = client.sent.length;
  await click(triage);
  fire(harness.win, "popstate");
  await settle();
  assert.equal(client.sent.length, sentBefore);
  assert.equal(oldShell.isConnected, false);
});

test("shell renders PWA chrome from controller state and wires Retry and Reload", async () => {
  const doc = createDocument();
  const win = configureWindow(doc, {});
  let online = false;
  let version = "a".repeat(64);
  let reloads = 0;
  let poll = null;
  const pwaCalls = [];
  const pwa = createPwaController({
    window: win,
    document: doc,
    navigator: {},
    location: { reload() { reloads += 1; } },
    fetch: async (url, init) => {
      pwaCalls.push({ url, init });
      if (!online) throw new TypeError("connection refused");
      return { ok: true, status: 200, async json() { return { version }; } };
    },
    setInterval: (callback) => { poll = callback; return 1; },
    clearInterval: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  const app = createApp({
    document: doc,
    window: win,
    fetch: async () => {
      throw new Error("shell chrome test must not connect");
    },
    schedule: () => ({}),
    cancelSchedule: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    pwa,
  });
  await settle();
  const unavailable = doc.getElementById("service-unavailable");
  assert.ok(unavailable);
  assert.equal(unavailable.parentNode, doc.getElementById("banner-region"));
  assert.equal(unavailable.getAttribute("role"), "alert");
  assert.equal(unavailable.getAttribute("data-kind"), "warning");
  assert.ok(allText(unavailable).includes("Local service unavailable"));
  assert.ok(allText(unavailable).includes("exp CLI"));
  assert.equal(doc.getElementById("service-retry").textContent, "Retry");
  assert.equal(doc.getElementById("status").textContent, "Local service unavailable");
  assert.equal(doc.getElementById("connection-pill").getAttribute("data-state"), "offline");
  assert.equal(doc.getElementById("app-shell").getAttribute("data-connection"), "offline");
  assert.equal(doc.getElementById("connection-gate").hidden, true);

  online = true;
  await click(doc.getElementById("service-retry"));
  await settle();
  assert.equal(doc.getElementById("service-unavailable"), null);
  assert.equal(doc.getElementById("status").textContent, "Not connected");
  assert.equal(doc.getElementById("connection-pill").getAttribute("data-state"), "connecting");
  assert.equal(doc.getElementById("app-shell").getAttribute("data-connection"), "connecting");
  assert.equal(doc.getElementById("connection-gate").hidden, false);
  assert.equal(app.state.updateAvailable, false);

  version = "b".repeat(64);
  await poll();
  await settle();
  const update = doc.getElementById("update-available");
  assert.ok(update);
  assert.equal(update.getAttribute("role"), "status");
  assert.equal(update.getAttribute("data-kind"), "info");
  assert.ok(allText(update).includes("New shell version available"));
  assert.equal(doc.getElementById("update-reload").textContent, "Reload");
  await click(doc.getElementById("update-reload"));
  await settle();
  assert.equal(reloads, 1);

  assert.equal(
    pwaCalls.some((call) => String(call.url).includes("token")),
    false
  );
  app.dispose();
  assert.equal(pwa.state.stopped, true);
  assert.equal(doc.getElementById("update-available"), null);
  assert.equal(doc.getElementById("service-unavailable"), null);
});

test("shared title control keeps one input node and caret across panel and inline surfaces", async () => {
  const doc = createDocument("/outline");
  const clock = createClock();
  const win = configureWindow(doc, { storage: memoryStorage(), retryPrefix: "retry" });
  const server = createMockServer(makeSnapshot({ editing: true }));
  const client = createGatedClient(server);
  const app = createApp({
    document: doc,
    window: win,
    fetch: client.fetch,
    schedule: () => ({}),
    cancelSchedule: () => {},
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: () => new Date(2026, 11, 28, 12, 0, 0),
  });
  doc.getElementById("token").value = "secret-token";
  await click(doc.getElementById("connect"));
  await settle();
  const outline = Array.from(doc.getElementById("tabs").children).find(
    (tab) => tab.textContent === "Outline"
  );
  await click(outline);
  await click(byClass(doc.getElementById("view"), "node")[0]);
  const input = doc.getElementById("edit-title");
  assert.ok(doc.getElementById("edit-panel").contains(input));
  press(doc.getElementById("view"), "KeyE", { key: "e" });
  const editor = byClass(doc.getElementById("view"), "exp-inline-title-editor")[0];
  assert.ok(editor);
  assert.equal(doc.getElementById("edit-title"), input, "shared control reuses the input node");
  assert.equal(editor.contains(input), true);
  assert.equal(doc.activeElement, input);
  input.value = "Draft title";
  fire(input, "input");
  input.setSelectionRange(2, 7, "forward");
  await app.reloadVault();
  await settle();
  assert.equal(doc.getElementById("edit-title"), input, "refresh keeps the same input node");
  assert.equal(byClass(doc.getElementById("view"), "exp-inline-title-editor")[0].contains(input), true);
  assert.equal(doc.activeElement, input);
  assert.equal(input.value, "Draft title");
  assert.equal(input.selectionStart, 2);
  assert.equal(input.selectionEnd, 7);

  press(input, "Escape", { key: "Escape" });
  await settle();
  assert.equal(doc.getElementById("edit-title"), input);
  assert.equal(doc.getElementById("edit-panel").contains(input), true);
  assert.equal(app.state.inlineEditor, null);
  app.dispose();
});
