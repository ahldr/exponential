"use strict";

module.exports = (() => {
  const Commands = require("./commands.js");

  const ALL_LAYOUTS = Object.freeze(["list", "board", "outline"]);
  const KNOWN_SCOPES = new Set(Object.keys(Commands.SCOPE_ORDER));
  const BOARD_TASK_COMMANDS = new Set(["task.reminder", "task.moveMilestone"]);
  const MODIFIER_TOKENS = ["Mod", "Ctrl", "Alt", "Shift"];
  const KEY_MODIFIER_NAMES = new Set([
    "Shift",
    "Control",
    "Alt",
    "Meta",
    "OS",
    "AltGraph",
    "CapsLock",
    "Dead",
  ]);

  function normalizePlatform(value) {
    const text = String(value || "").toLowerCase();
    if (text.includes("mac") || text.includes("darwin") || text.includes("iphone") || text.includes("ipad")) {
      return "mac";
    }
    return "non-mac";
  }

  function platformMatches(bindingPlatforms, platform) {
    if (!bindingPlatforms || bindingPlatforms.length === 0) return true;
    return bindingPlatforms.some(
      (entry) => entry === platform || (entry === "non-mac" && platform !== "mac")
    );
  }

  function canonicalKeyName(raw) {
    const key = String(raw || "");
    if (!key) return "";
    if (key.length === 1) {
      if (/[a-z]/i.test(key)) return key.toUpperCase();
      return key;
    }
    const lower = key.toLowerCase();
    const names = {
      esc: "Esc",
      escape: "Esc",
      enter: "Enter",
      return: "Enter",
      space: "Space",
      spacebar: "Space",
      backspace: "Backspace",
      delete: "Delete",
      tab: "Tab",
      arrowup: "ArrowUp",
      arrowdown: "ArrowDown",
      arrowleft: "ArrowLeft",
      arrowright: "ArrowRight",
      pageup: "PageUp",
      pagedown: "PageDown",
      home: "Home",
      end: "End",
      insert: "Insert",
    };
    if (names[lower]) return names[lower];
    if (/^f([1-9]|1[0-2])$/.test(lower)) return lower.toUpperCase();
    return key.length === 1 ? key : key.charAt(0).toUpperCase() + key.slice(1);
  }

  function canonicalModifier(rawMod) {
    const mod = String(rawMod || "").toLowerCase();
    if (mod === "mod" || mod === "cmd" || mod === "command" || mod === "meta" || mod === "super") {
      return "Mod";
    }
    if (mod === "ctrl" || mod === "control") return "Ctrl";
    if (mod === "alt" || mod === "option" || mod === "opt") return "Alt";
    if (mod === "shift") return "Shift";
    return null;
  }

  const NAMED_KEYS = new Set([
    "Esc",
    "Enter",
    "Space",
    "Backspace",
    "Delete",
    "Tab",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "PageUp",
    "PageDown",
    "Home",
    "End",
    "Insert",
  ]);

  function isSupportedKeyName(keyPart, normalizedKey) {
    if (keyPart === "+") return true;
    if (keyPart.length === 1) {
      const code = keyPart.charCodeAt(0);
      return code >= 33 && code <= 126;
    }
    if (NAMED_KEYS.has(normalizedKey)) return true;
    return /^F([1-9]|1[0-2])$/.test(normalizedKey);
  }

  function parseChordToken(rawToken) {
    if (!rawToken) return null;
    if (rawToken === "+") return { mods: new Set(), keyPart: "+", normalizedKey: "+" };
    let remaining = rawToken;
    const mods = new Set();
    let explicitMod = false;
    while (remaining.length > 0) {
      const plus = remaining.indexOf("+");
      if (plus <= 0) break;
      const candidate = remaining.slice(0, plus);
      const mod = canonicalModifier(candidate);
      if (!mod) break;
      mods.add(mod);
      explicitMod = true;
      remaining = remaining.slice(plus + 1);
      if (remaining.length === 0) return null;
    }
    if (!remaining) return null;
    if (!explicitMod && /^[A-Z]$/.test(rawToken)) mods.add("Shift");
    if (remaining.length > 1 && remaining.includes("+")) return null;
    const normalizedKey = canonicalKeyName(remaining);
    if (!normalizedKey) return null;
    if (!isSupportedKeyName(remaining, normalizedKey)) return null;
    return { mods, keyPart: remaining, normalizedKey };
  }

  function canonicalizeChord(input) {
    const text = String(input || "").trim();
    if (!text) return null;
    const rawTokens = text.split(/\s+/).filter(Boolean);
    if (rawTokens.length === 0 || rawTokens.length > 3) return null;
    const tokens = [];
    for (const rawToken of rawTokens) {
      const parsed = parseChordToken(rawToken);
      if (!parsed) return null;
      const normalizedKey = parsed.normalizedKey;
      const isLetter = /^[A-Za-z]$/.test(normalizedKey);
      const hasNonShiftModifier =
        parsed.mods.has("Mod") || parsed.mods.has("Ctrl") || parsed.mods.has("Alt");
      const keyOut = isLetter
        ? parsed.mods.has("Shift") || hasNonShiftModifier
          ? normalizedKey.toUpperCase()
          : normalizedKey.toLowerCase()
        : normalizedKey;
      const orderedMods = MODIFIER_TOKENS.filter((mod) => parsed.mods.has(mod));
      tokens.push(orderedMods.length ? `${orderedMods.join("+")}+${keyOut}` : keyOut);
    }
    return tokens.join(" ");
  }

  function isSingleKeyNavigationEligible(chordInput) {
    const canonical = canonicalizeChord(chordInput);
    if (!canonical) return false;
    const tokens = splitChordTokens(canonical);
    if (tokens.length === 0) return false;
    if (tokens.length === 1 && tokens[0] === ":") return true;
    return tokens.every((token) => /^Mod\+.+/.test(token));
  }

  function normalizeLayout(layout) {
    const value = String(layout || "list").toLowerCase();
    if (value === "backlog") return "list";
    if (ALL_LAYOUTS.includes(value)) return value;
    return "list";
  }

  function splitChordTokens(chord) {
    return chord ? chord.split(" ").filter(Boolean) : [];
  }

  function hasModifierToken(token) {
    return /^(Mod|Ctrl|Alt)\+/.test(token);
  }

  function chordHasModifier(chord) {
    return splitChordTokens(chord).some((token) => hasModifierToken(token));
  }

  function normalizeKeyEvent(event, platform) {
    const code = event.code || "";
    const key = event.key || "";
    const isMac = platform === "mac";
    const ctrl = Boolean(event.ctrlKey);
    const meta = Boolean(event.metaKey);
    const alt = Boolean(event.altKey);
    const shift = Boolean(event.shiftKey);
    const mods = new Set();
    if (isMac) {
      if (meta) mods.add("Mod");
      if (ctrl) mods.add("Ctrl");
    } else {
      if (ctrl) mods.add("Mod");
      if (meta) mods.add("Meta");
    }
    if (alt) mods.add("Alt");
    if (shift) mods.add("Shift");

    let base = "";
    let symbolShifted = false;
    if (code.startsWith("Key") && code.length === 4) {
      base = code.charAt(3).toLowerCase();
    } else if (code.startsWith("Digit") && code.length === 6) {
      base = code.charAt(5);
    } else if (code.startsWith("Numpad") && /^[0-9]$/.test(code.slice(6))) {
      base = code.slice(6);
    } else {
      const codeMap = {
        Semicolon: { plain: ";", shifted: ":" },
        Slash: { plain: "/", shifted: "?" },
        Comma: { plain: ",", shifted: "<" },
        Period: { plain: ".", shifted: ">" },
        Minus: { plain: "-", shifted: "_" },
        Equal: { plain: "=", shifted: "+" },
        BracketLeft: { plain: "[", shifted: "{" },
        BracketRight: { plain: "]", shifted: "}" },
        Backslash: { plain: "\\", shifted: "|" },
        Quote: { plain: "'", shifted: '"' },
        Backquote: { plain: "`", shifted: "~" },
        NumpadAdd: { plain: "+", shifted: "+" },
        NumpadSubtract: { plain: "-", shifted: "-" },
        NumpadMultiply: { plain: "*", shifted: "*" },
        NumpadDivide: { plain: "/", shifted: "/" },
        NumpadDecimal: { plain: ".", shifted: "." },
      };
      if (codeMap[code]) {
        base = shift ? codeMap[code].shifted : codeMap[code].plain;
        symbolShifted = true;
      } else if (code === "Space") {
        base = "Space";
      } else if (code === "Enter" || code === "NumpadEnter") {
        base = "Enter";
      } else if (code === "Escape") {
        base = "Esc";
      } else if (code === "Backspace") {
        base = "Backspace";
      } else if (code === "Delete") {
        base = "Delete";
      } else if (code === "Tab") {
        base = "Tab";
      } else if (code === "ArrowUp" || code === "ArrowDown" || code === "ArrowLeft" || code === "ArrowRight") {
        base = code;
      } else if (code === "PageUp" || code === "PageDown" || code === "Home" || code === "End" || code === "Insert") {
        base = code;
      } else if (/^F([1-9]|1[0-2])$/.test(code)) {
        base = code;
      }
    }

    if (!base) {
      if (KEY_MODIFIER_NAMES.has(key)) return null;
      if (key === " ") base = "Space";
      else if (key === "Escape") base = "Esc";
      else if (key === "Enter") base = "Enter";
      else if (key === "Backspace") base = "Backspace";
      else if (key === "Tab") base = "Tab";
      else if (key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight") base = key;
      else if (key === "PageUp" || key === "PageDown") base = key;
      else if (key === ":") {
        base = ":";
        symbolShifted = true;
      } else if (key === "?") {
        base = "?";
        symbolShifted = true;
      } else if (key.length === 1 && /[a-z]/i.test(key)) base = key.toLowerCase();
      else if (key.length === 1) {
        base = key;
        symbolShifted = !shift;
      } else if (/^F([1-9]|1[0-2])$/.test(key)) base = key;
      else return null;
    }

    if (symbolShifted && shift) {
      mods.delete("Shift");
    }
    const isLetter = /^[a-z]$/i.test(base);
    const hasNonShift = mods.has("Mod") || mods.has("Ctrl") || mods.has("Alt") || mods.has("Meta");
    const keyOut = isLetter
      ? mods.has("Shift") || hasNonShift
        ? base.toUpperCase()
        : base.toLowerCase()
      : base;
    const ordered = MODIFIER_TOKENS.filter((mod) => mods.has(mod));
    if (mods.has("Meta")) ordered.push("Meta");
    if (mods.has("Shift") && !ordered.includes("Shift")) ordered.push("Shift");
    return ordered.length ? `${ordered.join("+")}+${keyOut}` : keyOut;
  }

  function isComposedOrMismatchedKey(event) {
    const key = typeof event.key === "string" ? event.key : "";
    if (!key) return false;
    if (key === "Dead" || key === "Process") return false;
    if (Array.from(key).some((character) => character.codePointAt(0) > 0x7e)) {
      return true;
    }
    const code = typeof event.code === "string" ? event.code : "";
    if (!code) return false;
    if (/^Key[A-Z]$/.test(code)) {
      const expected = code.slice(3).toLowerCase();
      if (key.length === 1) return key.toLowerCase() !== expected;
      return true;
    }
    const digits = /^(?:Digit|Numpad)([0-9])$/.exec(code);
    if (digits) {
      const digit = digits[1];
      const shifted = {
        0: ")",
        1: "!",
        2: "@",
        3: "#",
        4: "$",
        5: "%",
        6: "^",
        7: "&",
        8: "*",
        9: "(",
      };
      if (code.startsWith("Digit")) {
        if (key === shifted[digit]) return !event.shiftKey;
        if (key === digit) return Boolean(event.shiftKey);
        return true;
      }
      return key !== digit;
    }
    const punctuation = {
      Semicolon: [";", ":"],
      Slash: ["/", "?"],
      Comma: [",", "<"],
      Period: [".", ">"],
      Minus: ["-", "_"],
      Equal: ["=", "+"],
      BracketLeft: ["[", "{"],
      BracketRight: ["]", "}"],
      Backslash: ["\\", "|"],
      Quote: ["'", '"'],
      Backquote: ["`", "~"],
    };
    if (punctuation[code]) {
      const [plain, shifted] = punctuation[code];
      if (key === shifted) return !event.shiftKey;
      if (key === plain) return Boolean(event.shiftKey);
      return true;
    }
    const numpadPunctuation = {
      NumpadAdd: ["+"],
      NumpadSubtract: ["-"],
      NumpadMultiply: ["*"],
      NumpadDivide: ["/"],
      NumpadDecimal: ["."],
    };
    if (numpadPunctuation[code]) return !numpadPunctuation[code].includes(key);
    const named = {
      Space: [" ", "Space", "Spacebar"],
      Enter: ["Enter"],
      NumpadEnter: ["Enter"],
      Escape: ["Escape", "Esc"],
      Backspace: ["Backspace"],
      Delete: ["Delete"],
      Tab: ["Tab"],
      ArrowUp: ["ArrowUp"],
      ArrowDown: ["ArrowDown"],
      ArrowLeft: ["ArrowLeft"],
      ArrowRight: ["ArrowRight"],
      PageUp: ["PageUp"],
      PageDown: ["PageDown"],
      Home: ["Home"],
      End: ["End"],
      Insert: ["Insert"],
    };
    if (named[code]) return !named[code].includes(key);
    if (/^F([1-9]|1[0-2])$/.test(code)) return key !== code;
    return false;
  }

  function isModifierKeyEvent(event) {
    if (!event) return false;
    if (KEY_MODIFIER_NAMES.has(event.key)) return true;
    const code = typeof event.code === "string" ? event.code : "";
    return (
      code === "CapsLock" ||
      /^(?:Shift|Control|Alt|Meta|OS|AltGraph)(?:Left|Right)?$/.test(code)
    );
  }

  function macOptionLetterChord(event, platform) {
    if (platform !== "mac") return null;
    if (!event || event.editable) return null;
    if (!event.altKey || event.ctrlKey || event.metaKey) return null;
    if (
      typeof event.getModifierState === "function" &&
      event.getModifierState("AltGraph")
    ) {
      return null;
    }
    const code = typeof event.code === "string" ? event.code : "";
    if (!/^Key[A-Z]$/.test(code)) return null;
    const letter = code.slice(3);
    return event.shiftKey ? `Alt+Shift+${letter}` : `Alt+${letter}`;
  }

  function formatSingleToken(token, platform) {
    const isMac = platform === "mac";
    const parts = token.split("+");
    const keyRaw = parts.pop();
    const modLabels = [];
    for (const mod of parts) {
      if (mod === "Mod") modLabels.push(isMac ? "⌘" : "Ctrl");
      else if (mod === "Ctrl") modLabels.push(isMac ? "⌃" : "Ctrl");
      else if (mod === "Alt") modLabels.push(isMac ? "⌥" : "Alt");
      else if (mod === "Shift") modLabels.push(isMac ? "⇧" : "Shift");
      else if (mod === "Meta") modLabels.push(isMac ? "⌘" : "Meta");
    }
    const keyMap = {
      ArrowUp: "↑",
      ArrowDown: "↓",
      ArrowLeft: "←",
      ArrowRight: "→",
      Enter: isMac ? "↵" : "Enter",
      Esc: "Esc",
      Space: "Space",
    };
    const key = keyMap[keyRaw] || keyRaw;
    if (parts.length === 0) {
      return key;
    }
    if (isMac && modLabels.every((label) => label.length === 1 && !/[A-Za-z0-9]/.test(label))) {
      return `${modLabels.join("")}${key.toUpperCase()}`;
    }
    return `${modLabels.join("+")}+${key.toUpperCase()}`;
  }

  function formatChord(chord, platform) {
    const isMac = platform === "mac";
    const tokens = splitChordTokens(chord);
    if (tokens.length === 0) return "";
    if (
      tokens.length > 1 &&
      tokens.every((token) => token.length === 1 && tokens.every((other) => other === token))
    ) {
      return tokens.join("");
    }
    return tokens.map((token) => formatSingleToken(token, platform)).join(" ");
  }

  function contextDimensionsOverlap(a, b) {
    if (a.mode && b.mode && a.mode !== b.mode) return false;
    if (a.layouts && b.layouts) {
      const sharedLayout = a.layouts.some((layout) => b.layouts.includes(layout));
      if (!sharedLayout) return false;
    }
    if (a.platforms && b.platforms) {
      const sharedPlatform = a.platforms.some(
        (platform) =>
          b.platforms.includes(platform) ||
          (platform === "non-mac" && b.platforms.includes("mac") === false) ||
          (platform === "mac" && b.platforms.includes("non-mac") === false)
      );
      if (!sharedPlatform) return false;
    }
    return true;
  }

  function contextsOverlap(a, b) {
    if (a.scope !== b.scope) return false;
    return contextDimensionsOverlap(a, b);
  }

  function sequencePrefix(shorter, longer) {
    if (shorter.length >= longer.length) return false;
    for (let index = 0; index < shorter.length; index += 1) {
      if (shorter[index] !== longer[index]) return false;
    }
    return true;
  }

  function scopeOrder(scope) {
    if (Object.prototype.hasOwnProperty.call(Commands.SCOPE_ORDER, scope)) {
      return Commands.SCOPE_ORDER[scope];
    }
    return 50;
  }

  function defaultBindingKey(binding) {
    return [binding.commandId, binding.scope, binding.mode || "any", binding.chord].join("|");
  }

  function validateBindingShape(chord, scope, mode, layouts, platforms) {
    const canonical = canonicalizeChord(chord);
    if (!canonical) return { error: { code: "invalid-chord", message: "Binding chord is not a valid key or sequence." } };
    const tokens = splitChordTokens(canonical);
    if (tokens.length > 3) return { error: { code: "sequence-too-long", message: "Sequences may have at most three keys." } };
    if (scope !== undefined && scope !== null) {
      if (typeof scope !== "string" || !KNOWN_SCOPES.has(scope)) {
        return {
          error: {
            code: "invalid-scope",
            message: `Binding scope must be one of ${Array.from(KNOWN_SCOPES).sort().join(", ")}.`,
          },
        };
      }
    }
    if (mode !== undefined && mode !== null && mode !== "normal" && mode !== "visual") {
      return { error: { code: "invalid-mode", message: "Binding mode must be normal or visual." } };
    }
    if (layouts !== undefined && layouts !== null) {
      if (!Array.isArray(layouts) || layouts.some((layout) => !ALL_LAYOUTS.includes(layout))) {
        return { error: { code: "invalid-layout", message: "Binding layouts must be list, board or outline." } };
      }
    }
    if (platforms !== undefined && platforms !== null) {
      if (!Array.isArray(platforms) || platforms.some((entry) => entry !== "mac" && entry !== "non-mac")) {
        return { error: { code: "invalid-platform", message: "Binding platforms must be mac or non-mac." } };
      }
    }
    return { canonical, tokens };
  }

  function createKeymap(config) {
    const settings = config || {};
    const registry = settings.registry || Commands.createRegistry();
    const platform = settings.platform || "mac";
    const layoutTag = settings.layoutTag || Commands.LAYOUT_TAG;
    if (layoutTag !== Commands.LAYOUT_TAG) {
      throw new Error(`unsupported keymap layout tag: ${layoutTag}`);
    }

    const defaults = [];
    for (const command of registry.commands) {
      for (const binding of command.bindings) {
        const canonical = canonicalizeChord(binding.chord);
        if (!canonical) continue;
        const entry = {
          commandId: command.id,
          chord: canonical,
          tokens: splitChordTokens(canonical),
          scope: binding.scope,
          mode: binding.mode || null,
          layouts: binding.layouts ? binding.layouts.slice() : null,
          platforms: binding.platforms ? binding.platforms.slice() : null,
          source: "default",
          functional: true,
          warnings: [],
          fixed: Boolean(command.fixed),
        };
        entry.key = defaultBindingKey(entry);
        defaults.push(entry);
      }
    }
    const defaultsByKey = new Map(defaults.map((entry) => [entry.key, entry]));
    const unmapped = new Set();
    let custom = [];
    let singleKeyNavigation = true;

    function effective() {
      const result = [];
      for (const entry of defaults) {
        if (unmapped.has(entry.key)) continue;
        result.push({ ...entry, warnings: entry.warnings.slice() });
      }
      for (const entry of custom) {
        result.push({ ...entry, warnings: entry.warnings.slice() });
      }
      return result;
    }

    function bindingsForCommand(commandId) {
      return effective().filter((entry) => entry.commandId === commandId);
    }

    function findShadowed(entry) {
      const shadowed = [];
      for (const existing of effective()) {
        if (existing.commandId === entry.commandId && existing.scope === entry.scope) continue;
        if (existing.tokens.length !== entry.tokens.length) continue;
        if (existing.chord !== entry.chord) continue;
        if (!contextDimensionsOverlap(existing, entry)) continue;
        if (scopeOrder(existing.scope) > scopeOrder(entry.scope)) {
          shadowed.push({
            commandId: existing.commandId,
            scope: existing.scope,
            mode: existing.mode,
            chord: existing.chord,
          });
        }
      }
      return shadowed;
    }

    function addBinding(commandId, chordInput, options) {
      const config = options || {};
      const command = registry.get(commandId);
      if (!command) {
        return {
          ok: false,
          saved: false,
          functional: false,
          errors: [{ code: "unknown-command", message: `Unknown command id: ${commandId}` }],
          warnings: [],
        };
      }
      if (command.fixed) {
        return {
          ok: false,
          saved: false,
          functional: false,
          errors: [{ code: "fixed-binding", message: `${command.title} uses fixed layer keys and cannot be remapped.` }],
          warnings: [],
        };
      }
      const scope = config.scope || (command.bindings[0] && command.bindings[0].scope) || "global";
      const shape = validateBindingShape(chordInput, scope, config.mode, config.layouts, config.platforms);
      if (shape.error) {
        return { ok: false, saved: false, functional: false, errors: [shape.error], warnings: [] };
      }
      const chord = shape.canonical;
      const tokens = shape.tokens;
      const bindingPlatform = config.platform || platform;
      const entry = {
        commandId,
        chord,
        tokens,
        scope,
        mode: config.mode || null,
        layouts: config.layouts ? config.layouts.slice() : null,
        platforms: config.platforms ? config.platforms.slice() : null,
        source: "custom",
        functional: true,
        warnings: [],
        fixed: false,
      };
      entry.key = `custom|${commandId}|${scope}|${entry.mode || "any"}|${chord}`;

      if (!singleKeyNavigation && !isSingleKeyNavigationEligible(chord)) {
        return {
          ok: false,
          saved: false,
          functional: false,
          errors: [
            {
              code: "single-key-navigation-off",
              message: "Single-key navigation is off; only Mod chords and : may be bound.",
            },
          ],
          warnings: [],
        };
      }

      const existingForCommand = bindingsForCommand(commandId);
      if (existingForCommand.length >= 2) {
        return {
          ok: false,
          saved: false,
          functional: false,
          errors: [
            {
              code: "too-many-bindings",
              message: `${command.title} already has two bindings; unmap one before adding another.`,
            },
          ],
          warnings: [],
        };
      }

      const current = effective();
      const errors = [];
      const warnings = [];

      for (const existing of current) {
        if (!existing.functional) continue;
        if (!contextsOverlap(existing, entry)) continue;
        if (existing.chord === entry.chord) {
          errors.push({
            code: "duplicate",
            message: `${formatChord(entry.chord, platform)} is already bound to ${existing.commandId} in ${existing.scope} scope.`,
            existing: { commandId: existing.commandId, scope: existing.scope, chord: existing.chord },
          });
          continue;
        }
        if (existing.scope === entry.scope) {
          const prefix =
            sequencePrefix(entry.tokens, existing.tokens) ||
            sequencePrefix(existing.tokens, entry.tokens);
          if (prefix) {
            errors.push({
              code: "prefix-conflict",
              message: `${formatChord(entry.chord, platform)} conflicts with prefix ${formatChord(existing.chord, platform)} in ${existing.scope} scope.`,
              existing: { commandId: existing.commandId, scope: existing.scope, chord: existing.chord },
            });
          }
        }
      }
      if (errors.length > 0) {
        return { ok: false, saved: false, functional: false, errors, warnings };
      }

      let reserved = Commands.reservedConflict(chord, { platform: bindingPlatform, editable: config.editableTarget === true });
      if (!reserved) {
        for (const token of tokens) {
          reserved = Commands.reservedConflict(token, { platform: bindingPlatform, editable: config.editableTarget === true });
          if (reserved) break;
        }
      }
      if (reserved) {
        entry.functional = false;
        warnings.push({
          code: "reserved",
          message: `${reserved.reason} Saved as non-functional.`,
          fallback: reserved.fallback,
          chord: reserved.chord,
        });
        entry.warnings = warnings.slice();
        custom.push(entry);
        return {
          ok: true,
          saved: true,
          functional: false,
          binding: entry,
          warnings,
          errors: [],
        };
      }

      const shadowed = findShadowed(entry);
      if (shadowed.length > 0 && config.confirmShadow !== true) {
        return {
          ok: false,
          saved: false,
          functional: false,
          requiresConfirmation: true,
          shadowed,
          errors: [
            {
              code: "shadow-requires-confirmation",
              message: `${formatChord(entry.chord, platform)} is already bound in an outer scope (${shadowed
                .map((item) => `${item.commandId} in ${item.scope}`)
                .join(", ")}). Confirm shadowing to continue.`,
              shadowed,
            },
          ],
          warnings,
        };
      }
      if (shadowed.length > 0) {
        warnings.push({
          code: "shadow",
          message: `Shadows ${shadowed
            .map((item) => `${item.commandId} in ${item.scope}`)
            .join(", ")}.`,
          shadowed,
        });
      }
      entry.warnings = warnings.slice();
      custom.push(entry);
      return {
        ok: true,
        saved: true,
        functional: true,
        binding: entry,
        warnings,
        errors: [],
      };
    }

    function unmapChord(chordInput, options) {
      const config = options || {};
      const canonical = canonicalizeChord(chordInput);
      if (!canonical) {
        return { ok: false, removed: [], errors: [{ code: "invalid-chord", message: "Binding chord is not valid." }] };
      }
      const scope = config.scope || null;
      if (scope !== null && !KNOWN_SCOPES.has(scope)) {
        return {
          ok: false,
          removed: [],
          errors: [{ code: "invalid-scope", message: `Unknown binding scope: ${scope}.` }],
        };
      }
      const removed = [];
      for (const entry of defaults) {
        if (entry.fixed || entry.chord !== canonical) continue;
        if (scope && entry.scope !== scope) continue;
        if (unmapped.has(entry.key)) continue;
        unmapped.add(entry.key);
        removed.push({ commandId: entry.commandId, chord: entry.chord, scope: entry.scope, source: "default" });
      }
      custom = custom.filter((entry) => {
        if (entry.chord !== canonical) return true;
        if (scope && entry.scope !== scope) return true;
        removed.push({ commandId: entry.commandId, chord: entry.chord, scope: entry.scope, source: "custom" });
        return false;
      });
      if (removed.length === 0) {
        return {
          ok: false,
          removed: [],
          errors: [
            {
              code: "unknown-binding",
              message: `No binding matches ${formatChord(canonical, platform)}${scope ? ` in ${scope} scope` : ""}.`,
            },
          ],
        };
      }
      return { ok: true, removed, errors: [] };
    }

    function unmapCommand(commandId) {
      if (!registry.get(commandId)) {
        return {
          ok: false,
          removed: [],
          errors: [{ code: "unknown-command", message: `Unknown command id: ${commandId}` }],
        };
      }
      const removed = [];
      for (const entry of defaults) {
        if (entry.fixed || entry.commandId !== commandId) continue;
        if (unmapped.has(entry.key)) continue;
        unmapped.add(entry.key);
        removed.push({ commandId: entry.commandId, chord: entry.chord, scope: entry.scope, source: "default" });
      }
      custom = custom.filter((entry) => {
        if (entry.commandId !== commandId) return true;
        removed.push({ commandId: entry.commandId, chord: entry.chord, scope: entry.scope, source: "custom" });
        return false;
      });
      if (removed.length === 0) {
        return {
          ok: false,
          removed: [],
          errors: [{ code: "unknown-binding", message: `No bindings found for ${commandId}.` }],
        };
      }
      return { ok: true, removed, errors: [] };
    }

    function removeCustomBinding(commandId, chordInput, options) {
      const config = options || {};
      const canonical = canonicalizeChord(chordInput);
      if (!canonical) {
        return {
          ok: false,
          removed: [],
          errors: [{ code: "invalid-chord", message: "Binding chord is not valid." }],
        };
      }
      const scope = config.scope || null;
      const removed = [];
      custom = custom.filter((entry) => {
        if (entry.commandId !== commandId) return true;
        if (entry.chord !== canonical) return true;
        if (scope && entry.scope !== scope) return true;
        removed.push({
          commandId: entry.commandId,
          chord: entry.chord,
          scope: entry.scope,
          source: "custom",
        });
        return false;
      });
      if (removed.length === 0) {
        return {
          ok: false,
          removed: [],
          errors: [
            {
              code: "unknown-binding",
              message: `No custom binding matches ${formatChord(canonical, platform)}${scope ? ` in ${scope} scope` : ""}.`,
            },
          ],
        };
      }
      return { ok: true, removed, errors: [] };
    }

    function resetCommand(commandId) {
      for (const entry of defaults) {
        if (entry.commandId === commandId) unmapped.delete(entry.key);
      }
      custom = custom.filter((entry) => entry.commandId !== commandId);
      return { ok: true };
    }

    function resetAll() {
      unmapped.clear();
      custom = [];
      singleKeyNavigation = true;
      return { ok: true };
    }

    function exportDocument() {
      return {
        version: 1,
        layoutTag,
        platform,
        singleKeyNavigation,
        unmapped: Array.from(unmapped).sort(),
        custom: custom.map((entry) => ({
          commandId: entry.commandId,
          chord: entry.chord,
          scope: entry.scope,
          mode: entry.mode,
          layouts: entry.layouts ? entry.layouts.slice() : null,
          platforms: entry.platforms ? entry.platforms.slice() : null,
          functional: entry.functional,
          warnings: entry.warnings.map((warning) => ({ ...warning })),
        })),
      };
    }

    function importDocument(input, options) {
      const config = options || {};
      const fileName = config.fileName || "keymap.json";
      let documentValue = input;
      if (typeof input === "string") {
        try {
          documentValue = JSON.parse(input);
        } catch (error) {
          return {
            ok: false,
            errors: [{ context: fileName, code: "invalid-json", message: `Invalid JSON in ${fileName}: ${error.message}` }],
            changed: false,
          };
        }
      }
      if (!documentValue || typeof documentValue !== "object" || Array.isArray(documentValue)) {
        return {
          ok: false,
          errors: [{ context: fileName, code: "invalid-document", message: `${fileName}: keymap must be a JSON object.` }],
          changed: false,
        };
      }
      const errors = [];
      const report = (message, code) => {
        errors.push({ context: fileName, code: code || "invalid-document", message: `${fileName}: ${message}` });
      };
      if (documentValue.version !== 1) report("unsupported keymap version.", "invalid-version");
      if (documentValue.layoutTag !== layoutTag) {
        report(`unsupported layout tag ${JSON.stringify(documentValue.layoutTag)}; expected ${layoutTag}.`, "invalid-layout-tag");
      }
      if (documentValue.singleKeyNavigation !== undefined && typeof documentValue.singleKeyNavigation !== "boolean") {
        report("singleKeyNavigation must be a boolean.", "invalid-document");
      }
      if (documentValue.unmapped !== undefined && !Array.isArray(documentValue.unmapped)) {
        report("unmapped must be an array.", "invalid-document");
      }
      if (documentValue.custom !== undefined && !Array.isArray(documentValue.custom)) {
        report("custom must be an array.", "invalid-document");
      }
      if (errors.length > 0) return { ok: false, errors, changed: false };

      const temp = createKeymap({ registry, platform, layoutTag });
      if (documentValue.singleKeyNavigation === false) temp.setSingleKeyNavigation(false);
      for (const key of documentValue.unmapped || []) {
        if (typeof key !== "string" || !defaultsByKey.has(key)) {
          report(`unmapped entry ${JSON.stringify(key)} does not name a default binding.`, "unknown-binding");
          continue;
        }
        const existing = defaultsByKey.get(key);
        if (existing.fixed) {
          report(`fixed layer binding ${key} cannot be unmapped.`, "fixed-binding");
          continue;
        }
        temp._markUnmapped(key);
      }
      if (errors.length > 0) return { ok: false, errors, changed: false };

      const customs = documentValue.custom || [];
      for (let index = 0; index < customs.length; index += 1) {
        const raw = customs[index];
        const prefix = `custom[${index}]`;
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          report(`${prefix} must be an object.`, "invalid-document");
          continue;
        }
        if (typeof raw.commandId !== "string" || typeof raw.chord !== "string") {
          report(`${prefix} needs string commandId and chord.`, "invalid-document");
          continue;
        }
        const result = temp.addBinding(raw.commandId, raw.chord, {
          scope: raw.scope,
          mode: raw.mode,
          layouts: raw.layouts,
          platforms: raw.platforms,
          confirmShadow: true,
        });
        if (!result.ok) {
          for (const error of result.errors) {
            report(`${prefix} (${raw.commandId}): ${error.message}`, error.code);
          }
        }
      }
      if (errors.length > 0) return { ok: false, errors, changed: false };
      if (config.dryRun) {
        return { ok: true, dryRun: true, document: temp.exportDocument(), errors: [], changed: false };
      }
      unmapped.clear();
      for (const key of temp._unmappedKeys()) unmapped.add(key);
      custom = temp._customEntries().map((entry) => ({ ...entry, warnings: entry.warnings.slice() }));
      singleKeyNavigation = temp.isSingleKeyNavigationEnabled();
      return { ok: true, document: exportDocument(), errors: [], changed: true };
    }

    function findEffective(options) {
      const config = options || {};
      const scopes = config.scopes || null;
      const mode = config.mode || "normal";
      const layout = config.layout || null;
      const platformFilter = config.platform || platform;
      const matches = [];
      for (const entry of effective()) {
        if (!entry.functional) continue;
        if (scopes && !scopes.includes(entry.scope)) continue;
        if (entry.mode && entry.mode !== mode) continue;
        if (entry.layouts && layout && !entry.layouts.includes(layout)) continue;
        if (!platformMatches(entry.platforms, platformFilter)) continue;
        matches.push(entry);
      }
      return matches;
    }

    function setSingleKeyNavigation(enabled) {
      singleKeyNavigation = Boolean(enabled);
      return singleKeyNavigation;
    }

    return {
      registry,
      platform,
      layoutTag,
      effective,
      bindingsForCommand,
      addBinding,
      unmapChord,
      unmapCommand,
      removeCustomBinding,
      resetCommand,
      resetAll,
      exportDocument,
      importDocument,
      findEffective,
      setSingleKeyNavigation,
      isSingleKeyNavigationEnabled: () => singleKeyNavigation,
      _markUnmapped: (key) => unmapped.add(key),
      _unmappedKeys: () => Array.from(unmapped),
      _customEntries: () => custom.map((entry) => ({ ...entry })),
    };
  }

  function createKeyEngine(config) {
    const settings = config || {};
    const registry = settings.registry || Commands.createRegistry();
    const keymap = settings.keymap || createKeymap({ registry, platform: settings.platform || "mac" });
    const platform = settings.platform || keymap.platform || "mac";
    const dispatchCommand = settings.dispatch || (() => undefined);
    const announce = settings.announce || (() => undefined);
    const focusTarget = settings.focusTarget || (() => true);
    const schedulePendingHint = settings.schedulePendingHint || null;
    const onIndicatorChange = settings.onIndicatorChange || (() => undefined);
    const onLayerChange = settings.onLayerChange || (() => undefined);

    let nextLayerId = 1;
    let cancelPendingHint = null;
    const layers = [];
    const focusHistory = [];
    const state = {
      mode: "normal",
      compositionDepth: 0,
      deadKeyPending: false,
      pending: { tokens: [], count: 0 },
      env: {
        connected: true,
        stale: false,
        readOnly: false,
        conflict: false,
        capabilities: {},
        layout: "list",
        surface: "list",
        viewId: "view-1",
        ids: [],
        activeId: null,
        selectedIds: [],
        anchorId: null,
        taskFocused: false,
        targetKind: null,
        hasView: true,
        undoAvailable: false,
        redoAvailable: false,
        undoDeleteWarning: "",
        historyPending: false,
        viewDirty: false,
        dragging: false,
        filterOpen: false,
        frozenTargets: false,
        editorPending: false,
        lifecyclePending: false,
        bulkPending: false,
        bulkReasons: {},
      },
      lastDispatch: null,
      lastResult: null,
      focusLocator: null,
    };

    function layersSnapshot() {
      return layers.map((layer) => ({ ...layer }));
    }

    function hasLayer(kind) {
      return layers.some((layer) => layer.kind === kind);
    }

    function topLayer() {
      return layers.length ? layers[layers.length - 1] : null;
    }

    function clearPendingHint() {
      if (typeof cancelPendingHint === "function") {
        cancelPendingHint();
      }
      cancelPendingHint = null;
    }

    function indicatorLabel() {
      const top = topLayer();
      let base = "NORMAL";
      if (top) {
        if (top.kind === "palette") base = top.data && top.data.commandLine ? "COMMAND" : "PALETTE";
        else if (top.kind === "help") base = "HELP";
        else if (top.kind === "modal") base = "MODAL";
        else if (top.kind === "editor" || top.kind === "composer") base = "EDIT";
        else if (top.kind === "peek") base = "PEEK";
        else if (top.kind === "detail") base = "NORMAL";
        else base = String(top.kind || "NORMAL").toUpperCase();
      } else if (state.mode === "visual") {
        base = "VISUAL";
      }
      const parts = [base];
      if (state.pending.count > 0) parts.push(String(state.pending.count));
      if (state.pending.tokens.length > 0) parts.push(`${state.pending.tokens.join("")}…`);
      return parts.join(" ");
    }

    function emitIndicator() {
      const label = indicatorLabel();
      onIndicatorChange(label);
      return label;
    }

    function scheduleHintIfPending() {
      clearPendingHint();
      const pendingActive = state.pending.tokens.length > 0 || state.pending.count > 0;
      if (!pendingActive || typeof schedulePendingHint !== "function") return;
      const label = indicatorLabel();
      cancelPendingHint = schedulePendingHint(() => {
        cancelPendingHint = null;
        if (state.pending.tokens.length > 0 || state.pending.count > 0) {
          announce(label);
        }
      }, 350);
    }

    function clearPending(options) {
      const config = options || {};
      const had = state.pending.tokens.length > 0 || state.pending.count > 0;
      state.pending = { tokens: [], count: 0 };
      state.deadKeyPending = false;
      clearPendingHint();
      if (had && config.emit !== false) emitIndicator();
      return had;
    }

    function envSignature() {
      const env = state.env;
      return [
        env.viewId,
        env.layout,
        env.surface,
        env.targetKind || "",
        env.taskFocused ? "task" : "view",
      ].join("|");
    }

    function maybeResetForViewChange(previousSignature) {
      if (previousSignature === envSignature()) return false;
      const top = topLayer();
      if (!top) {
        clearPending();
        if (state.mode === "visual") {
          state.mode = "normal";
          emitIndicator();
        }
      }
      return true;
    }

    function getContext() {
      const env = state.env;
      const ids = env.ids || [];
      const selected = env.selectedIds || [];
      const selectedOrdered = ids.length
        ? ids.filter((id) => selected.includes(id))
        : selected.slice();
      const targetIds = selectedOrdered.length > 0
        ? selectedOrdered
        : env.activeId
          ? [env.activeId]
          : [];
      return {
        connected: env.connected,
        stale: env.stale,
        readOnly: env.readOnly,
        conflict: env.conflict,
        capabilities: env.capabilities || {},
        layout: env.layout,
        surface: env.surface,
        viewId: env.viewId,
        ids,
        activeId: env.activeId,
        selectedIds: selected.slice(),
        selectedOrdered,
        anchorId: env.anchorId,
        hasSelectionAnchor: Boolean(env.anchorId),
        hasSelection: selectedOrdered.length > 0 || selected.length > 0,
        selectionCount: selectedOrdered.length || selected.length,
        hasTarget: targetIds.length > 0,
        targetIds,
        mode: state.mode === "visual" ? "visual" : "normal",
        hasView: Boolean(env.hasView),
        undoAvailable: Boolean(env.undoAvailable),
        redoAvailable: Boolean(env.redoAvailable),
        undoDeleteWarning:
          typeof env.undoDeleteWarning === "string" ? env.undoDeleteWarning : "",
        historyPending: Boolean(env.historyPending),
        editorPending: Boolean(env.editorPending),
        lifecyclePending: Boolean(env.lifecyclePending),
        bulkPending: Boolean(env.bulkPending),
        bulkReasons:
          env.bulkReasons && typeof env.bulkReasons === "object" ? env.bulkReasons : {},
        viewDirty: Boolean(env.viewDirty),
        editorActive: hasLayer("editor") || hasLayer("composer"),
        dragging: Boolean(env.dragging),
        filterOpen: Boolean(env.filterOpen),
        frozenTargets: Boolean(env.frozenTargets),
        taskFocused: Boolean(env.taskFocused),
        targetKind: env.targetKind,
      };
    }

    function isDetailOrPeekSurface() {
      const top = topLayer();
      if (top && (top.kind === "detail" || top.kind === "peek")) return true;
      const env = state.env;
      return (
        env.surface === "detail" ||
        env.surface === "peek" ||
        env.targetKind === "task"
      );
    }

    function allowedScopes() {
      const top = topLayer();
      if (top) {
        if (top.kind === "palette") return ["palette"];
        if (top.kind === "help") return ["help"];
        if (top.kind === "editor") return ["editor"];
        if (top.kind === "composer") return ["composer"];
        if (top.kind === "modal") return ["modal"];
        if (top.kind === "peek" || top.kind === "detail") return ["task", "global"];
        return [top.scope || "modal"];
      }
      const env = state.env;
      const scopes = [];
      const targetKind = env.targetKind || null;
      if (targetKind === "triage" || env.surface === "triage") {
        return ["triage", "view", "global"];
      }
      if (targetKind === "inbox" || env.surface === "inbox") {
        return ["inbox", "view", "global"];
      }
      if (env.surface === "detail" || env.surface === "peek" || targetKind === "task") {
        return ["task", "global"];
      }
      if (env.taskFocused) scopes.push("task");
      if ((env.selectedIds || []).length > 0) scopes.push("bulk");
      scopes.push("view", "global");
      return scopes;
    }

    function tokenStartsWith(tokens, prefix) {
      if (prefix.length > tokens.length) return false;
      for (let index = 0; index < prefix.length; index += 1) {
        if (tokens[index] !== prefix[index]) return false;
      }
      return true;
    }

    function matchTokens(candidateTokens, options) {
      const config = options || {};
      const scopes = allowedScopes();
      const layout = state.env.layout;
      const mode = state.mode === "visual" ? "visual" : "normal";
      const effectiveBindings = keymap.findEffective({ scopes, mode, layout, platform });
      const sorted = effectiveBindings
        .filter((entry) => scopes.includes(entry.scope))
        .sort((a, b) => {
          const scopeDiff = scopes.indexOf(a.scope) - scopes.indexOf(b.scope);
          if (scopeDiff !== 0) return scopeDiff;
          const aModeSpecific = a.mode ? 0 : 1;
          const bModeSpecific = b.mode ? 0 : 1;
          if (aModeSpecific !== bModeSpecific) return aModeSpecific - bModeSpecific;
          const aLayoutSpecific = a.layouts ? 0 : 1;
          const bLayoutSpecific = b.layouts ? 0 : 1;
          return aLayoutSpecific - bLayoutSpecific;
        });
      const exact = [];
      const prefixes = [];
      const singleKeyOff = !keymap.isSingleKeyNavigationEnabled();
      const detailOrPeek = isDetailOrPeekSurface();
      for (const entry of sorted) {
        if (singleKeyOff && !entry.fixed && !isSingleKeyNavigationEligible(entry.chord)) {
          continue;
        }
        if (
          entry.scope === "task" &&
          !detailOrPeek &&
          !BOARD_TASK_COMMANDS.has(entry.commandId)
        ) {
          continue;
        }
        if (entry.tokens.length === candidateTokens.length && tokenStartsWith(entry.tokens, candidateTokens)) {
          exact.push(entry);
        } else if (config.allowPrefix && entry.tokens.length > candidateTokens.length && tokenStartsWith(entry.tokens, candidateTokens)) {
          prefixes.push(entry);
        }
      }
      return { exact, prefixes };
    }

    function buildTarget(command, ctx, count, override) {
      const target = {
        kind: "app",
        commandId: command ? command.id : null,
        viewId: ctx.viewId || null,
        surface: ctx.surface || null,
        layout: ctx.layout || null,
        activeId: ctx.activeId || null,
        selectedIds: ctx.selectedIds ? ctx.selectedIds.slice() : [],
        anchorId: ctx.anchorId || null,
        count,
        ids: [],
      };
      const iface = command || {};
      if (iface.requiresTarget || iface.scope === "task" || iface.scope === "bulk") {
        target.kind = "nodes";
        target.ids = ctx.targetIds.slice();
        target.mode = ctx.hasSelection ? "bulk" : "single";
        target.bulk = ctx.hasSelection && target.ids.length > 1;
      } else if (iface.requiresView || iface.scope === "view") {
        target.kind = "view";
      } else if (iface.scope === "triage" || iface.scope === "inbox") {
        target.kind = "nodes";
        target.ids = ctx.targetIds.slice();
        target.mode = ctx.hasSelection ? "bulk" : "single";
        target.bulk = ctx.hasSelection && target.ids.length > 1;
      }
      if (override) {
        return { ...target, ...override, kind: override.kind || target.kind, ids: override.ids ? override.ids.slice() : target.ids };
      }
      return target;
    }

    function buildLayerTarget(Layer, extra) {
      return {
        kind: "layer",
        layer: Layer.kind,
        layerId: Layer.id,
        returnTarget: Layer.returnTarget || null,
        viewId: state.env.viewId || null,
        activeId: state.env.activeId || null,
        ids: (state.env.ids || []).slice(),
        ...(extra || {}),
      };
    }

    function dispatchPayload(commandId, target, options) {
      const config = options || {};
      const command = registry.get(commandId);
      const payload = {
        commandId,
        target,
        args: config.args || {},
        count: config.count === undefined ? 1 : config.count,
        requestedCount: config.requestedCount === undefined ? 0 : config.requestedCount,
        source: config.source || "key",
        binding: config.binding || null,
        chord: config.chord || null,
      };
      state.lastDispatch = payload;
      const result = dispatchCommand(payload);
      return { payload, result };
    }

    function announceDisabled(commandId, reason) {
      const message = reason || "Command is unavailable.";
      announce(message);
      return {
        matched: true,
        prevented: true,
        commandId,
        dispatched: false,
        disabled: true,
        reason: message,
        announced: message,
      };
    }

    function dispatchBinding(binding, chord, sequenceTokens) {
      const command = registry.get(binding.commandId);
      if (!command) return null;
      const requestedCount = state.pending.count || 0;
      const ctx = getContext();
      const status = Commands.commandStatus(command, ctx);
      clearPending({ emit: false });
      emitIndicator();
      if (!status.enabled) {
        const disabledResult = announceDisabled(command.id, status.reason);
        return {
          ...disabledResult,
          binding: { chord: binding.chord, scope: binding.scope, mode: binding.mode || null, source: binding.source },
          sequence: sequenceTokens || null,
        };
      }
      const appliedCount = command.countAware ? Math.max(1, requestedCount || 1) : 1;
      const target = buildTarget(command, ctx, appliedCount);
      const args = {
        count: appliedCount,
        requestedCount,
        chord: binding.chord,
        scope: binding.scope,
      };
      if (command.id === "node.set_rank") {
        args.direction = binding.chord.includes("Shift+J") ? "down" : "up";
      }
      if (command.id === "node.reorder_subtree") {
        if (binding.chord.includes("Alt+Shift+J")) args.direction = "down";
        else if (binding.chord.includes("Alt+Shift+K")) args.direction = "up";
      }
      const dispatched = dispatchPayload(command.id, target, {
        args,
        count: appliedCount,
        requestedCount,
        source: "key",
        binding: {
          chord: binding.chord,
          scope: binding.scope,
          mode: binding.mode || null,
          source: binding.source,
        },
        chord,
      });
      return {
        matched: true,
        prevented: true,
        commandId: command.id,
        dispatched: true,
        target,
        payload: dispatched.payload,
        result: dispatched.result,
        count: appliedCount,
        requestedCount,
        sequence: sequenceTokens || null,
        binding: dispatched.payload.binding,
      };
    }

    function countsAllowed() {
      if (topLayer()) return false;
      const env = state.env;
      if (state.mode !== "normal" && state.mode !== "visual") return false;
      if (
        env.targetKind === "triage" ||
        env.targetKind === "inbox" ||
        env.surface === "triage" ||
        env.surface === "inbox" ||
        env.surface === "detail" ||
        env.surface === "peek"
      ) {
        return false;
      }
      return ["list", "board", "outline"].includes(normalizeLayout(env.layout));
    }

    function isSingleDigit(chord) {
      return /^[0-9]$/.test(chord);
    }

    function resolveChord(chord) {
      const match = matchTokens([chord], { allowPrefix: true });
      if (match.exact.length > 0) {
        return dispatchBinding(match.exact[0], chord, null);
      }
      if (match.prefixes.length > 0) {
        const count = state.pending.count;
        state.pending = { tokens: [chord], count };
        emitIndicator();
        scheduleHintIfPending();
        return {
          matched: true,
          prevented: true,
          pending: true,
          pendingKind: "sequence",
          indicator: indicatorLabel(),
          count,
        };
      }
      if (state.pending.count > 0 || state.pending.tokens.length > 0) {
        clearPending();
      }
      return { matched: false, prevented: false };
    }

    function continueSequence(chord) {
      const candidate = state.pending.tokens.concat([chord]);
      const match = matchTokens(candidate, { allowPrefix: true });
      if (match.exact.length > 0) {
        const binding = match.exact[0];
        const count = state.pending.count;
        state.pending.tokens = candidate;
        state.pending.count = count;
        return dispatchBinding(binding, chord, candidate.slice());
      }
      if (match.prefixes.length > 0) {
        state.pending.tokens = candidate;
        emitIndicator();
        scheduleHintIfPending();
        return {
          matched: true,
          prevented: true,
          pending: true,
          pendingKind: "sequence",
          indicator: indicatorLabel(),
        };
      }
      const cancelledTokens = state.pending.tokens.slice();
      clearPending();
      return {
        matched: true,
        prevented: true,
        cancelledSequence: true,
        cancelledTokens: cancelledTokens.concat([chord]),
        indicator: indicatorLabel(),
      };
    }

    function escapeCloseLayer(layer, commandId) {
      const target = buildLayerTarget(layer, { commandId });
      const dispatched = dispatchPayload(commandId, target, {
        source: "key",
        args: { layer: layer.kind, returnTarget: layer.returnTarget || null },
        chord: "Esc",
      });
      const closed = closeLayer({ restoreFocus: true });
      return {
        handled: true,
        prevented: true,
        commandId,
        payload: dispatched.payload,
        result: dispatched.result,
        layerClosed: true,
        restored: closed ? closed.restored : null,
        indicator: indicatorLabel(),
      };
    }

    function handleEscape() {
      const top = topLayer();
      if (top && top.kind === "composer") {
        const data = top.data || {};
        const target = buildLayerTarget(top, { commandId: "editor.cancel" });
        const dispatched = dispatchPayload("editor.cancel", target, {
          source: "key",
          args: {
            dirty: Boolean(data.dirty),
            multiline: Boolean(data.multiline),
            draft: data.draft === undefined ? null : data.draft,
          },
          chord: "Esc",
        });
        clearPending({ emit: false });
        return {
          handled: true,
          prevented: true,
          commandId: "editor.cancel",
          payload: dispatched.payload,
          result: dispatched.result,
          layerClosed: false,
          indicator: indicatorLabel(),
        };
      }
      if (top && ["palette", "help", "modal", "peek", "picker"].includes(top.kind)) {
        if (top.kind === "modal" && top.data && top.data.pending) {
          announce("A bulk action is in progress; wait for the receipt.");
          return {
            handled: true,
            prevented: true,
            action: "modal-pending",
            commandId: null,
            payload: null,
            result: null,
            layerClosed: false,
            indicator: indicatorLabel(),
          };
        }
        if (top.kind === "palette") {
          const data = top.data || {};
          let depth = 1;
          if (Array.isArray(data.pages)) depth = data.pages.length;
          else if (typeof data.pageCount === "number") depth = data.pageCount;
          if (depth > 1) {
            if (Array.isArray(top.data.pages)) top.data.pages.pop();
            else top.data.pageCount = depth - 1;
            const target = buildLayerTarget(top, { commandId: "palette.pageBack" });
            const dispatched = dispatchPayload("palette.pageBack", target, {
              source: "key",
              args: { pageDepth: depth - 1 },
              chord: "Esc",
            });
            return {
              handled: true,
              prevented: true,
              commandId: "palette.pageBack",
              payload: dispatched.payload,
              result: dispatched.result,
              layerClosed: false,
              indicator: indicatorLabel(),
            };
          }
          return escapeCloseLayer(top, "palette.close");
        }
        if (top.kind === "help") return escapeCloseLayer(top, "help.close");
        if (top.kind === "peek") return escapeCloseLayer(top, "peek.close");
        return escapeCloseLayer(top, "modal.cancel");
      }

      if (state.env.dragging) {
        state.env.dragging = false;
        const target = buildTarget({ id: "drag.cancel", scope: "global" }, getContext(), 1);
        const dispatched = dispatchPayload("drag.cancel", target, { source: "key", args: {}, chord: "Esc" });
        announce("Drag cancelled.");
        return { handled: true, prevented: true, commandId: "drag.cancel", payload: dispatched.payload, result: dispatched.result };
      }

      if (top && top.kind === "editor") {
        if (state.env.editorPending) {
          announce("Save in progress; wait for the result before cancelling.");
          return {
            handled: true,
            prevented: true,
            action: "editor-pending",
            commandId: null,
            payload: null,
            result: null,
            layerClosed: false,
            indicator: indicatorLabel(),
          };
        }
        const data = top.data || {};
        const target = buildLayerTarget(top, { commandId: "editor.cancel" });
        const dispatched = dispatchPayload("editor.cancel", target, {
          source: "key",
          args: {
            dirty: Boolean(data.dirty),
            multiline: Boolean(data.multiline),
            draft: data.draft === undefined ? null : data.draft,
          },
          chord: "Esc",
        });
        clearPending({ emit: false });
        const closed = closeLayer({ restoreFocus: true });
        return {
          handled: true,
          prevented: true,
          commandId: "editor.cancel",
          payload: dispatched.payload,
          result: dispatched.result,
          layerClosed: true,
          restored: closed ? closed.restored : null,
          indicator: indicatorLabel(),
        };
      }

      if (state.pending.tokens.length > 0 || state.pending.count > 0) {
        const previous = `${state.pending.tokens.join("")}${state.pending.count || ""}`;
        clearPending();
        return {
          handled: true,
          prevented: true,
          action: "clear-pending",
          cleared: previous,
          indicator: indicatorLabel(),
        };
      }

      if (state.env.filterOpen) {
        state.env.filterOpen = false;
        const target = buildTarget({ id: "filter.close", scope: "view" }, getContext(), 1);
        const dispatched = dispatchPayload("app.escape", target, {
          source: "key",
          args: { layer: "filter" },
          chord: "Esc",
        });
        return { handled: true, prevented: true, commandId: "app.escape", payload: dispatched.payload };
      }

      if (state.mode === "visual") {
        state.mode = "normal";
        const ctx = getContext();
        const clearedIds = state.env.selectedIds.slice();
        state.env.selectedIds = [];
        state.env.anchorId = null;
        const target = buildTarget({ id: "selection.clear", scope: "view" }, getContext(), 1);
        const dispatched = dispatchPayload("selection.clear", target, {
          source: "key",
          args: { visual: true, ids: clearedIds },
          chord: "Esc",
        });
        announce("Visual selection cancelled.");
        emitIndicator();
        return {
          handled: true,
          prevented: true,
          commandId: "selection.clear",
          action: "cancel-visual",
          payload: dispatched.payload,
          indicator: indicatorLabel(),
        };
      }

      if (state.env.selectedIds.length > 0) {
        const clearedIds = state.env.selectedIds.slice();
        state.env.selectedIds = [];
        state.env.anchorId = null;
        const target = buildTarget({ id: "selection.clear", scope: "view" }, getContext(), 1);
        const dispatched = dispatchPayload("selection.clear", target, {
          source: "key",
          args: { visual: false, ids: clearedIds },
          chord: "Esc",
        });
        announce("Selection cleared.");
        return {
          handled: true,
          prevented: true,
          commandId: "selection.clear",
          action: "clear-selection",
          payload: dispatched.payload,
          indicator: indicatorLabel(),
        };
      }

      if (top && top.kind === "detail") {
        return escapeCloseLayer(top, "detail.close");
      }

      if (state.env.surface === "detail") {
        const command = registry.get("detail.close");
        if (command) {
          const target = buildTarget(command, getContext(), 1);
          const dispatched = dispatchPayload("detail.close", target, {
            source: "key",
            args: { layer: "detail" },
            chord: "Esc",
          });
          return {
            handled: true,
            prevented: true,
            dispatched: true,
            commandId: "detail.close",
            payload: dispatched.payload,
            result: dispatched.result,
            layerClosed: false,
            restored: null,
            indicator: indicatorLabel(),
          };
        }
      }

      return { handled: false, prevented: false, action: "noop" };
    }

    function suppress(reason) {
      return { matched: false, prevented: false, suppressed: true, reason };
    }

    function fieldInvoke(commandId, args, chord) {
      const result = invoke(commandId, { source: "key", args: args || {}, chord, field: true });
      if (result.disabled) {
        return {
          ...result,
          matched: true,
          prevented: true,
        };
      }
      if (!result.found) {
        return suppress("field-unmapped");
      }
      return {
        matched: true,
        prevented: true,
        commandId,
        dispatched: true,
        target: result.target,
        payload: result.payload,
        result: result.result,
        field: true,
      };
    }

    function handleEditable(chord) {
      const top = topLayer();
      if (chord === "Esc") {
        if (!top) return suppress("editable");
        if (["palette", "help", "modal", "editor", "composer", "peek"].includes(top.kind)) {
          return handleEscape();
        }
        return suppress("editable");
      }
      if (!top) return suppress("editable");
      if (top.kind === "palette") {
        const data = top.data || {};
        if (chord === "Mod+K") return fieldInvoke("palette.open", { toggle: true }, chord);
        if (chord === "Enter") return fieldInvoke("palette.accept", {}, chord);
        if (chord === "ArrowDown") return fieldInvoke("palette.moveNext", {}, chord);
        if (chord === "ArrowUp") return fieldInvoke("palette.movePrevious", {}, chord);
        if (chord === "PageDown") return fieldInvoke("palette.pageDown", {}, chord);
        if (chord === "PageUp") return fieldInvoke("palette.pageUp", {}, chord);
        if (chord === "Tab") return fieldInvoke("palette.tab", { reverse: false }, chord);
        if (chord === "Shift+Tab") return fieldInvoke("palette.tab", { reverse: true }, chord);
        if (chord === "Backspace") {
          const query = typeof data.query === "string" ? data.query : "";
          const depth = Array.isArray(data.pages)
            ? data.pages.length
            : typeof data.pageCount === "number"
              ? data.pageCount
              : 1;
          if (query.length === 0 && depth > 1) {
            return fieldInvoke("palette.pageBack", { pageDepth: depth - 1 }, chord);
          }
          return suppress("editable");
        }
        return suppress("editable");
      }
      if (top.kind === "help") {
        if (chord === "Tab") return fieldInvoke("help.tab", { reverse: false }, chord);
        if (chord === "Shift+Tab") return fieldInvoke("help.tab", { reverse: true }, chord);
        return suppress("editable");
      }
      if (top.kind === "editor") {
        const data = top.data || {};
        if (chord === "Mod+Enter") return fieldInvoke("editor.commit", {}, chord);
        if (chord === "Mod+K") return fieldInvoke("palette.open", {}, chord);
        if (chord === "Enter" && data.multiline === false) return fieldInvoke("editor.commit", {}, chord);
        return suppress("editable");
      }
      if (top.kind === "composer") {
        if (chord === "Mod+Enter") return fieldInvoke("editor.commit", {}, chord);
        return suppress("editable");
      }
      if (top.kind === "modal") {
        return suppress("editable");
      }
      return suppress("editable");
    }

    function handleKey(event) {
      const input = event || {};
      if (input.defaultPrevented) {
        return { matched: false, prevented: false, skipped: "default-prevented" };
      }
      const composing =
        Boolean(input.isComposing) ||
        state.compositionDepth > 0 ||
        input.keyCode === 229 ||
        input.key === "Process";
      if (composing) {
        const result = suppress("composition");
        state.lastResult = result;
        return result;
      }
      if (state.deadKeyPending && isModifierKeyEvent(input) && input.key !== "Dead") {
        state.deadKeyPending = false;
      }
      const optionChord = macOptionLetterChord(input, platform);
      if (optionChord) {
        const match = matchTokens([optionChord], { allowPrefix: false });
        const binding = match.exact[0] || null;
        if (binding) {
          state.deadKeyPending = false;
          const result = dispatchBinding(binding, optionChord, null);
          state.lastResult = result;
          return result;
        }
      }
      if (input.key === "Dead") {
        state.deadKeyPending = true;
        const result = suppress("dead-key");
        state.lastResult = result;
        return result;
      }
      if (state.deadKeyPending) {
        state.deadKeyPending = false;
        const result = suppress("dead-key");
        state.lastResult = result;
        return result;
      }
      const altGraph =
        (typeof input.getModifierState === "function" && input.getModifierState("AltGraph")) ||
        (Boolean(input.ctrlKey) && Boolean(input.altKey));
      if (altGraph) {
        const result = suppress("altgr");
        state.lastResult = result;
        return result;
      }
      if (isComposedOrMismatchedKey(input)) {
        const hadPending = state.pending.tokens.length > 0 || state.pending.count > 0;
        if (hadPending) clearPending();
        const result = { ...suppress("composed-key"), indicator: indicatorLabel() };
        state.lastResult = result;
        return result;
      }
      const chord = normalizeKeyEvent(input, platform);
      if (input.editable) {
        if (state.pending.tokens.length > 0 || state.pending.count > 0) clearPending();
        const result = handleEditable(chord);
        state.lastResult = result;
        return result;
      }
      if (chord === null) {
        const had = state.pending.tokens.length > 0 || state.pending.count > 0;
        if (had) clearPending();
        const result = {
          matched: false,
          prevented: false,
          reason: had ? "pending-cleared" : "modifier",
          indicator: indicatorLabel(),
        };
        state.lastResult = result;
        return result;
      }
      if (chord === "Esc") {
        const result = handleEscape();
        state.lastResult = result;
        return result;
      }
      if (input.nativeControl) {
        const overlay = topLayer();
        if (
          overlay &&
          ["palette", "help"].includes(overlay.kind) &&
          (chord === "Tab" || chord === "Shift+Tab")
        ) {
          const trapResult = resolveChord(chord);
          if (trapResult.matched) {
            state.lastResult = trapResult;
            return trapResult;
          }
        }
        if (overlay && overlay.kind === "help" && chord === "/") {
          const searchResult = resolveChord(chord);
          if (searchResult.matched) {
            state.lastResult = searchResult;
            return searchResult;
          }
        }
        if (
          (chord === "Mod+Z" || chord === "Mod+Shift+Z" || chord === "Mod+Y") &&
          (!overlay || !["palette", "help", "modal", "editor"].includes(overlay.kind))
        ) {
          const match = matchTokens([chord], { allowPrefix: false });
          const binding = match.exact[0] || null;
          if (
            binding &&
            (binding.commandId === "edit.undo" || binding.commandId === "edit.redo")
          ) {
            if (state.pending.tokens.length > 0 || state.pending.count > 0) clearPending();
            const undoResult = dispatchBinding(binding, chord, null);
            state.lastResult = undoResult;
            return undoResult;
          }
        }
        if (chord === "Mod+K") {
          if (state.pending.tokens.length > 0 || state.pending.count > 0) clearPending();
          const result = resolveChord(chord);
          state.lastResult = result;
          return result;
        }
        if (state.pending.tokens.length > 0 || state.pending.count > 0) clearPending();
        const result = { matched: false, prevented: false, nativeControl: true, indicator: indicatorLabel() };
        state.lastResult = result;
        return result;
      }

      const fixedLayerOpen =
        topLayer() && ["palette", "help", "modal", "editor"].includes(topLayer().kind);
      if (
        !keymap.isSingleKeyNavigationEnabled() &&
        !fixedLayerOpen &&
        !isSingleKeyNavigationEligible(chord)
      ) {
        if (state.pending.tokens.length > 0 || state.pending.count > 0) clearPending();
        const result = {
          matched: false,
          prevented: false,
          disabledByPreference: "single-key-navigation-off",
          indicator: indicatorLabel(),
        };
        state.lastResult = result;
        return result;
      }
      if (!keymap.isSingleKeyNavigationEnabled() && state.pending.tokens.length > 0) {
        clearPending();
      }

      let result;
      if (state.pending.tokens.length > 0) {
        if (chordHasModifier(chord)) {
          clearPending();
          result = resolveChord(chord);
        } else {
          result = continueSequence(chord);
        }
        state.lastResult = result;
        return result;
      }

      if (countsAllowed() && isSingleDigit(chord)) {
        if (chord === "0") {
          if (state.pending.count > 0) {
            clearPending();
            result = {
              matched: false,
              prevented: false,
              cleared: "count",
              indicator: indicatorLabel(),
            };
          } else {
            result = { matched: false, prevented: false, indicator: indicatorLabel() };
          }
          state.lastResult = result;
          return result;
        }
        const next = Math.min(99, (state.pending.count || 0) * 10 + Number(chord));
        state.pending.count = next;
        emitIndicator();
        scheduleHintIfPending();
        result = {
          matched: true,
          prevented: true,
          pending: true,
          pendingKind: "count",
          count: next,
          indicator: indicatorLabel(),
        };
        state.lastResult = result;
        return result;
      }

      if (state.pending.count > 0 && chordHasModifier(chord)) {
        clearPending();
      }
      result = resolveChord(chord);
      state.lastResult = result;
      return result;
    }

    function handleKeyUp() {
      return { matched: false, prevented: false };
    }

    function compositionStart() {
      state.compositionDepth += 1;
      state.deadKeyPending = false;
      clearPending({ emit: false });
      emitIndicator();
      return { depth: state.compositionDepth, composing: true };
    }

    function compositionUpdate() {
      return { depth: state.compositionDepth, composing: state.compositionDepth > 0 };
    }

    function compositionEnd() {
      state.compositionDepth = Math.max(0, state.compositionDepth - 1);
      clearPending({ emit: false });
      emitIndicator();
      return { depth: state.compositionDepth, composing: state.compositionDepth > 0 };
    }

    function restoreFocus(target) {
      if (!target) {
        return { attempted: [], accepted: null };
      }
      const candidates = [];
      const inlineTitle = target.inlineTitle === true ? true : undefined;
      if (target.fieldTrigger !== undefined && target.fieldTrigger !== null) {
        candidates.push({
          surface: target.surface || null,
          viewId: target.viewId || null,
          fieldTrigger: target.fieldTrigger,
          fieldSurface: target.fieldSurface || null,
          nodeId: target.nodeId || target.itemId || null,
        });
      }
      if (target.itemId !== undefined && target.itemId !== null) {
        candidates.push({ surface: target.surface || null, viewId: target.viewId || null, itemId: target.itemId, inlineTitle });
      }
      if (target.triggerId !== undefined && target.triggerId !== null) {
        candidates.push({ surface: target.surface || null, viewId: target.viewId || null, triggerId: target.triggerId, inlineTitle });
      }
      if (target.fieldId !== undefined && target.fieldId !== null) {
        candidates.push({ surface: target.surface || null, viewId: target.viewId || null, fieldId: target.fieldId, inlineTitle });
      }
      if (candidates.length === 0) {
        candidates.push({
          surface: target.surface || null,
          viewId: target.viewId || null,
          fieldId: target.fieldId || null,
          inlineTitle,
        });
      }
      const fallbacks = Array.isArray(target.fallbackOrder) && target.fallbackOrder.length > 0
        ? target.fallbackOrder
        : ["heading", "primaryAction"];
      for (const fallback of fallbacks) {
        candidates.push({
          surface: target.surface || null,
          viewId: target.viewId || null,
          fallback,
          inlineTitle,
        });
      }
      const attempted = [];
      let accepted = null;
      for (const candidate of candidates) {
        attempted.push(candidate);
        const ok = focusTarget(candidate);
        if (ok !== false) {
          accepted = candidate;
          break;
        }
      }
      state.focusLocator = accepted;
      const entry = { target, attempted, accepted };
      focusHistory.push(entry);
      return entry;
    }

    function openLayer(layerConfig) {
      const layer = {
        id: nextLayerId,
        kind: layerConfig.kind,
        scope: layerConfig.scope || null,
        returnTarget: layerConfig.returnTarget || null,
        data: layerConfig.data ? { ...layerConfig.data } : {},
      };
      nextLayerId += 1;
      layers.push(layer);
      clearPending({ emit: false });
      onLayerChange(layersSnapshot());
      emitIndicator();
      return layer;
    }

    function closeLayer(options) {
      const config = options || {};
      const layer = layers.pop();
      if (!layer) return null;
      let restored = null;
      if (config.restoreFocus !== false) {
        restored = restoreFocus(layer.returnTarget);
      }
      onLayerChange(layersSnapshot());
      emitIndicator();
      return { layer, restored };
    }

    function removeLayersByKind(kind, options) {
      const config = options || {};
      let removed = 0;
      for (let index = layers.length - 1; index >= 0; index -= 1) {
        if (layers[index].kind === kind) {
          layers.splice(index, 1);
          removed += 1;
        }
      }
      if (removed === 0) return 0;
      clearPending({ emit: false });
      let restored = null;
      if (config.restoreFocus) restored = restoreFocus(config.returnTarget || null);
      onLayerChange(layersSnapshot());
      emitIndicator();
      return { removed, restored };
    }

    function updateTopLayerData(partial) {
      const layer = topLayer();
      if (!layer) return null;
      layer.data = { ...(layer.data || {}), ...(partial || {}) };
      return layer;
    }

    function setMode(mode) {
      const next = mode === "visual" ? "visual" : "normal";
      if (next === state.mode) return state.mode;
      state.mode = next;
      clearPending({ emit: false });
      emitIndicator();
      return state.mode;
    }

    function setEnv(partial) {
      const previous = envSignature();
      const next = { ...(partial || {}) };
      if (next.layout !== undefined) next.layout = normalizeLayout(next.layout);
      if (next.surface === "backlog") next.surface = "list";
      state.env = { ...state.env, ...next };
      maybeResetForViewChange(previous);
      return getContext();
    }

    function setView(viewConfig) {
      const config = viewConfig || {};
      const previous = envSignature();
      const nextIds = config.ids ? config.ids.slice() : state.env.ids;
      const nextViewId = config.viewId !== undefined ? config.viewId : state.env.viewId;
      const nextLayout = normalizeLayout(
        config.layout !== undefined ? config.layout : state.env.layout
      );
      let nextSurface = config.surface !== undefined ? config.surface : state.env.surface;
      if (nextSurface === "backlog") nextSurface = "list";
      const nextTargetKind = config.targetKind !== undefined ? config.targetKind : state.env.targetKind;
      const nextTaskFocused =
        config.taskFocused !== undefined ? Boolean(config.taskFocused) : Boolean(state.env.taskFocused);
      const nextActiveId = config.activeId !== undefined ? config.activeId : state.env.activeId;
      const nextSelectedIds =
        config.selectedIds !== undefined
          ? config.selectedIds.slice()
          : state.env.selectedIds.slice();
      const nextAnchorId =
        config.anchorId !== undefined ? config.anchorId : state.env.anchorId;
      const nextSignature = [
        nextViewId,
        nextLayout,
        nextSurface,
        nextTargetKind || "",
        nextTaskFocused ? "task" : "view",
      ].join("|");
      const changed = previous !== nextSignature;
      const focusOrSelectionChanged =
        nextActiveId !== state.env.activeId ||
        nextSelectedIds.length !== (state.env.selectedIds || []).length ||
        nextSelectedIds.some((id, index) => id !== (state.env.selectedIds || [])[index]) ||
        nextAnchorId !== state.env.anchorId;
      const next = {
        ids: nextIds,
        viewId: nextViewId,
        layout: nextLayout,
        surface: nextSurface,
        targetKind: nextTargetKind,
        taskFocused: nextTaskFocused,
        activeId: nextActiveId,
        selectedIds: nextSelectedIds,
        anchorId: nextAnchorId,
      };
      if (config.hasView !== undefined) next.hasView = config.hasView;
      if (changed && config.selectedIds === undefined) {
        next.selectedIds = [];
        next.anchorId = config.anchorId !== undefined ? config.anchorId : null;
      }
      state.env = { ...state.env, ...next };
      if ((changed || focusOrSelectionChanged) && !topLayer()) {
        const hadPending = state.pending.tokens.length > 0 || state.pending.count > 0;
        if (hadPending || changed) clearPending({ emit: false });
        if (changed) {
          if (state.mode === "visual") state.mode = "normal";
          emitIndicator();
        } else if (hadPending) {
          emitIndicator();
        }
      }
      return getContext();
    }

    function setSelection(ids, anchorId) {
      const selected = Array.isArray(ids) ? ids.slice() : [];
      const changed =
        selected.length !== (state.env.selectedIds || []).length ||
        selected.some((id, index) => id !== (state.env.selectedIds || [])[index]);
      state.env.selectedIds = selected;
      if (anchorId !== undefined) {
        state.env.anchorId = anchorId;
      } else if (selected.length === 0) {
        state.env.anchorId = null;
      } else if (!state.env.anchorId) {
        state.env.anchorId = state.env.activeId || selected[0];
      }
      if (changed && !topLayer()) clearPending();
      return getContext();
    }

    function setActive(activeId) {
      const next = activeId === undefined ? null : activeId;
      const changed = next !== state.env.activeId;
      state.env.activeId = next;
      if (changed && !topLayer()) clearPending();
      return getContext();
    }

    function focusChanged() {
      const cleared = clearPending();
      return { cleared, indicator: indicatorLabel() };
    }

    function inputChanged() {
      const cleared = clearPending();
      return { cleared, indicator: indicatorLabel() };
    }

    function targetFor(commandId, count) {
      const command = registry.get(commandId);
      if (!command) return null;
      const ctx = getContext();
      return buildTarget(command, ctx, count || 1);
    }

    function invoke(commandId, options) {
      const config = options || {};
      if (
        state.deadKeyPending ||
        state.pending.tokens.length > 0 ||
        state.pending.count > 0
      ) {
        clearPending();
      }
      const command = registry.get(commandId);
      if (!command) {
        return { found: false, dispatched: false, error: `Unknown command id: ${commandId}` };
      }
      const ctx = getContext();
      const status = Commands.commandStatus(command, ctx);
      if (!status.enabled) {
        announce(status.reason || "Command is unavailable.");
        return {
          found: true,
          dispatched: false,
          disabled: true,
          commandId,
          reason: status.reason,
          announced: status.reason || "Command is unavailable.",
        };
      }
      const count = config.count === undefined ? 1 : config.count;
      const target = config.target
        ? buildTarget(command, ctx, count, config.target)
        : buildTarget(command, ctx, count);
      const dispatched = dispatchPayload(commandId, target, {
        args: { count, ...(config.args || {}) },
        count,
        requestedCount: config.requestedCount || 0,
        source: config.source || "command",
        chord: config.chord || null,
      });
      return {
        found: true,
        dispatched: true,
        commandId,
        target,
        payload: dispatched.payload,
        result: dispatched.result,
      };
    }

    function reset() {
      layers.length = 0;
      state.mode = "normal";
      state.compositionDepth = 0;
      state.deadKeyPending = false;
      state.pending = { tokens: [], count: 0 };
      state.env.selectedIds = [];
      state.env.anchorId = null;
      clearPendingHint();
      onLayerChange(layersSnapshot());
      emitIndicator();
    }

    emitIndicator();

    return {
      platform,
      registry,
      keymap,
      getContext,
      getIndicator: indicatorLabel,
      getMode: () => state.mode,
      setMode,
      setEnv,
      setView,
      setSelection,
      setActive,
      focusChanged,
      inputChanged,
      getLayers: layersSnapshot,
      topLayer,
      openLayer,
      closeLayer,
      removeLayersByKind,
      updateTopLayerData,
      restoreFocus,
      focusHistory,
      handleKey,
      handleKeyUp,
      handleEscape,
      compositionStart,
      compositionUpdate,
      compositionEnd,
      isComposing: () => state.compositionDepth > 0,
      targetFor,
      invoke,
      reset,
      getLastDispatch: () => state.lastDispatch,
      getLastResult: () => state.lastResult,
      getPending: () => ({ tokens: state.pending.tokens.slice(), count: state.pending.count }),
      getFocusLocator: () => state.focusLocator,
      _state: state,
    };
  }

  function applyMapCommand(keymap, line, options) {
    const parsed = Commands.parseCommandLine(line);
    if (parsed.kind === "error") {
      return {
        ok: false,
        applied: false,
        errors: [{ code: "invalid-command", message: parsed.error, context: line }],
        parsed,
      };
    }
    if (parsed.kind === "map") {
      const result = keymap.addBinding(parsed.commandId, parsed.chord, {
        scope: parsed.scope || undefined,
        confirmShadow: options && options.confirmShadow,
        platform: options && options.platform,
      });
      return { ...result, applied: Boolean(result.ok && result.saved), parsed };
    }
    if (parsed.kind === "unmap") {
      if (parsed.chord) {
        const result = keymap.unmapChord(parsed.chord, { scope: parsed.scope || undefined });
        return { ...result, applied: result.removed.length > 0, parsed };
      }
      const command = keymap.registry.get(parsed.commandId);
      if (command) {
        const result = keymap.unmapCommand(parsed.commandId);
        return { ...result, applied: result.removed.length > 0, parsed };
      }
      const result = keymap.unmapChord(parsed.commandId, {});
      return { ...result, applied: result.removed.length > 0, parsed };
    }
    return {
      ok: false,
      applied: false,
      errors: [
        {
          code: "not-map-command",
          message: "Only :map and :unmap change session bindings.",
        },
      ],
      parsed,
    };
  }

  function isEditableNode(node) {
    if (!node) return false;
    const tag = String(node.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (node.isContentEditable === true) return true;
    if (typeof node.getAttribute === "function") {
      const attr = node.getAttribute("contenteditable");
      if (attr !== null && attr !== undefined && attr !== "false") return true;
      const role = node.getAttribute("role");
      if (role === "textbox" || role === "searchbox" || role === "combobox") {
        if (tag === "INPUT" || tag === "TEXTAREA") return true;
      }
    }
    return false;
  }

  function defaultIsNativeControl(node) {
    if (!node) return false;
    const tag = String(node.tagName || "").toUpperCase();
    if (tag === "BUTTON" || tag === "A" || tag === "SUMMARY" || tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA") {
      return true;
    }
    if (typeof node.getAttribute === "function") {
      const role = node.getAttribute("role");
      if (
        ["button", "link", "checkbox", "radio", "switch", "menuitem", "option", "tab", "group"].includes(
          role
        )
      ) {
        return true;
      }
    }
    return false;
  }

  function attachDomAdapter(options) {
    const config = options || {};
    const doc = config.document;
    const engine = config.engine;
    if (!doc || typeof doc.addEventListener !== "function" || !engine) {
      return { detach() {}, attached: false };
    }
    const isEditable = config.isEditable || isEditableNode;
    const isNativeControl = config.isNativeControl || defaultIsNativeControl;

    function toSnapshot(event) {
      const target = event.target || null;
      return {
        code: event.code,
        key: event.key,
        keyCode: event.keyCode || event.which || 0,
        ctrlKey: Boolean(event.ctrlKey),
        metaKey: Boolean(event.metaKey),
        altKey: Boolean(event.altKey),
        shiftKey: Boolean(event.shiftKey),
        isComposing: Boolean(event.isComposing),
        defaultPrevented: Boolean(event.defaultPrevented),
        getModifierState:
          typeof event.getModifierState === "function"
            ? (name) => event.getModifierState(name)
            : undefined,
        editable: isEditable(target),
        nativeControl: isNativeControl(target),
        repeat: Boolean(event.repeat),
      };
    }

    function onKeyDown(event) {
      const snapshot = toSnapshot(event);
      const result = engine.handleKey(snapshot);
      if (result && result.prevented && !event.defaultPrevented && typeof event.preventDefault === "function") {
        event.preventDefault();
      }
      return result;
    }

    function onKeyUp(event) {
      engine.handleKeyUp(toSnapshot(event));
    }

    function onCompositionStart() {
      engine.compositionStart();
    }

    function onCompositionUpdate() {
      engine.compositionUpdate();
    }

    function onCompositionEnd() {
      engine.compositionEnd();
    }

    function onFocusIn() {
      if (typeof engine.focusChanged === "function") engine.focusChanged();
    }

    function onInput() {
      if (typeof engine.inputChanged === "function") engine.inputChanged();
    }

    doc.addEventListener("keydown", onKeyDown, true);
    doc.addEventListener("keyup", onKeyUp, true);
    doc.addEventListener("compositionstart", onCompositionStart, true);
    doc.addEventListener("compositionupdate", onCompositionUpdate, true);
    doc.addEventListener("compositionend", onCompositionEnd, true);
    doc.addEventListener("focusin", onFocusIn, true);
    doc.addEventListener("input", onInput, true);

    return {
      attached: true,
      handleKeyDown: onKeyDown,
      handleKeyUp: onKeyUp,
      detach() {
        if (typeof doc.removeEventListener === "function") {
          doc.removeEventListener("keydown", onKeyDown, true);
          doc.removeEventListener("keyup", onKeyUp, true);
          doc.removeEventListener("compositionstart", onCompositionStart, true);
          doc.removeEventListener("compositionupdate", onCompositionUpdate, true);
          doc.removeEventListener("compositionend", onCompositionEnd, true);
          doc.removeEventListener("focusin", onFocusIn, true);
          doc.removeEventListener("input", onInput, true);
        }
      },
    };
  }

  return Object.freeze({
    normalizePlatform,
    canonicalizeChord,
    formatChord,
    formatBinding: formatChord,
    normalizeKeyEvent,
    isComposedOrMismatchedKey,
    isSingleKeyNavigationEligible,
    normalizeLayout,
    createKeymap,
    createKeyEngine,
    attachDomAdapter,
    applyMapCommand,
    isEditableNode,
    defaultIsNativeControl,
    splitChordTokens,
    contextDimensionsOverlap,
    contextsOverlap,
    sequencePrefix,
  });
})();
