use std::collections::{HashMap, HashSet};

use exponential_org::{
    Document, Headline, PlanningKind, Priority, RelationshipKind, Section, TEMPLATE_FILE, parse,
    section_attach_dir, section_roam_aliases,
};
use rusqlite::{Transaction, params};

use crate::IndexError;
use crate::hash::sha256_hex;
use crate::query::IndexedNode;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct FileStamp {
    pub(crate) size: i64,
    pub(crate) mtime_secs: Option<i64>,
    pub(crate) mtime_nanos: Option<i64>,
    pub(crate) content_hash: String,
}

impl FileStamp {
    pub(crate) fn from_source(source: &str) -> Self {
        Self {
            size: source.len() as i64,
            mtime_secs: None,
            mtime_nanos: None,
            content_hash: sha256_hex(source.as_bytes()),
        }
    }
}

pub(crate) fn clear(tx: &Transaction<'_>) -> Result<(), IndexError> {
    tx.execute_batch(
        "DELETE FROM nodes_fts;
         DELETE FROM attachments;
         DELETE FROM links;
         DELETE FROM node_aliases;
         DELETE FROM node_tags;
         DELETE FROM nodes;
         DELETE FROM files;
         DELETE FROM sync_meta;",
    )?;
    Ok(())
}

pub(crate) fn remove_file(tx: &Transaction<'_>, path: &str) -> Result<(), IndexError> {
    tx.execute(
        "DELETE FROM nodes_fts WHERE node_rowid IN (SELECT rowid FROM nodes WHERE path = ?1)",
        params![path],
    )?;
    tx.execute("DELETE FROM files WHERE path = ?1", params![path])?;
    Ok(())
}

pub(crate) fn update_file_metadata(
    tx: &Transaction<'_>,
    path: &str,
    size: i64,
    mtime_secs: i64,
    mtime_nanos: i64,
) -> Result<(), IndexError> {
    tx.execute(
        "UPDATE files SET size = ?2, mtime_secs = ?3, mtime_nanos = ?4 WHERE path = ?1",
        params![path, size, mtime_secs, mtime_nanos],
    )?;
    Ok(())
}

pub(crate) fn index_file(tx: &Transaction<'_>, path: &str, source: &str) -> Result<(), IndexError> {
    let stamp = FileStamp::from_source(source);
    index_file_with_stamp(tx, path, source, &stamp)
}

pub(crate) struct ScannedNode {
    pub(crate) headline_index: Option<usize>,
    pub(crate) attach_dir: Option<String>,
    pub(crate) node: IndexedNode,
}

pub(crate) struct ScannedFile {
    pub(crate) file_id: Option<String>,
    pub(crate) file_title: Option<String>,
    pub(crate) exp_schema: Option<String>,
    pub(crate) nodes: Vec<ScannedNode>,
}

pub(crate) fn source_nodes(path: &str, source: &str) -> Vec<IndexedNode> {
    let document = parse(source);
    scan_document(path, &document)
        .nodes
        .into_iter()
        .map(|scanned| scanned.node)
        .collect()
}

