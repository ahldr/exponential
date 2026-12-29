"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("./test-helpers/test.js");
const {
  allElements,
  allText,
  byClass,
  byTag,
  click,
  configureWindow,
  createDocument,
  memoryStorage,
  settle,
} = require("./test-helpers/dom.js");
const { createApp } = require("./test-helpers/client.js");
const {
  createGatedClient,
  createMockServer,
  makeFileRecord,
  makeNode,
  makeNodeDetail,
  makeSnapshot,
  rpcResponse,
} = require("./test-helpers/rpc.js");

const dom = require("./dom.js");

function renderedShell() {
  const document = createDocument();
  configureWindow(document, {});
  const app = createApp({
    document,
    window: document.defaultView,
    fetch: async () => {
      throw new Error("shell rendering must not fetch");
    },
    schedule: () => ({ callback() {} }),
    cancelSchedule: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  return { document, app };
}

function attr(node, name) {
  return node.getAttribute(name);
}

function attrNames(node) {
  return allElements(node, () => true).flatMap((element) => element.getAttributeNames());
}

function componentsNode(overrides = {}) {
  return makeNode({
    id: "task-1",
    path: "paged.org",
    line: 1,
    byte_start: 0,
    byte_end: 20,
    exp_key: "CORE-12",
    title: "Draft launch note",
    keyword: "ACTIVE",
    is_terminal: false,
    priority: "A",
    tags: ["ops", "docs"],
    epic: "Launch",
    ...overrides,
  });
}

function componentsDetail(node, overrides = {}) {
  return makeNodeDetail(node, makeFileRecord("paged.org", "file-rev-paged-1"), {
    workflow: {
      supported: true,
      declaration: "#+TODO: TODO ACTIVE | DONE",
      active: ["TODO", "ACTIVE"],
      terminal: ["DONE"],
    },
    tags: node.tags,
    local_tags: node.tags,
    ...overrides,
  });
}

async function renderedPagedSurface(options = {}) {
  const doc = createDocument(options.pathname || "/tasks");
  configureWindow(doc, {
    storage: memoryStorage(),
    retryPrefix: "retry",
    innerWidth: options.innerWidth,
  });
  const node = options.node || componentsNode();
  const detail = options.detail || componentsDetail(node);
  const server = createMockServer(
    makeSnapshot({
      path: node.path,
      nodes: [node],
      files: [{ path: node.path, revision: "file-rev-paged-1" }],
    }),
    {
      paged: true,
      pagedNode: node,
      handlers: {
        "node.detail": () => rpcResponse(detail),
      },
    }
  );
  const client = createGatedClient(server);
  const app = createApp({
    document: doc,
    window: doc.defaultView,
    fetch: client.fetch,
    schedule: () => ({}),
    cancelSchedule: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    now: () => new Date(2026, 11, 27, 12, 0, 0),
  });
  doc.getElementById("token").value = "secret-token";
  await click(doc.getElementById("connect"));
  await settle();
  return { doc, app, client, server, node };
}

/* Static shell, DOM safety and asset boundary */

test("static shell exposes landmarks, regions, local assets and no inline script or style", () => {
  const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
  assert.ok(html.includes("<!doctype html>"));
  assert.ok(html.includes("lang=\"en\""));
  assert.ok(html.includes("href=\"/app.css\""));
  assert.ok(html.includes("src=\"/boot.js\""));
  assert.ok(html.includes("src=\"/app.js\""));
  assert.equal(html.includes("float:"), false);
  assert.equal(html.includes("style="), false);
  assert.equal(/<style\b/i.test(html), false);
  assert.equal(/<script(?![^>]*\bsrc=)/i.test(html), false);
  assert.equal(/\son[a-z]+\s*=/i.test(html), false);
  assert.equal(html.includes("http://"), false);
  assert.equal(html.includes("https://"), false);
  assert.ok(html.includes("name=\"viewport\""));
  assert.equal(html.includes("maximum-scale"), false);
  assert.ok(html.includes('id="app-root"'));
  assert.equal(html.includes('id="app-shell"'), false, "shell markup is owned by Solid");
  assert.equal(html.includes('id="token"'), false, "connection gate markup is owned by Solid");
  for (const id of ["i-mark", "i-plus", "i-search", "i-help", "i-refresh", "i-filter", "i-sliders", "i-sort", "i-command"]) {
    assert.ok(html.includes(`id="${id}"`), `missing symbol ${id}`);
  }

  const { document: doc } = renderedShell();
  const ids = Array.from(doc.querySelectorAll("[id]"), (element) => element.id);
  assert.ok(ids.length >= 60, `expected full rendered shell IDs, got ${ids.length}`);
  assert.equal(new Set(ids).size, ids.length, "rendered shell must have no duplicate IDs");
  assert.equal(doc.querySelector(".exp-skip-link").getAttribute("href"), "#main-content");
  assert.equal(byTag(doc, "header")[0].getAttribute("role"), "banner");
  assert.equal(doc.getElementById("sidebar").getAttribute("aria-label"), "Primary");
  assert.equal(doc.getElementById("main-content").tagName, "MAIN");
  for (const id of [
    "view-header", "filter-bar", "tabs", "peek-region", "palette-root", "modal-root",
    "toast-viewport", "banner-region", "live-polite", "live-assertive", "token", "connect",
    "status", "stale", "reload", "view", "edit-panel", "edit-title", "save-title",
    "view-overflow", "view-menu", "view-menu-export", "view-export-menu",
    "view-export-warning", "export-csv", "export-markdown", "export-warning", "view-query",
  ]) {
    assert.ok(doc.getElementById(id), `missing rendered #${id}`);
  }
  assert.equal(doc.getElementById("tabs").getAttribute("role"), "tablist");
  assert.equal(doc.getElementById("toast-viewport").getAttribute("role"), "region");
  assert.equal(doc.getElementById("live-polite").getAttribute("aria-live"), "polite");
  assert.equal(doc.getElementById("live-assertive").getAttribute("aria-live"), "assertive");
  const sidebarText = allText(doc.getElementById("sidebar"));
  const personal = sidebarText.indexOf("Personal");
  const favorites = sidebarText.indexOf("Favorites");
  const workspace = sidebarText.indexOf("Workspace");
  const scopes = sidebarText.indexOf("Scopes");
  assert.ok(personal > 0 && personal < favorites && favorites < workspace && workspace < scopes);
  for (const label of ["New task", "My work", "Projects", "Settings", "Help"]) {
    assert.ok(sidebarText.includes(label), `sidebar missing ${label}`);
  }
  assert.equal(doc.getElementById("status").textContent, "Not connected");
  assert.equal(doc.getElementById("reload").disabled, true);
  assert.equal(doc.getElementById("mode-indicator").textContent, "NORMAL");
  assert.equal(doc.getElementById("stale").hidden, true);
  assert.equal(doc.getElementById("stale").getAttribute("data-kind"), "stale");
  assert.equal(doc.getElementById("sidebar-toggle").getAttribute("aria-controls"), "sidebar");
  assert.equal(doc.getElementById("connection-gate").hidden, false);
  assert.equal(doc.getElementById("token").type, "password");
  for (const [id, reasonPattern] of [
    ["search-trigger", /Search is not available/i],
    ["help-trigger", /not available/i],
    ["favorite-view", /not available/i],
    ["filter-toggle", /not available/i],
    ["display-toggle", /not available/i],
    ["layout-list", /view queries/i],
    ["layout-board", /view queries/i],
    ["view-search", /Search is not available/i],
    ["peek-toggle", /detail reads/i],
    ["new-task", /Connect to the vault/i],
  ]) {
    const button = doc.getElementById(id);
    assert.ok(button, `missing button ${id}`);
    assert.equal(button.disabled, true, `${id} must be disabled`);
    assert.match(button.getAttribute("title"), reasonPattern, `${id} title reason`);
  }
  const overflow = doc.getElementById("view-overflow");
  assert.equal(overflow.disabled, false, "view overflow menu must be reachable");
  assert.equal(overflow.getAttribute("aria-haspopup"), "menu");
  assert.equal(overflow.getAttribute("aria-expanded"), "false");
  assert.equal(overflow.getAttribute("aria-controls"), "view-menu");
  assert.equal(doc.getElementById("save-view"), null, "unavailable Save view stays out of the toolbar");
  const menu = doc.getElementById("view-menu");
  const exportMenu = doc.getElementById("view-export-menu");
  assert.ok(menu.contains(exportMenu));
  assert.equal(menu.getAttribute("role"), "menu");
  assert.equal(exportMenu.getAttribute("role"), "menu");
  for (const id of ["export-csv", "export-markdown"]) {
    const item = doc.getElementById(id);
    assert.equal(item.getAttribute("role"), "menuitem");
    assert.equal(item.getAttribute("aria-describedby"), "export-warning");
    assert.equal(item.disabled, true);
  }
  assert.ok((html.match(/Exports leave the protected vault/g) || []).length === 0);
  assert.ok((allText(doc.body).match(/Exports leave the protected vault/g) || []).length >= 2);
});

test("DOM helpers render vault text as text and reject unsafe markup, links and inline styles", async () => {
  const doc = createDocument();
  const hostile = `<img src=x onerror="boom()"><script>alert(1)</script>`;
  const row = dom.taskRow(doc, {
    id: "task-1",
    title: hostile,
    keyword: "ACTIVE",
    priority: "A",
    tags: ["ops", "<b>x</b>", "third"],
    deadline: "2026-12-31",
    blocked: true,
    subtaskProgress: { completed: 2, total: 4 },
  }, { rowId: "row-1" });
  assert.equal(byTag(row, "img").length, 0);
  assert.equal(byTag(row, "script").length, 0);
  assert.ok(allText(row).includes(hostile));
  assert.ok(byClass(row, "exp-row-title")[0].textContent === hostile);
  for (const name of attrNames(row)) {
    assert.equal(/^on/i.test(name), false, `event handler attribute leaked: ${name}`);
    assert.notEqual(name, "style");
  }

  const card = dom.boardCard(doc, { id: "task-2", title: hostile, keyword: "TODO", priority: "B", tags: ["a", "b", "c"] });
  assert.equal(byTag(card, "img").length, 0);
  assert.equal(byTag(card, "script").length, 0);
  assert.ok(allText(card).includes(hostile));

  const hostileNode = componentsNode({ id: "task-hostile", title: hostile });
  const hostileDetail = componentsDetail(hostileNode, {
    body: { text: hostile, editable: false, reason: "read-only fixture" },
    tags: [hostile],
    local_tags: [hostile],
    checklists: [{ state: "checked", text: hostile, offset: 120 }],
    relations: {
      outgoing: [
        {
          relationship: "depends_on",
          target_id: "task-dep",
          resolution: "resolved",
          targets: [{ id: "task-dep", exp_key: "DEP-1", title: hostile }],
        },
      ],
      incoming: [],
    },
    activity: [{ timestamp: "2026-12-23 12:00", text: hostile }],
  });
  const detailRun = await renderedPagedSurface({
    pathname: "/tasks/task-hostile",
    node: hostileNode,
    detail: hostileDetail,
  });
  const detail = detailRun.doc.getElementById("view");
  assert.equal(byTag(detail, "img").length, 0);
  assert.equal(byTag(detail, "script").length, 0);
  assert.ok(allText(detail).includes(hostile));
  detailRun.app.dispose();

  const peekRun = await renderedPagedSurface({
    pathname: "/tasks",
    node: hostileNode,
    detail: hostileDetail,
  });
  await click(byClass(peekRun.doc.getElementById("view"), "exp-row-peek")[0]);
  await settle();
  await settle();
  const peek = peekRun.doc.getElementById("peek-region");
  assert.equal(byTag(peek, "img").length, 0);
  assert.equal(byTag(peek, "script").length, 0);
  assert.ok(allText(peek).includes(hostile));
  peekRun.app.dispose();

  assert.equal(dom.safeHref("javascript:alert(1)"), null);
  assert.equal(dom.safeHref("JaVaScRiPt:alert(1)"), null);
  assert.equal(dom.safeHref(" javascript:alert(1)"), null);
  assert.equal(dom.safeHref("java\nscript:alert(1)"), null);
  assert.equal(dom.safeHref("data:text/html,boom"), null);
  assert.equal(dom.safeHref("blob:https://example.invalid/x"), null);
  assert.equal(dom.safeHref("filesystem:https://example.invalid/x"), null);
  assert.equal(dom.safeHref("file:///etc/passwd"), null);
  assert.equal(dom.safeHref("vbscript:msgbox(1)"), null);
  assert.equal(dom.safeHref("//evil.example/x"), null);
  assert.equal(dom.safeHref("\\\\evil.example/x"), null);
  assert.equal(dom.safeHref("/\\evil.example/x"), null);
  assert.equal(dom.safeHref("\\/evil.example/x"), null);
  assert.equal(dom.safeHref("/%5cevil.example/x"), null);
  assert.equal(dom.safeHref("/tasks/../secret"), null);
  assert.equal(dom.safeHref("http:evil.example"), null);
  assert.equal(dom.safeHref("/tasks/123"), "/tasks/123");
  assert.equal(dom.safeHref("notes/guide.org"), "notes/guide.org");
  assert.equal(dom.safeHref("https://example.invalid/x"), "https://example.invalid/x");
  assert.equal(dom.safeHref("mailto:user@example.invalid"), "mailto:user@example.invalid");
  const blocked = dom.link(doc, { href: "javascript:alert(1)", text: "unsafe" });
  assert.equal(blocked.tagName, "SPAN");
  assert.equal(attr(blocked, "href"), null);
  for (const unsafe of ["\\\\evil.example/x", "/\\evil.example/x", "\\/evil.example/x"]) {
    const blockedExternal = dom.link(doc, { href: unsafe, text: "unsafe" });
    assert.equal(blockedExternal.tagName, "SPAN");
    assert.equal(attr(blockedExternal, "href"), null);
  }
  const external = dom.link(doc, { href: "https://example.invalid/x", text: "docs" });
  assert.equal(external.tagName, "A");
  assert.equal(attr(external, "rel"), "noopener noreferrer");
  assert.equal(attr(external, "target"), "_blank");
  const mail = dom.link(doc, { href: "mailto:user@example.invalid", text: "mail" });
  assert.equal(attr(mail, "rel"), "noopener noreferrer");
  assert.equal(attr(mail, "target"), "_blank");
  const internal = dom.link(doc, { href: "/my-work", text: "mine" });
  assert.equal(attr(internal, "rel"), null);
  assert.equal(attr(internal, "target"), null);

  assert.throws(() => dom.h(doc, "div", { style: "color:red" }), /inline styles/);
  assert.throws(() => dom.h(doc, "div", { onclick: "alert(1)" }), /event handler/);
  assert.throws(() => dom.h(doc, "div", { onmouseover: () => {} }), /event handler/);
  assert.throws(() => dom.h(doc, "img", { src: "https://example.invalid/x.png" }), /resource URL/);
  assert.throws(() => dom.h(doc, "img", { src: "javascript:alert(1)" }), /resource URL/);
  assert.throws(() => dom.h(doc, "button", { formaction: "https://example.invalid/post" }), /resource URL/);
  assert.throws(() => dom.h(doc, "iframe", { srcdoc: "<p>x</p>" }), /forbidden URL-bearing/);
  assert.throws(() => dom.h(doc, "img", { srcset: "/a.png 1x" }), /forbidden URL-bearing/);
  assert.throws(() => dom.h(doc, "div", { on: { click: "alert(1)" } }), /must be a function/);
  const localImage = dom.h(doc, "img", { src: "/images/logo.png", alt: "logo" });
  assert.equal(attr(localImage, "src"), "/images/logo.png");
  let clicked = 0;
  const mapped = dom.h(doc, "button", { type: "button", on: { click: () => (clicked += 1) } });
  await click(mapped);
  assert.equal(clicked, 1);
});

test("all bundled scripts and styles avoid forbidden DOM sinks and remote references", () => {
  const files = [
    "app.mjs",
    "boot.js",
    "safe-dom.js",
    "dates.js",
    "fields.js",
    "bulk.js",
    "signals.js",
    "controls.js",
    "views.js",
    "surfaces.js",
    "conflicts.js",
    "dom.js",
    "export.js",
    "workspace.js",
    "dispatcher.js",
    "drafts.js",
    "history.js",
    "composer.js",
    "remap.js",
    "legacy-hosts.js",
    "ui/globals.js",
    "ui/model.js",
    "ui/mount.jsx",
    "ui/primitives.jsx",
    "ui/inline-title.jsx",
    "ui/shell.jsx",
    "ui/overlays.jsx",
    "ui/keymap.jsx",
  ];
  for (const file of files) {
    const source = fs.readFileSync(path.join(__dirname, file), "utf8");
    for (const forbidden of [
      "innerHTML",
      "outerHTML",
      "insertAdjacentHTML",
      "document.write",
      "eval(",
      "new Function",
      "http://",
      "https://",
      "console.",
      "sessionStorage",
      "indexedDB",
      "caches.",
      "document.cookie",
      "serviceWorker",
      "WebSocket",
      "EventSource",
      "location.href",
      "location.search",
      "URLSearchParams",
    ]) {
      assert.equal(source.includes(forbidden), false, `${file} contains ${forbidden}`);
    }
    if (file !== "app.mjs") {
      assert.equal(source.includes("history."), false, `${file} contains history.`);
    }
    if (file !== "app.mjs" && file !== "boot.js") {
      assert.equal(source.includes("localStorage"), false, `${file} uses persistent storage`);
    }
  }
  const app = fs.readFileSync(path.join(__dirname, "app.mjs"), "utf8");
  assert.ok(app.includes("exponential.web.sidebar."));
  assert.equal(app.includes("window.history"), false);
  const appHistorySource = app.replace(/\.\/history\.js/g, "");
  for (const match of appHistorySource.matchAll(/history\.([A-Za-z]+)/g)) {
    assert.ok(["pushState", "replaceState"].includes(match[1]), `unexpected history.${match[1]}`);
  }
  const boot = fs.readFileSync(path.join(__dirname, "boot.js"), "utf8");
  assert.ok(boot.includes("exponential.web.preferences."));
  assert.ok(boot.includes("exponential.web.active-vault"));
  assert.equal(boot.includes('getItem("exponential.web.preferences")'), false);
  assert.equal(boot.includes("setItem"), false);
  const css = fs.readFileSync(path.join(__dirname, "app.css"), "utf8");
  assert.equal(/url\(\s*["']?https?:/i.test(css), false);
  assert.equal(css.includes("@import"), false);
  assert.equal(css.includes("backdrop-filter"), false);
  const remoteGradients = css.match(/linear-gradient/gi) || [];
  assert.equal(remoteGradients.length, 0);
});

/* Component primitives */

test("task row uses native focusable buttons with selection states and overflow", async () => {
  const doc = createDocument();
  let opened = 0;
  let toggled = null;
  let peeked = 0;
  const row = dom.taskRow(
    doc,
    {
      id: "task-1",
      key: "CORE-12",
      title: "Draft launch note",
      keyword: "ACTIVE",
      priority: "B",
      tags: ["writing", "docs", "ops"],
      project: "Launch",
      deadline: "2026-12-31",
      scheduled: "2026-12-28",
      blocked: true,
      subtaskProgress: { completed: 2, total: 4 },
      selected: true,
      rowState: "peek-current",
    },
    {
      rowId: "row-1",
      onOpen: () => {
        opened += 1;
      },
      onToggleSelect: (item) => {
        toggled = item;
      },
      onPeek: () => {
        peeked += 1;
      },
      onOverflow: () => {},
    }
  );
  assert.equal(row.tagName, "DIV");
  assert.equal(attr(row, "role"), "listitem");
  assert.equal(attr(row, "tabindex"), null);
  assert.equal(attr(row, "data-state"), "peek-current");
  assert.equal(attr(row, "data-id"), "task-1");
  assert.equal(byTag(row, "button").length, 4);
  const open = byClass(row, "exp-row-open")[0];
  assert.equal(open.tagName, "BUTTON");
  assert.equal(attr(open, "type"), "button");
  assert.equal(attr(open, "tabindex"), null);
  assert.equal(attr(open, "aria-pressed"), "true");
  assert.match(attr(open, "aria-label"), /Draft launch note/);
  assert.match(attr(open, "aria-label"), /ACTIVE/);
  assert.match(attr(open, "aria-label"), /Medium priority/);
  assert.match(attr(open, "aria-label"), /Blocked/);
  const glyph = byClass(open, "exp-status-glyph")[0];
  assert.equal(attr(glyph, "role"), "img");
  assert.equal(attr(glyph, "aria-label"), "State: ACTIVE");
  assert.equal(attr(glyph, "data-kind"), "started");
  const priority = byClass(open, "exp-priority-glyph")[0];
  assert.equal(attr(priority, "aria-label"), "Priority: Medium");
  assert.equal(attr(priority, "data-level"), "medium");
  assert.ok(row.classList.contains("exp-row-has-actions"));
  assert.ok(row.classList.contains("exp-row-has-two-actions"));
  const tags = byClass(open, "exp-label");
  assert.equal(tags.length, 2);
  assert.ok(allText(open).includes("+1"));
  assert.ok(allText(open).includes("Blocked"));
  const progress = byClass(open, "exp-progress-ring")[0];
  assert.equal(attr(progress, "role"), "progressbar");
  assert.equal(attr(progress, "aria-valuenow"), "2");
  assert.equal(attr(progress, "aria-valuemax"), "4");
  const hideAttrs = allElements(open, (element) => attr(element, "data-hide") !== null).map((element) => attr(element, "data-hide"));
  for (const hide of ["labels", "project", "date", "subtasks"]) assert.ok(hideAttrs.includes(hide));
  const checkbox = byClass(row, "exp-row-checkbox")[0];
  assert.equal(checkbox.tagName, "BUTTON");
  assert.equal(attr(checkbox, "role"), "checkbox");
  assert.equal(attr(checkbox, "aria-checked"), "true");
  assert.equal(attr(checkbox, "aria-label"), "Select Draft launch note");
  await click(checkbox);
  assert.equal(toggled.id, "task-1");
  assert.equal(opened, 0);
  await click(open);
  assert.equal(opened, 1);
  const peekButton = byClass(row, "exp-row-peek")[0];
  assert.equal(peekButton.tagName, "BUTTON");
  await click(peekButton);
  assert.equal(peeked, 1);
  assert.equal(opened, 1);

  const blank = dom.taskRow(doc, { id: "task-2", title: "", keyword: "TODO" });
  const blankOpen = byClass(blank, "exp-row-open")[0];
  assert.equal(byClass(blank, "exp-row-title")[0].textContent, "Untitled task");
  assert.ok(byClass(blank, "exp-row-title")[0].className.includes("is-blank"));
  assert.equal(attr(blankOpen, "aria-pressed"), "false");
  assert.equal(attr(blank, "data-state"), "rest");
  const blankPriority = byClass(blankOpen, "exp-row-priority")[0];
  assert.equal(attr(blankPriority, "data-unset"), "true");
  assert.equal(attr(blankPriority, "aria-hidden"), "true");
  assert.equal(attr(blankPriority, "role"), null);
  assert.equal(attr(blankOpen, "aria-label").includes("priority"), false);

  const low = dom.taskRow(doc, {
    id: "task-low",
    title: "Low priority task",
    keyword: "TODO",
    priority: "C",
  });
  const lowOpen = byClass(low, "exp-row-open")[0];
  assert.equal(attr(byClass(lowOpen, "exp-row-priority")[0], "data-level"), "low");
  assert.ok(byClass(lowOpen, "exp-status-glyph")[0], "low priority keeps the workflow silhouette");
  assert.match(attr(lowOpen, "aria-label"), /Low priority/);

  let folded = false;
  const branch = dom.taskRow(
    createDocument(),
    { id: "branch", title: "Branch with child", keyword: "TODO", selected: false },
    { fold: { collapsed: true, onToggle: () => (folded = true) } }
  );
  const foldButton = byClass(branch, "exp-row-fold")[0];
  assert.ok(foldButton);
  assert.equal(foldButton.tagName, "BUTTON");
  assert.equal(attr(foldButton, "aria-expanded"), "false");
  assert.match(attr(foldButton, "aria-label"), /Expand Branch with child/);
  assert.ok(Array.from(byClass(branch, "exp-row-gutter")[0].children).includes(foldButton));
  await click(foldButton);
  assert.equal(folded, true);
});

test("board column and card primitives expose labels, drop states and empty placeholders", async () => {
  const doc = createDocument();
  let opened = null;
  const card = dom.boardCard(
    doc,
    {
      id: "card-1",
      key: "CORE-12",
      title: "Draft launch note",
      keyword: "ACTIVE",
      priority: "A",
      tags: ["writing", "ops", "extra"],
      deadline: "2026-12-31",
      effort: "0:45",
      energy: "High",
      blocked: true,
      subtaskProgress: { completed: 1, total: 3 },
      selected: true,
      dragging: true,
      slotHeight: "88",
    },
    { onOpen: (item) => (opened = item) }
  );
  assert.equal(attr(card, "role"), "listitem");
  assert.equal(byClass(card, "exp-card").length, 1);
  const button = byClass(card, "exp-board-card")[0];
  assert.equal(button.tagName, "BUTTON");
  assert.equal(attr(button, "type"), "button");
  assert.equal(attr(button, "data-dragging"), "true");
  assert.match(attr(button, "aria-label"), /High priority/);
  assert.ok(allText(card).includes("Blocked"));
  assert.ok(allText(card).includes("1/3"));
  assert.ok(allText(card).includes("+1"));
  assert.equal(byTag(card, "img").length, 0);
  await click(button);
  assert.equal(opened.id, "card-1");

  const column = dom.boardColumn(doc, {
    label: "ACTIVE",
    count: 1,
    items: [{ id: "card-1", title: "Draft launch note", keyword: "ACTIVE", priority: "A" }],
    onAdd: () => {},
    onOverflow: () => {},
    dropTarget: true,
  });
  assert.equal(column.tagName, "SECTION");
  assert.equal(attr(column, "role"), "region");
  assert.equal(attr(column, "aria-label"), "ACTIVE · 1 task");
  assert.equal(attr(column, "data-drop-target"), "true");
  assert.ok(allText(column).includes("ACTIVE"));
  assert.ok(byClass(column, "exp-drop-indicator")[0].hidden);

  const empty = dom.boardColumn(doc, { label: "DONE", count: 0, items: [] });
  assert.ok(allText(empty).includes("No tasks"));
  assert.equal(byClass(empty, "exp-board-empty").length, 1);
  assert.equal(attr(empty, "aria-label"), "DONE · 0 tasks");
});

test("peek and detail expose modal semantics, clamp controls, links and fixed property order", async () => {
  const detailNode = componentsNode({
    deadline: null,
    scheduled: null,
    tags: ["ops", "docs"],
  });
  const detailRun = await renderedPagedSurface({
    pathname: "/tasks/task-1",
    node: detailNode,
    detail: componentsDetail(detailNode, { body: { text: "", editable: true } }),
  });
  const detail = detailRun.doc.getElementById("view");
  const labels = byClass(detail, "exp-property-label").map((element) => element.textContent);
  assert.deepEqual(labels, dom.DETAIL_PROPERTY_ORDER);
  assert.equal(labels[0], "State");
  assert.equal(labels.at(-1), "Source & timestamps");
  assert.ok(allText(detail).includes("Cycle not configured"));
  assert.ok(allText(detail).includes("No deadline"));
  assert.ok(allText(detail).includes("paged.org:1"));
  assert.ok(allText(detail).includes("Add a description…"));
  assert.ok(byClass(detail, "exp-property-trigger").some((element) => element.disabled));
  assert.equal(allText(detail).toLowerCase().includes("assignee"), false);
  assert.equal(allText(detail).toLowerCase().includes("reaction"), false);
  assert.equal(allText(detail).toLowerCase().includes("comment"), false);
  detailRun.app.dispose();

  const peekNode = componentsNode({
    title: "Draft launch note",
    tags: ["ops", "docs"],
    deadline: "<2026-12-31 Thu>",
    scheduled: "<2026-12-28 Mon>",
  });
  const peekDetail = componentsDetail(peekNode, {
    body: { text: "Long description", editable: true },
    children: [1, 2, 3, 4, 5, 6, 7].map((index) => ({
      id: `s-${index}`,
      key: `S-${index}`,
      title: `Subtask ${index}`,
      keyword: "TODO",
      is_terminal: false,
    })),
    activity: [1, 2, 3, 4].map((index) => ({
      timestamp: `2026-12-2${index} 12:00`,
      text: `Event ${index}`,
    })),
  });
  const peekRun = await renderedPagedSurface({
    pathname: "/tasks",
    node: peekNode,
    detail: peekDetail,
  });
  await click(byClass(peekRun.doc.getElementById("view"), "exp-row-peek")[0]);
  await settle();
  await settle();
  const peek = byClass(peekRun.doc.getElementById("peek-region"), "exp-peek")[0];
  assert.ok(peek);
  assert.equal(peek.tagName, "SECTION");
  assert.equal(attr(peek, "role"), "complementary");
  assert.equal(attr(peek, "aria-modal"), "false");
  assert.match(attr(peek, "aria-label"), /Peek: Draft launch note/);
  assert.equal(byClass(peek, "exp-peek-resize")[0].tagName, "DIV");
  assert.equal(attr(byClass(peek, "exp-peek-resize")[0], "role"), "separator");
  assert.equal(byClass(peek, "exp-peek-close")[0].tagName, "BUTTON");
  assert.equal(attr(byClass(peek, "exp-peek-close")[0], "aria-label"), "Close peek");
  assert.ok(byClass(peek, "exp-peek-open").length === 1);
  assert.ok(byClass(peek, "exp-peek-description")[0].classList.contains("is-clamped"));
  assert.ok(allText(peek).includes("2 more"));
  assert.ok(allText(peek).includes("Event 3"));
  assert.equal(allText(peek).includes("Event 4"), false);
  assert.equal(allText(peek).includes("Show more"), false);
  peekRun.app.dispose();

  const compactRun = await renderedPagedSurface({
    pathname: "/tasks",
    node: peekNode,
    detail: peekDetail,
    innerWidth: 900,
  });
  await click(byClass(compactRun.doc.getElementById("view"), "exp-row-peek")[0]);
  await settle();
  await settle();
  const modal = byClass(compactRun.doc.getElementById("peek-region"), "exp-peek")[0];
  assert.equal(attr(modal, "role"), "dialog");
  assert.equal(attr(modal, "aria-modal"), "true");
  const labelledBy = attr(modal, "aria-labelledby");
  assert.ok(labelledBy);
  const title = compactRun.doc.getElementById(labelledBy);
  assert.ok(title);
  assert.equal(title.tagName, "H2");
  assert.equal(title.textContent, "Draft launch note");
  compactRun.app.dispose();
});

test("pickers, date picker and command palette provide combobox/listbox semantics", () => {
  const doc = createDocument();
  const picker = dom.picker(doc, {
    id: "status-picker",
    label: "Status",
    searchable: true,
    activeId: "ACTIVE",
    width: 280,
    options: [
      { id: "INBOX", label: "INBOX", glyph: "INBOX" },
      { id: "ACTIVE", label: "ACTIVE", selected: true, glyph: "ACTIVE" },
      { id: "WAITING", label: "WAITING", description: "Waiting", glyph: "WAITING", disabled: true, reason: "Unsupported workflow" },
      { id: "CYCLE", label: "Cycle", disabled: true, reason: "Cycle not configured" },
    ],
    footerHint: "↑↓ move · ↵ select · Esc close",
  });
  assert.ok(byClass(picker, "exp-scrim").length === 1);
  const listbox = byClass(picker, "exp-picker-list")[0];
  assert.equal(attr(listbox, "role"), "listbox");
  const input = byClass(picker, "exp-picker-search")[0];
  assert.equal(attr(input, "role"), "combobox");
  assert.equal(attr(input, "aria-expanded"), "true");
  assert.equal(attr(input, "aria-controls"), listbox.id);
  const options = byClass(picker, "exp-picker-option");
  assert.equal(options.length, 4);
  assert.equal(attr(options[1], "aria-selected"), "true");
  assert.equal(attr(options[1], "data-active"), "true");
  assert.equal(attr(options[2], "aria-disabled"), "true");
  assert.ok(allText(options[2]).includes("Unsupported workflow"));
  assert.ok(allText(options[3]).includes("Cycle not configured"));
  assert.equal(byClass(picker, "exp-picker-option-check").length, 1);
  assert.ok(allText(picker).includes("↑↓ move · ↵ select · Esc close"));

  assert.deepEqual(dom.parseDateQuickValue("today", "2026-12-23"), { ok: true, value: "2026-12-23" });
  assert.deepEqual(dom.parseDateQuickValue("tomorrow", "2026-12-23"), { ok: true, value: "2026-12-24" });
  assert.deepEqual(dom.parseDateQuickValue("+3d", "2026-12-23"), { ok: true, value: "2026-12-26" });
  assert.deepEqual(dom.parseDateQuickValue("fri", "2026-12-23"), { ok: true, value: "2026-12-25" });
  assert.deepEqual(dom.parseDateQuickValue("2026-02-28", "2026-12-23"), { ok: true, value: "2026-02-28" });
  assert.equal(dom.parseDateQuickValue("2026-02-30", "2026-12-23").ok, false);
  assert.equal(dom.parseDateQuickValue("someday", "2026-12-23").ok, false);

  const date = dom.datePicker(doc, {
    id: "deadline-picker",
    label: "Deadline",
    value: "2026-12-24",
    today: "2026-12-23",
    error: "Enter YYYY-MM-DD, today, tomorrow, +Nd or a weekday.",
  });
  const error = byClass(date, "exp-field-error")[0];
  assert.equal(attr(error, "role"), "alert");
  assert.equal(attr(byClass(date, "exp-input")[0], "aria-invalid"), "true");
  assert.ok(byClass(date, "exp-calendar-day").some((cell) => attr(cell, "data-today") === "true"));
  assert.ok(byClass(date, "exp-calendar-day").some((cell) => attr(cell, "aria-selected") === "true"));
  assert.ok(allText(date).includes("Today") && allText(date).includes("Tomorrow") && allText(date).includes("Clear"));

  const palette = dom.commandPalette(doc, {
    id: "palette",
    query: "bo",
    prefix: ">",
    activeId: "cmd-board",
    sections: [
      {
        label: "Actions",
        items: [
          { id: "cmd-board", title: "Switch to board layout", icon: "board", keys: ["⌘", "B"] },
          { id: "cmd-save", title: "Save view", disabled: true, reason: "Vault is read-only", keys: ["⌥", "V"] },
        ],
      },
    ],
  });
  const dialog = byClass(palette, "exp-palette")[0];
  assert.equal(attr(dialog, "role"), "dialog");
  assert.equal(attr(dialog, "aria-modal"), "true");
  const combobox = byClass(palette, "exp-palette-input")[0];
  assert.equal(attr(combobox, "role"), "combobox");
  assert.equal(attr(combobox, "aria-expanded"), "true");
  assert.equal(attr(combobox, "aria-controls"), "palette-list");
  assert.equal(attr(combobox, "aria-activedescendant"), "cmd-board");
  assert.equal(combobox.value, "bo");
  const rows = byClass(palette, "exp-palette-item");
  assert.equal(rows.length, 2);
  assert.equal(attr(rows[0], "data-active"), "true");
  assert.equal(attr(rows[1], "aria-disabled"), "true");
  assert.ok(allText(rows[1]).includes("Vault is read-only"));
  assert.ok(byClass(palette, "exp-kbd").length >= 6);
  assert.ok(allText(palette).includes("Navigate") && allText(palette).includes("Close") && allText(palette).includes("Tab"));

  const emptyPalette = dom.commandPalette(doc, {
    id: "empty-palette",
    query: "zzz",
    sections: [{ label: "Actions", items: [] }],
  });
  assert.ok(allText(emptyPalette).includes("No commands match “zzz”"));
  const longQuery = dom.commandPalette(doc, {
    id: "long-palette",
    query: "x".repeat(200),
    sections: [],
  });
  assert.equal(byClass(longQuery, "exp-palette-input")[0].value.length, 120);
});

test("toasts, banners, states, progress and live regions keep documented semantics", () => {
  const doc = createDocument();
  const success = dom.toast(doc, { id: "t1", kind: "success", title: "Saved", body: "Title updated", actionLabel: "Undo" });
  assert.equal(attr(success, "role"), "status");
  assert.equal(attr(success, "aria-live"), "polite");
  assert.equal(byClass(success, "exp-toast-action").length, 1);
  assert.equal(attr(byClass(success, "exp-toast-close")[0], "aria-label"), "Dismiss notification");
  const danger = dom.toast(doc, { id: "t2", kind: "danger", title: "Save refused" });
  assert.equal(attr(danger, "role"), "alert");
  assert.equal(attr(danger, "aria-live"), "assertive");

  const stale = dom.banner(doc, { kind: "stale", title: "Vault changed on disk.", body: "Reload before editing.", actionLabel: "Reload" });
  assert.equal(attr(stale, "role"), "alert");
  assert.equal(attr(stale, "tabindex"), "-1");
  assert.equal(attr(stale, "data-kind"), "stale");
  assert.ok(allText(stale).includes("Reload before editing."));
  const info = dom.banner(doc, { kind: "info", body: "Vault is read-only. Browsing and search work; edits are disabled." });
  assert.equal(attr(info, "role"), "status");

  const empty = dom.emptyState(doc, { onAction: () => {} });
  assert.equal(attr(empty, "role"), "status");
  assert.ok(allText(empty).includes("No tasks yet"));
  assert.ok(allText(empty).includes("Capture a task with c or create one here."));
  assert.ok(allText(empty).includes("New task"));
  const filtered = dom.emptyState(doc, { kind: "filtered" });
  assert.ok(allText(filtered).includes("No tasks match these filters"));
  assert.ok(allText(filtered).includes("Remove a filter or clear the search to see more work."));
  assert.ok(allText(filtered).includes("Clear filters"));

  const loading = dom.loadingState(doc, { rows: 3 });
  assert.equal(attr(loading, "role"), "status");
  assert.equal(attr(loading, "aria-live"), "polite");
  assert.equal(byClass(loading, "exp-skeleton-row").length, 3);
  assert.ok(allText(loading).includes("Loading vault…"));
  assert.equal(byClass(loading, "exp-skeleton-list")[0].getAttribute("aria-hidden"), "true");

  const error = dom.errorState(doc, {
    reason: "The index is stale",
    details: "index-error: rebuild required",
    onRetry: () => {},
  });
  assert.equal(attr(error, "role"), "alert");
  assert.ok(allText(error).includes("Could not load this view"));
  assert.ok(allText(error).includes("The index is stale. The vault files were not changed."));
  assert.ok(allText(error).includes("Retry"));
  assert.ok(allText(error).includes("Details"));
  assert.ok(allText(error).includes("index-error: rebuild required"));

  const bar = dom.progressBar(doc, { completed: 2, total: 4, label: "Sub-tasks" });
  assert.equal(attr(bar, "role"), "progressbar");
  assert.equal(attr(bar, "aria-valuemin"), "0");
  assert.equal(attr(bar, "aria-valuemax"), "4");
  assert.equal(attr(bar, "aria-valuenow"), "2");
  assert.equal(attr(bar, "aria-label"), "Sub-tasks");
  assert.ok(allText(bar).includes("2/4"));
  const ring = dom.progressRing(doc, { completed: 4, total: 4 });
  assert.equal(attr(ring, "role"), "progressbar");
  assert.equal(attr(ring, "data-complete"), "true");
  assert.ok(allText(ring).includes("4/4"));

  assert.equal(dom.countBadge(doc, 1200).textContent, "999+");
  assert.ok(allText(dom.urgencyBadge(doc, "overdue")).includes("Overdue"));
  assert.ok(allText(dom.urgencyBadge(doc, "due-today")).includes("Due today"));
  assert.ok(allText(dom.urgencyBadge(doc, "blocked")).includes("Blocked"));
  assert.ok(allText(dom.urgencyBadge(doc, "waiting")).includes("Waiting"));
  assert.ok(allText(dom.urgencyBadge(doc, "due-soon")).includes("Due soon"));
  assert.equal(dom.tagColor("ops"), dom.tagColor("ops"));
  for (const tag of ["ops", "docs", "bug", "writing", "home", "health", "rose", "violet"]) {
    assert.ok(dom.LABEL_COLORS.includes(dom.tagColor(tag)));
  }
  const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
  const symbolIds = new Set(
    Array.from(html.matchAll(/<symbol id="([^"]+)"/g), (match) => match[1])
  );
  const assertIconUseResolves = (wrapper, label) => {
    const use = byTag(wrapper, "use")[0];
    assert.ok(use, `${label} renders a use element`);
    const href = attr(use, "href");
    assert.ok(href && href.startsWith("#"), `${label} href is local: ${href}`);
    assert.ok(symbolIds.has(href.slice(1)), `${label} references existing symbol ${href}`);
  };
  for (const keyword of ["INBOX", "TODO", "NEXT", "ACTIVE", "WAITING", "SOMEDAY", "DONE", "CANCELLED"]) {
    const glyph = dom.statusGlyph(doc, keyword);
    assert.equal(attr(glyph, "role"), "img");
    assert.match(attr(glyph, "aria-label"), new RegExp("^State: " + keyword + "$"));
    assertIconUseResolves(glyph, `state ${keyword}`);
  }
  for (const priority of ["A", "B", "C", "NONE"]) {
    assertIconUseResolves(dom.priorityGlyph(doc, priority), `priority ${priority}`);
  }
  const checkIcon = dom.icon(doc, "check");
  assert.equal(attr(byTag(checkIcon, "use")[0], "href"), "#i-check");
  assert.equal(dom.normalizeState({ keyword: "CUSTOM", isTerminal: true }).kind, "canceled");
  assert.equal(dom.normalizeState({ keyword: "CUSTOM", isTerminal: false }).kind, "unstarted");
  assert.equal(dom.normalizePriority("B").label, "Medium");
  assert.equal(dom.normalizePriority("Urgent").label, "No priority");

  const { document: shellDoc } = renderedShell();
  assert.equal(dom.announce(shellDoc, "Selection cleared.", { assertive: false }).textContent, "Selection cleared.");
  assert.equal(shellDoc.querySelector("#live-assertive").textContent, "");
  assert.equal(dom.announce(shellDoc, "Vault changed on disk.", { assertive: true }).textContent, "Vault changed on disk.");
  assert.equal(shellDoc.querySelector("#live-assertive").textContent, "Vault changed on disk.");

  const group = dom.groupHeader(doc, { label: "ACTIVE", count: 8, status: "ACTIVE", collapsed: false });
  assert.equal(attr(byClass(group, "exp-group-header-title")[0], "aria-expanded"), "true");
  const collapsed = dom.groupHeader(doc, { label: "DONE", count: 2, collapsed: true });
  assert.equal(attr(byClass(collapsed, "exp-group-header-title")[0], "aria-expanded"), "false");
});

/* Tokens, contrast, geometry and design tokens */

function block(css, selector) {
  const start = css.indexOf(selector + " {");
  assert.ok(start >= 0, `missing selector ${selector}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("\n}", open);
  assert.ok(close > open, `unterminated block ${selector}`);
  return css.slice(open + 1, close);
}

function tokens(blockText) {
  const map = new Map();
  const pattern = /--([a-z0-9-]+)\s*:\s*([^;]+);/gi;
  let match;
  while ((match = pattern.exec(blockText))) map.set(match[1], match[2].trim());
  return map;
}

function rgb(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  assert.ok(match, `expected 6-digit hex color, got ${hex}`);
  const value = Number.parseInt(match[1], 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function luminance(hex) {
  const channels = rgb(hex).map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(a, b) {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

test("design tokens define dark, light and dense values with AA contrast minima", () => {
  const css = fs.readFileSync(path.join(__dirname, "app.css"), "utf8");
  const dark = tokens(block(css, ":root"));
  const light = tokens(block(css, ":root[data-theme=\"light\"]"));
  const dense = tokens(block(css, ":root[data-density=\"dense\"]"));
  assert.ok(dark.size > 110);
  assert.ok(light.size > 80);

  for (const key of [
    "text-primary",
    "text-secondary",
    "text-tertiary",
    "accent",
    "focus",
    "danger",
    "status-triage",
    "status-completed",
    "priority-high",
    "border-control",
    "label-fg",
  ]) {
    assert.ok(dark.has(key), `dark missing --${key}`);
    assert.ok(light.has(key), `light missing --${key}`);
  }

  const surfaces = ["bg-canvas", "bg-surface-1", "bg-surface-2", "bg-hover", "bg-selected", "bg-visual"];
  for (const [name, table, minimums] of [
    ["dark", dark, { "text-primary": 4.5, "text-secondary": 4.5, "text-tertiary": 4.5, accent: 3, focus: 3 }],
    ["light", light, { "text-primary": 4.5, "text-secondary": 4.5, "text-tertiary": 4.5, accent: 3, focus: 3 }],
  ]) {
    for (const surface of surfaces) {
      const background = table.get(surface);
      for (const [foreground, minimum] of Object.entries(minimums)) {
        const ratio = contrast(table.get(foreground), background);
        assert.ok(
          ratio >= minimum,
          `${name} --${foreground} on --${surface} contrast ${ratio.toFixed(2)} < ${minimum}`
        );
      }
    }
    assert.ok(contrast("#FFFFFF", table.get("accent-solid")) >= 4.5, `${name} white on accent-solid`);
    assert.ok(contrast("#FFFFFF", table.get("danger-solid")) >= 4.5, `${name} white on danger-solid`);
    assert.ok(contrast(table.get("border-control"), table.get("bg-canvas")) >= 3, `${name} control border`);
    for (const status of [
      "status-triage",
      "status-backlog",
      "status-unstarted",
      "status-started",
      "status-waiting",
      "status-completed",
      "status-canceled",
      "priority-none",
      "priority-low",
      "priority-medium",
      "priority-high",
    ]) {
      assert.ok(contrast(table.get(status), table.get("bg-surface-1")) >= 3, `${name} --${status}`);
    }
    for (const label of ["slate", "blue", "cyan", "green", "amber", "orange", "rose", "violet"]) {
      assert.ok(
        contrast(table.get("label-fg"), table.get(`label-${label}-bg`)) >= 4.5,
        `${name} label ${label}`
      );
    }
  }
  assert.ok(contrast(dark.get("danger"), dark.get("bg-surface-2")) >= 4.5);
  assert.ok(contrast(light.get("danger"), light.get("bg-surface-2")) >= 4.5);

  const expected = {
    "topbar-h": "48px",
    "sidebar-w": "232px",
    "sidebar-collapsed-w": "48px",
    "sidebar-item-h": "32px",
    "view-header-h": "48px",
    "filterbar-h": "40px",
    "group-header-h": "38px",
    "row-h": "40px",
    "detail-header-h": "44px",
    "peek-w": "560px",
    "content-max": "1480px",
    "view-pad-x": "16px",
    "list-pad-x": "8px",
    "detail-max-w": "1120px",
    "detail-props-w": "300px",
    "detail-gap": "32px",
    "detail-left-max-w": "760px",
    "board-col-w": "276px",
    "board-gap": "12px",
    "card-gap": "8px",
    "card-pad": "12px",
    "card-min-h": "88px",
    "col-h": "36px",
    "control-sm": "24px",
    "control-md": "28px",
    "control-lg": "32px",
    "hit-min": "24px",
    "touch-min": "44px",
    "drawer-w": "232px",
    "palette-w": "640px",
    "toast-w": "360px",
    "inbox-list-w": "360px",
    "modal-w-s": "400px",
    "modal-w-m": "520px",
    "modal-w-l": "640px",
    "modal-w-xl": "760px",
    "scrollbar-w": "10px",
    "radius-xs": "4px",
    "radius-sm": "6px",
    "radius-md": "8px",
    "radius-lg": "10px",
    "radius-xl": "12px",
    "radius-full": "9999px",
    "dur-1": "80ms",
    "dur-2": "120ms",
    "dur-3": "180ms",
    "dur-4": "240ms",
  };
  for (const [key, value] of Object.entries(expected)) {
    assert.equal(dark.get(key), value, `comfortable --${key}`);
  }
  const expectedDense = {
    "topbar-h": "44px",
    "sidebar-item-h": "28px",
    "view-header-h": "44px",
    "filterbar-h": "36px",
    "group-header-h": "32px",
    "row-h": "32px",
    "detail-header-h": "40px",
    "board-col-w": "252px",
    "board-gap": "10px",
    "card-gap": "6px",
    "card-pad": "8px 10px",
    "card-min-h": "72px",
    "col-h": "32px",
    "control-sm": "22px",
    "control-md": "24px",
    "control-lg": "28px",
    "inbox-list-w": "320px",
    "scrollbar-w": "8px",
  };
  for (const [key, value] of Object.entries(expectedDense)) {
    assert.equal(dense.get(key), value, `dense --${key}`);
  }
  for (const token of [
    "--space-0", "--space-0-5", "--space-1", "--space-1-5", "--space-2", "--space-2-5",
    "--space-3", "--space-3-5", "--space-4", "--space-5", "--space-6", "--space-7",
    "--space-8", "--space-10", "--space-12", "--space-14", "--space-16", "--space-20", "--space-24",
  ]) {
    assert.ok(css.includes(token + ":"), `missing ${token}`);
  }

  const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
  assert.ok(html.includes("data-theme=\"dark\""));
  assert.ok(html.includes("data-density=\"comfortable\""));
  assert.ok(css.includes("color-scheme: dark"));
  assert.ok(css.includes("color-scheme: light"));
  assert.ok(css.includes("@media (prefers-reduced-motion: reduce)"));
  assert.ok(css.includes("@media (forced-colors: active)"));
  assert.ok(css.includes("@media (prefers-contrast: more)"));
  assert.ok(css.includes("@media (pointer: coarse)"));
  assert.ok(css.includes("max-width: 1199px"));
  assert.ok(css.includes("max-width: 1023px"));
  assert.ok(css.includes("max-width: 719px"));
  assert.ok(css.includes("top: var(--view-header-h)"));
  assert.ok(css.includes("overflow-y: auto"));
  assert.ok(css.includes("scroll-snap-type"));
  for (const selector of [
    ".exp-skip-link",
    ".exp-visually-hidden",
    ".exp-topbar",
    ".exp-sidebar",
    ".exp-nav-item",
    ".exp-view-header",
    ".exp-view-heading",
    ".exp-menu",
    ".exp-menu-item",
    ".exp-submenu",
    ".exp-menu-warning",
    ".exp-filter-bar",
    ".exp-filter-query",
    ".exp-filter-chip",
    ".exp-tab",
    ".exp-drawer-scrim",
    ".exp-group-header",
    ".exp-task-row",
    ".exp-row-open",
    ".exp-board-column",
    ".exp-board-card",
    ".exp-peek",
    ".exp-detail",
    ".exp-detail-grid",
    ".exp-picker",
    ".exp-palette",
    ".exp-modal",
    ".exp-toast",
    ".exp-banner",
    ".exp-empty-state",
    ".exp-loading-state",
    ".exp-error-state",
    ".exp-status-glyph",
    ".exp-priority-glyph",
    ".exp-label",
    ".exp-progress",
    ".exp-kbd",
    ":focus-visible",
  ]) {
    assert.ok(css.includes(selector), `stylesheet missing ${selector}`);
  }
  assert.ok(css.includes("animation-duration: 0.01ms !important"));
  assert.ok(css.includes("font-variant-numeric: tabular-nums"));
  assert.ok(css.includes("--font-sans: \"Exponential Sans\""));
  assert.ok(css.includes("--font-mono: \"Exponential Mono\""));
  assert.equal((css.match(/@font-face/g) || []).length, 6);
  for (const weight of ["400", "500", "600"]) {
    assert.ok(css.includes(`font-weight: ${weight};`), `missing weight ${weight}`);
  }
  assert.equal(css.includes(".ttf"), false);
  assert.ok(css.includes(".exp-banner[data-kind=\"stale\"]"));
  // Reading row geometry: actions reserve space without hover/focus reflow, the
  // Peek rail lives off box-shadow, and the focus outline stays independent.
  assert.match(css, /\.exp-row\.exp-row-has-actions[^}]*grid-template-columns:\s*var\(--row-gutter-w\) minmax\(0, 1fr\) 26px/);
  assert.match(css, /\.exp-row-fold[^}]*min-width:\s*24px[^}]*min-height:\s*24px/);
  assert.match(css, /\.exp-row-fold[^}]*width:\s*24px[^}]*height:\s*24px/);
  assert.match(css, /--row-gutter-w:\s*56px/);
  assert.match(css, /@media \(pointer: coarse\)[\s\S]*?\.exp-row-fold\s*\{[^}]*width:\s*44px[^}]*height:\s*44px/);
  assert.match(css, /\.exp-structure-layer\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center[^}]*justify-content:\s*center/);
  assert.match(css, /\.exp-structure-picker\s*\{[^}]*width:\s*min\(440px/);
  assert.match(css, /\.exp-structure-options\s*\{[^}]*overflow-y:\s*auto/);
  assert.match(css, /\.exp-structure-option\s*\{[^}]*min-height:\s*32px/);
  assert.match(css, /\.exp-row-actions[^}]*pointer-events:\s*none/);
  assert.match(css, /\.exp-row:hover \.exp-row-actions[^}]*pointer-events:\s*auto/);
  assert.match(css, /\.exp-row-grip[^}]*visibility:\s*hidden/);
  assert.match(css, /\.exp-row\[data-state="peek-current"\]::before[^}]*content:/);
  assert.match(css, /\.exp-row-open:focus-visible[^}]*outline-width:/);
  assert.match(css, /\.exp-row-priority\[data-unset="true"\][^}]*visibility:\s*hidden/);
  assert.match(css, /\.exp-row-date[^}]*font-variant-numeric:\s*tabular-nums/);
  assert.match(css, /\.exp-menu\s*\{[^}]*overflow:\s*visible/);
  assert.match(css, /\.exp-submenu\s*\{[^}]*overflow-y:\s*auto/);
  assert.match(css, /\.exp-filter-bar:empty[^}]*display:\s*none/);
  assert.match(css, /\.exp-view-query:empty[^}]*display:\s*none/);
});

test("boot applies vault-keyed preferences only through the active vault pointer", () => {
  const source = fs.readFileSync(path.join(__dirname, "boot.js"), "utf8");
  const run = (storage) => {
    const root = {
      attributes: {},
      setAttribute(name, value) {
        this.attributes[name] = String(value);
      },
      getAttribute(name) {
        return this.attributes[name] || null;
      },
    };
    new Function("document", "localStorage", "matchMedia", source)(
      { documentElement: root },
      storage,
      () => ({ matches: false })
    );
    return root.attributes;
  };
  const store = (entries) => ({
    getItem(key) {
      return Object.prototype.hasOwnProperty.call(entries, key) ? entries[key] : null;
    },
  });
  const scoped = run(
    store({
      "exponential.web.active-vault": "vault-a",
      "exponential.web.preferences.vault-a": JSON.stringify({ theme: "light", density: "dense" }),
    })
  );
  assert.equal(scoped["data-theme"], "light");
  assert.equal(scoped["data-density"], "dense");
  const legacyOnly = run(
    store({ "exponential.web.preferences": JSON.stringify({ theme: "light", density: "dense" }) })
  );
  assert.equal(legacyOnly["data-theme"], "dark");
  assert.equal(legacyOnly["data-density"], "comfortable");
  const otherVault = run(
    store({
      "exponential.web.active-vault": "vault-b",
      "exponential.web.preferences.vault-a": JSON.stringify({ theme: "light", density: "dense" }),
    })
  );
  assert.equal(otherVault["data-theme"], "dark");
  assert.equal(otherVault["data-density"], "comfortable");

  const systemLight = (() => {
    const root = {
      attributes: {},
      setAttribute(name, value) {
        this.attributes[name] = String(value);
      },
      getAttribute(name) {
        return this.attributes[name] || null;
      },
    };
    let queried = null;
    new Function("document", "localStorage", "matchMedia", source)(
      { documentElement: root },
      null,
      (query) => {
        queried = query;
        return { matches: query === "(prefers-color-scheme: light)" };
      }
    );
    return { root: root.attributes, queried };
  })();
  assert.equal(systemLight.queried, "(prefers-color-scheme: light)");
  assert.equal(systemLight.root["data-theme"], "light", "system light preference must apply before first paint");
  assert.equal(systemLight.root["data-density"], "comfortable");
});


test("banner region collapses with multiple hidden banners and title feedback uses success styling", () => {
  const { document: doc } = renderedShell();
  const css = fs.readFileSync(path.join(__dirname, "app.css"), "utf8");
  assert.ok(doc.getElementById("stale"));
  const titleFeedback = doc.getElementById("title-feedback");
  assert.ok(titleFeedback);
  assert.ok(titleFeedback.classList.contains("exp-banner-success"));
  assert.ok(titleFeedback.classList.contains("exp-title-feedback"));
  assert.equal(titleFeedback.getAttribute("data-kind"), "success");
  assert.equal(titleFeedback.hidden, true);
  assert.ok(
    /\.exp-banner-region:not\(:has\(> :not\(\[hidden\]\)\)\)\s*\{[^}]*display:\s*none;/.test(css),
    "banner region must collapse when every direct child is hidden"
  );
  assert.equal(css.includes(".exp-banner-region:has(> [hidden]:only-child)"), false);
  const successRule = /\.exp-banner\[data-kind="success"\][\s\S]{0,240}?background:\s*var\(--success-bg\)/.exec(css);
  assert.ok(successRule, "success banner must use success background tokens");
  assert.ok(
    /\.exp-banner-success,\s*\n\.exp-banner\[data-kind="title-feedback"\][\s\S]{0,160}?background:\s*var\(--success-bg\)/.test(css) ||
      /\.exp-banner\[data-kind="success"\],\s*\n\.exp-banner-success,[\s\S]{0,200}?background:\s*var\(--success-bg\)/.test(css),
    "success class/title-feedback selector must use success styling"
  );
});
