# Web view export

The browser shell can export the currently displayed view, or the current
selection when items are selected, to CSV or Markdown. Export is browser-local:
it reads the already loaded view data, generates a file with the bundled
`crates/daemon/web/export.js` module, and starts an explicit download. It adds
no server method, sends no request, writes no vault or coordination file, and
never includes the session token, device-local preferences, drafts or deleted
nodes.

## Entry points and warning

- View header **More** overflow menu (`#view-overflow`) → **Export** submenu:
  `Export view as CSV` (`#export-csv`) and `Export view as Markdown`
  (`#export-markdown`). `crates/daemon/web/ui/view-chrome.jsx` renders the
  header toolbar and menu in Solid and routes activation to the existing named
  commands; `app.mjs` retains menu state, focus restoration and engine picker
  layers. The menu is keyboard-operable (`ArrowDown`/`ArrowUp`,
  `Home`/`End`, `ArrowRight`/`ArrowLeft`, `Enter`/`Space`, `Esc` closes the
  submenu first and returns focus to the opener on dismissal). The submenu
  keeps the visible protected-vault warning and both items keep
  `aria-describedby="export-warning"`.
- Named commands `view.exportCsv` and `view.exportMarkdown` (palette, command
  line `:export csv`, `:export markdown` or `:export md`). Commands are
  capability-gated on a loaded view and use the normal browser key-engine
  dispatch path. Menu activation and named commands share the same command
  path, confirmation and download payload.
- Each export asks for explicit confirmation first. The confirmation and the
  post-export announcement both state: **Exports leave the protected vault.
  Downloaded files are no longer protected by the vault, and exporting does not
  change vault files.** Confirmation fails closed: cancelling, declining the
  browser prompt or having no confirmation mechanism available writes nothing,
  starts no download and announces the cancellation.
- The export menu items are disabled with a reason when no view/item is
  available or when the selection matches no displayed row.

## Which rows and order are exported

Rows come from the active view in displayed order through
`nodesForDisplayedView`/`collectViewNodes`: sections and their item order as
supplied by the loaded snapshot. Grouping, sort, filters and archived inclusion
therefore match what the view displays; export does not re-run a query or add
archived rows. Paged query callers pass the displayed node array in view order.
If a selection exists, `selectNodes` keeps only selected rows in displayed
order; otherwise the whole view is exported. Node fields are read in the order
given by the view; export never reorders or resolves duplicate IDs or keys.
Non-object entries are skipped and counted.

Node summaries in the read view do not include file bodies. `node.detail`
provides body spans, not body text. If a caller supplies `body` text directly,
Markdown includes it in an inert fenced code block (see below).

## CSV format

Columns are always present in this stable order (README/daemon read-model names
shown in parentheses):

`id`, `key` (`exp_key`), `type` (`kind`), `title`, `state` (`keyword`), `priority`,
`tags`, `effort`, `scheduled`, `deadline`, `closed`, `created` (`created` or
`created_at`), `parent_id`, `project_id`, `relations`, `file_path` (`path`),
`archived`.

- Encoding is UTF-8 without BOM by default; set `bom: true` to prefix U+FEFF.
- Records use RFC 4180 CRLF (`\r\n`) line endings, including a final CRLF.
  An empty result is the header row only.
- Fields containing a comma, double quote, CR, LF, tab or any other C0/C1
  control character are quoted; embedded double quotes are doubled. Control
  characters and embedded newlines are preserved inside quoted fields and are
  never emitted raw between delimiters. Lone UTF-16 surrogates are replaced
  with U+FFFD so output is valid UTF-8.
- `tags` are joined with a single space; `relations` are encoded as
  space-separated `type:target-id` tokens (array order preserved, relation
  object keys sorted); `archived` is `true` or `false` when recorded and empty
  otherwise. Missing fields are empty cells.
- Date and planning fields are exported as the strings returned by the read
  model (for example Org timestamp text) and are never reinterpreted with the
  client clock.
- Formula-prefix neutralisation is on by default (`guardFormulas: true`): a
  cell whose first non-whitespace character is `=`, `+`, `-`, `@`, tab or CR has
  a single quote (`'`) prefixed. Set `guardFormulas: false` to export raw values.
- `file_path` is the vault-relative path only. It is included by default in CSV
  per the documented column contract and can be suppressed with
  `includeFilePath: false`; no absolute vault root or token is ever emitted.

## Markdown format

Each node is a deterministic block separated by a blank line and ending with a
newline:

```markdown
## <escaped title> (<key or id>)

- ID: <escaped id>
- Key: <escaped key>
- Type: <escaped kind>
- State: <escaped keyword>
- Priority: <escaped priority>
- Tags: <escaped tags>
- Effort: <escaped effort>
- Scheduled: <escaped scheduled>
- Deadline: <escaped deadline>
- Closed: <escaped closed>
- Created: <escaped created>
- Parent: <escaped parent_id>
- Project: <escaped project_id>
- File: <escaped path>       (only when includeFilePath: true)
- Archived: <true|false>

### Body

<inert fenced code block, only when body text is supplied>

### Relations

- <escaped type:target-id>
- ...

### Children

- <escaped child title (key/id)>
- ...
```