fn scan_document(path: &str, document: &Document<'_>) -> ScannedFile {
    let file_id = property(&document.preamble, "ID").map(str::to_owned);
    let file_title = document
        .titles
        .first()
        .map(|title| title.as_str().to_owned());
    let exp_schema = property(&document.preamble, "EXP_SCHEMA").map(str::to_owned);
    let file_energy = property(&document.preamble, "EXP_ENERGY");
    let file_attach_dir = section_attach_dir(&document.preamble);
    let file_tags: Vec<String> = dedupe_tags(document.file_tags.iter().map(|tag| tag.as_str()));
    let mut nodes = Vec::new();
    if path != TEMPLATE_FILE
        && let Some(id) = file_id.as_deref()
    {
        let external_parent = property(&document.preamble, "EXP_PARENT");
        let aliases = section_roam_aliases(&document.preamble);
        let span = document.preamble.source.span();
        nodes.push(ScannedNode {
            headline_index: None,
            attach_dir: file_attach_dir.map(str::to_owned),
            node: IndexedNode {
                path: path.to_owned(),
                byte_start: span.start,
                byte_end: span.end,
                level: 0,
                id: Some(id.to_owned()),
                parent_id: external_parent.map(str::to_owned),
                parent_is_external: external_parent.is_some(),
                title: file_title.clone().unwrap_or_default(),
                kind: property(&document.preamble, "EXP_TYPE")
                    .unwrap_or("note")
                    .to_owned(),
                keyword: None,
                is_terminal: None,
                priority: None,
                exp_key: property(&document.preamble, "EXP_KEY").map(str::to_owned),
                rank: property(&document.preamble, "EXP_RANK").map(str::to_owned),
                energy: file_energy.map(str::to_owned),
                scheduled: None,
                deadline: None,
                closed: None,
                tags: file_tags.clone(),
                aliases,
            },
        });
    }
    if path == TEMPLATE_FILE {
        return ScannedFile {
            file_id,
            file_title,
            exp_schema,
            nodes,
        };
    }

    let mut headline_ids: Vec<Option<&str>> = Vec::with_capacity(document.headlines.len());
    let mut skipped_template = vec![false; document.headlines.len()];
    for (index, headline) in document.headlines.iter().enumerate() {
        let node_id = property(&headline.section, "ID");
        headline_ids.push(node_id);
        skipped_template[index] = property(&headline.section, "EXP_TEMPLATE").is_some()
            || headline
                .parent
                .is_some_and(|parent| skipped_template[parent]);
        if skipped_template[index] {
            continue;
        }

        let (parent_id, parent_is_external) = resolve_parent(
            document,
            &headline_ids,
            index,
            file_id.as_deref(),
            property(&headline.section, "EXP_PARENT"),
        );
        let tags = effective_tags(document, index, &file_tags);
        let energy = effective_energy(document, index, file_energy);
        let attach_dir = effective_attach_dir(document, index, file_attach_dir);
        let aliases = section_roam_aliases(&headline.section);
        let keyword = headline.keyword.map(|kw| kw.as_str());
        let is_terminal = keyword.and_then(|kw| document.workflow.terminal(kw));
        let kind = property(&headline.section, "EXP_TYPE").unwrap_or(if keyword.is_some() {
            "task"
        } else {
            "note"
        });
        let priority = headline
            .priority
            .map(|(priority, _)| priority_str(priority))
            .and_then(|value| value.chars().next());
        let scheduled = planning_value(&headline.section, PlanningKind::Scheduled);
        let deadline = planning_value(&headline.section, PlanningKind::Deadline);
        let closed = planning_value(&headline.section, PlanningKind::Closed);
        let span = headline.source.span();
        nodes.push(ScannedNode {
            headline_index: Some(index),
            attach_dir: attach_dir.map(str::to_owned),
            node: IndexedNode {
                path: path.to_owned(),
                byte_start: span.start,
                byte_end: span.end,
                level: headline.level,
                id: node_id.map(str::to_owned),
                parent_id: parent_id.map(str::to_owned),
                parent_is_external,
                title: headline.title.as_str().to_owned(),
                kind: kind.to_owned(),
                keyword: keyword.map(str::to_owned),
                is_terminal,
                priority,
                exp_key: property(&headline.section, "EXP_KEY").map(str::to_owned),
                rank: property(&headline.section, "EXP_RANK").map(str::to_owned),
                energy: energy.map(str::to_owned),
                scheduled: scheduled.map(str::to_owned),
                deadline: deadline.map(str::to_owned),
                closed: closed.map(str::to_owned),
                tags,
                aliases,
            },
        });
    }
    ScannedFile {
        file_id,
        file_title,
        exp_schema,
        nodes,
    }
}

