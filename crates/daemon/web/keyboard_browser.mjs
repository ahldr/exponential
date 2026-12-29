import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const DEFAULT_BINARY = path.resolve("target/release/examples/web");
const DEFAULT_CHROME =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CDP_COMMAND_TIMEOUT_MS = 15000;
const WEBSOCKET_OPEN_TIMEOUT_MS = 10000;

const active = {
  tempRoot: null,
  paths: null,
  server: null,
  chrome: null,
  socket: null,
  cdp: null,
  token: null,
};
let activeCleanupPromise = null;
let handlingSignal = false;

const isEntryPoint =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === SCRIPT_PATH;

function arg(name, fallback = "") {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1] || fallback;
}

function findChrome() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const candidates = [
    DEFAULT_CHROME,
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function redactText(text, token = active.token) {
  let result = String(text ?? "");
  if (token) result = result.replaceAll(token, "<redacted-token>");
  return result.replace(/Web access token: .+/g, "Web access token: <redacted-token>");
}

async function removeDirectory(directory, options = {}) {
  if (!directory) return true;
  const fsImpl = options.fs || fs;
  const sleepImpl = options.sleep || sleep;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      fsImpl.rmSync(directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    } catch {
      // Retry cleanup after transient child-process file handles close.
    }
    if (!fsImpl.existsSync(directory)) return true;
    await sleepImpl(100);
  }
  return !fsImpl.existsSync(directory);
}

async function terminateChild(child, options = {}) {
  if (!child) return true;
  if (child.exitCode !== null || child.signalCode !== null) return true;
  const sleepImpl = options.sleep || sleep;
  const graceMs = options.graceMs ?? 1500;
  const killWaitMs = options.killWaitMs ?? 1000;
  const exited = new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
    } else if (typeof child.once === "function") {
      child.once("exit", resolve);
    }
  });
  let signaled = false;
  if (child.pid) {
    try {
      process.kill(-child.pid, "SIGTERM");
      signaled = true;
    } catch {
      // The detached process group may already be gone.
    }
  }
  if (!signaled) {
    try {
      child.kill("SIGTERM");
      signaled = true;
    } catch {
      // The child may already be gone.
    }
  }
  if (!signaled) {
    return child.exitCode !== null || child.signalCode !== null;
  }
  const settled = await Promise.race([
    exited.then(() => true),
    sleepImpl(graceMs).then(() => false),
  ]);
  if (!settled) {
    let killed = false;
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
        killed = true;
      } catch {
        // Fall back to signaling the direct child below.
      }
    }
    if (!killed) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    }
    await Promise.race([exited, sleepImpl(killWaitMs)]);
  }
  return child.exitCode !== null || child.signalCode !== null;
}

