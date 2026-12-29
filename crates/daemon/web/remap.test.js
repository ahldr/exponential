"use strict";

const assert = require("node:assert/strict");
const { test } = require("./test-helpers/test.js");
const {
  allElements,
  allText,
  byClass,
  click,
  configureWindow,
  createDocument,
  fire,
  press,
} = require("./test-helpers/dom.js");

const Commands = require("./commands.js");
const Keys = require("./keys.js");
const Help = require("./help.js");
const Remap = require("./remap.js");
const { createApp } = require("./test-helpers/client.js");

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function formatFor(platform, chord) {
  return Keys.formatChord(chord, platform);
}

test("diagnoses per-context binding conflicts and resolves shadow, reserved and unmapped cases", () => {
  const registry = Commands.createRegistry();
  const keymap = Keys.createKeymap({ registry, platform: "mac" });
  assert.equal(Remap.diagnoseKeymap({ registry, keymap, platform: "mac" }).summary.total, 0);

  const shadow = keymap.addBinding("node.complete", "Mod+K", {
    scope: "task",
    confirmShadow: true,
  });
  assert.equal(shadow.ok, true);
  const report = Remap.diagnoseKeymap({ registry, keymap, platform: "mac" });
  assert.equal(report.summary.total, 1);
  const conflict = report.conflicts[0];
  assert.equal(conflict.kind, "shadow");
  assert.equal(conflict.severity, "warning");
  assert.equal(conflict.chord, "Mod+K");
  assert.equal(conflict.formatted, formatFor("mac", "Mod+K"));
  assert.deepEqual(conflict.contexts, ["task"]);
  assert.equal(
    Remap.filterConflictsByContext(report.conflicts, "view").length,
    0,
    "view context does not activate task scope"
  );
  assert.equal(Remap.filterConflictsByContext(report.conflicts, "global").length, 0);
  assert.equal(Remap.filterConflictsByContext(report.conflicts, "palette").length, 0);
  assert.equal(Remap.filterConflictsByContext(report.conflicts, "task").length, 1);
  assert.deepEqual(Remap.contextsForScopes(["task", "global"]), ["task"]);
  assert.deepEqual(Remap.contextsForScopes(["view", "global"]), ["view", "triage", "inbox"]);
  assert.ok(
    conflict.resolutions.some((resolution) => resolution.action === "remove-binding")
  );
  assert.ok(conflict.resolutions.some((resolution) => resolution.action === "keep-shadow"));

  const kept = Remap.resolveConflict(
    keymap,
    conflict,
    conflict.resolutions.find((resolution) => resolution.action === "keep-shadow").id
  );
  assert.equal(kept.ok, true);
  assert.equal(kept.changed, false);
  assert.equal(Remap.diagnoseKeymap({ registry, keymap }).summary.total, 1);

  const removeId = conflict.resolutions.find(
    (resolution) => resolution.action === "remove-binding" && resolution.commandId === "node.complete"
  ).id;
  const removed = Remap.resolveConflict(keymap, conflict, removeId);
  assert.equal(removed.ok, true);
  assert.equal(removed.changed, true);
  assert.equal(Remap.diagnoseKeymap({ registry, keymap }).summary.total, 0);
  assert.ok(keymap.bindingsForCommand("node.complete").some((binding) => binding.chord === "x"));

  const reserved = keymap.addBinding("task.moveArea", "Mod+W", { scope: "global" });
  assert.equal(reserved.ok, true);
  assert.equal(reserved.functional, false);
  const reservedReport = Remap.diagnoseKeymap({ registry, keymap, platform: "mac" });
  const reservedConflict = reservedReport.conflicts.find((item) => item.kind === "reserved");
  assert.ok(reservedConflict);
  assert.match(reservedConflict.message, /browser-reserved/i);
  const reservedRemove = reservedConflict.resolutions.find(
    (resolution) => resolution.action === "remove-binding"
  );
  assert.equal(Remap.resolveConflict(keymap, reservedConflict, reservedRemove.id).changed, true);
  assert.equal(Remap.diagnoseKeymap({ registry, keymap }).summary.total, 0);

  const unmapped = keymap.unmapCommand("view.goInbox");
  assert.equal(unmapped.ok, true);
  const unmappedReport = Remap.diagnoseKeymap({ registry, keymap, platform: "mac" });
  const missing = unmappedReport.conflicts.find((item) => item.kind === "unmapped");
  assert.ok(missing);
  assert.equal(missing.involved[0].commandId, "view.goInbox");
  const restore = missing.resolutions.find((resolution) => resolution.action === "reset-command");
  assert.equal(Remap.resolveConflict(keymap, missing, restore.id).changed, true);
  assert.equal(Remap.diagnoseKeymap({ registry, keymap }).summary.total, 0);
});

