"use strict";

(function attachExpViews(globalScope) {
  const safe =
    typeof module !== "undefined" && module.exports
      ? require("./safe-dom.js")
      : globalScope.ExpSafeDom;
  const signals =
    typeof module !== "undefined" && module.exports
      ? require("./signals.js")
      : globalScope.ExpSignals;
  const controls =
    typeof module !== "undefined" && module.exports
      ? require("./controls.js")
      : globalScope.ExpControls;
  const { h, icon, stopEvent } = safe;
  const { normalizeState, statusGlyph, normalizePriority, priorityGlyph, tagPill, progressRing } = signals;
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

  function taskRow(doc, task, options) {
    const item = task || {};
    const opts = options || {};
    const state = normalizeState(item.state || { keyword: item.keyword, isTerminal: item.isTerminal || item.is_terminal });
    const priority = normalizePriority(item.priority);
    const title = typeof item.title === "string" && item.title.length > 0 ? item.title : "Untitled task";
    const selected = Boolean(item.selected);
    const rowState = item.rowState || "rest";
    const domId = opts.rowId || (item.id ? "exp-row-" + String(item.id) : undefined);
    const row = h(doc, "div", {
      class: "exp-row exp-task-row" + (opts.className ? " " + opts.className : ""),
      id: domId,
      role: "listitem",
      "data-id": item.id !== undefined && item.id !== null ? String(item.id) : undefined,
      "data-state": rowState,
      "data-completed": state.kind === "completed" ? "true" : "false",
      "data-canceled": state.kind === "canceled" ? "true" : "false",
    });

    const gutter = h(doc, "div", { class: "exp-row-gutter" });
    gutter.append(icon(doc, "drag-grip", { size: 12, className: "exp-row-grip" }));
    const checkbox = h(doc, "button", {
      type: "button",
      class: "exp-row-checkbox",
      role: "checkbox",
      "aria-checked": String(selected),
      "aria-label": "Select " + title,
      on: {
        click: (event) => {
          stopEvent(event);
          if (opts.onToggleSelect) opts.onToggleSelect(item, event);
        },
      },
    });
    if (selected) checkbox.append(icon(doc, "check", { size: 12 }));
    if (opts.fold) {
      const foldButton = h(doc, "button", {
        type: "button",
        class: "exp-row-fold",
        "aria-expanded": String(!opts.fold.collapsed),
        "aria-label": (opts.fold.collapsed ? "Expand " : "Collapse ") + title,
        on: {
          click: (event) => {
            stopEvent(event);
            if (opts.fold.onToggle) opts.fold.onToggle(event);
          },
        },
      });
      foldButton.append(icon(doc, opts.fold.collapsed ? "chevron-right" : "chevron-down", { size: 12 }));
      gutter.append(foldButton);
    }
    gutter.append(checkbox);
    row.append(gutter);

    const editing = Boolean(opts.titleEditor);
    const openButton = editing
      ? h(doc, "div", {
          class: "exp-row-main exp-row-open exp-row-inline-editor" + (opts.legacyPressed ? " node" : ""),
          "aria-label": "Editing title: " + title,
          "aria-busy": "false",
        })
      : h(doc, "button", {
          type: "button",
          class: "exp-row-main exp-row-open" + (opts.legacyPressed ? " node" : ""),
          "aria-label": buildTaskRowLabel(item, title, state, priority),
          "aria-pressed": String(selected),
          on: opts.onOpen ? { click: (event) => opts.onOpen(item, event) } : undefined,
        });
    if (priority.level === "none") {
      openButton.append(
        h(doc, "span", {
          class: "exp-priority-glyph exp-row-priority",
          "data-level": "none",
          "data-unset": "true",
          "aria-hidden": "true",
        })
      );
    } else {
      openButton.append(priorityGlyph(doc, priority.level, { className: "exp-row-priority" }));
    }
    const keyLabel = item.key || item.exp_key || (item.id ? String(item.id).slice(0, 8) : "");
    openButton.append(h(doc, "span", { class: "exp-row-key", text: keyLabel }));
    openButton.append(statusGlyph(doc, state, { className: "exp-row-status", size: 14 }));
    openButton.append(
      h(doc, "span", {
        class: "exp-row-title" + (item.title ? "" : " is-blank"),
        text: title,
        title,
        hidden: editing,
      })
    );
    if (editing) openButton.append(opts.titleEditor);

    const trailing = h(doc, "span", { class: "exp-row-trailing" });
    if (Array.isArray(item.tags) && item.tags.length > 0) {
      const labels = h(doc, "span", { class: "exp-row-meta exp-row-labels", "data-hide": "labels" });
      const visible = item.tags.slice(0, 2);
      for (const tag of visible) labels.append(tagPill(doc, tag, { inherited: Boolean(item.inheritedTags && item.inheritedTags.includes(tag)) }));
      if (item.tags.length > 2) labels.append(h(doc, "span", { class: "exp-label-more", text: "+" + (item.tags.length - 2) }));
      trailing.append(labels);
    }
    if (item.project) trailing.append(h(doc, "span", { class: "exp-row-meta exp-row-project", "data-hide": "project", text: item.project }));
    if (item.deadline) {
      const date = h(doc, "span", { class: "exp-row-meta exp-row-date", "data-hide": "date" });
      date.append(icon(doc, "calendar", { size: 12 }));
      date.append(h(doc, "span", { text: item.deadline }));
      trailing.append(date);
    }
    if (item.scheduled) {
      const date = h(doc, "span", { class: "exp-row-meta exp-row-date", "data-hide": "date" });
      date.append(icon(doc, "clock", { size: 12 }));
      date.append(h(doc, "span", { text: item.scheduled }));
      trailing.append(date);
    }
    if (item.blocked) {
      const blocked = h(doc, "span", { class: "exp-row-meta exp-row-blocked", "data-hide": "blocked" });
      blocked.append(icon(doc, "flag", { size: 12 }));
      blocked.append(h(doc, "span", { text: "Blocked" }));
      trailing.append(blocked);
    }
    if (item.subtaskProgress && Number(item.subtaskProgress.total) > 0) {
      const progress = progressRing(doc, {
        completed: item.subtaskProgress.completed,
        total: item.subtaskProgress.total,
        label: "Sub-tasks " + item.subtaskProgress.completed + " of " + item.subtaskProgress.total,
        text: false,
      });
      const holder = h(doc, "span", { class: "exp-row-meta", "data-hide": "subtasks" });
      holder.append(progress);
      holder.append(h(doc, "span", { text: item.subtaskProgress.completed + "/" + item.subtaskProgress.total }));
      trailing.append(holder);
    }
    openButton.append(trailing);
    row.append(openButton);

    if (opts.onPeek || opts.onOverflow) {
      row.classList.add("exp-row-has-actions");
      if (opts.onPeek && opts.onOverflow) row.classList.add("exp-row-has-two-actions");
      const actions = h(doc, "span", { class: "exp-row-actions" });
      if (opts.onPeek) {
        actions.append(
          iconButton(doc, {
            label: "Peek " + title,
            icon: "panel-right",
            size: 24,
            className: "exp-row-peek",
            onClick: (event) => {
              stopEvent(event);
              opts.onPeek(item, event);
            },
          })
        );
      }
      if (opts.onOverflow) {
        actions.append(
          iconButton(doc, {
            label: "Actions for " + title,
            icon: "more-horizontal",
            size: 24,
            className: "exp-row-overflow",
            onClick: (event) => {
              stopEvent(event);
              opts.onOverflow(item, event);
            },
          })
        );
      }
      row.append(actions);
    }
    return row;
  }

  function buildTaskRowLabel(item, title, state, priority) {
    const parts = [title, item.key || item.exp_key || "", state.keyword || state.label];
    if (priority.level !== "none") parts.push(priority.label + " priority");
    if (item.blocked) parts.push("Blocked");
    if (item.tags && item.tags.length > 0) parts.push("Tags " + item.tags.join(", "));
    return parts.filter(Boolean).join(", ");
  }

  function boardCard(doc, task, options) {
    const item = task || {};
    const opts = options || {};
    const state = normalizeState(item.state || { keyword: item.keyword, isTerminal: item.isTerminal || item.is_terminal });
    const priority = normalizePriority(item.priority);
    const title = typeof item.title === "string" && item.title.length > 0 ? item.title : "Untitled task";
    const selected = Boolean(item.selected);
    const wrapper = h(doc, "div", {
      class: "exp-card-wrap",
      role: "listitem",
      "data-id": item.id !== undefined && item.id !== null ? String(item.id) : undefined,
    });
    const checkbox = h(doc, "button", {
      type: "button",
      class: "exp-card-checkbox",
      "aria-label": "Select " + title,
      role: "checkbox",
      "aria-checked": String(selected),
      on: {
        click: (event) => {
          stopEvent(event);
          if (opts.onToggleSelect) opts.onToggleSelect(item, event);
        },
      },
    });
    checkbox.append(
      h(
        doc,
        "span",
        {
          class: "exp-row-checkbox",
          "aria-checked": String(selected),
          "aria-pressed": String(selected),
        },
        selected ? icon(doc, "check", { size: 12 }) : null
      )
    );
    wrapper.append(checkbox);
    const editing = Boolean(opts.titleEditor);
    const card = editing
      ? h(doc, "div", {
          class: "exp-card exp-board-card exp-board-card-inline-editor",
          "data-state": item.rowState || "rest",
          "aria-label": "Editing title: " + title,
          "aria-busy": "false",
        })
      : h(doc, "button", {
          type: "button",
          class: "exp-card exp-board-card",
          "data-state": item.rowState || "rest",
          "data-dragging": item.dragging ? "true" : undefined,
          "aria-label": buildTaskRowLabel(item, title, state, priority),
          on: opts.onOpen ? { click: (event) => opts.onOpen(item, event) } : undefined,
        });
    if (item.dragging) card.setAttribute("data-slot-height", String(item.slotHeight || ""));
    const meta = h(doc, "span", { class: "exp-card-meta" });
    if (priority.level !== "none") meta.append(priorityGlyph(doc, priority.level, { size: 14 }));
    const keyLabel = item.key || item.exp_key || (item.id ? String(item.id).slice(0, 8) : "");
    if (keyLabel) meta.append(h(doc, "span", { class: "exp-card-key", text: keyLabel }));
    if (item.blocked) {
      const blocked = h(doc, "span", { class: "exp-row-blocked" });
      blocked.append(icon(doc, "flag", { size: 12 }));
      blocked.append(h(doc, "span", { text: "Blocked" }));
      meta.append(blocked);
    }
    if (item.subtaskProgress && Number(item.subtaskProgress.total) > 0) {
      meta.append(
        h(doc, "span", {
          class: "exp-card-progress exp-tabular",
          text: item.subtaskProgress.completed + "/" + item.subtaskProgress.total,
        })
      );
    }
    card.append(meta);
    const titleNode = h(doc, "span", {
      class: "exp-card-title",
      text: title,
      title,
      hidden: editing,
    });
    card.append(titleNode);
    if (editing) card.append(opts.titleEditor);
    if (Array.isArray(item.tags) && item.tags.length > 0) {
      const labels = h(doc, "span", { class: "exp-card-labels" });
      for (const tag of item.tags.slice(0, 2)) {
        labels.append(tagPill(doc, tag, { inherited: Boolean(item.inheritedTags && item.inheritedTags.includes(tag)) }));
      }
      if (item.tags.length > 2) labels.append(h(doc, "span", { class: "exp-label-more", text: "+" + (item.tags.length - 2) }));
      card.append(labels);
    }
    const footer = h(doc, "span", { class: "exp-card-footer" });
    if (item.showState) {
      const stateChip = h(doc, "span", { class: "exp-card-state" });
      stateChip.append(statusGlyph(doc, state, { size: 14 }));
      stateChip.append(h(doc, "span", { text: state.visible }));
      footer.append(stateChip);
    }
    if (item.deadline) {
      const date = h(doc, "span", { class: "exp-card-date" });
      date.append(icon(doc, "calendar", { size: 12 }));
      date.append(h(doc, "span", { text: item.deadline }));
      footer.append(date);
    }
    if (item.effort) footer.append(h(doc, "span", { class: "exp-card-effort", text: item.effort }));
    if (item.energy) footer.append(h(doc, "span", { class: "exp-card-energy", text: item.energy }));
    card.append(footer);
    wrapper.append(card);
    if (opts.onPeek) {
      wrapper.append(
        iconButton(doc, {
          label: "Peek " + title,
          icon: "panel-right",
          size: 24,
          className: "exp-card-peek",
          onClick: (event) => {
            stopEvent(event);
            opts.onPeek(item, event);
          },
        })
      );
    }
    return wrapper;
  }

  function boardColumn(doc, props) {
    const options = props || {};
    const items = Array.isArray(options.items) ? options.items : [];
    const count = options.count !== undefined ? options.count : items.length;
    const label = options.label || "Untitled";
    const section = h(doc, "section", {
      class: "column exp-board-column",
      role: "region",
      "aria-label": label + " · " + count + (count === 1 ? " task" : " tasks"),
      "data-drop-target": options.dropTarget ? "true" : undefined,
    });
    const header = h(doc, "header", { class: "exp-board-column-header" });
    if (options.state) header.append(statusGlyph(doc, options.state, { size: 14 }));
    header.append(h(doc, "h3", { class: "exp-board-column-title", text: label }));
    header.append(h(doc, "span", { class: "exp-board-column-count", text: String(count) }));
    const actions = h(doc, "div", { class: "exp-board-column-actions" });
    if (options.onAdd) actions.append(iconButton(doc, { label: "Add task to " + label, icon: "plus", size: 24, onClick: options.onAdd }));
    if (options.onOverflow) actions.append(iconButton(doc, { label: "Column actions for " + label, icon: "more-horizontal", size: 24, onClick: options.onOverflow }));
    if (actions.children.length > 0) header.append(actions);
    section.append(header);
    const list = h(doc, "div", { class: "exp-board-cards", role: "list" });
    if (items.length === 0) {
      list.append(h(doc, "div", { class: "exp-board-empty", text: options.emptyText || "No tasks" }));
    } else {
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        const card = options.renderItem ? options.renderItem(item, index) : boardCard(doc, item, options);
        list.append(card);
      }
    }
    list.append(h(doc, "div", { class: "exp-drop-indicator", "aria-hidden": "true", hidden: true }));
    section.append(list);
    return section;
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
    taskRow,
    boardCard,
    boardColumn,
    propertyRow,
    propertyList,
  };
  if (globalScope) globalScope.ExpViews = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
