import { For, Match, Show, Switch, createEffect } from "solid-js";
import { ComposerDialog } from "./composer.jsx";

function BulkPreviewDetails(props) {
  const details = () => props.details || {};
  return (
    <div class="exp-bulk-preview">
      <p class="exp-bulk-summary" role="status">
        {details().summaryText || ""}
      </p>
      <Show when={details().scopeText}>
        <p class="exp-field-hint exp-bulk-scope">{details().scopeText}</p>
      </Show>
      <Show when={details().revisionText}>
        <p class="exp-field-hint exp-bulk-revision">
          {details().revisionText}
        </p>
      </Show>
      <Show when={details().fallbackNote}>
        <p class="exp-field-hint exp-bulk-fallback-note">
          {details().fallbackNote}
        </p>
      </Show>
      <Show when={(details().warnings || []).length > 0}>
        <ul class="exp-bulk-warnings" role="list">
          <For each={details().warnings || []}>
            {(warning) => <li class="exp-field-error">{warning}</li>}
          </For>
        </ul>
      </Show>
      <details class="exp-bulk-targets">
        <summary>{details().targetsSummary || ""}</summary>
        <ul class="exp-bulk-target-list">
          <For each={details().targets || []}>
            {(item) => (
              <li
                class={`exp-bulk-target exp-bulk-target-${item.status}`}
                data-preview-status={item.status}
              >
                {item.line}
              </li>
            )}
          </For>
        </ul>
      </details>
      <div class="exp-bulk-files">
        <For each={details().files || []}>
          {(file) => (
            <section class="exp-bulk-file">
              <h3 class="exp-bulk-file-heading">{file.path}</h3>
              <p class="exp-field-hint exp-bulk-file-meta">{file.meta}</p>
              <Show when={file.itemRevisionsText}>
                <p class="exp-field-hint exp-bulk-file-item-revisions">
                  {file.itemRevisionsText}
                </p>
              </Show>
              <For each={file.hunks || []}>
                {(hunk) => (
                  <div
                    class="exp-bulk-hunk"
                    data-before-start={hunk.beforeStart}
                    data-before-end={hunk.beforeEnd}
                    data-item-id={hunk.itemId}
                  >
                    <p class="exp-field-hint exp-bulk-hunk-location">
                      {hunk.location}
                    </p>
                    <pre
                      class="exp-bulk-hunk-diff"
                      aria-label="Exact preview replacement"
                    >
                      {hunk.diff}
                    </pre>
                  </div>
                )}
              </For>
              <Show when={file.noHunksHint}>
                <p class="exp-field-hint">{file.noHunksHint}</p>
              </Show>
            </section>
          )}
        </For>
        <Show when={details().filesEmpty}>
          <p class="exp-field-hint">No files are affected by this preview.</p>
        </Show>
      </div>
    </div>
  );
}

