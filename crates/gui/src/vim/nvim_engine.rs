use std::ffi::OsStr;
use std::time::Duration;

use super::msgpack::Value;
use super::nvim_rpc::NvimRpc;
use super::projection::{ProjectionLayout, ViewProjection, sanitize_line};
use super::types::{
    EngineError, EngineOutcome, Mode, MotionState, ScrollAlign, SearchDirection, SearchState,
    UiCommand, ViewportMetrics, VimKey,
};

const RPC_TIMEOUT: Duration = Duration::from_secs(2);
const UI_COLUMNS: usize = 120;
const DEFAULT_UI_ROWS: usize = 24;
const MIN_UI_ROWS: usize = 4;
const MAX_UI_ROWS: usize = 200;
const BRIDGE_LUA: &str = include_str!("nvim_bridge.lua");

pub struct NeovimEngine {
    rpc: NvimRpc,
    attached_rows: usize,
    synced_viewport: Option<(usize, usize)>,
    in_draft: bool,
    pending_showcmd: String,
}

struct LuaState {
    mode: String,
    buf: String,
    row: usize,
    col: usize,
    vrow: usize,
    vcol: usize,
    line: String,
    action: String,
    action_arg: i64,
    scroll_align: ScrollAlign,
    yank_text: String,
    yank_reg: String,
    recording: Option<char>,
    highlight_word: String,
    marks: Vec<(char, usize)>,
}

impl NeovimEngine {
    pub fn spawn(program: Option<&OsStr>) -> Result<Self, EngineError> {
        let mut rpc = NvimRpc::spawn(program)?;
        rpc.call(
            "nvim_exec_lua",
            vec![Value::from(BRIDGE_LUA), Value::Array(Vec::new())],
            RPC_TIMEOUT,
        )?;
        let ui_opts = Value::Map(vec![
            (Value::from("ext_linegrid"), Value::from(true)),
            (Value::from("ext_cmdline"), Value::from(true)),
            (Value::from("ext_messages"), Value::from(true)),
        ]);
        rpc.call(
            "nvim_ui_attach",
            vec![
                Value::from(UI_COLUMNS),
                Value::from(DEFAULT_UI_ROWS),
                ui_opts,
            ],
            RPC_TIMEOUT,
        )?;
        let _ = rpc.take_notifications();
        Ok(Self {
            rpc,
            attached_rows: DEFAULT_UI_ROWS,
            synced_viewport: None,
            in_draft: false,
            pending_showcmd: String::new(),
        })
    }

    pub fn sync_view(
        &mut self,
        projection: &ViewProjection,
        state: &mut MotionState,
        viewport: ViewportMetrics,
    ) -> Result<(), EngineError> {
        self.clear_blocking_if_needed()?;
        self.sync_viewport(viewport)?;

        let target_line = if projection.is_empty() {
            state.selected_id = None;
            1
        } else if let Some(idx) = state
            .selected_id
            .as_deref()
            .and_then(|id| projection.line_of(id))
        {
            idx + 1
        } else {
            state.selected_id = projection.id_at(0).map(str::to_owned);
            1
        };

        let (layout_kind, meta) = encode_layout_meta(&projection.layout);
        let lines = Value::Array(
            projection
                .search_lines
                .iter()
                .map(|line| Value::from(sanitize_line(line)))
                .collect(),
        );
        let section_starts = Value::Array(
            projection
                .section_starts
                .iter()
                .map(|&idx| Value::from(idx + 1))
                .collect(),
        );

        self.exec_lua(
            "return _G._exp.sync_view(...)",
            vec![
                lines,
                Value::from(layout_kind),
                meta,
                Value::from(target_line),
                section_starts,
            ],
        )?;

        self.in_draft = false;
        self.pending_showcmd.clear();
        state.pending_keys.clear();
        state.visual_anchor_id = None;
        state.draft_visual = None;
        state.scroll_align = ScrollAlign::Auto;
        state.marks.clear();
        if !matches!(state.mode, Mode::Search(_) | Mode::Command) {
            state.mode = Mode::Normal;
        }
        let _ = self.rpc.take_notifications();
        Ok(())
    }

    pub fn jump_to_line(
        &mut self,
        line_1based: usize,
        projection: &ViewProjection,
        state: &mut MotionState,
    ) -> Result<(), EngineError> {
        self.clear_blocking_if_needed()?;
        let result = self.exec_lua(
            "return _G._exp.jump_to_line(...)",
            vec![Value::from(line_1based)],
        )?;
        let _ = self.rpc.take_notifications();

        self.in_draft = false;
        self.pending_showcmd.clear();
        state.mode = Mode::Normal;
        state.visual_anchor_id = None;
        state.draft_visual = None;
        state.pending_keys.clear();

        if projection.is_empty() {
            state.selected_id = None;
        } else {
            let row = result
                .as_usize()
                .unwrap_or(line_1based)
                .clamp(1, projection.len());
            state.selected_id = projection.id_at(row - 1).map(str::to_owned);
            state.reveal_selection = true;
            state.scroll_align = ScrollAlign::Center;
        }
        Ok(())
    }

    pub fn clear_search_highlight(&mut self, state: &mut MotionState) -> Result<(), EngineError> {
        self.clear_blocking_if_needed()?;
        self.exec_lua("return _G._exp.clear_highlight()", Vec::new())?;
        let _ = self.rpc.take_notifications();
        state.highlight_word = None;
        Ok(())
    }

    pub fn sync_pointer_selection(
        &mut self,
        projection: &ViewProjection,
        state: &mut MotionState,
    ) -> Result<(), EngineError> {
        if self.in_draft || !state.pending_keys.is_empty() {
            return Ok(());
        }
        let Some(line) = state
            .selected_id
            .as_deref()
            .and_then(|id| projection.line_of(id))
        else {
            return Ok(());
        };
        self.exec_lua("return _G._exp.set_line(...)", vec![Value::from(line + 1)])?;
        let _ = self.rpc.take_notifications();
        Ok(())
    }

    pub fn handle_key(
        &mut self,
        key: &VimKey,
        projection: &ViewProjection,
        state: &mut MotionState,
        viewport: ViewportMetrics,
        view_count: usize,
    ) -> Result<EngineOutcome, EngineError> {
        state.reveal_selection = false;
        state.scroll_align = ScrollAlign::Auto;
        if state.mode.accepts_text_input() {
            return Ok(EngineOutcome::default());
        }

        if let Some(outcome) = self.intercept_host_key(key, projection, state)? {
            return Ok(outcome);
        }

        if !self.in_draft && state.pending_keys.is_empty() {
            self.sync_viewport(viewport)?;
        }

        // Wait for nvim_input before querying mode so Neovim has processed the key
        // and never deadlocks if the key leaves Neovim in a blocking wait state.
        let escaped = escape_key_for_nvim_input(key.as_str());
        self.rpc
            .call("nvim_input", vec![Value::from(escaped)], RPC_TIMEOUT)?;
        let mode_val = self.rpc.call("nvim_get_mode", Vec::new(), RPC_TIMEOUT)?;
        self.drain_redraw_notifications();

        let blocking = mode_val
            .map_get("blocking")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if blocking {
            self.update_pending_keys(key, state);
            return Ok(EngineOutcome::default());
        }

        let snapshot = self.read_lua_state()?;
        self.drain_redraw_notifications();

        if snapshot.mode.starts_with("no") {
            self.update_pending_keys(key, state);
        } else {
            state.pending_keys.clear();
            self.pending_showcmd.clear();
        }

        if self.in_draft || snapshot.buf == "text" {
            return Ok(self.apply_draft_snapshot(snapshot, state));
        }

        Ok(self.apply_nav_snapshot(snapshot, projection, state, view_count))
    }

