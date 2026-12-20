mod source;
mod theme;
mod views;

use std::collections::HashSet;
use std::fmt;
use std::path::Path;

use eframe::egui::{self, Color32, RichText, Stroke};
use exponential_core::LocalDate;
use exponential_index::{Index, IndexError};

use crate::source::{LoadedSource, Node, VaultLoadError, load_vault, parse_snapshot, today_utc};
use crate::views::{
    BuiltInView, EvaluatedView, ViewDefinition, ViewLayout, built_in_views, evaluate_view,
};

const BACKLOG: &str = include_str!("../../../TODO.org");

const VIEW_KEYS: [egui::Key; 9] = [
    egui::Key::Num1,
    egui::Key::Num2,
    egui::Key::Num3,
    egui::Key::Num4,
    egui::Key::Num5,
    egui::Key::Num6,
    egui::Key::Num7,
    egui::Key::Num8,
    egui::Key::Num9,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mode {
    Normal,
    Insert,
    Visual,
    Search,
    Command,
}

impl Mode {
    fn label(self) -> &'static str {
        match self {
            Self::Normal => "NORMAL",
            Self::Insert => "INSERT",
            Self::Visual => "VISUAL",
            Self::Search => "SEARCH",
            Self::Command => "COMMAND",
        }
    }
}

#[derive(Debug)]
pub enum LaunchError {
    Vault(VaultLoadError),
    Index(IndexError),
    App(eframe::Error),
}

impl fmt::Display for LaunchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Vault(error) => write!(f, "{error}"),
            Self::Index(error) => write!(f, "{error}"),
            Self::App(error) => write!(f, "{error}"),
        }
    }
}

impl std::error::Error for LaunchError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Vault(error) => Some(error),
            Self::Index(error) => Some(error),
            Self::App(error) => Some(error),
        }
    }
}

struct BacklogApp {
    source_title: String,
    source_badge: &'static str,
    nodes: Vec<Node>,
    views: Vec<ViewDefinition>,
    active_view: usize,
    evaluated: EvaluatedView,
    evaluated_views: Vec<EvaluatedView>,
    selected: String,
    reveal_selection: bool,
    mode: Mode,
    visual_anchor: Option<String>,
    input: String,
    focus_input: bool,
    composing: bool,
    composition_event: bool,
    message: String,
}

struct RenderState<'a> {
    visual_selection: &'a HashSet<String>,
    commands: &'a mut Vec<UiCommand>,
    reveal_consumed: &'a mut bool,
}

impl BacklogApp {
    fn from_loaded(source: LoadedSource, today: LocalDate) -> Result<Self, IndexError> {
        Self::with_views(
            source,
            built_in_views(),
            BuiltInView::Backlog.index(),
            today,
        )
    }

    fn with_views(
        source: LoadedSource,
        views: Vec<ViewDefinition>,
        active_view: usize,
        today: LocalDate,
    ) -> Result<Self, IndexError> {
        assert!(!views.is_empty(), "BacklogApp requires at least one view");
        let active_view = active_view.min(views.len() - 1);
        let index = Index::from_files(
            source
                .files
                .iter()
                .map(|(path, content)| (path.as_str(), content.as_str())),
        )?;
        let evaluated_views: Vec<EvaluatedView> = views
            .iter()
            .map(|view| {
                let results = index.query(&view.query, today)?;
                Ok(evaluate_view(
                    &source.nodes,
                    view,
                    source.file_count,
                    &results,
                ))
            })
            .collect::<Result<_, IndexError>>()?;
        let evaluated = evaluated_views[active_view].clone();
        let selected = evaluated
            .visible_order()
            .first()
            .map(|&index| source.nodes[index].id.clone())
            .or_else(|| source.nodes.first().map(|node| node.id.clone()))
            .unwrap_or_default();
        Ok(Self {
            source_title: source.title,
            source_badge: source.badge,
            nodes: source.nodes,
            views,
            active_view,
            evaluated,
            evaluated_views,
            selected,
            reveal_selection: false,
            mode: Mode::Normal,
            visual_anchor: None,
            input: String::new(),
            focus_input: false,
            composing: false,
            composition_event: false,
            message: String::new(),
        })
    }

    fn active_view(&self) -> &ViewDefinition {
        &self.views[self.active_view]
    }

