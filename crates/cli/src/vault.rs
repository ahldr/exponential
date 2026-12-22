use std::{collections::HashMap, fs};

use exponential_index::{Backlink, Index, IndexError, IndexedNode};
use exponential_org::RelationshipKind;
use serde::Serialize;

use crate::{
    exit::CliError,
    files::{self, FilesRequest},
};

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct NodeRecord {
    pub path: String,
    pub line: usize,
    pub byte_start: usize,
    pub byte_end: usize,
    pub level: usize,
    pub id: Option<String>,
    pub parent_id: Option<String>,
    pub parent_is_external: bool,
    pub title: String,
    pub kind: String,
    pub keyword: Option<String>,
    pub is_terminal: Option<bool>,
    pub priority: Option<char>,
    pub exp_key: Option<String>,
    pub rank: Option<String>,
    pub energy: Option<String>,
    pub scheduled: Option<String>,
    pub deadline: Option<String>,
    pub closed: Option<String>,
    pub tags: Vec<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct LinkRecord {
    pub source_path: String,
    pub source_line: usize,
    pub source_node_id: Option<String>,
    pub source_exp_key: Option<String>,
    pub source_title: String,
    pub target_id: String,
    pub target_exp_key: Option<String>,
    pub target_title: Option<String>,
    pub target_ambiguous: bool,
    pub link_byte_start: usize,
    pub link_byte_end: usize,
    pub description: Option<String>,
    pub relationship: Option<&'static str>,
}

pub struct LoadedVault {
    index: Index,
    sources: HashMap<String, String>,
    file_count: usize,
}

impl LoadedVault {
    pub fn open(request: &FilesRequest) -> Result<Self, CliError> {
        Self::open_with_path_check(request, false)
    }

    pub fn open_for_mutation(request: &FilesRequest) -> Result<Self, CliError> {
        Self::open_with_path_check(request, true)
    }

    fn open_with_path_check(request: &FilesRequest, require_utf8: bool) -> Result<Self, CliError> {
        let paths = files::discover_vault(request)?;
        let mut loaded = Vec::with_capacity(paths.len());
        for relative in paths {
            if require_utf8 && relative.to_str().is_none() {
                return Err(CliError::validation(format!(
                    "mutation requires an unambiguous UTF-8 vault path: {relative:?}"
                )));
            }
            let full_path = request.vault.join(&relative);
            let source = fs::read_to_string(&full_path).map_err(|error| {
                CliError::io(format!("cannot read {}: {error}", full_path.display()))
            })?;
            loaded.push((relative.display().to_string(), source));
        }

        let index = Index::from_files(
            loaded
                .iter()
                .map(|(path, source)| (path.as_str(), source.as_str())),
        )
        .map_err(|error| CliError::io(format!("cannot index vault: {error}")))?;

        let file_count = loaded.len();
        let sources = loaded.into_iter().collect();
        Ok(Self {
            index,
            sources,
            file_count,
        })
    }

    pub fn index(&self) -> &Index {
        &self.index
    }

    pub fn source(&self, path: &str) -> Option<&str> {
        self.sources.get(path).map(String::as_str)
    }

    pub fn file_count(&self) -> usize {
        self.file_count
    }

    pub fn line_number(&self, path: &str, byte_start: usize) -> usize {
        self.sources
            .get(path)
            .map(|source| {
                let end = byte_start.min(source.len());
                source.as_bytes()[..end]
                    .iter()
                    .filter(|&&byte| byte == b'\n')
                    .count()
                    + 1
            })
            .unwrap_or(1)
    }

    pub fn node_record(&self, node: IndexedNode) -> NodeRecord {
        let line = self.line_number(&node.path, node.byte_start);
        NodeRecord {
            path: node.path,
            line,
            byte_start: node.byte_start,
            byte_end: node.byte_end,
            level: node.level,
            id: node.id,
            parent_id: node.parent_id,
            parent_is_external: node.parent_is_external,
            title: node.title,
            kind: node.kind,
            keyword: node.keyword,
            is_terminal: node.is_terminal,
            priority: node.priority,
            exp_key: node.exp_key,
            rank: node.rank,
            energy: node.energy,
            scheduled: node.scheduled,
            deadline: node.deadline,
            closed: node.closed,
            tags: node.tags,
        }
    }

    pub fn link_record(&self, link: Backlink) -> Result<LinkRecord, CliError> {
        let source_line = self.line_number(&link.source_path, link.source_byte_start);
        let source_exp_key = match link.source_node_id.as_deref() {
            Some(id) => {
                let matches = self
                    .index
                    .nodes_by_id(id)
                    .map_err(|error| self.map_index_error(error))?;
                if matches.len() == 1 {
                    matches[0].exp_key.clone()
                } else {
                    None
                }
            }
            None => None,
        };

        let target_matches = self
            .index
            .nodes_by_id(&link.target_id)
            .map_err(|error| self.map_index_error(error))?;
        let (target_exp_key, target_title, target_ambiguous) = match target_matches.len() {
            1 => (
                target_matches[0].exp_key.clone(),
                Some(target_matches[0].title.clone()),
                false,
            ),
            0 => (None, None, false),
            _ => (None, None, true),
        };

        Ok(LinkRecord {
            source_path: link.source_path,
            source_line,
            source_node_id: link.source_node_id,
            source_exp_key,
            source_title: link.source_title,
            target_id: link.target_id,
            target_exp_key,
            target_title,
            target_ambiguous,
            link_byte_start: link.link_byte_start,
            link_byte_end: link.link_byte_end,
            description: link.description,
            relationship: link.relationship.map(relationship_name),
        })
    }

    pub fn resolve_node(&self, selector: &str) -> Result<IndexedNode, CliError> {
        if selector.is_empty() {
            return Err(CliError::validation("node ID or EXP_KEY must not be empty"));
        }

        let nodes = self
            .index
            .all_nodes()
            .map_err(|error| self.map_index_error(error))?;
        let matches: Vec<IndexedNode> = nodes
            .into_iter()
            .filter(|node| {
                node.id.as_deref() == Some(selector) || node.exp_key.as_deref() == Some(selector)
            })
            .collect();

        match matches.len() {
            0 => Err(CliError::validation(format!("node not found: {selector}"))),
            1 => Ok(matches.into_iter().next().unwrap()),
            _ => Err(self.ambiguity_error("node", selector, &matches)),
        }
    }

    pub fn map_index_error(&self, error: IndexError) -> CliError {
        match error {
            IndexError::InvalidQuery(err) => CliError::validation(format!("invalid query: {err}")),
            IndexError::AmbiguousId(id) => match self.index.nodes_by_id(&id) {
                Ok(matches) if matches.len() > 1 => self.ambiguity_error("node ID", &id, &matches),
                _ => CliError::validation(format!("ambiguous duplicate node ID: {id}")),
            },
            IndexError::Open { .. } | IndexError::Sqlite(_) => CliError::io(error.to_string()),
        }
    }

    fn ambiguity_error(&self, label: &str, selector: &str, matches: &[IndexedNode]) -> CliError {
        let locations: Vec<String> = matches
            .iter()
            .map(|node| {
                let line = self.line_number(&node.path, node.byte_start);
                format!("{}:{} ({:?})", node.path, line, node.title)
            })
            .collect();
        CliError::validation(format!(
            "ambiguous {label} {selector:?} matches {} locations: {}",
            matches.len(),
            locations.join(", ")
        ))
    }
}

pub fn display_title(title: &str) -> &str {
    if title.is_empty() {
        "(untitled)"
    } else {
        title
    }
}

const fn relationship_name(kind: RelationshipKind) -> &'static str {
    match kind {
        RelationshipKind::DependsOn => "depends_on",
        RelationshipKind::RelatedTo => "related_to",
        RelationshipKind::DuplicateOf => "duplicate_of",
        RelationshipKind::ContributesTo => "contributes_to",
        RelationshipKind::PartOf => "part_of",
    }
}