pub(crate) fn index_file_with_stamp(
    tx: &Transaction<'_>,
    path: &str,
    source: &str,
    stamp: &FileStamp,
) -> Result<(), IndexError> {
    remove_file(tx, path)?;
    let document = parse(source);
    let scanned = scan_document(path, &document);

    tx.execute(
        "INSERT INTO files (
             path, title, file_id, exp_schema, size, mtime_secs, mtime_nanos, content_hash
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            path,
            scanned.file_title.as_deref(),
            scanned.file_id.as_deref(),
            scanned.exp_schema.as_deref(),
            stamp.size,
            stamp.mtime_secs,
            stamp.mtime_nanos,
            stamp.content_hash.as_str(),
        ],
    )?;

    if path == TEMPLATE_FILE {
        return Ok(());
    }

    for scanned_node in &scanned.nodes {
        let node = &scanned_node.node;
        let section = match scanned_node.headline_index {
            Some(headline_index) => &document.headlines[headline_index].section,
            None => &document.preamble,
        };
        let rowid = insert_node(
            tx,
            NodeInsert {
                path,
                byte_start: node.byte_start,
                byte_end: node.byte_end,
                level: node.level,
                node_id: node.id.as_deref(),
                parent_id: node.parent_id.as_deref(),
                parent_is_external: node.parent_is_external,
                title: &node.title,
                kind: &node.kind,
                keyword: node.keyword.as_deref(),
                is_terminal: node.is_terminal,
                priority: node.priority.map(priority_text),
                exp_key: node.exp_key.as_deref(),
                exp_rank: node.rank.as_deref(),
                energy: node.energy.as_deref(),
                scheduled: node.scheduled.as_deref(),
                deadline: node.deadline.as_deref(),
                closed: node.closed.as_deref(),
                body: section.source.as_str(),
                tags: &node.tags,
                aliases: &node.aliases,
            },
        )?;
        let source_meta = LinkSource {
            rowid,
            path,
            node_id: node.id.as_deref(),
            byte_start: node.byte_start,
            title: &node.title,
        };
        insert_links(tx, source_meta, section)?;
        insert_attachments(tx, source_meta, scanned_node.attach_dir.as_deref(), section)?;
    }

    Ok(())
}

fn priority_text(priority: char) -> &'static str {
    match priority {
        'A' => "A",
        'B' => "B",
        _ => "C",
    }
}

#[derive(Clone, Copy)]
struct LinkSource<'a> {
    rowid: i64,
    path: &'a str,
    node_id: Option<&'a str>,
    byte_start: usize,
    title: &'a str,
}

struct NodeInsert<'a> {
    path: &'a str,
    byte_start: usize,
    byte_end: usize,
    level: usize,
    node_id: Option<&'a str>,
    parent_id: Option<&'a str>,
    parent_is_external: bool,
    title: &'a str,
    kind: &'a str,
    keyword: Option<&'a str>,
    is_terminal: Option<bool>,
    priority: Option<&'a str>,
    exp_key: Option<&'a str>,
    exp_rank: Option<&'a str>,
    energy: Option<&'a str>,
    scheduled: Option<&'a str>,
    deadline: Option<&'a str>,
    closed: Option<&'a str>,
    body: &'a str,
    tags: &'a [String],
    aliases: &'a [String],
}

fn insert_node(tx: &Transaction<'_>, node: NodeInsert<'_>) -> Result<i64, IndexError> {
    let tags_text = node.tags.join(" ");
    let aliases_text = node.aliases.join(" ");
    tx.execute(
        "INSERT INTO nodes (
             path, byte_start, byte_end, level, node_id, parent_id, parent_is_external,
             title, kind, keyword, is_terminal, priority,
             exp_key, exp_rank, energy, scheduled, deadline, closed, body
         ) VALUES (
             ?1, ?2, ?3, ?4, ?5, ?6, ?7,
             ?8, ?9, ?10, ?11, ?12,
             ?13, ?14, ?15, ?16, ?17, ?18, ?19
         )",
        params![
            node.path,
            node.byte_start as i64,
            node.byte_end as i64,
            node.level as i64,
            node.node_id,
            node.parent_id,
            i64::from(node.parent_is_external),
            node.title,
            node.kind,
            node.keyword,
            node.is_terminal.map(i64::from),
            node.priority,
            node.exp_key,
            node.exp_rank,
            node.energy,
            node.scheduled,
            node.deadline,
            node.closed,
            node.body,
        ],
    )?;
    let rowid = tx.last_insert_rowid();
    for (position, tag) in node.tags.iter().enumerate() {
        tx.execute(
            "INSERT INTO node_tags (node_rowid, position, tag) VALUES (?1, ?2, ?3)",
            params![rowid, position as i64, tag],
        )?;
    }
    for (position, alias) in node.aliases.iter().enumerate() {
        tx.execute(
            "INSERT INTO node_aliases (node_rowid, position, alias) VALUES (?1, ?2, ?3)",
            params![rowid, position as i64, alias],
        )?;
    }
    tx.execute(
        "INSERT INTO nodes_fts (node_rowid, title, aliases, body, tags, exp_key)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![
            rowid,
            node.title,
            aliases_text,
            node.body,
            tags_text,
            node.exp_key.unwrap_or(""),
        ],
    )?;
    Ok(rowid)
}

