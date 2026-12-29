import { Show, createEffect, onCleanup } from "solid-js";
import Signals from "../signals.js";

const { normalizeState, normalizePriority, tagColor } = Signals;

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

export function StatusGlyph(props) {
  const state = () => normalizeState(props.state || {});
  return (
    <span
      class={"exp-status-glyph" + (props.className ? " " + props.className : "")}
      data-kind={state().kind}
      data-size={String(props.size || 14)}
      role="img"
      aria-label={"State: " + (state().keyword || state().label)}
    >
      <Icon name={"glyph-" + state().kind} size={Number(props.size) === 16 ? 16 : 14} />
    </span>
  );
}

export function PriorityGlyph(props) {
  const priority = () => normalizePriority(props.priority);
  return (
    <span
      class={"exp-priority-glyph" + (props.className ? " " + props.className : "")}
      data-level={priority().level}
      data-size={String(props.size || 14)}
      role="img"
      aria-label={"Priority: " + priority().label}
    >
      <Icon name={"glyph-priority-" + priority().level} size={14} />
    </span>
  );
}

export function TagPill(props) {
  const name = () => String(props.tag || "");
  const color = () => tagColor(name());
  return (
    <span
      class="exp-label"
      data-label-color={color()}
      aria-label={
        "Tag " + name() +
        (props.inherited
          ? " (inherited" + (props.source ? " from " + props.source : "") + ")"
          : "")
      }
      title={props.inherited ? (props.source ? "Inherited from " + props.source : "Inherited tag") : undefined}
    >
      <span class="exp-label-dot" aria-hidden="true" />
      <span class="exp-label-text">{"#" + name()}</span>
      <Show when={props.inherited}>
        <Icon name="lock" size={12} className="exp-label-lock" />
      </Show>
    </span>
  );
}

export function ProgressRing(props) {
  const max = () => Math.max(0, Number(props.total) || 0);
  const value = () => Math.min(max(), Math.max(0, Number(props.completed) || 0));
  const percent = () => (max() > 0 ? Math.round((value() / max()) * 100) : 0);
  return (
    <span
      class={"exp-progress exp-progress-ring" + (props.className ? " " + props.className : "")}
      role="progressbar"
      aria-valuemin="0"
      aria-valuemax={String(max())}
      aria-valuenow={String(value())}
      aria-label={props.label || value() + " of " + max() + " complete"}
      data-complete={max() > 0 && value() >= max() ? "true" : "false"}
    >
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <circle class="exp-progress-ring-track" cx="8" cy="8" r="5.25" />
        <circle
          class="exp-progress-ring-fill"
          cx="8"
          cy="8"
          r="5.25"
          pathLength="100"
          stroke-dasharray={percent() + " 100"}
        />
      </svg>
      <Show when={props.text !== false}>
        <span class="exp-progress-text">{value() + "/" + max()}</span>
      </Show>
    </span>
  );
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
