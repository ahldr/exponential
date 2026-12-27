use std::error::Error;
use std::fmt;
use std::num::NonZeroU32;

use crate::{
    LocalDate, LocalDateTime, LocalNow, LocalTime, NodeRef, PlanningTime, Weekday, Workflow,
    WorkflowState,
};

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum RepeaterKind {
    Cumulative,
    CatchUp,
    Restart,
}

impl RepeaterKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Cumulative => "+",
            Self::CatchUp => "++",
            Self::Restart => ".+",
        }
    }
}

impl fmt::Display for RepeaterKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum RepeatUnit {
    Hour,
    Day,
    Week,
    Month,
    Year,
}

impl RepeatUnit {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Hour => "h",
            Self::Day => "d",
            Self::Week => "w",
            Self::Month => "m",
            Self::Year => "y",
        }
    }

    const fn parse_char(ch: char) -> Option<Self> {
        match ch {
            'h' => Some(Self::Hour),
            'd' => Some(Self::Day),
            'w' => Some(Self::Week),
            'm' => Some(Self::Month),
            'y' => Some(Self::Year),
            _ => None,
        }
    }
}

impl fmt::Display for RepeatUnit {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct RepeatInterval {
    pub value: NonZeroU32,
    pub unit: RepeatUnit,
}

impl RepeatInterval {
    pub fn new(value: u32, unit: RepeatUnit) -> Result<Self, RepeaterError> {
        let value = NonZeroU32::new(value).ok_or(RepeaterError::ZeroValue)?;
        Ok(Self { value, unit })
    }
}

impl fmt::Display for RepeatInterval {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}{}", self.value, self.unit)
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct Repeater {
    pub kind: RepeaterKind,
    pub interval: RepeatInterval,
}

impl Repeater {
    pub fn new(kind: RepeaterKind, value: u32, unit: RepeatUnit) -> Result<Self, RepeaterError> {
        Ok(Self {
            kind,
            interval: RepeatInterval::new(value, unit)?,
        })
    }

    /// Advance a planning timestamp according to Org repeater semantics.
    ///
    /// - `d`/`w`/`m`/`y` preserve wall-clock time on `PlanningTime::DateTime`.
    /// - `h` advances exact hours across day rollovers, treating date-only inputs as `00:00`.
    /// - `++` advances by multiples of the interval from `current` (at least once) until strictly after `completed_at`.
    pub fn advance(
        self,
        current: PlanningTime,
        completed_at: LocalNow,
    ) -> Result<PlanningTime, RepeaterError> {
        let now = completed_at.0;
        if self.interval.unit == RepeatUnit::Hour {
            let base = match current {
                PlanningTime::Date(date) => LocalDateTime {
                    date,
                    time: LocalTime::from_minutes(0).expect("midnight is valid"),
                },
                PlanningTime::DateTime(dt) => dt,
            };
            let next = advance_hours_repeater(self.kind, base, self.interval.value.get(), now)?;
            return Ok(PlanningTime::DateTime(next));
        }
        match current {
            PlanningTime::Date(date) => {
                let next = match self.kind {
                    RepeaterKind::Cumulative => add_calendar_steps(date, self.interval, 1)?,
                    RepeaterKind::Restart => add_calendar_steps(now.date, self.interval, 1)?,
                    RepeaterKind::CatchUp => catch_up_date(date, self.interval, now.date, true)?,
                };
                Ok(PlanningTime::Date(next))
            }
            PlanningTime::DateTime(dt) => {
                let next_date = match self.kind {
                    RepeaterKind::Cumulative => add_calendar_steps(dt.date, self.interval, 1)?,
                    RepeaterKind::Restart => add_calendar_steps(now.date, self.interval, 1)?,
                    RepeaterKind::CatchUp => {
                        let strict_after = dt.time <= now.time;
                        catch_up_date(dt.date, self.interval, now.date, strict_after)?
                    }
                };
                Ok(PlanningTime::DateTime(LocalDateTime {
                    date: next_date,
                    time: dt.time,
                }))
            }
        }
    }
}

impl fmt::Display for Repeater {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}{}", self.kind, self.interval)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RepeaterError {
    Empty,
    InvalidPrefix,
    InvalidValue,
    ValueOverflow,
    ZeroValue,
    UnknownUnit,
    InvalidMaxInterval,
    DateOverflow,
}

impl fmt::Display for RepeaterError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => f.write_str("repeater must not be empty"),
            Self::InvalidPrefix => f.write_str("repeater must start with '+', '++', or '.+'"),
            Self::InvalidValue => f.write_str("repeater value must be a positive integer"),
            Self::ValueOverflow => f.write_str("repeater value exceeds u32 range"),
            Self::ZeroValue => f.write_str("repeater value must be greater than zero"),
            Self::UnknownUnit => f.write_str("repeater unit must be one of h, d, w, m, y"),
            Self::InvalidMaxInterval => {
                f.write_str("habit repeater allows at most one '/max' bound")
            }
            Self::DateOverflow => {
                f.write_str("repeater calculation exceeded representable date range")
            }
        }
    }
}

impl Error for RepeaterError {}

pub fn parse_repeater(input: &str) -> Result<Repeater, RepeaterError> {
    if input.is_empty() {
        return Err(RepeaterError::Empty);
    }
    let (kind, rest) = if let Some(rest) = input.strip_prefix(".+") {
        (RepeaterKind::Restart, rest)
    } else if let Some(rest) = input.strip_prefix("++") {
        (RepeaterKind::CatchUp, rest)
    } else if let Some(rest) = input.strip_prefix('+') {
        (RepeaterKind::Cumulative, rest)
    } else {
        return Err(RepeaterError::InvalidPrefix);
    };
    let interval = parse_repeat_interval(rest)?;
    Ok(Repeater { kind, interval })
}

