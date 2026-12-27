"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { createApp } = require("./app.js");
const Surfaces = require("./surfaces.js");


class FakeElement {
  constructor(tagName, id = "") {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.hidden = false;
    this._disabled = false;
    this.readOnly = false;
    this.type = "";
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
    this.ownerDocument = null;
    this.parentNode = null;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.selectionDirection = "none";
    this.scrollTop = 0;
    this.scrollLeft = 0;
    const element = this;
    this.classList = {
      add(...classes) {
        const current = element.className ? element.className.split(/\s+/).filter(Boolean) : [];
        for (const name of classes) if (name && !current.includes(name)) current.push(name);
        element.className = current.join(" ");
      },
      remove(...classes) {
        element.className = element.className
          .split(/\s+/)
          .filter((name) => name && !classes.includes(name))
          .join(" ");
      },
      contains(name) {
        return element.className.split(/\s+/).includes(name);
      },
    };
  }

  get disabled() {
    return Boolean(this._disabled);
  }

  set disabled(value) {
    const next = Boolean(value);
    const becameDisabled = next && !this._disabled;
    this._disabled = next;
    if (
      becameDisabled &&
      this.ownerDocument &&
      this.ownerDocument.activeElement === this
    ) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }

  querySelector(selector) {
    const id = selector.startsWith("#") ? selector.slice(1) : null;
    const className = selector.startsWith(".") ? selector.slice(1) : null;
    const stack = (this.children || []).slice();
    while (stack.length > 0) {
      const node = stack.shift();
      if (!node || typeof node !== "object") continue;
      if (id && node.id === id) return node;
      if (
        className &&
        node.classList &&
        typeof node.classList.contains === "function" &&
        node.classList.contains(className)
      ) {
        return node;
      }
      if (Array.isArray(node.children)) stack.push(...node.children);
    }
    return null;
  }

  setSelectionRange(start, end, direction) {
    this.selectionStart = start;
    this.selectionEnd = end;
    if (direction) this.selectionDirection = direction;
  }

  setAttribute(name, value) {
    const text = String(value);
    this.attributes.set(name, text);
    if (name === "id") {
      this.id = text;
      if (this.ownerDocument && this.ownerDocument.elements) {
        this.ownerDocument.elements.set(this.id, this);
      }
    }
    if (name === "class") this.className = text;
    if (name === "disabled") this.disabled = true;
    if (name === "hidden") this.hidden = true;
    if (name === "value") this.value = text;
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
    if (name === "hidden") this.hidden = false;
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node && typeof node === "object") node.parentNode = this;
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

  removeEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    this.listeners.set(
      type,
      listeners.filter((entry) => entry !== listener)
    );
  }

  emit(type, extra = {}) {
    const event = {
      type,
      target: this,
      defaultPrevented: false,
      stopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      },
      ...extra,
    };
    for (const listener of (this.listeners.get(type) || []).slice()) listener(event);
    return event;
  }

  async click() {
    const event = {
      type: "click",
      target: this,
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      defaultPrevented: false,
      stopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      },
    };
    for (const listener of (this.listeners.get("click") || []).slice()) await listener(event);
    return event;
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
}

class FakeDocument {
  constructor() {
    this.elements = new Map();
    this.listeners = new Map();
    this.activeElement = null;
    this.body = new FakeElement("body");
    this.body.ownerDocument = this;
    for (const [id, tag, initial] of [
      ["token", "input", { value: "" }],
      ["connect", "button", {}],
      ["reload", "button", { disabled: true }],
      ["status", "p", { textContent: "Not connected" }],
      ["stale", "p", { hidden: true }],
      ["vault-label", "p", {}],
      ["tabs", "div", {}],
      ["view-title", "h2", {}],
      ["view-query", "p", {}],
      ["view", "div", {}],
      ["main-content", "main", {}],
      ["edit-panel", "section", { hidden: true }],
      ["selection-label", "p", {}],
      ["edit-title", "input", {}],
      ["save-title", "button", {}],
      ["edit-status", "p", {}],
      ["commands", "ul", {}],
      ["app-shell", "div", {}],
      ["connection-pill", "div", {}],
      ["banner-region", "div", {}],
      ["title-feedback", "p", { hidden: true }],
      ["history-feedback", "p", { hidden: true }],
      ["history-undo", "button", {}],
      ["history-redo", "button", {}],
      ["history-undo-reason", "span", {}],
      ["history-redo-reason", "span", {}],
      ["connection-gate", "section", { hidden: false }],
      ["sidebar", "nav", {}],
      ["sidebar-toggle", "button", {}],
      ["drawer-scrim", "div", { hidden: true }],
      ["new-task", "button", { disabled: true }],
      ["new-task-reason", "span", {}],
      ["conflicts-nav", "a", {}],
      ["conflicts-count", "span", { hidden: true }],
      ["view-count", "span", {}],
      ["export-csv", "button", { disabled: true }],
      ["export-markdown", "button", { disabled: true }],
      ["peek-region", "div", {}],
      ["peek-toggle", "button", {}],
      ["modal-root", "div", {}],
      ["toast-viewport", "div", {}],
      ["announcer", "p", {}],
      ["live-polite", "div", {}],
      ["live-assertive", "div", {}],
      ["drafts-section", "section", { hidden: true }],
      ["drafts-list", "ul", {}],
      ["draft-compare", "div", { hidden: true }],
      ["draft-storage-status", "p", { hidden: true }],
    ]) {
      const element = new FakeElement(tag, id);
      Object.assign(element, initial);
      element.ownerDocument = this;
      this.elements.set(id, element);
    }
  }

  querySelector(selector) {
    const id = selector.startsWith("#") ? selector.slice(1) : selector;
    return this.elements.get(id) || null;
  }

  createElement(tagName) {
    const element = new FakeElement(tagName);
    element.ownerDocument = this;
    return element;
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.listeners.set(
      type,
      (this.listeners.get(type) || []).filter((entry) => entry !== listener)
    );
  }

  emit(type, event) {
    for (const listener of (this.listeners.get(type) || []).slice()) listener(event);
  }

  byId(id) {
    return this.elements.get(id);
  }
}

function allElements(node, predicate, found = []) {
  if (node && typeof node === "object") {
    if (predicate(node)) found.push(node);
    for (const child of node.children || []) allElements(child, predicate, found);
  }
  return found;
}

function byClass(node, className) {
  return allElements(node, (element) => element.classList && element.classList.contains(className));
}

function allText(node) {
  if (typeof node === "string") return node;
  if (!node) return "";
  let text = node.textContent || "";
  for (const child of node.children || []) text += allText(child);
  return text;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}


const Commands = require("./commands.js");
const Keys = require("./keys.js");
const Palette = require("./palette.js");
const Help = require("./help.js");

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function rpcResponse(result) {
  return {
    ok: true,
    status: 200,
    async json() {
      return { jsonrpc: "2.0", result: clone(result), id: 1 };
    },
  };
}

function rpcError(code, message, data) {
  return {
    ok: true,
    status: 200,
    async json() {
      return {
        jsonrpc: "2.0",
        error: { code, message, ...(data ? { data } : {}) },
        id: 1,
      };
    },
  };
}

function fullRevision(counter, bytes = 128) {
  return `${String(counter).padStart(64, "0")} (${bytes} bytes)`;
}

function makeNode(overrides = {}) {
  const workflow = overrides.workflow || {
    supported: true,
    declaration: "#+TODO: TODO | DONE",
    active: ["TODO"],
    terminal: ["DONE"],
  };
  const keyword = overrides.keyword || "TODO";
  return {
    path: "tasks.org",
    line: 2,
    byte_start: 10,
    byte_end: 40,
    level: 1,
    id: "task-1",
    parent_id: null,
    parent_is_external: false,
    title: "Task one",
    kind: "task",
    keyword,
    is_terminal: workflow.terminal.includes(keyword),
    priority: null,
    exp_key: "T-1",
    rank: null,
    energy: null,
    scheduled: null,
    deadline: null,
    closed: null,
    tags: [],
    archived: false,
    epic: "Work",
    workflow,
    lifecycle: { habit: false, repeating: false },
    children: [],
    open_subtasks: 0,
    activity: [],
    properties: [],
    ...overrides,
  };
}

