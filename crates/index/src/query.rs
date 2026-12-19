use std::collections::HashSet;

use exponential_org::RelationshipKind;
use rusqlite::{Connection, Row, params};

use crate::IndexError;
use crate::ingest::relationship_from_str;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IndexedNode {
    pub path: String,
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

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Backlink {
    pub source_path: String,
    pub source_node_id: Option<String>,
    pub source_byte_start: usize,
    pub source_title: String,
    pub target_id: String,
    pub link_byte_start: usize,
    pub link_byte_end: usize,
    pub description: Option<String>,
    pub relationship: Option<RelationshipKind>,
}

const NODE_COLUMNS: &str = "
    n.rowid, n.path, n.byte_start, n.byte_end, n.level, n.node_id, n.parent_id,
    n.parent_is_external, n.title, n.kind, n.keyword, n.is_terminal, n.priority,
    n.exp_key, n.exp_rank, n.energy, n.scheduled, n.deadline, n.closed
";

pub(crate) fn all_nodes(conn: &Connection) -> Result<Vec<IndexedNode>, IndexError> {
    let sql = format!("SELECT {NODE_COLUMNS} FROM nodes n ORDER BY n.path ASC, n.byte_start ASC");
    fetch_nodes(conn, &sql, [])
}

pub(crate) fn nodes_in_file(conn: &Connection, path: &str) -> Result<Vec<IndexedNode>, IndexError> {
    let sql =
        format!("SELECT {NODE_COLUMNS} FROM nodes n WHERE n.path = ?1 ORDER BY n.byte_start ASC");
    fetch_nodes(conn, &sql, params![path])
}

pub(crate) fn nodes_by_id(conn: &Connection, id: &str) -> Result<Vec<IndexedNode>, IndexError> {
    let sql = format!(
        "SELECT {NODE_COLUMNS} FROM nodes n WHERE n.node_id = ?1 ORDER BY n.path ASC, n.byte_start ASC"
    );
    fetch_nodes(conn, &sql, params![id])
}

pub(crate) fn children(conn: &Connection, parent_id: &str) -> Result<Vec<IndexedNode>, IndexError> {
    let sql = format!(
        "SELECT {NODE_COLUMNS}
         FROM nodes n
         WHERE n.parent_id = ?1
         ORDER BY
             CASE WHEN n.exp_rank IS NULL THEN 1 ELSE 0 END ASC,
             n.exp_rank COLLATE BINARY ASC,
             n.path ASC,
             n.byte_start ASC"
    );
    fetch_nodes(conn, &sql, params![parent_id])
}

pub(crate) fn ancestors(conn: &Connection, node_id: &str) -> Result<Vec<IndexedNode>, IndexError> {
    let mut visited = HashSet::from([node_id.to_owned()]);
    let mut chain = Vec::new();
    let start_matches = nodes_by_id(conn, node_id)?;
    if start_matches.len() > 1 {
        return Err(IndexError::AmbiguousId(node_id.to_owned()));
    }
    let mut next_parent = start_matches
        .into_iter()
        .next()
        .and_then(|node| node.parent_id);
    while let Some(parent_id) = next_parent {
        if !visited.insert(parent_id.clone()) {
            break;
        }
        let matches = nodes_by_id(conn, &parent_id)?;
        if matches.len() > 1 {
            return Err(IndexError::AmbiguousId(parent_id));
        }
        let Some(parent) = matches.into_iter().next() else {
            break;
        };
        next_parent = parent.parent_id.clone();
        chain.push(parent);
    }
    Ok(chain)
}

pub(crate) fn backlinks(conn: &Connection, target_id: &str) -> Result<Vec<Backlink>, IndexError> {
    fetch_links(
        conn,
        "SELECT source_path, source_node_id, source_byte_start, source_title,
                target_id, link_byte_start, link_byte_end, description, relationship
         FROM links
         WHERE target_id = ?1
         ORDER BY source_path ASC, link_byte_start ASC",
        params![target_id],
    )
}

pub(crate) fn outgoing_links(
    conn: &Connection,
    source_id: &str,
) -> Result<Vec<Backlink>, IndexError> {
    fetch_links(
        conn,
        "SELECT source_path, source_node_id, source_byte_start, source_title,
                target_id, link_byte_start, link_byte_end, description, relationship
         FROM links
         WHERE source_node_id = ?1
         ORDER BY source_path ASC, link_byte_start ASC",
        params![source_id],
    )
}

pub(crate) fn search(conn: &Connection, query: &str) -> Result<Vec<IndexedNode>, IndexError> {
    let Some(match_expr) = fts_query(query) else {
        return Ok(Vec::new());
    };
    search_fts(conn, &match_expr)
}

pub(crate) fn search_fts(
    conn: &Connection,
    match_expr: &str,
) -> Result<Vec<IndexedNode>, IndexError> {
    let sql = format!(
        "SELECT {NODE_COLUMNS}
         FROM nodes_fts
         JOIN nodes n ON n.rowid = nodes_fts.node_rowid
         WHERE nodes_fts MATCH ?1
         ORDER BY bm25(nodes_fts) ASC, n.path ASC, n.byte_start ASC"
    );
    fetch_nodes(conn, &sql, params![match_expr])
}

fn fts_query(raw: &str) -> Option<String> {
    let tokens: Vec<String> = raw
        .split_whitespace()
        .filter(|token| !token.is_empty())
        .map(|token| format!("\"{}\"", token.replace('"', "\"\"")))
        .collect();
    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" "))
    }
}

