"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const Composer = require("./composer.js");

test("title validation trims Unicode whitespace and rejects blank, metadata, control and oversized titles", () => {
  assert.equal(Composer.validateTitle("  Buy milk \u00a0").title, "Buy milk");
  assert.equal(Composer.validateTitle("   ").error, "Title must not be blank.");
  assert.equal(Composer.validateTitle("Buy\nmilk").error, "Title must stay on one line.");
  assert.equal(
    Composer.validateTitle("Buy\u0007milk").error,
    "Title must not contain control characters."
  );
  assert.equal(Composer.validateTitle("* starred").error, "Title must not start with *.");
  assert.equal(
    Composer.validateTitle("[#A] priority").error,
    "Title would be interpreted as Org headline metadata."
  );
  assert.equal(
    Composer.validateTitle("COMMENT note").error,
    "Title would be interpreted as Org headline metadata."
  );
  assert.equal(Composer.validateTitle("é".repeat(2049)).error, "Title must not exceed 4096 bytes.");
  assert.equal(Composer.validateTitle("Café ☕").ok, true);
});

test("capture destination metadata prefers INBOX, falls back to TODO and reports missing or unsupported files", () => {
  const inbox = Composer.fileMetadata(
    { path: "inbox.org", revision: "rev-inbox" },
    [{ path: "inbox.org", keyword: "INBOX" }, { path: "inbox.org", keyword: "TODO" }]
  );
  assert.equal(inbox.capture_state, "INBOX");
  assert.deepEqual(inbox.active_states, ["INBOX", "TODO"]);
  const noteOnly = Composer.fileMetadata(
    { path: "notes.org", revision: "rev-notes" },
    [{ path: "notes.org", keyword: null }]
  );
  assert.equal(noteOnly.capture_state, "TODO");
  const explicit = Composer.fileMetadata(
    { path: "custom.org", revision: "rev-custom", capture_state: null, active_states: ["OPEN"] },
    []
  );
  assert.equal(explicit.capture_state, null);
  assert.deepEqual(explicit.active_states, ["OPEN"]);

  assert.equal(
    Composer.destinationSummary({ destination: "inbox.org", file: inbox }).text,
    "Destination: inbox.org · Goes to INBOX"
  );
  assert.equal(
    Composer.destinationSummary({ destination: "notes.org", file: noteOnly }).text,
    "Destination: notes.org · Goes to TODO"
  );
  assert.equal(
    Composer.destinationSummary({ destination: "custom.org", file: explicit }).valid,
    false
  );
  assert.equal(
    Composer.destinationSummary({ destination: "", file: null }).error,
    "Choose an existing Org file for this capture."
  );
  assert.equal(
    Composer.destinationSummary({ destination: "missing.org", file: null }).error,
    "Destination is not an existing Org file."
  );
});

test("structured fields switch to managed create and carry priority and fresh UUIDv7 IDs", () => {
  const file = {
    path: "inbox.org",
    revision: "rev-1",
    capture_state: "INBOX",
    active_states: ["INBOX", "TODO"],
  };
  assert.equal(Composer.modeFor({ destination: "inbox.org", file }), "capture");
  const managed = Composer.validateComposer({
    title: "Call bank",
    destination: "inbox.org",
    file,
    priority: "high",
  });
  assert.equal(managed.ok, true);
  assert.equal(managed.mode, "managed");
  assert.equal(managed.state, "INBOX");
  assert.equal(managed.priority, "high");
  assert.deepEqual(
    Composer.createCommandParams({
      path: "inbox.org",
      title: "Call bank",
      state: "INBOX",
      priority: "high",
      revision: "rev-1",
      id: "01940000-0000-7000-8000-000000000000",
    }),
    {
      path: "inbox.org",
      state: "INBOX",
      title: "Call bank",
      expected_revisions: { "inbox.org": "rev-1" },
      id: "01940000-0000-7000-8000-000000000000",
      priority: "high",
    }
  );
  const explicitState = Composer.validateComposer({
    title: "Managed state",
    destination: "inbox.org",
    file,
    stateValue: "TODO",
  });
  assert.equal(explicitState.mode, "managed");
  assert.equal(explicitState.state, "TODO");
  const badState = Composer.validateComposer({
    title: "Bad state",
    destination: "inbox.org",
    file,
    stateValue: "NEXT",
  });
  assert.equal(badState.ok, false);
  assert.match(badState.error, /not declared/);
});

test("capture command parameters match the inbox.capture contract and draft summaries show age", () => {
  assert.deepEqual(
    Composer.captureCommandParams({
      path: "inbox.org",
      title: "Buy milk",
      revision: "rev-9",
    }),
    {
      path: "inbox.org",
      title: "Buy milk",
      expected_revisions: { "inbox.org": "rev-9" },
    }
  );
  const id = Composer.generateUuidV7({
    nowMs: 1798372800000,
    fillRandom: (bytes) => bytes.fill(0xab),
  });
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(id[14], "7");
  assert.equal(
    Composer.resumeSummary(
      {
        kind: "capture",
        content: "Draft",
        fields: { destination: "inbox.org" },
        updated_at: 1798372800000,
      },
      1798372800000 + 5 * 60 * 1000
    ),
    "Resume draft · inbox.org · 5 minutes ago"
  );
  assert.equal(Composer.formatAge(1000, 1000 + 30 * 60 * 1000), "30 minutes ago");
  assert.equal(Composer.formatAge(1000, 1000 + 2 * 60 * 60 * 1000), "2 hours ago");
  assert.equal(Composer.formatAge(1000, 1000 + 24 * 60 * 60 * 1000), "1 day ago");
});
