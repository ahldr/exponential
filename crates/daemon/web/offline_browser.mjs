import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const policy = require("./pwa-policy.js");

const WEB_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = path.resolve(WEB_DIR, "../../..");
const DEFAULT_BINARY = path.join(WORKSPACE_ROOT, "target/release/examples/web");
const DEFAULT_START_TIMEOUT_MS = 20_000;
const DEFAULT_STEP_TIMEOUT_MS = 15_000;
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; manifest-src 'self'; worker-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const HOST_RESOLVER_RULES = "MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost";

const TASK_TITLE = "Offline proof task";
const BODY_SENTINEL = "SecretBodySentinel-6d0a7f";
const SEARCH_TERM = "findme";
const DRAFT_SENTINEL = "DraftKeepLocalSentinel-2c91";
const VAULT_ID = "web5-offline-vault";

function parseArgs(argv) {
  const options = {
    binary: DEFAULT_BINARY,
    chrome: "",
    keepTemp: false,
    timeout: DEFAULT_STEP_TIMEOUT_MS,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--keep-temp") options.keepTemp = true;
    else if (arg === "--binary") options.binary = argv[++index] || "";
    else if (arg === "--chrome") options.chrome = argv[++index] || "";
    else if (arg === "--timeout") options.timeout = Number(argv[++index]) || DEFAULT_STEP_TIMEOUT_MS;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return options;
}

function isExecutable(candidate) {
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function findChrome(override) {
  if (override) return isExecutable(override) ? override : null;
  if (process.env.EXP_CHROME && isExecutable(process.env.EXP_CHROME)) return process.env.EXP_CHROME;
  if (process.env.CHROME_PATH && isExecutable(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : [];
  for (const candidate of candidates) {
    if (isExecutable(candidate)) return candidate;
  }
  for (const directory of (process.env.PATH || "").split(path.delimiter)) {
    if (!directory) continue;
    for (const name of ["google-chrome", "chromium", "chromium-browser"]) {
      const candidate = path.join(directory, name);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function withTimeout(promise, milliseconds, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${milliseconds} ms`)), milliseconds);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function waitFor(label, predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function redactUrl(raw, token) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return raw;
  }
  if (token && url.searchParams.has("token")) url.searchParams.set("token", "[redacted]");
  return url.href;
}

function sanitizeOutput(text, token = "") {
  let result = String(text ?? "");
  if (token) result = result.split(token).join("[redacted]");
  result = result.replace(/^(Web access token:[ \t]*).*$/gm, "$1[redacted]");
  result = result.replace(/([?&]token=)[^&\s"'`<>]*/gi, "$1[redacted]");
  return result;
}

function isLoopbackUrl(raw, baseUrl) {
  if (raw.startsWith("data:") || raw.startsWith("blob:")) return false;
  try {
    const parsed = new URL(raw);
    const base = new URL(baseUrl);
    return (
      parsed.protocol === base.protocol &&
      parsed.hostname === base.hostname &&
      parsed.port === base.port
    );
  } catch {
    return false;
  }
}

async function removeDirectory(directory) {
  if (!directory) return;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    try {
      fs.rmSync(directory, { recursive: true, force: true });
      return;
    } catch {
      await sleep(100);
    }
  }
}

async function terminateChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) resolve();
    else child.once("exit", resolve);
  });
  try {
    child.kill("SIGTERM");
  } catch {
    // The child may already be gone.
  }
  let timer;
  try {
    const finished = await Promise.race([
      exited.then(() => true),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), 2_000);
      }),
    ]);
    if (!finished) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Best effort.
      }
      await Promise.race([exited, sleep(1_000)]);
    }
  } finally {
    clearTimeout(timer);
  }
}

function writeFixtureVault(root) {
  const vault = path.join(root, "vault");
  const lock = path.join(root, "lock");
  fs.mkdirSync(vault, { recursive: true });
  fs.mkdirSync(lock, { mode: 0o700 });
  fs.chmodSync(lock, 0o700);
  const files = {
    "inbox.org": [
      "#+TODO: INBOX TODO NEXT ACTIVE WAITING | DONE CANCELLED",
      "#+FILETAGS: :inbox:",
      "* INBOX Seed inbox :seed:",
      ":PROPERTIES:",
      ":ID: web5-seed",
      ":EXP_KEY: WEB5-SEED",
      ":END:",
      "",
    ].join("\n"),
    "work.org": [
      "#+TITLE: Work",
      "#+TODO: TODO NEXT ACTIVE WAITING | DONE CANCELLED",
      "# keep work bytes",
      `* TODO ${TASK_TITLE} :ops:`,
      ":PROPERTIES:",
      ":ID: web5-offline-task",
      ":EXP_KEY: WEB5-OFFLINE",
      ":END:",
      `Searchable ${SEARCH_TERM} body; ${BODY_SENTINEL}.`,
      "",
    ].join("\n"),
  };
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(vault, name), content, "utf8");
  }
  const hashes = Object.fromEntries(
    Object.keys(files).map((name) => [name, sha256(fs.readFileSync(path.join(vault, name)))]),
  );
  return { vault, lock, hashes };
}

async function startServer(binary, fixture, timeoutMs) {
  if (!isExecutable(binary)) throw new Error(`release web example not executable: ${binary}`);
  const child = spawn(binary, ["--vault", fixture.vault, "--lock-dir", fixture.lock], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk.toString();
  });
  child.on("error", (error) => {
    stderr += `\nspawn error: ${error.message}`;
  });
  try {
    let exited = null;
    const result = await waitFor(
      "web example startup",
      () => {
        if (child.exitCode !== null) {
          exited = child.exitCode;
          return { exited: true };
        }
        const base = /^Open (http:\/\/127\.0\.0\.1:\d+)$/m.exec(stdout);
        const token = /^Web access token: (.+)$/m.exec(stdout);
        if (base && token) return { baseUrl: base[1], token: token[1].trim(), exited: false };
        return null;
      },
      timeoutMs,
    );
    if (result.exited) {
      throw new Error(`web example exited ${exited}`);
    }
    if (!/^Editing: .*enabled/m.test(stdout)) {
      throw new Error("expected editing-enabled release example output");
    }
    return {
      child,
      baseUrl: result.baseUrl,
      token: result.token,
      stdout: () => stdout,
      stderr: () => stderr,
      async stop() {
        try {
          child.kill("SIGINT");
        } catch {
          // Already gone.
        }
        await Promise.race([
          new Promise((resolve) => child.once("exit", resolve)),
          sleep(3_000),
        ]);
        if (child.exitCode === null && child.signalCode === null) {
          try {
            child.kill("SIGKILL");
          } catch {
            // Already gone.
          }
          await Promise.race([new Promise((resolve) => child.once("exit", resolve)), sleep(1_000)]);
        }
        const port = Number(new URL(result.baseUrl).port);
        const closed = await waitFor(
          "service port close",
          () =>
            new Promise((resolve) => {
              const socket = net.connect({ host: "127.0.0.1", port });
              let settled = false;
              const finish = (value) => {
                if (settled) return;
                settled = true;
                socket.destroy();
                resolve(value);
              };
              socket.once("connect", () => finish(false));
              socket.once("error", () => finish(true));
              setTimeout(() => finish(true), 250);
            }),
          5_000,
        );
        if (!closed) throw new Error(`service port ${port} still accepts connections after stop`);
      },
    };
  } catch (error) {
    await terminateChild(child);
    const output = sanitizeOutput(`${stderr}${stdout}`).trim();
    const message = sanitizeOutput(error && error.message ? error.message : String(error));
    throw new Error(output ? `${message}\nchild output:\n${output}` : message);
  }
}

async function fetchText(url, label) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  const buffer = Buffer.from(await response.arrayBuffer());
  if (response.status !== 200) throw new Error(`${label}: unexpected HTTP ${response.status}`);
  return { response, headers: response.headers, buffer, text: buffer.toString("utf8") };
}

function headerMap(headers) {
  return Object.fromEntries(headers.entries());
}

