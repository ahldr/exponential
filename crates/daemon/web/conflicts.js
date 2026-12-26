"use strict";

(function attachExpConflicts(globalScope) {
  const safe =
    typeof module !== "undefined" && module.exports
      ? require("./safe-dom.js")
      : globalScope.ExpSafeDom;
  const controls =
    typeof module !== "undefined" && module.exports
      ? require("./controls.js")
      : globalScope.ExpControls;
  const signals =
    typeof module !== "undefined" && module.exports
      ? require("./signals.js")
      : globalScope.ExpSignals;
  const surfaces =
    typeof module !== "undefined" && module.exports
      ? require("./surfaces.js")
      : globalScope.ExpSurfaces;
  const { h, icon } = safe;
  const { button } = controls;
  const { countBadge } = signals;
  const { banner, emptyState, loadingState, errorState } = surfaces;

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

  function renderRow(doc, item, index, activeKey, options) {
    const opts = options || {};
    const active = item.key === activeKey;
    const rowId = "conflict-row-" + index;
    const row = h(doc, "article", {
      class: "exp-conflicts-row",
      id: rowId,
      role: "listitem",
      tabindex: active ? "0" : "-1",
      "aria-current": active ? "true" : "false",
      "data-conflict-key": item.key,
      "data-kind": item.kind,
      "data-scope": item.scope,
      "data-active": active ? "true" : "false",
      "aria-labelledby": rowId + "-title",
      on: {
        click: () => {
          if (opts.onSelect) opts.onSelect(item.key);
        },
        focus: () => {
          if (opts.onSelect) opts.onSelect(item.key);
        },
      },
    });
    const top = h(doc, "div", { class: "exp-conflicts-row-top" });
    top.append(
      h(doc, "h3", {
        class: "exp-conflicts-row-kind",
        id: rowId + "-title",
        text: item.kindLabel,
      })
    );
    top.append(
      h(doc, "span", {
        class: "exp-conflicts-row-location exp-mono",
        text: item.location,
      })
    );
    if (item.scope === "coordination") {
      top.append(
        h(doc, "span", { class: "exp-badge exp-badge-waiting exp-conflicts-scope", text: "Coordination" })
      );
    }
    row.append(top);
    if (item.message) {
      row.append(h(doc, "p", { class: "exp-conflicts-row-message", text: item.message }));
    }
    if (item.guidance) {
      row.append(
        h(doc, "p", {
          class: "exp-conflicts-row-guidance",
          "aria-label": "Read-only guidance",
          text: item.guidance,
        })
      );
    }
    const meta = h(doc, "div", { class: "exp-conflicts-row-meta" });
    meta.append(
      h(doc, "span", { class: "exp-conflicts-row-bytes exp-mono", text: item.byteRange })
    );
    meta.append(
      h(doc, "span", {
        class: "exp-conflicts-row-scope",
        text: item.scope === "coordination" ? "Coordination directory" : "Vault file",
      })
    );
    row.append(meta);
    return row;
  }

  function render(doc, options) {
    const opts = options || {};
    const report = opts.report || null;
    const status = resolveStatus(opts);
    const selectedKey = opts.selectedKey || null;
    const root = h(doc, "section", {
      class: "exp-conflicts",
      id: "conflict-centre",
      "aria-labelledby": "conflict-centre-title",
      "data-state": status.state,
      "aria-busy": status.state === "loading" ? "true" : "false",
    });

    const header = h(doc, "header", { class: "exp-conflicts-header" });
    const titleRow = h(doc, "div", { class: "exp-conflicts-title-row" });
    titleRow.append(
      h(doc, "h1", {
        class: "exp-conflicts-title",
        id: "conflict-centre-title",
        text: TITLE,
      })
    );
    const readOnlyBadge = h(doc, "span", {
      class: "exp-badge exp-badge-info exp-conflicts-readonly-badge",
    });
    readOnlyBadge.append(icon(doc, "lock", { size: 12 }));
    readOnlyBadge.append(h(doc, "span", { class: "exp-badge-text", text: "Read-only" }));
    titleRow.append(readOnlyBadge);
    const stateChip = h(doc, "span", {
      class: "exp-conflicts-state",
      "data-state": status.state,
      role: "status",
      text: status.label,
    });
    titleRow.append(stateChip);
    titleRow.append(
      button(doc, {
        label: "Refresh",
        ariaLabel: "Refresh diagnostics",
        icon: "refresh",
        size: "sm",
        variant: "secondary",
        className: "exp-conflicts-refresh",
        disabled: status.refreshDisabled,
        disabledReason: status.refreshReason,
        title: status.refreshReason,
        onClick: opts.onRefresh,
      })
    );
    header.append(titleRow);
    header.append(
      h(doc, "p", {
        class: "exp-conflicts-summary",
        role: "status",
        "aria-live": "polite",
        text: summaryText(report, status, opts),
      })
    );
    header.append(
      h(doc, "p", { class: "exp-conflicts-readonly", text: READ_ONLY_NOTE })
    );
    root.append(header);

    const notices = h(doc, "div", { class: "exp-conflicts-notices" });
    const notice = statusNoticeFromOptions(opts, status, doc);
    if (notice) notices.append(notice);
    notices.hidden = notices.children.length === 0;
    root.append(notices);

    const body = h(doc, "div", { class: "exp-conflicts-body" });
    if (status.state === "idle" && !report) {
      body.append(
        emptyState(doc, {
          title: "Diagnostics not loaded yet",
          body:
            "Connect to the local service and refresh diagnostics to load read-only findings. No files were changed.",
          actionLabel: status.connected ? "Refresh diagnostics" : null,
          actionVariant: "secondary",
          onAction: opts.onRefresh,
        })
      );
    } else if (status.state === "loading" && !report) {
      body.append(
        loadingState(doc, {
          variant: "list",
          rows: 4,
          label: "Loading diagnostics\u2026",
        })
      );
    } else if (status.state === "error" && !report) {
      const copy = errorCopy(opts.error);
      body.append(
        errorState(doc, {
          title: copy.title,
          reason: copy.reason,
          retryLabel: "Retry",
          onRetry: opts.onRefresh,
          details: copy.details,
        })
      );
    } else if (status.state === "disconnected" && !report) {
      const copy = errorCopy(opts.error);
      body.append(
        errorState(doc, {
          title: "Diagnostics unavailable while disconnected",
          reason: "Reconnect to the local service and reload to read diagnostics",
          retryLabel: "Retry",
          onRetry: opts.onRefresh,
          details: copy.details,
        })
      );
    } else if (report && report.count === 0) {
      const coordination = report.coordinationChecked
        ? "Coordination directory checked."
        : "Coordination directory was not checked (not configured), so pending move journals were not checked.";
      body.append(
        emptyState(doc, {
          title: "No conflicts or diagnostics found",
          body:
            "No conflict markers, sync conflict copies, duplicate identities, schema findings, encoding findings or pending move journals were reported. " +
            coordination +
            " Nothing was changed.",
          actionLabel: "Refresh diagnostics",
          actionVariant: "secondary",
          onAction: opts.onRefresh,
        })
      );
    } else if (report) {
      let rowIndex = 0;
      for (const category of report.categories) {
        const groupId = "conflict-group-" + category.id;
        const group = h(doc, "section", {
          class: "exp-conflicts-group",
          "data-category": category.id,
          "aria-labelledby": groupId,
        });
        const groupHeader = h(doc, "header", { class: "exp-conflicts-group-header" });
        const heading = h(doc, "h2", { class: "exp-conflicts-group-title", id: groupId });
        heading.append(h(doc, "span", { text: category.label }));
        heading.append(countBadge(doc, category.count, { label: category.count + " " + category.label }));
        groupHeader.append(heading);
        groupHeader.append(
          h(doc, "p", { class: "exp-conflicts-group-description", text: category.description })
        );
        group.append(groupHeader);
        const list = h(doc, "div", {
          class: "exp-conflicts-list",
          role: "list",
          "aria-label": category.label + " findings",
        });
        for (const item of category.items) {
          rowIndex += 1;
          list.append(renderRow(doc, item, rowIndex, selectedKey, opts));
        }
        group.append(list);
        body.append(group);
      }
    }
    root.append(body);
    return root;
  }

  function statusNoticeFromOptions(opts, status, doc) {
    if (status.state === "stale" && !status.vaultStale && (opts.fetchStale || opts.error)) {
      const reason =
        opts.error && opts.error.message
          ? opts.error.message
          : "the diagnostics request failed";
      return banner(doc, {
        kind: "stale",
        title: "Diagnostics may be stale.",
        body:
          "Refresh failed: " +
          reason +
          ". Showing last loaded findings; no files were changed.",
        actionLabel: "Retry",
        actionVariant: "secondary",
        onAction: opts.onRefresh,
      });
    }
    return null;
  }

  function walk(node, predicate, found) {
    const results = found || [];
    if (!node || typeof node !== "object") return results;
    if (predicate(node)) results.push(node);
    for (const child of Array.from(node.children || [])) {
      walk(child, predicate, results);
    }
    return results;
  }

  function byClass(node, className) {
    return walk(node, (element) => {
      const classes = String(element.className || "").split(/\s+/);
      return classes.includes(className);
    });
  }

  function updateStatus(doc, root, options) {
    if (!root) return;
    const opts = options || {};
    const report = opts.report || null;
    const status = resolveStatus(opts);
    root.setAttribute("data-state", status.state);
    root.setAttribute("aria-busy", status.state === "loading" ? "true" : "false");
    const chip = byClass(root, "exp-conflicts-state")[0];
    if (chip) {
      chip.setAttribute("data-state", status.state);
      chip.textContent = status.label;
    }
    const summary = byClass(root, "exp-conflicts-summary")[0];
    if (summary) summary.textContent = summaryText(report, status, opts);
    const refresh = byClass(root, "exp-conflicts-refresh")[0];
    if (refresh) {
      refresh.disabled = status.refreshDisabled;
      refresh.setAttribute("title", status.refreshReason);
      if (status.refreshDisabled) refresh.setAttribute("disabled", "");
      else if (typeof refresh.removeAttribute === "function") refresh.removeAttribute("disabled");
    }
    const notices = byClass(root, "exp-conflicts-notices")[0];
    if (notices) {
      notices.replaceChildren();
      const notice = statusNoticeFromOptions(opts, status, doc);
      if (notice) notices.append(notice);
      notices.hidden = notices.children.length === 0;
    }
  }

  function syncSelection(doc, root, selectedKey) {
    if (!root) return null;
    const rows = walk(root, (element) =>
      element && typeof element.getAttribute === "function" && element.getAttribute("data-conflict-key") !== null
    );
    let activeRow = null;
    for (const row of rows) {
      const active = row.getAttribute("data-conflict-key") === selectedKey;
      row.setAttribute("tabindex", active ? "0" : "-1");
      row.setAttribute("aria-current", active ? "true" : "false");
      row.setAttribute("data-active", active ? "true" : "false");
      if (active) activeRow = row;
    }
    return activeRow;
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
    render,
    updateStatus,
    syncSelection,
  };

  if (globalScope) globalScope.ExponentialConflicts = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