function BulkDialog(props) {
  const m = () => props.model() || {};
  const actions = props.actions || {};
  let selectInput;
  let textInput;
  createEffect(() => {
    const value = String(m().inputValue || "");
    if (selectInput && selectInput.value !== value) selectInput.value = value;
  });
  createEffect(() => {
    const value = String(m().inputValue || "");
    if (textInput && textInput.value !== value) textInput.value = value;
  });
  return (
    <div class="exp-picker-layer">
      <div
        class="exp-scrim"
        aria-hidden="true"
        onClick={() => actions.onDialogScrim?.()}
      />
      <div
        id="bulk-dialog"
        class={"exp-picker exp-bulk-dialog" + (m().destructive ? " exp-bulk-destructive" : "")}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bulk-dialog-title"
        data-phase={m().phase || ""}
        data-action-id={m().actionId || ""}
      >
        <h2
          id="bulk-dialog-title"
          class="exp-detail-heading"
          tabindex="-1"
          data-focus-key="bulk:heading"
        >
          {m().title || ""}
        </h2>
        <Show when={m().phase !== "result" && m().statusMessage}>
          <p
            id="bulk-status-message"
            class="exp-field-error exp-bulk-status-message"
            role="alert"
            aria-live="assertive"
          >
            {m().statusMessage}
          </p>
        </Show>
        <Switch>
          <Match when={m().phase === "pick"}>
            <p class="exp-field-hint exp-bulk-current">
              {m().currentText || ""}
              <Show when={m().currentMixed}>
                <span class="exp-bulk-mixed"> · Mixed</span>
              </Show>
            </p>
            <label class="exp-field-label" for="bulk-input">
              {m().fieldLabel || ""}
            </label>
            <Show
              when={m().inputKind === "select"}
              fallback={
                <input
                  ref={(node) => (textInput = node)}
                  id="bulk-input"
                  class="exp-input exp-bulk-input"
                  type="text"
                  autocomplete="off"
                  spellcheck="false"
                  data-bulk-input={m().inputDataField || ""}
                  aria-label={m().inputAriaLabel || ""}
                  placeholder={m().inputPlaceholder || ""}
                  aria-describedby="bulk-input-error"
                  data-focus-key="bulk:input"
                  onInput={(event) =>
                    actions.onBulkInput?.(event.currentTarget.value)
                  }
                  onCompositionStart={() =>
                    actions.onBulkComposition?.("start", m().inputValue || "")
                  }
                  onCompositionUpdate={() =>
                    actions.onBulkComposition?.("update", m().inputValue || "")
                  }
                  onCompositionEnd={(event) =>
                    actions.onBulkComposition?.("end", event.currentTarget.value)
                  }
                  onKeyDown={(event) => actions.onBulkInputKeyDown?.(event)}
                />
              }
            >
              <select
                ref={(node) => (selectInput = node)}
                id="bulk-input"
                class="exp-input exp-bulk-input"
                data-bulk-input={m().inputDataField || ""}
                aria-label={m().inputAriaLabel || ""}
                aria-describedby="bulk-input-error"
                data-focus-key="bulk:input"
                onChange={(event) =>
                  actions.onBulkInput?.(event.currentTarget.value)
                }
                onCompositionStart={() =>
                  actions.onBulkComposition?.("start", m().inputValue || "")
                }
                onCompositionUpdate={() =>
                  actions.onBulkComposition?.("update", m().inputValue || "")
                }
                onCompositionEnd={(event) =>
                  actions.onBulkComposition?.("end", event.currentTarget.value)
                }
                onKeyDown={(event) => actions.onBulkInputKeyDown?.(event)}
              >
                <option value="" disabled>
                  {m().currentMixed
                    ? "Mixed — choose a value"
                    : "Choose a value"}
                </option>
                <For each={m().choices || []}>
                  {(choice) => (
                    <option value={choice.value}>{choice.label}</option>
                  )}
                </For>
              </select>
            </Show>
            <Show when={m().hint}>
              <p class="exp-field-hint">{m().hint}</p>
            </Show>
            <p
              id="bulk-input-error"
              class="exp-field-error"
              role="alert"
              hidden={!m().inputError}
            >
              {m().inputError || ""}
            </p>
            <div class="exp-form-actions exp-modal-actions">
              <button
                type="button"
                id="bulk-cancel"
                class="exp-btn exp-btn-secondary exp-btn-sm"
                data-focus-key="bulk:cancel"
                onClick={() => actions.onBulkClose?.()}
              >
                Cancel
              </button>
              <button
                type="button"
                id="bulk-preview-submit"
                class="exp-btn exp-btn-primary exp-btn-sm"
                data-focus-key="bulk:preview"
                onClick={() => actions.onBulkPreview?.()}
              >
                {m().previewLabel || ""}
              </button>
            </div>
          </Match>
          <Match when={m().phase === "previewing"}>
            <p class="exp-field-hint exp-bulk-reading">{m().readingText || ""}</p>
            <div class="exp-form-actions exp-modal-actions">
              <button
                type="button"
                id="bulk-cancel"
                class="exp-btn exp-btn-secondary exp-btn-sm"
                data-focus-key="bulk:cancel"
                onClick={() => actions.onBulkClose?.()}
              >
                Cancel
              </button>
            </div>
          </Match>
          <Match when={m().phase === "applying" || m().phase === "refreshing"}>
            <p class="exp-field-hint exp-bulk-reading">{m().readingText || ""}</p>
            <p class="exp-bulk-pending" role="status" aria-live="polite">
              {m().pendingText || ""}
            </p>
            <div class="exp-form-actions exp-modal-actions">
              <button
                type="button"
                id="bulk-apply"
                class="exp-btn exp-btn-primary exp-btn-sm"
                data-focus-key="bulk:apply"
                disabled
                data-pending="true"
                aria-busy="true"
                aria-disabled="true"
              >
                {m().applyLabel || ""}
              </button>
            </div>
          </Match>
          <Match when={m().phase === "preview" || m().phase === "stale"}>
            <Show when={m().phase === "stale" && !m().previewDetails}>
              <p class="exp-field-hint">
                The selection is preserved. Reload the latest vault bytes to
                compute a fresh exact preview; nothing was written.
              </p>
            </Show>
            <Show when={m().previewDetails}>
              <BulkPreviewDetails details={m().previewDetails} />
            </Show>
            <Show when={m().identity}>
              <div class="exp-bulk-identity">
                <p class="exp-field-hint exp-bulk-identity-summary">
                  {m().identity.summary}
                </p>
                <label class="exp-field-label" for="bulk-confirm-identity">
                  {m().identity.label}
                </label>
                <input
                  id="bulk-confirm-identity"
                  class="exp-bulk-identity-checkbox"
                  type="checkbox"
                  data-focus-key="bulk:confirm-identity"
                  checked={Boolean(m().identity.checked)}
                  onChange={(event) =>
                    actions.onBulkIdentity?.(Boolean(event.currentTarget.checked))
                  }
                />
              </div>
            </Show>
            <div class="exp-form-actions exp-modal-actions">
              <button
                type="button"
                id="bulk-cancel"
                class="exp-btn exp-btn-secondary exp-btn-sm"
                data-focus-key="bulk:cancel"
                onClick={() => actions.onBulkClose?.()}
              >
                Cancel
              </button>
              <Show when={m().phase === "stale"}>
                <button
                  type="button"
                  id="bulk-reload"
                  class="exp-btn exp-btn-primary exp-btn-sm"
                  data-focus-key="bulk:reload"
                  onClick={() => actions.onBulkReloadStale?.()}
                >
                  Reload latest
                </button>
              </Show>
              <Show when={m().phase === "preview"}>
                <Show when={m().showBack}>
                  <button
                    type="button"
                    id="bulk-back"
                    class="exp-btn exp-btn-ghost exp-btn-sm"
                    data-focus-key="bulk:back"
                    onClick={() => actions.onBulkBack?.()}
                  >
                    Back
                  </button>
                </Show>
                <button
                  type="button"
                  id="bulk-apply"
                  class="exp-btn exp-btn-primary exp-btn-sm exp-bulk-apply"
                  data-focus-key="bulk:apply"
                  data-reason={m().applyReason || ""}
                  disabled={Boolean(m().applyReason)}
                  aria-disabled={m().applyReason ? "true" : undefined}
                  title={m().applyReason || undefined}
                  aria-label={
                    m().applyReason
                      ? `${m().applyLabel} (${m().applyReason})`
                      : undefined
                  }
                  onClick={
                    m().applyReason ? undefined : () => actions.onBulkApply?.()
                  }
                >
                  {m().applyLabel || ""}
                </button>
              </Show>
            </div>
            <Show when={m().phase === "preview" && m().applyReason}>
              <p
                id="bulk-apply-reason"
                class="exp-field-hint exp-bulk-apply-reason"
                role="status"
              >
                {m().applyReason}
              </p>
            </Show>
          </Match>
          <Match when={m().phase === "result"}>
            <p
              class="exp-bulk-receipt-summary"
              role="status"
              aria-live="polite"
            >
              {m().receiptSummary || ""}
            </p>
            <Show when={m().resultAlert}>
              <p
                id="bulk-status-message"
                class="exp-field-error exp-bulk-status-message"
                role="alert"
                aria-live="assertive"
              >
                {m().resultAlert}
              </p>
            </Show>
            <ul
              class="exp-bulk-receipts"
              role="list"
              aria-label="Per-item batch receipts"
            >
              <For each={m().receipts || []}>
                {(receipt) => (
                  <li
                    class={`exp-bulk-receipt exp-bulk-receipt-${receipt.status}`}
                    data-receipt-status={receipt.status}
                    data-receipt-id={receipt.id}
                  >
                    {receipt.line}
                  </li>
                )}
              </For>
            </ul>
            <Show when={m().previewDetails}>
              <BulkPreviewDetails details={m().previewDetails} />
            </Show>
            <Show when={m().historyWarning}>
              <p
                id="bulk-history-warning"
                class="exp-field-error exp-bulk-history-warning"
                role="status"
              >
                {m().historyWarning}
              </p>
            </Show>
            <div class="exp-form-actions exp-modal-actions">
              <Show when={m().showReload}>
                <button
                  type="button"
                  id="bulk-reload"
                  class="exp-btn exp-btn-primary exp-btn-sm"
                  data-focus-key="bulk:reload"
                  onClick={() => actions.onBulkReloadResult?.()}
                >
                  Reload latest
                </button>
              </Show>
              <Show when={m().showUndo}>
                <button
                  type="button"
                  id="bulk-undo"
                  class="exp-btn exp-btn-ghost exp-btn-sm"
                  data-focus-key="bulk:undo"
                  onClick={() => actions.onBulkUndo?.()}
                >
                  Undo
                </button>
              </Show>
              <button
                type="button"
                id="bulk-close"
                class="exp-btn exp-btn-secondary exp-btn-sm"
                data-focus-key="bulk:close"
                onClick={() => actions.onBulkClose?.()}
              >
                Close
              </button>
            </div>
          </Match>
        </Switch>
      </div>
    </div>
  );
}

