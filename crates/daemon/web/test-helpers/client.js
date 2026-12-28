"use strict";

const path = require("node:path");
const { onDocumentClose, withBrowserGlobals } = require("./dom.js");

const buildDir = process.env.EXP_WEB_BUILD;
if (!buildDir) throw new Error("Set EXP_WEB_BUILD to the Vite test output; see test-helpers/MAP.md");
const client = require(path.resolve(buildDir, "client.cjs"));

function createApp(options) {
  const { document, window = document.defaultView } = options;
  const app = withBrowserGlobals(document.defaultView, () => client.createApp({ ...options, window }));
  onDocumentClose(document, app.dispose);
  return app;
}

module.exports = { ...client, createApp };
