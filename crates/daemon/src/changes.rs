use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::{MethodRegistry, RegistryError, RpcError};

const HISTORY_LIMIT: usize = 128;
const EVENT_BYTES: usize = 4096;

#[derive(Clone)]
pub struct ChangeFeed {
    stream: Arc<str>,
    state: Arc<Mutex<History>>,
}

#[derive(Default)]
struct History {
    sequence: u64,
    events: VecDeque<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    stream: String,
    cursor: u64,
}

impl ChangeFeed {
    pub fn new(stream: impl Into<String>) -> Result<Self, RpcError> {
        let stream = stream.into();
        if stream.trim().is_empty() || stream.len() > 128 {
            return Err(RpcError::invalid_params("stream must be 1–128 bytes"));
        }
        Ok(Self {
            stream: stream.into(),
            state: Arc::new(Mutex::new(History::default())),
        })
    }

    pub fn publish(&self, actor: &str, change: Value) -> Result<u64, RpcError> {
        validate_label(actor, "actor")?;
        if serde_json::to_vec(&change).map_or(true, |v| v.len() > EVENT_BYTES) {
            return Err(RpcError::invalid_params("change exceeds 4096 bytes"));
        }
        let mut history = self.state.lock().map_err(|_| unavailable())?;
        let sequence = history.sequence.checked_add(1).ok_or_else(unavailable)?;
        history.sequence = sequence;
        history.events.push_back(json!({
            "sequence": sequence, "actor": actor, "change": change
        }));
        if history.events.len() > HISTORY_LIMIT {
            history.events.pop_front();
        }
        Ok(sequence)
    }

    pub fn register(&self, registry: &mut MethodRegistry) -> Result<(), RegistryError> {
        registry.ensure_available(&["changes.subscribe", "changes.poll"])?;
        let feed = self.clone();
        registry.register("changes.subscribe", move |params| {
            crate::server::expect_no_params(params)?;
            let history = feed.state.lock().map_err(|_| unavailable())?;
            Ok(json!({ "stream": &*feed.stream, "cursor": history.sequence }))
        })?;
        let feed = self.clone();
        registry.register("changes.poll", move |params| feed.poll(params))
    }

    fn poll(&self, params: Option<Value>) -> Result<Value, RpcError> {
        let cursor: Cursor = serde_json::from_value(params.unwrap_or(Value::Null))
            .map_err(|_| RpcError::invalid_params("expected stream and cursor"))?;
        let history = self.state.lock().map_err(|_| unavailable())?;
        if cursor.stream != *self.stream || cursor.cursor > history.sequence {
            return Err(RpcError::new(
                -32005,
                "change cursor requires resynchronization",
            ));
        }
        let oldest = history
            .events
            .front()
            .and_then(|event| event["sequence"].as_u64());
        if oldest.is_some_and(|first| cursor.cursor < first - 1) {
            return Err(RpcError::new(
                -32005,
                "change cursor requires resynchronization",
            ));
        }
        let events: Vec<_> = history
            .events
            .iter()
            .filter(|event| {
                event["sequence"]
                    .as_u64()
                    .is_some_and(|n| n > cursor.cursor)
            })
            .cloned()
            .collect();
        Ok(json!({ "stream": &*self.stream, "cursor": history.sequence, "events": events }))
    }
}

pub(crate) fn validate_label(value: &str, name: &str) -> Result<(), RpcError> {
    if value.trim().is_empty() || value.len() > 128 {
        return Err(RpcError::invalid_params(format!(
            "{name} must be 1–128 bytes"
        )));
    }
    Ok(())
}

pub(crate) fn unavailable() -> RpcError {
    RpcError::new(-32006, "service state unavailable")
}
