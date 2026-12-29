import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "../../..");
const DEFAULT_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CDP_COMMAND_TIMEOUT_MS = 15000;

const A_INITIAL = [
  "#+TITLE: Board café ☕",
  "#+TODO: OPEN WORK | SHIPPED",
  "# keep top comment",
  "* OPEN Alpha",
  ":PROPERTIES:",
  ":ID: alpha",
  ":EXP_RANK: A",
  ":OWNER: keep-me",
  ":END:",
  "Alpha body café ☕ with [[id:beta][link]]",
  "* OPEN Beta",
  ":PROPERTIES:",
  ":ID: beta",
  ":EXP_RANK: B",
  ":END:",
  "# keep middle comment",
  "* OPEN Gamma",
  ":PROPERTIES:",
  ":ID: gamma",
  ":EXP_RANK: C",
  ":END:",
  "* WORK Delta",
  ":PROPERTIES:",
  ":ID: delta",
  ":EXP_RANK: M",
  ":END:",
  "",
].join("\r\n");

const B_INITIAL = [
  "#+TITLE: Other board",
  "#+TODO: OPEN WORK | SHIPPED",
  "* OPEN Echo",
  ":PROPERTIES:",
  ":ID: echo",
  ":EXP_RANK: E",
  ":END:",
  "* WORK Foxtrot",
  ":PROPERTIES:",
  ":ID: foxtrot",
  ":EXP_RANK: N",
  ":END:",
  "",
].join("\n");

const FINAL_BOARD = {
  OPEN: [["foxtrot", "Foxtrot"]],
  WORK: [
    ["delta", "Delta"],
    ["gamma", "Gamma"],
    ["alpha", "Alpha"],
    ["beta", "Beta"],
  ],
  SHIPPED: [["echo", "Echo"]],
};

const UNVERIFIED = [
  "Safari/WebKit 27.3 on macOS: installed on the host but untested because this verification was constrained to isolated headless Chromium CDP with ephemeral profiles.",
  "Firefox/Gecko, other Chromium versions and Linux browsers.",
  "Physical mouse, trackpad, touch/pen pointers, touch long-press timing and native pointer capture outside headless Chrome CDP.",
  "Real IME composition, dead keys and AltGraph input.",
  "VoiceOver/macOS screen-reader announcements and native accessibility APIs.",
  "Native mobile browsers and Android device checks.",
];

function parseArgs(argv) {
  const result = {
    chrome: process.env.CHROME_PATH || DEFAULT_CHROME,
    webBin: process.env.EXP_WEB_BIN || "",
    expBin: process.env.EXP_BIN || "",
    keep: false,
    verbose: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--keep") result.keep = true;
    else if (arg === "--verbose") result.verbose = true;
    else if (arg === "--chrome") result.chrome = argv[++index];
    else if (arg === "--web-bin") result.webBin = argv[++index];
    else if (arg === "--exp-bin") result.expBin = argv[++index];
    else throw new Error(`unknown argument: ${arg}`);
  }
  return result;
}

const isEntryPoint =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === SCRIPT_PATH;
const args = isEntryPoint
  ? parseArgs(process.argv.slice(2))
  : {
      chrome: process.env.CHROME_PATH || DEFAULT_CHROME,
      webBin: process.env.EXP_WEB_BIN || "",
      expBin: process.env.EXP_BIN || "",
      keep: false,
      verbose: false,
    };
const log = (...values) => {
  if (args.verbose) process.stderr.write(`${values.join(" ")}\n`);
};

const active = {
  tempRoot: null,
  browser: null,
  servers: new Set(),
};
let activeCleanupPromise = null;
let handlingSignal = false;

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function assertTrue(condition, message) {
  if (!condition) throw new Error(message);
}

function exactDiff(actualText, expectedText) {
  const actualBytes = Buffer.from(actualText, "utf8");
  const expectedBytes = Buffer.from(expectedText, "utf8");
  let index = 0;
  while (
    index < actualBytes.length &&
    index < expectedBytes.length &&
    actualBytes[index] === expectedBytes[index]
  ) {
    index += 1;
  }
  return `first byte difference at ${index}: actual ${JSON.stringify(
    actualBytes.subarray(index, index + 80).toString("utf8"),
  )} expected ${JSON.stringify(expectedBytes.subarray(index, index + 80).toString("utf8"))}`;
}

function replaceOnce(text, before, after, label) {
  const first = text.indexOf(before);
  assertTrue(first >= 0, `${label}: missing ${JSON.stringify(before)}`);
  assertTrue(
    text.indexOf(before, first + before.length) === -1,
    `${label}: replacement matched more than once`,
  );
  return text.slice(0, first) + after + text.slice(first + before.length);
}

function updateCard(text, options) {
  const { title, id, fromState, toState, fromRank, toRank, eol } = options;
  let next = text;
  if (fromState !== toState) {
    next = replaceOnce(
      next,
      `* ${fromState} ${title}${eol}`,
      `* ${toState} ${title}${eol}`,
      `${id} state`,
    );
  }
  if (fromRank !== toRank) {
    next = replaceOnce(
      next,
      `${eol}:PROPERTIES:${eol}:ID: ${id}${eol}:EXP_RANK: ${fromRank}${eol}`,
      `${eol}:PROPERTIES:${eol}:ID: ${id}${eol}:EXP_RANK: ${toRank}${eol}`,
      `${id} rank`,
    );
  }
  return next;
}

function splitLines(text) {
  return text.match(/[^\n]*\n|[^\n]+$/g) || [];
}

function changedLines(before, after) {
  const beforeLines = splitLines(before);
  const afterLines = splitLines(after);
  assertTrue(
    beforeLines.length === afterLines.length,
    `line count changed from ${beforeLines.length} to ${afterLines.length}`,
  );
  const changes = [];
  for (let index = 0; index < beforeLines.length; index += 1) {
    if (beforeLines[index] !== afterLines[index]) {
      changes.push({ before: beforeLines[index], after: afterLines[index] });
    }
  }
  return changes;
}

function extractIds(text) {
  return Array.from(text.matchAll(/^:ID: ([^\r\n]+)\r?$/gm), (match) => match[1]);
}

function classifyChangedLine(change, label) {
  if (change.before.startsWith(":EXP_RANK: ") && change.after.startsWith(":EXP_RANK: ")) {
    return "rank";
  }
  const beforeHeadline = /^\* ([A-Z][A-Z0-9_-]*) ([^\r\n]*)\r?\n$/.exec(change.before);
  const afterHeadline = /^\* ([A-Z][A-Z0-9_-]*) ([^\r\n]*)\r?\n$/.exec(change.after);
  if (
    beforeHeadline &&
    afterHeadline &&
    beforeHeadline[2] === afterHeadline[2] &&
    beforeHeadline[1] !== afterHeadline[1]
  ) {
    return "keyword";
  }
  throw new Error(
    `${label}: unexpected changed line ${JSON.stringify(change.before)} -> ${JSON.stringify(
      change.after,
    )}`,
  );
}

function displayLine(line) {
  return line.replace(/\r/g, "\\r").replace(/\n/g, "\\n");
}

function verifyFileTransition(options) {
  const { label, path: filePath, before, expected, allowedKinds, otherPath, otherBefore, otherExpected, eol } = options;
  const expectedBytes = Buffer.from(expected, "utf8");
  const actualBytes = fs.readFileSync(filePath);
  assertTrue(
    actualBytes.equals(expectedBytes),
    `${label}: ${path.basename(filePath)} bytes differ (${exactDiff(
      actualBytes.toString("utf8"),
      expected,
    )})`,
  );
  const actualText = actualBytes.toString("utf8");
  const changes = changedLines(before, actualText);
  const kinds = changes.map((change) => classifyChangedLine(change, label));
  assert.deepEqual(
    kinds.slice().sort(),
    allowedKinds.slice().sort(),
    `${label}: changed line kinds`,
  );
  assert.deepEqual(
    extractIds(actualText),
    extractIds(before),
    `${label}: IDs must be preserved in order`,
  );
  const beforeCrlf = (before.match(/\r\n/g) || []).length;
  const actualCrlf = (actualText.match(/\r\n/g) || []).length;
  const beforeLf = (before.match(/\n/g) || []).length;
  const actualLf = (actualText.match(/\n/g) || []).length;
  assertTrue(
    beforeCrlf === actualCrlf && beforeLf === actualLf,
    `${label}: line endings changed`,
  );
  if (eol === "\r\n") {
    assertTrue(!/(?<!\r)\n/.test(actualText), `${label}: bare LF introduced into CRLF file`);
  } else {
    assertTrue(!actualText.includes("\r"), `${label}: CR introduced into LF file`);
  }
  if (otherPath) {
    const otherBytes = fs.readFileSync(otherPath);
    assertTrue(
      otherBytes.equals(Buffer.from(otherExpected, "utf8")),
      `${label}: untouched file ${path.basename(otherPath)} changed`,
    );
  }
  return {
    label,
    file: path.basename(filePath),
    bytes: actualBytes.length,
    sha256: sha256(actualBytes),
    changedLines: changes.map((change) => ({
      kind: classifyChangedLine(change, label),
      before: displayLine(change.before),
      after: displayLine(change.after),
    })),
    idsPreserved: true,
    lineEndingsPreserved: true,
    otherFile: otherPath ? path.basename(otherPath) : null,
    otherFileUnchanged: otherPath ? true : null,
  };
}

function makePrivateDir(directory) {
  fs.mkdirSync(directory, { mode: 0o700 });
  fs.chmodSync(directory, 0o700);
  const mode = fs.statSync(directory).mode & 0o777;
  assert.equal(mode, 0o700, `coordination directory ${directory} mode`);
  return directory;
}

function writeVaultFiles(vault, aText, bText) {
  fs.writeFileSync(path.join(vault, "a.org"), Buffer.from(aText, "utf8"));
  fs.writeFileSync(path.join(vault, "b.org"), Buffer.from(bText, "utf8"));
}

function copyVaultFiles(sourceVault, targetVault) {
  for (const name of ["a.org", "b.org"]) {
    fs.writeFileSync(
      path.join(targetVault, name),
      fs.readFileSync(path.join(sourceVault, name)),
    );
  }
}

async function waitFor(predicate, label, timeoutMs = 10000, intervalMs = 25) {
  const started = Date.now();
  let lastError = null;
  for (;;) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error(
        `timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`,
      );
    }
    await sleep(intervalMs);
  }
}

