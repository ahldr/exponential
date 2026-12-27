"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const policy = require("./pwa-policy.js");
const { createServiceWorker } = require("./sw.js");
const { createPwaController } = require("./pwa.js");

const WEB_DIR = __dirname;
const ORIGIN = "http://127.0.0.1:4321";
const VERSION_A = "a".repeat(64);
const VERSION_B = "b".repeat(64);

function absolute(pathname) {
  return new URL(pathname, ORIGIN).href;
}

function text(node) {
  if (!node) return "";
  let value = node.textContent || "";
  for (const child of node.children || []) value += text(child);
  return value;
}

class FakeResponse {
  constructor(body, ok = true, status = 200) {
    this.body = body;
    this.ok = ok;
    this.status = status;
    this.cloned = 0;
  }

  clone() {
    this.cloned += 1;
    return new FakeResponse(this.body, this.ok, this.status);
  }
}

class FakeCache {
  constructor() {
    this.entries = new Map();
  }

  async addAll(requests) {
    for (const request of requests) {
      const key = String(request);
      this.entries.set(key, new FakeResponse(`cached:${new URL(key).pathname}`));
    }
  }

  async match(request) {
    const key = String(request);
    const response = this.entries.get(key);
    return response ? response.clone() : undefined;
  }

  async put(request, response) {
    this.entries.set(String(request), response);
  }
}

class FakeCacheStorage {
  constructor() {
    this.caches = new Map();
    this.deletes = [];
  }

  async open(name) {
    if (!this.caches.has(name)) this.caches.set(name, new FakeCache());
    return this.caches.get(name);
  }

  async keys() {
    return Array.from(this.caches.keys());
  }

  async delete(name) {
    this.deletes.push(name);
    return this.caches.delete(name);
  }
}

function fetchEvent(url, options = {}) {
  return {
    request: {
      url,
      method: options.method || "GET",
      mode: options.mode || "cors",
    },
    responded: false,
    responsePromise: null,
    respondWith(promise) {
      this.responded = true;
      this.responsePromise = Promise.resolve(promise);
    },
  };
}

function createWorker(cacheStorage, fetchImpl, version = VERSION_A) {
  const scope = {
    location: { origin: ORIGIN },
    clients: {
      claimCalls: 0,
      async claim() {
        this.claimCalls += 1;
      },
    },
    skipWaitingCalls: 0,
    skipWaiting() {
      this.skipWaitingCalls += 1;
    },
  };
  const worker = createServiceWorker({
    scope,
    policy,
    cacheStorage,
    fetchImpl,
    version,
  });
  return { worker, scope };
}

test("static asset policy is an explicit local shell allowlist with no vault or API paths", () => {
  const assets = policy.STATIC_ASSETS;
  assert.equal(new Set(assets).size, assets.length, "no duplicate allowlist entries");
  for (const asset of assets) {
    assert.ok(asset.startsWith("/"), `${asset} is root-relative`);
    const file = asset === "/" ? "index.html" : asset.slice(1);
    assert.ok(fs.existsSync(path.join(WEB_DIR, file)), `${asset} maps to a bundled file`);
  }
  for (const required of [
    "/",
    "/manifest.webmanifest",
    "/app.js",
    "/export.js",
    "/conflicts.js",
    "/workspace.js",
    "/fields.js",
    "/bulk.js",
    "/dispatcher.js",
    "/drafts.js",
    "/history.js",
    "/composer.js",
    "/remap.js",
    "/app.css",
    "/favicon.ico",
    "/pwa-policy.js",
    "/pwa.js",
    "/icons/icon.svg",
    "/icons/icon-192.png",
    "/icons/icon-512.png",
    "/icons/icon-maskable-512.png",
    "/icons/NOTICE.txt",
    "/fonts/OFL.txt",
  ]) {
    assert.ok(assets.includes(required), `missing ${required}`);
  }
  for (const asset of assets) {
    assert.equal(asset.startsWith("/api"), false, `${asset} must not be API`);
    assert.notEqual(asset, "/asset-version.json", "version endpoint is never cached");
    assert.notEqual(asset, "/sw.js", "worker script is never cached");
    assert.equal(asset.includes(".org"), false, "no vault path in allowlist");
    assert.equal(/token|authorization|session|localstorage|indexeddb/i.test(asset), false);
  }
  assert.equal(policy.isAllowedStaticPath("/api"), false);
  assert.equal(policy.isAllowedStaticPath("/api/search.query"), false);
  assert.equal(policy.isAllowedStaticPath("/asset-version.json"), false);
  assert.equal(policy.isAllowedStaticPath("/sw.js"), false);
  assert.equal(policy.isAllowedStaticPath("/triage"), false);
  assert.equal(policy.isAllowedStaticPath("/icons/missing.png"), false);
  assert.equal(policy.cacheName(VERSION_A), `exponential-shell-${VERSION_A}`);
  assert.equal(policy.isAssetVersion(VERSION_A), true);
  assert.equal(policy.isAssetVersion("dev"), false);
  assert.equal(policy.isAssetVersion("a".repeat(63)), false);
});

