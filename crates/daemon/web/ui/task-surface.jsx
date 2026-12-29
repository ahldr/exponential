import { For, Index, Show, Switch, Match, createRenderEffect, onCleanup } from "solid-js";
import { Icon, Kbd } from "./primitives.jsx";
import { InlineTitleEditor } from "./inline-title.jsx";
import Signals from "../signals.js";

function StatusGlyph(props) {
  const state = () => Signals.normalizeState(props.value);
  const size = () => (props.size === 16 ? 16 : 14);
  return (
    <span
      class={"exp-status-glyph" + (props.className ? " " + props.className : "")}
      data-kind={state().kind}
      data-size={String(size())}
      role="img"
      aria-label={"State: " + (state().keyword || state().label)}
    >
      <Icon name={"glyph-" + state().kind} size={size()} />
    </span>
  );
}

function TagPill(props) {
  const name = () => String(props.tag || "");
  const inherited = () => Boolean(props.inherited);
  const source = () => props.source;
  return (
    <span
      class="exp-label"
      data-label-color={Signals.tagColor(name())}
      aria-label={
        "Tag " +
        name() +
        (inherited() ? " (inherited" + (source() ? " from " + source() : "") + ")" : "")
      }
      title={inherited() ? (source() ? "Inherited from " + source() : "Inherited tag") : undefined}
    >
      <span class="exp-label-dot" aria-hidden="true" />
      <span class="exp-label-text">{"#" + name()}</span>
      <Show when={inherited()}>
        <Icon name="lock" size={12} className="exp-label-lock" />
      </Show>
    </span>
  );
}

function InheritedTags(props) {
  return (
    <span class={"exp-inherited-tags" + (props.className ? " " + props.className : "")}>
      <Index each={props.tags}>
        {(entry) => (
          <span class="exp-inherited-tag">
            <TagPill tag={entry().tag} inherited source={entry().source} />
            <span class="exp-label-origin">{"from " + entry().source}</span>
          </span>
        )}
      </Index>
    </span>
  );
}

function TagDisplay(props) {
  const tags = () => props.tags || [];
  return (
    <span class="exp-field-tags">
      <Show
        when={tags().length > 0}
        fallback={<span class="exp-property-value is-empty">Add labels</span>}
      >
        <Index each={tags()}>
          {(entry) => (
            <Show
              when={entry().inherited}
              fallback={<TagPill tag={entry().tag} />}
            >
              <span class="exp-inherited-tag">
                <TagPill tag={entry().tag} inherited source={entry().source} />
                <span class="exp-label-origin">{"from " + entry().source}</span>
              </span>
            </Show>
          )}
        </Index>
      </Show>
    </span>
  );
}

function SurfaceBanner(props) {
  const kind = () => props.kind || "info";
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
      role={kind() === "stale" || kind() === "danger" ? "alert" : "status"}
      tabindex={kind() === "stale" || kind() === "danger" ? "-1" : undefined}
    >
      <Icon name={iconName()} size={16} className="exp-banner-icon" />
      <div class="exp-banner-content">
        <span class="exp-banner-title">{props.title}</span>
        <span class="exp-banner-emphasis">{props.body}</span>
      </div>
    </div>
  );
}

function LoadingState(props) {
  return (
    <div class="exp-state exp-loading-state" role="status" aria-live="polite">
      <div class="exp-skeleton-list" aria-hidden="true">
        <div class="exp-skeleton exp-skeleton-title" />
        <For each={[1, 2, 3, 4]}>{(index) => <div class="exp-skeleton exp-skeleton-line" />}</For>
      </div>
      <span class="exp-loading-label">
        <span class="exp-spinner" aria-hidden="true" />
        <span>{props.label || "Loading…"}</span>
      </span>
    </div>
  );
}

function ErrorState(props) {
  const error = () => props.error || {};
  const body = () => {
    const reason = error().reason ? String(error().reason).replace(/\.+$/, "") + ". " : "";
    return reason + "The vault files were not changed.";
  };
  return (
    <div class="exp-state exp-error-state" role="alert">
      <span class="exp-state-tile" data-tone="danger" aria-hidden="true">
        <Icon name="alert-circle" size={20} />
      </span>
      <h2 class="exp-state-title">{error().title || "Could not load task"}</h2>
      <p class="exp-state-body">{body()}</p>
      <div class="exp-state-actions">
        <button
          type="button"
          class="exp-btn exp-btn-primary"
          onClick={() => error().onRetry?.()}
        >
          {error().retryLabel || "Back"}
        </button>
      </div>
      <Show when={error().details}>
        <details class="exp-state-details">
          <summary>Details</summary>
          <pre>
            <code>{String(error().details)}</code>
          </pre>
        </details>
      </Show>
    </div>
  );
}

