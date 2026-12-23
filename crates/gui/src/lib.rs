mod search;
mod source;
mod theme;
mod title_edit;
mod vault;
mod views;
mod vim;

use std::collections::{BTreeMap, HashSet};
use std::fmt;
use std::path::Path;

use eframe::egui::{self, Color32, RichText, Stroke};
use exponential_core::LocalDate;
use exponential_index::{Index, IndexError};

use crate::search::{escape_vim_smartcase_literal, filter_evaluated_view, highlighted_title_job};
use crate::source::{LoadedSource, Node, VaultLoadError, load_vault, parse_snapshot, today_utc};
use crate::title_edit::TitleEditError;
use crate::vault::VaultAccess;
use crate::views::{
    BoardColumn, BuiltInView, EvaluatedView, ViewDefinition, ViewLayout, built_in_views,
    evaluate_view,
};
use crate::vim::help::{HELP_SECTIONS, display_key, navigation_shortcuts};
use crate::vim::{
    ExCommand, ImeGate, Mode, MotionController, ScrollAlign, SearchDirection, UiCommand,
    ViewProjection, ViewportMetrics, complete_ex_command, parse_ex_command, translate_events,
    which_key_hints,
};

pub use crate::vault::VaultAccessError;
pub use crate::vim::{ActiveBackend, EngineError, VimBackendChoice};

const BACKLOG: &str = include_str!("../../../TODO.org");
const WRITABLE_VAULT_BADGE: &str = "VAULT  ·  READ/WRITE";

#[derive(Debug)]
pub enum LaunchError {
    Vault(VaultLoadError),
    VaultAccess(VaultAccessError),
    Index(IndexError),
    VimBackend(EngineError),
    App(eframe::Error),
}

impl fmt::Display for LaunchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Vault(error) => write!(f, "{error}"),
            Self::VaultAccess(error) => write!(f, "{error}"),
            Self::Index(error) => write!(f, "{error}"),
            Self::VimBackend(error) => write!(f, "{error}"),
            Self::App(error) => write!(f, "{error}"),
        }
    }
}

impl std::error::Error for LaunchError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Vault(error) => Some(error),
            Self::VaultAccess(error) => Some(error),
            Self::Index(error) => Some(error),
            Self::VimBackend(error) => Some(error),
            Self::App(error) => Some(error),
        }
    }
}

struct BacklogApp {
    source_title: String,
    source_badge: &'static str,
    files: BTreeMap<String, String>,
    vault: Option<VaultAccess>,
    today: LocalDate,
    nodes: Vec<Node>,
    views: Vec<ViewDefinition>,
    active_view: usize,
    evaluated: EvaluatedView,
    displayed: EvaluatedView,
    evaluated_views: Vec<EvaluatedView>,
    motion: MotionController,
    ime: ImeGate,
    focus_input: bool,
    command_completion: Option<(String, usize)>,
    key_mappings: BTreeMap<String, String>,
    sync_draft_cursor: bool,
    pending_save_title: bool,
    draft_target: Option<String>,
    top_visible_row: usize,
    active_search: Option<(String, SearchDirection)>,
    live_search_query: String,
    pre_search_selected: Option<String>,
    show_relative_numbers: bool,
    show_line_numbers: bool,
    show_help: bool,
    pending_copy: Option<String>,
    pending_close: bool,
}

struct RenderState<'a> {
    visual_selection: &'a HashSet<String>,
    highlight_query: Option<&'a str>,
    selected_row: Option<usize>,
    commands: &'a mut Vec<UiCommand>,
    reveal_consumed: &'a mut bool,
    first_visible_row: &'a mut Option<usize>,
    row_counter: usize,
}

impl BacklogApp {
    #[cfg(test)]
    fn from_loaded(source: LoadedSource, today: LocalDate) -> Result<Self, LaunchError> {
        Self::from_loaded_with_backend(source, today, VimBackendChoice::Builtin)
    }

    #[cfg(test)]
    fn from_loaded_with_backend(
        source: LoadedSource,
        today: LocalDate,
        vim_backend: VimBackendChoice,
    ) -> Result<Self, LaunchError> {
        Self::with_views_and_backend(
            source,
            built_in_views(),
            BuiltInView::Backlog.index(),
            today,
            vim_backend,
        )
    }

    #[cfg(test)]
    fn with_views(
        source: LoadedSource,
        views: Vec<ViewDefinition>,
        active_view: usize,
        today: LocalDate,
    ) -> Result<Self, LaunchError> {
        Self::with_views_and_backend(source, views, active_view, today, VimBackendChoice::Builtin)
    }

    #[cfg(test)]
    fn with_views_and_backend(
        source: LoadedSource,
        views: Vec<ViewDefinition>,
        active_view: usize,
        today: LocalDate,
        vim_backend: VimBackendChoice,
    ) -> Result<Self, LaunchError> {
        Self::with_views_backend_and_vault(source, views, active_view, today, vim_backend, None)
    }

    #[cfg(test)]
    fn open_vault_with_backend(
        vault_path: &Path,
        lock_dir: Option<&Path>,
        today: LocalDate,
        vim_backend: VimBackendChoice,
    ) -> Result<Self, LaunchError> {
        let (source, access) = open_vault_source(vault_path, lock_dir)?;
        Self::with_views_backend_and_vault(
            source,
            built_in_views(),
            BuiltInView::Backlog.index(),
            today,
            vim_backend,
            Some(access),
        )
    }

    fn with_views_backend_and_vault(
        source: LoadedSource,
        views: Vec<ViewDefinition>,
        active_view: usize,
        today: LocalDate,
        vim_backend: VimBackendChoice,
        vault: Option<VaultAccess>,
    ) -> Result<Self, LaunchError> {
        assert!(!views.is_empty(), "BacklogApp requires at least one view");
        let active_view = active_view.min(views.len() - 1);
        let index = Index::from_files(
            source
                .files
                .iter()
                .map(|(path, content)| (path.as_str(), content.as_str())),
        )
        .map_err(LaunchError::Index)?;
        let evaluated_views: Vec<EvaluatedView> = views
            .iter()
            .map(|view| {
                let results = index.query(&view.query, today)?;
                Ok(evaluate_view(&source, view, &results))
            })
            .collect::<Result<_, IndexError>>()
            .map_err(LaunchError::Index)?;
        let evaluated = evaluated_views[active_view].clone();
        let initial_selected = evaluated
            .visible_order()
            .first()
            .map(|&index| source.nodes[index].id.clone())
            .or_else(|| source.nodes.first().map(|node| node.id.clone()));
        let projection =
            ViewProjection::from_evaluated(&source.nodes, &evaluated, views[active_view].layout);
        let motion = MotionController::new(vim_backend, projection, initial_selected)
            .map_err(LaunchError::VimBackend)?;
        let files = source
            .files
            .iter()
            .map(|(path, contents)| (path.clone(), contents.clone()))
            .collect();

        Ok(Self {
            source_title: source.title,
            source_badge: source.badge,
            files,
            vault,
            today,
            nodes: source.nodes,
            views,
            active_view,
            displayed: evaluated.clone(),
            evaluated,
            evaluated_views,
            motion,
            ime: ImeGate::new(),
            focus_input: false,
            command_completion: None,
            key_mappings: BTreeMap::new(),
            sync_draft_cursor: false,
            pending_save_title: false,
            draft_target: None,
            top_visible_row: 0,
            active_search: None,
            live_search_query: String::new(),
            pre_search_selected: None,
            show_relative_numbers: true,
            show_line_numbers: true,
            show_help: false,
            pending_copy: None,
            pending_close: false,
        })
    }

    fn active_view(&self) -> &ViewDefinition {
        &self.views[self.active_view]
    }

    fn selected_id(&self) -> &str {
        self.motion.selected_id()
    }

    fn active_highlight_query(&self) -> Option<&str> {
        if matches!(self.motion.state().mode, Mode::Search(_)) {
            let query = self.motion.state().input.as_str();
            (!query.is_empty()).then_some(query)
        } else if let Some((query, _)) = &self.active_search {
            Some(query.as_str())
        } else {
            self.motion.state().highlight_word.as_deref()
        }
    }

    fn clear_title_session(&mut self) {
        self.draft_target = None;
        self.focus_input = false;
        self.sync_draft_cursor = false;
    }

    fn start_title_edit(&mut self, at_end: bool, ctx: &egui::Context) {
        self.draft_target = None;
        let selected = self.selected_id().to_owned();
        let result = match self.nodes.iter().find(|node| node.id == selected) {
            None => Err(TitleEditError::NoSelection),
            Some(_) if self.vault.is_none() => Err(TitleEditError::ReadOnly),
            Some(node) => {
                title_edit::editable_headline_id(node, &self.nodes).map(|_| node.title.clone())
            }
        };
        let title = match result {
            Ok(title) => title,
            Err(error) => {
                self.motion.state_mut().message = Some(error.to_string());
                ctx.request_repaint();
                return;
            }
        };
        self.draft_target = Some(selected);
        let outcome = self.motion.begin_title_edit(&title, at_end);
        if outcome.focus_input {
            self.focus_input = true;
            self.sync_draft_cursor = true;
        }
        self.command_completion = None;
        ctx.request_repaint();
    }

    fn write_title(&mut self, title: &str) -> Result<String, TitleEditError> {
        if !matches!(self.motion.state().mode, Mode::Insert | Mode::DraftNormal) {
            return Err(TitleEditError::NoActiveEdit);
        }
        let selected = self
            .draft_target
            .clone()
            .ok_or(TitleEditError::NoActiveEdit)?;
        let (path, updated) = {
            let access = self.vault.as_ref().ok_or(TitleEditError::ReadOnly)?;
            let node = self
                .nodes
                .iter()
                .find(|node| node.id == selected)
                .ok_or(TitleEditError::NoSelection)?;
            let source = self
                .files
                .get(&node.path)
                .ok_or(TitleEditError::MissingSource)?;
            let updated = title_edit::write_title(access, node, &self.nodes, source, title)?;
            (node.path.clone(), updated)
        };
        self.files.insert(path.clone(), updated);
        Ok(path)
    }

    fn save_current_title(&mut self, ctx: &egui::Context) -> bool {
        let title = self.motion.state().input.clone();
        match self.write_title(&title) {
            Ok(path) => {
                self.motion.cancel_to_normal();
                self.clear_title_session();
                self.pending_save_title = false;
                self.command_completion = None;
                let message = match self.refresh_from_files() {
                    Ok(()) => format!("Saved title in {path}"),
                    Err(error) => format!(
                        "Saved title in {path}, but views failed to refresh: {error}; use :reload"
                    ),
                };
                self.motion.state_mut().message = Some(message);
                surrender_focus(ctx);
                ctx.request_repaint();
                true
            }
            Err(error) => {
                self.motion.state_mut().message = Some(error.to_string());
                ctx.request_repaint();
                false
            }
        }
    }

    fn refresh_from_files(&mut self) -> Result<(), IndexError> {
        let source = LoadedSource::from_files(
            self.source_title.clone(),
            self.source_badge,
            self.files
                .iter()
                .map(|(path, contents)| (path.clone(), contents.clone()))
                .collect(),
        );
        let index = Index::from_files(
            source
                .files
                .iter()
                .map(|(path, contents)| (path.as_str(), contents.as_str())),
        )?;
        let evaluated_views: Vec<EvaluatedView> = self
            .views
            .iter()
            .map(|view| {
                let results = index.query(&view.query, self.today)?;
                Ok(evaluate_view(&source, view, &results))
            })
            .collect::<Result<_, IndexError>>()?;
        let previous_selected = self.motion.state().selected_id.clone();
        self.nodes = source.nodes;
        self.evaluated_views = evaluated_views;
        self.evaluated = self.evaluated_views[self.active_view].clone();
        self.displayed = match &self.active_search {
            Some((query, _)) => filter_evaluated_view(&self.evaluated, &self.nodes, query),
            None => self.evaluated.clone(),
        };
        self.live_search_query = match &self.active_search {
            Some((query, _)) => query.clone(),
            None => String::new(),
        };
        let projection =
            ViewProjection::from_evaluated(&self.nodes, &self.displayed, self.active_view().layout);
        let next_selected = previous_selected
            .filter(|id| self.nodes.iter().any(|node| &node.id == id))
            .filter(|id| projection.line_of(id).is_some())
            .or_else(|| projection.id_at(0).map(str::to_owned));
        let reveal_selection = next_selected.is_some();
        self.motion.state_mut().selected_id = next_selected;
        self.motion.sync_filtered_projection(projection, false);
        if reveal_selection {
            self.motion.state_mut().reveal_selection = true;
        }
        Ok(())
    }

    fn reload_vault(&mut self) {
        let Some(access) = self.vault.as_ref() else {
            self.motion.state_mut().message =
                Some("Reload unavailable: bundled preview is read-only".to_owned());
            return;
        };
        match load_vault(&access.root) {
            Ok(source) => {
                self.files = source
                    .files
                    .into_iter()
                    .collect::<BTreeMap<String, String>>();
                let message = match self.refresh_from_files() {
                    Ok(()) => "Reloaded vault from disk".to_owned(),
                    Err(error) => format!("Reloaded files, but views failed to refresh: {error}"),
                };
                self.motion.state_mut().message = Some(message);
            }
            Err(error) => {
                self.motion.state_mut().message = Some(format!("Reload failed: {error}"));
            }
        }
    }

    fn sync_live_search(&mut self) {
        let Mode::Search(direction) = self.motion.state().mode else {
            return;
        };
        if self.motion.state().input == self.live_search_query {
            return;
        }
        let query = self.motion.state().input.clone();
        self.live_search_query.clone_from(&query);
        self.displayed = filter_evaluated_view(&self.evaluated, &self.nodes, &query);
        let projection =
            ViewProjection::from_evaluated(&self.nodes, &self.displayed, self.active_view().layout);
        self.top_visible_row = 0;
        self.motion
            .sync_filtered_projection(projection, direction == SearchDirection::Backward);
    }

    fn clear_search_filter(&mut self, restore_selection: Option<String>) {
        self.active_search = None;
        self.live_search_query.clear();
        self.pre_search_selected = None;
        self.displayed = self.evaluated.clone();
        if let Some(id) = restore_selection {
            self.motion.state_mut().selected_id = Some(id);
        }
        let projection =
            ViewProjection::from_evaluated(&self.nodes, &self.displayed, self.active_view().layout);
        self.top_visible_row = 0;
        self.motion.sync_view(projection);
    }