test("request classification keeps API, version and unknown requests out of the worker", () => {
  const base = { origin: ORIGIN, requestOrigin: ORIGIN, method: "GET", mode: "cors" };
  assert.equal(policy.classifyRequest({ ...base, path: "/api" }), "api");
  assert.equal(policy.classifyRequest({ ...base, path: "/api/search.query" }), "api");
  assert.equal(policy.classifyRequest({ ...base, path: "/api", mode: "navigate" }), "api");
  assert.equal(policy.classifyRequest({ ...base, path: "/asset-version.json" }), "version");
  assert.equal(policy.classifyRequest({ ...base, path: "/sw.js" }), "worker");
  assert.equal(policy.classifyRequest({ ...base, path: "/app.js" }), "static");
  assert.equal(policy.classifyRequest({ ...base, path: "/app.js", method: "POST" }), "passthrough");
  assert.equal(
    policy.classifyRequest({ ...base, path: "/app.js", requestOrigin: "http://evil.invalid" }),
    "passthrough"
  );
  assert.equal(
    policy.classifyRequest({ ...base, path: "/tasks/task-1", mode: "navigate" }),
    "navigation"
  );
  assert.equal(
    policy.classifyRequest({ ...base, path: "/keys/EXP-1", mode: "navigate" }),
    "navigation"
  );
  assert.equal(
    policy.classifyRequest({ ...base, path: "/unknown", mode: "navigate" }),
    "passthrough"
  );
  assert.equal(policy.classifyRequest({ ...base, path: "/tasks/task-1" }), "passthrough");
});

test("install caches exactly the static allowlist under a versioned cache and skips old caches", async () => {
  const cacheStorage = new FakeCacheStorage();
  await cacheStorage.open(`exponential-shell-${"0".repeat(64)}`);
  await cacheStorage.open("unrelated-cache");
  const { worker, scope } = createWorker(cacheStorage, async () => {
    throw new Error("install must not fetch through the worker handler");
  });

  await worker.install();
  assert.equal(worker.cacheName, `exponential-shell-${VERSION_A}`);
  const cache = cacheStorage.caches.get(worker.cacheName);
  const keys = Array.from(cache.entries.keys());
  assert.deepEqual(
    keys.sort(),
    policy.STATIC_ASSETS.map((asset) => absolute(asset)).sort()
  );
  for (const key of keys) {
    const pathname = new URL(key).pathname;
    assert.ok(policy.isAllowedStaticPath(pathname), `unexpected cached ${pathname}`);
    assert.equal(pathname.startsWith("/api"), false);
    assert.equal(pathname.includes(".org"), false);
    assert.equal(/token|authorization/i.test(pathname), false);
  }

  await worker.activate();
  assert.deepEqual(cacheStorage.deletes, [`exponential-shell-${"0".repeat(64)}`]);
  assert.ok(cacheStorage.caches.has("unrelated-cache"));
  assert.ok(cacheStorage.caches.has(worker.cacheName));
  assert.equal(scope.clients.claimCalls, 1);
  assert.equal(scope.skipWaitingCalls, 0);
});

