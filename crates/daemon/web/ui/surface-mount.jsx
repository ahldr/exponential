import { render } from "solid-js/web";
import { DetailSurface, PeekSurface } from "./task-surface.jsx";
import { withDocumentWindow } from "./globals.js";

function mountSurface(container, component, getModel) {
  const doc = container.ownerDocument;
  const win = doc ? doc.defaultView : null;
  return withDocumentWindow(doc, win, () => render(() => component(getModel), container));
}

export function mountDetailSurface(container, getModel) {
  return mountSurface(container, (read) => <DetailSurface getModel={read} />, getModel);
}

export function mountPeekSurface(container, getModel) {
  return mountSurface(container, (read) => <PeekSurface getModel={read} />, getModel);
}

export function mountTaskSurfaceFixture(container, kind, model) {
  const read = () => model;
  return kind === "peek"
    ? mountPeekSurface(container, read)
    : mountDetailSurface(container, read);
}
