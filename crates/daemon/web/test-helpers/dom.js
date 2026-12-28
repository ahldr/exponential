"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { setImmediate } = require("node:timers/promises");
const { JSDOM } = require("jsdom");

const ORIGIN = "http://127.0.0.1:4321";
const HTML = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const documents = new Map();

function createDocument(url = "/") {
  const { window } = new JSDOM(HTML, { url: new URL(url, ORIGIN).href, pretendToBeVisual: true });
  documents.set(window.document, []);
  return window.document;
}

function onDocumentClose(document, cleanup) {
  documents.get(document).push(cleanup);
}

function closeDocuments() {
  for (const [document, cleanups] of documents) {
    try {
      for (const cleanup of cleanups.reverse()) cleanup();
    } finally {
      document.defaultView.close();
      documents.delete(document);
    }
  }
}

function withBrowserGlobals(window, callback) {
  const descriptors = new Map();
  try {
    for (const name of ["window", "document", "navigator", "Node", "Element", "HTMLElement", "SVGElement"]) {
      descriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
      Object.defineProperty(globalThis, name, { value: window[name], writable: true, configurable: true });
    }
    return callback();
  } finally {
    for (const [name, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

function configureWindow(document, options = {}) {
  const win = document.defaultView;
  Object.defineProperty(win.navigator, "platform", { value: options.platform || "MacIntel", configurable: true });
  if (options.clipboard) Object.defineProperty(win.navigator, "clipboard", { value: options.clipboard });
  if (options.storage) Object.defineProperty(win, "localStorage", { value: options.storage, configurable: true });
  if (options.storageAccessThrows) Object.defineProperty(win, "localStorage", {
    configurable: true,
    get() { throw new Error("storage access denied"); },
  });
  if (options.innerWidth !== undefined) win.innerWidth = options.innerWidth;
  if (options.innerHeight !== undefined) win.innerHeight = options.innerHeight;
  if (options.matchMedia) win.matchMedia = options.matchMedia;
  else if (options.innerWidth !== undefined) {
    const matchMedia = win.matchMedia.bind(win);
    win.matchMedia = (query) => query === "(max-width: 1023px)"
      ? { matches: win.innerWidth <= 1023 }
      : matchMedia(query);
  }
  if (options.BroadcastChannel) win.BroadcastChannel = options.BroadcastChannel;
  if (options.retryPrefix) {
    let next = 0;
    win.crypto.randomUUID = () => `${options.retryPrefix}-${++next}`;
  }
  return win;
}

function allElements(node, predicate) {
  if (!node) return [];
  return [node, ...node.querySelectorAll("*")].filter(predicate);
}

function allText(node) {
  return node?.textContent ?? "";
}

function byClass(node, className) {
  return allElements(node, (element) => element.classList?.contains(className));
}

function byTag(node, tag) {
  return allElements(node, (element) => element.localName === tag.toLowerCase());
}

function fire(target, type, init = {}) {
  const win = target.ownerDocument?.defaultView || target.defaultView || target;
  const Event = /^(keydown|keyup)$/.test(type) ? win.KeyboardEvent
    : type.startsWith("composition") ? win.CompositionEvent
    : type.startsWith("pointer") ? win.PointerEvent
    : /^(click|mousedown|mouseup|contextmenu)$/.test(type) ? win.MouseEvent
    : type === "input" ? win.InputEvent
    : type === "storage" ? win.StorageEvent
    : type === "popstate" ? win.PopStateEvent
    : win.Event;
  const event = new Event(type, { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function press(target, code, init = {}) {
  return fire(target, "keydown", { code, ...init });
}

async function click(target, modifiers) {
  if (modifiers) fire(target, "click", modifiers);
  else target.click();
  await setImmediate();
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
  ORIGIN,
  allElements,
  allText,
  byClass,
  byTag,
  click,
  closeDocuments,
  configureWindow,
  createClock,
  createDocument,
  fire,
  memoryStorage,
  onDocumentClose,
  press,
  settle,
  withBrowserGlobals,
};
