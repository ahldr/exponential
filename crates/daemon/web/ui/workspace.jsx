import { Match, Switch } from "solid-js";
import { ListView } from "./list-view.jsx";
import { BoardView } from "./board-view.jsx";
import { SearchView } from "./search-view.jsx";
import { SettingsView } from "./settings.jsx";
import { SavedViewNotFound, ViewsView } from "./views.jsx";
import { ConflictsView } from "./conflicts.jsx";

export function WorkspaceView(props) {
  const view = () => props.ui.workspaceView();
  return (
    <Switch>
      <Match when={view() && view().surface === "search"}>
        <SearchView
          ui={props.ui}
          actions={props.actions}
          getModel={() => props.ui.workspaceView() || {}}
        />
      </Match>
      <Match when={view() && view().surface === "board"}>
        <BoardView
          ui={props.ui}
          actions={props.actions}
          getModel={() => props.ui.workspaceView() || {}}
          getInlineTitle={() => props.ui.inlineTitle()}
          getInert={() => Boolean(props.ui.shell().inert)}
        />
      </Match>
      <Match when={view() && view().surface === "settings"}>
        <SettingsView
          actions={props.actions}
          getModel={() => props.ui.workspaceView() || {}}
        />
      </Match>
      <Match when={view() && view().surface === "views"}>
        <ViewsView
          actions={props.actions}
          getModel={() => props.ui.workspaceView() || {}}
        />
      </Match>
      <Match when={view() && view().surface === "saved-view-not-found"}>
        <SavedViewNotFound
          actions={props.actions}
          reason={view().reason || ""}
        />
      </Match>
      <Match when={view() && view().surface === "conflicts"}>
        <ConflictsView
          actions={props.actions}
          getModel={() => props.ui.workspaceView() || {}}
        />
      </Match>
      <Match when={view() && view().surface !== "search"}>
        <ListView
          ui={props.ui}
          actions={props.actions}
          getModel={() => props.ui.workspaceView() || {}}
          getInlineTitle={() => props.ui.inlineTitle()}
          getInert={() => Boolean(props.ui.shell().inert)}
        />
      </Match>
    </Switch>
  );
}