function SelectionDialog(props) {
  const m = () => props.model() || {};
  const actions = props.actions || {};
  return (
    <div class="exp-picker-layer">
      <div
        class="exp-scrim"
        aria-hidden="true"
        onClick={() => actions.onDialogScrim?.()}
      />
      <div
        id="selection-scope-dialog"
        class="exp-picker exp-bulk-dialog exp-selection-dialog"
        role="alertdialog"
        aria-modal="true"
        data-kind={m().selectionKind || ""}
        aria-labelledby={m().titleId || ""}
        aria-describedby={m().messageId || ""}
        data-width="460"
      >
        <h2 id={m().titleId || ""} class="exp-detail-heading">
          {m().heading || ""}
        </h2>
        <p id={m().messageId || ""} class="exp-field-hint">
          {m().message || ""}
        </p>
        <div class="exp-form-actions exp-modal-actions">
          <button
            type="button"
            id={m().cancelId || ""}
            class="exp-btn exp-btn-secondary exp-btn-sm"
            data-focus-key={m().cancelFocusKey || ""}
            onClick={() => actions.onSelectionConfirm?.(false)}
          >
            Cancel
          </button>
          <button
            type="button"
            id={m().acceptId || ""}
            class="exp-btn exp-btn-primary exp-btn-sm"
            data-focus-key={m().acceptFocusKey || ""}
            disabled={Boolean(m().busy)}
            aria-disabled={m().busy ? "true" : undefined}
            data-pending={m().busy ? "true" : undefined}
            aria-busy={m().busy ? "true" : undefined}
            onClick={
              m().busy
                ? undefined
                : () => actions.onSelectionConfirm?.(true)
            }
          >
            {m().acceptLabel || ""}
          </button>
        </div>
      </div>
    </div>
  );
}

