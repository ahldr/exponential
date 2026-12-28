"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const { createApp } = require("./test-helpers/client.js");
const { allElements, allText, byClass, click, closeDocuments, configureWindow,
  createClock, createDocument, fire, memoryStorage, press } = require("./test-helpers/dom.js");

function findById(root, id) {
  return allElements(root, (element) => element.id === id)[0] || null;
}

class ChannelBus {
  constructor() {
    this.channels = [];
    const bus = this;
    this.Channel = function JourneyBroadcastChannel() {
      return bus.channel();
    };
  }
  channel() {
    const bus = this;
    const entry = { listeners: [], muted: false };
    bus.channels.push(entry);
    return {
      addEventListener(type, listener) {
        if (type === "message") entry.listeners.push(listener);
      },
      postMessage(message) {
        const serialized = JSON.stringify(message);
        for (const other of bus.channels) {
          if (other === entry || other.muted) continue;
          queueMicrotask(() => {
            for (const listener of other.listeners.slice()) {
              listener({ data: JSON.parse(serialized) });
            }
          });
        }
      },
      close() {
        entry.listeners = [];
      },
      _entry: entry,
    };
  }
}

async function flush(turns = 8) {
  for (let index = 0; index < turns; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function waitFor(label, predicate, timeoutMs = 8000) {
  const started = Date.now();
  for (;;) {
    let value = false;
    try {
      value = await predicate();
    } catch (error) {
      value = false;
    }
    if (value) return value;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
}

function createTab(env, options) {
  const doc = createDocument(new URL(options.path || "/outline", env.baseUrl).href);
  const win = configureWindow(doc, {
    storage: env.storage,
    BroadcastChannel: options.bus === false ? undefined : env.bus.Channel,
    retryPrefix: options.retryPrefix || "retry",
    clipboard: { text: "", async writeText(value) { this.text = String(value); } },
  });
  const clock = createClock();
  const tab = { doc, win, clock, requests: [], label: options.label || "tab" };
  tab.fetch = async (url, init) => {
    const request = JSON.parse(init.body);
    tab.requests.push({
      method: request.method,
      params: request.params ? JSON.parse(JSON.stringify(request.params)) : null,
    });
    const target = new URL(url, env.baseUrl).toString();
    const headers = { ...(init.headers || {}), Origin: env.baseUrl };
    const response = await global.fetch(target, {
      method: init.method || "POST",
      headers,
      body: init.body,
    });
    if (env.fallbackReadOnly && request.method === "system.capabilities") {
      const payload = await response.json();
      if (payload.result && Array.isArray(payload.result.methods)) {
        payload.result.methods = payload.result.methods.filter(
          (method) => !["view.query", "node.detail", "search.query"].includes(method)
        );
        payload.result.editing = false;
        payload.result.undo = false;
      }
      return new Response(JSON.stringify(payload), {
        status: response.status,
        headers: { "Content-Type": "application/json" },
      });
    }
    return response;
  };
  tab.app = createApp({
    document: doc,
    window: win,
    fetch: tab.fetch,
    schedule: () => ({ cancel() {} }),
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: () => new Date(2026, 11, 27, 12, 0, 0),
  });
  return tab;
}

function keydown(tab, target, code, extras = {}) {
  return press(target || tab.doc.getElementById("view"), code, extras);
}

function input(tab, element, value) {
  element.value = value;
  if (element.selectionStart !== null) element.setSelectionRange(value.length, value.length);
  fire(element, "input");
}

function change(tab, element, value) {
  element.value = value;
  fire(element, "change");
}

async function pressEnterOnFocused(tab) {
  const active = tab.doc.activeElement;
  if (!active) return;
  const event = keydown(tab, active, "Enter", { key: "Enter" });
  if (!event.defaultPrevented && active.tagName === "BUTTON" && !active.disabled) {
    await click(active);
  }
}

function hashRevision(bytes) {
  return `${crypto.createHash("sha256").update(bytes).digest("hex")} (${bytes.length} bytes)`;
}

function readStage(vaultPath) {
  const files = {};
  for (const relative of ["inbox.org", "work.org"]) {
    const bytes = fs.readFileSync(path.join(vaultPath, relative));
    files[relative] = {
      bytes: bytes.length,
      text: bytes.toString("utf8"),
      revision: hashRevision(bytes),
    };
  }
  return files;
}

function recordStage(stages, vaultPath, label) {
  stages[label] = readStage(vaultPath);
}

async function rawRpc(env, method, params) {
  const response = await global.fetch(`${env.baseUrl}/api`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${env.token}`,
      Origin: env.baseUrl,
    },
    body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 1 }),
  });
  assert.equal(response.status, 200);
  const payload = await response.json();
  if (payload.error) throw new Error(`${method}: ${payload.error.code} ${payload.error.message}`);
  return payload.result;
}

async function connectTab(tab, env, expectedMode = "paged") {
  tab.doc.getElementById("token").value = env.token;
  await click(tab.doc.getElementById("connect"));
  await waitFor(`${tab.label} connected`, () => {
    const state = tab.app.state;
    if (!state.connected || state.mode !== expectedMode) return false;
    if (expectedMode === "fallback") return Boolean(state.snapshot);
    if (!(state.workspace || state.detail)) return false;
    return !state.capabilities || state.capabilities.editing !== true || Boolean(state.retryScope);
  });
  await flush();
}

function workspaceNodeByTitle(tab, title) {
  const workspace = tab.app.state.workspace;
  if (!workspace || !Array.isArray(workspace.nodes)) return null;
  return workspace.nodes.find((node) => node && node.title === title) || null;
}

function workspaceNodeById(tab, id) {
  const workspace = tab.app.state.workspace;
  if (!workspace || !Array.isArray(workspace.nodes)) return null;
  return workspace.nodes.find((node) => node && String(node.id || "") === String(id)) || null;
}

function nodeKey(node) {
  return `${node.path}\u0000${Number(node.byte_start) || 0}`;
}

async function selectRowByKeyboard(tab, id) {
  const view = tab.doc.getElementById("view");
  view.focus();
  keydown(tab, view, "KeyG", { key: "g" });
  keydown(tab, view, "KeyG", { key: "g" });
  await flush();
  for (let guard = 0; guard < 60; guard += 1) {
    const node = workspaceNodeById(tab, id);
    if (node && tab.app.state.selectedKey === nodeKey(node)) {
      await flush();
      return node;
    }
    keydown(tab, view, "KeyJ", { key: "j" });
    await flush(2);
  }
  throw new Error(`could not select row ${id}`);
}

function activeElementInfo(tab) {
  const active = tab.doc.activeElement;
  if (!active) return null;
  return {
    tag: active.tagName,
    id: active.id,
    className: active.className,
    text: String(active.textContent || "").slice(0, 120),
  };
}

async function fallbackCheck(env, stages) {
  const tab = createTab(env, { label: "fallback", path: "/outline", retryPrefix: "fb" });
  recordStage(stages, env.vaultPath, "initial");
  await connectTab(tab, env, "fallback");
  assert.equal(tab.app.state.mode, "fallback");
  assert.match(tab.doc.getElementById("vault-label").textContent, /read-only/i);
  const doc = tab.doc;
  const view = doc.getElementById("view");
  assert.equal(doc.getElementById("new-task").disabled, true);
  assert.match(doc.getElementById("new-task").getAttribute("title") || "", /read-only/i);
  assert.equal(doc.getElementById("edit-panel").hidden, true);
  const firstRow = allElements(view, (element) => element.classList && element.classList.contains("node"))[0];
  assert.ok(firstRow, "fallback snapshot should render a row");
  await click(firstRow);
  await flush();
  view.focus();
  keydown(tab, view, "KeyC", { key: "c" });
  await flush();
  assert.match(doc.getElementById("announcer").textContent, /read-only|not available/i);
  keydown(tab, view, "KeyE", { key: "e" });
  await flush();
  assert.match(doc.getElementById("announcer").textContent, /read-only/i);
  keydown(tab, view, "KeyS", { key: "s" });
  await flush();
  assert.match(doc.getElementById("announcer").textContent, /read-only|not available/i);
  keydown(tab, view, "KeyP", { key: "p" });
  await flush();
  assert.match(doc.getElementById("announcer").textContent, /detail|Peek|not available/i);
  keydown(tab, view, "KeyD", { key: "d" });
  keydown(tab, view, "KeyD", { key: "d" });
  await flush();
  assert.match(doc.getElementById("announcer").textContent, /available|read-only|paged/i);
  keydown(tab, view, "KeyZ", { key: "z", metaKey: true });
  await flush();
  assert.match(doc.getElementById("announcer").textContent, /read-only|not available/i);
  await flush();
  recordStage(stages, env.vaultPath, "afterAttempts");
  const mutationRequests = tab.requests.filter(
    (entry) =>
      entry.method === "command.preview" ||
      entry.method === "batch.apply" ||
      entry.method === "mutations.retry_scope" ||
      entry.method.startsWith("history.") ||
      entry.method.startsWith("node.") ||
      entry.method.startsWith("inbox.")
  );
  assert.deepEqual(mutationRequests, []);
  assert.equal(
    stages.afterAttempts["inbox.org"].text,
    stages.initial["inbox.org"].text
  );
  assert.equal(
    stages.afterAttempts["work.org"].text,
    stages.initial["work.org"].text
  );
  return {
    mode: "fallback",
    mutationRequests,
    newTaskDisabled: doc.getElementById("new-task").disabled,
    stages,
  };
}

async function main() {
  const [baseUrl, token, vaultPath, mode] = process.argv.slice(2);
  if (!baseUrl || !token || !vaultPath) {
    throw new Error("usage: web_journey_driver.js BASE_URL TOKEN VAULT_PATH [fallback]");
  }
  const env = {
    baseUrl,
    token,
    vaultPath,
    storage: memoryStorage(),
    bus: new ChannelBus(),
    fallbackReadOnly: mode === "fallback",
  };
  const stages = {};
  if (mode === "fallback") {
    const result = await fallbackCheck(env, stages);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  const tab = createTab(env, { label: "A", path: "/outline", retryPrefix: "A" });
  recordStage(stages, vaultPath, "initial");
  await connectTab(tab, env);
  assert.equal(tab.app.state.mode, "paged");
  assert.equal(tab.doc.getElementById("status").textContent, "Connected");
  assert.match(tab.doc.getElementById("vault-label").textContent, /title editing/);
  assert.equal(tab.app.state.capabilities.editing, true);

  const view = tab.doc.getElementById("view");
  const main = tab.doc.getElementById("main-content");

  // 1. Quick capture parity (unmanaged append, no ID/drawer), then undo to initial bytes.
  view.focus();
  keydown(tab, view, "KeyC", { key: "c" });
  await waitFor(
    "composer open",
    () => tab.app.state.composer && tab.app.state.composer.ui && tab.app.state.composer.loading === false && tab.app.state.captureFiles.length > 0
  );
  await flush();
  assert.equal(tab.doc.activeElement, tab.doc.getElementById("composer-title"));
  input(tab, tab.doc.getElementById("composer-title"), "Quick parity note");
  keydown(tab, tab.doc.getElementById("composer-title"), "Enter", { key: "Enter", metaKey: true });
  await waitFor("quick capture confirmed", () => !tab.app.state.composer);
  await flush();
  recordStage(stages, vaultPath, "quickCapture");
  const quickText = stages.quickCapture["inbox.org"].text;
  assert.ok(quickText.endsWith("* INBOX Quick parity note\r\n"));
  assert.equal(quickText.includes("Quick parity note"), true);
  keydown(tab, view, "KeyZ", { key: "z", metaKey: true });
  await waitFor(
    "quick capture restored",
    () =>
      tab.app.state.history.canUndo() === false &&
      !tab.app.state.historyPending &&
      readStage(vaultPath)["inbox.org"].text === stages.initial["inbox.org"].text
  );
  await flush();
  recordStage(stages, vaultPath, "quickUndo");
  assert.equal(stages.quickUndo["inbox.org"].text, stages.initial["inbox.org"].text);

  // 2. Managed capture using the composer with State/Priority, exact append with CRLF.
  view.focus();
  keydown(tab, view, "KeyC", { key: "c" });
  await waitFor(
    "composer reopened",
    () => tab.app.state.composer && tab.app.state.composer.ui && tab.app.state.composer.loading === false && tab.app.state.captureFiles.length > 0
  );
  await flush();
  input(tab, tab.doc.getElementById("composer-title"), "Captured journey task");
  await click(tab.doc.getElementById("composer-properties-toggle"));
  await flush();
  change(tab, tab.doc.getElementById("composer-priority"), "high");
  change(tab, tab.doc.getElementById("composer-state"), "INBOX");
  assert.match(allText(tab.doc.getElementById("modal-root")), /Managed task/);
  assert.match(allText(tab.doc.getElementById("modal-root")), /Goes to INBOX/);
  keydown(tab, tab.doc.getElementById("composer-title"), "Enter", { key: "Enter", metaKey: true });
  await waitFor("managed capture confirmed", () => !tab.app.state.composer && Boolean(workspaceNodeByTitle(tab, "Captured journey task")));
  await flush();
  const captured = workspaceNodeByTitle(tab, "Captured journey task");
  assert.ok(captured && captured.id);
  const capturedId = String(captured.id);
  assert.match(capturedId, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  recordStage(stages, vaultPath, "managedCapture");
  assert.ok(stages.managedCapture["inbox.org"].text.includes(`:ID: ${capturedId}\r\n`));
  assert.equal(stages.managedCapture["work.org"].text, stages.initial["work.org"].text);

  // 3. Select the captured row by keyboard, edit title with e, verify focus/selection/status.
  await selectRowByKeyboard(tab, capturedId);
  keydown(tab, view, "KeyE", { key: "e" });
  await waitFor("title editor open", () => tab.app.state.inlineEditor && tab.doc.getElementById("edit-title").value === "Captured journey task");
  input(tab, tab.doc.getElementById("edit-title"), "Renamed journey task");
  keydown(tab, tab.doc.getElementById("edit-title"), "Enter", { key: "Enter", metaKey: true });
  await waitFor(
    "title edit confirmed",
    () =>
      !tab.app.state.inlineEditor &&
      tab.app.state.workspace &&
      tab.app.state.workspace.nodes.some((node) => node && node.id === capturedId && node.title === "Renamed journey task")
  );
  await flush();
  recordStage(stages, vaultPath, "titleEdit");
  assert.equal(tab.doc.getElementById("title-feedback").hidden, false);
  assert.match(tab.doc.getElementById("title-feedback").textContent, /file revision|File revision/i);
  assert.equal(tab.app.state.selectedKey, nodeKey(workspaceNodeById(tab, capturedId)));
  assert.ok(tab.doc.activeElement && tab.doc.activeElement !== tab.doc.body);
  const selectedAfterTitle = workspaceNodeById(tab, capturedId);
  assert.ok(selectedAfterTitle && selectedAfterTitle.title === "Renamed journey task");

  // 4. Open detail via Enter, set state with s picker, priority and dates via detail fields.
  view.focus();
  keydown(tab, view, "Enter", { key: "Enter" });
  await waitFor("detail loaded", () => tab.app.state.route.kind === "detail" && tab.app.state.detail && tab.app.state.detail.model);
  await flush();
  assert.equal(tab.app.state.detail.model.node.id, capturedId);
  const detailStateTrigger = tab.doc.getElementById("detail-state-trigger");
  assert.equal(detailStateTrigger.disabled, false);
  await click(detailStateTrigger);
  await waitFor(
    "detail state trigger picker",
    () => tab.app.state.structurePicker && tab.app.state.structurePicker.commandId === "node.set_workflow_state"
  );
  keydown(tab, tab.doc.activeElement, "Escape", { key: "Escape" });
  await waitFor("detail state picker cancelled", () => tab.app.state.structurePicker === null);
  await flush();
  assert.equal(tab.doc.activeElement && tab.doc.activeElement.id, "detail-state-trigger");

  keydown(tab, view, "KeyS", { key: "s" });
  await waitFor("status picker open", () => tab.app.state.structurePicker && tab.app.state.structurePicker.commandId === "node.set_workflow_state");
  const firstOption = tab.doc.activeElement;
  assert.ok(firstOption && firstOption.getAttribute("role") === "option");
  keydown(tab, firstOption, "ArrowDown", { key: "ArrowDown" });
  const secondOption = tab.doc.activeElement;
  assert.ok(secondOption && secondOption !== firstOption);
  assert.match(allText(secondOption), /TODO/);
  await pressEnterOnFocused(tab);
  await waitFor(
    "status change confirmed",
    () => tab.app.state.detail && tab.app.state.detail.model && tab.app.state.detail.model.keyword === "TODO"
  );
  await flush();
  recordStage(stages, vaultPath, "stateTodo");
  assert.ok(
    tab.doc.activeElement &&
      (tab.doc.activeElement.id === "detail-state-trigger" ||
        tab.doc.activeElement.classList.contains("exp-detail-title")),
    `focus lost after status change: ${JSON.stringify(activeElementInfo(tab))}`
  );

  main.scrollTop = 64;
  main.scrollLeft = 3;
  keydown(tab, view, "KeyP", { key: "p" });
  await waitFor("priority field editor", () => tab.app.state.fieldEditor && tab.app.state.fieldEditor.field === "priority");
  change(tab, tab.doc.getElementById("detail-priority-editor"), "medium");
  keydown(tab, tab.doc.getElementById("detail-priority-editor"), "Enter", { key: "Enter" });
  await waitFor(
    "priority confirmed",
    () => !tab.app.state.fieldEditor && tab.app.state.detail && tab.app.state.detail.model.node.priority === "B"
  );
  await flush();
  recordStage(stages, vaultPath, "priorityMedium");
  assert.equal(main.scrollTop, 64);
  assert.equal(main.scrollLeft, 3);
  assert.equal(tab.doc.activeElement.getAttribute("data-field-trigger"), "priority");

  keydown(tab, view, "KeyS", { key: "S", shiftKey: true });
  await waitFor("scheduled field editor", () => tab.app.state.fieldEditor && tab.app.state.fieldEditor.field === "scheduled");
  input(tab, tab.doc.getElementById("detail-scheduled-editor"), "tomorrow");
  keydown(tab, tab.doc.getElementById("detail-scheduled-editor"), "Enter", { key: "Enter" });
  await waitFor(
    "scheduled confirmed",
    () => !tab.app.state.fieldEditor && tab.app.state.detail && tab.app.state.detail.model.node.scheduled
  );
  await flush();
  recordStage(stages, vaultPath, "scheduled");
  assert.equal(main.scrollTop, 64);

  keydown(tab, view, "KeyD", { key: "D", shiftKey: true });
  await waitFor("deadline field editor", () => tab.app.state.fieldEditor && tab.app.state.fieldEditor.field === "deadline");
  input(tab, tab.doc.getElementById("detail-deadline-editor"), "2026-12-31");
  keydown(tab, tab.doc.getElementById("detail-deadline-editor"), "Enter", { key: "Enter" });
  await waitFor(
    "deadline confirmed",
    () => !tab.app.state.fieldEditor && tab.app.state.detail && tab.app.state.detail.model.node.deadline
  );
  await flush();
  recordStage(stages, vaultPath, "deadline");
  assert.equal(main.scrollTop, 64);

  // 5. Move to project (same-file parent) from detail via m p picker.
  keydown(tab, view, "KeyM", { key: "m" });
  keydown(tab, view, "KeyP", { key: "p" });
  await waitFor("move picker open", () => tab.app.state.structurePicker && tab.app.state.structurePicker.commandId === "node.set_parent");
  const moveOption = allElements(
    tab.doc.getElementById("modal-root"),
    (element) => element.classList && element.classList.contains("exp-structure-option") && /Project launch/.test(allText(element))
  )[0];
  assert.ok(moveOption, "missing project move option");
  moveOption.focus();
  await pressEnterOnFocused(tab);
  await waitFor(
    "move confirmed",
    () =>
      tab.app.state.structurePending === false &&
      tab.app.state.detail &&
      tab.app.state.detail.model &&
      tab.app.state.detail.model.node.parent_id === "project-launch"
  );
  await flush();
  recordStage(stages, vaultPath, "moveToProject");
  assert.equal(tab.app.state.route.kind, "detail");
  assert.ok(
    tab.doc.activeElement === tab.doc.getElementById("detail-state-trigger") ||
      tab.doc.activeElement.classList.contains("exp-detail-title") ||
      allElements(tab.doc.getElementById("view"), (node) => node === tab.doc.activeElement).length > 0,
    `focus lost after structure edit: ${JSON.stringify(activeElementInfo(tab))}`
  );

  keydown(tab, view, "KeyE", { key: "E", shiftKey: true });
  await waitFor("effort field editor", () => tab.app.state.fieldEditor && tab.app.state.fieldEditor.field === "effort");
  input(tab, tab.doc.getElementById("detail-effort-editor"), "0:45");
  keydown(tab, tab.doc.getElementById("detail-effort-editor"), "Enter", { key: "Enter" });
  await waitFor(
    "effort confirmed",
    () => !tab.app.state.fieldEditor && tab.app.state.detail && tab.app.state.detail.model.effort === "0:45"
  );
  await flush();
  recordStage(stages, vaultPath, "effort");

  // 6. Complete and reopen from detail with x.
  keydown(tab, view, "KeyX", { key: "x" });
  await waitFor(
    "complete confirmed",
    () =>
      tab.app.state.lifecyclePending === null &&
      tab.app.state.detail &&
      tab.app.state.detail.model &&
      tab.app.state.detail.model.keyword === "DONE"
  );
  await flush();
  recordStage(stages, vaultPath, "completed");
  assert.equal(tab.doc.getElementById("lifecycle-feedback") ? tab.doc.getElementById("lifecycle-feedback").hidden : false, false);
  assert.equal(tab.doc.activeElement.classList.contains("exp-detail-title"), true);

  keydown(tab, view, "KeyX", { key: "x" });
  await waitFor(
    "reopen confirmed",
    () =>
      tab.app.state.lifecyclePending === null &&
      tab.app.state.detail &&
      tab.app.state.detail.model &&
      tab.app.state.detail.model.keyword === "TODO"
  );
  await flush();
  recordStage(stages, vaultPath, "reopened");
  assert.equal(tab.app.state.detail.model.node.id, capturedId);

  // 7. Duplicate subtree from detail with Alt+P (fresh UUIDv7, internal links/bytes preserved).
  keydown(tab, view, "KeyP", { key: "π", altKey: true });
  await waitFor(
    "duplicate confirmed",
    () =>
      tab.app.state.treePending === null &&
      tab.app.state.route.kind === "detail" &&
      tab.app.state.detail &&
      tab.app.state.detail.model &&
      tab.app.state.detail.model.node.id !== capturedId
  );
  await flush();
  const duplicateId = String(tab.app.state.detail.model.node.id);
  assert.notEqual(duplicateId, capturedId);
  assert.match(duplicateId, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  recordStage(stages, vaultPath, "duplicated");
  assert.ok(stages.duplicated["inbox.org"].text.includes(`:ID: ${duplicateId}\r\n`));
  assert.equal(tab.doc.activeElement !== tab.doc.body, true);

  // 8. Delete duplicate from detail with d d after preview confirmation; undo/redo exact bytes.
  keydown(tab, view, "KeyD", { key: "d" });
  keydown(tab, view, "KeyD", { key: "d" });
  await waitFor("delete confirm dialog", () => Boolean(tab.app.state.deleteConfirm));
  await flush();
  assert.match(allText(tab.doc.getElementById("modal-root")), /Delete task\?/);
  assert.equal(tab.doc.activeElement.id, "delete-confirm-cancel");
  keydown(tab, tab.doc.activeElement, "Tab", { key: "Tab" });
  await flush();
  await pressEnterOnFocused(tab);
  await waitFor(
    "duplicate deleted and returned to outline",
    () =>
      tab.app.state.treePending === null &&
      tab.app.state.route.kind === "view" &&
      !workspaceNodeById(tab, duplicateId)
  );
  await flush();
  recordStage(stages, vaultPath, "duplicateDeleted");
  assert.equal(tab.app.state.selectedKey, nodeKey(workspaceNodeById(tab, capturedId)));

  keydown(tab, view, "KeyZ", { key: "z", metaKey: true });
  await waitFor("delete undo restored duplicate", () => Boolean(workspaceNodeById(tab, duplicateId)));
  await flush();
  recordStage(stages, vaultPath, "duplicateDeleteUndone");
  assert.equal(stages.duplicateDeleteUndone["inbox.org"].text, stages.duplicated["inbox.org"].text);
  assert.equal(tab.app.state.selectedKey, nodeKey(workspaceNodeById(tab, duplicateId)));

  keydown(tab, view, "KeyZ", { key: "z", metaKey: true, shiftKey: true });
  await waitFor("delete redo removed duplicate", () => !workspaceNodeById(tab, duplicateId));
  await flush();
  recordStage(stages, vaultPath, "duplicateDeleteRedone");
  assert.equal(stages.duplicateDeleteRedone["inbox.org"].text, stages.reopened["inbox.org"].text);

  keydown(tab, view, "KeyZ", { key: "z", metaKey: true });
  await waitFor("delete undone again", () => Boolean(workspaceNodeById(tab, duplicateId)));
  await flush();
  recordStage(stages, vaultPath, "duplicateRestoredAgain");
  assert.equal(stages.duplicateRestoredAgain["inbox.org"].text, stages.duplicated["inbox.org"].text);

  // 9. Delete the original captured task from outline, then full undo/redo chain checks.
  await selectRowByKeyboard(tab, capturedId);
  keydown(tab, view, "KeyD", { key: "d" });
  keydown(tab, view, "KeyD", { key: "d" });
  await waitFor("delete original confirm", () => Boolean(tab.app.state.deleteConfirm));
  await flush();
  keydown(tab, tab.doc.activeElement, "Tab", { key: "Tab" });
  await flush();
  await pressEnterOnFocused(tab);
  await waitFor("original deleted", () => tab.app.state.treePending === null && !workspaceNodeById(tab, capturedId));
  await flush();
  recordStage(stages, vaultPath, "originalDeleted");
  assert.ok(workspaceNodeById(tab, duplicateId));

  // Undo the whole mutation chain back to the initial vault bytes, checking each step.
  const chain = [
    "initial",
    "managedCapture",
    "titleEdit",
    "stateTodo",
    "priorityMedium",
    "scheduled",
    "deadline",
    "moveToProject",
    "effort",
    "completed",
    "reopened",
    "duplicated",
    "originalDeleted",
  ];
  for (let index = chain.length - 1; index >= 1; index -= 1) {
    const expected = chain[index - 1];
    keydown(tab, view, "KeyZ", { key: "z", metaKey: true });
    await waitFor(
      `undo to ${expected}`,
      () =>
        !tab.app.state.historyPending &&
        !tab.app.state.reloading &&
        readStage(vaultPath)["inbox.org"].text === stages[expected]["inbox.org"].text
    );
    await flush();
  }
  assert.equal(readStage(vaultPath)["inbox.org"].text, stages.initial["inbox.org"].text);
  assert.equal(tab.app.state.history.canUndo(), false);
  recordStage(stages, vaultPath, "allUndone");

  // Redo the entire chain back to the final deleted-original state.
  for (let index = 1; index < chain.length; index += 1) {
    const expected = chain[index];
    keydown(tab, view, "KeyZ", { key: "z", metaKey: true, shiftKey: true });
    await waitFor(
      `redo to ${expected}`,
      () =>
        !tab.app.state.historyPending &&
        !tab.app.state.reloading &&
        readStage(vaultPath)["inbox.org"].text === stages[expected]["inbox.org"].text
    );
    await flush();
  }
  assert.equal(tab.app.state.history.canRedo(), false);
  recordStage(stages, vaultPath, "allRedone");
  assert.equal(stages.allRedone["inbox.org"].text, stages.originalDeleted["inbox.org"].text);

  // 10. Stale second tab: BroadcastChannel propagation, draft preservation, explicit reload/reapply.
  const tabB = createTab(env, { label: "B", path: "/outline", retryPrefix: "B" });
  await connectTab(tabB, env);
  assert.ok(workspaceNodeById(tabB, duplicateId));
  const viewB = tabB.doc.getElementById("view");
  await selectRowByKeyboard(tabB, duplicateId);
  keydown(tabB, viewB, "KeyE", { key: "e" });
  await waitFor("B title editor open", () => tabB.app.state.inlineEditor && tabB.doc.getElementById("edit-title").value === "Renamed journey task");
  input(tabB, tabB.doc.getElementById("edit-title"), "Tab B draft");

  // A edits and saves the same node.
  await selectRowByKeyboard(tab, duplicateId);
  keydown(tab, view, "KeyE", { key: "e" });
  await waitFor("A title editor open", () => tab.app.state.inlineEditor && tab.doc.getElementById("edit-title").value === "Renamed journey task");
  input(tab, tab.doc.getElementById("edit-title"), "Tab A title");
  keydown(tab, tab.doc.getElementById("edit-title"), "Enter", { key: "Enter", metaKey: true });
  await waitFor("A title saved", () => stages && !tab.app.state.inlineEditor && readStage(vaultPath)["inbox.org"].text.includes("Tab A title"));
  await flush();
  recordStage(stages, vaultPath, "tabATitle");

  // B receives the vault-changed broadcast and marks stale without clearing its dirty draft.
  await waitFor("B marked stale by BroadcastChannel", () => tabB.app.state.stale === true);
  assert.equal(tabB.app.state.inlineEditor.draft, "Tab B draft");
  assert.equal(tabB.doc.getElementById("edit-title").value, "Tab B draft");
  assert.match(tabB.doc.getElementById("stale").textContent, /changed in another tab/i);
  const storedDraftKey = Array.from(env.storage.data.keys()).find((key) => key.startsWith("exponential.web.drafts."));
  assert.ok(storedDraftKey);
  const storedDraft = env.storage.data.get(storedDraftKey);
  assert.ok(storedDraft.includes("Tab B draft"));
  assert.equal(storedDraft.includes(token), false);
  const beforeStaleAttempt = tabB.requests.filter((entry) => entry.method === "node.edit_title").length;
  keydown(tabB, tabB.doc.getElementById("edit-title"), "Enter", { key: "Enter", metaKey: true });
  await flush();
  assert.equal(tabB.requests.filter((entry) => entry.method === "node.edit_title").length, beforeStaleAttempt);
  assert.ok(readStage(vaultPath)["inbox.org"].text.includes("Tab A title"));
  assert.equal(readStage(vaultPath)["inbox.org"].text.includes("Tab B draft"), false);
  recordStage(stages, vaultPath, "staleSecondTabRefused");

  // Explicit Reload latest in B keeps draft, refreshes to A's title, then explicit reapply succeeds.
  const inlineReloadB = byClass(viewB, "exp-inline-title-reload")[0];
  assert.ok(inlineReloadB && !inlineReloadB.hidden);
  inlineReloadB.focus();
  await pressEnterOnFocused(tabB);
  await waitFor("B explicit reload completed", () => tabB.app.state.stale === false && !tabB.app.state.reloading);
  await flush();
  assert.equal(tabB.doc.getElementById("edit-title").value, "Tab B draft");
  assert.ok(allText(viewB).includes("Tab A title"));
  recordStage(stages, vaultPath, "secondTabReloaded");
  assert.equal(stages.secondTabReloaded["inbox.org"].text, stages.tabATitle["inbox.org"].text);
  keydown(tabB, tabB.doc.getElementById("edit-title"), "Enter", { key: "Enter", metaKey: true });
  await waitFor("B reapply confirmed", () => !tabB.app.state.inlineEditor && readStage(vaultPath)["inbox.org"].text.includes("Tab B draft"));
  await flush();
  recordStage(stages, vaultPath, "secondTabReapplied");
  assert.equal(await tabB.doc.getElementById("stale").hidden, true);

  // Raw external writer (no BroadcastChannel) causes stale preview refusal in B; draft stays.
  const currentInbox = readStage(vaultPath);
  const scope = (await rawRpc(env, "mutations.retry_scope", {})).retry_scope;
  await rawRpc(env, "node.edit_title", {
    retry_scope: scope,
    retry_key: "raw-external-title",
    id: duplicateId,
    expected_revision: currentInbox["inbox.org"].revision,
    title: "Raw external title",
    actor_label: "journey-raw-writer",
  });
  recordStage(stages, vaultPath, "rawExternalTitle");
  keydown(tabB, viewB, "KeyE", { key: "e" });
  await waitFor("B editor reopened", () => tabB.app.state.inlineEditor && tabB.doc.getElementById("edit-title").value === "Tab B draft");
  input(tabB, tabB.doc.getElementById("edit-title"), "B stale conflict draft");
  const editsBefore = tabB.requests.filter((entry) => entry.method === "node.edit_title").length;
  keydown(tabB, tabB.doc.getElementById("edit-title"), "Enter", { key: "Enter", metaKey: true });
  await waitFor("B stale preview refused", () => tabB.app.state.stale === true && tabB.app.state.commandFeedback && tabB.app.state.commandFeedback.phase === "stale");
  await flush();
  assert.equal(tabB.requests.filter((entry) => entry.method === "node.edit_title").length, editsBefore);
  assert.equal(tabB.doc.getElementById("edit-title").value, "B stale conflict draft");
  assert.match(tabB.app.state.editNotice, /This file changed/);
  assert.equal(readStage(vaultPath)["inbox.org"].text.includes("B stale conflict draft"), false);
  recordStage(stages, vaultPath, "stalePreviewRefused");
  assert.equal(stages.stalePreviewRefused["inbox.org"].text, stages.rawExternalTitle["inbox.org"].text);

  // Explicit Reload latest then resubmit succeeds against fresh revision.
  const inlineReloadStaleB = byClass(viewB, "exp-inline-title-reload")[0];
  assert.ok(inlineReloadStaleB && !inlineReloadStaleB.hidden);
  inlineReloadStaleB.focus();
  await pressEnterOnFocused(tabB);
  await waitFor("B reload after stale preview", () => tabB.app.state.stale === false && !tabB.app.state.reloading);
  await flush();
  assert.equal(tabB.doc.getElementById("edit-title").value, "B stale conflict draft");
  keydown(tabB, tabB.doc.getElementById("edit-title"), "Enter", { key: "Enter", metaKey: true });
  await waitFor("B stale resubmit confirmed", () => !tabB.app.state.inlineEditor && readStage(vaultPath)["inbox.org"].text.includes("B stale conflict draft"));
  await flush();
  recordStage(stages, vaultPath, "staleResubmitted");
  assert.equal(tabB.app.state.history.canUndo(), true);

  // Undo in B restores the raw external title exactly.
  keydown(tabB, tabB.doc.getElementById("view"), "KeyZ", { key: "z", metaKey: true });
  await waitFor("B undo restores external title", () => readStage(vaultPath)["inbox.org"].text.includes("Raw external title"));
  await flush();
  recordStage(stages, vaultPath, "staleUndone");
  assert.equal(stages.staleUndone["inbox.org"].text, stages.rawExternalTitle["inbox.org"].text);
  assert.equal(stages.staleUndone["work.org"].text, stages.initial["work.org"].text);

  const result = {
    capturedId,
    duplicateId,
    stages,
  };
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

main().finally(closeDocuments).catch((error) => {
  process.stderr.write(`${error && error.stack ? error.stack : String(error)}\n`);
  process.exitCode = 1;
});
