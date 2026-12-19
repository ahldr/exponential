use rusqlite::Connection;

use crate::IndexError;

pub(crate) const SCHEMA_VERSION: u32 = 3;

pub(crate) fn initialize(conn: &mut Connection) -> Result<(), IndexError> {
    conn.execute_batch("PRAGMA foreign_keys = ON;")?;
    let version: u32 = conn.query_row("PRAGMA user_version;", [], |row| row.get(0))?;
    if version != SCHEMA_VERSION {
        let tx = conn.transaction()?;
        tx.execute_batch(
            "DROP TABLE IF EXISTS nodes_fts;
             DROP TABLE IF EXISTS attachments;
             DROP TABLE IF EXISTS links;
             DROP TABLE IF EXISTS node_aliases;
             DROP TABLE IF EXISTS node_tags;
             DROP TABLE IF EXISTS nodes;
             DROP TABLE IF EXISTS files;
             DROP TABLE IF EXISTS sync_meta;

             CREATE TABLE sync_meta (
                 key TEXT PRIMARY KEY,
                 value TEXT NOT NULL
             );

             CREATE TABLE files (
                 path TEXT PRIMARY KEY,
                 title TEXT,
                 file_id TEXT,
                 exp_schema TEXT,
                 size INTEGER,
                 mtime_secs INTEGER,
                 mtime_nanos INTEGER,
                 content_hash TEXT NOT NULL
             );

             CREATE TABLE nodes (
                 rowid INTEGER PRIMARY KEY,
                 path TEXT NOT NULL REFERENCES files(path) ON DELETE CASCADE,
                 byte_start INTEGER NOT NULL,
                 byte_end INTEGER NOT NULL,
                 level INTEGER NOT NULL,
                 node_id TEXT,
                 parent_id TEXT,
                 parent_is_external INTEGER NOT NULL,
                 title TEXT NOT NULL,
                 kind TEXT NOT NULL,
                 keyword TEXT,
                 is_terminal INTEGER,
                 priority TEXT,
                 exp_key TEXT,
                 exp_rank TEXT,
                 energy TEXT,
                 scheduled TEXT,
                 deadline TEXT,
                 closed TEXT,
                 body TEXT NOT NULL
             );

             CREATE INDEX idx_nodes_path ON nodes(path, byte_start);
             CREATE INDEX idx_nodes_node_id ON nodes(node_id);
             CREATE INDEX idx_nodes_parent_id ON nodes(parent_id);
             CREATE INDEX idx_nodes_title ON nodes(title);

             CREATE TABLE node_tags (
                 node_rowid INTEGER NOT NULL REFERENCES nodes(rowid) ON DELETE CASCADE,
                 position INTEGER NOT NULL,
                 tag TEXT NOT NULL,
                 PRIMARY KEY (node_rowid, position)
             );

             CREATE INDEX idx_node_tags_tag ON node_tags(tag);

             CREATE TABLE node_aliases (
                 node_rowid INTEGER NOT NULL REFERENCES nodes(rowid) ON DELETE CASCADE,
                 position INTEGER NOT NULL,
                 alias TEXT NOT NULL,
                 PRIMARY KEY (node_rowid, position)
             );

             CREATE INDEX idx_node_aliases_alias ON node_aliases(alias);

             CREATE TABLE links (
                 id INTEGER PRIMARY KEY,
                 source_rowid INTEGER NOT NULL REFERENCES nodes(rowid) ON DELETE CASCADE,
                 source_path TEXT NOT NULL,
                 source_node_id TEXT,
                 source_byte_start INTEGER NOT NULL,
                 source_title TEXT NOT NULL,
                 target_id TEXT NOT NULL,
                 link_byte_start INTEGER NOT NULL,
                 link_byte_end INTEGER NOT NULL,
                 description TEXT,
                 relationship TEXT
             );

             CREATE INDEX idx_links_target_id ON links(target_id);
             CREATE INDEX idx_links_source_node_id ON links(source_node_id);

             CREATE TABLE attachments (
                 id INTEGER PRIMARY KEY,
                 source_rowid INTEGER NOT NULL REFERENCES nodes(rowid) ON DELETE CASCADE,
                 source_path TEXT NOT NULL,
                 source_node_id TEXT,
                 source_byte_start INTEGER NOT NULL,
                 source_title TEXT NOT NULL,
                 target TEXT NOT NULL,
                 link_byte_start INTEGER NOT NULL,
                 link_byte_end INTEGER NOT NULL,
                 description TEXT,
                 attach_dir TEXT
             );

             CREATE INDEX idx_attachments_source_node_id ON attachments(source_node_id);
             CREATE INDEX idx_attachments_source_path ON attachments(source_path, link_byte_start);

             CREATE VIRTUAL TABLE nodes_fts USING fts5(
                 node_rowid UNINDEXED,
                 title,
                 aliases,
                 body,
                 tags,
                 exp_key
             );",
        )?;
        tx.execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))?;
        tx.commit()?;
    }
    Ok(())
}
