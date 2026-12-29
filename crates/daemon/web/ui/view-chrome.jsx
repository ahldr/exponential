import { For, Show, createEffect, onCleanup, onMount } from "solid-js";
import { Icon } from "./primitives.jsx";

const EXPORT_WARNING =
  "Exports leave the protected vault. Downloaded files are no longer protected by the vault, and exporting does not change vault files.";

export function RouteChrome(props) {
  const model = () => props.ui.viewChrome() || {};
  const view = () => model().view || {};
  const controls = () => model().controls || {};
  const bar = () => model().filterBar || {};
  const menu = () => model().menu || {};
  const mode = () => model().modeIndicator || {};
  let filterInput = null;
  let filterComposing = false;
  let overflowRef = null;
  let menuRef = null;

  createEffect(() => {
    const current = bar();
    if (!filterInput || filterComposing) return;
    const text = String(current.filterText || "");
    if (filterInput.value !== text) filterInput.value = text;
  });

  onMount(() => {
    const doc = props.ui.document;
    const win = props.ui.window;
    const onDocumentClick = (event) => {
      if (!menu().open) return;
      const target = event && event.target;
      if (overflowRef && (target === overflowRef || overflowRef.contains(target))) {
        return;
      }
      if (menuRef && (target === menuRef || menuRef.contains(target))) {
        return;
      }
      props.actions.onViewMenuOutsideClick?.();
    };
    const onResize = () => {
      if (menu().open) props.actions.onViewMenuResize?.();
    };
    doc?.addEventListener("click", onDocumentClick);
    win?.addEventListener("resize", onResize);
    onCleanup(() => {
      doc?.removeEventListener("click", onDocumentClick);
      win?.removeEventListener("resize", onResize);
    });
  });

  return (
    <>
      <header
        id="view-header"
        class="exp-view-header"
        aria-label="View header"
        onKeyDown={(event) => props.actions.onViewMenuKeyDown?.(event)}
      >
        <div class="exp-view-title-group">
          <Icon name="list" size={16} className="exp-view-icon" />
          <div class="exp-view-heading">
            <h2
              id="view-title"
              class="exp-view-title"
              tabindex={view().label ? "-1" : undefined}
            >
              {view().label || ""}
            </h2>
            <span
              id="view-count"
              class="exp-view-count"
              hidden={Boolean(view().countHidden)}
              aria-hidden={view().countHidden ? "true" : undefined}
            >
              {view().countText || ""}
            </span>
          </div>
          <button
            id="favorite-view"
            class="exp-icon-btn exp-icon-btn-24"
            type="button"
            aria-label="Favorite view"
            aria-pressed="false"
            title={controls().favorite?.title || "Favorites are not available yet"}
            disabled={Boolean(controls().favorite?.disabled ?? true)}
          >
            <Icon name="favorite" size={16} />
          </button>
          <div class="exp-menu-anchor">
            <button
              ref={(node) => {
                overflowRef = node;
              }}
              id="view-overflow"
              class="exp-icon-btn exp-icon-btn-24"
              type="button"
              aria-label="More view actions"
              aria-haspopup="menu"
              aria-expanded={String(Boolean(controls().overflow?.expanded))}
              aria-controls="view-menu"
              title={controls().overflow?.title || "More view actions"}
              disabled={Boolean(controls().overflow?.disabled)}
              onClick={() => props.actions.onViewOverflowClick?.()}
            >
              <Icon name="more-horizontal" size={16} />
            </button>
            <div
              ref={(node) => {
                menuRef = node;
              }}
              id="view-menu"
              class="exp-menu"
              role="menu"
              aria-label="View actions"
              tabindex="-1"
              hidden={!menu().open}
              data-placement={menu().placement || "below"}
              data-align={menu().align || "start"}
            >
              <div class="exp-menu-anchor">
                <button
                  id="view-menu-export"
                  class="exp-menu-item"
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={String(Boolean(menu().submenu))}
                  aria-controls="view-export-menu"
                  onClick={() => props.actions.onViewMenuExportClick?.()}
                >
                  <Icon name="file" size={16} />
                  <span class="exp-menu-item-label">Export</span>
                  <Icon
                    name="chevron-right"
                    size={12}
                    className="exp-icon-12 exp-menu-caret"
                  />
                </button>
                <div
                  id="view-export-menu"
                  class="exp-menu exp-submenu"
                  role="menu"
                  aria-label="Export"
                  aria-labelledby="view-menu-export"
                  tabindex="-1"
                  hidden={!menu().submenu}
                >
                  <p
                    id="view-export-warning"
                    class="exp-menu-warning"
                    role="presentation"
                  >
                    {EXPORT_WARNING}
                  </p>
                  <button
                    id="export-csv"
                    class="exp-menu-item"
                    type="button"
                    role="menuitem"
                    aria-label="Export view as CSV"
                    aria-describedby="export-warning"
                    title={menu().exportTitle || ""}
                    disabled={Boolean(menu().exportDisabled ?? true)}
                    onClick={() => props.actions.onExportClick?.("csv")}
                  >
                    <Icon name="file" size={16} />
                    <span class="exp-menu-item-label">CSV</span>
                  </button>
                  <button
                    id="export-markdown"
                    class="exp-menu-item"
                    type="button"
                    role="menuitem"
                    aria-label="Export view as Markdown"
                    aria-describedby="export-warning"
                    title={menu().exportTitle || ""}
                    disabled={Boolean(menu().exportDisabled ?? true)}
                    onClick={() => props.actions.onExportClick?.("markdown")}
                  >
                    <Icon name="copy" size={16} />
                    <span class="exp-menu-item-label">Markdown</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div
          id="tabs"
          class="exp-tabs"
          role="tablist"
          aria-label="Vault views"
        >
          <For each={model().tabs || []}>
            {(tab) => (
              <button
                type="button"
                class="tab exp-tab"
                role="tab"
                aria-selected={String(model().activeTabId === tab.id)}
                aria-controls="view"
                tabindex={model().activeTabId === tab.id ? "0" : "-1"}
                onClick={() => props.actions.onTabClick?.(tab.id)}
                onKeyDown={(event) =>
                  props.actions.onTabKeyDown?.(tab.id, event)
                }
              >
                {tab.label}
              </button>
            )}
          </For>
        </div>
        <div
          class="exp-view-toolbar"
          role="toolbar"
          aria-label="View controls"
        >
          <button
            id="filter-toggle"
            class="exp-btn exp-btn-ghost exp-toolbar-btn"
            type="button"
            aria-label="Filter"
            aria-expanded={String(Boolean(controls().filter?.expanded))}
            title={controls().filter?.title || ""}
            disabled={Boolean(controls().filter?.disabled)}
            onClick={() => props.actions.onFilterToggle?.()}
          >
            <Icon name="filter" size={16} />
            <span class="exp-toolbar-label">Filter</span>
          </button>
          <button
            id="display-toggle"
            class="exp-btn exp-btn-ghost exp-toolbar-btn"
            type="button"
            aria-label="Display options"
            aria-haspopup="dialog"
            title={controls().display?.title || ""}
            disabled={Boolean(controls().display?.disabled)}
            onClick={() => props.actions.onDisplayToggle?.()}
          >
            <Icon name="sliders" size={16} />
            <span class="exp-toolbar-label">Display</span>
            <Icon name="chevron-down" size={12} className="exp-icon-12" />
          </button>
          <div class="exp-segmented" role="group" aria-label="Layout">
            <button
              id="layout-list"
              class="exp-segment"
              type="button"
              aria-label="List layout"
              aria-pressed={String(Boolean(controls().layout?.listPressed))}
              title={controls().layout?.listTitle || controls().layout?.title || ""}
              disabled={Boolean(controls().layout?.listDisabled)}
              onClick={() => props.actions.onLayoutSelect?.("list")}
            >
              <Icon name="list" size={16} />
            </button>
            <button
              id="layout-board"
              class="exp-segment"
              type="button"
              aria-label="Board layout"
              aria-pressed={String(Boolean(controls().layout?.boardPressed))}
              title={controls().layout?.boardTitle || controls().layout?.title || ""}
              disabled={Boolean(controls().layout?.boardDisabled)}
              onClick={() => props.actions.onLayoutSelect?.("board")}
            >
              <Icon name="board" size={16} />
            </button>
          </div>
          <button
            id="view-search"
            class="exp-icon-btn exp-toolbar-btn"
            type="button"
            aria-label="Search this view"
            title={controls().search?.title || ""}
            disabled={Boolean(controls().search?.disabled)}
            onClick={() => props.actions.onViewSearch?.()}
          >
            <Icon name="search" size={16} />
          </button>
          <button
            id="peek-toggle"
            class="exp-icon-btn exp-toolbar-btn"
            type="button"
            aria-label="Toggle detail panel"
            aria-expanded={String(Boolean(controls().peek?.expanded))}
            title={controls().peek?.title || ""}
            disabled={Boolean(controls().peek?.disabled)}
            onClick={() => props.actions.onPeekToggle?.()}
          >
            <Icon name="panel-right" size={16} />
          </button>
        </div>
      </header>

      <div
        id="filter-bar"
        class="exp-filter-bar"
        role="region"
        aria-label="Active filters"
        hidden={Boolean(bar().hidden)}
      >
        <Show when={!bar().hidden}>
          <span class="exp-filter-query">{bar().queryText || ""}</span>
          <input
            ref={(node) => {
              filterInput = node;
              if (node) node.value = String(bar().filterText || "");
            }}
            class="exp-input exp-filter-input"
            type="search"
            id="view-filter-input"
            placeholder="Filter title, ID, key or shared clause…"
            aria-label="Filter this view"
            aria-describedby="view-query"
            autocomplete="off"
            maxlength="240"
            aria-invalid={bar().errorHidden ? undefined : "true"}
            onCompositionStart={() => {
              filterComposing = true;
            }}
            onCompositionEnd={(event) => {
              filterComposing = false;
              props.actions.onFilterInput?.(event.currentTarget.value, true);
            }}
            onInput={(event) => {
              if (filterComposing || event.isComposing) return;
              props.actions.onFilterInput?.(event.currentTarget.value, false);
            }}
            onKeyDown={(event) => {
              if (filterComposing) return;
              props.actions.onFilterKeyDown?.(event);
            }}
          />
          <p
            class="exp-field-error exp-filter-error"
            data-filter-error="true"
            id="view-filter-error"
            role="alert"
            hidden={Boolean(bar().errorHidden)}
          >
            {bar().errorText || ""}
          </p>
          <span class="exp-filter-slot">
            <Show when={bar().hasChip}>
              <div
                class={
                  "exp-filter-chip" +
                  (bar().chipInvalid ? " exp-filter-chip-invalid" : "")
                }
              >
                <span class="exp-filter-chip-segment exp-filter-chip-property">
                  Temporary filter
                </span>
                <span class="exp-filter-chip-segment exp-filter-chip-value">
                  {String(bar().filterText || "").trim()}
                </span>
                <button
                  type="button"
                  class="exp-filter-chip-remove"
                  aria-label="Clear temporary filter"
                  onClick={() => props.actions.onFilterClear?.()}
                >
                  ×
                </button>
              </div>
            </Show>
            <Show when={bar().notice}>
              <span class="exp-filterbar-more">{bar().notice}</span>
            </Show>
            <Show when={bar().canResetDisplay}>
              <button
                type="button"
                class="exp-filterbar-more"
                onClick={() => props.actions.onResetDisplayOverrides?.()}
              >
                Reset display overrides
              </button>
            </Show>
          </span>
        </Show>
      </div>

      <section
        id="selection-toolbar"
        class="exp-selection-toolbar"
        role="toolbar"
        aria-label="Selection actions"
        hidden
      />

      <p id="view-query" class="exp-view-query">
        {view().query || ""}
      </p>
      <p id="export-warning" class="exp-visually-hidden">
        {EXPORT_WARNING}
      </p>
      <p
        id="mode-indicator"
        class="exp-mode-indicator"
        aria-live="off"
        data-pending={String(Boolean(mode().pending))}
      >
        {mode().label || "NORMAL"}
      </p>
    </>
  );
}
