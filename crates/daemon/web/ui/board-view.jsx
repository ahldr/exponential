import { For, Show, createEffect, createMemo, onCleanup } from "solid-js";
import Signals from "../signals.js";
import { Icon, PriorityGlyph, StatusGlyph, TagPill } from "./primitives.jsx";
import { InlineTitleEditor } from "./inline-title.jsx";
import { EmptyState, ErrorState, LoadingState } from "./states.jsx";
import { rowTitle, taskLabel } from "./row-label.js";

const { normalizePriority, normalizeState } = Signals;

function BoardCardBody(props) {
  const row = () => props.row();
  const priority = () => normalizePriority(row().priority);
  const keyLabel = () =>
    row().key || (row().id ? String(row().id).slice(0, 8) : "");
  const tags = () => (Array.isArray(row().tags) ? row().tags.slice(0, 2) : []);
  const extraTags = () =>
    Array.isArray(row().tags) ? Math.max(0, row().tags.length - 2) : 0;
  const progress = () => row().subtaskProgress;
  const hasProgress = () =>
    Boolean(progress() && Number(progress().total) > 0);
  return (
    <>
      <span class="exp-card-meta">
        <Show when={priority().level !== "none"}>
          <PriorityGlyph priority={row().priority} size={14} />
        </Show>
        <Show when={keyLabel()}>
          <span class="exp-card-key">{keyLabel()}</span>
        </Show>
        <Show when={row().blocked}>
          <span class="exp-row-blocked">
            <Icon name="flag" size={12} />
            <span>Blocked</span>
          </span>
        </Show>
        <Show when={hasProgress()}>
          <span class="exp-card-progress exp-tabular">
            {progress().completed + "/" + progress().total}
          </span>
        </Show>
      </span>
      <span
        class="exp-card-title"
        title={rowTitle(row())}
        hidden={Boolean(row().editing)}
      >
        {rowTitle(row())}
      </span>
      <Show when={row().editing}>
        <InlineTitleEditor
          getModel={() => props.getInlineTitle?.() || {}}
          getInert={props.getInert}
          onReload={() => props.actions.onTitleReload?.()}
          onCopyMine={() => props.actions.onTitleCopyMine?.()}
        />
      </Show>
      <Show when={tags().length > 0}>
        <span class="exp-card-labels">
          <For each={tags()}>
            {(tag) => (
              <TagPill
                tag={tag}
                inherited={Boolean(
                  row().inheritedTags && row().inheritedTags.includes(tag)
                )}
              />
            )}
          </For>
          <Show when={extraTags() > 0}>
            <span class="exp-label-more">{"+" + extraTags()}</span>
          </Show>
        </span>
      </Show>
      <span class="exp-card-footer">
        <Show when={row().showState}>
          <span class="exp-card-state">
            <StatusGlyph
              state={{
                keyword: row().keyword,
                isTerminal: row().isTerminal,
              }}
              size={14}
            />
            <span>
              {normalizeState({
                keyword: row().keyword,
                isTerminal: row().isTerminal,
              }).visible}
            </span>
          </span>
        </Show>
        <Show when={row().deadline}>
          <span class="exp-card-date">
            <Icon name="calendar" size={12} />
            <span>{row().deadline}</span>
          </span>
        </Show>
        <Show when={row().effort}>
          <span class="exp-card-effort">{row().effort}</span>
        </Show>
        <Show when={row().energy}>
          <span class="exp-card-energy">{row().energy}</span>
        </Show>
      </span>
    </>
  );
}

