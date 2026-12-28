"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");

const workspace = require("./workspace.js");

test("routes parse built-in views, filters, detail, keys, search, views and unknown paths", () => {
  assert.equal(workspace.parseRoute("/", "").kind, "root");
  assert.deepEqual(
    {
      kind: workspace.parseRoute("/triage", "").kind,
      viewId: workspace.parseRoute("/triage", "").viewId,
      label: workspace.parseRoute("/triage", "").label,
    },
    { kind: "view", viewId: "inbox", label: "Triage" }
  );
  assert.equal(workspace.parseRoute("/list", "").viewId, "list");
  assert.equal(workspace.parseRoute("/tasks", "?filter=state%3ATODO").filter, "state:TODO");
  assert.equal(workspace.parseRoute("/inbox", "").kind, "inbox");
  assert.equal(workspace.parseRoute("/my-work", "?tab=due").tab, "due");
  assert.equal(workspace.parseRoute("/my-work", "?tab=bogus").tab, "focus");
  const detail = workspace.parseRoute("/tasks/0195a3c0-0000-7000-8000-000000000001", "?panel=1");
  assert.equal(detail.kind, "detail");
  assert.equal(detail.orgId, "0195a3c0-0000-7000-8000-000000000001");
  assert.equal(detail.panel, true);
  const key = workspace.parseRoute("/keys/EXP-1", "");
  assert.equal(key.kind, "key");
  assert.equal(key.key, "EXP-1");
  const encoded = workspace.parseRoute("/tasks/a%2Fb", "");
  assert.equal(encoded.orgId, "a/b");
  const search = workspace.parseRoute("/search", "?q=solar%20panels&scope=task");
  assert.equal(search.kind, "search");
  assert.equal(search.q, "solar panels");
  assert.equal(search.scope, "task");
  assert.equal(workspace.parseRoute("/views/local-1", "").kind, "saved-view");
  assert.equal(workspace.parseRoute("/views/unknown", "").viewId, "unknown");
  assert.equal(workspace.parseRoute("/tags/ops", "").kind, "tag");
  assert.equal(workspace.parseRoute("/conflicts", "").kind, "conflicts");
  assert.equal(workspace.parseRoute("/tags", "").kind, "placeholder");
  assert.equal(workspace.parseRoute("/tags", "").label, "Tags");
  assert.equal(workspace.parseRoute("/my-work", "?tab=due").search, "?tab=due");
  assert.equal(workspace.parseRoute("/my-work", "?tab=due").url, "/my-work?tab=due");
  assert.equal(workspace.parseRoute("/search", "q=solar").search, "?q=solar");
  assert.equal(
    workspace.updateUrlQuery("/my-work?tab=due", { filter: "state:TODO", q: null }),
    "/my-work?tab=due&filter=state%3ATODO"
  );
  assert.equal(workspace.parseRoute("/projects", "").kind, "placeholder");
  assert.equal(workspace.parseRoute("/settings", "").kind, "settings");
  assert.equal(workspace.parseRoute("/not-a-route", "").kind, "not-found");
  assert.equal(workspace.parseRoute("/tasks/", "").kind, "view");
  assert.equal(workspace.parseRoute("/tasks/a/b", "").kind, "not-found");
  assert.equal(workspace.idPath("a/b"), "/tasks/a%2Fb");
  assert.equal(workspace.keyPath("EXP 1"), "/keys/EXP%201");
});

test("saved view queries, built-in tabs, filters and display parameters match shared route contracts", () => {
  const tabs = workspace.builtinTabs();
  assert.deepEqual(
    tabs.map((entry) => [entry.id, entry.label, entry.route]),
    [
      ["inbox", "Triage", "/triage"],
      ["backlog", "Backlog", "/backlog"],
      ["outline", "Outline", "/outline"],
      ["list", "List", "/tasks"],
      ["board", "Board", "/board"],
    ]
  );
  const inboxSpec = workspace.routeQuerySpec(workspace.parseRoute("/triage", ""), []);
  assert.equal(inboxSpec.mode, "view");
  assert.equal(inboxSpec.viewId, "inbox");
  assert.equal(inboxSpec.label, "Triage");
  assert.equal(
    workspace.buildViewQueryParams(inboxSpec, { today: "2026-12-23", filter: "" }).view,
    "inbox"
  );
  assert.equal(
    workspace.buildViewQueryParams(inboxSpec, { today: "2026-12-23", filter: "" }).query,
    undefined
  );

  const filtered = workspace.buildViewQueryParams(inboxSpec, {
    today: "2026-12-23",
    filter: "Triage mail",
  });
  assert.equal(filtered.view, undefined);
  assert.equal(filtered.query, 'kind:task state:INBOX archived:false "Triage mail"');
  const clauseFilter = workspace.buildViewQueryParams(inboxSpec, {
    today: "2026-12-23",
    filter: "priority:A tag:ops",
  });
  assert.equal(clauseFilter.query, "kind:task state:INBOX archived:false priority:A tag:ops");

  const boardSpec = workspace.routeQuerySpec(workspace.parseRoute("/board", ""), []);
  assert.equal(boardSpec.layout, "board");
  assert.equal(workspace.buildViewQueryParams(boardSpec, { today: "2026-12-23" }).view, "board");

  const grouped = workspace.buildViewQueryParams(boardSpec, {
    today: "2026-12-23",
    display: { group: "state", sort: "deadline", direction: "desc" },
  });
  assert.equal(grouped.view, "board");
  assert.equal(grouped.group, "state");
  assert.equal(grouped.sort, "-deadline");
  assert.equal(grouped.today, "2026-12-23");

  const activeSpec = workspace.routeQuerySpec(workspace.parseRoute("/active", ""), []);
  assert.equal(activeSpec.mode, "query");
  assert.match(activeSpec.baseQuery, /state:TODO OR state:SOMEDAY/);
  const focusSpec = workspace.routeQuerySpec(workspace.parseRoute("/my-work", "?tab=focus"), []);
  assert.equal(focusSpec.derived, "focus");
  assert.match(focusSpec.baseQuery, /terminal:false/);
  assert.match(focusSpec.baseQuery, /NOT state:INBOX/);
  assert.equal(focusSpec.baseQuery.includes("state:DONE"), false);
  const dueSpec = workspace.routeQuerySpec(workspace.parseRoute("/my-work", "?tab=due"), []);
  assert.equal(dueSpec.derived, "due");
  assert.match(dueSpec.baseQuery, /terminal:false/);
  assert.match(dueSpec.baseQuery, /deadline:\+7d/);
  const waitingSpec = workspace.routeQuerySpec(workspace.parseRoute("/my-work", "?tab=waiting"), []);
  assert.match(waitingSpec.baseQuery, /terminal:false/);
  assert.match(waitingSpec.baseQuery, /state:WAITING/);
  const activitySpec = workspace.routeQuerySpec(workspace.parseRoute("/my-work", "?tab=activity"), []);
  assert.equal(activitySpec.mode, "activity");

  const tagSpec = workspace.routeQuerySpec(workspace.parseRoute("/tags/deep%20focus", ""), []);
  assert.equal(tagSpec.baseQuery, 'kind:task archived:false tag:"deep focus"');

  const saved = [
    {
      id: "local-1",
      label: "My review",
      query: "kind:task archived:false state:WAITING",
      layout: "list",
      sort: "deadline",
      direction: "asc",
    },
  ];
  const savedSpec = workspace.routeQuerySpec(workspace.parseRoute("/views/local-1", ""), saved);
  assert.equal(savedSpec.mode, "query");
  assert.equal(savedSpec.label, "My review");
  assert.equal(savedSpec.baseQuery, "kind:task archived:false state:WAITING");
  assert.equal(
    workspace.routeQuerySpec(workspace.parseRoute("/views/missing", ""), saved),
    null
  );
  assert.equal(
    workspace.routeQuerySpec(workspace.parseRoute("/views/board", ""), []).viewId,
    "board"
  );

  assert.equal(workspace.appendFilterToQuery('kind:task archived:false', 'state:INBOX'), "kind:task archived:false state:INBOX");
  assert.equal(workspace.appendFilterToQuery('kind:task archived:false', 'say "hi"'), 'kind:task archived:false "say \\"hi\\""');
  assert.equal(workspace.appendFilterToQuery("", "filter:(state:TODO OR state:ACTIVE)"), "filter:(state:TODO OR state:ACTIVE)");
  assert.equal(
    workspace.buildSearchParams({ query: "solar", scope: "task", today: "2026-12-23", limit: 50 }).query,
    "solar"
  );
  assert.equal(
    workspace.buildSearchParams({ query: "solar", scope: "task", today: "2026-12-23", limit: 50 }).scope,
    "task"
  );
});

