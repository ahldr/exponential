use std::sync::{Arc, LazyLock};

use eframe::egui::{
    self, Color32, CornerRadius, FontFamily, FontId, Frame, Margin, Rect, Stroke, StrokeKind,
    TextStyle, Vec2, epaint::Shadow, style::Selection,
};

pub mod palette {
    use eframe::egui::Color32;

    pub const BG_CANVAS: Color32 = Color32::from_rgb(14, 16, 20);
    pub const BG_SURFACE: Color32 = Color32::from_rgb(20, 23, 29);
    pub const BG_HOVER: Color32 = Color32::from_rgb(28, 32, 41);
    pub const BG_SELECTED: Color32 = Color32::from_rgb(33, 41, 56);
    pub const BG_CODE: Color32 = Color32::from_rgb(26, 30, 38);

    pub const BORDER_SUBTLE: Color32 = Color32::from_rgb(38, 43, 54);
    pub const BORDER_STRONG: Color32 = Color32::from_rgb(64, 73, 92);

    pub const TEXT_PRIMARY: Color32 = Color32::from_rgb(236, 240, 246);
    pub const TEXT_SECONDARY: Color32 = Color32::from_rgb(176, 186, 203);
    pub const TEXT_MUTED: Color32 = Color32::from_rgb(138, 150, 170);

    pub const ACCENT: Color32 = Color32::from_rgb(112, 156, 255);
    pub const ACCENT_SUBTLE: Color32 = Color32::from_rgb(46, 68, 114);
    pub const ACCENT_FOCUS: Color32 = Color32::from_rgb(146, 184, 255);

    pub const STATUS_DONE: Color32 = Color32::from_rgb(118, 186, 146);
    pub const STATUS_ACTIVE: Color32 = Color32::from_rgb(122, 165, 255);
    pub const STATUS_WAITING: Color32 = Color32::from_rgb(220, 174, 102);
    pub const STATUS_SOMEDAY: Color32 = Color32::from_rgb(168, 156, 212);
    pub const STATUS_NEUTRAL: Color32 = Color32::from_rgb(144, 156, 176);

    pub const WARN_FG: Color32 = Color32::from_rgb(220, 174, 102);
    pub const ERROR_FG: Color32 = Color32::from_rgb(232, 112, 112);

    pub const SEARCH_MATCH_BG: Color32 = Color32::from_rgb(86, 67, 26);
    pub const SEARCH_MATCH_FG: Color32 = Color32::from_rgb(255, 228, 158);

    pub const MODE_NORMAL_BG: Color32 = Color32::from_rgb(30, 48, 82);
    pub const MODE_NORMAL_FG: Color32 = Color32::from_rgb(168, 200, 255);
    pub const MODE_INSERT_BG: Color32 = Color32::from_rgb(24, 62, 44);
    pub const MODE_INSERT_FG: Color32 = Color32::from_rgb(154, 226, 182);
    pub const MODE_VISUAL_BG: Color32 = Color32::from_rgb(56, 40, 84);
    pub const MODE_VISUAL_FG: Color32 = Color32::from_rgb(206, 188, 248);
    pub const MODE_DRAFT_BG: Color32 = Color32::from_rgb(76, 54, 24);
    pub const MODE_DRAFT_FG: Color32 = Color32::from_rgb(246, 208, 140);
    pub const MODE_COMMAND_BG: Color32 = Color32::from_rgb(38, 44, 56);
    pub const MODE_COMMAND_FG: Color32 = Color32::from_rgb(228, 234, 244);
    pub const RECORDING_BG: Color32 = Color32::from_rgb(88, 30, 34);
    pub const RECORDING_FG: Color32 = Color32::from_rgb(255, 180, 180);
}

pub mod typography {
    use super::*;

    pub const CAPTION_SIZE: f32 = 11.0;
    pub const META_SIZE: f32 = 10.5;
    pub const BODY_SIZE: f32 = 13.0;
    pub const BUTTON_SIZE: f32 = 12.5;
    pub const SECTION_SIZE: f32 = 14.0;
    pub const HEADING_SIZE: f32 = 18.0;
    pub const BRAND_SIZE: f32 = 11.0;