function DetailStatus(props) {
  const model = () => props.model();
  return (
    <Show
      when={model().kind === "error"}
      fallback={<LoadingState label={model().label || "Loading task detail…"} />}
    >
      <>
        <ErrorState error={model().error} />
        <Show when={(model().error?.matches || []).length > 0}>
          <div class="exp-diagnostics-list">
            <Index each={model().error.matches}>
              {(match) => (
                <div class="exp-diagnostic-row">
                  <span class="exp-diagnostic-kind">{match().id || match().exp_key || "match"}</span>
                  <span class="exp-diagnostic-location">
                    {(match().path || "(unknown)") + ":" + (match().line || 0)}
                  </span>
                  <span class="exp-diagnostic-message">{match().title || "(untitled)"}</span>
                </div>
              )}
            </Index>
          </div>
        </Show>
        <Show when={model().error?.showSearch}>
          <button
            type="button"
            class="exp-btn exp-btn-secondary exp-btn-sm"
            onClick={() => model().error?.onSearch?.()}
          >
            Search vault
          </button>
        </Show>
      </>
    </Show>
  );
}

function TaskTitle(props) {
  const model = () => props.model();
  const titleEditor = () => props.titleEditor || null;
  const peek = model().surface === "peek";
  const fallback = peek ? (
    <h2 class="exp-peek-title" id={model().modal ? model().titleId : undefined}>
      {model().title}
    </h2>
  ) : (
    <h1 class="exp-detail-title">{model().title}</h1>
  );
  return (
    <Show when={model().titleEditor} fallback={fallback}>
      <div
        class={(peek ? "exp-peek-title" : "exp-detail-title") + " exp-inline-title-heading"}
        id={peek && model().modal ? model().titleId : undefined}
      >
        <span
          class={(peek ? "exp-peek-title-text" : "exp-detail-title-text") + " exp-visually-hidden"}
        >
          {model().title}
        </span>
        <Show when={titleEditor()}>
          <InlineTitleEditor
            getModel={() => titleEditor()?.getModel?.() || {}}
            getInert={titleEditor()?.getInert}
            onReload={() => titleEditor()?.onReload?.()}
            onCopyMine={() => titleEditor()?.onCopyMine?.()}
          />
        </Show>
      </div>
    </Show>
  );
}

function LifecyclePending(props) {
  const pending = () => props.pending;
  return (
    <Show when={pending()}>
      <p
        class="exp-lifecycle-pending"
        role="status"
        aria-live="polite"
        data-lifecycle-pending-id={pending().id}
      >
        {pending().label}
      </p>
    </Show>
  );
}

function TaskActionBar(props) {
  const model = () => props.model();
  const action = () => model().lifecycleAction;
  return (
    <div class={model().surface === "peek" ? "exp-peek-actions" : "exp-detail-actions"}>
      <Show when={model().surface !== "peek"}>
        <StatusGlyph value={model().state} size={16} />
        <span class="exp-state-label">{Signals.normalizeState(model().state).visible}</span>
        <Show when={model().key}>
          <span class="exp-detail-key exp-mono">{model().key}</span>
        </Show>
      </Show>
      <Show when={action()}>
        <button
          type="button"
          class="exp-btn exp-btn-secondary exp-btn-sm exp-lifecycle-action"
          classList={{ "exp-lifecycle-reopen": action().terminal }}
          aria-label={action().label}
          title={action().reason || action().label}
          disabled={action().disabled}
          aria-describedby={action().disabled && action().reason ? action().reasonId : undefined}
          onClick={(event) => action().onClick?.(event)}
        >
          <span class="exp-btn-label">{action().label}</span>
        </button>
        <Show when={action().disabled && action().reason}>
          <span class="exp-field-reason" id={action().reasonId}>
            {action().reason}
          </span>
        </Show>
      </Show>
      <LifecyclePending pending={model().lifecyclePending} />
    </div>
  );
}

function normalizeBlocks(blocks) {
  const entries = Array.isArray(blocks) ? blocks : blocks ? [blocks] : [];
  const result = [];
  for (const entry of entries) {
    if (entry && typeof entry === "object" && entry.unsupported) {
      result.push({ kind: "unsupported", text: String(entry.text || "") });
    } else if (entry && typeof entry === "object" && entry.code) {
      result.push({ kind: "code", text: String(entry.text || "") });
    } else if (entry && typeof entry === "object" && entry.checklist) {
      result.push({
        kind: "checklist",
        items: (Array.isArray(entry.checklist) ? entry.checklist : []).map((item) => ({
          text: String((item && item.text) || ""),
          checked: Boolean(item && item.checked),
        })),
      });
    } else if (entry !== null && entry !== undefined) {
      const text = typeof entry === "object" ? entry.text || "" : String(entry);
      result.push({ kind: "paragraph", text, plain: /[\r\n]/.test(text) });
    }
  }
  return result;
}

function BlockView(props) {
  const entry = () => props.entry();
  return (
    <Switch>
      <Match when={entry().kind === "unsupported"}>
        <div class="exp-unsupported-block">
          <p class="exp-code-block-label">Unsupported Org block shown as source</p>
          <pre class="exp-code-block" aria-label="Unsupported Org block shown as source">
            <code>{entry().text}</code>
          </pre>
        </div>
      </Match>
      <Match when={entry().kind === "code"}>
        <pre class="exp-code-block">
          <code>{entry().text}</code>
        </pre>
      </Match>
      <Match when={entry().kind === "checklist"}>
        <ul class="exp-checklist">
          <Index each={entry().items}>
            {(item) => (
              <li class="exp-checklist-item">
                <Icon name={item().checked ? "check" : "unfold"} size={12} />
                <span>{item().text}</span>
              </li>
            )}
          </Index>
        </ul>
      </Match>
      <Match when={entry().kind === "paragraph"}>
        <p class={entry().plain ? "exp-prose-plain" : undefined}>{entry().text}</p>
      </Match>
    </Switch>
  );
}

