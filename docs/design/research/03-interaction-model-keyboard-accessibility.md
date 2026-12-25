# 03. Interaction model, keyboard and accessibility

Research appendix; `docs/frontend-design.md` is normative.

**Status:** Research specification for a web-first frontend. Not yet an accepted ADR.
**Date:** 2026-12-24.
**Scope:** Desktop browser first; pointer, keyboard, touch and assistive-technology parity; local service and offline constraints; Org v1 workflow.

Supplements: [03b — keyboard shortcuts and command palette](03b-keyboard-shortcuts-and-command-palette.md) and [03c — editing, accessibility, state and tests](03c-editing-accessibility-state-tests.md). Where bindings conflict, 03b wins; 03c covers editing, feedback and test detail.

Related decisions: [ADR 0004](../../adr/0004-immediate-mode-gui.md), [ADR 0005](../../adr/0005-command-driven-interaction.md), [ADR 0006](../../adr/0006-external-synchronisation.md), [ADR 0007](../../adr/0007-agent-interfaces.md), [ADR 0009](../../adr/0009-progressive-org-schema.md), [ADR 0011](../../adr/0011-retain-move-journals.md), [ADR 0012](../../adr/0012-fence-uncertain-rpc-retries.md), the [Org schema v1](../../org-schema.md), and [UI verification](../../ui-verification.md).

## 0. Evidence, baseline and constraints

### 0.1 Research inputs

The interaction proposals below combine:

- Public documentation, product behavior notes and 2019–2026 changelog entries from the benchmark issue tracker for command menus, keyboard shortcuts, selection, inline editing, drafts, peeking, undo, notifications, search, board layout, filters and display options. Relevant observed behaviors are listed in section 2.7. The benchmark is never named or linked in this document.
- WAI-ARIA Authoring Practices for comboboxes, listboxes, trees, menus, toolbars, modal dialogs and keyboard-interface focus management; WCAG 2.2 AA (focus visible, focus not obscured, target size, contrast, reflow, text spacing, reduced motion, error identification, name/role/value, status messages).
- Platform IME behavior: composition events, dead keys, `isComposing`, `keyCode 229`, browser composition-commit ordering, AltGr on Windows and Option-generated glyphs on macOS.
- The repository's local-first invariants: Org files are authoritative; mutations are revision-checked and retry-keyed; invalidations are not change logs; local drafts must not be mistaken for committed vault state.

No external URLs are included here by design. Product names are abstracted so downstream documents can compare behavior without copying interface copy.

### 0.2 Current web preview baseline

The existing browser preview in `crates/daemon/web/app.js`, `crates/daemon/web/index.html`, `crates/daemon/web/app.css`, `crates/daemon/web/app.test.js` and `crates/daemon/tests/web.rs` provides:

- A connection form, status line (`role="status"`), stale alert (`role="alert"`), vault label, view tab list, view heading/query and node list with full-row `<button>` elements using `aria-pressed` for single selection.
- Click-only selection and view switching; no application keyboard shortcuts, roving focus, `aria-activedescendant`, selection checkbox semantics, context menus, command palette, inline editing, undo, focus restoration or keyboard accessibility tests.
- An edit panel that appears only when editing is enabled, the snapshot provides a retry scope, and the selected node has an Org `ID`. Title saves send a fresh retry key, the exact file revision, the selected ID and the title, then re-fetch the snapshot.
- Explicit stale handling: polling can detect a changed vault revision or changed local date, but does not silently replace visible data. A stale view keeps its content and requires an explicit Reload. Failed Reload retains the draft and last data.
- Explicit error handling: `-32003` stale conflict, `-32004` retry conflict and `-32007` uncertain outcome each mark the view stale where required; a network failure during save is treated as uncertain and is never auto-retried.
- A three-second reachability probe that only updates connection state and never replaces stale views or clears staleness.
- Safe DOM construction without `innerHTML`; Org text is inserted as text.
- Tests for safe DOM construction, edit gating, revision-confirmed save-then-reload, stale conflict, failed reload retention, disconnect probing, external-change detection and empty views.

### 0.3 Gaps this specification resolves

