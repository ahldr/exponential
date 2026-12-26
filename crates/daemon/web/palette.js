"use strict";

(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(require("./commands.js"), require("./keys.js"));
  } else {
    root.ExponentialPalette = factory(root.ExponentialCommands, root.ExponentialKeys);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (Commands, Keys) {
  const SECTION_ORDER = ["Actions", "Create", "Navigate", "View", "Device"];
  const MAX_QUERY_LENGTH = 120;
  const MAX_RECENTS = 10;
  const MAX_ROWS_PER_SECTION = 8;
  const MAX_PAGES = 3;
  const FOOTER_CONTROLS = ["palette-footer", "palette-close"];
  const ENTITY_PREFIXES = [
    { prefix: "i ", kind: "tasks", label: "Tasks" },
    { prefix: "p ", kind: "projects", label: "Projects" },
    { prefix: "g ", kind: "goals", label: "Goals" },
    { prefix: "n ", kind: "notes", label: "Notes" },
    { prefix: "v ", kind: "views", label: "Views" },
    { prefix: "f ", kind: "favorites", label: "Favorites" },
    { prefix: "t ", kind: "tags", label: "Tags" },
  ];

  function foldText(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  }

  function parsePaletteQuery(rawInput) {
    const raw = String(rawInput === undefined || rawInput === null ? "" : rawInput);
    const clipped = raw.slice(0, MAX_QUERY_LENGTH);
    const truncated = raw.length > MAX_QUERY_LENGTH;
    if (clipped.startsWith(">")) {
      const query = clipped.slice(1).trim();
      return {
        raw: clipped,
        truncated,
        commandsOnly: true,
        entityScope: null,
        query,
      };
    }
    for (const entry of ENTITY_PREFIXES) {
      if (clipped.startsWith(entry.prefix)) {
        const term = clipped.slice(entry.prefix.length);
        return {
          raw: clipped,
          truncated,
          commandsOnly: false,
          entityScope: { kind: entry.kind, label: entry.label, term },
          query: clipped.trim(),
        };
      }
    }
    return {
      raw: clipped,
      truncated,
      commandsOnly: false,
      entityScope: null,
      query: clipped.trim(),
    };
  }

  function scoreText(text, needle) {
    if (!needle) return 0;
    const haystack = foldText(text);
    const target = foldText(needle);
    if (!haystack || !target) return null;
    if (haystack === target) return 0;
    if (haystack.startsWith(target)) return 1;
    const words = haystack.split(/[^a-z0-9]+/).filter(Boolean);
    if (words.some((word) => word.startsWith(target))) return 2;
    if (haystack.includes(target)) return 3;
    let index = 0;
    for (const char of haystack) {
      if (char === target[index]) index += 1;
      if (index === target.length) return 4;
    }
    return null;
  }

  function commandScore(command, needle) {
    if (!needle) return 0;
    const fields = [command.title, command.id, ...(command.aliases || [])];
    let best = null;
    for (const field of fields) {
      const score = scoreText(field, needle);
      if (score !== null && (best === null || score < best)) best = score;
    }
    return best;
  }

  function paletteSectionFor(command) {
    if (command.paletteSection) return command.paletteSection;
    if (command.section === "Create") return "Create";
    if (command.section === "Navigation" || command.section === "Triage") return "Navigate";
    if (command.section === "Views" || command.section === "Help" || command.section === "Global") return "View";
    return "Actions";
  }

  function keysLabelFor(command, keymap, platform) {
    if (!keymap || !command) return "";
    const bindings = keymap
      .findEffective({ scopes: null, mode: "normal", layout: null, platform })
      .filter((entry) => entry.commandId === command.id);
    const labels = [];
    for (const binding of bindings) {
      if (!binding.functional) continue;
      const label = Keys.formatChord(binding.chord, platform || keymap.platform);
      if (label && !labels.includes(label)) labels.push(label);
    }
    return labels.join(" / ");
  }

  function buildPaletteResults(config) {
    const settings = config || {};
    const registry = settings.registry;
    const keymap = settings.keymap;
    const context = settings.context || {};
    const platform = settings.platform || (keymap && keymap.platform) || "mac";
    const parsed = parsePaletteQuery(settings.input || "");
    const recents = Array.isArray(settings.recents)
      ? Array.from(new Set(settings.recents)).slice(0, MAX_RECENTS)
      : [];
    if (parsed.entityScope) {
      return {
        parsed,
        query: parsed.query,
        entityScope: parsed.entityScope,
        sections: [],
        visibleItems: [],
        total: 0,
        noMatches: false,
        message: null,
        fallbackCreate: null,
        truncated: parsed.truncated,
      };
    }
    const needle = parsed.query;
    const commands = registry.commands.filter((command) => !command.hiddenFromPalette && !command.fixed);
    const entries = [];
    const recencyIndex = new Map(recents.map((id, index) => [id, index]));
    for (const command of commands) {
      const status = Commands.commandStatus(command, context);
      if (!status.applicable) continue;
      const score = needle ? commandScore(command, needle) : 0;
      if (needle && score === null) continue;
      if (!needle && !status.applicable && !recents.includes(command.id)) continue;
      entries.push({
        command,
        status,
        score,
        paletteSection: paletteSectionFor(command),
        keys: keysLabelFor(command, keymap, platform),
        recency: recencyIndex.has(command.id) ? recencyIndex.get(command.id) : Number.MAX_SAFE_INTEGER,
      });
    }
    const compareEntries = (a, b) => {
      const enabledDiff = (a.status.enabled ? 0 : 1) - (b.status.enabled ? 0 : 1);
      if (enabledDiff !== 0) return enabledDiff;
      if (a.score !== b.score) return a.score - b.score;
      if (a.recency !== b.recency) return a.recency - b.recency;
      const titleDiff = a.command.title.length - b.command.title.length;
      if (titleDiff !== 0) return titleDiff;
      const alpha = foldText(a.command.title).localeCompare(foldText(b.command.title));
      if (alpha !== 0) return alpha;
      return a.command.id.localeCompare(b.command.id);
    };

    const sections = [];
    const visibleItems = [];
    const addSection = (label, sectionEntries) => {
      if (sectionEntries.length === 0) return;
      const sorted = sectionEntries.slice().sort(compareEntries);
      const rows = sorted.slice(0, MAX_ROWS_PER_SECTION);
      const section = {
        id: `palette-section-${sections.length}`,
        label,
        moreCount: sorted.length - rows.length,
        items: [],
      };
      for (const entry of rows) {
        const id = `palette-option-${visibleItems.length}`;
        const item = {
          id,
          commandId: entry.command.id,
          title: entry.command.title,
          section: label,
          keys: entry.keys,
          aliases: entry.command.aliases,
          enabled: entry.status.enabled,
          applicable: entry.status.applicable,
          reason: entry.status.reason,
          destructive: entry.command.destructive,
          reservedWarning: null,
        };
        if (keymap) {
          const bindings = keymap
            .effective()
            .filter((binding) => binding.commandId === entry.command.id && !binding.functional);
          if (bindings.length > 0 && bindings[0].warnings.length > 0) {
            item.reservedWarning = bindings[0].warnings[0].message;
          }
        }
        section.items.push(item);
        visibleItems.push(item);
      }
      sections.push(section);
    };

    if (!needle) {
      const recentEntries = [];
      const seenRecents = new Set();
      for (const id of recents) {
        if (seenRecents.has(id)) continue;
        seenRecents.add(id);
        const command = registry.get(id);
        if (!command || command.hiddenFromPalette || command.fixed) continue;
        const status = Commands.commandStatus(command, context);
        if (!status.applicable) continue;
        recentEntries.push({
          command,
          status,
          score: 0,
          paletteSection: "Recent",
          keys: keysLabelFor(command, keymap, platform),
          recency: recencyIndex.get(id),
        });
      }
      addSection("Recent", recentEntries);
      const recentIds = new Set(recentEntries.map((entry) => entry.command.id));
      for (const sectionName of SECTION_ORDER) {
        addSection(
          sectionName,
          entries.filter((entry) => entry.paletteSection === sectionName && !recentIds.has(entry.command.id))
        );
      }
    } else {
      for (const sectionName of SECTION_ORDER) {
        addSection(
          sectionName,
          entries.filter((entry) => entry.paletteSection === sectionName)
        );
      }
    }

    let fallbackCreate = null;
    if (visibleItems.length === 0 && needle) {
      const create = registry.get("node.create");
      if (create) {
        const status = Commands.commandStatus(create, context);
        if (status.applicable && status.enabled) {
          fallbackCreate = {
            id: "palette-option-create",
            commandId: create.id,
            title: create.title,
            section: "Create",
            keys: keysLabelFor(create, keymap, platform),
            enabled: true,
            applicable: true,
            reason: null,
            destructive: false,
          };
        }
      }
    }

    return {
      parsed,
      query: parsed.query,
      entityScope: null,
      sections,
      visibleItems,
      total: visibleItems.length,
      noMatches: Boolean(needle) && visibleItems.length === 0,
      message:
        Boolean(needle) && visibleItems.length === 0
          ? `No commands match “${parsed.raw.trim()}”`
          : null,
      fallbackCreate,
      truncated: parsed.truncated,
    };
  }

  function createPaletteModel(config) {
    const settings = config || {};
    const registry = settings.registry || Commands.createRegistry();
    const keymap = settings.keymap || Keys.createKeymap({ registry, platform: settings.platform || "mac" });
    const platform = settings.platform || keymap.platform || "mac";
    const getContext = typeof settings.getContext === "function" ? settings.getContext : () => ({});
    const onAnnounce = typeof settings.onAnnounce === "function" ? settings.onAnnounce : () => undefined;
    const onClose = typeof settings.onClose === "function" ? settings.onClose : () => undefined;
    const pageForCommand = typeof settings.pageForCommand === "function" ? settings.pageForCommand : null;

    const state = {
      open: false,
      loading: false,
      commandLine: false,
      pages: [],
      recents: Array.isArray(settings.recents) ? settings.recents.slice(0, MAX_RECENTS) : [],
      lastAnnouncement: "",
      lastResults: null,
      footerFocus: null,
    };

    function currentPage() {
      return state.pages.length ? state.pages[state.pages.length - 1] : null;
    }

    function computeResults() {
      const page = currentPage();
      if (!page) {
        state.lastResults = {
          parsed: parsePaletteQuery(""),
          query: "",
          entityScope: null,
          sections: [],
          visibleItems: [],
          total: 0,
          noMatches: false,
          message: null,
          fallbackCreate: null,
          truncated: false,
        };
        return state.lastResults;
      }
      if (page.items) {
        const sortKey = page.query ? page.query : "";
        const items = page.items
          .filter((entry) => {
            if (!sortKey) return true;
            return commandScore({ title: entry.title, id: entry.id, aliases: entry.aliases || [] }, sortKey) !== null;
          })
          .map((entry, index) => ({
            id: `palette-option-${index}`,
            commandId: entry.commandId || null,
            title: entry.title,
            section: page.title,
            keys: entry.keys || "",
            aliases: entry.aliases || [],
            enabled: entry.enabled !== false,
            applicable: true,
            reason: entry.reason || null,
            destructive: Boolean(entry.destructive),
            reservedWarning: entry.reservedWarning || null,
            raw: entry,
          }));
        const rows = items.slice(0, MAX_ROWS_PER_SECTION);
        const results = {
          parsed: parsePaletteQuery(page.query),
          query: page.query,
          entityScope: null,
          sections: rows.length
            ? [{ id: "palette-section-0", label: page.title, moreCount: items.length - rows.length, items: rows }]
            : [],
          visibleItems: rows,
          total: rows.length,
          noMatches: false,
          message: null,
          fallbackCreate: null,
          truncated: false,
        };
        state.lastResults = results;
        return results;
      }
      const results = buildPaletteResults({
        registry,
        keymap,
        context: getContext(),
        input: page.query,
        recents: state.recents,
        platform,
      });
      state.lastResults = results;
      return results;
    }

    function announce(message) {
      if (!message) return;
      state.lastAnnouncement = message;
      onAnnounce(message);
    }

    function clampActive() {
      const page = currentPage();
      if (!page) return;
      const results = state.lastResults;
      const count = results ? results.visibleItems.length : 0;
      if (count === 0) {
        page.activeIndex = -1;
        return;
      }
      if (page.activeIndex < 0 || page.activeIndex >= count) page.activeIndex = 0;
    }

    function refresh(options) {
      const config = options || {};
      const results = computeResults();
      clampActive();
      if (config.announceCount) {
        if (results.entityScope) {
          announce(`Search ${results.entityScope.label} for “${results.entityScope.term}”.`);
        } else if (results.noMatches) {
          announce(results.message);
        } else {
          const suffix = results.total === 1 ? "command" : "commands";
          announce(`${results.total} ${suffix}.`);
        }
      }
      return results;
    }

    function open(options) {
      const config = options || {};
      state.open = true;
      state.loading = false;
      state.commandLine = Boolean(config.commandLine);
      state.footerFocus = null;
      const query = config.query ? String(config.query).slice(0, MAX_QUERY_LENGTH) : "";
      state.pages = [
        {
          id: "root",
          title: state.commandLine ? "Command line" : "Commands",
          query,
          activeIndex: 0,
          footerIndex: -1,
        },
      ];
      refresh({ announceCount: true });
      return snapshot();
    }

    function close(reason) {
      if (!state.open) return { kind: "noop" };
      state.open = false;
      state.loading = false;
      state.pages = [];
      state.footerFocus = null;
      state.lastResults = computeResults();
      onClose({ reason: reason || "close" });
      return { kind: "closed", reason: reason || "close" };
    }

    function setQuery(query) {
      const page = currentPage();
      if (!page) return null;
      page.query = String(query === undefined || query === null ? "" : query).slice(0, MAX_QUERY_LENGTH);
      page.activeIndex = 0;
      page.footerIndex = -1;
      state.footerFocus = null;
      return refresh({ announceCount: true });
    }

    function move(delta, options) {
      const config = options || {};
      const page = currentPage();
      if (!page) return null;
      const results = state.lastResults || computeResults();
      const count = results.visibleItems.length;
      if (count === 0) return null;
      const previous = page.activeIndex;
      let next = previous + delta;
      if (config.wrap) {
        next = ((next % count) + count) % count;
      } else {
        next = Math.max(0, Math.min(count - 1, next));
      }
      page.activeIndex = next;
      const item = results.visibleItems[next];
      if (item && !item.enabled && item.reason) {
        state.lastAnnouncement = item.reason;
      }
      return item;
    }

    function pageBy(delta) {
      return move(delta * 5);
    }

    function activeItem() {
      const page = currentPage();
      if (!page) return null;
      const results = state.lastResults || computeResults();
      if (page.activeIndex < 0 || page.activeIndex >= results.visibleItems.length) return null;
      return results.visibleItems[page.activeIndex];
    }

    function setFocusControl(control) {
      const page = currentPage();
      if (!page) return null;
      if (!control || control === "palette-input") {
        page.footerIndex = -1;
        state.footerFocus = null;
        return null;
      }
      const index = FOOTER_CONTROLS.indexOf(control);
      page.footerIndex = index;
      state.footerFocus = index >= 0 ? control : null;
      return state.footerFocus;
    }

    function recordRecent(commandId) {
      if (!commandId) return;
      state.recents = [commandId, ...state.recents.filter((entry) => entry !== commandId)].slice(0, MAX_RECENTS);
    }

    function pushPage(pageConfig) {
      if (!state.open) return { ok: false, kind: "noop", reason: "Palette is closed." };
      if (state.pages.length >= MAX_PAGES) {
        const message = `Maximum picker depth is ${MAX_PAGES}.`;
        announce(message);
        return { ok: false, kind: "refused", reason: message, depth: state.pages.length };
      }
      const parent = currentPage();
      const page = {
        id: pageConfig.id || `page-${state.pages.length}`,
        title: pageConfig.title || "Picker",
        query: "",
        activeIndex: 0,
        footerIndex: -1,
        items: Array.isArray(pageConfig.items) ? pageConfig.items.map((item) => ({ ...item })) : null,
        commandId: pageConfig.commandId || null,
      };
      state.pages.push(page);
      state.footerFocus = null;
      refresh({ announceCount: true });
      return {
        ok: true,
        kind: "pushed",
        depth: state.pages.length,
        parentQuery: parent ? parent.query : "",
        page,
      };
    }

    function popPage() {
      if (!state.open || state.pages.length <= 1) {
        return { kind: "noop", popped: false };
      }
      const popped = state.pages.pop();
      state.footerFocus = null;
      refresh();
      const page = currentPage();
      announce(`Returned to ${page.title}.`);
      return { kind: "popped", popped: true, page, depth: state.pages.length };
    }

    function accept() {
      if (!state.open) return { kind: "noop" };
      if (state.loading) {
        const reason = "Results are loading; wait before running a command.";
        announce(reason);
        return { kind: "noop", loading: true, reason };
      }
      const page = currentPage();
      const item = activeItem();
      if (!item || !page) {
        const reason = "No command is active.";
        announce(reason);
        return { kind: "noop", reason };
      }
      if (!item.enabled) {
        const reason = item.reason || "This command is unavailable.";
        announce(reason);
        return { kind: "disabled", commandId: item.commandId, reason, announced: reason };
      }
      if (page.items && !item.commandId) {
        return { kind: "item", item: item.raw || item };
      }
      const commandId = item.commandId;
      const command = registry.get(commandId);
      if (pageForCommand && command) {
        const nextPage = pageForCommand(command, getContext());
        if (nextPage) {
          const pushed = pushPage(nextPage);
          if (pushed.ok) return { kind: "page", page: pushed.page, depth: pushed.depth };
          return pushed;
        }
      }
      recordRecent(commandId);
      state.open = false;
      state.pages = [];
      state.footerFocus = null;
      state.lastResults = {
        parsed: parsePaletteQuery(""),
        query: "",
        entityScope: null,
        sections: [],
        visibleItems: [],
        total: 0,
        noMatches: false,
        message: null,
        fallbackCreate: null,
        truncated: false,
      };
      onClose({ reason: "command", commandId });
      return { kind: "command", commandId, command };
    }

    function escape() {
      if (!state.open) return { kind: "noop" };
      if (state.pages.length > 1) {
        return popPage();
      }
      return close("escape");
    }

    function backspace() {
      if (!state.open) return { kind: "noop" };
      const page = currentPage();
      if (!page) return { kind: "noop" };
      if (page.query.length === 0) {
        if (state.pages.length > 1) return popPage();
        return { kind: "noop", root: true };
      }
      page.query = page.query.slice(0, -1);
      page.activeIndex = 0;
      refresh({ announceCount: false });
      return { kind: "edited", query: page.query };
    }

    function uniqueCompletion() {
      const page = currentPage();
      const results = state.lastResults || computeResults();
      if (!page || !page.query) return null;
      const needle = foldText(page.query);
      const matches = results.visibleItems.filter(
        (item) => item.enabled && foldText(item.title).startsWith(needle)
      );
      if (matches.length !== 1) return null;
      return matches[0];
    }

    function tab(options) {
      const config = options || {};
      if (!state.open) return { kind: "noop" };
      const page = currentPage();
      if (!page) return { kind: "noop" };
      const completion = uniqueCompletion();
      if (completion && !config.reverse) {
        page.query = completion.title.slice(0, MAX_QUERY_LENGTH);
        page.activeIndex = 0;
        refresh({ announceCount: true });
        return { kind: "completed", completion: completion.title, query: page.query };
      }
      if (config.reverse) {
        if (page.footerIndex < 0) page.footerIndex = FOOTER_CONTROLS.length - 1;
        else page.footerIndex = (page.footerIndex - 1 + FOOTER_CONTROLS.length) % FOOTER_CONTROLS.length;
      } else if (page.footerIndex < 0) {
        page.footerIndex = 0;
      } else {
        page.footerIndex = (page.footerIndex + 1) % FOOTER_CONTROLS.length;
      }
      state.footerFocus = FOOTER_CONTROLS[page.footerIndex];
      return { kind: "footer", control: state.footerFocus, index: page.footerIndex };
    }

    function setLoading(loading) {
      state.loading = Boolean(loading);
      return state.loading;
    }

    function snapshot() {
      const page = currentPage();
      const results = state.lastResults || computeResults();
      const item = activeItem();
      return {
        open: state.open,
        loading: state.loading,
        commandLine: state.commandLine,
        page: page ? { ...page } : null,
        depth: state.pages.length,
        title: page ? page.title : "",
        query: page ? page.query : "",
        activeIndex: page ? page.activeIndex : -1,
        activeItem: item,
        footerControl: state.footerFocus,
        recents: state.recents.slice(),
        results,
        lastAnnouncement: state.lastAnnouncement,
      };
    }

    function getAria() {
      const item = activeItem();
      const page = currentPage();
      return {
        role: "combobox",
        ariaExpanded: state.open ? "true" : "false",
        ariaControls: "palette-listbox",
        ariaActivedescendant: item ? item.id : "",
        ariaAutocomplete: "list",
        activeOptionId: item ? item.id : null,
        footerControl: state.footerFocus,
        query: page ? page.query : "",
      };
    }

    return {
      open,
      close,
      setQuery,
      move,
      pageBy,
      accept,
      escape,
      backspace,
      pushPage,
      popPage,
      tab,
      setLoading,
      setFocusControl,
      recordRecent,
      refresh,
      snapshot,
      getAria,
      activeItem,
      getRecents: () => state.recents.slice(),
      getState: () => state,
      _computeResults: computeResults,
    };
  }

  return Object.freeze({
    MAX_QUERY_LENGTH,
    MAX_RECENTS,
    MAX_ROWS_PER_SECTION,
    MAX_PAGES,
    FOOTER_CONTROLS,
    SECTION_ORDER,
    foldText,
    parsePaletteQuery,
    scoreText,
    commandScore,
    paletteSectionFor,
    keysLabelFor,
    buildPaletteResults,
    createPaletteModel,
  });
});