function DescriptionBlocks(props) {
  const entries = () => normalizeBlocks(props.blocks);
  return (
    <Show
      when={entries().length > 0}
      fallback={<div class="exp-prose-empty">{props.emptyText || "No description yet."}</div>}
    >
      <div class={props.className}>
        <Index each={entries()}>{(entry) => <BlockView entry={entry} />}</Index>
      </div>
    </Show>
  );
}

function SectionHeading(props) {
  return props.surface === "peek" ? (
    <h3 class="exp-detail-section-heading">
      <span>{props.title}</span>
    </h3>
  ) : (
    <h2 class="exp-detail-section-heading">
      <span>{props.title}</span>
    </h2>
  );
}

function SectionFrame(props) {
  return props.surface === "peek" ? (
    <div class="exp-detail-section" aria-label={props.label}>
      {props.children}
    </div>
  ) : (
    <section class="exp-detail-section" aria-label={props.label}>
      {props.children}
    </section>
  );
}

function DescriptionHeading(props) {
  const model = () => props.model();
  const desc = () => model().description || {};
  const editor = () => desc().editor;
  const tag = model().surface === "peek" ? "h3" : "h2";
  const content = (
    <>
      <span>Description</span>
      <Show when={!editor() && desc().onEdit}>
        <button
          type="button"
          class="exp-btn exp-btn-ghost exp-btn-sm exp-field-edit"
          title={desc().editDisabled ? desc().reason : undefined}
          aria-label={desc().editDisabled && desc().reason ? "Edit description" : undefined}
          disabled={Boolean(desc().editDisabled)}
          data-field-trigger="body"
          data-field-surface={model().surface}
          aria-describedby={desc().editDisabled && desc().reason ? desc().reasonId : undefined}
          onClick={() => desc().onEdit?.()}
        >
          <Icon name="edit-pencil" size={16} />
          <span class="exp-btn-label">Edit description</span>
        </button>
      </Show>
    </>
  );
  return tag === "h3" ? (
    <h3 class="exp-detail-section-heading">{content}</h3>
  ) : (
    <h2 class="exp-detail-section-heading">{content}</h2>
  );
}

function DescriptionSection(props) {
  const model = () => props.model();
  const desc = () => model().description || {};
  const editor = () => desc().editor;
  const hasContent = () => {
    const blocks = desc().blocks;
    return Array.isArray(blocks) ? blocks.length > 0 : Boolean(blocks);
  };
  const surface = model().surface;
  return (
    <SectionFrame surface={surface} label="Description">
      <DescriptionHeading model={model} />
      <Show
        when={editor()}
        fallback={
          <>
            <DescriptionBlocks
              blocks={desc().blocks}
              className={
                "exp-prose" +
                (surface === "peek"
                  ? " exp-peek-description" + (desc().clamped !== false ? " is-clamped" : "")
                  : "")
              }
              emptyText={desc().emptyText || (hasContent() ? "No description yet." : "Add a description…")}
            />
            <Show when={desc().editDisabled}>
              <p class="exp-field-reason" id={desc().reasonId}>
                {desc().reason || "Description editing is unavailable."}
              </p>
            </Show>
          </>
        }
      >
        {(editorModel) => <FieldEditor getEditor={editorModel} />}
      </Show>
    </SectionFrame>
  );
}

function FieldTrigger(props) {
  const control = () => props.getControl();
  const display = () => control().display || {};
  return (
    <>
      <Show when={control().field === "tags"}>
        <TagDisplay tags={display().tags || []} />
      </Show>
      <button
        type="button"
        class="exp-property-trigger exp-field-trigger"
        data-field-trigger={control().field}
        data-field-surface={control().surface}
        data-field-key={control().key}
        aria-label={
          control().reason
            ? `${control().label}: ${display().text}. ${control().reason}`
            : `Edit ${control().label}: ${display().text}`
        }
        title={control().reason || `Edit ${control().label}`}
        disabled={Boolean(control().disabled)}
        aria-describedby={control().reason ? control().reasonId : undefined}
        onClick={(event) => {
          event?.stopPropagation?.();
          if (control().reason) {
            control().announceReason?.();
            return;
          }
          control().onClick?.();
        }}
      >
        <span class="exp-btn-label">{display().text}</span>
      </button>
      <Show when={control().reason}>
        <span class="exp-field-reason" id={control().reasonId}>
          {control().reason}
        </span>
      </Show>
      <span
        class="exp-field-status"
        data-field-status={control().key}
        role={control().feedback?.role || "status"}
        aria-live={control().feedback?.ariaLive || "polite"}
        data-feedback-phase={control().feedback?.phase || ""}
        hidden={!control().feedback?.message}
      >
        {control().feedback?.message || ""}
      </span>
    </>
  );
}

