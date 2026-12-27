"use strict";

(function attachExpBulk(globalScope) {
  const fields =
    typeof module !== "undefined" && module.exports
      ? require("./fields.js")
      : globalScope.ExpFields;

  const ACTIONS = Object.freeze([
    Object.freeze({
      id: "bulk.setStatus",
      command: "node.set_workflow_state",
      field: "status",
      kind: "status",
      label: "Set status",
      noun: "status",
      paletteSection: "Actions",
      requiresInput: true,
    }),
    Object.freeze({
      id: "bulk.setPriority",
      command: "node.set_priority",
      field: "priority",
      kind: "choice",
      label: "Set priority",
      noun: "priority",
      paletteSection: "Actions",
      requiresInput: true,
      choices: Object.freeze([
        Object.freeze({ value: "high", label: "High" }),
        Object.freeze({ value: "medium", label: "Medium" }),
        Object.freeze({ value: "low", label: "Low" }),
      ]),
    }),
    Object.freeze({
      id: "bulk.setTags",
      command: "node.set_tags",
      field: "tags",
      kind: "tags",
      label: "Edit labels",
      noun: "labels",
      paletteSection: "Actions",
      requiresInput: true,
    }),
    Object.freeze({
      id: "bulk.setScheduled",
      command: "node.set_scheduled",
      field: "scheduled",
      kind: "date",
      label: "Set scheduled date",
      noun: "scheduled date",
      paletteSection: "Actions",
      requiresInput: true,
    }),
    Object.freeze({
      id: "bulk.setDeadline",
      command: "node.set_deadline",
      field: "deadline",
      kind: "date",
      label: "Set deadline",
      noun: "deadline",
      paletteSection: "Actions",
      requiresInput: true,
    }),
    Object.freeze({
      id: "bulk.setEffort",
      command: "node.set_effort",
      field: "effort",
      kind: "effort",
      label: "Set effort",
      noun: "effort",
      paletteSection: "Actions",
      requiresInput: true,
    }),
    Object.freeze({
      id: "bulk.setEnergy",
      command: "node.set_energy",
      field: "energy",
      kind: "choice",
      label: "Set energy",
      noun: "energy",
      paletteSection: "Actions",
      requiresInput: true,
      choices: Object.freeze([
        Object.freeze({ value: "low", label: "Low" }),
        Object.freeze({ value: "medium", label: "Medium" }),
        Object.freeze({ value: "high", label: "High" }),
      ]),
    }),
    Object.freeze({
      id: "bulk.archive",
      command: "node.archive",
      field: null,
      kind: "confirm",
      label: "Archive",
      noun: "archive",
      paletteSection: "Actions",
      requiresInput: false,
      destructive: true,
    }),
    Object.freeze({
      id: "bulk.delete",
      command: "node.delete",
      field: null,
      kind: "confirm",
      label: "Delete",
      noun: "delete",
      paletteSection: "Actions",
      requiresInput: false,
      destructive: true,
    }),
  ]);

  const BY_ID = new Map(ACTIONS.map((action) => [action.id, action]));
  const BY_COMMAND = new Map(ACTIONS.map((action) => [action.command, action]));
  const DEFAULT_STATES = Object.freeze([
    "TODO",
    "NEXT",
    "ACTIVE",
    "WAITING",
    "SOMEDAY",
    "INBOX",
    "DONE",
    "CANCELLED",
  ]);
  const PRIORITY_TO_PARAM = Object.freeze({ A: "high", B: "medium", C: "low" });
  const PRIORITY_DISPLAY = Object.freeze({ high: "High", medium: "Medium", low: "Low" });
  const MAX_BATCH_ITEMS = 64;

  function action(idOrCommand) {
    return BY_ID.get(idOrCommand) || BY_COMMAND.get(idOrCommand) || null;
  }

  function statusChoices(nodes, files) {
    const values = [];
    const seen = new Set();
    const add = (value) => {
      const text = String(value === undefined || value === null ? "" : value).trim();
      if (!text || seen.has(text)) return;
      seen.add(text);
      values.push(text);
    };
    for (const node of Array.isArray(nodes) ? nodes : []) add(node && node.keyword);
    for (const file of Array.isArray(files) ? files : []) {
      const active = file && Array.isArray(file.active_states) ? file.active_states : [];
      for (const state of active) add(state);
    }
    for (const state of DEFAULT_STATES) add(state);
    return values.map((value) => ({ value, label: value }));
  }

  function currentValues(actionDef, targets) {
    const values = [];
    const seen = new Set();
    for (const target of Array.isArray(targets) ? targets : []) {
      const node = (target && target.node) || {};
      let value = "";
      switch (actionDef && actionDef.field) {
        case "status":
          value = node.keyword || node.state || "";
          break;
        case "priority":
          value =
            typeof node.priority === "string"
              ? PRIORITY_TO_PARAM[node.priority.toUpperCase()] || ""
              : "";
          break;
        case "energy":
          value = typeof node.energy === "string" ? node.energy.toLowerCase() : "";
          break;
        case "tags":
          value = Array.isArray(node.tags) ? node.tags.join(", ") : "";
          break;
        case "scheduled":
          value = typeof node.scheduled === "string" ? node.scheduled : "";
          break;
        case "deadline":
          value = typeof node.deadline === "string" ? node.deadline : "";
          break;
        case "effort":
          value = typeof node.effort === "string" ? node.effort : "";
          break;
        default:
          value = "";
      }
      const text = String(value || "");
      if (!text || seen.has(text)) continue;
      seen.add(text);
      values.push(text);
    }
    if (values.length === 0) return { mixed: false, values: [], text: "Not set" };
    if (values.length === 1) return { mixed: false, values, text: values[0] };
    return { mixed: true, values, text: `Mixed: ${values.join(", ")}` };
  }

  function initialValue(actionDef, targets) {
    if (!actionDef || !actionDef.requiresInput) return null;
    const current = currentValues(actionDef, targets);
    if (current.mixed) return "";
    if (actionDef.field === "priority" || actionDef.field === "energy") {
      return current.values[0] || "";
    }
    if (actionDef.field === "status") return current.values[0] || "";
    return "";
  }

  function validateInput(actionDef, raw, options) {
    const config = options || {};
    if (!actionDef) return { ok: false, error: "Unknown bulk action." };
    if (!actionDef.requiresInput) return { ok: true, value: null };
    const trimmed = String(raw === undefined || raw === null ? "" : raw);
    const value = trimmed.trim();
    switch (actionDef.kind) {
      case "choice": {
        const allowed = (actionDef.choices || []).map((entry) => entry.value);
        if (!allowed.includes(value)) {
          return {
            ok: false,
            error: `Choose ${allowed.join(", ")}.`,
          };
        }
        return { ok: true, value };
      }
      case "status": {
        if (!value) return { ok: false, error: "Choose a status." };
        if (/[\u0000-\u001f\u007f-\u009f]/.test(value)) {
          return { ok: false, error: "Status must be a single line without control characters." };
        }
        if (fields.utf8ByteLength(value) > 128) {
          return { ok: false, error: "Status must not exceed 128 bytes." };
        }
        return { ok: true, value };
      }
      case "tags": {
        const parsed = fields.tagsFromInput(trimmed);
        if (!parsed.ok) return parsed;
        const validated = fields.validateTags(parsed.tags);
        if (!validated.ok) return validated;
        return { ok: true, value: validated.tags, display: fields.tagsText(validated.tags) };
      }
      case "date": {
        const field = actionDef.field === "scheduled" ? "scheduled" : "deadline";
        const result = fields.validateFieldDraft(field, trimmed, { today: config.today });
        if (!result.ok) return result;
        return { ok: true, value: result.value, display: result.value };
      }
      case "effort": {
        const result = fields.validateFieldDraft("effort", trimmed, { today: config.today });
        if (!result.ok) return result;
        return { ok: true, value: result.value, display: result.value };
      }
      default:
        return { ok: false, error: "Unsupported bulk field." };
    }
  }

  function valueParams(actionDef, value) {
    if (!actionDef || !actionDef.requiresInput) return {};
    switch (actionDef.field) {
      case "status":
        return { state: value };
      case "priority":
        return { priority: value };
      case "energy":
        return { energy: value };
      case "tags":
        return { tags: Array.isArray(value) ? value.slice() : [] };
      case "scheduled":
      case "deadline":
        return { timestamp: value };
      case "effort":
        return { effort: value };
      default:
        return {};
    }
  }

  function displayValue(actionDef, value) {
    if (!actionDef || !actionDef.requiresInput) return actionDef ? actionDef.label : "";
    if (actionDef.kind === "choice") {
      const choice = (actionDef.choices || []).find((entry) => entry.value === value);
      return choice ? choice.label : String(value);
    }
    if (actionDef.field === "tags" && Array.isArray(value)) return fields.tagsText(value);
    return String(value);
  }

  function buildItem(actionDef, target, value) {
    const revision = target && target.revision ? String(target.revision) : "";
    const path = target && target.path ? String(target.path) : "";
    const params = {
      id: String(target && target.id !== undefined && target.id !== null ? target.id : ""),
      ...valueParams(actionDef, value),
      expected_revisions: path ? { [path]: revision } : {},
    };
    return { method: actionDef.command, params };
  }

  function actionHeading(actionDef, targets, mode) {
    const count = Array.isArray(targets) ? targets.length : 0;
    const noun = count === 1 ? "task" : "tasks";
    if (mode === "preview") {
      return `Preview ${actionDef.label.toLowerCase()} for ${count} ${noun}`;
    }
    if (!actionDef.requiresInput) return `${actionDef.label} ${count} ${noun}`;
    return `${actionDef.label} for ${count} ${noun}`;
  }

  function historyLabel(actionDef, receipts) {
    const list = Array.isArray(receipts) ? receipts : [];
    const applied = list.filter((entry) => entry.status === "applied");
    const count = applied.length || list.length;
    const noun = count === 1 ? "task" : "tasks";
    return `${actionDef.label} for ${count} ${noun}`;
  }

  function combinePreview(actionDef, targets, results) {
    const list = Array.isArray(results) ? results : [];
    const items = [];
    const files = new Map();
    const fileOrder = [];
    const counts = { changed: 0, unchanged: 0, refused: 0 };
    const warnings = [];
    for (let index = 0; index < (targets || []).length; index += 1) {
      const target = targets[index];
      const result = list[index] || { target, error: { message: "Preview was not returned." } };
      if (result.error || !result.preview) {
        counts.refused += 1;
        const error = result.error || { message: "Preview was not returned." };
        items.push({
          id: target.id,
          title: target.title || target.id,
          path: target.path || "",
          status: "refused",
          changed: false,
          reason: error.message || "Preview refused.",
          code: typeof error.code === "number" ? error.code : null,
        });
        continue;
      }
      const preview = result.preview || {};
      const changed = preview.changed !== false;
      if (changed) counts.changed += 1;
      else counts.unchanged += 1;
      items.push({
        id: target.id,
        title: target.title || target.id,
        path: target.path || "",
        status: changed ? "changed" : "unchanged",
        changed,
        reason: null,
        code: null,
      });
      for (const file of Array.isArray(preview.files) ? preview.files : []) {
        if (!file || typeof file.path !== "string") continue;
        let record = files.get(file.path);
        if (!record) {
          record = {
            path: file.path,
            revision: file.revision || "",
            after_revision: file.after_revision || "",
            changed: false,
            hunks: [],
          };
          files.set(file.path, record);
          fileOrder.push(file.path);
        }
        if (file.changed !== false) record.changed = true;
        if (file.path && target.path === file.path && target.revision && file.revision) {
          if (String(file.revision) !== String(target.revision)) {
            warnings.push(
              `Preview revision for ${file.path} differs from the captured view revision.`
            );
          }
        }
        for (const hunk of Array.isArray(file.hunks) ? file.hunks : []) {
          if (!hunk) continue;
          record.hunks.push({
            ...hunk,
            itemId: target.id,
            itemTitle: target.title || target.id,
          });
        }
      }
    }
    for (const path of fileOrder) {
      const record = files.get(path);
      record.hunks.sort((left, right) => {
        const startDiff = (Number(left.before_start) || 0) - (Number(right.before_start) || 0);
        if (startDiff !== 0) return startDiff;
        return (Number(left.before_end) || 0) - (Number(right.before_end) || 0);
      });
      for (let index = 1; index < record.hunks.length; index += 1) {
        const previous = record.hunks[index - 1];
        const current = record.hunks[index];
        if ((Number(previous.before_end) || 0) > (Number(current.before_start) || 0)) {
          warnings.push(
            `Preview edits overlap in ${path}; the batch may be refused instead of applying both.`
          );
          break;
        }
      }
    }
    const changedFiles = fileOrder.filter((path) => files.get(path).changed);
    return {
      actionId: actionDef ? actionDef.id : "",
      command: actionDef ? actionDef.command : "",
      targetCount: (targets || []).length,
      items,
      files: fileOrder.map((path) => files.get(path)),
      changedFiles,
      counts,
      warnings,
      changed: counts.changed > 0,
      destructive: Boolean(actionDef && (actionDef.destructive || actionDef.command === "node.delete")),
      requiresIdentityConfirm:
        Boolean(actionDef && actionDef.destructive) && (targets || []).length > 20,
    };
  }

  function combineBatchFiles(results) {
    const byPath = new Map();
    const order = [];
    for (const entry of Array.isArray(results) ? results : []) {
      if (!entry || entry.status !== "applied") continue;
      const result = entry.result || {};
      if (entry.changed === false || result.changed === false) continue;
      for (const file of Array.isArray(result.files) ? result.files : []) {
        if (!file || typeof file.path !== "string" || file.changed === false) continue;
        let record = byPath.get(file.path);
        if (!record) {
          record = {
            path: file.path,
            before_revision: file.before_revision || "",
            after_revision: file.after_revision || "",
            changed: true,
          };
          byPath.set(file.path, record);
          order.push(file.path);
        } else {
          record.after_revision = file.after_revision || record.after_revision;
        }
      }
    }
    return order.map((path) => byPath.get(path));
  }

  function receiptsFromBatch(targets, result) {
    const entries = Array.isArray(result && result.results) ? result.results : [];
    const byIndex = new Map();
    for (const entry of entries) {
      if (!entry) continue;
      const index = Number(entry.index);
      if (Number.isInteger(index)) byIndex.set(index, entry);
    }
    return (Array.isArray(targets) ? targets : []).map((target, index) => {
      const entry = byIndex.get(index) || entries[index] || null;
      const base = {
        index,
        id: target.id,
        title: target.title || target.id,
        path: target.path || "",
      };
      if (!entry) {
        return {
          ...base,
          status: "unattempted",
          changed: false,
          reason: "No receipt was returned for this item.",
          code: null,
        };
      }
      if (entry.status === "applied") {
        return {
          ...base,
          status: "applied",
          changed: entry.changed !== false && !(entry.result && entry.result.changed === false),
          reason: null,
          code: null,
        };
      }
      if (entry.status === "rejected") {
        const error = entry.error || {};
        return {
          ...base,
          status: "rejected",
          changed: false,
          reason: error.message || "Rejected.",
          code: typeof error.code === "number" ? error.code : null,
        };
      }
      if (entry.status === "skipped") {
        return {
          ...base,
          status: "unattempted",
          changed: false,
          reason: entry.reason || "Not attempted after the batch stopped.",
          code: null,
        };
      }
      return {
        ...base,
        status: "unknown",
        changed: false,
        reason: "Outcome not reported.",
        code: null,
      };
    });
  }

  function unknownReceipts(targets, message) {
    return (Array.isArray(targets) ? targets : []).map((target, index) => ({
      index,
      id: target.id,
      title: target.title || target.id,
      path: target.path || "",
      status: "unknown",
      changed: false,
      reason: message || "Outcome uncertain; check the file before trying again.",
      code: null,
    }));
  }

  function countReceipts(receipts) {
    const counts = {
      applied: 0,
      changed: 0,
      unchanged: 0,
      rejected: 0,
      unattempted: 0,
      unknown: 0,
      staleRejected: 0,
      total: 0,
    };
    for (const receipt of Array.isArray(receipts) ? receipts : []) {
      if (!receipt) continue;
      counts.total += 1;
      if (receipt.status === "applied") {
        counts.applied += 1;
        if (receipt.changed) counts.changed += 1;
        else counts.unchanged += 1;
      } else if (receipt.status === "rejected") {
        counts.rejected += 1;
        if (receipt.code === -32003) counts.staleRejected += 1;
      } else if (receipt.status === "unattempted") {
        counts.unattempted += 1;
      } else {
        counts.unknown += 1;
      }
    }
    return counts;
  }

  function isStoppedBatch(result) {
    return Boolean(result && result.stopped);
  }

  function previewLines(file) {
    const lines = [];
    for (const hunk of Array.isArray(file && file.hunks) ? file.hunks : []) {
      const before = String(hunk.before === undefined || hunk.before === null ? "" : hunk.before);
      const after = String(hunk.after === undefined || hunk.after === null ? "" : hunk.after);
      const beforeLines = before.split("\n");
      const afterLines = after.split("\n");
      for (const line of beforeLines) lines.push({ kind: "before", text: `-${line}` });
      for (const line of afterLines) lines.push({ kind: "after", text: `+${line}` });
    }
    return lines;
  }

  const api = {
    ACTIONS,
    DEFAULT_STATES,
    MAX_BATCH_ITEMS,
    action,
    statusChoices,
    currentValues,
    initialValue,
    validateInput,
    valueParams,
    displayValue,
    buildItem,
    actionHeading,
    historyLabel,
    combinePreview,
    combineBatchFiles,
    receiptsFromBatch,
    unknownReceipts,
    countReceipts,
    isStoppedBatch,
    previewLines,
  };
  if (globalScope) globalScope.ExponentialBulk = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
