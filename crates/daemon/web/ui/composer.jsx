import { For, Show, createEffect } from "solid-js";
import { Icon } from "./primitives.jsx";

export function ComposerDialog(props) {
  const m = () => props.model() || {};
  const actions = props.actions || {};
  let titleInput;
  let destinationSelect;
  let stateSelect;
  let prioritySelect;

  createEffect(() => {
    const value = String(m().title || "");
    if (titleInput && titleInput.value !== value) titleInput.value = value;
  });
  createEffect(() => {
    const value = String(m().destination || "");
    if (destinationSelect && destinationSelect.value !== value) {
      destinationSelect.value = value;
    }
  });
  createEffect(() => {
    const value = String(m().stateValue || "");
    if (stateSelect && stateSelect.value !== value) stateSelect.value = value;
  });
  createEffect(() => {
    const value = String(m().priority || "");
    if (prioritySelect && prioritySelect.value !== value) prioritySelect.value = value;
  });

  return (
    <div class="exp-picker-layer exp-composer-layer">
      <div
        class="exp-scrim"
        aria-hidden="true"
        onClick={() => actions.onDialogScrim?.()}
      />
      <Show
        when={!m().confirmClose}
        fallback={
          <>
            <div
              id="composer-dialog"
              class="exp-picker exp-display-dialog exp-composer"
              role="dialog"
              aria-modal="true"
              aria-labelledby="composer-heading"
              aria-describedby="composer-status"
              data-width="640"
            >
              <div class="exp-display-header">
                <h2 class="exp-detail-heading">Save this capture?</h2>
              </div>
              <div class="exp-display-body">
                <p class="exp-field-hint">
                  This capture is not saved to the vault yet. Save the draft on
                  this device, discard it or continue editing.
                </p>
                <p class="exp-composer-draft-preview">
                  {m().title || "(empty title)"}
                </p>
              </div>
              <div class="exp-form-actions exp-composer-guard-actions">
                <button
                  type="button"
                  id="composer-discard"
                  class="exp-btn exp-btn-ghost exp-btn-sm"
                  data-focus-key="composer:discard-draft"
                  onClick={() => actions.onComposerDiscard?.()}
                >
                  Discard
                </button>
                <button
                  type="button"
                  id="composer-continue"
                  class="exp-btn exp-btn-secondary exp-btn-sm"
                  data-focus-key="composer:continue"
                  onClick={() => actions.onComposerContinue?.()}
                >
                  Continue editing
                </button>
                <button
                  type="button"
                  id="composer-save-draft"
                  class="exp-btn exp-btn-primary exp-btn-sm"
                  data-focus-key="composer:save-draft"
                  onClick={() => actions.onComposerSaveDraft?.()}
                >
                  Save draft
                </button>
              </div>
            </div>
          </>
        }
      >
        <div
          id="composer-dialog"
          class="exp-picker exp-display-dialog exp-composer"
          role="dialog"
          aria-modal="true"
          aria-labelledby="composer-heading"
          aria-describedby="composer-status"
          data-width="640"
          data-pending={String(Boolean(m().pending))}
          aria-busy={String(Boolean(m().busy))}
        >
          <div class="exp-display-header exp-composer-header">
            <h2 id="composer-heading" class="exp-detail-heading">
              {m().heading || ""}
            </h2>
            <button
              type="button"
              id="composer-close"
              class="exp-modal-close exp-icon-btn exp-icon-btn-24"
              aria-label="Close task composer"
              title="Close"
              data-focus-key="composer:close"
              disabled={m().controlsDisabled}
              onClick={() => actions.onComposerClose?.()}
            >
              <Icon name="close" size={16} />
            </button>
          </div>
          <div class="exp-display-body exp-composer-body">
            <Show when={m().resume}>
              <div
                id="composer-resume-offer"
                class="exp-composer-resume"
                hidden={Boolean(m().resume.hidden)}
              >
                <p class="exp-field-hint">{m().resume.summary}</p>
                <button
                  type="button"
                  id="composer-resume"
                  class="exp-btn exp-btn-secondary exp-btn-sm"
                  data-focus-key="composer:resume"
                  hidden={Boolean(m().resume.hidden)}
                  onClick={() => actions.onComposerResume?.(m().resume.id)}
                >
                  Resume draft
                </button>
              </div>
            </Show>
            <label class="exp-field-label" for="composer-title">
              Title
            </label>
            <input
              ref={(node) => (titleInput = node)}
              id="composer-title"
              class="exp-input exp-composer-title"
              type="text"
              autocomplete="off"
              spellcheck="false"
              aria-describedby="composer-status composer-error"
              data-focus-key="composer:title"
              value={m().title || ""}
              readOnly={Boolean(m().pending)}
              aria-readonly={String(Boolean(m().pending))}
              aria-disabled={String(Boolean(m().pending))}
              aria-invalid={m().titleError ? "true" : undefined}
              onInput={(event) => actions.onComposerTitleInput?.(event.currentTarget.value)}
              onCompositionStart={() => actions.onComposerComposition?.("start")}
              onCompositionUpdate={() => actions.onComposerComposition?.("update")}
              onCompositionEnd={(event) =>
                actions.onComposerComposition?.("end", event.currentTarget.value)
              }
              onKeyDown={(event) => actions.onComposerTitleKeyDown?.(event)}
            />
            <div class="exp-field exp-composer-destination">
              <label class="exp-field-label" for="composer-destination">
                Destination
              </label>
              <select
                ref={(node) => (destinationSelect = node)}
                id="composer-destination"
                class="exp-input exp-composer-destination-select"
                aria-describedby="composer-destination-preview composer-missing-destination"
                data-focus-key="composer:destination"
                disabled={m().controlsDisabled}
                onChange={(event) =>
                  actions.onComposerDestination?.(event.currentTarget.value)
                }
              >
                <Show when={!m().destination}>
                  <option value="">Choose an existing Org file…</option>
                </Show>
                <For each={m().destinations || []}>
                  {(path) => <option value={path}>{path}</option>}
                </For>
              </select>
              <p
                id="composer-missing-destination"
                class="exp-field-error exp-composer-missing"
                role="alert"
                hidden={!m().missingText}
              >
                {m().missingText || ""}
              </p>
            </div>
            <Show when={m().hasRelative}>
              <p
                id="composer-placement"
                class="exp-field-hint exp-composer-placement"
              >
                {m().placementText || ""}
              </p>
            </Show>
            <button
              type="button"
              id="composer-properties-toggle"
              class="exp-btn exp-btn-ghost exp-btn-sm exp-composer-properties-toggle"
              data-focus-key="composer:properties-toggle"
              aria-expanded={String(Boolean(m().propertiesOpen))}
              aria-controls="composer-properties"
              disabled={m().controlsDisabled}
              onClick={() => actions.onComposerPropertiesToggle?.()}
            >
              {m().propertiesOpen ? "Hide fields" : "More fields"}
            </button>
            <Show when={m().propertiesOpen}>
              <div id="composer-properties" class="exp-composer-properties">
                <div class="exp-field">
                  <label class="exp-field-label" for="composer-state">
                    State
                  </label>
                  <select
                    ref={(node) => (stateSelect = node)}
                    id="composer-state"
                    class="exp-input exp-composer-state"
                    data-focus-key="composer:state"
                    disabled={m().controlsDisabled}
                    onChange={(event) =>
                      actions.onComposerStateChange?.(event.currentTarget.value)
                    }
                  >
                    <option value="">
                      {m().defaultState
                        ? `Default (${m().defaultState})`
                        : "Default (automatic)"}
                    </option>
                    <For each={m().activeStates || []}>
                      {(state) => <option value={state}>{state}</option>}
                    </For>
                  </select>
                </div>
                <div class="exp-field">
                  <label class="exp-field-label" for="composer-priority">
                    Priority
                  </label>
                  <select
                    ref={(node) => (prioritySelect = node)}
                    id="composer-priority"
                    class="exp-input exp-composer-priority"
                    data-focus-key="composer:priority"
                    disabled={m().controlsDisabled}
                    onChange={(event) =>
                      actions.onComposerPriorityChange?.(event.currentTarget.value)
                    }
                  >
                    <For each={m().priorities || []}>
                      {(priority) => (
                        <option value={priority.value}>{priority.label}</option>
                      )}
                    </For>
                  </select>
                </div>
                <p class="exp-field-hint">
                  Setting State or Priority switches to managed create and
                  allocates one fresh UUIDv7 ID.
                </p>
              </div>
            </Show>
            <p
              id="composer-error"
              class="exp-field-error exp-composer-error"
              role="alert"
              hidden={!m().errorMessage}
            >
              {m().errorMessage || ""}
            </p>
            <p
              id="composer-status"
              class="exp-field-hint exp-composer-status"
              role="status"
              aria-live="polite"
              data-saving={String(Boolean(m().savingVisible))}
            >
              {m().statusText || ""}
            </p>
            <div
              id="composer-recovery"
              class="exp-composer-recovery"
              hidden={!m().recoveryVisible}
            >
              <button
                type="button"
                id="composer-open-match"
                class="exp-btn exp-btn-secondary exp-btn-sm"
                data-focus-key="composer:open-match"
                hidden={!m().openMatchVisible}
                onClick={() => actions.onComposerOpenMatch?.()}
              >
                Open task
              </button>
              <button
                type="button"
                id="composer-reload"
                class="exp-btn exp-btn-secondary exp-btn-sm"
                data-focus-key="composer:reload"
                hidden={m().reloadHidden}
                disabled={Boolean(m().reloading)}
                onClick={() => actions.onComposerReload?.()}
              >
                Reload latest
              </button>
              <button
                type="button"
                id="composer-copy"
                class="exp-btn exp-btn-ghost exp-btn-sm"
                hidden={m().copyHidden}
                disabled={Boolean(m().copyDisabled)}
                onClick={() => actions.onComposerCopy?.()}
              >
                Copy text
              </button>
            </div>
          </div>
          <div id="composer-footer" class="exp-composer-footer">
            <div class="exp-composer-footer-summary">
              <p
                id="composer-destination-preview"
                class="exp-composer-destination-preview"
                data-mode={m().previewMode || ""}
                data-keyword={m().previewKeyword || ""}
              >
                {m().previewText || ""}
              </p>
              <span
                id="composer-draft-status"
                class="exp-field-hint exp-composer-draft-status"
                role="status"
              >
                {m().draftStatusText || ""}
              </span>
            </div>
            <div class="exp-form-actions exp-composer-actions">
              <button
                type="button"
                id="composer-cancel"
                class="exp-btn exp-btn-secondary exp-btn-sm"
                disabled={m().controlsDisabled}
                onClick={() => actions.onComposerCancel?.()}
              >
                Cancel
              </button>
              <button
                type="button"
                id="composer-submit"
                class="exp-btn exp-btn-primary"
                data-focus-key="composer:submit"
                disabled={Boolean(m().submitDisabled)}
                data-pending={String(Boolean(m().pending))}
                aria-busy={String(Boolean(m().pending))}
                onClick={() => actions.onComposerSubmit?.()}
              >
                Create
              </button>
            </div>
          </div>
        </div>
      </Show>
    </div>
  );
}
