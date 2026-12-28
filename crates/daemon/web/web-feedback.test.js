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
  press,
  settle,
} = require("./test-helpers/dom.js");

const { createApp, RECONNECT_INTERVAL_MS } = require("./test-helpers/client.js");

const {
  clone,
  createGate,
  createGatedClient,
  createMockServer,
  makeSnapshot,
  rpcError,
  rpcResponse,
} = require("./test-helpers/rpc.js");

function createServer(snapshot) {
  return createMockServer(snapshot);
}

function setup(server, options = {}) {
  const doc = createDocument();
  const clock = createClock();
  const client = createGatedClient(server, options);
  const app = createApp({
    document: doc,
    window: configureWindow(doc, { platform: options.platform, retryPrefix: options.retryPrefix || "retry" }),
    fetch: client.fetch,
    schedule: (callback, milliseconds) => {
      assert.equal(milliseconds, RECONNECT_INTERVAL_MS);
      return { callback };
    },
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: () => new Date(2026, 11, 23, 12, 0, 0),
  });
  return { doc, app, client, clock };
}

async function connect(harness) {
  harness.doc.getElementById("token").value = "secret-token";
  await click(harness.doc.getElementById("connect"));
}

async function selectTask(harness) {
  const tab = Array.from(harness.doc
    .getElementById("tabs")
    .children).find((button) => button.textContent === "Outline");
  assert.ok(tab, "missing Outline tab");
  await click(tab);
  const node = byClass(harness.doc.getElementById("view"), "node")[0];
  assert.ok(node, "missing task row");
  await click(node);
  assert.equal(harness.doc.getElementById("edit-panel").hidden, false);
}

function countSent(client, method) {
  return client.sent.filter((entry) => entry.method === method).length;
}

function keydown(doc, target, code, extras = {}) {
  return press(target, code, extras);
}

test("title submit previews first, shows delayed pending once, suppresses duplicate submits and confirms only after refresh", async () => {
  const server = createServer(makeSnapshot());
  const gates = [];
  const harness = setup(server, { gates });
  await connect(harness);
  await selectTask(harness);
  harness.doc.getElementById("edit-title").value = "Beta";
  const previewGate = createGate("command.preview", "before");
  const applyGate = createGate("node.edit_title", "after");
  gates.push(previewGate, applyGate);

  const firstClick = click(harness.doc.getElementById("save-title"));
  await previewGate.entered;
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(harness.doc.getElementById("save-title").disabled, true);
  assert.equal(harness.doc.getElementById("save-title").getAttribute("data-pending"), "true");
  assert.equal(harness.doc.getElementById("edit-panel").getAttribute("aria-busy"), "true");
  assert.notEqual(harness.doc.getElementById("edit-status").textContent, "Saving…");
  assert.ok(allText(harness.doc.getElementById("view")).includes("Alpha"));
  assert.equal(allText(harness.doc.getElementById("view")).includes("Beta"), false);

  await click(harness.doc.getElementById("save-title"));
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);

  harness.clock.advance(299);
  assert.notEqual(harness.doc.getElementById("edit-status").textContent, "Saving…");
  harness.clock.advance(1);
  assert.equal(harness.doc.getElementById("edit-status").textContent, "Saving…");
  assert.equal(harness.doc.getElementById("save-title").disabled, true);

  previewGate.release();
  await applyGate.entered;
  const previewCall = harness.client.sent.find((entry) => entry.method === "command.preview");
  const applyCalls = harness.client.sent.filter((entry) => entry.method === "node.edit_title");
  assert.equal(applyCalls.length, 1);
  assert.deepEqual(previewCall.params, {
    command: "node.edit_title",
    params: { id: "task-1", expected_revision: "file-rev-1", title: "Beta" },
  });
  assert.deepEqual(applyCalls[0].params, {
    retry_scope: "scope-1",
    retry_key: "retry-1",
    id: "task-1",
    expected_revision: "file-rev-1",
    title: "Beta",
    actor_label: "browser-preview",
  });
  assert.equal(server.state.snapshot.nodes[0].title, "Beta");
  assert.ok(allText(harness.doc.getElementById("view")).includes("Alpha"));
  assert.equal(harness.doc.getElementById("edit-status").textContent, "Saving…");
  assert.notEqual(harness.doc.getElementById("announcer").textContent, "Saved.");

  const refreshGate = createGate("vault.snapshot", "before");
  gates.push(refreshGate);
  applyGate.release();
  await refreshGate.entered;
  assert.match(harness.doc.getElementById("edit-status").textContent, /^Save accepted; refreshing/);
  assert.equal(harness.doc.getElementById("edit-status").textContent.includes("Save confirmed"), false);
  assert.equal(harness.doc.getElementById("edit-status").textContent.includes("Saved"), false);
  assert.equal(harness.doc.getElementById("save-title").disabled, true);
  assert.equal(harness.doc.getElementById("edit-panel").getAttribute("aria-busy"), "true");
  assert.ok(allText(harness.doc.getElementById("view")).includes("Alpha"));
  assert.notEqual(harness.doc.getElementById("announcer").textContent, "Saved.");
  assert.equal(harness.app.state.commandFeedback.phase, "acknowledged");
  assert.equal(harness.app.state.commandFeedback.refreshing, true);
  assert.equal(harness.app.state.commandFeedback.reloadRequired, false);

  refreshGate.release();
  await firstClick;
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "confirmed");
  assert.equal(harness.app.state.commandFeedback.refreshing, false);
  assert.ok(allText(harness.doc.getElementById("view")).includes("Beta"));
  assert.equal(harness.doc.getElementById("edit-title").value, "Beta");
  assert.ok(harness.doc.getElementById("edit-status").textContent.includes("Saved"));
  assert.equal(harness.doc.getElementById("announcer").textContent, "Saved.");
  assert.equal(harness.doc.getElementById("save-title").disabled, false);
  assert.equal(harness.doc.getElementById("save-title").getAttribute("data-pending"), "false");
  assert.equal(harness.doc.getElementById("edit-panel").getAttribute("aria-busy"), "false");
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(harness.clock.pending(), 0);
});