test("validates import schemas, conflicts and reserved chords without mutating a rejected map", () => {
  const registry = Commands.createRegistry();
  const keymap = Keys.createKeymap({ registry, platform: "mac" });
  keymap.addBinding("task.moveGoal", "Mod+Shift+G", { scope: "global" });
  const exported = keymap.exportDocument();
  const text = Remap.exportKeymapText(keymap);
  assert.ok(text.endsWith("\n"));
  assert.deepEqual(JSON.parse(text), exported);

  const invalidJson = Remap.previewImport({ keymap, input: "{nope", fileName: "bad.json" });
  assert.equal(invalidJson.ok, false);
  assert.equal(invalidJson.errors[0].code, "invalid-json");
  assert.equal(invalidJson.errors[0].context, "bad.json");
  assert.match(invalidJson.errors[0].message, /bad\.json/);

  const badSchema = Remap.previewImport({
    keymap,
    input: JSON.stringify({ ...exported, version: 9, layoutTag: "de-DE" }),
    fileName: "future.json",
  });
  assert.equal(badSchema.ok, false);
  assert.ok(badSchema.errors.some((error) => error.code === "invalid-version"));
  assert.ok(badSchema.errors.some((error) => error.code === "invalid-layout-tag"));

  const conflictDoc = {
    version: 1,
    layoutTag: "en-US",
    singleKeyNavigation: true,
    unmapped: [],
    custom: [
      { commandId: "task.moveGoal", chord: "Mod+Shift+G", scope: "global" },
      { commandId: "task.moveArea", chord: "Mod+Shift+G", scope: "global" },
    ],
  };
  const before = keymap.exportDocument();
  const conflict = Remap.applyImport({
    keymap,
    input: conflictDoc,
    fileName: "conflict.json",
  });
  assert.equal(conflict.ok, false);
  assert.ok(conflict.errors.some((error) => error.code === "duplicate"));
  assert.deepEqual(keymap.exportDocument(), before);

  const reservedDoc = {
    version: 1,
    layoutTag: "en-US",
    singleKeyNavigation: true,
    unmapped: [],
    custom: [{ commandId: "task.moveArea", chord: "Mod+W", scope: "global" }],
  };
  const preview = Remap.previewImport({
    keymap,
    input: JSON.stringify(reservedDoc),
    fileName: "reserved.json",
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.summary.customCount, 1);
  assert.ok(preview.summary.warnings.some((warning) => warning.code === "reserved"));
  assert.match(preview.summary.warnings[0].message, /non-functional/i);
  const applied = Remap.applyImport({ keymap, input: JSON.stringify(reservedDoc), fileName: "reserved.json" });
  assert.equal(applied.ok, true);
  assert.equal(applied.changed, true);
  const saved = keymap.effective().find((entry) => entry.commandId === "task.moveArea" && entry.chord === "Mod+W");
  assert.equal(saved.functional, false);
  assert.equal(applied.summary.custom[0].functional, false);
});

test("persists vault-keyed remaps and migrates legacy storage formats", () => {
  const registry = Commands.createRegistry();
  const storage = memoryStorage();

  const writer = Keys.createKeymap({ registry, platform: "mac" });
  writer.addBinding("task.moveGoal", "Mod+Shift+G", { scope: "global" });
  const saved = Remap.savePersistedKeymap({ keymap: writer, storage, vault: "Vault A" });
  assert.equal(saved.ok, true);
  assert.equal(saved.key, "exponential.web.keymap.Vault_A");
  const stored = JSON.parse(storage.getItem(saved.key));
  assert.equal(stored.schema, "exponential.web.keymap");
  assert.equal(stored.schemaVersion, 1);
  assert.equal(stored.document.version, 1);

  const reader = Keys.createKeymap({ registry, platform: "mac" });
  const loaded = Remap.loadPersistedKeymap({ keymap: reader, storage, vault: "Vault A" });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.loaded, true);
  assert.equal(loaded.migrated, false);
  assert.ok(reader.bindingsForCommand("task.moveGoal").some((binding) => binding.chord === "Mod+Shift+G"));

  const other = Keys.createKeymap({ registry, platform: "mac" });
  const otherLoaded = Remap.loadPersistedKeymap({ keymap: other, storage, vault: "Vault B" });
  assert.equal(otherLoaded.loaded, false);
  assert.equal(other.bindingsForCommand("task.moveGoal").some((binding) => binding.chord === "Mod+Shift+G"), false);

  const legacyGlobal = memoryStorage();
  const legacyDoc = writer.exportDocument();
  legacyGlobal.setItem("exponential.web.keymap", JSON.stringify(legacyDoc));
  const migrated = Keys.createKeymap({ registry, platform: "mac" });
  const migration = Remap.loadPersistedKeymap({ keymap: migrated, storage: legacyGlobal, vault: "Vault A" });
  assert.equal(migration.ok, true);
  assert.equal(migration.loaded, true);
  assert.equal(migration.migrated, true);
  assert.equal(migration.migratedFrom, "legacy-global");
  assert.equal(legacyGlobal.getItem("exponential.web.keymap"), null);
  const envelope = JSON.parse(legacyGlobal.getItem("exponential.web.keymap.Vault_A"));
  assert.equal(envelope.schemaVersion, 1);
  assert.ok(migrated.bindingsForCommand("task.moveGoal").some((binding) => binding.chord === "Mod+Shift+G"));

  const legacyRawStorage = memoryStorage();
  legacyRawStorage.setItem("exponential.web.keymap.Vault_A", JSON.stringify(legacyDoc));
  const rawMigrated = Keys.createKeymap({ registry, platform: "mac" });
  const rawResult = Remap.loadPersistedKeymap({
    keymap: rawMigrated,
    storage: legacyRawStorage,
    vault: "Vault A",
  });
  assert.equal(rawResult.ok, true);
  assert.equal(rawResult.migratedFrom, "legacy-raw");
  assert.equal(JSON.parse(legacyRawStorage.getItem("exponential.web.keymap.Vault_A")).schema, "exponential.web.keymap");

  const legacyPrefs = memoryStorage();
  legacyPrefs.setItem(
    "exponential.web.preferences.Vault_A",
    JSON.stringify({ theme: "light", density: "dense", singleKeyNavigation: false })
  );
  const prefMigrated = Keys.createKeymap({ registry, platform: "mac" });
  const prefResult = Remap.loadPersistedKeymap({
    keymap: prefMigrated,
    storage: legacyPrefs,
    vault: "Vault A",
    legacyPreferencesKey: "exponential.web.preferences.Vault_A",
  });
  assert.equal(prefResult.ok, true);
  assert.equal(prefResult.migrated, true);
  assert.equal(prefResult.migratedFrom, "legacy-preferences");
  assert.equal(prefMigrated.isSingleKeyNavigationEnabled(), false);
  const prefsAfter = JSON.parse(legacyPrefs.getItem("exponential.web.preferences.Vault_A"));
  assert.equal(prefsAfter.theme, "light");
  assert.equal("singleKeyNavigation" in prefsAfter, false);

  const corrupt = memoryStorage();
  corrupt.setItem("exponential.web.keymap.Vault_A", "{broken");
  const untouched = Keys.createKeymap({ registry, platform: "mac" });
  const baseline = untouched.exportDocument();
  const corruptResult = Remap.loadPersistedKeymap({ keymap: untouched, storage: corrupt, vault: "Vault A" });
  assert.equal(corruptResult.ok, false);
  assert.equal(corruptResult.loaded, false);
  assert.equal(corruptResult.persisted, false);
  assert.ok(corruptResult.errors.length > 0);
  assert.deepEqual(untouched.exportDocument(), baseline);
  const cleared = Remap.clearPersistedKeymap({ storage: corrupt, vault: "Vault A" });
  assert.equal(cleared.ok, true);
  assert.deepEqual(cleared.cleared, ["exponential.web.keymap.Vault_A"]);
  assert.equal(corrupt.getItem("exponential.web.keymap.Vault_A"), null);

  const shared = memoryStorage();
  shared.setItem("exponential.web.keymap", "other-profile-legacy");
  shared.setItem("exponential.web.keymap.Vault_A", "saved-a");
  const scopedClear = Remap.clearPersistedKeymap({ storage: shared, vault: "Vault A" });
  assert.equal(scopedClear.ok, true);
  assert.equal(shared.getItem("exponential.web.keymap.Vault_A"), null);
  assert.equal(shared.getItem("exponential.web.keymap"), "other-profile-legacy");
  const noRemove = { getItem: () => "saved-a" };
  assert.equal(Remap.clearPersistedKeymap({ storage: noRemove, vault: "Vault A" }).ok, false);
  const throwingRemove = {
    getItem: () => "saved-a",
    removeItem() {
      throw new Error("denied");
    },
  };
  assert.equal(
    Remap.clearPersistedKeymap({ storage: throwingRemove, vault: "Vault A" }).ok,
    false
  );
  assert.equal(Remap.savePersistedKeymap({ keymap: writer, storage: null, vault: "Vault A" }).ok, false);
});