fn insert_links(
    tx: &Transaction<'_>,
    source: LinkSource<'_>,
    section: &Section<'_>,
) -> Result<(), IndexError> {
    let relationship_by_link: HashMap<usize, RelationshipKind> = section
        .relationships
        .iter()
        .map(|rel| (rel.link, rel.kind))
        .collect();
    for (index, link) in section.links.iter().enumerate() {
        let span = link.source.span();
        let relationship = relationship_by_link
            .get(&index)
            .copied()
            .map(relationship_as_str);
        tx.execute(
            "INSERT INTO links (
                 source_rowid, source_path, source_node_id, source_byte_start, source_title,
                 target_id, link_byte_start, link_byte_end, description, relationship
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                source.rowid,
                source.path,
                source.node_id,
                source.byte_start as i64,
                source.title,
                link.target.as_str(),
                span.start as i64,
                span.end as i64,
                link.description.map(|desc| desc.as_str()),
                relationship,
            ],
        )?;
    }
    Ok(())
}

fn insert_attachments(
    tx: &Transaction<'_>,
    source: LinkSource<'_>,
    attach_dir: Option<&str>,
    section: &Section<'_>,
) -> Result<(), IndexError> {
    for link in &section.attachments {
        let span = link.source.span();
        tx.execute(
            "INSERT INTO attachments (
                 source_rowid, source_path, source_node_id, source_byte_start, source_title,
                 target, link_byte_start, link_byte_end, description, attach_dir
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                source.rowid,
                source.path,
                source.node_id,
                source.byte_start as i64,
                source.title,
                link.target.as_str(),
                span.start as i64,
                span.end as i64,
                link.description.map(|desc| desc.as_str()),
                attach_dir,
            ],
        )?;
    }
    Ok(())
}

fn resolve_parent<'a>(
    document: &Document<'a>,
    headline_ids: &[Option<&'a str>],
    index: usize,
    file_id: Option<&'a str>,
    external_parent: Option<&'a str>,
) -> (Option<&'a str>, bool) {
    let mut cursor = document.headlines[index].parent;
    while let Some(ancestor) = cursor {
        if let Some(id) = headline_ids[ancestor] {
            return (Some(id), false);
        }
        cursor = document.headlines[ancestor].parent;
    }
    if let Some(id) = file_id {
        return (Some(id), false);
    }
    match external_parent {
        Some(id) => (Some(id), true),
        None => (None, false),
    }
}

pub(crate) fn effective_tags(
    document: &Document<'_>,
    index: usize,
    file_tags: &[String],
) -> Vec<String> {
    let mut chain = Vec::new();
    let mut cursor = Some(index);
    while let Some(current) = cursor {
        chain.push(&document.headlines[current]);
        cursor = document.headlines[current].parent;
    }
    chain.reverse();
    let iter = file_tags.iter().map(String::as_str).chain(
        chain
            .into_iter()
            .flat_map(|headline: &Headline<'_>| headline.tags.iter().map(|tag| tag.as_str())),
    );
    dedupe_tags(iter)
}

fn effective_energy<'a>(
    document: &Document<'a>,
    index: usize,
    file_energy: Option<&'a str>,
) -> Option<&'a str> {
    let mut cursor = Some(index);
    while let Some(current) = cursor {
        if let Some(value) = property(&document.headlines[current].section, "EXP_ENERGY") {
            return Some(value);
        }
        cursor = document.headlines[current].parent;
    }
    file_energy
}

fn effective_attach_dir<'a>(
    document: &Document<'a>,
    index: usize,
    file_attach_dir: Option<&'a str>,
) -> Option<&'a str> {
    let mut cursor = Some(index);
    while let Some(current) = cursor {
        if let Some(value) = section_attach_dir(&document.headlines[current].section) {
            return Some(value);
        }
        cursor = document.headlines[current].parent;
    }
    file_attach_dir
}

pub(crate) fn dedupe_tags<'a>(tags: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for tag in tags {
        if seen.insert(tag) {
            out.push(tag.to_owned());
        }
    }
    out
}