test("two tabs: stale preview leaves the draft, sends zero apply and requires explicit reload before resubmit", async () => {
  const server = createServer(makeSnapshot());
  const tabA = setup(server, { retryPrefix: "retry-A" });
  const tabB = setup(server, { retryPrefix: "retry-B" });
  await connect(tabA);
  await connect(tabB);
  await selectTask(tabA);
  await selectTask(tabB);

  tabB.doc.getElementById("edit-title").value = "From B";
  await click(tabB.doc.getElementById("save-title"));
  await settle();
  assert.equal(server.state.snapshot.nodes[0].title, "From B");
  assert.equal(server.state.writes, 1);
  assert.equal(countSent(tabB.client, "node.edit_title"), 1);

  tabA.doc.getElementById("edit-title").value = "From A";
  await click(tabA.doc.getElementById("save-title"));
  await settle();
  assert.equal(countSent(tabA.client, "command.preview"), 1);
  assert.equal(countSent(tabA.client, "node.edit_title"), 0);
  assert.equal(server.state.snapshot.nodes[0].title, "From B");
  assert.equal(tabA.doc.getElementById("edit-title").value, "From A");
  assert.equal(tabA.doc.getElementById("edit-status").textContent, "This file changed. Your draft is here.");
  assert.equal(tabA.doc.getElementById("status").textContent, "Connected — stale edit conflict");
  assert.equal(
    tabA.doc.getElementById("live-assertive").textContent,
    "This file changed. Your draft is here."
  );
  assert.equal(tabA.doc.getElementById("stale").hidden, false);
  assert.ok(tabA.doc.getElementById("stale").textContent.includes("Stale edit conflict"));
  assert.ok(allText(tabA.doc.getElementById("view")).includes("Alpha"));
  assert.equal(tabA.doc.getElementById("save-title").disabled, true);

  await tabA.app.checkConnection();
  await settle();
  assert.equal(countSent(tabA.client, "node.edit_title"), 0);

  await click(tabA.doc.getElementById("reload"));
  await settle();
  assert.equal(tabA.doc.getElementById("status").textContent, "Connected");
  assert.equal(tabA.doc.getElementById("stale").hidden, true);
  assert.ok(allText(tabA.doc.getElementById("view")).includes("From B"));
  assert.equal(tabA.doc.getElementById("edit-title").value, "From A");
  assert.equal(tabA.doc.getElementById("edit-title").disabled, false);
  assert.equal(tabA.doc.getElementById("save-title").disabled, false);
  assert.equal(tabA.app.state.commandFeedback.reconciled, true);
  assert.equal(tabA.app.state.commandFeedback.reloadRequired, false);
  assert.equal(tabA.app.state.commandFeedback.phase, "stale");
  assert.equal(countSent(tabA.client, "node.edit_title"), 0);

  await click(tabA.doc.getElementById("save-title"));
  await settle();
  assert.equal(countSent(tabA.client, "node.edit_title"), 1);
  const retryKeys = tabA.client.sent
    .filter((entry) => entry.method === "node.edit_title")
    .map((entry) => entry.params.retry_key);
  assert.deepEqual(retryKeys, ["retry-A-1"]);
  assert.equal(server.state.snapshot.nodes[0].title, "From A");
  assert.ok(allText(tabA.doc.getElementById("view")).includes("From A"));
  assert.ok(tabA.doc.getElementById("edit-status").textContent.includes("Saved"));
  assert.equal(tabA.doc.getElementById("stale").hidden, true);
});