    static SECTION_STYLE: LazyLock<TextStyle> =
        LazyLock::new(|| TextStyle::Name(Arc::from("section")));
    static BRAND_STYLE: LazyLock<TextStyle> = LazyLock::new(|| TextStyle::Name(Arc::from("brand")));

    pub fn caption() -> TextStyle {
        TextStyle::Small
    }

    pub fn meta() -> TextStyle {
        TextStyle::Monospace
    }

    pub fn body() -> TextStyle {
        TextStyle::Body
    }

    pub fn section() -> TextStyle {
        SECTION_STYLE.clone()
    }

    pub fn heading() -> TextStyle {
        TextStyle::Heading
    }

    pub fn brand() -> TextStyle {
        BRAND_STYLE.clone()
    }

    pub fn text_styles() -> [(TextStyle, FontId); 7] {
        [
            (
                caption(),
                FontId::new(CAPTION_SIZE, FontFamily::Proportional),
            ),
            (meta(), FontId::new(META_SIZE, FontFamily::Monospace)),
            (body(), FontId::new(BODY_SIZE, FontFamily::Proportional)),
            (
                TextStyle::Button,
                FontId::new(BUTTON_SIZE, FontFamily::Proportional),
            ),
            (
                section(),
                FontId::new(SECTION_SIZE, FontFamily::Proportional),
            ),
            (
                heading(),
                FontId::new(HEADING_SIZE, FontFamily::Proportional),
            ),
            (brand(), FontId::new(BRAND_SIZE, FontFamily::Monospace)),
        ]
    }
}

pub fn configure_fonts(ctx: &egui::Context) {
    let mut fonts = egui::FontDefinitions::default();
    fonts.font_data.insert(
        "ibm_plex_sans".to_owned(),
        egui::FontData::from_static(include_bytes!("../assets/fonts/IBMPlexSans.ttf")).into(),
    );
    fonts.font_data.insert(
        "ibm_plex_mono".to_owned(),
        egui::FontData::from_static(include_bytes!("../assets/fonts/IBMPlexMono.ttf")).into(),
    );
    fonts
        .families
        .get_mut(&FontFamily::Proportional)
        .expect("egui proportional family")
        .insert(0, "ibm_plex_sans".to_owned());
    fonts
        .families
        .get_mut(&FontFamily::Monospace)
        .expect("egui monospace family")
        .insert(0, "ibm_plex_mono".to_owned());
    ctx.set_fonts(fonts);
}

pub mod spacing {
    use super::*;

    pub const PANEL_MARGIN: Margin = Margin::symmetric(18, 14);
    pub const ROW_MARGIN: Margin = Margin::symmetric(8, 4);
    pub const CARD_MARGIN: Margin = Margin::symmetric(8, 6);

    pub const ITEM_SPACING: Vec2 = Vec2::new(6.0, 2.0);
    pub const BUTTON_PADDING: Vec2 = Vec2::new(6.0, 3.0);
    pub const INTERACT_SIZE: Vec2 = Vec2::new(36.0, 20.0);
    pub const INDENT: f32 = 16.0;

    pub const HEADER_GAP: f32 = 6.0;
    pub const SECTION_GAP: f32 = 8.0;
    pub const INLINE_GAP: f32 = 6.0;
    pub const ROW_GAP: f32 = 2.0;

    pub const RADIUS: CornerRadius = CornerRadius::same(4);
    pub const SELECTION_BAR_WIDTH: f32 = 2.5;
    pub const FOCUS_RING_WIDTH: f32 = 1.5;
}

