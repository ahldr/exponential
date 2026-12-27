"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const { createApp, RECONNECT_INTERVAL_MS } = require("./app.js");

class FakeElement {
  constructor(tagName, id = "") {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.hidden = false;
    this.disabled = false;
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

  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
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
    this.listeners.set(type, listeners.filter((entry) => entry !== listener));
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
      ["composer-feedback", "div", { hidden: true }],
      ["history-feedback", "p", { hidden: true }],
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
      ["history-undo", "button", { disabled: false }],
      ["history-redo", "button", { disabled: false }],
      ["history-undo-reason", "span", {}],
      ["history-redo-reason", "span", {}],
    ]) {
      const element = new FakeElement(tag, id);
      Object.assign(element, initial);
      element.ownerDocument = this;
      this.elements.set(id, element);
    }
    this.body.ownerDocument = this;
  }

  querySelector(selector) {
    if (selector.startsWith("#") && !selector.includes(" ")) {
      return this.elements.get(selector.slice(1)) || null;
    }
    const text = selector.startsWith("#") ? selector.slice(1) : selector;
    for (const element of this.elements.values()) {
      const found = allElements(element, (node) => node.id === text || (node.getAttribute && node.getAttribute("id") === text))[0];
      if (found) return found;
    }
    return null;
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
    return this.elements.get(id) || null;
  }
}

function allElements(node, predicate, found = []) {
  if (node && typeof node === "object") {
    if (predicate(node)) found.push(node);
    for (const child of node.children || []) allElements(child, predicate, found);
  }
  return found;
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

function memoryStorage() {
  const data = new Map();
  return {
    data,
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
  };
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
      return { jsonrpc: "2.0", error: { code, message, ...(data ? { data } : {}) }, id: 1 };
    },
  };
}

function makeSnapshot(options = {}) {
  const inboxRevision = options.inboxRevision || "rev-inbox-1";
  const tasksRevision = options.tasksRevision || "rev-tasks-1";
  const files = [
    {
      path: "inbox.org",
      revision: inboxRevision,
      capture_state: "INBOX",
      active_states: ["INBOX", "TODO"],
    },
    {
      path: "tasks.org",
      revision: tasksRevision,
      capture_state: "TODO",
      active_states: ["TODO", "NEXT", "DONE"],
    },
  ];
  return {
    vault: "TestVault",
    snapshot_revision: options.snapshotRevision || "snap-1",
    today: "2026-12-27",
    editing: options.editing !== false,
    files,
    nodes: options.nodes || [
      {
        path: "inbox.org",
        line: 2,
        byte_start: 37,
        byte_end: 48,
        level: 1,
        id: "task-inbox",
        parent_id: null,
        parent_is_external: false,
        title: "Existing",
        kind: "task",
        keyword: "INBOX",
        is_terminal: false,
        priority: null,
        exp_key: null,
        rank: null,
        energy: null,
        scheduled: null,
        deadline: null,
        closed: null,
        tags: [],
        archived: false,
        epic: "",
      },
      {
        path: "tasks.org",
        line: 1,
        byte_start: 0,
        byte_end: 24,
        level: 1,
        id: "task-1",
        parent_id: null,
        parent_is_external: false,
        title: "Existing task",
        kind: "task",
        keyword: "TODO",
        is_terminal: false,
        priority: null,
        exp_key: null,
        rank: null,
        energy: null,
        scheduled: null,
        deadline: null,
        closed: null,
        tags: [],
        archived: false,
        epic: "",
      },
    ],
    views: [
      {
        id: "inbox",
        label: "Inbox",
        query: "kind:task state:INBOX",
        layout: "list",
        sections: [{ label: null, items: [0] }],
      },
      {
        id: "outline",
        label: "Outline",
        query: "archived:false",
        layout: "outline",
        sections: [{ label: "inbox.org", items: [0] }, { label: "tasks.org", items: [1] }],
      },
      {
        id: "list",
        label: "List",
        query: "kind:task archived:false",
        layout: "list",
        sections: [{ label: null, items: [0, 1] }],
      },
    ],
  };
}

const INITIAL_TASKS = "* TODO Existing task\n:PROPERTIES:\n:ID: task-1\n:END:\n";
const INITIAL_INBOX = "#+TODO: INBOX TODO | DONE\r\n* INBOX Existing\r\n";

