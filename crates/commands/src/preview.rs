use exponential_index::VaultConfig;
use serde_json::{Map, Value, json};

use crate::{CommandError, MAX_PREVIEW_BYTES, diff};

use super::plan::{Plan, plan};
use super::spec::Spec;

pub fn preview(vault: &VaultConfig, spec: &Spec) -> Result<Value, CommandError> {
    let plan = plan(vault, spec)?;
    render_preview(&plan)
}

pub(crate) fn render_preview(plan: &Plan) -> Result<Value, CommandError> {
    let mut files = Vec::new();
    let mut total = 0usize;
    for file in &plan.files {
        let hunks = diff::hunks(
            &file.before,
            &file.after,
            MAX_PREVIEW_BYTES.saturating_sub(total),
        )
        .map_err(|_| CommandError::invalid_params("preview exceeds maximum diff size"))?;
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