    fn dispatch(&mut self, command: UiCommand) {
        match command {
            UiCommand::SelectView(index) => {
                if index < self.views.len() && self.active_view != index {
                    self.active_view = index;
                    self.evaluated = self.evaluated_views[index].clone();
                    self.displayed = self.evaluated.clone();
                    self.active_search = None;
                    self.live_search_query.clear();
                    self.pre_search_selected = None;
                    let projection = ViewProjection::from_evaluated(
                        &self.nodes,
                        &self.displayed,
                        self.views[index].layout,
                    );
                    self.top_visible_row = 0;
                    self.motion.sync_view(projection);
                }
            }
            UiCommand::CycleView(delta) => {
                if !self.views.is_empty() {
                    let count = self.views.len() as isize;
                    let next = (self.active_view as isize + delta).rem_euclid(count) as usize;
                    self.dispatch(UiCommand::SelectView(next));
                }
            }
            UiCommand::SelectTask(id) => {
                self.motion.select_task_pointer(id);
            }
            UiCommand::YankText { text, label } => {
                self.pending_copy = Some(text);
                self.motion.state_mut().message = Some(label);
            }
            UiCommand::ToggleHelp => {
                self.show_help = !self.show_help;
            }
            UiCommand::ToggleRelativeNumbers => {
                self.show_relative_numbers = !self.show_relative_numbers;
                self.motion.state_mut().message = Some(if self.show_relative_numbers {
                    "relativenumber on".to_owned()
                } else {
                    "relativenumber off".to_owned()
                });
            }
        }
    }

    fn show(&mut self, ctx: &egui::Context) {
        theme::configure_visuals(ctx);
        let viewport_rows = ((ctx.screen_rect().height() - 160.0).max(112.0) / 28.0) as usize;
        self.motion.set_viewport(ViewportMetrics {
            visible_rows: viewport_rows.max(4),
            top_row: self.top_visible_row,
        });

        let ime_suppressed = ctx.input(|input| self.ime.update(&input.events));
        if !ime_suppressed {
            self.keyboard(ctx);
        }

        if let Some(text) = self.pending_copy.take() {
            ctx.copy_text(text);
        }
        if self.pending_close {
            self.pending_close = false;
            ctx.send_viewport_cmd(egui::ViewportCommand::Close);
        }

        egui::CentralPanel::default()
            .frame(theme::central_panel_frame())
            .show(ctx, |ui| {
                let mut header_commands = Vec::new();
                self.render_header(ui, &mut header_commands);
                for command in header_commands {
                    self.dispatch(command);
                }

                self.render_mode_bar(ui);
                if self.pending_save_title {
                    self.pending_save_title = false;
                    self.save_current_title(ctx);
                }
                self.sync_live_search();
                let visual_selection = self.motion.visual_selection();
                let highlight_query = self.active_highlight_query().map(str::to_owned);
                let selected_row = self.selected_row_index();
                let mut body_commands = Vec::new();
                let mut reveal_consumed = false;
                let mut first_visible_row = None;
                self.render_body(
                    ui,
                    &mut RenderState {
                        visual_selection: &visual_selection,
                        highlight_query: highlight_query.as_deref(),
                        selected_row,
                        commands: &mut body_commands,
                        reveal_consumed: &mut reveal_consumed,
                        first_visible_row: &mut first_visible_row,
                        row_counter: 0,
                    },
                );
                if let Some(top_row) = first_visible_row {
                    self.top_visible_row = top_row;
                }
                if reveal_consumed {
                    self.motion.consume_reveal();
                }
                for command in body_commands {
                    self.dispatch(command);
                }
            });

        if self.show_help {
            self.render_help_overlay(ctx);
        }
    }

    fn selected_row_index(&self) -> Option<usize> {
        let selected = self.selected_id();
        self.displayed
            .visible_order()
            .iter()
            .position(|&idx| self.nodes[idx].id == selected)
    }

    fn keyboard(&mut self, ctx: &egui::Context) {
        if self.show_help {
            let close_help = ctx.input(|input| {
                input.key_pressed(egui::Key::Escape)
                    || input.key_pressed(egui::Key::Q)
                    || input.key_pressed(egui::Key::F1)
                    || input
                        .events
                        .iter()
                        .any(|event| matches!(event, egui::Event::Text(text) if text == "?"))
            });
            if close_help {
                self.show_help = false;
                ctx.request_repaint();
            }
            return;
        }

        let mode = self.motion.state().mode;

        if mode.accepts_text_input() {
            if ctx.input(|input| input.key_pressed(egui::Key::Escape)) {
                match mode {
                    Mode::Insert => {
                        if self.motion.state().input.is_empty() {
                            self.motion.cancel_to_normal();
                            self.clear_title_session();
                        } else {
                            self.motion.exit_insert_to_draft_normal();
                        }
                    }
                    Mode::Search(_) => {
                        let restore = self.pre_search_selected.take();
                        self.motion.cancel_to_normal();
                        self.clear_title_session();
                        self.clear_search_filter(restore);
                    }
                    Mode::Command => {
                        self.command_completion = None;
                        self.motion.cancel_to_normal();
                        self.clear_title_session();
                    }
                    _ => {}
                }
                surrender_focus(ctx);
                ctx.request_repaint();
                return;
            }
            if mode == Mode::Insert && ctx.input(|input| input.key_pressed(egui::Key::Enter)) {
                ctx.input_mut(|input| {
                    input.consume_key(egui::Modifiers::NONE, egui::Key::Enter);
                });
                self.pending_save_title = true;
                ctx.request_repaint();
                return;
            }
            if mode == Mode::Command
                && !self.motion.state().input.trim().is_empty()
                && ctx.input(|input| input.key_pressed(egui::Key::Tab))
            {
                let query = self.command_completion.as_ref().map_or_else(
                    || self.motion.state().input.clone(),
                    |(query, _)| query.clone(),
                );
                let candidates = complete_ex_command(&query);
                if !candidates.is_empty() {
                    let index = self
                        .command_completion
                        .as_ref()
                        .map_or(0, |(_, index)| (index + 1) % candidates.len());
                    self.motion.state_mut().input = candidates[index].to_owned();
                    self.command_completion = Some((query, index));
                    self.focus_input = true;
                    ctx.request_repaint();
                    return;
                }
            }
            if matches!(mode, Mode::Search(_)) {
                let search_delta = ctx.input(|input| {
                    if input.key_pressed(egui::Key::ArrowDown)
                        || (input.modifiers.ctrl
                            && (input.key_pressed(egui::Key::J) || input.key_pressed(egui::Key::N)))
                    {
                        Some(1)
                    } else if input.key_pressed(egui::Key::ArrowUp)
                        || (input.modifiers.ctrl
                            && (input.key_pressed(egui::Key::K) || input.key_pressed(egui::Key::P)))
                    {
                        Some(-1)
                    } else {
                        None
                    }
                });
                if let Some(delta) = search_delta {
                    self.motion.move_selection_in_projection(delta);
                    ctx.request_repaint();
                    return;
                }
            }
            if matches!(mode, Mode::Search(_) | Mode::Command)
                && ctx.input(|input| input.key_pressed(egui::Key::Enter))
            {
                self.submit_input();
                surrender_focus(ctx);
                ctx.request_repaint();
                return;
            }
            return;
        }

        if ctx.wants_keyboard_input() {
            if ctx.input(|input| input.key_pressed(egui::Key::Escape)) {
                self.motion.cancel_to_normal();
                self.clear_title_session();
                surrender_focus(ctx);
                ctx.request_repaint();
            }
            return;
        }

        let keys = ctx.input(|input| translate_events(&input.events));
        if !keys.is_empty() {
            ctx.request_repaint();
        }
        for key in keys {
            let key = remap_key(
                key,
                &self.key_mappings,
                self.motion.state().mode,
                &self.motion.state().pending_keys,
            );
            if self.motion.state().mode == Mode::DraftNormal
                && self.motion.state().pending_keys.is_empty()
                && key.as_str() == "<CR>"
            {
                self.save_current_title(ctx);
                break;
            }
            if self.motion.state().mode == Mode::Normal && matches!(key.as_str(), "i" | "a") {
                let pending = self.motion.state().pending_keys.clone();
                if pending.bytes().all(|byte| byte.is_ascii_digit()) {
                    if pending.is_empty() {
                        let at_end = key.as_str() == "a";
                        self.start_title_edit(at_end, ctx);
                        if self.motion.state().mode.accepts_text_input() {
                            break;
                        }
                    } else {
                        self.motion.discard_pending_input();
                        self.clear_title_session();
                        let message = if self.vault.is_none() {
                            TitleEditError::ReadOnly
                        } else {
                            TitleEditError::CountedTitleEdit
                        };
                        self.motion.state_mut().message = Some(message.to_string());
                        ctx.request_repaint();
                    }
                    continue;
                }
            }
            if key.as_str() == "<Esc>"
                && self.motion.state().mode == Mode::Normal
                && self.motion.state().pending_keys.is_empty()
                && (self.active_search.is_some() || self.motion.state().highlight_word.is_some())
            {
                if self.active_search.is_some() {
                    self.clear_search_filter(None);
                }
                self.motion.clear_search_highlight();
                self.motion.state_mut().message = None;
                continue;
            }
            let was_search = matches!(self.motion.state().mode, Mode::Search(_));
            let outcome = self.motion.handle_key(&key, self.views.len());
            if !was_search && matches!(self.motion.state().mode, Mode::Search(_)) {
                self.pre_search_selected = self.motion.state().selected_id.clone();
                if self.active_search.is_some() {
                    self.active_search = None;
                    self.displayed = self.evaluated.clone();
                    let projection = ViewProjection::from_evaluated(
                        &self.nodes,
                        &self.displayed,
                        self.active_view().layout,
                    );
                    self.motion.sync_filtered_projection(projection, false);
                }
                self.live_search_query.clear();
            }
            if outcome.focus_input {
                self.focus_input = true;
                self.sync_draft_cursor = true;
            }
            if outcome.surrender_focus {
                if self.motion.state().mode == Mode::Normal {
                    self.clear_title_session();
                }
                surrender_focus(ctx);
            }
            for command in outcome.commands {
                self.dispatch(command);
            }
            if self.motion.state().mode.accepts_text_input() {
                break;
            }
        }
        if self.draft_target.is_some()
            && !matches!(self.motion.state().mode, Mode::Insert | Mode::DraftNormal)
        {
            self.clear_title_session();
        }
    }