function createServer(options = {}) {
  const state = {
    snapshot: makeSnapshot(options),
    contents: {
      "inbox.org": options.inboxContent !== undefined ? options.inboxContent : INITIAL_INBOX,
      "tasks.org": options.tasksContent !== undefined ? options.tasksContent : INITIAL_TASKS,
    },
    calls: [],
    ledger: new Map(),
    writes: 0,
    undo: [],
    redo: [],
    gates: options.gates || [],
    mirror: options.mirror || null,
  };

  function currentRevision(path) {
    const file = state.snapshot.files.find((entry) => entry.path === path);
    return file ? file.revision : null;
  }

  function nextRevision() {
    state.writes += 1;
    return `rev-${state.writes + 1}`;
  }

  function appendCaptureContent(source, title, stateWord) {
    const eol = source.includes("\r\n") ? "\r\n" : "\n";
    const separator = source === "" || source.endsWith("\n") ? "" : eol;
    return `${source}${separator}* ${stateWord} ${title}${eol}`;
  }

  function managedContent(stateWord, title, id, priority) {
    const priorityFlag = priority ? ` [#${priority === "high" ? "A" : priority === "medium" ? "B" : "C"}]` : "";
    return `* ${stateWord}${priorityFlag} ${title}\n:PROPERTIES:\n:ID: ${id}\n:EXP_TYPE: task\n:END:\n`;
  }

  function planFor(method, params) {
    const path = params.path;
    const source = state.contents[path];
    if (source === undefined) return { error: rpcError(-32602, `Org file not found in vault: ${path}`) };
    const expected = params.expected_revisions && params.expected_revisions[path];
    if (!expected || expected !== currentRevision(path)) {
      return {
        error: rpcError(-32003, `${path} changed; inspect the source again`),
        ledgerError: rpcError(-32003, `${path} changed; inspect the source again`),
      };
    }
    if (method === "inbox.capture") {
      const file = state.snapshot.files.find((entry) => entry.path === path);
      const keyword = file && file.capture_state === "TODO" ? "TODO" : file && file.capture_state === "INBOX" ? "INBOX" : "TODO";
      const duplicate = state.snapshot.nodes.some(
        (node) => node.path === path && node.title === params.title && node.keyword === keyword && node.level === 1 && !node.parent_id && !node.id
      );
      const after = duplicate ? source : appendCaptureContent(source, params.title, keyword);
      return {
        changed: !duplicate,
        path,
        keyword,
        title: params.title,
        after,
        revision: duplicate ? currentRevision(path) : `rev-pending`,
      };
    }
    if (method === "node.create") {
      if (
        params.id &&
        (state.snapshot.nodes.some((node) => node.id === params.id) || source.includes(`:ID: ${params.id}\n`))
      ) {
        const existing = state.snapshot.nodes.find((node) => node.id === params.id);
        const existingPath = (existing && existing.path) || path;
        const existingLine = (existing && existing.line) || 1;
        return {
          error: rpcError(
            -32003,
            `generated task ID already exists at ${existingPath}:${existingLine}`
          ),
        };
      }
      const file = state.snapshot.files.find((entry) => entry.path === path);
      const active = file && Array.isArray(file.active_states) ? file.active_states : ["TODO"];
      if (!active.includes(params.state)) {
        return { error: rpcError(-32602, `state ${JSON.stringify(params.state)} is not a declared active workflow state`) };
      }
      const id = params.id || `01940000-0000-7000-8000-${String(state.snapshot.nodes.length).padStart(12, "0")}`;
      const eol = source.includes("\r\n") ? "\r\n" : "\n";
      const managedBlock = (level) =>
        managedContent(params.state, params.title, id, params.priority || null)
          .replace(/^\* /, `${"*".repeat(level)} `)
          .replace(/\n/g, eol);
      const placement = params.placement || "end_of_file";
      let after;
      let insertedLevel = 1;
      if (placement === "end_of_file") {
        const separator = source === "" || source.endsWith("\n") ? "" : eol;
        after = `${source}${separator}${managedBlock(1)}`;
      } else {
        if (!params.anchor_id || !source.includes(`:ID: ${params.anchor_id}`)) {
          return { error: rpcError(-32602, "create anchor was not found in the file") };
        }
        const spans = [];
        let start = 0;
        while (start < source.length) {
          const nl = source.indexOf("\n", start);
          const end = nl === -1 ? source.length : nl + 1;
          const contentEnd =
            nl === -1 ? source.length : nl > start && source[nl - 1] === "\r" ? nl - 1 : nl;
          spans.push({ start, end, content: source.slice(start, contentEnd) });
          if (nl === -1) break;
          start = nl + 1;
        }
        const idLine = spans.findIndex((span) =>
          span.content.trim().startsWith(`:ID: ${params.anchor_id}`)
        );
        let anchorIndex = -1;
        for (let index = idLine; index >= 0; index -= 1) {
          if (/^\*+ /.test(spans[index].content)) {
            anchorIndex = index;
            break;
          }
        }
        if (anchorIndex < 0) {
          return { error: rpcError(-32602, "create anchor was not found in the file") };
        }
        const anchorLevel = /^\*+/.exec(spans[anchorIndex].content)[0].length;
        let subtreeEnd = source.length;
        for (let index = anchorIndex + 1; index < spans.length; index += 1) {
          const match = /^(\*+) /.exec(spans[index].content);
          if (match && match[1].length <= anchorLevel) {
            subtreeEnd = spans[index].start;
            break;
          }
        }
        insertedLevel = placement === "last_child" ? anchorLevel + 1 : anchorLevel;
        const insertAt = placement === "before" ? spans[anchorIndex].start : subtreeEnd;
        const prefix =
          insertAt > 0 && !source.slice(0, insertAt).endsWith("\n") ? eol : "";
        after =
          source.slice(0, insertAt) +
          prefix +
          managedBlock(insertedLevel) +
          source.slice(insertAt);
      }
      return {
        changed: true,
        path,
        keyword: params.state,
        title: params.title,
        id,
        priority: params.priority || null,
        after,
        revision: `rev-pending`,
        level: insertedLevel,
      };
    }
    return { error: rpcError(-32601, "method not found") };
  }

  function applyPlan(method, params, plan) {
    const beforeSnapshot = clone(state.snapshot);
    const beforeContents = clone(state.contents);
    const beforeRevision = currentRevision(params.path);
    const next = nextRevision();
    state.contents[params.path] = plan.after;
    const snapshot = clone(state.snapshot);
    snapshot.snapshot_revision = `snap-${state.writes + 1}`;
    const file = snapshot.files.find((entry) => entry.path === params.path);
    file.revision = next;
    if (method === "inbox.capture") {
      const linesBefore = plan.after.split(/\r?\n/).length;
      snapshot.nodes.push({
        path: params.path,
        line: Math.max(1, linesBefore - 2),
        byte_start: plan.after.length - plan.title.length,
        byte_end: plan.after.length,
        level: 1,
        id: null,
        parent_id: null,
        parent_is_external: false,
        title: params.title,
        kind: "task",
        keyword: plan.keyword,
        is_terminal: false,
        priority: null,
        exp_key: null,
        rank: null,
        energy: null,
        scheduled: null,
        deadline: null,
        closed: null,
        tags: [],
        archived: false,
        epic: "",
      });
    } else if (method === "node.create") {
      snapshot.nodes.push({
        path: params.path,
        line: 1,
        byte_start: plan.after.length,
        byte_end: plan.after.length,
        level: plan.level || 1,
        id: plan.id,
        parent_id: null,
        parent_is_external: false,
        title: params.title,
        kind: "task",
        keyword: params.state,
        is_terminal: false,
        priority: params.priority === "high" ? "A" : params.priority === "medium" ? "B" : params.priority === "low" ? "C" : null,
        exp_key: null,
        rank: null,
        energy: null,
        scheduled: null,
        deadline: null,
        closed: null,
        tags: [],
        archived: false,
        epic: "",
      });
    }
    state.snapshot = snapshot;
    const files = [
      {
        path: params.path,
        before_revision: beforeRevision,
        after_revision: next,
        changed: true,
      },
    ];
    state.undo.push({
      snapshot: beforeSnapshot,
      contents: beforeContents,
      files,
      path: params.path,
      beforeRevision,
      afterRevision: next,
    });
    state.redo = [];
    const result = {
      changed: true,
      path: params.path,
      revision: next,
      files,
      undo_token: `undo-${state.writes}`,
      title: params.title,
      state: plan.keyword,
    };
    if (method === "node.create") {
      result.id = plan.id;
      if (params.priority) result.priority = params.priority;
    }
    return result;
  }

  async function handle(request) {
    state.calls.push({
      method: request.method,
      params: request.params ? clone(request.params) : null,
    });
    if (state.mirror && state.mirror.state) {
      state.mirror.state.calls.push({
        method: request.method,
        params: request.params ? clone(request.params) : null,
      });
    }
    return dispatch(request);
  }

  async function dispatch(request) {
    switch (request.method) {
      case "system.ping":
        return rpcResponse({ status: "ok" });
      case "system.commands":
        return rpcResponse({
          commands: [
            "node.create",
            "inbox.capture",
            "node.edit_title",
            "node.set_workflow_state",
          ],
        });
      case "system.capabilities":
        if (options.capabilities === null) return rpcError(-32601, "method not found");
        return rpcResponse(
          options.capabilities || {
            protocol: 1,
            vault: "TestVault",
            vault_id: "vault-1",
            editing: true,
            previews: true,
            undo: true,
            methods: [
              "vault.snapshot",
              "vault.files",
              "mutations.retry_scope",
              "node.edit_title",
              "inbox.capture",
              "node.create",
              "command.preview",
              "history.undo",
              "history.redo",
            ],
            limits: { history_entries: 200, history_bytes: 20 * 1024 * 1024 },
          }
        );
      case "mutations.retry_scope":
        return rpcResponse({ retry_scope: "scope-1" });
      case "diagnostics.list":
        return rpcResponse({
          vault: "TestVault",
          coordination_checked: true,
          count: 0,
          diagnostics: [],
        });
      case "view.query": {
        if (
          request.params &&
          request.params.known_revision === state.snapshot.snapshot_revision
        ) {
          return rpcResponse({
            unchanged: true,
            snapshot_revision: state.snapshot.snapshot_revision,
            today: "2026-12-27",
          });
        }
        const hidden = Boolean(options.hideInboxFromView);
        const files = hidden
          ? state.snapshot.files.filter((file) => file.path !== "inbox.org")
          : state.snapshot.files;
        let nodes = hidden
          ? state.snapshot.nodes.filter((node) => node.path !== "inbox.org")
          : state.snapshot.nodes;
        if (options.omitNodeTitle) {
          nodes = nodes.filter((node) => node.title !== options.omitNodeTitle);
        }
        return rpcResponse({
          snapshot_revision: state.snapshot.snapshot_revision,
          known_revision: state.snapshot.snapshot_revision,
          today: "2026-12-27",
          files,
          query: "archived:false",
          total: nodes.length,
          returned: nodes.length,
          has_more: false,
          grouped: false,
          nodes,
        });
      }
      case "vault.files":
        if (options.filesError) {
          return rpcError(-32008, options.filesError);
        }
        return rpcResponse({
          vault: "TestVault",
          snapshot_revision: state.snapshot.snapshot_revision,
          today: "2026-12-27",
          files: state.snapshot.files,
        });
      case "node.detail": {
        const id = request.params && (request.params.id || request.params.key);
        const node = state.snapshot.nodes.find((entry) => entry.id === id);
        if (!node) return rpcError(-32009, `node id not found: ${id}`);
        const file = state.snapshot.files.find((entry) => entry.path === node.path) || {
          path: node.path,
          revision: currentRevision(node.path),
          capture_state: null,
          active_states: ["OPEN", "REVIEW"],
          workflow_supported: true,
        };
        return rpcResponse({
          vault: "TestVault",
          node,
          file,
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
          tags: [],
          local_tags: [],
          properties: [],
          planning: [],
          checklists: [],
          relations: [],
          activity: [],
          activity_recorded: false,
          workflow: {
            supported: true,
            declaration: "#+TODO: OPEN REVIEW | DONE",
            active: ["OPEN", "REVIEW"],
            terminal: ["DONE"],
          },
          lifecycle: { habit: false, repeating: false },
          children: [],
          open_subtasks: 0,
          diagnostics: [],
          truncated: false,
        });
      }
      case "vault.snapshot":
        if (options.snapshotTooLarge) {
          return rpcError(-32008, "response too large; request may have executed");
        }
        if (
          request.params &&
          request.params.known_revision === state.snapshot.snapshot_revision
        ) {
          return rpcResponse({
            unchanged: true,
            snapshot_revision: state.snapshot.snapshot_revision,
            today: state.snapshot.today,
          });
        }
        return rpcResponse(state.snapshot);
      case "command.preview": {
        const params = request.params || {};
        if (
          params.params &&
          (Object.prototype.hasOwnProperty.call(params.params, "retry_key") ||
            Object.prototype.hasOwnProperty.call(params.params, "retry_scope"))
        ) {
          return rpcError(-32602, "preview must not contain a retry envelope");
        }
        if (!["inbox.capture", "node.create"].includes(params.command)) {
          return rpcError(-32602, "unregistered command method");
        }
        const plan = planFor(params.command, params.params || {});
        if (plan.error) return plan.error;
        return rpcResponse({
          command: params.command,
          changed: plan.changed,
          path: plan.path,
          state: plan.keyword,
          title: plan.title,
          ...(plan.id ? { id: plan.id } : {}),
          files: [
            {
              path: plan.path,
              revision: currentRevision(plan.path),
              after_revision: plan.changed ? "preview-rev" : currentRevision(plan.path),
              changed: plan.changed,
              hunks: plan.changed
                ? [
                    {
                      before_start: state.contents[plan.path].length,
                      before_end: state.contents[plan.path].length,
                      after_start: state.contents[plan.path].length,
                      after_end: plan.after.length,
                      before: "",
                      after: plan.after.slice(state.contents[plan.path].length),
                    },
                  ]
                : [],
            },
          ],
        });
      }
      case "inbox.capture":
      case "node.create": {
        const params = request.params || {};
        if (params.retry_scope !== "scope-1") {
          return rpcError(-32004, "retry scope does not match");
        }
        if (typeof params.retry_key !== "string" || !params.retry_key) {
          return rpcError(-32602, "retry_key is required");
        }
        const fingerprint = JSON.stringify({ method: request.method, params });
        const prior = state.ledger.get(params.retry_key);
        if (prior) {
          if (prior.fingerprint !== fingerprint) {
            return rpcError(-32004, "retry key already used for a different request");
          }
          if (prior.error) return prior.error;
          return rpcResponse(prior.result);
        }
        const plan = planFor(request.method, params);
        if (plan.error) {
          state.ledger.set(params.retry_key, { fingerprint, error: plan.error });
          return plan.error;
        }
        if (!plan.changed) {
          const result = {
            changed: false,
            path: params.path,
            state: plan.keyword,
            title: params.title,
            revision: currentRevision(params.path),
            files: [
              {
                path: params.path,
                before_revision: currentRevision(params.path),
                after_revision: currentRevision(params.path),
                changed: false,
              },
            ],
          };
          state.ledger.set(params.retry_key, { fingerprint, result });
          return rpcResponse(result);
        }
        const result = applyPlan(request.method, params, plan);
        state.ledger.set(params.retry_key, { fingerprint, result });
        return rpcResponse(result);
      }
      case "history.undo":
      case "history.redo": {
        const params = request.params || {};
        if (params.retry_scope !== "scope-1") return rpcError(-32004, "retry scope does not match");
        if (typeof params.retry_key !== "string") return rpcError(-32602, "retry_key is required");
        const fingerprint = JSON.stringify({ method: request.method, params });
        const prior = state.ledger.get(params.retry_key);
        if (prior) {
          if (prior.fingerprint !== fingerprint) return rpcError(-32004, "retry key reused");
          if (prior.error) return prior.error;
          return rpcResponse(prior.result);
        }
        const from = request.method === "history.undo" ? state.undo : state.redo;
        const to = request.method === "history.undo" ? state.redo : state.undo;
        const entry = from.pop();
        if (!entry) {
          const error = rpcError(-32602, request.method === "history.undo" ? "nothing to undo" : "nothing to redo");
          state.ledger.set(params.retry_key, { fingerprint, error });
          return error;
        }
        state.snapshot = clone(entry.snapshot);
        state.contents = clone(entry.contents);
        to.push(entry);
        const result = {
          changed: true,
          files: entry.files.map((file) => ({
            path: file.path,
            before_revision: request.method === "history.undo" ? file.after_revision : file.before_revision,
            after_revision: request.method === "history.undo" ? file.before_revision : file.after_revision,
            changed: true,
          })),
        };
        state.ledger.set(params.retry_key, { fingerprint, result });
        return rpcResponse(result);
      }
      default:
        return rpcError(-32601, "method not found");
    }
  }

  return { state, handle };
}

function createGate(method, mode, message) {
  let enter;
  let release;
  const entered = new Promise((resolve) => {
    enter = resolve;
  });
  const released = new Promise((resolve) => {
    release = resolve;
  });
  return { method, mode, message, used: false, entered, released, enter, release };
}