    fn dispatch(&mut self, command: UiCommand) {
        match command {
            UiCommand::SelectView(index) => {
                if index < self.views.len() && self.active_view != index {
                    if self.mode == Mode::Visual {
                        self.set_mode(Mode::Normal);
                    }
                    self.active_view = index;
                    self.evaluated = self.evaluated_views[index].clone();
                    self.reveal_selection = self
                        .evaluated
                        .visible_order()
                        .iter()
                        .any(|&node_index| self.nodes[node_index].id == self.selected);
                }
            }
            UiCommand::SelectTask(id) => {
                self.selected = id;
                self.reveal_selection = false;
            }
            UiCommand::MoveSelection(delta) => {
                let visible = self.evaluated.visible_order();
                if let Some(position) = visible
                    .iter()
                    .position(|&node_index| self.nodes[node_index].id == self.selected)
                {
                    let next = (position as isize + delta)
                        .clamp(0, visible.len().saturating_sub(1) as isize)
                        as usize;
                    if let Some(&node_index) = visible.get(next) {
                        let next_id = &self.nodes[node_index].id;
                        if next_id != &self.selected {
                            self.selected.clone_from(next_id);
                            self.reveal_selection = true;
                        }
                    }
                } else if let Some(&node_index) = visible.first() {
                    let next_id = &self.nodes[node_index].id;
                    if next_id != &self.selected {
                        self.selected.clone_from(next_id);
                        self.reveal_selection = true;
                    }
                }
            }
        }
    }

    fn visible_order(&self) -> Vec<usize> {
        self.evaluated.visible_order()
    }

    fn visual_selection(&self) -> HashSet<String> {
        let Some(anchor) = &self.visual_anchor else {
            return HashSet::new();
        };
        let order = self.visible_order();
        let ids: Vec<&str> = order
            .iter()
            .map(|&index| self.nodes[index].id.as_str())
            .collect();
        let (Some(start), Some(end)) = (
            ids.iter().position(|id| *id == anchor),
            ids.iter().position(|id| *id == self.selected),
        ) else {
            return HashSet::new();
        };
        ids[start.min(end)..=start.max(end)]
            .iter()
            .map(|id| (*id).to_owned())
            .collect()
    }

    fn set_mode(&mut self, mode: Mode) {
        self.visual_anchor = if mode == Mode::Visual {
            let visible = self.visible_order();
            if !visible
                .iter()
                .any(|&index| self.nodes[index].id == self.selected)
                && let Some(&first) = visible.first()
            {
                self.selected.clone_from(&self.nodes[first].id);
                self.reveal_selection = true;
            }
            visible
                .iter()
                .any(|&index| self.nodes[index].id == self.selected)
                .then(|| self.selected.clone())
        } else {
            None
        };
        self.mode = mode;
        self.input.clear();
        self.message.clear();
        self.focus_input = matches!(mode, Mode::Insert | Mode::Search | Mode::Command);
    }

