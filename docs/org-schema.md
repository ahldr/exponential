# Org schema v1

The smallest valid capture is one headline:

```org
* TODO Buy milk
```

An unversioned Org file is valid input. Reading it never adds metadata.
Assign an ID when explicitly promoting an item to managed work or creating a
persistent reference to it. The rules below describe the file format, not
features already implemented in `exp`.

## Nodes and identity

A file with an ID or a headline with an ID is an addressable node. Use
`#+TITLE` for a file node and the headline text for a headline node. A file's
property drawer comes before `#+TITLE`. A headline's drawer comes directly
after its planning line, or directly after the headline if it has no planning.

| `EXP_TYPE` | Meaning |
| --- | --- |
| `area` | Ongoing responsibility, such as health |
| `goal` | Desired outcome, such as running a half marathon |
| `project` | Finite body of work |
| `epic` | Group of related deliverables |
| `milestone` | Checkpoint within a plan |
| `task` | Actionable headline, including a subtask |
| `note` | Knowledge or context |

An explicit type wins. Otherwise a headline with a recognized workflow
keyword is a task. Other headlines and file nodes are notes. A typed epic
can itself have a workflow state. A task must have a workflow keyword, so a
standalone task lives on a headline, not in file metadata. An ordinary
heading can group tasks without becoming a project.

- Use native `ID`, never `CUSTOM_ID`, title, position, path or display key, as
  persistent identity. Generate UUIDv7 for new IDs. Treat existing IDs as
  opaque, case-sensitive strings. Preserve them on moves; allocate new IDs
  for independent copies.
- Unmanaged captures can be located within a specific document revision.
  Never persist their line numbers as references. Reject stale edit targets.
- Duplicate IDs make all matches ambiguous. Report each location. Never
  silently pick a winner, renumber nodes or redirect dangling links.

## Workflow and planning

New managed files declare the following sequence:

```org
#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED
```

Use the file's `#+TODO` sequence instead when supplied. Without a declaration,
recognize Org's `TODO` and `DONE`. Interpret the keywords after `|` as terminal;
without `|`, only the last keyword is terminal. Preserve custom keywords,
fast-selection keys and logging suffixes. Do not treat an arbitrary uppercase
word as a state. Preserve unsupported workflow declarations and decline
state edits when their interpretation is ambiguous.

`INBOX` is unprocessed, `TODO` accepted, `NEXT` ready, `ACTIVE` in progress,
`WAITING` externally pending and `SOMEDAY` uncommitted. `DONE` means completed;
`CANCELLED` closes work without counting it as delivered. Status changes do
not move subtrees. Completing a child does not complete its parent.

| Org construct | Meaning |
| --- | --- |
| `[#A]`, `[#B]`, `[#C]` | High, normal, low. Absence means no explicit priority. |
| `:tags:` and `#+FILETAGS` | Labels. Effective tags combine file, outline ancestors and local tags. |
| `SCHEDULED` | Planned start, distinct from a due date. |
| `DEADLINE` | Due date or time. Date-only deadlines run through that day. |
| `CLOSED` | Inactive timestamp recording closure; workflow determines whether work is open. |
| `EFFORT` | Estimate as a duration, e.g. `0:45`. |
| `CLOCK` and `LOGBOOK` | Actual intervals and history. An open clock has no end yet. |
| `STYLE: habit` | Recurring task with habit tracking, using a scheduled repeater. |
| `- [ ]`, `- [-]`, `- [X]` | Local checklist entries, never separate board cards. |
| `[2/5]`, `[40%]` | Org progress displays, never authoritative task state. |

Treat dates as calendar dates and times as local wall time, not UTC instants.
Use the selected agenda time zone, defaulting to the device zone. Preserve
unsupported timestamp forms. Follow Org repeaters: `+1w` advances one interval
from the previous date, `++1w` catches up to the next future occurrence,
`.+1w` restarts from completion. A repeating task retains its ID when renewed.
Derive overdue, upcoming and recurring flags from planning data. Only infer
inactivity when there is recorded activity to measure.

