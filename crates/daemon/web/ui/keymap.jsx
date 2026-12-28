import { For, Match, Show, Switch } from "solid-js";

function DialogShell(props) {
  const m = () => props.model() || {};
  return (
    <div class="exp-picker-layer exp-keymap-layer">
      <div class="exp-scrim" aria-hidden="true" onClick={props.onCancel} />
      <div
        class="exp-picker exp-display-dialog exp-keymap-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="keymap-dialog-title"
        data-width={String(m().width || 640)}
      >
        <div class="exp-display-header">
          <h2
            class="exp-detail-heading"
            id="keymap-dialog-title"
            tabindex="-1"
            data-focus-key="keymap-heading"
          >
            {m().title || ""}
          </h2>
          <button
            type="button"
            class="exp-btn exp-btn-ghost exp-btn-sm exp-modal-close"
            id="keymap-dialog-close"
            data-focus-key="keymap-close"
            aria-label="Close dialog"
            onClick={props.onCancel}
          >
            Close
          </button>
        </div>
        {props.children}
      </div>
    </div>
  );
}

function ActionButton(props) {
  return (
    <button
      type="button"
      id={props.id}
      class={"exp-btn exp-btn-sm " + (props.className || "")}
      data-focus-key={props.focusKey || props.id}
      disabled={props.disabled}
      aria-disabled={props.disabled ? "true" : undefined}
      title={props.title}
      onClick={props.onClick}
    >
      {props.label}
    </button>
  );
}

