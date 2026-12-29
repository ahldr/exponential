"use strict";

module.exports = (() => {
  const ROUTE = "/conflicts";
  const TITLE = "Conflicts & diagnostics";
  const READ_ONLY_NOTE =
    "Read-only conflict centre. This route lists diagnostics and never resolves, deletes, rewrites or moves vault or coordination files.";

  const CATEGORY_ORDER = Object.freeze([
    "conflict_markers",
    "sync_copies",
    "duplicates",
    "schema",
    "malformed",
    "filesystem",
    "coordination",
    "other",
  ]);

  const CATEGORIES = Object.freeze({
    conflict_markers: {
      label: "Git conflict markers",
      tone: "danger",
      description: "Unresolved conflict markers found in Org source.",
    },
    sync_copies: {
      label: "Sync conflict copies",
      tone: "warning",
      description: "Conflict copies created by file synchronisation.",
    },
    duplicates: {
      label: "Duplicate identities",
      tone: "warning",
      description: "Every duplicate ID and EXP_KEY location is listed; no target is chosen automatically.",
    },
    schema: {
      label: "Schema & workflow",
      tone: "warning",
      description: "Unsupported schema versions and workflow declarations.",
    },
    malformed: {
      label: "Malformed Org",
      tone: "warning",
      description: "Parse or structure findings that need inspection in an editor.",
    },
    filesystem: {
      label: "Encoding & unreadable paths",
      tone: "warning",
      description: "Invalid UTF-8, unreadable files and paths the read scan could not inspect.",
    },
    coordination: {
      label: "Move journals & coordination",
      tone: "danger",
      description: "Retained move journals and coordination paths outside the vault.",
    },
    other: {
      label: "Other diagnostics",
      tone: "waiting",
      description: "Diagnostics reported by a newer local service.",
    },
  });

  const KIND_META = Object.freeze({
    git_conflict_marker: { category: "conflict_markers", label: "Git conflict marker" },
    syncthing_conflict_copy: { category: "sync_copies", label: "Sync conflict copy" },
    duplicate_id: { category: "duplicates", label: "Duplicate ID" },
    duplicate_key: { category: "duplicates", label: "Duplicate EXP_KEY" },
    unsupported_schema: { category: "schema", label: "Unsupported schema" },
    unsupported_workflow: { category: "schema", label: "Unsupported workflow" },
    malformed_org: { category: "malformed", label: "Malformed Org" },
    invalid_utf8: { category: "filesystem", label: "Invalid UTF-8" },
    unreadable: { category: "filesystem", label: "Unreadable file" },
    unreadable_directory: { category: "filesystem", label: "Unreadable directory" },
    unreadable_entry: { category: "filesystem", label: "Unreadable directory entry" },
    invalid_utf8_path: { category: "filesystem", label: "Invalid UTF-8 path" },
    pending_move_journal: { category: "coordination", label: "Pending move journal" },
    malformed_coordination: { category: "coordination", label: "Malformed coordination path" },
    unreadable_coordination: { category: "coordination", label: "Unreadable coordination path" },
  });

  const STATUS_LABELS = Object.freeze({
    idle: "Not loaded",
    loading: "Loading",
    ready: "Ready",
    stale: "Stale",
    disconnected: "Disconnected",
    error: "Error",
  });

  function isConflictsPath(pathname) {
    return pathname === ROUTE || pathname === ROUTE + "/";
  }

  function scalarText(value) {
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
      return String(value);
    }
    return "";
  }

  function humanizeKind(kind) {
    const words = scalarText(kind).split(/[_-]+/).filter(Boolean);
    if (words.length === 0) return "Unknown diagnostic";
    const joined = words.join(" ");
    return joined.charAt(0).toUpperCase() + joined.slice(1);
  }

  function kindMeta(kind) {
    const key = scalarText(kind).trim();
    if (KIND_META[key]) return { kind: key, ...KIND_META[key] };
    return { kind: key || "unknown", category: "other", label: humanizeKind(key) };
  }

  function compareText(left, right) {
    if (left < right) return -1;
    if (left > right) return 1;
    return 0;
  }

  function compareItems(left, right) {
    const category =
      CATEGORY_ORDER.indexOf(left.category) - CATEGORY_ORDER.indexOf(right.category);
    if (category !== 0) return category;
    const scope = compareText(left.scope, right.scope);
    if (scope !== 0) return scope;
    const path = compareText(left.path, right.path);
    if (path !== 0) return path;
    const leftLine = left.line === null ? 0 : left.line;
    const rightLine = right.line === null ? 0 : right.line;
    if (leftLine !== rightLine) return leftLine - rightLine;
    if (left.byteStart !== right.byteStart) return left.byteStart - right.byteStart;
    if (left.byteEnd !== right.byteEnd) return left.byteEnd - right.byteEnd;
    const kind = compareText(left.kind, right.kind);
    if (kind !== 0) return kind;
    const message = compareText(left.message, right.message);
    if (message !== 0) return message;
    return compareText(left.guidance, right.guidance);
  }

  function normalizeDiagnostic(entry) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const kind = scalarText(entry.kind).trim() || "unknown";
    const meta = kindMeta(kind);
    const scope = entry.scope === "coordination" ? "coordination" : "vault";
    const path = scalarText(entry.path);
    const line =
      Number.isSafeInteger(entry.line) && entry.line > 0 ? entry.line : null;
    const byteStart =
      Number.isSafeInteger(entry.byte_start) && entry.byte_start >= 0
        ? entry.byte_start
        : 0;
    const byteEnd =
      Number.isSafeInteger(entry.byte_end) && entry.byte_end >= byteStart
        ? entry.byte_end
        : byteStart;
    const message = scalarText(entry.message);
    const guidance = scalarText(entry.guidance);
    const key = [
      scope,
      kind,
      path,
      line === null ? "" : String(line),
      String(byteStart),
      String(byteEnd),
      message,
      guidance,
    ].join("\u001f");
    return {
      key,
      kind,
      kindLabel: meta.label,
      category: meta.category,
      categoryLabel: CATEGORIES[meta.category].label,
      tone: CATEGORIES[meta.category].tone,
      scope,
      path,
      line,
      byteStart,
      byteEnd,
      message,
      guidance,
      location: (path || "(unknown path)") + (line === null ? "" : ":" + line),
      byteRange: "bytes " + byteStart + "\u2013" + byteEnd,
    };
  }

  function normalizeReport(raw) {
    const source =
      raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const list = Array.isArray(source.diagnostics) ? source.diagnostics : [];
    const seen = new Set();
    const items = [];
    let malformed = 0;
    for (const entry of list) {
      const item = normalizeDiagnostic(entry);
      if (!item) {
        malformed += 1;
        continue;
      }
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      items.push(item);
    }
    items.sort(compareItems);
    const categories = [];
    const counts = {};
    for (const category of CATEGORY_ORDER) {
      const group = items.filter((item) => item.category === category);
      counts[category] = group.length;
      if (group.length === 0) continue;
      categories.push({
        id: category,
        label: CATEGORIES[category].label,
        tone: CATEGORIES[category].tone,
        description: CATEGORIES[category].description,
        count: group.length,
        items: group,
      });
    }
    const reportedCount =
      Number.isSafeInteger(source.count) && source.count >= 0
        ? source.count
        : list.length;
    return {
      vault: scalarText(source.vault),
      coordinationChecked: source.coordination_checked === true,
      reportedCount,
      malformedCount: malformed,
      count: items.length,
      counts,
      categories,
      items,
    };
  }

  function reportSignature(report) {
    if (!report) return "";
    return JSON.stringify({
      vault: report.vault,
      coordinationChecked: report.coordinationChecked,
      reportedCount: report.reportedCount,
      malformedCount: report.malformedCount,
      count: report.count,
      items: report.items.map((item) => [
        item.kind,
        item.category,
        item.scope,
        item.path,
        item.line,
        item.byteStart,
        item.byteEnd,
        item.message,
        item.guidance,
      ]),
    });
  }

  function resolveStatus(options) {
    const opts = options || {};
    const hasReport = Boolean(opts.report);
    const loading = Boolean(opts.loading);
    const connected = opts.connected !== false && !opts.serviceUnavailable;
    const requested = Boolean(opts.requested);
    let state;
    if (loading && !hasReport) state = "loading";
    else if (!connected) state = hasReport || requested ? "disconnected" : "idle";
    else if (!hasReport) state = requested ? "error" : "idle";
    else if (opts.fetchStale || opts.error || opts.vaultStale) state = "stale";
    else state = "ready";
    return {
      state,
      label: STATUS_LABELS[state],
      hasReport,
      loading,
      requested,
      connected,
      vaultStale: Boolean(opts.vaultStale),
      fetchStale: Boolean(opts.fetchStale),
      refreshDisabled: loading || !connected,
      refreshReason: loading
        ? "Diagnostics are already loading."
        : !connected
          ? "Reconnect to the local service before refreshing diagnostics."
          : "Refresh read-only diagnostics from the local service.",
    };
  }

  function coordinationText(report) {
    if (!report) return "";
    return report.coordinationChecked
      ? "Coordination directory checked."
      : "Coordination directory was not checked (not configured).";
  }

  function summaryText(report, status, options) {
    const opts = options || {};
    if (!report) {
      if (status.state === "idle") {
        return "Diagnostics have not been loaded yet; no files were changed.";
      }
      if (status.state === "loading") {
        return "Loading read-only diagnostics from the local service\u2026";
      }
      if (status.state === "disconnected") {
        return "Disconnected; diagnostics are not loaded. Reconnect and reload; no files were changed.";
      }
      if (status.state === "error") {
        return "Diagnostics could not be loaded; no files were changed.";
      }
      return "";
    }
    const noun = report.count === 1 ? "finding" : "findings";
    const categoryNoun = report.categories.length === 1 ? "category" : "categories";
    let text =
      report.count === 0
        ? "0 findings"
        : report.count + " " + noun + " in " + report.categories.length + " " + categoryNoun;
    if (report.reportedCount !== report.count) {
      text += " (" + report.reportedCount + " reported before deduplication)";
    }
    if (report.malformedCount > 0) {
      text += " \u00b7 " + report.malformedCount + " malformed record(s) ignored";
    }
    text += ".";
    if (status.state === "stale") {
      text += opts.vaultStale
        ? " Findings are stale; reload to refresh."
        : " Findings may be stale; refresh to retry.";
    } else if (status.state === "disconnected") {
      text += " Disconnected; showing last loaded findings, which may be stale.";
    }
    text += " " + coordinationText(report);
    return text;
  }

  function errorCopy(error) {
    const info = error || {};
    const code = Number(info.code);
    const message = scalarText(info.message) || "The local service returned an error";
    const details = Number.isFinite(code) && code !== 0 ? "Error " + code + ": " + message : message;
    if (code === -32601) {
      return {
        title: "Diagnostics are not available from this service",
        reason:
          "This local service does not expose diagnostics.list; run exp diagnose offline or update the local service",
        details,
      };
    }
    if (code === -32008) {
      return {
        title: "Diagnostics response is too large",
        reason:
          "The findings exceed the 1 MiB response limit; inspect the vault with exp diagnose offline",
        details,
      };
    }
    if (code === -32006) {
      return {
        title: "Diagnostics are unavailable",
        reason: message,
        details,
      };
    }
    if (info.kind === "network") {
      return {
        title: "Could not reach the local service",
        reason: "Reconnect to the local service and retry loading diagnostics",
        details,
      };
    }
    return {
      title: "Could not load diagnostics",
      reason: message,
      details,
    };
  }

  const api = {
    ROUTE,
    TITLE,
    READ_ONLY_NOTE,
    CATEGORY_ORDER,
    CATEGORIES,
    KIND_META,
    STATUS_LABELS,
    isConflictsPath,
    normalizeReport,
    reportSignature,
    resolveStatus,
    summaryText,
    errorCopy,
  };

  return api;
})();
