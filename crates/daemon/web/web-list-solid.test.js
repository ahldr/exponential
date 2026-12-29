"use strict";

const assert = require("node:assert/strict");
const { test } = require("./test-helpers/test.js");
const {
  allElements,
  allText,
  byClass,
  click,
  configureWindow,
  createClock,
  createDocument,
  fire,
  memoryStorage,
  press,
  settle,
} = require("./test-helpers/dom.js");
const { createApp } = require("./test-helpers/client.js");
const {
  clone,
  createGate,
  createGatedClient,
  createMockServer,
  makeFileRecord,
  makeNode,
  makeSnapshot,
  rpcResponse,
} = require("./test-helpers/rpc.js");

function pageResponse(overrides = {}) {
  return {
    view: "list",
    label: "List",
    layout: "list",
    query: "kind:task archived:false",
    today: "2026-12-23",
    known_revision: "rev-1",
    snapshot_revision: "rev-1",
    files: [makeFileRecord("work.org", "rev-1")],
    total: 0,
    offset: 0,
    limit: 50,
    returned: 0,
    has_more: false,
    next_cursor: null,
    grouped: false,
    nodes: [],
    ...overrides,
  };
}

async function setup(options = {}) {
  const doc = createDocument(options.path || "/tasks");
  const clock = createClock();
  const win = configureWindow(doc, {
    storage: options.storage || memoryStorage(),
    retryPrefix: "retry",
    innerWidth: options.innerWidth,
    matchMedia: options.matchMedia,
  });
  const server = createMockServer(
    options.snapshot || makeSnapshot({ path: "paged.org", files: [{ path: "paged.org", revision: "file-rev-1" }] }),
    {
      paged: options.paged !== false,
      pagedNode: options.pagedNode,
      pagedPath: options.pagedPath || "work.org",
      handlers: options.handlers || {},
    }
  );
  const client = createGatedClient(server, { gates: options.gates || [] });
  const app = createApp({
    document: doc,
    window: win,
    fetch: client.fetch,
    schedule: () => ({ cancel() {} }),
    cancelSchedule: () => {},
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: () => new Date(2026, 11, 29, 12, 0, 0),
  });
  if (!options.skipConnect) {
    doc.getElementById("token").value = "secret-token";
    await click(doc.getElementById("connect"));
  }
  await settle();
  return { doc, win, clock, server, client, app };
}

function rowById(doc, id) {
  return byClass(doc.getElementById("view"), "exp-row").find((row) =>
    row.getAttribute("data-id") === id
  ) || null;
}

function rows(doc) {
  return byClass(doc.getElementById("view"), "exp-row");
}

function keydown(doc, target, code, extras = {}) {
  return press(target, code, extras);
}

