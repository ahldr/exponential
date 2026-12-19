# Org outline parser

`exponential_org::parse(&str)` reads the source-backed subset used by
[Org schema v1](../../docs/org-schema.md). It borrows the original UTF-8 input;
`Text::span()` addresses bytes in that input, not characters or a normalized
copy. Headline line spans exclude the newline; section, subtree and drawer spans
retain original line endings and whitespace.

- Recognizes column-one headlines, physical nesting (including skipped
  levels), trailing tags, `[#A]`–`[#C]` priorities, and progress cookies. Titles
  retain inline markup and cookies. Column-one `#+TITLE`, `#+FILETAGS`, and
  `#+TODO` are file-level declarations, even after the first headline.
- Recognizes the default TODO/DONE workflow or one `#+TODO` sequence, including
  fast keys and logging suffixes. Multiple or malformed declarations and
  `#+SEQ_TODO`/`#+TYP_TODO` use no guessed workflow.
- Reads a leading file property drawer and a headline property drawer
  immediately after the heading or its planning line. Property names, raw
  values and duplicate entries remain available in source order. Planning
  timestamps, clock intervals, and elapsed values are source text; no dates,
  repeaters, time zones or durations are evaluated. `LOGBOOK` history remains
  available as source; clocks inside it are exposed separately.
- Recognizes local checkbox markers and single-line bracketed `id:` links.
  A relationship requires a schema label at column one and exactly one `id:`
  link. Other links do not become relationships.

Named and dynamic blocks, unknown drawers, and a conventional
`# Local Variables:` footer are opaque. An unclosed block or drawer hides the
rest of the document rather than exposing uncertain headings or metadata.
Invalid fields remain in source; parse success does not imply valid Org or a
valid schema. `diagnose(&[("path.org", source)])` reports malformed and
ambiguous schema data with byte spans into the supplied source and the supplied
path. It checks recognized managed properties, workflow declarations, unclosed
blocks/drawers, and duplicate IDs and keys across the supplied documents.
Diagnostics are observations only; they do not repair input. Locations are
UTF-8 byte ranges (including original CRLF offsets). The checker does not
interpret or diagnose opaque block/drawer content, validate full Org markup,
or resolve relationships. There is no full Org markup or list parser,
`COMMENT` subtree or
archive filtering, arbitrary Emacs-local syntax, include expansion, code
evaluation, ID resolution, inheritance, full schema validation, or editing.
