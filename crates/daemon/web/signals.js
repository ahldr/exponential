"use strict";

(function attachExpSignals(globalScope) {
  const safe =
    typeof module !== "undefined" && module.exports
      ? require("./safe-dom.js")
      : globalScope.ExpSafeDom;
  const { h, icon, createSvg } = safe;
  const LABEL_COLORS = ["slate", "blue", "cyan", "green", "amber", "orange", "rose", "violet"];

  function normalizeState(input) {
    let keyword = "";
    let isTerminal = false;
    if (typeof input === "string") {
      keyword = input;
    } else if (input && typeof input === "object") {
      keyword = input.keyword || input.state || "";
      isTerminal = Boolean(input.isTerminal || input.is_terminal);
    }
    const upper = keyword.toUpperCase();
    const known = {
      INBOX: { kind: "triage", label: "Triage" },
      SOMEDAY: { kind: "backlog", label: "Backlog" },
      TODO: { kind: "unstarted", label: "Unstarted" },
      NEXT: { kind: "next", label: "Next" },
      ACTIVE: { kind: "started", label: "Started" },
      WAITING: { kind: "waiting", label: "Waiting" },
      DONE: { kind: "completed", label: "Completed" },
      CANCELLED: { kind: "canceled", label: "Canceled" },
      CANCELED: { kind: "canceled", label: "Canceled" },
    };
    if (known[upper]) {
      return {
        keyword,
        kind: known[upper].kind,
        label: known[upper].label,
        visible: keyword || known[upper].label,
      };
    }
    if (upper) {
      const kind = isTerminal ? "canceled" : "unstarted";
      return {
        keyword,
        kind,
        label: isTerminal ? "Canceled" : "Unstarted",
        visible: keyword,
      };
    }
    return { keyword: "", kind: "unstarted", label: "Unstarted", visible: "Unstarted" };
  }

  function statusGlyph(doc, input, options) {
    const opts = options || {};
    const state = normalizeState(input);
    const size = opts.size || 14;
    const wrapper = h(doc, "span", {
      class: "exp-status-glyph" + (opts.className ? " " + opts.className : ""),
      "data-kind": state.kind,
      "data-size": String(size),
      role: "img",
      "aria-label": "State: " + (state.keyword || state.label),
    });
    wrapper.append(icon(doc, "glyph-" + state.kind, { size: size === 16 ? 16 : 14 }));
    return wrapper;
  }

  function normalizePriority(input) {
    if (input === null || input === undefined || input === "" || input === 0 || input === "0") {
      return { level: "none", label: "No priority" };
    }
    const raw = String(input).trim();
    const upper = raw.toUpperCase();
    if (upper === "A" || upper === "HIGH" || upper === "1" || upper === "P1") {
      return { level: "high", label: "High" };
    }
    if (upper === "B" || upper === "MEDIUM" || upper === "NORMAL" || upper === "2" || upper === "P2") {
      return { level: "medium", label: "Medium" };
    }
    if (upper === "C" || upper === "LOW" || upper === "3" || upper === "P3") {
      return { level: "low", label: "Low" };
    }
    if (upper === "NONE" || upper === "NO PRIORITY" || upper === "4" || upper === "P4") {
      return { level: "none", label: "No priority" };
    }
    return { level: "none", label: "No priority" };
  }

  function priorityGlyph(doc, input, options) {
    const opts = options || {};
    const priority = normalizePriority(input);
    const wrapper = h(doc, "span", {
      class: "exp-priority-glyph" + (opts.className ? " " + opts.className : ""),
      "data-level": priority.level,
      "data-size": opts.size ? String(opts.size) : "14",
      role: "img",
      "aria-label": "Priority: " + priority.label,
    });
    wrapper.append(icon(doc, "glyph-priority-" + priority.level, { size: 14 }));
    return wrapper;
  }

  function tagColor(tag) {
    const text = String(tag || "");
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    const bucket = (hash >>> 0) % LABEL_COLORS.length;
    return LABEL_COLORS[bucket];
  }

  function tagPill(doc, tag, options) {
    const opts = options || {};
    const name = String(tag || "");
    const color = tagColor(name);
    const inherited = Boolean(opts.inherited);
    const attributes = {
      class: "exp-label",
      "data-label-color": color,
      "aria-label":
        "Tag " + name + (inherited ? " (inherited" + (opts.source ? " from " + opts.source : "") + ")" : ""),
    };
    if (inherited) attributes.title = opts.source ? "Inherited from " + opts.source : "Inherited tag";
    const pill = h(doc, "span", attributes);
    pill.append(h(doc, "span", { class: "exp-label-dot", "aria-hidden": "true" }));
    pill.append(h(doc, "span", { class: "exp-label-text", text: "#" + name }));
    if (inherited) pill.append(icon(doc, "lock", { size: 12, className: "exp-label-lock" }));
    return pill;
  }

  function urgencyBadge(doc, kind) {
    const map = {
      overdue: { tone: "danger", icon: "alert-triangle", text: "Overdue" },
      "due-today": { tone: "danger", icon: "calendar", text: "Due today" },
      "due-soon": { tone: "warning", icon: "flag", text: "Due soon" },
      blocked: { tone: "warning", icon: "flag", text: "Blocked" },
      waiting: { tone: "waiting", icon: "clock", text: "Waiting" },
    };
    const entry = map[kind] || map.waiting;
    const badge = h(doc, "span", {
      class: "exp-badge exp-badge-" + entry.tone,
      "data-urgency": kind || "waiting",
    });
    badge.append(icon(doc, entry.icon, { size: 12 }));
    badge.append(h(doc, "span", { class: "exp-badge-text", text: entry.text }));
    return badge;
  }

  function countBadge(doc, count, options) {
    const opts = options || {};
    const numeric = Number(count) || 0;
    const display = numeric > 999 ? "999+" : String(numeric);
    return h(doc, "span", {
      class: "exp-count-badge exp-tabular" + (opts.className ? " " + opts.className : ""),
      "aria-label": opts.label || numeric + " items",
      text: display,
    });
  }

  function progressBar(doc, props) {
    const options = props || {};
    const max = Math.max(0, Number(options.total) || 0);
    const value = Math.min(max, Math.max(0, Number(options.completed) || 0));
    const complete = max > 0 && value >= max;
    const wrapper = h(doc, "span", {
      class: "exp-progress" + (options.className ? " " + options.className : ""),
      role: "progressbar",
      "aria-valuemin": "0",
      "aria-valuemax": String(max),
      "aria-valuenow": String(value),
      "aria-label": options.label || value + " of " + max + " complete",
    });
    wrapper.append(h(doc, "span", { class: "exp-progress-text", text: value + "/" + max }));
    const bar = h(doc, "progress", {
      class: "exp-progress-bar",
      max: String(max),
      value: String(value),
      "aria-hidden": "true",
    });
    if (complete) bar.setAttribute("data-complete", "true");
    wrapper.append(bar);
    return wrapper;
  }

  function progressRing(doc, props) {
    const options = props || {};
    const max = Math.max(0, Number(options.total) || 0);
    const value = Math.min(max, Math.max(0, Number(options.completed) || 0));
    const percent = max > 0 ? Math.round((value / max) * 100) : 0;
    const complete = max > 0 && value >= max;
    const wrapper = h(doc, "span", {
      class: "exp-progress exp-progress-ring" + (options.className ? " " + options.className : ""),
      role: "progressbar",
      "aria-valuemin": "0",
      "aria-valuemax": String(max),
      "aria-valuenow": String(value),
      "aria-label": options.label || value + " of " + max + " complete",
      "data-complete": complete ? "true" : "false",
    });
    const svg = createSvg(doc, "svg", { viewBox: "0 0 16 16", "aria-hidden": "true", focusable: "false" });
    svg.append(createSvg(doc, "circle", { class: "exp-progress-ring-track", cx: "8", cy: "8", r: "5.25" }));
    svg.append(
      createSvg(doc, "circle", {
        class: "exp-progress-ring-fill",
        cx: "8",
        cy: "8",
        r: "5.25",
        pathLength: "100",
        "stroke-dasharray": percent + " 100",
      })
    );
    wrapper.append(svg);
    if (options.text !== false) {
      wrapper.append(h(doc, "span", { class: "exp-progress-text", text: value + "/" + max }));
    }
    return wrapper;
  }

  const api = {
    LABEL_COLORS,
    normalizeState,
    statusGlyph,
    normalizePriority,
    priorityGlyph,
    tagColor,
    tagPill,
    urgencyBadge,
    countBadge,
    progressBar,
    progressRing,
  };
  if (globalScope) globalScope.ExpSignals = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
