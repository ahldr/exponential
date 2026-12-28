import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const RUNS = 5;
const NAVIGATION_TIMEOUT_MS = 10_000;
const DEFAULT_BROWSER_START_TIMEOUT_MS = 15_000;
const DEFAULT_RPC_TIMEOUT_MS = 15_000;
const SOCKET_OPEN_TIMEOUT_MS = 10_000;
const TARGET_LIST_TIMEOUT_MS = 2_000;

function envTimeout(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const BROWSER_START_TIMEOUT_MS = envTimeout(
  "EXP_BROWSER_START_TIMEOUT_MS",
  DEFAULT_BROWSER_START_TIMEOUT_MS,
);
const RPC_TIMEOUT_MS = envTimeout("EXP_BROWSER_RPC_TIMEOUT_MS", DEFAULT_RPC_TIMEOUT_MS);

let activeResource = null;
let handlingSignal = false;

function arg(name, fallback = "") {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1] || fallback;
}

function isExecutable(candidate) {
  try {
    fs.accessSync(candidate, fs.constants.X_OK);
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function findExecutable(name) {
  for (const directory of (process.env.PATH || "").split(path.delimiter)) {
    if (!directory) continue;
    const candidate = path.join(directory, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function findBrowser() {
  if (process.env.EXP_BROWSER && isExecutable(process.env.EXP_BROWSER)) {
    return process.env.EXP_BROWSER;
  }
  const platformCandidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : [];
  for (const candidate of platformCandidates) {
    if (isExecutable(candidate)) return candidate;
  }
  for (const name of ["google-chrome", "chromium", "chromium-browser"]) {
    const executable = findExecutable(name);
    if (executable) return executable;
  }
  return null;
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function percentile(values, fraction) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.ceil(fraction * sorted.length) - 1);
  return sorted[index];
}

function isLoopbackUrl(raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return true;
  }
  if (!["http:", "https:", "ws:", "wss:"].includes(parsed.protocol)) return true;
  return ["127.0.0.1", "::1", "[::1]", "localhost"].includes(parsed.hostname);
}

function withTimeout(promise, milliseconds, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${milliseconds} ms`)),
      milliseconds,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function removeDirectory(directory) {
  if (!directory) return;
  for (let attempt = 0; attempt < 10; attempt += 1) {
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
    child.kill("SIGKILL");
  } catch {
    // The child may already be gone.
  }
  let timeout;
  try {
    await Promise.race([
      exited,
      new Promise((resolve) => {
        timeout = setTimeout(resolve, 1_000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function cleanupResource(resource) {
  if (!resource) return;
  if (resource.closingPromise) return resource.closingPromise;
  resource.closingPromise = (async () => {
    try {
      if (resource.socket) resource.socket.close();
    } catch {
      // The socket may already be closing after an error.
    }
    await terminateChild(resource.child);
    await removeDirectory(resource.userDataDir);
  })();
  return resource.closingPromise;
}

async function handleSignal(signal) {
  const exitCode = signal === "SIGTERM" ? 143 : 130;
  if (handlingSignal) process.exit(exitCode);
  handlingSignal = true;
  try {
    await cleanupResource(activeResource);
  } finally {
    process.exit(exitCode);
  }
}

process.on("SIGTERM", () => {
  void handleSignal("SIGTERM");
});
process.on("SIGINT", () => {
  void handleSignal("SIGINT");
});

async function launchBrowser(executable) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "exp-web-perf-browser-"));
  const resource = { child: null, socket: null, userDataDir, closingPromise: null };
  activeResource = resource;
  try {
    const child = spawn(
      executable,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-extensions",
        "--disable-background-networking",
        "--disable-component-update",
        "--disable-sync",
        "--metrics-recording-only",
        "--mute-audio",
        "--hide-scrollbars",
        "--window-size=1440,900",
        "--remote-debugging-port=0",
        `--user-data-dir=${userDataDir}`,
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    resource.child = child;
    let stderr = "";
    const websocketUrl = await new Promise((resolve, reject) => {
      let settled = false;
      let timer;
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        callback(value);
      };
      timer = setTimeout(() => {
        finish(
          reject,
          new Error(`browser did not expose a debugging endpoint: ${stderr.slice(-500)}`),
        );
      }, BROWSER_START_TIMEOUT_MS);
      child.on("error", (error) => {
        finish(reject, new Error(`browser spawn failed: ${error.message}`));
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
        const match = stderr.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) finish(resolve, match[1]);
      });
      child.on("exit", (code, signal) => {
        finish(
          reject,
          new Error(
            `browser exited with status ${code ?? signal}: ${stderr.slice(-500)}`,
          ),
        );
      });
    });
    const port = new URL(websocketUrl).port;
    const targets = [];
    for (let attempt = 0; attempt < 50; attempt += 1) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
          signal: AbortSignal.timeout(TARGET_LIST_TIMEOUT_MS),
        });
        const entries = await response.json();
        targets.push(...entries);
        if (entries.some((entry) => entry.type === "page")) break;
      } catch {
        // The debugging port can take a moment to appear after its URL is printed.
      }
      await sleep(50);
    }
    const page = targets.find((entry) => entry.type === "page");
    if (!page) throw new Error("browser did not expose a page target");

    const socket = new WebSocket(page.webSocketDebuggerUrl);
    resource.socket = socket;
    const events = [];
    const pending = new Map();
    let nextId = 1;
    const rejectPending = (error) => {
      for (const waiter of pending.values()) waiter.reject(error);
      pending.clear();
    };
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== undefined) {
        const waiter = pending.get(message.id);
        pending.delete(message.id);
        if (!waiter) return;
        if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
        else waiter.resolve(message.result);
        return;
      }
      events.push(message);
    };
    socket.onerror = () => {};
    socket.onclose = () => {};
    await withTimeout(
      new Promise((resolve, reject) => {
        socket.onopen = () => resolve();
        socket.onerror = () => reject(new Error("browser websocket failed to open"));
        socket.onclose = () => reject(new Error("browser websocket closed during open"));
      }),
      SOCKET_OPEN_TIMEOUT_MS,
      "browser websocket open",
    );
    socket.onopen = null;
    socket.onerror = () => rejectPending(new Error("browser websocket error"));
    socket.onclose = () => rejectPending(new Error("browser websocket closed"));
    child.on("exit", (code, signal) => {
      rejectPending(new Error(`browser exited with status ${code ?? signal}`));
    });
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        if (socket.readyState !== WebSocket.OPEN) {
          reject(new Error(`browser websocket is not open for ${method}`));
          return;
        }
        const id = nextId;
        nextId += 1;
        const timer = setTimeout(() => {
          if (!pending.has(id)) return;
          pending.delete(id);
          reject(new Error(`browser command ${method} timed out after ${RPC_TIMEOUT_MS} ms`));
        }, RPC_TIMEOUT_MS);
        pending.set(id, {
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
          socket.send(JSON.stringify({ id, method, params }));
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          reject(new Error(`browser websocket send failed for ${method}: ${error.message}`));
        }
      });

    return {
      events,
      send,
      async close() {
        socket.onmessage = null;
        await cleanupResource(resource);
        if (activeResource === resource) activeResource = null;
      },
    };
  } catch (error) {
    await cleanupResource(resource);
    if (activeResource === resource) activeResource = null;
    throw error;
  }
}

async function waitForEvent(events, startIndex, method, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (events.slice(startIndex).some((event) => event.method === method)) return;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${method}`);
}

async function evaluate(send, expression, options = {}) {
  const result = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: Boolean(options.awaitPromise),
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text || "page evaluation failed");
  }
  return result.result.value;
}

