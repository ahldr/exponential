"use strict";

(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory(
      require("./commands.js"),
      require("./keys.js"),
      require("./help.js")
    );
  } else {
    root.ExponentialRemap = factory(
      root.ExponentialCommands,
      root.ExponentialKeys,
      root.ExponentialHelp
    );
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (Commands, Keys, Help) {
  const STORAGE_PREFIX = "exponential.web.keymap.";
  const STORAGE_SCHEMA = "exponential.web.keymap";
  const STORAGE_SCHEMA_VERSION = 1;
  const LEGACY_GLOBAL_KEY = "exponential.web.keymap";
  const EXPORT_FILENAME = "exponential-keymap.json";
  const MAX_QUERY_LENGTH = 120;
  const KNOWN_SCOPES = Object.keys(Commands.SCOPE_ORDER);

  const SCOPE_LABELS = Object.freeze({
    palette: "Palette",
    help: "Help",
    modal: "Dialogs",
    editor: "Editor",
    triage: "Triage",
    inbox: "Notification inbox",
    task: "Task detail & Peek",
    bulk: "Bulk selection",
    view: "List, board & outline",
    global: "Global",
  });

  const CONTEXT_PRESETS = Object.freeze([
    { id: "all", label: "All contexts", scopes: null },
    { id: "global", label: "Global", scopes: ["global"] },
    { id: "view", label: "List, board & outline", scopes: ["view", "bulk", "global"] },
    { id: "task", label: "Task detail & Peek", scopes: ["task", "bulk", "global"] },
    { id: "triage", label: "Triage", scopes: ["triage", "view", "global"] },
    { id: "inbox", label: "Notification inbox", scopes: ["inbox", "view", "global"] },
    { id: "editor", label: "Editor", scopes: ["editor", "global"] },
    { id: "palette", label: "Command palette", scopes: ["palette"] },
    { id: "help", label: "Keyboard help", scopes: ["help"] },
    { id: "modal", label: "Dialogs", scopes: ["modal"] },
  ]);

  function normalizeVaultKey(vault) {
    return String(vault || "default").replace(/[^a-zA-Z0-9._-]/g, "_");
  }

  function keymapStorageKey(vault) {
    return STORAGE_PREFIX + normalizeVaultKey(vault);
  }

  function scopeLabel(scope) {
    return SCOPE_LABELS[scope] || scope || "Global";
  }

  function contextPreset(contextId) {
    return CONTEXT_PRESETS.find((preset) => preset.id === contextId) || CONTEXT_PRESETS[0];
  }

  function contextsForScopes(scopes) {
    const scopeSet = new Set(Array.isArray(scopes) ? scopes : []);
    return CONTEXT_PRESETS.filter(
      (preset) =>
        preset.id !== "all" &&
        preset.scopes &&
        Array.from(scopeSet).every((scope) => preset.scopes.includes(scope))
    ).map((preset) => preset.id);
  }

  function parseStoredKeymap(raw, fileName) {
    const name = fileName || "keymap.json";
    let value = raw;
    if (typeof raw === "string") {
      try {
        value = JSON.parse(raw);
      } catch (error) {
        return {
          ok: false,
          errors: [
            {
              context: name,
              code: "invalid-json",
              message: `Invalid JSON in ${name}: ${error.message}`,
            },
          ],
        };
      }
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return {
        ok: false,
        errors: [
          {
            context: name,
            code: "invalid-document",
            message: `${name}: keymap must be a JSON object.`,
          },
        ],
      };
    }
    if (Object.prototype.hasOwnProperty.call(value, "schema")) {
      if (value.schema !== STORAGE_SCHEMA) {
        return {
          ok: false,
          errors: [
            {
              context: name,
              code: "invalid-schema",
              message: `${name}: unsupported keymap storage schema ${JSON.stringify(value.schema)}.`,
            },
          ],
        };
      }
      if (value.schemaVersion !== STORAGE_SCHEMA_VERSION) {
        return {
          ok: false,
          errors: [
            {
              context: name,
              code: "unsupported-schema-version",
              message: `${name}: unsupported keymap storage schema version ${JSON.stringify(value.schemaVersion)}.`,
            },
          ],
        };
      }
      if (!value.document || typeof value.document !== "object" || Array.isArray(value.document)) {
        return {
          ok: false,
          errors: [
            {
              context: name,
              code: "invalid-document",
              message: `${name}: stored keymap document is missing or malformed.`,
            },
          ],
        };
      }
      return { ok: true, format: "envelope", document: value.document, errors: [] };
    }
    if (value.version === 1 && typeof value.layoutTag === "string") {
      return { ok: true, format: "legacy-raw", document: value, errors: [] };
    }
    return {
      ok: false,
      errors: [
        {
          context: name,
          code: "invalid-document",
          message: `${name}: expected a version 1 keymap document.`,
        },
      ],
    };
  }

  function storedEnvelope(keymap) {
    return JSON.stringify({
      schema: STORAGE_SCHEMA,
      schemaVersion: STORAGE_SCHEMA_VERSION,
      document: keymap.exportDocument(),
    });
  }

  function collectDocumentWarnings(document) {
    const warnings = [];
    for (const entry of (document && document.custom) || []) {
      for (const warning of entry.warnings || []) {
        warnings.push({
          commandId: entry.commandId,
          chord: entry.chord,
          scope: entry.scope,
          code: warning.code || "warning",
          message: warning.message || "",
          fallback: warning.fallback || null,
        });
      }
    }
    return warnings;
  }

  function summarizeDocument(document) {
    const doc = document || {};
    const custom = Array.isArray(doc.custom) ? doc.custom : [];
    return {
      version: doc.version || null,
      layoutTag: doc.layoutTag || null,
      customCount: custom.length,
      unmappedCount: Array.isArray(doc.unmapped) ? doc.unmapped.length : 0,
      singleKeyNavigation: doc.singleKeyNavigation !== false,
      custom: custom.map((entry) => ({
        commandId: entry.commandId,
        chord: entry.chord,
        scope: entry.scope,
        functional: entry.functional !== false,
      })),
      warnings: collectDocumentWarnings(doc),
    };
  }

  function readStorage(storage, key) {
    if (!storage || typeof storage.getItem !== "function") return null;
    try {
      const value = storage.getItem(key);
      return value === undefined ? null : value;
    } catch (error) {
      return null;
    }
  }

  function writeStorage(storage, key, value) {
    if (!storage || typeof storage.setItem !== "function") return false;
    try {
      storage.setItem(key, value);
      return true;
    } catch (error) {
      return false;
    }
  }

  function removeStorage(storage, key) {
    if (!storage || typeof storage.removeItem !== "function") return false;
    try {
      storage.removeItem(key);
      return true;
    } catch (error) {
      return false;
    }
  }

  function loadPersistedKeymap(options) {
    const config = options || {};
    const keymap = config.keymap;
    if (!keymap) {
      return {
        ok: false,
        loaded: false,
        persisted: false,
        migrated: false,
        key: keymapStorageKey(config.vault),
        errors: [{ context: "keymap", code: "missing-keymap", message: "No keymap is available." }],
        warnings: [],
      };
    }
    const storage = config.storage || null;
    const vault = config.vault;
    const key = keymapStorageKey(vault);
    if (!storage) {
      return {
        ok: true,
        loaded: false,
        persisted: false,
        migrated: false,
        key,
        errors: [],
        warnings: [],
      };
    }
    const legacyGlobalKey = config.legacyGlobalKey || LEGACY_GLOBAL_KEY;
    let raw = readStorage(storage, key);
    let source = "vault";
    let legacyKeyUsed = null;
    if (raw === null || raw === undefined || raw === "") {
      const legacyRaw = readStorage(storage, legacyGlobalKey);
      if (legacyRaw !== null && legacyRaw !== undefined && legacyRaw !== "") {
        raw = legacyRaw;
        source = "legacy-global";
        legacyKeyUsed = legacyGlobalKey;
      }
    }
    if (raw !== null && raw !== undefined && raw !== "") {
      const sourceFileName =
        source === "legacy-global" ? legacyKeyUsed : config.fileName || key;
      const parsed = parseStoredKeymap(raw, sourceFileName);
      if (!parsed.ok) {
        return {
          ok: false,
          loaded: false,
          persisted: false,
          migrated: false,
          key,
          source,
          errors: parsed.errors,
          warnings: [],
        };
      }
      const applied = keymap.importDocument(parsed.document, {
        fileName: sourceFileName,
      });
      if (!applied.ok) {
        return {
          ok: false,
          loaded: false,
          persisted: false,
          migrated: false,
          key,
          source,
          errors: applied.errors,
          warnings: [],
        };
      }
      let migrated = false;
      let migratedFrom = null;
      let persisted = true;
      const warnings = collectDocumentWarnings(keymap.exportDocument());
      if (source === "legacy-global") {
        const saved = writeStorage(storage, key, storedEnvelope(keymap));
        if (saved) {
          if (legacyKeyUsed) removeStorage(storage, legacyKeyUsed);
          migrated = true;
          migratedFrom = "legacy-global";
        } else {
          persisted = false;
          warnings.push({
            code: "storage-write-failed",
            message:
              "Could not save migrated shortcuts to this vault's device storage; the legacy global key was left in place.",
          });
        }
      } else if (parsed.format === "legacy-raw") {
        const saved = writeStorage(storage, key, storedEnvelope(keymap));
        if (saved) {
          migrated = true;
          migratedFrom = "legacy-raw";
        } else {
          warnings.push({
            code: "storage-write-failed",
            message:
              "Could not rewrite the legacy stored map as an envelope; using the existing raw entry.",
          });
        }
      }
      return {
        ok: true,
        loaded: true,
        persisted,
        migrated,
        migratedFrom,
        key,
        source,
        document: keymap.exportDocument(),
        errors: [],
        warnings,
      };
    }
    const preferencesKey = config.legacyPreferencesKey || null;
    if (preferencesKey) {
      const prefRaw = readStorage(storage, preferencesKey);
      if (prefRaw) {
        let prefs = null;
        try {
          prefs = JSON.parse(prefRaw);
        } catch (error) {
          prefs = null;
        }
        if (
          prefs &&
          typeof prefs === "object" &&
          !Array.isArray(prefs) &&
          typeof prefs.singleKeyNavigation === "boolean"
        ) {
          const doc = keymap.exportDocument();
          doc.singleKeyNavigation = prefs.singleKeyNavigation;
          const probe = Keys.createKeymap({
            registry: keymap.registry,
            platform: keymap.platform,
          });
          const validated = probe.importDocument(doc, { fileName: "legacy preferences" });
          if (validated.ok) {
            const saved = writeStorage(storage, key, storedEnvelope(probe));
            if (!saved) {
              return {
                ok: true,
                loaded: false,
                persisted: false,
                migrated: false,
                migratedFrom: null,
                key,
                source: "legacy-preferences",
                document: keymap.exportDocument(),
                errors: [],
                warnings: [
                  {
                    code: "storage-write-failed",
                    message:
                      "Could not save migrated keyboard shortcuts to device storage; the legacy single-key setting was left in place.",
                  },
                ],
              };
            }
            delete prefs.singleKeyNavigation;
            writeStorage(storage, preferencesKey, JSON.stringify(prefs));
            const applied = keymap.importDocument(probe.exportDocument(), {
              fileName: "legacy preferences",
            });
            if (!applied.ok) {
              return {
                ok: false,
                loaded: false,
                persisted: false,
                migrated: false,
                key,
                source: "vault",
                errors: applied.errors,
                warnings: [],
              };
            }
            return {
              ok: true,
              loaded: true,
              persisted: true,
              migrated: true,
              migratedFrom: "legacy-preferences",
              key,
              source: "vault",
              document: keymap.exportDocument(),
              errors: [],
              warnings: collectDocumentWarnings(keymap.exportDocument()),
            };
          }
        }
      }
    }
    return {
      ok: true,
      loaded: false,
      persisted: false,
      migrated: false,
      key,
      source: "defaults",
      errors: [],
      warnings: [],
    };
  }

  function savePersistedKeymap(options) {
    const config = options || {};
    if (!config.keymap) {
      return { ok: false, key: keymapStorageKey(config.vault), error: "No keymap is available." };
    }
    const key = keymapStorageKey(config.vault);
    if (!config.storage) {
      return { ok: false, key, error: "Device storage is unavailable." };
    }
    const saved = writeStorage(config.storage, key, storedEnvelope(config.keymap));
    if (!saved) {
      return { ok: false, key, error: "Device storage rejected the keymap; nothing was saved." };
    }
    return { ok: true, key, error: null, document: config.keymap.exportDocument() };
  }

  function clearPersistedKeymap(options) {
    const config = options || {};
    const key = keymapStorageKey(config.vault);
    const storage = config.storage;
    if (
      !storage ||
      typeof storage.getItem !== "function" ||
      typeof storage.removeItem !== "function"
    ) {
      return {
        ok: false,
        key,
        cleared: [],
        error: "Device storage is unavailable.",
      };
    }
    let raw;
    try {
      raw = storage.getItem(key);
    } catch (error) {
      return {
        ok: false,
        key,
        cleared: [],
        error: "Could not read device storage.",
      };
    }
    if (raw === null || raw === undefined || raw === "") {
      return { ok: true, key, cleared: [], error: null };
    }
    try {
      storage.removeItem(key);
    } catch (error) {
      return {
        ok: false,
        key,
        cleared: [],
        error: "Device storage rejected removing the saved map.",
      };
    }
    let remaining;
    try {
      remaining = storage.getItem(key);
    } catch (error) {
      remaining = raw;
    }
    if (remaining !== null && remaining !== undefined && remaining !== "") {
      return {
        ok: false,
        key,
        cleared: [],
        error: "Device storage did not remove the saved map.",
      };
    }
    return { ok: true, key, cleared: [key], error: null };
  }

  function exportKeymapText(keymap) {
    return `${JSON.stringify(keymap.exportDocument(), null, 2)}\n`;
  }

  function previewImport(options) {
    const config = options || {};
    const fileName = config.fileName || "keymap.json";
    if (!config.keymap) {
      return {
        ok: false,
        errors: [{ context: fileName, code: "missing-keymap", message: "No keymap is available." }],
        warnings: [],
        summary: null,
      };
    }
    const result = config.keymap.importDocument(config.input, {
      fileName,
      dryRun: true,
    });
    if (!result.ok) {
      return { ok: false, errors: result.errors || [], warnings: [], summary: null };
    }
    const summary = summarizeDocument(result.document);
    return {
      ok: true,
      errors: [],
      warnings: summary.warnings,
      summary,
      document: result.document,
    };
  }

  function applyImport(options) {
    const config = options || {};
    const fileName = config.fileName || "keymap.json";
    if (!config.keymap) {
      return {
        ok: false,
        changed: false,
        errors: [{ context: fileName, code: "missing-keymap", message: "No keymap is available." }],
        warnings: [],
        summary: null,
      };
    }
    const result = config.keymap.importDocument(config.input, { fileName });
    if (!result.ok) {
      return { ok: false, changed: false, errors: result.errors || [], warnings: [], summary: null };
    }
    const summary = summarizeDocument(result.document);
    return {
      ok: true,
      changed: Boolean(result.changed),
      errors: [],
      warnings: summary.warnings,
      summary,
      document: result.document,
    };
  }

  function bindingDescriptor(registry, entry) {
    const command = registry.get(entry.commandId);
    return {
      commandId: entry.commandId,
      title: command ? command.title : entry.commandId,
      chord: entry.chord,
      formattedChord: Keys.formatChord(entry.chord, entry.platform || undefined),
      scope: entry.scope,
      scopeLabel: scopeLabel(entry.scope),
      source: entry.source,
      mode: entry.mode || null,
      layouts: entry.layouts ? entry.layouts.slice() : null,
      platforms: entry.platforms ? entry.platforms.slice() : null,
      warnings: (entry.warnings || []).map((warning) => ({ ...warning })),
    };
  }

  function resolutionId(action, commandId, chord, scope) {
    return `${action}|${commandId || ""}|${chord || ""}|${scope || ""}`;
  }

  function removeResolution(registry, platform, entry) {
    return {
      id: resolutionId("remove-binding", entry.commandId, entry.chord, entry.scope),
      action: "remove-binding",
      commandId: entry.commandId,
      chord: entry.chord,
      scope: entry.scope,
      source: entry.source,
      label: `Remove ${Keys.formatChord(entry.chord, platform)} from ${registry.get(entry.commandId) ? registry.get(entry.commandId).title : entry.commandId} (${scopeLabel(entry.scope)})`,
    };
  }

  function resetResolution(registry, entry) {
    const command = registry.get(entry.commandId);
    return {
      id: resolutionId("reset-command", entry.commandId, "", ""),
      action: "reset-command",
      commandId: entry.commandId,
      label: `Reset ${command ? command.title : entry.commandId} shortcuts`,
    };
  }

  function diagnoseKeymap(options) {
    const config = options || {};
    const registry = config.registry || Commands.createRegistry();
    const keymap = config.keymap || Keys.createKeymap({ registry, platform: config.platform || "mac" });
    const platform = config.platform || keymap.platform || "mac";
    const effective = keymap
      .effective()
      .map((entry) => ({ ...entry, platform }))
      .filter((entry) => !entry.fixed);
    const conflicts = [];
    const seen = new Set();
    const addConflict = (conflict) => {
      if (seen.has(conflict.id)) return;
      seen.add(conflict.id);
      conflicts.push(conflict);
    };

    for (let i = 0; i < effective.length; i += 1) {
      for (let j = i + 1; j < effective.length; j += 1) {
        const a = effective[i];
        const b = effective[j];
        if (!a.functional || !b.functional) continue;
        if (a.commandId === b.commandId) continue;
        if (!Keys.contextDimensionsOverlap(a, b)) continue;
        let kind = null;
        let inner = null;
        let outer = null;
        if (a.chord === b.chord) {
          if (a.scope === b.scope) kind = "duplicate";
          else {
            kind = "shadow";
            const orderA = Commands.SCOPE_ORDER[a.scope];
            const orderB = Commands.SCOPE_ORDER[b.scope];
            inner = orderA <= orderB ? a : b;
            outer = inner === a ? b : a;
          }
        } else if (
          a.scope === b.scope &&
          (Keys.sequencePrefix(a.tokens, b.tokens) || Keys.sequencePrefix(b.tokens, a.tokens))
        ) {
          kind = "prefix";
        }
        if (!kind) continue;
        if (kind === "shadow" && a.source === "default" && b.source === "default") continue;
        const involved = [a, b].map((entry) => bindingDescriptor(registry, entry));
        const orderedIds = involved
          .map((item) => `${item.commandId}@${item.scope}:${item.chord}`)
          .sort()
          .join("|");
        const scopes = Array.from(new Set(involved.map((item) => item.scope))).sort();
        const id = `${kind}|${scopes.join(",")}|${orderedIds}`;
        const titleOf = (entry) => (registry.get(entry.commandId) ? registry.get(entry.commandId).title : entry.commandId);
        const formattedOf = (entry) => Keys.formatChord(entry.chord, platform);
        let message = "";
        let resolutions = [];
        if (kind === "duplicate") {
          message = `${formattedOf(a)} is bound to both ${titleOf(a)} and ${titleOf(b)} in ${scopeLabel(a.scope)} context.`;
          for (const entry of [a, b]) {
            resolutions.push(removeResolution(registry, platform, entry));
            resolutions.push(resetResolution(registry, entry));
          }
        } else if (kind === "shadow") {
          message = `${formattedOf(inner)} for ${titleOf(inner)} in ${scopeLabel(inner.scope)} context shadows ${titleOf(outer)} (${scopeLabel(outer.scope)}).`;
          resolutions.push(removeResolution(registry, platform, inner));
          resolutions.push(resetResolution(registry, inner));
          if (outer.source === "custom") resolutions.push(removeResolution(registry, platform, outer));
          resolutions.push({
            id: resolutionId("keep-shadow", inner.commandId, inner.chord, inner.scope),
            action: "keep-shadow",
            commandId: inner.commandId,
            chord: inner.chord,
            scope: inner.scope,
            label: `Keep shadowing ${titleOf(outer)}`,
          });
        } else if (kind === "prefix") {
          message = `${formattedOf(a)} (${titleOf(a)}) and ${formattedOf(b)} (${titleOf(b)}) overlap as a prefix in ${scopeLabel(a.scope)} context.`;
          for (const entry of [a, b]) {
            resolutions.push(removeResolution(registry, platform, entry));
            resolutions.push(resetResolution(registry, entry));
          }
        }
        addConflict({
          id,
          kind,
          severity: kind === "duplicate" || kind === "prefix" ? "error" : "warning",
          chord: kind === "shadow" ? inner.chord : a.chord,
          secondChord: kind === "prefix" && a.chord !== b.chord ? b.chord : null,
          formatted: kind === "shadow" ? formattedOf(inner) : formattedOf(a),
          scopes,
          scope: kind === "shadow" ? inner.scope : a.scope,
          contexts: contextsForScopes(scopes),
          involved,
          message,
          resolutions,
        });
      }
    }

    for (const entry of effective) {
      if (!entry.functional && (entry.warnings || []).some((warning) => warning.code === "reserved")) {
        const warning = entry.warnings.find((item) => item.code === "reserved");
        const descriptor = bindingDescriptor(registry, entry);
        const title = descriptor.title;
        const formatted = Keys.formatChord(entry.chord, platform);
        addConflict({
          id: `reserved|${entry.commandId}|${entry.scope}|${entry.chord}`,
          kind: "reserved",
          severity: "warning",
          chord: entry.chord,
          secondChord: null,
          formatted,
          scopes: [entry.scope],
          scope: entry.scope,
          contexts: contextsForScopes([entry.scope]),
          involved: [descriptor],
          message: `${formatted} for ${title} is browser-reserved: ${warning.message}`,
          resolutions: [
            removeResolution(registry, platform, entry),
            resetResolution(registry, entry),
          ],
        });
      }
    }

    for (const command of registry.commands) {
      if (command.fixed) continue;
      if (!command.bindings || command.bindings.length === 0) continue;
      if (keymap.bindingsForCommand(command.id).length > 0) continue;
      const scope = command.bindings[0].scope || "global";
      const descriptor = {
        commandId: command.id,
        title: command.title,
        chord: null,
        formattedChord: "",
        scope,
        scopeLabel: scopeLabel(scope),
        source: "none",
        mode: null,
        layouts: null,
        platforms: null,
        warnings: [],
      };
      addConflict({
        id: `unmapped|${command.id}`,
        kind: "unmapped",
        severity: "warning",
        chord: null,
        secondChord: null,
        formatted: "Unbound",
        scopes: [scope],
        scope,
        contexts: contextsForScopes([scope]),
        involved: [descriptor],
        message: `${command.title} has no shortcut. Use the palette, or restore its default binding.`,
        resolutions: [
          {
            id: resolutionId("reset-command", command.id, "", ""),
            action: "reset-command",
            commandId: command.id,
            label: `Restore default shortcuts for ${command.title}`,
          },
        ],
      });
    }

    conflicts.sort((a, b) => {
      const kindOrder = { duplicate: 0, prefix: 1, shadow: 2, reserved: 3, unmapped: 4 };
      const chordDiff = String(a.formatted || "").localeCompare(String(b.formatted || ""));
      if (chordDiff !== 0) return chordDiff;
      const kindDiff = (kindOrder[a.kind] ?? 9) - (kindOrder[b.kind] ?? 9);
      if (kindDiff !== 0) return kindDiff;
      return a.id.localeCompare(b.id);
    });

    const report = {
      platform,
      conflicts,
      byContext: {},
      summary: {
        total: conflicts.length,
        errors: conflicts.filter((conflict) => conflict.severity === "error").length,
        warnings: conflicts.filter((conflict) => conflict.severity !== "error").length,
      },
      singleKeyNavigation: keymap.isSingleKeyNavigationEnabled(),
    };
    for (const preset of CONTEXT_PRESETS) {
      report.byContext[preset.id] =
        preset.id === "all"
          ? conflicts.slice()
          : conflicts.filter((conflict) => conflict.contexts.includes(preset.id));
    }
    return report;
  }

  function resolveConflict(keymap, conflict, resolutionIdValue) {
    if (!keymap || !conflict || !Array.isArray(conflict.resolutions)) {
      return { ok: false, changed: false, message: "That conflict is no longer available." };
    }
    const resolution = conflict.resolutions.find((entry) => entry.id === resolutionIdValue);
    if (!resolution) {
      return { ok: false, changed: false, message: "That resolution is not available." };
    }
    if (resolution.action === "keep-shadow") {
      return {
        ok: true,
        changed: false,
        message: `Kept ${conflict.formatted} shadowing in ${scopeLabel(resolution.scope)} context.`,
      };
    }
    if (resolution.action === "remove-binding") {
      let result;
      if (resolution.source === "custom") {
        result = keymap.removeCustomBinding(resolution.commandId, resolution.chord, {
          scope: resolution.scope,
        });
      } else {
        result = keymap.unmapChord(resolution.chord, { scope: resolution.scope });
      }
      if (!result.ok) {
        return {
          ok: false,
          changed: false,
          message:
            result.errors && result.errors[0]
              ? result.errors[0].message
              : "The binding could not be removed.",
          errors: result.errors || [],
        };
      }
      return {
        ok: true,
        changed: true,
        message: `Removed ${Keys.formatChord(resolution.chord, keymap.platform)} from ${scopeLabel(resolution.scope)} context.`,
      };
    }
    if (resolution.action === "reset-command") {
      keymap.resetCommand(resolution.commandId);
      return {
        ok: true,
        changed: true,
        message: "Restored the default shortcuts for that command.",
      };
    }
    return { ok: false, changed: false, message: "Unsupported conflict resolution." };
  }

  function filterConflictsByContext(conflicts, contextId) {
    const preset = contextPreset(contextId);
    if (preset.id === "all") return Array.isArray(conflicts) ? conflicts.slice() : [];
    return (conflicts || []).filter((conflict) => {
      if (Array.isArray(conflict.contexts) && conflict.contexts.includes(preset.id)) return true;
      return (
        Array.isArray(conflict.scopes) &&
        conflict.scopes.length > 0 &&
        conflict.scopes.every((scope) => preset.scopes && preset.scopes.includes(scope))
      );
    });
  }

  function searchShortcutHelp(options) {
    const config = options || {};
    const registry = config.registry || Commands.createRegistry();
    const keymap =
      config.keymap || Keys.createKeymap({ registry, platform: config.platform || "mac" });
    const platform = config.platform || keymap.platform || "mac";
    const model = Help.buildHelpModel({
      registry,
      keymap,
      context: config.context || {},
      platform,
    });
    const preset = contextPreset(config.contextId);
    const query = String(config.query === undefined || config.query === null ? "" : config.query).slice(
      0,
      MAX_QUERY_LENGTH
    );
    const search = Help.searchHelpCommands(model, query, {
      scopes: preset.scopes || null,
    });
    return {
      ...search,
      contextId: preset.id,
      contextLabel: preset.label,
      model,
    };
  }

  function keymapDocumentsEqual(left, right) {
    return JSON.stringify(left || null) === JSON.stringify(right || null);
  }

  return Object.freeze({
    STORAGE_PREFIX,
    STORAGE_SCHEMA,
    STORAGE_SCHEMA_VERSION,
    LEGACY_GLOBAL_KEY,
    EXPORT_FILENAME,
    MAX_QUERY_LENGTH,
    KNOWN_SCOPES,
    SCOPE_LABELS,
    CONTEXT_PRESETS,
    keymapStorageKey,
    scopeLabel,
    contextPreset,
    contextsForScopes,
    parseStoredKeymap,
    loadPersistedKeymap,
    savePersistedKeymap,
    clearPersistedKeymap,
    exportKeymapText,
    previewImport,
    applyImport,
    summarizeDocument,
    collectDocumentWarnings,
    diagnoseKeymap,
    resolveConflict,
    filterConflictsByContext,
    searchShortcutHelp,
    keymapDocumentsEqual,
  });
});
