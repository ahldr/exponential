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
  createMockServer,
  makeCapabilities,
  makeNode,
  makeSnapshot,
  rpcError,
  rpcResponse,
} = require("./test-helpers/rpc.js");

const conflicts = require("./conflicts.js");

function attr(node, name) {
  return node.getAttribute(name);
}

function fixture() {
  return {
    vault: "Vault",
    coordination_checked: true,
    count: 13,
    diagnostics: [
      {
        kind: "pending_move_journal",
        scope: "coordination",
        path: "move.journal",
        line: null,
        byte_start: 0,
        byte_end: 0,
        message: "retained move journal present: move.journal",
        guidance: "Stop writing and inspect with move-inspect.",
      },
      {
        kind: "git_conflict_marker",
        scope: "vault",
        path: "a.org",
        line: 7,
        byte_start: 12,
        byte_end: 19,
        message: "Git conflict marker",
        guidance: "Resolve markers in an editor.",
      },
      {
        kind: "duplicate_id",
        scope: "vault",
        path: "b.org",
        line: 4,
        byte_start: 30,
        byte_end: 36,
        message: 'duplicate ID "shared" (2 locations)',
        guidance: "Every duplicate location is listed.",
      },
      {
        kind: "duplicate_id",
        scope: "vault",
        path: "a.org",
        line: 3,
        byte_start: 20,
        byte_end: 26,
        message: 'duplicate ID "shared" (2 locations)',
        guidance: "Every duplicate location is listed.",
      },
      {
        kind: "syncthing_conflict_copy",
        scope: "vault",
        path: "notes.sync-conflict-20261219-120001-ABC123.jpg",
        line: null,
        byte_start: 0,
        byte_end: 0,
        message: "Syncthing conflict copy",
        guidance: "Compare the conflict copy outside this read-only service.",
      },
      {
        kind: "unsupported_schema",
        scope: "vault",
        path: "future.org",
        line: 2,
        byte_start: 5,
        byte_end: 6,
        message: "unsupported schema version",
        guidance: "Treat it as read-only until migrated explicitly.",
      },
      {
        kind: "unsupported_workflow",
        scope: "vault",
        path: "workflow.org",
        line: 1,
        byte_start: 0,
        byte_end: 12,
        message: "unsupported or ambiguous workflow declaration",
        guidance: "State edits remain disabled for this file.",
      },
      {
        kind: "malformed_org",
        scope: "vault",
        path: "broken.org",
        line: 2,
        byte_start: 10,
        byte_end: 14,
        message: "unclosed Org structure",
        guidance: "Inspect the source location in an editor.",
      },
      {
        kind: "invalid_utf8",
        scope: "vault",
        path: "binary.org",
        line: null,
        byte_start: 0,
        byte_end: 0,
        message: "file is not valid UTF-8",
        guidance: "Inspect and repair the file encoding in an editor.",
      },
      {
        kind: "unreadable_directory",
        scope: "vault",
        path: "private",
        line: null,
        byte_start: 0,
        byte_end: 0,
        message: "cannot read directory: permission denied",
        guidance: "Check directory permissions and the vault path.",
      },
      {
        kind: "git_conflict_marker",
        scope: "vault",
        path: "a.org",
        line: 7,
        byte_start: 12,
        byte_end: 19,
        message: "Git conflict marker",
        guidance: "Resolve markers in an editor.",
      },
      null,
      { kind: "duplicate_key", scope: "vault", path: "c.org", line: 9, byte_start: 1, byte_end: 2, message: 'duplicate key "DUP" (2 locations)', guidance: "Every duplicate EXP_KEY location is listed." },
    ],
  };
}