class CdpConnection {
  constructor(socket, options = {}) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    this.waiters = [];
    this.sessionId = null;
    this.commandTimeoutMs =
      Number(options.commandTimeoutMs) > 0
        ? Number(options.commandTimeoutMs)
        : CDP_COMMAND_TIMEOUT_MS;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) {
          pending.reject(
            new Error(`${pending.method}: ${message.error.message || "CDP error"}`),
          );
        } else {
          pending.resolve(message.result || {});
        }
        return;
      }
      if (message.method) {
        for (const listener of this.listeners.slice()) {
          listener(message.method, message.params || {}, message.sessionId || null);
        }
        for (let index = this.waiters.length - 1; index >= 0; index -= 1) {
          const waiter = this.waiters[index];
          if (waiter.method === message.method) {
            this.waiters.splice(index, 1);
            clearTimeout(waiter.timer);
            waiter.resolve(message.params || {});
          }
        }
      }
    });
    socket.addEventListener("close", () => {
      for (const pending of this.pending.values()) {
        pending.reject(new Error("CDP socket closed"));
      }
      this.pending.clear();
    });
  }

  onEvent(listener) {
    this.listeners.push(listener);
    return () => {
      const index = this.listeners.indexOf(listener);
      if (index >= 0) this.listeners.splice(index, 1);
    };
  }

  waitForEvent(method, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      const waiter = {
        method,
        resolve,
        timer: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index >= 0) this.waiters.splice(index, 1);
          reject(new Error(`timed out waiting for CDP event ${method}`));
        }, timeoutMs),
      };
      this.waiters.push(waiter);
    });
  }

  send(method, params = {}, useSession = true) {
    const id = this.nextId;
    this.nextId += 1;
    const message = { id, method, params };
    if (useSession && this.sessionId) message.sessionId = this.sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(
          new Error(
            `CDP command ${method} timed out after ${this.commandTimeoutMs} ms`,
          ),
        );
      }, this.commandTimeoutMs);
      this.pending.set(id, {
        method,
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        this.socket.send(JSON.stringify(message));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error(`CDP send failed for ${method}: ${error.message}`));
      }
    });
  }
}

async function terminateChild(child, label) {
  if (!child) return true;
  if (child.exitCode !== null || child.signalCode !== null) return true;
  if (!child.pid) return true;
  const exited = new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("exit", resolve);
  });
  let signaled = false;
  try {
    process.kill(-child.pid, "SIGTERM");
    signaled = true;
  } catch {
    try {
      child.kill("SIGTERM");
      signaled = true;
    } catch {
      // The child is already gone.
    }
  }
  if (!signaled) {
    return child.exitCode !== null || child.signalCode !== null;
  }
  const settled = await Promise.race([
    exited.then(() => true),
    sleep(2000).then(() => false),
  ]);
  if (!settled) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    }
    await Promise.race([exited, sleep(1000)]);
  }
  const stopped = child.exitCode !== null || child.signalCode !== null;
  if (!stopped) log(`${label} did not report exit after kill`);
  return stopped;
}

async function startServer(options) {
  const { label, vault, coord, webBin } = options;
  const serverArgs = ["--vault", vault];
  if (coord) serverArgs.push("--lock-dir", coord);
  const command = webBin || "cargo";
  const commandArgs = webBin
    ? serverArgs
    : [
        "run",
        "--release",
        "--locked",
        "-p",
        "exponential-daemon",
        "--example",
        "web",
        "--",
        ...serverArgs,
      ];
  const child = spawn(command, commandArgs, {
    cwd: REPO_ROOT,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: process.env,
  });
  let stdout = "";
  let stderr = "";
  const handle = {
    label,
    baseUrl: null,
    token: null,
    editingLine: null,
    command: webBin
      ? `${command} ${commandArgs.join(" ")}`
      : `cargo ${commandArgs.join(" ")}`,
    child,
    stopped: false,
    stdout: () => stdout,
    stderr: () => stderr,
    async stop() {
      if (handle.stopped) return true;
      const stopped = await terminateChild(child, label);
      if (!stopped) throw new Error(`${label} server did not terminate`);
      handle.stopped = true;
      active.servers.delete(handle);
      return true;
    },
  };
  active.servers.add(handle);
  let readyResolve;
  let readyReject;
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  let resolved = false;
  let baseUrl = null;
  let token = null;
  let editingLine = null;
  let timer = null;
  timer = setTimeout(() => {
    if (!resolved) {
      resolved = true;
      clearTimeout(timer);
      readyReject(
        new Error(
          `${label} server did not print URL and token within 300s: ${stderr.slice(-1000)}`,
        ),
      );
    }
  }, 300000);
  child.on("error", (error) => {
    if (!resolved) {
      resolved = true;
      clearTimeout(timer);
      readyReject(new Error(`${label} server spawn failed: ${error.message}`));
    }
  });
  child.on("exit", (code, signal) => {
    if (!resolved) {
      resolved = true;
      clearTimeout(timer);
      readyReject(
        new Error(
          `${label} server exited before ready (${code ?? signal}): ${stderr.slice(-2000)}`,
        ),
      );
    }
  });
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
    const lines = stdout.split(/\r?\n/);
    stdout = lines.pop() || "";
    for (const line of lines) {
      if (line.startsWith("Open ")) baseUrl = line.slice("Open ".length).trim();
      else if (line.startsWith("Web access token: ")) {
        token = line.slice("Web access token: ".length).trim();
      } else if (line.startsWith("Editing: ")) {
        editingLine = line.slice("Editing: ".length).trim();
      }
      if (!resolved && baseUrl && token) {
        resolved = true;
        clearTimeout(timer);
        readyResolve({
          label,
          baseUrl,
          token,
          editingLine,
        });
      }
    }
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
    if (stderr.length > 20000) stderr = stderr.slice(-10000);
  });
  try {
    const info = await ready;
    handle.baseUrl = info.baseUrl;
    handle.token = info.token;
    handle.editingLine = info.editingLine;
    return handle;
  } catch (error) {
    clearTimeout(timer);
    try {
      await handle.stop();
    } catch (cleanupError) {
      error.message = `${error.message}; ${cleanupError.message}`;
    }
    throw error;
  }
}

async function launchBrowser() {
  assertTrue(
    fs.existsSync(args.chrome) && fs.statSync(args.chrome).isFile(),
    `Chrome executable not found: ${args.chrome}`,
  );
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "exp-board-chrome-"));
  let child = null;
  let socket = null;
  let cdp = null;
  let closingPromise = null;
  const handle = {
    profileDir,
    context: null,
    async close() {
      if (closingPromise) return closingPromise;
      closingPromise = (async () => {
        const errors = [];
        if (cdp) {
          try {
            await Promise.race([
              cdp.send("Browser.close", {}, false),
              sleep(1500),
            ]);
          } catch {
            // Socket/process shutdown is checked below.
          }
        }
        if (socket) {
          try {
            socket.close();
          } catch {
            // The socket may already be closing.
          }
        }
        if (child) {
          const stopped = await terminateChild(child, "chrome");
          if (!stopped) errors.push("chrome process did not terminate");
        }
        let removed = false;
        let lastError = null;
        for (let attempt = 0; attempt < 10; attempt += 1) {
          try {
            fs.rmSync(profileDir, {
              recursive: true,
              force: true,
              maxRetries: 5,
              retryDelay: 100,
            });
          } catch (error) {
            lastError = error;
          }
          if (!fs.existsSync(profileDir)) {
            removed = true;
            break;
          }
          await sleep(100);
        }
        if (!removed) {
          errors.push(
            `profile directory still exists: ${profileDir}${lastError ? ` (${lastError.message})` : ""}`,
          );
        }
        if (active.browser === handle) active.browser = null;
        return { profileDir, profileRemoved: removed, errors };
      })();
      return closingPromise;
    },
  };
  active.browser = handle;
  try {
    fs.chmodSync(profileDir, 0o700);
    child = spawn(
      args.chrome,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--hide-scrollbars",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--disable-extensions",
        "--disable-default-apps",
        "--metrics-recording-only",
        "--mute-audio",
        "--force-color-profile=srgb",
        "--remote-debugging-port=0",
        `--user-data-dir=${profileDir}`,
        "about:blank",
      ],
      { detached: true, stdio: ["ignore", "ignore", "pipe"], env: process.env },
    );
    handle.child = child;
    let stderr = "";
    let websocketUrl = null;
    websocketUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(`Chrome did not expose a DevTools endpoint: ${stderr.slice(-2000)}`),
        );
      }, 20000);
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
        if (match && websocketUrl === null) {
          websocketUrl = match[1];
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(new Error(`Chrome spawn failed: ${error.message}`));
      });
      child.on("exit", (code, signal) => {
        clearTimeout(timer);
        reject(
          new Error(
            `Chrome exited before DevTools was ready (${code ?? signal}): ${stderr.slice(-1000)}`,
          ),
        );
      });
    });
    socket = new WebSocket(websocketUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    cdp = new CdpConnection(socket);
    const version = await cdp.send("Browser.getVersion", {}, false);
    const created = await cdp.send("Target.createTarget", { url: "about:blank" }, false);
    const attached = await cdp.send(
      "Target.attachToTarget",
      { targetId: created.targetId, flatten: true },
      false,
    );
    cdp.sessionId = attached.sessionId;
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable", { maxPostDataSize: 262144 });
    await cdp.send("Log.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
      screenWidth: 1440,
      screenHeight: 900,
    });
    const requests = [];
    const rpcLog = [];
    const consoleErrors = [];
    const pageExceptions = [];
    const context = {
      baseUrl: null,
      token: null,
      session: cdp,
      profileDir,
      version,
      requestUrls: requests,
      rpcLog,
      consoleErrors,
      pageExceptions,
    };
    cdp.onEvent((method, params) => {
      if (method === "Runtime.exceptionThrown") {
        const details = params.exceptionDetails || {};
        pageExceptions.push(
          details.exception?.description || details.text || "uncaught page exception",
        );
      } else if (method === "Log.entryAdded") {
        const entry = params.entry || {};
        if (entry.level === "error") {
          consoleErrors.push(`${entry.text || "browser log error"} ${entry.url || ""}`.trim());
        }
      } else if (method === "Runtime.consoleAPICalled" && params.type === "error") {
        consoleErrors.push(
          (params.args || [])
            .map((item) => item.value ?? item.description ?? "")
            .join(" "),
        );
      } else if (method === "Network.requestWillBeSent") {
        const request = params.request || {};
        const url = String(request.url || "");
        requests.push(url);
        if (url.endsWith("/api") && request.method === "POST") {
          const entry = {
            requestId: params.requestId,
            at: Date.now(),
            method: null,
            params: null,
            pending: false,
          };
          rpcLog.push(entry);
          const applyBody = (text) => {
            try {
              const body = JSON.parse(text);
              entry.method = body.method || null;
              entry.params = body.params || null;
            } catch {
              entry.pending = false;
            }
            entry.pending = false;
          };
          if (typeof request.postData === "string") {
            applyBody(request.postData);
          } else if (request.hasPostData) {
            entry.pending = true;
            cdp
              .send("Network.getRequestPostData", { requestId: params.requestId })
              .then((result) => applyBody(result.postData || ""))
              .catch(() => {
                entry.pending = false;
              });
          } else {
            entry.pending = false;
          }
        }
      }
    });
    handle.context = context;
    return handle;
  } catch (error) {
    const cleanup = await handle.close();
    if (cleanup.errors.length > 0) {
      error.message = `${error.message}; browser cleanup errors: ${cleanup.errors.join("; ")}`;
    }
    throw error;
  }
}

function isLoopbackUrl(raw) {
  try {
    const url = new URL(raw);
    if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return true;
    return ["127.0.0.1", "::1", "[::1]", "localhost"].includes(url.hostname);
  } catch {
    return true;
  }
}

function isMutationRpc(method) {
  if (!method) return false;
  if (
    [
      "command.preview",
      "batch.apply",
      "mutations.retry_scope",
      "history.undo",
      "history.redo",
    ].includes(method)
  ) {
    return true;
  }
  return (
    /^node\.(set_|edit_|create$|delete|duplicate|promote|demote|reorder|complete$|reopen$|archive$|unarchive$|toggle_checklist)/.test(
      method,
    ) ||
    method.startsWith("inbox.") ||
    method.startsWith("history.")
  );
}

