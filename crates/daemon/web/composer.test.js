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

test("capture destination metadata honors explicit workflow fields and infers only legacy snapshots", () => {
  const inbox = Composer.fileMetadata(
    {
      path: "inbox.org",
      revision: "rev-inbox",
      capture_state: "INBOX",
      active_states: ["INBOX", "TODO"],
      workflow_supported: true,
    },
    []
  );
  assert.equal(inbox.capture_state, "INBOX");
  assert.deepEqual(inbox.active_states, ["INBOX", "TODO"]);
  assert.equal(inbox.workflow_supported, true);

  const legacy = Composer.fileMetadata(
    { path: "notes.org", revision: "rev-notes" },
    [{ path: "notes.org", keyword: null }]
  );
  assert.equal(legacy.capture_state, "TODO");
  assert.equal(legacy.workflow_supported, true);
  const legacyInbox = Composer.fileMetadata(
    { path: "legacy.org", revision: "rev-legacy" },
    [{ path: "legacy.org", keyword: "INBOX" }]
  );
  assert.equal(legacyInbox.capture_state, "INBOX");
  assert.deepEqual(legacyInbox.active_states, ["INBOX"]);

  const emptyCustom = Composer.fileMetadata(
    {
      path: "custom.org",
      revision: "rev-custom",
      capture_state: null,
      active_states: ["OPEN", "REVIEW"],
      workflow_supported: true,
    },
    [{ path: "custom.org", keyword: "TODO" }, { path: "custom.org", keyword: "INBOX" }]
  );
  assert.equal(emptyCustom.capture_state, null);
  assert.deepEqual(emptyCustom.active_states, ["OPEN", "REVIEW"]);
  assert.equal(emptyCustom.workflow_supported, true);
  const unsupported = Composer.fileMetadata(
    {
      path: "unsupported.org",
      revision: "rev-unsupported",
      capture_state: null,
      active_states: [],
      workflow_supported: false,
    },
    [{ path: "unsupported.org", keyword: "TODO" }]
  );
  assert.equal(unsupported.capture_state, null);
  assert.deepEqual(unsupported.active_states, []);
  assert.equal(unsupported.workflow_supported, false);
  assert.equal(
    Composer.destinationSummary({ destination: "unsupported.org", file: unsupported }).error,
    "Destination workflow is unsupported; choose another file."
  );
  assert.equal(
    Composer.destinationSummary({ destination: "custom.org", file: emptyCustom }).error,
    "Destination workflow has no active INBOX or TODO state; choose another file."
  );

  const todo = Composer.fileMetadata(
    {
      path: "tasks.org",
      revision: "rev-tasks",
      capture_state: "TODO",
      active_states: ["TODO"],
      workflow_supported: true,
    },
    []
  );
  assert.equal(
    Composer.destinationSummary({ destination: "inbox.org", file: inbox }).text,
    "Destination: inbox.org · Goes to INBOX"
  );
  assert.equal(
    Composer.destinationSummary({ destination: "notes.org", file: legacy }).text,
    "Destination: notes.org · Goes to TODO"
  );
  assert.equal(
    Composer.destinationSummary({ destination: "tasks.org", file: todo }).text,
    "Destination: tasks.org · Goes to TODO"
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

test("relative create placement helpers choose declared active states and round-trip draft fields", () => {
  const custom = {
    path: "tasks.org",
    revision: "rev-1",
    capture_state: null,
    active_states: ["OPEN", "REVIEW"],
    workflow_supported: true,
  };
  assert.equal(
    Composer.relativeDefaultState({
      file: custom,
      placement: "after",
      intent: "sibling-below",
      anchorState: "REVIEW",
    }),
    "REVIEW"
  );
  assert.equal(
    Composer.relativeDefaultState({
      file: custom,
      placement: "after",
      intent: "sibling-below",
      anchorState: "DONE",
      anchorTerminal: true,
    }),
    "OPEN"
  );
  assert.equal(
    Composer.relativeDefaultState({
      file: { ...custom, active_states: ["INBOX", "REVIEW", "OPEN"] },
      placement: "last_child",
      intent: "subtask",
    }),
    "REVIEW"
  );
  assert.equal(
    Composer.relativeDefaultState({
      file: { ...custom, active_states: ["INBOX"] },
      placement: "last_child",
      intent: "subtask",
    }),
    "INBOX"
  );
  assert.equal(
    Composer.relativeDefaultState({
      file: { ...custom, active_states: [] },
      placement: "last_child",
      intent: "subtask",
    }),
    ""
  );
  const fields = {
    destination: "tasks.org",
    state: "REVIEW",
    placement: "before",
    intent: "sibling-above",
    anchor_id: "child",
    anchor_title: "Child",
    anchor_path: "tasks.org",
    anchor_level: "2",
    anchor_state: "REVIEW",
    anchor_terminal: "true",
  };
  assert.deepEqual(Composer.relativeFromFields(fields), {
    intent: "sibling-above",
    placement: "before",
    anchorId: "child",
    anchorTitle: "Child",
    anchorPath: "tasks.org",
    anchorLevel: 2,
    anchorState: "REVIEW",
    anchorTerminal: true,
  });
  assert.equal(Composer.relativeFromFields({ placement: "before" }), null);
  assert.deepEqual(
    Composer.createCommandParams({
      path: "tasks.org",
      title: "New sibling",
      state: "REVIEW",
      revision: "rev-1",
      id: "01940000-0000-7000-8000-000000000001",
      placement: "before",
      anchorId: "child",
    }),
    {
      path: "tasks.org",
      title: "New sibling",
      state: "REVIEW",
      expected_revisions: { "tasks.org": "rev-1" },
      id: "01940000-0000-7000-8000-000000000001",
      placement: "before",
      anchor_id: "child",
    }
  );
  assert.match(
    Composer.destinationSummary({
      destination: "tasks.org",
      file: custom,
      stateValue: "REVIEW",
      placement: "before",
      anchorTitle: "Child",
    }).text,
    /Managed task · Destination: tasks\.org · Position: sibling above “Child” · Goes to REVIEW · fresh UUIDv7 ID/
  );
  assert.equal(
    Composer.relativeFromFields({ placement: "end_of_file", anchor_path: "tasks.org" }).placement,
    "end_of_file"
  );
  const clearedState = {
    title: "Cleared state",
    destination: "tasks.org",
    file: custom,
    stateValue: "",
    placement: "after",
    intent: "sibling-below",
    anchorTitle: "Parent",
    anchorState: "REVIEW",
    anchorTerminal: false,
  };
  assert.equal(Composer.isManaged(clearedState), true);
  assert.equal(Composer.modeFor(clearedState), "managed");
  assert.equal(Composer.resolveState(clearedState), "REVIEW");
  const clearedSummary = Composer.destinationSummary(clearedState);
  assert.equal(clearedSummary.mode, "managed");
  assert.equal(clearedSummary.keyword, "REVIEW");
  assert.match(
    clearedSummary.text,
    /Managed task · Destination: tasks\.org · Position: sibling below “Parent” · Goes to REVIEW · fresh UUIDv7 ID/
  );
  const clearedValidation = Composer.validateComposer(clearedState);
  assert.equal(clearedValidation.ok, true);
  assert.equal(clearedValidation.mode, "managed");
  assert.equal(clearedValidation.state, "REVIEW");
  const captureSummary = Composer.destinationSummary({
    destination: "tasks.org",
    file: { ...custom, capture_state: "INBOX", active_states: ["INBOX", "REVIEW"] },
    stateValue: "",
    placement: null,
  });
  assert.equal(captureSummary.mode, "capture");
  assert.doesNotMatch(captureSummary.text, /Position:/);
});