function createServer(options = {}) {
  const nodes = (options.nodes || [makeNode()]).map((node) => clone(node));
  const state = {
    nodes: new Map(nodes.map((node) => [node.id, node])),
    fileRevisions: new Map(),
    revisionCounter: 1,
    writes: 0,
    snapshotCounter: 1,
    calls: [],
    previews: [],
    mutations: [],
    undo: [],
    redo: [],
    ledger: new Map(),
    scope: options.scope || "scope-1",
    editing: options.editing !== false,
    completeMethods: options.completeMethods !== false,
    workflowMethods: Boolean(options.workflowMethods),
    structureMethods: Boolean(options.structureMethods),
    retryScopeError: options.retryScopeError || null,
    viewFilter: options.viewFilter || null,
    viewNodes: options.viewNodes || null,
  };
  for (const node of nodes) {
    if (!state.fileRevisions.has(node.path)) {
      state.fileRevisions.set(node.path, fullRevision(state.revisionCounter, 128));
    }
  }
  function fileRevision(path) {
    return state.fileRevisions.get(path);
  }
  function bumpRevision() {
    state.revisionCounter += 1;
    const next = fullRevision(state.revisionCounter, 140);
    for (const path of state.fileRevisions.keys()) {
      state.fileRevisions.set(path, next);
    }
    state.snapshotCounter += 1;
    return next;
  }
  function applyBump(path) {
    state.revisionCounter += 1;
    const next = fullRevision(state.revisionCounter, 140);
    state.fileRevisions.set(path, next);
    state.snapshotCounter += 1;
    return next;
  }
  function publicNode(node) {
    const copy = clone(node);
    const unmanaged = Boolean(copy.unmanaged);
    delete copy.unmanaged;
    delete copy.hideDetailChildren;
    delete copy.responseKeyword;
    if (unmanaged) copy.id = null;
    return copy;
  }
  function detailFor(node) {
    const revision = fileRevision(node.path);
    const detail = {
      vault: "TestVault",
      node: publicNode(node),
      file: { path: node.path, revision },
      location: {
        path: node.path,
        line: node.line,
        byte_start: node.byte_start,
        byte_end: node.byte_end,
        level: node.level,
      },
      span: {
        byte_start: node.byte_start,
        byte_end: node.byte_end,
        subtree_byte_start: node.byte_start,
        subtree_byte_end: node.byte_end,
      },
      body: {
        byte_start: node.byte_start,
        byte_end: node.byte_end,
        line_start: node.line,
        line_end: node.line,
        length_bytes: 0,
      },
      tags: clone(node.tags || []),
      local_tags: clone(node.tags || []),
      properties: clone(node.properties || []),
      planning: [],
      checklists: [],
      relations: { outgoing: [], incoming: [] },
      activity: clone(node.activity || []),
      activity_recorded: (node.activity || []).length > 0,
      diagnostics: [],
      truncated: false,
    };
    if (!node.hideDetailChildren) {
      detail.workflow = clone(node.workflow);
      detail.lifecycle = clone(node.lifecycle);
      detail.children = clone(node.children || []);
      detail.open_subtasks =
        node.open_subtasks !== undefined
          ? node.open_subtasks
          : (node.children || []).filter((child) => !child.is_terminal).length;
    }
    return detail;
  }
  function validateTransition(command, body) {
    const node = state.nodes.get(body.id);
    if (!node) {
      return { error: rpcError(-32009, `node id not found: ${body.id}`) };
    }
    const revision = fileRevision(node.path);
    const expected = body.expected_revisions && body.expected_revisions[node.path];
    if (!expected || expected !== revision) {
      return {
        error: rpcError(-32003, "source revision changed; inspect the source again", {
          files: [node.path],
        }),
      };
    }
    if (
      typeof body.completed_at !== "string" ||
      !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(body.completed_at)
    ) {
      return {
        error: rpcError(
          -32602,
          "completed_at is required in YYYY-MM-DD HH:MM local time format"
        ),
      };
    }
    const complete = command === "node.complete";
    const action = complete ? "complete" : "reopen";
    if (node.lifecycle && node.lifecycle.habit) {
      return { error: rpcError(-32602, `habit tasks are not supported by ${action}`) };
    }
    if (node.lifecycle && node.lifecycle.repeating) {
      return { error: rpcError(-32602, `repeating tasks are not supported by ${action}`) };
    }
    const workflow = node.workflow;
    if (!workflow || workflow.supported === false) {
      return {
        error: rpcError(-32602, "file has an unsupported or ambiguous workflow declaration"),
      };
    }
    if (complete && node.is_terminal) {
      return {
        error: rpcError(
          -32602,
          `cannot complete task already in terminal state "${node.keyword}"`
        ),
      };
    }
    if (!complete && !node.is_terminal) {
      return {
        error: rpcError(
          -32602,
          `cannot reopen task already in active state "${node.keyword}"`
        ),
      };
    }
    const allowed = complete ? workflow.terminal : workflow.active;
    const role = complete ? "terminal states" : "active states";
    const targetState =
      body.state !== undefined && body.state !== null
        ? String(body.state)
        : allowed.length === 1
          ? allowed[0]
          : null;
    if (!targetState) {
      return {
        error: rpcError(
          -32602,
          `ambiguous ${complete ? "completion" : "reopen"} state: workflow declares multiple ${role} (${allowed.join(", ")}); specify one explicitly`
        ),
      };
    }
    if (!allowed.includes(targetState)) {
      const wrong = workflow.active.includes(targetState) ? "active" : "terminal";
      return {
        error: rpcError(
          -32602,
          `cannot ${action} with ${wrong} state "${targetState}"; declared ${role}: ${allowed.join(", ")}`
        ),
      };
    }
    return {
      ok: true,
      node,
      complete,
      targetState,
      changed: targetState !== node.keyword,
      revision,
      path: node.path,
    };
  }
  function validateWorkflowState(body) {
    const node = state.nodes.get(body.id);
    if (!node) return { error: rpcError(-32009, `node id not found: ${body.id}`) };
    const revision = fileRevision(node.path);
    const expected = body.expected_revisions && body.expected_revisions[node.path];
    if (!expected || expected !== revision) {
      return {
        error: rpcError(-32003, "source revision changed; inspect the source again", {
          files: [node.path],
        }),
      };
    }
    const workflow = node.workflow;
    if (!workflow || workflow.supported === false) {
      return { error: rpcError(-32602, "file has an unsupported workflow declaration") };
    }
    const declared = [...(workflow.active || []), ...(workflow.terminal || [])];
    const requested = String(body.state || "");
    if (!requested || !declared.includes(requested)) {
      return {
        error: rpcError(
          -32602,
          `unknown workflow state "${requested}"; declared workflow states: ${declared.join(", ")}`
        ),
      };
    }
    return {
      ok: true,
      node,
      path: node.path,
      revision,
      targetState: requested,
      changed: node.keyword !== requested,
    };
  }
  function validateSetParent(body) {
    const node = state.nodes.get(body.id);
    const parent = state.nodes.get(body.parent);
    if (!node) return { error: rpcError(-32009, `node id not found: ${body.id}`) };
    if (!parent) return { error: rpcError(-32009, `parent id not found: ${body.parent}`) };
    if (parent.id === node.id) {
      return { error: rpcError(-32602, "node cannot be its own parent") };
    }
    if (parent.path !== node.path) {
      return { error: rpcError(-32602, "parent must be in the same file") };
    }
    const revision = fileRevision(node.path);
    const expected = body.expected_revisions && body.expected_revisions[node.path];
    if (!expected || expected !== revision) {
      return {
        error: rpcError(-32003, "source revision changed; inspect the source again", {
          files: [node.path],
        }),
      };
    }
    return {
      ok: true,
      node,
      parent,
      path: node.path,
      revision,
      changed: node.parent_id !== parent.id,
    };
  }
  function mutationPreview(command, body) {
    const checked =
      command === "node.set_workflow_state"
        ? validateWorkflowState(body)
        : validateSetParent(body);
    if (checked.error) return checked.error;
    const after = checked.changed
      ? fullRevision(state.revisionCounter + 1, 140)
      : checked.revision;
    return {
      command,
      changed: checked.changed,
      id: checked.node.id,
      ...(command === "node.set_parent" ? { parent: checked.parent.id } : {}),
      files: [
        {
          path: checked.path,
          revision: checked.revision,
          after_revision: after,
          changed: checked.changed,
          hunks: [],
        },
      ],
    };
  }
  function applyMutationCommand(command, params) {
    if (params.retry_scope !== state.scope) {
      return rpcError(-32004, "retry scope does not match");
    }
    if (typeof params.retry_key !== "string" || !params.retry_key) {
      return rpcError(-32602, "retry_key is required");
    }
    const body = { ...params };
    delete body.retry_scope;
    delete body.retry_key;
    delete body.actor_label;
    const fingerprint = JSON.stringify({ command, body });
    const prior = state.ledger.get(params.retry_key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        return rpcError(-32004, "retry key already used for a different request");
      }
      if (prior.error) return prior.error;
      return rpcResponse(prior.result);
    }
    const checked =
      command === "node.set_workflow_state"
        ? validateWorkflowState(body)
        : validateSetParent(body);
    if (checked.error) {
      state.ledger.set(params.retry_key, { fingerprint, error: checked.error });
      return checked.error;
    }
    const node = checked.node;
    const beforeRevision = checked.revision;
    let afterRevision = beforeRevision;
    if (command === "node.set_workflow_state") {
      const previous = node.keyword;
      let afterKeyword = previous;
      let beforeTerminal = node.is_terminal;
      let afterTerminal = node.is_terminal;
      if (checked.changed) {
        afterRevision = applyBump(checked.path);
        afterKeyword = checked.targetState;
        beforeTerminal = (node.workflow.terminal || []).includes(previous);
        afterTerminal = (node.workflow.terminal || []).includes(afterKeyword);
        node.keyword = afterKeyword;
        node.is_terminal = afterTerminal;
        state.writes += 1;
        state.undo.push({
          id: node.id,
          command,
          path: checked.path,
          beforeRevision,
          afterRevision,
          before: { keyword: previous, is_terminal: beforeTerminal },
          after: { keyword: afterKeyword, is_terminal: afterTerminal },
          files: [
            {
              path: checked.path,
              before_revision: beforeRevision,
              after_revision: afterRevision,
              changed: true,
            },
          ],
        });
        state.redo.length = 0;
      }
      const result = {
        changed: checked.changed,
        id: node.id,
        path: checked.path,
        previous_state: previous,
        state: afterKeyword,
        revision: afterRevision,
        files: [
          {
            path: checked.path,
            before_revision: beforeRevision,
            after_revision: afterRevision,
            changed: checked.changed,
          },
        ],
        actor: "shared-rpc-credential",
        actor_label: params.actor_label || null,
      };
      if (checked.changed) result.undo_token = `undo-${state.writes}`;
      state.ledger.set(params.retry_key, { fingerprint, result });
      return rpcResponse(result);
    }
    if (checked.changed) {
      afterRevision = applyBump(checked.path);
      node.parent_id = checked.parent.id;
      node.level = Number(checked.parent.level || 1) + 1;
      state.writes += 1;
    }
    const result = {
      changed: checked.changed,
      id: node.id,
      path: checked.path,
      parent: checked.parent.id,
      revision: afterRevision,
      files: [
        {
          path: checked.path,
          before_revision: beforeRevision,
          after_revision: afterRevision,
          changed: checked.changed,
        },
      ],
      actor: "shared-rpc-credential",
      actor_label: params.actor_label || null,
    };
    state.ledger.set(params.retry_key, { fingerprint, result });
    return rpcResponse(result);
  }
  function previewResult(command, body) {
    const checked = validateTransition(command, body);
    if (checked.error) return checked.error;
    const after = checked.changed
      ? fullRevision(state.revisionCounter + 1, 140)
      : checked.revision;
    const node = checked.node;
    return rpcResponse({
      command,
      changed: checked.changed,
      files: [
        {
          path: checked.path,
          current_revision: checked.revision,
          after_revision: after,
          changed: checked.changed,
          hunks: checked.changed
            ? [
                {
                  before_start: node.byte_start,
                  before_end: node.byte_end,
                  after_start: node.byte_start,
                  after_end: node.byte_start + checked.targetState.length,
                  before: `* ${node.keyword} ${node.title}\n`,
                  after: `* ${checked.targetState} ${node.title}\n`,
                },
              ]
            : [],
        },
      ],
    });
  }
  function applyTransition(command, params) {
    if (params.retry_scope !== state.scope) {
      return rpcError(-32004, "retry scope does not match");
    }
    if (typeof params.retry_key !== "string" || !params.retry_key) {
      return rpcError(-32602, "retry_key is required");
    }
    const body = { ...params };
    delete body.retry_scope;
    delete body.retry_key;
    delete body.actor_label;
    const fingerprint = JSON.stringify(body);
    const prior = state.ledger.get(params.retry_key);
    if (prior) {
      if (prior.fingerprint !== fingerprint) {
        return rpcError(-32004, "retry key already used for a different request");
      }
      if (prior.error) return prior.error;
      return rpcResponse(prior.result);
    }
    const checked = validateTransition(command, body);
    if (checked.error) {
      state.ledger.set(params.retry_key, { fingerprint, error: checked.error });
      return checked.error;
    }
    const node = checked.node;
    const beforeState = node.keyword;
    let afterRevision = checked.revision;
    if (checked.changed) {
      afterRevision = applyBump(checked.path);
      node.keyword = checked.targetState;
      node.is_terminal = node.workflow.terminal.includes(checked.targetState);
      const orgStamp = `[${body.completed_at.slice(0, 10)} Sun ${body.completed_at.slice(11)}]`;
      if (command === "node.complete") {
        node.closed = orgStamp;
      } else {
        node.closed = null;
      }
      node.activity = [
        {
          kind: "state_log",
          timestamp: body.completed_at,
          text: `State "${checked.targetState}" from "${beforeState}" ${orgStamp}`,
        },
        ...(node.activity || []),
      ];
      state.writes += 1;
      const entry = {
        id: node.id,
        command,
        path: checked.path,
        beforeRevision: checked.revision,
        afterRevision,
        before: { keyword: beforeState, is_terminal: node.workflow.terminal.includes(beforeState) },
        after: { keyword: checked.targetState, is_terminal: node.is_terminal },
        files: [
          {
            path: checked.path,
            before_revision: checked.revision,
            after_revision: afterRevision,
            changed: true,
          },
        ],
      };
      state.undo.push(entry);
      state.redo.length = 0;
    }
    const result = {
      changed: checked.changed,
      id: node.id,
      path: checked.path,
      previous_state: beforeState,
      state: node.keyword,
      revision: afterRevision,
      files: [
        {
          path: checked.path,
          before_revision: checked.revision,
          after_revision: afterRevision,
          changed: checked.changed,
        },
      ],
      actor: "shared-rpc-credential",
      actor_label: params.actor_label || null,
    };
    if (checked.changed) result.undo_token = `undo-${state.writes}`;
    state.ledger.set(params.retry_key, { fingerprint, result });
    return rpcResponse(result);
  }
  function historyStep(undo, params) {
    if (params && params.retry_scope && params.retry_scope !== state.scope) {
      return rpcError(-32004, "retry scope does not match");
    }
    const stack = undo ? state.undo : state.redo;
    if (stack.length === 0) {
      return rpcError(-32602, undo ? "nothing to undo" : "nothing to redo");
    }
    const entry = stack[stack.length - 1];
    const expected = undo ? entry.afterRevision : entry.beforeRevision;
    const current = fileRevision(entry.path);
    if (current !== expected) {
      return rpcError(
        -32003,
        `cannot ${undo ? "undo" : "redo"}; files changed externally: ${entry.path}`,
        { files: [entry.path] }
      );
    }
    const node = state.nodes.get(entry.id);
    const target = undo ? entry.before : entry.after;
    const targetRevision = undo ? entry.beforeRevision : entry.afterRevision;
    node.keyword = target.keyword;
    node.is_terminal = target.is_terminal;
    state.fileRevisions.set(entry.path, targetRevision);
    state.revisionCounter += 1;
    state.snapshotCounter += 1;
    state.writes += 1;
    stack.pop();
    (undo ? state.redo : state.undo).push(entry);
    return rpcResponse({
      changed: true,
      files: [
        {
          path: entry.path,
          before_revision: current,
          after_revision: targetRevision,
          changed: true,
        },
      ],
      actor: "shared-rpc-credential",
      actor_label: params && params.actor_label ? params.actor_label : null,
    });
  }
  async function handle(request) {
    state.calls.push({
      method: request.method,
      params: request.params ? clone(request.params) : null,
    });
    switch (request.method) {
      case "system.ping":
        return rpcResponse({ status: "ok" });
      case "system.commands":
        return rpcResponse({
          commands: [
            "node.create",
            "node.set_workflow_state",
            "node.set_parent",
            "node.set_rank",
            "relationship.add",
            "node.edit_title",
            "node.archive",
            "node.delete",
          ],
        });
      case "system.capabilities": {
        const methods = [
          "system.capabilities",
          "view.query",
          "node.detail",
          "search.query",
          "diagnostics.list",
        ];
        if (state.editing) {
          methods.push("mutations.retry_scope", "node.edit_title", "command.preview", "history.undo", "history.redo");
          if (state.completeMethods) methods.push("node.complete", "node.reopen");
          if (state.workflowMethods) methods.push("node.set_workflow_state");
          if (state.structureMethods) methods.push("node.set_parent");
        }
        return rpcResponse({
          protocol_version: 1,
          vault: "TestVault",
          vault_id: "vault-complete",
          editing: state.editing,
          previews: state.editing,
          undo: state.editing,
          methods,
          limits: { view_page_default: 50, history_entries: 200, history_bytes: 20971520 },
        });
      }
      case "mutations.retry_scope":
        if (!state.editing) return rpcError(-32601, "method not found");
        if (state.retryScopeError) {
          return rpcError(
            state.retryScopeError.code || -32006,
            state.retryScopeError.message || "retry scope unavailable"
          );
        }
        return rpcResponse({ retry_scope: state.scope });
      case "diagnostics.list":
        return rpcResponse({
          vault: "TestVault",
          coordination_checked: true,
          count: 0,
          diagnostics: [],
        });
      case "view.query": {
        const all = state.viewNodes
          ? state.viewNodes.map((id) => state.nodes.get(id)).filter(Boolean)
          : Array.from(state.nodes.values());
        const visible = state.viewFilter ? all.filter((node) => state.viewFilter(node, state)) : all;
        return rpcResponse({
          view: request.params && request.params.view,
          label: "List",
          layout: request.params && request.params.view === "board" ? "board" : "list",
          query: "kind:task archived:false",
          today: "2026-12-27",
          known_revision: `snap-${state.snapshotCounter}`,
          snapshot_revision: `snap-${state.snapshotCounter}`,
          files: Array.from(state.fileRevisions.entries()).map(([path, revision]) => ({ path, revision })),
          total: visible.length,
          offset: 0,
          limit: 50,
          returned: visible.length,
          has_more: false,
          next_cursor: null,
          grouped: true,
          groups: [{ label: "Tasks", total: visible.length, nodes: visible.map((node) => publicNode(node)) }],
        });
      }
      case "node.detail": {
        const params = request.params || {};
        let node = params.id ? state.nodes.get(params.id) : null;
        if (!node && params.key) {
          node =
            Array.from(state.nodes.values()).find(
              (candidate) => candidate && candidate.exp_key === params.key
            ) || null;
        }
        if (!node) {
          const selector = params.id || params.key;
          return rpcError(-32009, `node not found: ${selector}`, {
            kind: params.id ? "id" : "key",
            selector,
          });
        }
        return rpcResponse(detailFor(node));
      }
      case "command.preview": {
        const params = request.params || {};
        if (!state.editing) return rpcError(-32601, "method not found");
        if (
          params.command !== "node.complete" &&
          params.command !== "node.reopen" &&
          params.command !== "node.set_workflow_state" &&
          params.command !== "node.set_parent"
        ) {
          return rpcError(-32602, "unregistered command method");
        }
        if (params.command === "node.set_workflow_state" && !state.workflowMethods) {
          return rpcError(-32602, "unregistered command method");
        }
        if (params.command === "node.set_parent" && !state.structureMethods) {
          return rpcError(-32602, "unregistered command method");
        }
        state.previews.push(clone(params));
        const body = params.params || {};
        if (
          Object.prototype.hasOwnProperty.call(body, "retry_key") ||
          Object.prototype.hasOwnProperty.call(body, "retry_scope")
        ) {
          return rpcError(-32602, "preview must not contain a retry envelope");
        }
        if (params.command === "node.set_workflow_state" || params.command === "node.set_parent") {
          const previewed = mutationPreview(params.command, body);
          return typeof previewed.json === "function" ? previewed : rpcResponse(previewed);
        }
        return previewResult(params.command, body);
      }
      case "node.set_workflow_state":
      case "node.set_parent": {
        state.mutations.push({ method: request.method, params: clone(request.params || {}) });
        return applyMutationCommand(request.method, request.params || {});
      }
      case "node.complete":
      case "node.reopen": {
        state.mutations.push({ method: request.method, params: clone(request.params || {}) });
        return applyTransition(request.method, request.params || {});
      }
      case "node.edit_title":
        return rpcError(-32602, "title editing not used in this fixture");
      case "history.undo":
        return historyStep(true, request.params || {});
      case "history.redo":
        return historyStep(false, request.params || {});
      default:
        return rpcError(-32601, "method not found");
    }
  }
  return { state, handle, bumpRevision };
}

