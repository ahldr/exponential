"use strict";

const ExpDom =
  typeof module !== "undefined" && module.exports ? require("./dom.js") : window.ExpDom;

const RECONNECT_INTERVAL_MS = 3000;

function createApp(options) {
  const doc = options.document;
  const win = options.window;
  const fetch = options.fetch;
  const schedule =
    options.schedule || ((callback, milliseconds) => setInterval(callback, milliseconds));
  const now = options.now || (() => new Date());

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

  const state = {
    snapshot: null,
    activeView: null,
    selectedKey: null,
    connected: false,
    stale: false,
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
  };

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

  function selectedNode() {
    if (!state.snapshot || state.selectedKey === null) return null;
    return state.snapshot.nodes.find((node) => nodeKey(node) === state.selectedKey) || null;
  }

  function fileRevision(path) {
    if (!state.snapshot) return null;
    const file = state.snapshot.files.find((entry) => entry.path === path);
    return file ? file.revision : null;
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

  function updateShellControls() {
    if (connectionGate) connectionGate.hidden = Boolean(state.snapshot);
    if (newTaskButton) {
      newTaskButton.disabled = true;
      let reason = "Task composer is not available in this preview yet";
      if (!state.snapshot) {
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
  }

  function setStatus(text) {
    statusLine.textContent = text;
    const lower = text.toLowerCase();
    const connectionState =
      lower.startsWith("disconnected") || lower.startsWith("offline")
        ? "offline"
        : lower.startsWith("connecting") || lower.startsWith("reloading") || lower.startsWith("reconnecting")
          ? "connecting"
          : state.stale
            ? "stale"
            : state.connected
              ? "connected"
              : "connecting";
    if (connectionPill) connectionPill.setAttribute("data-state", connectionState);
    if (appShell) appShell.setAttribute("data-connection", connectionState);
    updateShellControls();
  }

  function setStale(message) {
    state.stale = Boolean(message);
    staleLine.textContent = message || "";
    staleLine.hidden = !message;
    staleLine.className = "exp-banner exp-banner-warning";
    staleLine.setAttribute("data-kind", "stale");
    staleLine.setAttribute("role", "alert");
    staleLine.setAttribute("tabindex", "-1");
    if (connectionPill) {
      connectionPill.setAttribute("data-state", message ? "stale" : state.connected ? "connected" : "connecting");
    }
    if (appShell) {
      appShell.setAttribute("data-connection", message ? "stale" : state.connected ? "connected" : "connecting");
    }
    if (message && state.snapshot) reloadButton.disabled = false;
    updateShellControls();
    updateEditPanel();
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
      button.addEventListener("click", () => {
        state.activeView = entry.id;
        renderTabs();
        renderView();
      });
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
        state.activeView = views[nextIndex].id;
        renderTabs();
        renderView();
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
    state.selectedKey = nodeKey(node);
    state.editNotice = "";
    editTitle.value = node.title;
    renderView();
    updateEditPanel();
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

  function renderNode(node, layout) {
    const key = nodeKey(node);
    const selected = key === state.selectedKey;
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
            return ExpDom.boardCard(doc, model, {
              onOpen: node ? () => selectNode(node) : undefined,
              onToggleSelect: node ? () => selectNode(node) : undefined,
            });
          },
          items: nodes.map((node) => taskModel(node, nodeKey(node) === state.selectedKey)),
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
    view.replaceChildren();
    if (!state.snapshot) {
      viewTitle.textContent = "";
      viewQuery.textContent = "";
      return;
    }
    const active =
      state.snapshot.views.find((entry) => entry.id === state.activeView) ||
      state.snapshot.views[0];
    if (!active) {
      viewTitle.textContent = "No views";
      viewQuery.textContent = "";
      return;
    }
    state.activeView = active.id;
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
      return;
    }
    view.setAttribute("role", "region");
    for (const section of active.sections) {
      view.append(renderSection(section, active.layout, active.label));
    }
  }

  function updateEditPanel() {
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
    applySnapshot(snapshot);
    await fetchRetryScope();
    setStale(null);
    setStatus("Connected");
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
      renderCommands(Array.isArray(commandReport.commands) ? commandReport.commands : []);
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
      state.editNotice = result.changed
        ? "Saved and reloaded current vault."
        : "No change; reloaded current vault.";
      updateEditPanel();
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
        setStatus("Connected");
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

  connectButton.addEventListener("click", connectToVault);
  reloadButton.addEventListener("click", reloadVault);
  saveButton.addEventListener("click", saveTitle);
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
  applySidebarState();
  updateShellControls();
  schedule(checkConnection, RECONNECT_INTERVAL_MS);

  return {
    state,
    connectToVault,
    reloadVault,
    saveTitle,
    checkConnection,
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