1. **Identity:** Current selection keying by `path + byte_start` changes when edits shift bytes. Durable selection, active cursor, drafts, focus restoration and undo targets must use Org `ID` for managed nodes, then a stable source reference only for unmanaged nodes, and a non-persisted temporary ID for unsaved drafts. Never synthesize an official Org ID on the client for a managed node.
2. **Re-render focus loss:** `renderView()` rebuilds DOM nodes, losing focused controls. Updates must reconcile keyed elements and restore DOM focus, active cursor, selection, scroll and IME state explicitly.
3. **Mode separation:** Selection, keyboard cursor, hover highlight, DOM focus, editing and overlays are currently conflated. Section 1 separates them.
4. **Keyboard and assistive technology:** No application shortcut engine, command registry, multi-select semantics, focus management, live-region policy or target-size/contrast rules exist yet.
5. **Mutation honesty:** Pending display must coexist with revision checks, retry receipts and uncertain-outcome fencing. The authoritative snapshot is never optimistically mutated before a revision-confirmed response and refresh; section 4.9 classifies what can be shown pending and what must remain blocked.
6. **Draft preservation:** The baseline preserves a draft across a failed save or stale reload in the current panel, but re-rendering an active snapshot must never overwrite a dirty draft. Section 4.11 defines device-local draft recovery.

### 0.4 Non-goals and boundaries

- Single user only. No team mentions, assignment to other people, subscriptions, shared views, comments from others, roles, billing or executable plugins. Commands for those capabilities are absent, not stubbed with misleading local behavior. If an optional owner/assignee field ever exists in a vault, its picker is capability-gated (section 2.6).
- Org text is data. Rendered notes never execute Org source blocks, file-local variables, links as scripts or embedded HTML.
- Sync stays in Git or file sync. The browser does not implement a second replication model; it surfaces revision conflicts and stale state.
- Modal-editor feature depth beyond the accepted navigation subset remains an adapter choice. The web binding map is complete for stated workflows but is not a requirement to implement modal editor macros or Ex commands in the browser.

## 1. Interaction model

### 1.1 State dimensions and terms

The UI must model these independently. Combining any two into one variable causes selection loss, accidental bulk actions or focus bugs.

| Term | Definition | Persistence |
| --- | --- | --- |
| DOM focus | `document.activeElement`; exactly one element receives native keyboard events. | Per session; restored explicitly across overlays and re-renders. |
| Keyboard cursor (`activeId`) | The item currently targeted by view navigation keys and by the active-descendant/roving focus pattern. | Per view; remembered by item ID for the session. |
| Hover target | The row/card under a fine pointer. Visual hover only; never changes `activeId`, selection or focus. | Transient. |
| Selection (`selectedIds`) | Explicit set of item IDs for bulk actions. Independent of `activeId`. | Cleared on view/filter change; pruned or preserved by ID on reload as specified in 7.2. |
| Selection anchor | ID used for range selection; separate from `activeId` when the user extends from a fixed anchor. | Valid only while selection is non-empty. |
| Mode | Global interaction mode: Normal, Visual, Edit, Command-line, or a modal overlay (palette, help, detail, confirm). | Derived from focus owner and overlay stack. |
| Overlay/layer stack | Ordered stack of transient surfaces: peek, context menu, anchored picker, command palette, detail dialog, confirm alert. Only topmost layer consumes keys. | Explicit push/pop with stored return focus. |
| View snapshot | Authoritative revisioned data loaded from the service, with `fresh`, `stale`, `disconnected`, `read-only` and `reloading` flags. | Held in memory; old content retained while stale. |
| Draft | User-edited field value not yet committed to the vault. | Stored device-locally outside the vault; cleared only on confirmed commit or explicit discard. |
| Command | Named domain or client operation with stable ID, argument schema, capability check, enabled check, announcement and undo metadata. | Registered centrally; UI adapters bind inputs to command IDs. |

### 1.2 Modes

