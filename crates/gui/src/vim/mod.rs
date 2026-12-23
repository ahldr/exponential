pub mod builtin;
pub mod commands;
pub mod help;
pub mod keymap;
#[cfg(not(target_arch = "wasm32"))]
pub mod msgpack;
#[cfg(not(target_arch = "wasm32"))]
pub mod nvim_engine;
#[cfg(not(target_arch = "wasm32"))]
pub mod nvim_rpc;
pub mod projection;
pub mod types;

pub use commands::{ExCommand, complete_ex_command, parse_ex_command, which_key_hints};
pub use keymap::{ImeGate, translate_events};
pub use projection::ViewProjection;
pub use types::{
    ActiveBackend, EngineError, EngineOutcome, Mode, MotionState, ScrollAlign, SearchDirection,
    UiCommand, ViewportMetrics, VimBackendChoice, VimKey,
};

use std::collections::HashSet;

use self::builtin::BuiltinEngine;

enum Backend {
    #[cfg(not(target_arch = "wasm32"))]
    Neovim(Box<nvim_engine::NeovimEngine>),
    Builtin(BuiltinEngine),
}

pub struct MotionController {
    backend: Backend,
    projection: ViewProjection,
    state: MotionState,
    viewport: ViewportMetrics,
}

impl MotionController {
    pub fn new(
        choice: VimBackendChoice,
        projection: ViewProjection,
        initial_selected: Option<String>,
    ) -> Result<Self, EngineError> {
        let mut state = MotionState {
            selected_id: initial_selected,
            ..MotionState::default()
        };
        let viewport = ViewportMetrics::default();

        let backend = match choice {
            VimBackendChoice::Builtin => {
                let mut engine = BuiltinEngine::new();
                engine.sync_view(&projection, &mut state, viewport);
                Backend::Builtin(engine)
            }
            VimBackendChoice::Nvim => {
                #[cfg(not(target_arch = "wasm32"))]
                {
                    let mut engine = nvim_engine::NeovimEngine::spawn(None)?;
                    engine.sync_view(&projection, &mut state, viewport)?;
                    Backend::Neovim(Box::new(engine))
                }
                #[cfg(target_arch = "wasm32")]
                {
                    return Err(EngineError::SpawnFailed(
                        "Neovim daemon is not supported on wasm32".to_owned(),
                    ));
                }
            }
            VimBackendChoice::Auto => {
                #[cfg(not(target_arch = "wasm32"))]
                {
                    match nvim_engine::NeovimEngine::spawn(None).and_then(|mut engine| {
                        engine.sync_view(&projection, &mut state, viewport)?;
                        Ok(engine)
                    }) {
                        Ok(engine) => Backend::Neovim(Box::new(engine)),
                        Err(_) => {
                            let mut engine = BuiltinEngine::new();
                            engine.sync_view(&projection, &mut state, viewport);
                            Backend::Builtin(engine)
                        }
                    }
                }
                #[cfg(target_arch = "wasm32")]
                {
                    let mut engine = BuiltinEngine::new();
                    engine.sync_view(&projection, &mut state, viewport);
                    Backend::Builtin(engine)
                }
            }
        };

        Ok(Self {
            backend,
            projection,
            state,
            viewport,
        })
    }

    pub const fn active_backend(&self) -> ActiveBackend {
        match &self.backend {
            #[cfg(not(target_arch = "wasm32"))]
            Backend::Neovim(_) => ActiveBackend::Neovim,
            Backend::Builtin(_) => ActiveBackend::Builtin,
        }
    }

    pub const fn state(&self) -> &MotionState {
        &self.state
    }

    pub const fn state_mut(&mut self) -> &mut MotionState {
        &mut self.state
    }

    pub fn set_viewport(&mut self, viewport: ViewportMetrics) {
        self.viewport = ViewportMetrics {
            visible_rows: viewport.visible_rows.max(1),
            top_row: viewport.top_row,
        };
    }