test("fetch handler serves cached static assets and fetches/caches only allowlisted misses", async () => {
  const cacheStorage = new FakeCacheStorage();
  const calls = [];
  const fetchImpl = async (request) => {
    calls.push(new URL(request.url).pathname);
    return new FakeResponse(`network:${new URL(request.url).pathname}`);
  };
  const { worker } = createWorker(cacheStorage, fetchImpl);
  await worker.install();
  const cache = cacheStorage.caches.get(worker.cacheName);

  const cachedEvent = fetchEvent(absolute("/app.js"));
  assert.equal(await worker.handleFetch(cachedEvent), true);
  assert.equal(cachedEvent.responded, true);
  assert.equal((await cachedEvent.responsePromise).body, "cached:/app.js");
  assert.deepEqual(calls, []);

  cache.entries.delete(absolute("/icons/icon.svg"));
  const missEvent = fetchEvent(absolute("/icons/icon.svg"));
  assert.equal(await worker.handleFetch(missEvent), true);
  assert.equal((await missEvent.responsePromise).body, "network:/icons/icon.svg");
  assert.deepEqual(calls, ["/icons/icon.svg"]);
  assert.equal(cache.entries.get(absolute("/icons/icon.svg")).body, "network:/icons/icon.svg");

  const refreshEvent = fetchEvent(absolute("/icons/icon.svg"));
  await worker.handleFetch(refreshEvent);
  assert.equal((await refreshEvent.responsePromise).body, "network:/icons/icon.svg");
  assert.deepEqual(calls, ["/icons/icon.svg"]);

  cache.entries.delete(absolute("/dates.js"));
  const failingFetch = fetchEvent(absolute("/dates.js"));
  const { worker: failingWorker } = createWorker(
    cacheStorage,
    async () => new FakeResponse("missing", false, 404),
    VERSION_B
  );
  await failingWorker.handleFetch(failingFetch);
  assert.equal((await failingFetch.responsePromise).ok, false);
  const failingCache = await cacheStorage.open(failingWorker.cacheName);
  assert.equal(failingCache.entries.has(absolute("/dates.js")), false);
});