test("display defaults preserve built-in ordering and expose disabled options with reasons", () => {
  const display = workspace.defaultDisplay();
  assert.equal(display.group, null);
  assert.equal(display.sort, null);
  assert.equal(display.direction, null);
  assert.equal(display.props.id, true);
  assert.equal(display.props.priority, true);
  assert.equal(display.props.deadline, true);
  assert.equal(display.props.labels, false);
  assert.equal(display.props.created, undefined);
  assert.equal(workspace.displayHasOverrides(display), false);
  assert.equal(workspace.displayHasOverrides({ ...display, group: "state" }), true);
  assert.equal(
    workspace.displayHasOverrides({ ...display, props: { ...display.props, labels: true } }),
    true
  );
  const normalized = workspace.normalizeDisplay({
    group: "project",
    sort: "created",
    direction: "sideways",
    props: { labels: true, bogus: true },
    countMode: "effort",
  });
  assert.equal(normalized.group, null);
  assert.equal(normalized.sort, null);
  assert.equal(normalized.direction, null);
  assert.equal(normalized.props.labels, true);
  assert.equal(normalized.props.bogus, undefined);
  assert.equal(normalized.countMode, "count");
  const disabled = workspace.DISABLED_DISPLAY_OPTIONS.map((entry) => entry.key);
  assert.ok(disabled.includes("effort"));
  assert.ok(disabled.includes("created"));
  assert.ok(disabled.includes("updated"));
  assert.ok(workspace.DISABLED_DISPLAY_OPTIONS.every((entry) => entry.reason.length > 10));
});

test("My Work focus grouping is deterministic, first-match and ordered", () => {
  const nodes = [
    { id: "overdue", keyword: "TODO", priority: "C", deadline: "<2026-12-20 Sun>", path: "a.org", byte_start: 1 },
    { id: "today", keyword: "ACTIVE", priority: "B", deadline: "<2026-12-23 Wed>", path: "a.org", byte_start: 2 },
    { id: "active", keyword: "ACTIVE", priority: "A", path: "a.org", byte_start: 3 },
    { id: "ready", keyword: "NEXT", priority: "B", path: "a.org", byte_start: 4 },
    { id: "waiting", keyword: "WAITING", priority: "A", path: "a.org", byte_start: 5 },
    { id: "unstarted", keyword: "TODO", priority: "B", path: "a.org", byte_start: 6 },
    { id: "upcoming", keyword: "TODO", priority: "A", deadline: "<2026-12-28 Tue>", path: "a.org", byte_start: 7 },
    { id: "future-scheduled", keyword: "NEXT", priority: "B", scheduled: "<2026-12-30 Wed>", path: "a.org", byte_start: 8 },
    { id: "someday", keyword: "SOMEDAY", priority: "C", path: "a.org", byte_start: 9 },
    { id: "intake", keyword: "INBOX", priority: "A", path: "a.org", byte_start: 10 },
    { id: "done", keyword: "DONE", priority: "A", path: "a.org", byte_start: 11 },
    { id: "cancelled", keyword: "CANCELLED", priority: "A", path: "a.org", byte_start: 12 },
    { id: "shipped", keyword: "SHIPPED", is_terminal: true, priority: "A", path: "a.org", byte_start: 13 },
    {
      id: "shipped-due",
      keyword: "SHIPPED",
      is_terminal: true,
      priority: "A",
      deadline: "<2026-12-20 Sun>",
      path: "a.org",
      byte_start: 14,
    },
  ];
  const groups = workspace.groupFocusNodes(nodes, "2026-12-23");
  assert.deepEqual(
    groups.map((group) => [group.label, group.nodes.map((node) => node.id)]),
    [
      ["Overdue", ["overdue"]],
      ["Due today", ["today"]],
      ["Active", ["active"]],
      ["Ready", ["ready"]],
      ["Upcoming", ["upcoming", "future-scheduled"]],
      ["Unstarted", ["unstarted"]],
      ["Waiting", ["waiting"]],
      ["Someday", ["someday"]],
    ]
  );
  assert.ok(groups.every((group) => group.nodes.length > 0));
  assert.equal(groups.some((group) => group.nodes.some((node) => node.id === "shipped")), false);
  assert.equal(groups.some((group) => group.nodes.some((node) => node.id === "shipped-due")), false);
  const due = workspace.groupDueNodes(nodes, "2026-12-23");
  assert.deepEqual(
    due.map((group) => group.label),
    ["Overdue", "Today", "Next 7 days"]
  );
  assert.equal(
    due.some((group) => group.nodes.some((node) => node.id === "shipped-due")),
    false
  );
});

