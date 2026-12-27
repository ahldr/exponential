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
