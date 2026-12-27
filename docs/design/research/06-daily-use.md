# What makes a personal workspace feel responsive?

The original inventory describes many controls. The harder test is whether I can check one fact, do something about it and keep reading. Compare the [layout study](../reading-room.html) with the [interaction criteria](../../frontend-design.md#29-daily-use-and-visual-direction). The study uses invented tasks and bundled fonts. It illustrates the reading surface and sheet only. Its summary elements toggle the sample sheets. Product clicks still open detail.

## Visual hierarchy

Linear describes bringing tabs, sidebar, headers and panels into alignment across many states. Its launch notes call out a denser Inbox with stronger contrast. Density and emphasis can change independently. [Redesign process](https://linear.app/now/how-we-redesigned-the-linear-ui) · [Release examples](https://linear.app/changelog/2024-03-20-new-linear-ui)

In Exponential, the first place to subtract is the header. In crates/daemon/web/index.html the workspace offers view search, layout, filtering, display, save, panel toggle and two exports alongside query and mode indicators. At a glance, exporting competes with reading. Preserve the Plex faces and flat canvas in app.css. Spend contrast on the active title and the one place a key will act. Use alignment for repeated structure. A second border around every property adds another shape to scan at every row. Compare a five-item list with the same five items embedded in a full page. Short lists can end in open space.

Linear uses contextual menus to teach shortcuts as people work. Here a row menu should identify its target, display the user's current binding and make the common action available from the keyboard. An action on a second same-title row must never silently use the first. [Context menus](https://linear.app/now/invisible-details)

## Interruptions and recovery

Linear differentiates a composer interrupted by navigation from an explicit close. Its intake queue can bring deferred items back early with activity. Exponential can keep a draft separate from submit and show the actual destination. An Org edit elsewhere in a file invalidates an unmanaged locator. Show the item for review again instead of applying an old snooze by title. [Issue drafts](https://linear.app/docs/creating-issues) · [Triage](https://linear.app/docs/triage)

Linear supports inspection inside a view and offers quick routes to recent issues alongside broader search. Local identity is the difference between returning to the right task and just restoring a scroll offset. Reproduce the problem with identical task names in separate files, then change one file while Peek is open. [Peek in views](https://linear.app/docs/custom-views) · [Search](https://linear.app/docs/search) · [Board inspection and movement](https://linear.app/docs/board-layout)

Linear separates a notification’s snooze from task intake. For one person the practical difference is whether the task can still be found when the alert is hidden. Keep global search inclusive and display the wake time in context. [Inbox](https://linear.app/docs/inbox)

## A view I can trust tomorrow

Linear supports turning filtered lists into durable views, with presentation controls varying by surface. Exponential has an additional boundary. A change to density should never produce a Git diff. A temporary constraint on a saved OR query must retain its parentheses when moved between list and board. [Custom views](https://linear.app/docs/custom-views) · [Filter operators](https://linear.app/docs/filters) · [Display options](https://linear.app/docs/display-options)

Linear offers fast whole-list selection after filtering. A paged local query can outlive the revision on which the user made that choice. Make the total and the frozen targets visible before allowing destructive edits. Board order adds another distinction. Moving between states and moving within manual rank have different effects in plain text. Show those consequences before the drop. [Selection](https://linear.app/docs/creating-issues) · [Board ordering](https://linear.app/docs/board-layout) · [Org order](../../org-schema.md)