pub(crate) fn property<'a>(section: &Section<'a>, name: &str) -> Option<&'a str> {
    section
        .properties
        .as_ref()?
        .entries
        .iter()
        .find(|entry| entry.name.as_str().eq_ignore_ascii_case(name))
        .map(|entry| entry.value.as_str())
        .filter(|value| !value.is_empty())
}

pub(crate) fn planning_value<'a>(section: &Section<'a>, kind: PlanningKind) -> Option<&'a str> {
    section
        .planning
        .iter()
        .find(|entry| entry.kind == kind)
        .map(|entry| entry.timestamp.as_str())
}

pub(crate) fn priority_char(priority: Priority) -> char {
    match priority {
        Priority::High => 'A',
        Priority::Normal => 'B',
        Priority::Low => 'C',
    }
}

fn priority_str(priority: Priority) -> &'static str {
    match priority {
        Priority::High => "A",
        Priority::Normal => "B",
        Priority::Low => "C",
    }
}

pub(crate) fn relationship_as_str(kind: RelationshipKind) -> &'static str {
    match kind {
        RelationshipKind::DependsOn => "depends_on",
        RelationshipKind::RelatedTo => "related_to",
        RelationshipKind::DuplicateOf => "duplicate_of",
        RelationshipKind::ContributesTo => "contributes_to",
        RelationshipKind::PartOf => "part_of",
    }
}

pub(crate) fn relationship_from_str(value: &str) -> Option<RelationshipKind> {
    match value {
        "depends_on" => Some(RelationshipKind::DependsOn),
        "related_to" => Some(RelationshipKind::RelatedTo),
        "duplicate_of" => Some(RelationshipKind::DuplicateOf),
        "contributes_to" => Some(RelationshipKind::ContributesTo),
        "part_of" => Some(RelationshipKind::PartOf),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Index;
    use crate::fixtures::{Fixture, FixtureKind};

    fn assert_parity(files: &[(&str, &str)]) {
        let indexed = Index::from_files(files.iter().copied())
            .unwrap()
            .all_nodes()
            .unwrap();
        let mut scanned: Vec<IndexedNode> = files
            .iter()
            .flat_map(|(path, source)| source_nodes(path, source))
            .collect();
        scanned.sort_by(|left, right| {
            left.path
                .cmp(&right.path)
                .then_with(|| left.byte_start.cmp(&right.byte_start))
        });
        assert_eq!(scanned, indexed);
    }

    #[test]
    fn source_nodes_match_index_nodes_for_mixed_fixture() {
        let fixture = Fixture::generate(FixtureKind::Mixed);
        let files: Vec<(&str, &str)> = fixture
            .files
            .iter()
            .map(|file| (file.path.as_str(), file.source.as_str()))
            .collect();
        assert_parity(&files);
    }

    #[test]
    fn source_nodes_match_index_nodes_for_file_metadata_aliases_and_templates() {
        let notes = concat!(
            "#+TITLE: Notes\r\n",
            "#+FILETAGS: :file:\r\n",
            ":PROPERTIES:\r\n",
            ":ID: file-note\r\n",
            ":EXP_TYPE: note\r\n",
            ":EXP_SCHEMA: 1\r\n",
            ":EXP_ENERGY: high\r\n",
            ":EXP_PARENT: project-root\r\n",
            ":END:\r\n",
            "* TODO Parent [#A] :work:alias:\r\n",
            ":PROPERTIES:\r\n",
            ":ID: ",
            "parent\r\n",
            ":ROAM_ALIASES: \"One\" \"Two\"\r\n",
            ":END:\r\n",
            "** Template heading\r\n",
            ":PROPERTIES:\r\n",
            ":ID: template-heading\r\n",
            ":EXP_TEMPLATE: \"task\"\r\n",
            ":END:\r\n",
            "** TODO Child\r\n",
            ":PROPERTIES:\r\n",
            ":ID: child\r\n",
            ":END:\r\n",
            "SCHEDULED: <2026-12-27 Sun> DEADLINE: <2026-12-30 Wed>\r\n",
        );
        let templates = concat!(
            "#+TITLE: Templates\n",
            ":PROPERTIES:\n",
            ":ID: templates-id\n",
            ":END:\n",
            "* Template\n",
        );
        assert_parity(&[("notes.org", notes), ("templates.org", templates)]);
    }
}
