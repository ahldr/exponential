use std::collections::BTreeMap;
use std::fs;

use crate::{CommandError, is_full_revision};
use exponential_core::{
    ExpTypeProperty, LifecycleSupport, TransitionSubject, Workflow as CoreWorkflow,
    WorkflowDeclaration,
};
use exponential_index::{Index, IndexedNode, VaultConfig, discover_org_files};
use exponential_org::{
    FileRevision, Headline, WriteError, is_syncthing_conflict_copy, parse, read_revision,
};

pub struct Snapshot {
    pub(crate) files: BTreeMap<String, String>,
    pub(crate) revisions: BTreeMap<String, FileRevision>,
    pub(crate) index: Index,
}

impl Snapshot {
    pub fn load(vault: &VaultConfig) -> Result<Self, CommandError> {
        let paths = discover_org_files(vault)
            .map_err(|error| CommandError::unavailable(error.to_string()))?;
        let mut files = BTreeMap::new();
        let mut revisions = BTreeMap::new();
        for relative in paths {
            let path = vault.root().join(&relative);
            if !path
                .parent()
                .is_some_and(|parent| fs::canonicalize(parent).ok().as_deref() == Some(parent))
            {
                return Err(CommandError::conflict(
                    "vault directory changed; inspect the source again",
                ));
            }
            let snapshot = read_revision(&path).map_err(|error| match error {
                WriteError::SymlinkRefused { .. }
                | WriteError::NotRegularFile { .. }
                | WriteError::InvalidPath { .. } => {
                    CommandError::conflict("vault file is not a regular file")
                }
                other => CommandError::unavailable(other.to_string()),
            })?;
            let source = String::from_utf8(snapshot.bytes)
                .map_err(|_| CommandError::conflict(format!("{relative} is not valid UTF-8")))?;
            revisions.insert(relative.clone(), snapshot.revision);
            files.insert(relative, source);
        }
        let index = Index::from_files(
            files
                .iter()
                .map(|(path, source)| (path.as_str(), source.as_str())),
        )
        .map_err(|error| CommandError::unavailable(error.to_string()))?;
        Ok(Self {
            files,
            revisions,
            index,
        })
    }

    pub fn base_revisions(&self) -> BTreeMap<String, FileRevision> {
        self.revisions.clone()
    }

    pub(crate) fn update_file(&mut self, path: &str, source: String, revision: FileRevision) {
        self.files.insert(path.to_owned(), source);
        self.revisions.insert(path.to_owned(), revision);
    }

    pub(crate) fn rebuild_index(&mut self) -> Result<(), CommandError> {
        self.index = Index::from_files(
            self.files
                .iter()
                .map(|(path, source)| (path.as_str(), source.as_str())),
        )
        .map_err(|error| CommandError::unavailable(error.to_string()))?;
        Ok(())
    }

    pub fn file(&self, path: &str) -> Result<&str, CommandError> {
        self.files.get(path).map(String::as_str).ok_or_else(|| {
            CommandError::invalid_params(format!("Org file not found in vault: {path}"))
        })
    }

    pub fn revision(&self, path: &str) -> Result<FileRevision, CommandError> {
        self.revisions.get(path).copied().ok_or_else(|| {
            CommandError::invalid_params(format!("Org file not found in vault: {path}"))
        })
    }
}

pub(crate) struct Located {
    pub(crate) path: String,
    pub(crate) byte_start: usize,
    pub(crate) level: usize,
    pub(crate) node: IndexedNode,
}

pub(crate) fn locate(snapshot: &Snapshot, id: &str) -> Result<Located, CommandError> {
    let matches = snapshot
        .index
        .nodes_by_id(id)
        .map_err(|error| CommandError::unavailable(error.to_string()))?;
    let node = match matches.len() {
        0 => return Err(CommandError::invalid_params("node ID not found in vault")),
        1 => matches.into_iter().next().expect("single match"),
        _ => return Err(CommandError::conflict("duplicate node ID in vault")),
    };
    if is_syncthing_conflict_copy(&node.path) {
        return Err(CommandError::conflict(
            "target is in a Syncthing conflict copy",
        ));
    }
    if !snapshot.files.contains_key(&node.path) {
        return Err(CommandError::conflict(
            "target source is missing from vault",
        ));
    }
    Ok(Located {
        path: node.path.clone(),
        byte_start: node.byte_start,
        level: node.level,
        node,
    })
}

