"use strict";

(function attachExpControls(globalScope) {
  const safe =
    typeof module !== "undefined" && module.exports
      ? require("./safe-dom.js")
      : globalScope.ExpSafeDom;
  const signals =
    typeof module !== "undefined" && module.exports
      ? require("./signals.js")
      : globalScope.ExpSignals;
  const dates =
    typeof module !== "undefined" && module.exports
      ? require("./dates.js")
      : globalScope.ExpDates;
  const { h, icon } = safe;
  const { statusGlyph, priorityGlyph, countBadge } = signals;
  const { parseIsoDate, isoFromUtcDate } = dates;

  function kbd(doc, label, options) {
    const opts = options || {};
    const node = h(doc, "kbd", { class: "exp-kbd", text: String(label) });
    if (opts.ariaHidden) node.setAttribute("aria-hidden", "true");
    return node;
  }

  function tooltip(doc, props) {
    const options = props || {};
    return h(
      doc,
      "div",
      { class: "exp-tooltip", role: "tooltip", id: options.id },
      [options.title || "", options.body ? h(doc, "span", { class: "exp-tooltip-body", text: options.body }) : null]
    );
  }

  function iconButton(doc, props) {
    const options = props || {};
    const attributes = {
      type: "button",
      class:
        "exp-icon-btn" +
        (options.size === 24 ? " exp-icon-btn-24" : "") +
        (options.className ? " " + options.className : ""),
      "aria-label": options.label,
      title: options.disabledReason || options.title || options.label,
    };
    if (options.pressed !== undefined) attributes["aria-pressed"] = String(Boolean(options.pressed));
    if (options.disabled) attributes.disabled = true;
    if (options.onClick) attributes.on = { click: options.onClick };
    const button = h(doc, "button", attributes);
    button.append(icon(doc, options.icon || "more-horizontal", { size: options.iconSize || 16 }));
    return button;
  }

  function button(doc, props) {
    const options = props || {};
    const variant = options.variant || "ghost";
    const size = options.size || "md";
    const attributes = {
      type: "button",
      class:
        "exp-btn exp-btn-" +
        variant +
        (size === "sm" ? " exp-btn-sm" : size === "lg" ? " exp-btn-lg" : "") +
        (options.className ? " " + options.className : ""),
      title: options.disabledReason || options.title,
    };
    if (options.ariaLabel || (options.disabled && options.disabledReason)) {
      attributes["aria-label"] = options.ariaLabel || options.label;
    }
    if (options.pressed !== undefined) attributes["aria-pressed"] = String(Boolean(options.pressed));
    if (options.disabled) attributes.disabled = true;
    if (options.onClick) attributes.on = { click: options.onClick };
    const buttonNode = h(doc, "button", attributes);
    if (options.icon) buttonNode.append(icon(doc, options.icon, { size: options.iconSize || 16 }));
    if (options.label) {
      buttonNode.append(h(doc, "span", { class: "exp-btn-label", text: options.label }));
    }
    if (options.hint) buttonNode.append(kbd(doc, options.hint, { ariaHidden: true }));
    return buttonNode;
  }

  function navItem(doc, props) {
    const options = props || {};
    const attributes = {
      class: "exp-nav-item" + (options.className ? " " + options.className : ""),
      href: options.href || "#",
      "aria-label": options.ariaLabel || options.label,
    };
    if (options.current) attributes["aria-current"] = "page";
    if (options.onClick) attributes.on = { click: options.onClick };
    const item = h(doc, "a", attributes);
    if (options.icon) item.append(icon(doc, options.icon, { size: options.iconSize || 16, className: "exp-nav-icon" }));
    item.append(h(doc, "span", { class: "exp-nav-label", text: options.label || "" }));
    if (options.count !== undefined && options.count !== null) {
      item.append(countBadge(doc, options.count, { label: options.countLabel }));
    }
    if (options.trailing) item.append(h(doc, "span", { class: "exp-nav-trailing" }, options.trailing));
    return item;
  }

  function picker(doc, props) {
    const options = props || {};
    const id = options.id || "picker";
    const label = options.label || "Options";
    const items = Array.isArray(options.options) ? options.options : [];
    const listId = id + "-list";
    const activeId = options.activeId ? id + "-option-" + options.activeId : undefined;
    const layer = h(doc, "div", { class: "exp-picker-layer" });
    layer.append(h(doc, "div", { class: "exp-scrim", "aria-hidden": "true", on: options.onClose ? { click: options.onClose } : undefined }));
    const popover = h(doc, "div", {
      class: "exp-picker",
      role: "dialog",
      "aria-label": label,
      "data-width": options.width ? String(options.width) : undefined,
    });
    if (options.searchable) {
      popover.append(
        h(doc, "input", {
          type: "text",
          class: "exp-picker-search",
          placeholder: options.placeholder || "Search " + label.toLowerCase(),
          "aria-label": "Search " + label,
          role: "combobox",
          "aria-expanded": "true",
          "aria-controls": listId,
          "aria-autocomplete": "list",
          "aria-activedescendant": activeId,
          value: options.query || "",
        })
      );
    }
    const list = h(doc, "div", {
      id: listId,
      class: "exp-picker-list",
      role: "listbox",
      "aria-label": label,
      tabindex: "-1",
      "aria-activedescendant": activeId,
    });
    let hasActive = false;
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const optionId = id + "-option-" + (item.id !== undefined ? item.id : index);
      if (activeId === optionId) hasActive = true;
      const option = h(doc, "div", {
        id: optionId,
        class: "exp-picker-option",
        role: "option",
        "aria-selected": String(Boolean(item.selected)),
        "aria-disabled": item.disabled ? "true" : undefined,
        "data-active": activeId === optionId ? "true" : undefined,
        "data-value": item.id !== undefined ? String(item.id) : undefined,
      });
      if (item.glyph) {
        option.append(statusGlyph(doc, item.glyph, { size: 16 }));
      } else if (item.priority !== undefined) {
        option.append(priorityGlyph(doc, item.priority, { size: 16 }));
      } else if (item.icon) {
        option.append(icon(doc, item.icon, { size: 16 }));
      } else if (item.colorKey) {
        option.append(h(doc, "span", { class: "exp-label-dot", "data-label-color": item.colorKey, "aria-hidden": "true" }));
      } else if (item.color) {
        option.append(h(doc, "span", { class: "exp-label-dot", "data-label-color": item.color, "aria-hidden": "true" }));
      }
      if (item.multi) {
        option.append(
          h(doc, "span", {
            class: "exp-row-checkbox",
            "aria-hidden": "true",
            "aria-checked": String(Boolean(item.selected)),
            "aria-pressed": String(Boolean(item.selected)),
            text: item.selected ? "✓" : "",
          })
        );
      }
      option.append(h(doc, "span", { class: "exp-picker-option-label", text: item.label || "" }));
      if (item.description) {
        option.append(h(doc, "span", { class: "exp-picker-option-description", text: item.description }));
      }
      if (item.disabled && item.reason) {
        option.append(h(doc, "span", { class: "exp-picker-option-reason", text: item.reason }));
      } else if (item.selected) {
        option.append(icon(doc, "check", { size: 16, className: "exp-picker-option-check" }));
      }
      list.append(option);
    }
    if (items.length === 0) {
      list.append(h(doc, "div", { class: "exp-picker-empty", text: options.emptyText || "No options" }));
    }
    if (options.allowCreate && options.createLabel) {
      const create = h(doc, "div", { class: "exp-picker-option exp-picker-create", role: "option", "aria-selected": "false" });
      create.append(icon(doc, "plus", { size: 16 }));
      create.append(h(doc, "span", { class: "exp-picker-option-label", text: options.createLabel }));
      list.append(create);
    }
    if (!hasActive && typeof list.removeAttribute === "function") {
      list.removeAttribute("aria-activedescendant");
    }
    popover.append(list);
    popover.append(h(doc, "div", { class: "exp-picker-footer", text: options.footerHint || "↑↓ move · ↵ select · Esc close" }));
    layer.append(popover);
    return layer;
  }

  function datePicker(doc, props) {
    const options = props || {};
    const id = options.id || "date-picker";
    const label = options.label || "Deadline";
    const today = options.today || "2026-01-01";
    const current = options.value || "";
    const selectedDate = parseIsoDate(current);
    const anchor = selectedDate || parseIsoDate(today) || parseIsoDate("2026-01-01");
    const year = anchor.getUTCFullYear();
    const month = anchor.getUTCMonth();
    const first = new Date(Date.UTC(year, month, 1));
    const startDay = first.getUTCDay();
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const layer = h(doc, "div", { class: "exp-picker-layer" });
    layer.append(h(doc, "div", { class: "exp-scrim", "aria-hidden": "true", on: options.onClose ? { click: options.onClose } : undefined }));
    const popover = h(doc, "div", { class: "exp-picker", role: "dialog", "aria-label": label, "data-width": "320" });
    popover.append(
      h(doc, "div", { class: "exp-picker-quick" }, [
        button(doc, { label: "Today", size: "sm", onClick: options.onToday }),
        button(doc, { label: "Tomorrow", size: "sm", onClick: options.onTomorrow }),
        button(doc, { label: "Next week", size: "sm", onClick: options.onNextWeek }),
        button(doc, { label: "Clear", size: "sm", onClick: options.onClear }),
      ])
    );
    popover.append(
      h(doc, "input", {
        type: "text",
        class: "exp-input",
        id: id + "-input",
        value: current,
        placeholder: "YYYY-MM-DD or +3d",
        "aria-label": label,
        "aria-invalid": options.error ? "true" : "false",
        "aria-describedby": options.error ? id + "-error" : undefined,
      })
    );
    if (options.error) {
      popover.append(h(doc, "p", { class: "exp-field-error", id: id + "-error", role: "alert", text: options.error }));
    }
    const grid = h(doc, "div", { class: "exp-calendar-grid", role: "grid", "aria-label": label + " calendar" });
    for (let index = 0; index < startDay; index += 1) grid.append(h(doc, "span", { class: "exp-calendar-spacer", "aria-hidden": "true" }));
    for (let day = 1; day <= daysInMonth; day += 1) {
      const iso = isoFromUtcDate(new Date(Date.UTC(year, month, day)));
      const cell = h(doc, "button", {
        type: "button",
        class: "exp-calendar-day",
        role: "gridcell",
        "aria-label": iso,
        "aria-selected": selectedDate && iso === current ? "true" : "false",
        "data-today": iso === today ? "true" : undefined,
        text: String(day),
        on: options.onPick ? { click: () => options.onPick(iso) } : undefined,
      });
      grid.append(cell);
    }
    popover.append(grid);
    popover.append(h(doc, "div", { class: "exp-picker-footer", text: options.footerHint || "Enter accepts · Esc closes" }));
    layer.append(popover);
    return layer;
  }

  function commandPalette(doc, props) {
    const options = props || {};
    const id = options.id || "palette";
    const listId = id + "-list";
    const query = String(options.query || "").slice(0, 120);
    const sections = Array.isArray(options.sections) ? options.sections : [];
    const activeId = options.activeId;
    const layer = h(doc, "div", { class: "exp-palette-layer" });
    layer.append(h(doc, "div", { class: "exp-scrim", "aria-hidden": "true", on: options.onClose ? { click: options.onClose } : undefined }));
    const palette = h(doc, "div", { class: "exp-palette", role: "dialog", "aria-modal": "true", "aria-label": "Command palette" });
    const inputRow = h(doc, "div", { class: "exp-palette-input-row" });
    inputRow.append(icon(doc, options.prefix === ":" ? "command" : "search", { size: 16 }));
    if (options.prefix) inputRow.append(h(doc, "span", { class: "exp-palette-prefix exp-mono", text: options.prefix }));
    const input = h(doc, "input", {
      type: "text",
      class: "exp-palette-input",
      id: id + "-input",
      role: "combobox",
      "aria-expanded": "true",
      "aria-controls": listId,
      "aria-autocomplete": "list",
      "aria-label": "Command palette query",
      "aria-activedescendant": activeId,
      placeholder: options.placeholder || "Type a command or search…",
      maxlength: "120",
    });
    input.value = query;
    inputRow.append(input);
    inputRow.append(kbd(doc, "Esc", { ariaHidden: true }));
    palette.append(inputRow);
    const results = h(doc, "div", { id: listId, class: "exp-palette-results", role: "listbox", "aria-label": "Commands" });
    let itemCount = 0;
    const activeExists = [];
    for (const section of sections) {
      const items = Array.isArray(section.items) ? section.items : [];
      if (items.length === 0) continue;
      results.append(h(doc, "div", { class: "exp-overline exp-palette-section-label", text: section.label || "" }));
      for (const item of items) {
        itemCount += 1;
        const isActive = item.id === activeId;
        if (isActive) activeExists.push(true);
        const row = h(doc, "div", {
          id: item.id,
          class: "exp-palette-item" + (isActive ? " is-active" : ""),
          role: "option",
          "aria-selected": String(isActive),
          "aria-disabled": item.disabled ? "true" : undefined,
          "data-active": isActive ? "true" : undefined,
        });
        row.append(icon(doc, item.icon || "command", { size: 16 }));
        row.append(h(doc, "span", { class: "exp-palette-item-title", text: item.title || "" }));
        if (item.hint) row.append(h(doc, "span", { class: "exp-palette-item-hint", text: item.hint }));
        if (item.disabled && item.reason) row.append(h(doc, "span", { class: "exp-palette-item-reason", text: item.reason }));
        if (Array.isArray(item.keys) && item.keys.length > 0) {
          const keys = h(doc, "span", { class: "exp-palette-item-keys" });
          for (const key of item.keys) keys.append(kbd(doc, key, { ariaHidden: true }));
          row.append(keys);
        }
        results.append(row);
      }
    }
    if (itemCount === 0) {
      results.append(
        h(doc, "div", {
          class: "exp-palette-empty",
          text: query ? "No commands match “" + query + "”" : "No commands available.",
        })
      );
    }
    if (!activeExists.length && typeof input.removeAttribute === "function") {
      input.removeAttribute("aria-activedescendant");
    }
    palette.append(results);
    const footer = h(doc, "footer", { class: "exp-palette-footer" });
    for (const [keyLabel, text] of [
      ["↑↓", "Navigate"],
      ["↵", "Run"],
      ["Tab", "Complete"],
      ["Esc", "Close"],
    ]) {
      const hint = h(doc, "span", { class: "exp-palette-footer-hint" });
      hint.append(kbd(doc, keyLabel, { ariaHidden: true }));
      hint.append(h(doc, "span", { text }));
      footer.append(hint);
    }
    palette.append(footer);
    layer.append(palette);
    return layer;
  }

  const api = {
    kbd,
    tooltip,
    iconButton,
    button,
    navItem,
    picker,
    datePicker,
    commandPalette,
  };
  if (globalScope) globalScope.ExpControls = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
