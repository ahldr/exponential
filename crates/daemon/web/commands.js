"use strict";

(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.ExponentialCommands = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const SHARED_DOMAIN_COMMANDS = Object.freeze([
    "node.create",
    "node.set_workflow_state",
    "node.set_parent",
    "node.set_rank",
    "relationship.add",
    "node.edit_title",
    "node.archive",
    "node.delete",
  ]);

  const LAYOUT_TAG = "en-US";

  const BROWSER_RESERVED = Object.freeze([
    {
      chord: "Mod+W",
      reason: "Reserved by the browser to close the current tab.",
      fallback: "Use the visible Close control or the palette.",
    },
    {
      chord: "Mod+T",
      reason: "Reserved by the browser to open a new tab.",
      fallback: "Use the palette or a visible navigation control.",
    },
    {
      chord: "Mod+N",
      reason: "Reserved by the browser to open a new window.",
      fallback: "Use the New task control or the palette.",
    },
    {
      chord: "Mod+Shift+N",
      reason: "Reserved by the browser for private window shortcuts.",
      fallback: "Use the palette or the New task control.",
    },
    {
      chord: "Mod+L",
      reason: "Reserved by the browser to focus the address bar.",
      fallback: "Use m l for links or the visible editor control.",
    },
    {
      chord: "Mod+J",
      reason: "Reserved by the browser for downloads.",
      fallback: "Use the palette action instead.",
    },
    {
      chord: "Mod+H",
      reason: "Reserved by the browser for history.",
      fallback: "Use the visible History or navigation control.",
    },
    {
      chord: "Mod+D",
      reason: "Reserved by the browser for bookmarks.",
      fallback: "Use the palette action or the visible property control.",
    },
    {
      chord: "Mod+P",
      reason: "Reserved by the browser for printing.",
      fallback: "Use the palette action or the visible control.",
    },
    {
      chord: "Mod+S",
      reason: "Reserved by the browser for saving the page.",
      fallback: "Use the palette action or the visible save control.",
    },
    {
      chord: "Mod+O",
      reason: "Reserved by the browser for opening files.",
      fallback: "Use the palette action or the visible control.",
    },
    {
      chord: "Mod+R",
      reason: "Reserved by the browser to reload the page.",
      fallback: "Use :reload or the visible Reload vault button.",
    },
    {
      chord: "F5",
      reason: "Reserved by the browser to reload the page.",
      fallback: "Use :reload or the visible Reload vault button.",
    },
    {
      chord: "F6",
      reason: "Reserved for browser chrome focus.",
      fallback: "Use Tab and the visible focusable controls.",
    },
    {
      chord: "F11",
      reason: "Reserved for browser full-screen mode.",
      fallback: "Use the browser menu; the app does not intercept it.",
    },
    {
      chord: "F12",
      reason: "Reserved for browser developer tools.",
      fallback: "Use the browser menu; the app does not intercept it.",
    },
    {
      chord: "Ctrl+Tab",
      reason: "Reserved by the browser to switch tabs.",
      fallback: "Use the visible tabs or the palette.",
    },
    {
      chord: "Mod+Tab",
      reason: "Reserved by the browser or OS to switch tabs or apps.",
      fallback: "Use the visible tabs or the palette.",
    },
    {
      chord: "Mod+Shift+Tab",
      reason: "Reserved by the browser or OS to switch tabs or apps in reverse.",
      fallback: "Use the visible tabs or the palette.",
    },
    {
      chord: "Ctrl+Shift+Tab",
      reason: "Reserved by the browser to switch tabs in reverse.",
      fallback: "Use the visible tabs or the palette.",
    },
    {
      chord: "Alt+ArrowLeft",
      reason: "Reserved by the browser for back navigation.",
      fallback: "Use the visible Back control or the palette.",
    },
    {
      chord: "Alt+ArrowRight",
      reason: "Reserved by the browser for forward navigation.",
      fallback: "Use the visible navigation control or the palette.",
    },
    {
      chord: "Tab",
      reason: "Tab belongs to native focus traversal outside app composites.",
      fallback: "Use the visible focusable controls in DOM order.",
    },
    {
      chord: "Esc",
      reason: "Esc is fixed for IME and layer resolution and browser full-screen exit.",
      fallback: "Use the visible Close or Cancel control.",
    },
  ]);

  const BROWSER_FALLBACKS = Object.freeze([
    {
      chord: "Mod+K",
      note: "Some browsers reserve this chord; : and the command palette button remain.",
    },
    {
      chord: "Mod+F",
      note: "Some browsers reserve this chord; the visible filter control remains.",
    },
    {
      chord: "Mod+B",
      note: "Some browsers reserve this chord; the visible layout toggle remains.",
    },
    {
      chord: "Mod+A",
      note: "Some browsers reserve this chord; the visible Select all control remains.",
    },
    {
      chord: "Mod+Z",
      note: "The browser may reserve undo outside editable fields; :undo remains.",
    },
    {
      chord: "Mod+Shift+Z",
      note: "Redo is never bound to browser reload; :redo remains.",
    },
    {
      chord: "Mod+Enter",
      note: "Use the visible Save/Create control if the browser intercepts this chord.",
    },
  ]);

  const CONTEXT_NOTES = Object.freeze([
    {
      key: "x",
      note: "Selects rows on list, board and outline surfaces; completes or reopens on task detail and Peek.",
    },
    {
      key: "h",
      note: "Opens the reminder picker on task-focused detail, Peek and board-card surfaces; moves left or to the parent elsewhere.",
    },
    {
      key: "s",
      note: "Schedules in Triage; opens the status picker for tasks elsewhere.",
    },
    {
      key: "Shift+J / Shift+K",
      note: "Reorders the active row in Normal; extends the Visual range in Visual mode.",
    },
    {
      key: "Shift+M",
      note: "Moves to the middle of the visible window in list and outline views; opens the milestone picker on task detail, Peek and board cards. Use m s everywhere.",
    },
    {
      key: "Shift+H / Shift+L",
      note: "Moves to the top or bottom of the visible window in list and outline views; reorders across columns on the board.",
    },
    {
      key: "1-9",
      note: "Begin a count on list, board and outline surfaces in Normal or Visual mode; act as Triage commands on the Triage surface.",
    },
    {
      key: "d d / Backspace",
      note: "Requests deletion of the active subtree with an exact preview and confirmation; risky or large selections show their node count and warnings.",
    },
    {
      key: "Alt+P",
      note: "Duplicates the active subtree after itself with fresh UUIDv7 IDs for every copied node; internal id links are rewritten and external id links are refused.",
    },
    {
      key: "y",
      note: "Copies the active task text to the clipboard. Text copy is separate from structural duplicate and never writes vault bytes.",
    },
    {
      key: "Mod+Z / Mod+Shift+Z",
      note: "Undoes or redoes the last applied vault mutation outside text fields; Ctrl+Y is redo on Windows/Linux and Ctrl+R stays browser reload.",
    },
  ]);

  const FIXED_KEYS = Object.freeze([
    {
      keys: "Esc",
      action: "Resolve one layer: IME composition, top overlay, drag, editor, pending count/prefix, filter, Visual, selection, detail, then no-op.",
    },
    {
      keys: ":",
      action: "Open the command line. Routes :view, :query, :reload, :undo, :redo, :map and :unmap to named commands or announces their disabled or parse reason.",
    },
    {
      keys: "Tab / Shift+Tab",
      action: "Native focus traversal; trapped inside modal overlays and owned by palette footer navigation.",
    },
    {
      keys: "/",
      action: "Focus the help search input while Help is open; typing is never a shortcut.",
    },
  ]);

  const RESERVED_PATTERNS = [
    { pattern: /^Mod\+[1-9]$/, reason: "Reserved by the browser for tab switching.", fallback: "Use the visible tabs or the palette." },
    { pattern: /^Mod\+(0|\+|-)$/, reason: "Reserved by the browser for zoom controls.", fallback: "Use the browser zoom controls or the visible controls." },
  ];

  const EDITABLE_ONLY_RESERVED = Object.freeze([
    {
      chord: "Mod+C",
      reason: "Copy belongs to the focused editable field.",
      fallback: "Use the visible copy command outside fields.",
    },
    {
      chord: "Mod+V",
      reason: "Paste belongs to the focused editable field.",
      fallback: "Use the visible paste command outside fields.",
    },
    {
      chord: "Mod+X",
      reason: "Cut belongs to the focused editable field.",
      fallback: "Use the visible cut command outside fields.",
    },
    {
      chord: "Mod+A",
      reason: "Select all belongs to the focused editable field.",
      fallback: "Use Mod+A on the view surface outside fields.",
    },
    {
      chord: "Mod+Z",
      reason: "Undo belongs to the focused editable field.",
      fallback: "Use Mod+Z on the view surface outside fields.",
    },
  ]);

  const MAC_CTRL_PRIMARY = /^Ctrl\+[A-Za-z]$/;

  function makeCommand(id, title, section, options) {
    const config = options || {};
    return Object.freeze({
      id,
      title,
      section,
      aliases: Object.freeze(config.aliases || []),
      bindings: Object.freeze(config.bindings || []),
      sharedDomain: Boolean(config.sharedDomain),
      proposed: Boolean(config.proposed),
      mutation: Boolean(config.mutation),
      destructive: Boolean(config.destructive),
      capability: config.capability || null,
      requiresTarget: Boolean(config.requiresTarget),
      requiresSelection: Boolean(config.requiresSelection),
      requiresSelectionAnchor: Boolean(config.requiresSelectionAnchor),
      requiresView: Boolean(config.requiresView),
      requiresLayouts: config.requiresLayouts ? Object.freeze(config.requiresLayouts) : null,
      requiresUndo: config.requiresUndo || null,
      requiresEditor: Boolean(config.requiresEditor),
      requiresDirtyView: Boolean(config.requiresDirtyView),
      bulkAction: Boolean(config.bulkAction),
      schemaGated: config.schemaGated || null,
      unavailableReason: config.unavailableReason || null,
      countAware: Boolean(config.countAware),
      fixed: Boolean(config.fixed),
      hiddenFromPalette: Boolean(config.hiddenFromPalette),
      paletteSection: config.paletteSection || null,
    });
  }

  function binding(chord, scope, options) {
    const config = options || {};
    const result = { chord, scope };
    if (config.mode) result.mode = config.mode;
    if (config.layouts) result.layouts = Object.freeze(config.layouts.slice());
    if (config.platforms) result.platforms = Object.freeze(config.platforms.slice());
    return Object.freeze(result);
  }

  function buildCommands() {
    const shared = { sharedDomain: true };
    const proposed = { proposed: true };
    const bothViewTask = (chord, options) => [
      binding(chord, "view", options),
      binding(chord, "task", options),
    ];
    return [
      makeCommand("palette.open", "Open command palette", "Global", {
        bindings: [binding("Mod+K", "global")],
        aliases: ["command palette", "commands", "actions"],
        capability: "palette",
        paletteSection: "View",
      }),
      makeCommand("commandLine.open", "Open command line", "Global", {
        bindings: [binding(":", "global")],
        aliases: ["ex", "colon", "command line"],
        capability: "commandLine",
        paletteSection: "View",
      }),
      makeCommand("search.open", "Search vault", "Global", {
        bindings: [binding("/", "global")],
        aliases: ["find", "search"],
        capability: "search",
        paletteSection: "Navigate",
      }),
      makeCommand("filter.focus", "Focus in-view filter field", "Global", {
        bindings: [binding("Mod+F", "global")],
        aliases: ["quick filter", "find in view"],
        capability: "filter",
        requiresView: true,
        paletteSection: "View",
      }),
      makeCommand("layout.toggle", "Toggle list and board layout", "Global", {
        bindings: [binding("Mod+B", "global")],
        aliases: ["board", "list", "layout"],
        capability: "layout",
        requiresView: true,
        requiresLayouts: ["list", "board"],
        paletteSection: "View",
      }),
      makeCommand("node.create", "New task", "Create", {
        bindings: [binding("c", "global")],
        aliases: ["create", "capture", "composer"],
        capability: "create",
        mutation: true,
        paletteSection: "Create",
        ...shared,
      }),
      makeCommand("composer.fromTemplate", "New task from template", "Create", {
        bindings: [binding("Alt+C", "global")],
        aliases: ["template"],
        schemaGated: "Templates require an accepted schema revision and are not available yet.",
        paletteSection: "Create",
      }),
      makeCommand("settings.open", "Open settings", "Global", {
        bindings: [binding("Mod+,", "global"), binding("g s", "global")],
        aliases: ["preferences", "settings", "keymap"],
        capability: "settings",
        paletteSection: "Device",
      }),
      makeCommand("keymap.edit", "Edit keyboard shortcuts", "Device", {
        bindings: [],
        aliases: ["remap", "keymap", "shortcuts", "bindings", "preferences"],
        capability: "help",
        paletteSection: "Device",
      }),
      makeCommand("edit.undo", "Undo", "Undo", {
        bindings: [binding("Mod+Z", "global")],
        aliases: ["revert", "undo", "history"],
        mutation: true,
        requiresUndo: "undo",
        capability: "undo",
        paletteSection: "Actions",
      }),
      makeCommand("edit.redo", "Redo", "Undo", {
        bindings: [
          binding("Mod+Shift+Z", "global"),
          binding("Mod+Y", "global", { platforms: ["non-mac"] }),
        ],
        aliases: ["reapply", "redo", "history"],
        mutation: true,
        requiresUndo: "redo",
        capability: "redo",
        paletteSection: "Actions",
      }),
      makeCommand("editor.commit", "Commit active editor", "Edit", {
        bindings: [
          binding("Mod+Enter", "global"),
          binding("Mod+Enter", "editor"),
        ],
        aliases: ["save", "submit"],
        capability: "editing",
        requiresEditor: true,
        mutation: true,
        paletteSection: "Actions",
      }),
      makeCommand("help.open", "Keyboard help", "Help", {
        bindings: [binding("?", "global")],
        aliases: ["shortcuts", "keys", "help"],
        capability: "help",
        paletteSection: "View",
      }),
      makeCommand("vault.reload", "Reload vault", "Global", {
        bindings: [],
        aliases: ["refresh", "reload"],
        capability: "reload",
        hiddenFromPalette: true,
      }),
      makeCommand("view.select", "Open view", "Views", {
        bindings: [],
        aliases: ["switch view", "route"],
        capability: "navigation",
        hiddenFromPalette: true,
      }),
      makeCommand("view.query", "Query view", "Views", {
        bindings: [],
        aliases: ["filter query"],
        capability: "filter",
        requiresView: true,
        hiddenFromPalette: true,
      }),
      makeCommand("selection.activate", "Activate item", "Views", {
        bindings: [],
        aliases: ["select item", "focus item"],
        capability: "selection",
        hiddenFromPalette: true,
      }),

      makeCommand("view.goInbox", "Go to Inbox", "Navigation", {
        bindings: [binding("g i", "global")],
        aliases: ["notifications", "inbox"],
        capability: "goRoutes",
        paletteSection: "Navigate",
      }),
      makeCommand("view.goMyWork", "Go to My Work", "Navigation", {
        bindings: [binding("g m", "global")],
        aliases: ["my work", "focus", "due"],
        capability: "goRoutes",
        paletteSection: "Navigate",
      }),
      makeCommand("view.goTriage", "Go to Triage", "Navigation", {
        bindings: [binding("g t", "global")],
        aliases: ["triage", "intake"],
        capability: "goRoutes",
        paletteSection: "Navigate",
      }),
      makeCommand("view.goAllTasks", "Go to All tasks", "Navigation", {
        bindings: [binding("g a", "global")],
        aliases: ["all tasks", "tasks"],
        capability: "goRoutes",
        paletteSection: "Navigate",
      }),
      makeCommand("view.goBacklog", "Go to Backlog", "Navigation", {
        bindings: [binding("g b", "global")],
        aliases: ["backlog"],
        capability: "goRoutes",
        paletteSection: "Navigate",
      }),
      makeCommand("view.goProjects", "Go to Projects", "Navigation", {
        bindings: [binding("g p", "global")],
        aliases: ["projects"],
        capability: "goRoutes",
        paletteSection: "Navigate",
      }),
      makeCommand("view.goViews", "Go to Views", "Navigation", {
        bindings: [binding("g v", "global")],
        aliases: ["views", "saved views"],
        capability: "goRoutes",
        paletteSection: "Navigate",
      }),
      makeCommand("view.goCycles", "Go to Cycles", "Navigation", {
        bindings: [binding("g c", "global")],
        aliases: ["cycles", "review windows"],
        capability: "goRoutes",
        paletteSection: "Navigate",
      }),
      makeCommand("view.goRoadmap", "Go to Roadmap", "Navigation", {
        bindings: [binding("g r", "global")],
        aliases: ["roadmap", "timeline"],
        capability: "goRoutes",
        paletteSection: "Navigate",
      }),

      makeCommand("quickOpen.tasks", "Quick-open tasks", "Navigation", {
        bindings: [binding("o i", "global")],
        aliases: ["quick open tasks", "recent tasks"],
        capability: "quickOpen",
        paletteSection: "Navigate",
      }),
      makeCommand("quickOpen.projects", "Quick-open projects", "Navigation", {
        bindings: [binding("o p", "global")],
        aliases: ["quick open projects"],
        capability: "quickOpen",
        paletteSection: "Navigate",
      }),
      makeCommand("quickOpen.goals", "Quick-open goals", "Navigation", {
        bindings: [binding("o g", "global")],
        aliases: ["quick open goals"],
        capability: "quickOpen",
        paletteSection: "Navigate",
      }),
      makeCommand("quickOpen.favorites", "Quick-open favorites", "Navigation", {
        bindings: [binding("o f", "global")],
        aliases: ["quick open favorites"],
        capability: "quickOpen",
        paletteSection: "Navigate",
      }),
      makeCommand("quickOpen.views", "Quick-open views", "Navigation", {
        bindings: [binding("o v", "global")],
        aliases: ["quick open views"],
        capability: "quickOpen",
        paletteSection: "Navigate",
      }),
      makeCommand("quickOpen.tags", "Quick-open tags", "Navigation", {
        bindings: [binding("o t", "global")],
        aliases: ["quick open tags"],
        capability: "quickOpen",
        paletteSection: "Navigate",
      }),
      makeCommand("quickOpen.notes", "Quick-open notes", "Navigation", {
        bindings: [binding("o n", "global")],
        aliases: ["quick open notes"],
        capability: "quickOpen",
        paletteSection: "Navigate",
      }),

      makeCommand("motion.next", "Next item", "Navigation", {
        bindings: [binding("j", "view"), binding("ArrowDown", "view")],
        aliases: ["down", "move down"],
        capability: "navigation",
        requiresView: true,
        countAware: true,
        paletteSection: "Navigate",
      }),
      makeCommand("motion.previous", "Previous item", "Navigation", {
        bindings: [binding("k", "view"), binding("ArrowUp", "view")],
        aliases: ["up", "move up"],
        capability: "navigation",
        requiresView: true,
        countAware: true,
        paletteSection: "Navigate",
      }),
      makeCommand("motion.left", "Left or parent item", "Navigation", {
        bindings: [binding("h", "view"), binding("ArrowLeft", "view")],
        aliases: ["left", "collapse", "parent"],
        capability: "navigation",
        requiresView: true,
        countAware: true,
        paletteSection: "Navigate",
      }),
      makeCommand("motion.right", "Right or child item", "Navigation", {
        bindings: [binding("l", "view"), binding("ArrowRight", "view")],
        aliases: ["right", "expand", "child"],
        capability: "navigation",
        requiresView: true,
        countAware: true,
        paletteSection: "Navigate",
      }),
      makeCommand("motion.first", "First item", "Navigation", {
        bindings: [binding("g g", "view")],
        aliases: ["top of view", "gg"],
        capability: "navigation",
        requiresView: true,
        countAware: true,
        paletteSection: "Navigate",
      }),
      makeCommand("motion.last", "Last item", "Navigation", {
        bindings: [binding("Shift+G", "view")],
        aliases: ["bottom of view"],
        capability: "navigation",
        requiresView: true,
        countAware: true,
        paletteSection: "Navigate",
      }),
      makeCommand("halfPageDown", "Half page down", "Navigation", {
        bindings: [
          binding("PageDown", "view"),
          binding("Ctrl+D", "view", { platforms: ["mac"] }),
        ],
        aliases: ["page down"],
        capability: "navigation",
        requiresView: true,
        paletteSection: "Navigate",
      }),
      makeCommand("halfPageUp", "Half page up", "Navigation", {
        bindings: [
          binding("PageUp", "view"),
          binding("Ctrl+U", "view", { platforms: ["mac"] }),
        ],
        aliases: ["page up"],
        capability: "navigation",
        requiresView: true,
        paletteSection: "Navigate",
      }),
      makeCommand("motion.top", "Top of visible window", "Navigation", {
        bindings: [binding("Shift+H", "view", { layouts: ["list", "outline"] })],
        aliases: ["window top", "H"],
        capability: "navigation",
        requiresView: true,
        paletteSection: "Navigate",
      }),
      makeCommand("motion.middle", "Middle of visible window", "Navigation", {
        bindings: [binding("Shift+M", "view", { layouts: ["list", "outline"] })],
        aliases: ["window middle", "M"],
        capability: "navigation",
        requiresView: true,
        paletteSection: "Navigate",
      }),
      makeCommand("motion.bottom", "Bottom of visible window", "Navigation", {
        bindings: [binding("Shift+L", "view", { layouts: ["list", "outline"] })],
        aliases: ["window bottom", "L"],
        capability: "navigation",
        requiresView: true,
        paletteSection: "Navigate",
      }),
      makeCommand("node.reorderColumnLeft", "Reorder into previous column", "Move / relate", {
        bindings: [binding("Shift+H", "view", { layouts: ["board"] })],
        aliases: ["board reorder left", "move card left", "previous column"],
        capability: "rank",
        mutation: true,
        requiresTarget: true,
        requiresView: true,
        requiresLayouts: ["board"],
        paletteSection: "Actions",
      }),
      makeCommand("node.reorderColumnRight", "Reorder into next column", "Move / relate", {
        bindings: [binding("Shift+L", "view", { layouts: ["board"] })],
        aliases: ["board reorder right", "move card right", "next column"],
        capability: "rank",
        mutation: true,
        requiresTarget: true,
        requiresView: true,
        requiresLayouts: ["board"],
        paletteSection: "Actions",
      }),

      makeCommand("selection.visual", "Enter Visual mode", "Views", {
        bindings: [binding("v", "view")],
        aliases: ["visual", "range mode"],
        capability: "visual",
        requiresView: true,
        paletteSection: "Navigate",
      }),
      makeCommand("selection.toggle", "Toggle selection", "Views", {
        bindings: [binding("x", "view")],
        aliases: ["select row", "toggle checkbox"],
        capability: "selection",
        requiresTarget: true,
        countAware: true,
        paletteSection: "Actions",
      }),
      makeCommand("selection.range", "Select range from anchor", "Views", {
        bindings: [binding("Shift+X", "view")],
        aliases: ["range select"],
        capability: "selection",
        requiresTarget: true,
        requiresSelectionAnchor: true,
        paletteSection: "Actions",
      }),
      makeCommand("selection.selectAll", "Select all results in this view", "Views", {
        bindings: [binding("Mod+A", "view")],
        aliases: ["select all", "select all visible", "select all results"],
        capability: "selection",
        requiresView: true,
        paletteSection: "Actions",
      }),
      makeCommand("selection.clear", "Clear selection", "Views", {
        bindings: [],
        aliases: ["deselect"],
        capability: "selection",
        requiresSelection: true,
        paletteSection: "Actions",
      }),
      makeCommand("selection.extendNext", "Extend Visual selection down", "Views", {
        bindings: [binding("Shift+J", "view", { mode: "visual" })],
        aliases: ["visual range down"],
        capability: "visual",
        requiresTarget: true,
        paletteSection: "Actions",
      }),
      makeCommand("selection.extendPrevious", "Extend Visual selection up", "Views", {
        bindings: [binding("Shift+K", "view", { mode: "visual" })],
        aliases: ["visual range up"],
        capability: "visual",
        requiresTarget: true,
        paletteSection: "Actions",
      }),
      makeCommand("node.set_rank", "Reorder active task", "Move / relate", {
        bindings: [
          binding("Shift+J", "view", { mode: "normal" }),
          binding("Shift+K", "view", { mode: "normal" }),
        ],
        aliases: ["reorder", "move down", "move up", "move card top", "move card bottom", "rank"],
        capability: "rank",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...shared,
      }),
      makeCommand("fold.toggle", "Toggle fold", "Views", {
        bindings: [binding("z a", "view")],
        aliases: ["collapse", "expand", "unfold", "outline fold", "group fold"],
        capability: "fold",
        requiresView: true,
        paletteSection: "Actions",
      }),
      makeCommand("node.promote_subtree", "Promote task depth", "Move / relate", {
        bindings: [binding("< <", "view", { mode: "normal" })],
        aliases: ["promote", "outdent", "shift depth up", "structure left"],
        capability: "promote",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
      }),
      makeCommand("node.demote_subtree", "Demote task depth", "Move / relate", {
        bindings: [binding("> >", "view", { mode: "normal" })],
        aliases: ["demote", "indent", "shift depth down", "structure right"],
        capability: "demote",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
      }),
      makeCommand("node.reorder_subtree", "Reorder task in file", "Move / relate", {
        bindings: [
          binding("Alt+Shift+J", "view", { mode: "normal" }),
          binding("Alt+Shift+K", "view", { mode: "normal" }),
        ],
        aliases: ["reorder in file", "move down in file", "move up in file", "sibling order"],
        capability: "reorder",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
      }),

      makeCommand("node.set_parent", "Move to project", "Move / relate", {
        bindings: [binding("m p", "global"), binding("Shift+P", "global")],
        aliases: ["project", "add to project", "move subtree", "move under heading"],
        capability: "move",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...shared,
      }),
      makeCommand("task.moveGoal", "Move to goal", "Move / relate", {
        bindings: [binding("m g", "global")],
        aliases: ["goal"],
        capability: "move",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("task.moveArea", "Move to area", "Move / relate", {
        bindings: [binding("m a", "global")],
        aliases: ["area"],
        capability: "move",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("task.moveMilestone", "Move to milestone", "Move / relate", {
        bindings: [
          binding("m s", "global"),
          binding("Shift+M", "task"),
        ],
        aliases: ["milestone"],
        capability: "move",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("task.moveCycle", "Move to cycle", "Move / relate", {
        bindings: [binding("m c", "global")],
        aliases: ["cycle"],
        schemaGated: "Cycles require an accepted schema revision and are not available yet.",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
      }),
      makeCommand("relationship.add", "Relate to item", "Move / relate", {
        bindings: [binding("m r", "global")],
        aliases: ["relate", "link relation"],
        capability: "relate",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...shared,
      }),
      makeCommand("task.blockedBy", "Mark blocked by", "Move / relate", {
        bindings: [binding("m b", "global")],
        aliases: ["blocked by", "blocker"],
        capability: "relate",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("task.blocking", "Mark blocking", "Move / relate", {
        bindings: [binding("m x", "global")],
        aliases: ["blocks", "blocking"],
        capability: "relate",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("task.markDuplicate", "Mark duplicate", "Move / relate", {
        bindings: [
          binding("m m", "global"),
          binding("3", "triage"),
        ],
        aliases: ["duplicate of", "duplicate"],
        capability: "relate",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("task.addLink", "Add link or attachment", "Move / relate", {
        bindings: [binding("m l", "global")],
        aliases: ["link", "attachment"],
        capability: "links",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),

      makeCommand("task.createSiblingBelow", "New sibling below", "Create", {
        bindings: [binding("m o", "global")],
        aliases: ["new sibling", "insert below"],
        capability: "createTask",
        unavailableReason: "Creating sibling tasks requires node.create from this service.",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Create",
      }),
      makeCommand("task.createSiblingAbove", "New sibling above", "Create", {
        bindings: [binding("m O", "global")],
        aliases: ["new sibling above", "insert above"],
        capability: "createTask",
        unavailableReason: "Creating sibling tasks requires node.create from this service.",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Create",
      }),
      makeCommand("task.createSubtask", "New sub-task", "Create", {
        bindings: bothViewTask("Shift+O"),
        aliases: ["new child", "sub-task"],
        capability: "createTask",
        unavailableReason: "Creating sub-tasks requires node.create from this service.",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Create",
      }),
      makeCommand("task.createSubtaskFromDetail", "New sub-task from detail", "Create", {
        bindings: [binding("Mod+Shift+O", "task")],
        aliases: ["new child from detail"],
        capability: "createTask",
        unavailableReason: "Creating sub-tasks requires node.create from this service.",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Create",
      }),

      makeCommand("node.edit_title", "Edit title", "Edit", {
        bindings: bothViewTask("e"),
        aliases: ["rename", "title"],
        capability: "editing",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...shared,
      }),
      makeCommand("node.edit_body", "Edit body", "Edit", {
        bindings: bothViewTask("i"),
        aliases: ["description", "notes body"],
        capability: "bodyEdit",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("editor.cancel", "Cancel edit", "Edit", {
        bindings: [],
        aliases: ["discard edit"],
        capability: "editing",
        requiresEditor: true,
        hiddenFromPalette: true,
      }),

      makeCommand("bulk.setStatus", "Set status for selection", "Status", {
        bindings: [],
        aliases: ["bulk status", "selection status", "set status", "bulk workflow"],
        capability: "bulk",
        mutation: true,
        requiresSelection: true,
        bulkAction: true,
        paletteSection: "Actions",
      }),
      makeCommand("bulk.setPriority", "Set priority for selection", "Priority", {
        bindings: [],
        aliases: ["bulk priority", "selection priority", "set priority"],
        capability: "bulk",
        mutation: true,
        requiresSelection: true,
        bulkAction: true,
        paletteSection: "Actions",
      }),
      makeCommand("bulk.setTags", "Edit labels for selection", "Labels", {
        bindings: [],
        aliases: ["bulk labels", "bulk tags", "selection tags", "edit labels"],
        capability: "bulk",
        mutation: true,
        requiresSelection: true,
        bulkAction: true,
        paletteSection: "Actions",
      }),
      makeCommand("bulk.setScheduled", "Set scheduled date for selection", "Dates", {
        bindings: [],
        aliases: ["bulk schedule", "selection schedule", "set scheduled date"],
        capability: "bulk",
        mutation: true,
        requiresSelection: true,
        bulkAction: true,
        paletteSection: "Actions",
      }),
      makeCommand("bulk.setDeadline", "Set deadline for selection", "Dates", {
        bindings: [],
        aliases: ["bulk deadline", "selection deadline", "set deadline"],
        capability: "bulk",
        mutation: true,
        requiresSelection: true,
        bulkAction: true,
        paletteSection: "Actions",
      }),
      makeCommand("bulk.setEffort", "Set effort for selection", "Priority", {
        bindings: [],
        aliases: ["bulk effort", "selection effort", "set effort"],
        capability: "bulk",
        mutation: true,
        requiresSelection: true,
        bulkAction: true,
        paletteSection: "Actions",
      }),
      makeCommand("bulk.setEnergy", "Set energy for selection", "Priority", {
        bindings: [],
        aliases: ["bulk energy", "selection energy", "set energy"],
        capability: "bulk",
        mutation: true,
        requiresSelection: true,
        bulkAction: true,
        paletteSection: "Actions",
      }),
      makeCommand("bulk.archive", "Archive selected tasks", "Triage", {
        bindings: [],
        aliases: ["bulk archive", "selection archive", "archive selected"],
        capability: "bulk",
        mutation: true,
        destructive: true,
        requiresSelection: true,
        bulkAction: true,
        paletteSection: "Actions",
      }),
      makeCommand("bulk.delete", "Delete selected tasks", "Edit", {
        bindings: [],
        aliases: ["bulk delete", "selection delete", "delete selected"],
        capability: "bulk",
        mutation: true,
        destructive: true,
        requiresSelection: true,
        bulkAction: true,
        paletteSection: "Actions",
      }),
      makeCommand("node.set_workflow_state", "Set status", "Status", {
        bindings: bothViewTask("s"),
        aliases: ["state", "status", "workflow"],
        capability: "workflow",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...shared,
      }),
      makeCommand("node.complete", "Complete task", "Status", {
        bindings: [binding("x", "task")],
        aliases: ["complete", "done", "finish"],
        capability: "complete",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("node.reopen", "Reopen task", "Status", {
        bindings: [],
        aliases: ["reopen", "reopen task", "restore"],
        capability: "complete",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("node.set_priority", "Set priority", "Priority", {
        bindings: bothViewTask("p"),
        aliases: ["priority", "urgency"],
        capability: "priority",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("node.set_deadline", "Set deadline", "Dates", {
        bindings: bothViewTask("Shift+D"),
        aliases: ["due date", "deadline"],
        capability: "deadline",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("node.schedule", "Set scheduled date", "Dates", {
        bindings: bothViewTask("Shift+S"),
        aliases: ["scheduled", "start date", "dates"],
        capability: "scheduled",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("task.reminder", "Set reminder", "Dates", {
        bindings: [
          binding("m h", "global"),
          binding("h", "task"),
        ],
        aliases: ["remind", "device reminder"],
        capability: "reminders",
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("node.set_tags", "Edit labels", "Labels", {
        bindings: bothViewTask("t"),
        aliases: ["tags", "labels", "tag picker"],
        capability: "tags",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("node.set_effort", "Set effort", "Priority", {
        bindings: bothViewTask("Shift+E"),
        aliases: ["effort", "estimate"],
        capability: "effort",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("node.set_energy", "Set energy", "Priority", {
        bindings: [],
        aliases: ["energy", "capacity"],
        capability: "energy",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),

      makeCommand("view.filter.open", "Open filter builder", "Views", {
        bindings: [binding("f", "view")],
        aliases: ["filters", "filter builder"],
        capability: "filter",
        requiresView: true,
        paletteSection: "View",
      }),
      makeCommand("view.display.open", "Open display options", "Views", {
        bindings: [binding("Shift+V", "global")],
        aliases: ["display", "layout options", "columns"],
        capability: "display",
        requiresView: true,
        paletteSection: "View",
      }),
      makeCommand("view.save", "Save current view", "Views", {
        bindings: [binding("Alt+V", "global")],
        aliases: ["save view"],
        capability: "saveView",
        requiresView: true,
        requiresDirtyView: true,
        paletteSection: "View",
      }),
      makeCommand("view.exportCsv", "Export view as CSV", "Views", {
        bindings: [],
        aliases: ["export csv", "download csv", "spreadsheet"],
        capability: "exportCsv",
        requiresView: true,
        paletteSection: "View",
      }),
      makeCommand("view.exportMarkdown", "Export view as Markdown", "Views", {
        bindings: [],
        aliases: ["export markdown", "export md", "download markdown"],
        capability: "exportMarkdown",
        requiresView: true,
        paletteSection: "View",
      }),
      makeCommand("peek.toggle", "Toggle Peek", "Views", {
        bindings: [
          binding("Space", "view"),
          binding("Space", "task"),
        ],
        aliases: ["preview", "peek sheet"],
        capability: "peek",
        requiresTarget: true,
        paletteSection: "View",
      }),
      makeCommand("detail.open", "Open detail", "Views", {
        bindings: bothViewTask("Enter"),
        aliases: ["open task", "detail page"],
        capability: "detail",
        requiresTarget: true,
        paletteSection: "Navigate",
      }),
      makeCommand("detail.close", "Close detail", "Views", {
        bindings: [],
        aliases: ["back to list"],
        capability: "detail",
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("peek.open", "Open Peek for item", "Views", {
        bindings: [],
        aliases: ["preview item"],
        capability: "peek",
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("peek.close", "Close Peek", "Views", {
        bindings: [],
        aliases: ["dismiss peek"],
        capability: "peek",
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("peek.back", "Back in Peek", "Views", {
        bindings: [binding("[", "task")],
        aliases: ["previous peek"],
        capability: "peek",
        hiddenFromPalette: true,
      }),
      makeCommand("view.loadMore", "Load more results", "Views", {
        bindings: [],
        aliases: ["next page"],
        capability: "navigation",
        requiresView: true,
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("search.loadMore", "Load more search results", "Views", {
        bindings: [],
        aliases: ["next search page"],
        capability: "search",
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("search.openHit", "Open search result", "Views", {
        bindings: [],
        aliases: ["open hit"],
        capability: "search",
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("node.delete", "Delete task", "Edit", {
        bindings: [
          binding("Backspace", "global"),
          binding("d d", "global"),
        ],
        aliases: ["delete", "remove", "delete subtree", "dd"],
        capability: "delete",
        mutation: true,
        destructive: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...shared,
      }),
      makeCommand("node.duplicate_subtree", "Duplicate task below", "Edit", {
        bindings: [binding("Alt+P", "global")],
        aliases: ["duplicate", "copy subtree", "paste task", "copy task"],
        capability: "duplicate",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
      }),
      makeCommand("clipboard.copyText", "Copy task text", "Edit", {
        bindings: [
          binding("y", "view"),
          binding("y", "task"),
        ],
        aliases: ["copy text", "yank task", "copy task text"],
        capability: "copyText",
        requiresTarget: true,
        paletteSection: "Actions",
      }),

      makeCommand("triage.accept", "Accept in Triage", "Triage", {
        bindings: [binding("1", "triage")],
        aliases: ["accept", "triage accept"],
        capability: "triage",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("triage.cancel", "Cancel in Triage", "Triage", {
        bindings: [binding("2", "triage")],
        aliases: ["decline", "triage cancel"],
        capability: "triage",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("triage.schedule", "Schedule in Triage", "Triage", {
        bindings: [binding("s", "triage")],
        aliases: ["triage schedule"],
        capability: "triage",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("triage.snooze", "Snooze in Triage", "Triage", {
        bindings: [binding("h", "triage")],
        aliases: ["triage snooze"],
        capability: "triage",
        requiresTarget: true,
        paletteSection: "Actions",
        ...proposed,
      }),
      makeCommand("node.archive", "Archive task", "Triage", {
        bindings: [binding("a", "triage")],
        aliases: ["archive", "triage archive"],
        capability: "archive",
        mutation: true,
        requiresTarget: true,
        paletteSection: "Actions",
        ...shared,
      }),
      makeCommand("inbox.toggleRead", "Toggle read", "Inbox notifications", {
        bindings: [binding("u", "inbox")],
        aliases: ["unread", "notification read"],
        capability: "inbox",
        requiresTarget: true,
        paletteSection: "Actions",
      }),
      makeCommand("inbox.markAllRead", "Mark all read", "Inbox notifications", {
        bindings: [binding("Alt+U", "inbox")],
        aliases: ["read all notifications"],
        capability: "inbox",
        paletteSection: "Actions",
      }),
      makeCommand("inbox.snooze", "Snooze notification", "Inbox notifications", {
        bindings: [binding("h", "inbox")],
        aliases: ["notification snooze"],
        capability: "inbox",
        requiresTarget: true,
        paletteSection: "Actions",
      }),
      makeCommand("inbox.dismiss", "Dismiss notification", "Inbox notifications", {
        bindings: [binding("Backspace", "inbox")],
        aliases: ["dismiss"],
        capability: "inbox",
        requiresTarget: true,
        paletteSection: "Actions",
      }),
      makeCommand("inbox.dismissRead", "Dismiss read notifications", "Inbox notifications", {
        bindings: [binding("Shift+Backspace", "inbox")],
        aliases: ["clear read"],
        capability: "inbox",
        paletteSection: "Actions",
      }),

      makeCommand("help.focusSearch", "Focus help search", "Help", {
        bindings: [binding("/", "help")],
        aliases: ["search shortcuts"],
        capability: "help",
        fixed: true,
        paletteSection: "View",
      }),
      makeCommand("help.tab", "Cycle help focus", "Help", {
        bindings: [binding("Tab", "help"), binding("Shift+Tab", "help")],
        aliases: ["help focus trap", "next help control"],
        capability: "help",
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("help.close", "Close keyboard help", "Help", {
        bindings: [],
        aliases: ["dismiss help"],
        capability: "help",
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("help.remap.open", "Open shortcut remapping", "Help", {
        bindings: [],
        aliases: ["keymap", "remap", "shortcuts"],
        capability: "help",
        fixed: true,
        hiddenFromPalette: true,
      }),

      makeCommand("palette.moveNext", "Next palette row", "Palette", {
        bindings: [binding("ArrowDown", "palette")],
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("palette.movePrevious", "Previous palette row", "Palette", {
        bindings: [binding("ArrowUp", "palette")],
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("palette.pageDown", "Next palette page", "Palette", {
        bindings: [binding("PageDown", "palette")],
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("palette.pageUp", "Previous palette page", "Palette", {
        bindings: [binding("PageUp", "palette")],
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("palette.accept", "Run active palette row", "Palette", {
        bindings: [binding("Enter", "palette")],
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("palette.tab", "Complete or move to palette footer", "Palette", {
        bindings: [binding("Tab", "palette"), binding("Shift+Tab", "palette")],
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("palette.pageBack", "Back one palette page", "Palette", {
        bindings: [],
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("palette.close", "Close command palette", "Palette", {
        bindings: [],
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("modal.cancel", "Cancel dialog", "Modal", {
        bindings: [],
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("drag.cancel", "Cancel drag", "Modal", {
        bindings: [],
        fixed: true,
        hiddenFromPalette: true,
      }),
      makeCommand("app.escape", "Close or cancel current layer", "Modal", {
        bindings: [],
        fixed: true,
        hiddenFromPalette: true,
      }),
    ];
  }

  const SCOPE_ORDER = Object.freeze({
    palette: 0,
    help: 0,
    modal: 0,
    editor: 0,
    triage: 1,
    inbox: 1,
    task: 2,
    bulk: 3,
    view: 4,
    global: 5,
  });

  function reservedConflict(chord, options) {
    const config = options || {};
    const editable = Boolean(config.editable);
    const platform = config.platform || "non-mac";
    const normalized = String(chord || "").trim();
    if (!normalized) return null;
    const candidates = [normalized];
    if (platform !== "mac" && normalized.startsWith("Ctrl+")) {
      candidates.push(`Mod+${normalized.slice(5)}`);
    }
    if (editable) {
      for (const entry of EDITABLE_ONLY_RESERVED) {
        if (candidates.includes(entry.chord)) {
          return {
            chord: entry.chord,
            reason: entry.reason,
            fallback: entry.fallback,
            editableOnly: true,
          };
        }
      }
    }
    for (const candidate of candidates) {
      for (const entry of BROWSER_RESERVED) {
        if (entry.chord === candidate) {
          return { chord: entry.chord, reason: entry.reason, fallback: entry.fallback };
        }
      }
      for (const entry of RESERVED_PATTERNS) {
        if (entry.pattern.test(candidate)) {
          return { chord: candidate, reason: entry.reason, fallback: entry.fallback };
        }
      }
      if (platform === "mac" && MAC_CTRL_PRIMARY.test(candidate)) {
        return {
          chord: candidate,
          reason: "Bare Ctrl+letter is reserved for text and system shortcuts on macOS.",
          fallback: "Use Mod+letter or a visible control.",
        };
      }
    }
    return null;
  }

  function browserFallbackFor(chord) {
    const entry = BROWSER_FALLBACKS.find((item) => item.chord === chord);
    return entry ? entry.note : null;
  }

  function createRegistry() {
    const commands = buildCommands();
    const byId = new Map();
    for (const command of commands) {
      if (byId.has(command.id)) {
        throw new Error(`duplicate command id: ${command.id}`);
      }
      byId.set(command.id, command);
    }
    return Object.freeze({
      commands: Object.freeze(commands),
      byId,
      get(id) {
        return byId.get(id) || null;
      },
      ids() {
        return commands.map((command) => command.id);
      },
    });
  }

  function commandStatus(command, context) {
    const ctx = context || {};
    const capabilities = ctx.capabilities || {};
    if (command.schemaGated) {
      return { applicable: true, enabled: false, reason: command.schemaGated };
    }
    if (command.bulkAction && ctx.bulkReasons && ctx.bulkReasons[command.id]) {
      return {
        applicable: true,
        enabled: false,
        reason: ctx.bulkReasons[command.id],
      };
    }
    if (
      (command.requiresUndo === "undo" || command.requiresUndo === "redo") &&
      ctx.connected === false
    ) {
      return { applicable: true, enabled: false, reason: "Not connected to the local service." };
    }
    if (
      (command.requiresUndo === "undo" || command.requiresUndo === "redo") &&
      ctx.readOnly
    ) {
      return { applicable: true, enabled: false, reason: "Vault is read-only." };
    }
    if (command.capability && !capabilities[command.capability]) {
      return {
        applicable: true,
        enabled: false,
        capabilityUnavailable: true,
        reason: command.unavailableReason || `${command.title} is not available from this service yet.`,
      };
    }
    if (command.requiresEditor && !ctx.editorActive) {
      return { applicable: false, enabled: false, reason: "No editor is active." };
    }
    if (command.requiresLayouts) {
      if (!ctx.hasView || !command.requiresLayouts.includes(ctx.layout)) {
        return {
          applicable: false,
          enabled: false,
          reason: "This action is not available in the current view layout.",
        };
      }
    }
    if (command.requiresView && !ctx.hasView) {
      return { applicable: false, enabled: false, reason: "No view is loaded." };
    }
    if (command.requiresSelectionAnchor && !ctx.hasSelectionAnchor) {
      return {
        applicable: false,
        enabled: false,
        reason: "Select a row first to establish the range anchor.",
      };
    }
    if (command.requiresTarget && !ctx.hasTarget) {
      return { applicable: false, enabled: false, reason: "No active task or selection." };
    }
    if (command.requiresSelection && !ctx.hasSelection) {
      return { applicable: false, enabled: false, reason: "No items are selected." };
    }
    if (command.mutation && !command.requiresUndo) {
      if (ctx.readOnly) {
        return { applicable: true, enabled: false, reason: "Vault is read-only." };
      }
      if (ctx.stale) {
        return {
          applicable: true,
          enabled: false,
          reason: "The view is stale; reload before changing the vault.",
        };
      }
      if (ctx.connected === false) {
        return { applicable: true, enabled: false, reason: "Not connected to the local service." };
      }
      if (ctx.conflict) {
        return {
          applicable: true,
          enabled: false,
          reason: "Resolve or reload the conflict before changing the vault.",
        };
      }
      if (
        (command.capability === "complete" || command.capability === "workflow") &&
        ctx.editorActive
      ) {
        return {
          applicable: true,
          enabled: false,
          reason: "Finish or cancel the active edit before changing status.",
        };
      }
      if (
        (command.capability === "complete" || command.capability === "workflow") &&
        ctx.editorPending
      ) {
        return {
          applicable: true,
          enabled: false,
          reason: "Wait for the current save before changing status.",
        };
      }
      if (
        (command.capability === "complete" || command.capability === "workflow") &&
        ctx.lifecyclePending
      ) {
        return {
          applicable: true,
          enabled: false,
          reason: "Wait for the active status change to finish before changing status.",
        };
      }
      if (ctx.historyPending) {
        return {
          applicable: true,
          enabled: false,
          reason: "Wait for the active undo/redo step to finish before changing the vault.",
        };
      }
      if (ctx.frozenTargets && ctx.hasTarget) {
        return {
          applicable: true,
          enabled: false,
          reason: "This target has a pending write; wait or reload before changing it.",
        };
      }
    }
    if (command.requiresUndo === "undo" || command.requiresUndo === "redo") {
      if (ctx.editorActive) {
        return {
          applicable: true,
          enabled: false,
          reason: "Finish or cancel the active edit before changing history.",
        };
      }
      if (ctx.stale) {
        return {
          applicable: true,
          enabled: false,
          reason: `Cannot ${command.requiresUndo} while the vault is stale; reload first.`,
        };
      }
      if (ctx.conflict) {
        return {
          applicable: true,
          enabled: false,
          reason: `Cannot ${command.requiresUndo} while a conflict is unresolved.`,
        };
      }
      if (ctx.historyPending) {
        return {
          applicable: true,
          enabled: false,
          reason: `${command.title} is already in progress.`,
        };
      }
      if (ctx.editorPending) {
        return {
          applicable: true,
          enabled: false,
          reason: "Wait for the current save before changing history.",
        };
      }
      if (command.requiresUndo === "undo" && !ctx.undoAvailable) {
        const warning =
          typeof ctx.undoDeleteWarning === "string" && ctx.undoDeleteWarning
            ? ctx.undoDeleteWarning
            : ctx.undoDeleteWarning
              ? "A deleted item can no longer be undone because history was evicted."
              : "";
        return {
          applicable: true,
          enabled: false,
          reason: warning
            ? `Nothing to undo; ${warning.charAt(0).toLowerCase()}${warning.slice(1)}`
            : "Nothing to undo.",
        };
      }
      if (command.requiresUndo === "redo" && !ctx.redoAvailable) {
        return { applicable: true, enabled: false, reason: "Nothing to redo." };
      }
    }
    if (command.requiresDirtyView && !ctx.viewDirty) {
      return {
        applicable: true,
        enabled: false,
        reason: "No view changes to save.",
      };
    }

    return { applicable: true, enabled: true, reason: null };
  }

  function verifyDomainParity(reportedCommands) {
    const names = Array.from(reportedCommands || []);
    const registry = createRegistry();
    const missingFromRegistry = names.filter((name) => !registry.get(name));
    const registryShared = registry.commands
      .filter((command) => command.sharedDomain)
      .map((command) => command.id);
    const missingFromReport = registryShared.filter((name) => !names.includes(name));
    const expectedMismatch =
      names.length === SHARED_DOMAIN_COMMANDS.length &&
      names.every((name, index) => name === SHARED_DOMAIN_COMMANDS[index])
        ? []
        : ["Reported shared command names differ from the pinned contract list."];
    return {
      ok:
        missingFromRegistry.length === 0 &&
        missingFromReport.length === 0 &&
        expectedMismatch.length === 0,
      missingFromRegistry,
      missingFromReport,
      expectedMismatch,
      sharedDomainCommands: Array.from(SHARED_DOMAIN_COMMANDS),
    };
  }

  function normalizeCommandLine(line) {
    const text = String(line || "").trim();
    if (text.startsWith(":")) return text.slice(1).trim();
    return text;
  }

  function parseCommandLine(line) {
    const body = normalizeCommandLine(line);
    if (!body) return { kind: "error", error: "Enter a command after :." };
    const space = body.search(/\s/);
    const name = (space === -1 ? body : body.slice(0, space)).toLowerCase();
    const rest = space === -1 ? "" : body.slice(space).trim();
    if (name === "reload") {
      return rest ? { kind: "error", error: ":reload takes no arguments." } : { kind: "command", commandId: "vault.reload" };
    }
    if (name === "undo") {
      return rest ? { kind: "error", error: ":undo takes no arguments." } : { kind: "command", commandId: "edit.undo" };
    }
    if (name === "redo") {
      return rest ? { kind: "error", error: ":redo takes no arguments." } : { kind: "command", commandId: "edit.redo" };
    }
    if (name === "view") {
      if (!rest) return { kind: "error", error: ":view requires a view id." };
      return { kind: "command", commandId: "view.select", args: { viewId: rest } };
    }
    if (name === "query") {
      return { kind: "command", commandId: "view.query", args: { query: rest } };
    }
    if (name === "save") {
      if (rest) return { kind: "error", error: ":save takes no arguments." };
      return { kind: "command", commandId: "view.save" };
    }
    if (name === "complete") {
      if (rest) return { kind: "error", error: ":complete takes no arguments." };
      return { kind: "command", commandId: "node.complete" };
    }
    if (name === "reopen") {
      if (rest) return { kind: "error", error: ":reopen takes no arguments." };
      return { kind: "command", commandId: "node.reopen" };
    }
    if (name === "export") {
      const format = rest.toLowerCase();
      if (format === "csv") {
        return { kind: "command", commandId: "view.exportCsv" };
      }
      if (format === "markdown" || format === "md") {
        return { kind: "command", commandId: "view.exportMarkdown" };
      }
      return { kind: "error", error: "Use :export csv or :export markdown." };
    }
    if (name === "map") {
      return parseMapCommand(rest);
    }
    if (name === "unmap") {
      return parseUnmapCommand(rest);
    }
    return { kind: "error", error: `Unknown command :${name}.` };
  }

  function parseMapCommand(rest) {
    const parts = String(rest || "").trim().split(/\s+/).filter(Boolean);
    if (parts.length < 2) {
      return { kind: "error", error: "Use :map <chord> <command-id> [@scope]." };
    }
    let scope = null;
    const work = parts.slice();
    if (work[work.length - 1].startsWith("@")) {
      scope = work.pop().slice(1);
      if (!scope) return { kind: "error", error: "Scope after @ must not be empty." };
    }
    if (work.length < 2) {
      return { kind: "error", error: "Use :map <chord> <command-id> [@scope]." };
    }
    const commandId = work.pop();
    const chord = work.join(" ");
    if (!chord || !commandId) {
      return { kind: "error", error: "Use :map <chord> <command-id> [@scope]." };
    }
    return { kind: "map", chord, commandId, scope };
  }

  function parseUnmapCommand(rest) {
    const parts = String(rest || "").trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) {
      return { kind: "error", error: "Use :unmap <chord> [@scope] or :unmap <command-id>." };
    }
    if (parts.length === 1) {
      return { kind: "unmap", commandId: parts[0] };
    }
    let scope = null;
    let chordParts = parts;
    if (parts[parts.length - 1].startsWith("@")) {
      scope = parts[parts.length - 1].slice(1);
      chordParts = parts.slice(0, -1);
    }
    return { kind: "unmap", chord: chordParts.join(" "), scope };
  }

  return Object.freeze({
    SHARED_DOMAIN_COMMANDS,
    LAYOUT_TAG,
    BROWSER_RESERVED,
    BROWSER_FALLBACKS,
    CONTEXT_NOTES,
    FIXED_KEYS,
    SCOPE_ORDER,
    createRegistry,
    commandStatus,
    reservedConflict,
    browserFallbackFor,
    verifyDomainParity,
    parseCommandLine,
    parseMapCommand,
    parseUnmapCommand,
  });
});
