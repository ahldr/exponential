use crate::views::BuiltInView;
use crate::vim::types::Mode;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExCommand {
    SelectView(usize),
    JumpToLine(usize),
    JumpToLastLine,
    NoHighlight,
    SetRelativeNumbers(bool),
    SetLineNumbers(bool),
    ShowMarks,
    ShowRegisters,
    ToggleHelp,
    Quit,
}

const ALL_COMMANDS: &[&str] = &[
    "inbox",
    "backlog",
    "outline",
    "list",
    "board",
    "noh",
    "marks",
    "registers",
    "help",
    "quit",
    "set rnu",
    "set nornu",
    "set nu",
    "set nonu",
];

const TOP_COMMANDS: &[&str] = &[
    "inbox", "backlog", "outline", "list", "board", "help", "noh", "marks", "quit",
];

const SPACE_HINTS: &[(&str, &str)] = &[
    ("1-5", "Switch view"),
    ("n", "Rel numbers"),
    ("y", "Yank ID"),
    ("?", "Key help"),
];

const G_HINTS: &[(&str, &str)] = &[
    ("g", "First item"),
    ("t", "Next view"),
    ("T", "Prev view"),
    ("?", "Key help"),
];

const Z_HINTS: &[(&str, &str)] = &[("z", "Center row"), ("t", "Top row"), ("b", "Bottom row")];
const LEFT_BRACKET_HINTS: &[(&str, &str)] = &[("[", "Prev section")];
const RIGHT_BRACKET_HINTS: &[(&str, &str)] = &[("]", "Next section")];
const MARK_SET_HINTS: &[(&str, &str)] = &[("a-z", "Set mark")];
const MARK_JUMP_HINTS: &[(&str, &str)] = &[("a-z", "Jump to mark"), ("'", "Previous jump")];
const RECORD_MACRO_HINTS: &[(&str, &str)] = &[("a-z", "Record macro")];
const PLAY_MACRO_HINTS: &[(&str, &str)] = &[("a-z", "Play macro"), ("@", "Repeat macro")];
const YANK_HINTS: &[(&str, &str)] = &[("y", "Yank title")];
const DRAFT_OPERATOR_HINTS: &[(&str, &str)] =
    &[("w", "Word"), ("iw", "Inner word"), ("$", "To end")];

pub const HELP_SECTIONS: &[(&str, &[(&str, &str)])] = &[
    (
        "Navigation",
        &[
            ("j / k / ↑ / ↓", "Move selection down / up"),
            ("5j / 12G", "Counted motion / jump to line"),
            ("gg / G", "Jump to first / last item"),
            ("Ctrl-d / Ctrl-u", "Half-page down / up"),
            ("Ctrl-f / Ctrl-b", "Full-page down / up"),
            ("H / M / L", "Viewport top / middle / bottom"),
            ("h / l", "Move across board columns"),
            ("{ / } / [[ / ]]", "Previous / next section"),
            ("zz / zt / zb", "Center / top / bottom scroll"),
        ],
    ),
    (
        "Views",
        &[
            ("Space 1-5", "Switch to view 1..5"),
            ("gt / gT", "Next / previous view"),
            ("2gt", "Switch to 2nd view"),
            (":inbox .. :board", "Switch view by name"),
        ],
    ),
    (
        "Search & Filter",
        &[
            ("/ or ?", "Live filter forward / backward"),
            ("↑ / ↓ / Ctrl-j / Ctrl-k", "Move selection while filtering"),
            ("Enter", "Keep filter and return to Normal"),
            ("n / N", "Next / previous search match"),
            ("* / #", "Search word under cursor"),
            ("Esc / :noh", "Clear search filter and highlights"),
        ],
    ),
    (
        "Visual & Yank",
        &[
            ("v / V", "Toggle Visual selection"),
            ("o", "Swap Visual anchor and cursor"),
            ("yy / Y", "Yank selected title(s)"),
            ("Space y", "Yank selected task ID"),
        ],
    ),
    (
        "Marks, Jumps & Macros",
        &[
            ("ma / 'a", "Set / jump to mark a-z"),
            (
                "Ctrl-o / Ctrl-i / ''",
                "Jump list back / forward / previous",
            ),
            ("qa .. q", "Record macro into register a-z"),
            ("@a / @@", "Play macro / repeat last macro"),
        ],
    ),
    (
        "Draft Modal Editing",
        &[
            ("i", "Enter Insert mode in draft"),
            ("Esc", "Switch from Insert to Draft Normal"),
            ("w / b / 0 / $ / f<c>", "Word, line, and char motions"),
            (
                "dw / ciw / x / ~",
                "Delete, change, remove char, toggle case",
            ),
            (
                "v (visual) / . (repeat)",
                "Visual select / repeat last edit",
            ),
            ("u / Ctrl-r", "Undo / redo draft edit"),
            ("Esc (in DRAFT)", "Discard draft and return to Normal"),
        ],
    ),
    (
        "Ex Commands (:)",
        &[
            (":42 / :$", "Jump to line 42 / last line"),
            (
                ":set rnu / nornu / nu",
                "Toggle relative or absolute numbers",
            ),
            (":marks / :reg", "Show marks / yank register"),
            (":help / F1 / Space ?", "Toggle keybinding help"),
            (":q", "Quit application"),
        ],
    ),
];

