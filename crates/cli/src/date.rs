use std::time::{SystemTime, UNIX_EPOCH};

use exponential_core::LocalDate;
use exponential_index::local_date_from_ymd;

use crate::exit::CliError;

pub fn parse_iso_date(raw: &str) -> Result<LocalDate, CliError> {
    let bytes = raw.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes[0..4].iter().all(u8::is_ascii_digit)
        || !bytes[5..7].iter().all(u8::is_ascii_digit)
        || !bytes[8..10].iter().all(u8::is_ascii_digit)
    {
        return Err(CliError::validation(format!(
            "invalid date {raw:?}; expected YYYY-MM-DD"
        )));
    }

    let year: i32 = raw[0..4]
        .parse()
        .map_err(|_| CliError::validation(format!("invalid date {raw:?}; expected YYYY-MM-DD")))?;
    let month: u8 = raw[5..7]
        .parse()
        .map_err(|_| CliError::validation(format!("invalid date {raw:?}; expected YYYY-MM-DD")))?;
    let day: u8 = raw[8..10]
        .parse()
        .map_err(|_| CliError::validation(format!("invalid date {raw:?}; expected YYYY-MM-DD")))?;

    local_date_from_ymd(year, month, day).ok_or_else(|| {
        CliError::validation(format!(
            "invalid calendar date {raw:?}; expected a valid YYYY-MM-DD date"
        ))
    })
}

pub fn format_iso_date(date: LocalDate) -> String {
    let z = i64::from(date.day_number()) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}")
}

pub fn today_utc() -> Result<LocalDate, CliError> {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| CliError::io(format!("system clock precedes 1970-01-01: {error}")))?;
    let days = i32::try_from(duration.as_secs() / 86_400)
        .map_err(|_| CliError::io("system clock date out of range"))?;
    Ok(LocalDate::from_day_number(days))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_formats_calendar_dates() {
        for raw in ["1970-01-01", "2000-02-29", "2026-12-19", "2100-03-01"] {
            let date = parse_iso_date(raw).unwrap();
            assert_eq!(format_iso_date(date), raw);
        }
        assert_eq!(parse_iso_date("1970-01-01").unwrap().day_number(), 0);
    }

    #[test]
    fn rejects_malformed_and_invalid_calendar_dates() {
        for invalid in ["2026-02-29", "2026-13-01", "2026-1-1", "today", ""] {
            let error = parse_iso_date(invalid).unwrap_err();
            assert_eq!(error.status(), crate::exit::ExitStatus::Validation);
        }
    }
}