function FieldHint(props) {
  return <Show when={props.hint}><span class="exp-field-hint">{props.hint}</span></Show>;
}

function FieldEditor(props) {
  const editor = () => props.getEditor();
  let inputRef = null;
  let wrapperRef = null;
  let lastEditor = null;

  const syncInput = () => {
    const current = lastEditor;
    if (!inputRef || !current) return;
    if (inputRef.value !== current.draft) inputRef.value = current.draft;
    inputRef.readOnly = Boolean(current.locked);
    if (current.locked) inputRef.setAttribute("readonly", "");
    else inputRef.removeAttribute("readonly");
    inputRef.setAttribute("aria-disabled", String(Boolean(current.locked)));
    inputRef.setAttribute("data-pending", String(Boolean(current.pending)));
    inputRef.setAttribute("aria-busy", String(Boolean(current.pending)));
    inputRef.setAttribute("aria-invalid", current.validationError ? "true" : "false");
  };

  const register = () => {
    const current = lastEditor || editor();
    lastEditor = current;
    if (!current || !inputRef || !wrapperRef) return;
    current.registerNodes?.(inputRef, wrapperRef);
  };

  createRenderEffect(() => {
    lastEditor = editor();
    syncInput();
  });

  onCleanup(() => {
    if (inputRef) lastEditor?.clearNodes?.(inputRef);
  });

  const onValueInput = (event) => {
    const current = lastEditor;
    if (!current) return;
    if (current.locked && inputRef) {
      inputRef.value = current.draft;
      syncInput();
      return;
    }
    current.onInput?.(event.currentTarget.value, event.currentTarget);
  };

  return (
    <div
      class="exp-field-editor"
      data-field-editor={editor().field}
      data-field-key={editor().key}
      data-pending={String(Boolean(editor().pending))}
      aria-busy={String(Boolean(editor().pending))}
      data-feedback-phase={editor().feedback?.phase || ""}
      ref={(node) => {
        wrapperRef = node;
        register();
      }}
    >
      <Switch>
        <Match when={editor().inputKind === "select"}>
          <select
            class="exp-input exp-field-input"
            id={editor().fieldId}
            data-field-input={editor().field}
            aria-label={editor().ariaLabel}
            aria-describedby={editor().fieldId + "-error"}
            ref={(node) => {
              inputRef = node;
              register();
              syncInput();
            }}
            onChange={onValueInput}
            onKeyUp={() => lastEditor?.onSelection?.()}
            onSelect={() => lastEditor?.onSelection?.()}
            onClick={() => lastEditor?.onSelection?.()}
          >
            <Index each={editor().choices || []}>
              {(choice) => (
                <option value={choice().value} disabled={Boolean(choice().disabled)}>
                  {choice().label}
                </option>
              )}
            </Index>
          </select>
        </Match>
        <Match when={editor().inputKind === "textarea"}>
          <textarea
            class="exp-input exp-field-textarea"
            id={editor().fieldId}
            rows="6"
            data-field-input={editor().field}
            aria-label={editor().ariaLabel}
            aria-describedby={editor().fieldId + "-error"}
            ref={(node) => {
              inputRef = node;
              register();
              syncInput();
            }}
            onInput={onValueInput}
            onKeyUp={() => lastEditor?.onSelection?.()}
            onSelect={() => lastEditor?.onSelection?.()}
            onClick={() => lastEditor?.onSelection?.()}
          />
        </Match>
        <Match when={editor().inputKind === "input"}>
          <input
            type="text"
            class={
              "exp-input exp-field-input" + (editor().field === "effort" ? " exp-mono" : "")
            }
            id={editor().fieldId}
            data-field-input={editor().field}
            aria-label={editor().ariaLabel}
            autocomplete="off"
            spellcheck="false"
            placeholder={editor().placeholder || ""}
            aria-describedby={editor().fieldId + "-error"}
            ref={(node) => {
              inputRef = node;
              register();
              syncInput();
            }}
            onInput={onValueInput}
            onKeyUp={() => lastEditor?.onSelection?.()}
            onSelect={() => lastEditor?.onSelection?.()}
            onClick={() => lastEditor?.onSelection?.()}
          />
        </Match>
      </Switch>
      <Show when={editor().field === "tags" && (editor().inheritedTags || []).length > 0}>
        <InheritedTags tags={editor().inheritedTags} className="exp-field-inherited" />
      </Show>
      <FieldHint hint={editor().hint} />
      <span
        class="exp-field-error"
        id={editor().fieldId + "-error"}
        role="alert"
        hidden={!editor().validationError}
      >
        {editor().validationError || ""}
      </span>
      <div class="exp-field-actions">
        <button
          type="button"
          class="exp-btn exp-btn-primary exp-btn-sm exp-field-save"
          aria-disabled={String(Boolean(editor().locked))}
          data-pending={String(Boolean(editor().pending))}
          aria-busy={String(Boolean(editor().pending))}
          onClick={(event) => {
            event?.stopPropagation?.();
            lastEditor?.onCommit?.();
          }}
        >
          Save
        </button>
        <button
          type="button"
          class="exp-btn exp-btn-ghost exp-btn-sm exp-field-cancel"
          aria-disabled="false"
          data-pending={String(Boolean(editor().pending))}
          aria-busy={String(Boolean(editor().pending))}
          onClick={(event) => {
            event?.stopPropagation?.();
            lastEditor?.onCancel?.();
          }}
        >
          Cancel
        </button>
        <button
          type="button"
          class="exp-btn exp-btn-ghost exp-btn-sm exp-field-reload"
          data-field-reload={editor().key}
          hidden={!editor().feedback?.reloadOffer}
          onClick={() => lastEditor?.onReload?.()}
        >
          Reload latest
        </button>
        <button
          type="button"
          class="exp-btn exp-btn-ghost exp-btn-sm exp-field-copy"
          data-field-copy={editor().key}
          hidden={!editor().feedback?.copyOffer}
          onClick={() => lastEditor?.onCopy?.()}
        >
          Copy mine
        </button>
      </div>
      <span
        class="exp-field-status"
        data-field-status={editor().key}
        role={editor().feedback?.reloadOffer ? "alert" : "status"}
        aria-live={editor().feedback?.reloadOffer ? "assertive" : "polite"}
        data-feedback-phase={editor().feedback?.phase || ""}
        hidden={!editor().feedback?.message}
      >
        {editor().feedback?.message || ""}
      </span>
    </div>
  );
}

