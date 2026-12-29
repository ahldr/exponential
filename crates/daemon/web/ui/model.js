import { createSignal } from "solid-js";
import { withDocumentWindow } from "./globals.js";

const INITIAL_SHELL = {
  sidebar: "expanded",
  drawerOpen: false,
  connection: "connecting",
  peekOpen: "closed",
  peekMode: "closed",
  statusText: "Not connected",
  vaultLabel: "",
  activePath: "",
  conflicts: {
    hidden: true,
    text: "",
    label: "0 findings",
    navLabel: "Conflicts and diagnostics",
  },
  commands: [],
  gateHidden: false,
  gateMessage: "",
  connectDisabled: false,
  reloadDisabled: true,
  newTask: {
    disabled: true,
    title: "Task composer is not available in this preview yet",
    reason: "Task composer is not available in this preview yet",
  },
  search: {
    disabled: true,
    title: "Global search requires the search query API",
  },
  help: {
    disabled: true,
    title: "Keyboard help is not available yet",
  },
  undo: {
    ariaDisabled: "true",
    title: "Not connected to the local service.",
    reason: "Not connected to the local service.",
  },
  redo: {
    ariaDisabled: "true",
    title: "Not connected to the local service.",
    reason: "Not connected to the local service.",
  },
  sidebarToggle: { label: "Open sidebar", expanded: "false" },
  inert: false,
  peekInert: false,
};

const INITIAL_BANNERS = {
  stale: "",
  title: "",
  historyBanner: { message: "", kind: "success", alert: false },
  composer: { message: "", kind: "success", actionLabel: "", actionId: "" },
  lifecycle: { message: "", kind: "info", alert: false },
  serviceUnavailable: false,
  updateAvailable: false,
};

const INITIAL_TITLE_INPUT = {
  context: "panel",
  nodeId: "",
  surface: "",
  draft: "",
  disabled: true,
  locked: false,
  busy: false,
};

const INITIAL_PALETTE = {
  open: false,
  commandLine: false,
  displayQuery: "",
  activeId: "",
  sections: [],
  noMatches: false,
  message: "",
  status: "",
};

const INITIAL_HELP = {
  open: false,
  query: "",
  remapText: "",
  groups: [],
  contextNotes: [],
  fixedKeys: [],
  layerKeys: [],
  browserConflicts: [],
  browserFallbacks: [],
};

const INITIAL_WORKSPACE_VIEW = null;

const INITIAL_SELECTION_TOOLBAR = {
  visible: false,
  count: 0,
  resultCount: 0,
  loadedCount: 0,
  actions: [],
  clearReason: "",
  pendingLabel: "",
  reasonLine: "",
};

const INITIAL_TITLE_PANEL = {
  hidden: true,
  selectionLabel: "",
  draft: "",
  disabled: true,
  saveDisabled: true,
  pending: false,
  awaitingRefresh: false,
  statusText: "",
  phase: "",
  showInput: true,
};

const INITIAL_DRAFTS = {
  visible: false,
  items: [],
  compare: null,
  storage: { hidden: true, text: "" },
};

const INITIAL_VIEW_CHROME = {
  view: { label: "", countHidden: true, countText: "", query: "" },
  tabs: [],
  activeTabId: null,
  controls: {
    favorite: { disabled: true, title: "Favorites are not available yet" },
    overflow: { disabled: false, expanded: false, title: "More view actions" },
    filter: {
      disabled: true,
      expanded: false,
      title: "Filter builder is not available yet",
    },
    display: {
      disabled: true,
      title: "Display options are not available yet",
    },
    layout: {
      listDisabled: true,
      listPressed: true,
      boardDisabled: true,
      boardPressed: false,
      title: "Layout switching requires view queries",
    },
    search: {
      disabled: true,
      title: "In-view search requires paged queries",
    },
    peek: {
      disabled: true,
      expanded: false,
      title: "Peek is not available until detail reads are wired",
    },
  },
  filterBar: {
    hidden: true,
    queryText: "",
    filterText: "",
    errorText: "",
    errorHidden: true,
    hasChip: false,
    chipInvalid: false,
    notice: "",
    canResetDisplay: false,
  },
  menu: {
    open: false,
    submenu: false,
    placement: "below",
    align: "start",
    exportDisabled: true,
    exportTitle: "Connect to the vault before exporting",
  },
  modeIndicator: { label: "NORMAL", pending: false },
};

const INITIAL_VIEW_MODALS = { display: null, saveView: null };

