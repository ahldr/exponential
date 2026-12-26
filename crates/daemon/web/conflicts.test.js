"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const conflicts = require("./conflicts.js");

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.id = "";
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.hidden = false;
    this.disabled = false;
    this.type = "";
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
  }

  set innerHTML(value) {
    throw new Error(`innerHTML is forbidden: ${value}`);
  }
  get innerHTML() {
    throw new Error("innerHTML is forbidden");
  }
  set outerHTML(value) {
    throw new Error(`outerHTML is forbidden: ${value}`);
  }
  insertAdjacentHTML() {
    throw new Error("insertAdjacentHTML is forbidden");
  }

  setAttribute(name, value) {
    const text = String(value);
    this.attributes.set(name, text);
    if (name === "class") this.className = text;
    if (name === "id") this.id = text;
    if (name === "hidden") this.hidden = true;
    if (name === "disabled") this.disabled = true;
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === "hidden") this.hidden = false;
    if (name === "disabled") this.disabled = false;
  }
  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined) continue;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }
  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }
  async click() {
    for (const listener of this.listeners.get("click") || []) {
      await listener({ type: "click", target: this });
    }
  }
}

class FakeDocument {
  constructor() {
    this.elements = new Map();
    for (const id of ["live-polite", "live-assertive"]) {
      const element = new FakeElement("div");
      element.id = id;
      this.elements.set(id, element);
    }
  }
  createElement(tag) {
    return new FakeElement(tag);
  }
  createElementNS(namespace, tag) {
    const element = new FakeElement(tag);
    element.namespace = namespace;
    return element;
  }
  querySelector(selector) {
    if (!selector.startsWith("#")) return null;
    return this.elements.get(selector.slice(1)) || null;
  }
}

function walk(node, predicate, found = []) {
  if (!node || typeof node !== "object") return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children || []) walk(child, predicate, found);
  return found;
}

function byClass(node, className) {
  return walk(node, (element) => String(element.className || "").split(/\s+/).includes(className));
}

function byTag(node, tagName) {
  return walk(node, (element) => element.tagName === tagName.toUpperCase());
}

function text(node) {
  if (typeof node === "string") return node;
  let result = node.textContent || "";
  for (const child of node.children || []) result += text(child);
  return result;
}

