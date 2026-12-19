mod theme;

use eframe::egui::{self, Color32, RichText, Stroke};
use exponential_org::{Headline, parse};

const BACKLOG: &str = include_str!("../../../TODO.org");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum View {
    List,
    Outline,
    Board,
}

impl View {
    const ALL: [Self; 3] = [Self::List, Self::Outline, Self::Board];

    fn label(self) -> &'static str {
        match self {
            Self::List => "List",
            Self::Outline => "Outline",
            Self::Board => "Board",
        }
    }
}

struct BacklogApp {
    nodes: Vec<Node>,
    view: View,
    selected: String,
    reveal_selection: bool,
}

#[derive(Clone)]
struct Node {
    id: String,
    title: String,
    status: Option<String>,
    key: String,
    kind: Option<String>,
    level: usize,
    epic: String,
}

impl BacklogApp {
    fn from_org(source: &str) -> Self {
        let document = parse(source);
        let mut current_epic = String::new();
        let nodes: Vec<Node> = document
            .headlines
            .iter()
            .map(|headline| {
                let node = Node::from(headline);
                if headline.level == 1 {
                    current_epic.clone_from(&node.title);
                }
                node.with_epic(&current_epic)
            })
            .collect();
        let selected = nodes
            .iter()
            .find(|node| node.is_task())
            .or_else(|| nodes.first())
            .map_or_else(String::new, |node| node.id.clone());
        Self {
            nodes,
            view: View::List,
            selected,
            reveal_selection: false,
        }
    }

    fn dispatch(&mut self, command: UiCommand) {
        match command {
            UiCommand::SelectView(view) => {
                self.reveal_selection = self.view != view;
                self.view = view;
            }
            UiCommand::SelectTask(id) => {
                self.selected = id;
                self.reveal_selection = false;
            }
            UiCommand::MoveSelection(delta) => {
                let visible = self.visible_order();
                if let Some(position) = visible.iter().position(|id| id == &self.selected) {
                    let next = (position as isize + delta)
                        .clamp(0, visible.len().saturating_sub(1) as isize)
                        as usize;
                    if let Some(id) = visible.get(next) {
                        self.selected.clone_from(id);
                        self.reveal_selection = true;
                    }
                } else if let Some(id) = visible.first() {
                    self.selected.clone_from(id);
                    self.reveal_selection = true;
                }
            }
        }
    }

    fn visible_order(&self) -> Vec<String> {
        match self.view {
            View::List => self
                .nodes
                .iter()
                .filter(|node| node.is_task())
                .map(|node| node.id.clone())
                .collect(),
            View::Outline => self.nodes.iter().map(|node| node.id.clone()).collect(),
            View::Board => ["TO DO", "IN PROGRESS", "WAITING", "COMPLETE"]
                .into_iter()
                .flat_map(|category| {
                    self.nodes
                        .iter()
                        .filter(move |node| {
                            node.is_task()
                                && board_category(node.status.as_deref().unwrap_or("")) == category
                        })
                        .map(|node| node.id.clone())
                })
                .collect(),
        }
    }

    fn show(&mut self, ctx: &egui::Context) {
        theme::configure_visuals(ctx);
        if let Some(command) = ctx.input(|input| {
            if input.key_pressed(egui::Key::Num1) {
                Some(UiCommand::SelectView(View::List))
            } else if input.key_pressed(egui::Key::Num2) {
                Some(UiCommand::SelectView(View::Outline))
            } else if input.key_pressed(egui::Key::Num3) {
                Some(UiCommand::SelectView(View::Board))
            } else if input.key_pressed(egui::Key::J) || input.key_pressed(egui::Key::ArrowDown) {
                Some(UiCommand::MoveSelection(1))
            } else if input.key_pressed(egui::Key::K) || input.key_pressed(egui::Key::ArrowUp) {
                Some(UiCommand::MoveSelection(-1))
            } else {
                None
            }
        }) {
            self.dispatch(command);
        }
        egui::CentralPanel::default()
            .frame(theme::central_panel_frame())
            .show(ctx, |ui| {
                self.header(ui);
                match self.view {
                    View::List => self.list(ui),
                    View::Outline => self.outline(ui),
                    View::Board => self.board(ui),
                }
            });
    }