| Mode | Entry | What keys do | Exit |
| --- | --- | --- | --- |
| Normal | Default for views and detail root | Single-key/sequence shortcuts, `j/k/h/l`, quick actions, selection commands. Printable keys are never inserted into documents. | `e`/`i`, `c`, `:`, `Mod+K`, opening detail, quick-open, or moving focus into a native field/control. |
| Visual | `v` from Normal | Motions extend a contiguous range from the anchor and `Shift+J/K` extends range; action keys apply to the range and return to Normal with the selected set retained; `v` or `Esc` cancels. In Normal manual order `Shift+J/K` instead reorders the active row. | Any non-motion action, `Esc`, `v`, view/filter change, focus leaving the view. |
| Edit | `i` on title, click/keyboard into a field, `c` composer, inline create | Native text editing owns all printable input, IME composition, selection, clipboard and undo/redo. Only composition-safe control chords (`Mod+K`, `Mod+Enter`, `Esc`) are eligible; Normal single keys are off. | Commit, cancel, blur, or layer change per section 4. |
| Command-line | `:` from Normal view surface | A one-line command editor with completion. Typed characters edit the line; `Tab` completes/cycles; `Enter` runs a named client command; `Esc` cancels. | Execute or cancel. It is not a raw shell or file-code evaluator. |
| Palette | `Mod+K`, or pointer selection of a palette/picker trigger | An input owns text input; arrows move the active option; `Enter` executes; `Esc` pops a nested page or closes; `Tab` reaches footer/close controls inside the dialog. Single-letter Normal shortcuts are off. | Command, close, or replacement layer. |
| Detail dialog | `Enter` or primary row click | Focus starts on the dialog heading. Tab traverses real controls. When focus is on the dialog's Normal surface, task quick actions work as in Normal; native controls and editors keep their own keys. | Close, deletion, or replacement by another dialog. |
| Peek / hover preview | `Space` toggle (alias `p` hold/tap) or pointer peek button | Read-only preview. Keyboard cursor navigation still retargets a keyboard-opened peek; any command opens its own layer and closes peek first. | `Space`, `Esc`, pointer leave, scroll, layer open, item removal. |
| Drag | Pointer/touch drag on a handle/card | Pointer owns movement; `Esc` cancels. No Normal shortcuts except cancel. | Drop, cancel, focus loss, window blur. |
| Help | `?` | Dialog with searchable shortcut reference and remap entry. Focus trap; search input owns typing. | `Esc`, close button, or opening a remap dialog. |

Mode is shown in a persistent, low-noise indicator with text, not color alone: `NORMAL`, `VISUAL 3`, `EDIT`, `COMMAND`, plus pending sequence/count (for example `g…`, `3`). The mode indicator is not a live region for every keystroke; pending prefixes are announced through the active surface or a dedicated debounced polite hint after 350 ms.

### 1.3 Input dispatch precedence

Keyboard handling is a single capture pipeline. No widget-local `keydown` handler may independently fire a shortcut.

1. **Native text and IME protection.** If the target is editable (`input`, `textarea`, `contenteditable`, select, or an open native text control), or an IME composition is active, or the event is a dead/process key, stop application shortcut dispatch. Let the browser/IME process it. Only explicit field handlers may observe keys to implement commit/cancel/palette rules, and they never swallow printable characters, arrows, Home/End, `Mod+A/C/V/X/Z`, or composition keys.
2. **Global modal layer.** If an overlay layer is open, route keys only to the top layer's handler. Background keymaps are inactive. Nested layers (picker above detail, confirm above form) resolve in LIFO order.
3. **Pending sequence/count.** If a sequence prefix or count is pending on the current mode owner, resolve the next chord against that sequence first; `Esc` cancels it; invalid continuation cancels without executing the first chord.
4. **Mode-owner shortcut map.** Only when focus is on a designated Normal surface (view composite container, outline tree, detail heading/body, or mode-owned board container) resolve Normal/Visual shortcuts in scope order: overlay > selection/context > view > global.
5. **Native control behavior.** If focus is on a native button, link, summary, checkbox, radio, select or editor, Space/Enter/arrows/Tab keep native behavior unless a documented field or overlay handler owns the key. Single-character Normal commands are suspended. `Mod+K` remains available when not composing, because it must never lose access to navigation.
6. **No match:** do not call `preventDefault()`. This keeps browser find, zoom, tab switching, address bar, back/forward, refresh and assistive-technology commands intact except for the explicit, minimal list in section 2.5.

Always check `event.defaultPrevented` before acting. Dispatch only on `keydown`; `keyup` is used only for hold semantics such as Peek and modifier release cleanup. Never synthesize a command from `keypress` or keyCode alone.

### 1.4 Focus, active cursor and selection