- Only non-empty metadata fields are emitted, in the order above. A node
  without a key or ID uses its title only; an empty title becomes `(untitled)`.
  Invalid entries are skipped and counted, duplicates are preserved in order
  without merging (ambiguous IDs are never resolved).
- Inline text replaces line breaks/tabs with spaces, replaces C0/C1 control
  characters with U+FFFD, applies formula neutralisation by default, and
  backslash-escapes Markdown/HTML/link/emphasis/table/autolink punctuation
  (`\`, backticks, `*`, `_`, `[`, `]`, `{`, `}`, `(`, `)`, `<`, `>`, `#`, `!`,
  `|`, `~`, `&`, `$`, `:`, `@`, `^`, `.`). Escaping `.`, `:`, `@` and the other
  punctuation breaks GFM autolink literals such as `www.example.com/path`,
  scheme URLs and email addresses as well as bracket links. No clickable
  Markdown link is generated from vault text, so `javascript:`, `data:` and
  remote links cannot be created by titles, tags, relations or child summaries.
- If body text is supplied and `includeBody` is not false, its bytes are
  preserved inside a fenced code block whose fence is longer than any backtick
  run in the body, with lone surrogates replaced by U+FFFD and C0/C1 control
  characters (other than tab/CR/LF) replaced by U+FFFD. That keeps
  Org/HTML/link-like text inert in Markdown renderers; fences, tags and remote
  references in the body are not interpreted.
- `includeFilePath` defaults to `false` for Markdown; no file paths appear unless
  explicitly requested. Empty input produces an empty string.

## Bounds and filenames

`createExport`/`serializeCsv`/`serializeMarkdown` enforce bounded output:

| Limit | Default | Behavior |
| --- | --- | --- |
| `maxRows` | `10000` | Stops before the next row/block; sets `truncated: true`. |
| `maxBytes` | `4 MiB` (4,194,304) | Stops before a row/block that would exceed the cap; CSV always keeps its header row. |
| `maxCellChars` | `32768` code points | Truncates a field/body with `…`; sets `truncated` and `truncatedFields`. |

CSV byte accounting includes BOM, header and CRLF; Markdown counts emitted
UTF-8 bytes. The report includes `format`, `text`, `filename`, `mimeType`,
`rowCount`, `skipped`, `truncated`, `truncatedFields`, `byteLength`, `columns`
(CSV), `warning` and `warnings`.

Filenames are sanitized to `exponential-<view>[-<YYYY-MM-DD>][-selected].csv`
or `.md` using only lowercase ASCII `[a-z0-9._-]`; view names with traversal,
slashes, control characters or spaces cannot create paths, and no token is
included. Invalid dates are omitted. `today` is supplied by the caller from
the snapshot's deterministic `today` value.

## Browser download

`downloadTextFile(payload, { window, document })` creates a `Blob`, obtains a
single `URL.createObjectURL` URL, clicks a temporary `<a download>` element with
`rel="noopener"` and revokes the URL after clicking. Unsupported environments
return `false`; the command announces the failure and does not throw. The
download is the only side effect and is never automatic or scheduled.

## Verification

```sh
node --check crates/daemon/web/export.js
node --test crates/daemon/web/export.test.js
node --test crates/daemon/web/app.test.js
node --test crates/daemon/web/vim.test.js
node --test crates/daemon/web/components.test.js
```

`export.test.js` covers strict CSV parsing/round-trip (Unicode, quotes, commas,
LF/CRLF and control characters), formula payloads, BOM, Markdown escaping,
inert bodies/links, empty/skipped/duplicate nodes, row/byte/cell caps, view
grouping/selection order, filename sanitization and the browser download
adapter. `app.test.js` covers the confirmation warning, explicit download,
selection scope, empty/disabled states, zero RPC calls during export and
download-failure announcements. `web-workspace.test.js` covers the overflow
menu keyboard path (ArrowRight/Left, ArrowDown/Up, Home/End, Enter/Space
activation, Escape/Tab focus return), submenu focus return, edge flipping and
byte-for-byte export parity with the named commands. `cargo test -p exponential-daemon --test
web_assets --locked` verifies `/export.js` is served locally with the strict
asset headers.

## Limitations

- Exports contain only the fields available in the loaded view/query summaries
  unless a caller supplies additional node fields; body text is not present in
  `view.query` pages and must be supplied separately.
- Markdown links are deliberately omitted; relation references are plain
  escaped text.
- Files are not protected after download; the user chooses where to save or
  share them.
- Native browser save dialogs, OS file association and screen-reader
  announcements of the download are platform checks, not proven by the Node
  harness.
