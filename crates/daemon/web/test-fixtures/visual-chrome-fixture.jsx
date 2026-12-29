import { For, Show } from "solid-js";
import { render } from "solid-js/web";
import { Icon, Kbd } from "../ui/primitives.jsx";
import { EmptyState } from "../ui/states.jsx";

const TAB_LABELS = ["All tasks", "My work", "Board"];
const PALETTE_HINTS = [
  ["↑↓", "Navigate"],
  ["↵", "Run"],
  ["Tab", "Complete"],
  ["Esc", "Close"],
];

function FixtureButton(props) {
  const variant = props.variant || "ghost";
  const size = props.size || "md";
  return (
    <button
      type="button"
      class={"exp-btn exp-btn-" + variant + (size === "sm" ? " exp-btn-sm" : "")}
    >
      <Show when={props.label}>
        <span class="exp-btn-label">{props.label}</span>
      </Show>
    </button>
  );
}

function FixtureTabs() {
  return (
    <For each={TAB_LABELS}>
      {(label, index) => (
        <button
          type="button"
          class="tab exp-tab"
          role="tab"
          aria-selected={index() === 0 ? "true" : "false"}
          tabindex={index() === 0 ? "0" : "-1"}
        >
          {label}
        </button>
      )}
    </For>
  );
}

function FixtureFilterBar() {
  return (
    <>
      <div class="exp-filter-chip">
        <span class="exp-filter-chip-segment exp-filter-chip-property">Status</span>
        <span class="exp-filter-chip-segment">is any of</span>
        <span class="exp-filter-chip-segment exp-filter-chip-value">ACTIVE</span>
        <button
          type="button"
          class="exp-filter-chip-remove"
          aria-label="Remove Status filter"
        >
          ×
        </button>
      </div>
      <FixtureButton label="+ Filter" size="sm" variant="ghost" />
      <span class="exp-peek-header-spacer" />
      <FixtureButton label="Clear" size="sm" variant="ghost" />
    </>
  );
}

function FixtureQueryFilterBar() {
  return (
    <>
      <span class="exp-filter-query">View query: kind:task archived:false</span>
      <div class="exp-filter-chip">
        <span class="exp-filter-chip-segment exp-filter-chip-property">Temporary filter</span>
        <span class="exp-filter-chip-segment exp-filter-chip-value">status:REVIEW</span>
      </div>
    </>
  );
}

function FixtureBanner(props) {
  const kind = () => props.kind || "info";
  const alert = () => kind() === "stale" || kind() === "danger";
  const iconName = () =>
    kind() === "stale" || kind() === "warning"
      ? "stale"
      : kind() === "danger"
        ? "alert-circle"
        : kind() === "success"
          ? "check"
          : "info";
  return (
    <div
      class={"exp-banner exp-banner-" + kind()}
      data-kind={kind()}
      role={alert() ? "alert" : "status"}
      tabindex={alert() ? "-1" : undefined}
    >
      <Icon name={iconName()} size={16} className="exp-banner-icon" />
      <div class="exp-banner-content">
        <Show when={props.title}>
          <span class="exp-banner-title">{props.title}</span>
        </Show>
        <Show when={props.body}>
          <span class={props.title ? "exp-banner-emphasis" : undefined}>{props.body}</span>
        </Show>
      </div>
      <Show when={props.actionLabel}>
        <div class="exp-banner-actions">
          <FixtureButton label={props.actionLabel} size="sm" variant="secondary" />
        </div>
      </Show>
    </div>
  );
}