    fn render_mode_bar(&mut self, ui: &mut egui::Ui) {
        let mode = self.motion.state().mode;
        let backend_badge = self.motion.active_backend().badge();
        let pending_keys = self.motion.state().pending_keys.clone();
        let message = self.motion.state().message.clone();
        let recording = self.motion.state().recording_register;
        let (mode_bg, mode_fg) = theme::mode_badge_colors(mode);
        let ruler = self.format_ruler();
        let current_marks = self.marks_for_node(self.selected_id());

        ui.horizontal(|ui| {
            egui::Frame::new()
                .fill(mode_bg)
                .corner_radius(theme::spacing::RADIUS)
                .inner_margin(egui::Margin::symmetric(6, 2))
                .show(ui, |ui| {
                    ui.label(
                        RichText::new(mode.label())
                            .text_style(theme::typography::meta())
                            .strong()
                            .color(mode_fg),
                    );
                });
            ui.label(
                RichText::new(backend_badge)
                    .text_style(theme::typography::meta())
                    .color(theme::palette::TEXT_MUTED),
            );
            if let Some(reg) = recording {
                egui::Frame::new()
                    .fill(theme::palette::RECORDING_BG)
                    .corner_radius(theme::spacing::RADIUS)
                    .inner_margin(egui::Margin::symmetric(5, 2))
                    .show(ui, |ui| {
                        ui.label(
                            RichText::new(format!("REC @{reg}"))
                                .text_style(theme::typography::meta())
                                .strong()
                                .color(theme::palette::RECORDING_FG),
                        );
                    });
            }
            if !pending_keys.is_empty() {
                ui.label(
                    RichText::new(&pending_keys)
                        .text_style(theme::typography::meta())
                        .strong()
                        .color(theme::palette::ACCENT_FOCUS),
                );
            }

            if mode.accepts_text_input() {
                if let Some(prefix) = match mode {
                    Mode::Search(SearchDirection::Forward) => Some("/"),
                    Mode::Search(SearchDirection::Backward) => Some("?"),
                    Mode::Command => Some(":"),
                    _ => None,
                } {
                    ui.label(
                        RichText::new(prefix)
                            .text_style(theme::typography::meta())
                            .strong()
                            .color(theme::palette::ACCENT_FOCUS),
                    );
                }
                let hint = match mode {
                    Mode::Insert => "Title — Enter saves · Esc Draft Normal",
                    Mode::Search(SearchDirection::Forward) => "Search titles",
                    Mode::Search(SearchDirection::Backward) => "Search titles backwards",
                    Mode::Command => {
                        "inbox, backlog, outline, list, board, reload, help, 42, set rnu, q"
                    }
                    _ => unreachable!(),
                };
                let output = egui::TextEdit::singleline(&mut self.motion.state_mut().input)
                    .hint_text(hint)
                    .show(ui);
                let response = output.response;
                if mode == Mode::Command && response.changed() {
                    self.command_completion = None;
                }
                if self.focus_input {
                    response.request_focus();
                    self.focus_input = false;
                }
                if self.sync_draft_cursor && mode == Mode::Insert {
                    let cursor_char = self.motion.state().draft_cursor;
                    let mut state = output.state;
                    state
                        .cursor
                        .set_char_range(Some(egui::text::CCursorRange::one(
                            egui::text::CCursor::new(cursor_char),
                        )));
                    state.store(ui.ctx(), response.id);
                    self.sync_draft_cursor = false;
                } else if mode == Mode::Insert {
                    let cursor_char = output
                        .cursor_range
                        .map(|range| range.primary.ccursor.index)
                        .unwrap_or_else(|| self.motion.state().input.chars().count());
                    if response.changed() || cursor_char != self.motion.state().draft_cursor {
                        self.motion.sync_draft_from_ui(cursor_char);
                    }
                }
                if response.lost_focus() && self.ime.is_active() {
                    response.request_focus();
                }
                if mode == Mode::Insert {
                    ui.label("Enter saves · Esc Draft Normal");
                } else if matches!(mode, Mode::Search(_)) {
                    let matched = self.displayed.item_count();
                    let total = self.evaluated.item_count();
                    let count_color = if matched == 0 && !self.motion.state().input.is_empty() {
                        theme::palette::WARN_FG
                    } else {
                        theme::palette::TEXT_MUTED
                    };
                    ui.label(
                        RichText::new(format!("{matched}/{total} matches"))
                            .text_style(theme::typography::meta())
                            .color(count_color),
                    );
                    ui.label(
                        RichText::new("↑/↓ select · Enter keep · Esc cancel")
                            .text_style(theme::typography::caption())
                            .color(theme::palette::TEXT_MUTED),
                    );
                } else if mode == Mode::Command {
                    let query = self
                        .command_completion
                        .as_ref()
                        .map_or(self.motion.state().input.as_str(), |(query, _)| {
                            query.as_str()
                        });
                    let candidates = complete_ex_command(query);
                    if !candidates.is_empty() {
                        let preview = candidates
                            .into_iter()
                            .take(6)
                            .collect::<Vec<_>>()
                            .join(" · ");
                        ui.label(
                            RichText::new(preview)
                                .text_style(theme::typography::meta())
                                .color(theme::palette::TEXT_MUTED),
                        );
                    }
                }
                if !matches!(mode, Mode::Insert)
                    && response.lost_focus()
                    && ui.input(|input| input.key_pressed(egui::Key::Enter))
                    && !self.ime.is_active()
                {
                    self.submit_input();
                }
            } else if mode == Mode::DraftNormal {
                let preview = format_draft_preview(
                    &self.motion.state().input,
                    self.motion.state().draft_cursor,
                    self.motion.state().draft_visual,
                );
                ui.label(
                    RichText::new(preview)
                        .text_style(theme::typography::meta())
                        .color(theme::palette::TEXT_PRIMARY),
                );
                ui.label(
                    RichText::new(
                        "Draft Normal — Vim motions (i insert, v visual, Enter save, Esc cancel)",
                    )
                    .text_style(theme::typography::caption())
                    .color(theme::palette::TEXT_MUTED),
                );
            } else if let Some((query, direction)) = &self.active_search {
                let prefix = match direction {
                    SearchDirection::Forward => '/',
                    SearchDirection::Backward => '?',
                };
                let matched = self.displayed.item_count();
                let total = self.evaluated.item_count();
                ui.label(
                    RichText::new(format!("{prefix}{query} ({matched}/{total})"))
                        .text_style(theme::typography::meta())
                        .color(theme::palette::SEARCH_MATCH_FG),
                );
                ui.label(
                    RichText::new(self.search_shortcut_hint())
                        .text_style(theme::typography::caption())
                        .color(theme::palette::TEXT_MUTED),
                );
            } else if let Some(word) = self.motion.state().highlight_word.as_deref() {
                ui.label(
                    RichText::new(format!("*{word}"))
                        .text_style(theme::typography::meta())
                        .color(theme::palette::SEARCH_MATCH_FG),
                );
                ui.label(
                    RichText::new(self.search_shortcut_hint())
                        .text_style(theme::typography::caption())
                        .color(theme::palette::TEXT_MUTED),
                );
            }

            if let Some(message) = message.as_deref().filter(|text| !text.is_empty()) {
                ui.label(message);
            }

            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                ui.label(
                    RichText::new(&ruler)
                        .text_style(theme::typography::meta())
                        .color(theme::palette::TEXT_MUTED),
                );
                if !current_marks.is_empty() {
                    ui.add_space(theme::spacing::SECTION_GAP);
                    ui.label(
                        RichText::new(current_marks)
                            .text_style(theme::typography::meta())
                            .color(theme::palette::SEARCH_MATCH_FG),
                    );
                }
            });
        });

        if let Some(hints) = which_key_hints(&pending_keys, mode) {
            ui.add_space(theme::spacing::ROW_GAP);
            egui::Frame::new()
                .fill(theme::palette::BG_SURFACE)
                .stroke(Stroke::new(1.0_f32, theme::palette::BORDER_SUBTLE))
                .corner_radius(theme::spacing::RADIUS)
                .inner_margin(egui::Margin::symmetric(8, 3))
                .show(ui, |ui| {
                    ui.horizontal_wrapped(|ui| {
                        for (key, desc) in hints {
                            ui.label(
                                RichText::new(*key)
                                    .text_style(theme::typography::meta())
                                    .strong()
                                    .color(theme::palette::ACCENT_FOCUS),
                            );
                            ui.label(
                                RichText::new(*desc)
                                    .text_style(theme::typography::caption())
                                    .color(theme::palette::TEXT_SECONDARY),
                            );
                            ui.add_space(theme::spacing::SECTION_GAP);
                        }
                    });
                });
        }

        ui.add_space(theme::spacing::ROW_GAP);
    }

    fn format_ruler(&self) -> String {
        let total = self.displayed.item_count();
        if total == 0 {
            return "0/0  Empty".to_owned();
        }
        let row = self.selected_row_index().unwrap_or(0);
        let position = if total == 1 {
            "All".to_owned()
        } else if row == 0 {
            "Top".to_owned()
        } else if row + 1 >= total {
            "Bot".to_owned()
        } else {
            let pct = ((row + 1) * 100) / total;
            format!("{pct}%")
        };
        format!("{}/{total}  {position}", row + 1)
    }

    fn marks_for_node(&self, id: &str) -> String {
        self.motion
            .state()
            .marks
            .iter()
            .filter(|(_, node_id)| node_id == id)
            .map(|(ch, _)| format!("'{ch}"))
            .collect::<Vec<_>>()
            .join(" ")
    }

    fn render_help_overlay(&mut self, ctx: &egui::Context) {
        let mut open = self.show_help;
        egui::Window::new("Vim Key Reference")
            .open(&mut open)
            .collapsible(false)
            .resizable(false)
            .anchor(egui::Align2::CENTER_CENTER, egui::Vec2::ZERO)
            .frame(
                egui::Frame::window(&ctx.style())
                    .fill(theme::palette::BG_SURFACE)
                    .stroke(Stroke::new(1.0_f32, theme::palette::BORDER_STRONG))
                    .inner_margin(egui::Margin::same(14)),
            )
            .show(ctx, |ui| {
                ui.set_max_width(640.0);
                egui::ScrollArea::vertical()
                    .max_height(460.0)
                    .show(ui, |ui| {
                        if !self.ime.is_active() {
                            let page = ui.clip_rect().height();
                            let delta = ui.input_mut(|input| {
                                let mut pressed =
                                    |key| i8::from(input.consume_key(egui::Modifiers::NONE, key));
                                let rows =
                                    pressed(egui::Key::ArrowUp) - pressed(egui::Key::ArrowDown);
                                let pages =
                                    pressed(egui::Key::PageUp) - pressed(egui::Key::PageDown);
                                f32::from(rows) * 24.0 + f32::from(pages) * page
                            });
                            if delta != 0.0 {
                                ui.scroll_with_delta_animation(
                                    egui::vec2(0.0, delta),
                                    egui::style::ScrollAnimation::none(),
                                );
                            }
                        }
                        if !self.key_mappings.is_empty() {
                            ui.label(
                                RichText::new("Custom navigation mappings")
                                    .text_style(theme::typography::caption())
                                    .strong()
                                    .color(theme::palette::ACCENT_FOCUS),
                            );
                            for (key, target) in &self.key_mappings {
                                ui.label(
                                    RichText::new(format!(
                                        "{} → {}",
                                        display_key(key),
                                        display_key(target)
                                    ))
                                    .text_style(theme::typography::meta()),
                                );
                            }
                            ui.add_space(theme::spacing::SECTION_GAP);
                        }
                        for (section, entries) in HELP_SECTIONS {
                            ui.label(
                                RichText::new(*section)
                                    .text_style(theme::typography::caption())
                                    .strong()
                                    .color(theme::palette::ACCENT_FOCUS),
                            );
                            ui.add_space(2.0);
                            egui::Grid::new(("help", *section))
                                .num_columns(2)
                                .spacing([16.0, 3.0])
                                .show(ui, |ui| {
                                    for (keys, desc) in *entries {
                                        let Some(keys) = keys.display(&self.key_mappings) else {
                                            continue;
                                        };
                                        ui.label(
                                            RichText::new(keys)
                                                .text_style(theme::typography::meta())
                                                .color(theme::palette::TEXT_PRIMARY),
                                        );
                                        ui.label(
                                            RichText::new(*desc)
                                                .text_style(theme::typography::body())
                                                .color(theme::palette::TEXT_SECONDARY),
                                        );
                                        ui.end_row();
                                    }
                                });
                            ui.add_space(theme::spacing::SECTION_GAP);
                        }
                    });
                ui.separator();
                ui.label(
                    RichText::new("↑ ↓ or Page Up / Down to scroll · Esc, q, ? or F1 to close")
                        .text_style(theme::typography::caption())
                        .color(theme::palette::TEXT_MUTED),
                );
            });
        self.show_help = open;
    }

    fn submit_input(&mut self) {
        match self.motion.state().mode {
            Mode::Search(direction) => {
                self.sync_live_search();
                let query = self.motion.state().input.clone();
                if query.is_empty() {
                    self.motion.cancel_to_normal();
                    self.clear_search_filter(None);
                } else if self.displayed.item_count() == 0 {
                    let restore = self.pre_search_selected.take();
                    self.motion.cancel_to_normal();
                    self.clear_search_filter(restore);
                    self.motion.state_mut().message = Some("No matching title".to_owned());
                } else {
                    self.pre_search_selected = None;
                    self.active_search = Some((query.clone(), direction));
                    let vim_pattern = escape_vim_smartcase_literal(&query);
                    self.motion
                        .commit_filtered_search(&vim_pattern, &query, direction);
                }
            }
            Mode::Command => {
                self.command_completion = None;
                let raw = self.motion.state().input.clone();
                self.motion.cancel_to_normal();
                match parse_ex_command(&raw) {
                    Ok(ExCommand::SelectView(index)) => {
                        self.dispatch(UiCommand::SelectView(index));
                    }
                    Ok(ExCommand::JumpToLine(line)) => {
                        self.motion.jump_to_line(line);
                    }
                    Ok(ExCommand::JumpToLastLine) => {
                        let last = self.displayed.item_count().max(1);
                        self.motion.jump_to_line(last);
                    }
                    Ok(ExCommand::NoHighlight) => {
                        if self.active_search.is_some() {
                            self.clear_search_filter(None);
                        }
                        self.motion.clear_search_highlight();
                    }
                    Ok(ExCommand::SetRelativeNumbers(enabled)) => {
                        self.show_relative_numbers = enabled;
                    }
                    Ok(ExCommand::SetLineNumbers(enabled)) => {
                        self.show_line_numbers = enabled;
                    }
                    Ok(ExCommand::ShowMarks) => {
                        let summary = if self.motion.state().marks.is_empty() {
                            "No marks set".to_owned()
                        } else {
                            self.motion
                                .state()
                                .marks
                                .iter()
                                .map(|(ch, id)| {
                                    let line = self
                                        .displayed
                                        .visible_order()
                                        .iter()
                                        .position(|&idx| self.nodes[idx].id == *id)
                                        .map(|idx| idx + 1)
                                        .unwrap_or(0);
                                    format!("'{ch}:{line}")
                                })
                                .collect::<Vec<_>>()
                                .join("  ")
                        };
                        self.motion.state_mut().message = Some(summary);
                    }
                    Ok(ExCommand::ShowRegisters) => {
                        let yank = self
                            .motion
                            .state()
                            .last_yank
                            .as_deref()
                            .unwrap_or("(empty)");
                        let search = self
                            .motion
                            .state()
                            .search
                            .as_ref()
                            .map(|state| state.pattern.as_str())
                            .unwrap_or("(empty)");
                        self.motion.state_mut().message = Some(format!("\" {yank}   / {search}"));
                    }
                    Ok(ExCommand::ToggleHelp) => {
                        self.show_help = !self.show_help;
                    }
                    Ok(ExCommand::Reload) => {
                        self.reload_vault();
                    }
                    Ok(ExCommand::Quit) => {
                        self.pending_close = true;
                    }
                    Ok(ExCommand::Map { lhs, rhs }) => {
                        self.motion.state_mut().message = Some(
                            match add_mapping(&mut self.key_mappings, &lhs, &rhs) {
                                Ok(()) => format!("{lhs} mapped to {rhs}"),
                                Err(existing) => format!(
                                    "Mapping conflict: {lhs} already maps to {existing}; use :unmap {lhs} first"
                                ),
                            },
                        );
                    }
                    Ok(ExCommand::Unmap { lhs }) => {
                        let message = if self.key_mappings.remove(&lhs).is_some() {
                            format!("Removed mapping for {lhs}")
                        } else {
                            format!("No mapping for {lhs}")
                        };
                        self.motion.state_mut().message = Some(message);
                    }
                    Err(error) => {
                        self.motion.state_mut().message = Some(error);
                    }
                }
            }
            _ => {}
        }
    }

    fn render_header(&self, ui: &mut egui::Ui, commands: &mut Vec<UiCommand>) {
        ui.horizontal(|ui| {
            ui.label(
                RichText::new("EXPONENTIAL")
                    .text_style(theme::typography::brand())
                    .strong()
                    .color(theme::palette::TEXT_SECONDARY),
            );
            ui.add_space(theme::spacing::SECTION_GAP);
            ui.label(
                RichText::new(&self.source_title)
                    .text_style(theme::typography::section())
                    .strong()
                    .color(theme::palette::TEXT_PRIMARY),
            );
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                ui.label(
                    RichText::new(self.source_badge)
                        .text_style(theme::typography::meta())
                        .color(theme::palette::TEXT_MUTED),
                );
                ui.add_space(theme::spacing::SECTION_GAP);
                for (index, view) in self.views.iter().enumerate().rev() {
                    if ui
                        .selectable_label(self.active_view == index, &view.label)
                        .clicked()
                    {
                        commands.push(UiCommand::SelectView(index));
                    }
                }
            });
        });
        ui.add_space(theme::spacing::HEADER_GAP);
        ui.separator();
        ui.add_space(theme::spacing::HEADER_GAP);
        ui.horizontal(|ui| {
            let view = self.active_view();
            ui.label(
                RichText::new(&view.label)
                    .text_style(theme::typography::heading())
                    .strong()
                    .color(theme::palette::TEXT_PRIMARY),
            );
            ui.add_space(theme::spacing::SECTION_GAP);
            let total = self.evaluated.item_count();
            let count_label = if self.active_highlight_query().is_some() {
                format!("{} / {total} items", self.displayed.item_count())
            } else {
                format!("{total} items")
            };
            ui.label(
                RichText::new(count_label)
                    .text_style(theme::typography::caption())
                    .color(theme::palette::TEXT_MUTED),
            );
            if !view.query_source.is_empty() {
                ui.add_space(theme::spacing::SECTION_GAP);
                ui.label(
                    RichText::new(&view.query_source)
                        .text_style(theme::typography::meta())
                        .color(theme::palette::TEXT_MUTED),
                );
            }
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                ui.label(
                    RichText::new(self.shortcut_legend())
                        .text_style(theme::typography::meta())
                        .color(theme::palette::TEXT_MUTED),
                );
            });
        });
        ui.add_space(theme::spacing::SECTION_GAP);
    }

    fn shortcut_legend(&self) -> String {
        let max_view = self.views.len().min(9);
        let view_keys = format!(" 1-{max_view}");
        [
            ([("<Space>", view_keys.as_str())].as_slice(), "VIEWS"),
            (&[("j", ""), ("k", ""), ("h", ""), ("l", "")], "MOVE"),
            (&[("/", "")], "SEARCH"),
            (&[(":", "")], "CMD"),
            (&[("<Space>", " ?")], "HELP"),
        ]
        .into_iter()
        .filter_map(|(sequences, action)| {
            let keys = navigation_shortcuts(sequences, &self.key_mappings)?;
            Some(format!("{keys} {action}"))
        })
        .collect::<Vec<_>>()
        .join("  ")
    }

    fn search_shortcut_hint(&self) -> String {
        navigation_shortcuts(&[("n", ""), ("N", "")], &self.key_mappings).map_or_else(
            || "Esc clear".to_owned(),
            |keys| format!("{keys} step · Esc clear"),
        )
    }

    fn render_body(&self, ui: &mut egui::Ui, state: &mut RenderState<'_>) {
        let view = self.active_view();
        let indented = view.layout == ViewLayout::Outline;

        match &self.displayed {
            EvaluatedView::Flat(items) => {
                if items.is_empty() {
                    render_empty_state(ui);
                    return;
                }
                egui::ScrollArea::vertical()
                    .id_salt(("view", &view.id))
                    .show(ui, |ui| {
                        for &index in items {
                            let depth = if indented {
                                self.nodes[index].level.saturating_sub(1)
                            } else {
                                0
                            };
                            self.render_row(ui, index, depth, false, state);
                        }
                    });
            }
            EvaluatedView::Grouped(sections) => {
                if sections.is_empty() {
                    render_empty_state(ui);
                    return;
                }
                egui::ScrollArea::vertical()
                    .id_salt(("view", &view.id))
                    .show(ui, |ui| {
                        for section in sections {
                            ui.add_space(theme::spacing::SECTION_GAP);
                            ui.label(
                                RichText::new(&section.label)
                                    .text_style(theme::typography::caption())
                                    .strong()
                                    .color(theme::palette::TEXT_SECONDARY),
                            );
                            ui.add_space(theme::spacing::ROW_GAP);
                            for &index in &section.items {
                                let depth = if indented {
                                    self.nodes[index].level.saturating_sub(1)
                                } else {
                                    0
                                };
                                self.render_row(ui, index, depth, false, state);
                            }
                        }
                    });
            }
            EvaluatedView::Board(columns) => {
                const MIN_COLUMN_WIDTH: f32 = 200.0;
                let count = columns.len() as f32;
                let width = count * MIN_COLUMN_WIDTH + (count - 1.0) * ui.spacing().item_spacing.x;
                if width > ui.available_width() {
                    egui::ScrollArea::horizontal()
                        .id_salt(("board-columns", &view.id))
                        .show(ui, |ui| {
                            ui.set_width(width);
                            if let Some(target) = self.render_board(ui, columns, state) {
                                ui.scroll_to_rect(target, None);
                            }
                        });
                } else {
                    self.render_board(ui, columns, state);
                }
            }
        }
    }

    fn render_board(
        &self,
        ui: &mut egui::Ui,
        columns: &[BoardColumn],
        state: &mut RenderState<'_>,
    ) -> Option<egui::Rect> {
        ui.columns(columns.len(), |ui_columns| {
            let mut target = None;
            for (column_ui, column) in ui_columns.iter_mut().zip(columns) {
                column_ui.label(
                    RichText::new(&column.label)
                        .text_style(theme::typography::meta())
                        .strong()
                        .color(theme::status_color(&column.label)),
                );
                column_ui.label(
                    RichText::new(format!("{} items", column.items.len()))
                        .text_style(theme::typography::caption())
                        .color(theme::palette::TEXT_MUTED),
                );
                column_ui.add_space(theme::spacing::HEADER_GAP);
                column_ui.separator();
                let revealed = *state.reveal_consumed;
                let scroll = egui::ScrollArea::vertical()
                    .id_salt(("board", &self.active_view().id, &column.label))
                    .show(column_ui, |ui| {
                        for &index in &column.items {
                            self.render_row(ui, index, 0, true, state);
                        }
                    });
                if !revealed && *state.reveal_consumed {
                    target = Some(scroll.inner_rect);
                }
            }
            target
        })
    }

    fn render_row(
        &self,
        ui: &mut egui::Ui,
        index: usize,
        depth: usize,
        board_card: bool,
        state: &mut RenderState<'_>,
    ) {
        let row_index = state.row_counter;
        state.row_counter += 1;

        let node = &self.nodes[index];
        let active = self.selected_id() == node.id;
        let selected = active || state.visual_selection.contains(&node.id);
        let mut prepared = theme::item_frame(board_card, selected).begin(ui);
        let mut action = None;
        let mut inner_hovered = false;
        let mut inner_focused = false;

        {
            let ui = &mut prepared.content_ui;
            ui.set_width(ui.available_width());
            let title_color = if selected {
                theme::palette::TEXT_PRIMARY
            } else {
                theme::palette::TEXT_SECONDARY
            };
            let title_font = theme::typography::body().resolve(ui.style());
            let title_job =
                highlighted_title_job(&node.title, state.highlight_query, title_color, title_font);
            if board_card {
                ui.vertical(|ui| {
                    let title = ui
                        .add_sized(
                            [ui.available_width(), 0.0],
                            egui::Button::new(title_job)
                                .selected(selected)
                                .fill(Color32::TRANSPARENT)
                                .stroke(Stroke::NONE)
                                .wrap(),
                        )
                        .on_hover_text(&node.title);
                    inner_hovered = title.hovered();
                    inner_focused = title.has_focus();
                    if title.clicked() {
                        action = Some(UiCommand::SelectTask(node.id.clone()));
                    }
                    ui.horizontal(|ui| {
                        if let Some(status) = &node.status {
                            ui.label(
                                RichText::new(status)
                                    .text_style(theme::typography::meta())
                                    .color(theme::status_color(status)),
                            );
                        }
                        if let Some(priority) = node.priority {
                            ui.label(
                                RichText::new(format!("[#{priority}]"))
                                    .text_style(theme::typography::meta())
                                    .color(theme::palette::TEXT_MUTED),
                            );
                        }
                        if !node.key.is_empty() {
                            ui.with_layout(
                                egui::Layout::right_to_left(egui::Align::Center),
                                |ui| {
                                    ui.label(
                                        RichText::new(&node.key)
                                            .text_style(theme::typography::meta())
                                            .color(theme::palette::TEXT_MUTED),
                                    );
                                },
                            );
                        }
                    });
                });
            } else {
                ui.horizontal(|ui| {
                    if self.show_line_numbers || self.show_relative_numbers {
                        let gutter_text = if active {
                            if self.show_line_numbers {
                                format!("{:>3}", row_index + 1)
                            } else {
                                "  0".to_owned()
                            }
                        } else if self.show_relative_numbers {
                            let dist = state
                                .selected_row
                                .map_or(row_index + 1, |sel| row_index.abs_diff(sel));
                            format!("{dist:>3}")
                        } else {
                            format!("{:>3}", row_index + 1)
                        };
                        let gutter_color = if active {
                            theme::palette::ACCENT_FOCUS
                        } else {
                            theme::palette::TEXT_MUTED
                        };
                        ui.label(
                            RichText::new(gutter_text)
                                .text_style(theme::typography::meta())
                                .color(gutter_color),
                        );
                    }
                    let row_marks = self.marks_for_node(&node.id);
                    if !row_marks.is_empty() {
                        ui.label(
                            RichText::new(row_marks)
                                .text_style(theme::typography::meta())
                                .color(theme::palette::SEARCH_MATCH_FG),
                        );
                    }
                    ui.add_space(depth as f32 * ui.spacing().indent);
                    let marker = status_marker(node.status.as_deref());
                    ui.label(
                        RichText::new(marker)
                            .text_style(theme::typography::body())
                            .color(theme::status_color(node.status.as_deref().unwrap_or(""))),
                    );
                    ui.add_space(theme::spacing::INLINE_GAP);
                    let title_response = ui.scope(|ui| {
                        // Row frame owns selection/focus chrome; keep SelectableLabel backgroundless
                        // while preserving its accessibility selection state.
                        ui.visuals_mut().selection.bg_fill = Color32::TRANSPARENT;
                        ui.visuals_mut().widgets.active.bg_stroke = Stroke::NONE;
                        ui.selectable_label(selected, title_job)
                    });
                    inner_hovered = title_response.inner.hovered();
                    inner_focused = title_response.inner.has_focus();
                    if title_response.inner.clicked() {
                        action = Some(UiCommand::SelectTask(node.id.clone()));
                    }
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if !node.key.is_empty() {
                            ui.label(
                                RichText::new(&node.key)
                                    .text_style(theme::typography::meta())
                                    .color(theme::palette::TEXT_MUTED),
                            );
                        }
                        if let Some(status) = &node.status {
                            ui.add_space(theme::spacing::SECTION_GAP);
                            ui.label(
                                RichText::new(status)
                                    .text_style(theme::typography::meta())
                                    .color(theme::status_color(status)),
                            );
                        }
                        if let Some(priority) = node.priority {
                            ui.add_space(theme::spacing::SECTION_GAP);
                            ui.label(
                                RichText::new(format!("[#{priority}]"))
                                    .text_style(theme::typography::meta())
                                    .color(theme::palette::TEXT_MUTED),
                            );
                        }
                    });
                });
            }
        }

        let response = prepared.allocate_space(ui).interact(egui::Sense::CLICK);
        if state.first_visible_row.is_none() && response.rect.bottom() > ui.clip_rect().top() {
            *state.first_visible_row = Some(row_index);
        }
        let hovered = response.hovered() || inner_hovered;
        let focused = response.has_focus() || inner_focused;
        let (fill, stroke) = theme::item_frame_style(board_card, selected, hovered);
        prepared.frame.fill = fill;
        prepared.frame.stroke = stroke;
        prepared.paint(ui);

        if response.clicked() {
            action = Some(UiCommand::SelectTask(node.id.clone()));
        }
        if let Some(action) = action {
            state.commands.push(action);
        }
        theme::paint_item_indicators(ui, response.rect, selected, focused);
        if active && self.motion.state().reveal_selection {
            let align = match self.motion.state().scroll_align {
                ScrollAlign::Auto => None,
                ScrollAlign::Center => Some(egui::Align::Center),
                ScrollAlign::Top => Some(egui::Align::TOP),
                ScrollAlign::Bottom => Some(egui::Align::BOTTOM),
            };
            response.scroll_to_me(align);
            *state.reveal_consumed = true;
        }
        ui.add_space(theme::spacing::ROW_GAP);
    }
}