- **DOM focus** is the single active element. Composite views keep DOM focus on the composite container and expose the active item with `aria-activedescendant` (list and board listboxes), or use roving `tabindex` on treeitems (outline) as defined in 6.2.
- **Active cursor** is shown with a clearly visible cursor treatment on the item (2 px outline/rail plus subtle surface change). It is not `aria-selected` and is not a checkbox check.
- **Selection** is shown with a filled checkbox and tinted row/card plus checkmark shape. `aria-selected="true"` marks only selected options. Hoisting or hover tint is not selection.
- **Hover** may show a background tint and reveal pointer action buttons. It never moves `activeId`, never changes `selectedIds`, never opens detail by itself, and never causes scroll-to-selection.
- **Quick-action target resolution:** if `selectedIds` is non-empty, actions from Normal keys, the bulk toolbar, command palette quick actions, and selection context menus apply to all selected items in visible order. If selection is empty, actions apply to `activeId`. Never silently mix selected and unselected targets. The picker/confirm title states the target count and names the active item when count is one.
- **Context-menu target rule:** right-click or `Shift+F10`/`ContextMenu` on a selected item keeps the full selection and opens bulk actions. Opening it on an unselected item replaces selection with that item, makes it active, and shows single-item actions. This removes ambiguity between pointer row and selection set.
- **Navigation does not clear selection:** moving `activeId` with `j/k/h/l` preserves an existing selection. `Esc` clears selection explicitly (section 1.5). This supports acting on several tasks while inspecting another.
- **Focus entering a view:** if the view has a remembered active ID still visible, focus it; otherwise focus the first visible selectable item. If the view is empty, focus the view container/heading with an appropriate label, not `body`.
- **Focus leaving a view:** `activeId` and selection persist unless a rule clears them. On return, active is restored by ID.
- **Focus ring vs active cursor vs selection:** all three can coincide and must still be distinguishable in grayscale and forced-colors mode. DOM focus ring applies to the actual focused element; when DOM focus is on a listbox container, the active option gets the visible cursor ring as the focus visual.

### 1.5 Escape resolution

`Esc` is a stack operation, never a global "close everything." Resolve exactly one step per keydown in this order:

1. **IME composition active:** the browser/IME cancels the composition. The app does nothing and must not leave Edit or close a dialog.
2. **Top overlay layer open:** the top layer consumes `Esc`. Nested palette/picker pages pop one page and discard staged changes; root palette/picker closes; confirm cancels; context menu closes; help closes; detail closes per section 5.8; peek closes. Do not continue to lower layers.
3. **Drag in progress:** cancel drag, restore focus and suppress the post-drag click.
4. **Inline editor active (no overlay):** cancel/exit according to section 4.2 and 4.11. For a dirty title, revert visible value while keeping a recoverable local draft. For a multiline editor, preserve the local draft and exit editing.
5. **Pending sequence or count:** clear it and stay in Normal. Announce nothing in the middle of fast typing; show cleared mode indicator.
6. **Find/filter field focused:** first `Esc` clears the query, closes the search control, restores the pre-filter active item and selection, and returns focus to the view. If already empty, closes the field.
7. **Visual mode:** cancel the range, clear its selection, return to Normal, retain active item.
8. **Selection non-empty in Normal:** clear selection, keep `activeId`, stay Normal, announce "Selection cleared."
9. **Detail root in Normal with no overlays/editing:** close detail and restore list focus (unless a pending save requires settlement; section 7.5).
10. **Otherwise:** no-op. Do not blur the last focused element to `body` as an Escape side effect.

When focus is on a native control inside a modal, the top layer's handler still owns `Esc` unless a field/picker handler consumes it first. A prevented event is never processed twice.

### 1.6 Focus restoration

Maintain a layer stack of return targets using durable locators, not raw DOM nodes:

```text
ReturnTarget = { surface, viewId, itemId | triggerId | fieldId, fallbackOrder: [next, previous, first, heading, primaryButton] }
```

Rules:

