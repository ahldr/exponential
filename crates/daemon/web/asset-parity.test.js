"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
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
    assert.ok(pathMatch, "STATIC_ASSETS entry missing path");
    const assetPath = pathMatch[1];
    assert.ok(assetPath.startsWith("/"), `${assetPath} is root-relative`);
    const bodyFile = assetPath === "/app.js"
      ? path.join(process.env.EXP_WEB_BUILD, "app.js")
      : path.join(WEB_DIR, assetPath.slice(1));
    const include = assetPath === "/app.js"
      ? 'include_bytes!(concat!(env!("OUT_DIR"), "/app.js"))'
      : `include_bytes!("../web/${assetPath.slice(1)}")`;
    assert.ok(entry.includes(include), `STATIC_ASSETS body path for ${assetPath}`);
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
    scripts,
    ["/boot.js", "/app.js"],
    "only boot and the bundle belong in the page"
  );
  assert.ok(html.indexOf('<script src="/boot.js"></script>') < html.indexOf('<link rel="stylesheet"'));
  assert.ok(html.includes('<script src="/app.js" defer></script>'));
  const workerImports = [...readDaemonFile("web/sw.js").matchAll(/importScripts\("([^"]+)"\)/g)]
    .map((match) => match[1]);
  assert.deepEqual(workerImports, ["/pwa-policy.js"]);
  assert.deepEqual(
    [...scripts, ...workerImports].sort(),
    webAssets.filter((asset) => asset.endsWith(".js")).sort(),
    "all served JavaScript is a page asset or worker dependency"
  );
  for (const linked of ["/manifest.webmanifest", "/icons/icon.svg", "/favicon.ico", "/app.css"]) {
    assert.ok(links.includes(linked), `index.html missing link ${linked}`);
  }
});