function FieldControl(props) {
  const control = () => props.getControl();
  return (
    <div
      class="exp-property-value exp-field-control"
      data-field-control-row={control().field}
      data-field-key={control().key}
      data-pending={String(Boolean(control().pending))}
    >
      <Show
        when={control().editor}
        fallback={<FieldTrigger getControl={control} />}
      >
        {(editor) => <FieldEditor getEditor={editor} />}
      </Show>
    </div>
  );
}

function WorkflowControl(props) {
  const control = () => props.getControl();
  return (
    <button
      type="button"
      class="exp-property-trigger exp-workflow-trigger"
      id={control().id}
      data-field-trigger="state"
      data-workflow-trigger="true"
      data-field-surface={control().surface}
      aria-label={control().ariaLabel}
      title={control().title}
      disabled={Boolean(control().disabled)}
      onClick={(event) => {
        event?.stopPropagation?.();
        control().onClick?.();
      }}
    >
      <StatusGlyph value={control().state} size={14} />
      <span class="exp-btn-label">{control().labelText}</span>
    </button>
  );
}

function StaticProperty(props) {
  const row = () => props.getRow();
  const value = () => row().value;
  const empty = () =>
    row().emptyText ||
    (row().label === "Cycle" ? "Cycle not configured" : "Not recorded");
  const hasValue = () => {
    const current = value();
    if (Array.isArray(current)) return current.length > 0;
    return current !== null && current !== undefined && current !== "";
  };
  const tags = () => {
    const current = value();
    if (!Array.isArray(current)) return [];
    const inherited = Array.isArray(row().inherited) ? row().inherited : [];
    const sources = row().tagSources || {};
    return current.map((tag) => ({
      tag: String(tag),
      inherited: inherited.includes(tag),
      source: sources[tag] || "inherited",
    }));
  };
  return (
    <Show
      when={!row().disabledReason}
      fallback={
        <span class="exp-property-value">
          <span class="exp-property-disabled">
            <button
              type="button"
              class="exp-btn exp-btn-ghost exp-btn-sm exp-property-trigger"
              title={row().disabledReason}
              aria-label={row().emptyText || "Not available"}
              disabled
            >
              <span class="exp-btn-label">{row().emptyText || "Not available"}</span>
            </button>
            <span class="exp-property-reason">{row().disabledReason}</span>
          </span>
        </span>
      }
    >
      <Show
        when={hasValue()}
        fallback={<span class="exp-property-value is-empty">{empty()}</span>}
      >
        <Show
          when={Array.isArray(value())}
          fallback={<span class="exp-property-value">{String(value())}</span>}
        >
          <span class="exp-property-value">
            <Index each={tags()}>
              {(entry) => (
                <Show
                  when={entry().inherited}
                  fallback={<TagPill tag={entry().tag} />}
                >
                  <span class="exp-inherited-tag">
                    <TagPill tag={entry().tag} inherited source={entry().source} />
                    <span class="exp-label-origin">{"from " + entry().source}</span>
                  </span>
                </Show>
              )}
            </Index>
          </span>
        </Show>
      </Show>
    </Show>
  );
}

function PropertyControl(props) {
  const control = () => props.getControl();
  return (
    <Switch>
      <Match when={control().kind === "workflow"}>
        <span class="exp-property-value">
          <WorkflowControl getControl={control} />
        </span>
      </Match>
      <Match when={control().kind === "field"}>
        <FieldControl getControl={control} />
      </Match>
    </Switch>
  );
}

function PropertyRow(props) {
  const row = () => props.getRow();
  return (
    <div class="exp-property-row">
      <span class="exp-property-label">{row().label}</span>
      <Show
        when={row().control}
        fallback={<StaticProperty getRow={row} />}
      >
        {(control) => <PropertyControl getControl={control} />}
      </Show>
    </div>
  );
}

