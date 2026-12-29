import { render } from "solid-js/web";
import { ListView } from "../ui/list-view.jsx";

function fixtureRow(task, index, options) {
  const id = task.id !== undefined && task.id !== null ? String(task.id) : "";
  const title = typeof task.title === "string" ? task.title : "";
  const selected = Boolean(task.selected);
  return {
    identity: "fixture:" + (id || "row-" + index),
    nodeKey: "fixture\u0000" + index,
    nodeId: id,
    id: id || null,
    key: task.key || "",
    title,
    blankTitle: !title,
    keyword: task.keyword || "",
    isTerminal: Boolean(task.isTerminal),
    priority: task.priority || null,
    tags: Array.isArray(task.tags) ? task.tags.slice() : [],
    inheritedTags: Array.isArray(task.inheritedTags) ? task.inheritedTags.slice() : [],
    project: task.project || "",
    deadline: task.deadline || "",
    scheduled: task.scheduled || "",
    energy: task.energy || "",
    blocked: Boolean(task.blocked),
    subtaskProgress: task.subtaskProgress || null,
    selected,
    checked: selected,
    active: task.rowState === "peek-current",
    rowState: task.rowState || "rest",
    outlineLevel: 0,
    metaTitle: "",
    showKey: true,
    showPriority: true,
    fold: null,
    pending: false,
    pendingLabel: "",
    editing: false,
    dragging: false,
    slotHeight: 0,
    dropTarget: "",
    hasPeek: Boolean(options.actions),
    hasOverflow: Boolean(options.actions),
  };
}

export function renderFixtureList(doc, host, options) {
  const config = options || {};
  const groups = Array.isArray(config.groups)
    ? config.groups
    : [{ label: config.label || null, rows: config.rows || [] }];
  const rows = [];
  const sections = groups.map((group, sectionIndex) => {
    const rowIdentities = [];
    for (let index = 0; index < group.rows.length; index += 1) {
      const row = fixtureRow(group.rows[index], sectionIndex * 1000 + index, config);
      rows.push(row);
      rowIdentities.push(row.identity);
    }
    return {
      key: `fixture-section:${sectionIndex}:${group.label || ""}`,
      label: group.label === undefined ? null : group.label,
      count: group.count !== undefined ? group.count : group.rows.length,
      collapsed: false,
      rowIdentities,
    };
  });
  const model = {
    surface: "list",
    label: config.label || "Tasks",
    rows,
    sections,
    error: null,
    loadingState: false,
    emptyState: null,
    hasMore: false,
    returned: rows.length,
    total: rows.length,
    nextCursor: null,
    outlineNote: "",
  };
  const actions = {
    registerWorkspaceView() {},
    unregisterWorkspaceView() {},
    onRowButtonRef() {},
    onRowOpen() {},
    onRowToggleSelect() {},
    onRowFold() {},
    onRowPeek() {},
    onRowOverflow() {},
    onRowKeyDown() {},
    onRowDragStart() {},
    onGroupFold() {},
    onListLoadMore() {},
    onListViewAction() {},
    onListViewRetry() {},
    onTitleReload() {},
    onTitleCopyMine() {},
  };
  const ui = {
    document: doc,
    window: doc.defaultView,
    shell: () => ({ inert: false }),
  };
  return render(
    () => (
      <ListView
        ui={ui}
        actions={actions}
        getModel={() => model}
        getInlineTitle={() => null}
        getInert={() => false}
      />
    ),
    host
  );
}