    #[cfg(test)]
    pub fn submit_search(
        &mut self,
        pattern: &str,
        direction: SearchDirection,
        projection: &ViewProjection,
        state: &mut MotionState,
    ) -> Result<(), EngineError> {
        state.mode = Mode::Normal;
        state.visual_anchor_id = None;
        state.pending_keys.clear();
        state.reveal_selection = false;

        if pattern.is_empty() {
            state.message = None;
            return Ok(());
        }

        state.search = Some(SearchState {
            pattern: pattern.to_owned(),
            direction,
        });

        if projection.is_empty() {
            state.message = Some(format!("Pattern not found: {pattern}"));
            return Ok(());
        }

        self.clear_blocking_if_needed()?;
        let backward = matches!(direction, SearchDirection::Backward);
        let result = self.exec_lua(
            "return _G._exp.search(...)",
            vec![Value::from(pattern), Value::from(backward)],
        )?;
        let _ = self.rpc.take_notifications();

        let err = result
            .map_get("err")
            .and_then(Value::as_str)
            .unwrap_or_default();
        if !err.is_empty() {
            state.message = Some(err.to_owned());
            return Ok(());
        }

        let found = result
            .map_get("found")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if found {
            let row = result.map_get("row").and_then(Value::as_usize).unwrap_or(1);
            let next_selected = row
                .checked_sub(1)
                .and_then(|idx| projection.id_at(idx))
                .map(str::to_owned);
            if next_selected != state.selected_id {
                state.selected_id = next_selected;
                state.reveal_selection = true;
            }
            state.message = None;
        } else {
            state.message = Some(format!("Pattern not found: {pattern}"));
        }

        Ok(())
    }

    pub fn set_search_pattern(
        &mut self,
        vim_pattern: &str,
        raw_pattern: &str,
        direction: SearchDirection,
        state: &mut MotionState,
    ) -> Result<(), EngineError> {
        self.ensure_normal_mode()?;
        let backward = direction == SearchDirection::Backward;
        self.exec_lua(
            "return _G._exp.set_search_pattern(...)",
            vec![Value::from(vim_pattern), Value::from(backward)],
        )?;
        state.search = Some(SearchState {
            pattern: raw_pattern.to_owned(),
            direction,
        });
        let _ = self.rpc.take_notifications();
        Ok(())
    }

    pub fn discard_pending(&mut self, state: &mut MotionState) -> Result<(), EngineError> {
        self.ensure_normal_mode()?;
        self.rpc
            .call("nvim_input", vec![Value::from("<Esc>")], RPC_TIMEOUT)?;
        let _ = self.rpc.call("nvim_get_mode", Vec::new(), RPC_TIMEOUT)?;
        self.drain_redraw_notifications();
        self.pending_showcmd.clear();
        state.pending_keys.clear();
        Ok(())
    }

    pub fn enter_insert(&mut self, state: &mut MotionState) -> Result<(), EngineError> {
        self.clear_blocking_if_needed()?;
        let clean = sanitize_line(&state.input);
        let clamped_char = state.draft_cursor.min(clean.chars().count());
        let byte_col = char_offset_to_byte_offset(&clean, clamped_char);

        self.exec_lua(
            "return _G._exp.enter_draft(...)",
            vec![Value::from(clean.as_str()), Value::from(byte_col)],
        )?;

        self.in_draft = true;
        self.pending_showcmd.clear();
        state.mode = Mode::Insert;
        state.input = clean;
        state.draft_cursor = clamped_char;
        state.draft_visual = None;
        state.visual_anchor_id = None;
        state.pending_keys.clear();
        state.message = None;
        let _ = self.rpc.take_notifications();
        Ok(())
    }

    pub fn sync_draft_from_ui(
        &mut self,
        text: &str,
        cursor_char: usize,
        state: &mut MotionState,
    ) -> Result<(), EngineError> {
        let clean = sanitize_line(text);
        let clamped_char = cursor_char.min(clean.chars().count());
        let byte_col = char_offset_to_byte_offset(&clean, clamped_char);

        state.input = clean.clone();
        state.draft_cursor = clamped_char;

        if self.in_draft {
            self.exec_lua(
                "return _G._exp.sync_draft(...)",
                vec![Value::from(clean.as_str()), Value::from(byte_col)],
            )?;
        } else {
            self.clear_blocking_if_needed()?;
            self.exec_lua(
                "return _G._exp.enter_draft(...)",
                vec![Value::from(clean.as_str()), Value::from(byte_col)],
            )?;
            self.in_draft = true;
        }
        let _ = self.rpc.take_notifications();
        Ok(())
    }

    pub fn exit_insert_to_draft_normal(
        &mut self,
        state: &mut MotionState,
    ) -> Result<(), EngineError> {
        self.ensure_normal_mode()?;
        let clean = sanitize_line(&state.input);
        let clamped_char = state.draft_cursor.min(clean.chars().count());
        let byte_col = char_offset_to_byte_offset(&clean, clamped_char);

        let value = self.exec_lua(
            "return _G._exp.exit_insert_draft(...)",
            vec![Value::from(clean.as_str()), Value::from(byte_col)],
        )?;
        let snapshot = parse_lua_state(&value)?;

        self.in_draft = true;
        self.pending_showcmd.clear();
        state.mode = Mode::DraftNormal;
        state.draft_visual = None;
        state.pending_keys.clear();
        state.input = snapshot.line;
        state.draft_cursor =
            byte_offset_to_char_offset(&state.input, snapshot.col.saturating_sub(1));
        let _ = self.rpc.take_notifications();
        Ok(())
    }

    pub fn cancel_to_normal(
        &mut self,
        projection: &ViewProjection,
        state: &mut MotionState,
    ) -> Result<(), EngineError> {
        self.ensure_normal_mode()?;
        let nav_line = state
            .selected_id
            .as_deref()
            .and_then(|id| projection.line_of(id))
            .map_or(1, |idx| idx + 1);

        self.exec_lua(
            "return _G._exp.exit_draft(...)",
            vec![Value::from(nav_line)],
        )?;

        self.in_draft = false;
        self.pending_showcmd.clear();
        state.mode = Mode::Normal;
        state.visual_anchor_id = None;
        state.draft_visual = None;
        state.pending_keys.clear();
        state.input.clear();
        state.draft_cursor = 0;
        state.message = None;
        let _ = self.rpc.take_notifications();
        Ok(())
    }

