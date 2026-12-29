import { For, Show, createEffect } from "solid-js";
import { EmptyState, ErrorState, LoadingState } from "./states.jsx";

function SearchHitBody(props) {
  const hit = () => props.hit || {};
  return (
    <>
      <span class="exp-search-hit-meta">
        <span class="exp-search-kind">{hit().keyword || "note"}</span>
        <Show when={hit().key}>
          <span class="exp-search-key exp-mono">{hit().key}</span>
        </Show>
        <Show when={hit().id}>
          <span class="exp-search-id exp-mono">{String(hit().id).slice(0, 12)}</span>
        </Show>
        <Show when={hit().exact}>
          <span class="exp-search-exact">{hit().exact === "id" ? "Exact ID" : "Exact key"}</span>
        </Show>
        <Show when={hit().ambiguous}>
          <span class="exp-search-ambiguous">Ambiguous match; select none</span>
        </Show>
        <Show when={hit().archived}>
          <span class="exp-search-archived">Archived</span>
        </Show>
      </span>
      <span class="exp-search-title">{hit().title}</span>
      <span class="exp-search-snippet">
        <span class="exp-search-field">{hit().firstField}</span>
        <For each={Array.isArray(hit().firstSegments) ? hit().firstSegments : []}>
          {(segment) =>
            segment.highlight ? (
              <mark class="exp-search-mark">{segment.text}</mark>
            ) : (
              <span>{segment.text}</span>
            )
          }
        </For>
      </span>
      <span class="exp-search-location exp-mono">{`${hit().path}:${hit().line}`}</span>
    </>
  );
}

export function SearchView(props) {
  const model = () => props.getModel() || {};
  let input = null;
  let scope = null;
  let composing = false;

  createEffect(() => {
    const query = String(model().query || "");
    if (input && input.value !== query) input.value = query;
  });

  createEffect(() => {
    const selected = String(model().scope || "vault");
    if (scope && scope.value !== selected) scope.value = selected;
  });

  const onInput = (event) => {
    if (event && (event.isComposing || composing)) return;
    props.actions.onSearchInput?.(event.currentTarget.value);
  };

  return (
    <div class="exp-search-page">
      <form
        class="exp-search-form"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          props.actions.onSearchSubmit?.(input ? input.value : "", scope ? scope.value : "vault");
        }}
      >
        <label class="exp-field-label" for="search-input">Search vault</label>
        <input
          ref={(node) => (input = node)}
          class="exp-input exp-search-input"
          type="search"
          id="search-input"
          placeholder="Search title, body, tags or exact ID / EXP_KEY…"
          autocomplete="off"
          maxlength="512"
          onInput={onInput}
          onCompositionStart={() => {
            composing = true;
          }}
          onCompositionEnd={(event) => {
            composing = false;
            props.actions.onSearchInput?.(event.currentTarget.value);
          }}
        />
        <label class="exp-field-label" for="search-scope">Scope</label>
        <select
          ref={(node) => (scope = node)}
          class="exp-input exp-search-scope"
          id="search-scope"
          onChange={(event) =>
            props.actions.onSearchScope?.(event.currentTarget.value, input ? input.value : "")
          }
        >
          <For each={Array.isArray(model().scopes) ? model().scopes : []}>
            {(option) => <option value={option.value}>{option.label}</option>}
          </For>
        </select>
        <button class="exp-btn exp-btn-primary exp-btn-sm" type="submit">Search</button>
      </form>
      <Show when={model().error}>
        <ErrorState
          title="Search failed"
          reason={model().error}
          retryLabel="Retry"
          onRetry={() => props.actions.onSearchRetry?.()}
        />
      </Show>
      <Show when={!String(model().query || "").trim() && !model().loading && !model().error}>
        <Show
          when={(model().recents || []).length > 0}
          fallback={
            <EmptyState
              title="Search the vault"
              body="Type a title, phrase, task ID or EXP_KEY. Results are read from the service and rendered as text; search never changes vault files."
              actionLabel={null}
            />
          }
        >
          <section class="exp-detail-section">
            <h2 class="exp-detail-section-heading">Recent searches</h2>
            <div class="exp-recent-searches">
              <For each={model().recents || []}>
                {(term) => (
                  <button
                    type="button"
                    class="exp-btn exp-btn-ghost exp-btn-sm"
                    onClick={() => props.actions.onSearchRecent?.(term)}
                  >
                    {term}
                  </button>
                )}
              </For>
            </div>
          </section>
        </Show>
      </Show>
      <Show when={model().loading && (model().hits || []).length === 0}>
        <LoadingState variant="list" label="Searching vault…" />
      </Show>
      <Show
        when={
          !model().loading &&
          String(model().query || "").trim() &&
          (model().hits || []).length === 0 &&
          !model().error
        }
      >
        <EmptyState
          kind="filtered"
          title={`No matches for “${String(model().query || "").trim()}”`}
          body="Check spelling or broaden the scope. Invalid or oversized queries return a diagnostic without widening the search."
          actionLabel="Clear search"
          onAction={() => props.actions.onSearchClear?.()}
        />
      </Show>
      <Show when={String(model().query || "").trim() && (model().hits || []).length > 0}>
        <p class="exp-search-summary">
          {`${(model().hits || []).length} shown of ${model().total}` +
            (model().truncated ? " (capped at 500)" : "") +
            (model().hasMore ? " · more available" : "")}
        </p>
        <div class="exp-search-results" role="list" aria-label="Search results">
          <For each={model().hits || []}>
            {(hit) => (
              <div class="exp-search-hit" role="listitem">
                <Show
                  when={hit.id && !hit.ambiguous}
                  fallback={<SearchHitBody hit={hit} />}
                >
                  <button
                    type="button"
                    class="exp-search-hit-open"
                    data-hit-id={hit.id}
                    aria-label={`Open ${hit.title}`}
                    onClick={() => props.actions.onSearchOpenHit?.(hit.id)}
                  >
                    <SearchHitBody hit={hit} />
                  </button>
                </Show>
              </div>
            )}
          </For>
        </div>
        <Show when={model().hasMore && model().nextCursor}>
          <button
            type="button"
            class="exp-btn exp-btn-secondary exp-btn-sm exp-more-button"
            onClick={() => props.actions.onSearchMore?.()}
          >
            More results
          </button>
        </Show>
      </Show>
    </div>
  );
}
