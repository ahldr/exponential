# Web keyboard shortcut editor

The browser shell exposes a device-local keyboard shortcut editor on top of the
VIM-12 key engine. It edits the live keymap, diagnoses binding conflicts by
context, searches generated shortcut help, imports/exports JSON maps with
validation and uses keyboard-only confirmation, preview and picker dialogs.
Shortcut preferences are never written to Org or the vault.

## Entry points

- Command palette: **Edit keyboard shortcuts** (`keymap.edit`, Device section,
  aliases `remap`, `keymap`, `shortcuts`, `bindings`, `preferences`).
- Keyboard help (`?`): **Remap shortcuts…** (`help.remap.open`) opens the editor
  as a modal layer above Help; `Esc` closes the editor and returns focus to the
  Help entry, and a second `Esc` closes Help.
- Settings (`/settings`): **Edit keyboard shortcuts…** button opens the same
  editor.
- Command line: `:map` and `:unmap` continue to edit the current session map
  using the shared parser and validation; invalid lines keep the command line
  open with an inline announcement.

## Session versus persisted maps

The live keymap is always in memory for the current tab.

- `:map`, `:unmap`, binding edits in the editor, single-key navigation toggles
  and **Apply to session** imports change the live map immediately. They are
  session changes until explicitly saved and are discarded by a reload or tab
  close.
- **Save to this device** writes the current map to browser storage for the
  current vault profile. It does not sync and does not write vault bytes.
- **Revert to saved** reloads the map saved on this device for the vault, or
  restores defaults when no map is saved. It discards session-only changes.
- **Reset all…** asks for confirmation and restores every default binding,
  turns single-key navigation back on and removes the saved map for this vault
  on this device. Vault files are never changed.
- The status line always distinguishes session-only changes from a saved
  device map and reports load errors or migrations.

Storage is keyed by the vault identity
(`capabilities.vault_id` / `capabilities.vault`, else the snapshot vault name)
normalized the same way as other device preferences:
`exponential.web.keymap.<normalized-vault>`. The stored value is a versioned
envelope:

```json
{
  "schema": "exponential.web.keymap",
  "schemaVersion": 1,
  "document": {
    "version": 1,
    "layoutTag": "en-US",
    "platform": "mac",
    "singleKeyNavigation": true,
    "unmapped": [],
    "custom": []
  }
}
```

`document` is the same keymap document accepted by the VIM-12 key engine
`exportDocument`/`importDocument` API. Storage is device-local only: clearing
site data or switching browser profiles resets preferences, and another vault
profile has its own map. Session tokens are never stored there.

### Migrations and recovery

- A raw version 1 keymap document stored directly under the vault key is
  wrapped into the versioned envelope and kept.
- A legacy global `exponential.web.keymap` entry is imported into the current
  vault's keymap key, rewritten as an envelope and removed from the old key.
- A legacy boolean `singleKeyNavigation` in
  `exponential.web.preferences.<normalized-vault>` is migrated into the keymap
  document as a saved map, removed from the preference JSON only after the
  envelope write succeeds, and other preference fields (theme, density, text
  size) are preserved. A failed write leaves the legacy flag in place and
  reports the migration as not persisted.
- A corrupt, unknown-schema or invalid saved map leaves the live defaults
  untouched, reports file/context validation errors in the editor and keeps
  the stored value until **Reset all…** clears the current vault's key. It is
  never silently applied or overwritten: **Save to this device** is disabled
  while the saved entry is unreadable, and **Revert to saved** re-reads storage
  and reports a corrupt entry honestly instead of using a cached map. If
  storage cannot be read (unavailable or throwing), **Revert to saved** keeps
  the live session map and the persisted/loaded state intact and records a
  persistent storage warning shown again when the editor reopens. If **Reset
  all…** cannot remove the saved key, the session resets to defaults while the
  saved-document/persisted state is kept consistent and the removal failure is
  recorded as a persistent warning. Reset removes only the current vault's key
  and never deletes another profile's legacy global key.