function TaskPropertyList(props) {
  return (
    <div class={"exp-property-list" + (props.className ? " " + props.className : "")}>
      <Index each={props.getProperties()}>
        {(row) => <PropertyRow getRow={row} />}
      </Index>
    </div>
  );
}

function ChecklistSection(props) {
  const model = () => props.model();
  const list = () => model().checklists || [];
  const reasonId = () => `${model().surface}-checklist-reason`;
  return (
    <Show when={list().length > 0}>
      <SectionFrame surface={model().surface} label="Checklist">
        <SectionHeading surface={model().surface} title="Checklist" />
        <Show when={model().checklistsDisabledReason}>
          <p class="exp-field-reason" id={reasonId()}>
            {model().checklistsDisabledReason}
          </p>
        </Show>
        <ul class="exp-checklist">
          <Index each={list()}>
            {(entry) => {
              const item = () => entry();
              const checked = () => item().state === "checked";
              return (
                <li
                  class="exp-checklist-item"
                  data-state={item().state || (checked() ? "checked" : "unchecked")}
                  data-checklist-offset={String(item().offset)}
                >
                  <button
                    type="button"
                    class="exp-checklist-toggle"
                    role="checkbox"
                    aria-checked={item().state === "partial" ? "mixed" : String(checked())}
                    aria-label={"Toggle checklist item: " + item().label}
                    data-field-control={item().feedbackKey}
                    aria-describedby={
                      item().disabled && item().reason ? reasonId() : undefined
                    }
                    disabled={Boolean(item().disabled)}
                    title={item().reason || undefined}
                    data-pending={String(Boolean(item().pending))}
                    aria-busy={String(Boolean(item().pending))}
                    aria-disabled={String(Boolean(item().locked))}
                    onClick={() => item().onToggle?.()}
                  >
                    <Icon name={checked() ? "check" : "unfold"} size={12} />
                  </button>
                  <span class="exp-checklist-text">{item().label}</span>
                  <span
                    class="exp-field-status"
                    data-field-status={item().feedbackKey}
                    role={item().feedback?.reloadOffer ? "alert" : "status"}
                    aria-live={item().feedback?.reloadOffer ? "assertive" : "polite"}
                    data-feedback-phase={item().feedback?.phase || ""}
                    hidden={!item().feedback?.message}
                  >
                    {item().feedback?.message || ""}
                  </span>
                  <button
                    type="button"
                    class="exp-btn exp-btn-ghost exp-btn-sm exp-field-reload"
                    data-field-reload={item().feedbackKey}
                    hidden={!item().feedback?.reloadOffer}
                    onClick={() => item().onReload?.()}
                  >
                    Reload latest
                  </button>
                </li>
              );
            }}
          </Index>
        </ul>
      </SectionFrame>
    </Show>
  );
}

function DiagnosticsSection(props) {
  const diagnostics = () => props.model().diagnostics || [];
  return (
    <Show when={diagnostics().length > 0}>
      <section class="exp-detail-section" aria-label="Diagnostics">
        <h2 class="exp-detail-section-heading">Diagnostics</h2>
        <div class="exp-diagnostics-list">
          <Index each={diagnostics()}>
            {(entry) => (
              <div class="exp-diagnostic-row">
                <span class="exp-diagnostic-kind">{entry().kind || "diagnostic"}</span>
                <span class="exp-diagnostic-location exp-mono">
                  {(entry().path || "(unknown)") + (entry().line ? ":" + entry().line : "")}
                </span>
                <span class="exp-diagnostic-message">{entry().message || ""}</span>
                <Show when={entry().guidance}>
                  <span class="exp-diagnostic-guidance">{entry().guidance}</span>
                </Show>
              </div>
            )}
          </Index>
        </div>
      </section>
    </Show>
  );
}

function SubtasksSection(props) {
  const model = () => props.model();
  const all = () => model().subtasks || [];
  const visible = () =>
    model().surface === "peek" ? all().slice(0, 5) : all();
  const more = () => Math.max(0, all().length - 5);
  return (
    <Show when={all().length > 0}>
      <SectionFrame surface={model().surface} label="Sub-tasks">
        <SectionHeading surface={model().surface} title="Sub-tasks" />
        <div class="exp-subtask-list">
          <Index each={visible()}>
            {(subtask) => (
              <div class="exp-subtask-row">
                <StatusGlyph
                  value={
                    subtask().state ||
                    { keyword: subtask().keyword, isTerminal: subtask().isTerminal }
                  }
                  size={14}
                />
                <span class="exp-subtask-title">{subtask().title || "Untitled task"}</span>
              </div>
            )}
          </Index>
          <Show when={model().surface === "peek" && more() > 0}>
            <span class="exp-more-label">{more() + " more"}</span>
          </Show>
        </div>
      </SectionFrame>
    </Show>
  );
}

