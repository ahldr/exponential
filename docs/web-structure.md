# Web in-file structure edits and folds

The paged web workspace and the snapshot fallback expose in-file Org structure
edits through shared validated commands, plus device-local folding:

- `node.promote_subtree` promotes the active headline subtree one level.
- `node.demote_subtree` demotes it one level.
- `node.reorder_subtree` reorders it before or after a sibling inside one file.
- `node.set_parent` moves a subtree under another headline in the same file
  (the existing shared command; cross-file moves remain journaled).

The shared command methods accept `expected_revisions` for the exact source
file, run the same validation and revision checks as `exp preview`, `exp apply`
and `exp batch`, return standard `files`/revision/`undo_token` results and use
the existing exact byte-span Org edits. `node.reorder_subtree` requires exactly
one of `before` or `after` naming a sibling in the same file; non-siblings,
self, descendants and cross-file anchors are refused before writing. Subtree
deletion and structural duplicate/paste live in
[web subtree delete and duplicate](web-tree.md). Cross-file refile, subtree
extraction and inlining remain VIM-13.

## Folding and view state

`z a`, the palette **Toggle fold**, group header buttons and the row fold
buttons all dispatch `fold.toggle`. Folding is presentation only and writes
zero Org bytes:

- A task branch with children collapses or expands its descendants; the row
  fold button and `aria-expanded` expose the state. Clicking a row's fold
  button resolves that clicked row through the command target/key even when a
  different row is selected; selection stays on the previously selected row.
- A task without children collapses or expands its group in list/outline/backlog
  layouts; clicking a group header does the same through `fold.toggle`.
- Board layout does not render fold controls or hide cards. `fold.toggle` on a
  board refuses with `Folding is not available on the board layout.` and writes
  no display state or Org bytes.
- Row fold targets are 24x24 CSS px (44x44 on coarse pointers) and the gutter
  width is a fixed row variable shared by all rows, so fold buttons never shift
  titles or expand individual row columns. The 200-key collapsed cap retains
  the newest toggle and drops the oldest key.
- Collapsed keys are stored in the existing device-local display override map
  (`exponential.web.display.<vault>`) per view route, so they persist across
  reloads and sessions on that device, never in Org. Keys are pruned when the
  group or node no longer appears in the view, and Reset display overrides
  clears them.
- Hidden descendants/groups are excluded from keyboard navigation, selection
  ranges and rendered rows. Changes announce `Collapsed …` / `Expanded …`
  through the polite live region and update `aria-expanded`.

## Keyboard, palette, drag and drop and picker parity

Every entry point dispatches the same named command:

- Keyboard: `< <` promotes, `> >` demotes, `Alt+Shift+J` / `Alt+Shift+K`
  reorders down/up within a file, `m p` / `Shift+P` opens the same-file move
  picker, and `z a` toggles folding. On macOS Option+Shift+letter emits
  non-ASCII glyphs (`Ó`, Apple glyph, and so on); the key engine resolves
  Alt+letter and Alt+Shift+letter bindings from `event.code` before composed-key
  suppression while still honoring editable fields, IME/composition, dead keys,
  AltGraph, Ctrl and Meta guards. Other text inputs, IME composition, dead
  keys and modifier text-editing chords remain suppressed by the shared key
  engine.
- Palette: **Promote task depth**, **Demote task depth**, **Reorder task in
  file**, **Move to project** and **Toggle fold** invoke the same commands.
  Reorder without a direction and `node.set_parent` without a parent open a
  focus-trapped keyboard listbox dialog (`ArrowUp`/`ArrowDown`/`Home`/`End`,
  enter/click to choose, `Esc` closes without writing and restores focus).
- Drag and drop: dragging a row grip or board card starts after a 4 px
  threshold, keeps the slot height, announces pickup and drop preview, shows a
  drop target attribute, and on drop dispatches `node.reorder_subtree` for
  same-parent siblings or `node.set_parent` for a new parent in the same file.
  Dragging a parent onto its own descendant or across files refuses with an
  announcement and zero RPCs. A movement below the 4 px threshold is not a
  drag and leaves click behavior untouched; active drags keep the source slot
  height (`data-slot-height`). `Esc` cancels the drag and `drag.cancel`, restores
  focus and suppresses only the immediate post-drag click: suppression is
  armed with a zero-delay timer and cleared on the next `pointerdown`, so a
  subsequent unrelated tab/button click is never swallowed.