fn remap_key(
    key: crate::vim::VimKey,
    mappings: &BTreeMap<String, String>,
    mode: Mode,
    pending_keys: &str,
) -> crate::vim::VimKey {
    if !matches!(mode, Mode::Normal | Mode::Visual)
        || !pending_keys.bytes().all(|byte| byte.is_ascii_digit())
        || (key.as_str() == "0" && !pending_keys.is_empty())
    {
        return key;
    }
    match mappings.get(key.as_str()) {
        Some(mapped) => crate::vim::VimKey::new(mapped),
        None => key,
    }
}

fn add_mapping(
    mappings: &mut BTreeMap<String, String>,
    lhs: &str,
    rhs: &str,
) -> Result<(), String> {
    if let Some(existing) = mappings.get(lhs) {
        return Err(existing.clone());
    }
    mappings.insert(lhs.to_owned(), rhs.to_owned());
    Ok(())
}

impl eframe::App for BacklogApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        self.show(ctx);
    }
}

fn surrender_focus(ctx: &egui::Context) {
    if let Some(id) = ctx.memory(|memory| memory.focused()) {
        ctx.memory_mut(|memory| memory.surrender_focus(id));
    }
}

fn format_draft_preview(text: &str, cursor_char: usize, visual: Option<(usize, usize)>) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() {
        return "│".to_owned();
    }
    if let Some((lo, hi)) = visual {
        let lo = lo.min(chars.len().saturating_sub(1));
        let hi = hi.min(chars.len().saturating_sub(1));
        let mut out = String::with_capacity(text.len() + 4);
        for (i, ch) in chars.iter().enumerate() {
            if i == lo {
                out.push('«');
            }
            out.push(*ch);
            if i == hi {
                out.push('»');
            }
        }
        return out;
    }
    let idx = cursor_char.min(chars.len());
    let mut out = String::with_capacity(text.len() + 4);
    for (i, ch) in chars.iter().enumerate() {
        if i == idx {
            out.push('[');
            out.push(*ch);
            out.push(']');
        } else {
            out.push(*ch);
        }
    }
    if idx == chars.len() {
        out.push('│');
    }
    out
}

fn render_empty_state(ui: &mut egui::Ui) {
    ui.add_space(theme::spacing::SECTION_GAP);
    ui.label(
        RichText::new("No items match this view.")
            .text_style(theme::typography::body())
            .color(theme::palette::TEXT_MUTED),
    );
}

fn status_marker(status: Option<&str>) -> &'static str {
    match status {
        Some("DONE") => "✓",
        Some("CANCELLED") => "×",
        Some(_) => "○",
        None => "·",
    }
}

fn open_vault_source(
    path: &Path,
    lock_dir: Option<&Path>,
) -> Result<(LoadedSource, VaultAccess), LaunchError> {
    let access = vault::open_access(path, lock_dir).map_err(LaunchError::VaultAccess)?;
    let mut source = load_vault(&access.root).map_err(LaunchError::Vault)?;
    source.badge = WRITABLE_VAULT_BADGE;
    Ok((source, access))
}

fn run_loaded(
    source: LoadedSource,
    vim_backend: VimBackendChoice,
    vault: Option<VaultAccess>,
) -> Result<(), LaunchError> {
    let window_title = format!("Exponential — {}", source.title);
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title(window_title)
            .with_inner_size([1120.0, 760.0])
            .with_min_inner_size([700.0, 480.0]),
        ..Default::default()
    };
    let today = today_utc();
    let app = BacklogApp::with_views_backend_and_vault(
        source,
        built_in_views(),
        BuiltInView::Backlog.index(),
        today,
        vim_backend,
        vault,
    )?;
    eframe::run_native(
        "Exponential",
        options,
        Box::new(move |ctx| {
            theme::configure_fonts(&ctx.egui_ctx);
            Ok(Box::new(app))
        }),
    )
    .map_err(LaunchError::App)
}

pub fn run() -> Result<(), LaunchError> {
    run_with_backend(VimBackendChoice::Auto)
}

pub fn run_with_backend(vim_backend: VimBackendChoice) -> Result<(), LaunchError> {
    run_loaded(parse_snapshot(BACKLOG), vim_backend, None)
}

pub fn run_vault(path: &Path) -> Result<(), LaunchError> {
    run_vault_with_backend(path, VimBackendChoice::Auto)
}

pub fn run_vault_with_backend(
    path: &Path,
    vim_backend: VimBackendChoice,
) -> Result<(), LaunchError> {
    run_vault_with_options(path, None, vim_backend)
}

pub fn run_vault_with_options(
    path: &Path,
    lock_dir: Option<&Path>,
    vim_backend: VimBackendChoice,
) -> Result<(), LaunchError> {
    let (source, access) = open_vault_source(path, lock_dir)?;
    run_loaded(source, vim_backend, Some(access))
}

#[cfg(test)]
mod tests {
    #[cfg(all(feature = "ui-snapshots", target_os = "linux"))]
    mod ui_snapshots;

    use super::*;

    #[test]
    fn remappings_apply_only_at_navigation_command_boundaries() {
        let mappings = BTreeMap::from([(";".to_owned(), "j".to_owned())]);
        for mode in [Mode::Normal, Mode::Visual] {
            assert_eq!(
                remap_key(vim::VimKey::new(";"), &mappings, mode, "").as_str(),
                "j"
            );
            assert_eq!(
                remap_key(vim::VimKey::new(";"), &mappings, mode, "2g").as_str(),
                ";"
            );
        }
        for mode in [
            Mode::Insert,
            Mode::Command,
            Mode::Search(SearchDirection::Forward),
            Mode::DraftNormal,
        ] {
            assert_eq!(
                remap_key(vim::VimKey::new(";"), &mappings, mode, "").as_str(),
                ";"
            );
        }
    }

