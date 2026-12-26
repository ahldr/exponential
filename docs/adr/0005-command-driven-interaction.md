# 0005. Make desktop navigation modal and command-driven

**Status:** Accepted; amended for the web frontend by [0015](0015-web-first-local-frontend.md)

## Context

Vim navigation is essential throughout the desktop app. A task move must have
the same result whether invoked from the keyboard, a menu, a script or a board.

## Decision

Bind inputs to named commands. Keep navigation, selection and focus in the
client. Translate domain operations into shared commands with explicit targets
and arguments. A command palette and contextual help expose active bindings.

Start in Normal mode. Use `j`/`k` for rows, `h`/`l` for columns or outline
levels, `gg`/`G` for boundaries, `za` to fold, `>>`/`<<` to change depth,
`o`/`O` to insert, `v` to select, `/` to search and `:` for commands. Support
counts, remapping, a Space leader, `u` and `Ctrl-r`. `i` enters editing;
`Esc` cancels a pending sequence or returns to Normal. During composition,
the input method gets first refusal. Never interpret typed prose as shortcuts.

## Alternatives and consequences

Widget-specific handlers make shortcuts drift across views. A command layer
requires explicit modes, dispatch precedence and focus restoration. It also
allows keyboard-only acceptance tests and lets touch actions use the same
operations without exposing desktop modes.
