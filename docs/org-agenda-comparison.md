# Emacs Org Agenda vs. Exponential scheduling and recurrence

**Task:** ROAM-4  
**Core modules verified:** [`crates/core/src/planning.rs`](../crates/core/src/planning.rs), [`crates/core/src/recurrence.rs`](../crates/core/src/recurrence.rs)  
**Schema and decision:** [Org schema v1](org-schema.md), [ADR 0008](adr/0008-org-roam-interoperability.md)

This note compares concrete scheduling, repeater, habit, and completion-log examples between Emacs Org mode (`org-agenda`, `org-auto-repeat-maybe`, `org-habit`) and Exponential (`exponential-core`).

> **Verification scope:** Every Exponential outcome below is verified against the unit tests and implementation in `crates/core/src/planning.rs` and `crates/core/src/recurrence.rs` (`nix develop -c just check`). Emacs (`emacs`) is not installed in this local environment, so live Emacs batch verification was not run locally (untested target); the Emacs column documents standard Org mode behavior by inspection and remains to be cross-checked in an Emacs environment.

---

## 1. `SCHEDULED` vs. `DEADLINE`

In both systems, `SCHEDULED` indicates when work may start and `DEADLINE` indicates when work is due. Exponential evaluates them independently into `PlanningStatus { available, externally_blocked, reminder_suppressed, urgency }` via `PlanningConstraints::evaluate(LocalNow)`.

| Org example & evaluation time | Emacs Org Agenda | Exponential (`PlanningConstraints`) |
| --- | --- | --- |
| `SCHEDULED: <2026-12-20 Sun>`<br>`DEADLINE: <2026-12-24 Thu>`<br>Evaluated at `2026-12-19 09:00` | Hidden from daily agenda as scheduled (future start); deadline appears if within `org-deadline-warning-days` (default 14d: `In 5 d.:`). | `available = false` (`now.date < 2026-12-20`), `urgency = Urgency::Upcoming`. |
| `DEADLINE: <2026-12-19 Sat>` (date-only)<br>Evaluated at `2026-12-19 23:59` | Due today (`Deadline:` on `2026-12-19`), not yet overdue. | `available = true`, `urgency = Urgency::Due` (date-only deadline runs through the end of its local calendar day). |
| `DEADLINE: <2026-12-19 Sat>` (date-only)<br>Evaluated at `2026-12-20 00:00` | Overdue (`1 d. ago:` on `2026-12-20`). | `available = true`, `urgency = Urgency::Overdue` (`now.date > 2026-12-19`). |
| `DEADLINE: <2026-12-19 Sat 10:00>` (date-time)<br>Evaluated at `2026-12-19 10:00` vs. `10:01` | Shown on `2026-12-19` at `10:00` in the time grid; overdue once past `10:00`. | At `10:00`: `Urgency::Due`. At `10:01`: `Urgency::Overdue` (`now > at`). |
| `SCHEDULED: <2026-12-21 Mon 10:00>`<br>`DEADLINE: <2026-12-20 Sun>`<br>Evaluated at `2026-12-21 09:00` | Both `Sched.` (overdue/upcoming) and `Deadline:` rules can surface the entry in the agenda. | `available = false` (scheduled time `10:00` not reached yet) and `urgency = Urgency::Overdue` (`deadline` passed). Deadline urgency never overrides `available`. |

Note: Emacs uses `org-deadline-warning-days` (and per-timestamp `-Nd` warning cookies) to pull future deadlines into today's agenda. Exponential's `PlanningConstraints` treats any future deadline before `today` as `Urgency::Upcoming` and leaves lead-time filtering to queries (for example `deadline:+7d` in [Org schema v1](org-schema.md)).

---

## 2. Repeaters (`+`, `++`, `.+`, month-end clamping, hours)

`Repeater::advance(current, completed_at)` implements Org's three repeater kinds over units `h`, `d`, `w`, `m`, and `y`:

| Example | Completed at (`LocalNow`) | Emacs (`org-auto-repeat-maybe`) | Exponential (`Repeater::advance`) | Notes |
| --- | --- | --- | --- | --- |
| `<2026-12-01 Tue +1w>` (cumulative) | `2026-12-19 09:00` | `<2026-12-08 Tue +1w>` | `<2026-12-08 Tue +1w>` | Advances exactly one interval from `<2026-12-01>`, even if still in the past. |
| `<2026-12-01 Tue ++1w>` (catch-up) | `2026-12-19 09:00` | `<2026-12-22 Tue ++1w>` | `<2026-12-22 Tue ++1w>` | Advances by whole multiples of `1w` from `2026-12-01` (`+21d`) until strictly after `2026-12-19`. |
| `<2026-12-28 Mon ++1w>` (early completion) | `2026-12-19 09:00` | `<2027-01-04 Mon ++1w>` | `<2027-01-04 Mon ++1w>` | Still advances at least one interval past the scheduled occurrence. |
| `<2026-12-18 Fri 18:00 ++1d>` (timed catch-up) | `2026-12-19 14:30` | Advances past now (preserves `18:00`) | `<2026-12-19 Fri 18:00 ++1d>` | Because `18:00 > 14:30`, catching up lands later the same day. If scheduled at `09:00`, it advances to `2026-12-20 09:00`. |
| `<2026-12-01 Tue 07:15 .+2d>` (restart) | `2026-12-19 14:30` | `<2026-12-21 Mon 07:15 .+2d>` | `<2026-12-21 Mon 07:15 .+2d>` | Adds `2d` to completion date `2026-12-19` while preserving `07:15` wall-clock time. |
| `<2026-01-31 Sat +1m>` (month-end clamping) | `2026-01-31 09:00` | Calendar overflow (`encode-time` turns Feb 31 into `2026-03-03`) | `<2026-02-28 Sat +1m>` | Exponential uses `LocalDate::add_months` and clamps to the target month's length (`2024-01-31 +1m -> 2024-02-29`, `2024-02-29 +1y -> 2025-02-28`). |
| `<2026-01-31 Sat ++1m>` (anchor catch-up) | `2026-03-15 09:00` | Advances iteratively month by month | `<2026-03-31 Tue ++1m>` | Catch-up computes `anchor.add_months(steps * 1)` from `2026-01-31`, avoiding day-of-month drift (`28` vs `31`). |
| `<2026-12-31 Thu 22:15 +6h>` (hour rollover) | `2026-12-31 22:15` | `<2027-01-01 Fri 04:15 +6h>` | `<2027-01-01 Fri 04:15 +6h>` | Hour repeaters advance exact minutes across midnight and year boundaries. |
| `<2026-12-19 Sat ++6h>` (date-only + hours) | `2026-12-19 14:30` | Date-only timestamp gains or shifts time depending on Org setup | `<2026-12-19 Sat 18:00 ++6h>` | Exponential treats date-only inputs as `00:00` and promotes the result to `PlanningTime::DateTime`. |
| `<2026-12-19 Sat 08:00 .+6h>` (hour restart) | `2026-12-19 21:45` | `<2026-12-20 Sun 03:45 .+6h>` | `<2026-12-20 Sun 03:45 .+6h>` | Restarts from `completed_at` (`21:45 + 6h`), rolling to `03:45` next day. |

---

## 3. Habits (`STYLE: habit`)

Example habit:

```org
** NEXT [#A] Morning run :outdoors:
SCHEDULED: <2026-12-17 Thu .+2d/4d>
:PROPERTIES:
:ID: 01a28f3f-29fa-7638-b952-782342943517
:STYLE: habit
:END:
```

With completions logged on `2026-12-11` and `2026-12-15` (and `parse_habit_repeater(".+2d/4d")` giving `min = 2d`, `max = 4d`):

- **Evaluated on `today = 2026-12-19`:**
  - `org-habit`: Within the `4d` upper bound from `2026-12-15` (`2026-12-15 + 4d = 2026-12-19`), shown in the alert/yellow-to-green window as due today without breaking consistency.
  - Exponential (`HabitSpec::evaluate`): `status = HabitStatus::Due`, `streak = 2`, `missed_occurrences = 0`, `next_occurrence = 2026-12-17`, `last_completion = Some(2026-12-15)`.
- **Evaluated on `today = 2026-12-20`:**
  - `org-habit`: Past the `4d` bound (`2026-12-19`); shown as overdue (red phase) with a missed gap after `2026-12-19`.
  - Exponential (`HabitSpec::evaluate`): `status = HabitStatus::Overdue`, `streak = 0` (`2026-12-15` to `2026-12-20` is 5 days, exceeding `4d`), `missed_occurrences = 1`.
- **Same-day and future completion dates:**
  - `HabitSpec::evaluate` filters out dates `> today`, sorts, and deduplicates same-day entries (matching `org-habit`, which treats multiple completions on one day as a single completion in the consistency graph).