function BoardCard(props) {
  const row = () => props.row();
  let wrapperEl = null;
  let cardEl = null;
  let registeredKey = null;

  const registerCard = (node) => {
    const previousEl = cardEl;
    cardEl = node;
    const nextKey = node ? row().nodeKey : null;
    if (registeredKey && registeredKey !== nextKey) {
      props.onCardElement?.(registeredKey, null, previousEl);
    }
    registeredKey = nextKey;
    props.onCardElement?.(registeredKey, node, previousEl);
  };

  createEffect(() => {
    const key = row().nodeKey;
    if (!cardEl) return;
    if (registeredKey !== key) {
      const previous = registeredKey;
      const previousEl = cardEl;
      registeredKey = key;
      if (previous) props.onCardElement?.(previous, null, previousEl);
      props.onCardElement?.(key, cardEl, previousEl);
    }
  });

  onCleanup(() => {
    if (registeredKey) props.onCardElement?.(registeredKey, null, cardEl);
    cardEl = null;
  });

  const onPointerDown = (event) => {
    props.actions.onBoardCardDragStart?.(row().nodeKey, event, {
      visual: wrapperEl || cardEl,
      handle: event.currentTarget,
    });
  };

  const onOpen = (event) => {
    props.actions.onRowOpen?.(row().nodeKey, event);
  };

  const onToggleSelect = (event) => {
    if (event && typeof event.stopPropagation === "function") {
      event.stopPropagation();
    }
    props.actions.onRowToggleSelect?.(row().nodeKey, event);
  };

  const onPeek = (event) => {
    if (event && typeof event.stopPropagation === "function") {
      event.stopPropagation();
    }
    props.actions.onRowPeek?.(row().nodeKey, event);
  };

  const cardClass = () =>
    "exp-card exp-board-card" +
    (row().editing ? " exp-board-card-inline-editor" : "") +
    (row().dragging ? " is-dragging" : "");


  return (
    <div
      ref={(node) => {
        wrapperEl = node;
      }}
      class={"exp-card-wrap" + (row().dragging ? " is-dragging" : "")}
      role="listitem"
      data-id={
        row().id !== undefined && row().id !== null
          ? String(row().id)
          : undefined
      }
      data-selected={String(Boolean(row().checked))}
      data-pending={String(Boolean(row().pending))}
      aria-busy={String(Boolean(row().pending))}
      data-dragging={row().dragging ? "true" : undefined}
      data-slot-height={
        row().dragging ? String(row().slotHeight || "") : undefined
      }
      data-drag-node-key={row().nodeKey}
    >
      <button
        type="button"
        class="exp-card-checkbox"
        aria-label={"Select " + rowTitle(row())}
        role="checkbox"
        aria-checked={String(Boolean(row().selected))}
        onClick={onToggleSelect}
      >
        <span
          class="exp-row-checkbox"
          aria-checked={String(Boolean(row().selected))}
          aria-pressed={String(Boolean(row().selected))}
        >
          <Show when={row().selected}>
            <Icon name="check" size={12} />
          </Show>
        </span>
      </button>
      <Show
        when={!row().editing}
        fallback={
          <div
            ref={registerCard}
            class={cardClass()}
            aria-label={"Editing title: " + rowTitle(row())}
            aria-busy={String(Boolean(row().pending))}
            data-state={row().rowState || "rest"}
            data-draggable={String(Boolean(row().draggable))}
            data-dragging={row().dragging ? "true" : undefined}
            data-slot-height={
              row().dragging ? String(row().slotHeight || "") : undefined
            }
            data-pending={String(Boolean(row().pending))}
            data-drag-node-key={row().nodeKey}
            onPointerDown={onPointerDown}
          >
            <BoardCardBody
              row={row}
              actions={props.actions}
              getInlineTitle={props.getInlineTitle}
              getInert={props.getInert}
            />
          </div>
        }
      >
        <button
          ref={registerCard}
          type="button"
          class={cardClass()}
          aria-label={taskLabel(row())}
          aria-busy={String(Boolean(row().pending))}
          data-state={row().rowState || "rest"}
          data-draggable={String(Boolean(row().draggable))}
          data-dragging={row().dragging ? "true" : undefined}
          data-slot-height={
            row().dragging ? String(row().slotHeight || "") : undefined
          }
          data-pending={String(Boolean(row().pending))}
          data-drag-node-key={row().nodeKey}
          onClick={onOpen}
          onPointerDown={onPointerDown}
        >
          <BoardCardBody
            row={row}
            actions={props.actions}
            getInlineTitle={props.getInlineTitle}
            getInert={props.getInert}
          />
        </button>
      </Show>
      <Show when={row().hasPeek}>
        <button
          type="button"
          class="exp-icon-btn exp-icon-btn-24 exp-card-peek"
          aria-label={"Peek " + rowTitle(row())}
          title={"Peek " + rowTitle(row())}
          onClick={onPeek}
        >
          <Icon name="panel-right" size={16} />
        </button>
      </Show>
      <Show when={row().pending && row().pendingLabel}>
        <span
          class={
            "exp-lifecycle-pending " +
            (row().pendingKind === "board-move"
              ? "exp-board-move-pending"
              : "exp-node-pending")
          }
          role="status"
          aria-live="polite"
          data-board-move-pending-id={
            row().pendingKind === "board-move" ? row().nodeId : undefined
          }
          data-lifecycle-pending-id={
            row().pendingKind === "board-move" ? undefined : row().nodeId
          }
        >
          {row().pendingLabel}
        </span>
      </Show>
    </div>
  );
}