    pub fn selected_id(&self) -> &str {
        self.state.selected_id.as_deref().unwrap_or("")
    }

    pub fn visual_selection(&self) -> HashSet<String> {
        let (Some(anchor), Some(selected)) = (
            self.state.visual_anchor_id.as_deref(),
            self.state.selected_id.as_deref(),
        ) else {
            return HashSet::new();
        };
        self.projection.visual_ids(anchor, selected)
    }

    pub fn consume_reveal(&mut self) {
        self.state.reveal_selection = false;
        self.state.scroll_align = ScrollAlign::Auto;
    }

    pub fn jump_to_line(&mut self, line_1based: usize) {
        match &mut self.backend {
            #[cfg(not(target_arch = "wasm32"))]
            Backend::Neovim(engine) => {
                if let Err(error) =
                    engine.jump_to_line(line_1based, &self.projection, &mut self.state)
                {
                    self.fallback_from_nvim(&error);
                    if let Backend::Builtin(builtin) = &mut self.backend {
                        builtin.jump_to_line(line_1based, &self.projection, &mut self.state);
                    }
                }
            }
            Backend::Builtin(engine) => {
                engine.jump_to_line(line_1based, &self.projection, &mut self.state);
            }
        }
    }

    pub fn clear_search_highlight(&mut self) {
        match &mut self.backend {
            #[cfg(not(target_arch = "wasm32"))]
            Backend::Neovim(engine) => {
                if let Err(error) = engine.clear_search_highlight(&mut self.state) {
                    self.fallback_from_nvim(&error);
                    if let Backend::Builtin(builtin) = &mut self.backend {
                        builtin.clear_search_highlight(&mut self.state);
                    }
                }
            }
            Backend::Builtin(engine) => {
                engine.clear_search_highlight(&mut self.state);
            }
        }
    }

    pub fn sync_view(&mut self, projection: ViewProjection) {
        if self.state.mode == Mode::Visual {
            self.state.mode = Mode::Normal;
            self.state.visual_anchor_id = None;
        }
        self.state.pending_keys.clear();
        self.projection = projection;

        let visible_has_selected = self
            .state
            .selected_id
            .as_deref()
            .and_then(|id| self.projection.line_of(id))
            .is_some();

        match &mut self.backend {
            #[cfg(not(target_arch = "wasm32"))]
            Backend::Neovim(engine) => {
                if let Err(error) =
                    engine.sync_view(&self.projection, &mut self.state, self.viewport)
                {
                    self.fallback_from_nvim(&error);
                    if let Backend::Builtin(builtin) = &mut self.backend {
                        builtin.sync_view(&self.projection, &mut self.state, self.viewport);
                    }
                }
            }
            Backend::Builtin(engine) => {
                engine.sync_view(&self.projection, &mut self.state, self.viewport);
            }
        }

        self.state.reveal_selection = visible_has_selected;
    }

    pub fn sync_filtered_projection(
        &mut self,
        projection: ViewProjection,
        select_last_if_missing: bool,
    ) {
        self.projection = projection;
        let selected_visible = self
            .state
            .selected_id
            .as_deref()
            .and_then(|id| self.projection.line_of(id))
            .is_some();

        let mut selection_changed = false;
        if !selected_visible && !self.projection.is_empty() {
            let target = if select_last_if_missing {
                self.projection.len() - 1
            } else {
                0
            };
            self.state.selected_id = self.projection.id_at(target).map(str::to_owned);
            selection_changed = true;
        }

        match &mut self.backend {
            #[cfg(not(target_arch = "wasm32"))]
            Backend::Neovim(engine) => {
                if let Err(error) =
                    engine.sync_view(&self.projection, &mut self.state, self.viewport)
                {
                    self.fallback_from_nvim(&error);
                    if let Backend::Builtin(builtin) = &mut self.backend {
                        builtin.sync_view(&self.projection, &mut self.state, self.viewport);
                    }
                }
            }
            Backend::Builtin(engine) => {
                engine.sync_view(&self.projection, &mut self.state, self.viewport);
            }
        }

        if selection_changed {
            self.state.reveal_selection = true;
        }
    }

