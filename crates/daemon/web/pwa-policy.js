"use strict";

(function exposePwaPolicy(root, factory) {
  const policy = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = policy;
  } else {
    root.ExponentialPwaPolicy = policy;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function createPwaPolicy() {
  const CACHE_PREFIX = "exponential-shell-";

  const STATIC_ASSETS = Object.freeze([
    "/",
    "/manifest.webmanifest",
    "/boot.js",
    "/pwa-policy.js",
    "/pwa.js",
    "/safe-dom.js",
    "/dates.js",
    "/fields.js",
    "/bulk.js",
    "/signals.js",
    "/controls.js",
    "/views.js",
    "/surfaces.js",
    "/conflicts.js",
    "/workspace.js",
    "/dispatcher.js",
    "/drafts.js",
    "/history.js",
    "/composer.js",
    "/dom.js",
    "/export.js",
    "/commands.js",
    "/keys.js",
    "/palette.js",
    "/help.js",
    "/remap.js",
    "/app.js",
    "/app.css",
    "/favicon.ico",
    "/fonts/IBMPlexSans-Regular.woff2",
    "/fonts/IBMPlexSans-Medium.woff2",
    "/fonts/IBMPlexSans-SemiBold.woff2",
    "/fonts/IBMPlexMono-Regular.woff2",
    "/fonts/IBMPlexMono-Medium.woff2",
    "/fonts/IBMPlexMono-SemiBold.woff2",
    "/fonts/OFL.txt",
    "/fonts/NOTICE.txt",
    "/icons/icon.svg",
    "/icons/icon-192.png",
    "/icons/icon-512.png",
    "/icons/icon-maskable-512.png",
    "/icons/NOTICE.txt",
  ]);

  const SHELL_EXACT = Object.freeze([
    "/triage",
    "/my-work",
    "/inbox",
    "/conflicts",
    "/tasks",
    "/list",
    "/active",
    "/backlog",
    "/board",
    "/outline",
    "/projects",
    "/goals",
    "/areas",
    "/cycles",
    "/roadmap",
    "/calendar",
    "/views",
    "/notes",
    "/archive",
    "/tags",
    "/search",
    "/settings",
    "/help",
  ]);

  const SHELL_PREFIXES = Object.freeze([
    "/tasks/",
    "/keys/",
    "/projects/",
    "/goals/",
    "/areas/",
    "/cycles/",
    "/views/",
    "/notes/",
    "/tags/",
  ]);

  const staticAssetSet = new Set(STATIC_ASSETS);

  function cacheName(version) {
    return `${CACHE_PREFIX}${version}`;
  }

  function isAllowedStaticPath(path) {
    return staticAssetSet.has(path);
  }

  function isShellRoute(path) {
    if (path === "/" || SHELL_EXACT.includes(path)) return true;
    return SHELL_PREFIXES.some((prefix) => {
      const rest = path.slice(prefix.length);
      return path.startsWith(prefix) && rest.length > 0 && !rest.includes("/");
    });
  }

  function isAssetVersion(value) {
    return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
  }

  function classifyRequest(request) {
    if (!request || request.requestOrigin !== request.origin) return "passthrough";
    if (request.method !== "GET") return "passthrough";
    const path = request.path;
    if (path === "/api" || path.startsWith("/api/")) return "api";
    if (path === "/asset-version.json") return "version";
    if (path === "/sw.js") return "worker";
    if (isAllowedStaticPath(path)) return "static";
    if (request.mode === "navigate" && isShellRoute(path)) return "navigation";
    return "passthrough";
  }

  return Object.freeze({
    CACHE_PREFIX,
    STATIC_ASSETS,
    SHELL_EXACT,
    SHELL_PREFIXES,
    cacheName,
    isAllowedStaticPath,
    isShellRoute,
    isAssetVersion,
    classifyRequest,
  });
});
