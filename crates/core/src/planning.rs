/// A local calendar date represented by its proleptic Gregorian day number (`1970-01-01 = 0`).
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct LocalDate(i32);

impl LocalDate {
    pub const fn from_day_number(day: i32) -> Self {
        Self(day)
    }

    pub const fn day_number(self) -> i32 {
        self.0
    }

    pub const fn is_leap_year(year: i32) -> bool {
        let y = year as i64;
        (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
    }

    pub const fn days_in_month(year: i32, month: u8) -> u8 {
        match month {
            1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
            4 | 6 | 9 | 11 => 30,
            2 if Self::is_leap_year(year) => 29,
            2 => 28,
            _ => 0,
        }
    }

    pub const fn from_ymd(year: i32, month: u8, day: u8) -> Option<Self> {
        let max_day = Self::days_in_month(year, month);
        if max_day == 0 || day == 0 || day > max_day {
            return None;
        }
        let y = year as i64 - if month <= 2 { 1 } else { 0 };
        let era = y.div_euclid(400);
        let yoe = y - era * 400;
        let m = month as i64;
        let d = day as i64;
        let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        let days = era * 146_097 + doe - 719_468;
        if days < i32::MIN as i64 || days > i32::MAX as i64 {
            return None;
        }
        Some(Self(days as i32))
    }

    pub const fn to_ymd(self) -> (i32, u8, u8) {
        let z = self.0 as i64 + 719_468;
        let era = z.div_euclid(146_097);
        let doe = z - era * 146_097;
        let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
        let mut y = yoe + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = if mp < 10 { mp + 3 } else { mp - 9 };
        if m <= 2 {
            y += 1;
        }
        (y as i32, m as u8, d as u8)
    }

    pub const fn add_days(self, days: i64) -> Option<Self> {
        let Some(next) = (self.0 as i64).checked_add(days) else {
            return None;
        };
        if next < i32::MIN as i64 || next > i32::MAX as i64 {
            return None;
        }
        Some(Self(next as i32))
    }

    /// Add calendar months, clamping the day to the target month's last day (e.g. Jan 31 + 1m -> Feb 28/29).
    pub const fn add_months(self, months: i64) -> Option<Self> {
        let (year, month, day) = self.to_ymd();
        let total = year as i64 * 12 + (month as i64 - 1);
        let Some(target) = total.checked_add(months) else {
            return None;
        };
        let target_year_i64 = target.div_euclid(12);
        if target_year_i64 < i32::MIN as i64 || target_year_i64 > i32::MAX as i64 {
            return None;
        }
        let target_year = target_year_i64 as i32;
        let target_month = (target.rem_euclid(12) + 1) as u8;
        let max_day = Self::days_in_month(target_year, target_month);
        let target_day = if day < max_day { day } else { max_day };
        Self::from_ymd(target_year, target_month, target_day)
    }

    /// Add calendar years, clamping Feb 29 to Feb 28 in non-leap years.
    pub const fn add_years(self, years: i64) -> Option<Self> {
        let Some(months) = years.checked_mul(12) else {
            return None;
        };
        self.add_months(months)
    }
}

/// Minutes after local midnight; no time-zone conversion is performed by the core.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct LocalTime(u16);

impl LocalTime {
    pub const fn from_minutes(minutes: u16) -> Option<Self> {
        if minutes < 24 * 60 {
            Some(Self(minutes))
        } else {
            None
        }
    }

    pub const fn minutes(self) -> u16 {
        self.0
    }

    pub const fn hour(self) -> u8 {
        (self.0 / 60) as u8
    }

