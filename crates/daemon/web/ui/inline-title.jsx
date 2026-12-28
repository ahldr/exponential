import { Show, createEffect } from "solid-js";
import { render } from "solid-js/web";
import { createInertBinder } from "./primitives.jsx";
import { withDocumentWindow } from "./globals.js";

export function TitleInput(props) {
  const model = () => props.getModel() || {};
  let input;
  const bindInert = createInertBinder(() => Boolean(props.getInert?.()));

  createEffect(() => {
    const current = model();
    if (!input) return;
    const inline = current.context === "inline";
    input.className = inline ? "exp-input exp-title-input" : "exp-input";
    const busy = Boolean(current.busy);
    input.disabled = !inline && Boolean(current.disabled);
    input.readOnly = inline && Boolean(current.locked);
    if (input.readOnly) input.setAttribute("readonly", "");
    else input.removeAttribute("readonly");
    input.setAttribute("data-pending", String(busy));
    input.setAttribute("aria-busy", String(busy));
    if (inline) {
      input.setAttribute("data-inline-title-editor", "true");
      input.setAttribute("data-node-id", current.nodeId || "");
      input.setAttribute("data-surface", current.surface || "");
      input.setAttribute("aria-label", "Edit title");
      input.setAttribute("aria-disabled", String(Boolean(current.locked)));
    } else {
      input.removeAttribute("data-inline-title-editor");
      input.removeAttribute("data-node-id");
      input.removeAttribute("data-surface");
      input.removeAttribute("aria-label");
      input.removeAttribute("aria-disabled");
    }
  });

  createEffect(() => {
    const draft = String(model().draft || "");
    if (input && input.value !== draft) input.value = draft;
  });

  return (
    <input
      ref={(node) => {
        input = node;
        bindInert(node);
        props.onInputRef?.(node);
      }}
      id="edit-title"
      class="exp-input"
      type="text"
      autocomplete="off"
      aria-describedby="edit-status"
      onInput={(event) => props.onInput?.(event.currentTarget.value, event.currentTarget)}
      onKeyUp={(event) => props.onCapture?.(event.currentTarget)}
      onSelect={(event) => props.onCapture?.(event.currentTarget)}
      onClick={(event) => props.onCapture?.(event.currentTarget)}
    />
  );
}

export function InlineTitleEditor(props) {
  const model = () => props.getModel() || {};
  const bindInert = createInertBinder(() => Boolean(props.getInert?.()));

  return (
    <div
      class="exp-inline-title-editor"
      data-inline-title-editor="true"
      data-node-id={model().nodeId || ""}
      data-surface={model().surface || ""}
      role="group"
      aria-label="Edit title"
      data-pending={String(Boolean(model().pending || model().awaitingRefresh))}
      aria-busy={String(Boolean(model().pending || model().awaitingRefresh))}
      data-feedback-phase={model().phase || ""}
    >
      <span data-title-input-slot class="exp-title-input-slot">
        <Show when={props.getInputModel}>
          <TitleInput
            getModel={props.getInputModel}
            getInert={props.getInert}
            onInput={props.onInput}
            onCapture={props.onCapture}
            onInputRef={props.onInputRef}
          />
        </Show>
      </span>
      <div class="exp-inline-title-feedback">
        <span
          class="exp-inline-title-status"
          role={model().reloadOffer ? "alert" : "status"}
          aria-live="polite"
          data-feedback-phase={model().phase || ""}
        >
          {model().statusText || ""}
        </span>
        <button
          ref={(node) => bindInert(node)}
          type="button"
          class="exp-btn exp-btn-ghost exp-btn-sm exp-inline-title-reload"
          data-title-action="reload"
          title="Reload the authoritative vault and keep this draft"
          hidden={!model().reloadOffer}
          onClick={() => props.onReload?.()}
        >
          Reload latest
        </button>
        <button
          ref={(node) => bindInert(node)}
          type="button"
          class="exp-btn exp-btn-ghost exp-btn-sm exp-inline-title-copy"
          data-title-action="copy-mine"
          title="Copy my draft text"
          hidden={!model().reloadOffer}
          onClick={() => props.onCopyMine?.()}
        >
          Copy mine
        </button>
      </div>
    </div>
  );
}

export function TitleEditPanel(props) {
  const model = () => props.getModel() || {};
  const bindInert = createInertBinder(() => Boolean(props.getInert?.()));

  return (
    <section
      ref={(node) => bindInert(node)}
      id="edit-panel"
      class="exp-detail exp-edit-panel"
      aria-label="Edit title"
      hidden={Boolean(model().hidden)}
      data-pending={String(Boolean(model().pending || model().awaitingRefresh))}
      aria-busy={String(Boolean(model().pending || model().awaitingRefresh))}
    >
      <header class="exp-detail-header">
        <h2 class="exp-detail-heading">Edit selected title</h2>
        <p id="selection-label" class="exp-detail-meta">
          {model().selectionLabel || ""}
        </p>
      </header>
      <div class="exp-detail-body">
        <div class="exp-field">
          <label for="edit-title" class="exp-field-label">
            Title
          </label>
          <span
            data-title-input-slot
            class="exp-title-input-slot"
            ref={(node) => props.onInputHomeRef?.(node)}
          >
            <TitleInput
              getModel={() => props.getInputModel?.()}
              getInert={props.getInert}
              onInput={props.onInput}
              onCapture={props.onCapture}
              onInputRef={props.onInputRef}
            />
          </span>
          <p
            id="edit-status"
            class="exp-field-hint"
            role="status"
            data-feedback-phase={model().phase || ""}
          >
            {model().statusText || ""}
          </p>
        </div>
        <div class="exp-form-actions">
          <button
            ref={(node) => bindInert(node)}
            id="save-title"
            class="exp-btn exp-btn-primary"
            type="button"
            disabled={Boolean(model().saveDisabled)}
            data-pending={String(Boolean(model().pending || model().awaitingRefresh))}
            aria-busy={String(Boolean(model().pending || model().awaitingRefresh))}
            onClick={() => props.onSave?.()}
          >
            Save title
          </button>
        </div>
      </div>
    </section>
  );
}

export function createInlineTitleMount(options) {
  const config = options || {};
  const host = config.document.createElement("div");
  host.className = "exp-inline-title-host";
  const disposeRoot = withDocumentWindow(
    config.document,
    config.document.defaultView || null,
    () =>
      render(
        () => (
          <InlineTitleEditor
            getModel={config.getModel}
            getInert={config.getInert}
            onReload={config.onReload}
            onCopyMine={config.onCopyMine}
          />
        ),
        host
      )
  );
  const root = host.firstElementChild;
  let disposed = false;
  return {
    root,
    dispose() {
      if (disposed) return;
      disposed = true;
      disposeRoot();
      if (root && root.parentNode) root.parentNode.removeChild(root);
    },
  };
}