function createClient(server, options = {}) {
  const sent = [];
  return {
    sent,
    async fetch(url, init) {
      const request = JSON.parse(init.body);
      sent.push({
        method: request.method,
        params: request.params ? clone(request.params) : null,
      });
      const gate = server.state.gates.find(
        (entry) => entry.method === request.method && !entry.used
      );
      if (gate) gate.used = true;
      if (gate && gate.mode === "before") {
        gate.enter();
        await gate.released;
      }
      if (gate && gate.mode === "fail-before") {
        gate.enter();
        throw new TypeError(gate.message || "connection reset");
      }
      if (gate && gate.mode === "lose-after") {
        await server.handle(request);
        gate.enter();
        throw new TypeError(gate.message || "connection reset");
      }
      const response = await server.handle(request);
      if (gate && gate.mode === "after") {
        gate.enter();
        await gate.released;
      }
      return response;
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
    pending() {
      return tasks.size;
    },
  };
}

async function settle() {
  for (let index = 0; index < 60; index += 1) await Promise.resolve();
}

function setup(server, options = {}) {
  const doc = new FakeDocument();
  const clock = createClock();
  const storage = options.storage || memoryStorage();
  const client = createClient(server, options);
  let retryCounter = 0;
  let randomCounter = 0;
  const win = {
    navigator: { platform: "MacIntel" },
    localStorage: storage,
    crypto: {
      randomUUID: () => {
        retryCounter += 1;
        return `${options.retryPrefix || "retry"}-${retryCounter}`;
      },
      getRandomValues: (bytes) => {
        for (let index = 0; index < bytes.length; index += 1) {
          randomCounter += 1;
          bytes[index] = (randomCounter * 17) % 256;
        }
        return bytes;
      },
    },
  };
  const app = createApp({
    document: doc,
    window: win,
    fetch: client.fetch,
    schedule: (callback, milliseconds) => {
      assert.equal(milliseconds, RECONNECT_INTERVAL_MS);
      return { callback };
    },
    setTimeout: (callback, milliseconds) => clock.setTimeout(callback, milliseconds),
    clearTimeout: (id) => clock.clearTimeout(id),
    now: () => new Date(2026, 11, 27, 12, 0, 0),
  });
  return { doc, app, client, clock, storage };
}

async function connect(harness) {
  harness.doc.byId("token").value = "secret-token";
  await harness.doc.byId("connect").click();
  await settle();
}

function countSent(client, method) {
  return client.sent.filter((entry) => entry.method === method).length;
}

function keydown(doc, target, code, extras = {}) {
  const event = {
    type: "keydown",
    target,
    code,
    key: extras.key || "",
    keyCode: extras.keyCode || 0,
    which: extras.which || 0,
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
    stopPropagation() {
      this.stopped = true;
    },
    getModifierState: extras.getModifierState,
  };
  doc.emit("keydown", event);
  return event;
}

function openViaKey(harness) {
  const view = harness.doc.byId("view");
  view.focus();
  const event = keydown(harness.doc, view, "KeyC", { key: "c" });
  assert.equal(event.defaultPrevented, true);
  return event;
}

function typeTitle(harness, value) {
  const input = harness.doc.byId("composer-title");
  assert.ok(input, "missing composer title input");
  input.value = value;
  input.selectionStart = value.length;
  input.selectionEnd = value.length;
  input.emit("input", { target: input });
}

function selectValue(element, value) {
  element.value = value;
  element.emit("change", { target: element });
}

function composerText(harness) {
  return allText(harness.doc.byId("modal-root"));
}

function pressModEnter(harness) {
  const input = harness.doc.byId("composer-title");
  return keydown(harness.doc, input, "Enter", { key: "Enter", metaKey: true });
}

async function fillAndSubmit(harness, title) {
  openViaKey(harness);
  await settle();
  typeTitle(harness, title);
  pressModEnter(harness);
  await settle();
}

test("c and New task open the accessible composer focused on Title with destination and keyword shown before submit", async () => {
  const server = createServer();
  const harness = setup(server);
  await connect(harness);
  const newTask = harness.doc.byId("new-task");
  assert.equal(newTask.disabled, false);
  const firstRow = allElements(
    harness.doc.byId("view"),
    (entry) => entry.classList && entry.classList.contains("node")
  )[0];
  await firstRow.click();
  await settle();
  const selectedBefore = harness.app.state.selectedKey;

  await newTask.click();
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  const dialog = harness.doc.byId("composer-dialog");
  assert.ok(dialog);
  assert.equal(dialog.getAttribute("role"), "dialog");
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  assert.equal(harness.doc.activeElement, harness.doc.byId("composer-title"));
  assert.ok(composerText(harness).includes("Goes to INBOX"));
  assert.ok(composerText(harness).includes("inbox.org"));
  assert.equal(harness.doc.byId("composer-priority"), null, "secondary fields stay folded");
  assert.equal(harness.doc.byId("composer-state"), null);

  harness.doc.byId("composer-properties-toggle").click();
  await settle();
  assert.ok(harness.doc.byId("composer-priority"));
  assert.ok(harness.doc.byId("composer-state"));
  selectValue(harness.doc.byId("composer-priority"), "high");
  assert.ok(composerText(harness).includes("Managed task"));
  assert.ok(composerText(harness).includes("UUIDv7"));

  selectValue(harness.doc.byId("composer-destination"), "tasks.org");
  assert.ok(composerText(harness).includes("Goes to TODO"));
  assert.equal(harness.doc.byId("composer-priority").value, "high");

  typeTitle(harness, "Fresh title");
  const escape = keydown(harness.doc, harness.doc.activeElement, "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  assert.ok(composerText(harness).includes("Save draft"));
  assert.ok(composerText(harness).includes("Discard"));
  assert.ok(composerText(harness).includes("Continue editing"));
  await harness.doc.byId("composer-continue").click();
  await settle();
  assert.equal(harness.doc.activeElement, harness.doc.byId("composer-title"));
  // Clear the dirty content so Esc closes cleanly and returns to the interrupted view.
  typeTitle(harness, "");
  selectValue(harness.doc.byId("composer-priority"), "");
  typeTitle(harness, "");
  const closeEsc = keydown(harness.doc, harness.doc.byId("composer-title"), "Escape", { key: "Escape" });
  assert.equal(closeEsc.defaultPrevented, true);
  await settle();
  assert.equal(harness.app.engine.topLayer(), null);
  assert.equal(harness.doc.byId("modal-root").children.length, 0);
  assert.equal(harness.app.state.selectedKey, selectedBefore);
  assert.equal(harness.doc.activeElement.classList.contains("node"), true);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);
  assert.equal(server.state.writes, 0);
});

test("quick capture previews then applies one CRLF unmanaged append without ID or drawer, saves history and restores focus", async () => {
  const server = createServer();
  const harness = setup(server);
  await connect(harness);
  // Select a row first so focus returns to the interrupted view.
  const view = harness.doc.byId("view");
  const node = allElements(view, (entry) => entry.classList && entry.classList.contains("node"))[0];
  await node.click();
  await settle();
  const before = server.state.contents["inbox.org"];

  openViaKey(harness);
  await settle();
  typeTitle(harness, "  Buy milk  ");
  const gate = createGate("inbox.capture", "after");
  server.state.gates.push(gate);
  const previewGate = createGate("command.preview", "before");
  server.state.gates.push(previewGate);

  pressModEnter(harness);
  await previewGate.entered;
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);
  assert.equal(harness.doc.byId("composer-submit").disabled, true);
  assert.equal(harness.doc.byId("composer-dialog").getAttribute("aria-busy"), "true");
  assert.equal(harness.doc.byId("composer-status").textContent.includes("Saving"), false);

  // Duplicate submits are suppressed while pending.
  pressModEnter(harness);
  await harness.doc.byId("composer-submit").click();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);

  harness.clock.advance(299);
  assert.equal(harness.doc.byId("composer-status").textContent.includes("Saving…"), false);
  harness.clock.advance(1);
  assert.equal(harness.doc.byId("composer-status").textContent, "Saving…");

  previewGate.release();
  await gate.entered;
  const previewCall = harness.client.sent.find((entry) => entry.method === "command.preview");
  const applyCall = harness.client.sent.find((entry) => entry.method === "inbox.capture");
  assert.deepEqual(previewCall.params, {
    command: "inbox.capture",
    params: {
      path: "inbox.org",
      title: "Buy milk",
      expected_revisions: { "inbox.org": "rev-inbox-1" },
    },
  });
  assert.equal(applyCall.params.retry_scope, "scope-1");
  assert.equal(applyCall.params.retry_key, "retry-1");
  assert.equal(applyCall.params.path, "inbox.org");
  assert.equal(applyCall.params.title, "Buy milk");
  assert.equal(harness.doc.byId("composer-status").textContent, "Saving…");
  assert.equal(server.state.writes, 1);

  gate.release();
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.equal(
    server.state.contents["inbox.org"],
    `${before}* INBOX Buy milk\r\n`
  );
  assert.equal(server.state.contents["inbox.org"].includes(":PROPERTIES:"), false);
  assert.equal(server.state.contents["inbox.org"].includes(":ID:"), false);
  assert.equal(harness.app.engine.topLayer(), null);
  assert.equal(harness.doc.byId("modal-root").children.length, 0);
  assert.equal(harness.app.state.history.canUndo(), true);
  assert.match(allText(harness.doc.byId("composer-feedback")), /Captured “Buy milk” in inbox\.org \(INBOX\)/);
  assert.ok(allText(harness.doc.byId("composer-feedback")).includes("Review in Triage"));
  assert.match(harness.doc.byId("announcer").textContent, /Captured/);
  assert.equal(harness.doc.activeElement.classList.contains("node"), true);

  // Undo through the shared history command restores the exact bytes.
  await harness.doc.byId("history-undo").click();
  await settle();
  await settle();
  assert.equal(server.state.contents["inbox.org"], before);
  assert.equal(harness.doc.byId("history-feedback").textContent, "Undid Capture task.");
  assert.equal(harness.app.state.history.canUndo(), false);
  assert.equal(harness.doc.byId("composer-feedback").hidden, true);
  assert.equal(allText(harness.doc.byId("composer-feedback")), "");

  assert.equal(harness.app.state.history.canRedo(), true);
  await harness.doc.byId("history-redo").click();
  await settle();
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "history.redo"), 1);
  assert.equal(harness.doc.byId("history-feedback").textContent, "Redid Capture task.");
  assert.equal(harness.app.state.history.canUndo(), true);
  assert.equal(harness.doc.byId("composer-feedback").hidden, true);
  assert.equal(allText(harness.doc.byId("composer-feedback")), "");
});

test("managed property path allocates a fresh UUIDv7 ID and sends state and priority through node.create", async () => {
  const server = createServer();
  const harness = setup(server);
  await connect(harness);
  openViaKey(harness);
  await settle();
  harness.doc.byId("composer-properties-toggle").click();
  await settle();
  selectValue(harness.doc.byId("composer-priority"), "high");
  typeTitle(harness, "Call bank");
  assert.ok(composerText(harness).includes("Goes to INBOX"));
  assert.ok(composerText(harness).includes("Managed task"));
  pressModEnter(harness);
  await settle();
  await settle();

  assert.equal(countSent(harness.client, "inbox.capture"), 0);
  assert.equal(countSent(harness.client, "node.create"), 1);
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(preview.params.command, "node.create");
  assert.equal(preview.params.params.path, "inbox.org");
  assert.equal(preview.params.params.state, "INBOX");
  assert.equal(preview.params.params.priority, "high");
  assert.equal(preview.params.params.title, "Call bank");
  assert.match(
    apply.params.id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  );
  assert.equal(apply.params.id, preview.params.params.id);
  assert.equal(apply.params.retry_key, "retry-1");
  assert.equal(apply.params.actor_label, "browser-capture");
  assert.equal(
    server.state.contents["inbox.org"].includes(
      `\r\n* INBOX [#A] Call bank\r\n:PROPERTIES:\r\n:ID: ${apply.params.id}\r\n:EXP_TYPE: task\r\n:END:\r\n`
    ),
    true
  );
  assert.equal(harness.app.state.history.canUndo(), true);
  assert.equal(harness.app.engine.topLayer(), null);
});


test("paged editing services capture through bounded vault.files destination metadata, preview/apply and view.query refresh", async () => {
  const server = createServer({
    capabilities: {
      protocol_version: 1,
      vault: "TestVault",
      vault_id: "vault-paged",
      editing: true,
      previews: true,
      undo: true,
      methods: [
        "system.capabilities",
        "view.query",
        "node.detail",
        "search.query",
        "diagnostics.list",
        "vault.files",
        "mutations.retry_scope",
        "node.edit_title",
        "inbox.capture",
        "node.create",
        "command.preview",
        "history.undo",
        "history.redo",
      ],
      limits: { view_page_default: 50, history_entries: 200, history_bytes: 20 * 1024 * 1024 },
    },
  });
  const harness = setup(server);
  await connect(harness);
  assert.equal(harness.app.state.mode, "paged");
  assert.equal(harness.doc.byId("new-task").disabled, false);
  await harness.app.navigate("/triage");
  await settle();
  openViaKey(harness);
  await settle();
  typeTitle(harness, "Paged capture");
  assert.ok(composerText(harness).includes("Goes to INBOX"));
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.equal(server.state.writes, 1);
  assert.ok(server.state.calls.some((call) => call.method === "view.query"));
  assert.equal(harness.app.engine.topLayer(), null);
  assert.ok(allText(harness.doc.byId("view")).includes("Paged capture"));
  assert.equal(harness.doc.byId("composer-feedback").hidden, false);
  assert.match(allText(harness.doc.byId("composer-feedback")), /Paged capture/);
  await harness.doc.byId("reload").click();
  await settle();
  await settle();
  assert.equal(harness.doc.byId("composer-feedback").hidden, true);
  assert.equal(allText(harness.doc.byId("composer-feedback")), "");
});

test("empty titles and empty/invalid destinations never send preview or mutation RPCs", async () => {
  const server = createServer();
  const harness = setup(server);
  await connect(harness);
  openViaKey(harness);
  await settle();
  typeTitle(harness, "   ");
  await harness.doc.byId("composer-submit").click();
  await settle();
  assert.equal(harness.doc.byId("composer-error").textContent, "Title must not be blank.");
  assert.equal(harness.doc.byId("composer-dialog").hidden, false);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);
  assert.equal(countSent(harness.client, "node.create"), 0);
  assert.equal(server.state.writes, 0);

  // Clear the title; a missing default destination prompts another existing file.
  typeTitle(harness, "");
  selectValue(harness.doc.byId("composer-destination"), "tasks.org");
  // Changing destination keeps validation local; metadata-like titles are refused too.
  typeTitle(harness, "* Oops");
  pressModEnter(harness);
  await settle();
  assert.match(harness.doc.byId("composer-error").textContent, /must not start with \*/);
  assert.equal(countSent(harness.client, "command.preview"), 0);
});

test("IME composition never submits or sends commands; Enter and Mod-Enter submit only after composition ends", async () => {
  const server = createServer();
  const harness = setup(server);
  await connect(harness);
  openViaKey(harness);
  await settle();
  const input = harness.doc.byId("composer-title");
  typeTitle(harness, "Buy milk");
  const logBefore = harness.app.state.commandLog.length;
  harness.doc.emit("compositionstart", { target: input });
  const composingEnter = keydown(harness.doc, input, "Enter", {
    key: "Enter",
    isComposing: true,
  });
  const composingMod = keydown(harness.doc, input, "Enter", {
    key: "Enter",
    metaKey: true,
    isComposing: true,
  });
  const composingEsc = keydown(harness.doc, input, "Escape", {
    key: "Escape",
    isComposing: true,
  });
  keydown(harness.doc, input, "Process", { key: "Process", keyCode: 229 });
  assert.equal(composingEnter.defaultPrevented, false);
  assert.equal(composingMod.defaultPrevented, false);
  assert.equal(composingEsc.defaultPrevented, false);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);
  assert.equal(harness.app.state.commandLog.length, logBefore);
  harness.doc.emit("compositionend", { target: input });
  await settle();
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
});