test("fetch handler never intercepts or caches API, version, worker, foreign or non-GET requests", async () => {
  const cacheStorage = new FakeCacheStorage();
  const calls = [];
  const fetchImpl = async (request) => {
    calls.push(request);
    return new FakeResponse("network-response");
  };
  const { worker } = createWorker(cacheStorage, fetchImpl);
  await worker.install();
  const cache = cacheStorage.caches.get(worker.cacheName);
  const before = Array.from(cache.entries.keys());

  for (const event of [
    fetchEvent(absolute("/api")),
    fetchEvent(absolute("/api/search.query")),
    fetchEvent(absolute("/asset-version.json")),
    fetchEvent(absolute("/sw.js")),
    fetchEvent(absolute("/app.js"), { method: "POST" }),
    fetchEvent("http://evil.invalid/app.js"),
    fetchEvent(absolute("/unknown")),
    fetchEvent(absolute("/visual.html")),
  ]) {
    assert.equal(await worker.handleFetch(event), false, event.request.url);
    assert.equal(event.responded, false);
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(Array.from(cache.entries.keys()), before);
  assert.equal(cache.entries.has(absolute("/api")), false);
  assert.equal(cache.entries.has(absolute("/asset-version.json")), false);
  assert.equal(cache.entries.has(absolute("/sw.js")), false);
});

test("fetch handler serves the cached shell for shell navigations without caching routes or vault data", async () => {
  const cacheStorage = new FakeCacheStorage();
  const calls = [];
  const fetchImpl = async (request) => {
    calls.push(new URL(request.url).pathname);
    return new FakeResponse("network:unexpected");
  };
  const { worker } = createWorker(cacheStorage, fetchImpl);
  await worker.install();
  const cache = cacheStorage.caches.get(worker.cacheName);

  for (const route of ["/", "/triage", "/tasks/task-1", "/keys/EXP-1", "/views/board"]) {
    const event = fetchEvent(absolute(route), { mode: "navigate" });
    assert.equal(await worker.handleFetch(event), true, route);
    assert.equal((await event.responsePromise).body, "cached:/", route);
  }
  assert.deepEqual(calls, []);
  assert.equal(cache.entries.has(absolute("/triage")), false);
  assert.equal(cache.entries.has(absolute("/tasks/task-1")), false);

  const unknown = fetchEvent(absolute("/unknown"), { mode: "navigate" });
  assert.equal(await worker.handleFetch(unknown), false);
  assert.deepEqual(calls, []);

  const api = fetchEvent(absolute("/api"), { mode: "navigate" });
  assert.equal(await worker.handleFetch(api), false);
});

test("worker messages activate a waiting version or report the active version", async () => {
  const { worker, scope } = createWorker(new FakeCacheStorage(), async () => new FakeResponse(""));
  const replies = [];
  worker.handleMessage({
    data: { type: "GET_VERSION" },
    ports: [{ postMessage: (message) => replies.push(message) }],
  });
  assert.deepEqual(replies, [{ version: VERSION_A, cacheName: `exponential-shell-${VERSION_A}` }]);

  worker.handleMessage({ data: { type: "SKIP_WAITING" } });
  assert.equal(scope.skipWaitingCalls, 1);
  worker.handleMessage({ data: { type: "OTHER" } });
  worker.handleMessage({ data: null });
  assert.equal(scope.skipWaitingCalls, 1);
});

class FakeElement {
  constructor(doc, tag, id = "") {
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.className = "";
    this.textContent = "";
    this.type = "";
    this.parentNode = null;
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    if (id) doc.elements.set(id, this);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === "id") {
      this.id = String(value);
      if (this.ownerDocument) this.ownerDocument.register(this);
    }
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  append(...nodes) {
    for (const node of nodes) {
      node.parentNode = this;
      this.children.push(node);
      if (node.ownerDocument) node.ownerDocument.register(node);
    }
  }

  removeChild(node) {
    this.children = this.children.filter((child) => child !== node);
    node.parentNode = null;
    if (node.ownerDocument) node.ownerDocument.unregister(node);
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(
      type,
      list.filter((entry) => entry !== listener)
    );
  }

  click() {
    for (const listener of this.listeners.get("click") || []) listener({ type: "click", target: this });
  }
}

class FakeDocument {
  constructor() {
    this.elements = new Map();
    this.listeners = new Map();
    this.visibilityState = "visible";
    for (const [id, tag, props] of [
      ["banner-region", "div", {}],
      ["status", "p", { textContent: "Not connected" }],
      ["connection-pill", "div", {}],
      ["app-shell", "div", {}],
      ["connection-gate", "section", { hidden: false }],
    ]) {
      const element = new FakeElement(this, tag, id);
      Object.assign(element, props);
      if (id === "connection-pill") element.setAttribute("data-state", "connecting");
      if (id === "app-shell") element.setAttribute("data-connection", "connecting");
    }
  }

  register(node) {
    if (node.id) this.elements.set(node.id, node);
    for (const child of node.children || []) this.register(child);
  }

  unregister(node) {
    if (node.id && this.elements.get(node.id) === node) this.elements.delete(node.id);
    for (const child of node.children || []) this.unregister(child);
  }

  createElement(tag) {
    return new FakeElement(this, tag);
  }

  getElementById(id) {
    return this.elements.get(id) || null;
  }

  querySelector(selector) {
    if (selector.startsWith("#")) return this.getElementById(selector.slice(1));
    return null;
  }

  addEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  removeEventListener(type, listener) {
    const list = this.listeners.get(type) || [];
    this.listeners.set(
      type,
      list.filter((entry) => entry !== listener)
    );
  }

  emit(type, event = {}) {
    for (const listener of this.listeners.get(type) || []) listener(event);
  }
}

class FakeMessageChannel {
  constructor() {
    const port1 = {
      onmessage: null,
    };
    this.port1 = port1;
    this.port2 = {
      postMessage(data) {
        if (typeof port1.onmessage === "function") port1.onmessage({ data });
      },
    };
  }
}

function worker(version, options = {}) {
  const listeners = new Map();
  return {
    state: options.state || "installed",
    posted: [],
    listeners,
    postMessage(message) {
      this.posted.push(message);
    },
    addEventListener(type, listener) {
      const list = listeners.get(type) || [];
      list.push(listener);
      listeners.set(type, list);
    },
    emit(type) {
      for (const listener of listeners.get(type) || []) listener({ type });
    },
  };
}

function fakeRegistration(overrides = {}) {
  const listeners = new Map();
  return {
    waiting: null,
    installing: null,
    active: null,
    updateCalls: 0,
    updateError: null,
    listeners,
    async update() {
      this.updateCalls += 1;
      if (this.updateError) throw this.updateError;
      if (this.onUpdate) await this.onUpdate();
    },
    addEventListener(type, listener) {
      const list = listeners.get(type) || [];
      list.push(listener);
      listeners.set(type, list);
    },
    emit(type) {
      for (const listener of listeners.get(type) || []) listener({ type });
    },
    ...overrides,
  };
}

function fakeServiceWorker(registration, controllerVersion = null) {
  const listeners = new Map();
  const controller = controllerVersion
    ? {
        postMessage(message, ports) {
          if (message.type === "GET_VERSION" && ports && ports[0]) {
            ports[0].postMessage({
              version: controllerVersion,
              cacheName: `exponential-shell-${controllerVersion}`,
            });
          }
        },
      }
    : null;
  return {
    controller,
    registerCalls: [],
    listeners,
    async register(pathname, options) {
      this.registerCalls.push({ pathname, options });
      return registration;
    },
    addEventListener(type, listener) {
      const list = listeners.get(type) || [];
      list.push(listener);
      listeners.set(type, list);
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type) || [];
      listeners.set(
        type,
        list.filter((entry) => entry !== listener)
      );
    },
    emit(type) {
      for (const listener of listeners.get(type) || []) listener({ type });
    },
  };
}