- **Palette/picker close:** restore focus to the control that opened it (visible toolbar button, property button, search button). If opened by keyboard from the view composite, restore focus to the composite with the same `activeId` or its replacement.
- **Palette command changes view:** focus enters the destination view at its restored/first active item (or empty-state action button if no items), not the removed palette input.
- **Detail close:** restore focus to the originating row/card by ID. If it no longer exists, focus the next item in prior visual order, else the previous, else the view container/empty-state primary action.
- **Destructive removal:** after deletion/archive removes items from the current view, focus the next item after the highest removed index, else the previous item, else the view's empty-state action or New task button. Never focus `body`.
- **Confirm cancel:** focus returns to the button that opened the confirm, unless a picker page was replaced; then to the picker input.
- **Context menu close:** restore focus to the invoking item or trigger; clicking outside moves focus to the clicked target only if it is focusable, otherwise returns to the active row.
- **Undo/redo:** navigate to the originating view, restore the command's affected selection IDs that still exist, and focus the first restored item. If the view is no longer available, focus the first view and announce where the undo landed.
- **Toast dismissal:** auto-dismiss never removes a focused toast. If the Undo button was activated and focus would be lost, move focus to the restored item(s) or the view.
- **Refresh/reload:** restore active ID and selected IDs by durable identity; preserve scroll position anchored to the active item where possible. Removed IDs trigger neighbor fallback for active and pruning for selection.
- **Modal stack pop:** focus returns to the layer directly beneath, or to the original trigger when closing the last layer. No focus may land on an inert/background element.
- Restore focus after the DOM commit in the same user-visible frame. If the locator is not present yet (async render), retry once on the next animation frame, then use the documented fallback.

### 1.7 Mouse, touch and keyboard parity

Every operation reachable by pointer/touch must be reachable by keyboard and vice versa. Equivalent inputs dispatch the same command ID with the same arguments.

| Operation | Keyboard | Pointer | Touch |
| --- | --- | --- | --- |
| Open task | `Enter` on active row/card | Primary click row/card (excluding checkbox/handle) | Tap row/card |
| Peek | `Space` (alias `p` hold/tap) | Hover intent (preference, fine pointer) or visible preview button; click preview opens detail | Explicit preview button; never depend on hover |
| Toggle selection | `x` toggle; `Shift+X` range; `v` + motion; `Mod+A` | Checkbox hit target; `Shift+click` range; `Mod+click` toggle | Checkbox target in selection mode; toolbar Select all; no modifier required |
| Quick actions | `s` state, `p` priority, `t` tags, `Shift+D` deadline, `S` scheduled, `Shift+E` effort, `m …` modify/move | Property control click; row/card overflow button; context menu | Always-visible overflow button or selection toolbar; bottom sheet pickers |
| Reorder | Normal manual order: `Shift+J/K` within a group/column, board `Shift+H/L` across visible columns; palette top/bottom | Drag handle/card drag | Long-press drag handle after 300 ms, or Move picker; never drag-only |
| Context menu | `Shift+F10` or `ContextMenu`; visible overflow button | Right-click or overflow button | Overflow button; long-press may open same menu |
| Scroll | PageUp/PageDown moves cursor when composite owns keys; arrow/page scrolling when focus is outside composites | Wheel/trackpad; never changes active or selection | Touch pan; never changes active or selection |
| Close/cancel | `Esc` stack | Close button, click outside for non-modal layers | Close button, swipe-down optional only as extra affordance |

Pointer and touch specifics:

- **Row click opens detail.** Selection uses the checkbox or modifier-click so browsing does not require entering a selection mode. Clicking the checkbox or modifier-clicking row focuses the composite, sets active to that row, and does not open detail.
- **Checkbox hit area:** visually about 16–18 px, with a minimum 24×24 px pointer target and 44×44 px touch target implemented by padding/pseudo-element. It is presentational inside the option; accessible selection state lives on the option.
- **Hover never gates functionality.** Every hover-revealed control also appears on focus, on the selected state, or in a persistent overflow button, and is always reachable on touch.
- **Hover intent and scrolling:** moving the pointer over rows never scrolls. Manual wheel/touch scrolling is independent of `activeId`; scrolling does not select, open detail, move the cursor or open hover preview.
- **Pointer focus:** clicking a row sets `activeId` and opens detail. When detail closes, the composite gets DOM focus at that row. Checkbox click does not open detail.
- **Touch selection:** touch UIs expose a persistent "Select" mode control or per-row checkbox. Entering it shows checkboxes and a bottom selection bar. Tapping rows toggles selection without opening detail while selection mode is active; an explicit Done/Cancel exits. `Select all` selects all currently visible selectable items. This makes multi-select possible without Shift or long-press gestures.
- **Soft keyboard:** focus scrolls the field into view with `scroll-padding` for the visual viewport; open pickers do not dismiss the keyboard unexpectedly; closing a sheet never leaves focus on a hidden element; Enter in single-line fields follows commit rules, Enter in multiline notes inserts a newline, and `Mod+Enter` or the explicit button submits.
- **Drag handles:** at least 24×24 px pointer target and 44×44 px touch target, visible on touch and on focus; drag is never the only path to reorder or regroup.