async function auditServedAssets(baseUrl) {
  const htmlResponse = await fetchText(`${baseUrl}/tasks`, "shell document");
  const headers = headerMap(htmlResponse.headers);
  if (headers["cache-control"] !== "no-store") {
    throw new Error(`shell Cache-Control must be no-store, got ${headers["cache-control"]}`);
  }
  const csp = headers["content-security-policy"] || "";
  if (csp !== CSP) throw new Error(`unexpected shell CSP: ${csp}`);
  for (const directive of [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    "img-src 'self'",
    "manifest-src 'self'",
    "worker-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
  ]) {
    if (!csp.includes(directive)) throw new Error(`shell CSP missing ${directive}`);
  }
  if (/unsafe-inline|unsafe-eval/.test(csp)) throw new Error("shell CSP allows unsafe scripts");
  if (headers["referrer-policy"] !== "no-referrer") {
    throw new Error(`shell Referrer-Policy must be no-referrer, got ${headers["referrer-policy"]}`);
  }
  if (headers["x-content-type-options"] !== "nosniff") {
    throw new Error(`shell X-Content-Type-Options must be nosniff, got ${headers["x-content-type-options"]}`);
  }
  if (headers["cross-origin-resource-policy"] !== "same-origin") {
    throw new Error(
      `shell Cross-Origin-Resource-Policy must be same-origin, got ${headers["cross-origin-resource-policy"]}`,
    );
  }

  const html = htmlResponse.text;
  if (/https?:\/\//i.test(html) || /(?:src|href)\s*=\s*["']\/\//i.test(html)) {
    throw new Error("shell HTML contains a remote reference");
  }
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((match) => match[1]);
  const links = [...html.matchAll(/<link\b[^>]*\bhref="([^"]+)"/g)].map((match) => match[1]);
  for (const reference of [...scripts, ...links]) {
    if (!reference.startsWith("/") || reference.startsWith("//")) {
      throw new Error(`shell HTML has non-local reference ${reference}`);
    }
  }
  if (html.includes("<style") || /\sstyle=/.test(html) || /\son[a-z]+=/i.test(html)) {
    throw new Error("shell HTML contains inline style or event handler");
  }

  const version = JSON.parse((await fetchText(`${baseUrl}/asset-version.json`, "asset version")).text).version;
  if (!policy.isAssetVersion(version)) throw new Error(`invalid asset version ${version}`);
  const expectedCacheName = policy.cacheName(version);

  const assetPaths = [...new Set(["/", "/sw.js", "/asset-version.json", ...policy.STATIC_ASSETS])].sort();
  const assetAudit = [];
  for (const pathname of assetPaths) {
    const url = pathname === "/" ? `${baseUrl}/` : `${baseUrl}${pathname}`;
    const asset = await fetchText(url, pathname);
    const assetHeaders = headerMap(asset.headers);
    if (assetHeaders["cache-control"] !== "no-store") {
      throw new Error(`${pathname}: Cache-Control must be no-store`);
    }
    if ((assetHeaders["content-security-policy"] || "") !== CSP) {
      throw new Error(`${pathname}: missing strict CSP`);
    }
    if (assetHeaders["referrer-policy"] !== "no-referrer") {
      throw new Error(`${pathname}: missing no-referrer`);
    }
    if (assetHeaders["x-content-type-options"] !== "nosniff") {
      throw new Error(`${pathname}: missing nosniff`);
    }
    if (assetHeaders["cross-origin-resource-policy"] !== "same-origin") {
      throw new Error(`${pathname}: missing same-origin CORP`);
    }
    const contentType = assetHeaders["content-type"] || "";
    const scanned =
      pathname === "/" ||
      /\.(?:html|css|js|json|webmanifest)$/.test(pathname);
    const remotePattern = /(?:https?|wss?|ftp):\/\/|["'`]\/\/[A-Za-z0-9]|\(\s*\/\/[A-Za-z0-9]/i;
    const remoteHit = scanned ? remotePattern.exec(asset.text) : null;
    if (remoteHit) {
      throw new Error(`${pathname}: text asset contains remote URL ${remoteHit[0]}`);
    }
    if (pathname === "/sw.js") {
      if (assetHeaders["service-worker-allowed"] !== "/") {
        throw new Error("sw.js missing Service-Worker-Allowed: /");
      }
      if (!asset.text.includes(`self.__EXP_ASSET_VERSION__ = "${version}";`)) {
        throw new Error("sw.js missing served asset version prelude");
      }
      const imports = [...asset.text.matchAll(/importScripts\("([^"]+)"\)/g)].map((match) => match[1]);
      if (imports.length !== 1 || imports[0] !== "/pwa-policy.js") {
        throw new Error(`sw.js imports unexpected scripts: ${JSON.stringify(imports)}`);
      }
    }
    if (pathname === "/app.css") {
      const urls = [...asset.text.matchAll(/url\(([^)]+)\)/g)].map((match) => match[1].replace(/["']/g, "").trim());
      for (const fontUrl of urls) {
        if (!fontUrl.startsWith("/fonts/") || !policy.isAllowedStaticPath(fontUrl)) {
          throw new Error(`app.css references non-local or unlisted font ${fontUrl}`);
        }
      }
      if (asset.text.includes("@import")) throw new Error("app.css uses @import");
    }
    if (pathname === "/manifest.webmanifest") {
      const manifest = JSON.parse(asset.text);
      if (manifest.start_url !== "/" || manifest.scope !== "/") {
        throw new Error("manifest start_url/scope must stay local");
      }
      for (const icon of manifest.icons || []) {
        if (!String(icon.src || "").startsWith("/icons/") || !policy.isAllowedStaticPath(icon.src)) {
          throw new Error(`manifest references non-local icon ${icon.src}`);
        }
      }
    }
    assetAudit.push({
      path: pathname,
      status: asset.response.status,
      bytes: asset.buffer.length,
      content_type: contentType,
      cache_control: assetHeaders["cache-control"],
      csp: assetHeaders["content-security-policy"] === CSP,
      referrer_policy: assetHeaders["referrer-policy"],
      x_content_type_options: assetHeaders["x-content-type-options"],
      cross_origin_resource_policy: assetHeaders["cross-origin-resource-policy"],
    });
  }

  for (const pathname of ["/api", "/api?token=probe", "/api/unknown"]) {
    const response = await fetch(`${baseUrl}${pathname}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.headers.get("cache-control") !== "no-store") {
      throw new Error(`${pathname}: API response Cache-Control must be no-store`);
    }
    if (response.headers.get("x-content-type-options") !== "nosniff") {
      throw new Error(`${pathname}: API response missing nosniff`);
    }
  }

  return {
    asset_version: version,
    expected_cache_name: expectedCacheName,
    csp: csp,
    shell_headers: {
      cache_control: headers["cache-control"],
      content_security_policy: headers["content-security-policy"],
      referrer_policy: headers["referrer-policy"],
      x_content_type_options: headers["x-content-type-options"],
      cross_origin_resource_policy: headers["cross-origin-resource-policy"],
    },
    scripts,
    links,
    assets: assetAudit,
    remote_references: 0,
  };
}

class CdpClient {
  constructor(url) {
    this.url = url;
    this.socket = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
  }

  async connect(timeoutMs) {
    const socket = new WebSocket(this.url);
    this.socket = socket;
    await withTimeout(
      new Promise((resolve, reject) => {
        socket.addEventListener("open", resolve, { once: true });
        socket.addEventListener("error", () => reject(new Error("CDP websocket failed to open")), {
          once: true,
        });
        socket.addEventListener("close", () => reject(new Error("CDP websocket closed during open")), {
          once: true,
        });
      }),
      timeoutMs,
      "CDP websocket open",
    );
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id !== undefined) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
        else pending.resolve(message.result || {});
        return;
      }
      const payload = { sessionId: message.sessionId || null, method: message.method, params: message.params || {} };
      for (const listener of this.listeners) listener(payload);
    });
    socket.addEventListener("close", () => {
      for (const pending of this.pending.values()) pending.reject(new Error("CDP socket closed"));
      this.pending.clear();
    });
  }

  onEvent(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  send(method, params = {}, sessionId = null, timeoutMs = 15_000) {
    return withTimeout(
      new Promise((resolve, reject) => {
        if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
          reject(new Error(`CDP websocket is not open for ${method}`));
          return;
        }
        const id = this.nextId;
        this.nextId += 1;
        const message = { id, method, params };
        if (sessionId) message.sessionId = sessionId;
        this.pending.set(id, { resolve, reject });
        try {
          this.socket.send(JSON.stringify(message));
        } catch (error) {
          this.pending.delete(id);
          reject(error);
        }
      }),
      timeoutMs,
      `CDP ${method}`,
    );
  }

  close() {
    try {
      this.socket?.close();
    } catch {
      // Best effort.
    }
    this.listeners.clear();
  }
}

async function launchBrowser(chrome, profile, timeoutMs) {
  const child = spawn(
    chrome,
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
      "--disable-component-extensions-with-background-pages",
      "--disable-default-apps",
      "--disable-domain-reliability",
      "--no-pings",
      "--disable-client-side-phishing-detection",
      "--disable-features=MediaRouter,OptimizationHints,Translate,InterestFeedContentSuggestions,AutofillServerCommunication",
      "--metrics-recording-only",
      "--mute-audio",
      "--force-color-profile=srgb",
      "--window-size=1440,900",
      `--host-resolver-rules=${HOST_RESOLVER_RULES}`,
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  let wsUrl;
  try {
    wsUrl = await withTimeout(
      new Promise((resolve, reject) => {
        let settled = false;
        const finish = (callback, value) => {
          if (settled) return;
          settled = true;
          callback(value);
        };
        child.stderr.on("data", (chunk) => {
          stderr += chunk.toString();
          const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
          if (match) finish(resolve, match[1]);
        });
        child.once("error", (error) => finish(reject, new Error(`Chrome spawn failed: ${error.message}`)));
        child.once("exit", (code, signal) =>
          finish(reject, new Error(`Chrome exited (${code ?? signal}): ${stderr.slice(-1000)}`)),
        );
      }),
      timeoutMs,
      "Chrome DevTools endpoint",
    );
    const client = new CdpClient(wsUrl);
    await client.connect(timeoutMs);
    const targets = await client.send("Target.getTargets");
    const page = (targets.targetInfos || []).find((target) => target.type === "page");
    if (!page) throw new Error("Chrome did not expose a page target");
    const attached = await client.send("Target.attachToTarget", { targetId: page.targetId, flatten: true });
    return {
      child,
      client,
      pageSession: attached.sessionId,
      stderr: () => stderr,
      async close() {
        try {
          await Promise.race([client.send("Browser.close", {}, null, 2_000), sleep(2_000)]);
        } catch {
          // Best effort.
        }
        client.close();
        await terminateChild(child);
      },
    };
  } catch (error) {
    await terminateChild(child);
    throw error;
  }
}

class NetworkLog {
  constructor(client) {
    this.client = client;
    this.requests = [];
    this.responses = [];
    this.failures = [];
    this.webSockets = [];
    this.logEntries = [];
    this.consoleEntries = [];
    this.exceptions = [];
    this.attachedTargets = [];
    this.autoAttachError = null;
    this.sessionTargets = new Map();
    this.enabledSessions = new Set();
    client.onEvent((event) => this.handle(event));
  }

  async enableSession(sessionId, targetInfo = null) {
    if (this.enabledSessions.has(sessionId)) return;
    this.enabledSessions.add(sessionId);
    if (targetInfo) {
      this.sessionTargets.set(sessionId, {
        type: targetInfo.type || "unknown",
        url: targetInfo.url || "",
        targetId: targetInfo.targetId || null,
      });
    }
    for (const method of ["Network.enable", "Runtime.enable", "Log.enable"]) {
      try {
        await this.client.send(method, {}, sessionId);
      } catch {
        // Service workers support Network/Runtime; Log may be unavailable.
      }
    }
    try {
      await this.client.send("Runtime.runIfWaitingForDebugger", {}, sessionId);
    } catch {
      // Older targets do not expose this command.
    }
  }

  targetType(sessionId) {
    return this.sessionTargets.get(sessionId)?.type || (sessionId === null ? "browser" : "unknown");
  }

  handle(event) {
    const { sessionId, method, params } = event;
    if (method === "Target.attachedToTarget") {
      const info = params.targetInfo || {};
      this.attachedTargets.push({
        sessionId: params.sessionId,
        type: info.type || "unknown",
        url: info.url || "",
        waitingForDebugger: Boolean(params.waitingForDebugger),
      });
      void this.enableSession(params.sessionId, info);
      return;
    }
    if (method === "Network.requestWillBeSent") {
      this.requests.push({
        sessionId,
        target: this.targetType(sessionId),
        requestId: params.requestId,
        url: params.request?.url || "",
        method: params.request?.method || "",
        type: params.type || "",
        timestamp: params.timestamp,
        initiator: params.initiator?.type || "",
      });
      return;
    }
    if (method === "Network.responseReceived") {
      this.responses.push({
        sessionId,
        target: this.targetType(sessionId),
        requestId: params.requestId,
        url: params.response?.url || "",
        status: params.response?.status ?? null,
        mimeType: params.response?.mimeType || "",
        fromDiskCache: Boolean(params.response?.fromDiskCache),
        fromServiceWorker: Boolean(params.response?.fromServiceWorker),
        fromPrefetchCache: Boolean(params.response?.fromPrefetchCache),
        fromEarlyHints: Boolean(params.response?.fromEarlyHints),
        encodedDataLength: params.response?.encodedDataLength ?? null,
      });
      return;
    }
    if (method === "Network.loadingFailed") {
      this.failures.push({
        sessionId,
        target: this.targetType(sessionId),
        requestId: params.requestId,
        errorText: params.errorText || "",
        canceled: Boolean(params.canceled),
        blockedReason: params.blockedReason || "",
      });
      return;
    }
    if (method === "Network.webSocketCreated" || method === "Network.webSocketWillSendHandshakeRequest") {
      this.webSockets.push({ method, url: params.url || params.request?.url || "" });
      return;
    }
    if (method === "Log.entryAdded") {
      this.logEntries.push({
        source: params.entry?.source || "",
        level: params.entry?.level || "",
        text: params.entry?.text || "",
        url: params.entry?.url || "",
      });
      return;
    }
    if (method === "Runtime.consoleAPICalled") {
      if (params.type === "error" || params.type === "warning") {
        this.consoleEntries.push({
          type: params.type,
          text: (params.args || []).map((arg) => arg.value ?? arg.description ?? "").join(" "),
        });
      }
      return;
    }
    if (method === "Runtime.exceptionThrown") {
      this.exceptions.push({
        text: params.exceptionDetails?.text || "",
        description: params.exceptionDetails?.exception?.description || "",
      });
    }
  }

  redactedRequests(token, baseUrl) {
    return this.requests.map((entry) => ({
      url: redactUrl(entry.url, token),
      loopback: isLoopbackUrl(entry.url, baseUrl),
      method: entry.method,
      type: entry.type,
      target: entry.target,
    }));
  }
}

async function setupPage(browser, log, timeoutMs) {
  const { client, pageSession } = browser;
  try {
    await client.send(
      "Target.setAutoAttach",
      {
        autoAttach: true,
        waitForDebuggerOnStart: true,
        flatten: true,
        filter: [
          { type: "service_worker", exclude: false },
          { type: "worker", exclude: false },
          { type: "shared_worker", exclude: false },
        ],
      },
      null,
    );
  } catch (error) {
    log.autoAttachError = String(error);
  }
  await client.send("Page.enable", {}, pageSession);
  await client.send("Runtime.enable", {}, pageSession);
  await client.send("Network.enable", {}, pageSession);
  await client.send("Log.enable", {}, pageSession);
  await client.send(
    "Emulation.setDeviceMetricsOverride",
    { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
    pageSession,
  );
  await client.send(
    "Page.addScriptToEvaluateOnNewDocument",
    {
      source: `(() => {
        window.__expAudit = { csp: [], errors: [], rejections: [] };
        document.addEventListener("securitypolicyviolation", (event) => {
          window.__expAudit.csp.push({
            directive: event.violatedDirective,
            blockedURI: event.blockedURI,
            sourceFile: event.sourceFile,
          });
        });
        window.addEventListener("error", (event) => {
          window.__expAudit.errors.push({
            message: event.message || "",
            filename: event.filename || "",
          });
        });
        window.addEventListener("unhandledrejection", (event) => {
          window.__expAudit.rejections.push(String(event.reason && event.reason.message || event.reason || ""));
        });
      })();`,
    },
    pageSession,
  );
  await log.enableSession(pageSession, { type: "page", url: "about:blank", targetId: null });
}

async function attachExistingWorkers(browser, log, baseUrl) {
  const { client } = browser;
  const targets = await client.send("Target.getTargets");
  const attachedIds = new Set(
    [...log.sessionTargets.values()].map((entry) => entry.targetId).filter(Boolean),
  );
  const workers = (targets.targetInfos || []).filter(
    (target) =>
      ["service_worker", "worker", "shared_worker"].includes(target.type) &&
      String(target.url || "").startsWith(`${baseUrl}/`) &&
      !attachedIds.has(target.targetId),
  );
  for (const target of workers) {
    const attached = await client.send("Target.attachToTarget", {
      targetId: target.targetId,
      flatten: true,
    });
    await log.enableSession(attached.sessionId, target);
  }
  log.attachedTargets.push(
    ...workers.map((target) => ({
      sessionId: null,
      type: target.type,
      url: target.url || "",
      discovered: true,
    })),
  );
  return workers;
}

async function evaluate(browser, expression, options = {}) {
  const result = await browser.client.send(
    "Runtime.evaluate",
    {
      expression,
      returnByValue: true,
      awaitPromise: options.awaitPromise !== false,
      userGesture: true,
    },
    browser.pageSession,
    options.timeoutMs || 15_000,
  );
  if (result.exceptionDetails) {
    const description =
      result.exceptionDetails.exception?.description || result.exceptionDetails.text || "evaluation failed";
    throw new Error(`page evaluation failed: ${description}`);
  }
  return result.result ? result.result.value : null;
}

async function navigate(browser, url, timeoutMs) {
  const maskedUrl = redactUrl(url, browser.token || "");
  let loadResolve;
  const loaded = new Promise((resolve) => {
    loadResolve = resolve;
  });
  const remove = browser.client.onEvent((event) => {
    if (event.method === "Page.loadEventFired" && event.sessionId === browser.pageSession) loadResolve();
  });
  try {
    const result = await browser.client.send("Page.navigate", { url }, browser.pageSession, timeoutMs);
    if (result.errorText) throw new Error(`navigation failed: ${result.errorText} (${maskedUrl})`);
    await withTimeout(loaded, timeoutMs, `page load ${maskedUrl}`);
  } finally {
    remove();
  }
}

async function elementCenter(browser, selector) {
  return evaluate(
    browser,
    `(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) return { error: "missing" };
      element.scrollIntoView({ block: "center", inline: "center" });
      const rect = element.getBoundingClientRect();
      return {
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        width: rect.width,
        height: rect.height,
        text: (element.innerText || element.textContent || "").trim(),
        disabled: Boolean(element.disabled),
      };
    })()`,
  );
}

async function click(browser, selector) {
  const target = await elementCenter(browser, selector);
  if (target.error) throw new Error(`cannot click missing ${selector}`);
  if (target.disabled) throw new Error(`cannot click disabled ${selector}: ${target.text}`);
  if (target.width <= 0 || target.height <= 0) throw new Error(`cannot click invisible ${selector}`);
  await browser.client.send(
    "Input.dispatchMouseEvent",
    { type: "mouseMoved", x: target.x, y: target.y },
    browser.pageSession,
  );
  await browser.client.send(
    "Input.dispatchMouseEvent",
    { type: "mousePressed", x: target.x, y: target.y, button: "left", buttons: 1, clickCount: 1 },
    browser.pageSession,
  );
  await browser.client.send(
    "Input.dispatchMouseEvent",
    { type: "mouseReleased", x: target.x, y: target.y, button: "left", buttons: 0, clickCount: 1 },
    browser.pageSession,
  );
  await sleep(60);
}

async function insertText(browser, text) {
  await browser.client.send("Input.insertText", { text }, browser.pageSession);
}

async function pressEnter(browser) {
  const params = {
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
  };
  await browser.client.send("Input.dispatchKeyEvent", { type: "keyDown", ...params, text: "\r" }, browser.pageSession);
  await browser.client.send("Input.dispatchKeyEvent", { type: "keyUp", ...params }, browser.pageSession);
}

async function waitForText(browser, selector, includes, timeoutMs, label) {
  return waitFor(
    label,
    async () => {
      const text = await evaluate(
        browser,
        `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el ? (el.innerText || el.textContent || "") : null; })()`,
      );
      return typeof text === "string" && text.includes(includes) ? text : null;
    },
    timeoutMs,
  );
}

async function auditStorage(browser, params) {
  const expression = `(async () => {
    const token = ${JSON.stringify(params.token)};
    const vaultNeedles = ${JSON.stringify(params.vaultNeedles)};
    const draftNeedle = ${JSON.stringify(params.draftNeedle)};
    const hasAny = (text, needles) => needles.filter((needle) => String(text).includes(needle));
    const local = {};
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      local[key] = localStorage.getItem(key);
    }
    const session = {};
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index);
      session[key] = sessionStorage.getItem(key);
    }
    let indexedDbs = [];
    let indexedError = null;
    try {
      indexedDbs = (await indexedDB.databases()).map((entry) => ({ name: entry.name, version: entry.version }));
    } catch (error) {
      indexedError = String(error);
    }
    const cacheNames = await caches.keys();
    const cacheSnapshots = [];
    for (const name of cacheNames) {
      const cache = await caches.open(name);
      const requests = await cache.keys();
      const entries = [];
      for (const request of requests) {
        const response = await cache.match(request);
        const buffer = response ? await response.arrayBuffer() : new ArrayBuffer(0);
        const bytes = new Uint8Array(buffer);
        const text = new TextDecoder("utf-8").decode(bytes);
        entries.push({
          url: request.url,
          method: request.method,
          status: response ? response.status : null,
          bytes: bytes.length,
          contains_token: token ? text.includes(token) : false,
          vault_hits: hasAny(text, vaultNeedles),
          draft_hit: text.includes(draftNeedle),
        });
      }
      cacheSnapshots.push({ name, entries });
    }
    let opfs = [];
    let opfsError = null;
    try {
      const root = await navigator.storage.getDirectory();
      async function walk(directory, prefix) {
        for await (const [name, handle] of directory.entries()) {
          const entryPath = prefix + name;
          if (handle.kind === "file") {
            const file = await handle.getFile();
            opfs.push({ path: entryPath, size: file.size });
          } else {
            await walk(handle, entryPath + "/");
          }
        }
      }
      await walk(root, "");
    } catch (error) {
      opfsError = String(error);
    }
    const serviceWorkers = [];
    if (navigator.serviceWorker) {
      for (const registration of await navigator.serviceWorker.getRegistrations()) {
        const worker = registration.active || registration.waiting || registration.installing;
        let syncTags = [];
        try {
          if (registration.sync) syncTags = await registration.sync.getTags();
        } catch (error) {
          syncTags = ["unavailable:" + String(error)];
        }
        serviceWorkers.push({
          scope: registration.scope,
          script_url: worker ? worker.scriptURL : null,
          active: registration.active ? registration.active.state : null,
          waiting: registration.waiting ? registration.waiting.state : null,
          installing: registration.installing ? registration.installing.state : null,
          sync_tags: syncTags,
        });
      }
    }
    let storageEstimate = null;
    try {
      if (navigator.storage && navigator.storage.estimate) storageEstimate = await navigator.storage.estimate();
    } catch (error) {
      storageEstimate = { error: String(error) };
    }
    return {
      url: location.href,
      title: document.title,
      cookie: document.cookie,
      local,
      session,
      indexed_dbs: indexedDbs,
      indexed_error: indexedError,
      caches: cacheSnapshots,
      opfs,
      opfs_error: opfsError,
      service_workers: serviceWorkers,
      service_worker_controller: Boolean(navigator.serviceWorker && navigator.serviceWorker.controller),
      service_worker_script: navigator.serviceWorker && navigator.serviceWorker.controller
        ? navigator.serviceWorker.controller.scriptURL
        : null,
      history_state: history.state,
      history_length: history.length,
      storage_estimate: storageEstimate,
    };
  })()`;
  return evaluate(browser, expression, { timeoutMs: 20_000 });
}

function classifyStorage(audit, params) {
  const allowedPatterns = [
    /^exponential\.web\.active-vault$/,
    /^exponential\.web\.preferences\.[A-Za-z0-9._-]+$/,
    /^exponential\.web\.keymap\.[A-Za-z0-9._-]+$/,
    /^exponential\.web\.views\.[A-Za-z0-9._-]+$/,
    /^exponential\.web\.display\.[A-Za-z0-9._-]+$/,
    /^exponential\.web\.drafts\.[A-Za-z0-9._-]+$/,
    /^exponential\.web\.last-route\.[A-Za-z0-9._-]+$/,
    /^exponential\.web\.search-recents\.[A-Za-z0-9._-]+$/,
    /^exponential\.web\.capture\.[A-Za-z0-9._-]+$/,
    /^exponential\.web\.sidebar\./,
    /^exponential\.web\.preferences$/,
  ];
  const keyKinds = {};
  const errors = [];
  for (const [key, value] of Object.entries(audit.local || {})) {
    if (!allowedPatterns.some((pattern) => pattern.test(key))) {
      errors.push(`unexpected localStorage key ${key}`);
      keyKinds[key] = "unexpected";
      continue;
    }
    let kind = "device-local";
    if (key.startsWith("exponential.web.drafts.")) kind = "draft";
    else if (key === "exponential.web.active-vault") kind = "active-vault";
    else if (key.startsWith("exponential.web.last-route.")) kind = "last-route";
    else if (key.startsWith("exponential.web.search-recents.")) kind = "search-recents";
    else if (key.startsWith("exponential.web.preferences")) kind = "preferences";
    else if (key.startsWith("exponential.web.keymap.")) kind = "keymap";
    else if (key.startsWith("exponential.web.views.")) kind = "saved-views";
    else if (key.startsWith("exponential.web.display.")) kind = "display";
    else if (key.startsWith("exponential.web.sidebar.")) kind = "sidebar";
    keyKinds[key] = kind;
    const text = String(value ?? "");
    if (params.token && text.includes(params.token)) errors.push(`token leaked into localStorage ${key}`);
    if (kind === "draft") {
      let envelope = null;
      try {
        envelope = JSON.parse(text);
      } catch {
        errors.push(`draft key ${key} is not JSON`);
      }
      if (envelope) {
        if (envelope.schema !== "exponential.web.drafts" || envelope.schemaVersion !== 1) {
          errors.push(`draft key ${key} has unexpected schema`);
        }
        const drafts = Array.isArray(envelope.drafts) ? envelope.drafts : [];
        if (drafts.length === 0) errors.push(`draft key ${key} is empty`);
        for (const draft of drafts) {
          if (!draft || typeof draft !== "object") {
            errors.push(`draft key ${key} has malformed entry`);
            continue;
          }
          if (draft.content !== params.draftContent) {
            errors.push(`draft key ${key} content mismatch`);
          }
          if (String(draft.content || "").includes(BODY_SENTINEL)) {
            errors.push(`draft key ${key} contains vault body sentinel`);
          }
          if (!draft.base_revisions || Object.keys(draft.base_revisions).length === 0) {
            errors.push(`draft key ${key} missing base revisions`);
          }
          if (!Number.isFinite(Number(draft.expires_at)) || Number(draft.expires_at) <= Date.now()) {
            errors.push(`draft key ${key} missing future expiry`);
          }
        }
      }
      if (text.includes(BODY_SENTINEL) || text.includes(TASK_TITLE)) {
        errors.push(`draft key ${key} contains vault content sentinel`);
      }
    } else {
      if (text.includes(BODY_SENTINEL) || text.includes(TASK_TITLE)) {
        errors.push(`localStorage key ${key} contains vault content sentinel`);
      }
      if (text.includes(params.draftSentinel)) {
        errors.push(`localStorage key ${key} contains draft sentinel`);
      }
      if (text.length > 4096) errors.push(`localStorage key ${key} is unexpectedly large (${text.length})`);
    }
  }
  if (Object.keys(audit.session || {}).length > 0) errors.push("sessionStorage is not empty");
  if ((audit.indexed_dbs || []).length > 0) errors.push("IndexedDB contains databases");
  if (audit.indexed_error) errors.push(`IndexedDB listing failed: ${audit.indexed_error}`);
  if ((audit.opfs || []).length > 0) errors.push("OPFS contains entries");
  if (audit.opfs_error) errors.push(`OPFS listing failed: ${audit.opfs_error}`);
  if (audit.cookie) errors.push("document.cookie is not empty");
  if (String(JSON.stringify(audit.history_state || null)).includes(params.token)) {
    errors.push("token leaked into history.state");
  }
  if (audit.url.includes("token=")) errors.push("token remains in location URL");
  const registrations = audit.service_workers || [];
  if (registrations.length !== 1) errors.push(`expected one service worker registration, got ${registrations.length}`);
  for (const registration of registrations) {
    if (registration.scope !== `${params.baseUrl}/`) {
      errors.push(`unexpected service worker scope ${registration.scope}`);
    }
    if (registration.script_url !== `${params.baseUrl}/sw.js`) {
      errors.push(`unexpected service worker script ${registration.script_url}`);
    }
    if (registration.active !== "activated") {
      errors.push(`service worker not activated: ${registration.active}`);
    }
    if ((registration.sync_tags || []).length > 0) {
      errors.push(`service worker has background sync tags: ${JSON.stringify(registration.sync_tags)}`);
    }
  }
  if (!audit.service_worker_controller) errors.push("service worker is not controlling the page");
  const caches = audit.caches || [];
  if (caches.length !== 1) errors.push(`expected one Cache Storage entry, got ${caches.length}`);
  const expectedCache = caches[0];
  if (expectedCache && expectedCache.name !== params.expectedCacheName) {
    errors.push(`unexpected cache name ${expectedCache.name}`);
  }
  const expectedUrls = policy.STATIC_ASSETS.map((asset) => `${params.baseUrl}${asset}`).sort();
  const actualUrls = expectedCache ? expectedCache.entries.map((entry) => entry.url).sort() : [];
  if (JSON.stringify(actualUrls) !== JSON.stringify(expectedUrls)) {
    errors.push(`unexpected cached URLs: ${JSON.stringify(actualUrls)}`);
  }
  for (const entry of expectedCache ? expectedCache.entries : []) {
    if (entry.method !== "GET" || entry.status !== 200) {
      errors.push(`unexpected cached entry ${entry.url} ${entry.method} ${entry.status}`);
    }
    if (entry.contains_token) errors.push(`token found in cached ${entry.url}`);
    if (entry.vault_hits.length > 0) {
      errors.push(`vault data in cached ${entry.url}: ${entry.vault_hits.join(",")}`);
    }
    if (entry.draft_hit) errors.push(`draft content found in cached ${entry.url}`);
    if (entry.url.includes("/api") || entry.url.includes(".org")) {
      errors.push(`forbidden cached URL ${entry.url}`);
    }
  }
  const localChars = Object.values(audit.local || {}).reduce(
    (total, value) => total + String(value ?? "").length,
    0,
  );
  return {
    errors,
    key_kinds: keyKinds,
    local_storage_chars: localChars,
    allowed_local_keys: Object.keys(audit.local || {}),
    session_keys: Object.keys(audit.session || {}),
    indexed_dbs: audit.indexed_dbs,
    opfs: audit.opfs,
    cache_name: expectedCache ? expectedCache.name : null,
    cache_entry_count: expectedCache ? expectedCache.entries.length : 0,
    cache_urls: actualUrls,
    service_workers: registrations,
    storage_estimate: audit.storage_estimate,
  };
}

async function driveOnlineFlow(browser, timeoutMs) {
  await waitForText(browser, "#status", "Connected", timeoutMs, "connected status");
  await waitForText(browser, "#view", TASK_TITLE, timeoutMs, "task list row");
  const list = await evaluate(
    browser,
    `(() => {
      const row = document.querySelector('#view [data-id="web5-offline-task"]');
      const rows = [...document.querySelectorAll('#view [data-row-key]')];
      return {
        route: location.pathname,
        row_count: rows.length,
        row_text: row ? (row.innerText || row.textContent || "").trim() : "",
        has_target_row: Boolean(row),
      };
    })()`,
  );
  if (!list.has_target_row || !list.row_text.includes(TASK_TITLE)) {
    throw new Error(`list flow did not render target row: ${JSON.stringify(list)}`);
  }
  await click(browser, '#view [data-id="web5-offline-task"] .exp-row-open');
  await pressEnter(browser);
  await waitFor(
    "detail route",
    async () => {
      const location = await evaluate(browser, "location.pathname");
      const detail = await evaluate(
        browser,
        `(() => {
          const node = document.querySelector('.exp-detail');
          if (!node) return null;
          return { text: (node.innerText || node.textContent || "").trim() };
        })()`,
      );
      return location.includes("/tasks/web5-offline-task") && detail && detail.text.includes(TASK_TITLE)
        ? { route: location, detail_text_length: detail.text.length, has_body: detail.text.includes(SEARCH_TERM) }
        : null;
    },
    timeoutMs,
  );
  const detail = await evaluate(
    browser,
    `(() => {
      const node = document.querySelector('.exp-detail');
      return {
        route: location.pathname,
        text: node ? (node.innerText || node.textContent || "").trim() : "",
      };
    })()`,
  );
  if (!detail.text.includes(TASK_TITLE)) throw new Error("detail flow did not render task title");

  await click(browser, "#search-trigger");
  await waitFor("search route", () => evaluate(browser, "location.pathname === '/search'"), timeoutMs);
  await waitFor(
    "search input",
    () => evaluate(browser, "Boolean(document.querySelector('#search-input'))"),
    timeoutMs,
  );
  await click(browser, "#search-input");
  await insertText(browser, SEARCH_TERM);
  const search = await waitFor(
    "search result",
    async () => {
      return evaluate(
        browser,
        `(() => {
          const hit = document.querySelector('.exp-search-hit-open');
          if (!hit) return null;
          const text = (hit.innerText || hit.textContent || '').trim();
          return text.includes(${JSON.stringify(TASK_TITLE)}) && text.includes(${JSON.stringify(SEARCH_TERM)})
            ? { route: location.pathname + location.search, hit_text: text, aria_label: hit.getAttribute('aria-label') }
            : null;
        })()`,
      );
    },
    timeoutMs,
  );

  await click(browser, "#new-task");
  await waitFor(
    "capture composer",
    () => evaluate(browser, "Boolean(document.querySelector('#composer-dialog #composer-title'))"),
    timeoutMs,
  );
  await click(browser, "#composer-title");
  await insertText(browser, params_draft_text());
  await waitFor(
    "capture draft persistence",
    () =>
      evaluate(
        browser,
        `(() => {
          const values = [];
          for (let index = 0; index < localStorage.length; index += 1) {
            const key = localStorage.key(index);
            if (key.startsWith('exponential.web.drafts.')) values.push(localStorage.getItem(key) || '');
          }
          return values.some((value) => value.includes(${JSON.stringify(DRAFT_SENTINEL)}));
        })()`,
      ),
    timeoutMs,
  );
  await click(browser, "#composer-close");
  await waitFor(
    "save draft guard",
    () => evaluate(browser, "Boolean(document.querySelector('#composer-save-draft'))"),
    timeoutMs,
  );
  await click(browser, "#composer-save-draft");
  await waitFor(
    "composer closed",
    () => evaluate(browser, "!document.querySelector('#composer-dialog')"),
    timeoutMs,
  );
  await waitFor(
    "drafts sidebar",
    () =>
      evaluate(
        browser,
        `(() => {
          const section = document.querySelector('#drafts-section');
          const text = (section && (section.innerText || section.textContent)) || '';
          return section && !section.hidden && text.includes(${JSON.stringify(DRAFT_SENTINEL)});
        })()`,
      ),
    timeoutMs,
  );
  const finalState = await evaluate(
    browser,
    `(() => {
      const drafts = document.querySelector('#drafts-section');
      return {
        route: location.pathname + location.search,
        url: location.href,
        history_state: history.state,
        drafts_text: drafts ? (drafts.innerText || drafts.textContent || '').trim() : '',
        token_attribute: document.querySelector('#token')
          ? document.querySelector('#token').getAttribute('value')
          : null,
        token_in_outer_html: document.documentElement.outerHTML.includes(${JSON.stringify(browser.token)}),
      };
    })()`,
  );
  const audit = await evaluate(browser, "window.__expAudit || { csp: [], errors: [], rejections: [] }");
  return {
    list,
    detail: { route: detail.route, title_present: detail.text.includes(TASK_TITLE), body_present: detail.text.includes(SEARCH_TERM) },
    search,
    draft: { saved: true, sidebar_text: finalState.drafts_text, content: DRAFT_SENTINEL },
    token_stripped: !finalState.url.includes("token=") && !finalState.token_in_outer_html && !finalState.token_attribute,
    final_url: finalState.url,
    history_state: finalState.history_state,
    page_audit: audit,
  };
}

function params_draft_text() {
  return `${DRAFT_SENTINEL} — do not submit`;
}

async function snapshotStorage(browser) {
  return evaluate(
    browser,
    `(async () => {
      const local = [];
      for (const key of Object.keys(localStorage).sort()) {
        local.push([key, localStorage.getItem(key)]);
      }
      const session = [];
      for (const key of Object.keys(sessionStorage).sort()) {
        session.push([key, sessionStorage.getItem(key)]);
      }
      let indexed = [];
      let indexedError = null;
      try {
        indexed = (await indexedDB.databases())
          .map((entry) => ({ name: entry.name, version: entry.version }))
          .sort((left, right) => String(left.name).localeCompare(String(right.name)));
      } catch (error) {
        indexedError = String(error);
      }
      const opfs = [];
      let opfsError = null;
      try {
        const root = await navigator.storage.getDirectory();
        async function walk(directory, prefix) {
          for await (const [name, handle] of directory.entries()) {
            const entryPath = prefix + name;
            if (handle.kind === "file") {
              const file = await handle.getFile();
              opfs.push({ path: entryPath, size: file.size });
            } else {
              await walk(handle, entryPath + "/");
            }
          }
        }
        await walk(root, "");
        opfs.sort((left, right) => left.path.localeCompare(right.path));
      } catch (error) {
        opfsError = String(error);
      }
      async function digest(bytes) {
        if (globalThis.crypto && crypto.subtle) {
          const buffer = await crypto.subtle.digest("SHA-256", bytes);
          return Array.from(new Uint8Array(buffer))
            .map((byte) => byte.toString(16).padStart(2, "0"))
            .join("");
        }
        let hash = 2166136261;
        for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
        return "fnv:" + (hash >>> 0).toString(16).padStart(8, "0");
      }
      const cacheSnapshots = [];
      for (const name of (await caches.keys()).sort()) {
        const cache = await caches.open(name);
        const entries = [];
        for (const request of await cache.keys()) {
          const response = await cache.match(request);
          const bytes = response
            ? new Uint8Array(await response.arrayBuffer())
            : new Uint8Array(0);
          entries.push({
            url: request.url,
            method: request.method,
            status: response ? response.status : null,
            bytes: bytes.length,
            sha256: await digest(bytes),
          });
        }
        entries.sort((left, right) => left.url.localeCompare(right.url));
        cacheSnapshots.push({ name, entries });
      }
      cacheSnapshots.sort((left, right) => left.name.localeCompare(right.name));
      const registrations = [];
      const syncTags = [];
      if (navigator.serviceWorker) {
        for (const registration of await navigator.serviceWorker.getRegistrations()) {
          const worker = registration.active || registration.waiting || registration.installing;
          let tags = [];
          try {
            if (registration.sync) tags = await registration.sync.getTags();
          } catch (error) {
            tags = ["unavailable:" + String(error)];
          }
          syncTags.push(...tags);
          registrations.push({
            scope: registration.scope,
            script_url: worker ? worker.scriptURL : null,
            active: registration.active ? registration.active.state : null,
            waiting: registration.waiting ? registration.waiting.state : null,
            installing: registration.installing ? registration.installing.state : null,
            sync_tags: tags,
          });
        }
      }
      registrations.sort((left, right) => String(left.scope).localeCompare(String(right.scope)));
      syncTags.sort();
      return {
        local,
        session,
        cookies: document.cookie,
        indexed_dbs: indexed,
        indexed_error: indexedError,
        opfs,
        opfs_error: opfsError,
        caches: cacheSnapshots,
        service_workers: registrations,
        sync_tags: syncTags,
      };
    })()`,
    { timeoutMs: 20_000 },
  );
}

async function offlineCheck(browser, log, baseUrl, timeoutMs) {
  const before = await snapshotStorage(browser);
  const responsesBefore = log.responses.length;
  const requestsBefore = log.requests.length;
  const failuresBefore = log.failures.length;
  await navigate(browser, `${baseUrl}/tasks/web5-offline-task`, timeoutMs);
  const state = await waitFor(
    "offline service-unavailable state",
    () =>
      evaluate(
        browser,
        `(async () => {
          const banner = document.querySelector('#service-unavailable');
          if (!banner) return null;
          const text = (banner.innerText || banner.textContent || '').trim();
          if (!text.includes('Local service unavailable') || !text.includes('exp CLI')) return null;
          const status = document.querySelector('#status');
          const pill = document.querySelector('#connection-pill');
          const shell = document.querySelector('#app-shell');
          const gate = document.querySelector('#connection-gate');
          const newTask = document.querySelector('#new-task');
          const bodyText = document.body.innerText || document.body.textContent || '';
          const drafts = document.querySelector('#drafts-section');
          return {
            banner_text: text,
            role: banner.getAttribute('role'),
            state: banner.getAttribute('data-state'),
            retry_label: (document.querySelector('#service-retry')?.textContent || '').trim(),
            status_text: (status?.textContent || '').trim(),
            connection_pill: pill?.getAttribute('data-state'),
            app_connection: shell?.getAttribute('data-connection'),
            gate_hidden: gate ? gate.hidden : null,
            new_task_disabled: newTask ? newTask.disabled : null,
            new_task_title: newTask ? newTask.getAttribute('title') : null,
            has_vault_title: bodyText.includes(${JSON.stringify(TASK_TITLE)}),
            has_body_sentinel: bodyText.includes(${JSON.stringify(BODY_SENTINEL)}),
            has_draft_text: bodyText.includes(${JSON.stringify(DRAFT_SENTINEL)}),
            view_text: (document.querySelector('#view')?.innerText || '').trim(),
            drafts_hidden: drafts ? drafts.hidden : null,
            url: location.href,
            controller: Boolean(navigator.serviceWorker && navigator.serviceWorker.controller),
            caches: await caches.keys(),
            local_keys: Object.keys(localStorage),
            session_keys: Object.keys(sessionStorage),
            indexed_count: (await indexedDB.databases()).length,
            composer_open: Boolean(document.querySelector('#composer-dialog')),
            audit: window.__expAudit || { csp: [], errors: [], rejections: [] },
          };
        })()`,
      ),
    timeoutMs,
  );
  const after = await snapshotStorage(browser);
  const offlineRequests = log.requests.slice(requestsBefore);
  const offlineFailures = log.failures.slice(failuresBefore);
  const offlineResponses = log.responses.slice(responsesBefore);
  const documentResponse = offlineResponses.find(
    (entry) => entry.url === `${baseUrl}/tasks/web5-offline-task` && entry.target === "page",
  );
  const servedFromServiceWorker =
    Boolean(documentResponse && documentResponse.fromServiceWorker) ||
    offlineResponses.some((entry) => entry.url === `${baseUrl}/tasks/web5-offline-task` && entry.fromServiceWorker);
  const changedParts = [];
  for (const key of [
    "local",
    "session",
    "cookies",
    "indexed_dbs",
    "indexed_error",
    "opfs",
    "opfs_error",
    "caches",
    "service_workers",
    "sync_tags",
  ]) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) changedParts.push(key);
  }
  if (changedParts.length > 0) {
    throw new Error(`offline shell changed browser storage: ${changedParts.join(", ")}`);
  }
  if (after.opfs.length !== 0 || after.opfs_error) {
    throw new Error(`offline shell has OPFS entries or read error: ${after.opfs.length}/${after.opfs_error}`);
  }
  if (after.indexed_dbs.length !== 0 || after.indexed_error) {
    throw new Error(`offline shell has IndexedDB entries or read error: ${after.indexed_dbs.length}/${after.indexed_error}`);
  }
  if (after.sync_tags.length > 0) {
    throw new Error(`offline shell registered background sync: ${JSON.stringify(after.sync_tags)}`);
  }
  const countCacheEntries = (snapshot) =>
    snapshot.caches.reduce((total, cache) => total + cache.entries.length, 0);
  return {
    state,
    served_from_service_worker: servedFromServiceWorker,
    document_response: documentResponse || null,
    offline_request_count: offlineRequests.length,
    offline_failed_request_count: offlineFailures.length,
    offline_failed_requests: offlineFailures.map((entry) => ({
      error: entry.errorText,
      canceled: entry.canceled,
      blocked_reason: entry.blockedReason,
    })),
    storage_unchanged: true,
    cache_unchanged: JSON.stringify(before.caches) === JSON.stringify(after.caches),
    cache_entry_count_before: countCacheEntries(before),
    cache_entry_count_after: countCacheEntries(after),
    cache_snapshot_sha256_before: sha256(JSON.stringify(before.caches)),
    cache_snapshot_sha256_after: sha256(JSON.stringify(after.caches)),
    storage_snapshot_sha256_before: sha256(JSON.stringify(before)),
    storage_snapshot_sha256_after: sha256(JSON.stringify(after)),
    opfs_entries: after.opfs.length,
    sync_tags: after.sync_tags,
  };
}

function summarizeNetwork(log, token, baseUrl) {
  const requests = log.redactedRequests(token, baseUrl);
  const nonLoopback = requests.filter((entry) => !entry.loopback);
  const failures = log.failures.map((entry) => {
    const request = log.requests.find((candidate) => candidate.requestId === entry.requestId);
    return {
      url: request ? redactUrl(request.url, token) : null,
      error: entry.errorText,
      canceled: entry.canceled,
      blocked_reason: entry.blockedReason,
    };
  });
  return {
    total_requests: requests.length,
    unique_paths: [...new Set(requests.map((entry) => {
      const url = new URL(entry.url.replace("[redacted]", "redacted"));
      return url.pathname + (url.search ? "?token=[redacted]" : "");
    }))].sort(),
    non_loopback_requests: nonLoopback,
    methods: [...new Set(requests.map((entry) => entry.method))].sort(),
    targets: [...new Set(requests.map((entry) => entry.target))].sort(),
    web_sockets: log.webSockets,
    failures,
    requests,
    responses_from_service_worker: log.responses
      .filter((entry) => entry.fromServiceWorker)
      .map((entry) => ({ url: redactUrl(entry.url, token), target: entry.target, status: entry.status })),
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(
      `Usage: node offline_browser.mjs [--binary PATH] [--chrome PATH] [--keep-temp] [--timeout MS]\n` +
        `Starts the release web example on a temp vault with a private 0700 lock dir and verifies\n` +
        `loopback-only browser requests, strict CSP/no-store assets, local storage/cache audits,\n` +
        `service-worker shell caching and the offline service-unavailable state via headless Chrome CDP.`,
    );
    return;
  }
  const chrome = findChrome(options.chrome);
  if (!chrome) {
    console.log(
      JSON.stringify({
        available: false,
        reason: "Chromium-family browser unavailable; install Chrome/Chromium or set CHROME_PATH/EXP_CHROME",
      }),
    );
    process.exitCode = 77;
    return;
  }
  const binVersion = spawnSync(chrome, ["--version"], { encoding: "utf8" });
  const chromeVersionLine = (binVersion.stdout || "").trim();
  let tempRoot = null;
  let server = null;
  let browser = null;
  let result = null;
  let primaryError = null;
  let secretToken = "";
  const startedAt = Date.now();
  try {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "exp-web-offline-"));
    const profile = path.join(tempRoot, "profile");
    fs.mkdirSync(profile, { mode: 0o700 });
    fs.chmodSync(profile, 0o700);
    const fixture = writeFixtureVault(tempRoot);
    server = await startServer(options.binary, fixture, DEFAULT_START_TIMEOUT_MS);
    const baseUrl = server.baseUrl;
    const token = server.token;
    secretToken = token;
    const servedAudit = await auditServedAssets(baseUrl);
    browser = await launchBrowser(chrome, profile, DEFAULT_START_TIMEOUT_MS);
    browser.token = token;
    const log = new NetworkLog(browser.client);
    await setupPage(browser, log, options.timeout);
    if (log.autoAttachError !== null) {
      throw new Error(`service-worker target auto-attach failed: ${log.autoAttachError}`);
    }
    const browserVersion = await browser.client.send("Browser.getVersion");
    const launchUrl = `${baseUrl}/?token=${encodeURIComponent(token)}`;
    await navigate(browser, launchUrl, options.timeout);
    const flow = await driveOnlineFlow(browser, options.timeout);
    const workers = await attachExistingWorkers(browser, log, baseUrl);
    const storageAudit = await auditStorage(browser, {
      token,
      vaultNeedles: [TASK_TITLE, BODY_SENTINEL],
      draftNeedle: DRAFT_SENTINEL,
      draftContent: params_draft_text(),
      baseUrl,
      expectedCacheName: servedAudit.expected_cache_name,
    });
    const storageClassification = classifyStorage(storageAudit, {
      token,
      draftSentinel: DRAFT_SENTINEL,
      draftContent: params_draft_text(),
      baseUrl,
      expectedCacheName: servedAudit.expected_cache_name,
    });
    const cdpCookies = await browser.client.send("Network.getAllCookies", {}, browser.pageSession);
    const onlineAudit = flow.page_audit || { csp: [], errors: [], rejections: [] };
    if ((onlineAudit.csp || []).length > 0) {
      throw new Error(`online CSP violations: ${JSON.stringify(onlineAudit.csp)}`);
    }
    if ((onlineAudit.errors || []).length > 0 || (onlineAudit.rejections || []).length > 0) {
      throw new Error(`online page errors: ${JSON.stringify(onlineAudit)}`);
    }
    if (storageClassification.errors.length > 0) {
      throw new Error(`storage audit failed:\n${storageClassification.errors.join("\n")}`);
    }
    if (!flow.token_stripped) throw new Error("launch token was not stripped from URL/DOM/history");
    if ((cdpCookies.cookies || []).length > 0) {
      throw new Error(`browser cookies are not empty: ${JSON.stringify(cdpCookies.cookies)}`);
    }
    const tokenBearing = log.requests.filter((entry) => entry.url.includes(token));
    if (tokenBearing.length !== 1 || tokenBearing[0].url !== launchUrl) {
      throw new Error(
        `expected only the initial launch navigation to carry the launch token, got ${tokenBearing.length}`,
      );
    }
    const tokenQueryRequests = log.requests.filter((entry) => entry.url.includes("token="));
    if (tokenQueryRequests.length !== 1) {
      throw new Error(`token query leaked to another request: ${tokenQueryRequests.length}`);
    }
    if (!isLoopbackUrl(flow.final_url, baseUrl)) {
      throw new Error(`unexpected final URL ${flow.final_url}`);
    }
    const onlineNetwork = summarizeNetwork(log, token, baseUrl);
    if (onlineNetwork.non_loopback_requests.length > 0) {
      throw new Error(
        `non-loopback browser requests: ${JSON.stringify(onlineNetwork.non_loopback_requests)}`,
      );
    }
    if (onlineNetwork.web_sockets.length > 0) {
      throw new Error(`web socket requests observed: ${JSON.stringify(onlineNetwork.web_sockets)}`);
    }
    if (onlineNetwork.failures.length > 0) {
      throw new Error(`online network failures: ${JSON.stringify(onlineNetwork.failures)}`);
    }
    if (onlineNetwork.requests.some((entry) => entry.url.includes(token))) {
      throw new Error("token leaked into summary request log");
    }
    const onlineLogEntries = log.logEntries.filter(
      (entry) => entry.source === "security" || /Content Security Policy|Refused to/i.test(entry.text),
    );
    if (onlineLogEntries.length > 0) {
      throw new Error(`online CSP/security log entries: ${JSON.stringify(onlineLogEntries)}`);
    }
    if (log.autoAttachError !== null) {
      throw new Error(`service-worker target auto-attach failed: ${log.autoAttachError}`);
    }
    const serviceWorkerTarget = log.attachedTargets.find(
      (target) =>
        target.type === "service_worker" &&
        target.url === `${baseUrl}/sw.js` &&
        typeof target.sessionId === "string",
    );
    if (!serviceWorkerTarget || serviceWorkerTarget.waitingForDebugger !== true) {
      throw new Error(
        `service worker target was not paused and auto-attached before install: ${JSON.stringify(log.attachedTargets)}`,
      );
    }
    const serviceWorkerRequests = log.requests.filter((entry) => entry.target === "service_worker");
    const serviceWorkerFetchPaths = new Set(
      serviceWorkerRequests
        .filter((entry) => entry.method === "GET")
        .map((entry) => new URL(entry.url).pathname),
    );
    const missingServiceWorkerAssets = policy.STATIC_ASSETS.filter(
      (asset) => !serviceWorkerFetchPaths.has(asset),
    );
    if (missingServiceWorkerAssets.length > 0) {
      throw new Error(
        `service worker install fetch log missing allowlisted assets: ${missingServiceWorkerAssets.join(", ")}`,
      );
    }

    await server.stop();
    server = null;
    const offline = await offlineCheck(browser, log, baseUrl, options.timeout);
    const state = offline.state;
    if (!offline.served_from_service_worker) {
      throw new Error("offline navigation was not served from the service worker cache");
    }
    const offlineErrors = [];
    if (!state.url.startsWith(`${baseUrl}/tasks/web5-offline-task`)) {
      offlineErrors.push(`unexpected offline URL ${state.url}`);
    }
    if (state.role !== "alert" || state.state !== "service-unavailable") {
      offlineErrors.push(`unexpected offline banner role/state ${state.role}/${state.state}`);
    }
    if (!state.banner_text.includes("Local service unavailable") || !state.banner_text.includes("exp CLI")) {
      offlineErrors.push(`offline banner text missing guidance: ${state.banner_text}`);
    }
    if (state.retry_label !== "Retry") offlineErrors.push(`offline Retry button label ${state.retry_label}`);
    if (state.status_text !== "Local service unavailable") {
      offlineErrors.push(`offline status text ${state.status_text}`);
    }
    if (state.connection_pill !== "offline" || state.app_connection !== "offline") {
      offlineErrors.push(`offline connection chrome ${state.connection_pill}/${state.app_connection}`);
    }
    if (state.gate_hidden !== true) offlineErrors.push("offline connection gate is not hidden");
    if (state.new_task_disabled !== true) offlineErrors.push("offline New task control is not disabled");
    if (state.new_task_title !== "Local service unavailable; start the service and retry") {
      offlineErrors.push(`offline New task reason ${JSON.stringify(state.new_task_title)}`);
    }
    if (state.has_vault_title || state.has_body_sentinel) {
      offlineErrors.push("offline shell displays cached vault content");
    }
    if (state.has_draft_text !== false) {
      offlineErrors.push("offline shell displays draft content as cached vault data");
    }
    if (state.view_text !== "") {
      offlineErrors.push(`offline view is not empty: ${JSON.stringify(state.view_text)}`);
    }
    if (state.drafts_hidden !== true) offlineErrors.push("offline drafts section is not hidden");
    if (
      !Array.isArray(state.caches) ||
      state.caches.length !== 1 ||
      state.caches[0] !== servedAudit.expected_cache_name
    ) {
      offlineErrors.push(`unexpected offline caches ${JSON.stringify(state.caches)}`);
    }
    if (!offline.storage_unchanged || !offline.cache_unchanged) {
      offlineErrors.push("offline shell changed browser storage or Cache Storage");
    }
    if (state.controller !== true) offlineErrors.push("offline shell lost service worker controller");
    if ((state.session_keys || []).length > 0) offlineErrors.push("offline shell wrote sessionStorage");
    if (state.indexed_count !== 0) offlineErrors.push("offline shell created IndexedDB databases");
    if (state.composer_open) offlineErrors.push("offline shell restored a write composer");
    if ((state.audit?.csp || []).length > 0) {
      offlineErrors.push(`offline CSP violations: ${JSON.stringify(state.audit.csp)}`);
    }
    if ((state.audit?.errors || []).length > 0 || (state.audit?.rejections || []).length > 0) {
      offlineErrors.push(`offline page errors: ${JSON.stringify(state.audit)}`);
    }
    const offlineNetwork = summarizeNetwork(log, token, baseUrl);
    if (offlineNetwork.non_loopback_requests.length > 0) {
      offlineErrors.push(
        `offline non-loopback requests: ${JSON.stringify(offlineNetwork.non_loopback_requests)}`,
      );
    }
    if (offlineNetwork.web_sockets.length > 0) {
      offlineErrors.push(`offline web sockets: ${JSON.stringify(offlineNetwork.web_sockets)}`);
    }
    if (offlineNetwork.failures.some((entry) => !entry.url || !isLoopbackUrl(entry.url, baseUrl))) {
      offlineErrors.push(`offline failure outside loopback: ${JSON.stringify(offlineNetwork.failures)}`);
    }
    if (offlineErrors.length > 0) {
      throw new Error(`offline checks failed:\n${offlineErrors.join("\n")}`);
    }
    const vaultHashesAfter = Object.fromEntries(
      Object.keys(fixture.hashes).map((name) => [
        name,
        sha256(fs.readFileSync(path.join(fixture.vault, name))),
      ]),
    );
    if (JSON.stringify(vaultHashesAfter) !== JSON.stringify(fixture.hashes)) {
      throw new Error("vault bytes changed during read-only/offline verification");
    }
    const fullNetwork = summarizeNetwork(log, token, baseUrl);
    result = {
      available: true,
      duration_ms: Date.now() - startedAt,
      versions: {
        chrome_version_line: chromeVersionLine,
        browser_product: browserVersion.product,
        browser_revision: browserVersion.revision,
        browser_user_agent: browserVersion.userAgent,
        browser_js_version: browserVersion.jsVersion,
        chrome_executable: chrome,
        node: process.version,
        platform: `${process.platform}/${process.arch}`,
        release_binary: options.binary,
      },
      fixture: {
        vault_id: VAULT_ID,
        files: Object.keys(fixture.hashes).sort(),
        file_sha256: fixture.hashes,
        vault_unchanged: true,
        task_title: TASK_TITLE,
        body_sentinel: BODY_SENTINEL,
        draft_content: params_draft_text(),
      },
      launch: {
        url_redacted: redactUrl(launchUrl, token),
        stripped_url: flow.final_url,
        token_stripped: flow.token_stripped,
        token_bearing_requests: 1,
        auth_cookie_count: (cdpCookies.cookies || []).length,
      },
      served_assets: servedAudit,
      network: {
        host_resolver_rules: HOST_RESOLVER_RULES,
        ...fullNetwork,
        request_count_before_offline: onlineNetwork.total_requests,
        offline_request_count: offline.offline_request_count,
        offline_failed_requests: offline.offline_failed_requests,
        served_from_service_worker_offline: offline.served_from_service_worker,
        offline_document_response: offline.document_response,
        attached_targets: [
          ...new Set([
            ...log.attachedTargets.map((target) => `${target.type}:${target.url}`),
            ...workers.map((target) => `${target.type}:${target.url}`),
            `page:${launchUrl.split("?")[0]}`,
          ]),
        ],
        auto_attach_error: log.autoAttachError,
        auto_attached_targets: log.attachedTargets.filter((target) => target.sessionId),
        service_worker_auto_attached: true,
        service_worker_auto_attach_waiting_for_debugger: serviceWorkerTarget.waitingForDebugger,
        service_worker_install_request_count: serviceWorkerRequests.length,
        service_worker_static_assets_covered: policy.STATIC_ASSETS.length,
      },
      flow,
      storage: {
        ...storageClassification,
        audit_details: {
          local_keys: Object.keys(storageAudit.local || {}),
          local_values_redacted: Object.fromEntries(
            Object.entries(storageAudit.local || {}).map(([key, value]) => [
              key,
              String(value).replace(token, "[redacted-token]"),
            ]),
          ),
          session_keys: Object.keys(storageAudit.session || {}),
          indexed_dbs: storageAudit.indexed_dbs,
          indexed_error: storageAudit.indexed_error,
          opfs: storageAudit.opfs,
          opfs_error: storageAudit.opfs_error,
          service_workers: storageAudit.service_workers,
          service_worker_controller: storageAudit.service_worker_controller,
          service_worker_script: storageAudit.service_worker_script,
          cookies: storageAudit.cookie,
          history_state_redacted: JSON.parse(
            JSON.stringify(storageAudit.history_state || null).replaceAll(token, "[redacted-token]"),
          ),
          history_length: storageAudit.history_length,
          storage_estimate: storageAudit.storage_estimate,
        },
      },
      offline: {
        served_from_service_worker: offline.served_from_service_worker,
        document_response: offline.document_response,
        state,
        storage_unchanged: offline.storage_unchanged,
        cache_unchanged: offline.cache_unchanged,
        cache_entry_count_before: offline.cache_entry_count_before,
        cache_entry_count_after: offline.cache_entry_count_after,
        cache_snapshot_sha256_before: offline.cache_snapshot_sha256_before,
        cache_snapshot_sha256_after: offline.cache_snapshot_sha256_after,
        storage_snapshot_sha256_before: offline.storage_snapshot_sha256_before,
        storage_snapshot_sha256_after: offline.storage_snapshot_sha256_after,
        opfs_entries: offline.opfs_entries,
        sync_tags: offline.sync_tags,
        offline_request_count: offline.offline_request_count,
        offline_failed_requests: offline.offline_failed_requests,
      },
    };
  } catch (error) {
    primaryError = error;
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch {
        // Best effort.
      }
    }
    if (server) {
      try {
        await server.stop();
      } catch {
        // Best effort.
      }
    }
    if (!options.keepTemp && tempRoot) await removeDirectory(tempRoot);
  }
  if (!options.keepTemp && tempRoot && fs.existsSync(tempRoot)) {
    const cleanupMessage = `temporary profile/vault directory was not removed after cleanup: ${tempRoot}`;
    if (primaryError) {
      throw new Error(sanitizeOutput(`${primaryError.message || primaryError}; ${cleanupMessage}`, secretToken));
    }
    throw new Error(cleanupMessage);
  }
  if (primaryError) {
    throw new Error(
      sanitizeOutput(primaryError && primaryError.message ? primaryError.message : String(primaryError), secretToken),
    );
  }
  if (result) {
    const removed = !tempRoot || !fs.existsSync(tempRoot);
    if (!options.keepTemp && !removed) {
      throw new Error(`temporary profile/vault directory was not removed after cleanup: ${tempRoot}`);
    }
    result.cleanup = {
      keep_temp: options.keepTemp,
      temp_root: options.keepTemp ? tempRoot : null,
      temp_profile_removed: options.keepTemp ? false : removed,
    };
    console.log(JSON.stringify(result, null, 2));
  }
}

const isMain =
  typeof process.argv[1] === "string" &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();

export { navigate, sanitizeOutput, snapshotStorage, startServer };