test("normalization groups every diagnostic category, keeps every duplicate location and dedupes exact records", () => {
  const report = conflicts.normalizeReport(fixture());
  assert.equal(report.vault, "Vault");
  assert.equal(report.coordinationChecked, true);
  assert.equal(report.count, 11);
  assert.equal(report.reportedCount, 13);
  assert.equal(report.malformedCount, 1);
  assert.deepEqual(
    report.categories.map((category) => [category.id, category.count]),
    [
      ["conflict_markers", 1],
      ["sync_copies", 1],
      ["duplicates", 3],
      ["schema", 2],
      ["malformed", 1],
      ["filesystem", 2],
      ["coordination", 1],
    ]
  );
  const duplicateLocations = report.items
    .filter((item) => item.kind === "duplicate_id")
    .map((item) => item.location);
  assert.deepEqual(duplicateLocations, ["a.org:3", "b.org:4"]);
  assert.ok(report.items.some((item) => item.kind === "duplicate_key" && item.location === "c.org:9"));
  const markers = report.items.filter((item) => item.kind === "git_conflict_marker");
  assert.equal(markers.length, 1);
  assert.equal(markers[0].location, "a.org:7");
  assert.equal(markers[0].byteRange, "bytes 12\u201319");
  const coordination = report.items.find((item) => item.scope === "coordination");
  assert.equal(coordination.category, "coordination");
  assert.equal(coordination.location, "move.journal");
  assert.equal(coordination.byteRange, "bytes 0\u20130");
  assert.equal(conflicts.reportSignature(report), conflicts.reportSignature(conflicts.normalizeReport(fixture())));
});

test("report signatures cover report metadata, guidance and every rendered identity field", () => {
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const signature = (raw) => conflicts.reportSignature(conflicts.normalizeReport(raw));
  const base = signature(fixture());
  assert.equal(signature(fixture()), base, "same input is stable");

  const changedVault = fixture();
  changedVault.vault = "OtherVault";
  assert.notEqual(signature(changedVault), base, "vault name changes signature");

  const changedCoordination = fixture();
  changedCoordination.coordination_checked = false;
  assert.notEqual(signature(changedCoordination), base, "coordination_checked changes signature");

  const changedGuidance = fixture();
  changedGuidance.diagnostics[0].guidance = "Updated guidance.";
  assert.notEqual(signature(changedGuidance), base, "guidance changes signature");

  const changedReportedCount = fixture();
  changedReportedCount.count = 999;
  assert.notEqual(signature(changedReportedCount), base, "reported count changes signature");

  const changedMalformed = fixture();
  changedMalformed.diagnostics.push(17);
  assert.notEqual(signature(changedMalformed), base, "malformed count changes signature");

  const changedLine = clone(fixture());
  changedLine.diagnostics[0].line = 12;
  assert.notEqual(signature(changedLine), base, "line changes signature");

  const changedByte = clone(fixture());
  changedByte.diagnostics[0].byte_end += 1;
  assert.notEqual(signature(changedByte), base, "byte range changes signature");

  const changedMessage = clone(fixture());
  changedMessage.diagnostics[0].message = "Changed message";
  assert.notEqual(signature(changedMessage), base, "message changes signature");
});

test("normalization accepts empty, missing and malformed reports without throwing", () => {
  const empty = conflicts.normalizeReport({ vault: "V", coordination_checked: false, count: 0, diagnostics: [] });
  assert.equal(empty.count, 0);
  assert.equal(empty.categories.length, 0);
  assert.equal(empty.coordinationChecked, false);
  for (const input of [null, undefined, [], "bad", { diagnostics: "bad" }, { diagnostics: [1, 2, false] }]) {
    const report = conflicts.normalizeReport(input);
    assert.equal(report.count, 0, JSON.stringify(input));
  }
  const unknown = conflicts.normalizeReport({ diagnostics: [{ kind: "new_kind", scope: "elsewhere" }] });
  assert.equal(unknown.count, 1);
  assert.equal(unknown.items[0].category, "other");
  assert.equal(unknown.items[0].kindLabel, "New kind");
  assert.equal(unknown.items[0].scope, "vault");
  assert.equal(unknown.items[0].location, "(unknown path)");
  assert.equal(unknown.items[0].byteRange, "bytes 0\u20130");
  assert.equal(unknown.malformedCount, 0);
});


