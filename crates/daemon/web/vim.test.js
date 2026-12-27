"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const Commands = require("./commands.js");
const Keys = require("./keys.js");
const Palette = require("./palette.js");
const Help = require("./help.js");

function allCapabilities(overrides = {}) {
  const caps = {};
  for (const name of [
    "palette",
    "commandLine",
    "search",
    "filter",
    "layout",
    "create",
    "createTask",
    "template",
    "settings",
    "editing",
    "help",
    "reload",
    "navigation",
    "selection",
    "layout",
    "visual",
    "workflow",
    "complete",
    "priority",
    "scheduled",
    "deadline",
    "reminders",
    "tags",
    "effort",
    "energy",
    "display",
    "saveView",
    "peek",
    "detail",
    "delete",
    "archive",
    "links",
    "relate",
    "exportCsv",
    "exportMarkdown",
    "move",
    "rank",
    "promote",
    "demote",
    "reorder",
    "fold",
    "bodyEdit",
    "goRoutes",
    "quickOpen",
    "triage",
    "inbox",
    "undo",
    "redo",
  ]) {
    caps[name] = true;
  }
  return { ...caps, ...overrides };
}

function baseContext(overrides = {}) {
  return {
    connected: true,
    stale: false,
    readOnly: false,
    conflict: false,
    capabilities: allCapabilities(),
    layout: "list",
    surface: "list",
    viewId: "view-1",
    ids: ["a", "b", "c", "d", "e"],
    activeId: "a",
    selectedIds: [],
    anchorId: null,
    hasSelectionAnchor: false,
    hasSelection: false,
    selectionCount: 0,
    hasTarget: true,
    targetIds: ["a"],
    hasView: true,
    undoAvailable: true,
    redoAvailable: true,
    viewDirty: false,
    editorActive: false,
    dragging: false,
    filterOpen: false,
    frozenTargets: false,
    ...overrides,
  };
}

function keyEvent(code, extras = {}) {
  return {
    code,
    key: extras.key || "",
    keyCode: extras.keyCode || 0,
    ctrlKey: Boolean(extras.ctrlKey),
    metaKey: Boolean(extras.metaKey),
    altKey: Boolean(extras.altKey),
    shiftKey: Boolean(extras.shiftKey),
    isComposing: Boolean(extras.isComposing),
    defaultPrevented: Boolean(extras.defaultPrevented),
    editable: Boolean(extras.editable),
    nativeControl: Boolean(extras.nativeControl),
    getModifierState: extras.getModifierState,
  };
}

function createHarness(options = {}) {
  const platform = options.platform || "mac";
  const registry = options.registry || Commands.createRegistry();
  const keymap =
    options.keymap || Keys.createKeymap({ registry, platform });
  const sent = [];
  const announcements = [];
  const indicators = [];
  const focusAttempts = [];
  const focusBehavior = options.focusTarget || (() => true);
  const engine = Keys.createKeyEngine({
    registry,
    keymap,
    platform,
    dispatch: (payload) => {
      sent.push(payload);
      return { ok: true };
    },
    announce: (message) => announcements.push(message),
    onIndicatorChange: (label) => indicators.push(label),
    focusTarget: (locator) => {
      focusAttempts.push(locator);
      return focusBehavior(locator);
    },
  });
  engine.setEnv({
    connected: true,
    stale: false,
    readOnly: false,
    capabilities: allCapabilities(),
    hasView: true,
    undoAvailable: true,
    redoAvailable: true,
    ...(options.env || {}),
  });
  engine.setView({
    viewId: "view-1",
    layout: "list",
    surface: "list",
    ids: ["a", "b", "c", "d", "e"],
    activeId: "a",
    selectedIds: [],
    anchorId: null,
    ...(options.view || {}),
  });
  if (typeof options.setup === "function") {
    options.setup({ engine, keymap, registry, sent, announcements, indicators });
  }
  return { engine, keymap, registry, sent, announcements, indicators, focusAttempts };
}

function pressMac(engine, code, extras = {}) {
  return engine.handleKey(
    keyEvent(code, { metaKey: true, ...extras })
  );
}

test("command registry includes all shared domain commands without duplicate ids or bindings", () => {
  const registry = Commands.createRegistry();
  assert.equal(Commands.verifyDomainParity(Commands.SHARED_DOMAIN_COMMANDS).ok, true);
  const sharedSource = fs.readFileSync(
    path.join(__dirname, "../../core/src/command.rs"),
    "utf8"
  );
  const rustNames = Array.from(
    sharedSource.matchAll(/Self::\w+ => "([^"]+)"/g),
    (match) => match[1]
  );
  assert.deepEqual(rustNames, Array.from(Commands.SHARED_DOMAIN_COMMANDS));
  for (const name of rustNames) {
    const command = registry.get(name);
    assert.ok(command, `missing shared command ${name}`);
    assert.equal(command.sharedDomain, true, `${name} must be marked shared`);
  }
  for (const command of registry.commands) {
    if (command.sharedDomain) {
      assert.ok(Commands.SHARED_DOMAIN_COMMANDS.includes(command.id));
    }
    assert.ok(command.bindings.length <= 2, `${command.id} exceeds two bindings`);
  }
  assert.deepEqual(
    [...new Set(registry.commands.map((command) => command.id))].length,
    registry.commands.length
  );
  const keymap = Keys.createKeymap({ registry, platform: "mac" });
  const effective = keymap.effective();
  for (const binding of effective) {
    if (!binding.functional) continue;
    if (binding.fixed) continue;
    if (binding.platforms && ["Ctrl+D", "Ctrl+U"].includes(binding.chord)) continue;
    assert.equal(Commands.reservedConflict(binding.chord, { platform: "mac" }), null, binding.commandId);
  }
  for (let i = 0; i < effective.length; i += 1) {
    for (let j = i + 1; j < effective.length; j += 1) {
      const a = effective[i];
      const b = effective[j];
      if (!a.functional || !b.functional) continue;
      if (!Keys.contextsOverlap(a, b)) continue;
      assert.notEqual(a.chord, b.chord, `${a.commandId} clashes with ${b.commandId}`);
      if (a.scope === b.scope) {
        assert.equal(
          Keys.sequencePrefix(a.tokens, b.tokens) || Keys.sequencePrefix(b.tokens, a.tokens),
          false,
          `${a.commandId} prefix clashes with ${b.commandId}`
        );
      }
    }
  }
});

test("default key map covers global, navigation, views, create, task and help scopes", () => {
  const registry = Commands.createRegistry();
  const keymap = Keys.createKeymap({ registry, platform: "mac" });
  const find = (chord, scope, layout, mode) =>
    keymap
      .findEffective({ scopes: [scope], layout: layout || "list", mode: mode || "normal", platform: "mac" })
      .filter((binding) => binding.chord === chord);
  const commandAt = (chord, scope, options = {}) => {
    const matches = find(chord, scope, options.layout, options.mode);
    assert.ok(matches.length > 0, `missing ${chord} in ${scope}`);
    return matches[0].commandId;
  };
  assert.equal(commandAt("Mod+K", "global"), "palette.open");
  assert.equal(commandAt(":", "global"), "commandLine.open");
  assert.equal(commandAt("/", "global"), "search.open");
  assert.equal(commandAt("Mod+F", "global"), "filter.focus");
  assert.equal(commandAt("Mod+B", "global"), "layout.toggle");
  assert.equal(commandAt("c", "global"), "node.create");
  assert.equal(commandAt("Alt+C", "global"), "composer.fromTemplate");
  assert.equal(commandAt(":", "global"), "commandLine.open");
  assert.equal(commandAt("?", "global"), "help.open");
  assert.equal(commandAt("Mod+Z", "global"), "edit.undo");
  assert.equal(commandAt("Mod+Shift+Z", "global"), "edit.redo");
  assert.equal(commandAt("Mod+Enter", "global"), "editor.commit");
  assert.equal(commandAt("g m", "global"), "view.goMyWork");
  assert.equal(commandAt("g t", "global"), "view.goTriage");
  assert.equal(commandAt("o i", "global"), "quickOpen.tasks");
  assert.equal(commandAt("m p", "global"), "node.set_parent");
  assert.equal(commandAt("Shift+P", "global"), "node.set_parent");
  assert.equal(commandAt("m g", "global"), "task.moveGoal");
  assert.equal(commandAt("m s", "global"), "task.moveMilestone");
  assert.equal(commandAt("m l", "global"), "task.addLink");
  assert.equal(commandAt("m o", "global"), "task.createSiblingBelow");
  assert.equal(commandAt("m Shift+O", "global"), "task.createSiblingAbove");
  assert.equal(commandAt("z a", "view"), "fold.toggle");
  assert.equal(commandAt("< <", "view"), "node.promote_subtree");
  assert.equal(commandAt("> >", "view"), "node.demote_subtree");
  assert.equal(commandAt("Alt+Shift+J", "view"), "node.reorder_subtree");
  assert.equal(commandAt("Alt+Shift+K", "view"), "node.reorder_subtree");
  assert.equal(commandAt("j", "view"), "motion.next");
  assert.equal(commandAt("ArrowDown", "view"), "motion.next");
  assert.equal(commandAt("g g", "view"), "motion.first");
  assert.equal(commandAt("Shift+G", "view"), "motion.last");
  assert.equal(commandAt("Shift+D", "view"), "node.set_deadline");
  assert.equal(commandAt("Shift+S", "view"), "node.schedule");
  assert.equal(commandAt("Shift+E", "view"), "node.set_effort");
  assert.equal(commandAt("Space", "view"), "peek.toggle");
  assert.equal(commandAt("Enter", "view"), "detail.open");
  assert.equal(commandAt("x", "view"), "selection.toggle");
  assert.equal(commandAt("x", "task"), "node.complete");
  assert.equal(commandAt("h", "view"), "motion.left");
  assert.equal(commandAt("h", "task"), "task.reminder");
  assert.equal(commandAt("s", "view"), "node.set_workflow_state");
  assert.equal(commandAt("s", "triage"), "triage.schedule");
  assert.equal(commandAt("1", "triage"), "triage.accept");
  assert.equal(commandAt("2", "triage"), "triage.cancel");
  assert.equal(commandAt("3", "triage"), "task.markDuplicate");
  assert.equal(commandAt("a", "triage"), "node.archive");
  assert.equal(commandAt("Backspace", "global"), "node.delete");
  assert.equal(commandAt("d d", "global"), "node.delete");
  assert.equal(commandAt("Shift+J", "view", { mode: "normal" }), "node.set_rank");
  assert.equal(commandAt("Shift+J", "view", { mode: "visual" }), "selection.extendNext");
  assert.equal(commandAt("Shift+H", "view", { layout: "list" }), "motion.top");
  assert.equal(commandAt("Shift+H", "view", { layout: "board" }), "node.reorderColumnLeft");
  for (const forbidden of ["Mod+W", "Mod+T", "Mod+N", "Mod+L", "Mod+R", "Ctrl+R", "Mod+P", "Mod+S"]) {
    assert.equal(
      keymap.effective().some((binding) => binding.chord === forbidden), 
      false,
      `default map must not bind ${forbidden}`
    );
  }
});