test("explicit capture draft resume survives reload, debounces 300 ms, never auto-swaps fresh typing and clears on confirmation", async () => {
  const storage = memoryStorage();
  const server = createServer();
  const harness = setup(server, { storage });
  await connect(harness);
  openViaKey(harness);
  await settle();
  typeTitle(harness, "Draft capture");
  assert.equal(harness.clock.pending(), 1);
  assert.equal(storage.getItem("exponential.web.drafts.vault-1"), null);
  harness.clock.advance(299);
  assert.equal(storage.getItem("exponential.web.drafts.vault-1"), null);
  harness.clock.advance(1);
  const envelope = JSON.parse(storage.getItem("exponential.web.drafts.vault-1"));
  assert.equal(envelope.drafts.length, 1);
  assert.equal(envelope.drafts[0].kind, "capture");
  assert.equal(envelope.drafts[0].content, "Draft capture");
  assert.equal(envelope.drafts[0].fields.destination, "inbox.org");
  assert.deepEqual(envelope.drafts[0].base_revisions, { "inbox.org": "rev-inbox-1" });
  assert.equal(envelope.drafts[0].content.includes("secret-token"), false);

  // A dirty Esc guard saves explicitly and closes; reopening offers Resume draft with age and destination.
  const esc = keydown(harness.doc, harness.doc.byId("composer-title"), "Escape", { key: "Escape" });
  assert.equal(esc.defaultPrevented, true);
  await harness.doc.byId("composer-save-draft").click();
  await settle();
  assert.equal(harness.app.engine.topLayer(), null);
  assert.match(harness.doc.byId("announcer").textContent, /Draft saved locally/);

  // Simulate reload/restart with the same storage in a new app instance.
  const secondServer = createServer();
  const second = setup(secondServer, { storage });
  await connect(second);
  const newTask = second.doc.byId("new-task");
  assert.equal(newTask.disabled, false);
  openViaKey(second);
  await settle();
  const offer = second.doc.byId("composer-resume-offer");
  assert.ok(offer, "expected resume draft offer");
  assert.ok(composerText(second).includes("Resume draft"));
  assert.ok(composerText(second).includes("inbox.org"));
  assert.match(composerText(second), /just now|minutes? ago/);
  assert.equal(second.doc.byId("composer-title").value, "", "fresh capture starts blank");

  // Fresh typing must not swap in the old title.
  typeTitle(second, "Brand new");
  assert.equal(second.doc.byId("composer-title").value, "Brand new");
  assert.equal(second.doc.byId("composer-resume-offer").hidden, true);

  // A new page instance resumes explicitly from the sidebar Drafts list.
  const thirdServer = createServer();
  const third = setup(thirdServer, { storage });
  await connect(third);
  const resumeButton = allElements(
    third.doc.byId("drafts-list"),
    (node) => node.getAttribute && node.getAttribute("data-draft-action") === "recover"
  )[0];
  assert.ok(resumeButton, "expected capture Resume draft button in Drafts");
  assert.ok(allText(third.doc.byId("drafts-list")).includes("Resume draft"));
  assert.ok(allText(third.doc.byId("drafts-list")).includes("inbox.org"));
  await resumeButton.click();
  await settle();
  assert.equal(third.doc.byId("composer-title").value, "Draft capture");
  assert.equal(third.app.engine.topLayer().kind, "composer");

  pressModEnter(third);
  await settle();
  await settle();
  assert.equal(countSent(third.client, "inbox.capture"), 1);
  assert.equal(thirdServer.state.writes, 1);
  const envelopes = JSON.parse(storage.getItem("exponential.web.drafts.vault-1") || "null");
  assert.ok(
    envelopes === null || envelopes.drafts.every((draft) => draft.kind !== "capture"),
    "confirmed capture removes its local draft"
  );
  assert.equal(third.doc.byId("drafts-section").hidden, true);
});


test("stale capture drafts show Compare/Copy/Discard, never auto-apply or offer fresh resume", async () => {
  const storage = memoryStorage();
  storage.setItem(
    "exponential.web.drafts.vault-1",
    JSON.stringify({
      schema: "exponential.web.drafts",
      schemaVersion: 1,
      drafts: [
        {
          id: "capture:new:capture",
          kind: "capture",
          target: "new",
          field: "capture",
          content: "Old draft",
          fields: { destination: "inbox.org" },
          base_revisions: { "inbox.org": "rev-inbox-old" },
          created_at: 1798372800000,
          updated_at: 1798372800000,
          expires_at: 1798372800000 + 7 * 24 * 60 * 60 * 1000,
        },
      ],
    })
  );
  const server = createServer();
  const harness = setup(server, { storage });
  await connect(harness);
  const draftsText = allText(harness.doc.byId("drafts-list"));
  assert.ok(draftsText.includes("Capture: Old draft"));
  assert.ok(draftsText.includes("Based on an older revision"));
  assert.ok(draftsText.includes("Compare"));
  assert.ok(draftsText.includes("Copy text"));
  assert.ok(draftsText.includes("Discard"));
  const recover = allElements(
    harness.doc.byId("drafts-list"),
    (node) => node.getAttribute && node.getAttribute("data-draft-action") === "recover"
  )[0];
  assert.equal(recover, undefined, "stale capture draft cannot recover automatically");

  openViaKey(harness);
  await settle();
  assert.equal(harness.doc.byId("composer-title").value, "");
  assert.equal(harness.doc.byId("composer-resume-offer"), null);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);
});

test("stale target keeps fields and draft, sends zero apply, offers Reload/Copy and explicitly resubmits with fresh revision", async () => {
  const storage = memoryStorage();
  const server = createServer();
  const tabA = setup(server, { storage, retryPrefix: "retry-A" });
  const tabB = setup(server, { storage, retryPrefix: "retry-B" });
  await connect(tabA);
  await connect(tabB);
  openViaKey(tabA);
  await settle();
  typeTitle(tabA, "From A");
  tabA.clock.advance(300);
  assert.ok(storage.getItem("exponential.web.drafts.vault-1"));

  // Tab B captures into inbox.org first, changing its revision.
  openViaKey(tabB);
  await settle();
  typeTitle(tabB, "From B");
  pressModEnter(tabB);
  await settle();
  await settle();
  assert.equal(countSent(tabB.client, "inbox.capture"), 1);
  assert.equal(server.state.writes, 1);

  pressModEnter(tabA);
  await settle();
  await settle();
  assert.equal(countSent(tabA.client, "command.preview"), 1);
  assert.equal(countSent(tabA.client, "inbox.capture"), 0);
  assert.equal(server.state.writes, 1);
  assert.equal(tabA.doc.byId("composer-title").value, "From A");
  assert.equal(tabA.doc.byId("composer-status").textContent, "This file changed. Your draft is here.");
  assert.equal(
    tabA.doc.byId("live-assertive").textContent,
    "This file changed. Your draft is here."
  );
  assert.equal(tabA.doc.byId("composer-submit").disabled, true);
  assert.ok(tabA.doc.byId("composer-reload"));
  assert.ok(tabA.doc.byId("composer-copy"));
  assert.ok(storage.getItem("exponential.web.drafts.vault-1").includes("From A"));

  // Automatic reconnect/reload does not resend anything.
  await tabA.app.checkConnection();
  pressModEnter(tabA);
  await settle();
  assert.equal(countSent(tabA.client, "inbox.capture"), 0);

  await tabA.doc.byId("composer-reload").click();
  await settle();
  assert.equal(tabA.doc.byId("stale").hidden, true);
  assert.equal(tabA.doc.byId("composer-title").value, "From A");
  assert.equal(tabA.doc.byId("composer-submit").disabled, false);

  pressModEnter(tabA);
  await settle();
  await settle();
  const applyCalls = tabA.client.sent.filter((entry) => entry.method === "inbox.capture");
  assert.equal(applyCalls.length, 1);
  assert.equal(applyCalls[0].params.expected_revisions["inbox.org"], "rev-2");
  assert.equal(server.state.writes, 2);
  assert.match(server.state.contents["inbox.org"], /\* INBOX From B\r\n\* INBOX From A\r\n$/);
  assert.equal(tabA.app.engine.topLayer(), null);
});

test("lost capture response keeps draft, blocks automatic replay, shows possible match after Reload and never duplicates", async () => {
  const storage = memoryStorage();
  const server = createServer();
  const harness = setup(server, { storage });
  await connect(harness);
  openViaKey(harness);
  await settle();
  typeTitle(harness, "Lost capture");
  const loseGate = createGate("inbox.capture", "lose-after");
  server.state.gates.push(loseGate);
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal(harness.doc.byId("composer-status").textContent, "We couldn’t confirm the save. Check the file before trying again.");
  assert.equal(
    harness.doc.byId("live-assertive").textContent,
    "We couldn’t confirm the save. Check the file before trying again."
  );
  assert.equal(harness.doc.byId("composer-title").value, "Lost capture");
  assert.equal(harness.doc.byId("composer-submit").disabled, true);
  assert.ok(storage.getItem("exponential.web.drafts.vault-1").includes("Lost capture"));

  // Repeated submit and reconnect probes send zero mutations.
  pressModEnter(harness);
  await harness.app.checkConnection();
  await harness.app.checkConnection();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);

  await harness.doc.byId("composer-reload").click();
  await settle();
  assert.equal(harness.doc.byId("stale").hidden, true);
  assert.match(harness.doc.byId("composer-status").textContent, /Possible match: inbox\.org:\d+/);
  assert.equal(harness.doc.byId("composer-title").value, "Lost capture");
  assert.equal(harness.doc.byId("composer-submit").disabled, false);

  // Explicit resubmit previews the already-present capture as unchanged and performs no apply.
  pressModEnter(harness);
  await settle();
  await settle();
  const applies = harness.client.sent.filter((entry) => entry.method === "inbox.capture");
  assert.equal(applies.length, 1, "no second apply after reload reconciliation");
  assert.equal(server.state.writes, 1);
  assert.equal(
    (server.state.contents["inbox.org"].match(/\* INBOX Lost capture/g) || []).length,
    1
  );
  assert.equal(harness.app.engine.topLayer(), null);
  assert.match(harness.doc.byId("announcer").textContent, /already exists|no change/i);
});

test("transport failure before capture write blocks replay, preserves draft and resubmits with the same retry key after reload", async () => {
  const server = createServer();
  const harness = setup(server);
  await connect(harness);
  openViaKey(harness);
  await settle();
  typeTitle(harness, "Retry capture");
  const failGate = createGate("inbox.capture", "fail-before");
  server.state.gates.push(failGate);
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.equal(server.state.writes, 0);
  assert.equal(harness.doc.byId("composer-status").textContent, "We couldn’t confirm the save. Check the file before trying again.");
  const firstKey = harness.client.sent.find((entry) => entry.method === "inbox.capture").params.retry_key;
  pressModEnter(harness);
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);

  await harness.doc.byId("composer-reload").click();
  await settle();
  assert.equal(harness.doc.byId("composer-submit").disabled, false);
  pressModEnter(harness);
  await settle();
  await settle();
  const applies = harness.client.sent.filter((entry) => entry.method === "inbox.capture");
  assert.equal(applies.length, 2);
  assert.equal(applies[0].params.retry_key, firstKey);
  assert.equal(applies[1].params.retry_key, firstKey);
  assert.equal(server.state.writes, 1);
  assert.equal(harness.app.engine.topLayer(), null);
});

