import ExpDom from "../dom.js";
import { createApp } from "../app.mjs";
import { mountTaskSurfaceFixture } from "../ui/surface-mount.jsx";

(async function renderVisualFixture() {
  try {
  const doc = document;
  const params = new URLSearchParams(window.location.search);
  const mode = params.get("mode") || "list";
  const theme = params.get("theme") || "dark";
  const density = params.get("density") || "comfortable";
  const errors = [];
  window.addEventListener("error", (event) => errors.push(String(event.message || event.error || "error")));
  window.addEventListener("unhandledrejection", (event) => errors.push(String(event.reason || "rejection")));

  createApp({
    document: doc,
    window,
    fetch: async () => {
      throw new Error("visual fixture must not fetch");
    },
    schedule: () => 0,
    cancelSchedule: () => {},
  });
  doc.documentElement.setAttribute("data-theme", theme);
  doc.documentElement.setAttribute("data-density", density);
  const shell = doc.querySelector("#app-shell");
  if (shell) {
    shell.setAttribute("data-sidebar", density === "dense" ? "expanded" : params.get("sidebar") === "collapsed" ? "collapsed" : "expanded");
    shell.setAttribute("data-connection", params.get("stale") === "1" ? "stale" : "connected");
    shell.setAttribute("data-drawer", params.get("drawer") === "open" ? "open" : "closed");
  }
  const gate = doc.querySelector("#connection-gate");
  if (gate) gate.hidden = true;
  const status = doc.querySelector("#status");
  if (status) status.textContent = params.get("stale") === "1" ? "Connected — vault changed" : "Connected";
  const pill = doc.querySelector("#connection-pill");
  if (pill) pill.setAttribute("data-state", params.get("stale") === "1" ? "stale" : "connected");
  const stale = doc.querySelector("#stale");
  if (stale && params.get("stale") === "1") {
    stale.hidden = false;
    stale.textContent = "The vault state or local date changed. Reload to show current data; the views below may be stale.";
  }
  const scrim = doc.querySelector("#drawer-scrim");
  if (scrim && params.get("drawer") === "open") scrim.hidden = false;
  const sidebarToggle = doc.querySelector("#sidebar-toggle");
  if (sidebarToggle) {
    const drawerOpen = params.get("drawer") === "open";
    sidebarToggle.setAttribute("aria-expanded", String(drawerOpen));
    sidebarToggle.setAttribute("aria-label", drawerOpen ? "Close sidebar" : "Open sidebar");
  }
  const vault = doc.querySelector("#vault-label");
  if (vault) vault.textContent = "Vault: Fixture · today 2026-12-23";
  const viewTitle = doc.querySelector("#view-title");
  if (viewTitle) {
    viewTitle.textContent =
      mode === "board"
        ? "Status board"
        : mode === "detail"
          ? "Task detail"
          : mode === "reading"
            ? "Backlog"
            : "All tasks";
  }
  const viewCount = doc.querySelector("#view-count");
  if (viewCount) viewCount.textContent = mode === "reading" ? "105" : "48";
  const query = doc.querySelector("#view-query");
  if (query) query.textContent = "Query: kind:task archived:false";
  const tabs = doc.querySelector("#tabs");
  if (tabs) {
    for (const [index, label] of ["All tasks", "My work", "Board"].entries()) {
      const tab = ExpDom.h(doc, "button", {
        type: "button",
        class: "tab exp-tab",
        role: "tab",
        "aria-selected": index === 0 ? "true" : "false",
        tabindex: index === 0 ? "0" : "-1",
        text: label,
      });
      tabs.append(tab);
    }
  }
  const nav = doc.querySelector("#sidebar");
  if (nav) {
    const first = nav.querySelector(".exp-nav-item");
    if (first) first.setAttribute("aria-current", "page");
  }

  const view = doc.querySelector("#view");
  function rowsData() {
    const states = ["INBOX", "SOMEDAY", "TODO", "NEXT", "ACTIVE", "WAITING", "DONE", "CANCELLED"];
    return states.map((keyword, index) => ({
      id: `task-${index + 1}`,
      key: index === 0 ? "CORE-1" : `TASK-${index + 1}`,
      title:
        index === 2
          ? "A very long task title ".repeat(7).trim()
          : index === 3
            ? "Unbroken identifier " + "x".repeat(60)
            : `Sample ${keyword.toLowerCase()} task`,
      keyword,
      isTerminal: keyword === "DONE" || keyword === "CANCELLED",
      priority: ["A", "B", "C", null][index % 4],
      tags: index === 0 ? ["writing", "docs", "extra"] : index === 1 ? ["ops", "health"] : ["planning"],
      inheritedTags: index === 1 ? ["health"] : [],
      project: index % 2 === 0 ? "Launch" : "Home",
      deadline: index % 3 === 0 ? "2026-12-24" : "",
      scheduled: index === 4 ? "2026-12-28" : "",
      blocked: index === 5,
      subtaskProgress: index === 0 ? { completed: 2, total: 4 } : null,
      selected: index === 4,
      rowState: index === 4 ? "peek-current" : index === 1 ? "checked" : index === 6 ? "visual" : "rest",
    }));
  }
  function renderList() {
    const listWrap = ExpDom.h(doc, "div", { class: "exp-list" });
    const group = ExpDom.h(doc, "section", { class: "exp-group" });
    group.append(ExpDom.groupHeader(doc, { label: "ACTIVE", count: 8, status: "ACTIVE" }));
    const list = ExpDom.h(doc, "div", { class: "nodes exp-group-list", role: "list", "aria-label": "Active tasks" });
    for (const task of rowsData()) {
      list.append(ExpDom.taskRow(doc, task, { rowId: `row-${task.id}`, legacyPressed: true }));
    }
    group.append(list);
    listWrap.append(group);
    view.append(listWrap);
    view.setAttribute("role", "region");
  }
  function renderBoard() {
    const board = ExpDom.h(doc, "div", { class: "board exp-board", "aria-label": "Status board" });
    const columns = [
      { label: "TODO", state: "TODO", count: 2, items: rowsData().slice(2, 4) },
      { label: "ACTIVE", state: "ACTIVE", count: 2, items: rowsData().slice(4, 6) },
      { label: "WAITING", state: "WAITING", count: 1, items: rowsData().slice(5, 6) },
      { label: "DONE", state: "DONE", count: 0, items: [] },
    ];
    for (const column of columns) {
      board.append(
        ExpDom.boardColumn(doc, {
          label: column.label,
          state: column.state,
          count: column.count,
          items: column.items,
          emptyText: "No tasks",
        })
      );
    }
    view.append(board);
    view.setAttribute("role", "region");
  }
  function renderFilterBar() {
    const bar = doc.querySelector("#filter-bar");
    if (!bar) return;
    bar.hidden = false;
    const chip = ExpDom.h(doc, "div", { class: "exp-filter-chip" });
    chip.append(ExpDom.h(doc, "span", { class: "exp-filter-chip-segment exp-filter-chip-property", text: "Status" }));
    chip.append(ExpDom.h(doc, "span", { class: "exp-filter-chip-segment", text: "is any of" }));
    chip.append(ExpDom.h(doc, "span", { class: "exp-filter-chip-segment exp-filter-chip-value", text: "ACTIVE" }));
    chip.append(
      ExpDom.h(doc, "button", {
        type: "button",
        class: "exp-filter-chip-remove",
        "aria-label": "Remove Status filter",
        text: "×",
      })
    );
    bar.append(chip);
    bar.append(ExpDom.button(doc, { label: "+ Filter", size: "sm", variant: "ghost" }));
    bar.append(ExpDom.h(doc, "span", { class: "exp-peek-header-spacer" }));
    bar.append(ExpDom.button(doc, { label: "Clear", size: "sm", variant: "ghost" }));
  }
  function renderReading() {
    const filteredEmpty = params.get("filter") === "empty";
    const longUnbrokenTitle = "UnbrokenTitleIdentifier" + "x".repeat(67);
    const groups = [
      {
        label: "Field notes",
        rows: [
          {
            id: "fn-32",
            key: "FN-32",
            title: "Check tide tables for Saturday",
            keyword: "NEXT",
            priority: "A",
            tags: ["writing", "field"],
            deadline: "2026-12-27",
            selected: true,
            rowState: "peek-current",
          },
          {
            id: "fn-33",
            key: "FN-33",
            title: "Print the estuary map with the new hide and footpath marked",
            keyword: "TODO",
            priority: "C",
            deadline: "2026-12-28",
          },
          {
            id: "fn-34",
            key: "FN-34",
            title: "Pack spare batteries",
            keyword: "TODO",
          },
          {
            id: "fn-35",
            key: "FN-35",
            title: longUnbrokenTitle,
            keyword: "TODO",
            deadline: "2026-12-29",
          },
          {
            id: "fn-36",
            key: "FN-36",
            title: "Confirm the custom review state",
            keyword: "REVIEW",
            priority: "B",
            deadline: "2026-12-20",
          },
        ],
      },
      {
        label: "House repairs",
        rows: [
          {
            id: "hr-08",
            key: "HR-08",
            title: "Measure the kitchen window",
            keyword: "NEXT",
            priority: "B",
            deadline: "2026-12-24",
          },
          {
            id: "hr-09",
            key: "HR-09",
            title: "Pack spare batteries",
            keyword: "TODO",
          },
          {
            id: "hr-10",
            key: "HR-10",
            title: "Ask Jo about the spare latch",
            keyword: "TODO",
            priority: "A",
            deadline: "2026-12-30",
          },
        ],
      },
      {
        label: "Later work",
        rows: Array.from({ length: 97 }, (_, index) => {
          const number = index + 1;
          return {
            id: `bulk-${number}`,
            key: `BULK-${String(number).padStart(3, "0")}`,
            title: `Backlog sample ${String(number).padStart(3, "0")}`,
            keyword: ["TODO", "NEXT", "ACTIVE", "WAITING"][index % 4],
            priority: [null, "A", "B", "C"][index % 4],
            deadline: index % 9 === 0 ? "2026-12-31" : "",
          };
        }),
      },
    ];
    if (filteredEmpty) {
      if (viewCount) viewCount.textContent = "0";
      const bar = doc.querySelector("#filter-bar");
      if (bar) {
        bar.hidden = false;
        bar.replaceChildren();
        const queryLabel = ExpDom.h(doc, "span", {
          class: "exp-filter-query",
          text: "View query: kind:task archived:false",
        });
        const chip = ExpDom.h(doc, "div", { class: "exp-filter-chip" });
        chip.append(ExpDom.h(doc, "span", { class: "exp-filter-chip-segment exp-filter-chip-property", text: "Temporary filter" }));
        chip.append(ExpDom.h(doc, "span", { class: "exp-filter-chip-segment exp-filter-chip-value", text: "status:REVIEW" }));
        bar.append(queryLabel, chip);
      }
      view.setAttribute("role", "region");
      view.append(
        ExpDom.emptyState(doc, {
          kind: "filtered",
          title: "No tasks match “status:REVIEW” in Backlog",
          body: "The temporary filter returned no matches. Clear it to restore this view.",
          actionLabel: "Clear filters",
        })
      );
      return;
    }
    const container = ExpDom.h(doc, "div", { class: "exp-list" });
    for (const group of groups) {
      const section = ExpDom.h(doc, "section", { class: "exp-group" });
      section.append(ExpDom.groupHeader(doc, { label: group.label, count: group.rows.length }));
      const list = ExpDom.h(doc, "div", {
        class: "nodes exp-group-list",
        role: "list",
        "aria-label": group.label,
      });
      for (const task of group.rows) {
        const row = ExpDom.taskRow(doc, task, {
          rowId: `reading-${task.id}`,
          onOpen: () => {},
          onToggleSelect: () => {},
          onPeek: () => {},
          onOverflow: () => {},
        });
        if (task.selected) row.classList.add("is-checked");
        row.setAttribute("data-selected", String(Boolean(task.selected)));
        list.append(row);
      }
      section.append(list);
      container.append(section);
    }
    view.append(container);
    view.setAttribute("role", "region");
    if (params.get("menu") === "open" || params.get("menu") === "export") {
      const overflow = doc.querySelector("#view-overflow");
      const menu = doc.querySelector("#view-menu");
      const exportMenu = doc.querySelector("#view-export-menu");
      const exportItem = doc.querySelector("#view-menu-export");
      if (overflow) overflow.setAttribute("aria-expanded", "true");
      if (menu) menu.hidden = false;
      if (params.get("menu") === "export") {
        if (exportItem) exportItem.setAttribute("aria-expanded", "true");
        if (exportMenu) {
          exportMenu.hidden = false;
          const csv = doc.querySelector("#export-csv");
          const md = doc.querySelector("#export-markdown");
          if (csv) csv.disabled = false;
          if (md) md.disabled = false;
        }
      }
    }
  }
  function fixtureFeedback() {
    return {
      message: "",
      phase: "",
      reloadOffer: false,
      copyOffer: false,
      pending: false,
      locked: false,
      role: "status",
      ariaLive: "polite",
    };
  }
  function fixtureWorkflow(surface, keyword) {
    return {
      label: "State",
      control: {
        kind: "workflow",
        id: `${surface}-state-trigger`,
        surface,
        labelText: keyword,
        state: { keyword, isTerminal: false },
        disabled: false,
        reason: "",
        ariaLabel: `Change state: ${keyword}`,
        title: "Change state (s)",
        onClick() {},
      },
    };
  }
  function fixtureField(surface, field, label, text, tags) {
    return {
      label,
      control: {
        kind: "field",
        field,
        label,
        key: `fixture:${field}`,
        surface,
        disabled: false,
        reason: "",
        reasonId: `${surface}-${field}-reason`,
        pending: false,
        feedback: fixtureFeedback(),
        display: { text, tags: tags || [] },
        editor: null,
        onClick() {},
        announceReason() {},
      },
    };
  }
  function renderDetail() {
    const model = {
      kind: "ready",
      surface: "detail",
      title: "Draft launch note",
      key: "CORE-12",
      state: { keyword: "ACTIVE", isTerminal: false },
      archived: false,
      truncated: false,
      titleEditor: null,
      properties: [
        fixtureWorkflow("detail", "ACTIVE"),
        fixtureField("detail", "priority", "Priority", "High"),
        { label: "Project", value: "Launch" },
        { label: "Milestone", value: "No milestone" },
        { label: "Cycle", disabledReason: "Cycle not configured", emptyText: "Cycle not configured" },
        fixtureField("detail", "tags", "Labels", "Edit labels", [
          { tag: "ops", inherited: false },
          { tag: "docs", inherited: false },
        ]),
        fixtureField("detail", "scheduled", "Scheduled", "2026-12-28"),
        fixtureField("detail", "deadline", "Deadline", "2026-12-31"),
        fixtureField("detail", "effort", "Effort", "0:45"),
        fixtureField("detail", "energy", "Energy", "High"),
        { label: "Parent", value: "Run launch" },
        { label: "Blocked by", value: "Prerequisite task" },
        { label: "Blocking", value: "None" },
        { label: "Duplicate of", value: "None" },
        { label: "Duplicated by", value: "None" },
        { label: "Related to", value: "None" },
        { label: "Links & attachments", value: "Not returned by the read API" },
        { label: "Source & timestamps", value: "fixture.org:1 · file rev fixture" },
      ],
      description: {
        blocks: [
          "First paragraph describing the launch plan with enough words to wrap across a comfortable measure in the detail panel.",
          { unsupported: true, text: "* Raw :unsupported: block kept as inert source" },
          { checklist: [{ text: "Draft copy", checked: true }, { text: "Review", checked: false }] },
        ],
        editor: null,
        onEdit() {},
        editDisabled: false,
        reason: "",
        reasonId: "detail-description-reason",
        clamped: false,
        emptyText: "Add a description…",
      },
      relations: [{ label: "Blocked by", items: [{ title: "Prerequisite task" }] }],
      subtasks: [
        { title: "Subtask one", state: { keyword: "DONE", isTerminal: true } },
        { title: "Subtask two", state: { keyword: "TODO", isTerminal: false } },
      ],
      activity: [
        { when: "2026-12-20 09:00", text: "Created from capture" },
        { when: "2026-12-21 14:30", text: "State changed to ACTIVE" },
      ],
      checklists: [],
      checklistsDisabledReason: "",
      diagnostics: [],
      lifecycleAction: {
        label: "Complete task",
        terminal: false,
        command: "node.complete",
        disabled: false,
        reason: "",
        reasonId: "detail-lifecycle-reason",
        onClick() {},
      },
      lifecyclePending: null,
      breadcrumb: "Tasks / CORE-12",
      actions: { onBack() {}, onCopyLink() {}, onCopyId() {} },
    };
    mountTaskSurfaceFixture(view, "detail", model);
  }
  function renderPeek() {
    renderList();
    const region = doc.querySelector("#peek-region");
    if (!region) return;
    const model = {
      kind: "ready",
      surface: "peek",
      modal: false,
      id: "fixture-peek",
      titleId: "fixture-peek-title",
      stackDepth: 2,
      title: "Draft launch note",
      key: "CORE-12",
      state: { keyword: "ACTIVE", isTerminal: false },
      archived: false,
      truncated: false,
      titleEditor: null,
      properties: [
        fixtureWorkflow("peek", "ACTIVE"),
        fixtureField("peek", "priority", "Priority", "High"),
        fixtureField("peek", "deadline", "Deadline", "2026-12-31"),
        { label: "Project", value: "Launch" },
        fixtureField("peek", "effort", "Effort", "0:45"),
      ],
      description: {
        blocks:
          "A long description for the peek sheet that should clamp after sixteen lines. ".repeat(20),
        editor: null,
        onEdit() {},
        editDisabled: false,
        reason: "",
        reasonId: "peek-description-reason",
        clamped: true,
        emptyText: "No description yet.",
      },
      relations: [{ label: "Blocked by", items: [{ title: "Prerequisite task" }] }],
      subtasks: [1, 2, 3, 4, 5, 6, 7].map((index) => ({
        title: `Subtask ${index}`,
        state: { keyword: "TODO", isTerminal: false },
      })),
      activity: [1, 2, 3].map((index) => ({
        when: `2026-12-2${index} 10:00`,
        text: `Activity ${index}`,
      })),
      checklists: [],
      checklistsDisabledReason: "",
      diagnostics: [],
      lifecycleAction: {
        label: "Complete task",
        terminal: false,
        command: "node.complete",
        disabled: false,
        reason: "",
        reasonId: "peek-lifecycle-reason",
        onClick() {},
      },
      lifecyclePending: null,
      actions: { onBack() {}, onOpen() {}, onCopyId() {}, onClose() {} },
    };
    mountTaskSurfaceFixture(region, "peek", model);
  }
  function renderPalette() {
    renderList();
    const root = doc.querySelector("#palette-root");
    if (!root) return;
    root.append(
      ExpDom.commandPalette(doc, {
        id: "fixture-palette",
        query: "bo",
        activeId: "palette-board",
        sections: [
          {
            label: "Actions",
            items: [
              { id: "palette-board", title: "Switch to board layout", icon: "board", keys: ["⌘", "B"] },
              { id: "palette-filter", title: "Open filter builder", icon: "filter", keys: ["F"] },
              { id: "palette-save", title: "Save current view", icon: "save-view", disabled: true, reason: "Vault is read-only", keys: ["⌥", "V"] },
            ],
          },
          {
            label: "Create",
            items: [{ id: "palette-new", title: "New task", icon: "plus", keys: ["C"] }],
          },
        ],
      })
    );
  }
  function renderSurfaces() {
    const banner = ExpDom.banner(doc, {
      kind: "stale",
      title: "Vault changed on disk.",
      body: "Reload before editing.",
      actionLabel: "Reload",
    });
    const region = doc.querySelector("#banner-region");
    if (region) region.append(banner);
    const toast = ExpDom.toast(doc, {
      id: "fixture-toast",
      kind: "success",
      title: "Saved",
      body: "Title updated",
      actionLabel: "Undo",
    });
    const toastViewport = doc.querySelector("#toast-viewport");
    if (toastViewport) toastViewport.append(toast);
    view.append(
      ExpDom.emptyState(doc, {
        title: "No tasks match these filters",
        body: "Remove a filter or clear the search to see more work.",
        actionLabel: "Clear filters",
      })
    );
  }

  try {
  if (mode === "board") renderBoard();
  else if (mode === "reading") renderReading();
  else if (mode === "detail") renderDetail();
  else if (mode === "peek") renderPeek();
  else if (mode === "palette") renderPalette();
  else if (mode === "surfaces") renderSurfaces();
  else {
    renderList();
    if (mode === "filtered") renderFilterBar();
  }

  await Promise.all(
    [
      '400 14px "Exponential Sans"',
      '500 14px "Exponential Sans"',
      '600 14px "Exponential Sans"',
      '400 12px "Exponential Mono"',
      '500 12px "Exponential Mono"',
      '600 12px "Exponential Mono"',
    ].map((spec) => document.fonts.load(spec).catch(() => null))
  );
  await document.fonts.ready;
  await new Promise((resolve) => setTimeout(resolve, 100));
  const menuFocusTarget =
    mode === "reading" && params.get("menu") === "export"
      ? doc.querySelector("#export-csv")
      : mode === "reading" && params.get("menu") === "open"
        ? doc.querySelector("#view-menu-export")
        : null;
  const focusTarget =
    menuFocusTarget ||
    ((mode === "list" || mode === "reading") ? doc.querySelector(".exp-row-open") : null);
  if (focusTarget) focusTarget.focus();

  const q = (selector) => doc.querySelector(selector);
  const rect = (selector) => {
    const node = q(selector);
    if (!node) return null;
    const box = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      display: style.display,
      visibility: style.visibility,
      position: style.position,
      overflowY: style.overflowY,
      borderRadius: style.borderTopLeftRadius,
      paddingTop: style.paddingTop,
      paddingRight: style.paddingRight,
      paddingBottom: style.paddingBottom,
      paddingLeft: style.paddingLeft,
      rowGap: style.rowGap,
      columnGap: style.columnGap,
      scrollWidth: node.scrollWidth,
      clientWidth: node.clientWidth,
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
    };
  };
  const all = (selector) => Array.from(doc.querySelectorAll(selector));
  const boxes = (selector) => all(selector).map((node) => {
    const box = node.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height };
  });
  if (focusTarget) {
    focusTarget.focus();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const iconHref = (node) => {
    const use = node ? node.querySelector("use") : null;
    if (!use) return null;
    const href = use.getAttribute("href") || use.getAttribute("xlink:href") || "";
    return {
      href,
      resolves: href.startsWith("#") && Boolean(doc.getElementById(href.slice(1))),
    };
  };
  const readingRows = () =>
    all(".exp-task-row").map((row) => {
      const box = row.getBoundingClientRect();
      const titleNode = row.querySelector(".exp-row-title");
      const titleBox = titleNode ? titleNode.getBoundingClientRect() : null;
      const actionsNode = row.querySelector(".exp-row-actions");
      const actionsBox = actionsNode ? actionsNode.getBoundingClientRect() : null;
      const dateNode = row.querySelector(".exp-row-date");
      const dateBox = dateNode ? dateNode.getBoundingClientRect() : null;
      const checkbox = row.querySelector(".exp-row-checkbox");
      const statusNode = row.querySelector(".exp-status-glyph");
      const priorityNode = row.querySelector(".exp-row-priority");
      return {
        id: row.getAttribute("data-id"),
        state: row.getAttribute("data-state"),
        height: box.height,
        title: titleBox ? { x: titleBox.x, width: titleBox.width } : null,
        titleText: titleNode ? titleNode.textContent : "",
        keyword: statusNode ? String(statusNode.getAttribute("aria-label") || "").replace(/^State: /, "") : "",
        dateText: dateNode ? dateNode.textContent : "",
        actions: actionsBox
          ? {
              x: actionsBox.x,
              width: actionsBox.width,
              opacity: getComputedStyle(actionsNode).opacity,
            }
          : null,
        dateRight: dateBox ? dateBox.x + dateBox.width : null,
        priorityUnset: priorityNode ? priorityNode.getAttribute("data-unset") === "true" : null,
        statusIcon: iconHref(statusNode),
        priorityIcon: iconHref(priorityNode),
        checked: checkbox ? checkbox.getAttribute("aria-checked") === "true" : false,
        peekRail: getComputedStyle(row, "::before").backgroundColor,
      };
    });
  const menuNode = q("#view-menu");
  const exportMenuNode = q("#view-export-menu");
  const menuOpen = Boolean(menuNode && !menuNode.hidden);
  const menuState = (node) => {
    if (!node) return null;
    const box = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      right: box.x + box.width,
      bottom: box.y + box.height,
      clientHeight: node.clientHeight,
      scrollHeight: node.scrollHeight,
      scrollTop: node.scrollTop,
      overflowY: style.overflowY,
    };
  };
  const hitInfo = (selector) => {
    const node = q(selector);
    if (!node) return null;
    const box = node.getBoundingClientRect();
    const hit = doc.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return {
      id: node.id || node.className || node.tagName,
      rect: { x: box.x, y: box.y, width: box.width, height: box.height },
      hit: hit
        ? {
            id: hit.id || null,
            tag: hit.tagName,
            className: typeof hit.className === "string" ? hit.className : "",
            insideExportMenu: exportMenuNode ? exportMenuNode.contains(hit) : false,
            insideViewMenu: menuNode ? menuNode.contains(hit) : false,
          }
        : null,
    };
  };
  const readingRowData = mode === "reading" ? readingRows() : [];
  const readingReport =
    mode === "reading"
      ? {
          heading: {
            title: rect("#view-title"),
            count: rect("#view-count"),
            menuButton: rect("#view-overflow"),
          },
          groupTitles: boxes(".exp-group-header-title"),
          rows: readingRowData,
          pageSize: 50,
          pageCount: Math.ceil(readingRowData.length / 50),
          empty: params.get("filter") === "empty",
          emptyText: q("#view") ? q("#view").textContent : "",
          filterBar: rect("#filter-bar"),
          menu: menuOpen ? rect("#view-menu") : null,
          menuState: menuOpen ? menuState(menuNode) : null,
          exportMenu:
            exportMenuNode && !exportMenuNode.hidden ? rect("#view-export-menu") : null,
          exportMenuState:
            exportMenuNode && !exportMenuNode.hidden ? menuState(exportMenuNode) : null,
          warning: q("#view-export-warning") && !q("#view-export-warning").closest("[hidden]")
            ? rect("#view-export-warning")
            : null,
          warningHit: menuOpen ? hitInfo("#view-export-warning") : null,
          csvHit: menuOpen ? hitInfo("#export-csv") : null,
          markdownHit: menuOpen ? hitInfo("#export-markdown") : null,
          menuText: q("#view-export-menu") ? q("#view-export-menu").textContent : "",
        }
      : null;
  const report = {
    mode,
    errors,
    reading: readingReport,
    viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
    document: {
      scrollWidth: doc.documentElement.scrollWidth,
      clientWidth: doc.documentElement.clientWidth,
      bodyScrollWidth: doc.body.scrollWidth,
      theme: doc.documentElement.getAttribute("data-theme"),
      density: doc.documentElement.getAttribute("data-density"),
    },
    fonts: {
      bodyFamily: getComputedStyle(doc.body).fontFamily,
      sans400: doc.fonts.check('400 14px "Exponential Sans"'),
      sans500: doc.fonts.check('500 14px "Exponential Sans"'),
      sans600: doc.fonts.check('600 14px "Exponential Sans"'),
      mono400: doc.fonts.check('400 12px "Exponential Mono"'),
      mono500: doc.fonts.check('500 12px "Exponential Mono"'),
      mono600: doc.fonts.check('600 12px "Exponential Mono"'),
      status: doc.fonts.status,
    },
    colors: {
      body: getComputedStyle(doc.body).backgroundColor,
      sidebar: q("#sidebar") ? getComputedStyle(q("#sidebar")).backgroundColor : null,
      column: q(".exp-board-column") ? getComputedStyle(q(".exp-board-column")).backgroundColor : null,
      statusStarted: q('.exp-status-glyph[data-kind="started"]')
        ? getComputedStyle(q('.exp-status-glyph[data-kind="started"]')).color
        : null,
    },
    rects: {
      topbar: rect(".exp-topbar"),
      brand: rect(".exp-brand"),
      brandName: rect(".exp-brand-name"),
      vaultLabel: rect("#vault-label"),
      sidebar: rect("#sidebar"),
      viewHeader: rect("#view-header"),
      filterBar: rect("#filter-bar"),
      main: rect("#main-content"),
      groupHeader: rect(".exp-group-header"),
      rows: boxes(".exp-task-row"),
      rowOpen: rect(".exp-row-open"),
      board: rect(".exp-board"),
      boardColumns: boxes(".exp-board-column"),
      cards: boxes(".exp-board-card"),
      boardEmpty: rect(".exp-board-empty"),
      detail: rect(".exp-detail-page"),
      detailGrid: rect(".exp-detail-page .exp-detail-grid"),
      detailLeft: rect(".exp-detail-page .exp-detail-left"),
      detailRail: rect(".exp-detail-page .exp-detail-rail"),
      detailHeader: rect(".exp-detail-page .exp-detail-header"),
      peek: rect(".exp-peek"),
      palette: rect(".exp-palette"),
      paletteInput: rect(".exp-palette-input-row"),
      paletteItem: rect(".exp-palette-item"),
      banner: rect(".exp-banner:not([hidden])"),
      toast: rect(".exp-toast"),
      stateTile: rect(".exp-state-tile"),
      search: rect("#search-trigger"),
      sidebarToggle: rect("#sidebar-toggle"),
      drawerScrim: rect("#drawer-scrim"),
      skipLink: rect(".exp-skip-link"),
    },
    focus: focusTarget
      ? {
          active: doc.activeElement === focusTarget,
          visible: focusTarget.matches(":focus-visible"),
          outlineStyle: getComputedStyle(focusTarget).outlineStyle,
          outlineWidth: getComputedStyle(focusTarget).outlineWidth,
          outlineColor: getComputedStyle(focusTarget).outlineColor,
        }
      : null,
    labels: all(".exp-detail-page .exp-property-label").map((node) => node.textContent),
    detailPropertyList: q(".exp-detail-page .exp-property-list")
      ? {
          display: getComputedStyle(q(".exp-detail-page .exp-property-list")).display,
          columns: getComputedStyle(q(".exp-detail-page .exp-property-list")).gridTemplateColumns,
        }
      : null,
    attributes: {
      peekRole: q(".exp-peek") ? q(".exp-peek").getAttribute("role") : null,
      peekModal: q(".exp-peek") ? q(".exp-peek").getAttribute("aria-modal") : null,
      toastRole: q(".exp-toast") ? q(".exp-toast").getAttribute("role") : null,
      toastLive: q(".exp-toast") ? q(".exp-toast").getAttribute("aria-live") : null,
      bannerRole: q(".exp-banner[data-kind]") ? q(".exp-banner[data-kind]").getAttribute("role") : null,
      paletteRole: q(".exp-palette") ? q(".exp-palette").getAttribute("role") : null,
      paletteModal: q(".exp-palette") ? q(".exp-palette").getAttribute("aria-modal") : null,
      sidebarExpanded: q("#sidebar-toggle") ? q("#sidebar-toggle").getAttribute("aria-expanded") : null,
    },
    stale: stale
      ? {
          hidden: stale.hidden,
          kind: stale.getAttribute("data-kind"),
          role: stale.getAttribute("role"),
          height: stale.getBoundingClientRect().height,
        }
      : null,
    surfacesText: q("#view") ? q("#view").textContent : "",
    surfaceLabels: all(".exp-label").map((node) => node.getAttribute("data-label-color")),
  };
  const pre = doc.createElement("pre");
  pre.id = "geometry-report";
  pre.hidden = true;
  pre.textContent = JSON.stringify(report);
  doc.body.append(pre);
  doc.documentElement.setAttribute("data-fixture-ready", "1");
  } catch (error) {
    const pre = doc.createElement("pre");
    pre.id = "geometry-report";
    pre.hidden = true;
    pre.textContent = JSON.stringify({
      mode,
      errors: errors.concat([String((error && error.stack) || error)]),
      viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
    });
    doc.body.append(pre);
  }
  } catch (outerError) {
    const pre = document.createElement("pre");
    pre.id = "geometry-report";
    pre.hidden = true;
    pre.textContent = JSON.stringify({
      mode: new URLSearchParams(location.search).get("mode") || "list",
      errors: [String((outerError && outerError.stack) || outerError)],
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
    });
    document.body.append(pre);
  }
})();
