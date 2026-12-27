"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { test, before, after } = require("node:test");

const WEB_DIR = __dirname;
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; manifest-src 'self'; worker-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const STATIC_TYPES = {
  "/app.css": ["app.css", "text/css; charset=utf-8"],
  "/boot.js": ["boot.js", "text/javascript; charset=utf-8"],
  "/safe-dom.js": ["safe-dom.js", "text/javascript; charset=utf-8"],
  "/dates.js": ["dates.js", "text/javascript; charset=utf-8"],
  "/fields.js": ["fields.js", "text/javascript; charset=utf-8"],
  "/bulk.js": ["bulk.js", "text/javascript; charset=utf-8"],
  "/signals.js": ["signals.js", "text/javascript; charset=utf-8"],
  "/controls.js": ["controls.js", "text/javascript; charset=utf-8"],
  "/views.js": ["views.js", "text/javascript; charset=utf-8"],
  "/surfaces.js": ["surfaces.js", "text/javascript; charset=utf-8"],
  "/conflicts.js": ["conflicts.js", "text/javascript; charset=utf-8"],
  "/dom.js": ["dom.js", "text/javascript; charset=utf-8"],
  "/export.js": ["export.js", "text/javascript; charset=utf-8"],
  "/workspace.js": ["workspace.js", "text/javascript; charset=utf-8"],
  "/dispatcher.js": ["dispatcher.js", "text/javascript; charset=utf-8"],
  "/drafts.js": ["drafts.js", "text/javascript; charset=utf-8"],
  "/history.js": ["history.js", "text/javascript; charset=utf-8"],
  "/composer.js": ["composer.js", "text/javascript; charset=utf-8"],
  "/favicon.ico": ["favicon.ico", "image/x-icon"],
  "/commands.js": ["commands.js", "text/javascript; charset=utf-8"],
  "/keys.js": ["keys.js", "text/javascript; charset=utf-8"],
  "/palette.js": ["palette.js", "text/javascript; charset=utf-8"],
  "/help.js": ["help.js", "text/javascript; charset=utf-8"],
  "/remap.js": ["remap.js", "text/javascript; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/pwa-policy.js": ["pwa-policy.js", "text/javascript; charset=utf-8"],
  "/pwa.js": ["pwa.js", "text/javascript; charset=utf-8"],
  "/sw.js": ["sw.js", "text/javascript; charset=utf-8"],
  "/manifest.webmanifest": ["manifest.webmanifest", "application/manifest+json; charset=utf-8"],
  "/icons/icon.svg": ["icons/icon.svg", "image/svg+xml; charset=utf-8"],
  "/icons/icon-192.png": ["icons/icon-192.png", "image/png"],
  "/icons/icon-512.png": ["icons/icon-512.png", "image/png"],
  "/icons/icon-maskable-512.png": ["icons/icon-maskable-512.png", "image/png"],
  "/icons/NOTICE.txt": ["icons/NOTICE.txt", "text/plain; charset=utf-8"],
  "/fonts/IBMPlexSans-Regular.woff2": ["fonts/IBMPlexSans-Regular.woff2", "font/woff2"],
  "/fonts/IBMPlexSans-Medium.woff2": ["fonts/IBMPlexSans-Medium.woff2", "font/woff2"],
  "/fonts/IBMPlexSans-SemiBold.woff2": ["fonts/IBMPlexSans-SemiBold.woff2", "font/woff2"],
  "/fonts/IBMPlexMono-Regular.woff2": ["fonts/IBMPlexMono-Regular.woff2", "font/woff2"],
  "/fonts/IBMPlexMono-Medium.woff2": ["fonts/IBMPlexMono-Medium.woff2", "font/woff2"],
  "/fonts/IBMPlexMono-SemiBold.woff2": ["fonts/IBMPlexMono-SemiBold.woff2", "font/woff2"],
  "/fonts/OFL.txt": ["fonts/OFL.txt", "text/plain; charset=utf-8"],
  "/fonts/NOTICE.txt": ["fonts/NOTICE.txt", "text/plain; charset=utf-8"],
};

function findChrome() {
  if (process.env.CHROME_PATH) {
    return fs.existsSync(process.env.CHROME_PATH) ? process.env.CHROME_PATH : null;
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

const chrome = findChrome();
const skipVisual = chrome
  ? false
  : "Headless Chrome unavailable; install Chrome/Chromium or set CHROME_PATH to run visual tests";
let tempRoot = null;
let screensDir = null;
const requests = [];

class CdpConnection {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.sessionId = null;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message || "CDP error"));
      else pending.resolve(message.result || {});
    });
    socket.addEventListener("close", () => {
      for (const pending of this.pending.values()) pending.reject(new Error("CDP socket closed"));
      this.pending.clear();
    });
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;
    const message = { id, method, params };
    if (this.sessionId) message.sessionId = this.sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify(message));
    });
  }
}

let browserProcess = null;
let browserSocket = null;
let cdp = null;
let pageTargetId = null;
let browserStderr = "";

