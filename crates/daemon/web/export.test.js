"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const exporter = require("./export.js");
const {
  CSV_COLUMNS,
  CSV_MIME,
  MARKDOWN_MIME,
  EXPORT_WARNING,
  ExportError,
  neutralizeFormula,
  formulaRisk,
  capText,
  csvEscape,
  exportFilename,
  serializeCsv,
  serializeMarkdown,
  createExport,
  collectViewNodes,
  selectNodes,
  nodesForDisplayedView,
  downloadTextFile,
} = exporter;

function parseStrictCsv(text, options = {}) {
  let source = text;
  if (options.bom && source.charCodeAt(0) === 0xfeff) source = source.slice(1);
  const rows = [];
  let row = [];
  let cell = "";
  let index = 0;
  let quoting = false;
  let quoted = false;
  let afterQuote = false;
  const finishCell = () => {
    row.push(cell);
    cell = "";
    quoted = false;
    afterQuote = false;
  };
  const finishRow = () => {
    finishCell();
    rows.push(row);
    row = [];
  };
  while (index < source.length) {
    const character = source[index];
    if (quoting) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          cell += '"';
          index += 2;
          continue;
        }
        quoting = false;
        afterQuote = true;
        index += 1;
        continue;
      }
      cell += character;
      index += 1;
      continue;
    }
    if (afterQuote) {
      if (character === ",") {
        finishCell();
        index += 1;
        continue;
      }
      if (character === "\r" && source[index + 1] === "\n") {
        finishRow();
        index += 2;
        continue;
      }
      if (character === "\n") {
        finishRow();
        index += 1;
        continue;
      }
      throw new Error(`unexpected character after closing quote at ${index}`);
    }
    if (character === '"') {
      if (cell !== "" || quoted) throw new Error(`unexpected quote at ${index}`);
      quoting = true;
      quoted = true;
      index += 1;
      continue;
    }
    if (character === ",") {
      finishCell();
      index += 1;
      continue;
    }
    if (character === "\r" && source[index + 1] === "\n") {
      finishRow();
      index += 2;
      continue;
    }
    if (character === "\n") {
      finishRow();
      index += 1;
      continue;
    }
    const code = character.charCodeAt(0);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
      throw new Error(`unquoted control character at ${index}`);
    }
    cell += character;
    index += 1;
  }
  if (quoting) throw new Error("unterminated quoted field");
  if (afterQuote || cell !== "" || row.length > 0) finishRow();
  return rows;
}

function csvObjects(text, options) {
  const rows = parseStrictCsv(text, options);
  assert.ok(rows.length >= 1);
  const header = rows[0];
  assert.deepEqual(header, CSV_COLUMNS);
  return rows.slice(1).map((cells) => {
    assert.equal(cells.length, header.length);
    const object = {};
    header.forEach((name, index) => {
      object[name] = cells[index];
    });
    return object;
  });
}

const FIXTURE = [
  {
    id: "0195a3c0-0000-7000-8000-000000000001",
    exp_key: "WEB-11",
    kind: "task",
    title: "Unicode \u4f60\u597d \ud83d\ude80 \u0645\u0631\u062d\u0628\u0627",
    keyword: "TODO",
    priority: "A",
    tags: ["ops", "caf\u00e9"],
    effort: "1h",
    scheduled: "<2026-12-20 Sun 09:30>",
    deadline: "<2026-12-24 Thu>",
    closed: "[2026-12-21 Mon 12:00]",
    created: "2026-12-01",
    parent_id: "parent-1",
    project_id: "project-1",
    relations: [
      { relationship: "depends_on", target: { id: "task-0" } },
      { type: "related_to", target_id: "task-2" },
    ],
    path: "projects/web.org",
    archived: false,
  },
  {
    id: "task-quote",
    exp_key: "Q-1",
    kind: "task",
    title: 'Comma, "quoted", and\nnewline\r\nwith CRLF',
    keyword: "NEXT",
    priority: null,
    tags: [],
    effort: null,
    scheduled: null,
    deadline: null,
    closed: null,
    created: null,
    parent_id: null,
    project_id: null,
    relations: null,
    path: "TODO.org",
    archived: true,
  },
];

