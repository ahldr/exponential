"use strict";

(function applyDevicePreferences(root, storage, viewport) {
  if (!root) return;
  const key = "exponential.web.preferences";
  let stored = null;
  if (storage) {
    try {
      const raw = storage.getItem(key);
      if (raw) stored = JSON.parse(raw);
    } catch (error) {
      stored = null;
    }
  }
  const preferences = stored && typeof stored === "object" ? stored : {};
  const theme =
    preferences.theme === "light" || preferences.theme === "dark"
      ? preferences.theme
      : viewport && typeof viewport.matches === "function" && viewport.matches("(prefers-color-scheme: light)")
        ? "light"
        : "dark";
  const density =
    preferences.density === "dense" && !(preferences.coarsePointer === true)
      ? "dense"
      : "comfortable";
  root.setAttribute("data-theme", theme);
  root.setAttribute("data-density", density);
  if (preferences.textSize === "13" || preferences.textSize === "16") {
    root.setAttribute("data-text-size", preferences.textSize);
  }
})(typeof document !== "undefined" ? document.documentElement : null, typeof localStorage !== "undefined" ? localStorage : null, typeof matchMedia === "function" ? matchMedia : null);