function fakeWindow() {
  const listeners = new Map();
  const events = [];
  const location = {
    reloadCalls: 0,
    reload() {
      this.reloadCalls += 1;
    },
  };
  class FakeCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  }
  return {
    location,
    listeners,
    events,
    CustomEvent: FakeCustomEvent,
    addEventListener(type, listener) {
      const list = listeners.get(type) || [];
      list.push(listener);
      listeners.set(type, list);
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type) || [];
      listeners.set(
        type,
        list.filter((entry) => entry !== listener)
      );
    },
    dispatchEvent(event) {
      events.push(event);
      for (const listener of listeners.get(event.type) || []) listener(event);
      return true;
    },
    emit(type, event = { type }) {
      for (const listener of listeners.get(type) || []) listener(event);
    },
  };
}

function versionFetch(sequence) {
  const calls = [];
  const queue = Array.from(sequence);
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next instanceof Error) throw next;
    return { ok: true, status: 200, async json() { return { version: next }; } };
  };
  return { fetch, calls };
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
  await Promise.resolve();
}

function setupController(options = {}) {
  const doc = options.document || new FakeDocument();
  const win = options.window || fakeWindow();
  const timers = { intervals: [], cleared: [], intervalCallback: null };
  const controller = createPwaController({
    window: win,
    document: doc,
    navigator: options.navigator || {},
    fetch: options.fetch,
    location: win.location,
    MessageChannel: FakeMessageChannel,
    setInterval(callback, milliseconds) {
      timers.intervalCallback = callback;
      timers.intervals.push(milliseconds);
      return 1;
    },
    clearInterval(handle) {
      timers.cleared.push(handle);
    },
    setTimeout(callback) {
      return 1;
    },
    clearTimeout() {},
  });
  return { controller, doc, win, timers };
}

test("controller probes locally without network assumptions and publishes unavailable state until Retry", async () => {
  const { fetch, calls } = versionFetch([new TypeError("connection refused"), VERSION_A]);
  const { controller, doc, win } = setupController({ fetch });

  await controller.start();
  assert.equal(calls[0].url, "/asset-version.json");
  assert.equal(calls[0].init.cache, "no-store");
  const banner = doc.getElementById("service-unavailable");
  assert.ok(banner, "unavailable banner inserted");
  assert.equal(banner.tagName, "DIV", "banner container supports action blocks without invalid nesting");
  assert.equal(banner.getAttribute("role"), "alert");
  assert.equal(banner.getAttribute("data-kind"), "warning");
  assert.equal(banner.getAttribute("data-state"), "service-unavailable");
  assert.ok(text(banner).includes("Local service unavailable"));
  assert.ok(text(banner).includes("exp CLI"));
  assert.equal(banner.parentNode, doc.getElementById("banner-region"));
  const actions = doc.getElementById("banner-region").children[0].children[1];
  assert.equal(actions.tagName, "DIV");
  assert.equal(actions.className, "exp-banner-actions");
  assert.equal(doc.getElementById("service-retry").textContent, "Retry");
  assert.equal(doc.getElementById("status").textContent, "Not connected", "controller leaves app-owned status alone");
  assert.equal(doc.getElementById("connection-pill").getAttribute("data-state"), "connecting");
  assert.equal(doc.getElementById("app-shell").getAttribute("data-connection"), "connecting");
  assert.equal(doc.getElementById("connection-gate").hidden, false);
  assert.equal(doc.getElementById("stale"), null, "pwa never creates stale vault state");
  const events = win.events.filter((entry) => entry.type === "exp:pwa-service-state");
  assert.deepEqual(events.map((entry) => entry.detail), [{ available: false }]);

  doc.getElementById("service-retry").click();
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(doc.getElementById("service-unavailable"), null, "banner removed after recovery");
  assert.equal(doc.getElementById("status").textContent, "Not connected");
  assert.equal(doc.getElementById("connection-pill").getAttribute("data-state"), "connecting");
  assert.equal(doc.getElementById("app-shell").getAttribute("data-connection"), "connecting");
  assert.equal(doc.getElementById("connection-gate").hidden, false);
  assert.equal(controller.state.baselineVersion, VERSION_A);
  const allEvents = win.events.filter((entry) => entry.type === "exp:pwa-service-state");
  assert.deepEqual(allEvents.map((entry) => entry.detail), [
    { available: false },
    { available: true },
  ]);
});