## Revisions, feedback, stale, read-only and undo

Structural writes use the shared command dispatcher (`dispatcher.js`):
`command.preview` runs before apply with the captured file revision; the
preview never writes bytes or consumes a retry key. Apply uses
`retry_scope`/fresh `retry_key`/`actor_label: "browser-preview"`, and only the
authoritative `view.query`, `node.detail`/peek or snapshot refresh confirms the
edit. Confirmed edits announce the result and preserve selection/focus by node
ID; moves invoked from detail or Peek resolve the visible detail/Peek node,
refresh that surface and restore focus to its detail heading or state trigger
instead of falling back to the body, including after stale/failed picker
paths. Pending structure, board, subtree, lifecycle, history, pending saves,
composer and bulk edits block overlapping mutations and suppress duplicates.

A stale preview/apply (`-32003`) or retry conflict marks the view stale,
announces refusal assertively and sends zero apply/stale-subset RPCs; explicit
Reload is required. Read-only services (`editing: false` or missing command
methods) and snapshots disable the commands with a reason and send zero
preview/mutation RPCs. Structure-only paged services (`editing: true` with
`mutations.retry_scope` and structure methods but without `node.edit_title`)
enable structure commands while disabling title editing and the other limited
workspace mutations; engine `readOnly` follows whether any editing is allowed,
reloads refresh the retry scope for structure-only services, and capability
flags return false whenever their gate is disabled. Unmanaged nodes without an
Org ID refuse before any RPC. Uncertain/lost replies never auto-retry and
require explicit Reload.

Applied edits record one session history entry through the existing
`recordAppliedMutation`/`history.undo`/`history.redo` path; `Mod+Z` and
`Mod+Shift+Z` restore exact daemon-held before/after bytes when revisions
match, and external edits refuse with named paths and zero writes.

## Verification

```sh
node --test crates/daemon/web/web-structure.test.js
node --test crates/daemon/web/vim.test.js
nix develop -c cargo test -p exponential-org --test structure --locked
nix develop -c cargo test -p exponential-daemon --test commands --locked in_file_structure_commands
nix develop -c cargo test -p exponential-cli --test commands --locked in_file_structure_commands
nix develop -c cargo test -p exponential-cli --test web_coordination --locked web_structure_edits
```

`web-structure.test.js` covers keyboard/palette/group-header/row fold parity
including clicking an unselected row's fold button, board fold refusal, device
storage persistence per view and pruning, announcements and `aria-expanded`,
structure-only capability gating and retry-scope refresh on reload,
preview-before-apply parameters and captured revisions, refresh/focus/selection
preservation, stale preview and read-only zero-RPC refusals, keyboard and
palette reorder, centered picker styling plus ArrowUp/ArrowDown/Home/End
traversal and stale-failure focus restoration, drag threshold/slot
height/drag-drop move and reorder parity, cancel/cross-file/descendant
refusals, immediate post-drag click suppression clearing on pointerdown and the
zero-delay timer, history undo and fallback snapshot support. `vim.test.js`
covers macOS Option+Shift glyph resolution and guards; `workspace.test.js`
covers the 200-key cap retaining the newest key; `components.test.js` checks
row fold target sizing, fixed gutter geometry and picker CSS. Rust tests cover
exact byte reconstructing preview hunks, CRLF/Unicode/comments/drawers/
unsupported blocks/tables preservation, promote/demote/reorder/set_parent
apply, adjacent no-op `changed:false` without undo/redo side effects, level-1
promotion refusal, both-anchor/missing/unknown/self/descendant/non-sibling
refusals, batch, CLI parity, stale refusal with zero writes, HTTP integration
and exact undo/redo.

## Limitations

Real-browser pointer capture, touch drag, native screen-reader announcements
and IME locales remain platform verification. The same-file move picker lists
headlines loaded in the current view/snapshot; paged views that have not loaded
a distant file page cannot choose that hidden heading. Cross-file refile,
subtree extraction and inlining are VIM-13. Folding is presentation state only;
it never changes Org content.
