use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde::Deserialize;
use serde_json::Value;

use crate::changes::{unavailable, validate_label};
use crate::{MethodRegistry, RegistryError, RpcError};

const MAX_KEYS: usize = 256;
const MAX_OUTCOME_BYTES: usize = 65536;

#[derive(Clone, Default)]
pub struct RetryLedger {
    entries: Arc<Mutex<BTreeMap<String, Entry>>>,
}

struct Entry {
    method: String,
    actor: String,
    command: Value,
    outcome: Result<Value, RpcError>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Mutation {
    actor: String,
    retry_key: String,
    command: Value,
}

impl RetryLedger {
    pub fn register<F>(
        &self,
        registry: &mut MethodRegistry,
        method: &str,
        handler: F,
    ) -> Result<(), RegistryError>
    where
        F: Fn(&str, Value) -> Result<Value, RpcError> + Send + Sync + 'static,
    {
        let ledger = self.clone();
        let name = method.to_owned();
        registry.register(method, move |params| {
            let mutation: Mutation = serde_json::from_value(params.unwrap_or(Value::Null))
                .map_err(|_| RpcError::invalid_params("expected actor, retry_key and command"))?;
            validate_label(&mutation.actor, "actor")?;
            validate_label(&mutation.retry_key, "retry_key")?;
            if serde_json::to_vec(&mutation.command).map_or(true, |v| v.len() > MAX_OUTCOME_BYTES) {
                return Err(RpcError::invalid_params("command exceeds 65536 bytes"));
            }
            let mut entries = ledger.entries.lock().map_err(|_| unavailable())?;
            if let Some(entry) = entries.get(&mutation.retry_key) {
                if entry.method != name
                    || entry.actor != mutation.actor
                    || entry.command != mutation.command
                {
                    return Err(RpcError::new(
                        -32003,
                        "retry key conflicts with prior request",
                    ));
                }
                return entry.outcome.clone();
            }
            if entries.len() >= MAX_KEYS {
                return Err(RpcError::new(-32004, "retry ledger is full"));
            }
            let outcome = handler(&mutation.actor, mutation.command.clone());
            let outcome =
                if serde_json::to_vec(&outcome).map_or(true, |v| v.len() > MAX_OUTCOME_BYTES) {
                    Err(RpcError::new(
                        -32007,
                        "outcome too large to retain; do not retry with a new key",
                    ))
                } else {
                    outcome
                };
            entries.insert(
                mutation.retry_key,
                Entry {
                    method: name.clone(),
                    actor: mutation.actor,
                    command: mutation.command,
                    outcome: outcome.clone(),
                },
            );
            outcome
        })
    }
}
