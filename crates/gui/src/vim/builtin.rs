use super::projection::{ProjectionLayout, ViewProjection};
use super::types::{
    EngineOutcome, Mode, MotionState, SearchDirection, SearchState, UiCommand, ViewportMetrics,
    VimKey,
};

const MAX_COUNT: usize = 9999;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PendingPrefix {
    G,
    Space,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CharClass {
    Whitespace,
    Word,
    Punct,
}

#[derive(Debug, Default)]
pub struct BuiltinEngine {
    count: Option<usize>,
    pending: Option<PendingPrefix>,
    preferred_board_row: Option<usize>,
}

impl BuiltinEngine {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn from_snapshot(state: &MotionState, projection: &ViewProjection) -> Self {
        Self {
            count: None,
            pending: None,
            preferred_board_row: board_row_for_selection(projection, state),
        }
    }

    pub fn sync_view(
        &mut self,
        projection: &ViewProjection,
        state: &mut MotionState,
        _viewport: ViewportMetrics,
    ) {
        self.clear_pending(state);
        if state.selected_id.is_none() {
            state.selected_id = projection.id_at(0).map(str::to_owned);
        }
        if state.mode == Mode::Visual
            && state
                .visual_anchor_id
                .as_deref()
                .and_then(|id| projection.line_of(id))
                .is_none()
        {
            state.mode = Mode::Normal;
            state.visual_anchor_id = None;
        }
        self.preferred_board_row = board_row_for_selection(projection, state);
    }

    pub fn sync_pointer_selection(&mut self, projection: &ViewProjection, state: &mut MotionState) {
        self.preferred_board_row = board_row_for_selection(projection, state);
    }

    pub fn handle_key(
        &mut self,
        key: &VimKey,
        projection: &ViewProjection,
        state: &mut MotionState,
        viewport: ViewportMetrics,
        view_count: usize,
    ) -> EngineOutcome {
        match state.mode {
            Mode::Normal | Mode::Visual => {
                self.handle_navigation_key(key, projection, state, viewport, view_count)
            }
            Mode::DraftNormal => self.handle_draft_normal_key(key, projection, state),
            Mode::Insert => {
                if key.as_str() == "<Esc>" {
                    self.exit_insert_to_draft_normal(state);
                    EngineOutcome {
                        surrender_focus: true,
                        ..Default::default()
                    }
                } else {
                    EngineOutcome::default()
                }
            }
            Mode::Search(_) | Mode::Command => {
                if key.as_str() == "<Esc>" {
                    self.cancel_to_normal(projection, state);
                    EngineOutcome {
                        surrender_focus: true,
                        ..Default::default()
                    }
                } else {
                    EngineOutcome::default()
                }
            }
        }
    }

    #[cfg(test)]
    pub fn submit_search(
        &mut self,
        pattern: &str,
        direction: SearchDirection,
        projection: &ViewProjection,
        state: &mut MotionState,
    ) {
        self.clear_pending(state);
        state.mode = Mode::Normal;
        state.visual_anchor_id = None;
        state.input.clear();
        state.message = None;
        state.search = Some(SearchState {
            pattern: pattern.to_owned(),
            direction,
        });
        if !self.search_step(pattern, direction, projection, state) {
            state.message = Some("No matching title".to_owned());
        }
    }

    pub fn set_search_pattern(
        &mut self,
        pattern: &str,
        direction: SearchDirection,
        state: &mut MotionState,
    ) {
        state.search = Some(SearchState {
            pattern: pattern.to_owned(),
            direction,
        });
    }

    pub fn enter_insert(&mut self, state: &mut MotionState) {
        self.clear_pending(state);
        if matches!(state.mode, Mode::DraftNormal | Mode::Insert) {
            state.draft_cursor = state.draft_cursor.min(state.input.chars().count());
        } else {
            state.input.clear();
            state.draft_cursor = 0;
        }
        state.visual_anchor_id = None;
        state.message = None;
        state.mode = Mode::Insert;
    }

    pub fn sync_draft_from_ui(&mut self, text: &str, cursor_char: usize, state: &mut MotionState) {
        if state.input != text {
            state.input.clear();
            state.input.push_str(text);
        }
        state.draft_cursor = cursor_char.min(state.input.chars().count());
    }

    pub fn exit_insert_to_draft_normal(&mut self, state: &mut MotionState) {
        self.clear_pending(state);
        state.mode = Mode::DraftNormal;
        let max_cursor = state.input.chars().count().saturating_sub(1);
        state.draft_cursor = state.draft_cursor.saturating_sub(1).min(max_cursor);
    }

    pub fn cancel_to_normal(&mut self, projection: &ViewProjection, state: &mut MotionState) {
        self.clear_pending(state);
        state.mode = Mode::Normal;
        state.visual_anchor_id = None;
        state.input.clear();
        state.draft_cursor = 0;
        state.message = None;
        self.preferred_board_row = board_row_for_selection(projection, state);
    }

    fn handle_navigation_key(
        &mut self,
        key: &VimKey,
        projection: &ViewProjection,
        state: &mut MotionState,
        viewport: ViewportMetrics,
        view_count: usize,
    ) -> EngineOutcome {
        let raw = key.as_str();
        if raw == "<Esc>" {
            if self.count.is_some() || self.pending.is_some() {
                self.clear_pending(state);
                return EngineOutcome::default();
            }
            if state.mode == Mode::Visual {
                state.mode = Mode::Normal;
                state.visual_anchor_id = None;
            }
            state.message = None;
            return EngineOutcome {
                surrender_focus: true,
                ..Default::default()
            };
        }

        if let Some(prefix) = self.pending {
            let count = self.take_count(state);
            return self.resolve_prefix(prefix, raw, count, projection, state, view_count);
        }

        if let Some(digit) = parse_digit(raw)
            && (digit > 0 || self.count.is_some())
        {
            self.push_count_digit(digit, state);
            return EngineOutcome::default();
        }

        match raw {
            "g" => {
                self.pending = Some(PendingPrefix::G);
                self.sync_pending_keys(state);
                return EngineOutcome::default();
            }
            "<Space>" => {
                self.pending = Some(PendingPrefix::Space);
                self.sync_pending_keys(state);
                return EngineOutcome::default();
            }
            _ => {}
        }

        let count = self.take_count(state);
        state.message = None;

        match raw {
            "j" | "<Down>" => {
                self.move_vertical(clamp_isize(count.unwrap_or(1)), projection, state);
            }
            "k" | "<Up>" => {
                self.move_vertical(-clamp_isize(count.unwrap_or(1)), projection, state);
            }
            "G" => {
                if !projection.is_empty() {
                    let last = projection.len() - 1;
                    let target = match count {
                        Some(n) => n.saturating_sub(1).min(last),
                        None => last,
                    };
                    self.select_line(target, projection, state, true);
                }
            }
            "<C-d>" => {
                let step = (viewport.visible_rows / 2)
                    .max(1)
                    .saturating_mul(count.unwrap_or(1));
                self.move_vertical(clamp_isize(step), projection, state);
            }
            "<C-u>" => {
                let step = (viewport.visible_rows / 2)
                    .max(1)
                    .saturating_mul(count.unwrap_or(1));
                self.move_vertical(-clamp_isize(step), projection, state);
            }
            "<C-f>" => {
                let step = viewport
                    .visible_rows
                    .max(1)
                    .saturating_mul(count.unwrap_or(1));
                self.move_vertical(clamp_isize(step), projection, state);
            }
            "<C-b>" => {
                let step = viewport
                    .visible_rows
                    .max(1)
                    .saturating_mul(count.unwrap_or(1));
                self.move_vertical(-clamp_isize(step), projection, state);
            }
            "H" => {
                if !projection.is_empty() {
                    let target = viewport.top_row.min(projection.len() - 1);
                    self.select_line(target, projection, state, true);
                }
            }
            "M" => {
                if !projection.is_empty() {
                    let target = viewport
                        .top_row
                        .saturating_add(viewport.visible_rows / 2)
                        .min(projection.len() - 1);
                    self.select_line(target, projection, state, true);
                }
            }
            "L" => {
                if !projection.is_empty() {
                    let target = viewport
                        .top_row
                        .saturating_add(viewport.visible_rows.saturating_sub(1))
                        .min(projection.len() - 1);
                    self.select_line(target, projection, state, true);
                }
            }
            "h" | "<Left>" => self.move_horizontal(false, count.unwrap_or(1), projection, state),
            "l" | "<Right>" => self.move_horizontal(true, count.unwrap_or(1), projection, state),
            "v" | "V" => self.toggle_visual(projection, state),
            "o" if state.mode == Mode::Visual => self.swap_visual_endpoints(projection, state),
            "/" => return self.enter_prompt(Mode::Search(SearchDirection::Forward), state),
            "?" => return self.enter_prompt(Mode::Search(SearchDirection::Backward), state),
            ":" => return self.enter_prompt(Mode::Command, state),
            "i" if state.mode == Mode::Normal => {
                self.enter_insert(state);
                return EngineOutcome {
                    focus_input: true,
                    ..Default::default()
                };
            }
            "n" => self.repeat_search(false, count.unwrap_or(1), projection, state),
            "N" => self.repeat_search(true, count.unwrap_or(1), projection, state),
            _ => {}
        }

        EngineOutcome::default()
    }

    fn handle_draft_normal_key(
        &mut self,
        key: &VimKey,
        projection: &ViewProjection,
        state: &mut MotionState,
    ) -> EngineOutcome {
        let raw = key.as_str();
        if raw == "<Esc>" {
            if self.count.is_some() || self.pending.is_some() {
                self.clear_pending(state);
                return EngineOutcome::default();
            }
            self.cancel_to_normal(projection, state);
            return EngineOutcome {
                surrender_focus: true,
                ..Default::default()
            };
        }

        if let Some(digit) = parse_digit(raw)
            && (digit > 0 || self.count.is_some())
        {
            self.push_count_digit(digit, state);
            return EngineOutcome::default();
        }

        let count = self.take_count(state).unwrap_or(1);
        let mut chars: Vec<char> = state.input.chars().collect();
        let len = chars.len();
        let max_cursor = len.saturating_sub(1);
        state.draft_cursor = state.draft_cursor.min(max_cursor);

        match raw {
            "h" | "<Left>" => {
                state.draft_cursor = state.draft_cursor.saturating_sub(count);
            }
            "l" | "<Right>" => {
                state.draft_cursor = state.draft_cursor.saturating_add(count).min(max_cursor);
            }
            "0" => {
                state.draft_cursor = 0;
            }
            "$" => {
                state.draft_cursor = max_cursor;
            }
            "w" => {
                for _ in 0..count {
                    state.draft_cursor = next_word_start(&chars, state.draft_cursor);
                }
            }
            "b" => {
                for _ in 0..count {
                    state.draft_cursor = prev_word_start(&chars, state.draft_cursor);
                }
            }
            "x" => {
                if state.draft_cursor < len {
                    let end = state.draft_cursor.saturating_add(count).min(len);
                    chars.drain(state.draft_cursor..end);
                    state.input = chars.into_iter().collect();
                    let new_max = state.input.chars().count().saturating_sub(1);
                    state.draft_cursor = state.draft_cursor.min(new_max);
                }
            }
            "i" => {
                state.mode = Mode::Insert;
                return EngineOutcome {
                    focus_input: true,
                    ..Default::default()
                };
            }
            "a" => {
                state.draft_cursor = if len == 0 {
                    0
                } else {
                    state.draft_cursor.saturating_add(1).min(len)
                };
                state.mode = Mode::Insert;
                return EngineOutcome {
                    focus_input: true,
                    ..Default::default()
                };
            }
            "I" => {
                state.draft_cursor = 0;
                state.mode = Mode::Insert;
                return EngineOutcome {
                    focus_input: true,
                    ..Default::default()
                };
            }
            "A" => {
                state.draft_cursor = len;
                state.mode = Mode::Insert;
                return EngineOutcome {
                    focus_input: true,
                    ..Default::default()
                };
            }
            _ => {}
        }

        EngineOutcome::default()
    }

    fn resolve_prefix(
        &mut self,
        prefix: PendingPrefix,
        raw: &str,
        count: Option<usize>,
        projection: &ViewProjection,
        state: &mut MotionState,
        view_count: usize,
    ) -> EngineOutcome {
        state.message = None;
        let mut outcome = EngineOutcome::default();
        match prefix {
            PendingPrefix::G => match raw {
                "g" => {
                    if !projection.is_empty() {
                        let target = count
                            .unwrap_or(1)
                            .saturating_sub(1)
                            .min(projection.len() - 1);
                        self.select_line(target, projection, state, true);
                    }
                }
                "t" => match count {
                    Some(n) => {
                        if let Some(index) = n.checked_sub(1)
                            && index < view_count
                        {
                            outcome.commands.push(UiCommand::SelectView(index));
                        }
                    }
                    None => outcome.commands.push(UiCommand::CycleView(1)),
                },
                "T" => {
                    outcome
                        .commands
                        .push(UiCommand::CycleView(-clamp_isize(count.unwrap_or(1))));
                }
                _ => {}
            },
            PendingPrefix::Space => {
                if let Some(digit) = parse_digit(raw)
                    && digit >= 1
                {
                    let index = digit - 1;
                    if index < view_count {
                        outcome.commands.push(UiCommand::SelectView(index));
                    }
                }
            }
        }
        outcome
    }

    fn enter_prompt(&mut self, mode: Mode, state: &mut MotionState) -> EngineOutcome {
        self.clear_pending(state);
        state.mode = mode;
        state.visual_anchor_id = None;
        state.input.clear();
        state.message = None;
        EngineOutcome {
            focus_input: true,
            ..Default::default()
        }
    }

    fn toggle_visual(&mut self, projection: &ViewProjection, state: &mut MotionState) {
        if state.mode == Mode::Visual {
            state.mode = Mode::Normal;
            state.visual_anchor_id = None;
            return;
        }
        state.mode = Mode::Visual;
        if projection.is_empty() {
            state.visual_anchor_id = None;
            return;
        }
        if current_line(projection, state).is_none() {
            self.select_line(0, projection, state, true);
        }
        state.visual_anchor_id = state.selected_id.clone();
    }

    fn swap_visual_endpoints(&mut self, projection: &ViewProjection, state: &mut MotionState) {
        if state.selected_id != state.visual_anchor_id {
            std::mem::swap(&mut state.selected_id, &mut state.visual_anchor_id);
            state.reveal_selection = true;
            self.preferred_board_row = board_row_for_selection(projection, state);
        }
    }

    fn move_vertical(
        &mut self,
        delta: isize,
        projection: &ViewProjection,
        state: &mut MotionState,
    ) {
        if projection.is_empty() {
            return;
        }
        let last = projection.len() - 1;
        let target = match current_line(projection, state) {
            Some(current) => {
                if delta >= 0 {
                    current.saturating_add(delta as usize).min(last)
                } else {
                    current.saturating_sub(delta.unsigned_abs())
                }
            }
            None => 0,
        };
        self.select_line(target, projection, state, true);
    }

    fn move_horizontal(
        &mut self,
        right: bool,
        count: usize,
        projection: &ViewProjection,
        state: &mut MotionState,
    ) {
        if projection.is_empty() {
            return;
        }
        let Some(current) = current_line(projection, state) else {
            if !matches!(projection.layout, ProjectionLayout::Linear) {
                self.select_line(0, projection, state, true);
            }
            return;
        };

        match &projection.layout {
            ProjectionLayout::Board { .. } => {
                let preferred = self.preferred_board_row.unwrap_or_else(|| {
                    projection
                        .board_column_for_line(current)
                        .map_or(0, |(_, row)| row)
                });
                self.preferred_board_row = Some(preferred);
                let step = clamp_isize(count);
                let delta = if right { step } else { -step };
                if let Some(target) = projection.board_horizontal_target(current, preferred, delta)
                {
                    self.select_line(target, projection, state, false);
                }
            }
            ProjectionLayout::Outline { .. } => {
                let mut line = current;
                for _ in 0..count {
                    let next = if right {
                        projection.outline_first_child(line)
                    } else {
                        projection.outline_parent(line)
                    };
                    match next {
                        Some(target) => line = target,
                        None => break,
                    }
                }
                self.select_line(line, projection, state, true);
            }
            ProjectionLayout::Linear => {}
        }
    }

    fn select_line(
        &mut self,
        target: usize,
        projection: &ViewProjection,
        state: &mut MotionState,
        reset_board_row: bool,
    ) {
        let Some(target_id) = projection.id_at(target) else {
            return;
        };
        if state.selected_id.as_deref() != Some(target_id) {
            state.selected_id = Some(target_id.to_owned());
            state.reveal_selection = true;
        }
        if reset_board_row {
            self.preferred_board_row = projection.board_column_for_line(target).map(|(_, row)| row);
        }
    }

    fn repeat_search(
        &mut self,
        reverse: bool,
        count: usize,
        projection: &ViewProjection,
        state: &mut MotionState,
    ) {
        let Some(search) = state.search.clone() else {
            return;
        };
        let direction = if reverse {
            opposite_direction(search.direction)
        } else {
            search.direction
        };
        for _ in 0..count {
            if !self.search_step(&search.pattern, direction, projection, state) {
                state.message = Some("No matching title".to_owned());
                return;
            }
        }
    }

    fn search_step(
        &mut self,
        pattern: &str,
        direction: SearchDirection,
        projection: &ViewProjection,
        state: &mut MotionState,
    ) -> bool {
        if pattern.is_empty() || projection.is_empty() {
            return false;
        }
        let case_sensitive = pattern.chars().any(char::is_uppercase);
        let lowered_pattern = (!case_sensitive).then(|| pattern.to_lowercase());
        let matches_line = |line: usize| -> bool {
            let title = &projection.search_lines[line];
            if case_sensitive {
                title.contains(pattern)
            } else {
                title
                    .to_lowercase()
                    .contains(lowered_pattern.as_deref().unwrap_or_default())
            }
        };

        let len = projection.len();
        let found = match (current_line(projection, state), direction) {
            (Some(current), SearchDirection::Forward) => ((current + 1)..len)
                .chain(0..=current)
                .find(|&line| matches_line(line)),
            (Some(current), SearchDirection::Backward) => (0..current)
                .rev()
                .chain((current..len).rev())
                .find(|&line| matches_line(line)),
            (None, SearchDirection::Forward) => (0..len).find(|&line| matches_line(line)),
            (None, SearchDirection::Backward) => (0..len).rev().find(|&line| matches_line(line)),
        };

        let Some(target) = found else {
            return false;
        };
        if let Some(id) = projection.id_at(target) {
            state.selected_id = Some(id.to_owned());
            state.reveal_selection = true;
            self.preferred_board_row = projection.board_column_for_line(target).map(|(_, row)| row);
        }
        true
    }

    fn push_count_digit(&mut self, digit: usize, state: &mut MotionState) {
        let next = self
            .count
            .unwrap_or(0)
            .saturating_mul(10)
            .saturating_add(digit)
            .min(MAX_COUNT);
        self.count = Some(next);
        self.sync_pending_keys(state);
    }

    fn take_count(&mut self, state: &mut MotionState) -> Option<usize> {
        let count = self.count.take();
        self.pending = None;
        state.pending_keys.clear();
        count
    }

    fn clear_pending(&mut self, state: &mut MotionState) {
        self.count = None;
        self.pending = None;
        state.pending_keys.clear();
    }

    fn sync_pending_keys(&self, state: &mut MotionState) {
        state.pending_keys.clear();
        if let Some(count) = self.count {
            state.pending_keys.push_str(&count.to_string());
        }
        if let Some(prefix) = self.pending {
            state.pending_keys.push_str(match prefix {
                PendingPrefix::G => "g",
                PendingPrefix::Space => "<Space>",
            });
        }
    }
}

fn current_line(projection: &ViewProjection, state: &MotionState) -> Option<usize> {
    state
        .selected_id
        .as_deref()
        .and_then(|id| projection.line_of(id))
}

fn board_row_for_selection(projection: &ViewProjection, state: &MotionState) -> Option<usize> {
    current_line(projection, state)
        .and_then(|line| projection.board_column_for_line(line))
        .map(|(_, row)| row)
}

fn parse_digit(raw: &str) -> Option<usize> {
    let mut chars = raw.chars();
    let ch = chars.next()?;
    if chars.next().is_some() {
        return None;
    }
    ch.to_digit(10).map(|d| d as usize)
}

fn clamp_isize(value: usize) -> isize {
    value.min(isize::MAX as usize) as isize
}

fn opposite_direction(direction: SearchDirection) -> SearchDirection {
    match direction {
        SearchDirection::Forward => SearchDirection::Backward,
        SearchDirection::Backward => SearchDirection::Forward,
    }
}

fn char_class(ch: char) -> CharClass {
    if ch.is_whitespace() {
        CharClass::Whitespace
    } else if ch.is_alphanumeric() || ch == '_' {
        CharClass::Word
    } else {
        CharClass::Punct
    }
}

fn next_word_start(chars: &[char], pos: usize) -> usize {
    let Some(last) = chars.len().checked_sub(1) else {
        return 0;
    };
    if pos >= last {
        return last;
    }
    let mut idx = pos;
    let initial = char_class(chars[idx]);
    if initial != CharClass::Whitespace {
        while idx < chars.len() && char_class(chars[idx]) == initial {
            idx += 1;
        }
    }
    while idx < chars.len() && char_class(chars[idx]) == CharClass::Whitespace {
        idx += 1;
    }
    idx.min(last)
}

fn prev_word_start(chars: &[char], pos: usize) -> usize {
    if chars.is_empty() || pos == 0 {
        return 0;
    }
    let mut idx = pos.min(chars.len() - 1);
    if idx == 0 {
        return 0;
    }
    idx -= 1;
    while idx > 0 && char_class(chars[idx]) == CharClass::Whitespace {
        idx -= 1;
    }
    let class = char_class(chars[idx]);
    while idx > 0 && char_class(chars[idx - 1]) == class {
        idx -= 1;
    }
    idx
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::vim::projection::ColSpan;

    fn make_projection(items: &[(&str, &str)], layout: ProjectionLayout) -> ViewProjection {
        let mut line_to_id = Vec::with_capacity(items.len());
        let mut id_to_line = HashMap::with_capacity(items.len());
        let mut search_lines = Vec::with_capacity(items.len());
        for (line, (id, title)) in items.iter().enumerate() {
            line_to_id.push((*id).to_owned());
            id_to_line.insert((*id).to_owned(), line);
            search_lines.push((*title).to_owned());
        }
        ViewProjection {
            layout,
            line_to_id,
            id_to_line,
            search_lines,
        }
    }

    fn linear_projection(count: usize) -> ViewProjection {
        let items: Vec<(String, String)> = (0..count)
            .map(|idx| (format!("item-{idx}"), format!("Task {idx}")))
            .collect();
        let refs: Vec<(&str, &str)> = items
            .iter()
            .map(|(id, title)| (id.as_str(), title.as_str()))
            .collect();
        make_projection(&refs, ProjectionLayout::Linear)
    }

    fn press(
        engine: &mut BuiltinEngine,
        projection: &ViewProjection,
        state: &mut MotionState,
        key: &str,
    ) -> EngineOutcome {
        engine.handle_key(
            &VimKey::new(key),
            projection,
            state,
            ViewportMetrics {
                visible_rows: 10,
                top_row: 2,
            },
            5,
        )
    }

    #[test]
    fn counts_and_vertical_jumps_navigate_and_clamp() {
        let projection = linear_projection(12);
        let mut state = MotionState::default();
        let mut engine = BuiltinEngine::new();
        engine.sync_view(&projection, &mut state, ViewportMetrics::default());
        assert_eq!(state.selected_id.as_deref(), Some("item-0"));

        press(&mut engine, &projection, &mut state, "k");
        assert_eq!(state.selected_id.as_deref(), Some("item-0"));
        assert!(!state.reveal_selection);

        press(&mut engine, &projection, &mut state, "5");
        assert_eq!(state.pending_keys, "5");
        press(&mut engine, &projection, &mut state, "j");
        assert_eq!(state.selected_id.as_deref(), Some("item-5"));
        assert!(state.pending_keys.is_empty());
        assert!(state.reveal_selection);

        press(&mut engine, &projection, &mut state, "2");
        press(&mut engine, &projection, &mut state, "G");
        assert_eq!(state.selected_id.as_deref(), Some("item-1"));

        press(&mut engine, &projection, &mut state, "G");
        assert_eq!(state.selected_id.as_deref(), Some("item-11"));

        press(&mut engine, &projection, &mut state, "g");
        assert_eq!(state.pending_keys, "g");
        press(&mut engine, &projection, &mut state, "g");
        assert_eq!(state.selected_id.as_deref(), Some("item-0"));

        press(&mut engine, &projection, &mut state, "<C-d>");
        assert_eq!(state.selected_id.as_deref(), Some("item-5"));
        press(&mut engine, &projection, &mut state, "<C-u>");
        assert_eq!(state.selected_id.as_deref(), Some("item-0"));

        press(&mut engine, &projection, &mut state, "H");
        assert_eq!(state.selected_id.as_deref(), Some("item-2"));
        press(&mut engine, &projection, &mut state, "M");
        assert_eq!(state.selected_id.as_deref(), Some("item-7"));
        press(&mut engine, &projection, &mut state, "L");
        assert_eq!(state.selected_id.as_deref(), Some("item-11"));
    }

    #[test]
    fn board_and_outline_horizontal_navigation() {
        let board = make_projection(
            &[
                ("todo-1", "First todo"),
                ("todo-2", "Second todo"),
                ("active-1", "Doing one"),
                ("done-1", "Finished one"),
            ],
            ProjectionLayout::Board {
                columns: [
                    ColSpan { start: 0, len: 2 },
                    ColSpan { start: 2, len: 1 },
                    ColSpan { start: 3, len: 0 },
                    ColSpan { start: 3, len: 1 },
                ],
            },
        );
        let mut state = MotionState {
            selected_id: Some("todo-1".to_owned()),
            ..Default::default()
        };
        let mut engine = BuiltinEngine::from_snapshot(&state, &board);

        press(&mut engine, &board, &mut state, "j");
        assert_eq!(state.selected_id.as_deref(), Some("todo-2"));
        press(&mut engine, &board, &mut state, "l");
        assert_eq!(state.selected_id.as_deref(), Some("active-1"));
        press(&mut engine, &board, &mut state, "l");
        assert_eq!(state.selected_id.as_deref(), Some("done-1"));
        press(&mut engine, &board, &mut state, "2");
        press(&mut engine, &board, &mut state, "h");
        assert_eq!(state.selected_id.as_deref(), Some("todo-2"));

        let outline = make_projection(
            &[("epic", "Epic"), ("task", "Task"), ("sub", "Subtask")],
            ProjectionLayout::Outline {
                levels: vec![1, 2, 3],
            },
        );
        let mut outline_state = MotionState {
            selected_id: Some("epic".to_owned()),
            ..Default::default()
        };
        let mut outline_engine = BuiltinEngine::new();
        press(&mut outline_engine, &outline, &mut outline_state, "2");
        press(&mut outline_engine, &outline, &mut outline_state, "l");
        assert_eq!(outline_state.selected_id.as_deref(), Some("sub"));
        press(&mut outline_engine, &outline, &mut outline_state, "2");
        press(&mut outline_engine, &outline, &mut outline_state, "h");
        assert_eq!(outline_state.selected_id.as_deref(), Some("epic"));
    }

    #[test]
    fn visual_mode_tracks_anchor_and_swaps_endpoints() {
        let projection = linear_projection(5);
        let mut state = MotionState {
            selected_id: Some("item-1".to_owned()),
            ..Default::default()
        };
        let mut engine = BuiltinEngine::new();

        press(&mut engine, &projection, &mut state, "v");
        assert_eq!(state.mode, Mode::Visual);
        assert_eq!(state.visual_anchor_id.as_deref(), Some("item-1"));

        press(&mut engine, &projection, &mut state, "2");
        press(&mut engine, &projection, &mut state, "j");
        assert_eq!(state.selected_id.as_deref(), Some("item-3"));
        assert_eq!(state.visual_anchor_id.as_deref(), Some("item-1"));

        state.reveal_selection = false;
        press(&mut engine, &projection, &mut state, "o");
        assert_eq!(state.selected_id.as_deref(), Some("item-1"));
        assert_eq!(state.visual_anchor_id.as_deref(), Some("item-3"));
        assert!(state.reveal_selection);

        press(&mut engine, &projection, &mut state, "v");
        assert_eq!(state.mode, Mode::Normal);
        assert_eq!(state.visual_anchor_id, None);
    }

    #[test]
    fn smartcase_search_wraps_and_repeats_with_n_and_shift_n() {
        let projection = make_projection(
            &[
                ("a", "alpha lower"),
                ("b", "Beta mixed"),
                ("c", "Alpha capitalized"),
                ("d", "gamma"),
            ],
            ProjectionLayout::Linear,
        );
        let mut state = MotionState {
            selected_id: Some("a".to_owned()),
            ..Default::default()
        };
        let mut engine = BuiltinEngine::new();

        let prompt = press(&mut engine, &projection, &mut state, "/");
        assert_eq!(state.mode, Mode::Search(SearchDirection::Forward));
        assert!(prompt.focus_input);

        engine.submit_search("alpha", SearchDirection::Forward, &projection, &mut state);
        assert_eq!(state.mode, Mode::Normal);
        assert_eq!(state.selected_id.as_deref(), Some("c"));
        assert!(state.reveal_selection);

        press(&mut engine, &projection, &mut state, "n");
        assert_eq!(state.selected_id.as_deref(), Some("a"));

        press(&mut engine, &projection, &mut state, "N");
        assert_eq!(state.selected_id.as_deref(), Some("c"));

        engine.submit_search("Alpha", SearchDirection::Forward, &projection, &mut state);
        assert_eq!(state.selected_id.as_deref(), Some("c"));
        press(&mut engine, &projection, &mut state, "n");
        assert_eq!(state.selected_id.as_deref(), Some("c"));

        engine.submit_search(
            "missing",
            SearchDirection::Backward,
            &projection,
            &mut state,
        );
        assert_eq!(state.message.as_deref(), Some("No matching title"));
    }

    #[test]
    fn leader_digits_and_gt_switch_views() {
        let projection = linear_projection(3);
        let mut state = MotionState::default();
        let mut engine = BuiltinEngine::new();

        press(&mut engine, &projection, &mut state, "<Space>");
        assert_eq!(state.pending_keys, "<Space>");
        let out = press(&mut engine, &projection, &mut state, "5");
        assert_eq!(out.commands, vec![UiCommand::SelectView(4)]);
        assert!(state.pending_keys.is_empty());

        press(&mut engine, &projection, &mut state, "<Space>");
        let out_of_bounds = press(&mut engine, &projection, &mut state, "9");
        assert!(out_of_bounds.commands.is_empty());

        press(&mut engine, &projection, &mut state, "g");
        let next = press(&mut engine, &projection, &mut state, "t");
        assert_eq!(next.commands, vec![UiCommand::CycleView(1)]);

        press(&mut engine, &projection, &mut state, "3");
        press(&mut engine, &projection, &mut state, "g");
        let direct = press(&mut engine, &projection, &mut state, "t");
        assert_eq!(direct.commands, vec![UiCommand::SelectView(2)]);

        press(&mut engine, &projection, &mut state, "2");
        press(&mut engine, &projection, &mut state, "g");
        let prev = press(&mut engine, &projection, &mut state, "T");
        assert_eq!(prev.commands, vec![UiCommand::CycleView(-2)]);
    }

    #[test]
    fn draft_normal_supports_motions_edits_and_escape_lifecycle() {
        let projection = linear_projection(2);
        let mut state = MotionState {
            selected_id: Some("item-0".to_owned()),
            ..Default::default()
        };
        let mut engine = BuiltinEngine::new();

        let enter = press(&mut engine, &projection, &mut state, "i");
        assert_eq!(state.mode, Mode::Insert);
        assert!(enter.focus_input);

        engine.sync_draft_from_ui("alpha beta", 10, &mut state);
        let to_draft = press(&mut engine, &projection, &mut state, "<Esc>");
        assert_eq!(state.mode, Mode::DraftNormal);
        assert!(to_draft.surrender_focus);
        assert_eq!(state.draft_cursor, 9);

        press(&mut engine, &projection, &mut state, "0");
        assert_eq!(state.draft_cursor, 0);

        press(&mut engine, &projection, &mut state, "w");
        assert_eq!(state.draft_cursor, 6);

        press(&mut engine, &projection, &mut state, "x");
        assert_eq!(state.input, "alpha eta");
        assert_eq!(state.draft_cursor, 6);

        press(&mut engine, &projection, &mut state, "b");
        assert_eq!(state.draft_cursor, 0);

        press(&mut engine, &projection, &mut state, "$");
        assert_eq!(state.draft_cursor, 8);

        let append = press(&mut engine, &projection, &mut state, "a");
        assert_eq!(state.mode, Mode::Insert);
        assert!(append.focus_input);
        assert_eq!(state.draft_cursor, 9);

        press(&mut engine, &projection, &mut state, "<Esc>");
        let to_normal = press(&mut engine, &projection, &mut state, "<Esc>");
        assert_eq!(state.mode, Mode::Normal);
        assert!(to_normal.surrender_focus);
        assert!(state.input.is_empty());
        assert_eq!(state.draft_cursor, 0);
    }
}