test("detail mapping preserves the fixed 18-field order, relations, checklist, activity and truncation", () => {
  const detail = {
    node: {
      title: "Focus task",
      id: "task-focus",
      exp_key: "FOCUS-1",
      keyword: "TODO",
      is_terminal: false,
      priority: "A",
      tags: ["home", "local"],
      archived: true,
      parent_id: "proj-1",
      deadline: "<2026-12-24 Thu>",
      scheduled: "<2026-12-20 Sun 09:30>",
      energy: "high",
      epic: "Launch",
      path: "tasks.org",
      line: 14,
    },
    file: { path: "tasks.org", revision: "abcdef1234567890 " + "x" },
    location: { path: "tasks.org", line: 14, byte_start: 10, byte_end: 20 },
    body: { byte_start: 30, byte_end: 50, line_start: 15, line_end: 18 },
    tags: ["home", "local"],
    local_tags: ["local"],
    properties: [{ name: "EFFORT", value: "0:45", line: 16 }],
    planning: [{ kind: "deadline", timestamp: "<2026-12-24 Thu>" }],
    checklists: [
      { state: "checked", text: "- [X] Ship it", line: 20 },
      { state: "unchecked", text: "- [ ] Review it", line: 21 },
    ],
    relations: {
      outgoing: [
        {
          relationship: "depends_on",
          target_id: "goal-1",
          resolution: "resolved",
          targets: [{ id: "goal-1", exp_key: "G-1", title: "Goal" }],
        },
        { relationship: "related_to", target_id: "missing", resolution: "missing", targets: [] },
        {
          relationship: "duplicate_of",
          target_id: "dup-1",
          resolution: "ambiguous",
          targets: [{ id: "dup-1", title: "One" }, { id: "dup-1", title: "Two" }],
        },
      ],
      incoming: [
        {
          relationship: "depends_on",
          source_id: "dependent",
          source_title: "Dependent",
          source: { id: "dependent", title: "Dependent" },
        },
      ],
    },
    activity: [
      { kind: "closed", timestamp: "2026-12-21 12:00", text: "CLOSED: [2026-12-21]" },
      { kind: "state_log", timestamp: "2026-12-20 10:00", text: "State change" },
    ],
    activity_recorded: true,
    diagnostics: [
      {
        kind: "duplicate_key",
        path: "tasks.org",
        line: 3,
        byte_start: 1,
        byte_end: 2,
        message: "duplicate key FOCUS-1",
        guidance: "Every duplicate location is listed.",
      },
    ],
    truncated: true,
  };
  const model = workspace.detailToModel(detail, "2026-12-23");
  assert.deepEqual(
    model.propertiesList.map((row) => row.label),
    [
      "State",
      "Priority",
      "Project",
      "Milestone",
      "Cycle",
      "Labels",
      "Scheduled",
      "Deadline",
      "Effort",
      "Energy",
      "Parent",
      "Blocked by",
      "Blocking",
      "Duplicate of",
      "Duplicated by",
      "Related to",
      "Links & attachments",
      "Source & timestamps",
    ]
  );
  const byLabel = Object.fromEntries(model.propertiesList.map((row) => [row.label, row]));
  assert.equal(byLabel.Priority.value, "High");
  assert.equal(byLabel.Effort.value, "0:45");
  assert.equal(byLabel.Energy.value, "high");
  assert.equal(byLabel.Project.value, "Launch");
  assert.equal(byLabel.Cycle.disabledReason, "Cycle not configured");
  assert.equal(byLabel["Blocked by"].value, "G-1 Goal (goal-1)");
  assert.equal(byLabel["Duplicate of"].value, "ambiguous target dup-1 (2 locations)");
  assert.equal(byLabel["Related to"].value, "missing target missing");
  assert.equal(byLabel.Blocking.value, "Dependent (dependent)");
  assert.match(byLabel["Source & timestamps"].value, /tasks\.org:14/);
  assert.match(byLabel["Source & timestamps"].value, /truncated/);
  assert.deepEqual(model.inheritedTags, ["home"]);
  assert.equal(model.relations[0].label, "Blocked by");
  assert.equal(model.relations[0].items[0].title, "G-1 Goal (goal-1)");
  assert.deepEqual(model.activity.map((entry) => entry.when), ["2026-12-20 10:00", "2026-12-21 12:00"]);
  assert.equal(model.checklists.length, 2);
  assert.equal(model.checklists[0].checked, true);
  assert.equal(model.diagnostics.length, 1);
  assert.match(model.descriptionUnavailable, /Body text is not returned/);
  assert.match(model.descriptionUnavailable, /bytes 30–50/);
  const peek = workspace.peekModel(model);
  assert.equal(peek.key, "FOCUS-1");
  assert.ok(peek.properties.length > 0);
  assert.equal(peek.relations[0].value, "G-1 Goal (goal-1)");
});

test("search snippets highlight server byte ranges as text, including Unicode and invalid ranges", () => {
  const segments = workspace.byteSegments("Café solar ☀ solar", [
    { start: 6, end: 11 },
    { start: 16, end: 21 },
  ]);
  assert.deepEqual(segments, [
    { text: "Café ", highlight: false },
    { text: "solar", highlight: true },
    { text: " ☀ ", highlight: false },
    { text: "solar", highlight: true },
  ]);
  assert.deepEqual(workspace.byteSegments("abc", []), [{ text: "abc", highlight: false }]);
  assert.deepEqual(workspace.byteSegments("abc", [{ start: 50, end: 60 }]), [
    { text: "abc", highlight: false },
  ]);
  assert.deepEqual(workspace.byteSegments("abc", [{ start: 0, end: 2 }]), [
    { text: "ab", highlight: true },
    { text: "c", highlight: false },
  ]);
  const hit = workspace.hitModel({
    id: "task-1",
    exp_key: "T-1",
    title: "Solar panels",
    keyword: "ACTIVE",
    exact: "key",
    ambiguous: true,
    archived: true,
    path: "a.org",
    line: 4,
    snippets: [{ field: "title", text: "Solar panels", ranges: [{ start: 0, end: 5 }] }],
  });
  assert.equal(hit.firstField, "title");
  assert.equal(hit.ambiguous, true);
  assert.equal(hit.archived, true);
  assert.deepEqual(hit.firstSegments, [
    { text: "Solar", highlight: true },
    { text: " panels", highlight: false },
  ]);
});

test("saved view labels, capabilities, limits and diagnostics summaries validate inputs", () => {
  assert.equal(workspace.validateSavedViewLabel("  Review  ", []).label, "Review");
  assert.equal(workspace.validateSavedViewLabel("", []).ok, false);
  assert.equal(workspace.validateSavedViewLabel("x".repeat(81), []).ok, false);
  assert.equal(workspace.validateSavedViewLabel("Triage", []).ok, false);
  assert.equal(workspace.validateSavedViewLabel("review", [{ label: "Review" }]).ok, false);
  assert.equal(workspace.validateSavedViewLabel("Another", [{ label: "Review" }]).ok, true);
  assert.equal(
    workspace.capabilitiesSupportPaged({
      methods: ["view.query", "node.detail", "search.query"],
    }),
    true
  );
  assert.equal(workspace.capabilitiesSupportPaged({ methods: ["view.query"] }), false);
  assert.equal(workspace.capabilitiesSupportPaged({}), false);
  assert.equal(workspace.limitFrom({ limits: { view_page_default: 50 } }, "view_page_default", 20), 50);
  assert.equal(workspace.limitFrom({ limits: { view_page_default: 0 } }, "view_page_default", 20), 20);
  assert.equal(workspace.errorDetailText({ data: { start: 1, end: 4 } }), " (bytes 1–4)");
  const summary = workspace.diagnosticsSummary({
    count: 2,
    diagnostics: [
      { kind: "git_conflict_marker", path: "a.org", line: 3, message: "Git conflict marker", guidance: "Fix it." },
      { kind: "duplicate_id", path: "b.org", line: null, message: "duplicate ID", guidance: "Listed." },
    ],
  });
  assert.equal(summary.count, 2);
  assert.equal(summary.lines[0].location, "a.org:3");
  assert.equal(summary.lines[1].location, "b.org");
  assert.equal(workspace.responseNodes({ groups: [{ label: "TODO", nodes: [{ id: "a" }] }] }).length, 1);
  assert.equal(workspace.responseToSections({ nodes: [] }).length, 0);
  assert.equal(workspace.nodeToTaskModel({ id: "task-1", exp_key: "T-1", title: "Alpha", tags: ["ops"] }, true).rowState, "peek-current");
});