test("legacy migrations fail transactionally and keep legacy error contexts", () => {
  const registry = Commands.createRegistry();
  const storage = memoryStorage();
  storage.setItem("exponential.web.keymap", "{broken");
  const legacyCorrupt = Keys.createKeymap({ registry, platform: "mac" });
  const corruptGlobal = Remap.loadPersistedKeymap({
    keymap: legacyCorrupt,
    storage,
    vault: "Vault A",
  });
  assert.equal(corruptGlobal.ok, false);
  assert.equal(corruptGlobal.loaded, false);
  assert.equal(corruptGlobal.errors[0].context, "exponential.web.keymap");
  assert.match(corruptGlobal.errors[0].message, /exponential\.web\.keymap/);
  assert.equal(storage.getItem("exponential.web.keymap"), "{broken");

  const prefStorage = memoryStorage();
  prefStorage.setItem(
    "exponential.web.preferences.Vault_A",
    JSON.stringify({ theme: "light", singleKeyNavigation: false })
  );
  const throwingPrefStorage = {
    getItem: (key) => prefStorage.getItem(key),
    setItem(key, value) {
      if (key === "exponential.web.keymap.Vault_A") throw new Error("quota");
      prefStorage.setItem(key, value);
    },
    removeItem: (key) => prefStorage.removeItem(key),
  };
  const prefKeymap = Keys.createKeymap({ registry, platform: "mac" });
  const failedPref = Remap.loadPersistedKeymap({
    keymap: prefKeymap,
    storage: throwingPrefStorage,
    vault: "Vault A",
    legacyPreferencesKey: "exponential.web.preferences.Vault_A",
  });
  assert.equal(failedPref.ok, true);
  assert.equal(failedPref.loaded, false);
  assert.equal(failedPref.persisted, false);
  assert.equal(failedPref.migrated, false);
  assert.match(failedPref.warnings[0].message, /left in place/);
  assert.equal(prefKeymap.isSingleKeyNavigationEnabled(), true);
  assert.equal(
    JSON.parse(prefStorage.getItem("exponential.web.preferences.Vault_A")).singleKeyNavigation,
    false
  );
  assert.equal(prefStorage.getItem("exponential.web.keymap.Vault_A"), null);

  const globalWriter = Keys.createKeymap({ registry, platform: "mac" });
  globalWriter.addBinding("task.moveGoal", "Mod+Shift+G", { scope: "global" });
  const globalStorage = memoryStorage();
  globalStorage.setItem("exponential.web.keymap", JSON.stringify(globalWriter.exportDocument()));
  const throwingGlobalStorage = {
    getItem: (key) => globalStorage.getItem(key),
    setItem() {
      throw new Error("quota");
    },
    removeItem: (key) => globalStorage.removeItem(key),
  };
  const globalKeymap = Keys.createKeymap({ registry, platform: "mac" });
  const failedGlobal = Remap.loadPersistedKeymap({
    keymap: globalKeymap,
    storage: throwingGlobalStorage,
    vault: "Vault A",
  });
  assert.equal(failedGlobal.ok, true);
  assert.equal(failedGlobal.loaded, true);
  assert.equal(failedGlobal.persisted, false);
  assert.equal(failedGlobal.migrated, false);
  assert.ok(globalStorage.getItem("exponential.web.keymap"));
  assert.equal(globalStorage.getItem("exponential.web.keymap.Vault_A"), null);
  assert.ok(
    globalKeymap.bindingsForCommand("task.moveGoal").some((binding) => binding.chord === "Mod+Shift+G")
  );
  assert.ok(failedGlobal.warnings.some((warning) => /left in place/.test(warning.message)));
});

test("searches generated shortcut help by command, key, alias and context", () => {
  const registry = Commands.createRegistry();
  const keymap = Keys.createKeymap({ registry, platform: "mac" });
  const context = {
    connected: true,
    stale: false,
    readOnly: false,
    capabilities: { help: true, palette: true, commandLine: true, workflow: true, priority: true },
    layout: "list",
    surface: "list",
    hasView: true,
    targetKind: null,
  };
  const model = Help.buildHelpModel({ registry, keymap, context, platform: "mac" });
  const status = Help.searchHelpCommands(model, "status").entries;
  assert.ok(status.length >= 1);
  assert.equal(status[0].commandId, "node.set_workflow_state");
  assert.match(status[0].keysLabel, /s/);
  const byKey = Help.searchHelpCommands(model, "g m").entries;
  assert.ok(byKey.some((entry) => entry.commandId === "view.goMyWork"));
  const byAlias = Help.searchHelpCommands(model, "remap").entries;
  assert.ok(byAlias.some((entry) => entry.commandId === "keymap.edit"));
  assert.equal(Help.searchHelpCommands(model, "zzzzzz").noMatches, true);
  assert.match(Help.searchHelpCommands(model, "zzzzzz").message, /No shortcuts match/);

  const taskSearch = Remap.searchShortcutHelp({
    registry,
    keymap,
    context,
    platform: "mac",
    query: "complete",
    contextId: "task",
  });
  assert.ok(taskSearch.entries.some((entry) => entry.commandId === "node.complete"));
  const paletteSearch = Remap.searchShortcutHelp({
    registry,
    keymap,
    context,
    platform: "mac",
    query: "next item",
    contextId: "palette",
  });
  assert.equal(paletteSearch.entries.some((entry) => entry.commandId === "motion.next"), false);
  const allSearch = Remap.searchShortcutHelp({
    registry,
    keymap,
    context,
    platform: "mac",
    query: "next item",
    contextId: "all",
  });
  assert.ok(allSearch.entries.some((entry) => entry.commandId === "motion.next"));

  for (const [query, contextId, commandId] of [
    ["edit keyboard shortcuts", "palette", "keymap.edit"],
    ["export view as csv", "view", "view.exportCsv"],
    ["export view as markdown", "view", "view.exportMarkdown"],
    ["clear selection", "view", "selection.clear"],
  ]) {
    const found = Remap.searchShortcutHelp({
      registry,
      keymap,
      context,
      platform: "mac",
      query,
      contextId,
    });
    assert.ok(
      found.entries.some((entry) => entry.commandId === commandId),
      `${commandId} should remain searchable in ${contextId}`
    );
  }
  const normalModel = Help.buildHelpModel({ registry, keymap, context, platform: "mac" });
  const normalExtend = normalModel.entries.find(
    (entry) => entry.commandId === "selection.extendNext"
  );
  assert.equal(normalExtend.bindingless, false);
  assert.deepEqual(normalExtend.scopes, []);
  const normalContextSearch = Remap.searchShortcutHelp({
    registry,
    keymap,
    context,
    platform: "mac",
    query: "extend visual",
    contextId: "view",
  });
  assert.equal(
    normalContextSearch.entries.some((entry) => entry.commandId === "selection.extendNext"),
    false
  );
  const visualSearch = Remap.searchShortcutHelp({
    registry,
    keymap,
    context: { ...context, mode: "visual" },
    platform: "mac",
    query: "extend visual",
    contextId: "view",
  });
  assert.ok(
    visualSearch.entries.some((entry) => entry.commandId === "selection.extendNext")
  );
});

function snapshot() {
  return {
    vault: "TestVault",
    snapshot_revision: "snap-1",
    today: "2026-12-23",
    editing: true,
    files: [{ path: "TODO.org", revision: "file-rev-1" }],
    nodes: [
      {
        path: "TODO.org",
        line: 2,
        byte_start: 10,
        byte_end: 20,
        level: 1,
        id: "task-1",
        parent_id: null,
        parent_is_external: false,
        title: "Alpha",
        kind: "task",
        keyword: "TODO",
        is_terminal: false,
        priority: "A",
        exp_key: "T-1",
        rank: null,
        energy: null,
        scheduled: null,
        deadline: null,
        closed: null,
        tags: ["ops"],
        archived: false,
      },
      {
        path: "TODO.org",
        line: 5,
        byte_start: 40,
        byte_end: 50,
        level: 2,
        id: "task-2",
        parent_id: "task-1",
        parent_is_external: false,
        title: "Beta",
        kind: "task",
        keyword: "TODO",
        is_terminal: false,
        priority: "B",
        exp_key: "T-2",
        rank: null,
        energy: null,
        scheduled: null,
        deadline: null,
        closed: null,
        tags: [],
        archived: false,
      },
    ],
    views: [
      {
        id: "inbox",
        label: "Inbox",
        query: "kind:task state:INBOX",
        layout: "list",
        sections: [{ label: null, items: [0, 1] }],
      },
    ],
  };
}

