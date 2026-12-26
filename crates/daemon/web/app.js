"use strict";

const ExpDom =
  typeof module !== "undefined" && module.exports ? require("./dom.js") : window.ExpDom;

const RECONNECT_INTERVAL_MS = 3000;
const PWA_SERVICE_STATE_EVENT = "exp:pwa-service-state";

const Modules =
  typeof require === "function"
    ? {
        commands: require("./commands.js"),
        keys: require("./keys.js"),
        palette: require("./palette.js"),
        help: require("./help.js"),
        exportModule: require("./export.js"),
        conflicts: require("./conflicts.js"),
      }
    : {
        commands: globalThis.ExponentialCommands,
        keys: globalThis.ExponentialKeys,
        palette: globalThis.ExponentialPalette,
        help: globalThis.ExponentialHelp,
        exportModule: globalThis.ExponentialExport,
        conflicts: globalThis.ExponentialConflicts,
      };

function createApp(options) {
  const doc = options.document;
  const win = options.window;
  const fetch = options.fetch;
  const schedule =
    options.schedule || ((callback, milliseconds) => setInterval(callback, milliseconds));
  const now = options.now || (() => new Date());
  const confirmExport = typeof options.confirm === "function" ? options.confirm : null;
  const downloadExport =
    options.download ||
    ((payload) =>
      Boolean(
        Modules.exportModule &&
          typeof Modules.exportModule.downloadTextFile === "function" &&
          Modules.exportModule.downloadTextFile(payload, { window: win, document: doc })
      ));

  const tokenInput = doc.querySelector("#token");
  const connectButton = doc.querySelector("#connect");
  const reloadButton = doc.querySelector("#reload");
  const statusLine = doc.querySelector("#status");
  const staleLine = doc.querySelector("#stale");
  const vaultLabel = doc.querySelector("#vault-label");
  const tabs = doc.querySelector("#tabs");
  const viewTitle = doc.querySelector("#view-title");
  const viewQuery = doc.querySelector("#view-query");
  const view = doc.querySelector("#view");
  const editPanel = doc.querySelector("#edit-panel");
  const selectionLabel = doc.querySelector("#selection-label");
  const editTitle = doc.querySelector("#edit-title");
  const saveButton = doc.querySelector("#save-title");
  const editStatus = doc.querySelector("#edit-status");
  const commandsList = doc.querySelector("#commands");
  const appShell = doc.querySelector("#app-shell");
  const connectionPill = doc.querySelector("#connection-pill");
  const sidebarToggle = doc.querySelector("#sidebar-toggle");
  const newTaskButton = doc.querySelector("#new-task");
  const connectionGate = doc.querySelector("#connection-gate");
  const sidebar = doc.querySelector("#sidebar");
  const drawerScrim = doc.querySelector("#drawer-scrim");
  const newTaskReason = doc.querySelector("#new-task-reason");
  const topbar = doc.querySelector(".exp-topbar");
  const workspace = doc.querySelector(".exp-workspace");
  const skipLink = doc.querySelector(".exp-skip-link");
  const modeIndicator = doc.querySelector("#mode-indicator");
  const announcer = doc.querySelector("#announcer");
  const paletteLayer = doc.querySelector("#palette-layer");
  const paletteInput = doc.querySelector("#palette-input");
  const paletteListbox = doc.querySelector("#palette-listbox");
  const paletteFooter = doc.querySelector("#palette-footer");
  const paletteClose = doc.querySelector("#palette-close");
  const paletteStatus = doc.querySelector("#palette-status");
  const helpLayer = doc.querySelector("#help-layer");
  const helpSearch = doc.querySelector("#help-search");
  const helpContent = doc.querySelector("#help-content");
  const helpClose = doc.querySelector("#help-close");
  const exportCsvButton = doc.querySelector("#export-csv");
  const exportMarkdownButton = doc.querySelector("#export-markdown");
  const viewCount = doc.querySelector("#view-count");
  const conflictsNav = doc.querySelector("#conflicts-nav");
  const conflictsCount = doc.querySelector("#conflicts-count");

  const route = detectRoute(win);

  const state = {
    route,
    diagnostics: {
      status: "idle",
      report: null,
      error: null,
      loading: false,
      requested: false,
      fetchFailed: false,
      requestId: 0,
      selectedKey: null,
    },
    snapshot: null,
    activeView: null,
    selectedKey: null,
    connected: false,
    stale: false,
    serviceUnavailable: false,
    statusText: statusLine ? statusLine.textContent : "",
    connectionState:
      connectionPill && connectionPill.getAttribute("data-state")
        ? connectionPill.getAttribute("data-state")
        : "connecting",
    attempted: false,
    saving: false,
    checking: false,
    retryScope: null,
    editNotice: "",
    nextId: 1,
    compact: false,
    drawerOpen: false,
    drawerOpener: null,
    sidebarCollapsed: false,
    sidebarVaultKey: null,
    selectedKeys: [],
    anchorKey: null,
    nodeButtons: new Map(),
    commandLog: [],
    domainParity: null,
    helpModel: null,
    localDrafts: new Map(),
  };

  let engine = null;
  let keymap = null;
  let registry = null;
  let paletteModel = null;
  let domAdapter = null;
  let platform = "non-mac";

  class RpcFailure extends Error {
    constructor(code, message) {
      super(message);
      this.code = code;
    }
  }

  function element(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function localIsoDate() {
    const date = now();
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function nodeKey(node) {
    return `${node.path}\u0000${node.byte_start}`;
  }

  function itemId(node) {
    return node.id || nodeKey(node);
  }

  function selectedNode() {
    if (!state.snapshot || state.selectedKey === null) return null;
    return state.snapshot.nodes.find((node) => nodeKey(node) === state.selectedKey) || null;
  }

  function fileRevision(path) {
    if (!state.snapshot) return null;
    const file = state.snapshot.files.find((entry) => entry.path === path);
    return file ? file.revision : null;
  }

  function detectRoute(windowRef) {
    const pathname =
      windowRef &&
      windowRef.location &&
      typeof windowRef.location.pathname === "string"
        ? windowRef.location.pathname
        : "/";
    if (Modules.conflicts && Modules.conflicts.isConflictsPath(pathname)) {
      return "conflicts";
    }
    return "workspace";
  }

  function isConflictsRoute() {
    return state.route === "conflicts";
  }

  function conflictOptions() {
    const diagnostics = state.diagnostics;
    return {
      report: diagnostics.report,
      error: diagnostics.error,
      loading: diagnostics.loading,
      requested: diagnostics.requested,
      fetchStale: diagnostics.fetchFailed,
      selectedKey: diagnostics.selectedKey,
      connected: state.connected,
      serviceUnavailable: state.serviceUnavailable,
      vaultStale: state.stale,
      onRefresh: () => loadDiagnostics({ background: false }),
      onSelect: (key) => setConflictSelection(key),
    };
  }

  function conflictItems() {
    return state.diagnostics.report ? state.diagnostics.report.items : [];
  }

  function ensureConflictSelection(report) {
    const items = report ? report.items : [];
    if (!items.some((item) => item.key === state.diagnostics.selectedKey)) {
      state.diagnostics.selectedKey = items.length > 0 ? items[0].key : null;
    }
  }

  function updateConflictAttention(count) {
    const numeric = Math.max(0, Number(count) || 0);
    if (conflictsCount) {
      conflictsCount.hidden = numeric <= 0;
      conflictsCount.textContent = numeric > 999 ? "999+" : String(numeric);
      conflictsCount.setAttribute(
        "aria-label",
        numeric + (numeric === 1 ? " finding" : " findings")
      );
    }
    if (conflictsNav) {
      conflictsNav.setAttribute(
        "aria-label",
        numeric > 0
          ? "Conflicts and diagnostics, " + numeric + (numeric === 1 ? " finding" : " findings")
          : "Conflicts and diagnostics"
      );
      if (isConflictsRoute()) conflictsNav.setAttribute("aria-current", "page");
    }
  }

  function classifyDiagnosticsError(error) {
    if (error instanceof RpcFailure) {
      return {
        kind: "rpc",
        code: error.code,
        message: error.message,
        unavailable: error.code === -32601,
      };
    }
    return {
      kind: "network",
      code: null,
      message: error && error.message ? error.message : "network error",
      unavailable: false,
    };
  }

  function updateConflictChrome() {
    if (!isConflictsRoute() || !Modules.conflicts) return;
    const root = findByClass(view, "exp-conflicts");
    if (!root) return;
    Modules.conflicts.updateStatus(doc, root, conflictOptions());
    syncEngineState();
  }

  function findConflictRow(key) {
    if (key === null || key === undefined) return null;
    const stack = Array.from(view.children || []);
    while (stack.length > 0) {
      const node = stack.pop();
      if (node && typeof node.getAttribute === "function") {
        if (node.getAttribute("data-conflict-key") === key) return node;
      }
      if (node) {
        const children = Array.from(node.children || []);
        for (let index = children.length - 1; index >= 0; index -= 1) {
          stack.push(children[index]);
        }
      }
    }
    return null;
  }

  function focusedConflictKey() {
    const active = doc.activeElement;
    if (!active || typeof active.getAttribute !== "function") return null;
    return active.getAttribute("data-conflict-key");
  }

  function focusConflictRow(key) {
    const row = findConflictRow(key);
    if (row && typeof row.focus === "function") {
      row.focus();
      return true;
    }
    return false;
  }

  function setConflictSelection(key, options) {
    const items = conflictItems();
    if (!items.some((item) => item.key === key)) return;
    state.diagnostics.selectedKey = key;
    if (Modules.conflicts) Modules.conflicts.syncSelection(doc, view, key);
    if (!options || options.focus !== false) focusConflictRow(key);
    syncEngineState();
  }

  function moveConflictTo(index) {
    const items = conflictItems();
    if (items.length === 0) return;
    const bounded = Math.max(0, Math.min(items.length - 1, index));
    setConflictSelection(items[bounded].key, { focus: true });
  }

  function moveConflictBy(delta) {
    const items = conflictItems();
    if (items.length === 0) {
      announce("No findings in this view.");
      return;
    }
    const current = items.findIndex((item) => item.key === state.diagnostics.selectedKey);
    let next;
    if (current < 0) next = delta >= 0 ? 0 : items.length - 1;
    else next = Math.max(0, Math.min(items.length - 1, current + delta));
    setConflictSelection(items[next].key, { focus: true });
  }

  function handleConflictNavigation(commandId, target, config) {
    const args = (config && config.args) || {};
    const count = Math.max(1, Number(args.count || (target && target.count)) || 1);
    const requestedCount = Math.max(0, Number(args.requestedCount) || 0);
    switch (commandId) {
      case "motion.next":
        moveConflictBy(count);
        return { handled: true };
      case "motion.previous":
        moveConflictBy(-count);
        return { handled: true };
      case "motion.first": {
        const items = conflictItems();
        if (items.length > 0) {
          moveConflictTo(
            requestedCount > 0 ? Math.min(requestedCount - 1, items.length - 1) : 0
          );
        }
        return { handled: true };
      }
      case "motion.last": {
        const items = conflictItems();
        if (items.length > 0) {
          moveConflictTo(
            requestedCount > 0 ? Math.min(requestedCount - 1, items.length - 1) : items.length - 1
          );
        }
        return { handled: true };
      }
      case "halfPageDown":
        moveConflictBy(5);
        return { handled: true };
      case "halfPageUp":
        moveConflictBy(-5);
        return { handled: true };
      case "motion.top":
        moveConflictTo(0);
        return { handled: true };
      case "motion.middle":
        moveConflictTo(Math.floor(conflictItems().length / 2));
        return { handled: true };
      case "motion.bottom":
        moveConflictTo(conflictItems().length - 1);
        return { handled: true };
      case "motion.left":
      case "motion.right":
        return { handled: true };
      default:
        return null;
    }
  }

  function renderConflictsRoute() {
    if (!Modules.conflicts) {
      view.replaceChildren(
        element("p", "exp-conflicts-readonly", "Diagnostics module is not available.")
      );
      return;
    }
    const focusedKey = focusedConflictKey();
    const root = Modules.conflicts.render(doc, conflictOptions());
    view.replaceChildren(root);
    view.setAttribute("role", "region");
    view.setAttribute("aria-label", "Conflict centre diagnostics");
    if (viewCount) {
      viewCount.textContent = state.diagnostics.report
        ? String(state.diagnostics.report.count)
        : "";
    }
    ensureConflictSelection(state.diagnostics.report);
    Modules.conflicts.syncSelection(doc, view, state.diagnostics.selectedKey);
    updateConflictAttention(state.diagnostics.report ? state.diagnostics.report.count : 0);
    syncEngineState();
    if (focusedKey) {
      focusConflictRow(focusedKey) || focusConflictRow(state.diagnostics.selectedKey);
    }
  }

  function announceAssertive(message) {
    const region =
      typeof doc.querySelector === "function" ? doc.querySelector("#live-assertive") : null;
    if (region) region.textContent = message || "";
  }

  async function loadDiagnostics(options) {
    const config = options || {};
    const background = Boolean(config.background);
    if (!Modules.conflicts || !isConflictsRoute()) return;
    const requestId = state.diagnostics.requestId + 1;
    state.diagnostics.requestId = requestId;
    const previousError = state.diagnostics.error;
    const previousStale = state.diagnostics.fetchFailed;
    state.diagnostics.loading = true;
    state.diagnostics.requested = true;
    if (!background) {
      renderConflictsRoute();
    } else {
      updateConflictChrome();
    }
    try {
      const raw = await rpc("diagnostics.list");
      if (requestId !== state.diagnostics.requestId) return;
      const report = Modules.conflicts.normalizeReport(raw);
      const changed =
        !state.diagnostics.report ||
        Modules.conflicts.reportSignature(state.diagnostics.report) !==
          Modules.conflicts.reportSignature(report);
      const recovered = previousStale || Boolean(previousError);
      state.diagnostics.report = report;
      state.diagnostics.error = null;
      state.diagnostics.loading = false;
      state.diagnostics.fetchFailed = false;
      ensureConflictSelection(report);
      if (changed || !findByClass(view, "exp-conflicts")) {
        renderConflictsRoute();
      } else {
        updateConflictAttention(report.count);
        updateConflictChrome();
      }
      if (changed || recovered) {
        const noun = report.count === 1 ? "finding" : "findings";
        announce(
          (recovered && !changed ? "Diagnostics refreshed: " : "Diagnostics loaded: ") +
            report.count +
            " " +
            noun +
            "."
        );
      }
    } catch (error) {
      if (requestId !== state.diagnostics.requestId) return;
      state.diagnostics.loading = false;
      const info = classifyDiagnosticsError(error);
      const errorChanged =
        !previousError ||
        previousError.code !== info.code ||
        previousError.message !== info.message;
      state.diagnostics.error = info;
      if (info.kind === "network") {
        state.connected = false;
        setStatus("Disconnected: " + info.message);
        if (state.snapshot) {
          setStale(
            "Showing the last loaded vault data; it may be stale. Reconnect and reload before editing."
          );
        }
      }
      if (state.diagnostics.report) {
        state.diagnostics.fetchFailed = true;
        updateConflictAttention(state.diagnostics.report.count);
        const reportError = !background || errorChanged || !previousStale;
        if (reportError) {
          renderConflictsRoute();
          const message =
            "Diagnostics refresh failed: " + info.message + ". Showing last loaded findings.";
          announce(message);
          announceAssertive(message);
        } else {
          updateConflictChrome();
        }
      } else {
        state.diagnostics.fetchFailed = false;
        updateConflictAttention(0);
        renderConflictsRoute();
        const message = "Diagnostics could not be loaded: " + info.message + ".";
        announce(message);
        announceAssertive(message);
      }
      updateEditPanel();
    }
  }

  function newRetryKey() {
    if (win.crypto && typeof win.crypto.randomUUID === "function") {
      return win.crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    win.crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  async function rpc(method, params) {
    const body = { jsonrpc: "2.0", method, id: state.nextId };
    state.nextId += 1;
    if (params !== undefined) body.params = params;
    const response = await fetch("/api", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${tokenInput.value}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    if (!response.ok) {
      throw new RpcFailure(response.status, `HTTP ${response.status}`);
    }
    const payload = await response.json();
    if (payload.error) {
      throw new RpcFailure(payload.error.code, payload.error.message);
    }
    return payload.result;
  }

  function storage() {
    try {
      return win.localStorage || null;
    } catch (error) {
      return null;
    }
  }

  function sidebarStorageKey(vault) {
    return "exponential.web.sidebar." + encodeURIComponent(String(vault || "default"));
  }

  function loadSidebarPreference(vault) {
    if (!vault) return;
    const key = sidebarStorageKey(vault);
    if (state.sidebarVaultKey === key) return;
    state.sidebarVaultKey = key;
    const store = storage();
    if (!store) return;
    try {
      const raw = store.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && typeof parsed.collapsed === "boolean") {
          state.sidebarCollapsed = parsed.collapsed;
        }
      }
    } catch (error) {
      state.sidebarCollapsed = false;
    }
  }

  function persistSidebarPreference() {
    if (!state.sidebarVaultKey) return;
    const store = storage();
    if (!store) return;
    try {
      store.setItem(
        state.sidebarVaultKey,
        JSON.stringify({ collapsed: Boolean(state.sidebarCollapsed) })
      );
    } catch (error) {
      // Device-local preference persistence is best effort.
    }
  }

  function detectCompactLayout() {
    if (win.matchMedia && typeof win.matchMedia === "function") {
      const query = win.matchMedia("(max-width: 1023px)");
      state.compact = Boolean(query && query.matches);
    } else if (typeof win.innerWidth === "number") {
      state.compact = win.innerWidth < 1024;
    } else {
      state.compact = false;
    }
    return state.compact;
  }

  function applySidebarState() {
    if (!appShell) return;
    detectCompactLayout();
    const drawerVisible = state.compact && state.drawerOpen;
    appShell.setAttribute("data-sidebar", state.compact ? "expanded" : state.sidebarCollapsed ? "collapsed" : "expanded");
    appShell.setAttribute("data-drawer", drawerVisible ? "open" : "closed");
    if (sidebarToggle) {
      sidebarToggle.setAttribute(
        "aria-expanded",
        String(state.compact ? drawerVisible : !state.sidebarCollapsed)
      );
      const label = state.compact
        ? drawerVisible
          ? "Close sidebar"
          : "Open sidebar"
        : state.sidebarCollapsed
          ? "Expand sidebar"
          : "Collapse sidebar";
      sidebarToggle.setAttribute("aria-label", label);
      sidebarToggle.setAttribute("title", label);
    }
    if (drawerScrim) drawerScrim.hidden = !drawerVisible;
  }

  function focusElement(node) {
    if (node && typeof node.focus === "function") node.focus();
  }

  function focusableElements(container) {
    if (!container) return [];
    if (typeof container.querySelectorAll === "function") {
      return Array.from(
        container.querySelectorAll(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
    }
    const found = [];
    const visit = (node) => {
      if (!node || typeof node !== "object") return;
      const tag = String(node.tagName || "").toLowerCase();
      if (
        ["a", "button", "input", "select", "textarea"].includes(tag) &&
        !node.disabled &&
        !node.hidden
      ) {
        found.push(node);
      }
      for (const child of node.children || []) visit(child);
    };
    visit(container);
    return found;
  }

  function openDrawer() {
    if (!state.compact || state.drawerOpen) return;
    state.drawerOpener =
      doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : sidebarToggle;
    state.drawerOpen = true;
    applySidebarState();
    const focusables = focusableElements(sidebar);
    focusElement(focusables[0] || sidebarToggle);
  }

  function closeDrawer(restoreFocus) {
    if (!state.drawerOpen) return;
    const opener = state.drawerOpener || sidebarToggle;
    state.drawerOpen = false;
    state.drawerOpener = null;
    applySidebarState();
    if (restoreFocus !== false) focusElement(opener);
  }

  function trapDrawerFocus(event) {
    if (!state.compact || !state.drawerOpen || !sidebar) return;
    if (event.key === "Escape") {
      if (typeof event.preventDefault === "function") event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      closeDrawer(true);
      return;
    }
    if (event.key !== "Tab") return;
    const items = focusableElements(sidebar);
    if (items.length === 0) {
      if (typeof event.preventDefault === "function") event.preventDefault();
      focusElement(sidebarToggle);
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && doc.activeElement === first) {
      if (typeof event.preventDefault === "function") event.preventDefault();
      focusElement(last);
    } else if (!event.shiftKey && doc.activeElement === last) {
      if (typeof event.preventDefault === "function") event.preventDefault();
      focusElement(first);
    } else if (!items.includes(doc.activeElement)) {
      if (typeof event.preventDefault === "function") event.preventDefault();
      focusElement(event.shiftKey ? last : first);
    }
  }

  function exportSource() {
    if (isConflictsRoute()) {
      return { active: null, displayed: [], nodes: [], scope: "view" };
    }
    const active = activeViewEntry();
    if (!Modules.exportModule || !state.snapshot || !active) {
      return { active: active || null, displayed: [], nodes: [], scope: "view" };
    }
    const source = Modules.exportModule.nodesForDisplayedView(
      state.snapshot,
      active.id,
      state.selectedKeys,
      itemId
    );
    return { active, ...source };
  }

  function requestExportConfirmation(message) {
    if (confirmExport) {
      try {
        return { confirmed: Boolean(confirmExport(message)), unavailable: false };
      } catch (error) {
        return { confirmed: false, unavailable: true };
      }
    }
    if (win && typeof win.confirm === "function") {
      try {
        return { confirmed: Boolean(win.confirm(message)), unavailable: false };
      } catch (error) {
        return { confirmed: false, unavailable: true };
      }
    }
    return { confirmed: false, unavailable: true };
  }

  function updateExportControls() {
    const source = exportSource();
    let reason = "";
    if (isConflictsRoute()) reason = "Exports are not available in the read-only conflicts view";
    else if (!Modules.exportModule) reason = "Export module is not available";
    else if (!state.snapshot) reason = "Connect to the vault before exporting";
    else if (!source.active) reason = "No view is loaded to export";
    else if (source.displayed.length === 0) reason = "No items in this view to export";
    else if (source.nodes.length === 0) reason = "No selected items match this view to export";
    const enabled = !reason && source.nodes.length > 0;
    const title = reason || "Export view or selected items; exports leave the protected vault";
    for (const button of [exportCsvButton, exportMarkdownButton]) {
      if (!button) continue;
      button.disabled = !enabled;
      button.setAttribute("title", title);
    }
  }

  function updateShellControls() {
    if (connectionGate) {
      connectionGate.hidden = Boolean(state.snapshot) || state.serviceUnavailable;
    }
    if (newTaskButton) {
      newTaskButton.disabled = true;
      let reason = "Task composer is not available in this preview yet";
      if (isConflictsRoute()) {
        reason = "Conflicts view is read-only";
      } else if (state.serviceUnavailable) {
        reason = "Local service unavailable; start the service and retry";
      } else if (!state.snapshot) {
        reason = "Connect to the vault before creating tasks";
      } else if (!state.snapshot.editing) {
        reason = "Vault is read-only; creating tasks is disabled";
      } else if (state.stale) {
        reason = "Reload the stale view before editing";
      } else if (!state.connected) {
        reason = "Reconnect and reload before editing";
      }
      newTaskButton.setAttribute("title", reason);
      if (newTaskReason) newTaskReason.textContent = reason;
    }
    updateExportControls();
  }

  function renderConnectionChrome() {
    if (statusLine) {
      statusLine.textContent = state.serviceUnavailable
        ? "Local service unavailable"
        : state.statusText;
    }
    const connectionState = state.serviceUnavailable ? "offline" : state.connectionState;
    if (connectionPill) connectionPill.setAttribute("data-state", connectionState);
    if (appShell) appShell.setAttribute("data-connection", connectionState);
    updateShellControls();
    updateConflictChrome();
  }

  function setStatus(text) {
    state.statusText = text;
    const lower = text.toLowerCase();
    state.connectionState =
      lower.startsWith("disconnected") || lower.startsWith("offline")
        ? "offline"
        : lower.startsWith("connecting") || lower.startsWith("reloading") || lower.startsWith("reconnecting")
          ? "connecting"
          : state.stale
            ? "stale"
            : state.connected
              ? "connected"
              : "connecting";
    renderConnectionChrome();
  }

  function setStale(message) {
    state.stale = Boolean(message);
    staleLine.textContent = message || "";
    staleLine.hidden = !message;
    staleLine.className = "exp-banner exp-banner-warning";
    staleLine.setAttribute("data-kind", "stale");
    staleLine.setAttribute("role", "alert");
    staleLine.setAttribute("tabindex", "-1");
    state.connectionState = message
      ? "stale"
      : state.connected
        ? "connected"
        : "connecting";
    if (message && state.snapshot) reloadButton.disabled = false;
    renderConnectionChrome();
    updateEditPanel();
    syncEngineState();
  }

  function setServiceUnavailable(unavailable) {
    const next = Boolean(unavailable);
    if (state.serviceUnavailable === next) return;
    state.serviceUnavailable = next;
    renderConnectionChrome();
  }

  function handlePwaServiceState(event) {
    const detail = event && event.detail;
    if (detail && typeof detail.available === "boolean") {
      setServiceUnavailable(!detail.available);
    }
  }

  function renderCommands(commands) {
    commandsList.replaceChildren();
    for (const command of commands) {
      commandsList.append(element("li", "", command));
    }
  }

  function focusSelectedTab() {
    const selected = Array.from(tabs.children || []).find(
      (node) => node.getAttribute && node.getAttribute("aria-selected") === "true"
    );
    focusElement(selected);
  }

  function renderTabs() {
    tabs.replaceChildren();
    if (isConflictsRoute()) return;
    if (!state.snapshot) return;
    const views = state.snapshot.views;
    for (let index = 0; index < views.length; index += 1) {
      const entry = views[index];
      const selected = entry.id === state.activeView;
      const button = element("button", "tab exp-tab", entry.label);
      button.type = "button";
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", String(selected));
      button.setAttribute("aria-controls", "view");
      button.setAttribute("tabindex", selected ? "0" : "-1");
      button.addEventListener("click", () =>
        dispatchPointerCommand(
          "view.select",
          {
            kind: "view",
            viewId: entry.id,
            ids: [],
            count: 1,
          },
          { viewId: entry.id }
        )
      );
      button.addEventListener("keydown", (event) => {
        let nextIndex = null;
        if (event.key === "ArrowRight" || event.key === "ArrowDown") {
          nextIndex = (index + 1) % views.length;
        } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
          nextIndex = (index - 1 + views.length) % views.length;
        } else if (event.key === "Home") {
          nextIndex = 0;
        } else if (event.key === "End") {
          nextIndex = views.length - 1;
        }
        if (nextIndex === null) return;
        if (typeof event.preventDefault === "function") event.preventDefault();
        if (typeof event.stopPropagation === "function") event.stopPropagation();
        const nextView = views[nextIndex].id;
        dispatchPointerCommand(
          "view.select",
          { kind: "view", viewId: nextView, ids: [], count: 1 },
          { viewId: nextView }
        );
        focusSelectedTab();
      });
      tabs.append(button);
    }
  }

  function metadataText(node) {
    const parts = [];
    if (node.keyword) {
      parts.push(node.keyword);
    } else if (node.kind) {
      parts.push(node.kind);
    }
    if (node.exp_key) parts.push(node.exp_key);
    if (node.priority) parts.push(`priority ${node.priority}`);
    if (node.scheduled) parts.push(`scheduled ${node.scheduled}`);
    if (node.deadline) parts.push(`deadline ${node.deadline}`);
    if (node.tags.length > 0) parts.push(node.tags.map((tag) => `#${tag}`).join(" "));
    if (node.path) parts.push(`${node.path}:${node.line}`);
    return parts.join(" · ");
  }

  function selectNode(node) {
    const key = nodeKey(node);
    dispatchPointerCommand(
      "selection.activate",
      {
        kind: "nodes",
        ids: [itemId(node)],
        activeId: itemId(node),
        nodeKey: key,
        viewId: state.activeView,
        surface: activeViewEntry() ? activeViewEntry().layout : null,
        layout: activeViewEntry() ? activeViewEntry().layout : null,
        selectedIds: state.selectedKeys.slice(),
        count: 1,
      },
      { nodeKey: key }
    );
  }

  function taskModel(node, selected) {
    return {
      id: node.id,
      key: node.exp_key,
      title: node.title || node.path || "",
      keyword: node.keyword || node.kind || "",
      isTerminal: Boolean(node.is_terminal),
      priority: node.priority,
      tags: Array.isArray(node.tags) ? node.tags : [],
      project: node.epic || "",
      deadline: node.deadline || "",
      scheduled: node.scheduled || "",
      energy: node.energy || "",
      blocked: Boolean(node.blocked),
      selected: Boolean(selected),
      rowState: selected ? "peek-current" : "rest",
    };
  }

  function findByClass(node, className) {
    if (!node || typeof node !== "object") return null;
    if (
      node.classList &&
      typeof node.classList.contains === "function" &&
      node.classList.contains(className)
    ) {
      return node;
    }
    for (const child of Array.from(node.children || [])) {
      const found = findByClass(child, className);
      if (found) return found;
    }
    return null;
  }

  function renderNode(node, layout) {
    const key = nodeKey(node);
    const selected =
      key === state.selectedKey || state.selectedKeys.includes(itemId(node));
    const row = ExpDom.taskRow(
      doc,
      taskModel(node, selected),
      {
        legacyPressed: true,
        rowId: `exp-node-${key.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
        onOpen: () => selectNode(node),
        onToggleSelect: () => selectNode(node),
      }
    );
    if (layout === "outline") {
      const level = Math.min(Math.max(node.level, 1), 6);
      row.classList.add(`level-${level}`);
    }
    row.setAttribute("title", metadataText(node));
    const openButton = findByClass(row, "node");
    if (openButton) {
      state.nodeButtons.set(key, openButton);
      if (state.selectedKeys.includes(itemId(node))) {
        openButton.setAttribute("aria-selected", "true");
      }
    }
    return row;
  }

  function renderSection(section, layout, activeLabel) {
    const nodes = [];
    for (const index of section.items) {
      const node = state.snapshot.nodes[index];
      if (node) nodes.push(node);
    }
    if (layout === "board") {
      return ExpDom.boardColumn(
        doc,
        {
          label: section.label === null || section.label === undefined ? "Tasks" : section.label,
          count: nodes.length,
          emptyText: "No tasks",
          renderItem: (model, itemIndex) => {
            const node = nodes[itemIndex] || nodes[0];
            const card = ExpDom.boardCard(doc, model, {
              onOpen: node ? () => selectNode(node) : undefined,
              onToggleSelect: node ? () => selectNode(node) : undefined,
            });
            if (node) {
              const cardButton = findByClass(card, "exp-board-card");
              if (cardButton) state.nodeButtons.set(nodeKey(node), cardButton);
            }
            return card;
          },
          items: nodes.map((node) =>
            taskModel(
              node,
              nodeKey(node) === state.selectedKey || state.selectedKeys.includes(itemId(node))
            )
          ),
        }
      );
    }
    const wrapper = element("section", "exp-group");
    if (section.label !== null && section.label !== undefined) {
      wrapper.append(
        ExpDom.groupHeader(doc, { label: section.label, count: nodes.length })
      );
    }
    const list = element("div", "nodes exp-group-list");
    list.setAttribute("role", "list");
    if (section.label !== null && section.label !== undefined) {
      list.setAttribute("aria-label", String(section.label));
    } else if (activeLabel) {
      list.setAttribute("aria-label", String(activeLabel));
    }
    for (const node of nodes) list.append(renderNode(node, layout));
    wrapper.append(list);
    return wrapper;
  }

  function renderView() {
    state.nodeButtons = new Map();
    updateExportControls();
    if (isConflictsRoute()) {
      viewTitle.textContent = "Conflicts";
      viewQuery.textContent =
        "Read-only diagnostics from diagnostics.list. No write commands are available.";
      renderConflictsRoute();
      return;
    }
    view.replaceChildren();
    if (!state.snapshot) {
      viewTitle.textContent = "";
      viewQuery.textContent = "";
      syncEngineState();
      return;
    }
    const active =
      state.snapshot.views.find((entry) => entry.id === state.activeView) ||
      state.snapshot.views[0];
    if (!active) {
      viewTitle.textContent = "No views";
      viewQuery.textContent = "";
      syncEngineState();
      return;
    }
    state.activeView = active.id;
    updateExportControls();
    viewTitle.textContent = active.label;
    viewQuery.textContent = `Query: ${active.query}`;
    const totalItems = active.sections.reduce(
      (total, section) => total + (Array.isArray(section.items) ? section.items.length : 0),
      0
    );
    if (active.sections.length === 0 || (active.layout !== "board" && totalItems === 0)) {
      view.setAttribute("role", "region");
      view.append(
        ExpDom.emptyState(doc, {
          title: "No matching items.",
          body: "No tasks match the current view or filter.",
          actionLabel: null,
        })
      );
      syncEngineState();
      return;
    }
    if (active.layout === "board") {
      view.setAttribute("role", "region");
      const board = element("div", "board exp-board");
      board.setAttribute("aria-label", active.label);
      for (const section of active.sections) {
        board.append(renderSection(section, active.layout, active.label));
      }
      view.append(board);
      syncEngineState();
      return;
    }
    view.setAttribute("role", "region");
    for (const section of active.sections) {
      view.append(renderSection(section, active.layout, active.label));
    }
    syncEngineState();
  }

  function updateEditPanel() {
    if (isConflictsRoute()) {
      editPanel.hidden = true;
      editTitle.disabled = true;
      saveButton.disabled = true;
      syncEngineState();
      return;
    }
    const node = selectedNode();
    const canEdit =
      Boolean(node) &&
      Boolean(state.snapshot) &&
      state.snapshot.editing &&
      Boolean(node.id) &&
      Boolean(state.retryScope);
    if (!canEdit) {
      editPanel.hidden = true;
      editTitle.disabled = true;
      saveButton.disabled = true;
      syncEngineState();
      return;
    }
    editPanel.hidden = false;
    selectionLabel.textContent = `${node.title || "(untitled)"} — ${node.path}:${node.line}`;
    const disabled = !state.connected || state.stale || state.saving;
    editTitle.disabled = disabled;
    saveButton.disabled = disabled;
    if (!state.connected) {
      editStatus.textContent = "Disconnected; reconnect and reload before saving.";
    } else if (state.stale) {
      editStatus.textContent = "Reload the current vault before saving; this view is stale.";
    } else if (state.saving) {
      editStatus.textContent = "Saving…";
    } else {
      editStatus.textContent =
        "Saves through node.edit_title with the file revision from this snapshot; stale revisions are refused.";
    }
    if (state.editNotice) editStatus.textContent = state.editNotice;
    syncEngineState();
  }

  async function fetchRetryScope() {
    if (!state.snapshot || !state.snapshot.editing) {
      state.retryScope = null;
      return;
    }
    try {
      const result = await rpc("mutations.retry_scope");
      state.retryScope = result.retry_scope;
    } catch (error) {
      state.retryScope = null;
    }
  }

  function applySnapshot(snapshot) {
    state.snapshot = snapshot;
    state.editNotice = "";
    if (!snapshot.views.some((entry) => entry.id === state.activeView)) {
      state.activeView = snapshot.views.length > 0 ? snapshot.views[0].id : null;
    }
    if (state.selectedKey !== null && !selectedNode()) {
      state.selectedKey = null;
      editTitle.value = "";
    }
    const node = selectedNode();
    if (node) editTitle.value = node.title;
    vaultLabel.textContent = `Vault: ${snapshot.vault} · today ${snapshot.today}${
      snapshot.editing ? "" : " · read-only"
    }`;
    reloadButton.disabled = false;
    loadSidebarPreference(snapshot.vault);
    applySidebarState();
    updateShellControls();
    renderTabs();
    renderView();
    updateEditPanel();
  }

  async function refreshSnapshot() {
    const snapshot = await rpc("vault.snapshot", { today: localIsoDate() });
    state.connected = true;
    if (isConflictsRoute()) {
      state.diagnostics.loading = true;
      state.diagnostics.requested = true;
    }
    applySnapshot(snapshot);
    await fetchRetryScope();
    setStale(null);
    if (isConflictsRoute()) {
      await loadDiagnostics({ background: false });
      if (state.connected) setStatus("Connected");
    } else {
      setStatus("Connected");
    }
    updateEditPanel();
  }

  async function connectToVault() {
    state.attempted = true;
    connectButton.disabled = true;
    reloadButton.disabled = true;
    if (state.snapshot) {
      setStatus("Reconnecting…");
    } else {
      setStatus("Connecting…");
    }
    try {
      await rpc("system.ping");
      const commandReport = await rpc("system.commands");
      const reportedCommands = Array.isArray(commandReport.commands) ? commandReport.commands : [];
      state.domainParity = Modules.commands.verifyDomainParity(reportedCommands);
      renderCommands(reportedCommands);
      await refreshSnapshot();
    } catch (error) {
      state.connected = false;
      setStatus(`Disconnected: ${error.message}`);
      if (state.snapshot) {
        setStale("Showing the last loaded vault data; it may be stale. Use Reload to retry.");
      }
      updateEditPanel();
    } finally {
      connectButton.disabled = false;
      reloadButton.disabled = !state.snapshot;
    }
  }

  async function reloadVault() {
    if (!state.snapshot) return;
    reloadButton.disabled = true;
    setStatus("Reloading…");
    try {
      await rpc("system.ping");
      await refreshSnapshot();
    } catch (error) {
      state.connected = false;
      setStatus(`Disconnected: ${error.message}`);
      setStale("Reload failed; showing the last loaded vault data. It may be stale. Use Reload to retry.");
      updateEditPanel();
    } finally {
      reloadButton.disabled = !state.snapshot;
    }
  }

  async function saveTitle() {
    if (!state.snapshot || !state.connected || state.stale || state.saving) return;
    const node = selectedNode();
    if (!node || !node.id) return;
    if (!state.retryScope) {
      state.editNotice = "Title editing is unavailable: the service did not provide a retry scope.";
      updateEditPanel();
      return;
    }
    const title = editTitle.value;
    if (!title.trim()) {
      state.editNotice = "Title must not be blank.";
      updateEditPanel();
      return;
    }
    const revision = fileRevision(node.path);
    if (!revision) {
      state.editNotice = "Cannot find the file revision for this node.";
      updateEditPanel();
      return;
    }
    state.saving = true;
    state.editNotice = "";
    updateEditPanel();
    let result;
    try {
      result = await rpc("node.edit_title", {
        retry_scope: state.retryScope,
        retry_key: newRetryKey(),
        id: node.id,
        expected_revision: revision,
        title,
        actor_label: "browser-preview",
      });
    } catch (error) {
      state.saving = false;
      if (error instanceof RpcFailure) {
        if (error.code === -32003) {
          setStale(
            "Stale edit conflict: the file changed on disk or the target is no longer unique. The save was refused; reload before editing again."
          );
          state.editNotice = "Save refused by a stale edit conflict; reload before editing again.";
          setStatus("Connected — stale edit conflict");
        } else if (error.code === -32004) {
          setStale(
            "Retry conflict: this retry key cannot be reused for this request. Reload before starting a new edit."
          );
          state.editNotice = "Save refused by a retry conflict; reload before starting a new edit.";
          setStatus("Connected — retry conflict");
        } else if (error.code === -32007) {
          setStale(
            "Save outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly."
          );
          state.editNotice = "Save outcome uncertain; reload and inspect before retrying.";
          setStatus("Connected — uncertain save");
        } else {
          state.editNotice = `Save refused: ${error.message}`;
        }
      } else {
        state.connected = false;
        setStale(
          "Disconnected during save; the outcome is uncertain. Reconnect and reload before retrying."
        );
        state.editNotice = "Save outcome uncertain after disconnect; reconnect and reload.";
        setStatus("Disconnected: network error");
      }
      updateEditPanel();
      return;
    }
    state.saving = false;
    try {
      await refreshSnapshot();
      state.localDrafts.delete(itemId(node));
      state.editNotice = result.changed
        ? "Saved and reloaded current vault."
        : "No change; reloaded current vault.";
      updateEditPanel();
      if (engine && engine.topLayer() && engine.topLayer().kind === "editor") {
        engine.closeLayer({ restoreFocus: true });
      }
    } catch (error) {
      state.connected = false;
      setStatus(`Disconnected: ${error.message}`);
      setStale("Save completed, but reloading the vault failed. Reconnect and reload before editing.");
      state.editNotice = "Save completed, but reloading failed; reconnect and reload.";
      updateEditPanel();
    }
  }

  async function checkConnection() {
    if (state.checking || !state.attempted || !tokenInput.value.trim()) return;
    state.checking = true;
    try {
      if (!state.connected) {
        await rpc("system.ping");
        state.connected = true;
        if (state.snapshot) {
          setStatus("Connected — reload required");
          updateEditPanel();
        } else {
          setStatus("Connected — press Connect");
        }
        return;
      }
      if (!state.snapshot || state.stale) return;
      const result = await rpc("vault.snapshot", {
        known_revision: state.snapshot.snapshot_revision,
        today: localIsoDate(),
      });
      if (result.unchanged) {
        if (isConflictsRoute()) {
          await loadDiagnostics({ background: true });
          if (state.connected) setStatus("Connected");
        } else {
          setStatus("Connected");
        }
        return;
      }
      state.editNotice = "";
      setStale(
        "The vault state or local date changed. Reload to show current data; the views below may be stale."
      );
      setStatus("Connected — vault changed");
    } catch (error) {
      state.connected = false;
      setStatus(`Disconnected: ${error.message}`);
      if (state.snapshot) {
        setStale(
          "Showing the last loaded vault data; it may be stale. Reconnect and reload before editing."
        );
      }
      updateEditPanel();
    } finally {
      state.checking = false;
    }
  }

  function commandCapabilities() {
    const conflictsRoute = isConflictsRoute();
    return {
      palette: true,
      help: true,
      commandLine: true,
      reload: true,
      editing: !conflictsRoute,
      navigation: true,
      selection: !conflictsRoute,
      layout: !conflictsRoute,
      visual: !conflictsRoute,
      undo: !conflictsRoute,
      redo: !conflictsRoute,
      search: false,
      filter: false,
      display: false,
      saveView: false,
      quickOpen: false,
      goRoutes: false,
      create: false,
      template: false,
      settings: false,
      workflow: false,
      complete: false,
      priority: false,
      dates: false,
      reminders: false,
      tags: false,
      effort: false,
      links: false,
      relate: false,
      move: false,
      rank: false,
      delete: false,
      archive: false,
      triage: false,
      inbox: false,
      fold: false,
      bodyEdit: false,
      peek: false,
      detail: false,
      exportCsv: !conflictsRoute && Boolean(Modules.exportModule),
      exportMarkdown: !conflictsRoute && Boolean(Modules.exportModule),
    };
  }

  function activeViewEntry() {
    if (!state.snapshot) return null;
    return (
      state.snapshot.views.find((entry) => entry.id === state.activeView) ||
      state.snapshot.views[0] ||
      null
    );
  }

  function visibleEntries() {
    const active = activeViewEntry();
    if (!active || !state.snapshot) return [];
    const result = [];
    for (const section of active.sections || []) {
      for (const index of section.items || []) {
        const node = state.snapshot.nodes[index];
        if (!node) continue;
        result.push({ key: nodeKey(node), id: itemId(node), node });
      }
    }
    return result;
  }

  function syncEngineState() {
    if (!engine) return;
    if (isConflictsRoute()) {
      const items = conflictItems();
      const ids = items.map((item) => item.key);
      const activeKey =
        state.diagnostics.selectedKey && ids.includes(state.diagnostics.selectedKey)
          ? state.diagnostics.selectedKey
          : ids.length > 0
            ? ids[0]
            : null;
      state.diagnostics.selectedKey = activeKey;
      engine.setEnv({
        connected: state.connected,
        stale: state.stale,
        readOnly: true,
        conflict: false,
        capabilities: commandCapabilities(),
        hasView: ids.length > 0,
        undoAvailable: false,
        redoAvailable: false,
        viewDirty: false,
        filterOpen: false,
        frozenTargets: false,
      });
      engine.setView({
        viewId: "conflicts",
        layout: "list",
        surface: "conflicts",
        ids,
        activeId: activeKey,
        selectedIds: [],
        anchorId: null,
        taskFocused: false,
        targetKind: null,
        hasView: ids.length > 0,
      });
      return;
    }
    const active = activeViewEntry();
    const entries = visibleEntries();
    const visibleIds = entries.map((entry) => entry.id);
    const selected = state.selectedKeys.filter((id) => visibleIds.includes(id));
    state.selectedKeys = selected;
    if (state.anchorKey && !visibleIds.includes(state.anchorKey)) {
      state.anchorKey = selected.length > 0 ? selected[0] : null;
    }
    const node = selectedNode();
    const activeId = node ? itemId(node) : null;
    const top = engine.topLayer();
    const overlaySurface =
      top && (top.kind === "detail" || top.kind === "peek") ? top.kind : null;
    let surface = active && state.snapshot ? active.layout : "list";
    if (overlaySurface) surface = overlaySurface;
    if (surface === "backlog") surface = "list";
    const taskFocused =
      Boolean(overlaySurface) ||
      Boolean(active && active.layout === "board" && node);
    const targetKind =
      active && (active.id === "triage" || active.id === "inbox")
        ? "triage"
        : active && (active.id === "notifications" || active.id === "inbox-notifications")
          ? "inbox"
          : null;
    engine.setEnv({
      connected: state.connected,
      stale: state.stale,
      readOnly: state.snapshot ? !state.snapshot.editing : true,
      conflict: state.stale,
      capabilities: commandCapabilities(),
      hasView: Boolean(active && state.snapshot),
      undoAvailable: false,
      redoAvailable: false,
      viewDirty: false,
      filterOpen: false,
      frozenTargets: false,
    });
    engine.setView({
      viewId: active && state.snapshot ? active.id : null,
      layout: active ? active.layout : "list",
      surface,
      ids: visibleIds,
      activeId,
      selectedIds: selected.slice(),
      anchorId: state.anchorKey,
      taskFocused,
      targetKind,
      hasView: Boolean(active && state.snapshot),
    });
  }

  function announce(message) {
    if (!message) return;
    if (announcer) announcer.textContent = message;
  }

  function updateModeIndicator(label) {
    if (modeIndicator && label) modeIndicator.textContent = label;
  }

  function focusNodeByKey(key) {
    const button = state.nodeButtons.get(key);
    if (button && typeof button.focus === "function") {
      button.focus();
      return true;
    }
    return false;
  }

  function restoreDomFocus(locator) {
    if (!locator) return false;
    if (locator.fieldId === "edit-title" && editTitle) {
      if (editTitle.disabled) return false;
      if (typeof editTitle.focus === "function") {
        editTitle.focus();
        return true;
      }
      return false;
    }
    const entries = visibleEntries();
    if (locator.itemId) {
      const entry = entries.find((item) => item.id === locator.itemId);
      if (!entry) return false;
      state.selectedKey = entry.key;
      editTitle.value = entry.node.title;
      renderView();
      updateEditPanel();
      focusNodeByKey(entry.key);
      return true;
    }
    if (locator.fallback) {
      if (["first", "next", "previous"].includes(locator.fallback) && entries.length > 0) {
        const entry = locator.fallback === "previous" ? entries[entries.length - 1] : entries[0];
        state.selectedKey = entry.key;
        editTitle.value = entry.node.title;
        renderView();
        updateEditPanel();
        focusNodeByKey(entry.key);
        return true;
      }
      if (locator.fallback === "heading" && viewTitle) {
        if (typeof viewTitle.focus === "function") {
          if (typeof viewTitle.getAttribute === "function" && viewTitle.getAttribute("tabindex") === null) {
            viewTitle.setAttribute("tabindex", "-1");
          }
          viewTitle.focus();
          return true;
        }
      }
      if (locator.fallback === "primaryAction" && connectButton) {
        if (typeof connectButton.focus === "function") {
          connectButton.focus();
          return true;
        }
      }
    }
    return false;
  }

  function focusActiveOrView() {
    const entries = visibleEntries();
    const node = selectedNode();
    if (node) {
      const key = nodeKey(node);
      if (entries.some((entry) => entry.key === key) && focusNodeByKey(key)) return true;
    }
    const fallback =
      entries.find((entry) => state.selectedKey && entry.key === state.selectedKey) ||
      entries[0] ||
      null;
    if (fallback && focusNodeByKey(fallback.key)) return true;
    if (viewTitle && typeof viewTitle.focus === "function") {
      if (
        typeof viewTitle.getAttribute === "function" &&
        viewTitle.getAttribute("tabindex") === null
      ) {
        viewTitle.setAttribute("tabindex", "-1");
      }
      viewTitle.focus();
      return true;
    }
    return false;
  }

  function backgroundElements() {
    return [
      tokenInput,
      connectButton,
      reloadButton,
      statusLine,
      staleLine,
      vaultLabel,
      tabs,
      viewTitle,
      viewQuery,
      view,
      editPanel,
      editTitle,
      saveButton,
      selectionLabel,
      editStatus,
      commandsList,
      topbar,
      connectionGate,
      connectionPill,
      sidebar,
      sidebarToggle,
      newTaskButton,
      newTaskReason,
      drawerScrim,
      workspace,
      skipLink,
    ].filter(Boolean);
  }

  function setElementInert(element, inert) {
    if (!element) return;
    if (inert) {
      if (typeof element.setAttribute === "function") {
        element.setAttribute("inert", "");
        element.setAttribute("aria-hidden", "true");
      }
      element.inert = true;
    } else {
      if (typeof element.removeAttribute === "function") {
        element.removeAttribute("inert");
        element.removeAttribute("aria-hidden");
      } else if (element.attributes && typeof element.attributes.delete === "function") {
        element.attributes.delete("inert");
        element.attributes.delete("aria-hidden");
      }
      element.inert = false;
    }
  }

  function setBackgroundInert(activeLayerKind) {
    const inert = Boolean(activeLayerKind);
    for (const element of backgroundElements()) setElementInert(element, inert);
  }

  function syncBackgroundInert() {
    const paletteOpen = Boolean(paletteModel && paletteModel.getState().open);
    const helpOpen = Boolean(helpLayer && !helpLayer.hidden);
    if (paletteOpen) setBackgroundInert("palette");
    else if (helpOpen) setBackgroundInert("help");
    else setBackgroundInert(null);
  }

  function paletteFocusables() {
    return [paletteInput, paletteFooter, paletteClose].filter(Boolean);
  }

  function helpFocusables() {
    return [helpSearch, helpClose].filter(Boolean);
  }

  function cycleFocusWithin(controls, reverse) {
    if (!controls || controls.length === 0) return null;
    const current = controls.indexOf(doc.activeElement);
    let nextIndex;
    if (current < 0) {
      nextIndex = reverse ? controls.length - 1 : 0;
    } else {
      nextIndex = (current + (reverse ? -1 : 1) + controls.length) % controls.length;
    }
    const next = controls[nextIndex];
    if (next && typeof next.focus === "function") next.focus();
    return next;
  }

  function isOverlayControlActive(active, controls) {
    if (!active) return false;
    if (controls.includes(active)) return true;
    for (const control of controls) {
      if (!control) continue;
      if (typeof control.contains === "function" && control.contains(active)) return true;
    }
    return false;
  }

  function activeOverlayHidden(active) {
    if (!active) return true;
    if (doc.body && active === doc.body) return true;
    if (
      paletteLayer &&
      paletteLayer.hidden &&
      isOverlayControlActive(active, [paletteInput, paletteFooter, paletteClose])
    ) {
      return true;
    }
    if (
      helpLayer &&
      helpLayer.hidden &&
      isOverlayControlActive(active, [helpSearch, helpClose])
    ) {
      return true;
    }
    return false;
  }

  function activeElementIsLive() {
    const active = doc.activeElement;
    if (!active) return false;
    if (doc.body && active === doc.body) return false;
    if (!paletteLayer || paletteLayer.hidden) {
      if (active === paletteInput || active === paletteFooter || active === paletteClose) {
        return false;
      }
    }
    if (!helpLayer || helpLayer.hidden) {
      if (active === helpSearch || active === helpClose) return false;
    }
    if (
      active === editTitle ||
      active === helpSearch ||
      active === helpClose ||
      active === paletteInput ||
      active === paletteFooter ||
      active === paletteClose ||
      active === tokenInput ||
      active === connectButton ||
      active === reloadButton ||
      active === saveButton ||
      active === viewTitle ||
      active === view
    ) {
      return true;
    }
    for (const button of state.nodeButtons.values()) {
      if (button === active) return true;
    }
    for (const button of tabs.children || []) {
      if (button === active) return true;
    }
    return false;
  }

  function ensureFocusAfterOverlayCommand(opener) {
    const active = doc.activeElement;
    if (!activeOverlayHidden(active) && activeElementIsLive()) return false;
    if (opener && restoreDomFocus(opener)) {
      if (activeElementIsLive()) return true;
    }
    return focusActiveOrView();
  }

  function closePaletteLayer(options) {
    const config = options || {};
    if (paletteModel) paletteModel.close(config.reason || "close");
    renderPalette();
    syncBackgroundInert();
    if (engine && engine.topLayer() && engine.topLayer().kind === "palette") {
      return engine.closeLayer({ restoreFocus: config.restoreFocus !== false });
    }
    return null;
  }

  function currentReturnTarget() {
    const node = selectedNode();
    const active = activeViewEntry();
    return {
      surface: active ? active.layout : "view",
      viewId: active ? active.id : null,
      itemId: node ? itemId(node) : null,
      triggerId: null,
      fieldId: null,
      fallbackOrder: ["next", "previous", "first", "heading", "primaryAction"],
    };
  }

  function editTitleTarget() {
    const node = selectedNode();
    const active = activeViewEntry();
    if (!node) {
      return {
        kind: "nodes",
        ids: [],
        activeId: null,
        selectedIds: [],
        viewId: active ? active.id : null,
        surface: active ? active.layout : null,
        layout: active ? active.layout : null,
        count: 1,
      };
    }
    const id = itemId(node);
    return {
      kind: "nodes",
      ids: [id],
      activeId: id,
      selectedIds: state.selectedKeys.slice(),
      viewId: active ? active.id : null,
      surface: active ? active.layout : null,
      layout: active ? active.layout : null,
      count: 1,
    };
  }

  function dispatchPointerCommand(commandId, target, args) {
    if (!engine) return undefined;
    const invocation = engine.invoke(commandId, {
      source: "pointer",
      target: target || engine.targetFor(commandId, 1),
      args: args || {},
    });
    return invocation.result;
  }

  function currentIndex() {
    const node = selectedNode();
    if (!node) return -1;
    const id = itemId(node);
    return visibleEntries().findIndex((entry) => entry.id === id);
  }

  function setActiveEntry(entry, options) {
    if (!entry) return;
    state.selectedKey = entry.key;
    state.editNotice = "";
    editTitle.value = entry.node.title;
    renderView();
    updateEditPanel();
    if (!options || options.focus !== false) focusNodeByKey(entry.key);
  }

  function moveActiveBy(delta) {
    const entries = visibleEntries();
    if (entries.length === 0) {
      announce("No items in this view.");
      return;
    }
    const index = currentIndex();
    let next;
    if (index < 0) {
      next = delta >= 0 ? 0 : entries.length - 1;
    } else {
      next = Math.max(0, Math.min(entries.length - 1, index + delta));
    }
    setActiveEntry(entries[next]);
  }

  function selectRange(anchorId, activeId) {
    const entries = visibleEntries();
    const anchorIndex = entries.findIndex((entry) => entry.id === anchorId);
    const activeIndex = entries.findIndex((entry) => entry.id === activeId);
    if (anchorIndex < 0 || activeIndex < 0) return false;
    const start = Math.min(anchorIndex, activeIndex);
    const end = Math.max(anchorIndex, activeIndex);
    state.selectedKeys = entries.slice(start, end + 1).map((entry) => entry.id);
    return true;
  }

  function boardColumns() {
    const active = activeViewEntry();
    if (!active || !state.snapshot) return [];
    return (active.sections || []).map((section) =>
      (section.items || [])
        .map((index) => state.snapshot.nodes[index])
        .filter(Boolean)
        .map((node) => ({ key: nodeKey(node), id: itemId(node), node }))
    );
  }

  function moveBoardHorizontal(delta) {
    const columns = boardColumns();
    const nonEmpty = columns.map((column, index) => ({ column, index })).filter((item) => item.column.length > 0);
    if (nonEmpty.length === 0) return false;
    const activeNode = selectedNode();
    const activeId = activeNode ? itemId(activeNode) : null;
    let columnIndex = -1;
    let rowIndex = 0;
    if (activeId !== null) {
      for (let index = 0; index < columns.length; index += 1) {
        const row = columns[index].findIndex((entry) => entry.id === activeId);
        if (row >= 0) {
          columnIndex = index;
          rowIndex = row;
          break;
        }
      }
    }
    if (columnIndex < 0) {
      const first = nonEmpty[0];
      setActiveEntry(first.column[0]);
      return true;
    }
    let currentSlot = nonEmpty.findIndex((item) => item.index === columnIndex);
    if (currentSlot < 0) {
      const nearest = nonEmpty.findIndex((item) => item.index > columnIndex);
      currentSlot = nearest >= 0 ? nearest : nonEmpty.length - 1;
    }
    const direction = delta >= 0 ? 1 : -1;
    const steps = Math.max(1, Math.abs(delta));
    let nextSlot = currentSlot;
    for (let step = 0; step < steps; step += 1) {
      const candidate = nextSlot + direction;
      if (candidate < 0 || candidate >= nonEmpty.length) break;
      nextSlot = candidate;
    }
    if (nextSlot === currentSlot) return false;
    const nextColumn = nonEmpty[nextSlot].column;
    const nextRow = Math.min(rowIndex, nextColumn.length - 1);
    setActiveEntry(nextColumn[nextRow]);
    return true;
  }

  function outlineParent(entries, index) {
    const node = entries[index].node;
    const level = node && Number.isFinite(node.level) ? node.level : 1;
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      const candidate = entries[cursor].node;
      const candidateLevel = candidate && Number.isFinite(candidate.level) ? candidate.level : 1;
      if (candidateLevel < level) return entries[cursor];
    }
    return null;
  }

  function outlineFirstChild(entries, index) {
    const node = entries[index].node;
    const level = node && Number.isFinite(node.level) ? node.level : 1;
    for (let cursor = index + 1; cursor < entries.length; cursor += 1) {
      const candidate = entries[cursor].node;
      const candidateLevel = candidate && Number.isFinite(candidate.level) ? candidate.level : 1;
      if (candidateLevel <= level) return null;
      if (candidateLevel === level + 1) return entries[cursor];
    }
    return null;
  }

  function moveHorizontal(delta) {
    const active = activeViewEntry();
    if (!active) return;
    const layout = Modules.keys.normalizeLayout(active.layout);
    if (layout === "board") {
      moveBoardHorizontal(delta);
      return;
    }
    const entries = visibleEntries();
    if (entries.length === 0) {
      announce("No items in this view.");
      return;
    }
    if (layout === "outline") {
      if (currentIndex() < 0) {
        setActiveEntry(entries[0]);
        return;
      }
      const steps = Math.max(1, Math.abs(delta));
      const direction = delta >= 0 ? 1 : -1;
      for (let step = 0; step < steps; step += 1) {
        const index = currentIndex();
        if (index < 0) break;
        const next =
          direction > 0 ? outlineFirstChild(entries, index) : outlineParent(entries, index);
        if (!next) break;
        setActiveEntry(next);
      }
      return;
    }
    const index = currentIndex();
    const steps = Math.max(1, Math.abs(delta));
    const direction = delta >= 0 ? 1 : -1;
    if (index < 0) {
      setActiveEntry(entries[direction > 0 ? 0 : entries.length - 1]);
      return;
    }
    const next = Math.max(0, Math.min(entries.length - 1, index + direction * steps));
    setActiveEntry(entries[next]);
  }

  function toggleLayoutView() {
    const active = activeViewEntry();
    if (!state.snapshot || !active) return;
    const wantBoard = active.layout !== "board";
    const isListLayout = (view) => view.layout === "list";
    const isBoardLayout = (view) => view.layout === "board";
    const candidates = state.snapshot.views.filter((entry) => entry.id !== active.id);
    const sameQuery = candidates.find(
      (entry) =>
        (wantBoard ? isBoardLayout(entry) : isListLayout(entry)) &&
        entry.query === active.query
    );
    const fallback = candidates.find((entry) =>
      wantBoard ? isBoardLayout(entry) : isListLayout(entry)
    );
    const candidate = sameQuery || fallback;
    if (!candidate) {
      announce("No alternate list or board layout is available in this snapshot.");
      return;
    }
    state.activeView = candidate.id;
    state.selectedKeys = [];
    state.anchorKey = null;
    renderTabs();
    renderView();
    updateEditPanel();
    focusActiveOrView();
    announce(`View: ${candidate.label}.`);
  }

  function openPalette(options) {
    if (!engine || !paletteModel) return;
    const config = options || {};
    if (paletteModel.getState().open) {
      closePaletteLayer({ reason: "toggle", restoreFocus: true });
      return;
    }
    const active = activeViewEntry();
    let returnTarget = currentReturnTarget();
    if (engine.topLayer() && engine.topLayer().kind === "editor") {
      returnTarget = {
        surface: "editor",
        viewId: active ? active.id : null,
        fieldId: "edit-title",
        fallbackOrder: ["next", "previous", "first", "heading", "primaryAction"],
      };
    }
    engine.openLayer({
      kind: "palette",
      scope: "palette",
      returnTarget,
      data: { commandLine: Boolean(config.commandLine), query: "", pageCount: 1 },
    });
    paletteModel.open({ commandLine: Boolean(config.commandLine) });
    renderPalette();
    syncBackgroundInert();
    if (paletteInput && typeof paletteInput.focus === "function") paletteInput.focus();
  }

  function renderPalette() {
    if (!engine || !paletteModel) return;
    const snap = paletteModel.snapshot();
    if (!snap.open) {
      if (paletteLayer) paletteLayer.hidden = true;
      if (paletteInput) {
        paletteInput.setAttribute("aria-expanded", "false");
        paletteInput.setAttribute("aria-activedescendant", "");
      }
      syncBackgroundInert();
      return;
    }
    syncBackgroundInert();
    engine.updateTopLayerData({
      query: snap.query,
      pageCount: snap.depth,
      commandLine: snap.commandLine,
    });
    if (paletteLayer) paletteLayer.hidden = false;
    const active = snap.activeItem;
    if (paletteInput) {
      const display = snap.commandLine ? `:${snap.query}` : snap.query;
      if (paletteInput.value !== display) paletteInput.value = display;
      paletteInput.setAttribute("aria-expanded", "true");
      paletteInput.setAttribute("aria-activedescendant", active ? active.id : "");
    }
    if (paletteListbox) {
      paletteListbox.replaceChildren();
      const visible = snap.results.visibleItems;
      for (const section of snap.results.sections) {
        const header = element("li", "palette-section-label", section.label);
        header.setAttribute("role", "presentation");
        paletteListbox.append(header);
        for (const item of section.items) {
          const row = element("li", "palette-item");
          row.id = item.id;
          row.setAttribute("role", "option");
          row.setAttribute("aria-selected", String(active && active.id === item.id));
          row.setAttribute("aria-disabled", String(!item.enabled));
          if (!item.enabled) row.classList.add("disabled");
          row.append(element("span", "palette-item-title", item.title));
          if (item.keys) row.append(element("span", "palette-item-keys", item.keys));
          if (!item.enabled && item.reason) {
            row.append(element("span", "palette-item-reason", item.reason));
          }
          if (item.commandId) {
            row.addEventListener("click", () => {
              const index = visible.findIndex((entry) => entry.id === item.id);
              if (index < 0) return;
              const activeIndex = paletteModel.snapshot().activeIndex;
              paletteModel.move(index - (activeIndex >= 0 ? activeIndex : 0));
              renderPalette();
              engine.invoke("palette.accept", {
                source: "pointer",
                target: engine.targetFor("palette.accept", 1),
                args: {},
              });
            });
          }
          paletteListbox.append(row);
        }
        if (section.moreCount > 0) {
          const more = element("li", "palette-more", `+${section.moreCount} more`);
          more.setAttribute("role", "presentation");
          paletteListbox.append(more);
        }
      }
      if (snap.results.noMatches) {
        paletteListbox.append(
          element("li", "palette-empty", snap.results.message || "No commands match.")
        );
      }
    }
    if (paletteStatus) paletteStatus.textContent = snap.lastAnnouncement || "";
  }

  function openHelp() {
    if (!engine) return;
    engine.openLayer({
      kind: "help",
      scope: "help",
      returnTarget: currentReturnTarget(),
      data: {},
    });
    if (helpLayer) helpLayer.hidden = false;
    syncBackgroundInert();
    if (helpSearch) {
      helpSearch.value = "";
      if (typeof helpSearch.focus === "function") helpSearch.focus();
    }
    renderHelp("");
    announce("Keyboard help opened.");
  }

  function renderHelp(query) {
    if (!helpContent || !registry || !keymap || !engine) return;
    const base = Modules.help.buildHelpModel({
      registry,
      keymap,
      context: engine.getContext(),
      platform,
    });
    state.helpModel = base;
    const filtered = query ? Modules.help.filterHelp(base, query) : base;
    helpContent.replaceChildren();
    const addLine = (tag, className, text) => {
      const node = element(tag, className, text);
      helpContent.append(node);
      return node;
    };
    addLine("p", "help-remap", Modules.help.remapEntryText(base));
    if (filtered.groups.length === 0) {
      addLine("p", "help-empty", "No shortcuts match.");
    }
    for (const group of filtered.groups) {
      addLine("h3", "help-heading", group.title);
      const list = element("ul", "help-list");
      for (const entry of group.entries) {
        const warnings = entry.warnings.map((warning) => ` ${warning.message}`).join("");
        const reason = entry.reason ? ` — ${entry.reason}` : "";
        list.append(
          element(
            "li",
            entry.enabled ? "help-entry" : "help-entry disabled",
            `${entry.title} — ${entry.keysLabel}${reason}${warnings}`
          )
        );
      }
      helpContent.append(list);
    }
    if (filtered.contextNotes && filtered.contextNotes.length > 0) {
      addLine("h3", "help-heading", "Context differences");
      const notes = element("ul", "help-list");
      for (const note of filtered.contextNotes) {
        notes.append(element("li", "", `${note.key}: ${note.note}`));
      }
      helpContent.append(notes);
    }
    if (filtered.fixedKeys && filtered.fixedKeys.length > 0) {
      addLine("h3", "help-heading", "Fixed keys");
      const fixed = element("ul", "help-list");
      for (const entry of filtered.fixedKeys) {
        fixed.append(element("li", "", `${entry.keys}: ${entry.action}`));
      }
      helpContent.append(fixed);
    }
    if (filtered.layerKeys && filtered.layerKeys.length > 0) {
      addLine("h3", "help-heading", "Overlay keys");
      const layerList = element("ul", "help-list");
      for (const entry of filtered.layerKeys) {
        layerList.append(element("li", "", `${entry.section} ${entry.keys}: ${entry.action}`));
      }
      helpContent.append(layerList);
    }
    if (filtered.browserConflicts && filtered.browserConflicts.length > 0) {
      addLine("h3", "help-heading", "Browser-reserved conflicts");
      const conflicts = element("ul", "help-list");
      for (const entry of filtered.browserConflicts) {
        conflicts.append(
          element("li", "", `${entry.chord} — ${entry.reason} ${entry.fallback}`)
        );
      }
      helpContent.append(conflicts);
    }
    if (filtered.browserFallbacks && filtered.browserFallbacks.length > 0) {
      addLine("h3", "help-heading", "Browser fallbacks");
      const fallbacks = element("ul", "help-list");
      for (const entry of filtered.browserFallbacks) {
        fallbacks.append(element("li", "", `${entry.chord} — ${entry.note}`));
      }
      helpContent.append(fallbacks);
    }
  }

  function executeEditTitle(target, options) {
    const args = (options && options.args) || {};
    if (args.action === "commit") return saveTitle();
    const node = selectedNode();
    if (!node || !node.id) {
      announce("No managed task is selected.");
      return;
    }
    if (!state.snapshot || !state.snapshot.editing) {
      announce("Vault is read-only.");
      return;
    }
    if (!state.retryScope) {
      announce("Title editing is unavailable: the service did not provide a retry scope.");
      return;
    }
    const id = itemId(node);
    const top = engine ? engine.topLayer() : null;
    if (!top || top.kind !== "editor") {
      const localDraft = state.localDrafts.get(id);
      if (localDraft !== undefined) {
        editTitle.value = localDraft;
        state.editNotice = "Recovered local draft for this session.";
      } else {
        editTitle.value = node.title;
        state.editNotice = "";
      }
      engine.openLayer({
        kind: "editor",
        scope: "editor",
        returnTarget: currentReturnTarget(),
        data: {
          fieldId: "edit-title",
          multiline: false,
          original: node.title,
          draft: editTitle.value,
          dirty: editTitle.value !== node.title,
        },
      });
    } else if (top.data && top.data.draft !== editTitle.value) {
      engine.updateTopLayerData({
        draft: editTitle.value,
        dirty: editTitle.value !== top.data.original,
      });
    }
    editPanel.hidden = false;
    if (typeof editTitle.focus === "function") editTitle.focus();
    updateEditPanel();
    announce(`Editing title: ${node.title || "(untitled)"}.`);
  }

  function executeCommandLine() {
    if (!paletteModel) return;
    const snap = paletteModel.snapshot();
    const line = `:${snap.query || ""}`;
    const parsed = Modules.commands.parseCommandLine(line);
    if (parsed.kind === "error") {
      announce(parsed.error || "Invalid command.");
      return { kind: "error", error: parsed.error || "Invalid command." };
    }
    if (parsed.kind === "map" || parsed.kind === "unmap") {
      const result = Modules.keys.applyMapCommand(keymap, line, { platform });
      if (!result.ok) {
        const message =
          result.errors && result.errors[0]
            ? result.errors[0].message
            : "The keymap change was rejected.";
        announce(message);
        return { kind: "error", errors: result.errors || [], message };
      }
      if (result.warnings && result.warnings.length > 0) {
        announce(result.warnings[0].message);
      } else {
        announce(
          parsed.kind === "map"
            ? "Binding saved for this session."
            : "Binding removed for this session."
        );
      }
      const opener = engine.topLayer() ? engine.topLayer().returnTarget : null;
      closePaletteLayer({ reason: "command-line", restoreFocus: false });
      ensureFocusAfterOverlayCommand(opener);
      return result;
    }
    if (parsed.kind === "command") {
      const opener = engine.topLayer() ? engine.topLayer().returnTarget : null;
      closePaletteLayer({ reason: "command-line", restoreFocus: false });
      const invocation = engine.invoke(parsed.commandId, {
        source: "command-line",
        target: engine.targetFor(parsed.commandId, 1),
        args: parsed.args || {},
      });
      ensureFocusAfterOverlayCommand(opener);
      if (invocation.result && typeof invocation.result.then === "function") {
        return invocation.result.then((value) => {
          ensureFocusAfterOverlayCommand(opener);
          return value;
        });
      }
      return invocation.result;
    }
    announce("Unsupported command.");
    return { kind: "error", error: "Unsupported command." };
  }

  function executeExport(format) {
    if (isConflictsRoute()) {
      announce("Exports are not available in the read-only conflicts view.");
      return null;
    }
    const exporter = Modules.exportModule;
    if (!exporter) {
      announce("Export is not available.");
      return null;
    }
    const source = exportSource();
    if (!source.active) {
      announce("No view is loaded to export.");
      return null;
    }
    if (source.displayed.length === 0) {
      announce("No items to export from this view.");
      return null;
    }
    if (source.nodes.length === 0) {
      announce("No selected items match this view to export.");
      return null;
    }
    const label = format === "markdown" ? "Markdown" : "CSV";
    const noun = source.nodes.length === 1 ? "item" : "items";
    const confirmMessage = `${exporter.EXPORT_WARNING} Export ${source.nodes.length} ${noun} as ${label}?`;
    const confirmation = requestExportConfirmation(confirmMessage);
    if (!confirmation.confirmed) {
      announce(
        confirmation.unavailable
          ? "Export cancelled: confirmation is unavailable; no download started."
          : "Export cancelled."
      );
      return null;
    }
    let result;
    try {
      result = exporter.createExport(source.nodes, {
        format,
        viewId: source.active.id,
        today: state.snapshot ? state.snapshot.today : undefined,
        scope: source.scope,
      });
    } catch (error) {
      announce(`Export failed: ${error && error.message ? error.message : "invalid export request"}.`);
      return null;
    }
    if (!result || !result.text) {
      announce("Nothing to export.");
      return null;
    }
    const started = downloadExport(result);
    if (started === false) {
      announce("Export could not start a download.");
      return null;
    }
    const truncated = result.truncated
      ? " The export was truncated at the configured limit."
      : "";
    const skipped =
      result.skipped > 0 ? ` Skipped ${result.skipped} unsupported entries.` : "";
    announce(
      `Exported ${result.rowCount} ${result.rowCount === 1 ? "item" : "items"} as ${label} (${result.filename}). ${exporter.EXPORT_WARNING}${truncated}${skipped}`
    );
    return result;
  }

  function executeCommand(commandId, target, options) {
    const config = options || {};
    const command = registry ? registry.get(commandId) : null;
    state.commandLog.push({
      commandId,
      target,
      source: config.source || "command",
      args: config.args || {},
    });
    if (isConflictsRoute()) {
      const navigation = handleConflictNavigation(commandId, target, config);
      if (navigation) return navigation.result;
      const allowed = [
        "palette.open",
        "commandLine.open",
        "palette.moveNext",
        "palette.movePrevious",
        "palette.pageDown",
        "palette.pageUp",
        "palette.tab",
        "palette.accept",
        "palette.pageBack",
        "palette.close",
        "help.open",
        "help.focusSearch",
        "help.tab",
        "help.close",
        "vault.reload",
      ];
      if (!allowed.includes(commandId)) {
        announce("Read-only conflicts view: that action is not available.");
        return;
      }
    }
    switch (commandId) {
      case "palette.open":
      case "commandLine.open":
        openPalette({ commandLine: commandId === "commandLine.open" });
        return;
      case "palette.moveNext":
      case "palette.movePrevious": {
        if (!paletteModel) return;
        const item = paletteModel.move(commandId === "palette.moveNext" ? 1 : -1);
        renderPalette();
        return item;
      }
      case "palette.pageDown":
      case "palette.pageUp": {
        if (!paletteModel) return;
        const item = paletteModel.pageBy(commandId === "palette.pageDown" ? 1 : -1);
        renderPalette();
        return item;
      }
      case "palette.tab": {
        if (!paletteModel) return;
        const reverse = Boolean(config.args && config.args.reverse) || config.chord === "Shift+Tab";
        if (!reverse && doc.activeElement === paletteInput) {
          const outcome = paletteModel.tab({ reverse: false });
          if (outcome.kind === "completed") {
            renderPalette();
            if (paletteInput && typeof paletteInput.focus === "function") paletteInput.focus();
            return outcome;
          }
        }
        const controls = paletteFocusables();
        const next = cycleFocusWithin(controls, reverse);
        let controlId = null;
        if (next === paletteInput) controlId = "palette-input";
        else if (next === paletteFooter) controlId = "palette-footer";
        else if (next === paletteClose) controlId = "palette-close";
        if (typeof paletteModel.setFocusControl === "function") {
          paletteModel.setFocusControl(controlId);
        }
        return { kind: "footer", control: controlId };
      }
      case "palette.accept": {
        if (!paletteModel) return;
        if (paletteModel.getState().commandLine) return executeCommandLine();
        const opener = engine.topLayer() ? engine.topLayer().returnTarget : null;
        const outcome = paletteModel.accept();
        renderPalette();
        if (outcome.kind === "command") {
          if (engine.topLayer() && engine.topLayer().kind === "palette") {
            engine.closeLayer({ restoreFocus: false });
          }
          const invocation = engine.invoke(outcome.commandId, {
            source: "palette",
            target: engine.targetFor(outcome.commandId, 1),
            args: {},
          });
          if (invocation.result && typeof invocation.result.then === "function") {
            return invocation.result.then((value) => {
              ensureFocusAfterOverlayCommand(opener);
              return value;
            });
          }
          ensureFocusAfterOverlayCommand(opener);
          return invocation.result;
        }
        return outcome;
      }
      case "palette.pageBack": {
        if (!paletteModel) return;
        const outcome = paletteModel.popPage();
        renderPalette();
        return outcome;
      }
      case "palette.close": {
        if (paletteModel) paletteModel.close("close");
        renderPalette();
        syncBackgroundInert();
        if (
          config.source === "pointer" &&
          engine.topLayer() &&
          engine.topLayer().kind === "palette"
        ) {
          engine.closeLayer({ restoreFocus: true });
        }
        return;
      }
      case "help.open":
        openHelp();
        return;
      case "help.focusSearch":
        if (helpSearch && typeof helpSearch.focus === "function") helpSearch.focus();
        return;
      case "help.tab": {
        const reverse = Boolean(config.args && config.args.reverse) || config.chord === "Shift+Tab";
        const next = cycleFocusWithin(helpFocusables(), reverse);
        return {
          kind: "help-focus",
          control:
            next === helpSearch ? "help-search" : next === helpClose ? "help-close" : null,
        };
      }
      case "help.close": {
        if (helpLayer) helpLayer.hidden = true;
        syncBackgroundInert();
        if (
          config.source === "pointer" &&
          engine.topLayer() &&
          engine.topLayer().kind === "help"
        ) {
          engine.closeLayer({ restoreFocus: true });
        }
        return;
      }
      case "selection.activate": {
        const keyArg = config.args && config.args.nodeKey;
        const node =
          state.snapshot && keyArg
            ? state.snapshot.nodes.find((entry) => nodeKey(entry) === keyArg)
            : null;
        if (!node) return;
        state.selectedKey = keyArg;
        state.editNotice = "";
        editTitle.value = node.title;
        renderView();
        updateEditPanel();
        if (!focusNodeByKey(keyArg)) focusActiveOrView();
        return;
      }
      case "view.exportCsv":
        return executeExport("csv");
      case "view.exportMarkdown":
        return executeExport("markdown");
      case "view.select": {
        const viewId =
          (config.args && config.args.viewId) ||
          (target && target.viewId) ||
          state.activeView;
        if (!state.snapshot || !state.snapshot.views.some((entry) => entry.id === viewId)) {
          announce("That view is not in the current snapshot.");
          return;
        }
        state.activeView = viewId;
        state.selectedKeys = [];
        state.anchorKey = null;
        renderTabs();
        renderView();
        updateEditPanel();
        focusActiveOrView();
        return;
      }
      case "vault.reload":
        return reloadVault();
      case "layout.toggle":
        toggleLayoutView();
        return;
      case "motion.next": {
        const count = Math.max(1, (config.args && config.args.count) || (target && target.count) || 1);
        moveActiveBy(count);
        return;
      }
      case "motion.previous": {
        const count = Math.max(1, (config.args && config.args.count) || (target && target.count) || 1);
        moveActiveBy(-count);
        return;
      }
      case "motion.right": {
        const count = Math.max(1, (config.args && config.args.count) || (target && target.count) || 1);
        moveHorizontal(count);
        return;
      }
      case "motion.left": {
        const count = Math.max(1, (config.args && config.args.count) || (target && target.count) || 1);
        moveHorizontal(-count);
        return;
      }
      case "motion.first": {
        const entries = visibleEntries();
        const requested = (config.args && config.args.requestedCount) || 0;
        if (entries.length > 0) {
          const index = requested > 0 ? Math.min(requested - 1, entries.length - 1) : 0;
          setActiveEntry(entries[Math.max(0, index)]);
        }
        return;
      }
      case "motion.last": {
        const entries = visibleEntries();
        const requested = (config.args && config.args.requestedCount) || 0;
        if (entries.length > 0) {
          const index =
            requested > 0 ? Math.min(requested - 1, entries.length - 1) : entries.length - 1;
          setActiveEntry(entries[Math.max(0, index)]);
        }
        return;
      }
      case "motion.top": {
        const entries = visibleEntries();
        if (entries.length > 0) setActiveEntry(entries[0]);
        return;
      }
      case "motion.bottom": {
        const entries = visibleEntries();
        if (entries.length > 0) setActiveEntry(entries[entries.length - 1]);
        return;
      }
      case "motion.middle": {
        const entries = visibleEntries();
        if (entries.length > 0) setActiveEntry(entries[Math.floor(entries.length / 2)]);
        return;
      }
      case "halfPageDown":
        moveActiveBy(5);
        return;
      case "halfPageUp":
        moveActiveBy(-5);
        return;
      case "selection.toggle": {
        const entries = visibleEntries();
        if (entries.length === 0) {
          announce("No items in this view.");
          return;
        }
        let start = currentIndex();
        if (start < 0) start = 0;
        const count = Math.max(
          1,
          (config.args && config.args.count) || (target && target.count) || 1
        );
        const selected = state.selectedKeys.slice();
        let touched = 0;
        for (let offset = 0; offset < count; offset += 1) {
          const entry = entries[start + offset];
          if (!entry) break;
          const index = selected.indexOf(entry.id);
          if (index >= 0) selected.splice(index, 1);
          else selected.push(entry.id);
          touched += 1;
        }
        if (touched === 0) return;
        if (!state.anchorKey || state.selectedKeys.length === 0) {
          state.anchorKey = entries[start].id;
        }
        state.selectedKeys = selected;
        if (state.selectedKey === null) {
          state.selectedKey = entries[start].key;
          editTitle.value = entries[start].node.title;
        }
        renderView();
        updateEditPanel();
        focusActiveOrView();
        const noun = state.selectedKeys.length === 1 ? "item" : "items";
        announce(`Selection: ${state.selectedKeys.length} ${noun}.`);
        return;
      }
      case "selection.range": {
        const node = selectedNode();
        const anchor =
          state.anchorKey || (node ? itemId(node) : null);
        const activeId = node ? itemId(node) : null;
        if (!anchor || !activeId || !selectRange(anchor, activeId)) {
          announce("Select a row first to establish the range anchor.");
          return;
        }
        renderView();
        updateEditPanel();
        focusActiveOrView();
        announce(`Selection: ${state.selectedKeys.length} items.`);
        return;
      }
      case "selection.selectAll": {
        const entries = visibleEntries();
        if (entries.length > 200) {
          announce("Select all requires confirmation for more than 200 items.");
          return;
        }
        state.selectedKeys = entries.map((entry) => entry.id);
        state.anchorKey = entries.length > 0 ? entries[0].id : null;
        renderView();
        updateEditPanel();
        focusActiveOrView();
        announce(`Selection: ${state.selectedKeys.length} items.`);
        return;
      }
      case "selection.clear": {
        state.selectedKeys = [];
        state.anchorKey = null;
        renderView();
        updateEditPanel();
        focusActiveOrView();
        const fromEscape =
          config.source === "key" &&
          config.args &&
          typeof config.args.visual === "boolean";
        if (!fromEscape) announce("Selection cleared.");
        return;
      }
      case "selection.visual": {
        if (!engine) return;
        const entering = engine.getMode() !== "visual";
        engine.setMode(entering ? "visual" : "normal");
        if (entering) {
          const node = selectedNode();
          const activeId = node ? itemId(node) : visibleEntries()[0] && visibleEntries()[0].id;
          if (activeId && !state.anchorKey) state.anchorKey = activeId;
          if (activeId && state.selectedKeys.length === 0) state.selectedKeys = [activeId];
          announce("Visual mode.");
        } else {
          announce("Normal mode.");
        }
        renderView();
        updateEditPanel();
        focusActiveOrView();
        return;
      }
      case "selection.extendNext":
      case "selection.extendPrevious": {
        const entries = visibleEntries();
        const index = currentIndex();
        if (index < 0 || entries.length === 0) return;
        const delta = commandId === "selection.extendNext" ? 1 : -1;
        const next = Math.max(0, Math.min(entries.length - 1, index + delta));
        const targetEntry = entries[next];
        state.selectedKey = targetEntry.key;
        editTitle.value = targetEntry.node.title;
        const anchor =
          state.anchorKey || entries[index].id;
        state.anchorKey = anchor;
        selectRange(anchor, targetEntry.id);
        renderView();
        updateEditPanel();
        if (!focusNodeByKey(targetEntry.key)) focusActiveOrView();
        return;
      }
      case "node.edit_title":
        return executeEditTitle(target, config);
      case "editor.commit": {
        const innerTarget = engine ? engine.targetFor("node.edit_title", 1) : target;
        return executeCommand("node.edit_title", innerTarget, {
          source: config.source || "key",
          args: { action: "commit" },
        });
      }
      case "editor.cancel": {
        const node = selectedNode();
        const info = config.args || {};
        const top = engine ? engine.topLayer() : null;
        const original =
          top && top.data && top.data.original !== undefined
            ? top.data.original
            : node
              ? node.title
              : "";
        const draft = editTitle.value;
        const dirty = Boolean(info.dirty) || (Boolean(node) && draft !== original);
        if (node) {
          if (dirty && draft !== original) state.localDrafts.set(itemId(node), draft);
          else state.localDrafts.delete(itemId(node));
        }
        editTitle.value = original;
        state.editNotice = dirty
          ? "Draft kept in this session; press e to recover it."
          : "";
        updateEditPanel();
        announce(
          dirty ? "Edit cancelled; draft kept in this session." : "Edit cancelled."
        );
        return;
      }
      default: {
        const title = command ? command.title : commandId;
        announce(`${title} is not available in this preview yet.`);
      }
    }
  }

  function setupKeyEngine() {
    platform = Modules.keys.normalizePlatform(
      win && win.navigator && (win.navigator.platform || win.navigator.userAgent)
    );
    registry = Modules.commands.createRegistry();
    keymap = Modules.keys.createKeymap({ registry, platform });
    paletteModel = Modules.palette.createPaletteModel({
      registry,
      keymap,
      platform,
      getContext: () => (engine ? engine.getContext() : {}),
      onAnnounce: (message) => announce(message),
      pageForCommand: () => null,
    });
    engine = Modules.keys.createKeyEngine({
      registry,
      keymap,
      platform,
      dispatch: (payload) =>
        executeCommand(payload.commandId, payload.target, {
          source: payload.source,
          args: payload.args,
          chord: payload.chord,
          binding: payload.binding,
        }),
      announce: (message) => announce(message),
      focusTarget: (locator) => restoreDomFocus(locator),
      onIndicatorChange: (label) => updateModeIndicator(label),
      schedulePendingHint: (callback, milliseconds) => {
        const timer = setTimeout(callback, milliseconds);
        return () => clearTimeout(timer);
      },
    });
    if (paletteInput && typeof paletteInput.addEventListener === "function") {
      paletteInput.addEventListener("input", () => {
        if (!paletteModel) return;
        const raw = paletteInput.value || "";
        const value =
          paletteModel.getState().commandLine && raw.startsWith(":") ? raw.slice(1) : raw;
        paletteModel.setQuery(value);
        renderPalette();
      });
    }
    if (helpSearch && typeof helpSearch.addEventListener === "function") {
      helpSearch.addEventListener("input", () => renderHelp(helpSearch.value || ""));
    }
    if (helpClose && typeof helpClose.addEventListener === "function") {
      helpClose.addEventListener("click", () => {
        if (!engine) return;
        engine.invoke("help.close", {
          source: "pointer",
          target: engine.targetFor("help.close", 1),
          args: {},
        });
      });
    }
    if (paletteClose && typeof paletteClose.addEventListener === "function") {
      paletteClose.addEventListener("click", () => {
        if (!engine) return;
        engine.invoke("palette.close", {
          source: "pointer",
          target: engine.targetFor("palette.close", 1),
          args: {},
        });
      });
    }
    const syncEditorDraft = () => {
      if (!engine) return;
      const top = engine.topLayer();
      if (!top || top.kind !== "editor") return;
      const node = selectedNode();
      const original =
        top.data && top.data.original !== undefined
          ? top.data.original
          : node
            ? node.title
            : "";
      const draft = editTitle ? editTitle.value : "";
      engine.updateTopLayerData({ draft, dirty: draft !== original });
      if (node) {
        if (draft !== original) state.localDrafts.set(itemId(node), draft);
        else state.localDrafts.delete(itemId(node));
      }
    };
    if (editTitle && typeof editTitle.addEventListener === "function") {
      editTitle.addEventListener("input", syncEditorDraft);
    }
    if (typeof doc.addEventListener === "function") {
      doc.addEventListener("input", (event) => {
        if (!editTitle) return;
        if (!event || event.target === editTitle || doc.activeElement === editTitle) {
          syncEditorDraft();
        }
      });
    }
    domAdapter = Modules.keys.attachDomAdapter({
      document: doc,
      engine,
      isNativeControl: (node) => {
        if (!node) return false;
        if (node === paletteFooter) return true;
        if (node.classList && typeof node.classList.contains === "function") {
          if (node.classList.contains("tab")) return true;
          if (node.classList.contains("node")) return false;
        }
        return Modules.keys.defaultIsNativeControl(node);
      },
    });
  }

  setupKeyEngine();

  connectButton.addEventListener("click", connectToVault);
  reloadButton.addEventListener("click", () =>
    dispatchPointerCommand(
      "vault.reload",
      { kind: "app", ids: [], viewId: state.activeView, count: 1 },
      {}
    )
  );
  saveButton.addEventListener("click", () =>
    dispatchPointerCommand("node.edit_title", editTitleTarget(), {
      action: "commit",
    })
  );
  for (const [button, commandId] of [
    [exportCsvButton, "view.exportCsv"],
    [exportMarkdownButton, "view.exportMarkdown"],
  ]) {
    if (!button || typeof button.addEventListener !== "function") continue;
    button.addEventListener("click", () => {
      const target = {
        kind: "view",
        viewId: state.activeView,
        ids: state.selectedKeys.slice(),
        selectedIds: state.selectedKeys.slice(),
        activeId: state.selectedKey ? state.selectedKey : null,
        count: Math.max(1, state.selectedKeys.length),
      };
      dispatchPointerCommand(commandId, target, {});
    });
  }
  if (sidebarToggle && appShell) {
    sidebarToggle.addEventListener("click", () => {
      if (state.compact) {
        if (state.drawerOpen) closeDrawer(true);
        else openDrawer();
        return;
      }
      state.sidebarCollapsed = !state.sidebarCollapsed;
      persistSidebarPreference();
      applySidebarState();
    });
  }
  if (sidebar) {
    sidebar.addEventListener("keydown", trapDrawerFocus);
  }
  if (drawerScrim) {
    drawerScrim.addEventListener("click", () => closeDrawer(true));
  }
  if (typeof doc.addEventListener === "function") {
    doc.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && state.compact && state.drawerOpen) {
        if (typeof event.preventDefault === "function") event.preventDefault();
        closeDrawer(true);
      }
    });
  }
  if (win.matchMedia && typeof win.matchMedia === "function") {
    const query = win.matchMedia("(max-width: 1023px)");
    if (query && typeof query.addEventListener === "function") {
      query.addEventListener("change", () => {
        if (!detectCompactLayout() && state.drawerOpen) {
          state.drawerOpen = false;
          state.drawerOpener = null;
        }
        applySidebarState();
      });
    }
  }
  if (win && typeof win.addEventListener === "function") {
    win.addEventListener(PWA_SERVICE_STATE_EVENT, handlePwaServiceState);
  }
  if (
    win &&
    win.ExponentialPwaController &&
    win.ExponentialPwaController.state &&
    typeof win.ExponentialPwaController.state.serviceAvailable === "boolean"
  ) {
    state.serviceUnavailable = !win.ExponentialPwaController.state.serviceAvailable;
  }
  applySidebarState();
  updateShellControls();
  if (isConflictsRoute()) {
    if (conflictsNav) conflictsNav.setAttribute("aria-current", "page");
    updateConflictAttention(0);
    renderView();
  }
  schedule(checkConnection, RECONNECT_INTERVAL_MS);

  return {
    state,
    connectToVault,
    reloadVault,
    saveTitle,
    checkConnection,
    engine,
    keymap,
    registry,
    paletteModel,
    domAdapter,
    dispatchCommand: dispatchPointerCommand,
    executeCommand,
  };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { RECONNECT_INTERVAL_MS, createApp };
} else {
  createApp({
    document,
    window,
    fetch: window.fetch.bind(window),
    schedule: (callback, milliseconds) => setInterval(callback, milliseconds),
  });
}
