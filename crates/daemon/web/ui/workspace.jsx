import { Show } from "solid-js";
import { ListView } from "./list-view.jsx";
import { SearchView } from "./search-view.jsx";

export function WorkspaceView(props) {
  const view = () => props.ui.workspaceView();
  return (
    <Show when={view()}>
      {(current) => (
        <Show
          when={current().surface === "search"}
          fallback={
            <ListView
              ui={props.ui}
              actions={props.actions}
              getModel={() => props.ui.workspaceView() || {}}
              getInlineTitle={() => props.ui.inlineTitle()}
              getInert={() => Boolean(props.ui.shell().inert)}
            />
          }
        >
          <SearchView
            ui={props.ui}
            actions={props.actions}
            getModel={() => props.ui.workspaceView() || {}}
          />
        </Show>
      )}
    </Show>
  );
}
