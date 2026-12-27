use serde_json::{Map, Value, json};

fn bounded_string(description: &str, max_length: usize) -> Value {
    json!({
        "type": "string",
        "description": description,
        "minLength": 1,
        "maxLength": max_length
    })
}

fn date_schema() -> Value {
    json!({
        "type": "string",
        "description": "Calendar date for relative date evaluation (YYYY-MM-DD; default current UTC date)",
        "pattern": "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
        "maxLength": 10
    })
}

fn tool(
    name: &str,
    description: &str,
    read_only: bool,
    properties: Map<String, Value>,
    required: &[&str],
) -> Value {
    json!({
        "name": name,
        "description": description,
        "inputSchema": {
            "type": "object",
            "properties": Value::Object(properties),
            "required": required,
            "additionalProperties": false
        },
        "annotations": { "readOnlyHint": read_only }
    })
}

fn read_tool(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    let properties = properties.as_object().cloned().unwrap_or_default();
    tool(name, description, true, properties, required)
}

fn mutation_tool(name: &str, description: &str, fields: Value, required: &[&str]) -> Value {
    let mut properties = fields.as_object().cloned().unwrap_or_default();
    properties.insert(
        "retry_scope".into(),
        bounded_string(
            "Scope from the retry_scope tool for this coordination ledger. Keep it with the retry key across retries.",
            128,
        ),
    );
    properties.insert(
        "retry_key".into(),
        bounded_string(
            "Caller-chosen unique key for this mutation intent. Reuse the identical key and parameters to retry safely.",
            128,
        ),
    );
    properties.insert(
        "actor_label".into(),
        bounded_string(
            "Optional self-reported caller label used for attribution only (must not contain control characters).",
            128,
        ),
    );
    let mut required = required
        .iter()
        .map(|value| (*value).to_owned())
        .collect::<Vec<_>>();
    required.insert(0, "retry_scope".into());
    required.insert(1, "retry_key".into());
    let required: Vec<&str> = required.iter().map(String::as_str).collect();
    tool(name, description, false, properties, &required)
}

fn node_selector() -> Value {
    bounded_string(
        "Exact node ID or EXP_KEY resolved across non-excluded vault files; must match exactly one node",
        256,
    )
}

fn file_path() -> Value {
    bounded_string(
        "Vault-relative .org file path without parent directory components; excluded paths are rejected",
        1024,
    )
}

fn revision() -> Value {
    let mut schema = bounded_string(
        "Complete current file revision token from file_revision, including the SHA-256 hex and byte count",
        96,
    );
    schema["pattern"] = json!("^[0-9a-f]{64} \\((0|[1-9][0-9]*) bytes\\)$");
    schema
}

fn title() -> Value {
    bounded_string("Nonempty, trimmed single-line headline title", 4096)
}

fn fields(values: Vec<(&str, Value)>) -> Value {
    let mut map = Map::new();
    for (name, value) in values {
        map.insert(name.to_owned(), value);
    }
    Value::Object(map)
}

