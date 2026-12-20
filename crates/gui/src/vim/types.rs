use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchDirection {
    Forward,
    Backward,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ScrollAlign {
    #[default]
    Auto,
    Center,
    Top,
    Bottom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Normal,
    Insert,
    DraftNormal,
    Visual,
    Search(SearchDirection),
    Command,
}

impl Mode {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Normal => "NORMAL",
            Self::Insert => "INSERT",
            Self::DraftNormal => "DRAFT",
            Self::Visual => "VISUAL",
            Self::Search(_) => "SEARCH",
            Self::Command => "COMMAND",
        }
    }

    pub const fn accepts_text_input(self) -> bool {
        matches!(self, Self::Insert | Self::Search(_) | Self::Command)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum VimBackendChoice {
    #[default]
    Auto,
    Nvim,
    Builtin,
}

impl VimBackendChoice {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value.trim().to_ascii_lowercase().as_str() {
            "auto" => Ok(Self::Auto),
            "nvim" | "neovim" => Ok(Self::Nvim),
            "builtin" => Ok(Self::Builtin),
            other => Err(format!(
                "invalid vim backend '{other}'; expected auto, nvim, or builtin"
            )),
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Nvim => "nvim",
            Self::Builtin => "builtin",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActiveBackend {
    Neovim,
    Builtin,
}

impl ActiveBackend {
    pub const fn badge(self) -> &'static str {
        match self {
            Self::Neovim => "NVIM",
            Self::Builtin => "BUILTIN",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VimKey(pub String);

impl VimKey {
    pub fn new(notation: impl Into<String>) -> Self {
        Self(notation.into())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ViewportMetrics {
    pub visible_rows: usize,
    pub top_row: usize,
}

impl Default for ViewportMetrics {
    fn default() -> Self {
        Self {
            visible_rows: 24,
            top_row: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchState {
    pub pattern: String,
    pub direction: SearchDirection,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UiCommand {
    SelectView(usize),
    CycleView(isize),
    SelectTask(String),
    YankText { text: String, label: String },
    ToggleHelp,
    ToggleRelativeNumbers,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MotionState {
    pub mode: Mode,
    pub selected_id: Option<String>,
    pub visual_anchor_id: Option<String>,
    pub pending_keys: String,
    pub search: Option<SearchState>,
    pub highlight_word: Option<String>,
    pub input: String,
    pub draft_cursor: usize,
    pub draft_visual: Option<(usize, usize)>,
    pub message: Option<String>,
    pub reveal_selection: bool,
    pub scroll_align: ScrollAlign,
    pub recording_register: Option<char>,
    pub marks: Vec<(char, String)>,
    pub last_yank: Option<String>,
}

impl Default for MotionState {
    fn default() -> Self {
        Self {
            mode: Mode::Normal,
            selected_id: None,
            visual_anchor_id: None,
            pending_keys: String::new(),
            search: None,
            highlight_word: None,
            input: String::new(),
            draft_cursor: 0,
            draft_visual: None,
            message: None,
            reveal_selection: false,
            scroll_align: ScrollAlign::Auto,
            recording_register: None,
            marks: Vec::new(),
            last_yank: None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EngineOutcome {
    pub commands: Vec<UiCommand>,
    pub focus_input: bool,
    pub surrender_focus: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EngineError {
    SpawnFailed(String),
    Rpc(String),
    Disconnected(String),
}

impl fmt::Display for EngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SpawnFailed(message) => write!(f, "failed to start Neovim daemon: {message}"),
            Self::Rpc(message) => write!(f, "Neovim RPC error: {message}"),
            Self::Disconnected(message) => write!(f, "Neovim daemon disconnected: {message}"),
        }
    }
}

impl std::error::Error for EngineError {}