function RelationsSection(props) {
  const model = () => props.model();
  const groups = () => model().relations || [];
  return (
    <Show when={groups().length > 0}>
      <SectionFrame surface={model().surface} label="Relations">
        <SectionHeading surface={model().surface} title="Relations" />
        <Show
          when={model().surface === "peek"}
          fallback={
            <Index each={groups()}>
              {(group) => (
                <div class="exp-rel-group">
                  <h3 class="exp-rel-label">{group().label || "Related"}</h3>
                  <div class="exp-rel-list">
                    <Index each={group().items || []}>
                      {(item) => (
                        <span class="exp-rel-value">
                          {typeof item() === "string" ? item() : item().title || ""}
                        </span>
                      )}
                    </Index>
                  </div>
                </div>
              )}
            </Index>
          }
        >
          <div class="exp-rel-list">
            <Index each={groups()}>
              {(group) => (
                <div class="exp-rel-row">
                  <span class="exp-rel-label">{group().label || "Related"}</span>
                  <span class="exp-rel-value">
                    {(group().items || [])
                      .map((item) => (typeof item === "string" ? item : item.title || ""))
                      .join("; ")}
                  </span>
                </div>
              )}
            </Index>
          </div>
        </Show>
      </SectionFrame>
    </Show>
  );
}

function ActivitySection(props) {
  const model = () => props.model();
  const all = () => model().activity || [];
  const visible = () => (model().surface === "peek" ? all().slice(-3) : all());
  return (
    <Show when={model().surface !== "peek" || all().length > 0}>
      <SectionFrame surface={model().surface} label="Activity">
        <SectionHeading surface={model().surface} title="Activity" />
        <Show
          when={visible().length > 0}
          fallback={<p class="exp-prose-empty-text">No activity recorded.</p>}
        >
          <div class="exp-activity-list">
            <Index each={visible()}>
              {(entry) => (
                <div class="exp-activity-row">
                  <time class="exp-activity-time">
                    {entry().when || (model().surface === "peek" ? "" : "not recorded")}
                  </time>
                  <span class="exp-activity-text">{entry().text || ""}</span>
                </div>
              )}
            </Index>
          </div>
        </Show>
      </SectionFrame>
    </Show>
  );
}

function TaskContentSections(props) {
  const model = () => props.model();
  return (
    <Show
      when={model().surface === "detail"}
      fallback={
        <>
          <TaskTitle model={model} titleEditor={props.titleEditor} />
          <TaskActionBar model={model} />
          <Show when={(model().properties || []).length > 0}>
            <TaskPropertyList
              getProperties={() => model().properties || []}
              className="exp-peek-properties"
            />
          </Show>
          <DescriptionSection model={model} />
          <RelationsSection model={model} />
          <SubtasksSection model={model} />
          <ChecklistSection model={model} />
          <ActivitySection model={model} />
        </>
      }
    >
      <TaskTitle model={model} titleEditor={props.titleEditor} />
      <TaskActionBar model={model} />
      <DescriptionSection model={model} />
      <ChecklistSection model={model} />
      <DiagnosticsSection model={model} />
      <SubtasksSection model={model} />
      <RelationsSection model={model} />
      <ActivitySection model={model} />
    </Show>
  );
}

function DetailReady(props) {
  const model = () => props.model();
  return (
    <>
      <Show when={model().archived}>
        <SurfaceBanner
          kind="warning"
          title="Archived task"
          body="This task is archived; it remains readable here and is not shown in ordinary non-archived views."
        />
      </Show>
      <Show when={model().truncated}>
        <SurfaceBanner
          kind="info"
          title="Truncated detail"
          body="Some node.detail lists or text fields reached the read API limits."
        />
      </Show>
      <article
        class="exp-detail exp-detail-page"
        aria-label={"Task detail: " + (model().title || "Untitled task")}
        data-pending={String(Boolean(model().lifecyclePending))}
        aria-busy={String(Boolean(model().lifecyclePending))}
      >
        <header class="exp-detail-header">
          <button
            type="button"
            class="exp-btn exp-btn-ghost exp-btn-sm"
            aria-label="Back"
            onClick={() => model().actions?.onBack?.()}
          >
            <Icon name="arrow-left" size={16} />
            <span class="exp-btn-label">Back</span>
          </button>
          <span class="exp-detail-breadcrumb">{model().breadcrumb || ""}</span>
          <span class="exp-detail-key exp-mono">{model().key || "NO KEY"}</span>
          <span class="exp-peek-header-spacer" />
          <button
            type="button"
            class="exp-btn exp-btn-ghost exp-btn-sm"
            aria-label="Copy link"
            onClick={() => model().actions?.onCopyLink?.()}
          >
            <Icon name="link" size={16} />
            <span class="exp-btn-label">Copy link</span>
          </button>
          <button
            type="button"
            class="exp-btn exp-btn-ghost exp-btn-sm"
            aria-label="Copy ID"
            onClick={() => model().actions?.onCopyId?.()}
          >
            <Icon name="copy" size={16} />
            <span class="exp-btn-label">Copy ID</span>
          </button>
          <button
            type="button"
            class="exp-icon-btn exp-icon-btn-24"
            aria-label="Task actions"
            title="Task actions are not available in this read-only view"
            disabled
            aria-disabled="true"
          >
            <Icon name="more-horizontal" size={16} />
          </button>
        </header>
        <div class="exp-detail-grid">
          <div class="exp-detail-left">
            <TaskContentSections model={model} titleEditor={props.titleEditor} />
          </div>
          <aside class="exp-detail-rail" aria-label="Task properties">
            <TaskPropertyList getProperties={() => model().properties || []} />
          </aside>
        </div>
      </article>
    </>
  );
}