test("the built app is one minified classic script with no module loads or maps", () => {
  const bundle = fs.readFileSync(path.join(process.env.EXP_WEB_BUILD, "app.js"), "utf8");
  assert.doesNotThrow(() => new vm.Script(bundle, { filename: "/app.js" }));
  assert.match(bundle, /^\(function\(\)\{/);
  assert.doesNotMatch(bundle, /\bimport\s*\(|sourceMappingURL|node_modules|jsdom/);
  assert.doesNotMatch(bundle, /https?:\/\//);
});

const WOFF2_TAGS = [
  "cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm",
  "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern",
  "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC",
  "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar",
  "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar", "gvar", "hsty",
  "just", "lcar", "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat",
  "Gloc", "Feat", "Sill",
];

function readBase128(bytes, offset) {
  let value = 0;
  for (let index = 0; index < 5; index += 1) {
    const byte = bytes[offset];
    offset += 1;
    if (index === 0 && byte === 0x80) throw new Error("invalid WOFF2 base128");
    value = (value << 7) | (byte & 0x7f);
    if ((byte & 0x80) === 0) return [value, offset];
  }
  throw new Error("unterminated WOFF2 base128");
}

function decodeWoff2Tables(bytes) {
  assert.equal(bytes.toString("latin1", 0, 4), "wOF2", "WOFF2 magic");
  const tableCount = bytes.readUInt16BE(12);
  const compressedSize = bytes.readUInt32BE(20);
  let offset = 48;
  const directory = [];
  for (let index = 0; index < tableCount; index += 1) {
    const flags = bytes[offset];
    offset += 1;
    const tagIndex = flags & 0x3f;
    const transformVersion = flags >> 6;
    let tag;
    if (tagIndex === 63) {
      tag = bytes.toString("latin1", offset, offset + 4);
      offset += 4;
    } else {
      tag = WOFF2_TAGS[tagIndex];
    }
    assert.ok(tag, "known WOFF2 table tag");
    let originalLength;
    [originalLength, offset] = readBase128(bytes, offset);
    const transformed = tag === "glyf" || tag === "loca" ? transformVersion === 0 : transformVersion !== 0;
    let streamLength = originalLength;
    if (transformed) [streamLength, offset] = readBase128(bytes, offset);
    directory.push({ tag, streamLength });
  }
  const stream = zlib.brotliDecompressSync(bytes.subarray(offset, offset + compressedSize));
  const tables = {};
  let cursor = 0;
  for (const entry of directory) {
    tables[entry.tag] = stream.subarray(cursor, cursor + entry.streamLength);
    cursor += entry.streamLength;
  }
  assert.equal(cursor, stream.length, "WOFF2 table stream fully consumed");
  return tables;
}

function readNames(table) {
  const count = table.readUInt16BE(2);
  const stringOffset = table.readUInt16BE(4);
  const names = new Map();
  for (let index = 0; index < count; index += 1) {
    const record = 6 + index * 12;
    const platform = table.readUInt16BE(record);
    const nameId = table.readUInt16BE(record + 6);
    const length = table.readUInt16BE(record + 8);
    const offset = table.readUInt16BE(record + 10);
    const raw = table.subarray(stringOffset + offset, stringOffset + offset + length);
    let value;
    if (platform === 0 || platform === 3) {
      const utf16 = Buffer.from(raw);
      utf16.swap16();
      value = utf16.toString("utf16le");
    } else {
      value = raw.toString("latin1");
    }
    if (!names.has(nameId)) names.set(nameId, new Set());
    names.get(nameId).add(value);
  }
  return names;
}

function readCmap(table) {
  const tableCount = table.readUInt16BE(2);
  const codepoints = new Set();
  const seen = new Set();
  for (let index = 0; index < tableCount; index += 1) {
    const offset = table.readUInt32BE(4 + index * 8 + 4);
    if (seen.has(offset)) continue;
    seen.add(offset);
    const format = table.readUInt16BE(offset);
    if (format === 4) {
      const segmentCount = table.readUInt16BE(offset + 6) / 2;
      const endBase = offset + 14;
      const startBase = endBase + segmentCount * 2 + 2;
      const deltaBase = startBase + segmentCount * 2;
      const rangeBase = deltaBase + segmentCount * 2;
      for (let segment = 0; segment < segmentCount; segment += 1) {
        const start = table.readUInt16BE(startBase + segment * 2);
        const end = table.readUInt16BE(endBase + segment * 2);
        const delta = table.readInt16BE(deltaBase + segment * 2);
        const range = table.readUInt16BE(rangeBase + segment * 2);
        for (let codepoint = start; codepoint <= end && codepoint !== 0xffff; codepoint += 1) {
          let glyph;
          if (range === 0) {
            glyph = (codepoint + delta) & 0xffff;
          } else {
            const glyphAddress = rangeBase + segment * 2 + range + (codepoint - start) * 2;
            glyph = table.readUInt16BE(glyphAddress);
            if (glyph !== 0) glyph = (glyph + delta) & 0xffff;
          }
          if (glyph !== 0) codepoints.add(codepoint);
        }
      }
    } else if (format === 6) {
      const first = table.readUInt16BE(offset + 6);
      const entryCount = table.readUInt16BE(offset + 8);
      for (let entry = 0; entry < entryCount; entry += 1) {
        if (table.readUInt16BE(offset + 10 + entry * 2) !== 0) codepoints.add(first + entry);
      }
    } else if (format === 12) {
      const groupCount = table.readUInt32BE(offset + 12);
      for (let group = 0; group < groupCount; group += 1) {
        const base = offset + 16 + group * 12;
        const start = table.readUInt32BE(base);
        const end = table.readUInt32BE(base + 4);
        const startGlyph = table.readUInt32BE(base + 8);
        for (let codepoint = start; codepoint <= end; codepoint += 1) {
          if (startGlyph + (codepoint - start) !== 0) codepoints.add(codepoint);
        }
      }
    }
  }
  return codepoints;
}

function readLayoutFeatureTags(table, label) {
  const featureListOffset = table.readUInt16BE(6);
  const lookupListOffset = table.readUInt16BE(8);
  const lookupCount = table.readUInt16BE(lookupListOffset);
  const featureCount = table.readUInt16BE(featureListOffset);
  const tags = new Set();
  for (let index = 0; index < featureCount; index += 1) {
    const record = featureListOffset + 2 + index * 6;
    const tag = table.toString("latin1", record, record + 4);
    const featureOffset = featureListOffset + table.readUInt16BE(record + 4);
    const lookupIndexCount = table.readUInt16BE(featureOffset + 2);
    assert.ok(lookupIndexCount > 0, `${label} ${tag} has lookup indices`);
    for (let lookup = 0; lookup < lookupIndexCount; lookup += 1) {
      const lookupIndex = table.readUInt16BE(featureOffset + 4 + lookup * 2);
      assert.ok(lookupIndex < lookupCount, `${label} ${tag} lookup index`);
    }
    tags.add(tag);
  }
  return [...tags].sort();
}

const REQUIRED_FONT_GLYPHS = [
  ...Array.from({ length: 0x7f - 0x20 }, (_, index) => 0x20 + index),
  ...Array.from({ length: 0x100 - 0xa0 }, (_, index) => 0xa0 + index),
  0x0131, 0x0152, 0x0153, 0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d,
  0x2026, 0x2190, 0x2191, 0x2192, 0x2193, 0x221a, 0x2713,
];

const EXPECTED_FONT_FEATURES = {
  Sans: {
    GSUB: [
      "aalt", "ccmp", "dnom", "frac", "liga", "lnum", "locl", "numr", "onum",
      "ordn", "salt", "sinf", "ss01", "ss02", "ss03", "ss04", "ss05", "subs",
      "sups", "zero",
    ],
    GPOS: ["kern", "mark"],
  },
  Mono: {
    GSUB: [
      "aalt", "ccmp", "dnom", "frac", "lnum", "locl", "numr", "onum", "ordn",
      "salt", "sinf", "ss01", "ss02", "ss03", "ss04", "ss05", "ss06", "subs",
      "sups", "zero",
    ],
    GPOS: ["mark"],
  },
};

test("bundled fonts remain WOFF2 subsets with required coverage, features and OFL naming", () => {
  const fonts = extractStaticAssets(readDaemonFile("src/web.rs")).filter((asset) =>
    asset.endsWith(".woff2")
  );
  assert.equal(fonts.length, 6, "six bundled font weights");
  const css = readDaemonFile("web/app.css");
  assert.equal(/IBM Plex/.test(css), false, "app.css uses renamed subset families");
  for (const family of ["Exponential Sans", "Exponential Mono"]) {
    assert.ok(css.includes(`font-family: "${family}";`), `app.css @font-face ${family}`);
  }
  let rawTotal = 0;
  let gzipTotal = 0;
  for (const asset of fonts) {
    const bytes = fs.readFileSync(path.join(WEB_DIR, asset.slice(1)));
    assert.equal(bytes.toString("latin1", 0, 4), "wOF2", `${asset} is WOFF2`);
    rawTotal += bytes.length;
    gzipTotal += zlib.gzipSync(bytes).length;
    const filename = path.basename(asset, ".woff2");
    const match = /^IBMPlex(Sans|Mono)-(Regular|Medium|SemiBold)$/.exec(filename);
    assert.ok(match, `${asset} has expected source filename`);
    const kind = match[1];
    const weight = match[2];
    const family = `Exponential ${kind}`;
    const postscriptFamily = `Exponential${kind}`;
    const tables = decodeWoff2Tables(bytes);
    const names = readNames(tables.name);
    const values = (id) => [...(names.get(id) || [])];
    assert.deepEqual(values(1), [weight === "Regular" ? family : `${family} ${weight}`], `${asset} name ID 1`);
    assert.deepEqual(values(4), [`${family} ${weight}`], `${asset} name ID 4`);
    assert.deepEqual(values(6), [`${postscriptFamily}-${weight}`], `${asset} name ID 6`);
    assert.deepEqual(values(16), [family], `${asset} name ID 16`);
    assert.deepEqual(values(17), [weight], `${asset} name ID 17`);
    assert.deepEqual(values(21), [family], `${asset} name ID 21`);
    assert.deepEqual(values(22), [weight], `${asset} name ID 22`);
    for (const id of [1, 3, 4, 6, 16, 17, 21, 22]) {
      for (const value of values(id)) {
        assert.equal(/Plex/i.test(value), false, `${asset} name ID ${id} avoids Reserved Font Name`);
      }
    }
    assert.ok(values(0).some((value) => /Copyright/.test(value) && /IBM Corp/.test(value)), `${asset} copyright`);
    assert.ok(values(13).some((value) => /SIL Open Font License, Version 1\.1/.test(value)), `${asset} license name`);
    assert.ok(values(14).some((value) => /scripts\.sil\.org\/OFL/.test(value)), `${asset} license URL`);
    const codepoints = readCmap(tables.cmap);
    for (const codepoint of REQUIRED_FONT_GLYPHS) {
      assert.ok(codepoints.has(codepoint), `${asset} missing required U+${codepoint.toString(16).toUpperCase().padStart(4, "0")}`);
    }
    for (const [start, end] of [
      [0x0370, 0x052f],
      [0x2070, 0x209f],
      [0x2150, 0x218f],
      [0x2500, 0x259f],
    ]) {
      for (const codepoint of codepoints) {
        assert.ok(codepoint < start || codepoint > end, `${asset} dropped range U+${start.toString(16)}-U+${end.toString(16)}`);
      }
    }
    assert.deepEqual(
      readLayoutFeatureTags(tables.GSUB, `${asset} GSUB`),
      EXPECTED_FONT_FEATURES[kind].GSUB,
      `${asset} GSUB features`
    );
    assert.deepEqual(
      readLayoutFeatureTags(tables.GPOS, `${asset} GPOS`),
      EXPECTED_FONT_FEATURES[kind].GPOS,
      `${asset} GPOS features`
    );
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