function attr(node, name) {
  return node.attributes.has(name) ? node.attributes.get(name) : null;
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

test("rendering shows read-only guidance, locations, byte ranges and live status for every category", () => {
  const doc = new FakeDocument();
  let selected = null;
  let refreshes = 0;
  const report = conflicts.normalizeReport(fixture());
  const root = conflicts.render(doc, {
    report,
    selectedKey: report.items[2].key,
    connected: true,
    vaultStale: false,
    onSelect: (key) => (selected = key),
    onRefresh: () => (refreshes += 1),
  });
  assert.equal(attr(root, "data-state"), "ready");
  assert.equal(attr(root, "aria-busy"), "false");
  assert.equal(attr(root, "id"), "conflict-centre");
  assert.equal(byTag(root, "h1")[0].id, "conflict-centre-title");
  assert.ok(text(root).includes("Conflicts & diagnostics"));
  assert.ok(text(root).includes(conflicts.READ_ONLY_NOTE));
  assert.ok(text(root).includes("11 findings in 7 categories"));
  assert.ok(text(root).includes("13 reported before deduplication"));
  assert.ok(text(root).includes("1 malformed record(s) ignored"));
  assert.ok(text(root).includes("Coordination directory checked."));
  assert.equal(byClass(root, "exp-conflicts-state")[0].getAttribute("data-state"), "ready");
  assert.equal(byClass(root, "exp-conflicts-summary")[0].getAttribute("role"), "status");
  assert.equal(byClass(root, "exp-conflicts-summary")[0].getAttribute("aria-live"), "polite");

  for (const label of [
    "Git conflict markers",
    "Sync conflict copies",
    "Duplicate identities",
    "Schema & workflow",
    "Malformed Org",
    "Encoding & unreadable paths",
    "Move journals & coordination",
  ]) {
    assert.ok(text(root).includes(label), `missing category ${label}`);
  }
  assert.ok(text(root).includes("a.org:7"));
  assert.ok(text(root).includes("bytes 12\u201319"));
  assert.ok(text(root).includes("notes.sync-conflict-20261219-120001-ABC123.jpg"));
  assert.ok(text(root).includes("move.journal"));
  assert.ok(text(root).includes("move-inspect"));
  assert.equal(byClass(root, "exp-conflicts-row-guidance")[0].getAttribute("aria-label"), "Read-only guidance");
  assert.ok(text(root).includes("Unhandled") === false);

  const rows = byClass(root, "exp-conflicts-row");
  assert.equal(rows.length, 11);
  const active = rows.find((row) => attr(row, "data-active") === "true");
  assert.equal(attr(active, "tabindex"), "0");
  assert.equal(attr(active, "aria-current"), "true");
  assert.equal(attr(active, "role"), "listitem");
  assert.equal(rows.filter((row) => attr(row, "tabindex") === "0").length, 1);
  assert.equal(byClass(root, "exp-conflicts-group").length, 7);
  assert.equal(byTag(root, "a").length, 0);
  for (const row of rows) {
    assert.equal(byTag(row, "button").length, 0);
    assert.equal(byTag(row, "a").length, 0);
    assert.equal(byTag(row, "input").length, 0);
  }
  assert.equal(byTag(root, "button").length, 1, "only the read-only refresh button is present");

  rows[0].dispatchEvent ? null : null;
  const focusRow = rows[4];
  // Simulate focus through the row's focus handler registered via safe-dom h.
  const listeners = focusRow.listeners.get("focus") || [];
  assert.ok(listeners.length > 0);
  listeners[0]({ type: "focus" });
  assert.equal(selected, attr(focusRow, "data-conflict-key"));
  byClass(root, "exp-conflicts-refresh")[0].listeners.get("click")[0]({ type: "click" });
  assert.equal(refreshes, 1);
});

test("rendering covers idle, loading, empty, error, stale and disconnected states", () => {
  const doc = new FakeDocument();
  let retries = 0;
  const options = { onRefresh: () => (retries += 1), connected: true };

  assert.equal(conflicts.resolveStatus({ report: null, loading: false, connected: true }).state, "idle");
  assert.equal(
    conflicts.resolveStatus({ report: null, loading: false, connected: false }).state,
    "idle"
  );
  assert.equal(
    conflicts.resolveStatus({ report: null, loading: false, connected: false, requested: true }).state,
    "disconnected"
  );
  assert.equal(
    conflicts.resolveStatus({ report: null, loading: false, connected: true, requested: true }).state,
    "error"
  );
  const idle = conflicts.render(doc, { ...options, report: null, loading: false, requested: false });
  assert.equal(attr(idle, "data-state"), "idle");
  assert.equal(byClass(idle, "exp-conflicts-state")[0].textContent, "Not loaded");
  assert.ok(text(idle).includes("Diagnostics not loaded yet"));
  assert.ok(text(idle).includes("no files were changed"));
  assert.equal(text(idle).includes("Could not load diagnostics"), false);
  assert.equal(text(idle).includes("Disconnected"), false);
  assert.equal(text(idle).includes("No conflicts or diagnostics found"), false);
  byClass(idle, "exp-btn-secondary")[0].listeners.get("click")[0]({ type: "click" });
  assert.equal(retries, 1);

  const idleOffline = conflicts.render(doc, { ...options, report: null, connected: false });
  assert.equal(attr(idleOffline, "data-state"), "idle");
  assert.equal(byTag(idleOffline, "button").length, 1, "only the disabled header refresh is present");
  assert.equal(byClass(idleOffline, "exp-conflicts-refresh")[0].disabled, true);

  const loading = conflicts.render(doc, { ...options, loading: true, requested: true, report: null });
  assert.equal(attr(loading, "data-state"), "loading");
  assert.equal(attr(loading, "aria-busy"), "true");
  assert.ok(text(loading).includes("Loading diagnostics"));
  assert.ok(text(loading).includes(conflicts.READ_ONLY_NOTE));

  const emptyChecked = conflicts.normalizeReport({
    vault: "V",
    coordination_checked: true,
    count: 0,
    diagnostics: [],
  });
  const empty = conflicts.render(doc, { ...options, report: emptyChecked });
  assert.equal(attr(empty, "data-state"), "ready");
  assert.ok(text(empty).includes("No conflicts or diagnostics found"));
  assert.ok(text(empty).includes("Coordination directory checked."));
  assert.equal(byTag(empty, "button").length, 2, "refresh header and empty state refresh");
  byTag(empty, "button")[1].listeners.get("click")[0]({ type: "click" });
  assert.equal(retries, 2);

  const emptyUnchecked = conflicts.normalizeReport({
    vault: "V",
    coordination_checked: false,
    count: 0,
    diagnostics: [],
  });
  const uncheckedEmpty = conflicts.render(doc, { ...options, report: emptyUnchecked });
  assert.ok(text(uncheckedEmpty).includes("Coordination directory was not checked"));
  assert.ok(text(uncheckedEmpty).includes("pending move journals were not checked"));

  for (const [error, expected] of [
    [{ kind: "rpc", code: -32601, message: "method not found" }, "Diagnostics are not available from this service"],
    [{ kind: "rpc", code: -32008, message: "too large" }, "Diagnostics response is too large"],
    [{ kind: "rpc", code: -32006, message: "vault unreadable" }, "vault unreadable"],
    [{ kind: "network", code: null, message: "connection reset" }, "Could not reach the local service"],
    [{ kind: "rpc", code: -32602, message: "bad params" }, "bad params"],
  ]) {
    const rendered = conflicts.render(doc, { ...options, report: null, error, requested: true });
    assert.equal(attr(rendered, "data-state"), "error", JSON.stringify(error));
    assert.ok(text(rendered).includes(expected), expected);
    assert.ok(text(rendered).includes("The vault files were not changed."));
    assert.ok(text(rendered).includes(conflicts.READ_ONLY_NOTE));
    const retryButton = byClass(rendered, "exp-btn-primary")[0];
    retryButton.listeners.get("click")[0]({ type: "click" });
  }
  assert.equal(retries, 7);

  const report = conflicts.normalizeReport(fixture());
  const unavailable = conflicts.render(doc, {
    ...options,
    report,
    error: { kind: "rpc", code: -32601, message: "method not found" },
    fetchStale: true,
  });
  assert.equal(attr(unavailable, "data-state"), "stale");
  assert.ok(text(unavailable).includes("Diagnostics may be stale."));
  assert.ok(text(unavailable).includes("Showing last loaded findings"));
  assert.equal(byClass(unavailable, "exp-conflicts-row").length, 11);
  assert.equal(byTag(unavailable, "a").length, 0);

  const vaultStale = conflicts.render(doc, { ...options, report, vaultStale: true });
  assert.equal(attr(vaultStale, "data-state"), "stale");
  assert.ok(text(vaultStale).includes("Findings are stale; reload to refresh."));
  assert.equal(byClass(vaultStale, "exp-banner").length, 0, "vault stale uses the shared shell banner once");

  const disconnectedWithReport = conflicts.render(doc, {
    ...options,
    report,
    connected: false,
  });
  assert.equal(attr(disconnectedWithReport, "data-state"), "disconnected");
  assert.ok(text(disconnectedWithReport).includes("Disconnected; showing last loaded findings"));
  assert.equal(byClass(disconnectedWithReport, "exp-conflicts-row").length, 11);
  assert.equal(byClass(disconnectedWithReport, "exp-conflicts-refresh")[0].disabled, true);
  assert.match(attr(byClass(disconnectedWithReport, "exp-conflicts-refresh")[0], "title"), /Reconnect/);

  const disconnectedEmpty = conflicts.render(doc, {
    ...options,
    report: null,
    connected: false,
    requested: true,
  });
  assert.equal(attr(disconnectedEmpty, "data-state"), "disconnected");
  assert.ok(text(disconnectedEmpty).includes("Diagnostics unavailable while disconnected"));
});

test("updateStatus and syncSelection update state and roving focus without rebuilding rows", () => {
  const doc = new FakeDocument();
  const report = conflicts.normalizeReport(fixture());
  const root = conflicts.render(doc, { report, connected: true, selectedKey: report.items[0].key });
  const rowsBefore = byClass(root, "exp-conflicts-row");
  conflicts.updateStatus(doc, root, {
    report,
    connected: true,
    vaultStale: true,
    selectedKey: report.items[0].key,
  });
  assert.equal(attr(root, "data-state"), "stale");
  assert.equal(byClass(root, "exp-conflicts-state")[0].textContent, "Stale");
  assert.ok(byClass(root, "exp-conflicts-summary")[0].textContent.includes("Findings are stale"));
  assert.equal(byClass(root, "exp-conflicts-row")[0], rowsBefore[0], "status updates keep row nodes");

  conflicts.updateStatus(doc, root, {
    report,
    connected: true,
    fetchStale: true,
    error: { kind: "rpc", code: -32006, message: "unavailable" },
  });
  assert.equal(byClass(root, "exp-conflicts-notices")[0].children.length, 1);
  assert.equal(byClass(root, "exp-conflicts-notices")[0].hidden, false);
  assert.ok(text(root).includes("Diagnostics may be stale."));
  assert.equal(byClass(root, "exp-conflicts-refresh")[0].disabled, false);

  const target = report.items[5].key;
  const active = conflicts.syncSelection(doc, root, target);
  assert.ok(active);
  assert.equal(attr(active, "data-conflict-key"), target);
  assert.equal(attr(active, "tabindex"), "0");
  assert.equal(attr(active, "aria-current"), "true");
  assert.equal(byClass(root, "exp-conflicts-row").filter((row) => attr(row, "tabindex") === "0").length, 1);
  assert.equal(conflicts.syncSelection(doc, root, "missing-key"), null);
});

test("conflicts module renders text only and contains no RPC, storage or write behavior", () => {
  const doc = new FakeDocument();
  const hostile = '<img src=x onerror="boom()"><script>alert(1)</script>';
  const report = conflicts.normalizeReport({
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
  });
  const root = conflicts.render(doc, { report, connected: true });
  for (const tag of ["img", "script", "iframe", "a", "input", "form"]) {
    assert.equal(byTag(root, tag).length, 0, `unexpected ${tag}`);
  }
  assert.ok(text(root).includes(hostile));
  assert.ok(text(root).includes("Unknown kind"));
  for (const element of walk(root, () => true)) {
    for (const name of element.attributes.keys()) {
      assert.equal(/^on/i.test(name), false, `event attribute leaked: ${name}`);
      assert.notEqual(name, "style");
      if (name === "href") {
        assert.equal(String(element.attributes.get(name)).startsWith("#i-"), true, "only internal icon references are allowed");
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
});