async function measureNavigation(browser, url) {
  const { events, send } = browser;
  const startIndex = events.length;
  await send("Page.navigate", { url });
  await waitForEvent(events, startIndex, "Page.loadEventFired", NAVIGATION_TIMEOUT_MS);

  let metrics = null;
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline) {
    metrics = await evaluate(
      send,
      `(() => {
        const paint = performance.getEntriesByType("paint").map((entry) => ({
          name: entry.name,
          startTime: entry.startTime,
        }));
        const nav = performance.getEntriesByType("navigation")[0];
        const resources = performance.getEntriesByType("resource").map((entry) => ({
          name: entry.name,
          transferSize: entry.transferSize,
          encodedBodySize: entry.encodedBodySize,
          decodedBodySize: entry.decodedBodySize,
        }));
        return {
          fcp_ms: paint.find((entry) => entry.name === "first-contentful-paint")?.startTime ?? null,
          dcl_ms: nav ? nav.domContentLoadedEventEnd : null,
          load_ms: nav ? nav.loadEventEnd : null,
          resources,
        };
      })()`,
    );
    if (metrics.fcp_ms !== null) break;
    await sleep(20);
  }

  const interactive = await evaluate(
    send,
    `(async () => {
      const input = document.querySelector("#token");
      if (!input) return { interactive_ms: null, focused: false };
      input.focus();
      await new Promise((resolve) => requestAnimationFrame(() => resolve()));
      return {
        interactive_ms: performance.now(),
        focused: document.activeElement === input,
      };
    })()`,
    { awaitPromise: true },
  );

  const requests = events
    .slice(startIndex)
    .filter((event) => event.method === "Network.requestWillBeSent")
    .map((event) => event.params.request.url);
  return {
    fcp_ms: metrics.fcp_ms,
    dcl_ms: metrics.dcl_ms,
    load_ms: metrics.load_ms,
    interactive_ms: interactive.focused ? interactive.interactive_ms : null,
    requests,
    resources: metrics.resources,
  };
}

