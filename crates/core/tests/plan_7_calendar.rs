use exponential_core::{
    LocalDate, LocalDateTime, LocalNow, LocalTime, PlanningTime, RepeatUnit, Repeater, RepeaterKind,
};

fn date(year: i32, month: u8, day: u8) -> LocalDate {
    LocalDate::from_ymd(year, month, day).unwrap()
}

fn datetime(year: i32, month: u8, day: u8, hour: u16, minute: u16) -> LocalDateTime {
    LocalDateTime {
        date: date(year, month, day),
        time: LocalTime::from_minutes(hour * 60 + minute).unwrap(),
    }
}

#[test]
fn monthly_and_yearly_repeats_clamp_at_calendar_boundaries() {
    let now = LocalNow(datetime(2024, 1, 31, 12, 0));
    for (unit, from, expected) in [
        (RepeatUnit::Month, date(2024, 1, 31), date(2024, 2, 29)),
        (RepeatUnit::Month, date(2025, 1, 31), date(2025, 2, 28)),
        (RepeatUnit::Month, date(2025, 12, 31), date(2026, 1, 31)),
        (RepeatUnit::Year, date(2024, 2, 29), date(2025, 2, 28)),
    ] {
        let repeat = Repeater::new(RepeaterKind::Cumulative, 1, unit).unwrap();
        assert_eq!(
            repeat.advance(PlanningTime::Date(from), now).unwrap(),
            PlanningTime::Date(expected)
        );
    }
}

#[test]
fn calendar_repeats_preserve_wall_time_across_spring_and_fall_transitions() {
    let repeat = Repeater::new(RepeaterKind::Cumulative, 1, RepeatUnit::Day).unwrap();
    for (from, expected) in [
        (datetime(2026, 3, 7, 2, 30), datetime(2026, 3, 8, 2, 30)),
        (datetime(2026, 10, 31, 1, 30), datetime(2026, 11, 1, 1, 30)),
    ] {
        assert_eq!(
            repeat
                .advance(PlanningTime::DateTime(from), LocalNow(from))
                .unwrap(),
            PlanningTime::DateTime(expected)
        );
    }
}

#[test]
fn missed_occurrences_follow_each_repeater_policy() {
    let scheduled = datetime(2026, 1, 31, 9, 0);
    let completed = LocalNow(datetime(2026, 3, 15, 17, 0));
    for (kind, expected) in [
        (RepeaterKind::Cumulative, datetime(2026, 2, 28, 9, 0)),
        (RepeaterKind::CatchUp, datetime(2026, 3, 31, 9, 0)),
        (RepeaterKind::Restart, datetime(2026, 4, 15, 9, 0)),
    ] {
        let repeat = Repeater::new(kind, 1, RepeatUnit::Month).unwrap();
        assert_eq!(
            repeat
                .advance(PlanningTime::DateTime(scheduled), completed)
                .unwrap(),
            PlanningTime::DateTime(expected)
        );
    }
}
