import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import Signals from "../signals.js";
import { Icon, PriorityGlyph, ProgressRing, StatusGlyph, TagPill } from "./primitives.jsx";
import { InlineTitleEditor } from "./inline-title.jsx";
import { EmptyState, ErrorState, LoadingState } from "./states.jsx";
import { withDocumentWindow } from "./globals.js";
import {
  DEFAULT_ROW_HEIGHT,
  DEFAULT_VIEWPORT_HEIGHT,
  MAX_MOUNTED_ROWS,
  computeListWindow,
} from "./list-window.js";

const { normalizeState, normalizePriority } = Signals;

function taskLabel(row) {
  const state = normalizeState({ keyword: row.keyword, is_terminal: row.isTerminal });
  const priority = normalizePriority(row.priority);
  const parts = [row.title || "Untitled task", row.key || "", state.keyword || state.label];
  if (priority.level !== "none") parts.push(priority.label + " priority");
  if (row.blocked) parts.push("Blocked");
  if (Array.isArray(row.tags) && row.tags.length > 0) parts.push("Tags " + row.tags.join(", "));
  return parts.filter(Boolean).join(", ");
}

function rowTitle(row) {
  return typeof row.title === "string" && row.title.length > 0 ? row.title : "Untitled task";
}

function RowTrailing(props) {
  const row = () => props.row;
  const tags = () => (Array.isArray(row().tags) ? row().tags.slice(0, 2) : []);
  const extraTags = () => (Array.isArray(row().tags) ? Math.max(0, row().tags.length - 2) : 0);
  return (
    <span class="exp-row-trailing">
      <Show when={tags().length > 0}>
        <span class="exp-row-meta exp-row-labels" data-hide="labels">
          <For each={tags()}>
            {(tag) => (
              <TagPill
                tag={tag}
                inherited={Boolean(row().inheritedTags && row().inheritedTags.includes(tag))}
              />
            )}
          </For>
          <Show when={extraTags() > 0}>
            <span class="exp-label-more">{"+" + extraTags()}</span>
          </Show>
        </span>
      </Show>
      <Show when={row().project}>
        <span class="exp-row-meta exp-row-project" data-hide="project">{row().project}</span>
      </Show>
      <Show when={row().deadline}>
        <span class="exp-row-meta exp-row-date" data-hide="date">
          <Icon name="calendar" size={12} />
          <span>{row().deadline}</span>
        </span>
      </Show>
      <Show when={row().scheduled}>
        <span class="exp-row-meta exp-row-date" data-hide="date">
          <Icon name="clock" size={12} />
          <span>{row().scheduled}</span>
        </span>
      </Show>
      <Show when={row().blocked}>
        <span class="exp-row-meta exp-row-blocked" data-hide="blocked">
          <Icon name="flag" size={12} />
          <span>Blocked</span>
        </span>
      </Show>
      <Show when={row().subtaskProgress && Number(row().subtaskProgress.total) > 0}>
        <span class="exp-row-meta" data-hide="subtasks">
          <ProgressRing
            completed={row().subtaskProgress.completed}
            total={row().subtaskProgress.total}
            text={false}
            label={
              "Sub-tasks " +
              row().subtaskProgress.completed +
              " of " +
              row().subtaskProgress.total
            }
          />
          <span>
            {row().subtaskProgress.completed + "/" + row().subtaskProgress.total}
          </span>
        </span>
      </Show>
    </span>
  );
}

function RowBody(props) {
  const row = () => props.row();
  const state = () => normalizeState({ keyword: row().keyword, is_terminal: row().isTerminal });
  const priority = () => normalizePriority(row().priority);
  const keyLabel = () =>
    row().key || (row().id ? String(row().id).slice(0, 8) : "");
  return (
    <>
      <Show
        when={priority().level !== "none"}
        fallback={
          <span
            class="exp-priority-glyph exp-row-priority"
            data-level="none"
            data-unset="true"
            aria-hidden="true"
          />
        }
      >
        <PriorityGlyph priority={row().priority} className="exp-row-priority" />
      </Show>
      <span class="exp-row-key">{keyLabel()}</span>
      <StatusGlyph state={state()} className="exp-row-status" size={14} />
      <Show
        when={!row().editing}
        fallback={
          <>
            <span
              class={"exp-row-title" + (row().blankTitle ? " is-blank" : "")}
              hidden
            >
              {rowTitle(row())}
            </span>
            <InlineTitleEditor
              getModel={() => props.getInlineTitle?.() || {}}
              getInert={props.getInert}
              onReload={() => props.actions.onTitleReload?.()}
              onCopyMine={() => props.actions.onTitleCopyMine?.()}
            />
          </>
        }
      >
        <span
          class={"exp-row-title" + (row().blankTitle ? " is-blank" : "")}
          title={rowTitle(row())}
        >
          {rowTitle(row())}
        </span>
      </Show>
      <RowTrailing row={row()} />
    </>
  );
}