fn fetch_nodes<P: rusqlite::Params>(
    conn: &Connection,
    sql: &str,
    params: P,
) -> Result<Vec<IndexedNode>, IndexError> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(params, |row| {
        Ok((row.get::<_, i64>(0)?, node_from_row(row)?))
    })?;
    let mut items = Vec::new();
    for entry in rows {
        items.push(entry?);
    }
    let mut tag_stmt =
        conn.prepare("SELECT tag FROM node_tags WHERE node_rowid = ?1 ORDER BY position ASC")?;
    let mut out = Vec::with_capacity(items.len());
    for (rowid, mut node) in items {
        let tags = tag_stmt
            .query_map(params![rowid], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<_>, _>>()?;
        node.tags = tags;
        out.push(node);
    }
    Ok(out)
}

fn node_from_row(row: &Row<'_>) -> rusqlite::Result<IndexedNode> {
    let priority: Option<String> = row.get(12)?;
    let is_terminal: Option<i64> = row.get(11)?;
    Ok(IndexedNode {
        path: row.get(1)?,
        byte_start: row.get::<_, i64>(2)? as usize,
        byte_end: row.get::<_, i64>(3)? as usize,
        level: row.get::<_, i64>(4)? as usize,
        id: row.get(5)?,
        parent_id: row.get(6)?,
        parent_is_external: row.get::<_, i64>(7)? != 0,
        title: row.get(8)?,
        kind: row.get(9)?,
        keyword: row.get(10)?,
        is_terminal: is_terminal.map(|value| value != 0),
        priority: priority.and_then(|value| value.chars().next()),
        exp_key: row.get(13)?,
        rank: row.get(14)?,
        energy: row.get(15)?,
        scheduled: row.get(16)?,
        deadline: row.get(17)?,
        closed: row.get(18)?,
        tags: Vec::new(),
    })
}

fn fetch_links<P: rusqlite::Params>(
    conn: &Connection,
    sql: &str,
    params: P,
) -> Result<Vec<Backlink>, IndexError> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(params, |row| {
        let relationship: Option<String> = row.get(8)?;
        Ok(Backlink {
            source_path: row.get(0)?,
            source_node_id: row.get(1)?,
            source_byte_start: row.get::<_, i64>(2)? as usize,
            source_title: row.get(3)?,
            target_id: row.get(4)?,
            link_byte_start: row.get::<_, i64>(5)? as usize,
            link_byte_end: row.get::<_, i64>(6)? as usize,
            description: row.get(7)?,
            relationship: relationship.as_deref().and_then(relationship_from_str),
        })
    })?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}