### 1.8 Selection, bulk actions and targets

- **Selectable items:** task nodes (workflow keywords) rendered as options/cards; outline treeitems include actionable and structural nodes according to what the view allows. Group headers and column headers are not selectable items. File-level notes are not selectable unless the view treats them as work.
- **Bulk target capture:** invoking an action captures the ordered target IDs and the snapshot revision at invocation. Before sending the mutation, revalidate that every target still exists in fresh data, is writable, and satisfies the command's capability. If a target disappeared or became stale, do not partially send a stale subset; refresh the picker/preview and announce what changed.
- **Bulk picker display:** title includes count and target summary: "Set status for 3 tasks." For mixed property values, show "Mixed" with a distinct mixed-state marker; choosing a value sets it on every target. For tag add/remove, show explicit staged deltas (for example "Adds `bug` to 3; removes `old` from 1") before Apply.
- **Bulk preview requirements:** destructive or structural operations require an explicit preview/confirm step: delete, archive when it changes visibility, cross-file move/refile, parent change, and operations that drop inherited tags or planning data. Preview lists affected count, item titles (expandable), destination file/heading or status, warnings (for example unsupported workflow declarations, duplicate IDs, ancestor/descendant target conflicts, blocked cycles), and the resulting focus fallback. Plain single-field bulk changes to status, priority, local tags, schedule, deadline and effort use the picker plus undo toast when reversible.
- **Mixed-value semantics:** removing a tag from a mixed selection removes only local occurrences; inherited tags are shown as inherited and cannot be removed from a child. Setting priority/status overwrites each target's current value; undo restores each target's prior value, not one shared value.
- **Nested targets:** if both an ancestor and its descendant are selected for a move or depth change, block with an actionable explanation ("Remove either the parent or its sub-task") rather than silently deduplicating. If archive selection includes an archived item, it is a no-op for that item and reported as skipped.
- **Order:** preserve view order (columns left-to-right, cards top-to-bottom; outline depth-first visible order) for stable previews, execution, announcements and undo.
- **Pending selection:** a batch command freezes new mutating commands on the same targets until terminal, marks pending rows without shifting layout, and keeps selection. Navigation and scrolling stay usable. On known failure, failed items remain selected for review; succeeded items keep their confirmed state. On uncertain outcome, the affected targets stay visibly pending/unverified and all retry is blocked until reload and inspection.

### 1.9 No-op and edge rules for navigation

- At list first/last item, `k`/`j` clamp without wrapping and without animation; screen readers already hear position via option setsize/posinset. `Home`/`End` go to first/last selectable item of the current group/column; `gg`/`G` go to first/last in the whole view; counts clamp to bounds.
- Counts: digits `1`–`9` start or extend a count; `0` extends an existing count; digits are not part of a command and show in the mode indicator. Counts apply to `j`, `k`, `h`, `l`, `gg`, `G`, `>>`, `<<`, and column moves. A count before a non-count-aware command is ignored by that command (it executes once) and cleared. A count before `Esc` is cleared with `Esc`.
- `j/k` in board stay in the active column; `h/l` move across visible columns and preserve row ordinal with clamp. Collapsed columns are not traversed.
- Changing view, filter, search query or grouping clears selection and exits Visual, unless the change is a background reload (which prunes selection by ID). Changing sort/layout preserves `activeId` if it remains visible and clears Visual; selection is retained only if the items remain visible, otherwise pruned with announcement.
- Opening an anchored picker, command palette, context menu, drag or detail closes Peek first. Opening a modal makes the background inert and suspends Normal shortcuts there.
- A command that is in scope but disabled consumes its chord and announces the reason in a polite status message (for example "Cannot save while the vault is stale"). It never opens a modal error. A command unavailable by capability is absent from keymaps unless a user explicitly bound it; then it announces unavailability.