test("controller registers the worker with root scope and no update cache and polls at a bounded interval", async () => {
  const registration = fakeRegistration();
  const serviceWorker = fakeServiceWorker(registration);
  const { fetch, calls } = versionFetch([VERSION_A]);
  const { controller, doc, timers } = setupController({
    fetch,
    navigator: { serviceWorker },
  });
  await controller.start();
  assert.deepEqual(serviceWorker.registerCalls, [
    { pathname: "/sw.js", options: { scope: "/", updateViaCache: "none" } },
  ]);
  assert.deepEqual(timers.intervals, [60_000]);
  assert.equal(doc.getElementById("update-available"), null);
  assert.equal(doc.getElementById("service-unavailable"), null);
  assert.equal(calls.length, 1);
  controller.stop();
  assert.deepEqual(timers.cleared, [1]);
  assert.equal(doc.getElementById("update-available"), null);
});

test("controller prompts reload on asset version change and activates a waiting worker", async () => {
  const registration = fakeRegistration();
  const waiting = worker(VERSION_B);
  registration.waiting = waiting;
  const serviceWorker = fakeServiceWorker(registration, VERSION_A);
  const { fetch } = versionFetch([VERSION_A]);
  const { controller, doc, win } = setupController({
    fetch,
    navigator: { serviceWorker },
  });
  await controller.start();
  const update = doc.getElementById("update-available");
  assert.ok(update, "update prompt inserted");
  assert.equal(update.getAttribute("role"), "status");
  assert.equal(update.getAttribute("data-kind"), "info");
  assert.equal(update.getAttribute("data-state"), "update");
  assert.ok(text(update).includes("New shell version available"));
  assert.equal(doc.getElementById("update-reload").textContent, "Reload");

  doc.getElementById("update-reload").click();
  await flush();
  assert.deepEqual(waiting.posted, [{ type: "SKIP_WAITING" }]);
  assert.equal(win.location.reloadCalls, 0, "reload waits for controllerchange");
  serviceWorker.emit("controllerchange");
  assert.equal(win.location.reloadCalls, 1);
});

test("controller detects server version change poll, prompts update and reloads explicitly", async () => {
  const registration = fakeRegistration();
  const serviceWorker = fakeServiceWorker(registration, VERSION_A);
  const { fetch, calls } = versionFetch([VERSION_A, VERSION_B]);
  const { controller, doc, win, timers } = setupController({
    fetch,
    navigator: { serviceWorker },
  });
  await controller.start();
  assert.equal(doc.getElementById("update-available"), null);
  assert.equal(controller.state.baselineVersion, VERSION_A);

  await controller.refresh();
  assert.equal(calls.length, 2);
  assert.ok(doc.getElementById("update-available"));
  assert.ok(registration.updateCalls >= 1);

  doc.getElementById("update-reload").click();
  await flush();
  await flush();
  assert.equal(win.location.reloadCalls, 1);
  controller.stop();
  assert.deepEqual(timers.cleared, [1]);
});