pub fn configure_visuals(ctx: &egui::Context) {
    ctx.style_mut(|style| {
        for (text_style, font_id) in typography::text_styles() {
            style.text_styles.insert(text_style, font_id);
        }

        style.spacing.item_spacing = spacing::ITEM_SPACING;
        style.spacing.window_margin = spacing::PANEL_MARGIN;
        style.spacing.button_padding = spacing::BUTTON_PADDING;
        style.spacing.interact_size = spacing::INTERACT_SIZE;
        style.spacing.indent = spacing::INDENT;

        let cursor_blink = style.visuals.text_cursor.blink;
        let mut visuals = egui::Visuals::dark();
        visuals.dark_mode = true;
        visuals.override_text_color = None;
        visuals.panel_fill = palette::BG_CANVAS;
        visuals.window_fill = palette::BG_SURFACE;
        visuals.window_stroke = Stroke::new(1.0_f32, palette::BORDER_SUBTLE);
        visuals.window_corner_radius = spacing::RADIUS;
        visuals.window_shadow = Shadow::NONE;
        visuals.menu_corner_radius = spacing::RADIUS;
        visuals.faint_bg_color = palette::BG_SURFACE;
        visuals.extreme_bg_color = palette::BG_CANVAS;
        visuals.code_bg_color = palette::BG_CODE;
        visuals.hyperlink_color = palette::ACCENT;
        visuals.warn_fg_color = palette::WARN_FG;
        visuals.error_fg_color = palette::ERROR_FG;
        visuals.text_cursor.blink = cursor_blink;
        visuals.text_cursor.stroke = Stroke::new(2.0_f32, palette::ACCENT_FOCUS);

        visuals.selection = Selection {
            bg_fill: palette::ACCENT_SUBTLE,
            stroke: Stroke::new(1.0_f32, palette::TEXT_PRIMARY),
        };

        visuals.widgets.noninteractive.weak_bg_fill = palette::BG_SURFACE;
        visuals.widgets.noninteractive.bg_fill = palette::BG_SURFACE;
        visuals.widgets.noninteractive.bg_stroke = Stroke::new(1.0_f32, palette::BORDER_SUBTLE);
        visuals.widgets.noninteractive.fg_stroke = Stroke::new(1.0_f32, palette::TEXT_PRIMARY);
        visuals.widgets.noninteractive.corner_radius = spacing::RADIUS;
        visuals.widgets.noninteractive.expansion = 0.0;

        visuals.widgets.inactive.weak_bg_fill = palette::BG_SURFACE;
        visuals.widgets.inactive.bg_fill = palette::BG_SURFACE;
        visuals.widgets.inactive.bg_stroke = Stroke::new(1.0_f32, palette::BORDER_SUBTLE);
        visuals.widgets.inactive.fg_stroke = Stroke::new(1.0_f32, palette::TEXT_SECONDARY);
        visuals.widgets.inactive.corner_radius = spacing::RADIUS;
        visuals.widgets.inactive.expansion = 0.0;

        visuals.widgets.hovered.weak_bg_fill = palette::BG_HOVER;
        visuals.widgets.hovered.bg_fill = palette::BG_HOVER;
        visuals.widgets.hovered.bg_stroke = Stroke::new(1.0_f32, palette::BORDER_STRONG);
        visuals.widgets.hovered.fg_stroke = Stroke::new(1.0_f32, palette::TEXT_PRIMARY);
        visuals.widgets.hovered.corner_radius = spacing::RADIUS;
        visuals.widgets.hovered.expansion = 0.0;

        visuals.widgets.active.weak_bg_fill = palette::BG_SELECTED;
        visuals.widgets.active.bg_fill = palette::BG_SELECTED;
        visuals.widgets.active.bg_stroke =
            Stroke::new(spacing::FOCUS_RING_WIDTH, palette::ACCENT_FOCUS);
        visuals.widgets.active.fg_stroke = Stroke::new(1.0_f32, palette::TEXT_PRIMARY);
        visuals.widgets.active.corner_radius = spacing::RADIUS;
        visuals.widgets.active.expansion = 0.0;

        visuals.widgets.open.weak_bg_fill = palette::BG_SELECTED;
        visuals.widgets.open.bg_fill = palette::BG_SURFACE;
        visuals.widgets.open.bg_stroke = Stroke::new(1.0_f32, palette::BORDER_STRONG);
        visuals.widgets.open.fg_stroke = Stroke::new(1.0_f32, palette::TEXT_PRIMARY);
        visuals.widgets.open.corner_radius = spacing::RADIUS;
        visuals.widgets.open.expansion = 0.0;

        style.visuals = visuals;
    });
}