    fn intercept_host_key(
        &mut self,
        key: &VimKey,
        projection: &ViewProjection,
        state: &mut MotionState,
    ) -> Result<Option<EngineOutcome>, EngineError> {
        if !state.pending_keys.is_empty() {
            return Ok(None);
        }

        if !self.in_draft {
            match (state.mode, key.as_str()) {
                (Mode::Normal | Mode::Visual, ":") => {
                    state.mode = Mode::Command;
                    state.input.clear();
                    state.message = None;
                    return Ok(Some(EngineOutcome {
                        focus_input: true,
                        ..EngineOutcome::default()
                    }));
                }
                (Mode::Normal | Mode::Visual, "/") => {
                    state.mode = Mode::Search(SearchDirection::Forward);
                    state.input.clear();
                    state.message = None;
                    return Ok(Some(EngineOutcome {
                        focus_input: true,
                        ..EngineOutcome::default()
                    }));
                }
                (Mode::Normal | Mode::Visual, "?") => {
                    state.mode = Mode::Search(SearchDirection::Backward);
                    state.input.clear();
                    state.message = None;
                    return Ok(Some(EngineOutcome {
                        focus_input: true,
                        ..EngineOutcome::default()
                    }));
                }
                (Mode::Normal, "i") => {
                    self.enter_insert(state)?;
                    return Ok(Some(EngineOutcome {
                        focus_input: true,
                        ..EngineOutcome::default()
                    }));
                }
                _ => return Ok(None),
            }
        }

        if state.mode == Mode::DraftNormal {
            match key.as_str() {
                "<Esc>" if state.draft_visual.is_none() => {
                    self.cancel_to_normal(projection, state)?;
                    return Ok(Some(EngineOutcome {
                        surrender_focus: true,
                        ..EngineOutcome::default()
                    }));
                }
                ":" | "/" | "?" => return Ok(Some(EngineOutcome::default())),
                _ => {}
            }
        }

        Ok(None)
    }

    fn apply_draft_snapshot(
        &mut self,
        snapshot: LuaState,
        state: &mut MotionState,
    ) -> EngineOutcome {
        self.in_draft = true;
        state.input = snapshot.line;
        state.draft_cursor =
            byte_offset_to_char_offset(&state.input, snapshot.col.saturating_sub(1));
        state.recording_register = snapshot.recording;
        if !snapshot.yank_reg.is_empty() {
            state.last_yank = Some(snapshot.yank_reg);
        }

        let char_count = state.input.chars().count();
        state.draft_visual = match snapshot.mode.as_str() {
            "V" => (char_count > 0).then_some((0, char_count - 1)),
            "v" | "\x16" => {
                if char_count == 0 {
                    None
                } else {
                    let max_idx = char_count - 1;
                    let a =
                        byte_offset_to_char_offset(&state.input, snapshot.col.saturating_sub(1))
                            .min(max_idx);
                    let b =
                        byte_offset_to_char_offset(&state.input, snapshot.vcol.saturating_sub(1))
                            .min(max_idx);
                    Some((a.min(b), a.max(b)))
                }
            }
            _ => None,
        };

        if snapshot.mode.starts_with('i') || snapshot.mode.starts_with('R') {
            state.mode = Mode::Insert;
            EngineOutcome {
                focus_input: true,
                ..EngineOutcome::default()
            }
        } else {
            state.mode = Mode::DraftNormal;
            EngineOutcome::default()
        }
    }

    fn apply_nav_snapshot(
        &mut self,
        snapshot: LuaState,
        projection: &ViewProjection,
        state: &mut MotionState,
        view_count: usize,
    ) -> EngineOutcome {
        self.in_draft = false;
        state.draft_visual = None;
        state.mode = match snapshot.mode.as_str() {
            "v" | "V" | "\x16" => Mode::Visual,
            _ => Mode::Normal,
        };

        let next_selected = snapshot
            .row
            .checked_sub(1)
            .and_then(|idx| projection.id_at(idx))
            .map(str::to_owned);
        if next_selected != state.selected_id {
            state.selected_id = next_selected;
            state.reveal_selection = true;
        }

        state.scroll_align = snapshot.scroll_align;
        if snapshot.scroll_align != ScrollAlign::Auto {
            state.reveal_selection = true;
        }

        state.recording_register = snapshot.recording;
        state.marks = snapshot
            .marks
            .into_iter()
            .filter_map(|(letter, mark_row)| {
                mark_row
                    .checked_sub(1)
                    .and_then(|idx| projection.id_at(idx))
                    .map(|id| (letter, id.to_owned()))
            })
            .collect();
        if !snapshot.yank_reg.is_empty() {
            state.last_yank = Some(snapshot.yank_reg);
        }
        state.highlight_word =
            (!snapshot.highlight_word.is_empty()).then_some(snapshot.highlight_word);

        state.visual_anchor_id = if state.mode == Mode::Visual {
            snapshot
                .vrow
                .checked_sub(1)
                .and_then(|idx| projection.id_at(idx))
                .map(str::to_owned)
        } else {
            None
        };

        let mut outcome = EngineOutcome::default();
        match snapshot.action.as_str() {
            "select_view" => {
                if let Ok(idx) = usize::try_from(snapshot.action_arg)
                    && idx < view_count
                {
                    outcome.commands.push(UiCommand::SelectView(idx));
                }
            }
            "cycle_view" => {
                if let Ok(delta) = isize::try_from(snapshot.action_arg)
                    && delta != 0
                {
                    outcome.commands.push(UiCommand::CycleView(delta));
                }
            }
            "yank_lines" => {
                let count = usize::try_from(snapshot.action_arg).unwrap_or(1).max(1);
                let label = if count == 1 {
                    "Yanked title".to_owned()
                } else {
                    format!("Yanked {count} titles")
                };
                outcome.commands.push(UiCommand::YankText {
                    text: snapshot.yank_text,
                    label,
                });
            }
            "yank_id" => {
                if let Some(id) = state.selected_id.as_ref() {
                    outcome.commands.push(UiCommand::YankText {
                        text: id.clone(),
                        label: format!("Yanked ID {id}"),
                    });
                }
            }
            "toggle_rnu" => {
                outcome.commands.push(UiCommand::ToggleRelativeNumbers);
            }
            "toggle_help" => {
                outcome.commands.push(UiCommand::ToggleHelp);
            }
            _ => {}
        }
        outcome
    }

    fn sync_viewport(&mut self, viewport: ViewportMetrics) -> Result<(), EngineError> {
        let rows = viewport.visible_rows.clamp(MIN_UI_ROWS, MAX_UI_ROWS);
        if rows != self.attached_rows {
            self.rpc.call(
                "nvim_ui_try_resize",
                vec![Value::from(UI_COLUMNS), Value::from(rows)],
                RPC_TIMEOUT,
            )?;
            self.attached_rows = rows;
        }
        let top_line = viewport.top_row.saturating_add(1);
        if self.synced_viewport != Some((top_line, rows)) {
            self.exec_lua(
                "return _G._exp.set_viewport(...)",
                vec![Value::from(top_line), Value::from(rows)],
            )?;
            self.synced_viewport = Some((top_line, rows));
        }
        Ok(())
    }

