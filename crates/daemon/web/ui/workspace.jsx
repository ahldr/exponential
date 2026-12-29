import { Match, Switch } from "solid-js";
import { ListView } from "./list-view.jsx";
import { BoardView } from "./board-view.jsx";
import { SearchView } from "./search-view.jsx";
import { SettingsView } from "./settings.jsx";
import { SavedViewNotFound, ViewsView } from "./views.jsx";
import { ConflictsView } from "./conflicts.jsx";
import { DetailSurface } from "./task-surface.jsx";
import { EmptyState, ErrorState } from "./states.jsx";

export function WorkspaceView(props) {
  const view = () => props.ui.workspaceView();
  const detail = () => props.ui.detail();
  const titleEditor = () => ({
    getModel: () => props.ui.inlineTitle(),
    getInert: () => Boolean(props.ui.shell().inert),
    onReload: () => props.actions.onTitleReload?.(),
    onCopyMine: () => props.actions.onTitleCopyMine?.(),
  });
  return (
    <Switch>
      <Match when={detail()}>
        <DetailSurface
          getModel={() => props.ui.detail()}
          titleEditor={titleEditor()}
        />
      </Match>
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
      <Match when={view() && view().surface === "empty"}>
        <EmptyState
          kind={view().kind}
          title={view().title}
          body={view().body}
          actionLabel={view().actionLabel}
          actionVariant={view().actionVariant}
          onAction={() => view().onAction?.()}
          secondaryLabel={view().secondaryLabel}
          onSecondary={() => view().onSecondary?.()}
        />
      </Match>
      <Match when={view() && view().surface === "error"}>
        <ErrorState
          title={view().title}
          reason={view().reason}
          details={view().details}
          retryLabel={view().retryLabel}
          onRetry={() => view().onRetry?.()}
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