test("read-only and S1 services without editing capabilities refuse composer with zero preview/mutation calls or bytes", async () => {
  // Read-only snapshot fallback.
  const readOnlyServer = createServer({
    editing: false,
    capabilities: {
      protocol: 1,
      vault: "TestVault",
      vault_id: "vault-ro",
      editing: false,
      methods: ["vault.snapshot", "system.capabilities"],
      limits: {},
    },
  });
  const readOnly = setup(readOnlyServer);
  await connect(readOnly);
  assert.equal(readOnly.doc.byId("new-task").disabled, true);
  assert.match(readOnly.doc.byId("new-task").getAttribute("title"), /read-only/i);
  await readOnly.doc.byId("new-task").click();
  openViaKey(readOnly);
  await settle();
  assert.equal(readOnly.app.engine.topLayer(), null);
  assert.equal(readOnly.doc.byId("modal-root").children.length, 0);
  assert.equal(countSent(readOnly.client, "command.preview"), 0);
  assert.equal(countSent(readOnly.client, "inbox.capture"), 0);
  assert.equal(countSent(readOnly.client, "node.create"), 0);
  assert.equal(readOnlyServer.state.writes, 0);
  assert.equal(readOnlyServer.state.contents["inbox.org"], INITIAL_INBOX);

  // Paged S1 service with reads but no editing capability.
  const pagedServer = createServer({
    capabilities: {
      protocol_version: 1,
      vault: "TestVault",
      vault_id: "vault-s1",
      editing: false,
      methods: [
        "system.capabilities",
        "view.query",
        "node.detail",
        "search.query",
        "diagnostics.list",
        "vault.snapshot",
      ],
      limits: { view_page_default: 50 },
    },
  });
  const paged = setup(pagedServer);
  await connect(paged);
  assert.equal(paged.app.state.mode, "paged");
  assert.equal(paged.doc.byId("new-task").disabled, true);
  assert.match(paged.doc.byId("new-task").getAttribute("title"), /read-only/i);
  await paged.doc.byId("new-task").click();
  openViaKey(paged);
  await settle();
  assert.equal(paged.app.engine.topLayer(), null);
  assert.equal(countSent(paged.client, "command.preview"), 0);
  assert.equal(countSent(paged.client, "inbox.capture"), 0);
  assert.equal(countSent(paged.client, "node.create"), 0);
  assert.equal(pagedServer.state.writes, 0);
  assert.equal(pagedServer.state.contents["inbox.org"], INITIAL_INBOX);
});

test("missing default destination prompts for an existing file; TODO destination bypasses intake without Review in Triage", async () => {
  const server = createServer({
    files: [
      {
        path: "tasks.org",
        revision: "rev-tasks-1",
        capture_state: "TODO",
        active_states: ["TODO", "NEXT", "DONE"],
      },
    ],
  });
  server.state.snapshot = makeSnapshot();
  server.state.snapshot.files = [
    {
      path: "tasks.org",
      revision: "rev-tasks-1",
      capture_state: "TODO",
      active_states: ["TODO", "NEXT", "DONE"],
    },
  ];
  server.state.snapshot.nodes = server.state.snapshot.nodes.filter((node) => node.path === "tasks.org");
  const harness = setup(server);
  await connect(harness);
  openViaKey(harness);
  await settle();
  assert.match(harness.doc.byId("composer-missing-destination").textContent, /inbox\.org is not an existing Org file/);
  assert.equal(harness.doc.byId("composer-submit").disabled, true);
  assert.equal(harness.doc.byId("composer-destination").value, "");
  typeTitle(harness, "Existing target");
  selectValue(harness.doc.byId("composer-destination"), "tasks.org");
  assert.ok(composerText(harness).includes("Goes to TODO"));
  assert.equal(harness.doc.byId("composer-submit").disabled, false);
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.ok(server.state.contents["tasks.org"].endsWith("* TODO Existing target\n"));
  const feedback = allText(harness.doc.byId("composer-feedback"));
  assert.match(feedback, /Captured “Existing target” in tasks\.org \(TODO\)/);
  assert.equal(feedback.includes("Review in Triage"), false);
  assert.equal(harness.doc.byId("composer-review-triage"), null);
});

const PAGED_EDITING_CAPABILITIES = Object.freeze({
  protocol_version: 1,
  vault: "TestVault",
  vault_id: "vault-paged",
  editing: true,
  previews: true,
  undo: true,
  methods: [
    "system.capabilities",
    "view.query",
    "node.detail",
    "search.query",
    "diagnostics.list",
    "vault.files",
    "mutations.retry_scope",
    "node.edit_title",
    "inbox.capture",
    "node.create",
    "command.preview",
    "history.undo",
    "history.redo",
  ],
  limits: { view_page_default: 50, history_entries: 200, history_bytes: 20 * 1024 * 1024 },
});

test("paged capture uses bounded vault.files metadata when full snapshot exceeds the response limit and inbox.org is outside the current view", async () => {
  const server = createServer({
    snapshotTooLarge: true,
    hideInboxFromView: true,
    capabilities: PAGED_EDITING_CAPABILITIES,
  });
  const harness = setup(server);
  await connect(harness);
  assert.equal(harness.app.state.mode, "paged");
  assert.equal(harness.doc.byId("new-task").disabled, false);

  openViaKey(harness);
  await settle();
  assert.equal(countSent(harness.client, "vault.files"), 1);
  assert.equal(countSent(harness.client, "vault.snapshot"), 0);
  const destination = harness.doc.byId("composer-destination");
  assert.ok(destination);
  assert.equal(destination.value, "inbox.org");
  const optionValues = allElements(
    destination,
    (node) => node.tagName === "OPTION"
  ).map((node) => node.value);
  assert.ok(optionValues.includes("inbox.org"));
  assert.ok(allText(harness.doc.byId("composer-footer")).includes("Goes to INBOX"));
  typeTitle(harness, "Outside view capture");
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.equal(countSent(harness.client, "vault.snapshot"), 0);
  assert.equal(server.state.writes, 1);
  assert.ok(server.state.contents["inbox.org"].includes("* INBOX Outside view capture\r\n"));
  assert.equal(harness.app.engine.topLayer(), null);
});

test("bounded metadata failures surface the real error without a partial destination list", async () => {
  const server = createServer({
    filesError: "vault file metadata failed: response too large",
    capabilities: PAGED_EDITING_CAPABILITIES,
  });
  const harness = setup(server);
  await connect(harness);
  openViaKey(harness);
  await settle();
  assert.equal(harness.doc.byId("composer-error").hidden, false);
  assert.match(
    harness.doc.byId("composer-error").textContent,
    /Could not load vault files: vault file metadata failed: response too large/
  );
  assert.equal(harness.app.state.captureFiles.length, 0);
  assert.equal(harness.doc.byId("composer-submit").disabled, true);
  typeTitle(harness, "No partial list");
  pressModEnter(harness);
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);
  assert.equal(server.state.writes, 0);
});

test("external edits while the composer is open mark the view stale without overwriting snapshotRevision, block submit and reconcile on Reload", async () => {
  const server = createServer({ capabilities: PAGED_EDITING_CAPABILITIES });
  const harness = setup(server);
  await connect(harness);
  await harness.app.navigate("/triage");
  await settle();
  const loadedRevision = harness.app.state.snapshotRevision;
  assert.equal(loadedRevision, "snap-1");
  openViaKey(harness);
  await settle();
  assert.equal(harness.app.state.snapshotRevision, loadedRevision);
  assert.ok(allText(harness.doc.byId("composer-footer")).includes("Goes to INBOX"));

  // Another tab edits inbox.org after this tab loaded the view and opened the composer.
  server.state.snapshot.snapshot_revision = "snap-2";
  server.state.snapshot.files.find((file) => file.path === "inbox.org").revision = "rev-inbox-2";
  await harness.app.checkConnection();
  await settle();
  assert.equal(harness.app.state.stale, true);
  assert.equal(harness.app.state.snapshotRevision, loadedRevision);
  assert.equal(harness.doc.byId("stale").hidden, false);
  assert.equal(harness.doc.byId("composer-submit").disabled, true);
  assert.equal(harness.doc.byId("composer-recovery").hidden, false);
  assert.equal(harness.doc.byId("composer-reload").hidden, false);
  assert.match(harness.doc.byId("composer-status").textContent, /Reload/i);

  typeTitle(harness, "After external edit");
  pressModEnter(harness);
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "inbox.capture"), 0);

  await harness.doc.byId("composer-reload").click();
  await settle();
  assert.equal(harness.doc.byId("stale").hidden, true);
  assert.equal(harness.app.state.snapshotRevision, "snap-2");
  assert.equal(harness.doc.byId("composer-submit").disabled, false);
  pressModEnter(harness);
  await settle();
  await settle();
  const apply = harness.client.sent.find((entry) => entry.method === "inbox.capture");
  assert.ok(apply);
  assert.equal(apply.params.expected_revisions["inbox.org"], "rev-inbox-2");
  assert.equal(server.state.writes, 1);
});

test("metadata snapshot revision mismatch on composer open marks stale instead of advancing the workspace revision", async () => {
  const server = createServer({ capabilities: PAGED_EDITING_CAPABILITIES });
  const harness = setup(server);
  await connect(harness);
  assert.equal(harness.app.state.snapshotRevision, "snap-1");
  server.state.snapshot.snapshot_revision = "snap-meta-2";
  server.state.snapshot.files.find((file) => file.path === "inbox.org").revision = "rev-meta-2";
  openViaKey(harness);
  await settle();
  assert.equal(harness.app.state.snapshotRevision, "snap-1");
  assert.equal(harness.app.state.stale, true);
  assert.equal(harness.doc.byId("stale").hidden, false);
  assert.equal(harness.doc.byId("composer-submit").disabled, true);
  assert.equal(harness.doc.byId("composer-recovery").hidden, false);
  assert.match(harness.doc.byId("composer-status").textContent, /Reload/i);
  await harness.app.checkConnection();
  assert.equal(harness.app.state.snapshotRevision, "snap-1");
  assert.equal(harness.app.state.stale, true);
});

test("held metadata refresh preserves focus and selection and revalidates a stale resume-draft offer", async () => {
  const storage = memoryStorage();
  storage.setItem(
    "exponential.web.drafts.vault-paged",
    JSON.stringify({
      schema: "exponential.web.drafts",
      schemaVersion: 1,
      drafts: [
        {
          id: "capture:new:capture",
          kind: "capture",
          target: "new",
          field: "capture",
          content: "Resume me",
          fields: { destination: "inbox.org" },
          base_revisions: { "inbox.org": "rev-inbox-1" },
          created_at: 1798372800000,
          updated_at: 1798372800000,
          expires_at: 1798372800000 + 7 * 24 * 60 * 60 * 1000,
        },
      ],
    })
  );
  const server = createServer({ capabilities: PAGED_EDITING_CAPABILITIES });
  const harness = setup(server, { storage });
  await connect(harness);
  assert.match(allText(harness.doc.byId("drafts-list")), /Resume draft/);
  // Change the authoritative file revision while the metadata fetch is held.
  server.state.snapshot.files.find((file) => file.path === "inbox.org").revision = "rev-inbox-2";
  const gate = createGate("vault.files", "before");
  server.state.gates.push(gate);
  openViaKey(harness);
  await gate.entered;
  assert.ok(harness.doc.byId("composer-resume-offer"));
  const destination = harness.doc.byId("composer-destination");
  destination.focus();
  assert.equal(harness.doc.activeElement, destination);
  gate.release();
  await settle();
  assert.equal(
    allElements(harness.doc.byId("modal-root"), (node) => node.id === "composer-resume-offer")[0] ||
      allElements(harness.doc.byId("modal-root"), (node) => node.getAttribute && node.getAttribute("id") === "composer-resume-offer")[0],
    undefined
  );
  assert.equal(harness.app.state.composer.resumeDraftId, null);
  assert.equal(harness.doc.activeElement.getAttribute("id"), "composer-destination");
  assert.match(allText(harness.doc.byId("drafts-list")), /Based on an older revision/);

  // A fresh composer preserves title focus and selection across a held metadata refresh.
  const freshServer = createServer({ capabilities: PAGED_EDITING_CAPABILITIES });
  const fresh = setup(freshServer);
  await connect(fresh);
  const freshGate = createGate("vault.files", "before");
  freshServer.state.gates.push(freshGate);
  openViaKey(fresh);
  await freshGate.entered;
  const title = fresh.doc.byId("composer-title");
  title.focus();
  fresh.doc.byId("composer-title").value = "Focus text";
  fresh.doc.byId("composer-title").emit("input", { target: fresh.doc.byId("composer-title") });
  fresh.doc.byId("composer-title").setSelectionRange(2, 4, "forward");
  freshGate.release();
  await settle();
  assert.equal(fresh.doc.activeElement.getAttribute("id"), "composer-title");
  assert.equal(fresh.doc.byId("composer-title").selectionStart, 2);
  assert.equal(fresh.doc.byId("composer-title").selectionEnd, 4);
  assert.ok(allText(fresh.doc.byId("composer-footer")).includes("Goes to INBOX"));
});

