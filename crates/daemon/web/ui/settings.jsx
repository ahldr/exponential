import { For, Show } from "solid-js";
import { Icon } from "./primitives.jsx";

function DiagnosticsNotice(props) {
  return (
    <div
      class="exp-banner exp-banner-warning"
      data-kind="warning"
      role="status"
    >
      <Icon name="stale" size={16} className="exp-banner-icon" />
      <div class="exp-banner-content">
        <span class="exp-banner-title">Diagnostics unavailable</span>
        <span class="exp-banner-emphasis">{props.error}</span>
      </div>
    </div>
  );
}

export function SettingsView(props) {
  const model = () => props.getModel() || {};
  const preferences = () => model().preferences || {};
  const keymap = () => model().keymap || {};
  const diagnostics = () => model().diagnostics || {};
  return (
    <div class="exp-settings">
      <section class="exp-detail-section">
        <h2 class="exp-detail-section-heading">Workspace</h2>
        <div class="exp-property-list">
          <For each={model().workspaceRows || []}>
            {(row) => (
              <div class="exp-property-row">
                <span class="exp-property-label">{row.label}</span>
                <span class="exp-property-value">{row.value}</span>
              </div>
            )}
          </For>
        </div>
      </section>

      <section class="exp-detail-section">
        <h2 class="exp-detail-section-heading">Device preferences</h2>
        <div class="exp-settings-actions">
          <button
            type="button"
            class="exp-btn exp-btn-secondary exp-btn-sm"
            onClick={() =>
              props.actions.onPreferenceToggle?.(
                "theme",
                preferences().theme === "light" ? "dark" : "light"
              )
            }
          >
            {`Theme: ${preferences().theme === "light" ? "Light" : "Dark"} (toggle)`}
          </button>
          <button
            type="button"
            class="exp-btn exp-btn-secondary exp-btn-sm"
            onClick={() =>
              props.actions.onPreferenceToggle?.(
                "density",
                preferences().density === "dense" ? "comfortable" : "dense"
              )
            }
          >
            {`Density: ${preferences().density === "dense" ? "Dense" : "Comfortable"} (toggle)`}
          </button>
        </div>
        <p class="exp-field-hint">
          Preferences are device-local and keyed by the vault identity. They are
          never written to Org files.
        </p>
      </section>

      <section class="exp-detail-section">
        <h2 class="exp-detail-section-heading">Keyboard shortcuts</h2>
        <div class="exp-settings-actions">
          <button
            type="button"
            class="exp-btn exp-btn-secondary exp-btn-sm"
            id="settings-keymap-open"
            data-focus-key="settings-keymap-open"
            onClick={() => props.actions.onSettingsKeymapOpen?.()}
          >
            Edit keyboard shortcuts…
          </button>
        </div>
        <p class="exp-field-hint">
          {keymap().persisted
            ? "A shortcut map is saved on this device for this vault. Session changes apply immediately; Save to this device persists them. Remaps are device-local and are never written to Org."
            : "No shortcut map is saved on this device yet. Session :map/:unmap changes and editor edits apply immediately; save them from the shortcut editor to keep them across reloads. Remaps are device-local and never write to Org."}
        </p>
      </section>

      <section class="exp-detail-section">
        <h2 class="exp-detail-section-heading">Diagnostics</h2>
        <Show when={diagnostics().error}>
          <DiagnosticsNotice error={diagnostics().error} />
        </Show>
        <Show when={diagnostics().emptyText}>
          <p class="exp-field-hint">{diagnostics().emptyText}</p>
        </Show>
        <Show when={diagnostics().summary}>
          <p class="exp-field-hint">{diagnostics().summaryText}</p>
          <Show when={(diagnostics().lines || []).length > 0}>
            <div class="exp-diagnostics-list">
              <For each={diagnostics().lines || []}>
                {(entry) => (
                  <div class="exp-diagnostic-row">
                    <span class="exp-diagnostic-kind">{entry.kind}</span>
                    <span class="exp-diagnostic-location">
                      {entry.location}
                    </span>
                    <span class="exp-diagnostic-message">
                      {entry.message}
                    </span>
                    <Show when={entry.guidance}>
                      <span class="exp-diagnostic-guidance">
                        {entry.guidance}
                      </span>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </section>
    </div>
  );
}
