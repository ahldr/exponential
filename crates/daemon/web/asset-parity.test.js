"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const zlib = require("node:zlib");

const policy = require("./pwa-policy.js");

const WEB_DIR = __dirname;
const DAEMON_DIR = path.join(WEB_DIR, "..");

function readDaemonFile(relativePath) {
  return fs.readFileSync(path.join(DAEMON_DIR, relativePath), "utf8");
}

function extractStaticAssets(source) {
  const start = source.indexOf("const STATIC_ASSETS");
  const end = source.indexOf("\n];", start);
  assert.ok(start >= 0 && end > start, "web.rs STATIC_ASSETS not found");
  const block = source.slice(start, end);
  const assets = [];
  for (const match of block.matchAll(/StaticAsset\s*\{([^}]*)\}/g)) {
    const entry = match[1];
    const pathMatch = /\bpath:\s*"([^"]+)"/.exec(entry);
    const bodyMatch = /include_bytes!\("([^"]+)"\)/.exec(entry);
    assert.ok(pathMatch, "STATIC_ASSETS entry missing path");
    assert.ok(bodyMatch, `STATIC_ASSETS entry ${pathMatch[1]} missing include_bytes`);
    const assetPath = pathMatch[1];
    assert.ok(assetPath.startsWith("/"), `${assetPath} is root-relative`);
    assert.equal(
      bodyMatch[1],
      `../web/${assetPath.slice(1)}`,
      `STATIC_ASSETS body path for ${assetPath}`
    );
    const bodyFile = path.resolve(path.join(DAEMON_DIR, "src"), bodyMatch[1]);
    assert.ok(fs.existsSync(bodyFile), `STATIC_ASSETS file missing for ${assetPath}`);
    assets.push(assetPath);
  }
  assert.ok(assets.length > 0, "STATIC_ASSETS should not be empty");
  assert.equal(new Set(assets).size, assets.length, "duplicate STATIC_ASSETS paths");
  return assets;
}

function extractShellAssetPaths(source) {
  const match = /const SHELL_ASSET_PATHS:\s*\[&str;\s*(\d+)\]\s*=\s*\[(.*?)\];/s.exec(source);
  assert.ok(match, "web_perf SHELL_ASSET_PATHS not found");
  const declared = Number(match[1]);
  const paths = [...match[2].matchAll(/"([^"]+)"/g)].map((entry) => entry[1]);
  assert.equal(paths.length, declared, "SHELL_ASSET_PATHS declared length");
  assert.equal(new Set(paths).size, paths.length, "duplicate SHELL_ASSET_PATHS entries");
  return paths;
}

test("served assets, PWA allowlist, shell references and perf probe list stay consistent", () => {
  const webAssets = extractStaticAssets(readDaemonFile("src/web.rs"));

  const pwaAssets = [...policy.STATIC_ASSETS];
  assert.equal(new Set(pwaAssets).size, pwaAssets.length, "duplicate PWA allowlist entries");
  assert.deepEqual(
    [...pwaAssets].sort(),
    ["/", ...webAssets].sort(),
    "pwa-policy allowlist matches web.rs STATIC_ASSETS plus the shell document"
  );
  for (const excluded of ["/sw.js", "/asset-version.json"]) {
    assert.equal(pwaAssets.includes(excluded), false, `${excluded} must not be precached`);
  }

  const perfAssets = extractShellAssetPaths(readDaemonFile("examples/web_perf/main.rs"));
  assert.deepEqual(
    [...perfAssets].sort(),
    ["/", "/sw.js", "/asset-version.json", ...webAssets].sort(),
    "web_perf SHELL_ASSET_PATHS matches served static assets, worker and version endpoints"
  );

  const html = readDaemonFile("web/index.html");
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((match) => match[1]);
  const links = [...html.matchAll(/<link\b[^>]*\bhref="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(scripts).size, scripts.length, "duplicate script tags in index.html");
  assert.equal(new Set(links).size, links.length, "duplicate link references in index.html");
  for (const reference of [...scripts, ...links]) {
    assert.ok(reference.startsWith("/"), `non-root shell reference ${reference}`);
    assert.ok(webAssets.includes(reference), `${reference} is missing from web.rs STATIC_ASSETS`);
    assert.ok(policy.isAllowedStaticPath(reference), `${reference} is missing from the PWA allowlist`);
  }
  assert.deepEqual(
    [...scripts].sort(),
    webAssets.filter((asset) => asset.endsWith(".js")).sort(),
    "index.html loads every bundled script asset exactly once"
  );
  for (const linked of ["/manifest.webmanifest", "/icons/icon.svg", "/favicon.ico", "/app.css"]) {
    assert.ok(links.includes(linked), `index.html missing link ${linked}`);
  }
});

test("bundled fonts remain WOFF2 subsets within the shell payload", () => {
  const fonts = extractStaticAssets(readDaemonFile("src/web.rs")).filter((asset) =>
    asset.endsWith(".woff2")
  );
  assert.equal(fonts.length, 6, "six bundled font weights");
  let rawTotal = 0;
  let gzipTotal = 0;
  for (const asset of fonts) {
    const bytes = fs.readFileSync(path.join(WEB_DIR, asset.slice(1)));
    assert.equal(bytes.subarray(0, 4).toString("latin1"), "wOF2", `${asset} is WOFF2`);
    rawTotal += bytes.length;
    gzipTotal += zlib.gzipSync(bytes).length;
  }
  assert.ok(
    rawTotal <= 150 * 1024,
    `bundled font subsets grew to ${rawTotal} raw bytes; regenerate subsets instead of restoring full fonts`
  );
  assert.ok(
    gzipTotal <= 150 * 1024,
    `bundled font subsets grew to ${gzipTotal} gzip bytes`
  );
});