test("normal, visual and pending indicators drive commands with counts and sequences", () => {
  const harness = createHarness();
  const { engine, sent, indicators } = harness;
  assert.equal(engine.getIndicator(), "NORMAL");

  const unmatched = engine.handleKey(keyEvent("KeyQ"));
  assert.equal(unmatched.matched, false);
  assert.equal(unmatched.prevented, false);
  assert.equal(sent.length, 0);

  const next = engine.handleKey(keyEvent("KeyJ"));
  assert.equal(next.commandId, "motion.next");
  assert.equal(next.dispatched, true);
  assert.equal(next.count, 1);
  assert.equal(sent[0].commandId, "motion.next");
  assert.equal(sent[0].source, "key");
  assert.equal(sent[0].target.kind, "view");
  assert.equal(sent[0].target.viewId, "view-1");
  assert.equal(sent[0].target.layout, "list");

  const countStart = engine.handleKey(keyEvent("Digit5"));
  assert.equal(countStart.dispatched, undefined);
  assert.equal(countStart.prevented, true);
  assert.equal(countStart.pendingKind, "count");
  assert.equal(engine.getIndicator(), "NORMAL 5");
  assert.equal(sent.length, 1);
  const counted = engine.handleKey(keyEvent("KeyJ"));
  assert.equal(counted.commandId, "motion.next");
  assert.equal(counted.count, 5);
  assert.equal(sent[1].requestedCount, 5);
  assert.equal(sent[1].count, 5);
  assert.equal(engine.getIndicator(), "NORMAL");

  engine.handleKey(keyEvent("Digit3"));
  const prefix = engine.handleKey(keyEvent("KeyG"));
  assert.equal(prefix.pendingKind, "sequence");
  assert.equal(engine.getIndicator(), "NORMAL 3 g…");
  const completed = engine.handleKey(keyEvent("KeyG"));
  assert.equal(completed.commandId, "motion.first");
  assert.equal(completed.sequence[0], "g");
  assert.equal(completed.sequence[1], "g");
  assert.equal(completed.count, 3);
  assert.equal(sent[2].requestedCount, 3);

  const goStart = engine.handleKey(keyEvent("KeyG"));
  assert.equal(goStart.pendingKind, "sequence");
  assert.equal(engine.getIndicator(), "NORMAL g…");
  const goTriage = engine.handleKey(keyEvent("KeyT"));
  assert.equal(goTriage.commandId, "view.goTriage");
  assert.equal(sent[3].target.kind, "app");
  assert.equal(engine.getIndicator(), "NORMAL");

  engine.handleKey(keyEvent("KeyG"));
  const invalidContinuation = engine.handleKey(keyEvent("KeyQ"));
  assert.equal(invalidContinuation.cancelledSequence, true);
  assert.equal(invalidContinuation.prevented, true);
  assert.equal(sent.length, 4);
  assert.equal(engine.getIndicator(), "NORMAL");

  const oStart = engine.handleKey(keyEvent("KeyO"));
  assert.equal(oStart.pendingKind, "sequence");
  const quickOpen = engine.handleKey(keyEvent("KeyI"));
  assert.equal(quickOpen.commandId, "quickOpen.tasks");
  assert.equal(sent.length, 5);

  const mStart = engine.handleKey(keyEvent("KeyM"));
  assert.equal(mStart.pendingKind, "sequence");
  const mil = engine.handleKey(keyEvent("KeyS"));
  assert.equal(mil.commandId, "task.moveMilestone");
  assert.equal(sent[5].target.ids[0], "a");

  engine.handleKey(keyEvent("KeyM"));
  const escPending = engine.handleKey(keyEvent("Escape"));
  assert.equal(escPending.action, "clear-pending");
  assert.equal(escPending.prevented, true);
  assert.equal(sent.length, 6);
  assert.equal(engine.getIndicator(), "NORMAL");

  engine.handleKey(keyEvent("KeyZ"));
  const fold = engine.handleKey(keyEvent("KeyA"));
  assert.equal(fold.commandId, "fold.toggle");
  assert.equal(sent.length, 7);

  engine.handleKey(keyEvent("KeyD"));
  const deleteSecond = engine.handleKey(keyEvent("KeyD"));
  assert.equal(deleteSecond.commandId, "node.delete");
  assert.equal(sent[7].target.ids[0], "a");
  assert.equal(sent[7].target.mode, "single");

  for (const char of ["Digit9", "Digit9", "Digit9"]) engine.handleKey(keyEvent(char));
  assert.equal(engine.getIndicator(), "NORMAL 99");
  engine.handleKey(keyEvent("Escape"));
  assert.equal(engine.getIndicator(), "NORMAL");

  engine.handleKey(keyEvent("Digit5"));
  const zero = engine.handleKey(keyEvent("Digit0"));
  assert.equal(zero.cleared, "count");
  assert.equal(zero.prevented, false);
  assert.equal(engine.getIndicator(), "NORMAL");
  const afterZero = engine.handleKey(keyEvent("KeyJ"));
  assert.equal(afterZero.count, 1);
  assert.equal(sent[sent.length - 1].requestedCount, 0);
  assert.ok(indicators.includes("NORMAL 5"));
  assert.ok(indicators.includes("VISUAL") === false);
});

test("counts ignore non-count commands, clear on modifiers and clamp in the view model", () => {
  const harness = createHarness();
  const { engine, sent, announcements } = harness;
  engine.handleKey(keyEvent("Digit3"));
  const edit = engine.handleKey(keyEvent("KeyE"));
  assert.equal(edit.commandId, "node.edit_title");
  assert.equal(edit.count, 1);
  assert.equal(sent[0].count, 1);
  assert.equal(sent[0].requestedCount, 3);
  assert.equal(sent[0].target.ids[0], "a");

  engine.handleKey(keyEvent("Digit4"));
  const undo = pressMac(engine, "KeyZ");
  assert.equal(undo.commandId, "edit.undo");
  assert.equal(undo.count, 1);
  assert.equal(undo.requestedCount, 0);
  assert.equal(engine.getIndicator(), "NORMAL");

  const toggle = engine.handleKey(keyEvent("Digit3"));
  assert.equal(toggle.pendingKind, "count");
  const x = engine.handleKey(keyEvent("KeyX"));
  assert.equal(x.commandId, "selection.toggle");
  assert.equal(x.count, 3);
  assert.equal(sent[sent.length - 1].target.ids[0], "a");

  engine.setEnv({ stale: true });
  const staleEdit = engine.handleKey(keyEvent("KeyC"));
  assert.equal(staleEdit.disabled, true);
  assert.equal(staleEdit.dispatched, false);
  assert.match(staleEdit.reason, /stale/);
  assert.equal(announcements[announcements.length - 1], staleEdit.reason);
  engine.setEnv({ stale: false });
  assert.equal(engine.getIndicator(), "NORMAL");
});

test("context stack switches Triage, task, view and overlay scopes and announces disabled reasons", () => {
  const harness = createHarness();
  const { engine, sent, announcements } = harness;
  engine.setView({
    viewId: "triage",
    layout: "list",
    surface: "triage",
    ids: ["t1", "t2"],
    activeId: "t1",
    targetKind: "triage",
  });
  const triage1 = engine.handleKey(keyEvent("Digit1"));
  assert.equal(triage1.commandId, "triage.accept");
  assert.equal(triage1.count, 1);
  const triage2 = engine.handleKey(keyEvent("Digit2"));
  assert.equal(triage2.commandId, "triage.cancel");
  const triage3 = engine.handleKey(keyEvent("Digit3"));
  assert.equal(triage3.commandId, "task.markDuplicate");
  const triageS = engine.handleKey(keyEvent("KeyS"));
  assert.equal(triageS.commandId, "triage.schedule");
  const triageH = engine.handleKey(keyEvent("KeyH"));
  assert.equal(triageH.commandId, "triage.snooze");
  const triageA = engine.handleKey(keyEvent("KeyA"));
  assert.equal(triageA.commandId, "node.archive");
  const triageX = engine.handleKey(keyEvent("KeyX"));
  assert.equal(triageX.commandId, "selection.toggle");

  engine.setView({
    viewId: "detail",
    layout: "detail",
    surface: "detail",
    ids: ["a", "b"],
    activeId: "a",
    targetKind: null,
  });
  const detailX = engine.handleKey(keyEvent("KeyX"));
  assert.equal(detailX.commandId, "node.complete");
  const detailH = engine.handleKey(keyEvent("KeyH"));
  assert.equal(detailH.commandId, "task.reminder");
  const detailEnter = engine.handleKey(keyEvent("Enter"));
  assert.equal(detailEnter.commandId, "detail.open");
  const detailJ = engine.handleKey(keyEvent("KeyJ"));
  assert.equal(detailJ.matched, false);
  assert.equal(detailJ.prevented, false);

  engine.setEnv({ readOnly: true });
  const readOnlyCreate = engine.handleKey(keyEvent("KeyC"));
  assert.equal(readOnlyCreate.disabled, true);
  assert.equal(readOnlyCreate.prevented, true);
  assert.equal(readOnlyCreate.reason, "Vault is read-only.");
  assert.equal(announcements[announcements.length - 1], "Vault is read-only.");
  engine.setEnv({ readOnly: false });

  engine.setEnv({ stale: true });
  const staleDelete = engine.handleKey(keyEvent("Backspace"));
  assert.equal(staleDelete.disabled, true);
  assert.match(staleDelete.reason, /reload/i);
  engine.setEnv({ stale: false });

  engine.setEnv({ connected: false });
  const offlineUndo = pressMac(engine, "KeyZ");
  assert.equal(offlineUndo.disabled, true);
  assert.match(offlineUndo.reason, /Not connected/);
  engine.setEnv({ connected: true });

  engine.setEnv({ undoAvailable: false, redoAvailable: false });
  const noUndo = pressMac(engine, "KeyZ");
  assert.equal(noUndo.disabled, true);
  assert.equal(noUndo.reason, "Nothing to undo.");
  const noRedo = pressMac(engine, "KeyZ", { shiftKey: true });
  assert.equal(noRedo.commandId, "edit.redo");
  assert.equal(noRedo.disabled, true);
  assert.equal(noRedo.reason, "Nothing to redo.");

  const schemaCycleStart = engine.handleKey(keyEvent("KeyM"));
  assert.equal(schemaCycleStart.pendingKind, "sequence");
  const cycle = engine.handleKey(keyEvent("KeyC"));
  assert.equal(cycle.commandId, "task.moveCycle");
  assert.equal(cycle.disabled, true);
  assert.match(cycle.reason, /schema/);
  const before = sent.length;
  engine.setView({
    viewId: "empty",
    layout: "list",
    surface: "list",
    ids: [],
    activeId: null,
    selectedIds: [],
    anchorId: null,
  });
  engine.setEnv({ capabilities: allCapabilities({ workflow: false }) });
  engine.setView({ ids: ["c1"], activeId: "c1" });
  const noTarget = engine.handleKey(keyEvent("KeyS"));
  assert.equal(noTarget.disabled, true);
  assert.equal(noTarget.dispatched, false);
  assert.equal(sent.length, before);
});