pub fn central_panel_frame() -> Frame {
    Frame::new()
        .fill(palette::BG_CANVAS)
        .inner_margin(spacing::PANEL_MARGIN)
}

pub fn item_frame(board_card: bool, selected: bool) -> Frame {
    let (fill, stroke) = item_frame_style(board_card, selected, false);
    Frame::new()
        .fill(fill)
        .stroke(stroke)
        .corner_radius(spacing::RADIUS)
        .inner_margin(if board_card {
            spacing::CARD_MARGIN
        } else {
            spacing::ROW_MARGIN
        })
}

pub fn item_frame_style(board_card: bool, selected: bool, hovered: bool) -> (Color32, Stroke) {
    let fill = if selected {
        palette::BG_SELECTED
    } else if hovered {
        palette::BG_HOVER
    } else if board_card {
        palette::BG_SURFACE
    } else {
        Color32::TRANSPARENT
    };

    let border_color = if selected {
        palette::ACCENT_SUBTLE
    } else if hovered {
        palette::BORDER_STRONG
    } else if board_card {
        palette::BORDER_SUBTLE
    } else {
        Color32::TRANSPARENT
    };

    (fill, Stroke::new(1.0_f32, border_color))
}

pub fn paint_item_indicators(ui: &egui::Ui, rect: Rect, selected: bool, focused: bool) {
    if selected {
        let x = rect.left() + spacing::SELECTION_BAR_WIDTH * 0.5;
        ui.painter().line_segment(
            [
                egui::pos2(x, rect.top() + 2.0),
                egui::pos2(x, rect.bottom() - 2.0),
            ],
            Stroke::new(spacing::SELECTION_BAR_WIDTH, palette::ACCENT),
        );
    }
    if focused {
        ui.painter().rect_stroke(
            rect,
            spacing::RADIUS,
            Stroke::new(spacing::FOCUS_RING_WIDTH, palette::ACCENT_FOCUS),
            StrokeKind::Inside,
        );
    }
}

pub fn mode_badge_colors(mode: crate::vim::Mode) -> (Color32, Color32) {
    match mode {
        crate::vim::Mode::Normal => (palette::MODE_NORMAL_BG, palette::MODE_NORMAL_FG),
        crate::vim::Mode::Insert => (palette::MODE_INSERT_BG, palette::MODE_INSERT_FG),
        crate::vim::Mode::Visual => (palette::MODE_VISUAL_BG, palette::MODE_VISUAL_FG),
        crate::vim::Mode::DraftNormal => (palette::MODE_DRAFT_BG, palette::MODE_DRAFT_FG),
        crate::vim::Mode::Search(_) => (palette::SEARCH_MATCH_BG, palette::SEARCH_MATCH_FG),
        crate::vim::Mode::Command => (palette::MODE_COMMAND_BG, palette::MODE_COMMAND_FG),
    }
}

