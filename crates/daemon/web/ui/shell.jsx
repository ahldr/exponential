import { For, Show } from "solid-js";
import { Icon, Kbd, createInertBinder } from "./primitives.jsx";
import { TitleEditPanel } from "./inline-title.jsx";
import { Help, Palette } from "./overlays.jsx";
import { KeymapHost } from "./keymap.jsx";
import { WorkspaceView } from "./workspace.jsx";
import { DialogHost } from "./dialogs.jsx";
import { RouteChrome } from "./view-chrome.jsx";
import { DraftsSidebar } from "./drafts.jsx";
import { ViewDialogs } from "./view-dialogs.jsx";
import { PeekSurface } from "./task-surface.jsx";
import { ContextMenu } from "./selection.jsx";
import { SERVICE_UNAVAILABLE_MESSAGE, UPDATE_MESSAGE } from "../pwa.js";

const NAV_GROUPS = [
  {
    label: "Personal",
    id: "sidebar-personal-label",
    items: [
      { href: "/triage", label: "Triage", icon: "triage" },
      { href: "/my-work", label: "My work", icon: "my-work" },
      { href: "/inbox", label: "Inbox", icon: "inbox" },
      { href: "/conflicts", label: "Conflicts", icon: "alert-triangle", id: "conflicts-nav", conflicts: true },
    ],
  },
  { label: "Favorites", id: "sidebar-favorites-label", items: [], favorites: true },
  {
    label: "Workspace",
    id: "sidebar-workspace-label",
    items: [
      { href: "/projects", label: "Projects", icon: "project" },
      { href: "/goals", label: "Goals", icon: "goal" },
      { href: "/views", label: "Views", icon: "views" },
      { href: "/cycles", label: "Cycles", icon: "cycle" },
      { href: "/roadmap", label: "Roadmap", icon: "roadmap" },
      { href: "/calendar", label: "Calendar", icon: "calendar" },
      { href: "/notes", label: "Notes", icon: "note" },
      { href: "/archive", label: "Archive", icon: "archive" },
    ],
  },
  {
    label: "Scopes",
    id: "sidebar-scopes-label",
    items: [
      { href: "/areas", label: "Areas", icon: "flag" },
      { href: "/tags", label: "Tags", icon: "views" },
    ],
  },
];

function Topbar(props) {
  const shell = () => props.ui.shell();
  const bindInert = createInertBinder(() => Boolean(shell().inert));
  const navigate = (href, event) => props.actions.onNavigate?.(href, event);
  return (
    <header
      class="exp-topbar"
      role="banner"
      ref={(node) => bindInert(node)}
    >
      <div class="exp-topbar-left">
        <button
          id="sidebar-toggle"
          class="exp-icon-btn exp-topbar-toggle"
          type="button"
          aria-label={shell().sidebarToggle.label}
          aria-controls="sidebar"
          aria-expanded={shell().sidebarToggle.expanded}
          title={shell().sidebarToggle.label}
          ref={(node) => bindInert(node)}
          onClick={() => props.actions.onSidebarToggle?.()}
        >
          <Icon name="panel-left" size={16} />
        </button>
        <a
          class="exp-brand"
          href="/"
          aria-label="Exponential home"
          onClick={(event) => navigate("/", event)}
        >
          <Icon name="mark" size={20} className="exp-icon-mark" />
          <span class="exp-brand-name">Exponential</span>
        </a>
        <span
          id="vault-label"
          class="exp-vault-label"
          ref={(node) => bindInert(node)}
        >
          {shell().vaultLabel}
        </span>
      </div>
      <button
        id="search-trigger"
        class="exp-search-trigger"
        type="button"
        aria-label="Search tasks, projects, notes"
        aria-haspopup="dialog"
        disabled={Boolean(shell().search.disabled)}
        title={shell().search.title}
        onClick={() => props.actions.onSearch?.()}
      >
        <Icon name="search" size={14} />
        <span class="exp-search-placeholder">Search tasks, projects, notes…</span>
        <Kbd label="/" ariaHidden />
      </button>
      <div class="exp-topbar-right">
        <div
          id="connection-pill"
          class="exp-connection-pill"
          data-state={shell().connection}
          ref={(node) => bindInert(node)}
        >
          <span class="exp-connection-dot" aria-hidden="true" />
          <p
            id="status"
            class="exp-connection-label"
            role="status"
            ref={(node) => bindInert(node)}
          >
            {shell().statusText}
          </p>
        </div>
        <button
          id="history-undo"
          class="exp-icon-btn"
          type="button"
          aria-label="Undo"
          aria-disabled={shell().undo.ariaDisabled}
          aria-describedby="history-undo-reason"
          title={shell().undo.title}
          onClick={() => props.actions.onHistory?.("undo")}
        >
          <Icon name="undo" size={16} />
        </button>
        <span id="history-undo-reason" class="exp-visually-hidden">
          {shell().undo.reason}
        </span>
        <button
          id="history-redo"
          class="exp-icon-btn"
          type="button"
          aria-label="Redo"
          aria-disabled={shell().redo.ariaDisabled}
          aria-describedby="history-redo-reason"
          title={shell().redo.title}
          onClick={() => props.actions.onHistory?.("redo")}
        >
          <Icon name="redo" size={16} />
        </button>
        <span id="history-redo-reason" class="exp-visually-hidden">
          {shell().redo.reason}
        </span>
        <button
          id="reload"
          class="exp-icon-btn"
          type="button"
          aria-label="Reload vault"
          title="Reload vault"
          disabled={Boolean(shell().reloadDisabled)}
          ref={(node) => bindInert(node)}
          onClick={() => props.actions.onReload?.()}
        >
          <Icon name="refresh" size={16} />
        </button>
        <button
          id="help-trigger"
          class="exp-icon-btn"
          type="button"
          aria-label="Keyboard help"
          aria-haspopup="dialog"
          title={shell().help.title}
          disabled={Boolean(shell().help.disabled)}
          onClick={() => props.actions.onHelp?.()}
        >
          <Icon name="help" size={16} />
        </button>
      </div>
    </header>
  );
}

