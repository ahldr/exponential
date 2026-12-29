"use strict";

module.exports = (() => {
  const CONTROL_OR_BACKSLASH = /[\u0000-\u001F\u007F\\]/;
  const ENCODED_PATH_TRICK = /%(?:2e|2f|5c)/i;

  function hasTraversal(value) {
    return /(?:^|\/)\.\.(?:\/|$)/.test(value);
  }

  function safeLocalPath(raw) {
    if (typeof raw !== "string") return null;
    const value = raw.trim();
    if (!value || CONTROL_OR_BACKSLASH.test(value) || ENCODED_PATH_TRICK.test(value)) return null;
    if (value.startsWith("//")) return null;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return null;
    if (hasTraversal(value)) return null;
    return value;
  }

  function safeHref(raw) {
    if (typeof raw !== "string") return null;
    const value = raw.trim();
    if (!value || CONTROL_OR_BACKSLASH.test(value) || ENCODED_PATH_TRICK.test(value)) return null;
    if (value.startsWith("//")) return null;
    const scheme = value.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
    if (scheme) {
      const name = scheme[1].toLowerCase();
      if (name === "http" || name === "https") {
        return /^https?:\/\/[^/?#\s]+/i.test(value) ? value : null;
      }
      if (name === "mailto") {
        const recipient = value.slice(7);
        return recipient && !/[\s"'<>]/.test(recipient) ? value : null;
      }
      return null;
    }
    if (hasTraversal(value)) return null;
    return value;
  }

  function isExternalHref(href) {
    const safe = safeHref(href);
    return typeof safe === "string" && /^(https?|mailto):/i.test(safe);
  }

  return Object.freeze({
    safeLocalPath,
    safeHref,
    isExternalHref,
  });
})();