pub fn parse_ex_command(raw: &str) -> Result<ExCommand, String> {
    let command = strip_ex_prefix(raw);
    if command.is_empty() {
        return Err("Empty command".to_owned());
    }
    if command == "$" {
        return Ok(ExCommand::JumpToLastLine);
    }
    if command.bytes().all(|byte| byte.is_ascii_digit()) {
        return match command.parse::<usize>() {
            Ok(line) if line >= 1 => Ok(ExCommand::JumpToLine(line)),
            _ => Err("Unknown command".to_owned()),
        };
    }
    if let Some((verb, rest)) = command.split_once(char::is_whitespace)
        && matches!(verb, "set" | "se")
    {
        return parse_set_option(rest.trim());
    }

    match command {
        "in" | "inbox" => Ok(ExCommand::SelectView(BuiltInView::Inbox.index())),
        "ba" | "backlog" => Ok(ExCommand::SelectView(BuiltInView::Backlog.index())),
        "ou" | "outline" => Ok(ExCommand::SelectView(BuiltInView::Outline.index())),
        "li" | "list" => Ok(ExCommand::SelectView(BuiltInView::List.index())),
        "bo" | "board" => Ok(ExCommand::SelectView(BuiltInView::Board.index())),
        "noh" | "nohl" | "nohlsearch" => Ok(ExCommand::NoHighlight),
        "marks" => Ok(ExCommand::ShowMarks),
        "reg" | "registers" => Ok(ExCommand::ShowRegisters),
        "h" | "help" => Ok(ExCommand::ToggleHelp),
        "q" | "quit" | "qa" | "qa!" | "q!" => Ok(ExCommand::Quit),
        _ => Err("Unknown command".to_owned()),
    }
}

pub fn complete_ex_command(prefix: &str) -> Vec<&'static str> {
    let query = strip_ex_prefix(prefix).to_ascii_lowercase();
    if query.is_empty() {
        return TOP_COMMANDS.to_vec();
    }
    let mut commands: Vec<_> = ALL_COMMANDS
        .iter()
        .copied()
        .filter(|command| command.contains(&query))
        .collect();
    commands.sort_by_key(|command| !command.starts_with(&query));
    commands
}

pub fn which_key_hints(
    pending_keys: &str,
    mode: Mode,
) -> Option<&'static [(&'static str, &'static str)]> {
    let stripped = pending_keys.trim_start_matches(|ch: char| ch.is_ascii_digit());
    let normalized = if stripped == " " { "<Space>" } else { stripped };

    match (normalized, mode) {
        ("<Space>", _) => Some(SPACE_HINTS),
        ("g", _) => Some(G_HINTS),
        ("z", _) => Some(Z_HINTS),
        ("[", _) => Some(LEFT_BRACKET_HINTS),
        ("]", _) => Some(RIGHT_BRACKET_HINTS),
        ("m", _) => Some(MARK_SET_HINTS),
        ("'" | "`", _) => Some(MARK_JUMP_HINTS),
        ("q", _) => Some(RECORD_MACRO_HINTS),
        ("@", _) => Some(PLAY_MACRO_HINTS),
        ("y", Mode::Normal) => Some(YANK_HINTS),
        ("d" | "c", Mode::DraftNormal) => Some(DRAFT_OPERATOR_HINTS),
        _ => None,
    }
}