pub fn status_color(status: &str) -> Color32 {
    match status {
        "DONE" | "CANCELLED" | "COMPLETE" => palette::STATUS_DONE,
        "ACTIVE" | "NEXT" | "IN PROGRESS" => palette::STATUS_ACTIVE,
        "WAITING" => palette::STATUS_WAITING,
        "SOMEDAY" => palette::STATUS_SOMEDAY,
        _ => palette::STATUS_NEUTRAL,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn linear_channel(byte: u8) -> f32 {
        let c = f32::from(byte) / 255.0;
        if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    }

    fn relative_luminance(color: Color32) -> f32 {
        0.2126 * linear_channel(color.r())
            + 0.7152 * linear_channel(color.g())
            + 0.0722 * linear_channel(color.b())
    }

    fn contrast_ratio(a: Color32, b: Color32) -> f32 {
        let l1 = relative_luminance(a);
        let l2 = relative_luminance(b);
        let (lighter, darker) = if l1 >= l2 { (l1, l2) } else { (l2, l1) };
        (lighter + 0.05) / (darker + 0.05)
    }

    #[test]
    fn palette_tokens_meet_wcag_aa_contrast_on_all_surfaces() {
        let surfaces = [
            ("canvas", palette::BG_CANVAS),
            ("surface", palette::BG_SURFACE),
            ("hover", palette::BG_HOVER),
            ("selected", palette::BG_SELECTED),
        ];
        let text_and_accents = [
            ("primary", palette::TEXT_PRIMARY),
            ("secondary", palette::TEXT_SECONDARY),
            ("muted", palette::TEXT_MUTED),
            ("accent", palette::ACCENT),
            ("focus", palette::ACCENT_FOCUS),
            ("status_done", palette::STATUS_DONE),
            ("status_active", palette::STATUS_ACTIVE),
            ("status_waiting", palette::STATUS_WAITING),
            ("status_someday", palette::STATUS_SOMEDAY),
            ("status_neutral", palette::STATUS_NEUTRAL),
        ];

        for (bg_name, bg) in surfaces {
            for (fg_name, fg) in text_and_accents {
                let ratio = contrast_ratio(fg, bg);
                assert!(
                    ratio >= 4.5,
                    "{fg_name} on {bg_name} contrast ratio {ratio:.2} is below WCAG AA 4.5:1"
                );
            }
        }

        let badge_pairs = [
            ("search", palette::SEARCH_MATCH_BG, palette::SEARCH_MATCH_FG),
            ("normal", palette::MODE_NORMAL_BG, palette::MODE_NORMAL_FG),
            ("insert", palette::MODE_INSERT_BG, palette::MODE_INSERT_FG),
            ("visual", palette::MODE_VISUAL_BG, palette::MODE_VISUAL_FG),
            ("draft", palette::MODE_DRAFT_BG, palette::MODE_DRAFT_FG),
            (
                "command",
                palette::MODE_COMMAND_BG,
                palette::MODE_COMMAND_FG,
            ),
            ("recording", palette::RECORDING_BG, palette::RECORDING_FG),
        ];
        for (name, bg, fg) in badge_pairs {
            let ratio = contrast_ratio(fg, bg);
            assert!(
                ratio >= 4.5,
                "{name} badge contrast ratio {ratio:.2} is below WCAG AA 4.5:1"
            );
        }
    }

    #[test]
    fn configure_visuals_applies_typography_compact_spacing_and_focus_stroke() {
        let ctx = egui::Context::default();
        configure_fonts(&ctx);
        configure_visuals(&ctx);

        let style = ctx.style();
        assert_eq!(
            style.text_styles.get(&typography::caption()).unwrap().size,
            typography::CAPTION_SIZE
        );
        assert_eq!(
            style.text_styles.get(&typography::meta()).unwrap(),
            &FontId::new(typography::META_SIZE, FontFamily::Monospace)
        );
        assert_eq!(
            style.text_styles.get(&typography::body()).unwrap().size,
            typography::BODY_SIZE
        );
        assert_eq!(
            style.text_styles.get(&typography::section()).unwrap().size,
            typography::SECTION_SIZE
        );
        assert_eq!(
            style.text_styles.get(&typography::heading()).unwrap().size,
            typography::HEADING_SIZE
        );
        assert_eq!(
            style.text_styles.get(&typography::brand()).unwrap().size,
            typography::BRAND_SIZE
        );

        assert_eq!(style.spacing.item_spacing, spacing::ITEM_SPACING);
        assert_eq!(style.spacing.button_padding, spacing::BUTTON_PADDING);
        assert_eq!(style.spacing.indent, spacing::INDENT);

        assert!(style.visuals.dark_mode);
        assert_eq!(style.visuals.panel_fill, palette::BG_CANVAS);
        assert_eq!(style.visuals.selection.bg_fill, palette::ACCENT_SUBTLE);
        assert_eq!(
            style.visuals.widgets.active.bg_stroke,
            Stroke::new(spacing::FOCUS_RING_WIDTH, palette::ACCENT_FOCUS)
        );
    }
}