    fn assert_mapping_contract(backend: VimBackendChoice) {
        let mut harness = Harness::new_state(
            |ctx, app| app.show(ctx),
            app_from_org_with_backend(FIXTURE, backend),
        );
        run_command(&mut harness, "map x j");
        run_command(&mut harness, "map x k");
        harness.get_by_label("Mapping conflict: x already maps to j; use :unmap x first");
        assert_eq!(harness.state().selected_id(), "task-first");

        harness.press_key(egui::Key::Num2);
        harness.run();
        harness.press_key(egui::Key::X);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-second");

        run_command(&mut harness, "unmap x");
        harness.press_key(egui::Key::X);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-second");

        run_command(&mut harness, "map x g");
        run_command(&mut harness, "map g k");
        harness.press_key(egui::Key::X);
        harness.run();
        harness.get_by_label("First item");
        assert_eq!(harness.query_all_by_label("g").count(), 2);
        assert!(harness.query(By::new().label("x")).is_none());
        harness.press_key(egui::Key::G);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-first");
        assert!(harness.query(By::new().label("First item")).is_none());

        run_command(&mut harness, "map 2 j");
        harness.get_by_label("Keys 1–9 are reserved for counts");
        run_command(&mut harness, "map 0 j");
        for (digit, expected) in [
            (egui::Key::Num2, "task-tenth"),
            (egui::Key::Num0, "task-ninth"),
        ] {
            harness.press_key(egui::Key::Num1);
            harness.run();
            harness.press_key(digit);
            harness.run();
            press_modified_key(&mut harness, egui::Key::G, egui::Modifiers::SHIFT);
            harness.run();
            assert_eq!(harness.state().selected_id(), expected);
        }
        harness.press_key(egui::Key::Num0);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-done");
    }

    #[test]
    fn counted_mappings_and_literal_continuations_work_on_builtin() {
        assert_mapping_contract(VimBackendChoice::Builtin);
    }

    #[test]
    fn counted_mappings_and_literal_continuations_work_on_neovim_when_available() {
        if nvim_available() {
            assert_mapping_contract(VimBackendChoice::Nvim);
        }
    }

    #[test]
    fn key_reference_shows_active_and_displaced_shortcuts() {
        let mut harness = harness();
        run_command(&mut harness, "map x j");
        run_command(&mut harness, "map j k");
        harness.press_key(egui::Key::F1);
        harness.run();
        harness.get_by_label("x / ↓");
        harness.get_by_label("k / j / ↑");
        assert!(harness.query(By::new().label("j / ↓")).is_none());
        let before = harness
            .get_by_label("Next search match")
            .bounding_box()
            .unwrap();
        harness.press_key(egui::Key::PageDown);
        harness.run();
        let after = harness
            .get_by_label("Next search match")
            .bounding_box()
            .unwrap();
        assert!(after.y0 < before.y0);
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert!(harness.query(By::new().label("x / ↓")).is_none());

        run_command(&mut harness, "unmap x");
        run_command(&mut harness, "unmap j");
        run_command(&mut harness, "map x g");
        run_command(&mut harness, "help");
        harness.get_by_label("j / ↓");
        harness.get_by_label("gg / xg");
    }

    #[test]
    fn header_and_search_hints_follow_active_bindings() {
        let mut harness = harness();
        harness.get_by_label(SHORTCUT_LEGEND);
        run_command(&mut harness, "map / j");
        assert!(harness.query(By::new().label_contains(" SEARCH")).is_none());
        run_command(&mut harness, "map s /");
        harness.get(By::new().label_contains("  s SEARCH  "));

        run_command(&mut harness, "map n j");
        run_command(&mut harness, "map x n");
        harness.press_key(egui::Key::S);
        harness.run();
        harness
            .input_mut()
            .events
            .push(egui::Event::Text("task".into()));
        harness.run();
        harness.press_key(egui::Key::Enter);
        harness.run();
        harness.get_by_label("x / N step · Esc clear");
        assert_eq!(harness.state().selected_id(), "task-first");
        harness.press_key(egui::Key::X);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-second");
    }

    fn run_command(harness: &mut Harness<'_, BacklogApp>, command: &str) {
        harness.press_key(egui::Key::Colon);
        harness.run();
        harness
            .input_mut()
            .events
            .push(egui::Event::Text(command.to_owned()));
        harness.run();
        harness.press_key(egui::Key::Enter);
        harness.run();
    }
    use crate::source::{local_date_from_ymd, parse_org_files};
    use egui::Vec2;
    use egui_kittest::{Harness, kittest::By, kittest::Queryable};
    use exponential_core::parse_query;
    use exponential_index::Index;

    const FIXTURE: &str = include_str!("../tests/fixtures/backlog.org");
    const SHORTCUT_LEGEND: &str =
        "Space 1-5 VIEWS  j / k / h / l MOVE  / SEARCH  : CMD  Space ? HELP";

    const MULTI_VIEW_FIXTURE: &str = "\
#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED

* Core epic
:PROPERTIES:
:ID: epic-core
:EXP_TYPE: epic
:END:
** INBOX Triage incoming note
:PROPERTIES:
:ID: task-inbox-1
:EXP_KEY: INB-1
:END:
** INBOX Sort capture queue
:PROPERTIES:
:ID: task-inbox-2
:EXP_KEY: INB-2
:END:
** TODO Zebra unranked task
:PROPERTIES:
:ID: task-unranked
:EXP_KEY: CORE-1
:END:
** TODO Alpha ranked task
:PROPERTIES:
:ID: task-rank-2
:EXP_KEY: CORE-2
:EXP_RANK: 0020
:END:
** TODO Beta top-ranked task
:PROPERTIES:
:ID: task-rank-1
:EXP_KEY: CORE-3
:EXP_RANK: 0010
:END:
** ACTIVE [#A] Shipping work :ops:
DEADLINE: <2026-12-21 Mon>
:PROPERTIES:
:ID: task-active
:EXP_KEY: CORE-4
:END:
** WAITING [#B] External review :ops:
:PROPERTIES:
:ID: task-waiting
:EXP_KEY: CORE-5
:END:
** DONE Completed milestone
:PROPERTIES:
:ID: task-done
:EXP_KEY: CORE-6
:END:
** TODO Hidden archived task :ARCHIVE:
:PROPERTIES:
:ID: task-archived
:EXP_KEY: CORE-7
:END:
* Reference notes
:PROPERTIES:
:ID: note-ref
:END:
";

    fn app_from_org(source: &str) -> BacklogApp {
        BacklogApp::from_loaded(parse_snapshot(source), LocalDate::from_day_number(0)).unwrap()
    }

    fn app_from_org_with_backend(source: &str, backend: VimBackendChoice) -> BacklogApp {
        BacklogApp::from_loaded_with_backend(
            parse_snapshot(source),
            LocalDate::from_day_number(0),
            backend,
        )
        .unwrap()
    }

    fn harness() -> Harness<'static, BacklogApp> {
        Harness::new_state(
            |ctx, app| {
                theme::configure_fonts(ctx);
                app.show(ctx);
            },
            app_from_org(FIXTURE),
        )
    }

    struct TestVault {
        _root: tempfile::TempDir,
        vault: std::path::PathBuf,
        locks: std::path::PathBuf,
    }

    impl TestVault {
        fn new(files: &[(&str, &str)]) -> Self {
            let root = tempfile::tempdir().unwrap();
            let vault = root.path().join("vault");
            let locks = root.path().join("locks");
            std::fs::create_dir_all(&vault).unwrap();
            std::fs::create_dir_all(&locks).unwrap();
            for (relative, contents) in files {
                let path = vault.join(relative);
                if let Some(parent) = path.parent() {
                    std::fs::create_dir_all(parent).unwrap();
                }
                std::fs::write(path, contents).unwrap();
            }
            Self {
                _root: root,
                vault,
                locks,
            }
        }

        fn path(&self, relative: &str) -> std::path::PathBuf {
            self.vault.join(relative)
        }

        fn app_with_backend(&self, backend: VimBackendChoice) -> BacklogApp {
            BacklogApp::open_vault_with_backend(
                &self.vault,
                Some(&self.locks),
                LocalDate::from_day_number(0),
                backend,
            )
            .unwrap()
        }

        fn app(&self) -> BacklogApp {
            self.app_with_backend(VimBackendChoice::Builtin)
        }
    }

    fn writable_harness(vault: &TestVault) -> Harness<'static, BacklogApp> {
        Harness::new_state(
            |ctx, app| {
                theme::configure_fonts(ctx);
                app.show(ctx);
            },
            vault.app(),
        )
    }

    fn type_text(harness: &mut Harness<'_, BacklogApp>, text: &str) {
        harness
            .input_mut()
            .events
            .push(egui::Event::Text(text.to_owned()));
        harness.run();
    }

    fn assert_no_keyboard_focus(harness: &Harness<'_, BacklogApp>) {
        assert_eq!(harness.ctx.memory(|memory| memory.focused()), None);
    }

    fn press_modified_key(
        harness: &mut Harness<'_, BacklogApp>,
        key: egui::Key,
        modifiers: egui::Modifiers,
    ) {
        let input = harness.input_mut();
        input.events.push(egui::Event::Key {
            key,
            physical_key: Some(key),
            pressed: true,
            repeat: false,
            modifiers,
        });
    }

    fn press_leader_view(harness: &mut Harness<'_, BacklogApp>, key: egui::Key) {
        harness.press_key(egui::Key::Space);
        harness.run();
        harness.press_key(key);
        harness.run();
    }

