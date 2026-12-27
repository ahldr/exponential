"use strict";

(function exposeHistory(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.ExponentialHistory = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function createHistoryApi() {
  const DEFAULT_MAX_ENTRIES = 200;
  const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
  const EVICTED_DELETE_WARNING =
    "A deleted item can no longer be undone because history was evicted.";
  const OVERSIZED_DELETE_WARNING =
    "A deleted item can no longer be undone because it exceeds the history limit.";

  function positiveInteger(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 1 ? Math.floor(number) : fallback;
  }

  function utf8ByteLength(text) {
    let bytes = 0;
    for (const character of String(text)) {
      const code = character.codePointAt(0);
      bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    }
    return bytes;
  }

  function revisionByteLength(revision) {
    if (typeof revision !== "string") return 0;
    const match = /\((\d+) bytes\)\s*$/.exec(revision);
    if (!match) return 0;
    const size = Number(match[1]);
    return Number.isFinite(size) && size >= 0 ? size : 0;
  }

  function sideByteSize(file, side) {
    const explicit = file[`${side}_size`];
    if (Number.isFinite(explicit) && explicit >= 0) return Math.floor(explicit);
    const bytes = file[`${side}_bytes`];
    if (typeof bytes === "string") return utf8ByteLength(bytes);
    if (bytes && typeof bytes.byteLength === "number") return bytes.byteLength;
    if (Array.isArray(bytes)) return bytes.length;
    const revision =
      file[`${side}_revision`] !== undefined
        ? file[`${side}_revision`]
        : file[`${side}Revision`];
    return revisionByteLength(revision);
  }

  function normalizeFile(file) {
    if (!file || typeof file !== "object") return null;
    if (typeof file.path !== "string" || !file.path) return null;
    if (file.changed === false) return null;
    const beforeRevision =
      typeof file.before_revision === "string"
        ? file.before_revision
        : typeof file.beforeRevision === "string"
          ? file.beforeRevision
          : "";
    const afterRevision =
      typeof file.after_revision === "string"
        ? file.after_revision
        : typeof file.afterRevision === "string"
          ? file.afterRevision
          : "";
    return {
      path: file.path,
      before_revision: beforeRevision,
      after_revision: afterRevision,
      before_size: sideByteSize(file, "before"),
      after_size: sideByteSize(file, "after"),
    };
  }

  function normalizeFiles(files) {
    if (!Array.isArray(files)) return [];
    const normalized = [];
    const seen = new Set();
    for (const file of files) {
      const entry = normalizeFile(file);
      if (!entry || seen.has(entry.path)) continue;
      seen.add(entry.path);
      normalized.push(entry);
    }
    return normalized;
  }

  function filesByteSize(files) {
    return (Array.isArray(files) ? files : []).reduce(
      (total, file) => total + (Number(file.before_size) || 0) + (Number(file.after_size) || 0),
      0
    );
  }

  function cloneEntry(entry) {
    if (!entry) return null;
    return {
      ...entry,
      files: entry.files.map((file) => ({ ...file })),
    };
  }

  function createHistory(options) {
    const config = options || {};
    let maxEntries = positiveInteger(config.maxEntries, DEFAULT_MAX_ENTRIES);
    let maxBytes = positiveInteger(config.maxBytes, DEFAULT_MAX_BYTES);
    const undoEntries = [];
    const redoEntries = [];
    let totalBytes = 0;
    let nextId = 1;
    let evictedDeletes = [];
    let warning = "";
    let warningKind = null;

    function totalCount() {
      return undoEntries.length + redoEntries.length;
    }

    function noteEvicted(entry) {
      if (!entry || !entry.delete) return;
      evictedDeletes.push({
        id: entry.id,
        label: entry.label,
        command: entry.command,
        paths: entry.files.map((file) => file.path),
      });
      warning = EVICTED_DELETE_WARNING;
      warningKind = "evicted";
    }

    function clearRedoEntries() {
      for (const entry of redoEntries) totalBytes -= entry.size;
      redoEntries.length = 0;
    }

    function enforceLimits() {
      const evicted = [];
      while (totalCount() > maxEntries || totalBytes > maxBytes) {
        if (undoEntries.length === 0) break;
        const entry = undoEntries.shift();
        totalBytes -= entry.size;
        evicted.push(cloneEntry(entry));
        noteEvicted(entry);
      }
      return evicted;
    }

    function configure(limits) {
      const next = limits || {};
      if (next.maxEntries !== undefined) {
        maxEntries = positiveInteger(next.maxEntries, maxEntries);
      }
      if (next.maxBytes !== undefined) {
        maxBytes = positiveInteger(next.maxBytes, maxBytes);
      }
      const evicted = enforceLimits();
      return {
        maxEntries,
        maxBytes,
        evicted,
        evictedDeletes: evicted.filter((entry) => entry.delete),
        warning,
        warningKind,
      };
    }

    function record(input) {
      const request = input || {};
      const files = normalizeFiles(request.files);
      if (request.changed === false || files.length === 0) {
        return {
          recorded: false,
          entry: null,
          evicted: [],
          evictedDeletes: [],
          warning,
          warningKind,
        };
      }
      clearRedoEntries();
      const command = typeof request.command === "string" ? request.command : "";
      const label =
        typeof request.label === "string" && request.label.trim()
          ? request.label.trim()
          : command || "Edit vault";
      const isDelete =
        request.delete === true || request.destructive === true && command === "node.delete";
      const size = filesByteSize(files);
      if (size > maxBytes) {
        if (isDelete) {
          warning = OVERSIZED_DELETE_WARNING;
          warningKind = "oversized";
          evictedDeletes.push({
            id: null,
            label,
            command,
            paths: files.map((file) => file.path),
          });
        }
        return {
          recorded: false,
          entry: null,
          evicted: [],
          evictedDeletes: isDelete
            ? [{ label, command, paths: files.map((file) => file.path) }]
            : [],
          warning,
          warningKind,
        };
      }
      const entry = {
        id: nextId,
        label,
        command,
        targetId:
          request.targetId !== undefined && request.targetId !== null
            ? String(request.targetId)
            : null,
        undo_token:
          typeof request.undo_token === "string" ? request.undo_token : null,
        delete: isDelete,
        destructive: Boolean(request.destructive) || isDelete,
        files,
        size,
      };
      nextId += 1;
      undoEntries.push(entry);
      totalBytes += size;
      const evicted = enforceLimits();
      const evictedDeleteEntries = evicted.filter((item) => item.delete);
      return {
        recorded: true,
        entry: cloneEntry(entry),
        evicted,
        evictedDeletes: evictedDeleteEntries,
        warning,
        warningKind,
      };
    }

    function peekUndo() {
      return cloneEntry(undoEntries[undoEntries.length - 1] || null);
    }

    function peekRedo() {
      return cloneEntry(redoEntries[redoEntries.length - 1] || null);
    }

    function commitUndo(expectedId) {
      const top = undoEntries[undoEntries.length - 1];
      if (!top) return null;
      if (expectedId !== undefined && top.id !== expectedId) return null;
      undoEntries.pop();
      redoEntries.push(top);
      return cloneEntry(top);
    }

    function commitRedo(expectedId) {
      const top = redoEntries[redoEntries.length - 1];
      if (!top) return null;
      if (expectedId !== undefined && top.id !== expectedId) return null;
      redoEntries.pop();
      undoEntries.push(top);
      return cloneEntry(top);
    }

    function clearRedo() {
      clearRedoEntries();
    }

    function clearUndo() {
      for (const entry of undoEntries) totalBytes -= entry.size;
      undoEntries.length = 0;
    }

    function reset() {
      undoEntries.length = 0;
      redoEntries.length = 0;
      totalBytes = 0;
      evictedDeletes = [];
      warning = "";
      warningKind = null;
    }

    function clearWarning() {
      warning = "";
      warningKind = null;
      evictedDeletes = [];
    }

    function snapshot() {
      return {
        maxEntries,
        maxBytes,
        bytes: totalBytes,
        undo: undoEntries.map(cloneEntry),
        redo: redoEntries.map(cloneEntry),
        warning,
        warningKind,
        evictedDeletes: evictedDeletes.map((entry) => ({
          ...entry,
          paths: entry.paths.slice(),
        })),
      };
    }

    return {
      record,
      configure,
      peekUndo,
      peekRedo,
      commitUndo,
      commitRedo,
      clearRedo,
      clearUndo,
      reset,
      clearWarning,
      canUndo: () => undoEntries.length > 0,
      canRedo: () => redoEntries.length > 0,
      undoCount: () => undoEntries.length,
      redoCount: () => redoEntries.length,
      bytes: () => totalBytes,
      warning: () => warning,
      warningKind: () => warningKind,
      evictedDeletes: () => evictedDeletes.map((entry) => ({ ...entry, paths: entry.paths.slice() })),
      snapshot,
      limits: () => ({ maxEntries, maxBytes }),
    };
  }

  function matchesHistoryResponse(entry, result, direction) {
    if (!entry || !result || result.changed === false) return false;
    const files = Array.isArray(result.files) ? result.files : [];
    if (files.length !== entry.files.length) return false;
    const byPath = new Map(files.map((file) => [file.path, file]));
    for (const file of entry.files) {
      const actual = byPath.get(file.path);
      if (!actual) return false;
      const expectedBefore = direction === "undo" ? file.after_revision : file.before_revision;
      const expectedAfter = direction === "undo" ? file.before_revision : file.after_revision;
      if (actual.before_revision !== expectedBefore) return false;
      if (actual.after_revision !== expectedAfter) return false;
    }
    return true;
  }

  function changedPathsFromError(error, fallbackFiles) {
    const message =
      error && typeof error.message === "string"
        ? error.message
        : typeof error === "string"
          ? error
          : "";
    const dataPaths =
      error && error.data && Array.isArray(error.data.paths)
        ? error.data.paths.filter((path) => typeof path === "string" && path)
        : [];
    if (dataPaths.length > 0) return Array.from(new Set(dataPaths));
    const knownPaths = Array.from(
      new Set(
        (Array.isArray(fallbackFiles) ? fallbackFiles : [])
          .map((file) => (typeof file === "string" ? file : file && file.path))
          .filter(Boolean)
      )
    );
    const isBoundary = (character) => /[\s,;:'"()[\]{}]/.test(character);
    const matched = knownPaths
      .map((path) => ({ path, index: message.indexOf(path) }))
      .filter((entry) => {
        if (entry.index < 0) return false;
        let index = message.indexOf(entry.path);
        while (index >= 0) {
          const before = index > 0 ? message[index - 1] : "";
          const after = message.charAt(index + entry.path.length);
          if ((!before || isBoundary(before)) && (!after || isBoundary(after))) {
            entry.index = index;
            return true;
          }
          index = message.indexOf(entry.path, index + 1);
        }
        return false;
      })
      .sort((left, right) => left.index - right.index || left.path.localeCompare(right.path))
      .map((entry) => entry.path);
    if (matched.length > 0) return matched;
    const unavailableMarker = " changed or unavailable:";
    const unavailableIndex = message.indexOf(unavailableMarker);
    if (unavailableIndex > 0) {
      const prefix = message.slice(0, unavailableIndex).trim();
      const trimmed = prefix.replace(/^cannot (undo|redo);\s*/, "").trim();
      if (trimmed) return [trimmed];
    }
    const marker = message.indexOf("files changed externally:");
    if (marker >= 0) {
      const paths = message
        .slice(marker + "files changed externally:".length)
        .split(", ")
        .map((path) => path.trim())
        .filter(Boolean);
      if (paths.length > 0) return paths;
    }
    return knownPaths;
  }

  return Object.freeze({
    DEFAULT_MAX_ENTRIES,
    DEFAULT_MAX_BYTES,
    EVICTED_DELETE_WARNING,
    OVERSIZED_DELETE_WARNING,
    revisionByteLength,
    filesByteSize,
    normalizeFiles,
    createHistory,
    matchesHistoryResponse,
    changedPathsFromError,
  });
});