test("two tabs: a delayed apply racing another tab's write returns stale, keeps draft and never replays", async () => {
  const server = createServer(makeSnapshot());
  const applyGate = createGate("node.edit_title", "before");
  const tabA = setup(server, { retryPrefix: "retry-A", gates: [applyGate] });
  const tabB = setup(server, { retryPrefix: "retry-B" });
  await connect(tabA);
  await connect(tabB);
  await selectTask(tabA);
  await selectTask(tabB);

  tabA.doc.getElementById("edit-title").value = "From A";
  const saveA = click(tabA.doc.getElementById("save-title"));
  await applyGate.entered;
  assert.equal(countSent(tabA.client, "command.preview"), 1);
  assert.equal(countSent(tabA.client, "node.edit_title"), 1);
  assert.equal(server.state.writes, 0);

  tabB.doc.getElementById("edit-title").value = "From B";
  await click(tabB.doc.getElementById("save-title"));
  await settle();
  assert.equal(server.state.snapshot.nodes[0].title, "From B");
  assert.equal(tabB.doc.getElementById("edit-status").textContent.includes("Saved"), true);

  applyGate.release();
  await saveA;
  await settle();
  assert.equal(countSent(tabA.client, "node.edit_title"), 1);
  assert.equal(server.state.snapshot.nodes[0].title, "From B");
  assert.equal(tabA.app.state.commandFeedback.phase, "stale");
  assert.equal(tabA.doc.getElementById("edit-title").value, "From A");
  assert.equal(tabA.doc.getElementById("edit-status").textContent, "This file changed. Your draft is here.");
  assert.equal(
    tabA.doc.getElementById("live-assertive").textContent,
    "This file changed. Your draft is here."
  );
  assert.ok(tabA.doc.getElementById("stale").textContent.includes("Stale edit conflict"));
  assert.ok(allText(tabA.doc.getElementById("view")).includes("Alpha"));

  await tabA.app.checkConnection();
  await click(tabA.doc.getElementById("save-title"));
  await settle();
  assert.equal(countSent(tabA.client, "node.edit_title"), 1);
  assert.equal(tabA.doc.getElementById("edit-title").value, "From A");

  await click(tabA.doc.getElementById("reload"));
  await settle();
  assert.ok(allText(tabA.doc.getElementById("view")).includes("From B"));
  assert.equal(tabA.doc.getElementById("edit-title").value, "From A");
  assert.equal(tabA.doc.getElementById("stale").hidden, true);
  assert.equal(tabA.app.state.commandFeedback.reconciled, true);
  assert.equal(tabA.app.state.commandFeedback.reloadRequired, false);
});

