use std::collections::BTreeSet;

use exponential_core::{MAX_FILTER_NESTING, MAX_QUERY_BYTES};
use exponential_org::FileRevision;
use serde_json::{Value, json};

use crate::RpcError;
use crate::{DEFAULT_MAX_FRAME_BYTES, VaultViews};

use super::SEARCH_QUERY_METHOD;
use super::model::{
    DETAIL_LIST_LIMIT, DETAIL_TEXT_CHARS, SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT,
    SEARCH_QUERY_MAX_BYTES, SEARCH_TOTAL_LIMIT, VIEW_DEFAULT_LIMIT, VIEW_MAX_LIMIT, revision_hex,
};

const WEB_ASSETS: &[&str] = &[
    include_str!("../../web/index.html"),
    include_str!("../../web/app.js"),
    include_str!("../../web/app.css"),
];

pub(super) fn capabilities(views: &VaultViews, params: Option<Value>) -> Result<Value, RpcError> {
    crate::server::expect_no_params(params)?;
    let methods: BTreeSet<String> = views
        .method_names
        .as_ref()
        .and_then(|names| names.lock().ok().map(|names| names.clone()))
        .unwrap_or_default();
    let has = |method: &str| methods.contains(method);
    let has_all = |required: &[&str]| required.iter().all(|method| has(method));

    let mut asset_bytes = Vec::new();
    for asset in WEB_ASSETS {
        asset_bytes.extend_from_slice(&(asset.len() as u64).to_be_bytes());
        asset_bytes.extend_from_slice(asset.as_bytes());
    }
    let asset_version =
        revision_hex(&FileRevision::from_bytes(&asset_bytes).to_string()).to_owned();
    let vault_bytes = views.vault.root().as_os_str().as_encoded_bytes();
    let vault_id = revision_hex(&FileRevision::from_bytes(vault_bytes).to_string()).to_owned();

    Ok(json!({
        "protocol_version": 1,
        "asset_version": asset_version,
        "vault_id": vault_id,
        "vault": views.name,
        "editing": views.editing && has("node.edit_title") && has("mutations.retry_scope"),
        "previews": has("batch.preview") || has("command.preview"),
        "undo": has("history.undo") || has("undo.apply"),
        "notifications": has("notifications.list") || has("preferences.get"),
        "search": has(SEARCH_QUERY_METHOD),
        "changeFeed": has_all(&["changes.subscribe", "changes.poll"]),
        "methods": methods.into_iter().collect::<Vec<_>>(),
        "limits": {
            "request_bytes": DEFAULT_MAX_FRAME_BYTES,
            "response_bytes": crate::server::MAX_RESPONSE_BYTES,
            "batch_requests": crate::server::MAX_BATCH_REQUESTS,
            "view_page_default": VIEW_DEFAULT_LIMIT,
            "view_page_max": VIEW_MAX_LIMIT,
            "search_page_default": SEARCH_DEFAULT_LIMIT,
            "search_page_max": SEARCH_MAX_LIMIT,
            "search_total_max": SEARCH_TOTAL_LIMIT,
            "search_query_bytes": SEARCH_QUERY_MAX_BYTES,
            "query_bytes": MAX_QUERY_BYTES,
            "query_depth": MAX_FILTER_NESTING,
            "detail_items_max": DETAIL_LIST_LIMIT,
            "detail_text_chars": DETAIL_TEXT_CHARS,
            "batch_items": crate::server::MAX_BATCH_REQUESTS,
            "body_bytes": crate::protocol::MAX_BODY_BYTES,
            "preview_bytes": crate::protocol::MAX_PREVIEW_BYTES,
            "history_entries": crate::protocol::HISTORY_MAX_ENTRIES,
            "history_bytes": crate::protocol::HISTORY_MAX_BYTES,
        }
    }))
}