export function createUiModel(doc, win) {
  const wrap = (callback) => withDocumentWindow(doc, win, callback);
  const [shell, setShellState] = createSignal({ ...INITIAL_SHELL });
  const [banners, setBannersState] = createSignal({ ...INITIAL_BANNERS });
  const [toast, setToastSignal] = createSignal(null);
  const [announcement, setAnnouncement] = createSignal("");
  const [politeMessage, setPoliteMessage] = createSignal("");
  const [assertiveMessage, setAssertiveMessage] = createSignal("");
  const [titlePanel, setTitlePanelState] = createSignal({ ...INITIAL_TITLE_PANEL });
  const [titleInput, setTitleInputState] = createSignal({ ...INITIAL_TITLE_INPUT });
  const [inlineTitle, setInlineTitleSignal] = createSignal(null);
  const [palette, setPaletteSignal] = createSignal({ ...INITIAL_PALETTE });
  const [help, setHelpSignal] = createSignal({ ...INITIAL_HELP });
  const [keymap, setKeymapSignal] = createSignal(null);
  const [detail, setDetailSignal] = createSignal(null);
  const [peek, setPeekSignal] = createSignal(null);
  const [workspaceView, setWorkspaceViewSignal] = createSignal(INITIAL_WORKSPACE_VIEW);
  const [selectionToolbar, setSelectionToolbarSignal] = createSignal({
    ...INITIAL_SELECTION_TOOLBAR,
  });
  const [contextMenu, setContextMenuSignal] = createSignal(null);
  const [dialog, setDialogSignal] = createSignal(null);
  const [drafts, setDraftsSignal] = createSignal(INITIAL_DRAFTS);
  const [viewChrome, setViewChromeSignal] = createSignal(INITIAL_VIEW_CHROME);
  const [viewModals, setViewModalsSignal] = createSignal(INITIAL_VIEW_MODALS);

  return {
    document: doc,
    window: win,
    shell,
    banners,
    toast,
    announcement,
    politeMessage,
    assertiveMessage,
    titlePanel,
    titleInput,
    inlineTitle,
    palette,
    help,
    keymap,
    detail,
    peek,
    workspaceView,
    selectionToolbar,
    contextMenu,
    dialog,
    drafts,
    viewChrome,
    viewModals,
    setShell: (patch) =>
      wrap(() => setShellState((previous) => ({ ...previous, ...patch }))),
    setBanners: (patch) =>
      wrap(() => setBannersState((previous) => ({ ...previous, ...patch }))),
    setToast: (value) => wrap(() => setToastSignal(value)),
    setAnnouncement: (value) => wrap(() => setAnnouncement(String(value || ""))),
    setPoliteMessage: (value) => wrap(() => setPoliteMessage(String(value || ""))),
    setAssertiveMessage: (value) =>
      wrap(() => setAssertiveMessage(String(value || ""))),
    setTitlePanel: (value) =>
      wrap(() => setTitlePanelState({ ...INITIAL_TITLE_PANEL, ...value })),
    setTitleInput: (value) =>
      wrap(() => setTitleInputState({ ...INITIAL_TITLE_INPUT, ...value })),
    setInlineTitle: (value) => wrap(() => setInlineTitleSignal(value)),
    setPalette: (value) =>
      wrap(() => setPaletteSignal({ ...INITIAL_PALETTE, ...(value || {}) })),
    setHelp: (value) =>
      wrap(() => setHelpSignal({ ...INITIAL_HELP, ...(value || {}) })),
    setKeymap: (value) => wrap(() => setKeymapSignal(value || null)),
    setDetail: (value) => wrap(() => setDetailSignal(value)),
    setPeek: (value) => wrap(() => setPeekSignal(value)),
    setWorkspaceView: (value) =>
      wrap(() => setWorkspaceViewSignal(value === undefined ? INITIAL_WORKSPACE_VIEW : value)),
    setSelectionToolbar: (value) =>
      wrap(() =>
        setSelectionToolbarSignal({
          ...INITIAL_SELECTION_TOOLBAR,
          ...(value || {}),
        })
      ),
    setContextMenu: (value) => wrap(() => setContextMenuSignal(value || null)),
    setDialog: (value) => wrap(() => setDialogSignal(value || null)),
    setDrafts: (value) =>
      wrap(() =>
        setDraftsSignal({
          ...INITIAL_DRAFTS,
          ...(value || {}),
          storage: { ...INITIAL_DRAFTS.storage, ...((value || {}).storage || {}) },
        })
      ),
    setViewChrome: (value) =>
      wrap(() =>
        setViewChromeSignal({
          ...INITIAL_VIEW_CHROME,
          ...(value || {}),
          view: { ...INITIAL_VIEW_CHROME.view, ...((value || {}).view || {}) },
          controls: {
            ...INITIAL_VIEW_CHROME.controls,
            ...((value || {}).controls || {}),
          },
          filterBar: {
            ...INITIAL_VIEW_CHROME.filterBar,
            ...((value || {}).filterBar || {}),
          },
          menu: { ...INITIAL_VIEW_CHROME.menu, ...((value || {}).menu || {}) },
          modeIndicator: {
            ...INITIAL_VIEW_CHROME.modeIndicator,
            ...((value || {}).modeIndicator || {}),
          },
        })
      ),
    setViewModals: (value) =>
      wrap(() =>
        setViewModalsSignal({
          display: (value && value.display) || null,
          saveView: (value && value.saveView) || null,
        })
      ),
  };
}