test("single-key navigation toggle, native control suspension and schema/capability reasons", () => {
  const harness = createHarness();
  const { engine, keymap, sent, announcements } = harness;
  keymap.setSingleKeyNavigation(false);
  const j = engine.handleKey(keyEvent("KeyJ"));
  assert.equal(j.matched, false);
  assert.equal(j.prevented, false);
  assert.equal(j.disabledByPreference, "single-key-navigation-off");
  const c = engine.handleKey(keyEvent("KeyC"));
  assert.equal(c.matched, false);
  assert.equal(c.prevented, false);
  const g = engine.handleKey(keyEvent("KeyG"));
  assert.equal(g.matched, false);
  const colon = engine.handleKey(keyEvent("Semicolon", { shiftKey: true }));
  assert.equal(colon.commandId, "commandLine.open");
  const palette = pressMac(engine, "KeyK");
  assert.equal(palette.commandId, "palette.open");
  const undo = pressMac(engine, "KeyZ");
  assert.equal(undo.commandId, "edit.undo");
  assert.equal(sent.length, 3);

  keymap.setSingleKeyNavigation(true);
  const buttonSpace = engine.handleKey(keyEvent("Space", { nativeControl: true }));
  assert.equal(buttonSpace.matched, false);
  assert.equal(buttonSpace.prevented, false);
  assert.equal(buttonSpace.nativeControl, true);
  const buttonEnter = engine.handleKey(keyEvent("Enter", { nativeControl: true }));
  assert.equal(buttonEnter.prevented, false);
  const buttonJ = engine.handleKey(keyEvent("KeyJ", { nativeControl: true }));
  assert.equal(buttonJ.prevented, false);
  const buttonPalette = pressMac(engine, "KeyK", { nativeControl: true });
  assert.equal(buttonPalette.commandId, "palette.open");

  engine.openLayer({ kind: "modal", scope: "modal", returnTarget: { surface: "view", viewId: "view-1", itemId: "a" }, data: {} });
  const modalEsc = engine.handleKey(keyEvent("Escape", { nativeControl: true }));
  assert.equal(modalEsc.commandId, "modal.cancel");
  assert.equal(engine.getLayers().length, 0);

  engine.setEnv({ capabilities: allCapabilities({ priority: false }) });
  const priority = engine.handleKey(keyEvent("KeyP"));
  assert.equal(priority.disabled, true);
  assert.equal(priority.prevented, true);
  assert.match(priority.reason, /not available/);
  assert.equal(announcements[announcements.length - 1], priority.reason);
});

test("visual mode, range extension, selection clear and Shift+J/K context differences", () => {
  const harness = createHarness();
  const { engine, sent, announcements } = harness;
  const visual = engine.handleKey(keyEvent("KeyV"));
  assert.equal(visual.dispatched, true);
  assert.equal(visual.commandId, "selection.visual");
  assert.equal(engine.getMode(), "normal");
  engine.setMode("visual");
  assert.equal(engine.getIndicator(), "VISUAL");
  engine.setSelection(["a", "b"], "a");
  const extendDown = engine.handleKey(keyEvent("KeyJ", { shiftKey: true }));
  assert.equal(extendDown.commandId, "selection.extendNext");
  const extendUp = engine.handleKey(keyEvent("KeyK", { shiftKey: true }));
  assert.equal(extendUp.commandId, "selection.extendPrevious");
  engine.setMode("normal");
  const rankDown = engine.handleKey(keyEvent("KeyJ", { shiftKey: true }));
  assert.equal(rankDown.commandId, "node.set_rank");
  assert.equal(sent[sent.length - 1].args.direction, "down");
  const rankUp = engine.handleKey(keyEvent("KeyK", { shiftKey: true }));
  assert.equal(rankUp.commandId, "node.set_rank");
  assert.equal(sent[sent.length - 1].args.direction, "up");
  const result = engine.handleKey(keyEvent("KeyV"));
  assert.equal(result.commandId, "selection.visual");
  engine.setMode("visual");
  engine.setSelection(["a", "b"], "a");
  const escaped = engine.handleKey(keyEvent("Escape"));
  assert.equal(escaped.action, "cancel-visual");
  assert.equal(escaped.commandId, "selection.clear");
  assert.equal(engine.getMode(), "normal");
  assert.equal(engine.getContext().hasSelection, false);
  assert.equal(announcements[announcements.length - 1], "Visual selection cancelled.");
});

test("remapping enforces duplicates, prefixes, fixed keys, reserved chords, shadow confirmation and resets", () => {
  const registry = Commands.createRegistry();
  const keymap = Keys.createKeymap({ registry, platform: "mac" });

  const added = keymap.addBinding("task.moveGoal", "Mod+Shift+G", { scope: "global" });
  assert.equal(added.ok, true);
  assert.equal(added.functional, true);
  assert.equal(keymap.bindingsForCommand("task.moveGoal").length, 2);

  const duplicate = keymap.addBinding("task.moveArea", "Mod+Shift+G", { scope: "global" });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.errors[0].code, "duplicate");

  const prefixSingle = keymap.addBinding("task.moveArea", "g", { scope: "global" });
  assert.equal(prefixSingle.ok, false);
  assert.ok(prefixSingle.errors.some((error) => error.code === "prefix-conflict"));

  const prefixLong = keymap.addBinding("task.addLink", "g i x", { scope: "global" });
  assert.equal(prefixLong.ok, false);
  assert.ok(prefixLong.errors.some((error) => error.code === "prefix-conflict"));

  const tooMany = keymap.addBinding("motion.next", "Mod+J", { scope: "view" });
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.errors[0].code, "too-many-bindings");

  const fixed = keymap.addBinding("palette.accept", "Mod+Q", { scope: "palette" });
  assert.equal(fixed.ok, false);
  assert.equal(fixed.errors[0].code, "fixed-binding");

  const reserved = keymap.addBinding("task.moveArea", "Mod+W", { scope: "global" });
  assert.equal(reserved.ok, true);
  assert.equal(reserved.saved, true);
  assert.equal(reserved.functional, false);
  assert.equal(reserved.warnings[0].code, "reserved");
  assert.match(reserved.warnings[0].message, /close the current tab/i);

  const reservedDigit = keymap.addBinding("task.moveCycle", "Mod+1", { scope: "global" });
  assert.equal(reservedDigit.ok, true);
  assert.equal(reservedDigit.functional, false);
  assert.equal(reservedDigit.warnings[0].code, "reserved");

  const reservedF5 = keymap.addBinding("task.addLink", "F5", { scope: "global" });
  assert.equal(reservedF5.ok, true);
  assert.equal(reservedF5.functional, false);
  assert.match(reservedF5.warnings[0].message, /reload/i);

  const shadow = keymap.addBinding("node.complete", "Mod+K", { scope: "task" });
  assert.equal(shadow.ok, false);
  assert.equal(shadow.requiresConfirmation, true);
  assert.ok(shadow.errors.some((error) => error.code === "shadow-requires-confirmation"));
  const shadowConfirmed = keymap.addBinding("node.complete", "Mod+K", {
    scope: "task",
    confirmShadow: true,
  });
  assert.equal(shadowConfirmed.ok, true);
  assert.equal(shadowConfirmed.functional, true);
  assert.ok(shadowConfirmed.warnings.some((warning) => warning.code === "shadow"));

  const help = Help.buildHelpModel({ registry, keymap, context: baseContext() });
  const completeEntry = help.entries.find((entry) => entry.commandId === "node.complete");
  assert.ok(completeEntry.warnings.some((warning) => warning.code === "shadow"));
  const moveGoalEntry = help.entries.find((entry) => entry.commandId === "task.moveGoal");
  assert.ok(moveGoalEntry.keys.includes("⌘⇧G"));
  const moveAreaEntry = help.entries.find((entry) => entry.commandId === "task.moveArea");
  assert.ok(moveAreaEntry.keys.some((key) => key.includes("non-functional")));
  assert.equal(help.remap.customCount >= 3, true);

  const unmap = keymap.unmapChord("Mod+Shift+G", { scope: "global" });
  assert.equal(unmap.ok, true);
  assert.equal(keymap.addBinding("task.moveGoal", "Mod+Shift+G", { scope: "global" }).ok, true);
  keymap.resetCommand("task.moveGoal");
  assert.deepEqual(
    keymap.bindingsForCommand("task.moveGoal").map((binding) => binding.chord),
    ["m g"]
  );
  keymap.unmapCommand("motion.next");
  assert.equal(keymap.bindingsForCommand("motion.next").length, 0);
  keymap.resetAll();
  assert.equal(keymap.bindingsForCommand("motion.next").length, 2);

  const engine = createHarness({ registry, keymap: (() => {
    const fresh = Keys.createKeymap({ registry, platform: "mac" });
    fresh.addBinding("task.moveArea", "Mod+W", { scope: "global" });
    return fresh;
  })() }).engine;
  const reservedPress = pressMac(engine, "KeyW");
  assert.equal(reservedPress.matched, false);
  assert.equal(reservedPress.prevented, false);
});

test("session map commands, single-key rejection and keymap export/import validation", () => {
  const registry = Commands.createRegistry();
  const keymap = Keys.createKeymap({ registry, platform: "mac" });
  const mapped = Keys.applyMapCommand(keymap, ":map Mod+Shift+G task.moveGoal @global");
  assert.equal(mapped.ok, true);
  assert.equal(mapped.applied, true);
  assert.ok(keymap.bindingsForCommand("task.moveGoal").some((binding) => binding.chord === "Mod+Shift+G"));
  const unmapped = Keys.applyMapCommand(keymap, ":unmap Mod+Shift+G @global");
  assert.equal(unmapped.ok, true);
  assert.equal(unmapped.applied, true);
  const unmappedCommand = Keys.applyMapCommand(keymap, ":unmap view.goInbox");
  assert.equal(unmappedCommand.ok, true);
  assert.equal(keymap.bindingsForCommand("view.goInbox").length, 0);
  const badMap = Keys.applyMapCommand(keymap, ":map Mod+R task.addLink");
  assert.equal(badMap.ok, true);
  assert.equal(badMap.applied, true);
  assert.equal(badMap.functional, false);
  const invalid = Keys.applyMapCommand(keymap, ":map");
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors[0].ctx || invalid.errors[0].context);
  assert.deepEqual(Commands.parseCommandLine(":reload"), { kind: "command", commandId: "vault.reload" });
  assert.deepEqual(Commands.parseCommandLine(":save"), { kind: "command", commandId: "view.save" });
  assert.match(Commands.parseCommandLine(":save extra").error, /:save takes no arguments/);
  assert.deepEqual(Commands.parseCommandLine(":undo"), { kind: "command", commandId: "edit.undo" });
  assert.deepEqual(Commands.parseCommandLine(":redo"), { kind: "command", commandId: "edit.redo" });
  assert.deepEqual(Commands.parseCommandLine(":view board"), {
    kind: "command",
    commandId: "view.select",
    args: { viewId: "board" },
  });
  assert.deepEqual(Commands.parseCommandLine(":query state:INBOX"), {
    kind: "command",
    commandId: "view.query",
    args: { query: "state:INBOX" },
  });
  assert.deepEqual(Commands.parseCommandLine(":export csv"), {
    kind: "command",
    commandId: "view.exportCsv",
  });
  assert.deepEqual(Commands.parseCommandLine(":export markdown"), {
    kind: "command",
    commandId: "view.exportMarkdown",
  });
  assert.deepEqual(Commands.parseCommandLine(":export md"), {
    kind: "command",
    commandId: "view.exportMarkdown",
  });
  assert.match(Commands.parseCommandLine(":export pdf").error, /Use :export csv or :export markdown/);
  assert.equal(Commands.parseCommandLine(":unknown").kind, "error");

  keymap.setSingleKeyNavigation(false);
  const rejected = keymap.addBinding("task.moveArea", "x", { scope: "global" });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.errors[0].code, "single-key-navigation-off");
  keymap.setSingleKeyNavigation(true);
  keymap.addBinding("task.moveGoal", "Mod+Shift+G", { scope: "global" });
  keymap.addBinding("task.moveArea", "Mod+W", { scope: "global" });
  const exported = keymap.exportDocument();
  assert.equal(exported.version, 1);
  assert.equal(exported.layoutTag, "en-US");
  const json = JSON.stringify(exported);
  const restored = Keys.createKeymap({ registry, platform: "mac" });
  const imported = restored.importDocument(json, { fileName: "device-keymap.json" });
  assert.equal(imported.ok, true);
  assert.equal(imported.changed, true);
  assert.ok(restored.bindingsForCommand("task.moveGoal").some((binding) => binding.chord === "Mod+Shift+G"));
  const reservedBinding = restored
    .bindingsForCommand("task.moveArea")
    .find((binding) => binding.chord === "Mod+W");
  assert.equal(reservedBinding.functional, false);
  assert.deepEqual(restored.exportDocument().custom, exported.custom);

  const invalidJson = restored.importDocument("{nope", { fileName: "bad.json" });
  assert.equal(invalidJson.ok, false);
  assert.match(invalidJson.errors[0].context, /bad\.json/);
  assert.match(invalidJson.errors[0].message, /Invalid JSON/);

  const unsupported = restored.importDocument(
    JSON.stringify({ ...exported, version: 9, layoutTag: "de-DE" }),
    { fileName: "future.json" }
  );
  assert.equal(unsupported.ok, false);
  assert.ok(unsupported.errors.some((error) => error.code === "invalid-version"));
  assert.ok(unsupported.errors.some((error) => error.code === "invalid-layout-tag"));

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
  const before = restored.exportDocument();
  const conflictImport = restored.importDocument(conflictDoc, { fileName: "conflict.json" });
  assert.equal(conflictImport.ok, false);
  assert.ok(conflictImport.errors.some((error) => error.code === "duplicate"));
  assert.deepEqual(restored.exportDocument(), before);
  const unknownUnmap = Keys.createKeymap({ registry, platform: "mac" }).importDocument(
    {
      version: 1,
      layoutTag: "en-US",
      singleKeyNavigation: true,
      unmapped: ["custom|missing|x|any|q"],
      custom: [],
    },
    { fileName: "bad-map.json" }
  );
  assert.equal(unknownUnmap.ok, false);
  assert.ok(unknownUnmap.errors.some((error) => error.code === "unknown-binding"));
});