function fixtureHtml() {
  const index = fs.readFileSync(path.join(WEB_DIR, "index.html"), "utf8");
  assert.ok(index.includes('<script src="/app.js" defer></script>'));
  return index.replace(
    '<script src="/app.js" defer></script>',
    '<script src="/__fixture/visual.js" defer></script>'
  );
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  requests.push(url.pathname);
  if (url.pathname === "/favicon.ico") {
    response.writeHead(204);
    response.end();
    return;
  }
  if (url.pathname === "/" || url.pathname === "/visual.html") {
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": CSP,
    });
    response.end(fixtureHtml());
    return;
  }
  if (url.pathname === "/asset-version.json") {
    response.writeHead(200, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Content-Security-Policy": CSP,
    });
    response.end(JSON.stringify({ version: "0".repeat(64) }));
    return;
  }
  if (url.pathname === "/__fixture/visual.js") {
    response.writeHead(200, {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": CSP,
    });
    response.end(fs.readFileSync(path.join(WEB_DIR, "test-fixtures", "visual.js")));
    return;
  }
  const entry = STATIC_TYPES[url.pathname];
  if (!entry) {
    response.writeHead(404);
    response.end();
    return;
  }
  response.writeHead(200, {
    "Content-Type": entry[1],
    "Cache-Control": "no-store",
    "Content-Security-Policy": CSP,
  });
  response.end(fs.readFileSync(path.join(WEB_DIR, entry[0])));
});

async function evaluate(expression) {
  const evaluated = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (evaluated.exceptionDetails) {
    throw new Error(`evaluation failed: ${evaluated.exceptionDetails.text}`);
  }
  return evaluated.result ? evaluated.result.value : null;
}

let baseUrl = null;
let ready = Promise.resolve();

before(async () => {
  if (!chrome) return;
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "exp-web-visual-"));
  screensDir = path.join(tempRoot, "screens");
  fs.mkdirSync(screensDir, { recursive: true });
  ready = new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
  await ready;
  const profile = path.join(tempRoot, "profile-browser");
  fs.mkdirSync(profile, { recursive: true });
  browserProcess = spawn(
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
      "--disable-default-apps",
      "--metrics-recording-only",
      "--mute-audio",
      "--force-color-profile=srgb",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] }
  );
  const browserWsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Chrome did not expose a DevTools endpoint\n" + browserStderr.slice(-2000)));
    }, 20000);
    browserProcess.stderr.on("data", (chunk) => {
      browserStderr += chunk;
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(browserStderr);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    browserProcess.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
  browserSocket = new WebSocket(browserWsUrl);
  await new Promise((resolve, reject) => {
    browserSocket.addEventListener("open", resolve, { once: true });
    browserSocket.addEventListener("error", reject, { once: true });
  });
  cdp = new CdpConnection(browserSocket);
  const created = await cdp.send("Target.createTarget", { url: "about:blank" });
  pageTargetId = created.targetId;
  const attached = await cdp.send("Target.attachToTarget", { targetId: pageTargetId, flatten: true });
  cdp.sessionId = attached.sessionId;
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
});

after(async () => {
  if (!chrome) return;
  try {
    if (cdp) {
      if (pageTargetId) {
        await Promise.race([
          cdp.send("Target.closeTarget", { targetId: pageTargetId }),
          new Promise((resolve) => setTimeout(resolve, 1000)),
        ]);
      }
      await Promise.race([
        cdp.send("Browser.close"),
        new Promise((resolve) => setTimeout(resolve, 1000)),
      ]);
    }
  } catch (error) {
    // Browser shutdown is best effort.
  }
  try {
    if (browserSocket) browserSocket.close();
  } catch (error) {
    // ignore
  }
  if (browserProcess && browserProcess.exitCode === null) browserProcess.kill("SIGKILL");
  if (server.listening) server.close();
  await delay(150);
  if (tempRoot) {
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error) {
      // Temporary test output cleanup is best effort on platforms that release files late.
    }
  }
});

function scenarioPath(query) {
  const params = new URLSearchParams(query);
  return `/visual.html?${params.toString()}`;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function measure(name, query, options = {}) {
  const width = options.width || 1440;
  const height = options.height || 900;
  const dpr = options.dpr || 1;
  const url = baseUrl + scenarioPath(query);
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: dpr,
    mobile: false,
    screenWidth: width,
    screenHeight: height,
  });
  await cdp.send("Page.navigate", { url });
  let report = null;
  for (let attempt = 0; attempt < 200; attempt += 1) {
    await delay(25);
    const evaluated = await cdp.send("Runtime.evaluate", {
      expression:
        "document.getElementById('geometry-report') ? document.getElementById('geometry-report').textContent : null",
      returnByValue: true,
    });
    if (evaluated.exceptionDetails) {
      throw new Error(`fixture evaluation failed for ${name}: ${evaluated.exceptionDetails.text}`);
    }
    if (evaluated.result && typeof evaluated.result.value === "string") {
      report = JSON.parse(evaluated.result.value);
      break;
    }
  }
  assert.ok(report, `missing geometry report for ${name}`);
  assert.equal(report.errors.length, 0, `console errors in ${name}: ${report.errors.join("; ")}`);
  assert.equal(report.viewport.width, width, `${name} viewport width`);
  assert.equal(report.viewport.height, height, `${name} viewport height`);
  assert.equal(report.viewport.dpr, dpr, `${name} viewport dpr`);
  let screenshot = null;
  if (options.screenshot !== false) {
    const captured = await cdp.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false,
    });
    screenshot = path.join(screensDir, `${name}.png`);
    fs.writeFileSync(screenshot, Buffer.from(captured.data, "base64"));
    const shot = pngSize(screenshot);
    assert.equal(shot.width, width * dpr, `${name} screenshot width`);
    assert.equal(shot.height, height * dpr, `${name} screenshot height`);
  }
  return { report, screenshot, width, height, dpr };
}

