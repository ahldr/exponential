"use strict";

const assert = require("node:assert/strict");
const { test } = require("./test-helpers/test.js");
const { createApp } = require("./test-helpers/client.js");
const {
  byClass, click, configureWindow, createClock, createDocument, fire, press, settle,
  withBrowserGlobals,
} = require("./test-helpers/dom.js");
const { createGate, createGatedClient, createMockServer, makeSnapshot } = require("./test-helpers/rpc.js");

function fixture(path = "/outline") {
  const document = createDocument(path);
  const clock = createClock();
  const polls = new Set();
  const channels = new Set();
  const { EventTarget } = document.defaultView;
  const window = configureWindow(document, {
    BroadcastChannel: class extends EventTarget {
      constructor(name) {
        super();
        assert.equal(name, "exponential.web.drafts");
        channels.add(this);
      }

      close() {
        assert.ok(channels.delete(this), "close each channel once");
      }
    },
  });
  const mount = (fetch, options = {}) => createApp({
    document,
    window,
    fetch,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    schedule(callback) {
      polls.add(callback);
      return callback;
    },
    cancelSchedule(callback) {
      assert.ok(polls.delete(callback), "cancel each poll once");
    },
    ...options,
  });
  return { document, window, clock, polls, channels, mount };
}

async function connectFallback(document, app) {
  document.getElementById("token").value = "secret-token";
  await click(document.getElementById("connect"));
  await settle();
  assert.equal(app.state.connected, true);
}

async function selectFallbackTask(document) {
  const tab = Array.from(document.getElementById("tabs").children).find(
    (button) => button.textContent === "Outline"
  );
  assert.ok(tab, "missing Outline tab");
  await click(tab);
  await settle();
  const row = byClass(document.getElementById("view"), "node")[0];
  assert.ok(row, "missing snapshot row");
  await click(row);
  await settle();
  assert.equal(document.getElementById("edit-panel").hidden, false);
}

test("disposing a mounted shell cancels owned work before a fresh mount on the same document", async () => {
  const { document, window, clock, polls, channels, mount } = fixture();
  const server = createMockServer(makeSnapshot());
  const client = createGatedClient(server);
  const first = mount(client.fetch);
  const oldConnect = document.getElementById("connect");
  const oldToken = document.getElementById("token");
  oldToken.value = "first-session";
  await click(oldConnect);
  assert.equal(first.state.connected, true);
  const heading = document.getElementById("main-content");
  heading.focus();
  assert.equal(press(heading, "KeyG", { key: "g" }).defaultPrevented, true);
  assert.equal(clock.pending(), 1);
  assert.equal(polls.size, 1);
  assert.equal(channels.size, 1);

  first.dispose();
  first.dispose();
  assert.equal(clock.pending(), 0);
  assert.equal(polls.size, 0);
  assert.equal(channels.size, 0);
  assert.equal(oldToken.value, "");
  assert.equal(document.getElementById("app-shell"), null);
  assert.equal(document.getElementById("token"), null);
  assert.equal(document.getElementById("view"), null);
  const calls = client.sent.length;
  await click(oldConnect);
  assert.equal(press(document.body, "KeyG", { key: "g" }).defaultPrevented, false);
  fire(window, "popstate");
  clock.advance(10_000);
  assert.equal(client.sent.length, calls);

  const second = mount(client.fetch);
  document.getElementById("token").value = "second-session";
  await click(document.getElementById("connect"));
  assert.equal(document.getElementById("status").textContent, "Connected");
  assert.equal(client.sent.filter(({ method }) => method === "system.ping").length, 2);
  const event = press(document.body, "KeyK", { key: "k", metaKey: true });
  assert.equal(event.defaultPrevented, true);
  assert.equal(document.activeElement, document.getElementById("palette-input"));
  assert.ok(client.sent.every(({ method }) => !method.startsWith("node.")));
  second.dispose();
});