async function connect(browser, token) {
  return evaluate(
    browser.send,
    `(async () => {
      const token = ${JSON.stringify(token)};
      const input = document.querySelector("#token");
      const button = document.querySelector("#connect");
      if (!input || !button) return { available: false, reason: "connect controls missing" };
      input.value = token;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      const start = performance.now();
      button.click();
      const deadline = Date.now() + 10000;
      let status = "";
      while (Date.now() < deadline) {
        status = (document.querySelector("#status")?.textContent || "").trim();
        if (status === "Connected" || status.startsWith("Disconnected")) break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return {
        available: true,
        connect_ms: performance.now() - start,
        status,
        connected: status === "Connected",
      };
    })()`,
    { awaitPromise: true },
  );
}

async function measurePalette(browser) {
  const result = await evaluate(
    browser.send,
    `(async () => {
      const layer = document.querySelector("#palette-layer");
      const input = document.querySelector("#palette-input");
      const list = document.querySelector("#palette-listbox");
      if (!layer || !input || !list) return { reason: "palette controls missing" };
      const mac = /Mac/.test(navigator.platform);
      const key = (target, code, key, modifiers = {}) => target.dispatchEvent(
        new KeyboardEvent("keydown", { code, key, bubbles: true, cancelable: true, ...modifiers })
      );
      const visible = (element) => element && element.getClientRects().length > 0;
      const until = async (test) => {
        const deadline = performance.now() + 1000;
        do {
          if (test()) return performance.now();
          await new Promise(requestAnimationFrame);
        } while (performance.now() < deadline);
        return null;
      };
      const opens = [];
      const filters = [];
      for (let cycle = 0; cycle < 55; cycle++) {
        const trigger = document.querySelector("#view-title") || document.body;
        trigger.focus();
        const startOpen = performance.now();
        key(trigger, "KeyK", "k", { metaKey: mac, ctrlKey: !mac });
        const opened = await until(() =>
          visible(layer) && document.activeElement === input &&
          [...list.querySelectorAll('[role="option"]')].some(visible)
        );
        if (opened === null) return { reason: "palette did not open with visible rows" };

        const startFilter = performance.now();
        input.value = "settings";
        input.dispatchEvent(new InputEvent("input", { bubbles: true, data: "settings", inputType: "insertText" }));
        const filtered = await until(() => {
          const rows = [...list.querySelectorAll('[role="option"]')].filter(visible);
          return rows.length > 0 && rows.every((row) => /settings/i.test(row.textContent));
        });
        if (filtered === null) return { reason: "settings filter did not produce visible results" };
        key(input, "Escape", "Escape");
        if (await until(() => !visible(layer)) === null) return { reason: "palette did not close" };
        if (cycle >= 5) {
          opens.push(opened - startOpen);
          filters.push(filtered - startFilter);
        }
        await new Promise(requestAnimationFrame);
      }
      return { opens, filters };
    })()`,
    { awaitPromise: true },
  );
  if (result.reason) return { reason: result.reason };
  return {
    open_p95_ms: percentile(result.opens, 0.95),
    filter_p95_ms: percentile(result.filters, 0.95),
    samples: result.opens.length,
  };
}