function TaskRow(props) {
  const row = () => props.row();
  let rowEl = null;
  let openEl = null;
  let registeredKey = null;

  const registerOpen = (node) => {
    const previousEl = openEl;
    openEl = node;
    const nextKey = node ? row().nodeKey : null;
    if (registeredKey && registeredKey !== nextKey) {
      props.onOpenElement?.(registeredKey, null, previousEl);
    }
    registeredKey = nextKey;
    props.onOpenElement?.(registeredKey, node, previousEl);
  };

  createEffect(() => {
    const key = row().nodeKey;
    if (!openEl) return;
    if (registeredKey !== key) {
      const previous = registeredKey;
      const previousEl = openEl;
      registeredKey = key;
      if (previous) props.onOpenElement?.(previous, null, previousEl);
      props.onOpenElement?.(key, openEl, previousEl);
    }
  });

  onCleanup(() => {
    if (registeredKey) props.onOpenElement?.(registeredKey, null, openEl);
    openEl = null;
  });

  const onGripPointerDown = (event) => {
    props.actions.onRowDragStart?.(
      row().nodeKey,
      event,
      { rowEl, openEl, gripEl: event.currentTarget }
    );
  };

  const openKeyDown = (event) => {
    props.actions.onRowKeyDown?.(row().nodeKey, event);
  };

  const stateKind = () =>
    normalizeState({ keyword: row().keyword, is_terminal: row().isTerminal }).kind;

  return (
    <div
      ref={(node) => {
        rowEl = node;
      }}
      class={
        "exp-row exp-task-row" +
        (row().outlineLevel ? " level-" + row().outlineLevel : "") +
        (row().checked ? " is-checked" : "") +
        (row().dragging ? " is-dragging" : "") +
        (row().hasPeek || row().hasOverflow ? " exp-row-has-actions" : "") +
        (row().hasPeek && row().hasOverflow ? " exp-row-has-two-actions" : "")
      }
      id={"exp-node-" + String(row().nodeKey || "").replace(/[^a-zA-Z0-9_-]/g, "-")}
      role="listitem"
      data-id={row().id !== undefined && row().id !== null ? String(row().id) : undefined}
      data-row-key={row().identity}
      data-state={row().rowState}
      data-completed={stateKind() === "completed" ? "true" : "false"}
      data-canceled={stateKind() === "canceled" ? "true" : "false"}
      data-show-key={String(Boolean(row().showKey))}
      data-show-priority={String(Boolean(row().showPriority))}
      data-selected={String(Boolean(row().checked))}
      data-active={String(Boolean(row().active))}
      data-pending={String(Boolean(row().pending))}
      data-dragging={row().dragging ? "true" : undefined}
      data-slot-height={row().dragging ? String(row().slotHeight || "") : undefined}
      data-drop-target={row().dropTarget || undefined}
      data-drag-node-key={row().nodeKey}
      aria-selected={String(Boolean(row().checked))}
      aria-busy={String(Boolean(row().pending))}
      title={row().metaTitle || undefined}
    >
      <div class="exp-row-gutter">
        <span
          class="exp-icon exp-row-grip"
          data-drag-handle="true"
          onPointerDown={onGripPointerDown}
        >
          <Icon name="drag-grip" size={12} />
        </span>
        <Show when={row().fold}>
          <button
            type="button"
            class="exp-row-fold"
            aria-expanded={String(!row().fold.collapsed)}
            aria-label={(row().fold.collapsed ? "Expand " : "Collapse ") + rowTitle(row())}
            onClick={(event) => {
              event.stopPropagation();
              props.actions.onRowFold?.(row().nodeKey, event);
            }}
          >
            <Icon name={row().fold.collapsed ? "chevron-right" : "chevron-down"} size={12} />
          </button>
        </Show>
        <button
          type="button"
          class="exp-row-checkbox"
          role="checkbox"
          aria-checked={String(Boolean(row().selected))}
          aria-pressed={String(Boolean(row().selected))}
          aria-label={"Select " + rowTitle(row())}
          onClick={(event) => {
            event.stopPropagation();
            props.actions.onRowToggleSelect?.(row().nodeKey, event);
          }}
        >
          <Show when={row().selected}>
            <Icon name="check" size={12} />
          </Show>
        </button>
      </div>
      <Show
        when={!row().editing}
        fallback={
          <div
            ref={registerOpen}
            class="exp-row-main exp-row-open exp-row-inline-editor node"
            aria-label={"Editing title: " + rowTitle(row())}
            aria-busy="false"
            data-drag-node-key={row().nodeKey}
            data-pending={String(Boolean(row().pending))}
            aria-selected={String(Boolean(row().checked))}
          >
            <RowBody
              row={row}
              actions={props.actions}
              getInlineTitle={props.getInlineTitle}
              getInert={props.getInert}
            />
          </div>
        }
      >
        <button
          ref={registerOpen}
          type="button"
          class="exp-row-main exp-row-open node"
          aria-label={taskLabel(row())}
          aria-pressed={String(Boolean(row().selected))}
          aria-selected={String(Boolean(row().checked))}
          data-drag-node-key={row().nodeKey}
          data-pending={String(Boolean(row().pending))}
          aria-busy={String(Boolean(row().pending))}
          onClick={(event) => props.actions.onRowOpen?.(row().nodeKey, event)}
          onKeyDown={openKeyDown}
        >
          <RowBody
            row={row}
            actions={props.actions}
            getInlineTitle={props.getInlineTitle}
            getInert={props.getInert}
          />
        </button>
      </Show>
      <Show when={row().hasPeek || row().hasOverflow}>
        <span class="exp-row-actions">
          <Show when={row().hasPeek}>
            <button
              type="button"
              class="exp-icon-btn exp-icon-btn-24 exp-row-peek"
              aria-label={"Peek " + rowTitle(row())}
              title={"Peek " + rowTitle(row())}
              onClick={(event) => {
                event.stopPropagation();
                props.actions.onRowPeek?.(row().nodeKey, event);
              }}
            >
              <Icon name="panel-right" size={16} />
            </button>
          </Show>
          <Show when={row().hasOverflow}>
            <button
              type="button"
              class="exp-icon-btn exp-icon-btn-24 exp-row-overflow"
              aria-label={"Actions for " + rowTitle(row())}
              title={"Actions for " + rowTitle(row())}
              onClick={(event) => {
                event.stopPropagation();
                props.actions.onRowOverflow?.(row().nodeKey, event);
              }}
            >
              <Icon name="more-horizontal" size={16} />
            </button>
          </Show>
        </span>
      </Show>
      <Show when={row().pendingLabel}>
        <span
          class="exp-lifecycle-pending exp-node-pending"
          role="status"
          aria-live="polite"
          data-lifecycle-pending-id={row().id || ""}
        >
          {row().pendingLabel}
        </span>
      </Show>
    </div>
  );
}

