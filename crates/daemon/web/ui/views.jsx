import { For } from "solid-js";
import { Icon } from "./primitives.jsx";
import { ErrorState } from "./states.jsx";

function ViewsGroup(props) {
  const group = () => props.group || {};
  return (
    <section class="exp-group">
      <div class="exp-group-header">
        <button
          type="button"
          class="exp-group-header-title"
          aria-expanded="true"
        >
          <Icon name="chevron-down" size={12} />
          <span class="exp-group-header-label">{group().heading}</span>
          <span class="exp-group-header-count">
            {String((group().entries || []).length)}
          </span>
        </button>
        <div class="exp-group-actions" />
      </div>
      <div class="exp-group-list" role="list">
        <For each={group().entries || []}>
          {(entry) => (
            <div class="exp-view-row" role="listitem">
              <button
                type="button"
                class="exp-btn exp-btn-ghost exp-view-open"
                onClick={() =>
                  props.actions.onOpenView?.(entry.href)
                }
              >
                {entry.label}
              </button>
              <span class="exp-view-badge">{entry.badge}</span>
              <span class="exp-view-query-text">{entry.query}</span>
              {entry.removable ? (
                <button
                  type="button"
                  class="exp-btn exp-btn-ghost exp-btn-sm"
                  aria-label={`Remove device-local view ${entry.label}`}
                  onClick={() =>
                    props.actions.onRemoveSavedView?.(entry.id)
                  }
                >
                  Remove
                </button>
              ) : null}
            </div>
          )}
        </For>
      </div>
    </section>
  );
}

export function ViewsView(props) {
  const model = () => props.getModel() || {};
  return (
    <div class="exp-views-list">
      <For each={model().groups || []}>
        {(group) => <ViewsGroup group={group} actions={props.actions} />}
      </For>
    </div>
  );
}

export function SavedViewNotFound(props) {
  return (
    <ErrorState
      title="View not found"
      reason={props.reason || ""}
      retryLabel="Open Views"
      onRetry={() => props.actions.onOpenView?.("/views")}
    />
  );
}