function ConnectionGate(props) {
  const shell = () => props.ui.shell();
  const bindInert = createInertBinder(() => Boolean(shell().inert));
  let composing = false;
  return (
    <section
      id="connection-gate"
      class="exp-gate"
      aria-labelledby="connection-gate-title"
      hidden={Boolean(shell().gateHidden)}
      ref={(node) => bindInert(node)}
    >
      <div class="exp-gate-panel">
        <Icon name="mark" size={32} className="exp-gate-mark" />
        <h1 id="connection-gate-title" class="exp-gate-title">
          Exponential local service
        </h1>
        <p class="exp-gate-body">
          Enter the session token printed by the local service. It stays in memory for this tab.
        </p>
        <p
          id="connection-gate-message"
          class="exp-field-error"
          role="alert"
          hidden={!shell().gateMessage}
        >
          {shell().gateMessage}
        </p>
        <div class="exp-field">
          <label for="token" class="exp-field-label">
            Web access token
          </label>
          <input
            id="token"
            class="exp-input exp-mono"
            type="password"
            autocomplete="off"
            spellcheck="false"
            ref={(node) => bindInert(node)}
            onCompositionStart={() => {
              composing = true;
              props.actions.onTokenComposition?.(true);
            }}
            onCompositionEnd={() => {
              composing = false;
              props.actions.onTokenComposition?.(false);
            }}
            onKeyDown={(event) => props.actions.onTokenKeyDown?.(event, composing)}
          />
        </div>
        <div class="exp-form-actions">
          <button
            id="connect"
            class="exp-btn exp-btn-primary"
            type="button"
            disabled={Boolean(shell().connectDisabled)}
            ref={(node) => bindInert(node)}
            onClick={() => props.actions.onConnect?.()}
          >
            Connect
          </button>
        </div>
      </div>
    </section>
  );
}

