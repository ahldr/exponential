# Agent UI verification with native input

Exponential tests headless UI behavior in `crates/gui` with `egui_kittest` and
AccessKit queries (Tier 3 in [AGENTS.md](../AGENTS.md)). That catches command
dispatch, mode transitions, selection invariants and accessibility tree
structure quickly and deterministically, without a display or GPU.

Headless tests do not cover the native boundary: `winit` event translation,
`wgpu` rendering, HiDPI scaling, trackpad scroll phases, system IME
composition, clipboard integration, focus restoration or live
`accesskit_macos` exposure. Those checks are needed for last-step verification
of native changes (such as `GUI-3`, `GUI-4`, `MAC-1`–`MAC-3` and `WEB-4`).

This document compares how coding agents can exercise real windows with real
OS input and outlines the macOS, `winit` and `egui` constraints that shape a
reliable verification harness.

## Input fidelity layers on macOS

Programmatic input can enter macOS at four layers. Only the bottom two
exercise the real `WindowServer` → `NSEvent` → `winit` → `egui` pipeline:

| Layer | Mechanism | What it verifies | What it misses or requires |
| --- | --- | --- | --- |
| In-process | `egui_kittest` (current Tier 3) | Commands, modes, layout logic, AccessKit structure | Bypasses `winit`, `NSEvent`, `wgpu`, IME, clipboard and native focus |
| Accessibility actions | `AXUIElementPerformAction`, `AXUIElementSetAttributeValue` | Confirms `accesskit_macos` exposes live macOS accessibility nodes | Bypasses keyboard, pointer, scroll and IME event pipelines |
| Quartz synthetic events | `CGEventPost` (`kCGHIDEventTap` or `CGEventPostToPid`) | Real `WindowServer` → `NSEvent` → `winit` → `egui` input, clicks, continuous trackpad scroll, dead keys and IME | Requires TCC permissions; foreground mode takes over host focus and cursor |
| Virtual HID driver | DriverKit `.dext` (e.g. Karabiner VirtualHIDDevice) | Indistinguishable from physical hardware, including Secure Input fields | Requires signed System Extension approval and a root daemon; unnecessary for Exponential |

For Exponential's desktop prototype, **Quartz `CGEvent` injection paired with
`AXUIElement` inspection and `ScreenCaptureKit` window capture** covers the
native boundary without driver-level complexity.

## Offscreen GPU screenshots as a middle layer

`crates/gui/Cargo.toml` currently enables `egui_kittest` with
`default-features = false` (no pixel renderer). Enabling `egui_kittest`'s
`wgpu` rendering support adds an intermediate check: tests drive `egui`
headlessly and render real `wgpu` frames to PNGs that an agent can inspect or
diff against baselines.

Offscreen `wgpu` rendering verifies layout, typography, contrast, truncation
and visual focus states without desktop interference, TCC permissions or
serialization across parallel worktrees. It still bypasses `winit`, native
windowing, trackpad phases and macOS IMEs, so it complements rather than
replaces live-window verification.

## Approaches for live macOS window verification

### 1. Peekaboo (CLI and MCP server)

Peekaboo is a native Swift CLI and MCP server built for agent desktop
verification on macOS:

- Captures specific windows via `ScreenCaptureKit` at Retina resolution
  without raising the window.
- Queries `AXUIElement` to return a labeled map of live UI elements and
  bounds.
- Dispatches clicks, typing, hotkeys and scroll events via `CGEvent`,
  defaulting to background delivery (`CGEventPostToPid`) with a
  `--foreground` flag for active-window input.

It is the fastest way to trial live verification against `just run`. Its
limits for Exponential are that background `CGEventPostToPid` interacts poorly
with `winit` (see below), and it does not target macOS-specific trackpad
momentum phases or programmatic IME switching.

### 2. A small repo-owned Swift driver

A small Swift CLI built solely on Apple frameworks (`CoreGraphics`,
`ApplicationServices`, `Carbon/HIToolbox`, `ScreenCaptureKit`) can target the
exact native contracts in [ADR 0004](adr/0004-immediate-mode-gui.md) and
[ADR 0005](adr/0005-command-driven-interaction.md):

- **Process and window scoping:** Launch `exponential-gui --vault <temp-dir>`
  and resolve its `CGWindowID` and window bounds via
  `CGWindowListCopyWindowInfo`. Never point verification at a personal vault.
- **Accessibility dump:** Query `AXUIElement` for roles, labels, focus and
  bounding boxes to verify `accesskit_macos` parity.
- **Keyboard, pointer and drag input:** Post `CGEvent`s to `kCGHIDEventTap`
  using window-relative coordinates converted to global Quartz points.
- **Continuous trackpad scrolling:** Construct events with
  `CGEventCreateScrollWheelEvent2` using `kCGScrollEventUnitPixel`,
  `kCGScrollWheelEventIsContinuous = 1` and scroll/momentum phase fields so
  `winit` emits `MouseScrollDelta::PixelDelta` with gesture phases rather than
  notched mouse-wheel ticks.
- **Dead keys and IME composition:** Switch input sources with
  `TISSelectInputSource` (for example US International dead keys or Japanese
  Kotoeri) and post paced virtual keycodes (`CGKeyCode`) so
  `NSTextInputContext` enters genuine marked-text composition.
- **Window capture:** Save PNGs of the target window via `ScreenCaptureKit` or
  `screencapture -l <window_id>` for direct visual inspection.

