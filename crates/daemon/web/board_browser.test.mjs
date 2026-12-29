import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CdpConnection, cleanupResources } from "./board_browser.mjs";

function tempDir(label) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), `exp-board-browser-test-${label}-`));
  fs.writeFileSync(path.join(directory, "marker.txt"), "keep");
  return directory;
}

test("CDP send rejects a hung command after its timeout and clears pending state", async () => {
  const socket = new EventTarget();
  socket.sent = [];
  socket.send = (payload) => {
    socket.sent.push(JSON.parse(payload));
  };
  const cdp = new CdpConnection(socket, { commandTimeoutMs: 25 });
  await assert.rejects(
    cdp.send("Never.reply", { value: 1 }, false),
    /Never\.reply timed out after 25 ms/,
  );
  assert.equal(cdp.pending.size, 0);
  assert.equal(socket.sent.length, 1);
  assert.equal(socket.sent[0].method, "Never.reply");
});

test("CDP socket close rejects pending commands", async () => {
  const socket = new EventTarget();
  socket.send = () => {};
  const cdp = new CdpConnection(socket, { commandTimeoutMs: 5000 });
  const pending = cdp.send("Pending.call", {}, false);
  socket.dispatchEvent(new Event("close"));
  await assert.rejects(pending, /CDP socket closed/);
  assert.equal(cdp.pending.size, 0);
});

test("cleanupResources removes temp root and reports browser profile removal", async () => {
  const tempRoot = tempDir("root");
  const profileDir = tempDir("profile");
  let stopped = 0;
  const state = {
    tempRoot,
    browser: {
      profileDir,
      async close() {
        fs.rmSync(profileDir, { recursive: true, force: true });
        return { profileDir, profileRemoved: true, errors: [] };
      },
    },
    servers: new Set([
      {
        label: "fake-server",
        async stop() {
          stopped += 1;
          return true;
        },
      },
    ]),
  };
  const result = await cleanupResources(state, { keep: false, verbose: false, log: () => {} });
  assert.equal(result.ok, true);
  assert.equal(result.browser.profileRemoved, true);
  assert.equal(result.browser.existsAfter, false);
  assert.equal(result.tempRemoved, true);
  assert.equal(result.tempExistsAfter, false);
  assert.equal(result.serversStopped, 1);
  assert.equal(stopped, 1);
  assert.equal(fs.existsSync(tempRoot), false);
  assert.equal(fs.existsSync(profileDir), false);
});

test("cleanupResources reports failed profile/temp removal instead of claiming success", async () => {
  const tempRoot = tempDir("root-fail");
  const profileDir = tempDir("profile-fail");
  const fakeFs = Object.create(fs);
  fakeFs.rmSync = () => {
    throw new Error("permission denied");
  };
  const state = {
    tempRoot,
    browser: {
      profileDir,
      async close() {
        return { profileDir, profileRemoved: true, errors: [] };
      },
    },
    servers: new Set([
      {
        label: "broken-server",
        async stop() {
          throw new Error("server refused to stop");
        },
      },
    ]),
  };
  try {
    const result = await cleanupResources(state, {
      keep: false,
      verbose: false,
      log: () => {},
      fs: fakeFs,
      sleep: async () => {},
    });
    assert.equal(result.ok, false);
    assert.equal(result.browser.profileRemoved, false);
    assert.equal(result.browser.existsAfter, true);
    assert.equal(result.tempRemoved, false);
    assert.equal(result.tempExistsAfter, true);
    assert.equal(result.serversFailed, 1);
    assert.ok(result.errors.some((message) => message.includes("browser profile still exists")));
    assert.ok(result.errors.some((message) => message.includes("broken-server")));
    assert.ok(result.errors.some((message) => message.includes("temporary root still exists")));
    assert.equal(fs.existsSync(tempRoot), true);
    assert.equal(fs.existsSync(profileDir), true);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    fs.rmSync(profileDir, { recursive: true, force: true });
  }
});

test("cleanupResources keeps the temp root only when requested and logs it", async () => {
  const tempRoot = tempDir("root-keep");
  const logs = [];
  try {
    const result = await cleanupResources(
      { tempRoot, browser: null, servers: new Set() },
      {
        keep: true,
        verbose: true,
        log: (message) => logs.push(message),
      },
    );
    assert.equal(result.ok, true);
    assert.equal(result.kept, true);
    assert.equal(result.tempRemoved, false);
    assert.equal(result.tempExistsAfter, true);
    assert.equal(fs.existsSync(tempRoot), true);
    assert.deepEqual(logs, [`keeping temporary root ${tempRoot}`]);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