function Sidebar(props) {
  const shell = () => props.ui.shell();
  const bindInert = createInertBinder(() => Boolean(shell().inert));
  const navigate = (href, event) => props.actions.onNavigate?.(href, event);
  return (
    <nav
      id="sidebar"
      class="exp-sidebar"
      aria-label="Primary"
      ref={(node) => bindInert(node)}
      onKeyDown={(event) => props.actions.onSidebarKeyDown?.(event)}
    >
      <div class="exp-sidebar-scroll">
        <div class="exp-sidebar-section" aria-label="Primary actions">
          <button
            id="new-task"
            class="exp-btn exp-btn-primary exp-sidebar-primary"
            type="button"
            disabled={Boolean(shell().newTask.disabled)}
            title={shell().newTask.title}
            aria-describedby="new-task-reason"
            ref={(node) => bindInert(node)}
            onClick={() => props.actions.onNewTask?.()}
          >
            <Icon name="plus" size={16} />
            <span class="exp-btn-label">New task</span>
            <Kbd label="c" className="exp-btn-hint" ariaHidden />
          </button>
          <span
            id="new-task-reason"
            class="exp-visually-hidden"
            ref={(node) => bindInert(node)}
          >
            {shell().newTask.reason}
          </span>
          <a
            class="exp-nav-item"
            href="/search"
            aria-label="Search"
            onClick={(event) => navigate("/search", event)}
          >
            <Icon name="search" size={16} className="exp-nav-icon" />
            <span class="exp-nav-label">Search</span>
          </a>
        </div>

        <For each={NAV_GROUPS}>
          {(group) => (
            <Show
              when={group.favorites}
              fallback={
                <section class="exp-sidebar-section" aria-labelledby={group.id}>
                  <h2 id={group.id} class="exp-overline exp-sidebar-heading">
                    {group.label}
                  </h2>
                  <For each={group.items}>
                    {(item) => (
                      <a
                        id={item.id}
                        class="exp-nav-item"
                        href={item.href}
                        aria-label={
                          item.conflicts ? shell().conflicts.navLabel : item.label
                        }
                        aria-current={
                          shell().activePath === item.href ? "page" : undefined
                        }
                        onClick={(event) => navigate(item.href, event)}
                      >
                        <Icon name={item.icon} size={16} className="exp-nav-icon" />
                        <span class="exp-nav-label">{item.label}</span>
                        <Show when={item.conflicts}>
                          <span
                            id="conflicts-count"
                            class="exp-count-badge exp-tabular"
                            aria-label={shell().conflicts.label}
                            hidden={Boolean(shell().conflicts.hidden)}
                          >
                            {shell().conflicts.text}
                          </span>
                        </Show>
                      </a>
                    )}
                  </For>
                </section>
              }
            >
              <section
                class="exp-sidebar-section"
                id="favorites-section"
                aria-labelledby={group.id}
                hidden
              >
                <h2 id={group.id} class="exp-overline exp-sidebar-heading">
                  {group.label}
                </h2>
              </section>
            </Show>
          )}
        </For>

        <section
          class="exp-sidebar-section exp-sidebar-commands"
          aria-label="Approved domain commands"
        >
          <h2 class="exp-overline exp-sidebar-heading">Approved domain commands</h2>
          <ul
            id="commands"
            class="exp-command-list"
            ref={(node) => bindInert(node)}
          >
            <For each={shell().commands}>{(command) => <li>{command}</li>}</For>
          </ul>
        </section>

        <DraftsSidebar ui={props.ui} actions={props.actions} />
      </div>
      <div class="exp-sidebar-footer">
        <a
          class="exp-nav-item"
          href="/help"
          aria-label="Help"
          onClick={(event) => navigate("/help", event)}
        >
          <Icon name="help" size={16} className="exp-nav-icon" />
          <span class="exp-nav-label">Help</span>
        </a>
        <a
          class="exp-nav-item"
          href="/settings"
          aria-label="Settings"
          onClick={(event) => navigate("/settings", event)}
        >
          <Icon name="settings" size={16} className="exp-nav-icon" />
          <span class="exp-nav-label">Settings</span>
        </a>
      </div>
    </nav>
  );
}

