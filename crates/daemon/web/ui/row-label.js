import Signals from "../signals.js";

const { normalizePriority, normalizeState } = Signals;

export function rowTitle(row) {
  const title = row && row.title;
  return typeof title === "string" && title.length > 0 ? title : "Untitled task";
}

export function taskLabel(row) {
  const item = row || {};
  const state = normalizeState({ keyword: item.keyword, isTerminal: item.isTerminal });
  const priority = normalizePriority(item.priority);
  const parts = [rowTitle(item), item.key || "", state.keyword || state.label];
  if (priority.level !== "none") parts.push(priority.label + " priority");
  if (item.blocked) parts.push("Blocked");
  if (Array.isArray(item.tags) && item.tags.length > 0) {
    parts.push("Tags " + item.tags.join(", "));
  }
  return parts.filter(Boolean).join(", ");
}