    pub fn move_selection_in_projection(&mut self, delta: isize) {
        if self.projection.is_empty() {
            return;
        }
        let current = self
            .state
            .selected_id
            .as_deref()
            .and_then(|id| self.projection.line_of(id))
            .unwrap_or(0);
        let next = (current as isize + delta)
            .clamp(0, self.projection.len().saturating_sub(1) as isize) as usize;
        let Some(next_id) = self.projection.id_at(next).map(str::to_owned) else {
            return;
        };
        if self.state.selected_id.as_deref() == Some(next_id.as_str()) {
            return;
        }
        self.state.selected_id = Some(next_id);
        self.state.reveal_selection = true;
        match &mut self.backend {
            #[cfg(not(target_arch = "wasm32"))]
            Backend::Neovim(engine) => {
                if let Err(error) = engine.sync_pointer_selection(&self.projection, &mut self.state)
                {
                    self.fallback_from_nvim(&error);
                    if let Backend::Builtin(builtin) = &mut self.backend {
                        builtin.sync_pointer_selection(&self.projection, &mut self.state);
                    }
                }
            }
            Backend::Builtin(engine) => {
                engine.sync_pointer_selection(&self.projection, &mut self.state);
            }
        }
    }

    pub fn commit_filtered_search(
        &mut self,
        vim_pattern: &str,
        raw_pattern: &str,
        direction: SearchDirection,
    ) {
        self.state.mode = Mode::Normal;
        self.state.input.clear();
        self.state.pending_keys.clear();
        self.state.message = None;

        match &mut self.backend {
            #[cfg(not(target_arch = "wasm32"))]
            Backend::Neovim(engine) => {
                if let Err(error) =
                    engine.set_search_pattern(vim_pattern, raw_pattern, direction, &mut self.state)
                {
                    self.fallback_from_nvim(&error);
                    if let Backend::Builtin(builtin) = &mut self.backend {
                        builtin.set_search_pattern(raw_pattern, direction, &mut self.state);
                    }
                }
            }
            Backend::Builtin(engine) => {
                engine.set_search_pattern(raw_pattern, direction, &mut self.state);
            }
        }
    }

    pub fn select_task_pointer(&mut self, id: String) {
        self.state.selected_id = Some(id);
        self.state.reveal_selection = false;
        match &mut self.backend {
            #[cfg(not(target_arch = "wasm32"))]
            Backend::Neovim(engine) => {
                if let Err(error) = engine.sync_pointer_selection(&self.projection, &mut self.state)
                {
                    self.fallback_from_nvim(&error);
                    if let Backend::Builtin(builtin) = &mut self.backend {
                        builtin.sync_pointer_selection(&self.projection, &mut self.state);
                    }
                }
            }
            Backend::Builtin(engine) => {
                engine.sync_pointer_selection(&self.projection, &mut self.state);
            }
        }
    }

    pub fn handle_key(&mut self, key: &VimKey, view_count: usize) -> EngineOutcome {
        match &mut self.backend {
            #[cfg(not(target_arch = "wasm32"))]
            Backend::Neovim(engine) => {
                match engine.handle_key(
                    key,
                    &self.projection,
                    &mut self.state,
                    self.viewport,
                    view_count,
                ) {
                    Ok(outcome) => outcome,
                    Err(error) => {
                        self.fallback_from_nvim(&error);
                        if let Backend::Builtin(builtin) = &mut self.backend {
                            builtin.handle_key(
                                key,
                                &self.projection,
                                &mut self.state,
                                self.viewport,
                                view_count,
                            )
                        } else {
                            EngineOutcome::default()
                        }
                    }
                }
            }
            Backend::Builtin(engine) => engine.handle_key(
                key,
                &self.projection,
                &mut self.state,
                self.viewport,
                view_count,
            ),
        }
    }

