use exponential_index::VaultConfig;
use serde_json::{Map, Value, json};

use crate::RpcError;
use crate::mutation::diff;
use crate::protocol::MAX_PREVIEW_BYTES;

use super::plan::plan;
use super::spec::Spec;

pub(crate) fn preview(vault: &VaultConfig, spec: &Spec) -> Result<Value, RpcError> {
    let plan = plan(vault, spec)?;
    let mut files = Vec::new();
    let mut total = 0usize;
    for file in &plan.files {
        let hunks = diff::hunks(
            &file.before,
            &file.after,
            MAX_PREVIEW_BYTES.saturating_sub(total),
        )
        .map_err(|_| RpcError::invalid_params("preview exceeds maximum diff size"))?;
        for hunk in &hunks {
            total = total.saturating_add(hunk.before.len() + hunk.after.len());
        }
        files.push(json!({
            "path": file.path,
            "revision": file.before_revision.to_string(),
            "after_revision": file.after_revision.to_string(),
            "changed": file.changed(),
            "hunks": hunks,
        }));
    }
    let mut result = Map::new();
    result.insert("command".into(), json!(plan.method));
    result.insert("changed".into(), json!(plan.changed()));
    result.insert("files".into(), Value::Array(files));
    for (key, value) in &plan.extras {
        result.insert(key.clone(), value.clone());
    }
    Ok(Value::Object(result))
}
