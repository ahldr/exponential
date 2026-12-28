"use strict";

(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.ExponentialWorkspace = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const BUILTIN_VIEWS = Object.freeze({
    inbox: Object.freeze({
      id: "inbox",
      label: "Triage",
      serverLabel: "Inbox",
      route: "/triage",
      layout: "list",
      query: "kind:task state:INBOX archived:false",
    }),
    backlog: Object.freeze({
      id: "backlog",
      label: "Backlog",
      route: "/backlog",
      layout: "backlog",
      query: "kind:task archived:false",
    }),
    outline: Object.freeze({
      id: "outline",
      label: "Outline",
      route: "/outline",
      layout: "outline",
      query: "archived:false",
    }),
    list: Object.freeze({
      id: "list",
      label: "List",
      route: "/tasks",
      layout: "list",
      query: "kind:task archived:false",
    }),
    board: Object.freeze({
      id: "board",
      label: "Board",
      route: "/board",
      layout: "board",
      query: "kind:task archived:false",
    }),
  });

  const VIEW_TAB_ORDER = Object.freeze(["inbox", "backlog", "outline", "list", "board"]);
  const MY_WORK_TABS = Object.freeze(["focus", "due", "waiting", "triage", "activity"]);
  const SEARCH_SCOPES = Object.freeze([
    { value: "vault", label: "Vault" },
    { value: "task", label: "Tasks" },
    { value: "project", label: "Projects" },
    { value: "goal", label: "Goals" },
    { value: "note", label: "Notes" },
  ]);
  const DISPLAY_PROPERTIES = Object.freeze([
    { key: "id", label: "Key / ID", defaultOn: true },
    { key: "priority", label: "Priority", defaultOn: true },
    { key: "labels", label: "Labels", defaultOn: false },
    { key: "project", label: "Project context", defaultOn: false },
    { key: "deadline", label: "Deadline", defaultOn: true },
    { key: "scheduled", label: "Scheduled", defaultOn: false },
    { key: "energy", label: "Energy", defaultOn: false },
    { key: "source", label: "Source path", defaultOn: false },
  ]);
  const DISABLED_DISPLAY_OPTIONS = Object.freeze([
    {
      key: "effort",
      label: "Effort",
      reason: "Effort is not included in paged node summaries; open task detail to read EFFORT.",
    },
    {
      key: "created",
      label: "Created date",
      reason: "Created dates require explicit timestamps (IDX-9) and are not inferred from mtime or IDs.",
    },
    {
      key: "updated",
      label: "Updated date",
      reason: "Updated dates require explicit timestamps (IDX-9) and are not inferred from mtime or IDs.",
    },
    {
      key: "subgrouping",
      label: "Sub-grouping",
      reason: "Sub-grouping is not available in this read-only workspace yet.",
    },
    {
      key: "nested",
      label: "Nested sub-tasks",
      reason: "Nested sub-task rows are not available in the S1 paged view model yet.",
    },
  ]);
  const DISPLAY_GROUP_OPTIONS = Object.freeze([
    { value: "none", label: "None" },
    { value: "state", label: "State" },
    { value: "priority", label: "Priority" },
    { value: "kind", label: "Kind" },
  ]);
  const DISPLAY_SORT_OPTIONS = Object.freeze([
    { value: "priority", label: "Priority" },
    { value: "deadline", label: "Deadline" },
    { value: "title", label: "Title" },
    { value: "state", label: "State" },
  ]);

  function defaultDisplay() {
    const props = {};
    for (const entry of DISPLAY_PROPERTIES) props[entry.key] = entry.defaultOn;
    return {
      group: null,
      sort: null,
      direction: null,
      props,
      collapsed: [],
      countMode: "count",
    };
  }

  function normalizeDisplay(input) {
    const base = defaultDisplay();
    if (!input || typeof input !== "object") return base;
    if (typeof input.group === "string" && ["none", "kind", "state", "priority"].includes(input.group)) {
      base.group = input.group;
    }
    if (typeof input.sort === "string" && ["title", "state", "priority", "deadline"].includes(input.sort)) {
      base.sort = input.sort;
    }
    if (input.direction === "asc" || input.direction === "desc") base.direction = input.direction;
    if (input.props && typeof input.props === "object") {
      for (const entry of DISPLAY_PROPERTIES) {
        if (typeof input.props[entry.key] === "boolean") base.props[entry.key] = input.props[entry.key];
      }
    }
    if (Array.isArray(input.collapsed)) {
      base.collapsed = input.collapsed.filter((value) => typeof value === "string").slice(0, 200);
    }
    if (input.countMode === "effort") base.countMode = "count";
    return base;
  }

  function groupCollapseKey(label) {
    return `group:${String(label)}`;
  }

  function nodeCollapseKey(node) {
    return `node:${node && node.id ? String(node.id) : nodeKey(node)}`;
  }

  function isCollapsed(display, key) {
    const normalized = normalizeDisplay(display);
    return normalized.collapsed.includes(key);
  }

  function toggleCollapsed(display, key) {
    const normalized = normalizeDisplay(display);
    const next = normalized.collapsed.slice();
    const index = next.indexOf(key);
    if (index >= 0) {
      next.splice(index, 1);
    } else {
      while (next.length >= 200) next.shift();
      next.push(key);
    }
    return { ...normalized, collapsed: next };
  }

  function nodeHierarchy(nodes) {
    const list = (Array.isArray(nodes) ? nodes : []).filter(Boolean);
    const ids = new Map();
    for (const node of list) {
      if (node.id) ids.set(String(node.id), nodeKey(node));
    }
    const stacks = new Map();
    const entries = new Map();
    for (const node of list) {
      const key = nodeKey(node);
      const path = String(node.path || "");
      const level = Number.isFinite(Number(node.level)) ? Number(node.level) : 1;
      const stack = stacks.get(path) || [];
      while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop();
      const derivedParent = stack.length > 0 ? stack[stack.length - 1].key : null;
      const explicitParent =
        node.parent_id && ids.has(String(node.parent_id)) ? ids.get(String(node.parent_id)) : null;
      const parentKey = explicitParent || derivedParent;
      stack.push({ key, level });
      stacks.set(path, stack);
      entries.set(key, {
        key,
        node,
        parentKey: parentKey && parentKey !== key ? parentKey : null,
        children: [],
      });
    }
    for (const entry of entries.values()) {
      if (!entry.parentKey) continue;
      const parent = entries.get(entry.parentKey);
      if (parent) parent.children.push(entry.key);
      else entry.parentKey = null;
    }
    return entries;
  }

  function descendantKeys(hierarchy, key) {
    const result = new Set();
    const queue = [key];
    while (queue.length > 0) {
      const current = queue.shift();
      const entry = hierarchy.get(current);
      if (!entry) continue;
      for (const child of entry.children) {
        if (result.has(child)) continue;
        result.add(child);
        queue.push(child);
      }
    }
    return result;
  }

  function visibleSectionNodes(nodes, display) {
    const normalized = normalizeDisplay(display);
    const collapsed = new Set(normalized.collapsed);
    const hierarchy = nodeHierarchy(nodes);
    const hiddenByCollapsedAncestor = (key) => {
      const seen = new Set();
      let current = hierarchy.get(key);
      while (current && current.parentKey && !seen.has(current.parentKey)) {
        seen.add(current.parentKey);
        const parent = hierarchy.get(current.parentKey);
        if (!parent) break;
        if (collapsed.has(nodeCollapseKey(parent.node))) return true;
        current = parent;
      }
      return false;
    };
    const result = [];
    for (const node of Array.isArray(nodes) ? nodes : []) {
      if (!node) continue;
      const key = nodeKey(node);
      const entry = hierarchy.get(key);
      if (hiddenByCollapsedAncestor(key)) continue;
      result.push({
        node,
        key,
        collapsed: collapsed.has(nodeCollapseKey(node)),
        hasChildren: Boolean(entry && entry.children.length > 0),
        parentKey: entry ? entry.parentKey : null,
        childKeys: entry ? entry.children.slice() : [],
      });
    }
    return result;
  }

  function pruneCollapsed(display, sections) {
    const normalized = normalizeDisplay(display);
    const valid = new Set();
    for (const section of Array.isArray(sections) ? sections : []) {
      const nodes = Array.isArray(section && section.nodes) ? section.nodes : [];
      if (section && section.label !== null && section.label !== undefined && nodes.length > 0) {
        valid.add(groupCollapseKey(section.label));
      }
      for (const node of nodes) valid.add(nodeCollapseKey(node));
    }
    const collapsed = [];
    for (const key of normalized.collapsed) {
      if (valid.has(key) && !collapsed.includes(key)) collapsed.push(key);
    }
    const changed =
      collapsed.length !== normalized.collapsed.length ||
      collapsed.some((key, index) => key !== normalized.collapsed[index]);
    return { display: { ...normalized, collapsed }, changed };
  }

  function displayHasOverrides(display) {
    const normalized = normalizeDisplay(display);
    if (normalized.group !== null || normalized.sort !== null || normalized.direction !== null) return true;
    const defaults = defaultDisplay();
    return DISPLAY_PROPERTIES.some((entry) => normalized.props[entry.key] !== defaults.props[entry.key]);
  }

  function quoteTerm(text) {
    const value = String(text === undefined || text === null ? "" : text);
    return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }

  function quoteFilterValue(value) {
    const text = String(value === undefined || value === null ? "" : value);
    if (/^[^\s"'()]+$/.test(text)) return text;
    return quoteTerm(text);
  }

  function appendFilterToQuery(baseQuery, filterText) {
    const base = String(baseQuery || "").trim();
    const filter = String(filterText === undefined || filterText === null ? "" : filterText).trim();
    if (!filter) return base;
    const looksLikeClauses =
      filter.startsWith("filter:") ||
      filter.startsWith('"') ||
      /(^|\s)[a-z_][a-z0-9_-]*:/i.test(filter) ||
      /\b(OR|AND|NOT)\b/.test(filter);
    const addition = looksLikeClauses ? filter : quoteTerm(filter);
    return base ? `${base} ${addition}` : addition;
  }

  function normalizePath(pathname) {
    const raw = String(pathname || "/");
    if (raw.length > 1) return raw.replace(/\/+$/, "");
    return raw || "/";
  }

  function decodeSegment(raw) {
    try {
      return decodeURIComponent(raw);
    } catch (error) {
      return null;
    }
  }

  function decodeQueryComponent(raw) {
    try {
      return decodeURIComponent(String(raw).replace(/\+/g, " "));
    } catch (error) {
      return null;
    }
  }

  function parseQueryParams(search) {
    const text = String(search || "");
    const withoutPrefix = text.startsWith("?") ? text.slice(1) : text;
    const pairs = [];
    if (withoutPrefix) {
      for (const part of withoutPrefix.split("&")) {
        if (!part) continue;
        const index = part.indexOf("=");
        const key = decodeQueryComponent(index < 0 ? part : part.slice(0, index));
        const value = decodeQueryComponent(index < 0 ? "" : part.slice(index + 1));
        if (key === null || value === null) continue;
        pairs.push([key, value]);
      }
    }
    return {
      get(name) {
        const found = pairs.find(([key]) => key === name);
        return found ? found[1] : null;
      },
      has(name) {
        return pairs.some(([key]) => key === name);
      },
      entries() {
        return pairs[Symbol.iterator]();
      },
      toString() {
        return pairs
          .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
          .join("&");
      },
    };
  }

  function updateUrlQuery(path, updates) {
    const raw = String(path || "/");
    const queryIndex = raw.indexOf("?");
    const pathname = queryIndex < 0 ? raw : raw.slice(0, queryIndex);
    const search = queryIndex < 0 ? "" : raw.slice(queryIndex);
    const locRoute = parseRoute(pathname, search);
    const params = new Map();
    for (const [key, value] of locRoute.params.entries()) params.set(key, value);
    for (const [key, value] of Object.entries(updates || {})) {
      if (value === null || value === undefined || value === "") params.delete(key);
      else params.set(key, String(value));
    }
    const query = Array.from(params.entries())
      .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
      .join("&");
    return query ? `${locRoute.path}?${query}` : locRoute.path;
  }

  function parseRoute(pathname, search) {
    const path = normalizePath(pathname);
    const rawSearch = String(search || "");
    const searchText = rawSearch ? (rawSearch.startsWith("?") ? rawSearch : `?${rawSearch}`) : "";
    const params = parseQueryParams(searchText);
    const url = path + searchText;
    const base = { path, search: searchText, url, params, filter: params.get("filter") || "" };
    const viewRoute = (viewId, name) => ({
      ...base,
      kind: "view",
      name,
      viewId,
      label: viewId === "inbox" && name === "triage" ? "Triage" : BUILTIN_VIEWS[viewId].label,
      layout: BUILTIN_VIEWS[viewId].layout,
      baseQuery: BUILTIN_VIEWS[viewId].query,
    });
    if (path === "/") return { ...base, kind: "root", name: "root" };
    if (path === "/triage") return viewRoute("inbox", "triage");
    if (path === "/tasks" || path === "/list") return viewRoute("list", "list");
    if (path === "/backlog") return viewRoute("backlog", "backlog");
    if (path === "/board") return viewRoute("board", "board");
    if (path === "/outline") return viewRoute("outline", "outline");
    if (path === "/active") {
      return {
        ...base,
        kind: "query",
        name: "active",
        label: "Active",
        layout: "list",
        baseQuery: "kind:task archived:false filter:(state:TODO OR state:SOMEDAY OR state:NEXT OR state:ACTIVE)",
        notice: "Active category membership uses the shared grouped OR query (IDX-8).",
      };
    }
    if (path === "/my-work") {
      const requested = params.get("tab") || "focus";
      const tab = MY_WORK_TABS.includes(requested) ? requested : "focus";
      return { ...base, kind: "my-work", name: "my-work", tab };
    }
    if (path === "/inbox") return { ...base, kind: "inbox", name: "inbox" };
    if (path === "/views") return { ...base, kind: "views", name: "views" };
    if (path.startsWith("/views/")) {
      const rawId = path.slice("/views/".length);
      if (!rawId || rawId.includes("/")) return { ...base, kind: "not-found", name: "not-found" };
      const id = decodeSegment(rawId);
      if (!id) return { ...base, kind: "not-found", name: "not-found" };
      return { ...base, kind: "saved-view", name: "views", viewId: id };
    }
    if (path.startsWith("/tasks/")) {
      const rawId = path.slice("/tasks/".length);
      if (!rawId || rawId.includes("/")) return { ...base, kind: "not-found", name: "not-found" };
      const id = decodeSegment(rawId);
      if (!id) return { ...base, kind: "not-found", name: "not-found" };
      return { ...base, kind: "detail", name: "detail", orgId: id, panel: params.get("panel") === "1" };
    }
    if (path.startsWith("/keys/")) {
      const rawKey = path.slice("/keys/".length);
      if (!rawKey || rawKey.includes("/")) return { ...base, kind: "not-found", name: "not-found" };
      const key = decodeSegment(rawKey);
      if (!key) return { ...base, kind: "not-found", name: "not-found" };
      return { ...base, kind: "key", name: "key", key };
    }
    if (path === "/search") {
      return {
        ...base,
        kind: "search",
        name: "search",
        q: params.get("q") || "",
        scope: params.get("scope") || "vault",
      };
    }
    if (path === "/settings") return { ...base, kind: "settings", name: "settings" };
    if (path === "/help") return { ...base, kind: "help", name: "help" };
    if (path === "/conflicts") return { ...base, kind: "conflicts", name: "conflicts", label: "Conflicts" };
    if (path === "/tags") return { ...base, kind: "placeholder", name: "tags", label: "Tags" };
    if (path.startsWith("/tags/")) {
      const tag = decodeSegment(path.slice("/tags/".length));
      if (!tag) return { ...base, kind: "not-found", name: "not-found" };
      return { ...base, kind: "tag", name: "tag", tag };
    }
    const placeholderNames = {
      "/projects": "Projects",
      "/goals": "Goals",
      "/areas": "Areas",
      "/cycles": "Cycles",
      "/roadmap": "Roadmap",
      "/calendar": "Calendar",
      "/notes": "Notes",
      "/archive": "Archive",
    };
    if (Object.prototype.hasOwnProperty.call(placeholderNames, path)) {
      return { ...base, kind: "placeholder", name: path.slice(1), label: placeholderNames[path] };
    }
    if (path.startsWith("/projects/") || path.startsWith("/goals/") || path.startsWith("/areas/") || path.startsWith("/cycles/") || path.startsWith("/notes/")) {
      return {
        ...base,
        kind: "placeholder",
        name: path.split("/")[1],
        label: placeholderNames[`/${path.split("/")[1]}`] || "View",
      };
    }
    return { ...base, kind: "not-found", name: "not-found" };
  }

  function builtinRoutePath(viewId) {
    const view = BUILTIN_VIEWS[viewId];
    return view ? view.route : "/views";
  }

  function builtinTabs() {
    return VIEW_TAB_ORDER.map((id) => {
      const view = BUILTIN_VIEWS[id];
      return { id: view.id, label: view.label, route: view.route, layout: view.layout };
    });
  }

  function activeTabId(route) {
    if (route.kind === "view") return route.viewId;
    if (route.kind === "my-work" && route.tab === "triage") return "inbox";
    return null;
  }

  function idPath(id) {
    return `/tasks/${encodeURIComponent(String(id))}`;
  }

  function keyPath(key) {
    return `/keys/${encodeURIComponent(String(key))}`;
  }

  function savedViewPath(id) {
    return `/views/${encodeURIComponent(String(id))}`;
  }

  function routeQuerySpec(route, savedViews) {
    if (!route) return null;
    if (route.kind === "view") {
      const view = BUILTIN_VIEWS[route.viewId];
      if (!view) return null;
      return {
        mode: "view",
        viewId: view.id,
        label: route.name === "triage" ? "Triage" : view.label,
        layout: view.layout,
        baseQuery: view.query,
        group: null,
        sort: null,
        direction: null,
        notice:
          view.id === "inbox"
            ? "Built-in Triage queue maps the inbox built-in query (kind:task state:INBOX archived:false) to /triage; notifications live at /inbox."
            : view.id === "backlog"
              ? "Backlog uses the built-in non-archived query grouped by epic; narrowed category layout remains follow-up work."
              : view.id === "board"
                ? "Board columns and ordering come from the shared built-in view evaluator."
                : null,
      };
    }
    if (route.kind === "my-work") {
      if (route.tab === "focus") {
        return {
          mode: "query",
          label: "My Work — Focus",
          layout: "list",
          baseQuery: "kind:task archived:false terminal:false filter:(NOT state:INBOX)",
          group: null,
          sort: "priority",
          direction: "asc",
          derived: "focus",
          notice: "Focus groups are derived for display from the shared non-terminal, non-intake query; dependency blocking is not part of paged summaries.",
        };
      }
      if (route.tab === "due") {
        return {
          mode: "query",
          label: "My Work — Due",
          layout: "list",
          baseQuery: "kind:task archived:false terminal:false filter:(deadline:-36500d OR deadline:today OR deadline:+7d OR scheduled:today OR scheduled:+7d)",
          group: null,
          sort: "deadline",
          direction: "asc",
          derived: "due",
          notice: "Due includes overdue deadlines, deadlines or scheduled dates through the next seven days.",
        };
      }
      if (route.tab === "waiting") {
        return {
          mode: "query",
          label: "My Work — Waiting",
          layout: "list",
          baseQuery: "kind:task archived:false terminal:false state:WAITING",
          group: null,
          sort: "priority",
          direction: "asc",
          notice: "Waiting shows tasks in the WAITING workflow state; blocked prerequisites are shown in node detail relations.",
        };
      }
      if (route.tab === "triage") {
        return {
          mode: "view",
          viewId: "inbox",
          label: "My Work — Triage",
          layout: "list",
          baseQuery: BUILTIN_VIEWS.inbox.query,
          group: null,
          sort: null,
          direction: null,
        };
      }
      return {
        mode: "activity",
        label: "My Work — Activity",
        layout: "list",
        baseQuery: null,
        group: null,
        sort: null,
        direction: null,
      };
    }
    if (route.kind === "query") {
      return {
        mode: "query",
        label: route.label || "Tasks",
        layout: route.layout || "list",
        baseQuery: route.baseQuery,
        group: route.group || null,
        sort: route.sort || null,
        direction: route.direction || null,
        notice: route.notice || null,
      };
    }
    if (route.kind === "tag") {
      return {
        mode: "query",
        label: `Tag #${route.tag}`,
        layout: "list",
        baseQuery: `kind:task archived:false tag:${quoteFilterValue(route.tag)}`,
        group: null,
        sort: null,
        direction: null,
        notice: "Tag membership uses the shared effective-tag query clause.",
      };
    }
    if (route.kind === "saved-view") {
      const items = Array.isArray(savedViews) ? savedViews : [];
      if (route.viewId && Object.prototype.hasOwnProperty.call(BUILTIN_VIEWS, route.viewId)) {
        const view = BUILTIN_VIEWS[route.viewId];
        return {
          mode: "view",
          viewId: view.id,
          label: view.id === "inbox" ? "Triage" : view.label,
          layout: view.layout,
          baseQuery: view.query,
          group: null,
          sort: null,
          direction: null,
          notice: "Built-in views are read-only definitions.",
        };
      }
      const saved = items.find((entry) => entry && entry.id === route.viewId);
      if (!saved) return null;
      return {
        mode: "query",
        label: saved.label,
        layout: saved.layout === "board" ? "board" : "list",
        baseQuery: saved.query,
        group: saved.group || null,
        sort: saved.sort || null,
        direction: saved.direction || null,
        saved,
        notice: "This device only · Not synced to the vault.",
      };
    }
    return null;
  }

  function buildViewQueryParams(spec, options) {
    const settings = options || {};
    const params = {};
    const display = settings.display ? normalizeDisplay(settings.display) : defaultDisplay();
    let useQuery = spec.mode === "query";
    let query = spec.baseQuery;
    if (settings.filter && String(settings.filter).trim()) {
      query = appendFilterToQuery(spec.baseQuery, settings.filter);
      useQuery = true;
    }
    if (settings.limit !== undefined && settings.limit !== null) params.limit = settings.limit;
    if (useQuery) params.query = query;
    else params.view = spec.viewId;
    if (spec.layout === "board") params.layout = "board";
    if (settings.today) params.today = settings.today;
    if (settings.cursor) params.cursor = settings.cursor;
    else if (settings.offset) params.offset = settings.offset;
    if (settings.knownRevision) params.known_revision = settings.knownRevision;
    const group =
      display.group !== null && display.group !== undefined
        ? display.group
        : spec.group || null;
    if (group) params.group = group;
    const sort =
      display.sort !== null && display.sort !== undefined
        ? display.sort
        : spec.sort || null;
    const direction =
      display.direction !== null && display.direction !== undefined
        ? display.direction
        : spec.direction || null;
    if (sort) {
      params.sort = `${direction === "desc" ? "-" : "+"}${sort}`;
    } else if (display.direction !== null && display.direction !== undefined) {
      params.direction = display.direction;
    }
    return params;
  }

  function buildSearchParams(settings) {
    const config = settings || {};
    const params = {
      query: String(config.query || ""),
      scope: config.scope || "vault",
    };
    if (config.limit !== undefined && config.limit !== null) params.limit = config.limit;
    if (config.today) params.today = config.today;
    if (config.cursor) params.cursor = config.cursor;
    if (config.knownRevision) params.known_revision = config.knownRevision;
    if (config.archived !== undefined) params.archived = Boolean(config.archived);
    if (config.sort) {
      params.sort = config.sort;
      if (config.direction) params.direction = config.direction;
    }
    return params;
  }

  function nodeKey(node) {
    if (!node) return "";
    return `${node.path || ""}\u0000${Number(node.byte_start) || 0}`;
  }

  function nodeId(node) {
    if (!node) return "";
    return node.id || nodeKey(node);
  }

  function sourceRevisionFor(node, files) {
    const path = node && node.path ? String(node.path) : "";
    if (!path || !Array.isArray(files)) return null;
    const file = files.find((entry) => entry && String(entry.path || "") === path);
    return file && file.revision !== undefined && file.revision !== null
      ? String(file.revision)
      : null;
  }

  function nodeSelector(node, files) {
    if (!node) return null;
    const managedId = node.id !== undefined && node.id !== null && String(node.id) !== ""
      ? String(node.id)
      : null;
    return {
      id: managedId,
      path: node.path ? String(node.path) : "",
      byteStart: Number(node.byte_start) || 0,
      byteEnd: Number(node.byte_end) || 0,
      expKey: node.exp_key ? String(node.exp_key) : null,
      sourceRevision: managedId ? null : sourceRevisionFor(node, files),
    };
  }

  function nodeMatchesSelector(node, selector, files) {
    if (!node || !selector) return false;
    if (selector.id) {
      return Boolean(node.id) && String(node.id) === selector.id;
    }
    if (node.id) return false;
    if (!selector.sourceRevision) return false;
    return (
      String(node.path || "") === String(selector.path || "") &&
      (Number(node.byte_start) || 0) === (Number(selector.byteStart) || 0) &&
      (Number(node.byte_end) || 0) === (Number(selector.byteEnd) || 0) &&
      sourceRevisionFor(node, files) === selector.sourceRevision
    );
  }

  function findEntryBySelector(entries, selector, files) {
    const list = Array.isArray(entries) ? entries : [];
    return (
      list.find((entry) => nodeMatchesSelector(entry && entry.node ? entry.node : entry, selector, files)) ||
      null
    );
  }

  function neighborAfterRemoval(oldIds, newIds, removedId) {
    const previous = Array.isArray(oldIds) ? oldIds : [];
    const surviving = new Set(Array.isArray(newIds) ? newIds : []);
    const index = previous.indexOf(removedId);
    if (index < 0) return null;
    for (let cursor = index + 1; cursor < previous.length; cursor += 1) {
      if (surviving.has(previous[cursor])) return previous[cursor];
    }
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      if (surviving.has(previous[cursor])) return previous[cursor];
    }
    return null;
  }

  function nodeToTaskModel(node, selected) {
    const item = node || {};
    return {
      id: item.id || null,
      key: item.exp_key || "",
      shortId: item.id ? String(item.id).slice(0, 8) : "",
      title: item.title || "(untitled)",
      keyword: item.keyword || item.kind || "",
      isTerminal: Boolean(item.is_terminal),
      priority: item.priority || null,
      tags: Array.isArray(item.tags) ? item.tags.slice() : [],
      project: item.epic || "",
      deadline: item.deadline || "",
      scheduled: item.scheduled || "",
      energy: item.energy || "",
      blocked: Boolean(item.blocked),
      archived: Boolean(item.archived),
      path: item.path || "",
      line: item.line || 0,
      level: item.level || 1,
      selected: Boolean(selected),
      rowState: selected ? "peek-current" : "rest",
    };
  }

  function timestampIsoDate(raw) {
    if (!raw) return null;
    const match = /(\d{4}-\d{2}-\d{2})/.exec(String(raw));
    return match ? match[1] : null;
  }

  function isoDayDifference(iso, todayIso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
    const [year, month, day] = iso.split("-").map(Number);
    const [todayYear, todayMonth, todayDay] = String(todayIso || "").split("-").map(Number);
    const date = Date.UTC(year, month - 1, day);
    const today = Date.UTC(todayYear, todayMonth - 1, todayDay);
    if (!Number.isFinite(date) || !Number.isFinite(today)) return null;
    return Math.round((date - today) / 86400000);
  }

  function priorityRank(priority) {
    if (priority === "A") return 0;
    if (priority === "B") return 1;
    if (priority === "C") return 2;
    return 3;
  }

  function compareFocusNodes(left, right) {
    const priority = priorityRank(left.priority) - priorityRank(right.priority);
    if (priority !== 0) return priority;
    const leftDeadline = timestampIsoDate(left.deadline) || "9999-12-31";
    const rightDeadline = timestampIsoDate(right.deadline) || "9999-12-31";
    if (leftDeadline !== rightDeadline) return leftDeadline < rightDeadline ? -1 : 1;
    const leftScheduled = timestampIsoDate(left.scheduled) || "9999-12-31";
    const rightScheduled = timestampIsoDate(right.scheduled) || "9999-12-31";
    if (leftScheduled !== rightScheduled) return leftScheduled < rightScheduled ? -1 : 1;
    const leftRef = `${left.path || ""}\u0000${String(Number(left.byte_start) || 0).padStart(12, "0")}`;
    const rightRef = `${right.path || ""}\u0000${String(Number(right.byte_start) || 0).padStart(12, "0")}`;
    return leftRef < rightRef ? -1 : leftRef > rightRef ? 1 : 0;
  }

  function isTerminalNode(node) {
    if (node && typeof node.is_terminal === "boolean") return node.is_terminal;
    const state = String(node && node.keyword ? node.keyword : "").toUpperCase();
    return ["DONE", "CANCELLED", "CANCELED"].includes(state);
  }

  function focusGroupForNode(node, todayIso) {
    const state = String(node.keyword || "").toUpperCase();
    if (isTerminalNode(node)) return null;
    if (state === "INBOX") return null;
    const deadlineDiff = isoDayDifference(timestampIsoDate(node.deadline), todayIso);
    const scheduledDiff = isoDayDifference(timestampIsoDate(node.scheduled), todayIso);
    if (deadlineDiff !== null && deadlineDiff < 0) return "Overdue";
    if (deadlineDiff === 0) return "Due today";
    if (scheduledDiff !== null && scheduledDiff > 0) return "Upcoming";
    if (state === "ACTIVE") return "Active";
    if (state === "NEXT") return "Ready";
    if (deadlineDiff !== null && deadlineDiff > 0 && deadlineDiff <= 7) return "Upcoming";
    if (state === "WAITING") return "Waiting";
    if (state === "TODO") return "Unstarted";
    if (state === "SOMEDAY") return "Someday";
    return "Unstarted";
  }

  function groupFocusNodes(nodes, todayIso) {
    const order = ["Overdue", "Due today", "Active", "Ready", "Upcoming", "Unstarted", "Waiting", "Someday"];
    const buckets = new Map(order.map((label) => [label, []]));
    for (const node of Array.isArray(nodes) ? nodes : []) {
      const label = focusGroupForNode(node, todayIso);
      if (label) buckets.get(label).push(node);
    }
    const groups = [];
    for (const label of order) {
      const items = buckets.get(label);
      if (items.length === 0) continue;
      items.sort(compareFocusNodes);
      groups.push({ label, nodes: items });
    }
    return groups;
  }

  function groupDueNodes(nodes, todayIso) {
    const order = ["Overdue", "Today", "Next 7 days"];
    const buckets = new Map(order.map((label) => [label, []]));
    for (const node of Array.isArray(nodes) ? nodes : []) {
      if (isTerminalNode(node)) continue;
      const deadlineDiff = isoDayDifference(timestampIsoDate(node.deadline), todayIso);
      const scheduledDiff = isoDayDifference(timestampIsoDate(node.scheduled), todayIso);
      const diff =
        deadlineDiff !== null && (scheduledDiff === null || deadlineDiff <= scheduledDiff)
          ? deadlineDiff
          : scheduledDiff;
      if (diff === null) continue;
      if (diff < 0) buckets.get("Overdue").push(node);
      else if (diff === 0) buckets.get("Today").push(node);
      else if (diff <= 7) buckets.get("Next 7 days").push(node);
    }
    const groups = [];
    for (const label of order) {
      const items = buckets.get(label);
      if (items.length === 0) continue;
      items.sort(compareFocusNodes);
      groups.push({ label, nodes: items });
    }
    return groups;
  }

  function responseToSections(response) {
    if (!response) return [];
    if (Array.isArray(response.groups)) {
      return response.groups.map((group) => ({
        label: group && group.label !== undefined ? String(group.label) : "",
        total: Number(group && group.total) || 0,
        nodes: Array.isArray(group && group.nodes) ? group.nodes : [],
      }));
    }
    const nodes = Array.isArray(response.nodes) ? response.nodes : [];
    if (nodes.length === 0) return [];
    return [{ label: null, total: nodes.length, nodes }];
  }

  function responseNodes(response) {
    const result = [];
    for (const section of responseToSections(response)) {
      for (const node of section.nodes) result.push(node);
    }
    return result;
  }

  function validateSavedViewLabel(rawLabel, existingViews) {
    const label = String(rawLabel === undefined || rawLabel === null ? "" : rawLabel).trim();
    if (label.length < 1 || label.length > 80) {
      return { ok: false, error: "View label must be 1 to 80 characters." };
    }
    const lower = label.toLowerCase();
    for (const builtin of VIEW_TAB_ORDER) {
      const view = BUILTIN_VIEWS[builtin];
      if (view.label.toLowerCase() === lower || (view.id === "inbox" && lower === "inbox")) {
        return { ok: false, error: "A built-in view already uses that label." };
      }
    }
    for (const view of Array.isArray(existingViews) ? existingViews : []) {
      if (!view || typeof view.label !== "string") continue;
      if (view.label.trim().toLowerCase() === lower) {
        return {
          ok: false,
          error: view.builtin
            ? "A built-in view already uses that label."
            : "A saved view already uses that label.",
        };
      }
    }
    return { ok: true, label };
  }

  function priorityLabel(priority) {
    if (priority === "A") return "High";
    if (priority === "B") return "Medium";
    if (priority === "C") return "Low";
    return "No priority";
  }

  function stateLabel(node) {
    const keyword = String((node && (node.keyword || node.state)) || "");
    if (!keyword) return "Unstarted";
    const labels = {
      INBOX: "Triage",
      SOMEDAY: "Backlog",
      TODO: "Unstarted",
      NEXT: "Next",
      ACTIVE: "Started",
      WAITING: "Waiting",
      DONE: "Completed",
      CANCELLED: "Canceled",
      CANCELED: "Canceled",
    };
    if (labels[keyword.toUpperCase()]) return keyword;
    return node && node.is_terminal ? keyword : keyword;
  }

  function relationshipLabel(name, incoming) {
    const key = String(name || "");
    if (!incoming) {
      return (
        {
          depends_on: "Blocked by",
          related_to: "Related to",
          duplicate_of: "Duplicate of",
          contributes_to: "Contributes to",
          part_of: "Part of",
        }[key] || "Related to"
      );
    }
    return (
      {
        depends_on: "Blocking",
        related_to: "Related to",
        duplicate_of: "Duplicated by",
        contributes_to: "Contributed by",
        part_of: "Children",
      }[key] || "Related to"
    );
  }

  function relationItemText(target, sourceId) {
    if (target && typeof target === "object") {
      const key = target.exp_key ? `${target.exp_key} ` : "";
      const id = target.id ? `(${target.id})` : "";
      return `${key}${target.title || "(untitled)"} ${id}`.trim();
    }
    return sourceId || "missing target";
  }

  function groupedRelations(relations) {
    const source = relations || {};
    const groups = [];
    const index = new Map();
    const add = (label, text) => {
      if (!label) return;
      let group = index.get(label);
      if (!group) {
        group = { label, items: [] };
        index.set(label, group);
        groups.push(group);
      }
      group.items.push({ title: text });
    };
    for (const link of Array.isArray(source.outgoing) ? source.outgoing : []) {
      const label = relationshipLabel(link.relationship, false);
      const targets = Array.isArray(link.targets) ? link.targets : [];
      if (link.resolution === "missing" || targets.length === 0) {
        add(label, `missing target ${link.target_id || ""}`.trim());
      } else if (link.resolution === "ambiguous" || targets.length > 1) {
        add(label, `ambiguous target ${link.target_id || ""} (${targets.length} locations)`);
      } else {
        for (const target of targets) add(label, relationItemText(target, link.target_id));
      }
    }
    for (const link of Array.isArray(source.incoming) ? source.incoming : []) {
      const label = relationshipLabel(link.relationship, true);
      const text = link.source
        ? relationItemText(link.source, link.source_id)
        : `${link.source_title || "(untitled)"} ${link.source_id ? `(${link.source_id})` : ""}`.trim();
      add(label, text);
    }
    return groups;
  }

  function propertyByName(properties, name) {
    const list = Array.isArray(properties) ? properties : [];
    const match = list.find((entry) => entry && String(entry.name || "").toUpperCase() === name);
    return match ? String(match.value || "") : "";
  }

  function detailPropertiesList(detail) {
    const node = (detail && detail.node) || {};
    const file = (detail && detail.file) || {};
    const location = (detail && detail.location) || {};
    const properties = (detail && detail.properties) || [];
    const effort = propertyByName(properties, "EFFORT");
    const energy = node.energy || propertyByName(properties, "ENERGY") || "Inherit";
    const tagSources = {};
    if (Array.isArray(detail && detail.inherited_tags)) {
      for (const entry of detail.inherited_tags) {
        if (entry && typeof entry.tag === "string") {
          tagSources[entry.tag] = typeof entry.source === "string" ? entry.source : "inherited";
        }
      }
    }
    const relations = groupedRelations(detail && detail.relations);
    const relationValue = (label) => {
      const group = relations.find((entry) => entry.label === label);
      if (!group || group.items.length === 0) return "None";
      return group.items.map((item) => item.title).join("; ");
    };
    const revision = file.revision ? String(file.revision).split(" ")[0] : "";
    const sourceText = `${file.path || node.path || "(unknown)"}:${location.line || node.line || 0}${
      revision ? ` · file rev ${revision.slice(0, 12)}` : ""
    }${detail && detail.truncated ? " · truncated" : ""}`;
    const rows = [
      { label: "State", value: stateLabel(node) },
      { label: "Priority", value: priorityLabel(node.priority) },
      { label: "Project", value: node.epic || "No project" },
      { label: "Milestone", value: "No milestone" },
      { label: "Cycle", disabledReason: "Cycle not configured", emptyText: "Cycle not configured" },
      {
        label: "Labels",
        value: Array.isArray(detail.tags) ? detail.tags : [],
        inherited: Array.isArray(detail.local_tags)
          ? (detail.tags || []).filter((tag) => !detail.local_tags.includes(tag))
          : [],
        tagSources,
      },
      { label: "Scheduled", value: node.scheduled || "Not scheduled", emptyText: "Not scheduled" },
      { label: "Deadline", value: node.deadline || "No deadline", emptyText: "No deadline" },
      { label: "Effort", value: effort || "No estimate", emptyText: "No estimate" },
      { label: "Energy", value: energy || "Inherit", emptyText: "Inherit" },
      { label: "Parent", value: node.parent_id ? String(node.parent_id) : "No parent", emptyText: "No parent" },
      { label: "Blocked by", value: relationValue("Blocked by"), emptyText: "None" },
      { label: "Blocking", value: relationValue("Blocking"), emptyText: "None" },
      { label: "Duplicate of", value: relationValue("Duplicate of"), emptyText: "None" },
      { label: "Duplicated by", value: relationValue("Duplicated by"), emptyText: "None" },
      { label: "Related to", value: relationValue("Related to"), emptyText: "None" },
      { label: "Links & attachments", value: "Not returned by the read API", emptyText: "None" },
      { label: "Source & timestamps", value: sourceText },
    ];
    return rows;
  }

  function hasRepeaterTimestamp(value) {
    if (!value) return false;
    return /<\d{4}-\d{2}-\d{2}[^>]*\s(?:\+\+|\.\+|\+)\d/.test(String(value));
  }

  function normalizeWorkflowInfo(raw) {
    if (!raw || typeof raw !== "object") return null;
    const active = Array.isArray(raw.active)
      ? raw.active.map((entry) => String(entry)).filter(Boolean)
      : [];
    const terminal = Array.isArray(raw.terminal)
      ? raw.terminal.map((entry) => String(entry)).filter(Boolean)
      : [];
    return {
      supported: raw.supported !== false,
      declaration: raw.declaration ? String(raw.declaration) : null,
      active,
      terminal,
    };
  }

  function lifecycleInfo(source, node) {
    const raw =
      source && source.lifecycle && typeof source.lifecycle === "object"
        ? source.lifecycle
        : {};
    const properties = Array.isArray(source && source.properties) ? source.properties : [];
    const style = properties.find(
      (entry) =>
        entry &&
        String(entry.name || "")
          .replace(/\+$/, "")
          .toUpperCase() === "STYLE"
    );
    const habit =
      Boolean(raw.habit) ||
      Boolean(style && /\bhabit\b/i.test(String(style.value || "")));
    const repeating =
      Boolean(raw.repeating) ||
      hasRepeaterTimestamp(node && node.scheduled) ||
      hasRepeaterTimestamp(node && node.deadline);
    return { habit, repeating };
  }

  function normalizeChildren(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((entry) => entry && typeof entry === "object")
      .map((entry) => ({
        id: entry.id ? String(entry.id) : "",
        key: entry.key || entry.exp_key ? String(entry.key || entry.exp_key) : "",
        title: entry.title ? String(entry.title) : "(untitled)",
        keyword: entry.keyword ? String(entry.keyword) : "",
        isTerminal:
          typeof entry.is_terminal === "boolean"
            ? entry.is_terminal
            : typeof entry.isTerminal === "boolean"
              ? entry.isTerminal
              : null,
        level: Number(entry.level) || 0,
        line: Number(entry.line) || 0,
        byte_start: Number(entry.byte_start) || 0,
      }));
  }

  function reopenStateFromLogbook(model, active) {
    const raw = model && model.raw && Array.isArray(model.raw.activity) ? model.raw.activity : [];
    const entries =
      raw.length > 0
        ? raw.slice()
        : (model && Array.isArray(model.activity) ? model.activity : [])
            .slice()
            .reverse()
            .map((entry) => ({ text: entry && entry.text, kind: "state_log" }));
    for (const entry of entries) {
      const text = entry && entry.text ? String(entry.text) : "";
      if (entry && entry.kind && entry.kind !== "state_log") continue;
      const match = /State\s+"([^"]+)"\s+from\s+"([^"]+)"/.exec(text);
      if (match && active.includes(match[2])) return match[2];
    }
    return null;
  }

  function resolveLifecycle(modelInput, intent) {
    const model = modelInput || {};
    const node = model.node || {};
    const action = intent === "reopen" ? "reopen" : "complete";
    const command = action === "reopen" ? "node.reopen" : "node.complete";
    const verb = action === "reopen" ? "reopen" : "complete";
    const title = model.title || node.title || "(untitled)";
    const keyword = String(model.keyword || node.keyword || "");
    const terminal =
      model.state && typeof model.state.isTerminal === "boolean"
        ? model.state.isTerminal
        : Boolean(node.is_terminal);
    const kind = String(node.kind || "").toLowerCase();
    if (model.archived || node.archived) {
      return {
        ok: false,
        code: "archived",
        reason: `Cannot ${verb} archived task “${title}”; archived tasks are read-only.`,
      };
    }
    if (!keyword) {
      return {
        ok: false,
        code: "missing_state",
        reason: `Cannot ${verb} “${title}”: only tasks with a workflow state can change status.`,
      };
    }
    if (kind && kind !== "task") {
      return {
        ok: false,
        code: "not_task",
        reason: `Cannot ${verb} “${title}”: only tasks have workflow states.`,
      };
    }
    const lifecycle = model.lifecycle || lifecycleInfo(model.raw, node);
    if (lifecycle.habit) {
      return {
        ok: false,
        code: "habit",
        reason: `Cannot ${verb} habit task “${title}” with plain ${verb}. Habit tasks need the repeat-aware lifecycle path, which this service does not support yet.`,
      };
    }
    if (lifecycle.repeating) {
      return {
        ok: false,
        code: "repeater",
        reason: `Cannot ${verb} repeating task “${title}” with plain ${verb}. Repeating tasks need the repeat-aware completion path, which this service does not support yet.`,
      };
    }
    if (action === "complete" && terminal) {
      return {
        ok: false,
        code: "terminal",
        reason: `Cannot complete task already in terminal state "${keyword || "unknown"}".`,
      };
    }
    if (action === "reopen" && !terminal) {
      return {
        ok: false,
        code: "active",
        reason: `Cannot reopen task already in active state "${keyword || "unknown"}".`,
      };
    }
    const workflow = model.workflow || normalizeWorkflowInfo(model.raw && model.raw.workflow);
    let state = null;
    if (workflow) {
      if (!workflow.supported) {
        return {
          ok: false,
          code: "workflow",
          reason: `Workflow declaration unsupported; inspect ${model.sourceText || "the task file"}.`,
        };
      }
      if (keyword && !workflow.active.includes(keyword) && !workflow.terminal.includes(keyword)) {
        return {
          ok: false,
          code: "workflow",
          reason: `Workflow does not declare state "${keyword}" for “${title}”.`,
        };
      }
      if (action === "complete") {
        if (workflow.terminal.length === 0) {
          return {
            ok: false,
            code: "workflow",
            reason: `Workflow for “${title}” declares no terminal state.`,
          };
        }
        state = workflow.terminal[0];
      } else {
        if (workflow.active.length === 0) {
          return {
            ok: false,
            code: "workflow",
            reason: `Workflow for “${title}” declares no active state.`,
          };
        }
        const previous = reopenStateFromLogbook(model, workflow.active);
        if (previous) {
          state = previous;
        } else {
          const inbox = workflow.active.indexOf("INBOX");
          if (inbox >= 0) {
            state =
              inbox + 1 < workflow.active.length
                ? workflow.active[inbox + 1]
                : workflow.active[inbox];
          } else {
            state = workflow.active[0];
          }
        }
      }
    }
    return { ok: true, command, action, state, verb };
  }

  function detailToModel(detail, todayIso) {
    const source = detail || {};
    const node = source.node || {};
    const file = source.file || {};
    const location = source.location || {};
    const body = source.body || {};
    const activityRaw = Array.isArray(source.activity) ? source.activity : [];
    const activity = activityRaw.slice().reverse().map((entry) => ({
      when: entry && entry.timestamp ? String(entry.timestamp) : "",
      text: entry && entry.text ? String(entry.text) : "",
    }));
    const checklists = (Array.isArray(source.checklists) ? source.checklists : []).map((entry) => ({
      text: entry && entry.text ? String(entry.text) : "",
      checked: Boolean(entry && entry.state === "checked"),
      state: entry && entry.state ? String(entry.state) : "unchecked",
      line: Number(entry && entry.line) || 0,
      offset: Number(entry && (entry.offset !== undefined ? entry.offset : entry.byte_start)) || 0,
      byte_start: Number(entry && entry.byte_start) || 0,
      byte_end: Number(entry && entry.byte_end) || 0,
      marker_byte_start: Number(entry && entry.marker_byte_start) || 0,
      marker_byte_end: Number(entry && entry.marker_byte_end) || 0,
    }));
    const diagnostics = (Array.isArray(source.diagnostics) ? source.diagnostics : []).map((entry) => ({
      kind: entry && entry.kind ? String(entry.kind) : "diagnostic",
      path: entry && entry.path ? String(entry.path) : "",
      line: entry && entry.line !== null && entry.line !== undefined ? Number(entry.line) : null,
      byte_start: Number(entry && entry.byte_start) || 0,
      byte_end: Number(entry && entry.byte_end) || 0,
      message: entry && entry.message ? String(entry.message) : "",
      guidance: entry && entry.guidance ? String(entry.guidance) : "",
    }));
    const bodySpanText =
      body.byte_start !== undefined
        ? `Body text is not returned by node.detail; source span ${file.path || node.path || ""}:${
            body.line_start || 0
          }–${body.line_end || 0} (bytes ${body.byte_start}–${body.byte_end}).`
        : "Body text is not returned by node.detail.";
    const inheritedTagSources = {};
    if (Array.isArray(source.inherited_tags)) {
      for (const entry of source.inherited_tags) {
        if (entry && typeof entry.tag === "string") {
          inheritedTagSources[entry.tag] =
            typeof entry.source === "string" ? entry.source : "inherited";
        }
      }
    }
    const localEnergy = propertyByName(source.properties || [], "EXP_ENERGY");
    const bodyText =
      typeof body.text === "string" ? body.text : null;
    const workflow = normalizeWorkflowInfo(source.workflow);
    const lifecycle = lifecycleInfo(source, node);
    const children = normalizeChildren(source.children);
    const openFromChildren = children.filter(
      (child) => child.keyword && child.isTerminal === false
    ).length;
    const openSubtasks =
      source.open_subtasks !== undefined && source.open_subtasks !== null
        ? Math.max(0, Number(source.open_subtasks) || 0)
        : openFromChildren;
    return {
      node,
      file,
      location,
      body,
      raw: source,
      today: todayIso || "",
      key: node.exp_key || (node.id ? String(node.id) : "NO KEY"),
      title: node.title || "(untitled)",
      state: { keyword: node.keyword || "", isTerminal: Boolean(node.is_terminal) },
      keyword: node.keyword || "",
      id: node.id || "",
      archived: Boolean(node.archived),
      priority: node.priority || null,
      tags: Array.isArray(source.tags) ? source.tags.slice() : [],
      localTags: Array.isArray(source.local_tags) ? source.local_tags.slice() : [],
      inheritedTags: Array.isArray(source.tags)
        ? source.tags.filter((tag) => !(source.local_tags || []).includes(tag))
        : [],
      project: node.epic || "",
      deadline: node.deadline || "",
      scheduled: node.scheduled || "",
      closed: node.closed || "",
      energy: node.energy || "",
      effort: propertyByName(source.properties || [], "EFFORT"),
      relations: groupedRelations(source.relations),
      activity,
      activityRecorded: Boolean(source.activity_recorded),
      checklists,
      diagnostics,
      propertiesList: detailPropertiesList(source),
      descriptionUnavailable: bodySpanText,
      bodyText,
      bodyEditable: body.editable === true,
      bodyReason: typeof body.reason === "string" ? body.reason : "",
      inheritedTagSources,
      localEnergy,
      energyEffective: node.energy || "",
      sourceText: `${file.path || node.path || "(unknown)"}:${location.line || node.line || 0}`,
      revision: file.revision || "",
      workflow,
      lifecycle,
      children,
      openSubtasks,
      truncated: Boolean(source.truncated),
    };
  }

  function peekModel(model) {
    const detail = model || {};
    const properties = (detail.propertiesList || []).filter((row) =>
      ["Priority", "Deadline", "Scheduled", "Effort", "Energy", "Labels", "Project", "Parent"].includes(row.label)
    );
    const relations = (detail.relations || []).map((group) => ({
      label: group.label,
      value: (group.items || []).map((item) => item.title).join("; "),
    }));
    return {
      id: detail.id || detail.key,
      key: detail.key,
      title: detail.title,
      state: detail.state,
      description:
        detail.bodyText !== null && detail.bodyText !== undefined
          ? detail.bodyText
          : detail.descriptionUnavailable,
      properties,
      relations,
      subtasks: (detail.children || []).map((child) => ({
        title: child.title,
        state: { keyword: child.keyword, isTerminal: child.isTerminal },
      })),
      checklists: detail.checklists || [],
      activity: detail.activity,
    };
  }

  function byteSegments(text, ranges) {
    const source = String(text === undefined || text === null ? "" : text);
    const encoder = new TextEncoder();
    const bytes = encoder.encode(source);
    const boundaries = [];
    let offset = 0;
    for (const character of source) {
      const length = encoder.encode(character).length;
      boundaries.push({ byteStart: offset, byteEnd: offset + length, index: boundaries.length });
      offset += length;
    }
    const validRanges = [];
    for (const range of Array.isArray(ranges) ? ranges : []) {
      if (!range) continue;
      const start = Math.max(0, Math.min(bytes.length, Number(range.start) || 0));
      const end = Math.max(start, Math.min(bytes.length, Number(range.end) || 0));
      if (end <= start) continue;
      if (validRanges.length > 0 && start <= validRanges[validRanges.length - 1].end) {
        validRanges[validRanges.length - 1].end = Math.max(validRanges[validRanges.length - 1].end, end);
      } else {
        validRanges.push({ start, end });
      }
    }
    const segments = [];
    let cursor = 0;
    const characters = Array.from(source);
    for (const range of validRanges) {
      let before = "";
      let hit = "";
      while (cursor < boundaries.length && boundaries[cursor].byteEnd <= range.start) {
        before += characters[cursor];
        cursor += 1;
      }
      while (cursor < boundaries.length && boundaries[cursor].byteStart < range.end) {
        const boundary = boundaries[cursor];
        if (boundary.byteStart >= range.start && boundary.byteEnd <= range.end) hit += characters[cursor];
        else if (boundary.byteStart < range.start) before += characters[cursor];
        else hit += characters[cursor];
        cursor += 1;
      }
      if (before) segments.push({ text: before, highlight: false });
      if (hit) segments.push({ text: hit, highlight: true });
    }
    let tail = "";
    while (cursor < boundaries.length) {
      tail += characters[cursor];
      cursor += 1;
    }
    if (tail) segments.push({ text: tail, highlight: false });
    if (segments.length === 0 && source) segments.push({ text: source, highlight: false });
    return segments;
  }

  function hitModel(hit) {
    const node = hit || {};
    const snippets = Array.isArray(node.snippets) ? node.snippets : [];
    const first = snippets[0] || { field: "title", text: node.title || "", ranges: [] };
    return {
      id: node.id || "",
      key: node.exp_key || "",
      title: node.title || "(untitled)",
      keyword: node.keyword || node.kind || "",
      isTerminal: Boolean(node.is_terminal),
      priority: node.priority || null,
      archived: Boolean(node.archived),
      exact: node.exact || null,
      ambiguous: Boolean(node.ambiguous),
      path: node.path || "",
      line: node.line || 0,
      byte_start: node.byte_start || 0,
      matched_fields: Array.isArray(node.matched_fields) ? node.matched_fields.slice() : [],
      snippets: snippets.map((snippet) => ({
        field: snippet.field || "title",
        text: snippet.text || "",
        segments: byteSegments(snippet.text || "", snippet.ranges || []),
      })),
      firstSegments: byteSegments(first.text || node.title || "", first.ranges || []),
      firstField: first.field || "title",
    };
  }

  function normalizeVaultStorageKey(vaultId) {
    return String(vaultId || "default").replace(/[^a-zA-Z0-9._-]/g, "_");
  }

  const REQUIRED_PAGED_METHODS = Object.freeze(["view.query", "node.detail", "search.query"]);
  const PAGED_FIELD_METHODS = Object.freeze([
    "node.set_priority",
    "node.set_tags",
    "node.set_scheduled",
    "node.set_deadline",
    "node.set_effort",
    "node.set_energy",
    "node.edit_body",
    "node.toggle_checklist",
  ]);
  const STRUCTURE_METHODS = Object.freeze([
    "node.promote_subtree",
    "node.demote_subtree",
    "node.reorder_subtree",
    "node.set_parent",
  ]);
  const TREE_METHODS = Object.freeze([
    "node.delete_subtree",
    "node.duplicate_subtree",
    "node.delete",
  ]);

  function capabilitiesSupportPaged(capabilities) {
    if (!capabilities || typeof capabilities !== "object") return false;
    const methods = Array.isArray(capabilities.methods) ? capabilities.methods : [];
    return REQUIRED_PAGED_METHODS.every((method) => methods.includes(method));
  }

  function isMissingMethod(error) {
    return Boolean(error && typeof error === "object" && error.code === -32601);
  }

  function isSnapshotUnsupported(error) {
    return Boolean(
      error &&
        typeof error === "object" &&
        ((error.name === "SnapshotUnsupportedError") ||
          (error.data && error.data.kind === "snapshot_unsupported"))
    );
  }

  function isRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function createSourceError(makeError, code, message, data) {
    if (typeof makeError === "function") {
      const error = makeError(code, message, data);
      if (error && error.code === undefined) error.code = code;
      if (error && error.data === undefined) error.data = data || null;
      return error;
    }
    return Object.assign(new Error(message), { code, data: data || null });
  }

  function validateViewResponse(response, makeError) {
    if (!isRecord(response)) {
      throw createSourceError(makeError, -32603, "Malformed response from view.query", {
        method: "view.query",
        malformed: true,
      });
    }
    if (response.unchanged) return;
    if (response.groups !== undefined && !Array.isArray(response.groups)) {
      throw createSourceError(makeError, -32603, "Malformed view.query groups", {
        method: "view.query",
        malformed: true,
      });
    }
    if (response.nodes !== undefined && !Array.isArray(response.nodes)) {
      throw createSourceError(makeError, -32603, "Malformed view.query nodes", {
        method: "view.query",
        malformed: true,
      });
    }
    if (!Array.isArray(response.groups) && !Array.isArray(response.nodes)) {
      throw createSourceError(makeError, -32603, "Malformed view.query response", {
        method: "view.query",
        malformed: true,
      });
    }
    for (const node of Array.isArray(response.nodes) ? response.nodes : []) {
      if (!isRecord(node)) {
        throw createSourceError(makeError, -32603, "Malformed view.query node", {
          method: "view.query",
          malformed: true,
        });
      }
    }
    for (const group of Array.isArray(response.groups) ? response.groups : []) {
      if (!isRecord(group) || !Array.isArray(group.nodes) || group.nodes.some((node) => !isRecord(node))) {
        throw createSourceError(makeError, -32603, "Malformed view.query group", {
          method: "view.query",
          malformed: true,
        });
      }
    }
  }

  function validateDetailResponse(response, makeError) {
    if (!isRecord(response) || !isRecord(response.node)) {
      throw createSourceError(makeError, -32603, "Malformed response from node.detail", {
        method: "node.detail",
        malformed: true,
      });
    }
  }

  function validateSearchResponse(response, makeError) {
    if (!isRecord(response)) {
      throw createSourceError(makeError, -32603, "Malformed response from search.query", {
        method: "search.query",
        malformed: true,
      });
    }
    if (response.unchanged) return;
    if (!Array.isArray(response.hits) || response.hits.some((hit) => !isRecord(hit))) {
      throw createSourceError(makeError, -32603, "Malformed response from search.query", {
        method: "search.query",
        malformed: true,
      });
    }
  }

  function snapshotUnsupportedError(makeError, operation, detail, data) {
    const error = createSourceError(
      makeError,
      -32602,
      `Snapshot fallback does not support ${detail}`,
      {
        kind: "snapshot_unsupported",
        operation,
        snapshot: true,
        ...(data || {}),
      }
    );
    if (error && typeof error === "object") error.name = "SnapshotUnsupportedError";
    return error;
  }

  function normalizeDetailTarget(target) {
    if (typeof target === "string") return { id: target };
    if (!isRecord(target)) return null;
    const id = target.id !== undefined && target.id !== null && String(target.id) !== "" ? String(target.id) : null;
    const key = target.key !== undefined && target.key !== null && String(target.key) !== "" ? String(target.key) : null;
    if (id === null && key === null) return null;
    return key !== null ? { key } : { id };
  }

  function findSnapshotView(snapshot, requestedViewId) {
    const views = snapshot && Array.isArray(snapshot.views) ? snapshot.views : [];
    if (requestedViewId !== undefined && requestedViewId !== null && requestedViewId !== "") {
      return views.find((entry) => entry && entry.id === requestedViewId) || null;
    }
    return views[0] || null;
  }

  function snapshotViewResult(snapshot, spec, options) {
    const settings = options || {};
    const specValue = isRecord(spec) ? spec : {};
    const requestedViewId =
      settings.viewId !== undefined && settings.viewId !== null
        ? settings.viewId
        : specValue.viewId !== undefined && specValue.viewId !== null
          ? specValue.viewId
          : typeof specValue.view === "string"
            ? specValue.view
            : settings.activeViewId !== undefined && settings.activeViewId !== null
              ? settings.activeViewId
              : typeof settings.getViewId === "function"
                ? settings.getViewId()
                : null;
    const active = findSnapshotView(snapshot, requestedViewId);
    if (requestedViewId !== undefined && requestedViewId !== null && requestedViewId !== "" && !active) {
      throw snapshotUnsupportedError(
        settings.makeError,
        "readView",
        `view "${String(requestedViewId)}" because it is not present in the snapshot projection`,
        { viewId: String(requestedViewId) }
      );
    }
    const sections = (Array.isArray(active && active.sections) ? active.sections : []).map((section) => {
      const items = Array.isArray(section && section.items) ? section.items : [];
      const nodes = items
        .map((index) => (Array.isArray(snapshot.nodes) ? snapshot.nodes[index] : null))
        .filter(Boolean);
      return {
        label: section && section.label !== undefined ? section.label : null,
        total: nodes.length,
        nodes,
      };
    });
    const nodes = [];
    for (const section of sections) {
      for (const node of section.nodes) nodes.push(node);
    }
    const today = snapshot.today || settings.today || null;
    let groupedSections = sections;
    if (specValue.derived === "focus" && today) {
      const groups = groupFocusNodes(nodes, today);
      groupedSections = groups.map((group) => ({
        label: group.label,
        total: group.nodes.length,
        nodes: group.nodes,
      }));
    } else if (specValue.derived === "due" && today) {
      const groups = groupDueNodes(nodes, today);
      groupedSections = groups.map((group) => ({
        label: group.label,
        total: group.nodes.length,
        nodes: group.nodes,
      }));
    }
    const total = nodes.length;
    const limitCandidate =
      settings.limit !== undefined && settings.limit !== null
        ? Number(settings.limit)
        : specValue.limit !== undefined && specValue.limit !== null
          ? Number(specValue.limit)
          : null;
    let resultSections = groupedSections;
    let resultNodes = nodes;
    if (Number.isFinite(limitCandidate) && limitCandidate > 0 && limitCandidate < total) {
      let remaining = Math.floor(limitCandidate);
      resultSections = groupedSections.map((section) => {
        const take = section.nodes.slice(0, Math.max(0, remaining));
        remaining -= take.length;
        return { ...section, nodes: take };
      });
      resultNodes = [];
      for (const section of resultSections) {
        for (const node of section.nodes) resultNodes.push(node);
      }
    }
    const revision = snapshot.snapshot_revision || null;
    return {
      id: active && active.id ? active.id : null,
      mode: "snapshot",
      unchanged: false,
      label: (active && active.label) || specValue.label || "",
      layout: (active && active.layout) || specValue.layout || "list",
      query: (active && active.query) || specValue.baseQuery || "",
      sections: resultSections,
      nodes: resultNodes,
      total,
      returned: resultNodes.length,
      hasMore: resultNodes.length < total,
      nextCursor: null,
      grouped: false,
      today,
      snapshotRevision: revision,
      knownRevision: revision,
      files: Array.isArray(snapshot.files) ? snapshot.files : [],
      notice: specValue.notice || null,
      derived: specValue.derived || null,
      truncated: false,
      offset: 0,
      groups: null,
      raw: null,
    };
  }

  function snapshotDetailResult(snapshot, selector, makeError) {
    const nodes = Array.isArray(snapshot.nodes) ? snapshot.nodes : [];
    const matches = selector.id !== undefined
      ? nodes.filter((node) => node && node.id && String(node.id) === selector.id)
      : nodes.filter((node) => node && node.exp_key && String(node.exp_key) === selector.key);
    const kind = selector.id !== undefined ? "id" : "key";
    const value = selector.id !== undefined ? selector.id : selector.key;
    if (matches.length === 0) {
      throw createSourceError(makeError, -32009, `node ${kind} not found: ${value}`, {
        kind,
        selector: value,
      });
    }
    if (matches.length > 1) {
      throw createSourceError(
        makeError,
        -32010,
        `ambiguous node ${kind} ${value} matches ${matches.length} locations`,
        {
          kind,
          selector: value,
          matches: matches.map((node) => ({
            path: node.path,
            line: node.line,
            byte_start: node.byte_start,
            byte_end: node.byte_end,
            title: node.title,
            id: node.id || null,
            exp_key: node.exp_key || null,
          })),
        }
      );
    }
    const node = matches[0];
    const file =
      (Array.isArray(snapshot.files) ? snapshot.files : []).find(
        (entry) => entry && String(entry.path || "") === String(node.path || "")
      ) || { path: node.path || "", revision: "" };
    const line = Number(node.line) || 0;
    const byteStart = Number(node.byte_start) || 0;
    const byteEnd = Number(node.byte_end) || byteStart;
    return {
      vault: snapshot.vault || "",
      node: { ...node },
      file,
      location: {
        path: node.path || "",
        line,
        byte_start: byteStart,
        byte_end: byteEnd,
        level: Number(node.level) || 1,
      },
      span: {
        byte_start: byteStart,
        byte_end: byteEnd,
        subtree_byte_start: byteStart,
        subtree_byte_end: byteEnd,
      },
      body: {
        byte_start: byteEnd,
        byte_end: byteEnd,
        line_start: line,
        line_end: line,
        length_bytes: 0,
        text: typeof node.body === "string" ? node.body : null,
        editable: false,
        reason: "snapshot fallback detail is read-only",
      },
      tags: Array.isArray(node.tags) ? node.tags.slice() : [],
      local_tags: Array.isArray(node.tags) ? node.tags.slice() : [],
      inherited_tags: Array.isArray(node.inherited_tags) ? node.inherited_tags.slice() : [],
      properties: Array.isArray(node.properties) ? node.properties.slice() : [],
      planning: Array.isArray(node.planning) ? node.planning.slice() : [],
      checklists: Array.isArray(node.checklists) ? node.checklists.slice() : [],
      relations: isRecord(node.relations)
        ? node.relations
        : { outgoing: [], incoming: [] },
      activity: Array.isArray(node.activity) ? node.activity.slice() : [],
      activity_recorded: Boolean(node.activity_recorded),
      workflow: node.workflow || null,
      lifecycle: node.lifecycle || { habit: false, repeating: false },
      children: Array.isArray(node.children) ? node.children.slice() : [],
      open_subtasks: Number(node.open_subtasks) || 0,
      diagnostics: [],
      truncated: false,
    };
  }

  function snapshotSearchResult(snapshot, params, options) {
    const query = String(params.query === undefined || params.query === null ? "" : params.query).trim();
    const scope = params.scope || "vault";
    const limitValue = params.limit !== undefined && params.limit !== null ? Number(params.limit) : 50;
    const limit = Number.isFinite(limitValue) && limitValue > 0 ? Math.floor(limitValue) : 50;
    const nodes = Array.isArray(snapshot.nodes) ? snapshot.nodes : [];
    const scopeMatches = (node) => {
      if (!node) return false;
      if (scope === "task") return String(node.kind || "").toLowerCase() === "task" || Boolean(node.keyword);
      if (scope === "project") return String(node.kind || "").toLowerCase() === "project";
      if (scope === "goal") return String(node.kind || "").toLowerCase() === "goal";
      if (scope === "note") return String(node.kind || "").toLowerCase() === "note" || !node.keyword;
      return true;
    };
    const matches = [];
    if (query) {
      const lower = query.toLowerCase();
      for (const node of nodes) {
        if (!scopeMatches(node)) continue;
        const idText = node.id ? String(node.id) : "";
        const keyText = node.exp_key ? String(node.exp_key) : "";
        const titleText = node.title ? String(node.title) : "";
        const tagTexts = Array.isArray(node.tags) ? node.tags.map((tag) => String(tag)) : [];
        const exact =
          idText && idText.toLowerCase() === lower
            ? "id"
            : keyText && keyText.toLowerCase() === lower
              ? "key"
              : null;
        const matchedFields = [];
        if (exact === "id" || idText.toLowerCase().includes(lower)) matchedFields.push("id");
        if (exact === "key" || keyText.toLowerCase().includes(lower)) matchedFields.push("key");
        if (titleText.toLowerCase().includes(lower)) matchedFields.push("title");
        if (tagTexts.some((tag) => tag.toLowerCase().includes(lower))) matchedFields.push("tags");
        if (keywordMatches(node, lower)) matchedFields.push("keyword");
        if (exact || matchedFields.length > 0) {
          matches.push({ node, exact, matchedFields });
        }
      }
    }
    const ranked = matches.slice().sort((left, right) => {
      const exactRank = (entry) => (entry.exact ? 0 : 1);
      const exactDiff = exactRank(left) - exactRank(right);
      if (exactDiff !== 0) return exactDiff;
      const leftTitle = String(left.node.title || "");
      const rightTitle = String(right.node.title || "");
      if (leftTitle !== rightTitle) return leftTitle < rightTitle ? -1 : 1;
      const leftPath = `${String(left.node.path || "")}\u0000${String(Number(left.node.byte_start) || 0).padStart(12, "0")}`;
      const rightPath = `${String(right.node.path || "")}\u0000${String(Number(right.node.byte_start) || 0).padStart(12, "0")}`;
      return leftPath < rightPath ? -1 : leftPath > rightPath ? 1 : 0;
    });
    const offset = parseSearchOffset(params.cursor);
    const page = ranked.slice(offset, offset + limit);
    const hasMore = offset + page.length < ranked.length;
    const today = snapshot.today || options.today || null;
    const revision = snapshot.snapshot_revision || null;
    const lowerQuery = query.toLowerCase();
    const hits = page.map((entry) => {
      const node = entry.node;
      const title = node.title || "(untitled)";
      const titleIndex = lowerQuery ? title.toLowerCase().indexOf(lowerQuery) : -1;
      const snippets =
        entry.matchedFields.includes("title") && titleIndex >= 0
          ? [
              {
                field: "title",
                text: title,
                ranges: [{ start: titleIndex, end: titleIndex + lowerQuery.length }],
              },
            ]
          : [];
      return {
        ...node,
        exact: entry.exact,
        ambiguous: false,
        matched_fields: entry.matchedFields,
        snippets,
      };
    });
    return {
      mode: "snapshot",
      unchanged: false,
      query,
      scope,
      archived: Boolean(params.archived),
      sort: params.sort || "relevance",
      direction: params.direction || null,
      today,
      snapshotRevision: revision,
      knownRevision: revision,
      files: Array.isArray(snapshot.files) ? snapshot.files : [],
      total: ranked.length,
      truncated: false,
      offset,
      limit,
      returned: hits.length,
      hasMore,
      nextCursor: hasMore ? `cursor-${offset + hits.length}` : null,
      hits,
      raw: null,
    };
  }

  function keywordMatches(node, lower) {
    const keyword = String(node.keyword || "").toLowerCase();
    const kind = String(node.kind || "").toLowerCase();
    return Boolean((keyword && keyword.includes(lower)) || (kind && kind.includes(lower)));
  }

  function parseSearchOffset(cursor) {
    if (cursor === undefined || cursor === null || cursor === "") return 0;
    const raw = String(cursor);
    const match = /^cursor-(\d+)$/.exec(raw);
    if (match) return Math.max(0, Number(match[1]) || 0);
    const numeric = Number(raw);
    return Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : 0;
  }

  function createDataSource(options) {
    const opts = options || {};
    const capabilities = opts.capabilities || null;
    const forcedSnapshot = opts.forceSnapshot === true || opts.mode === "snapshot";
    const mode = !forcedSnapshot && capabilitiesSupportPaged(capabilities) ? "paged" : "snapshot";
    const rpc = typeof opts.rpc === "function" ? opts.rpc : null;
    const makeError = typeof opts.makeError === "function" ? opts.makeError : null;
    const readSnapshot = () => {
      if (typeof opts.getSnapshot === "function") return opts.getSnapshot();
      if (typeof opts.snapshot === "function") return opts.snapshot();
      return opts.snapshot || null;
    };
    const getViewId =
      typeof opts.getViewId === "function"
        ? opts.getViewId
        : () => (opts.viewId !== undefined ? opts.viewId : null);
    const getWorkspace =
      typeof opts.getWorkspace === "function"
        ? opts.getWorkspace
        : () => opts.workspace || null;
    const getRetryScope =
      typeof opts.getRetryScope === "function"
        ? opts.getRetryScope
        : () => (opts.retryScope !== undefined ? opts.retryScope : true);
    const getConflicts =
      typeof opts.getConflicts === "function" ? opts.getConflicts : () => false;
    let generation = 0;
    let disposed = false;
    let lastView = null;
    const requests = { view: 0, detail: 0, search: 0 };

    function beginRead(channel) {
      requests[channel] = (requests[channel] || 0) + 1;
      const token = {
        channel,
        requestId: requests[channel],
        generation,
      };
      if (disposed) return null;
      return token;
    }

    function acceptsRead(token) {
      return Boolean(
        token &&
          !disposed &&
          token.generation === generation &&
          requests[token.channel] === token.requestId
      );
    }

    async function readView(spec, settings) {
      const token = beginRead("view");
      if (!token) return null;
      const config = settings || {};
      const specValue = isRecord(spec) ? spec : {};
      const rawParams =
        specValue.baseQuery === undefined &&
        typeof specValue.mode !== "string" &&
        (Object.prototype.hasOwnProperty.call(specValue, "view") ||
          Object.prototype.hasOwnProperty.call(specValue, "query") ||
          Object.prototype.hasOwnProperty.call(specValue, "limit") ||
          Object.prototype.hasOwnProperty.call(specValue, "known_revision"));
      try {
        let result = null;
        if (mode === "paged") {
          if (!rpc) {
            throw createSourceError(makeError, -32601, "view.query is unavailable", {
              method: "view.query",
            });
          }
          const params = rawParams ? { ...specValue } : buildViewQueryParams(specValue, config);
          const response = await rpc("view.query", params);
          if (!acceptsRead(token)) return null;
          validateViewResponse(response, makeError);
          if (response.unchanged) {
            result = {
              mode: "paged",
              unchanged: true,
              label: response.label || specValue.label || "",
              layout: specValue.layout || response.layout || "list",
              query: response.query || specValue.baseQuery || "",
              today: response.today || config.today || null,
              snapshotRevision: response.snapshot_revision || response.known_revision || null,
              knownRevision: response.known_revision || response.snapshot_revision || null,
              raw: response,
            };
          } else {
            const files = Array.isArray(response.files) ? response.files : [];
            const nodes = responseNodes(response);
            let sections = responseToSections(response);
            const layout = specValue.layout || response.layout || "list";
            const today = response.today || config.today || null;
            if (specValue.derived === "focus" && today) {
              const grouped = groupFocusNodes(nodes, today);
              sections = grouped.map((group) => ({ label: group.label, total: group.nodes.length, nodes: group.nodes }));
            } else if (specValue.derived === "due" && today) {
              const grouped = groupDueNodes(nodes, today);
              sections = grouped.map((group) => ({ label: group.label, total: group.nodes.length, nodes: group.nodes }));
            } else if (layout === "board" && !Array.isArray(response.groups)) {
              sections = boardSectionsForNodes(nodes, files);
            }
            result = {
              mode: "paged",
              unchanged: false,
              label: response.label || specValue.label || "",
              layout,
              query: response.query || specValue.baseQuery || "",
              sections,
              nodes,
              total: Number(response.total) || nodes.length,
              returned: Number(response.returned) || nodes.length,
              hasMore: Boolean(response.has_more),
              nextCursor: response.next_cursor || null,
              grouped: Boolean(response.grouped),
              today,
              snapshotRevision:
                response.snapshot_revision ||
                response.known_revision ||
                config.snapshotRevision ||
                null,
              knownRevision:
                response.known_revision ||
                response.snapshot_revision ||
                config.snapshotRevision ||
                null,
              files,
              notice: specValue.notice || null,
              derived: specValue.derived || null,
              truncated: Boolean(response.truncated),
              offset: Number(response.offset) || 0,
              groups: Array.isArray(response.groups) ? response.groups : null,
              raw: response,
            };
          }
        } else {
          await Promise.resolve();
          if (!acceptsRead(token)) return null;
          if (typeof specValue.mode === "string" && specValue.mode !== "view") {
            throw snapshotUnsupportedError(
              makeError,
              "readView",
              `mode "${specValue.mode}" queries; snapshot fallback only projects stored views`,
              { mode: specValue.mode }
            );
          }
          if (rawParams && typeof specValue.query === "string") {
            throw snapshotUnsupportedError(
              makeError,
              "readView",
              "ad-hoc queries; snapshot fallback only projects stored views",
              { query: specValue.query }
            );
          }
          if (
            (typeof specValue.filter === "string" && specValue.filter.trim()) ||
            (typeof config.filter === "string" && config.filter.trim())
          ) {
            throw snapshotUnsupportedError(
              makeError,
              "readView",
              "view filters; choose a stored snapshot view instead",
              { filter: specValue.filter || config.filter }
            );
          }
          if (
            (specValue.cursor !== undefined && specValue.cursor !== null && specValue.cursor !== "") ||
            (config.cursor !== undefined && config.cursor !== null && config.cursor !== "")
          ) {
            throw snapshotUnsupportedError(
              makeError,
              "readView",
              "cursor paging; snapshot fallback reads one local view",
              { cursor: specValue.cursor || config.cursor }
            );
          }
          if (
            (config.display && displayHasOverrides(config.display)) ||
            (specValue.display && displayHasOverrides(specValue.display))
          ) {
            throw snapshotUnsupportedError(
              makeError,
              "readView",
              "display grouping, sorting or property overrides",
              { display: config.display || specValue.display }
            );
          }
          const snapshot = readSnapshot();
          if (!snapshot) return null;
          if (!isRecord(snapshot) || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.views)) {
            throw createSourceError(makeError, -32603, "Malformed snapshot data", {
              source: "snapshot",
              malformed: true,
            });
          }
          const viewSpec = rawParams ? { ...specValue, viewId: specValue.view } : specValue;
          result = snapshotViewResult(snapshot, viewSpec, {
            ...config,
            getViewId,
            makeError,
          });
        }
        if (!acceptsRead(token)) return null;
        if (result && !result.unchanged) lastView = result;
        return result;
      } catch (error) {
        if (!acceptsRead(token)) return null;
        throw error;
      }
    }

    async function readDetail(target, settings) {
      const token = beginRead("detail");
      if (!token) return null;
      try {
        const selector = normalizeDetailTarget(target);
        if (!selector) {
          throw createSourceError(makeError, -32602, "id or key is required", {
            method: "node.detail",
          });
        }
        let result = null;
        if (mode === "paged") {
          if (!rpc) {
            throw createSourceError(makeError, -32601, "node.detail is unavailable", {
              method: "node.detail",
            });
          }
          const params = selector.key !== undefined ? { key: selector.key } : { id: selector.id };
          const response = await rpc("node.detail", params);
          if (!acceptsRead(token)) return null;
          validateDetailResponse(response, makeError);
          result = response;
        } else {
          await Promise.resolve();
          if (!acceptsRead(token)) return null;
          const snapshot = readSnapshot();
          if (!snapshot) return null;
          if (!isRecord(snapshot) || !Array.isArray(snapshot.nodes)) {
            throw createSourceError(makeError, -32603, "Malformed snapshot data", {
              source: "snapshot",
              malformed: true,
            });
          }
          result = snapshotDetailResult(snapshot, selector, makeError);
        }
        if (!acceptsRead(token)) return null;
        return result;
      } catch (error) {
        if (!acceptsRead(token)) return null;
        throw error;
      }
    }

    async function search(params, settings) {
      const token = beginRead("search");
      if (!token) return null;
      const config = settings || {};
      const input =
        typeof params === "string"
          ? { ...config, ...(config.params || {}), query: params }
          : isRecord(params)
            ? params
            : {};
      try {
        let result = null;
        if (mode === "paged") {
          if (!rpc) {
            throw createSourceError(makeError, -32601, "search.query is unavailable", {
              method: "search.query",
            });
          }
          const response = await rpc("search.query", input);
          if (!acceptsRead(token)) return null;
          validateSearchResponse(response, makeError);
          const snapshotRevision =
            response.snapshot_revision ||
            response.known_revision ||
            config.snapshotRevision ||
            null;
          const knownRevision =
            response.known_revision ||
            response.snapshot_revision ||
            config.snapshotRevision ||
            null;
          const files = Array.isArray(response.files) ? response.files : [];
          if (response.unchanged) {
            result = {
              mode: "paged",
              unchanged: true,
              query: response.query !== undefined ? String(response.query) : String(input.query || ""),
              scope: response.scope || input.scope || "vault",
              today: response.today || config.today || null,
              snapshotRevision,
              knownRevision,
              files,
              hits: [],
              total: 0,
              truncated: false,
              offset: 0,
              limit: Number(response.limit) || Number(input.limit) || 50,
              returned: 0,
              hasMore: false,
              nextCursor: null,
              raw: response,
            };
          } else {
            const hits = response.hits.slice();
            result = {
              mode: "paged",
              unchanged: false,
              query: response.query !== undefined ? String(response.query) : String(input.query || ""),
              scope: response.scope || input.scope || "vault",
              archived: Boolean(response.archived),
              sort: response.sort || input.sort || "relevance",
              direction: response.direction !== undefined ? response.direction : input.direction || null,
              today: response.today || config.today || null,
              snapshotRevision,
              knownRevision,
              files,
              hits,
              total: Number(response.total) || 0,
              truncated: Boolean(response.truncated),
              offset: Number(response.offset) || 0,
              limit: Number(response.limit) || Number(input.limit) || 50,
              returned: Number(response.returned) || hits.length,
              hasMore: Boolean(response.has_more),
              nextCursor: response.next_cursor || null,
              raw: response,
            };
          }
        } else {
          await Promise.resolve();
          if (!acceptsRead(token)) return null;
          const snapshot = readSnapshot();
          if (!snapshot) return null;
          if (!isRecord(snapshot) || !Array.isArray(snapshot.nodes)) {
            throw createSourceError(makeError, -32603, "Malformed snapshot data", {
              source: "snapshot",
              malformed: true,
            });
          }
          result = snapshotSearchResult(snapshot, input, config);
        }
        if (!acceptsRead(token)) return null;
        return result;
      } catch (error) {
        if (!acceptsRead(token)) return null;
        throw error;
      }
    }

    function can(action, value) {
      const caps = isRecord(capabilities) ? capabilities : {};
      const methods = Array.isArray(caps.methods) ? caps.methods : [];
      const has = (method) => methods.includes(method);
      const editing = caps.editing === true;
      const conflicts = Boolean(getConflicts());
      const snapshot = readSnapshot();
      const snapshotEditable = Boolean(isRecord(snapshot) && snapshot.editing);
      const retryScope = Boolean(getRetryScope());
      const paged = mode === "paged";
      const pagedScope = paged && !conflicts && editing && has("mutations.retry_scope");
      const pagedTitle = pagedScope && has("node.edit_title");
      const pagedFields = pagedScope && PAGED_FIELD_METHODS.some(has);
      const pagedFieldMethod = (method) =>
        pagedScope && typeof method === "string" && has(method);
      const pagedComplete =
        paged && !conflicts && editing && has("node.complete") && has("node.reopen") && has("mutations.retry_scope");
      const pagedStructure =
        paged && !conflicts && editing && has("mutations.retry_scope") && STRUCTURE_METHODS.some(has);
      const pagedTree =
        paged && !conflicts && editing && has("mutations.retry_scope") && TREE_METHODS.some(has);
      const pagedBoard =
        paged &&
        !conflicts &&
        editing &&
        has("mutations.retry_scope") &&
        (has("node.set_workflow_state") || has("node.set_rank"));
      const pagedBulk = pagedScope && has("command.preview") && has("batch.apply");
      const pagedCaptureService =
        paged &&
        !conflicts &&
        editing &&
        has("mutations.retry_scope") &&
        (has("inbox.capture") || has("node.create"));
      const pagedCaptureMethod = (method) =>
        paged &&
        !conflicts &&
        editing &&
        typeof method === "string" &&
        has(method) &&
        has("mutations.retry_scope") &&
        retryScope;
      const snapshotTitle = !conflicts && snapshotEditable && retryScope;
      const snapshotStructure = !conflicts && snapshotEditable && retryScope;
      const snapshotBoard =
        !conflicts &&
        snapshotEditable &&
        retryScope &&
        methods.length > 0 &&
        (has("node.set_workflow_state") || has("node.set_rank"));
      const snapshotCaptureMethod = (method) => {
        if (!snapshotEditable || !retryScope) return false;
        if (!isRecord(capabilities) || !Array.isArray(capabilities.methods)) return true;
        return has(method) && has("mutations.retry_scope");
      };
      const snapshotCaptureAny = () =>
        snapshotCaptureMethod("inbox.capture") || snapshotCaptureMethod("node.create");
      const history = (direction) => {
        if (!isRecord(capabilities)) return true;
        if (caps.undo === false) return false;
        if (!Array.isArray(caps.methods)) return caps.undo !== false;
        const method = "history" + (direction === "redo" ? ".redo" : ".undo");
        return caps.undo === true && has(method);
      };
      const pagedWritableService = pagedTitle || pagedCaptureService || pagedComplete;
      const pagedEditingCapability = pagedTitle || pagedFields;
      const vaultEditingAllowed = paged
        ? pagedWritableService ||
          pagedEditingCapability ||
          pagedStructure ||
          pagedTree ||
          pagedBulk ||
          pagedBoard
        : snapshotEditable;
      switch (action) {
        case "pagedEditingScope":
          return pagedScope;
        case "pagedTitleEditing":
          return pagedTitle;
        case "pagedFieldEditing":
          return pagedFields;
        case "pagedFieldCommand":
          return pagedFieldMethod(value);
        case "pagedComplete":
          return pagedComplete;
        case "pagedStructure":
          return pagedStructure;
        case "fallbackStructure":
          return snapshotStructure;
        case "structure":
          return paged ? pagedStructure : snapshotStructure;
        case "structureMethod":
          if (typeof value !== "string") return false;
          if (paged) return pagedStructure && retryScope && has(value);
          return snapshotStructure && methods.length > 0 && has(value);
        case "pagedTree":
          return pagedTree;
        case "tree":
          return paged ? pagedTree : false;
        case "treeMethod":
          if (typeof value !== "string") return false;
          return paged && pagedTree && retryScope && has(value);
        case "pagedBoard":
          return pagedBoard;
        case "fallbackBoard":
          return snapshotBoard;
        case "board":
          return paged ? pagedBoard : snapshotBoard;
        case "boardMethod": {
          if (typeof value !== "string") return false;
          return paged ? pagedBoard && retryScope && has(value) : snapshotBoard && has(value);
        }
        case "pagedBulk":
        case "bulk":
          return pagedBulk;
        case "bulkMethod":
          return Boolean(value) && pagedBulk && has(value);
        case "pagedCaptureService":
          return pagedCaptureService;
        case "pagedCaptureMethod":
          return pagedCaptureMethod(value);
        case "captureCreate":
          return paged
            ? pagedCaptureMethod(value || "inbox.capture")
            : snapshotCaptureMethod(value || "inbox.capture");
        case "capture":
          return paged ? pagedCaptureService : snapshotCaptureAny();
        case "captureAny":
          return paged
            ? pagedCaptureMethod("inbox.capture") || pagedCaptureMethod("node.create")
            : snapshotCaptureAny();
        case "pagedEditingCapability":
          return paged && pagedEditingCapability;
        case "pagedWritableService":
          return paged && pagedWritableService;
        case "pagedEditing":
          return paged && !conflicts && editing;
        case "editingAvailable":
          return paged ? paged && !conflicts && editing && has("mutations.retry_scope") : snapshotEditable;
        case "method":
          return typeof value === "string" && has(value);
        case "createTask":
          if (paged) {
            return (
              pagedCaptureMethod("node.create") ||
              !isRecord(capabilities) ||
              caps.editing !== true
            );
          }
          return (
            snapshotCaptureMethod("node.create") ||
            !snapshot ||
            !snapshotEditable
          );
        case "completeCommand":
          return paged
            ? pagedComplete || !isRecord(capabilities) || caps.editing !== true
            : false;
        case "pagedEditingAdvertised":
          return paged && !conflicts && editing && has("mutations.retry_scope");
        case "vaultEditingAllowed":
        case "write":
          return Boolean(vaultEditingAllowed);
        case "editTitle":
        case "title":
          return paged ? pagedTitle : snapshotTitle;
        case "fields":
        case "fieldEditing":
          return paged ? pagedFields : false;
        case "field":
        case "fieldCommand":
          return paged ? pagedFieldMethod(value) : false;
        case "complete":
          return paged ? pagedComplete : false;
        case "history":
          return history(value);
        case "paged":
          return paged;
        case "snapshot":
          return !paged;
        case "search":
          return paged ? has("search.query") : true;
        case "view":
        case "detail":
        case "rows":
          return true;
        default:
          return false;
      }
    }

    function nodes() {
      if (mode === "paged") {
        const workspace = getWorkspace() || lastView;
        return workspace && Array.isArray(workspace.nodes) ? workspace.nodes : [];
      }
      const snapshot = readSnapshot();
      if (snapshot && Array.isArray(snapshot.nodes)) return snapshot.nodes;
      return lastView && Array.isArray(lastView.nodes) ? lastView.nodes : [];
    }

    function sections() {
      if (mode === "paged") {
        const workspace = getWorkspace() || lastView;
        if (!workspace || !Array.isArray(workspace.sections)) return [];
        return workspace.sections.map((section) => ({
          label: section.label === undefined ? null : section.label,
          total: section.total,
          nodes: Array.isArray(section.nodes) ? section.nodes : [],
        }));
      }
      const snapshot = readSnapshot();
      if (snapshot) {
        const active = findSnapshotView(snapshot, getViewId());
        return (Array.isArray(active && active.sections) ? active.sections : []).map((section) => {
          const items = Array.isArray(section && section.items) ? section.items : [];
          const sectionNodes = items
            .map((index) => (Array.isArray(snapshot.nodes) ? snapshot.nodes[index] : null))
            .filter(Boolean);
          return {
            label: section && section.label !== undefined ? section.label : null,
            total: sectionNodes.length,
            nodes: sectionNodes,
          };
        });
      }
      return lastView && Array.isArray(lastView.sections) ? lastView.sections : [];
    }

    function layout() {
      if (mode === "paged") {
        const workspace = getWorkspace() || lastView;
        return workspace && workspace.layout ? workspace.layout : "list";
      }
      const snapshot = readSnapshot();
      if (snapshot) {
        const active = findSnapshotView(snapshot, getViewId());
        return active && active.layout ? active.layout : "list";
      }
      return lastView && lastView.layout ? lastView.layout : "list";
    }

    function currentView() {
      if (mode === "paged") {
        const workspace = getWorkspace() || lastView;
        if (!workspace) return null;
        return {
          id: workspace.spec && workspace.spec.viewId ? workspace.spec.viewId : null,
          label: workspace.label || "",
          query: workspace.query || "",
          layout: workspace.layout || "list",
          sections: sections(),
          nodes: nodes(),
        };
      }
      const snapshot = readSnapshot();
      if (!isRecord(snapshot) || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.views)) return null;
      return snapshotViewResult(
        snapshot,
        { viewId: getViewId(), mode: "view" },
        { getViewId, today: snapshot.today || null, makeError }
      );
    }

    function dispose() {
      generation += 1;
      disposed = true;
    }

    return Object.freeze({
      mode,
      readView,
      readDetail,
      search,
      can,
      dispose,
      nodes,
      sections,
      layout,
      currentView,
      rows() {
        return { nodes: nodes(), sections: sections(), layout: layout() };
      },
      get generation() {
        return generation;
      },
      get requestCounts() {
        return { ...requests };
      },
    });
  }

  function limitFrom(capabilities, name, fallback) {
    if (!capabilities || !capabilities.limits) return fallback;
    const value = Number(capabilities.limits[name]);
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  }

  function errorDetailText(error) {
    if (!error) return "";
    const data = error.data || {};
    if (typeof data.start === "number" && typeof data.end === "number") {
      return ` (bytes ${data.start}–${data.end})`;
    }
    if (typeof data.max_bytes === "number") {
      const field = data.field || "query";
      const bytes = typeof data.bytes === "number" ? `${data.bytes} bytes; ` : "";
      return ` (${field}: ${bytes}max bytes ${data.max_bytes})`;
    }
    return "";
  }

  function diagnosticsSummary(diagnostics) {
    if (!diagnostics || !Array.isArray(diagnostics.diagnostics)) {
      return { count: 0, lines: [] };
    }
    const lines = diagnostics.diagnostics.map((entry) => {
      const location = `${entry.path || "(vault)"}${entry.line ? `:${entry.line}` : ""}`;
      return {
        kind: entry.kind || "diagnostic",
        scope: entry.scope || "vault",
        path: entry.path || "",
        line: entry.line === null || entry.line === undefined ? null : Number(entry.line),
        location,
        message: entry.message || "",
        guidance: entry.guidance || "",
        byte_start: Number(entry.byte_start) || 0,
        byte_end: Number(entry.byte_end) || 0,
      };
    });
    return { count: Number(diagnostics.count) || lines.length, lines };
  }


  const RANK_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  const RANK_MAX_LENGTH = 64;
  const STANDARD_BOARD_COLUMNS = Object.freeze(["TO DO", "IN PROGRESS", "WAITING", "COMPLETE"]);
  const STANDARD_CATEGORY_STATES = Object.freeze({
    "TO DO": Object.freeze(["TODO", "INBOX"]),
    "IN PROGRESS": Object.freeze(["NEXT", "ACTIVE"]),
    WAITING: Object.freeze(["WAITING", "SOMEDAY"]),
    COMPLETE: Object.freeze(["DONE", "CANCELLED"]),
  });

  function validRank(rank) {
    return (
      typeof rank === "string" &&
      rank.length >= 1 &&
      rank.length <= RANK_MAX_LENGTH &&
      /^[0-9A-Za-z]+$/.test(rank)
    );
  }

  function rankAfterPrefix(rank, prefixLength) {
    for (let index = rank.length - 1; index >= prefixLength; index -= 1) {
      const charIndex = RANK_ALPHABET.indexOf(rank[index]);
      if (charIndex >= 0 && charIndex < RANK_ALPHABET.length - 1) {
        return rank.slice(0, index) + RANK_ALPHABET[charIndex + 1];
      }
    }
    if (rank.length < RANK_MAX_LENGTH) return rank + "V";
    return null;
  }

  function rankBetween(prev, next) {
    const hasPrev = typeof prev === "string" && prev.length > 0;
    const hasNext = typeof next === "string" && next.length > 0;
    if (hasPrev && !validRank(prev)) return null;
    if (hasNext && !validRank(next)) return null;
    if (!hasPrev && !hasNext) return "V";
    if (!hasPrev) {
      for (let index = 0; index < next.length; index += 1) {
        const nextIndex = RANK_ALPHABET.indexOf(next[index]);
        if (nextIndex < 0) return null;
        if (nextIndex > 0) {
          const low = Math.floor(nextIndex / 2);
          return next.slice(0, index) + RANK_ALPHABET[low];
        }
      }
      if (next.length > 1) return next[0];
      return null;
    }
    if (!hasNext) {
      for (let index = prev.length - 1; index >= 0; index -= 1) {
        const prevIndex = RANK_ALPHABET.indexOf(prev[index]);
        if (prevIndex >= 0 && prevIndex < RANK_ALPHABET.length - 1) {
          return prev.slice(0, index) + RANK_ALPHABET[prevIndex + 1];
        }
      }
      if (prev.length < RANK_MAX_LENGTH) return prev + "V";
      return null;
    }
    if (prev >= next) return null;
    let index = 0;
    while (index < prev.length && index < next.length && prev[index] === next[index]) {
      index += 1;
    }
    if (index >= prev.length) {
      if (index >= next.length) return null;
      const nextIndex = RANK_ALPHABET.indexOf(next[index]);
      if (nextIndex < 0) return null;
      if (nextIndex > 0) {
        const low = Math.floor(nextIndex / 2);
        return prev + RANK_ALPHABET[low];
      }
      if (index + 1 < next.length) return prev + "0";
      return null;
    }
    if (index >= next.length) return null;
    const prevIndex = RANK_ALPHABET.indexOf(prev[index]);
    const nextIndex = RANK_ALPHABET.indexOf(next[index]);
    if (prevIndex < 0 || nextIndex < 0) return null;
    if (nextIndex - prevIndex > 1) {
      const middle = Math.floor((prevIndex + nextIndex) / 2);
      return prev.slice(0, index) + RANK_ALPHABET[middle];
    }
    return rankAfterPrefix(prev, index + 1);
  }

  function normalizeRanks(count) {
    const total = Math.max(0, Math.floor(Number(count) || 0));
    const width = Math.max(6, String((total + 1) * 1024).length);
    const ranks = [];
    for (let index = 0; index < total; index += 1) {
      ranks.push(String((index + 1) * 1024).padStart(width, "0"));
    }
    return ranks;
  }

  function boardCategory(keyword, isTerminal) {
    const state = String(keyword || "");
    if (state === "INBOX" || state === "TODO") return "TO DO";
    if (state === "NEXT" || state === "ACTIVE") return "IN PROGRESS";
    if (state === "WAITING" || state === "SOMEDAY") return "WAITING";
    if (state === "DONE" || state === "CANCELLED") return "COMPLETE";
    if (isTerminal === true) return "COMPLETE";
    return "TO DO";
  }

  function uniqueTextValues(values) {
    const result = [];
    const seen = new Set();
    for (const value of Array.isArray(values) ? values : []) {
      if (typeof value !== "string" || !value || seen.has(value)) continue;
      seen.add(value);
      result.push(value);
    }
    return result;
  }

  function workflowStatesForFile(file, pathNodes) {
    if (file && file.workflow_supported === false) {
      return { supported: false, explicit: true, terminalKnown: true, active: [], terminal: [], states: [] };
    }
    const explicit =
      Boolean(file) &&
      (Object.prototype.hasOwnProperty.call(file, "active_states") ||
        Object.prototype.hasOwnProperty.call(file, "terminal_states") ||
        Object.prototype.hasOwnProperty.call(file, "workflow_supported"));
    if (file && Array.isArray(file.active_states)) {
      const active = uniqueTextValues(file.active_states);
      const terminalKnown = Array.isArray(file.terminal_states);
      let terminal = terminalKnown ? uniqueTextValues(file.terminal_states) : [];
      if (!terminalKnown) {
        terminal = uniqueTextValues(
          (Array.isArray(pathNodes) ? pathNodes : [])
            .filter(
              (node) =>
                node &&
                node.is_terminal === true &&
                node.keyword &&
                !active.includes(node.keyword)
            )
            .map((node) => node.keyword)
        );
      }
      const states = uniqueTextValues(active.concat(terminal));
      return { supported: true, explicit, terminalKnown, active, terminal, states };
    }
    const active = [];
    const terminal = [];
    for (const node of Array.isArray(pathNodes) ? pathNodes : []) {
      if (!node || typeof node.keyword !== "string" || !node.keyword) continue;
      if (node.is_terminal === true) {
        if (!terminal.includes(node.keyword)) terminal.push(node.keyword);
      } else if (!active.includes(node.keyword)) {
        active.push(node.keyword);
      }
    }
    const states = uniqueTextValues(active.concat(terminal));
    return {
      supported: true,
      explicit,
      terminalKnown: terminal.length > 0,
      active,
      terminal,
      states,
    };
  }

  function isStandardCategoryBoard(columns) {
    const list = Array.isArray(columns) ? columns : [];
    return (
      list.length > 0 &&
      list.every((column) => STANDARD_BOARD_COLUMNS.includes(String(column && column.label)))
    );
  }

  function stateForCategory(workflow, category) {
    const preferred = STANDARD_CATEGORY_STATES[category] || [];
    const states = Array.isArray(workflow && workflow.states) ? workflow.states : [];
    if (states.length > 0) {
      const candidates = states.filter((state) => {
        const isTerminal = Array.isArray(workflow.terminal) && workflow.terminal.includes(state);
        return boardCategory(state, isTerminal) === category;
      });
      if (candidates.length === 0) return null;
      candidates.sort((left, right) => {
        const leftRank = preferred.indexOf(left);
        const rightRank = preferred.indexOf(right);
        const leftPos = leftRank >= 0 ? leftRank : preferred.length + states.indexOf(left);
        const rightPos = rightRank >= 0 ? rightRank : preferred.length + states.indexOf(right);
        return leftPos - rightPos;
      });
      return candidates[0];
    }
    if (!workflow || !workflow.explicit) {
      return preferred[0] || null;
    }
    return null;
  }

  function categoryForState(state, workflow) {
    const terminal =
      Boolean(workflow) &&
      Array.isArray(workflow.terminal) &&
      workflow.terminal.includes(state);
    return boardCategory(state, terminal);
  }

  function boardStateOptions(node, files, viewNodes) {
    const path = node && node.path ? String(node.path) : "";
    const file = (Array.isArray(files) ? files : []).find(
      (entry) => entry && String(entry.path || "") === path
    );
    const pathNodes = (Array.isArray(viewNodes) ? viewNodes : []).filter(
      (entry) => entry && String(entry.path || "") === path
    );
    const workflow = workflowStatesForFile(file || null, pathNodes);
    if (!workflow.supported) {
      return {
        ok: false,
        reason: `Cannot change state: ${path || "this file"} has an unsupported workflow declaration.`,
        states: [],
        workflow,
      };
    }
    let states = workflow.states.slice();
    if (states.length === 0 && !workflow.explicit && node && node.keyword) {
      states.push(node.keyword);
    }
    if (states.length === 0 && workflow.explicit && file && file.workflow_supported === true) {
      states = ["TODO", "DONE"];
    }
    return { ok: true, states, workflow };
  }

  function compareBoardNodes(left, right) {
    const leftRank = typeof left.rank === "string" && left.rank ? left.rank : null;
    const rightRank = typeof right.rank === "string" && right.rank ? right.rank : null;
    if (leftRank !== null && rightRank !== null && leftRank !== rightRank) {
      return leftRank < rightRank ? -1 : 1;
    }
    if (leftRank !== null && rightRank === null) return -1;
    if (leftRank === null && rightRank !== null) return 1;
    const leftPath = String(left.path || "");
    const rightPath = String(right.path || "");
    if (leftPath !== rightPath) return leftPath < rightPath ? -1 : 1;
    return (Number(left.byte_start) || 0) - (Number(right.byte_start) || 0);
  }

  function workflowIsStandard(workflow) {
    if (!workflow || !workflow.supported) return true;
    const standardActive = ["INBOX", "TODO", "NEXT", "ACTIVE", "WAITING", "SOMEDAY"];
    const standardTerminal = ["DONE", "CANCELLED"];
    if (workflow.active.length === 0 && workflow.terminal.length === 0) return true;
    return (
      workflow.active.every((state) => standardActive.includes(state)) &&
      workflow.terminal.every((state) => standardTerminal.includes(state))
    );
  }

  function boardSectionsForNodes(nodes, files) {
    const list = (Array.isArray(nodes) ? nodes : []).filter(Boolean);
    const fileList = (Array.isArray(files) ? files : []).filter(Boolean);
    const workflows = new Map();
    for (const file of fileList) {
      const path = String(file.path || "");
      if (!path) continue;
      workflows.set(
        path,
        workflowStatesForFile(
          file,
          list.filter((node) => String(node.path || "") === path)
        )
      );
    }
    const workflowValues = Array.from(workflows.values());
    const allStandard =
      workflowValues.length > 0 &&
      workflowValues.every(
        (workflow) => workflow.supported === false || workflow.states.length > 0
      ) &&
      workflowValues.every(workflowIsStandard);
    const labels = [];
    if (allStandard) {
      labels.push(...STANDARD_BOARD_COLUMNS);
    } else {
      const ordered = Array.from(workflows.entries()).sort(([left], [right]) =>
        left < right ? -1 : left > right ? 1 : 0
      );
      for (const [, workflow] of ordered) {
        for (const state of workflow.states) {
          if (!labels.includes(state)) labels.push(state);
        }
      }
      for (const node of list) {
        if (!node.keyword && !labels.includes("NO STATE")) labels.push("NO STATE");
        else if (node.keyword && !labels.includes(node.keyword)) labels.push(String(node.keyword));
      }
    }
    if (labels.length === 0) {
      for (const node of list) {
        const label = node.keyword ? String(node.keyword) : "NO STATE";
        if (!labels.includes(label)) labels.push(label);
      }
    }
    const sections = labels.map((label) => {
      let columnNodes;
      if (allStandard) {
        columnNodes = list
          .filter((node) => boardCategory(node.keyword, node.is_terminal) === label)
          .sort(compareBoardNodes);
      } else {
        columnNodes = list
          .filter((node) =>
            label === "NO STATE" ? !node.keyword : String(node.keyword || "") === label
          )
          .sort(compareBoardNodes);
      }
      return { label, total: columnNodes.length, nodes: columnNodes };
    });
    return sections;
  }

  function boardMovePlan(input) {
    const config = input || {};
    const node = config.node || null;
    const title = node && node.title ? String(node.title) : "(untitled)";
    const columns = (Array.isArray(config.columns) ? config.columns : []).map((column) => ({
      label: column && column.label !== undefined && column.label !== null ? String(column.label) : "",
      nodes: Array.isArray(column && column.nodes) ? column.nodes.filter(Boolean) : [],
    }));
    if (!node) {
      return { kind: "disabled", reason: "Select a card before moving it." };
    }
    if (!node.id || !String(node.id).trim()) {
      return {
        kind: "disabled",
        reason: "This card has no Org ID; board moves are unsupported and no changes were written.",
      };
    }
    const path = String(node.path || "");
    const destLabel =
      config.destinationLabel !== undefined && config.destinationLabel !== null
        ? String(config.destinationLabel)
        : "";
    const destColumn = columns.find((column) => column.label === destLabel) || null;
    if (!destColumn) {
      return { kind: "disabled", reason: `No ${destLabel || "destination"} column is visible in this board.` };
    }
    const sourceKey = nodeKey(node);
    const sourceColumn =
      columns.find((column) => column.nodes.some((candidate) => nodeKey(candidate) === sourceKey)) ||
      columns.find(
        (column) =>
          config.sourceColumnLabel !== undefined &&
          config.sourceColumnLabel !== null &&
          column.label === String(config.sourceColumnLabel)
      ) ||
      null;
    const sourceLabel = sourceColumn ? sourceColumn.label : null;
    const sameColumn = sourceLabel !== null && sourceLabel === destLabel;
    const files = Array.isArray(config.files) ? config.files : [];
    const viewNodes = Array.isArray(config.viewNodes) ? config.viewNodes : [];
    const file = files.find((entry) => entry && String(entry.path || "") === path) || null;
    const pathNodes = viewNodes.filter((entry) => entry && String(entry.path || "") === path);
    const workflow = workflowStatesForFile(file, pathNodes);
    if (!workflow.supported) {
      return {
        kind: "disabled",
        reason: `Cannot move “${title}”: ${path || "this file"} has an unsupported workflow declaration.`,
      };
    }
    const categoryBoard = isStandardCategoryBoard(columns);
    const currentKeyword = typeof node.keyword === "string" ? node.keyword : "";
    const explicitState =
      typeof config.explicitState === "string" && config.explicitState
        ? config.explicitState
        : null;
    let targetState = null;
    let stateChanged = false;
    const validStatesText = workflow.states.length > 0 ? workflow.states.join(", ") : "none";
    if (categoryBoard) {
      if (explicitState) {
        if (
          workflow.explicit &&
          workflow.states.length > 0 &&
          !workflow.states.includes(explicitState)
        ) {
          return {
            kind: "disabled",
            reason: `Cannot move to ${explicitState}: ${path} declares workflow states ${validStatesText}.`,
          };
        }
        targetState = explicitState;
      } else if (boardCategory(currentKeyword, node.is_terminal) === destLabel) {
        targetState = null;
      } else {
        targetState = stateForCategory(workflow, destLabel);
        if (!targetState) {
          return {
            kind: "disabled",
            reason: `Cannot move to ${destLabel}: ${path} declares workflow states ${validStatesText}.`,
          };
        }
        if (
          workflow.explicit &&
          workflow.states.length > 0 &&
          !workflow.states.includes(targetState)
        ) {
          return {
            kind: "disabled",
            reason: `Cannot move to ${destLabel}: ${path} declares workflow states ${validStatesText}.`,
          };
        }
      }
    } else {
      if (destLabel === "NO STATE") {
        return {
          kind: "disabled",
          reason: "Tasks without a workflow state cannot be dropped into a state column.",
        };
      }
      targetState = explicitState || destLabel;
      if (
        workflow.explicit &&
        workflow.states.length > 0 &&
        !workflow.states.includes(targetState)
      ) {
        return {
          kind: "disabled",
          reason: `Cannot move to ${targetState}: ${path} declares workflow states ${validStatesText}.`,
        };
      }
    }
    if (targetState && targetState === currentKeyword) targetState = null;
    stateChanged = Boolean(targetState);
    const revisionForPath =
      typeof config.revisionForPath === "function" ? config.revisionForPath : null;
    const nodeRevision = revisionForPath ? revisionForPath(path) : null;
    if (!nodeRevision) {
      return {
        kind: "disabled",
        reason: "Cannot find the file revision for this card; reload before moving it.",
      };
    }
    const destAll = destColumn.nodes;
    const remaining = destAll.filter((candidate) => nodeKey(candidate) !== sourceKey);
    const requestedIndex = Number.isFinite(Number(config.insertionIndex))
      ? Math.round(Number(config.insertionIndex))
      : remaining.length;
    const insertionIndex = Math.max(0, Math.min(remaining.length, requestedIndex));
    let orderChanged = true;
    if (sameColumn) {
      const originalIndex = destAll.findIndex((candidate) => nodeKey(candidate) === sourceKey);
      orderChanged = originalIndex < 0 || insertionIndex !== originalIndex;
    }
    const commands = [];
    if (stateChanged) {
      commands.push({
        method: "node.set_workflow_state",
        params: {
          id: String(node.id),
          state: targetState,
          expected_revisions: { [path]: nodeRevision },
        },
      });
    }
    const orderingNonManual = Boolean(config.orderingNonManual);
    const orderingLabel =
      config.orderingLabel !== undefined && config.orderingLabel !== null
        ? String(config.orderingLabel)
        : "Priority";
    let rankSkippedReason = null;
    let normalized = false;
    let rank = null;
    let rankMode = null;
    const needsRank = sameColumn ? orderChanged : Boolean(stateChanged) || !sameColumn;
    if (needsRank) {
      if (orderingNonManual) {
        if (stateChanged) {
          rankSkippedReason = `Ordering is ${orderingLabel}; moved without a rank change.`;
        } else {
          return {
            kind: "disabled",
            reason: `Ordering is ${orderingLabel}; rank changes require manual ordering.`,
          };
        }
      } else {
        const prevNode = insertionIndex > 0 ? remaining[insertionIndex - 1] : null;
        const nextNode = insertionIndex < remaining.length ? remaining[insertionIndex] : null;
        const prevRank = prevNode && typeof prevNode.rank === "string" ? prevNode.rank : null;
        const nextRank = nextNode && typeof nextNode.rank === "string" ? nextNode.rank : null;
        let candidate = rankBetween(prevRank, nextRank);
        if (
          candidate &&
          remaining.some(
            (other) =>
              nodeKey(other) !== sourceKey &&
              typeof other.rank === "string" &&
              other.rank === candidate
          )
        ) {
          candidate = null;
        }
        if (candidate) {
          rank = candidate;
          rankMode = "between";
          commands.push({
            method: "node.set_rank",
            params: {
              id: String(node.id),
              rank: candidate,
              expected_revisions: { [path]: nodeRevision },
            },
          });
        } else {
          const filtered = Boolean(config.filtered || config.partial);
          if (filtered) {
            if (stateChanged) {
              rankSkippedReason =
                "Rank recomputation is unavailable while the column is filtered or incomplete; only the state changed.";
            } else {
              return {
                kind: "disabled",
                reason:
                  "Cannot recompute ranks in a filtered or incomplete column; clear filters or reload before reordering.",
              };
            }
          } else {
            const finalOrder = remaining.slice();
            finalOrder.splice(insertionIndex, 0, node);
            const missingId = finalOrder.find((card) => !card.id || !String(card.id).trim());
            if (missingId) {
              if (stateChanged) {
                rankSkippedReason = `Rank normalization is unavailable because “${
                  missingId.title || "(untitled)"
                }” has no Org ID; only the state changed.`;
              } else {
                return {
                  kind: "disabled",
                  reason: `Cannot normalize ranks because “${
                    missingId.title || "(untitled)"
                  }” has no Org ID. Nothing was changed.`,
                };
              }
            } else {
              const ranks = normalizeRanks(finalOrder.length);
              const normCommands = [];
              let missingRevision = null;
              for (let index = 0; index < finalOrder.length; index += 1) {
                const card = finalOrder[index];
                const newRank = ranks[index];
                if (typeof card.rank === "string" && card.rank === newRank) continue;
                const cardRevision = revisionForPath ? revisionForPath(String(card.path || "")) : null;
                if (!cardRevision) {
                  missingRevision = String(card.path || "");
                  break;
                }
                normCommands.push({
                  method: "node.set_rank",
                  params: {
                    id: String(card.id),
                    rank: newRank,
                    expected_revisions: { [String(card.path || "")]: cardRevision },
                  },
                });
              }
              if (missingRevision) {
                if (stateChanged) {
                  rankSkippedReason = `Rank normalization is unavailable because the revision for ${missingRevision} is missing; only the state changed.`;
                } else {
                  return {
                    kind: "disabled",
                    reason: `Cannot normalize ranks because the revision for ${missingRevision} is missing; reload before reordering.`,
                  };
                }
              } else {
                commands.push(...normCommands);
                normalized = true;
                rankMode = "normalized";
              }
            }
          }
        }
      }
    }
    if (commands.length === 0) {
      if (stateChanged) {
        return { kind: "disabled", reason: "Cannot apply this move; the required commands are unavailable." };
      }
      return {
        kind: "noop",
        reason: "No change; the card stays in place.",
        node,
        sourceColumnLabel: sourceLabel,
        destinationColumnLabel: destLabel,
      };
    }
    let positionText;
    if (insertionIndex <= 0) {
      positionText = remaining.length > 0 ? `before “${remaining[0].title || "(untitled)"}”` : "in the empty column";
    } else if (insertionIndex >= remaining.length) {
      positionText =
        remaining.length > 0
          ? `after “${remaining[remaining.length - 1].title || "(untitled)"}”`
          : "in the empty column";
    } else {
      positionText = `between “${remaining[insertionIndex - 1].title || "(untitled)"}” and “${
        remaining[insertionIndex].title || "(untitled)"
      }”`;
    }
    const verb = sameColumn && !stateChanged ? "Reorder" : "Move";
    const targetText = sameColumn && !stateChanged ? `in ${destLabel}` : `to ${destLabel}`;
    let summary = `${verb} “${title}” ${targetText}, ${positionText}.`;
    if (rankingPreviewText(commands)) summary += ` ${rankingPreviewText(commands)}`;
    if (rankSkippedReason) summary += ` ${rankSkippedReason}`;
    return {
      kind: "move",
      node,
      sourceColumnLabel: sourceLabel,
      destinationColumnLabel: destLabel,
      insertionIndex,
      targetState,
      stateChanged,
      rank,
      rankMode,
      rankChanged: commands.some((entry) => entry.method === "node.set_rank"),
      normalized,
      rankSkippedReason,
      commands,
      summary,
      title,
      positionText,
    };
  }

  function rankingPreviewText(commands) {
    const list = Array.isArray(commands) ? commands : [];
    if (list.length === 0) return "";
    if (list.length === 1 && list[0].method === "node.set_rank") {
      return `Rank ${list[0].params.rank}.`;
    }
    const rankCount = list.filter((entry) => entry.method === "node.set_rank").length;
    const stateCount = list.filter((entry) => entry.method === "node.set_workflow_state").length;
    const parts = [];
    if (stateCount > 0) parts.push("state");
    if (rankCount === 1) parts.push("rank");
    else if (rankCount > 1) parts.push(`${rankCount} normalized ranks`);
    return parts.length > 0 ? `Updates ${parts.join(" and ")}.` : "";
  }

  return Object.freeze({
    RANK_ALPHABET,
    RANK_MAX_LENGTH,
    STANDARD_BOARD_COLUMNS,
    STANDARD_CATEGORY_STATES,
    validRank,
    rankBetween,
    normalizeRanks,
    boardCategory,
    workflowStatesForFile,
    isStandardCategoryBoard,
    stateForCategory,
    categoryForState,
    boardStateOptions,
    boardSectionsForNodes,
    boardMovePlan,
    BUILTIN_VIEWS,
    VIEW_TAB_ORDER,
    MY_WORK_TABS,
    SEARCH_SCOPES,
    DISPLAY_PROPERTIES,
    DISABLED_DISPLAY_OPTIONS,
    DISPLAY_GROUP_OPTIONS,
    DISPLAY_SORT_OPTIONS,
    defaultDisplay,
    normalizeDisplay,
    groupCollapseKey,
    nodeCollapseKey,
    isCollapsed,
    toggleCollapsed,
    nodeHierarchy,
    descendantKeys,
    visibleSectionNodes,
    pruneCollapsed,
    displayHasOverrides,
    quoteTerm,
    quoteFilterValue,
    appendFilterToQuery,
    parseRoute,
    parseQueryParams,
    updateUrlQuery,
    builtinRoutePath,
    builtinTabs,
    activeTabId,
    idPath,
    keyPath,
    savedViewPath,
    routeQuerySpec,
    buildViewQueryParams,
    buildSearchParams,
    nodeKey,
    nodeId,
    sourceRevisionFor,
    nodeSelector,
    nodeMatchesSelector,
    findEntryBySelector,
    neighborAfterRemoval,
    nodeToTaskModel,
    timestampIsoDate,
    isoDayDifference,
    compareFocusNodes,
    isTerminalNode,
    focusGroupForNode,
    groupFocusNodes,
    groupDueNodes,
    responseToSections,
    responseNodes,
    validateSavedViewLabel,
    priorityLabel,
    stateLabel,
    groupedRelations,
    detailToModel,
    peekModel,
    hasRepeaterTimestamp,
    normalizeWorkflowInfo,
    resolveLifecycle,
    byteSegments,
    hitModel,
    normalizeVaultStorageKey,
    capabilitiesSupportPaged,
    isMissingMethod,
    isSnapshotUnsupported,
    createDataSource,
    limitFrom,
    errorDetailText,
    diagnosticsSummary,
  });
});
