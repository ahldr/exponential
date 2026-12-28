"use strict";

module.exports = (() => {
  const safe = require("./safe-dom.js");
  const { h, icon } = safe;

  function iconButton(doc, attributes, iconName, className) {
    const button = h(doc, "button", {
      type: "button",
      class: className,
      ...attributes,
    });
    button.append(icon(doc, iconName, { size: 16 }));
    return button;
  }

  function buildRouteShell(doc, host) {
    const fragment = doc.createDocumentFragment();

    const viewIcon = icon(doc, "list", { size: 16, className: "exp-view-icon" });
    const viewHeading = h(doc, "div", { class: "exp-view-heading" }, [
      h(doc, "h2", { id: "view-title", class: "exp-view-title" }),
      h(doc, "span", { id: "view-count", class: "exp-view-count", "aria-hidden": "true" }),
    ]);
    const favorite = iconButton(
      doc,
      {
        id: "favorite-view",
        class: "exp-icon-btn exp-icon-btn-24",
        "aria-label": "Favorite view",
        "aria-pressed": "false",
        title: "Favorites are not available yet",
        disabled: true,
      },
      "favorite",
      "exp-icon-btn exp-icon-btn-24"
    );
    const viewMenu = h(
      doc,
      "div",
      {
        id: "view-menu",
        class: "exp-menu",
        role: "menu",
        "aria-label": "View actions",
        tabindex: "-1",
        hidden: true,
      },
      [
        h(doc, "div", { class: "exp-menu-anchor" }, [
          h(doc, "button", {
            id: "view-menu-export",
            class: "exp-menu-item",
            type: "button",
            role: "menuitem",
            "aria-haspopup": "menu",
            "aria-expanded": "false",
            "aria-controls": "view-export-menu",
          }, [
            icon(doc, "file", { size: 16 }),
            h(doc, "span", { class: "exp-menu-item-label", text: "Export" }),
            icon(doc, "chevron-right", { size: 12, className: "exp-icon-12 exp-menu-caret" }),
          ]),
          h(
            doc,
            "div",
            {
              id: "view-export-menu",
              class: "exp-menu exp-submenu",
              role: "menu",
              "aria-label": "Export",
              "aria-labelledby": "view-menu-export",
              tabindex: "-1",
              hidden: true,
            },
            [
              h(doc, "p", {
                id: "view-export-warning",
                class: "exp-menu-warning",
                role: "presentation",
                text: "Exports leave the protected vault. Downloaded files are no longer protected by the vault, and exporting does not change vault files.",
              }),
              h(doc, "button", {
                id: "export-csv",
                class: "exp-menu-item",
                type: "button",
                role: "menuitem",
                "aria-label": "Export view as CSV",
                "aria-describedby": "export-warning",
                title: "Export view or selected items as CSV; exports leave the protected vault",
                disabled: true,
              }, [
                icon(doc, "file", { size: 16 }),
                h(doc, "span", { class: "exp-menu-item-label", text: "CSV" }),
              ]),
              h(doc, "button", {
                id: "export-markdown",
                class: "exp-menu-item",
                type: "button",
                role: "menuitem",
                "aria-label": "Export view as Markdown",
                "aria-describedby": "export-warning",
                title: "Export view or selected items as Markdown; exports leave the protected vault",
                disabled: true,
              }, [
                icon(doc, "copy", { size: 16 }),
                h(doc, "span", { class: "exp-menu-item-label", text: "Markdown" }),
              ]),
            ]
          ),
        ]),
      ]
    );
    const overflow = h(doc, "div", { class: "exp-menu-anchor" }, [
      iconButton(
        doc,
        {
          id: "view-overflow",
          class: "exp-icon-btn exp-icon-btn-24",
          "aria-label": "More view actions",
          "aria-haspopup": "menu",
          "aria-expanded": "false",
          "aria-controls": "view-menu",
          title: "More view actions",
        },
        "more-horizontal",
        "exp-icon-btn exp-icon-btn-24"
      ),
      viewMenu,
    ]);

    const tabs = h(doc, "div", {
      id: "tabs",
      class: "exp-tabs",
      role: "tablist",
      "aria-label": "Vault views",
    });

    const filterToggle = h(doc, "button", {
      id: "filter-toggle",
      class: "exp-btn exp-btn-ghost exp-toolbar-btn",
      type: "button",
      "aria-label": "Filter",
      "aria-expanded": "false",
      title: "Filter builder is not available yet",
      disabled: true,
    }, [
      icon(doc, "filter", { size: 16 }),
      h(doc, "span", { class: "exp-toolbar-label", text: "Filter" }),
    ]);
    const displayToggle = h(doc, "button", {
      id: "display-toggle",
      class: "exp-btn exp-btn-ghost exp-toolbar-btn",
      type: "button",
      "aria-label": "Display options",
      "aria-haspopup": "dialog",
      title: "Display options are not available yet",
      disabled: true,
    }, [
      icon(doc, "sliders", { size: 16 }),
      h(doc, "span", { class: "exp-toolbar-label", text: "Display" }),
      icon(doc, "chevron-down", { size: 12, className: "exp-icon-12" }),
    ]);
    const layoutList = h(doc, "button", {
      id: "layout-list",
      class: "exp-segment",
      type: "button",
      "aria-label": "List layout",
      "aria-pressed": "true",
      title: "Layout switching requires view queries",
      disabled: true,
    }, [icon(doc, "list", { size: 16 })]);
    const layoutBoard = h(doc, "button", {
      id: "layout-board",
      class: "exp-segment",
      type: "button",
      "aria-label": "Board layout",
      "aria-pressed": "false",
      title: "Layout switching requires view queries",
      disabled: true,
    }, [icon(doc, "board", { size: 16 })]);
    const segmented = h(doc, "div", {
      class: "exp-segmented",
      role: "group",
      "aria-label": "Layout",
    }, [layoutList, layoutBoard]);
    const viewSearch = iconButton(
      doc,
      {
        id: "view-search",
        class: "exp-icon-btn exp-toolbar-btn",
        "aria-label": "Search this view",
        title: "In-view search requires paged queries",
        disabled: true,
      },
      "search",
      "exp-icon-btn exp-toolbar-btn"
    );
    const peekToggle = iconButton(
      doc,
      {
        id: "peek-toggle",
        class: "exp-icon-btn exp-toolbar-btn",
        "aria-label": "Toggle detail panel",
        "aria-expanded": "false",
        title: "Peek is not available until detail reads are wired",
        disabled: true,
      },
      "panel-right",
      "exp-icon-btn exp-toolbar-btn"
    );
    const toolbar = h(doc, "div", {
      class: "exp-view-toolbar",
      role: "toolbar",
      "aria-label": "View controls",
    }, [filterToggle, displayToggle, segmented, viewSearch, peekToggle]);

    const header = h(doc, "header", {
      id: "view-header",
      class: "exp-view-header",
      "aria-label": "View header",
    }, [
      h(doc, "div", { class: "exp-view-title-group" }, [
        viewIcon,
        viewHeading,
        favorite,
        overflow,
      ]),
      tabs,
      toolbar,
    ]);

    fragment.append(header);
    fragment.append(
      h(doc, "div", {
        id: "filter-bar",
        class: "exp-filter-bar",
        role: "region",
        "aria-label": "Active filters",
        hidden: true,
      })
    );
    fragment.append(
      h(doc, "section", {
        id: "selection-toolbar",
        class: "exp-selection-toolbar",
        role: "toolbar",
        "aria-label": "Selection actions",
        hidden: true,
      })
    );
    fragment.append(h(doc, "p", { id: "view-query", class: "exp-view-query" }));
    fragment.append(
      h(doc, "p", {
        id: "export-warning",
        class: "exp-visually-hidden",
        text: "Exports leave the protected vault. Downloaded files are no longer protected by the vault, and exporting does not change vault files.",
      })
    );
    fragment.append(
      h(doc, "p", {
        id: "mode-indicator",
        class: "exp-mode-indicator",
        "aria-live": "off",
        text: "NORMAL",
      })
    );
    fragment.append(
      h(doc, "div", {
        id: "view",
        class: "exp-view",
        "aria-live": "off",
      })
    );
    host.append(fragment);
  }

  function buildDraftsSidebar(doc, host) {
    const fragment = doc.createDocumentFragment();
    const section = h(
      doc,
      "section",
      {
        id: "drafts-section",
        class: "exp-sidebar-section exp-draft-section",
        "aria-labelledby": "sidebar-drafts-label",
        hidden: true,
      },
      [
        h(doc, "h2", {
          id: "sidebar-drafts-label",
          class: "exp-overline exp-sidebar-heading",
          text: "Drafts",
        }),
        h(doc, "ul", {
          id: "drafts-list",
          class: "exp-draft-list",
          "aria-label": "Local drafts",
        }),
        h(doc, "div", {
          id: "draft-compare",
          class: "exp-draft-compare",
          role: "region",
          "aria-label": "Draft comparison",
          hidden: true,
        }),
      ]
    );
    fragment.append(section);
    fragment.append(
      h(doc, "p", {
        id: "draft-storage-status",
        class: "exp-field-hint exp-draft-storage-status",
        role: "status",
        hidden: true,
      })
    );
    host.append(fragment);
  }

  function buildPaletteOverlay(doc) {
    return h(
      doc,
      "div",
      {
        id: "palette-layer",
        role: "dialog",
        "aria-modal": "true",
        "aria-label": "Command palette",
        hidden: true,
      },
      [
        h(doc, "label", { for: "palette-input", text: "Commands" }),
        h(doc, "input", {
          id: "palette-input",
          type: "text",
          role: "combobox",
          "aria-expanded": "false",
          "aria-controls": "palette-listbox",
          "aria-autocomplete": "list",
          "aria-activedescendant": "",
          autocomplete: "off",
          maxlength: "120",
        }),
        h(doc, "ul", {
          id: "palette-listbox",
          role: "listbox",
          "aria-label": "Commands",
        }),
        h(
          doc,
          "div",
          {
            id: "palette-footer",
            tabindex: "0",
            role: "group",
            "aria-label": "Palette footer hints",
          },
          [
            "↑↓ Navigate · ↵ Run · Tab Complete · Esc Close ",
            h(doc, "button", { id: "palette-close", type: "button", text: "Close" }),
          ]
        ),
        h(doc, "p", { id: "palette-status", role: "status" }),
      ]
    );
  }

  function buildHelpOverlay(doc) {
    return h(
      doc,
      "div",
      {
        id: "help-layer",
        role: "dialog",
        "aria-modal": "true",
        "aria-label": "Keyboard help",
        hidden: true,
      },
      [
        h(doc, "label", { for: "help-search", text: "Search shortcuts" }),
        h(doc, "input", {
          id: "help-search",
          type: "search",
          autocomplete: "off",
          maxlength: "120",
        }),
        h(doc, "div", { id: "help-content" }),
        h(doc, "button", { id: "help-close", type: "button", text: "Close" }),
      ]
    );
  }

  return {
    buildRouteShell,
    buildDraftsSidebar,
    buildPaletteOverlay,
    buildHelpOverlay,
  };
})();
