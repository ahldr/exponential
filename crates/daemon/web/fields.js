"use strict";

(function attachExpFields(globalScope) {
  const dates =
    typeof module !== "undefined" && module.exports
      ? require("./dates.js")
      : globalScope.ExpDates;

  const FIELD_LABELS = Object.freeze({
    priority: "Priority",
    tags: "Labels",
    scheduled: "Scheduled",
    deadline: "Deadline",
    effort: "Effort",
    energy: "Energy",
    body: "Description",
    checklist: "Checklist",
  });

  const FIELD_COMMANDS = Object.freeze({
    priority: "node.set_priority",
    tags: "node.set_tags",
    scheduled: "node.set_scheduled",
    deadline: "node.set_deadline",
    effort: "node.set_effort",
    energy: "node.set_energy",
    body: "node.edit_body",
    checklist: "node.toggle_checklist",
  });

  const PRIORITY_CHOICES = Object.freeze([
    { value: "high", label: "High", raw: "A" },
    { value: "medium", label: "Medium", raw: "B" },
    { value: "low", label: "Low", raw: "C" },
  ]);

  const ENERGY_CHOICES = Object.freeze([
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" },
  ]);

  const TAG_PATTERN = (() => {
    try {
      return /^[\p{L}\p{N}_@#%]+$/u;
    } catch (error) {
      return /^[A-Za-z0-9_@#%]+$/;
    }
  })();

  const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
  const MAX_BODY_BYTES = 32 * 1024;
  const MAX_TAG_BYTES = 4096;
  const MAX_EFFORT_BYTES = 16;
  const MAX_TAGS = 64;
  const MAX_TAG_BYTES_EACH = 128;

  function utf8ByteLength(text) {
    const value = String(text === undefined || text === null ? "" : text);
    if (typeof TextEncoder === "function") return new TextEncoder().encode(value).length;
    return encodeURIComponent(value).replace(/%[0-9A-Fa-f]{2}|./g, "x").length;
  }

  function fieldLabel(field) {
    return FIELD_LABELS[field] || String(field || "");
  }

  function commandForField(field) {
    return FIELD_COMMANDS[field] || null;
  }

  function priorityParam(raw) {
    const value = String(raw === undefined || raw === null ? "" : raw).trim().toUpperCase();
    if (value === "A" || value === "HIGH") return "high";
    if (value === "B" || value === "MEDIUM" || value === "NORMAL") return "medium";
    if (value === "C" || value === "LOW") return "low";
    return "";
  }

  function priorityLabel(raw) {
    const param = priorityParam(raw);
    return param ? param.charAt(0).toUpperCase() + param.slice(1) : "No priority";
  }

  function energyParam(raw) {
    const value = String(raw === undefined || raw === null ? "" : raw).trim().toLowerCase();
    return ["low", "medium", "high"].includes(value) ? value : "";
  }

  function energyLabel(raw) {
    const param = energyParam(raw);
    return param ? param.charAt(0).toUpperCase() + param.slice(1) : "";
  }

  function tagsFromInput(input) {
    const raw = String(input === undefined || input === null ? "" : input);
    const parts = raw.split(/[\s,]+/).filter(Boolean);
    const tags = [];
    for (const part of parts) {
      const cleaned = part.replace(/^#+/, "").replace(/^:+|:+$/g, "");
      if (!cleaned) {
        return {
          ok: false,
          error: "Enter tag names separated by commas or spaces.",
        };
      }
      tags.push(cleaned);
    }
    return { ok: true, tags };
  }

  function validateTags(tags) {
    if (!Array.isArray(tags)) return { ok: false, error: "Enter one or more tag names." };
    if (tags.length > MAX_TAGS) {
      return { ok: false, error: `At most ${MAX_TAGS} tags are supported.` };
    }
    const seen = new Set();
    let total = 0;
    for (const tag of tags) {
      const value = String(tag);
      total += utf8ByteLength(value);
      if (!value || utf8ByteLength(value) > MAX_TAG_BYTES_EACH) {
        return { ok: false, error: "Each tag must be 1 to 128 bytes." };
      }
      if (seen.has(value)) {
        return { ok: false, error: `Duplicate tag ${JSON.stringify(value)}.` };
      }
      seen.add(value);
      if (!TAG_PATTERN.test(value)) {
        return {
          ok: false,
          error: `Invalid tag ${JSON.stringify(value)}: use letters, digits or _ @ # %.`,
        };
      }
    }
    if (total > MAX_TAG_BYTES) {
      return { ok: false, error: "Tags exceed the 4096 byte shared command limit." };
    }
    return { ok: true, tags };
  }

  function tagsText(tags) {
    return (Array.isArray(tags) ? tags : []).join(", ");
  }

  function validateEffort(raw) {
    const value = String(raw === undefined || raw === null ? "" : raw).trim();
    if (!value) {
      return {
        ok: false,
        error: "Clearing effort is unsupported by the shared command; enter H:MM.",
      };
    }
    if (!/^\d{1,6}:\d{2}$/.test(value)) {
      return { ok: false, error: "Effort must use H:MM, such as 0:45 or 1:30." };
    }
    const minutes = Number(value.split(":")[1]);
    if (!Number.isFinite(minutes) || minutes >= 60) {
      return { ok: false, error: "Effort minutes must be between 00 and 59." };
    }
    if (utf8ByteLength(value) > MAX_EFFORT_BYTES) {
      return { ok: false, error: "Effort must not exceed 16 bytes." };
    }
    return { ok: true, value };
  }

  function weekdayName(iso) {
    const date = dates.parseIsoDate(iso);
    if (!date) return null;
    return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][date.getUTCDay()];
  }

  function normalizeTimestamp(raw, todayIso) {
    const value = String(raw === undefined || raw === null ? "" : raw).trim();
    if (!value) {
      return {
        ok: false,
        error: "Clearing planning dates is unsupported by the shared command; enter a date.",
      };
    }
    if (CONTROL_CHARACTERS.test(value) || utf8ByteLength(value) > 256) {
      return { ok: false, error: "Planning timestamps must be one line of at most 256 bytes." };
    }
    if (/^[<\[].*[>\]]$/.test(value)) {
      return { ok: true, value };
    }
    const quick = dates.parseDateQuickValue(value, todayIso);
    if (!quick || !quick.ok) {
      return {
        ok: false,
        error: (quick && quick.error) || "Enter YYYY-MM-DD, today, tomorrow, +Nd or a weekday.",
      };
    }
    const day = weekdayName(quick.value);
    if (!day) return { ok: false, error: "Enter a valid calendar date." };
    return { ok: true, value: `<${quick.value} ${day}>` };
  }

  function validateBody(raw) {
    const value = String(raw === undefined || raw === null ? "" : raw);
    if (value.includes("\u0000")) {
      return { ok: false, error: "Description must not contain NUL." };
    }
    if (utf8ByteLength(value) > MAX_BODY_BYTES) {
      return { ok: false, error: "Description exceeds the 32 KiB shared command limit." };
    }
    return { ok: true, value };
  }

  function validateFieldDraft(field, raw, options) {
    const config = options || {};
    switch (field) {
      case "priority": {
        const value = priorityParam(raw);
        if (!value) {
          return {
            ok: false,
            error: "Choose High, Medium or Low; clearing priority is unsupported by the shared command.",
          };
        }
        return { ok: true, value };
      }
      case "energy": {
        const value = energyParam(raw);
        if (!value) {
          return {
            ok: false,
            error: "Choose Low, Medium or High; removing EXP_ENERGY to inherit is unsupported by the shared command.",
          };
        }
        return { ok: true, value };
      }
      case "tags": {
        const parsed = tagsFromInput(raw);
        if (!parsed.ok) return parsed;
        return validateTags(parsed.tags);
      }
      case "scheduled":
      case "deadline":
        return normalizeTimestamp(raw, config.today);
      case "effort":
        return validateEffort(raw);
      case "body":
        return validateBody(raw);
      default:
        return { ok: false, error: `Unsupported field ${JSON.stringify(field)}.` };
    }
  }

  function draftRevisions(revision, path) {
    const map = {};
    if (path && revision) map[String(path)] = String(revision);
    return map;
  }

  const api = {
    FIELD_LABELS,
    FIELD_COMMANDS,
    PRIORITY_CHOICES,
    ENERGY_CHOICES,
    MAX_BODY_BYTES,
    utf8ByteLength,
    fieldLabel,
    commandForField,
    priorityParam,
    priorityLabel,
    energyParam,
    energyLabel,
    tagsFromInput,
    validateTags,
    tagsText,
    validateEffort,
    normalizeTimestamp,
    validateBody,
    validateFieldDraft,
    draftRevisions,
  };
  if (globalScope) globalScope.ExpFields = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