test("IME composition, dead keys, AltGraph and editable targets never dispatch or prevent native input", () => {
  const harness = createHarness();
  const { engine, sent, focusAttempts } = harness;
  engine.openLayer({
    kind: "editor",
    scope: "editor",
    returnTarget: { surface: "view", viewId: "view-1", itemId: "a" },
    data: { fieldId: "edit-title", multiline: false, dirty: true, draft: "draft" },
  });
  const layersBefore = engine.getLayers().length;
  engine.compositionStart();
  engine.compositionUpdate();
  for (const event of [
    keyEvent("Enter", { isComposing: true }),
    keyEvent("Escape", { isComposing: true }),
    keyEvent("KeyJ", { isComposing: true }),
    keyEvent("KeyK", { isComposing: true, metaKey: true }),
    keyEvent("Backspace", { isComposing: true }),
  ]) {
    const result = engine.handleKey(event);
    assert.equal(result.suppressed, true);
    assert.equal(result.reason, "composition");
    assert.equal(result.prevented, false);
  }
  assert.equal(sent.length, 0);
  assert.equal(engine.getLayers().length, layersBefore);
  assert.equal(engine.getIndicator(), "EDIT");
  engine.compositionEnd();
  const code229 = engine.handleKey(keyEvent("Enter", { keyCode: 229 }));
  assert.equal(code229.suppressed, true);
  assert.equal(code229.reason, "composition");
  assert.equal(sent.length, 0);

  const escAfter = engine.handleKey(keyEvent("Escape"));
  assert.equal(escAfter.commandId, "editor.cancel");
  assert.equal(escAfter.payload.args.dirty, true);
  assert.equal(escAfter.payload.args.draft, "draft");
  assert.equal(engine.getLayers().length, 0);
  assert.equal(sent.length, 1);
  assert.equal(focusAttempts[focusAttempts.length - 1].itemId, "a");

  const dead = engine.handleKey(keyEvent("Quote", { key: "Dead" }));
  assert.equal(dead.reason, "dead-key");
  const deadNext = engine.handleKey(keyEvent("KeyE"));
  assert.equal(deadNext.reason, "dead-key");
  assert.equal(sent.length, 1);
  const altGraph = engine.handleKey(keyEvent("KeyE", { ctrlKey: true, altKey: true }));
  assert.equal(altGraph.reason, "altgr");
  const modifierState = engine.handleKey(
    keyEvent("KeyE", {
      metaKey: true,
      getModifierState: (name) => name === "AltGraph",
    })
  );
  assert.equal(modifierState.reason, "altgr");
  assert.equal(sent.length, 1);

  engine.openLayer({
    kind: "palette",
    scope: "palette",
    returnTarget: { surface: "view", viewId: "view-1", itemId: "a" },
    data: { query: "", pageCount: 2, pages: [{}, {}] },
  });
  const typed = engine.handleKey(keyEvent("KeyJ", { editable: true }));
  assert.equal(typed.suppressed, true);
  assert.equal(typed.prevented, false);
  const undoInField = pressMac(engine, "KeyZ", { editable: true });
  assert.equal(undoInField.suppressed, true);
  const down = engine.handleKey(keyEvent("ArrowDown", { editable: true }));
  assert.equal(down.commandId, "palette.moveNext");
  assert.equal(down.dispatched, true);
  const backspaceEmpty = engine.handleKey(keyEvent("Backspace", { editable: true }));
  assert.equal(backspaceEmpty.commandId, "palette.pageBack");
  assert.equal(backspaceEmpty.payload.args.pageDepth, 1);
  engine.compositionStart();
  const composingEnter = engine.handleKey(keyEvent("Enter", { editable: true, isComposing: true }));
  assert.equal(composingEnter.suppressed, true);
  assert.equal(sent.filter((entry) => entry.commandId === "palette.accept").length, 0);
  engine.compositionEnd();
  const accept = engine.handleKey(keyEvent("Enter", { editable: true }));
  assert.equal(accept.commandId, "palette.accept");

  const rootInput = engine;
  engine.closeLayer({ restoreFocus: false });
  const isolated = createHarness();
  const noLayer = isolated.engine.handleKey(keyEvent("KeyJ", { editable: true }));
  assert.equal(noLayer.suppressed, true);
  assert.equal(noLayer.prevented, false);
  const isolatedEsc = isolated.engine.handleKey(keyEvent("Escape", { editable: true }));
  assert.equal(isolatedEsc.suppressed, true);
  assert.equal(isolated.sent.length, 0);
  assert.ok(rootInput);
});

test("Escape peels one layer at a time in documented precedence and restores focus with fallbacks", () => {
  const attempted = [];
  const harness = createHarness({
    focusTarget: (locator) => {
      attempted.push(locator);
      if (locator.itemId === "missing") return false;
      if (locator.fallback === "next") return false;
      return Boolean(locator.itemId) || locator.fallback === "previous";
    },
  });
  const { engine, sent, announcements } = harness;
  engine.openLayer({
    kind: "detail",
    scope: "task",
    returnTarget: { surface: "view", viewId: "view-1", itemId: "a", fallbackOrder: ["next", "previous", "first", "heading", "primaryAction"] },
    data: {},
  });
  engine.openLayer({
    kind: "peek",
    scope: "task",
    returnTarget: { surface: "view", viewId: "view-1", itemId: "missing", fallbackOrder: ["next", "previous", "first", "heading", "primaryAction"] },
    data: {},
  });
  engine.setSelection(["a", "b"], "a");

  const first = engine.handleKey(keyEvent("Escape"));
  assert.equal(first.commandId, "peek.close");
  assert.equal(first.layerClosed, true);
  assert.equal(engine.getLayers().length, 1);
  assert.equal(engine.getLayers()[0].kind, "detail");
  assert.equal(engine.getContext().hasSelection, true);
  assert.deepEqual(
    attempted.map((locator) => locator.itemId || locator.fallback),
    ["missing", "next", "previous"]
  );
  assert.ok(attempted.every((locator) => locator.fallback !== "body" && locator.itemId !== "body"));

  const second = engine.handleKey(keyEvent("Escape"));
  assert.equal(second.action, "clear-selection");
  assert.equal(second.commandId, "selection.clear");
  assert.equal(engine.getLayers().length, 1);
  assert.equal(engine.getContext().hasSelection, false);
  assert.equal(announcements[announcements.length - 1], "Selection cleared.");

  const third = engine.handleKey(keyEvent("Escape"));
  assert.equal(third.commandId, "detail.close");
  assert.equal(third.layerClosed, true);
  assert.equal(engine.getLayers().length, 0);

  const fourth = engine.handleKey(keyEvent("Escape"));
  assert.equal(fourth.handled, false);
  assert.equal(fourth.prevented, false);

  engine.setEnv({ dragging: true });
  const drag = engine.handleKey(keyEvent("Escape"));
  assert.equal(drag.commandId, "drag.cancel");
  assert.equal(engine.getContext().dragging, false);
  assert.equal(announcements[announcements.length - 1], "Drag cancelled.");

  engine.setEnv({ filterOpen: true });
  const filter = engine.handleKey(keyEvent("Escape"));
  assert.equal(filter.commandId, "app.escape");
  assert.equal(filter.payload.args.layer, "filter");
  assert.equal(engine.getContext().filterOpen, false);

  engine.setSelection(["a"], "a");
  engine.handleKey(keyEvent("Digit3"));
  const pendingEsc = engine.handleKey(keyEvent("Escape"));
  assert.equal(pendingEsc.action, "clear-pending");
  assert.equal(engine.getContext().hasSelection, true);
  const selectionEsc = engine.handleKey(keyEvent("Escape"));
  assert.equal(selectionEsc.action, "clear-selection");

  engine.openLayer({
    kind: "palette",
    scope: "palette",
    returnTarget: { surface: "view", viewId: "view-1", itemId: "a" },
    data: { pages: [{}, {}] },
  });
  const pageEsc = engine.handleKey(keyEvent("Escape"));
  assert.equal(pageEsc.commandId, "palette.pageBack");
  assert.equal(pageEsc.layerClosed, false);
  assert.equal(engine.getLayers().length, 1);
  assert.equal(engine.getLayers()[0].data.pages.length, 1);
  const closeEsc = engine.handleKey(keyEvent("Escape"));
  assert.equal(closeEsc.commandId, "palette.close");
  assert.equal(closeEsc.layerClosed, true);
  assert.equal(engine.getLayers().length, 0);
  assert.equal(sent[sent.length - 2].commandId, "palette.pageBack");
  assert.equal(sent[sent.length - 1].commandId, "palette.close");

  engine.openLayer({
    kind: "help",
    scope: "help",
    returnTarget: { surface: "view", viewId: "view-1", itemId: "b" },
    data: {},
  });
  const helpEsc = engine.handleKey(keyEvent("Escape"));
  assert.equal(helpEsc.commandId, "help.close");
  assert.equal(engine.getLayers().length, 0);

  engine.openLayer({
    kind: "modal",
    scope: "modal",
    returnTarget: { surface: "view", viewId: "view-1", itemId: "c" },
    data: {},
  });
  const modalEsc = engine.handleKey(keyEvent("Escape"));
  assert.equal(modalEsc.commandId, "modal.cancel");
  assert.equal(engine.getLayers().length, 0);

  engine.openLayer({
    kind: "editor",
    scope: "editor",
    returnTarget: { surface: "view", viewId: "view-1", itemId: "d" },
    data: { multiline: true, dirty: false, draft: "hello" },
  });
  const editorEsc = engine.handleKey(keyEvent("Escape"));
  assert.equal(editorEsc.commandId, "editor.cancel");
  assert.equal(editorEsc.payload.args.multiline, true);
  assert.equal(editorEsc.payload.args.dirty, false);
  assert.equal(engine.getLayers().length, 0);
});