test("CSV serialization has stable columns, CRLF records, BOM option and empty header", () => {
  const empty = serializeCsv([], { includeFilePath: true });
  assert.equal(empty.text, CSV_COLUMNS.join(",") + "\r\n");
  assert.equal(empty.rowCount, 0);
  assert.equal(empty.skipped, 0);
  assert.equal(empty.truncated, false);
  assert.equal(empty.mimeType, CSV_MIME);
  assert.equal(empty.filename, "exponential-view.csv");
  assert.equal(empty.warning, EXPORT_WARNING);
  assert.deepEqual(csvObjects(empty.text), []);

  const bom = serializeCsv([FIXTURE[0]], {
    bom: true,
    viewId: "inbox",
    today: "2026-12-26",
    guardFormulas: false,
  });
  assert.equal(bom.text.charCodeAt(0), 0xfeff);
  assert.equal(bom.mimeType, CSV_MIME);
  assert.equal(bom.filename, "exponential-inbox-2026-12-26.csv");
  assert.equal(bom.rowCount, 1);
  const rows = csvObjects(bom.text, { bom: true });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, FIXTURE[0].title);
});

test("CSV round-trips Unicode, quotes, commas, newlines and metadata with a strict parser", () => {
  const report = serializeCsv(FIXTURE, {
    guardFormulas: false,
    includeFilePath: true,
    viewId: "outline",
  });
  assert.equal(report.rowCount, 2);
  assert.equal(report.skipped, 0);
  assert.equal(report.truncated, false);
  assert.ok(!report.text.includes("\r\r"));
  const rows = csvObjects(report.text);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    id: FIXTURE[0].id,
    key: "WEB-11",
    type: "task",
    title: FIXTURE[0].title,
    state: "TODO",
    priority: "A",
    tags: "ops caf\u00e9",
    effort: "1h",
    scheduled: "<2026-12-20 Sun 09:30>",
    deadline: "<2026-12-24 Thu>",
    closed: "[2026-12-21 Mon 12:00]",
    created: "2026-12-01",
    parent_id: "parent-1",
    project_id: "project-1",
    relations: "depends_on:task-0 related_to:task-2",
    file_path: "projects/web.org",
    archived: "false",
  });
  assert.equal(rows[1].title, FIXTURE[1].title);
  assert.equal(rows[1].state, "NEXT");
  assert.equal(rows[1].tags, "");
  assert.equal(rows[1].archived, "true");
  assert.equal(rows[1].file_path, "TODO.org");
  assert.equal(rows[0].priority, "A");

  const withoutFile = serializeCsv([FIXTURE[0]], {
    guardFormulas: false,
    includeFilePath: false,
  });
  assert.equal(csvObjects(withoutFile.text)[0].file_path, "");
});

test("CSV neutralizes formula prefixes by default for dangerous cell starts", () => {
  const payloads = [
    "=1+1",
    "+SUM(A1:A2)",
    "-2+3",
    "@SUM(1,2)",
    "\t=cmd",
    "\r=cmd",
    "  =HYPERLINK(\"x\")",
    "\n=cmd",
    "\u00a0+cmd",
  ];
  for (const payload of payloads) {
    assert.equal(formulaRisk(payload), true, JSON.stringify(payload));
    assert.equal(neutralizeFormula(payload), "'" + payload, JSON.stringify(payload));
    assert.equal(formulaRisk(neutralizeFormula(payload)), false);
  }
  assert.equal(formulaRisk("safe = 1"), false);
  assert.equal(neutralizeFormula("safe = 1"), "safe = 1");
  assert.equal(neutralizeFormula(""), "");
  assert.equal(neutralizeFormula(null), "");

  const nodes = payloads.map((payload, index) => ({
    id: `id-${index}`,
    kind: "task",
    title: payload,
    keyword: "TODO",
    tags: [payload],
    path: "TODO.org",
  }));
  const guarded = serializeCsv(nodes);
  const rows = csvObjects(guarded.text);
  for (let index = 0; index < payloads.length; index += 1) {
    assert.equal(rows[index].title, "'" + payloads[index]);
    assert.equal(rows[index].tags, "'" + payloads[index]);
    assert.equal(formulaRisk(rows[index].title), false);
    assert.equal(formulaRisk(rows[index].tags), false);
  }
  const raw = serializeCsv(nodes, { guardFormulas: false });
  const rawRows = csvObjects(raw.text);
  for (let index = 0; index < payloads.length; index += 1) {
    assert.equal(rawRows[index].title, payloads[index]);
    assert.equal(rawRows[index].tags, payloads[index]);
  }
});

