import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_BINARY = path.resolve("target/release/examples/web");

function arg(name, fallback = "") {
  const index = process.argv.indexOf(name);
  return index === -1 ? fallback : process.argv[index + 1] || fallback;
}

function findChrome() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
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

function terminateChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill("SIGKILL");
  } catch {
    // The process may already be gone.
  }
}

function writeFixture(vault) {
  fs.writeFileSync(
    path.join(vault, "work.org"),
    [
      "#+TITLE: Work",
      "#+TODO: INBOX TODO NEXT ACTIVE WAITING | DONE CANCELLED",
      "* INBOX [#A] Triage mail :ops:",
      "DEADLINE: <2026-12-24 Thu>",
      ":PROPERTIES:",
      ":ID: task-mail",
      ":EXP_KEY: IN-1",
      ":EFFORT: 0:45",
      ":END:",
      "BODY_SECRET_MAIL marker.",
      "* TODO [#B] Plan launch :ops:",
      ":PROPERTIES:",
      ":ID: task-plan",
      ":EXP_KEY: PLAN-1",
      ":END:",
      "Depends on: [[id:task-mail][Triage mail]]",
      "BODY_SECRET_PLAN marker.",
      "* TODO [#C] Pack spare batteries",
      ":PROPERTIES:",
      ":ID: task-batteries",
      ":EXP_KEY: BAT-1",
      ":END:",
      "* TODO Check tide tables",
      ":PROPERTIES:",
      ":ID: task-tide",
      ":EXP_KEY: TIDE-1",
      ":END:",
      "* DONE Finished work",
      ":PROPERTIES:",
      ":ID: task-done",
      ":END:",
      "",
    ].join("\n")
  );
  fs.writeFileSync(
    path.join(vault, "inbox.org"),
    [
      "#+TITLE: Inbox",
      "#+TODO: INBOX TODO | DONE CANCELLED",
      "* INBOX Quick inbox task",
      ":PROPERTIES:",
      ":ID: task-inbox",
      ":EXP_KEY: INBOX-1",
      ":END:",
      "",
    ].join("\n")
  );
}

class CdpConnection {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id === undefined) {
        this.events.push({
          sessionId: message.sessionId || null,
          method: message.method,
          params: message.params || {},
        });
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
      for (const pending of this.pending.values()) {
        pending.reject(new Error("CDP socket closed"));
      }
      this.pending.clear();
    });
  }

  send(method, params = {}, sessionId = null) {
    const id = this.nextId;
    this.nextId += 1;
    const message = { id, method, params };
    if (sessionId) message.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify(message));
    });
  }
}

const SPECIAL_KEYS = {
  Escape: 27,
  Enter: 13,
  Space: 32,
  Tab: 9,
  ArrowDown: 40,
  ArrowLeft: 37,
  ArrowRight: 39,
  ArrowUp: 38,
  F5: 116,
};

function virtualKey(key, code) {
  if (SPECIAL_KEYS[code]) return SPECIAL_KEYS[code];
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  if (/^Digit[0-9]$/.test(code)) return code.charCodeAt(5);
  if (code === "Minus") return 189;
  if (code === "Slash") return 191;
  return key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0;
}