test("peek return selectors match managed IDs and require exact unmanaged source revision and span", () => {
  const files = [{ path: "a.org", revision: "rev-1" }];
  const first = { id: "same-title-1", title: "Duplicate", path: "a.org", byte_start: 10, byte_end: 40 };
  const second = { id: "same-title-2", title: "Duplicate", path: "a.org", byte_start: 50, byte_end: 80 };
  const firstSelector = workspace.nodeSelector(first, files);
  assert.equal(firstSelector.id, "same-title-1");
  assert.equal(workspace.nodeMatchesSelector(first, firstSelector, files), true);
  assert.equal(workspace.nodeMatchesSelector(second, firstSelector, files), false);
  assert.equal(workspace.nodeMatchesSelector({ ...second, id: "different", title: "Duplicate" }, firstSelector, files), false);

  const unmanaged = { id: null, title: "Loose line", path: "a.org", byte_start: 100, byte_end: 130 };
  const unmanagedSelector = workspace.nodeSelector(unmanaged, files);
  assert.equal(unmanagedSelector.sourceRevision, "rev-1");
  assert.equal(workspace.nodeMatchesSelector(unmanaged, unmanagedSelector, files), true);
  assert.equal(workspace.nodeMatchesSelector(unmanaged, unmanagedSelector, [{ path: "a.org", revision: "rev-2" }]), false);
  assert.equal(workspace.nodeMatchesSelector({ ...unmanaged, byte_end: 131 }, unmanagedSelector, files), false);
  assert.equal(workspace.nodeMatchesSelector({ ...unmanaged, id: "now-managed" }, unmanagedSelector, files), false);
  assert.equal(workspace.nodeMatchesSelector({ ...unmanaged, title: "Renamed line" }, unmanagedSelector, files), true);

  const entries = [
    { node: first },
    { node: second },
    { node: { ...second, id: "third" } },
  ];
  assert.equal(workspace.findEntryBySelector(entries, workspace.nodeSelector(second, files), files).node, second);
  assert.equal(workspace.neighborAfterRemoval(["a", "b", "c"], ["a", "c"], "b"), "c");
  assert.equal(workspace.neighborAfterRemoval(["a", "b", "c"], ["a", "b"], "c"), "b");
  assert.equal(workspace.neighborAfterRemoval(["a", "b", "c"], ["a"], "b"), "a");
  assert.equal(workspace.neighborAfterRemoval(["a", "b", "c"], [], "b"), null);
});

test("collapsed-key toggling retains the newest key at the 200-entry cap", () => {
  const initial = Array.from({ length: 200 }, (_, index) => `group:${index}`);
  let display = { ...workspace.defaultDisplay(), collapsed: initial };
  display = workspace.toggleCollapsed(display, "node:newest");
  assert.equal(display.collapsed.length, 200);
  assert.equal(display.collapsed[199], "node:newest");
  assert.equal(display.collapsed.includes("group:0"), false);
  assert.equal(display.collapsed.includes("group:199"), true);
  const removed = workspace.toggleCollapsed(display, "node:newest");
  assert.equal(removed.collapsed.length, 199);
  assert.equal(removed.collapsed.includes("node:newest"), false);
  const normalized = workspace.normalizeDisplay({ collapsed: initial.slice(0, 200) });
  assert.equal(normalized.collapsed.length, 200);
});

test("board rank helpers generate bounded ASCII alphanumeric ranks between neighbors", () => {
  assert.equal(workspace.validRank("A1"), true);
  assert.equal(workspace.validRank("bad-rank"), false);
  assert.equal(workspace.validRank(""), false);
  assert.equal(workspace.validRank("a".repeat(65)), false);
  assert.equal(workspace.rankBetween(null, null), "V");
  assert.equal(workspace.rankBetween("A", "C"), "B");
  assert.equal(workspace.rankBetween("A", "B"), "AV");
  assert.equal(workspace.rankBetween("A", null), "B");
  assert.equal(workspace.rankBetween("z", null), "zV");
  assert.equal(workspace.rankBetween(null, "A"), "5");
  assert.equal(workspace.rankBetween(null, "00"), "0");
  assert.equal(workspace.rankBetween(null, "0"), null);
  assert.equal(workspace.rankBetween("0", "00"), null);
  assert.equal(workspace.rankBetween("B", "A"), null);
  const normalized = workspace.normalizeRanks(4);
  assert.deepEqual(normalized, ["001024", "002048", "003072", "004096"]);
  for (let index = 1; index < normalized.length; index += 1) {
    assert.ok(normalized[index - 1] < normalized[index]);
  }
  assert.ok(normalized.every((rank) => workspace.validRank(rank)));
});