test("palette query parsing, folding, ranking, grouping and disabled rows follow the contract", () => {
  assert.equal(Palette.foldText("Café Édit"), "cafe edit");
  assert.equal(Palette.scoreText("Edit title", "edit"), 1);
  assert.equal(Palette.scoreText("Set status", "status"), 2);
  assert.equal(Palette.scoreText("Edit title", "edti"), 4);
  assert.equal(Palette.scoreText("Edit title", "zzz"), null);

  const commandsOnly = Palette.parsePaletteQuery("> palette");
  assert.equal(commandsOnly.commandsOnly, true);
  assert.equal(commandsOnly.query, "palette");
  const scoped = Palette.parsePaletteQuery("i launch");
  assert.deepEqual(scoped.entityScope, { kind: "tasks", label: "Tasks", term: "launch" });
  const long = Palette.parsePaletteQuery("x".repeat(200));
  assert.equal(long.raw.length, Palette.MAX_QUERY_LENGTH);
  assert.equal(long.truncated, true);

  const registry = Commands.createRegistry();
  const keymap = Keys.createKeymap({ registry, platform: "mac" });
  const context = baseContext({ capabilities: allCapabilities({ workflow: false }) });
  const results = Palette.buildPaletteResults({
    registry,
    keymap,
    context,
    input: "status",
    recents: ["view.goInbox"],
    platform: "mac",
  });
  const items = results.visibleItems;
  assert.ok(items.length >= 1);
  const statusItem = items.find((item) => item.commandId === "node.set_workflow_state");
  assert.ok(statusItem);
  assert.equal(statusItem.enabled, false);
  assert.match(statusItem.reason, /not available/);
  const enabledIndex = items.findIndex((item) => item.enabled);
  const disabledIndex = items.findIndex((item) => !item.enabled);
  if (enabledIndex >= 0 && disabledIndex >= 0) {
    assert.ok(enabledIndex < disabledIndex, "disabled rows sort after enabled rows");
  }

  const noTarget = Palette.buildPaletteResults({
    registry,
    keymap,
    context: baseContext({ activeId: null, hasTarget: false, targetIds: [] }),
    input: "status",
    platform: "mac",
  });
  assert.equal(noTarget.visibleItems.some((item) => item.commandId === "node.set_workflow_state"), false);

  const recent = Palette.buildPaletteResults({
    registry,
    keymap,
    context: baseContext(),
    input: "",
    recents: ["view.goInbox", "view.goTriage", "view.goInbox"],
    platform: "mac",
  });
  assert.equal(recent.sections[0].label, "Recent");
  assert.deepEqual(
    recent.sections[0].items.map((item) => item.commandId),
    ["view.goInbox", "view.goTriage"]
  );
  for (const section of recent.sections) {
    assert.ok(section.items.length <= Palette.MAX_ROWS_PER_SECTION);
  }

  const noMatch = Palette.buildPaletteResults({
    registry,
    keymap,
    context: baseContext(),
    input: "zzzzzz",
    platform: "mac",
  });
  assert.equal(noMatch.noMatches, true);
  assert.match(noMatch.message, /No commands match/);
  assert.equal(noMatch.fallbackCreate.commandId, "node.create");
  assert.equal(noMatch.fallbackCreate.enabled, true);

  const scopedResults = Palette.buildPaletteResults({
    registry,
    keymap,
    context: baseContext(),
    input: "i launch",
    platform: "mac",
  });
  assert.equal(scopedResults.entityScope.kind, "tasks");
  assert.equal(scopedResults.visibleItems.length, 0);

  const commandsOnlyResults = Palette.buildPaletteResults({
    registry,
    keymap,
    context: baseContext(),
    input: "> edit title",
    platform: "mac",
  });
  assert.ok(commandsOnlyResults.visibleItems.some((item) => item.commandId === "node.edit_title"));
});

test("palette model supports navigation, disabled announcements, nested pages, loading, tab and close", () => {
  const registry = Commands.createRegistry();
  const keymap = Keys.createKeymap({ registry, platform: "mac" });
  const announcements = [];
  let closed = null;
  const model = Palette.createPaletteModel({
    registry,
    keymap,
    platform: "mac",
    getContext: () => baseContext({ capabilities: allCapabilities({ workflow: false }) }),
    onAnnounce: (message) => announcements.push(message),
    onClose: (info) => {
      closed = info;
    },
  });
  const opened = model.open();
  assert.equal(opened.open, true);
  assert.equal(model.getAria().ariaExpanded, "true");
  const active = model.activeItem();
  assert.ok(active);
  const first = model.move(1);
  assert.ok(first);
  model.setQuery("status");
  const disabled = model.accept();
  assert.equal(disabled.kind, "disabled");
  assert.match(disabled.reason, /not available/);
  assert.equal(model.snapshot().open, true);
  assert.equal(model.snapshot().lastAnnouncement, disabled.reason);

  model.setQuery("edit title");
  assert.equal(model.snapshot().query, "edit title");
  const accepted = model.accept();
  assert.equal(accepted.kind, "command");
  assert.equal(accepted.commandId, "node.edit_title");
  assert.equal(model.snapshot().open, false);
  assert.deepEqual(closed, { reason: "command", commandId: "node.edit_title" });
  assert.equal(model.getRecents()[0], "node.edit_title");

  model.open();
  model.setQuery("");
  model.pushPage({ title: "Projects", items: [{ title: "Alpha" }, { title: "Beta", enabled: false, reason: "Archived" }] });
  assert.equal(model.snapshot().depth, 2);
  assert.equal(model.snapshot().title, "Projects");
  const pageMove = model.move(1);
  assert.equal(pageMove.title, "Beta");
  assert.equal(model.accept().kind, "disabled");
  model.setQuery("x");
  const popped = model.escape();
  assert.equal(popped.kind, "popped");
  assert.equal(model.snapshot().depth, 1);
  assert.equal(model.snapshot().query, "");

  model.pushPage({ title: "Two", items: [{ title: "One" }] });
  assert.equal(model.snapshot().depth, 2);
  model.setQuery("");
  const poppedByBackspace = model.backspace();
  assert.equal(poppedByBackspace.kind, "popped");
  assert.equal(model.snapshot().depth, 1);

  model.pushPage({ title: "Two", items: [{ title: "One" }] });
  model.pushPage({ title: "Three", items: [{ title: "Two" }] });
  assert.equal(model.snapshot().depth, 3);
  const refused = model.pushPage({ title: "Four", items: [] });
  assert.equal(refused.ok, false);
  assert.equal(refused.kind, "refused");
  model.popPage();
  model.popPage();
  assert.equal(model.snapshot().depth, 1);

  model.setLoading(true);
  const loading = model.accept();
  assert.equal(loading.kind, "noop");
  assert.match(loading.reason, /loading/i);
  model.setLoading(false);

  model.setQuery("keyboard");
  const completion = model.tab();
  assert.equal(completion.kind, "completed");
  assert.match(model.snapshot().query, /keyboard/i);
  model.setQuery("zzzzzz");
  const footer = model.tab();
  assert.equal(footer.kind, "footer");
  assert.equal(footer.control, Palette.FOOTER_CONTROLS[0]);
  const footerReverse = model.tab({ reverse: true });
  assert.equal(footerReverse.kind, "footer");

  model.setQuery("edit title");
  model.backspace();
  assert.equal(model.snapshot().query, "edit titl");

  model.setQuery("");
  const rootBackspace = model.backspace();
  assert.equal(rootBackspace.kind, "noop");
  assert.equal(rootBackspace.root, true);
  assert.equal(model.snapshot().open, true);
  const closedRoot = model.escape();
  assert.equal(closedRoot.kind, "closed");
  assert.equal(model.snapshot().open, false);
  assert.equal(closed.reason, "escape");
  assert.equal(model.getAria().ariaActivedescendant, "");
  assert.ok(announcements.some((message) => /Loading|loading/.test(message)));
});

test("generated help shows effective bindings, disabled reasons, remap entry, context notes and browser conflicts", () => {
  const registry = Commands.createRegistry();
  const keymap = Keys.createKeymap({ registry, platform: "mac" });
  const context = baseContext({
    capabilities: allCapabilities({ priority: false, workflow: false }),
  });
  const model = Help.buildHelpModel({ registry, keymap, context, platform: "mac" });
  const entry = (id) => model.entries.find((item) => item.commandId === id);
  assert.equal(entry("palette.open").keysLabel, "⌘K");
  assert.equal(entry("view.goMyWork").keysLabel, "g m");
  assert.equal(entry("motion.first").keysLabel, "gg");
  assert.equal(entry("node.delete").keysLabel, "Backspace / dd");
  assert.equal(entry("node.set_priority").enabled, false);
  assert.match(entry("node.set_priority").reason, /not available/);
  assert.ok(model.disabled.some((item) => item.commandId === "node.set_priority"));
  assert.ok(model.contextNotes.some((note) => note.key === "x" && /completes or reopens/.test(note.note)));
  assert.ok(model.contextNotes.some((note) => note.key === "s" && /Triage/.test(note.note)));
  assert.ok(model.fixedKeys.some((item) => item.keys === "Esc"));
  assert.ok(model.layerKeys.some((item) => item.keys === "↓" && /palette/i.test(item.action)));
  assert.ok(model.browserConflicts.some((item) => item.chord === "Mod+W"));
  assert.ok(model.browserConflicts.some((item) => item.chord === "Mod+R"));
  assert.ok(model.browserConflicts.some((item) => item.chord === "Tab"));
  assert.ok(model.browserFallbacks.some((item) => item.chord === "Mod+K"));
  assert.match(Help.remapEntryText(model), /Remap shortcuts/);
  assert.match(Help.remapEntryText(model), /Single-key navigation on/);
  assert.equal(model.remap.layoutTag, "en-US");
  assert.equal(model.remap.singleKeyNavigation, true);

  const filtered = Help.filterHelp(model, "status");
  assert.equal(filtered.noMatches, false);
  assert.ok(filtered.groups.some((group) => group.entries.some((item) => item.commandId === "node.set_workflow_state")));
  assert.ok(filtered.disabled.some((item) => item.commandId === "node.set_workflow_state"));
  const none = Help.filterHelp(model, "zzzzz");
  assert.equal(none.noMatches, true);
  assert.equal(none.groups.length, 0);

  const pcKeymap = Keys.createKeymap({ registry, platform: "non-mac" });
  const pcModel = Help.buildHelpModel({ registry, keymap: pcKeymap, context, platform: "non-mac" });
  const pcEntry = (id) => pcModel.entries.find((item) => item.commandId === id);
  assert.equal(pcEntry("palette.open").keysLabel, "Ctrl+K");
  assert.equal(pcEntry("edit.redo").keysLabel, "Ctrl+Shift+Z / Ctrl+Y");
  assert.equal(pcEntry("halfPageDown").keysLabel, "PageDown");

  keymap.setSingleKeyNavigation(false);
  const offModel = Help.buildHelpModel({ registry, keymap, context, platform: "mac" });
  assert.equal(offModel.remap.singleKeyNavigation, false);
  assert.match(Help.remapEntryText(offModel), /Single-key navigation off/);
});