Planning evaluation keeps separate facts: `SCHEDULED` controls when work may
start; `DEADLINE` controls urgency and does not make work unavailable;
deferral delays availability; snoozing suppresses reminders only until its
local date-time; and an external blocker remains an independent availability
constraint. A date-only deadline is due throughout its local calendar day and
becomes overdue the next day. Evaluate against caller-supplied local date and
time; these rules do not read a clock, convert time zones, or define persistence.

### Repeaters, habits and completion logs

Repeaters accept `+` (cumulative), `++` (catch-up) or `.+` (restart) followed
by a positive integer and a lowercase unit: `h`, `d`, `w`, `m` or `y` (rejecting
zero values, unknown units and extra prefixes). Month and year addition uses
proleptic Gregorian calendar math (`1970-01-01 = 0`) and clamps end-of-month
days to the target month's length (for example `2026-01-31 + 1m -> 2026-02-28`,
`2024-01-31 + 1m -> 2024-02-29`, `2024-02-29 + 1y -> 2025-02-28`). Catch-up
(`++`) advances by multiples of the interval from the original anchor (at least
one interval forward) until strictly after the completion instant, avoiding
day-of-month drift (`2026-01-31` catching up past `2026-03-15` lands on
`2026-03-31`). Units `d`, `w`, `m` and `y` preserve wall-clock time on
date-time timestamps; `h` advances exact hours across day boundaries and
treats date-only timestamps as `00:00`.

Habits (`STYLE: habit`) pair a scheduled timestamp and repeater with an
optional maximum bound (`min/max`, e.g. `.+2d/4d`). Date-granularity evaluation
deduplicates same-day completions and ignores future dates. A habit stays `Due`
through `last_completion + max` (or `scheduled` without a max bound), counts
consecutive completions within the allowed interval (still alive while due),
and counts missed occurrences strictly before `today`.

Ordinary non-repeating completion replaces the workflow keyword with the
resolved terminal keyword, adds `CLOSED: [YYYY-MM-DD Day HH:MM]` when absent
and prepends one structured `:LOGBOOK:` state entry at the caller-supplied
local completion time; reopen selects an active keyword, removes `CLOSED` and
prepends the matching state entry without touching repeaters or children.