function FixtureToast(props) {
  const kind = () => props.kind || "info";
  const iconName = () =>
    kind() === "success" ? "check" : kind() === "danger" ? "alert-circle" : "info";
  return (
    <div
      class={"exp-toast exp-toast-" + kind()}
      data-kind={kind()}
      data-toast-id={props.id}
      role={kind() === "danger" ? "alert" : "status"}
      aria-live={kind() === "danger" ? "assertive" : "polite"}
      aria-atomic="true"
    >
      <span class="exp-toast-icon" aria-hidden="true">
        <Icon name={iconName()} size={16} />
      </span>
      <div class="exp-toast-content">
        <div class="exp-toast-title">{props.title || ""}</div>
        <Show when={props.body}>
          <div class="exp-toast-body">{props.body}</div>
        </Show>
      </div>
      <Show
        when={props.actionLabel}
        fallback={<span aria-hidden="true" />}
      >
        <button type="button" class="exp-toast-action">
          {props.actionLabel}
        </button>
      </Show>
      <button
        type="button"
        class="exp-icon-btn exp-icon-btn-24 exp-toast-close"
        aria-label="Dismiss notification"
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

function FixturePalette(props) {
  const id = () => props.id || "palette";
  const sections = () => (Array.isArray(props.sections) ? props.sections : []);
  return (
    <div class="exp-palette-layer">
      <div class="exp-scrim" aria-hidden="true" />
      <div
        class="exp-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
      >
        <div class="exp-palette-input-row">
          <Icon name={props.prefix === ":" ? "command" : "search"} size={16} />
          <Show when={props.prefix}>
            <span class="exp-palette-prefix exp-mono">{props.prefix}</span>
          </Show>
          <input
            type="text"
            class="exp-palette-input"
            id={id() + "-input"}
            role="combobox"
            aria-expanded="true"
            aria-controls={id() + "-list"}
            aria-autocomplete="list"
            aria-label="Command palette query"
            placeholder={props.placeholder || "Type a command or search…"}
            value={String(props.query || "")}
          />
          <Kbd label="Esc" ariaHidden />
        </div>
        <div
          id={id() + "-list"}
          class="exp-palette-results"
          role="listbox"
          aria-label="Commands"
        >
          <For each={sections()}>
            {(section) => {
              const items = () => (Array.isArray(section.items) ? section.items : []);
              return (
                <Show when={items().length > 0}>
                  <div class="exp-overline exp-palette-section-label">
                    {section.label || ""}
                  </div>
                  <For each={items()}>
                    {(item) => {
                      const active = () => item.id === props.activeId;
                      return (
                        <div
                          id={item.id}
                          class={"exp-palette-item" + (active() ? " is-active" : "")}
                          role="option"
                          aria-selected={String(active())}
                          data-active={active() ? "true" : undefined}
                          aria-disabled={item.disabled ? "true" : undefined}
                        >
                          <Icon name={item.icon || "command"} size={16} />
                          <span class="exp-palette-item-title">{item.title || ""}</span>
                          <Show when={item.disabled && item.reason}>
                            <span class="exp-palette-item-reason">{item.reason}</span>
                          </Show>
                          <Show when={Array.isArray(item.keys) && item.keys.length > 0}>
                            <span class="exp-palette-item-keys">
                              <For each={item.keys}>
                                {(key) => <Kbd label={key} ariaHidden />}
                              </For>
                            </span>
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </Show>
              );
            }}
          </For>
        </div>
        <footer class="exp-palette-footer">
          <For each={PALETTE_HINTS}>
            {([keyLabel, text]) => (
              <span class="exp-palette-footer-hint">
                <Kbd label={keyLabel} ariaHidden />
                <span>{text}</span>
              </span>
            )}
          </For>
        </footer>
      </div>
    </div>
  );
}

export function renderFixtureTabs(host) {
  return render(() => <FixtureTabs />, host);
}

export function renderFixtureFilterBar(host, options = {}) {
  if (options.query) {
    return render(() => <FixtureQueryFilterBar />, host);
  }
  return render(() => <FixtureFilterBar />, host);
}

export function renderFixturePalette(host, options = {}) {
  return render(() => <FixturePalette {...options} />, host);
}

export function renderFixtureBanner(host, options = {}) {
  return render(() => <FixtureBanner {...options} />, host);
}

export function renderFixtureToast(host, options = {}) {
  return render(() => <FixtureToast {...options} />, host);
}

export function renderFixtureEmptyState(host, options = {}) {
  return render(
    () => (
      <EmptyState
        kind={options.kind}
        title={options.title}
        body={options.body}
        actionLabel={options.actionLabel}
        actionVariant={options.actionVariant}
        secondaryLabel={options.secondaryLabel}
      />
    ),
    host
  );
}