test("updatefound installing worker prompts and activates only after explicit reload", async () => {
  const registration = fakeRegistration();
  const serviceWorker = fakeServiceWorker(registration, VERSION_A);
  const installing = worker(VERSION_B);
  const { fetch } = versionFetch([VERSION_A]);
  const { controller, doc, win } = setupController({
    fetch,
    navigator: { serviceWorker },
  });
  await controller.start();
  registration.installing = installing;
  registration.emit("updatefound");
  assert.equal(doc.getElementById("update-available"), null);
  installing.state = "installed";
  installing.emit("statechange");
  assert.ok(doc.getElementById("update-available"));
  assert.deepEqual(installing.posted, []);

  doc.getElementById("update-reload").click();
  await flush();
  assert.deepEqual(installing.posted, [{ type: "SKIP_WAITING" }]);
  serviceWorker.emit("controllerchange");
  assert.equal(win.location.reloadCalls, 1);
});

test("controller probes on offline/online events because loopback still works offline and skips hidden polls", async () => {
  const { fetch, calls } = versionFetch([VERSION_A]);
  const { controller, doc, win, timers } = setupController({ fetch });
  await controller.start();
  assert.equal(calls.length, 1);

  win.emit("offline");
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(doc.getElementById("service-unavailable"), null);

  doc.visibilityState = "hidden";
  timers.intervalCallback();
  await flush();
  assert.equal(calls.length, 2, "hidden tab poll skipped");
  doc.visibilityState = "visible";
  timers.intervalCallback();
  await flush();
  assert.equal(calls.length, 3);
  controller.stop();
});

test("PWA sources never persist tokens or shell data and contain no remote URLs or unsafe DOM calls", () => {
  const files = ["pwa-policy.js", "pwa.js", "sw.js"];
  for (const file of files) {
    const source = fs.readFileSync(path.join(WEB_DIR, file), "utf8");
    for (const forbidden of [
      "innerHTML",
      "outerHTML",
      "insertAdjacentHTML",
      "document.write",
      "eval(",
      "new Function",
      "localStorage",
      "sessionStorage",
      "indexedDB",
      "Authorization",
      "Bearer ",
      "http://",
      "https://",
    ]) {
      assert.equal(source.includes(forbidden), false, `${file} contains ${forbidden}`);
    }
  }
  const pwaSource = fs.readFileSync(path.join(WEB_DIR, "pwa.js"), "utf8");
  assert.equal(/\btoken\b/i.test(pwaSource), false);
  assert.equal(pwaSource.includes("caches."), false);
  for (const sharedId of [
    'byId("status")',
    'byId("connection-pill")',
    'byId("app-shell")',
    'byId("connection-gate")',
  ]) {
    assert.equal(pwaSource.includes(sharedId), false, `controller must not write ${sharedId}`);
  }
  assert.ok(pwaSource.includes('"exp:pwa-service-state"'));
  const manifest = JSON.parse(
    fs.readFileSync(path.join(WEB_DIR, "manifest.webmanifest"), "utf8")
  );
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.icons.length, 4);
  for (const icon of manifest.icons) {
    assert.ok(icon.src.startsWith("/icons/"));
    assert.ok(["any", "maskable"].includes(icon.purpose));
    assert.ok(fs.existsSync(path.join(WEB_DIR, icon.src.slice(1))));
  }
  const html = fs.readFileSync(path.join(WEB_DIR, "index.html"), "utf8");
  assert.ok(html.includes('<link rel="manifest" href="/manifest.webmanifest">'));
  assert.ok(html.includes('<script src="/pwa-policy.js" defer></script>'));
  assert.ok(html.includes('<script src="/pwa.js" defer></script>'));
});