test("Solid list rows use vault+ID managed keys, revision-bound unmanaged keys, duplicate-title selection and refresh focus", async () => {
  const nodes = [
    makeNode({ id: "dup-a", exp_key: "DUP-A", title: "Same title", path: "work.org", line: 2, byte_start: 0, byte_end: 10 }),
    makeNode({ id: "dup-b", exp_key: "DUP-B", title: "Same title", path: "work.org", line: 4, byte_start: 20, byte_end: 30 }),
    makeNode({ id: null, exp_key: null, title: "Loose row", path: "work.org", line: 6, byte_start: 40, byte_end: 50 }),
  ];
  let fixture = { nodes, revision: "rev-1" };
  const handlers = {
    "view.query": (request) => {
      const params = request.params || {};
      if (params.known_revision === fixture.revision) {
        return rpcResponse({
          unchanged: true,
          snapshot_revision: fixture.revision,
          known_revision: fixture.revision,
          today: "2026-12-23",
        });
      }
      return rpcResponse(
        pageResponse({
          files: [makeFileRecord("work.org", fixture.revision)],
          known_revision: fixture.revision,
          snapshot_revision: fixture.revision,
          total: fixture.nodes.length,
          returned: fixture.nodes.length,
          nodes: clone(fixture.nodes),
        })
      );
    },
  };
  const { doc, app } = await setup({ handlers });
  const view = doc.getElementById("view");
  const rowA = rowById(doc, "dup-a");
  const rowB = rowById(doc, "dup-b");
  assert.ok(rowA && rowB);
  assert.equal(rowA.querySelector(".exp-row-title").textContent, "Same title");
  assert.equal(rowB.querySelector(".exp-row-title").textContent, "Same title");
  const openA = rowA.querySelector(".node");
  const openB = rowB.querySelector(".node");
  const loose = rows(doc).find((row) => allText(row).includes("Loose row"));
  assert.ok(loose);
  const looseKey = loose.getAttribute("data-row-key");
  assert.match(rowA.getAttribute("data-row-key"), /^managed:vault-paged:dup-a$/);
  assert.match(rowB.getAttribute("data-row-key"), /^managed:vault-paged:dup-b$/);
  assert.equal(looseKey, "unmanaged:work.org:rev-1:40");

  await click(openA);
  await click(rowB.querySelector(".exp-row-checkbox"));
  await settle();
  assert.deepEqual(app.state.selectedKeys, ["dup-b"]);
  assert.equal(doc.activeElement, openB);
  assert.equal(rowB.querySelector(".exp-row-checkbox").getAttribute("aria-checked"), "true");
  assert.equal(rowA.querySelector(".exp-row-checkbox").getAttribute("aria-checked"), "false");

  fixture = {
    revision: "rev-2",
    nodes: [
      { ...nodes[0], title: "Renamed A" },
      nodes[1],
      nodes[2],
    ],
  };
  const reloaded = await app.reloadCurrentRoute();
  await settle();
  assert.equal(reloaded, true);
  const afterA = rowById(doc, "dup-a");
  const afterB = rowById(doc, "dup-b");
  assert.equal(afterA, rowA, "managed row DOM is keyed across refresh");
  assert.equal(afterB, rowB, "duplicate-title row keeps its own DOM");
  assert.equal(afterA.querySelector(".node"), openA, "row open control is reused");
  assert.equal(afterA.querySelector(".exp-row-title").textContent, "Renamed A");
  assert.equal(doc.activeElement, openB, "selection/focus after refresh stay on the selected row");
  assert.deepEqual(app.state.selectedKeys, ["dup-b"]);
  assert.equal(afterB.getAttribute("data-state"), "peek-current");
  const afterLoose = rows(doc).find((row) => allText(row).includes("Loose row"));
  assert.ok(afterLoose);
  assert.notEqual(afterLoose, loose, "unmanaged identity changes with file revision");
  assert.equal(afterLoose.getAttribute("data-row-key"), "unmanaged:work.org:rev-2:40");
  assert.equal(doc.getElementById("view").contains(loose), false);
});