test("board move planner maps standard categories, checks custom states and handles filtered normalization", () => {
  const files = [
    {
      path: "a.org",
      revision: "rev-a",
      capture_state: "TODO",
      active_states: ["TODO", "NEXT", "ACTIVE", "WAITING"],
      terminal_states: ["DONE", "CANCELLED"],
      workflow_supported: true,
    },
    {
      path: "b.org",
      revision: "rev-b",
      active_states: ["OPEN"],
      terminal_states: ["DONE"],
      workflow_supported: true,
    },
  ];
  const columns = [
    {
      label: "TO DO",
      nodes: [
        { id: "a", path: "a.org", title: "Alpha", keyword: "TODO", is_terminal: false, rank: "A", byte_start: 0 },
        { id: "b", path: "a.org", title: "Beta", keyword: "TODO", is_terminal: false, rank: "C", byte_start: 50 },
      ],
    },
    { label: "IN PROGRESS", nodes: [] },
    { label: "WAITING", nodes: [] },
    {
      label: "COMPLETE",
      nodes: [
        { id: "c", path: "a.org", title: "Done", keyword: "DONE", is_terminal: true, rank: "M", byte_start: 100 },
      ],
    },
  ];
  const revisionForPath = (path) => (path === "a.org" ? "rev-a" : "rev-b");
  const moved = workspace.boardMovePlan({
    node: columns[0].nodes[0],
    columns,
    destinationLabel: "IN PROGRESS",
    insertionIndex: 0,
    files,
    viewNodes: columns.flatMap((column) => column.nodes),
    revisionForPath,
  });
  assert.equal(moved.kind, "move");
  assert.equal(moved.targetState, "NEXT");
  assert.equal(moved.stateChanged, true);
  assert.deepEqual(
    moved.commands.map((entry) => [entry.method, entry.params.state || entry.params.rank]),
    [
      ["node.set_workflow_state", "NEXT"],
      ["node.set_rank", "V"],
    ]
  );
  const reordered = workspace.boardMovePlan({
    node: columns[0].nodes[1],
    columns,
    destinationLabel: "TO DO",
    insertionIndex: 0,
    files,
    viewNodes: columns.flatMap((column) => column.nodes),
    revisionForPath,
  });
  assert.equal(reordered.kind, "move");
  assert.equal(reordered.stateChanged, false);
  assert.equal(reordered.commands.length, 1);
  assert.equal(reordered.commands[0].method, "node.set_rank");
  assert.equal(reordered.commands[0].params.rank, "5");
  const sameSlot = workspace.boardMovePlan({
    node: columns[0].nodes[0],
    columns,
    destinationLabel: "TO DO",
    insertionIndex: 0,
    files,
    viewNodes: columns.flatMap((column) => column.nodes),
    revisionForPath,
  });
  assert.equal(sameSlot.kind, "noop");

  const customColumns = [
    {
      label: "OPEN",
      nodes: [
        { id: "x", path: "b.org", title: "Open", keyword: "OPEN", is_terminal: false, rank: "A", byte_start: 0 },
      ],
    },
    { label: "WORK", nodes: [] },
  ];
  const undeclared = workspace.boardMovePlan({
    node: customColumns[0].nodes[0],
    columns: customColumns,
    destinationLabel: "WORK",
    insertionIndex: 0,
    files,
    viewNodes: customColumns[0].nodes,
    revisionForPath,
  });
  assert.equal(undeclared.kind, "disabled");
  assert.match(undeclared.reason, /b\.org declares workflow states OPEN, DONE/);
  const unmanaged = workspace.boardMovePlan({
    node: { ...customColumns[0].nodes[0], id: null },
    columns: customColumns,
    destinationLabel: "OPEN",
    insertionIndex: 0,
    files,
    viewNodes: customColumns[0].nodes,
    revisionForPath,
  });
  assert.equal(unmanaged.kind, "disabled");
  assert.match(unmanaged.reason, /no Org ID/);

  const duplicateColumns = [
    {
      label: "OPEN",
      nodes: [
        { id: "x", path: "b.org", title: "Open", keyword: "OPEN", is_terminal: false, rank: "A", byte_start: 0 },
        { id: "y", path: "b.org", title: "Second", keyword: "OPEN", is_terminal: false, rank: "A", byte_start: 50 },
        { id: "z", path: "b.org", title: "Third", keyword: "OPEN", is_terminal: false, rank: "A", byte_start: 100 },
      ],
    },
    { label: "WORK", nodes: [] },
  ];
  const filteredBlocked = workspace.boardMovePlan({
    node: duplicateColumns[0].nodes[2],
    columns: duplicateColumns,
    destinationLabel: "OPEN",
    insertionIndex: 1,
    files,
    viewNodes: duplicateColumns[0].nodes,
    filtered: true,
    revisionForPath,
  });
  assert.equal(filteredBlocked.kind, "disabled");
  assert.match(filteredBlocked.reason, /filtered or incomplete column/);
  const stateOnlyFiles = [
    {
      path: "b.org",
      revision: "rev-b",
      capture_state: null,
      active_states: ["OPEN", "WORK"],
      terminal_states: ["DONE"],
      workflow_supported: true,
    },
  ];
  const workNodes = [
    { id: "w", path: "b.org", title: "Work", keyword: "WORK", is_terminal: false, rank: "M", byte_start: 200 },
    { id: "v", path: "b.org", title: "Work Two", keyword: "WORK", is_terminal: false, rank: "M", byte_start: 250 },
  ];
  const stateOnly = workspace.boardMovePlan({
    node: duplicateColumns[0].nodes[0],
    columns: [
      { label: "OPEN", nodes: [duplicateColumns[0].nodes[0]] },
      { label: "WORK", nodes: workNodes },
    ],
    destinationLabel: "WORK",
    insertionIndex: 1,
    files: stateOnlyFiles,
    viewNodes: [duplicateColumns[0].nodes[0], ...workNodes],
    filtered: true,
    revisionForPath,
  });
  assert.equal(stateOnly.kind, "move");
  assert.equal(stateOnly.stateChanged, true);
  assert.equal(stateOnly.commands.length, 1);
  assert.equal(stateOnly.commands[0].method, "node.set_workflow_state");
  assert.match(stateOnly.rankSkippedReason, /only the state changed/);
  const nonManual = workspace.boardMovePlan({
    node: columns[0].nodes[1],
    columns,
    destinationLabel: "TO DO",
    insertionIndex: 0,
    files,
    viewNodes: columns.flatMap((column) => column.nodes),
    orderingNonManual: true,
    orderingLabel: "Priority",
    revisionForPath,
  });
  assert.equal(nonManual.kind, "disabled");
  assert.match(nonManual.reason, /Ordering is Priority/);
});

test("filtered flat board responses regroup into declared workflow or category columns", () => {
  const nodes = [
    { id: "a", path: "a.org", title: "Alpha", keyword: "OPEN", is_terminal: false, rank: "A", byte_start: 0 },
    { id: "b", path: "a.org", title: "Beta", keyword: "WORK", is_terminal: false, rank: "M", byte_start: 50 },
  ];
  const files = [
    {
      path: "a.org",
      revision: "rev-a",
      active_states: ["OPEN", "WORK"],
      terminal_states: ["SHIPPED"],
      workflow_supported: true,
    },
  ];
  const custom = workspace.boardSectionsForNodes([nodes[0]], files);
  assert.deepEqual(custom.map((section) => section.label), ["OPEN", "WORK", "SHIPPED"]);
  assert.deepEqual(custom.map((section) => section.nodes.length), [1, 0, 0]);
  const standardFiles = [
    {
      path: "a.org",
      revision: "rev-a",
      active_states: ["TODO", "NEXT"],
      terminal_states: ["DONE"],
      workflow_supported: true,
    },
  ];
  const standardNodes = [
    { id: "t", path: "a.org", title: "Todo", keyword: "TODO", is_terminal: false, rank: null, byte_start: 0 },
    { id: "n", path: "a.org", title: "Next", keyword: "NEXT", is_terminal: false, rank: null, byte_start: 50 },
  ];
  const standard = workspace.boardSectionsForNodes(standardNodes, standardFiles);
  assert.deepEqual(
    standard.map((section) => [section.label, section.nodes.map((node) => node.id)]),
    [
      ["TO DO", ["t"]],
      ["IN PROGRESS", ["n"]],
      ["WAITING", []],
      ["COMPLETE", []],
    ]
  );
});

test("filtered board regrouping keeps declared custom and mixed columns for zero results without guessing standard from empty files", () => {
  const customFiles = [
    {
      path: "a.org",
      revision: "rev-a",
      active_states: ["OPEN", "WORK"],
      terminal_states: ["SHIPPED"],
      workflow_supported: true,
    },
    {
      path: "b.org",
      revision: "rev-b",
      active_states: ["OPEN"],
      terminal_states: ["DONE"],
      workflow_supported: true,
    },
  ];
  const zeroCustom = workspace.boardSectionsForNodes([], customFiles);
  assert.deepEqual(
    zeroCustom.map((section) => [section.label, section.nodes.length]),
    [
      ["OPEN", 0],
      ["WORK", 0],
      ["SHIPPED", 0],
      ["DONE", 0],
    ]
  );
  const mixedFiles = [
    ...customFiles,
    {
      path: "c.org",
      revision: "rev-c",
      active_states: ["TODO", "NEXT"],
      terminal_states: ["DONE", "CANCELLED"],
      workflow_supported: true,
    },
  ];
  const zeroMixed = workspace.boardSectionsForNodes([], mixedFiles);
  assert.deepEqual(
    zeroMixed.map((section) => section.label),
    ["OPEN", "WORK", "SHIPPED", "DONE", "TODO", "NEXT", "CANCELLED"]
  );
  const noFiles = workspace.boardSectionsForNodes([], []);
  assert.deepEqual(noFiles, []);
  const nodesOnly = workspace.boardSectionsForNodes(
    [
      { id: "x", path: "a.org", title: "Loose", keyword: "CUSTOM", rank: "A", byte_start: 0 },
      { id: "y", path: "a.org", title: "No state", keyword: null, rank: null, byte_start: 50 },
    ],
    []
  );
  assert.deepEqual(
    nodesOnly.map((section) => [section.label, section.nodes.map((node) => node.id)]),
    [
      ["CUSTOM", ["x"]],
      ["NO STATE", ["y"]],
    ]
  );
});