function createGate(method, mode) {
  let enter;
  let release;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  const released = new Promise((resolve) => {
    release = resolve;
  });
  return { method, mode, used: false, entered, released, enter, release };
}

function createClient(server, options = {}) {
  const gates = options.gates || [];
  const failures = options.failures || [];
  const sent = [];
  return {
    sent,
    failures,
    async fetch(url, init) {
      const request = JSON.parse(init.body);
      sent.push({ method: request.method, params: request.params ? clone(request.params) : null });
      const failure = failures.find((entry) => entry.method === request.method && !entry.used);
      if (failure) {
        failure.used = true;
        if (failure.afterWrite) {
          await server.handle(request);
          throw new Error(failure.message || "network error");
        }
        if (failure.status) {
          return {
            ok: false,
            status: failure.status,
            async json() {
              return {};
            },
          };
        }
        if (failure.transport) throw new Error(failure.message || "network error");
        return rpcError(failure.code, failure.message, failure.data);
      }
      const gate = gates.find((entry) => entry.method === request.method && !entry.used);
      if (gate) gate.used = true;
      if (gate && gate.mode === "before") {
        gate.enter();
        await gate.released;
      }
      if (gate && gate.mode === "after") {
        const response = await server.handle(request);
        gate.enter();
        await gate.released;
        return response;
      }
      return server.handle(request);
    },
  };
}

function createClock() {
  let now = 0;
  let nextTimer = 1;
  const tasks = new Map();
  return {
    setTimeout(callback, milliseconds) {
      const id = nextTimer;
      nextTimer += 1;
      tasks.set(id, { callback, at: now + Math.max(0, Number(milliseconds) || 0) });
      return id;
    },
    clearTimeout(id) {
      tasks.delete(id);
    },
    advance(milliseconds) {
      now += milliseconds;
      const due = Array.from(tasks.entries())
        .filter(([, task]) => task.at <= now)
        .sort((left, right) => left[1].at - right[1].at);
      for (const [id, task] of due) {
        if (!tasks.has(id)) continue;
        tasks.delete(id);
        task.callback();
      }
    },
  };
}

async function settle() {
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
}

function setup(server, options = {}) {
  const doc = new FakeDocument();
  const clock = createClock();
  const client = createClient(server, options);
  let retryCounter = 0;
  const listeners = new Map();
  const historyCalls = [];
  const pathname = options.pathname || "/";
  const location = {
    origin: "http://127.0.0.1:4321",
    pathname,
    search: "",
    href: `http://127.0.0.1:4321${pathname}`,
  };
  const updateLocation = (url) => {
    const text = String(url);
    const index = text.indexOf("?");
    location.pathname = index < 0 ? text : text.slice(0, index);
    location.search = index < 0 ? "" : text.slice(index);
    location.href = `${location.origin}${text}`;
  };
  const win = {
    navigator: {
      platform: "MacIntel",
      clipboard: {
        writes: [],
        async writeText(value) {
          win.navigator.clipboard.writes.push(value);
        },
      },
    },
    crypto: {
      randomUUID: () => {
        retryCounter += 1;
        return `retry-${retryCounter}`;
      },
    },
    location,
    historyCalls,
    history: {
      pushState(state, title, url) {
        historyCalls.push({ type: "pushState", url });
        updateLocation(url);
      },
      replaceState(state, title, url) {
        historyCalls.push({ type: "replaceState", url });
        updateLocation(url);
      },
    },
    addEventListener(type, listener) {
      const list = listeners.get(type) || [];
      list.push(listener);
      listeners.set(type, list);
    },
    emit(type, event) {
      for (const listener of (listeners.get(type) || []).slice()) listener(event || { type });
    },
  };
  if (typeof options.innerWidth === "number") win.innerWidth = options.innerWidth;
  if (options.storage) win.localStorage = options.storage;
  const app = createApp({
    document: doc,
    window: win,
    fetch: client.fetch,
    schedule: () => ({ callback: () => {} }),
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: () => new Date(2026, 11, 27, 12, 0, 0),
  });
  return { doc, app, client, clock, win, server };
}

async function connect(harness) {
  harness.doc.byId("token").value = "secret-token";
  await harness.doc.byId("connect").click();
  await settle();
  await settle();
}

function keydown(doc, target, code, extras = {}) {
  const event = {
    type: "keydown",
    target,
    code,
    key: extras.key || "",
    keyCode: extras.keyCode || 0,
    ctrlKey: Boolean(extras.ctrlKey),
    metaKey: Boolean(extras.metaKey),
    altKey: Boolean(extras.altKey),
    shiftKey: Boolean(extras.shiftKey),
    repeat: Boolean(extras.repeat),
    isComposing: Boolean(extras.isComposing),
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    getModifierState: extras.getModifierState,
  };
  doc.emit("keydown", event);
  return event;
}

function countSent(client, method) {
  return client.sent.filter((entry) => entry.method === method).length;
}

function findById(root, id) {
  return allElements(root, (element) => element && element.id === id)[0] || null;
}

function sentOf(client, method) {
  return client.sent.filter((entry) => entry.method === method);
}

function lifecycleFeedback(doc) {
  return doc.byId("lifecycle-feedback") || allElements(
    doc.byId("banner-region"),
    (element) => element.getAttribute && element.getAttribute("id") === "lifecycle-feedback"
  )[0];
}

test("registry, key contexts, palette, help and command line expose explicit Complete and Reopen actions", () => {
  const registry = Commands.createRegistry();
  const complete = registry.get("node.complete");
  const reopen = registry.get("node.reopen");
  assert.equal(complete.title, "Complete task");
  assert.equal(reopen.title, "Reopen task");
  assert.equal(complete.mutation, true);
  assert.equal(reopen.mutation, true);
  const keymap = Keys.createKeymap({ registry, platform: "mac" });
  const effective = keymap.effective();
  assert.equal(
    effective.find((binding) => binding.chord === "x" && binding.scope === "view").commandId,
    "selection.toggle"
  );
  assert.equal(
    effective.find((binding) => binding.chord === "x" && binding.scope === "task").commandId,
    "node.complete"
  );
  assert.equal(
    keymap.effective().some((binding) => binding.commandId === "node.reopen" && binding.chord === "x"),
    false
  );
  const context = {
    connected: true,
    stale: false,
    readOnly: false,
    conflict: false,
    capabilities: {
      complete: true,
      palette: true,
      commandLine: true,
      help: true,
      navigation: true,
      selection: true,
      visual: true,
    },
    layout: "list",
    surface: "detail",
    viewId: "view-1",
    ids: ["task-1"],
    activeId: "task-1",
    selectedIds: [],
    anchorId: null,
    hasSelection: false,
    hasSelectionAnchor: false,
    hasTarget: true,
    targetIds: ["task-1"],
    hasView: true,
    undoAvailable: false,
    redoAvailable: false,
    viewDirty: false,
    editorActive: false,
    dragging: false,
    filterOpen: false,
    frozenTargets: false,
  };
  const paletteComplete = Palette.buildPaletteResults({
    registry,
    keymap,
    context,
    input: "complete",
    recents: [],
    platform: "mac",
  });
  assert.ok(
    paletteComplete.visibleItems.some(
      (item) => item.commandId === "node.complete" && item.title === "Complete task" && item.enabled
    )
  );
  const paletteReopen = Palette.buildPaletteResults({
    registry,
    keymap,
    context,
    input: "reopen",
    recents: [],
    platform: "mac",
  });
  assert.ok(
    paletteReopen.visibleItems.some(
      (item) => item.commandId === "node.reopen" && item.title === "Reopen task" && item.enabled
    )
  );
  const help = Help.buildHelpModel({ registry, keymap, context });
  assert.ok(help.entries.some((entry) => entry.commandId === "node.complete" && entry.keys.includes("x")));
  assert.ok(help.entries.some((entry) => entry.commandId === "node.reopen"));
  assert.deepEqual(Commands.parseCommandLine(":complete"), {
    kind: "command",
    commandId: "node.complete",
  });
  assert.deepEqual(Commands.parseCommandLine(":reopen"), {
    kind: "command",
    commandId: "node.reopen",
  });
});

