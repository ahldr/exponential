export const MAX_MOUNTED_ROWS = 120;
export const MIN_WINDOW_ITEMS = 60;
export const DEFAULT_OVERSCAN = 12;
export const DEFAULT_ROW_HEIGHT = 40;
export const DEFAULT_VIEWPORT_HEIGHT = 720;

export function computeListWindow(options) {
  const total = Math.max(0, Number(options.total) || 0);
  const rowHeight = Math.max(1, Number(options.rowHeight) || DEFAULT_ROW_HEIGHT);
  const viewportHeight = Math.max(1, Number(options.viewportHeight) || DEFAULT_VIEWPORT_HEIGHT);
  const maxItems = Math.max(1, Number(options.maxItems) || MAX_MOUNTED_ROWS);
  const minItems = Math.min(maxItems, Math.max(1, Number(options.minItems) || MIN_WINDOW_ITEMS));
  const overscan = Math.max(0, Number(options.overscan) || DEFAULT_OVERSCAN);
  const scrollTop = Math.max(0, Number(options.scrollTop) || 0);
  if (total <= maxItems) {
    return { start: 0, end: total, beforeCount: 0, afterCount: 0 };
  }
  const visibleCount = Math.min(
    maxItems,
    Math.max(minItems, Math.ceil(viewportHeight / rowHeight) + overscan * 2)
  );
  let start = Math.floor(scrollTop / rowHeight) - overscan;
  start = Math.max(0, Math.min(total - visibleCount, start));
  let end = Math.min(total, start + visibleCount);
  const pinned = (Array.isArray(options.pinnedIndices) ? options.pinnedIndices : [])
    .map((index) => Number(index))
    .filter((index) => Number.isInteger(index) && index >= 0 && index < total);
  for (const index of pinned) {
    if (index >= start && index < end) continue;
    if (index < start) {
      end = Math.min(total, Math.max(end, index + Math.ceil(visibleCount / 2)));
      start = Math.max(0, end - visibleCount);
      end = Math.min(total, start + visibleCount);
    } else {
      start = Math.max(0, Math.min(total - visibleCount, index - Math.floor(visibleCount / 2)));
      end = Math.min(total, start + visibleCount);
    }
  }
  return {
    start,
    end,
    beforeCount: start,
    afterCount: total - end,
  };
}