function pngSize(file) {
  const data = fs.readFileSync(file);
  assert.deepEqual(Array.from(data.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  const width = data.readUInt32BE(16);
  const height = data.readUInt32BE(20);
  return { width, height, data };
}

function decodeTinyPng(file) {
  const { data, width, height } = pngSize(file);
  let offset = 8;
  let colorType = null;
  let bitDepth = null;
  const idat = [];
  while (offset < data.length) {
    const length = data.readUInt32BE(offset);
    const type = data.toString("ascii", offset + 4, offset + 8);
    const payload = data.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      bitDepth = payload[8];
      colorType = payload[9];
      assert.equal(payload[12], 0, "interlaced PNG not expected");
    } else if (type === "IDAT") {
      idat.push(payload);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  assert.equal(bitDepth, 8);
  assert.ok(colorType === 2 || colorType === 6, `unsupported PNG color type ${colorType}`);
  const channels = colorType === 2 ? 3 : 4;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  let inOffset = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[inOffset];
    inOffset += 1;
    for (let x = 0; x < stride; x += 1) {
      const value = raw[inOffset + x];
      const left = x >= channels ? pixels[y * stride + x - channels] : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const upLeft = y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
      let reconstructed;
      if (filter === 0) reconstructed = value;
      else if (filter === 1) reconstructed = value + left;
      else if (filter === 2) reconstructed = value + up;
      else if (filter === 3) reconstructed = value + Math.floor((left + up) / 2);
      else if (filter === 4) reconstructed = value + paeth(left, up, upLeft);
      else assert.fail(`unexpected PNG filter ${filter}`);
      pixels[y * stride + x] = reconstructed & 255;
    }
    inOffset += stride;
  }
  return {
    width,
    height,
    channels,
    pixel(x, y) {
      const index = (y * width + x) * channels;
      return [pixels[index], pixels[index + 1], pixels[index + 2]];
    },
  };
}

function rgb(css) {
  const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(css || "");
  assert.ok(match, `not an rgb color: ${css}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function approx(actual, expected, tolerance = 0.75, label = "") {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label} expected ${expected} ±${tolerance}, got ${actual}`
  );
}

const DETAIL_ORDER = [
  "State",
  "Priority",
  "Project",
  "Milestone",
  "Cycle",
  "Labels",
  "Scheduled",
  "Deadline",
  "Effort",
  "Energy",
  "Parent",
  "Blocked by",
  "Blocking",
  "Duplicate of",
  "Duplicated by",
  "Related to",
  "Links & attachments",
  "Source & timestamps",
];

test("headless Chrome renders shell, tokens, density, focus and fonts at desktop and mobile widths", { skip: skipVisual, timeout: 120000 }, async () => {
  await ready;
  const dark = await measure("01-shell-list-dark-1440x900", new URLSearchParams({ mode: "list", theme: "dark" }));
  const report = dark.report;
  assert.equal(report.document.theme, "dark");
  assert.equal(report.document.density, "comfortable");
  assert.ok(report.document.scrollWidth <= report.document.clientWidth, "no horizontal page scroll");
  for (const loaded of ["sans400", "sans500", "sans600", "mono400", "mono500", "mono600"]) {
    assert.equal(report.fonts[loaded], true, `${loaded} font should be loaded`);
  }
  assert.match(report.fonts.bodyFamily, /Exponential Sans/);
  assert.deepEqual(rgb(report.colors.body), [11, 13, 17]);
  assert.deepEqual(rgb(report.colors.sidebar), [8, 10, 13]);
  assert.deepEqual(rgb(report.colors.statusStarted), [231, 184, 92]);
  approx(report.rects.topbar.width, 1440, 0.5, "topbar width");
  approx(report.rects.topbar.height, 48, 0.5, "topbar height");
  assert.ok(
    report.rects.brandName.x + report.rects.brandName.width <=
      report.rects.brand.x + report.rects.brand.width + 0.5,
    "brand name fits inside brand box"
  );
  assert.ok(
    report.rects.brand.x + report.rects.brand.width <= report.rects.vaultLabel.x + 0.5,
    "brand does not overlap vault label"
  );
  approx(report.rects.sidebar.x, 0, 0.5, "sidebar x");
  approx(report.rects.sidebar.y, 48, 0.5, "sidebar y");
  approx(report.rects.sidebar.width, 232, 0.5, "sidebar width");
  approx(report.rects.viewHeader.height, 48, 0.5, "view header height");
  approx(report.rects.groupHeader.height, 38, 0.5, "group header height");
  assert.equal(report.rects.rows.length, 8);
  for (const row of report.rects.rows) approx(row.height, 40, 0.5, "comfortable row height");
  assert.equal(report.focus.active, true);
  assert.equal(report.focus.outlineStyle, "solid");
  assert.equal(report.focus.outlineWidth, "2px");
  assert.deepEqual(rgb(report.focus.outlineColor), [155, 188, 255]);
  const shot = pngSize(dark.screenshot);
  assert.equal(shot.width, 1440);
  assert.equal(shot.height, 900);
  const decoded = decodeTinyPng(dark.screenshot);
  assert.deepEqual(decoded.pixel(5, 5), [11, 13, 17]);
  assert.deepEqual(decoded.pixel(5, 100), [8, 10, 13]);

  const dense = await measure("02-list-dense-dark-1440x900", new URLSearchParams({ mode: "list", theme: "dark", density: "dense" }));
  approx(dense.report.rects.topbar.height, 44, 0.5, "dense topbar");
  approx(dense.report.rects.viewHeader.height, 44, 0.5, "dense view header");
  approx(dense.report.rects.groupHeader.height, 32, 0.5, "dense group header");
  for (const row of dense.report.rects.rows) approx(row.height, 32, 0.5, "dense row");
  assert.ok(dense.report.document.scrollWidth <= dense.report.document.clientWidth);
  assert.equal(pngSize(dense.screenshot).height, 900);

  const light = await measure("03-shell-list-light-1440x900", new URLSearchParams({ mode: "list", theme: "light" }));
  assert.deepEqual(rgb(light.report.colors.body), [247, 248, 250]);
  assert.deepEqual(rgb(light.report.colors.sidebar), [241, 243, 246]);
  assert.deepEqual(rgb(light.report.colors.statusStarted), [133, 86, 0]);
  const lightDecoded = decodeTinyPng(light.screenshot);
  assert.deepEqual(lightDecoded.pixel(5, 5), [247, 248, 250]);
  assert.deepEqual(lightDecoded.pixel(5, 100), [241, 243, 246]);

  const filtered = await measure("04-shell-filtered-dark-1440x900", new URLSearchParams({ mode: "filtered", theme: "dark" }));
  assert.equal(filtered.report.rects.filterBar.display, "flex");
  approx(filtered.report.rects.filterBar.height, 40, 0.5, "filter bar height");
  assert.equal(filtered.report.rects.filterBar.position, "sticky");
  for (const row of filtered.report.rects.rows) approx(row.height, 40, 0.5, "filtered row height");

  const mobile = await measure("mobile-list-390x844", new URLSearchParams({ mode: "list", theme: "dark" }), {
    width: 390,
    height: 844,
  });
  assert.ok(mobile.report.document.scrollWidth <= mobile.report.document.clientWidth);
  assert.equal(mobile.report.rects.sidebar.visibility, "hidden");
  assert.match(mobile.report.rects.sidebarToggle.display, /^(inline-)?flex$/);
  approx(mobile.report.rects.topbar.height, 48, 0.5, "mobile topbar");
  assert.ok(mobile.report.rects.search.width >= 24 && mobile.report.rects.search.height >= 24);
  assert.equal(pngSize(mobile.screenshot).width, 390);
  assert.equal(pngSize(mobile.screenshot).height, 844);

  const drawer = await measure("mobile-drawer-390x844", new URLSearchParams({ mode: "list", theme: "dark", drawer: "open" }), {
    width: 390,
    height: 844,
  });
  assert.equal(drawer.report.rects.sidebar.visibility, "visible");
  approx(drawer.report.rects.sidebar.width, 232, 0.5, "drawer width");
  assert.equal(drawer.report.rects.drawerScrim.display, "block");
  assert.equal(drawer.report.attributes.sidebarExpanded, "true");

  const dpr2 = await measure("01-shell-list-dark-1280x800-2x", new URLSearchParams({ mode: "list", theme: "dark" }), {
    width: 1280,
    height: 800,
    dpr: 2,
  });
  assert.equal(dpr2.report.viewport.dpr, 2);
  const dprShot = pngSize(dpr2.screenshot);
  assert.equal(dprShot.width, 2560);
  assert.equal(dprShot.height, 1600);
});

test("headless Chrome verifies board geometry, detail columns and responsive reflow", { skip: skipVisual, timeout: 120000 }, async () => {
  await ready;
  const board = await measure("05-board-dark-1440x900", new URLSearchParams({ mode: "board", theme: "dark" }));
  assert.equal(board.report.rects.boardColumns.length, 4);
  for (const column of board.report.rects.boardColumns) {
    approx(column.width, 276, 0.5, "board column width");
  }
  for (let index = 1; index < board.report.rects.boardColumns.length; index += 1) {
    const previous = board.report.rects.boardColumns[index - 1];
    const current = board.report.rects.boardColumns[index];
    approx(current.x - (previous.x + previous.width), 12, 0.75, "board column gap");
  }
  assert.ok(board.report.rects.board.scrollWidth <= board.report.rects.board.clientWidth + 1);
  assert.ok(board.report.rects.cards.length >= 4);
  for (const card of board.report.rects.cards) assert.ok(card.height >= 87.5, "card min height 88");
  assert.equal(board.report.rects.boardEmpty.height >= 63.5, true);
  assert.ok(board.report.document.scrollWidth <= board.report.document.clientWidth);
  assert.equal(pngSize(board.screenshot).width, 1440);

  const boardDense = await measure("02-board-dense-dark-1440x900", new URLSearchParams({ mode: "board", theme: "dark", density: "dense" }));
  for (const column of boardDense.report.rects.boardColumns) approx(column.width, 252, 0.5, "dense column width");
  for (let index = 1; index < boardDense.report.rects.boardColumns.length; index += 1) {
    const previous = boardDense.report.rects.boardColumns[index - 1];
    const current = boardDense.report.rects.boardColumns[index];
    approx(current.x - (previous.x + previous.width), 10, 0.75, "dense column gap");
  }
  assert.ok(boardDense.report.rects.cards[0].height >= 71.5, "dense card min height 72");

  const detail = await measure("06-detail-full-dark-1440x900", new URLSearchParams({ mode: "detail", theme: "dark" }));
  assert.ok(detail.report.rects.detail.width <= 1120.5);
  approx(detail.report.rects.detail.width, 1120, 0.5, "detail max width");
  approx(detail.report.rects.detailHeader.height, 44, 0.5, "detail header height");
  approx(detail.report.rects.detailLeft.width, 756, 0.75, "detail left width");
  approx(detail.report.rects.detailRail.width, 300, 0.5, "detail rail width");
  approx(
    detail.report.rects.detailRail.x - (detail.report.rects.detailLeft.x + detail.report.rects.detailLeft.width),
    32,
    0.75,
    "detail gap"
  );
  assert.deepEqual(detail.report.labels, DETAIL_ORDER);
  assert.ok(detail.report.document.scrollWidth <= detail.report.document.clientWidth);
  assert.equal(/assignee|avatar|reaction|comment/i.test(detail.report.surfacesText), false);
  assert.ok(detail.report.surfacesText.includes("Unsupported Org block shown as source"));

  const detail1100 = await measure("07-detail-1100-dark-1100x800", new URLSearchParams({ mode: "detail", theme: "dark" }), {
    width: 1100,
    height: 800,
  });
  assert.ok(detail1100.report.rects.detailRail.y > detail1100.report.rects.detailLeft.y, "rail moves under left column");
  assert.ok(detail1100.report.document.scrollWidth <= detail1100.report.document.clientWidth);
  assert.equal(detail1100.report.detailPropertyList.display, "grid");
  assert.equal(detail1100.report.detailPropertyList.columns.split(" ").length, 2);

  const board1024 = await measure("04-board-dark-1024x768", new URLSearchParams({ mode: "board", theme: "dark" }), {
    width: 1024,
    height: 768,
  });
  approx(board1024.report.rects.sidebar.width, 232, 0.5, "1024 sidebar width");
  assert.equal(board1024.report.rects.sidebar.visibility, "visible");
  assert.ok(board1024.report.rects.board.scrollWidth > board1024.report.rects.board.clientWidth, "1024 board scrolls inside its scroller");
  assert.ok(board1024.report.document.scrollWidth <= board1024.report.document.clientWidth, "1024 page does not scroll horizontally");

  const compactBoard = await measure("05-board-compact-768x1024", new URLSearchParams({ mode: "board", theme: "dark" }), {
    width: 768,
    height: 1024,
  });
  assert.equal(compactBoard.report.rects.sidebar.visibility, "hidden");
  assert.match(compactBoard.report.rects.sidebarToggle.display, /^(inline-)?flex$/);
  for (const column of compactBoard.report.rects.boardColumns) approx(column.width, 300, 0.75, "compact board column");
  assert.ok(compactBoard.report.rects.board.scrollWidth > compactBoard.report.rects.board.clientWidth, "board scrolls inside its scroller");
  assert.ok(compactBoard.report.document.scrollWidth <= compactBoard.report.document.clientWidth, "page does not scroll horizontally");

  const tiny = await measure("mobile-palette-320x844", new URLSearchParams({ mode: "palette", theme: "dark" }), {
    width: 320,
    height: 844,
  });
  assert.ok(tiny.report.document.scrollWidth <= tiny.report.document.clientWidth);
  approx(tiny.report.rects.palette.width, 320, 0.5, "mobile palette width");
  approx(tiny.report.rects.palette.height, 844, 0.5, "mobile palette height");
});

function assertReadingRows(report, expectedHeight, label) {
  assert.ok(report.document.scrollWidth <= report.document.clientWidth, `${label}: no horizontal page scroll`);
  assert.equal(report.reading.rows.length, 105, `${label}: three-page fixture row count`);
  assert.ok(report.reading.pageCount >= 3, `${label}: fixture spans at least three pages`);
  for (const row of report.reading.rows) {
    approx(row.height, expectedHeight, 0.5, `${label}: row height`);
  }
  const titleXs = report.reading.rows.map((row) => row.title.x);
  for (const x of titleXs) approx(x, titleXs[0], 0.5, `${label}: first title glyph aligns across groups`);
  const dateRights = report.reading.rows
    .filter((row) => row.dateRight !== null)
    .map((row) => row.dateRight);
  assert.ok(dateRights.length >= 6, `${label}: dated rows present`);
  for (const right of dateRights) approx(right, dateRights[0], 0.5, `${label}: last date digit aligns across rows`);

  const duplicates = report.reading.rows.filter((row) => row.titleText === "Pack spare batteries");
  assert.deepEqual(
    duplicates.map((row) => row.id).sort(),
    ["fn-34", "hr-09"],
    `${label}: duplicate title keeps distinct IDs`
  );
  const custom = report.reading.rows.find((row) => row.id === "fn-36");
  assert.equal(custom.keyword, "REVIEW", `${label}: custom workflow keyword`);
  assert.match(custom.dateText, /2026-12-20/, `${label}: overdue date`);
  const unbroken = report.reading.rows.find((row) => row.id === "fn-35");
  assert.equal(unbroken.titleText.length, 90, `${label}: long 90-character title`);
  assert.equal(/\s/.test(unbroken.titleText), false, `${label}: unbroken title has no spaces`);

  for (const row of report.reading.rows) {
    assert.ok(row.statusIcon && row.statusIcon.resolves, `${label}: state glyph resolves for ${row.id}`);
    if (!row.priorityUnset) {
      assert.ok(row.priorityIcon && row.priorityIcon.resolves, `${label}: priority glyph resolves for ${row.id}`);
    }
  }
  const selected = report.reading.rows.find((row) => row.id === "fn-32");
  assert.equal(selected.state, "peek-current", `${label}: checked+Peek state`);
  assert.equal(selected.checked, true, `${label}: checked membership`);
  assert.notEqual(selected.peekRail, "rgba(0, 0, 0, 0)", `${label}: Peek rail`);
  assert.equal(selected.priorityUnset, false, `${label}: set priority shown`);
  const low = report.reading.rows.find((row) => row.id === "fn-33");
  assert.equal(low.priorityUnset, false, `${label}: low priority glyph shown`);
  const unset = report.reading.rows.filter((row) => row.priorityUnset).map((row) => row.id);
  assert.ok(unset.includes("fn-34") && unset.includes("hr-09"), `${label}: unset priority hidden`);
  assert.equal(report.focus.active, true, `${label}: focus active`);
  assert.equal(report.focus.outlineStyle, "solid", `${label}: focus outline`);
  assert.equal(report.focus.outlineWidth, "2px", `${label}: focus outline width`);
}

function assertReadingMenu(report, width, height, label) {
  const reading = report.reading;
  assert.ok(reading.menu, `${label}: view menu visible`);
  assert.ok(reading.exportMenu, `${label}: export submenu visible`);
  assert.ok(reading.menuText.includes("Exports leave the protected vault"), `${label}: warning text`);
  assert.equal(reading.menuState.overflowY, "visible", `${label}: root menu is not a scroll container`);
  assert.equal(reading.menuState.scrollTop, 0, `${label}: root menu does not scroll`);
  assert.equal(reading.exportMenuState.scrollTop, 0, `${label}: submenu does not scroll on open`);
  for (const key of ["menu", "exportMenu", "warning"]) {
    const box = reading[key];
    assert.ok(box, `${label}: ${key} rect present`);
    assert.ok(box.x >= 0 && box.y >= 0, `${label}: ${key} starts in viewport`);
    assert.ok(box.x + box.width <= width + 0.5, `${label}: ${key} stays inside viewport width`);
    assert.ok(box.y + box.height <= height + 0.5, `${label}: ${key} stays inside viewport height`);
  }
  assert.ok(reading.warning.y >= reading.exportMenu.y, `${label}: warning inside submenu`);
  assert.ok(reading.warning.y + reading.warning.height <= reading.exportMenu.y + reading.exportMenu.height, `${label}: warning not clipped`);
  for (const key of ["csvHit", "markdownHit", "warningHit"]) {
    const info = reading[key];
    assert.ok(info && info.hit, `${label}: ${key} hit-test present`);
    assert.equal(info.hit.insideExportMenu, true, `${label}: ${key} hit belongs to export menu`);
    assert.ok(
      info.rect.x >= reading.exportMenu.x - 0.5 &&
        info.rect.y >= reading.exportMenu.y - 0.5 &&
        info.rect.x + info.rect.width <= reading.exportMenu.x + reading.exportMenu.width + 0.5 &&
        info.rect.y + info.rect.height <= reading.exportMenu.y + reading.exportMenu.height + 0.5,
      `${label}: ${key} lies inside visible submenu`
    );
  }
  const anchor = reading.heading.menuButton;
  assert.ok(reading.menu.y >= anchor.y + anchor.height, `${label}: menu opens at its anchor below the trigger`);
  assert.equal(report.focus.active, true, `${label}: focused menu item active`);
  assert.equal(report.focus.outlineStyle, "solid", `${label}: menu focus outline`);
  assert.equal(report.focus.outlineWidth, "2px", `${label}: menu focus outline width`);
}

async function assertReadingGeometryProbe(query, width, height, expectedHeight, label) {
  await measure(label, query, { width, height, screenshot: false });
  const allMetrics = () =>
    evaluate(`(() => Array.from(document.querySelectorAll(".exp-task-row")).map((row) => {
      const title = row.querySelector(".exp-row-title").getBoundingClientRect();
      const box = row.getBoundingClientRect();
      const actions = row.querySelector(".exp-row-actions");
      return {
        id: row.getAttribute("data-id"),
        titleX: title.x,
        titleWidth: title.width,
        height: box.height,
        x: box.x,
        y: box.y,
        width: box.width,
        actionsOpacity: actions ? getComputedStyle(actions).opacity : null,
      };
    }))()`);
  const assertMetricsStable = (before, after, stage) => {
    assert.equal(after.length, before.length, `${label} ${stage}: row count`);
    for (let index = 0; index < before.length; index += 1) {
      const a = before[index];
      const b = after[index];
      approx(b.titleX, a.titleX, 0.5, `${label} ${stage}: ${a.id} title x`);
      approx(b.titleWidth, a.titleWidth, 0.5, `${label} ${stage}: ${a.id} title width`);
      approx(b.height, a.height, 0.5, `${label} ${stage}: ${a.id} row height`);
      approx(b.x, a.x, 0.5, `${label} ${stage}: ${a.id} row x`);
      approx(b.y, a.y, 0.5, `${label} ${stage}: ${a.id} row y`);
      approx(b.width, a.width, 0.5, `${label} ${stage}: ${a.id} row width`);
    }
  };
  const activeRowId = () =>
    evaluate(`(() => {
      const active = document.activeElement;
      const row = active && active.closest ? active.closest(".exp-task-row") : null;
      return row ? row.getAttribute("data-id") : null;
    })()`);

  const before = await allMetrics();
  assert.equal(before.length, 105);
  for (const row of before) approx(row.height, expectedHeight, 0.5, `${label}: initial row height`);
  const target = before[1];
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: target.x + target.width / 2,
    y: target.y + target.height / 2,
  });
  await delay(100);
  const hovered = await allMetrics();
  assertMetricsStable(before, hovered, "hover");
  assert.equal(hovered[1].actionsOpacity, "1", `${label}: hover reveals reserved actions`);
  assert.equal(await activeRowId(), "fn-32", `${label}: hover never chooses a keyboard target`);

  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
  await evaluate('document.querySelectorAll(".exp-row-open")[2].focus()');
  await delay(60);
  const focused = await allMetrics();
  assertMetricsStable(before, focused, "focus");
  assert.equal(focused[2].actionsOpacity, "1", `${label}: focus reveals reserved actions`);
  const focusStyle = await evaluate(`(() => {
    const row = document.querySelectorAll(".exp-task-row")[2];
    const open = row.querySelector(".exp-row-open");
    return {
      outline: getComputedStyle(open).outlineStyle,
      width: getComputedStyle(open).outlineWidth,
    };
  })()`);
  assert.equal(focusStyle.outline, "solid", `${label}: focused row outline style`);
  assert.equal(focusStyle.width, "2px", `${label}: focused row outline width`);

  await evaluate('document.querySelectorAll(".exp-row-open")[0].focus()');
  await delay(60);
  const combined = await evaluate(`(() => {
    const row = document.querySelectorAll(".exp-task-row")[0];
    const open = row.querySelector(".exp-row-open");
    const checkbox = row.querySelector(".exp-row-checkbox");
    const actions = row.querySelector(".exp-row-actions");
    return {
      state: row.getAttribute("data-state"),
      rail: getComputedStyle(row, "::before").backgroundColor,
      checked: checkbox ? checkbox.getAttribute("aria-checked") : null,
      actionOpacity: actions ? getComputedStyle(actions).opacity : null,
      outline: getComputedStyle(open).outlineStyle,
      outlineWidth: getComputedStyle(open).outlineWidth,
    };
  })()`);
  assert.equal(combined.state, "peek-current", `${label}: checked+Peek state survives focus`);
  assert.notEqual(combined.rail, "rgba(0, 0, 0, 0)", `${label}: Peek rail survives focus`);
  assert.equal(combined.checked, "true", `${label}: checked box survives focus`);
  assert.equal(combined.actionOpacity, "1", `${label}: selected row actions visible`);
  assert.equal(combined.outline, "solid", `${label}: combined focus outline`);
  assert.equal(combined.outlineWidth, "2px", `${label}: combined focus outline width`);
  const afterCombined = await allMetrics();
  assertMetricsStable(before, afterCombined, "checked+peek focus");
}