pub(super) fn tools() -> Vec<Value> {
    vec![
        read_tool(
            "files",
            "List discovered vault .org files in deterministic order without changing files.",
            fields(vec![]),
            &[],
        ),
        read_tool(
            "diagnose",
            "Report malformed Org metadata, conflict markers, conflict copies and duplicate identities without changing files.",
            fields(vec![]),
            &[],
        ),
        read_tool(
            "file_revision",
            "Read the complete current revision token for one discovered vault .org file.",
            fields(vec![("path", file_path())]),
            &["path"],
        ),
        read_tool(
            "list",
            "List indexed vault nodes with identities, workflow state, kind, title and location.",
            fields(vec![("today", date_schema())]),
            &[],
        ),
        read_tool(
            "show",
            "Show one node by exact ID or EXP_KEY.",
            fields(vec![("selector", node_selector())]),
            &["selector"],
        ),
        read_tool(
            "search",
            "Search indexed titles, bodies, tags and keys across vault nodes.",
            fields(vec![(
                "text",
                bounded_string("Text to search for (1–4096 bytes)", 4096),
            )]),
            &["text"],
        ),
        read_tool(
            "query",
            "Evaluate the shared declarative query language against indexed vault nodes.",
            fields(vec![
                (
                    "query",
                    bounded_string(
                        "Query expression using shared filters, grouping and sort terms",
                        4096,
                    ),
                ),
                ("today", date_schema()),
            ]),
            &["query"],
        ),
        read_tool(
            "summary",
            "Summarize node counts by kind and workflow state, with project and epic breakdowns.",
            fields(vec![(
                "target",
                bounded_string(
                    "Optional project ID or EXP_KEY to summarize instead of the whole vault",
                    256,
                ),
            )]),
            &[],
        ),
        read_tool(
            "context",
            "Retrieve bounded node context with ancestors, children, links, goals, blockers and recent activity.",
            fields(vec![("selector", node_selector())]),
            &["selector"],
        ),
        read_tool(
            "git_links",
            "Derive read-only local Git branch and commit links from exact vault keys and IDs, with ambiguity and unknown-target diagnostics. Never contacts a network or modifies Git history or Org files.",
            fields(vec![
                (
                    "repo",
                    bounded_string(
                        "Optional local Git repository path (default: the vault directory); never fetched or modified",
                        1024,
                    ),
                ),
                ("task", node_selector()),
                (
                    "max_commits",
                    json!({
                        "type": "integer",
                        "description": "Maximum local commits to scan (1–2000; default 500)",
                        "minimum": 1,
                        "maximum": 2000
                    }),
                ),
            ]),
            &[],
        ),
        read_tool(
            "copy_branch",
            "Suggest a conventional <key>-<slug> local branch name for one task without writing Git refs or Org bytes. Reports validation or existing local branch conflicts.",
            fields(vec![
                ("selector", node_selector()),
                (
                    "slug",
                    bounded_string(
                        "Optional safe branch slug; defaults to a normalized form of the task title",
                        64,
                    ),
                ),
                (
                    "repo",
                    bounded_string(
                        "Optional local Git repository path checked read-only for an existing branch name",
                        1024,
                    ),
                ),
            ]),
            &["selector"],
        ),
        read_tool(
            "retry_scope",
            "Return the retry scope bound to this server's coordination ledger. Keep it with each mutation retry key.",
            fields(vec![]),
            &[],
        ),
        read_tool(
            "template_validate",
            "Validate inert Org template definitions in templates.org, optionally one exact template ID or EXP_KEY.",
            fields(vec![(
                "selector",
                bounded_string(
                    "Optional exact template ID or EXP_KEY in templates.org",
                    256,
                ),
            )]),
            &[],
        ),
        read_tool(
            "template_preview",
            "Preview instantiating one inert Org template into a destination file without writing: reports fresh candidate UUIDv7 IDs, internal id: link rewrites and exact inserted bytes.",
            fields(vec![
                (
                    "template",
                    bounded_string("Exact template ID or EXP_KEY in templates.org", 256),
                ),
                ("file", file_path()),
                ("title", title()),
                (
                    "state",
                    bounded_string(
                        "Optional declared active workflow state override for task templates",
                        128,
                    ),
                ),
            ]),
            &["template", "file", "title"],
        ),
        mutation_tool(
            "template_instantiate",
            "Instantiate one inert Org template into an existing Org file with fresh UUIDv7 IDs and internal id: link rewriting after checking the complete file revision and shared command validation. Leaves templates.org unchanged.",
            fields(vec![
                (
                    "template",
                    bounded_string("Exact template ID or EXP_KEY in templates.org", 256),
                ),
                ("file", file_path()),
                ("expected_revision", revision()),
                ("title", title()),
                (
                    "state",
                    bounded_string(
                        "Optional declared active workflow state override for task templates",
                        128,
                    ),
                ),
            ]),
            &["template", "file", "expected_revision", "title"],
        ),
        mutation_tool(
            "capture",
            "Append an inbox task to an existing Org file after checking its complete revision and shared command validation. Identical active capture is a no-op.",
            fields(vec![
                ("file", file_path()),
                ("expected_revision", revision()),
                ("title", title()),
            ]),
            &["file", "expected_revision", "title"],
        ),
        mutation_tool(
            "create_task",
            "Create a managed task with a fresh UUIDv7 ID at the end of an existing Org file after checking its complete revision and shared command validation.",
            fields(vec![
                ("file", file_path()),
                ("expected_revision", revision()),
                (
                    "state",
                    bounded_string("Declared active workflow state", 128),
                ),
                ("title", title()),
            ]),
            &["file", "expected_revision", "state", "title"],
        ),
        mutation_tool(
            "edit_title",
            "Change one headline title by exact ID or EXP_KEY after checking the complete file revision and shared command validation.",
            fields(vec![
                ("target", node_selector()),
                ("expected_revision", revision()),
                ("title", title()),
            ]),
            &["target", "expected_revision", "title"],
        ),
        mutation_tool(
            "set_rank",
            "Set one node's nonempty ASCII alphanumeric EXP_RANK after checking the complete file revision and shared command validation.",
            fields(vec![
                ("target", node_selector()),
                ("expected_revision", revision()),
                (
                    "rank",
                    bounded_string("Nonempty ASCII alphanumeric rank", 128),
                ),
            ]),
            &["target", "expected_revision", "rank"],
        ),
        mutation_tool(
            "complete",
            "Complete a workflow-bearing headline with explicit local time, writing the terminal keyword, CLOSED and one LOGBOOK entry after checking the complete file revision and shared command validation. Repeaters and habits are refused by the current lifecycle policy.",
            fields(vec![
                ("target", node_selector()),
                ("expected_revision", revision()),
                (
                    "state",
                    bounded_string(
                        "Optional declared terminal workflow state; required when the file has multiple terminal states",
                        128,
                    ),
                ),
                (
                    "completed_at",
                    bounded_string(
                        "Explicit local wall-clock completion time in YYYY-MM-DD HH:MM format",
                        16,
                    ),
                ),
            ]),
            &["target", "expected_revision", "completed_at"],
        ),
        mutation_tool(
            "reopen",
            "Reopen a terminal workflow-bearing headline with explicit local time, removing CLOSED and appending a LOGBOOK entry after checking the complete file revision and shared command validation. Repeaters and habits are refused by the current lifecycle policy.",
            fields(vec![
                ("target", node_selector()),
                ("expected_revision", revision()),
                (
                    "state",
                    bounded_string(
                        "Optional declared active workflow state; required when the file has multiple active states",
                        128,
                    ),
                ),
                (
                    "completed_at",
                    bounded_string(
                        "Explicit local wall-clock reopen time in YYYY-MM-DD HH:MM format",
                        16,
                    ),
                ),
            ]),
            &["target", "expected_revision", "completed_at"],
        ),
        mutation_tool(
            "refile",
            "Move a headline subtree under another headline in the same file after checking the complete file revision and shared command validation.",
            fields(vec![
                ("target", node_selector()),
                ("expected_revision", revision()),
                ("parent", node_selector()),
            ]),
            &["target", "expected_revision", "parent"],
        ),
        mutation_tool(
            "move",
            "Move a headline subtree under a headline in another file after checking both complete file revisions and shared command validation. Retains a move journal that must be reconciled and acknowledged.",
            fields(vec![
                ("target", node_selector()),
                ("source_revision", revision()),
                ("parent", node_selector()),
                ("destination_revision", revision()),
            ]),
            &[
                "target",
                "source_revision",
                "parent",
                "destination_revision",
            ],
        ),
    ]
}