    fn header(&mut self, ui: &mut egui::Ui) {
        ui.horizontal(|ui| {
            ui.label(
                RichText::new("EXPONENTIAL")
                    .text_style(theme::typography::brand())
                    .strong()
                    .color(theme::palette::TEXT_SECONDARY),
            );
            ui.add_space(theme::spacing::SECTION_GAP);
            ui.label(
                RichText::new("Backlog")
                    .text_style(theme::typography::section())
                    .strong()
                    .color(theme::palette::TEXT_PRIMARY),
            );
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                ui.label(
                    RichText::new("LOCAL PREVIEW  ·  READ ONLY")
                        .text_style(theme::typography::meta())
                        .color(theme::palette::TEXT_MUTED),
                );
                ui.add_space(theme::spacing::SECTION_GAP);
                for view in View::ALL.into_iter().rev() {
                    if ui
                        .selectable_label(self.view == view, view.label())
                        .clicked()
                    {
                        self.dispatch(UiCommand::SelectView(view));
                    }
                }
            });
        });
        ui.add_space(theme::spacing::HEADER_GAP);
        ui.separator();
        ui.add_space(theme::spacing::HEADER_GAP);
        ui.horizontal(|ui| {
            ui.label(
                RichText::new(self.view.label())
                    .text_style(theme::typography::heading())
                    .strong()
                    .color(theme::palette::TEXT_PRIMARY),
            );
            ui.add_space(theme::spacing::SECTION_GAP);
            let count = self.visible_order().len();
            ui.label(
                RichText::new(format!("{count} items"))
                    .text_style(theme::typography::caption())
                    .color(theme::palette::TEXT_MUTED),
            );
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                ui.label(
                    RichText::new("1 LIST   2 OUTLINE   3 BOARD     J / K MOVE")
                        .text_style(theme::typography::meta())
                        .color(theme::palette::TEXT_MUTED),
                );
            });
        });
        ui.add_space(theme::spacing::SECTION_GAP);
    }

    fn row(&mut self, ui: &mut egui::Ui, index: usize, depth: usize, board_card: bool) {
        let node = self.nodes[index].clone();
        let selected = self.selected == node.id;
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
            self.dispatch(action);
        }
        theme::paint_item_indicators(ui, response.rect, selected, focused);
        if selected && self.reveal_selection {
            response.scroll_to_me(None);
            self.reveal_selection = false;
        }
        ui.add_space(theme::spacing::ROW_GAP);
    }

    fn list(&mut self, ui: &mut egui::Ui) {
        egui::ScrollArea::vertical()
            .id_salt("backlog-list")
            .show(ui, |ui| {
                let mut last_epic = String::new();
                for index in 0..self.nodes.len() {
                    if !self.nodes[index].is_task() {
                        continue;
                    }
                    if self.nodes[index].epic != last_epic {
                        last_epic.clone_from(&self.nodes[index].epic);
                        ui.add_space(theme::spacing::SECTION_GAP);
                        ui.label(
                            RichText::new(&last_epic)
                                .text_style(theme::typography::caption())
                                .strong()
                                .color(theme::palette::TEXT_SECONDARY),
                        );
                        ui.add_space(theme::spacing::ROW_GAP);
                    }
                    self.row(ui, index, 0, false);
                }
            });
    }

    fn outline(&mut self, ui: &mut egui::Ui) {
        egui::ScrollArea::vertical()
            .id_salt("backlog-outline")
            .show(ui, |ui| {
                for index in 0..self.nodes.len() {
                    self.row(ui, index, self.nodes[index].level.saturating_sub(1), false);
                }
            });
    }

    fn board(&mut self, ui: &mut egui::Ui) {
        const COLUMNS: [&str; 4] = ["TO DO", "IN PROGRESS", "WAITING", "COMPLETE"];
        ui.columns(COLUMNS.len(), |columns| {
            for (column, category) in columns.iter_mut().zip(COLUMNS) {
                let count = self
                    .nodes
                    .iter()
                    .filter(|node| {
                        node.is_task()
                            && board_category(node.status.as_deref().unwrap_or("")) == category
                    })
                    .count();
                column.label(
                    RichText::new(category)
                        .text_style(theme::typography::meta())
                        .strong()
                        .color(theme::status_color(category)),
                );
                column.label(
                    RichText::new(format!("{count} items"))
                        .text_style(theme::typography::caption())
                        .color(theme::palette::TEXT_MUTED),
                );
                column.add_space(theme::spacing::HEADER_GAP);
                column.separator();
                egui::ScrollArea::vertical()
                    .id_salt(("board", category))
                    .show(column, |ui| {
                        for index in 0..self.nodes.len() {
                            if self.nodes[index].is_task()
                                && board_category(self.nodes[index].status.as_deref().unwrap_or(""))
                                    == category
                            {
                                self.row(ui, index, 0, true);
                            }
                        }
                    });
            }
        });
    }
}

impl eframe::App for BacklogApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        self.show(ctx);
    }
}

impl Node {
    fn with_epic(mut self, epic: &str) -> Self {
        self.epic = epic.to_owned();
        self
    }

    fn is_task(&self) -> bool {
        self.status.is_some() && matches!(self.kind.as_deref(), None | Some("task"))
    }
}