test("headless Chrome records §2.9 reading fixture evidence and stable row geometry across hover and focus", { skip: skipVisual, timeout: 180000 }, async () => {
  await ready;
  const dark = await measure(
    "reading-dark-1440x900",
    new URLSearchParams({ mode: "reading", theme: "dark", density: "comfortable" })
  );
  assertReadingRows(dark.report, 40, "reading dark comfortable");
  approx(dark.report.rects.viewHeader.height, 48, 0.5, "reading header height");
  assert.ok(dark.report.reading.heading.title.x < dark.report.reading.heading.count.x, "view name and count stay together");

  const lightDense = await measure(
    "reading-light-dense-1280x800",
    new URLSearchParams({ mode: "reading", theme: "light", density: "dense" }),
    { width: 1280, height: 800 }
  );
  assertReadingRows(lightDense.report, 32, "reading light dense");
  approx(lightDense.report.rects.viewHeader.height, 44, 0.5, "dense reading header");
  assert.equal(lightDense.report.document.theme, "light");
  assert.equal(lightDense.report.document.density, "dense");

  const emptyDark = await measure(
    "reading-empty-dark-1440x900",
    new URLSearchParams({ mode: "reading", theme: "dark", density: "comfortable", filter: "empty" })
  );
  assert.ok(emptyDark.report.document.scrollWidth <= emptyDark.report.document.clientWidth);
  assert.equal(emptyDark.report.reading.empty, true);
  assert.equal(emptyDark.report.reading.rows.length, 0);
  assert.ok(emptyDark.report.reading.emptyText.includes("No tasks match"));
  assert.ok(emptyDark.report.reading.emptyText.includes("Clear filters"));
  approx(emptyDark.report.reading.filterBar.height, 40, 0.5, "filtered-empty filter bar");

  const emptyLightDense = await measure(
    "reading-empty-light-dense-1280x800",
    new URLSearchParams({ mode: "reading", theme: "light", density: "dense", filter: "empty" }),
    { width: 1280, height: 800 }
  );
  assert.ok(emptyLightDense.report.document.scrollWidth <= emptyLightDense.report.document.clientWidth);
  assert.equal(emptyLightDense.report.reading.empty, true);
  assert.equal(emptyLightDense.report.reading.rows.length, 0);
  assert.ok(emptyLightDense.report.reading.emptyText.includes("No tasks match"));
  assert.ok(emptyLightDense.report.reading.emptyText.includes("Clear filters"));
  approx(emptyLightDense.report.reading.filterBar.height, 36, 0.5, "dense filtered-empty filter bar");

  const menu = await measure(
    "reading-menu-dark-1440x900",
    new URLSearchParams({ mode: "reading", theme: "dark", menu: "export" })
  );
  assertReadingMenu(menu.report, 1440, 900, "menu dark 1440x900");

  const zoom = await measure(
    "reading-menu-zoom-720x450",
    new URLSearchParams({ mode: "reading", theme: "dark", menu: "export" }),
    { width: 720, height: 450 }
  );
  assertReadingMenu(zoom.report, 720, 450, "menu zoom 720x450");
  assert.ok(zoom.report.document.scrollWidth <= zoom.report.document.clientWidth, "200% zoom page does not scroll horizontally");
  const focusedRect = await evaluate(`(() => {
    const node = document.activeElement;
    if (!node || !node.getBoundingClientRect) return null;
    const box = node.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height, id: node.id };
  })()`);
  assert.ok(focusedRect, "menu focus remains reachable at 200% zoom");
  assert.ok(focusedRect.x >= 0 && focusedRect.y >= 0);
  assert.ok(focusedRect.x + focusedRect.width <= 720.5, "focused menu item is not obscured horizontally");
  assert.ok(focusedRect.y + focusedRect.height <= 450.5, "focused menu item is not obscured vertically");

  const narrow = await measure(
    "reading-narrow-900x720",
    new URLSearchParams({ mode: "reading", theme: "dark" }),
    { width: 900, height: 720 }
  );
  assert.ok(narrow.report.document.scrollWidth <= narrow.report.document.clientWidth);
  assert.equal(narrow.report.reading.rows.length, 105);
  for (const row of narrow.report.reading.rows) approx(row.height, 40, 0.5, "narrow reading row");
  const narrowTitleXs = narrow.report.reading.rows.map((row) => row.title.x);
  for (const x of narrowTitleXs) approx(x, narrowTitleXs[0], 0.5, "narrow title glyph alignment");
  const narrowDates = narrow.report.reading.rows
    .filter((row) => row.dateRight !== null)
    .map((row) => row.dateRight);
  for (const right of narrowDates) approx(right, narrowDates[0], 0.5, "narrow date alignment");

  await assertReadingGeometryProbe(
    new URLSearchParams({ mode: "reading", theme: "dark", density: "comfortable" }),
    1440,
    900,
    40,
    "reading-probe-dark-1440x900"
  );
  await assertReadingGeometryProbe(
    new URLSearchParams({ mode: "reading", theme: "light", density: "dense" }),
    1280,
    800,
    32,
    "reading-probe-light-dense-1280x800"
  );
});

