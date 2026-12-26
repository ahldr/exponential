# 0004. Prototype an immediate-mode GUI

**Status:** Superseded by [0015](0015-web-first-local-frontend.md)

## Context

The desktop experience should have Linear's dense lists and fast keyboard
interaction, with a restrained terminal-inspired visual style. The main risks
are text input, accessibility and touch rather than drawing a board.

## Decision

Prototype `egui` with `eframe` and `wgpu` on macOS and in the local browser.
Keep durable selection, focus and edit buffers keyed by item identity outside
transient widgets. Prefer compact rows, near-black surfaces, subtle dividers,
monospace metadata, readable prose and clearly visible focus and mode states.
Use text or shape as well as color to convey status.

Use a copy of the project backlog and a larger generated outline. Measure input
latency, frame time during scrolling and idle CPU usage. Try editing multiline
text with an IME, using a screen reader and retaining focus after a refile.
Test browser keyboard conflicts and clipboard access.

## Alternatives and consequences

Adopt the prototype only if the core workflows work without a mouse and input
and accessibility checks pass. Otherwise compare native or DOM-based views
before investing in custom widgets. Evaluate Android separately on a device:
test touch selection, scrolling, soft keyboard, TalkBack and activity resume.
Prefer a native Kotlin/Compose shell over a compromised mobile editor if needed.