test("detail x completes through preview and apply, refreshes detail, records undoable history and toast undo restores state", async () => {
  const revision = fullRevision(1, 128);
  const server = createServer({
    nodes: [makeNode({ id: "task-1", title: "Task one", keyword: "TODO", path: "tasks.org" })],
  });
  assert.equal(server.state.fileRevisions.get("tasks.org"), revision);
  const harness = setup(server, { pathname: "/tasks/task-1" });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.byId("view");
  assert.ok(allText(view).includes("Task one"));
  assert.ok(app.engine.getContext().targetKind === "task");

  const x = keydown(doc, view, "KeyX", { key: "x" });
  assert.equal(x.defaultPrevented, true);
  await settle();
  await settle();
  await settle();

  const preview = sentOf(client, "command.preview")[0];
  assert.equal(preview.params.command, "node.complete");
  assert.deepEqual(preview.params.params, {
    id: "task-1",
    expected_revisions: { "tasks.org": revision },
    completed_at: "2026-12-27 12:00",
    state: "DONE",
  });
  assert.equal(Object.prototype.hasOwnProperty.call(preview.params.params, "retry_key"), false);
  const apply = sentOf(client, "node.complete")[0];
  assert.equal(apply.params.retry_scope, "scope-1");
  assert.match(apply.params.retry_key, /^retry-/);
  assert.equal(apply.params.id, "task-1");
  assert.equal(apply.params.state, "DONE");
  assert.deepEqual(apply.params.expected_revisions, { "tasks.org": revision });
  assert.equal(apply.params.actor_label, "browser-preview");
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.nodes.get("task-1").keyword, "DONE");
  assert.equal(app.state.detail.model.keyword, "DONE");
  assert.equal(app.state.detail.model.state.isTerminal, true);
  assert.ok(allText(view).includes("DONE"));
  assert.match(doc.byId("announcer").textContent, /Completed “Task one”/);
  assert.equal(lifecycleFeedback(doc).hidden, false);
  assert.equal(lifecycleFeedback(doc).getAttribute("data-kind"), "success");
  assert.equal(lifecycleFeedback(doc).textContent, "Completed “Task one”.");
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(app.state.history.peekUndo().command, "node.complete");
  assert.equal(app.state.history.peekUndo().targetId, "task-1");
  assert.ok(doc.activeElement.classList.contains("exp-detail-title"));
  const toast = byClass(doc.byId("toast-viewport"), "exp-toast")[0];
  assert.ok(toast);
  assert.match(allText(toast), /Completed “Task one”/);
  assert.match(allText(toast), /State TODO → DONE/);
  const undo = byClass(toast, "exp-toast-action")[0];
  assert.ok(undo);
  assert.equal(undo.textContent, "Undo");

  await undo.click();
  await settle();
  await settle();
  await settle();
  assert.equal(countSent(client, "history.undo"), 1);
  assert.equal(server.state.nodes.get("task-1").keyword, "TODO");
  assert.equal(app.state.detail.model.keyword, "TODO");
  assert.ok(allText(view).includes("TODO"));
  assert.equal(app.state.history.undoCount(), 0);
  assert.equal(app.state.history.redoCount(), 1);
  assert.match(doc.byId("history-feedback").textContent, /Undid Complete task/);
  assert.equal(byClass(doc.byId("toast-viewport"), "exp-toast").length, 0);

  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  await settle();
  await settle();
  assert.equal(sentOf(client, "node.complete").length, 2);
  assert.equal(sentOf(client, "command.preview").length, 2);
  assert.equal(server.state.nodes.get("task-1").keyword, "DONE");
  assert.equal(app.state.history.undoCount(), 1);
  assert.equal(app.state.history.redoCount(), 0);
});

test("detail x reopens a terminal task through node.reopen with refreshed state and undo history", async () => {
  const workflow = {
    supported: true,
    declaration: "#+TODO: TODO NEXT | DONE CANCELLED",
    active: ["TODO", "NEXT"],
    terminal: ["DONE", "CANCELLED"],
  };
  const server = createServer({
    nodes: [
      makeNode({
        id: "task-1",
        title: "Done task",
        keyword: "DONE",
        workflow,
      }),
    ],
  });
  const harness = setup(server, { pathname: "/tasks/task-1" });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.byId("view");
  assert.ok(allText(view).includes("DONE"));
  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  await settle();
  await settle();
  const preview = sentOf(client, "command.preview")[0];
  assert.equal(preview.params.command, "node.reopen");
  assert.deepEqual(preview.params.params, {
    id: "task-1",
    expected_revisions: { "tasks.org": fullRevision(1, 128) },
    completed_at: "2026-12-27 12:00",
    state: "TODO",
  });
  const apply = sentOf(client, "node.reopen")[0];
  assert.equal(apply.params.state, "TODO");
  assert.equal(server.state.nodes.get("task-1").keyword, "TODO");
  assert.equal(app.state.detail.model.keyword, "TODO");
  assert.match(doc.byId("announcer").textContent, /Reopened “Done task”/);
  assert.equal(app.state.history.peekUndo().command, "node.reopen");
  assert.equal(app.state.history.peekUndo().label, "Reopen task");
  const toast = byClass(doc.byId("toast-viewport"), "exp-toast")[0];
  assert.match(allText(toast), /Reopened “Done task”/);
  assert.equal(sentOf(client, "node.complete").length, 0);
});

test("peek x completes and reopens with refreshed peek content and preserved focus", async () => {
  const server = createServer({
    nodes: [makeNode({ id: "task-1", title: "Peek task", keyword: "TODO" })],
  });
  const harness = setup(server, { pathname: "/tasks" });
  const { doc, app, client } = harness;
  await connect(harness);
  const row = byClass(doc.byId("view"), "node")[0];
  assert.ok(row);
  await row.click();
  await settle();
  keydown(doc, doc.byId("view"), "Space", { key: " " });
  await settle();
  await settle();
  assert.equal(app.state.peekOpen, true);
  const peek = () => byClass(doc.byId("peek-region"), "exp-peek")[0];
  assert.ok(peek());
  assert.ok(allText(peek()).includes("TODO"));
  keydown(doc, peek(), "KeyX", { key: "x" });
  await settle();
  await settle();
  await settle();
  assert.equal(sentOf(client, "command.preview")[0].params.command, "node.complete");
  assert.equal(server.state.nodes.get("task-1").keyword, "DONE");
  assert.equal(app.state.peekOpen, true);
  assert.ok(allText(peek()).includes("DONE"));
  assert.equal(
    app.state.workspace.nodes.find((node) => node.id === "task-1").keyword,
    "DONE"
  );
  assert.ok(countSent(client, "view.query") >= 2);
  assert.equal(app.state.selectedKey.includes("tasks.org"), true);
  assert.equal(
    doc.activeElement === peek() ||
      doc.activeElement === byClass(peek(), "exp-peek-title")[0],
    true
  );
  assert.equal(app.state.history.undoCount(), 1);

  keydown(doc, peek(), "KeyX", { key: "x" });
  await settle();
  await settle();
  await settle();
  assert.equal(sentOf(client, "node.reopen").length, 1);
  assert.equal(sentOf(client, "node.reopen")[0].params.state, "TODO");
  assert.equal(server.state.nodes.get("task-1").keyword, "TODO");
  assert.ok(allText(peek()).includes("TODO"));
  assert.equal(
    app.state.workspace.nodes.find((node) => node.id === "task-1").keyword,
    "TODO"
  );
  assert.ok(countSent(client, "view.query") >= 3);
  assert.equal(app.state.history.undoCount(), 2);
  assert.equal(app.state.history.peekUndo().command, "node.reopen");
});

test("x on list rows and board cards selects the row without completing; completion works from peek", async () => {
  const server = createServer({
    nodes: [makeNode({ id: "task-1", title: "Selectable task", keyword: "TODO" })],
  });
  const harness = setup(server, { pathname: "/tasks" });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.byId("view");
  const row = byClass(view, "node")[0];
  assert.ok(row);
  await row.click();
  await settle();
  await view.focus();
  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  assert.equal(app.state.selectedKeys.includes("task-1"), true);
  assert.equal(sentOf(client, "command.preview").length, 0);
  assert.equal(sentOf(client, "node.complete").length, 0);
  assert.equal(server.state.writes, 0);
  const boardTab = doc
    .byId("tabs")
    .children.find((button) => button.textContent === "Board");
  await boardTab.click();
  await settle();
  await settle();
  const card = byClass(view, "exp-board-card")[0];
  assert.ok(card);
  await card.click();
  const beforeBoardSelect = app.state.selectedKeys.includes("task-1");
  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  assert.equal(
    app.state.selectedKeys.includes("task-1"),
    !beforeBoardSelect,
    "x on a board card toggles row selection"
  );
  assert.equal(sentOf(client, "command.preview").length, 0);
  assert.equal(sentOf(client, "node.complete").length, 0);
  assert.equal(server.state.writes, 0);
});

test("custom workflows resolve completion terminal states and reopen states from LOGBOOK activity", async () => {
  const custom = {
    supported: true,
    declaration: "#+TODO: INBOX OPEN REVIEW | SHIPPED REJECTED",
    active: ["INBOX", "OPEN", "REVIEW"],
    terminal: ["SHIPPED", "REJECTED"],
  };
  const server = createServer({
    nodes: [
      makeNode({
        id: "task-1",
        title: "Custom task",
        keyword: "OPEN",
        workflow: custom,
      }),
    ],
  });
  const harness = setup(server, { pathname: "/tasks/task-1" });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.byId("view");
  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  await settle();
  await settle();
  const completePreview = sentOf(client, "command.preview")[0];
  assert.equal(completePreview.params.command, "node.complete");
  assert.equal(completePreview.params.params.state, "SHIPPED");
  assert.equal(server.state.nodes.get("task-1").keyword, "SHIPPED");
  assert.equal(app.state.detail.model.keyword, "SHIPPED");

  const node = server.state.nodes.get("task-1");
  node.activity = [
    {
      kind: "state_log",
      timestamp: "2026-12-27 09:00",
      text: 'State "SHIPPED" from "REVIEW" [2026-12-27 Sun 09:00]',
    },
    {
      kind: "state_log",
      timestamp: "2026-12-26 09:00",
      text: 'State "REVIEW" from "OPEN" [2026-12-26 Sat 09:00]',
    },
  ];
  await app.reloadCurrentRoute();
  await settle();
  await settle();
  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  await settle();
  await settle();
  const reopenPreview = sentOf(client, "command.preview")[1];
  assert.equal(reopenPreview.params.command, "node.reopen");
  assert.equal(reopenPreview.params.params.state, "REVIEW");
  assert.equal(server.state.nodes.get("task-1").keyword, "REVIEW");
  assert.equal(app.state.detail.model.keyword, "REVIEW");

  const workspace = require("./workspace.js");
  const reopened = workspace.resolveLifecycle(
    {
      node: { keyword: "SHIPPED", is_terminal: true, title: "No log" },
      keyword: "SHIPPED",
      state: { keyword: "SHIPPED", isTerminal: true },
      workflow: custom,
      lifecycle: { habit: false, repeating: false },
      children: [],
      openSubtasks: 0,
      activity: [],
      raw: { activity: [] },
    },
    "reopen"
  );
  assert.equal(reopened.ok, true);
  assert.equal(reopened.state, "OPEN");
  assert.equal(reopened.command, "node.reopen");
});

test("explicit Complete and Reopen commands report terminal and active mismatches with zero writes", async () => {
  const server = createServer({
    nodes: [makeNode({ id: "task-1", title: "Active task", keyword: "TODO" })],
  });
  const harness = setup(server, { pathname: "/tasks/task-1" });
  const { doc, app, client } = harness;
  await connect(harness);
  const activeTarget = app.engine.targetFor("node.complete", 1);

  const reopenActive = await app.executeCommand("node.reopen", activeTarget, {
    source: "palette",
  });
  await settle();
  assert.equal(reopenActive.kind, "disabled");
  assert.match(reopenActive.reason, /Cannot reopen task already in active state "TODO"/);
  assert.match(doc.byId("announcer").textContent, /Cannot reopen task already in active state "TODO"/);
  assert.equal(lifecycleFeedback(doc).getAttribute("data-kind"), "danger");
  assert.equal(sentOf(client, "command.preview").length, 0);
  assert.equal(sentOf(client, "node.complete").length, 0);
  assert.equal(sentOf(client, "node.reopen").length, 0);
  assert.equal(server.state.writes, 0);

  const completed = await app.executeCommand("node.complete", activeTarget, {
    source: "palette",
  });
  await settle();
  await settle();
  await settle();
  assert.equal(completed.kind, "confirmed");
  assert.equal(server.state.nodes.get("task-1").keyword, "DONE");
  assert.equal(sentOf(client, "node.complete").length, 1);

  const terminalTarget = app.engine.targetFor("node.complete", 1);
  const completeTerminal = await app.executeCommand("node.complete", terminalTarget, {
    source: "palette",
  });
  await settle();
  assert.equal(completeTerminal.kind, "disabled");
  assert.match(completeTerminal.reason, /Cannot complete task already in terminal state "DONE"/);
  assert.match(doc.byId("announcer").textContent, /Cannot complete task already in terminal state "DONE"/);
  assert.equal(sentOf(client, "command.preview").length, 1);
  assert.equal(sentOf(client, "node.complete").length, 1);
  assert.equal(sentOf(client, "node.reopen").length, 0);
  assert.equal(server.state.writes, 1);
});

test("repeating and habit tasks refuse plain completion with readable reasons and zero RPCs", async () => {
  const cases = [
    [
      "repeating",
      makeNode({
        id: "task-1",
        title: "Repeating task",
        scheduled: "<2026-12-21 Mon +1w>",
        lifecycle: { habit: false, repeating: true },
      }),
      /Repeating tasks need the repeat-aware completion path/,
    ],
    [
      "habit",
      makeNode({
        id: "task-1",
        title: "Habit task",
        lifecycle: { habit: true, repeating: false },
      }),
      /Habit tasks need the repeat-aware lifecycle path/,
    ],
  ];
  for (const [name, node, reason] of cases) {
    const server = createServer({ nodes: [node] });
    const harness = setup(server, { pathname: "/tasks/task-1" });
    const { doc, app, client } = harness;
    await connect(harness);
    const view = doc.byId("view");
    keydown(doc, view, "KeyX", { key: "x" });
    await settle();
    await settle();
    assert.equal(app.state.detail.model.keyword, "TODO", name);
    assert.match(doc.byId("announcer").textContent, reason, name);
    assert.match(lifecycleFeedback(doc).textContent, reason, name);
    assert.equal(lifecycleFeedback(doc).getAttribute("data-kind"), "danger", name);
    assert.equal(sentOf(client, "command.preview").length, 0, name);
    assert.equal(sentOf(client, "node.complete").length, 0, name);
    assert.equal(sentOf(client, "node.reopen").length, 0, name);
    assert.equal(server.state.writes, 0, name);
    assert.equal(app.state.history.undoCount(), 0, name);
  }
});

