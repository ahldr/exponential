import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./perf_browser.mjs", import.meta.url));

function browserProfileDirs() {
  return new Set(
    fs
      .readdirSync(os.tmpdir())
      .filter((name) => name.startsWith("exp-web-perf-browser-")),
  );
}

function newProfileDirs(before) {
  return [...browserProfileDirs()].filter((name) => !before.has(name));
}

function makeTestDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "exp-web-perf-test-"));
}

function writeExecutable(directory, name, contents) {
  const executable = path.join(directory, name);
  fs.writeFileSync(executable, contents);
  fs.chmodSync(executable, 0o755);
  return executable;
}

function parseProbeOutput(stdout) {
  const line = stdout.trim().split("\n").at(-1);
  return JSON.parse(line);
}

function runProbe(executable, env) {
  return spawnSync(
    process.execPath,
    [SCRIPT, "--url", "http://127.0.0.1:1", "--token", "", "--profile", "shell"],
    {
      encoding: "utf8",
      timeout: 5_000,
      env: {
        ...process.env,
        EXP_BROWSER: executable,
        ...env,
      },
    },
  );
}

function pidGone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === "ESRCH";
  }
}

function sleepSync(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

async function waitFor(predicate, timeoutMs = 2_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return false;
}

test("failed browser executable leaves no profile directory", () => {
  const directory = makeTestDir();
  try {
    const before = browserProfileDirs();
    const browser = writeExecutable(directory, "browser", "#!/bin/sh\nexit 1\n");
    const result = runProbe(browser, {});
    assert.equal(result.status, 1);
    const output = parseProbeOutput(result.stdout);
    assert.equal(output.available, false);
    assert.match(output.reason, /browser exited/);
    assert.deepEqual(newProfileDirs(before), []);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("browser spawn error leaves no profile directory", () => {
  const directory = makeTestDir();
  try {
    const before = browserProfileDirs();
    const browser = writeExecutable(directory, "browser", "#!/nonexistent/interpreter\n");
    const result = runProbe(browser, {});
    assert.equal(result.status, 1);
    const output = parseProbeOutput(result.stdout);
    assert.equal(output.available, false);
    assert.match(output.reason, /browser spawn failed/);
    assert.deepEqual(newProfileDirs(before), []);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("browser startup timeout kills the child and removes its profile", () => {
  const directory = makeTestDir();
  try {
    const before = browserProfileDirs();
    const pidFile = path.join(directory, "browser.pid");
    const browser = writeExecutable(
      directory,
      "browser",
      '#!/bin/sh\necho $$ > "$FAKE_PID_FILE"\nexec sleep 30\n',
    );
    const result = runProbe(browser, {
      FAKE_PID_FILE: pidFile,
      EXP_BROWSER_START_TIMEOUT_MS: "150",
    });
    assert.equal(result.status, 1);
    const output = parseProbeOutput(result.stdout);
    assert.equal(output.available, false);
    assert.match(output.reason, /did not expose a debugging endpoint/);
    assert.deepEqual(newProfileDirs(before), []);
    const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
    const deadline = Date.now() + 2_000;
    while (!pidGone(pid) && Date.now() < deadline) sleepSync(20);
    assert.equal(pidGone(pid), true, "timed out browser process is still alive");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("SIGTERM cleanup kills the browser and removes its profile", async () => {
  const directory = makeTestDir();
  try {
    const before = browserProfileDirs();
    const pidFile = path.join(directory, "browser.pid");
    const browser = writeExecutable(
      directory,
      "browser",
      '#!/bin/sh\necho $$ > "$FAKE_PID_FILE"\nexec sleep 30\n',
    );
    const child = spawn(
      process.execPath,
      [SCRIPT, "--url", "http://127.0.0.1:1", "--token", "", "--profile", "shell"],
      {
        env: {
          ...process.env,
          EXP_BROWSER: browser,
          FAKE_PID_FILE: pidFile,
          EXP_BROWSER_START_TIMEOUT_MS: "10000",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    assert.equal(
      await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8").trim() !== ""),
      true,
      "fake browser did not start",
    );
    const pid = Number(fs.readFileSync(pidFile, "utf8").trim());
    child.kill("SIGTERM");
    const exit = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ timeout: true }), 5_000);
      child.once("exit", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal });
      });
    });
    assert.equal(exit.code, 143);
    assert.deepEqual(newProfileDirs(before), []);
    const deadline = Date.now() + 2_000;
    while (!pidGone(pid) && Date.now() < deadline) sleepSync(20);
    assert.equal(pidGone(pid), true, "browser process survived SIGTERM cleanup");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