test("headless Chrome verifies peek, palette and state surface geometry", { skip: skipVisual, timeout: 120000 }, async () => {
  await ready;
  const peek = await measure("08-peek-open-dark-1440x900", new URLSearchParams({ mode: "peek", theme: "dark" }));
  assert.equal(peek.report.attributes.peekRole, "complementary");
  assert.equal(peek.report.attributes.peekModal, "false");
  approx(peek.report.rects.peek.width, 560, 0.5, "peek width");
  approx(peek.report.rects.peek.x + peek.report.rects.peek.width, 1440, 0.5, "peek right edge");
  approx(peek.report.rects.peek.y, 48, 0.5, "peek top");
  approx(peek.report.rects.peek.height, 852, 0.5, "peek height");
  assert.equal(peek.report.rects.peek.borderRadius, "12px");
  assert.ok(peek.report.rects.rows.length > 0, "list stays rendered behind peek");
  assert.ok(peek.report.document.scrollWidth <= peek.report.document.clientWidth);

  const peekCompact = await measure("09-peek-narrow-dark-900x800", new URLSearchParams({ mode: "peek", theme: "dark" }), {
    width: 900,
    height: 800,
  });
  approx(peekCompact.report.rects.peek.x, 0, 0.5, "narrow peek x");
  approx(peekCompact.report.rects.peek.width, 900, 0.5, "narrow peek width");
  approx(peekCompact.report.rects.peek.y, 48, 0.5, "narrow peek y");

  const peekMobile = await measure("10-peek-mobile-dark-390x844", new URLSearchParams({ mode: "peek", theme: "dark" }), {
    width: 390,
    height: 844,
  });
  approx(peekMobile.report.rects.peek.width, 390, 0.5, "mobile peek width");
  approx(peekMobile.report.rects.peek.y, 48, 0.5, "mobile peek y");

  const palette = await measure("11-command-palette-dark-1440x900", new URLSearchParams({ mode: "palette", theme: "dark" }));
  assert.equal(palette.report.attributes.paletteRole, "dialog");
  assert.equal(palette.report.attributes.paletteModal, "true");
  approx(palette.report.rects.palette.width, 640, 0.5, "palette width");
  approx(palette.report.rects.palette.y, 108, 0.75, "palette top 12vh");
  approx(palette.report.rects.paletteInput.height, 52, 0.5, "palette input row");
  approx(palette.report.rects.paletteItem.height, 40, 0.5, "palette item height");
  assert.ok(palette.report.document.scrollWidth <= palette.report.document.clientWidth);

  const surfaces = await measure("14-surfaces-dark-1440x900", new URLSearchParams({ mode: "surfaces", theme: "dark" }));
  assert.ok(surfaces.report.rects.banner.height >= 43.5, "banner minimum height 44");
  approx(surfaces.report.rects.toast.width, 360, 0.5, "toast width");
  assert.equal(surfaces.report.attributes.toastRole, "status");
  assert.equal(surfaces.report.attributes.toastLive, "polite");
  approx(surfaces.report.rects.stateTile.width, 48, 0.5, "empty state tile");
  approx(surfaces.report.rects.stateTile.height, 48, 0.5, "empty state tile height");
  assert.equal(surfaces.report.stale.kind, "stale");
  assert.equal(surfaces.report.stale.role, "alert");
});