async function main() {
  const binary = path.resolve(arg("--binary", process.env.EXP_WEB_BINARY || DEFAULT_BINARY));
  const chrome = findChrome();
  if (!fs.existsSync(binary)) {
    throw new Error(
      `served release example missing at ${binary}; run: nix develop -c cargo build --release --locked -p exponential-daemon --example web`
    );
  }
  if (!chrome) {
    throw new Error("no Chrome/Chromium executable found; set CHROME_PATH");
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "exp-web-browser-verify-"));
  const vault = path.join(root, "vault");
  const lock = path.join(root, "state");
  fs.mkdirSync(vault, { recursive: true });
  fs.mkdirSync(lock, { mode: 0o700 });
  fs.chmodSync(lock, 0o700);
  writeFixture(vault);
  const workPath = path.join(vault, "work.org");

  let previousClipboard = null;
  try {
    previousClipboard = execFileSync("/usr/bin/pbpaste", {
      encoding: "utf8",
      timeout: 1000,
      maxBuffer: 1024 * 1024,
    });
  } catch {
    previousClipboard = null;
  }

  let server = null;
  let chromeProcess = null;
  let socket = null;
  let cdp = null;
  const pages = new Set();
  const report = {
    browser: null,
    platform: { os: process.platform, arch: process.arch },
    fixture: {
      files: ["work.org", "inbox.org"],
      tasks: 6,
      lockDirMode: "0700",
    },
    checks: {},
  };

  try {
    if (process.platform === "darwin") {
      try {
        report.platform.macos = execFileSync("/usr/bin/sw_vers", ["-productVersion"], {
          encoding: "utf8",
        }).trim();
      } catch {
        report.platform.macos = null;
      }
    }

    server = spawn(binary, ["--vault", vault, "--lock-dir", lock], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let serverOut = "";
    let serverErr = "";
    let baseUrl = null;
    let token = null;
    server.stderr.on("data", (chunk) => {
      serverErr += chunk.toString();
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`web example did not print URL/token\n${serverOut}\n${serverErr}`)),
        15000
      );
      server.stdout.on("data", (chunk) => {
        serverOut += chunk.toString();
        const url = /Open (http:\/\/[^\s]+)/.exec(serverOut);
        const secret = /Web access token: (.+)/.exec(serverOut);
        if (url && secret && !baseUrl) {
          baseUrl = url[1];
          token = secret[1].trim();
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
        reject(new Error(`web example exited ${code}: ${serverErr || serverOut}`));
      });
    });

    const profile = path.join(root, "chrome-profile");
    fs.mkdirSync(profile, { recursive: true });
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
      { stdio: ["ignore", "ignore", "pipe"] }
    );
    let chromeErr = "";
    const wsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Chrome did not expose DevTools\n${chromeErr.slice(-1000)}`)),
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
    socket = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    cdp = new CdpConnection(socket);
    const version = await cdp.send("Browser.getVersion");
    report.browser = {
      executable: chrome,
      product: version.product,
      userAgent: version.userAgent,
      protocolVersion: version.protocolVersion,
    };

    const origin = baseUrl;
    await cdp.send("Browser.grantPermissions", {
      permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
      origin,
    });

    async function newPage() {
      const created = await cdp.send("Target.createTarget", { url: "about:blank" });
      const attached = await cdp.send("Target.attachToTarget", {
        targetId: created.targetId,
        flatten: true,
      });
      const page = { targetId: created.targetId, sid: attached.sessionId };
      pages.add(page);
      await cdp.send("Page.enable", {}, page.sid);
      await cdp.send("Runtime.enable", {}, page.sid);
      await cdp.send("Network.enable", {}, page.sid);
      return page;
    }

    async function closePage(page) {
      if (!page || !pages.has(page)) return;
      pages.delete(page);
      try {
        await cdp.send("Target.closeTarget", { targetId: page.targetId });
      } catch {
        // Page may already be closed after a reload or failure.
      }
    }

    async function evaluate(page, expression, options = {}) {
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
        const description =
          result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text ||
          "evaluation failed";
        throw new Error(description);
      }
      return result.result ? result.result.value : null;
    }

    async function waitFor(page, expression, timeout = 8000) {
      const deadline = Date.now() + timeout;
      let lastError = null;
      for (;;) {
        try {
          if (await evaluate(page, expression)) return true;
        } catch (error) {
          lastError = error;
        }
        if (Date.now() > deadline) {
          throw new Error(
            `timed out waiting for ${expression}${lastError ? ` (${lastError.message})` : ""}`
          );
        }
        await sleep(50);
      }
    }

    async function pressKey(page, key, code, modifiers = 0) {
      const base = {
        key,
        code,
        modifiers,
        windowsVirtualKeyCode: virtualKey(key, code),
      };
      await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", ...base }, page.sid);
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base }, page.sid);
    }

    async function clickAt(page, x, y) {
      await cdp.send(
        "Input.dispatchMouseEvent",
        { type: "mouseMoved", x, y },
        page.sid
      );
      await cdp.send(
        "Input.dispatchMouseEvent",
        { type: "mousePressed", x, y, button: "left", clickCount: 1 },
        page.sid
      );
      await cdp.send(
        "Input.dispatchMouseEvent",
        { type: "mouseReleased", x, y, button: "left", clickCount: 1 },
        page.sid
      );
      await sleep(100);
    }

    async function clickRow(page, id) {
      const point = await evaluate(
        page,
        `(() => {
          const row = [...document.querySelectorAll('#view .exp-task-row')].find(
            (candidate) => candidate.getAttribute('data-id') === ${JSON.stringify(id)}
          );
          if (!row) return null;
          const control = row.querySelector('.exp-row-open');
          if (!control) return null;
          const box = control.getBoundingClientRect();
          return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        })()`
      );
      if (!point) throw new Error(`row not found: ${id}`);
      await clickAt(page, point.x, point.y);
    }

    async function openConnected(route, options = {}) {
      const page = await newPage();
      await cdp.send(
        "Emulation.setDeviceMetricsOverride",
        { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
        page.sid
      );
      await cdp.send("Page.navigate", { url: baseUrl + route }, page.sid);
      await waitFor(page, "!!document.getElementById('token')", 10000);
      await evaluate(
        page,
        `(() => {
          const input = document.getElementById('token');
          input.value = ${JSON.stringify(token)};
          input.dispatchEvent(new Event('input', { bubbles: true }));
          document.getElementById('connect').click();
          return true;
        })()`
      );
      await waitFor(page, "document.getElementById('status')?.textContent === 'Connected'", 10000);
      if (options.detail) {
        await waitFor(page, "!!document.querySelector('.exp-detail-title')", 10000);
      } else {
        await waitFor(
          page,
          "document.querySelectorAll('#view .exp-task-row, #view .exp-board-card').length > 0",
          10000
        );
      }
      await sleep(150);
      return page;
    }

    async function clipboardReadContains(page, needle) {
      return evaluate(
        page,
        `(async () => {
          try {
            const text = await navigator.clipboard.readText();
            return text.includes(${JSON.stringify(needle)});
          } catch (error) {
            return error.name + ': ' + error.message;
          }
        })()`,
        { userGesture: true }
      );
    }

    function apiMethodsSince(page, startIndex) {
      return cdp.events
        .slice(startIndex)
        .filter(
          (event) =>
            event.method === "Network.requestWillBeSent" &&
            event.sessionId === page.sid &&
            String(event.params.request?.url || "").endsWith("/api")
        )
        .map((event) => {
          try {
            return JSON.parse(event.params.request.postData || "{}").method || null;
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    }

    async function checkClipboard() {
      const page = await openConnected("/tasks");
      try {
        await clickRow(page, "task-mail");
        await pressKey(page, "y", "KeyY");
        await waitFor(
          page,
          "document.getElementById('announcer')?.textContent === 'Task text copied.'"
        );
        const allowed = {
          announcement: await evaluate(
            page,
            "document.getElementById('announcer').textContent"
          ),
          clipboardContainsTask: await clipboardReadContains(page, "Triage mail"),
          focusedRow: await evaluate(
            page,
            "document.activeElement?.closest?.('.exp-task-row')?.getAttribute('data-id')"
          ),
        };

        await cdp.send("Browser.setPermission", {
          permission: { name: "clipboard-write" },
          setting: "denied",
          origin,
        });
        await cdp.send("Browser.setPermission", {
          permission: { name: "clipboard-read" },
          setting: "granted",
          origin,
        });
        const writeRejection = await evaluate(
          page,
          `(async () => {
            try {
              await navigator.clipboard.writeText('denied-probe');
              return null;
            } catch (error) {
              return error.name;
            }
          })()`,
          { userGesture: true }
        );
        await clickRow(page, "task-plan");
        await pressKey(page, "y", "KeyY");
        await waitFor(
          page,
          "document.getElementById('announcer')?.textContent.includes('selection fallback')"
        );
        const denied = {
          writeRejection,
          announcement: await evaluate(
            page,
            "document.getElementById('announcer').textContent"
          ),
          clipboardContainsTask: await clipboardReadContains(page, "Plan launch"),
          focusedRow: await evaluate(
            page,
            "document.activeElement?.closest?.('.exp-task-row')?.getAttribute('data-id')"
          ),
        };
        await cdp.send("Browser.grantPermissions", {
          permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
          origin,
        });
        return { allowed, denied };
      } finally {
        await closePage(page);
      }
    }

    async function checkPaletteLayoutFilter() {
      const page = await openConnected("/tasks");
      try {
        await evaluate(
          page,
          `(() => {
            window.__focusBeforePalette = document.querySelector('#view .exp-row-open');
            window.__focusBeforePalette.focus();
            return true;
          })()`
        );
        await pressKey(page, "k", "KeyK", 4);
        await waitFor(
          page,
          "!document.getElementById('palette-layer').hidden && document.activeElement?.id === 'palette-input'"
        );
        const palette = await evaluate(
          page,
          `({
            open: !document.getElementById('palette-layer').hidden,
            modal: document.getElementById('palette-layer').getAttribute('aria-modal'),
            role: document.getElementById('palette-layer').getAttribute('role'),
            activeId: document.activeElement?.id,
            expanded: document.getElementById('palette-input').getAttribute('aria-expanded'),
          })`
        );
        await pressKey(page, "Escape", "Escape");
        await waitFor(page, "document.getElementById('palette-layer').hidden");
        palette.focusRestored = await evaluate(
          page,
          "document.activeElement === window.__focusBeforePalette"
        );

        await evaluate(page, "document.getElementById('view').focus(); true");
        await pressKey(page, "b", "KeyB", 4);
        await waitFor(
          page,
          "document.getElementById('layout-board')?.getAttribute('aria-pressed') === 'true' && !!document.querySelector('.exp-board')"
        );
        const board = await evaluate(
          page,
          `({
            route: location.pathname,
            title: document.getElementById('view-title')?.textContent,
            layout: document.querySelector('.exp-segmented [aria-pressed="true"]')?.id,
            columns: document.querySelectorAll('.exp-board-column').length,
            cards: document.querySelectorAll('.exp-board-card').length,
          })`
        );
        await pressKey(page, "b", "KeyB", 4);
        await waitFor(
          page,
          "document.getElementById('layout-list')?.getAttribute('aria-pressed') === 'true' && !!document.querySelector('.exp-task-row')"
        );
        const list = await evaluate(
          page,
          `({
            route: location.pathname,
            title: document.getElementById('view-title')?.textContent,
            layout: document.querySelector('.exp-segmented [aria-pressed="true"]')?.id,
          })`
        );

        await evaluate(page, "document.getElementById('view').focus(); true");
        await pressKey(page, "f", "KeyF", 4);
        await waitFor(
          page,
          "!document.getElementById('filter-bar').hidden && document.activeElement?.id === 'view-filter-input'"
        );
        const filter = await evaluate(
          page,
          `({
            visible: !document.getElementById('filter-bar').hidden,
            activeId: document.activeElement?.id,
            ariaLabel: document.getElementById('view-filter-input')?.getAttribute('aria-label'),
          })`
        );
        return { palette, board, list, filter };
      } finally {
        await closePage(page);
      }
    }

    async function checkSelectionAndDetailCompletion() {
      const rowPage = await openConnected("/tasks");
      try {
        const before = fs.readFileSync(workPath, "utf8");
        await clickRow(rowPage, "task-batteries");
        await pressKey(rowPage, "x", "KeyX");
        await waitFor(
          rowPage,
          `document.querySelector('#view .exp-task-row[data-id="task-batteries"] .exp-row-checkbox')?.getAttribute('aria-checked') === 'true'`
        );
        const rowSelection = await evaluate(
          rowPage,
          `({
            checked: document.querySelector('#view .exp-task-row[data-id="task-batteries"] .exp-row-checkbox')?.getAttribute('aria-checked'),
            toolbar: document.querySelector('.exp-selection-toolbar')?.textContent?.includes('1 checked'),
            route: location.pathname,
            activeRow: document.activeElement?.closest?.('.exp-task-row')?.getAttribute('data-id'),
          })`
        );
        const rowUnchanged = fs.readFileSync(workPath, "utf8") === before;
        await pressKey(rowPage, "x", "KeyX");
        await waitFor(
          rowPage,
          `document.querySelector('#view .exp-task-row[data-id="task-batteries"] .exp-row-checkbox')?.getAttribute('aria-checked') === 'false'`
        );
        rowSelection.unselected = true;

        const detailPage = await openConnected("/tasks/task-tide", { detail: true });
        try {
          const beforeDetail = fs.readFileSync(workPath, "utf8");
          await pressKey(detailPage, "x", "KeyX");
          await waitFor(
            detailPage,
            "document.getElementById('announcer')?.textContent.includes('Completed')"
          );
          const afterDetail = fs.readFileSync(workPath, "utf8");
          const detail = await evaluate(
            detailPage,
            `({
              announcement: document.getElementById('announcer')?.textContent,
              detailText: document.querySelector('.exp-detail')?.textContent?.slice(0, 160),
              completed: document.body.textContent.includes('Completed “Check tide tables”.'),
              reopenControl: [...document.querySelectorAll('.exp-detail button')].some((button) => button.textContent.includes('Reopen task')),
            })`
          );
          detail.fileChanged = afterDetail !== beforeDetail;
          detail.fileHasDone = afterDetail.includes("* DONE Check tide tables\r\n") || afterDetail.includes("* DONE Check tide tables\n");
          detail.fileHasLogbook = afterDetail.includes(":LOGBOOK:");
          return { rowSelection, rowUnchanged, detail };
        } finally {
          await closePage(detailPage);
        }
      } finally {
        await closePage(rowPage);
      }
    }

    async function checkSpacePeek() {
      const page = await openConnected("/tasks");
      try {
        await clickRow(page, "task-plan");
        const rowFocused = await evaluate(
          page,
          "document.activeElement?.closest?.('.exp-task-row')?.getAttribute('data-id')"
        );
        await pressKey(page, " ", "Space");
        await waitFor(
          page,
          "document.querySelector('.exp-peek-title')?.textContent === 'Plan launch'"
        );
        const open = await evaluate(
          page,
          `(() => {
            const sheet = document.querySelector('.exp-peek');
            return {
              route: location.pathname,
              title: document.querySelector('.exp-peek-title')?.textContent,
              role: sheet?.getAttribute('role'),
              ariaModal: sheet?.getAttribute('aria-modal'),
              focusInside: Boolean(sheet && sheet.contains(document.activeElement)),
              activeClass: document.activeElement?.className,
            };
          })()`
        );
        await pressKey(page, " ", "Space");
        await waitFor(page, "!document.querySelector('.exp-peek')");
        const closed = await evaluate(
          page,
          `({
            route: location.pathname,
            rowFocused: document.activeElement?.closest?.('.exp-task-row')?.getAttribute('data-id'),
            activeClass: document.activeElement?.className,
          })`
        );
        return { rowFocused, open, closed };
      } finally {
        await closePage(page);
      }
    }

    async function checkUndoRedo() {
      const page = await openConnected("/tasks");
      try {
        await clickRow(page, "task-batteries");
        await pressKey(page, " ", "Space");
        await waitFor(
          page,
          "document.querySelector('.exp-peek-title')?.textContent === 'Pack spare batteries'"
        );
        const before = fs.readFileSync(workPath, "utf8");
        await pressKey(page, "x", "KeyX");
        await waitFor(
          page,
          "document.getElementById('announcer')?.textContent.includes('Completed')"
        );
        const afterComplete = fs.readFileSync(workPath, "utf8");
        const completed = await evaluate(
          page,
          `({
            announcement: document.getElementById('announcer')?.textContent,
            staleHidden: document.getElementById('stale')?.hidden,
            status: document.getElementById('status')?.textContent,
          })`
        );
        await pressKey(page, "z", "KeyZ", 4);
        await waitFor(
          page,
          "document.getElementById('announcer')?.textContent.includes('Undid')"
        );
        const undoDeadline = Date.now() + 2000;
        while (fs.readFileSync(workPath, "utf8") !== before && Date.now() < undoDeadline) {
          await sleep(50);
        }
        const undo = await evaluate(
          page,
          `({
            announcement: document.getElementById('announcer')?.textContent,
            staleHidden: document.getElementById('stale')?.hidden,
            status: document.getElementById('status')?.textContent,
          })`
        );
        undo.exactBytesRestored = fs.readFileSync(workPath, "utf8") === before;
        await pressKey(page, "Z", "KeyZ", 12);
        await waitFor(
          page,
          "document.getElementById('announcer')?.textContent.includes('Redid')"
        );
        const redoDeadline = Date.now() + 2000;
        while (
          fs.readFileSync(workPath, "utf8") !== afterComplete &&
          Date.now() < redoDeadline
        ) {
          await sleep(50);
        }
        const redo = await evaluate(
          page,
          `({
            announcement: document.getElementById('announcer')?.textContent,
            staleHidden: document.getElementById('stale')?.hidden,
            status: document.getElementById('status')?.textContent,
          })`
        );
        redo.exactBytesRestored = fs.readFileSync(workPath, "utf8") === afterComplete;
        completed.fileChanged = afterComplete !== before;
        return { completed, undo, redo };
      } finally {
        await closePage(page);
      }
    }

    async function checkCtrlRReloadRisk() {
      const page = await openConnected("/tasks");
      try {
        const before = fs.readFileSync(workPath, "utf8");
        await evaluate(
          page,
          `(() => {
            window.__keyLog = [];
            document.addEventListener('keydown', (event) => {
              setTimeout(() => {
                window.__keyLog.push({
                  key: event.key,
                  code: event.code,
                  ctrlKey: event.ctrlKey,
                  metaKey: event.metaKey,
                  defaultPrevented: event.defaultPrevented,
                });
              }, 0);
            });
            document.getElementById('view').focus();
            return true;
          })()`
        );
        await pressKey(page, "r", "KeyR", 2);
        await sleep(300);
        await pressKey(page, "r", "KeyR", 4);
        await sleep(400);
        const afterKeys = await evaluate(
          page,
          `({
            route: location.pathname,
            status: document.getElementById('status')?.textContent,
            connected: document.getElementById('connection-gate')?.hidden,
            keys: window.__keyLog,
            staleHidden: document.getElementById('stale')?.hidden,
          })`
        );
        afterKeys.fileUnchanged = fs.readFileSync(workPath, "utf8") === before;
        await cdp.send("Page.reload", {}, page.sid);
        await waitFor(page, "!!document.getElementById('token')", 10000);
        await sleep(150);
        const reload = await evaluate(
          page,
          `({
            gateHidden: document.getElementById('connection-gate')?.hidden,
            tokenValueEmpty: document.getElementById('token')?.value === '',
            status: document.getElementById('status')?.textContent,
          })`
        );
        return { afterKeys, reload };
      } finally {
        await closePage(page);
      }
    }

    async function checkImeComposition() {
      const page = await openConnected("/tasks");
      try {
        await clickRow(page, "task-plan");
        const before = fs.readFileSync(workPath, "utf8");
        await evaluate(
          page,
          `(() => {
            window.__ime = [];
            for (const type of ['compositionstart', 'compositionupdate', 'compositionend']) {
              document.addEventListener(type, (event) => {
                window.__ime.push({ type, data: event.data || '' });
              }, true);
            }
            document.addEventListener('keydown', (event) => {
              window.__ime.push({
                type: 'keydown',
                key: event.key,
                isComposing: event.isComposing,
                keyCode: event.keyCode,
                defaultPrevented: event.defaultPrevented,
              });
            }, false);
            return true;
          })()`
        );
        await pressKey(page, "e", "KeyE");
        await waitFor(page, "document.activeElement?.id === 'edit-title'");
        const opened = await evaluate(
          page,
          `({
            activeId: document.activeElement?.id,
            value: document.getElementById('edit-title')?.value,
            mode: document.getElementById('mode-indicator')?.textContent,
          })`
        );
        const eventStart = cdp.events.length;
        await cdp.send(
          "Input.imeSetComposition",
          { text: "にほん", selectionStart: 3, selectionEnd: 3 },
          page.sid
        );
        await waitFor(
          page,
          "document.getElementById('edit-title')?.value.includes('にほん') && window.__ime.some((entry) => entry.type === 'compositionstart')"
        );
        await pressKey(page, "Escape", "Escape");
        await sleep(120);
        const escapeDuringComposition = await evaluate(
          page,
          `({
            editorOpen: document.activeElement?.id === 'edit-title',
            panelValue: document.getElementById('edit-title')?.value,
            events: window.__ime.slice(),
          })`
        );
        await pressKey(page, "Enter", "Enter");
        await sleep(150);
        const enterDuringComposition = await evaluate(
          page,
          `({
            editorOpen: document.activeElement?.id === 'edit-title',
            events: window.__ime.slice(),
            fileUnchanged: true,
          })`
        );
        await cdp.send(
          "Input.imeSetComposition",
          { text: "", selectionStart: 0, selectionEnd: 0 },
          page.sid
        );
        await waitFor(
          page,
          "window.__ime.some((entry) => entry.type === 'compositionend')"
        );
        const afterComposition = await evaluate(
          page,
          `({
            editorOpen: document.activeElement?.id === 'edit-title',
            events: window.__ime.slice(),
          })`
        );
        await pressKey(page, "Escape", "Escape");
        await waitFor(page, "!document.activeElement || document.activeElement.id !== 'edit-title'");
        const afterEscape = await evaluate(
          page,
          `({
            activeClass: document.activeElement?.className,
            activeRow: document.activeElement?.closest?.('.exp-task-row')?.getAttribute('data-id'),
            editorClosed: !document.getElementById('edit-title') || document.activeElement?.id !== 'edit-title',
          })`
        );
        await sleep(150);
        const apiMethods = apiMethodsSince(page, eventStart);
        return {
          opened,
          escapeDuringComposition,
          enterDuringComposition,
          afterComposition,
          afterEscape,
          apiMethods,
          fileUnchanged: fs.readFileSync(workPath, "utf8") === before,
        };
      } finally {
        await closePage(page);
      }
    }

    async function checkMultiTabStale() {
      const pageB = await openConnected("/tasks");
      let pageA = null;
      try {
        pageA = await openConnected("/tasks/task-plan", { detail: true });
        const beforeB = await evaluate(
          pageB,
          `({
            staleHidden: document.getElementById('stale')?.hidden,
            rowCompleted: document.querySelector('#view .exp-task-row[data-id="task-plan"]')?.getAttribute('data-completed'),
          })`
        );
        await pressKey(pageA, "x", "KeyX");
        await waitFor(
          pageA,
          "document.getElementById('announcer')?.textContent.includes('Completed')"
        );
        const file = fs.readFileSync(workPath, "utf8");
        await waitFor(
          pageB,
          "!document.getElementById('stale').hidden && document.getElementById('stale').textContent.includes('another tab')"
        );
        const stale = await evaluate(
          pageB,
          `({
            staleVisible: !document.getElementById('stale').hidden,
            staleText: document.getElementById('stale').textContent,
            status: document.getElementById('status')?.textContent,
            alertText: [...document.querySelectorAll('[role="alert"]')].filter((node) => !node.hidden).map((node) => node.textContent).join(' '),
            rowCompleted: document.querySelector('#view .exp-task-row[data-id="task-plan"]')?.getAttribute('data-completed'),
          })`
        );
        await evaluate(pageB, "document.getElementById('reload').click(); true");
        await waitFor(
          pageB,
          "document.getElementById('stale')?.hidden && document.getElementById('status')?.textContent === 'Connected' && document.querySelector('#view .exp-task-row[data-id=\"task-plan\"]')?.getAttribute('data-completed') === 'true'"
        );
        const afterReload = await evaluate(
          pageB,
          `({
            staleHidden: document.getElementById('stale')?.hidden,
            status: document.getElementById('status')?.textContent,
            rowCompleted: document.querySelector('#view .exp-task-row[data-id="task-plan"]')?.getAttribute('data-completed'),
          })`
        );
        return {
          beforeB,
          fileChanged: file.includes("* DONE [#B] Plan launch"),
          stale,
          afterReload,
        };
      } finally {
        await closePage(pageA);
        await closePage(pageB);
      }
    }

    async function checkZoomReflow() {
      const page = await openConnected("/tasks");
      try {
        await cdp.send(
          "Emulation.setDeviceMetricsOverride",
          { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false },
          page.sid
        );
        await evaluate(page, "document.getElementById('view').focus(); true");
        await pressKey(page, "b", "KeyB", 4);
        await waitFor(page, "!!document.querySelector('.exp-board')");
        await cdp.send(
          "Emulation.setDeviceMetricsOverride",
          { width: 720, height: 450, deviceScaleFactor: 1, mobile: false },
          page.sid
        );
        await sleep(300);
        const zoomBoard = await evaluate(
          page,
          `(() => {
            const board = document.querySelector('.exp-board');
            const box = board?.getBoundingClientRect();
            return {
              viewport: { width: innerWidth, height: innerHeight },
              documentScrollWidth: document.documentElement.scrollWidth,
              documentClientWidth: document.documentElement.clientWidth,
              board: board ? {
                x: box.x,
                width: box.width,
                scrollWidth: board.scrollWidth,
                clientWidth: board.clientWidth,
                overflowX: getComputedStyle(board).overflowX,
              } : null,
            };
          })()`
        );
        await evaluate(page, "document.getElementById('view').focus(); true");
        await pressKey(page, "k", "KeyK", 4);
        await waitFor(page, "!document.getElementById('palette-layer').hidden");
        const zoomPalette = await evaluate(
          page,
          `(() => {
            const layer = document.getElementById('palette-layer');
            const box = layer.getBoundingClientRect();
            return {
              x: box.x,
              y: box.y,
              right: box.right,
              bottom: box.bottom,
              width: box.width,
              height: box.height,
              insideViewport: box.x >= 0 && box.y >= 0 && box.right <= innerWidth + 0.5 && box.bottom <= innerHeight + 0.5,
              activeId: document.activeElement?.id,
              documentScrollWidth: document.documentElement.scrollWidth,
              documentClientWidth: document.documentElement.clientWidth,
            };
          })()`
        );
        await pressKey(page, "Escape", "Escape");
        await waitFor(page, "document.getElementById('palette-layer').hidden");
        await cdp.send(
          "Emulation.setDeviceMetricsOverride",
          { width: 320, height: 844, deviceScaleFactor: 1, mobile: false },
          page.sid
        );
        await sleep(300);
        const narrow = await evaluate(
          page,
          `(() => {
            const board = document.querySelector('.exp-board');
            const box = board?.getBoundingClientRect();
            const topbar = document.querySelector('.exp-topbar')?.getBoundingClientRect();
            return {
              viewport: { width: innerWidth, height: innerHeight },
              documentScrollWidth: document.documentElement.scrollWidth,
              documentClientWidth: document.documentElement.clientWidth,
              topbarWidth: topbar?.width,
              board: board ? {
                width: box.width,
                scrollWidth: board.scrollWidth,
                clientWidth: board.clientWidth,
              } : null,
            };
          })()`
        );
        await cdp.send(
          "Emulation.setDeviceMetricsOverride",
          { width: 1000, height: 800, deviceScaleFactor: 1, mobile: false },
          page.sid
        );
        await evaluate(
          page,
          `(() => {
            history.pushState({}, '', '/tasks');
            window.dispatchEvent(new PopStateEvent('popstate'));
            document.documentElement.style.fontSize = '32px';
            return true;
          })()`
        );
        await waitFor(page, "!!document.querySelector('.exp-task-row')");
        await sleep(300);
        const text200 = await evaluate(
          page,
          `({
            rootFontSize: getComputedStyle(document.documentElement).fontSize,
            bodyFontSize: getComputedStyle(document.body).fontSize,
            documentScrollWidth: document.documentElement.scrollWidth,
            documentClientWidth: document.documentElement.clientWidth,
            viewTitle: document.getElementById('view-title')?.textContent,
          })`
        );
        return { zoomBoard, zoomPalette, narrow, text200 };
      } finally {
        await closePage(page);
      }
    }

    async function checkReservedShortcuts() {
      const page = await openConnected("/tasks");
      try {
        await evaluate(page, "document.getElementById('view').focus(); true");
        await pressKey(page, "?", "Slash", 8);
        await waitFor(page, "!document.getElementById('help-layer').hidden");
        const help = await evaluate(
          page,
          `(() => {
            const headings = [...document.querySelectorAll('#help-layer h3.help-heading')];
            const collect = (title) => {
              const heading = headings.find((entry) => entry.textContent.trim() === title);
              if (!heading) return null;
              const list = heading.nextElementSibling;
              return list ? [...list.querySelectorAll('li')].map((item) => item.textContent.trim()) : null;
            };
            return {
              headings: headings.map((entry) => entry.textContent.trim()),
              reserved: collect('Browser-reserved conflicts'),
              fallbacks: collect('Browser fallbacks'),
            };
          })()`
        );
        await pressKey(page, "Escape", "Escape");
        await waitFor(page, "document.getElementById('help-layer').hidden");
        const synthetic = await evaluate(
          page,
          `(() => {
            const cases = [
              ['Mod+W', 'w', 'KeyW', { metaKey: true }],
              ['Mod+T', 't', 'KeyT', { metaKey: true }],
              ['Mod+N', 'n', 'KeyN', { metaKey: true }],
              ['Mod+Shift+N', 'N', 'KeyN', { metaKey: true, shiftKey: true }],
              ['Mod+L', 'l', 'KeyL', { metaKey: true }],
              ['Mod+R', 'r', 'KeyR', { metaKey: true }],
              ['F5', 'F5', 'F5', {}],
              ['Mod+1', '1', 'Digit1', { metaKey: true }],
              ['Mod+0', '0', 'Digit0', { metaKey: true }],
              ['Mod+-', '-', 'Minus', { metaKey: true }],
              ['Mod+P', 'p', 'KeyP', { metaKey: true }],
              ['Mod+S', 's', 'KeyS', { metaKey: true }],
              ['Ctrl+Tab', 'Tab', 'Tab', { ctrlKey: true }],
              ['Tab', 'Tab', 'Tab', {}],
              ['Esc', 'Escape', 'Escape', {}],
              ['Alt+ArrowLeft', 'ArrowLeft', 'ArrowLeft', { altKey: true }],
            ];
            const results = [];
            for (const [label, key, code, modifiers] of cases) {
              const target = document.getElementById('view');
              target.focus();
              const routeBefore = location.pathname;
              const event = new KeyboardEvent('keydown', {
                key,
                code,
                bubbles: true,
                cancelable: true,
                ...modifiers,
              });
              target.dispatchEvent(event);
              results.push({
                label,
                defaultPrevented: event.defaultPrevented,
                routeChanged: location.pathname !== routeBefore,
              });
            }
            return results;
          })()`
        );
        return { help, synthetic };
      } finally {
        await closePage(page);
      }
    }

    async function checkAccessibilityDomSmoke() {
      const page = await openConnected("/tasks");
      try {
        await clickRow(page, "task-plan");
        const landmarks = await evaluate(
          page,
          `({
            banner: Boolean(document.querySelector('header[role="banner"]')),
            primaryNav: Boolean(document.querySelector('nav[aria-label="Primary"]')),
            main: Boolean(document.querySelector('main')),
            politeLive: Boolean(document.getElementById('live-polite')),
            assertiveLive: Boolean(document.getElementById('live-assertive')),
            announcer: Boolean(document.getElementById('announcer')),
            selectedRow: Boolean(document.querySelector('#view .exp-task-row[data-active="true"]')),
            focusVisible: Boolean(document.activeElement && document.activeElement !== document.body),
            focusedRow: document.activeElement?.closest?.('.exp-task-row')?.getAttribute('data-id'),
          })`
        );
        await pressKey(page, " ", "Space");
        await waitFor(page, "!!document.querySelector('.exp-peek')");
        const peekDialogSemantics = await evaluate(
          page,
          `(() => {
            const sheet = document.querySelector('.exp-peek');
            return {
              ariaModal: sheet?.getAttribute('aria-modal'),
              role: sheet?.getAttribute('role'),
              focusInside: Boolean(sheet && sheet.contains(document.activeElement)),
            };
          })()`
        );
        return { landmarks, peekDialogSemantics };
      } finally {
        await closePage(page);
      }
    }

    report.checks.clipboard = await checkClipboard();
    report.checks.keyboard = {
      paletteLayoutFilter: await checkPaletteLayoutFilter(),
      selectionAndDetailCompletion: await checkSelectionAndDetailCompletion(),
      spacePeek: await checkSpacePeek(),
      undoRedo: await checkUndoRedo(),
      ctrlRReloadRisk: await checkCtrlRReloadRisk(),
      imeComposition: await checkImeComposition(),
      multiTabStale: await checkMultiTabStale(),
      zoomReflow: await checkZoomReflow(),
      reservedShortcuts: await checkReservedShortcuts(),
    };
    report.checks.accessibilityDomSmoke = await checkAccessibilityDomSmoke();

    const assertions = [
      report.checks.clipboard.allowed.clipboardContainsTask === true,
      report.checks.clipboard.denied.writeRejection === "NotAllowedError",
      report.checks.clipboard.denied.clipboardContainsTask === true,
      report.checks.clipboard.denied.announcement.includes("selection fallback"),
      report.checks.keyboard.paletteLayoutFilter.palette.open === true,
      report.checks.keyboard.paletteLayoutFilter.palette.activeId === "palette-input",
      report.checks.keyboard.paletteLayoutFilter.palette.focusRestored === true,
      report.checks.keyboard.paletteLayoutFilter.board.layout === "layout-board",
      report.checks.keyboard.paletteLayoutFilter.list.layout === "layout-list",
      report.checks.keyboard.paletteLayoutFilter.filter.activeId === "view-filter-input",
      report.checks.keyboard.selectionAndDetailCompletion.rowSelection.checked === "true",
      report.checks.keyboard.selectionAndDetailCompletion.rowUnchanged === true,
      report.checks.keyboard.selectionAndDetailCompletion.detail.fileHasDone === true,
      report.checks.keyboard.selectionAndDetailCompletion.detail.fileHasLogbook === true,
      report.checks.keyboard.spacePeek.open.title === "Plan launch",
      report.checks.keyboard.spacePeek.open.role === "complementary",
      report.checks.keyboard.spacePeek.open.ariaModal === "false",
      report.checks.keyboard.spacePeek.closed.rowFocused === "task-plan",
      report.checks.keyboard.undoRedo.undo.exactBytesRestored === true,
      report.checks.keyboard.undoRedo.redo.exactBytesRestored === true,
      report.checks.keyboard.ctrlRReloadRisk.afterKeys.keys.every(
        (entry) => entry.defaultPrevented === false
      ),
      report.checks.keyboard.ctrlRReloadRisk.reload.gateHidden === false,
      report.checks.keyboard.imeComposition.fileUnchanged === true,
      report.checks.keyboard.imeComposition.apiMethods.length === 0,
      report.checks.keyboard.imeComposition.escapeDuringComposition.editorOpen === true,
      report.checks.keyboard.imeComposition.enterDuringComposition.editorOpen === true,
      report.checks.keyboard.multiTabStale.fileChanged === true,
      report.checks.keyboard.multiTabStale.stale.staleVisible === true,
      report.checks.keyboard.multiTabStale.afterReload.staleHidden === true,
      report.checks.keyboard.zoomReflow.zoomBoard.documentScrollWidth <=
        report.checks.keyboard.zoomReflow.zoomBoard.documentClientWidth,
      report.checks.keyboard.zoomReflow.zoomBoard.board.scrollWidth >
        report.checks.keyboard.zoomReflow.zoomBoard.board.clientWidth,
      report.checks.keyboard.zoomReflow.zoomPalette.insideViewport === true,
      report.checks.keyboard.zoomReflow.narrow.documentScrollWidth <=
        report.checks.keyboard.zoomReflow.narrow.documentClientWidth,
      report.checks.keyboard.zoomReflow.text200.documentScrollWidth <=
        report.checks.keyboard.zoomReflow.text200.documentClientWidth,
      report.checks.keyboard.reservedShortcuts.help.reserved.some((item) =>
        item.startsWith("Mod+W")
      ),
      report.checks.keyboard.reservedShortcuts.synthetic.every(
        (entry) => entry.defaultPrevented === false && entry.routeChanged === false
      ),
      report.checks.accessibilityDomSmoke.landmarks.primaryNav === true,
      report.checks.accessibilityDomSmoke.landmarks.politeLive === true,
      report.checks.accessibilityDomSmoke.landmarks.assertiveLive === true,
      report.checks.accessibilityDomSmoke.landmarks.selectedRow === true,
      report.checks.accessibilityDomSmoke.landmarks.focusVisible === true,
      report.checks.accessibilityDomSmoke.peekDialogSemantics.role === "complementary",
      report.checks.accessibilityDomSmoke.peekDialogSemantics.ariaModal === "false",
    ];
    report.ok = assertions.every(Boolean);
    report.failedAssertions = assertions
      .map((passed, index) => (passed ? null : index))
      .filter((index) => index !== null);
    report.unverified = [
      "macOS VoiceOver screen-reader smoke (not launched or observed; os-level GUI automation disabled)",
      "real macOS OS IME composition (not exercised; SCIM/input sources untouched; synthetic CDP Input.imeSetComposition used)",
      "native Chrome menu-accelerator interception for reserved shortcuts (renderer/CDP Input cannot observe browser chrome; app key map leaves them unbound and unprevented)",
      "Safari 27.3 and Gecko browser engines (not launched)",
    ];
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    if (!report.ok) process.exitCode = 1;
  } finally {
    for (const page of Array.from(pages)) {
      try {
        await cdp?.send("Target.closeTarget", { targetId: page.targetId });
      } catch {
        // Closing during shutdown is best effort.
      }
    }
    try {
      socket?.close();
    } catch {
      // ignore
    }
    terminateChild(chromeProcess);
    terminateChild(server);
    await sleep(200);
    await removeDirectory(root);
    if (previousClipboard !== null) {
      try {
        execFileSync("/usr/bin/pbcopy", { input: previousClipboard, timeout: 1000 });
      } catch {
        // Clipboard restoration is best effort.
      }
    }
  }
}

try {
  await main();
} catch (error) {
  process.stderr.write(`${error?.stack || error}\n`);
  process.exitCode = 1;
}