test("CSV escaping doubles quotes and preserves embedded CRLF and control characters", () => {
  assert.equal(csvEscape("plain"), "plain");
  assert.equal(csvEscape('a"b'), '"a""b"');
  assert.equal(csvEscape("a,b"), '"a,b"');
  assert.equal(csvEscape("a\r\nb"), '"a\r\nb"');
  assert.equal(csvEscape("a\nb"), '"a\nb"');
  assert.equal(csvEscape("a\tb"), '"a\tb"');
  assert.equal(csvEscape("\u0000"), '"\u0000"');
  assert.equal(csvEscape("\u007f"), '"\u007f"');
  assert.equal(csvEscape("\u0085"), '"\u0085"');
  const hostile = "tab\tvalue\u0000nul\u0007bell\r\nline2 \"quotes\", comma";
  const report = serializeCsv([{ id: "x", title: hostile }], { guardFormulas: false });
  const rows = csvObjects(report.text);
  assert.equal(rows[0].title, hostile);

  const controls = ["\t", "\u0000", "\u0001\u0002", "\u007f", "\u0085", "a\tb", "a\u0000b"];
  const controlReport = serializeCsv(
    controls.map((title, index) => ({ id: `c${index}`, title })),
    { guardFormulas: false }
  );
  const parsedControls = csvObjects(controlReport.text).map((row) => row.title);
  assert.deepEqual(parsedControls, controls);
  for (const line of controlReport.text.split("\r\n").slice(1, -1)) {
    assert.ok(line.includes('"'), `control cell was not quoted: ${JSON.stringify(line)}`);
  }
});

test("CSV skips invalid nodes and handles lone surrogates deterministically", () => {
  const report = serializeCsv([
    null,
    "not-an-object",
    { id: "a", title: "bad surrogate \ud800 keep \udc00" },
    [],
  ]);
  assert.equal(report.rowCount, 1);
  assert.equal(report.skipped, 3);
  assert.deepEqual(report.warnings, [
    EXPORT_WARNING,
    "Skipped 3 unsupported node entries.",
  ]);
  const rows = csvObjects(report.text);
  assert.equal(rows[0].title, "bad surrogate \ufffd keep \ufffd");
});

test("CSV caps rows, bytes and cell length without emitting partial rows", () => {
  const nodes = Array.from({ length: 8 }, (_, index) => ({
    id: `id-${index}`,
    title: `Title ${index}`,
    path: "TODO.org",
  }));
  const boundedRows = serializeCsv(nodes, { maxRows: 3 });
  assert.equal(boundedRows.rowCount, 3);
  assert.equal(boundedRows.truncated, true);
  assert.deepEqual(boundedRows.warnings, [
    EXPORT_WARNING,
    "Export was truncated at the configured limit.",
  ]);
  assert.equal(csvObjects(boundedRows.text).length, 3);

  const boundedBytes = serializeCsv(nodes, { maxBytes: 220 });
  assert.equal(boundedBytes.truncated, true);
  assert.ok(boundedBytes.rowCount >= 1 && boundedBytes.rowCount < 8);
  const parsedRows = csvObjects(boundedBytes.text);
  assert.equal(parsedRows.length, boundedBytes.rowCount);
  assert.ok(boundedBytes.byteLength <= 220);

  const boundedCell = serializeCsv([{ id: "a", title: "\ud83d\ude80".repeat(10) }], {
    maxCellChars: 4,
  });
  assert.equal(boundedCell.truncated, true);
  assert.equal(boundedCell.truncatedFields, true);
  const rows = csvObjects(boundedCell.text);
  assert.equal(rows[0].title, "\ud83d\ude80\ud83d\ude80\ud83d\ude80\ud83d\ude80\u2026");

  const emptyRows = serializeCsv(nodes, { maxRows: 0 });
  assert.equal(emptyRows.rowCount, 0);
  assert.equal(emptyRows.truncated, true);
  assert.deepEqual(csvObjects(emptyRows.text), []);
});