test("legacy file metadata without terminal_states infers terminal states from path nodes for board validation", () => {
  const legacyFile = {
    path: "legacy.org",
    revision: "rev-legacy",
    capture_state: null,
    active_states: ["OPEN", "WORK"],
    workflow_supported: true,
  };
  const pathNodes = [
    { id: "open", path: "legacy.org", title: "Open", keyword: "OPEN", is_terminal: false, rank: "A", byte_start: 0 },
    { id: "done", path: "legacy.org", title: "Done", keyword: "SHIPPED", is_terminal: true, rank: "B", byte_start: 50 },
  ];
  const workflow = workspace.workflowStatesForFile(legacyFile, pathNodes);
  assert.equal(workflow.explicit, true);
  assert.equal(workflow.terminalKnown, false);
  assert.deepEqual(workflow.active, ["OPEN", "WORK"]);
  assert.deepEqual(workflow.terminal, ["SHIPPED"]);
  assert.deepEqual(workflow.states, ["OPEN", "WORK", "SHIPPED"]);
  const options = workspace.boardStateOptions(pathNodes[0], [legacyFile], pathNodes);
  assert.equal(options.ok, true);
  assert.deepEqual(options.states, ["OPEN", "WORK", "SHIPPED"]);
  const plan = workspace.boardMovePlan({
    node: pathNodes[0],
    columns: [
      { label: "OPEN", nodes: [pathNodes[0]] },
      { label: "SHIPPED", nodes: [pathNodes[1]] },
    ],
    destinationLabel: "SHIPPED",
    insertionIndex: 1,
    files: [legacyFile],
    viewNodes: pathNodes,
    revisionForPath: () => "rev-legacy",
  });
  assert.equal(plan.kind, "move");
  assert.equal(plan.targetState, "SHIPPED");
  assert.equal(plan.commands[0].method, "node.set_workflow_state");
  const standardLegacy = workspace.workflowStatesForFile(
    {
      path: "std.org",
      revision: "rev-std",
      active_states: ["TODO", "NEXT"],
      workflow_supported: true,
    },
    [{ id: "todo", path: "std.org", keyword: "TODO", is_terminal: false, rank: null, byte_start: 0 }]
  );
  assert.deepEqual(standardLegacy.states, ["TODO", "NEXT"]);
  const standardPlan = workspace.boardMovePlan({
    node: { id: "todo", path: "std.org", title: "Todo", keyword: "TODO", is_terminal: false, rank: null, byte_start: 0 },
    columns: [
      { label: "TO DO", nodes: [{ id: "todo", path: "std.org", title: "Todo", keyword: "TODO", is_terminal: false, rank: null, byte_start: 0 }] },
      { label: "IN PROGRESS", nodes: [] },
      { label: "WAITING", nodes: [] },
      { label: "COMPLETE", nodes: [] },
    ],
    destinationLabel: "IN PROGRESS",
    insertionIndex: 0,
    files: [
      {
        path: "std.org",
        revision: "rev-std",
        active_states: ["TODO", "NEXT"],
        workflow_supported: true,
      },
    ],
    viewNodes: [{ id: "todo", path: "std.org", keyword: "TODO", is_terminal: false, rank: null, byte_start: 0 }],
    revisionForPath: () => "rev-std",
  });
  assert.equal(standardPlan.kind, "move");
  assert.equal(standardPlan.targetState, "NEXT");
});

function sourceFixture() {
  const nodes = [
    {
      id: "task-1",
      exp_key: "T-1",
      title: "Alpha task",
      kind: "task",
      keyword: "TODO",
      is_terminal: false,
      priority: "A",
      tags: ["ops"],
      path: "work.org",
      line: 1,
      byte_start: 0,
      byte_end: 20,
      level: 1,
      archived: false,
      epic: "Work",
    },
    {
      id: "task-2",
      exp_key: "T-2",
      title: "Beta task",
      kind: "task",
      keyword: "DONE",
      is_terminal: true,
      priority: "B",
      tags: [],
      path: "work.org",
      line: 5,
      byte_start: 40,
      byte_end: 60,
      level: 1,
      archived: false,
      epic: "Work",
    },
  ];
  return {
    vault: "TestVault",
    snapshot_revision: "snap-1",
    today: "2026-12-23",
    editing: true,
    files: [{ path: "work.org", revision: "file-rev-1" }],
    nodes,
    views: [
      {
        id: "list",
        label: "List",
        query: "kind:task archived:false",
        layout: "list",
        sections: [{ label: null, items: [0, 1] }],
      },
    ],
    spec: {
      mode: "view",
      viewId: "list",
      label: "List",
      layout: "list",
      baseQuery: "kind:task archived:false",
      group: null,
      sort: null,
      direction: null,
    },
  };
}

function pagedCapabilities(overrides = {}) {
  return {
    vault: "TestVault",
    vault_id: "vault-test",
    editing: true,
    undo: true,
    methods: [
      "view.query",
      "node.detail",
      "search.query",
      "mutations.retry_scope",
      "node.edit_title",
      "node.set_priority",
      "node.complete",
      "node.reopen",
      "command.preview",
      "batch.apply",
      "inbox.capture",
      "node.set_workflow_state",
      "node.promote_subtree",
      "node.delete_subtree",
      "history.undo",
      "history.redo",
    ],
    limits: { view_page_default: 50 },
    ...overrides,
  };
}

function snapshotDetailFor(node, fixture) {
  return {
    vault: fixture.vault,
    node,
    file: fixture.files[0],
    location: { path: node.path, line: node.line, byte_start: node.byte_start, byte_end: node.byte_end, level: node.level },
    span: { byte_start: node.byte_start, byte_end: node.byte_end, subtree_byte_start: node.byte_start, subtree_byte_end: node.byte_end },
    body: { byte_start: node.byte_end, byte_end: node.byte_end, line_start: node.line, line_end: node.line, length_bytes: 0, text: "", editable: false, reason: "read-only" },
    tags: node.tags,
    local_tags: node.tags,
    inherited_tags: [],
    properties: [],
    planning: [],
    checklists: [],
    relations: { outgoing: [], incoming: [] },
    activity: [],
    activity_recorded: false,
    workflow: { supported: true, declaration: "#+TODO: TODO | DONE", active: ["TODO"], terminal: ["DONE"] },
    lifecycle: { habit: false, repeating: false },
    children: [],
    open_subtasks: 0,
    diagnostics: [],
    truncated: false,
  };
}