    fn nvim_available() -> bool {
        let program = std::env::var_os("EXPONENTIAL_NVIM_BIN")
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| std::ffi::OsString::from("nvim"));
        std::process::Command::new(program)
            .arg("--version")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    }

    fn assert_vim_motion_contract(backend: VimBackendChoice) {
        let vault = TestVault::new(&[("fixture.org", MULTI_VIEW_FIXTURE)]);
        let original = std::fs::read(vault.path("fixture.org")).unwrap();
        let mut harness = Harness::new_state(
            |ctx, app| {
                theme::configure_fonts(ctx);
                app.show(ctx);
            },
            vault.app_with_backend(backend),
        );

        // Numeric count motion: 3j jumps 3 tasks down in Backlog.
        harness.press_key(egui::Key::Num3);
        harness.run();
        harness.press_key(egui::Key::J);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-rank-2");

        // Boundary jump: gg -> top, G -> bottom.
        harness.press_key(egui::Key::G);
        harness.run();
        harness.press_key(egui::Key::G);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-inbox-1");

        press_modified_key(
            &mut harness,
            egui::Key::G,
            egui::Modifiers {
                shift: true,
                ..Default::default()
            },
        );
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-done");

        // Leader switch to Board (<Space>5) and 2D column h/l navigation.
        press_leader_view(&mut harness, egui::Key::Num5);
        assert_eq!(harness.state().active_view().id, "board");
        // task-done is in COMPLETE (col 3). h moves to WAITING (task-waiting).
        harness.press_key(egui::Key::H);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-waiting");
        // l moves back to COMPLETE (task-done).
        harness.press_key(egui::Key::L);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-done");

        // Cycle views with gT (Board -> List) and search with / + n/N.
        harness.press_key(egui::Key::G);
        harness.run();
        press_modified_key(
            &mut harness,
            egui::Key::T,
            egui::Modifiers {
                shift: true,
                ..Default::default()
            },
        );
        harness.run();
        assert_eq!(harness.state().active_view().id, "list");

        harness.press_key(egui::Key::Slash);
        harness.run();
        harness
            .input_mut()
            .events
            .push(egui::Event::Text("task".into()));
        harness.run();
        // Live narrowing hides non-matching titles and selects first match before Enter.
        assert!(harness.query(By::new().label("Shipping work")).is_none());
        assert!(
            harness
                .query(By::new().label("Alpha ranked task"))
                .is_some()
        );
        assert_eq!(harness.state().selected_id(), "task-rank-2");
        assert_eq!(harness.state().active_highlight_query(), Some("task"));

        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert_eq!(harness.state().selected_id(), "task-rank-2");
        assert!(harness.query(By::new().label("Shipping work")).is_none());
        assert_eq!(harness.state().active_highlight_query(), Some("task"));

        harness.press_key(egui::Key::N);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-rank-1");

        press_modified_key(
            &mut harness,
            egui::Key::N,
            egui::Modifiers {
                shift: true,
                ..Default::default()
            },
        );
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-rank-2");

        // Visual range + anchor flip with o works inside narrowed results.
        harness.press_key(egui::Key::V);
        harness.run();
        harness.press_key(egui::Key::J);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Visual);
        assert_eq!(harness.state().selected_id(), "task-rank-1");
        harness.press_key(egui::Key::O);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-rank-2");
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);

        // Esc in Normal clears the search filter while keeping the selected task.
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().active_highlight_query(), None);
        assert_eq!(harness.state().selected_id(), "task-rank-2");
        assert!(harness.query(By::new().label("Shipping work")).is_some());

        // Outline h/l hierarchy navigation (<Space>3).
        press_leader_view(&mut harness, egui::Key::Num3);
        assert_eq!(harness.state().active_view().id, "outline");
        harness.press_key(egui::Key::H);
        harness.run();
        assert_eq!(harness.state().selected_id(), "epic-core");
        harness.press_key(egui::Key::L);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-inbox-1");

        // Modal title editing: i -> type at start -> Esc (DraftNormal) -> x -> Esc (Normal).
        harness.press_key(egui::Key::I);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Insert);
        harness
            .input_mut()
            .events
            .push(egui::Event::Text("hello world".into()));
        harness.run();
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::DraftNormal);
        harness.press_key(egui::Key::Num0);
        harness.run();
        harness.press_key(egui::Key::X);
        harness.run();
        assert_eq!(
            harness.state().motion.state().input,
            "ello worldTriage incoming note"
        );
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert!(harness.state().motion.state().input.is_empty());
        assert_eq!(std::fs::read(vault.path("fixture.org")).unwrap(), original);
    }

    #[test]
    fn vim_motion_contract_passes_on_builtin_backend() {
        assert_vim_motion_contract(VimBackendChoice::Builtin);
    }

    #[test]
    fn vim_motion_contract_passes_on_neovim_daemon_when_available() {
        if !nvim_available() {
            return;
        }
        assert_vim_motion_contract(VimBackendChoice::Nvim);
    }

    #[test]
    fn pending_navigation_shows_and_clears_contextual_key_help() {
        let mut harness = harness();
        assert!(harness.query(By::new().label("First item")).is_none());

        harness.press_key(egui::Key::G);
        harness.run();
        harness.get_by_label("First item");
        assert!(harness.query(By::new().label("Switch view")).is_none());

        harness.press_key(egui::Key::Escape);
        harness.run();
        assert!(harness.query(By::new().label("First item")).is_none());

        harness.press_key(egui::Key::Space);
        harness.run();
        harness.get_by_label("Switch view");
        assert!(harness.query(By::new().label("First item")).is_none());

        harness.press_key(egui::Key::Num3);
        harness.run();
        assert_eq!(harness.state().active_view().id, "outline");
        assert!(harness.query(By::new().label("Switch view")).is_none());
    }

    #[test]
    fn mode_indicator_tracks_visual_and_command_transitions() {
        let mut harness = harness();
        harness.get_by_label("NORMAL");

        harness.press_key(egui::Key::V);
        harness.run();
        harness.get_by_label("VISUAL");

        harness.press_key(egui::Key::Escape);
        harness.run();
        harness.get_by_label("NORMAL");

        harness.press_key(egui::Key::Colon);
        harness.run();
        harness.get_by_label("COMMAND");

        harness.press_key(egui::Key::Escape);
        harness.run();
        harness.get_by_label("NORMAL");
    }

    #[test]
    fn command_search_completes_and_executes_a_matching_name() {
        let mut harness = harness();
        harness.press_key(egui::Key::Colon);
        harness.run();
        harness
            .input_mut()
            .events
            .push(egui::Event::Text("oard".into()));
        harness.run();
        harness.press_key(egui::Key::Tab);
        harness.run();
        assert_eq!(harness.state().motion.state().input, "board");
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().active_view().id, "board");
    }

    #[test]
    fn command_search_cycles_matches_with_tab() {
        let mut harness = harness();
        harness.press_key(egui::Key::Colon);
        harness.run();
        harness
            .input_mut()
            .events
            .push(egui::Event::Text("b".into()));
        harness.run();
        harness.press_key(egui::Key::Tab);
        harness.run();
        assert_eq!(harness.state().motion.state().input, "backlog");
        harness.press_key(egui::Key::Tab);
        harness.run();
        assert_eq!(harness.state().motion.state().input, "board");
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().active_view().id, "board");
    }

    #[test]
    fn modal_modes_keep_text_out_of_navigation_and_search_visible_tasks() {
        let vault = TestVault::new(&[("backlog.org", FIXTURE)]);
        let mut harness = writable_harness(&vault);
        harness.press_key(egui::Key::I);
        harness.run();
        harness.get_by_label("INSERT");
        harness
            .input_mut()
            .events
            .push(egui::Event::Text("j2".into()));
        harness.press_key(egui::Key::J);
        harness.press_key(egui::Key::Num2);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-first");
        assert_eq!(harness.state().active_view().id, "backlog");
        assert!(harness.state().motion.state().input.contains("j2"));
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::DraftNormal);
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert!(harness.state().motion.state().input.is_empty());

        harness.press_key(egui::Key::Slash);
        harness.run();
        harness.get_by_label("SEARCH");
        harness
            .input_mut()
            .events
            .push(egui::Event::Text("Second task".into()));
        harness.run();
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-second");
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
    }

    #[test]
    fn shifted_colon_opens_command_and_modified_navigation_is_ignored() {
        let mut harness = harness();
        press_modified_key(
            &mut harness,
            egui::Key::Colon,
            egui::Modifiers {
                shift: true,
                ..Default::default()
            },
        );
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Command);

        harness.press_key(egui::Key::Escape);
        harness.run();
        press_modified_key(
            &mut harness,
            egui::Key::J,
            egui::Modifiers {
                mac_cmd: true,
                ..Default::default()
            },
        );
        harness.run();
        press_modified_key(
            &mut harness,
            egui::Key::Num5,
            egui::Modifiers {
                shift: true,
                ..Default::default()
            },
        );
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-first");
        assert_eq!(harness.state().active_view().id, "backlog");
    }

    #[test]
    fn tab_can_leave_a_mode_input_after_initial_focus() {
        let mut harness = harness();
        harness.press_key(egui::Key::Slash);
        harness.run();
        let input_focus = harness.ctx.memory(|memory| memory.focused());
        assert!(input_focus.is_some());

        harness.press_key(egui::Key::Tab);
        harness.run();
        let tab_focus = harness.ctx.memory(|memory| memory.focused());
        assert_ne!(tab_focus, input_focus);
        harness.run();
        assert_eq!(harness.ctx.memory(|memory| memory.focused()), tab_focus);
    }

    #[test]
    fn command_mode_selects_each_built_in_view() {
        for (command, view_id) in [
            ("inbox", "inbox"),
            ("backlog", "backlog"),
            ("outline", "outline"),
            ("list", "list"),
            ("board", "board"),
        ] {
            let mut harness = harness();
            harness.press_key(egui::Key::Colon);
            harness.run();
            harness
                .input_mut()
                .events
                .push(egui::Event::Text(command.to_owned()));
            harness.run();
            harness.press_key(egui::Key::Enter);
            harness.run();
            assert_eq!(harness.state().active_view().id, view_id, "{command}");
        }
    }

    #[test]
    fn search_narrows_live_steps_with_arrows_and_restores_on_escape() {
        let mut harness =
            Harness::new_state(|ctx, app| app.show(ctx), app_from_org(MULTI_VIEW_FIXTURE));
        press_leader_view(&mut harness, egui::Key::Num4);
        assert_eq!(harness.state().selected_id(), "task-inbox-1");

        // Typing narrows live and Escape cancels back to original selection + full list.
        harness.press_key(egui::Key::Slash);
        harness.run();
        harness
            .input_mut()
            .events
            .push(egui::Event::Text("task".into()));
        harness.run();
        assert_eq!(harness.state().displayed.item_count(), 3);
        assert_eq!(harness.state().selected_id(), "task-rank-2");
        assert!(harness.query(By::new().label("Shipping work")).is_none());

        // ArrowDown navigates live-narrowed matches while still typing in SEARCH.
        harness.press_key(egui::Key::ArrowDown);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-rank-1");

        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert_eq!(harness.state().selected_id(), "task-inbox-1");
        assert_eq!(harness.state().displayed.item_count(), 8);
        assert!(harness.query(By::new().label("Shipping work")).is_some());

        // Submitting keeps narrowed results and highlight; n cycles; Esc clears while keeping selection.
        harness.press_key(egui::Key::Slash);
        harness.run();
        harness
            .input_mut()
            .events
            .push(egui::Event::Text("task".into()));
        harness.run();
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-rank-2");
        assert_eq!(harness.state().displayed.item_count(), 3);
        assert_eq!(harness.state().active_highlight_query(), Some("task"));

        harness.press_key(egui::Key::N);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-rank-1");

        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-rank-1");
        assert_eq!(harness.state().displayed.item_count(), 8);
        assert_eq!(harness.state().active_highlight_query(), None);
    }

    #[test]
    fn ime_composition_does_not_dispatch_escape_or_submit_search() {
        let mut harness = harness();
        harness.press_key(egui::Key::Slash);
        harness.run();
        harness
            .input_mut()
            .events
            .push(egui::Event::Ime(egui::ImeEvent::Preedit("Second".into())));
        harness.press_key(egui::Key::Escape);
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(
            harness.state().motion.state().mode,
            Mode::Search(SearchDirection::Forward)
        );
        assert_eq!(harness.state().selected_id(), "task-first");
    }

    #[test]
    fn visual_yank_copies_only_the_selected_range() {
        let mut harness =
            Harness::new_state(|ctx, app| app.show(ctx), app_from_org(MULTI_VIEW_FIXTURE));
        harness.press_key(egui::Key::V);
        harness.run();
        harness.press_key(egui::Key::J);
        harness.run();

        press_modified_key(&mut harness, egui::Key::Y, egui::Modifiers::NONE);
        harness.step();
        assert!(
            harness
                .output()
                .platform_output
                .commands
                .iter()
                .any(|command| {
                    matches!(command, egui::OutputCommand::CopyText(text)
                if text == "Triage incoming note\nSort capture queue")
                })
        );
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
    }

    #[test]
    fn visual_mode_selects_the_inclusive_range_in_query_order() {
        let mut harness =
            Harness::new_state(|ctx, app| app.show(ctx), app_from_org(MULTI_VIEW_FIXTURE));
        harness.press_key(egui::Key::V);
        harness.run();
        harness.press_key(egui::Key::J);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Visual);
        assert_eq!(
            harness.get_by_label("Sort capture queue").toggled(),
            Some(egui::accesskit::Toggled::True)
        );
        assert_eq!(
            harness.get_by_label("Triage incoming note").toggled(),
            Some(egui::accesskit::Toggled::True)
        );
        harness.press_key(egui::Key::V);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert_eq!(
            harness.get_by_label("Triage incoming note").toggled(),
            Some(egui::accesskit::Toggled::False)
        );
    }

    #[test]
    fn fixture_renders_tasks_statuses_and_epic_group_without_decoys() {
        let harness = harness();
        assert_eq!(harness.state().active_view().id, "backlog");
        assert!(harness.query(By::new().label("Alpha epic")).is_some());
        assert!(harness.query(By::new().label("First task")).is_some());
        assert!(harness.get_all(By::new().label("TODO")).count() >= 1);
        assert!(
            harness
                .query(By::new().label("A plain heading decoy"))
                .is_none()
        );
    }

    #[test]
    fn inbox_view_filters_strictly_to_inbox_tasks_via_saved_query() {
        let mut populated =
            Harness::new_state(|ctx, app| app.show(ctx), app_from_org(MULTI_VIEW_FIXTURE));

        press_leader_view(&mut populated, egui::Key::Num1);
        assert_eq!(populated.state().active_view().id, "inbox");
        assert_eq!(
            populated.state().active_view().query,
            parse_query("kind:task state:INBOX").unwrap()
        );
        assert!(
            populated
                .query(By::new().label("Triage incoming note"))
                .is_some()
        );
        assert!(
            populated
                .query(By::new().label("Sort capture queue"))
                .is_some()
        );
        assert!(
            populated
                .query(By::new().label("Alpha ranked task"))
                .is_none()
        );
        assert!(populated.query(By::new().label("Shipping work")).is_none());
        assert!(populated.query(By::new().label("Core epic")).is_none());
        assert!(
            populated
                .query(By::new().label("Reference notes"))
                .is_none()
        );

        let mut empty_inbox = harness();
        press_leader_view(&mut empty_inbox, egui::Key::Num1);
        assert!(
            empty_inbox
                .query(By::new().label("No items match this view."))
                .is_some()
        );
    }

    #[test]
    fn vault_query_results_reach_the_inbox_and_keep_the_selected_task_on_the_board() {
        let vault = tempfile::tempdir().unwrap();
        std::fs::write(vault.path().join("project.org"), MULTI_VIEW_FIXTURE).unwrap();
        std::fs::write(
            vault.path().join("queue.org"),
            "#+TODO: INBOX TODO | DONE\n* INBOX Second file capture\n:PROPERTIES:\n:ID: second-file-capture\n:END:\n",
        )
        .unwrap();
        let app = BacklogApp::from_loaded(
            load_vault(vault.path()).unwrap(),
            LocalDate::from_day_number(0),
        )
        .unwrap();
        let mut harness = Harness::new_state(|ctx, app| app.show(ctx), app);

        harness.get_by_label("Inbox").click();
        harness.run();
        harness.get_by_label("Triage incoming note");
        assert!(harness.query(By::new().label("Shipping work")).is_none());
        harness.get_by_label("Second file capture").click();
        harness.run();

        press_leader_view(&mut harness, egui::Key::Num5);
        harness.get_by_label("IN PROGRESS");
        assert_eq!(harness.state().selected_id(), "second-file-capture");
        harness.get_by_label("Second file capture");
    }

    #[test]
    fn all_five_views_share_selection_identity_and_respect_board_rank_order() {
        let mut harness =
            Harness::new_state(|ctx, app| app.show(ctx), app_from_org(MULTI_VIEW_FIXTURE));
        assert_eq!(harness.state().active_view().id, "backlog");
        assert_eq!(harness.state().selected_id(), "task-inbox-1");
        assert!(
            harness
                .query(By::new().label("Hidden archived task"))
                .is_none()
        );

        harness.get_by_label("Beta top-ranked task").click();
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-rank-1");

        // Outline (3) preserves epics, notes, and tasks while keeping selection identity.
        press_leader_view(&mut harness, egui::Key::Num3);
        assert_eq!(harness.state().active_view().id, "outline");
        assert_eq!(harness.state().selected_id(), "task-rank-1");
        assert!(harness.query(By::new().label("Core epic")).is_some());
        assert!(harness.query(By::new().label("Reference notes")).is_some());

        // List (4) renders a flat query-sorted task list without epic section headers.
        harness.get_by_label("List").click();
        harness.run();
        assert_eq!(harness.state().active_view().id, "list");
        assert_eq!(harness.state().selected_id(), "task-rank-1");
        assert!(harness.query(By::new().label("Core epic")).is_none());
        let list_ids: Vec<&str> = harness
            .state()
            .evaluated
            .visible_order()
            .into_iter()
            .map(|idx| harness.state().nodes[idx].id.as_str())
            .collect();
        assert_eq!(list_ids[0], "task-rank-2");
        assert_eq!(list_ids[1], "task-rank-1");

        // Board (5) preserves selection and orders EXP_RANK cards before unranked cards.
        press_leader_view(&mut harness, egui::Key::Num5);
        assert_eq!(harness.state().active_view().id, "board");
        assert_eq!(harness.state().selected_id(), "task-rank-1");
        assert!(harness.query(By::new().label("TO DO")).is_some());
        assert!(harness.query(By::new().label("IN PROGRESS")).is_some());
        assert!(harness.get_all(By::new().label("WAITING")).count() >= 2);
        assert!(harness.query(By::new().label("COMPLETE")).is_some());

        // Moving down in TO DO advances from rank 0010 -> rank 0020 -> unranked outline order.
        harness.press_key(egui::Key::J);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-rank-2");

        harness.press_key(egui::Key::J);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-inbox-1");

        // Switching to Inbox (1) keeps the INBOX item selected and visible.
        press_leader_view(&mut harness, egui::Key::Num1);
        assert_eq!(harness.state().active_view().id, "inbox");
        assert_eq!(harness.state().selected_id(), "task-inbox-1");
    }

    #[test]
    fn board_navigates_custom_workflow_with_more_than_four_columns() {
        let org = "\
#+TODO: TRIAGE(t) READY(r) REVIEW(v) VERIFY(y) | SHIPPED(s!) DROPPED(d)
* READY First task
:PROPERTIES:
:ID: first
:END:
* SHIPPED Sent release
:PROPERTIES:
:ID: shipped
:END:
* DROPPED Retired release
:PROPERTIES:
:ID: dropped
:END:
";
        let mut harness = Harness::builder().with_size([1080.0, 620.0]).build_state(
            |ctx, app| {
                theme::configure_fonts(ctx);
                app.show(ctx);
            },
            app_from_org(org),
        );
        press_leader_view(&mut harness, egui::Key::Num5);
        let verify = harness.get_by_label("VERIFY").bounding_box().unwrap();
        let shipped = harness.get_by_label("Sent release").bounding_box().unwrap();
        assert!(verify.x0 < shipped.x0);
        assert_eq!(harness.state().selected_id(), "first");
        harness.press_key(egui::Key::L);
        harness.run();
        assert_eq!(harness.state().selected_id(), "shipped");
        harness.press_key(egui::Key::L);
        harness.run();
        assert_eq!(harness.state().selected_id(), "dropped");
        let dropped = harness
            .get_by_label("Retired release")
            .bounding_box()
            .unwrap();
        assert!(dropped.x1 <= 1080.0, "{dropped:?}");
    }

    #[test]
    fn custom_saved_query_view_renders_identically_to_core_query() {
        let query_source = "kind:task tag:ops archived:false group:priority sort:deadline";
        let custom =
            ViewDefinition::from_query("ops", "Ops Queue", query_source, ViewLayout::List).unwrap();
        assert_eq!(custom.query, parse_query(query_source).unwrap());

        let today = local_date_from_ymd(2026, 12, 20).unwrap();
        let app =
            BacklogApp::with_views(parse_snapshot(MULTI_VIEW_FIXTURE), vec![custom], 0, today)
                .unwrap();
        let harness = Harness::new_state(|ctx, app| app.show(ctx), app);

        assert!(harness.get_all(By::new().label("Ops Queue")).count() >= 1);
        assert!(harness.query(By::new().label("PRIORITY A")).is_some());
        assert!(harness.query(By::new().label("PRIORITY B")).is_some());
        assert!(harness.query(By::new().label("Shipping work")).is_some());
        assert!(harness.query(By::new().label("External review")).is_some());
        assert!(
            harness
                .query(By::new().label("Alpha ranked task"))
                .is_none()
        );
    }

    #[test]
    fn outline_includes_file_node_with_file_level_id() {
        let source = ":PROPERTIES:\n:ID: file-project\n:EXP_TYPE: project\n:END:\n#+TITLE: Project notes\n* TODO First task\n:PROPERTIES:\n:ID: task-first\n:END:\n";
        let app = app_from_org(source);
        assert_eq!(app.active_view().id, "backlog");
        assert!(app.nodes.iter().any(|node| node.id == "file-project"));

        let mut harness = Harness::new_state(|ctx, app| app.show(ctx), app);
        press_leader_view(&mut harness, egui::Key::Num3);
        assert_eq!(harness.state().active_view().id, "outline");
        assert!(
            harness
                .state()
                .evaluated
                .visible_order()
                .iter()
                .any(|&index| { harness.state().nodes[index].id == "file-project" })
        );

        assert!(harness.query(By::new().label("Project notes")).is_some());
        assert!(harness.query(By::new().label("First task")).is_some());
    }

    #[test]
    fn outline_displays_file_path_when_file_title_is_missing() {
        let source = ":PROPERTIES:\n:ID: file-project\n:EXP_TYPE: project\n:END:\n* TODO First task\n:PROPERTIES:\n:ID: task-first\n:END:\n";
        let app = app_from_org(source);
        let mut harness = Harness::new_state(|ctx, app| app.show(ctx), app);
        press_leader_view(&mut harness, egui::Key::Num3);

        assert!(harness.query(By::new().label("TODO.org")).is_some());
        assert!(harness.query(By::new().label("First task")).is_some());

        let query =
            ViewDefinition::from_query("path-search", "Path search", "TODO.org", ViewLayout::List)
                .unwrap();
        let app = BacklogApp::with_views(
            parse_snapshot(source),
            vec![query],
            0,
            LocalDate::from_day_number(0),
        )
        .unwrap();
        assert!(app.evaluated.visible_order().is_empty());
    }

    #[test]
    fn saved_query_text_uses_index_fts_token_matching() {
        let files = [(
            "tasks.org",
            "#+TODO: TODO | DONE\n* TODO Beta release\n:PROPERTIES:\n:ID: beta\n:END:\n",
        )];
        let source = LoadedSource {
            title: "Test".to_owned(),
            badge: "TEST",
            file_count: 1,
            files: files
                .iter()
                .map(|(path, content)| ((*path).to_owned(), (*content).to_owned()))
                .collect(),
            nodes: parse_org_files(files),
        };
        let query =
            ViewDefinition::from_query("partial", "Partial", "bet", ViewLayout::List).unwrap();
        let app = BacklogApp::with_views(
            source.clone(),
            vec![query],
            0,
            local_date_from_ymd(2026, 12, 20).unwrap(),
        )
        .unwrap();
        let index = Index::from_files(files).unwrap();
        let expected = index
            .query(
                &app.active_view().query,
                local_date_from_ymd(2026, 12, 20).unwrap(),
            )
            .unwrap();
        assert!(expected.flat().unwrap().is_empty());
        assert!(app.evaluated.visible_order().is_empty());

        let exact = ViewDefinition::from_query("exact", "Exact", "beta", ViewLayout::List).unwrap();
        let app = BacklogApp::with_views(
            source,
            vec![exact],
            0,
            local_date_from_ymd(2026, 12, 20).unwrap(),
        )
        .unwrap();
        assert_eq!(
            app.evaluated
                .visible_order()
                .iter()
                .map(|&idx| app.nodes[idx].id.as_str())
                .collect::<Vec<_>>(),
            ["beta"]
        );
    }

    #[test]
    fn equal_sort_keys_follow_index_id_order_across_files() {
        let files = [
            (
                "a.org",
                "#+TODO: TODO | DONE\n* TODO Same title\n:PROPERTIES:\n:ID: z-id\n:END:\n",
            ),
            (
                "b.org",
                "#+TODO: TODO | DONE\n* TODO Same title\n:PROPERTIES:\n:ID: a-id\n:END:\n",
            ),
        ];
        let source = LoadedSource {
            title: "Test".to_owned(),
            badge: "TEST",
            file_count: 2,
            files: files
                .iter()
                .map(|(path, content)| ((*path).to_owned(), (*content).to_owned()))
                .collect(),
            nodes: parse_org_files(files),
        };
        let view =
            ViewDefinition::from_query("same-title", "Same title", "kind:task", ViewLayout::List)
                .unwrap();
        let index = Index::from_files(files).unwrap();
        let results = index
            .query(&view.query, LocalDate::from_day_number(0))
            .unwrap();
        assert_eq!(
            results
                .flat()
                .unwrap()
                .iter()
                .map(|node| node.id.as_deref().unwrap())
                .collect::<Vec<_>>(),
            ["a-id", "z-id"]
        );
        let app =
            BacklogApp::with_views(source, vec![view], 0, LocalDate::from_day_number(0)).unwrap();
        assert_eq!(
            app.evaluated
                .visible_order()
                .iter()
                .map(|&idx| app.nodes[idx].id.as_str())
                .collect::<Vec<_>>(),
            ["a-id", "z-id"]
        );
    }

    #[test]
    fn wheel_scroll_moves_rows_without_selection_forcing_the_list_back() {
        let mut harness = Harness::builder()
            .with_size(Vec2::new(720.0, 420.0))
            .build_state(
                |ctx, app| {
                    theme::configure_fonts(ctx);
                    app.show(ctx);
                },
                app_from_org(FIXTURE),
            );
        let selected = harness.state().selected_id().to_owned();
        let before = harness.get_by_label("Ninth task").bounding_box().unwrap();
        push_wheel(&mut harness, -1200.0);
        harness.run();
        assert_eq!(harness.state().selected_id(), selected);
        let after = harness.get_by_label("Ninth task").bounding_box().unwrap();
        assert!(
            after.y0 < before.y0,
            "wheel input should move later rows upward: before={before:?}, after={after:?}"
        );
        harness.run_steps(3);
        let settled = harness.get_by_label("Ninth task").bounding_box().unwrap();
        assert!(
            (settled.y0 - after.y0).abs() < 1.0,
            "idle frames must retain the user's scroll position: after={after:?}, settled={settled:?}"
        );

        let header_bottom = harness
            .get_by_label(SHORTCUT_LEGEND)
            .bounding_box()
            .unwrap()
            .y1;
        let visible_task = harness.get_by_label("Twentieth task");
        let visible_before = visible_task.bounding_box().unwrap();
        assert!(
            visible_before.y0 >= header_bottom && visible_before.y1 <= 420.0,
            "pointer target should be visible before selection: {visible_before:?}"
        );
        visible_task.click();
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-twentieth");
        let clicked = harness
            .get_by_label("Twentieth task")
            .bounding_box()
            .unwrap();
        assert!(
            (clicked.y0 - visible_before.y0).abs() < 1.0,
            "pointer selection must not recenter the viewport: before={visible_before:?}, clicked={clicked:?}"
        );
    }

    #[test]
    fn keyboard_navigation_reveals_selection_after_manual_scroll() {
        let mut harness = Harness::builder()
            .with_size(Vec2::new(720.0, 420.0))
            .build_state(
                |ctx, app| {
                    theme::configure_fonts(ctx);
                    app.show(ctx);
                },
                app_from_org(FIXTURE),
            );
        let header_bottom = harness
            .get_by_label(SHORTCUT_LEGEND)
            .bounding_box()
            .unwrap()
            .y1;
        push_wheel(&mut harness, -1200.0);
        harness.run();
        let before = harness
            .get_by_label(
                "A long title that should wrap within a board card without obscuring metadata",
            )
            .bounding_box()
            .unwrap();
        assert!(
            before.y1 < header_bottom || before.y0 > 420.0,
            "keyboard target must be offscreen before navigation: {before:?}"
        );
        harness.press_key(egui::Key::J);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-active");
        let revealed = harness
            .get_by_label(
                "A long title that should wrap within a board card without obscuring metadata",
            )
            .bounding_box()
            .unwrap();
        assert!(
            revealed.y0 >= header_bottom && revealed.y1 <= 420.0,
            "keyboard navigation should reveal the new selection: {revealed:?}"
        );
    }

    #[test]
    fn movement_at_the_first_item_keeps_the_manual_scroll_position() {
        let mut harness = Harness::builder()
            .with_size(Vec2::new(720.0, 420.0))
            .build_state(
                |ctx, app| {
                    theme::configure_fonts(ctx);
                    app.show(ctx);
                },
                app_from_org(FIXTURE),
            );
        push_wheel(&mut harness, -1200.0);
        harness.run();
        let before = harness.get_by_label("First task").bounding_box().unwrap();
        assert!(
            before.y1 < 0.0,
            "the selected first row must start offscreen: {before:?}"
        );
        harness.press_key(egui::Key::K);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-first");
        let after = harness.get_by_label("First task").bounding_box().unwrap();
        assert!(
            (after.y0 - before.y0).abs() < 1.0,
            "clamped movement must preserve manual scroll: before={before:?}, after={after:?}"
        );
    }

    #[test]
    fn tab_focus_and_theme_visuals_are_active_in_rendered_ui() {
        let mut harness = harness();
        let style = harness.ctx.style();
        assert_eq!(style.visuals.panel_fill, theme::palette::BG_CANVAS);
        assert_eq!(style.spacing.item_spacing, theme::spacing::ITEM_SPACING);
        assert_eq!(
            style.visuals.widgets.active.bg_stroke,
            Stroke::new(
                theme::spacing::FOCUS_RING_WIDTH,
                theme::palette::ACCENT_FOCUS
            )
        );

        assert_eq!(harness.ctx.memory(|memory| memory.focused()), None);
        harness.press_key(egui::Key::Tab);
        harness.run();
        let first_focus = harness.ctx.memory(|memory| memory.focused());
        assert!(first_focus.is_some(), "Tab should move keyboard focus");

        harness.press_key(egui::Key::Tab);
        harness.run();
        let second_focus = harness.ctx.memory(|memory| memory.focused());
        assert!(second_focus.is_some());
        assert_ne!(
            first_focus, second_focus,
            "subsequent Tab should advance focus to the next interactive control"
        );
    }

    #[test]
    fn clicking_blank_row_space_selects_the_whole_row_without_reveal() {
        let mut harness = harness();
        harness.press_key(egui::Key::J);
        harness.run();
        harness.press_key(egui::Key::J);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-second");

        let row_title = harness.get_by_label("First task").bounding_box().unwrap();
        let blank_space = egui::pos2(680.0, ((row_title.y0 + row_title.y1) / 2.0) as f32);
        harness
            .input_mut()
            .events
            .push(egui::Event::PointerMoved(blank_space));
        harness.input_mut().events.extend([
            egui::Event::PointerButton {
                pos: blank_space,
                button: egui::PointerButton::Primary,
                pressed: true,
                modifiers: egui::Modifiers::NONE,
            },
            egui::Event::PointerButton {
                pos: blank_space,
                button: egui::PointerButton::Primary,
                pressed: false,
                modifiers: egui::Modifiers::NONE,
            },
        ]);
        harness.run();
        assert_eq!(harness.state().selected_id(), "task-first");
    }

    fn push_wheel(harness: &mut Harness<'_, BacklogApp>, delta_y: f32) {
        harness
            .input_mut()
            .events
            .push(egui::Event::PointerMoved(egui::pos2(200.0, 300.0)));
        harness.input_mut().events.push(egui::Event::MouseWheel {
            unit: egui::MouseWheelUnit::Point,
            delta: Vec2::new(0.0, delta_y),
            modifiers: egui::Modifiers::NONE,
        });
    }

    #[test]
    fn help_lists_title_editing_and_reload_commands() {
        let mut harness = harness();
        harness.press_key(egui::Key::F1);
        harness.run();
        harness.get_by_label("Edit selected title from start");
        harness.get_by_label("Edit selected title from end");
        harness.get_by_label("Save title from Insert or Draft Normal");
        harness.get_by_label("Cancel title edit without writing");
        harness.get_by_label("Reload vault files from disk");
        harness.press_key(egui::Key::Escape);
        harness.run();
    }

    #[test]
    fn read_only_bundled_preview_refuses_title_edits_and_reload() {
        let mut harness = harness();
        assert_eq!(harness.state().selected_id(), "task-first");

        harness.press_key(egui::Key::I);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert!(harness.state().motion.state().input.is_empty());
        assert!(
            harness
                .state()
                .motion
                .state()
                .message
                .as_deref()
                .is_some_and(|message| message.contains("Read-only preview"))
        );
        assert_no_keyboard_focus(&harness);

        harness.press_key(egui::Key::A);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert!(harness.state().motion.state().input.is_empty());
        assert!(
            harness
                .state()
                .motion
                .state()
                .message
                .as_deref()
                .is_some_and(|message| message.contains("Read-only preview"))
        );

        for key in [egui::Key::I, egui::Key::A] {
            harness.press_key(egui::Key::Num2);
            harness.run();
            harness.press_key(key);
            harness.run();
            assert_eq!(harness.state().motion.state().mode, Mode::Normal);
            assert!(harness.state().motion.state().pending_keys.is_empty());
            assert!(harness.state().motion.state().input.is_empty());
            assert!(
                harness
                    .state()
                    .motion
                    .state()
                    .message
                    .as_deref()
                    .is_some_and(|message| message.contains("Read-only preview"))
            );
        }

        run_command(&mut harness, "reload");
        assert_eq!(harness.state().selected_id(), "task-first");
        assert!(
            harness
                .state()
                .motion
                .state()
                .message
                .as_deref()
                .is_some_and(|message| message.contains("bundled preview is read-only"))
        );
    }

    #[test]
    fn invalid_and_unsupported_title_targets_report_errors_without_writing() {
        let source = "\
:PROPERTIES:
:ID: file-node
:EXP_TYPE: project
:END:
#+TITLE: Project file
#+TODO: TODO | DONE
* TODO No id headline
* TODO Valid task
:PROPERTIES:
:ID: valid-task
:END:
* COMMENT Secret comment
:PROPERTIES:
:ID: comment-node
:END:
";
        let vault = TestVault::new(&[("project.org", source)]);
        let mut harness = writable_harness(&vault);

        assert!(harness.state().selected_id().starts_with("source:"));
        harness.press_key(egui::Key::I);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert!(
            harness
                .state()
                .motion
                .state()
                .message
                .as_deref()
                .is_some_and(|message| message.contains("no persistent Org ID"))
        );

        press_leader_view(&mut harness, egui::Key::Num3);
        assert_eq!(harness.state().active_view().id, "outline");
        harness.get_by_label("Project file").click();
        harness.run();
        assert_eq!(harness.state().selected_id(), "file-node");
        harness.press_key(egui::Key::I);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert!(
            harness
                .state()
                .motion
                .state()
                .message
                .as_deref()
                .is_some_and(|message| message.contains("not a file node"))
        );

        harness.get_by_label("Valid task").click();
        harness.run();
        assert_eq!(harness.state().selected_id(), "valid-task");
        harness.press_key(egui::Key::A);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Insert);
        assert_eq!(harness.state().motion.state().input, "Valid task");
        for _ in 0.."Valid task".len() {
            harness.press_key(egui::Key::Backspace);
            harness.run();
        }
        assert!(harness.state().motion.state().input.is_empty());
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Insert);
        assert!(
            harness
                .state()
                .motion
                .state()
                .message
                .as_deref()
                .is_some_and(|message| message.contains("must not be empty"))
        );
        assert_eq!(
            std::fs::read(vault.path("project.org")).unwrap(),
            source.as_bytes()
        );

        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);

        harness.press_key(egui::Key::A);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Insert);
        type_text(&mut harness, " ");
        assert_eq!(harness.state().motion.state().input, "Valid task ");
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Insert);
        assert!(
            harness
                .state()
                .motion
                .state()
                .message
                .as_deref()
                .is_some_and(|message| message.contains("nonempty and trimmed"))
        );
        assert_eq!(
            std::fs::read(vault.path("project.org")).unwrap(),
            source.as_bytes()
        );
        harness.press_key(egui::Key::Escape);
        harness.run();
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);

        harness.press_key(egui::Key::A);
        harness.run();
        type_text(&mut harness, " :tag:");
        assert_eq!(harness.state().motion.state().input, "Valid task :tag:");
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Insert);
        assert!(
            harness
                .state()
                .motion
                .state()
                .message
                .as_deref()
                .is_some_and(|message| message.contains("another Org headline field"))
        );
        assert_eq!(
            std::fs::read(vault.path("project.org")).unwrap(),
            source.as_bytes()
        );
        harness.press_key(egui::Key::Escape);
        harness.run();
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);

        harness.press_key(egui::Key::J);
        harness.run();
        assert_eq!(harness.state().selected_id(), "comment-node");
        harness.press_key(egui::Key::I);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Insert);
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Insert);
        assert!(
            harness
                .state()
                .motion
                .state()
                .message
                .as_deref()
                .is_some_and(|message| message.contains("COMMENT subtree"))
        );
        assert_eq!(
            std::fs::read(vault.path("project.org")).unwrap(),
            source.as_bytes()
        );
    }

    #[test]
    fn stale_external_title_edit_is_refused_and_reload_loads_external_bytes() {
        let before = "#+TODO: TODO | DONE
* TODO Original task
:PROPERTIES:
:ID: task-one
:END:
";
        let external = "#+TODO: TODO | DONE
* TODO External task
:PROPERTIES:
:ID: task-one
:END:
External body
";
        let vault = TestVault::new(&[("tasks.org", before)]);
        let mut harness = writable_harness(&vault);

        harness.press_key(egui::Key::I);
        harness.run();
        type_text(&mut harness, "Local ");
        assert_eq!(harness.state().motion.state().input, "Local Original task");
        std::fs::write(vault.path("tasks.org"), external).unwrap();
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Insert);
        assert_eq!(
            std::fs::read(vault.path("tasks.org")).unwrap(),
            external.as_bytes()
        );
        let message = harness.state().motion.state().message.clone().unwrap();
        assert!(message.contains("changed externally"), "{message}");
        assert!(message.contains("reload"), "{message}");

        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::DraftNormal);
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);

        run_command(&mut harness, "reload");
        assert_eq!(
            std::fs::read(vault.path("tasks.org")).unwrap(),
            external.as_bytes()
        );
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert_eq!(harness.state().selected_id(), "task-one");
        assert_eq!(
            harness.state().motion.state().message.as_deref(),
            Some("Reloaded vault from disk")
        );
        assert_no_keyboard_focus(&harness);
        harness.get_by_label("External task");
        assert!(harness.query(By::new().label("Original task")).is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn title_edits_patch_only_title_bytes_and_save_from_insert_and_repeatedly() {
        let before = "#+TODO: TODO | DONE\r\n* TODO Task :tag:\r\n:PROPERTIES:\r\n:ID: task-one\r\n:UNKNOWN: keep\r\n:END:\r\nBody café  \r\n#+begin_src org\r\n* Not headline\r\n#+end_src\r\n";
        let vault = TestVault::new(&[("tasks.org", before)]);
        let mut harness = writable_harness(&vault);
        assert_eq!(harness.state().selected_id(), "task-one");

        harness.press_key(egui::Key::I);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Insert);
        assert_eq!(harness.state().motion.state().draft_cursor, 0);
        type_text(&mut harness, "Done ");
        assert_eq!(harness.state().motion.state().input, "Done Task");
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert_eq!(harness.state().selected_id(), "task-one");
        assert_eq!(harness.state().active_view().id, "backlog");
        assert_no_keyboard_focus(&harness);
        assert_eq!(
            harness.state().motion.state().message.as_deref(),
            Some("Saved title in tasks.org")
        );
        let after_first = before.replace("Task :tag:", "Done Task :tag:");
        assert_eq!(
            std::fs::read(vault.path("tasks.org")).unwrap(),
            after_first.as_bytes()
        );

        harness.press_key(egui::Key::A);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Insert);
        assert_eq!(
            harness.state().motion.state().draft_cursor,
            "Done Task".chars().count()
        );
        type_text(&mut harness, "!");
        assert_eq!(harness.state().motion.state().input, "Done Task!");
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert_eq!(harness.state().selected_id(), "task-one");
        assert_no_keyboard_focus(&harness);
        let after_second = before.replace("Task :tag:", "Done Task! :tag:");
        assert_eq!(
            std::fs::read(vault.path("tasks.org")).unwrap(),
            after_second.as_bytes()
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn draft_normal_enter_saves_and_escape_cancels_without_writing() {
        let before =
            "#+TODO: TODO | DONE\n* TODO Second task\n:PROPERTIES:\n:ID: task-second\n:END:\n";
        let vault = TestVault::new(&[("tasks.org", before)]);
        let mut harness = writable_harness(&vault);

        harness.press_key(egui::Key::A);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Insert);
        type_text(&mut harness, "xtra");
        assert_eq!(harness.state().motion.state().input, "Second taskxtra");
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::DraftNormal);
        harness.press_key(egui::Key::X);
        harness.run();
        assert_eq!(harness.state().motion.state().input, "Second taskxtr");
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert_no_keyboard_focus(&harness);
        let saved = before.replace("Second task", "Second taskxtr");
        assert_eq!(
            std::fs::read(vault.path("tasks.org")).unwrap(),
            saved.as_bytes()
        );

        harness.press_key(egui::Key::A);
        harness.run();
        type_text(&mut harness, "NOPE");
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::DraftNormal);
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert!(harness.state().motion.state().input.is_empty());
        assert_eq!(
            std::fs::read(vault.path("tasks.org")).unwrap(),
            saved.as_bytes()
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn saving_title_preserves_view_filter_selection_and_normal_focus() {
        let vault = TestVault::new(&[("backlog.org", FIXTURE)]);
        let mut harness = writable_harness(&vault);
        press_leader_view(&mut harness, egui::Key::Num4);
        assert_eq!(harness.state().active_view().id, "list");

        harness.press_key(egui::Key::Slash);
        harness.run();
        type_text(&mut harness, "Second");
        assert_eq!(harness.state().selected_id(), "task-second");
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(
            harness.state().active_search,
            Some(("Second".to_owned(), SearchDirection::Forward))
        );

        harness.press_key(egui::Key::I);
        harness.run();
        type_text(&mut harness, "Renamed ");
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert_eq!(harness.state().active_view().id, "list");
        assert_eq!(
            harness.state().active_search,
            Some(("Second".to_owned(), SearchDirection::Forward))
        );
        assert_eq!(harness.state().active_highlight_query(), Some("Second"));
        assert_eq!(harness.state().displayed.item_count(), 1);
        assert_eq!(harness.state().selected_id(), "task-second");
        assert_no_keyboard_focus(&harness);
        harness.get_by_label("Renamed Second task");
        assert_eq!(
            std::fs::read_to_string(vault.path("backlog.org")).unwrap(),
            FIXTURE.replace("Second task", "Renamed Second task")
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn title_edit_saves_on_neovim_when_available() {
        if !nvim_available() {
            return;
        }
        let before = "#+TODO: TODO | DONE\n* TODO Task\n:PROPERTIES:\n:ID: task-one\n:END:\n";
        let vault = TestVault::new(&[("tasks.org", before)]);
        let mut harness = Harness::new_state(
            |ctx, app| {
                theme::configure_fonts(ctx);
                app.show(ctx);
            },
            vault.app_with_backend(VimBackendChoice::Nvim),
        );
        harness.press_key(egui::Key::A);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Insert);
        assert_eq!(
            harness.state().motion.state().draft_cursor,
            "Task".chars().count()
        );
        type_text(&mut harness, "!");
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert_no_keyboard_focus(&harness);
        let saved = before.replace("Task", "Task!");
        assert_eq!(
            std::fs::read(vault.path("tasks.org")).unwrap(),
            saved.as_bytes()
        );

        harness.press_key(egui::Key::Num2);
        harness.run();
        harness.press_key(egui::Key::I);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert!(harness.state().motion.state().pending_keys.is_empty());
        assert!(harness.state().motion.state().input.is_empty());
        assert!(
            harness
                .state()
                .motion
                .state()
                .message
                .as_deref()
                .is_some_and(|message| message.contains("Counts do not apply"))
        );
        assert_eq!(
            std::fs::read(vault.path("tasks.org")).unwrap(),
            saved.as_bytes()
        );
    }

    #[test]
    fn cancelled_title_edit_cannot_be_reused_by_counted_insert() {
        let before = "#+TODO: TODO | DONE\n* TODO Task A\n:PROPERTIES:\n:ID: task-a\n:END:\n";
        let vault = TestVault::new(&[("tasks.org", before)]);
        let mut harness = writable_harness(&vault);

        harness.press_key(egui::Key::I);
        harness.run();
        type_text(&mut harness, "X ");
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::DraftNormal);
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert!(harness.state().draft_target.is_none());
        let error = harness.state_mut().write_title("X ").unwrap_err();
        assert!(matches!(error, TitleEditError::NoActiveEdit));
        assert_eq!(
            std::fs::read(vault.path("tasks.org")).unwrap(),
            before.as_bytes()
        );

        for key in [egui::Key::I, egui::Key::A] {
            harness.press_key(egui::Key::Num2);
            harness.run();
            assert_eq!(harness.state().motion.state().pending_keys, "2");
            harness.press_key(key);
            harness.run();
            assert_eq!(harness.state().motion.state().mode, Mode::Normal);
            assert!(harness.state().motion.state().pending_keys.is_empty());
            assert!(harness.state().motion.state().input.is_empty());
            assert!(
                harness
                    .state()
                    .motion
                    .state()
                    .message
                    .as_deref()
                    .is_some_and(|message| message.contains("Counts do not apply"))
            );
        }

        type_text(&mut harness, "X");
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert_eq!(
            std::fs::read(vault.path("tasks.org")).unwrap(),
            before.as_bytes()
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn same_frame_text_and_enter_saves_the_complete_title() {
        let before = "#+TODO: TODO | DONE\n* TODO Task\n:PROPERTIES:\n:ID: task-one\n:END:\n";
        let vault = TestVault::new(&[("tasks.org", before)]);
        let mut harness = writable_harness(&vault);

        harness.press_key(egui::Key::A);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Insert);
        assert_eq!(
            harness.state().motion.state().draft_cursor,
            "Task".chars().count()
        );

        harness
            .input_mut()
            .events
            .push(egui::Event::Text(" edited".into()));
        harness.press_key(egui::Key::Enter);
        harness.run();

        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert_no_keyboard_focus(&harness);
        harness.get_by_label("Task edited");
        assert_eq!(
            std::fs::read(vault.path("tasks.org")).unwrap(),
            before.replace("Task", "Task edited").as_bytes()
        );
    }

    #[test]
    fn duplicate_persistent_ids_within_a_file_refuse_title_edits_without_writing() {
        let source = "#+TODO: TODO | DONE\n* TODO First\n:PROPERTIES:\n:ID: duplicate\n:END:\n* TODO Second\n:PROPERTIES:\n:ID: duplicate\n:END:\n";
        let vault = TestVault::new(&[("tasks.org", source)]);
        let mut harness = writable_harness(&vault);

        assert_eq!(harness.state().selected_id(), "duplicate");
        for key in [egui::Key::I, egui::Key::A] {
            harness.press_key(key);
            harness.run();
            assert_eq!(harness.state().motion.state().mode, Mode::Normal);
            assert!(harness.state().motion.state().input.is_empty());
            assert!(harness.state().draft_target.is_none());
            assert!(
                harness
                    .state()
                    .motion
                    .state()
                    .message
                    .as_deref()
                    .is_some_and(|message| message.contains("duplicate Org ID duplicate"))
            );
        }
        assert_eq!(
            std::fs::read(vault.path("tasks.org")).unwrap(),
            source.as_bytes()
        );
    }

    #[test]
    fn duplicate_persistent_ids_across_files_refuse_title_edits_without_writing() {
        let first = "#+TODO: TODO | DONE\n* TODO First\n:PROPERTIES:\n:ID: shared\n:END:\n";
        let second = "#+TODO: TODO | DONE\n* TODO Second\n:PROPERTIES:\n:ID: shared\n:END:\n";
        let vault = TestVault::new(&[("a.org", first), ("b.org", second)]);
        let mut harness = writable_harness(&vault);

        assert_eq!(harness.state().selected_id(), "shared");
        harness.press_key(egui::Key::I);
        harness.run();
        assert_eq!(harness.state().motion.state().mode, Mode::Normal);
        assert!(harness.state().motion.state().input.is_empty());
        assert!(harness.state().draft_target.is_none());
        assert!(
            harness
                .state()
                .motion
                .state()
                .message
                .as_deref()
                .is_some_and(|message| message.contains("duplicate Org ID shared"))
        );
        assert_eq!(
            std::fs::read(vault.path("a.org")).unwrap(),
            first.as_bytes()
        );
        assert_eq!(
            std::fs::read(vault.path("b.org")).unwrap(),
            second.as_bytes()
        );
    }
}