test("visual fixture requested only local assets and rendered every script without CSP violations", { skip: skipVisual }, async () => {
  await ready;
  const reportRequests = requests.filter((pathname) => !pathname.startsWith("/__fixture/"));
  for (const pathname of reportRequests) {
    assert.ok(pathname === "/" || pathname === "/visual.html" || pathname === "/favicon.ico" || pathname === "/asset-version.json" || pathname in STATIC_TYPES, `unexpected request ${pathname}`);
  }
  for (const font of [
    "/fonts/IBMPlexSans-Regular.woff2",
    "/fonts/IBMPlexSans-Medium.woff2",
    "/fonts/IBMPlexSans-SemiBold.woff2",
    "/fonts/IBMPlexMono-Regular.woff2",
    "/fonts/IBMPlexMono-Medium.woff2",
    "/fonts/IBMPlexMono-SemiBold.woff2",
  ]) {
    assert.ok(requests.includes(font), `font ${font} was not requested`);
  }
  for (const script of [
    "/safe-dom.js",
    "/dates.js",
    "/fields.js",
    "/bulk.js",
    "/signals.js",
    "/controls.js",
    "/views.js",
    "/surfaces.js",
    "/conflicts.js",
    "/dom.js",
  ]) {
    assert.ok(requests.includes(script), `script ${script} was not requested`);
  }
});