function conflictHarness(options = {}) {
  const doc = createDocument("/conflicts");
  const win = configureWindow(doc, { storage: memoryStorage(), retryPrefix: "retry" });
  const control = {
    report: options.report || null,
    error: options.error || null,
    throwNext: false,
    calls: 0,
    gate: null,
    gateStarted: false,
    snapshot: makeSnapshot({
      path: "TODO.org",
      nodes: [makeNode({ id: "task-1", path: "TODO.org" })],
      files: [{ path: "TODO.org", revision: "file-rev-1" }],
    }),
  };
  const capabilities = makeCapabilities({
    vault: "TestVault",
    vault_id: "vault-1",
    methods: ["system.capabilities", "vault.snapshot", "mutations.retry_scope", "diagnostics.list"],
  });
  const server = createMockServer(control.snapshot, {
    capabilities,
    handlers: {
      "diagnostics.list": async () => {
        control.calls += 1;
        if (control.gate) {
          control.gateStarted = true;
          await control.gate;
        }
        if (control.throwNext) {
          control.throwNext = false;
          throw new TypeError("connection reset");
        }
        if (control.error) {
          return rpcError(control.error.code, control.error.message);
        }
        return rpcResponse(
          control.report || {
            vault: "TestVault",
            coordination_checked: true,
            count: 0,
            diagnostics: [],
          }
        );
      },
    },
  });
  const app = createApp({
    document: doc,
    window: win,
    fetch: async (url, init) => {
      const request = JSON.parse(init.body);
      if (request.method === "vault.snapshot") {
        server.state.snapshot = control.snapshot;
      }
      return server.fetch(url, init);
    },
    schedule: () => ({ callback() {} }),
    cancelSchedule: () => {},
    now: () => new Date(2026, 11, 23, 12, 0, 0),
  });
  return { doc, win, app, control, server };
}

async function connectConflictHarness(harness) {
  harness.doc.getElementById("token").value = "secret-token";
  await click(harness.doc.getElementById("connect"));
  await settle();
  await settle();
}

function conflictRoot(doc) {
  return byClass(doc.getElementById("view"), "exp-conflicts")[0] || null;
}

test("Solid conflicts route renders read-only guidance, categories, locations and focusable rows", async () => {
  const report = conflicts.normalizeReport(fixture());
  const harness = conflictHarness({ report: fixture() });
  await connectConflictHarness(harness);
  const { doc } = harness;
  const root = conflictRoot(doc);
  assert.ok(root);
  assert.equal(root.getAttribute("data-state"), "ready");
  assert.equal(root.getAttribute("aria-busy"), "false");
  assert.equal(root.getAttribute("id"), "conflict-centre");
  assert.equal(byTag(root, "h1")[0].id, "conflict-centre-title");
  assert.ok(allText(root).includes("Conflicts & diagnostics"));
  assert.ok(allText(root).includes(conflicts.READ_ONLY_NOTE));
  assert.ok(allText(root).includes("11 findings in 7 categories"));
  assert.ok(allText(root).includes("13 reported before deduplication"));
  assert.ok(allText(root).includes("1 malformed record(s) ignored"));
  assert.ok(allText(root).includes("Coordination directory checked."));
  const stateChip = byClass(root, "exp-conflicts-state")[0];
  assert.equal(stateChip.getAttribute("data-state"), "ready");
  assert.equal(stateChip.textContent, "Ready");
  const summary = byClass(root, "exp-conflicts-summary")[0];
  assert.equal(summary.getAttribute("role"), "status");
  assert.equal(summary.getAttribute("aria-live"), "polite");

  for (const label of [
    "Git conflict markers",
    "Sync conflict copies",
    "Duplicate identities",
    "Schema & workflow",
    "Malformed Org",
    "Encoding & unreadable paths",
    "Move journals & coordination",
  ]) {
    assert.ok(allText(root).includes(label), `missing category ${label}`);
  }
  assert.ok(allText(root).includes("a.org:7"));
  assert.ok(allText(root).includes("bytes 12\u201319"));
  assert.ok(allText(root).includes("notes.sync-conflict-20261219-120001-ABC123.jpg"));
  assert.ok(allText(root).includes("move.journal"));
  assert.ok(allText(root).includes("move-inspect"));
  assert.equal(byClass(root, "exp-conflicts-row-guidance")[0].getAttribute("aria-label"), "Read-only guidance");
  assert.equal(allText(root).includes("Unhandled"), false);

  const rows = byClass(root, "exp-conflicts-row");
  assert.equal(rows.length, 11);
  const active = rows.find((row) => row.getAttribute("data-active") === "true");
  assert.ok(active);
  assert.equal(active.getAttribute("tabindex"), "0");
  assert.equal(active.getAttribute("aria-current"), "true");
  assert.equal(active.getAttribute("role"), "listitem");
  assert.equal(rows.filter((row) => row.getAttribute("tabindex") === "0").length, 1);
  assert.equal(byClass(root, "exp-conflicts-group").length, 7);
  assert.equal(byTag(root, "a").length, 0);
  for (const row of rows) {
    assert.equal(byTag(row, "button").length, 0);
    assert.equal(byTag(row, "a").length, 0);
    assert.equal(byTag(row, "input").length, 0);
  }
  assert.equal(byTag(root, "button").length, 1, "only the read-only refresh button is present");

  const target = rows[4];
  target.focus();
  await settle();
  const key = report.items[4].key;
  assert.equal(harness.app.state.diagnostics.selectedKey, key);
  const refreshedRows = byClass(conflictRoot(doc), "exp-conflicts-row");
  assert.equal(refreshedRows[4].getAttribute("aria-current"), "true");
  assert.equal(refreshedRows[4].getAttribute("tabindex"), "0");
  assert.equal(refreshedRows[4], target, "selection updates keep row nodes");
  assert.equal(byTag(conflictRoot(doc), "a").length, 0);

  // Refresh failure keeps the same report rows and marks the view stale.
  const beforeRefresh = byClass(conflictRoot(doc), "exp-conflicts-row");
  harness.control.error = { kind: "rpc", code: -32006, message: "vault changed after scan" };
  await click(byClass(conflictRoot(doc), "exp-conflicts-refresh")[0]);
  await settle();
  const staleRoot = conflictRoot(doc);
  assert.equal(staleRoot.getAttribute("data-state"), "stale");
  assert.ok(allText(staleRoot).includes("Diagnostics may be stale."));
  assert.ok(allText(staleRoot).includes("Showing last loaded findings"));
  assert.equal(harmlessRowIdentity(beforeRefresh, byClass(staleRoot, "exp-conflicts-row")), true);
  assert.equal(byTag(staleRoot, "a").length, 0);
  assert.equal(documentActiveRowIs(harness, key), true);

  // Retry recovers the report and keeps the focused row.
  harness.control.error = null;
  const retry = byClass(staleRoot, "exp-banner-actions")[0].querySelector("button");
  assert.ok(retry);
  await click(retry);
  await settle();
  assert.equal(conflictRoot(doc).getAttribute("data-state"), "ready");
  assert.equal(allText(conflictRoot(doc)).includes("Diagnostics may be stale."), false);
  assert.equal(harness.control.calls >= 3, true);
});

