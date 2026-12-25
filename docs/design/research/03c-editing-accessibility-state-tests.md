# Editing, Accessibility, and State Tests

Research appendix; `docs/frontend-design.md` is normative.

Supplement to `03-interaction-model-keyboard-accessibility.md` (§0–1): mutation flows, accessible input, state transitions, verification. Assumes a local, single-user client with revision-confirmed writes (pending display only until confirmed) and asynchronous index refresh.

## 1. Editing, Forms, and Feedback

### 1.1 Inline Editors and Pickers

| Control | Trigger | Commit | Cancel | Notes |
|---|---|---|---|---|
| Title | `e` or double-click / Enter | Enter / `Mod+Enter` or valid blur | Esc | Single line; preserve meaningful inner spaces; dirty Esc restores value with recoverable draft |
| Status | `s` or pill | Select or Enter | Esc | Single-select listbox; current marked `aria-selected` |
| Priority | `p` or pill | Select or Enter | Esc | Ordered listbox, "None" first |
| Labels | `t` or pill | Enter on token, blur | Esc | Multi-select; type-to-filter; chips are buttons |
| Dates | `Shift+D` deadline / `S` scheduled or pill | Valid date + Enter | Esc | ISO and local forms; invalid stays open |
| Effort | `Shift+E` or pill | Select or Enter | Esc | Ordered listbox with unit labels |
| Property picker | property menu / command | Enter | Esc | Searchable; same contract as inline pickers |

Editors share one contract: a draft buffer separate from committed state. Empty title is invalid; editor stays open and announces the error. Pickers commit one change and restore focus to the invoking pill.

### 1.2 Draft, Dirty, Save, and Cancel
- Draft is local to the editor session; `dirty = draft !== original`.
- Single-line blur commits when valid; notes and multi-line body use explicit Save/`Mod+Enter`. Esc cancels and restores focus to trigger; a dirty single-line title restores the visible value while keeping a recoverable local draft, and dirty multi-line editors prompt Save draft / Discard / Keep editing. No confirmation for a cancelled clean draft.
- Notes use explicit Save/Cancel; dirty state visible in header and announced once. Cancel never writes partial input.

### 1.3 Validation and Errors
- Validate on commit; clear error once input is valid.
- Inline error adjacent to field; `aria-describedby` links input to message; `aria-invalid="true"` on control.
- Failed submit focuses first invalid field; messages are specific. Validation is pure and shared between preview and commit.

### 1.4 Pending Display vs Confirmed Writes
- Pending display: show the intended value with a pending marker immediately; queue mutations in order, never revert while pending. This is UI state only; the authoritative snapshot is never optimistically mutated before a revision-confirmed response and refresh.
- Confirmed: only after a revision-confirmed response and refreshed snapshot; clear the pending marker. On rejection revert the visible value to last confirmed, retain the draft for retry/copy, announce failure. Never discard input without retry/copy.

### 1.5 Stale Revisions and Conflicts
- Each write carries the revision observed when the editor opened.
- On mismatch enter `conflict` (`role="alertdialog"`, focus trapped): show "changed elsewhere", local vs current value, and **Reload latest** (refresh snapshot and re-preview local draft on fresh bytes; resubmitting is explicit), **Use current** (discard draft after explicit confirm), **Copy mine** and **Cancel**.
- Never auto-overwrite, silently rebase or auto-retry concurrent edits; stale views keep old content and require explicit Reload; failed Reload retains data and draft. Conflict UI is keyboard-complete and focus-trapped.

### 1.6 Undo, History, and Toasts
- Each committed mutation is one undo entry; draft typing is not. Undo affects the last committed item in context.
- Toasts are non-blocking, politely announced, expire slowly, hold at most one action (**Undo**); focus never moves to a toast.
- Irreversible destructive actions require explicit confirmation; reversible ones prefer undo.

### 1.7 Clipboard and Copy/Paste
- Copy emits a structured item representation plus plain-text fallback. Paste parses recognized representations; malformed data is rejected with a message, never partially applied.
- Pasting into an open editor inserts text only. Item paste applies on list/board surfaces, not while typing. Read clipboard at paste time.