test("Markdown export is deterministic, escapes hostile text and neutralizes formulas", () => {
  const node = {
    id: "task-1",
    exp_key: "WEB-11",
    kind: "task",
    title: "[click](javascript:alert(1)) <script>alert(2)</script> **bold** `code` | #",
    keyword: "TODO",
    priority: "A",
    tags: ["ops", "[tag](https://example.invalid)"],
    effort: "2h",
    scheduled: "<2026-12-20 Sun 09:30>",
    deadline: null,
    closed: null,
    parent_id: "parent-1",
    relations: [
      { relationship: "depends_on", target: { id: "task-0" } },
      { type: "related_to", target_id: "task-2" },
    ],
    children: [
      { id: "child-1", title: "<b>child</b>" },
      { id: "child-2", key: "C-2", title: "[x](javascript:y)" },
    ],
    body: "Body with <img src=x> and [link](https://example.invalid) and ``` fence\n=1+1\n",
    path: "private/project.org",
    archived: false,
  };
  const first = serializeMarkdown([node], { viewId: "outline", today: "2026-12-26" });
  const second = serializeMarkdown([node], { viewId: "outline", today: "2026-12-26" });
  assert.equal(first.text, second.text);
  assert.equal(first.format, "markdown");
  assert.equal(first.mimeType, MARKDOWN_MIME);
  assert.equal(first.filename, "exponential-outline-2026-12-26.md");
  assert.equal(first.rowCount, 1);
  assert.equal(first.warning, EXPORT_WARNING);
  assert.ok(!first.text.includes("<script>"));
  assert.ok(!first.text.includes("](javascript:"));
  const headingLine = first.text.split("\n")[0];
  assert.ok(!headingLine.includes("](javascript:"));
  assert.ok(!headingLine.includes("<script>"));
  assert.ok(!first.text.includes("private/project.org"));
  assert.ok(!/[ \t]*\u0000/.test(first.text));
  assert.match(first.text, /^## /);
  assert.ok(first.text.includes("\\[click\\]\\(javascript\\:alert\\(1\\)\\)"));
  assert.ok(first.text.includes("\\<script\\>alert\\(2\\)\\<\/script\\>"));
  assert.ok(first.text.includes("- Key: WEB-11"));
  assert.ok(first.text.includes("- Tags: ops \\[tag\\]\\(https\\:"));
  assert.ok(first.text.includes("### Relations\n- depends\\_on\\:task-0"));
  assert.ok(first.text.includes("### Children"));
  assert.ok(first.text.includes("- \\<b\\>child\\</b\\>"));
  assert.ok(first.text.includes("### Body"));
  assert.ok(first.text.includes("````\nBody with <img src=x>"));
  assert.ok(first.text.includes("\n````\n"));

  const withFile = serializeMarkdown([node], { includeFilePath: true });
  assert.ok(withFile.text.includes("- File: private/project\\.org"));

  const formula = serializeMarkdown(
    [{ id: "f", title: "=1+1", tags: ["+cmd"], relations: ["@rel"] }],
    {}
  );
  assert.ok(formula.text.includes("## '=1+1"));
  assert.ok(formula.text.includes("- Tags: '+cmd"));
  assert.ok(formula.text.includes("- '\\@rel"));
  const unguarded = serializeMarkdown(
    [{ id: "f", title: "=1+1" }],
    { guardFormulas: false }
  );
  assert.ok(unguarded.text.includes("## =1+1"));

  const newlineNode = serializeMarkdown(
    [{ id: "n", title: "line1\nline2\r\nline3\u0000\u0007", body: "body\n" }],
    {}
  );
  assert.ok(newlineNode.text.startsWith("## line1 line2 line3\ufffd\ufffd (n)\n"));
  assert.ok(!newlineNode.text.includes("\u0000"));
  assert.ok(!newlineNode.text.includes("\u0007"));
});

test("Markdown breaks GFM autolink literals from vault text", () => {
  const node = {
    id: "n",
    title: "www.example.com/path https://example.invalid/x mailto:user@example.invalid",
    tags: ["www.tag.example"],
    relations: [{ relationship: "related_to", target: { id: "www.rel.example/x" } }],
    children: [{ id: "c", title: "WWW.Child.example/path" }],
  };
  const report = serializeMarkdown([node], {});
  assert.ok(!report.text.includes("www."));
  assert.ok(report.text.includes("www\\.example\\.com/path"));
  assert.ok(!report.text.includes("https://"));
  assert.ok(!report.text.includes("mailto:"));
  assert.ok(!report.text.includes("user@example.invalid"));
  assert.ok(report.text.includes("WWW\\.Child\\.example/path"));
});

test("Markdown empty, skipped, duplicate and body options behave deterministically", () => {
  const empty = serializeMarkdown([], {});
  assert.equal(empty.text, "");
  assert.equal(empty.rowCount, 0);
  assert.equal(empty.skipped, 0);
  assert.deepEqual(empty.warnings, [EXPORT_WARNING]);

  const skipped = serializeMarkdown([null, 5, { id: "a", title: "A" }], {});
  assert.equal(skipped.skipped, 2);
  assert.deepEqual(skipped.warnings, [
    EXPORT_WARNING,
    "Skipped 2 unsupported node entries.",
  ]);
  assert.equal(skipped.text, "## A (a)\n\n- ID: a\n");

  const duplicates = serializeMarkdown(
    [
      { id: "dup", title: "First" },
      { id: "dup", title: "Second" },
      { id: null, key: null, title: "Unmanaged" },
    ],
    {}
  );
  assert.equal(duplicates.rowCount, 3);
  assert.ok(duplicates.text.indexOf("First") < duplicates.text.indexOf("Second"));
  assert.ok(duplicates.text.includes("## Unmanaged\n"));

  const noBody = serializeMarkdown([{ id: "a", title: "A", body: "hidden body" }], {
    includeBody: false,
  });
  assert.ok(!noBody.text.includes("hidden body"));
  assert.ok(!noBody.text.includes("### Body"));

  const capped = serializeMarkdown([{ id: "a", title: "A", body: "x".repeat(30) }], {
    maxCellChars: 8,
    maxRows: 1,
  });
  assert.equal(capped.truncated, true);
  assert.ok(capped.text.includes("### Body"));
});

test("Markdown caps rows and bytes without partial blocks", () => {
  const nodes = Array.from({ length: 5 }, (_, index) => ({
    id: `id-${index}`,
    title: `Title ${index}`,
  }));
  const byRows = serializeMarkdown(nodes, { maxRows: 2 });
  assert.equal(byRows.rowCount, 2);
  assert.equal(byRows.truncated, true);
  assert.equal((byRows.text.match(/^## /gm) || []).length, 2);
  assert.ok(byRows.text.endsWith("\n"));

  const byBytes = serializeMarkdown(nodes, { maxBytes: 80 });
  assert.equal(byBytes.truncated, true);
  assert.ok(byBytes.rowCount >= 0 && byBytes.rowCount < 5);
  assert.ok(byBytes.byteLength <= 80 || byBytes.rowCount === 0);
  if (byBytes.rowCount === 0) assert.equal(byBytes.text, "");
  else assert.equal((byBytes.text.match(/^## /gm) || []).length, byBytes.rowCount);
});

test("createExport validates formats and exposes warnings/filenames", () => {
  const csv = createExport([{ id: "a", title: "A" }], { format: "CSV", viewId: "board" });
  assert.equal(csv.format, "csv");
  const markdown = createExport([{ id: "a", title: "A" }], {
    format: "markdown",
    viewId: "../sneaky/token secret",
    today: "2026-12-26",
    scope: "selection",
  });
  assert.equal(markdown.format, "markdown");
  assert.equal(markdown.filename, "exponential-sneaky-token-secret-2026-12-26-selected.md");
  assert.ok(!markdown.filename.includes("/"));
  assert.ok(!markdown.filename.includes(".."));
  assert.throws(
    () => createExport([], { format: "pdf" }),
    (error) => error instanceof ExportError && error.code === "unsupported-format"
  );
  assert.equal(exportFilename("csv", { viewId: "../../etc/passwd", today: "bad/date" }), "exponential-etc-passwd.csv");
  assert.equal(exportFilename("markdown", { viewId: "   " }), "exponential-view.md");
  assert.equal(capText("abcdef", 3).text, "abc\u2026");
  assert.equal(capText("abc", 3).truncated, false);
  assert.equal(serializeCsv([], {}).text, CSV_COLUMNS.join(",") + "\r\n");
});

test("view collection preserves displayed grouping/order and selection scope", () => {
  const snapshot = {
    nodes: [
      { id: "a", title: "A" },
      { id: "b", title: "B" },
      { id: "c", title: "C" },
      { id: "d", title: "D" },
    ],
    views: [
      {
        id: "inbox",
        sections: [
          { label: "Pinned", items: [2, 0] },
          { label: "Rest", items: [3, 99, -1, 1, "2"] },
        ],
      },
      { id: "empty", sections: [{ label: null, items: [] }] },
    ],
  };
  assert.deepEqual(
    collectViewNodes(snapshot, "inbox").map((node) => node.id),
    ["c", "a", "d", "b"]
  );
  assert.deepEqual(collectViewNodes(snapshot, "missing"), []);
  assert.deepEqual(
    collectViewNodes(snapshot).map((node) => node.id),
    ["c", "a", "d", "b"]
  );
  assert.deepEqual(collectViewNodes(snapshot, "empty"), []);
  assert.deepEqual(collectViewNodes(null, "inbox"), []);

  const all = nodesForDisplayedView(snapshot, "inbox", []);
  assert.equal(all.scope, "view");
  assert.deepEqual(all.displayed.map((node) => node.id), ["c", "a", "d", "b"]);
  assert.deepEqual(all.nodes.map((node) => node.id), ["c", "a", "d", "b"]);
  const selected = nodesForDisplayedView(snapshot, "inbox", ["b", "a", "missing"]);
  assert.equal(selected.scope, "selection");
  assert.deepEqual(selected.displayed.map((node) => node.id), ["c", "a", "d", "b"]);
  assert.deepEqual(selected.nodes.map((node) => node.id), ["a", "b"]);
  const none = nodesForDisplayedView(snapshot, "inbox", ["missing"]);
  assert.equal(none.scope, "selection");
  assert.deepEqual(none.displayed.map((node) => node.id), ["c", "a", "d", "b"]);
  assert.deepEqual(none.nodes, []);
  assert.deepEqual(
    selectNodes(snapshot.nodes, ["d", "a"], (node) => node.title.toLowerCase()).map((node) => node.id),
    ["a", "d"]
  );
});

test("downloadTextFile creates a blob download, clicks once and revokes the URL", () => {
  const created = [];
  const appended = [];
  const clicked = [];
  const revoked = [];
  const scheduled = [];
  class FakeBlob {
    constructor(parts, options) {
      this.parts = parts;
      this.type = options.type;
      created.push(this);
    }
  }
  const document = {
    body: {
      children: [],
      append(node) {
        appended.push(node);
        this.children.push(node);
      },
    },
    createElement(tag) {
      assert.equal(tag, "a");
      const anchor = {
        href: "",
        download: "",
        rel: "",
        removed: false,
        click() {
          clicked.push(this);
        },
        remove() {
          this.removed = true;
          const index = document.body.children.indexOf(this);
          if (index >= 0) document.body.children.splice(index, 1);
        },
      };
      return anchor;
    },
  };
  const window = {
    Blob: FakeBlob,
    URL: {
      createObjectURL(blob) {
        assert.equal(blob, created[0]);
        return "blob:fixture-1";
      },
      revokeObjectURL(url) {
        revoked.push(url);
      },
    },
    setTimeout(callback) {
      scheduled.push(callback);
      return 1;
    },
  };
  const payload = createExport([{ id: "a", title: "A" }], { format: "csv", viewId: "inbox" });
  const ok = downloadTextFile(payload, { window, document });
  assert.equal(ok, true);
  assert.equal(created.length, 1);
  assert.equal(created[0].type, CSV_MIME);
  assert.deepEqual(created[0].parts, [payload.text]);
  assert.equal(clicked.length, 1);
  assert.equal(clicked[0].href, "blob:fixture-1");
  assert.equal(clicked[0].download, payload.filename);
  assert.equal(clicked[0].rel, "noopener");
  assert.equal(clicked[0].removed, true);
  assert.deepEqual(document.body.children, []);
  assert.equal(revoked.length, 0);
  assert.equal(scheduled.length, 1);
  scheduled[0]();
  assert.deepEqual(revoked, ["blob:fixture-1"]);

  assert.equal(downloadTextFile(payload, {}), false);
  assert.equal(downloadTextFile(null, { window, document }), false);
  const badWindow = { ...window, URL: { createObjectURL() { throw new Error("no blob"); } } };
  assert.equal(downloadTextFile(payload, { window: badWindow, document }), false);
});
