export function withDocumentWindow(doc, win, callback) {
  if (!doc && !win) return callback();
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  try {
    if (doc && (typeof globalThis.document === "undefined" || globalThis.document !== doc)) {
      Object.defineProperty(globalThis, "document", {
        value: doc,
        writable: true,
        configurable: true,
      });
    }
    if (win && (typeof globalThis.window === "undefined" || globalThis.window !== win)) {
      Object.defineProperty(globalThis, "window", {
        value: win,
        writable: true,
        configurable: true,
      });
    }
    return callback();
  } finally {
    if (previousDocument) Object.defineProperty(globalThis, "document", previousDocument);
    else delete globalThis.document;
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else delete globalThis.window;
  }
}