function createServer() {
  const state = { snapshot: snapshot(), calls: [] };
  return {
    state,
    async fetch(url, init) {
      const request = JSON.parse(init.body);
      state.calls.push(request);
      const respond = (result) => ({
        ok: true,
        status: 200,
        async json() {
          return { jsonrpc: "2.0", result, id: 1 };
        },
      });
      switch (request.method) {
        case "system.ping":
          return respond({ status: "ok" });
        case "system.commands":
          return respond({ commands: ["node.edit_title"] });
        case "mutations.retry_scope":
          return respond({ retry_scope: "scope-1" });
        case "vault.snapshot":
          return respond(state.snapshot);
        default:
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                jsonrpc: "2.0",
                error: { code: -32601, message: "method not found" },
                id: 1,
              };
            },
          };
      }
    },
  };
}

async function setup(options = {}) {
  const doc = createDocument();
  const server = createServer();
  const storage = options.storage || memoryStorage();
  const downloads = [];
  const app = createApp({
    document: doc,
    window: configureWindow(doc, { storage, retryPrefix: "retry" }),
    fetch: server.fetch,
    schedule: () => ({ cancel() {} }),
    now: () => new Date(2026, 11, 23, 12, 0, 0),
    download: (payload) => {
      downloads.push(payload);
      return true;
    },
  });
  doc.getElementById("token").value = "secret-token";
  await click(doc.getElementById("connect"));
  doc.getElementById("view").focus();
  return { doc, server, app, storage, downloads };
}

function keydown(doc, target, code, extras = {}) {
  return press(target, code, extras);
}

function dialog(doc) {
  return byClass(doc.getElementById("modal-root"), "exp-keymap-dialog")[0] || null;
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

async function openKeymapEditor(doc, app) {
  const view = doc.getElementById("view");
  const event = keydown(doc, view, "Slash", { shiftKey: true, key: "?" });
  assert.equal(event.defaultPrevented, true);
  const remapButton = doc.getElementById("help-content").querySelector("#help-remap-open") ||
    allElements(doc.getElementById("help-content"), (node) => node.id === "help-remap-open")[0];
  assert.ok(remapButton);
  await click(remapButton);
  assert.ok(dialog(doc));
  return dialog(doc);
}

test("app opens shortcut editor from help/palette, traps focus, inerts background and restores focus on Esc", async () => {
  const { doc, app } = await setup();
  const view = doc.getElementById("view");
  keydown(doc, view, "KeyJ", { key: "j" });
  const activeNode = doc.activeElement;
  keydown(doc, view, "KeyK", { metaKey: true, key: "k" });
  const paletteInput = doc.getElementById("palette-input");
  paletteInput.value = "edit keyboard shortcuts";
  fire(paletteInput, "input");
  const text = allText(doc.getElementById("palette-listbox"));
  assert.match(text, /Edit keyboard shortcuts/);
  keydown(doc, paletteInput, "Enter", { key: "Enter" });
  assert.ok(dialog(doc));
  assert.equal(doc.activeElement.id, "keymap-search");
  assert.equal(doc.getElementById("palette-layer").hidden, true);
  assert.notEqual(doc.getElementById("view").getAttribute("inert"), null);
  assert.equal(doc.getElementById("modal-root").getAttribute("inert"), null);
  keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
  assert.equal(dialog(doc), null);
  assert.equal(doc.getElementById("view").getAttribute("inert"), null);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  keydown(doc, view, "Slash", { shiftKey: true, key: "?" });
  assert.equal(doc.getElementById("help-layer").hidden, false);
  assert.equal(doc.activeElement, doc.getElementById("help-search"));
  const remapButton = allElements(doc.getElementById("help-content"), (node) => node.id === "help-remap-open")[0];
  assert.ok(remapButton);
  await click(remapButton);
  assert.ok(dialog(doc));
  assert.equal(doc.activeElement.id, "keymap-search");
  assert.equal(doc.getElementById("help-layer").getAttribute("inert"), "");
  assert.notEqual(doc.getElementById("view").getAttribute("inert"), null);

  const targetSearch = doc.getElementById("keymap-search");
  keydown(doc, targetSearch, "Escape", { key: "Escape" });
  assert.equal(dialog(doc), null);
  assert.equal(doc.getElementById("help-layer").hidden, false);
  assert.equal(doc.getElementById("help-layer").getAttribute("inert"), null);
  assert.equal(doc.activeElement, remapButton);
  assert.notEqual(doc.getElementById("view").getAttribute("inert"), null);

  keydown(doc, doc.getElementById("help-search"), "Escape", { key: "Escape" });
  assert.equal(doc.getElementById("help-layer").hidden, true);
  assert.equal(doc.getElementById("view").getAttribute("inert"), null);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("node"));
  assert.notEqual(doc.activeElement, doc.body);
  assert.equal(doc.activeElement, activeNode, "keyed row DOM and focus are preserved across overlays");
});

test("app command search opens a binding editor, confirms shadows with a focus-trapped keyboard dialog and resolves conflicts", async () => {
  const { doc, app } = await setup();
  const editor = await openKeymapEditor(doc, app);
  const search = doc.getElementById("keymap-search");
  search.value = "complete task";
  fire(search, "input");
  assert.match(allText(dialog(doc)), /Complete task/);
  const down = press(search, "ArrowDown", { key: "ArrowDown" });
  assert.equal(down.defaultPrevented, true);
  const enter = press(search, "Enter", { key: "Enter" });
  assert.equal(enter.defaultPrevented, true);
  assert.ok(byClass(doc.getElementById("modal-root"), "exp-keymap-dialog").length > 0);
  assert.equal(doc.activeElement.id, "keymap-binding-chord");

  const chord = doc.getElementById("keymap-binding-chord");
  chord.value = "Mod+K";
  fire(chord, "input");
  const scope = doc.getElementById("keymap-binding-scope");
  scope.value = "task";
  fire(scope, "change");
  await click(doc.getElementById("keymap-binding-save"));
  assert.ok(dialog(doc));
  assert.match(allText(doc.getElementById("modal-root")), /Shadow existing shortcut/);
  assert.equal(doc.activeElement.id, "keymap-confirm-cancel");
  assert.equal(doc.getElementById("view").getAttribute("inert"), "");

  const cancel = doc.getElementById("keymap-confirm-cancel");
  const accept = doc.getElementById("keymap-confirm-accept");
  cancel.focus();
  let tab = keydown(doc, cancel, "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement.id, "keymap-confirm-accept");
  tab = keydown(doc, accept, "Tab", { key: "Tab", shiftKey: true });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement.id, "keymap-confirm-cancel");
  keydown(doc, cancel, "Escape", { key: "Escape" });
  assert.equal(doc.getElementById("keymap-binding-save").id, "keymap-binding-save");
  assert.equal(doc.activeElement.id, "keymap-binding-save");
  assert.equal(doc.getElementById("modal-root").children.length > 0, true);

  await click(doc.getElementById("keymap-binding-save"));
  assert.equal(doc.activeElement.id, "keymap-confirm-cancel");
  await click(doc.getElementById("keymap-confirm-accept"));
  assert.equal(doc.getElementById("keymap-search").id, "keymap-search");
  assert.equal(doc.activeElement.id, "keymap-search");
  assert.match(allText(doc.getElementById("modal-root")), /Session changes are not saved to this device yet/);
  const conflictRow = byClass(doc.getElementById("modal-root"), "exp-keymap-conflict")[0];
  assert.ok(conflictRow);
  assert.match(allText(conflictRow), /Complete task/);
  assert.match(allText(conflictRow), /shadows Open command palette/);
  assert.equal(byClass(doc.getElementById("modal-root"), "exp-keymap-conflict").length, 1);

  const resolutionButtons = allElements(conflictRow, (node) => node.tagName === "BUTTON");
  const remove = resolutionButtons.find((button) => /Remove .*Complete task/.test(button.textContent));
  assert.ok(remove);
  await click(remove);
  assert.equal(byClass(doc.getElementById("modal-root"), "exp-keymap-conflict").length, 0);
  assert.match(allText(doc.getElementById("modal-root")), /No binding conflicts/);
  assert.ok(app.keymap.bindingsForCommand("node.complete").some((binding) => binding.chord === "x"));
  assert.equal(
    app.keymap.bindingsForCommand("node.complete").some((binding) => binding.chord === "Mod+K"),
    false
  );

  const context = doc.getElementById("keymap-context");
  context.value = "task";
  fire(context, "change");
  assert.equal(doc.activeElement.id, "keymap-context");
  assert.match(doc.getElementById("announcer").textContent, /Task detail & Peek shortcuts/);
  assert.match(allText(doc.getElementById("modal-root")), /Task detail & Peek/);
});