function harmlessRowIdentity(left, right) {
  if (left.length !== right.length) return false;
  return left.every((row, index) => row === right[index]);
}

function documentActiveRowIs(harness, key) {
  if (harness.app.state.diagnostics.selectedKey !== key) return false;
  return byClass(conflictRoot(harness.doc), "exp-conflicts-row").some(
    (row) => row.getAttribute("data-conflict-key") === key && row.getAttribute("aria-current") === "true"
  );
}

test("Solid conflicts route covers idle, loading, empty, error, stale and disconnected states", async () => {
  // Idle before connecting: no request has run and refresh is disabled.
  const idleHarness = conflictHarness();
  const idleRoot = conflictRoot(idleHarness.doc);
  assert.equal(idleRoot.getAttribute("data-state"), "idle");
  assert.equal(byClass(idleRoot, "exp-conflicts-state")[0].textContent, "Not loaded");
  assert.ok(allText(idleRoot).includes("Diagnostics not loaded yet"));
  assert.ok(allText(idleRoot).includes("no files were changed"));
  assert.equal(allText(idleRoot).includes("Could not load diagnostics"), false);
  assert.equal(allText(idleRoot).includes("Disconnected"), false);
  assert.equal(allText(idleRoot).includes("No conflicts or diagnostics found"), false);
  assert.equal(byClass(idleRoot, "exp-conflicts-refresh")[0].disabled, true);

  // Loading state while diagnostics.list is pending.
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const loadingHarness = conflictHarness({ report: fixture() });
  loadingHarness.control.gate = gate;
  loadingHarness.doc.getElementById("token").value = "secret-token";
  const connecting = loadingHarness.app.connectToVault();
  for (let attempt = 0; attempt < 40 && !loadingHarness.control.gateStarted; attempt += 1) {
    await Promise.resolve();
  }
  assert.equal(loadingHarness.control.gateStarted, true);
  const loadingRoot = conflictRoot(loadingHarness.doc);
  assert.equal(loadingRoot.getAttribute("data-state"), "loading");
  assert.equal(loadingRoot.getAttribute("aria-busy"), "true");
  assert.ok(allText(loadingRoot).includes("Loading diagnostics"));
  assert.ok(allText(loadingRoot).includes(conflicts.READ_ONLY_NOTE));
  release();
  await connecting;
  await settle();
  await settle();
  assert.equal(conflictRoot(loadingHarness.doc).getAttribute("data-state"), "ready");
  assert.equal(conflictRoot(loadingHarness.doc).getAttribute("aria-busy"), "false");

  // Empty reports distinguish checked vs unchecked coordination directories.
  const emptyCheckedHarness = conflictHarness({
    report: { vault: "V", coordination_checked: true, count: 0, diagnostics: [] },
  });
  await connectConflictHarness(emptyCheckedHarness);
  const emptyCheckedRoot = conflictRoot(emptyCheckedHarness.doc);
  assert.equal(emptyCheckedRoot.getAttribute("data-state"), "ready");
  assert.ok(allText(emptyCheckedRoot).includes("No conflicts or diagnostics found"));
  assert.ok(allText(emptyCheckedRoot).includes("Coordination directory checked."));
  assert.equal(byTag(emptyCheckedRoot, "button").length, 2, "refresh header and empty state refresh");
  const emptyCalls = emptyCheckedHarness.control.calls;
  await click(byTag(emptyCheckedRoot, "button")[1]);
  await settle();
  assert.equal(emptyCheckedHarness.control.calls > emptyCalls, true);

  const emptyUncheckedHarness = conflictHarness({
    report: { vault: "V", coordination_checked: false, count: 0, diagnostics: [] },
  });
  await connectConflictHarness(emptyUncheckedHarness);
  const emptyUncheckedRoot = conflictRoot(emptyUncheckedHarness.doc);
  assert.ok(allText(emptyUncheckedRoot).includes("Coordination directory was not checked"));
  assert.ok(allText(emptyUncheckedRoot).includes("pending move journals were not checked"));

  for (const [error, expected] of [
    [{ code: -32601, message: "method not found" }, "Diagnostics are not available from this service"],
    [{ code: -32008, message: "too large" }, "Diagnostics response is too large"],
    [{ code: -32006, message: "vault unreadable" }, "vault unreadable"],
    [{ code: -32602, message: "bad params" }, "bad params"],
  ]) {
    const errorHarness = conflictHarness({ error });
    await connectConflictHarness(errorHarness);
    const rendered = conflictRoot(errorHarness.doc);
    assert.equal(rendered.getAttribute("data-state"), "error", JSON.stringify(error));
    assert.ok(allText(rendered).includes(expected), expected);
    assert.ok(allText(rendered).includes("The vault files were not changed."));
    assert.ok(allText(rendered).includes(conflicts.READ_ONLY_NOTE));
    const callsBeforeRetry = errorHarness.control.calls;
    const retryButton = byClass(rendered, "exp-btn-primary")[0];
    assert.ok(retryButton);
    await click(retryButton);
    await settle();
    assert.equal(errorHarness.control.calls > callsBeforeRetry, true);
  }

  // Network errors are thrown by fetch, not returned as RPC failures.
  const networkErrorHarness2 = conflictHarness();
  networkErrorHarness2.control.throwNext = true;
  await connectConflictHarness(networkErrorHarness2);
  const networkRoot = conflictRoot(networkErrorHarness2.doc);
  assert.equal(networkRoot.getAttribute("data-state"), "disconnected");
  assert.ok(allText(networkRoot).includes("Diagnostics unavailable while disconnected"));
  assert.ok(allText(networkRoot).includes("The vault files were not changed."));

  // Stale report after fetch failure and disconnected report after network loss.
  const staleReportHarness = conflictHarness({ report: fixture() });
  await connectConflictHarness(staleReportHarness);
  staleReportHarness.control.error = { code: -32006, message: "refresh failed" };
  await click(byClass(conflictRoot(staleReportHarness.doc), "exp-conflicts-refresh")[0]);
  await settle();
  let staleRoot = conflictRoot(staleReportHarness.doc);
  assert.equal(staleRoot.getAttribute("data-state"), "stale");
  assert.equal(byClass(staleRoot, "exp-banner").length, 1);
  assert.equal(byClass(staleRoot, "exp-banner")[0].getAttribute("role"), "alert");
  assert.ok(allText(staleRoot).includes("Diagnostics may be stale."));
  assert.equal(byClass(staleRoot, "exp-conflicts-row").length, 11);

  // External vault revision marks the diagnostics stale without duplicating the shell banner.
  staleReportHarness.control.error = null;
  staleReportHarness.control.snapshot = makeSnapshot({
    path: "TODO.org",
    nodes: [makeNode({ id: "task-1", path: "TODO.org" })],
    files: [{ path: "TODO.org", revision: "file-rev-2" }],
    snapshotRevision: "snap-2",
  });
  await staleReportHarness.app.checkConnection();
  await settle();
  staleRoot = conflictRoot(staleReportHarness.doc);
  assert.equal(staleRoot.getAttribute("data-state"), "stale");
  assert.ok(allText(staleRoot).includes("Findings are stale; reload to refresh."));
  assert.equal(byClass(staleRoot, "exp-banner").length, 0, "vault stale uses the shared shell banner once");
  assert.equal(byClass(staleRoot, "exp-conflicts-row").length, 11);
  await click(staleReportHarness.doc.getElementById("reload"));
  await settle();
  await settle();
  assert.equal(conflictRoot(staleReportHarness.doc).getAttribute("data-state"), "ready");

  staleReportHarness.control.throwNext = true;
  await click(byClass(conflictRoot(staleReportHarness.doc), "exp-conflicts-refresh")[0]);
  await settle();
  const disconnectedRoot = conflictRoot(staleReportHarness.doc);
  assert.equal(disconnectedRoot.getAttribute("data-state"), "disconnected");
  assert.ok(allText(disconnectedRoot).includes("Disconnected; showing last loaded findings"));
  assert.equal(byClass(disconnectedRoot, "exp-conflicts-row").length, 11);
  assert.equal(byClass(disconnectedRoot, "exp-conflicts-refresh")[0].disabled, true);
  assert.match(byClass(disconnectedRoot, "exp-conflicts-refresh")[0].getAttribute("title"), /Reconnect/);
});