const DROP_INDICATOR = Symbol("board-drop-indicator");

function BoardDropIndicator(props) {
  const indicator = () => props.getIndicator() || {};
  return (
    <div
      class="exp-drop-indicator"
      aria-hidden="true"
      hidden={!indicator().visible}
      data-insertion-index={
        indicator().visible ? String(indicator().insertionIndex) : undefined
      }
      data-before-key={
        indicator().visible && indicator().beforeKey
          ? indicator().beforeKey
          : undefined
      }
      data-after-key={
        indicator().visible && indicator().afterKey
          ? indicator().afterKey
          : undefined
      }
      data-drop-column={
        indicator().visible ? indicator().dropColumn : undefined
      }
    />
  );
}

function BoardColumn(props) {
  const column = () => props.column() || {};
  const label = () => String(column().label || "Tasks");
  const count = () => Number(column().count) || 0;
  const indicator = () => column().indicator || { visible: false };
  const slots = createMemo(() => {
    const current = column();
    const identities = Array.isArray(current.rowIdentities)
      ? current.rowIdentities
      : [];
    const info = current.indicator || { visible: false };
    if (!info.visible) return [...identities, DROP_INDICATOR];
    let insertAt = identities.length;
    if (info.beforeNodeKey) {
      const index = identities.findIndex(
        (identity) => (props.rowFor(identity)?.nodeKey || "") === info.beforeNodeKey
      );
      insertAt = index >= 0 ? index : identities.length;
    } else if (info.afterNodeKey) {
      const index = identities.findIndex(
        (identity) => (props.rowFor(identity)?.nodeKey || "") === info.afterNodeKey
      );
      insertAt = index >= 0 ? index + 1 : identities.length;
    } else {
      insertAt = 0;
    }
    return [
      ...identities.slice(0, insertAt),
      DROP_INDICATOR,
      ...identities.slice(insertAt),
    ];
  });
  const emptyVisible = () =>
    (column().rowIdentities || []).length === 0 &&
    !indicator().visible;
  const emptyAfterIndicator = () =>
    (column().rowIdentities || []).length === 0 &&
    indicator().visible;
  return (
    <section
      class={
        "column exp-board-column" +
        (column().dropTarget ? " is-drop-target" : "")
      }
      role="region"
      aria-label={
        label() +
        " · " +
        count() +
        (count() === 1 ? " task" : " tasks")
      }
      data-board-column={label()}
      data-drop-target={column().dropTarget ? "true" : undefined}
      data-drop-insertion-index={
        column().dropTarget
          ? String(column().dropInsertionIndex)
          : undefined
      }
    >
      <header class="exp-board-column-header">
        <Show when={column().state}>
          <StatusGlyph state={column().state} size={14} />
        </Show>
        <h3 class="exp-board-column-title">{label()}</h3>
        <span class="exp-board-column-count">{String(count())}</span>
      </header>
      <div class="exp-board-cards" role="list">
        <Show when={emptyVisible()}>
          <div class="exp-board-empty">No tasks</div>
        </Show>
        <For each={slots()}>
          {(slot) => {
            if (slot === DROP_INDICATOR) {
              return <BoardDropIndicator getIndicator={indicator} />;
            }
            const row = () => props.rowFor(slot);
            return (
              <Show when={row()}>
                <BoardCard
                  row={row}
                  actions={props.actions}
                  getInlineTitle={props.getInlineTitle}
                  getInert={props.getInert}
                  onCardElement={props.onCardElement}
                />
              </Show>
            );
          }}
        </For>
        <Show when={emptyAfterIndicator()}>
          <div class="exp-board-empty">No tasks</div>
        </Show>
      </div>
    </section>
  );
}

