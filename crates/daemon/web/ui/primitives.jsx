import { createEffect, onCleanup } from "solid-js";

export function applyInert(node, inert) {
  if (!node) return;
  if (inert) {
    if (typeof node.setAttribute === "function") {
      node.setAttribute("inert", "");
      node.setAttribute("aria-hidden", "true");
    }
    node.inert = true;
  } else {
    if (typeof node.removeAttribute === "function") {
      node.removeAttribute("inert");
      node.removeAttribute("aria-hidden");
    } else if (node.attributes && typeof node.attributes.delete === "function") {
      node.attributes.delete("inert");
      node.attributes.delete("aria-hidden");
    }
    node.inert = false;
  }
}

export function createInertBinder(active) {
  const nodes = new Set();
  createEffect(() => {
    const value = Boolean(active());
    for (const node of nodes) applyInert(node, value);
  });
  onCleanup(() => nodes.clear());
  return (node) => {
    if (!node) return node;
    nodes.add(node);
    applyInert(node, Boolean(active()));
    return node;
  };
}

export function Icon(props) {
  const size = () => {
    const requested = Number(props.size || 16);
    return [12, 14, 16, 18, 20, 24].includes(requested) ? requested : 16;
  };
  return (
    <svg
      class={"exp-icon" + (props.className ? " " + props.className : "")}
      viewBox={props.name === "mark" ? "0 0 24 24" : "0 0 16 16"}
      width={size()}
      height={size()}
      aria-hidden="true"
      focusable="false"
    >
      <use href={props.name.startsWith("glyph-") ? "#" + props.name : "#i-" + props.name} />
    </svg>
  );
}

export function Kbd(props) {
  return (
    <kbd
      class={"exp-kbd" + (props.className ? " " + props.className : "")}
      aria-hidden={props.ariaHidden ? "true" : undefined}
    >
      {props.label}
    </kbd>
  );
}
