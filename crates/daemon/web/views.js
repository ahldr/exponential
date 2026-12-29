"use strict";

module.exports = (() => {
  const safe = require("./safe-dom.js");
  const signals = require("./signals.js");
  const controls = require("./controls.js");
  const { h, icon } = safe;
  const { statusGlyph, priorityGlyph, progressRing, tagPill } = signals;
  const { button, iconButton } = controls;

  function groupHeader(doc, props) {
    const options = props || {};
    const header = h(doc, "div", { class: "exp-group-header" });
    const toggle = h(doc, "button", {
      type: "button",
      class: "exp-group-header-title",
      "aria-expanded": String(!options.collapsed),
      "data-group": options.group === undefined || options.group === null ? undefined : String(options.group),
      on: options.onToggle ? { click: options.onToggle } : undefined,
    });
    toggle.append(icon(doc, options.collapsed ? "chevron-right" : "chevron-down", { size: 12 }));
    if (options.status) toggle.append(statusGlyph(doc, options.status, { size: 14 }));
    else if (options.priority) toggle.append(priorityGlyph(doc, options.priority, { size: 14 }));
    toggle.append(h(doc, "span", { class: "exp-group-header-label", text: options.label || "" }));
    if (options.count !== undefined) {
      toggle.append(h(doc, "span", { class: "exp-group-header-count", text: String(options.count) }));
    }
    header.append(toggle);
    if (options.progress) header.append(progressRing(doc, options.progress));
    const actions = h(doc, "div", { class: "exp-group-actions" });
    if (options.onAdd) actions.append(iconButton(doc, { label: "Add task to " + (options.label || "group"), icon: "plus", size: 24, onClick: options.onAdd }));
    if (options.onOverflow) actions.append(iconButton(doc, { label: "Group actions for " + (options.label || "group"), icon: "more-horizontal", size: 24, onClick: options.onOverflow }));
    if (actions.children.length > 0) header.append(actions);
    return header;
  }

  function propertyValue(doc, prop) {
    const options = prop || {};
    if (options.control) return options.control;
    if (options.choice) return options.choice;
    if (options.trigger) return options.trigger;
    if (options.disabledReason) {
      const holder = h(doc, "span", { class: "exp-property-disabled" });
      holder.append(
        button(doc, {
          label: options.emptyText || "Not available",
          size: "sm",
          className: "exp-property-trigger",
          disabled: true,
          disabledReason: options.disabledReason,
        })
      );
      holder.append(h(doc, "span", { class: "exp-property-reason", text: options.disabledReason }));
      return holder;
    }
    if (options.value === null || options.value === undefined || options.value === "") {
      return h(doc, "span", { class: "exp-property-value is-empty", text: options.emptyText || "Not recorded" });
    }
    if (Array.isArray(options.value)) {
      const holder = h(doc, "span", { class: "exp-property-value" });
      for (const entry of options.value) {
        if (typeof entry === "string") {
          holder.append(
            tagPill(doc, entry, {
              inherited: Boolean(options.inherited && options.inherited.includes(entry)),
              source: options.tagSources ? options.tagSources[entry] : undefined,
            })
          );
        } else if (entry && entry.node) holder.append(entry.node);
        else if (entry != null) holder.append(String(entry));
      }
      return holder;
    }
    return h(doc, "span", { class: "exp-property-value", text: String(options.value) });
  }

  function propertyRow(doc, prop) {
    const options = prop || {};
    const row = h(doc, "div", { class: "exp-property-row" });
    row.append(h(doc, "span", { class: "exp-property-label", text: options.label || "" }));
    const value = propertyValue(doc, options);
    if (typeof value === "object" && value.className && value.className.includes("exp-property-value")) {
      row.append(value);
    } else {
      const holder = h(doc, "span", { class: "exp-property-value" });
      holder.append(value);
      row.append(holder);
    }
    return row;
  }

  function propertyList(doc, props, options) {
    const opts = options || {};
    const list = h(doc, "div", { class: "exp-property-list" + (opts.className ? " " + opts.className : "") });
    for (const prop of Array.isArray(props) ? props : []) list.append(propertyRow(doc, prop));
    return list;
  }

  const api = {
    groupHeader,
    propertyRow,
    propertyList,
  };
  return api;
})();