test("managed lost reply reconciles by confirmed ID, disables duplicate submit and offers Open task", async () => {
  const storage = memoryStorage();
  const server = createServer();
  const harness = setup(server, { storage });
  await connect(harness);
  openViaKey(harness);
  await settle();
  harness.doc.byId("composer-properties-toggle").click();
  await settle();
  selectValue(harness.doc.byId("composer-priority"), "high");
  typeTitle(harness, "Lost managed");
  const loseGate = createGate("node.create", "lose-after");
  server.state.gates.push(loseGate);
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal(harness.doc.byId("composer-status").textContent, "We couldn’t confirm the save. Check the file before trying again.");
  const createdNode = server.state.snapshot.nodes.find((node) => node.title === "Lost managed");
  assert.ok(createdNode && createdNode.id);

  await harness.doc.byId("composer-reload").click();
  await settle();
  assert.equal(harness.app.state.stale, false);
  assert.match(harness.doc.byId("composer-status").textContent, /Possible match: inbox\.org:\d+/);
  assert.match(harness.doc.byId("composer-status").textContent, /already exists/);
  assert.equal(harness.doc.byId("composer-submit").disabled, true);
  assert.equal(harness.doc.byId("composer-open-match").hidden, false);
  pressModEnter(harness);
  await harness.doc.byId("composer-submit").click();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal(
    (server.state.contents["inbox.org"].match(/Lost managed/g) || []).length,
    1
  );

  await harness.doc.byId("composer-open-match").click();
  await settle();
  assert.equal(harness.app.engine.topLayer(), null);
  assert.equal(harness.doc.byId("modal-root").children.length, 0);
  const envelope = JSON.parse(storage.getItem("exponential.web.drafts.vault-1") || "null");
  assert.ok(
    envelope === null || envelope.drafts.every((draft) => draft.kind !== "capture")
  );
});

test("managed duplicate preview error carries path:line and reconciliation disables resubmit", async () => {
  const server = createServer();
  const harness = setup(server);
  await connect(harness);
  openViaKey(harness);
  await settle();
  harness.doc.byId("composer-properties-toggle").click();
  await settle();
  selectValue(harness.doc.byId("composer-priority"), "low");
  typeTitle(harness, "Duplicate managed");
  harness.app.state.composer.managedId = "task-inbox";
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "command.preview"), 1);
  assert.equal(countSent(harness.client, "node.create"), 0);
  assert.equal(server.state.writes, 0);
  assert.match(
    harness.doc.byId("composer-status").textContent,
    /Possible match: inbox\.org:2 \(task already exists; no duplicate created\)/
  );
  assert.equal(harness.doc.byId("composer-submit").disabled, true);
  assert.equal(harness.doc.byId("composer-open-match").hidden, false);
  pressModEnter(harness);
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 0);
  assert.equal(countSent(harness.client, "command.preview"), 1);
  await harness.doc.byId("composer-open-match").click();
  await settle();
  assert.equal(harness.app.engine.topLayer(), null);
});

test("capture-only paged capabilities without node.edit_title still allow New task and capture", async () => {
  const capabilities = {
    protocol_version: 1,
    vault: "TestVault",
    vault_id: "vault-capture-only",
    editing: true,
    previews: true,
    undo: true,
    methods: [
      "system.capabilities",
      "view.query",
      "node.detail",
      "search.query",
      "diagnostics.list",
      "vault.files",
      "mutations.retry_scope",
      "inbox.capture",
      "node.create",
      "command.preview",
      "history.undo",
      "history.redo",
    ],
    limits: { view_page_default: 50, history_entries: 200, history_bytes: 20 * 1024 * 1024 },
  };
  const server = createServer({ capabilities });
  const harness = setup(server);
  await connect(harness);
  assert.equal(harness.app.state.mode, "paged");
  assert.equal(harness.doc.byId("new-task").disabled, false);
  assert.match(harness.doc.byId("new-task").getAttribute("title"), /Create a task/i);
  openViaKey(harness);
  await settle();
  typeTitle(harness, "Capture only");
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 1);
  assert.equal(server.state.writes, 1);
  assert.ok(server.state.contents["inbox.org"].includes("* INBOX Capture only\r\n"));
});

test("inline composer errors outside failed phase remain visible", async () => {
  const server = createServer({ capabilities: PAGED_EDITING_CAPABILITIES });
  const harness = setup(server);
  await connect(harness);
  openViaKey(harness);
  await settle();
  harness.app.state.captureFiles.find((file) => file.path === "inbox.org").revision = null;
  harness.app.state.workspace.files = [];
  harness.app.state.vaultFileRevisions = {};
  typeTitle(harness, "Missing revision");
  pressModEnter(harness);
  await settle();
  assert.equal(harness.doc.byId("composer-error").hidden, false);
  assert.match(harness.doc.byId("composer-error").textContent, /Cannot find the current file revision/);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(harness.doc.byId("composer-submit").disabled, false);
});

const CUSTOM_RELATIVE_SOURCE =
  "#+TODO: OPEN REVIEW | DONE\r\n" +
  "* OPEN Parent\r\n" +
  ":PROPERTIES:\r\n" +
  ":ID: parent\r\n" +
  ":END:\r\n" +
  "Parent body line\r\n" +
  "** REVIEW Child\r\n" +
  ":PROPERTIES:\r\n" +
  ":ID: child\r\n" +
  ":END:\r\n" +
  "Child body\r\n" +
  "* OPEN Sibling\r\n" +
  ":PROPERTIES:\r\n" +
  ":ID: sibling\r\n" +
  ":END:\r\n";

function relativeNode(overrides) {
  return {
    path: "tasks.org",
    line: 1,
    byte_start: 0,
    byte_end: 20,
    level: 1,
    id: null,
    parent_id: null,
    parent_is_external: false,
    title: "Task",
    kind: "task",
    keyword: "OPEN",
    is_terminal: false,
    priority: null,
    exp_key: null,
    rank: null,
    energy: null,
    scheduled: null,
    deadline: null,
    closed: null,
    tags: [],
    archived: false,
    epic: "",
    ...overrides,
  };
}

function customRelativeServer(options = {}) {
  const server = createServer(options);
  server.state.contents["tasks.org"] = options.tasksContent ?? CUSTOM_RELATIVE_SOURCE;
  const base = makeSnapshot();
  const nodes = options.nodes || [
    relativeNode({
      line: 2,
      byte_start: 25,
      byte_end: 40,
      level: 1,
      id: "parent",
      title: "Parent",
    }),
    relativeNode({
      line: 7,
      byte_start: 120,
      byte_end: 140,
      level: 2,
      id: "child",
      parent_id: "parent",
      title: "Child",
      keyword: "REVIEW",
    }),
    relativeNode({
      line: 12,
      byte_start: 220,
      byte_end: 240,
      level: 1,
      id: "sibling",
      title: "Sibling",
    }),
  ];
  const indices = nodes.map((_, index) => index);
  server.state.snapshot = {
    ...base,
    files: [
      base.files[0],
      {
        path: "tasks.org",
        revision: options.tasksRevision || "rev-tasks-1",
        capture_state: null,
        active_states: options.activeStates || ["OPEN", "REVIEW"],
        workflow_supported: options.workflowSupported !== false,
      },
    ],
    nodes,
    views: [
      {
        id: "list",
        label: "List",
        query: "kind:task archived:false",
        layout: "list",
        sections: [{ label: null, items: indices }],
      },
      {
        id: "outline",
        label: "Outline",
        query: "archived:false",
        layout: "outline",
        sections: [{ label: "tasks.org", items: indices }],
      },
      {
        id: "inbox",
        label: "Inbox",
        query: "kind:task state:INBOX",
        layout: "list",
        sections: [],
      },
    ],
  };
  return server;
}

function relativeBlock(id, level, state, title) {
  return (
    `${"*".repeat(level)} ${state} ${title}\r\n` +
    ":PROPERTIES:\r\n" +
    `:ID: ${id}\r\n` +
    ":EXP_TYPE: task\r\n" +
    ":END:\r\n"
  );
}

function rowForTitle(root, title) {
  return allElements(
    root,
    (entry) =>
      entry.classList &&
      entry.classList.contains("node") &&
      allText(entry).includes(title)
  )[0];
}

async function selectRelativeRow(harness, title) {
  const row = rowForTitle(harness.doc.byId("view"), title);
  assert.ok(row, `missing row ${title}`);
  await row.click();
  await settle();
  assert.ok(harness.app.state.selectedKey, `row ${title} was not selected`);
}

