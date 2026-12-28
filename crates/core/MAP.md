# Core: pure decisions

Start at `src/lib.rs` for exports. Work in `src/`:

| Question | Entry point |
|---|---|
| Which identity or workflow applies? | `model.rs` (`NodeRef`, `Workflow`), `transition.rs::resolve_entity_kind` |
| Is a command legal? | `command.rs::Command`, `validation.rs`, `lifecycle.rs::apply` |
| What does complete/reopen do? | `transition.rs::plan_workflow_transition`, `recurrence.rs::complete_repeating` |
| Is a prerequisite satisfied? | `graph.rs::prerequisite_status`, `blocked_status` |
| What does a query mean? | `query_lang.rs::parse_query`, `query_lang/filter.rs` for groups, `query.rs::evaluate` for results |
| When is work due? | `planning.rs` for local time, `recurrence.rs` for repeaters, `rules.rs` for triggers |
| How are edits checked? | `transaction.rs` for pure revision, batch and undo semantics; [commands](../commands/MAP.md) for disk-backed planning |

Pass time, identity and state in. Put Org syntax in [org](../org/MAP.md)
and SQLite evaluation in [index](../index/MAP.md). `saved_view.rs` validates
saved view values; parsing the note belongs to Org.

Run `nix develop -c cargo test --locked -p exponential-core`. Unit tests
sit with the rules; `tests/plan_7_calendar.rs` and `tests/transaction_conflicts.rs`
cover calendar boundaries and conflicting transactions.
