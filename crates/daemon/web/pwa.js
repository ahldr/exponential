"use strict";

module.exports = (() => {
  const policy = require("./pwa-policy.js");
  const ASSET_VERSION_PATH = "/asset-version.json";
  const SERVICE_WORKER_PATH = "/sw.js";
  const SERVICE_STATE_EVENT = "exp:pwa-service-state";
  const POLL_INTERVAL_MS = 60_000;
  const WORKER_VERSION_TIMEOUT_MS = 1_000;
  const UPDATE_MESSAGE =
    "New shell version available. Reload to load the current assets.";
  const SERVICE_UNAVAILABLE_MESSAGE =
    "Local service unavailable. The browser shell is cached, but vault data is not; start the local service and choose Retry. The exp CLI remains available offline.";

  function createPwaController(options = {}) {
    const win =
      options.window || (typeof window !== "undefined" ? window : null);
    const doc =
      options.document ||
      (win && win.document) ||
      (typeof document !== "undefined" ? document : null);
    const nav =
      options.navigator ||
      (win && win.navigator) ||
      (typeof navigator !== "undefined" ? navigator : null);
    const location =
      options.location || (win && win.location) || null;
    const fetchFn =
      options.fetch ||
      (win && typeof win.fetch === "function" ? win.fetch.bind(win) : null);
    const scheduleInterval =
      options.setInterval ||
      ((callback, milliseconds) => setInterval(callback, milliseconds));
    const cancelInterval =
      options.clearInterval || ((handle) => clearInterval(handle));
    const scheduleTimeout =
      options.setTimeout ||
      ((callback, milliseconds) => setTimeout(callback, milliseconds));
    const cancelTimeout =
      options.clearTimeout || ((handle) => clearTimeout(handle));
    const MessageChannelImpl =
      options.MessageChannel ||
      (win && win.MessageChannel) ||
      (typeof MessageChannel !== "undefined" ? MessageChannel : null);
    const pendingVersions = new Set();
    const trackedWorkers = new WeakSet();

    const state = {
      started: false,
      stopped: false,
      timer: null,
      registration: null,
      installingWorker: null,
      waitingWorker: null,
      baselineVersion: null,
      serverVersion: null,
      serviceShown: false,
      serviceAvailable: null,
      updateShown: false,
      pendingReload: false,
      activationRequested: false,
      listeners: [],
    };

    function byId(id) {
      if (!doc) return null;
      if (typeof doc.getElementById === "function") return doc.getElementById(id);
      return typeof doc.querySelector === "function"
        ? doc.querySelector(`#${id}`)
        : null;
    }

    function listen(target, type, listener) {
      if (!target || typeof target.addEventListener !== "function") return;
      target.addEventListener(type, listener);
      state.listeners.push({ target, type, listener });
    }

    function makeBanner(id, kind, role, state, message, buttonId, buttonLabel, onAction) {
      const existing = byId(id);
      if (existing) return existing;
      if (!doc) return null;
      const region = byId("banner-region");
      const banner = doc.createElement("div");
      banner.setAttribute("id", id);
      banner.className = `exp-banner exp-banner-${kind}`;
      banner.setAttribute("data-kind", kind);
      banner.setAttribute("data-state", state);
      banner.setAttribute("role", role);
      const content = doc.createElement("span");
      content.className = "exp-banner-content";
      content.textContent = message;
      const actions = doc.createElement("div");
      actions.className = "exp-banner-actions";
      const button = doc.createElement("button");
      button.setAttribute("id", buttonId);
      button.type = "button";
      button.className = "exp-btn exp-btn-ghost";
      button.textContent = buttonLabel;
      listen(button, "click", onAction);
      actions.append(button);
      banner.append(content, actions);
      if (region) region.append(banner);
      return banner;
    }

    function removeBanner(id) {
      const banner = byId(id);
      if (!banner) return;
      if (typeof banner.remove === "function") {
        banner.remove();
      } else if (banner.parentNode && typeof banner.parentNode.removeChild === "function") {
        banner.parentNode.removeChild(banner);
      }
    }

    function publishServiceAvailable(available) {
      if (state.serviceAvailable === available) return;
      state.serviceAvailable = available;
      if (!win || typeof win.dispatchEvent !== "function") return;
      const event =
        typeof win.CustomEvent === "function"
          ? new win.CustomEvent(SERVICE_STATE_EVENT, { detail: { available } })
          : { type: SERVICE_STATE_EVENT, detail: { available } };
      win.dispatchEvent(event);
    }

    function showServiceUnavailable() {
      state.serviceShown = true;
      makeBanner(
        "service-unavailable",
        "warning",
        "alert",
        "service-unavailable",
        SERVICE_UNAVAILABLE_MESSAGE,
        "service-retry",
        "Retry",
        () => {
          refresh();
        }
      );
      publishServiceAvailable(false);
    }

    function hideServiceUnavailable() {
      if (state.serviceShown) {
        state.serviceShown = false;
        removeBanner("service-unavailable");
      }
      publishServiceAvailable(true);
    }

    function showUpdateAvailable() {
      if (state.updateShown) return;
      state.updateShown = true;
      makeBanner(
        "update-available",
        "info",
        "status",
        "update",
        UPDATE_MESSAGE,
        "update-reload",
        "Reload",
        () => {
          reloadForUpdate();
        }
      );
    }

    function requestWorkerVersion(controller) {
      return new Promise((resolve) => {
        if (
          state.stopped || !controller ||
          typeof controller.postMessage !== "function" ||
          typeof MessageChannelImpl !== "function"
        ) {
          resolve(null);
          return;
        }
        let settled = false;
        let timer = null;
        const finish = (value) => {
          if (settled) return;
          settled = true;
          if (timer !== null) cancelTimeout(timer);
          pendingVersions.delete(finish);
          channel.port1.onmessage = null;
          channel.port1.close?.();
          channel.port2.close?.();
          resolve(value);
        };
        const channel = new MessageChannelImpl();
        pendingVersions.add(finish);
        channel.port1.onmessage = (event) => {
          const data = event && event.data;
          finish(data && policy.isAssetVersion(data.version) ? data.version : null);
        };
        timer = scheduleTimeout(() => finish(null), WORKER_VERSION_TIMEOUT_MS);
        try {
          controller.postMessage({ type: "GET_VERSION" }, [channel.port2]);
        } catch (error) {
          finish(null);
        }
      });
    }

    async function resolveBaselineVersion(serverVersion) {
      const serviceWorker = nav && nav.serviceWorker;
      const controller = serviceWorker && serviceWorker.controller;
      if (!controller) return serverVersion;
      const workerVersion = await requestWorkerVersion(controller);
      return workerVersion || serverVersion;
    }

    async function requestAssetVersion() {
      if (typeof fetchFn !== "function") return { reachable: false, version: null };
      try {
        const response = await fetchFn(ASSET_VERSION_PATH, {
          method: "GET",
          cache: "no-store",
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        });
        if (!response || !response.ok) return { reachable: false, version: null };
        const data = await response.json();
        const version = data && data.version;
        return {
          reachable: true,
          version: policy.isAssetVersion(version) ? version : null,
        };
      } catch (error) {
        return { reachable: false, version: null };
      }
    }

    function trackWorker(worker) {
      if (!worker || trackedWorkers.has(worker)) return;
      trackedWorkers.add(worker);
      listen(worker, "statechange", () => {
        if (
          state.installingWorker === worker &&
          ["installed", "activated", "redundant"].includes(worker.state)
        ) {
          state.installingWorker = null;
        }
        if (worker.state !== "installed") return;
        const serviceWorker = nav && nav.serviceWorker;
        if (state.activationRequested) {
          state.waitingWorker = worker;
          activateWaitingWorker();
          return;
        }
        if (serviceWorker && serviceWorker.controller) {
          state.waitingWorker = state.registration && state.registration.waiting ? state.registration.waiting : worker;
          showUpdateAvailable();
        }
      });
    }

    function handleUpdateFound() {
      const registration = state.registration;
      const worker = registration && registration.installing;
      if (!worker) return;
      state.installingWorker = worker;
      trackWorker(worker);
    }

    function activateWaitingWorker() {
      const worker = state.waitingWorker;
      if (!worker || typeof worker.postMessage !== "function") {
        if (location && typeof location.reload === "function") location.reload();
        return;
      }
      state.pendingReload = true;
      worker.postMessage({ type: "SKIP_WAITING" });
    }

    async function reloadForUpdate() {
      if (state.stopped) return;
      if (state.waitingWorker && typeof state.waitingWorker.postMessage === "function") {
        activateWaitingWorker();
        return;
      }
      state.activationRequested = true;
      const registration = state.registration;
      if (registration && typeof registration.update === "function") {
        try {
          await registration.update();
        } catch (error) {
          // Update check failure keeps the current shell; the prompt remains.
        }
      }
      if (state.stopped) return;
      if (state.waitingWorker) {
        activateWaitingWorker();
        return;
      }
      if (state.installingWorker && state.installingWorker.state === "installing") return;
      if (location && typeof location.reload === "function") location.reload();
    }

    async function refresh() {
      if (state.stopped) return;
      const result = await requestAssetVersion();
      if (state.stopped) return;
      if (!result.reachable) {
        showServiceUnavailable();
        return;
      }
      hideServiceUnavailable();
      if (!result.version) return;
      state.serverVersion = result.version;
      if (state.baselineVersion === null) {
        const baseline = await resolveBaselineVersion(result.version);
        if (state.stopped) return;
        state.baselineVersion ??= baseline;
      }
      if (result.version !== state.baselineVersion) {
        showUpdateAvailable();
        const registration = state.registration;
        if (registration && typeof registration.update === "function") {
          try {
            await registration.update();
          } catch (error) {
            // The version mismatch still prompts an explicit reload.
          }
        }
      }
    }

    async function registerServiceWorker() {
      const serviceWorker = nav && nav.serviceWorker;
      if (!serviceWorker || typeof serviceWorker.register !== "function") return;
      try {
        const registration = await serviceWorker.register(SERVICE_WORKER_PATH, {
          scope: "/",
          updateViaCache: "none",
        });
        if (state.stopped) return;
        state.registration = registration;
        if (registration.waiting) {
          state.waitingWorker = registration.waiting;
          showUpdateAvailable();
        }
        if (registration.installing) {
          state.installingWorker = registration.installing;
          trackWorker(registration.installing);
        }
        listen(registration, "updatefound", handleUpdateFound);
        listen(serviceWorker, "controllerchange", () => {
          if (state.pendingReload && location && typeof location.reload === "function") {
            location.reload();
          }
        });
      } catch (error) {
        state.registration = null;
      }
    }

    function listenWindowEvents() {
      listen(win, "online", () => {
        refresh();
      });
      listen(win, "offline", () => {
        refresh();
      });
      listen(win, "pageshow", () => {
        refresh();
      });
      listen(doc, "visibilitychange", () => {
        if (!doc || doc.visibilityState !== "hidden") refresh();
      });
    }

    async function start() {
      if (state.started || state.stopped) return;
      state.started = true;
      listenWindowEvents();
      await registerServiceWorker();
      await refresh();
      if (!state.stopped && state.timer === null) {
        state.timer = scheduleInterval(() => {
          if (!doc || doc.visibilityState !== "hidden") refresh();
        }, POLL_INTERVAL_MS);
      }
    }

    function stop() {
      if (state.stopped) return;
      state.stopped = true;
      for (const finish of pendingVersions) finish(null);
      if (state.timer !== null) {
        cancelInterval(state.timer);
        state.timer = null;
      }
      for (const { target, type, listener } of state.listeners) {
        if (target && typeof target.removeEventListener === "function") {
          target.removeEventListener(type, listener);
        }
      }
      state.listeners = [];
      removeBanner("service-unavailable");
      removeBanner("update-available");
    }

    return {
      state,
      start,
      stop,
      refresh,
      reloadForUpdate,
      requestAssetVersion,
      registerServiceWorker,
    };
  }

  return {
    ASSET_VERSION_PATH,
    SERVICE_WORKER_PATH,
    SERVICE_STATE_EVENT,
    POLL_INTERVAL_MS,
    WORKER_VERSION_TIMEOUT_MS,
    UPDATE_MESSAGE,
    SERVICE_UNAVAILABLE_MESSAGE,
    createPwaController,
  };
})();