pub fn parse_habit_repeater(
    input: &str,
) -> Result<(Repeater, Option<RepeatInterval>), RepeaterError> {
    let Some((min_str, max_str)) = input.split_once('/') else {
        return Ok((parse_repeater(input)?, None));
    };
    if max_str.contains('/') {
        return Err(RepeaterError::InvalidMaxInterval);
    }
    let repeater = parse_repeater(min_str)?;
    let max_interval = parse_repeat_interval(max_str)?;
    Ok((repeater, Some(max_interval)))
}

fn parse_repeat_interval(input: &str) -> Result<RepeatInterval, RepeaterError> {
    if input.is_empty() {
        return Err(RepeaterError::InvalidValue);
    }
    if input.starts_with(['+', '.']) {
        return Err(RepeaterError::InvalidPrefix);
    }
    let (idx, unit_char) = input
        .char_indices()
        .next_back()
        .ok_or(RepeaterError::InvalidValue)?;
    let unit = RepeatUnit::parse_char(unit_char).ok_or(RepeaterError::UnknownUnit)?;
    let digits = &input[..idx];
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(RepeaterError::InvalidValue);
    }
    let value: u32 = digits.parse().map_err(|_| RepeaterError::ValueOverflow)?;
    RepeatInterval::new(value, unit)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct HabitSpec {
    pub scheduled: PlanningTime,
    pub repeater: Repeater,
    pub max_interval: Option<RepeatInterval>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HabitStatus {
    Upcoming,
    Due,
    Overdue,
    CompletedToday,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct HabitEvaluation {
    pub status: HabitStatus,
    pub streak: u32,
    pub missed_occurrences: u32,
    pub next_occurrence: LocalDate,
    pub completed_today: bool,
    pub last_completion: Option<LocalDate>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HabitError {
    MaxIntervalShorterThanRepeater,
}

impl fmt::Display for HabitError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MaxIntervalShorterThanRepeater => {
                f.write_str("habit max interval must be at least as long as the repeater interval")
            }
        }
    }
}

impl Error for HabitError {}

impl HabitSpec {
    pub fn new(
        scheduled: PlanningTime,
        repeater: Repeater,
        max_interval: Option<RepeatInterval>,
    ) -> Result<Self, HabitError> {
        if let Some(max) = max_interval
            && is_shorter_interval(max, repeater.interval, scheduled.date())
        {
            return Err(HabitError::MaxIntervalShorterThanRepeater);
        }
        Ok(Self {
            scheduled,
            repeater,
            max_interval,
        })
    }