test("data source selects paged or snapshot reads from capabilities and compares one fixture", async () => {
  const fixture = sourceFixture();
  const calls = [];
  const paged = workspace.createDataSource({
    capabilities: pagedCapabilities(),
    rpc: async (method, params) => {
      calls.push({ method, params });
      if (method === "view.query") {
        return {
          label: "List",
          layout: "list",
          query: "kind:task archived:false",
          today: fixture.today,
          snapshot_revision: fixture.snapshot_revision,
          known_revision: fixture.snapshot_revision,
          files: fixture.files,
          total: fixture.nodes.length,
          returned: fixture.nodes.length,
          has_more: false,
          next_cursor: null,
          grouped: false,
          nodes: fixture.nodes,
        };
      }
      if (method === "node.detail") {
        const node = fixture.nodes.find((entry) => entry.id === params.id);
        return snapshotDetailFor(node, fixture);
      }
      if (method === "search.query") {
        return {
          query: params.query,
          scope: params.scope,
          today: fixture.today,
          snapshot_revision: fixture.snapshot_revision,
          files: fixture.files,
          total: 1,
          returned: 1,
          has_more: false,
          next_cursor: null,
          hits: [{ ...fixture.nodes[0], exact: null, ambiguous: false, matched_fields: ["title"], snippets: [] }],
        };
      }
      throw new Error(`unexpected ${method}`);
    },
  });
  const snapshotCaps = { methods: ["view.query", "node.detail"] };
  const snapshot = workspace.createDataSource({
    capabilities: snapshotCaps,
    snapshot: fixture,
    rpc: async () => {
      throw new Error("snapshot source must not call rpc");
    },
  });
  assert.equal(paged.mode, "paged");
  assert.equal(snapshot.mode, "snapshot");
  assert.equal(workspace.capabilitiesSupportPaged(pagedCapabilities({ methods: ["view.query", "node.detail"] })), false);

  const pagedView = await paged.readView(fixture.spec, { today: fixture.today, limit: 50 });
  const snapshotView = await snapshot.readView(fixture.spec, { today: fixture.today });
  assert.deepEqual(pagedView.nodes.map((node) => node.id), ["task-1", "task-2"]);
  assert.deepEqual(snapshotView.nodes.map((node) => node.id), ["task-1", "task-2"]);
  assert.equal(pagedView.layout, snapshotView.layout);
  assert.deepEqual(pagedView.sections, snapshotView.sections);
  assert.deepEqual(paged.nodes().map((node) => node.id), snapshot.nodes().map((node) => node.id));
  assert.deepEqual(paged.sections(), snapshot.sections());
  assert.equal(paged.layout(), snapshot.layout());

  const pagedDetail = workspace.detailToModel(await paged.readDetail({ id: "task-1" }), fixture.today);
  const snapshotDetail = workspace.detailToModel(await snapshot.readDetail({ id: "task-1" }), fixture.today);
  assert.equal(pagedDetail.title, snapshotDetail.title);
  assert.equal(pagedDetail.key, snapshotDetail.key);
  assert.equal(pagedDetail.priority, snapshotDetail.priority);

  const pagedSearch = await paged.search({ query: "Alpha", scope: "task", today: fixture.today, limit: 10 });
  const snapshotSearch = await snapshot.search({ query: "Alpha", scope: "task", today: fixture.today, limit: 10 });
  assert.equal(pagedSearch.total, 1);
  assert.equal(snapshotSearch.total, 1);
  assert.equal(pagedSearch.hits[0].id, snapshotSearch.hits[0].id);
  assert.deepEqual(calls.map((call) => call.method), ["view.query", "node.detail", "search.query"]);
  assert.equal(calls[0].params.view, "list");
  assert.equal(calls[0].params.today, fixture.today);

  assert.equal(paged.can("paged"), true);
  assert.equal(paged.can("write"), true);
  assert.equal(paged.can("structureMethod", "node.promote_subtree"), true);
  assert.equal(paged.can("treeMethod", "node.delete_subtree"), true);
  assert.equal(paged.can("complete"), true);
  assert.equal(paged.can("history", "undo"), true);
  assert.equal(snapshot.can("paged"), false);
  assert.equal(snapshot.can("pagedTitleEditing"), false);
  assert.equal(snapshot.can("complete"), false);
  assert.equal(snapshot.can("fields"), false);
  assert.equal(snapshot.can("bulk"), false);
  assert.equal(snapshot.can("treeMethod", "node.delete_subtree"), false);
  assert.equal(snapshot.can("editTitle"), true);
  assert.equal(snapshot.can("structure"), true);
  assert.equal(snapshot.can("write"), true);

  const readOnlySnapshot = workspace.createDataSource({
    capabilities: snapshotCaps,
    snapshot: { ...fixture, editing: false },
  });
  assert.equal(readOnlySnapshot.can("write"), false);
  assert.equal(readOnlySnapshot.can("editTitle"), false);
  assert.equal(readOnlySnapshot.can("structure"), false);
  assert.equal(readOnlySnapshot.can("captureAny"), false);
  assert.equal(readOnlySnapshot.can("board"), false);
});

test("data source paging, channel counters, generation and stale disposal guard every read", async () => {
  const fixture = sourceFixture();
  const pending = [];
  const source = workspace.createDataSource({
    capabilities: pagedCapabilities(),
    rpc: (method, params) => new Promise((resolve, reject) => {
      pending.push({ method, params, resolve, reject });
    }),
  });
  const firstView = source.readView({ view: "list", limit: 1 });
  const secondView = source.readView({ view: "list", limit: 1, cursor: "cursor-1" });
  assert.equal(pending.length, 2);
  assert.equal(pending[1].params.cursor, "cursor-1");
  pending[1].resolve({
    label: "List",
    layout: "list",
    query: "kind:task archived:false",
    today: fixture.today,
    snapshot_revision: fixture.snapshot_revision,
    files: fixture.files,
    total: 2,
    returned: 1,
    has_more: true,
    next_cursor: "cursor-2",
    grouped: false,
    nodes: [fixture.nodes[1]],
  });
  const secondResult = await secondView;
  assert.equal(secondResult.nextCursor, "cursor-2");
  assert.equal(secondResult.hasMore, true);
  assert.deepEqual(secondResult.nodes.map((node) => node.id), ["task-2"]);
  pending[0].resolve({
    label: "List",
    layout: "list",
    query: "kind:task archived:false",
    today: fixture.today,
    snapshot_revision: fixture.snapshot_revision,
    files: fixture.files,
    total: 2,
    returned: 1,
    has_more: false,
    next_cursor: null,
    grouped: false,
    nodes: [fixture.nodes[0]],
  });
  assert.equal(await firstView, null, "superseded view result is rejected");
  assert.equal(source.nodes()[0].id, "task-2");

  const detail = source.readDetail({ id: "task-1" });
  const search = source.search({ query: "Alpha", scope: "task" });
  assert.deepEqual(
    pending.slice(2).map((entry) => entry.method),
    ["node.detail", "search.query"]
  );
  pending.find((entry) => entry.method === "node.detail").resolve(snapshotDetailFor(fixture.nodes[0], fixture));
  pending.find((entry) => entry.method === "search.query").resolve({
    query: "Alpha",
    hits: [{ ...fixture.nodes[0], exact: null, ambiguous: false, matched_fields: ["title"], snippets: [] }],
    total: 1,
  });
  assert.equal((await detail).node.id, "task-1");
  assert.equal((await search).hits[0].id, "task-1");

  const stale = source.readView({ view: "list", limit: 1 });
  const beforeDispose = source.generation;
  source.dispose();
  assert.equal(source.generation, beforeDispose + 1);
  pending.find((entry) => entry.method === "view.query" && entry.params.limit === 1 && !entry.params.known_revision && !entry.params.cursor && entry !== pending[0]).resolve({
    label: "List",
    layout: "list",
    query: "kind:task archived:false",
    today: fixture.today,
    snapshot_revision: fixture.snapshot_revision,
    files: fixture.files,
    total: 1,
    returned: 1,
    has_more: false,
    next_cursor: null,
    grouped: false,
    nodes: [fixture.nodes[0]],
  });
  assert.equal(await stale, null, "disposed connection rejects pending reads");
  assert.equal(await source.readView({ view: "list" }), null);
});

