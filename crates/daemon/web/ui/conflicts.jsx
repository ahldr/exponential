import { For, Show } from "solid-js";
import { Icon } from "./primitives.jsx";
import { EmptyState, ErrorState, LoadingState } from "./states.jsx";

function ConflictRow(props) {
  const item = () => props.item;
  const active = () => Boolean(props.active && props.active());
  const rowId = () => "conflict-row-" + props.index;
  return (
    <article
      class="exp-conflicts-row"
      id={rowId()}
      role="listitem"
      tabindex={active() ? "0" : "-1"}
      aria-current={active() ? "true" : "false"}
      data-conflict-key={item().key}
      data-kind={item().kind}
      data-scope={item().scope}
      data-active={active() ? "true" : "false"}
      aria-labelledby={rowId() + "-title"}
      onClick={() => props.actions.onConflictSelect?.(item().key)}
      onFocus={() => props.actions.onConflictSelect?.(item().key)}
    >
      <div class="exp-conflicts-row-top">
        <h3 class="exp-conflicts-row-kind" id={rowId() + "-title"}>
          {item().kindLabel}
        </h3>
        <span class="exp-conflicts-row-location exp-mono">
          {item().location}
        </span>
        <Show when={item().scope === "coordination"}>
          <span class="exp-badge exp-badge-waiting exp-conflicts-scope">
            Coordination
          </span>
        </Show>
      </div>
      <Show when={item().message}>
        <p class="exp-conflicts-row-message">{item().message}</p>
      </Show>
      <Show when={item().guidance}>
        <p class="exp-conflicts-row-guidance" aria-label="Read-only guidance">
          {item().guidance}
        </p>
      </Show>
      <div class="exp-conflicts-row-meta">
        <span class="exp-conflicts-row-bytes exp-mono">
          {item().byteRange}
        </span>
        <span class="exp-conflicts-row-scope">
          {item().scope === "coordination"
            ? "Coordination directory"
            : "Vault file"}
        </span>
      </div>
    </article>
  );
}

function StaleNotice(props) {
  const notice = () => props.notice || {};
  return (
    <div
      class="exp-banner exp-banner-stale"
      data-kind="stale"
      role="alert"
      tabindex="-1"
    >
      <Icon name="stale" size={16} className="exp-banner-icon" />
      <div class="exp-banner-content">
        <span class="exp-banner-title">{notice().title}</span>
        <span class="exp-banner-emphasis">{notice().body}</span>
      </div>
      <div class="exp-banner-actions">
        <button
          type="button"
          class="exp-btn exp-btn-secondary exp-btn-sm"
          onClick={() => props.actions.onConflictRefresh?.()}
        >
          <span class="exp-btn-label">Retry</span>
        </button>
      </div>
    </div>
  );
}