- No storage available (for example private storage denied) degrades to
  session-only editing and save reports the storage error.

## Import, export and validation

**Export JSON** downloads `exponential-keymap.json` with the version 1 keymap
document (deterministic pretty-printed JSON ending in a newline). It contains
only device-local shortcut preferences.

**Import JSON…** accepts a pasted document or a chosen `.json` file. Nothing is
applied until the import passes validation and the preview is confirmed with
**Apply to session**; saving to the device remains a separate explicit step.
Validation runs the shared key engine rules and reports `file: context`
messages for:

- invalid JSON or non-object documents, unsupported document version or layout
  tag;
- unknown commands, invalid scopes, modes, layouts or platforms, invalid
  chords or sequences longer than three keys, fixed-layer commands and
  commands with more than two bindings;
- duplicate chords and sequence prefix conflicts in overlapping contexts;
- fixed bindings or keywords that cannot be unmapped;
- single-key bindings when single-key navigation is off (only `Mod` chords and
  `:` remain eligible);
- browser-reserved chords such as `Mod+W`, `Mod+R`, `Mod+1`, `F5`, `Tab` or
  `Esc`: these are never functional shortcuts and are accepted only as
  non-functional entries with an explicit warning, shown in the preview;
- shadowing an outer scope, which is reported as a warning in the preview and
  requires confirmation when added interactively.

A rejected import leaves the live map byte-for-byte unchanged. The preview
shows layout tag, single-key setting, custom binding count and list, unmapped
default count and any reserved/shadow warnings.

## Conflict diagnostics and resolution

The editor computes per-context diagnostics from the effective keymap on every
render and exposes a context filter: All contexts, Global, List/board/outline,
Task detail & Peek, Triage, Notification inbox, Editor, Command palette,
Keyboard help and Dialogs. Diagnostics cover:

- duplicate chords for different commands in the same scope and overlapping
  mode/layout/platform context;
- prefix collisions within one scope;
- a custom binding shadowing an outer-scope binding, or a custom outer binding
  shadowed by an inner default (the canonical default cross-scope context
  differences are documented in Help and are not reported as conflicts);
- browser-reserved bindings saved as non-functional;
- commands whose default bindings were all unmapped.

Each conflict is attributed only to contexts whose active scope set contains
every involved scope: a task-to-global shadow appears in Task detail & Peek,
not in List/board/outline or Global-only filters. Each finding offers
deterministic resolution buttons in the diagnostics panel: remove the
conflicting binding in its scope, reset the affected command to its defaults,
or keep an allowed shadow. Interactive mapping that would shadow an outer
scope opens a focus-trapped confirmation dialog with **Cancel** focused first;
**Map anyway** records the shadow warnings visible in the editor command row
and Help warnings (the palette shows reserved non-functional warnings).
Applying a resolution updates the session map and requires an explicit save to
persist. Per-command Reset is offered whenever a command has custom or unmapped
default bindings, including a single removed binding on a multi-binding
command, both in the command list and as **Reset to defaults** in the binding
editor.

## Command search and generated help

The editor's command search is a keyboard-operable combobox/listbox over the
generated shortcut help model (`Help.buildHelpModel` +
`Help.searchHelpCommands`/`Remap.searchShortcutHelp`). It ranks exact, prefix,
word-boundary and subsequence matches across command title, stable command id,
aliases, effective key labels, section and disabled reason. Arrow keys move the
active option with `aria-activedescendant`; Enter opens the binding editor for
the active command. The context filter narrows both commands and diagnostics so
scoped bindings are easier to find; commands without default bindings (for
example `keymap.edit`, `view.exportCsv`, `view.exportMarkdown` and
`selection.clear`) remain searchable in every context, while binding scopes are
derived from effective bindings matching the current platform and mode.
Generated Help (`?`) remains searchable and lists effective bindings, disabled
reasons, context differences, fixed keys, overlay keys, browser-reserved
conflicts and fallbacks.