    fn ensure_normal_mode(&mut self) -> Result<(), EngineError> {
        let mut mode_val = self.rpc.call("nvim_get_mode", Vec::new(), RPC_TIMEOUT)?;
        if mode_val
            .map_get("blocking")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            self.rpc
                .call("nvim_input", vec![Value::from("<C-c>")], RPC_TIMEOUT)?;
            mode_val = self.rpc.call("nvim_get_mode", Vec::new(), RPC_TIMEOUT)?;
        }
        let mode = mode_val
            .map_get("mode")
            .and_then(Value::as_str)
            .unwrap_or("n");
        if mode != "n" {
            self.rpc
                .call("nvim_input", vec![Value::from("<C-\\><C-n>")], RPC_TIMEOUT)?;
            let _ = self.rpc.call("nvim_get_mode", Vec::new(), RPC_TIMEOUT)?;
        }
        Ok(())
    }

    fn clear_blocking_if_needed(&mut self) -> Result<(), EngineError> {
        let mode_val = self.rpc.call("nvim_get_mode", Vec::new(), RPC_TIMEOUT)?;
        if mode_val
            .map_get("blocking")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            self.rpc
                .call("nvim_input", vec![Value::from("<C-c>")], RPC_TIMEOUT)?;
            let _ = self.rpc.call("nvim_get_mode", Vec::new(), RPC_TIMEOUT)?;
        }
        Ok(())
    }

    fn exec_lua(&mut self, code: &str, args: Vec<Value>) -> Result<Value, EngineError> {
        self.rpc.call(
            "nvim_exec_lua",
            vec![Value::from(code), Value::Array(args)],
            RPC_TIMEOUT,
        )
    }

    fn read_lua_state(&mut self) -> Result<LuaState, EngineError> {
        let value = self.exec_lua("return _G._exp.read_state()", Vec::new())?;
        parse_lua_state(&value)
    }

    fn drain_redraw_notifications(&mut self) {
        for (method, params) in self.rpc.take_notifications() {
            if method != "redraw" {
                continue;
            }
            for event in &params {
                let Some(items) = event.as_array() else {
                    continue;
                };
                if items.first().and_then(Value::as_str) != Some("msg_showcmd") {
                    continue;
                }
                for args in items.iter().skip(1) {
                    if let Some(text) = parse_showcmd_args(args) {
                        self.pending_showcmd = text;
                    }
                }
            }
        }
    }

    fn update_pending_keys(&self, key: &VimKey, state: &mut MotionState) {
        if !self.pending_showcmd.trim().is_empty() {
            state.pending_keys = self.pending_showcmd.clone();
        } else {
            state.pending_keys.push_str(key.as_str());
        }
    }
}

fn encode_layout_meta(layout: &ProjectionLayout) -> (&'static str, Value) {
    match layout {
        ProjectionLayout::Linear => ("linear", Value::Nil),
        ProjectionLayout::Outline { levels } => (
            "outline",
            Value::Array(levels.iter().map(|&level| Value::from(level)).collect()),
        ),
        ProjectionLayout::Board { columns } => (
            "board",
            Value::Array(
                columns
                    .iter()
                    .map(|span| {
                        Value::Map(vec![
                            (Value::from("start"), Value::from(span.start + 1)),
                            (Value::from("len"), Value::from(span.len)),
                        ])
                    })
                    .collect(),
            ),
        ),
    }
}

fn parse_lua_state(value: &Value) -> Result<LuaState, EngineError> {
    let mode = value
        .map_get("mode")
        .and_then(Value::as_str)
        .ok_or_else(|| EngineError::Rpc("read_state missing mode".to_owned()))?
        .to_owned();
    let buf = value
        .map_get("buf")
        .and_then(Value::as_str)
        .unwrap_or("nav")
        .to_owned();
    let row = value.map_get("row").and_then(Value::as_usize).unwrap_or(1);
    let col = value.map_get("col").and_then(Value::as_usize).unwrap_or(1);
    let vrow = value
        .map_get("vrow")
        .and_then(Value::as_usize)
        .unwrap_or(row);
    let vcol = value
        .map_get("vcol")
        .and_then(Value::as_usize)
        .unwrap_or(col);
    let line = value
        .map_get("line")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let action = value
        .map_get("action")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let action_arg = value
        .map_get("action_arg")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let scroll_align = match value
        .map_get("scroll_align")
        .and_then(Value::as_str)
        .unwrap_or_default()
    {
        "center" => ScrollAlign::Center,
        "top" => ScrollAlign::Top,
        "bottom" => ScrollAlign::Bottom,
        _ => ScrollAlign::Auto,
    };
    let yank_text = value
        .map_get("yank_text")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let yank_reg = value
        .map_get("yank_reg")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let recording = value
        .map_get("recording")
        .and_then(Value::as_str)
        .and_then(|s| s.chars().next());
    let highlight_word = value
        .map_get("highlight_word")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let mut marks = Vec::new();
    if let Some(entries) = value.map_get("marks").and_then(Value::as_array) {
        for entry in entries {
            if let Some(pair) = entry.as_array()
                && let Some(letter) = pair
                    .first()
                    .and_then(Value::as_str)
                    .and_then(|s| s.chars().next())
                && let Some(mark_row) = pair.get(1).and_then(Value::as_usize)
            {
                marks.push((letter, mark_row));
            }
        }
    }

    Ok(LuaState {
        mode,
        buf,
        row,
        col,
        vrow,
        vcol,
        line,
        action,
        action_arg,
        scroll_align,
        yank_text,
        yank_reg,
        recording,
        highlight_word,
        marks,
    })
}

fn parse_showcmd_args(args: &Value) -> Option<String> {
    let content = args.as_array()?.first()?.as_array()?;
    let mut text = String::new();
    for chunk in content {
        if let Some(part) = chunk
            .as_array()
            .and_then(|pair| pair.get(1))
            .and_then(Value::as_str)
        {
            text.push_str(part);
        }
    }
    Some(text)
}

fn escape_key_for_nvim_input(notation: &str) -> &str {
    if notation == "<" { "<lt>" } else { notation }
}

fn char_offset_to_byte_offset(text: &str, char_offset: usize) -> usize {
    text.char_indices()
        .nth(char_offset)
        .map_or(text.len(), |(byte_idx, _)| byte_idx)
}