test("m o opens a managed sibling-below composer with custom workflow state, exact CRLF bytes, selection, toast undo and history", async () => {
  const server = customRelativeServer();
  const harness = setup(server);
  await connect(harness);
  const before = server.state.contents["tasks.org"];
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.byId("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  assert.equal(harness.doc.byId("composer-destination").value, "tasks.org");
  assert.equal(harness.app.state.composer.stateValue, "OPEN");
  assert.equal(harness.app.state.composer.relative.placement, "after");
  assert.equal(harness.app.state.composer.relative.anchorId, "parent");
  const footer = allText(harness.doc.byId("composer-footer"));
  assert.match(footer, /Managed task/);
  assert.match(footer, /Position: sibling below “Parent”/);
  assert.match(footer, /Goes to OPEN/);
  assert.match(composerText(harness), /New sibling below/);
  assert.ok(composerText(harness).includes("ID: fresh UUIDv7 ID") || footer.includes("fresh UUIDv7 ID"));
  typeTitle(harness, "New sibling");
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(preview.params.params.placement, "after");
  assert.equal(preview.params.params.anchor_id, "parent");
  assert.equal(preview.params.params.state, "OPEN");
  assert.equal(apply.params.placement, "after");
  assert.equal(apply.params.anchor_id, "parent");
  assert.equal(apply.params.state, "OPEN");
  const expected =
    before.slice(0, before.indexOf("* OPEN Sibling")) +
    relativeBlock(apply.params.id, 1, "OPEN", "New sibling") +
    before.slice(before.indexOf("* OPEN Sibling"));
  assert.equal(server.state.contents["tasks.org"], expected);
  assert.equal(server.state.contents["tasks.org"].includes("\r\n"), true);
  const created = server.state.snapshot.nodes.find((node) => node.id === apply.params.id);
  assert.ok(created);
  assert.equal(harness.app.state.selectedKey, `${created.path}\u0000${created.byte_start}`);
  assert.equal(harness.app.engine.topLayer(), null);
  assert.match(allText(harness.doc.byId("composer-feedback")), /Created “New sibling” in tasks\.org \(OPEN\)/);
  assert.equal(harness.app.state.history.canUndo(), true);
  const toast = allElements(harness.doc.byId("toast-viewport"), (node) => node.classList && node.classList.contains("exp-toast"))[0];
  assert.ok(toast);
  assert.match(allText(toast), /Created “New sibling”/);
  const undo = allElements(toast, (node) => node.classList && node.classList.contains("exp-toast-action"))[0];
  assert.ok(undo);
  await undo.click();
  await settle();
  await settle();
  assert.equal(server.state.contents["tasks.org"], before);
  assert.equal(harness.doc.byId("history-feedback").textContent, "Undid Create task.");
});

test("m O opens a sibling-above composer inheriting the selected custom active state and inserts before the subtree", async () => {
  const server = customRelativeServer();
  const harness = setup(server);
  await connect(harness);
  const before = server.state.contents["tasks.org"];
  await selectRelativeRow(harness, "Child");
  const view = harness.doc.byId("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "O", shiftKey: true });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  assert.equal(harness.app.state.composer.stateValue, "REVIEW");
  assert.equal(harness.app.state.composer.relative.placement, "before");
  assert.match(allText(harness.doc.byId("composer-footer")), /Position: sibling above “Child”/);
  assert.match(composerText(harness), /New sibling above/);
  typeTitle(harness, "Above child");
  pressModEnter(harness);
  await settle();
  await settle();
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(preview.params.params.placement, "before");
  assert.equal(preview.params.params.anchor_id, "child");
  assert.equal(preview.params.params.state, "REVIEW");
  const expected =
    before.slice(0, before.indexOf("** REVIEW Child")) +
    relativeBlock(apply.params.id, 2, "REVIEW", "Above child") +
    before.slice(before.indexOf("** REVIEW Child"));
  assert.equal(server.state.contents["tasks.org"], expected);
});

test("Shift+O opens a managed sub-task composer defaulting to the first active non-INBOX state and inserts as last child", async () => {
  const server = customRelativeServer();
  const harness = setup(server);
  await connect(harness);
  const before = server.state.contents["tasks.org"];
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.byId("view");
  keydown(harness.doc, view, "KeyO", { key: "O", shiftKey: true });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  assert.equal(harness.app.state.composer.stateValue, "OPEN");
  assert.equal(harness.app.state.composer.relative.placement, "last_child");
  assert.match(allText(harness.doc.byId("composer-footer")), /Position: sub-task under “Parent”/);
  assert.match(composerText(harness), /New sub-task/);
  typeTitle(harness, "New child");
  pressModEnter(harness);
  await settle();
  await settle();
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(preview.params.params.placement, "last_child");
  assert.equal(preview.params.params.anchor_id, "parent");
  assert.equal(preview.params.params.state, "OPEN");
  const expected =
    before.slice(0, before.indexOf("* OPEN Sibling")) +
    relativeBlock(apply.params.id, 2, "OPEN", "New child") +
    before.slice(before.indexOf("* OPEN Sibling"));
  assert.equal(server.state.contents["tasks.org"], expected);
});

test("paged sibling create refreshes view.query, selects and focuses the created row, and records history", async () => {
  const server = customRelativeServer({ capabilities: PAGED_EDITING_CAPABILITIES });
  const harness = setup(server);
  await connect(harness);
  assert.equal(harness.app.state.mode, "paged");
  await harness.app.navigate("/tasks");
  await settle();
  const before = server.state.contents["tasks.org"];
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.byId("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  typeTitle(harness, "Paged sibling");
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  assert.ok(countSent(harness.client, "view.query") >= 2);
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(apply.params.placement, "after");
  assert.equal(apply.params.anchor_id, "parent");
  const expected =
    before.slice(0, before.indexOf("* OPEN Sibling")) +
    relativeBlock(apply.params.id, 1, "OPEN", "Paged sibling") +
    before.slice(before.indexOf("* OPEN Sibling"));
  assert.equal(server.state.contents["tasks.org"], expected);
  const created = server.state.snapshot.nodes.find((node) => node.id === apply.params.id);
  assert.ok(created);
  assert.equal(harness.app.state.selectedKey, `${created.path}\u0000${created.byte_start}`);
  assert.ok(allText(harness.doc.byId("view")).includes("Paged sibling"));
  assert.equal(harness.doc.activeElement.classList.contains("node"), true);
  assert.ok(allText(harness.doc.activeElement).includes("Paged sibling"));
  assert.equal(harness.app.state.history.canUndo(), true);
  assert.equal(harness.app.state.mode, "paged");
});

test("file nodes fall back to appending top-level tasks for both sibling-below and sibling-above", async () => {
  const fileNode = relativeNode({
    line: 1,
    byte_start: 0,
    byte_end: 20,
    level: 0,
    id: "tasks-file",
    title: "tasks.org",
    kind: "note",
    keyword: null,
    is_terminal: null,
  });
  const server = customRelativeServer({
    nodes: [
      fileNode,
      relativeNode({ line: 2, byte_start: 25, level: 1, id: "parent", title: "Parent" }),
    ],
  });
  const harness = setup(server);
  await connect(harness);
  const before = server.state.contents["tasks.org"];
  await selectRelativeRow(harness, "tasks.org");
  const view = harness.doc.byId("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  assert.equal(harness.app.state.composer.relative.placement, "end_of_file");
  assert.equal(harness.app.state.composer.relative.anchorId, null);
  assert.match(allText(harness.doc.byId("composer-footer")), /Position: end of file \(top level\)/);
  assert.match(composerText(harness), /New task/);
  assert.doesNotMatch(composerText(harness), /New sibling (below|above)/);
  typeTitle(harness, "Top level one");
  pressModEnter(harness);
  await settle();
  await settle();
  const firstApply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(firstApply.params.placement, "end_of_file");
  assert.equal(firstApply.params.anchor_id, undefined);
  const firstExpected = `${before}${relativeBlock(firstApply.params.id, 1, "OPEN", "Top level one")}`;
  assert.equal(server.state.contents["tasks.org"], firstExpected);

  await selectRelativeRow(harness, "tasks.org");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "O", shiftKey: true });
  await settle();
  assert.equal(harness.app.state.composer.relative.placement, "end_of_file");
  typeTitle(harness, "Top level two");
  pressModEnter(harness);
  await settle();
  await settle();
  const applies = harness.client.sent.filter((entry) => entry.method === "node.create");
  assert.equal(applies.length, 2);
  assert.equal(applies[1].params.placement, "end_of_file");
  assert.equal(
    server.state.contents["tasks.org"],
    `${firstExpected}${relativeBlock(applies[1].params.id, 1, "OPEN", "Top level two")}`
  );
});

test("relative composer refuses empty titles, preserves fields across stale refusal, reloads and resubmits with fresh revision and same ID", async () => {
  const server = customRelativeServer();
  const harness = setup(server);
  await connect(harness);
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.byId("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  pressModEnter(harness);
  await settle();
  assert.equal(harness.doc.byId("composer-error").textContent, "Title must not be blank.");
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "node.create"), 0);
  assert.equal(server.state.writes, 0);
  typeTitle(harness, "Stale sibling");
  // External edit changes tasks.org after this snapshot loaded.
  server.state.contents["tasks.org"] += "* OPEN External\r\n";
  server.state.snapshot.files.find((file) => file.path === "tasks.org").revision = "rev-tasks-2";
  server.state.snapshot.snapshot_revision = "snap-external";
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 0);
  assert.equal(server.state.writes, 0);
  assert.equal(harness.doc.byId("composer-title").value, "Stale sibling");
  assert.equal(harness.app.state.composer.relative.placement, "after");
  assert.equal(harness.app.state.composer.relative.anchorId, "parent");
  assert.equal(harness.doc.byId("composer-status").textContent, "This file changed. Your draft is here.");
  const firstPreview = harness.client.sent.find((entry) => entry.method === "command.preview");
  assert.equal(firstPreview.params.params.expected_revisions["tasks.org"], "rev-tasks-1");
  await harness.doc.byId("composer-reload").click();
  await settle();
  await settle();
  assert.equal(harness.doc.byId("composer-status").textContent.includes("saved"), false);
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(apply.params.expected_revisions["tasks.org"], "rev-tasks-2");
  assert.equal(apply.params.id, firstPreview.params.params.id);
  assert.equal(apply.params.placement, "after");
  assert.equal(apply.params.anchor_id, "parent");
  const updated = server.state.contents["tasks.org"];
  const beforeApply = `${CUSTOM_RELATIVE_SOURCE}* OPEN External\r\n`;
  const marker = "* OPEN Sibling";
  const expected =
    beforeApply.slice(0, beforeApply.indexOf(marker)) +
    relativeBlock(apply.params.id, 1, "OPEN", "Stale sibling") +
    beforeApply.slice(beforeApply.indexOf(marker));
  assert.equal(updated, expected);
});

test("relative draft saves destination, state, placement and anchor, resumes explicitly and submits relative create", async () => {
  const storage = memoryStorage();
  const server = customRelativeServer();
  const first = setup(server, { storage });
  await connect(first);
  await selectRelativeRow(first, "Parent");
  const view = first.doc.byId("view");
  keydown(first.doc, view, "KeyM", { key: "m" });
  keydown(first.doc, view, "KeyO", { key: "o" });
  await settle();
  typeTitle(first, "Draft sibling");
  first.clock.advance(300);
  const envelope = JSON.parse(storage.getItem("exponential.web.drafts.vault-1"));
  assert.equal(envelope.drafts.length, 1);
  assert.equal(envelope.drafts[0].kind, "capture");
  assert.equal(envelope.drafts[0].content, "Draft sibling");
  assert.equal(envelope.drafts[0].fields.destination, "tasks.org");
  assert.equal(envelope.drafts[0].fields.state, "OPEN");
  assert.equal(envelope.drafts[0].fields.placement, "after");
  assert.equal(envelope.drafts[0].fields.anchor_id, "parent");
  assert.equal(envelope.drafts[0].fields.anchor_state, "OPEN");
  const escape = keydown(first.doc, first.doc.byId("composer-title"), "Escape", { key: "Escape" });
  assert.equal(escape.defaultPrevented, true);
  await first.doc.byId("composer-save-draft").click();
  await settle();
  assert.equal(first.app.engine.topLayer(), null);

  const secondServer = customRelativeServer();
  const second = setup(secondServer, { storage });
  await connect(second);
  openViaKey(second);
  await settle();
  assert.ok(second.doc.byId("composer-resume"));
  await second.doc.byId("composer-resume").click();
  await settle();
  assert.equal(second.doc.byId("composer-title").value, "Draft sibling");
  assert.equal(second.app.state.composer.relative.placement, "after");
  assert.equal(second.app.state.composer.relative.anchorId, "parent");
  assert.equal(second.app.state.composer.stateValue, "OPEN");
  assert.equal(second.doc.byId("composer-destination").value, "tasks.org");
  const before = secondServer.state.contents["tasks.org"];
  pressModEnter(second);
  await settle();
  await settle();
  assert.equal(countSent(second.client, "node.create"), 1);
  const apply = second.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(apply.params.placement, "after");
  assert.equal(apply.params.anchor_id, "parent");
  const expected =
    before.slice(0, before.indexOf("* OPEN Sibling")) +
    relativeBlock(apply.params.id, 1, "OPEN", "Draft sibling") +
    before.slice(before.indexOf("* OPEN Sibling"));
  assert.equal(secondServer.state.contents["tasks.org"], expected);
  const remaining = JSON.parse(storage.getItem("exponential.web.drafts.vault-1") || "null");
  assert.ok(remaining === null || remaining.drafts.every((draft) => draft.kind !== "capture"));
});

