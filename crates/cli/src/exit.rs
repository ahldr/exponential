use std::process::ExitCode;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u8)]
pub enum ExitStatus {
    Ok = 0,
    Usage = 2,
    Validation = 3,
    Io = 4,
    Conflict = 5,
}

impl ExitStatus {
    pub const ALL: &'static [Self] = &[
        Self::Ok,
        Self::Usage,
        Self::Validation,
        Self::Io,
        Self::Conflict,
    ];

    pub const fn code(self) -> u8 {
        self as u8
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Ok => "ok",
            Self::Usage => "usage_error",
            Self::Validation => "validation_error",
            Self::Io => "io_error",
            Self::Conflict => "conflict",
        }
    }

    pub const fn description(self) -> &'static str {
        match self {
            Self::Ok => "Command succeeded",
            Self::Usage => "Invalid arguments, unknown command or malformed option",
            Self::Validation => "Domain or input validation failed",
            Self::Io => "Vault or filesystem read/write failure",
            Self::Conflict => "Stale revision or concurrent modification conflict",
        }
    }
}

impl From<ExitStatus> for ExitCode {
    fn from(status: ExitStatus) -> Self {
        Self::from(status.code())
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CliError {
    status: ExitStatus,
    message: String,
    stderr_only: bool,
    outcome_uncertain: bool,
}

impl CliError {
    pub fn usage(message: impl Into<String>) -> Self {
        Self {
            status: ExitStatus::Usage,
            message: message.into(),
            stderr_only: false,
            outcome_uncertain: false,
        }
    }

    pub fn validation(message: impl Into<String>) -> Self {
        Self {
            status: ExitStatus::Validation,
            message: message.into(),
            stderr_only: false,
            outcome_uncertain: false,
        }
    }

    pub fn io(message: impl Into<String>) -> Self {
        Self {
            status: ExitStatus::Io,
            message: message.into(),
            stderr_only: false,
            outcome_uncertain: false,
        }
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self {
            status: ExitStatus::Conflict,
            message: message.into(),
            stderr_only: false,
            outcome_uncertain: false,
        }
    }

    pub fn uncertain(message: impl Into<String>) -> Self {
        Self {
            status: ExitStatus::Io,
            message: message.into(),
            stderr_only: false,
            outcome_uncertain: true,
        }
    }

    pub fn committed_output(message: impl Into<String>) -> Self {
        Self {
            status: ExitStatus::Io,
            message: message.into(),
            stderr_only: true,
            outcome_uncertain: true,
        }
    }

    pub const fn outcome_uncertain(&self) -> bool {
        self.outcome_uncertain
    }

    pub const fn stderr_only(&self) -> bool {
        self.stderr_only
    }

    pub const fn status(&self) -> ExitStatus {
        self.status
    }

    pub fn message(&self) -> &str {
        &self.message
    }
}