fn byte_offset_to_char_offset(text: &str, byte_offset: usize) -> usize {
    let clamped = byte_offset.min(text.len());
    text.char_indices()
        .take_while(|&(idx, _)| idx < clamped)
        .count()
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Instant;

    use super::*;
    use crate::vim::projection::ColSpan;

    fn nvim_available() -> bool {
        Command::new("nvim")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    }

    fn spawn_or_skip() -> Option<NeovimEngine> {
        if !nvim_available() {
            return None;
        }
        Some(NeovimEngine::spawn(None).expect("nvim should spawn when available on PATH"))
    }

    fn build_projection(layout: ProjectionLayout, items: &[(&str, &str)]) -> ViewProjection {
        let mut line_to_id = Vec::with_capacity(items.len());
        let mut id_to_line = HashMap::with_capacity(items.len());
        let mut search_lines = Vec::with_capacity(items.len());
        for (idx, (id, title)) in items.iter().enumerate() {
            line_to_id.push((*id).to_owned());
            id_to_line.insert((*id).to_owned(), idx);
            search_lines.push((*title).to_owned());
        }
        ViewProjection {
            layout,
            line_to_id,
            id_to_line,
            search_lines,
            section_starts: Vec::new(),
        }
    }

    fn linear_projection(count: usize) -> ViewProjection {
        let owned: Vec<(String, String)> = (0..count)
            .map(|idx| {
                let tag = if idx % 3 == 0 { "alpha" } else { "beta" };
                (format!("id-{idx}"), format!("Task {idx} {tag}"))
            })
            .collect();
        let refs: Vec<(&str, &str)> = owned
            .iter()
            .map(|(id, title)| (id.as_str(), title.as_str()))
            .collect();
        build_projection(ProjectionLayout::Linear, &refs)
    }

    struct TempMarker {
        path: PathBuf,
    }

    impl TempMarker {
        fn unique(label: &str) -> Self {
            static COUNTER: AtomicUsize = AtomicUsize::new(0);
            let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
            let pid = std::process::id();
            let path = std::env::temp_dir().join(format!("exp-nvim-sec-{label}-{pid}-{seq}"));
            let _ = std::fs::remove_file(&path);
            Self { path }
        }
    }

    impl Drop for TempMarker {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.path);
        }
    }

    #[test]
    fn byte_and_char_offset_helpers_handle_utf8_and_bounds() {
        let sample = "aé🚀z";
        assert_eq!(char_offset_to_byte_offset(sample, 0), 0);
        assert_eq!(char_offset_to_byte_offset(sample, 1), 1);
        assert_eq!(char_offset_to_byte_offset(sample, 2), 3);
        assert_eq!(char_offset_to_byte_offset(sample, 3), 7);
        assert_eq!(char_offset_to_byte_offset(sample, 4), 8);
        assert_eq!(char_offset_to_byte_offset(sample, 99), 8);

        assert_eq!(byte_offset_to_char_offset(sample, 0), 0);
        assert_eq!(byte_offset_to_char_offset(sample, 1), 1);
        assert_eq!(byte_offset_to_char_offset(sample, 3), 2);
        assert_eq!(byte_offset_to_char_offset(sample, 7), 3);
        assert_eq!(byte_offset_to_char_offset(sample, 8), 4);
        assert_eq!(byte_offset_to_char_offset(sample, 99), 4);
    }

    #[test]
    fn escape_key_only_escapes_literal_less_than() {
        assert_eq!(escape_key_for_nvim_input("<"), "<lt>");
        assert_eq!(escape_key_for_nvim_input("<Esc>"), "<Esc>");
        assert_eq!(escape_key_for_nvim_input("<C-d>"), "<C-d>");
        assert_eq!(escape_key_for_nvim_input("j"), "j");
    }

    #[test]
    fn parse_showcmd_args_extracts_chunks_and_clears() {
        let populated = Value::Array(vec![Value::Array(vec![
            Value::Array(vec![Value::from(0usize), Value::from("d")]),
            Value::Array(vec![Value::from(0usize), Value::from("i")]),
        ])]);
        assert_eq!(parse_showcmd_args(&populated), Some("di".to_owned()));

        let cleared = Value::Array(vec![Value::Array(Vec::new())]);
        assert_eq!(parse_showcmd_args(&cleared), Some(String::new()));
    }

    #[test]
    fn navigation_counts_jumps_scrolling_visual_and_search() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let projection = linear_projection(20);
        let viewport = ViewportMetrics {
            visible_rows: 10,
            top_row: 0,
        };
        let mut state = MotionState::default();
        engine.sync_view(&projection, &mut state, viewport).unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-0"));

        engine
            .handle_key(&VimKey::new("5"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.pending_keys, "5");
        engine
            .handle_key(&VimKey::new("j"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.pending_keys, "");
        assert_eq!(state.selected_id.as_deref(), Some("id-5"));
        assert!(state.reveal_selection);

        engine
            .handle_key(&VimKey::new("G"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-19"));

        engine
            .handle_key(&VimKey::new("g"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("g"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-0"));

        engine
            .handle_key(&VimKey::new("<C-d>"), &projection, &mut state, viewport, 5)
            .unwrap();
        let after_down = projection
            .line_of(state.selected_id.as_deref().unwrap())
            .unwrap();
        assert!(after_down > 0);
        engine
            .handle_key(&VimKey::new("<C-u>"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-0"));

        // Visual toggle, extend, swap anchor with `o`, exit with `v`.
        engine
            .handle_key(&VimKey::new("v"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.mode, Mode::Visual);
        assert_eq!(state.visual_anchor_id.as_deref(), Some("id-0"));
        engine
            .handle_key(&VimKey::new("j"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-1"));
        assert_eq!(state.visual_anchor_id.as_deref(), Some("id-0"));
        engine
            .handle_key(&VimKey::new("o"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-0"));
        assert_eq!(state.visual_anchor_id.as_deref(), Some("id-1"));
        engine
            .handle_key(&VimKey::new("v"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.mode, Mode::Normal);
        assert_eq!(state.visual_anchor_id, None);

        // Search forward, then repeat with n / N.
        let slash = engine
            .handle_key(&VimKey::new("/"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.mode, Mode::Search(SearchDirection::Forward));
        assert!(slash.focus_input);
        engine
            .submit_search("alpha", SearchDirection::Forward, &projection, &mut state)
            .unwrap();
        assert_eq!(state.mode, Mode::Normal);
        assert_eq!(state.selected_id.as_deref(), Some("id-0"));

        engine
            .handle_key(&VimKey::new("n"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-3"));
        engine
            .handle_key(&VimKey::new("N"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-0"));

        engine
            .submit_search("\\(", SearchDirection::Forward, &projection, &mut state)
            .unwrap();
        assert_eq!(state.message.as_deref(), Some("Invalid pattern"));
    }

    #[test]
    fn view_switching_via_leader_and_tabs() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let projection = linear_projection(3);
        let viewport = ViewportMetrics::default();
        let mut state = MotionState::default();
        engine.sync_view(&projection, &mut state, viewport).unwrap();

        engine
            .handle_key(
                &VimKey::new("<Space>"),
                &projection,
                &mut state,
                viewport,
                5,
            )
            .unwrap();
        let out = engine
            .handle_key(&VimKey::new("1"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(out.commands, vec![UiCommand::SelectView(0)]);

        engine
            .handle_key(&VimKey::new("g"), &projection, &mut state, viewport, 5)
            .unwrap();
        let out = engine
            .handle_key(&VimKey::new("t"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(out.commands, vec![UiCommand::CycleView(1)]);

        engine
            .handle_key(&VimKey::new("3"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("g"), &projection, &mut state, viewport, 5)
            .unwrap();
        let out = engine
            .handle_key(&VimKey::new("t"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(out.commands, vec![UiCommand::SelectView(2)]);

        engine
            .handle_key(&VimKey::new("g"), &projection, &mut state, viewport, 5)
            .unwrap();
        let out = engine
            .handle_key(&VimKey::new("T"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(out.commands, vec![UiCommand::CycleView(-1)]);

        engine
            .handle_key(
                &VimKey::new("<Space>"),
                &projection,
                &mut state,
                viewport,
                5,
            )
            .unwrap();
        let out = engine
            .handle_key(&VimKey::new("9"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert!(out.commands.is_empty());
    }

    #[test]
    fn board_horizontal_navigation_skips_empty_columns_and_preserves_preferred_row() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let layout = ProjectionLayout::Board {
            columns: vec![
                ColSpan { start: 0, len: 2 },
                ColSpan { start: 2, len: 1 },
                ColSpan { start: 3, len: 0 },
                ColSpan { start: 3, len: 1 },
            ],
        };
        let projection = build_projection(
            layout,
            &[
                ("todo-1", "First todo"),
                ("todo-2", "Second todo"),
                ("active-1", "Active item"),
                ("done-1", "Done item"),
            ],
        );
        let viewport = ViewportMetrics::default();
        let mut state = MotionState {
            selected_id: Some("todo-2".to_owned()),
            ..MotionState::default()
        };
        engine.sync_view(&projection, &mut state, viewport).unwrap();

        engine
            .handle_key(&VimKey::new("l"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("active-1"));

        engine
            .handle_key(&VimKey::new("l"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("done-1"));

        engine
            .handle_key(&VimKey::new("2"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("h"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("todo-2"));

        // Vertical motion resets preferred_row.
        engine
            .handle_key(&VimKey::new("k"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("todo-1"));
        engine
            .handle_key(&VimKey::new("l"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("h"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("todo-1"));
    }

    #[test]
    fn outline_horizontal_navigation_moves_between_parent_and_child() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let layout = ProjectionLayout::Outline {
            levels: vec![1, 2, 3, 2],
        };
        let projection = build_projection(
            layout,
            &[
                ("epic-1", "Epic"),
                ("story-1", "Story"),
                ("sub-1", "Subtask"),
                ("story-2", "Second story"),
            ],
        );
        let viewport = ViewportMetrics::default();
        let mut state = MotionState::default();
        engine.sync_view(&projection, &mut state, viewport).unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("epic-1"));

        engine
            .handle_key(&VimKey::new("l"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("story-1"));

        engine
            .handle_key(&VimKey::new("l"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("sub-1"));

        engine
            .handle_key(&VimKey::new("2"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("h"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("epic-1"));
    }

    #[test]
    fn draft_normal_supports_motions_operators_insert_and_undo_redo() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let projection = linear_projection(2);
        let viewport = ViewportMetrics::default();
        let mut state = MotionState::default();
        engine.sync_view(&projection, &mut state, viewport).unwrap();

        let enter = engine
            .handle_key(&VimKey::new("i"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.mode, Mode::Insert);
        assert!(enter.focus_input);

        engine
            .sync_draft_from_ui("alpha beta gamma", 16, &mut state)
            .unwrap();
        engine.exit_insert_to_draft_normal(&mut state).unwrap();
        assert_eq!(state.mode, Mode::DraftNormal);

        engine
            .handle_key(&VimKey::new("b"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.draft_cursor, 11);

        engine
            .handle_key(&VimKey::new("d"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("w"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.input, "alpha beta ");

        engine
            .handle_key(&VimKey::new("u"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.input, "alpha beta gamma");

        engine
            .handle_key(&VimKey::new("<C-r>"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.input, "alpha beta ");

        engine
            .handle_key(&VimKey::new("b"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("c"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("i"), &projection, &mut state, viewport, 5)
            .unwrap();
        let ciw = engine
            .handle_key(&VimKey::new("w"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.mode, Mode::Insert);
        assert!(ciw.focus_input);
        assert_eq!(state.input, "alpha  ");
        assert_eq!(state.draft_cursor, 6);

        engine
            .sync_draft_from_ui("alpha BETA ", 10, &mut state)
            .unwrap();
        engine.exit_insert_to_draft_normal(&mut state).unwrap();
        assert_eq!(state.mode, Mode::DraftNormal);

        engine
            .handle_key(&VimKey::new("u"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.input, "alpha beta ");

        engine
            .handle_key(&VimKey::new("<C-r>"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.input, "alpha BETA ");

        let exit = engine
            .handle_key(&VimKey::new("<Esc>"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.mode, Mode::Normal);
        assert!(exit.surrender_focus);
        assert!(state.input.is_empty());
    }

    #[test]
    fn security_escape_matrix_blocks_shell_and_lua_escapes() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let projection = linear_projection(3);
        let viewport = ViewportMetrics::default();
        let mut state = MotionState::default();
        engine.sync_view(&projection, &mut state, viewport).unwrap();

        let marker = TempMarker::unique("matrix");
        let marker_str = marker.path.to_string_lossy().into_owned();

        // Host intercepts `:` before it ever reaches Neovim.
        let cmd = engine
            .handle_key(&VimKey::new(":"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.mode, Mode::Command);
        assert!(cmd.focus_input);
        engine.cancel_to_normal(&projection, &mut state).unwrap();

        // Direct blocked triggers must stay in Normal mode without entering cmdline or op-pending.
        for trigger in [":", "!", "q:"] {
            engine
                .rpc
                .call("nvim_input", vec![Value::from(trigger)], RPC_TIMEOUT)
                .unwrap();
            let mode = engine
                .rpc
                .call("nvim_get_mode", Vec::new(), RPC_TIMEOUT)
                .unwrap();
            assert_eq!(
                mode.map_get("mode").and_then(Value::as_str),
                Some("n"),
                "trigger {trigger} left Normal mode"
            );
            assert_eq!(
                mode.map_get("blocking").and_then(Value::as_bool),
                Some(false),
                "trigger {trigger} left Neovim blocking"
            );
        }

        // Defense-in-depth inside Neovim even if raw escape payloads bypass host interception.
        let raw_payloads = [
            format!(":!touch {marker_str}<CR><Esc>"),
            format!(":lua os.execute('touch {marker_str}')<CR><Esc>"),
            format!("!jtouch {marker_str}<CR><Esc>"),
            format!("q:!touch {marker_str}<CR><Esc>"),
        ];
        for payload in &raw_payloads {
            engine
                .rpc
                .call(
                    "nvim_input",
                    vec![Value::from(payload.as_str())],
                    RPC_TIMEOUT,
                )
                .unwrap();
            let _ = engine
                .rpc
                .call("nvim_get_mode", Vec::new(), RPC_TIMEOUT)
                .unwrap();
            assert!(!marker.path.exists(), "payload created file: {payload}");
        }

        // Sandbox blocks dangerous Lua stdlib / Neovim process APIs.
        let lua_checks = [
            format!("return {{ pcall(os.execute, 'touch {marker_str}') }}"),
            format!("return {{ pcall(io.popen, 'touch {marker_str}') }}"),
            format!("return {{ pcall(io.open, '{marker_str}', 'w') }}"),
        ];
        for script in &lua_checks {
            let res = engine.exec_lua(script, Vec::new()).unwrap();
            let arr = res.as_array().expect("wrapped pcall returns array");
            assert_eq!(arr.first().and_then(Value::as_bool), Some(false));
            assert!(
                arr.get(1)
                    .and_then(Value::as_str)
                    .is_some_and(|msg| msg.contains("disabled in Exponential sandbox")),
                "unexpected sandbox error for {script}: {res:?}"
            );
            assert!(!marker.path.exists(), "lua call created file: {script}");
        }

        // Expression register in Insert mode cannot run `system(...)`.
        engine.enter_insert(&mut state).unwrap();
        let insert_payload = format!("i<C-r>=system('touch {marker_str}')<CR><Esc>");
        engine
            .rpc
            .call(
                "nvim_input",
                vec![Value::from(insert_payload.as_str())],
                RPC_TIMEOUT,
            )
            .unwrap();
        let _ = engine
            .rpc
            .call("nvim_get_mode", Vec::new(), RPC_TIMEOUT)
            .unwrap();
        assert!(!marker.path.exists(), "insert <C-r>= created file");
    }

    #[test]
    fn drop_while_blocking_completes_without_hang() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let projection = linear_projection(5);
        let viewport = ViewportMetrics::default();
        let mut state = MotionState::default();
        engine.sync_view(&projection, &mut state, viewport).unwrap();

        engine
            .handle_key(&VimKey::new("5"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.pending_keys, "5");

        let started = Instant::now();
        drop(engine);
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn scroll_align_zz_zt_zb_sets_alignment_and_reveals_selection() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let projection = linear_projection(20);
        let viewport = ViewportMetrics {
            visible_rows: 10,
            top_row: 0,
        };
        let mut state = MotionState::default();
        engine.sync_view(&projection, &mut state, viewport).unwrap();

        engine
            .handle_key(&VimKey::new("5"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("j"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-5"));

        for (second_key, expected) in [
            ("z", ScrollAlign::Center),
            ("t", ScrollAlign::Top),
            ("b", ScrollAlign::Bottom),
        ] {
            engine
                .handle_key(&VimKey::new("z"), &projection, &mut state, viewport, 5)
                .unwrap();
            engine
                .handle_key(
                    &VimKey::new(second_key),
                    &projection,
                    &mut state,
                    viewport,
                    5,
                )
                .unwrap();
            assert_eq!(state.scroll_align, expected);
            assert!(state.reveal_selection);
            assert_eq!(state.selected_id.as_deref(), Some("id-5"));
        }

        // Visual mode preserves selection while recording scroll alignment.
        engine
            .handle_key(&VimKey::new("v"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.mode, Mode::Visual);
        engine
            .handle_key(&VimKey::new("z"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("z"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.mode, Mode::Visual);
        assert_eq!(state.scroll_align, ScrollAlign::Center);
        assert!(state.reveal_selection);

        engine
            .handle_key(&VimKey::new("j"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.scroll_align, ScrollAlign::Auto);
    }

    #[test]
    fn section_jumps_and_jumplist_navigation() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let mut projection = linear_projection(10);
        projection.section_starts = vec![0, 3, 7];
        let viewport = ViewportMetrics::default();
        let mut state = MotionState::default();
        engine.sync_view(&projection, &mut state, viewport).unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-0"));

        engine
            .handle_key(&VimKey::new("}"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-3"));

        engine
            .handle_key(&VimKey::new("}"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-7"));

        engine
            .handle_key(&VimKey::new("}"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-9"));

        engine
            .handle_key(&VimKey::new("{"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-7"));

        // Ctrl-o walks back through the jump list pushed by `{`/`}`.
        // Neovim dedups jump-list entries on the same line, so the second Ctrl-o lands on id-3.
        engine
            .handle_key(&VimKey::new("<C-o>"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-9"));
        engine
            .handle_key(&VimKey::new("<C-o>"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-3"));

        // Explicit jump_to_line also pushes onto the jump list and centers scroll.
        engine.jump_to_line(9, &projection, &mut state).unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-8"));
        assert!(state.reveal_selection);
        assert_eq!(state.scroll_align, ScrollAlign::Center);

        engine
            .handle_key(&VimKey::new("<C-o>"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-3"));
    }

    #[test]
    fn marks_set_jump_and_expose_in_state() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let projection = linear_projection(10);
        let viewport = ViewportMetrics::default();
        let mut state = MotionState::default();
        engine.sync_view(&projection, &mut state, viewport).unwrap();

        engine
            .handle_key(&VimKey::new("2"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("j"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-2"));

        engine
            .handle_key(&VimKey::new("m"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("a"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.marks, vec![('a', "id-2".to_owned())]);

        engine
            .handle_key(&VimKey::new("G"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-9"));
        assert_eq!(state.marks, vec![('a', "id-2".to_owned())]);

        engine
            .handle_key(&VimKey::new("'"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("a"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-2"));
    }

    #[test]
    fn macro_recording_and_replay() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let projection = linear_projection(10);
        let viewport = ViewportMetrics::default();
        let mut state = MotionState::default();
        engine.sync_view(&projection, &mut state, viewport).unwrap();
        assert_eq!(state.recording_register, None);

        engine
            .handle_key(&VimKey::new("q"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("a"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.recording_register, Some('a'));

        engine
            .handle_key(&VimKey::new("j"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-1"));
        assert_eq!(state.recording_register, Some('a'));

        engine
            .handle_key(&VimKey::new("q"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.recording_register, None);

        engine
            .handle_key(&VimKey::new("@"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("a"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-2"));
    }

    #[test]
    fn yank_lines_visual_yank_and_leader_actions() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let projection = linear_projection(5);
        let viewport = ViewportMetrics::default();
        let mut state = MotionState::default();
        engine.sync_view(&projection, &mut state, viewport).unwrap();

        engine
            .handle_key(&VimKey::new("y"), &projection, &mut state, viewport, 5)
            .unwrap();
        let yy = engine
            .handle_key(&VimKey::new("y"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(
            yy.commands,
            vec![UiCommand::YankText {
                text: "Task 0 alpha".to_owned(),
                label: "Yanked title".to_owned(),
            }]
        );
        assert_eq!(state.last_yank.as_deref(), Some("Task 0 alpha"));

        engine
            .handle_key(&VimKey::new("v"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("j"), &projection, &mut state, viewport, 5)
            .unwrap();
        let vy = engine
            .handle_key(&VimKey::new("y"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.mode, Mode::Normal);
        assert_eq!(state.visual_anchor_id, None);
        assert_eq!(
            vy.commands,
            vec![UiCommand::YankText {
                text: "Task 0 alpha\nTask 1 beta".to_owned(),
                label: "Yanked 2 titles".to_owned(),
            }]
        );
        assert_eq!(
            state.last_yank.as_deref(),
            Some("Task 0 alpha\nTask 1 beta")
        );

        engine
            .handle_key(
                &VimKey::new("<Space>"),
                &projection,
                &mut state,
                viewport,
                5,
            )
            .unwrap();
        let yank_id = engine
            .handle_key(&VimKey::new("y"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(
            yank_id.commands,
            vec![UiCommand::YankText {
                text: "id-1".to_owned(),
                label: "Yanked ID id-1".to_owned(),
            }]
        );

        engine
            .handle_key(
                &VimKey::new("<Space>"),
                &projection,
                &mut state,
                viewport,
                5,
            )
            .unwrap();
        let rnu = engine
            .handle_key(&VimKey::new("n"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(rnu.commands, vec![UiCommand::ToggleRelativeNumbers]);

        engine
            .handle_key(&VimKey::new("g"), &projection, &mut state, viewport, 5)
            .unwrap();
        let help = engine
            .handle_key(&VimKey::new("?"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(help.commands, vec![UiCommand::ToggleHelp]);
    }

    #[test]
    fn word_under_cursor_search_star_and_hash() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let projection = build_projection(
            ProjectionLayout::Linear,
            &[
                ("t-0", "alpha first"),
                ("t-1", "beta second"),
                ("t-2", "alpha third"),
                ("t-3", "gamma fourth"),
            ],
        );
        let viewport = ViewportMetrics::default();
        let mut state = MotionState::default();
        engine.sync_view(&projection, &mut state, viewport).unwrap();

        engine
            .handle_key(&VimKey::new("*"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("t-2"));
        assert_eq!(state.highlight_word.as_deref(), Some("alpha"));

        engine
            .handle_key(&VimKey::new("#"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("t-0"));
        assert_eq!(state.highlight_word.as_deref(), Some("alpha"));

        engine.clear_search_highlight(&mut state).unwrap();
        assert_eq!(state.highlight_word, None);
        engine
            .handle_key(&VimKey::new("j"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.highlight_word, None);
    }

    #[test]
    fn draft_normal_visual_text_objects_and_dot_repeat() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let projection = linear_projection(2);
        let viewport = ViewportMetrics::default();
        let mut state = MotionState::default();
        engine.sync_view(&projection, &mut state, viewport).unwrap();

        engine
            .handle_key(&VimKey::new("i"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .sync_draft_from_ui("alpha beta gamma delta", 6, &mut state)
            .unwrap();
        engine.exit_insert_to_draft_normal(&mut state).unwrap();
        assert_eq!(state.mode, Mode::DraftNormal);
        assert_eq!(state.draft_cursor, 6);
        assert_eq!(state.draft_visual, None);

        // Visual inner word selection + delete in DraftNormal.
        engine
            .handle_key(&VimKey::new("v"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.mode, Mode::DraftNormal);
        assert_eq!(state.draft_visual, Some((6, 6)));

        engine
            .handle_key(&VimKey::new("i"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("w"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.mode, Mode::DraftNormal);
        assert_eq!(state.draft_visual, Some((6, 9)));

        engine
            .handle_key(&VimKey::new("d"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.mode, Mode::DraftNormal);
        assert_eq!(state.draft_visual, None);
        assert_eq!(state.input, "alpha  gamma delta");

        // Dot repeat works natively in text_buf.
        engine
            .handle_key(&VimKey::new("w"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("d"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("i"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("w"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.input, "alpha   delta");

        engine
            .handle_key(&VimKey::new("w"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("."), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.input, "alpha   ");
    }

    #[test]
    fn counted_slash_does_not_trap_neovim_in_cmdline_mode() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let projection = linear_projection(5);
        let viewport = ViewportMetrics::default();
        let mut state = MotionState::default();
        engine.sync_view(&projection, &mut state, viewport).unwrap();

        engine
            .handle_key(&VimKey::new("1"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("/"), &projection, &mut state, viewport, 5)
            .unwrap();
        let mode = engine
            .rpc
            .call("nvim_get_mode", Vec::new(), RPC_TIMEOUT)
            .unwrap();
        assert_eq!(mode.map_get("mode").and_then(Value::as_str), Some("n"));
        assert_eq!(state.mode, Mode::Normal);

        engine
            .handle_key(&VimKey::new("j"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert!(state.pending_keys.is_empty());
        assert_eq!(state.selected_id.as_deref(), Some("id-1"));

        engine
            .handle_key(&VimKey::new("i"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .sync_draft_from_ui("alpha beta", 0, &mut state)
            .unwrap();
        engine.exit_insert_to_draft_normal(&mut state).unwrap();

        engine
            .handle_key(&VimKey::new("d"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("/"), &projection, &mut state, viewport, 5)
            .unwrap();
        let mode = engine
            .rpc
            .call("nvim_get_mode", Vec::new(), RPC_TIMEOUT)
            .unwrap();
        assert_ne!(mode.map_get("mode").and_then(Value::as_str), Some("c"));
        assert_eq!(state.mode, Mode::DraftNormal);
        assert_eq!(state.input, "alpha beta");

        engine
            .handle_key(&VimKey::new("<Esc>"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("w"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.draft_cursor, 6);
    }

    #[test]
    fn sync_view_clears_buffer_marks() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let first = linear_projection(5);
        let second = build_projection(
            ProjectionLayout::Linear,
            &[
                ("other-0", "Other 0"),
                ("other-1", "Other 1"),
                ("other-2", "Other 2"),
                ("other-3", "Other 3"),
            ],
        );
        let viewport = ViewportMetrics::default();
        let mut state = MotionState::default();
        engine.sync_view(&first, &mut state, viewport).unwrap();

        engine
            .handle_key(&VimKey::new("2"), &first, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("j"), &first, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("m"), &first, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("a"), &first, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.marks, vec![('a', "id-2".to_owned())]);

        engine.sync_view(&second, &mut state, viewport).unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("other-0"));
        assert!(state.marks.is_empty());

        engine
            .handle_key(&VimKey::new("'"), &second, &mut state, viewport, 5)
            .unwrap();
        engine
            .handle_key(&VimKey::new("a"), &second, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("other-0"));
        assert!(state.marks.is_empty());
    }

    #[test]
    fn draft_normal_blocks_open_line_and_handles_virtual_replace() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let projection = linear_projection(2);
        let viewport = ViewportMetrics::default();
        let mut state = MotionState::default();
        engine.sync_view(&projection, &mut state, viewport).unwrap();

        engine
            .handle_key(&VimKey::new("i"), &projection, &mut state, viewport, 5)
            .unwrap();
        engine
            .sync_draft_from_ui("keep this draft", 5, &mut state)
            .unwrap();
        engine.exit_insert_to_draft_normal(&mut state).unwrap();

        for key in ["o", "O", "<CR>"] {
            let outcome = engine
                .handle_key(&VimKey::new(key), &projection, &mut state, viewport, 5)
                .unwrap();
            assert_eq!(state.mode, Mode::DraftNormal, "key {key} changed mode");
            assert!(!outcome.focus_input, "key {key} requested insert focus");
            assert_eq!(state.input, "keep this draft", "key {key} altered draft");
        }

        engine
            .handle_key(&VimKey::new("g"), &projection, &mut state, viewport, 5)
            .unwrap();
        let virtual_replace = engine
            .handle_key(&VimKey::new("R"), &projection, &mut state, viewport, 5)
            .unwrap();
        assert_eq!(state.mode, Mode::Insert);
        assert!(virtual_replace.focus_input);
    }

    #[test]
    fn viewport_motions_h_m_l_respect_top_row() {
        let Some(mut engine) = spawn_or_skip() else {
            return;
        };
        let projection = linear_projection(30);
        let initial_viewport = ViewportMetrics {
            visible_rows: 10,
            top_row: 0,
        };
        let scrolled_viewport = ViewportMetrics {
            visible_rows: 10,
            top_row: 10,
        };
        let mut state = MotionState::default();
        engine
            .sync_view(&projection, &mut state, initial_viewport)
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-0"));

        engine
            .handle_key(
                &VimKey::new("H"),
                &projection,
                &mut state,
                scrolled_viewport,
                5,
            )
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-10"));

        engine
            .handle_key(
                &VimKey::new("M"),
                &projection,
                &mut state,
                scrolled_viewport,
                5,
            )
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-14"));

        engine
            .handle_key(
                &VimKey::new("L"),
                &projection,
                &mut state,
                scrolled_viewport,
                5,
            )
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-19"));

        engine
            .handle_key(
                &VimKey::new("2"),
                &projection,
                &mut state,
                scrolled_viewport,
                5,
            )
            .unwrap();
        engine
            .handle_key(
                &VimKey::new("H"),
                &projection,
                &mut state,
                scrolled_viewport,
                5,
            )
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-11"));

        engine
            .handle_key(
                &VimKey::new("2"),
                &projection,
                &mut state,
                scrolled_viewport,
                5,
            )
            .unwrap();
        engine
            .handle_key(
                &VimKey::new("L"),
                &projection,
                &mut state,
                scrolled_viewport,
                5,
            )
            .unwrap();
        assert_eq!(state.selected_id.as_deref(), Some("id-18"));
    }
}