function isWriteRpc(method) {
  if (!method) return false;
  return isMutationRpc(method) && !["command.preview", "mutations.retry_scope"].includes(method);
}

class PageDriver {
  constructor(context) {
    this.context = context;
    this.context.session.onEvent((method, params) => {
      if (method === "Network.responseReceived") {
        const index = this.context.rpcLog.findIndex(
          (entry) => entry.requestId === params.requestId,
        );
        if (index >= 0) {
          this.context.rpcLog[index].status = params.response?.status ?? null;
        }
      }
    });
  }

  get cdp() {
    return this.context.session;
  }

  async evaluate(expression, options = {}) {
    const result = await this.cdp.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: Boolean(options.awaitPromise),
    });
    if (result.exceptionDetails) {
      throw new Error(
        `page evaluation failed: ${
          result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text ||
          "unknown error"
        }`,
      );
    }
    return result.result ? result.result.value : undefined;
  }

  async waitFor(expression, label, timeoutMs = 10000) {
    return waitFor(
      () => this.evaluate(expression),
      label,
      timeoutMs,
    );
  }

  async waitForRpcIdle() {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if (!this.context.rpcLog.some((entry) => entry.pending)) break;
      await sleep(10);
    }
  }

  async navigate(url) {
    const loaded = this.cdp.waitForEvent("Page.loadEventFired", 15000);
    const result = await this.cdp.send("Page.navigate", { url });
    if (result.errorText) throw new Error(`navigation failed for ${url}: ${result.errorText}`);
    await loaded;
    await this.waitFor(
      "document.readyState === 'complete' && Boolean(document.getElementById('token'))",
      "shell document",
    );
  }

  async pointForExpression(expression, label) {
    const rect = await this.evaluate(
      `(() => {
        const element = ${expression};
        if (!element) return null;
        const box = element.getBoundingClientRect();
        if (!box || box.width <= 0 || box.height <= 0) return null;
        return {
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
          cx: box.x + box.width / 2,
          cy: box.y + box.height / 2,
        };
      })()`,
    );
    if (!rect) throw new Error(`missing visible element for ${label}`);
    return rect;
  }

  async mouseClick(x, y) {
    await this.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x,
      y,
      pointerType: "mouse",
    });
    await this.cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      buttons: 1,
      clickCount: 1,
      pointerType: "mouse",
    });
    await this.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      buttons: 0,
      clickCount: 1,
      pointerType: "mouse",
    });
  }

  async clickExpression(expression, label) {
    const rect = await this.pointForExpression(expression, label);
    await this.mouseClick(rect.cx, rect.cy);
    return rect;
  }

  async clickSelector(selector, label = selector) {
    return this.clickExpression(
      `document.querySelector(${JSON.stringify(selector)})`,
      label,
    );
  }

  async insertText(text) {
    await this.cdp.send("Input.insertText", { text });
  }

  async keyDown(key, code, modifiers = 0, options = {}) {
    await this.cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code,
      modifiers,
      windowsVirtualKeyCode: options.virtualKeyCode,
      nativeVirtualKeyCode: options.virtualKeyCode,
      text: options.text,
      unmodifiedText: options.unmodifiedText,
    });
  }

  async keyUp(key, code, modifiers = 0, options = {}) {
    await this.cdp.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      modifiers,
      windowsVirtualKeyCode: options.virtualKeyCode,
      nativeVirtualKeyCode: options.virtualKeyCode,
    });
  }

  async pressKey(key, code, modifiers = 0, options = {}) {
    await this.keyDown(key, code, modifiers, options);
    await this.keyUp(key, code, modifiers, options);
  }

  async pressShiftLetter(letter) {
    const upper = letter.toUpperCase();
    await this.pressKey(upper, `Key${upper}`, 8, {
      virtualKeyCode: upper.charCodeAt(0),
    });
  }

  async pressKeyWithMeta(key, code, shift = false) {
    const modifiers = 4 | (shift ? 8 : 0);
    await this.pressKey(shift ? key.toUpperCase() : key, code, modifiers, {
      virtualKeyCode: code.charCodeAt(3),
    });
  }

  async connectBoard(baseUrl, token, options = {}) {
    const pathName = options.path || "/board";
    this.context.baseUrl = baseUrl;
    this.context.token = token;
    await this.navigate(`${baseUrl}${pathName}`);
    const tokenRect = await this.pointForExpression(
      "document.getElementById('token')",
      "token input",
    );
    await this.mouseClick(tokenRect.cx, tokenRect.cy);
    await this.insertText(token);
    const filledLength = await this.evaluate("document.getElementById('token').value.length");
    assert.equal(filledLength, token.length, "token field length");
    const connectRect = await this.pointForExpression(
      "document.getElementById('connect')",
      "connect button",
    );
    await this.mouseClick(connectRect.cx, connectRect.cy);
    await this.waitFor(
      `(() => {
        const status = document.getElementById('status');
        const input = document.getElementById('token');
        const gate = document.getElementById('connection-gate');
        return Boolean(
          status &&
          /^Connected(?:\\b|$)/.test(status.textContent.trim()) &&
          gate && gate.hidden &&
          input && input.value.length > 0
        );
      })()`,
      "empty connected state",
    );
    await this.waitFor(
      "document.querySelectorAll('.exp-board-column').length >= 3 && document.querySelectorAll('.exp-board-column .exp-card-wrap').length >= 1",
      "board columns",
    );
    const url = await this.evaluate("location.pathname + location.search + location.hash");
    assertTrue(!url.includes(token), "token leaked into page URL");
    return {
      url,
      status: (await this.evaluate("document.getElementById('status').textContent.trim()")),
      vaultLabel: (await this.evaluate(
        "document.getElementById('vault-label').textContent.trim()",
      )),
      viewTitle: (await this.evaluate("document.getElementById('view-title').textContent.trim()")),
    };
  }

  async boardColumns() {
    return this.evaluate(`(() => Array.from(document.querySelectorAll('.exp-board-column')).map((column) => ({
      label: column.getAttribute('data-board-column'),
      count: column.querySelector('.exp-board-column-count')?.textContent?.trim() || null,
      dropTarget: column.getAttribute('data-drop-target'),
      dropInsertionIndex: column.getAttribute('data-drop-insertion-index'),
      cards: Array.from(column.querySelectorAll('.exp-card-wrap')).map((wrap) => {
        const card = wrap.querySelector('.exp-board-card');
        return {
          id: wrap.getAttribute('data-id'),
          title: (wrap.querySelector('.exp-card-title')?.textContent || '').trim(),
          nodeKey: card?.getAttribute('data-drag-node-key') || null,
          draggable: card?.getAttribute('data-draggable') || null,
          dragging: wrap.getAttribute('data-dragging') || null,
          slotHeight: wrap.getAttribute('data-slot-height') || null,
          pending: wrap.getAttribute('data-pending') || null,
          state: card?.getAttribute('data-state') || null,
        };
      }),
      indicator: (() => {
        const el = column.querySelector('.exp-drop-indicator');
        if (!el) return null;
        return {
          hidden: el.hidden,
          column: el.getAttribute('data-drop-column'),
          insertionIndex: el.getAttribute('data-insertion-index'),
        };
      })(),
    }))()`);
  }

  async assertBoard(expected, label) {
    const columns = await this.waitFor(
      `(() => {
        const columns = Array.from(document.querySelectorAll('.exp-board-column'));
        if (columns.length < 3) return null;
        const snapshot = columns.map((column) => ({
          label: column.getAttribute('data-board-column'),
          cards: Array.from(column.querySelectorAll('.exp-card-wrap')).map((wrap) => [
            wrap.getAttribute('data-id'),
            (wrap.querySelector('.exp-card-title')?.textContent || '').trim(),
          ]),
        }));
        const labels = snapshot.map((column) => column.label);
        if (labels.join('|') !== ${JSON.stringify(Object.keys(expected).join("|"))}) return null;
        const matches = snapshot.every((column) =>
          JSON.stringify(column.cards) === JSON.stringify(${JSON.stringify(expected)}[column.label])
        );
        return matches ? snapshot : null;
      })()`,
      `${label} board state`,
    );
    return columns;
  }

  async cardRect(id) {
    return this.pointForExpression(
      `document.querySelector('.exp-card-wrap[data-id=${JSON.stringify(id)}] .exp-board-card')`,
      `card ${id}`,
    );
  }

  async cardWrapperState(id) {
    return this.evaluate(`(() => {
      const wrap = document.querySelector('.exp-card-wrap[data-id=${JSON.stringify(id)}]');
      if (!wrap) return null;
      const card = wrap.querySelector('.exp-board-card');
      const column = wrap.closest('.exp-board-column');
      const box = (card || wrap).getBoundingClientRect();
      return {
        id: wrap.getAttribute('data-id'),
        column: column?.getAttribute('data-board-column') || null,
        dragging: wrap.getAttribute('data-dragging') || null,
        slotHeight: wrap.getAttribute('data-slot-height') || null,
        pending: wrap.getAttribute('data-pending') || null,
        draggable: card?.getAttribute('data-draggable') || null,
        state: card?.getAttribute('data-state') || null,
        rect: { x: box.x, y: box.y, width: box.width, height: box.height },
      };
    })()`);
  }

  async activeCard() {
    return this.evaluate(`(() => {
      const active = document.activeElement;
      if (!active) return null;
      const wrap = active.closest('.exp-card-wrap');
      return wrap
        ? {
            id: wrap.getAttribute('data-id'),
            column: wrap.closest('.exp-board-column')?.getAttribute('data-board-column') || null,
            className: active.className,
          }
        : null;
    })()`);
  }

  async selectCard(id) {
    const rect = await this.cardRect(id);
    await this.mouseClick(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await this.waitFor(`(() => {
      const active = document.activeElement;
      const wrap = active && active.closest ? active.closest('.exp-card-wrap') : null;
      return Boolean(wrap && wrap.getAttribute('data-id') === ${JSON.stringify(id)});
    })()`, `card ${id} selected`);
    const state = await this.cardWrapperState(id);
    assert.equal(state.state, "peek-current", `card ${id} active state`);
    return this.activeCard();
  }

  async rpcMarker() {
    await this.waitForRpcIdle();
    return this.context.rpcLog.length;
  }

  async rpcsSince(marker) {
    await this.waitForRpcIdle();
    return this.context.rpcLog.slice(marker).map((entry) => ({
      method: entry.method,
      params: entry.params,
      status: entry.status ?? null,
    }));
  }

  async announcerText() {
    return this.evaluate("document.getElementById('announcer')?.textContent?.trim() || ''");
  }

  async bannerState() {
    return this.evaluate(`(() => {
      const read = (id) => {
        const el = document.getElementById(id);
        return el ? { hidden: Boolean(el.hidden), text: (el.textContent || '').trim() } : null;
      };
      return {
        stale: read('stale'),
        lifecycle: read('lifecycle-feedback'),
        history: read('history-feedback'),
        status: (document.getElementById('status')?.textContent || '').trim(),
      };
    })()`);
  }

  async waitForStaleRefresh(label) {
    return this.waitFor(`(() => {
      const stale = document.getElementById('stale');
      const lifecycle = document.getElementById('lifecycle-feedback');
      const cancel = document.querySelector('.exp-card-wrap[data-pending="true"]');
      const messages = [
        stale && !stale.hidden ? stale.textContent.trim() : '',
        lifecycle && !lifecycle.hidden ? lifecycle.textContent.trim() : '',
      ].join(' | ');
      if (cancel) return null;
      return /(refused|changed|stale|reload)/i.test(messages) ? messages : null;
    })()`, `${label} stale refusal`);
  }

  async waitForMoveConfirmed(cardId, label) {
    await this.waitFor(`(() => {
      const pending = document.querySelector('.exp-card-wrap[data-pending="true"]');
      const card = document.querySelector('.exp-card-wrap[data-id=${JSON.stringify(cardId)}]');
      return Boolean(!pending && card && card.getAttribute('data-pending') === 'false');
    })()`, `${label} move settled`);
  }
}

