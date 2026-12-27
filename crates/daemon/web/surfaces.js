"use strict";

(function attachExpSurfaces(globalScope) {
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
  const views =
    typeof module !== "undefined" && module.exports
      ? require("./views.js")
      : globalScope.ExpViews;
  const { h, icon } = safe;
  const { normalizeState, statusGlyph } = signals;
  const { button, iconButton, kbd } = controls;
  const { propertyList } = views;
  const DETAIL_PROPERTY_ORDER = [
    "State",
    "Priority",
    "Project",
    "Milestone",
    "Cycle",
    "Labels",
    "Scheduled",
    "Deadline",
    "Effort",
    "Energy",
    "Parent",
    "Blocked by",
    "Blocking",
    "Duplicate of",
    "Duplicated by",
    "Related to",
    "Links & attachments",
    "Source & timestamps",
  ];

  function renderBlocks(doc, blocks) {
    const holder = h(doc, "div", { class: "exp-prose" });
    const entries = Array.isArray(blocks) ? blocks : blocks ? [blocks] : [];
    for (const entry of entries) {
      if (entry && typeof entry === "object" && entry.unsupported) {
        const wrapper = h(doc, "div", { class: "exp-unsupported-block" });
        wrapper.append(h(doc, "p", { class: "exp-code-block-label", text: "Unsupported Org block shown as source" }));
        const pre = h(doc, "pre", { class: "exp-code-block", "aria-label": "Unsupported Org block shown as source" });
        pre.append(h(doc, "code", { text: String(entry.text || "") }));
        wrapper.append(pre);
        holder.append(wrapper);
      } else if (entry && typeof entry === "object" && entry.code) {
        const pre = h(doc, "pre", { class: "exp-code-block" });
        pre.append(h(doc, "code", { text: String(entry.text || "") }));
        holder.append(pre);
      } else if (entry && typeof entry === "object" && entry.checklist) {
        const list = h(doc, "ul", { class: "exp-checklist" });
        for (const item of entry.checklist) {
          const row = h(doc, "li", { class: "exp-checklist-item" });
          row.append(icon(doc, item.checked ? "check" : "unfold", { size: 12 }));
          row.append(h(doc, "span", { text: String(item.text || "") }));
          list.append(row);
        }
        holder.append(list);
      } else if (entry !== null && entry !== undefined) {
        const text = typeof entry === "object" ? entry.text || "" : String(entry);
        holder.append(
          h(doc, "p", {
            class: /\r|\n/.test(text) ? "exp-prose-plain" : undefined,
            text,
          })
        );
      }
    }
    if (holder.children.length === 0) {
      holder.append(h(doc, "div", { class: "exp-prose-empty", text: "No description yet." }));
    }
    return holder;
  }

  function descriptionEditButton(doc, surface, options) {
    const node = button(doc, {
      label: "Edit description",
      icon: "edit-pencil",
      size: "sm",
      className: "exp-field-edit",
      disabled: options.disabled ? true : undefined,
      disabledReason: options.disabledReason || undefined,
      onClick: options.onClick,
    });
    node.setAttribute("data-field-trigger", "body");
    node.setAttribute("data-field-surface", surface);
    if (options.disabled && options.reasonId) {
      node.setAttribute("aria-describedby", options.reasonId);
    }
    return node;
  }

  function renderChecklistItem(doc, item, reasonId) {
    const state = item.state || (item.checked ? "checked" : "unchecked");
    const label = String(item.text || "");
    const row = h(doc, "li", {
      class: "exp-checklist-item",
      "data-state": state,
      "data-checklist-offset": item.offset !== undefined ? String(item.offset) : undefined,
    });
    if (item.onToggle) {
      const checked = state === "checked";
      const toggle = h(doc, "button", {
        type: "button",
        class: "exp-checklist-toggle",
        role: "checkbox",
        "aria-checked": state === "partial" ? "mixed" : String(checked),
        "aria-label": "Toggle checklist item: " + label,
        "data-field-control": item.feedbackKey || undefined,
        "aria-describedby": item.disabled && item.disabledReason && reasonId ? reasonId : undefined,
        disabled: item.disabled ? true : undefined,
        title: item.disabledReason || undefined,
        on: { click: item.onToggle },
      });
      toggle.append(icon(doc, checked ? "check" : "unfold", { size: 12 }));
      row.append(toggle);
    } else {
      row.append(icon(doc, item.checked ? "check" : "unfold", { size: 12 }));
    }
    row.append(h(doc, "span", { class: "exp-checklist-text", text: label }));
    if (item.feedbackKey) {
      row.append(
        h(doc, "span", {
          class: "exp-field-status",
          "data-field-status": item.feedbackKey,
          role: "status",
          "aria-live": "polite",
        })
      );
      if (item.onReload) {
        const reload = h(doc, "button", {
          type: "button",
          class: "exp-btn exp-btn-ghost exp-btn-sm exp-field-reload",
          "data-field-reload": item.feedbackKey,
          hidden: true,
          text: "Reload latest",
          on: { click: item.onReload },
        });
        row.append(reload);
      }
    }
    return row;
  }

  function peekPanel(doc, props) {
    const options = props || {};
    const title = options.title || "Untitled task";
    const titleId = (options.id || "peek") + "-title";
    const state = normalizeState(options.state || { keyword: options.keyword, isTerminal: options.isTerminal });
    const modal = Boolean(options.modal);
    const panel = h(doc, "section", {
      class: "exp-peek",
      role: modal ? "dialog" : "complementary",
      "aria-modal": modal ? "true" : "false",
      "aria-labelledby": modal ? titleId : undefined,
      "aria-label": modal ? undefined : "Peek: " + title,
      tabindex: "-1",
      "data-peek-id": options.id,
      "data-peek-state": state.kind,
    });
    if (!modal) {
      panel.append(
        h(doc, "div", {
          class: "exp-peek-resize",
          role: "separator",
          "aria-orientation": "vertical",
          "aria-label": "Resize peek",
          tabindex: "0",
        })
      );
    }
    const header = h(doc, "header", { class: "exp-peek-header" });
    if (Number(options.stackDepth || 1) > 1) {
      header.append(
        iconButton(doc, {
          label: "Back in peek",
          icon: "arrow-left",
          size: 24,
          className: "exp-peek-back",
          onClick: options.onBack,
        })
      );
    }
    header.append(h(doc, "span", { class: "exp-peek-key", text: options.key || options.expKey || "NO KEY" }));
    header.append(statusGlyph(doc, state, { size: 16 }));
    header.append(h(doc, "span", { class: "exp-peek-state-label", text: state.visible }));
    header.append(h(doc, "span", { class: "exp-peek-header-spacer" }));
    header.append(
      iconButton(doc, {
        label: "Copy ID",
        icon: "copy",
        size: 24,
        onClick: options.onCopyId,
      })
    );
    const open = h(doc, "button", {
      type: "button",
      class: "exp-btn exp-btn-ghost exp-btn-sm exp-peek-open",
      "aria-label": "Open full page",
      on: options.onOpen ? { click: options.onOpen } : undefined,
    });
    open.append(icon(doc, "external-link", { size: 14 }));
    open.append(h(doc, "span", { class: "exp-btn-label", text: "Open" }));
    open.append(kbd(doc, "↵", { ariaHidden: true }));
    header.append(open);
    header.append(
      iconButton(doc, {
        label: "Close peek",
        icon: "close",
        size: 24,
        className: "exp-peek-close",
        onClick: options.onClose,
      })
    );
    panel.append(header);

    const body = h(doc, "div", { class: "exp-peek-body" });
    if (options.titleEditor) {
      body.append(
        h(doc, "div", { class: "exp-peek-title exp-inline-title-heading", id: modal ? titleId : undefined }, [
          h(doc, "span", { class: "exp-peek-title-text exp-visually-hidden", text: title }),
          options.titleEditor,
        ])
      );
    } else {
      body.append(h(doc, "h2", { class: "exp-peek-title", id: modal ? titleId : undefined, text: title }));
    }
    const properties = Array.isArray(options.properties) ? options.properties : [];
    if (properties.length > 0) {
      body.append(propertyList(doc, properties, { className: "exp-peek-properties" }));
    }
    const peekDescriptionValue = options.description;
    const peekHasDescription = Array.isArray(peekDescriptionValue)
      ? peekDescriptionValue.length > 0
      : typeof peekDescriptionValue === "string"
        ? peekDescriptionValue.length > 0
        : Boolean(peekDescriptionValue);
    if (options.descriptionEditor || options.onEditDescription || peekHasDescription) {
      const peekDescriptionReasonId = "peek-description-reason";
      const heading = h(doc, "h3", { class: "exp-detail-section-heading" });
      heading.append(h(doc, "span", { text: "Description" }));
      if (!options.descriptionEditor && options.onEditDescription) {
        heading.append(
          descriptionEditButton(doc, "peek", {
            disabled: options.editDescriptionDisabled,
            disabledReason: options.editDescriptionDisabledReason,
            reasonId: peekDescriptionReasonId,
            onClick: options.onEditDescription,
          })
        );
      }
      const children = [heading];
      if (options.descriptionEditor && !options.editDescriptionDisabled) {
        children.push(options.descriptionEditor);
      } else {
        const description = renderBlocks(doc, options.description);
        description.className =
          "exp-prose exp-peek-description" + (options.clamped !== false ? " is-clamped" : "");
        children.push(description);
        if (peekHasDescription && options.clamped !== false && options.onToggleClamp) {
          children.push(
            button(doc, {
              label: "Show more",
              size: "sm",
              onClick: options.onToggleClamp,
            })
          );
        }
        if (options.editDescriptionDisabled) {
          children.push(
            h(doc, "p", {
              class: "exp-field-reason",
              id: peekDescriptionReasonId,
              text: options.editDescriptionDisabledReason || "Description editing is unavailable.",
            })
          );
        }
      }
      body.append(h(doc, "div", { class: "exp-detail-section" }, children));
    }
    if (Array.isArray(options.relations) && options.relations.length > 0) {
      const relationSection = h(doc, "div", { class: "exp-detail-section" });
      relationSection.append(h(doc, "h3", { class: "exp-detail-section-heading", text: "Relations" }));
      const list = h(doc, "div", { class: "exp-rel-list" });
      for (const relation of options.relations) {
        const row = h(doc, "div", { class: "exp-rel-row" });
        row.append(h(doc, "span", { class: "exp-rel-label", text: relation.label || "Related" }));
        row.append(h(doc, "span", { class: "exp-rel-value", text: relation.value || relation.title || "" }));
        list.append(row);
      }
      relationSection.append(list);
      body.append(relationSection);
    }
    if (Array.isArray(options.subtasks) && options.subtasks.length > 0) {
      const subtasksSection = h(doc, "div", { class: "exp-detail-section" });
      subtasksSection.append(h(doc, "h3", { class: "exp-detail-section-heading", text: "Sub-tasks" }));
      const list = h(doc, "div", { class: "exp-subtask-list" });
      for (const subtask of options.subtasks.slice(0, 5)) {
        const row = h(doc, "div", { class: "exp-subtask-row" }, [
          statusGlyph(doc, subtask.state || { keyword: subtask.keyword, isTerminal: subtask.isTerminal }, { size: 14 }),
          h(doc, "span", { class: "exp-subtask-title", text: subtask.title || "Untitled task" }),
        ]);
        list.append(row);
      }
      if (options.subtasks.length > 5) {
        list.append(h(doc, "span", { class: "exp-more-label", text: (options.subtasks.length - 5) + " more" }));
      }
      subtasksSection.append(list);
      body.append(subtasksSection);
    }
    if (Array.isArray(options.checklists) && options.checklists.length > 0) {
      const checklistSection = h(doc, "div", { class: "exp-detail-section" });
      checklistSection.append(h(doc, "h3", { class: "exp-detail-section-heading", text: "Checklist" }));
      const peekChecklistReasonId = "peek-checklist-reason";
      if (options.checklistsDisabledReason) {
        checklistSection.append(
          h(doc, "p", {
            class: "exp-field-reason",
            id: peekChecklistReasonId,
            text: options.checklistsDisabledReason,
          })
        );
      }
      const list = h(doc, "ul", { class: "exp-checklist" });
      for (const item of options.checklists) {
        list.append(renderChecklistItem(doc, item, peekChecklistReasonId));
      }
      checklistSection.append(list);
      body.append(checklistSection);
    }
    if (Array.isArray(options.activity) && options.activity.length > 0) {
      const activitySection = h(doc, "div", { class: "exp-detail-section" });
      activitySection.append(h(doc, "h3", { class: "exp-detail-section-heading", text: "Activity" }));
      const list = h(doc, "div", { class: "exp-activity-list" });
      for (const entry of options.activity.slice(-3)) {
        const row = h(doc, "div", { class: "exp-activity-row" });
        row.append(h(doc, "time", { class: "exp-activity-time", text: entry.when || "" }));
        row.append(h(doc, "span", { class: "exp-activity-text", text: entry.text || "" }));
        list.append(row);
      }
      activitySection.append(list);
      body.append(activitySection);
    }
    panel.append(body);
    return panel;
  }

  function defaultDetailProperties(doc, detail) {
    const source = detail.properties || {};
    const values = {
      State: source.State || (detail.state ? detail.state : null),
      Priority: source.Priority !== undefined ? source.Priority : detail.priority !== undefined ? detail.priority : "No priority",
      Project: source.Project !== undefined ? source.Project : detail.project || "No project",
      Milestone: source.Milestone !== undefined ? source.Milestone : detail.milestone || "No milestone",
      Cycle: source.Cycle !== undefined ? source.Cycle : detail.cycle || null,
      Labels: source.Labels !== undefined ? source.Labels : detail.tags || [],
      Scheduled: source.Scheduled !== undefined ? source.Scheduled : detail.scheduled || "Not scheduled",
      Deadline: source.Deadline !== undefined ? source.Deadline : detail.deadline || "No deadline",
      Effort: source.Effort !== undefined ? source.Effort : detail.effort || "No estimate",
      Energy: source.Energy !== undefined ? source.Energy : detail.energy || "Inherit",
      Parent: source.Parent !== undefined ? source.Parent : detail.parent || "No parent",
      "Blocked by": source["Blocked by"] !== undefined ? source["Blocked by"] : detail.blockedBy || "None",
      Blocking: source.Blocking !== undefined ? source.Blocking : detail.blocking || "None",
      "Duplicate of": source["Duplicate of"] !== undefined ? source["Duplicate of"] : detail.duplicateOf || "None",
      "Duplicated by": source["Duplicated by"] !== undefined ? source["Duplicated by"] : detail.duplicatedBy || "None",
      "Related to": source.Related !== undefined ? source.Related : detail.relatedTo || "None",
      "Links & attachments": source["Links & attachments"] !== undefined ? source["Links & attachments"] : detail.links || "None",
      "Source & timestamps":
        source["Source & timestamps"] !== undefined
          ? source["Source & timestamps"]
          : detail.source || "not recorded",
    };
    return DETAIL_PROPERTY_ORDER.map((label) => {
      if (label === "State") {
        const stateInput = detail.state || detail.keyword || "";
        return {
          label,
          choice: h(doc, "span", { class: "exp-detail-state" }, [
            statusGlyph(doc, stateInput, { size: 14 }),
            h(doc, "span", { text: normalizeState(stateInput).visible }),
          ]),
        };
      }
      if (label === "Cycle" && (!values.Cycle || values.Cycle === "Cycle not configured")) {
        return {
          label,
          disabledReason: "Cycle not configured",
          emptyText: "Cycle not configured",
        };
      }
      if (label === "Labels") {
        return { label, value: values.Labels, inherited: detail.inheritedTags || [] };
      }
      return { label, value: values[label] };
    });
  }

  function detailPage(doc, detailInput) {
    const detail = Object.assign({}, detailInput || {});
    const title = detail.title || "Untitled task";
    const state = normalizeState(detail.state || { keyword: detail.keyword, isTerminal: detail.isTerminal });
    const page = h(doc, "article", { class: "exp-detail exp-detail-page", "aria-label": "Task detail: " + title });
    const header = h(doc, "header", { class: "exp-detail-header" });
    header.append(
      button(doc, {
        label: "Back",
        icon: "arrow-left",
        variant: "ghost",
        size: "sm",
        ariaLabel: "Back",
        onClick: detail.onBack,
      })
    );
    header.append(h(doc, "span", { class: "exp-detail-breadcrumb", text: detail.breadcrumb || "" }));
    header.append(h(doc, "span", { class: "exp-detail-key exp-mono", text: detail.key || detail.expKey || "NO KEY" }));
    header.append(h(doc, "span", { class: "exp-peek-header-spacer" }));
    header.append(
      button(doc, {
        label: "Copy link",
        icon: "link",
        variant: "ghost",
        size: "sm",
        onClick: detail.onCopyLink,
      })
    );
    header.append(
      button(doc, {
        label: "Copy ID",
        icon: "copy",
        variant: "ghost",
        size: "sm",
        onClick: detail.onCopyId,
      })
    );
    const overflow = iconButton(doc, {
      label: "Task actions",
      icon: "more-horizontal",
      size: 24,
      onClick: detail.onOverflow,
    });
    if (!detail.onOverflow) {
      overflow.disabled = true;
      overflow.title = "Task actions are not available in this read-only view";
      overflow.setAttribute("aria-disabled", "true");
    }
    header.append(overflow);
    page.append(header);

    const grid = h(doc, "div", { class: "exp-detail-grid" });
    const left = h(doc, "div", { class: "exp-detail-left" });
    if (detail.titleEditor) {
      left.append(
        h(doc, "div", { class: "exp-detail-title exp-inline-title-heading" }, [
          h(doc, "span", { class: "exp-detail-title-text exp-visually-hidden", text: title }),
          detail.titleEditor,
        ])
      );
    } else {
      left.append(h(doc, "h1", { class: "exp-detail-title", text: title }));
    }
    const stateRow = h(doc, "div", { class: "exp-detail-actions" });
    stateRow.append(statusGlyph(doc, state, { size: 16 }));
    stateRow.append(h(doc, "span", { class: "exp-state-label", text: state.visible }));
    if (detail.key || detail.expKey) stateRow.append(h(doc, "span", { class: "exp-detail-key exp-mono", text: detail.key || detail.expKey }));
    left.append(stateRow);

    const descriptionNodes = [];
    if (detail.descriptionEditor && !detail.editDescriptionDisabled) {
      descriptionNodes.push(detail.descriptionEditor);
    } else {
      const hasDescription =
        (Array.isArray(detail.description) && detail.description.length > 0) ||
        (typeof detail.description === "string" && detail.description.length > 0) ||
        (detail.description && typeof detail.description === "object" && Object.keys(detail.description).length > 0);
      if (!hasDescription) {
        if (detail.descriptionUnavailable) {
          descriptionNodes.push(
            h(doc, "p", { class: "exp-prose-empty-text", text: detail.descriptionUnavailable })
          );
        } else {
          descriptionNodes.push(h(doc, "div", { class: "exp-prose-empty", text: "Add a description…" }));
        }
      } else {
        descriptionNodes.push(renderBlocks(doc, detail.description));
      }
      if (detail.editDescriptionDisabled) {
        descriptionNodes.push(
          h(doc, "p", {
            class: "exp-field-reason",
            id: "detail-description-reason",
            text: detail.editDescriptionDisabledReason || "Description editing is unavailable.",
          })
        );
      }
    }
    left.append(
      h(doc, "section", { class: "exp-detail-section", "aria-label": "Description" }, [
        h(doc, "h2", { class: "exp-detail-section-heading" }, [
          h(doc, "span", { text: "Description" }),
          !detail.descriptionEditor && detail.onEditDescription
            ? descriptionEditButton(doc, "detail", {
                disabled: detail.editDescriptionDisabled,
                disabledReason: detail.editDescriptionDisabledReason,
                reasonId: "detail-description-reason",
                onClick: detail.onEditDescription,
              })
            : null,
        ]),
        ...descriptionNodes,
      ])
    );

    if (Array.isArray(detail.checklists) && detail.checklists.length > 0) {
      const checklistSection = h(doc, "section", {
        class: "exp-detail-section",
        "aria-label": "Checklist",
      });
      checklistSection.append(h(doc, "h2", { class: "exp-detail-section-heading", text: "Checklist" }));
      const detailChecklistReasonId = "detail-checklist-reason";
      if (detail.checklistsDisabledReason) {
        checklistSection.append(
          h(doc, "p", {
            class: "exp-field-reason",
            id: detailChecklistReasonId,
            text: detail.checklistsDisabledReason,
          })
        );
      }
      const checklist = h(doc, "ul", { class: "exp-checklist" });
      for (const item of detail.checklists) {
        checklist.append(renderChecklistItem(doc, item, detailChecklistReasonId));
      }
      checklistSection.append(checklist);
      left.append(checklistSection);
    }

    if (Array.isArray(detail.diagnostics) && detail.diagnostics.length > 0) {
      const diagnosticSection = h(doc, "section", {
        class: "exp-detail-section",
        "aria-label": "Diagnostics",
      });
      diagnosticSection.append(h(doc, "h2", { class: "exp-detail-section-heading", text: "Diagnostics" }));
      const list = h(doc, "div", { class: "exp-diagnostics-list" });
      for (const entry of detail.diagnostics) {
        const row = h(doc, "div", { class: "exp-diagnostic-row" });
        row.append(h(doc, "span", { class: "exp-diagnostic-kind", text: entry.kind || "diagnostic" }));
        row.append(
          h(doc, "span", {
            class: "exp-diagnostic-location exp-mono",
            text: `${entry.path || "(unknown)"}${entry.line ? `:${entry.line}` : ""}`,
          })
        );
        row.append(h(doc, "span", { class: "exp-diagnostic-message", text: entry.message || "" }));
        if (entry.guidance) {
          row.append(h(doc, "span", { class: "exp-diagnostic-guidance", text: entry.guidance }));
        }
        list.append(row);
      }
      diagnosticSection.append(list);
      left.append(diagnosticSection);
    }

    if (Array.isArray(detail.subtasks) && detail.subtasks.length > 0) {
      const section = h(doc, "section", { class: "exp-detail-section", "aria-label": "Sub-tasks" });
      section.append(h(doc, "h2", { class: "exp-detail-section-heading", text: "Sub-tasks" }));
      const list = h(doc, "div", { class: "exp-subtask-list" });
      for (const subtask of detail.subtasks) {
        const row = h(doc, "div", { class: "exp-subtask-row" });
        row.append(statusGlyph(doc, subtask.state || { keyword: subtask.keyword, isTerminal: subtask.isTerminal }, { size: 14 }));
        row.append(h(doc, "span", { class: "exp-subtask-title", text: subtask.title || "Untitled task" }));
        list.append(row);
      }
      section.append(list);
      left.append(section);
    }

    if (Array.isArray(detail.relations) && detail.relations.length > 0) {
      const section = h(doc, "section", { class: "exp-detail-section", "aria-label": "Relations" });
      section.append(h(doc, "h2", { class: "exp-detail-section-heading", text: "Relations" }));
      for (const relation of detail.relations) {
        const group = h(doc, "div", { class: "exp-rel-group" });
        group.append(h(doc, "h3", { class: "exp-rel-label", text: relation.label || "Related" }));
        const list = h(doc, "div", { class: "exp-rel-list" });
        for (const entry of relation.items || []) {
          list.append(h(doc, "span", { class: "exp-rel-value", text: typeof entry === "string" ? entry : entry.title || "" }));
        }
        group.append(list);
        section.append(group);
      }
      left.append(section);
    }

    const activity = Array.isArray(detail.activity) ? detail.activity : [];
    const activitySection = h(doc, "section", { class: "exp-detail-section", "aria-label": "Activity" });
    activitySection.append(h(doc, "h2", { class: "exp-detail-section-heading", text: "Activity" }));
    if (activity.length === 0) {
      activitySection.append(h(doc, "p", { class: "exp-prose-empty-text", text: "No activity recorded." }));
    } else {
      const list = h(doc, "div", { class: "exp-activity-list" });
      for (const entry of activity) {
        const row = h(doc, "div", { class: "exp-activity-row" });
        row.append(h(doc, "time", { class: "exp-activity-time", text: entry.when || "not recorded" }));
        row.append(h(doc, "span", { class: "exp-activity-text", text: entry.text || "" }));
        list.append(row);
      }
      activitySection.append(list);
    }
    left.append(activitySection);

    const rail = h(doc, "aside", { class: "exp-detail-rail", "aria-label": "Task properties" });
    const properties = detail.propertiesList || defaultDetailProperties(doc, detail);
    rail.append(propertyList(doc, properties));
    grid.append(left, rail);
    page.append(grid);
    return page;
  }

  function toast(doc, props) {
    const options = props || {};
    const kind = options.kind || "info";
    const iconName =
      kind === "success"
        ? "check"
        : kind === "warning"
          ? "alert-triangle"
          : kind === "danger"
            ? "alert-circle"
            : "info";
    const assertive = kind === "danger";
    const root = h(doc, "div", {
      class: "exp-toast exp-toast-" + kind,
      "data-kind": kind,
      "data-toast-id": options.id,
      role: assertive ? "alert" : "status",
      "aria-live": assertive ? "assertive" : "polite",
      "aria-atomic": "true",
    });
    const iconWrapper = h(doc, "span", { class: "exp-toast-icon", "aria-hidden": "true" });
    iconWrapper.append(icon(doc, iconName, { size: 16 }));
    root.append(iconWrapper);
    const content = h(doc, "div", { class: "exp-toast-content" });
    content.append(h(doc, "div", { class: "exp-toast-title", text: options.title || "" }));
    if (options.body) content.append(h(doc, "div", { class: "exp-toast-body", text: options.body }));
    root.append(content);
    if (options.actionLabel) {
      root.append(
        h(doc, "button", {
          type: "button",
          class: "exp-toast-action",
          text: options.actionLabel,
          on: options.onAction ? { click: options.onAction } : undefined,
        })
      );
    } else {
      root.append(h(doc, "span", { "aria-hidden": "true" }));
    }
    if (options.dismissible !== false) {
      root.append(
        iconButton(doc, {
          label: "Dismiss notification",
          icon: "close",
          size: 24,
          className: "exp-toast-close",
          onClick: options.onDismiss,
        })
      );
    } else {
      root.append(h(doc, "span", { "aria-hidden": "true" }));
    }
    return root;
  }

  function banner(doc, props) {
    const options = props || {};
    const kind = options.kind || "info";
    const iconName =
      kind === "stale" || kind === "warning"
        ? "stale"
        : kind === "danger"
          ? "alert-circle"
          : kind === "success"
            ? "check"
            : "info";
    const isAlert = options.role === "alert" || (options.role === undefined && (kind === "stale" || kind === "danger"));
    const root = h(doc, "div", {
      class: "exp-banner exp-banner-" + kind,
      "data-kind": kind,
      role: isAlert ? "alert" : "status",
      tabindex: kind === "stale" || kind === "danger" ? "-1" : undefined,
    });
    root.append(icon(doc, iconName, { size: 16, className: "exp-banner-icon" }));
    const content = h(doc, "div", { class: "exp-banner-content" });
    if (options.title) content.append(h(doc, "span", { class: "exp-banner-title", text: options.title }));
    if (options.body) {
      if (options.title) content.append(h(doc, "span", { class: "exp-banner-emphasis", text: options.body }));
      else content.append(h(doc, "span", { text: options.body }));
    }
    root.append(content);
    if (options.actionLabel || options.dismissible) {
      const actions = h(doc, "div", { class: "exp-banner-actions" });
      if (options.actionLabel) {
        actions.append(
          button(doc, {
            label: options.actionLabel,
            size: "sm",
            variant: options.actionVariant || "secondary",
            onClick: options.onAction,
          })
        );
      }
      if (options.dismissible) {
        actions.append(iconButton(doc, { label: "Dismiss", icon: "close", size: 24, onClick: options.onDismiss }));
      }
      root.append(actions);
    }
    return root;
  }

  function emptyState(doc, props) {
    const options = props || {};
    const filtered = options.kind === "filtered" || options.variant === "filtered";
    const title = options.title || (filtered ? "No tasks match these filters" : "No tasks yet");
    const body =
      options.body ||
      (filtered
        ? "Remove a filter or clear the search to see more work."
        : "Capture a task with c or create one here.");
    const actionLabel = options.actionLabel !== undefined ? options.actionLabel : filtered ? "Clear filters" : "New task";
    const root = h(doc, "div", { class: "exp-state exp-empty-state", role: "status" });
    const tile = h(doc, "span", { class: "exp-state-tile", "data-tone": filtered ? "warning" : "accent", "aria-hidden": "true" });
    tile.append(icon(doc, filtered ? "filter" : "plus", { size: 20 }));
    root.append(tile);
    root.append(h(doc, "h2", { class: "exp-state-title", text: title }));
    root.append(h(doc, "p", { class: "exp-state-body", text: body }));
    const actions = h(doc, "div", { class: "exp-state-actions" });
    if (actionLabel) actions.append(button(doc, { label: actionLabel, variant: options.actionVariant || "primary", onClick: options.onAction }));
    if (options.secondaryLabel) {
      actions.append(button(doc, { label: options.secondaryLabel, variant: "secondary", onClick: options.onSecondary }));
    }
    if (actions.children.length > 0) root.append(actions);
    return root;
  }

  function loadingState(doc, props) {
    const options = props || {};
    const variant = options.variant || "list";
    const root = h(doc, "div", { class: "exp-state exp-loading-state", role: "status", "aria-live": "polite" });
    const skeleton = h(doc, "div", { class: "exp-skeleton-list", "aria-hidden": "true" });
    if (variant === "detail" || variant === "peek") {
      skeleton.append(h(doc, "div", { class: "exp-skeleton exp-skeleton-title" }));
      for (let index = 0; index < 4; index += 1) skeleton.append(h(doc, "div", { class: "exp-skeleton exp-skeleton-line" }));
    } else if (variant === "board") {
      for (let index = 0; index < Math.max(1, Number(options.columns) || 2); index += 1) {
        skeleton.append(h(doc, "div", { class: "exp-skeleton exp-skeleton-card" }));
      }
    } else {
      skeleton.append(h(doc, "div", { class: "exp-skeleton exp-skeleton-heading" }));
      const rows = Math.max(1, Number(options.rows) || 3);
      for (let index = 0; index < rows; index += 1) skeleton.append(h(doc, "div", { class: "exp-skeleton exp-skeleton-row" }));
    }
    root.append(skeleton);
    const label = h(doc, "span", { class: "exp-loading-label" });
    label.append(h(doc, "span", { class: "exp-spinner", "aria-hidden": "true" }));
    label.append(h(doc, "span", { text: options.label || "Loading vault…" }));
    root.append(label);
    return root;
  }

  function errorState(doc, props) {
    const options = props || {};
    const root = h(doc, "div", { class: "exp-state exp-error-state", role: "alert" });
    const tile = h(doc, "span", { class: "exp-state-tile", "data-tone": "danger", "aria-hidden": "true" });
    tile.append(icon(doc, "alert-circle", { size: 20 }));
    root.append(tile);
    root.append(h(doc, "h2", { class: "exp-state-title", text: options.title || "Could not load this view" }));
    const reason = options.reason ? String(options.reason).replace(/\.+$/, "") + ". " : "";
    root.append(h(doc, "p", { class: "exp-state-body", text: reason + "The vault files were not changed." }));
    const actions = h(doc, "div", { class: "exp-state-actions" });
    actions.append(button(doc, { label: options.retryLabel || "Retry", variant: "primary", onClick: options.onRetry }));
    root.append(actions);
    if (options.details) {
      const disclosure = h(doc, "details", { class: "exp-state-details" });
      disclosure.append(h(doc, "summary", { text: "Details" }));
      const pre = h(doc, "pre");
      pre.append(h(doc, "code", { text: String(options.details) }));
      disclosure.append(pre);
      root.append(disclosure);
    }
    return root;
  }

  function announce(doc, message, options) {
    const opts = options || {};
    const selector = opts.assertive ? "#live-assertive" : "#live-polite";
    const region = doc && typeof doc.querySelector === "function" ? doc.querySelector(selector) : null;
    if (!region) return null;
    region.textContent = String(message || "");
    return region;
  }

  const api = {
    DETAIL_PROPERTY_ORDER,
    peekPanel,
    detailPage,
    toast,
    banner,
    emptyState,
    loadingState,
    errorState,
    announce,
  };
  if (globalScope) globalScope.ExpSurfaces = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