pub(crate) fn locate_headline(snapshot: &Snapshot, id: &str) -> Result<Located, CommandError> {
    let located = locate(snapshot, id)?;
    if located.level == 0 {
        return Err(CommandError::invalid_params(
            "target must be a headline with a workflow state",
        ));
    }
    Ok(located)
}

pub(crate) fn precheck_expected(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    expected: &BTreeMap<String, String>,
) -> Result<(), CommandError> {
    for (path, raw) in expected {
        let Some(base_revision) = base.get(path) else {
            return Err(CommandError::conflict(format!(
                "{path} changed or was removed; reload and re-preview against fresh bytes"
            )));
        };
        let evolving_revision = snapshot.revisions.get(path).copied();
        let matches_base = base_revision.to_string() == *raw;
        let matches_evolving =
            evolving_revision.is_some_and(|revision| revision.to_string() == *raw);
        if !matches_base && !matches_evolving {
            return Err(CommandError::conflict(format!(
                "{path} changed; reload and re-preview against fresh bytes"
            )));
        }
    }
    Ok(())
}

pub(crate) fn check_expected(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    expected: &BTreeMap<String, String>,
    paths: &[&str],
) -> Result<(), CommandError> {
    if expected.len() != paths.len() || paths.iter().any(|path| !expected.contains_key(*path)) {
        return Err(CommandError::invalid_params(format!(
            "expected_revisions must name exactly: {}",
            paths.join(", ")
        )));
    }
    for path in paths {
        let raw = expected
            .get(*path)
            .ok_or_else(|| CommandError::invalid_params("missing expected revision"))?;
        validate_single_revision(raw)?;
        let base_revision = base.get(*path).ok_or_else(|| {
            CommandError::invalid_params(format!("Org file not found in vault: {path}"))
        })?;
        let evolving_revision = snapshot.revision(path).ok();
        let matches_base = base_revision.to_string() == *raw;
        let matches_evolving =
            evolving_revision.is_some_and(|revision| revision.to_string() == *raw);
        if !matches_base && !matches_evolving {
            return Err(CommandError::conflict(format!(
                "{path} changed; reload and re-preview against fresh bytes"
            )));
        }
    }
    Ok(())
}

fn validate_single_revision(revision: &str) -> Result<(), CommandError> {
    if !is_full_revision(revision) {
        return Err(CommandError::invalid_params("expected full file revision"));
    }
    Ok(())
}

pub(crate) fn reject_diagnostics(path: &str, source: &str) -> Result<(), CommandError> {
    let diagnostics = exponential_org::diagnose(&[(path, source)]);
    if let Some(diagnostic) = diagnostics.first() {
        return Err(CommandError::invalid_params(format!(
            "Org metadata diagnostic at {}:{}: {}",
            diagnostic.path, diagnostic.source.start, diagnostic.message
        )));
    }
    Ok(())
}

pub(crate) fn workflow_states(source: &str) -> Result<(CoreWorkflow, Vec<String>), CommandError> {
    let doc = parse(source);
    let (active, terminal) = doc
        .workflow
        .active_and_terminal()
        .map_err(|error| CommandError::invalid_params(error.to_string()))?;
    let workflow = CoreWorkflow::new(WorkflowDeclaration {
        active: active.clone(),
        terminal,
    })
    .map_err(|error| {
        CommandError::invalid_params(format!("invalid workflow declaration: {error:?}"))
    })?;
    Ok((workflow, active))
}

pub(crate) fn transition_subject<'a>(headline: &'a Headline<'a>) -> TransitionSubject<'a> {
    TransitionSubject {
        current_keyword: headline.keyword.map(|keyword| keyword.as_str()),
        exp_type: match headline.exp_type() {
            Ok(None) => ExpTypeProperty::Missing,
            Ok(Some(value)) => ExpTypeProperty::Value(value),
            Err(_) => ExpTypeProperty::Ambiguous,
        },
        support: LifecycleSupport {
            habit: headline.has_habit_style(),
            repeating: headline.has_repeating_planning(),
        },
    }
}

pub(crate) fn headline_at<'d, 's>(
    doc: &'d exponential_org::Document<'s>,
    byte_start: usize,
) -> Result<&'d Headline<'s>, CommandError> {
    doc.headlines
        .iter()
        .find(|headline| headline.source.span().start == byte_start)
        .ok_or_else(|| CommandError::invalid_params("target headline missing from parsed source"))
}

pub(crate) fn ensure_single_expected_map(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    path: &str,
    expected: &str,
) -> Result<(), CommandError> {
    let map = BTreeMap::from([(path.to_owned(), expected.to_owned())]);
    check_expected(snapshot, base, &map, &[path])
}