function GroupHeader(props) {
  const header = () => props.header();
  return (
    <div class="exp-group-header">
      <button
        type="button"
        class="exp-group-header-title"
        aria-expanded={String(!header().collapsed)}
        data-group={header().label === null || header().label === undefined ? undefined : String(header().label)}
        onClick={(event) => {
          event.stopPropagation();
          props.actions.onGroupFold?.(header().label, event);
        }}
      >
        <Icon name={header().collapsed ? "chevron-right" : "chevron-down"} size={12} />
        <span class="exp-group-header-label">{header().label || ""}</span>
        <span class="exp-group-header-count">{String(header().count)}</span>
      </button>
      <div class="exp-group-actions" />
    </div>
  );
}

export function ListView(props) {
  const model = () => props.getModel() || { rows: [], sections: [] };
  const doc = () => props.ui.document;
  const win = () => props.ui.window;
  const withDocument = (callback) => withDocumentWindow(doc(), win(), callback);
  let mainScroller = null;
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportVersion, setViewportVersion] = createSignal(0);
  const [forcedIndex, setForcedIndex] = createSignal(null);
  const rowOpens = new Map();

  const sections = () => (Array.isArray(model().sections) ? model().sections : []);
  const flat = createMemo(() => {
    const items = [];
    const rowMap = new Map();
    const rowIndex = new Map();
    const rows = Array.isArray(model().rows) ? model().rows : [];
    for (const row of rows) {
      if (row && row.identity) rowMap.set(row.identity, row);
    }
    const sectionsList = sections();
    for (let sectionIndex = 0; sectionIndex < sectionsList.length; sectionIndex += 1) {
      const section = sectionsList[sectionIndex];
      const sectionKey = section.key || `section:${sectionIndex}`;
      if (section.label !== null && section.label !== undefined) {
        items.push({
          kind: "header",
          sectionKey,
          header: {
            label: section.label,
            count: section.count,
            collapsed: Boolean(section.collapsed),
          },
        });
      }
      for (const rowIdentity of Array.isArray(section.rowIdentities) ? section.rowIdentities : []) {
        const row = rowMap.get(rowIdentity);
        if (!row) continue;
        rowIndex.set(rowIdentity, items.length);
        items.push({ kind: "row", sectionKey, sectionLabel: section.label, identity: rowIdentity });
      }
    }
    return { items, rowMap, rowIndex };
  });

  const pinnedIndices = createMemo(() => {
    const result = [];
    const { items } = flat();
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (item.kind !== "row") continue;
      const row = flat().rowMap.get(item.identity);
      if (row && row.editing) result.push(index);
    }
    const forced = forcedIndex();
    if (Number.isInteger(forced) && forced >= 0 && forced < items.length) result.push(forced);
    return result;
  });

  function readRowHeight() {
    try {
      const computed = win() && typeof win().getComputedStyle === "function"
        ? win().getComputedStyle(doc().documentElement)
        : doc() && typeof doc().defaultView?.getComputedStyle === "function"
          ? doc().defaultView.getComputedStyle(doc().documentElement)
          : null;
      const raw = computed ? computed.getPropertyValue("--row-h") : "";
      const parsed = parseFloat(raw);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_ROW_HEIGHT;
    } catch (error) {
      return DEFAULT_ROW_HEIGHT;
    }
  }

  function viewportHeight() {
    const main = mainScroller;
    const measured = main ? Number(main.clientHeight) || 0 : 0;
    if (measured > 0) return measured;
    const inner = Number(win() && win().innerHeight) || 0;
    if (inner > 0) return Math.min(inner, 900);
    return DEFAULT_VIEWPORT_HEIGHT;
  }

  const windowInfo = createMemo(() => {
    viewportVersion();
    const total = flat().items.length;
    return computeListWindow({
      total,
      scrollTop: scrollTop(),
      viewportHeight: viewportHeight(),
      rowHeight: readRowHeight(),
      maxItems: MAX_MOUNTED_ROWS,
      pinnedIndices: pinnedIndices(),
    });
  });

  const blocks = createMemo(() => {
    const items = flat().items;
    const info = windowInfo();
    const result = [];
    let current = null;
    for (let index = info.start; index < info.end; index += 1) {
      const item = items[index];
      if (!item) continue;
      if (!current || current.sectionKey !== item.sectionKey) {
        current = {
          sectionKey: item.sectionKey,
          label: null,
          header: null,
          rowIdentities: [],
        };
        result.push(current);
      }
      if (item.kind === "header") {
        current.header = item.header;
        current.label = item.header.label;
      } else {
        if (current.label === null) current.label = item.sectionLabel;
        current.rowIdentities.push(item.identity);
      }
    }
    return result;
  });

  const blockKeys = createMemo(() => blocks().map((block) => block.sectionKey));
  const beforeHeight = createMemo(() => windowInfo().beforeCount * readRowHeight());
  const afterHeight = createMemo(() => windowInfo().afterCount * readRowHeight());

  function VirtualSpacer(props) {
    let node;
    createEffect(() => {
      if (!node) return;
      node.style.height = Math.max(0, Number(props.height()) || 0) + "px";
    });
    return <div class="exp-virtual-spacer" aria-hidden="true" ref={(element) => (node = element)} />;
  }

  const rowFor = (identity) => flat().rowMap.get(identity);

  const controller = {
    ensureRow(nodeKey) {
      const entry = flat().items.find(
        (item) => item.kind === "row" && rowFor(item.identity)?.nodeKey === nodeKey
      );
      if (!entry) return null;
      const index = flat().rowIndex.get(entry.identity);
      const info = windowInfo();
      if (Number.isInteger(index) && (index < info.start || index >= info.end)) {
        withDocument(() => setForcedIndex(index));
      }
      const target = rowOpens.get(nodeKey) || null;
      if (target) return target;
      return null;
    },
  };

  if (props.actions.registerWorkspaceView) {
    props.actions.registerWorkspaceView(controller);
  }

  onMount(() => {
    if (!props.actions.registerWorkspaceView) {
      props.actions.registerWorkspaceView?.(controller);
    }
    mainScroller = doc() ? doc().querySelector(".exp-main") : null;
    if (mainScroller) {
      withDocument(() => setScrollTop(Number(mainScroller.scrollTop) || 0));
      const onScroll = () => {
        withDocument(() => {
          setForcedIndex(null);
          setScrollTop(Number(mainScroller.scrollTop) || 0);
        });
      };
      mainScroller.addEventListener("scroll", onScroll, { passive: true });
      onCleanup(() => mainScroller.removeEventListener("scroll", onScroll));
    }
    const refreshViewport = () => {
      withDocument(() => {
        setViewportVersion((value) => value + 1);
        setScrollTop((value) => value);
      });
    };
    if (win() && typeof win().addEventListener === "function") {
      win().addEventListener("resize", refreshViewport);
      onCleanup(() => win().removeEventListener("resize", refreshViewport));
    }
    const MutationObserverCtor =
      win() && win().MutationObserver
        ? win().MutationObserver
        : typeof MutationObserver === "function"
          ? MutationObserver
          : null;
    if (doc() && doc().documentElement && MutationObserverCtor) {
      const observer = new MutationObserverCtor((records) => {
        if (
          records.some(
            (record) =>
              record.type === "attributes" && record.attributeName === "data-density"
          )
        ) {
          refreshViewport();
        }
      });
      observer.observe(doc().documentElement, {
        attributes: true,
        attributeFilter: ["data-density"],
      });
      onCleanup(() => observer.disconnect());
    }
  });

  onCleanup(() => {
    props.actions.unregisterWorkspaceView?.(controller);
  });

  createEffect(() => {
    const info = windowInfo();
    if (info.start === 0 && info.end === flat().items.length && forcedIndex() !== null) {
      withDocument(() => setForcedIndex(null));
    }
  });

  const registerOpenElement = (nodeKey, node, previous) => {
    if (!nodeKey) return;
    props.actions.onRowButtonRef?.(nodeKey, node, previous);
    if (node) rowOpens.set(nodeKey, node);
    else if (!previous || rowOpens.get(nodeKey) === previous) rowOpens.delete(nodeKey);
  };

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
            variant={model().loadingVariant || "list"}
            label={model().loadingLabel || "Loading view…"}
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
          <div class="exp-list">
            <VirtualSpacer height={beforeHeight} />
            <For each={blockKeys()}>
              {(sectionKey) => {
                const block = () => blocks().find((entry) => entry.sectionKey === sectionKey) || {
                  sectionKey,
                  label: null,
                  header: null,
                  rowIdentities: [],
                };
                return (
                  <section class="exp-group">
                    <Show when={block().header}>
                      <GroupHeader header={() => block().header} actions={props.actions} />
                    </Show>
                    <div
                      class="exp-group-list nodes"
                      role="list"
                      aria-label={
                        block().label !== null && block().label !== undefined
                          ? String(block().label)
                          : model().label || undefined
                      }
                    >
                      <For each={block().rowIdentities}>
                        {(identity) => (
                          <Show when={rowFor(identity)}>
                            <TaskRow
                              row={() => rowFor(identity)}
                              actions={props.actions}
                              getInlineTitle={props.getInlineTitle}
                              getInert={props.getInert}
                              onOpenElement={registerOpenElement}
                            />
                          </Show>
                        )}
                      </For>
                    </div>
                  </section>
                );
              }}
            </For>
            <VirtualSpacer height={afterHeight} />
          </div>
          <Show when={model().outlineNote}>
            <p class="exp-view-query" aria-hidden="false">{model().outlineNote}</p>
          </Show>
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
