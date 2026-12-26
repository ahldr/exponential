"use strict";

(function attachExpDom(globalScope) {
  const safe =
    typeof module !== "undefined" && module.exports
      ? require("./safe-dom.js")
      : globalScope.ExpSafeDom;
  const signals =
    typeof module !== "undefined" && module.exports
      ? require("./signals.js")
      : globalScope.ExpSignals;
  const controls =
    typeof module !== "undefined" && module.exports
      ? require("./controls.js")
      : globalScope.ExpControls;
  const views =
    typeof module !== "undefined" && module.exports
      ? require("./views.js")
      : globalScope.ExpViews;
  const surfaces =
    typeof module !== "undefined" && module.exports
      ? require("./surfaces.js")
      : globalScope.ExpSurfaces;
  const dates =
    typeof module !== "undefined" && module.exports
      ? require("./dates.js")
      : globalScope.ExpDates;
  const api = Object.assign({}, safe, signals, controls, views, surfaces, dates);
  if (globalScope) globalScope.ExpDom = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