test("lost reply after write stays uncertain, keeps draft, sends zero reconnect mutations and reconciles on explicit reload", async () => {
  const server = createServer(makeSnapshot());
  const loseGate = createGate("node.edit_title", "lose-after");
  const harness = setup(server, { retryPrefix: "retry", gates: [loseGate] });
  await connect(harness);
  await selectTask(harness);
  harness.doc.getElementById("edit-title").value = "Draft";

  await click(harness.doc.getElementById("save-title"));
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "Draft");
  assert.equal(harness.app.state.commandFeedback.phase, "uncertain");
  assert.equal(harness.doc.getElementById("edit-title").value, "Draft");
  assert.equal(
    harness.doc.getElementById("edit-status").textContent,
    "We couldn’t confirm the save. Check the file before trying again."
  );
  assert.equal(
    harness.doc.getElementById("live-assertive").textContent,
    "We couldn’t confirm the save. Check the file before trying again."
  );
  assert.ok(harness.doc.getElementById("stale").textContent.includes("outcome is uncertain"));
  assert.match(harness.doc.getElementById("status").textContent, /^Disconnected:/);
  assert.ok(allText(harness.doc.getElementById("view")).includes("Alpha"));
  assert.equal(harness.doc.getElementById("save-title").disabled, true);

  await click(harness.doc.getElementById("save-title"));
  await harness.app.checkConnection();
  await harness.app.checkConnection();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(harness.doc.getElementById("edit-title").value, "Draft");
  assert.equal(harness.doc.getElementById("stale").hidden, false);

  await click(harness.doc.getElementById("reload"));
  await settle();
  assert.equal(harness.doc.getElementById("status").textContent, "Connected");
  assert.equal(harness.doc.getElementById("stale").hidden, true);
  assert.ok(allText(harness.doc.getElementById("view")).includes("Draft"));
  assert.equal(harness.doc.getElementById("edit-title").value, "Draft");
  assert.equal(harness.app.state.localDrafts.has("task-1"), false);
  assert.equal(harness.doc.getElementById("save-title").disabled, false);
  assert.equal(harness.app.state.commandFeedback.reconciled, true);
  assert.equal(harness.app.state.commandFeedback.reloadRequired, false);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);

  await click(harness.doc.getElementById("save-title"));
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 2);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(server.state.writes, 1);
  assert.ok(harness.doc.getElementById("edit-status").textContent.includes("No change"));
  assert.equal(harness.doc.getElementById("announcer").textContent, "No change.");
});

test("transport failure before write blocks automatic replay, preserves draft and reuses the retry key only on explicit resubmit", async () => {
  const server = createServer(makeSnapshot());
  const failGate = createGate("node.edit_title", "fail-before");
  const harness = setup(server, { retryPrefix: "retry", gates: [failGate] });
  await connect(harness);
  await selectTask(harness);
  harness.doc.getElementById("edit-title").value = "Draft";

  await click(harness.doc.getElementById("save-title"));
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 0);
  assert.equal(server.state.writes, 0);
  assert.equal(harness.app.state.commandFeedback.phase, "uncertain");
  assert.equal(
    harness.doc.getElementById("edit-status").textContent,
    "We couldn’t confirm the save. Check the file before trying again."
  );
  assert.equal(
    harness.doc.getElementById("live-assertive").textContent,
    "We couldn’t confirm the save. Check the file before trying again."
  );
  assert.equal(harness.doc.getElementById("edit-title").value, "Draft");
  assert.ok(allText(harness.doc.getElementById("view")).includes("Alpha"));
  const firstRetryKey = harness.client.sent.find((entry) => entry.method === "node.edit_title").params
    .retry_key;
  assert.equal(firstRetryKey, "retry-1");

  await click(harness.doc.getElementById("save-title"));
  await harness.app.checkConnection();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(harness.doc.getElementById("edit-title").value, "Draft");

  await click(harness.doc.getElementById("reload"));
  await settle();
  assert.equal(harness.doc.getElementById("stale").hidden, true);
  assert.equal(harness.doc.getElementById("edit-title").value, "Draft");
  assert.ok(allText(harness.doc.getElementById("view")).includes("Alpha"));
  assert.equal(countSent(harness.client, "node.edit_title"), 1);

  await click(harness.doc.getElementById("save-title"));
  await settle();
  const applyCalls = harness.client.sent.filter((entry) => entry.method === "node.edit_title");
  assert.equal(applyCalls.length, 2);
  assert.equal(applyCalls[0].params.retry_key, firstRetryKey);
  assert.equal(applyCalls[1].params.retry_key, firstRetryKey);
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 1);
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "Draft");
  assert.ok(allText(harness.doc.getElementById("view")).includes("Draft"));
  assert.ok(harness.doc.getElementById("edit-status").textContent.includes("Saved"));
  assert.equal(harness.doc.getElementById("announcer").textContent, "Saved.");
  assert.equal(harness.clock.pending(), 0);
});

