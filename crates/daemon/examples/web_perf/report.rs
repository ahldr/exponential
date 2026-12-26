use std::fmt::Write as _;

use serde::Serialize;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Pass,
    Fail,
    Unavailable,
    Info,
}

#[derive(Clone, Debug, Serialize)]
pub struct Measurement {
    pub name: String,
    pub status: Status,
    pub value: Option<f64>,
    pub unit: &'static str,
    pub budget: Option<String>,
    pub detail: String,
}

#[derive(Default, Serialize)]
pub struct Report {
    pub measurements: Vec<Measurement>,
}

impl Report {
    pub fn info(
        &mut self,
        name: impl Into<String>,
        value: f64,
        unit: &'static str,
        detail: impl Into<String>,
    ) {
        self.measurements.push(Measurement {
            name: name.into(),
            status: Status::Info,
            value: Some(value),
            unit,
            budget: None,
            detail: detail.into(),
        });
    }

    pub fn info_text(&mut self, name: impl Into<String>, detail: impl Into<String>) {
        self.measurements.push(Measurement {
            name: name.into(),
            status: Status::Info,
            value: None,
            unit: "",
            budget: None,
            detail: detail.into(),
        });
    }

    pub fn at_most(
        &mut self,
        name: impl Into<String>,
        value: f64,
        limit: f64,
        unit: &'static str,
        detail: impl Into<String>,
    ) {
        let status = if value <= limit {
            Status::Pass
        } else {
            Status::Fail
        };
        self.measurements.push(Measurement {
            name: name.into(),
            status,
            value: Some(value),
            unit,
            budget: Some(format!("<= {limit} {unit}")),
            detail: detail.into(),
        });
    }

    pub fn unavailable(
        &mut self,
        name: impl Into<String>,
        unit: &'static str,
        detail: impl Into<String>,
    ) {
        self.measurements.push(Measurement {
            name: name.into(),
            status: Status::Unavailable,
            value: None,
            unit,
            budget: None,
            detail: detail.into(),
        });
    }

    pub fn failure_count(&self) -> usize {
        self.measurements
            .iter()
            .filter(|measurement| measurement.status == Status::Fail)
            .count()
    }

    pub fn print_human(&self) {
        for measurement in &self.measurements {
            let tag = match measurement.status {
                Status::Pass => "PASS",
                Status::Fail => "FAIL",
                Status::Unavailable => "SKIP",
                Status::Info => "INFO",
            };
            let mut line = format!("[{tag}] {}", measurement.name);
            if let Some(value) = measurement.value {
                let _ = write!(line, ": {value:.2} {}", measurement.unit);
            }
            if let Some(budget) = &measurement.budget {
                let _ = write!(line, " (budget {budget})");
            }
            if !measurement.detail.is_empty() {
                let _ = write!(line, " — {}", measurement.detail);
            }
            println!("{line}");
        }
        println!(
            "summary: {} pass, {} fail, {} unavailable, {} info",
            self.measurements
                .iter()
                .filter(|measurement| measurement.status == Status::Pass)
                .count(),
            self.failure_count(),
            self.measurements
                .iter()
                .filter(|measurement| measurement.status == Status::Unavailable)
                .count(),
            self.measurements
                .iter()
                .filter(|measurement| measurement.status == Status::Info)
                .count()
        );
        if self.failure_count() == 0 {
            println!("result: budget checks passed (unavailable checks recorded)");
        } else {
            println!("result: {} budget check(s) failed", self.failure_count());
        }
    }
}