export function ConflictsView(props) {
  const model = () => props.getModel() || {};
  const status = () => model().status || { state: "idle", label: "Not loaded" };
  const report = () => model().report || null;
  const notice = () => model().notice || null;
  const errorState = () => model().errorState || null;
  const disconnectedState = () => model().disconnectedState || null;
  const errorCopy = () => model().errorCopy || null;
  const itemIndex = (item) => {
    const items = (report() && report().items) || [];
    return Math.max(0, items.indexOf(item)) + 1;
  };
  return (
    <section
      class="exp-conflicts"
      id="conflict-centre"
      aria-labelledby="conflict-centre-title"
      data-state={status().state}
      aria-busy={status().state === "loading" ? "true" : "false"}
    >
      <header class="exp-conflicts-header">
        <div class="exp-conflicts-title-row">
          <h1 class="exp-conflicts-title" id="conflict-centre-title">
            {model().title || "Conflicts & diagnostics"}
          </h1>
          <span class="exp-badge exp-badge-info exp-conflicts-readonly-badge">
            <Icon name="lock" size={12} />
            <span class="exp-badge-text">Read-only</span>
          </span>
          <span
            class="exp-conflicts-state"
            data-state={status().state}
            role="status"
          >
            {status().label}
          </span>
          <button
            type="button"
            class="exp-btn exp-btn-secondary exp-btn-sm exp-conflicts-refresh"
            aria-label="Refresh diagnostics"
            title={status().refreshReason}
            disabled={Boolean(status().refreshDisabled)}
            onClick={() => props.actions.onConflictRefresh?.()}
          >
            <Icon name="refresh" size={16} />
            <span class="exp-btn-label">Refresh</span>
          </button>
        </div>
        <p
          class="exp-conflicts-summary"
          role="status"
          aria-live="polite"
        >
          {model().summaryText || ""}
        </p>
        <p class="exp-conflicts-readonly">{model().readOnlyNote || ""}</p>
      </header>

      <div
        class="exp-conflicts-notices"
        hidden={!notice()}
      >
        <Show when={notice()}>
          <StaleNotice notice={notice()} actions={props.actions} />
        </Show>
      </div>

      <div class="exp-conflicts-body">
        <Show when={status().state === "idle" && !report()}>
          <EmptyState
            title="Diagnostics not loaded yet"
            body="Connect to the local service and refresh diagnostics to load read-only findings. No files were changed."
            actionLabel={status().connected ? "Refresh diagnostics" : null}
            actionVariant="secondary"
            onAction={() => props.actions.onConflictRefresh?.()}
          />
        </Show>
        <Show when={status().state === "loading" && !report()}>
          <LoadingState
            variant="list"
            rows={4}
            label="Loading diagnostics…"
          />
        </Show>
        <Show when={status().state === "error" && !report() && errorCopy()}>
          <ErrorState
            title={errorCopy().title}
            reason={errorCopy().reason}
            retryLabel="Retry"
            onRetry={() => props.actions.onConflictRefresh?.()}
            details={errorCopy().details}
          />
        </Show>
        <Show
          when={
            status().state === "disconnected" && !report() && disconnectedState()
          }
        >
          <ErrorState
            title="Diagnostics unavailable while disconnected"
            reason="Reconnect to the local service and reload to read diagnostics"
            retryLabel="Retry"
            onRetry={() => props.actions.onConflictRefresh?.()}
            details={disconnectedState().details}
          />
        </Show>
        <Show when={report() && report().count === 0}>
          <EmptyState
            title="No conflicts or diagnostics found"
            body={
              "No conflict markers, sync conflict copies, duplicate identities, schema findings, encoding findings or pending move journals were reported. " +
              (report().coordinationChecked
                ? "Coordination directory checked."
                : "Coordination directory was not checked (not configured), so pending move journals were not checked.") +
              " Nothing was changed."
            }
            actionLabel="Refresh diagnostics"
            actionVariant="secondary"
            onAction={() => props.actions.onConflictRefresh?.()}
          />
        </Show>
        <Show when={report() && report().count > 0}>
          <For each={report().categories || []}>
            {(category) => (
              <section
                class="exp-conflicts-group"
                data-category={category.id}
                aria-labelledby={"conflict-group-" + category.id}
              >
                <header class="exp-conflicts-group-header">
                  <h2
                    class="exp-conflicts-group-title"
                    id={"conflict-group-" + category.id}
                  >
                    <span>{category.label}</span>
                    <span
                      class="exp-count-badge exp-tabular"
                      aria-label={category.count + " " + category.label}
                    >
                      {String(category.count)}
                    </span>
                  </h2>
                  <p class="exp-conflicts-group-description">
                    {category.description}
                  </p>
                </header>
                <div
                  class="exp-conflicts-list"
                  role="list"
                  aria-label={category.label + " findings"}
                >
                  <For each={category.items || []}>
                    {(item) => (
                      <ConflictRow
                        item={item}
                        index={itemIndex(item)}
                        active={() => model().selectedKey === item.key}
                        actions={props.actions}
                      />
                    )}
                  </For>
                </div>
              </section>
            )}
          </For>
        </Show>
      </div>
    </section>
  );
}