impl<'a> From<&Headline<'a>> for Node {
    fn from(headline: &Headline<'a>) -> Self {
        let property = |name| {
            headline
                .section
                .properties
                .as_ref()
                .and_then(|properties| {
                    properties
                        .entries
                        .iter()
                        .find(|entry| entry.name.as_str() == name)
                })
                .map(|entry| entry.value.as_str())
        };
        Self {
            id: property("ID")
                .map(str::to_owned)
                .unwrap_or_else(|| format!("source-{}", headline.source.span().start)),
            title: headline.title.as_str().to_owned(),
            status: headline.keyword.map(|keyword| keyword.as_str().to_owned()),
            key: property("EXP_KEY").unwrap_or_default().to_owned(),
            kind: property("EXP_TYPE").map(str::to_owned),
            level: headline.level,
            epic: String::new(),
        }
    }
}

#[derive(Clone)]
enum UiCommand {
    SelectView(View),
    SelectTask(String),
    MoveSelection(isize),
}

fn status_marker(status: Option<&str>) -> &'static str {
    match status {
        Some("DONE") => "✓",
        Some("CANCELLED") => "×",
        Some(_) => "○",
        None => "·",
    }
}

fn board_category(status: &str) -> &'static str {
    match status {
        "INBOX" | "TODO" => "TO DO",
        "NEXT" | "ACTIVE" => "IN PROGRESS",
        "WAITING" | "SOMEDAY" => "WAITING",
        "DONE" | "CANCELLED" => "COMPLETE",
        _ => "TO DO",
    }
}

pub fn run() -> eframe::Result<()> {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_title("Exponential — Backlog Preview")
            .with_inner_size([1120.0, 760.0])
            .with_min_inner_size([700.0, 480.0]),
        ..Default::default()
    };
    eframe::run_native(
        "Exponential",
        options,
        Box::new(|ctx| {
            theme::configure_fonts(&ctx.egui_ctx);
            Ok(Box::new(BacklogApp::from_org(BACKLOG)))
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use egui::Vec2;
    use egui_kittest::{Harness, kittest::Queryable};

    const FIXTURE: &str = include_str!("../tests/fixtures/backlog.org");

    fn harness() -> Harness<'static, BacklogApp> {
        Harness::new_state(
            |ctx, app| {
                theme::configure_fonts(ctx);
                app.show(ctx);
            },
            BacklogApp::from_org(FIXTURE),
        )
    }

    #[test]
    fn fixture_renders_tasks_statuses_and_epic_group_without_decoys() {
        let harness = harness();
        assert!(
            harness
                .query(egui_kittest::kittest::By::new().label("Alpha epic"))
                .is_some()
        );
        assert!(
            harness
                .query(egui_kittest::kittest::By::new().label("First task"))
                .is_some()
        );
        assert!(
            harness
                .get_all(egui_kittest::kittest::By::new().label("TODO"))
                .count()
                >= 1
        );
        assert!(
            harness
                .query(egui_kittest::kittest::By::new().label("Plain heading decoy"))
                .is_none()
        );
    }

    #[test]
    fn keyboard_and_pointer_actions_keep_identity_and_follow_visible_order() {
        let mut harness = harness();
        assert_eq!(harness.state().selected, "task-first");

        harness.press_key(egui::Key::J);
        harness.run();
        assert_eq!(harness.state().selected, "task-active");

        harness.press_key(egui::Key::Num3);
        harness.run();
        assert_eq!(harness.state().view, View::Board);
        assert_eq!(harness.state().selected, "task-active");
        assert!(
            harness
                .query(egui_kittest::kittest::By::new().label("First task"))
                .is_some()
        );
        assert!(
            harness
                .query(egui_kittest::kittest::By::new().label("Alpha epic"))
                .is_none()
        );

        harness.get_by_label("Second task").click();
        harness.run();
        assert_eq!(harness.state().selected, "task-second");

        harness.press_key(egui::Key::J);
        harness.run();
        assert_eq!(harness.state().selected, "task-third");

        harness.press_key(egui::Key::Num2);
        harness.run();
        assert_eq!(harness.state().view, View::Outline);
        assert_eq!(harness.state().selected, "task-third");
        assert!(
            harness
                .query(egui_kittest::kittest::By::new().label("Third task"))
                .is_some()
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
                BacklogApp::from_org(FIXTURE),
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
            .get_by_label("1 LIST   2 OUTLINE   3 BOARD     J / K MOVE")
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
                BacklogApp::from_org(FIXTURE),
            );
        let header_bottom = harness
            .get_by_label("1 LIST   2 OUTLINE   3 BOARD     J / K MOVE")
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