test("data source propagates authentication, malformed and transport failures without changing source mode", async () => {
  const authError = Object.assign(new Error("authentication required"), { code: -32001 });
  const authSource = workspace.createDataSource({
    capabilities: pagedCapabilities(),
    rpc: async () => {
      throw authError;
    },
  });
  await assert.rejects(() => authSource.readView({ view: "list" }), (error) => error === authError);
  assert.equal(authSource.mode, "paged");

  const transportError = new TypeError("connection reset");
  const transportSource = workspace.createDataSource({
    capabilities: pagedCapabilities(),
    rpc: async () => {
      throw transportError;
    },
  });
  await assert.rejects(() => transportSource.readDetail({ id: "task-1" }), (error) => error === transportError);
  assert.equal(transportSource.mode, "paged");

  const malformed = workspace.createDataSource({
    capabilities: pagedCapabilities(),
    rpc: async () => ({ unexpected: true }),
  });
  await assert.rejects(
    () => malformed.readView({ view: "list" }),
    (error) => error.code === -32603 && error.code !== -32601 && error.data.malformed === true
  );
  await assert.rejects(
    () => malformed.readDetail({ id: "task-1" }),
    (error) => error.code === -32603 && error.data.malformed === true
  );
  await assert.rejects(
    () => malformed.search({ query: "Alpha" }),
    (error) => error.code === -32603 && error.data.malformed === true
  );
  assert.equal(malformed.mode, "paged");
});

test("snapshot readView honors limit and rejects unsupported query, filter, cursor, display and view modes", async () => {
  const fixture = sourceFixture();
  const source = workspace.createDataSource({
    capabilities: { methods: ["view.query", "node.detail"] },
    snapshot: fixture,
    rpc: async () => {
      throw new Error("snapshot source must not call rpc");
    },
  });
  const limited = await source.readView({ viewId: "list", mode: "view" }, { limit: 1 });
  assert.deepEqual(limited.nodes.map((node) => node.id), ["task-1"]);
  assert.equal(limited.total, 2);
  assert.equal(limited.returned, 1);
  assert.equal(limited.hasMore, true);

  const rejectsUnsupported = async (spec, settings, pattern) => {
    await assert.rejects(
      () => source.readView(spec, settings),
      (error) =>
        error.name === "SnapshotUnsupportedError" &&
        error.code === -32602 &&
        error.data.kind === "snapshot_unsupported" &&
        pattern.test(error.message)
    );
  };
  await rejectsUnsupported({ mode: "query", baseQuery: "kind:task archived:false" }, null, /mode "query"/);
  await rejectsUnsupported({ query: "kind:task archived:false" }, null, /ad-hoc queries/);
  await rejectsUnsupported({ viewId: "list", mode: "view" }, { filter: "priority:A" }, /filters/);
  await rejectsUnsupported({ view: "list" }, { cursor: "cursor-2" }, /cursor paging/);
  await rejectsUnsupported({ viewId: "list", mode: "view" }, { display: { group: "state" } }, /display/);
  await rejectsUnsupported({ viewId: "missing", mode: "view" }, null, /not present/);
});

test("search source accepts unchanged responses and detail targets prefer key over id", async () => {
  const fixture = sourceFixture();
  const calls = [];
  const source = workspace.createDataSource({
    capabilities: pagedCapabilities(),
    rpc: async (method, params) => {
      calls.push({ method, params });
      if (method === "search.query") {
        return {
          unchanged: true,
          snapshot_revision: "rev-9",
          known_revision: "rev-9",
          today: fixture.today,
        };
      }
      if (method === "node.detail") {
        const key = params.key;
        const node = key === "T-2" ? fixture.nodes[1] : fixture.nodes[0];
        return snapshotDetailFor(node, fixture);
      }
      throw new Error(`unexpected ${method}`);
    },
  });
  const search = await source.search({
    query: "Alpha",
    scope: "task",
    known_revision: "rev-9",
  });
  assert.equal(search.unchanged, true);
  assert.equal(search.snapshotRevision, "rev-9");
  assert.equal(search.knownRevision, "rev-9");
  assert.deepEqual(search.hits, []);
  assert.equal(calls[0].params.known_revision, "rev-9");

  const pagedDetail = await source.readDetail({ id: "task-1", key: "T-2" });
  assert.equal(pagedDetail.node.id, "task-2");
  assert.deepEqual(calls[1].params, { key: "T-2" });

  const snapshotSource = workspace.createDataSource({
    capabilities: { methods: ["view.query", "node.detail"] },
    snapshot: fixture,
  });
  const snapshotDetail = await snapshotSource.readDetail({ id: "task-1", key: "T-2" });
  assert.equal(snapshotDetail.node.id, "task-2");
});

test("paged method availability requires a runtime retry scope while snapshot behavior stays local", () => {
  let retryScope = null;
  const paged = workspace.createDataSource({
    capabilities: pagedCapabilities({
      methods: [
        ...pagedCapabilities().methods,
        "node.promote_subtree",
        "node.delete_subtree",
        "node.set_rank",
        "node.set_workflow_state",
      ],
    }),
    getRetryScope: () => retryScope,
  });
  assert.equal(paged.can("structureMethod", "node.promote_subtree"), false);
  assert.equal(paged.can("treeMethod", "node.delete_subtree"), false);
  assert.equal(paged.can("boardMethod", "node.set_rank"), false);
  retryScope = "scope-1";
  assert.equal(paged.can("structureMethod", "node.promote_subtree"), true);
  assert.equal(paged.can("treeMethod", "node.delete_subtree"), true);
  assert.equal(paged.can("boardMethod", "node.set_rank"), true);

  const fixture = sourceFixture();
  fixture.views[0].id = "list";
  const snapshot = workspace.createDataSource({
    capabilities: {
      methods: ["view.query", "node.detail", "mutations.retry_scope", "node.promote_subtree"],
    },
    snapshot: fixture,
    retryScope: false,
  });
  assert.equal(snapshot.can("structureMethod", "node.promote_subtree"), false);
  assert.equal(snapshot.can("editTitle"), false);
});