Completing a repeating task retains its `ID`, advances each `SCHEDULED` or
`DEADLINE` timestamp that carries a repeater, resets the workflow keyword to
the explicit reopen state (or the workflow's first active state) and records a
structured completion log entry formatted for `:LOGBOOK:` as:

```org
- State "DONE"       from "TODO"       [2026-12-19 Sat 09:30]
```

Optional non-empty notes append ` \\` followed by each line indented by two
spaces.

## Hierarchy, properties and order

Use the nearest containing managed headline or file node as parent. Untyped
headings without IDs still provide outline structure. A top-level node with
no containing node may use `EXP_PARENT` to name an external parent. Reject
conflicting parents and cycles. Keep unresolved references visible.

| Property | Scope and value |
| --- | --- |
| `EXP_SCHEMA` | File drawer only. `1` opts the file into v1. The marker alone does not create a node. |
| `EXP_TYPE` | Local node kind from the table above. |
| `EXP_KEY` | Optional human-facing key, e.g. `EXP-42`. Diagnose ambiguous lookups. |
| `EXP_PARENT` | Raw external parent ID. No filename or second copy of the parent. |
| `EXP_RANK` | Optional case-sensitive ASCII alphanumeric sort key for manual board order. |
| `EXP_ENERGY` | `low`, `medium` or `high`. The nearest explicit value wins. |
| `EXP_TEMPLATE` | Inert template definition kind: `task`, `project` or `note`. Only on top-level `EXP_TYPE: note` headlines in `templates.org`. |

Only energy inherits among `EXP_` properties: local value, physical ancestors,
then file drawer. Tags and energy do not cross external parent links. Other
fields, including workflow, identity, priority and dates, do not propagate to
children. Preserve unrelated Org property defaults and drawers.

The [development backlog](../TODO.org) also uses two optional, non-inheriting
properties. `EXP_MODEL` records a suggested `provider/model#effort` and
`EXP_REQUIRES` lists space-separated resources needed for verification.
These are planning hints, not executable instructions or credentials.

Within a board column, sort ranked items first by ascending bytewise rank,
then unranked items. Break ties by vault-relative path and source position.
Without ranks, preserve outline order within each file. Reordering cards
changes ranks; refiling changes hierarchy. Never use a rank as an identity.

## Core query semantics

Core queries are reusable typed values evaluated against caller-provided nodes
and local `today`; they do not load or persist saved queries. Filters combine
with AND by default and support explicit grouped `All`, `Any` and `Not`
expressions. Missing state, tags, priority, kind or planning dates do not match
a positive filter; `NOT` inverts the inner match, including missing values.
Relative date windows are inclusive, exclude today for before/after windows,
and use widened day arithmetic at `LocalDate` limits. `scheduled:` and
`deadline:` compare active planning timestamps; `closed:` compares the inactive
`CLOSED:` timestamp. Date-time planning values are compared by their local
calendar date. Creation-time filters are not derived from opaque IDs or
filesystem metadata.

When configured, grouping uses entity kind, workflow keyword or priority;
missing group values, including unrecognized entity kinds, form their own
group. Evaluation returns groups instead of a flat result, with each group
retaining the query's sort order. Without a group, evaluation returns a flat
list. Sort keys are title, state, priority or deadline. Missing sort values
remain last in either direction, and equal keys break ties by stable node
reference. Callers supply archived status because archive state belongs to
their indexed records.

### Query language syntax

The CLI, views and agent interfaces share one declarative, non-executable query
string syntax parsed into `Query` (free-text terms plus `SavedQuery`). Terms are
separated by whitespace:

- Free-text search: bare words or double-quoted phrases (`"..."`, supporting
  `\"` and `\\` escapes). Multiple terms combine with AND over indexed title,
  body, tags and `EXP_KEY`, and combine with all filters using AND. Quote
  literal text containing whitespace, quotes, backslashes or `:`. Empty or
  whitespace-only queries match all nodes sorted by ascending title.
- Filters (AND-combined at top level):
  - `kind:<area|goal|project|epic|milestone|task|note>`
  - `state:<KEYWORD>` (case-sensitive workflow keyword)
  - `tag:<tag>` (case-sensitive; repeatable and AND-combined)
  - `priority:<A|B|C>`
  - `scheduled:<today|+Nd|-Nd>`, `deadline:<today|+Nd|-Nd>` and
    `closed:<today|+Nd|-Nd>` (inclusive relative windows over existing
    `CLOSED:` planning timestamps; no `created:` filter)
  - `archived:<true|false>`
  - `terminal:<true|false>` (the workflow-declared terminal flag for the
    node's keyword from its file's `#+TODO` declaration; custom terminal
    keywords such as `SHIPPED` match `terminal:true` without hard-coding
    standard names)
- Grouped filter expressions: `filter:(<expr>)`. An expression combines the
  same filter clauses with implicit AND, `AND`, `OR`, prefix `NOT` and
  parentheses; precedence is `NOT`, then `AND`, then `OR`. For example,
  `filter:(closed:-7d OR state:ACTIVE) tag:work` and
  `filter:(NOT (kind:task OR kind:note))`. At least one filter clause is
  required inside each group; `group:`, `sort:` and nested `filter:` are not
  allowed there. Multiple `filter:` groups and ordinary filters combine with
  AND. Repeated single-valued clauses are allowed inside an expression (for
  example `state:TODO OR state:ACTIVE`).
- Grouping: `group:<kind|state|priority>` (at most one).
- Sorting: `sort:[+|-]<title|state|priority|deadline>` (at most one; defaults
  to ascending `title`; `-` selects descending).

Clause keys are lowercase. Clause values may be double-quoted when they contain
whitespace, quotes or backslashes; values containing filter group delimiters
`(` or `)` must be quoted inside a filter expression. Unknown keys, empty
values, invalid values, malformed quotes and duplicate single-valued top-level
clauses (all except `tag:` and `filter:`) fail with byte-offset diagnostics.
Queries are limited to 8192 bytes, and filter expression nesting (parentheses
and `NOT`) is limited to 16 levels. Canonical formatting writes text terms
first, then filters in input order, `group:` and non-default `sort:` (without
`+`); group expressions use minimal parentheses and uppercase `AND`, `OR` and
`NOT`, so formatted queries round-trip identically.

In the SQLite index, active Org timestamps (`<YYYY-MM-DD ...>`) and inactive
`CLOSED:` timestamps (`[YYYY-MM-DD ...]`) map to proleptic Gregorian day
numbers (`1970-01-01 = 0`), optional `HH:MM` times are preserved as local wall
time, and nodes with the effective `ARCHIVE` tag are treated as archived.
Nodes with unrecognized `EXP_TYPE` values do not match positive `kind:` filters
and group as missing when grouping by kind.

## Saved view notes

A saved view is portable, declarative data stored in an ordinary Org note. It
is never evaluated as code: no expressions, includes, macros, source blocks,
links or file-local variables participate in a saved view. A vault may keep
one or more notes tagged `:exp-views:`; plain Org notes without that tag are
ignored and remain readable without the application.

Put one definition in each direct child headline of a note tagged
`:exp-views:` (either a headline carrying the tag or a file declaring
`#+FILETAGS: :exp-views:`). `exp-views` is a reserved schema tag literal. The
definition headline is the view label and must be a plain note headline: no
workflow keyword, priority, tags, planning line or child headlines. Its
property drawer uses native Org `ID` as the stable view identity; allocate a
UUIDv7 for a new view and keep existing IDs opaque, case-sensitive and stable
across renames and edits.

```org
:PROPERTIES:
:ID: 019b3f90-0000-7000-8000-000000000010
:EXP_SCHEMA: 1
:EXP_TYPE: note
:END:
#+TITLE: Saved views

* Views :exp-views:
:PROPERTIES:
:ID: 019b3f90-0000-7000-8000-000000000011
:EXP_TYPE: note
:END:

** This week
:PROPERTIES:
:ID: 019b3f90-0000-7000-8000-000000000012
:EXP_TYPE: note
:EXP_VIEW_SCOPE: tasks
:EXP_VIEW_QUERY: kind:task filter:(state:NEXT OR state:ACTIVE) deadline:+7d group:state sort:-priority
:EXP_VIEW_LAYOUT: list
:EXP_VIEW_GROUPING: state
:EXP_VIEW_SUBGROUPING: none
:EXP_VIEW_ORDERING: priority
:EXP_VIEW_DIRECTION: desc
:EXP_VIEW_DISPLAY: priority,deadline,project
:EXP_VIEW_NESTED: false
:EXP_VIEW_EMPTY: false
:EXP_VIEW_COMPLETED: all
:EXP_VIEW_HIDDEN_COLUMNS: none
:END:
```

| Property | Required | Canonical value and rules |
| --- | --- | --- |
| `ID` | yes | Non-empty, trimmed single-line stable opaque identity with no surrounding whitespace; duplicate IDs—including collisions with any non-view vault node—are diagnosed and excluded. |
| `EXP_TYPE` | no (default `note`) | If present, must be `note`. Canonical output always writes it. |
| `EXP_VIEW_SCOPE` | yes | `tasks` or `projects`. |
| `EXP_VIEW_QUERY` | yes | Single-line canonical shared query language. When the query contains a `group:` or non-default `sort:` clause it must agree with the corresponding view fields; omitted clauses are supplied by the fields. |
| `EXP_VIEW_LAYOUT` | yes | `list` or `board` for `tasks`; `list` or `timeline` for `projects`. |
| `EXP_VIEW_GROUPING` | yes | `none`, `kind`, `state`, `priority`, `project`, `label`, `milestone`, `cycle` or `goal`. Later values are preserved for forward-compatible presentation layers; kinds not represented in the shared query language require the query to omit `group:`. |
| `EXP_VIEW_SUBGROUPING` | no (default `none`) | `none` or `priority`. |
| `EXP_VIEW_ORDERING` | yes | `manual`, `title`, `state`, `priority`, `deadline`, `scheduled`, `created` or `updated`. When the query contains a non-default `sort:` clause it must match this field and direction; omitted sort clauses are supplied by the fields, and `manual` or later values require the query to omit `sort:`. |
| `EXP_VIEW_DIRECTION` | yes, except default `asc` for `manual` | `asc` or `desc` (the words `ascending` and `descending` are accepted and canonicalized). |
| `EXP_VIEW_DISPLAY` | yes | Ordered comma-separated list of `id`, `priority`, `labels`, `project`, `milestone`, `cycle`, `scheduled`, `deadline`, `effort`, `energy`, `created`, `updated`, or `none` for an empty list. No duplicates. |
| `EXP_VIEW_NESTED` | no (default `false`) | `true` or `false` for nested sub-tasks. |
| `EXP_VIEW_EMPTY` | no (default `false`) | `true` or `false` for showing empty groups. |
| `EXP_VIEW_COMPLETED` | no (default `all`) | Completed visibility window: `all`, `7d`, `30d`, `90d` or `none`. |
| `EXP_VIEW_HIDDEN_COLUMNS` | no (default empty) | Ordered comma-separated workflow keywords to hide on boards, or `none`. Tokens contain no whitespace, control characters, `,` or `:`. No duplicates. |
| `EXP_VIEW_ZOOM` | no | Timeline zoom: `week`, `month`, `quarter` or `year`. |
| `EXP_VIEW_MODE` | no | Calendar mode: `month`, `week` or `agenda`. |

The label is the definition headline title: non-empty, trimmed, single-line,
at most 80 characters, and unique within the vault case-insensitively. A label
must not carry Org headline metadata that would change how the headline parses:
it may not begin with a workflow keyword or priority cookie (`[#A]`, `[#B]`,
`[#C]`) and may not end with an Org tag group. Duplicate labels or IDs make
every duplicate definition unusable and are diagnosed with locations while
other definitions still load. Field values are enumerated literals with no
executable or interpolated syntax.

Unknown properties, including unknown `EXP_VIEW_*` properties, are preserved
verbatim in source order. Canonical formatting writes known properties in the
order shown in the example, writes non-default zoom and mode only when set,
then emits preserved unknown property lines, `:END:`, and the definition's own
body bytes. It keeps the source line ending style. Formatting is idempotent and
parses back to the same definition, unknown fields and body. Reading a note
never rewrites or migrates it: missing optional properties take the defaults
above, and reads allocate no IDs.

Malformed definitions are skipped individually with a path and byte range
(rendered as `path:line` by the CLI) while valid definitions remain usable.
Diagnostics cover missing required properties, duplicate properties, malformed
property drawer lines (located at the offending line rather than reported as a
missing drawer), invalid enumerated values, layout/scope mismatches, invalid
query syntax with byte offsets, query/field disagreement, IDs colliding with
any vault node and duplicate labels. Duplicate IDs are reported at every
matching vault location. Labels and IDs that cannot round-trip — including
headline metadata labels and untrimmed IDs — are rejected by validation. The
read-only `exp views` command lists valid definitions and diagnostics;
`exp diagnose` reports the same diagnostics. Neither writes vault bytes.

Only portable definitions live in the vault. Device-local presentation
overrides, density, collapsed state, favorites, recents, temporary filters and
other preferences never enter this note or any other Org drawer. Future write
commands must patch only the selected definition block using an expected
revision.

## Declarative automation rules

Automation rules are portable, non-executable data values evaluated against
explicit trigger inputs and caller-supplied local date and time (`LocalNow`,
using proleptic Gregorian day numbers with `1970-01-01 = 0`). Each rule has a
non-empty opaque `RuleId`, a single-line name, an `enabled` flag, one trigger,
optional predicates and at least one declarative action:

- **Triggers**: named domain events (`node.created`,
  `node.workflow_state_changed`, `node.title_changed`, `node.parent_changed`,
  `node.rank_changed`, `relationship.added`, `node.archived`, `node.deleted`,
  `planning.deadline_passed`, `planning.scheduled_reached`) or calendar
  schedules (`Daily`, `Weekly`, `Monthly` for day `1..=31`, or `IntervalDays`
  with `every >= 1` from an anchor date).
- **Predicates**: AND-combined conditions reusing `QueryFilter` alongside
  transition checks (`PreviousState`, `NewState`), parent checks (`HasParent`)
  and boolean combinators (`All`, `Any`, `Not`). Node-scoped predicates require
  a target node context and do not match node-less schedule ticks.
- **Actions**: data-driven command specs (`ExecuteCommand`, `SetWorkflowState`,
  `SetParent`, `SetRank`, `ArchiveTarget`, `CreateChildTask`) that resolve to
  validated core `Command`s, plus `Notify`. Rules never embed or execute code.

## Relationships

Use one labelled line per relationship in the node's own body. Start at
column one, outside blocks, lists and drawers. Use a single native `id:` link
with an optional description. Other links remain ordinary Org links.

```org
Depends on: [[id:prerequisite][Acquire equipment]]
Related to: [[id:research]]
Duplicate of: [[id:original]]
Contributes to: [[id:goal]]
Part of: [[id:release]]
```

Store one direction. Derive inverse edges, treating `Related to` as symmetric.
`Part of` expresses additional membership, not outline parentage. A dependency
on unfinished work blocks the dependent regardless of its workflow state.
Cancelled, missing or ambiguous prerequisites require resolution; they do not
silently satisfy a dependency. Diagnose dependency cycles. `EXP_PARENT` is
structural metadata, not an Org-roam backlink.

## Worked examples

### Personal project

```org
:PROPERTIES:
:ID: 01a28f3f-29fa-7638-b952-78212d35e00b
:EXP_SCHEMA: 1
:EXP_TYPE: project
:END:
#+TITLE: Run a half marathon
#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED
#+FILETAGS: :health:

* Training plan
:PROPERTIES:
:ID: 01a28f3f-29fa-7638-b952-78226f263d11
:EXP_TYPE: epic
:END:

** NEXT [#A] Morning run :outdoors:
SCHEDULED: <2026-12-21 Mon .+2d>
:PROPERTIES:
:ID: 01a28f3f-29fa-7638-b952-782342943517
:STYLE: habit
:EFFORT: 0:45
:EXP_ENERGY: high
:END:
```

### Software project

```org
:PROPERTIES:
:ID: 01a28f3f-29fa-7638-b952-7824ed323b7c
:EXP_SCHEMA: 1
:EXP_TYPE: project
:END:
#+TITLE: Exponential
#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED

* Org parsing and editing
:PROPERTIES:
:ID: 01a28f3f-29fa-7638-b952-7825610691e5
:EXP_TYPE: epic
:END:

** ACTIVE Evaluate orgize [1/2] :rust:
DEADLINE: <2026-12-24 Thu>
:PROPERTIES:
:ID: 01a28f3f-29fa-7638-b952-782620487077
:EXP_KEY: EXP-42
:END:
- [X] Check source spans
- [ ] Check malformed input

** TODO Implement targeted edits
Depends on: [[id:01a28f3f-29fa-7638-b952-782620487077][Evaluate orgize]]
```

### Changing file boundaries

| Layout | Training plan | Org parsing and editing |
| --- | --- | --- |
| Single outline | `Morning run` under `Training plan` | Both tasks under `Org parsing and editing` |
| One file per epic | `training.org` owns the training epic ID | `parser.org` owns the parser epic ID |
| Standalone task | `run.org` contains `* NEXT [#A] Morning run :outdoors:` | `evaluate.org` contains `* ACTIVE Evaluate orgize [1/2] :rust:` |

For an epic file, transfer the epic's ID and type to the new file drawer.
Set `EXP_PARENT` there to the original project ID. Promote its tasks to
top-level headlines. For a standalone task, keep its ID on the headline,
add `EXP_PARENT` there with the epic ID and leave the file itself untyped
and without an ID. For example, extracting the software task produces:

```org
:PROPERTIES:
:EXP_SCHEMA: 1
:END:
#+TITLE: Evaluate orgize
#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED

* ACTIVE Evaluate orgize [1/2] :rust:
DEADLINE: <2026-12-24 Thu>
:PROPERTIES:
:ID: 01a28f3f-29fa-7638-b952-782620487077
:EXP_KEY: EXP-42
:EXP_PARENT: 01a28f3f-29fa-7638-b952-7825610691e5
:END:
- [X] Check source spans
- [ ] Check malformed input
```

Move rather than duplicate the source subtree. Keep linked IDs stable. Carry
over the workflow and materialize inherited tags and energy where necessary
to preserve meaning. For example, keep `:health:` when extracting the run.
On inlining, restore heading depth and remove the now-redundant external parent.
Keep an epic with a workflow keyword as a headline so it stays on the agenda.

## Inert Org templates

Templates are data-only Org notes, never executable code, template languages or
active work. They live in a vault-root `templates.org` file. Each template
definition is a top-level headline with a property drawer declaring a required
unique `ID`, `EXP_TYPE: note`, `EXP_TEMPLATE: task|project|note`, and an optional
unique `EXP_KEY` selector:

```org
* Weekly review template
:PROPERTIES:
:ID: 01a2ad65-f003-7316-97ed-f82500000001
:EXP_KEY: TPL-WEEKLY
:EXP_TYPE: note
:EXP_TEMPLATE: task
:END:
#+BEGIN_EXAMPLE
* TODO Weekly review :routine:
SCHEDULED: <2026-12-28 Mon +1w>
:PROPERTIES:
:ID: template-local-task
:EFFORT: 0:45
:END:
- [ ] Review inbox
#+END_EXAMPLE
```

The `templates.org` preamble must not declare a file property drawer. Every
headline in the file is a top-level definition and has no child headlines.
A definition has no planning line and no body outside one Org example block,
apart from blank lines. Missing, duplicate or misordered example blocks,
malformed drawers or properties, and any other layout are refused with
`templates.org:<line>` diagnostics. Definitions are indexed as neither work nor
notes: their titles, IDs, keys and opaque example payloads never appear in
search, lists, boards, agendas or task counts.

The example-block payload is one complete level-one Org subtree. It may start
with one optional `#+TODO:` declaration used only to interpret the payload's
workflow keywords; that declaration is validation-only and is stripped from
instantiated output. The rest of the payload preamble must be blank. After the
root headline, the payload body may contain Org block delimiters
(`#+BEGIN_*`/`#+END_*` or dynamic `#+BEGIN:`/`#+END:`), but other `#+` file
metadata or keyword directives (for example `#+FILETAGS:` or `#+TITLE:`) are
refused outside literal blocks and are never copied. Payload nodes follow
schema v1 except that `EXP_PARENT`, `EXP_KEY`, `EXP_TEMPLATE`, `EXP_SCHEMA` and
additive `ID+` are refused. IDs in
the payload are template-local symbols: they must be unique but are never
reused on instantiation. Every task node needs a workflow keyword; a task
template root must use an active keyword, a project template root must declare
`EXP_TYPE: project`, and a note template root must be an unkeyworded note.

Only Org `id:` links in copied payload lines outside literal blocks are
rewritten. That includes active content inside non-literal blocks such as
`QUOTE`, `CENTER`, special or nested blocks; literal blocks (`SRC`, `EXAMPLE`,
`EXPORT`, `COMMENT` and `VERSE`) are left byte for byte. Every such link target
must match an ID defined by a node in the same payload; the link target is
replaced with that node's fresh instance ID while keeping the link description
and surrounding bytes. Links to external or
unresolved IDs are refused, as are links introduced by the instance title that
target nodes not created by the instance. Other links (including `https:` and
`attachment:` links), literal blocks and unknown Org syntax are copied byte for
byte. Relations to nodes outside the template are added after instantiation;
no placeholder language or external ID rewriting exists.

Instantiating a template into an existing vault-relative `.org` file requires
that destination file's complete revision and a private coordination directory
outside the vault. The destination must be a discovered regular Org file other
than `templates.org`, with supported workflow declarations, no diagnostics,
UTF-8 BOM, lone CR or `Local Variables:` footer. Every copied headline keyword
must be declared by the destination workflow with matching terminal semantics,
and parsing the result with that workflow must not reinterpret any copied
headline. For task templates an optional state override must name a declared
active destination workflow keyword and replaces only the root keyword.

Instantiation allocates fresh UUIDv7 `ID` values for every copied headline,
replacing existing payload `ID` values or inserting an `ID` property where
missing, and inserts `EXP_TYPE: task` on an untyped task template root. It
never reuses or copies a template definition ID, payload local ID or key, and
no created ID may collide with an existing indexed vault ID. All other
properties, children, planning lines, drawers, LOGBOOKs, body text, checklists,
tabs, Unicode and line endings in the copied subtree are preserved. The root
headline title is replaced with the required plain-text title input: nonempty,
trimmed, single-line, at most 4096 bytes, no control characters, and refused if
it would parse as headline metadata, tags, priority or a link to a non-created
node. Template bytes are never modified.

The instantiated subtree is appended at the destination end at top level,
without touching existing bytes. If a nonempty destination does not end in a
newline, its existing EOF line-ending style is inserted before the subtree.
The payload's own line endings and formatting are otherwise preserved without
normalization. Validation and preview are read-only; preview reports candidate
fresh UUIDv7 IDs, rewritten links, candidate hashes and the exact append edit
(byte offset, removed bytes and inserted bytes). Instantiation allocates fresh
UUIDv7 IDs, rechecks the destination revision before writing, leaves zero
writes on stale, ambiguous or malformed input, and reports the committed IDs,
link rewrites, exact inserted bytes and resulting revision.

## Compatibility and migration

Keep shared views and templates in version-controlled Org notes. Saved view
notes use the inert property format above; templates live in `templates.org`
using the [Inert Org templates](#inert-org-templates) format. V1 reserves no
executable view or template syntax. Keep credentials, paths, key bindings,
window state, display overrides and index files device-local. Reading saved
view notes requires no migration and never writes files.

Preserve unrecognized text, properties, blocks and formatting byte for byte
outside edited spans. Never execute embedded code. For unsupported schema
versions allow inspection only. Do not guess missing semantics on write.

To adopt v1, snapshot the files, preview the selected nodes, add missing IDs
and types, and mark the file version. Keep existing workflow meanings. A
second pass must leave already migrated nodes unchanged. Compare titles,
states, hierarchy and links before accepting the diff. Restore the snapshot
to roll back before further edits; otherwise revert only the migration hunks
and check incoming links. Never require an index to recover current state.
