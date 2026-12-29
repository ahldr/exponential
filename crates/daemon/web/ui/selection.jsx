import { For, Show, createEffect } from "solid-js";
import { render } from "solid-js/web";
import { withDocumentWindow } from "./globals.js";

function SelectionToolbar(props) {
  const m = () => props.ui.selectionToolbar() || {};
  const actions = props.actions || {};
  return (
    <section
      id="selection-toolbar"
      class="exp-selection-toolbar"
      role="toolbar"
      aria-label="Selection actions"
      hidden={!m().visible}
    >
      <Show when={m().visible}>
        <div class="exp-selection-counts" role="status" aria-live="polite">
          <span
            id="selection-checked-count"
            class="exp-selection-checked"
            data-count={String(m().count || 0)}
          >
            {`${m().count || 0} checked`}
          </span>
          <span class="exp-selection-sep"> · </span>
          <span
            id="selection-result-count"
            class="exp-selection-results"
            data-count={String(m().resultCount || 0)}
          >
            {`${m().resultCount || 0} ${m().resultCount === 1 ? "result" : "results"}`}
          </span>
          <Show when={(m().loadedCount || 0) < (m().resultCount || 0)}>
            <span class="exp-selection-loaded">
              {` · ${m().loadedCount || 0} loaded`}
            </span>
          </Show>
        </div>
        <div
          class="exp-selection-actions"
          role="group"
          aria-label="Bulk actions"
        >
          <For each={m().actions || []}>
            {(action) => (
              <button
                type="button"
                id={`selection-action-${String(action.id).replace(/\./g, "-")}`}
                class={
                  "exp-btn exp-btn-ghost exp-btn-sm exp-selection-action" +
                  (action.destructive ? " exp-selection-destructive" : "")
                }
                data-bulk-action={action.id}
                data-bulk-command={action.command}
                data-reason={action.reason || ""}
                disabled={action.disabled}
                aria-disabled={action.disabled ? "true" : "false"}
                title={action.title || ""}
                aria-label={action.ariaLabel || ""}
                onClick={
                  action.disabled
                    ? undefined
                    : () => actions.onSelectionAction?.(action.id)
                }
              >
                {action.label}
              </button>
            )}
          </For>
          <button
            type="button"
            id="selection-clear-button"
            class="exp-btn exp-btn-ghost exp-btn-sm exp-selection-clear"
            aria-label="Clear selection"
            disabled={Boolean(m().clearReason)}
            aria-disabled={m().clearReason ? "true" : undefined}
            title={m().clearReason || undefined}
            onClick={
              m().clearReason
                ? undefined
                : () => actions.onSelectionClear?.()
            }
          >
            Clear
          </button>
        </div>
        <Show when={m().pendingLabel}>
          <span
            class="exp-selection-pending"
            role="status"
            aria-live="polite"
          >
            {m().pendingLabel}
          </span>
        </Show>
        <Show when={m().reasonLine}>
          <p
            id="selection-reason"
            class="exp-selection-reason exp-field-hint"
            role="status"
          >
            {m().reasonLine}
          </p>
        </Show>
      </Show>
    </section>
  );
}

function ContextMenu(props) {
  const m = () => props.ui.contextMenu() || null;
  const actions = props.actions || {};
  createEffect(() => {
    const host = props.host;
    if (!host) return;
    const menu = m();
    if (menu && menu.open) {
      host.hidden = false;
      host.removeAttribute?.("hidden");
      host.setAttribute("aria-label", menu.ariaLabel || "");
      host.setAttribute("data-placement", menu.placement || "below");
      host.setAttribute("data-align", menu.align || "start");
    } else {
      host.hidden = true;
      host.setAttribute?.("hidden", "");
      host.removeAttribute?.("data-placement");
      host.removeAttribute?.("data-align");
    }
  });
  return (
    <Show when={m() && m().open}>
      <div class="exp-context-menu-heading" role="presentation">
        {m().heading || ""}
      </div>
      <For each={m().items || []}>
        {(item, index) =>
          item.kind === "separator" ? (
            <div class="exp-context-menu-separator" role="separator" />
          ) : (
            <button
              type="button"
              role="menuitem"
              class={
                "exp-context-menu-item" +
                (item.destructive ? " exp-context-menu-destructive" : "") +
                (item.reason ? " is-disabled" : "")
              }
              data-focus-key={`context:item-${index()}`}
              data-command-id={item.commandId || ""}
              aria-disabled={item.reason ? "true" : "false"}
              title={item.reason || undefined}
              aria-label={
                item.reason ? `${item.label} (${item.reason})` : undefined
              }
              onClick={() => actions.onContextMenuItem?.(item)}
            >
              {item.label}
            </button>
          )
        }
      </For>
    </Show>
  );
}

export function mountSelectionToolbar(options) {
  const { ui, actions, host } = options;
  const doc = host.ownerDocument;
  const win = doc.defaultView || null;
  return withDocumentWindow(doc, win, () =>
    render(() => <SelectionToolbar ui={ui} actions={actions} />, host)
  );
}

export function mountContextMenu(options) {
  const { ui, actions, host } = options;
  const doc = host.ownerDocument;
  const win = doc.defaultView || null;
  return withDocumentWindow(doc, win, () =>
    render(() => <ContextMenu ui={ui} actions={actions} host={host} />, host)
  );
}