function RemapView(props) {
  const k = () => props.model() || {};
  const actions = props.actions || {};
  return (
    <DialogShell model={props.model} onCancel={props.onCancel}>
      <p class="exp-keymap-badge">
        This device only · Not synced · Vault files unchanged
      </p>
      <p
        class="exp-field-hint exp-keymap-status"
        id="keymap-status"
        role="status"
        aria-live="polite"
        data-focus-key="keymap-status"
      >
        {k().statusText || ""}
      </p>
      <Show when={(k().loadErrors || []).length > 0}>
        <div class="exp-field-error" role="alert">
          <For each={k().loadErrors || []}>
            {(error) => <p>{error.message}</p>}
          </For>
        </div>
      </Show>
      <div class="exp-keymap-actions exp-settings-actions">
        <label class="exp-keymap-check" for="keymap-single-key">
          <input
            type="checkbox"
            id="keymap-single-key"
            data-focus-key="keymap-single-key"
            checked={Boolean(k().singleKeyNavigation)}
            onChange={(event) =>
              actions.onKeymapAction?.(
                "toggle-single-key",
                Boolean(event.currentTarget.checked),
                k()
              )
            }
          />
          <span>Single-key navigation</span>
        </label>
        <ActionButton
          id="keymap-save"
          label="Save to this device"
          className="exp-btn-primary"
          disabled={Boolean(k().saveDisabled)}
          title={
            k().saveDisabled
              ? "Saved shortcuts are invalid; Reset all clears the saved entry before saving."
              : undefined
          }
          onClick={() => actions.onKeymapAction?.("save", null, k())}
        />
        <ActionButton
          id="keymap-revert"
          label="Revert to saved"
          className="exp-btn-secondary"
          onClick={() => actions.onKeymapAction?.("revert", null, k())}
        />
        <ActionButton
          id="keymap-export"
          label="Export JSON"
          className="exp-btn-secondary"
          onClick={() => actions.onKeymapAction?.("export", null, k())}
        />
        <ActionButton
          id="keymap-import"
          label="Import JSON…"
          className="exp-btn-secondary"
          onClick={() => actions.onKeymapAction?.("open-import", null, k())}
        />
        <ActionButton
          id="keymap-reset-all"
          label="Reset all…"
          className="exp-btn-secondary"
          onClick={() => actions.onKeymapAction?.("reset-all", null, k())}
        />
      </div>
      <p class="exp-field-hint">
        Session changes apply immediately. Save writes only to browser storage for
        this vault; :map and :unmap change the session only; Reset clears both
        saved and session maps. Layout: en-US.
      </p>
      <div class="exp-keymap-search-row">
        <div class="exp-field">
          <label class="exp-field-label" for="keymap-search">
            Search commands or keys
          </label>
          <input
            class="exp-input"
            id="keymap-search"
            type="text"
            maxlength="120"
            autocomplete="off"
            role="combobox"
            aria-expanded="true"
            aria-controls="keymap-command-list"
            aria-autocomplete="list"
            aria-activedescendant={k().activeDescendant || ""}
            aria-label="Search commands or keys"
            data-focus-key="keymap-search"
            value={k().search || ""}
            onInput={(event) =>
              actions.onKeymapInput?.("search", event.currentTarget.value)
            }
            onKeyDown={(event) =>
              actions.onKeymapAction?.("search-keydown", event, k())
            }
          />
        </div>
        <div class="exp-field exp-keymap-context-field">
          <label class="exp-field-label" for="keymap-context">
            Context
          </label>
          <select
            class="exp-select"
            id="keymap-context"
            aria-label="Filter shortcuts by context"
            data-focus-key="keymap-context"
            value={k().context || "all"}
            onChange={(event) =>
              actions.onKeymapInput?.("context", event.currentTarget.value)
            }
          >
            <For each={k().contextPresets || []}>
              {(preset) => (
                <option
                  value={preset.id}
                  selected={preset.id === (k().context || "all")}
                >
                  {preset.label}
                </option>
              )}
            </For>
          </select>
        </div>
      </div>
      <section
        class="exp-keymap-conflicts"
        aria-label="Binding conflict diagnostics"
      >
        <h3 class="exp-overline">
          {(k().conflicts || []).length === 0
            ? "Conflict diagnostics"
            : `Conflict diagnostics · ${(k().conflicts || []).length}`}
        </h3>
        <Show
          when={(k().conflicts || []).length > 0}
          fallback={
            <p class="exp-field-hint">
              {`No binding conflicts in ${String(k().contextLabel || "").toLowerCase()}.`}
            </p>
          }
        >
          <For each={k().conflicts || []}>
            {(conflict, ci) => (
              <div
                class="exp-keymap-conflict"
                role="group"
                data-conflict-id={conflict.id}
                data-severity={conflict.severity}
                aria-label={conflict.message}
              >
                <p class="exp-keymap-conflict-message">{conflict.message}</p>
                <div class="exp-keymap-conflict-actions">
                  <For each={conflict.resolutions || []}>
                    {(resolution, ri) => (
                      <button
                        type="button"
                        class="exp-btn exp-btn-ghost exp-btn-sm"
                        data-focus-key={`keymap-resolve-${ci()}-${ri()}`}
                        onClick={() =>
                          actions.onKeymapAction?.(
                            "resolve-conflict",
                            { conflictId: conflict.id, resolutionId: resolution.id },
                            k()
                          )
                        }
                      >
                        {resolution.label}
                      </button>
                    )}
                  </For>
                </div>
              </div>
            )}
          </For>
        </Show>
      </section>
      <div class="exp-keymap-commands-region" id="keymap-commands-region">
        <Show
          when={(k().commands || []).length > 0}
          fallback={
            <p class="exp-keymap-empty">
              {k().commandsMessage || "No commands match."}
            </p>
          }
        >
          <p class="exp-field-hint exp-keymap-count">
            {(k().commands || []).length === 1
              ? "1 command"
              : `${(k().commands || []).length} commands`}
          </p>
          <ul
            class="exp-keymap-command-list"
            id="keymap-command-list"
            role="listbox"
            aria-label="Commands"
          >
            <For each={k().commands || []}>
              {(entry) => (
                <li
                  class="exp-keymap-command"
                  id={`keymap-option-${entry.index}`}
                  role="option"
                  aria-selected={String(Boolean(entry.active))}
                  data-command-id={entry.commandId}
                  aria-disabled={entry.enabled ? undefined : "true"}
                >
                  <div class="exp-keymap-command-info">
                    <span class="exp-keymap-command-title">{entry.title}</span>
                    <span class="exp-keymap-command-meta">{entry.meta}</span>
                    <Show when={entry.reason}>
                      <span class="exp-keymap-command-reason">
                        {entry.reason}
                      </span>
                    </Show>
                    <Show when={entry.warning}>
                      <span class="exp-keymap-command-warning">
                        {entry.warning}
                      </span>
                    </Show>
                  </div>
                  <div class="exp-keymap-command-actions">
                    <button
                      type="button"
                      class="exp-btn exp-btn-ghost exp-btn-sm"
                      id={`keymap-edit-${entry.safeId}`}
                      data-focus-key={`keymap-edit-${entry.safeId}`}
                      aria-label={`Edit shortcuts for ${entry.title}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        actions.onKeymapAction?.("edit-command", entry.commandId, k());
                      }}
                    >
                      Edit
                    </button>
                    <Show when={entry.showReset}>
                      <button
                        type="button"
                        class="exp-btn exp-btn-ghost exp-btn-sm"
                        data-focus-key={`keymap-reset-${entry.safeId}`}
                        aria-label={`Reset shortcuts for ${entry.title}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          actions.onKeymapAction?.("reset-command", entry.commandId, k());
                        }}
                      >
                        Reset
                      </button>
                    </Show>
                  </div>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
    </DialogShell>
  );
}

function BindingView(props) {
  const k = () => props.model() || {};
  const actions = props.actions || {};
  return (
    <DialogShell model={props.model} onCancel={props.onCancel}>
      <Show
        when={k().bindingAvailable}
        fallback={<p class="exp-field-hint">No command is selected.</p>}
      >
        <p class="exp-field-hint">
          {`${k().commandSection || "Command"} · ${k().commandId || ""}`}
        </p>
        <section class="exp-keymap-current">
          <h3 class="exp-overline">Current bindings</h3>
          <Show
            when={(k().bindings || []).length > 0}
            fallback={
              <p class="exp-field-hint">
                No shortcuts are bound to this command.
              </p>
            }
          >
            <ul class="exp-keymap-binding-list">
              <For each={k().bindings || []}>
                {(binding) => (
                  <li class="exp-keymap-binding-row">
                    <div class="exp-keymap-command-info">
                      <span class="exp-keymap-command-title">
                        {binding.text}
                      </span>
                      <Show when={binding.warning}>
                        <span class="exp-keymap-command-warning">
                          {binding.warning}
                        </span>
                      </Show>
                    </div>
                    <button
                      type="button"
                      class="exp-btn exp-btn-ghost exp-btn-sm"
                      data-focus-key={`keymap-binding-remove-${binding.index}`}
                      aria-label={`Remove ${binding.formatted} from ${k().commandTitle || k().commandId || ""}`}
                      onClick={() =>
                        actions.onKeymapAction?.(
                          "remove-binding",
                          binding.index,
                          k()
                        )
                      }
                    >
                      Remove
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </section>
        <div class="exp-keymap-binding-form">
          <div class="exp-field">
            <label class="exp-field-label" for="keymap-binding-chord">
              Shortcut chord
            </label>
            <input
              class="exp-input"
              id="keymap-binding-chord"
              type="text"
              maxlength="64"
              autocomplete="off"
              spellcheck="false"
              aria-describedby="keymap-binding-hint keymap-binding-error"
              data-focus-key="binding-chord"
              value={k().chord || ""}
              onInput={(event) =>
                actions.onKeymapInput?.(
                  "binding-chord",
                  event.currentTarget.value
                )
              }
            />
          </div>
          <div class="exp-field exp-keymap-scope-field">
            <label class="exp-field-label" for="keymap-binding-scope">
              Scope
            </label>
            <select
              class="exp-select"
              id="keymap-binding-scope"
              data-focus-key="binding-scope"
              value={k().scope || "global"}
              onChange={(event) =>
                actions.onKeymapInput?.(
                  "binding-scope",
                  event.currentTarget.value
                )
              }
            >
              <For each={k().scopeOptions || []}>
                {(scope) => (
                  <option
                    value={scope.value}
                    selected={scope.value === (k().scope || "global")}
                  >
                    {scope.label}
                  </option>
                )}
              </For>
            </select>
          </div>
        </div>
        <p class="exp-field-hint">
          Chords use US English key positions. Type Mod+Shift+G for modifier
          chords or g i for sequences (up to three keys). Shortcuts never fire in
          text inputs or during IME composition. Changes apply to this session
          until saved to this device.
        </p>
        <span class="exp-visually-hidden" id="keymap-binding-hint">
          Chords use US English key positions; up to three keys. Shortcuts never
          fire in text inputs or during IME composition.
        </span>
        <div
          class="exp-field-error"
          id="keymap-binding-error"
          role="alert"
          hidden={(k().errorList || []).length === 0}
        >
          <For each={k().errorList || []}>
            {(error, index) => (
              <>
                <p>{error.message}</p>
                <Show when={error.resolveLabel}>
                  <button
                    type="button"
                    class="exp-btn exp-btn-secondary exp-btn-sm"
                    data-focus-key="binding-conflict-resolve"
                    onClick={() =>
                      actions.onKeymapAction?.(
                        "resolve-existing",
                        index(),
                        k()
                      )
                    }
                  >
                    {error.resolveLabel}
                  </button>
                </Show>
              </>
            )}
          </For>
        </div>
        <div class="exp-form-actions exp-keymap-dialog-actions">
          <button
            type="button"
            class="exp-btn exp-btn-secondary exp-btn-sm"
            id="keymap-binding-back"
            data-focus-key="keymap-binding-back"
            onClick={props.onCancel}
          >
            Back
          </button>
          <Show when={k().showResetDefaults}>
            <button
              type="button"
              class="exp-btn exp-btn-secondary exp-btn-sm"
              id="keymap-binding-reset"
              data-focus-key="keymap-binding-reset"
              onClick={() =>
                actions.onKeymapAction?.(
                  "reset-binding-command",
                  k().commandId,
                  k()
                )
              }
            >
              Reset to defaults
            </button>
          </Show>
          <button
            type="button"
            class="exp-btn exp-btn-primary exp-btn-sm"
            id="keymap-binding-save"
            data-focus-key="keymap-binding-save"
            onClick={() => actions.onKeymapAction?.("submit-binding", null, k())}
          >
            Save binding
          </button>
        </div>
      </Show>
    </DialogShell>
  );
}

function ConfirmView(props) {
  const k = () => props.model() || {};
  const actions = props.actions || {};
  return (
    <DialogShell model={props.model} onCancel={props.onCancel}>
      <p class="exp-keymap-confirm-message">{k().message || ""}</p>
      <Show when={(k().detailLines || []).length > 0}>
        <ul class="exp-keymap-confirm-details">
          <For each={k().detailLines || []}>
            {(line) => <li>{line}</li>}
          </For>
        </ul>
      </Show>
      <div class="exp-form-actions exp-keymap-dialog-actions">
        <button
          type="button"
          class="exp-btn exp-btn-secondary exp-btn-sm"
          id="keymap-confirm-cancel"
          data-focus-key="keymap-confirm-cancel"
          onClick={props.onCancel}
        >
          {k().cancelLabel || "Cancel"}
        </button>
        <button
          type="button"
          class={
            "exp-btn " +
            (k().destructive ? "exp-btn-danger" : "exp-btn-primary") +
            " exp-btn-sm"
          }
          id="keymap-confirm-accept"
          data-focus-key="keymap-confirm-accept"
          onClick={() => actions.onKeymapAction?.("confirm-accept", null, k())}
        >
          {k().confirmLabel || "Confirm"}
        </button>
      </div>
    </DialogShell>
  );
}

function ImportView(props) {
  const k = () => props.model() || {};
  const actions = props.actions || {};
  return (
    <DialogShell model={props.model} onCancel={props.onCancel}>
      <Show
        when={k().importAvailable}
        fallback={<p class="exp-field-hint">No import is in progress.</p>}
      >
        <p class="exp-field-hint">
          Paste keymap JSON or choose a JSON file exported from this app. Schema,
          layout tag, conflicts and reserved chords are validated before you
          review the preview; nothing changes until Apply to session.
        </p>
        <div class="exp-field">
          <label class="exp-field-label" for="keymap-import-text">
            Keymap JSON
          </label>
          <textarea
            class="exp-textarea"
            id="keymap-import-text"
            rows="8"
            autocomplete="off"
            spellcheck="false"
            data-focus-key="keymap-import-text"
            value={k().importText || ""}
            onInput={(event) =>
              actions.onKeymapInput?.("import-text", event.currentTarget.value)
            }
          />
        </div>
        <div class="exp-field">
          <label class="exp-field-label" for="keymap-import-file">
            Or choose a JSON file
          </label>
          <input
            class="exp-input"
            id="keymap-import-file"
            type="file"
            accept=".json,application/json"
            data-focus-key="keymap-import-file"
            onChange={(event) =>
              actions.onKeymapFile?.(
                event.currentTarget.files && event.currentTarget.files[0]
                  ? event.currentTarget.files[0]
                  : null
              )
            }
          />
        </div>
        <div
          class="exp-field-error exp-keymap-import-errors"
          role="alert"
          hidden={(k().importErrors || []).length === 0}
        >
          <For each={k().importErrors || []}>
            {(error) => <p>{error.message}</p>}
          </For>
        </div>
        <div class="exp-form-actions exp-keymap-dialog-actions">
          <button
            type="button"
            class="exp-btn exp-btn-secondary exp-btn-sm"
            id="keymap-import-cancel"
            data-focus-key="keymap-import-cancel"
            onClick={props.onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            class="exp-btn exp-btn-primary exp-btn-sm"
            id="keymap-import-preview"
            data-focus-key="keymap-import-preview"
            onClick={() => actions.onKeymapAction?.("preview-import", null, k())}
          >
            Preview import
          </button>
        </div>
      </Show>
    </DialogShell>
  );
}

function ImportPreviewView(props) {
  const k = () => props.model() || {};
  const actions = props.actions || {};
  const summary = () => k().summary || {};
  return (
    <DialogShell model={props.model} onCancel={props.onCancel}>
      <p class="exp-field-hint">
        {`File: ${k().fileName || "keymap.json"} · Layout: ${summary().layoutTag || "unknown"}`}
      </p>
      <ul class="exp-keymap-preview-facts">
        <li>{`Custom bindings: ${summary().customCount || 0}`}</li>
        <li>{`Unmapped defaults: ${summary().unmappedCount || 0}`}</li>
        <li>
          {`Single-key navigation: ${summary().singleKeyNavigation === false ? "Off" : "On"}`}
        </li>
      </ul>
      <Show when={(summary().custom || []).length > 0}>
        <ul class="exp-keymap-preview-bindings">
          <For each={summary().custom || []}>
            {(item) => (
              <li>{`${item.formatted} → ${item.title} · ${item.scopeLabel}${item.functional === false ? " · non-functional" : ""}`}</li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={(k().warnings || []).length > 0}>
        <div class="exp-keymap-preview-warnings" role="status">
          <h3 class="exp-overline">Warnings</h3>
          <For each={k().warnings || []}>
            {(warning) => <p class="exp-field-hint">{warning.message}</p>}
          </For>
        </div>
      </Show>
      <p class="exp-field-hint">
        Applying replaces the live session map. It does not write to the vault;
        choose Save to this device afterwards to persist it.
      </p>
      <div class="exp-form-actions exp-keymap-dialog-actions">
        <button
          type="button"
          class="exp-btn exp-btn-secondary exp-btn-sm"
          id="keymap-preview-cancel"
          data-focus-key="keymap-preview-cancel"
          onClick={props.onCancel}
        >
          Cancel
        </button>
        <button
          type="button"
          class="exp-btn exp-btn-primary exp-btn-sm"
          id="keymap-import-apply"
          data-focus-key="keymap-import-apply"
          onClick={() => actions.onKeymapAction?.("apply-import", null, k())}
        >
          Apply to session
        </button>
      </div>
    </DialogShell>
  );
}

export function KeymapDialog(props) {
  const k = () => props.getModel() || {};
  const actions = props.actions || {};
  const cancel = () => actions.onKeymapAction?.("cancel", null, k());
  return (
    <Switch>
      <Match when={k().view === "binding"}>
        <BindingView model={k} actions={actions} onCancel={cancel} />
      </Match>
      <Match when={k().view === "confirm"}>
        <ConfirmView model={k} actions={actions} onCancel={cancel} />
      </Match>
      <Match when={k().view === "import"}>
        <ImportView model={k} actions={actions} onCancel={cancel} />
      </Match>
      <Match when={k().view === "import-preview"}>
        <ImportPreviewView model={k} actions={actions} onCancel={cancel} />
      </Match>
      <Match when={!k().view || k().view === "remap"}>
        <RemapView
          model={k}
          actions={actions}
          onCancel={cancel}
        />
      </Match>
    </Switch>
  );
}

export function KeymapHost(props) {
  return (
    <Show when={props.getKeymap()}>
      <KeymapDialog
        getModel={props.getKeymap}
        actions={props.actions || {}}
      />
    </Show>
  );
}
