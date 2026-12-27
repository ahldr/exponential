"use strict";

function createServiceWorker(options) {
  const { scope, policy, cacheStorage, fetchImpl, version } = options;
  const cacheName = policy.cacheName(version);
  const origin = scope.location.origin;

  function absolute(path) {
    return new URL(path, origin).href;
  }

  async function install() {
    const cache = await cacheStorage.open(cacheName);
    await cache.addAll(policy.STATIC_ASSETS.map(absolute));
  }

  async function activate() {
    const names = await cacheStorage.keys();
    const stale = names.filter(
      (name) => name.startsWith(policy.CACHE_PREFIX) && name !== cacheName
    );
    await Promise.all(stale.map((name) => cacheStorage.delete(name)));
    if (scope.clients && typeof scope.clients.claim === "function") {
      await scope.clients.claim();
    }
  }

  function handleFetch(event) {
    const request = event.request;
    if (!request) return Promise.resolve(false);
    let url;
    try {
      url = new URL(request.url, origin);
    } catch (error) {
      return Promise.resolve(false);
    }
    const kind = policy.classifyRequest({
      method: request.method,
      path: url.pathname,
      mode: request.mode,
      origin,
      requestOrigin: url.origin,
    });
    if (kind === "static") {
      event.respondWith(
        (async () => {
          const key = absolute(url.pathname);
          if (!policy.isAllowedStaticPath(url.pathname)) return fetchImpl(request);
          const cache = await cacheStorage.open(cacheName);
          const cached = await cache.match(key);
          if (cached) return cached;
          const response = await fetchImpl(request);
          if (response && response.ok) {
            await cache.put(key, response.clone());
          }
          return response;
        })()
      );
      return Promise.resolve(true);
    }
    if (kind === "navigation") {
      event.respondWith(
        (async () => {
          const cache = await cacheStorage.open(cacheName);
          const shell = await cache.match(absolute("/"));
          if (shell) return shell;
          return fetchImpl(request);
        })()
      );
      return Promise.resolve(true);
    }
    return Promise.resolve(false);
  }

  function handleMessage(event) {
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.type === "SKIP_WAITING" && typeof scope.skipWaiting === "function") {
      scope.skipWaiting();
      return;
    }
    if (data.type === "GET_VERSION" && event.ports && event.ports[0]) {
      event.ports[0].postMessage({ version, cacheName });
    }
  }

  return { version, cacheName, install, activate, handleFetch, handleMessage };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { createServiceWorker };
}

if (
  typeof self !== "undefined" &&
  typeof importScripts === "function" &&
  typeof caches !== "undefined"
) {
  importScripts("/pwa-policy.js");
  const policy = self.ExponentialPwaPolicy;
  const version =
    typeof self.__EXP_ASSET_VERSION__ === "string" &&
    /^[0-9a-f]{64}$/.test(self.__EXP_ASSET_VERSION__)
      ? self.__EXP_ASSET_VERSION__
      : "dev";
  const worker = createServiceWorker({
    scope: self,
    policy,
    cacheStorage: caches,
    fetchImpl: self.fetch.bind(self),
    version,
  });
  self.addEventListener("install", (event) => {
    event.waitUntil(worker.install());
  });
  self.addEventListener("activate", (event) => {
    event.waitUntil(worker.activate());
  });
  self.addEventListener("fetch", (event) => {
    worker.handleFetch(event);
  });
  self.addEventListener("message", (event) => {
    worker.handleMessage(event);
  });
}
