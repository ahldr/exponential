"use strict";

(function exposeComposer(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.ExponentialComposer = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function createComposerApi() {
  const DEFAULT_CAPTURE_PATH = "inbox.org";
  const DEFAULT_MANAGED_STATE = "INBOX";
  const PRIORITIES = Object.freeze([
    { value: "", label: "No priority" },
    { value: "high", label: "High" },
    { value: "medium", label: "Medium" },
    { value: "low", label: "Low" },
  ]);
  const PRIORITY_VALUES = Object.freeze(["high", "medium", "low"]);
  const PLACEMENTS = Object.freeze(["end_of_file", "after", "before", "last_child"]);
  const RELATIVE_INTENTS = Object.freeze([
    "sibling-below",
    "sibling-above",
    "subtask",
    "subtask-detail",
  ]);
  const TITLE_TRIM_PATTERN =
    /^[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g;

  function trimTitle(value) {
    return String(value === undefined || value === null ? "" : value).replace(
      TITLE_TRIM_PATTERN,
      ""
    );
  }

  function utf8ByteLength(text) {
    const value = String(text || "");
    if (typeof TextEncoder === "function") return new TextEncoder().encode(value).length;
    return encodeURIComponent(value).replace(/%[0-9A-Fa-f]{2}|./g, "x").length;
  }

  function validateTitle(raw) {
    const title = trimTitle(raw);
    if (!title) return { ok: false, title, error: "Title must not be blank." };
    if (/[\r\n]/.test(title)) {
      return { ok: false, title, error: "Title must stay on one line." };
    }
    if (/[\u0000-\u001f\u007f-\u009f]/.test(title)) {
      return { ok: false, title, error: "Title must not contain control characters." };
    }
    if (utf8ByteLength(title) > 4096) {
      return { ok: false, title, error: "Title must not exceed 4096 bytes." };
    }
    if (title.startsWith("*")) {
      return { ok: false, title, error: "Title must not start with *." };
    }
    if (title.startsWith("[#") || title.split(/[ \t]/)[0] === "COMMENT") {
      return {
        ok: false,
        title,
        error: "Title would be interpreted as Org headline metadata.",
      };
    }
    return { ok: true, title, error: null };
  }

  function uniqueStrings(values) {
    const out = [];
    const seen = new Set();
    for (const value of Array.isArray(values) ? values : []) {
      if (typeof value !== "string" || !value) continue;
      if (seen.has(value)) continue;
      seen.add(value);
      out.push(value);
    }
    return out;
  }

  function hasExplicitWorkflowMetadata(file) {
    if (!file || typeof file !== "object") return false;
    return (
      Object.prototype.hasOwnProperty.call(file, "capture_state") ||
      Object.prototype.hasOwnProperty.call(file, "active_states") ||
      Object.prototype.hasOwnProperty.call(file, "workflow_supported")
    );
  }

  function inferCaptureState(path, nodes, file) {
    if (hasExplicitWorkflowMetadata(file)) {
      return file.capture_state === "INBOX" || file.capture_state === "TODO"
        ? file.capture_state
        : null;
    }
    const pathNodes = (Array.isArray(nodes) ? nodes : []).filter(
      (node) => node && String(node.path || "") === String(path || "")
    );
    const keywords = uniqueStrings(pathNodes.map((node) => node.keyword));
    if (keywords.includes("INBOX")) return "INBOX";
    if (keywords.includes("TODO")) return "TODO";
    if (keywords.length === 0) return "TODO";
    return null;
  }

  function inferActiveStates(path, nodes, file, captureState) {
    if (hasExplicitWorkflowMetadata(file)) {
      if (Array.isArray(file.active_states)) return uniqueStrings(file.active_states);
      return captureState ? [captureState] : [];
    }
    const pathNodes = (Array.isArray(nodes) ? nodes : []).filter(
      (node) => node && String(node.path || "") === String(path || "")
    );
    const active = uniqueStrings(
      pathNodes
        .filter((node) => node.is_terminal !== true && typeof node.keyword === "string")
        .map((node) => node.keyword)
    );
    if (active.length > 0) return active;
    if (captureState) return [captureState];
    return [];
  }

  function inferWorkflowSupported(file, explicit, captureState, activeStates) {
    if (file && typeof file.workflow_supported === "boolean") return file.workflow_supported;
    if (!explicit) return true;
    return captureState !== null || activeStates.length > 0;
  }

  function fileMetadata(file, nodes) {
    const path = file && typeof file.path === "string" ? file.path : String(file || "");
    const explicit = hasExplicitWorkflowMetadata(file);
    const captureState = inferCaptureState(path, nodes, file);
    const activeStates = inferActiveStates(path, nodes, file, captureState);
    return {
      path,
      revision:
        file && file.revision !== undefined && file.revision !== null
          ? String(file.revision)
          : null,
      capture_state: captureState,
      active_states: activeStates,
      workflow_supported: inferWorkflowSupported(
        file,
        explicit,
        captureState,
        activeStates
      ),
    };
  }

  function fileEntriesFromSnapshot(snapshot) {
    const files = snapshot && Array.isArray(snapshot.files) ? snapshot.files : [];
    const nodes = snapshot && Array.isArray(snapshot.nodes) ? snapshot.nodes : [];
    const seen = new Set();
    const entries = [];
    for (const file of files) {
      if (!file || typeof file.path !== "string" || !file.path) continue;
      if (seen.has(file.path)) continue;
      seen.add(file.path);
      entries.push(fileMetadata(file, nodes));
    }
    return entries.sort((left, right) => left.path.localeCompare(right.path));
  }

  function captureKeyword(file) {
    return file && (file.capture_state === "INBOX" || file.capture_state === "TODO")
      ? file.capture_state
      : null;
  }

  function managedDefaultState(file) {
    if (!file) return null;
    const active = Array.isArray(file.active_states) ? file.active_states : [];
    const preferred = captureKeyword(file) || DEFAULT_MANAGED_STATE;
    if (active.length === 0) return captureKeyword(file);
    if (active.includes(preferred)) return preferred;
    if (active.includes(DEFAULT_MANAGED_STATE)) return DEFAULT_MANAGED_STATE;
    if (active.includes("TODO")) return "TODO";
    return active[0];
  }

  function normalizePlacement(value) {
    return PLACEMENTS.includes(value) ? value : null;
  }

  function relativeFromFields(input) {
    const fields = input || {};
    const placement = normalizePlacement(fields.placement);
    if (!placement) return null;
    const anchorState =
      typeof fields.anchor_state === "string" ? fields.anchor_state : "";
    const anchorTerminal = fields.anchor_terminal === "true" || fields.anchor_terminal === "1";
    if (placement === "end_of_file") {
      return {
        intent: RELATIVE_INTENTS.includes(fields.intent) ? fields.intent : null,
        placement,
        anchorId: null,
        anchorTitle: "",
        anchorPath: typeof fields.anchor_path === "string" ? fields.anchor_path : "",
        anchorLevel: 0,
        anchorState,
        anchorTerminal,
      };
    }
    if (typeof fields.anchor_id !== "string" || !fields.anchor_id) return null;
    return {
      intent: RELATIVE_INTENTS.includes(fields.intent) ? fields.intent : null,
      placement,
      anchorId: fields.anchor_id,
      anchorTitle: typeof fields.anchor_title === "string" ? fields.anchor_title : "",
      anchorPath: typeof fields.anchor_path === "string" ? fields.anchor_path : "",
      anchorLevel: Number.isFinite(Number(fields.anchor_level))
        ? Math.max(1, Number(fields.anchor_level))
        : 1,
      anchorState,
      anchorTerminal,
    };
  }

  function relativeDefaultState(input) {
    const fields = input || {};
    const file = fields.file;
    if (!file) return "";
    const active = Array.isArray(file.active_states) ? file.active_states : [];
    if (fields.placement === "last_child" || fields.intent === "subtask" || fields.intent === "subtask-detail") {
      const subtask = active.find((state) => state !== "INBOX");
      if (subtask) return subtask;
      return managedDefaultState(file) || "";
    }
    const anchorState =
      typeof fields.anchorState === "string" && fields.anchorState
        ? fields.anchorState
        : "";
    if (anchorState && fields.anchorTerminal !== true && active.includes(anchorState)) {
      return anchorState;
    }
    return managedDefaultState(file) || "";
  }

  function placementSummary(input) {
    const fields = input || {};
    const placement = normalizePlacement(fields.placement);
    if (!placement) return "";
    const title =
      typeof fields.anchorTitle === "string" && fields.anchorTitle
        ? `“${fields.anchorTitle}”`
        : "the selected item";
    switch (placement) {
      case "after":
        return `Position: sibling below ${title}`;
      case "before":
        return `Position: sibling above ${title}`;
      case "last_child":
        return `Position: sub-task under ${title}`;
      case "end_of_file":
        return "Position: end of file (top level)";
      default:
        return "";
    }
  }

  function isManaged(input) {
    const fields = input || {};
    return Boolean(
      normalizePlacement(fields.placement) ||
        (typeof fields.stateValue === "string" && fields.stateValue.trim()) ||
        (typeof fields.priority === "string" && fields.priority.trim())
    );
  }

  function modeFor(input) {
    return isManaged(input) ? "managed" : "capture";
  }

  function resolveState(input) {
    const fields = input || {};
    if (!isManaged(fields)) return null;
    if (typeof fields.stateValue === "string" && fields.stateValue.trim()) {
      return fields.stateValue;
    }
    if (normalizePlacement(fields.placement)) {
      return relativeDefaultState(fields) || null;
    }
    return managedDefaultState(fields.file);
  }

  function resultingKeyword(input) {
    const fields = input || {};
    if (isManaged(fields)) {
      return resolveState(fields);
    }
    return captureKeyword(fields.file);
  }

  function destinationSummary(input) {
    const fields = input || {};
    const mode = modeFor(fields);
    const destination = fields.destination ? String(fields.destination) : "";
    const placement = mode === "managed" ? placementSummary(fields) : "";
    const position = placement ? ` · ${placement}` : "";
    if (!destination) {
      return {
        mode,
        keyword: null,
        valid: false,
        error: "Choose an existing Org file for this capture.",
        text: "Choose an existing Org file for this capture.",
      };
    }
    if (!fields.file) {
      return {
        mode,
        keyword: null,
        valid: false,
        error: "Destination is not an existing Org file.",
        text: `Destination: ${destination}${position} · not an existing Org file.`,
      };
    }
    const keyword = resultingKeyword(fields);
    if (mode === "capture") {
      if (!keyword) {
        const unsupported = fields.file.workflow_supported === false;
        return {
          mode,
          keyword: null,
          valid: false,
          error: unsupported
            ? "Destination workflow is unsupported; choose another file."
            : "Destination workflow has no active INBOX or TODO state; choose another file.",
          text: `Destination: ${destination}${position} · ${
            unsupported
              ? "unsupported workflow; choose another file."
              : "workflow does not accept quick capture."
          }`,
        };
      }
      return {
        mode,
        keyword,
        valid: true,
        error: null,
        text: `Destination: ${destination}${position} · Goes to ${keyword}`,
      };
    }
    if (!keyword) {
      const unsupported = fields.file.workflow_supported === false;
      return {
        mode,
        keyword: null,
        valid: false,
        error: unsupported
          ? "Destination workflow is unsupported; choose another file."
          : "Destination workflow has no active states; choose another file.",
        text: `Destination: ${destination}${position} · ${
          unsupported ? "unsupported workflow." : "no active workflow state."
        }`,
      };
    }
    return {
      mode,
      keyword,
      valid: true,
      error: null,
      text: `Managed task · Destination: ${destination}${position} · Goes to ${keyword} · fresh UUIDv7 ID`,
    };
  }

  function validateComposer(input) {
    const fields = input || {};
    const titleResult = validateTitle(fields.title);
    if (!titleResult.ok) {
      return { ok: false, field: "title", error: titleResult.error, title: titleResult.title };
    }
    const summary = destinationSummary(fields);
    if (!summary.valid) {
      return { ok: false, field: "destination", error: summary.error, title: titleResult.title };
    }
    if (summary.mode === "managed") {
      const priority = fields.priority ? String(fields.priority) : "";
      if (priority && !PRIORITY_VALUES.includes(priority)) {
        return {
          ok: false,
          field: "priority",
          error: "Priority must be high, medium or low.",
          title: titleResult.title,
        };
      }
      const active = Array.isArray(fields.file.active_states) ? fields.file.active_states : [];
      if (active.length > 0 && !active.includes(summary.keyword)) {
        return {
          ok: false,
          field: "state",
          error: `State ${summary.keyword} is not declared by ${fields.destination}.`,
          title: titleResult.title,
        };
      }
    }
    return {
      ok: true,
      mode: summary.mode,
      title: titleResult.title,
      keyword: summary.keyword,
      state: summary.mode === "managed" ? summary.keyword : null,
      priority:
        summary.mode === "managed" && fields.priority ? String(fields.priority) : null,
    };
  }

  function captureCommandParams(input) {
    const fields = input || {};
    return {
      path: String(fields.path || ""),
      title: String(fields.title || ""),
      expected_revisions: { [String(fields.path || "")]: String(fields.revision || "") },
    };
  }

  function createCommandParams(input) {
    const fields = input || {};
    const params = {
      path: String(fields.path || ""),
      state: String(fields.state || ""),
      title: String(fields.title || ""),
      expected_revisions: { [String(fields.path || "")]: String(fields.revision || "") },
    };
    if (fields.id) params.id = String(fields.id);
    if (fields.priority) params.priority = String(fields.priority);
    const placement = normalizePlacement(fields.placement);
    if (placement) params.placement = placement;
    if (fields.anchorId) params.anchor_id = String(fields.anchorId);
    return params;
  }

  function formatUuidV7(nowMs, randomBytes) {
    const bytes = new Uint8Array(16);
    const timestamp = Math.max(0, Math.floor(Number(nowMs) || 0));
    for (let index = 5; index >= 0; index -= 1) {
      bytes[index] = Math.floor(timestamp / 256 ** index) % 256;
    }
    const random = randomBytes;
    for (let index = 6; index < 16; index += 1) {
      bytes[index] = random[index] & 0xff;
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x70;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function generateUuidV7(options) {
    const config = options || {};
    const nowMs =
      typeof config.nowMs === "number" && Number.isFinite(config.nowMs)
        ? config.nowMs
        : Date.now();
    const random = new Uint8Array(16);
    if (typeof config.fillRandom === "function") {
      config.fillRandom(random);
    } else {
      for (let index = 0; index < random.length; index += 1) {
        random[index] = Math.floor(Math.random() * 256);
      }
    }
    return formatUuidV7(nowMs, random);
  }

  function formatAge(updatedAt, nowMs) {
    const updated = Number(updatedAt);
    const current = Number(nowMs);
    if (!Number.isFinite(updated) || !Number.isFinite(current)) return "age unknown";
    const elapsed = Math.max(0, current - updated);
    const seconds = Math.floor(elapsed / 1000);
    if (seconds < 60) return "just now";
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
    const days = Math.floor(hours / 24);
    return `${days} day${days === 1 ? "" : "s"} ago`;
  }

  function resumeSummary(draft, nowMs) {
    if (!draft || draft.kind !== "capture") return "";
    const destination =
      draft.fields && typeof draft.fields.destination === "string" && draft.fields.destination
        ? draft.fields.destination
        : DEFAULT_CAPTURE_PATH;
    return `Resume draft · ${destination} · ${formatAge(draft.updated_at, nowMs)}`;
  }

  return Object.freeze({
    DEFAULT_CAPTURE_PATH,
    DEFAULT_MANAGED_STATE,
    PRIORITIES,
    PRIORITY_VALUES,
    PLACEMENTS,
    RELATIVE_INTENTS,
    TITLE_TRIM_PATTERN,
    trimTitle,
    utf8ByteLength,
    validateTitle,
    fileMetadata,
    fileEntriesFromSnapshot,
    captureKeyword,
    managedDefaultState,
    normalizePlacement,
    relativeFromFields,
    relativeDefaultState,
    placementSummary,
    isManaged,
    modeFor,
    resolveState,
    resultingKeyword,
    destinationSummary,
    validateComposer,
    captureCommandParams,
    createCommandParams,
    formatUuidV7,
    generateUuidV7,
    formatAge,
    resumeSummary,
  });
});
