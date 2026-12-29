import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { navigate, startServer } from "./offline_browser.mjs";

const SCRIPT = fileURLToPath(new URL("./offline_browser.mjs", import.meta.url));

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "exp-web-offline-test-"));
}

function writeExecutable(directory, name, contents) {
  const target = path.join(directory, name);
  fs.writeFileSync(target, contents);
  fs.chmodSync(target, 0o755);
  return target;
}

test("offline browser verification reports an explicit unavailable result without Chrome", () => {
  const result = spawnSync(
    process.execPath,
    [SCRIPT, "--chrome", path.join("/nonexistent", "chrome-for-offline-test")],
    { encoding: "utf8", timeout: 5_000 },
  );
  assert.equal(result.status, 77);
  const output = JSON.parse(result.stdout.trim());
  assert.equal(output.available, false);
  assert.match(output.reason, /browser unavailable/i);
  assert.equal(result.stderr, "");
});

test("offline browser verification documents its release command usage", () => {
  const result = spawnSync(process.execPath, [SCRIPT, "--help"], {
    encoding: "utf8",
    timeout: 5_000,
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: node offline_browser\.mjs/);
  assert.match(result.stdout, /--binary PATH/);
  assert.match(result.stdout, /service-unavailable/);
});

test("startup failure output redacts the launch token from stderr/stdout", () => {
  const directory = tempDir();
  try {
    const secret = "startup-secret-Token123+/=";
    const binary = writeExecutable(
      directory,
      "fake-web",
      `#!/bin/sh\nprintf 'Open http://127.0.0.1:9\\n'\nprintf 'Editing: read-only\\n'\nprintf 'Web access token: ${secret}\\n'\nprintf 'simulated failure\\n' >&2\nexit 1\n`,
    );
    const chrome = writeExecutable(
      directory,
      "fake-chrome",
      "#!/bin/sh\necho 'Google Chrome test'\nexit 0\n",
    );
    const result = spawnSync(
      process.execPath,
      [SCRIPT, "--binary", binary, "--chrome", chrome],
      { encoding: "utf8", timeout: 5_000 },
    );
    assert.notEqual(result.status, 0);
    const combined = `${result.stdout}\n${result.stderr}`;
    assert.equal(combined.includes(secret), false, "startup failure leaked the launch token");
    assert.match(combined, /Web access token: \[redacted\]/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("startup timeout output redacts the launch token", async () => {
  const directory = tempDir();
  try {
    const secret = "timeout-secret-Token456+/=";
    const binary = writeExecutable(
      directory,
      "fake-web",
      `#!/bin/sh\nprintf 'Web access token: ${secret}\\n'\nexec sleep 30\n`,
    );
    const fixture = { vault: directory, lock: path.join(directory, "lock") };
    await assert.rejects(
      startServer(binary, fixture, 120),
      (error) => {
        const message = String(error.message);
        assert.equal(message.includes(secret), false, "startup timeout leaked the launch token");
        assert.match(message, /timed out waiting for web example startup/);
        assert.match(message, /Web access token: \[redacted\]/);
        return true;
      },
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("navigation timeout error redacts the launch token URL", async () => {
  const secret = "navigation-secret-Token789+/=";
  const encoded = encodeURIComponent(secret);
  const fakeBrowser = {
    token: secret,
    pageSession: "page",
    client: {
      onEvent() {
        return () => {};
      },
      async send(method) {
        assert.equal(method, "Page.navigate");
        return {};
      },
    },
  };
  await assert.rejects(
    navigate(fakeBrowser, `http://127.0.0.1:9/?token=${encoded}`, 60),
    (error) => {
      const message = String(error.message);
      assert.equal(message.includes(secret), false, "navigation timeout leaked the raw launch token");
      assert.equal(message.includes(encoded), false, "navigation timeout leaked the encoded launch token");
      assert.match(message, /page load http:\/\/127\.0\.0\.1:9\/\?token=(?:\[redacted\]|%5Bredacted%5D)/);
      return true;
    },
  );
});