test("relative lost reply never auto-replays, reconciles by confirmed ID after Reload and offers Open task", async () => {
  const server = customRelativeServer();
  const harness = setup(server);
  await connect(harness);
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.byId("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  typeTitle(harness, "Lost sibling");
  const loseGate = createGate("node.create", "lose-after");
  server.state.gates.push(loseGate);
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal(
    harness.doc.byId("composer-status").textContent,
    "We couldn’t confirm the save. Check the file before trying again."
  );
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  await harness.doc.byId("composer-reload").click();
  await settle();
  assert.match(harness.doc.byId("composer-status").textContent, /Possible match: tasks\.org:\d+/);
  assert.match(harness.doc.byId("composer-status").textContent, /already exists/);
  assert.equal(harness.doc.byId("composer-submit").disabled, true);
  pressModEnter(harness);
  await harness.doc.byId("composer-submit").click();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  assert.equal(server.state.writes, 1);
  assert.equal((server.state.contents["tasks.org"].match(/Lost sibling/g) || []).length, 1);
  assert.equal(harness.doc.byId("composer-open-match").hidden, false);
  await harness.doc.byId("composer-open-match").click();
  await settle();
  assert.equal(harness.app.engine.topLayer(), null);
});

test("read-only and missing node.create capabilities refuse relative creation with zero RPCs and writes", async () => {
  const readOnlyServer = createServer({
    editing: false,
    capabilities: {
      protocol: 1,
      vault: "TestVault",
      vault_id: "vault-ro-relative",
      editing: false,
      methods: ["vault.snapshot", "system.capabilities"],
      limits: {},
    },
  });
  const readOnly = setup(readOnlyServer);
  await connect(readOnly);
  await selectRelativeRow(readOnly, "Existing");
  const roView = readOnly.doc.byId("view");
  keydown(readOnly.doc, roView, "KeyM", { key: "m" });
  keydown(readOnly.doc, roView, "KeyO", { key: "o" });
  await settle();
  assert.equal(readOnly.app.engine.topLayer(), null);
  assert.match(readOnly.doc.byId("announcer").textContent, /read-only|requires node\.create/i);
  assert.equal(countSent(readOnly.client, "command.preview"), 0);
  assert.equal(countSent(readOnly.client, "node.create"), 0);
  assert.equal(readOnlyServer.state.writes, 0);

  const captureOnly = {
    ...PAGED_EDITING_CAPABILITIES,
    vault_id: "vault-capture-only-relative",
    methods: PAGED_EDITING_CAPABILITIES.methods.filter((method) => method !== "node.create"),
  };
  const pagedServer = customRelativeServer({ capabilities: captureOnly });
  const paged = setup(pagedServer);
  await connect(paged);
  assert.equal(paged.app.state.mode, "paged");
  assert.equal(paged.app.engine.getContext().capabilities.createTask, false);
  await paged.app.navigate("/tasks");
  await settle();
  await selectRelativeRow(paged, "Parent");
  const pagedView = paged.doc.byId("view");
  keydown(paged.doc, pagedView, "KeyM", { key: "m" });
  keydown(paged.doc, pagedView, "KeyO", { key: "o" });
  await settle();
  assert.equal(paged.app.engine.topLayer(), null);
  assert.match(paged.doc.byId("announcer").textContent, /node\.create|not available/i);
  assert.equal(countSent(paged.client, "command.preview"), 0);
  assert.equal(countSent(paged.client, "node.create"), 0);
  assert.equal(pagedServer.state.writes, 0);
});


test("Mod+Shift+O from task detail creates a sub-task under the detail task and opens it with undo history", async () => {
  const server = customRelativeServer({ capabilities: PAGED_EDITING_CAPABILITIES });
  const harness = setup(server);
  await connect(harness);
  await harness.app.navigate("/tasks");
  await settle();
  await harness.app.navigate("/tasks/parent");
  await settle();
  assert.equal(harness.app.state.detail.model.node.id, "parent");
  const before = server.state.contents["tasks.org"];
  const detailView = harness.doc.byId("view");
  keydown(harness.doc, detailView, "KeyO", { key: "O", metaKey: true, shiftKey: true });
  await settle();
  assert.ok(harness.app.engine.topLayer());
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  assert.equal(harness.app.state.composer.relative.placement, "last_child");
  assert.equal(harness.app.state.composer.relative.anchorId, "parent");
  assert.equal(harness.app.state.composer.stateValue, "OPEN");
  typeTitle(harness, "Detail child");
  pressModEnter(harness);
  await settle();
  await settle();
  await settle();
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(preview.params.params.placement, "last_child");
  assert.equal(preview.params.params.anchor_id, "parent");
  const expected =
    before.slice(0, before.indexOf("* OPEN Sibling")) +
    relativeBlock(apply.params.id, 2, "OPEN", "Detail child") +
    before.slice(before.indexOf("* OPEN Sibling"));
  assert.equal(server.state.contents["tasks.org"], expected);
  assert.equal(harness.app.state.route.kind, "detail");
  assert.equal(harness.app.state.detail.model.node.id, apply.params.id);
  assert.equal(harness.app.state.history.canUndo(), true);
  assert.match(allText(harness.doc.byId("composer-feedback")), /Created “Detail child” in tasks\.org \(OPEN\)/);
  const toast = allElements(harness.doc.byId("toast-viewport"), (node) => node.classList && node.classList.contains("exp-toast"))[0];
  assert.ok(toast);
  assert.match(allText(toast), /Created “Detail child”/);
});


test("relative composer clearing State keeps managed placement and submits node.create with declared default state", async () => {
  const server = customRelativeServer();
  const harness = setup(server);
  await connect(harness);
  const before = server.state.contents["tasks.org"];
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.byId("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  harness.doc.byId("composer-properties-toggle").click();
  await settle();
  const stateSelect = harness.doc.byId("composer-state");
  assert.equal(stateSelect.value, "OPEN");
  assert.match(allText(stateSelect), /Default \(OPEN\)/);
  selectValue(stateSelect, "");
  await settle();
  assert.equal(harness.app.state.composer.stateValue, "");
  assert.equal(harness.app.state.composer.relative.placement, "after");
  const footer = allText(harness.doc.byId("composer-footer"));
  assert.match(footer, /Managed task/);
  assert.match(footer, /Position: sibling below “Parent”/);
  assert.match(footer, /Goes to OPEN/);
  typeTitle(harness, "Cleared state");
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "inbox.capture"), 0);
  assert.equal(countSent(harness.client, "node.create"), 1);
  const preview = harness.client.sent.find((entry) => entry.method === "command.preview");
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(preview.params.command, "node.create");
  assert.equal(preview.params.params.state, "OPEN");
  assert.equal(preview.params.params.placement, "after");
  assert.equal(preview.params.params.anchor_id, "parent");
  assert.match(
    apply.params.id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
  );
  assert.equal(apply.params.state, "OPEN");
  const expected =
    before.slice(0, before.indexOf("* OPEN Sibling")) +
    relativeBlock(apply.params.id, 1, "OPEN", "Cleared state") +
    before.slice(before.indexOf("* OPEN Sibling"));
  assert.equal(server.state.contents["tasks.org"], expected);
});

test("relative create toast never binds a previous undo entry when history cannot record the new mutation", async () => {
  const capabilities = {
    protocol: 1,
    vault: "TestVault",
    vault_id: "vault-small-history",
    editing: true,
    previews: true,
    undo: true,
    methods: [
      "vault.snapshot",
      "vault.files",
      "mutations.retry_scope",
      "node.edit_title",
      "inbox.capture",
      "node.create",
      "command.preview",
      "history.undo",
      "history.redo",
    ],
    limits: { history_entries: 200, history_bytes: 50 },
  };
  const server = customRelativeServer({
    capabilities,
    tasksRevision: `${"a".repeat(64)} (100 bytes)`,
  });
  const harness = setup(server);
  await connect(harness);
  const previous = harness.app.recordAppliedMutation("node.edit_title", {
    files: [{ path: "tasks.org", before_revision: "prev-a", after_revision: "prev-b" }],
  });
  assert.equal(previous.recorded, true);
  assert.equal(harness.app.state.history.canUndo(), true);
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.byId("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  typeTitle(harness, "Unrecorded sibling");
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  assert.equal(harness.app.state.composer, null);
  assert.equal(allElements(harness.doc.byId("toast-viewport"), (node) => node.classList && node.classList.contains("exp-toast")).length, 0);
  assert.equal(harness.app.state.history.peekUndo().label, "Edit title");
  assert.match(allText(harness.doc.byId("composer-feedback")), /Created “Unrecorded sibling”/);
});

test("relative create outside the current filtered view restores invoking focus and offers Open task", async () => {
  const server = customRelativeServer({
    capabilities: PAGED_EDITING_CAPABILITIES,
    omitNodeTitle: "Filtered sibling",
  });
  const harness = setup(server);
  await connect(harness);
  await harness.app.navigate("/tasks");
  await settle();
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.byId("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  typeTitle(harness, "Filtered sibling");
  pressModEnter(harness);
  await settle();
  await settle();
  assert.equal(countSent(harness.client, "node.create"), 1);
  assert.equal(harness.app.engine.topLayer(), null);
  assert.match(allText(harness.doc.byId("composer-feedback")), /Created “Filtered sibling”/);
  assert.equal(harness.doc.byId("composer-open-task").hidden, false);
  assert.equal(harness.doc.byId("composer-open-task").textContent, "Open task");
  assert.equal(harness.doc.activeElement.classList.contains("node"), true);
  assert.match(allText(harness.doc.activeElement), /Parent/);
  assert.notEqual(harness.doc.activeElement, harness.doc.body);
});
test("relative creation refuses unmanaged no-ID headlines locally with zero RPCs and writes", async () => {
  const server = customRelativeServer({
    nodes: [
      relativeNode({
        line: 2,
        byte_start: 25,
        byte_end: 40,
        level: 1,
        id: null,
        title: "Unmanaged task",
      }),
    ],
  });
  server.state.contents["tasks.org"] = "#+TODO: OPEN REVIEW | DONE\r\n* OPEN Unmanaged task\r\n";
  const harness = setup(server);
  await connect(harness);
  await selectRelativeRow(harness, "Unmanaged task");
  const view = harness.doc.byId("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  assert.equal(harness.app.engine.topLayer(), null);
  assert.match(harness.doc.byId("announcer").textContent, /no Org ID|identified headline/i);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "node.create"), 0);
  assert.equal(server.state.writes, 0);
});

test("pristine relative composer closes cleanly without draft prompt or local draft", async () => {
  const storage = memoryStorage();
  const server = customRelativeServer();
  const harness = setup(server, { storage });
  await connect(harness);
  await selectRelativeRow(harness, "Parent");
  const view = harness.doc.byId("view");
  keydown(harness.doc, view, "KeyM", { key: "m" });
  keydown(harness.doc, view, "KeyO", { key: "o" });
  await settle();
  assert.equal(harness.app.engine.topLayer().kind, "composer");
  assert.equal(harness.doc.byId("composer-save-draft"), null);
  keydown(harness.doc, harness.doc.byId("composer-title"), "Escape", { key: "Escape" });
  await settle();
  assert.equal(harness.app.engine.topLayer(), null);
  assert.equal(harness.doc.byId("modal-root").children.length, 0);
  assert.equal(storage.getItem("exponential.web.drafts.vault-1"), null);
  assert.equal(countSent(harness.client, "command.preview"), 0);
  assert.equal(countSent(harness.client, "node.create"), 0);
  assert.equal(server.state.writes, 0);
});

test("legacy relative drafts derive anchor metadata and capture-only services refuse resume without false success", async () => {
  const legacyDraft = {
    id: "capture:new:capture",
    kind: "capture",
    target: "new",
    field: "capture",
    content: "Legacy relative draft",
    fields: {
      destination: "tasks.org",
      state: "",
      placement: "before",
      intent: "sibling-above",
      anchor_id: "child",
      anchor_title: "Child",
      anchor_path: "tasks.org",
      anchor_level: "2",
    },
    base_revisions: { "tasks.org": "rev-tasks-1" },
    created_at: 1798372800000,
    updated_at: 1798372800000,
    expires_at: 1798372800000 + 7 * 24 * 60 * 60 * 1000,
  };
  const storage = memoryStorage();
  storage.setItem(
    "exponential.web.drafts.vault-1",
    JSON.stringify({
      schema: "exponential.web.drafts",
      schemaVersion: 1,
      drafts: [legacyDraft],
    })
  );
  const server = customRelativeServer();
  const harness = setup(server, { storage });
  await connect(harness);
  openViaKey(harness);
  await settle();
  await harness.doc.byId("composer-resume").click();
  await settle();
  assert.equal(harness.app.state.composer.relative.anchorState, "REVIEW");
  assert.equal(harness.app.state.composer.relative.anchorTerminal, false);
  assert.equal(harness.app.state.composer.stateValue, "REVIEW");
  const before = server.state.contents["tasks.org"];
  pressModEnter(harness);
  await settle();
  await settle();
  const apply = harness.client.sent.find((entry) => entry.method === "node.create");
  assert.equal(apply.params.state, "REVIEW");
  assert.equal(apply.params.placement, "before");
  assert.equal(apply.params.anchor_id, "child");
  const expected =
    before.slice(0, before.indexOf("** REVIEW Child")) +
    relativeBlock(apply.params.id, 2, "REVIEW", "Legacy relative draft") +
    before.slice(before.indexOf("** REVIEW Child"));
  assert.equal(server.state.contents["tasks.org"], expected);

  const captureOnly = {
    ...PAGED_EDITING_CAPABILITIES,
    vault_id: "vault-capture-only-draft",
    methods: PAGED_EDITING_CAPABILITIES.methods.filter((method) => method !== "node.create"),
  };
  const captureOnlyStorage = memoryStorage();
  captureOnlyStorage.setItem(
    "exponential.web.drafts.vault-capture-only-draft",
    JSON.stringify({
      schema: "exponential.web.drafts",
      schemaVersion: 1,
      drafts: [legacyDraft],
    })
  );
  const restrictedServer = customRelativeServer({ capabilities: captureOnly });
  const restricted = setup(restrictedServer, { storage: captureOnlyStorage });
  await connect(restricted);
  assert.equal(restricted.app.state.mode, "paged");
  const resumeFromList = allElements(
    restricted.doc.byId("drafts-list"),
    (node) => node.getAttribute && node.getAttribute("data-draft-action") === "recover"
  )[0];
  assert.ok(resumeFromList);
  await resumeFromList.click();
  await settle();
  assert.equal(restricted.app.engine.topLayer(), null);
  assert.match(restricted.doc.byId("announcer").textContent, /requires node\.create/);
  assert.doesNotMatch(restricted.doc.byId("announcer").textContent, /Capture draft resumed/);
  assert.equal(countSent(restricted.client, "command.preview"), 0);
  assert.equal(countSent(restricted.client, "node.create"), 0);
  // Opening the normal composer and clicking Resume draft must also refuse
  // without mutating the composer or claiming success.
  openViaKey(restricted);
  await settle();
  const resumeButton = restricted.doc.byId("composer-resume");
  if (resumeButton) {
    await resumeButton.click();
    await settle();
  }
  assert.equal(restricted.app.state.composer ? restricted.app.state.composer.relative : null, null);
  assert.doesNotMatch(restricted.doc.byId("announcer").textContent, /Capture draft resumed/);
  assert.equal(restrictedServer.state.writes, 0);
});
