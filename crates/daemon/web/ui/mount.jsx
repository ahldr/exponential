import { render } from "solid-js/web";
import { UiRoot } from "./shell.jsx";

export function renderUi(ui, actions, host) {
  return render(() => <UiRoot ui={ui} actions={actions} />, host);
}