export function BoardView(props) {
  const model = () => props.getModel() || { rows: [], sections: [] };
  const sections = () =>
    Array.isArray(model().sections) ? model().sections : [];
  const sectionKeys = createMemo(() => sections().map((section) => section.key));
  const rowMap = createMemo(() => {
    const map = new Map();
    for (const row of Array.isArray(model().rows) ? model().rows : []) {
      if (row && row.identity) map.set(row.identity, row);
    }
    return map;
  });
  const sectionFor = (key) =>
    sections().find((section) => section.key === key) || null;
  const rowFor = (identity) => rowMap().get(identity) || null;
  const cardElements = new Map();

  const registerCardElement = (nodeKey, node, previous) => {
    if (!nodeKey) return;
    props.actions.onRowButtonRef?.(nodeKey, node, previous);
    if (node) cardElements.set(nodeKey, node);
    else if (!previous || cardElements.get(nodeKey) === previous) {
      cardElements.delete(nodeKey);
    }
  };

  onCleanup(() => {
    for (const [key, node] of cardElements) {
      props.actions.onRowButtonRef?.(key, null, node);
    }
    cardElements.clear();
  });

  return (
    <Show
      when={!model().error}
      fallback={
        <>
          <ErrorState
            title={model().error?.title || "Could not load this view"}
            reason={model().error?.reason || "Invalid view request"}
            details={model().error?.details || null}
            retryLabel={model().error?.retryLabel || "Reload"}
            onRetry={() => props.actions.onListViewRetry?.()}
          />
          <Show when={model().error?.raw}>
            <p class="exp-view-query">{"Raw query: " + model().error.raw}</p>
          </Show>
          <Show when={model().error?.kindText}>
            <p class="exp-view-query">{model().error.kindText}</p>
          </Show>
        </>
      }
    >
      <Show
        when={!model().loadingState}
        fallback={
          <LoadingState
            variant={model().loadingVariant || "board"}
            label={model().loadingLabel || "Loading view…"}
            columns={model().loadingColumns}
          />
        }
      >
        <Show
          when={!model().emptyState}
          fallback={
            <EmptyState
              kind={model().emptyState?.kind}
              title={model().emptyState?.title}
              body={model().emptyState?.body}
              actionLabel={model().emptyState?.actionLabel}
              secondaryLabel={model().emptyState?.secondaryLabel}
              onAction={() => props.actions.onListViewAction?.(model().emptyState?.actionKey)}
              onSecondary={() => props.actions.onListViewAction?.(model().emptyState?.secondaryKey)}
            />
          }
        >
          <div class="board exp-board" aria-label={model().label || undefined}>
            <For each={sectionKeys()}>
              {(key) => (
                <Show when={sectionFor(key)}>
                  <BoardColumn
                    column={() => sectionFor(key)}
                    rowFor={rowFor}
                    actions={props.actions}
                    getInlineTitle={props.getInlineTitle}
                    getInert={props.getInert}
                    onCardElement={registerCardElement}
                  />
                </Show>
              )}
            </For>
          </div>
          <Show when={model().hasMore && model().nextCursor}>
            <button
              type="button"
              class="exp-btn exp-btn-secondary exp-btn-sm exp-more-button"
              onClick={() => props.actions.onListLoadMore?.()}
            >
              <span class="exp-btn-label">
                {`Load more (${model().returned} of ${model().total})`}
              </span>
            </button>
          </Show>
        </Show>
      </Show>
    </Show>
  );
}