test("PWA policy covers every shell script, linked asset and server shell route", () => {
  const html = fs.readFileSync(path.join(WEB_DIR, "index.html"), "utf8");
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((match) => match[1]);
  assert.ok(scripts.length >= 18, "expected bundled shell script tags");
  assert.equal(new Set(scripts).size, scripts.length, "duplicate script tags in index.html");
  for (const script of scripts) {
    assert.ok(policy.isAllowedStaticPath(script), `shell script missing from PWA static allowlist: ${script}`);
    assert.ok(policy.STATIC_ASSETS.includes(script), `shell script missing from STATIC_ASSETS: ${script}`);
  }
  const linked = [...html.matchAll(/<link\b[^>]*\bhref="([^"]+)"/g)]
    .map((match) => match[1])
    .filter((href) => href.startsWith("/"));
  assert.ok(linked.includes("/favicon.ico"), "favicon link must be covered");
  for (const href of linked) {
    assert.ok(policy.isAllowedStaticPath(href), `shell link missing from PWA static allowlist: ${href}`);
  }
  const navRoutes = [...html.matchAll(/<a\b[^>]*\bhref="(\/[^"]*)"/g)].map((match) =>
    match[1].split(/[?#]/)[0]
  );
  for (const route of new Set(navRoutes)) {
    assert.ok(policy.isShellRoute(route), `shell navigation route missing from PWA policy: ${route}`);
  }

  const webRs = fs.readFileSync(path.join(WEB_DIR, "..", "src", "web.rs"), "utf8");
  const start = webRs.indexOf("fn is_shell_route");
  const end = webRs.indexOf("\nfn asset_headers", start);
  assert.ok(start >= 0 && end > start, "web.rs is_shell_route not found");
  const routeSource = webRs.slice(start, end);
  const exactMatch = routeSource.match(/const EXACT: \[&str; \d+\] = \[(.*?)\];/s);
  const prefixMatch = routeSource.match(/const PREFIXES: \[&str; \d+\] = \[(.*?)\];/s);
  assert.ok(exactMatch, "web.rs EXACT shell routes not found");
  assert.ok(prefixMatch, "web.rs PREFIXES shell routes not found");
  const exact = [...exactMatch[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  const special = [...routeSource.matchAll(/path == "([^"]+)"/g)].map((match) => match[1]);
  const prefixes = [...prefixMatch[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  const serverRoutes = new Set([...exact, ...special]);
  assert.ok(serverRoutes.has("/conflicts"));
  assert.ok(serverRoutes.has("/tags"));
  for (const route of serverRoutes) {
    assert.ok(policy.isShellRoute(route), `server shell route missing from PWA policy: ${route}`);
  }
  for (const prefix of prefixes) {
    assert.ok(policy.SHELL_PREFIXES.includes(prefix), `server shell prefix missing from PWA policy: ${prefix}`);
    assert.ok(policy.isShellRoute(`${prefix}example`), `server shell prefix not matched: ${prefix}`);
  }
  assert.equal(policy.classifyRequest({
    origin: ORIGIN,
    requestOrigin: ORIGIN,
    method: "GET",
    mode: "navigate",
    path: "/conflicts",
  }), "navigation");
  assert.equal(policy.classifyRequest({
    origin: ORIGIN,
    requestOrigin: ORIGIN,
    method: "GET",
    mode: "navigate",
    path: "/tags",
  }), "navigation");
});

test("installing worker clears on installed, activated and redundant so reload is never stalled", async () => {
  for (const nextState of ["installed", "activated", "redundant"]) {
    const registration = fakeRegistration();
    const serviceWorker = fakeServiceWorker(registration, VERSION_A);
    const installing = worker(VERSION_B, { state: "installing" });
    const { fetch } = versionFetch([VERSION_A]);
    const { controller, doc, win } = setupController({
      fetch,
      navigator: { serviceWorker },
    });
    await controller.start();
    registration.installing = installing;
    registration.emit("updatefound");
    assert.equal(controller.state.installingWorker, installing, nextState);
    installing.state = nextState;
    installing.emit("statechange");
    assert.equal(controller.state.installingWorker, null, nextState);
    if (nextState !== "installed") {
      await controller.reloadForUpdate();
      await flush();
      assert.equal(win.location.reloadCalls, 1, `${nextState} must not stall reload`);
    } else {
      assert.ok(doc.getElementById("update-available"), "installed worker still offers explicit update");
    }
    controller.stop();
  }

  const registration = fakeRegistration();
  const serviceWorker = fakeServiceWorker(registration, VERSION_A);
  const stillInstalling = worker(VERSION_B, { state: "installing" });
  const { fetch } = versionFetch([VERSION_A]);
  const { controller, win } = setupController({ fetch, navigator: { serviceWorker } });
  await controller.start();
  registration.installing = stillInstalling;
  registration.emit("updatefound");
  await controller.reloadForUpdate();
  await flush();
  assert.equal(controller.state.installingWorker, stillInstalling);
  assert.equal(win.location.reloadCalls, 0, "actively installing worker defers reload until state changes");
  stillInstalling.state = "redundant";
  stillInstalling.emit("statechange");
  assert.equal(controller.state.installingWorker, null);
  await controller.reloadForUpdate();
  await flush();
  assert.equal(win.location.reloadCalls, 1);
  controller.stop();
});
