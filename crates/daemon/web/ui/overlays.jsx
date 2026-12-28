import { For, Show } from "solid-js";

export function Palette(props) {
  const m = () => props.getPalette() || {};
  return (
    <div
      id="palette-layer"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      hidden={!m().open}
    >
      <label for="palette-input">Commands</label>
      <input
        id="palette-input"
        type="text"
        role="combobox"
        aria-expanded={m().open ? "true" : "false"}
        aria-controls="palette-listbox"
        aria-autocomplete="list"
        aria-activedescendant={m().activeId || ""}
        autocomplete="off"
        maxlength="120"
        value={m().displayQuery || ""}
        onInput={(event) =>
          props.actions.onPaletteInput?.(event.currentTarget.value)
        }
      />
      <ul
        id="palette-listbox"
        role="listbox"
        aria-label="Commands"
      >
        <For each={m().sections || []}>
          {(section) => (
            <>
              <li class="palette-section-label" role="presentation">
                {section.label}
              </li>
              <For each={section.items || []}>
                {(item) => (
                  <li
                    id={item.id}
                    class={"palette-item" + (item.enabled ? "" : " disabled")}
                    role="option"
                    aria-selected={String(m().activeId === item.id)}
                    aria-disabled={String(!item.enabled)}
                    onClick={
                      item.commandId
                        ? () => props.actions.onPaletteItemClick?.(item.id)
                        : undefined
                    }
                  >
                    <span class="palette-item-title">{item.title}</span>
                    <Show when={item.keys}>
                      <span class="palette-item-keys">{item.keys}</span>
                    </Show>
                    <Show when={!item.enabled && item.reason}>
                      <span class="palette-item-reason">{item.reason}</span>
                    </Show>
                  </li>
                )}
              </For>
              <Show when={section.moreCount > 0}>
                <li class="palette-more" role="presentation">
                  {`+${section.moreCount} more`}
                </li>
              </Show>
            </>
          )}
        </For>
        <Show when={m().noMatches}>
          <li class="palette-empty">
            {m().message || "No commands match."}
          </li>
        </Show>
      </ul>
      <div
        id="palette-footer"
        tabindex="0"
        role="group"
        aria-label="Palette footer hints"
      >
        ↑↓ Navigate · ↵ Run · Tab Complete · Esc Close{" "}
        <button
          id="palette-close"
          type="button"
          onClick={() => props.actions.onPaletteClose?.()}
        >
          Close
        </button>
      </div>
      <p id="palette-status" role="status">
        {m().status || ""}
      </p>
    </div>
  );
}

export function Help(props) {
  const m = () => props.getHelp() || {};
  return (
    <div
      id="help-layer"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard help"
      hidden={!m().open}
    >
      <label for="help-search">Search shortcuts</label>
      <input
        id="help-search"
        type="search"
        autocomplete="off"
        maxlength="120"
        value={m().query || ""}
        onInput={(event) =>
          props.actions.onHelpInput?.(event.currentTarget.value)
        }
      />
      <div id="help-content">
        <Show when={m().open}>
          <p class="help-remap">{m().remapText}</p>
          <button
            type="button"
            class="exp-btn exp-btn-secondary exp-btn-sm help-remap-open"
            id="help-remap-open"
            data-focus-key="help-remap-open"
            onClick={() => props.actions.onHelpRemap?.()}
          >
            Remap shortcuts…
          </button>
          <Show when={(m().groups || []).length === 0}>
            <p class="help-empty">No shortcuts match.</p>
          </Show>
          <For each={m().groups || []}>
            {(group) => (
              <>
                <h3 class="help-heading">{group.title}</h3>
                <ul class="help-list">
                  <For each={group.entries || []}>
                    {(entry) => (
                      <li
                        class={entry.enabled ? "help-entry" : "help-entry disabled"}
                      >
                        {`${entry.title} — ${entry.keysLabel}${entry.reason ? ` — ${entry.reason}` : ""}${(entry.warnings || []).map((warning) => ` ${warning.message}`).join("")}`}
                      </li>
                    )}
                  </For>
                </ul>
              </>
            )}
          </For>
          <Show when={(m().contextNotes || []).length > 0}>
            <h3 class="help-heading">Context differences</h3>
            <ul class="help-list">
              <For each={m().contextNotes || []}>
                {(note) => <li>{`${note.key}: ${note.note}`}</li>}
              </For>
            </ul>
          </Show>
          <Show when={(m().fixedKeys || []).length > 0}>
            <h3 class="help-heading">Fixed keys</h3>
            <ul class="help-list">
              <For each={m().fixedKeys || []}>
                {(entry) => <li>{`${entry.keys}: ${entry.action}`}</li>}
              </For>
            </ul>
          </Show>
          <Show when={(m().layerKeys || []).length > 0}>
            <h3 class="help-heading">Overlay keys</h3>
            <ul class="help-list">
              <For each={m().layerKeys || []}>
                {(entry) => (
                  <li>{`${entry.section} ${entry.keys}: ${entry.action}`}</li>
                )}
              </For>
            </ul>
          </Show>
          <Show when={(m().browserConflicts || []).length > 0}>
            <h3 class="help-heading">Browser-reserved conflicts</h3>
            <ul class="help-list">
              <For each={m().browserConflicts || []}>
                {(entry) => (
                  <li>{`${entry.chord} — ${entry.reason} ${entry.fallback}`}</li>
                )}
              </For>
            </ul>
          </Show>
          <Show when={(m().browserFallbacks || []).length > 0}>
            <h3 class="help-heading">Browser fallbacks</h3>
            <ul class="help-list">
              <For each={m().browserFallbacks || []}>
                {(entry) => <li>{`${entry.chord} — ${entry.note}`}</li>}
              </For>
            </ul>
          </Show>
        </Show>
      </div>
      <button
        id="help-close"
        type="button"
        onClick={() => props.actions.onHelpClose?.()}
      >
        Close
      </button>
    </div>
  );
}
