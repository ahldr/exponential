use std::fmt;
use std::time::Duration;

use exponential_index::{Index, ReconcileReport, SyncError, VaultWatcher};
use serde_json::json;

use crate::{ChangeFeed, RpcError};

#[derive(Debug)]
pub enum VaultChangeError {
    Reconcile {
        source: Box<SyncError>,
        notification_error: Option<RpcError>,
    },
    Notification(RpcError),
}

impl fmt::Display for VaultChangeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Reconcile {
                source,
                notification_error,
            } => {
                write!(f, "vault reconciliation failed: {source}")?;
                if let Some(error) = notification_error {
                    write!(f, "; change notification failed: {}", error.message)?;
                }
                Ok(())
            }
            Self::Notification(error) => {
                write!(
                    f,
                    "vault reconciled but notification failed: {}",
                    error.message
                )
            }
        }
    }
}

impl std::error::Error for VaultChangeError {}

pub struct VaultChanges {
    watcher: VaultWatcher,
    index: Index,
    feed: ChangeFeed,
}

impl VaultChanges {
    pub fn new(watcher: VaultWatcher, index: Index, feed: ChangeFeed) -> Self {
        Self {
            watcher,
            index,
            feed,
        }
    }

    pub fn index(&self) -> &Index {
        &self.index
    }

    pub fn force_reconcile(&mut self) -> Result<ReconcileReport, VaultChangeError> {
        let result = self.watcher.force_reconcile(&mut self.index);
        self.notify(result)
    }

    pub fn wait_and_reconcile(
        &mut self,
        timeout: Duration,
    ) -> Result<Option<ReconcileReport>, VaultChangeError> {
        let result = self.watcher.wait_and_reconcile(&mut self.index, timeout);
        match result {
            Ok(None) => Ok(None),
            Ok(Some(report)) => self.notify(Ok(report)).map(Some),
            Err(error) => self.notify(Err(error)).map(Some),
        }
    }

    fn notify(
        &self,
        result: Result<ReconcileReport, SyncError>,
    ) -> Result<ReconcileReport, VaultChangeError> {
        match result {
            Ok(report) => {
                if report.has_changes() {
                    self.publish_invalidation()
                        .map_err(VaultChangeError::Notification)?;
                }
                Ok(report)
            }
            Err(source) => Err(VaultChangeError::Reconcile {
                source: Box::new(source),
                notification_error: self.publish_invalidation().err(),
            }),
        }
    }

    fn publish_invalidation(&self) -> Result<(), RpcError> {
        self.feed
            .publish("filesystem", json!({ "kind": "vault.invalidated" }))
            .map(|_| ())
    }
}