test("completing a parent with open sub-tasks requires confirmation and never completes children", async () => {
  const workflow = {
    supported: true,
    declaration: "#+TODO: TODO | DONE",
    active: ["TODO"],
    terminal: ["DONE"],
  };
  const parent = makeNode({
    id: "parent",
    title: "Parent task",
    keyword: "TODO",
    workflow,
    children: [
      { id: "child-open", title: "Open child", keyword: "TODO", is_terminal: false },
      { id: "child-done", title: "Done child", keyword: "DONE", is_terminal: true },
    ],
    open_subtasks: 1,
  });
  const child = makeNode({
    id: "child-open",
    title: "Open child",
    parent_id: "parent",
    keyword: "TODO",
    workflow,
  });
  const doneChild = makeNode({
    id: "child-done",
    title: "Done child",
    parent_id: "parent",
    keyword: "DONE",
    workflow,
  });
  const server = createServer({ nodes: [parent, child, doneChild] });
  const harness = setup(server, { pathname: "/tasks/parent" });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.byId("view");

  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  await settle();
  assert.equal(app.state.completeConfirm !== null, true);
  assert.equal(sentOf(client, "command.preview").length, 0);
  assert.equal(sentOf(client, "node.complete").length, 0);
  const dialog = byClass(doc.byId("modal-root"), "exp-complete-confirm")[0];
  assert.ok(dialog);
  assert.equal(dialog.getAttribute("role"), "alertdialog");
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  assert.match(allText(dialog), /Complete parent task\?/);
  assert.match(allText(dialog), /“Parent task” has 1 open sub-task/);
  assert.match(allText(dialog), /Open child/);
  assert.equal(allText(dialog).includes("Done child"), false);
  assert.equal(doc.activeElement.id, "complete-parent-cancel");

  const cancel = findById(doc.byId("modal-root"), "complete-parent-cancel");
  assert.ok(cancel);
  await cancel.click();
  await settle();
  assert.equal(app.state.completeConfirm, null);
  assert.equal(allText(doc.byId("modal-root")), "");
  assert.match(doc.byId("announcer").textContent, /Completion cancelled/);
  assert.ok(doc.activeElement && doc.activeElement.classList.contains("exp-detail-title"));
  assert.equal(sentOf(client, "command.preview").length, 0);
  assert.equal(server.state.writes, 0);

  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  await settle();
  assert.equal(app.state.completeConfirm !== null, true);
  const confirm = findById(doc.byId("modal-root"), "complete-parent-confirm");
  assert.ok(confirm);
  await confirm.click();
  await settle();
  await settle();
  await settle();
  const preview = sentOf(client, "command.preview")[0];
  assert.equal(preview.params.command, "node.complete");
  assert.equal(preview.params.params.id, "parent");
  const apply = sentOf(client, "node.complete")[0];
  assert.equal(apply.params.id, "parent");
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.nodes.get("parent").keyword, "DONE");
  assert.equal(server.state.nodes.get("child-open").keyword, "TODO");
  assert.equal(server.state.nodes.get("child-done").keyword, "DONE");
  assert.equal(server.state.mutations.length, 1);
  assert.equal(sentOf(client, "node.complete")[0].params.id, "parent");
  assert.equal(app.state.detail.model.keyword, "DONE");
  assert.equal(app.state.completeConfirm, null);
  assert.equal(app.state.history.peekUndo().targetId, "parent");

  // Esc cancellation path also writes nothing.
  server.state.nodes.get("parent").keyword = "TODO";
  server.state.nodes.get("parent").is_terminal = false;
  await app.reloadCurrentRoute();
  await settle();
  await settle();
  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  await settle();
  assert.equal(app.state.completeConfirm !== null, true);
  const beforeWrites = server.state.writes;
  keydown(doc, doc.byId("modal-root"), "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.state.completeConfirm, null);
  assert.equal(server.state.writes, beforeWrites);
  assert.equal(sentOf(client, "node.complete").length, 1);
});

test("stale preview and apply revisions surface conflict without writes, history or automatic retry until reload", async () => {
  for (const stage of ["preview", "apply"]) {
    const server = createServer({
      nodes: [makeNode({ id: "task-1", title: "Stale task", keyword: "TODO" })],
    });
    const harness = setup(server, { pathname: "/tasks/task-1" });
    const { doc, app, client } = harness;
    await connect(harness);
    const view = doc.byId("view");
    if (stage === "preview") {
      server.bumpRevision();
    } else {
      const original = server.handle;
      let firstPreview = true;
      server.handle = async (request) => {
        if (request.method === "command.preview" && firstPreview) {
          firstPreview = false;
          const response = await original(request);
          server.bumpRevision();
          return response;
        }
        return original(request);
      };
    }
    keydown(doc, view, "KeyX", { key: "x" });
    await settle();
    await settle();
    await settle();
    assert.equal(server.state.nodes.get("task-1").keyword, "TODO", stage);
    assert.equal(server.state.writes, 0, stage);
    assert.equal(app.state.stale, true, stage);
    assert.equal(doc.byId("stale").hidden, false, stage);
    assert.match(doc.byId("stale").textContent, /changed|changed externally/i, stage);
    assert.match(lifecycleFeedback(doc).textContent, /changed since this snapshot/i, stage);
    assert.equal(lifecycleFeedback(doc).getAttribute("data-kind"), "danger", stage);
    assert.match(doc.byId("announcer").textContent, /changed since this snapshot/i, stage);
    assert.equal(app.state.history.undoCount(), 0, stage);
    assert.ok(allText(view).includes("TODO"), stage);
    if (stage === "preview") {
      assert.equal(sentOf(client, "command.preview").length, 1);
      assert.equal(sentOf(client, "node.complete").length, 0);
    } else {
      assert.equal(sentOf(client, "command.preview").length, 1);
      assert.equal(sentOf(client, "node.complete").length, 1);
      assert.equal(server.state.mutations.length, 1);
    }
    const beforeRetry = countSent(client, "command.preview");
    keydown(doc, view, "KeyX", { key: "x" });
    await settle();
    assert.equal(countSent(client, "command.preview"), beforeRetry, `${stage} stale blocks retries`);
  }

  const server = createServer({
    nodes: [makeNode({ id: "task-1", title: "Stale task", keyword: "TODO" })],
  });
  const harness = setup(server, { pathname: "/tasks/task-1" });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.byId("view");
  server.bumpRevision();
  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  await settle();
  assert.equal(app.state.stale, true);
  assert.equal(server.state.writes, 0);
  await app.reloadCurrentRoute();
  await settle();
  await settle();
  assert.equal(app.state.stale, false);
  const refreshedRevision = server.state.fileRevisions.get("tasks.org");
  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  await settle();
  await settle();
  const apply = sentOf(client, "node.complete")[0];
  assert.equal(apply.params.expected_revisions["tasks.org"], refreshedRevision);
  assert.equal(server.state.nodes.get("task-1").keyword, "DONE");
  assert.equal(server.state.writes, 1);
  assert.equal(app.state.history.undoCount(), 1);
});

test("uncertain outcomes block resubmit until reload; duplicate submits and pending UI are suppressed", async () => {
  const server = createServer({
    nodes: [makeNode({ id: "task-1", title: "Pending task", keyword: "TODO" })],
  });
  const failures = [{ method: "node.complete", transport: true, message: "connection reset" }];
  const harness = setup(server, { pathname: "/tasks/task-1", failures });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.byId("view");
  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  await settle();
  await settle();
  assert.equal(sentOf(client, "node.complete").length, 1);
  assert.equal(server.state.writes, 0);
  assert.equal(app.state.connected, false);
  assert.equal(app.state.stale, true);
  assert.match(doc.byId("announcer").textContent, /We couldn’t confirm the complete/);
  assert.match(doc.byId("stale").textContent, /outcome is uncertain/);
  assert.equal(lifecycleFeedback(doc).getAttribute("data-kind"), "danger");
  assert.equal(app.state.history.undoCount(), 0);
  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  await settle();
  assert.equal(sentOf(client, "command.preview").length, 1);
  assert.equal(sentOf(client, "node.complete").length, 1);
  assert.match(doc.byId("announcer").textContent, /Reload before retrying|stale/i);
  await app.reloadCurrentRoute();
  await settle();
  await settle();
  assert.equal(app.state.stale, false);
  assert.equal(app.state.connected, true);
  {
    const gate = createGate("node.complete", "before");
    const gated = setup(
      createServer({ nodes: [makeNode({ id: "task-1", title: "Pending task", keyword: "TODO" })] }),
      { pathname: "/tasks/task-1", gates: [gate] }
    );
    await connect(gated);
    const gview = gated.doc.byId("view");
    keydown(gated.doc, gview, "KeyX", { key: "x" });
    await settle();
    await gate.entered;
    assert.equal(gated.app.state.lifecyclePending !== null, true);
    const page = byClass(gview, "exp-detail")[0];
    assert.equal(page.getAttribute("data-pending"), "true");
    assert.equal(page.getAttribute("aria-busy"), "true");
    keydown(gated.doc, gview, "KeyX", { key: "x" });
    await settle();
    assert.equal(sentOf(gated.client, "command.preview").length, 1);
    assert.equal(sentOf(gated.client, "node.complete").length, 1);
    assert.match(
      gated.doc.byId("announcer").textContent,
      /Wait for the active status change/
    );
    gate.release();
    await settle();
    await settle();
    await settle();
    assert.equal(gated.server.state.writes, 1);
    assert.equal(gated.app.state.lifecyclePending, null);
    assert.equal(byClass(gview, "exp-detail")[0].getAttribute("data-pending"), "false");
    assert.equal(gated.app.state.history.undoCount(), 1);
  }
});

test("read-only and missing complete capabilities refuse with zero previews, writes or history", async () => {
  for (const [name, options, expected] of [
    ["read-only", { editing: false }, /read-only/i],
    ["missing complete methods", { editing: true, completeMethods: false }, /not available from this service yet/i],
  ]) {
    const server = createServer({
      nodes: [makeNode({ id: "task-1", title: "Locked task", keyword: "TODO" })],
      ...options,
    });
    const harness = setup(server, { pathname: "/tasks/task-1" });
    const { doc, app, client } = harness;
    await connect(harness);
    keydown(doc, doc.byId("view"), "KeyX", { key: "x" });
    await settle();
    assert.match(doc.byId("announcer").textContent, expected, name);
    assert.equal(countSent(client, "command.preview"), 0, name);
    assert.equal(countSent(client, "node.complete"), 0, name);
    assert.equal(countSent(client, "node.reopen"), 0, name);
    assert.equal(server.state.writes, 0, name);
    assert.equal(app.state.history.undoCount(), 0, name);
  }
});

test("IME composition, editable targets and native input suppress x completion shortcuts", async () => {
  const server = createServer({
    nodes: [makeNode({ id: "task-1", title: "IME task", keyword: "TODO" })],
  });
  const harness = setup(server, { pathname: "/tasks/task-1" });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.byId("view");
  doc.emit("compositionstart", {});
  keydown(doc, view, "KeyX", { key: "x", isComposing: true });
  keydown(doc, view, "KeyX", { key: "x", keyCode: 229 });
  doc.emit("compositionend", {});
  await settle();
  assert.equal(sentOf(client, "command.preview").length, 0);
  assert.equal(sentOf(client, "node.complete").length, 0);
  assert.equal(server.state.writes, 0);
  const input = doc.createElement("input");
  doc.body.append(input);
  input.focus();
  keydown(doc, input, "KeyX", { key: "x" });
  await settle();
  assert.equal(sentOf(client, "command.preview").length, 0);
  assert.equal(server.state.writes, 0);
  assert.equal(app.state.detail.model.keyword, "TODO");
});