export function DetailSurface(props) {
  const model = () => props.getModel();
  return (
    <Show when={model()}>
      {(current) => (
        <Show
          when={current().kind === "ready"}
          fallback={<DetailStatus model={current} />}
        >
          <DetailReady model={current} titleEditor={props.titleEditor} />
        </Show>
      )}
    </Show>
  );
}

function PeekHeader(props) {
  const model = () => props.model();
  const ready = () => model().kind === "ready";
  return (
    <header class="exp-peek-header">
      <Show when={ready()} fallback={
        <>
          <Show when={model().stackDepth > 1}>
            <button
              type="button"
              class="exp-icon-btn exp-icon-btn-24 exp-peek-back"
              aria-label="Back in peek"
              title="Back in peek"
              onClick={() => model().actions?.onBack?.()}
            >
              <Icon name="arrow-left" size={16} />
            </button>
          </Show>
          <span class="exp-peek-header-spacer" />
          <button
            type="button"
            class="exp-icon-btn exp-icon-btn-24 exp-peek-close"
            aria-label="Close peek"
            title="Close peek"
            onClick={() => model().actions?.onClose?.()}
          >
            <Icon name="close" size={16} />
          </button>
        </>
      }>
        <Show when={model().stackDepth > 1}>
          <button
            type="button"
            class="exp-icon-btn exp-icon-btn-24 exp-peek-back"
            aria-label="Back in peek"
            title="Back in peek"
            onClick={() => model().actions?.onBack?.()}
          >
            <Icon name="arrow-left" size={16} />
          </button>
        </Show>
        <span class="exp-peek-key">{model().key || "NO KEY"}</span>
        <StatusGlyph value={model().state} size={16} />
        <span class="exp-peek-state-label">{Signals.normalizeState(model().state).visible}</span>
        <span class="exp-peek-header-spacer" />
        <button
          type="button"
          class="exp-icon-btn exp-icon-btn-24"
          aria-label="Copy ID"
          title="Copy ID"
          onClick={() => model().actions?.onCopyId?.()}
        >
          <Icon name="copy" size={16} />
        </button>
        <button
          type="button"
          class="exp-btn exp-btn-ghost exp-btn-sm exp-peek-open"
          aria-label="Open full page"
          onClick={() => model().actions?.onOpen?.()}
        >
          <Icon name="external-link" size={14} />
          <span class="exp-btn-label">Open</span>
          <Kbd label="↵" ariaHidden />
        </button>
        <button
          type="button"
          class="exp-icon-btn exp-icon-btn-24 exp-peek-close"
          aria-label="Close peek"
          title="Close peek"
          onClick={() => model().actions?.onClose?.()}
        >
          <Icon name="close" size={16} />
        </button>
      </Show>
    </header>
  );
}

function PeekPanel(props) {
  const model = () => props.model();
  const ready = () => model().kind === "ready";
  const title = () => model().title || "Task";
  return (
    <section
      class={"exp-peek" + (ready() ? "" : " exp-peek-status")}
      role={model().modal ? "dialog" : "complementary"}
      aria-modal={model().modal ? "true" : "false"}
      aria-labelledby={model().modal ? model().titleId : undefined}
      aria-label={model().modal ? undefined : "Peek: " + title()}
      tabindex="-1"
      data-peek-id={model().id}
      data-peek-state={ready() ? Signals.normalizeState(model().state).kind : model().kind}
      data-pending={String(Boolean(model().lifecyclePending))}
      aria-busy={String(Boolean(model().lifecyclePending))}
    >
      <Show when={model().modal && !ready()}>
        <h2 class="exp-peek-title exp-visually-hidden" id={model().titleId}>
          {title()}
        </h2>
      </Show>
      <PeekHeader model={model} />
      <div class="exp-peek-body">
        <Show
          when={ready()}
          fallback={
            <Show
              when={model().kind === "loading"}
              fallback={
                <p class="exp-state-body">
                  {model().error || "Peek is unavailable."}
                </p>
              }
            >
              <LoadingState label="Loading peek…" />
            </Show>
          }
        >
          <TaskContentSections model={model} titleEditor={props.titleEditor} />
        </Show>
      </div>
      <Show when={!model().modal}>
        <div
          class="exp-peek-resize"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize peek"
          tabindex="0"
        />
      </Show>
    </section>
  );
}

export function PeekSurface(props) {
  const model = () => props.getModel();
  return (
    <Show when={model()}>
      {(current) => (
        <Show
          when={current().modal}
          fallback={<PeekPanel model={current} titleEditor={props.titleEditor} />}
        >
          <div class="exp-peek-layer">
            <div
              class="exp-scrim"
              aria-hidden="true"
              onClick={() => current().actions?.onClose?.()}
            />
            <PeekPanel model={current} titleEditor={props.titleEditor} />
          </div>
        </Show>
      )}
    </Show>
  );
}