- **When completed on `today = 2026-12-19` (daily `+1d` habit, history `[2026-12-17, 2026-12-18, 2026-12-18, 2026-12-19, 2026-12-25]`):**
  - Exponential returns `status = HabitStatus::CompletedToday`, `streak = 3` (ignoring the duplicate `12-18` and future `12-25`), `missed_occurrences = 0`, `next_occurrence = 2026-12-20`.
- **Validation:**
  - `HabitSpec::new` rejects `max_interval < repeater.interval` (e.g. `.+4d/2d`) with `HabitError::MaxIntervalShorterThanRepeater`.
  - `HabitSpec` supports `+`, `++`, and `.+` repeaters uniformly; `org-habit` traditionally restricts or warns on habits that do not use `.+` or `++`.

---

## 4. Completion `LOGBOOK` entries

Given:

```org
** NEXT [#A] Morning run :outdoors:
SCHEDULED: <2026-12-19 Sat .+2d>
DEADLINE: <2026-12-21 Mon>
:PROPERTIES:
:ID: 01a28f3f-29fa-7638-b952-782342943517
:END:
```

When completed to `DONE` at `2026-12-19 09:30` under `#+TODO: TODO NEXT | DONE CANCELLED`:

- **Emacs (`org-auto-repeat-maybe` with `org-log-repeat`):**
  - Advances `SCHEDULED` (`<2026-12-21 Mon .+2d>`), leaves non-repeating `DEADLINE` untouched (`<2026-12-21 Mon>`), resets state to `REPEAT_TO_STATE` (or `org-todo-repeat-to-state`, else first TODO state `TODO`), sets `LAST_REPEAT`, and prepends to `:LOGBOOK:`:
    ```org
    - State "DONE"       from "NEXT"       [2026-12-19 Sat 09:30]
    ```
- **Exponential (`complete_repeating` + `CompletionLogEntry::format_org_entry`):**
  - Retains the node's `ID` (`01a28f3f-29fa-7638-b952-782342943517`).
  - Advances any timestamp carrying a repeater (`SCHEDULED` -> `2026-12-21`; `DEADLINE` stays `2026-12-21`).
  - Resets workflow state to explicit `reopen_state` (if given, e.g. `Some(NEXT)`) or `workflow.first_active()` (`TODO`).
  - Formats `CompletionLogEntry` with the exact Org `%-12s` quoted-state alignment:
    ```org
    - State "DONE"       from "NEXT"       [2026-12-19 Sat 09:30]
    ```
  - With a non-empty note (`Some("Completed 5km loop")`), appends ` \\` and indents each line by two spaces:
    ```org
    - State "DONE"       from "NEXT"       [2026-12-19 Sat 09:30] \\
      Completed 5km loop
    ```

---

## 5. Explicit differences and non-goals

1. **Separate availability and suppression vs. overloading `SCHEDULED`:**
   Emacs Org Agenda commonly reschedules `SCHEDULED` or relies on custom properties/states to defer or snooze an item. Exponential keeps `scheduled`, `deferred_until`, `snoozed_until`, and `externally_blocked` as orthogonal fields on `PlanningConstraints`: `deferred_until` delays `available` without mutating `SCHEDULED`, and `snoozed_until` only sets `reminder_suppressed` without hiding `available` or `urgency`.
2. **Caller-supplied local wall time (`LocalNow`) without reading `TZ`:**
   `crates/core` never reads the system clock or `TZ` environment variable; `LocalDate` uses proleptic Gregorian day numbers (`1970-01-01 = 0`) and `LocalTime` uses minutes after local midnight (`0..1440`). Time-zone selection belongs to callers/adapters.
3. **No Emacs Lisp evaluation (`%%(diary-...)`, hooks, custom agenda functions):**
   Exponential treats vault content strictly as data and never executes Elisp diary sexps or Org source blocks. Unsupported timestamp forms (including `%%(...)` expressions) are preserved verbatim by file operations rather than evaluated.
4. **Calendar clamping vs. `encode-time` overflow:**
   Exponential clamps month/year arithmetic to the target month's length (`2026-01-31 +1m -> 2026-02-28`) and resolves `++1m` directly from the original anchor (`2026-01-31 ++1m` past `2026-03-15 -> 2026-03-31`) instead of letting `encode-time` overflow February dates into March.
5. **Pure domain evaluation vs. file drawers:**
   `crates/core` returns structured results (`PlanningStatus`, `HabitEvaluation`, `RepeatCompletion`) without touching files; reading/writing `:LOGBOOK:`, `LAST_REPEAT`, and `REPEAT_TO_STATE` on Org drawers is handled in outer crates (`crates/org` and adapters).