test("DOM adapter converts events, composes with IME, detaches and respects native controls", () => {
  const listeners = new Map();
  const doc = {
    addEventListener(type, listener) {
      const list = listeners.get(type) || [];
      list.push(listener);
      listeners.set(type, list);
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter((entry) => entry !== listener));
    },
    emit(type, event) {
      for (const listener of listeners.get(type) || []) listener(event);
    },
  };
  const harness = createHarness();
  const adapter = Keys.attachDomAdapter({ document: doc, engine: harness.engine });
  assert.equal(adapter.attached, true);

  function domEvent(target, code, extras = {}) {
    const event = {
      target,
      code,
      key: extras.key || "",
      keyCode: extras.keyCode || 0,
      ctrlKey: Boolean(extras.ctrlKey),
      metaKey: Boolean(extras.metaKey),
      altKey: Boolean(extras.altKey),
      shiftKey: Boolean(extras.shiftKey),
      isComposing: Boolean(extras.isComposing),
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      getModifierState: extras.getModifierState,
    };
    return event;
  }

  const optionTarget = { tagName: "DIV" };
  const j = domEvent(optionTarget, "KeyJ");
  doc.emit("keydown", j);
  assert.equal(j.defaultPrevented, true);
  assert.equal(harness.sent[0].commandId, "motion.next");
  const unmatched = domEvent(optionTarget, "KeyQ");
  doc.emit("keydown", unmatched);
  assert.equal(unmatched.defaultPrevented, false);

  const inputTarget = { tagName: "INPUT" };
  const typed = domEvent(inputTarget, "KeyJ");
  doc.emit("keydown", typed);
  assert.equal(typed.defaultPrevented, false);
  assert.equal(harness.sent.length, 1);

  const buttonTarget = { tagName: "BUTTON" };
  const nativeSpace = domEvent(buttonTarget, "Space");
  doc.emit("keydown", nativeSpace);
  assert.equal(nativeSpace.defaultPrevented, false);
  const paletteButton = domEvent(buttonTarget, "KeyK", { metaKey: true });
  doc.emit("keydown", paletteButton);
  assert.equal(paletteButton.defaultPrevented, true);
  assert.equal(harness.sent[harness.sent.length - 1].commandId, "palette.open");
  harness.engine.closeLayer({ restoreFocus: false });

  const beforeComposition = harness.sent.length;
  doc.emit("compositionstart", {});
  for (const [code, extras] of [
    ["Enter", {}],
    ["Escape", {}],
    ["KeyJ", { isComposing: true }],
    ["KeyK", { metaKey: true, isComposing: true }],
  ]) {
    const event = domEvent(optionTarget, code, extras);
    doc.emit("keydown", event);
    assert.equal(event.defaultPrevented, false);
  }
  doc.emit("compositionupdate", {});
  doc.emit("compositionend", {});
  assert.equal(harness.sent.length, beforeComposition);

  const composedKey229 = domEvent(optionTarget, "Enter", { keyCode: 229 });
  doc.emit("keydown", composedKey229);
  assert.equal(composedKey229.defaultPrevented, false);
  assert.equal(harness.sent.length, beforeComposition);

  assert.equal(Keys.isEditableNode({ tagName: "TEXTAREA" }), true);
  assert.equal(Keys.isEditableNode({ tagName: "SELECT" }), true);
  assert.equal(Keys.isEditableNode({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(Keys.isEditableNode({ tagName: "DIV" }), false);
  assert.equal(Keys.defaultIsNativeControl({ tagName: "BUTTON" }), true);
  assert.equal(Keys.defaultIsNativeControl({ tagName: "A" }), true);
  assert.equal(
    Keys.defaultIsNativeControl({
      tagName: "DIV",
      getAttribute: (name) => (name === "role" ? "group" : null),
    }),
    true
  );
  assert.equal(Keys.defaultIsNativeControl({ tagName: "DIV" }), false);

  adapter.detach();
  const afterDetach = domEvent(optionTarget, "KeyJ");
  doc.emit("keydown", afterDetach);
  assert.equal(afterDetach.defaultPrevented, false);
  assert.equal(harness.sent.length, beforeComposition);
});

test("single-key navigation preference uses one strict eligibility predicate for dispatch and remap", () => {
  assert.equal(Keys.isSingleKeyNavigationEligible(":"), true);
  assert.equal(Keys.isSingleKeyNavigationEligible("Mod+K"), true);
  assert.equal(Keys.isSingleKeyNavigationEligible("Mod+Shift+Z"), true);
  assert.equal(Keys.isSingleKeyNavigationEligible("Mod+Enter"), true);
  for (const chord of ["j", "G", "Shift+G", "ArrowDown", "Space", "PageDown", "Enter", "Tab", "g i", "m p"]) {
    assert.equal(Keys.isSingleKeyNavigationEligible(chord), false, chord);
  }

  const harness = createHarness();
  const { engine, keymap, sent } = harness;
  keymap.setSingleKeyNavigation(false);
  for (const [code, extras] of [
    ["KeyJ", {}],
    ["KeyG", { shiftKey: true }],
    ["ArrowDown", {}],
    ["Space", {}],
    ["PageDown", {}],
    ["Enter", {}],
    ["Tab", {}],
  ]) {
    const result = engine.handleKey(keyEvent(code, extras));
    assert.equal(result.matched, false, code);
    assert.equal(result.prevented, false, code);
  }
  assert.equal(sent.length, 0);
  const colon = engine.handleKey(keyEvent("Semicolon", { shiftKey: true }));
  assert.equal(colon.commandId, "commandLine.open");
  const palette = pressMac(engine, "KeyK");
  assert.equal(palette.commandId, "palette.open");
  const undo = pressMac(engine, "KeyZ");
  assert.equal(undo.commandId, "edit.undo");
  engine.openLayer({
    kind: "editor",
    scope: "editor",
    returnTarget: { surface: "view", viewId: "view-1", itemId: "a" },
    data: { multiline: false },
  });
  const commit = pressMac(engine, "Enter", { editable: true });
  assert.equal(commit.commandId, "editor.commit");
  assert.equal(sent.length, 4);
  engine.closeLayer({ restoreFocus: false });

  engine.openLayer({
    kind: "help",
    scope: "help",
    returnTarget: { surface: "view", viewId: "view-1", itemId: "a" },
    data: {},
  });
  const helpTab = engine.handleKey(keyEvent("Tab", { nativeControl: true }));
  assert.equal(helpTab.commandId, "help.tab");
  assert.equal(helpTab.dispatched, true);
  const escapeHelp = engine.handleKey(keyEvent("Escape", { nativeControl: true }));
  assert.equal(escapeHelp.commandId, "help.close");

  for (const chord of ["Space", "Shift+G", "ArrowDown", "PageDown", "Enter", "Tab", "j"]) {
    const registry = Commands.createRegistry();
    const map = Keys.createKeymap({ registry, platform: "mac" });
    map.setSingleKeyNavigation(false);
    const result = map.addBinding("task.moveGoal", chord, { scope: "task" });
    assert.equal(result.ok, false, chord);
    assert.equal(result.errors[0].code, "single-key-navigation-off", chord);
  }
  const registry = Commands.createRegistry();
  const map = Keys.createKeymap({ registry, platform: "mac" });
  map.setSingleKeyNavigation(false);
  const allowedMod = map.addBinding("task.moveGoal", "Mod+Shift+G", { scope: "task" });
  assert.equal(allowedMod.ok, true);
  assert.equal(allowedMod.functional, true);
  const allowedColon = map.addBinding("task.addLink", ":", { scope: "task", confirmShadow: true });
  assert.equal(allowedColon.ok, true);
  assert.equal(allowedColon.functional, true);
});

test("composed characters, unmapped Option glyphs and key/code mismatches never dispatch shortcuts", () => {
  const harness = createHarness();
  const { engine, sent, announcements } = harness;
  for (const [code, extras] of [
    ["KeyJ", { key: "あ" }],
    ["KeyE", { key: "é" }],
    ["KeyN", { key: "ñ", altKey: true }],
    ["KeyJ", { key: "k" }],
    ["Slash", { key: ":", shiftKey: true }],
    ["Digit1", { key: "!" }],
  ]) {
    const result = engine.handleKey(keyEvent(code, extras));
    assert.equal(result.suppressed, true, `${code}/${extras.key}`);
    assert.equal(result.reason, "composed-key", `${code}/${extras.key}`);
    assert.equal(result.prevented, false);
    assert.equal(result.matched, false);
  }
  assert.equal(sent.length, 0);
  assert.equal(announcements.length, 0);

  const validLetter = engine.handleKey(keyEvent("KeyJ", { key: "j" }));
  assert.equal(validLetter.commandId, "motion.next");
  const validShift = engine.handleKey(keyEvent("KeyG", { key: "G", shiftKey: true }));
  assert.equal(validShift.commandId, "motion.last");
  const validColon = engine.handleKey(keyEvent("Semicolon", { key: ":", shiftKey: true }));
  assert.equal(validColon.commandId, "commandLine.open");
  assert.equal(sent.length, 3);

  engine.handleKey(keyEvent("KeyG"));
  assert.equal(engine.getPending().tokens.length, 1);
  const composedMidSequence = engine.handleKey(keyEvent("KeyT", { key: "あ" }));
  assert.equal(composedMidSequence.reason, "composed-key");
  assert.equal(engine.getPending().tokens.length, 0);
  assert.equal(engine.getIndicator(), "NORMAL");
  assert.equal(sent.length, 3);
});

test("macOS Option letter shortcuts resolve bound Alt chords before composed or dead-key suppression", () => {
  const v = createHarness({ env: { viewDirty: true } });
  const optionV = v.engine.handleKey(
    keyEvent("KeyV", { key: "√", altKey: true })
  );
  assert.equal(optionV.commandId, "view.save");
  assert.equal(optionV.dispatched, true);
  assert.equal(optionV.prevented, true);
  assert.equal(v.sent.length, 1);

  const optionC = v.engine.handleKey(
    keyEvent("KeyC", { key: "ç", altKey: true })
  );
  assert.equal(optionC.commandId, "composer.fromTemplate");
  assert.equal(optionC.disabled, true);
  assert.equal(optionC.prevented, true);
  assert.equal(v.sent.length, 1);

  const inbox = createHarness({
    env: { targetKind: "inbox", surface: "inbox" },
    view: { surface: "inbox", targetKind: "inbox" },
  });
  const optionU = inbox.engine.handleKey(
    keyEvent("KeyU", { key: "Dead", altKey: true })
  );
  assert.equal(optionU.commandId, "inbox.markAllRead");
  assert.equal(optionU.dispatched, true);
  assert.equal(optionU.prevented, true);
  assert.equal(inbox.sent.length, 1);

  const editable = createHarness({ env: { viewDirty: true } });
  const editableOption = editable.engine.handleKey(
    keyEvent("KeyV", { key: "√", altKey: true, editable: true })
  );
  assert.equal(editableOption.suppressed, true);
  assert.equal(editableOption.reason, "composed-key");
  assert.equal(editable.sent.length, 0);

  const optionShiftJ = v.engine.handleKey(
    keyEvent("KeyJ", { key: "Ó", altKey: true, shiftKey: true })
  );
  assert.equal(optionShiftJ.commandId, "node.reorder_subtree");
  assert.equal(optionShiftJ.dispatched, true);
  assert.equal(optionShiftJ.prevented, true);
  assert.equal(optionShiftJ.payload.args.direction, "down");
  assert.equal(v.sent.length, 2);
  const optionShiftK = v.engine.handleKey(
    keyEvent("KeyK", { key: "", altKey: true, shiftKey: true })
  );
  assert.equal(optionShiftK.commandId, "node.reorder_subtree");
  assert.equal(optionShiftK.payload.args.direction, "up");
  assert.equal(v.sent.length, 3);
  const editableOptionShift = editable.engine.handleKey(
    keyEvent("KeyJ", { key: "Ó", altKey: true, shiftKey: true, editable: true })
  );
  assert.equal(editableOptionShift.suppressed, true);
  assert.equal(editableOptionShift.reason, "composed-key");
  assert.equal(editable.sent.length, 0);
  const unboundDead = v.engine.handleKey(keyEvent("KeyE", { key: "Dead", altKey: true }));
  assert.equal(unboundDead.reason, "dead-key");
  const afterDead = v.engine.handleKey(keyEvent("KeyE", { key: "e" }));
  assert.equal(afterDead.reason, "dead-key");
  assert.equal(v.sent.length, 3);

  const nonMac = createHarness({ platform: "non-mac", env: { viewDirty: true } });
  const nonMacOption = nonMac.engine.handleKey(
    keyEvent("KeyV", { key: "√", altKey: true })
  );
  assert.equal(nonMacOption.suppressed, true);
  assert.equal(nonMacOption.reason, "composed-key");
  assert.equal(nonMac.sent.length, 0);

  const altGraphHarness = createHarness({ env: { viewDirty: true } });
  const altGraphOption = altGraphHarness.engine.handleKey(
    keyEvent("KeyV", {
      key: "√",
      altKey: true,
      getModifierState: (name) => name === "AltGraph",
    })
  );
  assert.equal(altGraphOption.suppressed, true);
  assert.equal(altGraphOption.reason, "altgr");
  assert.equal(altGraphHarness.sent.length, 0);
  const altGraphShift = altGraphHarness.engine.handleKey(
    keyEvent("KeyJ", {
      key: "Ó",
      altKey: true,
      shiftKey: true,
      getModifierState: (name) => name === "AltGraph",
    })
  );
  assert.equal(altGraphShift.suppressed, true);
  assert.equal(altGraphShift.reason, "altgr");
  assert.equal(altGraphHarness.sent.length, 0);
});

test("deadKeyPending clears on focus, input, modifier keys and clearPending", () => {
  const focusHarness = createHarness();
  focusHarness.engine.handleKey(keyEvent("Quote", { key: "Dead" }));
  focusHarness.engine.focusChanged();
  const afterFocus = focusHarness.engine.handleKey(keyEvent("KeyJ", { key: "j" }));
  assert.equal(afterFocus.commandId, "motion.next");
  assert.equal(afterFocus.dispatched, true);

  const modifierHarness = createHarness();
  modifierHarness.engine.handleKey(keyEvent("Quote", { key: "Dead" }));
  const modifier = modifierHarness.engine.handleKey(
    keyEvent("ShiftLeft", { key: "Shift", shiftKey: true })
  );
  assert.equal(modifier.reason, "modifier");
  assert.equal(modifier.suppressed, undefined);
  const afterModifier = modifierHarness.engine.handleKey(keyEvent("KeyJ", { key: "j" }));
  assert.equal(afterModifier.commandId, "motion.next");
  assert.equal(afterModifier.dispatched, true);

  const inputHarness = createHarness();
  inputHarness.engine.handleKey(keyEvent("Quote", { key: "Dead" }));
  inputHarness.engine.inputChanged();
  const afterInput = inputHarness.engine.handleKey(keyEvent("KeyJ", { key: "j" }));
  assert.equal(afterInput.commandId, "motion.next");

  const clearHarness = createHarness();
  clearHarness.engine.handleKey(keyEvent("Quote", { key: "Dead" }));
  clearHarness.engine.invoke("motion.next", { source: "command" });
  const afterClear = clearHarness.engine.handleKey(keyEvent("KeyJ", { key: "j" }));
  assert.equal(afterClear.commandId, "motion.next");
  assert.equal(clearHarness.sent.length, 2);
});

test("removeLayersByKind clears an editor layer beneath a palette without orphaning it", () => {
  const harness = createHarness();
  const { engine } = harness;
  engine.openLayer({
    kind: "editor",
    scope: "editor",
    returnTarget: { surface: "view", viewId: "view-1", itemId: "a" },
    data: { multiline: false },
  });
  engine.openLayer({
    kind: "palette",
    scope: "palette",
    returnTarget: { surface: "editor", viewId: "view-1", fieldId: "edit-title" },
    data: { query: "", pageCount: 1 },
  });
  assert.deepEqual(engine.getLayers().map((layer) => layer.kind), ["editor", "palette"]);
  const removed = engine.removeLayersByKind("editor");
  assert.deepEqual(removed, { removed: 1, restored: null });
  assert.deepEqual(engine.getLayers().map((layer) => layer.kind), ["palette"]);
  assert.equal(engine.topLayer().kind, "palette");
});

test("remap validation covers Mod++ zoom, Esc, non-mac Ctrl+Tab/Mod+Tab, scopes and unknown unmaps", () => {
  assert.equal(Keys.canonicalizeChord("Mod++"), "Mod++");
  assert.equal(Keys.canonicalizeChord("+"), "+");
  assert.equal(Keys.canonicalizeChord("Mod+"), null);
  assert.equal(Keys.canonicalizeChord("Mod+Shift+"), null);

  const registry = Commands.createRegistry();
  const macMap = Keys.createKeymap({ registry, platform: "mac" });
  const zoom = macMap.addBinding("task.moveGoal", "Mod++", { scope: "global" });
  assert.equal(zoom.ok, true);
  assert.equal(zoom.functional, false);
  assert.equal(zoom.warnings[0].code, "reserved");
  assert.equal(zoom.warnings[0].chord, "Mod++");
  assert.equal(
    Commands.reservedConflict("Mod++", { platform: "mac" }).reason.includes("zoom"),
    true
  );

  const freshMac = Keys.createKeymap({ registry, platform: "mac" });
  const esc = freshMac.addBinding("task.moveGoal", "Esc", { scope: "global" });
  assert.equal(esc.ok, true);
  assert.equal(esc.functional, false);
  assert.equal(esc.warnings[0].code, "reserved");
  assert.notEqual(Commands.reservedConflict("Esc", { platform: "mac" }), null);
  assert.equal(freshMac.bindingsForCommand("task.moveGoal").find((binding) => binding.chord === "Esc").functional, false);

  const nonMac = Keys.createKeymap({ registry, platform: "non-mac" });
  const ctrlTab = nonMac.addBinding("task.moveGoal", "Ctrl+Tab", { scope: "global" });
  assert.equal(ctrlTab.ok, true);
  assert.equal(ctrlTab.functional, false);
  assert.equal(ctrlTab.warnings[0].code, "reserved");
  const nonMac2 = Keys.createKeymap({ registry, platform: "non-mac" });
  const modTab = nonMac2.addBinding("task.moveGoal", "Mod+Tab", { scope: "global" });
  assert.equal(modTab.ok, true);
  assert.equal(modTab.functional, false);
  assert.equal(modTab.warnings[0].code, "reserved");
  assert.notEqual(Commands.reservedConflict("Mod+Tab", { platform: "non-mac" }), null);
  assert.notEqual(Commands.reservedConflict("Ctrl+Tab", { platform: "non-mac" }), null);
  assert.notEqual(Commands.reservedConflict("Ctrl+Tab", { platform: "mac" }), null);

  const scoped = Keys.createKeymap({ registry, platform: "mac" });
  const badScope = scoped.addBinding("task.moveGoal", "Mod+Q", { scope: "bogus" });
  assert.equal(badScope.ok, false);
  assert.equal(badScope.errors[0].code, "invalid-scope");
  const badImport = scoped.importDocument(
    {
      version: 1,
      layoutTag: "en-US",
      singleKeyNavigation: true,
      unmapped: [],
      custom: [{ commandId: "task.moveGoal", chord: "Mod+Q", scope: "bogus" }],
    },
    { fileName: "bad-scope.json" }
  );
  assert.equal(badImport.ok, false);
  assert.ok(badImport.errors.some((error) => error.code === "invalid-scope"));
  assert.ok(badImport.errors.some((error) => /bad-scope\.json/.test(error.context)));

  const unknownUnmap = scoped.unmapChord("Mod+Q");
  assert.equal(unknownUnmap.ok, false);
  assert.equal(unknownUnmap.errors[0].code, "unknown-binding");
  const unknownCommand = scoped.unmapCommand("no.such.command");
  assert.equal(unknownCommand.ok, false);
  assert.equal(unknownCommand.errors[0].code, "unknown-command");
  const unknownScopeUnmap = scoped.unmapChord("m g", { scope: "bogus" });
  assert.equal(unknownScopeUnmap.ok, false);
  assert.equal(unknownScopeUnmap.errors[0].code, "invalid-scope");

  const escapedImport = Keys.createKeymap({ registry, platform: "mac" }).importDocument(
    {
      version: 1,
      layoutTag: "en-US",
      singleKeyNavigation: true,
      unmapped: [],
      custom: [{ commandId: "task.moveGoal", chord: "Esc", scope: "global" }],
    },
    { fileName: "fixed.json" }
  );
  assert.equal(escapedImport.ok, true);
  assert.equal(escapedImport.changed, true);
  assert.equal(escapedImport.document.custom[0].functional, false);
  assert.equal(escapedImport.document.custom[0].warnings[0].code, "reserved");
});

test("Triage, notification Inbox, backlog layouts and board/detail task scopes stay separate", () => {
  const harness = createHarness();
  const { engine, sent, announcements } = harness;

  engine.setView({
    viewId: "triage",
    layout: "list",
    surface: "list",
    targetKind: "triage",
    ids: ["t1", "t2"],
    activeId: "t1",
  });
  assert.equal(engine.handleKey(keyEvent("KeyS")).commandId, "triage.schedule");
  assert.equal(engine.handleKey(keyEvent("KeyH")).commandId, "triage.snooze");
  assert.equal(engine.handleKey(keyEvent("Digit1")).commandId, "triage.accept");
  assert.equal(engine.handleKey(keyEvent("Digit2")).commandId, "triage.cancel");
  assert.equal(engine.handleKey(keyEvent("Digit3")).commandId, "task.markDuplicate");
  assert.equal(engine.handleKey(keyEvent("KeyA")).commandId, "node.archive");
  assert.equal(engine.getPending().count, 0);
  const triageU = engine.handleKey(keyEvent("KeyU"));
  assert.equal(triageU.matched, false);
  assert.notEqual(triageU.commandId, "inbox.toggleRead");
  const triageAltU = engine.handleKey(keyEvent("KeyU", { altKey: true }));
  assert.equal(triageAltU.matched, false);
  const triageBackspace = engine.handleKey(keyEvent("Backspace"));
  assert.equal(triageBackspace.commandId, "node.delete");
  assert.notEqual(triageBackspace.commandId, "inbox.dismiss");
  const triageShiftBackspace = engine.handleKey(keyEvent("Backspace", { shiftKey: true }));
  assert.notEqual(triageShiftBackspace.commandId, "inbox.dismissRead");

  engine.setView({
    viewId: "notifications",
    layout: "list",
    surface: "list",
    targetKind: "inbox",
    ids: ["n1", "n2"],
    activeId: "n1",
  });
  assert.equal(engine.handleKey(keyEvent("KeyU")).commandId, "inbox.toggleRead");
  assert.equal(engine.handleKey(keyEvent("KeyU", { altKey: true })).commandId, "inbox.markAllRead");
  assert.equal(engine.handleKey(keyEvent("KeyH")).commandId, "inbox.snooze");
  assert.equal(engine.handleKey(keyEvent("Backspace")).commandId, "inbox.dismiss");
  assert.equal(
    engine.handleKey(keyEvent("Backspace", { shiftKey: true })).commandId,
    "inbox.dismissRead"
  );
  const inboxOne = engine.handleKey(keyEvent("Digit1"));
  assert.equal(inboxOne.matched, false);
  assert.notEqual(inboxOne.commandId, "triage.accept");
  assert.equal(engine.handleKey(keyEvent("Digit2")).matched, false);
  assert.equal(engine.handleKey(keyEvent("Digit3")).matched, false);
  assert.equal(engine.getPending().count, 0);
  const inboxA = engine.handleKey(keyEvent("KeyA"));
  assert.equal(inboxA.matched, false);
  assert.notEqual(inboxA.commandId, "node.archive");
  const inboxS = engine.handleKey(keyEvent("KeyS"));
  assert.equal(inboxS.commandId, "node.set_workflow_state");
  assert.notEqual(inboxS.commandId, "triage.schedule");
  assert.notEqual(engine.handleKey(keyEvent("KeyH")).commandId, "triage.snooze");

  engine.setView({
    viewId: "backlog",
    layout: "backlog",
    surface: "backlog",
    targetKind: null,
    ids: ["a", "b", "c"],
    activeId: "a",
  });
  assert.equal(engine.getContext().layout, "list");
  const count = engine.handleKey(keyEvent("Digit2"));
  assert.equal(count.pendingKind, "count");
  const gg = engine.handleKey(keyEvent("KeyG"));
  assert.equal(gg.pending, true);
  const first = engine.handleKey(keyEvent("KeyG"));
  assert.equal(first.commandId, "motion.first");
  assert.equal(first.count, 2);
  const top = engine.handleKey(keyEvent("KeyJ", { shiftKey: true }));
  assert.equal(top.commandId, "node.set_rank");
  const backlogA = engine.handleKey(keyEvent("KeyA"));
  assert.equal(backlogA.matched, false);

  engine.setView({
    viewId: "board",
    layout: "board",
    surface: "board",
    targetKind: null,
    taskFocused: true,
    ids: ["a", "b"],
    activeId: "a",
  });
  assert.equal(engine.handleKey(keyEvent("KeyH")).commandId, "task.reminder");
  assert.equal(
    engine.handleKey(keyEvent("KeyM", { shiftKey: true })).commandId,
    "task.moveMilestone"
  );
  assert.equal(engine.handleKey(keyEvent("KeyX")).commandId, "selection.toggle");

  engine.setEnv({ capabilities: allCapabilities({ complete: false, reminders: false }) });
  const boardCountBefore = sent.length;
  const disabledBoardH = engine.handleKey(keyEvent("KeyH"));
  assert.equal(disabledBoardH.commandId, "task.reminder");
  assert.equal(disabledBoardH.disabled, true);
  assert.equal(disabledBoardH.prevented, true);
  assert.equal(disabledBoardH.dispatched, false);
  assert.match(announcements[announcements.length - 1], /Set reminder/);
  const boardX = engine.handleKey(keyEvent("KeyX"));
  assert.equal(boardX.commandId, "selection.toggle");
  assert.equal(boardX.dispatched, true);
  assert.equal(sent.length, boardCountBefore + 1);
  engine.setEnv({ capabilities: allCapabilities() });

  engine.setView({
    viewId: "detail",
    layout: "list",
    surface: "detail",
    targetKind: null,
    taskFocused: false,
    ids: ["a", "b"],
    activeId: "a",
  });
  assert.equal(engine.handleKey(keyEvent("KeyX")).commandId, "node.complete");
  assert.equal(engine.handleKey(keyEvent("KeyH")).commandId, "task.reminder");
  engine.setEnv({ capabilities: allCapabilities({ complete: false }) });
  const detailSentBefore = sent.length;
  const disabledDetailX = engine.handleKey(keyEvent("KeyX"));
  assert.equal(disabledDetailX.commandId, "node.complete");
  assert.equal(disabledDetailX.disabled, true);
  assert.equal(disabledDetailX.prevented, true);
  assert.equal(disabledDetailX.dispatched, false);
  assert.equal(announcements[announcements.length - 1].includes("Complete task"), true);
  assert.equal(sent.length, detailSentBefore);
});

test("detail and peek layers consume x with enabled or disabled completion and preserve announcements", () => {
  const harness = createHarness();
  const { engine, sent, announcements } = harness;
  engine.setView({
    viewId: "view-2",
    layout: "list",
    surface: "list",
    targetKind: null,
    taskFocused: false,
    ids: ["a", "b"],
    activeId: "a",
  });
  engine.openLayer({
    kind: "detail",
    scope: "task",
    returnTarget: { surface: "list", viewId: "view-2", itemId: "a" },
    data: {},
  });
  const enabledDetail = engine.handleKey(keyEvent("KeyX"));
  assert.equal(enabledDetail.commandId, "node.complete");
  assert.equal(enabledDetail.dispatched, true);
  engine.closeLayer({ restoreFocus: false });

  engine.openLayer({
    kind: "peek",
    scope: "task",
    returnTarget: { surface: "list", viewId: "view-2", itemId: "a" },
    data: {},
  });
  engine.setEnv({ capabilities: allCapabilities({ complete: false }) });
  const sentBefore = sent.length;
  const disabledPeek = engine.handleKey(keyEvent("KeyX"));
  assert.equal(disabledPeek.commandId, "node.complete");
  assert.equal(disabledPeek.disabled, true);
  assert.equal(disabledPeek.dispatched, false);
  assert.equal(disabledPeek.prevented, true);
  assert.match(announcements[announcements.length - 1], /Complete task/);
  assert.equal(sent.length, sentBefore);
  engine.closeLayer({ restoreFocus: false });

  engine.openLayer({
    kind: "detail",
    scope: "task",
    returnTarget: { surface: "list", viewId: "view-2", itemId: "a" },
    data: {},
  });
  const enabledAfterReset = engine.handleKey(keyEvent("KeyX"));
  assert.equal(enabledAfterReset.disabled, true, "capabilities remain disabled until reset");
  engine.setEnv({ capabilities: allCapabilities() });
  const enabledDetailAgain = engine.handleKey(keyEvent("KeyX"));
  assert.equal(enabledDetailAgain.commandId, "node.complete");
  assert.equal(enabledDetailAgain.dispatched, true);
  engine.closeLayer({ restoreFocus: false });
});

test("editor commit is a mutation gated by stale, read-only and connection state with reasons", () => {
  const harness = createHarness();
  const { engine, sent, announcements } = harness;
  engine.openLayer({
    kind: "editor",
    scope: "editor",
    returnTarget: { surface: "view", viewId: "view-1", itemId: "a" },
    data: { fieldId: "edit-title", multiline: false, original: "Alpha", draft: "Draft", dirty: true },
  });
  engine.setEnv({ stale: true });
  const stale = engine.handleKey(keyEvent("Enter", { editable: true }));
  assert.equal(stale.disabled, true);
  assert.equal(stale.prevented, true);
  assert.match(stale.reason, /stale/i);
  assert.equal(announcements[announcements.length - 1], stale.reason);
  assert.equal(sent.length, 0);
  assert.equal(engine.topLayer().kind, "editor");

  engine.setEnv({ stale: false, readOnly: true });
  const readOnly = pressMac(engine, "Enter", { editable: true });
  assert.equal(readOnly.disabled, true);
  assert.equal(readOnly.reason, "Vault is read-only.");
  assert.equal(sent.length, 0);

  engine.setEnv({ readOnly: false, connected: false });
  const offline = pressMac(engine, "Enter", { editable: true });
  assert.equal(offline.disabled, true);
  assert.match(offline.reason, /Not connected/);
  assert.equal(sent.length, 0);

  engine.setEnv({ connected: true });
  const commit = pressMac(engine, "Enter", { editable: true });
  assert.equal(commit.commandId, "editor.commit");
  assert.equal(commit.dispatched, true);
  assert.equal(sent[0].commandId, "editor.commit");
});

test("pending prefixes and counts clear on active/selection/invoke, editable focus and input/focus changes", () => {
  const harness = createHarness();
  const { engine, sent } = harness;
  engine.handleKey(keyEvent("KeyG"));
  assert.equal(engine.getPending().tokens.length, 1);
  engine.setActive("b");
  assert.equal(engine.getPending().tokens.length, 0);
  assert.equal(engine.handleKey(keyEvent("Digit3")).pendingKind, "count");
  engine.setSelection(["a"], "a");
  assert.equal(engine.getPending().count, 0);
  engine.handleKey(keyEvent("KeyM"));
  engine.invoke("selection.activate", {
    source: "pointer",
    target: { kind: "nodes", ids: ["b"], activeId: "b" },
    args: { nodeKey: "key-b" },
  });
  assert.equal(engine.getPending().tokens.length, 0);
  engine.handleKey(keyEvent("Digit4"));
  const editable = engine.handleKey(keyEvent("KeyJ", { editable: true }));
  assert.equal(editable.suppressed, true);
  assert.equal(engine.getPending().count, 0);
  engine.handleKey(keyEvent("KeyG"));
  engine.focusChanged();
  assert.equal(engine.getPending().tokens.length, 0);
  engine.handleKey(keyEvent("Digit5"));
  engine.inputChanged();
  assert.equal(engine.getPending().count, 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].commandId, "selection.activate");
});

test("DOM adapter focusin and input events clear pending sequences and counts", () => {
  const listeners = new Map();
  const doc = {
    addEventListener(type, listener) {
      const list = listeners.get(type) || [];
      list.push(listener);
      listeners.set(type, list);
    },
    removeEventListener(type, listener) {
      const list = listeners.get(type) || [];
      listeners.set(type, list.filter((entry) => entry !== listener));
    },
    emit(type, event) {
      for (const listener of listeners.get(type) || []) listener(event);
    },
  };
  const harness = createHarness();
  Keys.attachDomAdapter({ document: doc, engine: harness.engine });
  const target = { tagName: "DIV" };
  doc.emit("keydown", {
    target,
    code: "KeyG",
    key: "g",
    keyCode: 71,
    preventDefault() {
      this.defaultPrevented = true;
    },
  });
  assert.equal(harness.engine.getPending().tokens.length, 1);
  doc.emit("focusin", { target });
  assert.equal(harness.engine.getPending().tokens.length, 0);
  doc.emit("keydown", {
    target,
    code: "Digit4",
    key: "4",
    keyCode: 52,
    preventDefault() {},
  });
  assert.equal(harness.engine.getPending().count, 4);
  doc.emit("input", { target });
  assert.equal(harness.engine.getPending().count, 0);
});

test("relative create commands share sibling/subtask key bindings, palette entries and node.create capability reasons", () => {
  const registry = Commands.createRegistry();
  const keymap = Keys.createKeymap({ registry, platform: "mac" });
  const commandAt = (chord, scope) => {
    const matches = keymap
      .findEffective({ scopes: [scope], layout: "list", mode: "normal", platform: "mac" })
      .filter((binding) => binding.chord === chord);
    assert.ok(matches.length > 0, `missing ${chord} in ${scope}`);
    return matches[0].commandId;
  };
  assert.equal(commandAt("m o", "global"), "task.createSiblingBelow");
  assert.equal(commandAt("m Shift+O", "global"), "task.createSiblingAbove");
  assert.equal(commandAt("Shift+O", "view"), "task.createSubtask");
  assert.equal(commandAt("Shift+O", "task"), "task.createSubtask");
  assert.equal(commandAt("Mod+Shift+O", "task"), "task.createSubtaskFromDetail");
  const context = baseContext();
  const palette = Palette.buildPaletteResults({
    registry,
    keymap,
    context,
    input: "sibling",
    recents: [],
    platform: "mac",
  });
  for (const id of ["task.createSiblingBelow", "task.createSiblingAbove"]) {
    const row = palette.visibleItems.find((item) => item.commandId === id);
    assert.ok(row, `missing palette row ${id}`);
    assert.equal(row.enabled, true);
  }
  const disabledContext = baseContext({ capabilities: allCapabilities({ createTask: false }) });
  for (const id of [
    "task.createSiblingBelow",
    "task.createSiblingAbove",
    "task.createSubtask",
    "task.createSubtaskFromDetail",
  ]) {
    const status = Commands.commandStatus(registry.get(id), disabledContext);
    assert.equal(status.enabled, false, id);
    assert.match(status.reason, /requires node\.create/);
  }
});