test("Solid list windows 10k results, pages, reveals keyboard targets and keeps manual scroll independent", async () => {
  const nodes = Array.from({ length: 10000 }, (_, index) =>
    makeNode({
      id: `task-${index}`,
      exp_key: `BIG-${index}`,
      title: `Task ${index}`,
      path: "big.org",
      line: index + 2,
      byte_start: index * 20,
      byte_end: index * 20 + 10,
      priority: "C",
      tags: [],
    })
  );
  const handlers = {
    "view.query": (request) => {
      const params = request.params || {};
      if (params.known_revision === "rev-big-1") {
        return rpcResponse({
          unchanged: true,
          snapshot_revision: "rev-big-1",
          known_revision: "rev-big-1",
          today: "2026-12-23",
        });
      }
      const offset = params.cursor ? Number(String(params.cursor).replace(/^cursor-/, "")) : 0;
      const limit = Number(params.limit) || 50;
      const page = nodes.slice(offset, offset + limit);
      return rpcResponse(
        pageResponse({
          label: "List",
          layout: "list",
          files: [makeFileRecord("big.org", "rev-big-1")],
          known_revision: "rev-big-1",
          snapshot_revision: "rev-big-1",
          total: nodes.length,
          offset,
          limit,
          returned: page.length,
          has_more: offset + page.length < nodes.length,
          next_cursor: offset + page.length < nodes.length ? `cursor-${offset + page.length}` : null,
          nodes: page,
        })
      );
    },
  };
  const { doc, app } = await setup({ path: "/tasks", handlers });
  const view = doc.getElementById("view");
  const main = doc.getElementById("main-content");
  assert.equal(rows(doc).length, 50);
  assert.equal(doc.getElementById("view-count").textContent, "50 / 10000");

  const moreButton = () => byClass(view, "exp-more-button")[0];
  await click(moreButton());
  await settle();
  assert.equal(app.state.workspace.nodes.length, 100);
  assert.equal(rows(doc).length, 100);
  await click(moreButton());
  await settle();
  assert.equal(app.state.workspace.nodes.length, 150);
  assert.equal(doc.getElementById("view-count").textContent, "150 / 10000");
  assert.ok(rows(doc).length > 0 && rows(doc).length <= 120, `mounted rows bounded: ${rows(doc).length}`);
  assert.equal(view.contains(rows(doc)[0]), true);

  const firstOpen = rows(doc)[0].querySelector(".node");
  await click(firstOpen);
  await settle();
  const selectedKey = app.state.selectedKey;
  assert.equal(selectedKey, "big.org\u00000");
  assert.equal(doc.activeElement, firstOpen);

  main.scrollTop = 2400;
  fire(main, "scroll");
  await settle();
  assert.equal(app.state.selectedKey, selectedKey, "manual scroll never changes selection");
  assert.equal(main.scrollTop, 2400);
  assert.ok(rows(doc).length <= 120);
  assert.equal(view.querySelector('[data-id="task-0"]'), null);

  main.scrollTop = 0;
  fire(main, "scroll");
  await settle();
  const remounted = rowById(doc, "task-0");
  assert.ok(remounted);
  assert.equal(remounted.getAttribute("data-state"), "peek-current");
  assert.equal(app.state.selectedKey, selectedKey);

  app.executeCommand("motion.bottom", { kind: "view" }, { source: "key" });
  await settle();
  assert.equal(app.state.selectedKey, "big.org\u00002980");
  assert.ok(rows(doc).length > 0 && rows(doc).length <= 120);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  assert.match(doc.activeElement.getAttribute("aria-label") || "", /Task 149/);
});

test("Solid outline folds persist across refresh and remain independent from manual scroll", async () => {
  const parent = makeNode({ id: "parent", exp_key: "P-1", title: "Parent", path: "work.org", line: 2, byte_start: 0, byte_end: 10 });
  const child = makeNode({ id: "child", exp_key: "C-1", title: "Child", path: "work.org", line: 4, byte_start: 100, byte_end: 110, level: 2, parent_id: "parent" });
  const sibling = makeNode({ id: "sibling", exp_key: "S-1", title: "Sibling", path: "work.org", line: 6, byte_start: 200, byte_end: 210 });
  const nodes = [parent, child, sibling];
  const storage = memoryStorage();
  const handlers = {
    "view.query": (request) => {
      const params = request.params || {};
      if (params.known_revision === "rev-1") {
        return rpcResponse({ unchanged: true, snapshot_revision: "rev-1", known_revision: "rev-1", today: "2026-12-23" });
      }
      return rpcResponse(
        pageResponse({
          view: "outline",
          label: "Outline",
          layout: "outline",
          query: "archived:false",
          files: [makeFileRecord("work.org", "rev-1")],
          total: 3,
          returned: 3,
          grouped: true,
          groups: [{ label: "work.org", total: 3, nodes: clone(nodes) }],
        })
      );
    },
  };
  const { doc, app } = await setup({ path: "/outline", storage, handlers });
  const view = doc.getElementById("view");
  const main = doc.getElementById("main-content");
  assert.equal(rows(doc).length, 3);
  const parentRow = rowById(doc, "parent");
  assert.ok(parentRow);
  await click(parentRow.querySelector(".node"));
  await settle();
  const selectedKey = app.state.selectedKey;
  const foldButton = () => rowById(doc, "parent").querySelector(".exp-row-fold");
  assert.ok(foldButton().parentElement.classList.contains("exp-row-gutter"));
  assert.ok(foldButton().parentElement.querySelector(".exp-row-checkbox"));
  assert.equal(foldButton().getAttribute("aria-expanded"), "true");
  await click(foldButton());
  await settle();
  assert.equal(rowById(doc, "child"), null);
  assert.equal(foldButton().getAttribute("aria-expanded"), "false");
  const displayRaw = storage.data.get("exponential.web.display.vault-paged");
  assert.ok(displayRaw);
  assert.ok(JSON.parse(displayRaw)["view:outline"].collapsed.includes("node:parent"));

  const reloaded = await app.reloadCurrentRoute();
  await settle();
  assert.equal(reloaded, true);
  assert.equal(rowById(doc, "child"), null, "collapsed branch stays folded after refresh");
  assert.equal(foldButton().getAttribute("aria-expanded"), "false");

  main.scrollTop = 40;
  fire(main, "scroll");
  await settle();
  assert.equal(app.state.selectedKey, selectedKey);
  assert.equal(rowById(doc, "child"), null);
  assert.equal(foldButton().getAttribute("aria-expanded"), "false");

  const header = view.querySelector(".exp-group-header-title");
  assert.equal(header.getAttribute("aria-expanded"), "true");
  await click(header);
  await settle();
  assert.equal(rows(doc).length, 0);
  assert.equal(view.querySelector(".exp-group-header-title").getAttribute("aria-expanded"), "false");
  await click(view.querySelector(".exp-group-header-title"));
  await settle();
  assert.ok(rowById(doc, "parent"));
  assert.equal(rowById(doc, "child"), null, "branch fold survives group expand");
});

