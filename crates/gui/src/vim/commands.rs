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
    Reload,
    Quit,
    Map { lhs: String, rhs: String },
    Unmap { lhs: String },
}

const ALL_COMMANDS: &[&str] = &[
    "inbox",
    "backlog",
    "outline",
    "list",
    "board",
    "reload",
    "noh",
    "marks",
    "registers",
    "help",
    "quit",
    "map",
    "unmap",
    "set rnu",
    "set nornu",
    "set nu",
    "set nonu",
];

const TOP_COMMANDS: &[&str] = &[
    "inbox", "backlog", "outline", "list", "board", "reload", "help", "noh", "marks", "quit",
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

    if let Some(rest) = command.strip_prefix("map ") {
        let Some((lhs, rhs)) = rest.split_once(char::is_whitespace) else {
            return Err("Usage: map {key} {key}".to_owned());
        };
        let lhs = canonical_mapping_key(lhs.trim())?;
        let rhs = canonical_mapping_key(rhs.trim())?;
        if matches!(lhs.as_bytes(), [b'1'..=b'9']) {
            return Err("Keys 1–9 are reserved for counts".to_owned());
        }
        if [lhs.as_str(), rhs.as_str()]
            .iter()
            .any(|key| matches!(*key, ":" | "<Esc>"))
        {
            return Err("Cannot remap command or cancel keys".to_owned());
        }
        return Ok(ExCommand::Map { lhs, rhs });
    }
    if let Some(lhs) = command.strip_prefix("unmap ") {
        let lhs = lhs.trim();
        let lhs = canonical_mapping_key(lhs.trim())?;
        return Ok(ExCommand::Unmap { lhs });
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
        "reload" => Ok(ExCommand::Reload),
        "q" | "quit" | "qa" | "qa!" | "q!" => Ok(ExCommand::Quit),
        _ => Err("Unknown command".to_owned()),
    }
}

fn canonical_mapping_key(key: &str) -> Result<String, String> {
    let canonical = match key {
        "<lt>" | "<" => "<lt>",
        "<Esc>" | "<ESC>" => "<Esc>",
        "<CR>" => "<CR>",
        "<Space>" => "<Space>",
        _ if key.chars().count() == 1 && !key.chars().next().unwrap().is_control() => key,
        _ => return Err("Mappings require one printable key or supported key token".to_owned()),
    };
    Ok(canonical.to_owned())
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
        assert_eq!(parse_ex_command("reload"), Ok(ExCommand::Reload));
        assert_eq!(parse_ex_command(":reload"), Ok(ExCommand::Reload));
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
            parse_ex_command("map x j"),
            Ok(ExCommand::Map {
                lhs: "x".into(),
                rhs: "j".into()
            })
        );
        assert_eq!(
            parse_ex_command("unmap x"),
            Ok(ExCommand::Unmap { lhs: "x".into() })
        );
        assert!(parse_ex_command("map x").is_err());
        assert!(parse_ex_command("map x two keys").is_err());
        assert!(parse_ex_command("map x j k").is_err());
        assert!(parse_ex_command("map : j").is_err());
        assert!(parse_ex_command("map <Esc> j").is_err());
        assert!(parse_ex_command("map x :").is_err());
        assert!(parse_ex_command("map x <Esc>").is_err());
        assert_eq!(
            parse_ex_command("map < j").unwrap(),
            ExCommand::Map {
                lhs: "<lt>".into(),
                rhs: "j".into()
            }
        );
        assert_eq!(
            parse_ex_command("map x <").unwrap(),
            ExCommand::Map {
                lhs: "x".into(),
                rhs: "<lt>".into()
            }
        );
        assert!(parse_ex_command("map xx j").is_err());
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
                "inbox", "backlog", "outline", "list", "board", "reload", "help", "noh", "marks",
                "quit"
            ]
        );
        assert_eq!(complete_ex_command("   "), complete_ex_command(""));
        assert_eq!(complete_ex_command("B"), vec!["backlog", "board", "inbox"]);
        assert_eq!(
            complete_ex_command("SET N"),
            vec!["set nornu", "set nu", "set nonu"]
        );
        assert_eq!(complete_ex_command(" :reg "), vec!["registers"]);
        assert_eq!(complete_ex_command("re"), vec!["reload", "registers"]);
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