test("app import/export dialogs validate with preview, apply to session only, save device-locally, revert and reset", async () => {
  const { doc, app, storage, downloads } = await setup();
  await openKeymapEditor(doc, app);
  assert.match(allText(doc.getElementById("keymap-status")), /Using default shortcuts/);

  await click(doc.getElementById("keymap-import"));
  assert.equal(doc.activeElement.id, "keymap-import-text");
  await click(doc.getElementById("keymap-import-preview"));
  assert.match(allText(byClass(doc.getElementById("modal-root"), "exp-keymap-dialog")[0]), /Paste keymap JSON/);

  const textArea = doc.getElementById("keymap-import-text");
  textArea.value = "{broken";
  fire(textArea, "input");
  await click(doc.getElementById("keymap-import-preview"));
  assert.match(allText(doc.getElementById("modal-root")), /Invalid JSON/);
  assert.equal(doc.activeElement.id, "keymap-import-text");

  const registry = Commands.createRegistry();
  const base = Keys.createKeymap({ registry, platform: "mac" });
  const docValue = base.exportDocument();
  docValue.singleKeyNavigation = true;
  docValue.custom = [
    { commandId: "task.moveGoal", chord: "Mod+Shift+G", scope: "global" },
    { commandId: "task.moveArea", chord: "Mod+W", scope: "global" },
  ];
  textArea.value = JSON.stringify(docValue);
  fire(textArea, "input");
  await click(doc.getElementById("keymap-import-preview"));
  assert.match(allText(doc.getElementById("modal-root")), /Import preview/);
  assert.match(allText(doc.getElementById("modal-root")), /Custom bindings: 2/);
  assert.match(allText(doc.getElementById("modal-root")), /Reserved by the browser/);
  assert.match(allText(doc.getElementById("modal-root")), /Saved as non-functional/);
  assert.equal(doc.activeElement.getAttribute("data-focus-key"), "keymap-heading");
  const previewCancel = doc.getElementById("keymap-preview-cancel");
  const previewApply = doc.getElementById("keymap-import-apply");
  previewCancel.focus();
  const tab = keydown(doc, previewCancel, "Tab", { key: "Tab" });
  assert.equal(tab.defaultPrevented, true);
  assert.equal(doc.activeElement.id, "keymap-import-apply");
  await click(previewCancel);
  assert.equal(doc.activeElement.id, "keymap-import-preview");
  await click(doc.getElementById("keymap-import-preview"));
  await click(doc.getElementById("keymap-import-apply"));
  assert.equal(doc.activeElement.id, "keymap-search");
  assert.match(allText(doc.getElementById("modal-root")), /Imported 2 custom bindings into this session/);
  assert.equal(
    app.keymap.bindingsForCommand("task.moveArea").some((binding) => binding.chord === "Mod+W" && !binding.functional),
    true
  );
  assert.equal(storage.getItem("exponential.web.keymap.TestVault"), null);

  await click(doc.getElementById("keymap-export"));
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].filename, "exponential-keymap.json");
  const exported = JSON.parse(downloads[0].text);
  assert.equal(exported.custom.length, 2);

  await click(doc.getElementById("keymap-save"));
  assert.match(allText(doc.getElementById("keymap-status")), /Saved keyboard shortcuts on this device/);
  const stored = JSON.parse(storage.getItem("exponential.web.keymap.TestVault"));
  assert.equal(stored.schema, "exponential.web.keymap");
  assert.equal(stored.document.custom.length, 2);

  await click(doc.getElementById("keymap-import"));
  const textArea2 = doc.getElementById("keymap-import-text");
  textArea2.value = JSON.stringify({ ...docValue, custom: [{ commandId: "task.moveGoal", chord: "Mod+Shift+G", scope: "global" }] });
  fire(textArea2, "input");
  await click(doc.getElementById("keymap-import-preview"));
  await click(doc.getElementById("keymap-import-apply"));
  assert.equal(app.keymap.bindingsForCommand("task.moveArea").some((binding) => binding.chord === "Mod+W"), false);
  await click(doc.getElementById("keymap-revert"));
  assert.match(allText(doc.getElementById("keymap-status")), /Reverted to the shortcut map saved on this device/);
  assert.equal(
    app.keymap.bindingsForCommand("task.moveArea").some((binding) => binding.chord === "Mod+W" && !binding.functional),
    true
  );

  await click(doc.getElementById("keymap-reset-all"));
  assert.match(allText(doc.getElementById("modal-root")), /Reset all keyboard shortcuts/);
  assert.equal(doc.activeElement.id, "keymap-confirm-cancel");
  await click(doc.getElementById("keymap-confirm-cancel"));
  assert.equal(doc.activeElement.id, "keymap-reset-all");
  await click(doc.getElementById("keymap-reset-all"));
  await click(doc.getElementById("keymap-confirm-accept"));
  assert.equal(doc.activeElement.id, "keymap-search");
  assert.match(allText(doc.getElementById("keymap-status")), /Reset all keyboard shortcuts/);
  assert.equal(storage.getItem("exponential.web.keymap.TestVault"), null);
  assert.equal(app.keymap.bindingsForCommand("task.moveArea").some((binding) => binding.chord === "Mod+W"), false);
  assert.equal(app.keymap.isSingleKeyNavigationEnabled(), true);
});