test("Solid inline row editor preserves DOM, focus and caret across an unrelated refresh", async () => {
  const pagedNode = makeNode({
    id: "task-paged",
    exp_key: "PAGE-1",
    title: "Paged task",
    path: "paged.org",
    line: 2,
    byte_start: 0,
    byte_end: 20,
  });
  const { doc, app, client } = await setup({
    pagedNode,
    pagedPath: "paged.org",
    handlers: {
      "view.query": (request) => {
        const params = request.params || {};
        if (params.known_revision === "rev-paged-1") {
          return rpcResponse({ unchanged: true, snapshot_revision: "rev-paged-1", known_revision: "rev-paged-1", today: "2026-12-23" });
        }
        return rpcResponse(
          pageResponse({
            view: "list",
            label: "List",
            layout: "list",
            files: [makeFileRecord("paged.org", "rev-paged-1")],
            known_revision: "rev-paged-1",
            snapshot_revision: "rev-paged-1",
            total: 1,
            returned: 1,
            nodes: [clone(pagedNode)],
          })
        );
      },
    },
  });
  const view = doc.getElementById("view");
  const row = rows(doc)[0];
  assert.ok(row);
  const open = row.querySelector(".node");
  await click(open);
  await settle();
  keydown(doc, view, "KeyE", { key: "e" });
  await settle();
  const editor = byClass(view, "exp-inline-title-editor")[0];
  assert.ok(editor);
  assert.equal(editor.getAttribute("data-surface"), "row");
  const input = doc.getElementById("edit-title");
  assert.equal(doc.activeElement, input);
  input.value = "Draft title";
  input.setSelectionRange(2, 7, "forward");
  fire(input, "input");
  await settle();
  assert.equal(app.state.inlineEditor.draft, "Draft title");

  const reloaded = await app.reloadCurrentRoute();
  await settle();
  assert.equal(reloaded, true);
  assert.equal(rows(doc)[0], row, "keyed row is not rebuilt on refresh");
  assert.equal(byClass(view, "exp-inline-title-editor")[0], editor);
  assert.equal(byClass(row, "exp-inline-title-editor")[0], editor);
  assert.equal(doc.getElementById("edit-title"), input);
  assert.equal(editor.contains(input), true);
  assert.equal(doc.activeElement, input);
  assert.equal(input.value, "Draft title");
  assert.equal(input.selectionStart, 2);
  assert.equal(input.selectionEnd, 7);
  assert.equal(input.selectionDirection, "forward");
  assert.equal(app.state.inlineEditor.draft, "Draft title");
  assert.equal(client.sent.some((entry) => entry.method === "node.edit_title"), false);
  keydown(doc, input, "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.state.inlineEditor, null);
  assert.equal(doc.getElementById("edit-title"), input);
  assert.equal(doc.getElementById("edit-panel").contains(input), true);
});

test("Solid search drops stale results from an older query while keeping input and newer hits", async () => {
  const gate = createGate("search.query", "before");
  const handlers = {
    "search.query": (request) => {
      const query = String((request.params || {}).query || "");
      return rpcResponse({
        query,
        scope: "vault",
        total: 1,
        truncated: false,
        has_more: false,
        next_cursor: null,
        hits: [
          {
            id: `hit-${query}`,
            exp_key: `H-${query}`,
            title: `Hit ${query}`,
            keyword: "TODO",
            path: "work.org",
            line: 2,
            snippets: [{ field: "title", text: `Hit ${query}`, ranges: [{ start: 0, end: 3 }] }],
          },
        ],
      });
    },
  };
  const { doc, clock, app } = await setup({ path: "/tasks", handlers, gates: [gate] });
  const navigation = app.navigate("/search?q=first");
  await gate.entered;
  const input = doc.getElementById("view").querySelector("#search-input");
  assert.ok(input);
  assert.equal(input.value, "first");
  input.focus();
  input.value = "second";
  fire(input, "input");
  clock.advance(150);
  await settle();
  assert.equal(doc.getElementById("view").querySelector("#search-input"), input);
  assert.ok(allText(doc.getElementById("view")).includes("Hit second"));
  assert.equal(allText(doc.getElementById("view")).includes("Hit first"), false);
  gate.release();
  await navigation;
  await settle();
  assert.ok(allText(doc.getElementById("view")).includes("Hit second"));
  assert.equal(allText(doc.getElementById("view")).includes("Hit first"), false);
  assert.equal(app.state.search.q, "second");
  assert.equal(doc.activeElement, input);
});

test("Solid snapshot outline keeps duplicate-title rows distinct and folds source branches", async () => {
  const nodes = [
    makeNode({ id: "snap-a", exp_key: "SNAP-A", title: "Duplicate", path: "outline.org", line: 2, byte_start: 0, byte_end: 10 }),
    makeNode({ id: "snap-b", exp_key: "SNAP-B", title: "Duplicate", path: "outline.org", line: 4, byte_start: 20, byte_end: 30, level: 2, parent_id: "snap-a" }),
    makeNode({ id: "snap-c", exp_key: "SNAP-C", title: "Other", path: "outline.org", line: 6, byte_start: 40, byte_end: 50 }),
  ];
  const snapshot = makeSnapshot({
    path: "outline.org",
    nodes,
    files: [{ path: "outline.org", revision: "snap-file-1" }],
    views: [
      {
        id: "outline",
        label: "Outline",
        query: "archived:false",
        layout: "outline",
        sections: [{ label: "outline.org", items: [0, 1, 2] }],
      },
    ],
  });
  const { doc, app } = await setup({ path: "/outline", paged: false, snapshot });
  assert.equal(app.state.mode, "fallback");
  const view = doc.getElementById("view");
  assert.equal(rows(doc).length, 3);
  const dupA = rowById(doc, "snap-a");
  const dupB = rowById(doc, "snap-b");
  assert.ok(dupA && dupB);
  assert.equal(allText(dupA.querySelector(".exp-row-title")), "Duplicate");
  assert.equal(allText(dupB.querySelector(".exp-row-title")), "Duplicate");
  await click(dupB.querySelector(".node"));
  await settle();
  assert.equal(app.state.selectedKey, "outline.org\u000020");
  assert.equal(dupB.getAttribute("data-state"), "peek-current");

  await click(dupA.querySelector(".exp-row-fold"));
  await settle();
  assert.equal(rowById(doc, "snap-b"), null);
  assert.equal(rowById(doc, "snap-a").querySelector(".exp-row-fold").getAttribute("aria-expanded"), "false");
  await click(rowById(doc, "snap-a").querySelector(".exp-row-fold"));
  await settle();
  assert.ok(rowById(doc, "snap-b"));
});

test("Solid reconnect cannot replace legacy activity or invalid saved-view routes with loading state", async () => {
  const activity = await setup({ path: "/my-work?tab=activity" });
  assert.ok(allText(activity.doc.getElementById("view")).includes("No activity feed in this read-only session"));
  await activity.app.connectToVault();
  await settle();
  assert.ok(allText(activity.doc.getElementById("view")).includes("No activity feed in this read-only session"));
  assert.equal(allText(activity.doc.getElementById("view")).includes("Loading view…"), false);
  assert.equal(activity.doc.getElementById("view").querySelector(".exp-list"), null);

  const saved = await setup({ path: "/views/not-real" });
  assert.ok(allText(saved.doc.getElementById("view")).includes("View not found"));
  await saved.app.connectToVault();
  await settle();
  assert.ok(allText(saved.doc.getElementById("view")).includes("View not found"));
  assert.equal(allText(saved.doc.getElementById("view")).includes("Loading view…"), false);
  assert.equal(saved.doc.getElementById("view").querySelector(".exp-list"), null);
});

test("Solid list rows render blank, priority, tag, blocked, progress, checkbox, peek and overflow primitives", async () => {
  const storage = memoryStorage();
  storage.setItem(
    "exponential.web.display.vault-paged",
    JSON.stringify({ "view:list": { props: { labels: true } } })
  );
  const nodes = [
    makeNode({
      id: "blank",
      exp_key: "BLANK-1",
      title: "",
      keyword: "TODO",
      priority: null,
      path: "work.org",
      line: 2,
      byte_start: 0,
      byte_end: 10,
      tags: [],
    }),
    makeNode({
      id: "low",
      exp_key: "LOW-1",
      title: "Low task",
      keyword: "ACTIVE",
      priority: "C",
      path: "work.org",
      line: 4,
      byte_start: 20,
      byte_end: 40,
      tags: ["writing", "docs", "ops"],
      blocked: true,
      project: "Launch",
      deadline: "2026-12-31",
      scheduled: "2026-12-28",
      subtaskProgress: { completed: 2, total: 4 },
    }),
  ];
  const handlers = {
    "view.query": (request) => {
      const params = request.params || {};
      if (params.known_revision === "rev-1") {
        return rpcResponse({ unchanged: true, snapshot_revision: "rev-1", known_revision: "rev-1", today: "2026-12-23" });
      }
      return rpcResponse(
        pageResponse({
          files: [makeFileRecord("work.org", "rev-1")],
          total: 2,
          returned: 2,
          nodes: clone(nodes),
        })
      );
    },
  };
  const { doc, app, client } = await setup({
    path: "/tasks",
    storage,
    handlers,
    pagedNode: nodes[1],
  });
  const blankRow = rowById(doc, "blank");
  const lowRow = rowById(doc, "low");
  assert.ok(blankRow && lowRow);

  const blankTitle = blankRow.querySelector(".exp-row-title");
  assert.equal(blankTitle.textContent, "Untitled task");
  assert.ok(blankTitle.className.includes("is-blank"));
  const blankOpen = blankRow.querySelector(".node");
  assert.match(blankOpen.getAttribute("aria-label"), /^Untitled task/);
  assert.equal(blankOpen.getAttribute("aria-pressed"), "false");
  const unset = blankOpen.querySelector(".exp-row-priority");
  assert.equal(unset.getAttribute("data-level"), "none");
  assert.equal(unset.getAttribute("data-unset"), "true");
  assert.equal(unset.getAttribute("aria-hidden"), "true");
  assert.equal(unset.getAttribute("role"), null);
  assert.equal(blankOpen.getAttribute("aria-label").includes("priority"), false);
  const checkbox = blankRow.querySelector(".exp-row-checkbox");
  assert.equal(checkbox.getAttribute("aria-checked"), "false");
  await click(checkbox);
  await settle();
  assert.deepEqual(app.state.selectedKeys, ["blank"]);
  assert.equal(checkbox.getAttribute("aria-checked"), "true");
  assert.equal(checkbox.children.length > 0, true);
  assert.equal(app.state.route.path, "/tasks");
  assert.equal(client.sent.filter((entry) => entry.method === "node.detail").length, 0);

  const lowOpen = lowRow.querySelector(".node");
  const lowPriority = lowOpen.querySelector(".exp-row-priority");
  assert.equal(lowPriority.getAttribute("data-level"), "low");
  assert.equal(lowPriority.getAttribute("aria-label"), "Priority: Low");
  const glyph = lowOpen.querySelector(".exp-status-glyph");
  assert.equal(glyph.getAttribute("role"), "img");
  assert.equal(glyph.getAttribute("aria-label"), "State: ACTIVE");
  assert.equal(glyph.getAttribute("data-kind"), "started");
  assert.match(lowOpen.getAttribute("aria-label"), /Low task/);
  assert.match(lowOpen.getAttribute("aria-label"), /Low priority/);
  assert.match(lowOpen.getAttribute("aria-label"), /Blocked/);
  assert.match(lowOpen.getAttribute("aria-label"), /Tags writing, docs, ops/);
  assert.equal(lowRow.querySelectorAll(".exp-label").length, 2);
  assert.ok(allText(lowRow).includes("+1"));
  const progress = lowOpen.querySelector(".exp-progress-ring");
  assert.equal(progress.getAttribute("role"), "progressbar");
  assert.equal(progress.getAttribute("aria-valuenow"), "2");
  assert.equal(progress.getAttribute("aria-valuemax"), "4");
  assert.equal(progress.getAttribute("aria-label"), "Sub-tasks 2 of 4");

  await click(lowRow.querySelector(".exp-row-peek"));
  await settle();
  assert.equal(app.state.peekOpen, true);
  assert.equal(client.sent.filter((entry) => entry.method === "node.detail").at(-1).params.id, "low");
  keydown(doc, doc.getElementById("peek-region").querySelector(".exp-peek"), "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.state.peekOpen, false);

  await click(rowById(doc, "low").querySelector(".exp-row-overflow"));
  await settle();
  const menu = doc.getElementById("context-menu");
  assert.equal(menu.hidden, false);
  assert.ok(menu.querySelector('[role="menuitem"][data-command-id="node.delete"]'));
});

test("Solid list window recomputes on viewport resize and density changes", async () => {
  const nodes = Array.from({ length: 200 }, (_, index) =>
    makeNode({
      id: `task-${index}`,
      exp_key: `WIN-${index}`,
      title: `Window ${index}`,
      path: "work.org",
      line: index + 2,
      byte_start: index * 20,
      byte_end: index * 20 + 10,
      tags: [],
    })
  );
  const handlers = {
    "view.query": (request) => {
      const params = request.params || {};
      if (params.known_revision === "rev-win-1") {
        return rpcResponse({ unchanged: true, snapshot_revision: "rev-win-1", known_revision: "rev-win-1", today: "2026-12-23" });
      }
      return rpcResponse(
        pageResponse({
          files: [makeFileRecord("work.org", "rev-win-1")],
          known_revision: "rev-win-1",
          snapshot_revision: "rev-win-1",
          total: nodes.length,
          returned: nodes.length,
          nodes: clone(nodes),
        })
      );
    },
  };
  const { doc, win } = await setup({ path: "/tasks", handlers });
  const main = doc.getElementById("main-content");
  assert.equal(rows(doc).length, 60);
  Object.defineProperty(main, "clientHeight", { value: 2000, configurable: true });
  win.dispatchEvent(new win.Event("resize"));
  await settle();
  assert.equal(rows(doc).length, 74);

  const original = win.getComputedStyle.bind(win);
  win.getComputedStyle = (node) =>
    node === doc.documentElement
      ? { getPropertyValue: (name) => (name === "--row-h" ? "32px" : "") }
      : original(node);
  doc.documentElement.setAttribute("data-density", "dense");
  await settle();
  assert.equal(rows(doc).length, 87);
  assert.ok(rows(doc).length <= 120);
});
