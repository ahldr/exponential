use std::error::Error;
use std::fmt;

pub(crate) const AUTH_METHOD: &str = "auth.authenticate";

#[derive(Clone)]
pub struct AuthToken {
    secret: String,
}

impl AuthToken {
    pub fn new(secret: impl Into<String>) -> Result<Self, AuthTokenError> {
        let secret = secret.into();
        if secret.trim().is_empty() {
            return Err(AuthTokenError::Empty);
        }
        Ok(Self { secret })
    }

    pub fn verify(&self, candidate: &str) -> bool {
        constant_time_eq(self.secret.as_bytes(), candidate.as_bytes())
    }
}

impl fmt::Debug for AuthToken {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("AuthToken([redacted])")
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AuthTokenError {
    Empty,
}

impl fmt::Display for AuthTokenError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => formatter.write_str("authentication token must not be empty or blank"),
        }
    }
}

impl Error for AuthTokenError {}

// Avoid early returns on length or byte mismatch so verification does not leak prefix length.
fn constant_time_eq(expected: &[u8], provided: &[u8]) -> bool {
    let mut diff = expected.len() ^ provided.len();
    let max_len = expected.len().max(provided.len());
    for idx in 0..max_len {
        let expected_byte = expected.get(idx).copied().unwrap_or(0);
        let provided_byte = provided.get(idx).copied().unwrap_or(0);
        diff |= usize::from(expected_byte ^ provided_byte);
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_empty_and_blank_tokens() {
        assert_eq!(AuthToken::new("").unwrap_err(), AuthTokenError::Empty);
        assert_eq!(AuthToken::new(" \t\n").unwrap_err(), AuthTokenError::Empty);
    }

    #[test]
    fn verifies_exact_match_and_redacts_debug_output() {
        let token = AuthToken::new("s3cr3t-token").unwrap();
        assert!(token.verify("s3cr3t-token"));
        assert!(!token.verify("s3cr3t-toke"));
        assert!(!token.verify("s3cr3t-token!"));
        assert!(!token.verify("S3CR3T-TOKEN"));
        assert_eq!(format!("{token:?}"), "AuthToken([redacted])");
    }
}
