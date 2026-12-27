"use strict";

(function exposeDrafts(root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.ExponentialDrafts = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function createDraftsApi() {
  const STORAGE_PREFIX = "exponential.web.drafts.";
  const STORAGE_SCHEMA = "exponential.web.drafts";
  const STORAGE_SCHEMA_VERSION = 1;
  const DEFAULT_RETENTION_DAYS = 7;
  const DEFAULT_RETENTION_MS = DEFAULT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const DEBOUNCE_MS = 300;
  const KINDS = Object.freeze(["capture", "edit"]);
  const DEFAULT_FIELDS = Object.freeze({ capture: "capture", edit: "title" });

  function normalizeVaultKey(vault) {
    return String(vault || "default").replace(/[^a-zA-Z0-9._-]/g, "_");
  }

  function storageKey(vault) {
    return STORAGE_PREFIX + normalizeVaultKey(vault);
  }

  function draftKey(kind, target, field) {
    const normalizedKind = kind === "capture" ? "capture" : "edit";
    const normalizedTarget = String(
      target !== undefined && target !== null
        ? target
        : normalizedKind === "capture"
          ? "new"
          : ""
    ).trim();
    const normalizedField =
      typeof field === "string" && field ? field : DEFAULT_FIELDS[normalizedKind];
    return `${normalizedKind}:${encodeURIComponent(normalizedTarget)}:${encodeURIComponent(normalizedField)}`;
  }

  function normalizeRevisions(input) {
    const out = {};
    if (!input || typeof input !== "object" || Array.isArray(input)) return out;
    for (const [path, revision] of Object.entries(input)) {
      if (typeof path !== "string" || !path) continue;
      if (typeof revision !== "string" || !revision) continue;
      if (Object.keys(out).length >= 128) break;
      out[path] = revision;
    }
    return out;
  }

  function normalizeFields(input) {
    const out = {};
    if (!input || typeof input !== "object" || Array.isArray(input)) return out;
    for (const [key, value] of Object.entries(input)) {
      if (typeof key !== "string" || !key) continue;
      if (typeof value !== "string") continue;
      if (Object.keys(out).length >= 64) break;
      out[key] = value;
    }
    return out;
  }

  function hasContent(content, fields) {
    if (typeof content === "string" && content.length > 0) return true;
    if (fields && typeof fields === "object") {
      return Object.values(fields).some(
        (value) => typeof value === "string" && value.length > 0
      );
    }
    return false;
  }

  function normalizeDraft(input, nowMs, retentionMs, existing) {
    if (!input || typeof input !== "object") return null;
    const kind = KINDS.includes(input.kind) ? input.kind : null;
    if (!kind) return null;
    const target = String(
      input.target !== undefined && input.target !== null
        ? input.target
        : kind === "capture"
          ? "new"
          : ""
    ).trim();
    if (!target) return null;
    const field =
      typeof input.field === "string" && input.field
        ? input.field
        : DEFAULT_FIELDS[kind];
    const content =
      typeof input.content === "string"
        ? input.content
        : typeof input.title === "string"
          ? input.title
          : "";
    const fields = normalizeFields(input.fields);
    if (!hasContent(content, fields)) return null;
    const baseRevisions = normalizeRevisions(
      input.base_revisions !== undefined ? input.base_revisions : input.baseRevisions
    );
    if (Object.keys(baseRevisions).length === 0) return null;
    const createdAt =
      existing && Number.isFinite(existing.created_at) ? existing.created_at : nowMs;
    return {
      id: draftKey(kind, target, field),
      kind,
      target,
      field,
      content,
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
      base_revisions: baseRevisions,
      created_at: createdAt,
      updated_at: nowMs,
      expires_at: nowMs + retentionMs,
    };
  }

  function validateStoredDraft(entry) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    if (!KINDS.includes(entry.kind)) return null;
    if (typeof entry.target !== "string" || !entry.target) return null;
    if (typeof entry.field !== "string" || !entry.field) return null;
    if (typeof entry.content !== "string") return null;
    const fields = normalizeFields(entry.fields);
    if (!hasContent(entry.content, fields)) return null;
    const updatedAt = Number(entry.updated_at);
    if (!Number.isFinite(updatedAt)) return null;
    const createdAt = Number.isFinite(Number(entry.created_at))
      ? Number(entry.created_at)
      : updatedAt;
    const expiresAt = Number.isFinite(Number(entry.expires_at))
      ? Number(entry.expires_at)
      : updatedAt + DEFAULT_RETENTION_MS;
    const draft = {
      id: draftKey(entry.kind, entry.target, entry.field),
      kind: entry.kind,
      target: entry.target,
      field: entry.field,
      content: entry.content,
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
      base_revisions: normalizeRevisions(entry.base_revisions),
      created_at: createdAt,
      updated_at: updatedAt,
      expires_at: expiresAt,
    };
    return draft;
  }

  function parseEnvelope(raw) {
    if (raw === null || raw === undefined || raw === "") {
      return { ok: true, drafts: [] };
    }
    let value;
    try {
      value = JSON.parse(raw);
    } catch (error) {
      return {
        ok: false,
        corrupt: true,
        drafts: [],
        error: "Stored drafts are not valid JSON.",
      };
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return {
        ok: false,
        corrupt: true,
        drafts: [],
        error: "Stored drafts are malformed.",
      };
    }
    if (value.schema !== STORAGE_SCHEMA) {
      return {
        ok: false,
        corrupt: true,
        drafts: [],
        error: `Unsupported drafts schema ${JSON.stringify(value.schema)}.`,
      };
    }
    if (value.schemaVersion !== STORAGE_SCHEMA_VERSION) {
      return {
        ok: false,
        corrupt: true,
        drafts: [],
        error: `Unsupported drafts schema version ${JSON.stringify(value.schemaVersion)}.`,
      };
    }
    if (!Array.isArray(value.drafts)) {
      return {
        ok: false,
        corrupt: true,
        drafts: [],
        error: "Stored drafts list is malformed.",
      };
    }
    const drafts = [];
    for (const entry of value.drafts) {
      const draft = validateStoredDraft(entry);
      if (draft) drafts.push(draft);
    }
    return { ok: true, drafts };
  }

  function sortDrafts(drafts) {
    return drafts.slice().sort((left, right) => {
      if (right.updated_at !== left.updated_at) return right.updated_at - left.updated_at;
      return String(left.id).localeCompare(String(right.id));
    });
  }

  function dedupeDrafts(drafts) {
    const byId = new Map();
    for (const draft of drafts) {
      const existing = byId.get(draft.id);
      if (!existing || draft.updated_at >= existing.updated_at) byId.set(draft.id, draft);
    }
    return Array.from(byId.values());
  }

  function pruneDrafts(drafts, nowMs) {
    return dedupeDrafts(drafts).filter((draft) => draft.expires_at > nowMs);
  }

  function createDraftStore(options) {
    const config = options || {};
    const storage = config.storage || null;
    const vault = config.vault || "default";
    const key = storageKey(vault);
    const now =
      typeof config.now === "function" ? config.now : () => Date.now();
    const configuredDays =
      Number.isFinite(config.retentionDays) && config.retentionDays > 0
        ? Number(config.retentionDays)
        : DEFAULT_RETENTION_DAYS;
    const retentionMs =
      Number.isFinite(config.retentionMs) && config.retentionMs > 0
        ? Number(config.retentionMs)
        : configuredDays * 24 * 60 * 60 * 1000;
    const retentionDays = retentionMs / (24 * 60 * 60 * 1000);

    function nowMs() {
      const value = Number(now());
      return Number.isFinite(value) ? value : Date.now();
    }

    function readStorage() {
      if (
        !storage ||
        typeof storage.getItem !== "function" ||
        typeof storage.setItem !== "function" ||
        typeof storage.removeItem !== "function"
      ) {
        return {
          ok: false,
          unavailable: true,
          drafts: [],
          error: "Device storage is unavailable.",
        };
      }
      let raw;
      try {
        raw = storage.getItem(key);
      } catch (error) {
        return {
          ok: false,
          unavailable: true,
          drafts: [],
          error: "Device storage could not be read.",
        };
      }
      const parsed = parseEnvelope(raw);
      if (!parsed.ok) {
        return {
          ok: false,
          corrupt: true,
          drafts: [],
          error: parsed.error,
        };
      }
      return { ok: true, drafts: parsed.drafts, rawExists: raw !== null && raw !== undefined && raw !== "" };
    }

    function writeDrafts(drafts) {
      const sorted = sortDrafts(drafts);
      if (sorted.length === 0) {
        try {
          storage.removeItem(key);
          return { ok: true };
        } catch (error) {
          return { ok: false, error: "Device storage rejected removing drafts." };
        }
      }
      const envelope = JSON.stringify({
        schema: STORAGE_SCHEMA,
        schemaVersion: STORAGE_SCHEMA_VERSION,
        drafts: sorted,
      });
      try {
        storage.setItem(key, envelope);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: "Device storage rejected saving the draft." };
      }
    }

    function load() {
      const read = readStorage();
      if (!read.ok) {
        return {
          ok: false,
          drafts: [],
          error: read.error,
          unavailable: Boolean(read.unavailable),
          corrupt: Boolean(read.corrupt),
          key,
        };
      }
      const active = pruneDrafts(read.drafts, nowMs());
      const changed = active.length !== read.drafts.length;
      if (changed) {
        const written = writeDrafts(active);
        if (!written.ok) {
          return {
            ok: false,
            drafts: sortDrafts(active),
            error: written.error,
            key,
          };
        }
      }
      return {
        ok: true,
        drafts: sortDrafts(active),
        pruned: read.drafts.length - active.length,
        key,
      };
    }

    function save(input) {
      const read = readStorage();
      if (!read.ok && read.unavailable) {
        return { ok: false, draft: null, error: read.error, key };
      }
      const timestamp = nowMs();
      const existingList = read.ok ? pruneDrafts(read.drafts, timestamp) : [];
      const candidate = input && typeof input === "object" ? input : {};
      const kind = KINDS.includes(candidate.kind) ? candidate.kind : null;
      const target = String(
        candidate.target !== undefined && candidate.target !== null
          ? candidate.target
          : kind === "capture"
            ? "new"
            : ""
      ).trim();
      const field =
        typeof candidate.field === "string" && candidate.field
          ? candidate.field
          : kind
            ? DEFAULT_FIELDS[kind]
            : "";
      const content = typeof candidate.content === "string" ? candidate.content : "";
      const fields = normalizeFields(candidate.fields);
      if (!kind || !target || !hasContent(content, fields)) {
        if (!kind || !target) {
          return {
            ok: false,
            draft: null,
            error: "Draft kind and target are required.",
            key,
          };
        }
        const id = draftKey(kind, target, field);
        const remaining = existingList.filter((draft) => draft.id !== id);
        const removed = remaining.length !== existingList.length;
        if (removed || remaining.length !== (read.ok ? read.drafts.length : 0)) {
          const written = writeDrafts(remaining);
          if (!written.ok) {
            return { ok: false, draft: null, error: written.error, key };
          }
        }
        return { ok: true, draft: null, removed, key };
      }
      const baseRevisions = normalizeRevisions(
        candidate.base_revisions !== undefined
          ? candidate.base_revisions
          : candidate.baseRevisions
      );
      if (Object.keys(baseRevisions).length === 0) {
        return {
          ok: false,
          draft: null,
          error: "Draft base revisions are required.",
          key,
        };
      }
      const id = draftKey(kind, target, field);
      const existing = existingList.find((draft) => draft.id === id) || null;
      const draft = normalizeDraft(candidate, timestamp, retentionMs, existing);
      if (!draft) {
        return { ok: false, draft: null, error: "Draft content is invalid.", key };
      }
      const next = existingList.filter((entry) => entry.id !== id);
      next.push(draft);
      const written = writeDrafts(next);
      if (!written.ok) {
        return { ok: false, draft: null, error: written.error, key };
      }
      return { ok: true, draft, removed: false, key };
    }

    function remove(idOrInput) {
      const read = readStorage();
      if (!read.ok && read.unavailable) {
        return { ok: false, removed: false, error: read.error, key };
      }
      const timestamp = nowMs();
      const existingList = read.ok ? pruneDrafts(read.drafts, timestamp) : [];
      const id =
        typeof idOrInput === "string"
          ? idOrInput
          : idOrInput && typeof idOrInput === "object"
            ? idOrInput.id ||
              draftKey(idOrInput.kind, idOrInput.target, idOrInput.field)
            : "";
      if (!id) return { ok: false, removed: false, error: "Draft id is required.", key };
      const next = existingList.filter((draft) => draft.id !== id);
      const removed = next.length !== existingList.length;
      if (removed || existingList.length !== (read.ok ? read.drafts.length : 0)) {
        const written = writeDrafts(next);
        if (!written.ok) {
          return { ok: false, removed: false, error: written.error, key };
        }
      }
      return { ok: true, removed, key };
    }

    function clear() {
      if (!storage || typeof storage.removeItem !== "function") {
        return { ok: false, error: "Device storage is unavailable.", key };
      }
      try {
        storage.removeItem(key);
      } catch (error) {
        return { ok: false, error: "Device storage rejected clearing drafts.", key };
      }
      return { ok: true, key };
    }

    function get(kind, target, field) {
      const id = draftKey(kind, target, field);
      const result = load();
      if (!result.ok) return null;
      return result.drafts.find((draft) => draft.id === id) || null;
    }

    return {
      key,
      vault,
      retentionMs,
      retentionDays,
      storage,
      load,
      list: load,
      save,
      remove,
      clear,
      get,
    };
  }

  function baseRevisionsMatch(draft, currentRevisions) {
    const base = draft && draft.base_revisions ? draft.base_revisions : {};
    const entries = Object.entries(base);
    if (entries.length === 0) return false;
    if (!currentRevisions || typeof currentRevisions !== "object") return false;
    if (Object.keys(currentRevisions).length === 0) return false;
    return entries.every(([path, revision]) => currentRevisions[path] === revision);
  }

  function isStaleDraft(draft, currentRevisions) {
    return !baseRevisionsMatch(draft, currentRevisions);
  }

  function isEmptyDraft(input) {
    if (!input || typeof input !== "object") return true;
    const content = typeof input.content === "string" ? input.content : "";
    const fields = input.fields && typeof input.fields === "object" ? input.fields : {};
    return !hasContent(content, fields);
  }

  return Object.freeze({
    STORAGE_PREFIX,
    STORAGE_SCHEMA,
    STORAGE_SCHEMA_VERSION,
    DEFAULT_RETENTION_DAYS,
    DEFAULT_RETENTION_MS,
    DEBOUNCE_MS,
    KINDS,
    DEFAULT_FIELDS,
    normalizeVaultKey,
    storageKey,
    draftKey,
    createDraftStore,
    baseRevisionsMatch,
    isStaleDraft,
    isEmptyDraft,
  });
});
