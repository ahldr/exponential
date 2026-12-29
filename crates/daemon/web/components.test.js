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
  press,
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

const Signals = require("./signals.js");
const SafeDom = require("./safe-dom.js");
const Dates = require("./dates.js");

const DETAIL_PROPERTY_ORDER = [
  "State",
  "Priority",
  "Project",
  "Milestone",
  "Cycle",
  "Labels",
  "Scheduled",
  "Deadline",
  "Effort",
  "Energy",
  "Parent",
  "Blocked by",
  "Blocking",
  "Duplicate of",
  "Duplicated by",
  "Related to",
  "Links & attachments",
  "Source & timestamps",
];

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
    storage: options.storage || memoryStorage(),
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
      ...(options.server || {}),
      handlers: {
        "node.detail": () => rpcResponse(detail),
        ...(options.handlers || {}),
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

test("served surfaces render vault text as inert text and pure URL safety helpers reject unsafe links", async () => {
  const doc = createDocument();
  const hostile = `<img src=x onerror="boom()"><script>alert(1)</script>`;
  const hostileBoard = await renderedPagedSurface({
    pathname: "/board",
    node: componentsNode({
      id: "task-hostile-card",
      title: hostile,
      keyword: "TODO",
      priority: "B",
      tags: ["a", "b", "c"],
    }),
  });
  const hostileView = hostileBoard.doc.getElementById("view");
  const hostileCard = byClass(hostileView, "exp-card-wrap")[0];
  assert.ok(hostileCard);
  assert.equal(byTag(hostileView, "img").length, 0);
  assert.equal(byTag(hostileView, "script").length, 0);
  assert.ok(allText(hostileView).includes(hostile));
  for (const name of attrNames(hostileCard)) {
    assert.equal(/^on/i.test(name), false, `event handler attribute leaked: ${name}`);
    assert.notEqual(name, "style");
  }
  hostileBoard.app.dispose();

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

  assert.equal(SafeDom.safeHref("javascript:alert(1)"), null);
  assert.equal(SafeDom.safeHref("JaVaScRiPt:alert(1)"), null);
  assert.equal(SafeDom.safeHref(" javascript:alert(1)"), null);
  assert.equal(SafeDom.safeHref("java\nscript:alert(1)"), null);
  assert.equal(SafeDom.safeHref("data:text/html,boom"), null);
  assert.equal(SafeDom.safeHref("blob:https://example.invalid/x"), null);
  assert.equal(SafeDom.safeHref("filesystem:https://example.invalid/x"), null);
  assert.equal(SafeDom.safeHref("file:///etc/passwd"), null);
  assert.equal(SafeDom.safeHref("vbscript:msgbox(1)"), null);
  assert.equal(SafeDom.safeHref("//evil.example/x"), null);
  assert.equal(SafeDom.safeHref("\\\\evil.example/x"), null);
  assert.equal(SafeDom.safeHref("/\\evil.example/x"), null);
  assert.equal(SafeDom.safeHref("\\/evil.example/x"), null);
  assert.equal(SafeDom.safeHref("/%5cevil.example/x"), null);
  assert.equal(SafeDom.safeHref("/tasks/../secret"), null);
  assert.equal(SafeDom.safeHref("http:evil.example"), null);
  assert.equal(SafeDom.safeHref("/tasks/123"), "/tasks/123");
  assert.equal(SafeDom.safeHref("notes/guide.org"), "notes/guide.org");
  assert.equal(SafeDom.safeHref("https://example.invalid/x"), "https://example.invalid/x");
  assert.equal(SafeDom.safeHref("mailto:user@example.invalid"), "mailto:user@example.invalid");
  assert.equal(SafeDom.safeLocalPath("/images/logo.png"), "/images/logo.png");
  assert.equal(SafeDom.safeLocalPath("https://example.invalid/x.png"), null);
  assert.equal(SafeDom.safeLocalPath("../secret"), null);
  assert.equal(SafeDom.safeLocalPath("javascript:alert(1)"), null);
  assert.equal(SafeDom.isExternalHref("https://example.invalid/x"), true);
  assert.equal(SafeDom.isExternalHref("mailto:user@example.invalid"), true);
  assert.equal(SafeDom.isExternalHref("/my-work"), false);
  assert.equal(detailRun.doc.querySelector("[data-legacy-view-host], [data-legacy-modal], .exp-legacy-host, [data-selection-toolbar-host]"), null);
  assert.equal(peekRun.doc.querySelector("[data-legacy-view-host], [data-legacy-modal], .exp-legacy-host, [data-selection-toolbar-host]"), null);
  for (const root of [detail, peek]) {
    for (const element of allElements(root, () => true)) {
      for (const name of element.getAttributeNames()) {
        assert.equal(/^on/i.test(name), false, `event attribute leaked: ${name}`);
        assert.notEqual(name, "style");
      }
    }
  }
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
    "conflicts.js",
    "export.js",
    "workspace.js",
    "dispatcher.js",
    "drafts.js",
    "history.js",
    "composer.js",
    "remap.js",
    "ui/globals.js",
    "ui/model.js",
    "ui/mount.jsx",
    "ui/primitives.jsx",
    "ui/inline-title.jsx",
    "ui/list-window.js",
    "ui/list-view.jsx",
    "ui/search-view.jsx",
    "ui/states.jsx",
    "ui/workspace.jsx",
    "ui/board-view.jsx",
    "ui/row-label.js",
    "ui/shell.jsx",
    "ui/overlays.jsx",
    "ui/keymap.jsx",
    "ui/selection.jsx",
    "ui/composer.jsx",
    "ui/dialogs.jsx",
    "ui/drafts.jsx",
    "ui/settings.jsx",
    "ui/views.jsx",
    "ui/conflicts.jsx",
    "ui/view-chrome.jsx",
    "ui/view-dialogs.jsx",
    "ui/task-surface.jsx",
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

test("Solid board columns and cards expose labels, drop states and empty placeholders", async () => {
  const node = componentsNode({
    id: "card-1",
    exp_key: "CORE-12",
    title: "Draft launch note",
    keyword: "ACTIVE",
    priority: "A",
    tags: ["writing", "ops", "extra"],
    deadline: "2026-12-31",
    effort: "0:45",
    energy: "High",
    blocked: true,
    subtaskProgress: { completed: 1, total: 3 },
  });
  const storage = memoryStorage();
  storage.setItem(
    "exponential.web.display.vault-paged",
    JSON.stringify({ "view:board": { props: { labels: true, energy: true } } })
  );
  const boardRun = await renderedPagedSurface({
    pathname: "/board",
    node,
    storage,
    handlers: {
      "view.query": (request) => {
        const params = request.params || {};
        if (params.known_revision === "rev-paged-1") {
          return rpcResponse({
            unchanged: true,
            snapshot_revision: "rev-paged-1",
            known_revision: "rev-paged-1",
            today: "2026-12-27",
          });
        }
        return rpcResponse({
          view: "board",
          label: "Board",
          layout: "board",
          query: "kind:task archived:false",
          today: "2026-12-27",
          known_revision: "rev-paged-1",
          snapshot_revision: "rev-paged-1",
          files: [makeFileRecord("paged.org", "file-rev-paged-1")],
          total: 1,
          offset: 0,
          limit: 50,
          returned: 1,
          has_more: false,
          next_cursor: null,
          grouped: true,
          groups: [
            { label: "ACTIVE", total: 1, nodes: [node] },
            { label: "DONE", total: 0, nodes: [] },
          ],
        });
      },
    },
  });
  const doc = boardRun.doc;
  const view = doc.getElementById("view");
  const activeColumn = Array.from(view.querySelectorAll(".exp-board-column")).find(
    (element) => attr(element, "data-board-column") === "ACTIVE"
  );
  assert.ok(activeColumn);
  assert.equal(attr(activeColumn, "role"), "region");
  assert.equal(attr(activeColumn, "aria-label"), "ACTIVE · 1 task");
  assert.equal(attr(activeColumn, "data-drop-target"), null);
  assert.ok(allText(activeColumn).includes("ACTIVE"));
  assert.ok(byClass(activeColumn, "exp-drop-indicator")[0].hidden);

  const card = byClass(activeColumn, "exp-card-wrap")[0];
  assert.equal(attr(card, "role"), "listitem");
  assert.equal(attr(card, "data-id"), "card-1");
  assert.equal(byClass(card, "exp-card").length, 1);
  const button = byClass(card, "exp-board-card")[0];
  assert.equal(button.tagName, "BUTTON");
  assert.equal(attr(button, "type"), "button");
  assert.equal(attr(button, "data-state"), "rest");
  assert.match(attr(button, "aria-label"), /High priority/);
  assert.ok(allText(card).includes("Blocked"));
  assert.ok(allText(card).includes("1/3"));
  assert.ok(allText(card).includes("+1"));
  assert.ok(allText(card).includes("0:45"));
  assert.ok(allText(card).includes("High"));
  assert.equal(byTag(card, "img").length, 0);
  await click(button);
  await settle();
  assert.equal(attr(byClass(activeColumn, "exp-board-card")[0], "data-state"), "peek-current");
  assert.equal(boardRun.app.state.selectedKey, "paged.org\u00000");

  const empty = Array.from(view.querySelectorAll(".exp-board-column")).find(
    (element) => attr(element, "data-board-column") === "DONE"
  );
  assert.ok(empty);
  assert.ok(allText(empty).includes("No tasks"));
  assert.equal(byClass(empty, "exp-board-empty").length, 1);
  assert.equal(attr(empty, "aria-label"), "DONE · 0 tasks");
  boardRun.app.dispose();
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
  assert.deepEqual(labels, DETAIL_PROPERTY_ORDER);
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

test("pure state, priority, tag color and date models feed the Solid glyphs and date input", () => {
  assert.equal(Signals.normalizeState({ keyword: "CUSTOM", isTerminal: true }).kind, "canceled");
  assert.equal(Signals.normalizeState({ keyword: "CUSTOM", isTerminal: false }).kind, "unstarted");
  assert.equal(Signals.normalizeState({ keyword: "ACTIVE", isTerminal: false }).kind, "started");
  assert.equal(Signals.normalizeState({ keyword: "DONE", isTerminal: true }).visible, "DONE");
  assert.equal(Signals.normalizeState("").label, "Unstarted");
  assert.equal(Signals.normalizePriority("B").label, "Medium");
  assert.equal(Signals.normalizePriority("A").level, "high");
  assert.equal(Signals.normalizePriority("Urgent").label, "No priority");
  assert.equal(Signals.normalizePriority(null).level, "none");
  assert.equal(Signals.tagColor("ops"), Signals.tagColor("ops"));
  for (const tag of ["ops", "docs", "bug", "writing", "home", "health", "rose", "violet"]) {
    assert.ok(Signals.LABEL_COLORS.includes(Signals.tagColor(tag)));
  }
  assert.deepEqual(Dates.parseDateQuickValue("today", "2026-12-23"), { ok: true, value: "2026-12-23" });
  assert.deepEqual(Dates.parseDateQuickValue("tomorrow", "2026-12-23"), { ok: true, value: "2026-12-24" });
  assert.deepEqual(Dates.parseDateQuickValue("+3d", "2026-12-23"), { ok: true, value: "2026-12-26" });
  assert.deepEqual(Dates.parseDateQuickValue("fri", "2026-12-23"), { ok: true, value: "2026-12-25" });
  assert.deepEqual(Dates.parseDateQuickValue("2026-02-28", "2026-12-23"), { ok: true, value: "2026-02-28" });
  assert.equal(Dates.parseDateQuickValue("2026-02-30", "2026-12-23").ok, false);
  assert.equal(Dates.parseDateQuickValue("someday", "2026-12-23").ok, false);
});

test("Solid workspace renders placeholder, inbox, activity and connect-error states without legacy hosts", async () => {
  const legacySelector =
    "[data-legacy-view-host], [data-legacy-modal], .exp-legacy-host, [data-selection-toolbar-host]";
  const inbox = await renderedPagedSurface({ pathname: "/inbox" });
  const inboxView = inbox.doc.getElementById("view");
  assert.equal(byClass(inboxView, "exp-empty-state").length, 1);
  assert.ok(allText(inboxView).includes("Inbox is empty"));
  const inboxActions = byClass(inboxView, "exp-state-actions")[0];
  assert.ok(allText(inboxActions).includes("Open Triage"));
  assert.ok(allText(inboxActions).includes("Open Search"));
  assert.equal(inbox.doc.querySelector(legacySelector), null);
  await click(byClass(inboxActions, "exp-btn")[0]);
  await settle();
  assert.equal(inbox.doc.defaultView.location.pathname, "/triage");
  inbox.app.dispose();

  const activity = await renderedPagedSurface({ pathname: "/my-work?tab=activity" });
  const activityView = activity.doc.getElementById("view");
  assert.equal(byClass(activityView, "exp-empty-state").length, 1);
  assert.ok(allText(activityView).includes("No activity feed in this read-only session"));
  assert.ok(allText(activityView).includes("Open List"));
  assert.equal(activity.doc.querySelector(legacySelector), null);
  activity.app.dispose();

  const placeholder = await renderedPagedSurface({ pathname: "/projects" });
  const placeholderView = placeholder.doc.getElementById("view");
  assert.equal(byClass(placeholderView, "exp-error-state").length, 1);
  assert.ok(allText(placeholderView).includes("Projects is not available in the S1 read-only workspace"));
  assert.ok(allText(placeholderView).includes("Open List"));
  assert.equal(placeholder.doc.querySelector(legacySelector), null);
  placeholder.app.dispose();

  const notFound = await renderedPagedSurface({ pathname: "/missing-page" });
  assert.ok(allText(notFound.doc.getElementById("view")).includes("Page not found"));
  assert.equal(byClass(notFound.doc.getElementById("view"), "exp-error-state").length, 1);
  notFound.app.dispose();

  const offline = await renderedPagedSurface({ pathname: "/search" });
  offline.client.failures.push({
    method: "system.ping",
    transport: true,
    message: "service offline",
  });
  await offline.app.connectToVault();
  await settle();
  const offlineView = offline.doc.getElementById("view");
  assert.equal(byClass(offlineView, "exp-error-state").length, 1);
  assert.ok(allText(offlineView).includes("Local service unavailable"));
  assert.ok(allText(offlineView).includes("service offline"));
  assert.ok(allText(offlineView).includes("Retry"));
  assert.equal(offline.doc.defaultView.location.pathname, "/search");
  assert.equal(offline.doc.querySelector(legacySelector), null);
  offline.app.dispose();
});

test("complete parent confirmation is a Solid alertdialog with modal focus ownership", async () => {
  const parent = componentsNode({
    id: "parent-1",
    title: "Parent task",
    keyword: "TODO",
  });
  const detail = componentsDetail(parent, {
    children: [
      {
        id: "child-open",
        key: "CORE-13",
        title: "Open child",
        keyword: "TODO",
        is_terminal: false,
      },
    ],
    open_subtasks: 1,
  });
  const run = await renderedPagedSurface({
    pathname: "/tasks/parent-1",
    node: parent,
    detail,
    server: {
      commands: ["node.edit_title", "node.complete", "node.reopen"],
      capabilities: {
        methods: [
          "system.capabilities",
          "view.query",
          "node.detail",
          "search.query",
          "diagnostics.list",
          "mutations.retry_scope",
          "node.edit_title",
          "command.preview",
          "node.complete",
          "node.reopen",
        ],
      },
    },
  });
  const view = run.doc.getElementById("view");
  view.focus();
  press(view, "KeyX", { key: "x" });
  await settle();
  const modal = run.doc.getElementById("modal-root");
  const dialog = byClass(modal, "exp-complete-confirm")[0];
  assert.ok(dialog);
  assert.equal(dialog.getAttribute("role"), "alertdialog");
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  assert.equal(dialog.getAttribute("aria-labelledby"), "complete-confirm-title");
  assert.equal(dialog.getAttribute("aria-describedby"), "complete-confirm-message");
  assert.equal(run.doc.querySelector("[data-legacy-modal]"), null);
  assert.match(allText(dialog), /Complete parent task\?/);
  assert.match(allText(dialog), /“Parent task” has 1 open sub-task/);
  assert.match(allText(dialog), /Open child/);
  const cancel = run.doc.getElementById("complete-parent-cancel");
  const confirm = run.doc.getElementById("complete-parent-confirm");
  assert.ok(cancel && confirm);
  assert.equal(cancel.getAttribute("data-focus-key"), "complete:cancel");
  assert.equal(confirm.getAttribute("data-focus-key"), "complete:confirm");
  assert.equal(run.doc.activeElement, cancel);
  await click(cancel);
  await settle();
  assert.equal(allText(modal), "");
  assert.match(run.doc.getElementById("announcer").textContent, /Completion cancelled/);
  assert.ok(run.doc.activeElement.classList.contains("exp-detail-title"));
  assert.equal(run.client.sent.some((entry) => entry.method === "command.preview"), false);
  assert.equal(run.client.sent.some((entry) => entry.method === "node.complete"), false);
  run.app.dispose();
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
    ".exp-modal-root",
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
  assert.match(css, /\.exp-view:has\(\.exp-board\)\s*\{[^}]*padding:\s*0/);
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
