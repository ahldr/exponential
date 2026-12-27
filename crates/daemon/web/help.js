"use strict";

(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(
      require("./commands.js"),
      require("./keys.js"),
      require("./palette.js")
    );
  } else {
    root.ExponentialHelp = factory(
      root.ExponentialCommands,
      root.ExponentialKeys,
      root.ExponentialPalette
    );
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (Commands, Keys, Palette) {
  const SKIPPED_SECTIONS = new Set(["Palette", "Modal"]);

  function platformMatch(platforms, platform) {
    if (!platforms || platforms.length === 0) return true;
    return platforms.some(
      (entry) => entry === platform || (entry === "non-mac" && platform !== "mac")
    );
  }

  function buildHelpModel(config) {
    const settings = config || {};
    const registry = settings.registry || Commands.createRegistry();
    const keymap =
      settings.keymap ||
      Keys.createKeymap({ registry, platform: settings.platform || "mac" });
    const platform = settings.platform || keymap.platform || "mac";
    const context = settings.context || {};
    const effective = keymap.effective();
    const documentValue = keymap.exportDocument();

    const groups = [];
    const groupByTitle = new Map();
    const disabled = [];
    const allEntries = [];
    const layerKeys = [];

    for (const command of registry.commands) {
      if (command.fixed && command.bindings.length > 0 && SKIPPED_SECTIONS.has(command.section)) {
        for (const binding of command.bindings) {
          layerKeys.push({
            section: command.section,
            commandId: command.id,
            keys: Keys.formatChord(binding.chord, platform),
            action: command.title,
          });
        }
      }
      if (SKIPPED_SECTIONS.has(command.section)) continue;
      if (command.fixed) continue;
      if (command.hiddenFromPalette && command.bindings.length === 0) continue;
      const bindings = effective.filter((entry) => entry.commandId === command.id);
      const activeMode = context.mode === "visual" ? "visual" : "normal";
      const platformBindings = bindings.filter((binding) =>
        platformMatch(binding.platforms, platform)
      );
      const applicableBindings = platformBindings.filter(
        (binding) => !binding.mode || binding.mode === activeMode
      );
      const fallbackBindings =
        applicableBindings.length === 0 && command.bindings.length > 0
          ? command.bindings
              .filter(
                (binding) =>
                  platformMatch(binding.platforms, platform) &&
                  (!binding.mode || binding.mode === activeMode)
              )
              .map((binding) => ({ scope: binding.scope }))
          : [];
      const warnings = [];
      const keys = [];
      for (const binding of bindings) {
        if (!platformMatch(binding.platforms, platform)) continue;
        const label = Keys.formatChord(binding.chord, platform);
        keys.push(binding.functional ? label : `${label} (non-functional)`);
        for (const warning of binding.warnings) {
          warnings.push({
            code: warning.code,
            message: warning.message,
            chord: binding.chord,
            fallback: warning.fallback || null,
            scope: binding.scope,
          });
        }
      }
      const status = Commands.commandStatus(command, context);
      const entry = {
        commandId: command.id,
        title: command.title,
        section: command.section,
        aliases: command.aliases.slice(),
        keys,
        keysLabel: keys.length > 0 ? keys.join(" / ") : command.bindings.length > 0 ? "Unbound" : "No binding",
        mapped: keys.length > 0,
        status,
        enabled: status.enabled,
        reason: status.reason,
        destructive: command.destructive,
        sharedDomain: command.sharedDomain,
        source: bindings.some((binding) => binding.source === "custom")
          ? "custom"
          : bindings.length > 0
            ? "default"
            : "none",
        bindingless: command.bindings.length === 0,
        scopes: Array.from(
          new Set(
            applicableBindings.concat(fallbackBindings).map((binding) => binding.scope)
          )
        ),
        warnings,
      };
      allEntries.push(entry);
      if (!groupByTitle.has(command.section)) {
        const group = { id: `help-${groups.length}`, title: command.section, entries: [] };
        groupByTitle.set(command.section, group);
        groups.push(group);
      }
      groupByTitle.get(command.section).entries.push(entry);
      if (!status.enabled) {
        disabled.push({
          commandId: command.id,
          title: command.title,
          keys: entry.keys,
          keysLabel: entry.keysLabel,
          reason: status.reason || "Command is unavailable.",
          applicable: status.applicable,
        });
      }
    }

    const model = {
      title: "Keyboard help",
      layoutTag: keymap.layoutTag,
      platform,
      groups,
      entries: allEntries,
      disabled,
      contextNotes: Commands.CONTEXT_NOTES.map((note) => ({ ...note })),
      fixedKeys: Commands.FIXED_KEYS.map((entry) => ({ ...entry })),
      layerKeys,
      remap: {
        label: "Remap shortcuts",
        entry: "Keyboard help → Remap shortcuts",
        detail:
          "Device-local for this vault profile. Layout en-US. Open Remap shortcuts to edit bindings, resolve conflicts, or import/export JSON. :map and :unmap change only the current session until you choose Save to this device, and Reset all clears the saved map. The vault is never written.",
        persistence: "session-until-saved",
        layoutTag: keymap.layoutTag,
        singleKeyNavigation: keymap.isSingleKeyNavigationEnabled(),
        customCount: documentValue.custom.length,
        unmappedCount: documentValue.unmapped.length,
      },
      browserConflicts: Commands.BROWSER_RESERVED.map((entry) => ({
        chord: entry.chord,
        formatted: Keys.formatChord(entry.chord, platform),
        reason: entry.reason,
        fallback: entry.fallback,
      })),
      browserFallbacks: Commands.BROWSER_FALLBACKS.map((entry) => ({
        chord: entry.chord,
        formatted: Keys.formatChord(entry.chord, platform),
        note: entry.note,
      })),
      totalCommands: allEntries.length,
    };
    return model;
  }

  function filterHelp(model, rawQuery) {
    const query = String(rawQuery === undefined || rawQuery === null ? "" : rawQuery).slice(0, 120);
    const needle = query.trim();
    if (!needle) {
      return {
        ...model,
        query: "",
        totalMatches: model.entries.length,
        noMatches: false,
      };
    }
    const matches = (text) => Palette.scoreText(text, needle) !== null;
    const matchesEntry = (entry) =>
      matches(entry.title) ||
      matches(entry.commandId) ||
      matches(entry.keysLabel) ||
      (entry.reason && matches(entry.reason)) ||
      (entry.aliases || []).some((alias) => matches(alias));

    const groups = [];
    let totalMatches = 0;
    for (const group of model.groups) {
      const entries = group.entries.filter(matchesEntry);
      if (entries.length > 0) {
        groups.push({ ...group, entries });
        totalMatches += entries.length;
      }
    }
    const disabled = model.disabled.filter(
      (entry) =>
        matches(entry.title) ||
        matches(entry.commandId) ||
        matches(entry.keysLabel) ||
        matches(entry.reason)
    );
    const contextNotes = model.contextNotes.filter(
      (note) => matches(note.key) || matches(note.note)
    );
    const fixedKeys = model.fixedKeys.filter(
      (entry) => matches(entry.keys) || matches(entry.action)
    );
    const layerKeys = model.layerKeys.filter(
      (entry) => matches(entry.keys) || matches(entry.action) || matches(entry.section)
    );
    const browserConflicts = model.browserConflicts.filter(
      (entry) =>
        matches(entry.chord) ||
        matches(entry.formatted) ||
        matches(entry.reason) ||
        matches(entry.fallback)
    );
    const browserFallbacks = model.browserFallbacks.filter(
      (entry) => matches(entry.chord) || matches(entry.formatted) || matches(entry.note)
    );
    const remap = matches(model.remap.label) || matches(model.remap.detail)
      ? model.remap
      : {
          ...model.remap,
          customCount: 0,
          unmappedCount: 0,
        };
    const extraMatches =
      disabled.filter(
        (entry) =>
          !groups.some((group) =>
            group.entries.some((item) => item.commandId === entry.commandId)
          )
      ).length;
    const total = totalMatches + extraMatches;
    return {
      ...model,
      query: needle,
      groups,
      disabled,
      contextNotes,
      fixedKeys,
      layerKeys,
      browserConflicts,
      browserFallbacks,
      remap,
      totalMatches: total,
      noMatches: total === 0,
    };
  }

  function remapEntryText(model) {
    const remap = model.remap;
    const preference = remap.singleKeyNavigation ? "Single-key navigation on" : "Single-key navigation off";
    return `${remap.entry} — ${remap.detail} ${preference}; ${remap.customCount} custom, ${remap.unmappedCount} unmapped.`;
  }

  function commandSearchScore(entry, needle) {
    if (!needle) return 0;
    const fields = [
      entry.title,
      entry.commandId,
      ...(entry.aliases || []),
      ...(entry.keys || []),
      entry.section,
      entry.reason || "",
    ];
    let best = null;
    for (const field of fields) {
      const score = Palette.scoreText(field, needle);
      if (score !== null && (best === null || score < best)) best = score;
    }
    return best;
  }

  function searchHelpCommands(model, rawQuery, options) {
    const config = options || {};
    const query = String(rawQuery === undefined || rawQuery === null ? "" : rawQuery).slice(0, 120);
    const needle = query.trim();
    const scopeSet =
      Array.isArray(config.scopes) && config.scopes.length > 0 ? new Set(config.scopes) : null;
    const entries = [];
    for (const entry of model.entries || []) {
      if (scopeSet) {
        const scopes = entry.scopes && entry.scopes.length > 0 ? entry.scopes : [];
        const include =
          entry.bindingless || scopes.some((scope) => scopeSet.has(scope));
        if (!include) continue;
      }
      const score = commandSearchScore(entry, needle);
      if (needle && score === null) continue;
      entries.push({ entry, score: score === null ? 0 : score });
    }
    entries.sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      const enabledDiff = (a.entry.enabled ? 0 : 1) - (b.entry.enabled ? 0 : 1);
      if (enabledDiff !== 0) return enabledDiff;
      const titleDiff = a.entry.title.length - b.entry.title.length;
      if (titleDiff !== 0) return titleDiff;
      const alpha = Palette.foldText(a.entry.title).localeCompare(Palette.foldText(b.entry.title));
      if (alpha !== 0) return alpha;
      return a.entry.commandId.localeCompare(b.entry.commandId);
    });
    const results = entries.map((item) => item.entry);
    return {
      query: needle,
      total: results.length,
      entries: results,
      noMatches: Boolean(needle) && results.length === 0,
      message:
        Boolean(needle) && results.length === 0 ? `No shortcuts match “${query.trim()}”` : null,
    };
  }

  return Object.freeze({
    buildHelpModel,
    filterHelp,
    remapEntryText,
    searchHelpCommands,
  });
});
