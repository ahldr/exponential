"use strict";

const fs = require("node:fs");
const path = require("node:path");

const INDEX_HTML_PATH = path.join(__dirname, "..", "index.html");

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const DISABLEABLE_TAGS = new Set([
  "BUTTON",
  "FIELDSET",
  "INPUT",
  "OPTGROUP",
  "OPTION",
  "SELECT",
  "TEXTAREA",
]);

let cachedTemplate = null;

function decodeHtmlEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (full, entity) => {
    switch (entity) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      case "nbsp":
        return "\u00a0";
      default:
        if (entity.startsWith("#x") || entity.startsWith("#X")) {
          const code = Number.parseInt(entity.slice(2), 16);
          return Number.isFinite(code) ? String.fromCodePoint(code) : full;
        }
        if (entity.startsWith("#")) {
          const code = Number.parseInt(entity.slice(1), 10);
          return Number.isFinite(code) ? String.fromCodePoint(code) : full;
        }
        return full;
    }
  });
}

function parseAttributes(raw) {
  const attrs = [];
  const pattern = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = pattern.exec(raw)) !== null) {
    const name = match[1];
    const value =
      match[2] !== undefined
        ? decodeHtmlEntities(match[2])
        : match[3] !== undefined
          ? decodeHtmlEntities(match[3])
          : match[4] !== undefined
            ? decodeHtmlEntities(match[4])
            : "";
    attrs.push([name, value]);
  }
  return attrs;
}

