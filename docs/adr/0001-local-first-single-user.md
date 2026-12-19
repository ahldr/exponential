# 0001. One user, local operation

**Status:** Accepted

## Context

The same person plans work and personal commitments on a Mac and an Android
device. They sometimes want a browser interface on the computer running the app.
Neither basic planning nor file access should depend on connectivity.

## Decision

Run the core against local files on macOS and Android. Each device must support
capture, editing, search and planning while offline. Serve a browser frontend
and its API from the same loopback origin on the local machine. Bundle its
assets locally. The browser uses that machine's vault and index.

## Alternatives and consequences

A hosted service would introduce accounts, deployment and availability concerns
for one user. An independent browser database would create another replica to
reconcile. The browser therefore needs a running local service; the native
clients and standalone CLI do not. Remote replication is a separate concern
covered by [0006](0006-external-synchronisation.md).