    pub fn discard_pending_input(&mut self) {
        match &mut self.backend {
            #[cfg(not(target_arch = "wasm32"))]
            Backend::Neovim(engine) => {
                if let Err(error) = engine.discard_pending(&mut self.state) {
                    self.fallback_from_nvim(&error);
                    if let Backend::Builtin(builtin) = &mut self.backend {
                        builtin.discard_pending(&mut self.state);
                    }
                }
            }
            Backend::Builtin(engine) => engine.discard_pending(&mut self.state),
        }
    }

    pub fn begin_title_edit(&mut self, title: &str, at_end: bool) -> EngineOutcome {
        let title = projection::sanitize_line(title);
        let title = title.as_str();
        match &mut self.backend {
            #[cfg(not(target_arch = "wasm32"))]
            Backend::Neovim(engine) => {
                self.state.input.clear();
                self.state.input.push_str(title);
                self.state.draft_cursor = if at_end { title.chars().count() } else { 0 };
                match engine.enter_insert(&mut self.state) {
                    Ok(()) => EngineOutcome {
                        focus_input: true,
                        ..Default::default()
                    },
                    Err(error) => {
                        self.fallback_from_nvim(&error);
                        if let Backend::Builtin(builtin) = &mut self.backend {
                            builtin.begin_title_edit(title, at_end, &mut self.state)
                        } else {
                            EngineOutcome::default()
                        }
                    }
                }
            }
            Backend::Builtin(engine) => engine.begin_title_edit(title, at_end, &mut self.state),
        }
    }

    pub fn sync_draft_from_ui(&mut self, cursor_char: usize) {
        let text = self.state.input.clone();
        match &mut self.backend {
            #[cfg(not(target_arch = "wasm32"))]
            Backend::Neovim(engine) => {
                if let Err(error) = engine.sync_draft_from_ui(&text, cursor_char, &mut self.state) {
                    self.fallback_from_nvim(&error);
                    if let Backend::Builtin(builtin) = &mut self.backend {
                        builtin.sync_draft_from_ui(&text, cursor_char, &mut self.state);
                    }
                }
            }
            Backend::Builtin(engine) => {
                engine.sync_draft_from_ui(&text, cursor_char, &mut self.state);
            }
        }
    }

    pub fn exit_insert_to_draft_normal(&mut self) {
        match &mut self.backend {
            #[cfg(not(target_arch = "wasm32"))]
            Backend::Neovim(engine) => {
                if let Err(error) = engine.exit_insert_to_draft_normal(&mut self.state) {
                    self.fallback_from_nvim(&error);
                    if let Backend::Builtin(builtin) = &mut self.backend {
                        builtin.exit_insert_to_draft_normal(&mut self.state);
                    }
                }
            }
            Backend::Builtin(engine) => {
                engine.exit_insert_to_draft_normal(&mut self.state);
            }
        }
    }

    pub fn cancel_to_normal(&mut self) {
        match &mut self.backend {
            #[cfg(not(target_arch = "wasm32"))]
            Backend::Neovim(engine) => {
                if let Err(error) = engine.cancel_to_normal(&self.projection, &mut self.state) {
                    self.fallback_from_nvim(&error);
                    if let Backend::Builtin(builtin) = &mut self.backend {
                        builtin.cancel_to_normal(&self.projection, &mut self.state);
                    }
                }
            }
            Backend::Builtin(engine) => {
                engine.cancel_to_normal(&self.projection, &mut self.state);
            }
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn fallback_from_nvim(&mut self, error: &EngineError) {
        let builtin = BuiltinEngine::from_snapshot(&self.state, &self.projection);
        self.backend = Backend::Builtin(builtin);
        self.state.message = Some(format!(
            "Neovim disconnected; using built-in Vim engine ({error})"
        ));
    }
}