test("keyboard Enter and Mod-Enter repeated submits send one preview and one apply", async () => {
  const server = createServer(makeSnapshot());
  const gates = [];
  const harness = setup(server, { gates });
  await connect(harness);
  await selectTask(harness);
  const view = harness.doc.getElementById("view");
  view.focus();
  const editEvent = keydown(harness.doc, view, "KeyE", { key: "e" });
  assert.equal(editEvent.defaultPrevented, true);
  assert.equal(harness.app.engine.topLayer().kind, "editor");
  assert.equal(harness.doc.activeElement, harness.doc.getElementById("edit-title"));
  harness.doc.getElementById("edit-title").value = "Beta";

  const previewGate = createGate("command.preview", "before");
  const applyGate = createGate("node.edit_title", "after");
  gates.push(previewGate, applyGate);
  const editTitle = harness.doc.getElementById("edit-title");
  const firstEnter = keydown(harness.doc, editTitle, "Enter", { key: "Enter" });
  assert.equal(firstEnter.defaultPrevented, true);
  await previewGate.entered;
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(harness.doc.getElementById("save-title").getAttribute("data-pending"), "true");
  assert.equal(harness.doc.getElementById("edit-panel").getAttribute("aria-busy"), "true");

  for (let index = 0; index < 3; index += 1) {
    keydown(harness.doc, editTitle, "Enter", { key: "Enter" });
    keydown(harness.doc, editTitle, "Enter", { key: "Enter", metaKey: true });
  }
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  assert.equal(harness.doc.getElementById("save-title").getAttribute("data-pending"), "true");
  assert.equal(harness.doc.getElementById("edit-panel").getAttribute("aria-busy"), "true");

  harness.clock.advance(300);
  assert.equal(harness.doc.getElementById("edit-status").textContent, "Saving…");
  previewGate.release();
  await applyGate.entered;
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.ok(allText(harness.doc.getElementById("view")).includes("Alpha"));

  const refreshGate = createGate("vault.snapshot", "before");
  gates.push(refreshGate);
  applyGate.release();
  await refreshGate.entered;
  assert.match(harness.doc.getElementById("edit-status").textContent, /^Save accepted; refreshing/);
  for (let index = 0; index < 3; index += 1) {
    keydown(harness.doc, editTitle, "Enter", { key: "Enter" });
    keydown(harness.doc, editTitle, "Enter", { key: "Enter", metaKey: true });
  }
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(harness.doc.getElementById("edit-panel").getAttribute("aria-busy"), "true");

  refreshGate.release();
  await settle();
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "confirmed");
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.ok(allText(harness.doc.getElementById("view")).includes("Beta"));
  assert.equal(harness.doc.getElementById("announcer").textContent, "Saved.");
  assert.equal(harness.doc.getElementById("edit-panel").getAttribute("aria-busy"), "false");
});

test("blocked outcome shows feedback and reconnect refresh reconciles uncertain state", async () => {
  const server = createServer(makeSnapshot());
  const failGate = createGate("node.edit_title", "fail-before");
  const harness = setup(server, { retryPrefix: "retry", gates: [failGate] });
  await connect(harness);
  await selectTask(harness);
  harness.doc.getElementById("edit-title").value = "Draft";
  await click(harness.doc.getElementById("save-title"));
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "uncertain");
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);

  harness.app.state.stale = false;
  harness.app.state.connected = true;
  const blocked = await harness.app.saveTitle();
  assert.equal(blocked.kind, "blocked");
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(
    harness.doc.getElementById("edit-status").textContent,
    "We couldn’t confirm the previous save. Check the file before trying again."
  );
  assert.equal(
    harness.doc.getElementById("live-assertive").textContent,
    "We couldn’t confirm the previous save. Check the file before trying again."
  );
  assert.equal(harness.doc.getElementById("stale").hidden, false);
  assert.ok(harness.doc.getElementById("stale").textContent.includes("outcome is uncertain"));

  await click(harness.doc.getElementById("connect"));
  await settle();
  assert.equal(harness.doc.getElementById("status").textContent, "Connected");
  assert.equal(harness.doc.getElementById("stale").hidden, true);
  assert.equal(harness.doc.getElementById("edit-title").value, "Draft");
  assert.equal(harness.app.state.localDrafts.get("task-1"), "Draft");
  assert.equal(harness.doc.getElementById("save-title").disabled, false);
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 0);

  await click(harness.doc.getElementById("save-title"));
  await settle();
  const applyCalls = harness.client.sent.filter((entry) => entry.method === "node.edit_title");
  assert.equal(applyCalls.length, 2);
  assert.equal(applyCalls[0].params.retry_key, "retry-1");
  assert.equal(applyCalls[1].params.retry_key, "retry-1");
  assert.equal(server.state.calls.filter((call) => call.method === "node.edit_title").length, 1);
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "Draft");
  assert.equal(harness.app.state.localDrafts.has("task-1"), false);
  assert.equal(harness.doc.getElementById("announcer").textContent, "Saved.");
});