async function measureConnectedState(browser, profile) {
  const { send } = browser;
  const dom = await evaluate(
    send,
    `(() => {
      const tabs = [...document.querySelectorAll('#tabs [role="tab"], #tabs button')];
      const rows = [...document.querySelectorAll('#view .node, #view [role="option"], #view [role="listitem"]')];
      return {
        tabs: tabs.length,
        rendered_rows: rows.length,
        selected_rows: rows.filter((row) =>
          row.getAttribute("aria-pressed") === "true" ||
          row.getAttribute("aria-selected") === "true"
        ).length,
      };
    })()`,
  );

  const viewSwitch = await evaluate(
    send,
    `(async () => {
      const rowCount = () => document.querySelectorAll('#view .node, #view [role="option"], #view [role="listitem"]').length;
      const tabs = [...document.querySelectorAll('#tabs [role="tab"], #tabs button')];
      if (tabs.length < 2) return { available: false, reason: "fewer than two view tabs" };
      const preferred = tabs.find((tab) => ["List", "Board"].includes((tab.textContent || "").trim()) && tab.getAttribute("aria-selected") !== "true");
      const target = preferred || tabs.find((tab) => tab.getAttribute("aria-selected") !== "true") || tabs[1];
      const title = document.querySelector('#view-title');
      const targetLabel = (target.textContent || "").trim();
      const start = performance.now();
      target.click();
      const deadline = Date.now() + 2000;
      let updated = false;
      while (Date.now() < deadline) {
        const titleReady = !title || !targetLabel || (title.textContent || "").trim().includes(targetLabel);
        if (titleReady && rowCount() > 0) {
          updated = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return {
        available: true,
        view_switch_ms: performance.now() - start,
        rendered_rows: rowCount(),
        updated,
      };
    })()`,
    { awaitPromise: true },
  );

  const keyboard = await evaluate(
    send,
    `(async () => {
      const rows = () => [...document.querySelectorAll('#view .node, #view [role="option"], #view [role="listitem"]')];
      if (rows().length === 0) return { available: false, reason: "no rendered rows" };
      const signature = () => rows()
        .map((row) => [
          row.getAttribute("aria-pressed"),
          row.getAttribute("aria-selected"),
          row === document.activeElement,
        ].join(":"))
        .join("|");
      const before = signature();
      const start = performance.now();
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "j", code: "KeyJ", bubbles: true, cancelable: true }));
      const elapsed = performance.now() - start;
      return {
        available: true,
        changed: signature() !== before,
        elapsed_ms: elapsed,
      };
    })()`,
    { awaitPromise: true },
  );

  const clickSelection = await evaluate(
    send,
    `(async () => {
      const rows = [...document.querySelectorAll('#view .node, #view [role="option"], #view [role="listitem"]')];
      if (rows.length < 2) return { available: false, reason: "fewer than two rows" };
      const start = performance.now();
      rows[1].click();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      return { available: true, click_selection_ms: performance.now() - start };
    })()`,
    { awaitPromise: true },
  );

  let scroll = { available: false, reason: "not measured for this profile" };
  if (profile === "tasks-10k") {
    if (dom.rendered_rows === 0) {
      scroll = { available: false, reason: "no rendered rows to scroll" };
    } else {
      scroll = await evaluate(
        send,
        `(async () => {
          const baseline = [];
          let previous = performance.now();
          for (let index = 0; index < 8; index += 1) {
            await new Promise((resolve) => requestAnimationFrame(() => resolve()));
            const now = performance.now();
            baseline.push(now - previous);
            previous = now;
          }
          baseline.sort((left, right) => left - right);
          const cadence = baseline[Math.floor(baseline.length / 2)];
          if (cadence > 16.7) {
            return {
              available: false,
              reason: "headless browser animation-frame cadence " + cadence.toFixed(1) + " ms exceeds the 16.7 ms scroll frame budget floor; live scroll frame timing is not measurable here",
            };
          }
          const frames = [];
          previous = performance.now();
          for (let index = 0; index < 60; index += 1) {
            window.scrollBy(0, 40);
            await new Promise((resolve) => requestAnimationFrame(() => resolve()));
            const now = performance.now();
            frames.push(now - previous);
            previous = now;
          }
          return {
            available: true,
            frame_times_ms: frames,
            mounted_rows: document.querySelectorAll('#view .node, #view [role="option"], #view [role="listitem"]').length,
          };
        })()`,
        { awaitPromise: true },
      );
    }
  }

  const palette = await measurePalette(browser);
  const performance = await send("Performance.getMetrics");
  const metric = (name) => performance.metrics.find((entry) => entry.name === name)?.value ?? null;
  return {
    ...dom,
    view_switch: viewSwitch,
    keyboard_selection: keyboard,
    click_selection: clickSelection,
    palette,
    scroll,
    js_heap_used_bytes: metric("JSHeapUsedSize"),
    dom_nodes: metric("Nodes"),
  };
}

