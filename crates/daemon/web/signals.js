"use strict";

module.exports = (() => {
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

  return Object.freeze({
    LABEL_COLORS,
    normalizeState,
    normalizePriority,
    tagColor,
  });
})();
