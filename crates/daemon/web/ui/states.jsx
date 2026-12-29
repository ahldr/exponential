import { For, Show } from "solid-js";
import { Icon } from "./primitives.jsx";

function StateButton(props) {
  return (
    <button
      type="button"
      class={"exp-btn exp-btn-" + (props.variant || "primary")}
      onClick={props.onClick}
    >
      <Show when={props.label}>
        <span class="exp-btn-label">{props.label}</span>
      </Show>
    </button>
  );
}

export function EmptyState(props) {
  const filtered = () => props.kind === "filtered";
  return (
    <div class="exp-state exp-empty-state" role="status">
      <span
        class="exp-state-tile"
        data-tone={filtered() ? "warning" : "accent"}
        aria-hidden="true"
      >
        <Icon name={filtered() ? "filter" : "plus"} size={20} />
      </span>
      <h2 class="exp-state-title">{props.title || (filtered() ? "No tasks match these filters" : "No tasks yet")}</h2>
      <p class="exp-state-body">
        {props.body ||
          (filtered()
            ? "Remove a filter or clear the search to see more work."
            : "Capture a task with c or create one here.")}
      </p>
      <Show when={props.actionLabel || props.secondaryLabel}>
        <div class="exp-state-actions">
          <Show when={props.actionLabel}>
            <StateButton
              label={props.actionLabel}
              variant={props.actionVariant || "primary"}
              onClick={props.onAction}
            />
          </Show>
          <Show when={props.secondaryLabel}>
            <StateButton
              label={props.secondaryLabel}
              variant="secondary"
              onClick={props.onSecondary}
            />
          </Show>
        </div>
      </Show>
    </div>
  );
}

export function LoadingState(props) {
  const variant = () => props.variant || "list";
  return (
    <div class="exp-state exp-loading-state" role="status" aria-live="polite">
      <div class="exp-skeleton-list" aria-hidden="true">
        <Show when={variant() === "detail" || variant() === "peek"}>
          <div class="exp-skeleton exp-skeleton-title" />
          <For each={[0, 1, 2, 3]}>{() => <div class="exp-skeleton exp-skeleton-line" />}</For>
        </Show>
        <Show when={variant() === "board"}>
          <For each={Array.from({ length: Math.max(1, Number(props.columns) || 2) })}>
            {() => <div class="exp-skeleton exp-skeleton-card" />}
          </For>
        </Show>
        <Show when={variant() !== "detail" && variant() !== "peek" && variant() !== "board"}>
          <div class="exp-skeleton exp-skeleton-heading" />
          <For each={Array.from({ length: Math.max(1, Number(props.rows) || 3) })}>
            {() => <div class="exp-skeleton exp-skeleton-row" />}
          </For>
        </Show>
      </div>
      <span class="exp-loading-label">
        <span class="exp-spinner" aria-hidden="true" />
        <span>{props.label || "Loading vault…"}</span>
      </span>
    </div>
  );
}

export function ErrorState(props) {
  const reason = () =>
    props.reason ? String(props.reason).replace(/\.+$/, "") + ". " : "";
  return (
    <div class="exp-state exp-error-state" role="alert">
      <span class="exp-state-tile" data-tone="danger" aria-hidden="true">
        <Icon name="alert-circle" size={20} />
      </span>
      <h2 class="exp-state-title">{props.title || "Could not load this view"}</h2>
      <p class="exp-state-body">{reason() + "The vault files were not changed."}</p>
      <div class="exp-state-actions">
        <StateButton
          label={props.retryLabel || "Retry"}
          variant="primary"
          onClick={props.onRetry}
        />
      </div>
      <Show when={props.details}>
        <details class="exp-state-details">
          <summary>Details</summary>
          <pre>
            <code>{String(props.details)}</code>
          </pre>
        </details>
      </Show>
    </div>
  );
}
