import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  CdpConnection,
  cleanupResources,
  openWebSocket,
  terminateChild,
} from "./keyboard_browser.mjs";

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `exp-keyboard-browser-${label}-`));
}

test("CDP send rejects a hung command after its timeout and clears pending state", async () => {
  const socket = new EventTarget();
  socket.sent = [];
  socket.send = (payload) => {
    socket.sent.push(JSON.parse(payload));
  };
  const cdp = new CdpConnection(socket, { commandTimeoutMs: 25 });
  await assert.rejects(
    cdp.send("Never.reply", { value: 1 }, null),
    /CDP command Never\.reply timed out after 25 ms/,
  );
  assert.equal(cdp.pending.size, 0);
  assert.equal(socket.sent.length, 1);
  assert.equal(socket.sent[0].method, "Never.reply");
});

test("CDP socket close rejects pending commands and clears timers", async () => {
  const socket = new EventTarget();
  socket.send = () => {};
  const cdp = new CdpConnection(socket, { commandTimeoutMs: 5000 });
  const pending = cdp.send("Pending.call", {}, null);
  socket.dispatchEvent(new Event("close"));
  await assert.rejects(pending, /CDP socket closed/);
  assert.equal(cdp.pending.size, 0);
});

test("WebSocket open times out, closes the socket and rejects", async () => {
  class FakeSocket extends EventTarget {
    constructor() {
      super();
      this.closed = false;
    }
    close() {
      this.closed = true;
    }
  }
  let created = null;
  class RecordingSocket extends FakeSocket {
    constructor() {
      super();
      created = this;
    }
  }
  await assert.rejects(
    openWebSocket("ws://127.0.0.1:9", {
      WebSocket: RecordingSocket,
      timeoutMs: 25,
    }),
    /WebSocket open timed out after 25 ms/,
  );
  assert.ok(created);
  assert.equal(created.closed, true);
});

test("terminateChild returns false when a child never reports exit", async () => {
  const child = new EventEmitter();
  child.pid = null;
  child.exitCode = null;
  child.signalCode = null;
  child.kills = [];
  child.kill = (signal) => {
    child.kills.push(signal);
    return true;
  };
  const stopped = await terminateChild(child, {
    graceMs: 15,
    killWaitMs: 15,
  });
  assert.equal(stopped, false);
  assert.deepEqual(child.kills, ["SIGTERM", "SIGKILL"]);
});

test("terminateChild confirms exit of a real detached child process", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    detached: true,
    stdio: "ignore",
  });
  try {
    await new Promise((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    const stopped = await terminateChild(child, { graceMs: 500, killWaitMs: 500 });
    assert.equal(stopped, true);
    assert.ok(child.exitCode !== null || child.signalCode !== null);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Best effort.
      }
    }
  }
});

test("cleanupResources confirms process exit and root/profile/vault/lock removal", async () => {
  const root = tempDir("cleanup-ok");
  const vault = path.join(root, "vault");
  const lock = path.join(root, "state");
  const profile = path.join(root, "chrome-profile");
  fs.mkdirSync(vault);
  fs.mkdirSync(lock, { mode: 0o700 });
  fs.mkdirSync(profile);
  const cdpCalls = [];
  const state = {
    tempRoot: root,
    paths: { vault, lock, profile },
    cdp: {
      async send(method, params, sessionId, options) {
        cdpCalls.push({ method, params, sessionId, options });
      },
    },
    socket: {
      closed: false,
      close() {
        this.closed = true;
      },
    },
    chrome: { exitCode: 0, signalCode: null },
    server: { exitCode: 0, signalCode: null },
    token: null,
  };
  const result = await cleanupResources(state, { sleep: async () => {} });
  assert.equal(result.ok, true);
  assert.equal(result.browserClosed, true);
  assert.equal(result.serverClosed, true);
  assert.equal(result.profileRemoved, true);
  assert.equal(result.vaultRemoved, true);
  assert.equal(result.lockRemoved, true);
  assert.equal(result.tempRootRemoved, true);
  assert.equal(result.browserCloseError, null);
  assert.equal(cdpCalls.length, 1);
  assert.equal(cdpCalls[0].method, "Browser.close");
  assert.equal(cdpCalls[0].options.timeoutMs, 1500);
  assert.equal(state.socket.closed, true);
  assert.equal(fs.existsSync(root), false);
});

test("cleanupResources reports failed termination and leftover paths truthfully", async () => {
  const root = tempDir("cleanup-fail");
  const vault = path.join(root, "vault");
  const lock = path.join(root, "state");
  const profile = path.join(root, "chrome-profile");
  fs.mkdirSync(vault);
  fs.mkdirSync(lock, { mode: 0o700 });
  fs.mkdirSync(profile);
  const hangingChild = () => {
    const child = new EventEmitter();
    child.pid = null;
    child.exitCode = null;
    child.signalCode = null;
    child.kill = () => true;
    return child;
  };
  const fakeFs = Object.create(fs);
  fakeFs.rmSync = () => {
    throw new Error("permission denied");
  };
  fakeFs.existsSync = () => true;
  const state = {
    tempRoot: root,
    paths: { vault, lock, profile },
    cdp: {
      async send() {
        throw new Error("socket closed");
      },
    },
    socket: { close() {} },
    chrome: hangingChild(),
    server: hangingChild(),
    token: null,
  };
  try {
    const result = await cleanupResources(state, {
      fs: fakeFs,
      sleep: async () => {},
      graceMs: 10,
      killWaitMs: 10,
      redact: (text) => text,
    });
    assert.equal(result.ok, false);
    assert.equal(result.browserClosed, false);
    assert.equal(result.serverClosed, false);
    assert.equal(result.profileRemoved, false);
    assert.equal(result.vaultRemoved, false);
    assert.equal(result.lockRemoved, false);
    assert.equal(result.tempRootRemoved, false);
    assert.equal(result.browserCloseError, "socket closed");
    assert.ok(result.errors.some((message) => message.includes("Chrome process did not exit")));
    assert.ok(result.errors.some((message) => message.includes("loopback server process did not exit")));
    assert.ok(result.errors.some((message) => message.includes("browser profile still exists")));
    assert.ok(result.errors.some((message) => message.includes("temporary vault still exists")));
    assert.ok(result.errors.some((message) => message.includes("coordination directory still exists")));
    assert.ok(result.errors.some((message) => message.includes("temporary root still exists")));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
