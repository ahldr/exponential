import { render } from "solid-js/web";
import { BoardView } from "../ui/board-view.jsx";

function fixtureRow(task, index) {
  const id = task.id !== undefined && task.id !== null ? String(task.id) : "";
  const title = typeof task.title === "string" ? task.title : "";
  const selected = Boolean(task.selected);
  return {
    identity: "fixture:" + (id || "card-" + index),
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
    effort: task.effort || "",
    blocked: Boolean(task.blocked),
    subtaskProgress: task.subtaskProgress || null,
    selected,
    checked: selected,
    active: task.rowState === "peek-current",
    rowState: task.rowState || "rest",
    showState: false,
    pending: false,
    pendingLabel: "",
    pendingKind: "",
    editing: false,
    dragging: false,
    slotHeight: 0,
    draggable: false,
    hasPeek: false,
    hasOverflow: false,
  };
}

export function renderFixtureBoard(doc, host, options = {}) {
  const config = options || {};
  const groups = Array.isArray(config.groups) ? config.groups : [];
  const rows = [];
  const sections = groups.map((group, sectionIndex) => {
    const rowIdentities = [];
    const tasks = Array.isArray(group.rows) ? group.rows : [];
    for (let index = 0; index < tasks.length; index += 1) {
      const row = fixtureRow(tasks[index], sectionIndex * 100 + index);
      rows.push(row);
      rowIdentities.push(row.identity);
    }
    return {
      key: `fixture-column:${sectionIndex}:${group.label || ""}`,
      label: group.label || "Tasks",
      state: group.state || null,
      count: group.count !== undefined ? group.count : tasks.length,
      collapsed: false,
      rowIdentities,
      dropTarget: false,
      dropInsertionIndex: null,
      indicator: { visible: false },
    };
  });
  const model = {
    surface: "board",
    label: config.label || "Board",
    rows,
    sections,
    error: null,
    loadingState: false,
    emptyState: null,
    hasMore: false,
    returned: rows.length,
    total: rows.length,
    nextCursor: null,
  };
  const actions = {
    onRowButtonRef() {},
    onRowOpen() {},
    onRowToggleSelect() {},
    onRowPeek() {},
    onRowDragStart() {},
    onBoardCardDragStart() {},
    onListViewAction() {},
    onListViewRetry() {},
    onListLoadMore() {},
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
      <BoardView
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
