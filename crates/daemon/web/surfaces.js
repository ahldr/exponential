"use strict";

module.exports = (() => {
  const safe = require("./safe-dom.js");
  const controls = require("./controls.js");
  const { h, icon } = safe;
  const { button, iconButton } = controls;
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
    toast,
    banner,
    emptyState,
    loadingState,
    errorState,
    announce,
  };
  return api;
})();
