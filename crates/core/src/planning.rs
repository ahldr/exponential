/// A local calendar date represented by its day number in a caller-chosen calendar.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct LocalDate(i32);

impl LocalDate {
    pub const fn from_day_number(day: i32) -> Self {
        Self(day)
    }

    pub const fn day_number(self) -> i32 {
        self.0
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
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct LocalDateTime {
    pub date: LocalDate,
    pub time: LocalTime,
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
    match time {
        PlanningTime::Date(date) => date == now.date,
        PlanningTime::DateTime(at) => at.date == now.date,
    }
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