### 1.8 IME Composition Gate
- Track `compositionstart`/`compositionupdate`/`compositionend` (or platform equivalent).
- While composing, command keys do not commit, cancel, navigate, or open pickers.
- Enter during composition accepts the IME candidate only, not the editor. Esc cancels composition only; a second Esc ends the editor. Gate applies to inline editors, search, and palettes.

### 1.9 Drag and Drop
- Drag/drop is an enhancement, never the only path. Every drop target has a keyboard alternative (manual-order `Shift+J/K`, board `Shift+H/L`, Move picker/command, palette top/bottom) and a touch alternative (long-press menu, Move action).
- Start after a small threshold; never interfere with text selection in editors. Announce drop preview; cancel restores original order without mutation. Reorder and reparent each produce one undo entry.

## 2. Accessibility and Input

### 2.1 Semantics and Announcements

| Surface | Role / labeling | Live region |
|---|---|---|
| List | `list`/`listitem` or grid with row labels | Count and filter changes |
| Board | Column groups with labeled lists | Move/drop result |
| Peek/modal | `dialog`, `aria-modal`, title-labeled | Open/close state |
| Palette | `combobox` + `listbox`, `aria-expanded` | Option count, active option |
| Editor | `textbox`/`combobox`, label + described-by | Validation, save status |
| Toast | `status`/`alert` as appropriate | Message, action availability |
| Conflict | `alertdialog` | Conflict summary |

- Visible text matches accessible names; icon-only controls have label and tooltip parity. Decorative icons are hidden; color-encoded state also uses text, icon, or pattern.

### 2.2 Focus Management
- Opening modal, peek, palette, or menu focuses first meaningful control and traps Tab inside.
- Closing restores focus to the invoker; if gone, focus nearest surviving item or heading. Background updates never move focus.
- Inline editor focuses input; commit restores focus to trigger or next item predictably. Focus ring is visible and high-contrast on all controls, including chips, pills, drag handles.

### 2.3 Keyboard-Only Path
Every workflow completes without a pointer: navigate, open, edit any property, reorder/move, undo, resolve conflict, switch views, dismiss overlays. Document the shortcut map; no action may be hover-only.

### 2.4 Target Size, Contrast, and Motion
- Minimum target 24×24 CSS px (primary touch controls ~44×44) with spacing so adjacent targets do not conflict.
- Text meets AA; focus indicators and state colors meet non-text contrast. Status, priority, selection, errors, and sync state are never color-only.
- Respect `prefers-reduced-motion`; motion never delays input or blocks essential feedback.

### 2.5 Zoom, International Input, and Assistive Technology
- At 200% zoom and enlarged text, actions stay visible and labels unclipped at 320 CSS px equivalent; overlays remain operable.
- IME candidate window sits near the caret; dead keys and Option/AltGr characters enter text, not shortcuts. Shortcuts use explicit modifiers and never fire on plain character production; avoid intercepting Ctrl+Alt (AltGr) combinations.
- macOS screen reader: rotor navigation, dialog focus, live announcements, inline errors, palette active option. Windows screen reader: browse/focus modes, grid/list navigation, live regions, conflict dialog.
- Verify focus restoration after cancel, delete, and modal close on both; report untested platforms explicitly.

## 3. State Machines

Events: open, close/commit/cancel, Esc, Tab/Shift+Tab, move, confirm, pending, ok, fail, stale, undo.

### 3.1 List
| State | Event | Next | Side effect |
|---|---|---|---|
| idle | Enter on row | detail | Open full page |
| idle | Space on row | peek | Fetch detail |
| idle | x on row | select | Toggle selection |
| peek | Esc/Space | idle | Restore focus to row |
| idle | start drag | dragging | Announce pickup |
| dragging | drop valid | pending | Queue move |
| dragging | Esc/cancel | idle | Restore order |
| pending | ok | idle | Clear pending |
| pending | fail/stale | conflict | Offer reload latest/copy/cancel |