function StructurePicker(props) {
  const m = () => props.model() || {};
  const actions = props.actions || {};
  let listEl;
  const move = (index, event) => {
    let next = null;
    const options = Array.from(
      listEl ? listEl.querySelectorAll(".exp-structure-option") : []
    );
    if (event.key === "ArrowDown") next = (index + 1) % options.length;
    else if (event.key === "ArrowUp") next = (index - 1 + options.length) % options.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = options.length - 1;
    if (next === null || options.length === 0) return;
    event.preventDefault?.();
    const target = options[next];
    if (target && typeof target.focus === "function") target.focus();
  };
  return (
    <div class="exp-picker-layer exp-structure-layer">
      <div
        class="exp-scrim"
        aria-hidden="true"
        onClick={() => actions.onDialogScrim?.()}
      />
      <div
        class="exp-picker exp-structure-picker"
        role="dialog"
        aria-modal="true"
        aria-label={m().heading || ""}
      >
        <div class="exp-display-header">
          <h2 class="exp-detail-heading">{m().heading || ""}</h2>
          <button
            type="button"
            class="exp-btn exp-btn-ghost exp-btn-sm exp-modal-close"
            data-focus-key="structure:close"
            onClick={() => actions.onDialogScrim?.()}
          >
            Close
          </button>
        </div>
        <div
          ref={(node) => (listEl = node)}
          class="exp-structure-options"
          role="listbox"
          aria-label={m().heading || ""}
        >
          <For each={m().options || []}>
            {(option, index) => (
              <button
                type="button"
                class="exp-btn exp-btn-ghost exp-btn-sm exp-structure-option"
                role="option"
                data-focus-key={`structure:option-${index()}`}
                data-structure-command={m().commandId || ""}
                onClick={() => actions.onStructureChoose?.(index())}
                onKeyDown={(event) => move(index(), event)}
              >
                {option.label}
              </button>
            )}
          </For>
        </div>
        <p class="exp-field-hint">
          Preview runs before applying. Esc closes without writing vault bytes.
        </p>
      </div>
    </div>
  );
}