async function connectAndAssertPage(page, baseUrl, token, expectedVaultLabelPart) {
  const info = await page.connectBoard(baseUrl, token);
  assert.match(info.status, /^Connected/, "status connected");
  assert.match(info.vaultLabel, expectedVaultLabelPart, "vault label");
  assert.equal(info.url, "/board", "board route");
  return info;
}

function runExp(expBin, commandArgs) {
  let command = expBin;
  let commandLine = [expBin, ...commandArgs];
  if (!command) {
    const built = path.join(REPO_ROOT, "target", "release", "exp");
    if (fs.existsSync(built) && fs.statSync(built).isFile()) {
      command = built;
      commandLine = [built, ...commandArgs];
    } else {
      command = "cargo";
      commandLine = ["run", "--release", "--locked", "--bin", "exp", "--", ...commandArgs];
    }
  }
  const result = spawnSync(command, commandLine.slice(1), {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw new Error(`cannot run exp ${commandArgs.join(" ")}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(
      `exp ${commandArgs.join(" ")} exited ${result.status}: ${result.stderr || result.stdout}`,
    );
  }
  const trimmed = String(result.stdout || "").trim();
  let envelope;
  try {
    envelope = JSON.parse(trimmed);
  } catch (error) {
    throw new Error(`exp ${commandArgs.join(" ")} returned non-JSON output: ${trimmed.slice(0, 500)}`);
  }
  assert.equal(envelope.ok, true, `exp ${commandArgs.join(" ")} envelope ok`);
  return envelope;
}

async function callRpc(baseUrl, token, method, params) {
  const response = await fetch(`${baseUrl}/api`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      Origin: baseUrl,
    },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
  });
  assert.equal(response.status, 200, `${method} HTTP status`);
  const payload = await response.json();
  if (payload.error) {
    throw new Error(`${method}: ${payload.error.code} ${payload.error.message}`);
  }
  return payload.result;
}

function removeIndexFiles(indexPath) {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    fs.rmSync(`${indexPath}${suffix}`, { force: true });
  }
}

async function cleanupResources(state, options = {}) {
  const keep = options.keep !== undefined ? Boolean(options.keep) : args.keep;
  const verbose = options.verbose !== undefined ? Boolean(options.verbose) : args.verbose;
  const logger = typeof options.log === "function" ? options.log : log;
  const fsImpl = options.fs || fs;
  const sleepImpl = options.sleep || sleep;
  const result = {
    ok: true,
    errors: [],
    browser: null,
    serversStopped: 0,
    serversFailed: 0,
    tempRoot: state.tempRoot || null,
    tempRemoved: null,
    tempExistsAfter: null,
    kept: false,
  };
  if (state.browser) {
    const browser = state.browser;
    let closeResult = null;
    try {
      closeResult = await browser.close();
    } catch (error) {
      result.errors.push(`browser cleanup failed: ${error.message}`);
    }
    if (closeResult) {
      const existsAfter = closeResult.profileDir
        ? fsImpl.existsSync(closeResult.profileDir)
        : false;
      const profileRemoved = Boolean(closeResult.profileRemoved) && !existsAfter;
      const errors = Array.isArray(closeResult.errors) ? closeResult.errors.slice() : [];
      if (!profileRemoved) {
        errors.push(`browser profile still exists: ${closeResult.profileDir || "unknown"}`);
      }
      for (const error of errors) result.errors.push(`browser: ${error}`);
      result.browser = {
        profileDir: closeResult.profileDir || null,
        profileRemoved,
        existsAfter,
        errors,
      };
    } else {
      result.errors.push("browser cleanup did not return a result");
      result.browser = {
        profileDir: browser.profileDir || null,
        profileRemoved: false,
        existsAfter: browser.profileDir ? fsImpl.existsSync(browser.profileDir) : null,
        errors: ["browser cleanup failed"],
      };
    }
    state.browser = null;
  }
  for (const server of Array.from(state.servers || [])) {
    try {
      const stopped = await server.stop();
      if (!stopped) throw new Error("server did not stop");
      result.serversStopped += 1;
    } catch (error) {
      result.serversFailed += 1;
      result.errors.push(`${server.label || "server"}: ${error.message}`);
    } finally {
      if (state.servers) state.servers.delete(server);
    }
  }
  if (state.tempRoot) {
    result.tempRoot = state.tempRoot;
    if (keep) {
      result.kept = true;
      result.tempRemoved = false;
      result.tempExistsAfter = fsImpl.existsSync(state.tempRoot);
      if (verbose) logger(`keeping temporary root ${state.tempRoot}`);
    } else {
      let lastError = null;
      for (let attempt = 0; attempt < 10; attempt += 1) {
        try {
          fsImpl.rmSync(state.tempRoot, {
            recursive: true,
            force: true,
            maxRetries: 5,
            retryDelay: 100,
          });
        } catch (error) {
          lastError = error;
        }
        if (!fsImpl.existsSync(state.tempRoot)) break;
        await sleepImpl(100);
      }
      const existsAfter = fsImpl.existsSync(state.tempRoot);
      result.tempRemoved = !existsAfter;
      result.tempExistsAfter = existsAfter;
      if (existsAfter) {
        result.errors.push(
          `temporary root still exists: ${state.tempRoot}${lastError ? ` (${lastError.message})` : ""}`,
        );
      }
    }
  }
  result.ok = result.errors.length === 0;
  return result;
}

function cleanupActive() {
  if (!activeCleanupPromise) {
    activeCleanupPromise = cleanupResources(active, {
      keep: args.keep,
      verbose: args.verbose,
      log,
    });
  }
  return activeCleanupPromise;
}

async function handleSignal(signal) {
  const exitCode = signal === "SIGTERM" ? 143 : 130;
  if (handlingSignal) process.exit(exitCode);
  handlingSignal = true;
  try {
    const cleanup = await cleanupActive();
    if (!cleanup.ok) {
      process.stderr.write(`cleanup failed: ${cleanup.errors.join("; ")}\n`);
    }
  } catch (error) {
    process.stderr.write(`cleanup failed: ${error.message}\n`);
  } finally {
    process.exit(exitCode);
  }
}

async function main() {
  const report = {
    ok: true,
    task: "VIEW-7",
    date: new Date().toISOString(),
    platform: process.platform,
    unverified: UNVERIFIED,
    fixture: {},
    checks: [],
    evidence: {},
  };
  let failure = null;
  try {
    if (process.platform !== "darwin") {
      throw new Error("board_browser.mjs is the macOS served-release board verification");
    }
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "exp-web-board-verify-"));
    active.tempRoot = tempRoot;
    fs.chmodSync(tempRoot, 0o700);
    const vault = makePrivateDir(path.join(tempRoot, "vault"));
    const coord = makePrivateDir(path.join(tempRoot, "coord"));
    const indexPath = path.join(tempRoot, "disposable.sqlite");
    writeVaultFiles(vault, A_INITIAL, B_INITIAL);
    const addServer = async (options) => {
      const server = await startServer(options);
      report.evidence[`server_${options.label}`] = {
        command: server.command,
        editingLine: server.editingLine,
        vault: options.vault,
        coord: options.coord || null,
        coordMode: options.coord ? `0${(fs.statSync(options.coord).mode & 0o777).toString(8)}` : null,
      };
      return server;
    };
    assertTrue(
      (fs.statSync(coord).mode & 0o777) === 0o700,
      "coordination directory must be private 0700",
    );
    const initialIndex = runExp(args.expBin, [
      "index",
      "rebuild",
      "--vault",
      vault,
      "--index",
      indexPath,
      "--json",
    ]);
    report.fixture.initialIndex = {
      files: initialIndex.data.files,
      nodes: initialIndex.data.nodes,
      created: fs.existsSync(indexPath),
    };
    assert.equal(initialIndex.data.files, 2, "initial index files");
    assertTrue(fs.existsSync(indexPath), "initial disposable index created");

    const browser = await launchBrowser();
    const page = new PageDriver(browser.context);
    report.browser = {
      executable: args.chrome,
      product: browser.context.version.product,
      revision: browser.context.version.revision,
      userAgent: browser.context.version.userAgent,
      headless: true,
      ephemeralProfile: true,
      cdp: "Input.dispatchKeyEvent/Input.dispatchMouseEvent",
    };

    let aExpected = A_INITIAL;
    let bExpected = B_INITIAL;
    const mainServer = await addServer({
      label: "editing_main",
      vault,
      coord,
      webBin: args.webBin,
    });
    assert.match(mainServer.editingLine || "", /enabled/, "editing server enables mutations");
    assertTrue(mainServer.baseUrl.startsWith("http://127.0.0.1:"), "loopback server URL");
    const initialConnect = await connectAndAssertPage(
      page,
      mainServer.baseUrl,
      mainServer.token,
      /board moves/,
    );
    report.evidence.initialConnect = initialConnect;
    await page.assertBoard(
      {
        OPEN: [
          ["alpha", "Alpha"],
          ["beta", "Beta"],
          ["gamma", "Gamma"],
          ["echo", "Echo"],
        ],
        WORK: [
          ["delta", "Delta"],
          ["foxtrot", "Foxtrot"],
        ],
        SHIPPED: [],
      },
      "initial",
    );
    const initialDraggable = await page.evaluate(
      "Array.from(document.querySelectorAll('.exp-board-card')).map((card) => card.getAttribute('data-draggable'))",
    );
    assertTrue(
      initialDraggable.length === 6 && initialDraggable.every((value) => value === "true"),
      "editing board cards expose data-draggable=true",
    );
    assertTrue(
      fs.readFileSync(path.join(vault, "a.org")).equals(Buffer.from(A_INITIAL, "utf8")),
      "initial connect changed a.org bytes",
    );
    assertTrue(
      fs.readFileSync(path.join(vault, "b.org")).equals(Buffer.from(B_INITIAL, "utf8")),
      "initial connect changed b.org bytes",
    );

    const aBefore1 = aExpected;
    const bBefore1 = bExpected;
    await page.selectCard("alpha");
    let marker = await page.rpcMarker();
    await page.pressShiftLetter("l");
    aExpected = updateCard(aExpected, {
      title: "Alpha",
      id: "alpha",
      fromState: "OPEN",
      toState: "WORK",
      fromRank: "A",
      toRank: "O",
      eol: "\r\n",
    });
    await page.waitForMoveConfirmed("alpha", "keyboard Shift+L");
    const after1Board = await page.assertBoard(
      {
        OPEN: [
          ["beta", "Beta"],
          ["gamma", "Gamma"],
          ["echo", "Echo"],
        ],
        WORK: [
          ["delta", "Delta"],
          ["foxtrot", "Foxtrot"],
          ["alpha", "Alpha"],
        ],
        SHIPPED: [],
      },
      "keyboard Shift+L",
    );
    const step1 = verifyFileTransition({
      label: "keyboard Shift+L",
      path: path.join(vault, "a.org"),
      before: aBefore1,
      expected: aExpected,
      allowedKinds: ["keyword", "rank"],
      otherPath: path.join(vault, "b.org"),
      otherBefore: bBefore1,
      otherExpected: bExpected,
      eol: "\r\n",
    });
    const step1Rpcs = await page.rpcsSince(marker);
    const step1Active = await page.activeCard();
    const step1Banner = await page.bannerState();
    assert.deepEqual(step1Active?.id, "alpha", "Shift+L focus follows card");
    assert.equal(step1Active?.column, "WORK", "Shift+L focus target column");
    assert.match(
      step1Banner.lifecycle?.text || "",
      /Moved .*Alpha.* to WORK/,
      "Shift+L confirmation banner",
    );
    report.checks.push({
      name: "keyboard_shift_l_state_and_rank",
      ...step1,
      board: after1Board,
      activeCard: step1Active,
      rpcs: step1Rpcs.map((entry) => entry.method),
      banner: step1Banner,
    });

    const aBefore2 = aExpected;
    marker = await page.rpcMarker();
    await page.pressShiftLetter("k");
    aExpected = updateCard(aExpected, {
      title: "Alpha",
      id: "alpha",
      fromState: "WORK",
      toState: "WORK",
      fromRank: "O",
      toRank: "MV",
      eol: "\r\n",
    });
    await page.waitForMoveConfirmed("alpha", "keyboard Shift+K");
    const after2Board = await page.assertBoard(
      {
        OPEN: [
          ["beta", "Beta"],
          ["gamma", "Gamma"],
          ["echo", "Echo"],
        ],
        WORK: [
          ["delta", "Delta"],
          ["alpha", "Alpha"],
          ["foxtrot", "Foxtrot"],
        ],
        SHIPPED: [],
      },
      "keyboard Shift+K",
    );
    const step2 = verifyFileTransition({
      label: "keyboard Shift+K",
      path: path.join(vault, "a.org"),
      before: aBefore2,
      expected: aExpected,
      allowedKinds: ["rank"],
      otherPath: path.join(vault, "b.org"),
      otherBefore: bExpected,
      otherExpected: bExpected,
      eol: "\r\n",
    });
    const step2Rpcs = await page.rpcsSince(marker);
    const step2Active = await page.activeCard();
    assert.deepEqual(step2Active?.id, "alpha", "Shift+K focus stays on card");
    report.checks.push({
      name: "keyboard_shift_k_reorder_up",
      ...step2,
      board: after2Board,
      activeCard: step2Active,
      rpcs: step2Rpcs.map((entry) => entry.method),
    });

    const aBefore3 = aExpected;
    marker = await page.rpcMarker();
    await page.pressShiftLetter("j");
    aExpected = updateCard(aExpected, {
      title: "Alpha",
      id: "alpha",
      fromState: "WORK",
      toState: "WORK",
      fromRank: "MV",
      toRank: "O",
      eol: "\r\n",
    });
    await page.waitForMoveConfirmed("alpha", "keyboard Shift+J");
    const after3Board = await page.assertBoard(
      {
        OPEN: [
          ["beta", "Beta"],
          ["gamma", "Gamma"],
          ["echo", "Echo"],
        ],
        WORK: [
          ["delta", "Delta"],
          ["foxtrot", "Foxtrot"],
          ["alpha", "Alpha"],
        ],
        SHIPPED: [],
      },
      "keyboard Shift+J",
    );
    const step3 = verifyFileTransition({
      label: "keyboard Shift+J",
      path: path.join(vault, "a.org"),
      before: aBefore3,
      expected: aExpected,
      allowedKinds: ["rank"],
      otherPath: path.join(vault, "b.org"),
      otherBefore: bExpected,
      otherExpected: bExpected,
      eol: "\r\n",
    });
    const step3Rpcs = await page.rpcsSince(marker);
    report.checks.push({
      name: "keyboard_shift_j_reorder_down",
      ...step3,
      board: after3Board,
      activeCard: await page.activeCard(),
      rpcs: step3Rpcs.map((entry) => entry.method),
    });

    const aBefore4 = aExpected;
    const bBefore4 = bExpected;
    await page.selectCard("foxtrot");
    marker = await page.rpcMarker();
    await page.pressShiftLetter("h");
    bExpected = updateCard(bExpected, {
      title: "Foxtrot",
      id: "foxtrot",
      fromState: "WORK",
      toState: "OPEN",
      fromRank: "N",
      toRank: "F",
      eol: "\n",
    });
    await page.waitForMoveConfirmed("foxtrot", "keyboard Shift+H");
    const after4Board = await page.assertBoard(
      {
        OPEN: [
          ["beta", "Beta"],
          ["gamma", "Gamma"],
          ["echo", "Echo"],
          ["foxtrot", "Foxtrot"],
        ],
        WORK: [
          ["delta", "Delta"],
          ["alpha", "Alpha"],
        ],
        SHIPPED: [],
      },
      "keyboard Shift+H",
    );
    const step4 = verifyFileTransition({
      label: "keyboard Shift+H",
      path: path.join(vault, "b.org"),
      before: bBefore4,
      expected: bExpected,
      allowedKinds: ["keyword", "rank"],
      otherPath: path.join(vault, "a.org"),
      otherBefore: aBefore4,
      otherExpected: aExpected,
      eol: "\n",
    });
    const step4Rpcs = await page.rpcsSince(marker);
    const step4Active = await page.activeCard();
    assert.deepEqual(step4Active?.id, "foxtrot", "Shift+H focus follows card");
    assert.equal(step4Active?.column, "OPEN", "Shift+H focus target column");
    report.checks.push({
      name: "keyboard_shift_h_previous_column",
      ...step4,
      board: after4Board,
      activeCard: step4Active,
      rpcs: step4Rpcs.map((entry) => entry.method),
    });

    const aBefore5 = aExpected;
    await page.selectCard("beta");
    marker = await page.rpcMarker();
    await page.pressKey("s", "KeyS", 0, { virtualKeyCode: 83 });
    const picker = await page.waitFor(
      `(() => {
        const dialog = document.querySelector('#modal-root [role="dialog"]');
        if (!dialog) return null;
        const options = Array.from(dialog.querySelectorAll('.exp-structure-option')).map(
          (option) => option.textContent.trim()
        );
        const active = document.activeElement;
        return {
          heading: dialog.querySelector('.exp-detail-heading')?.textContent?.trim() || '',
          options,
          active: active && active.classList && active.classList.contains('exp-structure-option')
            ? active.textContent.trim()
            : null,
        };
      })()`,
      "board state picker",
    );
    assert.equal(picker.heading, "Move “Beta” to status", "state picker heading");
    assert.deepEqual(picker.options, ["OPEN (current)", "WORK", "SHIPPED"], "state picker options");
    assert.equal(picker.active, "OPEN (current)", "state picker initial focus");
    await page.pressKey("ArrowDown", "ArrowDown", 0, { virtualKeyCode: 40 });
    const pickerFocused = await page.evaluate("document.activeElement?.textContent?.trim() || ''");
    assert.equal(pickerFocused, "WORK", "state picker arrow focus");
    await page.pressKey("Enter", "Enter", 0, { virtualKeyCode: 13, text: "\r", unmodifiedText: "\r" });
    await page.waitFor(
      "!document.querySelector('#modal-root [role=\"dialog\"]')",
      "state picker closed",
    );
    aExpected = updateCard(aExpected, {
      title: "Beta",
      id: "beta",
      fromState: "OPEN",
      toState: "WORK",
      fromRank: "B",
      toRank: "P",
      eol: "\r\n",
    });
    await page.waitForMoveConfirmed("beta", "state picker");
    const after5Board = await page.assertBoard(
      {
        OPEN: [
          ["gamma", "Gamma"],
          ["echo", "Echo"],
          ["foxtrot", "Foxtrot"],
        ],
        WORK: [
          ["delta", "Delta"],
          ["alpha", "Alpha"],
          ["beta", "Beta"],
        ],
        SHIPPED: [],
      },
      "state picker",
    );
    const step5 = verifyFileTransition({
      label: "state picker WORK",
      path: path.join(vault, "a.org"),
      before: aBefore5,
      expected: aExpected,
      allowedKinds: ["keyword", "rank"],
      otherPath: path.join(vault, "b.org"),
      otherBefore: bExpected,
      otherExpected: bExpected,
      eol: "\r\n",
    });
    const step5Rpcs = await page.rpcsSince(marker);
    const step5Active = await page.activeCard();
    assert.deepEqual(step5Active?.id, "beta", "state picker focus follows card");
    assert.equal(step5Active?.column, "WORK", "state picker focus target column");
    report.checks.push({
      name: "keyboard_state_picker_work",
      ...step5,
      picker: { ...picker, afterArrowDown: pickerFocused },
      board: after5Board,
      activeCard: step5Active,
      rpcs: step5Rpcs.map((entry) => entry.method),
    });

    const aBefore6 = aExpected;
    const bBefore6 = bExpected;
    const gammaRect = await page.cardRect("gamma");
    marker = await page.rpcMarker();
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: gammaRect.cx,
      y: gammaRect.cy,
      pointerType: "mouse",
    });
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: gammaRect.cx,
      y: gammaRect.cy,
      button: "left",
      buttons: 1,
      clickCount: 1,
      pointerType: "mouse",
    });
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: gammaRect.cx + 3,
      y: gammaRect.cy,
      button: "left",
      buttons: 1,
      pointerType: "mouse",
    });
    await sleep(60);
    const thresholdState = await page.evaluate(`(() => ({
      dragging: document.querySelectorAll('.exp-card-wrap[data-dragging="true"]').length,
      dropTargets: document.querySelectorAll('.exp-board-column[data-drop-target="true"]').length,
      visibleIndicator: Array.from(document.querySelectorAll('.exp-drop-indicator')).filter(
        (el) => !el.hidden
      ).length,
    }))()`);
    assert.deepEqual(thresholdState, { dragging: 0, dropTargets: 0, visibleIndicator: 0 });
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: gammaRect.cx + 3,
      y: gammaRect.cy,
      button: "left",
      buttons: 0,
      clickCount: 1,
      pointerType: "mouse",
    });
    await sleep(60);
    assertTrue(
      fs.readFileSync(path.join(vault, "a.org")).equals(Buffer.from(aExpected, "utf8")),
      "sub-threshold drag changed a.org",
    );
    assertTrue(
      fs.readFileSync(path.join(vault, "b.org")).equals(Buffer.from(bExpected, "utf8")),
      "sub-threshold drag changed b.org",
    );
    const thresholdRpcs = await page.rpcsSince(marker);
    assert.equal(
      thresholdRpcs.filter((entry) => isMutationRpc(entry.method)).length,
      0,
      "sub-threshold pointer movement sent no mutation RPC",
    );
    report.checks.push({
      name: "pointer_drag_threshold",
      deltaPx: 3,
      ...thresholdState,
      bytesUnchanged: true,
      rpcs: thresholdRpcs.map((entry) => entry.method),
    });

    const deltaRect = await page.cardRect("delta");
    const gammaDragStart = await page.cardRect("gamma");
    marker = await page.rpcMarker();
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: gammaDragStart.cx,
      y: gammaDragStart.cy,
      pointerType: "mouse",
    });
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: gammaDragStart.cx,
      y: gammaDragStart.cy,
      button: "left",
      buttons: 1,
      clickCount: 1,
      pointerType: "mouse",
    });
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: gammaDragStart.cx + 12,
      y: gammaDragStart.cy,
      button: "left",
      buttons: 1,
      pointerType: "mouse",
    });
    const dragTargetX = deltaRect.x + deltaRect.width / 2;
    const dragTargetY = deltaRect.y + deltaRect.height * 0.75;
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: dragTargetX,
      y: dragTargetY,
      button: "left",
      buttons: 1,
      pointerType: "mouse",
    });
    const drag1Visual = await page.waitFor(
      `(() => {
        const wrap = document.querySelector('.exp-card-wrap[data-id="gamma"]');
        const column = document.querySelector('.exp-board-column[data-board-column="WORK"]');
        const indicator = column && column.querySelector('.exp-drop-indicator');
        if (!wrap || !column || !indicator) return null;
        const source = {
          dragging: wrap.getAttribute('data-dragging'),
          slotHeight: wrap.getAttribute('data-slot-height'),
          cardDragging: wrap.querySelector('.exp-board-card')?.getAttribute('data-dragging'),
        };
        const target = {
          dropTarget: column.getAttribute('data-drop-target'),
          insertionIndex: column.getAttribute('data-drop-insertion-index'),
          indicatorHidden: indicator.hidden,
          indicatorColumn: indicator.getAttribute('data-drop-column'),
          indicatorInsertion: indicator.getAttribute('data-insertion-index'),
        };
        return source.dragging === 'true' && target.dropTarget === 'true' ? { source, target } : null;
      })()`,
      "drag target WORK",
    );
    assert.equal(drag1Visual.source.cardDragging, "true", "dragged card data-dragging");
    assertTrue(
      Number(drag1Visual.source.slotHeight) > 0,
      "dragged card keeps numeric slot height",
    );
    assert.equal(drag1Visual.target.indicatorHidden, false, "drop indicator visible");
    assert.equal(drag1Visual.target.indicatorColumn, "WORK", "drop indicator column");
    assert.equal(drag1Visual.target.insertionIndex, "1", "WORK drop insertion index");
    assert.equal(drag1Visual.target.indicatorInsertion, "1", "indicator insertion index");
    const drag1Announcement = await page.announcerText();
    assert.match(drag1Announcement, /Drop to move/, "drop announcement");
    assertTrue(
      fs.readFileSync(path.join(vault, "a.org")).equals(Buffer.from(aExpected, "utf8")),
      "drag target changed a.org before drop",
    );
    assertTrue(
      fs.readFileSync(path.join(vault, "b.org")).equals(Buffer.from(bExpected, "utf8")),
      "drag target changed b.org before drop",
    );
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: dragTargetX,
      y: dragTargetY,
      button: "left",
      buttons: 0,
      clickCount: 1,
      pointerType: "mouse",
    });
    aExpected = updateCard(aExpected, {
      title: "Gamma",
      id: "gamma",
      fromState: "OPEN",
      toState: "WORK",
      fromRank: "C",
      toRank: "N",
      eol: "\r\n",
    });
    await page.waitForMoveConfirmed("gamma", "pointer drag Gamma");
    const after6Board = await page.assertBoard(
      {
        OPEN: [
          ["echo", "Echo"],
          ["foxtrot", "Foxtrot"],
        ],
        WORK: [
          ["delta", "Delta"],
          ["gamma", "Gamma"],
          ["alpha", "Alpha"],
          ["beta", "Beta"],
        ],
        SHIPPED: [],
      },
      "pointer drag Gamma",
    );
    const step6 = verifyFileTransition({
      label: "pointer drag Gamma into WORK slot",
      path: path.join(vault, "a.org"),
      before: aBefore6,
      expected: aExpected,
      allowedKinds: ["keyword", "rank"],
      otherPath: path.join(vault, "b.org"),
      otherBefore: bBefore6,
      otherExpected: bExpected,
      eol: "\r\n",
    });
    const step6Rpcs = await page.rpcsSince(marker);
    const postDrag = await page.evaluate(`(() => ({
      dragging: document.querySelectorAll('.exp-card-wrap[data-dragging="true"]').length,
      dropTargets: document.querySelectorAll('.exp-board-column[data-drop-target="true"]').length,
      visibleIndicators: Array.from(document.querySelectorAll('.exp-drop-indicator')).filter(
        (el) => !el.hidden
      ).length,
      path: location.pathname,
      detailOpen: Boolean(document.querySelector('.exp-detail-page')),
    }))()`);
    assert.deepEqual(postDrag, {
      dragging: 0,
      dropTargets: 0,
      visibleIndicators: 0,
      path: "/board",
      detailOpen: false,
    });
    const step6Active = await page.activeCard();
    assert.deepEqual(step6Active?.id, "gamma", "pointer drop focus follows card");
    assert.equal(step6Active?.column, "WORK", "pointer drop focus target column");
    report.checks.push({
      name: "pointer_drag_slot_between_neighbors",
      ...step6,
      drag: drag1Visual,
      dragAnnouncement: drag1Announcement,
      postDrag,
      board: after6Board,
      activeCard: step6Active,
      rpcs: step6Rpcs.map((entry) => entry.method),
    });

    const aBefore7 = aExpected;
    const bBefore7 = bExpected;
    const echoRect = await page.cardRect("echo");
    const shippedRect = await page.pointForExpression(
      "document.querySelector('.exp-board-column[data-board-column=\"SHIPPED\"] .exp-board-cards')",
      "empty SHIPPED column",
    );
    marker = await page.rpcMarker();
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: echoRect.cx,
      y: echoRect.cy,
      pointerType: "mouse",
    });
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: echoRect.cx,
      y: echoRect.cy,
      button: "left",
      buttons: 1,
      clickCount: 1,
      pointerType: "mouse",
    });
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: echoRect.cx + 12,
      y: echoRect.cy,
      button: "left",
      buttons: 1,
      pointerType: "mouse",
    });
    const emptyDropX = shippedRect.cx;
    const emptyDropY = shippedRect.cy;
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: emptyDropX,
      y: emptyDropY,
      button: "left",
      buttons: 1,
      pointerType: "mouse",
    });
    const drag2Visual = await page.waitFor(
      `(() => {
        const wrap = document.querySelector('.exp-card-wrap[data-id="echo"]');
        const column = document.querySelector('.exp-board-column[data-board-column="SHIPPED"]');
        const indicator = column && column.querySelector('.exp-drop-indicator');
        if (!wrap || !column || !indicator) return null;
        return {
          source: {
            dragging: wrap.getAttribute('data-dragging'),
            slotHeight: wrap.getAttribute('data-slot-height'),
          },
          target: {
            dropTarget: column.getAttribute('data-drop-target'),
            insertionIndex: column.getAttribute('data-drop-insertion-index'),
            indicatorHidden: indicator.hidden,
            indicatorColumn: indicator.getAttribute('data-drop-column'),
            indicatorInsertion: indicator.getAttribute('data-insertion-index'),
            emptyText: column.querySelector('.exp-board-empty')?.textContent?.trim() || '',
          },
        };
      })()`,
      "drag target SHIPPED",
    );
    assert.equal(drag2Visual.source.dragging, "true", "empty-column drag source");
    assert.equal(drag2Visual.target.dropTarget, "true", "SHIPPED drop target");
    assert.equal(drag2Visual.target.insertionIndex, "0", "SHIPPED insertion index");
    assert.equal(drag2Visual.target.indicatorHidden, false, "empty-column indicator visible");
    assert.equal(drag2Visual.target.indicatorColumn, "SHIPPED", "empty-column indicator column");
    assertTrue(
      fs.readFileSync(path.join(vault, "b.org")).equals(Buffer.from(bExpected, "utf8")),
      "empty-column drag changed b.org before drop",
    );
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: emptyDropX,
      y: emptyDropY,
      button: "left",
      buttons: 0,
      clickCount: 1,
      pointerType: "mouse",
    });
    bExpected = updateCard(bExpected, {
      title: "Echo",
      id: "echo",
      fromState: "OPEN",
      toState: "SHIPPED",
      fromRank: "E",
      toRank: "V",
      eol: "\n",
    });
    await page.waitForMoveConfirmed("echo", "pointer drag Echo");
    const after7Board = await page.assertBoard(FINAL_BOARD, "pointer drag Echo empty column");
    const step7 = verifyFileTransition({
      label: "pointer drag Echo into empty SHIPPED column",
      path: path.join(vault, "b.org"),
      before: bBefore7,
      expected: bExpected,
      allowedKinds: ["keyword", "rank"],
      otherPath: path.join(vault, "a.org"),
      otherBefore: aBefore7,
      otherExpected: aExpected,
      eol: "\n",
    });
    const step7Rpcs = await page.rpcsSince(marker);
    const step7Active = await page.activeCard();
    assert.deepEqual(step7Active?.id, "echo", "empty-column drop focus follows card");
    assert.equal(step7Active?.column, "SHIPPED", "empty-column drop target focus");
    report.checks.push({
      name: "pointer_drag_empty_column",
      ...step7,
      drag: drag2Visual,
      board: after7Board,
      activeCard: step7Active,
      rpcs: step7Rpcs.map((entry) => entry.method),
    });
    assert.equal(sha256(fs.readFileSync(path.join(vault, "a.org"))), sha256(Buffer.from(aExpected, "utf8")));
    assert.equal(sha256(fs.readFileSync(path.join(vault, "b.org"))), sha256(Buffer.from(bExpected, "utf8")));

    marker = await page.rpcMarker();
    await page.clickExpression(
      `Array.from(document.querySelectorAll('#tabs .exp-tab')).find((tab) => tab.textContent.trim() === 'Outline')`,
      "Outline tab",
    );
    await page.waitFor(
      "document.getElementById('view-title')?.textContent?.trim() === 'Outline' && document.querySelectorAll('.exp-task-row[data-id]').length === 6",
      "outline rows",
    );
    const outlineRows = await page.evaluate(`(() => {
      const rows = {};
      for (const row of document.querySelectorAll('.exp-task-row[data-id]')) {
        rows[row.getAttribute('data-id')] = {
          titleAttribute: row.getAttribute('title') || '',
          title: row.querySelector('.exp-row-title')?.textContent?.trim() || '',
        };
      }
      return rows;
    })()`);
    const expectedOutline = {
      alpha: ["Alpha", "WORK"],
      beta: ["Beta", "WORK"],
      gamma: ["Gamma", "WORK"],
      delta: ["Delta", "WORK"],
      echo: ["Echo", "SHIPPED"],
      foxtrot: ["Foxtrot", "OPEN"],
    };
    for (const [id, [title, keyword]] of Object.entries(expectedOutline)) {
      assertTrue(outlineRows[id], `outline row ${id} present`);
      assert.equal(outlineRows[id].title, title, `outline title ${id}`);
      const tokens = outlineRows[id].titleAttribute.split("·").map((part) => part.trim());
      assertTrue(tokens.includes(keyword), `outline ${id} keyword ${keyword}: ${outlineRows[id].titleAttribute}`);
    }
    const outlineRpcs = await page.rpcsSince(marker);
    assert.equal(
      outlineRpcs.filter((entry) => isMutationRpc(entry.method)).length,
      0,
      "outline navigation sent no mutation RPC",
    );
    report.checks.push({
      name: "outline_reflects_moved_states",
      rows: outlineRows,
      bytesUnchanged: true,
      rpcs: outlineRpcs.map((entry) => entry.method),
    });
    await page.clickExpression(
      `Array.from(document.querySelectorAll('#tabs .exp-tab')).find((tab) => tab.textContent.trim() === 'Board')`,
      "Board tab",
    );
    await page.assertBoard(FINAL_BOARD, "board after outline return");
    assertTrue(
      fs.readFileSync(path.join(vault, "a.org")).equals(Buffer.from(aExpected, "utf8")) &&
        fs.readFileSync(path.join(vault, "b.org")).equals(Buffer.from(bExpected, "utf8")),
      "outline round trip changed vault bytes",
    );

    marker = await page.rpcMarker();
    await page.pressKeyWithMeta("z", "KeyZ", false);
    await page.waitFor(`(() => {
      const card = document.querySelector('.exp-card-wrap[data-id="echo"]');
      const column = card?.closest('.exp-board-column')?.getAttribute('data-board-column');
      return column === 'OPEN';
    })()`, "undo restored Echo to OPEN");
    const bUndone = updateCard(bExpected, {
      title: "Echo",
      id: "echo",
      fromState: "SHIPPED",
      toState: "OPEN",
      fromRank: "V",
      toRank: "E",
      eol: "\n",
    });
    assertTrue(
      fs.readFileSync(path.join(vault, "b.org")).equals(Buffer.from(bUndone, "utf8")),
      "undo did not restore exact b.org bytes",
    );
    assertTrue(
      fs.readFileSync(path.join(vault, "a.org")).equals(Buffer.from(aExpected, "utf8")),
      "undo changed a.org bytes",
    );
    await page.assertBoard(
      {
        OPEN: [
          ["echo", "Echo"],
          ["foxtrot", "Foxtrot"],
        ],
        WORK: [
          ["delta", "Delta"],
          ["gamma", "Gamma"],
          ["alpha", "Alpha"],
          ["beta", "Beta"],
        ],
        SHIPPED: [],
      },
      "after undo",
    );
    const undoRpcs = await page.rpcsSince(marker);
    assertTrue(
      undoRpcs.some((entry) => entry.method === "history.undo"),
      "undo sent history.undo",
    );
    const undoBanner = await page.bannerState();
    assert.match(undoBanner.history?.text || "", /Undid/i, "undo feedback banner");
    marker = await page.rpcMarker();
    await page.pressKeyWithMeta("z", "KeyZ", true);
    await page.waitFor(`(() => {
      const card = document.querySelector('.exp-card-wrap[data-id="echo"]');
      return card?.closest('.exp-board-column')?.getAttribute('data-board-column') === 'SHIPPED';
    })()`, "redo restored Echo to SHIPPED");
    assertTrue(
      fs.readFileSync(path.join(vault, "b.org")).equals(Buffer.from(bExpected, "utf8")),
      "redo did not restore exact b.org bytes",
    );
    assertTrue(
      fs.readFileSync(path.join(vault, "a.org")).equals(Buffer.from(aExpected, "utf8")),
      "redo changed a.org bytes",
    );
    await page.assertBoard(FINAL_BOARD, "after redo");
    const redoRpcs = await page.rpcsSince(marker);
    assertTrue(
      redoRpcs.some((entry) => entry.method === "history.redo"),
      "redo sent history.redo",
    );
    const redoBanner = await page.bannerState();
    assert.match(redoBanner.history?.text || "", /Redid/i, "redo feedback banner");
    report.checks.push({
      name: "session_undo_redo_exact_bytes",
      undo: {
        rpcs: undoRpcs.map((entry) => entry.method),
        restoredSha256: sha256(Buffer.from(bUndone, "utf8")),
        banner: undoBanner.history,
      },
      redo: {
        rpcs: redoRpcs.map((entry) => entry.method),
        restoredSha256: sha256(Buffer.from(bExpected, "utf8")),
        banner: redoBanner.history,
      },
    });

    report.evidence.finalBytes = {
      "a.org": { bytes: Buffer.byteLength(aExpected), sha256: sha256(Buffer.from(aExpected, "utf8")) },
      "b.org": { bytes: Buffer.byteLength(bExpected), sha256: sha256(Buffer.from(bExpected, "utf8")) },
    };
    await mainServer.stop();
    report.evidence.server_editing_main.stopped = true;

    assertTrue(fs.existsSync(indexPath), "initial index still exists before delete");
    removeIndexFiles(indexPath);
    assertTrue(!fs.existsSync(indexPath), "index deleted before fresh scan");
    const freshQuery = runExp(args.expBin, [
      "query",
      "kind:task archived:false",
      "--vault",
      vault,
      "--json",
    ]);
    const expectedTasks = {
      alpha: ["Alpha", "WORK", "O"],
      beta: ["Beta", "WORK", "P"],
      gamma: ["Gamma", "WORK", "N"],
      delta: ["Delta", "WORK", "M"],
      echo: ["Echo", "SHIPPED", "V"],
      foxtrot: ["Foxtrot", "OPEN", "F"],
    };
    assert.equal(freshQuery.data.count, 6, "fresh query task count");
    const queryById = Object.fromEntries(
      freshQuery.data.nodes.map((node) => [
        node.id,
        [node.title, node.keyword, node.rank],
      ]),
    );
    assert.deepEqual(queryById, expectedTasks, "fresh CLI query reflects moved cards and IDs");
    const rebuiltIndex = runExp(args.expBin, [
      "index",
      "rebuild",
      "--vault",
      vault,
      "--index",
      indexPath,
      "--json",
    ]);
    assert.equal(rebuiltIndex.data.files, 2, "rebuilt index files");
    assertTrue(fs.existsSync(indexPath), "rebuilt index exists");
    assertTrue(
      fs.readFileSync(path.join(vault, "a.org")).equals(Buffer.from(aExpected, "utf8")),
      "reindex changed a.org",
    );
    assertTrue(
      fs.readFileSync(path.join(vault, "b.org")).equals(Buffer.from(bExpected, "utf8")),
      "reindex changed b.org",
    );
    report.checks.push({
      name: "delete_index_and_fresh_scan",
      deletedIndex: path.basename(indexPath),
      freshQueryCount: freshQuery.data.count,
      freshQueryTasks: queryById,
      rebuiltIndex: {
        files: rebuiltIndex.data.files,
        nodes: rebuiltIndex.data.nodes,
      },
      bytesUnchanged: true,
    });

    const freshCoord = makePrivateDir(path.join(tempRoot, "coord-fresh"));
    const freshServer = await addServer({
      label: "editing_fresh_scan",
      vault,
      coord: freshCoord,
      webBin: args.webBin,
    });
    const freshConnect = await connectAndAssertPage(
      page,
      freshServer.baseUrl,
      freshServer.token,
      /board moves/,
    );
    const freshBoard = await page.assertBoard(FINAL_BOARD, "fresh served scan");
    const boardRpc = await callRpc(freshServer.baseUrl, freshServer.token, "view.query", {
      view: "board",
      today: new Date().toISOString().slice(0, 10),
    });
    const rpcBoard = {
      columns: boardRpc.groups.map((group) => group.label),
      cards: Object.fromEntries(
        boardRpc.groups.map((group) => [
          group.label,
          group.nodes.map((node) => [node.id, node.title]),
        ]),
      ),
    };
    assert.deepEqual(rpcBoard.columns, ["OPEN", "WORK", "SHIPPED"], "fresh view.query columns");
    assert.deepEqual(rpcBoard.cards, FINAL_BOARD, "fresh view.query board order and IDs");
    assertTrue(
      fs.readFileSync(path.join(vault, "a.org")).equals(Buffer.from(aExpected, "utf8")),
      "fresh served scan changed a.org",
    );
    assertTrue(
      fs.readFileSync(path.join(vault, "b.org")).equals(Buffer.from(bExpected, "utf8")),
      "fresh served scan changed b.org",
    );
    report.checks.push({
      name: "fresh_served_process_board_order_and_ids",
      connect: freshConnect,
      board: freshBoard,
      viewQuery: rpcBoard,
      bytesUnchanged: true,
    });
    await freshServer.stop();

    const staleVault = makePrivateDir(path.join(tempRoot, "vault-stale"));
    copyVaultFiles(vault, staleVault);
    const staleCoord = makePrivateDir(path.join(tempRoot, "coord-stale"));
    const staleServer = await addServer({
      label: "editing_stale",
      vault: staleVault,
      coord: staleCoord,
      webBin: args.webBin,
    });
    await connectAndAssertPage(page, staleServer.baseUrl, staleServer.token, /board moves/);
    await page.assertBoard(FINAL_BOARD, "stale initial board");
    await page.waitForRpcIdle();
    const rpcHasPostData = browser.context.rpcLog.some((entry) => entry.method);
    const waitForStatusPoll = async () => {
      if (!rpcHasPostData) return false;
      const before = browser.context.rpcLog.filter(
        (entry) => entry.method === "view.query" && entry.params?.limit === 1 && entry.params?.known_revision,
      ).length;
      return waitFor(
        () =>
          browser.context.rpcLog.filter(
            (entry) =>
              entry.method === "view.query" &&
              entry.params?.limit === 1 &&
              entry.params?.known_revision,
          ).length > before,
        "status poll",
        4000,
        10,
      )
        .then(() => true)
        .catch(() => false);
    };
    await waitForStatusPoll();
    const staleExternal1 = `${aExpected}* OPEN External stale task\r\n:PROPERTIES:\r\n:ID: stale-external\r\n:END:\r\n`;
    await page.selectCard("delta");
    marker = await page.rpcMarker();
    fs.writeFileSync(path.join(staleVault, "a.org"), Buffer.from(staleExternal1, "utf8"));
    await page.pressShiftLetter("l");
    const stale1Message = await page.waitForStaleRefresh("stale keyboard");
    assertTrue(
      fs.readFileSync(path.join(staleVault, "a.org")).equals(Buffer.from(staleExternal1, "utf8")),
      "stale keyboard refusal changed a.org",
    );
    assertTrue(
      fs.readFileSync(path.join(staleVault, "b.org")).equals(Buffer.from(bExpected, "utf8")),
      "stale keyboard refusal changed b.org",
    );
    const stale1Rpcs = await page.rpcsSince(marker);
    assert.equal(
      stale1Rpcs.filter((entry) => isWriteRpc(entry.method)).length,
      0,
      "stale keyboard refusal sent write RPC",
    );
    const stale1Banner = await page.bannerState();
    report.checks.push({
      name: "stale_keyboard_refusal_zero_writes",
      refusal: stale1Message,
      refusalPath: stale1Rpcs.some((entry) => entry.method === "command.preview")
        ? "server-preview-stale"
        : "local-stale-poll",
      bytesUnchanged: true,
      rpcs: stale1Rpcs.map((entry) => entry.method),
      banner: stale1Banner,
    });
    await page.clickSelector("#reload", "Reload vault");
    await page.waitFor(
      `(() => {
        const stale = document.getElementById('stale');
        const status = document.getElementById('status');
        return Boolean(
          stale && stale.hidden &&
          status && status.textContent.trim() === 'Connected' &&
          document.querySelector('.exp-card-wrap[data-id="stale-external"]')
        );
      })()`,
      "stale reload latest",
      15000,
    );
    assertTrue(
      fs.readFileSync(path.join(staleVault, "a.org")).equals(Buffer.from(staleExternal1, "utf8")),
      "stale reload changed a.org",
    );
    await waitForStatusPoll();
    const staleExternal2 = `${staleExternal1}* OPEN Second external edit\r\n:PROPERTIES:\r\n:ID: stale-external-2\r\n:END:\r\n`;
    const deltaRectStale = await page.cardRect("delta");
    const foxtrotRectStale = await page.cardRect("foxtrot");
    marker = await page.rpcMarker();
    fs.writeFileSync(path.join(staleVault, "a.org"), Buffer.from(staleExternal2, "utf8"));
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: deltaRectStale.cx,
      y: deltaRectStale.cy,
      pointerType: "mouse",
    });
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: deltaRectStale.cx,
      y: deltaRectStale.cy,
      button: "left",
      buttons: 1,
      clickCount: 1,
      pointerType: "mouse",
    });
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: deltaRectStale.cx + 12,
      y: deltaRectStale.cy,
      button: "left",
      buttons: 1,
      pointerType: "mouse",
    });
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: foxtrotRectStale.cx,
      y: foxtrotRectStale.cy,
      button: "left",
      buttons: 1,
      pointerType: "mouse",
    });
    await sleep(40);
    const staleDragSnapshot = await page.evaluate(`(() => ({
      dragging: document.querySelectorAll('.exp-card-wrap[data-dragging="true"]').length,
      dropTargets: document.querySelectorAll('.exp-board-column[data-drop-target="true"]').length,
    }))()`);
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: foxtrotRectStale.cx,
      y: foxtrotRectStale.cy,
      button: "left",
      buttons: 0,
      clickCount: 1,
      pointerType: "mouse",
    });
    const stale2Message = await page.waitForStaleRefresh("stale pointer");
    assertTrue(
      fs.readFileSync(path.join(staleVault, "a.org")).equals(Buffer.from(staleExternal2, "utf8")),
      "stale pointer refusal changed a.org",
    );
    assertTrue(
      fs.readFileSync(path.join(staleVault, "b.org")).equals(Buffer.from(bExpected, "utf8")),
      "stale pointer refusal changed b.org",
    );
    const stale2Rpcs = await page.rpcsSince(marker);
    assert.equal(
      stale2Rpcs.filter((entry) => isWriteRpc(entry.method)).length,
      0,
      "stale pointer refusal sent write RPC",
    );
    report.checks.push({
      name: "stale_pointer_refusal_zero_writes",
      refusal: stale2Message,
      refusalPath: stale2Rpcs.some((entry) => entry.method === "command.preview")
        ? "server-preview-stale"
        : "local-stale-poll",
      dragSnapshot: staleDragSnapshot,
      bytesUnchanged: true,
      rpcs: stale2Rpcs.map((entry) => entry.method),
      banner: await page.bannerState(),
    });
    await staleServer.stop();

    const readonlyVault = makePrivateDir(path.join(tempRoot, "vault-readonly"));
    copyVaultFiles(vault, readonlyVault);
    const readonlyServer = await addServer({
      label: "readonly",
      vault: readonlyVault,
      coord: null,
      webBin: args.webBin,
    });
    assert.match(readonlyServer.editingLine || "", /read-only/, "read-only server line");
    const readonlyCaps = await callRpc(
      readonlyServer.baseUrl,
      readonlyServer.token,
      "system.capabilities",
      {},
    );
    assert.equal(readonlyCaps.editing, false, "read-only capabilities editing=false");
    assertTrue(
      !readonlyCaps.methods.includes("node.set_workflow_state") &&
        !readonlyCaps.methods.includes("node.set_rank") &&
        !readonlyCaps.methods.includes("batch.apply"),
      "read-only capabilities expose no board mutation methods",
    );
    const readonlyConnect = await connectAndAssertPage(
      page,
      readonlyServer.baseUrl,
      readonlyServer.token,
      /read-only S1/,
    );
    await page.assertBoard(FINAL_BOARD, "read-only initial board");
    const readonlyDraggable = await page.evaluate(
      "Array.from(document.querySelectorAll('.exp-card-wrap .exp-board-card')).map((card) => card.getAttribute('data-draggable'))",
    );
    assertTrue(
      readonlyDraggable.length === 6 && readonlyDraggable.every((value) => value === "false"),
      "read-only cards expose data-draggable=false",
    );
    marker = await page.rpcMarker();
    await page.selectCard("alpha");
    await page.pressShiftLetter("l");
    const readonlyKeyboardMessage = await waitFor(
      async () => {
        const text = await page.announcerText();
        return /read-only|not available|no changes/i.test(text) ? text : null;
      },
      "read-only keyboard refusal",
    );
    assertTrue(
      fs.readFileSync(path.join(readonlyVault, "a.org")).equals(Buffer.from(aExpected, "utf8")),
      "read-only keyboard attempt changed a.org",
    );
    assertTrue(
      fs.readFileSync(path.join(readonlyVault, "b.org")).equals(Buffer.from(bExpected, "utf8")),
      "read-only keyboard attempt changed b.org",
    );
    const readonlyKeyboardRpcs = await page.rpcsSince(marker);
    assert.equal(
      readonlyKeyboardRpcs.filter((entry) => isMutationRpc(entry.method)).length,
      0,
      "read-only keyboard attempt sent mutation RPC",
    );
    await page.assertBoard(FINAL_BOARD, "read-only after keyboard");

    const alphaRectReadonly = await page.cardRect("alpha");
    const workRectReadonly = await page.pointForExpression(
      "document.querySelector('.exp-board-column[data-board-column=\"WORK\"] .exp-board-cards')",
      "read-only WORK column",
    );
    marker = await page.rpcMarker();
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: alphaRectReadonly.cx,
      y: alphaRectReadonly.cy,
      pointerType: "mouse",
    });
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: alphaRectReadonly.cx,
      y: alphaRectReadonly.cy,
      button: "left",
      buttons: 1,
      clickCount: 1,
      pointerType: "mouse",
    });
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: alphaRectReadonly.cx + 12,
      y: alphaRectReadonly.cy,
      button: "left",
      buttons: 1,
      pointerType: "mouse",
    });
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: workRectReadonly.cx,
      y: workRectReadonly.cy,
      button: "left",
      buttons: 1,
      pointerType: "mouse",
    });
    await sleep(70);
    const readonlyDragSnapshot = await page.evaluate(`(() => ({
      dragging: document.querySelectorAll('.exp-card-wrap[data-dragging="true"]').length,
      dropTargets: document.querySelectorAll('.exp-board-column[data-drop-target="true"]').length,
      visibleIndicators: Array.from(document.querySelectorAll('.exp-drop-indicator')).filter(
        (el) => !el.hidden
      ).length,
    }))()`);
    await page.cdp.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: workRectReadonly.cx,
      y: workRectReadonly.cy,
      button: "left",
      buttons: 0,
      clickCount: 1,
      pointerType: "mouse",
    });
    await sleep(70);
    assert.deepEqual(readonlyDragSnapshot, {
      dragging: 0,
      dropTargets: 0,
      visibleIndicators: 0,
    });
    assertTrue(
      fs.readFileSync(path.join(readonlyVault, "a.org")).equals(Buffer.from(aExpected, "utf8")),
      "read-only pointer attempt changed a.org",
    );
    assertTrue(
      fs.readFileSync(path.join(readonlyVault, "b.org")).equals(Buffer.from(bExpected, "utf8")),
      "read-only pointer attempt changed b.org",
    );
    const readonlyPointerRpcs = await page.rpcsSince(marker);
    assert.equal(
      readonlyPointerRpcs.filter((entry) => isMutationRpc(entry.method)).length,
      0,
      "read-only pointer attempt sent mutation RPC",
    );
    await page.assertBoard(FINAL_BOARD, "read-only after pointer");

    await page.selectCard("alpha");
    await page.pressKey("s", "KeyS", 0, { virtualKeyCode: 83 });
    await sleep(80);
    const readonlyPicker = await page.evaluate(
      "Boolean(document.querySelector('#modal-root [role=\"dialog\"]'))",
    );
    assert.equal(readonlyPicker, false, "read-only state picker did not open");
    const readonlyAllRpcs = await page.rpcsSince(marker);
    assert.equal(
      readonlyAllRpcs.filter((entry) => isMutationRpc(entry.method)).length,
      0,
      "read-only pointer/state attempts sent mutation RPC",
    );
    report.checks.push({
      name: "read_only_keyboard_pointer_state_refusals_zero_writes",
      connect: readonlyConnect,
      capabilities: {
        editing: readonlyCaps.editing,
        mutationMethodsPresent: false,
      },
      cardDraggable: false,
      keyboardRefusal: readonlyKeyboardMessage,
      keyboardRpcs: readonlyKeyboardRpcs.map((entry) => entry.method),
      pointerDragSnapshot: readonlyDragSnapshot,
      pointerRpcs: readonlyPointerRpcs.map((entry) => entry.method),
      statePickerOpened: readonlyPicker,
      bytesUnchanged: true,
    });
    await readonlyServer.stop();

    const nonLoopback = browser.context.requestUrls.filter((url) => !isLoopbackUrl(url));
    assert.deepEqual(nonLoopback, [], "browser made non-loopback requests");
    assert.deepEqual(browser.context.pageExceptions, [], "browser page exceptions");
    assert.deepEqual(browser.context.consoleErrors, [], "browser console errors");
    report.browser.requests = browser.context.requestUrls.length;
    report.browser.nonLoopbackRequests = nonLoopback;
    report.browser.rpcs = browser.context.rpcLog.filter((entry) => entry.method).length;
    report.browser.pageExceptions = browser.context.pageExceptions;
    report.browser.consoleErrors = browser.context.consoleErrors;
  } catch (error) {
    failure = error;
  }
  const cleanup = await cleanupActive();
  report.cleanup = cleanup;
  if (report.browser) {
    const profileRemoved = Boolean(cleanup.browser && cleanup.browser.profileRemoved);
    report.browser.profileRemoved = profileRemoved;
    report.browser.profile = profileRemoved
      ? "ephemeral temp profile removed after run"
      : "ephemeral temp profile removal not confirmed";
  }
  if (active.tempRoot) {
    report.temporary = args.keep
      ? {
          keptRoot: active.tempRoot,
          existsAfter: cleanup.tempExistsAfter === true,
          note: "kept via --keep; not removed",
        }
      : {
          cleaned: cleanup.tempRemoved === true,
          existsAfter: cleanup.tempExistsAfter === true,
        };
  } else {
    report.temporary = {
      cleaned: true,
      existsAfter: false,
      note: "no temporary root created",
    };
  }
  if (failure) {
    report.ok = false;
    failure.report = report;
    throw failure;
  }
  if (!cleanup.ok) {
    report.ok = false;
    const error = new Error(`cleanup failed: ${cleanup.errors.join("; ")}`);
    error.report = report;
    throw error;
  }
  return report;
}

if (isEntryPoint) {
  process.on("SIGTERM", () => {
    void handleSignal("SIGTERM");
  });
  process.on("SIGINT", () => {
    void handleSignal("SIGINT");
  });
  let outcome;
  try {
    outcome = await main();
    outcome.ok = true;
  } catch (error) {
    outcome = {
      ok: false,
      task: "VIEW-7",
      error: error?.message || String(error),
      stack: error?.stack || null,
      report: error?.report || null,
    };
    process.exitCode = 1;
  }
  process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
}

export { CdpConnection, cleanupResources };