test("app import file picker loads JSON and reports unreadable files", async () => {
  const { doc, app } = await setup();
  await openKeymapEditor(doc, app);
  await click(doc.getElementById("keymap-import"));
  assert.equal(doc.activeElement.id, "keymap-import-text");
  const input = doc.getElementById("keymap-import-file");
  const registry = Commands.createRegistry();
  const base = Keys.createKeymap({ registry, platform: "mac" });
  const documentValue = base.exportDocument();
  documentValue.custom = [
    { commandId: "task.moveGoal", chord: "Mod+Shift+G", scope: "global" },
  ];
  const payload = JSON.stringify(documentValue);
  Object.defineProperty(input, "files", {
    value: [
      {
        name: "shortcuts.json",
        text: () => Promise.resolve(payload),
      },
    ],
    configurable: true,
  });
  fire(input, "change");
  await flush();
  await flush();
  assert.equal(doc.getElementById("keymap-import-text").value, payload);
  assert.match(doc.getElementById("announcer").textContent, /Loaded shortcuts\.json for validation/);
  await click(doc.getElementById("keymap-import-preview"));
  assert.match(allText(doc.getElementById("modal-root")), /Custom bindings: 1/);
  await click(doc.getElementById("keymap-import-apply"));
  assert.equal(
    app.keymap
      .bindingsForCommand("task.moveGoal")
      .some((binding) => binding.chord === "Mod+Shift+G"),
    true
  );

  await click(doc.getElementById("keymap-import"));
  const badInput = doc.getElementById("keymap-import-file");
  Object.defineProperty(badInput, "files", {
    value: [
      {
        name: "bad.json",
        text: () => Promise.reject(new Error("read failed")),
      },
    ],
    configurable: true,
  });
  fire(badInput, "change");
  await flush();
  await flush();
  assert.match(allText(doc.getElementById("modal-root")), /Could not read bad\.json\./);
  assert.equal(doc.getElementById("keymap-import-file").id, "keymap-import-file");
});

test("app preferences survive reload in vault-keyed storage and migrate legacy preferences", async () => {
  const storage = memoryStorage();
  const first = await setup({ storage });
  await openKeymapEditor(first.doc, first.app);
  const search = first.doc.getElementById("keymap-search");
  search.value = "move to goal";
  fire(search, "input");
  const enter = press(search, "Enter", { key: "Enter" });
  const chord = first.doc.getElementById("keymap-binding-chord");
  chord.value = "Mod+Shift+G";
  fire(chord, "input");
  await click(first.doc.getElementById("keymap-binding-save"));
  assert.match(allText(first.doc.getElementById("modal-root")), /Session changes are not saved/);
  await click(first.doc.getElementById("keymap-save"));
  await click(first.doc.getElementById("keymap-dialog-close"));
  assert.equal(byClass(first.doc.getElementById("modal-root"), "exp-keymap-dialog").length, 0);

  const second = await setup({ storage });
  assert.ok(
    second.app.keymap
      .bindingsForCommand("task.moveGoal")
      .some((binding) => binding.chord === "Mod+Shift+G")
  );
  assert.equal(second.app.state.keymapPrefs.loaded, true);
  assert.equal(second.app.state.keymapPrefs.persisted, true);

  const legacy = memoryStorage();
  legacy.setItem(
    "exponential.web.preferences.TestVault",
    JSON.stringify({ theme: "light", singleKeyNavigation: false })
  );
  const migrated = await setup({ storage: legacy });
  assert.equal(migrated.app.keymap.isSingleKeyNavigationEnabled(), false);
  assert.equal(migrated.app.state.keymapPrefs.migrated, true);
  assert.equal(migrated.app.state.keymapPrefs.migratedFrom, "legacy-preferences");
  assert.ok(legacy.getItem("exponential.web.keymap.TestVault"));
  assert.equal(JSON.parse(legacy.getItem("exponential.web.preferences.TestVault")).singleKeyNavigation, undefined);
});