## Dialogs, focus and accessibility

Editor dialogs render into the existing modal root as `role="dialog"`,
`aria-modal="true"`, labelled by their heading. The binding editor, shadow/reset
confirmations, import dialog and import preview are stacked modal layers. The
keyboard "picker" surface is the command-search combobox/listbox and binding
editor; the scope control is a native `<select>` and file selection is a native
`<input type="file">` alongside the paste textarea, so native picker chrome and
file dialogs remain browser/OS UI rather than custom DOM widgets:

- focus moves to the first meaningful control (search for the editor, chord
  input for the binding editor, **Cancel** for confirmations, JSON textarea for
  import, heading for the preview);
- `Tab`/`Shift+Tab` cycle only within the top dialog's controls;
- the background shell and any underlying Help layer are `inert` and
  `aria-hidden` while a dialog is open; the modal root itself stays active;
- `Esc` closes only the top layer: preview returns to import, confirmation
  returns to its trigger, binding editor returns to its command row, the editor
  returns to Help or the invoking view/settings control, and Help remains open;
- closing restores focus to a durable trigger id with heading fallback, never
  `body`;
- visible focus uses the shared `:focus-visible` tokens, active options carry a
  focus rail, status updates use a polite `role="status"` live region and
  actions/errors are announced through the shell's polite and alert regions.

## Text input and IME protection

Remapping never weakens the VIM-12 dispatch gate. Shortcuts never fire while an
input, textarea, select or contenteditable element owns focus, during IME
composition (`compositionstart`/`compositionend`, `isComposing`,
`keyCode 229`), for dead keys or AltGraph/composed characters. One macOS-only
exception preserves reachable Option-letter shortcuts: only when the resolved
platform is `mac` and `getModifierState("AltGraph")` is false, a non-editable
Option+letter event whose code is `KeyA`–`KeyZ` resolves a bound
`Alt+<letter>` shortcut (for example Option+V/`√` for Save view, Option+C,
Option+U/Dead in the notification Inbox scope) before composed/dead-key
suppression. Non-macOS Option glyphs stay composed input, AltGraph events are
never resolved as Option shortcuts, and editable fields still keep native
Option text/dead-key behavior.
Pending dead-key state also clears on focus or modifier changes and pending
reset. Editor fields (search, chord, scope select, JSON textarea) therefore
accept normal typing, IME composition and native editing keys without
triggering app commands; the chord is entered as text using US English key
positions (`Mod+Shift+G`, `g i`) and validated by the shared parser. `Esc`
closes the top dialog after composition ends. New bindings keep the existing
scope/mode semantics and never override the text/IME gate.

## Tests and platform limits

Deterministic Node tests in `crates/daemon/web/remap.test.js` cover conflict
diagnostics and resolution, schema/conflict/reserved validation, vault-keyed
persistence and legacy migrations, corrupt storage recovery, command search
over generated help, dialog focus trapping, Esc restoration, inert background,
session-versus-saved semantics, import/export preview and IME/text-input
suppression. Rust `web_assets`/`web` tests cover serving `/remap.js` under the
strict CSP and the shell script tag with no inline execution; Node
`pwa.test.js` covers the PWA allowlist and `STATIC_ASSETS` assertions.
The served-build headless Chrome run in
[web browser verification](web-browser-verification.md) verifies the canonical
key map on Chrome 159.0.8154.113, including Mod-K/Mod-B/Mod-F, Mod-Z/redo,
Ctrl-R and Mod-R non-interception, row `x` selection vs detail completion,
Space Peek, synthetic IME composition suppression, reserved-conflict listing
and browser-reserved chords left unprevented. Real OS IME locales, native
VoiceOver announcements, native file-picker behavior, native browser-menu
accelerator interception and Safari/Gecko engines remain unverified platform
checks rather than claimed by the DOM harness.