function parseHtmlTree(html) {
  const root = { tag: "#document", attrs: [], children: [] };
  const stack = [root];
  const tokenPattern = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/([a-zA-Z][a-zA-Z0-9:-]*)\s*>|<([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?)\s*(\/?)>/gi;
  let lastIndex = 0;
  let match;

  while ((match = tokenPattern.exec(html)) !== null) {
    if (match.index > lastIndex) {
      const text = decodeHtmlEntities(html.slice(lastIndex, match.index));
      if (text.trim().length > 0) {
        stack[stack.length - 1].children.push(text);
      }
    }
    lastIndex = tokenPattern.lastIndex;

    const full = match[0];
    if (full.startsWith("<!--") || /^<!doctype/i.test(full)) continue;

    if (match[1]) {
      const closing = match[1].toLowerCase();
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i].tag === closing) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const tag = match[2].toLowerCase();
    const attrs = parseAttributes(match[3] || "");
    const selfClosing = match[4] === "/" || VOID_TAGS.has(tag);
    const node = { tag, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  return root;
}

function indexHtmlTemplate() {
  if (!cachedTemplate) {
    cachedTemplate = parseHtmlTree(fs.readFileSync(INDEX_HTML_PATH, "utf8"));
  }
  return cachedTemplate;
}

function splitSelectorList(selector) {
  const parts = [];
  let current = "";
  let depth = 0;
  let quote = null;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(" || ch === "[") depth += 1;
    else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function tokenizeComplexSelector(selector) {
  const steps = [];
  let current = "";
  let depth = 0;
  let quote = null;
  let combinator = " ";

  const flush = (nextCombinator) => {
    const token = current.trim();
    if (token) {
      steps.push({ combinator: steps.length === 0 ? null : combinator, compound: token });
      current = "";
    }
    combinator = nextCombinator;
  };

  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(" || ch === "[") {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ")" || ch === "]") {
      depth = Math.max(0, depth - 1);
      current += ch;
      continue;
    }
    if (depth === 0 && ch === ">") {
      flush(">");
      continue;
    }
    if (depth === 0 && /\s/.test(ch)) {
      if (current.trim()) flush(" ");
      continue;
    }
    current += ch;
  }
  if (current.trim()) {
    steps.push({ combinator: steps.length === 0 ? null : combinator, compound: current.trim() });
  }
  return steps;
}

function extractNotClauses(compound) {
  const negations = [];
  let positive = "";
  let i = 0;
  while (i < compound.length) {
    if (compound.startsWith(":not(", i)) {
      let depth = 1;
      let quote = null;
      let j = i + 5;
      while (j < compound.length && depth > 0) {
        const ch = compound[j];
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === "(") {
          depth += 1;
        } else if (ch === ")") {
          depth -= 1;
        }
        j += 1;
      }
      negations.push(compound.slice(i + 5, j - 1).trim());
      i = j;
    } else {
      positive += compound[i];
      i += 1;
    }
  }
  return { positive, negations };
}

function isCaptureOption(options) {
  return options === true || Boolean(options && typeof options === "object" && options.capture);
}

class FakeElement {
  constructor(tagName, ownerDocument = null, id = "") {
    this.tagName = tagName === "#text" ? "#text" : String(tagName).toUpperCase();
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.id = id || "";
    this.className = "";
    this.textContent = "";
    this.value = "";
    this._hidden = false;
    this._disabled = false;
    this.readOnly = false;
    this.type = "";
    this.selected = false;
    this.checked = false;
    this.maxLength = 0;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.selectionDirection = "none";
    this.scrollTop = 0;
    this.scrollLeft = 0;
    this.scrollHeight = 0;
    this.scrollWidth = 0;
    this.clientHeight = 0;
    this.clientWidth = 0;
    this.inert = false;
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();

    const element = this;
    this.classList = {
      add(...classes) {
        const current = element.className ? element.className.split(/\s+/).filter(Boolean) : [];
        for (const name of classes) {
          if (name && !current.includes(name)) current.push(name);
        }
        element.className = current.join(" ");
        if (element.className) element.attributes.set("class", element.className);
      },
      remove(...classes) {
        element.className = element.className
          .split(/\s+/)
          .filter((name) => name && !classes.includes(name))
          .join(" ");
        if (element.className) element.attributes.set("class", element.className);
        else element.attributes.delete("class");
      },
      toggle(name, force) {
        const has = element.classList.contains(name);
        const shouldAdd = force === undefined ? !has : Boolean(force);
        if (shouldAdd) element.classList.add(name);
        else element.classList.remove(name);
        return shouldAdd;
      },
      contains(name) {
        return element.className.split(/\s+/).includes(name);
      },
    };
  }

  get hidden() {
    return Boolean(this._hidden);
  }

  set hidden(value) {
    const next = Boolean(value);
    this._hidden = next;
    if (next) this.attributes.set("hidden", "");
    else this.attributes.delete("hidden");
  }

  get disabled() {
    return Boolean(this._disabled);
  }

  set disabled(value) {
    const next = Boolean(value);
    const becameDisabled = next && !this._disabled;
    this._disabled = next;
    if (next) this.attributes.set("disabled", "");
    else this.attributes.delete("disabled");
    if (
      becameDisabled &&
      this.ownerDocument &&
      this.ownerDocument.activeElement === this
    ) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  set innerHTML(value) {
    throw new Error(`innerHTML is forbidden: ${value}`);
  }

  get innerHTML() {
    throw new Error("innerHTML is forbidden");
  }

  set outerHTML(value) {
    throw new Error(`outerHTML is forbidden: ${value}`);
  }

  insertAdjacentHTML() {
    throw new Error("insertAdjacentHTML is forbidden");
  }

  set style(value) {
    throw new Error(`inline style is forbidden: ${value}`);
  }

  setAttribute(name, value) {
    const key = String(name);
    const text = String(value);
    this.attributes.set(key, text);
    if (key === "id") {
      if (this.ownerDocument && this.id && this.ownerDocument.elements.get(this.id) === this) {
        this.ownerDocument.elements.delete(this.id);
      }
      this.id = text;
      if (this.ownerDocument && this.id) {
        this.ownerDocument.elements.set(this.id, this);
      }
    } else if (key === "class") {
      this.className = text;
    } else if (key === "disabled") {
      this.disabled = true;
    } else if (key === "hidden") {
      this.hidden = true;
    } else if (key === "value") {
      this.value = text;
    } else if (key === "type") {
      this.type = text;
    } else if (key === "selected") {
      this.selected = true;
    } else if (key === "checked") {
      this.checked = true;
    } else if (key === "readonly") {
      this.readOnly = true;
    } else if (key === "maxlength") {
      const parsed = Number.parseInt(text, 10);
      if (Number.isFinite(parsed)) this.maxLength = parsed;
    }
  }

  getAttribute(name) {
    const key = String(name);
    if (key === "disabled") return this._disabled ? (this.attributes.get("disabled") ?? "") : null;
    if (key === "hidden") return this._hidden ? (this.attributes.get("hidden") ?? "") : null;
    return this.attributes.has(key) ? this.attributes.get(key) : null;
  }

  hasAttribute(name) {
    return this.getAttribute(name) !== null;
  }

  removeAttribute(name) {
    const key = String(name);
    this.attributes.delete(key);
    if (key === "id") {
      if (this.ownerDocument && this.id && this.ownerDocument.elements.get(this.id) === this) {
        this.ownerDocument.elements.delete(this.id);
      }
      this.id = "";
    } else if (key === "class") {
      this.className = "";
    } else if (key === "disabled") {
      this.disabled = false;
    } else if (key === "hidden") {
      this.hidden = false;
    } else if (key === "selected") {
      this.selected = false;
    } else if (key === "checked") {
      this.checked = false;
    } else if (key === "readonly") {
      this.readOnly = false;
    }
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node === null || node === undefined || node === false) continue;
      if (typeof node === "string") {
        const text = new FakeElement("#text", this.ownerDocument, "");
        text.textContent = node;
        text.parentNode = this;
        this.children.push(text);
      } else {
        if (node.parentNode) {
          node.parentNode.children = node.parentNode.children.filter((child) => child !== node);
        }
        node.parentNode = this;
        if (!node.ownerDocument && this.ownerDocument) node.ownerDocument = this.ownerDocument;
        this.children.push(node);
        if (this.ownerDocument) this.ownerDocument._indexSubtree(node);
      }
    }
  }

  replaceChildren(...nodes) {
    for (const child of this.children) {
      if (this.ownerDocument) this.ownerDocument._unindexSubtree(child);
      child.parentNode = null;
    }
    this.children = [];
    this.append(...nodes);
  }

  remove() {
    if (this.ownerDocument) this.ownerDocument._unindexSubtree(this);
    if (this.parentNode) {
      this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
    }
    this.parentNode = null;
  }

  addEventListener(type, listener, options) {
    const list = this.listeners.get(type) || [];
    list.push({ listener, capture: isCaptureOption(options) });
    this.listeners.set(type, list);
  }

  removeEventListener(type, listener, options) {
    const capture = isCaptureOption(options);
    const list = this.listeners.get(type) || [];
    this.listeners.set(
      type,
      list.filter((entry) => !(entry.listener === listener && (options === undefined || entry.capture === capture)))
    );
  }

  emit(type, extra = {}) {
    const event = {
      type,
      target: this,
      currentTarget: this,
      key: "",
      shiftKey: false,
      isComposing: false,
      defaultPrevented: false,
      stopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      },
      ...extra,
    };
    for (const entry of (this.listeners.get(type) || []).slice()) {
      entry.listener(event);
    }
    return event;
  }

  dispatchEvent(typeOrEvent, extra = {}) {
    if (typeof typeOrEvent === "string") {
      return this.emit(typeOrEvent, extra);
    }
    const event = {
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      stopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      },
      ...typeOrEvent,
    };
    for (const entry of (this.listeners.get(event.type) || []).slice()) {
      entry.listener(event);
    }
    return event;
  }

  async click(extra = {}) {
    const event = {
      type: "click",
      target: this,
      currentTarget: this,
      button: 0,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      defaultPrevented: false,
      stopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      },
      ...extra,
    };
    if (this._disabled && DISABLEABLE_TAGS.has(this.tagName)) {
      return event;
    }

    const pathNodes = [];
    let cursor = this;
    while (cursor) {
      pathNodes.push(cursor);
      cursor = cursor.parentNode;
    }
    const connected =
      Boolean(this.ownerDocument) &&
      (pathNodes.includes(this.ownerDocument.body) ||
        pathNodes.includes(this.ownerDocument.documentElement));

    if (connected) {
      for (const entry of (this.ownerDocument.listeners.get("click") || []).slice()) {
        if (!entry.capture) continue;
        event.currentTarget = this.ownerDocument;
        await entry.listener(event);
        if (event.stopped) return event;
      }
    }

    for (let i = pathNodes.length - 1; i >= 1; i -= 1) {
      const ancestor = pathNodes[i];
      for (const entry of (ancestor.listeners.get("click") || []).slice()) {
        if (!entry.capture) continue;
        event.currentTarget = ancestor;
        await entry.listener(event);
        if (event.stopped) return event;
      }
    }

    for (const node of pathNodes) {
      for (const entry of (node.listeners.get("click") || []).slice()) {
        if (node !== this && entry.capture) continue;
        event.currentTarget = node;
        await entry.listener(event);
      }
      if (event.stopped) return event;
    }

    if (connected) {
      for (const entry of (this.ownerDocument.listeners.get("click") || []).slice()) {
        if (entry.capture) continue;
        event.currentTarget = this.ownerDocument;
        await entry.listener(event);
        if (event.stopped) return event;
      }
    }
    return event;
  }

  focus() {
    if (this._disabled && DISABLEABLE_TAGS.has(this.tagName)) return;
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }

  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  setSelectionRange(start, end, direction) {
    this.selectionStart = start;
    this.selectionEnd = end;
    if (direction) this.selectionDirection = direction;
  }

  scrollIntoView() {}

  getBoundingClientRect() {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  contains(node) {
    if (node === this) return true;
    for (const child of this.children) {
      if (child && typeof child.contains === "function" && child.contains(node)) return true;
    }
    return false;
  }

  matchesSimple(compound) {
    if (this.tagName === "#text") return false;
    const { positive, negations } = extractNotClauses(compound.trim());

    for (const inner of negations) {
      if (splitSelectorList(inner).some((part) => this.matches(part))) {
        return false;
      }
    }

    if (!positive || positive === "*") return true;

    let remainder = positive;
    const tagMatch = remainder.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
    if (tagMatch) {
      if (this.tagName !== tagMatch[0].toUpperCase()) return false;
      remainder = remainder.slice(tagMatch[0].length);
    }

    const attrPattern = /\[([a-zA-Z0-9_:-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
    for (const match of remainder.matchAll(attrPattern)) {
      const name = match[1];
      const expected = match[2] ?? match[3] ?? match[4];
      const actual = this.getAttribute(name);
      if (actual === null) return false;
      if (expected !== undefined && actual !== expected) return false;
    }
    remainder = remainder.replace(attrPattern, "");

    for (const match of remainder.matchAll(/\.([a-zA-Z0-9_-]+)/g)) {
      if (!this.classList.contains(match[1])) return false;
    }
    for (const match of remainder.matchAll(/#([a-zA-Z0-9_-]+)/g)) {
      if (this.id !== match[1]) return false;
    }
    if (remainder.includes(":disabled") && !this._disabled) return false;
    if (remainder.includes(":enabled") && this._disabled) return false;

    return true;
  }

  matches(selector) {
    if (this.tagName === "#text") return false;
    for (const part of splitSelectorList(selector)) {
      const steps = tokenizeComplexSelector(part);
      if (steps.length === 0) continue;
      if (this._matchesSteps(steps, steps.length - 1)) return true;
    }
    return false;
  }

  _matchesSteps(steps, index) {
    if (!this.matchesSimple(steps[index].compound)) return false;
    if (index === 0) return true;
    const combinator = steps[index].combinator;
    if (combinator === ">") {
      return Boolean(this.parentNode && this.parentNode._matchesSteps(steps, index - 1));
    }
    let parent = this.parentNode;
    while (parent) {
      if (parent._matchesSteps(steps, index - 1)) return true;
      parent = parent.parentNode;
    }
    return false;
  }

  closest(selector) {
    let cursor = this;
    while (cursor && cursor.tagName !== "#text") {
      if (cursor.matches(selector)) return cursor;
      cursor = cursor.parentNode;
    }
    return null;
  }

  allDescendants(found = []) {
    for (const child of this.children) {
      if (child && child.tagName !== "#text") {
        found.push(child);
        child.allDescendants(found);
      }
    }
    return found;
  }

  querySelectorAll(selector) {
    const parts = splitSelectorList(selector);
    if (parts.length === 0) return [];
    const found = [];
    for (const node of this.allDescendants()) {
      if (parts.some((part) => node.matches(part))) {
        found.push(node);
      }
    }
    return found;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

class FakeDocument {
  constructor(template = indexHtmlTemplate()) {
    this.elements = new Map();
    this.listeners = new Map();
    this.activeElement = null;
    this.documentElement = null;
    this.head = null;
    this.body = null;

    const htmlAst = template.children.find((node) => typeof node === "object" && node.tag === "html");
    this.documentElement = this._hydrate(htmlAst);
    this.head = this.documentElement.children.find((child) => child.tagName === "HEAD") || null;
    this.body = this.documentElement.children.find((child) => child.tagName === "BODY") || null;
    if (!this.body) {
      this.body = new FakeElement("body", this);
      this.documentElement.append(this.body);
    }
  }

  _hydrate(astNode) {
    const element = new FakeElement(astNode.tag, this);
    for (const [name, value] of astNode.attrs) {
      element.setAttribute(name, value);
    }
    const hasElementChildren = astNode.children.some((child) => typeof child === "object");
    if (!hasElementChildren && astNode.children.length > 0) {
      element.textContent = astNode.children.join("");
    } else {
      for (const child of astNode.children) {
        if (typeof child === "string") {
          element.append(child);
        } else {
          element.append(this._hydrate(child));
        }
      }
    }
    return element;
  }

  _indexSubtree(node) {
    if (!node || node.tagName === "#text") return;
    if (node.id) this.elements.set(node.id, node);
    for (const child of node.children) {
      this._indexSubtree(child);
    }
  }

  _unindexSubtree(node) {
    if (!node || node.tagName === "#text") return;
    if (node.id && this.elements.get(node.id) === node) {
      this.elements.delete(node.id);
    }
    for (const child of node.children) {
      this._unindexSubtree(child);
    }
  }

  createElement(tagName) {
    return new FakeElement(tagName, this);
  }

  createElementNS(_namespace, tagName) {
    return new FakeElement(tagName, this);
  }

  getElementById(id) {
    return this.elements.get(id) || null;
  }

  byId(id) {
    return this.elements.get(id) || null;
  }

  querySelector(selector) {
    if (/^#[a-zA-Z0-9_-]+$/.test(selector)) {
      return (
        this.elements.get(selector.slice(1)) ||
        (this.documentElement ? this.documentElement.querySelector(selector) : null)
      );
    }
    if (!selector.includes(" ") && !selector.includes(",") && !selector.includes(".") && !selector.includes("[") && !selector.includes(":")) {
      const byDirectId = this.elements.get(selector);
      if (byDirectId) return byDirectId;
    }
    return this.documentElement ? this.documentElement.querySelector(selector) : null;
  }

  querySelectorAll(selector) {
    return this.documentElement ? this.documentElement.querySelectorAll(selector) : [];
  }

  addEventListener(type, listener, options) {
    const list = this.listeners.get(type) || [];
    list.push({ listener, capture: isCaptureOption(options) });
    this.listeners.set(type, list);
  }

  removeEventListener(type, listener, options) {
    const capture = isCaptureOption(options);
    const list = this.listeners.get(type) || [];
    this.listeners.set(
      type,
      list.filter((entry) => !(entry.listener === listener && (options === undefined || entry.capture === capture)))
    );
  }

  emit(type, event) {
    const entries = (this.listeners.get(type) || []).slice();
    const ordered = [
      ...entries.filter((entry) => entry.capture),
      ...entries.filter((entry) => !entry.capture),
    ];
    for (const entry of ordered) {
      entry.listener(event);
      if (event && event.stopped) break;
    }
    return event;
  }
}

function createDocument() {
  return new FakeDocument();
}

function allText(node) {
  if (typeof node === "string") return node;
  if (!node) return "";
  let text = node.textContent || "";
  for (const child of node.children || []) text += allText(child);
  return text;
}

function allElements(node, predicate, found = []) {
  if (node && typeof node === "object") {
    if (node.tagName !== "#text" && predicate(node)) found.push(node);
    for (const child of node.children || []) allElements(child, predicate, found);
  }
  return found;
}

function byClass(node, className) {
  return allElements(
    node,
    (element) => Boolean(element.classList && element.classList.contains(className))
  );
}

function domEvent(target, code, extras = {}) {
  return {
    type: "keydown",
    target,
    code,
    key: extras.key || "",
    keyCode: extras.keyCode || 0,
    ctrlKey: Boolean(extras.ctrlKey),
    metaKey: Boolean(extras.metaKey),
    altKey: Boolean(extras.altKey),
    shiftKey: Boolean(extras.shiftKey),
    isComposing: Boolean(extras.isComposing),
    defaultPrevented: false,
    stopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
    getModifierState: extras.getModifierState,
    ...extras,
  };
}

function createClock() {
  let now = 0;
  let nextTimer = 1;
  const tasks = new Map();
  return {
    setTimeout(callback, milliseconds) {
      const id = nextTimer;
      nextTimer += 1;
      tasks.set(id, { callback, at: now + Math.max(0, Number(milliseconds) || 0) });
      return id;
    },
    clearTimeout(id) {
      tasks.delete(id);
    },
    advance(milliseconds) {
      now += milliseconds;
      const due = Array.from(tasks.entries())
        .filter(([, task]) => task.at <= now)
        .sort((left, right) => left[1].at - right[1].at);
      for (const [id, task] of due) {
        if (!tasks.has(id)) continue;
        tasks.delete(id);
        task.callback();
      }
    },
    pending() {
      return tasks.size;
    },
  };
}

function memoryStorage() {
  const data = new Map();
  return {
    data,
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
  };
}

async function settle(ticks = 16) {
  for (let index = 0; index < ticks; index += 1) {
    await Promise.resolve();
  }
}

module.exports = {
  FakeDocument,
  FakeElement,
  allElements,
  allText,
  byClass,
  createClock,
  createDocument,
  domEvent,
  memoryStorage,
  parseHtmlTree,
  settle,
};