async function main() {
  const url = arg("--url");
  const token = arg("--token");
  const profile = arg("--profile", "shell");
  if (!url) throw new Error("--url is required");
  const executable = findBrowser();
  if (!executable) {
    return { available: false, reason: "no Chromium-family browser executable found (set EXP_BROWSER)" };
  }
  const browser = await launchBrowser(executable);
  try {
    await browser.send("Page.enable");
    await browser.send("Runtime.enable");
    await browser.send("Network.enable");
    await browser.send("Performance.enable");
    await browser.send("Network.setCacheDisabled", { cacheDisabled: true });

    await measureNavigation(browser, url);
    const runs = [];
    for (let index = 0; index < RUNS; index += 1) {
      runs.push(await measureNavigation(browser, url));
    }
    const fcpRuns = runs.map((run) => run.fcp_ms).filter((value) => value !== null);
    const interactiveRuns = runs
      .map((run) => run.interactive_ms)
      .filter((value) => value !== null);
    const lastResources = runs.at(-1)?.resources || [];

    let connected = { available: false, reason: "no token supplied" };
    let connectedState = null;
    if (token) {
      await measureNavigation(browser, url);
      connected = await connect(browser, token);
      if (connected.connected) {
        connectedState = await measureConnectedState(browser, profile);
      }
    }

    const requests = [
      ...new Set(
        browser.events
          .filter((event) => event.method === "Network.requestWillBeSent")
          .map((event) => event.params.request.url),
      ),
    ];
    const nonLoopback = requests.filter((request) => !isLoopbackUrl(request));

    return {
      available: true,
      browser: executable,
      fcp_runs_ms: fcpRuns,
      fcp_p95_ms: percentile(fcpRuns, 0.95),
      interactive_runs_ms: interactiveRuns,
      interactive_p95_ms: percentile(interactiveRuns, 0.95),
      requests,
      non_loopback_requests: nonLoopback,
      resources: lastResources,
      connected,
      connected_state: connectedState,
    };
  } finally {
    await browser.close();
  }
}

let output;
try {
  output = await main();
} catch (error) {
  output = { available: false, reason: `browser probe failed: ${error?.message || error}` };
  process.exitCode = 1;
}
process.stdout.write(`${JSON.stringify(output)}\n`);
