"use strict";

const assert = require("node:assert/strict");
const { test } = require("./test-helpers/test.js");
const {
  click,
  configureWindow,
  createDocument,
  press,
  settle,
} = require("./test-helpers/dom.js");

const { createApp } = require("./test-helpers/client.js");
const {
  createMockServer,
  makeNode,
  makeSnapshot,
} = require("./test-helpers/rpc.js");

function snapshot() {
  return makeSnapshot({
    nodes: [
      makeNode({
        id: "task-1",
        title: "Alpha task",
        exp_key: "A-1",
        priority: "A",
        tags: ["ops"],
      }),
      makeNode({
        id: "task-2",
        title: "Beta task",
        exp_key: "B-2",
        line: 6,
        byte_start: 40,
        byte_end: 60,
      }),
    ],
    views: [
      {
        id: "outline",
        label: "Outline",
        query: "archived:false",
        layout: "outline",
        sections: [{ label: "TODO.org", items: [0, 1] }],
      },
      {
        id: "list",
        label: "List",
        query: "kind:task archived:false",
        layout: "list",
        sections: [{ label: null, items: [0, 1] }],
      },
    ],
  });
}

async function setup(options = {}) {
  const doc = createDocument("/tasks");
  const server = createMockServer(snapshot());
  const clipboard =
    options.clipboard === "unavailable"
      ? undefined
      : options.clipboard || {
          writes: [],
          async writeText(value) {
            this.writes.push(String(value));
          },
        };
  const win = configureWindow(doc, { clipboard });
  const app = createApp({
    document: doc,
    window: win,
    fetch: server.fetch,
    schedule: () => ({ cancel() {} }),
    now: () => new Date(2026, 11, 28, 12, 0, 0),
  });
  doc.getElementById("token").value = "secret-token";
  await click(doc.getElementById("connect"));
  await settle();
  const view = doc.getElementById("view");
  view.focus();
  press(view, "KeyJ", { key: "j" });
  await settle();
  const selectionCommands = () => {
    const calls = [];
    doc.execCommand = (command) => {
      const active = doc.activeElement;
      calls.push({
        command,
        tag: active && active.tagName,
        value: active && active.value,
        selectionStart: active && active.selectionStart,
        selectionEnd: active && active.selectionEnd,
      });
      return options.execCommand === true;
    };
    return calls;
  };
  return { doc, server, app, win, view, clipboard, selectionCommands };
}

test("clipboard copy uses the async clipboard API when allowed and leaves selection fallback untouched", async () => {
  const harness = await setup();
  const calls = harness.selectionCommands();
  const beforeRpc = harness.server.state.calls.length;
  const focused = harness.doc.activeElement;
  const event = press(focused, "KeyY", { key: "y" });
  assert.equal(event.defaultPrevented, true);
  await settle();

  assert.equal(harness.clipboard.writes.length, 1);
  const copied = harness.clipboard.writes[0];
  assert.match(copied, /Alpha task/);
  assert.match(copied, /A-1/);
  assert.match(copied, /task-1/);
  assert.match(copied, /http:\/\/127\.0\.0\.1:4321\/tasks\/task-1/);
  assert.equal(calls.length, 0);
  assert.equal(harness.doc.getElementById("announcer").textContent, "Task text copied.");
  assert.equal(harness.doc.activeElement, focused);
  assert.equal(harness.server.state.calls.length, beforeRpc);
  assert.equal(harness.server.state.writes, 0);
});

test("clipboard denial falls back to a temporary selected textarea, announces it and restores focus", async () => {
  const clipboard = {
    writes: [],
    async writeText(value) {
      this.writes.push(String(value));
      throw new Error("NotAllowedError");
    },
  };
  const harness = await setup({ clipboard, execCommand: true });
  const calls = harness.selectionCommands();
  const textareasBefore = harness.doc.querySelectorAll("textarea").length;
  const beforeRpc = harness.server.state.calls.length;
  const focused = harness.doc.activeElement;
  press(focused, "KeyY", { key: "y" });
  await settle();

  assert.equal(clipboard.writes.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "copy");
  assert.equal(calls[0].tag, "TEXTAREA");
  assert.equal(calls[0].value, clipboard.writes[0]);
  assert.equal(calls[0].selectionStart, 0);
  assert.equal(calls[0].selectionEnd, clipboard.writes[0].length);
  assert.equal(harness.doc.querySelectorAll("textarea").length, textareasBefore);
  assert.equal(harness.doc.activeElement, focused);
  assert.equal(
    harness.doc.getElementById("announcer").textContent,
    "Clipboard access was denied or unavailable; task text copied using selection fallback."
  );
  assert.equal(harness.server.state.calls.length, beforeRpc);
  assert.equal(harness.server.state.writes, 0);
});

test("unavailable clipboard API uses selection fallback and announces the fallback", async () => {
  const harness = await setup({ clipboard: "unavailable", execCommand: true });
  assert.equal(harness.win.navigator.clipboard, undefined);
  const calls = harness.selectionCommands();
  const focused = harness.doc.activeElement;
  press(focused, "KeyY", { key: "y" });
  await settle();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "copy");
  assert.match(calls[0].value, /Alpha task/);
  assert.equal(harness.doc.activeElement, focused);
  assert.equal(
    harness.doc.getElementById("announcer").textContent,
    "Clipboard access was denied or unavailable; task text copied using selection fallback."
  );
  assert.equal(harness.server.state.writes, 0);
});

test("failed clipboard write and failed selection fallback announce failure without leaving a temporary input", async () => {
  const clipboard = {
    async writeText() {
      throw new Error("NotAllowedError");
    },
  };
  const harness = await setup({ clipboard, execCommand: false });
  const calls = harness.selectionCommands();
  const textareasBefore = harness.doc.querySelectorAll("textarea").length;
  const focused = harness.doc.activeElement;
  press(focused, "KeyY", { key: "y" });
  await settle();

  assert.equal(calls.length, 1);
  assert.equal(harness.doc.querySelectorAll("textarea").length, textareasBefore);
  assert.equal(harness.doc.activeElement, focused);
  assert.equal(harness.doc.getElementById("announcer").textContent, "Could not copy task text.");
  assert.equal(harness.server.state.writes, 0);
});