function Banners(props) {
  const banners = () => props.ui.banners();
  const bindInert = createInertBinder(() => Boolean(props.ui.shell().inert));
  return (
    <div id="banner-region" class="exp-banner-region" aria-label="Status banners">
      <p
        id="stale"
        class="exp-banner exp-banner-warning"
        role="alert"
        data-kind="stale"
        tabindex="-1"
        ref={(node) => bindInert(node)}
        hidden={!banners().stale}
      >
        {banners().stale}
      </p>
      <p
        id="title-feedback"
        class="exp-banner exp-banner-success exp-title-feedback"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-kind="success"
        hidden={!banners().title}
      >
        {banners().title}
      </p>
      <p
        id="history-feedback"
        class="exp-banner exp-history-feedback"
        role={banners().historyBanner.alert ? "alert" : "status"}
        aria-live={banners().historyBanner.alert ? "assertive" : "polite"}
        aria-atomic="true"
        data-kind={banners().historyBanner.kind}
        hidden={!banners().historyBanner.message}
      >
        {banners().historyBanner.message}
      </p>
      <div
        id="composer-feedback"
        class={
          "exp-banner exp-banner-" +
          banners().composer.kind +
          " exp-composer-feedback"
        }
        data-kind={banners().composer.kind}
        role={banners().composer.kind === "danger" ? "alert" : "status"}
        aria-live={banners().composer.kind === "danger" ? "assertive" : "polite"}
        aria-atomic="true"
        hidden={!banners().composer.message}
      >
        <Show when={banners().composer.message}>
          <span class="exp-banner-text">{banners().composer.message}</span>
          <Show when={banners().composer.actionLabel}>
            <button
              id={banners().composer.actionId || undefined}
              type="button"
              class="exp-btn exp-btn-secondary exp-btn-sm"
              onClick={() => props.actions.onComposerAction?.()}
            >
              {banners().composer.actionLabel}
            </button>
          </Show>
        </Show>
      </div>
      <p
        id="lifecycle-feedback"
        class={
          "exp-banner exp-banner-" +
          banners().lifecycle.kind +
          " exp-lifecycle-feedback"
        }
        role={banners().lifecycle.alert ? "alert" : "status"}
        aria-live={banners().lifecycle.alert ? "assertive" : "polite"}
        aria-atomic="true"
        data-kind={banners().lifecycle.kind}
        hidden={!banners().lifecycle.message}
      >
        {banners().lifecycle.message}
      </p>
      <Show when={banners().serviceUnavailable}>
        <div
          id="service-unavailable"
          class="exp-banner exp-banner-warning"
          data-kind="warning"
          data-state="service-unavailable"
          role="alert"
        >
          <span class="exp-banner-content">{SERVICE_UNAVAILABLE_MESSAGE}</span>
          <div class="exp-banner-actions">
            <button
              id="service-retry"
              type="button"
              class="exp-btn exp-btn-ghost"
              onClick={() => props.actions.onPwaRetry?.()}
            >
              Retry
            </button>
          </div>
        </div>
      </Show>
      <Show when={banners().updateAvailable}>
        <div
          id="update-available"
          class="exp-banner exp-banner-info"
          data-kind="info"
          data-state="update"
          role="status"
        >
          <span class="exp-banner-content">{UPDATE_MESSAGE}</span>
          <div class="exp-banner-actions">
            <button
              id="update-reload"
              type="button"
              class="exp-btn exp-btn-ghost"
              onClick={() => props.actions.onPwaReload?.()}
            >
              Reload
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
}

function ToastRegion(props) {
  const toast = () => props.ui.toast();
  const iconFor = (kind) =>
    kind === "success"
      ? "check"
      : kind === "warning"
        ? "alert-triangle"
        : kind === "danger"
          ? "alert-circle"
          : "info";
  return (
    <div
      id="toast-viewport"
      class="exp-toast-viewport"
      role="region"
      aria-label="Notifications"
    >
      <Show when={toast()}>
        {(item) => {
          const kind = () => item().kind || "success";
          return (
            <div
              class={"exp-toast exp-toast-" + kind()}
              data-kind={kind()}
              data-toast-id={item().id}
              role={kind() === "danger" ? "alert" : "status"}
              aria-live={kind() === "danger" ? "assertive" : "polite"}
              aria-atomic="true"
            >
              <span class="exp-toast-icon" aria-hidden="true">
                <Icon name={iconFor(kind())} size={16} />
              </span>
              <div class="exp-toast-content">
                <div class="exp-toast-title">{item().title || ""}</div>
                <Show when={item().body}>
                  <div class="exp-toast-body">{item().body}</div>
                </Show>
              </div>
              <Show
                when={item().actionLabel}
                fallback={<span aria-hidden="true" />}
              >
                <button
                  type="button"
                  class="exp-toast-action"
                  onClick={() => props.actions.onToastAction?.()}
                >
                  {item().actionLabel}
                </button>
              </Show>
              <button
                type="button"
                class="exp-icon-btn exp-icon-btn-24 exp-toast-close"
                aria-label="Dismiss notification"
                title="Dismiss notification"
                onClick={() => props.actions.onToastDismiss?.()}
              >
                <Icon name="close" size={16} />
              </button>
            </div>
          );
        }}
      </Show>
    </div>
  );
}

export function UiRoot(props) {
  const ui = props.ui;
  const shell = () => ui.shell();
  const bindInert = createInertBinder(() => Boolean(shell().inert));
  const bindPeekInert = createInertBinder(() => Boolean(shell().peekInert));
  return (
    <>
      <div
        id="app-shell"
        class="exp-shell"
        data-sidebar={shell().sidebar}
        data-drawer={shell().drawerOpen ? "open" : "closed"}
        data-connection={shell().connection}
        data-peek={shell().peekOpen}
        data-peek-mode={shell().peekMode}
      >
        <a
          class="exp-skip-link"
          href="#main-content"
          ref={(node) => bindInert(node)}
        >
          Skip to main content
        </a>
        <Topbar ui={ui} actions={props.actions} />
        <ConnectionGate ui={ui} actions={props.actions} />
        <div
          id="drawer-scrim"
          class="exp-drawer-scrim"
          hidden={Boolean(!shell().drawerOpen)}
          aria-hidden="true"
          ref={(node) => bindInert(node)}
          onClick={() => props.actions.onScrim?.()}
        />
        <div class="exp-body">
          <Sidebar ui={ui} actions={props.actions} />
          <div class="exp-workspace" ref={(node) => bindInert(node)}>
            <Banners ui={ui} actions={props.actions} />
            <main
              id="main-content"
              class="exp-main"
              tabindex="-1"
              ref={(node) => bindInert(node)}
            >
              <div class="exp-view-shell">
                <RouteChrome ui={ui} actions={props.actions} />
                <div
                  id="view"
                  class="exp-view"
                  role="region"
                  aria-live="off"
                >
                  <WorkspaceView ui={ui} actions={props.actions} />
                </div>
                <TitleEditPanel
                  getModel={() => ui.titlePanel()}
                  getInputModel={() => ui.titleInput()}
                  getInert={() => ui.shell().inert}
                  onInputHomeRef={(node) =>
                    props.actions.registerTitleInputHome?.(node)
                  }
                  onInputRef={(node) => props.actions.registerTitleInput?.(node)}
                  onInput={(value, target) =>
                    props.actions.onTitleInput?.(value, target)
                  }
                  onCapture={(target) => props.actions.onTitleCapture?.(target)}
                  onSave={() => props.actions.onTitleSave?.()}
                />
              </div>
            </main>
          </div>
        </div>
        <div
          id="peek-region"
          class="exp-peek-region"
          aria-live="off"
          ref={(node) => bindPeekInert(node)}
        >
          <PeekSurface
            getModel={() => ui.peek()}
            titleEditor={{
              getModel: () => ui.inlineTitle(),
              getInert: () => Boolean(ui.shell().inert),
              onReload: () => props.actions.onTitleReload?.(),
              onCopyMine: () => props.actions.onTitleCopyMine?.(),
            }}
          />
        </div>
        <div id="palette-root" class="exp-palette-root">
          <Palette
            getPalette={() => ui.palette()}
            actions={props.actions}
          />
          <Help getHelp={() => ui.help()} actions={props.actions} />
        </div>
        <div id="modal-root" class="exp-modal-root">
          <DialogHost ui={ui} actions={props.actions} />
          <ViewDialogs ui={ui} actions={props.actions} />
          <KeymapHost
            getKeymap={() => ui.keymap()}
            actions={props.actions}
          />
        </div>
        <ToastRegion ui={ui} actions={props.actions} />
        <div
          id="live-polite"
          class="exp-visually-hidden"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {ui.politeMessage()}
        </div>
        <div
          id="live-assertive"
          class="exp-visually-hidden"
          role="alert"
          aria-live="assertive"
          aria-atomic="true"
        >
          {ui.assertiveMessage()}
        </div>
      </div>
      <p id="announcer" role="status" aria-live="polite">
        {ui.announcement()}
      </p>
      <ContextMenu ui={ui} actions={props.actions} />
    </>
  );
}
