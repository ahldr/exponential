# 0018. Adopt a native Android client

**Status:** Accepted. User decision. Amends [0015](0015-web-first-local-frontend.md) D-10 and its Android platform-timing entry. Does not supersede the web-first desktop direction.

## Context

ADR 0015 deferred the Android path and left D-10 open between a native
Kotlin/Compose shell and embedding the local web UI/service. The product owner
decided to stick with a native Android app and not invest in making the desktop
web UI work well on mobile. The shared Org files, validated commands and core
query semantics remain the contract across clients.

## Decision

Adopt a native Android client using Kotlin and Jetpack Compose as the planned
phone path, built as later device-constrained work.

- **Local source of truth.** The client reads and edits the shared local Org
  files on Android storage, works offline, and reuses shared core contracts and
  validated commands for parsing, queries, mutations and conflict rules. It
  does not introduce a second vault database, offline write queue, optimistic
  vault mutation or hosted backend. Org remains authoritative; replication
  stays with Git or Syncthing, and uncertain writes are never replayed.
- **Web scope.** The web UI remains desktop and keyboard-first. Mobile browser
  support is out of the MVP and best-effort only, not the phone path; do not
  invest in a mobile web redesign. An embedded web-workspace wrapper is not an
  accepted Android deliverable.
- **Timing.** Do not start Android implementation until web MVP exit checks
  pass, the required Android device/storage resources are available and the
  `AND-*` prerequisites are met. `AND-1`–`AND-7` remain `SOMEDAY`; this records
  direction and does not unpause or complete any ticket.

## Alternatives

- **Mobile web as the primary phone client:** rejected because the dense
  keyboard-first desktop workspace is not designed for touch and small screens;
  adapting it for the phone is investment the user declined, and on-device
  service plus browser storage adds another delivery surface.
- **Embedded local web UI/service wrapper on Android:** rejected after the
  native choice because it still depends on making the web UI usable on mobile
  and adds a wrapper around a desktop-first surface instead of a native touch
  client.
- **Keep the Android stack choice open:** rejected because the open comparison
  no longer reflects the product direction and was blocking clear Android scope.

## Consequences

- ADR 0015 D-10's native-versus-embedded comparison and its Android timing and
  mobile-browser references are amended to point here; accepted web-first
  decisions for desktop remain in force.
- `AND-2` validates the native Kotlin/Compose design on device results instead
  of choosing between native and embedded approaches; `AND-4` targets the
  native client. Ticket IDs, dependencies, statuses and pause state do not
  change.
- Android parity, touch accessibility, shared-storage access and on-device
  reliability remain deferred until the web MVP and device prerequisites are
  available; no earlier `AND-*` scope is promised.