test("unmanaged, note and archived detail/Peek targets refuse locally with zero RPCs", async () => {
  for (const surface of ["detail", "peek"]) {
    const unmanagedServer = createServer({
      nodes: [
        makeNode({
          id: "task-1",
          title: "Unmanaged item",
          keyword: "TODO",
          unmanaged: true,
        }),
      ],
    });
    const unmanaged = setup(unmanagedServer, {
      pathname: surface === "detail" ? "/tasks/task-1" : "/tasks",
    });
    await connect(unmanaged);
    if (surface === "detail") {
      keydown(unmanaged.doc, unmanaged.doc.byId("view"), "KeyX", { key: "x" });
    } else {
      await byClass(unmanaged.doc.byId("view"), "node")[0].click();
      await settle();
      keydown(unmanaged.doc, unmanaged.doc.byId("view"), "Space", { key: " " });
      await settle();
      await settle();
      assert.equal(unmanaged.app.state.peekOpen, true);
      keydown(
        unmanaged.doc,
        byClass(unmanaged.doc.byId("peek-region"), "exp-peek")[0],
        "KeyX",
        { key: "x" }
      );
    }
    await settle();
    await settle();
    assert.match(unmanaged.doc.byId("announcer").textContent, /no Org ID/i, surface);
    assert.equal(countSent(unmanaged.client, "command.preview"), 0, surface);
    assert.equal(countSent(unmanaged.client, "node.complete"), 0, surface);
    assert.equal(countSent(unmanaged.client, "node.reopen"), 0, surface);
    assert.equal(unmanaged.server.state.writes, 0, surface);
    assert.equal(unmanaged.app.state.history.undoCount(), 0, surface);
  }

  for (const node of [
    makeNode({
      id: "note-1",
      title: "Plain note",
      kind: "note",
      keyword: "",
      is_terminal: null,
      workflow: { supported: true, active: [], terminal: [] },
    }),
    makeNode({
      id: "note-2",
      title: "Typed note",
      kind: "note",
      keyword: "TODO",
    }),
    makeNode({
      id: "archived-1",
      title: "Archived task",
      keyword: "TODO",
      archived: true,
    }),
  ]) {
    const server = createServer({ nodes: [node] });
    const harness = setup(server, { pathname: `/tasks/${node.id}` });
    const { doc, app, client } = harness;
    await connect(harness);
    keydown(doc, doc.byId("view"), "KeyX", { key: "x" });
    await settle();
    await settle();
    const expected =
      node.kind === "note"
        ? /only tasks|workflow state/i
        : /archived tasks are read-only/i;
    assert.match(doc.byId("announcer").textContent, expected, node.title);
    assert.match(lifecycleFeedback(doc).textContent, expected, node.title);
    assert.equal(countSent(client, "command.preview"), 0, node.title);
    assert.equal(countSent(client, "node.complete"), 0, node.title);
    assert.equal(countSent(client, "node.reopen"), 0, node.title);
    assert.equal(server.state.writes, 0, node.title);
    assert.equal(app.state.history.undoCount(), 0, node.title);
  }
});

test("missing retry scope refuses before preview and palette/Help disable lifecycle actions while editing, saving or pending", async () => {
  const server = createServer({
    nodes: [makeNode({ id: "task-1", title: "Scopeless task", keyword: "TODO" })],
    retryScopeError: { code: -32006, message: "retry scope unavailable" },
  });
  const harness = setup(server, { pathname: "/tasks/task-1" });
  const { doc, app, client } = harness;
  await connect(harness);
  assert.equal(app.state.retryScope, null);
  keydown(doc, doc.byId("view"), "KeyX", { key: "x" });
  await settle();
  await settle();
  assert.match(doc.byId("announcer").textContent, /retry scope is unavailable/i);
  assert.match(lifecycleFeedback(doc).textContent, /retry scope is unavailable/i);
  assert.equal(countSent(client, "command.preview"), 0);
  assert.equal(countSent(client, "node.complete"), 0);
  assert.equal(countSent(client, "node.reopen"), 0);
  assert.equal(server.state.writes, 0);

  const registry = Commands.createRegistry();
  const keymap = Keys.createKeymap({ registry, platform: "mac" });
  const context = {
    connected: true,
    stale: false,
    readOnly: false,
    conflict: false,
    capabilities: { complete: true, palette: true, commandLine: true, help: true },
    layout: "list",
    surface: "detail",
    viewId: "view-1",
    ids: ["task-1"],
    activeId: "task-1",
    selectedIds: [],
    anchorId: null,
    hasSelection: false,
    hasSelectionAnchor: false,
    hasTarget: true,
    targetIds: ["task-1"],
    hasView: true,
    undoAvailable: true,
    redoAvailable: true,
    viewDirty: false,
    editorActive: false,
    editorPending: false,
    lifecyclePending: false,
    dragging: false,
    filterOpen: false,
    frozenTargets: false,
  };
  for (const [flag, reason] of [
    ["editorActive", /Finish or cancel the active edit before changing status/],
    ["editorPending", /Wait for the current save before changing status/],
    ["lifecyclePending", /Wait for the active status change to finish before changing status/],
  ]) {
    const disabledContext = { ...context, [flag]: true };
    for (const id of ["node.complete", "node.reopen"]) {
      const status = Commands.commandStatus(registry.get(id), disabledContext);
      assert.equal(status.enabled, false, `${id} ${flag}`);
      assert.match(status.reason, reason, `${id} ${flag}`);
    }
    const palette = Palette.buildPaletteResults({
      registry,
      keymap,
      context: disabledContext,
      input: "complete",
      recents: [],
      platform: "mac",
    });
    const completeRow = palette.visibleItems.find((item) => item.commandId === "node.complete");
    assert.ok(completeRow);
    assert.equal(completeRow.enabled, false, `palette ${flag}`);
    assert.match(completeRow.reason, reason, `palette ${flag}`);
    const help = Help.buildHelpModel({ registry, keymap, context: disabledContext });
    const completeHelp = help.entries.find((entry) => entry.commandId === "node.complete");
    assert.ok(completeHelp);
    assert.equal(completeHelp.enabled, false, `help ${flag}`);
    assert.match(completeHelp.reason, reason, `help ${flag}`);
  }
});