function openWebSocket(url, options = {}) {
  const WebSocketImpl = options.WebSocket || globalThis.WebSocket;
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : WEBSOCKET_OPEN_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    let settled = false;
    let socket = null;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        socket?.close();
      } catch {
        // Best effort.
      }
      reject(new Error(`WebSocket open timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    try {
      socket = new WebSocketImpl(url);
    } catch (error) {
      finish(reject, new Error(`WebSocket open failed: ${error.message}`));
      return;
    }
    socket.addEventListener(
      "open",
      () => finish(resolve, socket),
      { once: true }
    );
    socket.addEventListener(
      "error",
      () => finish(reject, new Error("WebSocket connection failed before open")),
      { once: true }
    );
    socket.addEventListener(
      "close",
      () => finish(reject, new Error("WebSocket closed before open")),
      { once: true }
    );
  });
}

async function cleanupResources(state, options = {}) {
  const fsImpl = options.fs || fs;
  const sleepImpl = options.sleep || sleep;
  const terminate = options.terminateChild || terminateChild;
  const removeDir = options.removeDirectory || removeDirectory;
  const redact = options.redact || ((text) => redactText(text, state.token));
  const result = {
    ok: true,
    errors: [],
    browserClosed: false,
    browserCloseError: null,
    serverClosed: false,
    profileRemoved: false,
    vaultRemoved: false,
    lockRemoved: false,
    tempRootRemoved: false,
  };
  if (state.cdp) {
    try {
      await state.cdp.send("Browser.close", {}, null, { timeoutMs: 1500 });
    } catch (error) {
      result.browserCloseError = redact(error?.message || error);
    }
  }
  if (state.socket) {
    try {
      state.socket.close();
    } catch {
      // Socket may already be closed.
    }
  }
  if (state.chrome) {
    result.browserClosed =
      (await terminate(state.chrome, {
        graceMs: options.graceMs,
        killWaitMs: options.killWaitMs,
        sleep: sleepImpl,
      })) === true;
    if (!result.browserClosed) {
      result.errors.push("Chrome process did not exit after termination attempts");
    }
  } else {
    result.browserClosed = true;
  }
  if (state.server) {
    result.serverClosed =
      (await terminate(state.server, {
        graceMs: options.graceMs,
        killWaitMs: options.killWaitMs,
        sleep: sleepImpl,
      })) === true;
    if (!result.serverClosed) {
      result.errors.push("loopback server process did not exit after termination attempts");
    }
  } else {
    result.serverClosed = true;
  }
  if (state.tempRoot) {
    const removed = await removeDir(state.tempRoot, {
      fs: fsImpl,
      sleep: sleepImpl,
    });
    const paths = state.paths || {};
    result.tempRootRemoved = removed === true && !fsImpl.existsSync(state.tempRoot);
    result.vaultRemoved = paths.vault
      ? !fsImpl.existsSync(paths.vault)
      : result.tempRootRemoved;
    result.lockRemoved = paths.lock
      ? !fsImpl.existsSync(paths.lock)
      : result.tempRootRemoved;
    result.profileRemoved = paths.profile
      ? !fsImpl.existsSync(paths.profile)
      : result.tempRootRemoved;
    if (!result.profileRemoved) {
      result.errors.push(
        `browser profile still exists: ${paths.profile || state.tempRoot}`
      );
    }
    if (!result.vaultRemoved) {
      result.errors.push(`temporary vault still exists: ${paths.vault || state.tempRoot}`);
    }
    if (!result.lockRemoved) {
      result.errors.push(
        `coordination directory still exists: ${paths.lock || state.tempRoot}`
      );
    }
    if (!result.tempRootRemoved) {
      result.errors.push(`temporary root still exists: ${state.tempRoot}`);
    }
  } else {
    result.profileRemoved = true;
    result.vaultRemoved = true;
    result.lockRemoved = true;
    result.tempRootRemoved = true;
  }
  result.ok = result.errors.length === 0;
  return result;
}

function cleanupActive() {
  if (!activeCleanupPromise) {
    activeCleanupPromise = cleanupResources(active, {
      redact: (text) => redactText(text),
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
      process.stderr.write(`cleanup failed: ${cleanup.errors.join("; ")}
`);
    }
  } catch (error) {
    process.stderr.write(`cleanup failed: ${redactText(error?.message || error)}
`);
  } finally {
    process.exit(exitCode);
  }
}

function fileRevision(bytes) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes), "utf8");
  const digest = crypto.createHash("sha256").update(buffer).digest("hex");
  return `${digest} (${buffer.length} bytes)`;
}

const FIXTURE = Object.freeze({
  "inbox.org": [
    "#+TODO: INBOX TODO NEXT ACTIVE WAITING | DONE CANCELLED\r\n",
    "#+FILETAGS: :inbox:\r\n",
    "# keep inbox bytes café ☕ — CRLF\r\n",
    "* INBOX Seed inbox :seed:\r\n",
    ":PROPERTIES:\r\n",
    ":ID: task-seed\r\n",
    ":END:\r\n",
    "* TODO Project launch\r\n",
    ":PROPERTIES:\r\n",
    ":ID: project-launch\r\n",
    ":EXP_TYPE: project\r\n",
    ":END:\r\n",
  ].join(""),
  "work.org": [
    "#+TITLE: Work\n",
    "#+TODO: TODO NEXT ACTIVE WAITING | DONE CANCELLED\n",
    "# keep work bytes — Unicode ✓\n",
    "* TODO Work task :ops:\n",
    ":PROPERTIES:\n",
    ":ID: task-work\n",
    ":END:\n",
    "#+BEGIN_SRC txt\n",
    "literal <keep> & bytes\n",
    "#+END_SRC\n",
  ].join(""),
});

const VIRTUAL_KEYS = {
  Enter: 13,
  Escape: 27,
  Tab: 9,
  Space: 32,
  Backspace: 8,
  ArrowDown: 40,
  ArrowUp: 38,
  ArrowLeft: 37,
  ArrowRight: 39,
  Slash: 191,
  Semicolon: 186,
  Minus: 189,
  Equal: 187,
  Comma: 188,
  Period: 190,
  BracketLeft: 219,
  BracketRight: 221,
  Quote: 222,
  Backquote: 192,
  Backslash: 220,
};

const MODIFIERS = { Alt: 1, Ctrl: 2, Meta: 4, Shift: 8 };

function modifierMask(names = []) {
  let mask = 0;
  for (const name of names) mask |= MODIFIERS[name] || 0;
  return mask;
}

function virtualKey(key, code) {
  if (VIRTUAL_KEYS[code]) return VIRTUAL_KEYS[code];
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  if (/^Digit[0-9]$/.test(code)) return code.charCodeAt(5);
  if (key && key.length === 1) return key.toUpperCase().charCodeAt(0);
  return 0;
}

const SHIFTED_PUNCTUATION = {
  "~": ["Backquote", "`"],
  "!": ["Digit1", "1"],
  "@": ["Digit2", "2"],
  "#": ["Digit3", "3"],
  $: ["Digit4", "4"],
  "%": ["Digit5", "5"],
  "^": ["Digit6", "6"],
  "&": ["Digit7", "7"],
  "*": ["Digit8", "8"],
  "(": ["Digit9", "9"],
  ")": ["Digit0", "0"],
  _: ["Minus", "-"],
  "+": ["Equal", "="],
  "{": ["BracketLeft", "["],
  "}": ["BracketRight", "]"],
  "|": ["Backslash", "\\"],
  ":": ["Semicolon", ";"],
  '"': ["Quote", "'"],
  "<": ["Comma", ","],
  ">": ["Period", "."],
  "?": ["Slash", "/"],
};

const PLAIN_PUNCTUATION = {
  " ": "Space",
  "-": "Minus",
  "=": "Equal",
  "[": "BracketLeft",
  "]": "BracketRight",
  "\\": "Backslash",
  ";": "Semicolon",
  "'": "Quote",
  ",": "Comma",
  ".": "Period",
  "/": "Slash",
  "`": "Backquote",
};

function characterKey(ch) {
  if (/^[a-z]$/.test(ch)) {
    const upper = ch.toUpperCase();
    return {
      key: ch,
      code: `Key${upper}`,
      modifiers: [],
      virtualKey: upper.charCodeAt(0),
    };
  }
  if (/^[A-Z]$/.test(ch)) {
    return {
      key: ch,
      code: `Key${ch}`,
      modifiers: ["Shift"],
      virtualKey: ch.charCodeAt(0),
    };
  }
  if (/^[0-9]$/.test(ch)) {
    return {
      key: ch,
      code: `Digit${ch}`,
      modifiers: [],
      virtualKey: ch.charCodeAt(0),
    };
  }
  if (SHIFTED_PUNCTUATION[ch]) {
    const [code, base] = SHIFTED_PUNCTUATION[ch];
    return {
      key: ch,
      code,
      modifiers: ["Shift"],
      virtualKey: virtualKey(base, code),
    };
  }
  if (PLAIN_PUNCTUATION[ch]) {
    const code = PLAIN_PUNCTUATION[ch];
    return {
      key: ch,
      code,
      modifiers: [],
      virtualKey: virtualKey(ch === " " ? " " : ch, code),
    };
  }
  throw new Error(`unsupported synthetic key character: ${JSON.stringify(ch)}`);
}

class CdpConnection {
  constructor(socket, options = {}) {
    this.socket = socket;
    this.commandTimeoutMs =
      Number(options.commandTimeoutMs) > 0
        ? Number(options.commandTimeoutMs)
        : CDP_COMMAND_TIMEOUT_MS;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.apiCalls = [];
    this.pageRequests = [];
    this.inputMethods = new Set();
    this.inputKeyDowns = 0;
    this.inputRawKeyDowns = 0;
    this.inputKeyUps = 0;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id === undefined) {
        const entry = {
          sessionId: message.sessionId || null,
          method: message.method,
          params: message.params || {},
        };
        this.events.push(entry);
        this.recordEvent(entry);
        return;
      }
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(message.error.message || "CDP error"));
      } else {
        pending.resolve(message.result || {});
      }
    });
    socket.addEventListener("close", () => {
      for (const [id, pending] of Array.from(this.pending.entries())) {
        this.pending.delete(id);
        pending.reject(new Error("CDP socket closed"));
      }
    });
  }

  recordEvent(event) {
    if (event.method === "Network.requestWillBeSent") {
      const url = String(event.params.request?.url || "");
      if (/^https?:/.test(url)) {
        this.pageRequests.push({
          sessionId: event.sessionId,
          origin: (() => {
            try {
              return new URL(url).origin;
            } catch {
              return "invalid";
            }
          })(),
        });
      }
      if (!url.endsWith("/api")) return;
      try {
        const body = JSON.parse(event.params.request?.postData || "{}");
        if (typeof body.method !== "string") return;
        this.apiCalls.push({
          sessionId: event.sessionId,
          method: body.method,
          params: body.params && typeof body.params === "object" ? body.params : {},
        });
      } catch {
        // Malformed or non-JSON loopback requests are not RPC calls.
      }
    }
  }

  send(method, params = {}, sessionId = null, options = {}) {
    if (method.startsWith("Input.")) {
      this.inputMethods.add(method);
      if (method !== "Input.dispatchKeyEvent") {
        return Promise.reject(
          new Error(`pointer or non-key input method is forbidden: ${method}`)
        );
      }
      if (params.type === "keyDown") this.inputKeyDowns += 1;
      if (params.type === "rawKeyDown") this.inputRawKeyDowns += 1;
      if (params.type === "keyUp") this.inputKeyUps += 1;
    }
    const timeoutMs =
      Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : this.commandTimeoutMs;
    const id = this.nextId;
    this.nextId += 1;
    const message = { id, method, params };
    if (sessionId) message.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        reject(new Error(`CDP command ${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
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

const READ_METHODS = new Set([
  "system.ping",
  "system.commands",
  "system.capabilities",
  "mutations.retry_scope",
  "vault.snapshot",
  "vault.files",
  "view.query",
  "node.detail",
  "search.query",
  "diagnostics.list",
  "changes.subscribe",
  "changes.poll",
]);

const MUTATION_METHODS = new Set([
  "node.create",
  "inbox.capture",
  "node.edit_title",
  "node.set_parent",
  "node.complete",
  "node.reopen",
  "history.undo",
  "history.redo",
]);

const EXPECTED_APPLY_METHODS = [
  ["node.create", "browser-capture"],
  ["node.edit_title", "browser-preview"],
  ["node.set_parent", "browser-preview"],
  ["node.complete", "browser-preview"],
  ["history.undo", "browser-preview"],
  ["history.redo", "browser-preview"],
  ["node.reopen", "browser-preview"],
  ["node.edit_title", "browser-preview"],
];

const UNVERIFIED = [
  "Safari/WebKit browsers on macOS or iOS were not launched or exercised.",
  "Firefox/Gecko browsers were not launched or exercised.",
  "Chromium on Linux or Windows and native Android/iOS mobile browsers were not run.",
  "Physical keyboard hardware, non-US layouts, native key repeat and browser/OS dead keys were not exercised; input used synthetic CDP US-English key events.",
  "Real OS IME composition/input sources (Japanese, Chinese, Korean, SCIM, AltGr) were not switched or exercised.",
  "macOS VoiceOver and other screen readers were not launched or observed.",
  "Native browser/OS accelerator interception (tab/window shortcuts, native zoom menu, browser chrome) was not observed.",
  "Touch, pointer drag, mobile soft keyboards and coarse-pointer interaction were not exercised; this run forbids pointer input.",
  "Native file pickers, native permission prompts, OS clipboard and native browser restore/session behavior were not exercised.",
];

function sanitizedCall(call) {
  const params = call.params || {};
  if (call.method === "command.preview") {
    const inner = params.params && typeof params.params === "object" ? params.params : {};
    return {
      method: call.method,
      command: params.command || null,
      preview_params: {
        id: inner.id ?? null,
        title: inner.title ?? null,
        state: inner.state ?? null,
        priority: inner.priority ?? null,
        path: inner.path ?? null,
        parent: inner.parent ?? null,
        expected_revision: inner.expected_revision ?? null,
        expected_revisions: inner.expected_revisions ?? null,
        completed_at: inner.completed_at ?? null,
        has_retry_scope: Object.prototype.hasOwnProperty.call(params, "retry_scope"),
        has_retry_key: Object.prototype.hasOwnProperty.call(params, "retry_key"),
        has_actor_label: Object.prototype.hasOwnProperty.call(params, "actor_label"),
      },
    };
  }
  if (MUTATION_METHODS.has(call.method)) {
    const summary = {
      method: call.method,
      has_retry_scope: typeof params.retry_scope === "string" && params.retry_scope.length > 0,
      has_retry_key: typeof params.retry_key === "string" && params.retry_key.length > 0,
      actor_label: typeof params.actor_label === "string" ? params.actor_label : null,
    };
    for (const key of [
      "id",
      "path",
      "parent",
      "title",
      "state",
      "priority",
      "expected_revision",
      "expected_revisions",
      "completed_at",
    ]) {
      if (params[key] !== undefined) summary[key] = params[key];
    }
    return summary;
  }
  return { method: call.method };
}

function formatBytes(bytes) {
  return {
    bytes: Buffer.byteLength(bytes, "utf8"),
    revision: fileRevision(bytes),
    text: bytes,
  };
}

async function main() {
  if (process.platform !== "darwin") {
    throw new Error(
      "keyboard_browser.mjs requires macOS VaultMutations (--lock-dir) writes and headless Chrome"
    );
  }
  const binary = path.resolve(arg("--binary", process.env.EXP_WEB_BINARY || DEFAULT_BINARY));
  const chrome = arg("--chrome", findChrome() || "");
  if (!fs.existsSync(binary)) {
    throw new Error(
      `served release example missing at ${binary}; run: nix develop -c cargo build --release --locked -p exponential-daemon --example web`
    );
  }
  if (!chrome || !fs.existsSync(chrome)) {
    throw new Error("no Chrome/Chromium executable found; set CHROME_PATH or pass --chrome");
  }

  const assertions = [];
  const keySequence = [];
  const report = {
    ok: false,
    browser: null,
    host: null,
    input: null,
    fixture: null,
    checks: { focus: {} },
    unverified: UNVERIFIED,
    cleanup: null,
  };
  let failure = null;
  let token = null;
  let root = null;
  let vault = null;
  let lock = null;
  let profile = null;
  let inboxPath = null;
  let workPath = null;
  let server = null;
  let chromeProcess = null;
  let socket = null;
  let cdp = null;
  let page = null;
  const redact = (text) => redactText(text, token);
  const expect = (name, condition, detail) => {
    const entry = { name, pass: Boolean(condition) };
    if (detail !== undefined) entry.detail = detail;
    assertions.push(entry);
    return Boolean(condition);
  };

  try {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "exp-web-keyboard-browser-"));
    active.tempRoot = root;
    vault = path.join(root, "vault");
    lock = path.join(root, "state");
    profile = path.join(root, "chrome-profile");
    inboxPath = path.join(vault, "inbox.org");
    workPath = path.join(vault, "work.org");
    active.paths = { vault, lock, profile };
    fs.mkdirSync(vault, { recursive: true });
    fs.mkdirSync(lock, { mode: 0o700 });
    fs.chmodSync(lock, 0o700);
    fs.mkdirSync(profile, { recursive: true });
    for (const [name, text] of Object.entries(FIXTURE)) {
      fs.writeFileSync(path.join(vault, name), text);
    }
    const lockMode = `0${(fs.statSync(lock).mode & 0o777).toString(8)}`;
    expect("lock directory mode is 0700", lockMode === "0700", lockMode);

    server = spawn(binary, ["--vault", vault, "--lock-dir", lock], {
      detached: true,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    active.server = server;
    let serverOut = "";
    let serverErr = "";
    server.stderr.on("data", (chunk) => {
      serverErr += chunk.toString();
    });
    let baseUrl = null;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new Error(
              `web example did not print URL/token: ${redact(serverOut)} ${redact(serverErr)}`
            )
          ),
        15000
      );
      server.stdout.on("data", (chunk) => {
        serverOut += chunk.toString();
        const url = /Open (http:\/\/[^\s]+)/.exec(serverOut);
        const secret = /Web access token: (.+)/.exec(serverOut);
        if (url && secret && !baseUrl) {
          baseUrl = url[1];
          token = secret[1].trim();
          active.token = token;
          clearTimeout(timer);
          resolve();
        }
      });
      server.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      server.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`web example exited ${code}: ${redact(serverErr || serverOut)}`));
      });
    });

    chromeProcess = spawn(
      chrome,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--disable-extensions",
        "--disable-default-apps",
        "--metrics-recording-only",
        "--mute-audio",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "about:blank",
      ],
      { detached: true, env: process.env, stdio: ["ignore", "ignore", "pipe"] }
    );
    active.chrome = chromeProcess;
    let chromeErr = "";
    const wsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Chrome did not expose DevTools: ${chromeErr.slice(-1000)}`)),
        20000
      );
      chromeProcess.stderr.on("data", (chunk) => {
        chromeErr += chunk.toString();
        const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(chromeErr);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      chromeProcess.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    socket = await openWebSocket(wsUrl, {
      timeoutMs: WEBSOCKET_OPEN_TIMEOUT_MS,
    });
    active.socket = socket;
    cdp = new CdpConnection(socket);
    active.cdp = cdp;
    const version = await cdp.send("Browser.getVersion");

    const created = await cdp.send("Target.createTarget", { url: "about:blank" });
    const attached = await cdp.send("Target.attachToTarget", {
      targetId: created.targetId,
      flatten: true,
    });
    page = { targetId: created.targetId, sid: attached.sessionId };
    await cdp.send("Page.enable", {}, page.sid);
    await cdp.send("Runtime.enable", {}, page.sid);
    await cdp.send("Network.enable", {}, page.sid);
    await cdp.send(
      "Emulation.setDeviceMetricsOverride",
      { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
      page.sid
    );

    let osVersion = null;
    let osBuild = null;
    try {
      osVersion = execFileSync("/usr/bin/sw_vers", ["-productVersion"], {
        encoding: "utf8",
      }).trim();
      osBuild = execFileSync("/usr/bin/sw_vers", ["-buildVersion"], {
        encoding: "utf8",
      }).trim();
    } catch {
      osVersion = null;
    }
    let rustVersion = null;
    try {
      rustVersion = execFileSync("rustc", ["--version"], { encoding: "utf8" }).trim();
    } catch {
      rustVersion = null;
    }
    report.browser = {
      executable: chrome,
      product: version.product || null,
      revision: version.revision || null,
      userAgent: version.userAgent || null,
      protocolVersion: version.protocolVersion || null,
      jsVersion: version.jsVersion || null,
      headless: true,
      ephemeralProfile: true,
    };
    report.host = {
      platform: process.platform,
      arch: process.arch,
      osVersion,
      osBuild,
      node: process.version,
      rust: rustVersion,
    };

    const evaluate = async (expression, options = {}) => {
      const result = await cdp.send(
        "Runtime.evaluate",
        {
          expression,
          returnByValue: true,
          awaitPromise: options.awaitPromise !== false,
          userGesture: Boolean(options.userGesture),
        },
        page.sid
      );
      if (result.exceptionDetails) {
        throw new Error(
          result.exceptionDetails.exception?.description ||
            result.exceptionDetails.text ||
            "evaluation failed"
        );
      }
      return result.result ? result.result.value : null;
    };
    const waitUntil = async (label, predicate, timeout = 10000) => {
      const deadline = Date.now() + timeout;
      let lastError = null;
      for (;;) {
        try {
          if (await predicate()) return true;
        } catch (error) {
          lastError = error;
        }
        if (Date.now() > deadline) {
          throw new Error(
            `timed out waiting for ${label}${lastError ? ` (${lastError.message})` : ""}`
          );
        }
        await sleep(40);
      }
    };
    const waitFor = async (label, expression, timeout = 10000) =>
      waitUntil(label, () => evaluate(expression), timeout);

    const dispatchKey = async (key, code, modifierNames = [], options = {}) => {
      const modifiers = modifierMask(modifierNames);
      const base = {
        key,
        code,
        modifiers,
        windowsVirtualKeyCode: options.virtualKey ?? virtualKey(key, code),
      };
      if (options.text !== undefined) {
        base.text = options.text;
        base.unmodifiedText = options.text;
      }
      if (options.commands) base.commands = options.commands;
      const type = options.raw ? "rawKeyDown" : "keyDown";
      await cdp.send("Input.dispatchKeyEvent", { type, ...base }, page.sid);
      await cdp.send(
        "Input.dispatchKeyEvent",
        {
          type: "keyUp",
          key,
          code,
          modifiers,
          windowsVirtualKeyCode: base.windowsVirtualKeyCode,
        },
        page.sid
      );
    };
    const press = async (key, code, modifierNames = [], options = {}) =>
      dispatchKey(key, code, modifierNames, options);
    const enter = async (modifierNames = []) =>
      dispatchKey("Enter", "Enter", modifierNames, { text: "\r" });
    const typeText = async (text) => {
      for (const ch of text) {
        const info = characterKey(ch);
        await dispatchKey(info.key, info.code, info.modifiers, {
          text: ch,
          virtualKey: info.virtualKey,
        });
      }
    };
    const selectAll = async () => {
      await dispatchKey("a", "KeyA", ["Meta"], {
        raw: true,
        commands: ["selectAll"],
      });
    };
    const focusSnapshot = async () =>
      evaluate(`(() => {
        const a = document.activeElement;
        const className = a && typeof a.className === "string" ? a.className : "";
        return {
          tag: a ? a.tagName : null,
          id: a ? a.id || null : null,
          className,
          text: a ? String(a.textContent || "").trim().slice(0, 120) : "",
          value: a && "value" in a ? String(a.value) : null,
          rowId: a && a.closest ? (a.closest(".exp-task-row")?.getAttribute("data-id") || null) : null,
          searchHitId: a && a.getAttribute ? a.getAttribute("data-hit-id") : null,
          detailTitle: a && a.classList ? a.classList.contains("exp-detail-title") : false,
          isBody: !a || a === document.body || a === document.documentElement,
          route: location.pathname + location.search,
          staleHidden: document.getElementById("stale") ? document.getElementById("stale").hidden : null,
          staleText: document.getElementById("stale") ? document.getElementById("stale").textContent : "",
          status: document.getElementById("status") ? document.getElementById("status").textContent : "",
          announcer: document.getElementById("announcer") ? document.getElementById("announcer").textContent : "",
          toastText: document.querySelector(".exp-toast") ? document.querySelector(".exp-toast").textContent : null,
          detailHeading: document.querySelector(".exp-detail-title") ? document.querySelector(".exp-detail-title").textContent : null,
        };
      })()`);
    const recordFocus = async (name) => {
      const snapshot = await focusSnapshot();
      report.checks.focus[name] = snapshot;
      return snapshot;
    };
    const activeId = async () => evaluate("document.activeElement ? document.activeElement.id : null");
    const activeRowId = async () =>
      evaluate(
        "document.activeElement && document.activeElement.closest ? (document.activeElement.closest('.exp-task-row')?.getAttribute('data-id') || null) : null"
      );
    const waitForActiveId = (label, id, timeout = 10000) =>
      waitUntil(label, async () => (await activeId()) === id, timeout);
    const waitForDetailHeading = (label, timeout = 10000) =>
      waitUntil(
        label,
        async () => {
          const snapshot = await focusSnapshot();
          return snapshot.detailTitle && !snapshot.isBody;
        },
        timeout
      );

    const vaultFiles = () => fs.readdirSync(vault).sort();
    const readVault = () => ({
      inbox: fs.readFileSync(inboxPath, "utf8"),
      work: fs.readFileSync(workPath, "utf8"),
    });
    const stages = {};
    const recordStage = (name) => {
      const current = readVault();
      const stage = {
        inboxOrg: formatBytes(current.inbox),
        workOrg: formatBytes(current.work),
        vaultFiles: vaultFiles(),
      };
      stages[name] = stage;
      report.checks.stages = stages;
      return { text: current, stage };
    };
    const apiCalls = () => cdp.apiCalls.filter((call) => call.sessionId === page.sid);
    const callsSince = (marker) => apiCalls().slice(marker);
    const mutationCallsSince = (marker) =>
      callsSince(marker).filter((call) => !READ_METHODS.has(call.method));

    const mutationsEnabled = /Editing: revision-checked title edits enabled/.test(serverOut);
    expect(
      "served release example runs with macOS VaultMutations coordination writes",
      mutationsEnabled
    );
    const initial = readVault();
    const initialStage = recordStage("initial");
    expect(
      "fixture bytes match representative CRLF/LF Unicode/comments/unsupported bytes",
      initial.inbox === FIXTURE["inbox.org"] &&
        initial.work === FIXTURE["work.org"] &&
        initial.inbox.includes("\r\n") &&
        initial.work.includes("\n") &&
        !initial.work.includes("\r\n") &&
        initial.inbox.includes("café ☕") &&
        initial.work.includes("✓") &&
        initial.work.includes("literal <keep> & bytes"),
      {
        files: vaultFiles(),
        inbox: initialStage.stage.inboxOrg.revision,
        work: initialStage.stage.workOrg.revision,
      }
    );

    await cdp.send("Page.navigate", { url: baseUrl + "/outline" }, page.sid);
    await waitFor("connection gate", "!!document.getElementById('token')");
    await evaluate("document.getElementById('token').focus(); true");
    await typeText(token);
    await enter();
    await waitFor(
      "connected status",
      "document.getElementById('status')?.textContent === 'Connected'",
      10000
    );
    await waitFor(
      "outline rows",
      "document.querySelectorAll('#view .exp-task-row').length >= 3",
      10000
    );
    await sleep(150);
    const flowStart = apiCalls().length;

    await press("j", "KeyJ");
    await waitUntil(
      "initial row focus",
      async () => (await activeRowId()) === "task-seed"
    );
    keySequence.push("j");
    const initialFocus = await recordFocus("initialKeyboardFocus");
    expect(
      "keyboard focus reaches first outline row without pointer",
      !initialFocus.isBody && initialFocus.rowId === "task-seed",
      initialFocus
    );

    // 1. Keyboard-only managed capture via c composer.
    keySequence.push("c");
    await press("c", "KeyC");
    await waitForActiveId("composer opens focused on title", "composer-title");
    const composerFocus = await recordFocus("composerOpen");
    expect(
      "composer focuses title input",
      composerFocus.id === "composer-title" && !composerFocus.isBody,
      composerFocus
    );
    keySequence.push("type Keyboard acceptance task");
    await typeText("Keyboard acceptance task");
    expect(
      "composer title receives keyboard typing",
      (await evaluate("document.getElementById('composer-title')?.value")) ===
        "Keyboard acceptance task"
    );
    keySequence.push("Tab", "Tab", "Enter", "Tab", "h");
    await press("Tab", "Tab");
    await press("Tab", "Tab");
    await waitForActiveId(
      "composer properties toggle focused",
      "composer-properties-toggle"
    );
    await enter();
    await waitFor("composer properties visible", "!!document.getElementById('composer-properties')");
    await waitForActiveId("composer state focused", "composer-state");
    await press("Tab", "Tab");
    await waitForActiveId("composer priority focused", "composer-priority");
    await typeText("h");
    await waitFor(
      "managed capture preview",
      "document.getElementById('composer-destination-preview')?.getAttribute('data-mode') === 'managed'"
    );
    const previewText = await evaluate(
      "document.getElementById('composer-destination-preview')?.textContent || ''"
    );
    expect(
      "capture footer previews managed create with fresh ID",
      previewText.includes("Managed task") &&
        previewText.includes("inbox.org") &&
        /fresh UUIDv7 ID/i.test(previewText),
      previewText
    );
    keySequence.push("Mod+Enter");
    await enter(["Meta"]);
    await waitUntil(
      "capture confirmed and composer closed",
      async () =>
        !(await evaluate("!!document.getElementById('composer-title')")) &&
        (await evaluate("document.getElementById('announcer')?.textContent || ''")).includes(
          "Created “Keyboard acceptance task”"
        )
    );
    await waitUntil(
      "capture bytes appended",
      () => fs.readFileSync(inboxPath, "utf8") !== initial.inbox
    );
    const captureCurrent = readVault();
    const capturedBlockMatch =
      /\* INBOX \[#A\] Keyboard acceptance task\r\n:PROPERTIES:\r\n:ID: ([0-9a-f-]+)\r\n:EXP_TYPE: task\r\n:END:\r\n$/.exec(
        captureCurrent.inbox
      );
    const capturedId = capturedBlockMatch ? capturedBlockMatch[1] : null;
    const captureStage = recordStage("capture");
    const captureExpectedBlock = capturedId
      ? `* INBOX [#A] Keyboard acceptance task\r\n:PROPERTIES:\r\n:ID: ${capturedId}\r\n:EXP_TYPE: task\r\n:END:\r\n`
      : "";
    const UUID_V7 =
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(
      "capture appends exactly one managed task with UUIDv7 and preserves work.org",
      Boolean(
        capturedId &&
          UUID_V7.test(capturedId) &&
          captureCurrent.inbox === initial.inbox + captureExpectedBlock &&
          captureCurrent.work === initial.work &&
          captureCurrent.inbox.split(`:ID: ${capturedId}`).length === 2
      ),
      {
        capturedId,
        inbox: captureStage.stage.inboxOrg.revision,
        work: captureStage.stage.workOrg.revision,
      }
    );
    await waitUntil(
      "capture restores row focus",
      async () => (await activeRowId()) === "task-seed"
    );
    const afterCaptureFocus = await recordFocus("afterCapture");
    expect(
      "composer close restores invoking row focus",
      !afterCaptureFocus.isBody && afterCaptureFocus.rowId === "task-seed",
      afterCaptureFocus
    );

    // 2. Keyboard-only find via / search and Enter on the result.
    keySequence.push("/");
    await press("/", "Slash");
    await waitForActiveId("search input focused", "search-input");
    const searchFocus = await recordFocus("searchOpen");
    expect(
      "slash opens global search focused on search input",
      searchFocus.id === "search-input" &&
        searchFocus.route.startsWith("/search") &&
        !searchFocus.isBody,
      searchFocus
    );
    keySequence.push("type Keyboard acceptance", "Enter", "Tab x3", "Enter");
    await typeText("Keyboard acceptance");
    await waitUntil(
      "search result rendered for captured task",
      () => evaluate(`!document.getElementById("search-input") ? false : [...document.querySelectorAll(".exp-search-hit-open")].some((button) => button.getAttribute("data-hit-id") === ${JSON.stringify(capturedId)})`),
      8000
    );
    const searchText = await evaluate(
      "document.querySelector('.exp-search-hit-open')?.textContent || ''"
    );
    expect(
      "search finds captured task title",
      searchText.includes("Keyboard acceptance task"),
      searchText
    );
    await enter();
    await sleep(120);
    const tabFocuses = [];
    for (let step = 0; step < 5; step += 1) {
      const snapshot = await focusSnapshot();
      tabFocuses.push({ step, id: snapshot.id, className: snapshot.className, searchHitId: snapshot.searchHitId });
      if (snapshot.className.includes("exp-search-hit-open")) break;
      await press("Tab", "Tab");
      await sleep(60);
    }
    const focusOnHit = await focusSnapshot();
    expect(
      "Tab traversal focuses search result button",
      focusOnHit.className.includes("exp-search-hit-open") &&
        focusOnHit.searchHitId === capturedId,
      tabFocuses
    );
    await enter();
    await waitUntil(
      "detail opens after activating search result",
      async () =>
        (await evaluate("location.pathname")) === `/tasks/${capturedId}` &&
        Boolean(await evaluate("!!document.querySelector('.exp-detail-title')")),
      10000
    );
    await waitForDetailHeading("detail heading focused after open");
    const detailOpenFocus = await recordFocus("detailOpen");
    expect(
      "detail open focuses detail heading and reads match search",
      detailOpenFocus.detailTitle &&
        detailOpenFocus.detailHeading === "Keyboard acceptance task" &&
        !detailOpenFocus.isBody,
      detailOpenFocus
    );
    const afterSearchRead = recordStage("afterSearchOpen");
    expect(
      "search and detail open wrote zero bytes",
      afterSearchRead.text.inbox === captureCurrent.inbox &&
        afterSearchRead.text.work === initial.work
    );

    // 3. Edit title with e + select-all + Mod+Enter.
    keySequence.push("e", "Mod+A", "type Keyboard acceptance renamed", "Mod+Enter");
    await press("e", "KeyE");
    await waitForActiveId("title editor focused", "edit-title");
    const editFocus = await recordFocus("editTitleOpen");
    expect(
      "e opens focused title editor with current title",
      editFocus.id === "edit-title" &&
        editFocus.value === "Keyboard acceptance task" &&
        !editFocus.isBody,
      editFocus
    );
    await selectAll();
    const selection = await evaluate(`(() => {
      const input = document.getElementById("edit-title");
      return [input.selectionStart, input.selectionEnd, input.value.length];
    })()`);
    expect(
      "Mod+A selects full title editor text",
      selection[0] === 0 && selection[1] === selection[2],
      selection
    );
    await typeText("Keyboard acceptance renamed");
    await enter(["Meta"]);
    await waitUntil(
      "title edit confirmed and heading updated",
      async () =>
        (await evaluate("document.getElementById('announcer')?.textContent || ''")) ===
          "Saved." &&
        (await evaluate("document.querySelector('.exp-detail-title')?.textContent || ''")) ===
          "Keyboard acceptance renamed",
      10000
    );
    await waitForDetailHeading("title edit restores detail heading focus");
    const titleStage = recordStage("titleEdit");
    const expectedTitleInbox = captureCurrent.inbox.replace(
      "* INBOX [#A] Keyboard acceptance task\r\n",
      "* INBOX [#A] Keyboard acceptance renamed\r\n"
    );
    expect(
      "title edit changes only intended title bytes and preserves ID/work",
      expectedTitleInbox !== captureCurrent.inbox &&
        titleStage.text.inbox === expectedTitleInbox &&
        titleStage.text.work === initial.work &&
        titleStage.text.inbox.includes(`:ID: ${capturedId}\r\n`) &&
        titleStage.text.inbox.split(`:ID: ${capturedId}`).length === 2
    );
    const titleFocus = await recordFocus("afterTitleSave");
    expect(
      "title save restores detail heading focus",
      titleFocus.detailTitle && !titleFocus.isBody,
      titleFocus
    );

    // 4. Move to project heading with m p picker and keyboard selection.
    keySequence.push("m p", "ArrowDown", "Enter");
    await press("m", "KeyM");
    await press("p", "KeyP");
    await waitUntil(
      "move picker opens on first option",
      async () =>
        (await evaluate("document.querySelectorAll('.exp-structure-option').length")) >= 2 &&
        (await evaluate("document.activeElement?.getAttribute('role')")) === "option"
    );
    const pickerFocus = await recordFocus("pickerOpen");
    const optionLabels = await evaluate(
      "[...document.querySelectorAll('.exp-structure-option')].map((b) => b.textContent.trim())"
    );
    expect(
      "move picker focuses first option and lists project heading",
      pickerFocus.className.includes("exp-structure-option") &&
        pickerFocus.text === "Move under Seed inbox" &&
        optionLabels.includes("Move under Project launch") &&
        !pickerFocus.isBody,
      { pickerFocus, optionLabels }
    );
    await press("ArrowDown", "ArrowDown");
    await waitUntil(
      "project option selected for move",
      async () =>
        (await evaluate("document.activeElement?.textContent || ''")).trim() ===
        "Move under Project launch"
    );
    await enter();
    const expectedMovedInbox = titleStage.text.inbox.replace(
      "* INBOX [#A] Keyboard acceptance renamed\r\n",
      "** INBOX [#A] Keyboard acceptance renamed\r\n"
    );
    await waitUntil(
      "move confirmed bytes",
      () =>
        fs.readFileSync(inboxPath, "utf8") === expectedMovedInbox &&
        fs.readFileSync(workPath, "utf8") === initial.work,
      10000
    );
    await waitForDetailHeading("move restores detail heading focus");
    const moveStage = recordStage("moveToProject");
    expect(
      "move demotes only task headline under Project launch and preserves IDs/work",
      moveStage.text.inbox === expectedMovedInbox &&
        moveStage.text.work === initial.work &&
        moveStage.text.inbox.includes(`:ID: ${capturedId}\r\n`) &&
        moveStage.text.inbox.includes(":ID: project-launch\r\n")
    );
    const moveFocus = await recordFocus("afterMove");
    expect(
      "move restores detail heading focus",
      moveFocus.detailTitle && !moveFocus.isBody,
      moveFocus
    );

    // 5. Complete, undo, redo and reopen from detail with x and Mod+Z / Mod+Shift+Z.
    keySequence.push("x", "Mod+Z", "Mod+Shift+Z", "x");
    const logEntry = (toState, fromState, stamp) =>
      `- State ${`"${toState}"`.padEnd(12)} from ${`"${fromState}"`.padEnd(12)} [${stamp}]`;
    await press("x", "KeyX");
    await waitUntil(
      "complete confirmed",
      async () =>
        (await evaluate("document.getElementById('announcer')?.textContent || ''")).includes(
          "Completed “Keyboard acceptance renamed”."
        ) &&
        fs
          .readFileSync(inboxPath, "utf8")
          .includes("** DONE [#A] Keyboard acceptance renamed\r\n"),
      10000
    );
    const completedCurrent = readVault();
    const closedMatch = /^CLOSED: \[(\d{4}-\d{2}-\d{2} [A-Z][a-z]{2} \d{2}:\d{2})\]\r$/m.exec(
      completedCurrent.inbox
    );
    const completeStamp = closedMatch ? closedMatch[1] : null;
    const expectedCompletedInbox = completeStamp
      ? moveStage.text.inbox.replace(
          `** INBOX [#A] Keyboard acceptance renamed\r\n:PROPERTIES:\r\n:ID: ${capturedId}\r\n:EXP_TYPE: task\r\n:END:\r\n`,
          `** DONE [#A] Keyboard acceptance renamed\r\nCLOSED: [${completeStamp}]\r\n:PROPERTIES:\r\n:ID: ${capturedId}\r\n:EXP_TYPE: task\r\n:END:\r\n:LOGBOOK:\r\n${logEntry("DONE", "INBOX", completeStamp)}\r\n:END:\r\n`
        )
      : "";
    const completeStage = recordStage("completed");
    expect(
      "completion writes only keyword, CLOSED, LOGBOOK spans and preserves ID/work",
      Boolean(
        completeStamp &&
          completeStage.text.inbox === expectedCompletedInbox &&
          completeStage.text.work === initial.work &&
          completeStage.text.inbox.split(`:ID: ${capturedId}`).length === 2
      ),
      {
        stamp: completeStamp,
        inbox: completeStage.stage.inboxOrg.revision,
      }
    );
    await waitUntil(
      "completion restores detail heading focus with undo toast",
      async () => {
        const snapshot = await focusSnapshot();
        return (
          snapshot.detailTitle &&
          !snapshot.isBody &&
          Boolean(snapshot.toastText) &&
          snapshot.toastText.includes("Completed “Keyboard acceptance renamed”") &&
          snapshot.toastText.includes("Undo")
        );
      }
    );
    const completeFocus = await recordFocus("afterComplete");
    expect(
      "completion keeps focus on detail heading and toast does not steal focus",
      completeFocus.detailTitle &&
        !completeFocus.isBody &&
        completeFocus.toastText.includes("Undo"),
      completeFocus
    );

    await press("z", "KeyZ", ["Meta"]);
    await waitUntil(
      "undo complete confirmed",
      async () =>
        (await evaluate("document.getElementById('announcer')?.textContent || ''")).includes(
          "Undid Complete task."
        ) && fs.readFileSync(inboxPath, "utf8") === moveStage.text.inbox,
      10000
    );
    const undoStage = recordStage("undoComplete");
    expect(
      "Mod+Z restores exact pre-completion bytes and preserves work/ID",
      undoStage.text.inbox === moveStage.text.inbox &&
        undoStage.text.work === initial.work &&
        undoStage.text.inbox.split(`:ID: ${capturedId}`).length === 2
    );
    await waitForDetailHeading("undo restores detail heading focus");
    const undoFocus = await recordFocus("afterUndo");
    expect(
      "undo restores detail heading focus and dismisses toast",
      undoFocus.detailTitle && !undoFocus.isBody && undoFocus.toastText === null,
      undoFocus
    );

    await press("z", "KeyZ", ["Meta", "Shift"]);
    await waitUntil(
      "redo complete confirmed",
      async () =>
        (await evaluate("document.getElementById('announcer')?.textContent || ''")).includes(
          "Redid Complete task."
        ) && fs.readFileSync(inboxPath, "utf8") === completeStage.text.inbox,
      10000
    );
    const redoStage = recordStage("redoComplete");
    expect(
      "Mod+Shift+Z restores exact completed bytes",
      redoStage.text.inbox === completeStage.text.inbox &&
        redoStage.text.work === initial.work
    );
    const redoFocus = await recordFocus("afterRedo");
    expect(
      "redo restores detail heading focus",
      redoFocus.detailTitle && !redoFocus.isBody,
      redoFocus
    );

    await press("x", "KeyX");
    await waitUntil(
      "reopen confirmed",
      async () =>
        (await evaluate("document.getElementById('announcer')?.textContent || ''")).includes(
          "Reopened “Keyboard acceptance renamed”."
        ) &&
        fs
          .readFileSync(inboxPath, "utf8")
          .includes("** INBOX [#A] Keyboard acceptance renamed\r\n"),
      10000
    );
    const reopenedCurrent = readVault();
    const reopenLogMatch = /- State "INBOX"\s+from "DONE"\s+\[(\d{4}-\d{2}-\d{2} [A-Z][a-z]{2} \d{2}:\d{2})\]/.exec(
      reopenedCurrent.inbox
    );
    const reopenStamp = reopenLogMatch ? reopenLogMatch[1] : null;
    const expectedReopenedInbox =
      completeStamp && reopenStamp
        ? expectedCompletedInbox
            .replace(
              `** DONE [#A] Keyboard acceptance renamed\r\nCLOSED: [${completeStamp}]\r\n`,
              "** INBOX [#A] Keyboard acceptance renamed\r\n"
            )
            .replace(
              `:LOGBOOK:\r\n${logEntry("DONE", "INBOX", completeStamp)}\r\n`,
              `:LOGBOOK:\r\n${logEntry("INBOX", "DONE", reopenStamp)}\r\n${logEntry("DONE", "INBOX", completeStamp)}\r\n`
            )
        : "";
    const reopenStage = recordStage("reopened");
    expect(
      "reopen removes CLOSED, prepends LOGBOOK entry and preserves ID/work",
      Boolean(
        reopenStamp &&
          reopenStage.text.inbox === expectedReopenedInbox &&
          reopenStage.text.work === initial.work &&
          reopenStage.text.inbox.split(`:ID: ${capturedId}`).length === 2
      ),
      {
        stamp: reopenStamp,
        inbox: reopenStage.stage.inboxOrg.revision,
      }
    );
    await waitUntil(
      "reopen restores detail heading focus with toast",
      async () => {
        const snapshot = await focusSnapshot();
        return (
          snapshot.detailTitle &&
          !snapshot.isBody &&
          Boolean(snapshot.toastText) &&
          snapshot.toastText.includes("Reopened “Keyboard acceptance renamed”")
        );
      }
    );
    const reopenFocus = await recordFocus("afterReopen");
    expect(
      "reopen keeps focus on detail heading",
      reopenFocus.detailTitle && !reopenFocus.isBody,
      reopenFocus
    );

    // 6. Stale conflict: external edit, keyboard attempts refused with zero RPCs/writes,
    // explicit Reload via command line, explicit retry succeeds without auto-retry.
    const staleBefore = apiCalls().length;
    const externalStageBytes =
      reopenStage.text.inbox + "# external edit café ☕ ✓\r\n";
    fs.writeFileSync(inboxPath, externalStageBytes);
    await waitUntil(
      "background revision probe marks stale",
      async () =>
        (await evaluate("!document.getElementById('stale').hidden")) === true &&
        (await evaluate("document.getElementById('status')?.textContent || ''")).includes(
          "vault changed"
        ),
      9000
    );
    const staleFocus = await recordFocus("staleDetected");
    const staleProbeCalls = callsSince(staleBefore);
    expect(
      "stale detection is read-only and keeps detail focus",
      staleProbeCalls.every((call) => READ_METHODS.has(call.method)) &&
        staleProbeCalls.some((call) => call.method === "view.query") &&
        !staleFocus.isBody,
      staleProbeCalls.map((call) => call.method)
    );
    const staleBytesIntact =
      readVault().inbox === externalStageBytes && readVault().work === initial.work;
    expect("external bytes intact when stale detected", staleBytesIntact);

    keySequence.push("external edit inbox.org", "wait stale", "e", "m p", "x");
    const staleAttemptStart = apiCalls().length;
    for (const [label, keys] of [
      ["edit", [["e", "KeyE", []]]],
      ["move", [["m", "KeyM", []], ["p", "KeyP", []]]],
      ["complete", [["x", "KeyX", []]]],
    ]) {
      for (const [key, code, modifiers] of keys) {
        await press(key, code, modifiers);
      }
      await sleep(180);
      const snapshot = await focusSnapshot();
      report.checks.focus[`staleAttempt_${label}`] = snapshot;
      expect(
        `stale ${label} attempt refused without RPC, write, or body focus`,
        snapshot.announcer.toLowerCase().includes("stale") &&
          snapshot.detailTitle &&
          !snapshot.isBody &&
          fs.readFileSync(inboxPath, "utf8") === externalStageBytes &&
          fs.readFileSync(workPath, "utf8") === initial.work &&
          (await evaluate("document.querySelectorAll('.exp-structure-option').length")) === 0 &&
          (await evaluate("document.activeElement?.id")) !== "edit-title",
        { announcer: snapshot.announcer, focus: snapshot.id || snapshot.className }
      );
    }
    const staleAttemptCalls = callsSince(staleAttemptStart);
    expect(
      "stale keyboard attempts send zero preview/apply/history or any RPCs",
      staleAttemptCalls.length === 0,
      staleAttemptCalls.map((call) => call.method)
    );

    const reloadStart = apiCalls().length;
    keySequence.push(":reload Enter");
    await press(":", "Semicolon", ["Shift"]);
    await waitForActiveId("command line palette focused", "palette-input");
    await typeText("reload");
    await waitUntil(
      "command line shows :reload",
      async () =>
        (await evaluate("document.getElementById('palette-input')?.value")) === ":reload"
    );
    await enter();
    await waitUntil(
      "explicit reload clears stale and reconnects detail",
      async () =>
        (await evaluate("document.getElementById('stale')?.hidden")) === true &&
        (await evaluate("document.getElementById('status')?.textContent")) === "Connected" &&
        (await evaluate("document.getElementById('palette-layer')?.hidden")) === true &&
        Boolean(await evaluate("!!document.querySelector('.exp-detail-title')")),
      10000
    );
    const reloadCalls = callsSince(reloadStart);
    const autoRetryObserved =
      staleAttemptCalls.length > 0 ||
      reloadCalls.some((call) => !READ_METHODS.has(call.method));
    expect(
      "explicit Reload is read-only, does not auto-retry, and preserves external bytes",
      !autoRetryObserved &&
        reloadCalls.some((call) => call.method === "system.ping") &&
        reloadCalls.some((call) => call.method === "node.detail") &&
        reloadCalls.some((call) => call.method === "view.query") &&
        readVault().inbox === externalStageBytes &&
        readVault().work === initial.work,
      reloadCalls.map((call) => call.method)
    );
    const afterReloadFocus = await recordFocus("afterStaleReload");
    expect(
      "explicit Reload leaves durable focus outside body",
      !afterReloadFocus.isBody,
      afterReloadFocus
    );

    const retryStart = apiCalls().length;
    keySequence.push("e", "Mod+A", "type Keyboard acceptance retried", "Mod+Enter");
    await press("e", "KeyE");
    await waitForActiveId("retry title editor opens", "edit-title", 8000);
    await selectAll();
    await typeText("Keyboard acceptance retried");
    await enter(["Meta"]);
    const expectedRetryInbox = externalStageBytes.replace(
      "* INBOX [#A] Keyboard acceptance renamed\r\n",
      "* INBOX [#A] Keyboard acceptance retried\r\n"
    );
    await waitUntil(
      "explicit retry confirmed",
      async () =>
        (await evaluate("document.getElementById('announcer')?.textContent || ''")) ===
          "Saved." &&
        (await evaluate("document.querySelector('.exp-detail-title')?.textContent || ''")) ===
          "Keyboard acceptance retried" &&
        fs.readFileSync(inboxPath, "utf8") === expectedRetryInbox &&
        fs.readFileSync(workPath, "utf8") === initial.work,
      10000
    );
    await waitForDetailHeading("retry restores detail heading focus");
    const retryStage = recordStage("staleRetry");
    expect(
      "explicit retry preserves external comment, changes only intended title bytes, keeps ID/work",
      retryStage.text.inbox === expectedRetryInbox &&
        expectedRetryInbox.includes("# external edit café ☕ ✓\r\n") &&
        retryStage.text.work === initial.work &&
        retryStage.text.inbox.split(`:ID: ${capturedId}`).length === 2 &&
        (await evaluate("document.getElementById('stale')?.hidden")) === true
    );
    const retryCalls = callsSince(retryStart);
    expect(
      "explicit retry uses preview before apply with fresh revision",
      retryCalls.some((call) => call.method === "command.preview" && call.params.command === "node.edit_title") &&
        retryCalls.some((call) => call.method === "node.edit_title"),
      retryCalls.map((call) => `${call.method}${call.params?.command ? `:${call.params.command}` : ""}`)
    );
    const retryFocus = await recordFocus("afterStaleRetry");
    expect(
      "explicit retry restores detail heading focus",
      retryFocus.detailTitle && !retryFocus.isBody,
      retryFocus
    );

    // 7. Picker cancel restores a durable detail trigger without writing bytes.
    keySequence.push("m p", "ArrowDown", "Esc");
    await press("m", "KeyM");
    await press("p", "KeyP");
    await waitUntil(
      "move picker reopened for cancel check",
      async () =>
        (await evaluate("document.querySelectorAll('.exp-structure-option').length")) >= 2 &&
        (await evaluate("document.activeElement?.getAttribute('role')")) === "option"
    );
    await press("ArrowDown", "ArrowDown");
    await waitUntil(
      "project option selected before cancel",
      async () =>
        (await evaluate("document.activeElement?.textContent || ''")).trim() ===
        "Move under Project launch"
    );
    await press("Escape", "Escape");
    await waitUntil(
      "picker cancelled with focus restored to detail surface",
      async () => {
        const snapshot = await focusSnapshot();
        return (
          (await evaluate("document.querySelectorAll('.exp-structure-option').length")) === 0 &&
          (snapshot.detailTitle || snapshot.id === "detail-state-trigger") &&
          !snapshot.isBody
        );
      }
    );
    const pickerCancelBytes = recordStage("pickerCancel");
    expect(
      "picker cancel writes zero bytes and preserves external bytes",
      pickerCancelBytes.text.inbox === expectedRetryInbox &&
        pickerCancelBytes.text.work === initial.work
    );
    const pickerCancelFocus = await recordFocus("pickerCancel");
    expect(
      "picker cancel restores detail surface focus",
      (pickerCancelFocus.detailTitle || pickerCancelFocus.id === "detail-state-trigger") &&
        !pickerCancelFocus.isBody,
      pickerCancelFocus
    );

    // 8. Detail close with Esc restores focus to the search hit; no bytes change.
    const closeStart = apiCalls().length;
    keySequence.push("Esc");
    await press("Escape", "Escape");
    await waitUntil(
      "Escape closes detail back to search",
      async () => {
        const route = await evaluate("location.pathname + location.search");
        return route.startsWith("/search") && route.includes("Keyboard");
      },
      10000
    );
    await waitUntil(
      "search hit focused after detail close",
      async () => {
        const snapshot = await focusSnapshot();
        return (
          snapshot.searchHitId === capturedId &&
          snapshot.className.includes("exp-search-hit-open") &&
          !snapshot.isBody
        );
      },
      6000
    );
    const closeFocus = await recordFocus("detailClose");
    expect(
      "Esc closes detail and restores focus to durable search result trigger",
      closeFocus.searchHitId === capturedId &&
        closeFocus.className.includes("exp-search-hit-open") &&
        !closeFocus.isBody,
      closeFocus
    );
    const closeCalls = callsSince(closeStart);
    expect(
      "detail close only reads current route and preserves bytes",
      closeCalls.every((call) => READ_METHODS.has(call.method)) &&
        readVault().inbox === expectedRetryInbox &&
        readVault().work === initial.work,
      closeCalls.map((call) => call.method)
    );

    const finalStage = recordStage("final");
    const allStages = Object.entries(stages);
    expect(
      "every stage keeps work.org exactly unchanged",
      allStages.every(([, stage]) => stage.workOrg.text === initial.work),
      allStages.map(([name]) => name)
    );
    expect(
      "no stray vault files written at any stage",
      allStages.every(
        ([, stage]) => stage.vaultFiles.length === 2 && stage.vaultFiles.join(",") === "inbox.org,work.org"
      ),
      finalStage.stage.vaultFiles
    );
    expect(
      "captured and project IDs preserved at final stage",
      finalStage.text.inbox.includes(`:ID: ${capturedId}\r\n`) &&
        finalStage.text.inbox.includes(":ID: project-launch\r\n") &&
        finalStage.text.inbox.split(`:ID: ${capturedId}`).length === 2
    );

    // 8. RPC method sequence, preview-before-apply, retry envelopes and actor labels.
    const flowCalls = callsSince(flowStart);
    const flowMutationSequence = flowCalls
      .filter((call) => call.method === "command.preview" || MUTATION_METHODS.has(call.method))
      .map((call) =>
        call.method === "command.preview" ? `command.preview:${call.params.command}` : call.method
      );
    const expectedMutationSequence = [
      "command.preview:node.create",
      "node.create",
      "command.preview:node.edit_title",
      "node.edit_title",
      "command.preview:node.set_parent",
      "node.set_parent",
      "command.preview:node.complete",
      "node.complete",
      "history.undo",
      "history.redo",
      "command.preview:node.reopen",
      "node.reopen",
      "command.preview:node.edit_title",
      "node.edit_title",
    ];
    expect(
      "observed shared mutation/preview sequence matches canonical flow with no bypass",
      JSON.stringify(flowMutationSequence) === JSON.stringify(expectedMutationSequence),
      flowMutationSequence
    );
    const flowApplyCalls = flowCalls.filter((call) => MUTATION_METHODS.has(call.method));
    expect(
      "all mutations use shared validated methods only",
      flowApplyCalls.length === EXPECTED_APPLY_METHODS.length &&
        flowApplyCalls.every((call) => MUTATION_METHODS.has(call.method)) &&
        flowCalls.every((call) => READ_METHODS.has(call.method) || MUTATION_METHODS.has(call.method) || call.method === "command.preview")
    );
    const applyEnvelopeErrors = [];
    for (let index = 0; index < EXPECTED_APPLY_METHODS.length; index += 1) {
      const [method, actor] = EXPECTED_APPLY_METHODS[index];
      const call = flowApplyCalls[index];
      if (!call || call.method !== method) {
        applyEnvelopeErrors.push(`apply ${index}: expected ${method} got ${call ? call.method : "none"}`);
        continue;
      }
      if (typeof call.params.retry_scope !== "string" || !call.params.retry_scope) {
        applyEnvelopeErrors.push(`${method}: missing retry_scope`);
      }
      if (typeof call.params.retry_key !== "string" || !call.params.retry_key) {
        applyEnvelopeErrors.push(`${method}: missing retry_key`);
      }
      if (call.params.actor_label !== actor) {
        applyEnvelopeErrors.push(`${method}: actor_label ${call.params.actor_label} != ${actor}`);
      }
    }
    expect(
      "every apply carries retry_scope, retry_key and expected actor_label",
      applyEnvelopeErrors.length === 0,
      applyEnvelopeErrors
    );
    const previewEnvelopeErrors = [];
    for (const call of flowCalls.filter((entry) => entry.method === "command.preview")) {
      if (Object.prototype.hasOwnProperty.call(call.params, "retry_scope") ||
          Object.prototype.hasOwnProperty.call(call.params, "retry_key") ||
          Object.prototype.hasOwnProperty.call(call.params, "actor_label")) {
        previewEnvelopeErrors.push(call.params.command || "unknown");
      }
      if (!call.params.command || !call.params.params || typeof call.params.params !== "object") {
        previewEnvelopeErrors.push(call.params.command || "missing-params");
      }
    }
    expect(
      "preview requests carry only command + params without retry envelope",
      previewEnvelopeErrors.length === 0,
      previewEnvelopeErrors
    );
    const expectedRevisions = {
      "node.create": {
        expected_revisions: { "inbox.org": initialStage.stage.inboxOrg.revision },
      },
      "node.edit_title": {
        expected_revision: captureStage.stage.inboxOrg.revision,
      },
      "node.set_parent": {
        expected_revisions: { "inbox.org": titleStage.stage.inboxOrg.revision },
      },
      "node.complete": {
        expected_revisions: { "inbox.org": moveStage.stage.inboxOrg.revision },
      },
      "node.reopen": {
        expected_revisions: { "inbox.org": completeStage.stage.inboxOrg.revision },
      },
    };
    const revisionErrors = [];
    for (let index = 0; index < EXPECTED_APPLY_METHODS.length; index += 1) {
      const [method] = EXPECTED_APPLY_METHODS[index];
      const call = flowApplyCalls[index];
      if (!call) continue;
      if (method === "history.undo" || method === "history.redo") {
        continue;
      }
      if (method === "node.edit_title" && index === 1) {
        if (call.params.expected_revision !== expectedRevisions["node.edit_title"].expected_revision) {
          revisionErrors.push(`first node.edit_title revision mismatch`);
        }
      } else if (method === "node.edit_title") {
        if (call.params.expected_revision !== fileRevision(externalStageBytes)) {
          revisionErrors.push(`retry node.edit_title revision mismatch`);
        }
      } else if (expectedRevisions[method]) {
        const expected = expectedRevisions[method].expected_revisions;
        const actual = call.params.expected_revisions || {};
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          revisionErrors.push(`${method}: expected revision mismatch`);
        }
      }
    }
    const previewRevisionErrors = [];
    for (const call of flowCalls.filter((entry) => entry.method === "command.preview")) {
      const inner = call.params.params || {};
      const command = call.params.command;
      if (command === "node.create") {
        if (JSON.stringify(inner.expected_revisions) !== JSON.stringify(expectedRevisions["node.create"].expected_revisions)) {
          previewRevisionErrors.push("node.create preview revision mismatch");
        }
      } else if (command === "node.edit_title") {
        const expectedTitleRevision =
          call ===
          flowCalls.filter((entry) => entry.method === "command.preview" && entry.params.command === "node.edit_title")[0]
            ? expectedRevisions["node.edit_title"].expected_revision
            : fileRevision(externalStageBytes);
        if (inner.expected_revision !== expectedTitleRevision) {
          previewRevisionErrors.push("node.edit_title preview revision mismatch");
        }
      } else if (command === "node.set_parent") {
        if (JSON.stringify(inner.expected_revisions) !== JSON.stringify(expectedRevisions["node.set_parent"].expected_revisions)) {
          previewRevisionErrors.push("node.set_parent preview revision mismatch");
        }
      } else if (command === "node.complete") {
        if (JSON.stringify(inner.expected_revisions) !== JSON.stringify(expectedRevisions["node.complete"].expected_revisions)) {
          previewRevisionErrors.push("node.complete preview revision mismatch");
        }
      } else if (command === "node.reopen") {
        if (JSON.stringify(inner.expected_revisions) !== JSON.stringify(expectedRevisions["node.reopen"].expected_revisions)) {
          previewRevisionErrors.push("node.reopen preview revision mismatch");
        }
      }
    }
    expect(
      "preview-before-apply uses exact prior file revisions for every mutation",
      revisionErrors.length === 0 && previewRevisionErrors.length === 0,
      { revisionErrors, previewRevisionErrors }
    );
    const historyCalls = flowCalls.filter(
      (call) => call.method === "history.undo" || call.method === "history.redo"
    );
    expect(
      "history undo/redo use shared methods with retry envelope and no preview",
      historyCalls.length === 2 &&
        historyCalls[0].method === "history.undo" &&
        historyCalls[1].method === "history.redo" &&
        historyCalls.every(
          (call) =>
            typeof call.params.retry_scope === "string" &&
            call.params.retry_scope.length > 0 &&
            typeof call.params.retry_key === "string" &&
            call.params.retry_key.length > 0 &&
            call.params.actor_label === "browser-preview"
        ),
      historyCalls.map((call) => sanitizedCall(call))
    );

    const loopbackOrigin = new URL(baseUrl).origin;
    const nonLoopbackOrigins = Array.from(
      new Set(
        cdp.pageRequests
          .filter((entry) => entry.sessionId === page.sid && entry.origin !== loopbackOrigin)
          .map((entry) => entry.origin)
      )
    );
    expect("no non-loopback page requests observed", nonLoopbackOrigins.length === 0, nonLoopbackOrigins);
    expect(
      "all browser input used CDP Input.dispatchKeyEvent only",
      cdp.inputMethods.size === 1 &&
        cdp.inputMethods.has("Input.dispatchKeyEvent") &&
        cdp.inputKeyDowns + cdp.inputRawKeyDowns > 0 &&
        cdp.inputKeyUps === cdp.inputKeyDowns + cdp.inputRawKeyDowns,
      {
        methods: Array.from(cdp.inputMethods),
        keyDowns: cdp.inputKeyDowns,
        rawKeyDowns: cdp.inputRawKeyDowns,
        keyUps: cdp.inputKeyUps,
      }
    );
    expect(
      "no pointer, mouse, touch or wheel events dispatched",
      !cdp.inputMethods.has("Input.dispatchMouseEvent") &&
        !cdp.inputMethods.has("Input.dispatchTouchEvent") &&
        !cdp.inputMethods.has("Input.synthesizeScrollGesture")
    );

    report.fixture = {
      files: ["inbox.org", "work.org"],
      lineEndings: { "inbox.org": "CRLF", "work.org": "LF" },
      unicode: true,
      comments: true,
      unsupportedOrInertBlock: "#+BEGIN_SRC txt",
      lockDirMode: lockMode,
      vaultMutationsEnabled: mutationsEnabled,
      capturedId,
      initial: initialStage.stage,
    };
    report.checks.stages = stages;
    report.checks.rpc = {
      flowStart,
      methods: flowCalls.map((call) => call.method),
      mutationSequence: flowMutationSequence,
      calls: flowCalls.map(sanitizedCall),
      staleAttemptMethods: staleAttemptCalls.map((call) => call.method),
      reloadMethods: reloadCalls.map((call) => call.method),
      retryMethods: retryCalls.map((call) => call.method),
      closeMethods: closeCalls.map((call) => call.method),
      staleProbeMethods: staleProbeCalls.map((call) => call.method),
    };
    report.checks.stale = {
      externalBytesIntact: staleBytesIntact,
      externalBytes: formatBytes(externalStageBytes),
      attempted: ["edit", "move", "complete"],
      attemptAnnouncements: {
        edit: report.checks.focus.staleAttempt_edit.announcer,
        move: report.checks.focus.staleAttempt_move.announcer,
        complete: report.checks.focus.staleAttempt_complete.announcer,
      },
      attemptRpcCount: staleAttemptCalls.length,
      reloadRpcCount: reloadCalls.length,
      reloadMethods: reloadCalls.map((call) => call.method),
      retryRpcCount: retryCalls.length,
      retryMethods: retryCalls.map((call) => call.method),
      autoRetryObserved,
      banner: staleFocus.staleText,
      status: staleFocus.status,
    };
    report.keySequence = keySequence;
    report.input = {
      method: "Input.dispatchKeyEvent",
      methods: Array.from(cdp.inputMethods),
      keyDowns: cdp.inputKeyDowns,
      rawKeyDowns: cdp.inputRawKeyDowns,
      keyUps: cdp.inputKeyUps,
      pointerEvents: 0,
      layout: "en-US",
    };

  } catch (error) {
    failure = error;
  }
  const cleanup = await cleanupActive();
  report.cleanup = cleanup;
  expect(
    "cleanup confirmed Chrome process exited",
    cleanup.browserClosed === true,
    { browserClosed: cleanup.browserClosed, browserCloseError: cleanup.browserCloseError }
  );
  expect(
    "cleanup confirmed loopback server exited",
    cleanup.serverClosed === true,
    { serverClosed: cleanup.serverClosed }
  );
  expect(
    "cleanup confirmed ephemeral browser profile removed",
    cleanup.profileRemoved === true,
    { profileRemoved: cleanup.profileRemoved, errors: cleanup.errors }
  );
  expect(
    "cleanup confirmed temporary vault removed",
    cleanup.vaultRemoved === true,
    { vaultRemoved: cleanup.vaultRemoved, errors: cleanup.errors }
  );
  expect(
    "cleanup confirmed coordination directory removed",
    cleanup.lockRemoved === true,
    { lockRemoved: cleanup.lockRemoved, errors: cleanup.errors }
  );
  expect(
    "cleanup confirmed temporary root removed",
    cleanup.tempRootRemoved === true,
    { tempRootRemoved: cleanup.tempRootRemoved, errors: cleanup.errors }
  );
  expect(
    "cleanup completed without errors",
    cleanup.ok === true,
    cleanup.errors.length > 0 ? cleanup.errors : undefined
  );
  if (failure) report.error = redact(failure?.stack || failure);
  const failed = assertions.filter((entry) => !entry.pass);
  report.assertions = assertions;
  report.failedAssertions = failed.map((entry) => entry.name);
  report.ok = !failure && failed.length === 0 && cleanup.ok === true;
  const serialized = JSON.stringify(report, null, 2);
  if (token && serialized.includes(token)) {
    process.stderr.write("error: report contained session token; redacted\n");
    process.stderr.write(`${redact(failure?.message || "session token redaction failure")}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`${serialized}\n`);
  if (!report.ok) process.exitCode = 1;
}
if (isEntryPoint) {
  process.on("SIGTERM", () => {
    void handleSignal("SIGTERM");
  });
  process.on("SIGINT", () => {
    void handleSignal("SIGINT");
  });
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${redactText(error?.stack || error)}\n`);
    process.exitCode = 1;
  }
}

export {
  CdpConnection,
  cleanupResources,
  openWebSocket,
  removeDirectory,
  terminateChild,
};
