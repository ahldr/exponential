import { For, Show, createEffect } from "solid-js";
import { Icon } from "./primitives.jsx";

const LAYOUT_OPTIONS = [
  { value: "list", label: "List" },
  { value: "board", label: "Board" },
];
const DIRECTION_OPTIONS = [
  { value: "asc", label: "Ascending" },
  { value: "desc", label: "Descending" },
];

function DisplayOptionRow(props) {
  return (
    <div class="exp-display-row">
      <h3 class="exp-overline">{props.heading}</h3>
      <div class="exp-display-options">
        <For each={props.options || []}>
          {(option) => (
            <button
              type="button"
              class="exp-btn exp-btn-ghost exp-btn-sm exp-display-option"
              aria-pressed={String(Boolean(props.selected(option)))}
              data-focus-key={props.keyPrefix + ":" + option.value}
              disabled={Boolean(props.disabledReason)}
              title={props.disabledReason || undefined}
              aria-label={
                props.disabledReason
                  ? `${option.label} (${props.disabledReason})`
                  : undefined
              }
              onClick={() => props.onSelect?.(option.value)}
            >
              {option.label}
            </button>
          )}
        </For>
      </div>
      <Show when={props.disabledReason}>
        <p class="exp-field-hint">{props.disabledReason}</p>
      </Show>
    </div>
  );
}

function DisplayDialog(props) {
  const m = () => props.getModel() || {};
  const display = () => m().props || {};
  const close = () => props.actions.onModalCancelPointer?.();
  return (
    <div class="exp-picker-layer">
      <div class="exp-scrim" aria-hidden="true" onClick={close} />
      <div
        class="exp-picker exp-display-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Display options"
        data-width="340"
      >
        <div class="exp-display-header">
          <h2 class="exp-detail-heading">Display options</h2>
          <button
            type="button"
            class="exp-btn exp-btn-ghost exp-btn-sm exp-modal-close"
            data-focus-key="display:close"
            onClick={close}
          >
            Close
          </button>
        </div>
        <DisplayOptionRow
          heading="Layout"
          keyPrefix="display:layout"
          options={LAYOUT_OPTIONS}
          selected={(option) => option.value === m().layout}
          disabledReason="Layout changes use Mod-B or the List/Board layout buttons."
        />
        <DisplayOptionRow
          heading="Grouping"
          keyPrefix="display:group"
          options={m().groupOptions || []}
          selected={(option) => option.value === m().group}
          onSelect={(value) => props.actions.onDisplayGroup?.(value)}
        />
        <DisplayOptionRow
          heading="Ordering"
          keyPrefix="display:sort"
          options={m().sortOptions || []}
          selected={(option) => option.value === m().sort}
          onSelect={(value) => props.actions.onDisplaySort?.(value)}
        />
        <DisplayOptionRow
          heading="Direction"
          keyPrefix="display:direction"
          options={DIRECTION_OPTIONS}
          selected={(option) => option.value === m().direction}
          onSelect={(value) => props.actions.onDisplayDirection?.(value)}
        />
        <div class="exp-display-row">
          <h3 class="exp-overline">Display properties</h3>
          <div class="exp-display-options">
            <For each={m().properties || []}>
              {(prop) => (
                <button
                  type="button"
                  class="exp-btn exp-btn-ghost exp-btn-sm exp-display-option"
                  aria-pressed={String(Boolean(display()[prop.key]))}
                  data-focus-key={"display:prop:" + prop.key}
                  onClick={() => props.actions.onDisplayPropToggle?.(prop.key)}
                >
                  {prop.label}
                </button>
              )}
            </For>
          </div>
        </div>
        <For each={m().disabledOptions || []}>
          {(disabled) => (
            <div class="exp-display-row">
              <button
                type="button"
                class="exp-btn exp-btn-ghost exp-btn-sm exp-display-option"
                data-focus-key={"display:disabled:" + disabled.key}
                disabled
                aria-disabled="true"
                title={disabled.reason}
              >
                {disabled.label}
              </button>
              <p class="exp-field-hint">{disabled.reason}</p>
            </div>
          )}
        </For>
        <button
          type="button"
          class="exp-btn exp-btn-secondary exp-btn-sm"
          data-focus-key="display:reset"
          onClick={() => props.actions.onDisplayReset?.()}
        >
          Reset display overrides
        </button>
        <p class="exp-field-hint">
          Display overrides are device-local and never write Org files.
          Unsupported options stay disabled with a reason.
        </p>
      </div>
    </div>
  );
}

function SaveViewDialog(props) {
  const m = () => props.getModel() || {};
  let input = null;
  let lastToken = null;
  createEffect(() => {
    const token = m().token;
    if (input && token !== undefined && token !== lastToken) {
      lastToken = token;
      input.value = "";
    }
  });
  const close = () => props.actions.onModalCancelPointer?.();
  return (
    <div class="exp-picker-layer">
      <div class="exp-scrim" aria-hidden="true" onClick={close} />
      <div
        class="exp-picker exp-display-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Save view"
        data-width="360"
      >
        <div class="exp-display-header">
          <div class="exp-display-heading">
            <Icon name="save-view" size={16} />
            <h2 class="exp-detail-heading">Save view on this device</h2>
          </div>
          <button
            type="button"
            class="exp-btn exp-btn-ghost exp-btn-sm exp-modal-close"
            data-focus-key="save:close"
            onClick={close}
          >
            Close
          </button>
        </div>
        <label class="exp-field-label" for="save-view-label">
          View label
        </label>
        <input
          ref={(node) => {
            input = node;
          }}
          class="exp-input"
          id="save-view-label"
          type="text"
          maxlength="80"
          autocomplete="off"
          data-focus-key="save:input"
          onKeyDown={(event) =>
            props.actions.onSaveViewKeyDown?.(event)
          }
        />
        <p class="exp-field-error" role="alert" hidden={!m().error}>
          {m().error || ""}
        </p>
        <p class="exp-field-hint">
          This device only · Not synced. Saving a view never writes to Org or
          the vault.
        </p>
        <button
          type="button"
          class="exp-btn exp-btn-primary exp-btn-sm"
          data-focus-key="save:submit"
          onClick={() =>
            props.actions.onSaveViewSubmit?.(input ? input.value : "")
          }
        >
          Save device-local view
        </button>
      </div>
    </div>
  );
}

export function ViewDialogs(props) {
  const modals = () => props.ui.viewModals() || {};
  return (
    <>
      <Show when={modals().display}>
        <DisplayDialog
          getModel={() => modals().display}
          actions={props.actions}
        />
      </Show>
      <Show when={modals().saveView}>
        <SaveViewDialog
          getModel={() => modals().saveView}
          actions={props.actions}
        />
      </Show>
    </>
  );
}