function CompleteParentConfirm(props) {
  const m = () => props.model() || {};
  const actions = props.actions || {};
  const count = () => Number(m().count) || 0;
  const titles = () => Array.isArray(m().titles) ? m().titles : [];
  const moreCount = () => Math.max(0, count() - titles().length);
  return (
    <div class="exp-picker-layer">
      <div
        class="exp-scrim"
        aria-hidden="true"
        onClick={() => actions.onDialogScrim?.()}
      />
      <div
        class="exp-picker exp-confirm-dialog exp-complete-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="complete-confirm-title"
        aria-describedby="complete-confirm-message"
        data-width="400"
      >
        <h2 id="complete-confirm-title" class="exp-detail-heading">
          Complete parent task?
        </h2>
        <p id="complete-confirm-message" class="exp-field-hint">
          {`“${m().title || ""}” has ${count()} open sub-${count() === 1 ? "task" : "tasks"}. Completing this task changes only the parent; its sub-tasks stay open.`}
        </p>
        <Show when={titles().length > 0}>
          <ul class="exp-subtask-list exp-complete-confirm-subtasks">
            <For each={titles()}>
              {(title) => <li>{String(title)}</li>}
            </For>
            <Show when={moreCount() > 0}>
              <li class="exp-more-label">{`+${moreCount()} more`}</li>
            </Show>
          </ul>
        </Show>
        <div class="exp-form-actions exp-modal-actions">
          <button
            type="button"
            id="complete-parent-cancel"
            class="exp-btn exp-btn-secondary exp-btn-sm"
            data-focus-key="complete:cancel"
            onClick={() => actions.onCompleteConfirm?.(false)}
          >
            Cancel
          </button>
          <button
            type="button"
            id="complete-parent-confirm"
            class="exp-btn exp-btn-primary exp-btn-sm"
            data-focus-key="complete:confirm"
            onClick={() => actions.onCompleteConfirm?.(true)}
          >
            Complete parent
          </button>
        </div>
      </div>
    </div>
  );
}