for (const during of ["reconnect", "dispose"]) {
  test(`a late snapshot from an old session cannot publish after ${during}`, async () => {
    const { document, mount } = fixture();
    const gate = createGate("vault.snapshot", "after");
    const server = createMockServer(makeSnapshot({ vault: "Old vault" }));
    const client = createGatedClient(server, { gates: [gate] });
    const first = mount(client.fetch);
    document.getElementById("token").value = "old-session";
    const connecting = first.connectToVault();
    await gate.entered;
    let active = first;
    if (during === "dispose") {
      first.dispose();
      active = mount(client.fetch);
    }
    server.state.snapshot = makeSnapshot({ vault: "Current vault" });
    document.getElementById("token").value = "new-session";
    await active.connectToVault();
    assert.match(document.getElementById("vault-label").textContent, /Current vault/);
    const shell = document.getElementById("app-shell");
    const expected = shell.textContent;
    gate.release();
    await connecting;
    assert.equal(shell.textContent, expected);
    assert.equal(active.state.snapshot.vault, "Current vault");
    if (during === "dispose") assert.equal(first.state.snapshot, null);
    assert.ok(client.sent.every(({ method }) => !method.startsWith("node.")));
  });
}


test("reconnect clears an in-flight save and ignores its expired response", async () => {
  const { document, mount } = fixture("/");
  const gate = createGate("node.edit_title", "after");
  const server = createMockServer(makeSnapshot({ editing: true }));
  const client = createGatedClient(server, { gates: [gate] });
  const app = mount(client.fetch);
  await connectFallback(document, app);
  await selectFallbackTask(document);
  document.getElementById("edit-title").value = "Draft";
  await click(document.getElementById("save-title"));
  await gate.entered;
  assert.equal(client.sent.filter((entry) => entry.method === "node.edit_title").length, 1);
  assert.equal(server.state.snapshot.nodes[0].title, "Draft");

  await app.connectToVault();
  await settle();
  assert.equal(app.state.connected, true);
  assert.equal(document.getElementById("status").textContent, "Connected");
  assert.equal(document.getElementById("stale").hidden, true);
  assert.equal(app.state.saving, false);

  document.getElementById("edit-title").value = "Fresh";
  const freshSave = await app.saveTitle();
  assert.equal(freshSave.kind, "confirmed");
  assert.equal(server.state.snapshot.nodes[0].title, "Fresh");
  assert.equal(client.sent.filter((entry) => entry.method === "node.edit_title").length, 2);

  gate.release();
  await settle(64);
  assert.equal(app.state.connected, true);
  assert.equal(document.getElementById("status").textContent, "Connected");
  assert.equal(document.getElementById("stale").hidden, true);
  assert.notEqual(app.state.commandFeedback && app.state.commandFeedback.phase, "uncertain");
  assert.equal(app.state.saving, false);
  assert.equal(app.state.editNotice.includes("We couldn’t confirm"), false);
  assert.equal(document.getElementById("edit-status").textContent.includes("We couldn’t confirm"), false);
  assert.equal(server.state.snapshot.nodes[0].title, "Fresh");
  app.dispose();
});

test("disposing during an in-flight save ignores its expired response", async () => {
  const { document, mount } = fixture("/");
  const gate = createGate("node.edit_title", "after");
  const server = createMockServer(makeSnapshot({ editing: true }));
  const client = createGatedClient(server, { gates: [gate] });
  const app = mount(client.fetch);
  await connectFallback(document, app);
  await selectFallbackTask(document);
  document.getElementById("edit-title").value = "Draft";
  await click(document.getElementById("save-title"));
  await gate.entered;
  assert.equal(server.state.snapshot.nodes[0].title, "Draft");

  app.dispose();
  gate.release();
  await settle(64);
  assert.equal(app.state.connected, true);
  assert.equal(app.state.stale, false);
  assert.notEqual(app.state.commandFeedback && app.state.commandFeedback.phase, "uncertain");
  assert.equal(app.state.editNotice.includes("We couldn’t confirm"), false);
  assert.equal(document.getElementById("app-shell"), null);
  assert.equal(client.sent.filter((entry) => entry.method === "node.edit_title").length, 1);
});

test("browser globals restore their original descriptors across nested windows and exceptions", () => {
  const first = createDocument().defaultView;
  const second = createDocument().defaultView;
  const names = ["window", "document", "navigator", "Node", "Element", "HTMLElement", "SVGElement"];
  const descriptors = () => names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  const previous = descriptors();
  assert.throws(() => withBrowserGlobals(first, () => {
    assert.equal(globalThis.document, first.document);
    const outer = descriptors();
    withBrowserGlobals(second, () => {
      assert.equal(globalThis.document, second.document);
      assert.equal(globalThis.HTMLElement, second.HTMLElement);
    });
    assert.deepEqual(descriptors(), outer);
    throw new Error("test restoration on failure");
  }), /test restoration on failure/);
  assert.deepEqual(descriptors(), previous);
});