test("dialog text inputs and IME composition never trigger shortcuts or remap commands", async () => {
  const { doc, app } = await setup();
  await openKeymapEditor(doc, app);
  const search = doc.getElementById("keymap-search");
  search.focus();
  const logBefore = app.state.commandLog.length;
  for (const [code, extras] of [
    ["KeyJ", { key: "j" }],
    ["KeyE", { key: "e" }],
    ["KeyC", { key: "c" }],
    ["KeyX", { key: "x" }],
    ["KeyK", { metaKey: true, key: "k" }],
  ]) {
    const event = keydown(doc, search, code, extras);
    assert.equal(event.defaultPrevented, false, code);
  }
  assert.equal(app.state.commandLog.length, logBefore);
  assert.ok(dialog(doc));

  fire(doc, "compositionstart");
  for (const [code, extras] of [
    ["Enter", { key: "Enter", isComposing: true }],
    ["ArrowDown", { key: "ArrowDown", isComposing: true }],
    ["ArrowUp", { key: "ArrowUp", isComposing: true }],
    ["Escape", { key: "Escape", isComposing: true }],
    ["KeyJ", { key: "j", isComposing: true }],
    ["KeyK", { key: "k", metaKey: true, isComposing: true }],
    ["ArrowDown", { key: "ArrowDown" }],
    ["Enter", { key: "Enter" }],
    ["KeyJ", { key: "j", keyCode: 229 }],
  ]) {
    const event = keydown(doc, search, code, extras);
    assert.equal(event.defaultPrevented, false, `${code}:${extras.key}`);
  }
  assert.ok(dialog(doc));
  assert.equal(doc.getElementById("keymap-binding-chord"), null);
  assert.equal(doc.activeElement, search);
  assert.equal(doc.getElementById("keymap-search"), search);
  fire(doc, "compositionend");
  assert.equal(app.state.commandLog.length, logBefore);
  assert.ok(dialog(doc));
  assert.equal(doc.activeElement, search);

  for (const [code, extras] of [
    ["Enter", { key: "Enter", keyCode: 229 }],
    ["ArrowDown", { key: "ArrowDown", keyCode: 229 }],
    ["Enter", { key: "Process" }],
  ]) {
    const event = keydown(doc, search, code, extras);
    assert.equal(event.defaultPrevented, false, `${code}:composed`);
  }
  assert.equal(doc.getElementById("keymap-binding-chord"), null);
  assert.equal(doc.activeElement, search);

  const activeBeforeModifiers = search.getAttribute("aria-activedescendant");
  for (const [code, extras] of [
    ["ArrowDown", { key: "ArrowDown", metaKey: true }],
    ["ArrowDown", { key: "ArrowDown", ctrlKey: true }],
    ["ArrowDown", { key: "ArrowDown", shiftKey: true }],
    ["ArrowDown", { key: "ArrowDown", altKey: true }],
    ["Enter", { key: "Enter", metaKey: true }],
    ["Enter", { key: "Enter", ctrlKey: true }],
    ["Enter", { key: "Enter", shiftKey: true }],
  ]) {
    const event = keydown(doc, search, code, extras);
    assert.equal(event.defaultPrevented, false, `${code} with modifiers`);
    assert.equal(search.getAttribute("aria-activedescendant"), activeBeforeModifiers);
    assert.equal(doc.getElementById("keymap-binding-chord"), null);
  }

  const dead = keydown(doc, search, "Backquote", { key: "Dead" });
  assert.equal(dead.defaultPrevented, false);
  const deadArrow = keydown(doc, search, "ArrowDown", { key: "ArrowDown" });
  assert.equal(deadArrow.defaultPrevented, false);
  assert.equal(search.getAttribute("aria-activedescendant"), activeBeforeModifiers);
  keydown(doc, search, "Backquote", { key: "Dead" });
  const deadEnter = keydown(doc, search, "Enter", { key: "Enter" });
  assert.equal(deadEnter.defaultPrevented, false);
  assert.equal(doc.getElementById("keymap-binding-chord"), null);

  const altGraphDown = keydown(doc, search, "ArrowDown", {
    key: "ArrowDown",
    ctrlKey: true,
    altKey: true,
    modifierAltGraph: true,
  });
  assert.equal(altGraphDown.defaultPrevented, false);
  assert.equal(search.getAttribute("aria-activedescendant"), activeBeforeModifiers);
  const altGraphEnter = keydown(doc, search, "Enter", {
    key: "Enter",
    ctrlKey: true,
    altKey: true,
    modifierAltGraph: true,
  });
  assert.equal(altGraphEnter.defaultPrevented, false);
  assert.equal(doc.getElementById("keymap-binding-chord"), null);

  const composedEnter = keydown(doc, search, "KeyJ", { key: "Enter" });
  assert.equal(composedEnter.defaultPrevented, false);
  assert.equal(doc.getElementById("keymap-binding-chord"), null);
  assert.equal(doc.activeElement, search);

  const arrow = keydown(doc, search, "ArrowDown", { key: "ArrowDown" });
  assert.equal(arrow.defaultPrevented, true);
  assert.equal(doc.getElementById("keymap-binding-chord"), null);
  fire(search, "input");
  const enter = keydown(doc, search, "Enter", { key: "Enter" });
  assert.equal(enter.defaultPrevented, true);
  const chord = doc.getElementById("keymap-binding-chord");
  assert.ok(chord);
  const beforeChord = app.state.commandLog.length;
  chord.focus();
  for (const [code, extras] of [
    ["KeyJ", { key: "j" }],
    ["KeyE", { key: "e" }],
    ["Escape", { key: "Escape", isComposing: true }],
  ]) {
    const event = keydown(doc, chord, code, extras);
    assert.equal(event.defaultPrevented, false, code);
  }
  assert.equal(app.state.commandLog.length, beforeChord);
  assert.ok(dialog(doc));
  const escape = keydown(doc, chord, "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  assert.match(doc.activeElement.id, /^keymap-edit-/);
  assert.ok(doc.getElementById("keymap-search"));
});

test("corrupt saved map blocks overwrite, reports honest status and revert, and clears on reset", async () => {
  const storage = memoryStorage();
  const corruptRaw = JSON.stringify({
    schema: "exponential.web.keymap",
    schemaVersion: 1,
    document: { version: 99, layoutTag: "en-US" },
  });
  storage.setItem("exponential.web.keymap.TestVault", corruptRaw);
  const { doc, app } = await setup({ storage });
  await openKeymapEditor(doc, app);
  let statusText = allText(doc.getElementById("keymap-status"));
  assert.match(statusText, /could not be loaded/);
  assert.match(statusText, /Reset all clears/);
  assert.equal(doc.getElementById("keymap-save").disabled, true);
  assert.notEqual(doc.getElementById("keymap-save").getAttribute("disabled"), null);

  const search = doc.getElementById("keymap-search");
  search.value = "move to goal";
  fire(search, "input");
  keydown(doc, search, "Enter", { key: "Enter" });
  const chord = doc.getElementById("keymap-binding-chord");
  chord.value = "Mod+Shift+G";
  fire(chord, "input");
  await click(doc.getElementById("keymap-binding-save"));
  statusText = allText(doc.getElementById("keymap-status"));
  assert.match(statusText, /could not be loaded/);
  assert.match(statusText, /Session changes are not saved/);
  assert.equal(storage.getItem("exponential.web.keymap.TestVault"), corruptRaw);
  assert.equal(doc.getElementById("keymap-save").disabled, true);
  await click(doc.getElementById("keymap-save"));
  assert.equal(storage.getItem("exponential.web.keymap.TestVault"), corruptRaw);
  assert.match(allText(doc.getElementById("keymap-status")), /could not be loaded/i);

  await click(doc.getElementById("keymap-revert"));
  statusText = allText(doc.getElementById("keymap-status"));
  assert.match(statusText, /could not be read/i);
  assert.match(statusText, /could not be loaded/);
  assert.equal(storage.getItem("exponential.web.keymap.TestVault"), corruptRaw);
  assert.equal(
    app.keymap.bindingsForCommand("task.moveGoal").some((binding) => binding.chord === "Mod+Shift+G"),
    false
  );

  await click(doc.getElementById("keymap-reset-all"));
  await click(doc.getElementById("keymap-confirm-accept"));
  assert.equal(storage.getItem("exponential.web.keymap.TestVault"), null);
  statusText = allText(doc.getElementById("keymap-status"));
  assert.match(statusText, /Reset all keyboard shortcuts/);
  assert.equal(doc.getElementById("keymap-save").disabled, false);
});

test("per-command reset handles partially unmapped two-binding commands in the list and binding editor", async () => {
  const { doc, app } = await setup();
  await openKeymapEditor(doc, app);
  const search = doc.getElementById("keymap-search");
  search.value = "open settings";
  fire(search, "input");
  keydown(doc, search, "Enter", { key: "Enter" });
  assert.ok(doc.getElementById("keymap-binding-chord"));
  const rows = allElements(
    doc.getElementById("modal-root"),
    (node) => (node.className || "").split(/\s+/).includes("exp-keymap-binding-row")
  );
  assert.equal(rows.length, 2);
  const partialRow = rows.find((row) => /\bg s\b/.test(allText(row)));
  assert.ok(partialRow);
  const remove = allElements(partialRow, (node) => node.tagName === "BUTTON")[0];
  assert.ok(remove);
  await click(remove);
  let bindings = app.keymap.bindingsForCommand("settings.open");
  assert.equal(bindings.some((binding) => binding.chord === "g s"), false);
  assert.equal(bindings.some((binding) => binding.chord === "Mod+,"), true);
  const resetDefaults = doc.getElementById("keymap-binding-reset");
  assert.ok(resetDefaults);
  await click(resetDefaults);
  bindings = app.keymap.bindingsForCommand("settings.open");
  assert.equal(bindings.some((binding) => binding.chord === "g s"), true);
  assert.equal(doc.getElementById("keymap-binding-reset"), null);

  const chord = doc.getElementById("keymap-binding-chord");
  chord.focus();
  keydown(doc, chord, "Escape", { key: "Escape" });
  const rootSearch = doc.getElementById("keymap-search");
  assert.ok(rootSearch);
  assert.equal(app.keymap.unmapChord("g s", { scope: "global" }).ok, true);
  rootSearch.value = "open settings";
  fire(rootSearch, "input");
  const resetButton = allElements(
    doc.getElementById("modal-root"),
    (node) =>
      node.tagName === "BUTTON" &&
      node.getAttribute("aria-label") === "Reset shortcuts for Open settings"
  )[0];
  assert.ok(resetButton);
  await click(resetButton);
  assert.ok(app.keymap.bindingsForCommand("settings.open").some((binding) => binding.chord === "g s"));
});

test("reset reports saved-map removal failures honestly", async () => {
  const storage = memoryStorage();
  storage.setItem(
    "exponential.web.keymap.TestVault",
    JSON.stringify({ schema: "exponential.web.keymap", schemaVersion: 1, document: { version: 1, layoutTag: "en-US" } })
  );
  const throwing = {
    getItem: (key) => storage.getItem(key),
    setItem: (key, value) => storage.setItem(key, value),
    removeItem() {
      throw new Error("locked");
    },
  };
  const { doc, app } = await setup({ storage: throwing });
  await openKeymapEditor(doc, app);
  await click(doc.getElementById("keymap-reset-all"));
  await click(doc.getElementById("keymap-confirm-accept"));
  assert.match(allText(doc.getElementById("keymap-status")), /could not be removed/);
  assert.ok(storage.getItem("exponential.web.keymap.TestVault"));
  const prefs = app.state.keymapPrefs;
  assert.equal(prefs.persisted, true);
  assert.equal(prefs.loaded, true);
  assert.ok(prefs.savedDocument);
  await click(doc.getElementById("keymap-dialog-close"));
  assert.equal(dialog(doc), null);
  const remapButton = allElements(doc.getElementById("help-content"), (node) => node.id === "help-remap-open")[0];
  assert.ok(remapButton);
  await click(remapButton);
  assert.ok(dialog(doc));
  const reopenedStatus = allText(doc.getElementById("keymap-status"));
  assert.match(reopenedStatus, /could not be removed/);
  assert.equal(/Using default shortcuts|Saved on this device/.test(reopenedStatus), false);
  assert.equal(app.state.keymapPrefs.persisted, true);
  assert.ok(app.state.keymapPrefs.savedDocument);

  const registry = Commands.createRegistry();
  const savedMap = Keys.createKeymap({ registry, platform: "mac" });
  savedMap.addBinding("task.moveGoal", "Mod+Shift+G", { scope: "global" });
  const backing = memoryStorage();
  backing.setItem(
    "exponential.web.keymap.TestVault",
    JSON.stringify({
      schema: "exponential.web.keymap",
      schemaVersion: 1,
      document: savedMap.exportDocument(),
    })
  );
  const flaky = {
    failRead: false,
    getItem(key) {
      if (this.failRead) throw new Error("busy");
      return backing.getItem(key);
    },
    setItem: (key, value) => backing.setItem(key, value),
    removeItem: (key) => backing.removeItem(key),
  };
  const revertSetup = await setup({ storage: flaky });
  assert.ok(
    revertSetup.app.keymap
      .bindingsForCommand("task.moveGoal")
      .some((binding) => binding.chord === "Mod+Shift+G")
  );
  await openKeymapEditor(revertSetup.doc, revertSetup.app);
  const search = revertSetup.doc.getElementById("keymap-search");
  search.value = "move to area";
  fire(search, "input");
  keydown(revertSetup.doc, search, "Enter", { key: "Enter" });
  const chord = revertSetup.doc.getElementById("keymap-binding-chord");
  chord.value = "Mod+Shift+A";
  fire(chord, "input");
  await click(revertSetup.doc.getElementById("keymap-binding-save"));
  assert.ok(
    revertSetup.app.keymap
      .bindingsForCommand("task.moveArea")
      .some((binding) => binding.chord === "Mod+Shift+A")
  );
  const revertPrefs = revertSetup.app.state.keymapPrefs;
  assert.equal(revertPrefs.persisted, true);
  assert.equal(revertPrefs.loaded, true);
  const savedSnapshot = revertPrefs.savedDocument;
  assert.ok(savedSnapshot);
  flaky.failRead = true;
  await click(revertSetup.doc.getElementById("keymap-revert"));
  assert.ok(
    revertSetup.app.keymap
      .bindingsForCommand("task.moveArea")
      .some((binding) => binding.chord === "Mod+Shift+A")
  );
  assert.equal(revertPrefs.persisted, true);
  assert.equal(revertPrefs.loaded, true);
  assert.equal(revertPrefs.savedDocument, savedSnapshot);
  assert.ok(revertPrefs.storageWarning);
  assert.match(allText(revertSetup.doc.getElementById("keymap-status")), /Could not read saved shortcuts/);
  await click(revertSetup.doc.getElementById("keymap-dialog-close"));
  assert.equal(dialog(revertSetup.doc), null);
  const revertRemapButton = allElements(
    revertSetup.doc.getElementById("help-content"),
    (node) => node.id === "help-remap-open"
  )[0];
  await click(revertRemapButton);
  assert.ok(dialog(revertSetup.doc));
  const revertReopenedStatus = allText(revertSetup.doc.getElementById("keymap-status"));
  assert.match(revertReopenedStatus, /Could not read saved shortcuts/);
  assert.match(revertReopenedStatus, /saved state were kept/);
  assert.equal(revertPrefs.persisted, true);
  assert.equal(revertPrefs.loaded, true);
  assert.ok(revertPrefs.savedDocument);
  assert.equal(/Using default shortcuts|Saved on this device/.test(revertReopenedStatus), false);
});

function createPagedServer() {
  const state = { calls: [] };
  return {
    state,
    async fetch(url, init) {
      const request = JSON.parse(init.body);
      state.calls.push(request);
      const ok = (result) => ({
        ok: true,
        status: 200,
        async json() {
          return { jsonrpc: "2.0", result, id: 1 };
        },
      });
      switch (request.method) {
        case "system.ping":
          return ok({ status: "ok" });
        case "system.commands":
          return ok({ commands: ["node.edit_title"] });
        case "system.capabilities":
          return ok({
            protocol_version: 1,
            asset_version: "asset-1",
            vault_id: "vault-test-1",
            vault: "TestVault",
            editing: false,
            methods: [
              "system.ping",
              "system.commands",
              "view.query",
              "node.detail",
              "search.query",
            ],
            limits: {},
          });
        case "view.query":
          return ok({
            snapshot_revision: "rev-1",
            today: "2026-12-23",
            label: "List",
            layout: "list",
            nodes: [],
            total: 0,
            has_more: false,
            next_cursor: null,
          });
        default:
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                jsonrpc: "2.0",
                error: { code: -32601, message: "method not found" },
                id: 1,
              };
            },
          };
      }
    },
  };
}