test("suppressed dispatcher outcome preserves pending state and announces progress", async () => {
  const server = createServer(makeSnapshot());
  const previewGate = createGate("command.preview", "before");
  const harness = setup(server, { gates: [previewGate] });
  await connect(harness);
  await selectTask(harness);
  harness.doc.getElementById("edit-title").value = "Beta";
  const firstClick = click(harness.doc.getElementById("save-title"));
  await previewGate.entered;
  assert.equal(harness.doc.getElementById("save-title").getAttribute("data-pending"), "true");
  harness.app.state.saving = false;
  const suppressed = await harness.app.saveTitle();
  assert.equal(suppressed.kind, "suppressed");
  assert.equal(harness.app.state.saving, true);
  assert.equal(harness.doc.getElementById("announcer").textContent, "A save is already in progress.");
  assert.equal(harness.doc.getElementById("save-title").getAttribute("data-pending"), "true");
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 0);
  previewGate.release();
  await firstClick;
  await settle();
  assert.equal(harness.app.state.commandFeedback.phase, "confirmed");
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
});

test("acknowledged refresh failure offers reload without claiming success or replaying the write", async () => {
  const server = createServer(makeSnapshot());
  const harness = setup(server);
  await connect(harness);
  await selectTask(harness);
  harness.doc.getElementById("edit-title").value = "Beta";
  harness.client.failures.push({
    method: "vault.snapshot",
    code: -32602,
    message: "refresh rejected",
  });

  const outcome = await harness.app.saveTitle();
  await settle();
  assert.equal(outcome.kind, "refresh-failed");
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "Beta");
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(harness.app.state.commandFeedback.phase, "refresh-failed");
  assert.equal(harness.app.state.commandFeedback.acknowledged, true);
  assert.equal(harness.app.state.commandFeedback.refreshing, false);
  assert.equal(harness.app.state.commandFeedback.reloadRequired, true);
  assert.equal(harness.app.state.connected, true);
  assert.equal(harness.doc.getElementById("status").textContent, "Connected — reload failed");
  assert.equal(harness.doc.getElementById("stale").hidden, false);
  assert.ok(
    harness.doc.getElementById("stale").textContent.includes(
      "Save completed, but reloading the vault failed. Reload before editing."
    )
  );
  assert.equal(
    harness.doc.getElementById("live-assertive").textContent,
    "Save completed, but reloading the vault failed."
  );
  assert.equal(harness.doc.getElementById("edit-title").value, "Beta");
  assert.ok(allText(harness.doc.getElementById("view")).includes("Alpha"));
  assert.equal(harness.doc.getElementById("edit-status").textContent.includes("Saved"), false);
  assert.notEqual(harness.doc.getElementById("announcer").textContent, "Saved.");
  assert.equal(harness.app.state.localDrafts.has("task-1"), false);
  assert.equal(harness.app.state.history.undoCount(), 1);
  assert.equal(harness.doc.getElementById("save-title").disabled, true);

  await harness.app.checkConnection();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(server.state.writes, 1);

  await click(harness.doc.getElementById("reload"));
  await settle();
  assert.equal(harness.doc.getElementById("status").textContent, "Connected");
  assert.equal(harness.doc.getElementById("stale").hidden, true);
  assert.ok(allText(harness.doc.getElementById("view")).includes("Beta"));
  assert.equal(harness.doc.getElementById("edit-title").value, "Beta");
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal(harness.app.state.commandFeedback.reconciled, true);
  assert.equal(harness.app.state.commandFeedback.reloadRequired, false);
  assert.equal(harness.app.state.commandFeedback.phase, "refresh-failed");

  await click(harness.doc.getElementById("save-title"));
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 2);
  assert.equal(countSent(harness.client, "node.edit_title"), 1);
  assert.equal(server.state.writes, 1);
  assert.ok(harness.doc.getElementById("edit-status").textContent.includes("No change"));
});