    pub const fn minute(self) -> u8 {
        (self.0 % 60) as u8
    }
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct LocalDateTime {
    pub date: LocalDate,
    pub time: LocalTime,
}

/// Parse an explicit local wall-clock value in `YYYY-MM-DD HH:MM` form.
pub fn parse_local_datetime(raw: &str) -> Option<LocalDateTime> {
    let bytes = raw.as_bytes();
    if bytes.len() != 16
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes[10] != b' '
        || bytes[13] != b':'
        || !bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| matches!(index, 4 | 7 | 10 | 13) || byte.is_ascii_digit())
    {
        return None;
    }
    let year = raw[0..4].parse().ok()?;
    let month: u8 = raw[5..7].parse().ok()?;
    let day: u8 = raw[8..10].parse().ok()?;
    let hour: u16 = raw[11..13].parse().ok()?;
    let minute: u16 = raw[14..16].parse().ok()?;
    if hour >= 24 || minute >= 60 {
        return None;
    }
    let date = LocalDate::from_ymd(year, month, day)?;
    let time = LocalTime::from_minutes(hour.checked_mul(60)?.checked_add(minute)?)?;
    Some(LocalDateTime { date, time })
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PlanningTime {
    Date(LocalDate),
    DateTime(LocalDateTime),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PlanningConstraints {
    pub scheduled: Option<PlanningTime>,
    pub deadline: Option<PlanningTime>,
    pub deferred_until: Option<PlanningTime>,
    pub snoozed_until: Option<LocalDateTime>,
    pub externally_blocked: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct LocalNow(pub LocalDateTime);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Urgency {
    None,
    Upcoming,
    Due,
    Overdue,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PlanningStatus {
    pub available: bool,
    pub externally_blocked: bool,
    pub reminder_suppressed: bool,
    pub urgency: Urgency,
}

impl PlanningConstraints {
    /// Evaluate dates against supplied local time. Date-only deadlines include their full day.
    pub fn evaluate(self, now: LocalNow) -> PlanningStatus {
        let current = now.0;
        let available = !self.externally_blocked
            && self.scheduled.is_none_or(|time| has_started(time, current))
            && self
                .deferred_until
                .is_none_or(|time| has_started(time, current));
        let reminder_suppressed = self.snoozed_until.is_some_and(|until| current < until);
        let urgency = self.deadline.map_or(Urgency::None, |deadline| {
            if has_ended(deadline, current) {
                Urgency::Overdue
            } else if same_day(deadline, current) {
                Urgency::Due
            } else {
                Urgency::Upcoming
            }
        });
        PlanningStatus {
            available,
            externally_blocked: self.externally_blocked,
            reminder_suppressed,
            urgency,
        }
    }
}

impl PlanningTime {
    pub(crate) const fn date(self) -> LocalDate {
        match self {
            Self::Date(date) => date,
            Self::DateTime(at) => at.date,
        }
    }
}

fn has_started(time: PlanningTime, now: LocalDateTime) -> bool {
    match time {
        PlanningTime::Date(date) => now.date >= date,
        PlanningTime::DateTime(at) => now >= at,
    }
}

fn has_ended(time: PlanningTime, now: LocalDateTime) -> bool {
    match time {
        PlanningTime::Date(date) => now.date > date,
        PlanningTime::DateTime(at) => now > at,
    }
}

fn same_day(time: PlanningTime, now: LocalDateTime) -> bool {
    time.date() == now.date
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dt(day: i32, minute: u16) -> LocalDateTime {
        LocalDateTime {
            date: LocalDate::from_day_number(day),
            time: LocalTime::from_minutes(minute).unwrap(),
        }
    }

    #[test]
    fn scheduled_and_deferred_times_control_availability_independently_of_deadline() {
        let constraints = PlanningConstraints {
            scheduled: Some(PlanningTime::DateTime(dt(10, 600))),
            deferred_until: Some(PlanningTime::Date(LocalDate::from_day_number(11))),
            deadline: Some(PlanningTime::Date(LocalDate::from_day_number(10))),
            snoozed_until: None,
            externally_blocked: false,
        };
        assert!(!constraints.evaluate(LocalNow(dt(10, 600))).available);
        let status = constraints.evaluate(LocalNow(dt(11, 0)));
        assert!(status.available);
        assert_eq!(status.urgency, Urgency::Overdue);
    }

    #[test]
    fn date_deadline_runs_through_day_and_timed_deadline_expires_after_its_minute() {
        let date_deadline = PlanningConstraints {
            deadline: Some(PlanningTime::Date(LocalDate::from_day_number(10))),
            ..empty()
        };
        assert_eq!(
            date_deadline.evaluate(LocalNow(dt(10, 1439))).urgency,
            Urgency::Due
        );
        assert_eq!(
            date_deadline.evaluate(LocalNow(dt(11, 0))).urgency,
            Urgency::Overdue
        );
        let timed = PlanningConstraints {
            deadline: Some(PlanningTime::DateTime(dt(10, 600))),
            ..empty()
        };
        assert_eq!(timed.evaluate(LocalNow(dt(10, 600))).urgency, Urgency::Due);
        assert_eq!(
            timed.evaluate(LocalNow(dt(10, 601))).urgency,
            Urgency::Overdue
        );
    }

    #[test]
    fn snoozing_suppresses_reminders_without_hiding_urgency_or_external_blocker() {
        let constraints = PlanningConstraints {
            deadline: Some(PlanningTime::Date(LocalDate::from_day_number(10))),
            snoozed_until: Some(dt(10, 700)),
            externally_blocked: true,
            ..empty()
        };
        let status = constraints.evaluate(LocalNow(dt(10, 600)));
        assert!(!status.available);
        assert!(status.externally_blocked);
        assert!(status.reminder_suppressed);
        assert_eq!(status.urgency, Urgency::Due);
        let unblocked = PlanningConstraints {
            externally_blocked: false,
            ..constraints
        };
        assert!(unblocked.evaluate(LocalNow(dt(10, 600))).available);
        assert!(
            !constraints
                .evaluate(LocalNow(dt(10, 700)))
                .reminder_suppressed
        );
    }

    #[test]
    fn parses_explicit_local_wall_clock_completion_times() {
        let parsed = parse_local_datetime("2026-12-27 08:30").unwrap();
        assert_eq!(parsed.date.to_ymd(), (2026, 12, 27));
        assert_eq!(parsed.time.hour(), 8);
        assert_eq!(parsed.time.minute(), 30);
        for invalid in [
            "2026-12-27",
            "2026-12-27T08:30",
            "2026-02-29 08:30",
            "2026-12-27 24:00",
            "2026-12-27 08:60",
            " 2026-12-27 08:30",
        ] {
            assert!(parse_local_datetime(invalid).is_none(), "{invalid}");
        }
    }

    fn empty() -> PlanningConstraints {
        PlanningConstraints {
            scheduled: None,
            deadline: None,
            deferred_until: None,
            snoozed_until: None,
            externally_blocked: false,
        }
    }
}
