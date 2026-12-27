use exponential_core::{LocalDate, LocalDateTime, LocalTime, PlanningTime};

/// Gregorian calendar date using 1970-01-01 as day 0, matching index timestamp parsing.
pub fn local_date_from_ymd(year: i32, month: u8, day: u8) -> Option<LocalDate> {
    LocalDate::from_ymd(year, month, day)
}

pub(crate) fn parse_org_timestamp(raw: &str) -> Option<PlanningTime> {
    parse_timestamp(raw, '<', '>')
}

pub(crate) fn parse_closed_timestamp(raw: &str) -> Option<PlanningTime> {
    parse_timestamp(raw, '[', ']')
}

fn parse_timestamp(raw: &str, open: char, close: char) -> Option<PlanningTime> {
    let rest = raw.trim().strip_prefix(open)?;
    let end = rest.find(close)?;
    let inner = &rest[..end];
    let date = parse_ymd(inner.get(..10)?)?;
    let tail = inner.get(10..)?;
    if tail.is_empty() {
        return Some(PlanningTime::Date(date));
    }
    if !tail.starts_with([' ', '\t']) {
        return None;
    }
    for token in tail.split_whitespace() {
        if looks_like_time(token) {
            let time = parse_hh_mm(token.get(..5)?)?;
            return Some(PlanningTime::DateTime(LocalDateTime { date, time }));
        }
    }
    Some(PlanningTime::Date(date))
}

fn parse_ymd(slice: &str) -> Option<LocalDate> {
    let bytes = slice.as_bytes();
    if bytes.len() != 10 || !slice.is_ascii() || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year = parse_digits(&slice[0..4])? as i32;
    let month = parse_digits(&slice[5..7])? as u8;
    let day = parse_digits(&slice[8..10])? as u8;
    local_date_from_ymd(year, month, day)
}

fn looks_like_time(token: &str) -> bool {
    let bytes = token.as_bytes();
    bytes.len() >= 5
        && bytes[0].is_ascii_digit()
        && bytes[1].is_ascii_digit()
        && bytes[2] == b':'
        && bytes[3].is_ascii_digit()
        && bytes[4].is_ascii_digit()
        && (bytes.len() == 5 || bytes[5] == b'-')
}

fn parse_hh_mm(slice: &str) -> Option<LocalTime> {
    let hour = parse_digits(&slice[0..2])?;
    let minute = parse_digits(&slice[3..5])?;
    if hour >= 24 || minute >= 60 {
        return None;
    }
    LocalTime::from_minutes((hour * 60 + minute) as u16)
}

fn parse_digits(slice: &str) -> Option<u32> {
    if slice.is_empty() || !slice.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    slice.parse::<u32>().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_civil_dates_with_leap_years_and_epoch() {
        assert_eq!(local_date_from_ymd(1970, 1, 1).unwrap().day_number(), 0);
        assert_eq!(local_date_from_ymd(1969, 12, 31).unwrap().day_number(), -1);
        assert_eq!(
            local_date_from_ymd(2000, 3, 1).unwrap().day_number()
                - local_date_from_ymd(2000, 2, 29).unwrap().day_number(),
            1
        );
        assert_eq!(local_date_from_ymd(1900, 2, 29), None);
        assert_eq!(local_date_from_ymd(2026, 2, 29), None);
        assert_eq!(local_date_from_ymd(2026, 13, 1), None);
    }

    #[test]
    fn parses_org_active_timestamps_ranges_and_times() {
        let date = local_date_from_ymd(2026, 12, 24).unwrap();
        assert_eq!(
            parse_org_timestamp("<2026-12-24 Thu>"),
            Some(PlanningTime::Date(date))
        );
        assert_eq!(
            parse_org_timestamp("<2026-12-24>"),
            Some(PlanningTime::Date(date))
        );
        assert_eq!(
            parse_org_timestamp("<2026-12-24 Thu .+1w -2d>"),
            Some(PlanningTime::Date(date))
        );
        assert_eq!(
            parse_org_timestamp("<2026-12-24 Thu 09:30>"),
            Some(PlanningTime::DateTime(LocalDateTime {
                date,
                time: LocalTime::from_minutes(9 * 60 + 30).unwrap(),
            }))
        );
        assert_eq!(
            parse_org_timestamp("<2026-12-24 Thu 09:30-10:45 +1w>--<2026-12-26 Sat 12:00>"),
            Some(PlanningTime::DateTime(LocalDateTime {
                date,
                time: LocalTime::from_minutes(9 * 60 + 30).unwrap(),
            }))
        );
        assert_eq!(parse_org_timestamp("[2026-12-24 Thu]"), None);
        assert_eq!(parse_org_timestamp("<2026-12-24 Thu 24:00>"), None);
        assert_eq!(parse_org_timestamp("<2026-12-24Thu>"), None);
    }

    #[test]
    fn parses_inactive_closed_timestamps() {
        let date = local_date_from_ymd(2026, 12, 24).unwrap();
        assert_eq!(
            parse_closed_timestamp("[2026-12-24 Thu]"),
            Some(PlanningTime::Date(date))
        );
        assert_eq!(
            parse_closed_timestamp("[2026-12-24 Thu 09:30]"),
            Some(PlanningTime::DateTime(LocalDateTime {
                date,
                time: LocalTime::from_minutes(9 * 60 + 30).unwrap(),
            }))
        );
        assert_eq!(parse_closed_timestamp("<2026-12-24 Thu>"), None);
        assert_eq!(parse_closed_timestamp("[2026-02-29]"), None);
    }

    #[test]
    fn ignores_malformed_multibyte_timestamps_without_panicking() {
        assert_eq!(parse_org_timestamp("<2026-12-☃>"), None);
        assert_eq!(parse_org_timestamp("<☃026-12-20>"), None);
        assert_eq!(parse_closed_timestamp("[2026-12-☃]"), None);
        assert_eq!(parse_closed_timestamp("[☃026-12-20]"), None);
        assert_eq!(
            parse_org_timestamp("<2026-12-20 Sun ☃>"),
            Some(PlanningTime::Date(
                local_date_from_ymd(2026, 12, 20).unwrap()
            ))
        );
    }
}