async function setupPaged(path) {
  const doc = createDocument(path);
  const server = createPagedServer();
  const storage = memoryStorage();
  const app = createApp({
    document: doc,
    window: configureWindow(doc, { storage, retryPrefix: "retry" }),
    fetch: server.fetch,
    schedule: () => ({ cancel() {} }),
    now: () => new Date(2026, 11, 23, 12, 0, 0),
    download: () => true,
  });
  doc.getElementById("token").value = "secret-token";
  await click(doc.getElementById("connect"));
  await flush();
  return { doc, app, server, storage };
}

test("settings shortcut button opens the editor and Esc restores focus to settings-keymap-open", async () => {
  const { doc, app } = await setupPaged("/settings");
  const openButton = doc.getElementById("settings-keymap-open");
  assert.ok(openButton);
  openButton.focus();
  await click(openButton);
  assert.ok(dialog(doc));
  assert.equal(doc.activeElement.id, "keymap-search");
  assert.notEqual(doc.getElementById("view").getAttribute("inert"), null);
  keydown(doc, doc.activeElement, "Escape", { key: "Escape" });
  assert.equal(dialog(doc), null);
  assert.equal(doc.getElementById("view").getAttribute("inert"), null);
  assert.equal(doc.activeElement, openButton);
  assert.equal(app.engine.topLayer(), null);
});
