"use strict";

module.exports = (() => {
  const safe = require("./safe-dom.js");
  const signals = require("./signals.js");
  const controls = require("./controls.js");
  const views = require("./views.js");
  const surfaces = require("./surfaces.js");
  const dates = require("./dates.js");
  const api = Object.assign({}, safe, signals, controls, views, surfaces, dates);
  return api;
})();