    pub fn evaluate(
        &self,
        completions: &[LocalDate],
        today: LocalDate,
    ) -> Result<HabitEvaluation, RepeaterError> {
        let mut history: Vec<LocalDate> = completions
            .iter()
            .copied()
            .filter(|&date| date <= today)
            .collect();
        history.sort_unstable();
        history.dedup();

        let last_completion = history.last().copied();
        let completed_today = last_completion == Some(today);
        let scheduled_date = self.scheduled.date();
        let allowed = self.max_interval.unwrap_or(self.repeater.interval);
        let streak = compute_streak(&history, allowed, today);

        if completed_today {
            let next_occurrence = if scheduled_date > today {
                scheduled_date
            } else {
                advance_habit_date(scheduled_date, self.repeater, today)?
            };
            return Ok(HabitEvaluation {
                status: HabitStatus::CompletedToday,
                streak,
                missed_occurrences: 0,
                next_occurrence,
                completed_today: true,
                last_completion,
            });
        }

        let max_due = habit_max_due(
            scheduled_date,
            self.repeater.interval,
            self.max_interval,
            last_completion,
        )?;
        let (status, missed_occurrences) = if today < scheduled_date {
            (HabitStatus::Upcoming, 0)
        } else if today <= max_due {
            (HabitStatus::Due, 0)
        } else {
            (
                HabitStatus::Overdue,
                count_missed_occurrences(max_due, self.repeater.interval, today),
            )
        };

        Ok(HabitEvaluation {
            status,
            streak,
            missed_occurrences,
            next_occurrence: scheduled_date,
            completed_today: false,
            last_completion,
        })
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompletionLogEntry {
    pub from_state: String,
    pub to_state: String,
    pub completed_at: LocalNow,
    pub note: Option<String>,
}

/// Format a local wall-clock instant as an Org planning timestamp `[YYYY-MM-DD Dow HH:MM]`.
pub fn format_org_timestamp(completed_at: LocalNow) -> String {
    let dt = completed_at.0;
    let (year, month, day) = dt.date.to_ymd();
    let dow = weekday_abbr(dt.date);
    format!(
        "[{year:04}-{month:02}-{day:02} {dow} {:02}:{:02}]",
        dt.time.hour(),
        dt.time.minute()
    )
}

impl CompletionLogEntry {
    /// Format in Emacs Org-mode `LOGBOOK` state-change syntax.
    ///
    /// Example without note: `- State "DONE"       from "TODO"       [2026-12-19 Sat 09:30]`
    pub fn format_org_entry(&self) -> String {
        let to_quoted = format!("\"{}\"", self.to_state);
        let from_quoted = format!("\"{}\"", self.from_state);
        let timestamp = format_org_timestamp(self.completed_at);
        let header = format!("- State {to_quoted:<12} from {from_quoted:<12} {timestamp}");
        let Some(note) = self.note.as_deref().filter(|note| !note.is_empty()) else {
            return header;
        };
        let mut out = format!("{header} \\\\");
        for line in note.lines() {
            out.push_str("\n  ");
            out.push_str(line);
        }
        out
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RepeatingTimestamp {
    pub time: PlanningTime,
    pub repeater: Option<Repeater>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RepeatingTask {
    pub id: NodeRef,
    pub state: WorkflowState,
    pub scheduled: Option<RepeatingTimestamp>,
    pub deadline: Option<RepeatingTimestamp>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RepeatCompletion {
    pub id: NodeRef,
    pub state: WorkflowState,
    pub scheduled: Option<RepeatingTimestamp>,
    pub deadline: Option<RepeatingTimestamp>,
    pub log_entry: CompletionLogEntry,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RepeatError {
    MissingRepeater,
    UnknownCurrentState,
    CurrentStateIsTerminal,
    UnknownCompletionState,
    NonTerminalCompletionState,
    UnknownTargetState,
    TerminalTargetState,
    NoActiveWorkflowState,
    Repeater(RepeaterError),
}

impl fmt::Display for RepeatError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::MissingRepeater => {
                f.write_str("repeating task has no repeater on SCHEDULED or DEADLINE")
            }
            Self::UnknownCurrentState => {
                f.write_str("current task state is not recognized in workflow")
            }
            Self::CurrentStateIsTerminal => {
                f.write_str("cannot complete a task already in a terminal state")
            }
            Self::UnknownCompletionState => {
                f.write_str("completion state is not recognized in workflow")
            }
            Self::NonTerminalCompletionState => f.write_str("completion state must be terminal"),
            Self::UnknownTargetState => f.write_str("reopen state is not recognized in workflow"),
            Self::TerminalTargetState => f.write_str("reopen state must be active (non-terminal)"),
            Self::NoActiveWorkflowState => {
                f.write_str("workflow has no active state to reopen into")
            }
            Self::Repeater(err) => err.fmt(f),
        }
    }
}

impl Error for RepeatError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Repeater(err) => Some(err),
            _ => None,
        }
    }
}

/// Complete one occurrence of a repeating task, retaining its identity and advancing planning timestamps.
pub fn complete_repeating(
    task: &RepeatingTask,
    workflow: &Workflow,
    completion_state: &WorkflowState,
    reopen_state: Option<&WorkflowState>,
    completed_at: LocalNow,
    note: Option<String>,
) -> Result<RepeatCompletion, RepeatError> {
    let has_repeater = task.scheduled.is_some_and(|ts| ts.repeater.is_some())
        || task.deadline.is_some_and(|ts| ts.repeater.is_some());
    if !has_repeater {
        return Err(RepeatError::MissingRepeater);
    }
    if !is_recognized(workflow, &task.state) {
        return Err(RepeatError::UnknownCurrentState);
    }
    if task.state.is_terminal() {
        return Err(RepeatError::CurrentStateIsTerminal);
    }
    if !is_recognized(workflow, completion_state) {
        return Err(RepeatError::UnknownCompletionState);
    }
    if !completion_state.is_terminal() {
        return Err(RepeatError::NonTerminalCompletionState);
    }
    let next_state = match reopen_state {
        Some(target) => {
            if !is_recognized(workflow, target) {
                return Err(RepeatError::UnknownTargetState);
            }
            if target.is_terminal() {
                return Err(RepeatError::TerminalTargetState);
            }
            target.clone()
        }
        None => workflow
            .first_active()
            .ok_or(RepeatError::NoActiveWorkflowState)?,
    };

    let scheduled = advance_optional(task.scheduled, completed_at)?;
    let deadline = advance_optional(task.deadline, completed_at)?;

    Ok(RepeatCompletion {
        id: task.id.clone(),
        state: next_state,
        scheduled,
        deadline,
        log_entry: CompletionLogEntry {
            from_state: task.state.keyword().to_owned(),
            to_state: completion_state.keyword().to_owned(),
            completed_at,
            note,
        },
    })
}

fn is_recognized(workflow: &Workflow, state: &WorkflowState) -> bool {
    workflow.recognize(state.keyword()).as_ref() == Some(state)
}

fn advance_optional(
    timestamp: Option<RepeatingTimestamp>,
    completed_at: LocalNow,
) -> Result<Option<RepeatingTimestamp>, RepeatError> {
    let Some(ts) = timestamp else {
        return Ok(None);
    };
    let time = match ts.repeater {
        Some(repeater) => repeater
            .advance(ts.time, completed_at)
            .map_err(RepeatError::Repeater)?,
        None => ts.time,
    };
    Ok(Some(RepeatingTimestamp {
        time,
        repeater: ts.repeater,
    }))
}

fn advance_hours_repeater(
    kind: RepeaterKind,
    current: LocalDateTime,
    hours: u32,
    now: LocalDateTime,
) -> Result<LocalDateTime, RepeaterError> {
    let step_minutes = i128::from(hours) * 60;
    match kind {
        RepeaterKind::Cumulative => add_minutes(current, step_minutes),
        RepeaterKind::Restart => add_minutes(now, step_minutes),
        RepeaterKind::CatchUp => {
            let cur_total = total_minutes(current);
            let now_total = total_minutes(now);
            let steps = if cur_total > now_total {
                1
            } else {
                (now_total - cur_total) / step_minutes + 1
            };
            let delta = steps
                .checked_mul(step_minutes)
                .ok_or(RepeaterError::DateOverflow)?;
            add_minutes(current, delta)
        }
    }
}

fn total_minutes(dt: LocalDateTime) -> i128 {
    i128::from(dt.date.day_number()) * 1440 + i128::from(dt.time.minutes())
}

fn add_minutes(dt: LocalDateTime, delta_minutes: i128) -> Result<LocalDateTime, RepeaterError> {
    let next = total_minutes(dt)
        .checked_add(delta_minutes)
        .ok_or(RepeaterError::DateOverflow)?;
    let day = i32::try_from(next.div_euclid(1440)).map_err(|_| RepeaterError::DateOverflow)?;
    let minute = next.rem_euclid(1440) as u16;
    Ok(LocalDateTime {
        date: LocalDate::from_day_number(day),
        time: LocalTime::from_minutes(minute).expect("rem_euclid(1440) is within a day"),
    })
}

fn add_calendar_steps(
    date: LocalDate,
    interval: RepeatInterval,
    steps: i64,
) -> Result<LocalDate, RepeaterError> {
    let value = i64::from(interval.value.get());
    let next = match interval.unit {
        RepeatUnit::Hour => {
            let days = i64::from(interval.value.get().div_ceil(24)).checked_mul(steps);
            days.and_then(|d| date.add_days(d))
        }
        RepeatUnit::Day => value.checked_mul(steps).and_then(|d| date.add_days(d)),
        RepeatUnit::Week => value
            .checked_mul(7)
            .and_then(|w| w.checked_mul(steps))
            .and_then(|d| date.add_days(d)),
        RepeatUnit::Month => value.checked_mul(steps).and_then(|m| date.add_months(m)),
        RepeatUnit::Year => value.checked_mul(steps).and_then(|y| date.add_years(y)),
    };
    next.ok_or(RepeaterError::DateOverflow)
}

fn catch_up_date(
    anchor: LocalDate,
    interval: RepeatInterval,
    reference: LocalDate,
    strict_after: bool,
) -> Result<LocalDate, RepeaterError> {
    match interval.unit {
        RepeatUnit::Day | RepeatUnit::Week => {
            let unit_days = if interval.unit == RepeatUnit::Week {
                7_i128
            } else {
                1_i128
            };
            let step = i128::from(interval.value.get()) * unit_days;
            let steps = if anchor > reference || (!strict_after && anchor == reference) {
                1_i128
            } else {
                let diff = i128::from(reference.day_number()) - i128::from(anchor.day_number());
                if strict_after {
                    diff / step + 1
                } else {
                    (diff + step - 1) / step
                }
            };
            let delta = steps.checked_mul(step).ok_or(RepeaterError::DateOverflow)?;
            let delta = i64::try_from(delta).map_err(|_| RepeaterError::DateOverflow)?;
            anchor.add_days(delta).ok_or(RepeaterError::DateOverflow)
        }
        RepeatUnit::Month | RepeatUnit::Year => {
            let unit_months = if interval.unit == RepeatUnit::Year {
                12_i64
            } else {
                1_i64
            };
            let month_step = i64::from(interval.value.get()) * unit_months;
            let (cur_y, cur_m, _) = anchor.to_ymd();
            let (ref_y, ref_m, _) = reference.to_ymd();
            let months_diff =
                (i64::from(ref_y) - i64::from(cur_y)) * 12 + (i64::from(ref_m) - i64::from(cur_m));
            let mut steps = if months_diff > 0 {
                (months_diff / month_step).max(1)
            } else {
                1
            };
            loop {
                let total = steps
                    .checked_mul(month_step)
                    .ok_or(RepeaterError::DateOverflow)?;
                let candidate = anchor
                    .add_months(total)
                    .ok_or(RepeaterError::DateOverflow)?;
                if candidate > reference || (!strict_after && candidate == reference) {
                    return Ok(candidate);
                }
                steps = steps.checked_add(1).ok_or(RepeaterError::DateOverflow)?;
            }
        }
        RepeatUnit::Hour => unreachable!("hour repeaters are handled by advance_hours_repeater"),
    }
}

fn advance_habit_date(
    scheduled: LocalDate,
    repeater: Repeater,
    today: LocalDate,
) -> Result<LocalDate, RepeaterError> {
    let interval = if repeater.interval.unit == RepeatUnit::Hour {
        RepeatInterval::new(repeater.interval.value.get().div_ceil(24), RepeatUnit::Day)?
    } else {
        repeater.interval
    };
    match repeater.kind {
        RepeaterKind::Cumulative => add_calendar_steps(scheduled, interval, 1),
        RepeaterKind::Restart => add_calendar_steps(today, interval, 1),
        RepeaterKind::CatchUp => catch_up_date(scheduled, interval, today, true),
    }
}

fn habit_max_due(
    scheduled_date: LocalDate,
    min_interval: RepeatInterval,
    max_interval: Option<RepeatInterval>,
    last_completion: Option<LocalDate>,
) -> Result<LocalDate, RepeaterError> {
    let Some(max) = max_interval else {
        return Ok(scheduled_date);
    };
    if let Some(last) = last_completion {
        return Ok(add_calendar_steps(last, max, 1)?.max(scheduled_date));
    }
    extra_interval_date(scheduled_date, min_interval, max)
}

fn extra_interval_date(
    base: LocalDate,
    min: RepeatInterval,
    max: RepeatInterval,
) -> Result<LocalDate, RepeaterError> {
    match (to_hours(max), to_hours(min)) {
        (Some(max_h), Some(min_h)) if max_h > min_h => {
            let extra_days = ((max_h - min_h) + 23) / 24;
            let extra_days = i64::try_from(extra_days).map_err(|_| RepeaterError::DateOverflow)?;
            return base.add_days(extra_days).ok_or(RepeaterError::DateOverflow);
        }
        (Some(_), Some(_)) => return Ok(base),
        _ => {}
    }
    match (to_months(max), to_months(min)) {
        (Some(max_m), Some(min_m)) if max_m > min_m => {
            let extra_months =
                i64::try_from(max_m - min_m).map_err(|_| RepeaterError::DateOverflow)?;
            return base
                .add_months(extra_months)
                .ok_or(RepeaterError::DateOverflow);
        }
        (Some(_), Some(_)) => return Ok(base),
        _ => {}
    }
    let min_end = add_calendar_steps(base, min, 1)?;
    let max_end = add_calendar_steps(base, max, 1)?;
    if max_end <= min_end {
        return Ok(base);
    }
    let extra_days = i64::from(max_end.day_number()) - i64::from(min_end.day_number());
    base.add_days(extra_days).ok_or(RepeaterError::DateOverflow)
}

fn to_hours(interval: RepeatInterval) -> Option<i128> {
    let v = i128::from(interval.value.get());
    match interval.unit {
        RepeatUnit::Hour => Some(v),
        RepeatUnit::Day => Some(v * 24),
        RepeatUnit::Week => Some(v * 24 * 7),
        RepeatUnit::Month | RepeatUnit::Year => None,
    }
}

fn to_months(interval: RepeatInterval) -> Option<i128> {
    let v = i128::from(interval.value.get());
    match interval.unit {
        RepeatUnit::Month => Some(v),
        RepeatUnit::Year => Some(v * 12),
        RepeatUnit::Hour | RepeatUnit::Day | RepeatUnit::Week => None,
    }
}

fn approx_hours_scaled(interval: RepeatInterval) -> i128 {
    if let Some(hours) = to_hours(interval) {
        hours * 400
    } else {
        // 365.2425 days/year * 24 hours/day / 12 months/year * 400 = 292_194.
        to_months(interval).expect("month or year unit") * 292_194
    }
}

fn is_shorter_interval(max: RepeatInterval, min: RepeatInterval, anchor: LocalDate) -> bool {
    if let (Some(max_h), Some(min_h)) = (to_hours(max), to_hours(min)) {
        return max_h < min_h;
    }
    if let (Some(max_m), Some(min_m)) = (to_months(max), to_months(min)) {
        return max_m < min_m;
    }
    match (
        add_calendar_steps(anchor, max, 1),
        add_calendar_steps(anchor, min, 1),
    ) {
        (Ok(max_end), Ok(min_end)) => max_end < min_end,
        (Ok(_), Err(RepeaterError::DateOverflow)) => true,
        (Err(RepeaterError::DateOverflow), Ok(_)) => false,
        _ => approx_hours_scaled(max) < approx_hours_scaled(min),
    }
}

fn compute_streak(history: &[LocalDate], allowed: RepeatInterval, today: LocalDate) -> u32 {
    let Some(&latest) = history.last() else {
        return 0;
    };
    if !within_interval(latest, today, allowed) {
        return 0;
    }
    let mut streak = 1_u32;
    for pair in history.windows(2).rev() {
        if within_interval(pair[0], pair[1], allowed) {
            streak = streak.saturating_add(1);
        } else {
            break;
        }
    }
    streak
}

fn within_interval(from: LocalDate, to: LocalDate, allowed: RepeatInterval) -> bool {
    match add_calendar_steps(from, allowed, 1) {
        Ok(limit) => to <= limit,
        Err(RepeaterError::DateOverflow) => true,
        Err(_) => false,
    }
}

fn count_missed_occurrences(max_due: LocalDate, interval: RepeatInterval, today: LocalDate) -> u32 {
    match interval.unit {
        RepeatUnit::Hour | RepeatUnit::Day | RepeatUnit::Week => {
            let value = i128::from(interval.value.get());
            let step_days = match interval.unit {
                RepeatUnit::Hour => i128::from(interval.value.get().div_ceil(24)),
                RepeatUnit::Day => value,
                RepeatUnit::Week => value * 7,
                _ => unreachable!(),
            };
            let diff = i128::from(today.day_number()) - i128::from(max_due.day_number());
            let count = (diff - 1) / step_days + 1;
            u32::try_from(count).unwrap_or(u32::MAX)
        }
        RepeatUnit::Month | RepeatUnit::Year => {
            let unit_months = if interval.unit == RepeatUnit::Year {
                12_i64
            } else {
                1_i64
            };
            let month_step = i64::from(interval.value.get()) * unit_months;
            let (cur_y, cur_m, _) = max_due.to_ymd();
            let (today_y, today_m, _) = today.to_ymd();
            let months_diff = (i64::from(today_y) - i64::from(cur_y)) * 12
                + (i64::from(today_m) - i64::from(cur_m));
            let mut count = if months_diff > 0 {
                months_diff / month_step
            } else {
                0
            };
            while let Some(total) = count.checked_mul(month_step)
                && let Some(candidate) = max_due.add_months(total)
                && candidate < today
            {
                count += 1;
            }
            u32::try_from(count).unwrap_or(u32::MAX)
        }
    }
}

fn weekday_abbr(date: LocalDate) -> &'static str {
    match Weekday::from_date(date) {
        Weekday::Monday => "Mon",
        Weekday::Tuesday => "Tue",
        Weekday::Wednesday => "Wed",
        Weekday::Thursday => "Thu",
        Weekday::Friday => "Fri",
        Weekday::Saturday => "Sat",
        Weekday::Sunday => "Sun",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{NodeId, WorkflowDeclaration};

    fn date(year: i32, month: u8, day: u8) -> LocalDate {
        LocalDate::from_ymd(year, month, day).unwrap()
    }

    fn dt(year: i32, month: u8, day: u8, hour: u16, minute: u16) -> LocalDateTime {
        LocalDateTime {
            date: date(year, month, day),
            time: LocalTime::from_minutes(hour * 60 + minute).unwrap(),
        }
    }

    fn now(year: i32, month: u8, day: u8, hour: u16, minute: u16) -> LocalNow {
        LocalNow(dt(year, month, day, hour, minute))
    }

    fn workflow() -> Workflow {
        Workflow::new(WorkflowDeclaration {
            active: vec!["TODO".into(), "NEXT".into()],
            terminal: vec!["DONE".into(), "CANCELLED".into()],
        })
        .unwrap()
    }

    #[test]
    fn calendar_conversions_and_month_year_clamping() {
        assert_eq!(date(1970, 1, 1).day_number(), 0);
        assert_eq!(LocalDate::from_day_number(0).to_ymd(), (1970, 1, 1));
        assert_eq!(date(1969, 12, 31).day_number(), -1);
        assert_eq!(LocalDate::from_day_number(-1).to_ymd(), (1969, 12, 31));
        assert_eq!(LocalDate::from_ymd(2026, 2, 29), None);
        assert_eq!(LocalDate::from_ymd(1900, 2, 29), None);
        assert_eq!(
            LocalDate::from_ymd(2000, 2, 29).unwrap().day_number(),
            11_016
        );
        assert_eq!(date(2026, 1, 31).add_months(1), Some(date(2026, 2, 28)));
        assert_eq!(date(2024, 1, 31).add_months(1), Some(date(2024, 2, 29)));
        assert_eq!(date(2026, 1, 31).add_months(2), Some(date(2026, 3, 31)));
        assert_eq!(date(2026, 12, 15).add_months(1), Some(date(2027, 1, 15)));
        assert_eq!(date(2026, 1, 15).add_months(-1), Some(date(2025, 12, 15)));
        assert_eq!(date(2024, 2, 29).add_years(1), Some(date(2025, 2, 28)));
        assert_eq!(date(2024, 2, 29).add_years(4), Some(date(2028, 2, 29)));
    }

    #[test]
    fn parse_and_format_repeaters_and_reject_invalid_syntax() {
        for raw in [
            "+6h", "+1d", "+2w", "+1m", "+1y", "++1d", "++2w", "++1m", ".+2d", ".+1y",
        ] {
            let parsed = parse_repeater(raw).unwrap();
            assert_eq!(parsed.to_string(), raw);
        }
        assert_eq!(
            parse_habit_repeater(".+2d/4d").unwrap(),
            (
                Repeater::new(RepeaterKind::Restart, 2, RepeatUnit::Day).unwrap(),
                Some(RepeatInterval::new(4, RepeatUnit::Day).unwrap()),
            )
        );

        assert_eq!(parse_repeater(""), Err(RepeaterError::Empty));
        assert_eq!(parse_repeater("1w"), Err(RepeaterError::InvalidPrefix));
        assert_eq!(parse_repeater("+++1d"), Err(RepeaterError::InvalidPrefix));
        assert_eq!(parse_repeater("+0d"), Err(RepeaterError::ZeroValue));
        assert_eq!(parse_repeater("++00w"), Err(RepeaterError::ZeroValue));
        assert_eq!(parse_repeater("+1D"), Err(RepeaterError::UnknownUnit));
        assert_eq!(parse_repeater("+1é"), Err(RepeaterError::UnknownUnit));
        assert_eq!(parse_repeater("+d"), Err(RepeaterError::InvalidValue));
        assert_eq!(parse_repeater("+ 1d"), Err(RepeaterError::InvalidValue));
        assert_eq!(
            parse_repeater("+999999999999d"),
            Err(RepeaterError::ValueOverflow)
        );
        assert_eq!(
            parse_habit_repeater(".+2d/0d"),
            Err(RepeaterError::ZeroValue)
        );
        assert_eq!(
            parse_habit_repeater(".+2d/+4d"),
            Err(RepeaterError::InvalidPrefix)
        );
        assert_eq!(
            parse_habit_repeater(".+2d/4d/6d"),
            Err(RepeaterError::InvalidMaxInterval)
        );
    }

    #[test]
    fn advance_implements_cumulative_catch_up_restart_and_rollovers() {
        let plus_week = parse_repeater("+1w").unwrap();
        assert_eq!(
            plus_week
                .advance(
                    PlanningTime::Date(date(2026, 12, 1)),
                    now(2026, 12, 19, 9, 0)
                )
                .unwrap(),
            PlanningTime::Date(date(2026, 12, 8))
        );

        let catch_up_week = parse_repeater("++1w").unwrap();
        assert_eq!(
            catch_up_week
                .advance(
                    PlanningTime::Date(date(2026, 12, 1)),
                    now(2026, 12, 19, 9, 0)
                )
                .unwrap(),
            PlanningTime::Date(date(2026, 12, 22))
        );
        // Completing early still advances at least one interval past the scheduled occurrence.
        assert_eq!(
            catch_up_week
                .advance(
                    PlanningTime::Date(date(2026, 12, 28)),
                    now(2026, 12, 19, 9, 0)
                )
                .unwrap(),
            PlanningTime::Date(date(2027, 1, 4))
        );

        // Date-time catch-up compares wall-clock time on the completion date and preserves it.
        let catch_up_day = parse_repeater("++1d").unwrap();
        assert_eq!(
            catch_up_day
                .advance(
                    PlanningTime::DateTime(dt(2026, 12, 18, 18, 0)),
                    now(2026, 12, 19, 14, 30)
                )
                .unwrap(),
            PlanningTime::DateTime(dt(2026, 12, 19, 18, 0))
        );
        assert_eq!(
            catch_up_day
                .advance(
                    PlanningTime::DateTime(dt(2026, 12, 18, 9, 0)),
                    now(2026, 12, 19, 14, 30)
                )
                .unwrap(),
            PlanningTime::DateTime(dt(2026, 12, 20, 9, 0))
        );

        let restart_two_days = parse_repeater(".+2d").unwrap();
        assert_eq!(
            restart_two_days
                .advance(
                    PlanningTime::DateTime(dt(2026, 12, 1, 7, 15)),
                    now(2026, 12, 19, 14, 30)
                )
                .unwrap(),
            PlanningTime::DateTime(dt(2026, 12, 21, 7, 15))
        );

        // Anchor-based catch-up avoids drifting Jan 31 -> Feb 28 -> Mar 28.
        let catch_up_month = parse_repeater("++1m").unwrap();
        assert_eq!(
            catch_up_month
                .advance(
                    PlanningTime::Date(date(2026, 1, 31)),
                    now(2026, 3, 15, 9, 0)
                )
                .unwrap(),
            PlanningTime::Date(date(2026, 3, 31))
        );
        assert_eq!(
            parse_repeater("+1m")
                .unwrap()
                .advance(
                    PlanningTime::Date(date(2024, 1, 31)),
                    now(2024, 1, 31, 9, 0)
                )
                .unwrap(),
            PlanningTime::Date(date(2024, 2, 29))
        );

        // Hour repeaters roll cleanly across midnight and year boundaries.
        assert_eq!(
            parse_repeater("+6h")
                .unwrap()
                .advance(
                    PlanningTime::DateTime(dt(2026, 12, 31, 22, 15)),
                    now(2026, 12, 31, 22, 15)
                )
                .unwrap(),
            PlanningTime::DateTime(dt(2027, 1, 1, 4, 15))
        );
        assert_eq!(
            parse_repeater("++6h")
                .unwrap()
                .advance(
                    PlanningTime::Date(date(2026, 12, 19)),
                    now(2026, 12, 19, 14, 30)
                )
                .unwrap(),
            PlanningTime::DateTime(dt(2026, 12, 19, 18, 0))
        );
        assert_eq!(
            parse_repeater(".+6h")
                .unwrap()
                .advance(
                    PlanningTime::DateTime(dt(2026, 12, 19, 8, 0)),
                    now(2026, 12, 19, 21, 45)
                )
                .unwrap(),
            PlanningTime::DateTime(dt(2026, 12, 20, 3, 45))
        );
    }

    #[test]
    fn habit_evaluation_tracks_status_streaks_dedup_and_missed_occurrences() {
        let (daily_rep, _) = parse_habit_repeater("+1d").unwrap();
        let daily =
            HabitSpec::new(PlanningTime::Date(date(2026, 12, 19)), daily_rep, None).unwrap();

        let completed = daily
            .evaluate(
                &[
                    date(2026, 12, 17),
                    date(2026, 12, 18),
                    date(2026, 12, 18),
                    date(2026, 12, 19),
                    date(2026, 12, 25),
                ],
                date(2026, 12, 19),
            )
            .unwrap();
        assert_eq!(
            completed,
            HabitEvaluation {
                status: HabitStatus::CompletedToday,
                streak: 3,
                missed_occurrences: 0,
                next_occurrence: date(2026, 12, 20),
                completed_today: true,
                last_completion: Some(date(2026, 12, 19)),
            }
        );

        let due = daily
            .evaluate(
                &[date(2026, 12, 17), date(2026, 12, 18)],
                date(2026, 12, 19),
            )
            .unwrap();
        assert_eq!(due.status, HabitStatus::Due);
        assert_eq!(due.streak, 2);
        assert_eq!(due.missed_occurrences, 0);
        assert_eq!(due.next_occurrence, date(2026, 12, 19));

        let overdue = HabitSpec::new(PlanningTime::Date(date(2026, 12, 16)), daily_rep, None)
            .unwrap()
            .evaluate(
                &[date(2026, 12, 14), date(2026, 12, 15)],
                date(2026, 12, 19),
            )
            .unwrap();
        assert_eq!(overdue.status, HabitStatus::Overdue);
        assert_eq!(overdue.streak, 0);
        assert_eq!(overdue.missed_occurrences, 3);
        assert_eq!(overdue.next_occurrence, date(2026, 12, 16));

        // Habit with min/max window (.+2d/4d) stays Due through last + 4d and allows up to 4d gaps.
        let (rep, max) = parse_habit_repeater(".+2d/4d").unwrap();
        assert_eq!(
            HabitSpec::new(
                PlanningTime::Date(date(2026, 12, 19)),
                parse_repeater(".+4d").unwrap(),
                Some(RepeatInterval::new(2, RepeatUnit::Day).unwrap())
            ),
            Err(HabitError::MaxIntervalShorterThanRepeater)
        );
        let windowed = HabitSpec::new(PlanningTime::Date(date(2026, 12, 17)), rep, max).unwrap();
        let in_window = windowed
            .evaluate(
                &[date(2026, 12, 11), date(2026, 12, 15)],
                date(2026, 12, 19),
            )
            .unwrap();
        assert_eq!(in_window.status, HabitStatus::Due);
        assert_eq!(in_window.streak, 2);
        assert_eq!(in_window.missed_occurrences, 0);

        let past_window = windowed
            .evaluate(
                &[date(2026, 12, 11), date(2026, 12, 15)],
                date(2026, 12, 20),
            )
            .unwrap();
        assert_eq!(past_window.status, HabitStatus::Overdue);
        assert_eq!(past_window.streak, 0);
        assert_eq!(past_window.missed_occurrences, 1);
    }

    #[test]
    fn mixed_unit_habit_intervals_enforce_bounds_and_first_run_window() {
        for raw in ["+1m/2d", "+1m/27d", "+35d/1m", "+1y/52w"] {
            let (rep, max) = parse_habit_repeater(raw).unwrap();
            assert_eq!(
                HabitSpec::new(PlanningTime::Date(date(2026, 12, 1)), rep, max),
                Err(HabitError::MaxIntervalShorterThanRepeater),
                "expected {raw} to be rejected"
            );
        }

        // Calendar-exact mixed boundary: 30d < Jan (31d), 30d >= Feb (28d).
        let (rep_30, max_30) = parse_habit_repeater("+1m/30d").unwrap();
        assert_eq!(
            HabitSpec::new(PlanningTime::Date(date(2026, 1, 1)), rep_30, max_30),
            Err(HabitError::MaxIntervalShorterThanRepeater)
        );
        assert!(HabitSpec::new(PlanningTime::Date(date(2026, 2, 1)), rep_30, max_30).is_ok());

        // +2d/1m with no prior completion: Dec 1 + (31d - 2d) = Dec 30.
        let (rep_dm, max_dm) = parse_habit_repeater("+2d/1m").unwrap();
        let dm = HabitSpec::new(PlanningTime::Date(date(2026, 12, 1)), rep_dm, max_dm).unwrap();
        let in_window = dm.evaluate(&[], date(2026, 12, 30)).unwrap();
        assert_eq!(in_window.status, HabitStatus::Due);
        assert_eq!(in_window.missed_occurrences, 0);
        let past_window = dm.evaluate(&[], date(2026, 12, 31)).unwrap();
        assert_eq!(past_window.status, HabitStatus::Overdue);
        assert_eq!(past_window.missed_occurrences, 1);

        // +1m/45d with no prior completion: Dec 1 + (45d - 31d) = Dec 15.
        let (rep_md, max_md) = parse_habit_repeater("+1m/45d").unwrap();
        let md = HabitSpec::new(PlanningTime::Date(date(2026, 12, 1)), rep_md, max_md).unwrap();
        assert_eq!(
            md.evaluate(&[], date(2026, 12, 15)).unwrap().status,
            HabitStatus::Due
        );
        let md_overdue = md.evaluate(&[], date(2026, 12, 16)).unwrap();
        assert_eq!(md_overdue.status, HabitStatus::Overdue);
        assert_eq!(md_overdue.missed_occurrences, 1);
    }

    #[test]
    fn complete_repeating_retains_identity_advances_timestamps_and_formats_logbook() {
        let wf = workflow();
        let todo = wf.recognize("TODO").unwrap();
        let next = wf.recognize("NEXT").unwrap();
        let done = wf.recognize("DONE").unwrap();
        let id: NodeRef = NodeId::parse("01a28f3f-29fa-7638-b952-782342943517")
            .unwrap()
            .into();
        let task = RepeatingTask {
            id: id.clone(),
            state: next.clone(),
            scheduled: Some(RepeatingTimestamp {
                time: PlanningTime::Date(date(2026, 12, 19)),
                repeater: Some(parse_repeater(".+2d").unwrap()),
            }),
            deadline: Some(RepeatingTimestamp {
                time: PlanningTime::Date(date(2026, 12, 21)),
                repeater: None,
            }),
        };

        let result =
            complete_repeating(&task, &wf, &done, None, now(2026, 12, 19, 9, 30), None).unwrap();
        assert_eq!(result.id, id);
        assert_eq!(result.state, todo);
        assert_eq!(
            result.scheduled.unwrap().time,
            PlanningTime::Date(date(2026, 12, 21))
        );
        assert_eq!(
            result.deadline.unwrap().time,
            PlanningTime::Date(date(2026, 12, 21))
        );
        assert_eq!(
            result.log_entry.format_org_entry(),
            "- State \"DONE\"       from \"NEXT\"       [2026-12-19 Sat 09:30]"
        );

        let reopened = complete_repeating(
            &task,
            &wf,
            &done,
            Some(&next),
            now(2026, 12, 19, 9, 30),
            Some("Completed 5km loop".into()),
        )
        .unwrap();
        assert_eq!(reopened.state, next);
        assert_eq!(
            reopened.log_entry.format_org_entry(),
            "- State \"DONE\"       from \"NEXT\"       [2026-12-19 Sat 09:30] \\\\\n  Completed 5km loop"
        );

        let no_repeater = RepeatingTask {
            scheduled: None,
            deadline: None,
            ..task
        };
        assert_eq!(
            complete_repeating(
                &no_repeater,
                &wf,
                &done,
                None,
                now(2026, 12, 19, 9, 30),
                None
            ),
            Err(RepeatError::MissingRepeater)
        );
    }
}
