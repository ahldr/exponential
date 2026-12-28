"use strict";

const runner = require("node:test");
const { closeDocuments } = require("./dom.js");

runner.afterEach(closeDocuments);
module.exports = runner;
