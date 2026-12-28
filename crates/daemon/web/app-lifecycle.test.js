"use strict";

const assert = require("node:assert/strict");
const { test } = require("./test-helpers/test.js");
const { createApp } = require("./test-helpers/client.js");
const {
  click, configureWindow, createClock, createDocument, fire, press, withBrowserGlobals,
} = require("./test-helpers/dom.js");
const { createGate, createGatedClient, createMockServer, makeSnapshot } = require("./test-helpers/rpc.js");

function fixture() {
  const document = createDocument("/outline");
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
  const mount = (fetch) => createApp({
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
  });
  return { document, window, clock, polls, channels, mount };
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
  assert.equal(document.getElementById("token").value, "");
  assert.equal(document.getElementById("view").children.length, 0);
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