### 3.2 Board
| State | Event | Next | Side effect |
|---|---|---|---|
| idle | drag card | dragging | Reveal valid columns |
| dragging | hover column | dragging | Announce target column/position |
| dragging | drop | pending | Queue status/order move |
| dragging | cancel | idle | No change |
| pending | ok | idle | Clear marker |
| pending | fail | conflict | Revert preview |

### 3.3 Peek / Modal
| State | Event | Next | Side effect |
|---|---|---|---|
| closed | open | open | Save invoker; trap focus only when modal |
| open | Esc | closed | Only if no child picker open |
| open | Tab past ends | open | Wrap focus |
| open | open picker | child | Picker owns Esc |
| child | Esc/commit | open | Focus returns to field |
| open | close | closed | Restore focus to invoker |

### 3.4 Palette
| State | Event | Next | Side effect |
|---|---|---|---|
| closed | open shortcut | open | Clear query, focus input |
| open | type (non-composing) | open | Filter; announce count |
| open | Arrow up/down | open | Move active option, announce |
| open | Enter (non-composing) | closed or child | Run active command, or push nested page |
| open | Esc | closed or parent | Pop one nested page (discard staged changes) or close root; restore focus |

### 3.5 Editor
| State | Event | Next | Side effect |
|---|---|---|---|
| clean | change | dirty | No write |
| dirty | Esc | confirm or idle | Single-line restores value with recoverable draft; multi-line prompts Save draft / Discard / Keep editing; restore focus |
| dirty | Enter/blur valid | pending | Commit one mutation |
| dirty | Enter invalid | dirty | Show error, focus first invalid |
| composing | commit/nav keys | composing | Ignored until compositionend |
| pending | ok | idle | Mark confirmed |
| pending | reject | conflict/dirty | Preserve draft, announce |
| conflict | reload latest + explicit resubmit | pending | Re-preview draft on fresh revision; no silent rebase |
| conflict | use current | idle | Discard draft after explicit confirm |
| conflict | copy mine / cancel | conflict or idle | Copy local text; cancel leaves draft intact |

### 3.6 Toast / Conflict
Toast: `hidden → shown → dismissed`; never takes focus; undo maps to its single mutation. Conflict: `detected → presenting → resolved(reload latest|use current|copy|cancel)`; unresolved conflicts persist and block silent overwrite.

### 3.7 Escape Precedence and Cleanup
Esc is handled one step per keydown in the order of the guide §2.7.3: IME composition → top overlay (nested picker page pops or root closes; confirm cancels; menu/help/detail/peek closes) → drag cancel → inline editor cancel → pending sequence/count → filter/find field → Visual cancel → clear selection → detail root close → no-op; never blur to `body`. Each handler consumes the event; outer layers do not also close. On close/cancel, clean up timers, pending announcements, drag listeners, and composition tracking; restore focus; release pointer capture.

## 4. Acceptance Checklist

### 4.1 Automated
- Unit tests for each transition table: Esc precedence, composition blocking, validation failure, conflict resolution.
- Write tests: pending → ok; pending → reject preserves draft; stale revision → conflict; undo yields one entry per commit.
- Clipboard round-trip tests: structured, plain-text, malformed payloads.
- Headless UI tests: keyboard-only edit of every property; picker commit/cancel; focus trap and restoration; keyboard delete emits one command for the selected ID; palette filtering/navigation; IME event sequence.
- A11y tree assertions: roles, names, `aria-invalid`/described-by, active option, live region on count/error/toast.
- Drag/drop tests assert announcement and that keyboard/touch alternatives emit the same move command.
- Rebuild/fresh-read equality after batched mutations.

### 4.2 Manual
- macOS and Windows screen readers: edit, cancel, conflict, palette; live announcements; no focus loss.
- Keyboard-only run on a temporary vault: plan → open → edit → reorder → undo → dismiss.
- IME (e.g. Japanese/Chinese) in title, search, and palette; Esc semantics; dead keys, Option/AltGr characters.
- Clipboard across two instances and plain-text editors; paste into editor inserts text only.
- Drag/drop pointer and touch alternatives; cancel restores order; reduced-motion respected.
- 200% zoom and 320 CSS px width: no clipped controls or hidden primary actions.
- Report any platform or assistive technology not exercised.