### 3. Isolated macOS VMs via Tart or Lume

Running `CGEventPost(kCGHIDEventTap)` on the developer's host desktop has two
practical problems: it hijacks focus and the pointer during each check
(blocking interactive work and parallel agents), and granting host-wide
Accessibility and event-injection permissions to an agent exposes every other
open application.

On Apple Silicon, **Tart** or **Lume** (both built on Apple's
`Virtualization.framework`) isolate live verification inside ephemeral macOS
guests:

- **Metal and `wgpu` support:** Apple's paravirtualized graphics device
  exposes Metal inside macOS guests, allowing `eframe` + `wgpu` to render
  real windows without an attached physical display (`tart run --no-graphics`).
- **Pre-granted TCC state:** Accessibility and Screen Recording permissions
  are granted once in a golden base image. Each run clones the image, copies
  in the built binary and a temporary vault fixture, runs the verifier over
  `tart exec` or SSH with full foreground `kCGHIDEventTap` input, retrieves
  screenshots and AX output, and deletes the clone.
- **No host exposure:** The host desktop, pointer, clipboard, credentials and
  personal vault remain untouched.

Operational constraints to plan for:

- A golden macOS image requires roughly 30–50 GB of disk space.
- Apple's virtualization rules limit a host to two concurrent macOS VMs.
- macOS Sequoia and later require an unlocked host `login.keychain` before
  starting headless VMs over SSH.

### 4. XCUITest

`XCUIApplication` supports macOS native apps through the Accessibility tree,
but requires an Xcode project and UI test target wrapper around the Cargo
binary and still falls back to `CGEvent` for fine-grained trackpad phases and
IME composition. It adds build-system weight without solving the hard parts
for a Rust/eframe workspace.

## macOS, `winit` and `egui` caveats

Any host or VM verification harness for `exponential-gui` must account for
six platform behaviors:

1. **Background `CGEventPostToPid` is unreliable with `winit` + `egui`.**
   `eframe` idles when unfocused (`ControlFlow::Wait`), and macOS throttles
   background event loops and drops mouse/hover events for occluded or
   unfocused windows. True last-step verification should activate the target
   window (`NSRunningApplication.activate`) and post foreground events.
2. **`accesskit_macos` activates lazily.**
   `eframe` 0.31 does not populate the macOS accessibility tree until an
   assistive client queries the window root. A verifier must send an initial
   `AXUIElement` query and wait for a frame redraw before asserting on nodes.
3. **`CGEventKeyboardSetUnicodeString` bypasses IME composition.**
   Attaching a Unicode string directly to a `CGEvent` injects committed
   characters without going through `NSTextInputContext`. Verifying that Vim
   shortcuts stay suppressed during composition requires switching input
   sources via `TISSelectInputSource`, posting raw virtual keycodes with
   explicit modifier flags, and pausing roughly 50–100 ms between steps so the
   IME processes asynchronous composition state.
4. **Coordinate spaces differ across macOS APIs.**
   Quartz `CGEvent` positions use top-left global display points, AppKit
   `NSWindow` frames use bottom-left global points, and `winit`/`egui` operate
   in window-local logical or physical pixels. Translate coordinates from the
   live window frame and backing scale factor rather than hardcoding positions.
5. **Host sandbox and TCC boundaries.**
   On the host Mac, `ScreenCaptureKit`, `AXUIElement` and `CGEvent` require
   running outside `sandbox-exec` with Accessibility and Screen Recording
   granted to the host terminal or MCP runner. Inside a Tart/Lume VM, the
   host remains unprivileged and only needs `tart exec` or SSH access to the
   guest.
6. **VoiceOver speech remains a manual check.**
   `AXUIElement` verifies the accessibility tree, roles, labels and focus
   exposed to macOS, which catches most structural regressions, but does not
   prove VoiceOver's live spoken navigation or cursor announcements end to end.

## Other target platforms

- **Browser (`WEB-4`):** Playwright (or Playwright MCP) drives a real browser
  headlessly with native keyboard dispatch, clipboard checks, accessibility
  snapshots and screenshots, with no host desktop interference.
- **Android (`EXP_REQUIRES: android`):** `adb` paired with Maestro
  (`maestro mcp`) or `@mobilenext/mobile-mcp` against an emulator or attached
  device provides touch and scroll injection, UIAutomator hierarchy dumps,
  soft-keyboard input and screenshots.

## Recommended progression for Exponential

1. **Keep Tier 3 (`egui_kittest`) as the default workspace gate.** Preserve
   fast headless command, mode and AccessKit tests in `cargo test`.
2. **Add opt-in offscreen `wgpu` screenshots if visual drift becomes frequent.**
   This gives agents pixel feedback in normal worktrees without needing host
   GUI permissions.
3. **Start live macOS verification on host with a strict single-agent lock.**
   Trial Peekaboo or a small repo-owned Swift driver against a temporary vault
   copy for `EXP_REQUIRES: mac` tasks, accepting brief focus takeover only at
   the last-step verification gate.
4. **Move the same driver into a Tart golden macOS VM for unattended use.**
   Once last-step macOS verification runs routinely, executing the driver
   inside an ephemeral VM removes host focus theft, eliminates host-wide TCC
   exposure for agents and allows reliable foreground `CGEvent` and IME
   testing alongside normal desktop work.
