"use strict";

(function attachExpExport(globalScope) {
  const CSV_COLUMNS = Object.freeze([
    "id",
    "key",
    "type",
    "title",
    "state",
    "priority",
    "tags",
    "effort",
    "scheduled",
    "deadline",
    "closed",
    "created",
    "parent_id",
    "project_id",
    "relations",
    "file_path",
    "archived",
  ]);

  const CSV_MIME = "text/csv;charset=utf-8";
  const MARKDOWN_MIME = "text/markdown;charset=utf-8";
  const EXPORT_WARNING =
    "Exports leave the protected vault. Downloaded files are no longer protected by the vault, and exporting does not change vault files.";
  const DEFAULT_LIMITS = Object.freeze({
    maxRows: 10000,
    maxBytes: 4 * 1024 * 1024,
    maxCellChars: 32768,
  });

  class ExportError extends Error {
    constructor(code, message) {
      super(message);
      this.name = "ExportError";
      this.code = code;
    }
  }

  function isNodeObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }

  function normalizeNodes(nodes) {
    const input = Array.isArray(nodes) ? nodes : nodes === null || nodes === undefined ? [] : [nodes];
    const accepted = [];
    let skipped = 0;
    for (const node of input) {
      if (isNodeObject(node)) accepted.push(node);
      else skipped += 1;
    }
    return { nodes: accepted, skipped };
  }

  function wellFormed(text) {
    let output = "";
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = index + 1 < text.length ? text.charCodeAt(index + 1) : 0;
        if (next >= 0xdc00 && next <= 0xdfff) {
          output += text[index] + text[index + 1];
          index += 1;
        } else {
          output += "\uFFFD";
        }
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        output += "\uFFFD";
      } else {
        output += text[index];
      }
    }
    return output;
  }

  function scalarText(value) {
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
      return String(value);
    }
    return "";
  }

  function joinedText(value, joiner) {
    if (Array.isArray(value)) {
      const delimiter = joiner === undefined ? " " : joiner;
      const parts = [];
      for (const entry of value) {
        const text = scalarText(entry);
        if (text.length > 0) parts.push(text);
      }
      return parts.join(delimiter);
    }
    return scalarText(value);
  }

  function relationToken(entry) {
    if (entry === null || entry === undefined) return "";
    if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean") {
      return scalarText(entry);
    }
    if (Array.isArray(entry)) {
      const left = relationToken(entry[0]);
      const right = relationToken(entry[1]);
      if (left && right) return `${left}:${right}`;
      return left || right;
    }
    if (!isNodeObject(entry)) return "";
    const kind = scalarText(
      entry.relationship !== undefined
        ? entry.relationship
        : entry.type !== undefined
          ? entry.type
          : entry.kind !== undefined
            ? entry.kind
            : entry.relation
    );
    const targetValue =
      entry.target_id !== undefined
        ? entry.target_id
        : entry.targetId !== undefined
          ? entry.targetId
          : entry.target !== undefined
            ? entry.target
            : entry.id !== undefined
              ? entry.id
              : entry.to;
    let target = "";
    if (isNodeObject(targetValue)) {
      target = scalarText(
        targetValue.id !== undefined
          ? targetValue.id
          : targetValue.key !== undefined
            ? targetValue.key
            : targetValue.title
      );
    } else {
      target = scalarText(targetValue);
    }
    if (kind && target) return `${kind}:${target}`;
    return kind || target || scalarText(entry.value);
  }

  function relationTokens(value) {
    if (Array.isArray(value)) {
      const tokens = [];
      for (const entry of value) {
        const token = relationToken(entry);
        if (token) tokens.push(token);
      }
      return tokens;
    }
    if (!isNodeObject(value)) {
      const text = scalarText(value);
      return text ? [text] : [];
    }
    const tokens = [];
    if (Array.isArray(value.outgoing) || Array.isArray(value.incoming)) {
      for (const section of [value.outgoing, value.incoming]) {
        if (!Array.isArray(section)) continue;
        for (const entry of section) {
          const token = relationToken(entry);
          if (token) tokens.push(token);
        }
      }
      return tokens;
    }
    for (const key of Object.keys(value).sort()) {
      const item = value[key];
      const entries = Array.isArray(item) ? item : [item];
      for (const entry of entries) {
        const token = relationToken(entry);
        if (!token) continue;
        tokens.push(token.includes(":") ? token : `${key}:${token}`);
      }
    }
    return tokens;
  }

  function relationsText(value) {
    return relationTokens(value).join(" ");
  }

  function nodeField(node, column, options) {
    switch (column) {
      case "id":
        return scalarText(node.id !== undefined ? node.id : node.ID);
      case "key":
        return scalarText(
          node.exp_key !== undefined
            ? node.exp_key
            : node.key !== undefined
              ? node.key
              : node.EXP_KEY
        );
      case "type":
        return scalarText(node.kind !== undefined ? node.kind : node.type);
      case "title":
        return scalarText(node.title);
      case "state":
        return scalarText(
          node.keyword !== undefined
            ? node.keyword
            : node.state !== undefined
              ? node.state
              : node.status
        );
      case "priority":
        return scalarText(node.priority);
      case "tags":
        return joinedText(node.tags !== undefined ? node.tags : node.labels);
      case "effort":
        return scalarText(node.effort);
      case "scheduled":
        return scalarText(node.scheduled);
      case "deadline":
        return scalarText(node.deadline);
      case "closed":
        return scalarText(node.closed);
      case "created":
        return scalarText(node.created !== undefined ? node.created : node.created_at);
      case "parent_id":
        return scalarText(
          node.parent_id !== undefined
            ? node.parent_id
            : node.parentId !== undefined
              ? node.parentId
              : node.parent
        );
      case "project_id":
        return scalarText(node.project_id !== undefined ? node.project_id : node.projectId);
      case "relations":
        return relationsText(node.relations !== undefined ? node.relations : node.links);
      case "file_path":
        return options.includeFilePath
          ? scalarText(
              node.path !== undefined
                ? node.path
                : node.file_path !== undefined
                  ? node.file_path
                  : node.filePath
            )
          : "";
      case "archived":
        if (node.archived === true) return "true";
        if (node.archived === false) return "false";
        return "";
      default:
        return "";
    }
  }

  function positiveLimit(value, fallback, allowZero) {
    if (value === null || value === undefined) return fallback;
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    const integer = Math.floor(number);
    if (integer < 0) return fallback;
    if (integer === 0 && !allowZero) return fallback;
    return integer;
  }

  function resolveOptions(options, defaults) {
    const input = options && typeof options === "object" ? options : {};
    const limits = input.limits && typeof input.limits === "object" ? input.limits : {};
    const fallbackIncludeFile = Boolean(defaults && defaults.includeFilePath);
    return {
      guardFormulas: input.guardFormulas !== false,
      includeFilePath:
        input.includeFilePath !== undefined ? Boolean(input.includeFilePath) : fallbackIncludeFile,
      bom: Boolean(input.bom),
      includeBody: input.includeBody !== false,
      maxRows: positiveLimit(
        input.maxRows !== undefined ? input.maxRows : limits.maxRows,
        DEFAULT_LIMITS.maxRows,
        true
      ),
      maxBytes: positiveLimit(
        input.maxBytes !== undefined ? input.maxBytes : limits.maxBytes,
        DEFAULT_LIMITS.maxBytes,
        true
      ),
      maxCellChars: positiveLimit(
        input.maxCellChars !== undefined ? input.maxCellChars : limits.maxCellChars,
        DEFAULT_LIMITS.maxCellChars,
        false
      ),
    };
  }

  function formulaRisk(value) {
    if (!value) return false;
    return /^\s*[\t\r=+\-@]/u.test(value);
  }

  function neutralizeFormula(value) {
    const text = wellFormed(scalarText(value));
    return formulaRisk(text) ? "'" + text : text;
  }

  function capText(text, maxChars) {
    let count = 0;
    let index = 0;
    for (const character of text) {
      if (count >= maxChars) {
        return { text: text.slice(0, index) + "\u2026", truncated: true };
      }
      count += 1;
      index += character.length;
    }
    return { text, truncated: false };
  }

  function csvEscape(value) {
    if (/["\u0000-\u001F\u007F-\u009F,]/.test(value)) {
      return '"' + value.replace(/"/g, '""') + '"';
    }
    return value;
  }

  function utf8Length(text) {
    let bytes = 0;
    for (const character of text) {
      const code = character.codePointAt(0);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code < 0x10000) bytes += 3;
      else bytes += 4;
    }
    return bytes;
  }

  function sanitizeFilePart(value) {
    const text = wellFormed(scalarText(value))
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[-._]+|[-._]+$/g, "")
      .slice(0, 48);
    return text;
  }

  function exportFilename(format, options) {
    const input = options && typeof options === "object" ? options : {};
    const extension = format === "markdown" ? "md" : "csv";
    const view =
      sanitizeFilePart(input.viewId !== undefined ? input.viewId : "view") || "view";
    const today = /^\d{4}-\d{2}-\d{2}$/.test(String(input.today || "")) ? input.today : "";
    const parts = ["exponential", view];
    if (today) parts.push(today);
    if (input.scope === "selection") parts.push("selected");
    return `${parts.join("-")}.${extension}`;
  }

  function buildWarnings(truncated, skipped) {
    const warnings = [EXPORT_WARNING];
    if (truncated) warnings.push("Export was truncated at the configured limit.");
    if (skipped > 0) warnings.push(`Skipped ${skipped} unsupported node entries.`);
    return warnings;
  }

  function serializeCsv(nodes, options) {
    const opts = resolveOptions(options, { includeFilePath: true });
    const normalized = normalizeNodes(nodes);
    const lines = [];
    let bytes = 0;
    const header = CSV_COLUMNS.join(",") + "\r\n";
    const prefix = opts.bom ? "\uFEFF" : "";
    lines.push(prefix + header);
    bytes += utf8Length(prefix + header);
    let rowCount = 0;
    let truncated = false;
    let truncatedFields = false;
    for (const node of normalized.nodes) {
      if (rowCount >= opts.maxRows) {
        truncated = true;
        break;
      }
      const cells = [];
      for (const column of CSV_COLUMNS) {
        const raw = wellFormed(nodeField(node, column, opts));
        const capped = capText(raw, opts.maxCellChars);
        if (capped.truncated) {
          truncated = true;
          truncatedFields = true;
        }
        const guarded = opts.guardFormulas ? neutralizeFormula(capped.text) : capped.text;
        cells.push(csvEscape(guarded));
      }
      const line = cells.join(",") + "\r\n";
      const lineBytes = utf8Length(line);
      if (bytes + lineBytes > opts.maxBytes) {
        truncated = true;
        break;
      }
      lines.push(line);
      bytes += lineBytes;
      rowCount += 1;
    }
    const text = lines.join("");
    const warnings = buildWarnings(truncated, normalized.skipped);
    return {
      format: "csv",
      text,
      filename: exportFilename("csv", options),
      mimeType: CSV_MIME,
      rowCount,
      skipped: normalized.skipped,
      truncated,
      truncatedFields,
      byteLength: bytes,
      columns: CSV_COLUMNS.slice(),
      warning: EXPORT_WARNING,
      warnings,
    };
  }

  function markdownControlsToText(text) {
    return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "\uFFFD");
  }

  function cleanInline(value, guardFormulas) {
    let text = wellFormed(scalarText(value));
    text = text
      .replace(/\r\n?/g, "\n")
      .replace(/[\n\u2028\u2029]/g, " ")
      .replace(/\t/g, " ");
    text = markdownControlsToText(text);
    if (guardFormulas) text = neutralizeFormula(text);
    return text;
  }

  function escapeMarkdownInline(text) {
    return text.replace(/[\\`*_[\]{}()<>#!|~&$:@^.]/g, "\\$&");
  }

  function markdownValue(value, guardFormulas) {
    return escapeMarkdownInline(cleanInline(value, guardFormulas));
  }

  function codeFenceFor(text) {
    let longest = 0;
    for (const match of text.matchAll(/`+/g)) {
      if (match[0].length > longest) longest = match[0].length;
    }
    return "`".repeat(Math.max(3, longest + 1));
  }

  function markdownBody(value, opts, state) {
    let text = wellFormed(scalarText(value));
    if (!text) return "";
    text = markdownControlsToText(text);
    const capped = capText(text, opts.maxCellChars);
    if (capped.truncated) state.truncated = true;
    text = capped.text;
    const fence = codeFenceFor(text);
    const trailing = text.endsWith("\n") ? "" : "\n";
    return `### Body\n\n${fence}\n${text}${trailing}${fence}`;
  }

  function markdownMetadata(node, opts, state) {
    const fields = [
      ["id", "ID"],
      ["key", "Key"],
      ["type", "Type"],
      ["state", "State"],
      ["priority", "Priority"],
      ["tags", "Tags"],
      ["effort", "Effort"],
      ["scheduled", "Scheduled"],
      ["deadline", "Deadline"],
      ["closed", "Closed"],
      ["created", "Created"],
      ["parent_id", "Parent"],
      ["project_id", "Project"],
      ["file_path", "File"],
      ["archived", "Archived"],
    ];
    const lines = [];
    for (const [column, label] of fields) {
      if (column === "file_path" && !opts.includeFilePath) continue;
      const raw = nodeField(node, column, opts);
      if (!raw) continue;
      const capped = capText(raw, opts.maxCellChars);
      if (capped.truncated) state.truncated = true;
      const escaped = markdownValue(capped.text, opts.guardFormulas);
      if (escaped) lines.push(`- ${label}: ${escaped}`);
    }
    return lines;
  }

  function markdownChildren(node, opts, state) {
    const children = node.children !== undefined ? node.children : node.child_nodes;
    if (!Array.isArray(children) || children.length === 0) return "";
    const lines = ["### Children"];
    for (const child of children) {
      let text = "";
      if (isNodeObject(child)) {
        const title = scalarText(child.title);
        const reference = scalarText(
          child.key !== undefined ? child.key : child.exp_key !== undefined ? child.exp_key : child.id
        );
        if (title && reference) text = `${title} (${reference})`;
        else text = title || reference;
      } else {
        text = scalarText(child);
      }
      if (!text) continue;
      const capped = capText(text, opts.maxCellChars);
      if (capped.truncated) state.truncated = true;
      lines.push(`- ${markdownValue(capped.text, opts.guardFormulas)}`);
    }
    if (lines.length === 1) return "";
    return lines.join("\n");
  }

  function markdownRelations(node, opts, state) {
    const source = node.relations !== undefined ? node.relations : node.links;
    const tokens = relationTokens(source);
    if (tokens.length === 0) return "";
    const lines = ["### Relations"];
    for (const token of tokens) {
      const capped = capText(token, opts.maxCellChars);
      if (capped.truncated) state.truncated = true;
      const escaped = markdownValue(capped.text, opts.guardFormulas);
      if (escaped) lines.push(`- ${escaped}`);
    }
    if (lines.length === 1) return "";
    return lines.join("\n");
  }

  function cappedMarkdownValue(node, column, opts, state) {
    const raw = nodeField(node, column, opts);
    if (!raw) return "";
    const capped = capText(raw, opts.maxCellChars);
    if (capped.truncated) state.truncated = true;
    return markdownValue(capped.text, opts.guardFormulas);
  }

  function markdownBlock(node, opts, state) {
    const title =
      cappedMarkdownValue(node, "title", opts, state) || "(untitled)";
    const key = cappedMarkdownValue(node, "key", opts, state);
    const id = cappedMarkdownValue(node, "id", opts, state);
    const reference = key || id;
    const heading = reference ? `## ${title} (${reference})` : `## ${title}`;
    const sections = [heading];
    const metadata = markdownMetadata(node, opts, state);
    if (metadata.length > 0) sections.push(metadata.join("\n"));
    if (opts.includeBody && node.body !== undefined && node.body !== null) {
      const body = markdownBody(node.body, opts, state);
      if (body) sections.push(body);
    }
    const relations = markdownRelations(node, opts, state);
    if (relations) sections.push(relations);
    const children = markdownChildren(node, opts, state);
    if (children) sections.push(children);
    return sections.join("\n\n");
  }

  function serializeMarkdown(nodes, options) {
    const opts = resolveOptions(options, { includeFilePath: false });
    const normalized = normalizeNodes(nodes);
    const state = { truncated: false };
    const blocks = [];
    let bytes = 0;
    let rowCount = 0;
    for (const node of normalized.nodes) {
      if (rowCount >= opts.maxRows) {
        state.truncated = true;
        break;
      }
      const block = markdownBlock(node, opts, state);
      const separatorBytes = blocks.length > 0 ? 2 : 0;
      const candidateBytes = bytes + separatorBytes + utf8Length(block) + (blocks.length === 0 ? 1 : 0);
      if (candidateBytes > opts.maxBytes) {
        state.truncated = true;
        break;
      }
      blocks.push(block);
      bytes = candidateBytes;
      rowCount += 1;
    }
    const text = blocks.length > 0 ? blocks.join("\n\n") + "\n" : "";
    const warnings = buildWarnings(state.truncated, normalized.skipped);
    return {
      format: "markdown",
      text,
      filename: exportFilename("markdown", options),
      mimeType: MARKDOWN_MIME,
      rowCount,
      skipped: normalized.skipped,
      truncated: state.truncated,
      truncatedFields: state.truncated,
      byteLength: utf8Length(text),
      columns: null,
      warning: EXPORT_WARNING,
      warnings,
    };
  }

  function createExport(nodes, options) {
    const input = options && typeof options === "object" ? options : {};
    const raw = input.format === undefined ? "csv" : String(input.format).trim().toLowerCase();
    if (raw === "csv") return serializeCsv(nodes, input);
    if (raw === "markdown" || raw === "md") return serializeMarkdown(nodes, input);
    throw new ExportError("unsupported-format", "Export format must be csv or markdown.");
  }

  function collectViewNodes(snapshot, viewId) {
    if (!isNodeObject(snapshot) || !Array.isArray(snapshot.nodes)) return [];
    const views = Array.isArray(snapshot.views) ? snapshot.views : [];
    const view = viewId
      ? views.find((entry) => isNodeObject(entry) && entry.id === viewId)
      : views.find(isNodeObject);
    if (!view || !Array.isArray(view.sections)) return [];
    const nodes = [];
    for (const section of view.sections) {
      if (!isNodeObject(section) || !Array.isArray(section.items)) continue;
      for (const index of section.items) {
        if (!Number.isInteger(index) || index < 0 || index >= snapshot.nodes.length) continue;
        const node = snapshot.nodes[index];
        if (isNodeObject(node)) nodes.push(node);
      }
    }
    return nodes;
  }

  function defaultNodeId(node) {
    if (node.id !== undefined && node.id !== null && node.id !== "") return String(node.id);
    if (node.exp_key !== undefined && node.exp_key !== null && node.exp_key !== "") {
      return String(node.exp_key);
    }
    return `${node.path || ""}\u0000${node.byte_start === undefined ? "" : node.byte_start}`;
  }

  function selectNodes(nodes, selectedIds, identify) {
    const list = Array.isArray(nodes) ? nodes : [];
    if (!Array.isArray(selectedIds) || selectedIds.length === 0) return list.slice();
    const wanted = new Set(selectedIds.map((value) => String(value)));
    const idFor = typeof identify === "function" ? identify : defaultNodeId;
    return list.filter((node) => wanted.has(String(idFor(node))));
  }

  function nodesForDisplayedView(snapshot, viewId, selectedIds, identify) {
    const displayed = collectViewNodes(snapshot, viewId);
    if (Array.isArray(selectedIds) && selectedIds.length > 0) {
      return {
        displayed,
        nodes: selectNodes(displayed, selectedIds, identify),
        scope: "selection",
      };
    }
    return { displayed, nodes: displayed, scope: "view" };
  }

  function downloadTextFile(payload, environment) {
    if (!isNodeObject(payload) || typeof payload.text !== "string") return false;
    const env = isNodeObject(environment) ? environment : {};
    const win = env.window;
    const doc = env.document;
    if (!win || !doc || typeof doc.createElement !== "function") return false;
    const BlobCtor = win.Blob || (typeof Blob === "function" ? Blob : null);
    const urlApi = win.URL || (typeof URL === "function" ? URL : null);
    if (typeof BlobCtor !== "function" || !urlApi || typeof urlApi.createObjectURL !== "function") {
      return false;
    }
    let url;
    try {
      url = urlApi.createObjectURL(
        new BlobCtor([payload.text], {
          type: payload.mimeType || "text/plain;charset=utf-8",
        })
      );
    } catch (error) {
      return false;
    }
    const anchor = doc.createElement("a");
    if (!anchor) {
      if (typeof urlApi.revokeObjectURL === "function") urlApi.revokeObjectURL(url);
      return false;
    }
    anchor.href = url;
    anchor.download = wellFormed(scalarText(payload.filename) || "exponential-export.txt");
    anchor.rel = "noopener";
    let appended = false;
    if (doc.body && typeof doc.body.append === "function") {
      doc.body.append(anchor);
      appended = true;
    }
    let clicked = false;
    if (typeof anchor.click === "function") {
      anchor.click();
      clicked = true;
    }
    if (appended) {
      if (typeof anchor.remove === "function") anchor.remove();
      else if (Array.isArray(doc.body.children)) {
        const index = doc.body.children.indexOf(anchor);
        if (index >= 0) doc.body.children.splice(index, 1);
      }
    }
    const revoke = () => {
      if (typeof urlApi.revokeObjectURL === "function") urlApi.revokeObjectURL(url);
    };
    if (typeof win.setTimeout === "function") win.setTimeout(revoke, 0);
    else revoke();
    return clicked;
  }

  const api = Object.freeze({
    CSV_COLUMNS,
    CSV_MIME,
    MARKDOWN_MIME,
    EXPORT_WARNING,
    DEFAULT_LIMITS,
    ExportError,
    neutralizeFormula,
    formulaRisk,
    capText,
    csvEscape,
    utf8Length,
    exportFilename,
    serializeCsv,
    serializeMarkdown,
    createExport,
    collectViewNodes,
    selectNodes,
    nodesForDisplayedView,
    downloadTextFile,
  });

  if (globalScope) globalScope.ExponentialExport = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
