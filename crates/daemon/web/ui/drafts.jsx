import { For, Show } from "solid-js";

function DraftCompare(props) {
  const compare = () => props.model() || null;
  const draft = () => compare();
  return (
    <div
      id="draft-compare"
      class="exp-draft-compare"
      role="region"
      aria-label="Draft comparison"
      hidden={!draft()}
    >
      <Show when={draft()}>
        {(item) => (
          <>
            <div class="exp-draft-compare-header">
              <strong>Compare draft with current vault</strong>
              <button
                type="button"
                class="exp-btn exp-btn-ghost exp-btn-sm"
                data-draft-action="close-compare"
                onClick={() =>
                  props.actions.onDraftAction?.("close-compare", item().id)
                }
              >
                Close
              </button>
            </div>
            <Show when={item().stale}>
              <p class="exp-field-hint">
                This draft is based on an older revision and will not be applied
                automatically. Reload, then reapply explicitly, or discard/copy
                the text.
              </p>
            </Show>
            <Show when={item().offView}>
              <p class="exp-field-hint">
                This task is not loaded in the current view. Open the task to
                verify its revision before recovering the draft.
              </p>
            </Show>
            <Show when={(item().baseLines || []).length > 0}>
              <pre class="exp-draft-diff">
                {(item().baseLines || []).join("\n")}
              </pre>
            </Show>
            <p class="exp-draft-label">Local draft</p>
            <pre class="exp-draft-diff">{item().content}</pre>
            <Show when={item().edit}>
              <p class="exp-draft-label">{item().currentLabel}</p>
              <pre class="exp-draft-diff">{item().currentValue}</pre>
            </Show>
            <Show when={!item().edit}>
              <Show when={item().captureFieldsText}>
                <p class="exp-draft-label">Capture fields</p>
                <pre class="exp-draft-diff">{item().captureFieldsText}</pre>
              </Show>
              <p class="exp-field-hint">
                Capture drafts are local text only until the capture composer
                submits them explicitly.
              </p>
            </Show>
            <div class="exp-draft-actions">
              <button
                type="button"
                class="exp-btn exp-btn-secondary exp-btn-sm"
                data-draft-action="copy"
                onClick={() =>
                  props.actions.onDraftAction?.("copy", item().id)
                }
              >
                Copy text
              </button>
              <button
                type="button"
                class="exp-btn exp-btn-ghost exp-btn-sm"
                data-draft-action="discard"
                onClick={() =>
                  props.actions.onDraftAction?.("discard", item().id)
                }
              >
                Discard
              </button>
            </div>
          </>
        )}
      </Show>
    </div>
  );
}

export function DraftsSidebar(props) {
  const model = () => props.ui.drafts() || {};
  const storage = () => model().storage || {};
  return (
    <>
      <section
        id="drafts-section"
        class="exp-sidebar-section exp-draft-section"
        aria-labelledby="sidebar-drafts-label"
        hidden={!model().visible}
      >
        <h2
          id="sidebar-drafts-label"
          class="exp-overline exp-sidebar-heading"
        >
          Drafts
        </h2>
        <ul
          id="drafts-list"
          class="exp-draft-list"
          aria-label="Local drafts"
        >
          <For each={model().items || []}>
            {(item) => (
              <li
                class="exp-draft-item"
                data-draft-id={item.id}
                data-draft-kind={item.kind}
                data-draft-stale={String(Boolean(item.stale))}
                data-draft-status={item.status}
              >
                <span class="exp-draft-title">{item.summary}</span>
                <span class="exp-draft-state">{item.stateLabel}</span>
                <div class="exp-draft-actions">
                  <Show when={item.canRecover}>
                    <button
                      type="button"
                      class="exp-btn exp-btn-secondary exp-btn-sm"
                      data-draft-action="recover"
                      onClick={() =>
                        props.actions.onDraftAction?.("recover", item.id)
                      }
                    >
                      {item.kind === "capture" ? "Resume draft" : "Recover draft"}
                    </button>
                  </Show>
                  <Show when={item.canOpenTask}>
                    <button
                      type="button"
                      class="exp-btn exp-btn-secondary exp-btn-sm"
                      data-draft-action="open-task"
                      onClick={() =>
                        props.actions.onDraftAction?.("open-task", item.id)
                      }
                    >
                      Open task
                    </button>
                  </Show>
                  <Show when={item.canCompare}>
                    <button
                      type="button"
                      class="exp-btn exp-btn-ghost exp-btn-sm"
                      data-draft-action="compare"
                      onClick={() =>
                        props.actions.onDraftAction?.("compare", item.id)
                      }
                    >
                      Compare
                    </button>
                  </Show>
                  <button
                    type="button"
                    class="exp-btn exp-btn-ghost exp-btn-sm"
                    data-draft-action="copy"
                    onClick={() =>
                      props.actions.onDraftAction?.("copy", item.id)
                    }
                  >
                    Copy text
                  </button>
                  <button
                    type="button"
                    class="exp-btn exp-btn-ghost exp-btn-sm"
                    data-draft-action="discard"
                    onClick={() =>
                      props.actions.onDraftAction?.("discard", item.id)
                    }
                  >
                    Discard
                  </button>
                </div>
              </li>
            )}
          </For>
        </ul>
        <DraftCompare model={() => model().compare} actions={props.actions} />
      </section>
      <p
        id="draft-storage-status"
        class="exp-field-hint exp-draft-storage-status"
        role="status"
        hidden={Boolean(storage().hidden)}
      >
        {storage().text || ""}
      </p>
    </>
  );
}
