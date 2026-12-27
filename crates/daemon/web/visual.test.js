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
  "/signals.js": ["signals.js", "text/javascript; charset=utf-8"],
  "/controls.js": ["controls.js", "text/javascript; charset=utf-8"],
  "/views.js": ["views.js", "text/javascript; charset=utf-8"],
  "/surfaces.js": ["surfaces.js", "text/javascript; charset=utf-8"],
  "/conflicts.js": ["conflicts.js", "text/javascript; charset=utf-8"],
  "/dom.js": ["dom.js", "text/javascript; charset=utf-8"],
  "/export.js": ["export.js", "text/javascript; charset=utf-8"],
  "/workspace.js": ["workspace.js", "text/javascript; charset=utf-8"],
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
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

const chrome = findChrome();
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "exp-web-visual-"));
const screensDir = path.join(tempRoot, "screens");
fs.mkdirSync(screensDir, { recursive: true });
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

let baseUrl = null;
const ready = new Promise((resolve) => {
  server.listen(0, "127.0.0.1", () => {
    baseUrl = `http://127.0.0.1:${server.address().port}`;
    resolve();
  });
});

before(async () => {
  assert.ok(
    chrome,
    "Headless Chrome is required for visual tests; set CHROME_PATH to a Chrome/Chromium binary"
  );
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
  server.close();
  await delay(150);
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (error) {
    // Temporary test output cleanup is best effort on platforms that release files late.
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

test("headless Chrome renders shell, tokens, density, focus and fonts at desktop and mobile widths", { timeout: 120000 }, async () => {
  await ready;
  const dark = await measure("01-shell-list-dark-1440x900", new URLSearchParams({ mode: "list", theme: "dark" }));
  const report = dark.report;
  assert.equal(report.document.theme, "dark");
  assert.equal(report.document.density, "comfortable");
  assert.ok(report.document.scrollWidth <= report.document.clientWidth, "no horizontal page scroll");
  for (const loaded of ["sans400", "sans500", "sans600", "mono400", "mono500", "mono600"]) {
    assert.equal(report.fonts[loaded], true, `${loaded} font should be loaded`);
  }
  assert.match(report.fonts.bodyFamily, /IBM Plex Sans/);
  assert.deepEqual(rgb(report.colors.body), [11, 13, 17]);
  assert.deepEqual(rgb(report.colors.sidebar), [8, 10, 13]);
  assert.deepEqual(rgb(report.colors.statusStarted), [231, 184, 92]);
  approx(report.rects.topbar.width, 1440, 0.5, "topbar width");
  approx(report.rects.topbar.height, 48, 0.5, "topbar height");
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

test("headless Chrome verifies board geometry, detail columns and responsive reflow", { timeout: 120000 }, async () => {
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

test("headless Chrome verifies peek, palette and state surface geometry", { timeout: 120000 }, async () => {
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

test("visual fixture requested only local assets and rendered every script without CSP violations", async () => {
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
