"use strict";

(function attachExpSafeDom(globalScope) {
  const SVG_NAMESPACE = "http:" + "//www.w3.org/2000/svg";
  const ICON_SIZES = { 12: true, 14: true, 16: true, 18: true, 20: true, 24: true };
  const RESOURCE_ATTRIBUTES = new Set([
    "src",
    "poster",
    "action",
    "formaction",
    "cite",
    "background",
    "data",
    "manifest",
    "longdesc",
    "usemap",
    "ping",
    "archive",
    "codebase",
    "classid",
    "profile",
    "icon",
  ]);
  const FORBIDDEN_URL_ATTRIBUTES = new Set(["srcdoc", "srcset"]);
  const CONTROL_OR_BACKSLASH = /[\u0000-\u001F\u007F\\]/;
  const ENCODED_PATH_TRICK = /%(?:2e|2f|5c)/i;

  function createSvg(doc, tag, attributes) {
    const node =
      typeof doc.createElementNS === "function"
        ? doc.createElementNS(SVG_NAMESPACE, tag)
        : doc.createElement(tag);
    if (attributes) {
      for (const [name, value] of Object.entries(attributes)) {
        if (value === null || value === undefined || value === false) continue;
        node.setAttribute(name, value === true ? "" : String(value));
      }
    }
    return node;
  }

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

  function setAttributes(node, attributes) {
    if (!attributes) return;
    for (const [name, value] of Object.entries(attributes)) {
      if (value === null || value === undefined || value === false) continue;
      const lower = name.toLowerCase();
      if (lower === "children") continue;
      if (lower === "style") {
        throw new Error("inline styles are forbidden under the strict CSP");
      }
      if (lower.startsWith("on") && lower !== "on") {
        throw new Error("inline event handler attributes are forbidden: " + name);
      }
      if (FORBIDDEN_URL_ATTRIBUTES.has(lower)) {
        throw new Error("forbidden URL-bearing attribute: " + name);
      }
      if (lower === "href" || lower === "xlink:href") {
        const safe = safeHref(value);
        if (safe === null) throw new Error("unsafe URL value for " + name);
        node.setAttribute(name, safe);
        continue;
      }
      if (RESOURCE_ATTRIBUTES.has(lower)) {
        const safe = safeLocalPath(value);
        if (safe === null) throw new Error("unsafe resource URL value for " + name);
        node.setAttribute(name, safe);
        continue;
      }
      if (lower === "on") {
        if (!value || typeof value !== "object") {
          throw new Error("event handlers must be provided as an explicit event map");
        }
        for (const [eventName, listener] of Object.entries(value)) {
          if (typeof listener !== "function") {
            throw new Error("event listener for " + eventName + " must be a function");
          }
          if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(eventName)) {
            throw new Error("invalid event name: " + eventName);
          }
          node.addEventListener(eventName, listener);
        }
        continue;
      }
      if (name === "class") {
        node.className = Array.isArray(value) ? value.filter(Boolean).join(" ") : String(value);
      } else if (name === "text") {
        node.textContent = String(value);
      } else if (name === "disabled") {
        node.disabled = Boolean(value);
        if (value) node.setAttribute("disabled", "");
      } else if (name === "hidden") {
        node.hidden = Boolean(value);
        if (value) node.setAttribute("hidden", "");
      } else if (value === true) {
        node.setAttribute(name, "");
      } else {
        node.setAttribute(name, String(value));
      }
    }
  }

  function appendChildren(node, children) {
    if (children === null || children === undefined || children === false) return;
    if (Array.isArray(children)) {
      for (const child of children) appendChildren(node, child);
      return;
    }
    if (typeof children === "object") {
      node.append(children);
      return;
    }
    node.append(String(children));
  }

  function h(doc, tag, attributes, children) {
    const node = doc.createElement(tag);
    setAttributes(node, attributes);
    appendChildren(node, children !== undefined ? children : attributes && attributes.children);
    return node;
  }

  function link(doc, props) {
    const options = props || {};
    const href = safeHref(options.href);
    if (href === null) {
      return h(doc, "span", { class: "exp-link-blocked", title: "Blocked link target" }, options.text || "");
    }
    const attributes = {
      class: options.className || "exp-link",
      href,
      on: options.onClick ? { click: options.onClick } : undefined,
    };
    if (isExternalHref(href)) {
      attributes.rel = "noopener noreferrer";
      attributes.target = "_blank";
    }
    if (options.ariaLabel) attributes["aria-label"] = options.ariaLabel;
    return h(doc, "a", attributes, options.text || "");
  }

  function icon(doc, name, options) {
    const opts = options || {};
    const requested = Number(opts.size || 16);
    const size = ICON_SIZES[requested] ? requested : 16;
    const viewBox = name === "mark" ? "0 0 24 24" : "0 0 16 16";
    const svg = createSvg(doc, "svg", {
      class: "exp-icon" + (opts.className ? " " + opts.className : ""),
      viewBox,
      width: size,
      height: size,
      "aria-hidden": "true",
      focusable: "false",
    });
    const href = name.startsWith("glyph-") ? "#" + name : "#i-" + name;
    svg.append(createSvg(doc, "use", { href }));
    return svg;
  }

  function stopEvent(event) {
    if (event && typeof event.stopPropagation === "function") event.stopPropagation();
  }

  const api = {
    SVG_NAMESPACE,
    h,
    el: h,
    createSvg,
    safeLocalPath,
    safeHref,
    isExternalHref,
    link,
    icon,
    stopEvent,
  };

  if (globalScope) globalScope.ExpSafeDom = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