function DeleteConfirm(props) {
  const m = () => props.model() || {};
  const actions = props.actions || {};
  return (
    <div class="exp-picker-layer">
      <div
        class="exp-scrim"
        aria-hidden="true"
        onClick={() => actions.onDialogScrim?.()}
      />
      <div
        class="exp-picker exp-confirm-dialog exp-delete-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-confirm-title"
        aria-describedby="delete-confirm-message"
        data-width="620"
      >
        <h2 id="delete-confirm-title" class="exp-detail-heading">
          {m().heading || ""}
        </h2>
        <p id="delete-confirm-message" class="exp-field-hint">
          {m().message || ""}
        </p>
        <Show when={m().warning}>
          <p
            class="exp-banner exp-banner-warning exp-delete-warning"
            role="status"
          >
            {m().warning}
          </p>
        </Show>
        <Show when={(m().previewFiles || []).length > 0}>
          <div class="exp-delete-preview" aria-label="Exact byte preview">
            <For each={m().previewFiles || []}>
              {(file) => (
                <>
                  <p class="exp-field-hint exp-delete-preview-path">
                    {file.pathText}
                  </p>
                  <For each={file.hunks || []}>
                    {(hunk) => (
                      <div class="exp-diff-hunk">
                        <pre
                          class="exp-diff-before"
                          aria-label="Removed bytes"
                        >
                          {hunk.before}
                        </pre>
                        <Show when={hunk.after}>
                          <pre class="exp-diff-after" aria-label="Added bytes">
                            {hunk.after}
                          </pre>
                        </Show>
                      </div>
                    )}
                  </For>
                </>
              )}
            </For>
          </div>
        </Show>
        <Show when={(m().deletedTitles || []).length > 0}>
          <ul class="exp-subtask-list exp-delete-list">
            <For each={m().deletedTitles || []}>
              {(title) => <li>{title}</li>}
            </For>
            <Show when={m().showMore}>
              <li class="exp-more-label">{`+${m().moreCount} more`}</li>
            </Show>
          </ul>
        </Show>
        <div class="exp-form-actions exp-modal-actions">
          <button
            type="button"
            id="delete-confirm-cancel"
            class="exp-btn exp-btn-secondary exp-btn-sm"
            data-focus-key="delete:cancel"
            onClick={() => actions.onDeleteConfirm?.(false)}
          >
            Cancel
          </button>
          <button
            type="button"
            id="delete-confirm-accept"
            class="exp-btn exp-btn-danger exp-btn-sm"
            data-focus-key="delete:confirm"
            onClick={() => actions.onDeleteConfirm?.(true)}
          >
            {m().acceptLabel || ""}
          </button>
        </div>
      </div>
    </div>
  );
}

export function DialogHost(props) {
  const model = () => props.ui.dialog() || null;
  const actions = props.actions || {};
  return (
    <Show when={model()}>
      {(current) => (
        <Switch>
          <Match when={current().kind === "composer"}>
            <ComposerDialog model={current} actions={actions} />
          </Match>
          <Match when={current().kind === "bulk"}>
            <BulkDialog model={current} actions={actions} />
          </Match>
          <Match when={current().kind === "selection"}>
            <SelectionDialog model={current} actions={actions} />
          </Match>
          <Match when={current().kind === "structure"}>
            <StructurePicker model={current} actions={actions} />
          </Match>
          <Match when={current().kind === "delete"}>
            <DeleteConfirm model={current} actions={actions} />
          </Match>
          <Match when={current().kind === "complete-parent"}>
            <CompleteParentConfirm model={current} actions={actions} />
          </Match>
        </Switch>
      )}
    </Show>
  );
}
