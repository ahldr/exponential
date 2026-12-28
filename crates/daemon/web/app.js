"use strict";

const ExpDom =
  typeof module !== "undefined" && module.exports ? require("./dom.js") : window.ExpDom;

const RECONNECT_INTERVAL_MS = 3000;
const FILTER_DEBOUNCE_MS = 150;
const PWA_SERVICE_STATE_EVENT = "exp:pwa-service-state";

const Modules =
  typeof require === "function"
    ? {
        commands: require("./commands.js"),
        keys: require("./keys.js"),
        palette: require("./palette.js"),
        help: require("./help.js"),
        remap: require("./remap.js"),
        exportModule: require("./export.js"),
        conflicts: require("./conflicts.js"),
        workspace: require("./workspace.js"),
        dispatcher: require("./dispatcher.js"),
        drafts: require("./drafts.js"),
        history: require("./history.js"),
        fields: require("./fields.js"),
        bulk: require("./bulk.js"),
        composer: require("./composer.js"),
      }
    : {
        fields: globalThis.ExpFields,
        bulk: globalThis.ExponentialBulk,
        commands: globalThis.ExponentialCommands,
        keys: globalThis.ExponentialKeys,
        palette: globalThis.ExponentialPalette,
        help: globalThis.ExponentialHelp,
        remap: globalThis.ExponentialRemap,
        exportModule: globalThis.ExponentialExport,
        conflicts: globalThis.ExponentialConflicts,
        workspace: globalThis.ExponentialWorkspace,
        dispatcher: globalThis.ExponentialDispatcher,
        drafts: globalThis.ExponentialDrafts,
        history: globalThis.ExponentialHistory,
        composer: globalThis.ExponentialComposer,
      };

function createApp(options) {
  const HistoryApi = Modules.history;
  const HISTORY_UNDO_METHOD = "history" + ".undo";
  const HISTORY_REDO_METHOD = "history" + ".redo";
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
  const scheduleTimeout =
    options.setTimeout || ((callback, milliseconds) => setTimeout(callback, milliseconds));
  const clearScheduledTimeout =
    options.clearTimeout || ((timer) => clearTimeout(timer));

  const tokenInput = doc.querySelector("#token");
  const launch = consumeLaunchToken(win);
  const launchToken = launch.stripped ? launch.token : "";
  if (tokenInput && launchToken) tokenInput.value = launchToken;
  const connectButton = doc.querySelector("#connect");
  const reloadButton = doc.querySelector("#reload");
  const statusLine = doc.querySelector("#status");
  const staleLine = doc.querySelector("#stale");
  let titleFeedbackLine = doc.querySelector("#title-feedback");
  let lifecycleFeedbackLine = doc.querySelector("#lifecycle-feedback");
  const historyFeedbackLine = doc.querySelector("#history-feedback");
  const historyUndoButton = doc.querySelector("#history-undo");
  const historyRedoButton = doc.querySelector("#history-redo");
  const historyUndoReason = doc.querySelector("#history-undo-reason");
  const historyRedoReason = doc.querySelector("#history-redo-reason");
  const vaultLabel = doc.querySelector("#vault-label");
  const tabs = doc.querySelector("#tabs");
  const viewTitle = doc.querySelector("#view-title");
  const viewQuery = doc.querySelector("#view-query");
  const view = doc.querySelector("#view");
  const mainContent = doc.querySelector("#main-content");
  const editPanel = doc.querySelector("#edit-panel");
  const selectionLabel = doc.querySelector("#selection-label");
  let selectionToolbar = doc.querySelector("#selection-toolbar");
  let contextMenuHost = doc.querySelector("#context-menu");
  let contextMenuAnchor = null;
  const editTitle = doc.querySelector("#edit-title");
  const saveButton = doc.querySelector("#save-title");
  const editStatus = doc.querySelector("#edit-status");
  const commandsList = doc.querySelector("#commands");
  const appShell = doc.querySelector("#app-shell");
  const connectionPill = doc.querySelector("#connection-pill");
  const sidebarToggle = doc.querySelector("#sidebar-toggle");
  const newTaskButton = doc.querySelector("#new-task");
  const draftsSection = doc.querySelector("#drafts-section");
  const draftsList = doc.querySelector("#drafts-list");
  const draftsCompare = doc.querySelector("#draft-compare");
  const draftStorageStatus = doc.querySelector("#draft-storage-status");
  let composerFeedbackLine = doc.querySelector("#composer-feedback");
  const connectionGate = doc.querySelector("#connection-gate");
  const connectionGateMessage = doc.querySelector("#connection-gate-message");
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
  const filterBar = doc.querySelector("#filter-bar");
  const filterToggle = doc.querySelector("#filter-toggle");
  const displayToggle = doc.querySelector("#display-toggle");
  const layoutListButton = doc.querySelector("#layout-list");
  const layoutBoardButton = doc.querySelector("#layout-board");
  const viewSearchButton = doc.querySelector("#view-search");
  const peekToggleButton = doc.querySelector("#peek-toggle");
  const peekRegion = doc.querySelector("#peek-region");
  let modalRoot = doc.querySelector("#modal-root");
  if (!modalRoot && typeof doc.createElement === "function") {
    modalRoot = doc.createElement("div");
    modalRoot.setAttribute("id", "modal-root");
    modalRoot.className = "exp-modal-root";
    if (doc.body && typeof doc.body.append === "function") doc.body.append(modalRoot);
  }
  const toastViewport = doc.querySelector("#toast-viewport");
  const searchTrigger = doc.querySelector("#search-trigger");
  const helpTrigger = doc.querySelector("#help-trigger");
  const favoriteViewButton = doc.querySelector("#favorite-view");
  const viewOverflowButton = doc.querySelector("#view-overflow");
  const viewMenu = doc.querySelector("#view-menu");
  const viewMenuExport = doc.querySelector("#view-menu-export");
  const viewExportMenu = doc.querySelector("#view-export-menu");

  const route = detectRoute(win);

  const state = {
    route,
    forcedLocation: null,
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
    authRequired: false,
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
    commandFeedback: null,
    history: null,
    historyVaultKey: null,
    historyPending: false,
    historyNotice: "",
    historyNoticeKind: "success",
    historyEvictionWarning: "",
    lifecyclePending: null,
    lifecyclePendingElements: [],
    lifecycleNotice: "",
    lifecycleNoticeKind: "info",
    lifecycleToast: null,
    lifecycleToastTimer: null,
    lifecycleSeq: 0,
    completeConfirm: null,
    deleteConfirm: null,
    treePending: null,
    inlineEditor: null,
    fieldEditor: null,
    fieldDrafts: new Map(),
    fieldBases: new Map(),
    fieldDraftTimer: null,
    fieldDraftTimerKey: null,
    fieldFeedback: new Map(),
    pendingFieldRecovery: null,
    nextId: 1,
    compact: false,
    drawerOpen: false,
    drawerOpener: null,
    sidebarCollapsed: false,
    sidebarVaultKey: null,
    selectedKeys: [],
    anchorKey: null,
    selectionOrder: [],
    selectionMeta: new Map(),
    selectionScope: null,
    selectionDialog: null,
    selectionBusy: false,
    bulkDialog: null,
    bulkPending: null,
    bulkSeq: 0,
    contextMenu: null,
    nodeButtons: new Map(),
    commandLog: [],
    domainParity: null,
    helpModel: null,
    localDrafts: new Map(),
    editBases: new Map(),
    drafts: [],
    draftStore: null,
    draftVaultKey: null,
    composer: null,
    composerSeq: 0,
    captureDraftTimer: null,
    captureFiles: [],
    captureNodes: [],
    vaultFileRevisions: {},
    draftsHydratedFor: null,
    draftTimer: null,
    draftTimerNodeId: null,
    draftCompareId: null,
    draftLoadError: null,
    draftWriteError: null,
    draftRefreshActive: false,
    draftReasserted: new Map(),
    mode: null,
    capabilities: null,
    workspace: null,
    viewError: null,
    viewLoading: false,
    detail: null,
    detailError: null,
    detailLoading: false,
    detailSeq: 0,
    detailMissingIds: new Set(),
    viewSeq: 0,
    loadingMore: false,
    loadMoreSeq: 0,
    peekOpen: false,
    peekFrames: [],
    peekStack: [],
    peekDetail: null,
    peekLoading: false,
    peekError: null,
    peekCurrentId: null,
    peekContext: null,
    peekRequestSeq: 0,
    peekPendingReturn: null,
    peekRenderedFrame: null,
    filterText: "",
    filterTimer: null,
    filterError: null,
    display: null,
    displayOverrides: {},
    displayModal: null,
    saveViewModal: null,
    saveViewOpener: null,
    saveViewReturnTarget: null,
    commandReturnTarget: null,
    viewMenuOpen: false,
    viewMenuSubmenu: false,
    savedViews: [],
    pagedDiagnostics: null,
    pagedDiagnosticsError: null,
    structurePicker: null,
    structurePending: false,
    structureFeedback: null,
    boardPending: null,
    boardPendingElements: [],
    boardWorkflowFiles: [],
    boardWorkflowVault: null,
    drag: null,
    dragPending: null,
    suppressClickAfterDrag: false,
    suppressClickTimer: null,
    search: {
      q: "",
      scope: "vault",
      hits: [],
      total: 0,
      truncated: false,
      hasMore: false,
      nextCursor: null,
      loading: false,
      error: null,
      seq: 0,
      cursor: null,
      timer: null,
    },
    returnView: null,
    pendingSelectId: null,
    pendingFocus: false,
    filterComposing: false,
    fallbackNotice: "",
    reloadError: null,
    lastRefreshFailure: null,
    reloading: false,
    keymapPrefs: {
      loadedFor: null,
      key: null,
      loaded: false,
      persisted: false,
      migrated: false,
      migratedFrom: null,
      baseline: null,
      savedDocument: null,
      loadErrors: [],
    },
    keymapDialogs: [],
    keymapDialog: null,
    keymapUi: {
      search: "",
      context: "all",
      activeCommandId: null,
      notice: "",
      binding: null,
      confirmAction: null,
      importState: null,
    },
  };

  const editTitleHome =
    editTitle && editTitle.parentNode && typeof editTitle.parentNode.append === "function"
      ? editTitle.parentNode
      : null;
  const editTitleHomeClass = editTitle ? editTitle.className || "exp-input" : "exp-input";

  if (!launch.stripped && launch.nextUrl) {
    state.forcedLocation = splitUrl(launch.nextUrl);
  }

  let engine = null;
  let keymap = null;
  let registry = null;
  let paletteModel = null;
  let domAdapter = null;
  let platform = "non-mac";
  let draftChannel = null;

  class RpcFailure extends Error {
    constructor(code, message, data) {
      super(message);
      this.code = code;
      this.data = data || null;
    }
  }

  const commandDispatcher = Modules.dispatcher.createCommandDispatcher({
    rpc: (method, params) => rpc(method, params),
    setTimeout: scheduleTimeout,
    clearTimeout: clearScheduledTimeout,
    createRetryKey: () => newRetryKey(),
  });
  const commandFeedbackReporter = {
    setStatus: (text) => setStatus(text),
    setStale: (message) => setStale(message),
    announce: (message) => announce(message),
    announceAssertive: (message) => announceAssertive(message),
    isConnected: () => state.connected,
    isAuthRequired: () => state.authRequired,
    disconnect: () => {
      state.connected = false;
    },
  };
  const historyStore = HistoryApi
    ? HistoryApi.createHistory()
    : {
        record: () => ({ recorded: false, evicted: [], evictedDeletes: [] }),
        configure: () => ({ evicted: [], evictedDeletes: [] }),
        peekUndo: () => null,
        peekRedo: () => null,
        commitUndo: () => null,
        commitRedo: () => null,
        clearRedo: () => {},
        clearUndo: () => {},
        reset: () => {},
        clearWarning: () => {},
        canUndo: () => false,
        canRedo: () => false,
        warning: () => "",
        warningKind: () => null,
        evictedDeletes: () => [],
        snapshot: () => ({ undo: [], redo: [], bytes: 0 }),
      };
  state.history = historyStore;

  function element(tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  const TITLE_TRIM_PATTERN =
    /^[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g;

  function trimTitleWhitespace(value) {
    return String(value || "").replace(TITLE_TRIM_PATTERN, "");
  }

  function utf8ByteLength(text) {
    const value = String(text || "");
    if (typeof TextEncoder === "function") return new TextEncoder().encode(value).length;
    return encodeURIComponent(value).replace(/%[0-9A-Fa-f]{2}|./g, "x").length;
  }

  function localIsoDate() {
    const date = now();
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function localDateTimeString() {
    const date = now();
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    const hour = String(date.getHours()).padStart(2, "0");
    const minute = String(date.getMinutes()).padStart(2, "0");
    return `${year}-${month}-${day} ${hour}:${minute}`;
  }

  function nodeKey(node) {
    return `${node.path}\u0000${node.byte_start}`;
  }

  function itemId(node) {
    return node.id || nodeKey(node);
  }

  function selectionMetaForNode(node, options) {
    if (!node) return null;
    const config = options || {};
    const id = itemId(node);
    const path = node.path ? String(node.path) : "";
    const revision = config.revision || null;
    return {
      id,
      title: node.title || "(untitled)",
      path,
      line: Number(node.line) || 0,
      revision: revision || null,
      node: { ...node },
    };
  }

  function rememberSelectionNode(node, options) {
    if (!node) return;
    const id = itemId(node);
    const existing = state.selectionMeta.get(id);
    const meta = selectionMetaForNode(node, { revision: options && options.revision });
    if (existing && existing.revision && !meta.revision) meta.revision = existing.revision;
    state.selectionMeta.set(id, meta);
  }

  function refreshSelectionMetaFromNodes(nodes) {
    const list = Array.isArray(nodes) ? nodes : currentNodes();
    const files =
      state.workspace && Array.isArray(state.workspace.files) ? state.workspace.files : [];
    const revisions = new Map();
    for (const file of files) {
      if (file && file.path) revisions.set(file.path, file.revision || null);
    }
    for (const node of list) {
      if (!node) continue;
      const id = itemId(node);
      if (!state.selectedKeys.includes(id)) continue;
      const path = node.path ? String(node.path) : "";
      rememberSelectionNode(node, {
        revision: revisions.get(path) || null,
      });
    }
  }

  function selectedTargetRevision(path) {
    const key = String(path || "");
    if (!key) return null;
    const workspace = state.workspace;
    if (workspace && Array.isArray(workspace.files)) {
      const file = workspace.files.find((entry) => entry && entry.path === key);
      if (file && file.revision) return String(file.revision);
    }
    const scope = state.selectionScope;
    if (scope && scope.fileRevisions && Object.prototype.hasOwnProperty.call(scope.fileRevisions, key)) {
      const sameSnapshot =
        !scope.snapshotRevision ||
        !workspace ||
        !workspace.snapshotRevision ||
        scope.snapshotRevision === workspace.snapshotRevision;
      if (sameSnapshot) return String(scope.fileRevisions[key]);
    }
    const metaRevision = Array.from(state.selectionMeta.values()).find(
      (entry) => entry && entry.path === key && entry.revision
    );
    if (metaRevision) return String(metaRevision.revision);
    return currentRevisionForPath(key);
  }

  function orderedSelectionIds() {
    const selected = state.selectedKeys.slice();
    if (selected.length === 0) return [];
    const result = [];
    const seen = new Set();
    const add = (id) => {
      if (!id || seen.has(id) || !selected.includes(id)) return;
      seen.add(id);
      result.push(id);
    };
    const workspace = state.workspace;
    if (workspace && Array.isArray(workspace.nodes)) {
      for (const node of workspace.nodes) add(itemId(node));
    }
    for (const id of state.selectionOrder || []) add(id);
    for (const id of selected) add(id);
    return result;
  }

  function selectionTargetFor(id) {
    const meta = state.selectionMeta.get(id) || null;
    const nodes = currentNodes();
    const node =
      nodes.find((candidate) => candidate && itemId(candidate) === id) ||
      (meta && meta.node ? meta.node : null);
    const path = node && node.path ? String(node.path) : meta ? String(meta.path || "") : "";
    const revision = selectedTargetRevision(path) || (meta && meta.revision) || null;
    return {
      id,
      title: node && node.title ? node.title : meta && meta.title ? meta.title : id,
      path,
      revision,
      node: node || null,
      meta,
      unloaded: !nodes.some((candidate) => candidate && itemId(candidate) === id),
    };
  }

  function orderedSelectedTargets() {
    return orderedSelectionIds().map(selectionTargetFor);
  }

  function setSelectionIds(ids, options) {
    const config = options || {};
    const source = Array.isArray(ids) ? ids : [];
    const unique = [];
    const seen = new Set();
    for (const raw of source) {
      const id = raw !== undefined && raw !== null ? String(raw) : "";
      if (!id || seen.has(id)) continue;
      seen.add(id);
      unique.push(id);
    }
    const nextMeta = new Map();
    for (const id of unique) {
      const existing = state.selectionMeta.get(id);
      const node = currentNodes().find((candidate) => candidate && itemId(candidate) === id);
      if (node) {
        const meta = selectionMetaForNode(node);
        if (existing && existing.revision && !meta.revision) meta.revision = existing.revision;
        nextMeta.set(id, meta);
      } else if (existing) {
        nextMeta.set(id, existing);
      } else {
        const scope = state.selectionScope;
        const fromScope =
          scope && Array.isArray(scope.nodes)
            ? scope.nodes.find((candidate) => candidate && itemId(candidate) === id)
            : null;
        if (fromScope) nextMeta.set(id, selectionMetaForNode(fromScope));
      }
    }
    state.selectedKeys = unique;
    state.selectionOrder = config.keepOrder && Array.isArray(config.order) ? config.order.slice() : unique.slice();
    state.selectionMeta = nextMeta;
    if (config.anchorId && unique.includes(config.anchorId)) {
      state.anchorKey = config.anchorId;
    } else if (!state.anchorKey || !unique.includes(state.anchorKey)) {
      state.anchorKey = unique.length > 0 ? unique[0] : null;
    }
    if (config.scope !== undefined) state.selectionScope = config.scope;
    if (unique.length === 0) {
      state.selectionScope = null;
      state.anchorKey = null;
    }
  }

  function clearSelectionState() {
    state.selectedKeys = [];
    state.selectionOrder = [];
    state.selectionMeta = new Map();
    state.selectionScope = null;
    state.anchorKey = null;
  }

  function invalidateQueryScopedState(reason, options) {
    const config = options || {};
    if (state.bulkPending) {
      announce("A bulk action is in progress; wait for its receipt before changing the view.");
      return false;
    }
    const hadPreview = Boolean(state.bulkDialog || state.selectionDialog);
    const hadSelection = state.selectedKeys.length > 0;
    if (hadPreview) {
      if (state.selectionDialog) closeSelectionDialog({ restoreFocus: false, closeLayer: true });
      if (state.bulkDialog) closeBulkDialog({ restoreFocus: false, closeLayer: true });
    }
    if (state.contextMenu) closeContextMenu({ restoreFocus: false, closeLayer: true });
    if (hadSelection) clearSelectionState();
    if (config.announce !== false && (hadPreview || hadSelection)) {
      const reasonText = String(reason || "the view changed");
      const what =
        hadPreview && hadSelection
          ? "Preview invalidated and selection cleared"
          : hadPreview
            ? "Preview invalidated"
            : "Selection cleared";
      announce(`${what} because ${reasonText}.`);
    }
    if (isPaged()) {
      refreshPagedSelectionDom();
      renderSelectionToolbar();
      updatePagedControls();
      syncEngineState();
    }
    return true;
  }

  function bulkActionDisabledReason(actionOrId) {
    const bulk = Modules.bulk;
    if (!bulk) return "Bulk actions are not available.";
    const action = typeof actionOrId === "string" ? bulk.action(actionOrId) : actionOrId;
    if (!action) return "Bulk action is not registered.";
    if (isConflictsRoute()) {
      return "Read-only conflicts view: bulk actions are not available.";
    }
    if (!isPaged()) return "Bulk actions are available on paged views only.";
    const caps = state.capabilities || {};
    const methods = capabilityMethods();
    if (caps.editing !== true || !methods.includes("mutations.retry_scope")) {
      return "Vault is read-only.";
    }
    if (!methods.includes("command.preview") || !methods.includes("batch.apply")) {
      return "Bulk preview/apply requires registered command.preview and batch.apply.";
    }
    if (!methods.includes(action.command)) {
      return `${action.label} is unavailable: this service does not provide ${action.command}.`;
    }
    if (!state.connected) return "Not connected to the local service.";
    if (state.stale) return "The view is stale; reload before changing the vault.";
    if (!state.retryScope) {
      return "Bulk actions require a retry scope; reload before trying again.";
    }
    if (titleEditorActive()) {
      return state.fieldEditor
        ? "Finish or cancel field editing before changing selected items."
        : "Finish or cancel title editing before changing selected items.";
    }
    if (state.boardPending) {
      return "Wait for the active board move to finish before changing selected items.";
    }
    if (state.structurePending) {
      return "Wait for the active structure edit to finish before changing selected items.";
    }
    if (state.treePending) {
      return "Wait for the active subtree edit to finish before changing selected items.";
    }
    if (titleSavePending()) {
      return "Wait for the current save to finish before changing selected items.";
    }
    if (composerPending() || composerMutationPending() || composerOpen()) {
      return "Wait for the active capture to finish before changing selected items.";
    }
    if (state.historyPending) {
      return "Wait for the active undo/redo step to finish before changing the vault.";
    }
    if (state.lifecyclePending) {
      return "Wait for the active status change to finish before changing the vault.";
    }
    if (state.bulkPending) {
      return "A bulk action is already in progress; wait for its receipt.";
    }
    const selected = state.selectedKeys.slice();
    if (selected.length === 0) return "Select at least one task first.";
    if (selected.length > bulk.MAX_BATCH_ITEMS) {
      return `batch.apply supports at most ${bulk.MAX_BATCH_ITEMS} items per request; ${selected.length} items are selected.`;
    }
    const targets = orderedSelectedTargets();
    for (const target of targets) {
      if (!target.id || String(target.id).includes("\u0000") || !target.node || !target.node.id) {
        return "This selection includes items without Org IDs or unmanaged items; bulk actions are unsupported.";
      }
      if (target.node.level !== undefined && Number(target.node.level) === 0) {
        return "This selection includes a file-level item; bulk actions require headline tasks.";
      }
      if (!target.path) return "Cannot find the source file for a selected item.";
      if (!target.revision) {
        return `Cannot find the file revision for ${target.path}; reload the view before bulk editing.`;
      }
    }
    return null;
  }

  function buildBulkReasons() {
    const reasons = {};
    if (!Modules.bulk) return reasons;
    for (const action of Modules.bulk.ACTIONS) {
      const reason = bulkActionDisabledReason(action);
      if (reason) reasons[action.id] = reason;
    }
    return reasons;
  }

  function ensureSelectionToolbar() {
    if (selectionToolbar) return selectionToolbar;
    if (typeof doc.createElement !== "function") return null;
    const toolbar = doc.createElement("section");
    toolbar.setAttribute("id", "selection-toolbar");
    toolbar.setAttribute("class", "exp-selection-toolbar");
    toolbar.setAttribute("role", "toolbar");
    toolbar.setAttribute("aria-label", "Selection actions");
    toolbar.setAttribute("hidden", "");
    const container = (view && view.parentNode) || doc.body || mainContent;
    if (container && typeof container.append === "function") container.append(toolbar);
    selectionToolbar = toolbar;
    return selectionToolbar;
  }

  function renderSelectionToolbar() {
    const toolbar = ensureSelectionToolbar();
    if (!toolbar) return;
    const visible =
      isPaged() &&
      !isConflictsRoute() &&
      !["detail", "search", "settings", "views", "placeholder", "inbox", "not-found", "help", "conflicts"].includes(
        state.route && state.route.kind
      );
    const count = state.selectedKeys.length;
    if (!visible || count === 0) {
      toolbar.hidden = true;
      if (typeof toolbar.setAttribute === "function") toolbar.setAttribute("hidden", "");
      if (typeof toolbar.replaceChildren === "function") toolbar.replaceChildren();
      return;
    }
    toolbar.hidden = false;
    if (typeof toolbar.removeAttribute === "function") {
      if (toolbar.hasAttribute && toolbar.hasAttribute("hidden")) toolbar.removeAttribute("hidden");
    } else {
      toolbar.hidden = false;
    }
    if (typeof toolbar.replaceChildren === "function") toolbar.replaceChildren();
    else toolbar.children = [];
    const workspace = state.workspace || {};
    const loadedCount = Array.isArray(workspace.nodes)
      ? workspace.nodes.length
      : Number(workspace.returned) || 0;
    const resultCount = Math.max(Number(workspace.total) || loadedCount, loadedCount);
    const counts = element("div", "exp-selection-counts");
    counts.setAttribute("role", "status");
    counts.setAttribute("aria-live", "polite");
    const checked = element("span", "exp-selection-checked", `${count} checked`);
    checked.id = "selection-checked-count";
    checked.setAttribute("data-count", String(count));
    const results = element("span", "exp-selection-results", `${resultCount} ${resultCount === 1 ? "result" : "results"}`);
    results.id = "selection-result-count";
    results.setAttribute("data-count", String(resultCount));
    counts.append(checked, element("span", "exp-selection-sep", " · "), results);
    if (loadedCount < resultCount) {
      counts.append(
        element("span", "exp-selection-loaded", ` · ${loadedCount} loaded`)
      );
    }
    toolbar.append(counts);
    const actions = element("div", "exp-selection-actions");
    actions.setAttribute("role", "group");
    actions.setAttribute("aria-label", "Bulk actions");
    const reasons = [];
    for (const actionDef of Modules.bulk ? Modules.bulk.ACTIONS : []) {
      const command = registry ? registry.get(actionDef.id) : null;
      const reason = bulkActionDisabledReason(actionDef);
      if (reason && !reasons.includes(reason)) reasons.push(reason);
      const label = actionDef.label;
      const button = element(
        "button",
        "exp-btn exp-btn-ghost exp-btn-sm exp-selection-action" + (actionDef.destructive ? " exp-selection-destructive" : ""),
        label
      );
      button.type = "button";
      button.id = `selection-action-${actionDef.id.replace(/\./g, "-")}`;
      button.setAttribute("data-bulk-action", actionDef.id);
      button.setAttribute("data-bulk-command", actionDef.command);
      button.setAttribute("data-reason", reason || "");
      if (reason) {
        button.disabled = true;
        button.setAttribute("disabled", "");
        button.setAttribute("aria-disabled", "true");
        button.setAttribute("title", reason);
        button.setAttribute("aria-label", `${label} (${reason})`);
      } else {
        button.disabled = false;
        button.setAttribute("aria-disabled", "false");
        button.setAttribute(
          "title",
          command ? command.title : actionDef.label
        );
        button.setAttribute("aria-label", `${label} for ${count} ${count === 1 ? "task" : "tasks"}`);
        button.addEventListener("click", () => {
          pointerInvoke(actionDef.id);
        });
      }
      actions.append(button);
    }
    const clearReason = state.bulkPending
      ? "A bulk action is in progress; wait for its receipt."
      : null;
    const clear = element("button", "exp-btn exp-btn-ghost exp-btn-sm exp-selection-clear", "Clear");
    clear.type = "button";
    clear.id = "selection-clear-button";
    clear.setAttribute("aria-label", "Clear selection");
    if (clearReason) {
      clear.disabled = true;
      clear.setAttribute("disabled", "");
      clear.setAttribute("aria-disabled", "true");
      clear.setAttribute("title", clearReason);
    } else {
      clear.addEventListener("click", () => pointerInvoke("selection.clear"));
    }
    actions.append(clear);
    toolbar.append(actions);
    if (state.bulkPending) {
      const pendingLabel = element(
        "span",
        "exp-selection-pending",
        state.bulkPending.saving ? "Applying…" : "Applying selection…"
      );
      pendingLabel.setAttribute("role", "status");
      pendingLabel.setAttribute("aria-live", "polite");
      toolbar.append(pendingLabel);
    }
    if (reasons.length > 0) {
      const reasonLine = element("p", "exp-selection-reason exp-field-hint", reasons[0]);
      reasonLine.id = "selection-reason";
      reasonLine.setAttribute("role", "status");
      toolbar.append(reasonLine);
    }
  }

  function ensureContextMenuHost() {
    if (contextMenuHost) return contextMenuHost;
    if (typeof doc.createElement !== "function") return null;
    const host = doc.createElement("div");
    host.setAttribute("id", "context-menu");
    host.setAttribute("class", "exp-context-menu");
    host.setAttribute("role", "menu");
    host.setAttribute("tabindex", "-1");
    host.setAttribute("hidden", "");
    const container = doc.body || doc.documentElement;
    if (container && typeof container.append === "function") container.append(host);
    contextMenuHost = host;
    return host;
  }

  function clearContextMenuAnchor() {
    if (contextMenuAnchor && typeof contextMenuAnchor.removeAttribute === "function") {
      contextMenuAnchor.removeAttribute("data-context-anchor");
    }
    contextMenuAnchor = null;
  }

  function contextMenuAnchorFromTarget(target) {
    let node = target;
    let guard = 0;
    while (node && guard < 12) {
      if (
        node.classList &&
        typeof node.classList.contains === "function" &&
        (node.classList.contains("exp-row") || node.classList.contains("exp-card-wrap"))
      ) {
        return node;
      }
      node = node.parentNode || null;
      guard += 1;
    }
    return null;
  }

  function contextMenuAnchorForNode(node) {
    if (!node) return null;
    const button = state.nodeButtons.get(nodeKey(node));
    if (!button) return null;
    const parent = button.parentNode || null;
    if (
      parent &&
      parent.classList &&
      typeof parent.classList.contains === "function" &&
      (parent.classList.contains("exp-row") || parent.classList.contains("exp-card-wrap"))
    ) {
      return parent;
    }
    return button;
  }

  function positionContextMenu(anchorElement) {
    if (!contextMenuHost) return;
    contextMenuHost.setAttribute("data-placement", "below");
    contextMenuHost.setAttribute("data-align", "start");
    const anchorRect =
      anchorElement && typeof anchorElement.getBoundingClientRect === "function"
        ? anchorElement.getBoundingClientRect()
        : null;
    const menuRect =
      typeof contextMenuHost.getBoundingClientRect === "function"
        ? contextMenuHost.getBoundingClientRect()
        : null;
    if (!anchorRect || !menuRect || !anchorRect.width || !menuRect.width) return;
    const viewportWidth = Number(win && win.innerWidth) || 0;
    const viewportHeight = Number(win && win.innerHeight) || 0;
    if (
      viewportHeight &&
      anchorRect.bottom + 4 + menuRect.height > viewportHeight - 8 &&
      anchorRect.top - 4 - menuRect.height >= 8
    ) {
      contextMenuHost.setAttribute("data-placement", "above");
    }
    if (
      viewportWidth &&
      anchorRect.left + menuRect.width > viewportWidth - 8 &&
      anchorRect.right - menuRect.width >= 8
    ) {
      contextMenuHost.setAttribute("data-align", "end");
    }
  }

  function closeContextMenu(options) {
    const config = options || {};
    const menu = state.contextMenu;
    if (!menu) return false;
    state.contextMenu = null;
    clearContextMenuAnchor();
    if (contextMenuHost) {
      contextMenuHost.hidden = true;
      if (typeof contextMenuHost.setAttribute === "function") {
        contextMenuHost.setAttribute("hidden", "");
        contextMenuHost.removeAttribute("data-placement");
        contextMenuHost.removeAttribute("data-align");
      }
      if (typeof contextMenuHost.replaceChildren === "function") contextMenuHost.replaceChildren();
    }
    if (config.closeLayer !== false && engine) {
      let top = typeof engine.topLayer === "function" ? engine.topLayer() : null;
      let guard = 0;
      while (top && guard < 4 && top.kind === "picker" && top.data && top.data.menu === "context") {
        engine.closeLayer({ restoreFocus: false });
        top = typeof engine.topLayer === "function" ? engine.topLayer() : null;
        guard += 1;
      }
    }
    if (config.restoreFocus !== false) {
      const target =
        (menu.returnKey && visibleEntries().find((entry) => entry.key === menu.returnKey)) ||
        (selectedNode() ? visibleEntries().find((entry) => entry.key === nodeKey(selectedNode())) : null) ||
        null;
      if (target) focusNodeByKey(target.key);
      else focusActiveOrView();
    }
    return true;
  }

  function treeMenuArgs(info) {
    if (!info) return {};
    const args = { nodeKey: info.nodeKey };
    if (info.nodeId) args.nodeId = info.nodeId;
    return args;
  }

  function contextMenuItems(targetNode) {
    const items = [];
    const node =
      targetNode ||
      (state.selectedKey !== null
        ? currentNodes().find((candidate) => nodeKey(candidate) === state.selectedKey) || null
        : null);
    const info = treeInfoForNode(node, isPaged() ? currentLayout() : "list", null);
    const args = treeMenuArgs(info);
    const duplicateReason = treeUnavailableReason("node.duplicate_subtree", info);
    const deleteMethod = treeMethodEnabled("node.delete_subtree")
      ? "node.delete_subtree"
      : treeMethodEnabled("node.delete")
        ? "node.delete"
        : "node.delete_subtree";
    const deleteReason = treeUnavailableReason(deleteMethod, info);
    const count = state.selectedKeys.length;
    for (const actionDef of Modules.bulk ? Modules.bulk.ACTIONS : []) {
      items.push({
        kind: "action",
        commandId: actionDef.id,
        label:
          count === 1
            ? actionDef.label
            : `${actionDef.label} (${count} selected)`,
        destructive: Boolean(actionDef.destructive),
        reason: bulkActionDisabledReason(actionDef),
      });
    }
    if (count > 0) {
      items.push({
        kind: "separator",
        commandId: null,
        label: "",
        reason: null,
      });
      items.push({
        kind: "action",
        commandId: "selection.clear",
        label: "Clear selection",
        destructive: false,
        reason: state.bulkPending
          ? "A bulk action is in progress; wait for its receipt."
          : null,
      });
    }
    items.push(
      { kind: "separator", commandId: null, label: "", reason: null },
      {
        kind: "action",
        commandId: "node.duplicate_subtree",
        label: "Duplicate task below",
        destructive: false,
        reason: duplicateReason,
        args,
      },
      {
        kind: "action",
        commandId: "clipboard.copyText",
        label: "Copy task text",
        destructive: false,
        reason: null,
        args,
      },
      {
        kind: "action",
        commandId: "node.delete",
        label: "Delete task or subtree…",
        destructive: true,
        reason: deleteReason,
        args,
      }
    );
    return items;
  }

  function openContextMenuForNode(node, options) {
    if (!isPaged() || isConflictsRoute() || !engine) return null;
    if (blockSelectionWhileEditing("Finish or cancel the active edit before opening selection actions.")) {
      return null;
    }
    if (state.bulkPending) {
      announce("A bulk action is in progress; wait for its receipt.");
      return null;
    }
    if (state.contextMenu) closeContextMenu({ restoreFocus: false, closeLayer: true });
    closeViewMenu({ restoreFocus: false });
    let targetNode = node || selectedNode();
    if (!targetNode) {
      const entries = visibleEntries();
      targetNode = entries.length > 0 ? entries[0].node : null;
    }
    if (!targetNode) {
      announce("Select a task before opening the context menu.");
      return null;
    }
    const targetId = itemId(targetNode);
    const targetKey = nodeKey(targetNode);
    if (!state.selectedKeys.includes(targetId)) {
      setSelectionIds([targetId], { anchorId: targetId });
      state.selectedKey = targetKey;
      state.editNotice = "";
      setTitleFeedback("");
      if (editTitle && !titleEditorActive()) editTitle.value = targetNode.title || "";
      announce("Selection: 1 item.");
    } else {
      state.selectedKey = targetKey;
      if (editTitle && !titleEditorActive()) editTitle.value = targetNode.title || "";
    }
    rememberSelectionNode(targetNode, { revision: selectedTargetRevision(targetNode.path) });
    refreshSelectionSurface();
    const host = ensureContextMenuHost();
    if (!host) return null;
    const items = contextMenuItems(targetNode);
    const count = state.selectedKeys.length;
    const noun = count === 1 ? "task" : "tasks";
    host.replaceChildren();
    host.setAttribute("aria-label", `Actions for ${count} selected ${noun}`);
    host.removeAttribute("hidden");
    host.hidden = false;
    const heading = element(
      "div",
      "exp-context-menu-heading",
      `${count} selected ${noun}`
    );
    heading.setAttribute("role", "presentation");
    host.append(heading);
    const activeId =
      doc.activeElement && doc.activeElement !== doc.body
        ? typeof doc.activeElement.getAttribute === "function"
          ? doc.activeElement.getAttribute("id")
          : null
        : null;
    const buttons = [];
    items.forEach((item, index) => {
      if (item.kind === "separator") {
        const sep = element("div", "exp-context-menu-separator");
        sep.setAttribute("role", "separator");
        host.append(sep);
        return;
      }
      const button = element(
        "button",
        "exp-context-menu-item" +
          (item.destructive ? " exp-context-menu-destructive" : "") +
          (item.reason ? " is-disabled" : ""),
        item.label
      );
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.setAttribute("data-focus-key", `context:item-${index}`);
      button.setAttribute("data-command-id", item.commandId);
      if (item.reason) {
        button.setAttribute("aria-disabled", "true");
        button.setAttribute("title", item.reason);
        button.setAttribute("aria-label", `${item.label} (${item.reason})`);
      } else {
        button.setAttribute("aria-disabled", "false");
      }
      const activate = () => {
        if (item.reason) {
          announce(item.reason);
          return;
        }
        const args = item.args || {};
        closeContextMenu({ restoreFocus: true, closeLayer: true });
        pointerInvoke(item.commandId, args);
      };
      button.addEventListener("click", activate);
      buttons.push(button);
      host.append(button);
    });
    const anchorElement =
      (options && options.anchorTarget && contextMenuAnchorFromTarget(options.anchorTarget)) ||
      contextMenuAnchorForNode(targetNode);
    clearContextMenuAnchor();
    contextMenuAnchor = anchorElement || null;
    if (contextMenuAnchor && typeof contextMenuAnchor.setAttribute === "function") {
      contextMenuAnchor.setAttribute("data-context-anchor", "true");
    }
    positionContextMenu(contextMenuAnchor);
    state.contextMenu = {
      items,
      returnKey: targetKey,
      openerId: activeId,
      anchorElement: contextMenuAnchor,
      trigger: options && options.trigger ? options.trigger : "pointer",
    };
    if (engine) {
      const top = typeof engine.topLayer === "function" ? engine.topLayer() : null;
      if (!top || top.kind !== "picker" || !top.data || top.data.menu !== "context") {
        engine.openLayer({
          kind: "picker",
          scope: "modal",
          returnTarget: currentReturnTarget(),
          data: { menu: "context" },
        });
      }
    }
    const enabled = buttons.find((button) => button.getAttribute("aria-disabled") !== "true");
    const focusTarget = enabled || buttons[0] || host;
    if (typeof focusTarget.focus === "function") focusTarget.focus();
    announce(`Actions for ${count} selected ${noun}.`);
    return state.contextMenu;
  }

  function handleContextMenuKeydown(event) {
    if (!state.contextMenu || !event) return;
    const host = contextMenuHost;
    const buttons = host
      ? Array.from(host.children || []).filter(
          (child) => child.getAttribute && child.getAttribute("role") === "menuitem"
        )
      : [];
    const key = event.key;
    if (key === "ArrowDown" || key === "ArrowUp") {
      if (typeof event.preventDefault === "function") event.preventDefault();
      if (buttons.length === 0) return;
      const current = buttons.indexOf(doc.activeElement);
      let next;
      if (current < 0) next = key === "ArrowDown" ? 0 : buttons.length - 1;
      else next = (current + (key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
      if (typeof buttons[next].focus === "function") buttons[next].focus();
      return;
    }
    if (key === "Home" || key === "End") {
      if (typeof event.preventDefault === "function") event.preventDefault();
      if (buttons.length > 0) {
        const target = key === "Home" ? buttons[0] : buttons[buttons.length - 1];
        if (typeof target.focus === "function") target.focus();
      }
      return;
    }
    if (key === "Enter" || key === " " || key === "Spacebar") {
      if (typeof event.preventDefault === "function") event.preventDefault();
      if (buttons.includes(doc.activeElement)) {
        if (typeof doc.activeElement.click === "function") doc.activeElement.click();
      }
      return;
    }
    if (key === "Escape") {
      if (typeof event.preventDefault === "function") event.preventDefault();
      closeContextMenu({ restoreFocus: true });
      return;
    }
    if (key === "Tab") {
      closeContextMenu({ restoreFocus: false });
    }
  }

  function ensureSelectionModalLayer() {
    if (!engine) return;
    const top = typeof engine.topLayer === "function" ? engine.topLayer() : null;
    if (top && top.kind === "modal" && top.data && top.data.modalKind === "selection") return;
    if (top && top.kind === "modal" && top.data && top.data.modalKind === "bulk") return;
    engine.openLayer({
      kind: "modal",
      scope: "modal",
      returnTarget: currentReturnTarget(),
      data: { modalKind: "selection" },
    });
  }

  function openSelectionDialog(dialog) {
    state.selectionDialog = dialog;
    state.modalFocusKey = "selection:cancel";
    ensureSelectionModalLayer();
    renderModal();
    syncBackgroundInert();
    updatePagedControls();
  }

  function closeSelectionDialog(options) {
    const config = options || {};
    state.selectionDialog = null;
    state.selectionBusy = false;
    state.modalFocusKey = null;
    if (modalRoot && typeof modalRoot.replaceChildren === "function") modalRoot.replaceChildren();
    syncBackgroundInert();
    if (engine && config.closeLayer !== false) {
      const top = typeof engine.topLayer === "function" ? engine.topLayer() : null;
      if (top && top.kind === "modal" && top.data && top.data.modalKind === "selection") {
        engine.closeLayer({ restoreFocus: config.restoreFocus !== false });
      }
    }
    updatePagedControls();
    if (config.restoreFocus !== false) focusActiveOrView();
  }

  function applySelectionFromNodes(nodes, scope) {
    const list = [];
    const seen = new Set();
    for (const node of Array.isArray(nodes) ? nodes : []) {
      if (!node) continue;
      const id = itemId(node);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      list.push(node);
      const path = node.path ? String(node.path) : "";
      const revision =
        scope && scope.fileRevisions && path ? scope.fileRevisions[path] : null;
      rememberSelectionNode(node, { revision });
    }
    const ids = list.map((node) => itemId(node));
    state.selectionScope = scope || null;
    setSelectionIds(ids, {
      anchorId: state.anchorKey && ids.includes(state.anchorKey) ? state.anchorKey : ids[0] || null,
      scope: scope || null,
    });
    state.selectedKey =
      state.selectedKey && visibleEntries().some((entry) => entry.key === state.selectedKey)
        ? state.selectedKey
        : list.length > 0
          ? nodeKey(list[0])
          : state.selectedKey;
    refreshSelectionSurface();
    focusActiveOrView();
  }

  function selectionScopeDescription(workspace) {
    const label = (workspace && workspace.label) || "this view";
    const filter = state.filterText.trim();
    return filter
      ? `${label} with filter “${filter}” (${workspace ? workspace.query : ""})`
      : `${label} (${workspace ? workspace.query : ""})`;
  }

  async function resolveAllSelectionNodes(expectedTotal) {
    if (state.stale) return { ok: false, reason: "The view is stale; reload before resolving all results." };
    const workspace = state.workspace;
    if (!workspace) return { ok: false, reason: "No view is loaded." };
    const nodes = Array.isArray(workspace.nodes) ? workspace.nodes.slice() : [];
    const fileRevisions = {};
    for (const file of Array.isArray(workspace.files) ? workspace.files : []) {
      if (file && file.path && file.revision) fileRevisions[file.path] = String(file.revision);
    }
    let revision = workspace.snapshotRevision || workspace.knownRevision || null;
    let cursor = workspace.hasMore ? workspace.nextCursor : null;
    const spec = workspace.spec;
    if (!workspace.hasMore || !cursor) {
      return {
        ok: true,
        nodes,
        fileRevisions,
        snapshotRevision: revision,
      };
    }
    if (!spec) return { ok: false, reason: "The current view cannot be resolved for select all." };
    const today = workspace.today || localIsoDate();
    const limit =
      Number(workspace.raw && workspace.raw.limit) ||
      Modules.workspace.limitFrom(state.capabilities, "view_page_default", 50);
    let pages = 0;
    while (cursor) {
      if (pages > 1000) {
        return { ok: false, reason: "Too many result pages to resolve at one revision." };
      }
      pages += 1;
      const params = Modules.workspace.buildViewQueryParams(spec, {
        today,
        filter: state.filterText,
        display: state.display,
        limit,
        cursor,
      });
      let response;
      try {
        response = await rpc("view.query", params);
      } catch (error) {
        return {
          ok: false,
          reason:
            error instanceof RpcFailure
              ? error.message
              : `Could not resolve remaining results: ${error && error.message ? error.message : "request failed"}.`,
        };
      }
      if (!response || response.unchanged) {
        return { ok: false, reason: "The view changed while resolving all results." };
      }
      const nextRevision = response.snapshot_revision || response.known_revision || null;
      if (revision && nextRevision && nextRevision !== revision) {
        return { ok: false, reason: "The vault changed while resolving all results." };
      }
      if (!revision && nextRevision) revision = nextRevision;
      if (
        expectedTotal !== null &&
        expectedTotal !== undefined &&
        response.total !== undefined &&
        Number(response.total) !== Number(expectedTotal)
      ) {
        return { ok: false, reason: "The result set changed while resolving all results." };
      }
      for (const file of Array.isArray(response.files) ? response.files : []) {
        if (!file || !file.path || !file.revision) continue;
        const known = fileRevisions[file.path];
        if (known && String(known) !== String(file.revision)) {
          return { ok: false, reason: `File revision changed for ${file.path}.` };
        }
        fileRevisions[file.path] = String(file.revision);
      }
      const pageNodes = Modules.workspace.responseNodes(response);
      const seen = new Set(nodes.map((node) => itemId(node)));
      for (const node of pageNodes) {
        const id = itemId(node);
        if (seen.has(id)) continue;
        seen.add(id);
        nodes.push(node);
      }
      if (response.has_more && response.next_cursor) {
        cursor = response.next_cursor;
      } else {
        cursor = null;
      }
    }
    return { ok: true, nodes, fileRevisions, snapshotRevision: revision };
  }

  async function performSelectAllResolved(options) {
    const config = options || {};
    const workspace = state.workspace;
    const scopeLabel = selectionScopeDescription(workspace);
    if (!workspace) return { kind: "unavailable", reason: "No view is loaded." };
    const total = Math.max(Number(workspace.total) || 0, (workspace.nodes || []).length);
    const resolved = await resolveAllSelectionNodes(total);
    if (!resolved.ok) {
      const loadedCount = Array.isArray(workspace.nodes) ? workspace.nodes.length : 0;
      const next = {
        kind: "loaded-subset",
        total,
        loadedCount,
        label: workspace.label,
        query: workspace.query,
        filter: state.filterText || "",
        scopeLabel,
        reason: resolved.reason || "All results could not be resolved at one revision.",
      };
      if (state.selectionDialog && state.selectionDialog.kind === "confirm-scope") {
        state.selectionDialog = next;
        state.modalFocusKey = "selection:loaded-cancel";
        renderModal();
      } else {
        openSelectionDialog(next);
      }
      announce(
        `Could not resolve all ${total} results. ${resolved.reason || "Only the loaded subset is available."}`
      );
      return { kind: "unavailable", reason: resolved.reason, loadedCount, total };
    }
    if (config.closeDialog) closeSelectionDialog({ restoreFocus: false });
    const scope = {
      kind: "query",
      query: workspace.query,
      filter: state.filterText || "",
      label: workspace.label,
      snapshotRevision: resolved.snapshotRevision,
      fileRevisions: resolved.fileRevisions,
      total,
    };
    applySelectionFromNodes(resolved.nodes, scope);
    const count = state.selectedKeys.length;
    const suffix = state.filterText.trim() ? ` matching filter “${state.filterText.trim()}”` : "";
    announce(`Selected all ${count} results in ${workspace.label}${suffix}.`);
    return { kind: "selected", count, scope };
  }

  function handleSelectAllCommand(config) {
    if (blockSelectionWhileEditing()) return;
    const bulkReason = state.bulkPending
      ? "A bulk action is in progress; wait for its receipt."
      : null;
    if (bulkReason) {
      announce(bulkReason);
      return { kind: "disabled", reason: bulkReason };
    }
    if (!isPaged()) {
      const entries = visibleEntries();
      if (entries.length > 200) {
        announce("Select all requires confirmation for more than 200 items.");
        return { kind: "confirm-required" };
      }
      state.selectedKeys = entries.map((entry) => entry.id);
      state.selectionOrder = state.selectedKeys.slice();
      state.anchorKey = entries.length > 0 ? entries[0].id : null;
      refreshSelectionSurface();
      focusActiveOrView();
      announce(`Selected all ${state.selectedKeys.length} visible items.`);
      return;
    }
    const workspace = state.workspace;
    if (!workspace) {
      announce("No view is loaded.");
      return { kind: "unavailable" };
    }
    const nodes = Array.isArray(workspace.nodes) ? workspace.nodes : [];
    if (nodes.length === 0 && !workspace.hasMore) {
      announce("No items in this view.");
      return { kind: "empty" };
    }
    const total = Math.max(Number(workspace.total) || 0, nodes.length);
    const scopeLabel = selectionScopeDescription(workspace);
    if (total > 200) {
      openSelectionDialog({
        kind: "confirm-scope",
        total,
        loadedCount: nodes.length,
        label: workspace.label,
        query: workspace.query,
        filter: state.filterText || "",
        scopeLabel,
      });
      return { kind: "confirm-scope", total };
    }
    if (!workspace.hasMore || !workspace.nextCursor || nodes.length >= total) {
      const scope = {
        kind: "query",
        query: workspace.query,
        filter: state.filterText || "",
        label: workspace.label,
        snapshotRevision: workspace.snapshotRevision || workspace.knownRevision || null,
        fileRevisions: (() => {
          const map = {};
          for (const file of Array.isArray(workspace.files) ? workspace.files : []) {
            if (file && file.path && file.revision) map[file.path] = String(file.revision);
          }
          return map;
        })(),
        total,
      };
      applySelectionFromNodes(nodes, scope);
      const suffix = state.filterText.trim() ? ` matching filter “${state.filterText.trim()}”` : "";
      announce(`Selected all ${nodes.length} results in ${workspace.label}${suffix}.`);
      return { kind: "selected", count: nodes.length };
    }
    announce(`Resolving all ${total} results in ${workspace.label} at one revision…`);
    return performSelectAllResolved({ closeDialog: false });
  }

  async function confirmSelectionDialog(confirmed) {
    const dialog = state.selectionDialog;
    if (!dialog) return;
    if (!confirmed) {
      closeSelectionDialog({ restoreFocus: true });
      announce("Select all cancelled.");
      return;
    }
    if (state.selectionBusy) return;
    state.selectionBusy = true;
    if (dialog.kind === "confirm-scope") {
      dialog.busy = true;
      state.modalFocusKey = "selection:cancel";
      renderModal();
      const outcome = await performSelectAllResolved({ closeDialog: true });
      state.selectionBusy = false;
      if (outcome.kind === "selected") {
        if (state.selectionDialog) closeSelectionDialog({ restoreFocus: false });
        focusActiveOrView();
      }
      return;
    }
    if (dialog.kind === "loaded-subset") {
      const workspace = state.workspace;
      const nodes = workspace && Array.isArray(workspace.nodes) ? workspace.nodes.slice() : [];
      const scope = {
        kind: "loaded",
        query: workspace ? workspace.query : "",
        filter: state.filterText || "",
        label: workspace ? workspace.label : "",
        snapshotRevision: workspace ? workspace.snapshotRevision || workspace.knownRevision || null : null,
        fileRevisions: (() => {
          const map = {};
          for (const file of workspace && Array.isArray(workspace.files) ? workspace.files : []) {
            if (file && file.path && file.revision) map[file.path] = String(file.revision);
          }
          return map;
        })(),
        total: nodes.length,
      };
      closeSelectionDialog({ restoreFocus: false });
      applySelectionFromNodes(nodes, scope);
      state.selectionBusy = false;
      focusActiveOrView();
      announce(`Selected the ${nodes.length} loaded results only.`);
    }
  }

  function ensureBulkModalLayer() {
    if (!engine) return;
    const top = typeof engine.topLayer === "function" ? engine.topLayer() : null;
    if (top && top.kind === "modal" && top.data && top.data.modalKind === "bulk") {
      engine.updateTopLayerData({ pending: Boolean(state.bulkPending) });
      return;
    }
    if (top && top.kind === "modal") engine.closeLayer({ restoreFocus: false });
    engine.openLayer({
      kind: "modal",
      scope: "modal",
      returnTarget: currentReturnTarget(),
      data: { modalKind: "bulk", pending: false },
    });
  }

  function syncBulkModalPending(pending) {
    if (!engine || typeof engine.updateTopLayerData !== "function") return;
    const top = typeof engine.topLayer === "function" ? engine.topLayer() : null;
    if (top && top.kind === "modal" && top.data && top.data.modalKind === "bulk") {
      engine.updateTopLayerData({ pending: Boolean(pending) });
    }
  }

  function captureBulkContext() {
    const workspace = state.workspace;
    const targets = orderedSelectedTargets().map((target) => ({
      ...target,
      node: target.node ? { ...target.node } : null,
      meta: target.meta ? { ...target.meta } : null,
    }));
    const fileRevisions = {};
    for (const target of targets) {
      if (target.path && target.revision) fileRevisions[target.path] = String(target.revision);
    }
    return {
      targets,
      selectionIds: state.selectedKeys.slice(),
      order: orderedSelectionIds(),
      scopeLabel: selectionScopeDescription(workspace),
      fileRevisions,
      snapshotRevision: workspace
        ? workspace.snapshotRevision || workspace.knownRevision || null
        : null,
    };
  }

  function openBulkActionDialog(actionId) {
    const bulk = Modules.bulk;
    if (!bulk) return { kind: "disabled", reason: "Bulk actions are not available." };
    const action = bulk.action(actionId);
    const reason = bulkActionDisabledReason(action);
    if (reason) {
      announce(reason);
      return { kind: "disabled", reason };
    }
    if (state.bulkPending) return { kind: "blocked" };
    if (state.contextMenu) closeContextMenu({ restoreFocus: false });
    const context = captureBulkContext();
    if (context.targets.length === 0) {
      const message = "Select at least one task first.";
      announce(message);
      return { kind: "disabled", reason: message };
    }
    const today = (state.workspace && state.workspace.today) || localIsoDate();
    const dialog = {
      token: ++state.bulkSeq,
      actionId: action.id,
      phase: action.requiresInput ? "pick" : "previewing",
      value: bulk.initialValue(action, context.targets),
      error: null,
      errorMessage: "",
      staleMessage: "",
      today,
      targets: context.targets,
      selectionIds: context.selectionIds,
      scopeLabel: context.scopeLabel,
      fileRevisions: context.fileRevisions,
      snapshotRevision: context.snapshotRevision,
      preview: null,
      receipts: null,
      batchResult: null,
      stopped: false,
      confirmIdentity: false,
      savingVisible: false,
      composing: false,
      uncertain: false,
      refreshFailed: false,
      historyEntryId: null,
      historyOutcome: null,
    };
    state.bulkDialog = dialog;
    state.modalFocusKey = action.requiresInput ? "bulk:input" : "bulk:cancel";
    ensureBulkModalLayer();
    renderModal();
    syncBackgroundInert();
    updatePagedControls();
    if (action.requiresInput) {
      modeFocusInput("bulk-input");
      return { kind: "dialog", phase: "pick", dialog };
    }
    return runBulkPreview(dialog);
  }

  function modeFocusInput(id) {
    if (!modalRoot || typeof modalRoot.querySelector !== "function") return;
    const input = modalRoot.querySelector(`#${id}`);
    if (input && typeof input.focus === "function") input.focus();
  }

  async function runBulkPreview(dialog) {
    if (!dialog || state.bulkDialog !== dialog) return { kind: "ignored" };
    const bulk = Modules.bulk;
    const action = bulk ? bulk.action(dialog.actionId) : null;
    if (!action) return { kind: "disabled", reason: "Bulk action is not registered." };
    if (action.requiresInput) {
      const validation = bulk.validateInput(action, dialog.value, {
        today: dialog.today || (state.workspace && state.workspace.today) || localIsoDate(),
      });
      if (!validation.ok) {
        dialog.error = validation.error;
        dialog.errorMessage = "";
        state.modalFocusKey = "bulk:input";
        renderModal();
        announce(validation.error);
        return { kind: "validation", error: validation.error };
      }
      dialog.value = validation.value;
    }
    const token = ++state.bulkSeq;
    dialog.token = token;
    dialog.phase = "previewing";
    dialog.error = null;
    dialog.errorMessage = "";
    dialog.staleMessage = "";
    dialog.confirmIdentity = false;
    state.modalFocusKey = "bulk:cancel";
    renderModal();
    const targets = dialog.targets.slice();
    const previews = await Promise.all(
      targets.map(async (target) => {
        try {
          const item = bulk.buildItem(action, target, dialog.value);
          const preview = await rpc("command.preview", {
            command: action.command,
            params: item.params,
          });
          return { target, item, preview };
        } catch (error) {
          const info =
            error instanceof RpcFailure
              ? { code: error.code, message: error.message, data: error.data || null }
              : {
                  code: null,
                  message: error && error.message ? error.message : "Preview request failed.",
                  transport: true,
                };
          return { target, item: null, error: info };
        }
      })
    );
    if (state.bulkDialog !== dialog || dialog.token !== token) return { kind: "ignored" };
    const stale = previews.find((entry) => entry.error && entry.error.code === -32003);
    if (stale) {
      const message =
        "This file changed since the preview. Nothing was written. Reload latest to preview fresh bytes, or cancel.";
      dialog.phase = "stale";
      dialog.staleMessage = message;
      dialog.errorMessage = "";
      if (state.bulkDialog === dialog) {
        setStale(message);
        announceAssertive(message);
        renderModal();
        updatePagedControls();
        syncEngineState();
      }
      return { kind: "stale", error: stale.error };
    }
    const summary = bulk.combinePreview(
      action,
      targets,
      previews.map((entry) => ({
        target: entry.target,
        preview: entry.preview || null,
        error: entry.error || null,
      }))
    );
    dialog.preview = summary;
    dialog.phase = "preview";
    dialog.error = null;
    dialog.errorMessage = "";
    dialog.staleMessage = "";
    state.modalFocusKey = "bulk:cancel";
    const counts = summary.counts;
    renderModal();
    announce(
      `Preview ready: ${counts.changed} changed, ${counts.unchanged} unchanged, ${counts.refused} refused.`
    );
    return { kind: "preview", preview: summary };
  }

  function bulkPreviewApplyDisabledReason(dialog) {
    if (!dialog) return "Preview the selection before applying.";
    const bulk = Modules.bulk;
    const action = bulk ? bulk.action(dialog.actionId) : null;
    if (!action) return "Bulk action is not registered.";
    if (state.bulkPending) return "A bulk action is already in progress; wait for its receipt.";
    if (dialog.phase === "stale") return "Reload latest before applying; nothing was written.";
    if (dialog.phase !== "preview" || !dialog.preview) {
      return "Preview the entire selection before applying.";
    }
    const preview = dialog.preview;
    if (preview.counts.refused > 0) {
      const noun = preview.counts.refused === 1 ? "item" : "items";
      return `Preview refused for ${preview.counts.refused} ${noun}; resolve or remove refused items before applying. Nothing has been written.`;
    }
    if (!preview.changed || preview.counts.changed === 0) {
      return "No changes to apply; every selected item already matches this preview.";
    }
    if (preview.requiresIdentityConfirm && !dialog.confirmIdentity) {
      return `Confirm the ${action.label.toLowerCase()} identity summary (${preview.targetCount} ${preview.targetCount === 1 ? "task" : "tasks"}) before applying.`;
    }
    return bulkActionDisabledReason(action);
  }

  function handleBulkApplied(dialog, action, result) {
    if (!dialog || state.bulkDialog !== dialog) return;
    const bulk = Modules.bulk;
    const receipts = bulk.receiptsFromBatch(dialog.targets, result || {});
    dialog.receipts = receipts;
    dialog.batchResult = result || {};
    dialog.stopped = Boolean(result && result.stopped);
    const unresolved = receipts
      .filter((receipt) => receipt.status !== "applied")
      .map((receipt) => receipt.id);
    const previousOrder = orderedSelectionIds();
    const keepOrder = previousOrder.filter((id) => unresolved.includes(id));
    setSelectionIds(unresolved, { keepOrder: true, order: keepOrder });
    if (unresolved.length === 0) {
      state.selectionOrder = [];
      state.selectionMeta = new Map();
      state.selectionScope = null;
      state.anchorKey = null;
    }
    const files = bulk.combineBatchFiles(result && result.results ? result.results : []);
    if (result && result.changed !== false && files.length > 0) {
      const label = bulk.historyLabel(action, receipts);
      const outcome = recordAppliedMutation(
        "batch.apply",
        {
          changed: true,
          files,
          undo_token: result.undo_token,
        },
        {
          label,
          targetId: dialog.targets[0] ? dialog.targets[0].id : null,
          delete: action.command === "node.delete",
          destructive: Boolean(action.destructive || action.command === "node.delete"),
        }
      );
      dialog.historyEntryId = outcome && outcome.entry ? outcome.entry.id : null;
      dialog.historyOutcome = outcome || null;
    } else {
      dialog.historyEntryId = null;
      dialog.historyOutcome = null;
    }
    refreshPagedSelectionDom();
    renderSelectionToolbar();
    updatePagedControls();
    syncEngineState();
  }

  function handleBulkDispatchState(dialog, action, feedback) {
    if (feedback.reconciled) return;
    const phase = feedback.phase;
    const current = state.bulkDialog === dialog;
    if (!current) return;
    if (phase === "pending" || phase === "saving") {
      if (state.bulkPending) state.bulkPending.saving = phase === "saving";
      dialog.phase = "applying";
      dialog.savingVisible = phase === "saving";
      state.modalFocusKey = "bulk:heading";
      renderModal();
      updatePagedControls();
      syncEngineState();
      return;
    }
    if (phase === "acknowledged") {
      dialog.phase = "refreshing";
      dialog.savingVisible = false;
      if (state.bulkPending) state.bulkPending.saving = false;
      state.modalFocusKey = "bulk:heading";
      renderModal();
      updatePagedControls();
      syncEngineState();
      return;
    }
    if (phase === "confirmed") {
      const result = feedback.result || dialog.batchResult || {};
      const receipts = dialog.receipts || Modules.bulk.receiptsFromBatch(dialog.targets, result);
      dialog.receipts = receipts;
      const counts = Modules.bulk.countReceipts(receipts);
      state.bulkPending = null;
      refreshPagedSelectionDom();
      dialog.refreshing = false;
      dialog.savingVisible = false;
      const stopped = Boolean(dialog.stopped || (result && result.stopped));
      const staleRejected =
        counts.staleRejected > 0 || receipts.some((receipt) => receipt.code === -32003);
      const conflictStopped = stopped && staleRejected;
      if (conflictStopped && counts.applied === 0) {
        dialog.phase = "stale";
        dialog.staleMessage =
          "Batch refused; files changed or a target is stale. Nothing was written. Selection and preview were preserved. Reload latest to preview fresh bytes.";
        state.modalFocusKey = "bulk:reload";
        setStale(dialog.staleMessage);
        announceAssertive(dialog.staleMessage);
        renderModal();
      } else {
        dialog.phase = "result";
        if (conflictStopped) {
          const message = `Batch stopped: ${counts.applied} applied, ${counts.rejected} rejected, ${counts.unattempted} not attempted. Applied items were not replayed; unresolved items stay selected. Reload before retrying.`;
          dialog.staleMessage = message;
          setStale(message);
          announceAssertive(message);
        } else if (counts.rejected > 0 || counts.unattempted > 0 || counts.unknown > 0) {
          const message = `Batch result: ${counts.applied} applied, ${counts.rejected} rejected, ${counts.unattempted} not attempted, ${counts.unknown} unknown. Unresolved items stay selected.`;
          dialog.staleMessage = counts.unknown > 0 ? message : "";
          if (counts.unknown > 0) {
            setStale(message);
            announceAssertive(message);
          } else {
            announce(message);
          }
        } else {
          const message = `Applied ${counts.changed} ${counts.changed === 1 ? "change" : "changes"} to ${counts.applied} ${counts.applied === 1 ? "task" : "tasks"}${counts.unchanged ? ` (${counts.unchanged} unchanged)` : ""}.`;
          dialog.staleMessage = "";
          announce(message);
        }
        if (dialog.historyEntryId) {
          showLifecycleToast({
            title: Modules.bulk.historyLabel(action, receipts),
            body: `${counts.applied} ${counts.applied === 1 ? "task" : "tasks"} applied`,
            actionLabel: "Undo",
            historyEntryId: dialog.historyEntryId,
          });
        }
        state.modalFocusKey =
          dialog.staleMessage || dialog.uncertain || dialog.refreshFailed
            ? dialog.historyEntryId
              ? "bulk:undo"
              : "bulk:reload"
            : dialog.historyEntryId
              ? "bulk:undo"
              : "bulk:close";
        renderModal();
      }
      syncBulkModalPending(false);
      if (engine && typeof engine.updateTopLayerData === "function") {
        const top = typeof engine.topLayer === "function" ? engine.topLayer() : null;
        if (top && top.kind === "modal" && top.data && top.data.modalKind === "bulk") {
          engine.updateTopLayerData({ pending: false });
        }
      }
      updatePagedControls();
      syncEngineState();
      return;
    }
    if (phase === "stale" || phase === "retry-conflict") {
      state.bulkPending = null;
      refreshPagedSelectionDom();
      dialog.refreshing = false;
      dialog.savingVisible = false;
      dialog.phase = "stale";
      dialog.receipts = null;
      dialog.staleMessage =
        phase === "stale"
          ? "This file changed; the batch was refused with nothing written. Selection and preview were preserved. Reload latest to preview fresh bytes."
          : "Batch refused by a retry conflict; reload before trying again. Nothing was written.";
      state.modalFocusKey = "bulk:reload";
      setStale(dialog.staleMessage);
      announceAssertive(dialog.staleMessage);
      renderModal();
      syncBulkModalPending(false);
      updatePagedControls();
      syncEngineState();
      return;
    }
    if (phase === "uncertain") {
      state.bulkPending = null;
      refreshPagedSelectionDom();
      dialog.refreshing = false;
      dialog.savingVisible = false;
      const message =
        "We couldn’t confirm the batch. Check the file before trying again. Reload to check; selection stays preserved and nothing is replayed automatically.";
      dialog.phase = "result";
      dialog.uncertain = true;
      dialog.staleMessage = message;
      dialog.receipts = Modules.bulk.unknownReceipts(dialog.targets, message);
      dialog.historyEntryId = null;
      state.modalFocusKey = "bulk:reload";
      if (feedback.error && feedback.error.transport) {
        state.connected = false;
        setStatus("Disconnected: network error");
        setStale(
          `Disconnected during the batch; the outcome is uncertain. Reconnect and reload before retrying. ${message}`
        );
      } else {
        setStatus("Connected — uncertain batch");
        setStale(message);
      }
      announceAssertive(message);
      renderModal();
      syncBulkModalPending(false);
      updatePagedControls();
      syncEngineState();
      return;
    }
    if (phase === "refresh-failed") {
      state.bulkPending = null;
      refreshPagedSelectionDom();
      dialog.refreshing = false;
      dialog.savingVisible = false;
      const result = feedback.result || dialog.batchResult || {};
      if (!dialog.receipts) {
        dialog.receipts = Modules.bulk.receiptsFromBatch(dialog.targets, result);
      }
      dialog.phase = "result";
      dialog.refreshFailed = true;
      const message =
        "Batch accepted, but reloading the vault failed. Reload before editing again; receipts show only the service response.";
      dialog.staleMessage = message;
      state.modalFocusKey = "bulk:reload";
      setStatus(state.connected ? "Connected — reload failed" : "Disconnected: reload failed");
      setStale(message);
      announceAssertive(message);
      renderModal();
      syncBulkModalPending(false);
      updatePagedControls();
      syncEngineState();
      return;
    }
    if (phase === "failed") {
      state.bulkPending = null;
      refreshPagedSelectionDom();
      dialog.refreshing = false;
      dialog.savingVisible = false;
      const error = feedback.error || {};
      const detail = error.message || "unknown error";
      const message = `Batch refused: ${detail}`;
      dialog.errorMessage = message;
      if (error.transport) {
        state.connected = false;
        setStatus(`Disconnected: ${detail}`);
        setStale(
          "Showing the last loaded vault data; it may be stale. Reconnect and reload before editing."
        );
      } else if (error.code === -32003) {
        dialog.phase = "stale";
        dialog.staleMessage = `${message}. Nothing was written. Selection and preview were preserved.`;
        setStatus("Connected — stale batch");
        setStale(dialog.staleMessage);
      } else {
        dialog.phase = dialog.preview ? "preview" : "pick";
        state.modalFocusKey = dialog.preview ? "bulk:cancel" : "bulk:input";
        setStatus("Connected — batch failed");
      }
      announceAssertive(message);
      renderModal();
      syncBulkModalPending(false);
      updatePagedControls();
      syncEngineState();
    }
  }

  async function refreshPagedAfterBulk(dialog) {
    const route = state.route || {};
    let ok = true;
    state.lastRefreshFailure = null;
    const viewRoute =
      route.kind === "view" ||
      route.kind === "query" ||
      route.kind === "tag" ||
      (route.kind === "my-work" && route.tab !== "activity") ||
      route.kind === "saved-view";
    if (viewRoute) {
      const spec =
        Modules.workspace.routeQuerySpec(route, state.savedViews) ||
        (state.workspace && state.workspace.spec) ||
        null;
      if (spec) {
        ok = (await loadViewQuery(spec, { keepSelection: true, reload: true })) && ok;
      }
    } else if (route.kind === "detail" || route.kind === "key") {
      ok = (await loadDetailTarget({ id: route.orgId, key: route.key }, { reload: true })) && ok;
    }
    if (state.peekOpen && currentPeekFrame()) {
      ok = (await loadPeekDetailFrame(currentPeekFrame(), { reload: true })) && ok;
    }
    if (!ok) throw state.lastRefreshFailure || new Error("refresh failed");
    state.connected = true;
    setStatus("Connected");
    if (!state.stale) setStale(null);
    refreshSelectionMetaFromNodes(currentNodes());
    return state.workspace || state.detail || true;
  }

  function restoreBulkFocus(dialog) {
    if (!isPaged()) return;
    if (state.peekOpen && currentPeekFrame()) return;
    const route = state.route || {};
    if (route.kind === "detail" || route.kind === "key") {
      focusActiveOrView();
      return;
    }
    const node = selectedNode();
    if (node && focusNodeByKey(nodeKey(node))) return;
    const entries = visibleEntries();
    if (entries.length > 0) {
      state.selectedKey = entries[0].key;
      if (editTitle && !titleEditorActive()) editTitle.value = entries[0].node.title || "";
      refreshSelectionSurface();
      if (focusNodeByKey(entries[0].key)) return;
    }
    focusActiveOrView();
  }

  function closeBulkDialog(options) {
    const config = options || {};
    if (state.bulkPending) {
      announce("A bulk action is in progress; wait for the receipt.");
      return false;
    }
    const dialog = state.bulkDialog;
    if (!dialog) return false;
    state.bulkDialog = null;
    state.modalFocusKey = null;
    if (modalRoot && typeof modalRoot.replaceChildren === "function") modalRoot.replaceChildren();
    syncBackgroundInert();
    if (engine && config.closeLayer !== false) {
      const top = typeof engine.topLayer === "function" ? engine.topLayer() : null;
      if (top && top.kind === "modal" && top.data && top.data.modalKind === "bulk") {
        engine.closeLayer({ restoreFocus: false });
      }
    }
    updatePagedControls();
    syncEngineState();
    if (config.restoreFocus !== false) restoreBulkFocus(dialog);
    return true;
  }

  function startBulkDialogFromSaved(saved) {
    if (!saved || !Modules.bulk) return null;
    const action = Modules.bulk.action(saved.actionId);
    if (!action) return null;
    const reason = bulkActionDisabledReason(action);
    if (reason) {
      announce(reason);
      return null;
    }
    const context = captureBulkContext();
    if (context.targets.length === 0) {
      announce("The previous selection no longer matches this view.");
      return null;
    }
    const dialog = {
      token: ++state.bulkSeq,
      actionId: action.id,
      phase: "previewing",
      value: saved.value,
      error: null,
      errorMessage: "",
      staleMessage: "",
      today: (state.workspace && state.workspace.today) || localIsoDate(),
      targets: context.targets,
      selectionIds: context.selectionIds,
      scopeLabel: context.scopeLabel,
      fileRevisions: context.fileRevisions,
      snapshotRevision: context.snapshotRevision,
      preview: null,
      receipts: null,
      batchResult: null,
      stopped: false,
      confirmIdentity: false,
      savingVisible: false,
      composing: false,
      uncertain: false,
      refreshFailed: false,
      historyEntryId: null,
      historyOutcome: null,
    };
    state.bulkDialog = dialog;
    state.modalFocusKey = "bulk:cancel";
    ensureBulkModalLayer();
    renderModal();
    syncBackgroundInert();
    return runBulkPreview(dialog);
  }

  async function reloadBulkAfterStale(dialog) {
    if (!dialog || state.bulkDialog !== dialog) return { kind: "ignored" };
    if (state.bulkPending) {
      announce("A bulk action is in progress; wait for the receipt.");
      return { kind: "blocked" };
    }
    const saved = { actionId: dialog.actionId, value: dialog.value };
    state.bulkDialog = null;
    state.modalFocusKey = null;
    if (modalRoot && typeof modalRoot.replaceChildren === "function") modalRoot.replaceChildren();
    syncBackgroundInert();
    if (engine) {
      const top = typeof engine.topLayer === "function" ? engine.topLayer() : null;
      if (top && top.kind === "modal" && top.data && top.data.modalKind === "bulk") {
        engine.closeLayer({ restoreFocus: false });
      }
    }
    const ok = await reloadCurrentRoute();
    if (!ok) {
      announce("Reload failed; selection was kept and no bytes were written.");
      return { kind: "reload-failed" };
    }
    const outcome = startBulkDialogFromSaved(saved);
    if (outcome && typeof outcome.then === "function") return outcome;
    return { kind: "reloaded" };
  }

  async function reloadBulkAfterResult(dialog) {
    if (!dialog || state.bulkDialog !== dialog) return { kind: "ignored" };
    if (state.bulkPending) {
      announce("A bulk action is in progress; wait for the receipt.");
      return { kind: "blocked" };
    }
    state.bulkDialog = null;
    state.modalFocusKey = null;
    if (modalRoot && typeof modalRoot.replaceChildren === "function") modalRoot.replaceChildren();
    syncBackgroundInert();
    if (engine) {
      const top = typeof engine.topLayer === "function" ? engine.topLayer() : null;
      if (top && top.kind === "modal" && top.data && top.data.modalKind === "bulk") {
        engine.closeLayer({ restoreFocus: false });
      }
    }
    const ok = await reloadCurrentRoute();
    if (ok) {
      announce("Reloaded current vault. Review selection before starting a new preview.");
      restoreBulkFocus(null);
    }
    return { kind: ok ? "reloaded" : "reload-failed" };
  }

  async function applyBulkDialog(dialog) {
    if (!dialog || state.bulkDialog !== dialog) return { kind: "ignored" };
    const reason = bulkPreviewApplyDisabledReason(dialog);
    if (reason) {
      announce(reason);
      return { kind: "disabled", reason };
    }
    const action = Modules.bulk.action(dialog.actionId);
    if (!action) return { kind: "disabled", reason: "Bulk action is not registered." };
    if (!state.retryScope) {
      const message = "Bulk actions require a retry scope; reload before trying again.";
      announce(message);
      return { kind: "disabled", reason: message };
    }
    const items = dialog.targets.map((target) =>
      Modules.bulk.buildItem(action, target, dialog.value)
    );
    const pendingRef = {
      actionId: action.id,
      ids: dialog.targets.map((target) => target.id),
      saving: false,
      token: dialog.token,
    };
    state.bulkPending = pendingRef;
    dialog.phase = "applying";
    dialog.receipts = null;
    dialog.batchResult = null;
    dialog.staleMessage = "";
    dialog.errorMessage = "";
    dialog.savingVisible = false;
    state.modalFocusKey = "bulk:heading";
    ensureBulkModalLayer();
    renderModal();
    syncBulkModalPending(true);
    refreshPagedSelectionDom();
    updatePagedControls();
    syncEngineState();
    const dispatchKey = "bulk:batch";
    let outcome;
    try {
      outcome = await commandDispatcher.dispatch({
        command: "batch.apply",
        key: dispatchKey,
        targetId: "bulk",
        preview: false,
        retryScope: state.retryScope,
        params: { items },
        actorLabel: "browser-preview",
        onApplied: ({ result }) => {
          handleBulkApplied(dialog, action, result);
        },
        refresh: async () => refreshPagedAfterBulk(dialog),
        onState: (feedback) => handleBulkDispatchState(dialog, action, feedback),
      });
    } catch (error) {
      const errorInfo = {
        transport: true,
        message: error && error.message ? error.message : "network error",
      };
      outcome = { kind: "failed", stage: "apply", error: errorInfo };
      handleBulkDispatchState(dialog, action, { phase: "failed", stage: "apply", error: errorInfo });
    }
    if (state.bulkPending === pendingRef) state.bulkPending = null;
    syncBulkModalPending(false);
    refreshPagedSelectionDom();
    renderSelectionToolbar();
    updatePagedControls();
    syncEngineState();
    if (outcome && outcome.kind === "suppressed") {
      state.bulkPending = null;
      announce("A bulk action is already in progress.");
      return outcome;
    }
    if (outcome && outcome.kind === "blocked") {
      const message =
        "We couldn’t confirm the previous batch. Check the file before trying again; reload before resubmitting.";
      dialog.phase = "result";
      dialog.uncertain = true;
      dialog.staleMessage = message;
      dialog.receipts = dialog.receipts || Modules.bulk.unknownReceipts(dialog.targets, message);
      setStale(message);
      announceAssertive(message);
      renderModal();
      updatePagedControls();
      syncEngineState();
      return outcome;
    }
    return outcome;
  }

  async function submitBulkPicker(dialog) {
    if (!dialog || state.bulkDialog !== dialog) return { kind: "ignored" };
    if (dialog.composing) return { kind: "composing" };
    if (dialog.phase !== "pick") return { kind: "noop" };
    return runBulkPreview(dialog);
  }

  function confirmBulkIdentity(dialog, checked) {
    if (!dialog || state.bulkDialog !== dialog) return;
    dialog.confirmIdentity = Boolean(checked);
    renderModal();
  }

  function undoBulkResult(dialog) {
    if (!dialog || state.bulkDialog !== dialog) return;
    if (state.bulkPending) {
      announce("A bulk action is in progress; wait for the receipt.");
      return;
    }
    const entryId = dialog.historyEntryId;
    const top = historyStore ? historyStore.peekUndo() : null;
    if (!entryId || !top || String(top.id) !== String(entryId)) {
      announce("That batch is no longer the latest undo step.");
      return;
    }
    closeBulkDialog({ restoreFocus: false });
    executeHistoryStep("undo");
  }

  function isPaged() {
    return state.mode === "paged";
  }

  function currentNodes() {
    if (isPaged()) {
      return state.workspace && Array.isArray(state.workspace.nodes) ? state.workspace.nodes : [];
    }
    if (!state.snapshot || !Array.isArray(state.snapshot.nodes)) return [];
    return state.snapshot.nodes;
  }

  function currentSections() {
    if (isPaged()) {
      if (!state.workspace || !Array.isArray(state.workspace.sections)) return [];
      return state.workspace.sections.map((section) => ({
        label: section.label === undefined ? null : section.label,
        total: section.total,
        nodes: Array.isArray(section.nodes) ? section.nodes : [],
      }));
    }
    const active = activeViewEntry();
    if (!active || !state.snapshot) return [];
    return (active.sections || []).map((section) => ({
      label: section.label === undefined ? null : section.label,
      total: Array.isArray(section.items) ? section.items.length : 0,
      nodes: (section.items || [])
        .map((index) => state.snapshot.nodes[index])
        .filter(Boolean),
    }));
  }

  function currentLayout() {
    if (isPaged()) {
      return state.workspace && state.workspace.layout ? state.workspace.layout : "list";
    }
    const active = activeViewEntry();
    return active && active.layout ? active.layout : "list";
  }

  function selectedNode() {
    if (state.selectedKey === null || state.selectedKey === undefined) return null;
    return currentNodes().find((node) => nodeKey(node) === state.selectedKey) || null;
  }

  function contextNode() {
    if (isPaged() && state.peekOpen && currentPeekFrame()) {
      const frame = currentPeekFrame();
      if (frame.model && frame.model.node) return frame.model.node;
      if (frame.node) return frame.node;
    }
    const node = selectedNode();
    if (node) return node;
    if (
      isPaged() &&
      state.route &&
      (state.route.kind === "detail" || state.route.kind === "key") &&
      state.detail &&
      state.detail.model
    ) {
      return state.detail.model.node || null;
    }
    return null;
  }

  function fileRevision(path) {
    if (!state.snapshot) return null;
    const file = state.snapshot.files.find((entry) => entry.path === path);
    return file ? file.revision : null;
  }

  function titleEditorActive() {
    return Boolean(
      state.fieldEditor ||
        state.inlineEditor ||
        (engine &&
          typeof engine.topLayer === "function" &&
          engine.topLayer() &&
          engine.topLayer().kind === "editor")
    );
  }

  function blockSelectionWhileEditing(message) {
    if (!titleEditorActive() && !state.fieldEditor) return false;
    if (state.fieldEditor && state.fieldEditor.nodes && state.fieldEditor.nodes.input) {
      if (typeof state.fieldEditor.nodes.input.focus === "function") state.fieldEditor.nodes.input.focus();
    } else if (editTitle && typeof editTitle.focus === "function") {
      editTitle.focus();
    }
    const base = message || "Finish or cancel title editing before changing selection.";
    announce(
      state.fieldEditor && !state.inlineEditor
        ? base.replace(/title editing/gi, "field editing").replace(/title editor/gi, "field editor")
        : base
    );
    return true;
  }

  function titleSavePending() {
    const feedback = state.commandFeedback;
    return Boolean(
      state.saving ||
        fieldSavePending() ||
        (feedback &&
          (feedback.phase === "pending" ||
            feedback.phase === "saving" ||
            feedback.phase === "acknowledged"))
    );
  }

  const PAGED_FIELD_METHODS = Object.freeze([
    "node.set_priority",
    "node.set_tags",
    "node.set_scheduled",
    "node.set_deadline",
    "node.set_effort",
    "node.set_energy",
    "node.edit_body",
    "node.toggle_checklist",
  ]);

  function pagedEditingScopeAvailable() {
    if (!isPaged() || isConflictsRoute()) return false;
    const caps = state.capabilities || {};
    const methods = Array.isArray(caps.methods) ? caps.methods : [];
    return caps.editing === true && methods.includes("mutations.retry_scope");
  }

  function pagedBulkBaseEnabled() {
    if (!pagedEditingScopeAvailable()) return false;
    const methods = capabilityMethods();
    return methods.includes("command.preview") && methods.includes("batch.apply");
  }

  function pagedBulkMethodEnabled(method) {
    return pagedBulkBaseEnabled() && typeof method === "string" && capabilityMethods().includes(method);
  }

  function pagedTitleEditingEnabled() {
    if (!pagedEditingScopeAvailable()) return false;
    const caps = state.capabilities || {};
    const methods = Array.isArray(caps.methods) ? caps.methods : [];
    return methods.includes("node.edit_title");
  }

  function pagedFieldEditingEnabled() {
    if (!pagedEditingScopeAvailable()) return false;
    const caps = state.capabilities || {};
    const methods = Array.isArray(caps.methods) ? caps.methods : [];
    return PAGED_FIELD_METHODS.some((method) => methods.includes(method));
  }

  function pagedEditingCapabilityEnabled() {
    return pagedTitleEditingEnabled() || pagedFieldEditingEnabled();
  }

  function pagedFieldCommandAvailable(method) {
    if (!pagedEditingScopeAvailable()) return false;
    const caps = state.capabilities || {};
    const methods = Array.isArray(caps.methods) ? caps.methods : [];
    return typeof method === "string" && methods.includes(method);
  }

  function pagedCompleteEnabled() {
    if (!isPaged() || isConflictsRoute()) return false;
    const caps = state.capabilities || {};
    const methods = Array.isArray(caps.methods) ? caps.methods : [];
    return (
      caps.editing === true &&
      methods.includes("node.complete") &&
      methods.includes("node.reopen") &&
      methods.includes("mutations.retry_scope")
    );
  }

  function vaultEditingAllowed() {
    if (isPaged()) {
      return (
        pagedWritableService() ||
        pagedEditingCapabilityEnabled() ||
        pagedStructureEditingEnabled() ||
        pagedTreeEditingEnabled() ||
        pagedBulkBaseEnabled() ||
        pagedBoardEditingEnabled()
      );
    }
    return Boolean(state.snapshot && state.snapshot.editing);
  }

  function capabilityMethods() {
    const caps = state.capabilities || {};
    return Array.isArray(caps.methods) ? caps.methods : [];
  }

  function pagedStructureMethodsAvailable() {
    const methods = capabilityMethods();
    return [
      "node.promote_subtree",
      "node.demote_subtree",
      "node.reorder_subtree",
      "node.set_parent",
    ].some((method) => methods.includes(method));
  }

  function pagedStructureEditingEnabled() {
    if (!isPaged() || isConflictsRoute()) return false;
    const caps = state.capabilities || {};
    return (
      caps.editing === true &&
      capabilityMethods().includes("mutations.retry_scope") &&
      pagedStructureMethodsAvailable()
    );
  }

  function fallbackStructureEditingEnabled() {
    if (isConflictsRoute()) return false;
    return Boolean(state.snapshot && state.snapshot.editing && state.retryScope);
  }

  const TREE_COMMAND_METHODS = Object.freeze([
    "node.delete_subtree",
    "node.duplicate_subtree",
    "node.delete",
  ]);

  function pagedTreeMethodsAvailable() {
    const methods = capabilityMethods();
    return TREE_COMMAND_METHODS.some((method) => methods.includes(method));
  }

  function pagedTreeEditingEnabled() {
    if (!isPaged() || isConflictsRoute()) return false;
    const caps = state.capabilities || {};
    return (
      caps.editing === true &&
      capabilityMethods().includes("mutations.retry_scope") &&
      pagedTreeMethodsAvailable()
    );
  }

  function treeMethodEnabled(method) {
    if (isConflictsRoute() || !isPaged() || !state.retryScope) return false;
    const caps = state.capabilities || {};
    if (caps.editing !== true) return false;
    if (!capabilityMethods().includes("mutations.retry_scope")) return false;
    return capabilityMethods().includes(method);
  }

  function pagedBoardMethodsAvailable() {
    const methods = capabilityMethods();
    return (
      methods.includes("node.set_workflow_state") || methods.includes("node.set_rank")
    );
  }

  function pagedBoardEditingEnabled() {
    if (!isPaged() || isConflictsRoute()) return false;
    const caps = state.capabilities || {};
    return (
      caps.editing === true &&
      capabilityMethods().includes("mutations.retry_scope") &&
      pagedBoardMethodsAvailable()
    );
  }

  function fallbackBoardEditingEnabled() {
    if (isConflictsRoute()) return false;
    if (!state.snapshot || !state.snapshot.editing || !state.retryScope) return false;
    const methods = capabilityMethods();
    if (methods.length === 0) return false;
    return (
      methods.includes("node.set_workflow_state") || methods.includes("node.set_rank")
    );
  }

  function boardEditingEnabled() {
    return isPaged() ? pagedBoardEditingEnabled() : fallbackBoardEditingEnabled();
  }

  function boardMethodEnabled(method) {
    if (isConflictsRoute() || !state.retryScope) return false;
    const methods = capabilityMethods();
    if (methods.length === 0) return false;
    if (isPaged()) {
      return pagedBoardEditingEnabled() && methods.includes(method);
    }
    return fallbackBoardEditingEnabled() && methods.includes(method);
  }

  function structureMethodEnabled(method) {
    if (isConflictsRoute() || !state.retryScope) return false;
    if (isPaged()) {
      if (!pagedStructureEditingEnabled()) return false;
      return capabilityMethods().includes(method);
    }
    if (!fallbackStructureEditingEnabled()) return false;
    const methods = capabilityMethods();
    if (methods.length === 0) return false;
    return methods.includes(method);
  }

  function pagedEditingModeLabel() {
    const parts = [];
    if (pagedTitleEditingEnabled()) parts.push("title editing");
    if (pagedFieldEditingEnabled()) parts.push("field editing");
    if (pagedCompleteEnabled()) parts.push("task completion");
    if (pagedStructureEditingEnabled()) parts.push("structure edits");
    if (pagedTreeEditingEnabled()) parts.push("subtree edits");
    if (pagedBulkBaseEnabled()) parts.push("bulk actions");
    if (pagedCaptureServiceEnabled()) parts.push("capture/New task");
    if (pagedBoardEditingEnabled()) parts.push("board moves");
    if (parts.length === 0) return "read-only S1";
    if (parts.length === 1) return parts[0];
    return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  }

  function composerOpen() {
    return Boolean(state.composer && state.composer.open !== false);
  }

  function modalOverlayOpen() {
    return Boolean(
      state.displayModal ||
        state.saveViewModal ||
        state.structurePicker ||
        state.completeConfirm ||
        state.deleteConfirm ||
        state.bulkDialog ||
        state.selectionDialog ||
        state.keymapDialogs.length > 0 ||
        composerOpen()
    );
  }

  function pagedCaptureServiceEnabled() {
    if (!isPaged() || isConflictsRoute()) return false;
    const caps = state.capabilities || {};
    const methods = Array.isArray(caps.methods) ? caps.methods : [];
    return (
      caps.editing === true &&
      methods.includes("mutations.retry_scope") &&
      (methods.includes("inbox.capture") || methods.includes("node.create"))
    );
  }

  function pagedWritableService() {
    return (
      pagedTitleEditingEnabled() ||
      pagedCaptureServiceEnabled() ||
      pagedCompleteEnabled()
    );
  }

  function composerMutationPending() {
    const composer = state.composer;
    return Boolean(
      (composer &&
        (composer.pending ||
          composer.phase === "pending" ||
          composer.phase === "saving" ||
          composer.phase === "acknowledged")) ||
        (commandDispatcher && commandDispatcher.isPending("composer"))
    );
  }

  function composerPending() {
    const composer = state.composer;
    return Boolean(
      composerMutationPending() || (composer && composer.reloading)
    );
  }

  function composerGlobalBlockReason() {
    if (state.serviceUnavailable) {
      return "Local service unavailable; start the service and retry.";
    }
    if (!state.connected) {
      return "Disconnected; reconnect and reload before creating a task.";
    }
    if (state.stale) {
      return "Reload the current vault before creating a task; this view is stale.";
    }
    return null;
  }

  function pagedEditingAdvertised() {
    if (!isPaged() || isConflictsRoute()) return false;
    const caps = state.capabilities || {};
    const methods = Array.isArray(caps.methods) ? caps.methods : [];
    return caps.editing === true && methods.includes("mutations.retry_scope");
  }

  function pagedCaptureMethodEnabled(method) {
    if (!isPaged() || isConflictsRoute()) return false;
    const caps = state.capabilities || {};
    const methods = Array.isArray(caps.methods) ? caps.methods : [];
    return (
      caps.editing === true &&
      methods.includes(method) &&
      methods.includes("mutations.retry_scope") &&
      Boolean(state.retryScope)
    );
  }

  function captureCreateAvailable(method) {
    const command = method || "inbox.capture";
    if (isPaged()) return pagedCaptureMethodEnabled(command);
    if (!state.snapshot || !state.snapshot.editing || !state.retryScope) return false;
    const caps = state.capabilities;
    if (caps && Array.isArray(caps.methods)) {
      return caps.methods.includes(command) && caps.methods.includes("mutations.retry_scope");
    }
    return true;
  }

  function captureCreateAnyAvailable() {
    return captureCreateAvailable("inbox.capture") || captureCreateAvailable("node.create");
  }

  function captureCreateDisabledReason() {
    if (isConflictsRoute()) {
      return "Read-only conflicts view: creating tasks is not available.";
    }
    if (isPaged()) {
      const caps = state.capabilities || {};
      const methods = Array.isArray(caps.methods) ? caps.methods : [];
      if (caps.editing !== true || !methods.includes("mutations.retry_scope")) {
        return "Vault is read-only; creating tasks is disabled.";
      }
    } else if (!(state.snapshot && state.snapshot.editing)) {
      return "Vault is read-only; creating tasks is disabled.";
    }
    if (!state.connected) {
      return "Reconnect and reload before creating tasks.";
    }
    if (state.stale) {
      return "Reload the stale view before creating tasks.";
    }
    if (state.historyPending) {
      return "Wait for the active undo/redo step to finish before creating tasks.";
    }
    if (state.boardPending || state.structurePending || state.treePending || state.lifecyclePending || state.bulkPending) {
      return "Wait for the active edit to finish before creating tasks.";
    }
    if (!state.retryScope) {
      return "Task creation is unavailable: the service did not provide a retry scope.";
    }
    if (!captureCreateAnyAvailable()) {
      return isPaged()
        ? "Task capture and creation are not available from this service yet."
        : "Task composer is not available from this service yet.";
    }
    return null;
  }

  function relativeCreateDisabledReason() {
    if (isConflictsRoute()) {
      return "Read-only conflicts view: creating tasks is not available.";
    }
    if (isPaged()) {
      const caps = state.capabilities || {};
      const methods = Array.isArray(caps.methods) ? caps.methods : [];
      if (caps.editing !== true || !methods.includes("mutations.retry_scope")) {
        return "Vault is read-only; creating tasks is disabled.";
      }
    } else if (!(state.snapshot && state.snapshot.editing)) {
      return "Vault is read-only; creating tasks is disabled.";
    }
    if (!state.connected) {
      return "Reconnect and reload before creating tasks.";
    }
    if (state.stale) {
      return "Reload the stale view before creating tasks.";
    }
    if (state.historyPending) {
      return "Wait for the active undo/redo step to finish before creating tasks.";
    }
    if (titleEditorActive()) {
      return "Finish or cancel title editing before creating a task.";
    }
    if (state.boardPending || state.structurePending || state.treePending || state.lifecyclePending || state.bulkPending) {
      return "Wait for the active edit to finish before creating a task.";
    }
    if (!state.retryScope) {
      return "Task creation is unavailable: the service did not provide a retry scope.";
    }
    if (!captureCreateAvailable("node.create")) {
      return "Creating sibling and sub-tasks requires node.create from this service.";
    }
    return null;
  }

  function historyCapability(direction) {
    const caps = state.capabilities;
    if (!caps || typeof caps !== "object") return true;
    if (caps.undo === false) return false;
    const methods = Array.isArray(caps.methods) ? caps.methods : null;
    if (!methods) return caps.undo !== false;
    const method = direction === "undo" ? HISTORY_UNDO_METHOD : HISTORY_REDO_METHOD;
    return caps.undo === true && methods.includes(method);
  }

  function historyShortcutLabel(direction) {
    if (!Modules.keys || typeof Modules.keys.formatChord !== "function") {
      return direction === "undo" ? "Mod+Z" : "Mod+Shift+Z";
    }
    if (direction === "undo") return Modules.keys.formatChord("Mod+Z", platform);
    const primary = Modules.keys.formatChord("Mod+Shift+Z", platform);
    return platform === "mac" ? primary : `${primary} / ${Modules.keys.formatChord("Mod+Y", platform)}`;
  }

  function historyDisabledReason(direction) {
    const title = direction === "undo" ? "Undo" : "Redo";
    if (isConflictsRoute()) {
      return "Read-only conflicts view: that action is not available.";
    }
    if (state.connected === false) return "Not connected to the local service.";
    const editing = vaultEditingAllowed();
    if (!editing) return "Vault is read-only.";
    if (!historyCapability(direction)) {
      return `${title} is not available from this service yet.`;
    }
    if (titleEditorActive() || composerOpen()) {
      return "Finish or cancel the active edit before changing history.";
    }
    if (state.stale) return `Cannot ${direction} while the vault is stale; reload first.`;
    if (state.historyPending) return `${title} is already in progress.`;
    if (titleSavePending()) return "Wait for the current save before changing history.";
    if (state.structurePending) return "Wait for the current structure edit before changing history.";
    if (state.treePending) return "Wait for the current subtree edit before changing history.";
    if (state.boardPending) return "Wait for the current board move before changing history.";
    if (state.lifecyclePending) return "Wait for the active status change before changing history.";
    if (state.bulkPending) return "Wait for the active bulk action before changing history.";
    const pending = commandDispatcher.getState("history");
    if (pending && pending.phase === "uncertain" && !pending.reconciled) {
      return `Reload before retrying the uncertain ${direction}.`;
    }
    if (direction === "undo" && !historyStore.canUndo()) {
      const warning = historyStore.warning();
      if (warning) {
        return `Nothing to undo; ${warning.charAt(0).toLowerCase()}${warning.slice(1)}`;
      }
      return "Nothing to undo.";
    }
    if (direction === "redo" && !historyStore.canRedo()) return "Nothing to redo.";
    return null;
  }

  function setLifecycleFeedback(message, kind) {
    const text = String(message || "");
    state.lifecycleNotice = text;
    state.lifecycleNoticeKind = kind || "info";
    if (!text) {
      if (lifecycleFeedbackLine) {
        lifecycleFeedbackLine.textContent = "";
        lifecycleFeedbackLine.hidden = true;
        if (typeof lifecycleFeedbackLine.setAttribute === "function") {
          lifecycleFeedbackLine.setAttribute("hidden", "");
        }
      }
      return;
    }
    if (!lifecycleFeedbackLine) {
      if (typeof doc.createElement !== "function") return;
      const region =
        typeof doc.querySelector === "function" ? doc.querySelector("#banner-region") : null;
      lifecycleFeedbackLine = doc.createElement("p");
      lifecycleFeedbackLine.setAttribute("id", "lifecycle-feedback");
      if (region && typeof region.append === "function") region.append(lifecycleFeedbackLine);
    }
    if (!lifecycleFeedbackLine) return;
    const danger = kind === "danger" || kind === "warning";
    const resolvedKind = kind || "info";
    lifecycleFeedbackLine.className = `exp-banner exp-banner-${resolvedKind} exp-lifecycle-feedback`;
    lifecycleFeedbackLine.setAttribute("role", danger ? "alert" : "status");
    lifecycleFeedbackLine.setAttribute("aria-live", danger ? "assertive" : "polite");
    lifecycleFeedbackLine.setAttribute("aria-atomic", "true");
    lifecycleFeedbackLine.setAttribute("data-kind", resolvedKind);
    lifecycleFeedbackLine.textContent = text;
    lifecycleFeedbackLine.hidden = false;
    if (typeof lifecycleFeedbackLine.removeAttribute === "function") {
      lifecycleFeedbackLine.removeAttribute("hidden");
    }
  }

  function clearLifecycleFeedback() {
    setLifecycleFeedback("", "info");
  }

  function dismissLifecycleToast() {
    if (state.lifecycleToastTimer) {
      clearScheduledTimeout(state.lifecycleToastTimer);
      state.lifecycleToastTimer = null;
    }
    state.lifecycleToast = null;
    if (toastViewport && typeof toastViewport.replaceChildren === "function") {
      toastViewport.replaceChildren();
    }
  }

  function showLifecycleToast(options) {
    if (!toastViewport || !ExpDom || typeof ExpDom.toast !== "function") {
      return;
    }
    const config = options || {};
    dismissLifecycleToast();
    state.lifecycleSeq += 1;
    const id = `lifecycle-${state.lifecycleSeq}`;
    const node = ExpDom.toast(doc, {
      id,
      kind: "success",
      title: config.title || "Task updated",
      body: config.body || "",
      actionLabel: config.actionLabel || "Undo",
      onAction: () => {
        const expectedId = config.historyEntryId || null;
        const top = historyStore ? historyStore.peekUndo() : null;
        dismissLifecycleToast();
        if (expectedId && (!top || String(top.id) !== String(expectedId))) {
          announce("That change is no longer the latest undo step.");
          return;
        }
        executeHistoryStep("undo");
      },
      onDismiss: () => dismissLifecycleToast(),
    });
    toastViewport.replaceChildren(node);
    state.lifecycleToast = {
      id,
      title: config.title || "Task updated",
      historyEntryId: config.historyEntryId || null,
    };
    state.lifecycleToastTimer = scheduleTimeout(() => {
      state.lifecycleToastTimer = null;
      if (state.lifecycleToast && state.lifecycleToast.id === id) dismissLifecycleToast();
    }, 8000);
  }

  function renderHistoryFeedback() {
    if (!historyFeedbackLine) return;
    const notice = state.historyNotice || "";
    const warning = state.historyEvictionWarning || "";
    const message = notice && warning ? `${notice} ${warning}` : notice || warning;
    if (!message) {
      historyFeedbackLine.textContent = "";
      historyFeedbackLine.hidden = true;
      if (typeof historyFeedbackLine.setAttribute === "function") {
        historyFeedbackLine.setAttribute("hidden", "");
      }
      return;
    }
    const kind =
      notice && state.historyNoticeKind === "danger"
        ? "danger"
        : warning
          ? "warning"
          : state.historyNoticeKind || "success";
    const danger = kind === "danger" || kind === "error" || kind === "warning";
    historyFeedbackLine.className = "exp-banner exp-history-feedback";
    historyFeedbackLine.setAttribute("role", danger ? "alert" : "status");
    historyFeedbackLine.setAttribute("aria-live", danger ? "assertive" : "polite");
    historyFeedbackLine.setAttribute("aria-atomic", "true");
    historyFeedbackLine.setAttribute("data-kind", kind === "error" ? "danger" : kind);
    historyFeedbackLine.textContent = message;
    historyFeedbackLine.hidden = false;
    if (typeof historyFeedbackLine.removeAttribute === "function") {
      historyFeedbackLine.removeAttribute("hidden");
    }
  }

  function setHistoryFeedback(message, kind) {
    state.historyNotice = String(message || "");
    state.historyNoticeKind = kind || "success";
    renderHistoryFeedback();
  }

  function clearHistoryFeedback() {
    state.historyNotice = "";
    state.historyNoticeKind = "success";
    renderHistoryFeedback();
  }

  function setHistoryEvictionWarning(message) {
    if (!message) return;
    const changed = state.historyEvictionWarning !== message;
    state.historyEvictionWarning = message;
    renderHistoryFeedback();
    if (changed) announceAssertive(message);
  }

  function updateHistoryControls() {
    for (const [button, direction, reasonLine] of [
      [historyUndoButton, "undo", historyUndoReason],
      [historyRedoButton, "redo", historyRedoReason],
    ]) {
      if (!button) continue;
      const reason = historyDisabledReason(direction);
      const enabled = !reason;
      if (button.disabled) button.disabled = false;
      if (typeof button.removeAttribute === "function" && button.hasAttribute && button.hasAttribute("disabled")) {
        button.removeAttribute("disabled");
      }
      button.setAttribute("aria-disabled", String(!enabled));
      button.setAttribute("aria-describedby", direction === "undo" ? "history-undo-reason" : "history-redo-reason");
      const command = registry ? registry.get(direction === "undo" ? "edit.undo" : "edit.redo") : null;
      const label = command ? command.title : direction === "undo" ? "Undo" : "Redo";
      const description = enabled
        ? `${label} (${historyShortcutLabel(direction)})`
        : reason;
      button.setAttribute("title", description);
      if (reasonLine) reasonLine.textContent = description;
    }
  }

  function handleHistoryEviction(outcome) {
    if (
      outcome &&
      Array.isArray(outcome.evictedDeletes) &&
      outcome.evictedDeletes.length > 0
    ) {
      setHistoryEvictionWarning(
        outcome.warning ||
          (HistoryApi ? HistoryApi.EVICTED_DELETE_WARNING : "A deleted item can no longer be undone because history was evicted.")
      );
    }
  }

  function recordAppliedMutation(commandId, result, options) {
    if (!result || result.changed === false || !historyStore) return null;
    const config = options || {};
    const command = registry ? registry.get(commandId) : null;
    const label =
      config.label ||
      (command ? command.title : commandId) ||
      "Edit vault";
    clearHistoryFeedback();
    clearLifecycleFeedback();
    dismissLifecycleToast();
    commandDispatcher.forgetRetry("history");
    if (isPaged()) setTitleFeedback("");
    clearComposerFeedback();
    const outcome = historyStore.record({
      command: commandId,
      label,
      targetId: config.targetId || null,
      files: result.files,
      undo_token: result.undo_token,
      destructive: Boolean(command && command.destructive) || Boolean(config.destructive),
      delete: commandId === "node.delete" || commandId === "node.delete_subtree" || Boolean(config.delete),
    });
    handleHistoryEviction(outcome);
    broadcastVaultChanged();
    syncEngineState();
    return outcome;
  }

  function syncHistoryForVault() {
    const key = vaultIdentity();
    if (state.historyVaultKey !== null && state.historyVaultKey !== key) {
      state.boardWorkflowFiles = [];
      state.boardWorkflowVault = null;
      historyStore.reset();
      state.historyPending = false;
      state.historyNotice = "";
      state.historyNoticeKind = "success";
      state.historyEvictionWarning = "";
      renderHistoryFeedback();
      clearLifecycleFeedback();
      dismissLifecycleToast();
    }
    state.historyVaultKey = key;
  }

  function configureHistoryFromCapabilities() {
    const caps = state.capabilities || {};
    const limits = caps.limits && typeof caps.limits === "object" ? caps.limits : {};
    const entries = Number(limits.history_entries);
    const bytes = Number(limits.history_bytes);
    const options = {};
    if (Number.isFinite(entries) && entries >= 1) options.maxEntries = entries;
    if (Number.isFinite(bytes) && bytes >= 1) options.maxBytes = bytes;
    if (Object.keys(options).length === 0) return;
    const outcome = historyStore.configure(options);
    handleHistoryEviction(outcome);
  }

  function restoreHistorySelection(entry) {
    if (!entry || !entry.targetId || titleEditorActive()) return;
    const targetId = String(entry.targetId);
    let node =
      currentNodes().find(
        (candidate) => candidate && candidate.id && String(candidate.id) === targetId
      ) || null;
    if (
      !node &&
      isPaged() &&
      state.detail &&
      state.detail.model &&
      state.detail.model.node &&
      String(state.detail.model.node.id || "") === targetId
    ) {
      node = state.detail.model.node;
    }
    if (!node && isPaged() && state.peekOpen && currentPeekFrame()) {
      const frame = currentPeekFrame();
      if (
        frame &&
        frame.model &&
        frame.model.node &&
        String(frame.model.node.id || "") === targetId
      ) {
        node = frame.model.node;
      }
    }
    if (node) {
      const key = nodeKey(node);
      if (state.selectedKey !== key) {
        state.selectedKey = key;
        if (editTitle && !titleEditorActive()) editTitle.value = node.title;
        if (isPaged()) {
          refreshPagedSelectionDom();
          updatePagedControls();
        } else {
          renderView();
          updateEditPanel();
        }
      }
    }
    if (isPaged()) {
      if (state.peekOpen) {
        restoreLifecycleFocus({ surface: "peek", nodeId: targetId });
      } else {
        const route = state.route || {};
        if (route.kind === "detail" || route.kind === "key") {
          restoreLifecycleFocus({ surface: "detail", nodeId: targetId });
        } else if (node) {
          const button = state.nodeButtons.get(nodeKey(node));
          if (button && typeof button.focus === "function") button.focus();
          else focusActiveOrView();
        }
      }
    } else if (node) {
      if (!focusNodeByKey(nodeKey(node))) focusActiveOrView();
    }
    syncEngineState();
  }

  function managedNodeId(node) {
    return Boolean(node && node.id && String(node.id).trim() !== "");
  }

  function pagedFrames() {
    return Array.isArray(state.peekFrames) ? state.peekFrames : [];
  }

  function nodesForDraftLookup() {
    const result = [];
    const seen = new Set();
    const add = (node) => {
      if (!node) return;
      const key = node.id ? `id:${node.id}` : nodeKey(node);
      if (seen.has(key)) return;
      seen.add(key);
      result.push(node);
    };
    if (!isPaged()) {
      for (const node of state.snapshot && Array.isArray(state.snapshot.nodes)
        ? state.snapshot.nodes
        : []) {
        add(node);
      }
      return result;
    }
    const detailModel = state.detail && state.detail.model ? state.detail.model : null;
    const route = state.route || {};
    if (route.kind === "detail" || route.kind === "key") {
      if (detailModel && detailModel.node) add(detailModel.node);
    }
    if (state.workspace && Array.isArray(state.workspace.nodes)) {
      for (const node of state.workspace.nodes) add(node);
    }
    if (detailModel && detailModel.node) add(detailModel.node);
    for (let index = pagedFrames().length - 1; index >= 0; index -= 1) {
      const frame = pagedFrames()[index];
      if (frame && frame.model && frame.model.node) add(frame.model.node);
    }
    return result;
  }

  function findNodeById(nodeId) {
    if (!nodeId) return null;
    const id = String(nodeId);
    return (
      nodesForDraftLookup().find(
        (node) => node && node.id && String(node.id) === id
      ) || null
    );
  }

  function currentRevisionForPath(path) {
    const target = String(path || "");
    if (!target) return null;
    if (state.snapshot && Array.isArray(state.snapshot.files)) {
      const file = state.snapshot.files.find((entry) => entry && entry.path === target);
      if (file && file.revision) return String(file.revision);
    }
    if (isPaged()) {
      if (state.workspace && Array.isArray(state.workspace.files)) {
        const file = state.workspace.files.find((entry) => entry && entry.path === target);
        if (file && file.revision) return String(file.revision);
      }
      const detailModel = state.detail && state.detail.model ? state.detail.model : null;
      if (
        detailModel &&
        detailModel.revision &&
        ((detailModel.file && detailModel.file.path === target) ||
          (detailModel.node && detailModel.node.path === target))
      ) {
        return String(detailModel.revision);
      }
      for (let index = pagedFrames().length - 1; index >= 0; index -= 1) {
        const frame = pagedFrames()[index];
        const model = frame && frame.model;
        if (
          model &&
          model.revision &&
          ((model.file && model.file.path === target) ||
            (model.node && model.node.path === target))
        ) {
          return String(model.revision);
        }
      }
    }
    if (state.vaultFileRevisions && state.vaultFileRevisions[target]) {
      return String(state.vaultFileRevisions[target]);
    }
    return null;
  }

  function revisionForNode(node, surface) {
    if (!node) return null;
    if (!isPaged()) return fileRevision(node.path);
    const path = String(node.path || "");
    const id = node.id ? String(node.id) : "";
    const mode = surface || "auto";
    const detailModel = state.detail && state.detail.model ? state.detail.model : null;
    if (mode === "detail" || mode === "auto") {
      if (
        detailModel &&
        detailModel.revision &&
        ((id && detailModel.node && String(detailModel.node.id) === id) ||
          (!id && path && detailModel.node && detailModel.node.path === path))
      ) {
        return String(detailModel.revision);
      }
    }
    if (mode === "peek" || mode === "auto") {
      for (let index = pagedFrames().length - 1; index >= 0; index -= 1) {
        const frame = pagedFrames()[index];
        const model = frame && frame.model;
        if (
          model &&
          model.revision &&
          id &&
          model.node &&
          String(model.node.id) === id
        ) {
          return String(model.revision);
        }
      }
    }
    if (state.workspace && Array.isArray(state.workspace.files)) {
      const file = state.workspace.files.find((entry) => entry && entry.path === path);
      if (file && file.revision) return String(file.revision);
    }
    if (detailModel && detailModel.revision) {
      if (
        (detailModel.file && detailModel.file.path === path) ||
        (detailModel.node && detailModel.node.path === path)
      ) {
        return String(detailModel.revision);
      }
    }
    for (let index = pagedFrames().length - 1; index >= 0; index -= 1) {
      const frame = pagedFrames()[index];
      const model = frame && frame.model;
      if (
        model &&
        model.revision &&
        ((model.file && model.file.path === path) ||
          (model.node && model.node.path === path))
      ) {
        return String(model.revision);
      }
    }
    return currentRevisionForPath(path);
  }

  function decodeQueryComponent(value) {
    const text = String(value || "").replace(/\+/g, " ");
    try {
      return decodeURIComponent(text);
    } catch (error) {
      return text;
    }
  }

  function decodeTokenValue(value) {
    const text = String(value || "");
    try {
      return decodeURIComponent(text);
    } catch (error) {
      return text;
    }
  }

  function querySegments(search) {
    const raw = String(search || "").startsWith("?")
      ? String(search || "").slice(1)
      : String(search || "");
    return raw ? raw.split("&").filter(Boolean) : [];
  }

  function querySegmentKey(segment) {
    const separator = segment.indexOf("=");
    return decodeQueryComponent(separator >= 0 ? segment.slice(0, separator) : segment);
  }

  function splitQueryToken(search) {
    const kept = [];
    let token = "";
    let found = false;
    for (const segment of querySegments(search)) {
      const separator = segment.indexOf("=");
      if (querySegmentKey(segment) === "token") {
        if (!found) token = decodeTokenValue(separator >= 0 ? segment.slice(separator + 1) : "");
        found = true;
        continue;
      }
      kept.push(segment);
    }
    return { kept, token, found };
  }

  function searchWithoutToken(search) {
    const kept = splitQueryToken(search).kept;
    return kept.length ? `?${kept.join("&")}` : "";
  }

  function readLocationParts(windowRef) {
    const loc = windowRef && windowRef.location ? windowRef.location : null;
    if (!loc) return null;
    let pathname = typeof loc.pathname === "string" ? loc.pathname : "";
    let search = typeof loc.search === "string" ? loc.search : "";
    let hash = typeof loc.hash === "string" ? loc.hash : "";
    if (!search && typeof loc.href === "string") {
      const href = loc.href;
      const hashIndex = href.indexOf("#");
      const beforeHash = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
      const queryIndex = beforeHash.indexOf("?");
      if (queryIndex >= 0) {
        search = beforeHash.slice(queryIndex);
        if (!pathname) {
          const schemeIndex = beforeHash.indexOf("://");
          const pathStart = schemeIndex >= 0 ? beforeHash.indexOf("/", schemeIndex + 3) : 0;
          pathname = pathStart >= 0 ? beforeHash.slice(pathStart, queryIndex) : "/";
        }
      }
      if (!hash && hashIndex >= 0) hash = href.slice(hashIndex);
    }
    if (!pathname) pathname = "/";
    return { pathname, search, hash };
  }

  function consumeLaunchToken(windowRef) {
    const result = { token: "", stripped: true, nextUrl: null };
    const parts = readLocationParts(windowRef);
    const loc = windowRef && windowRef.location ? windowRef.location : null;
    if (!parts || !loc) return result;
    const { kept, token, found } = splitQueryToken(parts.search);
    if (!found) return result;
    const nextSearch = kept.length ? `?${kept.join("&")}` : "";
    const nextUrl = `${parts.pathname}${nextSearch}${parts.hash}`;
    result.token = token;
    result.nextUrl = nextUrl;
    result.stripped = false;
    if (windowRef.history && typeof windowRef.history.replaceState === "function") {
      try {
        windowRef.history.replaceState(null, "", nextUrl);
        const current = readLocationParts(windowRef);
        if (
          current &&
          current.pathname === parts.pathname &&
          current.search === nextSearch &&
          (!current.hash || current.hash === parts.hash)
        ) {
          result.stripped = true;
        }
      } catch (error) {
        result.stripped = false;
      }
    }
    if (!result.stripped && typeof loc.replace === "function") {
      try {
        loc.replace(nextUrl);
      } catch (error) {
        // Keep the sanitized manual-entry fallback when reload also fails.
      }
    }
    return result;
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
    return (
      state.route === "conflicts" ||
      Boolean(state.route && typeof state.route === "object" && state.route.kind === "conflicts")
    );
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
        if (state.snapshot || state.workspace || state.detail || state.diagnostics.report) {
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

  function requireReauthentication() {
    const newlyRequired = !state.authRequired;
    state.authRequired = true;
    state.connected = false;
    if (connectionGateMessage) {
      connectionGateMessage.textContent =
        "The local service restarted or its token changed. Enter the current access token to reconnect.";
      connectionGateMessage.hidden = false;
    }
    if (newlyRequired) {
      state.statusText = "Disconnected: authentication required";
      state.connectionState = "offline";
      renderConnectionChrome();
      announceAssertive("Authentication required. Enter the current access token.");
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
    const token = tokenInput ? String(tokenInput.value || "").trim() : "";
    const response = await fetch("/api", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    if (response.status === 401) {
      requireReauthentication();
      throw new RpcFailure(response.status, `HTTP ${response.status}`);
    }
    if (!response.ok) {
      throw new RpcFailure(response.status, `HTTP ${response.status}`);
    }
    const payload = await response.json();
    if (payload.error) {
      throw new RpcFailure(payload.error.code, payload.error.message, payload.error.data);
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

  function draftVaultIdentityFor(snapshot) {
    const caps = state.capabilities || {};
    return (
      caps.vault_id ||
      caps.vault ||
      (snapshot && snapshot.vault) ||
      null
    );
  }

  function draftVaultIdentity() {
    return draftVaultIdentityFor(state.snapshot);
  }

  function resetDraftSessionState() {
    cancelDraftTimer();
    cancelFieldDraftTimer();
    cancelCaptureDraftTimer();
    if (composerOpen()) closeComposer({ restoreFocus: false });
    state.composer = null;
    state.localDrafts.clear();
    state.editBases.clear();
    state.fieldDrafts.clear();
    state.fieldBases.clear();
    state.fieldFeedback.clear();
    state.fieldEditor = null;
    state.pendingFieldRecovery = null;
    state.drafts = [];
    state.captureFiles = [];
    state.captureNodes = [];
    state.vaultFileRevisions = {};
    state.draftsHydratedFor = null;
    state.draftCompareId = null;
    state.draftLoadError = null;
    state.draftWriteError = null;
    state.draftReasserted.clear();
    state.detailMissingIds.clear();
    state.draftStore = null;
    state.draftVaultKey = null;
    removeEditorLayers();
    if (state.inlineEditor) {
      state.inlineEditor = null;
      restoreEditTitleHome();
    }
    if (editTitle) editTitle.value = "";
    state.editNotice = "";
  }

  function currentDraftStore() {
    if (!Modules.drafts) return null;
    const vault = draftVaultIdentity();
    if (!vault) return null;
    if (state.draftStore && state.draftVaultKey === vault) return state.draftStore;
    if (state.draftStore && state.draftVaultKey !== vault) {
      resetDraftSessionState();
    }
    state.draftVaultKey = vault;
    state.draftStore = Modules.drafts.createDraftStore({
      storage: storage(),
      vault,
      now: () => now().getTime(),
    });
    return state.draftStore;
  }

  function editDraftId(nodeId) {
    return Modules.drafts.draftKey("edit", nodeId, "title");
  }

  function cancelDraftTimer() {
    if (state.draftTimer === null) return;
    clearScheduledTimeout(state.draftTimer);
    state.draftTimer = null;
    state.draftTimerNodeId = null;
  }

  function fieldDraftMapKey(nodeId, field) {
    return `${nodeId}\u0000${field}`;
  }

  function fieldDraftId(nodeId, field) {
    return Modules.drafts.draftKey("edit", nodeId, field);
  }

  function cancelFieldDraftTimer() {
    if (state.fieldDraftTimer === null) return;
    clearScheduledTimeout(state.fieldDraftTimer);
    state.fieldDraftTimer = null;
    state.fieldDraftTimerKey = null;
  }

  function fieldModelForNode(nodeId) {
    const id = String(nodeId || "");
    if (!id) return null;
    const detailModel = state.detail && state.detail.model ? state.detail.model : null;
    if (detailModel && detailModel.node && String(detailModel.node.id || "") === id) {
      return detailModel;
    }
    const frames = pagedFrames();
    for (let index = frames.length - 1; index >= 0; index -= 1) {
      const model = frames[index] && frames[index].model;
      if (model && model.node && String(model.node.id || "") === id) return model;
    }
    return null;
  }

  function fieldInitialValue(field, node, model) {
    if (!Modules.fields) return "";
    const item = model || null;
    switch (field) {
      case "priority":
        return Modules.fields.priorityParam(node && node.priority);
      case "tags":
        if (item && Array.isArray(item.localTags)) return Modules.fields.tagsText(item.localTags);
        if (node && Array.isArray(node.tags)) return Modules.fields.tagsText(node.tags);
        return "";
      case "scheduled":
        return String((node && node.scheduled) || "");
      case "deadline":
        return String((node && node.deadline) || "");
      case "effort":
        return String((item && item.effort) || "");
      case "energy":
        return String((item && item.localEnergy) || "");
      case "body":
        return item && typeof item.bodyText === "string" ? item.bodyText : "";
      default:
        return "";
    }
  }

  function fieldFeedbackKey(nodeId, field) {
    return `${nodeId}:${field}`;
  }

  function fieldSavePending() {
    for (const feedback of state.fieldFeedback.values()) {
      if (
        feedback &&
        (feedback.pending ||
          feedback.phase === "pending" ||
          feedback.phase === "saving" ||
          feedback.phase === "acknowledged")
      ) {
        return true;
      }
    }
    return false;
  }

  function snapshotNodeForDraft(draft) {
    if (!draft || draft.kind !== "edit") return null;
    if (!isPaged() && (!state.snapshot || !Array.isArray(state.snapshot.nodes))) {
      return null;
    }
    return nodesForDraftLookup().find((node) => itemId(node) === draft.target) || null;
  }

  function draftBaseEntries(draft) {
    return Object.entries((draft && draft.base_revisions) || {});
  }

  function currentDraftRevisions(draft) {
    const baseEntries = draftBaseEntries(draft);
    if (baseEntries.length === 0) return {};
    if (!state.snapshot && !isPaged()) return null;
    const revisions = {};
    if (draft.kind === "edit") {
      const node = snapshotNodeForDraft(draft);
      if (!node) return null;
      for (const [path] of baseEntries) {
        const revision =
          path === node.path
            ? revisionForNode(node, "auto")
            : currentRevisionForPath(path);
        if (!revision) return null;
        revisions[path] = revision;
      }
      return revisions;
    }
    for (const [path] of baseEntries) {
      const captureFile = composerFileFor(path);
      const revision =
        (captureFile && captureFile.revision) || currentRevisionForPath(path);
      if (!revision) return null;
      revisions[path] = revision;
    }
    return revisions;
  }

  function draftStatus(draft) {
    if (!draft) return "stale";
    if (state.stale) return "stale";
    const entries = draftBaseEntries(draft);
    if (draft.kind === "edit" && !snapshotNodeForDraft(draft)) {
      if (isPaged()) {
        if (
          state.detailMissingIds &&
          state.detailMissingIds.has(String(draft.target))
        ) {
          return "stale";
        }
        if (entries.length > 0) return "off-view";
      }
      return "stale";
    }
    if (entries.length === 0) return "stale";
    const current = currentDraftRevisions(draft);
    if (!current || Object.keys(current).length === 0) return "stale";
    return Modules.drafts.baseRevisionsMatch(draft, current) ? "current" : "stale";
  }

  function draftIsStale(draft) {
    return draftStatus(draft) === "stale";
  }

  function draftCurrentValue(draft) {
    if (draft.kind !== "edit") return null;
    const node = snapshotNodeForDraft(draft);
    if (!node) return null;
    if (draft.field === "title") return node.title;
    const model = fieldModelForNode(draft.target);
    if (!model) return null;
    return fieldInitialValue(draft.field, node, model);
  }

  function hydrateSessionDrafts(drafts) {
    for (const draft of drafts || []) {
      if (draft.kind !== "edit") continue;
      if (draft.field === "title") {
        if (state.localDrafts.has(draft.target)) continue;
        if (draftStatus(draft) !== "current") continue;
        const node = snapshotNodeForDraft(draft);
        if (!node || draft.content === node.title) continue;
        state.localDrafts.set(draft.target, draft.content);
        state.editBases.set(draft.target, { ...draft.base_revisions });
        continue;
      }
      if (!Modules.fields || !Object.prototype.hasOwnProperty.call(Modules.fields.FIELD_LABELS, draft.field) || draft.field === "checklist") {
        continue;
      }
      const key = fieldDraftMapKey(draft.target, draft.field);
      if (state.fieldDrafts.has(key)) continue;
      if (draftStatus(draft) !== "current") continue;
      const node = snapshotNodeForDraft(draft);
      const model = fieldModelForNode(draft.target);
      if (!node || !model) continue;
      if (draft.content === fieldInitialValue(draft.field, node, model)) continue;
      state.fieldDrafts.set(key, draft.content);
      state.fieldBases.set(key, { ...draft.base_revisions });
    }
  }

  function renderDraftCompare(draft) {
    if (!draftsCompare) return;
    if (!draft) {
      draftsCompare.hidden = true;
      if (typeof draftsCompare.replaceChildren === "function") {
        draftsCompare.replaceChildren();
      } else {
        draftsCompare.children = [];
      }
      return;
    }
    draftsCompare.hidden = false;
    const children = [];
    const header = element("div", "exp-draft-compare-header");
    header.append(element("strong", "", "Compare draft with current vault"));
    const close = element("button", "exp-btn exp-btn-ghost exp-btn-sm", "Close");
    close.type = "button";
    close.setAttribute("data-draft-action", "close-compare");
    close.addEventListener("click", () => {
      state.draftCompareId = null;
      renderDrafts();
    });
    header.append(close);
    children.push(header);
    const status = draftStatus(draft);
    const stale = status === "stale";
    const offView = status === "off-view";
    if (stale) {
      children.push(
        element(
          "p",
          "exp-field-hint",
          "This draft is based on an older revision and will not be applied automatically. Reload, then reapply explicitly, or discard/copy the text."
        )
      );
    } else if (offView) {
      children.push(
        element(
          "p",
          "exp-field-hint",
          "This task is not loaded in the current view. Open the task to verify its revision before recovering the draft."
        )
      );
    }
    const baseEntries = draftBaseEntries(draft);
    const current = currentDraftRevisions(draft) || {};
    if (baseEntries.length > 0) {
      const details = baseEntries
        .map(([path, revision]) => {
          const nowRevision = current[path] || (offView ? "(not loaded)" : "(missing)");
          return `${path}: draft ${revision} · current ${nowRevision}`;
        })
        .join("\n");
      children.push(element("pre", "exp-draft-diff", details));
    }
    const draftLabel = element("p", "exp-draft-label", "Local draft");
    const draftValue = element("pre", "exp-draft-diff", draft.content);
    children.push(draftLabel, draftValue);
    if (draft.kind === "edit") {
      const currentValue = draftCurrentValue(draft);
      const fieldName = draft.field === "title" ? "title" : Modules.fields.fieldLabel(draft.field);
      children.push(
        element(
          "p",
          "exp-draft-label",
          draft.field === "title"
            ? "Current authoritative title"
            : `Current authoritative ${fieldName}`
        ),
        element(
          "pre",
          "exp-draft-diff",
          currentValue === null
            ? offView
              ? "Task is not loaded in the current view; open the task to verify its current value."
              : "Task not found or field value not loaded; nothing is applied automatically."
            : currentValue
        )
      );
    } else {
      const fields = draft.fields || {};
      if (fields.destination || fields.state || fields.priority) {
        const details = [
          fields.destination ? `destination ${fields.destination}` : null,
          fields.state ? `state ${fields.state}` : null,
          fields.priority ? `priority ${fields.priority}` : null,
        ]
          .filter(Boolean)
          .join(" · ");
        children.push(element("p", "exp-draft-label", "Capture fields"), element("pre", "exp-draft-diff", details));
      }
      children.push(
        element(
          "p",
          "exp-field-hint",
          "Capture drafts are local text only until the capture composer submits them explicitly."
        )
      );
    }
    const actions = element("div", "exp-draft-actions");
    const copy = element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Copy text");
    copy.type = "button";
    copy.setAttribute("data-draft-action", "copy");
    copy.addEventListener("click", () => copyDraftText(draft));
    const discard = element("button", "exp-btn exp-btn-ghost exp-btn-sm", "Discard");
    discard.type = "button";
    discard.setAttribute("data-draft-action", "discard");
    discard.addEventListener("click", () => discardDraft(draft));
    actions.append(copy, discard);
    children.push(actions);
    if (typeof draftsCompare.replaceChildren === "function") {
      draftsCompare.replaceChildren(...children);
    } else {
      draftsCompare.children = [];
      for (const child of children) {
        if (child && typeof child === "object") child.parentNode = draftsCompare;
        draftsCompare.children.push(child);
      }
    }
  }

  function renderDraftStorageStatus() {
    if (!draftStorageStatus) return;
    const error = state.draftLoadError || state.draftWriteError;
    if (!error) {
      draftStorageStatus.hidden = true;
      draftStorageStatus.textContent = "";
      return;
    }
    draftStorageStatus.hidden = false;
    if (state.draftLoadError) {
      const unavailable = /unavailable|could not be read/i.test(state.draftLoadError);
      draftStorageStatus.textContent = unavailable
        ? "Local draft storage is unavailable; drafts stay in this session until storage works."
        : "Stored local drafts could not be read and were left untouched; saving a new draft will replace them.";
    } else {
      draftStorageStatus.textContent =
        "Could not save the draft to this device; it stays in this session until storage works.";
    }
  }

  function renderDrafts() {
    renderDraftStorageStatus();
    if (!draftsSection || !draftsList) return;
    const drafts = Array.isArray(state.drafts) ? state.drafts : [];
    if (drafts.length === 0) {
      draftsSection.hidden = true;
      if (typeof draftsList.replaceChildren === "function") draftsList.replaceChildren();
      state.draftCompareId = null;
      renderDraftCompare(null);
      return;
    }
    draftsSection.hidden = false;
    const items = [];
    for (const draft of drafts) {
      const status = draftStatus(draft);
      const stale = status === "stale";
      const offView = status === "off-view";
      const item = element("li", "exp-draft-item");
      item.setAttribute("data-draft-id", draft.id);
      item.setAttribute("data-draft-kind", draft.kind);
      item.setAttribute("data-draft-stale", String(stale));
      item.setAttribute("data-draft-status", status);
      const captureDestination =
        draft.kind === "capture" && draft.fields && typeof draft.fields.destination === "string" && draft.fields.destination
          ? draft.fields.destination
          : Modules.composer
            ? Modules.composer.DEFAULT_CAPTURE_PATH
            : "inbox.org";
      const summary =
        draft.kind === "edit"
          ? `${
              draft.field === "title"
                ? "Title"
                : Modules.fields
                  ? Modules.fields.fieldLabel(draft.field)
                  : draft.field
            } edit: ${draft.content}`
          : `Capture: ${draft.content} · ${captureDestination} · ${Modules.composer ? Modules.composer.formatAge(draft.updated_at, now().getTime()) : ""}`;
      item.append(element("span", "exp-draft-title", summary));
      item.append(
        element(
          "span",
          "exp-draft-state",
          stale
            ? "Based on an older revision"
            : offView
              ? "Task not in the current view; open it to verify the draft"
              : "Draft saved locally"
        )
      );
      const actions = element("div", "exp-draft-actions");
      if (status === "current" && draft.kind === "edit") {
        const recover = element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Recover draft");
        recover.type = "button";
        recover.setAttribute("data-draft-action", "recover");
        recover.addEventListener("click", () => recoverDraft(draft));
        actions.append(recover);
      } else if (status === "current" && draft.kind === "capture") {
        const resume = element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Resume draft");
        resume.type = "button";
        resume.setAttribute("data-draft-action", "recover");
        resume.addEventListener("click", () => recoverDraft(draft));
        actions.append(resume);
      }
      if (offView) {
        const open = element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Open task");
        open.type = "button";
        open.setAttribute("data-draft-action", "open-task");
        open.addEventListener("click", () => openDraftTask(draft));
        actions.append(open);
      }
      if (stale) {
        const compare = element("button", "exp-btn exp-btn-ghost exp-btn-sm", "Compare");
        compare.type = "button";
        compare.setAttribute("data-draft-action", "compare");
        compare.addEventListener("click", () => {
          state.draftCompareId = state.draftCompareId === draft.id ? null : draft.id;
          renderDrafts();
        });
        actions.append(compare);
      }
      const copy = element("button", "exp-btn exp-btn-ghost exp-btn-sm", "Copy text");
      copy.type = "button";
      copy.setAttribute("data-draft-action", "copy");
      copy.addEventListener("click", () => copyDraftText(draft));
      actions.append(copy);
      const discard = element("button", "exp-btn exp-btn-ghost exp-btn-sm", "Discard");
      discard.type = "button";
      discard.setAttribute("data-draft-action", "discard");
      discard.addEventListener("click", () => discardDraft(draft));
      actions.append(discard);
      item.append(actions);
      items.push(item);
    }
    if (typeof draftsList.replaceChildren === "function") {
      draftsList.replaceChildren(...items);
    } else {
      draftsList.children = [];
      for (const item of items) {
        if (item && typeof item === "object") item.parentNode = draftsList;
        draftsList.children.push(item);
      }
    }
    const compared = draftsCompare
      ? state.drafts.find((draft) => draft.id === state.draftCompareId)
      : null;
    renderDraftCompare(compared || null);
  }

  function loadStoredDrafts(options) {
    const config = options || {};
    const store = currentDraftStore();
    if (!store) {
      state.drafts = [];
      state.draftLoadError = null;
      renderDrafts();
      return { ok: false, drafts: [] };
    }
    const result = store.load();
    if (!result.ok) {
      state.draftLoadError = result.error || "Device storage could not be read.";
      state.drafts = Array.isArray(result.drafts) ? result.drafts : [];
      renderDrafts();
      return result;
    }
    state.draftLoadError = null;
    state.drafts = result.drafts;
    if (config.hydrate) hydrateSessionDrafts(result.drafts);
    if (state.draftCompareId && !state.drafts.some((draft) => draft.id === state.draftCompareId)) {
      state.draftCompareId = null;
    }
    renderDrafts();
    return result;
  }

  function refreshPagedDrafts() {
    if (!Modules.drafts || !isPaged()) return;
    if (!state.workspace && !state.detail) return;
    const store = currentDraftStore();
    if (!store) return;
    state.draftsHydratedFor = state.draftVaultKey;
    loadStoredDrafts({ hydrate: true });
    renderDrafts();
  }

  function broadcastDraftsChanged() {
    if (!draftChannel) return;
    try {
      draftChannel.postMessage({ type: "drafts-changed" });
    } catch (error) {
      // Cross-tab invalidation is best effort; storage events still update other tabs.
    }
  }

  function broadcastVaultChanged() {
    if (!draftChannel || typeof vaultIdentity !== "function") return;
    try {
      draftChannel.postMessage({ type: "vault-changed", vault: vaultIdentity() });
    } catch (error) {
      // Cross-tab stale hints are best effort; revision-checked writes remain authoritative.
    }
  }

  function markStaleFromAnotherTab() {
    if (!state.attempted || state.stale) return;
    state.editNotice = "";
    preserveEditorDraftOnExternalChange();
    setStale(
      "The vault changed in another tab. Reload to show current data; the views below may be stale."
    );
    if (state.connected) setStatus("Connected — vault changed");
    updatePagedControls();
    updateEditPanel();
    syncEngineState();
  }

  function sameBaseRevisions(left, right) {
    const leftEntries = Object.entries(left || {}).sort(([a], [b]) => a.localeCompare(b));
    const rightEntries = Object.entries(right || {}).sort(([a], [b]) => a.localeCompare(b));
    if (leftEntries.length !== rightEntries.length) return false;
    return leftEntries.every(([path, revision], index) => {
      const other = rightEntries[index];
      return Boolean(other) && other[0] === path && other[1] === revision;
    });
  }

  function dirtySessionDrafts() {
    const dirty = new Map();
    if (engine && editTitle) {
      const top = engine.topLayer();
      const node = state.inlineEditor ? inlineEditorNode() : selectedNode();
      if (top && top.kind === "editor" && node) {
        const value = editTitle.value || "";
        const original =
          top.data && top.data.original !== undefined ? top.data.original : node.title;
        if (value && value !== original) dirty.set(itemId(node), { node, title: value });
      }
    }
    for (const [nodeId, value] of state.localDrafts.entries()) {
      if (!value || dirty.has(nodeId)) continue;
      if (!state.snapshot && !isPaged()) continue;
      const node = findNodeById(nodeId);
      if (!node || value === node.title) continue;
      dirty.set(nodeId, { node, title: value });
    }
    return dirty;
  }

  function dirtyFieldDrafts() {
    const dirty = new Map();
    if (state.fieldEditor) {
      const node = fieldEditorNode(state.fieldEditor);
      const model = fieldModelForNode(state.fieldEditor.nodeId);
      if (node && state.fieldEditor.draft !== fieldInitialValue(state.fieldEditor.field, node, model)) {
        dirty.set(state.fieldEditor.key, {
          node,
          field: state.fieldEditor.field,
          content: state.fieldEditor.draft,
        });
      }
    }
    for (const [key, content] of state.fieldDrafts.entries()) {
      if (dirty.has(key) || !content) continue;
      const split = key.split("\u0000");
      const nodeId = split[0];
      const field = split[1];
      if (!nodeId || !field) continue;
      const node = findNodeById(nodeId);
      const model = fieldModelForNode(nodeId);
      if (!node || content === fieldInitialValue(field, node, model)) continue;
      dirty.set(key, { node, field, content });
    }
    return dirty;
  }

  function reassertDirtyDraftsForRefresh() {
    if (!Modules.drafts || !storage() || !currentDraftStore()) return 0;
    const store = currentDraftStore();
    const dirty = dirtySessionDrafts();
    const fieldDirty = dirtyFieldDrafts();
    const dirtyCapture =
      composerOpen() && captureDraftHasContent() ? state.composer : null;
    if (dirty.size === 0 && fieldDirty.size === 0 && !dirtyCapture) return 0;
    const loaded = store.load();
    if (!loaded.ok) {
      state.draftLoadError = loaded.error || "Device storage could not be read.";
      renderDraftStorageStatus();
      return 0;
    }
    let writes = 0;
    for (const [nodeId, entry] of dirty) {
      const id = editDraftId(nodeId);
      const existing = loaded.drafts.find((draft) => draft.id === id) || null;
      let base = state.editBases.get(nodeId) || null;
      if (!base || Object.keys(base).length === 0) {
        base =
          existing && Object.keys(existing.base_revisions || {}).length > 0
            ? { ...existing.base_revisions }
            : null;
      }
      if (!base || Object.keys(base).length === 0) {
        const revision = revisionForNode(entry.node, "auto");
        if (!revision) continue;
        base = { [entry.node.path]: revision };
      }
      const signature = `${entry.title}\u0000${JSON.stringify(base)}`;
      const prior = state.draftReasserted.get(id);
      if (existing && existing.content === entry.title && sameBaseRevisions(existing.base_revisions, base)) {
        continue;
      }
      if (existing && existing.content !== entry.title && prior && prior.signature === signature) {
        continue;
      }
      state.editBases.set(nodeId, { ...base });
      state.draftReasserted.set(id, { signature });
      const result = store.save({
        kind: "edit",
        target: nodeId,
        field: "title",
        content: entry.title,
        base_revisions: base,
      });
      if (!result.ok) {
        state.draftWriteError = result.error || "Device storage rejected saving the draft.";
      } else {
        state.draftWriteError = null;
        writes += 1;
      }
    }
    for (const [key, entry] of fieldDirty) {
      const nodeId = itemId(entry.node);
      const id = fieldDraftId(nodeId, entry.field);
      const existing = loaded.drafts.find((draft) => draft.id === id) || null;
      let base = state.fieldBases.get(key) || null;
      if (!base || Object.keys(base).length === 0) {
        base =
          existing && Object.keys(existing.base_revisions || {}).length > 0
            ? { ...existing.base_revisions }
            : null;
      }
      if (!base || Object.keys(base).length === 0) {
        const revision = revisionForNode(entry.node, "auto");
        if (!revision) continue;
        base = { [entry.node.path]: revision };
      }
      const signature = `${entry.content}\u0000${JSON.stringify(base)}`;
      const prior = state.draftReasserted.get(id);
      if (
        existing &&
        existing.content === entry.content &&
        sameBaseRevisions(existing.base_revisions, base)
      ) {
        continue;
      }
      if (existing && existing.content !== entry.content && prior && prior.signature === signature) {
        continue;
      }
      state.fieldBases.set(key, { ...base });
      state.draftReasserted.set(id, { signature });
      const result = store.save({
        kind: "edit",
        target: nodeId,
        field: entry.field,
        content: entry.content,
        base_revisions: base,
      });
      if (!result.ok) {
        state.draftWriteError = result.error || "Device storage rejected saving the draft.";
      } else {
        state.draftWriteError = null;
        writes += 1;
      }
    }
    if (dirtyCapture) {
      const id = captureDraftId();
      const existing = loaded.drafts.find((draft) => draft.id === id) || null;
      const base = composerDraftBase();
      if (base) {
        const fields = captureDraftFields(dirtyCapture);
        const signature = `${dirtyCapture.title}\u0000${JSON.stringify(fields)}\u0000${JSON.stringify(base)}`;
        const prior = state.draftReasserted.get(id);
        const sameFields =
          existing &&
          JSON.stringify(existing.fields || {}) === JSON.stringify(fields) &&
          sameBaseRevisions(existing.base_revisions, base);
        if (
          !(existing && existing.content === dirtyCapture.title && sameFields) &&
          !(existing && prior && prior.signature === signature)
        ) {
          state.draftReasserted.set(id, { signature });
          const result = store.save({
            kind: "capture",
            target: "new",
            field: "capture",
            content: dirtyCapture.title,
            fields,
            base_revisions: base,
          });
          if (!result.ok) {
            state.draftWriteError =
              result.error || "Device storage rejected saving the draft.";
          } else {
            state.draftWriteError = null;
            writes += 1;
          }
        }
      }
    }
    return writes;
  }

  function writeEditDraftNow(node, title, options) {
    if (!node || !Modules.drafts) return null;
    const store = currentDraftStore();
    if (!store) return null;
    const config = options || {};
    const nodeId = itemId(node);
    const id = editDraftId(nodeId);
    if (!title || title === node.title) {
      const removed = store.remove(id);
      state.draftReasserted.delete(id);
      if (!removed.ok) {
        state.draftWriteError = removed.error || "Device storage rejected removing the draft.";
      } else {
        state.draftWriteError = null;
      }
      state.editBases.delete(nodeId);
      loadStoredDrafts({ hydrate: false });
      if (removed.ok) broadcastDraftsChanged();
      return null;
    }
    let base = null;
    if (!config.rebase) {
      const existingBase = state.editBases.get(nodeId);
      if (existingBase && Object.keys(existingBase).length > 0) base = { ...existingBase };
    }
    if (!base || Object.keys(base).length === 0) {
      const surface =
        config.surface ||
        (state.inlineEditor &&
        (itemId(node) === state.inlineEditor.nodeId ||
          nodeKey(node) === state.inlineEditor.nodeKey)
          ? state.inlineEditor.surface
          : "auto");
      const revision = revisionForNode(node, surface);
      base = revision ? { [node.path]: revision } : null;
    }
    if (!base || Object.keys(base).length === 0) {
      state.draftWriteError = "Draft base revision is unavailable; the draft stays in this session.";
      renderDraftStorageStatus();
      return null;
    }
    state.editBases.set(nodeId, { ...base });
    const result = store.save({
      kind: "edit",
      target: nodeId,
      field: "title",
      content: title,
      base_revisions: base,
    });
    if (!result.ok) {
      state.draftWriteError = result.error || "Device storage rejected saving the draft.";
    } else {
      state.draftWriteError = null;
      state.draftReasserted.delete(id);
    }
    loadStoredDrafts({ hydrate: false });
    if (result.ok) broadcastDraftsChanged();
    return result && result.ok ? result.draft : null;
  }

  function clearEditDraft(nodeId, expectedTitle) {
    const store = currentDraftStore();
    let changed = false;
    const id = Modules.drafts ? editDraftId(nodeId) : "";
    if (store && Modules.drafts) {
      const existing =
        expectedTitle !== undefined && typeof store.get === "function"
          ? store.get("edit", nodeId, "title")
          : null;
      if (expectedTitle === undefined || !existing || existing.content === expectedTitle) {
        const result = store.remove(id);
        changed = Boolean(result && result.removed);
        if (!result.ok) {
          state.draftWriteError = result.error || "Device storage rejected removing the draft.";
        } else if (changed) {
          state.draftWriteError = null;
        }
      }
    }
    if (id) state.draftReasserted.delete(id);
    state.localDrafts.delete(nodeId);
    state.editBases.delete(nodeId);
    loadStoredDrafts({ hydrate: false });
    if (changed || expectedTitle === undefined) broadcastDraftsChanged();
  }

  function ensureEditDraftStored(nodeId, title) {
    if (!state.snapshot && !isPaged()) return;
    const node = findNodeById(nodeId);
    if (!node || !title || title === node.title) return;
    if (!storage() || !currentDraftStore()) return;
    writeEditDraftNow(node, title, {});
  }

  function preserveEditorDraftOnExternalChange() {
    const fieldEditor = state.fieldEditor;
    if (fieldEditor) {
      const node = fieldEditorNode(fieldEditor);
      const model = fieldModelForNode(fieldEditor.nodeId);
      if (node && model && fieldEditor.draft !== fieldInitialValue(fieldEditor.field, node, model)) {
        const key = fieldEditor.key;
        state.fieldDrafts.set(key, fieldEditor.draft);
        if (!state.fieldBases.has(key)) {
          const revision = revisionForNode(node, fieldEditor.surface);
          if (revision) {
            state.fieldBases.set(key, { [node.path]: revision });
          }
        }
        ensureFieldDraftStored(fieldEditor.nodeId, fieldEditor.field, fieldEditor.draft);
        return;
      }
    }
    const node = state.inlineEditor ? inlineEditorNode() : selectedNode();
    if (!node || !editTitle) return;
    const value = editTitle.value;
    if (!value || value === node.title) return;
    const nodeId = itemId(node);
    state.localDrafts.set(nodeId, value);
    if (!state.editBases.has(nodeId)) {
      const revision = revisionForNode(
        node,
        state.inlineEditor ? state.inlineEditor.surface : "auto"
      );
      if (revision) state.editBases.set(nodeId, { [node.path]: revision });
    }
    ensureEditDraftStored(nodeId, value);
  }

  function writeFieldDraftNow(node, field, content, options) {
    if (!node || !Modules.drafts || !Modules.fields) return null;
    const store = currentDraftStore();
    if (!store) return null;
    const config = options || {};
    const nodeId = itemId(node);
    const key = fieldDraftMapKey(nodeId, field);
    const id = fieldDraftId(nodeId, field);
    const model = config.model || fieldModelForNode(nodeId);
    const current = fieldInitialValue(field, node, model);
    if (!content || content === current) {
      const removed = store.remove(id);
      state.draftReasserted.delete(id);
      if (!removed.ok) {
        state.draftWriteError = removed.error || "Device storage rejected removing the draft.";
      } else {
        state.draftWriteError = null;
      }
      state.fieldDrafts.delete(key);
      state.fieldBases.delete(key);
      loadStoredDrafts({ hydrate: false });
      if (removed.ok) broadcastDraftsChanged();
      return null;
    }
    let base = null;
    if (!config.rebase) {
      const existingBase = state.fieldBases.get(key);
      if (existingBase && Object.keys(existingBase).length > 0) base = { ...existingBase };
    }
    if (!base || Object.keys(base).length === 0) {
      const surface =
        config.surface ||
        (state.fieldEditor && state.fieldEditor.key === key ? state.fieldEditor.surface : "auto");
      const revision = revisionForNode(node, surface);
      base = revision ? { [node.path]: revision } : null;
    }
    if (!base || Object.keys(base).length === 0) {
      state.draftWriteError = "Draft base revision is unavailable; the draft stays in this session.";
      renderDraftStorageStatus();
      return null;
    }
    state.fieldBases.set(key, { ...base });
    const result = store.save({
      kind: "edit",
      target: nodeId,
      field,
      content,
      base_revisions: base,
    });
    if (!result.ok) {
      state.draftWriteError = result.error || "Device storage rejected saving the draft.";
    } else {
      state.draftWriteError = null;
      state.draftReasserted.delete(id);
    }
    loadStoredDrafts({ hydrate: false });
    if (result.ok) broadcastDraftsChanged();
    return result && result.ok ? result.draft : null;
  }

  function ensureFieldDraftStored(nodeId, field, content) {
    if (!state.snapshot && !isPaged()) return;
    const node = findNodeById(nodeId);
    if (!node || !content) return;
    if (!storage() || !currentDraftStore()) return;
    writeFieldDraftNow(node, field, content, {});
  }

  function scheduleFieldDraftSave(node, field, content, options) {
    if (!Modules.drafts || !storage() || !currentDraftStore()) return;
    cancelFieldDraftTimer();
    const nodeId = itemId(node);
    const key = fieldDraftMapKey(nodeId, field);
    const model = fieldModelForNode(nodeId);
    if (!content || content === fieldInitialValue(field, node, model)) return;
    state.fieldDraftTimerKey = key;
    state.fieldDraftTimer = scheduleTimeout(() => {
      state.fieldDraftTimer = null;
      state.fieldDraftTimerKey = null;
      const current = findNodeById(nodeId) || node;
      if (current) {
        writeFieldDraftNow(current, field, content, {
          model,
          surface:
            state.fieldEditor && state.fieldEditor.key === key
              ? state.fieldEditor.surface
              : (options && options.surface) || "auto",
        });
      }
    }, Modules.drafts.DEBOUNCE_MS);
  }

  function flushFieldDraft(node, field, content, options) {
    cancelFieldDraftTimer();
    if (!node || !Modules.drafts || !storage() || !currentDraftStore()) return null;
    return writeFieldDraftNow(node, field, content, options);
  }

  function clearFieldDraft(nodeId, field, expectedContent) {
    const store = currentDraftStore();
    const key = fieldDraftMapKey(nodeId, field);
    const id = Modules.drafts ? fieldDraftId(nodeId, field) : "";
    let changed = false;
    if (store && Modules.drafts) {
      const existing =
        expectedContent !== undefined && typeof store.get === "function"
          ? store.get("edit", nodeId, field)
          : null;
      if (expectedContent === undefined || !existing || existing.content === expectedContent) {
        const result = store.remove(id);
        changed = Boolean(result && result.removed);
        if (!result.ok) {
          state.draftWriteError = result.error || "Device storage rejected removing the draft.";
        } else if (changed) {
          state.draftWriteError = null;
        }
      }
    }
    if (id) state.draftReasserted.delete(id);
    state.fieldDrafts.delete(key);
    state.fieldBases.delete(key);
    if (state.fieldDraftTimerKey === key) cancelFieldDraftTimer();
    loadStoredDrafts({ hydrate: false });
    if (changed || expectedContent === undefined) broadcastDraftsChanged();
  }

  function scheduleEditDraftSave(node, title) {
    if (!Modules.drafts || !storage() || !currentDraftStore()) return;
    cancelDraftTimer();
    if (!node || !title || title === node.title) return;
    const nodeId = itemId(node);
    state.draftTimerNodeId = nodeId;
    state.draftTimer = scheduleTimeout(() => {
      state.draftTimer = null;
      state.draftTimerNodeId = null;
      const current = findNodeById(nodeId) || node;
      if (current) {
        writeEditDraftNow(current, title, {
          surface:
            state.inlineEditor &&
            (itemId(current) === state.inlineEditor.nodeId ||
              nodeKey(current) === state.inlineEditor.nodeKey)
              ? state.inlineEditor.surface
              : "auto",
        });
      }
    }, Modules.drafts.DEBOUNCE_MS);
  }

  function flushEditDraft(node, title, options) {
    cancelDraftTimer();
    if (!node || !Modules.drafts || !storage() || !currentDraftStore()) return null;
    return writeEditDraftNow(node, title, options);
  }

  function captureDraftId() {
    return Modules.drafts ? Modules.drafts.draftKey("capture", "new", "capture") : "capture:new:capture";
  }

  function cancelCaptureDraftTimer() {
    if (state.captureDraftTimer === null || state.captureDraftTimer === undefined) return;
    clearScheduledTimeout(state.captureDraftTimer);
    state.captureDraftTimer = null;
  }

  function captureDraftFields(composer) {
    const current = composer || state.composer;
    const fields = {};
    if (!current) return fields;
    if (current.destination) fields.destination = String(current.destination);
    if (current.stateValue) fields.state = String(current.stateValue);
    if (current.priority) fields.priority = String(current.priority);
    if (current.relative) {
      if (current.relative.intent) fields.intent = String(current.relative.intent);
      fields.placement = current.relative.placement;
      if (current.relative.anchorId) fields.anchor_id = String(current.relative.anchorId);
      if (current.relative.anchorTitle) fields.anchor_title = String(current.relative.anchorTitle);
      if (current.relative.anchorPath) fields.anchor_path = String(current.relative.anchorPath);
      if (current.relative.anchorLevel) fields.anchor_level = String(current.relative.anchorLevel);
      if (current.relative.anchorState) fields.anchor_state = String(current.relative.anchorState);
      if (current.relative.anchorTerminal) fields.anchor_terminal = "true";
    }
    return fields;
  }

  function captureDraftHasContent(composer) {
    const current = composer || state.composer;
    if (!current) return false;
    const baselineState = current.defaultStateValue || "";
    return Boolean(
      String(current.title || "").length > 0 ||
        (current.stateValue && current.stateValue !== baselineState) ||
        current.priority
    );
  }

  function composerDraftBase() {
    if (!composerOpen()) return null;
    const destination = state.composer.destination;
    if (!destination) return null;
    const file = composerFileFor(destination);
    const revision =
      (file && file.revision) || currentRevisionForPath(destination) || null;
    if (!revision) return null;
    return { [destination]: revision };
  }

  function writeCaptureDraftNow() {
    if (!composerOpen()) return null;
    const composer = state.composer;
    const store = storage() && currentDraftStore();
    if (!store || !Modules.drafts) {
      composer.draftStatus = captureDraftHasContent() ? "session" : "empty";
      updateComposerUi();
      return null;
    }
    if (!captureDraftHasContent(composer)) {
      const id = captureDraftId();
      const result = store.remove(id);
      state.draftReasserted.delete(id);
      if (!result.ok) {
        state.draftWriteError = result.error || "Device storage rejected removing the draft.";
      } else {
        state.draftWriteError = null;
      }
      composer.draftStatus = "empty";
      loadStoredDrafts({ hydrate: false });
      if (result.ok) broadcastDraftsChanged();
      renderDraftStorageStatus();
      updateComposerUi();
      return null;
    }
    const base = composerDraftBase();
    if (!base) {
      composer.draftStatus = "session";
      composer.draftNotice = "Draft base revision is unavailable; the draft stays in this session.";
      renderDraftStorageStatus();
      updateComposerUi();
      return null;
    }
    const result = store.save({
      kind: "capture",
      target: "new",
      field: "capture",
      content: composer.title || "",
      fields: captureDraftFields(composer),
      base_revisions: base,
    });
    if (!result.ok) {
      state.draftWriteError = result.error || "Device storage rejected saving the draft.";
      composer.draftStatus = "session";
    } else {
      state.draftWriteError = null;
      composer.draftStatus = "saved";
      composer.draftNotice = "";
      state.draftReasserted.delete(captureDraftId());
    }
    loadStoredDrafts({ hydrate: false });
    if (result.ok) broadcastDraftsChanged();
    renderDraftStorageStatus();
    updateComposerUi();
    return result.ok ? result.draft : null;
  }

  function scheduleCaptureDraftSave() {
    if (!composerOpen() || !Modules.drafts) return;
    cancelCaptureDraftTimer();
    if (!captureDraftHasContent()) {
      writeCaptureDraftNow();
      return;
    }
    state.captureDraftTimer = scheduleTimeout(() => {
      state.captureDraftTimer = null;
      if (composerOpen()) writeCaptureDraftNow();
    }, Modules.drafts.DEBOUNCE_MS);
  }

  function flushCaptureDraft() {
    cancelCaptureDraftTimer();
    return writeCaptureDraftNow();
  }

  function clearCaptureDraft() {
    cancelCaptureDraftTimer();
    const id = captureDraftId();
    const store = currentDraftStore();
    let changed = false;
    if (store) {
      const result = store.remove(id);
      changed = Boolean(result && result.removed);
      if (!result.ok) {
        state.draftWriteError = result.error || "Device storage rejected removing the draft.";
      } else if (changed) {
        state.draftWriteError = null;
      }
    }
    state.draftReasserted.delete(id);
    loadStoredDrafts({ hydrate: false });
    if (changed) broadcastDraftsChanged();
  }

  function cleanupMatchingStoredDrafts() {
    if ((!state.snapshot || !Array.isArray(state.snapshot.nodes)) && !isPaged()) return;
    if (state.drafts.length === 0) return;
    const store = currentDraftStore();
    let changed = false;
    for (const draft of state.drafts.slice()) {
      if (draft.kind !== "edit") continue;
      if (draft.field === "title") {
        const node = findNodeById(draft.target);
        if (!node || node.title !== draft.content) continue;
        state.localDrafts.delete(draft.target);
        state.editBases.delete(draft.target);
        state.draftReasserted.delete(draft.id);
        if (store) store.remove(draft.id);
        state.drafts = state.drafts.filter((entry) => entry.id !== draft.id);
        changed = true;
        continue;
      }
      const node = findNodeById(draft.target);
      const model = fieldModelForNode(draft.target);
      if (!node || !model) continue;
      if (fieldInitialValue(draft.field, node, model) !== draft.content) continue;
      const key = fieldDraftMapKey(draft.target, draft.field);
      state.fieldDrafts.delete(key);
      state.fieldBases.delete(key);
      state.draftReasserted.delete(draft.id);
      if (store) store.remove(draft.id);
      state.drafts = state.drafts.filter((entry) => entry.id !== draft.id);
      changed = true;
    }
    if (!changed) return;
    if (state.draftCompareId && !state.drafts.some((draft) => draft.id === state.draftCompareId)) {
      state.draftCompareId = null;
    }
    broadcastDraftsChanged();
    renderDrafts();
  }

  function copyDraftText(draft) {
    if (!draft) return;
    copyText(draft.content, "Draft text");
  }

  function openDraftTask(draft) {
    if (!draft || draft.kind !== "edit" || !draft.target) return;
    if (!isPaged()) return;
    if (titleEditorActive()) {
      blockSelectionWhileEditing("Finish or cancel title editing before opening this task.");
      return;
    }
    const target = String(draft.target);
    if (!target || target.includes("\u0000")) {
      announce("This task has no durable Org ID for a detail page.");
      return;
    }
    state.draftCompareId = null;
    navigate(Modules.workspace.idPath(target));
  }

  function recoverDraft(draft) {
    if (!draft) return;
    const status = draftStatus(draft);
    if (status === "off-view") {
      announce("The task for this draft is not in the current view. Open the task to verify its revision.");
      return;
    }
    if (status === "stale") {
      state.draftCompareId = draft.id;
      renderDrafts();
      announce(
        "Draft is based on an older revision. Compare, discard or copy the text; it will not be applied automatically."
      );
      return;
    }
    if (draft.kind === "edit" && draft.field !== "title") {
      if (!vaultEditingAllowed()) {
        announce("Vault is read-only; draft recovery is unavailable and no changes were written.");
        return;
      }
      const node = snapshotNodeForDraft(draft);
      if (!node) {
        announce("The task for this draft is not in the current snapshot.");
        return;
      }
      const nodeId = itemId(node);
      if (state.inlineEditor) closeInlineEditorState({ render: false });
      if (state.fieldEditor) closeFieldEditorState({ render: false, closeLayer: true, restoreFocus: false });
      else removeEditorLayers();
      const model = fieldModelForNode(nodeId);
      const detailMatch =
        state.detail &&
        state.detail.model &&
        state.detail.model.node &&
        String(state.detail.model.node.id || "") === String(nodeId);
      const peekMatch =
        currentPeekFrame() &&
        currentPeekFrame().model &&
        currentPeekFrame().model.node &&
        String(currentPeekFrame().model.node.id || "") === String(nodeId);
      state.fieldDrafts.set(fieldDraftMapKey(nodeId, draft.field), draft.content);
      state.fieldBases.set(fieldDraftMapKey(nodeId, draft.field), {
        ...draft.base_revisions,
      });
      if (!model || (!detailMatch && !peekMatch)) {
        state.pendingFieldRecovery = { nodeId, field: draft.field };
        if (isPaged() && node.id) {
          navigate(Modules.workspace.idPath(node.id));
          announce("Opening task detail to recover the field draft.");
          return;
        }
        announce("The field draft target is not loaded in a detail or Peek surface.");
        return;
      }
      openFieldEditor(draft.field, node, detailMatch ? "detail" : "peek", {
        recovered: true,
      });
      return;
    }
    if (draft.kind === "edit") {
      if (!vaultEditingAllowed()) {
        announce("Vault is read-only; draft recovery is unavailable and no changes were written.");
        return;
      }
      const node = snapshotNodeForDraft(draft);
      if (!node) {
        announce("The task for this draft is not in the current snapshot.");
        return;
      }
      state.localDrafts.set(itemId(node), draft.content);
      state.editBases.set(itemId(node), { ...draft.base_revisions });
      if (state.inlineEditor) {
        closeInlineEditorState({ render: false });
      } else {
        removeEditorLayers();
      }
      if (isPaged()) {
        const visible = visibleEntries().some((entry) => itemId(entry.node) === itemId(node));
        const detailNode =
          state.detail && state.detail.model ? state.detail.model.node : null;
        const peekModel =
          currentPeekFrame() && currentPeekFrame().model
            ? currentPeekFrame().model.node
            : null;
        const inDetail = detailNode && itemId(detailNode) === itemId(node);
        const inPeek = peekModel && itemId(peekModel) === itemId(node);
        if (inDetail || inPeek) {
          executeEditTitle(null, {});
          return;
        }
        if (!visible) {
          announce("The task for this draft is not in the current view.");
          return;
        }
      }
      selectNode(node);
      executeEditTitle(null, {});
      return;
    }
    if (draft.kind === "capture") {
      if (!captureCreateAnyAvailable() || captureCreateDisabledReason()) {
        announce("Vault is read-only; capture draft recovery is unavailable and no changes were written.");
        return;
      }
      if (composerOpen()) {
        applyCaptureDraftToComposer(draft);
        return;
      }
      const opened = openComposer({
        draft,
        source: "draft",
        returnTarget: currentReturnTarget(),
      });
      if (opened) announce("Capture draft resumed.");
      return;
    }
    announce("Capture drafts are stored locally and resume explicitly from the composer or Drafts list.");
  }

  function discardDraft(draft) {
    if (!draft) return;
    const isFieldEdit = draft.kind === "edit" && draft.field !== "title";
    const store = currentDraftStore();
    let removed = false;
    if (store) {
      const result = store.remove(draft.id);
      removed = Boolean(result && result.removed);
      if (!result.ok) {
        state.draftWriteError = result.error || "Device storage rejected removing the draft.";
      } else if (removed) {
        state.draftWriteError = null;
      }
    }
    state.draftReasserted.delete(draft.id);
    if (state.draftCompareId === draft.id) state.draftCompareId = null;
    if (isFieldEdit) {
      const key = fieldDraftMapKey(draft.target, draft.field);
      const session = state.fieldDrafts.has(key) ? state.fieldDrafts.get(key) : undefined;
      const hasNewerFieldDraft = session !== undefined && session !== draft.content;
      if (!hasNewerFieldDraft) {
        state.fieldDrafts.delete(key);
        state.fieldBases.delete(key);
        if (state.fieldDraftTimerKey === key) cancelFieldDraftTimer();
        if (
          state.fieldEditor &&
          state.fieldEditor.key === key &&
          state.fieldEditor.draft === draft.content
        ) {
          const node = fieldEditorNode(state.fieldEditor) || snapshotNodeForDraft(draft);
          const model = fieldModelForNode(draft.target);
          const initial = node ? fieldInitialValue(draft.field, node, model) : "";
          state.fieldEditor.draft = initial;
          if (state.fieldEditor.nodes && state.fieldEditor.nodes.input) {
            state.fieldEditor.nodes.input.value = initial;
          }
          const top = engine && typeof engine.topLayer === "function" ? engine.topLayer() : null;
          if (top && top.kind === "editor" && top.data) {
            engine.updateTopLayerData({ draft: initial, dirty: false });
          }
          state.fieldEditor.shouldFocus = true;
          updateAllFieldFeedbackDom();
          syncFieldEditorDom();
        }
      }
      loadStoredDrafts({ hydrate: false });
      if (removed) broadcastDraftsChanged();
      updateEditPanel();
      announce(
        hasNewerFieldDraft
          ? "Stored draft discarded; newer editor draft kept."
          : "Draft discarded."
      );
      return;
    }
    const sessionDraft = state.localDrafts.get(draft.target);
    const hasNewerSessionDraft =
      draft.kind === "edit" && sessionDraft !== undefined && sessionDraft !== draft.content;
    if (!hasNewerSessionDraft) {
      state.localDrafts.delete(draft.target);
      state.editBases.delete(draft.target);
      if (state.draftTimerNodeId === draft.target) cancelDraftTimer();
    }
    if (state.draftCompareId === draft.id) state.draftCompareId = null;
    if (draft.kind === "capture" && composerOpen() && state.composer) {
      const composer = state.composer;
      const fields = draft.fields || {};
      const sameTitle = (composer.title || "") === (draft.content || "");
      const sameDestination =
        !fields.destination || composer.destination === fields.destination;
      if (!hasNewerSessionDraft && sameTitle && sameDestination) {
        composer.title = "";
        composer.stateValue = fields.state || "";
        composer.priority = fields.priority || "";
        composer.resumeDraftId = null;
        composer.draftStatus = "empty";
        if (composer.ui && composer.ui.titleInput) composer.ui.titleInput.value = "";
        syncComposerLayer();
        updateComposerUi();
      }
    }
    if (draft.kind === "edit" && editTitle) {
      const node = state.inlineEditor
        ? inlineEditorNode()
        : selectedNode() || snapshotNodeForDraft(draft);
      const top = engine ? engine.topLayer() : null;
      const editorMatches =
        editTitle.value === draft.content ||
        Boolean(top && top.kind === "editor" && top.data && top.data.draft === draft.content);
      if (!hasNewerSessionDraft && node && itemId(node) === draft.target && editorMatches) {
        editTitle.value = node.title;
        if (state.inlineEditor) {
          state.inlineEditor.draft = node.title;
        }
        if (top && top.kind === "editor" && top.data) {
          engine.updateTopLayerData({ draft: node.title, dirty: false });
        }
        state.editNotice = "Draft discarded.";
      }
    }
    loadStoredDrafts({ hydrate: false });
    if (removed) broadcastDraftsChanged();
    updateEditPanel();
    announce(
      hasNewerSessionDraft && draft.kind === "edit"
        ? "Stored draft discarded; newer editor draft kept."
        : "Draft discarded."
    );
  }

  function refreshDraftsAfterExternalChange() {
    if (!state.draftStore || state.draftRefreshActive) return;
    state.draftRefreshActive = true;
    try {
      reassertDirtyDraftsForRefresh();
      loadStoredDrafts({ hydrate: false });
    } finally {
      state.draftRefreshActive = false;
    }
  }

  function handleDraftStorageEvent(event) {
    if (!state.draftStore) return;
    if (event && typeof event.key === "string" && event.key !== state.draftStore.key) return;
    refreshDraftsAfterExternalChange();
  }

  function handleDraftBroadcast(event) {
    const data = event && event.data;
    if (!data) return;
    if (data.type === "drafts-changed") {
      refreshDraftsAfterExternalChange();
      return;
    }
    if (data.type === "vault-changed") {
      if (typeof data.vault !== "string" || !data.vault) return;
      if (data.vault !== vaultIdentity()) return;
      markStaleFromAnotherTab();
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

  function isFocusableElement(node) {
    if (!node || typeof node !== "object") return false;
    if (node.disabled === true || node.hidden === true || node.inert === true) return false;
    const tag = String(node.tagName || "").toLowerCase();
    if (["a", "button", "input", "select", "textarea"].includes(tag)) return true;
    if (typeof node.getAttribute === "function") {
      const tabindex = node.getAttribute("tabindex");
      if (tabindex !== null && tabindex !== undefined && String(tabindex) !== "-1") return true;
    }
    return false;
  }

  function focusableElements(container) {
    if (!container) return [];
    const found = [];
    const visit = (node) => {
      if (!node || typeof node !== "object") return;
      if (node !== container && (node.hidden === true || node.inert === true)) return;
      if (node !== container && isFocusableElement(node)) found.push(node);
      for (const child of Array.from(node.children || [])) {
        if (!child || typeof child !== "object" || child.tagName === "#TEXT") continue;
        visit(child);
      }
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
    if (event.defaultPrevented) return;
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
    if (!Modules.exportModule) {
      return { active: null, displayed: [], nodes: [], scope: "view" };
    }
    if (isPaged()) {
      const route = state.route;
      const exportableRoute =
        route &&
        ["view", "query", "tag", "my-work", "saved-view"].includes(route.kind) &&
        !(route.kind === "my-work" && route.tab === "activity");
      const workspace = state.workspace;
      if (!exportableRoute || !workspace || !Array.isArray(workspace.nodes)) {
        return { active: null, displayed: [], nodes: [], scope: "view" };
      }
      const activeId = route.viewId || route.name || "view";
      const active = { id: activeId, label: workspace.label, layout: workspace.layout || "list" };
      const synthetic = {
        nodes: workspace.nodes,
        views: [
          {
            id: activeId,
            sections: [{ label: null, items: workspace.nodes.map((_, index) => index) }],
          },
        ],
      };
      const source = Modules.exportModule.nodesForDisplayedView(
        synthetic,
        activeId,
        state.selectedKeys,
        (node) => node.id || nodeKey(node)
      );
      return { active, ...source };
    }
    const active = activeViewEntry();
    if (!state.snapshot || !active) {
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
    if (isConflictsRoute()) {
      reason = "Exports are not available in the read-only conflicts view";
    } else if (!Modules.exportModule) {
      reason = "Export module is not available";
    } else if (!state.snapshot && !isPaged()) {
      reason = "Connect to the vault before exporting";
    }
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

  function nodeWithin(node, container) {
    if (!node || !container) return false;
    if (node === container) return true;
    if (typeof container.contains === "function") return container.contains(node);
    let current = node;
    while (current) {
      if (current === container) return true;
      current = current.parentNode || null;
    }
    return false;
  }

  function menuItemsFor(name) {
    if (name === "view-export") {
      return [exportCsvButton, exportMarkdownButton].filter(
        (button) => button && !button.disabled && !button.hidden
      );
    }
    return [viewMenuExport].filter((button) => button && !button.disabled && !button.hidden);
  }

  function menuReturnTarget(triggerId) {
    return {
      surface: "view",
      viewId: state.route ? state.route.viewId || state.route.name || null : null,
      itemId: null,
      triggerId,
      fieldId: null,
      fallbackOrder: ["heading", "primaryAction"],
    };
  }

  function menuLayerOpen(name) {
    if (!engine || typeof engine.topLayer !== "function") return false;
    const top = engine.topLayer();
    return Boolean(
      top &&
        top.kind === "picker" &&
        top.data &&
        (name ? top.data.menu === name : top.data.menu === "view" || top.data.menu === "view-export")
    );
  }

  function positionViewMenu() {
    if (!viewMenu || !viewOverflowButton) return;
    viewMenu.setAttribute("data-placement", "below");
    viewMenu.setAttribute("data-align", "start");
    const anchorRect =
      typeof viewOverflowButton.getBoundingClientRect === "function"
        ? viewOverflowButton.getBoundingClientRect()
        : null;
    const menuRect =
      typeof viewMenu.getBoundingClientRect === "function" ? viewMenu.getBoundingClientRect() : null;
    if (!anchorRect || !menuRect || !anchorRect.width || !menuRect.width) return;
    const viewportWidth = Number(win && win.innerWidth) || 0;
    const viewportHeight = Number(win && win.innerHeight) || 0;
    if (
      viewportHeight &&
      anchorRect.bottom + 4 + menuRect.height > viewportHeight - 8 &&
      anchorRect.top - 4 - menuRect.height >= 8
    ) {
      viewMenu.setAttribute("data-placement", "above");
    }
    if (
      viewportWidth &&
      anchorRect.left + menuRect.width > viewportWidth - 8 &&
      anchorRect.right - menuRect.width >= 8
    ) {
      viewMenu.setAttribute("data-align", "end");
    }
  }

  function openViewMenu(options) {
    const config = options || {};
    if (!viewMenu || !viewOverflowButton) return;
    state.viewMenuOpen = true;
    state.viewMenuSubmenu = false;
    viewMenu.hidden = false;
    if (viewExportMenu) viewExportMenu.hidden = true;
    if (viewMenuExport) viewMenuExport.setAttribute("aria-expanded", "false");
    viewOverflowButton.setAttribute("aria-expanded", "true");
    updateExportControls();
    positionViewMenu();
    if (!menuLayerOpen("view")) {
      if (engine) {
        engine.openLayer({
          kind: "picker",
          scope: "modal",
          returnTarget: menuReturnTarget("view-overflow"),
          data: { menu: "view" },
        });
      }
    }
    if (config.focus === false) return;
    const items = menuItemsFor("view");
    if (items.length > 0) {
      const target = config.focusLast ? items[items.length - 1] : items[0];
      if (typeof target.focus === "function") target.focus();
    } else if (typeof viewMenu.focus === "function") {
      if (typeof viewMenu.setAttribute === "function" && !viewMenu.getAttribute("tabindex")) {
        viewMenu.setAttribute("tabindex", "-1");
      }
      viewMenu.focus();
    }
  }

  function openViewExportSubmenu(options) {
    const config = options || {};
    if (!state.viewMenuOpen || !viewExportMenu || !viewMenuExport) return;
    state.viewMenuSubmenu = true;
    viewExportMenu.hidden = false;
    viewMenuExport.setAttribute("aria-expanded", "true");
    if (!menuLayerOpen("view-export") && engine) {
      engine.openLayer({
        kind: "picker",
        scope: "modal",
        returnTarget: menuReturnTarget("view-menu-export"),
        data: { menu: "view-export" },
      });
    }
    if (config.focus === false) return;
    const items = menuItemsFor("view-export");
    if (items.length > 0) {
      const target = config.focusLast ? items[items.length - 1] : items[0];
      if (typeof target.focus === "function") target.focus();
    } else if (typeof viewExportMenu.focus === "function") {
      viewExportMenu.focus();
    }
  }

  function closeViewExportSubmenu(options) {
    const config = options || {};
    if (!state.viewMenuSubmenu) return;
    state.viewMenuSubmenu = false;
    if (viewExportMenu) viewExportMenu.hidden = true;
    if (viewMenuExport) viewMenuExport.setAttribute("aria-expanded", "false");
    if (config.closeLayer !== false && engine) {
      const top = typeof engine.topLayer === "function" ? engine.topLayer() : null;
      if (top && top.kind === "picker" && top.data && top.data.menu === "view-export") {
        engine.closeLayer({ restoreFocus: false });
      }
    }
    if (config.restoreFocus !== false && viewMenuExport && typeof viewMenuExport.focus === "function") {
      viewMenuExport.focus();
    }
  }

  function closeViewMenu(options) {
    const config = options || {};
    if (!state.viewMenuOpen) return;
    state.viewMenuOpen = false;
    state.viewMenuSubmenu = false;
    if (viewMenu) viewMenu.hidden = true;
    if (viewExportMenu) viewExportMenu.hidden = true;
    if (viewMenuExport) viewMenuExport.setAttribute("aria-expanded", "false");
    if (viewOverflowButton) viewOverflowButton.setAttribute("aria-expanded", "false");
    if (config.closeLayers !== false && engine) {
      let top = typeof engine.topLayer === "function" ? engine.topLayer() : null;
      while (top && top.kind === "picker" && top.data && (top.data.menu === "view" || top.data.menu === "view-export")) {
        engine.closeLayer({ restoreFocus: false });
        top = typeof engine.topLayer === "function" ? engine.topLayer() : null;
      }
    }
    if (config.restoreFocus !== false && viewOverflowButton && typeof viewOverflowButton.focus === "function") {
      viewOverflowButton.focus();
    }
  }

  function handleViewMenuKeydown(event) {
    if (!event || !viewOverflowButton) return;
    if (!state.viewMenuOpen) {
      if (
        event.target === viewOverflowButton &&
        !viewOverflowButton.disabled &&
        (event.key === "ArrowDown" || event.key === "ArrowUp")
      ) {
        if (typeof event.preventDefault === "function") event.preventDefault();
        openViewMenu({ focusLast: event.key === "ArrowUp" });
      }
      return;
    }
    const key = event.key;
    const menuName = state.viewMenuSubmenu ? "view-export" : "view";
    const items = menuItemsFor(menuName);
    const currentIndex = items.indexOf(doc.activeElement);
    if (key === "ArrowDown" || key === "ArrowUp") {
      if (typeof event.preventDefault === "function") event.preventDefault();
      if (items.length === 0) {
        if (menuName === "view" && viewMenuExport && typeof viewMenuExport.focus === "function") {
          viewMenuExport.focus();
        }
        return;
      }
      let next;
      if (currentIndex < 0) next = key === "ArrowDown" ? 0 : items.length - 1;
      else next = (currentIndex + (key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      if (typeof items[next].focus === "function") items[next].focus();
      return;
    }
    if (key === "Home" || key === "End") {
      if (typeof event.preventDefault === "function") event.preventDefault();
      if (items.length > 0) {
        const target = key === "Home" ? items[0] : items[items.length - 1];
        if (typeof target.focus === "function") target.focus();
      }
      return;
    }
    if (key === "ArrowRight" && menuName === "view") {
      if (typeof event.preventDefault === "function") event.preventDefault();
      openViewExportSubmenu();
      return;
    }
    if (key === "ArrowLeft" && menuName === "view-export") {
      if (typeof event.preventDefault === "function") event.preventDefault();
      closeViewExportSubmenu({ restoreFocus: true });
      return;
    }
    if (key === "Tab") {
      closeViewMenu({ restoreFocus: true });
      return;
    }
    if (key === "Enter" || key === " " || key === "Spacebar") {
      if (menuName === "view" && doc.activeElement === viewMenuExport) {
        if (typeof event.preventDefault === "function") event.preventDefault();
        openViewExportSubmenu();
        return;
      }
      if (menuName === "view-export" && items.includes(doc.activeElement)) {
        if (typeof event.preventDefault === "function") event.preventDefault();
        if (typeof doc.activeElement.click === "function") doc.activeElement.click();
      }
    }
  }

  function updateShellControls() {
    updateHistoryControls();
    if (connectionGate) {
      connectionGate.hidden =
        state.serviceUnavailable ||
        (!state.authRequired && (Boolean(state.snapshot) || isPaged()));
    }
    if (isPaged()) {
      updatePagedControls();
      return;
    }
    if (newTaskButton) {
      let reason = null;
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
      } else {
        reason = captureCreateDisabledReason();
      }
      newTaskButton.disabled = Boolean(reason);
      newTaskButton.setAttribute("title", reason || "Create a task (c)");
      if (newTaskReason) {
        newTaskReason.textContent = reason || "Create a task";
      }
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
    if (composerOpen()) updateComposerUi();
  }

  function setTitleFeedback(message) {
    const text = String(message || "");
    if (!text) {
      if (titleFeedbackLine) {
        titleFeedbackLine.textContent = "";
        titleFeedbackLine.hidden = true;
        if (typeof titleFeedbackLine.setAttribute === "function") {
          titleFeedbackLine.setAttribute("hidden", "");
        }
      }
      return;
    }
    if (!titleFeedbackLine) {
      const bannerRegion = typeof doc.querySelector === "function" ? doc.querySelector("#banner-region") : null;
      if (bannerRegion && typeof doc.createElement === "function") {
        titleFeedbackLine = doc.createElement("p");
        titleFeedbackLine.setAttribute("id", "title-feedback");
        bannerRegion.append(titleFeedbackLine);
      }
    }
    if (!titleFeedbackLine) return;
    titleFeedbackLine.className = "exp-banner exp-banner-success exp-title-feedback";
    titleFeedbackLine.setAttribute("role", "status");
    titleFeedbackLine.setAttribute("aria-live", "polite");
    titleFeedbackLine.setAttribute("aria-atomic", "true");
    titleFeedbackLine.setAttribute("data-kind", "success");
    titleFeedbackLine.textContent = text;
    titleFeedbackLine.hidden = false;
    if (typeof titleFeedbackLine.removeAttribute === "function") {
      titleFeedbackLine.removeAttribute("hidden");
    }
  }

  function setStale(message) {
    if (message && (state.drag || state.dragPending)) {
      cancelDrag({ announce: false });
    }
    if (message) setTitleFeedback("");
    state.stale = Boolean(message);
    state.staleReason = message || "";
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
    if (
      message &&
      (state.snapshot ||
        state.workspace ||
        state.detail ||
        state.pagedDiagnostics ||
        (state.diagnostics && state.diagnostics.report))
    ) {
      reloadButton.disabled = false;
    }
    renderConnectionChrome();
    updateEditPanel();
    renderDrafts();
    if (composerOpen()) updateComposerUi();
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
    if (isPaged()) {
      renderPagedTabs();
      return;
    }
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
    if (blockSelectionWhileEditing()) return;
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

  function findDescendant(node, predicate) {
    if (!node || typeof node !== "object") return null;
    if (predicate(node)) return node;
    for (const child of Array.from(node.children || [])) {
      const found = findDescendant(child, predicate);
      if (found) return found;
    }
    return null;
  }

  function nodeContains(root, target) {
    if (!root || !target) return false;
    if (root === target) return true;
    if (typeof root.contains === "function") {
      try {
        if (root.contains(target)) return true;
      } catch (error) {
        // Fall through to child traversal for minimal DOM doubles.
      }
    }
    for (const child of Array.from(root.children || [])) {
      if (nodeContains(child, target)) return true;
    }
    return false;
  }

  function findElementById(root, id) {
    if (!root || !id) return null;
    const predicate = (node) =>
      node.id === id ||
      (typeof node.getAttribute === "function" && node.getAttribute("id") === id);
    if (typeof root.querySelector === "function") {
      try {
        const found = root.querySelector(`#${id}`);
        if (found) return found;
      } catch (error) {
        // Fall through to traversal for minimal DOM doubles.
      }
    }
    return findDescendant(root, predicate);
  }

  function findElementByFocusKey(root, key) {
    if (!root || !key) return null;
    return findDescendant(
      root,
      (node) =>
        typeof node.getAttribute === "function" && node.getAttribute("data-focus-key") === key
    );
  }

  function foldOptionFor(node, foldInfo) {
    if (!foldInfo || !foldInfo.hasChildren) return null;
    const key = nodeKey(node);
    return {
      collapsed: Boolean(foldInfo.collapsed),
      onToggle: () =>
        dispatchPointerCommand(
          "fold.toggle",
          { kind: "nodes", ids: [itemId(node)], activeId: itemId(node), nodeKey: key, selectedIds: state.selectedKeys.slice(), count: 1 },
          { nodeKey: key }
        ),
    };
  }

  function groupFoldHandler(label, hasNodes) {
    if (label === null || label === undefined || !hasNodes) return undefined;
    return (event) => {
      if (event && typeof event.stopPropagation === "function") event.stopPropagation();
      dispatchPointerCommand(
        "fold.toggle",
        { kind: "group", group: label, ids: [], count: 1 },
        { group: label }
      );
    };
  }

  function renderNode(node, layout, foldInfo) {
    const key = nodeKey(node);
    const selected =
      key === state.selectedKey || state.selectedKeys.includes(itemId(node));
    const titleEditor = inlineTitleEditorFor(node, "row");
    const row = ExpDom.taskRow(
      doc,
      taskModel(node, selected),
      {
        legacyPressed: true,
        rowId: `exp-node-${key.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
        titleEditor,
        fold: foldOptionFor(node, foldInfo),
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
    attachNodeDrag(row, node, { handle: findByClass(row, "exp-row-grip"), visual: row });
    return row;
  }

  function renderSection(section, layout, activeLabel) {
    const nodes = [];
    for (const index of section.items) {
      const node = state.snapshot.nodes[index];
      if (node) nodes.push(node);
    }
    if (layout === "board") {
      const columnLabel =
        section.label === null || section.label === undefined
          ? activeLabel || "Tasks"
          : String(section.label);
      const column = ExpDom.boardColumn(
        doc,
        {
          label: columnLabel,
          count: nodes.length,
          emptyText: "No tasks",
          renderItem: (model, itemIndex) => {
            const node = nodes[itemIndex] || nodes[0];
            const titleEditor = node ? inlineTitleEditorFor(node, "board-card") : null;
            const card = ExpDom.boardCard(doc, model, {
              titleEditor,
              onOpen: node ? () => selectNode(node) : undefined,
              onToggleSelect: node ? () => selectNode(node) : undefined,
            });
            if (node) {
              const cardButton = findByClass(card, "exp-board-card");
              if (cardButton) {
                state.nodeButtons.set(nodeKey(node), cardButton);
                attachBoardDrag(card, node, {
                  handle: cardButton,
                  visual: card,
                  columnLabel,
                });
                cardButton.setAttribute("data-draggable", String(boardDragReady(node)));
              }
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
      column.setAttribute("data-board-column", columnLabel);
      return column;
    }
    const wrapper = element("section", "exp-group");
    const label = section.label === null || section.label === undefined ? null : String(section.label);
    const groupCollapsed =
      label !== null && Modules.workspace.isCollapsed(state.display, Modules.workspace.groupCollapseKey(label));
    if (label !== null) {
      wrapper.append(
        ExpDom.groupHeader(doc, {
          label,
          group: label,
          count: nodes.length,
          collapsed: groupCollapsed,
          onToggle: groupFoldHandler(label, nodes.length > 0),
        })
      );
    }
    const list = element("div", "nodes exp-group-list");
    list.setAttribute("role", "list");
    if (label !== null) {
      list.setAttribute("aria-label", label);
    } else if (activeLabel) {
      list.setAttribute("aria-label", String(activeLabel));
    }
    const visible =
      label !== null && groupCollapsed
        ? []
        : Modules.workspace.visibleSectionNodes(nodes, state.display);
    for (const entry of visible) list.append(renderNode(entry.node, layout, entry));
    wrapper.append(list);
    return wrapper;
  }

  function renderView() {
    captureInlineEditorSelection();
    if (isPaged()) {
      renderPagedView();
      return;
    }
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
    state.display = Modules.workspace.normalizeDisplay(state.displayOverrides[`view:${active.id}`]);
    const fallbackSections = active.sections.map((section) => ({
      label: section.label,
      nodes: (section.items || []).map((index) => state.snapshot.nodes[index]).filter(Boolean),
    }));
    const prunedFallback = Modules.workspace.pruneCollapsed(state.display, fallbackSections);
    if (prunedFallback.changed) {
      state.display = prunedFallback.display;
      persistDisplayOverride();
    }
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
      syncBoardPendingDom();
      syncEngineState();
      return;
    }
    view.setAttribute("role", "region");
    for (const section of active.sections) {
      view.append(renderSection(section, active.layout, active.label));
    }
    syncEngineState();
  }

  function nodeForInlineEditor(editor) {
    if (!editor) return null;
    const matches = (node) =>
      Boolean(node) &&
      ((editor.nodeId && node.id && String(node.id) === String(editor.nodeId)) ||
        (!managedNodeId(node) && nodeKey(node) === editor.nodeKey));
    if (!isPaged()) {
      return currentNodes().find(matches) || null;
    }
    if (editor.surface === "peek") {
      if (!state.peekOpen) return null;
      const frames = pagedFrames();
      for (let index = frames.length - 1; index >= 0; index -= 1) {
        const model = frames[index] && frames[index].model;
        if (model && matches(model.node)) return model.node;
      }
      return null;
    }
    if (editor.surface === "detail") {
      const node = state.detail && state.detail.model ? state.detail.model.node : null;
      return matches(node) ? node : null;
    }
    return currentNodes().find(matches) || null;
  }

  function inlineEditorNode() {
    return state.inlineEditor ? nodeForInlineEditor(state.inlineEditor) : null;
  }

  function titleEditorUnavailableReason(node) {
    if (state.historyPending) {
      return "Wait for the active undo/redo step to finish before editing.";
    }
    if (state.structurePending) {
      return "Wait for the current structure edit to finish before editing.";
    }
    if (state.boardPending) {
      return "Wait for the current board move to finish before editing.";
    }
    if (state.treePending) {
      return "Wait for the current subtree edit to finish before editing.";
    }
    if (state.lifecyclePending) {
      return "Wait for the active status change to finish before editing.";
    }
    if (state.bulkPending) {
      return "Wait for the active bulk action to finish before editing.";
    }
    if (composerPending()) {
      return "Wait for the active capture to finish before editing.";
    }
    if (state.composer && state.composer.open !== false) {
      return "Finish or cancel the active capture before editing.";
    }
    if (isPaged() && !pagedTitleEditingEnabled()) {
      if (state.capabilities && state.capabilities.editing === true) {
        const methods = Array.isArray(state.capabilities.methods)
          ? state.capabilities.methods
          : [];
        if (methods.includes("node.edit_title")) {
          return "Title editing is unavailable: the service does not provide mutations.retry_scope.";
        }
        return "Title editing is not available: this service does not provide node.edit_title.";
      }
      return "Vault is read-only; title editing is unavailable and no changes were written.";
    }
    if (!isPaged() && !(state.snapshot && state.snapshot.editing)) {
      return "Vault is read-only; title editing is unavailable and no changes were written.";
    }
    if (!node) return "No managed task is selected.";
    if (!managedNodeId(node)) {
      return "This node has no Org ID; title editing is unsupported and no changes were written.";
    }
    if (!state.retryScope) {
      return "Title editing is unavailable: the service did not provide a retry scope.";
    }
    return null;
  }

  function titleEditorTargetEditable(node, surface) {
    if (titleEditorUnavailableReason(node)) return false;
    if (!isPaged()) return true;
    const matches = (candidate) =>
      Boolean(candidate) &&
      Boolean(node) &&
      ((node.id && candidate.id && String(node.id) === String(candidate.id)) ||
        (!managedNodeId(node) && nodeKey(candidate) === nodeKey(node)));
    if (surface === "peek") {
      if (!state.peekOpen) return false;
      return pagedFrames().some(
        (frame) => frame && frame.model && matches(frame.model.node)
      );
    }
    if (surface === "detail") {
      return Boolean(
        state.detail &&
          state.detail.model &&
          matches(state.detail.model.node)
      );
    }
    if (surface === "row" || surface === "board-card") {
      return currentNodes().some(matches);
    }
    return false;
  }

  function titleEditorFeedback(node) {
    const target = node || inlineEditorNode();
    const editable = titleEditorTargetEditable(
      target,
      state.inlineEditor ? state.inlineEditor.surface : null
    );
    const feedback = state.commandFeedback;
    const pending = Boolean(
      state.saving ||
        (feedback &&
          (feedback.phase === "pending" ||
            feedback.phase === "saving" ||
            feedback.phase === "acknowledged"))
    );
    const awaitingRefresh = Boolean(feedback && feedback.phase === "acknowledged");
    const savingVisible = Boolean(
      feedback && feedback.phase === "saving" && feedback.savingVisible
    );
    const locked =
      !state.connected ||
      state.stale ||
      pending ||
      awaitingRefresh ||
      state.saving ||
      !editable;
    const disabled = locked;
    let statusText;
    if (!state.connected) {
      statusText = "Disconnected; reconnect and reload before saving.";
    } else if (state.stale) {
      statusText = "Reload the current vault before saving; this view is stale.";
    } else if (awaitingRefresh) {
      statusText = "Save accepted; refreshing the current vault…";
    } else if (savingVisible) {
      statusText = "Saving…";
    } else if (!editable) {
      statusText =
        titleEditorUnavailableReason(target) ||
        "Title editing is unavailable; no changes were written.";
    } else {
      statusText =
        "Saves through node.edit_title with the captured file revision; stale revisions are refused.";
    }
    if (state.editNotice) statusText = state.editNotice;
    const phase = feedback ? feedback.phase : null;
    const reloadOffer = Boolean(
      state.stale ||
        (phase === "uncertain" && feedback && !feedback.reconciled)
    );
    return {
      pending,
      awaitingRefresh,
      savingVisible,
      disabled,
      locked,
      editable,
      statusText,
      phase,
      reloadOffer,
      hasNode: Boolean(target),
    };
  }

  function restoreEditTitleHome() {
    if (!editTitle) return;
    editTitle.className = editTitleHomeClass;
    editTitle.disabled = false;
    editTitle.readOnly = false;
    if (typeof editTitle.removeAttribute === "function") {
      editTitle.removeAttribute("readonly");
      editTitle.removeAttribute("aria-disabled");
      editTitle.removeAttribute("data-inline-title-editor");
      editTitle.removeAttribute("data-node-id");
      editTitle.removeAttribute("data-surface");
      editTitle.removeAttribute("aria-label");
    }
    if (editTitleHome && typeof editTitleHome.append === "function") {
      editTitleHome.append(editTitle);
    }
  }

  function applyInlineTitleEditorState(node) {
    const editor = state.inlineEditor;
    if (!editor) return;
    const info = titleEditorFeedback(node || inlineEditorNode());
    const wrapper = editor.wrapper;
    if (wrapper) {
      const busy = info.pending || info.awaitingRefresh;
      wrapper.setAttribute("data-pending", String(Boolean(busy)));
      wrapper.setAttribute("aria-busy", String(Boolean(busy)));
      wrapper.setAttribute("data-feedback-phase", info.phase || "");
    }
    if (editTitle) {
      editTitle.disabled = false;
      editTitle.readOnly = Boolean(info.locked);
      if (info.locked) editTitle.setAttribute("readonly", "");
      else if (typeof editTitle.removeAttribute === "function") editTitle.removeAttribute("readonly");
      editTitle.setAttribute("aria-disabled", String(Boolean(info.locked)));
      const busy = info.pending || info.awaitingRefresh;
      editTitle.setAttribute("data-pending", String(Boolean(busy)));
      editTitle.setAttribute("aria-busy", String(Boolean(busy)));
    }
    if (editor.statusNode) {
      editor.statusNode.textContent = info.statusText;
      editor.statusNode.setAttribute("data-feedback-phase", info.phase || "");
      editor.statusNode.setAttribute("role", info.reloadOffer ? "alert" : "status");
    }
    if (editor.reloadButton) editor.reloadButton.hidden = !info.reloadOffer;
    if (editor.copyButton) editor.copyButton.hidden = !info.reloadOffer;
  }

  function buildInlineTitleEditor(node, surface) {
    const editor = state.inlineEditor;
    if (!editor) return null;
    editor.surface = surface;
    const wrapper = element("div", "exp-inline-title-editor");
    wrapper.setAttribute("data-inline-title-editor", "true");
    wrapper.setAttribute("data-node-id", itemId(node));
    wrapper.setAttribute("data-surface", surface);
    wrapper.setAttribute("role", "group");
    wrapper.setAttribute("aria-label", "Edit title");
    wrapper.setAttribute("data-pending", "false");
    wrapper.setAttribute("aria-busy", "false");
    if (editTitle) {
      editTitle.className = "exp-input exp-title-input";
      editTitle.disabled = false;
      editTitle.setAttribute("autocomplete", "off");
      editTitle.setAttribute("data-inline-title-editor", "true");
      editTitle.setAttribute("data-node-id", itemId(node));
      editTitle.setAttribute("data-surface", surface);
      editTitle.setAttribute("aria-label", "Edit title");
      wrapper.append(editTitle);
    }
    const feedback = element("div", "exp-inline-title-feedback");
    const status = element("span", "exp-inline-title-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    const reload = element(
      "button",
      "exp-btn exp-btn-ghost exp-btn-sm exp-inline-title-reload",
      "Reload latest"
    );
    reload.setAttribute("type", "button");
    reload.setAttribute("data-title-action", "reload");
    reload.setAttribute("title", "Reload the authoritative vault and keep this draft");
    reload.addEventListener("click", () => reloadVault());
    const copy = element(
      "button",
      "exp-btn exp-btn-ghost exp-btn-sm exp-inline-title-copy",
      "Copy mine"
    );
    copy.setAttribute("type", "button");
    copy.setAttribute("data-title-action", "copy-mine");
    copy.setAttribute("title", "Copy my draft text");
    copy.addEventListener("click", () => {
      copyText((editTitle && editTitle.value) || editor.draft || "", "Draft text");
    });
    feedback.append(status, reload, copy);
    wrapper.append(feedback);
    editor.wrapper = wrapper;
    editor.statusNode = status;
    editor.reloadButton = reload;
    editor.copyButton = copy;
    applyInlineTitleEditorState(node);
    return wrapper;
  }

  function inlineTitleEditorFor(node, surface) {
    if (!state.inlineEditor || !node) return null;
    const editor = state.inlineEditor;
    if (itemId(node) !== editor.nodeId && nodeKey(node) !== editor.nodeKey) return null;
    return buildInlineTitleEditor(node, surface);
  }

  function captureInlineEditorSelection() {
    const editor = state.inlineEditor;
    if (!editor || !editTitle) return;
    editor.draft = editTitle.value;
    if (
      typeof editTitle.selectionStart === "number" &&
      Number.isFinite(editTitle.selectionStart)
    ) {
      editor.selectionStart = editTitle.selectionStart;
      editor.selectionEnd =
        typeof editTitle.selectionEnd === "number" && Number.isFinite(editTitle.selectionEnd)
          ? editTitle.selectionEnd
          : editTitle.selectionStart;
      if (typeof editTitle.selectionDirection === "string") {
        editor.selectionDirection = editTitle.selectionDirection;
      }
    }
    if (doc.activeElement === editTitle) editor.shouldFocus = true;
  }

  function findInlineTitleWrapper() {
    const predicate = (node) =>
      typeof node.getAttribute === "function" &&
      node.getAttribute("data-inline-title-editor") === "true";
    return findDescendant(view, predicate) || findDescendant(peekRegion, predicate) || null;
  }

  function syncInlineTitleEditorDom() {
    if (!state.inlineEditor) return false;
    const editor = state.inlineEditor;
    const wrapper = findInlineTitleWrapper();
    if (!wrapper) return false;
    if (editTitle && editTitle.parentNode !== wrapper && typeof wrapper.append === "function") {
      wrapper.append(editTitle);
    }
    const node = inlineEditorNode();
    applyInlineTitleEditorState(node);
    if (
      editTitle &&
      typeof editTitle.setSelectionRange === "function" &&
      Number.isFinite(editor.selectionStart)
    ) {
      const start = Math.max(0, Math.min(editor.selectionStart, String(editTitle.value || "").length));
      const end = Number.isFinite(editor.selectionEnd)
        ? Math.max(start, Math.min(editor.selectionEnd, String(editTitle.value || "").length))
        : start;
      try {
        editTitle.setSelectionRange(start, end, editor.selectionDirection || "none");
      } catch (error) {
        // Minimal DOM doubles may not implement a full selection range.
      }
    }
    if (editor.shouldFocus) {
      editor.shouldFocus = false;
      const info = titleEditorFeedback(node);
      if (info.editable && editTitle && typeof editTitle.focus === "function") {
        editTitle.focus();
      }
    }
    return true;
  }

  function refreshTitleEditorSurface(surface) {
    if (!isPaged()) {
      renderView();
      return;
    }
    if (surface === "peek") {
      renderPagedPeek();
      updatePagedControls();
      return;
    }
    if (surface === "detail") {
      renderDetailView();
      updatePagedControls();
      return;
    }
    renderPagedView();
    if (state.peekOpen) renderPagedPeek();
    updatePagedControls();
  }

  function removeEditorLayers() {
    if (!engine) return 0;
    if (typeof engine.removeLayersByKind === "function") {
      const result = engine.removeLayersByKind("editor");
      return result && typeof result === "object" ? result.removed : Number(result) || 0;
    }
    const top = typeof engine.topLayer === "function" ? engine.topLayer() : null;
    if (top && top.kind === "editor") {
      engine.closeLayer({ restoreFocus: false });
      return 1;
    }
    return 0;
  }

  function closeInlineEditorState(options) {
    if (!state.inlineEditor) return false;
    const surface = state.inlineEditor.surface;
    const top = engine && typeof engine.topLayer === "function" ? engine.topLayer() : null;
    state.inlineEditor = null;
    restoreEditTitleHome();
    let closed = null;
    if (top && top.kind === "editor") closed = engine.closeLayer({ restoreFocus: false });
    else removeEditorLayers();
    if (!options || options.render !== false) refreshTitleEditorSurface(surface);
    if (closed && closed.layer && typeof restoreDomFocus === "function") {
      restoreDomFocus(closed.layer.returnTarget);
    }
    return true;
  }

  function editorReturnTarget(node, surface) {
    return {
      ...currentReturnTarget(),
      surface: surface || currentReturnTarget().surface,
      itemId: itemId(node),
      inlineTitle: true,
    };
  }

  function syncInlineEditorAuthoritativeState() {
    if (!state.inlineEditor) return;
    const editor = state.inlineEditor;
    const node = nodeForInlineEditor(editor);
    if (!node) return;
    editor.original = node.title;
    const top = engine && typeof engine.topLayer === "function" ? engine.topLayer() : null;
    if (top && top.kind === "editor" && top.data && top.data.fieldId === "edit-title") {
      const draft = editTitle ? editTitle.value : editor.draft || "";
      editor.draft = draft;
      engine.updateTopLayerData({
        original: node.title,
        draft,
        dirty: draft !== node.title,
      });
    }
  }

  function enforceInlineEditorValidity() {
    if (!state.inlineEditor) return false;
    const editor = state.inlineEditor;
    const node = nodeForInlineEditor(editor);
    const reason = titleEditorUnavailableReason(node);
    if (!reason && titleEditorTargetEditable(node, editor.surface)) return false;
    const surface = editor.surface;
    state.inlineEditor = null;
    restoreEditTitleHome();
    if (editTitle) {
      editTitle.value = node && typeof node.title === "string" ? node.title : "";
      editTitle.disabled = true;
      editTitle.readOnly = false;
    }
    removeEditorLayers();
    state.editNotice =
      node && managedNodeId(node) === false
        ? "This node has no Org ID; title editor closed and no changes were written."
        : reason ||
          "Title editor is no longer available on this surface; closed and no changes were written.";
    if (node) {
      refreshTitleEditorSurface(surface);
    }
    announce(state.editNotice);
    return true;
  }

  function updateEditPanel() {
    if (isConflictsRoute()) {
      editPanel.hidden = true;
      editTitle.disabled = true;
      saveButton.disabled = true;
      clearPendingAttributes();
      syncEngineState();
      return;
    }
    const inlineActive = Boolean(state.inlineEditor);
    const node = inlineActive ? inlineEditorNode() : selectedNode();
    if (!inlineActive) {
      const canEdit =
        Boolean(node) &&
        !isPaged() &&
        Boolean(state.snapshot) &&
        state.snapshot.editing &&
        Boolean(node.id) &&
        Boolean(state.retryScope);
      if (!canEdit) {
        editPanel.hidden = true;
        editTitle.disabled = true;
        saveButton.disabled = true;
        clearPendingAttributes();
        if (state.editNotice) editStatus.textContent = state.editNotice;
        syncEngineState();
        return;
      }
    }
    const info = titleEditorFeedback(node);
    editPanel.hidden = inlineActive;
    if (node) {
      selectionLabel.textContent = `${node.title || "(untitled)"} — ${node.path}:${node.line}`;
    }
    saveButton.disabled = info.disabled;
    if (inlineActive) {
      setPendingAttributes(info.pending || info.awaitingRefresh, editPanel, editTitle, saveButton);
      applyInlineTitleEditorState(node);
    } else {
      editTitle.disabled = info.disabled;
      setPendingAttributes(info.pending || info.awaitingRefresh, editPanel, editTitle, saveButton);
    }
    editStatus.textContent = info.statusText;
    editStatus.setAttribute("data-feedback-phase", info.phase || "");
    syncEngineState();
  }

  function setPendingAttributes(pending, ...controls) {
    for (const control of controls) {
      if (!control || typeof control.setAttribute !== "function") continue;
      control.setAttribute("data-pending", String(Boolean(pending)));
      control.setAttribute("aria-busy", String(Boolean(pending)));
    }
  }

  function clearPendingAttributes() {
    setPendingAttributes(false, editPanel, editTitle, saveButton);
  }

  async function fetchRetryScope() {
    if (!vaultEditingAllowed()) {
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
    captureInlineEditorSelection();
    const nextVault = draftVaultIdentityFor(snapshot);
    if (state.draftVaultKey && nextVault && state.draftVaultKey !== nextVault) {
      resetDraftSessionState();
    }
    const previousNode = selectedNode();
    const previousDraft = editTitle ? editTitle.value : "";
    const previousDirty =
      Boolean(previousNode) && previousDraft !== "" && previousDraft !== previousNode.title;
    const previousFiles = new Map(
      ((state.snapshot && state.snapshot.files) || []).map((file) => [file.path, file.revision])
    );
    state.snapshot = snapshot;
    state.editNotice = "";
    if (Modules.composer) {
      state.captureFiles = Modules.composer.fileEntriesFromSnapshot(snapshot);
      state.captureNodes = Array.isArray(snapshot.nodes) ? snapshot.nodes.slice() : [];
    }
    updateVaultFileRevisions(snapshot && Array.isArray(snapshot.files) ? snapshot.files : []);
    syncHistoryForVault();
    const store = currentDraftStore();
    const hydrateDrafts = Boolean(store && state.draftsHydratedFor !== state.draftVaultKey);
    if (store) state.draftsHydratedFor = state.draftVaultKey;
    loadStoredDrafts({ hydrate: hydrateDrafts });
    if (!snapshot.views.some((entry) => entry.id === state.activeView)) {
      state.activeView = snapshot.views.length > 0 ? snapshot.views[0].id : null;
    }
    if (state.selectedKey !== null && !selectedNode()) {
      state.selectedKey = null;
      if (!state.inlineEditor) editTitle.value = "";
    }
    const node = selectedNode();
    if (node) {
      const id = itemId(node);
      const storedDraft = state.localDrafts.get(id);
      const sameNode = previousNode && itemId(previousNode) === id;
      const preservedDraft =
        sameNode && previousDirty
          ? previousDraft
          : storedDraft !== undefined && storedDraft !== node.title
            ? storedDraft
            : null;
      if (preservedDraft !== null && preservedDraft !== node.title) {
        state.localDrafts.set(id, preservedDraft);
        editTitle.value = preservedDraft;
        const top = engine ? engine.topLayer() : null;
        if (
          top &&
          top.kind === "editor" &&
          top.data &&
          top.data.fieldId === "edit-title" &&
          (!previousNode || itemId(previousNode) === id)
        ) {
          engine.updateTopLayerData({
            original: node.title,
            draft: preservedDraft,
            dirty: preservedDraft !== node.title,
          });
        }
        if (sameNode && previousDirty && storage() && currentDraftStore()) {
          if (!state.editBases.has(id)) {
            const oldRevision = previousFiles.get(node.path);
            if (oldRevision) state.editBases.set(id, { [node.path]: oldRevision });
          }
          writeEditDraftNow(node, preservedDraft, {});
        }
      } else {
        if (state.localDrafts.get(id) === node.title) state.localDrafts.delete(id);
        state.editBases.delete(id);
        editTitle.value = node.title;
        const top = engine ? engine.topLayer() : null;
        if (
          top &&
          top.kind === "editor" &&
          top.data &&
          top.data.fieldId === "edit-title" &&
          (!previousNode || itemId(previousNode) === id)
        ) {
          engine.updateTopLayerData({ original: node.title, draft: node.title, dirty: false });
        }
      }
    }
    if (state.inlineEditor) {
      const editor = state.inlineEditor;
      const invalid =
        !snapshot.editing ||
        !node ||
        !managedNodeId(node) ||
        (itemId(node) !== editor.nodeId && nodeKey(node) !== editor.nodeKey);
      if (invalid) enforceInlineEditorValidity();
    }
    cleanupMatchingStoredDrafts();
    renderDrafts();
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
    ensureKeymapPreferences();
  }

  async function refreshSnapshot() {
    setTitleFeedback("");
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
    if (state.snapshot || state.workspace) {
      setStatus("Reconnecting…");
    } else {
      setStatus("Connecting…");
    }
    try {
      await rpc("system.ping");
      if (state.authRequired) {
        state.authRequired = false;
        if (connectionGateMessage) connectionGateMessage.hidden = true;
      }
      const [commandReport, capabilities] = await Promise.all([
        rpc("system.commands"),
        rpc("system.capabilities").catch(() => null),
      ]);
      const reportedCommands = Array.isArray(commandReport.commands) ? commandReport.commands : [];
      state.domainParity = Modules.commands.verifyDomainParity(reportedCommands);
      renderCommands(reportedCommands);
      if (capabilities && Modules.workspace.capabilitiesSupportPaged(capabilities)) {
        state.mode = "paged";
        state.capabilities = capabilities;
        state.snapshot = null;
        state.connected = true;
        syncHistoryForVault();
        configureHistoryFromCapabilities();
        if (currentDraftStore()) {
          loadStoredDrafts({ hydrate: false });
        }
        let route = currentLocationRoute();
        if (route.kind === "root") {
          writeLocation(rootRedirectUrl(route), true);
          route = currentLocationRoute();
        }
        await connectPaged(route);
        if (vaultEditingAllowed()) {
          await fetchRetryScope();
          if (state.mode === "paged" && state.detail && state.detail.model) {
            renderDetailView();
            syncEngineState();
          }
          if (state.mode === "paged" && state.peekOpen && currentPeekFrame()) {
            renderPagedPeek();
            syncEngineState();
          }
          updatePagedControls();
          syncEngineState();
        }
        if (composerOpen()) {
          await loadCaptureFileIndex({ updateComposer: true });
          renderModal();
        } else if ((state.drafts || []).some((draft) => draft.kind === "capture")) {
          await loadCaptureFileIndex({ updateComposer: false });
          renderDrafts();
        }
        updatePagedControls();
        updateShellControls();
        syncEngineState();
        if (!state.connected) {
          setStatus("Disconnected: initial read failed");
        }
        return;
      }
      state.mode = "fallback";
      state.capabilities = capabilities;
      state.fallbackNotice = capabilities
        ? "Paged read methods are unavailable from this service; using the read-only snapshot fallback."
        : "Paged read methods are unavailable from this service; using the read-only snapshot fallback.";
      const storedDisplayOverrides = loadDeviceData("display", {});
      state.displayOverrides =
        storedDisplayOverrides &&
        typeof storedDisplayOverrides === "object" &&
        !Array.isArray(storedDisplayOverrides)
          ? storedDisplayOverrides
          : {};
      syncHistoryForVault();
      configureHistoryFromCapabilities();
      await refreshSnapshot();
      commandDispatcher.reconcile();
      clearHistoryFeedback();
      syncEngineState();
      if (vaultLabel && state.fallbackNotice) {
        vaultLabel.textContent += " · snapshot fallback";
      }
    } catch (error) {
      state.connected = false;
      setStatus(`Disconnected: ${error.message}`);
      if (state.snapshot || state.workspace || state.detail) {
        setStale("Showing the last loaded vault data; it may be stale. Use Reload to retry.");
      } else if (isPaged()) {
        if (view) {
          view.replaceChildren();
          view.append(
            ExpDom.errorState(doc, {
              title: "Local service unavailable",
              reason: error.message,
              onRetry: () => connectToVault(),
              retryLabel: "Retry",
            })
          );
        }
      }
      updateEditPanel();
    } finally {
      connectButton.disabled = false;
      reloadButton.disabled = !(state.snapshot || state.workspace || state.detail);
      updatePagedControls();
      updateShellControls();
    }
  }

  async function reloadVault() {
    if (isPaged()) {
      const ok = await reloadCurrentRoute();
      if (ok !== false && state.inlineEditor) {
        state.inlineEditor.shouldFocus = true;
        syncInlineTitleEditorDom();
      }
      if (ok !== false && composerOpen()) {
        renderModal();
        syncBackgroundInert();
      }
      return ok;
    }
    if (!state.snapshot) return;
    reloadButton.disabled = true;
    setStatus("Reloading…");
    try {
      await rpc("system.ping");
      await refreshSnapshot();
      commandDispatcher.reconcile();
      clearHistoryFeedback();
      if (!composerMutationPending() || composerBlocked()) {
        await syncCaptureStateAfterReload();
      }
      syncEngineState();
      afterFieldReload();
      if (state.inlineEditor) {
        state.inlineEditor.shouldFocus = true;
        syncInlineTitleEditorDom();
      }
    } catch (error) {
      state.connected = false;
      setStatus(`Disconnected: ${error.message}`);
      setStale("Reload failed; showing the last loaded vault data. It may be stale. Use Reload to retry.");
      updateEditPanel();
    } finally {
      reloadButton.disabled = !state.snapshot;
    }
  }

  function handleTitleFeedback(nodeId, title, surface) {
    return Modules.dispatcher.createCommandFeedbackHandler(commandFeedbackReporter, {
      staleMessage:
        "Stale edit conflict: This file changed. Your draft is here. The save was refused; reload before editing again.",
      staleAnnouncement: "This file changed. Your draft is here.",
      staleStatus: "Connected — stale edit conflict",
      retryConflictMessage:
        "Retry conflict: this retry key cannot be reused for this request. Reload before starting a new edit.",
      retryConflictAnnouncement: "Save refused by a retry conflict.",
      retryConflictStatus: "Connected — retry conflict",
      uncertainMessage:
        "We couldn’t confirm the save. Check the file before trying again.",
      uncertainStatus: "Connected — uncertain save",
      uncertainTransportStatus: "Disconnected: network error",
      activity: "save",
      subject: "Save",
      refreshFailedMessage:
        "Save completed, but reloading the vault failed. Reload before editing.",
      refreshFailedAnnouncement: "Save completed, but reloading the vault failed.",
      failedMessage: (feedback, shared) =>
        shared.transport
          ? `Save could not start: ${shared.detail}`
          : `Save refused: ${shared.detail}`,
      onReconciled: (feedback) => {
        state.commandFeedback = feedback;
        state.saving = false;
        updateEditPanel();
      },
      onPending: (feedback) => {
        state.commandFeedback = feedback;
        state.saving = Boolean(feedback.pending || feedback.phase === "acknowledged");
        if (isPaged()) setTitleFeedback("");
        state.editNotice = "";
        updateEditPanel();
      },
      onAcknowledged: (feedback) => {
        state.commandFeedback = feedback;
        state.saving = true;
        if (isPaged()) setTitleFeedback("");
        state.editNotice = "Save accepted; refreshing the current vault…";
        updateEditPanel();
      },
      onConfirmed: (feedback) => {
        state.commandFeedback = feedback;
        state.saving = false;
        clearEditDraft(nodeId, title);
        const unchanged = Boolean(feedback.result && feedback.result.changed === false);
        let revision = null;
        if (!unchanged) {
          const current = findNodeById(nodeId);
          revision = current ? revisionForNode(current, surface || "auto") : null;
        }
        state.editNotice = unchanged
          ? "No change; reloaded current vault."
          : revision
            ? `Saved and reloaded current vault. File revision ${revision}.`
            : "Saved and reloaded current vault.";
        if (isPaged()) setTitleFeedback(state.editNotice);
        else setTitleFeedback("");
        if (state.inlineEditor) {
          closeInlineEditorState({ render: true });
        }
        announce(unchanged ? "No change." : "Saved.");
        updateEditPanel();
      },
      beforeFailure: (phase, feedback, shared) => {
        state.commandFeedback = feedback;
        state.saving = false;
        if (isPaged()) setTitleFeedback("");
        if (phase === "stale") {
          state.localDrafts.set(nodeId, title);
          ensureEditDraftStored(nodeId, title);
          state.editNotice = "This file changed. Your draft is here.";
        } else if (phase === "retry-conflict") {
          state.localDrafts.set(nodeId, title);
          ensureEditDraftStored(nodeId, title);
          state.editNotice = "Save refused by a retry conflict; reload before starting a new edit.";
        } else if (phase === "uncertain") {
          state.localDrafts.set(nodeId, title);
          ensureEditDraftStored(nodeId, title);
          state.editNotice = shared.message;
        } else if (phase === "refresh-failed") {
          if (feedback.acknowledged) {
            clearEditDraft(nodeId, title);
            state.localDrafts.delete(nodeId);
            state.editBases.delete(nodeId);
          } else {
            state.localDrafts.set(nodeId, title);
            ensureEditDraftStored(nodeId, title);
          }
          state.editNotice = shared.transport
            ? "Save completed, but reloading failed; reconnect and reload."
            : "Save completed, but reloading failed; reload before editing.";
        } else if (phase === "failed") {
          if (title) state.localDrafts.set(nodeId, title);
          ensureEditDraftStored(nodeId, title);
          state.editNotice = shared.message;
        }
      },
      afterFailure: () => {
        updateEditPanel();
      },
    });
  }

  async function refreshPagedAfterTitleEdit(surface, nodeId) {
    const route = state.route || {};
    let ok = true;
    state.lastRefreshFailure = null;
    const viewRoute =
      route.kind === "view" ||
      route.kind === "query" ||
      route.kind === "tag" ||
      (route.kind === "my-work" && route.tab !== "activity") ||
      route.kind === "saved-view";
    if (viewRoute) {
      const spec =
        Modules.workspace.routeQuerySpec(route, state.savedViews) ||
        (state.workspace && state.workspace.spec) ||
        null;
      if (spec) {
        ok = (await loadViewQuery(spec, { keepSelection: true, reload: true })) && ok;
      }
    } else if (route.kind === "detail" || route.kind === "key") {
      ok = (await loadDetailTarget({ id: nodeId }, { reload: true })) && ok;
    }
    if (state.peekOpen && currentPeekFrame()) {
      ok = (await loadPeekDetailFrame(currentPeekFrame(), { reload: true })) && ok;
    }
    if (!ok) throw state.lastRefreshFailure || new Error("refresh failed");
    if (
      state.inlineEditor &&
      !titleEditorTargetEditable(
        nodeForInlineEditor(state.inlineEditor),
        state.inlineEditor.surface
      )
    ) {
      enforceInlineEditorValidity();
    }
    state.connected = true;
    setStatus("Connected");
    if (!state.stale) setStale(null);
    return state.workspace || state.detail || true;
  }

  async function saveTitle() {
    if (!state.connected || state.stale || state.saving) return;
    const editor = state.inlineEditor;
    const node = editor ? nodeForInlineEditor(editor) : selectedNode();
    const unavailable = titleEditorUnavailableReason(node);
    if (unavailable) {
      state.editNotice = unavailable;
      if (editor) enforceInlineEditorValidity();
      updateEditPanel();
      announce(state.editNotice);
      return;
    }
    if (!editor && !state.snapshot) return;
    captureInlineEditorSelection();
    const rawTitle = editTitle ? editTitle.value : "";
    const title = trimTitleWhitespace(rawTitle);
    if (!title) {
      state.editNotice = "Title must not be blank.";
      updateEditPanel();
      return;
    }
    if (/[\r\n]/.test(title)) {
      state.editNotice = "Title must stay on one line.";
      updateEditPanel();
      return;
    }
    if (/[\u0000-\u001f\u007f-\u009f]/.test(title)) {
      state.editNotice = "Title must not contain control characters.";
      updateEditPanel();
      return;
    }
    if (utf8ByteLength(title) > 4096) {
      state.editNotice = "Title must not exceed 4096 bytes.";
      updateEditPanel();
      return;
    }
    if (editTitle && rawTitle !== title) {
      editTitle.value = title;
      if (editor) {
        editor.draft = title;
        const top = engine ? engine.topLayer() : null;
        if (top && top.kind === "editor" && top.data && top.data.fieldId === "edit-title") {
          engine.updateTopLayerData({ draft: title, dirty: title !== node.title });
        }
      }
    }
    const surface = editor ? editor.surface : "auto";
    const revision = revisionForNode(node, surface);
    if (!revision) {
      state.editNotice = "Cannot find the file revision for this node.";
      updateEditPanel();
      return;
    }
    const nodeId = itemId(node);
    cancelDraftTimer();
    if (title !== node.title) {
      state.localDrafts.set(nodeId, title);
      state.editBases.set(nodeId, { [node.path]: revision });
      if (storage() && currentDraftStore()) {
        writeEditDraftNow(node, title, { rebase: true, surface });
      }
    } else {
      state.localDrafts.delete(nodeId);
      if (storage() && currentDraftStore()) clearEditDraft(nodeId);
    }
    const outcome = await commandDispatcher.dispatch({
      command: "node.edit_title",
      targetId: nodeId,
      retryScope: state.retryScope,
      params: {
        id: node.id,
        expected_revision: revision,
        title,
      },
      actorLabel: "browser-preview",
      onApplied: ({ result }) => {
        const files =
          Array.isArray(result.files) && result.files.length > 0
            ? result.files
            : [
                {
                  path: result.path || node.path,
                  before_revision: revision,
                  after_revision: result.revision,
                  changed: result.changed !== false,
                },
              ];
        recordAppliedMutation(
          "node.edit_title",
          { ...result, files },
          {
            targetId: nodeId,
            label: "Edit title",
          }
        );
      },
      refresh: async () => {
        if (isPaged()) return refreshPagedAfterTitleEdit(surface, nodeId);
        await refreshSnapshot();
        return state.snapshot;
      },
      onState: handleTitleFeedback(nodeId, title, surface),
    });
    if (outcome.kind === "blocked") {
      state.saving = false;
      state.localDrafts.set(nodeId, title);
      ensureEditDraftStored(nodeId, title);
      state.editNotice = "We couldn’t confirm the previous save. Check the file before trying again.";
      if (state.connected) setStatus("Connected — uncertain save");
      setStale(
        "Save outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly. We couldn’t confirm the save. Check the file before trying again."
      );
      announceAssertive(state.editNotice);
      updateEditPanel();
      return outcome;
    }
    if (outcome.kind === "suppressed") {
      state.saving = Boolean(state.commandFeedback && state.commandFeedback.pending);
      if (!state.saving) {
        state.editNotice = "A save is already in progress.";
        updateEditPanel();
      }
      announce("A save is already in progress.");
      return outcome;
    }
    if (outcome.kind === "confirmed") removeEditorLayers();
    return outcome;
  }

  async function checkPagedConnection() {
    if (state.checking || state.authRequired || !state.attempted || !tokenInput.value.trim()) return;
    state.checking = true;
    try {
      if (!state.connected) {
        await rpc("system.ping");
        state.connected = true;
        if (state.workspace || state.detail) {
          setStatus("Connected — reload required");
          updatePagedControls();
          setStale(state.staleReason || "Showing the last loaded vault data; it may be stale. Reconnect and reload before editing.");
        } else {
          setStatus("Connected — press Connect");
        }
        return;
      }
      if (state.stale || !state.snapshotRevision) return;
      const result = await rpc("view.query", {
        query: "archived:false",
        limit: 1,
        today: localIsoDate(),
        known_revision: state.snapshotRevision,
      });
      if (result && result.unchanged) {
        if (isConflictsRoute()) {
          await loadDiagnostics({ background: true });
          if (state.connected) setStatus("Connected");
        } else {
          setStatus("Connected");
        }
        return;
      }
      if (result && (result.snapshot_revision || result.known_revision)) {
        const revision = result.snapshot_revision || result.known_revision;
        if (revision && revision !== state.snapshotRevision) {
          state.editNotice = "";
          preserveEditorDraftOnExternalChange();
          setStale("The vault state or local date changed. Reload to show current data; the views below may be stale.");
          setStatus("Connected — vault changed");
          return;
        }
      }
      setStatus("Connected");
    } catch (error) {
      state.connected = false;
      setStatus(`Disconnected: ${error.message}`);
      if (state.workspace || state.detail || state.snapshot) {
        setStale("Showing the last loaded vault data; it may be stale. Reconnect and reload before editing.");
      }
      updatePagedControls();
    } finally {
      state.checking = false;
    }
  }

  async function checkConnection() {
    if (isPaged()) return checkPagedConnection();
    return checkLegacyConnection();
  }

  async function checkLegacyConnection() {
    if (state.checking || state.authRequired || !state.attempted || !tokenInput.value.trim()) return;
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
      preserveEditorDraftOnExternalChange();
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
      undo: !conflictsRoute && historyCapability("undo"),
      redo: !conflictsRoute && historyCapability("redo"),
      search: false,
      filter: false,
      display: false,
      saveView: false,
      quickOpen: false,
      goRoutes: false,
      create: !conflictsRoute && captureCreateAnyAvailable(),
      createTask:
        !conflictsRoute &&
        (captureCreateAvailable("node.create") || !state.snapshot || !state.snapshot.editing),
      template: false,
      settings: false,
      workflow: !conflictsRoute && workflowEditingEnabled(),
      complete: false,
      priority: false,
      scheduled: false,
      deadline: false,
      reminders: false,
      tags: false,
      effort: false,
      energy: false,
      links: false,
      relate: false,
      move: structureMethodEnabled("node.set_parent"),
      rank: fallbackBoardEditingEnabled() && boardMethodEnabled("node.set_rank"),
      promote: structureMethodEnabled("node.promote_subtree"),
      demote: structureMethodEnabled("node.demote_subtree"),
      reorder: structureMethodEnabled("node.reorder_subtree"),
      delete: !conflictsRoute && isPaged() && treeMethodEnabled("node.delete_subtree"),
      duplicate: !conflictsRoute && isPaged() && treeMethodEnabled("node.duplicate_subtree"),
      copyText: !conflictsRoute,
      archive: false,
      triage: false,
      inbox: false,
      fold: !conflictsRoute,
      bodyEdit: false,
      peek: false,
      detail: false,
      exportCsv: !conflictsRoute && Boolean(Modules.exportModule),
      exportMarkdown: !conflictsRoute && Boolean(Modules.exportModule),
      bulk: false,
    };
  }

  function activeViewEntry() {
    if (isPaged()) {
      if (!state.workspace) return null;
      const route = state.route;
      return {
        id: route && (route.viewId || route.name) ? route.viewId || route.name : "view",
        label: state.workspace.label,
        query: state.workspace.query,
        layout: state.workspace.layout || "list",
        sections: [],
      };
    }
    if (!state.snapshot) return null;
    return (
      state.snapshot.views.find((entry) => entry.id === state.activeView) ||
      state.snapshot.views[0] ||
      null
    );
  }

  function visibleEntries() {
    const result = [];
    const addSection = (label, nodes, layout) => {
      const group = label === undefined ? null : label;
      if (layout !== "board" && group !== null && Modules.workspace.isCollapsed(state.display, Modules.workspace.groupCollapseKey(group))) {
        return;
      }
      const visible = layout === "board" ? nodes.map((node) => ({ node, key: nodeKey(node) })) : Modules.workspace.visibleSectionNodes(nodes, state.display);
      for (const entry of visible) {
        const node = entry.node;
        if (!node) continue;
        result.push({ key: entry.key, id: itemId(node), node, group });
      }
    };
    if (isPaged()) {
      const layout = currentLayout();
      for (const section of currentSections()) addSection(section.label, section.nodes, layout);
      return result;
    }
    const active = activeViewEntry();
    if (!active || !state.snapshot) return [];
    for (const section of active.sections || []) {
      const nodes = [];
      for (const index of section.items || []) {
        const node = state.snapshot.nodes[index];
        if (node) nodes.push(node);
      }
      addSection(section.label, nodes, active.layout);
    }
    return result;
  }

  function syncEngineState() {
    updateHistoryControls();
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
        undoDeleteWarning: "",
        historyPending: false,
        viewDirty: false,
        filterOpen: false,
        frozenTargets: false,
        editorPending: false,
        dragging: false,
        lifecyclePending: false,
        bulkPending: false,
        bulkReasons: {},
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
    const pagedSelection = isPaged();
    const selected = pagedSelection
      ? state.selectedKeys.slice()
      : state.selectedKeys.filter((id) => visibleIds.includes(id));
    if (!pagedSelection) state.selectedKeys = selected;
    if (pagedSelection) {
      refreshSelectionMetaFromNodes(currentNodes());
      if (state.selectedKeys.length === 0) {
        state.selectionOrder = [];
        state.selectionMeta = new Map();
        state.selectionScope = null;
        state.anchorKey = null;
      } else if (state.anchorKey && !state.selectedKeys.includes(state.anchorKey)) {
        state.anchorKey = state.selectedKeys[0];
      }
    } else if (state.anchorKey && !visibleIds.includes(state.anchorKey)) {
      state.anchorKey = selected.length > 0 ? selected[0] : null;
    }
    const node = contextNode();
    const activeId = node ? itemId(node) : null;
    const top = engine.topLayer();
    const overlaySurface =
      top && (top.kind === "detail" || top.kind === "peek") ? top.kind : null;
    const paged = isPaged();
    const route = state.route;
    let surface = paged
      ? currentLayout()
      : active && state.snapshot
        ? active.layout
        : "list";
    if (overlaySurface) surface = overlaySurface;
    if (paged) {
      if (state.route && state.route.kind === "detail") surface = "detail";
      else if (state.peekOpen) surface = "peek";
      else if (state.route && state.route.kind === "key") surface = "detail";
    }
    if (surface === "backlog") surface = "list";
    const taskFocused = paged
      ? Boolean(state.peekOpen || (route && route.kind === "detail")) ||
        Boolean(currentLayout() === "board" && node)
      : Boolean(overlaySurface) ||
        Boolean(active && active.layout === "board" && node);
    let targetKind = null;
    if (paged) {
      if (state.peekOpen || (route && route.kind === "detail")) targetKind = "task";
      else if (route && route.kind === "inbox") targetKind = "inbox";
      else if (route && (route.name === "triage" || route.name === "my-work")) {
        targetKind = route.name === "my-work" && route.tab !== "triage" ? null : "triage";
      } else if (route && route.kind === "view" && route.viewId === "inbox") targetKind = "triage";
    } else {
      targetKind =
        active && (active.id === "triage" || active.id === "inbox")
          ? "triage"
          : active && (active.id === "notifications" || active.id === "inbox-notifications")
            ? "inbox"
            : null;
    }
    const hasView = paged
      ? Boolean(state.workspace && route && !["detail", "search", "settings", "views", "placeholder", "inbox", "not-found"].includes(route.kind))
      : Boolean(active && state.snapshot);
    const dirty = paged
      ? Boolean(
          state.filterText.trim() ||
            (state.display && Modules.workspace.displayHasOverrides(state.display))
        )
      : false;
    engine.setEnv({
      connected: state.connected,
      stale: state.stale,
        readOnly: paged ? !vaultEditingAllowed() : state.snapshot ? !state.snapshot.editing : true,
      conflict: state.stale,
      capabilities: paged ? pagedCapabilities() : commandCapabilities(),
      hasView,
      undoAvailable: historyStore.canUndo(),
      redoAvailable: historyStore.canRedo(),
      undoDeleteWarning: historyStore.warning() || "",
      historyPending: state.historyPending,
      viewDirty: dirty,
      filterOpen: Boolean(paged && state.filterText.trim()),
      frozenTargets: Boolean(
        state.structurePending ||
          state.boardPending ||
          state.treePending ||
          state.bulkPending
      ),
      editorPending:
        titleSavePending() ||
        composerPending() ||
        Boolean(
          state.structurePending ||
            state.boardPending ||
            state.treePending ||
            state.bulkPending
        ),
      dragging: Boolean(state.drag),
      lifecyclePending: Boolean(state.lifecyclePending),
      bulkPending: Boolean(state.bulkPending),
      bulkReasons: paged ? buildBulkReasons() : {},
    });
    engine.setView({
      viewId: active && (paged ? Boolean(state.workspace) : state.snapshot) ? active.id : null,
      layout: active ? active.layout : "list",
      surface,
      ids: visibleIds,
      activeId,
      selectedIds: selected.slice(),
      anchorId: state.anchorKey,
      taskFocused,
      targetKind,
      hasView,
    });
    syncBoardDraggableDom();
    syncInlineTitleEditorDom();
    syncFieldEditorDom();
    updateAllFieldFeedbackDom();
    renderSelectionToolbar();
  }

  function syncBoardDraggableDom() {
    if (!isPaged() || currentLayout() !== "board") return;
    const byKey = new Map(currentNodes().map((node) => [nodeKey(node), node]));
    for (const [key, button] of state.nodeButtons) {
      if (!button || !button.classList || !button.classList.contains("exp-board-card")) continue;
      const node = byKey.get(key);
      if (node) button.setAttribute("data-draggable", String(boardDragReady(node)));
    }
  }

  function announce(message) {
    if (!message) return;
    if (announcer) announcer.textContent = message;
  }

  function updateModeIndicator(label) {
    if (!modeIndicator || !label) return;
    modeIndicator.textContent = label;
    modeIndicator.setAttribute("data-pending", String(label !== "NORMAL"));
  }

  function insideModalRoot(element) {
    if (!modalRoot || !element || typeof element !== "object") return false;
    if (element === modalRoot || nodeWithin(element, modalRoot)) return true;
    return isOverlayControlActive(element, focusableElements(modalRoot));
  }

  function hiddenOverlayControl(element) {
    if (!element) return true;
    if (
      paletteLayer &&
      paletteLayer.hidden &&
      (element === paletteLayer ||
        nodeWithin(element, paletteLayer) ||
        isOverlayControlActive(element, [paletteInput, paletteFooter, paletteClose]))
    ) {
      return true;
    }
    if (
      helpLayer &&
      helpLayer.hidden &&
      (element === helpLayer ||
        nodeWithin(element, helpLayer) ||
        isOverlayControlActive(element, [helpSearch, helpClose]))
    ) {
      return true;
    }
    return false;
  }

  function hasHiddenOrInertAncestor(element) {
    let current = element;
    while (current && current !== doc.body && current !== doc.documentElement) {
      if (current.hidden === true || current.inert === true) return true;
      if (typeof current.getAttribute === "function") {
        if (current.getAttribute("inert") !== null) return true;
        if (current.getAttribute("aria-hidden") === "true") return true;
      }
      current = current.parentNode || null;
    }
    return false;
  }

  function isHiddenFocusTarget(element) {
    if (!element || element === doc.body || element === doc.documentElement) return true;
    if (element.isConnected === false || element.disabled === true || element.hidden === true) return true;
    if (hiddenOverlayControl(element)) return true;
    return hasHiddenOrInertAncestor(element);
  }

  function isSaveViewOpenerCandidate(element) {
    if (isHiddenFocusTarget(element)) return false;
    if (insideModalRoot(element)) return false;
    if (
      paletteLayer &&
      (element === paletteLayer ||
        nodeWithin(element, paletteLayer) ||
        isOverlayControlActive(element, [paletteInput, paletteFooter, paletteClose]))
    ) {
      return false;
    }
    if (
      helpLayer &&
      (element === helpLayer ||
        nodeWithin(element, helpLayer) ||
        isOverlayControlActive(element, [helpSearch, helpClose]))
    ) {
      return false;
    }
    return true;
  }

  function focusLiveElement(element, options) {
    if (isHiddenFocusTarget(element)) return false;
    if (insideModalRoot(element) && !modalOverlayOpen()) {
      return false;
    }
    if (typeof element.focus !== "function") return false;
    const config = options || {};
    try {
      if (config.preventScroll) element.focus({ preventScroll: true });
      else element.focus();
    } catch (error) {
      element.focus();
    }
    return doc.activeElement === element && !isHiddenFocusTarget(element);
  }

  function focusNodeByKey(key, options) {
    const button = state.nodeButtons.get(key);
    if (button && focusLiveElement(button, options)) return true;
    return false;
  }

  function restoreDomFocus(locator) {
    if (!locator) return false;
    if (state.peekPendingReturn) {
      const pending = state.peekPendingReturn;
      state.peekPendingReturn = null;
      completePeekReturn(pending);
      return true;
    }
    if (locator.fieldTrigger) {
      const activeFieldEditor = state.fieldEditor;
      if (
        activeFieldEditor &&
        activeFieldEditor.field === locator.fieldTrigger &&
        (!locator.fieldSurface || activeFieldEditor.surface === locator.fieldSurface) &&
        activeFieldEditor.nodes &&
        activeFieldEditor.nodes.input
      ) {
        if (focusLiveElement(activeFieldEditor.nodes.input, { preventScroll: true })) return true;
        if (typeof activeFieldEditor.nodes.input.focus === "function") {
          activeFieldEditor.nodes.input.focus();
          return true;
        }
      }
      if (focusFieldTrigger(locator.fieldTrigger, locator.fieldSurface || locator.surface)) return true;
    }
    if (
      state.fieldEditor &&
      locator.fieldId === `edit-${state.fieldEditor.field}` &&
      state.fieldEditor.nodes &&
      state.fieldEditor.nodes.input
    ) {
      if (focusLiveElement(state.fieldEditor.nodes.input, { preventScroll: true })) return true;
      if (typeof state.fieldEditor.nodes.input.focus === "function") {
        state.fieldEditor.nodes.input.focus();
        return true;
      }
    }
    if (locator.inlineTitle && isPaged() && locator.surface === "peek") {
      const panel = peekRegion ? findDescendant(peekRegion, (node) => node.classList && node.classList.contains("exp-peek")) : null;
      const title = panel ? findDescendant(panel, (node) => node.classList && node.classList.contains("exp-peek-title")) : null;
      const target = title || panel;
      if (target) {
        if (typeof target.getAttribute === "function" && target.getAttribute("tabindex") === null) {
          target.setAttribute("tabindex", "-1");
        }
        if (focusLiveElement(target, { preventScroll: true })) return true;
        if (typeof target.focus === "function") {
          target.focus();
          return true;
        }
      }
      return false;
    }
    if (locator.inlineTitle && isPaged() && locator.surface === "detail") {
      const title = view ? findDescendant(view, (node) => node.classList && node.classList.contains("exp-detail-title")) : null;
      const target = title || view;
      if (target) {
        if (typeof target.getAttribute === "function" && target.getAttribute("tabindex") === null) {
          target.setAttribute("tabindex", "-1");
        }
        if (focusLiveElement(target, { preventScroll: true })) return true;
        if (typeof target.focus === "function") {
          target.focus();
          return true;
        }
      }
      return false;
    }
    if (locator.triggerId) {
      const trigger =
        (typeof doc.querySelector === "function" ? doc.querySelector(`#${locator.triggerId}`) : null) ||
        findElementById(helpLayer, locator.triggerId) ||
        findElementById(helpContent, locator.triggerId) ||
        findElementById(modalRoot, locator.triggerId) ||
        findElementById(view, locator.triggerId);
      if (trigger && focusLiveElement(trigger)) return true;
    }
    if (locator.fieldId === "edit-title" && editTitle) {
      return focusLiveElement(editTitle);
    }
    if (locator.fieldId === "save-view-opener") {
      const opener = state.saveViewOpener;
      state.saveViewOpener = null;
      if (opener && focusLiveElement(opener)) return true;
      const returnTarget = state.saveViewReturnTarget;
      state.saveViewReturnTarget = null;
      if (
        returnTarget &&
        returnTarget.fieldId !== "save-view-opener" &&
        restoreDomFocus(returnTarget)
      ) {
        return true;
      }
      return false;
    }
    const entries = visibleEntries();
    if (locator.itemId) {
      const entry = entries.find((item) => item.id === locator.itemId);
      if (!entry) return false;
      state.selectedKey = entry.key;
      if (!titleEditorActive()) editTitle.value = entry.node.title;
      renderView();
      updateEditPanel();
      return focusNodeByKey(entry.key);
    }
    if (locator.fallback) {
      if (["first", "next", "previous"].includes(locator.fallback) && entries.length > 0) {
        const entry = locator.fallback === "previous" ? entries[entries.length - 1] : entries[0];
        state.selectedKey = entry.key;
        if (!titleEditorActive()) editTitle.value = entry.node.title;
        renderView();
        updateEditPanel();
        return focusNodeByKey(entry.key);
      }
      if (locator.fallback === "heading") {
        if (locator.surface === "detail" && view) {
          const detailHeading = findDescendant(
            view,
            (node) => node.classList && node.classList.contains("exp-detail-title")
          );
          if (detailHeading) {
            if (
              typeof detailHeading.getAttribute === "function" &&
              detailHeading.getAttribute("tabindex") === null
            ) {
              detailHeading.setAttribute("tabindex", "-1");
            }
            if (focusLiveElement(detailHeading)) return true;
          }
        } else if (locator.surface === "peek" && peekRegion) {
          const panel = findDescendant(
            peekRegion,
            (node) => node.classList && node.classList.contains("exp-peek")
          );
          const peekHeading = panel
            ? findDescendant(
                panel,
                (node) => node.classList && node.classList.contains("exp-peek-title")
              )
            : null;
          const target = peekHeading || panel;
          if (target) {
            if (
              typeof target.getAttribute === "function" &&
              target.getAttribute("tabindex") === null
            ) {
              target.setAttribute("tabindex", "-1");
            }
            if (focusLiveElement(target)) return true;
          }
        }
        if (viewTitle) {
          if (
            typeof viewTitle.getAttribute === "function" &&
            viewTitle.getAttribute("tabindex") === null
          ) {
            viewTitle.setAttribute("tabindex", "-1");
          }
          if (focusLiveElement(viewTitle)) return true;
        }
      }
      if (locator.fallback === "primaryAction" && connectButton) {
        if (focusLiveElement(connectButton)) return true;
      }
    }
    if (!locator.fallback && Array.isArray(locator.fallbackOrder)) {
      for (const fallback of locator.fallbackOrder) {
        if (restoreDomFocus({ ...locator, fallback, fallbackOrder: null })) return true;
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
      mainContent,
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
    const keymapOpen = state.keymapDialogs.length > 0;
    const modalOpen = modalOverlayOpen();
    const narrowPeekOpen = Boolean(state.peekOpen && detectCompactLayout());
    const coveringOverlay = paletteOpen || helpOpen || modalOpen;
    if (coveringOverlay) setBackgroundInert(paletteOpen ? "palette" : helpOpen ? "help" : "modal");
    else if (narrowPeekOpen) setBackgroundInert("peek");
    else setBackgroundInert(null);
    if (peekRegion) setElementInert(peekRegion, coveringOverlay);
    if (helpLayer) setElementInert(helpLayer, keymapOpen);
    if (paletteLayer) setElementInert(paletteLayer, keymapOpen);
  }

  function paletteFocusables() {
    return [paletteInput, paletteFooter, paletteClose].filter(Boolean);
  }

  function helpFocusables() {
    return [
      helpSearch,
      findElementById(helpContent, "help-remap-open"),
      helpClose,
    ].filter(Boolean);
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
    if (helpLayer && !helpLayer.hidden && nodeContains(helpLayer, active)) {
      return false;
    }
    if (
      helpLayer &&
      helpLayer.hidden &&
      isOverlayControlActive(active, [helpSearch, helpClose])
    ) {
      return true;
    }
    if (modalOverlayOpen() && modalRoot) {
      if (nodeContains(modalRoot, active)) return false;
    }
    return false;
  }

  function activeElementIsLive() {
    const active = doc.activeElement;
    if (!active) return false;
    if (doc.body && active === doc.body) return false;
    if (
      state.fieldEditor &&
      state.fieldEditor.nodes &&
      state.fieldEditor.nodes.wrapper &&
      (active === state.fieldEditor.nodes.wrapper ||
        nodeContains(state.fieldEditor.nodes.wrapper, active))
    ) {
      return true;
    }
    if (
      typeof active.getAttribute === "function" &&
      active.getAttribute("data-field-trigger")
    ) {
      return true;
    }
    if (helpLayer && !helpLayer.hidden && nodeContains(helpLayer, active)) return true;
    if (isHiddenFocusTarget(active)) return false;
    if (modalOverlayOpen() && modalRoot && nodeContains(modalRoot, active)) {
      return true;
    }
    if (insideModalRoot(active)) return true;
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
    if (modalOverlayOpen()) return false;
    const top = engine && typeof engine.topLayer === "function" ? engine.topLayer() : null;
    if (top && (top.kind === "modal" || top.kind === "composer")) return false;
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

  function syncCheckboxIcon(box, checked) {
    if (!box || typeof box.replaceChildren !== "function") return;
    if (checked && ExpDom && typeof ExpDom.icon === "function") {
      box.replaceChildren(ExpDom.icon(doc, "check", { size: 12 }));
    } else {
      box.replaceChildren();
    }
  }

  function refreshPagedSelectionDom() {
    if (!isPaged()) return;
    const byKey = new Map();
    for (const node of currentNodes()) byKey.set(nodeKey(node), node);
    for (const [key, button] of state.nodeButtons) {
      const node = byKey.get(key);
      if (!node) continue;
      const active = key === state.selectedKey;
      const nodeId = Modules.workspace.nodeId(node);
      const checked = state.selectedKeys.includes(nodeId);
      const container = button.parentNode;
      const pending = Boolean(
        state.bulkPending &&
          Array.isArray(state.bulkPending.ids) &&
          state.bulkPending.ids.includes(nodeId)
      );
      button.setAttribute("data-pending", String(pending));
      button.setAttribute("aria-busy", String(pending));
      if (container && typeof container.setAttribute === "function") {
        container.setAttribute("data-pending", String(pending));
        container.setAttribute("aria-busy", String(pending));
      }
      if (button.classList.contains("exp-board-card")) {
        button.setAttribute("data-draggable", String(boardDragReady(node)));
        if (container) {
          container.setAttribute("data-selected", String(checked));
          const checkbox = container.children[0];
          if (checkbox && checkbox.classList && checkbox.classList.contains("exp-card-checkbox")) {
            checkbox.setAttribute("aria-checked", String(checked));
            const box = checkbox.children[0];
            if (box) {
              box.setAttribute("aria-checked", String(checked));
              box.setAttribute("aria-pressed", String(checked));
              syncCheckboxIcon(box, checked);
            }
          }
        }
        button.setAttribute("data-state", active ? "peek-current" : checked ? "checked" : "rest");
      } else {
        if (container) {
          container.setAttribute("data-state", active ? "peek-current" : checked ? "checked" : "rest");
          container.setAttribute("aria-selected", String(checked));
          container.setAttribute("data-selected", String(checked));
          container.setAttribute("data-active", String(active));
          if (container.classList && typeof container.classList.toggle === "function") {
            container.classList.toggle("is-checked", checked);
          } else if (container.classList) {
            if (checked) container.classList.add("is-checked");
            else container.classList.remove("is-checked");
          }
          const checkbox =
            container.querySelector && container.querySelector(".exp-row-checkbox");
          if (checkbox) {
            checkbox.setAttribute("aria-checked", String(checked));
            checkbox.setAttribute("aria-pressed", String(checked));
            syncCheckboxIcon(checkbox, checked);
          }
        }
        button.setAttribute("aria-pressed", String(checked));
        button.setAttribute("aria-selected", String(checked));
      }
    }
  }

  function refreshSelectionSurface() {
    if (isPaged()) {
      refreshPagedSelectionDom();
      updatePagedControls();
      syncEngineState();
      return;
    }
    renderView();
    updateEditPanel();
  }

  function setActiveEntry(entry, options) {
    if (!entry) return;
    if (blockSelectionWhileEditing()) return;
    state.selectedKey = entry.key;
    state.editNotice = "";
    setTitleFeedback("");
    if (!titleEditorActive()) editTitle.value = entry.node.title;
    refreshSelectionSurface();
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
    const chosen = entries.slice(start, end + 1);
    for (const entry of chosen) rememberSelectionNode(entry.node);
    const ids = chosen.map((entry) => entry.id);
    state.selectionScope = null;
    setSelectionIds(ids, { anchorId, scope: null });
    return true;
  }

  function boardColumns() {
    if (isPaged()) {
      return currentSections().map((section) =>
        (section.nodes || [])
          .filter(Boolean)
          .map((node) => ({ key: nodeKey(node), id: itemId(node), node }))
      );
    }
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
    clearSelectionState();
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
    if (state.fieldEditor) {
      returnTarget = {
        surface: state.fieldEditor.surface,
        viewId: active ? active.id : null,
        itemId: state.fieldEditor.nodeId,
        nodeId: state.fieldEditor.nodeId,
        fieldId: `edit-${state.fieldEditor.field}`,
        fieldTrigger: state.fieldEditor.field,
        fieldSurface: state.fieldEditor.surface,
        fallbackOrder: ["next", "previous", "first", "heading", "primaryAction"],
      };
    } else if (engine.topLayer() && engine.topLayer().kind === "editor") {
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
    const remapButton = element("button", "exp-btn exp-btn-secondary exp-btn-sm help-remap-open", "Remap shortcuts…");
    remapButton.type = "button";
    remapButton.id = "help-remap-open";
    remapButton.setAttribute("data-focus-key", "help-remap-open");
    remapButton.addEventListener("click", () => {
      if (!engine) return;
      engine.invoke("help.remap.open", {
        source: "pointer",
        target: engine.targetFor("help.remap.open", 1),
        args: {},
      });
    });
    helpContent.append(remapButton);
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

  function resolveEditTarget(target) {
    if (isPaged()) {
      const targetId =
        target && target.kind === "nodes" && Array.isArray(target.ids) && target.ids[0]
          ? String(target.ids[0])
          : target && (target.activeId || target.id)
            ? String(target.activeId || target.id)
            : null;
      if (
        state.peekOpen &&
        currentPeekFrame() &&
        currentPeekFrame().model &&
        currentPeekFrame().model.node
      ) {
        const peekNode = currentPeekFrame().model.node;
        if (!targetId || !peekNode.id || String(peekNode.id) === targetId) {
          return { node: peekNode, surface: "peek" };
        }
      }
      if (
        state.route &&
        (state.route.kind === "detail" || state.route.kind === "key") &&
        state.detail &&
        state.detail.model &&
        state.detail.model.node
      ) {
        const detailNode = state.detail.model.node;
        if (!targetId || !detailNode.id || String(detailNode.id) === targetId) {
          return { node: detailNode, surface: "detail" };
        }
      }
      if (targetId) {
        const found =
          currentNodes().find((node) => String(node.id || "") === targetId) || null;
        if (found) {
          return {
            node: found,
            surface: currentLayout() === "board" ? "board-card" : "row",
          };
        }
      }
      const fallback = selectedNode();
      return {
        node: fallback,
        surface: currentLayout() === "board" ? "board-card" : "row",
      };
    }
    const node = selectedNode();
    return {
      node,
      surface: currentLayout() === "board" ? "board-card" : "row",
    };
  }

  function renderTitleEditorSurfaceForOpen(surface) {
    if (!isPaged()) {
      renderView();
      return;
    }
    if (surface === "peek") {
      renderPagedPeek();
      updatePagedControls();
    } else if (surface === "detail") {
      renderDetailView();
      updatePagedControls();
    } else {
      renderPagedView();
      updatePagedControls();
    }
  }

  function executeEditTitle(target, options) {
    const args = (options && options.args) || {};
    if (args.action === "commit") return saveTitle();
    if (state.fieldEditor) {
      if (state.fieldEditor.nodes && state.fieldEditor.nodes.input) {
        state.fieldEditor.nodes.input.focus();
      }
      announce("Finish or cancel the active field edit before editing the title.");
      return;
    }
    if (isPaged()) setTitleFeedback("");
    if (isPaged() && !pagedTitleEditingEnabled()) {
      state.editNotice = titleEditorUnavailableReason(null);
      announce(state.editNotice);
      return;
    }
    const resolved = resolveEditTarget(target);
    const node = resolved.node;
    const surface = resolved.surface;
    const unavailable = titleEditorUnavailableReason(node);
    if (unavailable) {
      state.editNotice = unavailable;
      announce(unavailable);
      return;
    }
    const id = itemId(node);
    const top = engine ? engine.topLayer() : null;
    if (
      !top ||
      top.kind !== "editor" ||
      !state.inlineEditor ||
      state.inlineEditor.nodeId !== id ||
      state.inlineEditor.surface !== surface
    ) {
      const localDraft = state.localDrafts.get(id);
      if (localDraft !== undefined) {
        const existingBase = state.editBases.get(id);
        if ((!existingBase || Object.keys(existingBase).length === 0) && Modules.drafts) {
          const stored = state.drafts.find((draft) => draft.id === editDraftId(id));
          const storedBase = stored ? stored.base_revisions : null;
          if (storedBase && Object.keys(storedBase).length > 0) {
            state.editBases.set(id, { ...storedBase });
          } else {
            const revision = revisionForNode(node, surface);
            if (revision) state.editBases.set(id, { [node.path]: revision });
          }
        }
        editTitle.value = localDraft;
        state.editNotice = state.drafts.some((draft) => draft.id === editDraftId(id))
          ? "Recovered local draft."
          : "Recovered local draft for this session.";
      } else {
        state.editBases.delete(id);
        editTitle.value = node.title;
        state.editNotice = "";
      }
      state.inlineEditor = {
        nodeId: id,
        nodeKey: nodeKey(node),
        path: node.path,
        surface,
        original: node.title,
        draft: editTitle.value,
        selectionStart: String(editTitle.value || "").length,
        selectionEnd: String(editTitle.value || "").length,
        selectionDirection: "none",
        shouldFocus: true,
        wrapper: null,
        statusNode: null,
        reloadButton: null,
        copyButton: null,
      };
      renderTitleEditorSurfaceForOpen(surface);
      if (!top || top.kind !== "editor") {
        engine.openLayer({
          kind: "editor",
          scope: "editor",
          returnTarget: editorReturnTarget(node, surface),
          data: {
            fieldId: "edit-title",
            surface,
            nodeId: id,
            path: node.path,
            multiline: false,
            original: node.title,
            draft: editTitle.value,
            dirty: editTitle.value !== node.title,
          },
        });
      } else if (top.data) {
        engine.updateTopLayerData({
          fieldId: "edit-title",
          surface,
          nodeId: id,
          path: node.path,
          multiline: false,
          original: node.title,
          draft: editTitle.value,
          dirty: editTitle.value !== node.title,
        });
      }
    } else if (top.data) {
      engine.updateTopLayerData({
        draft: editTitle.value,
        dirty: editTitle.value !== top.data.original,
      });
    }
    if (editPanel) editPanel.hidden = true;
    if (typeof editTitle.focus === "function") editTitle.focus();
    if (typeof editTitle.setSelectionRange === "function") {
      const length = String(editTitle.value || "").length;
      try {
        editTitle.setSelectionRange(length, length);
      } catch (error) {
        // Minimal DOM doubles may not implement selection ranges.
      }
    }
    if (state.inlineEditor) {
      state.inlineEditor.selectionStart = String(editTitle.value || "").length;
      state.inlineEditor.selectionEnd = String(editTitle.value || "").length;
      state.inlineEditor.shouldFocus = false;
    }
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
      let invocation;
      state.commandReturnTarget = opener || null;
      try {
        invocation = engine.invoke(parsed.commandId, {
          source: "command-line",
          target: engine.targetFor(parsed.commandId, 1),
          args: parsed.args || {},
        });
      } finally {
        state.commandReturnTarget = null;
      }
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
        today:
          (state.workspace && state.workspace.today) ||
          (state.snapshot && state.snapshot.today) ||
          localIsoDate(),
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

  function focusFilterInput() {
    if (!isPaged()) return false;
    if (!state.workspace) {
      announce("Filter requires a loaded view.");
      return false;
    }
    const input = filterBar && filterBar.querySelector ? filterBar.querySelector("#view-filter-input") : null;
    if (input && typeof input.focus === "function") {
      input.focus();
      if (typeof input.select === "function") input.select();
      return true;
    }
    announce("Filter requires a loaded view.");
    return false;
  }

  function togglePagedLayout() {
    if (!isPaged() || !state.workspace) return;
    const route = state.route;
    if (route && route.kind === "view" && route.viewId === "list") {
      navigate("/board");
      return;
    }
    if (route && route.kind === "view" && route.viewId === "board") {
      navigate("/tasks");
      return;
    }
    announce("Layout switching is available between the List and Board built-in views.");
  }

  function selectPagedLayout(layout) {
    if (!isPaged() || !state.workspace) return;
    if (currentLayout() === layout) return;
    const route = state.route;
    if (
      route &&
      route.kind === "view" &&
      (route.viewId === "list" || route.viewId === "board")
    ) {
      const viewId = layout === "board" ? "board" : "list";
      if (route.viewId !== viewId) {
        dispatchPointerCommand(
          "view.select",
          { kind: "view", viewId, ids: [], count: 1 },
          { viewId }
        );
      }
      return;
    }
    pointerInvoke("layout.toggle");
  }

  function routeForCommandLineView(viewId) {
    if (!viewId) return null;
    if (Object.prototype.hasOwnProperty.call(Modules.workspace.BUILTIN_VIEWS, viewId)) {
      return Modules.workspace.BUILTIN_VIEWS[viewId].route;
    }
    const saved = state.savedViews.find((entry) => entry.id === viewId);
    if (saved) return Modules.workspace.savedViewPath(saved.id);
    return null;
  }

  function fileHierarchy(node) {
    const nodes = currentFileNodes(node)
      .slice()
      .filter(Boolean)
      .sort((left, right) => (Number(left.byte_start) || 0) - (Number(right.byte_start) || 0));
    return { nodes, hierarchy: Modules.workspace.nodeHierarchy(nodes) };
  }

  function currentFileNodes(node) {
    if (!node) return [];
    if (isPaged()) {
      return currentNodes().filter((entry) => entry && entry.path === node.path);
    }
    return state.snapshot && Array.isArray(state.snapshot.nodes)
      ? state.snapshot.nodes.filter((entry) => entry && entry.path === node.path)
      : [];
  }

  function structureTargetNode(target) {
    if (target && target.nodeKey) {
      const found = treeNodeByKey(target.nodeKey);
      if (found) return found;
    }
    const activeId =
      target && (target.activeId || (Array.isArray(target.ids) ? target.ids[0] : null));
    if (activeId) {
      const found = findNodeById(String(activeId));
      if (found) return found;
    }
    return contextNode() || selectedNode();
  }

  function structureCommandLabel(commandId) {
    if (commandId === "node.promote_subtree") return "Promote task";
    if (commandId === "node.demote_subtree") return "Demote task";
    if (commandId === "node.reorder_subtree") return "Reorder task";
    if (commandId === "node.set_parent") return "Move task";
    return "Change structure";
  }

  function restoreSelectionToNodeId(nodeId) {
    const id = String(nodeId || "");
    if (!id) return false;
    const node = currentNodes().find((candidate) => candidate && candidate.id && String(candidate.id) === id);
    if (!node) return false;
    const key = nodeKey(node);
    const changed = state.selectedKey !== key;
    state.selectedKey = key;
    if (editTitle && !titleEditorActive()) editTitle.value = node.title;
    if (changed) {
      if (isPaged()) {
        renderPagedView();
        updatePagedControls();
      } else {
        renderView();
        updateEditPanel();
      }
    }
    syncEngineState();
    return focusNodeByKey(key);
  }

  function structurePickerOptionsFor(commandId, node) {
    const { nodes, hierarchy } = fileHierarchy(node);
    const sourceKey = nodeKey(node);
    const sourceEntry = hierarchy.get(sourceKey);
    if (commandId === "node.set_parent") {
      const descendants = Modules.workspace.descendantKeys(hierarchy, sourceKey);
      const parentEntry = sourceEntry && sourceEntry.parentKey ? hierarchy.get(sourceEntry.parentKey) : null;
      const currentParentId = parentEntry && parentEntry.node && parentEntry.node.id ? String(parentEntry.node.id) : null;
      const options = [];
      for (const candidate of nodes) {
        if (!candidate.id || String(candidate.id) === String(node.id)) continue;
        if (String(candidate.id) === currentParentId) continue;
        if (descendants.has(nodeKey(candidate))) continue;
        const title = candidate.title || "(untitled)";
        options.push({
          id: String(candidate.id),
          label: `Move under ${title}`,
          args: { parent: String(candidate.id) },
        });
      }
      return options;
    }
    if (commandId === "node.reorder_subtree") {
      const parentKey = sourceEntry ? sourceEntry.parentKey : null;
      const options = [];
      for (const sibling of nodes) {
        if (nodeKey(sibling) === sourceKey || !sibling.id) continue;
        const entry = hierarchy.get(nodeKey(sibling));
        if (!entry || entry.parentKey !== parentKey) continue;
        const title = sibling.title || "(untitled)";
        options.push({
          id: String(sibling.id),
          label: `Move before ${title}`,
          args: { before: String(sibling.id) },
        });
        options.push({
          id: String(sibling.id),
          label: `Move after ${title}`,
          args: { after: String(sibling.id) },
        });
      }
      return options;
    }
    return [];
  }

  function openStructurePicker(commandId, node) {
    if (!modalRoot || !node) return null;
    if (!node.id) {
      announce("This node has no Org ID; structure edits are unsupported and no changes were written.");
      return null;
    }
    const options = structurePickerOptionsFor(commandId, node);
    if (options.length === 0) {
      announce(
        commandId === "node.set_parent"
          ? "No other headline in this file can be the parent."
          : "No sibling in this file to reorder against."
      );
      return null;
    }
    const title = node.title || "(untitled)";
    const surface = isPaged() ? workflowTargetSurface(node) : "view";
    const returnTarget =
      surface === "detail" || surface === "peek"
        ? workflowSurfaceReturnTarget(node, surface)
        : currentReturnTarget();
    state.structurePicker = {
      commandId,
      nodeId: String(node.id),
      nodeKey: nodeKey(node),
      title,
      heading:
        commandId === "node.set_parent"
          ? `Move “${title}” under`
          : `Reorder “${title}” in ${node.path}`,
      options,
      returnTarget,
    };
    if (engine && (!engine.topLayer() || engine.topLayer().kind !== "modal")) {
      engine.openLayer({
        kind: "modal",
        scope: "modal",
        returnTarget,
        data: { modalKind: "structure" },
      });
    }
    renderModal();
    syncBackgroundInert();
    const first = findElementByFocusKey(modalRoot, "structure:option-0");
    if (first && typeof first.focus === "function") first.focus();
    return state.structurePicker;
  }

  function chooseStructureOption(index) {
    const picker = state.structurePicker;
    if (!picker) return undefined;
    const option = picker.options[index];
    if (!option) return undefined;
    const target = {
      kind: "nodes",
      ids: [picker.nodeId],
      activeId: picker.nodeId,
      nodeKey: picker.nodeKey,
      selectedIds: state.selectedKeys.slice(),
      count: 1,
    };
    const returnTarget = picker.returnTarget || null;
    const returnSurface = returnTarget ? returnTarget.surface : null;
    const surfacePicker = returnSurface === "detail" || returnSurface === "peek";
    closeModal({ restoreFocus: true, closeLayer: true });
    if (surfacePicker) {
      restoreWorkflowSurfaceFocus(returnSurface, picker.nodeId);
    } else {
      focusNodeByKey(picker.nodeKey);
    }
    return dispatchPointerCommand(picker.commandId, target, option.args);
  }

  function renderStructurePicker() {
    if (!modalRoot) return;
    const picker = state.structurePicker;
    if (!picker) return;
    modalRoot.replaceChildren();
    const layer = element("div", "exp-picker-layer exp-structure-layer");
    const scrim = element("div", "exp-scrim");
    scrim.setAttribute("aria-hidden", "true");
    scrim.addEventListener("click", () => {
      if (!engine) return;
      engine.invoke("modal.cancel", {
        source: "pointer",
        target: engine.targetFor("modal.cancel", 1),
        args: {},
      });
    });
    layer.append(scrim);
    const dialog = element("div", "exp-picker exp-structure-picker");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", picker.heading);
    const header = element("div", "exp-display-header");
    header.append(element("h2", "exp-detail-heading", picker.heading));
    const close = element("button", "exp-btn exp-btn-ghost exp-btn-sm exp-modal-close", "Close");
    close.type = "button";
    close.setAttribute("data-focus-key", "structure:close");
    close.addEventListener("click", () => {
      if (!engine) return;
      engine.invoke("modal.cancel", {
        source: "pointer",
        target: engine.targetFor("modal.cancel", 1),
        args: {},
      });
    });
    header.append(close);
    dialog.append(header);
    const list = element("div", "exp-structure-options");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", picker.heading);
    const optionButtons = [];
    picker.options.forEach((option, index) => {
      const button = element("button", "exp-btn exp-btn-ghost exp-btn-sm exp-structure-option", option.label);
      button.type = "button";
      button.setAttribute("role", "option");
      button.setAttribute("data-focus-key", `structure:option-${index}`);
      button.setAttribute("data-structure-command", picker.commandId);
      button.addEventListener("click", () => chooseStructureOption(index));
      button.addEventListener("keydown", (event) => {
        if (!event) return;
        let next = null;
        if (event.key === "ArrowDown") next = (index + 1) % picker.options.length;
        else if (event.key === "ArrowUp") next = (index - 1 + picker.options.length) % picker.options.length;
        else if (event.key === "Home") next = 0;
        else if (event.key === "End") next = picker.options.length - 1;
        if (next === null) return;
        if (typeof event.preventDefault === "function") event.preventDefault();
        const target = optionButtons[next];
        if (target && typeof target.focus === "function") target.focus();
      });
      optionButtons.push(button);
      list.append(button);
    });
    dialog.append(list);
    dialog.append(
      element(
        "p",
        "exp-field-hint",
        "Preview runs before applying. Esc closes without writing vault bytes."
      )
    );
    layer.append(dialog);
    modalRoot.append(layer);
  }

  function buildTreeInfo(node, surface, model, keyOverride) {
    if (!node) return null;
    const nodeId = node.id ? String(node.id) : "";
    return {
      node,
      nodeId,
      nodeKey: keyOverride || nodeKey(node),
      path: node.path || "",
      revision: revisionForNode(node, "auto"),
      surface: surface || (isPaged() ? currentLayout() : "list"),
      title: node.title || "(untitled)",
      model: model || null,
    };
  }

  function treeInfoForNode(node, surface, model) {
    return buildTreeInfo(node, surface || (isPaged() ? currentLayout() : "list"), model, nodeKey(node));
  }

  function treeNodeByKey(key) {
    if (!key) return null;
    const fromView = currentNodes().find((node) => node && nodeKey(node) === key);
    if (fromView) return fromView;
    const detailNode =
      state.detail && state.detail.model && state.detail.model.node
        ? state.detail.model.node
        : null;
    if (detailNode && nodeKey(detailNode) === key) return detailNode;
    for (let index = pagedFrames().length - 1; index >= 0; index -= 1) {
      const frame = pagedFrames()[index];
      if (frame && frame.model && frame.model.node && nodeKey(frame.model.node) === key) {
        return frame.model.node;
      }
      if (frame && frame.node && nodeKey(frame.node) === key) return frame.node;
    }
    const fallback = nodesForDraftLookup().find((node) => node && nodeKey(node) === key);
    return fallback || null;
  }

  function treeTargetInfo(target, config) {
    const args = (config && config.args) || {};
    const hasExplicitNodeId =
      Object.prototype.hasOwnProperty.call(args, "nodeId") &&
      args.nodeId !== null &&
      args.nodeId !== undefined;
    const hasExplicitLegacyId =
      Object.prototype.hasOwnProperty.call(args, "id") &&
      args.id !== null &&
      args.id !== undefined;
    const hasExplicitKey =
      Object.prototype.hasOwnProperty.call(args, "nodeKey") &&
      typeof args.nodeKey === "string" &&
      args.nodeKey.length > 0;
    if (hasExplicitNodeId || hasExplicitLegacyId) {
      const explicitId = String(hasExplicitNodeId ? args.nodeId : args.id);
      if (!explicitId) return null;
      const node = findNodeById(explicitId);
      if (!node) return null;
      const detailModel =
        state.detail &&
        state.detail.model &&
        state.detail.model.node &&
        String(state.detail.model.node.id || "") === explicitId
          ? state.detail.model
          : null;
      const frame = pagedFrames().find(
        (candidate) =>
          candidate &&
          candidate.model &&
          candidate.model.node &&
          String(candidate.model.node.id || "") === explicitId
      );
      if (frame) return buildTreeInfo(node, "peek", frame.model, frame.nodeKey);
      if (detailModel) return buildTreeInfo(node, "detail", detailModel);
      return buildTreeInfo(
        node,
        isPaged() ? currentLayout() : "list",
        null,
        nodeKey(node)
      );
    }
    if (hasExplicitKey) {
      const explicitKey = String(args.nodeKey);
      const node = treeNodeByKey(explicitKey);
      if (!node) return null;
      const detailModel =
        state.detail &&
        state.detail.model &&
        state.detail.model.node &&
        nodeKey(state.detail.model.node) === explicitKey
          ? state.detail.model
          : null;
      const frame = pagedFrames().find(
        (candidate) =>
          candidate &&
          ((candidate.model &&
            candidate.model.node &&
            nodeKey(candidate.model.node) === explicitKey) ||
            (candidate.node && nodeKey(candidate.node) === explicitKey))
      );
      if (frame) {
        const model =
          frame.model && frame.model.node && nodeKey(frame.model.node) === explicitKey
            ? frame.model
            : null;
        return buildTreeInfo(node, "peek", model, explicitKey);
      }
      if (detailModel) return buildTreeInfo(node, "detail", detailModel, explicitKey);
      return buildTreeInfo(
        node,
        isPaged() ? currentLayout() : "list",
        null,
        explicitKey
      );
    }
    if (isPaged() && state.peekOpen && currentPeekFrame()) {
      const frame = currentPeekFrame();
      if (frame.model && frame.model.node) {
        return buildTreeInfo(frame.model.node, "peek", frame.model, frame.nodeKey);
      }
      if (frame.node) return buildTreeInfo(frame.node, "peek", null, frame.nodeKey);
    }
    const route = state.route || {};
    if (
      isPaged() &&
      (route.kind === "detail" || route.kind === "key") &&
      state.detail &&
      state.detail.model &&
      state.detail.model.node
    ) {
      return buildTreeInfo(state.detail.model.node, "detail", state.detail.model);
    }
    const node = selectedNode() || contextNode();
    if (!node) return null;
    return buildTreeInfo(node, isPaged() ? currentLayout() : "list", null, nodeKey(node));
  }

  function treeUnavailableReason(method, info) {
    if (isConflictsRoute()) return "Read-only conflicts view: that action is not available.";
    if (!state.connected) return "Not connected to the local service.";
    if (!isPaged()) {
      return "Subtree delete and duplicate are available on paged task views.";
    }
    const caps = state.capabilities || {};
    if (caps.editing !== true || !vaultEditingAllowed()) return "Vault is read-only.";
    if (!state.retryScope) {
      return "Subtree editing is unavailable: the service did not provide a retry scope.";
    }
    if (!treeMethodEnabled(method)) {
      return `Unsupported: this service does not provide ${method}.`;
    }
    if (state.stale) return "The view is stale; reload before changing the vault.";
    if (titleEditorActive()) return "Finish or cancel the active edit before changing the vault.";
    if (state.historyPending) {
      return "Wait for the active undo/redo step to finish before changing the vault.";
    }
    if (state.treePending) return "A subtree edit is already in progress.";
    if (state.boardPending) return "Wait for the active board move to finish before changing the vault.";
    if (state.structurePending) return "Wait for the active structure edit to finish before changing the vault.";
    if (state.bulkPending) return "Wait for the active bulk action to finish before changing the vault.";
    if (titleSavePending() || fieldSavePending() || composerPending()) {
      return "Wait for the current save before changing the vault.";
    }
    if (state.lifecyclePending) {
      return "Wait for the active status change to finish before changing the vault.";
    }
    if (!info || !info.node) return "Select a task before changing its subtree.";
    if (!info.nodeId) {
      return "This node has no Org ID; subtree edits are unsupported and no changes were written.";
    }
    if (!info.path || !info.revision) return "Cannot find the file revision for this node.";
    return null;
  }

  function treeCommandLabel(kind, count) {
    if (kind === "delete") {
      return count > 1 ? "Delete subtree" : "Delete task";
    }
    return "Duplicate task";
  }

  function setTreePending(pending) {
    state.treePending = pending;
    updatePagedControls();
    syncEngineState();
  }

  async function executeDeleteSubtree(target, config) {
    if (titleEditorActive()) {
      const reason = "Finish or cancel the active edit before changing the vault.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    const info = treeTargetInfo(target, config);
    const method = treeMethodEnabled("node.delete_subtree")
      ? "node.delete_subtree"
      : treeMethodEnabled("node.delete")
        ? "node.delete"
        : "node.delete_subtree";
    const reason = treeUnavailableReason(method, info);
    if (reason) {
      announce(reason);
      return { kind: "disabled", reason };
    }
    setTreePending({ kind: "delete", nodeId: info.nodeId, phase: "preview" });
    clearLifecycleFeedback();
    const params = {
      id: info.nodeId,
      expected_revisions: { [info.path]: info.revision },
    };
    let preview;
    try {
      preview = await rpc("command.preview", { command: method, params });
    } catch (error) {
      state.treePending = null;
      updatePagedControls();
      syncEngineState();
      if (error instanceof RpcFailure) {
        if (error.code === -32003) {
          const message =
            "Delete refused; this file changed. Reload before editing. Nothing was changed.";
          setStale(message);
          setLifecycleFeedback(message, "danger");
          announceAssertive(message);
          return { kind: "stale", error };
        }
        if (error.code === -32601) {
          const message = `Unsupported: this service does not provide ${method}.`;
          setLifecycleFeedback(message, "danger");
          announce(message);
          return { kind: "disabled", reason: message };
        }
        const message = `Delete refused: ${error.message}`;
        setLifecycleFeedback(message, "danger");
        announce(message);
        announceAssertive(message);
        return { kind: "failed", error };
      }
      state.connected = false;
      const detail = error && error.message ? error.message : "network error";
      setStatus(`Disconnected: ${detail}`);
      setStale(
        "Showing the last loaded vault data; it may be stale. Reconnect and reload before editing."
      );
      const message = "We couldn’t confirm the delete preview. Check the file before trying again.";
      setLifecycleFeedback(message, "danger");
      announceAssertive(message);
      return { kind: "failed", error };
    }
    const count = Number(preview && preview.deleted_count) || 1;
    const pending = {
      kind: "delete",
      method,
      nodeId: info.nodeId,
      nodeKey: info.nodeKey,
      path: info.path,
      revision: info.revision,
      title: info.title,
      surface: info.surface,
      target: info,
      params,
      preview: preview || null,
      count,
      risky: Boolean(preview && preview.risky),
      large: Boolean(preview && preview.large),
      requiresConfirmation: Boolean(preview && preview.requires_confirmation),
      deletedTitles: Array.isArray(preview && preview.deleted_titles)
        ? preview.deleted_titles
        : [info.title],
      deletedIds: Array.isArray(preview && preview.deleted_ids) ? preview.deleted_ids : [],
      titlesTruncated: Boolean(preview && preview.titles_truncated),
    };
    state.treePending = null;
    state.deleteConfirm = pending;
    state.modalFocusKey = "delete:cancel";
    if (engine && (!engine.topLayer() || engine.topLayer().kind !== "modal")) {
      engine.openLayer({
        kind: "modal",
        scope: "modal",
        returnTarget: currentReturnTarget(),
        data: { modalKind: "delete-confirm", targetId: info.nodeId },
      });
    }
    renderModal();
    syncBackgroundInert();
    updatePagedControls();
    syncEngineState();
    const warning =
      pending.large
        ? ` Large selection: ${count} nodes.`
        : pending.risky
          ? " Risky selection: this subtree has descendants or internal links."
          : "";
    announce(
      `Delete “${pending.title}” (${count} ${count === 1 ? "node" : "nodes"})?${warning} Review the preview and confirm.`
    );
    return { kind: "confirm-required", targetId: info.nodeId, pending };
  }

  function resolveDeleteConfirm(confirmed) {
    const pending = state.deleteConfirm;
    if (!pending) return undefined;
    state.deleteConfirm = null;
    state.modalFocusKey = null;
    if (modalRoot) modalRoot.replaceChildren();
    if (
      engine &&
      engine.topLayer() &&
      engine.topLayer().kind === "modal" &&
      engine.topLayer().data &&
      engine.topLayer().data.modalKind === "delete-confirm"
    ) {
      engine.closeLayer({ restoreFocus: !confirmed });
    }
    syncBackgroundInert();
    updatePagedControls();
    syncEngineState();
    if (!confirmed) {
      announce("Delete cancelled.");
      focusNodeByKey(pending.nodeKey);
      return { kind: "cancelled" };
    }
    return performDeleteSubtree(pending);
  }

  function treeFeedbackHandler(kind, info, onConfirmed) {
    const label = treeCommandLabel(kind, info.count || 1);
    const done = kind === "delete" ? "Deleted" : "Duplicated";
    const noun = kind === "delete" ? "delete" : "duplicate";
    return (feedback) => {
      if (feedback && feedback.reconciled) return;
      const phase = feedback && feedback.phase;
      if (phase === "pending" || phase === "saving" || phase === "acknowledged") {
        const surface = {
          kind,
          nodeId: info.nodeId,
          phase,
          saving: phase === "saving",
        };
        state.treePending = surface;
        if (phase === "saving") setLifecycleFeedback("Saving…", "info");
        else if (phase === "acknowledged") {
          setLifecycleFeedback(`${label} accepted; refreshing the current vault…`, "info");
        }
        updatePagedControls();
        syncEngineState();
        return;
      }
      setTreePending(null);
      if (phase === "confirmed") {
        if (onConfirmed) onConfirmed(feedback);
        return;
      }
      if (phase === "stale") {
        const message = `${label} refused; this file changed. Reload before editing. Nothing was changed.`;
        setLifecycleFeedback(message, "danger");
        setStale(message);
        setStatus(`Connected — stale ${kind}`);
        announce(message);
        announceAssertive(message);
        syncEngineState();
        return;
      }
      if (phase === "retry-conflict") {
        const message = `${label} refused by a retry conflict; reload before trying again. Nothing was changed.`;
        setLifecycleFeedback(message, "danger");
        setStale(message);
        setStatus("Connected — retry conflict");
        announceAssertive(message);
        syncEngineState();
        return;
      }
      if (phase === "uncertain") {
        const message = `We couldn’t confirm the ${noun}. Check the file before trying again.`;
        setLifecycleFeedback(message, "danger");
        announceAssertive(message);
        if (feedback.error && feedback.error.transport) {
          state.connected = false;
          setStatus("Disconnected: network error");
          setStale(
            `Disconnected during ${noun}; the outcome is uncertain. Reconnect and reload before retrying. ${message}`
          );
        } else {
          setStatus(`Connected — uncertain ${noun}`);
          setStale(
            `${label} outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly. ${message}`
          );
        }
        syncEngineState();
        return;
      }
      if (phase === "refresh-failed") {
        const message = `${done} task, but reloading the vault failed. Reconnect and reload before trying again.`;
        setLifecycleFeedback(message, "danger");
        setStatus(state.connected ? "Connected — reload failed" : "Disconnected: reload failed");
        setStale(message);
        announceAssertive(message);
        syncEngineState();
        return;
      }
      if (phase === "failed") {
        const detail =
          feedback.error && feedback.error.message ? feedback.error.message : "unknown error";
        const message = `${label} refused: ${detail}`;
        setLifecycleFeedback(message, "danger");
        announceAssertive(message);
        if (feedback.error && feedback.error.transport) {
          state.connected = false;
          setStatus(`Disconnected: ${detail}`);
          setStale(
            "Showing the last loaded vault data; it may be stale. Reconnect and reload before editing."
          );
        } else {
          setStatus(`Connected — ${kind} failed`);
        }
        syncEngineState();
      }
    };
  }

  function showTreeUndoToast(title, body, recordedEntryId) {
    if (!recordedEntryId) return;
    showLifecycleToast({
      title,
      body,
      actionLabel: "Undo",
      historyEntryId: recordedEntryId,
    });
  }

  async function refreshAfterTreeDelete(pending) {
    const route = state.route || {};
    state.lastRefreshFailure = null;
    const viewRoute =
      route.kind === "view" ||
      route.kind === "query" ||
      route.kind === "tag" ||
      (route.kind === "my-work" && route.tab !== "activity") ||
      route.kind === "saved-view";
    if (viewRoute) {
      const spec =
        Modules.workspace.routeQuerySpec(route, state.savedViews) ||
        (state.workspace && state.workspace.spec) ||
        null;
      let ok = true;
      if (spec) {
        ok = (await loadViewQuery(spec, { keepSelection: true, reload: true })) && ok;
      }
      if (state.peekOpen && currentPeekFrame()) {
        const frame = currentPeekFrame();
        if (
          frame.identity &&
          frame.identity.id &&
          String(frame.identity.id) === String(pending.nodeId)
        ) {
          closePeek({ restoreFocus: false, closeLayer: false });
        } else {
          const detailOk = await loadPeekDetailFrame(frame, { reload: true });
          if (!detailOk) closePeek({ restoreFocus: false, closeLayer: false });
        }
      }
      if (!ok) throw state.lastRefreshFailure || new Error("refresh failed");
      state.connected = true;
      setStatus("Connected");
      if (!state.stale) setStale(null);
      return state.workspace || true;
    }
    if (route.kind === "detail" || route.kind === "key") {
      const returnView = state.returnView || null;
      const targetUrl = returnView && returnView.url ? returnView.url : "/tasks";
      const selectedId = returnView && returnView.selectedId ? returnView.selectedId : null;
      const beforeIds = entriesFromWorkspace(state.workspace).map((entry) => entry.id);
      const removedId = String(pending.nodeId || selectedId || "");
      state.returnView = null;
      if (selectedId) state.pendingSelectId = selectedId;
      await navigate(targetUrl, { replace: true });
      const entries = visibleEntries();
      const restored = selectedId
        ? entries.find((entry) => entry.id === selectedId)
        : null;
      let entry = restored || null;
      if (!entry) {
        const survivingIds = entries.map((candidate) => candidate.id);
        const neighborId = removedId
          ? Modules.workspace.neighborAfterRemoval(beforeIds, survivingIds, removedId)
          : null;
        entry =
          (neighborId && entries.find((candidate) => candidate.id === neighborId)) ||
          entries[0] ||
          null;
      }
      if (entry) {
        state.selectedKey = entry.key;
        if (editTitle && !titleEditorActive()) editTitle.value = entry.node.title || "";
        refreshSelectionSurface();
        focusNodeByKey(entry.key);
      }
      syncEngineState();
      return state.workspace || true;
    }
    const ok = await reloadCurrentRoute();
    if (ok === false) throw state.lastRefreshFailure || new Error("refresh failed");
    return true;
  }

  async function performDeleteSubtree(pending) {
    const label = treeCommandLabel("delete", pending.count);
    let recordedEntryId = null;
    const params = { ...pending.params };
    const dispatchKey = `node.delete_subtree:${pending.nodeId}`;
    const outcome = await commandDispatcher.dispatch({
      command: pending.method,
      key: dispatchKey,
      targetId: pending.nodeId,
      retryScope: state.retryScope,
      params,
      actorLabel: "browser-preview",
      preview: false,
      onApplied: ({ result }) => {
        const recorded = recordAppliedMutation(
          pending.method,
          {
            ...result,
            files: normalizeFieldResultFiles(result, pending.path, pending.revision),
          },
          {
            targetId: pending.nodeId,
            label,
            delete: true,
            destructive: true,
          }
        );
        if (recorded && recorded.recorded && recorded.entry) recordedEntryId = recorded.entry.id;
      },
      refresh: async () => {
        await refreshAfterTreeDelete(pending);
        return true;
      },
      onState: treeFeedbackHandler("delete", pending, (feedback) => {
        const unchanged = Boolean(feedback.result && feedback.result.changed === false);
        if (unchanged) {
          setLifecycleFeedback("No change; reloaded current vault.", "info");
          announce("No change.");
          return;
        }
        const count = Number(feedback.result && feedback.result.deleted_count) || pending.count;
        const message = `Deleted “${pending.title}”.`;
        setLifecycleFeedback(message, "success");
        announce(message);
        showTreeUndoToast(
          `Deleted “${pending.title}”`,
          count > 1 ? `${count} nodes removed` : "",
          recordedEntryId
        );
      }),
    });
    if (outcome.kind === "blocked") {
      setTreePending(null);
      const message = "We couldn’t confirm the previous delete. Check the file before trying again.";
      setLifecycleFeedback(message, "danger");
      setStale(
        `Delete outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly. ${message}`
      );
      announceAssertive(message);
      return outcome;
    }
    if (outcome.kind === "suppressed") {
      announce("A subtree edit is already in progress.");
      return outcome;
    }
    setTreePending(null);
    return outcome;
  }

  async function executeDuplicateSubtree(target, config) {
    if (titleEditorActive()) {
      const reason = "Finish or cancel the active edit before changing the vault.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    const info = treeTargetInfo(target, config);
    const unavailable = treeUnavailableReason("node.duplicate_subtree", info);
    if (unavailable) {
      announce(unavailable);
      return { kind: "disabled", reason: unavailable };
    }
    const args = (config && config.args) || {};
    const placement =
      typeof args.placement === "string" && args.placement
        ? args.placement
        : "after";
    if (!["after", "before", "last_child"].includes(placement)) {
      const reason = "Duplicate placement must be after, before or last_child.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    const anchorId =
      typeof args.anchorId === "string" && args.anchorId
        ? args.anchorId
        : typeof args.anchor_id === "string" && args.anchor_id
          ? args.anchor_id
          : null;
    const params = {
      id: info.nodeId,
      placement,
      expected_revisions: { [info.path]: info.revision },
    };
    if (anchorId) params.anchor_id = anchorId;
    const label = treeCommandLabel("duplicate", 1);
    let createdId = null;
    let recordedEntryId = null;
    clearLifecycleFeedback();
    const pendingInfo = {
      kind: "duplicate",
      nodeId: info.nodeId,
      nodeKey: info.nodeKey,
      path: info.path,
      revision: info.revision,
      title: info.title,
      count: 1,
    };
    const dispatchKey = `node.duplicate_subtree:${info.nodeId}`;
    const outcome = await commandDispatcher.dispatch({
      command: "node.duplicate_subtree",
      key: dispatchKey,
      fingerprintKey: `${placement}:${anchorId || info.nodeId}`,
      targetId: info.nodeId,
      retryScope: state.retryScope,
      params,
      actorLabel: "browser-preview",
      preview: true,
      onApplied: ({ result, preview }) => {
        createdId =
          (result && result.new_id) ||
          (preview && preview.new_id) ||
          null;
        const recorded = recordAppliedMutation(
          "node.duplicate_subtree",
          {
            ...result,
            files: normalizeFieldResultFiles(result, info.path, info.revision),
          },
          {
            targetId: info.nodeId,
            label,
          }
        );
        if (recorded && recorded.recorded && recorded.entry) recordedEntryId = recorded.entry.id;
      },
      refresh: async () => {
        await refreshAfterTreeDuplicate(pendingInfo, createdId);
        return true;
      },
      onState: treeFeedbackHandler("duplicate", pendingInfo, (feedback) => {
        const unchanged = Boolean(feedback.result && feedback.result.changed === false);
        if (unchanged) {
          setLifecycleFeedback("No change; reloaded current vault.", "info");
          announce("No change.");
          return;
        }
        const newId =
          (feedback.result && feedback.result.new_id) ||
          (feedback.preview && feedback.preview.new_id) ||
          createdId;
        const count = Number(feedback.result && feedback.result.copied_count) || 1;
        const message = `Duplicated “${info.title}”.`;
        setLifecycleFeedback(message, "success");
        announce(message);
        showTreeUndoToast(
          `Duplicated “${info.title}”`,
          `${count} ${count === 1 ? "node" : "nodes"} copied${newId ? ` · ${newId}` : ""}`,
          recordedEntryId
        );
      }),
    });
    if (outcome.kind === "blocked") {
      setTreePending(null);
      const message =
        "We couldn’t confirm the previous duplicate. Check the file before trying again.";
      setLifecycleFeedback(message, "danger");
      setStale(
        `Duplicate outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly. ${message}`
      );
      announceAssertive(message);
      return outcome;
    }
    if (outcome.kind === "suppressed") {
      announce("A duplicate is already in progress.");
      return outcome;
    }
    setTreePending(null);
    return outcome;
  }

  async function refreshAfterTreeDuplicate(pending, createdId) {
    const route = state.route || {};
    state.lastRefreshFailure = null;
    const viewRoute =
      route.kind === "view" ||
      route.kind === "query" ||
      route.kind === "tag" ||
      (route.kind === "my-work" && route.tab !== "activity") ||
      route.kind === "saved-view";
    if (viewRoute) {
      const spec =
        Modules.workspace.routeQuerySpec(route, state.savedViews) ||
        (state.workspace && state.workspace.spec) ||
        null;
      let ok = true;
      if (spec) {
        ok = (await loadViewQuery(spec, { keepSelection: true, reload: true })) && ok;
      }
      if (state.peekOpen && currentPeekFrame()) {
        const detailOk = await loadPeekDetailFrame(currentPeekFrame(), { reload: true });
        if (!detailOk) closePeek({ restoreFocus: false, closeLayer: false });
      }
      if (!ok) throw state.lastRefreshFailure || new Error("refresh failed");
      state.connected = true;
      setStatus("Connected");
      if (!state.stale) setStale(null);
      if (createdId) {
        const selected = restoreSelectionToNodeId(createdId);
        if (!selected) {
          announce("The created copy is outside the current view.");
          if (state.workspace && currentNodes().length === 0) {
            focusActiveOrView();
          } else {
            const node = currentNodes().find((candidate) => itemId(candidate) === pending.nodeId);
            if (node) {
              state.selectedKey = nodeKey(node);
              refreshSelectionSurface();
              focusNodeByKey(state.selectedKey);
            }
          }
        }
      }
      return state.workspace || true;
    }
    if (route.kind === "detail" || route.kind === "key") {
      if (createdId) {
        await navigate(Modules.workspace.idPath(createdId), { replace: true });
        return state.detail || state.workspace || true;
      }
      const ok = await reloadCurrentRoute();
      if (ok === false) throw state.lastRefreshFailure || new Error("refresh failed");
      return true;
    }
    const ok = await reloadCurrentRoute();
    if (ok === false) throw state.lastRefreshFailure || new Error("refresh failed");
    return true;
  }

  function executeCopyTaskText(target, config) {
    if (isConflictsRoute()) {
      announce("Read-only conflicts view: that action is not available.");
      return { kind: "unavailable" };
    }
    const info = treeTargetInfo(target, config);
    if (!info || !info.node) {
      announce("Select a task before copying text.");
      return { kind: "unavailable" };
    }
    const node = info.node;
    const lines = [info.title];
    const meta = [];
    if (node.exp_key) meta.push(String(node.exp_key));
    if (node.keyword) meta.push(String(node.keyword));
    if (info.nodeId) meta.push(info.nodeId);
    if (node.path) meta.push(`${node.path}:${node.line || 0}`);
    if (meta.length > 0) lines.push(meta.join(" · "));
    if (info.nodeId && win && win.location && win.location.origin) {
      lines.push(`${win.location.origin}${Modules.workspace.idPath(info.nodeId)}`);
    }
    const text = lines.join("\n");
    copyText(text, "Task text");
    return { kind: "copied", text };
  }

  function buildDeleteConfirmDialog(registerFocus) {
    const pending = state.deleteConfirm;
    const count = Number(pending.count) || 1;
    const dialog = element("div", "exp-picker exp-confirm-dialog exp-delete-confirm");
    dialog.setAttribute("role", "alertdialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "delete-confirm-title");
    dialog.setAttribute("aria-describedby", "delete-confirm-message");
    dialog.setAttribute("data-width", "620");
    const heading = element(
      "h2",
      "exp-detail-heading",
      count > 1 ? "Delete task and sub-tasks?" : "Delete task?"
    );
    heading.setAttribute("id", "delete-confirm-title");
    dialog.append(heading);
    const message = element(
      "p",
      "exp-field-hint",
      `Delete “${pending.title}” and ${count - 1} descendant${count - 1 === 1 ? "" : "s"} from ${pending.path}? This removes the selected subtree. You can undo until history is evicted.`
    );
    message.setAttribute("id", "delete-confirm-message");
    dialog.append(message);
    const flags = [];
    if (pending.large) flags.push(`Large selection: ${count} nodes.`);
    if (pending.risky) flags.push("Risky selection: descendants or internal id links are affected.");
    if (flags.length > 0) {
      const warning = element("p", "exp-banner exp-banner-warning exp-delete-warning", flags.join(" "));
      warning.setAttribute("role", "status");
      dialog.append(warning);
    }
    const preview = pending.preview;
    const files = preview && Array.isArray(preview.files) ? preview.files : [];
    if (files.length > 0) {
      const previewBox = element("div", "exp-delete-preview");
      previewBox.setAttribute("aria-label", "Exact byte preview");
      for (const file of files) {
        previewBox.append(
          element(
            "p",
            "exp-field-hint exp-delete-preview-path",
            `${file.path} · ${file.changed === false ? "unchanged" : "changed"}`
          )
        );
        const hunks = Array.isArray(file.hunks) ? file.hunks : [];
        for (const hunk of hunks) {
          const hunkBox = element("div", "exp-diff-hunk");
          const before = element("pre", "exp-diff-before", String(hunk.before || ""));
          before.setAttribute("aria-label", "Removed bytes");
          hunkBox.append(before);
          if (hunk.after) {
            const after = element("pre", "exp-diff-after", String(hunk.after));
            after.setAttribute("aria-label", "Added bytes");
            hunkBox.append(after);
          }
          previewBox.append(hunkBox);
        }
      }
      dialog.append(previewBox);
    }
    if (Array.isArray(pending.deletedTitles) && pending.deletedTitles.length > 0) {
      const list = element("ul", "exp-subtask-list exp-delete-list");
      for (const title of pending.deletedTitles) list.append(element("li", "", String(title)));
      if (pending.titlesTruncated || count > pending.deletedTitles.length) {
        list.append(
          element(
            "li",
            "exp-more-label",
            `+${Math.max(0, count - pending.deletedTitles.length)} more`
          )
        );
      }
      dialog.append(list);
    }
    const actions = element("div", "exp-form-actions exp-modal-actions");
    const cancel = registerFocus(
      element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Cancel"),
      "delete:cancel"
    );
    cancel.type = "button";
    cancel.setAttribute("id", "delete-confirm-cancel");
    cancel.addEventListener("click", () => resolveDeleteConfirm(false));
    const accept = registerFocus(
      element(
        "button",
        "exp-btn exp-btn-danger exp-btn-sm",
        count > 1 ? "Delete subtree" : "Delete task"
      ),
      "delete:confirm"
    );
    accept.type = "button";
    accept.setAttribute("id", "delete-confirm-accept");
    accept.addEventListener("click", () => resolveDeleteConfirm(true));
    actions.append(cancel, accept);
    dialog.append(actions);
    return dialog;
  }

  async function executeStructureCommand(commandId, target, config) {
    if (!registry || !Modules.commands) return undefined;
    if (titleEditorActive()) {
      announce("Finish or cancel title editing before changing structure.");
      return { kind: "disabled", reason: "Finish or cancel title editing before changing structure." };
    }
    if (state.structurePending) {
      announce("A structure edit is already in progress.");
      return { kind: "suppressed" };
    }
    if (state.historyPending) {
      const reason = "Wait for the active undo/redo step to finish before changing structure.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    if (state.boardPending || state.treePending || state.lifecyclePending || state.bulkPending) {
      const reason = "Wait for the active edit to finish before changing structure.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    if (titleSavePending() || fieldSavePending()) {
      const reason = "Wait for the current save before changing structure.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    if (composerPending() || composerOpen()) {
      const reason = "Wait for the active capture to finish before changing structure.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    if (state.connected === false) {
      announce("Not connected to the local service.");
      return { kind: "disabled", reason: "Not connected to the local service." };
    }
    if (state.stale) {
      const reason = "The view is stale; reload before changing the vault.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    const node = structureTargetNode(target);
    if (!node) {
      const reason = "Select a task before changing its structure.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    const command = registry.get(commandId);
    const status = command
      ? Modules.commands.commandStatus(command, engine ? engine.getContext() : {})
      : { enabled: false, reason: "This command is not registered." };
    if (!status.enabled) {
      const reason = status.reason || "That structure edit is not available.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    if (!state.retryScope) {
      const reason = "Structure editing is unavailable: the service did not provide a retry scope.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    if (!node.id) {
      const reason =
        "This node has no Org ID; structure edits are unsupported and no changes were written.";
      announce(reason);
      setTitleFeedback("");
      return { kind: "disabled", reason };
    }
    const args = (config && config.args) || {};
    let params = null;
    if (commandId === "node.promote_subtree" || commandId === "node.demote_subtree") {
      params = { id: String(node.id) };
    } else if (commandId === "node.reorder_subtree") {
      let before = typeof args.before === "string" && args.before ? args.before : null;
      let after = typeof args.after === "string" && args.after ? args.after : null;
      if (before && after) {
        const reason = "Choose either before or after for reordering.";
        announce(reason);
        return { kind: "disabled", reason };
      }
      if (!before && !after) {
        const direction = args.direction === "up" ? "up" : args.direction === "down" ? "down" : null;
        if (!direction) {
          openStructurePicker(commandId, node);
          return { kind: "picker" };
        }
        const { nodes, hierarchy } = fileHierarchy(node);
        const sourceKey = nodeKey(node);
        const sourceEntry = hierarchy.get(sourceKey);
        const parentKey = sourceEntry ? sourceEntry.parentKey : null;
        const siblings = nodes.filter((candidate) => {
          const entry = hierarchy.get(nodeKey(candidate));
          return entry && entry.parentKey === parentKey;
        });
        const index = siblings.findIndex((candidate) => nodeKey(candidate) === sourceKey);
        const neighbor = index >= 0 ? siblings[index + (direction === "down" ? 1 : -1)] : null;
        if (!neighbor) {
          const reason =
            direction === "up"
              ? "Already first sibling in this file."
              : "Already last sibling in this file.";
          announce(reason);
          return { kind: "disabled", reason };
        }
        if (!neighbor.id) {
          const reason =
            "The neighboring sibling has no Org ID; reordering is unsupported and no changes were written.";
          announce(reason);
          return { kind: "disabled", reason };
        }
        if (direction === "up") before = String(neighbor.id);
        else after = String(neighbor.id);
      }
      params = {
        id: String(node.id),
        ...(before ? { before } : { after }),
      };
    } else if (commandId === "node.set_parent") {
      const parent = typeof args.parent === "string" && args.parent ? args.parent : null;
      if (!parent) {
        openStructurePicker(commandId, node);
        return { kind: "picker" };
      }
      params = { id: String(node.id), parent };
    } else {
      return undefined;
    }
    const revision = revisionForNode(node, "auto");
    if (!revision) {
      const reason = "Cannot find the file revision for this node.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    params.expected_revisions = { [node.path]: revision };
    const label = structureCommandLabel(commandId);
    const nodeId = String(node.id);
    setTitleFeedback("");
    const finish = () => {
      updatePagedControls();
      updateEditPanel();
      syncEngineState();
    };
    const onState = (feedback) => {
      state.structureFeedback = feedback;
      if (feedback.reconciled) return;
      const phase = feedback.phase;
      if (phase === "pending" || phase === "saving" || phase === "acknowledged") {
        state.structurePending = true;
        if (phase === "acknowledged") setStatus("Connected — saving structure change");
        finish();
        return;
      }
      state.structurePending = false;
      if (phase === "confirmed") {
        const unchanged = Boolean(feedback.result && feedback.result.changed === false);
        const message = unchanged
          ? `No change; ${label.toLowerCase()} was already applied.`
          : `${label} saved.`;
        state.editNotice = message;
        if (state.connected) setStatus("Connected");
        announce(message);
      } else if (phase === "stale") {
        const message = `${label} refused; this file changed. Reload before editing. Nothing was changed.`;
        state.editNotice = message;
        setStale(message);
        setStatus(`Connected — stale ${commandId}`);
        announceAssertive(message);
      } else if (phase === "retry-conflict") {
        const message = `${label} refused by a retry conflict; reload before trying again. Nothing was changed.`;
        state.editNotice = message;
        setStale(message);
        setStatus("Connected — retry conflict");
        announceAssertive(message);
      } else if (phase === "uncertain") {
        const message = "We couldn’t confirm the change. Check the file before trying again.";
        state.editNotice = message;
        if (feedback.error && feedback.error.transport) {
          state.connected = false;
          setStatus("Disconnected: network error");
          setStale(
            `Disconnected during structure edit; the outcome is uncertain. Reconnect and reload before retrying. ${message}`
          );
        } else {
          setStatus("Connected — uncertain change");
          setStale(
            `Structure edit outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly. ${message}`
          );
        }
        announceAssertive(message);
      } else if (phase === "refresh-failed") {
        const message = `${label} completed, but reloading the vault failed. Reload before editing again.`;
        state.editNotice = message;
        setStatus("Connected — reload failed");
        setStale(message);
        announceAssertive(message);
      } else if (phase === "failed") {
        const detail =
          feedback.error && feedback.error.message ? feedback.error.message : "unknown error";
        const message = `${label} refused: ${detail}`;
        state.editNotice = message;
        if (feedback.error && feedback.error.transport) {
          state.connected = false;
          setStatus(`Disconnected: ${detail}`);
          setStale(
            "Showing the last loaded vault data; it may be stale. Reconnect and reload before editing."
          );
        } else {
          setStatus(`Connected — ${commandId} failed`);
        }
        announceAssertive(message);
      }
      finish();
      if (phase !== "pending" && phase !== "saving" && phase !== "acknowledged" && phase !== "confirmed") {
        if (isPaged()) {
          const surface = workflowTargetSurface(node);
          if (surface === "detail" || surface === "peek") {
            restoreWorkflowSurfaceFocus(surface, nodeId);
          }
        }
      }
    };
    const outcome = await commandDispatcher.dispatch({
      command: commandId,
      targetId: nodeId,
      retryScope: state.retryScope,
      params,
      actorLabel: "browser-preview",
      onApplied: ({ result }) => {
        recordAppliedMutation(commandId, result, { targetId: nodeId, label });
      },
      refresh: async () => {
        if (isPaged()) {
          const surface = workflowTargetSurface(node);
          await refreshPagedAfterTitleEdit(surface === "view" ? "row" : surface, nodeId);
          if (surface === "detail") {
            restoreLifecycleFocus({ surface: "detail", nodeId });
          } else if (surface === "peek") {
            restoreLifecycleFocus({ surface: "peek", nodeId });
          } else {
            restoreSelectionToNodeId(nodeId);
          }
          return state.workspace || state.detail || true;
        }
        await refreshSnapshot();
        restoreSelectionToNodeId(nodeId);
        return state.snapshot;
      },
      onState,
    });
    if (outcome.kind === "blocked") {
      state.structurePending = false;
      const message = "We couldn’t confirm the previous change. Check the file before trying again.";
      state.editNotice = message;
      setStale(
        `Structure edit outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly. ${message}`
      );
      announceAssertive(message);
      finish();
      if (isPaged()) {
        const surface = workflowTargetSurface(node);
        if (surface === "detail" || surface === "peek") {
          restoreWorkflowSurfaceFocus(surface, nodeId);
        }
      }
      return outcome;
    }
    if (outcome.kind === "suppressed") {
      state.structurePending = true;
      announce("A structure edit is already in progress.");
      finish();
      return outcome;
    }
    state.structurePending = false;
    finish();
    return outcome;
  }

  function boardColumnLabelFor(section) {
    if (section && section.label !== null && section.label !== undefined) {
      return String(section.label);
    }
    const active = activeViewEntry();
    return active && active.label ? String(active.label) : "Tasks";
  }

  function boardMoveColumns() {
    return currentSections().map((section) => ({
      label: boardColumnLabelFor(section),
      nodes: Array.isArray(section.nodes) ? section.nodes.filter(Boolean) : [],
    }));
  }

  function mergeBoardWorkflowMetadata(files) {
    const vault = vaultIdentity();
    if (state.boardWorkflowVault !== vault) {
      state.boardWorkflowVault = vault;
      state.boardWorkflowFiles = [];
    }
    const byPath = new Map(
      (Array.isArray(state.boardWorkflowFiles) ? state.boardWorkflowFiles : [])
        .filter((file) => file && typeof file.path === "string" && file.path)
        .map((file) => [file.path, file])
    );
    for (const file of Array.isArray(files) ? files : []) {
      if (!file || typeof file.path !== "string" || !file.path) continue;
      const existing = byPath.get(file.path) || { path: file.path };
      const next = { ...existing, ...file };
      for (const key of ["capture_state", "active_states", "terminal_states", "workflow_supported"]) {
        if (!Object.prototype.hasOwnProperty.call(file, key) && Object.prototype.hasOwnProperty.call(existing, key)) {
          next[key] = existing[key];
        }
      }
      byPath.set(file.path, next);
    }
    state.boardWorkflowFiles = Array.from(byPath.values()).sort((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0
    );
    return state.boardWorkflowFiles;
  }

  function boardFiles() {
    const raw = isPaged()
      ? state.workspace && Array.isArray(state.workspace.files)
        ? state.workspace.files
        : []
      : state.snapshot && Array.isArray(state.snapshot.files)
        ? state.snapshot.files
        : [];
    const merged = new Map();
    for (const file of Array.isArray(state.boardWorkflowFiles) ? state.boardWorkflowFiles : []) {
      if (file && file.path) merged.set(file.path, { ...file });
    }
    for (const file of raw) {
      if (!file || !file.path) continue;
      const existing = merged.get(file.path) || { path: file.path };
      const next = { ...existing, ...file };
      for (const key of ["capture_state", "active_states", "terminal_states", "workflow_supported"]) {
        if (!Object.prototype.hasOwnProperty.call(file, key) && Object.prototype.hasOwnProperty.call(existing, key)) {
          next[key] = existing[key];
        }
      }
      merged.set(file.path, next);
    }
    return Array.from(merged.values());
  }

  function boardViewPartial() {
    if (state.filterText && state.filterText.trim()) return true;
    const workspace = state.workspace;
    if (workspace) {
      if (workspace.hasMore) return true;
      if (
        Number.isFinite(Number(workspace.total)) &&
        Number.isFinite(Number(workspace.returned)) &&
        Number(workspace.returned) < Number(workspace.total)
      ) {
        return true;
      }
    }
    return currentSections().some((section) => {
      const total = Number(section.total);
      return Number.isFinite(total) && total > (Array.isArray(section.nodes) ? section.nodes.length : 0);
    });
  }

  function boardOrderingInfo() {
    const display = state.display || Modules.workspace.defaultDisplay();
    const explicit = display.sort || (state.workspace && state.workspace.spec && state.workspace.spec.sort) || null;
    if (!explicit) return { nonManual: false, label: null };
    const entry = (Modules.workspace.DISPLAY_SORT_OPTIONS || []).find((option) => option.value === explicit);
    return { nonManual: true, label: entry ? entry.label : String(explicit) };
  }

  function boardRevisionForPath(path) {
    const target = String(path || "");
    if (!target) return null;
    const files = boardFiles();
    const file = Array.isArray(files) ? files.find((entry) => entry && entry.path === target) : null;
    if (file && file.revision) return String(file.revision);
    return currentRevisionForPath(target);
  }

  function boardPlanFor(node, options) {
    const config = options || {};
    const ordering = boardOrderingInfo();
    const columns = boardMoveColumns();
    return Modules.workspace.boardMovePlan({
      node,
      columns,
      destinationLabel: config.destinationLabel,
      sourceColumnLabel: config.sourceColumnLabel,
      insertionIndex: config.insertionIndex,
      explicitState: config.explicitState,
      files: boardFiles(),
      viewNodes: currentNodes(),
      filtered: Boolean(state.filterText && state.filterText.trim()),
      partial: boardViewPartial(),
      orderingNonManual: ordering.nonManual,
      orderingLabel: ordering.label,
      revisionForPath: boardRevisionForPath,
    });
  }

  function boardTargetNode(target) {
    if (target && typeof target.nodeKey === "string" && target.nodeKey) {
      const found = currentNodes().find((node) => nodeKey(node) === target.nodeKey);
      if (found) return found;
    }
    if (target && typeof target.node === "object" && target.node) return target.node;
    const activeId =
      (target && target.activeId) ||
      (target && Array.isArray(target.ids) && target.ids.length > 0 ? target.ids[0] : null) ||
      "";
    if (activeId) {
      const found = currentNodes().find((node) => itemId(node) === String(activeId));
      if (found) return found;
    }
    return selectedNode();
  }

  function boardMethodUnavailableReason(method, node) {
    if (isConflictsRoute()) return "Read-only conflicts view: board moves are not available.";
    if (!state.connected) return "Not connected to the local service.";
    if (isPaged()) {
      const caps = state.capabilities || {};
      if (caps.editing !== true) return "Vault is read-only.";
    } else if (!(state.snapshot && state.snapshot.editing)) {
      return "Vault is read-only.";
    }
    if (!boardEditingEnabled()) {
      return "Board moves are not available from this service yet.";
    }
    if (!state.retryScope) {
      return "Board moves are unavailable: the service did not provide a retry scope.";
    }
    if (state.stale) return "The view is stale; reload before moving cards.";
    if (state.boardPending) return "A board move is already in progress.";
    if (titleEditorActive()) return "Finish or cancel title editing before moving cards.";
    if (state.structurePending) return "Wait for the current structure edit to finish before moving cards.";
    if (state.treePending) return "Wait for the current subtree edit to finish before moving cards.";
    if (state.lifecyclePending) return "Wait for the active status change to finish before moving cards.";
    if (state.bulkPending) return "Wait for the active bulk action to finish before moving cards.";
    if (state.historyPending) return "Wait for the active undo/redo step to finish before moving cards.";
    if (!node) return "Select a card before moving it.";
    if (!node.id || !String(node.id).trim()) {
      return "This card has no Org ID; board moves are unsupported and no changes were written.";
    }
    if (state.selectedKeys.length > 1) {
      return "Board moves support one card at a time; select one card.";
    }
    if (method && !boardMethodEnabled(method)) {
      if (method === "node.set_workflow_state") {
        return "Status changes are not available from this service yet.";
      }
      if (method === "node.set_rank") {
        return "Rank changes are not available from this service yet.";
      }
      return "This board move is not available from this service yet.";
    }
    return null;
  }

  function boardDragReady(node) {
    if (!node || currentLayout() !== "board") return false;
    if (state.drag || state.dragPending) return false;
    if (state.boardPending || state.structurePending || state.historyPending) return false;
    return !boardMethodUnavailableReason(null, node);
  }

  function clearBoardPendingDom() {
    const tracked = state.boardPendingElements || [];
    for (const entry of tracked) {
      if (entry.root && typeof entry.root.setAttribute === "function") {
        entry.root.setAttribute("data-pending", "false");
        entry.root.setAttribute("aria-busy", "false");
      }
      if (entry.card && typeof entry.card.setAttribute === "function") {
        entry.card.setAttribute("data-pending", "false");
        entry.card.setAttribute("aria-busy", "false");
      }
      if (entry.label) detachDomNode(entry.parent || entry.root, entry.label);
    }
    state.boardPendingElements = [];
  }

  function syncBoardPendingDom() {
    clearBoardPendingDom();
    const pending = state.boardPending;
    if (!pending || currentLayout() !== "board") return;
    const node = currentNodes().find(
      (candidate) => candidate && candidate.id && String(candidate.id) === String(pending.nodeId || "")
    );
    if (!node) return;
    const card = state.nodeButtons.get(nodeKey(node));
    if (!card) return;
    const root = card.parentNode || card;
    root.setAttribute("data-pending", "true");
    root.setAttribute("aria-busy", "true");
    card.setAttribute("data-pending", "true");
    card.setAttribute("aria-busy", "true");
    const label = element(
      "span",
      "exp-lifecycle-pending exp-board-move-pending",
      pending.saving ? "Saving…" : "Moving…"
    );
    label.setAttribute("role", "status");
    label.setAttribute("aria-live", "polite");
    label.setAttribute("data-board-move-pending-id", String(pending.nodeId || ""));
    root.append(label);
    state.boardPendingElements.push({ root, card, parent: root, label });
  }

  function updateBoardPendingDom() {
    syncBoardPendingDom();
    syncEngineState();
  }

  function openBoardPicker(commandId, node, heading, options, returnTarget) {
    if (!modalRoot || !node) return null;
    if (!Array.isArray(options) || options.length === 0) {
      announce("No board move options are available for this card.");
      return null;
    }
    const resolvedReturnTarget = returnTarget || currentReturnTarget();
    state.structurePicker = {
      kind: "board",
      commandId,
      nodeId: String(node.id || ""),
      nodeKey: nodeKey(node),
      title: node.title || "(untitled)",
      heading,
      options,
      returnTarget: resolvedReturnTarget,
    };
    if (engine && (!engine.topLayer() || engine.topLayer().kind !== "modal")) {
      engine.openLayer({
        kind: "modal",
        scope: "modal",
        returnTarget: resolvedReturnTarget,
        data: { modalKind: "board-move" },
      });
    }
    renderModal();
    syncBackgroundInert();
    const first = findElementByFocusKey(modalRoot, "structure:option-0");
    if (first && typeof first.focus === "function") first.focus();
    return state.structurePicker;
  }

  function boardStateContext(node) {
    const info = Modules.workspace.boardStateOptions(node, boardFiles(), currentNodes());
    if (!info.ok) return info;
    const columns = boardMoveColumns();
    const categoryBoard = Modules.workspace.isStandardCategoryBoard(columns);
    return { ...info, columns, categoryBoard };
  }

  function executeBoardStateChoice(node, chosenState) {
    if (!node || !chosenState) {
      return { kind: "disabled", reason: "Choose a status before moving the card." };
    }
    if (state.selectedKeys.length > 1) {
      const message = "Board moves support one card at a time; select one card.";
      announce(message);
      return { kind: "disabled", reason: message };
    }
    if (String(chosenState) === String(node.keyword || "")) {
      announce(`Already in ${chosenState}.`);
      return { kind: "noop", reason: `Already in ${chosenState}.` };
    }
    const context = boardStateContext(node);
    if (!context.ok) {
      announce(context.reason);
      return { kind: "disabled", reason: context.reason };
    }
    let destinationLabel;
    if (context.categoryBoard) {
      destinationLabel = Modules.workspace.categoryForState(
        chosenState,
        context.workflow || {}
      );
      if (!context.columns.some((column) => column.label === destinationLabel)) {
        const reason = `No ${destinationLabel} column is visible in this board.`;
        announce(reason);
        return { kind: "disabled", reason };
      }
    } else {
      destinationLabel = String(chosenState);
      if (!context.columns.some((column) => column.label === destinationLabel)) {
        const reason = `No ${destinationLabel} column is visible in this board.`;
        announce(reason);
        return { kind: "disabled", reason };
      }
    }
    const sourceColumn = context.columns.find((column) =>
      column.nodes.some((candidate) => nodeKey(candidate) === nodeKey(node))
    );
    let insertionIndex;
    if (sourceColumn && sourceColumn.label === destinationLabel) {
      const sourceIndex = sourceColumn.nodes.findIndex(
        (candidate) => nodeKey(candidate) === nodeKey(node)
      );
      insertionIndex = Math.max(0, sourceIndex);
    } else {
      const destination = context.columns.find((column) => column.label === destinationLabel);
      insertionIndex = destination ? destination.nodes.length : 0;
    }
    const plan = boardPlanFor(node, {
      destinationLabel,
      sourceColumnLabel: sourceColumn ? sourceColumn.label : null,
      explicitState: String(chosenState),
      insertionIndex,
    });
    return executeBoardMovePlan(plan, { source: "key" });
  }

  function executeBoardStateCommand(target, config) {
    if (currentLayout() !== "board") {
      const reason = "Status changes are available from the Board layout.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    const node = boardTargetNode(target);
    const args = (config && config.args) || {};
    const reason = boardMethodUnavailableReason("node.set_workflow_state", node);
    if (reason) {
      announce(reason);
      return { kind: "disabled", reason };
    }
    if (typeof args.state === "string" && args.state) {
      return executeBoardStateChoice(node, args.state);
    }
    const context = boardStateContext(node);
    if (!context.ok) {
      announce(context.reason);
      return { kind: "disabled", reason: context.reason };
    }
    const heading = `Move “${node.title || "(untitled)"}” to status`;
    const options = context.states.map((state) => ({
      id: state,
      label: state === node.keyword ? `${state} (current)` : state,
      args: { state },
    }));
    return openBoardPicker("node.set_workflow_state", node, heading, options);
  }

  function executeBoardRankCommand(target, config) {
    if (currentLayout() !== "board") {
      const reason = "Rank changes are available from the Board layout.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    const node = boardTargetNode(target);
    const args = (config && config.args) || {};
    const reason = boardMethodUnavailableReason("node.set_rank", node);
    if (reason) {
      announce(reason);
      return { kind: "disabled", reason };
    }
    if (state.selectedKeys.length > 1) {
      const message = "Reorder is disabled for multi-selection; select one card.";
      announce(message);
      return { kind: "disabled", reason: message };
    }
    const columns = boardMoveColumns();
    const sourceColumn = columns.find((column) =>
      column.nodes.some((candidate) => nodeKey(candidate) === nodeKey(node))
    );
    if (!sourceColumn) {
      const message = "This card is not in a visible board column.";
      announce(message);
      return { kind: "disabled", reason: message };
    }
    const sourceIndex = sourceColumn.nodes.findIndex(
      (candidate) => nodeKey(candidate) === nodeKey(node)
    );
    const remaining = sourceColumn.nodes.filter(
      (candidate) => nodeKey(candidate) !== nodeKey(node)
    );
    const direction = args.direction === "up" ? -1 : args.direction === "down" ? 1 : 0;
    if (direction === 0 && args.placement !== "top" && args.placement !== "bottom") {
      const title = node.title || "(untitled)";
      const options = [
        {
          id: "top",
          label: `Move to top of ${sourceColumn.label}`,
          args: { placement: "top" },
        },
        {
          id: "bottom",
          label: `Move to bottom of ${sourceColumn.label}`,
          args: { placement: "bottom" },
        },
      ];
      return openBoardPicker(
        "node.set_rank",
        node,
        `Reorder “${title}” in ${sourceColumn.label}`,
        options
      );
    }
    let insertionIndex;
    if (args.placement === "top") insertionIndex = 0;
    else if (args.placement === "bottom") insertionIndex = remaining.length;
    else {
      const targetIndex = sourceIndex + direction;
      if (targetIndex < 0 || targetIndex >= sourceColumn.nodes.length) {
        const message =
          direction < 0
            ? "Already first in this column."
            : "Already last in this column.";
        announce(message);
        return { kind: "disabled", reason: message };
      }
      insertionIndex = targetIndex;
    }
    if (insertionIndex < 0) insertionIndex = 0;
    if (insertionIndex > remaining.length) insertionIndex = remaining.length;
    const plan = boardPlanFor(node, {
      destinationLabel: sourceColumn.label,
      sourceColumnLabel: sourceColumn.label,
      insertionIndex,
    });
    return executeBoardMovePlan(plan, { source: "key" });
  }

  function executeBoardColumnMove(delta, target, config) {
    if (currentLayout() !== "board") {
      const reason = "Board column moves are available from the Board layout.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    const node = boardTargetNode(target);
    const reason = boardMethodUnavailableReason("node.set_workflow_state", node);
    if (reason) {
      announce(reason);
      return { kind: "disabled", reason };
    }
    if (state.selectedKeys.length > 1) {
      const message = "Board moves support one card at a time; select one card.";
      announce(message);
      return { kind: "disabled", reason: message };
    }
    const columns = boardMoveColumns();
    const sourceIndex = columns.findIndex((column) =>
      column.nodes.some((candidate) => nodeKey(candidate) === nodeKey(node))
    );
    if (sourceIndex < 0) {
      const message = "This card is not in a visible board column.";
      announce(message);
      return { kind: "disabled", reason: message };
    }
    const destinationIndex = sourceIndex + (delta < 0 ? -1 : 1);
    if (destinationIndex < 0 || destinationIndex >= columns.length) {
      const message = delta < 0 ? "No column to the left." : "No column to the right.";
      announce(message);
      return { kind: "disabled", reason: message };
    }
    const sourceColumn = columns[sourceIndex];
    const destination = columns[destinationIndex];
    const insertionIndex = destination.nodes.length;
    const plan = boardPlanFor(node, {
      destinationLabel: destination.label,
      sourceColumnLabel: sourceColumn.label,
      insertionIndex,
    });
    return executeBoardMovePlan(plan, { source: "key" });
  }

  function boardHistoryFiles(result, preview) {
    if (result && Array.isArray(result.files) && result.files.length > 0) {
      return result.files;
    }
    const byPath = new Map();
    const addFile = (file) => {
      if (!file || typeof file.path !== "string" || !file.path) return;
      const existing = byPath.get(file.path);
      const before =
        file.before_revision !== undefined
          ? String(file.before_revision)
          : file.revision !== undefined
            ? String(file.revision)
            : "";
      const after =
        file.after_revision !== undefined
          ? String(file.after_revision)
          : file.revision !== undefined
            ? String(file.revision)
            : "";
      if (!existing) {
        byPath.set(file.path, {
          path: file.path,
          before_revision: before,
          after_revision: after,
          changed: file.changed !== false,
        });
        return;
      }
      if (after) existing.after_revision = after;
      if (before && !existing.before_revision) existing.before_revision = before;
      if (file.changed !== false) existing.changed = true;
    };
    if (result && Array.isArray(result.results)) {
      for (const item of result.results) {
        const itemResult = item && item.result;
        if (itemResult && Array.isArray(itemResult.files)) {
          for (const file of itemResult.files) addFile(file);
        }
      }
    }
    if (byPath.size === 0 && preview) {
      if (Array.isArray(preview.files)) {
        for (const file of preview.files) addFile(file);
      }
      if (Array.isArray(preview.previews)) {
        for (const entry of preview.previews) {
          if (entry && entry.preview && Array.isArray(entry.preview.files)) {
            for (const file of entry.preview.files) addFile(file);
          }
        }
      }
    }
    return Array.from(byPath.values());
  }

  function boardBatchFailure(result) {
    if (!result || !Array.isArray(result.results)) return null;
    for (const item of result.results) {
      if (item && item.status === "rejected" && item.error) return item.error;
    }
    return null;
  }

  async function refreshBoardAfterMove(nodeId, plan) {
    const beforeColumns = boardMoveColumns();
    const sourceColumn = beforeColumns.find((column) =>
      column.nodes.some((candidate) => String(candidate.id || "") === String(nodeId))
    );
    const beforeGroupIds = sourceColumn
      ? sourceColumn.nodes.map((candidate) => String(candidate.id || nodeKey(candidate)))
      : [];
    if (isPaged()) {
      state.boardMoveRefreshSilent = true;
      try {
        await refreshPagedAfterTitleEdit("row", nodeId);
      } finally {
        state.boardMoveRefreshSilent = false;
      }
      const target = currentNodes().find(
        (candidate) => candidate && candidate.id && String(candidate.id) === String(nodeId)
      );
      if (target) {
        restoreSelectionToNodeId(nodeId);
        if (!focusNodeByKey(nodeKey(target))) focusActiveOrView();
        syncEngineState();
        return { ok: true, movedOut: false };
      }
      const entries = entriesFromWorkspace(state.workspace);
      const afterIds = entries.map((entry) => entry.id);
      const neighborId = Modules.workspace.neighborAfterRemoval(beforeGroupIds, afterIds, String(nodeId));
      const neighbor = neighborId ? entries.find((entry) => entry.id === neighborId) : null;
      state.selectedKey = neighbor ? neighbor.key : entries.length > 0 ? entries[0].key : null;
      refreshPagedSelectionDom();
      updatePagedControls();
      if (state.selectedKey && focusNodeByKey(state.selectedKey)) {
        // Focus moved to the surviving neighbor.
      } else {
        focusActiveOrView();
      }
      syncEngineState();
      return { ok: true, movedOut: true };
    }
    await refreshSnapshot();
    const target = currentNodes().find(
      (candidate) => candidate && candidate.id && String(candidate.id) === String(nodeId)
    );
    if (target) {
      state.selectedKey = nodeKey(target);
      refreshSelectionSurface();
      if (!focusNodeByKey(state.selectedKey)) focusActiveOrView();
      syncEngineState();
      return { ok: true, movedOut: false };
    }
    const entries = visibleEntries();
    const afterIds = entries.map((entry) => entry.id);
    const neighborId = Modules.workspace.neighborAfterRemoval(beforeGroupIds, afterIds, String(nodeId));
    const neighbor = neighborId ? entries.find((entry) => entry.id === neighborId) : null;
    state.selectedKey = neighbor ? neighbor.key : entries.length > 0 ? entries[0].key : null;
    refreshSelectionSurface();
    if (state.selectedKey && focusNodeByKey(state.selectedKey)) {
      // Focus moved to the surviving neighbor.
    } else {
      focusActiveOrView();
    }
    syncEngineState();
    return { ok: true, movedOut: true };
  }

  async function executeBoardMovePlan(plan, options) {
    if (!plan) {
      const reason = "Select a card before moving it.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    if (plan.kind === "noop") {
      announce(plan.reason || "No change; the card stays in place.");
      return plan;
    }
    if (plan.kind === "disabled") {
      const reason = plan.reason || "That board move is not available.";
      state.editNotice = reason;
      announce(reason);
      return plan;
    }
    if (state.boardPending) {
      announce("A board move is already in progress.");
      return { kind: "suppressed" };
    }
    if (state.selectedKeys.length > 1) {
      const message = "Board moves support one card at a time; select one card.";
      state.editNotice = message;
      announce(message);
      return { kind: "disabled", reason: message };
    }
    const node = plan.node;
    const nodeId = String(node.id);
    for (const command of plan.commands) {
      const reason = boardMethodUnavailableReason(command.method, node);
      if (reason) {
        state.editNotice = reason;
        announce(reason);
        return { kind: "disabled", reason };
      }
    }
    const label = plan.stateChanged ? "Move task" : "Reorder task";
    const dispatchKey = `board:${nodeId}`;
    const pendingRef = {
      nodeId,
      key: dispatchKey,
      label,
      plan,
      saving: false,
      movedOut: false,
    };
    state.boardPending = pendingRef;
    updateBoardPendingDom();
    clearLifecycleFeedback();
    dismissLifecycleToast();
    state.editNotice = "";
    const finish = () => {
      updatePagedControls();
      updateEditPanel();
      syncEngineState();
    };
    const settlePending = () => {
      if (state.boardPending === pendingRef) state.boardPending = null;
      syncBoardPendingDom();
    };
    const onState = Modules.dispatcher.createCommandFeedbackHandler(commandFeedbackReporter, {
      politeAnnouncements: ["stale", "retry-conflict", "uncertain", "failed"],
      staleMessage:
        "Move refused; this file changed. Reload before editing. Nothing was changed.",
      staleStatus: "Connected — stale board move",
      retryConflictMessage:
        "Move refused by a retry conflict; reload before trying again. Nothing was changed.",
      retryConflictStatus: "Connected — retry conflict",
      uncertainMessage: "We couldn’t confirm the move. Check the file before trying again.",
      uncertainStatus: "Connected — uncertain move",
      activity: "board move",
      subject: "Board move",
      refreshFailedMessage:
        "Move completed, but reloading the vault failed. Reconnect and reload before trying again.",
      failedMessage: (feedback, shared) => `${label} refused: ${shared.detail}`,
      failedStatus: () => `Connected — ${label.toLowerCase()} failed`,
      onPending: (feedback, phase) => {
        state.boardPending = pendingRef;
        pendingRef.saving = phase === "saving";
        updateBoardPendingDom();
      },
      onAcknowledged: () => {
        state.boardPending = pendingRef;
        pendingRef.saving = false;
        setLifecycleFeedback(`${label} accepted; refreshing the current vault…`, "info");
        setStatus("Connected — saving board move");
        updateBoardPendingDom();
      },
      onConfirmed: (feedback) => {
        state.boardPending = null;
        syncBoardPendingDom();
        const result = feedback.result || {};
        const failure = boardBatchFailure(result);
        if (failure) {
          if (failure.code === -32003) {
            const message =
              "Move refused; this file changed. Reload before editing. Nothing was changed.";
            state.editNotice = message;
            setLifecycleFeedback(message, "danger");
            setStale(message);
            setStatus("Connected — stale board move");
            announce(message);
            announceAssertive(message);
          } else {
            const detail = failure.message || "unknown error";
            const message = `${label} refused: ${detail}`;
            state.editNotice = message;
            setLifecycleFeedback(message, "danger");
            if (state.connected) setStatus(`Connected — ${label.toLowerCase()} failed`);
            announce(message);
            announceAssertive(message);
          }
          finish();
          return;
        }
        if (result.changed === false) {
          const message = "No change; the card stayed in place.";
          state.editNotice = message;
          setLifecycleFeedback(message, "info");
          announce(message);
          finish();
          return;
        }
        const baseMessage = plan.stateChanged
          ? `Moved “${plan.title}” to ${plan.destinationColumnLabel}.`
          : `Reordered “${plan.title}” in ${plan.destinationColumnLabel}.`;
        const message = pendingRef.movedOut
          ? `${baseMessage} Moved out of this view.`
          : baseMessage;
        state.editNotice = message;
        setLifecycleFeedback(message, "success");
        if (state.connected) setStatus("Connected");
        announce(message);
        const topUndo = historyStore ? historyStore.peekUndo() : null;
        showLifecycleToast({
          title: plan.stateChanged ? `Moved “${plan.title}”` : `Reordered “${plan.title}”`,
          body: plan.stateChanged
            ? `State → ${plan.targetState}`
            : plan.rank
              ? `Rank ${plan.rank}`
              : plan.normalized
                ? "Ranks recomputed"
                : "",
          actionLabel: "Undo",
          historyEntryId: topUndo ? topUndo.id : null,
        });
        finish();
      },
      beforeFailure: (_phase, _feedback, shared) => {
        state.boardPending = null;
        syncBoardPendingDom();
        state.editNotice = shared.message;
        setLifecycleFeedback(shared.message, "danger");
      },
      afterFailure: () => {
        finish();
      },
    });
    const intent = {
      command: plan.commands[0].method,
      params: plan.commands[0].params,
      key: dispatchKey,
      targetId: nodeId,
      retryScope: state.retryScope,
      actorLabel: "browser-preview",
      onApplied: ({ result, preview }) => {
        const files = boardHistoryFiles(result, preview);
        recordAppliedMutation(plan.commands[0].method, { ...result, files }, { targetId: nodeId, label });
      },
      refresh: async () => {
        const info = await refreshBoardAfterMove(nodeId, plan);
        if (info && info.movedOut) pendingRef.movedOut = true;
        if (!info || info.ok === false) throw new Error("refresh failed");
        return isPaged() ? state.workspace || true : state.snapshot || true;
      },
      onState,
    };
    if (plan.commands.length > 1) {
      intent.command = "batch.apply";
      intent.params = {
        items: plan.commands.map((command) => ({
          method: command.method,
          params: command.params,
        })),
      };
      intent.previewRequest = async ({ rpc: call }) => {
        const previews = [];
        for (const command of plan.commands) {
          const response = await call("command.preview", {
            command: command.method,
            params: command.params,
          });
          previews.push({ method: command.method, preview: response });
        }
        const changed = previews.some((entry) => !entry.preview || entry.preview.changed !== false);
        const files = [];
        for (const entry of previews) {
          if (entry.preview && Array.isArray(entry.preview.files)) {
            files.push(...entry.preview.files);
          }
        }
        return { changed, previews, files };
      };
    }
    let outcome;
    try {
      outcome = await commandDispatcher.dispatch(intent);
    } finally {
      if (state.boardPending === pendingRef && !commandDispatcher.isPending(dispatchKey)) {
        settlePending();
        finish();
      }
    }
    if (outcome.kind === "blocked") {
      state.boardPending = null;
      syncBoardPendingDom();
      const message = "We couldn’t confirm the previous move. Check the file before trying again.";
      state.editNotice = message;
      setLifecycleFeedback(message, "danger");
      setStale(
        `Board move outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly. ${message}`
      );
      announceAssertive(message);
      finish();
      return outcome;
    }
    if (outcome.kind === "suppressed") {
      if (commandDispatcher.isPending(dispatchKey)) state.boardPending = pendingRef;
      else state.boardPending = null;
      syncBoardPendingDom();
      announce("A board move is already in progress.");
      finish();
      return outcome;
    }
    state.boardPending = null;
    syncBoardPendingDom();
    finish();
    return outcome;
  }

  function focusGroupHeader(label) {
    if (!view) return false;
    const header = findDescendant(
      view,
      (node) =>
        node &&
        typeof node.getAttribute === "function" &&
        node.getAttribute("data-group") === String(label) &&
        node.classList &&
        node.classList.contains("exp-group-header-title")
    );
    if (header && typeof header.focus === "function") {
      header.focus();
      return true;
    }
    return false;
  }

  function rerenderAfterFold() {
    if (isPaged()) {
      renderPagedView();
      renderPagedFilterBar();
      updatePagedControls();
    } else {
      renderView();
      updateEditPanel();
    }
    syncEngineState();
  }

  function foldTargetNode(target, args) {
    const keyArg = (args && typeof args.nodeKey === "string" && args.nodeKey) || (target && target.nodeKey) || "";
    if (keyArg) {
      const found = currentNodes().find((node) => nodeKey(node) === keyArg);
      if (found) return found;
    }
    const activeId =
      (target && target.activeId) ||
      (target && Array.isArray(target.ids) && target.ids.length > 0 ? target.ids[0] : null) ||
      "";
    if (activeId) {
      const found = currentNodes().find((node) => itemId(node) === String(activeId));
      if (found) return found;
    }
    return selectedNode();
  }

  function executeFoldToggle(config, target) {
    const args = (config && config.args) || {};
    if (currentLayout() === "board") {
      const reason = "Folding is not available on the board layout.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    if (args.group !== undefined && args.group !== null) {
      const label = String(args.group);
      const key = Modules.workspace.groupCollapseKey(label);
      const was = Modules.workspace.isCollapsed(state.display, key);
      state.display = Modules.workspace.toggleCollapsed(state.display, key);
      persistDisplayOverride();
      rerenderAfterFold();
      if (!focusGroupHeader(label)) focusActiveOrView();
      announce(`${was ? "Expanded" : "Collapsed"} group ${label}.`);
      return { folded: was ? "expanded" : "group" };
    }
    const node = foldTargetNode(target, args);
    if (!node) {
      announce("Select a task branch to fold.");
      return { kind: "disabled", reason: "Select a task branch to fold." };
    }
    const { hierarchy } = fileHierarchy(node);
    const entry = hierarchy.get(nodeKey(node));
    if (entry && entry.children.length > 0) {
      const key = Modules.workspace.nodeCollapseKey(node);
      const was = Modules.workspace.isCollapsed(state.display, key);
      state.display = Modules.workspace.toggleCollapsed(state.display, key);
      persistDisplayOverride();
      rerenderAfterFold();
      if (!focusNodeByKey(nodeKey(node))) focusActiveOrView();
      announce(`${was ? "Expanded" : "Collapsed"} ${node.title || "task"} branch.`);
      return { folded: was ? "expanded" : "node" };
    }
    if (currentLayout() !== "board") {
      const section = currentSections().find((candidate) =>
        (candidate.nodes || []).some((item) => nodeKey(item) === nodeKey(node))
      );
      if (
        section &&
        section.label !== null &&
        section.label !== undefined &&
        Array.isArray(section.nodes) &&
        section.nodes.length > 0
      ) {
        const label = String(section.label);
        const key = Modules.workspace.groupCollapseKey(label);
        const was = Modules.workspace.isCollapsed(state.display, key);
        state.display = Modules.workspace.toggleCollapsed(state.display, key);
        persistDisplayOverride();
        rerenderAfterFold();
        if (!focusGroupHeader(label)) focusActiveOrView();
        announce(`${was ? "Expanded" : "Collapsed"} group ${label}.`);
        return { folded: was ? "expanded" : "group" };
      }
    }
    announce("No sub-task branch to fold.");
    return { kind: "disabled", reason: "No sub-task branch to fold." };
  }

  function structureDragReady(node) {
    if (!node || !node.id) return false;
    if (titleEditorActive() || state.structurePending || state.historyPending) return false;
    if (!state.connected || state.stale) return false;
    return (
      structureMethodEnabled("node.reorder_subtree") ||
      structureMethodEnabled("node.set_parent")
    );
  }

  function attachNodeDrag(visual, node, options) {
    if (!visual || typeof visual.addEventListener !== "function") return;
    const config = options || {};
    const handle = config.handle || visual;
    if (!handle || typeof handle.addEventListener !== "function") return;
    if (typeof visual.setAttribute === "function") {
      visual.setAttribute("data-drag-node-key", nodeKey(node));
    }
    handle.addEventListener("pointerdown", (event) => {
      if (!event || (typeof event.button === "number" && event.button !== 0)) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (!structureDragReady(node) || state.structurePending) return;
      if (state.dragPending || state.drag) return;
      const session = {
        node,
        visual,
        handle,
        startX: Number(event.clientX) || 0,
        startY: Number(event.clientY) || 0,
        active: false,
        pointerId: event.pointerId,
        targetNode: null,
        targetVisual: null,
        targetKey: null,
        plan: null,
        lastAnnouncement: "",
        cleanup: null,
      };
      const onMove = (moveEvent) => handleDragMove(session, moveEvent);
      const onUp = (upEvent) => {
        teardownDragListeners(session);
        if (session.active) finishDrag(session, upEvent);
      };
      const onCancel = () => {
        teardownDragListeners(session);
        if (session.active) {
          cancelDrag({ announce: true });
        } else if (state.dragPending === session) {
          state.dragPending = null;
        }
      };
      session.cleanup = () => {
        if (typeof doc.removeEventListener === "function") {
          doc.removeEventListener("pointermove", onMove);
          doc.removeEventListener("pointerup", onUp);
          doc.removeEventListener("pointercancel", onCancel);
        }
        if (state.dragPending === session) state.dragPending = null;
        if (typeof handle.releasePointerCapture === "function" && event.pointerId !== undefined) {
          try {
            handle.releasePointerCapture(event.pointerId);
          } catch (error) {
            // Pointer capture is best effort in minimal DOM hosts.
          }
        }
      };
      state.dragPending = session;
      if (typeof doc.addEventListener === "function") {
        doc.addEventListener("pointermove", onMove);
        doc.addEventListener("pointerup", onUp);
        doc.addEventListener("pointercancel", onCancel);
      }
      if (typeof handle.setPointerCapture === "function" && event.pointerId !== undefined) {
        try {
          handle.setPointerCapture(event.pointerId);
        } catch (error) {
          // Pointer capture is best effort in minimal DOM hosts.
        }
      }
      if (typeof event.preventDefault === "function" && config.kind === "card") {
        // Do not prevent the card click before a drag threshold is crossed.
      }
    });
  }

  function boardCardWrapperFor(node) {
    const card = state.nodeButtons.get(nodeKey(node));
    if (!card) return null;
    const parent = card.parentNode;
    if (parent && parent.classList && parent.classList.contains("exp-card-wrap")) {
      return parent;
    }
    return card;
  }

  function boardColumnAncestorForDrag(element) {
    let current = element;
    let cardElement = null;
    let columnElement = null;
    let guard = 0;
    while (current && guard < 40) {
      if (typeof current.getAttribute === "function") {
        if (!cardElement && current.getAttribute("data-drag-node-key")) {
          cardElement = current;
        }
        if (current.getAttribute("data-board-column") !== null) {
          columnElement = current;
          break;
        }
      }
      current = current.parentNode || null;
      guard += 1;
    }
    return { cardElement, columnElement };
  }

  function boardMoveChild(parent, child, index) {
    if (!parent || !child) return;
    if (typeof parent.insertBefore === "function") {
      const children = parent.children;
      const reference =
        children && index >= 0 && index < children.length ? children[index] : null;
      if (reference !== child) {
        try {
          parent.insertBefore(child, reference);
          return;
        } catch (error) {
          // Fall back to direct child-list updates in minimal DOM hosts.
        }
      } else {
        return;
      }
    }
    const list = Array.isArray(parent.children) ? parent.children.slice() : [];
    const existing = list.indexOf(child);
    if (existing >= 0) list.splice(existing, 1);
    const target = Math.max(0, Math.min(list.length, Number(index) || 0));
    list.splice(target, 0, child);
    if (Array.isArray(parent.children)) {
      parent.children.length = 0;
      for (const item of list) {
        if (item && typeof item === "object") item.parentNode = parent;
        parent.children.push(item);
      }
    }
  }

  function setDropIndicatorVisible(indicator, visible) {
    if (!indicator) return;
    if (typeof indicator.setAttribute === "function") {
      if (visible) indicator.removeAttribute("hidden");
      else indicator.setAttribute("hidden", "");
    }
    indicator.hidden = !visible;
  }

  function clearBoardDragTarget(session) {
    if (!session) return;
    const target = session.boardTarget;
    if (target && target.columnElement) {
      if (typeof target.columnElement.removeAttribute === "function") {
        target.columnElement.removeAttribute("data-drop-target");
        target.columnElement.removeAttribute("data-drop-insertion-index");
      }
      if (target.columnElement.classList && typeof target.columnElement.classList.remove === "function") {
        target.columnElement.classList.remove("is-drop-target");
      }
      if (target.indicator) {
        setDropIndicatorVisible(target.indicator, false);
        if (typeof target.indicator.removeAttribute === "function") {
          target.indicator.removeAttribute("data-insertion-index");
          target.indicator.removeAttribute("data-before-key");
          target.indicator.removeAttribute("data-after-key");
          target.indicator.removeAttribute("data-drop-column");
        }
      }
    }
    session.boardTarget = null;
    session.boardPlan = null;
  }

  function positionBoardIndicator(columnElement, columnNodes, sourceKey, insertionIndex) {
    const cards = findDescendant(
      columnElement,
      (node) => node && node.classList && node.classList.contains("exp-board-cards")
    );
    const indicator = findDescendant(
      columnElement,
      (node) => node && node.classList && node.classList.contains("exp-drop-indicator")
    );
    if (!cards || !indicator) return;
    const remaining = columnNodes.filter((candidate) => nodeKey(candidate) !== sourceKey);
    const wrappers = remaining
      .map((candidate) => boardCardWrapperFor(candidate))
      .filter(Boolean);
    let childIndex = 0;
    if (wrappers.length === 0) {
      childIndex = 0;
    } else if (insertionIndex < wrappers.length) {
      const wrapper = wrappers[Math.max(0, insertionIndex)];
      const list = Array.isArray(cards.children) ? cards.children : Array.from(cards.children || []);
      const index = list.indexOf(wrapper);
      childIndex = index >= 0 ? index : 0;
    } else {
      const last = wrappers[wrappers.length - 1];
      const list = Array.isArray(cards.children) ? cards.children : Array.from(cards.children || []);
      const index = list.indexOf(last);
      childIndex = index >= 0 ? index + 1 : list.length;
    }
    boardMoveChild(cards, indicator, childIndex);
    const before =
      insertionIndex < remaining.length ? remaining[insertionIndex] : null;
    const after = insertionIndex > 0 ? remaining[insertionIndex - 1] : null;
    indicator.setAttribute("data-insertion-index", String(insertionIndex));
    if (before && before.id) indicator.setAttribute("data-before-key", String(before.id));
    else if (before) indicator.setAttribute("data-before-key", nodeKey(before));
    else indicator.removeAttribute("data-before-key");
    if (after && after.id) indicator.setAttribute("data-after-key", String(after.id));
    else if (after) indicator.setAttribute("data-after-key", nodeKey(after));
    else indicator.removeAttribute("data-after-key");
    setDropIndicatorVisible(indicator, true);
  }

  function boardDragTargetForEvent(session, event) {
    let element = null;
    if (typeof doc.elementFromPoint === "function") {
      try {
        element = doc.elementFromPoint(Number(event.clientX) || 0, Number(event.clientY) || 0);
      } catch (error) {
        element = null;
      }
    }
    if (!element && event && event.target && typeof event.target === "object") {
      element = event.target;
    }
    if (!element) return null;
    const { cardElement, columnElement } = boardColumnAncestorForDrag(element);
    if (!columnElement) return null;
    const columnLabel =
      typeof columnElement.getAttribute === "function"
        ? columnElement.getAttribute("data-board-column")
        : null;
    if (columnLabel === null || columnLabel === undefined) return null;
    const columns = boardMoveColumns();
    const column = columns.find((candidate) => candidate.label === String(columnLabel));
    if (!column) return null;
    const sourceKey = nodeKey(session.node);
    const remaining = column.nodes.filter((candidate) => nodeKey(candidate) !== sourceKey);
    const targetKey =
      cardElement && typeof cardElement.getAttribute === "function"
        ? cardElement.getAttribute("data-drag-node-key")
        : null;
    const pointerY = Number(event.clientY) || 0;
    if (targetKey === sourceKey) {
      const originalIndex = column.nodes.findIndex((candidate) => nodeKey(candidate) === sourceKey);
      return {
        columnElement,
        columnLabel: column.label,
        columnNodes: column.nodes,
        targetKey,
        insertionIndex: Math.max(0, Math.min(remaining.length, originalIndex < 0 ? remaining.length : originalIndex)),
      };
    }
    if (targetKey) {
      const targetNode = remaining.find((candidate) => nodeKey(candidate) === targetKey);
      if (targetNode) {
        const index = remaining.indexOf(targetNode);
        const wrapper = boardCardWrapperFor(targetNode);
        const rect =
          wrapper && typeof wrapper.getBoundingClientRect === "function"
            ? wrapper.getBoundingClientRect()
            : null;
        if (rect && Number.isFinite(Number(rect.top))) {
          const top = Number(rect.top) || 0;
          const height =
            Number.isFinite(Number(rect.height)) && Number(rect.height) > 0
              ? Number(rect.height)
              : Number.isFinite(Number(rect.bottom)) && Number(rect.bottom) > top
                ? Number(rect.bottom) - top
                : 0;
          if (height > 0) {
            return {
              columnElement,
              columnLabel: column.label,
              columnNodes: column.nodes,
              targetKey,
              insertionIndex: pointerY > top + height / 2 ? index + 1 : index,
            };
          }
        }
        return {
          columnElement,
          columnLabel: column.label,
          columnNodes: column.nodes,
          targetKey,
          insertionIndex: pointerY > 0 ? index + 1 : index,
        };
      }
    }
    for (let index = 0; index < remaining.length; index += 1) {
      const wrapper = boardCardWrapperFor(remaining[index]);
      const rect =
        wrapper && typeof wrapper.getBoundingClientRect === "function"
          ? wrapper.getBoundingClientRect()
          : null;
      if (!rect || !Number.isFinite(Number(rect.top))) continue;
      const top = Number(rect.top) || 0;
      const height =
        Number.isFinite(Number(rect.height)) && Number(rect.height) > 0
          ? Number(rect.height)
          : Number.isFinite(Number(rect.bottom)) && Number(rect.bottom) > top
            ? Number(rect.bottom) - top
            : 0;
      if (height > 0 && pointerY < top + height / 2) {
        return {
          columnElement,
          columnLabel: column.label,
          columnNodes: column.nodes,
          targetKey: nodeKey(remaining[index]),
          insertionIndex: index,
        };
      }
    }
    return {
      columnElement,
      columnLabel: column.label,
      columnNodes: column.nodes,
      targetKey: remaining.length > 0 ? nodeKey(remaining[remaining.length - 1]) : null,
      insertionIndex: remaining.length,
    };
  }

  function updateBoardDragTarget(session, event) {
    const target = boardDragTargetForEvent(session, event);
    if (!target) {
      session.boardNoop = false;
      clearBoardDragTarget(session);
      return;
    }
    const sourceColumn = boardMoveColumns().find((column) =>
      column.nodes.some((candidate) => nodeKey(candidate) === nodeKey(session.node))
    );
    const plan = boardPlanFor(session.node, {
      destinationLabel: target.columnLabel,
      sourceColumnLabel: sourceColumn ? sourceColumn.label : session.sourceColumnLabel,
      insertionIndex: target.insertionIndex,
    });
    if (plan.kind === "disabled") {
      session.boardNoop = false;
      clearBoardDragTarget(session);
      if (session.lastAnnouncement !== plan.reason) {
        session.lastAnnouncement = plan.reason;
        announce(plan.reason);
      }
      return;
    }
    if (plan.kind === "noop") {
      session.boardNoop = true;
      clearBoardDragTarget(session);
      if (session.lastAnnouncement !== plan.reason) {
        session.lastAnnouncement = plan.reason;
        announce(plan.reason);
      }
      return;
    }
    session.boardNoop = false;
    const previous = session.boardTarget;
    if (
      previous &&
      previous.columnElement === target.columnElement &&
      previous.insertionIndex === target.insertionIndex &&
      previous.planKey === plan.summary
    ) {
      return;
    }
    if (previous && previous.columnElement && previous.columnElement !== target.columnElement) {
      if (typeof previous.columnElement.removeAttribute === "function") {
        previous.columnElement.removeAttribute("data-drop-target");
        previous.columnElement.removeAttribute("data-drop-insertion-index");
      }
      if (previous.columnElement.classList && typeof previous.columnElement.classList.remove === "function") {
        previous.columnElement.classList.remove("is-drop-target");
      }
      if (previous.indicator) setDropIndicatorVisible(previous.indicator, false);
    }
    const indicator = findDescendant(
      target.columnElement,
      (node) => node && node.classList && node.classList.contains("exp-drop-indicator")
    );
    target.columnElement.setAttribute("data-drop-target", "true");
    target.columnElement.setAttribute("data-drop-insertion-index", String(target.insertionIndex));
    if (target.columnElement.classList && typeof target.columnElement.classList.add === "function") {
      target.columnElement.classList.add("is-drop-target");
    }
    if (indicator) {
      indicator.setAttribute("data-drop-column", target.columnLabel);
    }
    positionBoardIndicator(
      target.columnElement,
      target.columnNodes,
      nodeKey(session.node),
      target.insertionIndex
    );
    session.boardTarget = {
      columnElement: target.columnElement,
      columnLabel: target.columnLabel,
      indicator,
      insertionIndex: target.insertionIndex,
      planKey: plan.summary,
    };
    session.boardPlan = plan;
    const message = plan.summary.replace(/^(Move|Reorder)\b/, (match) =>
      match === "Move" ? "Drop to move" : "Drop to reorder"
    );
    if (session.lastAnnouncement !== message) {
      session.lastAnnouncement = message;
      announce(message);
    }
  }

  function cancelTouchLongPress(session) {
    if (!session || session.touchTimer === null || session.touchTimer === undefined) return;
    clearScheduledTimeout(session.touchTimer);
    session.touchTimer = null;
  }

  function attachBoardDrag(visual, node, options) {
    if (!visual || typeof visual.addEventListener !== "function") return;
    const config = options || {};
    const handle = config.handle || visual;
    if (!handle || typeof handle.addEventListener !== "function") return;
    if (typeof visual.setAttribute === "function") {
      visual.setAttribute("data-drag-node-key", nodeKey(node));
    }
    if (typeof handle.setAttribute === "function") {
      handle.setAttribute("data-drag-node-key", nodeKey(node));
    }
    handle.addEventListener("pointerdown", (event) => {
      if (!event || (typeof event.button === "number" && event.button !== 0)) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (!boardDragReady(node)) return;
      if (state.dragPending || state.drag) return;
      const sourceColumn = boardMoveColumns().find((column) =>
        column.nodes.some((candidate) => nodeKey(candidate) === nodeKey(node))
      );
      const isTouch = event.pointerType === "touch";
      const session = {
        kind: "board",
        node,
        visual,
        card: handle,
        handle,
        sourceColumnLabel: sourceColumn ? sourceColumn.label : null,
        startX: Number(event.clientX) || 0,
        startY: Number(event.clientY) || 0,
        active: false,
        pointerId: event.pointerId,
        isTouch,
        touchActivated: false,
        touchTimer: null,
        boardTarget: null,
        boardPlan: null,
        boardNoop: false,
        lastAnnouncement: "",
        cleanup: null,
      };
      const onMove = (moveEvent) => handleDragMove(session, moveEvent);
      const onUp = (upEvent) => {
        teardownDragListeners(session);
        if (session.active) finishDrag(session, upEvent);
      };
      const onCancel = () => {
        teardownDragListeners(session);
        if (session.active) cancelDrag({ announce: true });
        else if (state.dragPending === session) state.dragPending = null;
      };
      session.cleanup = () => {
        cancelTouchLongPress(session);
        if (typeof doc.removeEventListener === "function") {
          doc.removeEventListener("pointermove", onMove);
          doc.removeEventListener("pointerup", onUp);
          doc.removeEventListener("pointercancel", onCancel);
        }
        if (state.dragPending === session) state.dragPending = null;
        if (typeof handle.releasePointerCapture === "function" && event.pointerId !== undefined) {
          try {
            handle.releasePointerCapture(event.pointerId);
          } catch (error) {
            // Pointer capture is best effort in minimal DOM hosts.
          }
        }
      };
      state.dragPending = session;
      if (typeof doc.addEventListener === "function") {
        doc.addEventListener("pointermove", onMove);
        doc.addEventListener("pointerup", onUp);
        doc.addEventListener("pointercancel", onCancel);
      }
      if (typeof handle.setPointerCapture === "function" && event.pointerId !== undefined) {
        try {
          handle.setPointerCapture(event.pointerId);
        } catch (error) {
          // Pointer capture is best effort in minimal DOM hosts.
        }
      }
      if (isTouch) {
        session.touchTimer = scheduleTimeout(() => {
          session.touchTimer = null;
          if (state.dragPending !== session || session.active) return;
          session.touchActivated = true;
          beginDrag(session, event);
        }, 300);
      }
    });
  }

  function teardownDragListeners(session) {
    if (!session) return;
    if (typeof session.cleanup === "function") session.cleanup();
    session.cleanup = null;
  }

  function teardownDrag(session) {
    if (!session) return;
    teardownDragListeners(session);
    if (session.kind === "board") clearBoardDragTarget(session);
    if (session.visual && typeof session.visual.removeAttribute === "function") {
      session.visual.removeAttribute("data-dragging");
      session.visual.removeAttribute("data-slot-height");
      if (session.visual.classList && typeof session.visual.classList.remove === "function") {
        session.visual.classList.remove("is-dragging");
      }
    }
    if (session.card && session.card !== session.visual && typeof session.card.removeAttribute === "function") {
      session.card.removeAttribute("data-dragging");
      session.card.removeAttribute("data-slot-height");
      if (session.card.classList && typeof session.card.classList.remove === "function") {
        session.card.classList.remove("is-dragging");
      }
    }
    if (session.targetVisual && typeof session.targetVisual.removeAttribute === "function") {
      session.targetVisual.removeAttribute("data-drop-target");
    }
    if (state.drag === session) state.drag = null;
    if (state.dragPending === session) state.dragPending = null;
    if (engine) syncEngineState();
  }

  function beginDrag(session, event) {
    session.active = true;
    state.drag = session;
    if (session.node) {
      state.selectedKey = nodeKey(session.node);
      if (editTitle && !titleEditorActive()) editTitle.value = session.node.title || "";
      if (isPaged()) refreshPagedSelectionDom();
    }
    if (session.visual && typeof session.visual.setAttribute === "function") {
      session.visual.setAttribute("data-dragging", "true");
      const rect =
        typeof session.visual.getBoundingClientRect === "function"
          ? session.visual.getBoundingClientRect()
          : null;
      const height = rect
        ? Math.round(rect.height)
        : Number(session.visual.clientHeight) || Number(session.visual.offsetHeight) || 0;
      session.visual.setAttribute("data-slot-height", String(height));
      if (session.card && session.card !== session.visual && typeof session.card.setAttribute === "function") {
        session.card.setAttribute("data-dragging", "true");
        session.card.setAttribute("data-slot-height", String(height));
      }
      if (session.visual.classList && typeof session.visual.classList.add === "function") {
        session.visual.classList.add("is-dragging");
      }
      if (session.card && typeof session.card.classList === "object" && typeof session.card.classList.add === "function") {
        session.card.classList.add("is-dragging");
      }
    }
    if (engine) syncEngineState();
    announce(
      session.kind === "board"
        ? `Dragging “${session.node.title || "(untitled)"}”. Drop on a column to move. Esc cancels.`
        : `Dragging ${session.node.title || "(untitled)"}. Drop on another item in the same file to reorder or move. Esc cancels.`
    );
  }

  function dragTargetForEvent(event) {
    let current = null;
    if (typeof doc.elementFromPoint === "function") {
      try {
        current = doc.elementFromPoint(Number(event.clientX) || 0, Number(event.clientY) || 0);
      } catch (error) {
        current = null;
      }
    }
    if (!current && event && event.target && typeof event.target === "object") {
      current = event.target;
    }
    let guard = 0;
    while (current && guard < 30) {
      if (typeof current.getAttribute === "function") {
        const key = current.getAttribute("data-drag-node-key");
        if (key) {
          const node = currentNodes().find((candidate) => nodeKey(candidate) === key);
          if (node) return { node, key, element: current };
        }
      }
      current = current.parentNode || null;
      guard += 1;
    }
    return null;
  }

  function clearDragTarget(session) {
    if (!session) return;
    if (session.targetVisual && typeof session.targetVisual.removeAttribute === "function") {
      session.targetVisual.removeAttribute("data-drop-target");
    }
    session.targetVisual = null;
    session.targetNode = null;
    session.targetKey = null;
    session.plan = null;
  }

  function applyDragTarget(session, target) {
    const source = session.node;
    const targetNode = target.node;
    const targetVisual = target.element;
    if (!source || !targetNode) return;
    let invalid = null;
    let plan = null;
    if (!source.id || !targetNode.id) {
      invalid = "Both items need Org IDs to change structure; no changes were written.";
    } else if (source.path !== targetNode.path) {
      invalid = "Cross-file moves are not available yet; no changes were written.";
    } else {
      const { nodes, hierarchy } = fileHierarchy(source);
      const sourceKey = nodeKey(source);
      const targetKey = nodeKey(targetNode);
      const sourceEntry = hierarchy.get(sourceKey);
      const targetEntry = hierarchy.get(targetKey);
      if (!sourceEntry || !targetEntry) {
        invalid = "These items cannot be reordered in this view.";
      } else if (Modules.workspace.descendantKeys(hierarchy, sourceKey).has(targetKey)) {
        invalid = "Cannot move a task into its own subtree.";
      } else {
        const sameParent = (sourceEntry.parentKey || null) === (targetEntry.parentKey || null);
        if (sameParent) {
          const sourceIndex = nodes.findIndex((candidate) => nodeKey(candidate) === sourceKey);
          const targetIndex = nodes.findIndex((candidate) => nodeKey(candidate) === targetKey);
          const placement = sourceIndex < targetIndex ? "after" : "before";
          plan = {
            commandId: "node.reorder_subtree",
            args: placement === "after" ? { after: String(targetNode.id) } : { before: String(targetNode.id) },
            placement,
            targetKey,
            targetNode,
            targetVisual,
          };
        } else {
          plan = {
            commandId: "node.set_parent",
            args: { parent: String(targetNode.id) },
            placement: "inside",
            targetKey,
            targetNode,
            targetVisual,
          };
        }
        if (!structureMethodEnabled(plan.commandId)) {
          invalid = `${structureCommandLabel(plan.commandId)} is not available from this service yet.`;
          plan = null;
        }
      }
    }
    if (invalid) {
      clearDragTarget(session);
      if (session.lastAnnouncement !== invalid) {
        session.lastAnnouncement = invalid;
        announce(invalid);
      }
      return;
    }
    if (session.targetVisual && session.targetVisual !== targetVisual && typeof session.targetVisual.removeAttribute === "function") {
      session.targetVisual.removeAttribute("data-drop-target");
    }
    session.targetVisual = targetVisual;
    session.targetNode = targetNode;
    session.targetKey = plan.targetKey;
    session.plan = plan;
    if (typeof targetVisual.setAttribute === "function") {
      targetVisual.setAttribute("data-drop-target", plan.placement);
    }
    const message =
      plan.commandId === "node.reorder_subtree"
        ? `Drop to move ${source.title || "(untitled)"} ${plan.placement} ${targetNode.title || "(untitled)"} in ${source.path}.`
        : `Drop to move ${source.title || "(untitled)"} under ${targetNode.title || "(untitled)"} in ${source.path}.`;
    if (session.lastAnnouncement !== message) {
      session.lastAnnouncement = message;
      announce(message);
    }
  }

  function handleDragMove(session, event) {
    if (!event || !session) return;
    if (!session.active) {
      const dx = (Number(event.clientX) || 0) - session.startX;
      const dy = (Number(event.clientY) || 0) - session.startY;
      if (session.isTouch) {
        if (Math.sqrt(dx * dx + dy * dy) >= 4) cancelTouchLongPress(session);
        return;
      }
      if (Math.sqrt(dx * dx + dy * dy) < 4) return;
      beginDrag(session, event);
    }
    if (typeof event.preventDefault === "function") event.preventDefault();
    if (session.kind === "board") {
      updateBoardDragTarget(session, event);
      return;
    }
    const target = dragTargetForEvent(event);
    if (!target || target.node === session.node) {
      clearDragTarget(session);
      return;
    }
    if (session.plan && session.plan.targetKey === target.key) return;
    applyDragTarget(session, target);
  }

  function clearPostDragClickSuppression() {
    state.suppressClickAfterDrag = false;
    if (state.suppressClickTimer !== null) {
      clearScheduledTimeout(state.suppressClickTimer);
      state.suppressClickTimer = null;
    }
  }

  function armPostDragClickSuppression() {
    clearPostDragClickSuppression();
    state.suppressClickAfterDrag = true;
    state.suppressClickTimer = scheduleTimeout(() => {
      state.suppressClickAfterDrag = false;
      state.suppressClickTimer = null;
    }, 0);
  }

  function finishDrag(session, event) {
    if (session && session.kind === "board") {
      const plan = session.boardPlan;
      const source = session.node;
      const sourceKey = nodeKey(source);
      teardownDrag(session);
      armPostDragClickSuppression();
      if (plan && plan.kind === "move") {
        executeBoardMovePlan(plan, { source: "drag" });
        return;
      }
      if (session.boardNoop) {
        announce("No change; the card stays in place.");
      } else {
        announce("Drag cancelled.");
      }
      focusNodeByKey(sourceKey);
      return;
    }
    const plan = session.plan;
    const source = session.node;
    const sourceKey = nodeKey(source);
    const targetVisual = session.targetVisual;
    teardownDrag(session);
    armPostDragClickSuppression();
    if (targetVisual && typeof targetVisual.removeAttribute === "function") {
      targetVisual.removeAttribute("data-drop-target");
    }
    if (plan) {
      const target = {
        kind: "nodes",
        ids: [String(source.id)],
        activeId: String(source.id),
        nodeKey: sourceKey,
        selectedIds: state.selectedKeys.slice(),
        count: 1,
      };
      dispatchPointerCommand(plan.commandId, target, plan.args);
      return;
    }
    announce("Drag cancelled.");
    if (session.handle && typeof session.handle.focus === "function") session.handle.focus();
    else focusNodeByKey(sourceKey);
  }

  function cancelDrag(options) {
    const config = options || {};
    const session = state.drag || state.dragPending;
    const source = session ? session.node : selectedNode();
    teardownDrag(session);
    if (session && session.active) armPostDragClickSuppression();
    else clearPostDragClickSuppression();
    if (source) {
      if (isPaged()) refreshPagedSelectionDom();
      focusNodeByKey(nodeKey(source));
    }
    if (config.announce) announce("Drag cancelled.");
    return { kind: "cancelled", active: Boolean(session && session.active) };
  }

  async function executeHistoryStep(direction) {
    dismissLifecycleToast();
    clearLifecycleFeedback();
    clearComposerFeedback();
    const reason = historyDisabledReason(direction);
    if (reason) {
      announce(reason);
      updateHistoryControls();
      return { kind: "disabled", reason };
    }
    const entry = direction === "undo" ? historyStore.peekUndo() : historyStore.peekRedo();
    if (!entry) {
      announce(direction === "undo" ? "Nothing to undo." : "Nothing to redo.");
      return { kind: "disabled", reason: direction === "undo" ? "Nothing to undo." : "Nothing to redo." };
    }
    const verb = direction === "undo" ? "Undo" : "Redo";
    const past = direction === "undo" ? "Undid" : "Redid";
    if (commandDispatcher.hasRetry && commandDispatcher.hasRetry("history")) {
      const postStepRevisionsMatch = entry.files.every((file) => {
        const expected =
          direction === "undo" ? file.before_revision : file.after_revision;
        return Boolean(expected) && currentRevisionForPath(file.path) === expected;
      });
      if (!postStepRevisionsMatch) commandDispatcher.forgetRetry("history");
    }
    let mismatched = false;
    const settle = () => {
      state.historyPending = false;
      updateHistoryControls();
      syncEngineState();
    };
    const onState = (feedback) => {
      if (feedback.reconciled) return;
      const phase = feedback.phase;
      if (phase === "pending" || phase === "saving") {
        state.historyPending = true;
        updateHistoryControls();
        syncEngineState();
        return;
      }
      if (phase === "acknowledged") {
        state.historyPending = true;
        setHistoryFeedback(`${verb} accepted; refreshing the current vault…`, "info");
        updateHistoryControls();
        syncEngineState();
        return;
      }
      if (phase === "confirmed") {
        state.historyPending = false;
        const label = entry.label || "edit";
        const message = mismatched
          ? `${past} a change made in another tab.`
          : `${past} ${label}.`;
        setHistoryFeedback(message, "success");
        announce(message);
        settle();
        return;
      }
      if (phase === "stale") {
        state.historyPending = false;
        const paths = HistoryApi.changedPathsFromError(feedback.error, entry.files);
        const message = `${verb} refused; files changed externally: ${
          paths.join(", ") || "unknown files"
        }. Nothing was changed.`;
        setHistoryFeedback(message, "danger");
        announceAssertive(message);
        setStale(message);
        setStatus(`Connected — ${direction} refused`);
        settle();
        return;
      }
      if (phase === "retry-conflict") {
        state.historyPending = false;
        const message = `${verb} refused by a retry conflict; reload before trying again.`;
        setHistoryFeedback(message, "danger");
        announceAssertive(message);
        setStale(message);
        setStatus(`Connected — ${direction} retry conflict`);
        settle();
        return;
      }
      if (phase === "uncertain") {
        state.historyPending = false;
        const message = `We couldn’t confirm the ${direction}. Check the file before trying again.`;
        setHistoryFeedback(message, "danger");
        announceAssertive(message);
        if (feedback.error && feedback.error.transport) {
          state.connected = false;
          setStatus("Disconnected: network error");
          setStale(
            `Disconnected during ${direction}; the outcome is uncertain. Reconnect and reload before retrying. ${message}`
          );
        } else {
          setStatus(`Connected — uncertain ${direction}`);
          setStale(
            `${verb} outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly. ${message}`
          );
        }
        settle();
        return;
      }
      if (phase === "refresh-failed") {
        state.historyPending = false;
        const message = `${verb} completed, but reloading the vault failed. Reconnect and reload before trying again.`;
        setHistoryFeedback(message, "danger");
        announceAssertive(message);
        state.connected = false;
        const detail =
          feedback.error && feedback.error.message ? feedback.error.message : "refresh failed";
        setStatus(`Disconnected: ${detail}`);
        setStale(message);
        settle();
        return;
      }
      if (phase === "failed") {
        state.historyPending = false;
        const error = feedback.error || {};
        const detail = error.message || "unknown error";
        if (
          error.code === -32602 &&
          /nothing to (undo|redo)/i.test(String(error.message || ""))
        ) {
          if (direction === "undo") historyStore.clearUndo();
          else historyStore.clearRedo();
          const message = `Nothing to ${direction}; the service history has no matching entry.`;
          setHistoryFeedback(message, "warning");
          announce(message);
          settle();
          return;
        }
        const message = `${verb} failed: ${detail}`;
        setHistoryFeedback(message, "danger");
        announceAssertive(message);
        if (error.transport) {
          state.connected = false;
          setStatus(`Disconnected: ${detail}`);
          setStale(`Showing the last loaded vault data; it may be stale. Reconnect and reload before editing.`);
        } else {
          setStatus(`Connected — ${direction} failed`);
        }
        settle();
      }
    };
    const outcome = await commandDispatcher.dispatch({
      command: direction === "undo" ? HISTORY_UNDO_METHOD : HISTORY_REDO_METHOD,
      key: "history",
      fingerprintKey: `${direction}:${entry.id}`,
      targetId: "history",
      preview: false,
      retryScope: state.retryScope,
      params: {},
      actorLabel: "browser-preview",
      onApplied: ({ result }) => {
        if (!result || result.changed !== false) broadcastVaultChanged();
        const matches = Boolean(
          HistoryApi && HistoryApi.matchesHistoryResponse(entry, result, direction)
        );
        if (matches) {
          const committed =
            direction === "undo"
              ? historyStore.commitUndo(entry.id)
              : historyStore.commitRedo(entry.id);
          if (!committed) mismatched = true;
          if (direction === "undo" && !committed) historyStore.clearRedo();
        } else {
          mismatched = true;
          if (direction === "undo") historyStore.clearRedo();
        }
        updateHistoryControls();
        syncEngineState();
      },
      refresh: async () => {
        if (isPaged()) {
          const ok = await reloadCurrentRoute();
          if (ok === false) throw new Error("refresh failed");
        } else {
          await refreshSnapshot();
        }
        if (!mismatched) restoreHistorySelection(entry);
        return true;
      },
      onState,
    });
    if (outcome.kind === "blocked") {
      state.historyPending = false;
      const message = `We couldn’t confirm the previous ${direction}. Check the file before trying again.`;
      setHistoryFeedback(message, "danger");
      announceAssertive(message);
      setStale(
        `${verb} outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly. ${message}`
      );
      settle();
      return outcome;
    }
    if (outcome.kind === "suppressed") {
      state.historyPending = Boolean(commandDispatcher.isPending("history"));
      updateHistoryControls();
      announce(`${verb} is already in progress.`);
      return outcome;
    }
    settle();
    return outcome;
  }

  function executeFieldCommand(field, target, config) {
    const resolved = resolveEditTarget(target);
    const node = resolved.node;
    const surface = resolved.surface;
    if (!isPaged()) {
      announce("Field editing is available on paged task detail and Peek.");
      return { kind: "unavailable" };
    }
    if (!node) {
      announce("Select a task before editing fields.");
      return { kind: "unavailable" };
    }
    const caps = state.capabilities || {};
    const methods = Array.isArray(caps.methods) ? caps.methods : [];
    const method = Modules.fields ? Modules.fields.commandForField(field) : null;
    if (caps.editing === true && (!method || !methods.includes(method))) {
      const reason = `Unsupported: this service does not provide ${method || "this field command"}.`;
      announce(reason);
      return { kind: "unavailable", reason };
    }
    if (surface !== "detail" && surface !== "peek") {
      announce(
        `Open task detail or Peek to edit ${Modules.fields ? Modules.fields.fieldLabel(field).toLowerCase() : field}.`
      );
      return { kind: "unavailable" };
    }
    if (state.inlineEditor) {
      announce("Finish or cancel title editing before editing another field.");
      return { kind: "unavailable" };
    }
    return openFieldEditor(field, node, surface, {});
  }

  function lifecycleCommandTitle(intent) {
    return intent === "reopen" ? "Reopen task" : "Complete task";
  }

  function intentOf(method) {
    return method === "node.reopen" ? "reopen" : "complete";
  }

  function lifecycleUnavailableReason(method, targetId) {
    const intent = intentOf(method);
    const verb = intent === "reopen" ? "reopen" : "complete";
    if (isConflictsRoute()) return "Read-only conflicts view: that action is not available.";
    if (!state.connected) return "Not connected to the local service.";
    if (!isPaged()) {
      return `${lifecycleCommandTitle(intent)} is not available from this service yet.`;
    }
    const caps = state.capabilities || {};
    if (caps.editing !== true || !vaultEditingAllowed()) return "Vault is read-only.";
    if (!pagedCompleteEnabled()) {
      return `${lifecycleCommandTitle(intent)} is not available from this service yet.`;
    }
    if (!state.retryScope) {
      return "Cannot change status because the retry scope is unavailable; reload before trying again.";
    }
    if (state.stale) return `Cannot ${verb} while the vault is stale; reload first.`;
    if (titleEditorActive()) return "Finish or cancel the active edit before changing status.";
    if (state.historyPending) {
      return "Wait for the active undo/redo step to finish before changing the vault.";
    }
    if (state.boardPending) return "Wait for the active board move to finish before changing status.";
    if (state.structurePending) {
      return "Wait for the active structure edit to finish before changing status.";
    }
    if (state.treePending) return "Wait for the active subtree edit to finish before changing status.";
    if (state.bulkPending) return "Wait for the active bulk action to finish before changing status.";
    if (composerPending() || composerOpen()) {
      return "Wait for the active capture to finish before changing status.";
    }
    if (titleSavePending()) return "Wait for the current save before changing status.";
    if (!String(targetId || "").trim()) {
      return "This item has no Org ID, so it cannot be completed or reopened.";
    }
    if (state.lifecyclePending) {
      return state.lifecyclePending.id === targetId
        ? `${intent === "reopen" ? "Reopen" : "Completion"} is already in progress.`
        : "Another status change is already in progress.";
    }
    const prior = commandDispatcher.getState(`${method}:${targetId}`);
    if (prior && prior.phase === "uncertain" && !prior.reconciled) {
      return `Reload before retrying the uncertain ${verb}.`;
    }
    return null;
  }

  function reportLifecycleError(message) {
    const text = String(message || "");
    if (!text) return;
    setLifecycleFeedback(text, "danger");
    announce(text);
    announceAssertive(text);
  }

  function lifecyclePendingSurface(surface) {
    if (surface === "detail" && view) {
      return findByClass(view, "exp-detail") || view || null;
    }
    if (surface === "peek" && peekRegion) {
      return findByClass(peekRegion, "exp-peek") || null;
    }
    return null;
  }

  function detachDomNode(parent, child) {
    if (!parent || !child) return;
    if (typeof parent.removeChild === "function") {
      try {
        parent.removeChild(child);
        return;
      } catch (error) {
        // Fall back to direct child-list cleanup in minimal DOM harnesses.
      }
    }
    if (Array.isArray(parent.children)) {
      const index = parent.children.indexOf(child);
      if (index >= 0) parent.children.splice(index, 1);
    }
    if (child.parentNode === parent) child.parentNode = null;
  }

  function clearLifecyclePendingDom() {
    const tracked = state.lifecyclePendingElements || [];
    for (const entry of tracked) {
      if (entry.root && typeof entry.root.setAttribute === "function") {
        entry.root.setAttribute("data-pending", "false");
        entry.root.setAttribute("aria-busy", "false");
      }
      if (entry.label) detachDomNode(entry.parent || entry.root, entry.label);
    }
    state.lifecyclePendingElements = [];
  }

  function syncLifecyclePendingDom() {
    clearLifecyclePendingDom();
    const pending = state.lifecyclePending;
    if (!pending || !isPaged()) return;
    const target = pending.target || {};
    let root = null;
    let labelParent = null;
    if (target.surface === "detail") {
      root = lifecyclePendingSurface("detail");
      labelParent = root;
    } else if (target.surface === "peek") {
      root = lifecyclePendingSurface("peek");
      labelParent = root ? findByClass(root, "exp-peek-body") || root : null;
    } else {
      const node = currentNodes().find(
        (candidate) => candidate && candidate.id && String(candidate.id) === String(target.nodeId || "")
      );
      const button = node ? state.nodeButtons.get(nodeKey(node)) : null;
      root = button && button.parentNode ? button.parentNode : null;
      labelParent = root;
    }
    if (!root) return;
    root.setAttribute("data-pending", "true");
    root.setAttribute("aria-busy", "true");
    if (!labelParent) return;
    const label = element(
      target.surface === "detail" || target.surface === "peek" ? "p" : "span",
      target.surface === "detail" || target.surface === "peek"
        ? "exp-lifecycle-pending"
        : "exp-lifecycle-pending exp-node-pending",
      pending.saving ? "Saving…" : "Updating status…"
    );
    label.setAttribute("role", "status");
    label.setAttribute("aria-live", "polite");
    label.setAttribute("data-lifecycle-pending-id", String(target.nodeId || ""));
    labelParent.append(label);
    state.lifecyclePendingElements.push({ root, parent: labelParent, label });
  }

  function updateLifecyclePendingDom(pending, target) {
    if (target && target.surface === "detail" && state.detail) {
      state.detail.pending = Boolean(pending);
    }
    syncLifecyclePendingDom();
    syncEngineState();
  }

  function workspaceOpenSubtaskInfo(nodeId) {
    const id = String(nodeId || "");
    if (!id || !state.workspace || !Array.isArray(state.workspace.nodes)) {
      return { count: 0, titles: [] };
    }
    const nodes = state.workspace.nodes.filter((node) => node && node.id);
    const parentById = new Map();
    for (const node of nodes) {
      parentById.set(String(node.id), node.parent_id ? String(node.parent_id) : null);
    }
    const titles = [];
    let count = 0;
    for (const node of nodes) {
      const candidateId = String(node.id);
      if (candidateId === id) continue;
      let parent = parentById.get(candidateId);
      let descendant = false;
      let guard = 0;
      while (parent && guard < 64) {
        if (parent === id) {
          descendant = true;
          break;
        }
        parent = parentById.get(parent) || null;
        guard += 1;
      }
      if (
        !descendant ||
        node.is_terminal !== false ||
        !String(node.keyword || node.kind || "").trim() ||
        (node.kind && String(node.kind).toLowerCase() === "note")
      ) {
        continue;
      }
      count += 1;
      if (titles.length < 5) titles.push(String(node.title || candidateId));
    }
    return { count, titles };
  }

  function openSubtaskInfo(model, nodeId) {
    const titles = [];
    for (const child of Array.isArray(model.children) ? model.children : []) {
      if (child.isTerminal !== false || !String(child.keyword || "").trim()) continue;
      if (titles.length < 5) titles.push(child.title || child.id || child.key);
    }
    let count = Math.max(0, Number(model.openSubtasks) || 0);
    count = Math.max(count, titles.length);
    const workspaceInfo = workspaceOpenSubtaskInfo(nodeId);
    if (workspaceInfo.count > count) count = workspaceInfo.count;
    if (titles.length === 0 && workspaceInfo.titles.length > 0) {
      titles.push(...workspaceInfo.titles);
    }
    return { count, titles };
  }

  async function lifecycleTargetFromNode(surface, node) {
    if (!node || !String(node.id || "").trim()) {
      throw new Error("This item has no Org ID, so it cannot be completed or reopened.");
    }
    const id = String(node.id);
    const response = await rpc("node.detail", { id });
    const model = Modules.workspace.detailToModel(response, localIsoDate());
    if (!model.node || String(model.node.id || "") !== id) {
      throw new Error("The task detail could not be loaded for this target.");
    }
    return {
      surface,
      model,
      node: model.node,
      nodeId: id,
      path: model.node.path,
      revision: model.revision,
      frame: surface === "peek" ? currentPeekFrame() : undefined,
    };
  }

  async function resolveLifecycleTarget() {
    if (!isPaged()) {
      throw new Error("Completing tasks is not available in the snapshot fallback.");
    }
    if (state.peekOpen) {
      const frame = currentPeekFrame();
      if (!frame) throw new Error("Open a task in Peek before changing status.");
      if (frame.model && frame.model.node) {
        const peekId = String(frame.model.node.id || "").trim();
        if (!peekId) {
          throw new Error("This item has no Org ID, so it cannot be completed or reopened.");
        }
        return {
          surface: "peek",
          model: frame.model,
          node: frame.model.node,
          nodeId: peekId,
          path: frame.model.node.path,
          revision: frame.model.revision,
          frame,
        };
      }
      if (frame.node) return lifecycleTargetFromNode("peek", frame.node);
      throw new Error("Wait for the task detail to load before changing status.");
    }
    const route = state.route || {};
    if (route.kind === "detail" || route.kind === "key") {
      if (state.detail && state.detail.model && state.detail.model.node) {
        const model = state.detail.model;
        const detailId = String(model.node.id || "").trim();
        if (!detailId) {
          throw new Error("This item has no Org ID, so it cannot be completed or reopened.");
        }
        return {
          surface: "detail",
          model,
          node: model.node,
          nodeId: detailId,
          path: model.node.path,
          revision: model.revision,
        };
      }
      throw new Error("Wait for task detail to load before changing status.");
    }
    const node = selectedNode();
    if (!node) throw new Error("Select a task before completing or reopening it.");
    return lifecycleTargetFromNode("view", node);
  }

  function restoreLifecycleFocus(target) {
    if (!isPaged() || !target) return;
    if (target.surface === "peek") {
      if (!state.peekOpen || !peekRegion) return;
      const panel = findByClass(peekRegion, "exp-peek");
      if (!panel) return;
      const active = doc.activeElement;
      if (active && active !== doc.body && nodeContains(panel, active)) return;
      const heading = findDescendant(
        panel,
        (node) => node.classList && node.classList.contains("exp-peek-title")
      );
      const focusTarget = heading || panel;
      if (focusTarget === panel && typeof panel.setAttribute === "function") {
        panel.setAttribute("tabindex", "-1");
      } else if (focusTarget && typeof focusTarget.setAttribute === "function") {
        focusTarget.setAttribute("tabindex", "-1");
      }
      focusLiveElement(focusTarget, { preventScroll: true });
      return;
    }
    if (target.surface === "detail") {
      if (state.peekOpen || !view) return;
      const route = state.route || {};
      if (route.kind !== "detail" && route.kind !== "key") return;
      const heading = findDescendant(
        view,
        (node) => node.classList && node.classList.contains("exp-detail-title")
      );
      if (heading) {
        if (typeof heading.setAttribute === "function") heading.setAttribute("tabindex", "-1");
        if (focusLiveElement(heading, { preventScroll: true })) return;
      }
      focusActiveOrView();
      return;
    }
    if (state.peekOpen) return;
    const entry = visibleEntries().find((item) => item.id === target.nodeId);
    if (entry) {
      state.selectedKey = entry.key;
      focusNodeByKey(entry.key);
    }
  }

  async function refreshPagedAfterLifecycle(target) {
    const route = state.route || {};
    let ok = true;
    state.lastRefreshFailure = null;
    const viewRoute =
      route.kind === "view" ||
      route.kind === "query" ||
      route.kind === "tag" ||
      (route.kind === "my-work" && route.tab !== "activity") ||
      route.kind === "saved-view";
    if (viewRoute) {
      const spec =
        Modules.workspace.routeQuerySpec(route, state.savedViews) ||
        (state.workspace && state.workspace.spec) ||
        null;
      if (spec) {
        ok = (await loadViewQuery(spec, { keepSelection: true, reload: true })) && ok;
      }
    } else if (route.kind === "detail" || route.kind === "key") {
      ok = (await loadDetailTarget({ id: target.nodeId }, { reload: true })) && ok;
    }
    if (state.peekOpen && currentPeekFrame()) {
      ok = (await loadPeekDetailFrame(currentPeekFrame(), { reload: true })) && ok;
    }
    if (!ok) throw state.lastRefreshFailure || new Error("refresh failed");
    state.connected = true;
    setStatus("Connected");
    if (!state.stale) setStale(null);
    restoreLifecycleFocus(target);
    return state.workspace || state.detail || true;
  }

  function openCompleteConfirm(intent, target, resolution, info) {
    const title = target.model.title || target.node.title || "(untitled)";
    state.completeConfirm = {
      kind: "complete-parent",
      intent,
      target,
      resolution,
      count: info.count,
      titles: info.titles || [],
      title,
    };
    state.modalFocusKey = "complete:cancel";
    const active = activeViewEntry();
    if (engine && (!engine.topLayer() || engine.topLayer().kind !== "modal")) {
      engine.openLayer({
        kind: "modal",
        scope: "modal",
        returnTarget: {
          surface: target.surface === "detail" ? "detail" : target.surface === "peek" ? "peek" : "view",
          viewId: active ? active.id : null,
          itemId: target.nodeId,
          triggerId: null,
          fieldId: null,
          inlineTitle: target.surface === "detail" || target.surface === "peek",
          fallbackOrder: ["heading", "next", "previous", "first", "primaryAction"],
        },
        data: { modalKind: "complete-confirm", targetId: target.nodeId },
      });
    }
    renderModal();
    syncBackgroundInert();
    updatePagedControls();
    const cancel = findElementById(modalRoot, "complete-parent-cancel");
    if (cancel && typeof cancel.focus === "function") cancel.focus();
    announce(
      `“${title}” has ${info.count} open sub-${info.count === 1 ? "task" : "tasks"}. Confirm to complete only the parent.`
    );
    return { kind: "confirm-required", targetId: target.nodeId };
  }

  function resolveCompleteConfirm(confirmed) {
    const pending = state.completeConfirm;
    if (!pending) return;
    state.completeConfirm = null;
    state.modalFocusKey = null;
    if (modalRoot) modalRoot.replaceChildren();
    if (
      engine &&
      engine.topLayer() &&
      engine.topLayer().kind === "modal" &&
      engine.topLayer().data &&
      engine.topLayer().data.modalKind === "complete-confirm"
    ) {
      engine.closeLayer({ restoreFocus: true });
    }
    syncBackgroundInert();
    updatePagedControls();
    if (!confirmed) {
      announce("Completion cancelled.");
      return;
    }
    return performLifecycle(
      pending.intent,
      pending.target,
      pending.resolution,
      { confirmedParent: true }
    );
  }

  async function performLifecycle(intent, target, resolution, options) {
    const config = options || {};
    const method = resolution.command || (intent === "reopen" ? "node.reopen" : "node.complete");
    const verb = intent === "reopen" ? "reopen" : "complete";
    const past = intent === "reopen" ? "Reopened" : "Completed";
    const title = target.model.title || target.node.title || "(untitled)";
    const reason = lifecycleUnavailableReason(method, target.nodeId);
    if (reason) {
      reportLifecycleError(reason);
      return { kind: "disabled", reason };
    }
    if (!target.path || !target.revision) {
      reportLifecycleError("Cannot find the file revision for this task.");
      return { kind: "failed", reason: "missing revision" };
    }
    if (intent === "complete" && !config.confirmedParent) {
      const subtasks = openSubtaskInfo(target.model, target.nodeId);
      if (subtasks.count > 0) {
        return openCompleteConfirm(intent, target, resolution, subtasks);
      }
    }
    const params = {
      id: target.nodeId,
      expected_revisions: { [target.path]: target.revision },
      completed_at: localDateTimeString(),
    };
    if (resolution.state) params.state = resolution.state;
    const dispatchKey = `${method}:${target.nodeId}`;
    const label = lifecycleCommandTitle(intent);
    const pendingRef = {
      method,
      id: target.nodeId,
      key: dispatchKey,
      target,
      saving: false,
    };
    state.lifecyclePending = pendingRef;
    updateLifecyclePendingDom(true, target);
    clearLifecycleFeedback();
    const settlePending = () => {
      if (state.lifecyclePending === pendingRef) state.lifecyclePending = null;
      updateLifecyclePendingDom(false, target);
    };
    const onState = (feedback) => {
      if (feedback.reconciled) return;
      const phase = feedback.phase;
      if (phase === "pending" || phase === "saving") {
        state.lifecyclePending = pendingRef;
        pendingRef.saving = phase === "saving";
        updateLifecyclePendingDom(true, target);
        if (phase === "saving") setLifecycleFeedback("Saving…", "info");
        return;
      }
      if (phase === "acknowledged") {
        state.lifecyclePending = pendingRef;
        pendingRef.saving = false;
        updateLifecyclePendingDom(true, target);
        setLifecycleFeedback(`${label} accepted; refreshing the current vault…`, "info");
        return;
      }
      if (phase === "confirmed") {
        settlePending();
        const unchanged = Boolean(feedback.result && feedback.result.changed === false);
        if (unchanged) {
          setLifecycleFeedback("No change; reloaded current vault.", "info");
          announce("No change.");
          return;
        }
        const result = feedback.result || {};
        const previous = result.previous_state || target.model.keyword || "";
        const nextState = result.state || resolution.state || "";
        const message = `${past} “${title}”.`;
        setLifecycleFeedback(message, "success");
        announce(message);
        const topUndo = historyStore ? historyStore.peekUndo() : null;
        showLifecycleToast({
          title: `${past} “${title}”`,
          body: previous && nextState ? `State ${previous} → ${nextState}` : "",
          actionLabel: "Undo",
          historyEntryId: topUndo ? topUndo.id : null,
        });
        return;
      }
      if (phase === "stale") {
        settlePending();
        const message =
          "This file changed since this snapshot. Nothing was saved. Reload to continue.";
        setLifecycleFeedback(message, "danger");
        setStale(message);
        setStatus(`Connected — stale ${verb}`);
        announce(message);
        announceAssertive(message);
        syncEngineState();
        return;
      }
      if (phase === "retry-conflict") {
        settlePending();
        const message = `${label} was refused by a retry conflict; reload before trying again.`;
        setLifecycleFeedback(message, "danger");
        setStale(message);
        setStatus(`Connected — ${verb} retry conflict`);
        announce(message);
        announceAssertive(message);
        syncEngineState();
        return;
      }
      if (phase === "uncertain") {
        settlePending();
        const message = `We couldn’t confirm the ${verb}. Check the file before trying again.`;
        setLifecycleFeedback(message, "danger");
        if (feedback.error && feedback.error.transport) {
          state.connected = false;
          setStatus("Disconnected: network error");
          setStale(
            `Disconnected during ${verb}; the outcome is uncertain. Reconnect and reload before retrying. ${message}`
          );
        } else {
          setStatus(`Connected — uncertain ${verb}`);
          setStale(
            `${label} outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly. ${message}`
          );
        }
        announce(message);
        announceAssertive(message);
        syncEngineState();
        return;
      }
      if (phase === "refresh-failed") {
        settlePending();
        const message = `${past} task, but reloading the vault failed. Reconnect and reload before trying again.`;
        setLifecycleFeedback(message, "danger");
        const transport = Boolean(feedback.error && feedback.error.transport);
        const detail =
          feedback.error && feedback.error.message ? feedback.error.message : "refresh failed";
        if (transport) {
          state.connected = false;
          setStatus(`Disconnected: ${detail}`);
        } else if (!state.connected) {
          setStatus(`Disconnected: ${detail}`);
        } else if (state.authRequired) {
          setStatus("Disconnected: authentication required");
        } else {
          setStatus("Connected — reload failed");
        }
        setStale(message);
        announceAssertive(message);
        syncEngineState();
        return;
      }
      if (phase === "failed") {
        settlePending();
        const error = feedback.error || {};
        const detail = error.message || "unknown error";
        const message = `${label} failed: ${detail}`;
        setLifecycleFeedback(message, "danger");
        announce(message);
        announceAssertive(message);
        if (error.transport) {
          state.connected = false;
          setStatus(`Disconnected: ${detail}`);
          setStale(
            "Showing the last loaded vault data; it may be stale. Reconnect and reload before editing."
          );
        } else {
          setStatus(`Connected — ${verb} failed`);
        }
        syncEngineState();
      }
    };
    let outcome;
    try {
      outcome = await commandDispatcher.dispatch({
        command: method,
        key: dispatchKey,
        targetId: target.nodeId,
        retryScope: state.retryScope,
        params,
        actorLabel: "browser-preview",
        onApplied: ({ result, preview }) => {
          const files =
            Array.isArray(result.files) && result.files.length > 0
              ? result.files
              : [
                  {
                    path: target.path,
                    before_revision: target.revision,
                    after_revision:
                      result.revision ||
                      (preview &&
                        preview.files &&
                        preview.files[0] &&
                        preview.files[0].after_revision),
                    changed: result.changed !== false,
                  },
                ];
          recordAppliedMutation(
            method,
            { ...result, files },
            { targetId: target.nodeId, label }
          );
        },
        refresh: async () => refreshPagedAfterLifecycle(target),
        onState,
      });
    } finally {
      if (state.lifecyclePending === pendingRef && !commandDispatcher.isPending(dispatchKey)) {
        settlePending();
      }
    }
    if (outcome.kind === "blocked") {
      settlePending();
      const message = `We couldn’t confirm the previous ${verb}. Check the file before trying again.`;
      reportLifecycleError(message);
      return outcome;
    }
    if (outcome.kind === "suppressed") {
      const stillPending = commandDispatcher.isPending(dispatchKey);
      if (!stillPending) settlePending();
      announce(`${label} is already in progress.`);
      return outcome;
    }
    settlePending();
    return outcome;
  }

  async function executeLifecycleCommand(commandId, intent, config) {
    const method = commandId === "node.reopen" ? "node.reopen" : "node.complete";
    const gatingTargetId = (() => {
      if (
        state.peekOpen &&
        currentPeekFrame() &&
        currentPeekFrame().model &&
        currentPeekFrame().model.node
      ) {
        return String(currentPeekFrame().model.node.id || "");
      }
      if (state.detail && state.detail.model && state.detail.model.node) {
        return String(state.detail.model.node.id || "");
      }
      const node = selectedNode();
      return node && node.id ? String(node.id) : "";
    })();
    const gating = lifecycleUnavailableReason(method, gatingTargetId);
    if (gating) {
      reportLifecycleError(gating);
      return { kind: "disabled", reason: gating };
    }
    let target;
    try {
      target = await resolveLifecycleTarget();
    } catch (error) {
      reportLifecycleError(error && error.message ? error.message : "Could not resolve the task.");
      return { kind: "failed", reason: error && error.message };
    }
    let effectiveIntent = intent;
    if (commandId === "node.complete" && config && config.source === "key") {
      const terminal =
        target.model.state && typeof target.model.state.isTerminal === "boolean"
          ? target.model.state.isTerminal
          : Boolean(target.node.is_terminal);
      effectiveIntent = terminal ? "reopen" : "complete";
    }
    const resolution = Modules.workspace.resolveLifecycle(target.model, effectiveIntent);
    if (!resolution.ok) {
      reportLifecycleError(resolution.reason);
      return { kind: "disabled", reason: resolution.reason, code: resolution.code };
    }
    const commandMethod =
      resolution.command || (effectiveIntent === "reopen" ? "node.reopen" : "node.complete");
    const stillGating = lifecycleUnavailableReason(commandMethod, target.nodeId);
    if (stillGating) {
      reportLifecycleError(stillGating);
      return { kind: "disabled", reason: stillGating };
    }
    state.lifecycleNotice = "";
    return performLifecycle(effectiveIntent, target, resolution, {});
  }

  function workflowEditingEnabled() {
    if (isConflictsRoute()) return false;
    const methods = capabilityMethods();
    if (!methods.includes("node.set_workflow_state")) return false;
    if (isPaged()) {
      const caps = state.capabilities || {};
      return caps.editing === true && methods.includes("mutations.retry_scope");
    }
    return Boolean(state.snapshot && state.snapshot.editing);
  }

  function workflowSurfaceReturnTarget(node, surface) {
    return {
      surface,
      viewId: (activeViewEntry() && activeViewEntry().id) || null,
      triggerId: `${surface}-state-trigger`,
      fieldId: null,
      fallbackOrder: ["heading", "next", "previous", "first", "primaryAction"],
    };
  }

  function workflowTargetSurface(node) {
    if (!isPaged()) return "view";
    if (state.peekOpen && currentPeekFrame()) {
      const frameNode = currentPeekFrame().model && currentPeekFrame().model.node;
      if (
        frameNode &&
        node &&
        (String(frameNode.id || "") === String(node.id || "") ||
          nodeKey(frameNode) === nodeKey(node))
      ) {
        return "peek";
      }
    }
    const route = state.route || {};
    if (
      (route.kind === "detail" || route.kind === "key") &&
      state.detail &&
      state.detail.model &&
      state.detail.model.node
    ) {
      const detailNode = state.detail.model.node;
      if (
        node &&
        (String(detailNode.id || "") === String(node.id || "") ||
          nodeKey(detailNode) === nodeKey(node))
      ) {
        return "detail";
      }
    }
    return "view";
  }

  function workflowTargetNode(target) {
    const explicitKey =
      target && typeof target.nodeKey === "string" && target.nodeKey
        ? target.nodeKey
        : null;
    const explicitId =
      target &&
      (typeof target.activeId === "string" && target.activeId
        ? target.activeId
        : Array.isArray(target.ids) && target.ids[0]
          ? String(target.ids[0])
          : "");
    if (explicitKey || explicitId) {
      const candidates = [];
      if (isPaged()) {
        if (state.peekOpen && currentPeekFrame()) {
          const frame = currentPeekFrame();
          if (frame.model && frame.model.node) candidates.push(frame.model.node);
          if (frame.node) candidates.push(frame.node);
        }
        const route = state.route || {};
        if (
          (route.kind === "detail" || route.kind === "key") &&
          state.detail &&
          state.detail.model &&
          state.detail.model.node
        ) {
          candidates.push(state.detail.model.node);
        }
      }
      for (const node of currentNodes()) candidates.push(node);
      for (let index = pagedFrames().length - 1; index >= 0; index -= 1) {
        const frame = pagedFrames()[index];
        if (frame && frame.model && frame.model.node) candidates.push(frame.model.node);
        if (frame && frame.node) candidates.push(frame.node);
      }
      if (state.detail && state.detail.model && state.detail.model.node) {
        candidates.push(state.detail.model.node);
      }
      for (const candidate of candidates) {
        if (!candidate) continue;
        if (explicitKey && nodeKey(candidate) === explicitKey) return candidate;
        if (explicitId && String(candidate.id || "") === explicitId) return candidate;
      }
      const byKey = explicitKey ? treeNodeByKey(explicitKey) : null;
      if (byKey) return byKey;
      const byId = explicitId ? findNodeById(explicitId) : null;
      if (byId) return byId;
      return null;
    }
    if (isPaged()) {
      if (state.peekOpen && currentPeekFrame()) {
        const frame = currentPeekFrame();
        if (frame.model && frame.model.node) return frame.model.node;
        if (frame.node) return frame.node;
      }
      const route = state.route || {};
      if (
        (route.kind === "detail" || route.kind === "key") &&
        state.detail &&
        state.detail.model &&
        state.detail.model.node
      ) {
        return state.detail.model.node;
      }
    }
    return contextNode() || selectedNode();
  }

  function workflowModelForNode(node) {
    if (!isPaged() || !node) return null;
    return fieldSurfaceModel("peek", node) || fieldSurfaceModel("detail", node);
  }

  function workflowStateInfoFor(node) {
    if (!node) {
      return { ok: false, reason: "Select a task before changing status.", states: [] };
    }
    const model = workflowModelForNode(node);
    if (model && model.workflow) {
      const workflow = model.workflow;
      const source = model.sourceText || node.path || "this file";
      if (!workflow.supported) {
        return {
          ok: false,
          reason: `Cannot change state: ${source} has an unsupported workflow declaration.`,
          states: [],
          workflow,
        };
      }
      let states = [];
      for (const value of [...(workflow.active || []), ...(workflow.terminal || [])]) {
        const text = String(value || "");
        if (text && !states.includes(text)) states.push(text);
      }
      if (states.length === 0 && node.keyword) states = [String(node.keyword)];
      if (states.length === 0) {
        return {
          ok: false,
          reason: `Cannot change state: ${source} declares no workflow states.`,
          states: [],
          workflow,
        };
      }
      return { ok: true, states, workflow };
    }
    const viewNodes = currentNodes().slice();
    if (!viewNodes.some((candidate) => candidate && nodeKey(candidate) === nodeKey(node))) {
      viewNodes.push(node);
    }
    const files = boardFiles().slice();
    const addFile = (entry) => {
      if (!entry || !entry.path) return;
      if (files.some((candidate) => candidate && candidate.path === entry.path)) return;
      files.push(entry);
    };
    if (model && model.file) {
      addFile({
        ...model.file,
        active_states: (model.workflow && model.workflow.active) || model.file.active_states,
        terminal_states: (model.workflow && model.workflow.terminal) || model.file.terminal_states,
        workflow_supported:
          model.workflow && typeof model.workflow.supported === "boolean"
            ? model.workflow.supported
            : model.file.workflow_supported,
      });
    }
    if (!isPaged() && state.snapshot && Array.isArray(state.snapshot.files)) {
      for (const entry of state.snapshot.files) addFile(entry);
    }
    const info = Modules.workspace.boardStateOptions(node, files, viewNodes);
    if (!info.ok) {
      return {
        ok: false,
        reason: info.reason || "Cannot change status for this item.",
        states: [],
        workflow: info.workflow || null,
      };
    }
    let states = Array.isArray(info.states) ? info.states.slice() : [];
    if (states.length === 0 && node.keyword) states = [String(node.keyword)];
    if (states.length === 0) {
      return {
        ok: false,
        reason: `Cannot change state: ${node.path || "this file"} declares no workflow states.`,
        states: [],
        workflow: info.workflow || null,
      };
    }
    return { ok: true, states, workflow: info.workflow || null };
  }

  function workflowStateUnavailableReason(node) {
    if (isConflictsRoute()) {
      return "Read-only conflicts view: changing status is not available.";
    }
    if (!state.connected) return "Not connected to the local service.";
    if (isPaged()) {
      const caps = state.capabilities || {};
      const methods = capabilityMethods();
      if (caps.editing !== true || !methods.includes("mutations.retry_scope")) {
        return "Vault is read-only; changing status is disabled.";
      }
      if (!methods.includes("node.set_workflow_state")) {
        return "Status changes are not available: this service does not provide node.set_workflow_state.";
      }
    } else {
      if (!(state.snapshot && state.snapshot.editing)) {
        return "Vault is read-only; changing status is disabled.";
      }
      if (!capabilityMethods().includes("node.set_workflow_state")) {
        return "Status changes are not available: this service does not provide node.set_workflow_state.";
      }
    }
    if (!state.retryScope) {
      return "Status changes are unavailable: the service did not provide a retry scope.";
    }
    if (state.stale) return "The view is stale; reload before changing the vault.";
    if (titleEditorActive()) return "Finish or cancel the active edit before changing status.";
    if (state.historyPending) {
      return "Wait for the active undo/redo step to finish before changing the vault.";
    }
    if (state.boardPending) return "Wait for the active board move to finish before changing status.";
    if (state.structurePending) {
      return "Wait for the active structure edit to finish before changing status.";
    }
    if (state.treePending) return "Wait for the active subtree edit to finish before changing status.";
    if (state.bulkPending) return "Wait for the active bulk action to finish before changing status.";
    if (composerPending() || composerOpen()) {
      return "Wait for the active capture to finish before changing status.";
    }
    if (titleSavePending()) return "Wait for the current save before changing status.";
    if (state.lifecyclePending) {
      return "Wait for the active status change to finish before changing status.";
    }
    if (!node) return "Select a task before changing status.";
    if (!String(node.id || "").trim()) {
      return "This item has no Org ID, so it cannot change status.";
    }
    if (node.archived) return "Cannot change status of an archived task.";
    const kind = String(node.kind || "").toLowerCase();
    if (kind === "note" || !String(node.keyword || "").trim()) {
      return "Only tasks with a workflow state can change status.";
    }
    const stateInfo = workflowStateInfoFor(node);
    if (!stateInfo.ok) return stateInfo.reason;
    if (
      !stateInfo.states.some(
        (candidate) => String(candidate || "") !== String(node.keyword || "")
      )
    ) {
      return "No other workflow states are available for this item.";
    }
    if (state.selectedKeys.length > 1) {
      return "Status changes support one task at a time; select one task.";
    }
    if (!revisionForNode(node, workflowTargetSurface(node))) {
      return "Cannot find the file revision for this item.";
    }
    return null;
  }

  function focusWorkflowTrigger(surface) {
    if (surface !== "detail" && surface !== "peek") return false;
    const root = surface === "peek" ? peekRegion : view;
    const trigger = findDescendant(
      root,
      (candidate) =>
        candidate &&
        typeof candidate.getAttribute === "function" &&
        candidate.getAttribute("data-workflow-trigger") === "true" &&
        candidate.getAttribute("data-field-surface") === surface
    );
    return Boolean(trigger && focusLiveElement(trigger, { preventScroll: true }));
  }

  function restoreWorkflowSurfaceFocus(surface, nodeId) {
    if (surface === "detail") {
      if (focusWorkflowTrigger("detail")) return;
      if (!view) return;
      const heading = findDescendant(
        view,
        (node) => node.classList && node.classList.contains("exp-detail-title")
      );
      if (heading) {
        if (typeof heading.setAttribute === "function") heading.setAttribute("tabindex", "-1");
        if (focusLiveElement(heading, { preventScroll: true })) return;
      }
      if (!state.peekOpen) restoreLifecycleFocus({ surface: "detail", nodeId: String(nodeId || "") });
      return;
    }
    if (surface === "peek") {
      if (focusWorkflowTrigger("peek")) return;
      restoreLifecycleFocus({ surface: "peek", nodeId: String(nodeId || "") });
    }
  }

  async function refreshAfterWorkflowState(node, surface) {
    const route = state.route || {};
    state.lastRefreshFailure = null;
    let ok = true;
    const nodeId = String(node.id || "");
    if (isPaged()) {
      const viewRoute =
        route.kind === "view" ||
        route.kind === "query" ||
        route.kind === "tag" ||
        (route.kind === "my-work" && route.tab !== "activity") ||
        route.kind === "saved-view";
      if (viewRoute) {
        const spec =
          Modules.workspace.routeQuerySpec(route, state.savedViews) ||
          (state.workspace && state.workspace.spec) ||
          null;
        if (spec) {
          ok = (await loadViewQuery(spec, { keepSelection: true, reload: true })) && ok;
        }
      } else if (route.kind === "detail" || route.kind === "key") {
        const target = route.kind === "key" ? { key: route.key } : { id: nodeId };
        ok = (await loadDetailTarget(target, { reload: true })) && ok;
      }
      if (state.peekOpen && currentPeekFrame()) {
        ok = (await loadPeekDetailFrame(currentPeekFrame(), { reload: true })) && ok;
      }
      if (!ok) throw state.lastRefreshFailure || new Error("refresh failed");
      state.connected = true;
      setStatus("Connected");
      if (!state.stale) setStale(null);
      if (surface === "detail" || surface === "peek") {
        restoreWorkflowSurfaceFocus(surface, nodeId);
      } else {
        const stillVisible = currentNodes().some(
          (candidate) => candidate && String(candidate.id || "") === nodeId
        );
        if (stillVisible) restoreSelectionToNodeId(nodeId);
      }
      const stillVisible = currentNodes().some(
        (candidate) => candidate && String(candidate.id || "") === nodeId
      );
      return { ok: true, movedOut: surface === "view" && !stillVisible };
    }
    await refreshSnapshot();
    if (surface === "view") restoreSelectionToNodeId(nodeId);
    return { ok: true, movedOut: false };
  }

  async function executeWorkflowStateChange(node, chosenState, options) {
    const stateValue = String(chosenState || "").trim();
    if (!stateValue) {
      const reason = "Choose a workflow state before changing status.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    if (String(node.keyword || "") === stateValue) {
      announce(`Already in ${stateValue}.`);
      return { kind: "noop", reason: `Already in ${stateValue}.` };
    }
    const method = "node.set_workflow_state";
    const reason = workflowStateUnavailableReason(node);
    if (reason) {
      announce(reason);
      return { kind: "disabled", reason };
    }
    const surface = workflowTargetSurface(node);
    const nodeId = String(node.id || "");
    const path = String(node.path || "");
    const revision = revisionForNode(node, surface);
    if (!path || !revision) {
      const message = "Cannot find the file revision for this item.";
      announce(message);
      return { kind: "failed", reason: message };
    }
    const title = node.title || "(untitled)";
    const params = {
      id: nodeId,
      state: stateValue,
      expected_revisions: { [path]: revision },
    };
    const dispatchKey = `${method}:${nodeId}`;
    const label = "Set status";
    const pendingRef = {
      method,
      id: nodeId,
      key: dispatchKey,
      saving: false,
      target: { surface, nodeId, node },
    };
    state.lifecyclePending = pendingRef;
    updateLifecyclePendingDom(true, pendingRef.target);
    clearLifecycleFeedback();
    const settlePending = () => {
      if (state.lifecyclePending === pendingRef) state.lifecyclePending = null;
      updateLifecyclePendingDom(false, pendingRef.target);
    };
    let movedOut = false;
    const onState = Modules.dispatcher.createCommandFeedbackHandler(commandFeedbackReporter, {
      politeAnnouncements: ["stale", "retry-conflict", "uncertain", "failed"],
      staleMessage:
        "This file changed since this snapshot. Nothing was saved. Reload to continue.",
      staleStatus: "Connected — stale status change",
      retryConflictMessage: `${label} was refused by a retry conflict; reload before trying again.`,
      retryConflictStatus: "Connected — status retry conflict",
      uncertainMessage:
        "We couldn’t confirm the status change. Check the file before trying again.",
      uncertainStatus: "Connected — uncertain status change",
      activity: "status change",
      subject: label,
      refreshFailedMessage:
        "Status changed, but reloading the vault failed. Reconnect and reload before trying again.",
      failedMessage: (feedback, shared) => `${label} failed: ${shared.detail}`,
      failedStatus: "Connected — status change failed",
      onPending: (feedback, phase) => {
        state.lifecyclePending = pendingRef;
        pendingRef.saving = phase === "saving";
        updateLifecyclePendingDom(true, pendingRef.target);
        if (phase === "saving") setLifecycleFeedback("Saving…", "info");
      },
      onAcknowledged: () => {
        state.lifecyclePending = pendingRef;
        pendingRef.saving = false;
        updateLifecyclePendingDom(true, pendingRef.target);
        setLifecycleFeedback(`${label} accepted; refreshing the current vault…`, "info");
      },
      onConfirmed: (feedback) => {
        settlePending();
        const result = feedback.result || {};
        if (result.changed === false) {
          setLifecycleFeedback("No change; reloaded current vault.", "info");
          announce("No change.");
          return;
        }
        const previous = result.previous_state || node.keyword || "";
        const nextState = result.state || stateValue;
        const message = `Moved “${title}” to ${nextState}.${movedOut ? " Moved out of this view." : ""}`;
        setLifecycleFeedback(message, "success");
        announce(message);
        const topUndo = historyStore ? historyStore.peekUndo() : null;
        showLifecycleToast({
          title: `Moved “${title}”`,
          body: previous && nextState ? `State ${previous} → ${nextState}` : "",
          actionLabel: "Undo",
          historyEntryId: topUndo ? topUndo.id : null,
        });
      },
      beforeFailure: (_phase, _feedback, shared) => {
        settlePending();
        setLifecycleFeedback(shared.message, "danger");
      },
      afterFailure: () => {
        restoreWorkflowSurfaceFocus(surface, nodeId);
        syncEngineState();
      },
    });
    let outcome;
    try {
      outcome = await commandDispatcher.dispatch({
        command: method,
        key: dispatchKey,
        targetId: nodeId,
        retryScope: state.retryScope,
        params,
        actorLabel: "browser-preview",
        onApplied: ({ result }) => {
          recordAppliedMutation(
            method,
            {
              ...result,
              files: normalizeFieldResultFiles(result, path, revision),
            },
            { targetId: nodeId, label }
          );
        },
        refresh: async () => {
          const info = await refreshAfterWorkflowState(node, surface);
          if (info && info.movedOut) movedOut = true;
          return info && info.ok === false ? false : isPaged() ? state.workspace || state.detail || true : state.snapshot || true;
        },
        onState,
      });
    } finally {
      if (state.lifecyclePending === pendingRef && !commandDispatcher.isPending(dispatchKey)) {
        settlePending();
      }
    }
    if (outcome.kind === "blocked") {
      settlePending();
      const message =
        "We couldn’t confirm the previous status change. Check the file before trying again.";
      reportLifecycleError(message);
      restoreWorkflowSurfaceFocus(surface, nodeId);
      return outcome;
    }
    if (outcome.kind === "suppressed") {
      announce("A status change is already in progress.");
      return outcome;
    }
    settlePending();
    return outcome;
  }

  function executeWorkflowStateCommand(target, config) {
    const node = workflowTargetNode(target);
    const reason = workflowStateUnavailableReason(node);
    if (reason) {
      announce(reason);
      return { kind: "disabled", reason };
    }
    const args = (config && config.args) || {};
    if (typeof args.state === "string" && args.state) {
      return executeWorkflowStateChange(node, args.state, {
        source: (config && config.source) || "key",
      });
    }
    const info = workflowStateInfoFor(node);
    if (!info.ok) {
      announce(info.reason);
      return { kind: "disabled", reason: info.reason };
    }
    const current = String(node.keyword || "");
    const options = info.states.map((state) => ({
      id: state,
      label: state === current ? `${state} (current)` : state,
      args: { state },
    }));
    const surface = workflowTargetSurface(node);
    const returnTarget =
      surface === "detail" || surface === "peek"
        ? workflowSurfaceReturnTarget(node, surface)
        : currentReturnTarget();
    return openBoardPicker(
      "node.set_workflow_state",
      node,
      `Move “${node.title || "(untitled)"}” to status`,
      options,
      returnTarget
    );
  }

  function buildWorkflowControl(node, surface, model) {
    const reason = isPaged()
      ? workflowStateUnavailableReason(node)
      : state.snapshot && state.snapshot.editing
        ? workflowStateUnavailableReason(node)
        : "Vault is read-only; changing status is disabled.";
    const labelText = Modules.workspace.stateLabel(node);
    const label = "State";
    const id = `${surface}-state-trigger`;
    const trigger = ExpDom.h(doc, "button", {
      type: "button",
      class: "exp-property-trigger exp-workflow-trigger",
      id,
      "data-field-trigger": "state",
      "data-workflow-trigger": "true",
      "data-field-surface": surface,
      "aria-label": reason
        ? `${label}: ${labelText}. ${reason}`
        : `Change state: ${labelText}`,
      title: reason || "Change state (s)",
      disabled: reason ? true : undefined,
      on: {
        click: (event) => {
          if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          if (reason) {
            announce(reason);
            return;
          }
          dispatchPointerCommand(
            "node.set_workflow_state",
            {
              kind: "nodes",
              ids: [String(node.id || "")],
              activeId: String(node.id || ""),
              nodeKey: nodeKey(node),
              selectedIds: state.selectedKeys.slice(),
              count: 1,
              surface,
            },
            {}
          );
        },
      },
    });
    trigger.append(ExpDom.statusGlyph(doc, node, { size: 14 }));
    trigger.append(ExpDom.h(doc, "span", { class: "exp-btn-label", text: labelText }));
    return trigger;
  }

  function relativeCreateTargetNode(target, commandId) {
    if (isPaged()) {
      if (state.peekOpen && currentPeekFrame()) {
        const frame = currentPeekFrame();
        if (frame && frame.model && frame.model.node) return frame.model.node;
      }
      if (
        state.route &&
        (state.route.kind === "detail" || state.route.kind === "key") &&
        state.detail &&
        state.detail.model &&
        state.detail.model.node
      ) {
        return state.detail.model.node;
      }
    }
    const direct = structureTargetNode(target);
    if (direct) return direct;
    const context = contextNode();
    if (context) return context;
    return null;
  }

  function executeRelativeCreate(commandId, target, config) {
    if (!registry || !Modules.commands || !Modules.composer) {
      announce("Creating sibling tasks is not available from this service yet.");
      return { kind: "disabled", reason: "Creating sibling tasks is not available from this service yet." };
    }
    const command = registry.get(commandId);
    const status = command
      ? Modules.commands.commandStatus(command, engine ? engine.getContext() : {})
      : { enabled: false, reason: "This command is not registered." };
    if (!status.enabled) {
      const reason = status.reason || "Creating sibling tasks is not available.";
      announce(reason);
      return { kind: "disabled", reason };
    }
    const reason = relativeCreateDisabledReason();
    if (reason) {
      announce(reason);
      return { kind: "disabled", reason };
    }
    const node = relativeCreateTargetNode(target, commandId);
    if (!node) {
      const message = "Select a task before creating a sibling or sub-task.";
      announce(message);
      return { kind: "disabled", reason: message };
    }
    const path = String(node.path || "");
    if (!path) {
      const message = "Cannot determine the Org file for the selected item.";
      announce(message);
      return { kind: "disabled", reason: message };
    }
    const isFileNode =
      Number(node.level) <= 0 || String(node.kind || "").toLowerCase() === "file";
    if (!isFileNode && !String(node.id || "").trim()) {
      const message =
        "The selected item has no Org ID; relative task creation requires an identified headline and no changes were written.";
      announce(message);
      return { kind: "disabled", reason: message };
    }
    const intents = {
      "task.createSiblingBelow": "sibling-below",
      "task.createSiblingAbove": "sibling-above",
      "task.createSubtask": "subtask",
      "task.createSubtaskFromDetail": "subtask-detail",
    };
    const placements = {
      "task.createSiblingBelow": "after",
      "task.createSiblingAbove": "before",
      "task.createSubtask": "last_child",
      "task.createSubtaskFromDetail": "last_child",
    };
    const intent = intents[commandId];
    const placement = isFileNode ? "end_of_file" : placements[commandId];
    const anchorState = String(
      node.keyword || (node.state && node.state.keyword) || ""
    );
    const anchorTerminal =
      typeof node.is_terminal === "boolean"
        ? node.is_terminal
        : Boolean(node.state && node.state.isTerminal);
    const file = relativeFileMetadata(path, isFileNode ? node : null);
    if (
      file &&
      (file.workflow_supported === false ||
        !Array.isArray(file.active_states) ||
        file.active_states.length === 0)
    ) {
      const message =
        file.workflow_supported === false
          ? `Cannot create a task in ${path}: its workflow is unsupported; no changes were written.`
          : `Cannot create a task in ${path}: its workflow declares no active state; no changes were written.`;
      announce(message);
      return { kind: "disabled", reason: message };
    }
    const relative = {
      intent,
      placement,
      anchorId: isFileNode ? null : String(node.id),
      anchorTitle: isFileNode ? node.title || path : node.title || "(untitled)",
      anchorPath: path,
      anchorLevel: Number(node.level) || 0,
      anchorState,
      anchorTerminal,
    };
    return openComposer({
      source: config.source || "key",
      returnTarget: config.source === "pointer" ? currentReturnTarget() : currentReturnTarget(),
      relative,
    });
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
        "help.remap.open",
        "keymap.edit",
        "modal.cancel",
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
          let invocation;
          state.commandReturnTarget = opener || null;
          try {
            invocation = engine.invoke(outcome.commandId, {
              source: "palette",
              target: engine.targetFor(outcome.commandId, 1),
              args: {},
            });
          } finally {
            state.commandReturnTarget = null;
          }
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
      case "help.remap.open":
      case "keymap.edit":
        openKeymapDialog({
          triggerId:
            config.args && typeof config.args.triggerId === "string"
              ? config.args.triggerId
              : null,
        });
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
      case "search.openHit": {
        if (!isPaged()) return;
        const hitId = config.args && config.args.id ? String(config.args.id) : "";
        if (!hitId) return;
        state.returnView = {
          url: state.route ? state.route.url : "/search",
          selectedId: state.pendingSelectId || null,
        };
        return navigate(Modules.workspace.idPath(hitId));
      }
      case "search.open": {
        if (!isPaged()) {
          announce("Search is not available from this service yet.");
          return;
        }
        if (!(state.capabilities && Array.isArray(state.capabilities.methods) && state.capabilities.methods.includes("search.query"))) {
          announce("Search requires the search.query read method.");
          return;
        }
        return navigate("/search").then(() => {
          const input = view && view.querySelector ? view.querySelector("#search-input") : null;
          if (input && typeof input.focus === "function") input.focus();
        });
      }
      case "search.loadMore": {
        if (isPaged()) return runSearch({ append: true });
        return;
      }
      case "filter.focus":
      case "view.filter.open": {
        if (isPaged()) {
          focusFilterInput();
          return;
        }
        announce(`${command ? command.title : "Filter"} is not available from this service yet.`);
        return;
      }
      case "view.display.open": {
        if (isPaged()) {
          openDisplayDialog();
          return;
        }
        announce("Display options are not available from this service yet.");
        return;
      }
      case "view.save": {
        if (isPaged()) {
          openSaveViewDialog();
          return;
        }
        return;
      }
      case "view.loadMore": {
        if (isPaged()) return loadMoreView();
        return;
      }
      case "view.query": {
        if (!isPaged()) {
          announce("Query view is not available from this service yet.");
          return;
        }
        const rawQuery = config.args && config.args.query ? String(config.args.query).trim() : "";
        if (!rawQuery) {
          announce(":query requires a query string.");
          return;
        }
        if (!invalidateQueryScopedState("the view query changed")) return;
        state.filterText = rawQuery;
        const current = state.route;
        if (current && ["view", "query", "tag", "my-work", "saved-view"].includes(current.kind)) {
          replaceRouteQuery({ filter: rawQuery });
          const spec = Modules.workspace.routeQuerySpec(state.route, state.savedViews);
          if (spec) {
            renderPagedFilterBar();
            return loadViewQuery(spec, { keepSelection: false });
          }
        }
        return navigate(`/tasks?filter=${encodeURIComponent(rawQuery)}`);
      }
      case "settings.open": {
        if (isPaged()) return navigate("/settings");
        announce("Settings are not available from this service yet.");
        return;
      }
      case "modal.cancel": {
        if (state.deleteConfirm) {
          resolveDeleteConfirm(false);
          return;
        }
        if (state.structurePicker) {
          closeModal({
            restoreFocus: config.source !== "key",
            closeLayer: config.source !== "key",
          });
          return;
        }
        if (state.keymapDialogs.length > 0) {
          const layerId =
            target && target.kind === "layer" && target.layerId !== undefined
              ? target.layerId
              : null;
          closeKeymapDialog({
            layerId,
            closeLayer: config.source !== "key",
            restoreFocus: config.source !== "key",
          });
          return;
        }
        if (state.bulkDialog) {
          if (state.bulkDialog.phase === "applying" || state.bulkDialog.phase === "refreshing") {
            announce("A bulk action is in progress; wait for the receipt.");
            return;
          }
          closeBulkDialog({
            restoreFocus: true,
            closeLayer: config.source !== "key",
          });
          return;
        }
        if (state.selectionDialog) {
          closeSelectionDialog({ restoreFocus: true, closeLayer: config.source !== "key" });
          return;
        }
        const top = engine && typeof engine.topLayer === "function" ? engine.topLayer() : null;
        if (top && top.kind === "picker" && top.data && top.data.menu) {
          if (top.data.menu === "view-export") {
            closeViewExportSubmenu({ closeLayer: false, restoreFocus: false, closeLayers: false });
          } else if (top.data.menu === "context") {
            closeContextMenu({ closeLayer: config.source !== "key", restoreFocus: true });
          } else {
            closeViewMenu({ closeLayer: false, closeLayers: false, restoreFocus: false });
          }
          return;
        }
        if (isPaged()) {
          closeModal({
            restoreFocus: config.source !== "key",
            closeLayer: config.source !== "key",
          });
          return;
        }
        return;
      }
      case "app.escape": {
        if (isPaged() && state.filterText.trim()) {
          applyViewFilter("");
          if (view) {
            if (typeof view.focus === "function") {
              if (typeof view.getAttribute === "function" && view.getAttribute("tabindex") === null) {
                view.setAttribute("tabindex", "-1");
              }
              view.focus();
            }
          }
          return;
        }
        return;
      }
      case "peek.toggle": {
        if (!isPaged()) return;
        const keyArg = config.args && config.args.nodeKey ? String(config.args.nodeKey) : "";
        if (state.peekOpen && !keyArg) {
          closePeek({ restoreFocus: true });
          return;
        }
        const node = keyArg
          ? currentNodes().find((candidate) => nodeKey(candidate) === keyArg || itemId(candidate) === keyArg) || null
          : selectedNode() || (state.detail && state.detail.model ? state.detail.model.node : null);
        if (!node) {
          announce("Select a task before opening Peek.");
          return;
        }
        openPeekForNode(node);
        return;
      }
      case "peek.open": {
        if (!isPaged()) return;
        const keyArg = config.args && config.args.nodeKey ? String(config.args.nodeKey) : "";
        const node = keyArg
          ? currentNodes().find((candidate) => nodeKey(candidate) === keyArg || itemId(candidate) === keyArg) || null
          : selectedNode() || (state.detail && state.detail.model ? state.detail.model.node : null);
        if (!node) {
          announce("Select a task before opening Peek.");
          return;
        }
        openPeekForNode(node);
        return;
      }
      case "peek.close": {
        if (!isPaged()) return;
        closePeek({
          restoreFocus: config.source !== "key",
          closeLayer: config.source !== "key",
        });
        return;
      }
      case "peek.back": {
        if (!isPaged()) return;
        backPeekFrame();
        return;
      }
      case "detail.open": {
        if (isPaged()) {
          const explicitId = (config.args && config.args.id) || (target && target.ids && target.ids[0]);
          const node = selectedNode();
          if (node && (!explicitId || String(node.id || "") === String(explicitId))) {
            openDetailForNode(node);
            return;
          }
          if (explicitId) {
            state.returnView = {
              url: state.route ? state.route.url : "/tasks",
              selectedId: state.pendingSelectId || null,
            };
            return navigate(Modules.workspace.idPath(explicitId));
          }
          announce("Select a task with a stable ID before opening detail.");
          return;
        }
        return;
      }
      case "detail.close": {
        if (!isPaged()) return;
        goBackFromDetail();
        return;
      }
      case "view.goInbox":
      case "view.goMyWork":
      case "view.goTriage":
      case "view.goAllTasks":
      case "view.goBacklog":
      case "view.goProjects":
      case "view.goViews":
      case "view.goCycles":
      case "view.goRoadmap": {
        if (!isPaged()) {
          announce(`${command ? command.title : "Navigation"} is not available from this service yet.`);
          return;
        }
        const targets = {
          "view.goInbox": "/inbox",
          "view.goMyWork": "/my-work",
          "view.goTriage": "/triage",
          "view.goAllTasks": "/tasks",
          "view.goBacklog": "/backlog",
          "view.goProjects": "/projects",
          "view.goViews": "/views",
          "view.goCycles": "/cycles",
          "view.goRoadmap": "/roadmap",
        };
        return navigate(targets[commandId]);
      }
      case "selection.activate": {
        if (blockSelectionWhileEditing()) return;
        const keyArg = config.args && config.args.nodeKey;
        const sourceNodes = isPaged() ? currentNodes() : state.snapshot ? state.snapshot.nodes : [];
        const node = keyArg ? sourceNodes.find((entry) => nodeKey(entry) === keyArg) : null;
        if (!node) return;
        state.selectedKey = keyArg;
        state.editNotice = "";
        setTitleFeedback("");
        if (editTitle && !titleEditorActive()) editTitle.value = node.title;
        if (isPaged()) {
          refreshPagedSelectionDom();
          updatePagedControls();
          syncEngineState();
        } else {
          renderView();
          updateEditPanel();
        }
        if (!focusNodeByKey(keyArg)) focusActiveOrView();
        return;
      }
      case "view.exportCsv":
        return executeExport("csv");
      case "view.exportMarkdown":
        return executeExport("markdown");
      case "view.select": {
        if (blockSelectionWhileEditing("Finish or cancel title editing before changing views.")) return;
        const viewId =
          (config.args && config.args.viewId) ||
          (target && target.viewId) ||
          state.activeView;
        if (isPaged()) {
          const targetPath = routeForCommandLineView(viewId);
          if (!targetPath) {
            announce(`View “${viewId}” was not found.`);
            return;
          }
          return navigate(targetPath);
        }
        if (!state.snapshot || !state.snapshot.views.some((entry) => entry.id === viewId)) {
          announce("That view is not in the current snapshot.");
          return;
        }
        state.activeView = viewId;
        clearSelectionState();
        renderTabs();
        renderView();
        updateEditPanel();
        focusActiveOrView();
        return;
      }
      case "vault.reload":
        return reloadVault();
      case "layout.toggle":
        if (blockSelectionWhileEditing("Finish or cancel title editing before changing layout.")) return;
        if (isPaged()) {
          togglePagedLayout();
          return;
        }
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
        if (blockSelectionWhileEditing()) return;
        if (state.bulkPending) {
          const reason = "A bulk action is in progress; wait for its receipt.";
          announce(reason);
          return { kind: "disabled", reason };
        }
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
        const previousCount = selected.length;
        const order = (state.selectionOrder || []).slice();
        let touched = 0;
        for (let offset = 0; offset < count; offset += 1) {
          const entry = entries[start + offset];
          if (!entry) break;
          const index = selected.indexOf(entry.id);
          if (index >= 0) {
            selected.splice(index, 1);
            const orderIndex = order.indexOf(entry.id);
            if (orderIndex >= 0) order.splice(orderIndex, 1);
            state.selectionMeta.delete(entry.id);
          } else {
            selected.push(entry.id);
            if (!order.includes(entry.id)) order.push(entry.id);
            rememberSelectionNode(entry.node);
          }
          touched += 1;
        }
        if (touched === 0) return;
        const nextAnchor =
          !state.anchorKey || previousCount === 0 ? entries[start].id : state.anchorKey;
        setSelectionIds(selected, {
          keepOrder: true,
          order: order.filter((id) => selected.includes(id)).concat(
            selected.filter((id) => !order.includes(id))
          ),
          anchorId: nextAnchor,
        });
        if (state.selectedKey === null) {
          state.selectedKey = entries[start].key;
          if (!titleEditorActive()) editTitle.value = entries[start].node.title;
        }
        refreshSelectionSurface();
        focusActiveOrView();
        const noun = state.selectedKeys.length === 1 ? "item" : "items";
        announce(`Selection: ${state.selectedKeys.length} ${noun}.`);
        return;
      }
      case "selection.range": {
        if (blockSelectionWhileEditing()) return;
        if (state.bulkPending) {
          const reason = "A bulk action is in progress; wait for its receipt.";
          announce(reason);
          return { kind: "disabled", reason };
        }
        const node = selectedNode();
        const anchor =
          state.anchorKey || (node ? itemId(node) : null);
        const activeId = node ? itemId(node) : null;
        if (!anchor || !activeId || !selectRange(anchor, activeId)) {
          announce("Select a row first to establish the range anchor.");
          return;
        }
        refreshSelectionSurface();
        focusActiveOrView();
        announce(`Selection: ${state.selectedKeys.length} items.`);
        return;
      }
      case "selection.selectAll": {
        return handleSelectAllCommand(config);
      }
      case "selection.clear": {
        clearSelectionState();
        if (state.contextMenu) closeContextMenu({ restoreFocus: false, closeLayer: true });
        refreshSelectionSurface();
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
          if (activeId && state.selectedKeys.length === 0) {
            if (node) rememberSelectionNode(node);
            setSelectionIds([activeId], { anchorId: activeId });
          }
          announce("Visual mode.");
        } else {
          announce("Normal mode.");
        }
        refreshSelectionSurface();
        focusActiveOrView();
        return;
      }
      case "bulk.setStatus":
      case "bulk.setPriority":
      case "bulk.setTags":
      case "bulk.setScheduled":
      case "bulk.setDeadline":
      case "bulk.setEffort":
      case "bulk.setEnergy":
      case "bulk.archive":
      case "bulk.delete":
        return openBulkActionDialog(commandId);
      case "selection.extendNext":
      case "selection.extendPrevious": {
        if (blockSelectionWhileEditing()) return;
        if (state.bulkPending) {
          const reason = "A bulk action is in progress; wait for its receipt.";
          announce(reason);
          return { kind: "disabled", reason };
        }
        const entries = visibleEntries();
        const index = currentIndex();
        if (index < 0 || entries.length === 0) return;
        const delta = commandId === "selection.extendNext" ? 1 : -1;
        const next = Math.max(0, Math.min(entries.length - 1, index + delta));
        const targetEntry = entries[next];
        state.selectedKey = targetEntry.key;
        if (!titleEditorActive()) editTitle.value = targetEntry.node.title;
        const anchor =
          state.anchorKey || entries[index].id;
        state.anchorKey = anchor;
        selectRange(anchor, targetEntry.id);
        refreshSelectionSurface();
        if (!focusNodeByKey(targetEntry.key)) focusActiveOrView();
        return;
      }
      case "node.delete":
        return executeDeleteSubtree(target, config);
      case "node.duplicate_subtree":
        return executeDuplicateSubtree(target, config);
      case "clipboard.copyText":
        return executeCopyTaskText(target, config);
      case "node.create":
        return openComposer({
          source: config.source || "key",
          returnTarget: currentReturnTarget(),
        });
      case "task.createSiblingBelow":
      case "task.createSiblingAbove":
      case "task.createSubtask":
      case "task.createSubtaskFromDetail":
        return executeRelativeCreate(commandId, target, config);
      case "node.set_workflow_state": {
        const onTaskSurface =
          isPaged() &&
          (state.peekOpen ||
            (state.route &&
              (state.route.kind === "detail" || state.route.kind === "key")));
        if (onTaskSurface || currentLayout() !== "board") {
          return executeWorkflowStateCommand(target, config);
        }
        return executeBoardStateCommand(target, config);
      }
      case "node.set_rank":
        return executeBoardRankCommand(target, config);
      case "node.reorderColumnLeft":
        return executeBoardColumnMove(-1, target, config);
      case "node.reorderColumnRight":
        return executeBoardColumnMove(1, target, config);
      case "node.edit_title":
        return executeEditTitle(target, config);
      case "node.edit_body":
        return executeFieldCommand("body", target, config);
      case "node.set_priority":
        return executeFieldCommand("priority", target, config);
      case "node.set_tags":
        return executeFieldCommand("tags", target, config);
      case "node.set_deadline":
        return executeFieldCommand("deadline", target, config);
      case "node.schedule":
        return executeFieldCommand("scheduled", target, config);
      case "node.set_effort":
        return executeFieldCommand("effort", target, config);
      case "node.set_energy":
        return executeFieldCommand("energy", target, config);
      case "fold.toggle":
        return executeFoldToggle(config, target);
      case "node.promote_subtree":
      case "node.demote_subtree":
      case "node.reorder_subtree":
      case "node.set_parent":
        return executeStructureCommand(commandId, target, config);
      case "drag.cancel":
        return cancelDrag({ announce: false });
      case "node.complete":
        return executeLifecycleCommand("node.complete", "complete", config);
      case "node.reopen":
        return executeLifecycleCommand("node.reopen", "reopen", config);
      case "edit.undo":
        return executeHistoryStep("undo");
      case "edit.redo":
        return executeHistoryStep("redo");
      case "editor.commit": {
        if (state.fieldEditor) return saveFieldEditor();
        if (composerOpen()) return submitComposer();
        const innerTarget = engine ? engine.targetFor("node.edit_title", 1) : target;
        return executeCommand("node.edit_title", innerTarget, {
          source: config.source || "key",
          args: { action: "commit" },
        });
      }
      case "editor.cancel": {
        if (state.fieldEditor) return cancelFieldEditor({ source: config.source || "pointer" });
        if (composerOpen()) {
          handleComposerCancel(config.args || {});
          return;
        }
        if (titleSavePending()) {
          const message = "Save in progress; wait for the result before cancelling.";
          announce(message);
          return { kind: "save-in-progress", message };
        }
        const node = state.inlineEditor ? inlineEditorNode() : selectedNode();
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
        const keptDraft = dirty && draft !== original && draft !== "";
        let persisted = false;
        if (node) {
          const nodeId = itemId(node);
          if (keptDraft) {
            state.localDrafts.set(nodeId, draft);
            persisted = Boolean(flushEditDraft(node, draft, {}));
          } else {
            state.localDrafts.delete(nodeId);
            cancelDraftTimer();
            if (storage() && currentDraftStore()) clearEditDraft(nodeId);
          }
        }
        editTitle.value = original;
        state.editNotice = keptDraft
          ? persisted
            ? "Draft saved locally; press e to recover it."
            : "Draft kept in this session; press e to recover it."
          : "";
        if (state.inlineEditor) {
          closeInlineEditorState({ render: true });
        }
        updateEditPanel();
        announce(
          keptDraft
            ? persisted
              ? "Edit cancelled; draft saved locally."
              : "Edit cancelled; draft kept in this session."
            : "Edit cancelled."
        );
        return;
      }
      default: {
        const title = command ? command.title : commandId;
        announce(`${title} is not available in this preview yet.`);
      }
    }
  }

  function pagedCapabilities() {
    const caps = state.capabilities || {};
    const methods = Array.isArray(caps.methods) ? caps.methods : [];
    const conflictsRoute = isConflictsRoute();
    const board = pagedBoardEditingEnabled();
    const limitedWriting =
      pagedTitleEditingEnabled() ||
      pagedFieldEditingEnabled() ||
      pagedStructureEditingEnabled() ||
      board;
    const captureService = pagedCaptureServiceEnabled();
    return {
      exportCsv: !conflictsRoute && Boolean(Modules.exportModule),
      exportMarkdown: !conflictsRoute && Boolean(Modules.exportModule),
      palette: true,
      help: true,
      commandLine: true,
      reload: true,
      editing: !conflictsRoute,
      navigation: true,
      selection: !conflictsRoute,
      layout: !conflictsRoute,
      visual: !conflictsRoute,
      undo: !conflictsRoute && historyCapability("undo"),
      redo: !conflictsRoute && historyCapability("redo"),
      search: !conflictsRoute && methods.includes("search.query"),
      filter: !conflictsRoute,
      display: !conflictsRoute,
      saveView: !conflictsRoute,
      quickOpen: false,
      goRoutes: true,
      create: !conflictsRoute && captureService,
      createTask:
        !conflictsRoute &&
        (captureCreateAvailable("node.create") ||
          !state.capabilities ||
          state.capabilities.editing !== true),
      template: false,
      settings: true,
      workflow: !conflictsRoute && workflowEditingEnabled(),
      complete:
        !conflictsRoute &&
        (pagedCompleteEnabled() ||
          !state.capabilities ||
          state.capabilities.editing !== true),
      priority: !conflictsRoute && pagedFieldCommandAvailable("node.set_priority"),
      scheduled: !conflictsRoute && pagedFieldCommandAvailable("node.set_scheduled"),
      deadline: !conflictsRoute && pagedFieldCommandAvailable("node.set_deadline"),
      reminders: !limitedWriting,
      tags: !conflictsRoute && pagedFieldCommandAvailable("node.set_tags"),
      effort: !conflictsRoute && pagedFieldCommandAvailable("node.set_effort"),
      energy: !conflictsRoute && pagedFieldCommandAvailable("node.set_energy"),
      links: !limitedWriting,
      relate: !limitedWriting,
      move: structureMethodEnabled("node.set_parent"),
      rank: board ? boardMethodEnabled("node.set_rank") : !limitedWriting,
      promote: structureMethodEnabled("node.promote_subtree"),
      demote: structureMethodEnabled("node.demote_subtree"),
      reorder: structureMethodEnabled("node.reorder_subtree"),
      delete:
        !conflictsRoute &&
        (treeMethodEnabled("node.delete_subtree") ||
          (treeMethodEnabled("node.delete") && !capabilityMethods().includes("node.delete_subtree"))),
      duplicate: !conflictsRoute && treeMethodEnabled("node.duplicate_subtree"),
      copyText: !conflictsRoute,
      archive: !limitedWriting,
      triage: !limitedWriting,
      inbox: !limitedWriting,
      fold: !conflictsRoute,
      bodyEdit: !conflictsRoute && pagedFieldCommandAvailable("node.edit_body"),
      bulk: !conflictsRoute && pagedBulkBaseEnabled(),
      peek: true,
      detail: true,
    };
  }

  function vaultIdentity() {
    const caps = state.capabilities || {};
    return caps.vault_id || caps.vault || (state.snapshot && state.snapshot.vault) || "default";
  }

  function deviceKey(name) {
    return `exponential.web.${name}.${Modules.workspace.normalizeVaultStorageKey(vaultIdentity())}`;
  }

  function activeVaultStorageValue() {
    return String(vaultIdentity());
  }

  function applyPreferenceAttributes(preferences) {
    if (!doc.documentElement || typeof doc.documentElement.setAttribute !== "function") return;
    const prefs = preferences && typeof preferences === "object" ? preferences : {};
    const theme =
      prefs.theme === "light" || prefs.theme === "dark"
        ? prefs.theme
        : win && typeof win.matchMedia === "function" &&
            win.matchMedia("(prefers-color-scheme: light)").matches
          ? "light"
          : "dark";
    const density = prefs.density === "dense" ? "dense" : "comfortable";
    doc.documentElement.setAttribute("data-theme", theme);
    doc.documentElement.setAttribute("data-density", density);
    if (prefs.textSize === "13" || prefs.textSize === "16") {
      doc.documentElement.setAttribute("data-text-size", prefs.textSize);
    } else if (typeof doc.documentElement.removeAttribute === "function") {
      doc.documentElement.removeAttribute("data-text-size");
    }
  }

  function loadVaultPreferences() {
    const store = storage();
    if (!store) {
      applyPreferenceAttributes(null);
      return;
    }
    const key = deviceKey("preferences");
    let raw = null;
    try {
      raw = store.getItem(key);
    } catch (error) {
      raw = null;
    }
    if (!raw) {
      try {
        const legacy = store.getItem("exponential.web.preferences");
        if (legacy) {
          const parsed = JSON.parse(legacy);
          if (parsed && typeof parsed === "object") {
            store.setItem(key, JSON.stringify(parsed));
            raw = JSON.stringify(parsed);
            if (typeof store.removeItem === "function") {
              store.removeItem("exponential.web.preferences");
            }
          }
        }
      } catch (error) {
        raw = null;
      }
    }
    let parsed = null;
    if (raw) {
      try {
        const candidate = JSON.parse(raw);
        if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) parsed = candidate;
      } catch (error) {
        parsed = null;
      }
    }
    try {
      store.setItem("exponential.web.active-vault", activeVaultStorageValue());
    } catch (error) {
      // Best effort active-vault pointer for boot-time preference application.
    }
    applyPreferenceAttributes(parsed);
  }

  function loadDeviceData(name, fallbackValue) {
    const store = storage();
    if (!store) return fallbackValue;
    try {
      const raw = store.getItem(deviceKey(name));
      if (!raw) return fallbackValue;
      const parsed = JSON.parse(raw);
      return parsed === null || parsed === undefined ? fallbackValue : parsed;
    } catch (error) {
      return fallbackValue;
    }
  }

  function saveDeviceData(name, value) {
    const store = storage();
    if (!store) return false;
    try {
      store.setItem(deviceKey(name), JSON.stringify(value));
      return true;
    } catch (error) {
      return false;
    }
  }

  function displayKeyForRoute(route) {
    const current = route || state.route;
    if (!current) return "default";
    if (current.kind === "view") return `view:${current.viewId}`;
    if (current.kind === "saved-view") return `saved:${current.viewId}`;
    if (current.kind === "my-work") return `my-work:${current.tab}`;
    if (current.kind === "tag") return `tag:${current.tag}`;
    if (current.kind === "query") return `query:${current.name}`;
    return current.path || "default";
  }

  function ensureKeymapPreferences() {
    if (!keymap || !Modules.remap) return state.keymapPrefs;
    const vault = vaultIdentity();
    const prefs = state.keymapPrefs;
    if (prefs.loadedFor === vault) return prefs;
    if (prefs.loadedFor !== null && prefs.loadedFor !== vault) keymap.resetAll();
    const normalized = Modules.workspace.normalizeVaultStorageKey(vault);
    const result = Modules.remap.loadPersistedKeymap({
      keymap,
      storage: storage(),
      vault,
      legacyPreferencesKey: `exponential.web.preferences.${normalized}`,
    });
    prefs.loadedFor = vault;
    prefs.key = result.key;
    prefs.loaded = Boolean(result.ok && result.loaded);
    prefs.persisted = Boolean(
      result.ok && (result.persisted === undefined ? result.loaded : result.persisted)
    );
    prefs.migrated = Boolean(result.migrated);
    prefs.migratedFrom = result.migratedFrom || null;
    prefs.loadErrors = result.ok ? [] : result.errors || [];
    prefs.storageWarning =
      result.ok && Array.isArray(result.warnings)
        ? (result.warnings.find((warning) => warning.code === "storage-write-failed") || null)
        : null;
    prefs.baseline = keymap.exportDocument();
    prefs.savedDocument = prefs.persisted ? keymap.exportDocument() : null;
    if (result.migrated) {
      announce(
        result.migratedFrom === "legacy-preferences"
          ? "Migrated single-key navigation to device-local keyboard preferences."
          : "Migrated saved keyboard shortcuts to this vault's device-local storage."
      );
    }
    return prefs;
  }

  function loadDevicePreferences() {
    const saved = loadDeviceData("views", []);
    state.savedViews = Array.isArray(saved)
      ? saved
          .filter(
            (entry) =>
              entry &&
              typeof entry.id === "string" &&
              typeof entry.label === "string" &&
              typeof entry.query === "string"
          )
          .slice(0, 100)
      : [];
    const overrides = loadDeviceData("display", {});
    state.displayOverrides = overrides && typeof overrides === "object" && !Array.isArray(overrides) ? overrides : {};
    state.display = Modules.workspace.normalizeDisplay(state.displayOverrides[displayKeyForRoute(state.route)]);
    loadVaultPreferences();
    ensureKeymapPreferences();
  }

  function persistSavedViews() {
    saveDeviceData("views", state.savedViews);
  }

  function persistDisplayOverride() {
    const key = isPaged()
      ? displayKeyForRoute(state.route)
      : state.activeView
        ? `view:${state.activeView}`
        : displayKeyForRoute(state.route);
    state.displayOverrides[key] = state.display;
    saveDeviceData("display", state.displayOverrides);
  }

  function currentLocationRoute() {
    if (state.forcedLocation) {
      return Modules.workspace.parseRoute(state.forcedLocation.pathname, state.forcedLocation.search);
    }
    const loc = win && win.location ? win.location : null;
    if (loc && typeof loc.pathname === "string") {
      return Modules.workspace.parseRoute(loc.pathname, loc.search || "");
    }
    return Modules.workspace.parseRoute("/my-work", "");
  }

  function splitUrl(url) {
    let text = String(url || "/");
    let hash = "";
    const hashIndex = text.indexOf("#");
    if (hashIndex >= 0) {
      hash = text.slice(hashIndex);
      text = text.slice(0, hashIndex);
    }
    const index = text.indexOf("?");
    if (index < 0) return { pathname: text, search: "", hash };
    return { pathname: text.slice(0, index), search: text.slice(index), hash };
  }

  function writeLocation(url, replace) {
    const parts = splitUrl(url);
    const target = `${parts.pathname}${searchWithoutToken(parts.search)}${parts.hash}`;
    state.forcedLocation = splitUrl(target);
    if (win.history && typeof win.history.pushState === "function") {
      try {
        if (replace && typeof win.history.replaceState === "function") {
          win.history.replaceState({ path: target }, "", target);
        } else if (!replace) {
          win.history.pushState({ path: target }, "", target);
        } else {
          win.history.pushState({ path: target }, "", target);
        }
      } catch (error) {
        // Some embedded test harnesses do not implement History API state.
      }
    }
  }

  function restoreRouteLocation(url) {
    if (!url) return;
    const parts = splitUrl(url);
    const sanitizedSearch = searchWithoutToken(parts.search);
    const target = `${parts.pathname}${sanitizedSearch}${parts.hash}`;
    state.forcedLocation = splitUrl(target);
    if (win && win.history && typeof win.history.pushState === "function") {
      try {
        win.history.pushState({ path: target }, "", target);
        return;
      } catch (error) {
        // Fall through to direct test-double location restoration.
      }
    }
    const locationRef = win && win.location && typeof win.location === "object" ? win.location : null;
    if (locationRef) {
      try {
        locationRef.pathname = parts.pathname;
        locationRef.search = sanitizedSearch;
        if (typeof locationRef.hash === "string") locationRef.hash = parts.hash || "";
      } catch (error) {
        // Read-only location doubles cannot be restored directly.
      }
    }
  }

  function currentLocationHash() {
    if (state.forcedLocation && typeof state.forcedLocation.hash === "string") {
      return state.forcedLocation.hash;
    }
    const loc = win && win.location ? win.location : null;
    return loc && typeof loc.hash === "string" ? loc.hash : "";
  }

  function mergeQuerySearches(baseSearch, extraSearch) {
    const extra = querySegments(extraSearch);
    if (extra.length === 0) return baseSearch || "";
    const extraKeys = new Set(extra.map(querySegmentKey));
    const kept = querySegments(baseSearch).filter((segment) => !extraKeys.has(querySegmentKey(segment)));
    const combined = kept.concat(extra);
    return combined.length ? `?${combined.join("&")}` : "";
  }

  function rootRedirectUrl(route) {
    const target = splitUrl(readLastRoute());
    const rootSearch = searchWithoutToken(route && route.search ? route.search : "");
    const search = mergeQuerySearches(target.search, rootSearch);
    const hash = currentLocationHash() || target.hash || "";
    return `${target.pathname}${search}${hash}`;
  }

  function urlWithQuery(path, updates) {
    return Modules.workspace.updateUrlQuery(path, updates || {});
  }

  function replaceRouteQuery(updates) {
    const current = state.route || currentLocationRoute();
    const url = urlWithQuery(current.path, { ...queryToObject(current.params), ...updates });
    writeLocation(url, true);
    state.route = Modules.workspace.parseRoute(splitUrl(url).pathname, splitUrl(url).search);
    state.route.filter = state.route.params.get("filter") || "";
    return state.route;
  }

  function queryToObject(params) {
    const result = {};
    if (!params) return result;
    for (const [key, value] of params.entries()) {
      if (key !== "filter") result[key] = value;
    }
    return result;
  }

  function lastRouteKey() {
    return deviceKey("last-route");
  }

  function rememberLastRoute(url) {
    const parts = splitUrl(url);
    const route = Modules.workspace.parseRoute(parts.pathname, searchWithoutToken(parts.search));
    if (!route || ["root", "help", "not-found"].includes(route.kind)) return;
    saveDeviceData("last-route", route.url);
  }

  function readLastRoute() {
    const raw = loadDeviceData("last-route", "");
    if (typeof raw !== "string" || !raw.startsWith("/")) return "/my-work";
    const parts = splitUrl(raw);
    const route = Modules.workspace.parseRoute(parts.pathname, searchWithoutToken(parts.search));
    if (["root", "not-found", "help"].includes(route.kind)) return "/my-work";
    if (route.url !== raw) saveDeviceData("last-route", route.url);
    return route.url;
  }

  function navigationPathFromHref(href) {
    if (typeof href !== "string" || !href.startsWith("/") || href.startsWith("//")) return null;
    if (/\s/.test(href)) return null;
    const route = Modules.workspace.parseRoute(splitUrl(href).pathname, splitUrl(href).search);
    if (route.kind === "not-found" || route.kind === "root") return null;
    return route.url;
  }

  async function navigate(url, options) {
    if (!isPaged()) return undefined;
    if (titleEditorActive()) {
      blockSelectionWhileEditing("Finish or cancel title editing before navigating.");
      return undefined;
    }
    const config = options || {};
    const target = typeof url === "string" ? url : "/my-work";
    writeLocation(target, Boolean(config.replace));
    return handleRoute({ reason: config.reason || "navigate" });
  }

  function updateActiveNav() {
    if (typeof doc.querySelectorAll !== "function") return;
    const route = state.route;
    const activePath = route
      ? route.kind === "view"
        ? Modules.workspace.builtinRoutePath(route.viewId)
        : route.kind === "my-work"
          ? "/my-work"
          : route.path
      : "";
    const links = Array.from(doc.querySelectorAll("#sidebar .exp-nav-item"));
    for (const link of links) {
      if (!link || typeof link.getAttribute !== "function") continue;
      const href = link.getAttribute("href") || "";
      const path = splitUrl(href).pathname;
      if (path && path === activePath) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
  }

  function setViewMeta(label, countText, queryText) {
    if (viewTitle) {
      viewTitle.textContent = label || "";
      if (label) viewTitle.setAttribute("tabindex", "-1");
    }
    if (viewCount) {
      if (countText === null || countText === undefined) {
        viewCount.textContent = "";
        viewCount.hidden = true;
      } else {
        viewCount.hidden = false;
        viewCount.removeAttribute("aria-hidden");
        viewCount.textContent = String(countText);
      }
    }
    if (viewQuery) viewQuery.textContent = queryText || "";
  }

  function updatePagedControls() {
    const caps = state.capabilities || {};
    const methods = Array.isArray(caps.methods) ? caps.methods : [];
    const conflictsRoute = isConflictsRoute();
    const hasView = Boolean(state.workspace && state.route && !["detail", "search", "settings", "views", "placeholder", "inbox", "not-found", "help", "conflicts"].includes(state.route.kind));
    const dirty = Boolean(
      state.filterText.trim() ||
        (state.display && Modules.workspace.displayHasOverrides(state.display))
    );
    if (newTaskButton) {
      let reason = isConflictsRoute()
        ? "Read-only conflicts view: creating tasks is not available."
        : state.serviceUnavailable
          ? "Local service unavailable; start the service and retry"
          : captureCreateDisabledReason();
      if (reason && isPaged() && vaultEditingAllowed() && !pagedCaptureServiceEnabled()) {
        const modeLabel = pagedEditingModeLabel();
        const plural = / and | edits$/.test(modeLabel);
        reason = `Creating tasks is not available in this workspace yet; only ${modeLabel} ${
          plural ? "are" : "is"
        } enabled.`;
      }
      newTaskButton.disabled = Boolean(reason);
      newTaskButton.setAttribute("title", reason || "Create a task (c)");
      if (newTaskReason) newTaskReason.textContent = reason || "Create a task";
    }
    if (searchTrigger) {
      const enabled = !conflictsRoute && state.connected && methods.includes("search.query");
      searchTrigger.disabled = !enabled;
      searchTrigger.setAttribute("title", enabled ? "Search vault (/)" : "Search requires the search.query read method.");
    }
    if (helpTrigger) {
      helpTrigger.disabled = false;
      helpTrigger.setAttribute("title", "Keyboard help (?)");
    }
    if (favoriteViewButton) {
      favoriteViewButton.disabled = true;
      favoriteViewButton.setAttribute("title", "Favorites are not available yet");
    }
    if (viewOverflowButton) {
      viewOverflowButton.disabled = false;
      viewOverflowButton.setAttribute("title", "More view actions");
      viewOverflowButton.setAttribute("aria-expanded", String(Boolean(state.viewMenuOpen)));
    }
    if (filterToggle) {
      filterToggle.disabled = !hasView;
      filterToggle.setAttribute("aria-expanded", String(Boolean(hasView && state.route && state.route.filter)));
      filterToggle.setAttribute("title", hasView ? "Filter this view (f)" : "Filter requires a loaded view");
    }
    if (displayToggle) {
      displayToggle.disabled = !hasView;
      displayToggle.setAttribute("title", hasView ? "Display options (Shift-V)" : "Display options require a loaded view");
    }
    if (layoutListButton) {
      layoutListButton.disabled = !hasView;
      layoutListButton.setAttribute("aria-pressed", String(hasView && currentLayout() === "list"));
      layoutListButton.setAttribute("title", hasView ? "List layout (Mod-B)" : "Layout requires a loaded view");
    }
    if (layoutBoardButton) {
      layoutBoardButton.disabled = !hasView;
      layoutBoardButton.setAttribute("aria-pressed", String(hasView && currentLayout() === "board"));
      layoutBoardButton.setAttribute("title", hasView ? "Board layout (Mod-B)" : "Layout requires a loaded view");
    }
    if (viewSearchButton) {
      const enabled = !conflictsRoute && state.connected && methods.includes("search.query");
      viewSearchButton.disabled = !enabled;
      viewSearchButton.setAttribute("title", enabled ? "Search vault (/)" : "Search requires the search.query read method.");
    }
    if (peekToggleButton) {
      const enabled = state.connected && Boolean(hasView || state.detail || state.workspace);
      peekToggleButton.disabled = !enabled;
      peekToggleButton.setAttribute("aria-expanded", String(Boolean(state.peekOpen)));
      peekToggleButton.setAttribute("title", enabled ? "Toggle Peek (Space)" : "Peek requires a task selection");
    }
    if (editPanel && isPaged()) {
      editPanel.hidden = true;
    }
    if (saveButton && isPaged()) saveButton.disabled = true;
    updateExportControls();
    if (reloadButton) {
      reloadButton.disabled =
        state.reloading ||
        !(
          state.connected ||
          state.workspace ||
          state.detail ||
          state.pagedDiagnostics ||
          (state.diagnostics && state.diagnostics.report)
        );
    }
  }

  function applyPagedChrome() {
    const caps = state.capabilities || {};
    if (vaultLabel) {
      const today = (state.workspace && state.workspace.today) || localIsoDate();
      const diagnosticCount = state.pagedDiagnostics
        ? Number(state.pagedDiagnostics.count) || 0
        : state.diagnostics && state.diagnostics.report
          ? state.diagnostics.report.count
          : 0;
      vaultLabel.textContent = `Vault: ${caps.vault || "Vault"} · today ${today} · ${
        pagedEditingModeLabel()
      }${
        diagnosticCount > 0 ? ` · ${diagnosticCount} diagnostic${diagnosticCount === 1 ? "" : "s"}` : ""
      }`;
    }
    if (connectionGate) connectionGate.hidden = state.serviceUnavailable || !state.authRequired;
    renderPagedTabs();
    updateActiveNav();
    updatePagedControls();
    syncEngineState();
  }

  function activePagedTabId() {
    return state.route ? Modules.workspace.activeTabId(state.route) : null;
  }

  function renderPagedTabs() {
    if (!tabs) return;
    tabs.replaceChildren();
    if (isConflictsRoute()) return;
    const active = activePagedTabId();
    const entries = Modules.workspace.builtinTabs();
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      const selected = entry.id === active;
      const button = element("button", "tab exp-tab", entry.label);
      button.type = "button";
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", String(selected));
      button.setAttribute("aria-controls", "view");
      button.setAttribute("tabindex", selected ? "0" : "-1");
      button.addEventListener("click", () => {
        dispatchPointerCommand(
          "view.select",
          { kind: "view", viewId: entry.id, ids: [], count: 1 },
          { viewId: entry.id }
        );
      });
      button.addEventListener("keydown", (event) => {
        let nextIndex = null;
        if (event.key === "ArrowRight" || event.key === "ArrowDown") nextIndex = (index + 1) % entries.length;
        else if (event.key === "ArrowLeft" || event.key === "ArrowUp") nextIndex = (index - 1 + entries.length) % entries.length;
        else if (event.key === "Home") nextIndex = 0;
        else if (event.key === "End") nextIndex = entries.length - 1;
        if (nextIndex === null) return;
        if (typeof event.preventDefault === "function") event.preventDefault();
        if (typeof event.stopPropagation === "function") event.stopPropagation();
        const nextView = entries[nextIndex].id;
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

  function cancelFilterDebounce() {
    if (!state.filterTimer) return;
    clearScheduledTimeout(state.filterTimer);
    state.filterTimer = null;
  }

  function scheduleFilterApply() {
    cancelFilterDebounce();
    state.filterTimer = scheduleTimeout(() => {
      state.filterTimer = null;
      applyViewFilter(state.filterText);
    }, FILTER_DEBOUNCE_MS);
  }

  function renderPagedFilterBar() {
    if (!filterBar) return;
    if (!isPaged() || !state.route || !state.workspace) {
      filterBar.hidden = true;
      filterBar.replaceChildren();
      return;
    }
    if (["detail", "search", "settings", "views", "placeholder", "inbox", "not-found", "help", "conflicts"].includes(state.route.kind)) {
      filterBar.hidden = true;
      filterBar.replaceChildren();
      return;
    }
    filterBar.hidden = false;
    let queryNode = findDescendant(
      filterBar,
      (node) => node.classList && node.classList.contains("exp-filter-query")
    );
    let input = findDescendant(filterBar, (node) => node && node.id === "view-filter-input");
    if (!queryNode || !input) {
      filterBar.replaceChildren();
      queryNode = element("span", "exp-filter-query");
      input = element("input", "exp-input exp-filter-input");
      input.type = "search";
      input.id = "view-filter-input";
      input.placeholder = "Filter title, ID, key or shared clause…";
      input.setAttribute("aria-label", "Filter this view");
      input.setAttribute("aria-describedby", "view-query");
      input.setAttribute("autocomplete", "off");
      input.setAttribute("maxlength", "240");
      input.addEventListener("compositionstart", () => {
        state.filterComposing = true;
      });
      input.addEventListener("compositionend", () => {
        state.filterComposing = false;
        state.filterText = input.value || "";
        state.filterError = null;
        scheduleFilterApply();
        renderPagedFilterBar();
      });
      input.addEventListener("input", (event) => {
        if (state.filterComposing || (event && event.isComposing)) return;
        state.filterText = input.value || "";
        state.filterError = null;
        scheduleFilterApply();
        renderPagedFilterBar();
      });
      input.addEventListener("keydown", (event) => {
        if (
          state.filterComposing ||
          (event && (event.isComposing || event.keyCode === 229 || event.which === 229))
        ) {
          return;
        }
        if (event.key === "Enter") {
          if (typeof event.preventDefault === "function") event.preventDefault();
          cancelFilterDebounce();
          state.filterText = input.value || "";
          applyViewFilter(input.value || "");
        } else if (event.key === "Escape") {
          if (typeof event.preventDefault === "function") event.preventDefault();
          if (typeof event.stopPropagation === "function") event.stopPropagation();
          cancelFilterDebounce();
          if ((input.value || "").length > 0) {
            input.value = "";
            state.filterText = "";
            state.filterError = null;
            renderPagedFilterBar();
            applyViewFilter("");
          } else if (view) {
            if (typeof view.focus === "function") view.focus();
          }
        }
      });
      filterBar.append(queryNode, input);
    }
    let errorNode = findDescendant(
      filterBar,
      (node) => node.getAttribute && node.getAttribute("data-filter-error") === "true"
    );
    if (!errorNode) {
      errorNode = element("p", "exp-field-error exp-filter-error");
      errorNode.setAttribute("data-filter-error", "true");
      errorNode.id = "view-filter-error";
      errorNode.setAttribute("role", "alert");
      errorNode.hidden = true;
      filterBar.append(errorNode);
    }
    let chips = findDescendant(
      filterBar,
      (node) => node.classList && node.classList.contains("exp-filter-slot")
    );
    if (!chips) {
      chips = element("span", "exp-filter-slot");
      filterBar.append(chips);
    }
    const queryText = state.workspace.query ? String(state.workspace.query) : "";
    queryNode.textContent = queryText ? `View query: ${queryText}` : "";
    const rawFilter = state.filterText || "";
    if (input.value !== rawFilter) input.value = rawFilter;
    if (state.filterError) {
      errorNode.textContent = `Invalid filter: ${state.filterError}`;
      errorNode.hidden = false;
      input.setAttribute("aria-invalid", "true");
    } else {
      errorNode.textContent = "";
      errorNode.hidden = true;
      if (typeof input.removeAttribute === "function") input.removeAttribute("aria-invalid");
      else input.setAttribute("aria-invalid", "false");
    }
    if (typeof chips.replaceChildren === "function") chips.replaceChildren();
    else chips.children = [];
    if (state.filterText.trim()) {
      const chip = element("div", "exp-filter-chip");
      if (state.filterError) chip.classList.add("exp-filter-chip-invalid");
      chip.append(element("span", "exp-filter-chip-segment exp-filter-chip-property", "Temporary filter"));
      chip.append(element("span", "exp-filter-chip-segment exp-filter-chip-value", state.filterText.trim()));
      const remove = element("button", "exp-filter-chip-remove", "×");
      remove.type = "button";
      remove.setAttribute("aria-label", "Clear temporary filter");
      remove.addEventListener("click", () => {
        cancelFilterDebounce();
        state.filterText = "";
        state.filterError = null;
        if (input) input.value = "";
        applyViewFilter("");
      });
      chip.append(remove);
      chips.append(chip);
    }
    if (state.workspace.notice) {
      chips.append(element("span", "exp-filterbar-more", state.workspace.notice));
    }
    if (state.display && Modules.workspace.displayHasOverrides(state.display)) {
      const reset = element("button", "exp-filterbar-more", "Reset display overrides");
      reset.type = "button";
      reset.addEventListener("click", () => {
        applyDisplayChange(Modules.workspace.defaultDisplay(), { focus: false });
      });
      chips.append(reset);
    }
  }

  function applyViewFilter(value) {
    if (!isPaged()) return undefined;
    if (state.bulkPending) {
      announce("A bulk action is in progress; wait for its receipt before changing the view filter.");
      return undefined;
    }
    if (!invalidateQueryScopedState("the view filter changed")) return undefined;
    cancelFilterDebounce();
    const raw = String(value === undefined || value === null ? "" : value);
    state.filterText = raw;
    const normalized = raw.trim();
    state.filterError = null;
    const route = replaceRouteQuery({ filter: normalized ? normalized : null });
    if (!route) return undefined;
    const spec = Modules.workspace.routeQuerySpec(route, state.savedViews);
    if (!spec) return undefined;
    if (state.stale) {
      setStale(state.staleReason || "The vault state changed. Reload to show current data; the views below may be stale.");
      renderPagedFilterBar();
      return undefined;
    }
    if (filterBar && !filterBar.hidden) renderPagedFilterBar();
    return loadViewQuery(spec, { keepSelection: true, fromFilter: true });
  }

  function applyDisplayChange(nextDisplay, options) {
    if (!isPaged()) return undefined;
    const config = options || {};
    if (state.bulkPending) {
      announce("A bulk action is in progress; wait for its receipt before changing display options.");
      return undefined;
    }
    const previous = Modules.workspace.normalizeDisplay(state.display);
    const next = Modules.workspace.normalizeDisplay(nextDisplay);
    const sortingChanged =
      previous.group !== next.group ||
      previous.sort !== next.sort ||
      previous.direction !== next.direction;
    if (sortingChanged && !invalidateQueryScopedState("grouping or sort changed")) return undefined;
    state.display = next;
    persistDisplayOverride();
    if (config.closeModal !== false) closeModal({ restoreFocus: false });
    const shouldFocus = () =>
      config.focus !== false &&
      !state.displayModal &&
      !state.saveViewModal &&
      !composerOpen() &&
      !state.completeConfirm;
    const spec = state.route ? Modules.workspace.routeQuerySpec(state.route, state.savedViews) : null;
    if (spec && !state.stale) {
      loadViewQuery(spec, { keepSelection: true }).then(() => {
        if (shouldFocus()) focusDisplayOrView();
      });
    } else {
      renderPagedView();
      updatePagedControls();
      if (shouldFocus()) focusDisplayOrView();
    }
    return undefined;
  }

  function focusDisplayOrView() {
    if (displayToggle && !displayToggle.disabled && typeof displayToggle.focus === "function") {
      displayToggle.focus();
      return;
    }
    if (view && typeof view.focus === "function") {
      if (typeof viewTitle === "object" && viewTitle && typeof viewTitle.focus === "function") viewTitle.focus();
    }
  }

  function entriesFromWorkspace(workspace) {
    const result = [];
    if (!workspace) return result;
    const sections = Array.isArray(workspace.sections) ? workspace.sections : [];
    for (const section of sections) {
      const group = section.label === undefined ? null : section.label;
      for (const node of Array.isArray(section.nodes) ? section.nodes : []) {
        result.push({ key: nodeKey(node), id: itemId(node), node, group });
      }
    }
    return result;
  }

  function groupOrderedIds(entries, group) {
    return (Array.isArray(entries) ? entries : [])
      .filter((entry) => entry && entry.group === group)
      .map((entry) => itemId(entry.node || entry));
  }

  function captureReloadState(existing) {
    const selected = selectedNode();
    const entries = entriesFromWorkspace(existing);
    const selector = selected
      ? Modules.workspace.nodeSelector(selected, (existing && existing.files) || [])
      : null;
    const key = selected ? nodeKey(selected) : null;
    const element = key ? state.nodeButtons.get(key) : null;
    const active = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null;
    const activeInPeek = Boolean(active && peekRegion && nodeContains(peekRegion, active));
    const activeInView = Boolean(active && view && nodeContains(view, active));
    const activeClass = active && typeof active.className === "string" ? active.className : "";
    let activeRole = "other";
    if (activeInPeek) {
      if (/\bexp-peek-back\b/.test(activeClass)) activeRole = "peek-back";
      else if (/\bexp-peek-close\b/.test(activeClass)) activeRole = "peek-close";
      else activeRole = "peek-control";
    } else if (activeInView) {
      if (/\bexp-row-peek\b|\bexp-card-peek\b/.test(activeClass)) activeRole = "row-peek";
      else if (/\bexp-card-checkbox\b/.test(activeClass)) activeRole = "card-checkbox";
      else if (/\bexp-row-checkbox\b/.test(activeClass)) activeRole = "row-checkbox";
      else if (/\bexp-row-open\b|\bexp-board-card\b|\bnode\b/.test(activeClass)) activeRole = "item-control";
      else activeRole = "view-control";
    }
    const selectedEntry = selected
      ? entries.find((entry) => entry.key === key) || null
      : null;
    const group = selectedEntry ? selectedEntry.group : null;
    return {
      entries,
      selectedNode: selected,
      selector,
      id: selected ? itemId(selected) : null,
      key,
      group,
      groupOrderedIds: groupOrderedIds(entries, group),
      scroll: currentScrollSnapshot(element),
      activeInPeek,
      activeInView,
      activeRole,
      peekOpen: Boolean(state.peekOpen),
      peekContext: state.peekOpen ? state.peekContext : null,
      checkedIds: state.selectedKeys.slice(),
    };
  }

  function mergeSelectionAfterReload(candidateIds, entries, workspace) {
    const files = new Map();
    for (const file of Array.isArray(workspace && workspace.files) ? workspace.files : []) {
      if (file && file.path && file.revision) files.set(String(file.path), String(file.revision));
    }
    const scope = state.selectionScope;
    const scopeFiles =
      scope && scope.fileRevisions && typeof scope.fileRevisions === "object"
        ? { ...scope.fileRevisions }
        : {};
    for (const [path, revision] of files) scopeFiles[path] = revision;
    const complete = !(workspace && (workspace.hasMore || workspace.nextCursor));
    const byId = new Map();
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (entry && entry.id) byId.set(String(entry.id), entry);
    }
    const merged = [];
    const nextMeta = new Map();
    const seen = new Set();
    for (const raw of Array.isArray(candidateIds) ? candidateIds : []) {
      const id = raw === undefined || raw === null ? "" : String(raw);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const existing = state.selectionMeta.get(id) || null;
      const entry = byId.get(id);
      if (entry && entry.node) {
        const path = entry.node.path ? String(entry.node.path) : "";
        const revision =
          files.get(path) ||
          scopeFiles[path] ||
          (existing && existing.revision) ||
          null;
        merged.push(id);
        nextMeta.set(id, selectionMetaForNode(entry.node, { revision }));
        continue;
      }
      const existingNode = existing && existing.node ? existing.node : null;
      const managed =
        Boolean(existingNode && existingNode.id) &&
        typeof existingNode.id === "string" &&
        !String(existingNode.id).includes("\u0000");
      if (!complete && existing && managed) {
        const path =
          existing.path || (existingNode.path ? String(existingNode.path) : "");
        const revision =
          files.get(path) ||
          scopeFiles[path] ||
          existing.revision ||
          null;
        nextMeta.set(id, {
          ...existing,
          path,
          revision,
          node: { ...existingNode },
        });
        merged.push(id);
      }
    }
    const order = [];
    for (const id of state.selectionOrder || []) {
      if (merged.includes(id) && !order.includes(id)) order.push(id);
    }
    for (const id of merged) if (!order.includes(id)) order.push(id);
    state.selectedKeys = merged;
    state.selectionOrder = order;
    state.selectionMeta = nextMeta;
    if (merged.length === 0) {
      state.selectionScope = null;
    } else if (scope) {
      scope.fileRevisions = scopeFiles;
      if (scope.kind === "query") {
        if (workspace && (workspace.snapshotRevision || workspace.knownRevision)) {
          scope.snapshotRevision = workspace.snapshotRevision || workspace.knownRevision;
        }
        if (workspace && workspace.total !== undefined && workspace.total !== null) {
          scope.total = Number(workspace.total) || scope.total;
        }
      }
      state.selectionScope = scope;
    }
    if (state.anchorKey && !merged.includes(state.anchorKey)) {
      state.anchorKey = merged.length > 0 ? merged[0] : null;
    }
    return merged;
  }

  function reconcileReloadState(before, workspace) {
    const entries = entriesFromWorkspace(workspace);
    const files = Array.isArray(workspace.files) ? workspace.files : [];
    let peekReason = null;
    let peekPopped = false;
    if (before.peekOpen && before.peekContext && before.peekContext.selector) {
      const originSelector = before.peekContext.selector;
      const matched = Modules.workspace.findEntryBySelector(entries, originSelector, files);
      if (!matched) {
        peekReason = originSelector.id ? "moved" : "reselect";
        dismissPeekForReload();
      } else if (Array.isArray(state.peekFrames) && state.peekFrames.length > 0) {
        const previousCurrent = currentPeekFrame();
        const survivingFrames = [];
        for (const frame of state.peekFrames) {
          if (!frame.identity) continue;
          const match = Modules.workspace.findEntryBySelector(entries, frame.identity, files);
          if (!match) continue;
          frame.identity = Modules.workspace.nodeSelector(match.node, files);
          frame.nodeKey = match.key;
          frame.node = { ...(frame.node || {}), ...match.node };
          survivingFrames.push(frame);
        }
        if (survivingFrames.length === 0) {
          peekReason = originSelector.id ? "moved" : "reselect";
          dismissPeekForReload();
        } else {
          const currentSurvived =
            survivingFrames[survivingFrames.length - 1] === previousCurrent;
          if (!currentSurvived) peekPopped = true;
          state.peekFrames = survivingFrames;
          syncPeekCompat();
          const current = currentPeekFrame();
          if (current) syncPeekSelectFrameDom(current);
        }
      }
    }
    const previouslyChecked = before.checkedIds.slice();
    const mergedChecked = mergeSelectionAfterReload(
      [...before.checkedIds, ...state.selectedKeys],
      entries,
      workspace
    );
    const prunedSelected = previouslyChecked.filter(
      (id) => !mergedChecked.includes(id)
    ).length;
    const outcome = {
      present: false,
      movedOut: false,
      reselect: false,
      prunedSelected,
      peekReason,
      peekPopped,
      targetEntry: null,
      focusEntry: null,
      focusGroup: null,
    };
    if (
      state.peekOpen &&
      currentPeekFrame() &&
      currentPeekFrame().identity
    ) {
      const currentEntry = Modules.workspace.findEntryBySelector(
        entries,
        currentPeekFrame().identity,
        files
      );
      if (currentEntry) {
        state.selectedKey = currentEntry.key;
        outcome.present = true;
        outcome.targetEntry = currentEntry;
        outcome.focusGroup = currentEntry.group;
      }
    } else if (peekReason && before.peekContext) {
      if (peekReason === "moved") {
        outcome.movedOut = true;
        const group = before.peekContext.group === undefined ? null : before.peekContext.group;
        const groupIds =
          Array.isArray(before.peekContext.groupOrderedIds) && before.peekContext.groupOrderedIds.length > 0
            ? before.peekContext.groupOrderedIds
            : Array.isArray(before.peekContext.orderedIds)
              ? before.peekContext.orderedIds
              : [];
        const survivingGroupIds = groupOrderedIds(entries, group);
        const neighborId = Modules.workspace.neighborAfterRemoval(
          groupIds,
          survivingGroupIds,
          before.peekContext.itemId
        );
        outcome.focusEntry = neighborId
          ? entries.find((entry) => itemId(entry.node) === neighborId) || null
          : null;
        outcome.focusGroup = group;
        state.selectedKey = outcome.focusEntry ? outcome.focusEntry.key : null;
      } else {
        outcome.reselect = true;
        outcome.focusGroup = before.peekContext.group === undefined ? null : before.peekContext.group;
        state.selectedKey = null;
      }
    } else if (before.selectedNode && before.selector) {
      const target = Modules.workspace.findEntryBySelector(entries, before.selector, files);
      if (target) {
        state.selectedKey = target.key;
        outcome.present = true;
        outcome.targetEntry = target;
        outcome.focusGroup = target.group;
      } else if (before.selector.id) {
        outcome.movedOut = true;
        const survivingGroupIds = groupOrderedIds(entries, before.group);
        const neighborId = Modules.workspace.neighborAfterRemoval(
          before.groupOrderedIds,
          survivingGroupIds,
          before.id
        );
        outcome.focusEntry = neighborId
          ? entries.find((entry) => itemId(entry.node) === neighborId) || null
          : null;
        outcome.focusGroup = before.group;
        state.selectedKey = outcome.focusEntry ? outcome.focusEntry.key : null;
      } else {
        outcome.reselect = true;
        outcome.focusGroup = before.group;
        state.selectedKey = null;
      }
    } else if (state.selectedKey !== null) {
      const still = entries.find((entry) => entry.key === state.selectedKey);
      if (!still) state.selectedKey = entries.length > 0 ? entries[0].key : null;
    }
    return outcome;
  }

  function syncPeekSelectFrameDom(frame) {
    if (!frame || !frame.identity) return false;
    const entry = Modules.workspace.findEntryBySelector(
      visibleEntries(),
      frame.identity,
      workspaceFiles()
    );
    if (!entry) return false;
    state.selectedKey = entry.key;
    if (editTitle && !titleEditorActive()) editTitle.value = entry.node.title || "";
    return true;
  }

  function applyViewResponse(spec, response, options) {
    const config = options || {};
    const reconcile = Boolean(config.reconcile);
    const existing = state.workspace;
    if (reconcile && state.peekOpen) saveCurrentPeekScroll();
    const beforeReload = reconcile ? captureReloadState(existing) : null;
    const nodes = Modules.workspace.responseNodes(response);
    const responseFiles = Array.isArray(response.files) ? response.files : [];
    const workflowFiles = mergeBoardWorkflowMetadata(responseFiles);
    let sections = Modules.workspace.responseToSections(response);
    if (
      (spec.layout === "board" || response.layout === "board") &&
      !Array.isArray(response.groups)
    ) {
      sections = Modules.workspace.boardSectionsForNodes(nodes, workflowFiles);
    }
    if (spec.derived === "focus" && state.route && state.route.kind === "my-work") {
      const grouped = Modules.workspace.groupFocusNodes(nodes, response.today || localIsoDate());
      sections = grouped.map((group) => ({ label: group.label, total: group.nodes.length, nodes: group.nodes }));
    } else if (spec.derived === "due" && state.route && state.route.kind === "my-work") {
      const grouped = Modules.workspace.groupDueNodes(nodes, response.today || localIsoDate());
      sections = grouped.map((group) => ({ label: group.label, total: group.nodes.length, nodes: group.nodes }));
    }
    const sameQuery =
      existing &&
      existing.query === (response.query || spec.baseQuery) &&
      config.append === true;
    const workspace = {
      spec,
      label: spec.label,
      layout: spec.layout || response.layout || "list",
      query: response.query || spec.baseQuery,
      sections: sameQuery ? existing.sections.map((section) => ({ ...section, nodes: section.nodes.slice() })) : sections,
      nodes: sameQuery ? existing.nodes.slice() : nodes,
      total: Number(response.total) || (config.append && existing ? existing.total : nodes.length),
      returned:
        config.append && existing
          ? existing.returned + (Number(response.returned) || nodes.length)
          : Number(response.returned) || nodes.length,
      hasMore: Boolean(response.has_more),
      nextCursor: response.next_cursor || null,
      grouped: Boolean(response.grouped),
      today: response.today || localIsoDate(),
      snapshotRevision: response.snapshot_revision || response.known_revision || state.snapshotRevision,
      knownRevision: response.known_revision || response.snapshot_revision || state.snapshotRevision,
      files: Array.isArray(response.files) ? response.files : [],
      notice: spec.notice || null,
      derived: spec.derived || null,
      filter: state.filterText,
      truncated: Boolean(response.truncated),
      offset: Number(response.offset) || 0,
      raw: response,
    };
    if (sameQuery) {
      if (sections.length > 0 && workspace.nodes.length === 0) {
        workspace.sections = sections;
        workspace.nodes = nodes;
      } else {
        const seen = new Set(workspace.nodes.map((node) => nodeKey(node)));
        for (const section of sections) {
          for (const node of section.nodes) {
            const key = nodeKey(node);
            if (seen.has(key)) continue;
            seen.add(key);
            workspace.nodes.push(node);
            let target = workspace.sections.find((candidate) => candidate.label === section.label);
            if (!target) {
              target = { label: section.label, total: section.total, nodes: [] };
              workspace.sections.push(target);
            }
            target.nodes.push(node);
            if (section.total !== undefined) target.total = section.total;
          }
        }
        if (spec.derived === "focus" || spec.derived === "due") {
          const regrouped =
            spec.derived === "focus"
              ? Modules.workspace.groupFocusNodes(workspace.nodes, workspace.today)
              : Modules.workspace.groupDueNodes(workspace.nodes, workspace.today);
          workspace.sections = regrouped.map((group) => ({ label: group.label, total: group.nodes.length, nodes: group.nodes }));
        }
      }
    }
    const prunedCollapsed = Modules.workspace.pruneCollapsed(state.display, workspace.sections);
    if (prunedCollapsed.changed) {
      state.display = prunedCollapsed.display;
      persistDisplayOverride();
    }
    state.workspace = workspace;
    state.viewError = null;
    state.filterError = null;
    state.viewLoading = false;
    if (!reconcile && state.selectedKeys.length > 0) {
      refreshSelectionMetaFromNodes(workspace.nodes);
    }
    updateVaultFileRevisions(workspace.files);
    mergeCaptureFiles(workspace.files, workspace.nodes);
    refreshPagedDrafts();
    cleanupMatchingStoredDrafts();
    syncInlineEditorAuthoritativeState();
    if (workspace.snapshotRevision) state.snapshotRevision = workspace.snapshotRevision;
    let reloadOutcome = null;
    if (beforeReload) {
      reloadOutcome = reconcileReloadState(beforeReload, workspace);
    } else {
      if (state.pendingSelectId) {
        const match = workspace.nodes.find((node) => node.id === state.pendingSelectId);
        if (match) {
          state.selectedKey = nodeKey(match);
          state.pendingFocus = true;
        }
        state.pendingSelectId = null;
      } else if (state.selectedKey !== null) {
        const still = workspace.nodes.find((node) => nodeKey(node) === state.selectedKey);
        if (!still) state.selectedKey = workspace.nodes.length > 0 ? nodeKey(workspace.nodes[0]) : null;
      }
    }
    applyPagedChrome();
    renderPagedFilterBar();
    renderPagedView();
    renderPagedPeek();
    if (state.returnView && state.returnView.selectedId && !state.pendingSelectId) {
      const match = workspace.nodes.find((node) => node.id === state.returnView.selectedId);
      if (match) state.selectedKey = nodeKey(match);
    }
    if (reloadOutcome) {
      const entries = entriesFromWorkspace(workspace);
      const targetEntry =
        reloadOutcome.targetEntry ||
        reloadOutcome.focusEntry ||
        entries.find((entry) => entry.key === state.selectedKey) ||
        null;
      const targetElement = targetEntry ? state.nodeButtons.get(targetEntry.key) : null;
      const scrollSnapshot =
        reloadOutcome.peekPopped && beforeReload.peekContext && beforeReload.peekContext.scroll
          ? beforeReload.peekContext.scroll
          : beforeReload.scroll;
      applyScrollSnapshot(scrollSnapshot, targetElement, Boolean(reloadOutcome.present));
      if (!(beforeReload.activeInPeek && state.peekOpen) && !state.inlineEditor) {
        if (reloadOutcome.movedOut || reloadOutcome.reselect) {
          if (reloadOutcome.focusEntry) {
            focusEntryControl(reloadOutcome.focusEntry, "item-control");
          } else {
            focusGroupHeaderOrEmptyHeading(reloadOutcome.focusGroup);
          }
        } else if (beforeReload.activeInView) {
          if (beforeReload.activeRole === "row-peek") {
            if (targetEntry) focusEntryControl(targetEntry, "peek-button");
          } else if (beforeReload.activeRole === "row-checkbox") {
            if (targetEntry) focusEntryControl(targetEntry, "row-checkbox");
          } else if (beforeReload.activeRole === "card-checkbox") {
            if (targetEntry) focusEntryControl(targetEntry, "card-checkbox");
          } else if (targetEntry) {
            focusEntryControl(targetEntry, "item-control");
          } else {
            focusGroupHeaderOrEmptyHeading(reloadOutcome.focusGroup);
          }
        }
      }
      if (reloadOutcome.prunedSelected > 0) {
        const count = reloadOutcome.prunedSelected;
        announce(
          `${count} selected ${count === 1 ? "item was" : "items were"} no longer in this view and pruned.`
        );
      }
      if (reloadOutcome.movedOut && !state.boardMoveRefreshSilent) {
        announce("Moved out of this view.");
      } else if (reloadOutcome.reselect) {
        announce("The task source changed; reselect the task to continue.");
      }
    } else {
      if (state.pendingFocus) {
        state.pendingFocus = false;
        focusActiveOrView();
      }
    }
    rememberLastRoute(state.route ? state.route.url : "/my-work");
  }

  async function loadViewQuery(spec, options) {
    const config = options || {};
    const reload = Boolean(config.reload);
    if (!isPaged() || !spec) return false;
    if (state.stale && !reload) {
      state.viewLoading = false;
      if (state.workspace) {
        applyPagedChrome();
        renderPagedFilterBar();
        renderPagedView();
        setStale(state.staleReason || "The vault state changed. Reload to show current data; the views below may be stale.");
      } else {
        state.viewError = {
          title: "Stale snapshot",
          reason: "The loaded snapshot is stale. Reload to read current data; no view query was sent.",
          raw: spec.baseQuery,
          onRetry: () => reloadCurrentRoute(),
          retryLabel: "Reload",
        };
        renderPagedView();
        updatePagedControls();
      }
      return false;
    }
    state.viewLoading = true;
    state.loadingMore = false;
    state.loadMoreSeq += 1;
    if (!reload) state.viewError = null;
    if (!state.workspace || state.workspace.label !== spec.label) updatePagedControls();
    const today = localIsoDate();
    const limit = Modules.workspace.limitFrom(state.capabilities, "view_page_default", 50);
    if (state.route && state.savedViews) {
      state.display = Modules.workspace.normalizeDisplay(
        state.displayOverrides[displayKeyForRoute(state.route)]
      );
    }
    const params = Modules.workspace.buildViewQueryParams(spec, {
      today,
      filter: state.filterText,
      display: state.display,
      limit,
    });
    const seq = state.viewSeq + 1;
    state.viewSeq = seq;
    try {
      const response = await rpc("view.query", params);
      if (seq !== state.viewSeq) return false;
      if (!response || response.unchanged) {
        state.viewLoading = false;
        state.filterError = null;
        updatePagedControls();
        if (filterBar && !filterBar.hidden) renderPagedFilterBar();
        return true;
      }
      if (
        !reload &&
        state.stale &&
        state.snapshotRevision &&
        response.snapshot_revision &&
        response.snapshot_revision !== state.snapshotRevision
      ) {
        state.viewLoading = false;
        applyPagedChrome();
        setStale(
          state.staleReason ||
            "The vault state or local date changed. Reload to show current data; the views below may be stale."
        );
        return false;
      }
      state.connected = true;
      applyViewResponse(spec, response, { append: false, reconcile: Boolean(reload) });
      setStatus(state.stale ? "Connected — reload required" : "Connected");
      if (!state.stale) setStale(null);
      return true;
    } catch (error) {
      if (seq !== state.viewSeq) return false;
      if (reload) state.lastRefreshFailure = error;
      state.viewLoading = false;
      if (error instanceof RpcFailure) {
        if (error.code === -32601) {
          await switchToFallback("Paged read RPCs are unavailable from this service; using the read-only snapshot fallback.");
          return false;
        }
        if (reload) {
          state.reloadError = `${error.message}${Modules.workspace.errorDetailText(error)}`;
          if (state.workspace) {
            applyPagedChrome();
            renderPagedFilterBar();
            renderPagedView();
          } else {
            state.viewError = {
              title: "Reload failed",
              reason: error.message,
              detail: Modules.workspace.errorDetailText(error),
              raw: spec.baseQuery,
              code: error.code,
              onRetry: () => reloadCurrentRoute(),
              retryLabel: "Reload",
            };
            renderPagedView();
          }
          updatePagedControls();
          return false;
        }
        if (config.fromFilter && error.code === -32602 && state.workspace) {
          state.filterError = `${error.message}${Modules.workspace.errorDetailText(error)}`;
          applyPagedChrome();
          renderPagedFilterBar();
          updatePagedControls();
          return false;
        }
        if (error.code === -32005) {
          state.viewError = {
            title: "Results changed while paging",
            reason: "The pagination cursor no longer matches the current vault revision.",
            detail: error.message,
            raw: spec.baseQuery,
          };
          state.workspace = null;
          renderPagedView();
          updatePagedControls();
          return false;
        }
        state.viewError = {
          title: "Could not load this view",
          reason: error.message,
          detail: Modules.workspace.errorDetailText(error),
          raw: state.filterText ? Modules.workspace.appendFilterToQuery(spec.baseQuery, state.filterText) : spec.baseQuery,
          code: error.code,
        };
        state.workspace = null;
        renderPagedView();
        updatePagedControls();
        return false;
      }
      state.connected = false;
      if (reload) state.reloadError = error.message;
      setStatus(`Disconnected: ${error.message}`);
      setStale("Showing the last loaded vault data; it may be stale. Reconnect and reload before editing.");
      updatePagedControls();
      return false;
    }
  }

  async function loadMoreView() {
    if (
      !isPaged() ||
      state.loadingMore ||
      !state.workspace ||
      !state.workspace.hasMore ||
      !state.workspace.nextCursor ||
      state.stale
    ) {
      return;
    }
    const workspace = state.workspace;
    const spec = workspace.spec;
    if (!spec) return;
    const seq = state.viewSeq;
    const token = state.loadMoreSeq + 1;
    state.loadMoreSeq = token;
    state.loadingMore = true;
    const routeKey = `${(state.route && state.route.path) || ""}${(state.route && state.route.search) || ""}`;
    const stillCurrent = () =>
      seq === state.viewSeq &&
      state.loadMoreSeq === token &&
      state.workspace === workspace &&
      `${(state.route && state.route.path) || ""}${(state.route && state.route.search) || ""}` === routeKey;
    const params = Modules.workspace.buildViewQueryParams(spec, {
      today: workspace.today || localIsoDate(),
      filter: state.filterText,
      display: state.display,
      limit: Modules.workspace.limitFrom(state.capabilities, "view_page_default", 50),
      cursor: workspace.nextCursor,
    });
    try {
      const response = await rpc("view.query", params);
      if (!stillCurrent()) return;
      if (!response || response.unchanged) return;
      applyViewResponse(spec, response, { append: true });
      announce(`Loaded ${response.returned || 0} more; ${state.workspace.returned} of ${state.workspace.total} shown.`);
    } catch (error) {
      if (!stillCurrent()) return;
      if (error instanceof RpcFailure) {
        state.viewError = {
          title: "Could not load more results",
          reason: error.message,
          detail: Modules.workspace.errorDetailText(error),
          raw: workspace.query,
        };
        renderPagedView();
      } else {
        state.connected = false;
        setStatus(`Disconnected: ${error.message}`);
        setStale("Showing the last loaded vault data; it may be stale. Reconnect and reload before editing.");
      }
    } finally {
      if (state.loadMoreSeq === token) state.loadingMore = false;
    }
  }

  function togglePagedNodeSelection(node, event) {
    if (!isPaged() || !node) return;
    if (blockSelectionWhileEditing()) return;
    if (state.bulkPending) {
      announce("A bulk action is in progress; wait for its receipt.");
      return;
    }
    const key = nodeKey(node);
    const id = Modules.workspace.nodeId(node);
    state.selectedKey = key;
    state.editNotice = "";
    setTitleFeedback("");
    if (editTitle && !titleEditorActive()) editTitle.value = node.title;
    const modifier = Boolean(event && (event.metaKey || event.ctrlKey));
    const range = Boolean(event && event.shiftKey);
    if (range) {
      const entries = visibleEntries();
      const anchorId = state.anchorKey && entries.some((entry) => entry.id === state.anchorKey)
        ? state.anchorKey
        : null;
      if (anchorId) {
        selectRange(anchorId, id);
      } else {
        rememberSelectionNode(node);
        state.anchorKey = id;
        setSelectionIds([id], { anchorId: id });
      }
      refreshSelectionSurface();
      focusNodeByKey(key);
      const noun = state.selectedKeys.length === 1 ? "item" : "items";
      announce(`Selection: ${state.selectedKeys.length} ${noun}.`);
      return;
    }
    if (modifier) {
      const selected = state.selectedKeys.slice();
      const order = (state.selectionOrder || []).slice();
      const index = selected.indexOf(id);
      if (index >= 0) {
        selected.splice(index, 1);
        const orderIndex = order.indexOf(id);
        if (orderIndex >= 0) order.splice(orderIndex, 1);
        state.selectionMeta.delete(id);
      } else {
        selected.push(id);
        if (!order.includes(id)) order.push(id);
        rememberSelectionNode(node);
      }
      const anchorId =
        !state.anchorKey || selected.length === 0 || state.selectedKeys.length === 0
          ? id
          : state.anchorKey;
      setSelectionIds(selected, {
        keepOrder: true,
        order: order.filter((entryId) => selected.includes(entryId)).concat(
          selected.filter((entryId) => !order.includes(entryId))
        ),
        anchorId,
      });
      refreshSelectionSurface();
      focusNodeByKey(key);
      const noun = state.selectedKeys.length === 1 ? "item" : "items";
      announce(`Selection: ${state.selectedKeys.length} ${noun}.`);
      return;
    }
    const selected = state.selectedKeys.slice();
    const order = (state.selectionOrder || []).slice();
    const previousCount = selected.length;
    const index = selected.indexOf(id);
    if (index >= 0) {
      selected.splice(index, 1);
      const orderIndex = order.indexOf(id);
      if (orderIndex >= 0) order.splice(orderIndex, 1);
      state.selectionMeta.delete(id);
    } else {
      selected.push(id);
      if (!order.includes(id)) order.push(id);
      rememberSelectionNode(node);
    }
    const anchorId = !state.anchorKey || previousCount === 0 ? id : state.anchorKey;
    setSelectionIds(selected, {
      keepOrder: true,
      order: order.filter((entryId) => selected.includes(entryId)).concat(
        selected.filter((entryId) => !order.includes(entryId))
      ),
      anchorId,
    });
    refreshSelectionSurface();
    focusNodeByKey(key);
    const noun = state.selectedKeys.length === 1 ? "item" : "items";
    announce(`Selection: ${state.selectedKeys.length} ${noun}.`);
  }

  function handlePagedRowOpen(node, event) {
    if (!node) return;
    if (event && (event.metaKey || event.ctrlKey || event.shiftKey)) {
      if (typeof event.preventDefault === "function") event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      togglePagedNodeSelection(node, event);
      return;
    }
    selectNode(node);
  }

  function renderPagedSection(section, layout, activeLabel) {
    const nodes = Array.isArray(section.nodes) ? section.nodes : [];
    if (layout === "board") {
      const columnLabel =
        section.label === null || section.label === undefined
          ? activeLabel || "Tasks"
          : String(section.label);
      const models = nodes.map((node) => {
        const key = nodeKey(node);
        const active = key === state.selectedKey;
        const checked = state.selectedKeys.includes(Modules.workspace.nodeId(node));
        const model = applyDisplayPropsToModel(Modules.workspace.nodeToTaskModel(node, checked));
        model.rowState = active ? "peek-current" : checked ? "checked" : "rest";
        return model;
      });
      const column = ExpDom.boardColumn(doc, {
        label: columnLabel,
        count: section.total !== undefined ? section.total : nodes.length,
        emptyText: "No tasks",
        items: models,
        renderItem: (model, itemIndex) => {
          const node = nodes[itemIndex] || nodes[0];
          const card = ExpDom.boardCard(doc, model, {
            titleEditor: node ? inlineTitleEditorFor(node, "board-card") : null,
            onOpen: node ? (item, event) => handlePagedRowOpen(node, event) : undefined,
            onToggleSelect: node ? (item, event) => togglePagedNodeSelection(node, event) : undefined,
            onPeek: node ? () => togglePeekForNode(node) : undefined,
          });
          if (node) {
            card.setAttribute("data-selected", String(state.selectedKeys.includes(Modules.workspace.nodeId(node))));
            const cardButton = findByClass(card, "exp-board-card");
            if (cardButton) {
              state.nodeButtons.set(nodeKey(node), cardButton);
              attachBoardDrag(card, node, {
                handle: cardButton,
                visual: card,
                columnLabel,
              });
              cardButton.setAttribute("data-draggable", String(boardDragReady(node)));
            }
          }
          return card;
        },
      });
      column.setAttribute("data-board-column", columnLabel);
      return column;
    }
    const wrapper = element("section", "exp-group");
    const label = section.label === null || section.label === undefined ? null : String(section.label);
    const groupCollapsed =
      label !== null && Modules.workspace.isCollapsed(state.display, Modules.workspace.groupCollapseKey(label));
    if (label !== null) {
      wrapper.append(
        ExpDom.groupHeader(doc, {
          label,
          group: label,
          count: section.total !== undefined ? section.total : nodes.length,
          collapsed: groupCollapsed,
          onToggle: groupFoldHandler(label, nodes.length > 0),
        })
      );
    }
    const list = element("div", "exp-group-list nodes");
    list.setAttribute("role", "list");
    if (label !== null) list.setAttribute("aria-label", label);
    else if (activeLabel) list.setAttribute("aria-label", String(activeLabel));
    const visible =
      label !== null && groupCollapsed
        ? []
        : Modules.workspace.visibleSectionNodes(nodes, state.display);
    for (const entry of visible) list.append(renderPagedNode(entry.node, layout, entry));
    wrapper.append(list);
    return wrapper;
  }

  function applyDisplayPropsToModel(model) {
    const display = state.display || Modules.workspace.defaultDisplay();
    const props = display.props || Modules.workspace.defaultDisplay().props;
    const next = { ...model };
    if (!props.labels) next.tags = [];
    if (!props.project) next.project = "";
    if (!props.deadline) next.deadline = "";
    if (!props.scheduled) next.scheduled = "";
    if (!props.energy) next.energy = "";
    return next;
  }

  function renderPagedNode(node, layout, foldInfo) {
    const key = nodeKey(node);
    const active = key === state.selectedKey;
    const checked = state.selectedKeys.includes(Modules.workspace.nodeId(node));
    const model = applyDisplayPropsToModel(Modules.workspace.nodeToTaskModel(node, checked));
    model.rowState = active ? "peek-current" : "rest";
    const titleEditor = inlineTitleEditorFor(node, "row");
    const row = ExpDom.taskRow(doc, model, {
      legacyPressed: true,
      rowId: `exp-node-${key.replace(/[^a-zA-Z0-9_-]/g, "-")}`,
      titleEditor,
      fold: foldOptionFor(node, foldInfo),
      onOpen: (item, event) => handlePagedRowOpen(node, event),
      onToggleSelect: (item, event) => togglePagedNodeSelection(node, event),
      onPeek: () => togglePeekForNode(node),
      onOverflow: () => openContextMenuForNode(node, { trigger: "menu" }),
    });
    if (layout === "outline") {
      const level = Math.min(Math.max(Number(node.level) || 1, 1), 6);
      row.classList.add(`level-${level}`);
    }
    const meta = metadataTextPaged(node);
    if (meta) row.setAttribute("title", meta);
    const displayProps = (state.display || Modules.workspace.defaultDisplay()).props;
    row.setAttribute("data-show-key", String(Boolean(displayProps.id)));
    row.setAttribute("data-show-priority", String(Boolean(displayProps.priority)));
    row.setAttribute("aria-selected", String(checked));
    row.setAttribute("data-selected", String(checked));
    row.setAttribute("data-active", String(active));
    if (checked) row.classList.add("is-checked");
    const openButton = findByClass(row, "node");
    if (openButton) {
      state.nodeButtons.set(key, openButton);
      openButton.setAttribute("aria-selected", String(checked));
      if (!titleEditor) {
        openButton.addEventListener("keydown", (event) => {
          if (!event || event.defaultPrevented) return;
          if (event.key !== "Enter") return;
          if (event.isComposing || event.keyCode === 229 || event.which === 229) return;
          if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
          if (typeof event.preventDefault === "function") event.preventDefault();
          dispatchPointerCommand("detail.open", detailTargetForNode(node), {});
        });
      }
    }
    attachNodeDrag(row, node, { handle: findByClass(row, "exp-row-grip"), visual: row });
    return row;
  }

  function metadataTextPaged(node) {
    const parts = [];
    if (node.id) parts.push(node.id);
    if (node.exp_key) parts.push(node.exp_key);
    if (node.keyword) parts.push(node.keyword);
    else if (node.kind) parts.push(node.kind);
    if (node.priority) parts.push(`priority ${node.priority}`);
    if (node.scheduled) parts.push(`scheduled ${node.scheduled}`);
    if (node.deadline) parts.push(`deadline ${node.deadline}`);
    if (Array.isArray(node.tags) && node.tags.length > 0) parts.push(node.tags.map((tag) => `#${tag}`).join(" "));
    if (node.path) parts.push(`${node.path}:${node.line || 0}`);
    return parts.join(" · ");
  }

  function togglePeekForNode(node) {
    if (!node) return;
    const active = activeViewEntry();
    dispatchPointerCommand(
      "peek.open",
      {
        kind: "nodes",
        ids: [itemId(node)],
        activeId: itemId(node),
        nodeKey: nodeKey(node),
        viewId: active ? active.id : null,
        surface: active ? active.layout : null,
        layout: active ? active.layout : null,
        selectedIds: state.selectedKeys.slice(),
        count: 1,
      },
      { nodeKey: nodeKey(node) }
    );
  }

  function detailTargetForNode(node) {
    const id = node && node.id ? String(node.id) : null;
    const active = activeViewEntry();
    return {
      kind: "nodes",
      ids: id ? [id] : [],
      activeId: id,
      nodeKey: nodeKey(node),
      viewId: active ? active.id : null,
      surface: active ? active.layout : "list",
      layout: active ? active.layout : null,
      selectedIds: state.selectedKeys.slice(),
      count: 1,
    };
  }

  function renderPagedView() {
    if (!view) return;
    captureInlineEditorSelection();
    state.nodeButtons = new Map();
    view.replaceChildren();
    if (state.route && state.route.kind === "conflicts") {
      setViewMeta(
        "Conflicts",
        state.diagnostics.report ? String(state.diagnostics.report.count) : null,
        "Read-only diagnostics from diagnostics.list. No write commands are available."
      );
      view.setAttribute("role", "region");
      renderConflictsRoute();
      return;
    }
    if (state.route && state.route.kind === "detail") {
      renderDetailView();
      return;
    }
    if (state.route && state.route.kind === "search") {
      renderSearchView();
      return;
    }
    if (state.route && state.route.kind === "settings") {
      renderSettingsView();
      return;
    }
    if (state.route && state.route.kind === "views") {
      renderViewsView();
      return;
    }
    if (state.route && state.route.kind === "saved-view" && !Modules.workspace.routeQuerySpec(state.route, state.savedViews)) {
      renderSavedViewNotFound(state.route.viewId);
      return;
    }
    if (state.route && state.route.kind === "inbox") {
      renderInboxView();
      return;
    }
    if (state.route && (state.route.kind === "placeholder" || state.route.kind === "not-found" || state.route.kind === "help")) {
      renderPlaceholderView();
      return;
    }
    if (state.route && state.route.kind === "my-work" && state.route.tab === "activity") {
      renderActivityView();
      return;
    }
    if (state.viewError) {
      setViewMeta(
        (state.workspace && state.workspace.label) || (state.route && state.route.label) || "View error",
        null,
        state.viewError.raw ? `Query: ${state.viewError.raw}` : ""
      );
      view.setAttribute("role", "region");
      view.append(
        ExpDom.errorState(doc, {
          title: state.viewError.title || "Could not load this view",
          reason: `${state.viewError.reason || "Invalid view request"}${state.viewError.detail || ""}`,
          onRetry: () => reloadCurrentRoute(),
          retryLabel: "Reload",
        })
      );
      if (state.viewError.raw) {
        const raw = element("p", "exp-view-query", `Raw query: ${state.viewError.raw}`);
        view.append(raw);
      }
      syncEngineState();
      return;
    }
    if (!state.workspace) {
      setViewMeta(
        (state.route && (state.route.label || state.route.name)) || "View",
        null,
        ""
      );
      view.setAttribute("role", "region");
      view.append(
        ExpDom.loadingState(doc, {
          variant: currentLayout() === "board" ? "board" : "list",
          label: state.viewLoading ? "Loading view…" : "Loading view…",
        })
      );
      syncEngineState();
      return;
    }
    const workspace = state.workspace;
    const layout = workspace.layout || "list";
    const sections = workspace.sections || [];
    const total = workspace.total;
    const returned = workspace.returned !== undefined ? workspace.returned : workspace.nodes.length;
    const countText =
      total === undefined || total === null ? String(returned) : returned < total ? `${returned} / ${total}` : String(total);
    const notice = workspace.notice ? ` · ${workspace.notice}` : "";
    setViewMeta(workspace.label, countText, `Query: ${workspace.query}${notice}`);
    view.setAttribute("role", "region");
    const hasRows = sections.some((section) => Array.isArray(section.nodes) && section.nodes.length > 0);
    if (!hasRows) {
      const filtered = Boolean(state.filterText.trim());
      view.append(
        ExpDom.emptyState(doc, {
          kind: filtered ? "filtered" : "empty",
          title: filtered
            ? `No tasks match “${state.filterText.trim()}” in ${workspace.label}`
            : `No tasks in ${workspace.label}`,
          body: filtered
            ? "The temporary filter returned no matches. Clear it to restore this view."
            : "This view query returned no items. Try another built-in view or open search.",
          actionLabel: filtered ? "Clear filters" : "Open Search",
          onAction: filtered ? () => applyViewFilter("") : () => navigate("/search"),
          secondaryLabel: filtered ? null : "Open List",
          onSecondary: filtered ? null : () => navigate("/tasks"),
        })
      );
      syncEngineState();
      return;
    }
    if (layout === "board") {
      const board = element("div", "board exp-board");
      board.setAttribute("aria-label", workspace.label);
      for (const section of sections) board.append(renderPagedSection(section, layout, workspace.label));
      view.append(board);
    } else {
      for (const section of sections) view.append(renderPagedSection(section, layout, workspace.label));
      if (layout === "outline" && workspace.nodes.length > 0) {
        const levels = workspace.nodes.map((node) => Number(node.level) || 1).filter((level) => level > 1);
        if (levels.length > 0) {
          const note = element("p", "exp-view-query", "Outline rows follow Org hierarchy; Enter opens the read-only detail page.");
          note.setAttribute("aria-hidden", "false");
          view.append(note);
        }
      }
    }
    if (workspace.hasMore && workspace.nextCursor) {
      const more = ExpDom.button
        ? ExpDom.button(doc, {
            label: `Load more (${returned} of ${total})`,
            variant: "secondary",
            size: "sm",
            className: "exp-more-button",
            onClick: () => {
              dispatchPointerCommand(
                "view.loadMore",
                { kind: "view", viewId: workspace.spec ? workspace.spec.viewId || workspace.spec.label : "view", ids: [], count: 1 },
                {}
              );
            },
          })
        : null;
      if (more) view.append(more);
    }
    syncLifecyclePendingDom();
    syncBoardPendingDom();
    syncEngineState();
  }

  function renderActivityView() {
    if (view) view.replaceChildren();
    setViewMeta("My Work — Activity", null, "Derived activity evidence is available per task; no vault write journal is recorded in this read-only session.");
    view.setAttribute("role", "region");
    view.append(
      ExpDom.emptyState(doc, {
        title: "No activity feed in this read-only session",
        body: "Open a task detail page to read recorded LOGBOOK, CLOSED and CLOCK evidence. The S1 workspace records no writes, so there is no write activity to list.",
        actionLabel: "Open List",
        onAction: () => navigate("/tasks"),
      })
    );
    syncEngineState();
  }

  function renderPlaceholderView() {
    if (view) view.replaceChildren();
    const route = state.route || {};
    const label = route.label || (route.kind === "help" ? "Keyboard help" : route.kind === "not-found" ? "Not found" : "View");
    setViewMeta(label, null, "Read-only S1 workspace route.");
    view.setAttribute("role", "region");
    const title =
      route.kind === "not-found"
        ? "Page not found"
        : route.kind === "help"
          ? "Keyboard help"
          : `${label} is not available in the S1 read-only workspace`;
    const body =
      route.kind === "help"
        ? "Use ? or the Help button to open keyboard help, or Escape to close it."
        : route.kind === "not-found"
          ? "The route is unknown. The vault files were not changed."
          : "This route is reserved for later slices. The shell keeps navigation on loopback and never fabricates vault content or writes files.";
    view.append(
      ExpDom.errorState(doc, {
        title,
        reason: body,
        onRetry: () => navigate("/tasks"),
        retryLabel: "Open List",
      })
    );
    syncEngineState();
  }

  function renderInboxView() {
    if (view) view.replaceChildren();
    setViewMeta("Inbox", "0", "Notifications are device-local; none are stored for this vault on this device.");
    view.setAttribute("role", "region");
    view.append(
      ExpDom.emptyState(doc, {
        title: "Inbox is empty",
        body: "Inbox is the notifications centre, not the Triage task queue. Notification records are device-local and this read-only workspace stores none.",
        actionLabel: "Open Triage",
        onAction: () => navigate("/triage"),
        secondaryLabel: "Open Search",
        onSecondary: () => navigate("/search"),
      })
    );
    syncEngineState();
  }

  function renderSavedViewNotFound(id) {
    if (view) view.replaceChildren();
    setViewMeta("View not found", null, `No built-in or device-local view matches ${id || "the requested id"}.`);
    view.setAttribute("role", "region");
    view.append(
      ExpDom.errorState(doc, {
        title: "View not found",
        reason: `No saved view has the id ${id || "(empty)"}. Built-in and device-local definitions were checked in memory and device storage only.`,
        onRetry: () => navigate("/views"),
        retryLabel: "Open Views",
      })
    );
    syncEngineState();
  }

  function buildSavedViewEntry(label, spec, layout) {
    const key = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const canonical =
      state.workspace && state.workspace.query && typeof state.workspace.query === "string"
        ? state.workspace.query
        : spec.baseQuery;
    return {
      id: `local-${key}`,
      label,
      query: canonical,
      layout: layout || spec.layout || "list",
      group: state.display && state.display.group ? state.display.group : spec.group || null,
      sort: state.display && state.display.sort ? state.display.sort : spec.sort || null,
      direction: state.display && state.display.direction ? state.display.direction : spec.direction || null,
    };
  }

  function renderViewsView() {
    if (view) view.replaceChildren();
    const builtins = Modules.workspace.builtinTabs();
    const total = builtins.length + state.savedViews.length;
    setViewMeta("Views", String(total), "Built-in views are read-only; custom saved views are stored on this device only and never written to Org.");
    view.setAttribute("role", "region");
    const holder = element("div", "exp-views-list");
    const addGroup = (heading, entries) => {
      const section = element("section", "exp-group");
      section.append(ExpDom.groupHeader(doc, { label: heading, count: entries.length }));
      const list = element("div", "exp-group-list");
      list.setAttribute("role", "list");
      for (const entry of entries) {
        const row = element("div", "exp-view-row");
        row.setAttribute("role", "listitem");
        const open = element("button", "exp-btn exp-btn-ghost exp-view-open", entry.label);
        open.type = "button";
        open.addEventListener("click", () => navigate(entry.href));
        row.append(open);
        row.append(element("span", "exp-view-badge", entry.badge));
        row.append(element("span", "exp-view-query-text", entry.query));
        if (entry.onDelete) {
          const del = element("button", "exp-btn exp-btn-ghost exp-btn-sm", "Remove");
          del.type = "button";
          del.setAttribute("aria-label", `Remove device-local view ${entry.label}`);
          del.addEventListener("click", () => {
            state.savedViews = state.savedViews.filter((candidate) => candidate.id !== entry.id);
            persistSavedViews();
            renderViewsView();
            updatePagedControls();
            announce(`Removed device-local view ${entry.label}.`);
          });
          row.append(del);
        }
        list.append(row);
      }
      section.append(list);
      holder.append(section);
    };
    addGroup(
      "Built-in views",
      builtins.map((entry) => {
        const view = Modules.workspace.BUILTIN_VIEWS[entry.id];
        return { label: entry.label, href: view.route, badge: "Built-in · read-only", query: view.query };
      })
    );
    addGroup(
      "This device only",
      state.savedViews.map((entry) => ({
        id: entry.id,
        label: entry.label,
        href: Modules.workspace.savedViewPath(entry.id),
        badge: "This device only · Not synced",
        query: entry.query,
        onDelete: true,
      }))
    );
    view.append(holder);
    syncEngineState();
  }

  function renderSettingsView() {
    if (view) view.replaceChildren();
    const caps = state.capabilities || {};
    const limits = caps.limits || {};
    setViewMeta("Settings", null, "Device-local preferences and read-only diagnostics; no vault bytes are changed.");
    view.setAttribute("role", "region");
    const container = element("div", "exp-settings");
    const statusSection = element("section", "exp-detail-section");
    statusSection.append(element("h2", "exp-detail-section-heading", "Workspace"));
    const statusList = element("div", "exp-property-list");
    const addProp = (label, value) => {
      const row = element("div", "exp-property-row");
      row.append(element("span", "exp-property-label", label));
      row.append(element("span", "exp-property-value", value));
      statusList.append(row);
    };
    addProp("Vault", String(caps.vault || "Unknown"));
    addProp("Vault ID", String(caps.vault_id || "Unavailable").slice(0, 16));
    addProp("Protocol", String(caps.protocol_version || "Unavailable"));
    addProp(
      "Mode",
        vaultEditingAllowed()
          ? `Paged workspace with revision-checked ${pagedEditingModeLabel()} only`
          : "Read-only S1 workspace (no vault mutations are sent)"
    );
    addProp("Asset version", String(caps.asset_version || "Unavailable").slice(0, 16));
    addProp(
      "Limits",
      `view page ${limits.view_page_default || "?"}/${limits.view_page_max || "?"}, search ${limits.search_page_default || "?"}/${limits.search_page_max || "?"}, query ${limits.query_bytes || "?"} B`
    );
    addProp("Capabilities", (Array.isArray(caps.methods) ? caps.methods : []).join(", "));
    statusSection.append(statusList);
    container.append(statusSection);

    const prefSection = element("section", "exp-detail-section");
    prefSection.append(element("h2", "exp-detail-section-heading", "Device preferences"));
    const prefRow = element("div", "exp-settings-actions");
    const theme = doc.documentElement ? doc.documentElement.getAttribute("data-theme") || "dark" : "dark";
    const density = doc.documentElement ? doc.documentElement.getAttribute("data-density") || "comfortable" : "comfortable";
    const themeButton = element("button", "exp-btn exp-btn-secondary exp-btn-sm", `Theme: ${theme === "light" ? "Light" : "Dark"} (toggle)`);
    themeButton.type = "button";
    themeButton.addEventListener("click", () => {
      persistDevicePreference({ theme: theme === "light" ? "dark" : "light" });
      renderSettingsView();
    });
    const densityButton = element("button", "exp-btn exp-btn-secondary exp-btn-sm", `Density: ${density === "dense" ? "Dense" : "Comfortable"} (toggle)`);
    densityButton.type = "button";
    densityButton.addEventListener("click", () => {
      persistDevicePreference({ density: density === "dense" ? "comfortable" : "dense" });
      renderSettingsView();
    });
    prefRow.append(themeButton, densityButton);
    prefSection.append(prefRow);
    prefSection.append(element("p", "exp-field-hint", "Preferences are device-local and keyed by the vault identity. They are never written to Org files."));
    container.append(prefSection);

    const keymapSection = element("section", "exp-detail-section");
    keymapSection.append(element("h2", "exp-detail-section-heading", "Keyboard shortcuts"));
    const keymapState = state.keymapPrefs || {};
    const keymapRow = element("div", "exp-settings-actions");
    const keymapButton = element(
      "button",
      "exp-btn exp-btn-secondary exp-btn-sm",
      "Edit keyboard shortcuts…"
    );
    keymapButton.type = "button";
    keymapButton.id = "settings-keymap-open";
    keymapButton.setAttribute("data-focus-key", "settings-keymap-open");
    keymapButton.addEventListener("click", () => {
      if (!engine) return;
      engine.invoke("keymap.edit", {
        source: "pointer",
        target: engine.targetFor("keymap.edit", 1),
        args: { triggerId: "settings-keymap-open" },
      });
    });
    keymapRow.append(keymapButton);
    keymapSection.append(keymapRow);
    keymapSection.append(
      element(
        "p",
        "exp-field-hint",
        keymapState.persisted
          ? "A shortcut map is saved on this device for this vault. Session changes apply immediately; Save to this device persists them. Remaps are device-local and are never written to Org."
          : "No shortcut map is saved on this device yet. Session :map/:unmap changes and editor edits apply immediately; save them from the shortcut editor to keep them across reloads. Remaps are device-local and never write to Org."
      )
    );
    container.append(keymapSection);

    const diagSection = element("section", "exp-detail-section");
    diagSection.append(element("h2", "exp-detail-section-heading", "Diagnostics"));
    if (state.pagedDiagnosticsError) {
      diagSection.append(ExpDom.banner(doc, { kind: "warning", title: "Diagnostics unavailable", body: state.pagedDiagnosticsError }));
    }
    if (!state.pagedDiagnostics) {
      if (!state.pagedDiagnosticsError) diagSection.append(element("p", "exp-field-hint", state.capabilities && Array.isArray(state.capabilities.methods) && !state.capabilities.methods.includes("diagnostics.list") ? "This service does not report diagnostics.list." : "No diagnostics have been loaded yet."));
    } else {
      const summary = Modules.workspace.diagnosticsSummary(state.pagedDiagnostics);
      diagSection.append(
        element(
          "p",
          "exp-field-hint",
          state.pagedDiagnostics.coordination_checked
            ? `${summary.count} diagnostic${summary.count === 1 ? "" : "s"} (coordination directory checked). Read-only guidance; nothing is resolved or rewritten.`
            : `${summary.count} diagnostic${summary.count === 1 ? "" : "s"} (no coordination directory configured). Read-only guidance; nothing is resolved or rewritten.`
        )
      );
      if (summary.lines.length > 0) {
        const list = element("div", "exp-diagnostics-list");
        for (const entry of summary.lines) {
          const row = element("div", "exp-diagnostic-row");
          row.append(element("span", "exp-diagnostic-kind", entry.kind));
          row.append(element("span", "exp-diagnostic-location", entry.location));
          row.append(element("span", "exp-diagnostic-message", entry.message));
          if (entry.guidance) row.append(element("span", "exp-diagnostic-guidance", entry.guidance));
          list.append(row);
        }
        diagSection.append(list);
      }
    }
    container.append(diagSection);
    view.append(container);
    syncEngineState();
  }

  function persistDevicePreference(patch) {
    const store = storage();
    const key = deviceKey("preferences");
    let prefs = {};
    if (store) {
      try {
        const raw = store.getItem(key) || store.getItem("exponential.web.preferences");
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) prefs = parsed;
        }
      } catch (error) {
        prefs = {};
      }
    }
    const merged = { ...prefs, ...patch };
    if (store) {
      try {
        store.setItem(key, JSON.stringify(merged));
        store.setItem("exponential.web.active-vault", activeVaultStorageValue());
        if (typeof store.removeItem === "function") {
          store.removeItem("exponential.web.preferences");
        }
      } catch (error) {
        // Best effort device-local preference persistence.
      }
    }
    applyPreferenceAttributes(merged);
  }

  function renderDetailLoading() {
    if (view) view.replaceChildren();
    setViewMeta("Task detail", null, "Loading read-only node detail…");
    view.setAttribute("role", "region");
    view.append(ExpDom.loadingState(doc, { variant: "detail", label: "Loading task detail…" }));
    syncEngineState();
  }

  function renderDetailErrorPage() {
    if (view) view.replaceChildren();
    const error = state.detailError || { title: "Could not load task", reason: "Unknown error" };
    setViewMeta(error.title || "Task detail", null, error.source || "");
    view.setAttribute("role", "region");
    view.append(
      ExpDom.errorState(doc, {
        title: error.title || "Could not load task",
        reason: error.reason || "The node could not be read.",
        details: error.details || null,
        onRetry: error.onRetry || (() => reloadCurrentRoute()),
        retryLabel: error.retryLabel || "Back",
      })
    );
    if (Array.isArray(error.matches) && error.matches.length > 0) {
      const list = element("div", "exp-diagnostics-list");
      for (const match of error.matches) {
        const row = element("div", "exp-diagnostic-row");
        row.append(element("span", "exp-diagnostic-kind", match.id || match.exp_key || "match"));
        row.append(element("span", "exp-diagnostic-location", `${match.path || "(unknown)"}:${match.line || 0}`));
        row.append(element("span", "exp-diagnostic-message", match.title || "(untitled)"));
        list.append(row);
      }
      view.append(list);
    }
    if (error.title === "Not found" || error.title === "Ambiguous node") {
      const searchAction = element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Search vault");
      searchAction.type = "button";
      searchAction.addEventListener("click", () => navigate("/search"));
      view.append(searchAction);
    }
    syncEngineState();
  }

  function copyText(text, label) {
    const value = String(text || "");
    if (!value) return;
    const clipboard = win && win.navigator && win.navigator.clipboard;
    if (clipboard && typeof clipboard.writeText === "function") {
      Promise.resolve(clipboard.writeText(value))
        .then(() => announce(`${label} copied.`))
        .catch(() => announce(`Could not copy ${label.toLowerCase()}.`));
    } else {
      announce(`Clipboard access is unavailable; ${label.toLowerCase()} was not copied.`);
    }
  }

  function fieldSurfaceModel(surface, node) {
    if (!node) return null;
    const id = node.id ? String(node.id) : "";
    const matches = (candidate) =>
      Boolean(candidate) &&
      ((id && candidate.id && String(candidate.id) === id) ||
        (!id && nodeKey(candidate) === nodeKey(node)));
    if (surface === "detail") {
      const model = state.detail && state.detail.model ? state.detail.model : null;
      return model && matches(model.node) ? model : null;
    }
    if (surface === "peek") {
      const frame = currentPeekFrame();
      const model = frame && frame.model ? frame.model : null;
      return model && matches(model.node) ? model : null;
    }
    return null;
  }

  function fieldEditorNode(editor) {
    if (!editor) return null;
    const model =
      editor.surface === "detail"
        ? state.detail && state.detail.model
        : editor.surface === "peek" && currentPeekFrame()
          ? currentPeekFrame().model
          : null;
    if (model && model.node && String(model.node.id || "") === String(editor.nodeId)) {
      return model.node;
    }
    return findNodeById(editor.nodeId);
  }

  function fieldSurfaceMatchesRoute(surface) {
    if (surface === "detail") {
      return Boolean(
        state.route &&
          (state.route.kind === "detail" || state.route.kind === "key") &&
          state.detail &&
          state.detail.model
      );
    }
    if (surface === "peek") {
      return Boolean(
        isPaged() &&
          state.peekOpen &&
          currentPeekFrame() &&
          currentPeekFrame().model
      );
    }
    return false;
  }

  function fieldUnavailableReason(field, node, surface, model, ignorePending) {
    if (!isPaged()) {
      return "Field editing is available on paged task detail and Peek.";
    }
    if (isConflictsRoute()) {
      return "Read-only conflicts view: field editing is unavailable.";
    }
    if (state.historyPending) {
      return "Wait for the active undo/redo step to finish before editing.";
    }
    if (!state.connected) {
      return "Not connected to the local service.";
    }
    if (state.boardPending) return "Wait for the active board move to finish before editing.";
    if (state.structurePending) {
      return "Wait for the active structure edit to finish before editing.";
    }
    if (state.treePending) return "Wait for the active subtree edit to finish before editing.";
    if (state.lifecyclePending) {
      return "Wait for the active status change to finish before editing.";
    }
    if (!ignorePending && state.bulkPending) {
      return "Wait for the active bulk action to finish before editing.";
    }
    if (!ignorePending && (composerPending() || composerOpen())) {
      return "Wait for the active capture to finish before editing.";
    }
    if (!ignorePending && titleSavePending() && !fieldSavePending()) {
      return "Wait for the current save before editing.";
    }
    if (!node) {
      return "No managed task is selected.";
    }
    if (!managedNodeId(node)) {
      return "This node has no Org ID; field editing is unsupported and no changes were written.";
    }
    const caps = state.capabilities || {};
    const methods = Array.isArray(caps.methods) ? caps.methods : [];
    if (caps.editing !== true) {
      return "Vault is read-only; field editing is unavailable and no changes were written.";
    }
    const method = Modules.fields ? Modules.fields.commandForField(field) : null;
    if (!method || !methods.includes(method)) {
      return `Unsupported: this service does not provide ${method || "this field command"}.`;
    }
    if (!methods.includes("mutations.retry_scope")) {
      return "Field editing is unavailable: the service does not provide mutations.retry_scope.";
    }
    if (!state.retryScope) {
      return "Field editing is unavailable: the service did not provide a retry scope.";
    }
    if (state.stale) {
      return "Reload the current vault before editing; this view is stale.";
    }
    if (!fieldSurfaceMatchesRoute(surface) || !fieldSurfaceModel(surface, node)) {
      return "Open this task in detail or Peek to edit fields.";
    }
    const data = model || fieldSurfaceModel(surface, node);
    if (data && data.location && Number(data.location.level) === 0) {
      return "Field editing requires a task headline; file-level nodes are read-only.";
    }
    if (field === "body") {
      if (!data || data.bodyEditable === false) {
        return `Description editing is unsupported: ${
          (data && data.bodyReason) || "the shared command cannot edit this body."
        }`;
      }
    }
    if (!ignorePending && fieldSavePending()) {
      return "Wait for the current field save to finish.";
    }
    return null;
  }

  function fieldTriggerDisplay(field, node, model) {
    if (!Modules.fields) return "";
    switch (field) {
      case "priority":
        return Modules.fields.priorityLabel(node && node.priority);
      case "scheduled":
        return String((node && node.scheduled) || "") || "Not scheduled";
      case "deadline":
        return String((node && node.deadline) || "") || "No deadline";
      case "effort":
        return String((model && model.effort) || "") || "No estimate";
      case "energy": {
        const local = model && model.localEnergy ? model.localEnergy : "";
        if (local) return Modules.fields.energyLabel(local);
        const effective = (model && model.energyEffective) || (node && node.energy) || "";
        return effective ? `Inherit (${effective})` : "Inherit";
      }
      case "tags":
        return "Edit labels";
      case "body":
        return "Edit description";
      default:
        return "";
    }
  }

  function buildInheritedTagList(model, className) {
    const holder = ExpDom.h(doc, "span", {
      class: "exp-inherited-tags" + (className ? " " + className : ""),
    });
    const sources = (model && model.inheritedTagSources) || {};
    const inherited = model && Array.isArray(model.inheritedTags) ? model.inheritedTags : [];
    for (const tag of inherited) {
      const entry = ExpDom.h(doc, "span", { class: "exp-inherited-tag" });
      const source = sources[tag] || "inherited";
      entry.append(
        ExpDom.tagPill(doc, tag, { inherited: true, source })
      );
      entry.append(
        ExpDom.h(doc, "span", {
          class: "exp-label-origin",
          text: `from ${source}`,
        })
      );
      holder.append(entry);
    }
    return holder;
  }

  function buildTagDisplay(node, model) {
    const holder = ExpDom.h(doc, "span", { class: "exp-field-tags" });
    const effective =
      model && Array.isArray(model.tags)
        ? model.tags
        : node && Array.isArray(node.tags)
          ? node.tags
          : [];
    const inherited = new Set(
      model && Array.isArray(model.inheritedTags) ? model.inheritedTags : []
    );
    const sources = (model && model.inheritedTagSources) || {};
    if (effective.length === 0) {
      holder.append(
        ExpDom.h(doc, "span", { class: "exp-property-value is-empty", text: "Add labels" })
      );
      return holder;
    }
    for (const tag of effective) {
      if (inherited.has(tag)) {
        const entry = ExpDom.h(doc, "span", { class: "exp-inherited-tag" });
        const source = sources[tag] || "inherited";
        entry.append(ExpDom.tagPill(doc, tag, { inherited: true, source }));
        entry.append(
          ExpDom.h(doc, "span", {
            class: "exp-label-origin",
            text: `from ${source}`,
          })
        );
        holder.append(entry);
      } else {
        holder.append(ExpDom.tagPill(doc, tag, { inherited: false }));
      }
    }
    return holder;
  }

  function fieldTriggerButton(field, node, surface, reason, labelText) {
    const label = Modules.fields.fieldLabel(field);
    const trigger = ExpDom.h(doc, "button", {
      type: "button",
      class: "exp-property-trigger exp-field-trigger",
      "data-field-trigger": field,
      "data-field-surface": surface,
      "data-field-key": fieldFeedbackKey(itemId(node), field),
      "aria-label": reason
        ? `${label}: ${labelText}. ${reason}`
        : `Edit ${label}: ${labelText}`,
      title: reason || `Edit ${label}`,
      disabled: reason ? true : undefined,
      on: {
        click: (event) => {
          if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          if (reason) {
            announce(reason);
            return;
          }
          openFieldEditor(field, node, surface);
        },
      },
    });
    trigger.append(ExpDom.h(doc, "span", { class: "exp-btn-label", text: labelText }));
    return trigger;
  }

  function updateAllFieldFeedbackDom() {
    for (const root of [view, peekRegion]) {
      if (!root) continue;
      const walk = (node) => {
        if (!node || typeof node !== "object") return;
        const attr = (name) =>
          typeof node.getAttribute === "function" ? node.getAttribute(name) : null;
        const statusKey = attr("data-field-status");
        if (statusKey) {
          const feedback = state.fieldFeedback.get(statusKey);
          const message = feedback && feedback.message ? feedback.message : "";
          node.textContent = message;
          node.hidden = !message;
          if (!message && typeof node.setAttribute === "function") node.setAttribute("hidden", "");
          if (message && typeof node.removeAttribute === "function") node.removeAttribute("hidden");
          if (typeof node.setAttribute === "function") {
            node.setAttribute("role", feedback && feedback.reloadOffer ? "alert" : "status");
            node.setAttribute("aria-live", feedback && feedback.reloadOffer ? "assertive" : "polite");
            node.setAttribute("data-feedback-phase", feedback ? feedback.phase || "" : "");
          }
        }
        const reloadKey = attr("data-field-reload");
        if (reloadKey) {
          const feedback = state.fieldFeedback.get(reloadKey);
          const offer = Boolean(feedback && feedback.reloadOffer);
          node.hidden = !offer;
          if (offer && typeof node.removeAttribute === "function") node.removeAttribute("hidden");
          else if (!offer && typeof node.setAttribute === "function") node.setAttribute("hidden", "");
        }
        const copyKey = attr("data-field-copy");
        if (copyKey) {
          const feedback = state.fieldFeedback.get(copyKey);
          const offer = Boolean(feedback && feedback.copyOffer);
          node.hidden = !offer;
          if (offer && typeof node.removeAttribute === "function") node.removeAttribute("hidden");
          else if (!offer && typeof node.setAttribute === "function") node.setAttribute("hidden", "");
        }
        const controlKey = attr("data-field-control");
        if (controlKey) {
          const feedback = state.fieldFeedback.get(controlKey);
          const pending = Boolean(
            feedback &&
              (feedback.pending ||
                feedback.phase === "pending" ||
                feedback.phase === "saving" ||
                feedback.phase === "acknowledged")
          );
          if (typeof node.setAttribute === "function") {
            node.setAttribute("data-pending", String(pending));
            node.setAttribute("aria-busy", String(pending));
            const locked =
              pending ||
              state.stale ||
              !state.connected ||
              Boolean(feedback && feedback.reloadOffer && feedback.phase !== "reloaded");
            node.setAttribute("aria-disabled", String(locked));
          }
        }
        for (const child of Array.from(node.children || [])) walk(child);
      };
      walk(root);
    }
    updateFieldEditorDom();
  }

  function fieldEditorLocked(editor) {
    return Boolean(
      fieldSavePending() ||
        state.stale ||
        state.connected === false ||
        !state.retryScope ||
        (editor && editor.surface && !fieldSurfaceMatchesRoute(editor.surface))
    );
  }

  function updateFieldEditorDom() {
    const editor = state.fieldEditor;
    if (!editor || !editor.nodes) return;
    const nodes = editor.nodes;
    const feedback = state.fieldFeedback.get(editor.key);
    const pending = fieldSavePending();
    const locked = fieldEditorLocked(editor);
    if (nodes.input) {
      nodes.input.readOnly = locked;
      if (typeof nodes.input.setAttribute === "function") {
        if (locked) nodes.input.setAttribute("readonly", "");
        else nodes.input.removeAttribute("readonly");
      }
      if (nodes.input.tagName === "SELECT") {
        nodes.input.value = editor.draft || "";
      }
      if (typeof nodes.input.setAttribute === "function") {
        nodes.input.setAttribute("aria-disabled", String(locked));
        nodes.input.setAttribute("data-pending", String(Boolean(pending)));
        nodes.input.setAttribute("aria-busy", String(Boolean(pending)));
      }
    }
    for (const button of [nodes.saveButton, nodes.cancelButton]) {
      if (!button || typeof button.setAttribute !== "function") continue;
      button.setAttribute("aria-disabled", String(Boolean(locked && button === nodes.saveButton)));
      button.setAttribute("data-pending", String(Boolean(pending)));
      button.setAttribute("aria-busy", String(Boolean(pending)));
    }
    if (nodes.wrapper && typeof nodes.wrapper.setAttribute === "function") {
      nodes.wrapper.setAttribute("data-pending", String(Boolean(pending)));
      nodes.wrapper.setAttribute("aria-busy", String(Boolean(pending)));
      nodes.wrapper.setAttribute("data-feedback-phase", feedback ? feedback.phase || "" : "");
    }
    if (nodes.statusNode) {
      const message = feedback && feedback.message ? feedback.message : "";
      nodes.statusNode.textContent = message;
      nodes.statusNode.hidden = !message;
      if (!message && typeof nodes.statusNode.setAttribute === "function") nodes.statusNode.setAttribute("hidden", "");
      if (message && typeof nodes.statusNode.removeAttribute === "function") nodes.statusNode.removeAttribute("hidden");
      if (typeof nodes.statusNode.setAttribute === "function") {
        nodes.statusNode.setAttribute("role", feedback && feedback.reloadOffer ? "alert" : "status");
        nodes.statusNode.setAttribute("aria-live", feedback && feedback.reloadOffer ? "assertive" : "polite");
      }
    }
    if (nodes.reloadButton) {
      const offer = Boolean(feedback && feedback.reloadOffer);
      nodes.reloadButton.hidden = !offer;
      if (offer && typeof nodes.reloadButton.removeAttribute === "function") nodes.reloadButton.removeAttribute("hidden");
      else if (!offer && typeof nodes.reloadButton.setAttribute === "function") nodes.reloadButton.setAttribute("hidden", "");
    }
    if (nodes.copyButton) {
      const offer = Boolean(feedback && feedback.copyOffer);
      nodes.copyButton.hidden = !offer;
      if (offer && typeof nodes.copyButton.removeAttribute === "function") nodes.copyButton.removeAttribute("hidden");
      else if (!offer && typeof nodes.copyButton.setAttribute === "function") nodes.copyButton.setAttribute("hidden", "");
    }
    if (nodes.errorNode) {
      nodes.errorNode.textContent = editor.validationError || "";
      nodes.errorNode.hidden = !editor.validationError;
    }
    if (nodes.input && typeof nodes.input.setAttribute === "function") {
      nodes.input.setAttribute("aria-invalid", editor.validationError ? "true" : "false");
    }
  }

  function buildFieldEditorControl(editor, node, model) {
    const field = editor.field;
    const key = editor.key;
    const label = Modules.fields.fieldLabel(field);
    const fieldId = `${editor.surface}-${field}-editor`;
    const wrapper = ExpDom.h(doc, "div", {
      class: "exp-field-editor",
      "data-field-editor": field,
      "data-field-key": key,
    });
    let input = null;
    if (field === "priority" || field === "energy") {
      input = ExpDom.h(doc, "select", {
        class: "exp-input exp-field-input",
        id: fieldId,
        "data-field-input": field,
        "aria-label": `Edit ${label}`,
      });
      if (field === "priority") {
        input.append(
          ExpDom.h(doc, "option", {
            value: "",
            disabled: true,
            text: "No priority (clearing unsupported)",
          })
        );
        for (const choice of Modules.fields.PRIORITY_CHOICES) {
          input.append(ExpDom.h(doc, "option", { value: choice.value, text: choice.label }));
        }
      } else {
        input.append(
          ExpDom.h(doc, "option", {
            value: "",
            disabled: true,
            text: "Inherit (removing EXP_ENERGY unsupported)",
          })
        );
        for (const choice of Modules.fields.ENERGY_CHOICES) {
          input.append(ExpDom.h(doc, "option", { value: choice.value, text: choice.label }));
        }
      }
      input.value = editor.draft || "";
    } else if (field === "body") {
      input = ExpDom.h(doc, "textarea", {
        class: "exp-input exp-field-textarea",
        id: fieldId,
        rows: "6",
        "data-field-input": field,
        "aria-label": "Edit description",
      });
      input.value = editor.draft;
    } else {
      const placeholders = {
        tags: "local-tag, another",
        effort: "H:MM",
        scheduled: "YYYY-MM-DD or <YYYY-MM-DD Day HH:MM>",
        deadline: "YYYY-MM-DD or <YYYY-MM-DD Day HH:MM>",
      };
      input = ExpDom.h(doc, "input", {
        type: "text",
        class: "exp-input exp-field-input" + (field === "effort" ? " exp-mono" : ""),
        id: fieldId,
        "data-field-input": field,
        "aria-label":
          field === "tags"
            ? "Edit local tags"
            : `Edit ${label}`,
        autocomplete: "off",
        spellcheck: "false",
        placeholder: placeholders[field] || "",
      });
      input.value = editor.draft;
    }
    const hints = {
      priority: "Clearing priority is unsupported by node.set_priority.",
      energy: (() => {
        const effective = (model && model.energyEffective) || (node && node.energy) || "";
        return effective && !editor.draft
          ? `Inherited value: ${effective}. Removing EXP_ENERGY is unsupported by node.set_energy.`
          : "Removing EXP_ENERGY to inherit is unsupported by node.set_energy.";
      })(),
      tags:
        "Edit local tags only; inherited tags stay locked with their origin. Separate tags with commas or spaces.",
      scheduled: "Enter YYYY-MM-DD, today, tomorrow, +Nd, weekday, or an Org timestamp.",
      deadline: "Enter YYYY-MM-DD, today, tomorrow, +Nd, weekday, or an Org timestamp.",
      effort: "Use H:MM, such as 0:45.",
      body:
        "Mod+Enter or Save applies node.edit_body. Exact CRLF, drawers and unrelated bytes are preserved.",
    };
    wrapper.append(input);
    if (field === "tags") {
      const inherited = buildInheritedTagList(model, "exp-field-inherited");
      if (inherited.children.length > 0) wrapper.append(inherited);
    }
    if (hints[field]) {
      wrapper.append(ExpDom.h(doc, "span", { class: "exp-field-hint", text: hints[field] }));
    }
    const errorNode = ExpDom.h(doc, "span", {
      class: "exp-field-error",
      id: fieldId + "-error",
      role: "alert",
      hidden: !editor.validationError,
      text: editor.validationError || "",
    });
    wrapper.append(errorNode);
    if (typeof input.setAttribute === "function") {
      input.setAttribute("aria-describedby", fieldId + "-error");
    }
    const actions = ExpDom.h(doc, "div", { class: "exp-field-actions" });
    const saveButton = ExpDom.h(doc, "button", {
      type: "button",
      class: "exp-btn exp-btn-primary exp-btn-sm exp-field-save",
      text: "Save",
      on: {
        click: (event) => {
          if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          if (fieldSavePending()) {
            announce("Save in progress; wait for the result before saving.");
            return;
          }
          invokeEditorCommand("editor.commit", {});
        },
      },
    });
    const cancelButton = ExpDom.h(doc, "button", {
      type: "button",
      class: "exp-btn exp-btn-ghost exp-btn-sm exp-field-cancel",
      text: "Cancel",
      on: {
        click: (event) => {
          if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          invokeEditorCommand("editor.cancel", {});
        },
      },
    });
    const reloadButton = ExpDom.h(doc, "button", {
      type: "button",
      class: "exp-btn exp-btn-ghost exp-btn-sm exp-field-reload",
      "data-field-reload": key,
      hidden: true,
      text: "Reload latest",
      on: { click: () => reloadVault() },
    });
    const copyButton = ExpDom.h(doc, "button", {
      type: "button",
      class: "exp-btn exp-btn-ghost exp-btn-sm exp-field-copy",
      "data-field-copy": key,
      hidden: true,
      text: "Copy mine",
      on: { click: () => copyText(editor.draft || "", "Draft text") },
    });
    actions.append(saveButton, cancelButton, reloadButton, copyButton);
    const statusNode = ExpDom.h(doc, "span", {
      class: "exp-field-status",
      "data-field-status": key,
      role: "status",
      "aria-live": "polite",
      hidden: true,
    });
    wrapper.append(actions, statusNode);
    editor.nodes = {
      input,
      saveButton,
      cancelButton,
      reloadButton,
      copyButton,
      statusNode,
      errorNode,
      wrapper,
    };
    const handleInput = () => {
      if (!state.fieldEditor || state.fieldEditor !== editor) return;
      if (fieldEditorLocked(editor)) {
        input.value = editor.draft || "";
        updateFieldEditorDom();
        return;
      }
      editor.draft = String(input.value === undefined || input.value === null ? "" : input.value);
      editor.validationError = "";
      const top = engine && typeof engine.topLayer === "function" ? engine.topLayer() : null;
      if (top && top.kind === "editor" && top.data) {
        engine.updateTopLayerData({
          draft: editor.draft,
          dirty: editor.draft !== editor.original,
        });
      }
      const currentNode = fieldEditorNode(editor);
      const currentModel = fieldModelForNode(editor.nodeId);
      if (currentNode) {
        const mapKey = fieldDraftMapKey(editor.nodeId, field);
        if (editor.draft !== editor.original) {
          state.fieldDrafts.set(mapKey, editor.draft);
          if (!state.fieldBases.has(mapKey)) {
            const revision = revisionForNode(currentNode, editor.surface);
            if (revision) state.fieldBases.set(mapKey, { [currentNode.path]: revision });
          }
          scheduleFieldDraftSave(currentNode, field, editor.draft, {
            model: currentModel,
            surface: editor.surface,
          });
        } else {
          state.fieldDrafts.delete(mapKey);
          state.fieldBases.delete(mapKey);
          if (state.fieldDraftTimerKey === mapKey) cancelFieldDraftTimer();
          if (Modules.drafts && storage() && currentDraftStore()) {
            const store = currentDraftStore();
            store.remove(fieldDraftId(editor.nodeId, field));
            state.draftReasserted.delete(fieldDraftId(editor.nodeId, field));
          }
        }
      }
      updateFieldEditorDom();
    };
    input.addEventListener("input", handleInput);
    if (field === "priority" || field === "energy") {
      input.addEventListener("change", handleInput);
    }
    input.addEventListener("keyup", captureFieldEditorSelection);
    input.addEventListener("select", captureFieldEditorSelection);
    input.addEventListener("click", captureFieldEditorSelection);
    if (editor.validationError) {
      if (typeof input.focus === "function" && !editor.shouldFocus) input.focus();
    }
    return wrapper;
  }

  function buildFieldControl(field, node, surface, model) {
    const key = fieldFeedbackKey(itemId(node), field);
    const reason = fieldUnavailableReason(field, node, surface, model);
    const wrapper = ExpDom.h(doc, "div", {
      class: "exp-property-value exp-field-control",
      "data-field-control-row": field,
      "data-field-key": key,
    });
    const editorActive = Boolean(
      state.fieldEditor &&
        state.fieldEditor.key === key &&
        state.fieldEditor.surface === surface
    );
    if (editorActive) {
      wrapper.append(buildFieldEditorControl(state.fieldEditor, node, model));
      return wrapper;
    }
    const label = Modules.fields.fieldLabel(field);
    if (field === "tags") {
      wrapper.append(buildTagDisplay(node, model));
      wrapper.append(fieldTriggerButton(field, node, surface, reason, "Edit labels"));
    } else {
      const display = fieldTriggerDisplay(field, node, model);
      wrapper.append(fieldTriggerButton(field, node, surface, reason, display));
    }
    if (reason) {
      const reasonId = `${surface}-${field}-${itemId(node)}-reason`;
      wrapper.append(
        ExpDom.h(doc, "span", {
          class: "exp-field-reason",
          id: reasonId,
          text: reason,
        })
      );
      const trigger = findDescendant(wrapper, (candidate) =>
        candidate && candidate.getAttribute && candidate.getAttribute("data-field-trigger") === field
      );
      if (trigger) trigger.setAttribute("aria-describedby", reasonId);
    }
    wrapper.append(
      ExpDom.h(doc, "span", {
        class: "exp-field-status",
        "data-field-status": key,
        role: "status",
        "aria-live": "polite",
        hidden: true,
      })
    );
    return wrapper;
  }

  function fieldEditorTarget() {
    const active = activeViewEntry();
    const node = state.fieldEditor ? fieldEditorNode(state.fieldEditor) : selectedNode();
    const id = node ? itemId(node) : null;
    return {
      kind: "nodes",
      ids: id ? [id] : [],
      activeId: id,
      selectedIds: state.selectedKeys.slice(),
      viewId: active ? active.id : null,
      surface: active ? active.layout : null,
      layout: active ? active.layout : null,
      count: 1,
    };
  }

  function invokeEditorCommand(commandId, args) {
    if (!engine) return executeCommand(commandId, fieldEditorTarget(), { source: "pointer", args: args || {} });
    const invocation = engine.invoke(commandId, {
      source: "pointer",
      target: engine.targetFor(commandId, 1),
      args: args || {},
    });
    return invocation && invocation.result !== undefined ? invocation.result : invocation;
  }

  function fieldReturnTarget(node, surface, field) {
    return {
      ...currentReturnTarget(),
      surface: surface || currentReturnTarget().surface,
      itemId: itemId(node),
      fieldTrigger: field,
      fieldSurface: surface,
    };
  }

  function openFieldEditor(field, node, surface, options) {
    if (!Modules.fields) return false;
    const config = options || {};
    if (!node) {
      announce("Select a task before editing fields.");
      return false;
    }
    if (state.inlineEditor) {
      announce("Finish or cancel title editing before editing another field.");
      return false;
    }
    if (state.fieldEditor) {
      if (
        state.fieldEditor.nodeId === itemId(node) &&
        state.fieldEditor.field === field &&
        state.fieldEditor.surface === surface
      ) {
        if (state.fieldEditor.nodes && state.fieldEditor.nodes.input) {
          state.fieldEditor.nodes.input.focus();
        }
        updateFieldEditorDom();
        return true;
      }
      announce("Finish or cancel the active field edit before editing another field.");
      return false;
    }
    const model = fieldSurfaceModel(surface, node);
    const reason = fieldUnavailableReason(field, node, surface, model);
    if (reason) {
      announce(reason);
      return false;
    }
    const nodeId = itemId(node);
    const key = fieldFeedbackKey(nodeId, field);
    const mapKey = fieldDraftMapKey(nodeId, field);
    const initial = fieldInitialValue(field, node, model);
    let draft = initial;
    let recovered = Boolean(config.recovered);
    if (state.fieldDrafts.has(mapKey)) {
      draft = state.fieldDrafts.get(mapKey);
      recovered = true;
      const storedBase = state.fieldBases.get(mapKey);
      if (storedBase && Object.keys(storedBase).length > 0) {
        state.fieldBases.set(mapKey, { ...storedBase });
      }
    } else if (Modules.drafts && state.drafts.length > 0) {
      const stored = state.drafts.find(
        (entry) =>
          entry.kind === "edit" &&
          entry.target === nodeId &&
          entry.field === field &&
          draftStatus(entry) === "current"
      );
      if (stored && stored.content !== initial) {
        draft = stored.content;
        recovered = true;
        state.fieldDrafts.set(mapKey, draft);
        state.fieldBases.set(mapKey, { ...stored.base_revisions });
      }
    }
    const editor = {
      nodeId,
      nodeKey: nodeKey(node),
      path: node.path,
      surface,
      field,
      key,
      command: Modules.fields.commandForField(field),
      original: initial,
      draft,
      selectionStart: String(draft).length,
      selectionEnd: String(draft).length,
      selectionDirection: "none",
      shouldFocus: true,
      recovered,
      validationError: "",
      nodes: null,
    };
    state.fieldEditor = editor;
    state.fieldFeedback.delete(key);
    if (engine && typeof engine.openLayer === "function") {
      engine.openLayer({
        kind: "editor",
        scope: "editor",
        returnTarget: fieldReturnTarget(node, surface, field),
        data: {
          fieldId: `edit-${field}`,
          field,
          surface,
          nodeId,
          path: node.path,
          multiline: field === "body",
          original: initial,
          draft,
          dirty: draft !== initial,
        },
      });
    }
    refreshFieldSurface(surface);
    syncFieldEditorDom();
    announce(
      recovered
        ? `Recovered local draft for ${Modules.fields.fieldLabel(field).toLowerCase()}.`
        : `Editing ${Modules.fields.fieldLabel(field).toLowerCase()}.`
    );
    return true;
  }

  function captureFieldEditorSelection() {
    const editor = state.fieldEditor;
    if (!editor || !editor.nodes || !editor.nodes.input) return;
    const input = editor.nodes.input;
    const locked = fieldEditorLocked(editor);
    if (locked) {
      if (String(input.value === undefined || input.value === null ? "" : input.value) !== editor.draft) {
        input.value = editor.draft || "";
      }
    } else {
      editor.draft = String(input.value === undefined || input.value === null ? editor.draft : input.value);
    }
    if (typeof input.selectionStart === "number" && Number.isFinite(input.selectionStart)) {
      editor.selectionStart = input.selectionStart;
      editor.selectionEnd =
        typeof input.selectionEnd === "number" && Number.isFinite(input.selectionEnd)
          ? input.selectionEnd
          : input.selectionStart;
      if (typeof input.selectionDirection === "string") {
        editor.selectionDirection = input.selectionDirection;
      }
    }
    if (doc.activeElement === input) editor.shouldFocus = true;
  }

  function syncFieldEditorDom() {
    const editor = state.fieldEditor;
    if (!editor) return false;
    updateFieldEditorDom();
    const input = editor.nodes && editor.nodes.input;
    if (!input) return false;
    if (
      typeof input.setSelectionRange === "function" &&
      Number.isFinite(editor.selectionStart) &&
      input.tagName !== "SELECT"
    ) {
      const length = String(input.value || "").length;
      const start = Math.max(0, Math.min(editor.selectionStart, length));
      const end = Number.isFinite(editor.selectionEnd)
        ? Math.max(start, Math.min(editor.selectionEnd, length))
        : start;
      try {
        input.setSelectionRange(start, end, editor.selectionDirection || "none");
      } catch (error) {
        // Minimal DOM doubles may not implement selection ranges.
      }
    }
    if (editor.shouldFocus) {
      editor.shouldFocus = false;
      if (typeof input.focus === "function") input.focus();
    }
    return true;
  }

  function refreshFieldSurface(surface) {
    if (!isPaged()) {
      renderView();
      return;
    }
    if (surface === "peek") {
      if (state.peekOpen) renderPagedPeek();
      updatePagedControls();
      return;
    }
    if (surface === "detail") {
      renderDetailView();
      updatePagedControls();
      return;
    }
    renderPagedView();
    if (state.peekOpen) renderPagedPeek();
    updatePagedControls();
  }

  function captureSurfaceScroll(surface) {
    const main = mainScrollScroller();
    const snapshot = {
      mainTop: main ? Number(main.scrollTop) || 0 : 0,
      mainLeft: main ? Number(main.scrollLeft) || 0 : 0,
      peekTop: null,
    };
    if (state.peekOpen) {
      const body = peekBodyElement();
      if (body) snapshot.peekTop = Number(body.scrollTop) || 0;
    }
    return snapshot;
  }

  function restoreSurfaceScroll(surface, snapshot) {
    if (!snapshot) return;
    const main = mainScrollScroller();
    if (main) {
      main.scrollTop = snapshot.mainTop;
      main.scrollLeft = snapshot.mainLeft;
    }
    if (state.peekOpen) {
      const body = peekBodyElement();
      if (body && snapshot.peekTop !== null) body.scrollTop = snapshot.peekTop;
      const frame = currentPeekFrame();
      if (frame && snapshot.peekTop !== null) frame.scrollTop = snapshot.peekTop;
    }
  }

  function focusFieldTrigger(field, surface) {
    const root = surface === "peek" ? peekRegion : view;
    const target = findDescendant(root, (node) => {
      if (!node || typeof node.getAttribute !== "function") return false;
      if (node.getAttribute("data-field-trigger") !== field) return false;
      const nodeSurface = node.getAttribute("data-field-surface");
      return !nodeSurface || nodeSurface === surface;
    });
    if (target && focusLiveElement(target, { preventScroll: true })) return true;
    if (target && typeof target.focus === "function") {
      target.focus();
      return true;
    }
    return false;
  }

  function focusChecklistControl(key, offset, surface) {
    const root = surface === "peek" ? peekRegion : view;
    const item = findDescendant(root, (node) => {
      if (!node || typeof node.getAttribute !== "function") return false;
      return node.getAttribute("data-checklist-offset") === String(offset);
    });
    const button = item
      ? findDescendant(item, (node) =>
          node && typeof node.getAttribute === "function" && node.getAttribute("data-field-control") === key
        )
      : null;
    if (button && focusLiveElement(button, { preventScroll: true })) return true;
    if (button && typeof button.focus === "function") {
      button.focus();
      return true;
    }
    const panel =
      surface === "peek" && peekRegion
        ? findDescendant(peekRegion, (node) => node.classList && node.classList.contains("exp-peek"))
        : view;
    if (panel && focusLiveElement(panel, { preventScroll: true })) return true;
    return false;
  }

  function closeFieldEditorState(options) {
    const editor = state.fieldEditor;
    if (!editor) return false;
    const config = options || {};
    const surface = editor.surface;
    const top = engine && typeof engine.topLayer === "function" ? engine.topLayer() : null;
    state.fieldEditor = null;
    let closed = null;
    if (config.closeLayer !== false) {
      if (top && top.kind === "editor") closed = engine.closeLayer({ restoreFocus: false });
      else removeEditorLayers();
    }
    editor.nodes = null;
    if (config.render !== false) {
      const scroll = captureSurfaceScroll(surface);
      refreshFieldSurface(surface);
      restoreSurfaceScroll(surface, scroll);
    }
    if (config.restoreFocus) {
      const restored =
        closed && closed.layer && typeof restoreDomFocus === "function"
          ? restoreDomFocus(closed.layer.returnTarget)
          : false;
      if (!restored) focusFieldTrigger(editor.field, surface);
    }
    updateAllFieldFeedbackDom();
    return true;
  }

  function cancelFieldEditor(options) {
    const editor = state.fieldEditor;
    if (!editor) return { kind: "noop" };
    const config = options || {};
    const source = config.source || "pointer";
    if (fieldSavePending()) {
      announce("Save in progress; wait for the result before cancelling.");
      return { kind: "save-in-progress" };
    }
    captureFieldEditorSelection();
    const node = fieldEditorNode(editor);
    const model = fieldModelForNode(editor.nodeId);
    const dirty = editor.draft !== editor.original;
    let persisted = false;
    if (node) {
      const mapKey = fieldDraftMapKey(editor.nodeId, editor.field);
      if (dirty) {
        state.fieldDrafts.set(mapKey, editor.draft);
        if (!state.fieldBases.has(mapKey)) {
          const revision = revisionForNode(node, editor.surface);
          if (revision) state.fieldBases.set(mapKey, { [node.path]: revision });
        }
        persisted = Boolean(
          flushFieldDraft(node, editor.field, editor.draft, {
            model,
            surface: editor.surface,
          })
        );
      } else {
        state.fieldDrafts.delete(mapKey);
        state.fieldBases.delete(mapKey);
        if (state.fieldDraftTimerKey === mapKey) cancelFieldDraftTimer();
        if (Modules.drafts && storage() && currentDraftStore()) {
          const store = currentDraftStore();
          store.remove(fieldDraftId(editor.nodeId, editor.field));
          loadStoredDrafts({ hydrate: false });
        }
      }
    }
    editor.validationError = "";
    const restoreFocus = source !== "key";
    closeFieldEditorState({
      render: true,
      closeLayer: restoreFocus,
      restoreFocus,
    });
    if (dirty) {
      state.editNotice = persisted ? "Draft saved locally" : "Draft kept in this session";
      announce(
        persisted
          ? "Field edit cancelled; draft saved locally."
          : "Field edit cancelled; draft kept in this session."
      );
    } else {
      state.editNotice = "";
      announce("Field edit cancelled.");
    }
    return { kind: "cancelled", persisted, dirty };
  }

  function fieldCommandLabel(field) {
    switch (field) {
      case "priority":
        return "Set priority";
      case "tags":
        return "Edit labels";
      case "scheduled":
        return "Set scheduled date";
      case "deadline":
        return "Set deadline";
      case "effort":
        return "Set effort";
      case "energy":
        return "Set energy";
      case "body":
        return "Edit body";
      case "checklist":
        return "Toggle checklist";
      default:
        return "Edit field";
    }
  }

  async function refreshAfterFieldChange(context) {
    const route = state.route || {};
    let ok = true;
    state.lastRefreshFailure = null;
    const scroll = captureSurfaceScroll(context.surface);
    const viewRoute =
      route.kind === "view" ||
      route.kind === "query" ||
      route.kind === "tag" ||
      (route.kind === "my-work" && route.tab !== "activity") ||
      route.kind === "saved-view";
    if (viewRoute) {
      const spec =
        Modules.workspace.routeQuerySpec(route, state.savedViews) ||
        (state.workspace && state.workspace.spec) ||
        null;
      if (spec) ok = (await loadViewQuery(spec, { keepSelection: true, reload: true })) && ok;
    } else if (route.kind === "detail" || route.kind === "key") {
      ok = (await loadDetailTarget({ id: context.nodeId }, { reload: true })) && ok;
    }
    if (state.peekOpen && currentPeekFrame()) {
      ok = (await loadPeekDetailFrame(currentPeekFrame(), { reload: true })) && ok;
    }
    if (!ok) throw state.lastRefreshFailure || new Error("refresh failed");
    if (state.fieldEditor) {
      const editor = state.fieldEditor;
      const node = fieldEditorNode(editor);
      const model = fieldModelForNode(editor.nodeId);
      const reason = fieldUnavailableReason(editor.field, node, editor.surface, model, true);
      if (!node || reason) {
        const message = reason || "The edited task is no longer available.";
        state.fieldEditor = null;
        editor.nodes = null;
        removeEditorLayers();
        state.editNotice = message;
        announce(message);
      }
    }
    state.connected = true;
    setStatus("Connected");
    if (!state.stale) setStale(null);
    restoreSurfaceScroll(context.surface, scroll);
    if (state.fieldEditor && state.fieldEditor.key === context.key) {
      state.fieldEditor.shouldFocus = true;
      syncFieldEditorDom();
    } else if (context.field === "checklist") {
      focusChecklistControl(context.key, context.offset, context.surface);
    } else if (!state.fieldEditor) {
      focusFieldTrigger(context.field, context.surface);
    }
    return true;
  }

  function handleFieldFeedback(key, context) {
    return (feedback) => {
      if (feedback.reconciled) {
        const existing = state.fieldFeedback.get(key);
        if (existing) {
          state.fieldFeedback.set(key, {
            ...existing,
            reconciled: true,
            reloadRequired: false,
          });
        }
        return;
      }
      const entry = {
        ...feedback,
        key,
        nodeId: context.nodeId,
        field: context.field,
        surface: context.surface,
      };
      state.fieldFeedback.set(key, entry);
      const editor =
        state.fieldEditor && state.fieldEditor.key === key ? state.fieldEditor : null;
      if (feedback.phase === "pending" || feedback.phase === "saving") {
        entry.message =
          feedback.phase === "saving" && feedback.savingVisible ? "Saving…" : "Pending…";
        state.fieldFeedback.set(key, entry);
        updateAllFieldFeedbackDom();
        syncEngineState();
        return;
      }
      if (feedback.phase === "acknowledged") {
        entry.message = "Save accepted; refreshing the current vault…";
        state.fieldFeedback.set(key, entry);
        updateAllFieldFeedbackDom();
        syncEngineState();
        return;
      }
      if (feedback.phase === "confirmed") {
        const unchanged = Boolean(feedback.result && feedback.result.changed === false);
        if (context.draft !== null && context.draft !== undefined) {
          clearFieldDraft(context.nodeId, context.field, context.draft);
        }
        state.fieldFeedback.set(key, {
          ...entry,
          pending: false,
          acknowledged: false,
          message: unchanged ? "No change; reloaded current vault." : "Saved.",
          reloadOffer: false,
          copyOffer: false,
        });
        if (editor) {
          closeFieldEditorState({
            render: true,
            restoreFocus: true,
            closeLayer: true,
          });
        } else {
          updateAllFieldFeedbackDom();
        }
        state.editNotice = unchanged ? "No change; reloaded current vault." : "Saved.";
        announce(unchanged ? "No change." : "Saved.");
        syncEngineState();
        return;
      }
      if (feedback.phase === "stale") {
        if (context.draft !== null && context.draft !== undefined && context.draft !== "") {
          ensureFieldDraftStored(context.nodeId, context.field, context.draft);
        }
        setStale(
          "Stale edit conflict: This file changed. Your draft is here. The save was refused; reload before editing again."
        );
        state.editNotice = "This file changed. Your draft is here.";
        setStatus("Connected — stale edit conflict");
        state.fieldFeedback.set(key, {
          ...entry,
          pending: false,
          message: "This file changed. Your draft is here.",
          reloadOffer: true,
          copyOffer: context.draft !== null && context.draft !== undefined,
        });
        updateAllFieldFeedbackDom();
        announceAssertive("This file changed. Your draft is here.");
        syncEngineState();
        return;
      }
      if (feedback.phase === "retry-conflict") {
        if (context.draft !== null && context.draft !== undefined && context.draft !== "") {
          ensureFieldDraftStored(context.nodeId, context.field, context.draft);
        }
        setStale(
          "Retry conflict: this retry key cannot be reused for this request. Reload before starting a new edit."
        );
        state.editNotice = "Save refused by a retry conflict; reload before starting a new edit.";
        setStatus("Connected — retry conflict");
        state.fieldFeedback.set(key, {
          ...entry,
          pending: false,
          message: "Save refused by a retry conflict; reload before starting a new edit.",
          reloadOffer: true,
          copyOffer: context.draft !== null && context.draft !== undefined,
        });
        updateAllFieldFeedbackDom();
        announceAssertive("Save refused by a retry conflict.");
        syncEngineState();
        return;
      }
      if (feedback.phase === "uncertain") {
        if (context.draft !== null && context.draft !== undefined && context.draft !== "") {
          ensureFieldDraftStored(context.nodeId, context.field, context.draft);
        }
        state.editNotice = "We couldn’t confirm the save. Check the file before trying again.";
        if (feedback.error && feedback.error.transport) {
          state.connected = false;
          setStale(
            "Disconnected during save; the outcome is uncertain. Reconnect and reload before retrying. We couldn’t confirm the save. Check the file before trying again."
          );
          setStatus("Disconnected: network error");
        } else {
          setStale(
            "Save outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly. We couldn’t confirm the save. Check the file before trying again."
          );
          setStatus("Connected — uncertain save");
        }
        state.fieldFeedback.set(key, {
          ...entry,
          pending: false,
          message: "We couldn’t confirm the save. Check the file before trying again.",
          reloadOffer: true,
          copyOffer: context.draft !== null && context.draft !== undefined,
        });
        updateAllFieldFeedbackDom();
        announceAssertive(state.editNotice);
        syncEngineState();
        return;
      }
      if (feedback.phase === "refresh-failed") {
        const acknowledged = Boolean(feedback.acknowledged);
        if (acknowledged && context.draft !== null && context.draft !== undefined) {
          clearFieldDraft(context.nodeId, context.field, context.draft);
        } else if (context.draft !== null && context.draft !== undefined && context.draft !== "") {
          ensureFieldDraftStored(context.nodeId, context.field, context.draft);
        }
        const transport = Boolean(feedback.error && feedback.error.transport);
        const reason =
          feedback.error && feedback.error.message ? feedback.error.message : "refresh failed";
        if (transport) {
          state.connected = false;
          setStatus(`Disconnected: ${reason}`);
        } else if (state.authRequired) {
          setStatus("Disconnected: authentication required");
        } else if (!state.connected) {
          setStatus(`Disconnected: ${reason}`);
        } else {
          setStatus("Connected — reload failed");
        }
        setStale("Save completed, but reloading the vault failed. Reload before editing.");
        state.editNotice = transport
          ? "Save completed, but reloading failed; reconnect and reload."
          : "Save completed, but reloading failed; reload before editing.";
        state.fieldFeedback.set(key, {
          ...entry,
          pending: false,
          message: state.editNotice,
          reloadOffer: true,
          copyOffer: context.draft !== null && context.draft !== undefined,
        });
        updateAllFieldFeedbackDom();
        announceAssertive("Save completed, but reloading the vault failed.");
        syncEngineState();
        return;
      }
      if (feedback.phase === "failed") {
        if (context.draft !== null && context.draft !== undefined && context.draft !== "") {
          ensureFieldDraftStored(context.nodeId, context.field, context.draft);
        }
        if (feedback.error && feedback.error.transport) {
          state.connected = false;
          state.editNotice = `Save could not start: ${feedback.error.message}`;
          setStale(
            "Showing the last loaded vault data; it may be stale. Reconnect and reload before editing."
          );
          setStatus(`Disconnected: ${feedback.error.message}`);
        } else {
          state.editNotice = `Save refused: ${
            feedback.error && feedback.error.message ? feedback.error.message : "unknown error"
          }`;
        }
        state.fieldFeedback.set(key, {
          ...entry,
          pending: false,
          message: state.editNotice,
          reloadOffer: false,
          copyOffer: context.draft !== null && context.draft !== undefined,
        });
        updateAllFieldFeedbackDom();
        announceAssertive(state.editNotice);
        syncEngineState();
        return;
      }
    };
  }

  function normalizeFieldResultFiles(result, path, revision) {
    return Array.isArray(result.files) && result.files.length > 0
      ? result.files
      : [
          {
            path: result.path || path,
            before_revision: revision,
            after_revision: result.revision,
            changed: result.changed !== false,
          },
        ];
  }

  function handleBlockedFieldOutcome(key, outcome, context) {
    if (!outcome) return;
    if (outcome.kind === "blocked") {
      const message = "We couldn’t confirm the previous save. Check the file before trying again.";
      state.fieldFeedback.set(key, {
        phase: "uncertain",
        pending: false,
        message,
        reloadOffer: true,
        copyOffer: context.draft !== null && context.draft !== undefined,
        nodeId: context.nodeId,
        field: context.field,
        surface: context.surface,
      });
      state.editNotice = message;
      if (state.connected) setStatus("Connected — uncertain save");
      setStale(
        `Save outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly. ${message}`
      );
      announceAssertive(message);
      updateAllFieldFeedbackDom();
      syncEngineState();
    } else if (outcome.kind === "suppressed") {
      announce("A save is already in progress.");
    }
  }

  async function saveFieldEditor() {
    const editor = state.fieldEditor;
    if (!editor) return { kind: "noop" };
    if (fieldSavePending()) {
      announce("Save in progress; wait for the result before saving.");
      return { kind: "suppressed" };
    }
    if (!state.connected || state.stale) {
      const reason = !state.connected
        ? "Not connected to the local service."
        : "Reload the current vault before saving; this view is stale.";
      state.editNotice = reason;
      announce(reason);
      updateFieldEditorDom();
      return { kind: "failed", error: { message: reason } };
    }
    captureFieldEditorSelection();
    const node = fieldEditorNode(editor);
    const model = fieldModelForNode(editor.nodeId);
    const reason = fieldUnavailableReason(editor.field, node, editor.surface, model);
    if (reason) {
      editor.validationError = reason;
      updateFieldEditorDom();
      announceAssertive(reason);
      return { kind: "failed", error: { message: reason } };
    }
    if (editor.draft === editor.original) {
      closeFieldEditorState({ render: true, restoreFocus: true, closeLayer: true });
      announce("No changes to save.");
      return { kind: "confirmed", result: { changed: false } };
    }
    const validation = Modules.fields.validateFieldDraft(editor.field, editor.draft, {
      today: localIsoDate(),
    });
    if (!validation.ok) {
      editor.validationError = validation.error;
      updateFieldEditorDom();
      if (editor.nodes && editor.nodes.input && typeof editor.nodes.input.focus === "function") {
        editor.nodes.input.focus();
      }
      announceAssertive(validation.error);
      return { kind: "failed", error: { message: validation.error } };
    }
    const revision = revisionForNode(node, editor.surface);
    if (!revision) {
      const message = "Cannot find the file revision for this node.";
      editor.validationError = message;
      updateFieldEditorDom();
      announceAssertive(message);
      return { kind: "failed", error: { message } };
    }
    const nodeId = itemId(node);
    const key = editor.key;
    const params = {
      id: node.id,
      expected_revisions: { [node.path]: revision },
    };
    switch (editor.field) {
      case "priority":
        params.priority = validation.value;
        break;
      case "tags":
        params.tags = validation.tags;
        break;
      case "scheduled":
      case "deadline":
        params.timestamp = validation.value;
        break;
      case "effort":
        params.effort = validation.value;
        break;
      case "energy":
        params.energy = validation.value;
        break;
      case "body":
        params.body = validation.value;
        break;
      default:
        break;
    }
    const mapKey = fieldDraftMapKey(nodeId, editor.field);
    if (state.fieldDrafts.has(mapKey)) {
      state.fieldBases.set(mapKey, { [node.path]: revision });
      writeFieldDraftNow(node, editor.field, editor.draft, {
        rebase: true,
        model,
        surface: editor.surface,
      });
    }
    cancelFieldDraftTimer();
    const context = {
      nodeId,
      field: editor.field,
      surface: editor.surface,
      key,
      draft: editor.draft,
    };
    const outcome = await commandDispatcher.dispatch({
      command: editor.command,
      targetId: nodeId,
      key: `field:${editor.command}:${nodeId}:${editor.field}`,
      fingerprintKey: editor.field,
      retryScope: state.retryScope,
      params,
      actorLabel: "browser-preview",
      preview: true,
      onApplied: ({ result }) => {
        recordAppliedMutation(
          editor.command,
          {
            ...result,
            files: normalizeFieldResultFiles(result, node.path, revision),
          },
          {
            targetId: nodeId,
            label: fieldCommandLabel(editor.field),
          }
        );
      },
      refresh: async () => {
        await refreshAfterFieldChange(context);
        return true;
      },
      onState: handleFieldFeedback(key, context),
    });
    handleBlockedFieldOutcome(key, outcome, context);
    return outcome;
  }

  function checklistFeedbackKey(nodeId, offset) {
    return `${nodeId}:checklist:${offset}`;
  }

  function checklistUnavailableReason(node, surface, model, options = {}) {
    if (!isPaged()) return "Checklist toggling is available on paged task detail and Peek.";
    if (isConflictsRoute()) return "Read-only conflicts view: checklist toggling is unavailable.";
    if (state.historyPending) return "Wait for the active undo/redo step to finish before editing.";
    if (state.boardPending) return "Wait for the active board move to finish before editing.";
    if (state.structurePending) return "Wait for the active structure edit to finish before editing.";
    if (state.treePending) return "Wait for the active subtree edit to finish before editing.";
    if (state.lifecyclePending) return "Wait for the active status change to finish before editing.";
    if (state.bulkPending) return "Wait for the active bulk action to finish before editing.";
    if (composerPending() || composerOpen()) {
      return "Wait for the active capture to finish before editing.";
    }
    if (titleSavePending() && !fieldSavePending()) {
      return "Wait for the current save before editing.";
    }
    if (!state.connected) return "Not connected to the local service.";
    if (!node) return "No managed task is selected.";
    if (!managedNodeId(node)) {
      return "This node has no Org ID; checklist toggling is unsupported and no changes were written.";
    }
    const caps = state.capabilities || {};
    const methods = Array.isArray(caps.methods) ? caps.methods : [];
    if (caps.editing !== true) {
      return "Vault is read-only; checklist toggling is unavailable and no changes were written.";
    }
    if (!methods.includes("node.toggle_checklist")) {
      return "Unsupported: this service does not provide node.toggle_checklist.";
    }
    if (!methods.includes("mutations.retry_scope") || !state.retryScope) {
      return "Checklist toggling is unavailable: the service did not provide a retry scope.";
    }
    if (!options.ignoreRefresh && state.stale) {
      return "Reload the current vault before editing; this view is stale.";
    }
    if (!fieldSurfaceMatchesRoute(surface) || !fieldSurfaceModel(surface, node)) {
      return "Open this task in detail or Peek to toggle checklists.";
    }
    const data = model || fieldSurfaceModel(surface, node);
    if (data && data.location && Number(data.location.level) === 0) {
      return "Checklist toggling requires a task headline; file-level nodes are read-only.";
    }
    if (!options.ignoreRefresh && fieldSavePending()) {
      return "Wait for the current field save to finish.";
    }
    return null;
  }

  function buildChecklistItems(model, node, surface) {
    const nodeId = itemId(node);
    const reason = checklistUnavailableReason(node, surface, model);
    const persistentReason = checklistUnavailableReason(node, surface, model, { ignoreRefresh: true });
    return (Array.isArray(model.checklists) ? model.checklists : []).map((item) => {
      const offset = Number(item.offset !== undefined ? item.offset : item.byte_start) || 0;
      const key = checklistFeedbackKey(nodeId, offset);
      return {
        ...item,
        offset,
        disabled: Boolean(persistentReason),
        disabledReason: reason || "",
        feedbackKey: key,
        onToggle: () => toggleChecklistItem(node, item, offset, surface, model),
        onReload: () => reloadVault(),
      };
    });
  }

  async function toggleChecklistItem(node, item, offset, surface, model) {
    const nodeId = itemId(node);
    const key = checklistFeedbackKey(nodeId, offset);
    if (fieldSavePending()) {
      announce("Save in progress; wait for the result before saving.");
      return { kind: "suppressed" };
    }
    const reason = checklistUnavailableReason(node, surface, model);
    if (reason) {
      announce(reason);
      return { kind: "failed", error: { message: reason } };
    }
    const revision = revisionForNode(node, surface);
    if (!revision) {
      announce("Cannot find the file revision for this node.");
      return { kind: "failed", error: { message: "Cannot find the file revision for this node." } };
    }
    const nextState = item.state === "checked" ? "unchecked" : "checked";
    const context = {
      nodeId,
      field: "checklist",
      surface,
      key,
      draft: null,
      offset,
    };
    const outcome = await commandDispatcher.dispatch({
      command: "node.toggle_checklist",
      targetId: nodeId,
      key: `checklist:${nodeId}:${offset}`,
      fingerprintKey: `checklist:${offset}`,
      retryScope: state.retryScope,
      params: {
        id: node.id,
        offset,
        state: nextState,
        expected_revisions: { [node.path]: revision },
      },
      actorLabel: "browser-preview",
      preview: true,
      onApplied: ({ result }) => {
        recordAppliedMutation(
          "node.toggle_checklist",
          {
            ...result,
            files: normalizeFieldResultFiles(result, node.path, revision),
          },
          {
            targetId: nodeId,
            label: fieldCommandLabel("checklist"),
          }
        );
      },
      refresh: async () => {
        await refreshAfterFieldChange(context);
        return true;
      },
      onState: handleFieldFeedback(key, context),
    });
    handleBlockedFieldOutcome(key, outcome, context);
    return outcome;
  }

  function fieldPropertiesList(model, node, surface) {
    const fieldsByLabel = {
      State: "state",
      Priority: "priority",
      Labels: "tags",
      Scheduled: "scheduled",
      Deadline: "deadline",
      Effort: "effort",
      Energy: "energy",
    };
    const list = Array.isArray(model.propertiesList) ? model.propertiesList : [];
    return list.map((row) => {
      const field = fieldsByLabel[row && row.label];
      if (!field) return row;
      if (field === "state") {
        return {
          label: row.label,
          control: buildWorkflowControl(node, surface, model),
        };
      }
      return {
        label: row.label,
        control: buildFieldControl(field, node, surface, model),
      };
    });
  }

  function fieldDescriptionControl(field, node, surface, model) {
    const key = fieldFeedbackKey(itemId(node), field);
    const active = Boolean(
      state.fieldEditor &&
        state.fieldEditor.key === key &&
        state.fieldEditor.surface === surface
    );
    if (!active) return null;
    return buildFieldEditorControl(state.fieldEditor, node, model);
  }

  function fieldDescriptionSection(model, node, surface) {
    const reason = fieldUnavailableReason("body", node, surface, model);
    const descriptionEditor = fieldDescriptionControl("body", node, surface, model);
    return {
      description:
        model.bodyText !== null && model.bodyText !== undefined
          ? model.bodyText
          : [{ text: model.descriptionUnavailable }],
      descriptionEditor,
      onEditDescription: () => openFieldEditor("body", node, surface),
      editDescriptionDisabled: Boolean(reason) && !descriptionEditor,
      editDescriptionDisabledReason: reason || "",
    };
  }

  function afterFieldReload() {
    for (const [key, feedback] of state.fieldFeedback.entries()) {
      if (!feedback) continue;
      if (
        feedback.phase === "stale" ||
        feedback.phase === "uncertain" ||
        feedback.phase === "retry-conflict" ||
        feedback.phase === "refresh-failed"
      ) {
        state.fieldFeedback.set(key, {
          ...feedback,
          phase: "reloaded",
          pending: false,
          message:
            state.fieldEditor && state.fieldEditor.key === key
              ? "Latest revision loaded; save again to reapply."
              : "Reloaded the latest vault; the previous change was not replayed.",
          reloadOffer: false,
          copyOffer: false,
        });
      }
    }
    if (state.fieldEditor) state.fieldEditor.shouldFocus = true;
    updateAllFieldFeedbackDom();
    syncFieldEditorDom();
  }

  function renderDetailView() {
    captureInlineEditorSelection();
    captureFieldEditorSelection();
    if (state.detailLoading) {
      renderDetailLoading();
      return;
    }
    if (state.detailError || !state.detail) {
      renderDetailErrorPage();
      return;
    }
    const model = state.detail.model;
    const route = state.route || {};
    if (view) view.replaceChildren();
    const title = model.title || "Task detail";
    setViewMeta(
      title,
      null,
      `${vaultEditingAllowed() ? "Task detail" : "Read-only task detail"} · ${model.key} · ${model.sourceText}${model.truncated ? " · truncated" : ""}`
    );
    view.setAttribute("role", "region");
    if (model.archived) {
      view.append(
        ExpDom.banner(doc, {
          kind: "warning",
          title: "Archived task",
          body: "This task is archived; it remains readable here and is not shown in ordinary non-archived views.",
        })
      );
    }
    if (model.truncated) {
      view.append(
        ExpDom.banner(doc, {
          kind: "info",
          title: "Truncated detail",
          body: "Some node.detail lists or text fields reached the read API limits.",
        })
      );
    }
    const descriptionSection = fieldDescriptionSection(model, model.node, "detail");
    const checklistReason = checklistUnavailableReason(model.node, "detail", model);
    const detailModel = {
      key: model.key,
      title: model.title,
      titleEditor: inlineTitleEditorFor(model.node, "detail"),
      state: model.state,
      priority: Modules.workspace.priorityLabel(model.priority),
      tags: model.tags,
      inheritedTags: model.inheritedTags,
      project: model.node.epic || "No project",
      deadline: model.node.deadline || "No deadline",
      scheduled: model.node.scheduled || "Not scheduled",
      effort: model.effort || "No estimate",
      energy: model.node.energy || "Inherit",
      parent: model.node.parent_id ? String(model.node.parent_id) : "No parent",
      description: descriptionSection.description,
      descriptionEditor: descriptionSection.descriptionEditor,
      onEditDescription: descriptionSection.onEditDescription,
      editDescriptionDisabled: descriptionSection.editDescriptionDisabled,
      editDescriptionDisabledReason: descriptionSection.editDescriptionDisabledReason,
      relations: model.relations,
      activity: model.activity,
      checklists: buildChecklistItems(model, model.node, "detail"),
      checklistsDisabledReason: checklistReason || "",
      diagnostics: model.diagnostics,
      propertiesList: fieldPropertiesList(model, model.node, "detail"),
      breadcrumb: `Tasks / ${model.key}`,
      onBack: () => goBackFromDetail(),
      onCopyLink: () => copyText(`${win && win.location ? win.location.origin : ""}${Modules.workspace.idPath(model.node.id || model.key)}`, "Task link"),
      onCopyId: () => copyText(String(model.node.id || model.key), "Task ID"),
    };
    view.append(ExpDom.detailPage(doc, detailModel));
    syncLifecyclePendingDom();
    syncEngineState();
  }

  function detailRouteToken(route) {
    if (!route) return "";
    if (route.kind === "key") return `key:${route.key}:${route.path || ""}`;
    if (route.kind === "detail") return `detail:${route.orgId}:${route.path || ""}`;
    return `${route.kind || ""}:${route.path || ""}`;
  }

  async function loadDetailTarget(target, options) {
    const config = options || {};
    const reload = Boolean(config.reload);
    if (!isPaged()) return false;
    const seq = state.detailSeq + 1;
    state.detailSeq = seq;
    const requestRouteToken = detailRouteToken(state.route);
    const detailStillCurrent = () =>
      seq === state.detailSeq && detailRouteToken(state.route) === requestRouteToken;
    if (state.stale && !reload) {
      state.detailLoading = false;
      state.detailError = {
        title: "Stale snapshot",
        reason: "The loaded vault data is stale. Reload to read current task detail; no node detail query was sent.",
        details: "The last loaded data remains in place and current detail is not shown until Reload succeeds.",
        onRetry: () => reloadCurrentRoute(),
        retryLabel: "Reload",
        source: target.key !== undefined ? `Key: ${target.key}` : `ID: ${target.id}`,
      };
      renderDetailView();
      return false;
    }
    if (reload) {
      state.detailLoading = false;
    } else {
      state.detailLoading = true;
      state.detailError = null;
      state.detail = null;
      renderDetailView();
    }
    const params = target.key !== undefined ? { key: target.key } : { id: target.id };
    try {
      const response = await rpc("node.detail", params);
      if (!detailStillCurrent()) return false;
      state.connected = true;
      const model = Modules.workspace.detailToModel(response, localIsoDate());
      state.detail = { model, response, requestedId: target.id || null, requestedKey: target.key || null };
      state.detailError = null;
      if (target.id !== undefined && target.id !== null) {
        state.detailMissingIds.delete(String(target.id));
      }
      if (target.key !== undefined && target.key !== null) {
        state.detailMissingIds.delete(String(target.key));
      }
      if (model.node && model.node.id) state.detailMissingIds.delete(String(model.node.id));
      refreshPagedDrafts();
      cleanupMatchingStoredDrafts();
      syncInlineEditorAuthoritativeState();
      if (!state.peekOpen || !currentPeekFrame()) {
        state.selectedKey = model.node ? nodeKey(model.node) : state.selectedKey;
      }
      state.detailLoading = false;
      if (target.key !== undefined && model.node && model.node.id) {
        const path = Modules.workspace.idPath(model.node.id);
        writeLocation(path, true);
        state.route = Modules.workspace.parseRoute(splitUrl(path).pathname, splitUrl(path).search);
      }
      if (state.route && state.route.kind !== "detail" && !(state.route.kind === "key")) {
        state.route = { ...state.route, kind: "detail", name: "detail", orgId: target.id || (model.node && model.node.id) || target.key };
      }
      applyPagedChrome();
      renderDetailView();
      rememberLastRoute(state.route ? state.route.url : "/tasks");
      setStatus(state.stale ? "Connected — reload required" : "Connected");
      if (!state.stale) setStale(null);
      if (
        state.pendingFieldRecovery &&
        model.node &&
        String(model.node.id || "") === String(state.pendingFieldRecovery.nodeId)
      ) {
        const pending = state.pendingFieldRecovery;
        state.pendingFieldRecovery = null;
        openFieldEditor(pending.field, model.node, "detail", { recovered: true });
      }
      return true;
    } catch (error) {
      if (!detailStillCurrent()) return false;
      if (reload) state.lastRefreshFailure = error;
      state.detailLoading = false;
      if (reload) {
        state.reloadError = error && error.message ? error.message : "detail reload failed";
        if (!(error instanceof RpcFailure)) {
          state.connected = false;
          setStatus(`Disconnected: ${error.message}`);
        }
        if (state.detail || state.detailError) renderDetailView();
        return false;
      }
      if (error instanceof RpcFailure) {
        if (error.code === -32010) {
          state.detailError = {
            title: "Ambiguous node",
            reason: error.message,
            details: "Every matching path:line is listed below; nothing was selected or written.",
            matches: error.data && Array.isArray(error.data.matches) ? error.data.matches : [],
            onRetry: () => goBackFromDetail(),
            retryLabel: "Back",
            source: target.key !== undefined ? `Key: ${target.key}` : `ID: ${target.id}`,
          };
          renderDetailView();
          return false;
        }
        if (error.code === -32009) {
          if (target.id !== undefined && target.id !== null) {
            state.detailMissingIds.add(String(target.id));
          }
          if (target.key !== undefined && target.key !== null) {
            state.detailMissingIds.add(String(target.key));
          }
          state.detailError = {
            title: "Not found",
            reason: error.message,
            details: "No node with that ID or key exists in this vault snapshot.",
            onRetry: () => goBackFromDetail(),
            retryLabel: "Back",
            source: target.key !== undefined ? `Key: ${target.key}` : `ID: ${target.id}`,
          };
          renderDetailView();
          renderDrafts();
          return false;
        }
        if (error.code === -32601) {
          await switchToFallback("Paged read RPCs are unavailable from this service; using the read-only snapshot fallback.");
          return false;
        }
        state.detailError = {
          title: "Could not load task detail",
          reason: error.message,
          details: Modules.workspace.errorDetailText(error),
          onRetry: () => reloadCurrentRoute(),
          retryLabel: "Retry",
        };
        renderDetailView();
        return false;
      }
      state.connected = false;
      setStatus(`Disconnected: ${error.message}`);
      state.detailError = {
        title: "Disconnected while reading task detail",
        reason: error.message,
        details: "The vault was not changed. Reconnect and reload.",
        onRetry: () => reloadCurrentRoute(),
        retryLabel: "Retry",
      };
      renderDetailView();
      return false;
    }
  }

  function goBackFromDetail() {
    if (!isPaged()) return;
    if (blockSelectionWhileEditing("Finish or cancel title editing before leaving detail.")) return;
    const target = state.returnView ? state.returnView.url : "/tasks";
    const selectedId = state.returnView ? state.returnView.selectedId : null;
    state.returnView = null;
    if (selectedId) state.pendingSelectId = selectedId;
    closePeekForRoute();
    navigate(target);
  }

  function openDetailForNode(node) {
    if (!isPaged() || !node) return;
    if (blockSelectionWhileEditing("Finish or cancel title editing before opening detail.")) return;
    const active = activeViewEntry();
    state.returnView = {
      url: state.route ? state.route.url : "/tasks",
      selectedId: node.id ? String(node.id) : null,
      viewId: active ? active.id : null,
    };
    if (!node.id) {
      announce("This node has no Org ID; deep links require a stable ID or EXP_KEY.");
      return;
    }
    state.pendingSelectId = node.id ? String(node.id) : null;
    navigate(Modules.workspace.idPath(node.id));
  }

  function workspaceFiles() {
    return state.workspace && Array.isArray(state.workspace.files) ? state.workspace.files : [];
  }

  function peekFrameId(frame) {
    if (!frame || !frame.identity) return null;
    return frame.identity.id || frame.identity.key || null;
  }

  function currentPeekFrame() {
    const frames = state.peekFrames || [];
    return frames.length > 0 ? frames[frames.length - 1] : null;
  }

  function syncPeekCompat() {
    const current = currentPeekFrame();
    state.peekStack = (state.peekFrames || []).slice(0, -1).map((frame) => ({
      id: peekFrameId(frame),
      model: frame.model,
      frame,
    }));
    state.peekDetail = current ? current.model : null;
    state.peekLoading = current ? Boolean(current.loading) : false;
    state.peekError = current ? current.error : null;
    state.peekCurrentId = current ? peekFrameId(current) : null;
  }

  function peekIsNarrow() {
    return Boolean(detectCompactLayout());
  }

  function syncPeekShell() {
    const open = Boolean(state.peekOpen);
    const narrow = open && peekIsNarrow();
    if (appShell) {
      appShell.setAttribute("data-peek", open ? "open" : "closed");
      appShell.setAttribute("data-peek-mode", open ? (narrow ? "narrow" : "desktop") : "closed");
    }
    syncBackgroundInert();
  }

  function createPeekFrame(node) {
    const identity = Modules.workspace.nodeSelector(node, workspaceFiles());
    if (identity && !identity.id) identity.key = nodeKey(node);
    return {
      identity,
      nodeKey: nodeKey(node),
      node: { ...node },
      model: null,
      loading: false,
      error: null,
      scrollTop: 0,
      requestToken: 0,
    };
  }

  function frameMatchesNode(frame, node) {
    if (!frame || !frame.identity || !node) return false;
    const selector = Modules.workspace.nodeSelector(node, workspaceFiles());
    if (!selector) return false;
    if (selector.id) return frame.identity.id === selector.id;
    return (
      frame.identity.path === selector.path &&
      frame.identity.byteStart === selector.byteStart &&
      frame.identity.byteEnd === selector.byteEnd
    );
  }

  function closestByPredicate(node, predicate) {
    let current = node;
    let guard = 0;
    while (current && guard < 24) {
      if (typeof current === "object" && predicate(current)) return current;
      current = current.parentNode || null;
      guard += 1;
    }
    return null;
  }

  function rectOfElement(element) {
    if (!element || typeof element.getBoundingClientRect !== "function") return null;
    try {
      const rect = element.getBoundingClientRect();
      if (!rect) return null;
      const top = Number(rect.top) || 0;
      const left = Number(rect.left) || 0;
      const width = Number(rect.width) || 0;
      const height = Number(rect.height) || 0;
      return {
        top,
        left,
        width,
        height,
        bottom: rect.bottom !== undefined ? Number(rect.bottom) || 0 : top + height,
        right: rect.right !== undefined ? Number(rect.right) || 0 : left + width,
      };
    } catch (error) {
      return null;
    }
  }

  function mainScrollScroller() {
    return mainContent || (typeof doc.querySelector === "function" ? doc.querySelector(".exp-main") : null) || view;
  }

  function boardScrollScroller() {
    return view && typeof view.querySelector === "function" ? view.querySelector(".exp-board") : null;
  }

  function currentScrollSnapshot(element) {
    const main = mainScrollScroller();
    const board = boardScrollScroller();
    const mainTop = main ? Number(main.scrollTop) || 0 : 0;
    const mainLeft = main ? Number(main.scrollLeft) || 0 : 0;
    const boardTop = board ? Number(board.scrollTop) || 0 : 0;
    const boardLeft = board ? Number(board.scrollLeft) || 0 : 0;
    const mainRect = rectOfElement(main);
    const boardRect = board ? rectOfElement(board) : null;
    const elementRect = element ? rectOfElement(element) : null;
    const position = {
      available: false,
      boardAvailable: false,
      visible: false,
      boardVisible: false,
      pixelOffset: null,
      pixelLeft: null,
      boardPixelLeft: null,
    };
    if (elementRect && mainRect && (mainRect.width || mainRect.height)) {
      position.available = true;
      position.pixelOffset = elementRect.top - mainRect.top;
      position.pixelLeft = elementRect.left - mainRect.left;
      position.visible =
        elementRect.bottom > mainRect.top &&
        elementRect.top < mainRect.bottom &&
        elementRect.right > mainRect.left &&
        elementRect.left < mainRect.right;
    }
    if (elementRect && boardRect && (boardRect.width || boardRect.height)) {
      position.boardAvailable = true;
      position.boardPixelLeft = elementRect.left - boardRect.left;
      position.boardVisible =
        elementRect.bottom > boardRect.top &&
        elementRect.top < boardRect.bottom &&
        elementRect.right > boardRect.left &&
        elementRect.left < boardRect.right;
    }
    return {
      mainTop,
      mainLeft,
      boardTop,
      boardLeft,
      windowX: Number(win && win.scrollX) || 0,
      windowY: Number(win && win.scrollY) || 0,
      position,
    };
  }

  function applyScrollSnapshot(snapshot, element, allowGeometry) {
    if (!snapshot) return;
    const main = mainScrollScroller();
    const board = boardScrollScroller();
    if (main) {
      main.scrollTop = snapshot.mainTop;
      main.scrollLeft = snapshot.mainLeft;
    }
    if (board) {
      board.scrollTop = snapshot.boardTop;
      board.scrollLeft = snapshot.boardLeft;
    }
    if (allowGeometry !== false && snapshot.position && snapshot.position.available && snapshot.position.visible && element) {
      const mainRect = rectOfElement(main);
      const elementRect = rectOfElement(element);
      if (mainRect && elementRect) {
        const delta = elementRect.top - mainRect.top - snapshot.position.pixelOffset;
        if (Math.abs(delta) > 0.01 && main) {
          main.scrollTop = snapshot.mainTop + delta;
        }
      }
      if (board && snapshot.position.boardAvailable && snapshot.position.boardVisible) {
        const boardRect = rectOfElement(board);
        const cardRect = rectOfElement(element);
        if (boardRect && cardRect) {
          const delta = cardRect.left - boardRect.left - snapshot.position.boardPixelLeft;
          if (Math.abs(delta) > 0.01) {
            board.scrollLeft = snapshot.boardLeft + delta;
          }
        }
      }
    }
    if (win && typeof win.scrollTo === "function" && (snapshot.windowX || snapshot.windowY)) {
      try {
        win.scrollTo(snapshot.windowX, snapshot.windowY);
      } catch (error) {
        // Scroll restoration is best effort where the host cannot scroll the window.
      }
    }
  }

  function groupLabelForNode(node) {
    const selector = Modules.workspace.nodeSelector(node, workspaceFiles());
    const sections = currentSections();
    for (const section of sections) {
      for (const candidate of section.nodes) {
        if (candidate === node) return section.label === undefined ? null : section.label;
        if (selector && Modules.workspace.nodeMatchesSelector(candidate, selector, workspaceFiles())) {
          return section.label === undefined ? null : section.label;
        }
      }
    }
    return null;
  }

  function capturePeekContext(node) {
    const entries = visibleEntries();
    const selector = Modules.workspace.nodeSelector(node, workspaceFiles());
    const entry =
      Modules.workspace.findEntryBySelector(entries, selector, workspaceFiles()) ||
      entries.find((item) => item.node === node || item.key === nodeKey(node)) ||
      null;
    const element = state.nodeButtons.get(entry ? entry.key : nodeKey(node)) || null;
    const scroll = currentScrollSnapshot(element);
    const active = doc.activeElement && doc.activeElement !== doc.body ? doc.activeElement : null;
    const activeClass = active && typeof active.className === "string" ? active.className : "";
    const activeRow = closestByPredicate(active, (candidate) => {
      const className = typeof candidate.className === "string" ? candidate.className : "";
      return /\bexp-row\b|\bexp-card-wrap\b/.test(className);
    });
    let role = "other";
    if (active) {
      if (/\bexp-row-peek\b|\bexp-card-peek\b/.test(activeClass)) role = "peek-button";
      else if (/\bexp-card-checkbox\b/.test(activeClass)) role = "card-checkbox";
      else if (/\bexp-row-checkbox\b/.test(activeClass)) role = "row-checkbox";
      else if (/\bexp-row-open\b|\bexp-board-card\b|\bnode\b/.test(activeClass)) role = "item-control";
      else if (active === peekToggleButton || active.id === "peek-toggle") role = "peek-toggle";
    }
    const invokingControl = {
      triggerId: active && active.id ? String(active.id) : null,
      focusKey:
        active && typeof active.getAttribute === "function"
          ? active.getAttribute("data-focus-key")
          : null,
      className: activeClass || null,
      role,
      itemId: activeRow ? itemId(node) : null,
    };
    return {
      route: state.route ? state.route.url || state.route.path || "" : "",
      routePath: state.route ? state.route.path || null : null,
      query: state.workspace && state.workspace.query ? String(state.workspace.query) : "",
      group: groupLabelForNode(node),
      itemId: itemId(node),
      nodeKey: nodeKey(node),
      selector,
      layout: currentLayout(),
      orderedIds: entries.map((item) => itemId(item.node)),
      groupOrderedIds: groupOrderedIds(entries, groupLabelForNode(node)),
      checkedIds: state.selectedKeys.slice(),
      pixelOffset: scroll.position.available ? scroll.position.pixelOffset : null,
      pixelLeft: scroll.position.available ? scroll.position.pixelLeft : null,
      boardScrollLeft: scroll.boardLeft,
      boardScrollTop: scroll.boardTop,
      scroll,
      invokingControl,
    };
  }

  function ensurePeekLayer(context) {
    if (!engine) return;
    const active = activeViewEntry();
    const returnTarget = {
      surface: context.layout || (active ? active.layout : "view"),
      viewId: active ? active.id : null,
      itemId: context.itemId,
      triggerId: context.invokingControl ? context.invokingControl.triggerId : null,
      fieldId: null,
      fallbackOrder: ["next", "previous", "first", "heading", "primaryAction"],
    };
    const top = engine.topLayer();
    if (top && top.kind === "peek") {
      engine.updateTopLayerData({ id: context.itemId, narrow: peekIsNarrow() });
      return;
    }
    engine.openLayer({
      kind: "peek",
      scope: "task",
      returnTarget,
      data: { id: context.itemId, narrow: peekIsNarrow() },
    });
  }

  function peekBodyElement() {
    return peekRegion && typeof peekRegion.querySelector === "function"
      ? peekRegion.querySelector(".exp-peek-body")
      : null;
  }

  function saveCurrentPeekScroll() {
    const frame = currentPeekFrame();
    if (!frame) return 0;
    const body = peekBodyElement();
    if (body && body.scrollTop !== undefined && body.scrollTop !== null) {
      frame.scrollTop = Number(body.scrollTop) || 0;
    }
    return frame.scrollTop;
  }

  function syncPeekSelectionForFrame(frame) {
    if (!frame || !frame.identity) return;
    const entry = Modules.workspace.findEntryBySelector(
      visibleEntries(),
      frame.identity,
      workspaceFiles()
    );
    if (!entry) return;
    state.selectedKey = entry.key;
    if (editTitle && !titleEditorActive()) editTitle.value = entry.node.title || "";
    refreshPagedSelectionDom();
  }

  function openPeekForNode(node) {
    if (!isPaged() || !node) return;
    if (blockSelectionWhileEditing("Finish or cancel title editing before opening Peek.")) return;
    const key = nodeKey(node);
    const continuing = state.peekOpen;
    if (continuing) {
      const current = currentPeekFrame();
      if (current && frameMatchesNode(current, node)) {
        closePeek({ restoreFocus: true });
        return;
      }
      saveCurrentPeekScroll();
      const frame = createPeekFrame(node);
      state.peekFrames.push(frame);
      syncPeekCompat();
      syncPeekSelectionForFrame(frame);
      if (engine) engine.updateTopLayerData({ id: peekFrameId(frame), narrow: peekIsNarrow() });
      loadPeekDetailFrame(frame);
      return;
    }
    const context = capturePeekContext(node);
    state.peekContext = context;
    state.peekFrames = [createPeekFrame(node)];
    state.peekOpen = true;
    const entry = Modules.workspace.findEntryBySelector(
      visibleEntries(),
      context.selector,
      workspaceFiles()
    );
    state.selectedKey = entry ? entry.key : key;
    if (editTitle && !titleEditorActive()) editTitle.value = node.title || "";
    refreshPagedSelectionDom();
    ensurePeekLayer(context);
    syncPeekCompat();
    syncPeekShell();
    renderPagedPeek();
    loadPeekDetailFrame(currentPeekFrame());
  }

  async function loadPeekDetailFrame(frame, options) {
    if (!frame) return false;
    const config = options || {};
    const reload = Boolean(config.reload);
    const token = (state.peekRequestSeq = (state.peekRequestSeq || 0) + 1);
    frame.requestToken = token;
    if (state.stale && !reload) {
      frame.loading = false;
      frame.model = null;
      frame.error =
        "The loaded vault data is stale. Reload before reading task detail; no node detail query was sent.";
      if (currentPeekFrame() === frame) {
        syncPeekCompat();
        renderPagedPeek();
        syncEngineState();
      }
      return false;
    }
    const keepModelWhileReloading = reload && Boolean(frame.model);
    if (!keepModelWhileReloading) {
      frame.loading = true;
      frame.error = null;
      frame.model = null;
      if (currentPeekFrame() === frame) {
        syncPeekCompat();
        renderPagedPeek();
      }
    }
    const identity = frame.identity || {};
    const params = identity.id
      ? { id: identity.id }
      : identity.expKey
        ? { key: identity.expKey }
        : null;
    if (!params) {
      frame.loading = false;
      frame.error = "This node has no Org ID or EXP_KEY for a detail read.";
      if (currentPeekFrame() === frame) {
        syncPeekCompat();
        renderPagedPeek();
      }
      return false;
    }
    try {
      const response = await rpc("node.detail", params);
      if (!state.peekOpen || frame.requestToken !== token || currentPeekFrame() !== frame) {
        return false;
      }
      state.connected = true;
      const model = Modules.workspace.detailToModel(response, localIsoDate());
      frame.model = model;
      frame.loading = false;
      frame.error = null;
      refreshPagedDrafts();
      syncInlineEditorAuthoritativeState();
      if (model.node) {
        frame.node = { ...(frame.node || {}), ...model.node };
        const refreshed = Modules.workspace.nodeSelector(model.node, workspaceFiles());
        if (identity.id && refreshed && refreshed.id === identity.id) frame.identity = refreshed;
      }
      syncPeekCompat();
      renderPagedPeek();
      return true;
    } catch (error) {
      if (!state.peekOpen || frame.requestToken !== token || currentPeekFrame() !== frame) {
        return false;
      }
      if (reload) state.lastRefreshFailure = error;
      frame.loading = false;
      if (error instanceof RpcFailure) {
        frame.error =
          error.code === -32010
            ? `Ambiguous node key; ${Array.isArray(error.data && error.data.matches) ? error.data.matches.length : "multiple"} locations were found.`
            : error.code === -32009
              ? "This node is no longer present in the vault."
              : error.message;
      } else {
        state.connected = false;
        setStatus(`Disconnected: ${error.message}`);
        frame.error = "Disconnected while reading peek detail.";
        setStale("Showing the last loaded vault data; it may be stale. Reconnect and reload before editing.");
      }
      syncPeekCompat();
      renderPagedPeek();
      return false;
    }
  }

  function backPeekFrame() {
    if (blockSelectionWhileEditing("Finish or cancel title editing before changing Peek.")) return false;
    if (!state.peekOpen || state.peekFrames.length <= 1) {
      if (state.peekOpen) announce("No earlier Peek frame.");
      return false;
    }
    saveCurrentPeekScroll();
    state.peekFrames.pop();
    syncPeekCompat();
    const current = currentPeekFrame();
    syncPeekSelectionForFrame(current);
    if (engine) engine.updateTopLayerData({ id: peekFrameId(current), narrow: peekIsNarrow() });
    if (current && !current.model) loadPeekDetailFrame(current);
    else renderPagedPeek();
    return true;
  }

  function createPeekStatusPanel(frame, modal, kind) {
    const id = peekFrameId(frame) || "peek";
    const title = (frame && frame.node && frame.node.title) || "Task";
    const panel = element("section", "exp-peek exp-peek-status");
    panel.setAttribute("role", modal ? "dialog" : "complementary");
    panel.setAttribute("aria-modal", modal ? "true" : "false");
    if (modal) {
      const titleId = id + "-title";
      panel.setAttribute("aria-labelledby", titleId);
      const heading = element("h2", "exp-peek-title exp-visually-hidden", title);
      heading.id = titleId;
      panel.append(heading);
    } else {
      panel.setAttribute("aria-label", "Peek: " + title);
    }
    panel.setAttribute("tabindex", "-1");
    panel.setAttribute("data-peek-id", id);
    panel.setAttribute("data-peek-state", kind);
    const header = element("header", "exp-peek-header");
    if ((state.peekFrames || []).length > 1) {
      header.append(
        ExpDom.iconButton(doc, {
          label: "Back in peek",
          icon: "arrow-left",
          size: 24,
          className: "exp-peek-back",
          onClick: () => backPeekFrame(),
        })
      );
    }
    header.append(element("span", "exp-peek-header-spacer"));
    header.append(
      ExpDom.iconButton(doc, {
        label: "Close peek",
        icon: "close",
        size: 24,
        className: "exp-peek-close",
        onClick: () => dispatchPointerCommand("peek.close", { kind: "layer", ids: [], count: 1 }, {}),
      })
    );
    panel.append(header);
    const body = element("div", "exp-peek-body");
    if (kind === "loading") {
      body.append(ExpDom.loadingState(doc, { variant: "peek", label: "Loading peek…" }));
    } else {
      body.append(element("p", "exp-state-body", frame && frame.error ? frame.error : "Peek is unavailable."));
    }
    panel.append(body);
    return panel;
  }

  function appendPeekSurface(panel, modal) {
    if (!peekRegion) return;
    if (modal) {
      const layer = element("div", "exp-peek-layer");
      const scrim = element("div", "exp-scrim");
      scrim.setAttribute("aria-hidden", "true");
      scrim.addEventListener("click", () => {
        dispatchPointerCommand("peek.close", { kind: "layer", ids: [], count: 1 }, {});
      });
      layer.append(scrim, panel);
      peekRegion.append(layer);
    } else {
      peekRegion.append(panel);
    }
  }

  function peekControlByRole(panel, role) {
    if (!panel) return null;
    if (role === "back") return findByClass(panel, "exp-peek-back") || findByClass(panel, "exp-peek-close");
    if (role === "close") return findByClass(panel, "exp-peek-close");
    if (role === "open") return findByClass(panel, "exp-peek-open");
    if (role === "resize") return findByClass(panel, "exp-peek-resize");
    return panel;
  }

  function renderPagedPeek() {
    if (!peekRegion) return;
    captureInlineEditorSelection();
    captureFieldEditorSelection();
    const previousPanel = findByClass(peekRegion, "exp-peek");
    if (previousPanel && state.peekRenderedFrame) {
      const previousBody = findByClass(previousPanel, "exp-peek-body");
      if (previousBody) {
        state.peekRenderedFrame.scrollTop = Number(previousBody.scrollTop) || 0;
      }
    }
    const active = doc.activeElement;
    let preserveFocus = null;
    if (previousPanel && active && nodeContains(previousPanel, active)) {
      const activeClass = typeof active.className === "string" ? active.className : "";
      if (/\bexp-peek-back\b/.test(activeClass)) preserveFocus = "back";
      else if (/\bexp-peek-close\b/.test(activeClass)) preserveFocus = "close";
      else if (/\bexp-peek-open\b/.test(activeClass)) preserveFocus = "open";
      else if (/\bexp-peek-resize\b/.test(activeClass)) preserveFocus = "resize";
      else preserveFocus = "panel";
    }
    peekRegion.replaceChildren();
    if (!isPaged() || !state.peekOpen) {
      state.peekRenderedFrame = null;
      syncPeekShell();
      syncEngineState();
      return;
    }
    const frame = currentPeekFrame();
    if (!frame) {
      state.peekRenderedFrame = null;
      syncPeekShell();
      syncEngineState();
      return;
    }
    const narrow = peekIsNarrow();
    let panel = null;
    if (frame.loading) {
      panel = createPeekStatusPanel(frame, narrow, "loading");
      appendPeekSurface(panel, narrow);
    } else if (frame.error) {
      panel = createPeekStatusPanel(frame, narrow, "error");
      appendPeekSurface(panel, narrow);
    } else if (frame.model) {
      const model = frame.model;
      const peek = Modules.workspace.peekModel(model);
      const descriptionSection = fieldDescriptionSection(model, model.node, "peek");
      const checklistReason = checklistUnavailableReason(model.node, "peek", model);
      const peekProperties = [
        { label: "State", control: buildWorkflowControl(model.node, "peek", model) },
        ...(peek.properties || []).map((row) => {
        if (!row || !row.label) return row;
        if (row.label === "Priority") {
          return { label: row.label, control: buildFieldControl("priority", model.node, "peek", model) };
        }
        if (row.label === "Labels") {
          return { label: row.label, control: buildFieldControl("tags", model.node, "peek", model) };
        }
        if (row.label === "Scheduled") {
          return { label: row.label, control: buildFieldControl("scheduled", model.node, "peek", model) };
        }
        if (row.label === "Deadline") {
          return { label: row.label, control: buildFieldControl("deadline", model.node, "peek", model) };
        }
        if (row.label === "Effort") {
          return { label: row.label, control: buildFieldControl("effort", model.node, "peek", model) };
        }
        if (row.label === "Energy") {
          return { label: row.label, control: buildFieldControl("energy", model.node, "peek", model) };
        }
        return row;
        }),
      ];
      panel = ExpDom.peekPanel(doc, {
        id: frame.identity && frame.identity.id ? frame.identity.id : peekFrameId(frame) || "peek",
        title: model.title,
        titleEditor: inlineTitleEditorFor(model.node, "peek"),
        key: model.key,
        state: model.state,
        description: descriptionSection.description,
        descriptionEditor: descriptionSection.descriptionEditor,
        onEditDescription: descriptionSection.onEditDescription,
        editDescriptionDisabled: descriptionSection.editDescriptionDisabled,
        editDescriptionDisabledReason: descriptionSection.editDescriptionDisabledReason,
        properties: peekProperties,
        relations: peek.relations,
        subtasks: [],
        checklists: buildChecklistItems(model, model.node, "peek"),
        checklistsDisabledReason: checklistReason || "",
        activity: peek.activity,
        clamped: true,
        modal: narrow,
        stackDepth: Math.max(1, (state.peekFrames || []).length),
        onBack: () => {
          backPeekFrame();
        },
        onOpen: () => {
          if (blockSelectionWhileEditing("Finish or cancel title editing before opening detail.")) return;
          if (model.node && model.node.id) {
            closePeek({ restoreFocus: false });
            openDetailForNode({ id: model.node.id, path: model.node.path, line: model.node.line, byte_start: model.node.byte_start });
          } else {
            announce("This node has no Org ID for a detail page.");
          }
        },
        onCopyId: () => copyText(String((model.node && model.node.id) || model.key), "Task ID"),
        onClose: () => dispatchPointerCommand("peek.close", { kind: "layer", ids: [], count: 1 }, {}),
      });
      appendPeekSurface(panel, narrow);
    }
    if (panel) {
      const body = findByClass(panel, "exp-peek-body");
      if (body && frame.scrollTop) body.scrollTop = Number(frame.scrollTop) || 0;
      if (preserveFocus) {
        const control = peekControlByRole(panel, preserveFocus);
        if (control) focusLiveElement(control, { preventScroll: true });
      } else if (!previousPanel) {
        focusLiveElement(panel, { preventScroll: true });
      }
    }
    state.peekRenderedFrame = panel ? frame : null;
    syncLifecyclePendingDom();
    syncPeekShell();
    syncEngineState();
  }

  function focusEntryControl(entry, role) {
    if (!entry) return false;
    const openButton = state.nodeButtons.get(entry.key);
    if (!openButton) return false;
    const container = openButton.parentNode || null;
    if (role === "peek-button" && container) {
      const trigger =
        findByClass(container, "exp-row-peek") || findByClass(container, "exp-card-peek");
      if (trigger && focusLiveElement(trigger, { preventScroll: true })) return true;
    }
    if (role === "row-checkbox" && container) {
      const checkbox = findByClass(container, "exp-row-checkbox");
      if (checkbox && focusLiveElement(checkbox, { preventScroll: true })) return true;
    }
    if (role === "card-checkbox" && container) {
      const checkbox = findByClass(container, "exp-card-checkbox");
      if (checkbox && focusLiveElement(checkbox, { preventScroll: true })) return true;
    }
    return focusLiveElement(openButton, { preventScroll: true });
  }

  function isInvokingControlElement(node) {
    if (!node || typeof node !== "object") return false;
    if (node === doc.body || node === doc.documentElement) return false;
    const tag = String(node.tagName || "").toLowerCase();
    if (["button", "a", "input", "select", "textarea", "summary"].includes(tag)) return true;
    if (typeof node.getAttribute === "function") {
      const role = String(node.getAttribute("role") || "").toLowerCase();
      if (
        ["button", "link", "checkbox", "radio", "switch", "menuitem", "tab", "option", "combobox"].includes(
          role
        )
      ) {
        return true;
      }
      const tabindex = node.getAttribute("tabindex");
      if (tabindex !== null && tabindex !== undefined && Number(tabindex) >= 0) return true;
    }
    return false;
  }

  function findLiveInvokingControl(control) {
    if (!control) return null;
    if (control.triggerId) {
      let byId = null;
      if (typeof doc.querySelector === "function") {
        try {
          byId = doc.querySelector(`#${control.triggerId}`);
        } catch (error) {
          byId = null;
        }
      }
      if (!byId && typeof doc.getElementById === "function") byId = doc.getElementById(control.triggerId);
      if (byId && isInvokingControlElement(byId)) return byId;
    }
    if (control.focusKey && typeof doc.querySelectorAll === "function") {
      const keyed = Array.from(doc.querySelectorAll("[data-focus-key]"));
      for (const node of keyed) {
        if (
          node &&
          typeof node.getAttribute === "function" &&
          node.getAttribute("data-focus-key") === control.focusKey &&
          isInvokingControlElement(node)
        ) {
          return node;
        }
      }
    }
    if (control.className && typeof doc.querySelectorAll === "function") {
      const tokens = String(control.className).split(/\s+/).filter(Boolean);
      if (tokens.length > 0) {
        for (const node of Array.from(doc.querySelectorAll("*"))) {
          if (!node || node === doc.body || node === doc.documentElement) continue;
          const className = typeof node.className === "string" ? node.className : "";
          const classes = className.split(/\s+/).filter(Boolean);
          if (!tokens.every((token) => classes.includes(token))) continue;
          if (isInvokingControlElement(node)) return node;
        }
      }
    }
    return null;
  }

  function restoreInvokingControl(control, entry) {
    if (!control) return false;
    if (
      control.role === "peek-button" ||
      control.role === "row-checkbox" ||
      control.role === "card-checkbox" ||
      control.role === "item-control"
    ) {
      if (!entry) return false;
      const role =
        control.role === "row-checkbox"
          ? "row-checkbox"
          : control.role === "card-checkbox"
            ? "card-checkbox"
            : control.role === "peek-button"
              ? "peek-button"
              : "item-control";
      return focusEntryControl(entry, role);
    }
    const live = findLiveInvokingControl(control);
    if (live && focusLiveElement(live, { preventScroll: true })) return true;
    return false;
  }

  function groupMatchesLabel(label, groupLabel) {
    if (groupLabel === null || groupLabel === undefined) return true;
    return String(label || "").trim() === String(groupLabel).trim();
  }

  function focusGroupHeaderOrEmptyHeading(groupLabel) {
    if (!view) return false;
    const emptyHeading = typeof view.querySelector === "function" ? view.querySelector(".exp-state-title") : null;
    if (emptyHeading && !groupLabel) {
      if (typeof emptyHeading.getAttribute === "function" && emptyHeading.getAttribute("tabindex") === null) {
        emptyHeading.setAttribute("tabindex", "-1");
      }
      if (focusLiveElement(emptyHeading, { preventScroll: true })) return true;
    }
    const headers =
      typeof view.querySelectorAll === "function"
        ? Array.from(view.querySelectorAll(".exp-group-header-title"))
        : [];
    const header =
      headers.find((candidate) => {
        const labelNode =
          candidate.querySelector && typeof candidate.querySelector === "function"
            ? candidate.querySelector(".exp-group-header-label")
            : null;
        const label = labelNode ? labelNode.textContent : candidate.textContent;
        return groupMatchesLabel(label, groupLabel);
      }) ||
      headers[0] ||
      null;
    if (header && focusLiveElement(header, { preventScroll: true })) return true;
    const columns =
      typeof view.querySelectorAll === "function"
        ? Array.from(view.querySelectorAll(".exp-board-column"))
        : [];
    const column =
      columns.find((candidate) => {
        const titleNode =
          candidate.querySelector && typeof candidate.querySelector === "function"
            ? candidate.querySelector(".exp-board-column-title")
            : null;
        const label = titleNode ? titleNode.textContent : candidate.getAttribute("aria-label");
        return groupMatchesLabel(label, groupLabel);
      }) ||
      columns[0] ||
      null;
    const columnTitle =
      column && typeof column.querySelector === "function"
        ? column.querySelector(".exp-board-column-title")
        : null;
    if (columnTitle) {
      if (typeof columnTitle.getAttribute === "function" && columnTitle.getAttribute("tabindex") === null) {
        columnTitle.setAttribute("tabindex", "-1");
      }
      if (focusLiveElement(columnTitle, { preventScroll: true })) return true;
    }
    if (emptyHeading) {
      if (typeof emptyHeading.getAttribute === "function" && emptyHeading.getAttribute("tabindex") === null) {
        emptyHeading.setAttribute("tabindex", "-1");
      }
      if (focusLiveElement(emptyHeading, { preventScroll: true })) return true;
    }
    if (viewTitle) {
      if (typeof viewTitle.getAttribute === "function" && viewTitle.getAttribute("tabindex") === null) {
        viewTitle.setAttribute("tabindex", "-1");
      }
      if (focusLiveElement(viewTitle, { preventScroll: true })) return true;
    }
    return false;
  }

  function restorePeekReturn(context, options) {
    const config = options || {};
    const entries = visibleEntries();
    const files = workspaceFiles();
    const selector = context ? context.selector : null;
    let targetEntry = null;
    let status = "missing";
    if (selector) {
      targetEntry = Modules.workspace.findEntryBySelector(entries, selector, files);
      if (targetEntry) status = "present";
      else status = selector.id ? "missing" : "reselect";
    }
    const candidateChecks = [
      ...(context && Array.isArray(context.checkedIds) ? context.checkedIds : []),
      ...state.selectedKeys,
    ];
    mergeSelectionAfterReload(
      candidateChecks,
      state.workspace ? entriesFromWorkspace(state.workspace) : entries,
      state.workspace
    );
    let focusEntry = null;
    let movedOut = false;
    let reselect = false;
    let focusGroup = context && context.group !== undefined ? context.group : null;
    if (status === "present") {
      state.selectedKey = targetEntry.key;
      focusGroup = targetEntry.group;
    } else if (status === "missing") {
      movedOut = true;
      const groupIds =
        context && Array.isArray(context.groupOrderedIds) && context.groupOrderedIds.length > 0
          ? context.groupOrderedIds
          : context && Array.isArray(context.orderedIds)
            ? context.orderedIds
            : [];
      const survivingGroupIds = groupOrderedIds(entries, focusGroup);
      const neighborId = Modules.workspace.neighborAfterRemoval(
        groupIds,
        survivingGroupIds,
        context ? context.itemId : null
      );
      focusEntry =
        (neighborId &&
          entries.find((entry) => itemId(entry.node) === neighborId)) ||
        null;
      state.selectedKey = focusEntry ? focusEntry.key : null;
    } else {
      reselect = true;
      state.selectedKey = null;
    }
    if (editTitle && !titleEditorActive()) {
      const activeNode = selectedNode();
      editTitle.value = activeNode ? activeNode.title || "" : "";
    }
    refreshPagedSelectionDom();
    const scrollEntry = status === "present" ? targetEntry : focusEntry;
    const scrollElement = scrollEntry ? state.nodeButtons.get(scrollEntry.key) : null;
    if (context && context.scroll) {
      applyScrollSnapshot(context.scroll, scrollElement, status === "present");
    }
    let focused = false;
    const control = context ? context.invokingControl : null;
    if (status === "present" && targetEntry) {
      focused = restoreInvokingControl(control, targetEntry);
      if (!focused) focused = focusEntryControl(targetEntry, "item-control");
    } else if (focusEntry) {
      focused = focusEntryControl(focusEntry, "item-control");
    } else {
      focused = focusGroupHeaderOrEmptyHeading(focusGroup);
    }
    if (!focused) focused = focusGroupHeaderOrEmptyHeading(focusGroup);
    if (config.announce !== false) {
      if (movedOut) announce("Moved out of this view.");
      else if (reselect) announce("The task source changed; reselect the task to continue.");
      else if (config.wasOpen) announce("Peek closed.");
    }
    return { status, movedOut, reselect, focused, focusEntry, targetEntry };
  }

  function completePeekReturn(pending) {
    if (!pending) return false;
    if (pending.restoreFocus === false) {
      if (pending.wasOpen && !pending.silent) announce("Peek closed.");
      syncPeekShell();
      syncEngineState();
      updatePagedControls();
      return true;
    }
    restorePeekReturn(pending.context, {
      wasOpen: pending.wasOpen,
      announce: !pending.silent,
    });
    syncPeekShell();
    syncEngineState();
    updatePagedControls();
    return true;
  }

  function clearPeekState() {
    state.peekOpen = false;
    state.peekFrames = [];
    state.peekStack = [];
    state.peekDetail = null;
    state.peekLoading = false;
    state.peekError = null;
    state.peekCurrentId = null;
    state.peekContext = null;
    state.peekRequestSeq = (state.peekRequestSeq || 0) + 1;
    state.peekPendingReturn = null;
    state.peekRenderedFrame = null;
    if (peekRegion) peekRegion.replaceChildren();
    syncPeekCompat();
  }

  function closePeek(options) {
    const config = options || {};
    if (!state.peekOpen) return false;
    if (blockSelectionWhileEditing("Finish or cancel title editing before closing Peek.")) return false;
    saveCurrentPeekScroll();
    const wasOpen = state.peekOpen;
    const context = state.peekContext;
    const engineWillClose = Boolean(engine && config.closeLayer === false);
    const pending = {
      context,
      wasOpen,
      restoreFocus: engineWillClose ? true : config.restoreFocus !== false,
      silent: Boolean(config.silent),
    };
    clearPeekState();
    syncPeekShell();
    syncEngineState();
    updatePagedControls();
    if (engineWillClose) {
      state.peekPendingReturn = pending;
      return;
    }
    if (engine && config.closeLayer !== false) {
      const top = engine.topLayer();
      if (top && top.kind === "peek") engine.closeLayer({ restoreFocus: false });
    }
    state.peekPendingReturn = null;
    completePeekReturn(pending);
  }

  function closePeekForRoute() {
    if (!state.peekOpen) return false;
    if (blockSelectionWhileEditing("Finish or cancel title editing before closing Peek.")) return false;
    state.peekPendingReturn = null;
    clearPeekState();
    if (engine) {
      const top = engine.topLayer();
      if (top && top.kind === "peek") engine.closeLayer({ restoreFocus: false });
    }
    syncPeekShell();
    syncEngineState();
    updatePagedControls();
  }

  function dismissPeekForReload() {
    if (!state.peekOpen) return;
    state.peekPendingReturn = null;
    clearPeekState();
    if (engine) {
      const top = engine.topLayer();
      if (top && top.kind === "peek") engine.closeLayer({ restoreFocus: false });
    }
    syncPeekShell();
  }

  function trapPeekFocus(event) {
    if (!state.peekOpen || !event || event.key !== "Tab" || event.defaultPrevented) return;
    if (!peekIsNarrow()) return;
    if (paletteModel && paletteModel.getState().open) return;
    if (helpLayer && !helpLayer.hidden) return;
    if (
      state.displayModal ||
      state.saveViewModal ||
      state.structurePicker ||
      state.completeConfirm ||
      state.keymapDialogs.length > 0
    ) {
      return;
    }
    const top = engine && typeof engine.topLayer === "function" ? engine.topLayer() : null;
    if (top && top.kind !== "peek") return;
    const panel = peekRegion && typeof peekRegion.querySelector === "function"
      ? peekRegion.querySelector(".exp-peek")
      : null;
    if (!panel) return;
    const controls = focusableElements(panel).filter((node) => !node.disabled && !node.hidden);
    if (typeof event.preventDefault === "function") event.preventDefault();
    if (controls.length === 0) {
      if (typeof panel.focus === "function") panel.focus();
      return;
    }
    cycleFocusWithin(controls, Boolean(event.shiftKey));
  }

  function refreshPeekAfterResize() {
    if (!state.peekOpen) {
      syncPeekShell();
      return;
    }
    saveCurrentPeekScroll();
    if (engine) engine.updateTopLayerData({ narrow: peekIsNarrow() });
    renderPagedPeek();
  }

  function searchRecentKey() {
    return deviceKey("search-recents");
  }

  function loadRecentSearches() {
    const value = loadDeviceData("search-recents", []);
    return Array.isArray(value) ? value.filter((entry) => typeof entry === "string").slice(0, 10) : [];
  }

  function storeRecentSearch(query) {
    const trimmed = String(query || "").trim();
    if (!trimmed) return;
    const existing = loadRecentSearches().filter((entry) => entry !== trimmed);
    saveDeviceData("search-recents", [trimmed, ...existing].slice(0, 10));
  }

  function renderSnippetSegments(container, segments) {
    for (const segment of Array.isArray(segments) ? segments : []) {
      if (segment.highlight) container.append(ExpDom.h(doc, "mark", { class: "exp-search-mark", text: segment.text }));
      else container.append(ExpDom.h(doc, "span", { text: segment.text }));
    }
  }

  function renderSearchView() {
    if (view) view.replaceChildren();
    const route = state.route || {};
    const search = state.search;
    const hadSearchFocus = Boolean(doc.activeElement && doc.activeElement.id === "search-input");
    const selectionStart = hadSearchFocus && typeof doc.activeElement.selectionStart === "number" ? doc.activeElement.selectionStart : null;
    const selectionEnd = hadSearchFocus && typeof doc.activeElement.selectionEnd === "number" ? doc.activeElement.selectionEnd : null;
    setViewMeta(
      "Search",
      search.loading ? "…" : search.q ? String(search.total) : null,
      search.q
        ? `Read-only global search · query “${search.q}” · scope ${search.scope}`
        : "Read-only global search; exact ID and EXP_KEY hits are ranked first, then full-text matches."
    );
    view.setAttribute("role", "region");
    const container = element("div", "exp-search-page");
    const form = element("form", "exp-search-form");
    form.setAttribute("role", "search");
    const label = element("label", "exp-field-label", "Search vault");
    label.setAttribute("for", "search-input");
    const input = element("input", "exp-input exp-search-input");
    input.type = "search";
    input.id = "search-input";
    input.value = search.q;
    input.placeholder = "Search title, body, tags or exact ID / EXP_KEY…";
    input.setAttribute("autocomplete", "off");
    input.setAttribute("maxlength", "512");
    const scopeLabel = element("label", "exp-field-label", "Scope");
    scopeLabel.setAttribute("for", "search-scope");
    const scope = element("select", "exp-input exp-search-scope");
    scope.id = "search-scope";
    for (const option of Modules.workspace.SEARCH_SCOPES) {
      const optionNode = element("option", "", option.label);
      optionNode.value = option.value;
      if (option.value === search.scope) optionNode.selected = true;
      scope.append(optionNode);
    }
    const submit = element("button", "exp-btn exp-btn-primary exp-btn-sm", "Search");
    submit.type = "submit";
    form.append(label, input, scopeLabel, scope, submit);
    form.addEventListener("submit", (event) => {
      if (event && typeof event.preventDefault === "function") event.preventDefault();
      cancelSearchDebounce();
      updateSearchRoute(input.value || "", scope.value || "vault", { replace: true });
      runSearch({ append: false });
    });
    const scheduleSearchInput = () => {
      search.q = input.value || "";
      cancelSearchDebounce();
      search.timer = scheduleTimeout(() => {
        search.timer = null;
        updateSearchRoute(search.q, scope.value || "vault", { replace: true });
        runSearch({ append: false });
      }, 150);
    };
    input.addEventListener("input", (event) => {
      if (event && (event.isComposing || state.searchComposing)) return;
      scheduleSearchInput();
    });
    input.addEventListener("compositionstart", () => {
      state.searchComposing = true;
    });
    input.addEventListener("compositionend", () => {
      state.searchComposing = false;
      scheduleSearchInput();
    });
    scope.addEventListener("change", () => {
      search.scope = scope.value || "vault";
      updateSearchRoute(input.value || "", search.scope, { replace: true });
      runSearch({ append: false });
    });
    container.append(form);
    if (search.error) {
      container.append(
        ExpDom.errorState(doc, {
          title: "Search failed",
          reason: search.error,
          onRetry: () => runSearch({ append: false }),
          retryLabel: "Retry",
        })
      );
    }
    if (!search.q.trim() && !search.loading && !search.error) {
      const recents = loadRecentSearches();
      if (recents.length > 0) {
        const recentSection = element("section", "exp-detail-section");
        recentSection.append(element("h2", "exp-detail-section-heading", "Recent searches"));
        const list = element("div", "exp-recent-searches");
        for (const term of recents) {
          const button = element("button", "exp-btn exp-btn-ghost exp-btn-sm", term);
          button.type = "button";
          button.addEventListener("click", () => {
            state.search.q = term;
            updateSearchRoute(term, search.scope, { replace: true });
            runSearch({ append: false });
          });
          list.append(button);
        }
        recentSection.append(list);
        container.append(recentSection);
      } else {
        container.append(
          ExpDom.emptyState(doc, {
            title: "Search the vault",
            body: "Type a title, phrase, task ID or EXP_KEY. Results are read from the service and rendered as text; search never changes vault files.",
            actionLabel: null,
          })
        );
      }
    } else if (search.loading && search.hits.length === 0) {
      container.append(ExpDom.loadingState(doc, { variant: "list", label: "Searching vault…" }));
    } else if (search.q.trim() && !search.loading && search.hits.length === 0 && !search.error) {
      container.append(
        ExpDom.emptyState(doc, {
          kind: "filtered",
          title: `No matches for “${search.q.trim()}”`,
          body: "Check spelling or broaden the scope. Invalid or oversized queries return a diagnostic without widening the search.",
          actionLabel: "Clear search",
          onAction: () => {
            state.search.q = "";
            updateSearchRoute("", search.scope, { replace: true });
            renderSearchView();
          },
        })
      );
    } else if (search.hits.length > 0) {
      const results = element("div", "exp-search-results");
      results.setAttribute("role", "list");
      results.setAttribute("aria-label", "Search results");
      const summary = element(
        "p",
        "exp-search-summary",
        `${search.hits.length} shown of ${search.total}${search.truncated ? " (capped at 500)" : ""}${search.hasMore ? " · more available" : ""}`
      );
      container.append(summary);
      for (const hit of search.hits) {
        const row = element("div", "exp-search-hit");
        row.setAttribute("role", "listitem");
        if (hit.id && !hit.ambiguous) {
          const open = element("button", "exp-search-hit-open");
          open.type = "button";
          open.setAttribute("aria-label", `Open ${hit.title}`);
          open.addEventListener("click", () => {
            dispatchPointerCommand(
              "search.openHit",
              { kind: "view", ids: [], count: 1 },
              { id: hit.id }
            );
          });
          row.append(open);
          fillSearchHitBody(open, hit);
        } else {
          fillSearchHitBody(row, hit);
        }
        results.append(row);
      }
      container.append(results);
      if (search.hasMore && search.nextCursor) {
        const more = element("button", "exp-btn exp-btn-secondary exp-btn-sm exp-more-button", "More results");
        more.type = "button";
        more.addEventListener("click", () => {
          dispatchPointerCommand("search.loadMore", { kind: "view", ids: [], count: 1 }, {});
        });
        container.append(more);
      }
    }
    view.append(container);
    if (hadSearchFocus) {
      const nextInput = container.querySelector ? container.querySelector("#search-input") : null;
      if (nextInput && typeof nextInput.focus === "function") {
        nextInput.focus();
        if (typeof nextInput.setSelectionRange === "function" && selectionStart !== null) {
          const end = selectionEnd === null ? selectionStart : selectionEnd;
          try {
            nextInput.setSelectionRange(selectionStart, end);
          } catch (error) {
            // Selection restore is best effort for search inputs.
          }
        }
      }
    }
    syncEngineState();
  }

  function fillSearchHitBody(host, hit) {
    const meta = element("span", "exp-search-hit-meta");
    meta.append(element("span", "exp-search-kind", hit.keyword || "note"));
    if (hit.key) meta.append(element("span", "exp-search-key exp-mono", hit.key));
    if (hit.id) meta.append(element("span", "exp-search-id exp-mono", hit.id.slice(0, 12)));
    if (hit.exact) meta.append(element("span", "exp-search-exact", hit.exact === "id" ? "Exact ID" : "Exact key"));
    if (hit.ambiguous) meta.append(element("span", "exp-search-ambiguous", "Ambiguous match; select none"));
    if (hit.archived) meta.append(element("span", "exp-search-archived", "Archived"));
    host.append(meta);
    host.append(element("span", "exp-search-title", hit.title));
    const snippet = element("span", "exp-search-snippet");
    snippet.append(ExpDom.h(doc, "span", { class: "exp-search-field", text: hit.firstField }));
    renderSnippetSegments(snippet, hit.firstSegments);
    host.append(snippet);
    host.append(element("span", "exp-search-location exp-mono", `${hit.path}:${hit.line}`));
  }

  function cancelSearchDebounce() {
    if (state.search.timer) {
      clearScheduledTimeout(state.search.timer);
      state.search.timer = null;
    }
  }

  function updateSearchRoute(q, scope, options) {
    const config = options || {};
    const url = urlWithQuery("/search", { q: q ? q : null, scope: scope && scope !== "vault" ? scope : null });
    writeLocation(url, Boolean(config.replace));
    state.route = Modules.workspace.parseRoute("/search", splitUrl(url).search);
    state.search.q = state.route.q;
    state.search.scope = state.route.scope;
  }

  async function runSearch(options) {
    const config = options || {};
    const reload = Boolean(config.reload);
    if (!isPaged()) return false;
    const queryText = state.search.q || "";
    const scope = state.search.scope || "vault";
    const seq = state.search.seq + 1;
    state.search.seq = seq;
    if (!queryText.trim()) {
      state.search.hits = [];
      state.search.total = 0;
      state.search.hasMore = false;
      state.search.nextCursor = null;
      state.search.truncated = false;
      state.search.cursor = null;
      state.search.loading = false;
      state.search.error = null;
      renderSearchView();
      return true;
    }
    if (state.stale && !reload) {
      state.search.error = "The loaded data is stale. Reload before searching current vault data.";
      renderSearchView();
      return false;
    }
    state.search.loading = true;
    if (!config.append && !reload) {
      state.search.hits = [];
      state.search.nextCursor = null;
      state.search.hasMore = false;
      state.search.cursor = null;
    }
    if (!reload) state.search.error = null;
    renderSearchView();
    const params = Modules.workspace.buildSearchParams({
      query: queryText,
      scope,
      today: localIsoDate(),
      limit: Modules.workspace.limitFrom(state.capabilities, "search_page_max", 50),
      cursor: config.append ? state.search.cursor || undefined : undefined,
    });
    try {
      const response = await rpc("search.query", params);
      if (seq !== state.search.seq) return false;
      state.connected = true;
      if (
        !reload &&
        state.stale &&
        state.snapshotRevision &&
        response.snapshot_revision &&
        response.snapshot_revision !== state.snapshotRevision
      ) {
        state.search.loading = false;
        state.search.error = "The vault changed since this stale snapshot. Reload before searching current data.";
        renderSearchView();
        return false;
      }
      if (response.snapshot_revision) state.snapshotRevision = response.snapshot_revision;
      const hits = (Array.isArray(response.hits) ? response.hits : []).map((hit) => Modules.workspace.hitModel(hit));
      state.search.hits = config.append && state.search.hits.length > 0 ? state.search.hits.concat(hits) : hits;
      state.search.total = Number(response.total) || 0;
      state.search.truncated = Boolean(response.truncated);
      state.search.hasMore = Boolean(response.has_more);
      state.search.nextCursor = response.next_cursor || null;
      state.search.cursor = response.next_cursor || null;
      state.search.loading = false;
      state.search.error = null;
      storeRecentSearch(queryText);
      renderSearchView();
      setStatus(state.stale ? "Connected — reload required" : "Connected");
      return true;
    } catch (error) {
      if (seq !== state.search.seq) return false;
      state.search.loading = false;
      if (error instanceof RpcFailure) {
        if (error.code === -32601) {
          await switchToFallback("Paged read RPCs are unavailable from this service; using the read-only snapshot fallback.");
          return false;
        }
        if (reload) state.reloadError = `${error.message}${Modules.workspace.errorDetailText(error)}`;
        state.search.error = `${error.message}${Modules.workspace.errorDetailText(error)}`;
      } else {
        state.connected = false;
        if (reload) state.reloadError = error.message;
        setStatus(`Disconnected: ${error.message}`);
        state.search.error = `Disconnected: ${error.message}`;
        setStale("Showing the last loaded vault data; it may be stale. Reconnect and reload before editing.");
      }
      renderSearchView();
      return false;
    }
  }

  async function refreshDiagnostics(options) {
    const config = options || {};
    const reload = Boolean(config.reload);
    if (!isPaged()) return false;
    const methods =
      state.capabilities && Array.isArray(state.capabilities.methods) ? state.capabilities.methods : [];
    if (!methods.includes("diagnostics.list")) {
      state.pagedDiagnosticsError = "The service does not expose diagnostics.list.";
      return true;
    }
    try {
      state.pagedDiagnostics = await rpc("diagnostics.list");
      state.pagedDiagnosticsError = null;
      return true;
    } catch (error) {
      const message = error instanceof RpcFailure ? error.message : `Disconnected: ${error.message}`;
      if (!reload || !state.pagedDiagnostics) state.pagedDiagnostics = null;
      state.pagedDiagnosticsError = message;
      if (reload) state.reloadError = message;
      return false;
    }
  }

  function openDisplayDialog() {
    if (!isPaged() || !state.workspace) return;
    if (!modalRoot) return;
    closeViewMenu({ restoreFocus: false });
    state.displayModal = { kind: "display" };
    if (engine && (!engine.topLayer() || engine.topLayer().kind !== "modal")) {
      engine.openLayer({
        kind: "modal",
        scope: "modal",
        returnTarget: {
          surface: "view",
          viewId: state.route ? state.route.viewId || state.route.name : null,
          itemId: null,
          triggerId: "display-toggle",
          fieldId: null,
          fallbackOrder: ["heading"],
        },
        data: { modalKind: "display" },
      });
    }
    renderModal();
    syncBackgroundInert();
    const closeButton = modalRoot.querySelector ? modalRoot.querySelector(".exp-modal-close") : null;
    if (closeButton && typeof closeButton.focus === "function") closeButton.focus();
  }

  function openSaveViewDialog() {
    if (!isPaged()) return;
    const spec = state.route ? Modules.workspace.routeQuerySpec(state.route, state.savedViews) : null;
    if (!spec) {
      announce("Open a view before saving it.");
      return;
    }
    if (!modalRoot) return;
    closeViewMenu({ restoreFocus: false });
    state.saveViewReturnTarget = state.commandReturnTarget || null;
    state.saveViewOpener = state.saveViewReturnTarget
      ? null
      : isSaveViewOpenerCandidate(doc.activeElement)
        ? doc.activeElement
        : null;
    state.saveViewModal = { kind: "save-view", spec, value: "" };
    if (engine && (!engine.topLayer() || engine.topLayer().kind !== "modal")) {
      engine.openLayer({
        kind: "modal",
        scope: "modal",
        returnTarget: {
          surface: "view",
          viewId: state.route ? state.route.viewId || state.route.name : null,
          itemId: null,
          triggerId: null,
          fieldId: "save-view-opener",
          fallbackOrder: ["heading"],
        },
        data: { modalKind: "save-view" },
      });
    }
    renderModal();
    syncBackgroundInert();
    const input = modalRoot.querySelector ? modalRoot.querySelector("#save-view-label") : null;
    if (input && typeof input.focus === "function") input.focus();
  }

  function closeModal(options) {
    const config = options || {};
    if (state.keymapDialogs.length > 0) {
      state.keymapDialogs = [];
      state.keymapDialog = null;
      state.keymapUi.confirmAction = null;
      state.keymapUi.binding = null;
      state.keymapUi.importState = null;
      if (engine) {
        while (engine.topLayer() && engine.topLayer().kind === "modal" && engine.topLayer().data && engine.topLayer().data.modalKind === "keymap") {
          engine.closeLayer({ restoreFocus: false });
        }
      }
    }
    state.displayModal = null;
    state.saveViewModal = null;
    state.structurePicker = null;
    state.selectionDialog = null;
    state.selectionBusy = false;
    state.bulkDialog = null;
    state.modalFocusKey = null;
    const hadConfirm = Boolean(state.completeConfirm);
    state.completeConfirm = null;
    const hadDeleteConfirm = Boolean(state.deleteConfirm);
    state.deleteConfirm = null;
    if (hadConfirm) announce("Completion cancelled.");
    if (hadDeleteConfirm) announce("Delete cancelled.");
    if (modalRoot) modalRoot.replaceChildren();
    syncBackgroundInert();
    if (engine && config.closeLayer !== false) {
      const top = engine.topLayer();
      if (top && top.kind === "modal") engine.closeLayer({ restoreFocus: config.restoreFocus !== false });
    }
    updatePagedControls();
  }

  function keymapDirty() {
    if (!keymap || !Modules.remap) return false;
    const baseline = state.keymapPrefs.baseline || keymap.exportDocument();
    return !Modules.remap.keymapDocumentsEqual(keymap.exportDocument(), baseline);
  }

  function keymapCorrupt() {
    return state.keymapPrefs.loadErrors.length > 0 && !state.keymapPrefs.loaded;
  }

  function keymapStatusText() {
    const prefs = state.keymapPrefs;
    const notice = state.keymapUi.notice || "";
    const dirty = keymapDirty();
    const storageWarning = prefs.storageWarning ? prefs.storageWarning.message : "";
    const pushStorageWarning = (parts) => {
      if (storageWarning && !parts.includes(storageWarning)) parts.push(storageWarning);
    };
    if (keymapCorrupt()) {
      const first = prefs.loadErrors[0];
      const parts = [
        `Saved shortcuts for this vault could not be loaded (${first.message}). Using defaults; Reset all clears the saved entry before saving.`,
      ];
      pushStorageWarning(parts);
      if (notice) parts.push(notice);
      if (dirty) parts.push("Session changes are not saved to this device yet. Vault files unchanged.");
      return parts.join(" ");
    }
    if (dirty) {
      const parts = [];
      if (notice) parts.push(notice);
      pushStorageWarning(parts);
      parts.push("Session changes are not saved to this device yet. Vault files unchanged.");
      return parts.join(" ");
    }
    if (prefs.storageWarning) return prefs.storageWarning.message;
    if (notice) return notice;
    if (prefs.migrated) {
      return prefs.migratedFrom === "legacy-preferences"
        ? "Migrated single-key navigation to device-local shortcuts."
        : "Migrated saved shortcuts to this vault's device-local storage.";
    }
    if (prefs.persisted) return "Saved on this device for this vault. Not synced; vault files unchanged.";
    return "Using default shortcuts. Device-local only; vault files unchanged.";
  }

  function keymapCommandTitle(commandId) {
    const command = registry ? registry.get(commandId) : null;
    return command ? command.title : commandId;
  }

  function commandNeedsReset(commandId) {
    if (!keymap || !Modules.remap || !registry) return false;
    const documentValue = keymap.exportDocument();
    if (documentValue.custom.some((entry) => entry.commandId === commandId)) return true;
    return documentValue.unmapped.some(
      (key) => typeof key === "string" && key.startsWith(`${commandId}|`)
    );
  }

  function readPersistedKeymapDocument() {
    if (!Modules.remap || !Modules.keys) {
      return { ok: false, unavailable: true, error: "Keymap support is unavailable." };
    }
    const store = storage();
    if (!store || typeof store.getItem !== "function") {
      return { ok: false, unavailable: true, error: "Device storage is unavailable." };
    }
    const key = Modules.remap.keymapStorageKey(vaultIdentity());
    let raw;
    try {
      raw = store.getItem(key);
    } catch (error) {
      return { ok: false, unavailable: true, error: "Device storage could not be read." };
    }
    if (raw === null || raw === undefined || raw === "") {
      return { ok: true, absent: true, key };
    }
    const parsed = Modules.remap.parseStoredKeymap(raw, key);
    if (!parsed.ok) {
      return { ok: false, corrupt: true, key, errors: parsed.errors || [] };
    }
    const probe = Modules.keys.createKeymap({ registry, platform });
    const applied = probe.importDocument(parsed.document, { fileName: key });
    if (!applied.ok) {
      return { ok: false, corrupt: true, key, errors: applied.errors || [] };
    }
    return { ok: true, absent: false, key, document: probe.exportDocument() };
  }

  function keymapKeyEventComposing(event) {
    if (!event) return false;
    if (event.isComposing) return true;
    if (event.keyCode === 229 || event.which === 229) return true;
    if (event.key === "Process" || event.key === "Dead") return true;
    if (
      typeof event.getModifierState === "function" &&
      event.getModifierState("AltGraph")
    ) {
      return true;
    }
    if (engine && typeof engine.isComposing === "function" && engine.isComposing()) return true;
    const last =
      engine && typeof engine.getLastResult === "function" ? engine.getLastResult() : null;
    if (
      last &&
      last.suppressed &&
      ["composition", "dead-key", "altgr", "composed-key"].includes(last.reason)
    ) {
      return true;
    }
    return false;
  }

  function safeKeyId(value) {
    return String(value || "").replace(/[^a-zA-Z0-9_-]/g, "-");
  }

  function keymapScopeOptionOrder() {
    return ["global", "view", "bulk", "task", "triage", "inbox", "editor", "palette", "help", "modal"];
  }

  function activeKeymapDialog() {
    return state.keymapDialogs.length
      ? state.keymapDialogs[state.keymapDialogs.length - 1]
      : null;
  }

  function invokeKeymapPointerCancel() {
    if (!engine) return;
    engine.invoke("modal.cancel", {
      source: "pointer",
      target: engine.targetFor("modal.cancel", 1),
      args: {},
    });
  }

  function keymapDialogShell(title, width) {
    const layer = element("div", "exp-picker-layer exp-keymap-layer");
    const scrim = element("div", "exp-scrim");
    scrim.setAttribute("aria-hidden", "true");
    scrim.addEventListener("click", invokeKeymapPointerCancel);
    layer.append(scrim);
    const dialog = element("div", "exp-picker exp-display-dialog exp-keymap-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "keymap-dialog-title");
    dialog.setAttribute("data-width", String(width || 640));
    const header = element("div", "exp-display-header");
    const heading = element("h2", "exp-detail-heading", title);
    heading.id = "keymap-dialog-title";
    heading.setAttribute("tabindex", "-1");
    heading.setAttribute("data-focus-key", "keymap-heading");
    const close = element("button", "exp-btn exp-btn-ghost exp-btn-sm exp-modal-close", "Close");
    close.type = "button";
    close.id = "keymap-dialog-close";
    close.setAttribute("data-focus-key", "keymap-close");
    close.setAttribute("aria-label", "Close dialog");
    close.addEventListener("click", invokeKeymapPointerCancel);
    header.append(heading, close);
    dialog.append(header);
    layer.append(dialog);
    return { layer, dialog, header, heading, close };
  }

  function keymapSearchResults() {
    return Modules.remap.searchShortcutHelp({
      registry,
      keymap,
      context: engine ? engine.getContext() : {},
      platform,
      query: state.keymapUi.search,
      contextId: state.keymapUi.context,
    });
  }

  function populateKeymapCommandList(region, searchInput) {
    if (!region) return { entries: [], noMatches: true };
    const ui = state.keymapUi;
    const results = keymapSearchResults();
    const entries = results.entries;
    if (!entries.some((entry) => entry.commandId === ui.activeCommandId)) {
      ui.activeCommandId = entries.length > 0 ? entries[0].commandId : null;
    }
    region.replaceChildren();
    if (results.noMatches || entries.length === 0) {
      region.append(element("p", "exp-keymap-empty", results.message || "No commands match."));
      if (searchInput) searchInput.setAttribute("aria-activedescendant", "");
      return results;
    }
    region.append(
      element("p", "exp-field-hint exp-keymap-count", entries.length === 1 ? "1 command" : `${entries.length} commands`)
    );
    const list = element("ul", "exp-keymap-command-list");
    list.id = "keymap-command-list";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Commands");
    let activeIndex = 0;
    entries.forEach((entry, index) => {
      const active = entry.commandId === ui.activeCommandId;
      if (active) activeIndex = index;
      const item = element("li", "exp-keymap-command");
      item.id = `keymap-option-${index}`;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(active));
      item.setAttribute("data-command-id", entry.commandId);
      if (!entry.enabled) item.setAttribute("aria-disabled", "true");
      const info = element("div", "exp-keymap-command-info");
      info.append(element("span", "exp-keymap-command-title", entry.title));
      const meta = [entry.section, entry.keysLabel];
      if (entry.source === "custom") meta.push("Custom");
      else if (entry.source === "none") meta.push("Unbound");
      info.append(element("span", "exp-keymap-command-meta", meta.join(" · ")));
      if (entry.reason) {
        info.append(element("span", "exp-keymap-command-reason", entry.reason));
      }
      if (entry.warnings && entry.warnings.length > 0) {
        info.append(
          element(
            "span",
            "exp-keymap-command-warning",
            entry.warnings.map((warning) => warning.message).join(" ")
          )
        );
      }
      const actions = element("div", "exp-keymap-command-actions");
      const edit = element("button", "exp-btn exp-btn-ghost exp-btn-sm", "Edit");
      edit.type = "button";
      edit.id = `keymap-edit-${safeKeyId(entry.commandId)}`;
      edit.setAttribute("data-focus-key", `keymap-edit-${safeKeyId(entry.commandId)}`);
      edit.setAttribute("aria-label", `Edit shortcuts for ${entry.title}`);
      edit.addEventListener("click", (event) => {
        if (event && typeof event.stopPropagation === "function") event.stopPropagation();
        openKeymapBindingDialog(entry.commandId);
      });
      actions.append(edit);
      const command = registry.get(entry.commandId);
      const hasDefaults = Boolean(command && command.bindings && command.bindings.length > 0);
      if (entry.source === "custom" || commandNeedsReset(entry.commandId) || (entry.source === "none" && hasDefaults)) {
        const reset = element("button", "exp-btn exp-btn-ghost exp-btn-sm", "Reset");
        reset.type = "button";
        reset.setAttribute("data-focus-key", `keymap-reset-${safeKeyId(entry.commandId)}`);
        reset.setAttribute("aria-label", `Reset shortcuts for ${entry.title}`);
        reset.addEventListener("click", (event) => {
          if (event && typeof event.stopPropagation === "function") event.stopPropagation();
          keymap.resetCommand(entry.commandId);
          keymapApplySessionChange(
            `Restored default shortcuts for ${entry.title}.`,
            `keymap-edit-${safeKeyId(entry.commandId)}`
          );
        });
        actions.append(reset);
      }
      item.append(info, actions);
      list.append(item);
    });
    region.append(list);
    if (searchInput) {
      searchInput.setAttribute(
        "aria-activedescendant",
        entries.length > 0 ? `keymap-option-${activeIndex}` : ""
      );
    }
    return results;
  }

  function resolveKeymapConflict(conflictId, resolutionId) {
    const report = Modules.remap.diagnoseKeymap({ registry, keymap, platform });
    const conflict = report.conflicts.find((entry) => entry.id === conflictId);
    if (!conflict) {
      keymapApplySessionChange("That conflict is no longer present.", "keymap-search");
      return;
    }
    const result = Modules.remap.resolveConflict(keymap, conflict, resolutionId);
    if (!result.ok) {
      keymapApplySessionChange(result.message, "keymap-heading");
      return;
    }
    const message = result.changed
      ? `${result.message} Session changes are not saved to this device yet.`
      : result.message;
    keymapApplySessionChange(message, "keymap-search");
  }

  function buildKeymapRemapDialog() {
    const shell = keymapDialogShell("Keyboard shortcuts", 700);
    const { dialog } = shell;
    const ui = state.keymapUi;
    dialog.append(
      element("p", "exp-keymap-badge", "This device only · Not synced · Vault files unchanged")
    );
    const status = element("p", "exp-field-hint exp-keymap-status", keymapStatusText());
    status.id = "keymap-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.setAttribute("data-focus-key", "keymap-status");
    dialog.append(status);
    if (state.keymapPrefs.loadErrors.length > 0) {
      const errors = element("div", "exp-field-error");
      errors.setAttribute("role", "alert");
      for (const error of state.keymapPrefs.loadErrors) {
        errors.append(element("p", "", error.message));
      }
      dialog.append(errors);
    }
    const actions = element("div", "exp-keymap-actions exp-settings-actions");
    const singleLabel = element("label", "exp-keymap-check");
    singleLabel.setAttribute("for", "keymap-single-key");
    const single = element("input", "");
    single.type = "checkbox";
    single.id = "keymap-single-key";
    single.checked = keymap.isSingleKeyNavigationEnabled();
    single.setAttribute("data-focus-key", "keymap-single-key");
    single.addEventListener("change", () => {
      const enabled = Boolean(single.checked);
      keymap.setSingleKeyNavigation(enabled);
      keymapApplySessionChange(
        enabled
          ? "Single-key navigation on for this session; save to keep it on this device."
          : "Single-key navigation off for this session; only Mod chords and : remain; save to keep it on this device.",
        "keymap-single-key"
      );
    });
    singleLabel.append(single, element("span", "", "Single-key navigation"));
    actions.append(singleLabel);
    const addActionButton = (id, label, className, handler) => {
      const button = element("button", `exp-btn ${className} exp-btn-sm`, label);
      button.type = "button";
      button.id = id;
      button.setAttribute("data-focus-key", id);
      button.addEventListener("click", handler);
      actions.append(button);
      return button;
    };
    const saveButton = addActionButton("keymap-save", "Save to this device", "exp-btn-primary", () =>
      saveKeymapToDevice()
    );
    if (keymapCorrupt()) {
      saveButton.disabled = true;
      saveButton.setAttribute("disabled", "");
      saveButton.setAttribute("aria-disabled", "true");
      saveButton.setAttribute("title", "Saved shortcuts are invalid; Reset all clears the saved entry before saving.");
    }
    addActionButton("keymap-revert", "Revert to saved", "exp-btn-secondary", () =>
      revertKeymapToSaved()
    );
    addActionButton("keymap-export", "Export JSON", "exp-btn-secondary", () =>
      exportKeymapToFile()
    );
    addActionButton("keymap-import", "Import JSON…", "exp-btn-secondary", () =>
      openKeymapImportDialog()
    );
    addActionButton("keymap-reset-all", "Reset all…", "exp-btn-secondary", () =>
      openKeymapResetConfirm()
    );
    dialog.append(actions);
    dialog.append(
      element(
        "p",
        "exp-field-hint",
        "Session changes apply immediately. Save writes only to browser storage for this vault; :map and :unmap change the session only; Reset clears both saved and session maps. Layout: en-US."
      )
    );
    const searchRow = element("div", "exp-keymap-search-row");
    const searchField = element("div", "exp-field");
    const searchLabel = element("label", "exp-field-label", "Search commands or keys");
    searchLabel.setAttribute("for", "keymap-search");
    const searchInput = element("input", "exp-input");
    searchInput.id = "keymap-search";
    searchInput.type = "text";
    searchInput.value = ui.search || "";
    searchInput.maxLength = 120;
    searchInput.setAttribute("autocomplete", "off");
    searchInput.setAttribute("role", "combobox");
    searchInput.setAttribute("aria-expanded", "true");
    searchInput.setAttribute("aria-controls", "keymap-command-list");
    searchInput.setAttribute("aria-autocomplete", "list");
    searchInput.setAttribute("aria-activedescendant", "");
    searchInput.setAttribute("aria-label", "Search commands or keys");
    searchInput.setAttribute("data-focus-key", "keymap-search");
    const region = element("div", "exp-keymap-commands-region");
    region.id = "keymap-commands-region";
    searchInput.addEventListener("input", () => {
      ui.search = searchInput.value || "";
      ui.activeCommandId = null;
      populateKeymapCommandList(region, searchInput);
    });
    searchInput.addEventListener("keydown", (event) => {
      if (!event) return;
      if (keymapKeyEventComposing(event)) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      const key = event.key || "";
      if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Enter") return;
      const results = keymapSearchResults();
      const entries = results.entries;
      if (entries.length === 0) return;
      if (key === "ArrowDown" || key === "ArrowUp") {
        if (typeof event.preventDefault === "function") event.preventDefault();
        let index = entries.findIndex((entry) => entry.commandId === ui.activeCommandId);
        if (index < 0) index = 0;
        const next =
          key === "ArrowDown" ? Math.min(entries.length - 1, index + 1) : Math.max(0, index - 1);
        ui.activeCommandId = entries[next].commandId;
        populateKeymapCommandList(region, searchInput);
        return;
      }
      if (key === "Enter") {
        if (typeof event.preventDefault === "function") event.preventDefault();
        const active =
          entries.find((entry) => entry.commandId === ui.activeCommandId) || entries[0];
        openKeymapBindingDialog(active.commandId);
      }
    });
    searchField.append(searchLabel, searchInput);
    const contextField = element("div", "exp-field exp-keymap-context-field");
    const contextLabel = element("label", "exp-field-label", "Context");
    contextLabel.setAttribute("for", "keymap-context");
    const contextSelect = element("select", "exp-select");
    contextSelect.id = "keymap-context";
    contextSelect.setAttribute("aria-label", "Filter shortcuts by context");
    contextSelect.setAttribute("data-focus-key", "keymap-context");
    for (const preset of Modules.remap.CONTEXT_PRESETS) {
      const option = element("option", "", preset.label);
      option.value = preset.id;
      contextSelect.append(option);
    }
    contextSelect.value = ui.context;
    contextSelect.addEventListener("change", () => {
      ui.context = contextSelect.value || "all";
      ui.activeCommandId = null;
      renderKeymapModal("keymap-context");
      announce(`Showing ${Modules.remap.contextPreset(ui.context).label} shortcuts.`);
    });
    contextField.append(contextLabel, contextSelect);
    searchRow.append(searchField, contextField);
    dialog.append(searchRow);

    const diagnostics = Modules.remap.diagnoseKeymap({ registry, keymap, platform });
    const conflicts = Modules.remap.filterConflictsByContext(diagnostics.conflicts, ui.context);
    const conflictSection = element("section", "exp-keymap-conflicts");
    conflictSection.setAttribute("aria-label", "Binding conflict diagnostics");
    conflictSection.append(
      element(
        "h3",
        "exp-overline",
        conflicts.length === 0 ? "Conflict diagnostics" : `Conflict diagnostics · ${conflicts.length}`
      )
    );
    if (conflicts.length === 0) {
      conflictSection.append(
        element(
          "p",
          "exp-field-hint",
          `No binding conflicts in ${Modules.remap.contextPreset(ui.context).label.toLowerCase()}.`
        )
      );
    } else {
      conflicts.forEach((conflict, conflictIndex) => {
        const row = element("div", "exp-keymap-conflict");
        row.setAttribute("role", "group");
        row.setAttribute("data-conflict-id", conflict.id);
        row.setAttribute("data-severity", conflict.severity);
        row.setAttribute("aria-label", conflict.message);
        row.append(element("p", "exp-keymap-conflict-message", conflict.message));
        const resolutionRow = element("div", "exp-keymap-conflict-actions");
        (conflict.resolutions || []).forEach((resolution, resolutionIndex) => {
          const button = element("button", "exp-btn exp-btn-ghost exp-btn-sm", resolution.label);
          button.type = "button";
          button.setAttribute(
            "data-focus-key",
            `keymap-resolve-${conflictIndex}-${resolutionIndex}`
          );
          button.addEventListener("click", () =>
            resolveKeymapConflict(conflict.id, resolution.id)
          );
          resolutionRow.append(button);
        });
        row.append(resolutionRow);
        conflictSection.append(row);
      });
    }
    dialog.append(conflictSection);
    dialog.append(region);
    populateKeymapCommandList(region, searchInput);
    return shell;
  }

  function openKeymapDialog(options) {
    const config = options || {};
    if (!keymap || !Modules.remap || !engine || !modalRoot) return;
    if (activeKeymapDialog()) {
      renderKeymapModal("keymap-search");
      return;
    }
    ensureKeymapPreferences();
    state.keymapUi.notice = "";
    state.keymapUi.binding = null;
    state.keymapUi.confirmAction = null;
    state.keymapUi.importState = null;
    let returnTarget;
    if (engine.topLayer() && engine.topLayer().kind === "help") {
      returnTarget = {
        surface: "help",
        viewId: null,
        itemId: null,
        triggerId: "help-remap-open",
        fieldId: null,
        fallbackOrder: ["heading"],
      };
    } else if (config.triggerId) {
      returnTarget = {
        surface: state.route && state.route.kind === "settings" ? "settings" : "view",
        viewId: state.route ? state.route.viewId || state.route.name || null : null,
        itemId: null,
        triggerId: config.triggerId,
        fieldId: null,
        fallbackOrder: ["heading"],
      };
    } else {
      returnTarget = currentReturnTarget();
    }
    const layer = engine.openLayer({
      kind: "modal",
      scope: "modal",
      returnTarget,
      data: { modalKind: "keymap", view: "remap" },
    });
    const entry = {
      view: "remap",
      data: {},
      layerId: layer.id,
      returnTarget,
      focusKey: "keymap-search",
    };
    state.keymapDialogs = [entry];
    state.keymapDialog = entry;
    renderKeymapModal("keymap-search");
    syncBackgroundInert();
    announce("Shortcut editor opened. Device-local settings; vault files are not changed.");
  }

  function openKeymapDialogView(view, data, options) {
    const config = options || {};
    if (!engine || !modalRoot) return null;
    const parent = activeKeymapDialog();
    const returnTarget = config.returnTarget || {
      surface: parent ? "modal" : "view",
      viewId: parent ? null : state.route ? state.route.viewId || state.route.name : null,
      itemId: null,
      triggerId: config.triggerId || "keymap-dialog-title",
      fieldId: null,
      fallbackOrder: ["heading"],
    };
    const layer = engine.openLayer({
      kind: "modal",
      scope: "modal",
      returnTarget,
      data: { modalKind: "keymap", view },
    });
    const entry = {
      view,
      data: data || {},
      layerId: layer.id,
      returnTarget,
      focusKey: config.focusKey || "keymap-heading",
    };
    state.keymapDialogs.push(entry);
    state.keymapDialog = entry;
    renderKeymapModal(entry.focusKey);
    return entry;
  }

  function focusKeymapElement(key) {
    if (!modalRoot || !key) return null;
    const target =
      findElementByFocusKey(modalRoot, key) ||
      findElementById(modalRoot, key) ||
      findElementByFocusKey(modalRoot, "keymap-heading");
    if (target && typeof target.focus === "function") {
      target.focus();
      return target;
    }
    return null;
  }

  function renderKeymapModal(focusHint) {
    if (!modalRoot || !Modules.remap) return null;
    const entry = activeKeymapDialog();
    if (!entry) return null;
    const previous = doc.activeElement;
    const previousKey =
      focusHint ||
      (previous && typeof previous.getAttribute === "function"
        ? previous.getAttribute("data-focus-key")
        : null) ||
      entry.focusKey ||
      "keymap-heading";
    const previousSelectionStart =
      previous && typeof previous.selectionStart === "number" ? previous.selectionStart : null;
    const previousSelectionEnd =
      previous && typeof previous.selectionEnd === "number" ? previous.selectionEnd : null;
    modalRoot.replaceChildren();
    const builders = {
      remap: buildKeymapRemapDialog,
      binding: buildKeymapBindingDialog,
      confirm: buildKeymapConfirmDialog,
      import: buildKeymapImportDialog,
      "import-preview": buildKeymapImportPreviewDialog,
    };
    const built = (builders[entry.view] || buildKeymapRemapDialog)(entry);
    modalRoot.append(built.layer);
    syncBackgroundInert();
    const target =
      focusKeymapElement(previousKey) ||
      (doc.activeElement && nodeContains(modalRoot, doc.activeElement) ? doc.activeElement : null) ||
      focusKeymapElement(entry.focusKey) ||
      focusKeymapElement("keymap-heading");
    if (
      target &&
      target.tagName === "INPUT" &&
      typeof target.setSelectionRange === "function" &&
      previousSelectionStart !== null
    ) {
      const length = String(target.value || "").length;
      const start = Math.min(Math.max(0, previousSelectionStart), length);
      const end = Math.min(
        Math.max(start, previousSelectionEnd === null ? start : previousSelectionEnd),
        length
      );
      target.setSelectionRange(start, end);
    }
    return built;
  }

  function closeKeymapDialog(options) {
    const config = options || {};
    let entry = activeKeymapDialog();
    if (config.layerId !== undefined && config.layerId !== null) {
      const found = state.keymapDialogs.find((item) => item.layerId === config.layerId);
      if (found) entry = found;
    }
    if (!entry) return null;
    state.keymapDialogs = state.keymapDialogs.filter((item) => item !== entry);
    if (entry.view === "confirm") state.keymapUi.confirmAction = null;
    if (entry.view === "binding") state.keymapUi.binding = null;
    if (entry.view === "import") state.keymapUi.importState = null;
    state.keymapDialog = activeKeymapDialog();
    if (state.keymapDialog) {
      renderKeymapModal();
    } else if (modalRoot) {
      modalRoot.replaceChildren();
      syncBackgroundInert();
    }
    if (config.closeLayer && engine) {
      const top = engine.topLayer();
      if (
        top &&
        top.kind === "modal" &&
        top.data &&
        top.data.modalKind === "keymap" &&
        top.id === entry.layerId
      ) {
        engine.closeLayer({ restoreFocus: config.restoreFocus !== false });
      }
    }
    return entry;
  }

  function closeKeymapNestedToRoot(options) {
    const config = options || {};
    while (state.keymapDialogs.length > 1) {
      const entry = state.keymapDialogs[state.keymapDialogs.length - 1];
      state.keymapDialogs.pop();
      if (entry.view === "confirm") state.keymapUi.confirmAction = null;
      if (entry.view === "binding") state.keymapUi.binding = null;
      if (entry.view === "import") state.keymapUi.importState = null;
      if (engine) {
        const top = engine.topLayer();
        if (
          top &&
          top.kind === "modal" &&
          top.data &&
          top.data.modalKind === "keymap" &&
          top.id === entry.layerId
        ) {
          engine.closeLayer({ restoreFocus: false });
        }
      }
    }
    state.keymapDialog = activeKeymapDialog();
    if (state.keymapDialog) {
      renderKeymapModal(config.focusKey || state.keymapDialog.focusKey || "keymap-heading");
    } else if (modalRoot) {
      modalRoot.replaceChildren();
      syncBackgroundInert();
    }
  }

  function closeKeymapDialogsToView(view, options) {
    const config = options || {};
    while (state.keymapDialogs.length > 0 && activeKeymapDialog().view !== view) {
      const entry = state.keymapDialogs[state.keymapDialogs.length - 1];
      state.keymapDialogs.pop();
      if (entry.view === "confirm") state.keymapUi.confirmAction = null;
      if (entry.view === "import") state.keymapUi.importState = null;
      if (engine) {
        const top = engine.topLayer();
        if (
          top &&
          top.kind === "modal" &&
          top.data &&
          top.data.modalKind === "keymap" &&
          top.id === entry.layerId
        ) {
          engine.closeLayer({ restoreFocus: false });
        }
      }
    }
    state.keymapDialog = activeKeymapDialog();
    if (state.keymapDialog) renderKeymapModal(config.focusKey || null);
    else if (modalRoot) {
      modalRoot.replaceChildren();
      syncBackgroundInert();
    }
  }

  function keymapApplySessionChange(message, focusKey) {
    state.keymapUi.notice = message || "";
    if (message) announce(message);
    if (activeKeymapDialog()) {
      renderKeymapModal(focusKey || null);
    } else {
      syncBackgroundInert();
    }
  }

  function openKeymapBindingDialog(commandId) {
    const command = registry ? registry.get(commandId) : null;
    if (!command) return;
    if (command.fixed) {
      announce(`${command.title} uses fixed layer keys and cannot be remapped.`);
      return;
    }
    state.keymapUi.binding = {
      commandId,
      chord: "",
      scope: (command.bindings[0] && command.bindings[0].scope) || "global",
      error: "",
      errorList: [],
      pending: null,
    };
    openKeymapDialogView(
      "binding",
      { commandId },
      {
        triggerId: `keymap-edit-${safeKeyId(commandId)}`,
        focusKey: "binding-chord",
      }
    );
    announce(`Editing shortcuts for ${command.title}.`);
  }

  function removeKeymapBindingEntry(binding) {
    if (!binding) return { ok: false };
    if (binding.source === "custom") {
      return keymap.removeCustomBinding(binding.commandId, binding.chord, {
        scope: binding.scope,
      });
    }
    return keymap.unmapChord(binding.chord, { scope: binding.scope });
  }

  function buildKeymapBindingDialog(entry) {
    const commandId = entry.data.commandId;
    const command = registry.get(commandId);
    const bindingState = state.keymapUi.binding;
    const shell = keymapDialogShell(`Shortcut for ${command ? command.title : commandId}`, 560);
    const { dialog } = shell;
    if (!bindingState) {
      dialog.append(element("p", "exp-field-hint", "No command is selected."));
      return shell;
    }
    dialog.append(
      element(
        "p",
        "exp-field-hint",
        `${command ? command.section : "Command"} · ${commandId}`
      )
    );
    const current = keymap.bindingsForCommand(commandId);
    const currentSection = element("section", "exp-keymap-current");
    currentSection.append(element("h3", "exp-overline", "Current bindings"));
    if (current.length === 0) {
      currentSection.append(element("p", "exp-field-hint", "No shortcuts are bound to this command."));
    } else {
      const list = element("ul", "exp-keymap-binding-list");
      current.forEach((binding, index) => {
        const row = element("li", "exp-keymap-binding-row");
        const formatted = Modules.keys.formatChord(binding.chord, platform);
        const parts = [formatted, Modules.remap.scopeLabel(binding.scope)];
        if (binding.mode) parts.push(binding.mode);
        if (!binding.functional) parts.push("non-functional");
        parts.push(binding.source);
        const info = element("div", "exp-keymap-command-info");
        info.append(element("span", "exp-keymap-command-title", parts.join(" · ")));
        if (binding.warnings && binding.warnings.length > 0) {
          info.append(
            element(
              "span",
              "exp-keymap-command-warning",
              binding.warnings.map((warning) => warning.message).join(" ")
            )
          );
        }
        const remove = element("button", "exp-btn exp-btn-ghost exp-btn-sm", "Remove");
        remove.type = "button";
        remove.setAttribute("data-focus-key", `keymap-binding-remove-${index}`);
        remove.setAttribute("aria-label", `Remove ${formatted} from ${command ? command.title : commandId}`);
        remove.addEventListener("click", () => {
          const result = removeKeymapBindingEntry(binding);
          if (!result.ok) {
            keymapApplySessionChange(
              result.errors && result.errors[0]
                ? result.errors[0].message
                : "The binding could not be removed.",
              "binding-chord"
            );
            return;
          }
          keymapApplySessionChange(
            `Removed ${formatted} from ${Modules.remap.scopeLabel(binding.scope)} for this session.`,
            "binding-chord"
          );
        });
        row.append(info, remove);
        list.append(row);
      });
      currentSection.append(list);
    }
    dialog.append(currentSection);

    const form = element("div", "exp-keymap-binding-form");
    const chordField = element("div", "exp-field");
    const chordLabel = element("label", "exp-field-label", "Shortcut chord");
    chordLabel.setAttribute("for", "keymap-binding-chord");
    const chordInput = element("input", "exp-input");
    chordInput.id = "keymap-binding-chord";
    chordInput.type = "text";
    chordInput.value = bindingState.chord || "";
    chordInput.maxLength = 64;
    chordInput.setAttribute("autocomplete", "off");
    chordInput.setAttribute("spellcheck", "false");
    chordInput.setAttribute("aria-describedby", "keymap-binding-hint keymap-binding-error");
    chordInput.setAttribute("data-focus-key", "binding-chord");
    chordInput.addEventListener("input", () => {
      bindingState.chord = chordInput.value || "";
    });
    chordField.append(chordLabel, chordInput);
    const scopeField = element("div", "exp-field exp-keymap-scope-field");
    const scopeLabel = element("label", "exp-field-label", "Scope");
    scopeLabel.setAttribute("for", "keymap-binding-scope");
    const scopeSelect = element("select", "exp-select");
    scopeSelect.id = "keymap-binding-scope";
    scopeSelect.setAttribute("data-focus-key", "binding-scope");
    for (const scope of keymapScopeOptionOrder()) {
      const option = element("option", "", Modules.remap.scopeLabel(scope));
      option.value = scope;
      scopeSelect.append(option);
    }
    scopeSelect.value = bindingState.scope || "global";
    scopeSelect.addEventListener("change", () => {
      bindingState.scope = scopeSelect.value || "global";
    });
    scopeField.append(scopeLabel, scopeSelect);
    form.append(chordField, scopeField);
    dialog.append(form);
    dialog.append(
      element(
        "p",
        "exp-field-hint",
        "Chords use US English key positions. Type Mod+Shift+G for modifier chords or g i for sequences (up to three keys). Shortcuts never fire in text inputs or during IME composition. Changes apply to this session until saved to this device."
      )
    );
    const hintId = element("span", "exp-visually-hidden", "");
    hintId.id = "keymap-binding-hint";
    hintId.textContent =
      "Chords use US English key positions; up to three keys. Shortcuts never fire in text inputs or during IME composition.";
    dialog.append(hintId);
    const errorBox = element("div", "exp-field-error");
    errorBox.id = "keymap-binding-error";
    errorBox.setAttribute("role", "alert");
    if (bindingState.errorList && bindingState.errorList.length > 0) {
      for (const error of bindingState.errorList) {
        errorBox.append(element("p", "", error.message));
        if (error.existing && error.existing.chord && error.existing.scope) {
          const existing = keymap
            .effective()
            .find(
              (item) =>
                item.commandId === error.existing.commandId &&
                item.chord === error.existing.chord &&
                item.scope === error.existing.scope
            );
          if (existing && !existing.fixed) {
            const resolve = element(
              "button",
              "exp-btn exp-btn-secondary exp-btn-sm",
              `Remove conflicting binding from ${keymapCommandTitle(existing.commandId)}`
            );
            resolve.type = "button";
            resolve.setAttribute("data-focus-key", "binding-conflict-resolve");
            resolve.addEventListener("click", () => {
              const removed = removeKeymapBindingEntry(existing);
              if (!removed.ok) {
                keymapApplySessionChange(
                  removed.errors && removed.errors[0]
                    ? removed.errors[0].message
                    : "The conflicting binding could not be removed.",
                  "binding-chord"
                );
                return;
              }
              bindingState.error = "";
              bindingState.errorList = [];
              keymapApplySessionChange(
                `Removed conflicting ${Modules.keys.formatChord(existing.chord, platform)} binding for this session.`,
                "binding-chord"
              );
            });
            errorBox.append(resolve);
          }
        }
      }
    } else {
      errorBox.hidden = true;
    }
    dialog.append(errorBox);
    const buttons = element("div", "exp-form-actions exp-keymap-dialog-actions");
    const save = element("button", "exp-btn exp-btn-primary exp-btn-sm", "Save binding");
    save.type = "button";
    save.id = "keymap-binding-save";
    save.setAttribute("data-focus-key", "keymap-binding-save");
    save.addEventListener("click", () => submitKeymapBinding());
    const back = element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Back");
    back.type = "button";
    back.id = "keymap-binding-back";
    back.setAttribute("data-focus-key", "keymap-binding-back");
    back.addEventListener("click", invokeKeymapPointerCancel);
    buttons.append(back);
    if (commandNeedsReset(commandId)) {
      const resetDefaults = element(
        "button",
        "exp-btn exp-btn-secondary exp-btn-sm",
        "Reset to defaults"
      );
      resetDefaults.type = "button";
      resetDefaults.id = "keymap-binding-reset";
      resetDefaults.setAttribute("data-focus-key", "keymap-binding-reset");
      resetDefaults.addEventListener("click", () => {
        keymap.resetCommand(commandId);
        bindingState.error = "";
        bindingState.errorList = [];
        bindingState.pending = null;
        keymapApplySessionChange(
          `Restored default shortcuts for ${command ? command.title : commandId}.`,
          "keymap-binding-reset"
        );
      });
      buttons.append(resetDefaults);
    }
    buttons.append(save);
    dialog.append(buttons);
    return shell;
  }

  function submitKeymapBinding() {
    const bindingState = state.keymapUi.binding;
    if (!bindingState) return;
    const command = registry.get(bindingState.commandId);
    if (!command) return;
    const chord = String(bindingState.chord || "").trim();
    const scope = bindingState.scope || "global";
    if (!chord) {
      bindingState.error = "Enter a shortcut chord such as Mod+Shift+G.";
      bindingState.errorList = [{ code: "invalid-chord", message: bindingState.error }];
      announce(bindingState.error);
      renderKeymapModal("binding-chord");
      return;
    }
    const result = keymap.addBinding(bindingState.commandId, chord, { scope });
    if (!result.ok) {
      if (result.requiresConfirmation) {
        bindingState.pending = {
          commandId: bindingState.commandId,
          chord,
          scope,
          shadowed: result.shadowed || [],
          message: result.errors[0] ? result.errors[0].message : "This shortcut shadows an outer scope binding.",
        };
        openKeymapConfirmDialog({
          title: "Shadow existing shortcut?",
          message: bindingState.pending.message,
          detailLines: (result.shadowed || []).map(
            (shadow) =>
              `${Modules.keys.formatChord(shadow.chord, platform)} is bound to ${keymapCommandTitle(shadow.commandId)} in ${Modules.remap.scopeLabel(shadow.scope)}.`
          ),
          confirmLabel: "Map anyway",
          cancelLabel: "Cancel",
          destructive: false,
          onConfirm: confirmPendingKeymapBinding,
          triggerId: "keymap-binding-save",
        });
        return;
      }
      bindingState.errorList = result.errors || [];
      bindingState.error = bindingState.errorList[0]
        ? bindingState.errorList[0].message
        : "The binding was rejected.";
      announce(bindingState.error);
      renderKeymapModal("binding-chord");
      return;
    }
    bindingState.pending = null;
    bindingState.error = "";
    bindingState.errorList = [];
    const warnings = result.warnings || [];
    const formatted = Modules.keys.formatChord(chord, platform);
    const message = warnings.length > 0
      ? `Saved ${formatted} for ${command.title} for this session. ${warnings.map((warning) => warning.message).join(" ")}`
      : `Saved ${formatted} for ${command.title} for this session.`;
    state.keymapUi.notice = message;
    announce(message);
    closeKeymapNestedToRoot({ focusKey: "keymap-search" });
  }

  function confirmPendingKeymapBinding() {
    const bindingState = state.keymapUi.binding;
    if (!bindingState || !bindingState.pending) {
      invokeKeymapPointerCancel();
      return;
    }
    const pending = bindingState.pending;
    const result = keymap.addBinding(pending.commandId, pending.chord, {
      scope: pending.scope,
      confirmShadow: true,
    });
    if (!result.ok) {
      bindingState.pending = null;
      bindingState.errorList = result.errors || [];
      bindingState.error = bindingState.errorList[0]
        ? bindingState.errorList[0].message
        : "The binding was rejected.";
      state.keymapUi.confirmAction = null;
      closeKeymapDialog({ closeLayer: true, restoreFocus: false });
      announce(bindingState.error);
      renderKeymapModal("binding-chord");
      return;
    }
    bindingState.pending = null;
    const command = registry.get(pending.commandId);
    const warnings = result.warnings || [];
    const formatted = Modules.keys.formatChord(pending.chord, platform);
    const message = warnings.length > 0
      ? `Saved ${formatted} for ${command ? command.title : pending.commandId} for this session. ${warnings.map((warning) => warning.message).join(" ")}`
      : `Saved ${formatted} for ${command ? command.title : pending.commandId} for this session.`;
    state.keymapUi.notice = message;
    announce(message);
    closeKeymapNestedToRoot({ focusKey: "keymap-search" });
  }

  function buildKeymapConfirmDialog(entry) {
    const data = entry.data || {};
    const shell = keymapDialogShell(data.title || "Confirm", 400);
    const { dialog } = shell;
    dialog.append(element("p", "exp-keymap-confirm-message", data.message || ""));
    if (Array.isArray(data.detailLines) && data.detailLines.length > 0) {
      const list = element("ul", "exp-keymap-confirm-details");
      for (const line of data.detailLines) {
        list.append(element("li", "", line));
      }
      dialog.append(list);
    }
    const buttons = element("div", "exp-form-actions exp-keymap-dialog-actions");
    const cancel = element("button", "exp-btn exp-btn-secondary exp-btn-sm", data.cancelLabel || "Cancel");
    cancel.type = "button";
    cancel.id = "keymap-confirm-cancel";
    cancel.setAttribute("data-focus-key", "keymap-confirm-cancel");
    cancel.addEventListener("click", invokeKeymapPointerCancel);
    const accept = element(
      "button",
      `exp-btn ${data.destructive ? "exp-btn-danger" : "exp-btn-primary"} exp-btn-sm`,
      data.confirmLabel || "Confirm"
    );
    accept.type = "button";
    accept.id = "keymap-confirm-accept";
    accept.setAttribute("data-focus-key", "keymap-confirm-accept");
    accept.addEventListener("click", () => {
      const action = state.keymapUi.confirmAction;
      state.keymapUi.confirmAction = null;
      if (action) action();
      else invokeKeymapPointerCancel();
    });
    buttons.append(cancel, accept);
    dialog.append(buttons);
    return shell;
  }

  function openKeymapConfirmDialog(options) {
    const config = options || {};
    state.keymapUi.confirmAction = config.onConfirm || null;
    openKeymapDialogView(
      "confirm",
      {
        title: config.title,
        message: config.message,
        detailLines: config.detailLines || [],
        confirmLabel: config.confirmLabel,
        cancelLabel: config.cancelLabel,
        destructive: Boolean(config.destructive),
      },
      {
        triggerId: config.triggerId || "keymap-dialog-title",
        focusKey: "keymap-confirm-cancel",
      }
    );
    announce(`${config.title || "Confirmation"} dialog opened.`);
  }

  function openKeymapResetConfirm() {
    openKeymapConfirmDialog({
      title: "Reset all keyboard shortcuts?",
      message:
        "This restores every default binding, resets single-key navigation to on, and removes the saved keymap for this vault on this device. Vault files are never changed.",
      confirmLabel: "Reset all",
      cancelLabel: "Cancel",
      destructive: true,
      onConfirm: () => {
        keymap.resetAll();
        const cleared = Modules.remap.clearPersistedKeymap({
          storage: storage(),
          vault: vaultIdentity(),
        });
        const prefs = state.keymapPrefs;
        state.keymapUi.binding = null;
        prefs.baseline = keymap.exportDocument();
        if (!cleared.ok) {
          const message = `Reset keyboard shortcuts to defaults for this session, but the saved map could not be removed: ${cleared.error}`;
          prefs.storageWarning = { code: "reset-remove-failed", message };
          state.keymapUi.notice = message;
          announce(message);
          closeKeymapNestedToRoot({ focusKey: "keymap-reset-all" });
          return;
        }
        prefs.persisted = false;
        prefs.loaded = false;
        prefs.migrated = false;
        prefs.migratedFrom = null;
        prefs.savedDocument = null;
        prefs.loadErrors = [];
        prefs.storageWarning = null;
        const message =
          cleared.cleared.length > 0
            ? "Reset all keyboard shortcuts to defaults and removed the saved map for this vault on this device. Vault files unchanged."
            : "Reset all keyboard shortcuts to defaults; no saved map was present on this device. Vault files unchanged.";
        state.keymapUi.notice = message;
        announce(message);
        closeKeymapNestedToRoot({ focusKey: "keymap-search" });
      },
      triggerId: "keymap-reset-all",
    });
  }

  function saveKeymapToDevice() {
    ensureKeymapPreferences();
    if (keymapCorrupt()) {
      const message =
        "Saved shortcuts on this device are invalid. Reset all clears the saved entry before saving.";
      state.keymapUi.notice = message;
      announce(message);
      renderKeymapModal("keymap-reset-all");
      return;
    }
    const result = Modules.remap.savePersistedKeymap({
      keymap,
      storage: storage(),
      vault: vaultIdentity(),
    });
    if (!result.ok) {
      const message = `Could not save shortcuts: ${result.error}`;
      state.keymapUi.notice = message;
      announce(message);
      renderKeymapModal("keymap-save");
      return;
    }
    const prefs = state.keymapPrefs;
    prefs.persisted = true;
    prefs.loaded = true;
    prefs.migrated = false;
    prefs.migratedFrom = null;
    prefs.loadErrors = [];
    prefs.storageWarning = null;
    prefs.baseline = keymap.exportDocument();
    prefs.savedDocument = keymap.exportDocument();
    const message = "Saved keyboard shortcuts on this device for this vault. Not synced; vault files unchanged.";
    state.keymapUi.notice = message;
    announce(message);
    renderKeymapModal("keymap-save");
  }

  function revertKeymapToSaved() {
    ensureKeymapPreferences();
    const prefs = state.keymapPrefs;
    const stored = readPersistedKeymapDocument();
    state.keymapUi.binding = null;
    if (stored.unavailable) {
      const message = `Could not read saved shortcuts: ${stored.error || "device storage is unavailable"}. Session shortcuts and saved state were kept.`;
      prefs.storageWarning = { code: "storage-read-failed", message };
      state.keymapUi.notice = message;
      announce(message);
      renderKeymapModal("keymap-revert");
      return;
    }
    if (!stored.ok) {
      keymap.resetAll();
      prefs.baseline = keymap.exportDocument();
      prefs.loadErrors = stored.errors || [];
      prefs.loaded = false;
      prefs.persisted = false;
      prefs.migrated = false;
      prefs.migratedFrom = null;
      prefs.savedDocument = null;
      prefs.storageWarning = null;
      const first = prefs.loadErrors[0];
      const message = `Saved shortcuts on this device could not be read (${first ? first.message : "invalid keymap"}); restored default shortcuts for this session. Reset all clears the saved entry.`;
      state.keymapUi.notice = message;
      announce(message);
      renderKeymapModal("keymap-revert");
      return;
    }
    if (stored.absent) {
      keymap.resetAll();
      prefs.persisted = false;
      prefs.loaded = false;
      prefs.migrated = false;
      prefs.migratedFrom = null;
      prefs.savedDocument = null;
      prefs.loadErrors = [];
      prefs.storageWarning = null;
      prefs.baseline = keymap.exportDocument();
      const message = "Reverted to default shortcuts; no shortcut map is saved on this device.";
      state.keymapUi.notice = message;
      announce(message);
      renderKeymapModal("keymap-revert");
      return;
    }
    const result = keymap.importDocument(stored.document, { fileName: stored.key });
    if (!result.ok) {
      const first = result.errors && result.errors[0];
      const message = `Could not restore saved shortcuts${first ? `: ${first.message}` : "."}`;
      state.keymapUi.notice = message;
      announce(message);
      renderKeymapModal("keymap-revert");
      return;
    }
    prefs.loadErrors = [];
    prefs.storageWarning = null;
    prefs.migrated = false;
    prefs.migratedFrom = null;
    prefs.loaded = true;
    prefs.persisted = true;
    prefs.baseline = keymap.exportDocument();
    prefs.savedDocument = keymap.exportDocument();
    const message = "Reverted to the shortcut map saved on this device.";
    state.keymapUi.notice = message;
    announce(message);
    renderKeymapModal("keymap-revert");
  }

  function exportKeymapToFile() {
    const text = Modules.remap.exportKeymapText(keymap);
    const payload = {
      filename: Modules.remap.EXPORT_FILENAME,
      mimeType: "application/json",
      text,
    };
    let started = false;
    try {
      started = Boolean(downloadExport(payload));
    } catch (error) {
      started = false;
    }
    if (!started) {
      const message = "Could not start the shortcut export download.";
      state.keymapUi.notice = message;
      announce(message);
      renderKeymapModal("keymap-export");
      return;
    }
    const message = `Exported keyboard shortcuts as ${Modules.remap.EXPORT_FILENAME}. Device-local preferences only; vault files unchanged.`;
    state.keymapUi.notice = message;
    announce(message);
    renderKeymapModal("keymap-export");
  }

  function openKeymapImportDialog() {
    state.keymapUi.importState = {
      text: "",
      fileName: "keymap.json",
      errorList: [],
      preview: null,
    };
    openKeymapDialogView(
      "import",
      {},
      { triggerId: "keymap-import", focusKey: "keymap-import-text" }
    );
    announce("Import keyboard map dialog opened. Nothing changes until you preview and apply.");
  }

  function buildKeymapImportDialog(entry) {
    const importState = state.keymapUi.importState;
    const shell = keymapDialogShell("Import keyboard map", 560);
    const { dialog } = shell;
    if (!importState) {
      dialog.append(element("p", "exp-field-hint", "No import is in progress."));
      return shell;
    }
    dialog.append(
      element(
        "p",
        "exp-field-hint",
        "Paste keymap JSON or choose a JSON file exported from this app. Schema, layout tag, conflicts and reserved chords are validated before you review the preview; nothing changes until Apply to session."
      )
    );
    const textField = element("div", "exp-field");
    const textLabel = element("label", "exp-field-label", "Keymap JSON");
    textLabel.setAttribute("for", "keymap-import-text");
    const textArea = element("textarea", "exp-textarea");
    textArea.id = "keymap-import-text";
    textArea.rows = 8;
    textArea.value = importState.text || "";
    textArea.setAttribute("autocomplete", "off");
    textArea.setAttribute("spellcheck", "false");
    textArea.setAttribute("data-focus-key", "keymap-import-text");
    textArea.addEventListener("input", () => {
      importState.text = textArea.value || "";
    });
    textField.append(textLabel, textArea);
    dialog.append(textField);
    const fileField = element("div", "exp-field");
    const fileLabel = element("label", "exp-field-label", "Or choose a JSON file");
    fileLabel.setAttribute("for", "keymap-import-file");
    const fileInput = element("input", "exp-input");
    fileInput.id = "keymap-import-file";
    fileInput.type = "file";
    fileInput.accept = ".json,application/json";
    fileInput.setAttribute("data-focus-key", "keymap-import-file");
    fileInput.addEventListener("change", () => {
      const files = fileInput.files;
      const file = files && files[0] ? files[0] : null;
      if (!file) return;
      importState.fileName = file.name || "keymap.json";
      if (typeof file.text === "function") {
        file
          .text()
          .then((text) => {
            importState.text = String(text || "");
            if (textArea) textArea.value = importState.text;
            announce(`Loaded ${importState.fileName} for validation.`);
          })
          .catch(() => {
            importState.errorList = [
              {
                context: importState.fileName,
                code: "read-failed",
                message: `Could not read ${importState.fileName}.`,
              },
            ];
            renderKeymapModal("keymap-import-file");
          });
      }
    });
    fileField.append(fileLabel, fileInput);
    dialog.append(fileField);
    const errorBox = element("div", "exp-field-error exp-keymap-import-errors");
    errorBox.setAttribute("role", "alert");
    if (importState.errorList && importState.errorList.length > 0) {
      for (const error of importState.errorList) {
        errorBox.append(element("p", "", error.message));
      }
    } else {
      errorBox.hidden = true;
    }
    dialog.append(errorBox);
    const buttons = element("div", "exp-form-actions exp-keymap-dialog-actions");
    const cancel = element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Cancel");
    cancel.type = "button";
    cancel.id = "keymap-import-cancel";
    cancel.setAttribute("data-focus-key", "keymap-import-cancel");
    cancel.addEventListener("click", invokeKeymapPointerCancel);
    const preview = element("button", "exp-btn exp-btn-primary exp-btn-sm", "Preview import");
    preview.type = "button";
    preview.id = "keymap-import-preview";
    preview.setAttribute("data-focus-key", "keymap-import-preview");
    preview.addEventListener("click", previewKeymapImport);
    buttons.append(cancel, preview);
    dialog.append(buttons);
    return shell;
  }

  function previewKeymapImport() {
    const importState = state.keymapUi.importState;
    if (!importState) return;
    const fileName = importState.fileName || "keymap.json";
    const text = importState.text || "";
    if (!text.trim()) {
      importState.errorList = [
        {
          context: fileName,
          code: "empty",
          message: "Paste keymap JSON or choose a file before previewing.",
        },
      ];
      announce("Enter keymap JSON before previewing the import.");
      renderKeymapModal("keymap-import-text");
      return;
    }
    const result = Modules.remap.previewImport({ keymap, input: text, fileName });
    if (!result.ok) {
      importState.errorList = result.errors || [];
      announce(
        importState.errorList[0]
          ? importState.errorList[0].message
          : "The keymap file is invalid."
      );
      renderKeymapModal("keymap-import-text");
      return;
    }
    importState.errorList = [];
    importState.preview = result;
    openKeymapDialogView(
      "import-preview",
      { fileName, result },
      { triggerId: "keymap-import-preview", focusKey: "keymap-heading" }
    );
    announce(
      `Import preview: ${result.summary.customCount} custom ${result.summary.customCount === 1 ? "binding" : "bindings"}, ${result.summary.unmappedCount} unmapped defaults. Review and apply to the session.`
    );
  }

  function buildKeymapImportPreviewDialog(entry) {
    const data = entry.data || {};
    const result = data.result || { summary: {} };
    const summary = result.summary || {};
    const shell = keymapDialogShell("Import preview", 560);
    const { dialog } = shell;
    dialog.append(element("p", "exp-field-hint", `File: ${data.fileName || "keymap.json"} · Layout: ${summary.layoutTag || "unknown"}`));
    const facts = element("ul", "exp-keymap-preview-facts");
    facts.append(
      element(
        "li",
        "",
        `Custom bindings: ${summary.customCount || 0}`
      ),
      element("li", "", `Unmapped defaults: ${summary.unmappedCount || 0}`),
      element(
        "li",
        "",
        `Single-key navigation: ${summary.singleKeyNavigation === false ? "Off" : "On"}`
      )
    );
    dialog.append(facts);
    if (Array.isArray(summary.custom) && summary.custom.length > 0) {
      const list = element("ul", "exp-keymap-preview-bindings");
      for (const item of summary.custom) {
        const formatted = item.chord
          ? Modules.keys.formatChord(item.chord, platform)
          : "";
        list.append(
          element(
            "li",
            "",
            `${formatted} → ${keymapCommandTitle(item.commandId)} · ${Modules.remap.scopeLabel(item.scope)}${item.functional === false ? " · non-functional" : ""}`
          )
        );
      }
      dialog.append(list);
    }
    if (Array.isArray(result.warnings) && result.warnings.length > 0) {
      const warnings = element("div", "exp-keymap-preview-warnings");
      warnings.setAttribute("role", "status");
      warnings.append(element("h3", "exp-overline", "Warnings"));
      for (const warning of result.warnings) {
        warnings.append(element("p", "exp-field-hint", warning.message));
      }
      dialog.append(warnings);
    }
    dialog.append(
      element(
        "p",
        "exp-field-hint",
        "Applying replaces the live session map. It does not write to the vault; choose Save to this device afterwards to persist it."
      )
    );
    const buttons = element("div", "exp-form-actions exp-keymap-dialog-actions");
    const cancel = element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Cancel");
    cancel.type = "button";
    cancel.id = "keymap-preview-cancel";
    cancel.setAttribute("data-focus-key", "keymap-preview-cancel");
    cancel.addEventListener("click", invokeKeymapPointerCancel);
    const apply = element("button", "exp-btn exp-btn-primary exp-btn-sm", "Apply to session");
    apply.type = "button";
    apply.id = "keymap-import-apply";
    apply.setAttribute("data-focus-key", "keymap-import-apply");
    apply.addEventListener("click", applyKeymapImport);
    buttons.append(cancel, apply);
    dialog.append(buttons);
    return shell;
  }

  function applyKeymapImport() {
    const importState = state.keymapUi.importState;
    if (!importState) return;
    const fileName = importState.fileName || "keymap.json";
    const result = Modules.remap.applyImport({
      keymap,
      input: importState.text || "",
      fileName,
    });
    if (!result.ok) {
      importState.errorList = result.errors || [];
      importState.preview = null;
      state.keymapUi.notice = importState.errorList[0]
        ? importState.errorList[0].message
        : "The import was rejected.";
      announce(state.keymapUi.notice);
      closeKeymapDialogsToView("import", { focusKey: "keymap-import-text" });
      return;
    }
    const message = `Imported ${result.summary.customCount} custom ${result.summary.customCount === 1 ? "binding" : "bindings"} into this session. Choose Save to this device to keep them.`;
    state.keymapUi.importState = null;
    state.keymapUi.binding = null;
    state.keymapUi.notice = message;
    announce(message);
    closeKeymapNestedToRoot({ focusKey: "keymap-search" });
  }

  function updateVaultFileRevisions(files) {
    if (!Array.isArray(files)) return;
    const next = { ...(state.vaultFileRevisions || {}) };
    for (const file of files) {
      if (!file || typeof file.path !== "string" || !file.path) continue;
      if (file.revision !== undefined && file.revision !== null && String(file.revision)) {
        next[file.path] = String(file.revision);
      }
    }
    state.vaultFileRevisions = next;
  }

  function mergeCaptureFiles(files, nodes) {
    if (!Modules.composer) return;
    const current = Array.isArray(state.captureFiles) ? state.captureFiles : [];
    const byPath = new Map(current.map((entry) => [entry.path, entry]));
    for (const file of Array.isArray(files) ? files : []) {
      if (!file || typeof file.path !== "string" || !file.path) continue;
      const existing = byPath.get(file.path);
      const metadata = Modules.composer.fileMetadata(file, nodes);
      if (existing) {
        if (metadata.revision) existing.revision = metadata.revision;
        if (existing.capture_state === undefined || existing.capture_state === null) {
          existing.capture_state = metadata.capture_state;
        }
        if (!Array.isArray(existing.active_states) || existing.active_states.length === 0) {
          existing.active_states = metadata.active_states;
        }
      } else {
        byPath.set(file.path, metadata);
      }
    }
    if (Array.isArray(nodes)) {
      for (const node of nodes) {
        if (!node || typeof node.path !== "string" || !node.path) continue;
        if (byPath.has(node.path)) continue;
        byPath.set(node.path, Modules.composer.fileMetadata({ path: node.path }, nodes));
      }
    }
    state.captureFiles = Array.from(byPath.values()).sort((left, right) =>
      left.path.localeCompare(right.path)
    );
  }

  function composerFileFor(path) {
    if (!path) return null;
    const entries = Array.isArray(state.captureFiles) ? state.captureFiles : [];
    const found = entries.find((entry) => entry.path === path);
    if (found) return found;
    if (!isPaged() && state.snapshot && Array.isArray(state.snapshot.files)) {
      const file = state.snapshot.files.find((entry) => entry && entry.path === path);
      if (file && Modules.composer) {
        return Modules.composer.fileMetadata(file, state.snapshot.nodes);
      }
    }
    return null;
  }

  function relativeFileMetadata(path, target) {
    const direct = composerFileFor(path);
    if (direct) return direct;
    const fallback = fallbackCaptureEntries().find((entry) => entry.path === path);
    if (fallback) return fallback;
    if (!Modules.composer) return null;
    const detailModel = state.detail && state.detail.model ? state.detail.model : null;
    if (
      detailModel &&
      detailModel.raw &&
      detailModel.raw.file &&
      detailModel.raw.file.path === path
    ) {
      return Modules.composer.fileMetadata(detailModel.raw.file, []);
    }
    if (isPaged() && state.peekOpen && currentPeekFrame()) {
      const frame = currentPeekFrame();
      const model = frame && frame.model;
      if (model && model.raw && model.raw.file && model.raw.file.path === path) {
        return Modules.composer.fileMetadata(model.raw.file, []);
      }
    }
    if (target && target.path === path && typeof target.active_states !== "undefined") {
      return Modules.composer.fileMetadata(target, []);
    }
    return null;
  }

  function relativeWithAnchorMetadata(relative) {
    if (!relative || relative.placement === "end_of_file" || relative.anchorState) {
      return relative;
    }
    const anchorId = String(relative.anchorId || "");
    if (!anchorId) return relative;
    let node =
      currentNodes().find(
        (candidate) => candidate && candidate.id && String(candidate.id) === anchorId
      ) || null;
    if (
      !node &&
      state.detail &&
      state.detail.model &&
      state.detail.model.node &&
      String(state.detail.model.node.id || "") === anchorId
    ) {
      node = state.detail.model.node;
    }
    if (
      !node &&
      isPaged() &&
      state.peekOpen &&
      currentPeekFrame() &&
      currentPeekFrame().model &&
      currentPeekFrame().model.node &&
      String(currentPeekFrame().model.node.id || "") === anchorId
    ) {
      node = currentPeekFrame().model.node;
    }
    if (!node) return relative;
    const anchorState = String(
      node.keyword || (node.state && node.state.keyword) || ""
    );
    const anchorTerminal =
      typeof node.is_terminal === "boolean"
        ? node.is_terminal
        : Boolean(node.state && node.state.isTerminal);
    return { ...relative, anchorState, anchorTerminal };
  }

  function relativeComposerHeading(relative) {
    if (!relative) return "New task";
    if (relative.placement === "end_of_file") return "New task";
    if (relative.intent === "sibling-below") return "New sibling below";
    if (relative.intent === "sibling-above") return "New sibling above";
    if (relative.intent === "subtask" || relative.intent === "subtask-detail") {
      return "New sub-task";
    }
    if (relative.placement === "after") return "New sibling below";
    if (relative.placement === "before") return "New sibling above";
    if (relative.placement === "last_child") return "New sub-task";
    return "New task";
  }

  function preferredCapturePath() {
    const raw = loadDeviceData("capture", {});
    const prefs = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const configured =
      typeof prefs.inbox_file === "string" && prefs.inbox_file.trim()
        ? prefs.inbox_file.trim()
        : "";
    return configured || (Modules.composer ? Modules.composer.DEFAULT_CAPTURE_PATH : "inbox.org");
  }

  function persistCapturePath(path) {
    if (!path) return;
    const raw = loadDeviceData("capture", {});
    const prefs = raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : {};
    prefs.inbox_file = String(path);
    saveDeviceData("capture", prefs);
  }

  function fallbackCaptureEntries() {
    if (!Modules.composer) return [];
    if (!isPaged() && state.snapshot) {
      return Modules.composer.fileEntriesFromSnapshot(state.snapshot);
    }
    const files =
      isPaged() && state.workspace && Array.isArray(state.workspace.files)
        ? state.workspace.files
        : state.snapshot && Array.isArray(state.snapshot.files)
          ? state.snapshot.files
          : [];
    const nodes = currentNodes();
    const seen = new Set();
    const entries = [];
    for (const file of files) {
      if (!file || typeof file.path !== "string" || !file.path || seen.has(file.path)) continue;
      seen.add(file.path);
      entries.push(Modules.composer.fileMetadata(file, nodes));
    }
    return entries.sort((left, right) => left.path.localeCompare(right.path));
  }

  function reconcileComposerDestination(composer) {
    if (!composer) return;
    const entries = Array.isArray(state.captureFiles) ? state.captureFiles : [];
    const available = entries.map((entry) => entry.path);
    const requested =
      composer.requestedDestination ||
      composer.destination ||
      preferredCapturePath();
    composer.requestedDestination = requested;
    if (available.includes(requested)) {
      composer.destination = requested;
      composer.missingDestination = null;
      return;
    }
    composer.missingDestination = requested;
    composer.destination = "";
  }

  async function loadCaptureFileIndex(options) {
    const config = options || {};
    if (!Modules.composer) return { entries: [], error: null, nodes: [] };
    let entries = null;
    let error = null;
    let nodes = null;
    if (!isPaged()) {
      if (state.snapshot) {
        entries = Modules.composer.fileEntriesFromSnapshot(state.snapshot);
        nodes = Array.isArray(state.snapshot.nodes) ? state.snapshot.nodes.slice() : [];
      }
    } else {
      const caps = state.capabilities || {};
      const methods = Array.isArray(caps.methods) ? caps.methods : [];
      if (!methods.includes("vault.files")) {
        error = "This service does not expose bounded vault file metadata (vault.files).";
        entries = [];
      } else {
        try {
          const result = await rpc("vault.files", { today: localIsoDate() });
          if (result && Array.isArray(result.files)) {
            entries = Modules.composer.fileEntriesFromSnapshot({ files: result.files });
            const metadataRevision =
              result.snapshot_revision || result.known_revision || null;
            if (
              metadataRevision &&
              state.snapshotRevision &&
              metadataRevision !== state.snapshotRevision
            ) {
              setStale(
                "The vault state or local date changed. Reload to show current data; the views below may be stale."
              );
              setStatus("Connected — vault changed");
            }
          } else {
            error = "Vault file metadata response is malformed.";
            entries = [];
          }
        } catch (caught) {
          error =
            caught instanceof RpcFailure
              ? caught.message
              : caught && caught.message
                ? caught.message
                : "cannot read vault files";
          entries = [];
        }
      }
    }
    if (!isPaged() && !entries) entries = fallbackCaptureEntries();
    if (isPaged() && !entries) entries = [];
    state.captureFiles = entries;
    if (nodes) state.captureNodes = nodes;
    else if (!isPaged() && state.snapshot && Array.isArray(state.snapshot.nodes)) {
      state.captureNodes = state.snapshot.nodes.slice();
    }
    if (config.merge) mergeCaptureFiles(entries, state.captureNodes);
    if (!isPaged() && Array.isArray(state.captureFiles)) {
      updateVaultFileRevisions(
        state.captureFiles.map((entry) => ({ path: entry.path, revision: entry.revision }))
      );
    }
    if (config.updateComposer !== false && composerOpen()) {
      reconcileComposerDestination(state.composer);
    }
    return { entries: state.captureFiles, error, nodes: state.captureNodes };
  }

  function updateCaptureRevision(path, revision) {
    if (!path || !revision) return;
    const entries = Array.isArray(state.captureFiles) ? state.captureFiles : [];
    const file = entries.find((entry) => entry.path === path);
    if (file) file.revision = String(revision);
    else if (Modules.composer) {
      entries.push(
        Modules.composer.fileMetadata(
          { path, revision: String(revision) },
          state.captureNodes || currentNodes()
        )
      );
    }
    state.captureFiles = entries;
  }

  function findComposerPossibleMatch(composer) {
    const submitted = composer && composer.submitted;
    if (!submitted) return null;
    const candidates = [];
    const seen = new Set();
    const addNodes = (nodes) => {
      for (const node of Array.isArray(nodes) ? nodes : []) {
        if (!node) continue;
        const key = `${node.path || ""}\u0000${node.byte_start || 0}\u0000${node.id || ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push(node);
      }
    };
    addNodes(currentNodes());
    if (state.captureNodes) addNodes(state.captureNodes);
    if (!isPaged() && state.snapshot) addNodes(state.snapshot.nodes);
    if (submitted.mode === "managed" && submitted.id) {
      const byId = candidates.find(
        (node) => node.id && String(node.id) === String(submitted.id)
      );
      if (byId) {
        return {
          kind: "id",
          id: String(byId.id),
          path: byId.path || submitted.destination,
          line: Number(byId.line) || 0,
          title: byId.title || submitted.title,
        };
      }
    }
    const matches = candidates
      .filter(
        (node) =>
          String(node.path || "") === String(submitted.destination) &&
          node.title === submitted.title &&
          (!submitted.state || node.keyword === submitted.state)
      )
      .sort(
        (left, right) =>
          (Number(right.byte_start) || 0) - (Number(left.byte_start) || 0)
      );
    if (matches.length === 0) return null;
    const match = matches[0];
    return {
      kind: submitted.mode === "managed" && submitted.id ? "id" : "location",
      id: match.id || null,
      path: match.path || submitted.destination,
      line: Number(match.line) || 0,
      title: match.title || submitted.title,
    };
  }

  function finishComposerAfterReload() {
    if (!composerOpen()) return;
    const composer = state.composer;
    composer.reloading = false;
    if (!state.connected || state.stale) {
      updateComposerUi();
      return;
    }
    commandDispatcher.reconcile("composer");
    const wasBlocked = Boolean(composer.blocked);
    composer.blocked = false;
    composer.pending = false;
    composer.savingVisible = false;
    composer.acknowledged = false;
    composer.stale = false;
    composer.retryGate = false;
    const wasUncertain = Boolean(composer.uncertain);
    composer.uncertain = false;
    composer.reconciled = wasUncertain || Boolean(composer.reconciled);
    if (composer.phase === "stale" || composer.phase === "retry-conflict") {
      composer.phase = "idle";
    }
    if (wasUncertain) {
      composer.phase = "reconciled";
      const match = findComposerPossibleMatch(composer);
      composer.possibleMatch = match;
      const managedExisting = Boolean(
        match && composer.submitted && composer.submitted.mode === "managed" && match.kind === "id"
      );
      composer.existingMatch = managedExisting;
      composer.notice = match
        ? managedExisting
          ? `Possible match: ${match.path}:${match.line} (task already exists; no duplicate created).`
          : `Possible match: ${match.path}:${match.line}`
        : "Task may exist; inspect the file before trying again.";
      composer.error = "";
      announceAssertive(
        match
          ? managedExisting
            ? `Task already exists at ${match.path}:${match.line}; duplicate submit disabled. Open the task or discard the draft.`
            : `Possible match: ${match.path}:${match.line}. Review the file before retrying.`
          : "Reloaded current files. The task may exist; inspect the file before trying again."
      );
    } else if (wasBlocked) {
      composer.phase = "idle";
      composer.notice = "Reloaded current files. Review before submitting.";
      composer.error = "";
      announce("Reloaded current files. Review before submitting.");
    }
    if (composer.phase === "refresh-failed") {
      composer.phase = "idle";
      composer.notice = "Reloaded current files. Review before submitting.";
      composer.error = "";
    }
    if (composer.phase === "failed" && composer.error) {
      composer.phase = "idle";
      composer.error = "";
    }
    reconcileComposerDestination(composer);
    composer.draftRevision = null;
    updateComposerUi();
    syncComposerLayer();
  }

  async function syncCaptureStateAfterReload() {
    if (!Modules.composer) return;
    const hasCaptureDraft = (state.drafts || []).some((draft) => draft.kind === "capture");
    if (isPaged() && (composerOpen() || hasCaptureDraft)) {
      await loadCaptureFileIndex({ updateComposer: true });
    } else if (!isPaged() && state.snapshot) {
      state.captureFiles = Modules.composer.fileEntriesFromSnapshot(state.snapshot);
      state.captureNodes = Array.isArray(state.snapshot.nodes) ? state.snapshot.nodes.slice() : [];
      if (composerOpen()) reconcileComposerDestination(state.composer);
    }
    if (composerOpen()) finishComposerAfterReload();
    renderDrafts();
  }

  function ensureComposerFeedbackLine() {
    if (composerFeedbackLine) return composerFeedbackLine;
    const region =
      typeof doc.querySelector === "function" ? doc.querySelector("#banner-region") : null;
    if (!region || typeof doc.createElement !== "function") return null;
    composerFeedbackLine = doc.createElement("div");
    composerFeedbackLine.setAttribute("id", "composer-feedback");
    composerFeedbackLine.setAttribute("role", "status");
    composerFeedbackLine.setAttribute("aria-live", "polite");
    composerFeedbackLine.setAttribute("aria-atomic", "true");
    composerFeedbackLine.hidden = true;
    region.append(composerFeedbackLine);
    return composerFeedbackLine;
  }

  function clearComposerFeedback() {
    if (!composerFeedbackLine) return;
    composerFeedbackLine.replaceChildren();
    composerFeedbackLine.textContent = "";
    composerFeedbackLine.hidden = true;
    if (typeof composerFeedbackLine.setAttribute === "function") {
      composerFeedbackLine.setAttribute("hidden", "");
    }
  }

  function setComposerFeedback(message, options) {
    const config = options || {};
    const line = ensureComposerFeedbackLine();
    if (!line) return;
    line.replaceChildren();
    line.className = `exp-banner exp-banner-${config.kind || "success"} exp-composer-feedback`;
    line.setAttribute("data-kind", config.kind || "success");
    line.setAttribute("role", config.kind === "danger" ? "alert" : "status");
    line.setAttribute("aria-live", config.kind === "danger" ? "assertive" : "polite");
    line.setAttribute("aria-atomic", "true");
    const text = element("span", "exp-banner-text", message);
    line.append(text);
    if (config.actionLabel && typeof config.onAction === "function") {
      const action = element("button", "exp-btn exp-btn-secondary exp-btn-sm", config.actionLabel);
      action.type = "button";
      if (config.actionId) action.setAttribute("id", config.actionId);
      action.addEventListener("click", () => {
        config.onAction();
      });
      line.append(action);
    }
    line.hidden = false;
    if (typeof line.removeAttribute === "function") line.removeAttribute("hidden");
  }

  function generateManagedId() {
    if (!Modules.composer) return null;
    const nowMs = typeof now === "function" && now() ? now().getTime() : Date.now();
    const hasCrypto =
      win && win.crypto && typeof win.crypto.getRandomValues === "function";
    return Modules.composer.generateUuidV7({
      nowMs,
      fillRandom: hasCrypto ? (bytes) => win.crypto.getRandomValues(bytes) : undefined,
    });
  }

  function composerSummary(composer) {
    if (!Modules.composer) return { mode: "capture", keyword: null, valid: false, text: "" };
    const current = composer || state.composer || {};
    const relative = current.relative || null;
    return Modules.composer.destinationSummary({
      destination: current.destination,
      file: composerFileFor(current.destination),
      stateValue: current.stateValue,
      priority: current.priority,
      placement: relative ? relative.placement : null,
      anchorTitle: relative ? relative.anchorTitle : "",
      intent: relative ? relative.intent : null,
      anchorState: relative ? relative.anchorState : "",
      anchorTerminal: relative ? relative.anchorTerminal : false,
    });
  }

  function composerIsDirty() {
    const composer = state.composer;
    if (!composer) return false;
    const baselineState = composer.defaultStateValue || "";
    return Boolean(
      String(composer.title || "").length > 0 ||
        (composer.stateValue && composer.stateValue !== baselineState) ||
        composer.priority
    );
  }

  function composerBlocked() {
    const composer = state.composer;
    if (!composer) return false;
    return Boolean(
      composer.blocked ||
        composer.stale ||
        composer.retryGate ||
        composer.existingMatch ||
        (composer.uncertain && !composer.reconciled) ||
        (composer.phase === "refresh-failed" && !composer.reconciled) ||
        composerGlobalBlockReason()
    );
  }

  function composerStatusText(composer) {
    const current = composer || state.composer;
    if (!current) return "";
    if (current.reloading) return "Reloading the current vault…";
    if (current.phase === "pending" || current.phase === "saving") {
      return current.savingVisible ? "Saving…" : composerSummary(current).text;
    }
    if (current.phase === "acknowledged") {
      return "Save accepted; refreshing the current vault…";
    }
    if (current.phase === "stale") return "This file changed. Your draft is here.";
    if (current.phase === "uncertain") {
      return "We couldn’t confirm the save. Check the file before trying again.";
    }
    if (current.phase === "retry-conflict") {
      return "Save refused by a retry conflict; reload before starting a new capture.";
    }
    if (current.phase === "refresh-failed") {
      return "Save completed, but reloading the vault failed. Reload before trying again.";
    }
    if (current.phase === "reconciled") {
      return current.notice || "Reloaded current files; review before submitting.";
    }
    if (current.existingMatch) {
      return current.notice || "Task already exists; duplicate submit disabled.";
    }
    if (current.phase === "failed") {
      return current.error || "Save refused.";
    }
    if (current.notice) return current.notice;
    return composerSummary(current).text;
  }

  function composerDraftStatusText(composer) {
    const current = composer || state.composer;
    if (!current) return "";
    if (current.draftStatus === "saved") return "Draft saved locally";
    if (current.draftStatus === "session") {
      return current.draftNotice || "Draft kept in this session";
    }
    return "";
  }

  function updateComposerUi() {
    const composer = state.composer;
    if (!composer || !composer.ui) return;
    const ui = composer.ui;
    const summary = composerSummary(composer);
    const pending =
      composer.phase === "pending" ||
      composer.phase === "saving" ||
      composer.phase === "acknowledged" ||
      composer.reloading ||
      Boolean(composer.pending);
    const blocked = composerBlocked();
    const savingVisible = Boolean(composer.savingVisible);
    if (ui.dialog) {
      ui.dialog.setAttribute("data-pending", String(Boolean(pending)));
      ui.dialog.setAttribute("aria-busy", String(Boolean(pending || composer.reloading)));
    }
    if (ui.titleInput) {
      if (ui.titleInput.value !== composer.title) ui.titleInput.value = composer.title;
      ui.titleInput.readOnly = Boolean(pending);
      ui.titleInput.setAttribute("aria-readonly", String(Boolean(pending)));
      ui.titleInput.setAttribute("aria-disabled", String(Boolean(pending)));
      if (composer.titleError) ui.titleInput.setAttribute("aria-invalid", "true");
      else if (typeof ui.titleInput.removeAttribute === "function") {
        ui.titleInput.removeAttribute("aria-invalid");
      } else {
        ui.titleInput.setAttribute("aria-invalid", "false");
      }
    }
    if (ui.destinationSelect) {
      ui.destinationSelect.disabled = Boolean(pending);
      const value = composer.destination || "";
      if (ui.destinationSelect.value !== value) ui.destinationSelect.value = value;
    }
    if (ui.propertiesToggle) {
      ui.propertiesToggle.disabled = Boolean(pending);
      ui.propertiesToggle.setAttribute("aria-expanded", String(Boolean(composer.propertiesOpen)));
      ui.propertiesToggle.textContent = composer.propertiesOpen ? "Hide fields" : "More fields";
    }
    if (ui.stateSelect) {
      ui.stateSelect.disabled = Boolean(pending);
      const value = composer.stateValue || "";
      if (ui.stateSelect.value !== value) ui.stateSelect.value = value;
    }
    if (ui.prioritySelect) {
      ui.prioritySelect.disabled = Boolean(pending);
      const value = composer.priority || "";
      if (ui.prioritySelect.value !== value) ui.prioritySelect.value = value;
    }
    if (ui.preview) {
      ui.preview.textContent = summary.text;
      ui.preview.setAttribute("data-mode", summary.mode);
      ui.preview.setAttribute("data-keyword", summary.keyword || "");
    }
    if (ui.missing) {
      const missingText = !summary.valid && summary.mode && !composer.destination
        ? composer.missingDestination
          ? `${composer.missingDestination} is not an existing Org file. Choose another existing Org file.`
          : "Choose an existing Org file for this capture."
        : "";
      ui.missing.textContent = missingText;
      ui.missing.hidden = !missingText;
    }
    const globalBlock = composerGlobalBlockReason();
    const statusText =
      globalBlock &&
      !["pending", "saving", "acknowledged", "stale", "uncertain", "retry-conflict", "refresh-failed"].includes(
        composer.phase
      ) &&
      !composer.existingMatch
        ? globalBlock
        : composerStatusText(composer);
    if (ui.status) {
      ui.status.textContent = statusText;
      ui.status.setAttribute("data-saving", String(Boolean(savingVisible)));
    }
    if (ui.error) {
      let message = composer.titleError || composer.destinationError || "";
      if (!message && composer.error) {
        const superseded =
          statusText === composer.error ||
          ["stale", "uncertain", "retry-conflict", "refresh-failed", "failed"].includes(
            composer.phase
          );
        if (!superseded) message = composer.error;
      }
      ui.error.textContent = message;
      ui.error.hidden = !message;
      if (typeof ui.error.setAttribute === "function") {
        ui.error.setAttribute("role", "alert");
      }
    }
    if (ui.draftStatus) ui.draftStatus.textContent = composerDraftStatusText(composer);
    if (ui.recovery) {
      const openMatchVisible = Boolean(
        composer.possibleMatch && composer.possibleMatch.id
      );
      const showRecovery =
        blocked ||
        openMatchVisible ||
        composer.phase === "stale" ||
        composer.phase === "uncertain" ||
        composer.phase === "retry-conflict" ||
        composer.phase === "refresh-failed";
      ui.recovery.hidden = !showRecovery;
      if (ui.openMatch) {
        ui.openMatch.hidden = !openMatchVisible;
        ui.openMatch.disabled = false;
      }
      if (ui.reloadButton) {
        ui.reloadButton.hidden = !showRecovery || openMatchVisible;
        ui.reloadButton.disabled = Boolean(composer.reloading);
      }
      if (ui.copyButton) {
        ui.copyButton.hidden = !showRecovery;
        ui.copyButton.disabled = !String(composer.title || "").length;
      }
    }
    if (ui.submit) {
      ui.submit.disabled =
        Boolean(pending || composer.reloading || blocked || !summary.valid);
      ui.submit.setAttribute("data-pending", String(Boolean(pending)));
      ui.submit.setAttribute("aria-busy", String(Boolean(pending)));
    }
    if (ui.closeButton) {
      ui.closeButton.disabled = Boolean(pending || composer.reloading);
    }
    if (ui.cancelButton) {
      ui.cancelButton.disabled = Boolean(pending || composer.reloading);
    }
    if (ui.resumeOffer) {
      const offerHidden = Boolean(
        !composer.resumeDraftId || composer.resumeOfferDismissed || composer.title
      );
      ui.resumeOffer.hidden = offerHidden;
      const resumeButton = findElementById(ui.resumeOffer, "composer-resume");
      if (resumeButton) resumeButton.hidden = offerHidden;
    }
  }

  function syncComposerLayer() {
    if (!engine || !composerOpen()) return;
    const top = engine.topLayer();
    if (!top || top.kind !== "composer") return;
    const composer = state.composer;
    engine.updateTopLayerData({
      fieldId: "composer-title",
      multiline: false,
      draft: composer.title || "",
      dirty: composerIsDirty(),
      mode: composerSummary(composer).mode,
    });
    syncEngineState();
  }

  function composerEdited() {
    if (!composerOpen()) return;
    const composer = state.composer;
    composer.confirmClose = false;
    composer.titleError = "";
    composer.destinationError = "";
    if (!composer.blocked && composer.phase === "failed") {
      composer.error = "";
      composer.phase = "idle";
    }
    syncComposerLayer();
    updateComposerUi();
    scheduleCaptureDraftSave();
  }

  function applyCaptureDraftToComposer(draft) {
    if (!composerOpen() || !draft) return false;
    const composer = state.composer;
    const fields = draft.fields && typeof draft.fields === "object" ? draft.fields : {};
    const relative = Modules.composer
      ? relativeWithAnchorMetadata(Modules.composer.relativeFromFields(fields))
      : null;
    if (relative) {
      const unavailable = relativeCreateDisabledReason();
      if (unavailable) {
        announce(unavailable);
        return false;
      }
    }
    cancelCaptureDraftTimer();
    composer.relative = relative;
    composer.defaultStateValue = "";
    composer.title = typeof draft.content === "string" ? draft.content : "";
    composer.priority = typeof fields.priority === "string" ? fields.priority : "";
    const destination =
      relative && relative.anchorPath
        ? relative.anchorPath
        : typeof fields.destination === "string"
          ? fields.destination
          : "";
    if (destination) {
      composer.destination = destination;
      composer.requestedDestination = destination;
    }
    if (typeof fields.state === "string" && fields.state) {
      composer.stateValue = fields.state;
    } else if (relative) {
      const file = relativeFileMetadata(relative.anchorPath || destination, null);
      composer.stateValue = Modules.composer
        ? Modules.composer.relativeDefaultState({
            file,
            placement: relative.placement,
            intent: relative.intent,
            anchorState: relative.anchorState,
            anchorTerminal: relative.anchorTerminal,
          })
        : "";
    } else {
      composer.stateValue = "";
    }
    composer.propertiesOpen = Boolean(composer.stateValue || composer.priority);
    composer.resumeDraftId = draft.id;
    composer.resumeOfferDismissed = true;
    composer.draftStatus = "saved";
    composer.notice = "";
    composer.error = "";
    composer.phase = "idle";
    composer.blocked = false;
    composer.confirmClose = false;
    reconcileComposerDestination(composer);
    state.modalFocusKey = "composer:title";
    renderComposerModal();
    syncBackgroundInert();
    syncComposerLayer();
    announce("Capture draft resumed.");
    return true;
  }

  function openComposer(options) {
    const config = options || {};
    if (composerOpen()) {
      const input = state.composer.ui && state.composer.ui.titleInput;
      if (input && typeof input.focus === "function") input.focus();
      return state.composer;
    }
    if (state.inlineEditor || (engine && engine.topLayer() && engine.topLayer().kind === "editor")) {
      blockSelectionWhileEditing("Finish or cancel title editing before creating a task.");
      return null;
    }
    const draft = config.draft || null;
    const draftFields = draft && draft.fields && typeof draft.fields === "object" ? draft.fields : {};
    const requestedRelative = relativeWithAnchorMetadata(
      config.relative ||
        (Modules.composer && draftFields.placement
          ? Modules.composer.relativeFromFields(draftFields)
          : null)
    );
    const unavailable = requestedRelative
      ? relativeCreateDisabledReason()
      : captureCreateDisabledReason();
    if (unavailable) {
      announce(unavailable);
      return null;
    }
    const returnTarget =
      config.returnTarget ||
      currentReturnTarget();
    const previous = doc.activeElement;
    state.composerSeq += 1;
    const preferred = preferredCapturePath();
    const relative = requestedRelative
      ? {
          intent: requestedRelative.intent || null,
          placement: requestedRelative.placement,
          anchorId: requestedRelative.anchorId || null,
          anchorTitle: requestedRelative.anchorTitle || "",
          anchorPath: requestedRelative.anchorPath || "",
          anchorLevel: Number(requestedRelative.anchorLevel) || (requestedRelative.placement === "end_of_file" ? 0 : 1),
          anchorState: requestedRelative.anchorState || "",
          anchorTerminal: Boolean(requestedRelative.anchorTerminal),
        }
      : null;
    const relativeDestination = relative && relative.anchorPath ? relative.anchorPath : "";
    const draftDestination =
      typeof draftFields.destination === "string" && draftFields.destination
        ? draftFields.destination
        : "";
    const destination = relativeDestination || draftDestination || preferred;
    const relativeFile = relative
      ? relativeFileMetadata(relativeDestination || destination, relative.targetFile || null)
      : null;
    const relativeState =
      relative && Modules.composer
        ? Modules.composer.relativeDefaultState({
            file: relativeFile,
            placement: relative.placement,
            intent: relative.intent,
            anchorState: relative.anchorState,
            anchorTerminal: relative.anchorTerminal,
          })
        : "";
    const stateValue =
      typeof draftFields.state === "string" && draftFields.state
        ? draftFields.state
        : relativeState;
    const composer = {
      open: true,
      seq: state.composerSeq,
      title: draft && typeof draft.content === "string" ? draft.content : "",
      destination,
      requestedDestination: destination,
      stateValue,
      defaultStateValue: relative && !draft ? stateValue : "",
      relative,
      priority:
        draft && draft.fields && typeof draft.fields.priority === "string"
          ? draft.fields.priority
          : "",
      propertiesOpen: Boolean(
        draft && draft.fields && (draft.fields.state || draft.fields.priority)
      ),
      managedId: null,
      phase: "idle",
      error: "",
      titleError: "",
      destinationError: "",
      notice: "",
      pending: false,
      savingVisible: false,
      acknowledged: false,
      stale: false,
      uncertain: false,
      retryGate: false,
      blocked: false,
      reconciled: false,
      reloading: false,
      existingMatch: false,
      possibleMatch: null,
      submitted: null,
      confirmClose: false,
      composing: false,
      draftStatus: draft ? "saved" : "empty",
      draftNotice: "",
      resumeDraftId: null,
      resumeOfferDismissed: Boolean(draft),
      missingDestination: null,
      returnTarget,
      opener: previous && typeof previous === "object" ? previous : null,
      loading: isPaged(),
      ui: null,
    };
    state.composer = composer;
    state.captureFiles = isPaged() ? [] : fallbackCaptureEntries();
    if (isPaged() && !composerFileFor(composer.destination)) {
      reconcileComposerDestination(composer);
    } else {
      reconcileComposerDestination(composer);
    }
    if (!draft) {
      const existing = (state.drafts || []).find(
        (entry) => entry && entry.kind === "capture" && draftStatus(entry) === "current"
      );
      if (existing) composer.resumeDraftId = existing.id;
    }
    clearComposerFeedback();
    if (engine) {
      const top = engine.topLayer();
      if (top && ["palette", "help", "picker"].includes(top.kind)) {
        if (top.kind === "palette" && paletteModel && paletteModel.getState().open) {
          paletteModel.close("composer");
          renderPalette();
        }
      }
      engine.openLayer({
        kind: "composer",
        scope: "composer",
        returnTarget,
        data: {
          fieldId: "composer-title",
          multiline: false,
          original: "",
          draft: composer.title,
          dirty: composerIsDirty(),
        },
      });
    }
    state.modalFocusKey = "composer:title";
    renderComposerModal();
    syncBackgroundInert();
    syncComposerLayer();
    loadCaptureFileIndex({ updateComposer: true }).then((result) => {
      if (!composerOpen() || state.composer !== composer) return;
      composer.loading = false;
      if (result && result.error) {
        composer.error = `Could not load vault files: ${result.error}`;
        composer.notice = "";
      } else if (
        composer.error &&
        composer.error.startsWith("Could not load vault files:")
      ) {
        composer.error = "";
      }
      reconcileComposerDestination(composer);
      if (composer.relative && !draft && !composer.stateValue) {
        const file =
          composerFileFor(composer.destination) ||
          relativeFileMetadata(composer.relative.anchorPath || composer.destination, null);
        const defaultState = Modules.composer
          ? Modules.composer.relativeDefaultState({
              file,
              placement: composer.relative.placement,
              intent: composer.relative.intent,
              anchorState: composer.relative.anchorState,
              anchorTerminal: composer.relative.anchorTerminal,
            })
          : "";
        if (defaultState) {
          composer.stateValue = defaultState;
          composer.defaultStateValue = defaultState;
        }
      }
      renderDrafts();
      if (composer.resumeDraftId) {
        const offered = (state.drafts || []).find(
          (draft) => draft.id === composer.resumeDraftId
        );
        if (!offered || draftStatus(offered) !== "current") {
          composer.resumeDraftId = null;
        }
      }
      if (!composer.title && !composer.resumeDraftId) {
        const existing = (state.drafts || []).find(
          (entry) => entry && entry.kind === "capture" && draftStatus(entry) === "current"
        );
        if (existing) composer.resumeDraftId = existing.id;
      }
      renderComposerModal();
      syncBackgroundInert();
      syncComposerLayer();
    });
    const composerHeading = relativeComposerHeading(relative);
    announce(`${composerHeading}. Title focused.`);
    return composer;
  }

  function closeComposer(options) {
    const config = options || {};
    if (!composerOpen()) return;
    const composer = state.composer;
    cancelCaptureDraftTimer();
    state.composer = null;
    if (modalRoot) modalRoot.replaceChildren();
    if (engine && engine.topLayer() && engine.topLayer().kind === "composer") {
      engine.closeLayer({ restoreFocus: config.restoreFocus !== false });
    }
    syncBackgroundInert();
    syncEngineState();
    updateShellControls();
    if (isPaged()) updatePagedControls();
    if (config.restoreFocus !== false && composer) {
      let restored = false;
      if (composer.returnTarget) {
        restored = restoreDomFocus(composer.returnTarget);
      }
      if (!restored && composer.opener && typeof composer.opener.focus === "function") {
        try {
          composer.opener.focus();
          restored = doc.activeElement === composer.opener;
        } catch (error) {
          restored = false;
        }
      }
      if (!restored) focusActiveOrView();
    }
  }

  function requestComposerClose(source) {
    if (!composerOpen()) return;
    const composer = state.composer;
    if (composerPending()) {
      announce("Save in progress; wait for the result before cancelling.");
      return;
    }
    if (composer.confirmClose) {
      composer.confirmClose = false;
      state.modalFocusKey = "composer:title";
      renderComposerModal();
      syncBackgroundInert();
      return;
    }
    if (composerIsDirty()) {
      composer.confirmClose = true;
      state.modalFocusKey = "composer:save-draft";
      renderComposerModal();
      syncBackgroundInert();
      announce("Unsaved capture. Save draft, discard or continue editing.");
      return;
    }
    closeComposer({ restoreFocus: true });
    announce("Capture cancelled.");
  }

  function handleComposerCancel(args) {
    if (!composerOpen()) return;
    const composer = state.composer;
    if (composerPending()) {
      announce("Save in progress; wait for the result before cancelling.");
      return;
    }
    if (composer.confirmClose) {
      composer.confirmClose = false;
      state.modalFocusKey = "composer:title";
      renderComposerModal();
      syncBackgroundInert();
      return;
    }
    if (composerIsDirty() || (args && args.dirty)) {
      composer.confirmClose = true;
      state.modalFocusKey = "composer:save-draft";
      renderComposerModal();
      syncBackgroundInert();
      announce("Unsaved capture. Save draft, discard or continue editing.");
      return;
    }
    closeComposer({ restoreFocus: true });
    announce("Capture cancelled.");
  }

  function saveComposerDraftAndClose() {
    if (!composerOpen()) return;
    const persisted = Boolean(flushCaptureDraft());
    closeComposer({ restoreFocus: true });
    announce(persisted ? "Draft saved locally." : "Draft kept in this session.");
  }

  function discardComposerDraftAndClose() {
    if (!composerOpen()) return;
    clearCaptureDraft();
    state.composer.confirmClose = false;
    closeComposer({ restoreFocus: true });
    announce("Draft discarded.");
  }

  async function refreshAfterComposer() {
    if (isPaged()) {
      const ok = await reloadCurrentRoute();
      if (ok === false) throw state.lastRefreshFailure || new Error("refresh failed");
      return true;
    }
    await refreshSnapshot();
    return state.snapshot || true;
  }

  function managedDuplicateMatch(error, composer) {
    if (
      !composer ||
      !composer.submitted ||
      composer.submitted.mode !== "managed" ||
      !composer.managedId
    ) {
      return null;
    }
    const message =
      error && typeof error.message === "string"
        ? error.message
        : typeof error === "string"
          ? error
          : "";
    const located = /generated task ID already exists at ([^\s:]+):(\d+)/.exec(message);
    if (located) {
      return {
        kind: "id",
        id: composer.managedId,
        path: located[1],
        line: Number(located[2]) || 0,
        title: composer.submitted.title || composer.title,
      };
    }
    if (/generated task ID already exists/i.test(message)) {
      return {
        kind: "id",
        id: composer.managedId,
        path: composer.submitted.destination,
        line: 0,
        title: composer.submitted.title || composer.title,
      };
    }
    return null;
  }

  function handleComposerFeedback(feedback) {
    if (!composerOpen()) return;
    if (feedback.reconciled) return;
    const composer = state.composer;
    const phase = feedback.phase;
    composer.phase = phase;
    if (phase === "pending" || phase === "saving") {
      composer.pending = true;
      composer.acknowledged = false;
      composer.blocked = false;
      composer.savingVisible = Boolean(feedback.savingVisible);
      composer.error = "";
    } else if (phase === "acknowledged") {
      composer.pending = true;
      composer.acknowledged = true;
      composer.savingVisible = false;
    } else if (phase === "confirmed") {
      composer.pending = false;
      composer.acknowledged = false;
      composer.savingVisible = false;
      composer.blocked = false;
      clearCaptureDraft();
      finalizeComposerConfirmed(feedback);
      return;
    } else if (phase === "stale") {
      composer.pending = false;
      composer.acknowledged = false;
      composer.savingVisible = false;
      const duplicate = managedDuplicateMatch(feedback.error, composer);
      if (duplicate) {
        composer.stale = false;
        composer.blocked = false;
        composer.existingMatch = true;
        composer.possibleMatch = duplicate;
        composer.phase = "reconciled";
        composer.notice = `Possible match: ${duplicate.path}:${duplicate.line} (task already exists; no duplicate created).`;
        composer.error = "";
        flushCaptureDraft();
        announceAssertive(
          `Task already exists at ${duplicate.path}:${duplicate.line}; duplicate submit disabled. Open the task or discard the draft.`
        );
      } else {
        composer.stale = true;
        composer.blocked = true;
        composer.error = "This file changed. Your draft is here.";
        flushCaptureDraft();
        setStale(
          "Stale capture conflict: This file changed. Your draft is here. Reload before creating again."
        );
        setStatus("Connected — stale capture conflict");
        announceAssertive("This file changed. Your draft is here.");
      }
    } else if (phase === "retry-conflict") {
      composer.pending = false;
      composer.acknowledged = false;
      composer.savingVisible = false;
      composer.retryGate = true;
      composer.blocked = true;
      composer.error = "Save refused by a retry conflict; reload before starting a new capture.";
      flushCaptureDraft();
      setStale(
        "Retry conflict: this retry key cannot be reused for this request. Reload before starting a new capture."
      );
      setStatus("Connected — retry conflict");
      announceAssertive(composer.error);
    } else if (phase === "uncertain") {
      composer.pending = false;
      composer.acknowledged = false;
      composer.savingVisible = false;
      composer.uncertain = true;
      composer.reconciled = false;
      composer.blocked = true;
      composer.error =
        "We couldn’t confirm the save. Check the file before trying again.";
      flushCaptureDraft();
      if (feedback.error && feedback.error.transport) {
        state.connected = false;
        setStatus("Disconnected: network error");
        setStale(
          "Disconnected during capture; the outcome is uncertain. Reconnect and reload before retrying. We couldn’t confirm the save. Check the file before trying again."
        );
      } else {
        setStatus("Connected — uncertain capture");
        setStale(
          "Capture outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly. We couldn’t confirm the save. Check the file before trying again."
        );
      }
      announceAssertive(composer.error);
    } else if (phase === "refresh-failed") {
      composer.pending = false;
      composer.acknowledged = false;
      composer.savingVisible = false;
      composer.blocked = true;
      const acknowledged = Boolean(feedback.acknowledged);
      if (acknowledged) clearCaptureDraft();
      else flushCaptureDraft();
      const transport = Boolean(feedback.error && feedback.error.transport);
      const reason =
        feedback.error && feedback.error.message ? feedback.error.message : "refresh failed";
      if (transport) {
        state.connected = false;
        setStatus(`Disconnected: ${reason}`);
      } else if (state.authRequired) {
        setStatus("Disconnected: authentication required");
      } else if (!state.connected) {
        setStatus(`Disconnected: ${reason}`);
      } else {
        setStatus("Connected — reload failed");
      }
      composer.error = "Save completed, but reloading the vault failed. Reload before trying again.";
      setStale("Save completed, but reloading the vault failed. Reload before trying again.");
      announceAssertive(composer.error);
    } else if (phase === "failed") {
      composer.pending = false;
      composer.acknowledged = false;
      composer.savingVisible = false;
      flushCaptureDraft();
      const message =
        feedback.error && feedback.error.message ? feedback.error.message : "unknown error";
      composer.error = `Save refused: ${message}`;
      if (feedback.error && feedback.error.transport) {
        state.connected = false;
        setStatus(`Disconnected: ${message}`);
        setStale(
          "Showing the last loaded vault data; it may be stale. Reconnect and reload before creating tasks."
        );
      } else {
        composer.notice = composer.error;
      }
      announceAssertive(composer.error);
    }
    syncEngineState();
    updateComposerUi();
  }

  function selectRelativeCreatedNode(id, title, path, keyword) {
    let node = null;
    if (id) {
      node =
        currentNodes().find(
          (candidate) => candidate && candidate.id && String(candidate.id) === String(id)
        ) || null;
    }
    if (!node) {
      node =
        currentNodes().find(
          (candidate) =>
            candidate &&
            String(candidate.path || "") === String(path || "") &&
            candidate.title === title &&
            (!keyword || !candidate.keyword || candidate.keyword === keyword)
        ) || null;
    }
    if (!node) return false;
    const key = nodeKey(node);
    state.selectedKey = key;
    if (editTitle && !titleEditorActive()) editTitle.value = node.title;
    if (isPaged()) {
      renderPagedView();
      updatePagedControls();
    } else {
      renderView();
      updateEditPanel();
    }
    syncEngineState();
    focusNodeByKey(key);
    return true;
  }

  function restoreRelativeInvokingFocus(sourceComposer) {
    const composer = sourceComposer || {};
    if (composer.returnTarget && restoreDomFocus(composer.returnTarget)) return;
    if (composer.opener && typeof composer.opener.focus === "function") {
      try {
        composer.opener.focus();
        if (doc.activeElement === composer.opener) return;
      } catch (error) {
        // Best effort focus restoration for minimal DOM hosts.
      }
    }
    focusActiveOrView();
  }

  function finalizeComposerConfirmed(feedback) {
    if (!composerOpen()) return;
    const composer = state.composer;
    const submitted = composer.submitted || {};
    const result = (feedback && feedback.result) || composer.result || {};
    const changed = result.changed !== false;
    const keyword =
      result.state ||
      submitted.keyword ||
      (Modules.composer ? Modules.composer.resultingKeyword({
        destination: submitted.destination,
        file: composerFileFor(submitted.destination),
        stateValue: submitted.mode === "managed" ? submitted.state || "" : "",
        priority: submitted.priority || "",
      }) : null);
    const destination = result.path || submitted.destination || composer.destination;
    const id = result.id || submitted.id || composer.managedId || null;
    if (result.revision) updateCaptureRevision(destination, result.revision);
    if (Array.isArray(result.files)) updateVaultFileRevisions(result.files.map((file) => ({
      path: file.path || destination,
      revision: file.after_revision || file.afterRevision,
    })));
    const title = submitted.title || composer.title;
    const mode = submitted.mode || "capture";
    const wasRelative = Boolean(composer.relative);
    clearCaptureDraft();
    closeComposer({ restoreFocus: !wasRelative });
    let selectedRelative = false;
    if (wasRelative && changed && id) {
      selectedRelative = selectRelativeCreatedNode(id, title, destination, keyword);
    }
    const route = state.route || {};
    const openCreatedDetail =
      wasRelative &&
      changed &&
      Boolean(id) &&
      !selectedRelative &&
      isPaged() &&
      (route.kind === "detail" || route.kind === "key");
    if (wasRelative && !selectedRelative && !openCreatedDetail) {
      restoreRelativeInvokingFocus(composer);
    }
    const nodes = currentNodes();
    const visible =
      openCreatedDetail ||
      (id && nodes.some((node) => node.id && String(node.id) === String(id))) ||
      nodes.some(
        (node) =>
          String(node.path || "") === String(destination) &&
          node.title === title &&
          (!keyword || !node.keyword || node.keyword === keyword)
      );
    const verb = mode === "managed" ? "Created" : "Captured";
    const message = changed
      ? `${verb} “${title}” in ${destination} (${keyword || "task"}).`
      : `“${title}” already exists in ${destination}; no change.`;
    let actionLabel = null;
    let actionId = null;
    let onAction = null;
    if (keyword === "INBOX") {
      actionLabel = "Review in Triage";
      actionId = "composer-review-triage";
      onAction = () => {
        clearComposerFeedback();
        navigate("/triage");
      };
    } else if (!visible && mode === "managed" && id) {
      actionLabel = "Open task";
      actionId = "composer-open-task";
      onAction = () => {
        clearComposerFeedback();
        navigate(Modules.workspace.idPath(id));
      };
    } else if (!visible) {
      actionLabel = "Open List";
      actionId = "composer-open-list";
      onAction = () => {
        clearComposerFeedback();
        navigate("/tasks");
      };
    }
    const present = () => {
      const outcome = composer.historyOutcome || null;
      const recordedHistory =
        outcome && outcome.recorded && outcome.entry && outcome.entry.id;
      if (wasRelative && changed && id && recordedHistory) {
        showLifecycleToast({
          title: `Created “${title}”`,
          body: `In ${destination}${keyword ? ` · ${keyword}` : ""}`,
          actionLabel: "Undo",
          historyEntryId: outcome.entry.id,
        });
      }
      if (actionLabel) {
        setComposerFeedback(message, { actionLabel, actionId, onAction });
        announce(`${message} ${actionLabel}.`);
      } else {
        setComposerFeedback(message, {});
        announce(message);
      }
      updateShellControls();
      if (isPaged()) updatePagedControls();
    };
    if (openCreatedDetail) {
      Promise.resolve(navigate(Modules.workspace.idPath(id))).then(() => {
        restoreLifecycleFocus({ surface: "detail", nodeId: String(id) });
        present();
      });
      return;
    }
    present();
  }

  async function reloadComposerTarget() {
    if (!composerOpen()) return false;
    const composer = state.composer;
    if (composerPending()) return false;
    composer.reloading = true;
    composer.error = "";
    updateComposerUi();
    let ok = false;
    ok = await reloadVault();
    if (ok !== false && composerOpen() && state.composer === composer && composer.blocked) {
      await loadCaptureFileIndex({ updateComposer: true });
      finishComposerAfterReload();
    }
    if (!composerOpen() || state.composer !== composer) return false;
    composer.reloading = false;
    if (ok === false || state.stale) {
      composer.error = "Reload failed; your draft is preserved. Retry Reload.";
    }
    updateComposerUi();
    renderComposerModal();
    syncBackgroundInert();
    return ok !== false;
  }

  async function submitComposer(options) {
    const config = options || {};
    if (!composerOpen()) return { kind: "no-op" };
    const composer = state.composer;
    if (composerPending()) {
      announce("A save is already in progress.");
      return { kind: "suppressed" };
    }
    if (composer.reloading) return { kind: "reloading" };
    if (!state.connected || state.stale) {
      const message = !state.connected
        ? "Disconnected; reconnect and reload before creating a task."
        : "Reload the current vault before creating a task; this view is stale.";
      composer.error = message;
      updateComposerUi();
      announce(message);
      return { kind: "blocked" };
    }
    if (composerBlocked()) {
      const message = composer.error || composerStatusText(composer);
      composer.error = message;
      updateComposerUi();
      announce(message);
      return { kind: "blocked" };
    }
    const file = composerFileFor(composer.destination);
    const relative = composer.relative || null;
    const validation = Modules.composer.validateComposer({
      title: composer.title,
      destination: composer.destination,
      file,
      stateValue: composer.stateValue,
      priority: composer.priority,
      placement: relative ? relative.placement : null,
      anchorTitle: relative ? relative.anchorTitle : "",
      intent: relative ? relative.intent : null,
      anchorState: relative ? relative.anchorState : "",
      anchorTerminal: relative ? relative.anchorTerminal : false,
    });
    if (!validation.ok) {
      if (validation.field === "title") composer.titleError = validation.error;
      else if (validation.field === "destination") composer.destinationError = validation.error;
      else composer.error = validation.error;
      updateComposerUi();
      announce(validation.error);
      if (validation.field === "title" && composer.ui && composer.ui.titleInput) {
        if (typeof composer.ui.titleInput.focus === "function") composer.ui.titleInput.focus();
      }
      return { kind: "validation", error: validation.error };
    }
    const mode = relative ? "managed" : validation.mode;
    if (relative && validation.mode !== "managed") {
      const message = "Relative task creation requires a declared active state and a managed node.create request.";
      composer.error = message;
      updateComposerUi();
      announce(message);
      return { kind: "validation", error: message };
    }
    const command = mode === "managed" ? "node.create" : "inbox.capture";
    if (!captureCreateAvailable(command)) {
      const message =
        mode === "managed"
          ? "Managed task creation is not available from this service."
          : "Quick capture is not available from this service.";
      composer.error = message;
      updateComposerUi();
      announce(message);
      return { kind: "disabled", error: message };
    }
    const revision =
      (file && file.revision) ||
      currentRevisionForPath(composer.destination) ||
      null;
    if (!revision) {
      const message = `Cannot find the current file revision for ${composer.destination}.`;
      composer.error = message;
      updateComposerUi();
      announce(message);
      return { kind: "validation", error: message };
    }
    if (composer.title !== validation.title) composer.title = validation.title;
    if (composer.ui && composer.ui.titleInput && composer.ui.titleInput.value !== validation.title) {
      composer.ui.titleInput.value = validation.title;
    }
    composer.titleError = "";
    composer.destinationError = "";
    composer.error = "";
    let id = null;
    if (mode === "managed") {
      if (!composer.managedId) composer.managedId = generateManagedId();
      id = composer.managedId;
    } else {
      composer.managedId = null;
    }
    const params =
      mode === "managed"
        ? Modules.composer.createCommandParams({
            path: composer.destination,
            title: validation.title,
            state: validation.state,
            priority: validation.priority,
            id,
            revision,
            placement: composer.relative ? composer.relative.placement : null,
            anchorId: composer.relative ? composer.relative.anchorId : null,
          })
        : Modules.composer.captureCommandParams({
            path: composer.destination,
            title: validation.title,
            revision,
          });
    composer.submitted = {
      command,
      params,
      mode,
      destination: composer.destination,
      title: validation.title,
      keyword: validation.keyword,
      state: validation.state,
      priority: validation.priority,
      id,
      revision,
      relative: composer.relative ? { ...composer.relative } : null,
    };
    composer.notice = "";
    composer.phase = "pending";
    composer.pending = true;
    composer.savingVisible = false;
    composer.acknowledged = false;
    composer.stale = false;
    composer.uncertain = false;
    composer.retryGate = false;
    composer.blocked = false;
    composer.reconciled = false;
    composer.possibleMatch = null;
    flushCaptureDraft();
    syncEngineState();
    updateComposerUi();
    const outcome = await commandDispatcher.dispatch({
      command,
      key: "composer",
      targetId: id || composer.destination || "capture",
      retryScope: state.retryScope,
      params,
      actorLabel: "browser-capture",
      fingerprintKey: mode === "managed" ? `create:${id}` : `capture:${composer.destination}`,
      onApplied: ({ result }) => {
        const files =
          result && Array.isArray(result.files) && result.files.length > 0
            ? result.files
            : [
                {
                  path: result && result.path ? result.path : composer.destination,
                  before_revision: revision,
                  after_revision:
                    (result && (result.revision || result.after_revision)) || revision,
                  changed: !result || result.changed !== false,
                },
              ];
        composer.historyOutcome = recordAppliedMutation(
          command,
          { ...(result || {}), files },
          {
            targetId: (result && result.id) || id,
            label: mode === "managed" ? "Create task" : "Capture task",
          }
        );
      },
      refresh: async () => {
        if (
          composer.relative &&
          composer.managedId &&
          isPaged() &&
          state.route &&
          (state.route.kind === "view" ||
            state.route.kind === "query" ||
            state.route.kind === "tag" ||
            state.route.kind === "saved-view" ||
            state.route.kind === "my-work")
        ) {
          state.pendingSelectId = composer.managedId;
        }
        const refreshed = await refreshAfterComposer();
        return refreshed;
      },
      onState: handleComposerFeedback,
    });
    if (outcome && outcome.kind === "blocked") {
      if (composerOpen() && state.composer === composer) {
        composer.pending = false;
        composer.savingVisible = false;
        composer.acknowledged = false;
        composer.uncertain = true;
        composer.blocked = true;
        composer.reconciled = false;
        composer.error =
          "We couldn’t confirm the previous save. Check the file before trying again.";
        flushCaptureDraft();
        if (state.connected) setStatus("Connected — uncertain capture");
        setStale(
          "Capture outcome is uncertain. Reload and inspect the vault before retrying; do not resubmit blindly. We couldn’t confirm the save. Check the file before trying again."
        );
        announceAssertive(composer.error);
        syncEngineState();
        updateComposerUi();
      }
      return outcome;
    }
    if (outcome && outcome.kind === "suppressed") {
      composer.pending = Boolean(
        state.composer === composer && commandDispatcher.isPending("composer")
      );
      announce("A save is already in progress.");
      updateComposerUi();
      return outcome;
    }
    if (config.keepOpen === false) return outcome;
    return outcome;
  }

  function renderComposerModal() {
    if (!modalRoot) return;
    const composer = state.composer;
    if (!composer) {
      modalRoot.replaceChildren();
      return;
    }
    const previous = doc.activeElement;
    let focusKey = state.modalFocusKey || null;
    state.modalFocusKey = null;
    const previousInside = Boolean(previous && nodeContains(modalRoot, previous));
    if (!focusKey && previousInside && typeof previous.getAttribute === "function") {
      focusKey = previous.getAttribute("data-focus-key");
    }
    const previousSelectionStart =
      previous && typeof previous.selectionStart === "number" ? previous.selectionStart : null;
    const previousSelectionEnd =
      previous && typeof previous.selectionEnd === "number" ? previous.selectionEnd : null;
    modalRoot.replaceChildren();
    composer.ui = { resumeOffer: null, stateSelect: null, prioritySelect: null };
    const layer = element("div", "exp-picker-layer exp-composer-layer");
    const scrim = element("div", "exp-scrim");
    scrim.setAttribute("aria-hidden", "true");
    scrim.addEventListener("click", () => requestComposerClose("pointer"));
    layer.append(scrim);
    const dialog = element("div", "exp-picker exp-display-dialog exp-composer");
    dialog.setAttribute("id", "composer-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "composer-heading");
    dialog.setAttribute("aria-describedby", "composer-status");
    dialog.setAttribute("data-width", "640");
    layer.append(dialog);
    const register = (node, key) => {
      node.setAttribute("data-focus-key", key);
      return node;
    };
    if (composer.confirmClose) {
      const header = element("div", "exp-display-header");
      header.append(element("h2", "exp-detail-heading", "Save this capture?"));
      dialog.append(header);
      const body = element("div", "exp-display-body");
      body.append(
        element(
          "p",
          "exp-field-hint",
          "This capture is not saved to the vault yet. Save the draft on this device, discard it or continue editing."
        )
      );
      body.append(
        element(
          "p",
          "exp-composer-draft-preview",
          composer.title || "(empty title)"
        )
      );
      dialog.append(body);
      const actions = element("div", "exp-form-actions exp-composer-guard-actions");
      const saveDraft = register(
        element("button", "exp-btn exp-btn-primary exp-btn-sm", "Save draft"),
        "composer:save-draft"
      );
      saveDraft.type = "button";
      saveDraft.setAttribute("id", "composer-save-draft");
      saveDraft.addEventListener("click", () => saveComposerDraftAndClose());
      const discard = register(
        element("button", "exp-btn exp-btn-ghost exp-btn-sm", "Discard"),
        "composer:discard-draft"
      );
      discard.type = "button";
      discard.setAttribute("id", "composer-discard");
      discard.addEventListener("click", () => discardComposerDraftAndClose());
      const continueEditing = register(
        element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Continue editing"),
        "composer:continue"
      );
      continueEditing.type = "button";
      continueEditing.setAttribute("id", "composer-continue");
      continueEditing.addEventListener("click", () => {
        composer.confirmClose = false;
        state.modalFocusKey = "composer:title";
        renderComposerModal();
        syncBackgroundInert();
      });
      actions.append(discard, continueEditing, saveDraft);
      dialog.append(actions);
      modalRoot.append(layer);
      const target = registerFocusTarget(focusKey, saveDraft);
      if (target && typeof target.focus === "function") target.focus();
      return;
    }
    const header = element("div", "exp-display-header exp-composer-header");
    const heading = element("h2", "exp-detail-heading", relativeComposerHeading(composer.relative));
    heading.setAttribute("id", "composer-heading");
    header.append(heading);
    const close = register(
      element("button", "exp-modal-close exp-icon-btn exp-icon-btn-24", ""),
      "composer:close"
    );
    close.type = "button";
    close.setAttribute("id", "composer-close");
    close.setAttribute("aria-label", "Close task composer");
    close.setAttribute("title", "Close");
    if (ExpDom && typeof ExpDom.icon === "function") {
      close.append(ExpDom.icon(doc, "close", { size: 16 }));
    } else {
      close.textContent = "Close";
    }
    close.addEventListener("click", () => requestComposerClose("pointer"));
    header.append(close);
    dialog.append(header);
    const body = element("div", "exp-display-body exp-composer-body");
    const existingDraft =
      composer.resumeDraftId && Array.isArray(state.drafts)
        ? state.drafts.find((draft) => draft.id === composer.resumeDraftId)
        : null;
    if (existingDraft) {
      const offer = element("div", "exp-composer-resume");
      offer.setAttribute("id", "composer-resume-offer");
      const summary = Modules.composer
        ? Modules.composer.resumeSummary(existingDraft, now().getTime())
        : "Resume draft";
      offer.append(element("p", "exp-field-hint", summary));
      const resume = element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Resume draft");
      resume.type = "button";
      resume.setAttribute("id", "composer-resume");
      resume.setAttribute("data-focus-key", "composer:resume");
      resume.addEventListener("click", () => applyCaptureDraftToComposer(existingDraft));
      offer.append(resume);
      body.append(offer);
      composer.ui = { ...(composer.ui || {}), resumeOffer: offer };
    }
    const titleLabel = element("label", "exp-field-label", "Title");
    titleLabel.setAttribute("for", "composer-title");
    const titleInput = register(element("input", "exp-input exp-composer-title"), "composer:title");
    titleInput.setAttribute("id", "composer-title");
    titleInput.type = "text";
    titleInput.value = composer.title || "";
    titleInput.setAttribute("autocomplete", "off");
    titleInput.setAttribute("spellcheck", "false");
    titleInput.setAttribute("aria-describedby", "composer-status composer-error");
    titleInput.addEventListener("input", (event) => {
      if (!composerOpen() || state.composer !== composer) return;
      composer.title = (event && event.target ? event.target : titleInput).value || "";
      if (composer.title && composer.resumeDraftId) {
        composer.resumeOfferDismissed = true;
      }
      composerEdited();
    });
    titleInput.addEventListener("compositionstart", () => {
      composer.composing = true;
    });
    titleInput.addEventListener("compositionupdate", () => {
      composer.composing = true;
    });
    titleInput.addEventListener("compositionend", () => {
      composer.composing = false;
      if (!composerOpen() || state.composer !== composer) return;
      composer.title = titleInput.value || "";
      composerEdited();
    });
    titleInput.addEventListener("keydown", (event) => {
      if (!event || !composerOpen() || state.composer !== composer) return;
      if (
        composer.composing ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.which === 229 ||
        (engine && typeof engine.isComposing === "function" && engine.isComposing())
      ) {
        return;
      }
      if (
        event.key === "Enter" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey
      ) {
        if (typeof event.preventDefault === "function") event.preventDefault();
        submitComposer();
      }
    });
    body.append(titleLabel, titleInput);
    const destinationLabel = element("label", "exp-field-label", "Destination");
    destinationLabel.setAttribute("for", "composer-destination");
    const destinationRow = element("div", "exp-field exp-composer-destination");
    const entries = Array.isArray(state.captureFiles) ? state.captureFiles : [];
    const destinationSelect = register(
      element("select", "exp-input exp-composer-destination-select"),
      "composer:destination"
    );
    destinationSelect.setAttribute("id", "composer-destination");
    destinationSelect.setAttribute("aria-describedby", "composer-destination-preview composer-missing-destination");
    if (!composer.destination) {
      const placeholder = element("option", "", "Choose an existing Org file…");
      placeholder.setAttribute("value", "");
      destinationSelect.append(placeholder);
    }
    for (const entry of entries) {
      const option = element("option", "", entry.path);
      option.setAttribute("value", entry.path);
      destinationSelect.append(option);
    }
    destinationSelect.value = composer.destination || "";
    destinationSelect.addEventListener("change", () => {
      if (!composerOpen() || state.composer !== composer) return;
      const next = destinationSelect.value || "";
      if (!next) return;
      composer.destination = next;
      composer.requestedDestination = next;
      composer.missingDestination = null;
      persistCapturePath(next);
      const file = composerFileFor(next);
      if (composer.relative && composer.relative.anchorPath && next !== composer.relative.anchorPath) {
        composer.relative = null;
        composer.defaultStateValue = "";
        composer.notice = `Relative position cleared; tasks will be added at the end of ${next}.`;
      }
      if (composer.stateValue) {
        const active = file && Array.isArray(file.active_states) ? file.active_states : [];
        if (active.length > 0 && !active.includes(composer.stateValue)) {
          composer.stateValue = "";
          composer.notice = `State reset for ${next}.`;
        }
      }
      composer.destinationError = "";
      composer.error = "";
      if (composer.phase === "failed") composer.phase = "idle";
      state.modalFocusKey = "composer:destination";
      renderComposerModal();
      syncBackgroundInert();
      syncComposerLayer();
      scheduleCaptureDraftSave();
    });
    destinationRow.append(destinationLabel, destinationSelect);
    const missing = element("p", "exp-field-error exp-composer-missing");
    missing.setAttribute("id", "composer-missing-destination");
    missing.setAttribute("role", "alert");
    missing.hidden = true;
    destinationRow.append(missing);
    body.append(destinationRow);
    if (composer.relative) {
      const position = element(
        "p",
        "exp-field-hint exp-composer-placement",
        Modules.composer
          ? Modules.composer.placementSummary({
              placement: composer.relative.placement,
              anchorTitle: composer.relative.anchorTitle,
            })
          : ""
      );
      position.setAttribute("id", "composer-placement");
      body.append(position);
    }
    const propertiesToggle = register(
      element("button", "exp-btn exp-btn-ghost exp-btn-sm exp-composer-properties-toggle", ""),
      "composer:properties-toggle"
    );
    propertiesToggle.type = "button";
    propertiesToggle.setAttribute("id", "composer-properties-toggle");
    propertiesToggle.setAttribute("aria-expanded", String(Boolean(composer.propertiesOpen)));
    propertiesToggle.setAttribute("aria-controls", "composer-properties");
    propertiesToggle.textContent = composer.propertiesOpen ? "Hide fields" : "More fields";
    propertiesToggle.addEventListener("click", () => {
      if (!composerOpen() || state.composer !== composer) return;
      composer.propertiesOpen = !composer.propertiesOpen;
      state.modalFocusKey = composer.propertiesOpen
        ? "composer:state"
        : "composer:properties-toggle";
      renderComposerModal();
      syncBackgroundInert();
    });
    body.append(propertiesToggle);
    if (composer.propertiesOpen) {
      const fields = element("div", "exp-composer-properties");
      fields.setAttribute("id", "composer-properties");
      const destinationFile = composerFileFor(composer.destination);
      const activeStates =
        destinationFile && Array.isArray(destinationFile.active_states)
          ? destinationFile.active_states.slice()
          : [];
      const defaultState = Modules.composer
        ? composer.relative
          ? Modules.composer.relativeDefaultState({
              file: destinationFile,
              placement: composer.relative.placement,
              intent: composer.relative.intent,
              anchorState: composer.relative.anchorState,
              anchorTerminal: composer.relative.anchorTerminal,
            })
          : Modules.composer.managedDefaultState(destinationFile)
        : null;
      const stateLabel = element("label", "exp-field-label", "State");
      stateLabel.setAttribute("for", "composer-state");
      const stateSelect = register(
        element("select", "exp-input exp-composer-state"),
        "composer:state"
      );
      stateSelect.setAttribute("id", "composer-state");
      const quickOption = element(
        "option",
        "",
        defaultState ? `Default (${defaultState})` : "Default (automatic)"
      );
      quickOption.setAttribute("value", "");
      stateSelect.append(quickOption);
      for (const state of activeStates) {
        const option = element("option", "", state);
        option.setAttribute("value", state);
        stateSelect.append(option);
      }
      stateSelect.value = composer.stateValue || "";
      stateSelect.addEventListener("change", () => {
        if (!composerOpen() || state.composer !== composer) return;
        composer.stateValue = stateSelect.value || "";
        composer.notice = "";
        composerEdited();
        updateComposerUi();
      });
      const stateField = element("div", "exp-field");
      stateField.append(stateLabel, stateSelect);
      fields.append(stateField);
      const priorityLabel = element("label", "exp-field-label", "Priority");
      priorityLabel.setAttribute("for", "composer-priority");
      const prioritySelect = register(
        element("select", "exp-input exp-composer-priority"),
        "composer:priority"
      );
      prioritySelect.setAttribute("id", "composer-priority");
      for (const priority of Modules.composer.PRIORITIES) {
        const option = element("option", "", priority.label);
        option.setAttribute("value", priority.value);
        prioritySelect.append(option);
      }
      prioritySelect.value = composer.priority || "";
      prioritySelect.addEventListener("change", () => {
        if (!composerOpen() || state.composer !== composer) return;
        composer.priority = prioritySelect.value || "";
        composer.notice = "";
        composerEdited();
        updateComposerUi();
      });
      const priorityField = element("div", "exp-field");
      priorityField.append(priorityLabel, prioritySelect);
      fields.append(priorityField);
      fields.append(
        element(
          "p",
          "exp-field-hint",
          "Setting State or Priority switches to managed create and allocates one fresh UUIDv7 ID."
        )
      );
      body.append(fields);
      composer.ui = { ...(composer.ui || {}), stateSelect, prioritySelect };
    }
    const error = element("p", "exp-field-error exp-composer-error");
    error.setAttribute("id", "composer-error");
    error.setAttribute("role", "alert");
    error.hidden = true;
    body.append(error);
    const status = element("p", "exp-field-hint exp-composer-status");
    status.setAttribute("id", "composer-status");
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    body.append(status);
    const recovery = element("div", "exp-composer-recovery");
    recovery.setAttribute("id", "composer-recovery");
    recovery.hidden = true;
    const reloadButton = element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Reload latest");
    reloadButton.type = "button";
    reloadButton.setAttribute("id", "composer-reload");
    reloadButton.setAttribute("data-focus-key", "composer:reload");
    reloadButton.addEventListener("click", () => reloadComposerTarget());
    const openMatch = element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Open task");
    openMatch.type = "button";
    openMatch.setAttribute("id", "composer-open-match");
    openMatch.setAttribute("data-focus-key", "composer:open-match");
    openMatch.hidden = true;
    openMatch.addEventListener("click", () => {
      const match = composer.possibleMatch;
      if (!match || !match.id) return;
      clearCaptureDraft();
      closeComposer({ restoreFocus: false });
      if (isPaged()) {
        navigate(Modules.workspace.idPath(match.id));
      } else {
        const node = currentNodes().find(
          (candidate) => candidate && candidate.id && String(candidate.id) === String(match.id)
        );
        if (node) {
          selectNode(node);
          if (!focusNodeByKey(nodeKey(node))) focusActiveOrView();
        } else {
          announce("Task is not in the current view after reload.");
        }
      }
    });
    const copyButton = element("button", "exp-btn exp-btn-ghost exp-btn-sm", "Copy text");
    copyButton.type = "button";
    copyButton.setAttribute("id", "composer-copy");
    copyButton.addEventListener("click", () => copyText(composer.title || "", "Capture text"));
    recovery.append(openMatch, reloadButton, copyButton);
    body.append(recovery);
    dialog.append(body);
    const footer = element("div", "exp-composer-footer");
    footer.setAttribute("id", "composer-footer");
    const preview = element("p", "exp-composer-destination-preview");
    preview.setAttribute("id", "composer-destination-preview");
    const footerSummary = element("div", "exp-composer-footer-summary");
    const draftStatus = element("span", "exp-field-hint exp-composer-draft-status");
    draftStatus.setAttribute("id", "composer-draft-status");
    draftStatus.setAttribute("role", "status");
    footerSummary.append(preview, draftStatus);
    const actions = element("div", "exp-form-actions exp-composer-actions");
    const cancel = element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Cancel");
    cancel.type = "button";
    cancel.setAttribute("id", "composer-cancel");
    cancel.addEventListener("click", () => requestComposerClose("pointer"));
    const submit = register(
      element("button", "exp-btn exp-btn-primary", "Create"),
      "composer:submit"
    );
    submit.type = "button";
    submit.setAttribute("id", "composer-submit");
    submit.addEventListener("click", () => submitComposer());
    actions.append(cancel, submit);
    footer.append(footerSummary, actions);
    dialog.append(footer);
    composer.ui = {
      dialog,
      titleInput,
      destinationSelect,
      propertiesToggle,
      preview,
      missing,
      status,
      error,
      recovery,
      openMatch,
      reloadButton,
      copyButton,
      draftStatus,
      submit,
      closeButton: close,
      cancelButton: cancel,
      resumeOffer: composer.ui && composer.ui.resumeOffer ? composer.ui.resumeOffer : null,
      stateSelect: composer.ui && composer.ui.stateSelect ? composer.ui.stateSelect : null,
      prioritySelect: composer.ui && composer.ui.prioritySelect ? composer.ui.prioritySelect : null,
    };
    modalRoot.append(layer);
    updateComposerUi();
    let target = null;
    if (focusKey) target = findElementByFocusKey(modalRoot, focusKey);
    if (!target && !previousInside) target = titleInput;
    if (!target) target = titleInput;
    if (target && typeof target.focus === "function") {
      target.focus();
      if (
        previousSelectionStart !== null &&
        target.tagName === "INPUT"
      ) {
        const length = String(target.value || "").length;
        const start = Math.min(Math.max(0, previousSelectionStart), length);
        const end = Math.min(
          Math.max(start, previousSelectionEnd === null ? start : previousSelectionEnd),
          length
        );
        if (typeof target.setSelectionRange === "function") {
          try {
            target.setSelectionRange(start, end);
          } catch (error) {
            // Selection restore is best effort for minimal DOM doubles.
          }
        }
      }
    }
  }

  function registerFocusTarget(focusKey, fallback) {
    if (focusKey) {
      const found = findElementByFocusKey(modalRoot, focusKey);
      if (found) return found;
    }
    return fallback || findElementByFocusKey(modalRoot, "composer:title") || null;
  }

  function bulkPreviewDetailsNode(dialog) {
    const preview = dialog.preview;
    if (!preview) return null;
    const wrapper = element("div", "exp-bulk-preview");
    const counts = preview.counts || { changed: 0, unchanged: 0, refused: 0 };
    const summary = element(
      "p",
      "exp-bulk-summary",
      `${preview.targetCount} selected · ${counts.changed} changed · ${counts.unchanged} unchanged · ${counts.refused} refused · ${preview.changedFiles ? preview.changedFiles.length : 0} ${preview.changedFiles && preview.changedFiles.length === 1 ? "file" : "files"} affected`
    );
    summary.setAttribute("role", "status");
    wrapper.append(summary);
    if (dialog.scopeLabel) {
      wrapper.append(element("p", "exp-field-hint exp-bulk-scope", `Scope: ${dialog.scopeLabel}`));
    }
    if (dialog.snapshotRevision) {
      wrapper.append(
        element(
          "p",
          "exp-field-hint exp-bulk-revision",
          `Targets frozen at view revision ${dialog.snapshotRevision}. Preview is read-only and writes no Org bytes.`
        )
      );
    }
    if (preview.destructive) {
      wrapper.append(
        element(
          "p",
          "exp-field-hint exp-bulk-fallback-note",
          "After applying, focus falls back to the next surviving task, group header or empty-view heading."
        )
      );
    }
    if (Array.isArray(preview.warnings) && preview.warnings.length > 0) {
      const list = element("ul", "exp-bulk-warnings");
      list.setAttribute("role", "list");
      for (const warning of preview.warnings) list.append(element("li", "exp-field-error", String(warning)));
      wrapper.append(list);
    }
    const targetsDetails = element("details", "exp-bulk-targets");
    const targetsSummary = element(
      "summary",
      "",
      `${preview.targetCount} selected ${preview.targetCount === 1 ? "target" : "targets"} and preview status`
    );
    targetsDetails.append(targetsSummary);
    const targetList = element("ul", "exp-bulk-target-list");
    for (const item of preview.items || []) {
      const statusLabel =
        item.status === "changed"
          ? "changed"
          : item.status === "unchanged"
            ? "unchanged"
            : "refused";
      const line = `${item.title} (${item.id}) · ${item.path || "(unknown file)"} — ${statusLabel}${
        item.reason ? `: ${item.reason}` : ""
      }`;
      const li = element("li", `exp-bulk-target exp-bulk-target-${item.status}`, line);
      li.setAttribute("data-preview-status", item.status);
      targetList.append(li);
    }
    targetsDetails.append(targetList);
    wrapper.append(targetsDetails);
    const filesWrap = element("div", "exp-bulk-files");
    for (const file of preview.files || []) {
      const section = element("section", "exp-bulk-file");
      const heading = element("h3", "exp-bulk-file-heading", String(file.path || "(unknown file)"));
      section.append(heading);
      const predicted = file.after_revision
        ? ` → predicted ${file.after_revision}`
        : file.combinedMultiItem
          ? " → predicted after revision shown per item (multi-item file preview)"
          : "";
      const meta = `${file.changed ? "changed" : "unchanged"} · revision ${file.revision || "unknown"}${predicted}`;
      section.append(element("p", "exp-field-hint exp-bulk-file-meta", meta));
      if (file.combinedMultiItem && Array.isArray(file.items) && file.items.length > 0) {
        const itemRevisions = file.items
          .map((entry) => `${entry.title || entry.id}: ${entry.after_revision || "unknown"}`)
          .join("; ");
        section.append(
          element(
            "p",
            "exp-field-hint exp-bulk-file-item-revisions",
            `${file.itemCount} items touch this file; per-item predicted revisions: ${itemRevisions}`
          )
        );
      }
      if (Array.isArray(file.hunks) && file.hunks.length > 0) {
        for (const hunk of file.hunks) {
          const hunkNode = element("div", "exp-bulk-hunk");
          hunkNode.setAttribute("data-before-start", String(hunk.before_start === undefined ? "" : hunk.before_start));
          hunkNode.setAttribute("data-before-end", String(hunk.before_end === undefined ? "" : hunk.before_end));
          hunkNode.setAttribute("data-item-id", String(hunk.itemId || ""));
          hunkNode.append(
            element(
              "p",
              "exp-field-hint exp-bulk-hunk-location",
              `${hunk.itemTitle || hunk.itemId || "item"} · replace bytes ${hunk.before_start}–${hunk.before_end} with ${hunk.after_start}–${hunk.after_end}`
            )
          );
          const beforeText = String(hunk.before === undefined || hunk.before === null ? "" : hunk.before);
          const afterText = String(hunk.after === undefined || hunk.after === null ? "" : hunk.after);
          const hunkSideLines = (text) => {
            if (!text) return [];
            const parts = text.split("\n");
            if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
            return parts;
          };
          const lines = [];
          for (const line of hunkSideLines(beforeText)) lines.push(`-${line}`);
          for (const line of hunkSideLines(afterText)) lines.push(`+${line}`);
          const pre = element("pre", "exp-bulk-hunk-diff", lines.join("\n"));
          pre.setAttribute("aria-label", "Exact preview replacement");
          hunkNode.append(pre);
          section.append(hunkNode);
        }
      } else if (file.changed) {
        section.append(element("p", "exp-field-hint", "File revision changes without line hunks."));
      }
      filesWrap.append(section);
    }
    if ((preview.files || []).length === 0) {
      filesWrap.append(element("p", "exp-field-hint", "No files are affected by this preview."));
    }
    wrapper.append(filesWrap);
    return wrapper;
  }

  function buildSelectionDialogContent(registerFocus) {
    const dialog = state.selectionDialog;
    if (!dialog) return null;
    const node = element("div", "exp-picker exp-bulk-dialog exp-selection-dialog");
    node.id = "selection-scope-dialog";
    node.setAttribute("role", "alertdialog");
    node.setAttribute("aria-modal", "true");
    node.setAttribute("data-kind", dialog.kind);
    const isConfirm = dialog.kind === "confirm-scope";
    node.setAttribute("aria-labelledby", isConfirm ? "selection-scope-title" : "selection-loaded-title");
    node.setAttribute("aria-describedby", isConfirm ? "selection-scope-message" : "selection-loaded-message");
    node.setAttribute("data-width", "460");
    const heading = element(
      "h2",
      "exp-detail-heading",
      isConfirm
        ? `Select all ${dialog.total} results?`
        : `Select only the ${dialog.loadedCount} loaded results?`
    );
    heading.id = isConfirm ? "selection-scope-title" : "selection-loaded-title";
    node.append(heading);
    const message = element(
      "p",
      "exp-field-hint",
      isConfirm
        ? `This selects all ${dialog.total} results in ${dialog.scopeLabel}, including unloaded pages, at one vault revision. Hidden archived or out-of-filter tasks are not selected. ${
            dialog.loadedCount < dialog.total
              ? `${dialog.loadedCount} results are currently loaded; remaining pages will be resolved read-only before selection.`
              : ""
          }`
        : `Could not resolve all ${dialog.total} matching results at one revision: ${dialog.reason} Select only the ${dialog.loadedCount} loaded results instead? Unloaded and out-of-scope tasks will not be selected.`
    );
    message.id = isConfirm ? "selection-scope-message" : "selection-loaded-message";
    node.append(message);
    const actions = element("div", "exp-form-actions exp-modal-actions");
    const cancel = registerFocus(
      element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Cancel"),
      isConfirm ? "selection:cancel" : "selection:loaded-cancel"
    );
    cancel.type = "button";
    cancel.id = isConfirm ? "selection-scope-cancel" : "selection-loaded-cancel";
    cancel.addEventListener("click", () => confirmSelectionDialog(false));
    const accept = registerFocus(
      element(
        "button",
        "exp-btn exp-btn-primary exp-btn-sm",
        dialog.busy
          ? "Resolving…"
          : isConfirm
            ? `Select all ${dialog.total} results`
            : `Select ${dialog.loadedCount} loaded`
      ),
      isConfirm ? "selection:confirm" : "selection:loaded-confirm"
    );
    accept.type = "button";
    accept.id = isConfirm ? "selection-scope-confirm" : "selection-loaded-confirm";
    if (dialog.busy) {
      accept.disabled = true;
      accept.setAttribute("disabled", "");
      accept.setAttribute("aria-disabled", "true");
      accept.setAttribute("data-pending", "true");
      accept.setAttribute("aria-busy", "true");
    } else {
      accept.addEventListener("click", () => confirmSelectionDialog(true));
    }
    actions.append(cancel, accept);
    node.append(actions);
    return node;
  }

  function buildBulkDialogContent(registerFocus) {
    const dialog = state.bulkDialog;
    if (!dialog || !Modules.bulk) return null;
    const bulk = Modules.bulk;
    const action = bulk.action(dialog.actionId);
    if (!action) return null;
    const targets = dialog.targets || [];
    const count = targets.length;
    const noun = count === 1 ? "task" : "tasks";
    const phase = dialog.phase;
    const dialogNode = element("div", "exp-picker exp-bulk-dialog");
    dialogNode.id = "bulk-dialog";
    dialogNode.setAttribute("role", "dialog");
    dialogNode.setAttribute("aria-modal", "true");
    dialogNode.setAttribute("aria-labelledby", "bulk-dialog-title");
    dialogNode.setAttribute("data-phase", phase);
    dialogNode.setAttribute("data-action-id", action.id);
    if (action.destructive || action.command === "node.delete") {
      dialogNode.classList.add("exp-bulk-destructive");
    }
    let title = bulk.actionHeading(action, targets);
    if (phase === "previewing") title = `Previewing ${action.label.toLowerCase()} for ${count} ${noun}`;
    if (phase === "applying" || phase === "refreshing") {
      title = `Applying ${action.label.toLowerCase()} to ${count} ${noun}`;
    }
    if (phase === "result") {
      const receiptCounts = bulk.countReceipts(dialog.receipts || []);
      title =
        receiptCounts.unknown > 0
          ? "Batch outcome uncertain"
          : receiptCounts.rejected > 0 || receiptCounts.unattempted > 0
            ? "Batch stopped with receipts"
            : `${action.label} applied`;
    }
    const heading = element("h2", "exp-detail-heading", title);
    heading.id = "bulk-dialog-title";
    heading.setAttribute("tabindex", "-1");
    registerFocus(heading, "bulk:heading");
    dialogNode.append(heading);
    const statusMessage = dialog.errorMessage || dialog.staleMessage || "";
    if (statusMessage && phase !== "result") {
      const alert = element(
        "p",
        "exp-field-error exp-bulk-status-message",
        statusMessage
      );
      alert.id = "bulk-status-message";
      alert.setAttribute("role", "alert");
      alert.setAttribute("aria-live", "assertive");
      dialogNode.append(alert);
    }
    if (phase === "pick") {
      const current = bulk.currentValues(action, targets);
      const currentLine = element(
        "p",
        "exp-field-hint exp-bulk-current",
        `Current: ${current.text}`
      );
      if (current.mixed) {
        currentLine.setAttribute("data-mixed", "true");
        currentLine.append(element("span", "exp-bulk-mixed", " · Mixed"));
      }
      dialogNode.append(currentLine);
      const fieldLabel = element("label", "exp-field-label", action.label);
      fieldLabel.setAttribute("for", "bulk-input");
      dialogNode.append(fieldLabel);
      let input;
      if (action.kind === "choice" || action.kind === "status") {
        input = element("select", "exp-input exp-bulk-input");
        input.id = "bulk-input";
        input.setAttribute("data-bulk-input", action.field);
        input.setAttribute("aria-label", action.label);
        const placeholder = element(
          "option",
          "",
          current.mixed ? "Mixed — choose a value" : "Choose a value"
        );
        placeholder.value = "";
        placeholder.disabled = true;
        if (!dialog.value) placeholder.selected = true;
        input.append(placeholder);
        const choices =
          action.kind === "status"
            ? bulk.statusChoices(
                targets.map((target) => target.node),
                state.workspace && Array.isArray(state.workspace.files) ? state.workspace.files : []
              )
            : action.choices || [];
        for (const choice of choices) {
          const option = element("option", "", choice.label);
          option.value = choice.value;
          input.append(option);
        }
        input.value = dialog.value || "";
        input.addEventListener("change", () => {
          dialog.value = input.value;
          dialog.error = null;
          dialog.errorMessage = "";
        });
      } else {
        const placeholders = {
          tags: "local-tag, another",
          scheduled: "YYYY-MM-DD or <YYYY-MM-DD Day HH:MM>",
          deadline: "YYYY-MM-DD or <YYYY-MM-DD Day HH:MM>",
          effort: "H:MM",
        };
        input = element("input", "exp-input exp-bulk-input");
        input.id = "bulk-input";
        input.type = "text";
        input.value = dialog.value || "";
        input.setAttribute("autocomplete", "off");
        input.setAttribute("spellcheck", "false");
        input.setAttribute("data-bulk-input", action.field);
        input.setAttribute(
          "aria-label",
          action.field === "tags" ? "Edit local labels" : action.label
        );
        input.setAttribute("placeholder", placeholders[action.field] || "");
        input.addEventListener("input", () => {
          dialog.value = input.value;
          dialog.error = null;
          dialog.errorMessage = "";
        });
      }
      input.setAttribute("aria-describedby", "bulk-input-error");
      input.setAttribute("data-focus-key", "bulk:input");
      input.addEventListener("compositionstart", () => {
        dialog.composing = true;
      });
      input.addEventListener("compositionupdate", () => {
        dialog.composing = true;
      });
      input.addEventListener("compositionend", () => {
        dialog.composing = false;
        dialog.value = input.value;
      });
      input.addEventListener("keydown", (event) => {
        if (!event || event.key !== "Enter") return;
        if (
          dialog.composing ||
          event.isComposing ||
          event.keyCode === 229 ||
          event.which === 229 ||
          (engine && typeof engine.isComposing === "function" && engine.isComposing())
        ) {
          return;
        }
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        if (typeof event.preventDefault === "function") event.preventDefault();
        submitBulkPicker(dialog);
      });
      dialogNode.append(input);
      registerFocus(input, "bulk:input");
      const hints = {
        status: "Choose the workflow status applied to every selected task; invalid states are refused by preview.",
        priority: "Choosing a value sets the same priority on every selected task. Mixed values are shown above.",
        energy: "Choosing a value sets the same energy on every selected task. Inheritance stays unchanged until applied.",
        tags: "Replaces local labels on every selected task; inherited labels stay locked.",
        scheduled: "Enter YYYY-MM-DD, today, tomorrow, +Nd, a weekday or an Org timestamp.",
        deadline: "Enter YYYY-MM-DD, today, tomorrow, +Nd, a weekday or an Org timestamp.",
        effort: "Use H:MM, such as 0:45 or 1:30.",
      };
      if (hints[action.field]) {
        dialogNode.append(element("p", "exp-field-hint", hints[action.field]));
      }
      if (dialog.error) {
        const errorNode = element("p", "exp-field-error", dialog.error);
        errorNode.id = "bulk-input-error";
        errorNode.setAttribute("role", "alert");
        dialogNode.append(errorNode);
      } else {
        const errorHidden = element("p", "exp-field-error", "");
        errorHidden.id = "bulk-input-error";
        errorHidden.hidden = true;
        errorHidden.setAttribute("hidden", "");
        dialogNode.append(errorHidden);
      }
      const actions = element("div", "exp-form-actions exp-modal-actions");
      const cancel = registerFocus(
        element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Cancel"),
        "bulk:cancel"
      );
      cancel.type = "button";
      cancel.id = "bulk-cancel";
      cancel.addEventListener("click", () => closeBulkDialog({ restoreFocus: true }));
      const previewButton = registerFocus(
        element(
          "button",
          "exp-btn exp-btn-primary exp-btn-sm",
          `Preview ${count} ${noun}`
        ),
        "bulk:preview"
      );
      previewButton.type = "button";
      previewButton.id = "bulk-preview-submit";
      previewButton.addEventListener("click", () => {
        runBulkPreview(dialog);
      });
      actions.append(cancel, previewButton);
      dialogNode.append(actions);
      return dialogNode;
    }
    if (phase === "previewing") {
      dialogNode.append(
        element(
          "p",
          "exp-field-hint exp-bulk-reading",
          `Running read-only command.preview for all ${count} selected ${noun}; no Org bytes are written.`
        )
      );
      const actions = element("div", "exp-form-actions exp-modal-actions");
      const cancel = registerFocus(
        element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Cancel"),
        "bulk:cancel"
      );
      cancel.type = "button";
      cancel.id = "bulk-cancel";
      cancel.addEventListener("click", () => closeBulkDialog({ restoreFocus: true }));
      actions.append(cancel);
      dialogNode.append(actions);
      return dialogNode;
    }
    if (phase === "applying" || phase === "refreshing") {
      dialogNode.append(
        element(
          "p",
          "exp-field-hint exp-bulk-reading",
          phase === "refreshing"
            ? "Batch accepted; refreshing the current vault before showing receipts. Selection stays frozen."
            : "Applying through batch.apply; no optimistic vault values are shown."
        )
      );
      const pending = element(
        "p",
        "exp-bulk-pending",
        dialog.savingVisible ? "Saving…" : "Applying…"
      );
      pending.setAttribute("role", "status");
      pending.setAttribute("aria-live", "polite");
      dialogNode.append(pending);
      const actions = element("div", "exp-form-actions exp-modal-actions");
      const apply = registerFocus(
        element(
          "button",
          "exp-btn exp-btn-primary exp-btn-sm",
          dialog.savingVisible ? "Saving…" : "Applying…"
        ),
        "bulk:apply"
      );
      apply.type = "button";
      apply.id = "bulk-apply";
      apply.disabled = true;
      apply.setAttribute("disabled", "");
      apply.setAttribute("data-pending", "true");
      apply.setAttribute("aria-busy", "true");
      apply.setAttribute("aria-disabled", "true");
      actions.append(apply);
      dialogNode.append(actions);
      return dialogNode;
    }
    if (phase === "preview" || phase === "stale") {
      if (phase === "stale" && !dialog.preview) {
        dialogNode.append(
          element(
            "p",
            "exp-field-hint",
            "The selection is preserved. Reload the latest vault bytes to compute a fresh exact preview; nothing was written."
          )
        );
      }
      const details = bulkPreviewDetailsNode(dialog);
      if (details) dialogNode.append(details);
      if (phase === "preview" && dialog.preview && dialog.preview.requiresIdentityConfirm) {
        const confirmWrap = element("div", "exp-bulk-identity");
        const preview = dialog.preview;
        const files = preview.changedFiles || [];
        const samples = preview.items.slice(0, 5).map((item) => `${item.title} (${item.id})`);
        const summary = `${action.label} ${preview.targetCount} ${bulkNoun(preview.targetCount)} across ${files.length} ${
          files.length === 1 ? "file" : "files"
        }: ${samples.join("; ")}${preview.targetCount > 5 ? `; +${preview.targetCount - 5} more` : ""} · Files: ${files.join(", ") || "none"}`;
        confirmWrap.append(element("p", "exp-field-hint exp-bulk-identity-summary", summary));
        const label = element("label", "exp-field-label", `Confirm ${action.label.toLowerCase()} ${preview.targetCount} ${bulkNoun(preview.targetCount)}`);
        label.setAttribute("for", "bulk-confirm-identity");
        const checkbox = registerFocus(
          element("input", "exp-bulk-identity-checkbox"),
          "bulk:confirm-identity"
        );
        checkbox.id = "bulk-confirm-identity";
        checkbox.type = "checkbox";
        checkbox.checked = Boolean(dialog.confirmIdentity);
        checkbox.addEventListener("change", () => {
          confirmBulkIdentity(dialog, checkbox.checked);
        });
        confirmWrap.append(label, checkbox);
        dialogNode.append(confirmWrap);
      }
      const actions = element("div", "exp-form-actions exp-modal-actions");
      const cancel = registerFocus(
        element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Cancel"),
        "bulk:cancel"
      );
      cancel.type = "button";
      cancel.id = "bulk-cancel";
      cancel.addEventListener("click", () => closeBulkDialog({ restoreFocus: true }));
      actions.append(cancel);
      if (phase === "stale") {
        const reload = registerFocus(
          element("button", "exp-btn exp-btn-primary exp-btn-sm", "Reload latest"),
          "bulk:reload"
        );
        reload.type = "button";
        reload.id = "bulk-reload";
        reload.addEventListener("click", () => {
          reloadBulkAfterStale(dialog);
        });
        actions.append(reload);
      } else {
        if (action.requiresInput) {
          const back = registerFocus(
            element("button", "exp-btn exp-btn-ghost exp-btn-sm", "Back"),
            "bulk:back"
          );
          back.type = "button";
          back.id = "bulk-back";
          back.addEventListener("click", () => {
            dialog.phase = "pick";
            dialog.error = null;
            dialog.errorMessage = "";
            dialog.staleMessage = "";
            state.modalFocusKey = "bulk:input";
            renderModal();
          });
          actions.append(back);
        }
        const reason = bulkPreviewApplyDisabledReason(dialog);
        const applyLabel = action.destructive
          ? `${action.label} ${count} ${noun}`
          : `Apply to ${count} ${noun}`;
        const apply = registerFocus(
          element("button", "exp-btn exp-btn-primary exp-btn-sm exp-bulk-apply", applyLabel),
          "bulk:apply"
        );
        apply.type = "button";
        apply.id = "bulk-apply";
        apply.setAttribute("data-reason", reason || "");
        if (reason) {
          apply.disabled = true;
          apply.setAttribute("disabled", "");
          apply.setAttribute("aria-disabled", "true");
          apply.setAttribute("title", reason);
          apply.setAttribute("aria-label", `${applyLabel} (${reason})`);
          actions.append(apply);
          const reasonLine = element("p", "exp-field-hint exp-bulk-apply-reason", reason);
          reasonLine.id = "bulk-apply-reason";
          reasonLine.setAttribute("role", "status");
          dialogNode.append(actions, reasonLine);
        } else {
          apply.addEventListener("click", () => {
            applyBulkDialog(dialog);
          });
          actions.append(apply);
          dialogNode.append(actions);
        }
        return dialogNode;
      }
      dialogNode.append(actions);
      return dialogNode;
    }
    if (phase === "result") {
      const receipts = Array.isArray(dialog.receipts) ? dialog.receipts : [];
      const receiptCounts = bulk.countReceipts(receipts);
      const summary = `${receiptCounts.applied} applied (${receiptCounts.changed} changed, ${receiptCounts.unchanged} unchanged) · ${receiptCounts.rejected} rejected · ${receiptCounts.unattempted} not attempted · ${receiptCounts.unknown} unknown`;
      const summaryNode = element("p", "exp-bulk-receipt-summary", summary);
      summaryNode.setAttribute("role", "status");
      summaryNode.setAttribute("aria-live", "polite");
      dialogNode.append(summaryNode);
      if (dialog.staleMessage) {
        const alert = element("p", "exp-field-error exp-bulk-status-message", dialog.staleMessage);
        alert.id = "bulk-status-message";
        alert.setAttribute("role", "alert");
        alert.setAttribute("aria-live", "assertive");
        dialogNode.append(alert);
      }
      const list = element("ul", "exp-bulk-receipts");
      list.setAttribute("role", "list");
      list.setAttribute("aria-label", "Per-item batch receipts");
      for (const receipt of receipts) {
        let statusText = "Unknown outcome";
        if (receipt.status === "applied") {
          statusText = receipt.changed ? "Applied" : "Applied (no change)";
        } else if (receipt.status === "rejected") {
          statusText = `Rejected: ${receipt.reason || "refused"}`;
        } else if (receipt.status === "unattempted") {
          statusText = `Not attempted: ${receipt.reason || "stopped before this item"}`;
        } else if (receipt.status === "unknown") {
          statusText = `Unknown outcome: ${receipt.reason || "check the file"}`;
        }
        const li = element(
          "li",
          `exp-bulk-receipt exp-bulk-receipt-${receipt.status}`,
          `${receipt.title} (${receipt.id}) · ${receipt.path || "(unknown file)"} — ${statusText}`
        );
        li.setAttribute("data-receipt-status", receipt.status);
        li.setAttribute("data-receipt-id", String(receipt.id || ""));
        list.append(li);
      }
      dialogNode.append(list);
      if (dialog.preview) {
        const details = bulkPreviewDetailsNode(dialog);
        if (details) dialogNode.append(details);
      }
      if (dialog.historyOutcome && dialog.historyOutcome.warning) {
        const warningNode = element(
          "p",
          "exp-field-error exp-bulk-history-warning",
          dialog.historyOutcome.warning
        );
        warningNode.id = "bulk-history-warning";
        warningNode.setAttribute("role", "status");
        dialogNode.append(warningNode);
      }
      const actions = element("div", "exp-form-actions exp-modal-actions");
      const close = registerFocus(
        element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Close"),
        "bulk:close"
      );
      close.type = "button";
      close.id = "bulk-close";
      close.addEventListener("click", () => closeBulkDialog({ restoreFocus: true }));
      if (dialog.staleMessage || dialog.uncertain || dialog.refreshFailed) {
        const reload = registerFocus(
          element("button", "exp-btn exp-btn-primary exp-btn-sm", "Reload latest"),
          "bulk:reload"
        );
        reload.type = "button";
        reload.id = "bulk-reload";
        reload.addEventListener("click", () => {
          reloadBulkAfterResult(dialog);
        });
        actions.append(reload);
      }
      if (dialog.historyEntryId) {
        const top = historyStore ? historyStore.peekUndo() : null;
        if (top && String(top.id) === String(dialog.historyEntryId)) {
          const undo = registerFocus(
            element("button", "exp-btn exp-btn-ghost exp-btn-sm", "Undo"),
            "bulk:undo"
          );
          undo.type = "button";
          undo.id = "bulk-undo";
          undo.addEventListener("click", () => undoBulkResult(dialog));
          actions.append(undo);
        }
      }
      actions.append(close);
      dialogNode.append(actions);
      return dialogNode;
    }
    return dialogNode;
  }

  function bulkNoun(count) {
    return count === 1 ? "task" : "tasks";
  }

  function renderModal() {
    if (!modalRoot) return;
    if (composerOpen()) {
      renderComposerModal();
      return;
    }
    if (state.structurePicker) {
      renderStructurePicker();
      return;
    }
    if (
      state.keymapDialogs.length > 0 &&
      !state.displayModal &&
      !state.saveViewModal &&
      !state.completeConfirm &&
      !state.deleteConfirm &&
      !state.bulkDialog &&
      !state.selectionDialog
    ) {
      renderKeymapModal();
      return;
    }
    const previous = doc.activeElement;
    let focusKey = state.modalFocusKey || null;
    state.modalFocusKey = null;
    const previousSelectionStart =
      previous && typeof previous.selectionStart === "number" ? previous.selectionStart : null;
    const previousSelectionEnd =
      previous && typeof previous.selectionEnd === "number" ? previous.selectionEnd : null;
    if (!focusKey && previous && typeof modalRoot.contains === "function" && modalRoot.contains(previous)) {
      focusKey = typeof previous.getAttribute === "function" ? previous.getAttribute("data-focus-key") : null;
    }
    modalRoot.replaceChildren();
    if (
      !state.displayModal &&
      !state.saveViewModal &&
      !state.completeConfirm &&
      !state.deleteConfirm &&
      !state.bulkDialog &&
      !state.selectionDialog
    ) {
      return;
    }
    const focusTargets = [];
    const registerFocus = (node, key) => {
      node.setAttribute("data-focus-key", key);
      focusTargets.push(node);
      return node;
    };
    const layer = element("div", "exp-picker-layer");
    const scrim = element("div", "exp-scrim");
    scrim.setAttribute("aria-hidden", "true");
    scrim.addEventListener("click", () => {
      if (!engine) return;
      engine.invoke("modal.cancel", {
        source: "pointer",
        target: engine.targetFor("modal.cancel", 1),
        args: {},
      });
    });
    layer.append(scrim);
    if (state.deleteConfirm) {
      layer.append(buildDeleteConfirmDialog(registerFocus));
    } else if (state.completeConfirm) {
      const pending = state.completeConfirm;
      const dialog = element("div", "exp-picker exp-confirm-dialog exp-complete-confirm");
      dialog.setAttribute("role", "alertdialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("aria-labelledby", "complete-confirm-title");
      dialog.setAttribute("aria-describedby", "complete-confirm-message");
      dialog.setAttribute("data-width", "400");
      const heading = element("h2", "exp-detail-heading", "Complete parent task?");
      heading.id = "complete-confirm-title";
      dialog.append(heading);
      const count = Number(pending.count) || 0;
      const message = element(
        "p",
        "exp-field-hint",
        `“${pending.title}” has ${count} open sub-${count === 1 ? "task" : "tasks"}. Completing this task changes only the parent; its sub-tasks stay open.`
      );
      message.id = "complete-confirm-message";
      dialog.append(message);
      if (Array.isArray(pending.titles) && pending.titles.length > 0) {
        const list = element("ul", "exp-subtask-list exp-complete-confirm-subtasks");
        for (const title of pending.titles) list.append(element("li", "", String(title)));
        if (count > pending.titles.length) {
          list.append(element("li", "exp-more-label", `+${count - pending.titles.length} more`));
        }
        dialog.append(list);
      }
      const actions = element("div", "exp-form-actions exp-modal-actions");
      const cancel = registerFocus(
        element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Cancel"),
        "complete:cancel"
      );
      cancel.type = "button";
      cancel.id = "complete-parent-cancel";
      cancel.addEventListener("click", () => resolveCompleteConfirm(false));
      const accept = registerFocus(
        element("button", "exp-btn exp-btn-primary exp-btn-sm", "Complete parent"),
        "complete:confirm"
      );
      accept.type = "button";
      accept.id = "complete-parent-confirm";
      accept.addEventListener("click", () => {
        resolveCompleteConfirm(true);
      });
      actions.append(cancel, accept);
      dialog.append(actions);
      layer.append(dialog);
    } else if (state.bulkDialog) {
      const dialog = buildBulkDialogContent(registerFocus);
      if (dialog) layer.append(dialog);
    } else if (state.selectionDialog) {
      const dialog = buildSelectionDialogContent(registerFocus);
      if (dialog) layer.append(dialog);
    } else if (state.displayModal) {
      const display = Modules.workspace.normalizeDisplay(state.display);
      const dialog = element("div", "exp-picker exp-display-dialog");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("aria-label", "Display options");
      dialog.setAttribute("data-width", "340");
      const header = element("div", "exp-display-header");
      header.append(element("h2", "exp-detail-heading", "Display options"));
      const close = registerFocus(
        element("button", "exp-btn exp-btn-ghost exp-btn-sm exp-modal-close", "Close"),
        "display:close"
      );
      close.type = "button";
      close.addEventListener("click", () => {
        if (!engine) return;
        engine.invoke("modal.cancel", {
          source: "pointer",
          target: engine.targetFor("modal.cancel", 1),
          args: {},
        });
      });
      header.append(close);
      dialog.append(header);
      const addOptionRow = (heading, keyPrefix, options, selectedValue, onSelect, disabledReason) => {
        const section = element("div", "exp-display-row");
        section.append(element("h3", "exp-overline", heading));
        const buttons = element("div", "exp-display-options");
        for (const option of options) {
          const key = `${keyPrefix}:${option.value}`;
          const button = registerFocus(
            element("button", "exp-btn exp-btn-ghost exp-btn-sm exp-display-option", option.label),
            key
          );
          button.type = "button";
          button.setAttribute("aria-pressed", String(option.value === selectedValue));
          if (disabledReason) {
            button.disabled = true;
            button.setAttribute("title", disabledReason);
            button.setAttribute("aria-label", `${option.label} (${disabledReason})`);
          } else if (onSelect) {
            button.addEventListener("click", () => {
              state.modalFocusKey = key;
              onSelect(option.value);
            });
          }
          buttons.append(button);
        }
        section.append(buttons);
        if (disabledReason) section.append(element("p", "exp-field-hint", disabledReason));
        dialog.append(section);
      };
      addOptionRow("Layout", "display:layout", [
        { value: "list", label: "List" },
        { value: "board", label: "Board" },
      ], currentLayout() === "board" ? "board" : "list", null, "Layout changes use Mod-B or the List/Board layout buttons.");
      addOptionRow("Grouping", "display:group", Modules.workspace.DISPLAY_GROUP_OPTIONS, display.group || (state.workspace.spec ? state.workspace.spec.group || "none" : "none"), (value) => {
        applyDisplayChange({ ...display, group: value }, { closeModal: false });
        renderModal();
      });
      addOptionRow("Ordering", "display:sort", Modules.workspace.DISPLAY_SORT_OPTIONS, display.sort || (state.workspace.spec ? state.workspace.spec.sort || "priority" : "priority"), (value) => {
        applyDisplayChange({ ...display, sort: value }, { closeModal: false });
        renderModal();
      });
      addOptionRow("Direction", "display:direction", [
        { value: "asc", label: "Ascending" },
        { value: "desc", label: "Descending" },
      ], display.direction || (state.workspace.spec ? state.workspace.spec.direction || "asc" : "asc"), (value) => {
        applyDisplayChange(
          {
            ...display,
            sort: display.sort || (state.workspace.spec && state.workspace.spec.sort) || "priority",
            direction: value,
          },
          { closeModal: false }
        );
        renderModal();
      });
      const propsSection = element("div", "exp-display-row");
      propsSection.append(element("h3", "exp-overline", "Display properties"));
      const propList = element("div", "exp-display-options");
      for (const prop of Modules.workspace.DISPLAY_PROPERTIES) {
        const key = `display:prop:${prop.key}`;
        const button = registerFocus(
          element("button", "exp-btn exp-btn-ghost exp-btn-sm exp-display-option", prop.label),
          key
        );
        button.type = "button";
        button.setAttribute("aria-pressed", String(Boolean(display.props[prop.key])));
        button.addEventListener("click", () => {
          state.modalFocusKey = key;
          applyDisplayChange(
            {
              ...display,
              props: { ...display.props, [prop.key]: !display.props[prop.key] },
            },
            { closeModal: false }
          );
          renderModal();
        });
        propList.append(button);
      }
      propsSection.append(propList);
      dialog.append(propsSection);
      for (const disabled of Modules.workspace.DISABLED_DISPLAY_OPTIONS) {
        const row = element("div", "exp-display-row");
        const button = registerFocus(
          element("button", "exp-btn exp-btn-ghost exp-btn-sm exp-display-option", disabled.label),
          `display:disabled:${disabled.key}`
        );
        button.type = "button";
        button.disabled = true;
        button.setAttribute("aria-disabled", "true");
        button.setAttribute("title", disabled.reason);
        row.append(button, element("p", "exp-field-hint", disabled.reason));
        dialog.append(row);
      }
      const reset = registerFocus(
        element("button", "exp-btn exp-btn-secondary exp-btn-sm", "Reset display overrides"),
        "display:reset"
      );
      reset.type = "button";
      reset.addEventListener("click", () => {
        state.modalFocusKey = "display:reset";
        applyDisplayChange(Modules.workspace.defaultDisplay(), { closeModal: false });
        renderModal();
      });
      dialog.append(reset);
      dialog.append(element("p", "exp-field-hint", "Display overrides are device-local and never write Org files. Unsupported options stay disabled with a reason."));
      layer.append(dialog);
    } else if (state.saveViewModal) {
      const dialog = element("div", "exp-picker exp-display-dialog");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-modal", "true");
      dialog.setAttribute("aria-label", "Save view");
      dialog.setAttribute("data-width", "360");
      const header = element("div", "exp-display-header");
      const heading = element("div", "exp-display-heading");
      heading.append(ExpDom.icon(doc, "save-view", { size: 16 }));
      heading.append(element("h2", "exp-detail-heading", "Save view on this device"));
      header.append(heading);
      const close = registerFocus(
        element("button", "exp-btn exp-btn-ghost exp-btn-sm exp-modal-close", "Close"),
        "save:close"
      );
      close.type = "button";
      close.addEventListener("click", () => {
        if (!engine) return;
        engine.invoke("modal.cancel", {
          source: "pointer",
          target: engine.targetFor("modal.cancel", 1),
          args: {},
        });
      });
      header.append(close);
      dialog.append(header);
      const fieldLabel = element("label", "exp-field-label", "View label");
      fieldLabel.setAttribute("for", "save-view-label");
      const input = registerFocus(element("input", "exp-input"), "save:input");
      input.id = "save-view-label";
      input.type = "text";
      input.value = state.saveViewModal.value || "";
      input.maxLength = 80;
      input.setAttribute("autocomplete", "off");
      const error = element("p", "exp-field-error");
      error.setAttribute("role", "alert");
      error.hidden = true;
      const save = registerFocus(
        element("button", "exp-btn exp-btn-primary exp-btn-sm", "Save device-local view"),
        "save:submit"
      );
      save.type = "button";
      const submit = () => {
        const validation = Modules.workspace.validateSavedViewLabel(input.value, [
          ...state.savedViews,
          ...Modules.workspace.VIEW_TAB_ORDER.map((id) => ({
            label: Modules.workspace.BUILTIN_VIEWS[id].label,
            builtin: true,
          })),
        ]);
        if (!validation.ok) {
          error.textContent = validation.error;
          error.hidden = false;
          if (typeof input.focus === "function") input.focus();
          return;
        }
        const saved = buildSavedViewEntry(validation.label, state.saveViewModal.spec, state.workspace ? state.workspace.layout : "list");
        const duplicateLabel = state.savedViews.some(
          (entry) => entry.label.trim().toLowerCase() === saved.label.trim().toLowerCase()
        );
        if (duplicateLabel) {
          error.textContent = "A saved view already uses that label.";
          error.hidden = false;
          return;
        }
        state.savedViews.push(saved);
        persistSavedViews();
        state.saveViewModal = null;
        closeModal({ restoreFocus: true });
        announce(`Saved view “${saved.label}” on this device only. Not synced.`);
        navigate(Modules.workspace.savedViewPath(saved.id));
      };
      save.addEventListener("click", submit);
      input.addEventListener("keydown", (event) => {
        if (!event || event.key !== "Enter") return;
        if (
          event.isComposing ||
          event.keyCode === 229 ||
          event.which === 229 ||
          (engine && typeof engine.isComposing === "function" && engine.isComposing())
        ) {
          return;
        }
        if (typeof event.preventDefault === "function") event.preventDefault();
        submit();
      });
      dialog.append(fieldLabel, input, error);
      dialog.append(element("p", "exp-field-hint", "This device only · Not synced. Saving a view never writes to Org or the vault."));
      dialog.append(save);
      layer.append(dialog);
    }
    modalRoot.append(layer);
    if (focusKey) {
      let target = focusTargets.find(
        (node) => typeof node.getAttribute === "function" && node.getAttribute("data-focus-key") === focusKey
      );
      if (target && target.disabled) {
        target =
          focusTargets.find((node) => node && !node.disabled && node.getAttribute) ||
          null;
      }
      if (target && typeof target.focus === "function") {
        target.focus();
        if (
          previousSelectionStart !== null &&
          target.tagName === "INPUT" &&
          typeof target.setSelectionRange === "function"
        ) {
          const length = String(target.value || "").length;
          const start = Math.min(Math.max(0, previousSelectionStart), length);
          const end = Math.min(
            Math.max(start, previousSelectionEnd === null ? start : previousSelectionEnd),
            length
          );
          target.setSelectionRange(start, end);
        }
      }
    }
  }

  async function fetchRevisionProbe() {
    try {
      const response = await rpc("view.query", {
        query: "archived:false",
        limit: 1,
        today: localIsoDate(),
      });
      if (response && (response.snapshot_revision || response.known_revision)) {
        state.snapshotRevision = response.snapshot_revision || response.known_revision;
      }
    } catch (error) {
      if (error instanceof RpcFailure && error.code === -32601) {
        throw error;
      }
      if (!(error instanceof RpcFailure)) throw error;
    }
  }

  async function handleRoute(options) {
    if (!isPaged()) return false;
    const config = options || {};
    clearComposerFeedback();
    if (titleEditorActive() && !config.allowDuringEdit) {
      const previousUrl =
        state.route && (state.route.url || `${state.route.path || ""}${state.route.search || ""}`);
      if (config.reason === "popstate" && previousUrl) {
        restoreRouteLocation(previousUrl);
      }
      blockSelectionWhileEditing("Finish or cancel title editing before changing routes.");
      return false;
    }
    cancelFilterDebounce();
    state.filterError = null;
    state.filterComposing = false;
    const reload = Boolean(config.reload);
    let route = currentLocationRoute();
    if (route.kind === "root") {
      const target = readLastRoute();
      writeLocation(target, true);
      route = currentLocationRoute();
    }
    const previousRoute = state.route;
    const previousPath = previousRoute ? previousRoute.path : null;
    const pathChanged = previousPath !== route.path;
    const routeScopeChanged =
      Boolean(previousRoute) &&
      (pathChanged ||
        previousRoute.kind !== route.kind ||
        previousRoute.viewId !== route.viewId ||
        previousRoute.name !== route.name ||
        previousRoute.tab !== route.tab ||
        (previousRoute.filter || "") !== (route.filter || ""));
    if (routeScopeChanged) {
      const reason = pathChanged ? "the view changed" : "the view query or filter changed";
      if (!invalidateQueryScopedState(reason)) {
        if (config.reason === "popstate" && previousRoute && previousRoute.url) {
          restoreRouteLocation(previousRoute.url);
        }
        return false;
      }
    }
    state.route = route;
    state.filterText = route.filter || "";
    if (pathChanged) {
      state.detailSeq += 1;
      state.viewSeq += 1;
      state.loadMoreSeq += 1;
      state.loadingMore = false;
      setTitleFeedback("");
      clearLifecycleFeedback();
      dismissLifecycleToast();
      closeViewMenu({ restoreFocus: false });
      state.viewError = null;
      state.detailError = null;
      state.detail = null;
      state.detailLoading = false;
      state.selectedKey = null;
      clearSelectionState();
      closePeekForRoute();
      closeModal({ restoreFocus: false });
      cancelSearchDebounce();
    }
    state.display = Modules.workspace.normalizeDisplay(state.displayOverrides[displayKeyForRoute(route)]);
    updateActiveNav();
    if (pathChanged && engine && engine.topLayer && engine.topLayer() && engine.topLayer().kind === "modal") {
      engine.closeLayer({ restoreFocus: false });
    }
    if (route.kind === "view" || route.kind === "query" || route.kind === "tag" || (route.kind === "my-work" && route.tab !== "activity") || route.kind === "saved-view") {
      const spec = Modules.workspace.routeQuerySpec(route, state.savedViews);
      if (!spec) {
        state.workspace = null;
        state.detail = null;
        state.detailError = null;
        if (isPaged()) renderDrafts();
        applyPagedChrome();
        renderPagedView();
        return;
      }
      if (route.kind === "my-work" && route.tab === "triage" && spec) {
        spec.notice = "My Work Triage tab mirrors the Triage intake queue; notifications live at /inbox.";
      }
      await loadViewQuery(spec, { keepSelection: !pathChanged, reload });
    } else if (route.kind === "my-work" && route.tab === "activity") {
      state.workspace = null;
      applyPagedChrome();
      renderPagedView();
      renderPagedFilterBar();
    } else if (route.kind === "detail") {
      applyPagedChrome();
      await loadDetailTarget({ id: route.orgId }, { reload });
    } else if (route.kind === "key") {
      applyPagedChrome();
      await loadDetailTarget({ key: route.key }, { reload });
    } else if (route.kind === "search") {
      state.search.q = route.q || "";
      state.search.scope = route.scope || "vault";
      if (!reload) {
        state.search.hits = [];
        state.search.total = 0;
        state.search.error = null;
        state.search.loading = false;
        state.search.hasMore = false;
        state.search.nextCursor = null;
        state.search.truncated = false;
      }
      applyPagedChrome();
      renderPagedFilterBar();
      renderSearchView();
      if (state.search.q.trim()) await runSearch({ append: false, reload });
      else {
        const input = view && view.querySelector ? view.querySelector("#search-input") : null;
        if (input && typeof input.focus === "function" && !pathChanged) input.focus();
      }
    } else if (route.kind === "conflicts") {
      state.workspace = null;
      applyPagedChrome();
      renderPagedFilterBar();
      renderPagedView();
      await loadDiagnostics({ background: false });
      applyPagedChrome();
    } else if (route.kind === "settings" || route.kind === "views" || route.kind === "inbox" || route.kind === "placeholder" || route.kind === "not-found" || route.kind === "help") {
      state.workspace = null;
      await refreshDiagnostics({ reload });
      applyPagedChrome();
      renderPagedFilterBar();
      renderPagedView();
      if (route.kind === "help") openHelp();
    } else if (route.kind === "saved-view") {
      state.workspace = null;
      applyPagedChrome();
      renderPagedFilterBar();
      renderPagedView();
    }
    if (isPaged()) renderDrafts();
    updateActiveNav();
    if (!config.initial) rememberLastRoute(route.url);
  }

  function hasPagedRouteError(route) {
    if (route.kind === "view" || route.kind === "query" || route.kind === "tag" || (route.kind === "my-work" && route.tab !== "activity") || route.kind === "saved-view") {
      return Boolean(state.viewError);
    }
    if (route.kind === "detail" || route.kind === "key") return Boolean(state.detailError);
    if (route.kind === "search") return Boolean(state.search.error);
    if (route.kind === "conflicts") return Boolean(state.diagnostics.error);
    return false;
  }

  async function reloadCurrentRoute() {
    if (!isPaged()) return reloadVault();
    setTitleFeedback("");
    clearLifecycleFeedback();
    clearComposerFeedback();
    dismissLifecycleToast();
    const route = currentLocationRoute();
    state.route = route;
    state.filterText = route.filter || state.filterText || "";
    if (engine && engine.topLayer && engine.topLayer() && engine.topLayer().kind === "modal") {
      closeModal({ restoreFocus: false });
    }
    state.reloadError = null;
    state.reloading = true;
    reloadButton.disabled = true;
    setStatus("Reloading…");
    let readOk = true;
    try {
      await rpc("system.ping");
      state.connected = true;
        if (vaultEditingAllowed()) {
        await fetchRetryScope();
      }
      if (route.kind !== "conflicts") {
        readOk = (await refreshDiagnostics({ reload: true })) && readOk;
      }
      if (route.kind === "view" || route.kind === "query" || route.kind === "tag" || (route.kind === "my-work" && route.tab !== "activity") || route.kind === "saved-view") {
        const spec = Modules.workspace.routeQuerySpec(route, state.savedViews);
        if (spec) {
          readOk = (await loadViewQuery(spec, { keepSelection: true, reload: true })) && readOk;
          if (state.peekOpen && currentPeekFrame()) {
            const detailReloaded = await loadPeekDetailFrame(currentPeekFrame(), { reload: true });
            if (!detailReloaded) readOk = false;
          }
        }
      } else if (route.kind === "detail") {
        readOk = (await loadDetailTarget({ id: route.orgId }, { reload: true })) && readOk;
        if (state.peekOpen && currentPeekFrame()) {
          const detailReloaded = await loadPeekDetailFrame(currentPeekFrame(), { reload: true });
          if (!detailReloaded) readOk = false;
        }
      } else if (route.kind === "key") {
        readOk = (await loadDetailTarget({ key: route.key }, { reload: true })) && readOk;
        if (state.peekOpen && currentPeekFrame()) {
          const detailReloaded = await loadPeekDetailFrame(currentPeekFrame(), { reload: true });
          if (!detailReloaded) readOk = false;
        }
      } else if (route.kind === "search") {
        state.search.q = route.q || state.search.q;
        state.search.scope = route.scope || "vault";
        readOk = (await runSearch({ append: false, reload: true })) && readOk;
      } else {
        await handleRoute({ reason: "reload", reload: true });
      }
      const routeError = hasPagedRouteError(route);
      const failed = !state.connected || !readOk || Boolean(state.reloadError) || routeError;
      if (failed) {
        setStale("Reload failed; showing the last loaded vault data. It may be stale. Use Reload to retry.");
        if (state.connected) setStatus("Connected — reload failed");
        else setStatus(`Disconnected: ${state.reloadError || "reload failed"}`);
      } else {
        state.stale = false;
        state.staleReason = "";
        state.editNotice = "";
        setStale(null);
        setStatus("Connected");
      }
      applyPagedChrome();
      renderPagedFilterBar();
      if (failed) return false;
      commandDispatcher.reconcile();
      clearHistoryFeedback();
      if (!composerMutationPending() || composerBlocked()) {
        await syncCaptureStateAfterReload();
      }
      syncEngineState();
      afterFieldReload();
      if (state.inlineEditor) {
        const valid = enforceInlineEditorValidity();
        if (!valid && state.inlineEditor) {
          state.inlineEditor.shouldFocus = true;
          syncInlineTitleEditorDom();
        }
      }
      return true;
    } catch (error) {
      state.reloadError = error && error.message ? error.message : "reload failed";
      state.connected = false;
      setStatus(`Disconnected: ${error.message}`);
      setStale("Reload failed; showing the last loaded vault data. It may be stale. Use Reload to retry.");
      return false;
    } finally {
      state.reloading = false;
      reloadButton.disabled = false;
      updatePagedControls();
    }
  }

  async function switchToFallback(message) {
    if (state.inlineEditor) {
      state.inlineEditor = null;
      restoreEditTitleHome();
    }
    state.fieldEditor = null;
    removeEditorLayers();
    state.mode = "fallback";
    state.fallbackNotice = message || "";
    state.workspace = null;
    state.detail = null;
    state.detailError = null;
    state.viewError = null;
    state.search = { ...state.search, hits: [], total: 0, loading: false, error: null, timer: null };
    if (modalRoot) modalRoot.replaceChildren();
    clearPeekState();
    syncPeekShell();
    state.stale = false;
    setStale(null);
    if (view) view.replaceChildren();
    try {
      await rpc("system.ping");
      await refreshSnapshot();
      if (state.fallbackNotice && vaultLabel) {
        vaultLabel.textContent += " · snapshot fallback";
      }
      setStatus("Connected");
    } catch (error) {
      state.connected = false;
      setStatus(`Disconnected: ${error.message}`);
      if (state.snapshot) setStale("Showing the last loaded vault data; it may be stale. Use Reload to retry.");
      updateEditPanel();
    }
  }

  async function connectPaged(route) {
    state.connected = true;
    state.attempted = true;
    loadDevicePreferences();
    state.route = route;
    state.filterText = route.filter || "";
    const priorStale = state.stale;
    const priorStaleReason = state.staleReason;
    state.stale = false;
    state.staleReason = "";
    applyPagedChrome();
    const viewRoute =
      route.kind === "view" ||
      route.kind === "query" ||
      route.kind === "tag" ||
      (route.kind === "my-work" && route.tab !== "activity") ||
      route.kind === "saved-view";
    if (!viewRoute) {
      try {
        await fetchRevisionProbe();
      } catch (error) {
        // Revision probe is best effort; reads still work without polling.
      }
    }
    let diagnosticsOk = true;
    if (route.kind !== "conflicts") diagnosticsOk = await refreshDiagnostics();
    await handleRoute({ initial: true });
    if (state.mode !== "paged") return;
    if (state.connected) {
      const ready =
        diagnosticsOk &&
        !titleEditorActive() &&
        !hasPagedRouteError(state.route || route);
      if (ready) {
        state.stale = false;
        state.staleReason = "";
        setStale(null);
        commandDispatcher.reconcile();
        clearHistoryFeedback();
        syncEngineState();
        setStatus("Connected");
        applyPagedChrome();
        renderPagedFilterBar();
      } else {
        if (priorStale) {
          setStale(priorStaleReason || "The loaded vault data may be stale. Reload before editing.");
        } else {
          updateEditPanel();
        }
        setStatus(state.stale ? "Connected — reload required" : "Connected");
      }
    }
    if (state.route) rememberLastRoute(state.route.url);
  }

  function setupKeyEngine() {
    platform = Modules.keys.normalizePlatform(
      win && win.navigator && (win.navigator.platform || win.navigator.userAgent)
    );
    registry = Modules.commands.createRegistry();
    keymap = Modules.keys.createKeymap({ registry, platform });
    state.keymapPrefs.baseline = keymap.exportDocument();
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
      const node = state.inlineEditor ? inlineEditorNode() : selectedNode();
      const original =
        top.data && top.data.original !== undefined
          ? top.data.original
          : node
            ? node.title
            : "";
      const draft = editTitle ? editTitle.value : "";
      if (state.inlineEditor && editTitle) {
        state.inlineEditor.draft = draft;
        if (
          typeof editTitle.selectionStart === "number" &&
          Number.isFinite(editTitle.selectionStart)
        ) {
          state.inlineEditor.selectionStart = editTitle.selectionStart;
          state.inlineEditor.selectionEnd =
            typeof editTitle.selectionEnd === "number" && Number.isFinite(editTitle.selectionEnd)
              ? editTitle.selectionEnd
              : editTitle.selectionStart;
          if (typeof editTitle.selectionDirection === "string") {
            state.inlineEditor.selectionDirection = editTitle.selectionDirection;
          }
        }
      }
      engine.updateTopLayerData({ draft, dirty: draft !== original });
      if (node) {
        const nodeId = itemId(node);
        if (draft !== original && draft !== "") {
          state.localDrafts.set(nodeId, draft);
          const base = state.editBases.get(nodeId);
          if (!base || Object.keys(base).length === 0) {
            const revision = revisionForNode(
              node,
              state.inlineEditor ? state.inlineEditor.surface : "auto"
            );
            if (revision) state.editBases.set(nodeId, { [node.path]: revision });
          }
          scheduleEditDraftSave(node, draft);
        } else {
          state.localDrafts.delete(nodeId);
          cancelDraftTimer();
          if (storage() && currentDraftStore()) clearEditDraft(nodeId);
        }
      }
    };
    if (editTitle && typeof editTitle.addEventListener === "function") {
      editTitle.addEventListener("input", syncEditorDraft);
      editTitle.addEventListener("keyup", captureInlineEditorSelection);
      editTitle.addEventListener("select", captureInlineEditorSelection);
      editTitle.addEventListener("click", captureInlineEditorSelection);
    }
    domAdapter = Modules.keys.attachDomAdapter({
      document: doc,
      engine,
      isNativeControl: (node) => {
        if (!node) return false;
        if (node === paletteFooter) return true;
        if (node.classList && typeof node.classList.contains === "function") {
          if (node.classList.contains("tab")) return true;
          if (node.classList.contains("node") || node.classList.contains("exp-board-card")) {
            return false;
          }
        }
        return Modules.keys.defaultIsNativeControl(node);
      },
    });
  }

  setupKeyEngine();

  function pointerInvoke(commandId, args) {
    if (!engine) return undefined;
    return engine.invoke(commandId, {
      source: "pointer",
      target: engine.targetFor(commandId, 1),
      args: args || {},
    });
  }

  if (searchTrigger && typeof searchTrigger.addEventListener === "function") {
    searchTrigger.addEventListener("click", () => {
      if (isPaged()) pointerInvoke("search.open");
    });
  }
  if (helpTrigger && typeof helpTrigger.addEventListener === "function") {
    helpTrigger.addEventListener("click", () => pointerInvoke("help.open"));
  }
  if (filterToggle && typeof filterToggle.addEventListener === "function") {
    filterToggle.addEventListener("click", () => {
      if (isPaged()) pointerInvoke("filter.focus");
    });
  }
  if (displayToggle && typeof displayToggle.addEventListener === "function") {
    displayToggle.addEventListener("click", () => {
      if (isPaged()) pointerInvoke("view.display.open");
    });
  }
  if (layoutListButton && typeof layoutListButton.addEventListener === "function") {
    layoutListButton.addEventListener("click", () => {
      if (isPaged()) selectPagedLayout("list");
    });
  }
  if (layoutBoardButton && typeof layoutBoardButton.addEventListener === "function") {
    layoutBoardButton.addEventListener("click", () => {
      if (isPaged()) selectPagedLayout("board");
    });
  }
  if (viewSearchButton && typeof viewSearchButton.addEventListener === "function") {
    viewSearchButton.addEventListener("click", () => {
      if (isPaged()) pointerInvoke("search.open");
    });
  }
  if (peekToggleButton && typeof peekToggleButton.addEventListener === "function") {
    peekToggleButton.addEventListener("click", () => {
      if (isPaged()) pointerInvoke("peek.toggle");
    });
  }

  function trapModalFocus(event) {
    if (!modalOverlayOpen()) return;
    if (!modalRoot) return;
    if (event.key !== "Tab") return;
    if (event.defaultPrevented) return;
    const controls = focusableElements(modalRoot).filter((node) => !node.disabled);
    if (controls.length === 0) return;
    if (typeof event.preventDefault === "function") event.preventDefault();
    cycleFocusWithin(controls, Boolean(event.shiftKey));
  }

  function findInternalAnchor(target) {
    let node = target;
    let depth = 0;
    while (node && depth < 12) {
      if (node.tagName === "A" && typeof node.getAttribute === "function") {
        const href = node.getAttribute("href");
        if (typeof href === "string") return { anchor: node, href };
      }
      node = node.parentNode || null;
      depth += 1;
    }
    return null;
  }

  function contextMenuNodeForTarget(target) {
    if (!target) return null;
    for (const [key, button] of state.nodeButtons) {
      if (button === target || nodeWithin(button, target)) {
        const found = currentNodes().find((node) => nodeKey(node) === key);
        if (found) return found;
      }
    }
    let current = target;
    let depth = 0;
    while (current && depth < 12) {
      if (current.id && state.nodeButtons.has(current.id)) {
        const found = currentNodes().find((node) => nodeKey(node) === current.id);
        if (found) return found;
      }
      if (typeof current.getAttribute === "function") {
        const dataId = current.getAttribute("data-id");
        if (dataId) {
          const found = currentNodes().find((node) => itemId(node) === String(dataId));
          if (found) return found;
        }
      }
      current = current.parentNode || null;
      depth += 1;
    }
    return null;
  }

  function isEditableEventTarget(target) {
    if (!target || typeof target !== "object") return false;
    if (target.isContentEditable) return true;
    if (typeof target.getAttribute === "function" && target.getAttribute("contenteditable") === "true") {
      return true;
    }
    const tag = String(target.tagName || target.nodeName || "").toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "OPTION";
  }

  function handleGlobalContextMenuShortcut(event) {
    if (!event) return;
    if (state.contextMenu) {
      handleContextMenuKeydown(event);
      return;
    }
    if (event.defaultPrevented) return;
    if (!isPaged() || isConflictsRoute()) return;
    const isMenuKey =
      event.key === "ContextMenu" ||
      ((event.key === "F10" || event.code === "F10") && event.shiftKey);
    if (!isMenuKey) return;
    if (isEditableEventTarget(event.target)) return;
    if (modalOverlayOpen()) return;
    if (paletteLayer && !paletteLayer.hidden) return;
    if (helpLayer && !helpLayer.hidden) return;
    if (engine && engine.topLayer && engine.topLayer() && engine.topLayer().kind !== "picker") return;
    let node = contextMenuNodeForTarget(doc.activeElement);
    if (!node) node = selectedNode();
    if (!node && state.selectedKeys.length > 0) {
      const first = orderedSelectedTargets()[0];
      node = first ? first.node : null;
    }
    if (!node) {
      node = visibleEntries()[0] ? visibleEntries()[0].node : null;
    }
    if (!node) return;
    if (typeof event.preventDefault === "function") event.preventDefault();
    openContextMenuForNode(node, {
      trigger: "keyboard",
      anchorTarget: doc.activeElement || event.target || null,
    });
  }

  if (view && typeof view.addEventListener === "function") {
    view.addEventListener("contextmenu", (event) => {
      if (!event || !isPaged() || isConflictsRoute()) return;
      if (modalOverlayOpen()) return;
      const node = contextMenuNodeForTarget(event.target);
      if (!node) return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      openContextMenuForNode(node, { trigger: "pointer", anchorTarget: event.target });
    });
  }

  if (typeof doc.addEventListener === "function") {
    doc.addEventListener("keydown", trapModalFocus);
    doc.addEventListener("keydown", handleGlobalContextMenuShortcut);
    doc.addEventListener("keydown", trapPeekFocus, true);
    doc.addEventListener(
      "pointerdown",
      () => {
        clearPostDragClickSuppression();
      },
      true
    );
    doc.addEventListener(
      "click",
      (event) => {
        if (!state.suppressClickAfterDrag) return;
        clearPostDragClickSuppression();
        if (event && typeof event.preventDefault === "function") event.preventDefault();
        if (event && typeof event.stopPropagation === "function") event.stopPropagation();
      },
      true
    );
    doc.addEventListener("click", (event) => {
      if (!isPaged() || !event || event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (typeof event.button === "number" && event.button !== 0) return;
      const found = findInternalAnchor(event.target);
      if (!found) return;
      if (found.anchor.target === "_blank" || found.anchor.hasAttribute && found.anchor.hasAttribute("download")) return;
      const path = found.href;
      if (!path || !path.startsWith("/") || path.startsWith("//") || path.startsWith("#")) return;
      const target = splitUrl(path);
      if (target.pathname.endsWith(".js") || target.pathname.endsWith(".css")) return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      navigate(path);
    });
  }
  if (win && typeof win.addEventListener === "function") {
    win.addEventListener("popstate", () => {
      if (!isPaged()) return;
      state.forcedLocation = null;
      handleRoute({ reason: "popstate" });
    });
  }
  if (modalRoot && typeof modalRoot.addEventListener === "function") {
    modalRoot.addEventListener("keydown", trapModalFocus);
  }

  connectButton.addEventListener("click", connectToVault);
  let tokenComposing = false;
  if (tokenInput && typeof tokenInput.addEventListener === "function") {
    tokenInput.addEventListener("compositionstart", () => {
      tokenComposing = true;
    });
    tokenInput.addEventListener("compositionend", () => {
      tokenComposing = false;
    });
    tokenInput.addEventListener("keydown", (event) => {
      if (!event || event.key !== "Enter" || event.repeat) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (
        tokenComposing ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.which === 229 ||
        (engine && typeof engine.isComposing === "function" && engine.isComposing())
      ) {
        return;
      }
      if (
        event.defaultPrevented ||
        (connectionGate && connectionGate.hidden) ||
        connectButton.disabled ||
        state.serviceUnavailable
      ) {
        return;
      }
      if (typeof event.preventDefault === "function") event.preventDefault();
      connectToVault();
    });
  }
  reloadButton.addEventListener("click", () =>
    dispatchPointerCommand(
      "vault.reload",
      { kind: "app", ids: [], viewId: state.activeView, count: 1 },
      {}
    )
  );
  for (const [button, commandId, direction] of [
    [historyUndoButton, "edit.undo", "undo"],
    [historyRedoButton, "edit.redo", "redo"],
  ]) {
    if (!button || typeof button.addEventListener !== "function") continue;
    button.addEventListener("click", () => {
      const reason = historyDisabledReason(direction);
      if (reason) {
        announce(reason);
        updateHistoryControls();
        return;
      }
      dispatchPointerCommand(
        commandId,
        { kind: "app", ids: [], count: 1 },
        {}
      );
    });
  }
  saveButton.addEventListener("click", () =>
    dispatchPointerCommand("node.edit_title", editTitleTarget(), {
      action: "commit",
    })
  );
  if (newTaskButton && typeof newTaskButton.addEventListener === "function") {
    newTaskButton.addEventListener("click", () => {
      if (newTaskButton.disabled) return;
      dispatchPointerCommand(
        "node.create",
        { kind: "app", ids: [], count: 1 },
        {}
      );
    });
  }
  for (const [button, commandId] of [
    [exportCsvButton, "view.exportCsv"],
    [exportMarkdownButton, "view.exportMarkdown"],
  ]) {
    if (!button || typeof button.addEventListener !== "function") continue;
    button.addEventListener("click", () => {
      closeViewMenu({ restoreFocus: true });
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
  if (viewOverflowButton && typeof viewOverflowButton.addEventListener === "function") {
    viewOverflowButton.addEventListener("click", () => {
      if (state.viewMenuOpen) closeViewMenu({ restoreFocus: true });
      else openViewMenu();
    });
  }
  if (viewMenuExport && typeof viewMenuExport.addEventListener === "function") {
    viewMenuExport.addEventListener("click", () => {
      if (!state.viewMenuOpen) return;
      if (state.viewMenuSubmenu) closeViewExportSubmenu({ restoreFocus: true });
      else openViewExportSubmenu();
    });
  }
  if (typeof doc.addEventListener === "function") {
    doc.addEventListener("keydown", handleViewMenuKeydown);
    doc.addEventListener("click", (event) => {
      if (!state.viewMenuOpen || !event) return;
      const target = event.target;
      if (
        nodeWithin(target, viewMenu) ||
        nodeWithin(target, viewOverflowButton)
      ) {
        return;
      }
      closeViewMenu({ restoreFocus: false });
    });
    doc.addEventListener("click", (event) => {
      if (!state.contextMenu || !event) return;
      if (contextMenuHost && (event.target === contextMenuHost || nodeWithin(event.target, contextMenuHost))) {
        return;
      }
      closeContextMenu({ restoreFocus: false });
    });
  }
  if (win && typeof win.addEventListener === "function") {
    win.addEventListener("resize", () => {
      if (state.viewMenuOpen) positionViewMenu();
      if (state.peekOpen) refreshPeekAfterResize();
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
      if (event.defaultPrevented) return;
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
        if (state.peekOpen) refreshPeekAfterResize();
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
  if (win && typeof win.addEventListener === "function") {
    win.addEventListener("storage", handleDraftStorageEvent);
  }
  if (win && typeof win.BroadcastChannel === "function") {
    try {
      draftChannel = new win.BroadcastChannel("exponential.web.drafts");
      if (draftChannel && typeof draftChannel.addEventListener === "function") {
        draftChannel.addEventListener("message", handleDraftBroadcast);
      } else if (draftChannel) {
        draftChannel.onmessage = handleDraftBroadcast;
      }
    } catch (error) {
      draftChannel = null;
    }
  }
  applySidebarState();
  updateShellControls();
  if (isConflictsRoute()) {
    if (conflictsNav) conflictsNav.setAttribute("aria-current", "page");
    updateConflictAttention(0);
    renderView();
  }
  if (launchToken) connectToVault();
  schedule(checkConnection, RECONNECT_INTERVAL_MS);

  return {
    state,
    connectToVault,
    reloadVault,
    saveTitle,
    recordAppliedMutation,
    checkConnection,
    engine,
    keymap,
    registry,
    paletteModel,
    domAdapter,
    dispatchCommand: dispatchPointerCommand,
    executeCommand,
    navigate,
    handleRoute,
    applyViewFilter,
    applyDisplayChange,
    runSearch,
    openDisplayDialog,
    reloadCurrentRoute,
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