test("Solid conflicts route renders hostile diagnostic text as inert text only", async () => {
  const hostile = '<img src=x onerror="boom()"><script>alert(1)</script>';
  const harness = conflictHarness({
    report: {
      vault: hostile,
      coordination_checked: true,
      count: 1,
      diagnostics: [
        {
          kind: "unknown_kind",
          scope: "vault",
          path: hostile + ".org",
          line: 2,
          byte_start: 1,
          byte_end: 4,
          message: hostile,
          guidance: hostile,
        },
      ],
    },
  });
  await connectConflictHarness(harness);
  const root = conflictRoot(harness.doc);
  for (const tag of ["img", "script", "iframe", "a", "input", "form"]) {
    assert.equal(byTag(root, tag).length, 0, `unexpected ${tag}`);
  }
  assert.ok(allText(root).includes(hostile));
  assert.ok(allText(root).includes("Unknown kind"));
  for (const element of allElements(root, () => true)) {
    for (const name of element.getAttributeNames()) {
      assert.equal(/^on/i.test(name), false, `event attribute leaked: ${name}`);
      assert.notEqual(name, "style");
      if (name === "href") {
        assert.equal(
          String(element.getAttribute(name)).startsWith("#i-"),
          true,
          "only internal icon references are allowed"
        );
      }
    }
  }
  const source = fs.readFileSync(path.join(__dirname, "conflicts.js"), "utf8");
  for (const forbidden of [
    "innerHTML",
    "outerHTML",
    "insertAdjacentHTML",
    "document.write",
    "eval(",
    "new Function",
    "fetch(",
    "XMLHttpRequest",
    "localStorage",
    "sessionStorage",
    "indexedDB",
    "Authorization",
    "Bearer ",
    "http://",
    "https://",
    "node.edit_title",
    "node.delete",
    "node.archive",
    "batch.apply",
    "undo.apply",
  ]) {
    assert.equal(source.includes(forbidden), false, `conflicts.js contains ${forbidden}`);
  }
  assert.equal(harness.server.state.writes, 0);
});
