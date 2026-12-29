import { render } from "solid-js/web";
import { DetailSurface, PeekSurface } from "../ui/task-surface.jsx";

export function renderFixtureDetail(host, model) {
  return render(
    () => <DetailSurface getModel={() => model} titleEditor={null} />,
    host
  );
}

export function renderFixturePeek(host, model) {
  return render(
    () => <PeekSurface getModel={() => model} titleEditor={null} />,
    host
  );
}