fn strip_ex_prefix(raw: &str) -> &str {
    let trimmed = raw.trim();
    trimmed.strip_prefix(':').map_or(trimmed, str::trim)
}

fn parse_set_option(opt: &str) -> Result<ExCommand, String> {
    match opt {
        "rnu" | "relativenumber" => Ok(ExCommand::SetRelativeNumbers(true)),
        "nornu" | "norelativenumber" => Ok(ExCommand::SetRelativeNumbers(false)),
        "nu" | "number" => Ok(ExCommand::SetLineNumbers(true)),
        "nonu" | "nonumber" => Ok(ExCommand::SetLineNumbers(false)),
        _ => Err(format!("Unknown option: {opt}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_ex_command_handles_views_lines_options_and_errors() {
        assert_eq!(parse_ex_command(""), Err("Empty command".to_owned()));
        assert_eq!(parse_ex_command("   :  "), Err("Empty command".to_owned()));

        assert_eq!(parse_ex_command(":$"), Ok(ExCommand::JumpToLastLine));
        assert_eq!(parse_ex_command("$"), Ok(ExCommand::JumpToLastLine));
        assert_eq!(parse_ex_command("42"), Ok(ExCommand::JumpToLine(42)));
        assert_eq!(parse_ex_command(":1"), Ok(ExCommand::JumpToLine(1)));
        assert_eq!(parse_ex_command("0"), Err("Unknown command".to_owned()));

        assert_eq!(
            parse_ex_command("in"),
            Ok(ExCommand::SelectView(BuiltInView::Inbox.index()))
        );
        assert_eq!(
            parse_ex_command(" :inbox "),
            Ok(ExCommand::SelectView(BuiltInView::Inbox.index()))
        );
        assert_eq!(
            parse_ex_command("ba"),
            Ok(ExCommand::SelectView(BuiltInView::Backlog.index()))
        );
        assert_eq!(
            parse_ex_command("backlog"),
            Ok(ExCommand::SelectView(BuiltInView::Backlog.index()))
        );
        assert_eq!(
            parse_ex_command("ou"),
            Ok(ExCommand::SelectView(BuiltInView::Outline.index()))
        );
        assert_eq!(
            parse_ex_command("outline"),
            Ok(ExCommand::SelectView(BuiltInView::Outline.index()))
        );
        assert_eq!(
            parse_ex_command("li"),
            Ok(ExCommand::SelectView(BuiltInView::List.index()))
        );
        assert_eq!(
            parse_ex_command("list"),
            Ok(ExCommand::SelectView(BuiltInView::List.index()))
        );
        assert_eq!(
            parse_ex_command("bo"),
            Ok(ExCommand::SelectView(BuiltInView::Board.index()))
        );
        assert_eq!(
            parse_ex_command("board"),
            Ok(ExCommand::SelectView(BuiltInView::Board.index()))
        );

        assert_eq!(parse_ex_command("noh"), Ok(ExCommand::NoHighlight));
        assert_eq!(parse_ex_command("nohl"), Ok(ExCommand::NoHighlight));
        assert_eq!(parse_ex_command("nohlsearch"), Ok(ExCommand::NoHighlight));
        assert_eq!(parse_ex_command("marks"), Ok(ExCommand::ShowMarks));
        assert_eq!(parse_ex_command("reg"), Ok(ExCommand::ShowRegisters));
        assert_eq!(parse_ex_command("registers"), Ok(ExCommand::ShowRegisters));
        assert_eq!(parse_ex_command("h"), Ok(ExCommand::ToggleHelp));
        assert_eq!(parse_ex_command("help"), Ok(ExCommand::ToggleHelp));
        for quit in ["q", "quit", "qa", "qa!", "q!"] {
            assert_eq!(parse_ex_command(quit), Ok(ExCommand::Quit));
        }

        assert_eq!(
            parse_ex_command("set rnu"),
            Ok(ExCommand::SetRelativeNumbers(true))
        );
        assert_eq!(
            parse_ex_command("se   relativenumber"),
            Ok(ExCommand::SetRelativeNumbers(true))
        );
        assert_eq!(
            parse_ex_command("set nornu"),
            Ok(ExCommand::SetRelativeNumbers(false))
        );
        assert_eq!(
            parse_ex_command("se norelativenumber"),
            Ok(ExCommand::SetRelativeNumbers(false))
        );
        assert_eq!(
            parse_ex_command("set nu"),
            Ok(ExCommand::SetLineNumbers(true))
        );
        assert_eq!(
            parse_ex_command("se number"),
            Ok(ExCommand::SetLineNumbers(true))
        );
        assert_eq!(
            parse_ex_command("set nonu"),
            Ok(ExCommand::SetLineNumbers(false))
        );
        assert_eq!(
            parse_ex_command("se nonumber"),
            Ok(ExCommand::SetLineNumbers(false))
        );
        assert_eq!(
            parse_ex_command("set wrap"),
            Err("Unknown option: wrap".to_owned())
        );
        assert_eq!(parse_ex_command("set"), Err("Unknown command".to_owned()));
        assert_eq!(
            parse_ex_command("nonsense"),
            Err("Unknown command".to_owned())
        );
    }

    #[test]
    fn complete_ex_command_searches_names_and_defaults_on_empty() {
        assert_eq!(
            complete_ex_command(""),
            vec![
                "inbox", "backlog", "outline", "list", "board", "help", "noh", "marks", "quit"
            ]
        );
        assert_eq!(complete_ex_command("   "), complete_ex_command(""));
        assert_eq!(complete_ex_command("B"), vec!["backlog", "board", "inbox"]);
        assert_eq!(
            complete_ex_command("SET N"),
            vec!["set nornu", "set nu", "set nonu"]
        );
        assert_eq!(complete_ex_command(" :reg "), vec!["registers"]);
        assert_eq!(complete_ex_command(":ISTER"), vec!["registers"]);
        assert!(complete_ex_command("zzz").is_empty());
    }

    #[test]
    fn which_key_hints_handles_counts_space_normalization_and_modes() {
        assert_eq!(
            which_key_hints(" ", Mode::Normal),
            which_key_hints("<Space>", Mode::Normal)
        );
        assert_eq!(
            which_key_hints("2 ", Mode::Normal),
            which_key_hints("2<Space>", Mode::Normal)
        );
        assert_eq!(
            which_key_hints("3g", Mode::Normal),
            Some(
                &[
                    ("g", "First item"),
                    ("t", "Next view"),
                    ("T", "Prev view"),
                    ("?", "Key help"),
                ][..]
            )
        );
        assert_eq!(
            which_key_hints("z", Mode::Normal),
            Some(&[("z", "Center row"), ("t", "Top row"), ("b", "Bottom row")][..])
        );
        assert_eq!(
            which_key_hints("[", Mode::Normal),
            Some(&[("[", "Prev section")][..])
        );
        assert_eq!(
            which_key_hints("]", Mode::Normal),
            Some(&[("]", "Next section")][..])
        );
        assert_eq!(
            which_key_hints("m", Mode::Normal),
            Some(&[("a-z", "Set mark")][..])
        );
        assert_eq!(
            which_key_hints("'", Mode::Normal),
            which_key_hints("`", Mode::Normal)
        );
        assert_eq!(
            which_key_hints("q", Mode::Normal),
            Some(&[("a-z", "Record macro")][..])
        );
        assert_eq!(
            which_key_hints("@", Mode::Normal),
            Some(&[("a-z", "Play macro"), ("@", "Repeat macro")][..])
        );

        assert_eq!(
            which_key_hints("y", Mode::Normal),
            Some(&[("y", "Yank title")][..])
        );
        assert_eq!(which_key_hints("y", Mode::DraftNormal), None);

        assert_eq!(
            which_key_hints("3d", Mode::DraftNormal),
            which_key_hints("c", Mode::DraftNormal)
        );
        assert_eq!(which_key_hints("d", Mode::Normal), None);
        assert_eq!(which_key_hints("c", Mode::Normal), None);

        assert_eq!(which_key_hints("", Mode::Normal), None);
        assert_eq!(which_key_hints("12", Mode::Normal), None);
        assert_eq!(which_key_hints("x", Mode::Normal), None);
    }
}