    fn show(&mut self, ctx: &egui::Context) {
        theme::configure_visuals(ctx);
        let was_composing = self.composing;
        self.composition_event = false;
        ctx.input(|input| {
            for event in &input.events {
                if matches!(event, egui::Event::Ime(_)) {
                    self.composition_event = true;
                }
                match event {
                    egui::Event::Ime(egui::ImeEvent::Preedit(text)) => {
                        self.composing = !text.is_empty();
                    }
                    egui::Event::Ime(egui::ImeEvent::Commit(_) | egui::ImeEvent::Disabled) => {
                        self.composing = false;
                    }
                    _ => {}
                }
            }
        });
        if !was_composing && !self.composing && !self.composition_event {
            self.keyboard(ctx);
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
                let visual_selection = self.visual_selection();
                let mut body_commands = Vec::new();
                let mut reveal_consumed = false;
                self.render_body(
                    ui,
                    &mut RenderState {
                        visual_selection: &visual_selection,
                        commands: &mut body_commands,
                        reveal_consumed: &mut reveal_consumed,
                    },
                );
                if reveal_consumed {
                    self.reveal_selection = false;
                }
                for command in body_commands {
                    self.dispatch(command);
                }
            });
    }

    fn keyboard(&mut self, ctx: &egui::Context) {
        if ctx.input(|input| input.key_pressed(egui::Key::Escape)) {
            if !self.composing && !self.composition_event {
                self.set_mode(Mode::Normal);
                if let Some(id) = ctx.memory(|memory| memory.focused()) {
                    ctx.memory_mut(|memory| memory.surrender_focus(id));
                }
            }
            return;
        }
        if matches!(self.mode, Mode::Search | Mode::Command)
            && ctx.input(|input| input.key_pressed(egui::Key::Enter))
            && !self.composing
            && !self.composition_event
        {
            self.submit_input();
            return;
        }
        if matches!(self.mode, Mode::Insert | Mode::Search | Mode::Command)
            || ctx.wants_keyboard_input()
        {
            return;
        }
        let requested = ctx.input(|input| {
            if input.key_pressed(egui::Key::Colon)
                && !input.modifiers.ctrl
                && !input.modifiers.alt
                && !input.modifiers.mac_cmd
            {
                Some(Mode::Command)
            } else if input.modifiers.any() {
                None
            } else if input.key_pressed(egui::Key::V) {
                Some(Mode::Visual)
            } else if input.key_pressed(egui::Key::I) {
                Some(Mode::Insert)
            } else if input.key_pressed(egui::Key::Slash) {
                Some(Mode::Search)
            } else {
                None
            }
        });
        if let Some(mode) = requested {
            self.set_mode(if self.mode == Mode::Visual && mode == Mode::Visual {
                Mode::Normal
            } else {
                mode
            });
            return;
        }
        if let Some(command) = ctx.input(|input| keyboard_command(input, self.views.len())) {
            self.dispatch(command);
        }
    }

    fn render_mode_bar(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            ui.label(self.mode.label());
            if matches!(self.mode, Mode::Insert | Mode::Search | Mode::Command) {
                let hint = match self.mode {
                    Mode::Insert => "Draft only — not saved",
                    Mode::Search => "Search titles",
                    Mode::Command => "inbox, backlog, outline, list, board",
                    _ => unreachable!(),
                };
                let response = ui.add(egui::TextEdit::singleline(&mut self.input).hint_text(hint));
                if self.focus_input {
                    response.request_focus();
                    self.focus_input = false;
                }
                if response.lost_focus() && (self.composing || self.composition_event) {
                    response.request_focus();
                }
                if self.mode == Mode::Insert {
                    ui.label("Draft only — not saved");
                } else if response.lost_focus()
                    && ui.input(|input| input.key_pressed(egui::Key::Enter))
                    && !self.composing
                    && !self.composition_event
                {
                    self.submit_input();
                }
            }
            if !self.message.is_empty() {
                ui.label(&self.message);
            }
        });
        ui.add_space(theme::spacing::ROW_GAP);
    }

    fn submit_input(&mut self) {
        let mut message = None;
        match self.mode {
            Mode::Search => {
                let query = self.input.to_lowercase();
                let visible = self.visible_order();
                if let Some(index) = visible.iter().copied().find(|&index| {
                    !query.is_empty() && self.nodes[index].title.to_lowercase().contains(&query)
                }) {
                    self.selected.clone_from(&self.nodes[index].id);
                    self.reveal_selection = true;
                } else {
                    message = Some("No matching title");
                }
            }
            Mode::Command => {
                let index = match self.input.trim() {
                    "inbox" => Some(BuiltInView::Inbox.index()),
                    "backlog" => Some(BuiltInView::Backlog.index()),
                    "outline" => Some(BuiltInView::Outline.index()),
                    "list" => Some(BuiltInView::List.index()),
                    "board" => Some(BuiltInView::Board.index()),
                    _ => None,
                };
                if let Some(index) = index {
                    self.dispatch(UiCommand::SelectView(index));
                } else {
                    message = Some("Unknown command");
                }
            }
            _ => {}
        }
        self.set_mode(Mode::Normal);
        if let Some(message) = message {
            self.message = message.to_owned();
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
            let count = self.evaluated.item_count();
            ui.label(
                RichText::new(format!("{count} items"))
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
        let mut parts: Vec<String> = self
            .views
            .iter()
            .take(VIEW_KEYS.len())
            .enumerate()
            .map(|(index, view)| format!("{} {}", index + 1, view.label.to_uppercase()))
            .collect();
        parts.push(" J/K MOVE".to_owned());
        parts.join("  ")
    }

    fn render_body(&self, ui: &mut egui::Ui, state: &mut RenderState<'_>) {
        let view = self.active_view();
        let indented = view.layout == ViewLayout::Outline;

        match &self.evaluated {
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
                ui.columns(columns.len(), |ui_columns| {
                    for (column_ui, column) in ui_columns.iter_mut().zip(columns.iter()) {
                        column_ui.label(
                            RichText::new(column.category)
                                .text_style(theme::typography::meta())
                                .strong()
                                .color(theme::status_color(column.category)),
                        );
                        column_ui.label(
                            RichText::new(format!("{} items", column.items.len()))
                                .text_style(theme::typography::caption())
                                .color(theme::palette::TEXT_MUTED),
                        );
                        column_ui.add_space(theme::spacing::HEADER_GAP);
                        column_ui.separator();
                        egui::ScrollArea::vertical()
                            .id_salt(("board", &view.id, column.category))
                            .show(column_ui, |ui| {
                                for &index in &column.items {
                                    self.render_row(ui, index, 0, true, state);
                                }
                            });
                    }
                });
            }
        }
    }

    fn render_row(
        &self,
        ui: &mut egui::Ui,
        index: usize,
        depth: usize,
        board_card: bool,
        state: &mut RenderState<'_>,
    ) {
        let node = &self.nodes[index];
        let active = self.selected == node.id;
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
            if board_card {
                ui.vertical(|ui| {
                    let title = ui
                        .add_sized(
                            [ui.available_width(), 0.0],
                            egui::Button::new(
                                RichText::new(&node.title)
                                    .text_style(theme::typography::body())
                                    .color(title_color),
                            )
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
                        ui.selectable_label(
                            selected,
                            RichText::new(&node.title)
                                .text_style(theme::typography::body())
                                .color(title_color),
                        )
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
        if active && self.reveal_selection {
            response.scroll_to_me(None);
            *state.reveal_consumed = true;
        }
        ui.add_space(theme::spacing::ROW_GAP);
    }
}

impl eframe::App for BacklogApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        self.show(ctx);
    }
}

#[derive(Clone)]
enum UiCommand {
    SelectView(usize),
    SelectTask(String),
    MoveSelection(isize),
}

fn keyboard_command(input: &egui::InputState, view_count: usize) -> Option<UiCommand> {
    if input.modifiers.any() {
        return None;
    }
    for (index, key) in VIEW_KEYS.iter().take(view_count).enumerate() {
        if input.key_pressed(*key) {
            return Some(UiCommand::SelectView(index));
        }
    }
    if input.key_pressed(egui::Key::J) || input.key_pressed(egui::Key::ArrowDown) {
        Some(UiCommand::MoveSelection(1))
    } else if input.key_pressed(egui::Key::K) || input.key_pressed(egui::Key::ArrowUp) {
        Some(UiCommand::MoveSelection(-1))
    } else {
        None
    }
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

fn run_loaded(source: LoadedSource) -> Result<(), LaunchError> {
    let window_title = format!("Exponential — {}", source.title);
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title(window_title)
            .with_inner_size([1120.0, 760.0])
            .with_min_inner_size([700.0, 480.0]),
        ..Default::default()
    };
    let today = today_utc();
    let app = BacklogApp::from_loaded(source, today).map_err(LaunchError::Index)?;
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
    run_loaded(parse_snapshot(BACKLOG))
}

pub fn run_vault(path: &Path) -> Result<(), LaunchError> {
    let source = load_vault(path).map_err(LaunchError::Vault)?;
    run_loaded(source)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::source::{local_date_from_ymd, parse_org_files};
    use egui::Vec2;
    use egui_kittest::{Harness, kittest::By, kittest::Queryable};
    use exponential_core::parse_query;
    use exponential_index::Index;

    const FIXTURE: &str = include_str!("../tests/fixtures/backlog.org");
    const SHORTCUT_LEGEND: &str = "1 INBOX  2 BACKLOG  3 OUTLINE  4 LIST  5 BOARD   J/K MOVE";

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

    fn harness() -> Harness<'static, BacklogApp> {
        Harness::new_state(
            |ctx, app| {
                theme::configure_fonts(ctx);
                app.show(ctx);
            },
            app_from_org(FIXTURE),
        )
    }

    fn press_modified_key(
        harness: &mut Harness<'_, BacklogApp>,
        key: egui::Key,
        modifiers: egui::Modifiers,
    ) {
        let input = harness.input_mut();
        input.modifiers = modifiers;
        input.events.push(egui::Event::Key {
            key,
            physical_key: Some(key),
            pressed: true,
            repeat: false,
            modifiers,
        });
    }

    #[test]
    fn modal_modes_keep_text_out_of_navigation_and_search_visible_tasks() {
        let mut harness = harness();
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
        assert_eq!(harness.state().selected, "task-first");
        assert_eq!(harness.state().active_view().id, "backlog");
        assert!(harness.state().input.contains("j2"));
        harness.press_key(egui::Key::Escape);
        harness.run();
        assert_eq!(harness.state().mode, Mode::Normal);
        assert!(harness.state().input.is_empty());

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
        assert_eq!(harness.state().selected, "task-second");
        assert_eq!(harness.state().mode, Mode::Normal);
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
        assert_eq!(harness.state().mode, Mode::Command);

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
        assert_eq!(harness.state().selected, "task-first");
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
    fn search_chooses_first_match_in_saved_view_order() {
        let mut harness =
            Harness::new_state(|ctx, app| app.show(ctx), app_from_org(MULTI_VIEW_FIXTURE));
        harness.press_key(egui::Key::Num4);
        harness.run();
        harness.press_key(egui::Key::Slash);
        harness.run();
        harness
            .input_mut()
            .events
            .push(egui::Event::Text("task".into()));
        harness.run();
        harness.press_key(egui::Key::Enter);
        harness.run();
        assert_eq!(harness.state().selected, "task-rank-2");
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
        assert_eq!(harness.state().mode, Mode::Search);
        assert_eq!(harness.state().selected, "task-first");
    }

    #[test]
    fn visual_mode_selects_the_inclusive_range_in_query_order() {
        let mut harness =
            Harness::new_state(|ctx, app| app.show(ctx), app_from_org(MULTI_VIEW_FIXTURE));
        harness.press_key(egui::Key::V);
        harness.run();
        harness.press_key(egui::Key::J);
        harness.run();
        assert_eq!(harness.state().mode, Mode::Visual);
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
        assert_eq!(harness.state().mode, Mode::Normal);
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

        populated.press_key(egui::Key::Num1);
        populated.run();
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
        empty_inbox.press_key(egui::Key::Num1);
        empty_inbox.run();
        assert!(
            empty_inbox
                .query(By::new().label("No items match this view."))
                .is_some()
        );
    }

    #[test]
    fn all_five_views_share_selection_identity_and_respect_board_rank_order() {
        let mut harness =
            Harness::new_state(|ctx, app| app.show(ctx), app_from_org(MULTI_VIEW_FIXTURE));
        assert_eq!(harness.state().active_view().id, "backlog");
        assert_eq!(harness.state().selected, "task-inbox-1");
        assert!(
            harness
                .query(By::new().label("Hidden archived task"))
                .is_none()
        );

        harness.get_by_label("Beta top-ranked task").click();
        harness.run();
        assert_eq!(harness.state().selected, "task-rank-1");

        // Outline (3) preserves epics, notes, and tasks while keeping selection identity.
        harness.press_key(egui::Key::Num3);
        harness.run();
        assert_eq!(harness.state().active_view().id, "outline");
        assert_eq!(harness.state().selected, "task-rank-1");
        assert!(harness.query(By::new().label("Core epic")).is_some());
        assert!(harness.query(By::new().label("Reference notes")).is_some());

        // List (4) renders a flat query-sorted task list without epic section headers.
        harness.get_by_label("List").click();
        harness.run();
        assert_eq!(harness.state().active_view().id, "list");
        assert_eq!(harness.state().selected, "task-rank-1");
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
        harness.press_key(egui::Key::Num5);
        harness.run();
        assert_eq!(harness.state().active_view().id, "board");
        assert_eq!(harness.state().selected, "task-rank-1");
        assert!(harness.query(By::new().label("TO DO")).is_some());
        assert!(harness.query(By::new().label("IN PROGRESS")).is_some());
        assert!(harness.get_all(By::new().label("WAITING")).count() >= 2);
        assert!(harness.query(By::new().label("COMPLETE")).is_some());

        // Moving down in TO DO advances from rank 0010 -> rank 0020 -> unranked outline order.
        harness.press_key(egui::Key::J);
        harness.run();
        assert_eq!(harness.state().selected, "task-rank-2");

        harness.press_key(egui::Key::J);
        harness.run();
        assert_eq!(harness.state().selected, "task-inbox-1");

        // Switching to Inbox (1) keeps the INBOX item selected and visible.
        harness.press_key(egui::Key::Num1);
        harness.run();
        assert_eq!(harness.state().active_view().id, "inbox");
        assert_eq!(harness.state().selected, "task-inbox-1");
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
        harness.press_key(egui::Key::Num3);
        harness.run();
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
        harness.press_key(egui::Key::Num3);
        harness.run();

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
        let selected = harness.state().selected.clone();
        let before = harness.get_by_label("Ninth task").bounding_box().unwrap();
        push_wheel(&mut harness, -1200.0);
        harness.run();
        assert_eq!(harness.state().selected, selected);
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
        assert_eq!(harness.state().selected, "task-twentieth");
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
        assert_eq!(harness.state().selected, "task-active");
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
        assert_eq!(harness.state().selected, "task-first");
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
        assert_eq!(harness.state().selected, "task-second");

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
        assert_eq!(harness.state().selected, "task-first");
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
}
