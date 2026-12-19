# 0008. Share files with Org Agenda and Org-roam

**Status:** Accepted

## Context

A project outline can contain tasks, research notes, source blocks and links.
Moving a subtree into its own file should not break references to its nodes.

## Decision

Recognize Org IDs in file-level and headline property drawers and resolve
`id:` links across the configured roots. Respect existing IDs and link
descriptions. Do not treat every Org-roam node as a task or require an ID on
every note. Expose missing and ambiguous references without mutating files.
The schema decision will specify which managed items need IDs.

Use native planning lines, TODO keywords and timestamps where applicable.
Verify representative files with Emacs Org Agenda and a fresh Org-roam index;
see [the Org Agenda scheduling and recurrence comparison](../org-agenda-comparison.md).
Test file-to-headline conversions as well as single-file outlines.

## Alternatives and consequences

Reading Org-roam's internal database would tie the app to its version and
exclude machines without Emacs. Maintain a separate rebuildable index from
the files instead. Users configure their own agenda files and Org-roam roots.
Document unsupported custom workflows rather than evaluating Emacs Lisp.