test("parent with only note or no-workflow children completes without confirmation", async () => {
  const server = createServer({
    nodes: [
      makeNode({
        id: "parent",
        title: "Parent with note child",
        keyword: "TODO",
        children: [
          {
            id: "note-child",
            title: "Note child",
            keyword: "",
            is_terminal: null,
          },
        ],
        open_subtasks: 0,
      }),
      makeNode({
        id: "note-child",
        title: "Note child",
        kind: "note",
        parent_id: "parent",
        keyword: "",
        is_terminal: null,
      }),
    ],
  });
  const harness = setup(server, { pathname: "/tasks/parent" });
  const { doc, app, client } = harness;
  await connect(harness);
  assert.equal(app.state.detail.model.children[0].isTerminal, null);
  assert.equal(app.state.detail.model.openSubtasks, 0);
  keydown(doc, doc.byId("view"), "KeyX", { key: "x" });
  await settle();
  await settle();
  await settle();
  assert.equal(app.state.completeConfirm, null);
  assert.equal(countSent(client, "command.preview"), 1);
  assert.equal(countSent(client, "node.complete"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.nodes.get("parent").keyword, "DONE");
  assert.equal(server.state.nodes.get("note-child").keyword, "");
});

test("Mod-Z dismisses the completion toast and lifecycle banner; stale toast actions never undo a newer entry", async () => {
  const server = createServer({
    nodes: [makeNode({ id: "task-1", title: "Toast task", keyword: "TODO" })],
  });
  const harness = setup(server, { pathname: "/tasks/task-1" });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.byId("view");
  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  await settle();
  await settle();
  assert.equal(byClass(doc.byId("toast-viewport"), "exp-toast").length, 1);
  assert.equal(lifecycleFeedback(doc).hidden, false);
  keydown(doc, view, "KeyZ", { key: "z", metaKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(countSent(client, "history.undo"), 1);
  assert.equal(byClass(doc.byId("toast-viewport"), "exp-toast").length, 0);
  assert.equal(lifecycleFeedback(doc).hidden, true);
  assert.match(doc.byId("history-feedback").textContent, /Undid Complete task/);
  assert.ok(doc.activeElement.classList.contains("exp-detail-title"));
  assert.equal(app.state.detail.model.keyword, "TODO");

  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  await settle();
  await settle();
  assert.equal(byClass(doc.byId("toast-viewport"), "exp-toast").length, 1);
  app.recordAppliedMutation(
    "node.edit_title",
    {
      changed: true,
      files: [
        {
          path: "tasks.org",
          before_revision: "other-before",
          after_revision: "other-after",
          changed: true,
        },
      ],
      undo_token: "undo-other",
    },
    { targetId: "task-1", label: "Edit title" }
  );
  assert.equal(byClass(doc.byId("toast-viewport"), "exp-toast").length, 0);
  assert.equal(lifecycleFeedback(doc).hidden, true);

  keydown(doc, view, "KeyZ", { key: "z", metaKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.get("task-1").keyword, "TODO");
  keydown(doc, view, "KeyX", { key: "x" });
  await settle();
  await settle();
  await settle();
  const staleUndo = byClass(doc.byId("toast-viewport"), "exp-toast-action")[0];
  assert.ok(staleUndo);
  const undoBefore = countSent(client, "history.undo");
  app.state.history.record({
    command: "node.edit_title",
    label: "Edit title",
    targetId: "task-1",
    files: [
      {
        path: "tasks.org",
        before_revision: "newer-before",
        after_revision: "newer-after",
        changed: true,
      },
    ],
    undo_token: "undo-newer",
    destructive: false,
    delete: false,
  });
  await staleUndo.click();
  await settle();
  assert.equal(countSent(client, "history.undo"), undoBefore);
  assert.match(doc.byId("announcer").textContent, /no longer the latest undo step/);
  assert.equal(byClass(doc.byId("toast-viewport"), "exp-toast").length, 0);
});

test("history undo and redo refresh Peek over detail, preserve focus and restore detail-only focus", async () => {
  const server = createServer({
    nodes: [makeNode({ id: "task-1", title: "Peeked detail", keyword: "TODO" })],
  });
  const harness = setup(server, { pathname: "/tasks/task-1" });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.byId("view");
  keydown(doc, view, "Space", { key: " " });
  await settle();
  await settle();
  assert.equal(app.state.peekOpen, true);
  const peekPanel = () => byClass(doc.byId("peek-region"), "exp-peek")[0];
  assert.ok(peekPanel());
  keydown(doc, peekPanel(), "KeyX", { key: "x" });
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.nodes.get("task-1").keyword, "DONE");
  assert.equal(app.state.detail.model.keyword, "DONE");
  assert.equal(app.state.peekOpen, true);
  assert.equal(app.state.peekFrames[0].model.keyword, "DONE");
  assert.ok(
    doc.activeElement === peekPanel() ||
      doc.activeElement === byClass(peekPanel(), "exp-peek-title")[0]
  );

  const detailCallsBeforeUndo = countSent(client, "node.detail");
  keydown(doc, peekPanel(), "KeyZ", { key: "z", metaKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(countSent(client, "history.undo"), 1);
  assert.ok(countSent(client, "node.detail") >= detailCallsBeforeUndo + 2);
  assert.equal(server.state.nodes.get("task-1").keyword, "TODO");
  assert.equal(app.state.detail.model.keyword, "TODO");
  assert.equal(app.state.peekOpen, true);
  assert.equal(app.state.peekFrames[0].model.keyword, "TODO");
  assert.ok(
    doc.activeElement === peekPanel() ||
      doc.activeElement === byClass(peekPanel(), "exp-peek-title")[0]
  );

  const detailCallsBeforeRedo = countSent(client, "node.detail");
  keydown(doc, peekPanel(), "KeyZ", { key: "z", metaKey: true, shiftKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(countSent(client, "history.redo"), 1);
  assert.ok(countSent(client, "node.detail") >= detailCallsBeforeRedo + 2);
  assert.equal(app.state.detail.model.keyword, "DONE");
  assert.equal(app.state.peekFrames[0].model.keyword, "DONE");
  assert.ok(
    doc.activeElement === peekPanel() ||
      doc.activeElement === byClass(peekPanel(), "exp-peek-title")[0]
  );

  // Closing Peek leaves undo/redo focused on the detail heading.
  keydown(doc, peekPanel(), "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.state.peekOpen, false);
  keydown(doc, view, "KeyZ", { key: "z", metaKey: true });
  await settle();
  await settle();
  await settle();
  assert.equal(app.state.detail.model.keyword, "TODO");
  assert.ok(doc.activeElement.classList.contains("exp-detail-title"));
});

test("lifecycle pending feedback renders Updating and Saving labels on detail, Peek, row and card targets with pending CSS", async () => {
  const css = fs.readFileSync(path.join(__dirname, "app.css"), "utf8");
  assert.match(css, /\[data-pending="true"\]/, "pending CSS selector");
  assert.match(css, /\.exp-lifecycle-pending/, "pending label CSS");
  for (const surface of ["detail", "peek", "row", "card"]) {
    const gate = createGate("node.complete", "before");
    const server = createServer({
      nodes: [makeNode({ id: "task-1", title: "Pending task", keyword: "TODO" })],
    });
    const harness = setup(server, {
      pathname: surface === "row" ? "/tasks" : surface === "card" ? "/board" : "/tasks/task-1",
      gates: [gate],
    });
    const { doc, app, client } = harness;
    await connect(harness);
    const view = doc.byId("view");
    if (surface === "peek") {
      keydown(doc, view, "Space", { key: " " });
      await settle();
      await settle();
      keydown(doc, byClass(doc.byId("peek-region"), "exp-peek")[0], "KeyX", { key: "x" });
    } else if (surface === "row" || surface === "card") {
      const control = surface === "row" ? byClass(view, "node")[0] : byClass(view, "exp-board-card")[0];
      await control.click();
      await settle();
      app.executeCommand(
        "node.complete",
        app.engine.targetFor("node.complete", 1),
        { source: "palette" }
      );
    } else {
      keydown(doc, view, "KeyX", { key: "x" });
    }
    await settle();
    await gate.entered;
    const engineContext = app.engine.getContext();
    assert.equal(engineContext.lifecyclePending, true, `${surface} engine context pending`);
    const pendingStatus = Commands.commandStatus(
      Commands.createRegistry().get("node.complete"),
      engineContext
    );
    assert.equal(pendingStatus.enabled, false, `${surface} palette status pending`);
    assert.match(
      pendingStatus.reason,
      /Wait for the active status change/,
      `${surface} pending reason`
    );
    const root =
      surface === "detail"
        ? byClass(view, "exp-detail")[0]
        : surface === "peek"
          ? byClass(doc.byId("peek-region"), "exp-peek")[0]
          : surface === "card"
            ? byClass(view, "exp-card-wrap")[0]
            : byClass(view, "exp-row")[0];
    assert.ok(root, surface);
    assert.equal(root.getAttribute("data-pending"), "true", surface);
    assert.equal(root.getAttribute("aria-busy"), "true", surface);
    let label = byClass(root, "exp-lifecycle-pending")[0];
    assert.ok(label, surface);
    assert.equal(label.textContent, "Updating status…", surface);
    assert.equal(label.getAttribute("data-lifecycle-pending-id"), "task-1", surface);
    harness.clock.advance(300);
    await settle();
    label = byClass(root, "exp-lifecycle-pending")[0];
    assert.ok(label, `${surface} saving label`);
    assert.equal(label.textContent, "Saving…", surface);
    if (surface === "row" || surface === "card") {
      app.executeCommand(
        "node.complete",
        app.engine.targetFor("node.complete", 1),
        { source: "palette" }
      );
      await settle();
      assert.equal(countSent(client, "command.preview"), 1, "duplicate palette submit");
      assert.equal(countSent(client, "node.complete"), 1, "duplicate palette apply");
    }
    gate.release();
    await settle();
    await settle();
    await settle();
    assert.equal(server.state.writes, 1, surface);
    assert.equal(
      byClass(
        surface === "detail"
          ? byClass(view, "exp-detail")[0]
          : surface === "peek"
            ? byClass(doc.byId("peek-region"), "exp-peek")[0]
            : surface === "card"
              ? byClass(view, "exp-card-wrap")[0]
              : byClass(view, "exp-row")[0],
        "exp-lifecycle-pending"
      ).length,
      0,
      surface
    );
    const settledRoot =
      surface === "detail"
        ? byClass(view, "exp-detail")[0]
        : surface === "peek"
          ? byClass(doc.byId("peek-region"), "exp-peek")[0]
          : surface === "card"
            ? byClass(view, "exp-card-wrap")[0]
            : byClass(view, "exp-row")[0];
    assert.equal(settledRoot.getAttribute("data-pending"), "false", surface);
    assert.equal(app.state.lifecyclePending, null, surface);
    assert.equal(app.engine.getContext().lifecyclePending, false, surface);
  }
});

function customWorkflow() {
  return {
    supported: true,
    declaration: "#+TODO: TODO WORK | DONE",
    active: ["TODO", "WORK"],
    terminal: ["DONE"],
  };
}

function structureOptions(doc) {
  return byClass(doc.byId("modal-root"), "exp-structure-option");
}

test("detail State trigger and s picker preview/apply workflow state with pending, scroll and focus preserved", async () => {
  const server = createServer({
    nodes: [makeNode({ id: "task-1", title: "Detail task", keyword: "TODO", workflow: customWorkflow() })],
    workflowMethods: true,
  });
  const gate = createGate("node.set_workflow_state", "before");
  const harness = setup(server, { pathname: "/tasks/task-1", gates: [gate] });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.byId("view");
  const main = doc.byId("main-content");
  main.scrollTop = 44;
  let trigger = findById(view, "detail-state-trigger");
  assert.ok(trigger);
  assert.equal(trigger.disabled, false);
  assert.match(allText(trigger), /TODO/);

  await trigger.click();
  await settle();
  assert.ok(app.state.structurePicker);
  assert.equal(app.state.structurePicker.commandId, "node.set_workflow_state");
  assert.equal(app.state.structurePicker.returnTarget.surface, "detail");
  assert.ok(structureOptions(doc).some((option) => /TODO \(current\)/.test(allText(option))));
  keydown(doc, structureOptions(doc)[0], "Escape", { key: "Escape" });
  await settle();
  assert.equal(app.state.structurePicker, null);
  assert.ok(
    doc.activeElement.id === "detail-state-trigger" ||
      doc.activeElement.classList.contains("exp-detail-title")
  );

  keydown(doc, view, "KeyS", { key: "s" });
  await settle();
  assert.ok(app.state.structurePicker);
  const work = structureOptions(doc).find((option) => allText(option) === "WORK");
  assert.ok(work);
  const choice = work.click();
  await gate.entered;
  assert.equal(countSent(client, "command.preview"), 1);
  assert.equal(countSent(client, "node.set_workflow_state"), 1);
  assert.equal(server.state.writes, 0);
  assert.equal(app.state.lifecyclePending && app.state.lifecyclePending.id, "task-1");
  const detailRoot = byClass(view, "exp-detail")[0];
  assert.equal(detailRoot.getAttribute("data-pending"), "true");
  assert.equal(detailRoot.getAttribute("aria-busy"), "true");
  assert.ok(byClass(detailRoot, "exp-lifecycle-pending").length >= 1);
  gate.release();
  await choice;
  await settle();
  await settle();
  await settle();
  assert.equal(server.state.writes, 1);
  assert.equal(server.state.nodes.get("task-1").keyword, "WORK");
  assert.equal(app.state.lifecyclePending, null);
  assert.equal(app.state.detail.model.node.keyword, "WORK");
  assert.equal(main.scrollTop, 44);
  trigger = findById(view, "detail-state-trigger");
  assert.ok(trigger);
  assert.ok(
    doc.activeElement.id === "detail-state-trigger" ||
      doc.activeElement.classList.contains("exp-detail-title")
  );
  assert.equal(app.state.history.canUndo(), true);
});

test("Peek State trigger and s picker target the peeked task and preserve selection, scroll and focus", async () => {
  const workflow = customWorkflow();
  const server = createServer({
    nodes: [
      makeNode({ id: "task-1", title: "Peek task", keyword: "TODO", workflow, line: 2, byte_start: 10 }),
      makeNode({ id: "task-2", title: "Other task", keyword: "TODO", workflow, line: 6, byte_start: 80 }),
    ],
    workflowMethods: true,
  });
  const harness = setup(server, { pathname: "/tasks" });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.byId("view");
  const rows = byClass(view, "node");
  const peekRow = rows.find((row) => /Peek task/.test(row.getAttribute("aria-label") || ""));
  assert.ok(peekRow);
  await peekRow.click();
  await settle();
  const selectedKey = app.state.selectedKey;
  keydown(doc, view, "Space", { key: " " });
  await settle();
  await settle();
  assert.equal(app.state.peekOpen, true);
  const peekRegion = doc.byId("peek-region");
  let body = byClass(peekRegion, "exp-peek-body")[0];
  body.scrollTop = 23;
  let trigger = findById(peekRegion, "peek-state-trigger");
  assert.ok(trigger);
  assert.equal(trigger.disabled, false);
  await trigger.click();
  await settle();
  assert.ok(app.state.structurePicker);
  assert.equal(app.state.structurePicker.returnTarget.surface, "peek");
  const closePicker = byClass(doc.byId("modal-root"), "exp-modal-close")[0];
  assert.ok(closePicker);
  await closePicker.click();
  await settle();
  assert.equal(app.state.structurePicker, null);
  assert.ok(
    doc.activeElement.id === "peek-state-trigger" ||
      doc.activeElement.classList.contains("exp-peek-title") ||
      doc.activeElement.classList.contains("exp-peek"),
    `peek cancel active=${doc.activeElement && (doc.activeElement.id || doc.activeElement.className || doc.activeElement.tagName)}`
  );

  const peekPanel = byClass(peekRegion, "exp-peek")[0];
  keydown(doc, peekPanel, "KeyS", { key: "s" });
  await settle();
  assert.ok(app.state.structurePicker);
  const work = structureOptions(doc).find((option) => allText(option) === "WORK");
  assert.ok(work);
  await work.click();
  await settle();
  await settle();
  await settle();
  await settle();
  const preview = sentOf(client, "command.preview").at(-1);
  assert.equal(preview.params.command, "node.set_workflow_state");
  assert.equal(preview.params.params.id, "task-1");
  assert.equal(preview.params.params.state, "WORK");
  assert.equal(server.state.nodes.get("task-1").keyword, "WORK");
  assert.equal(server.state.nodes.get("task-2").keyword, "TODO");
  assert.equal(countSent(client, "node.set_workflow_state"), 1);
  assert.equal(app.state.peekOpen, true);
  assert.equal(app.state.peekCurrentId, "task-1");
  assert.equal(app.state.selectedKey, selectedKey);
  assert.match(allText(peekRegion), /WORK/);
  body = byClass(peekRegion, "exp-peek-body")[0];
  assert.equal(body.scrollTop, 23);
  trigger = findById(peekRegion, "peek-state-trigger");
  assert.ok(trigger);
  assert.equal(
    doc.activeElement === trigger ||
      doc.activeElement === byClass(peekRegion, "exp-peek-title")[0] ||
      doc.activeElement === byClass(peekRegion, "exp-peek")[0],
    true
  );
});

test("detail State trigger with another Peek open mutates the explicit detail target and restores detail focus", async () => {
  const workflow = customWorkflow();
  const server = createServer({
    nodes: [
      makeNode({ id: "task-a", title: "Detail task", keyword: "TODO", workflow, line: 2, byte_start: 10 }),
      makeNode({ id: "task-b", title: "Peek task", keyword: "TODO", workflow, line: 6, byte_start: 80 }),
    ],
    workflowMethods: true,
  });
  const harness = setup(server, { pathname: "/tasks" });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.byId("view");
  const rowA = byClass(view, "node").find((row) =>
    /Detail task/.test(row.getAttribute("aria-label") || "")
  );
  assert.ok(rowA);
  await rowA.click();
  await settle();
  await app.executeCommand(
    "detail.open",
    { kind: "nodes", ids: ["task-a"], activeId: "task-a", count: 1 },
    { source: "key", args: {} }
  );
  await settle();
  await settle();
  assert.equal(app.state.route.kind, "detail");
  assert.equal(app.state.route.orgId, "task-a");
  app.dispatchCommand("peek.open", null, { nodeKey: "task-b" });
  await settle();
  await settle();
  assert.equal(app.state.peekOpen, true);
  assert.equal(app.state.peekCurrentId, "task-b");
  const trigger = findById(view, "detail-state-trigger");
  assert.ok(trigger);
  await trigger.click();
  await settle();
  assert.ok(app.state.structurePicker);
  assert.equal(app.state.structurePicker.nodeId, "task-a");
  const work = structureOptions(doc).find((option) => allText(option) === "WORK");
  assert.ok(work);
  await work.click();
  await settle();
  await settle();
  await settle();
  await settle();
  const preview = sentOf(client, "command.preview").at(-1);
  assert.equal(preview.params.params.id, "task-a");
  assert.equal(server.state.nodes.get("task-a").keyword, "WORK");
  assert.equal(server.state.nodes.get("task-b").keyword, "TODO");
  assert.equal(app.state.detail.model.node.keyword, "WORK");
  assert.equal(app.state.peekOpen, true);
  assert.equal(app.state.peekCurrentId, "task-b");
  assert.equal(app.state.peekFrames[0].model.node.keyword, "TODO");
  assert.ok(
    doc.activeElement.id === "detail-state-trigger" ||
      doc.activeElement.classList.contains("exp-detail-title")
  );
});

test("workflow triggers disable with reasons for read-only, pending writes and unsupported or single-state workflows", async () => {
  const workflow = customWorkflow();
  const readOnlyServer = createServer({
    nodes: [makeNode({ id: "task-1", title: "Read-only task", keyword: "TODO", workflow })],
    editing: false,
  });
  const readOnly = setup(readOnlyServer, { pathname: "/tasks/task-1" });
  await connect(readOnly);
  const roTrigger = findById(readOnly.doc.byId("view"), "detail-state-trigger");
  assert.ok(roTrigger);
  assert.equal(roTrigger.disabled, true);
  assert.match(roTrigger.getAttribute("aria-label"), /read-only/i);
  await roTrigger.click();
  await settle();
  assert.match(readOnly.doc.byId("announcer").textContent, /read-only/i);
  assert.equal(countSent(readOnly.client, "command.preview"), 0);

  const pendingServer = createServer({
    nodes: [makeNode({ id: "task-1", title: "Pending task", keyword: "TODO", workflow })],
    workflowMethods: true,
  });
  const pending = setup(pendingServer, { pathname: "/tasks/task-1" });
  const { doc, app, client } = pending;
  await connect(pending);
  const view = doc.byId("view");
  const flags = [
    ["boardPending", { id: "other", method: "node.set_workflow_state" }, /active board move/],
    ["structurePending", true, /active structure edit/],
    ["treePending", { id: "other" }, /active subtree edit/],
    ["bulkPending", { ids: ["task-1"] }, /active bulk action/],
    ["commandFeedback", { phase: "pending" }, /current save/],
    ["historyPending", "undo", /undo\/redo/],
    ["lifecyclePending", { id: "other", method: "node.set_workflow_state" }, /active status change/],
  ];
  for (const [key, value, pattern] of flags) {
    const previous = app.state[key];
    app.state[key] = value;
    await app.reloadCurrentRoute();
    await settle();
    const trigger = findById(view, "detail-state-trigger");
    assert.ok(trigger, key);
    assert.equal(trigger.disabled, true, key);
    assert.match(trigger.getAttribute("aria-label"), pattern, key);
    app.state[key] = previous;
  }
  for (const composer of [
    { open: true, pending: true },
    { open: true },
  ]) {
    const previous = app.state.composer;
    app.state.composer = composer;
    const outcome = await app.executeCommand(
      "node.set_workflow_state",
      { kind: "nodes", ids: ["task-1"], activeId: "task-1", count: 1 },
      { source: "key", args: {} }
    );
    assert.equal(outcome && outcome.kind, "disabled");
    assert.match(outcome.reason, /active capture/);
    app.state.composer = previous;
  }
  assert.equal(countSent(client, "command.preview"), 0);
  assert.equal(pendingServer.state.writes, 0);

  for (const [node, expected] of [
    [
      makeNode({
        id: "unsupported",
        title: "Unsupported",
        keyword: "TODO",
        workflow: { supported: false, declaration: "#+TODO: bad", active: [], terminal: [] },
      }),
      /unsupported workflow declaration/i,
    ],
    [
      makeNode({
        id: "single",
        title: "Single state",
        keyword: "TODO",
        workflow: { supported: true, declaration: "#+TODO: TODO", active: ["TODO"], terminal: [] },
      }),
      /No other workflow states/,
    ],
    [
      {
        ...makeNode({
          id: "no-state",
          title: "No state",
          keyword: "TODO",
          workflow: { supported: true, declaration: "#+TODO:", active: [], terminal: [] },
        }),
        keyword: "",
      },
      /Only tasks with a workflow state/,
    ],
  ]) {
    const server = createServer({ nodes: [node], workflowMethods: true });
    const harness = setup(server, { pathname: `/tasks/${node.id}` });
    await connect(harness);
    const trigger = findById(harness.doc.byId("view"), "detail-state-trigger");
    assert.ok(trigger, node.id);
    assert.equal(trigger.disabled, true, node.id);
    assert.match(trigger.getAttribute("aria-label"), expected, node.id);
    await trigger.click();
    await settle();
    assert.match(harness.doc.byId("announcer").textContent, expected, node.id);
    assert.equal(countSent(harness.client, "command.preview"), 0, node.id);
    assert.equal(countSent(harness.client, "node.set_workflow_state"), 0, node.id);
  }
});

test("stale and uncertain workflow state changes keep state, restore detail focus and require explicit reload", async () => {
  for (const mode of ["stale", "uncertain"]) {
    const server = createServer({
      nodes: [makeNode({ id: "task-1", title: "Conflict task", keyword: "TODO", workflow: customWorkflow() })],
      workflowMethods: true,
    });
    const harness = setup(server, {
      pathname: "/tasks/task-1",
      failures:
        mode === "uncertain"
          ? [{ method: "node.set_workflow_state", afterWrite: true, message: "socket closed" }]
          : [],
    });
    const { doc, app, client } = harness;
    await connect(harness);
    const view = doc.byId("view");
    const main = doc.byId("main-content");
    main.scrollTop = 44;
    if (mode === "stale") server.bumpRevision();
    let trigger = findById(view, "detail-state-trigger");
    assert.ok(trigger);
    await trigger.click();
    await settle();
    const work = structureOptions(doc).find((option) => allText(option) === "WORK");
    assert.ok(work);
    await work.click();
    await settle();
    await settle();
    await settle();
    await settle();
    const expectedApply = mode === "stale" ? 0 : 1;
    assert.equal(countSent(client, "command.preview"), 1, mode);
    assert.equal(countSent(client, "node.set_workflow_state"), expectedApply, mode);
    assert.equal(server.state.nodes.get("task-1").keyword, mode === "stale" ? "TODO" : "WORK", mode);
    assert.equal(doc.byId("stale").hidden, false, mode);
    assert.equal(app.state.stale, true, mode);
    assert.equal(main.scrollTop, 44, mode);
    assert.ok(
      doc.activeElement &&
        (doc.activeElement.classList.contains("exp-detail-title") ||
          doc.activeElement.id === "detail-state-trigger"),
      `${mode} active=${doc.activeElement && (doc.activeElement.id || doc.activeElement.className || doc.activeElement.tagName)}`
    );
    assert.equal(countSent(client, "node.set_workflow_state"), expectedApply, `${mode} no automatic retry`);
    await doc.byId("reload").click();
    await settle();
    await settle();
    await settle();
    assert.equal(app.state.stale, false, mode);
    assert.equal(countSent(client, "node.set_workflow_state"), expectedApply, `${mode} reload no replay`);
    assert.equal(app.state.detail.model.node.keyword, mode === "stale" ? "TODO" : "WORK", mode);
    trigger = findById(view, "detail-state-trigger");
    assert.ok(trigger, mode);
  }
});

test("pending writes block lifecycle and workflow status changes with named reasons and zero RPCs", async () => {
  const server = createServer({
    nodes: [makeNode({ id: "task-1", title: "Pending gates", keyword: "TODO", workflow: customWorkflow() })],
    workflowMethods: true,
  });
  const harness = setup(server, { pathname: "/tasks/task-1" });
  const { doc, app, client } = harness;
  await connect(harness);
  const target = { kind: "nodes", ids: ["task-1"], activeId: "task-1", count: 1 };
  const flags = [
    ["boardPending", { id: "other", method: "node.set_workflow_state" }, /active board move/],
    ["structurePending", true, /active structure edit/],
    ["treePending", { id: "other" }, /active subtree edit/],
    ["bulkPending", { ids: ["task-1"] }, /active bulk action/],
    ["composer", { open: true, pending: true }, /active capture/],
    ["composer", { open: true }, /active capture/],
    ["commandFeedback", { phase: "pending" }, /current save/],
  ];
  for (const [key, value, pattern] of flags) {
    const previous = app.state[key];
    app.state[key] = value;
    for (const command of ["node.complete", "node.set_workflow_state"]) {
      const previews = countSent(client, "command.preview");
      const applies = countSent(client, "node.complete") + countSent(client, "node.set_workflow_state");
      const outcome = await app.executeCommand(command, target, { source: "key", args: {} });
      assert.equal(outcome && outcome.kind, "disabled", `${command} ${key}`);
      assert.match(outcome.reason, pattern, `${command} ${key}`);
      assert.match(doc.byId("announcer").textContent, pattern, `${command} ${key}`);
      assert.equal(countSent(client, "command.preview"), previews, `${command} ${key}`);
      assert.equal(
        countSent(client, "node.complete") + countSent(client, "node.set_workflow_state"),
        applies,
        `${command} ${key}`
      );
    }
    app.state[key] = previous;
  }
  assert.equal(server.state.writes, 0);
});

test("command status gates workflow lifecyclePending like Complete and Reopen", () => {
  const registry = Commands.createRegistry();
  const context = {
    connected: true,
    stale: false,
    readOnly: false,
    conflict: false,
    capabilities: { complete: true, workflow: true, palette: true, commandLine: true, help: true },
    layout: "list",
    surface: "detail",
    viewId: "view-1",
    ids: ["task-1"],
    activeId: "task-1",
    selectedIds: [],
    anchorId: null,
    hasSelection: false,
    hasSelectionAnchor: false,
    hasTarget: true,
    targetIds: ["task-1"],
    hasView: true,
    undoAvailable: true,
    redoAvailable: true,
    viewDirty: false,
    editorActive: false,
    editorPending: false,
    lifecyclePending: true,
    historyPending: false,
    dragging: false,
    filterOpen: false,
    frozenTargets: false,
  };
  for (const id of ["node.complete", "node.reopen", "node.set_workflow_state"]) {
    const status = Commands.commandStatus(registry.get(id), context);
    assert.equal(status.enabled, false, id);
    assert.match(status.reason, /Wait for the active status change to finish before changing status/, id);
  }
});

test("m p from Peek moves the peeked task under the chosen parent and keeps Peek focus", async () => {
  const server = createServer({
    nodes: [
      makeNode({ id: "task-1", title: "Peek child", keyword: "TODO", line: 2, byte_start: 10 }),
      makeNode({ id: "project", title: "Project launch", keyword: "TODO", line: 6, byte_start: 80 }),
    ],
    structureMethods: true,
  });
  const harness = setup(server, { pathname: "/tasks" });
  const { doc, app, client } = harness;
  await connect(harness);
  const view = doc.byId("view");
  const row = byClass(view, "node").find((candidate) =>
    /Peek child/.test(candidate.getAttribute("aria-label") || "")
  );
  assert.ok(row);
  await row.click();
  await settle();
  await app.dispatchCommand("peek.open", null, { nodeKey: "task-1" });
  await settle();
  await settle();
  assert.equal(app.state.peekOpen, true);
  const peekRegion = doc.byId("peek-region");
  const peekPanel = byClass(peekRegion, "exp-peek")[0];
  keydown(doc, peekPanel, "KeyM", { key: "m" });
  keydown(doc, peekPanel, "KeyP", { key: "p" });
  await settle();
  assert.ok(app.state.structurePicker);
  assert.equal(app.state.structurePicker.commandId, "node.set_parent");
  assert.equal(app.state.structurePicker.returnTarget.surface, "peek");
  const option = structureOptions(doc).find((candidate) =>
    /Move under Project launch/.test(allText(candidate))
  );
  assert.ok(option);
  await option.click();
  await settle();
  await settle();
  await settle();
  await settle();
  const preview = sentOf(client, "command.preview").at(-1);
  assert.equal(preview.params.command, "node.set_parent");
  assert.equal(preview.params.params.id, "task-1");
  assert.equal(preview.params.params.parent, "project");
  assert.equal(server.state.nodes.get("task-1").parent_id, "project");
  assert.equal(countSent(client, "node.set_parent"), 1);
  assert.equal(app.state.peekOpen, true);
  assert.equal(app.state.peekCurrentId, "task-1");
  assert.ok(
    doc.activeElement.id === "peek-state-trigger" ||
      doc.activeElement.classList.contains("exp-peek-title") ||
      doc.activeElement.classList.contains("exp-peek") ||
      allElements(peekRegion, (node) => node === doc.activeElement).length > 0,
    "peek focus preserved after structure move"
  );
});

test("structure picker stale refusal keeps focus on detail heading and Peek title instead of the row", async () => {
  for (const surface of ["detail", "peek"]) {
    const server = createServer({
      nodes: [
        makeNode({ id: "task-1", title: "Stale child", keyword: "TODO", line: 2, byte_start: 10 }),
        makeNode({ id: "project", title: "Project launch", keyword: "TODO", line: 6, byte_start: 80 }),
      ],
      structureMethods: true,
    });
    const harness = setup(server, { pathname: "/tasks" });
    const { doc, app, client } = harness;
    await connect(harness);
    const view = doc.byId("view");
    const row = byClass(view, "node").find((candidate) =>
      /Stale child/.test(candidate.getAttribute("aria-label") || "")
    );
    assert.ok(row);
    await row.click();
    await settle();
    if (surface === "detail") {
      await app.executeCommand(
        "detail.open",
        { kind: "nodes", ids: ["task-1"], activeId: "task-1", count: 1 },
        { source: "key", args: {} }
      );
      await settle();
      await settle();
      assert.equal(app.state.route.kind, "detail");
    } else {
      await app.dispatchCommand("peek.open", null, { nodeKey: "task-1" });
      await settle();
      await settle();
      assert.equal(app.state.peekOpen, true);
    }
    const targetRoot =
      surface === "peek" ? byClass(doc.byId("peek-region"), "exp-peek")[0] : view;
    keydown(doc, targetRoot, "KeyM", { key: "m" });
    keydown(doc, targetRoot, "KeyP", { key: "p" });
    await settle();
    assert.ok(app.state.structurePicker, surface);
    assert.equal(app.state.structurePicker.returnTarget.surface, surface);
    server.bumpRevision();
    const option = structureOptions(doc).find((candidate) =>
      /Move under Project launch/.test(allText(candidate))
    );
    assert.ok(option, surface);
    await option.click();
    await settle();
    await settle();
    await settle();
    assert.equal(countSent(client, "node.set_parent"), 0, surface);
    assert.equal(countSent(client, "command.preview"), 1, surface);
    assert.equal(server.state.nodes.get("task-1").parent_id, null, surface);
    assert.equal(app.state.stale, true, surface);
    assert.equal(app.state.structurePicker, null, surface);
    const active = doc.activeElement;
    if (surface === "detail") {
      assert.ok(
        active &&
          (active.classList.contains("exp-detail-title") ||
            active.id === "detail-state-trigger"),
        `detail stale focus ${active && (active.id || active.className || active.tagName)}`
      );
    } else {
      assert.ok(
        active &&
          (active.classList.contains("exp-peek-title") ||
            active.classList.contains("exp-peek") ||
            active.id === "peek-state-trigger" ||
            allElements(doc.byId("peek-region"), (node) => node === active).length > 0),
        `peek stale focus ${active && (active.id || active.className || active.tagName)}`
      );
    }
  }
});
