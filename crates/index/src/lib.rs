//! Deleting the index must never lose project state, including board order and relationships.

mod eval;
pub mod fixtures;
mod hash;
mod ingest;
mod query;
mod schema;
mod sync;
mod timestamp;
pub mod views;
mod watch;

use std::fmt;
use std::path::{Path, PathBuf};

use exponential_core::{LocalDate, Query, QueryParseError, parse_query};
use rusqlite::Connection;

pub use eval::IndexedQueryResults;
pub use exponential_org::AttachmentPathError;
pub use query::{
    Backlink, IndexedAttachment, IndexedNode, ReferenceMatch, ReferenceMatchKind,
    ReferenceResolution, resolve_attachment_path,
};
pub use sync::{
    ReconcileMode, ReconcileReport, Renamed, SyncError, VaultConfig, discover_org_files,
    reconcile_vault, reconcile_vault_with_mode,
};
pub use timestamp::local_date_from_ymd;
pub use watch::VaultWatcher;

pub fn nodes_from_source(path: &str, source: &str) -> Vec<IndexedNode> {
    ingest::source_nodes(path, source)
}

#[derive(Debug)]
pub enum IndexError {
    Open {
        path: PathBuf,
        source: rusqlite::Error,
    },
    Sqlite(rusqlite::Error),
    AmbiguousId(String),
    InvalidQuery(QueryParseError),
}

impl fmt::Display for IndexError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Open { path, source } => {
                write!(f, "failed to open index {}: {source}", path.display())
            }
            Self::Sqlite(source) => write!(f, "index sqlite error: {source}"),
            Self::AmbiguousId(id) => write!(f, "ambiguous duplicate node ID: {id}"),
            Self::InvalidQuery(source) => write!(f, "invalid query: {source}"),
        }
    }
}

impl std::error::Error for IndexError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Open { source, .. } | Self::Sqlite(source) => Some(source),
            Self::AmbiguousId(_) => None,
            Self::InvalidQuery(source) => Some(source),
        }
    }
}

impl From<rusqlite::Error> for IndexError {
    fn from(source: rusqlite::Error) -> Self {
        Self::Sqlite(source)
    }
}

impl From<QueryParseError> for IndexError {
    fn from(source: QueryParseError) -> Self {
        Self::InvalidQuery(source)
    }
}

pub struct Index {
    conn: Connection,
}

impl Index {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, IndexError> {
        let path = path.as_ref();
        let conn = Connection::open(path).map_err(|source| IndexError::Open {
            path: path.to_path_buf(),
            source,
        })?;
        Self::from_connection(conn)
    }

    pub fn open_in_memory() -> Result<Self, IndexError> {
        Self::from_connection(Connection::open_in_memory()?)
    }

    pub fn from_files<'a>(
        files: impl IntoIterator<Item = (&'a str, &'a str)>,
    ) -> Result<Self, IndexError> {
        let mut index = Self::open_in_memory()?;
        index.rebuild(files)?;
        Ok(index)
    }

    fn from_connection(mut conn: Connection) -> Result<Self, IndexError> {
        schema::initialize(&mut conn)?;
        Ok(Self { conn })
    }

    pub fn rebuild<'a>(
        &mut self,
        files: impl IntoIterator<Item = (&'a str, &'a str)>,
    ) -> Result<(), IndexError> {
        let tx = self.conn.transaction()?;
        ingest::clear(&tx)?;
        for (path, source) in files {
            ingest::index_file(&tx, path, source)?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn index_file(&mut self, path: &str, source: &str) -> Result<(), IndexError> {
        let tx = self.conn.transaction()?;
        ingest::index_file(&tx, path, source)?;
        tx.commit()?;
        Ok(())
    }

    pub fn remove_file(&mut self, path: &str) -> Result<(), IndexError> {
        let tx = self.conn.transaction()?;
        ingest::remove_file(&tx, path)?;
        tx.commit()?;
        Ok(())
    }

    pub fn reconcile_vault(&mut self, config: &VaultConfig) -> Result<ReconcileReport, SyncError> {
        sync::reconcile_vault(self, config)
    }

    pub fn reconcile_vault_with_mode(
        &mut self,
        config: &VaultConfig,
        mode: ReconcileMode,
    ) -> Result<ReconcileReport, SyncError> {
        sync::reconcile_vault_with_mode(self, config, mode)
    }

    pub fn all_nodes(&self) -> Result<Vec<IndexedNode>, IndexError> {
        query::all_nodes(&self.conn)
    }

    pub fn nodes_in_file(&self, path: &str) -> Result<Vec<IndexedNode>, IndexError> {
        query::nodes_in_file(&self.conn, path)
    }

    pub fn nodes_by_id(&self, id: &str) -> Result<Vec<IndexedNode>, IndexError> {
        query::nodes_by_id(&self.conn, id)
    }

    pub fn nodes_by_alias(&self, alias: &str) -> Result<Vec<IndexedNode>, IndexError> {
        query::nodes_by_alias(&self.conn, alias)
    }

    pub fn resolve_id(&self, id: &str) -> Result<ReferenceResolution, IndexError> {
        query::resolve_id(&self.conn, id)
    }

    pub fn resolve_reference(&self, query: &str) -> Result<ReferenceResolution, IndexError> {
        query::resolve_reference(&self.conn, query)
    }

    pub fn children(&self, parent_id: &str) -> Result<Vec<IndexedNode>, IndexError> {
        query::children(&self.conn, parent_id)
    }

    pub fn ancestors(&self, node_id: &str) -> Result<Vec<IndexedNode>, IndexError> {
        query::ancestors(&self.conn, node_id)
    }

    pub fn backlinks(&self, target_id: &str) -> Result<Vec<Backlink>, IndexError> {
        query::backlinks(&self.conn, target_id)
    }

    pub fn outgoing_links(&self, source_id: &str) -> Result<Vec<Backlink>, IndexError> {
        query::outgoing_links(&self.conn, source_id)
    }

    pub fn outgoing_links_at(
        &self,
        path: &str,
        byte_start: usize,
    ) -> Result<Vec<Backlink>, IndexError> {
        query::outgoing_links_at(&self.conn, path, byte_start)
    }

    pub fn attachments_of(&self, source_id: &str) -> Result<Vec<IndexedAttachment>, IndexError> {
        query::attachments_of(&self.conn, source_id)
    }

    pub fn attachments_in_file(&self, path: &str) -> Result<Vec<IndexedAttachment>, IndexError> {
        query::attachments_in_file(&self.conn, path)
    }

    pub fn search(&self, query: &str) -> Result<Vec<IndexedNode>, IndexError> {
        query::search(&self.conn, query)
    }

    pub fn search_terms(&self, terms: &[String]) -> Result<Vec<IndexedNode>, IndexError> {
        query::search_terms(&self.conn, terms)
    }

    pub fn query(
        &self,
        query: &Query,
        today: LocalDate,
    ) -> Result<IndexedQueryResults, IndexError> {
        eval::run(&self.conn, query, today)
    }

    pub fn query_str(
        &self,
        input: &str,
        today: LocalDate,
    ) -> Result<IndexedQueryResults, IndexError> {
        let query = parse_query(input)?;
        self.query(&query, today)
    }
}
