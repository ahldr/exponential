use std::borrow::Cow;
use std::collections::BTreeMap;

pub enum HelpKeys {
    Navigation(&'static [(&'static str, &'static str)]),
    Fixed(&'static str),
}

impl HelpKeys {
    pub fn display(&self, mappings: &BTreeMap<String, String>) -> Option<Cow<'static, str>> {
        match self {
            Self::Fixed(label) => Some(Cow::Borrowed(label)),
            Self::Navigation(sequences) => {
                navigation_shortcuts(sequences, mappings).map(Cow::Owned)
            }
        }
    }
}

pub fn navigation_shortcuts(
    sequences: &[(&str, &str)],
    mappings: &BTreeMap<String, String>,
) -> Option<String> {
    let mut shortcuts = Vec::new();
    for (first, continuation) in sequences {
        if !mappings.contains_key(*first) {
            shortcuts.push(format!("{}{continuation}", display_key(first)));
        }
        for (key, target) in mappings {
            if target == *first {
                shortcuts.push(format!("{}{continuation}", display_key(key)));
            }
        }
    }
    (!shortcuts.is_empty()).then(|| shortcuts.join(" / "))
}

pub fn display_key(key: &str) -> Cow<'_, str> {
    let label = match key {
        "<CR>" => "Enter",
        "<Esc>" => "Esc",
        "<Space>" => "Space",
        "<Up>" => "↑",
        "<Down>" => "↓",
        "<Left>" => "←",
        "<Right>" => "→",
        "<F1>" => "F1",
        "<lt>" => "<",
        other => other,
    };
    if let Some(ctrl) = key
        .strip_prefix("<C-")
        .and_then(|key| key.strip_suffix('>'))
    {
        return Cow::Owned(format!("Ctrl-{ctrl}"));
    }
    Cow::Borrowed(label)
}

use HelpKeys::{Fixed, Navigation};

type HelpSection = (&'static str, &'static [(HelpKeys, &'static str)]);

pub const HELP_SECTIONS: &[HelpSection] = &[
    (
        "Navigation",
        &[
            (Fixed("Count + motion"), "Repeat the motion"),
            (
                Navigation(&[("j", ""), ("<Down>", "")]),
                "Move selection down",
            ),
            (Navigation(&[("k", ""), ("<Up>", "")]), "Move selection up"),
            (Navigation(&[("g", "g")]), "Jump to first item"),
            (
                Navigation(&[("G", "")]),
                "Jump to last item or to the line given by a count",
            ),
            (Navigation(&[("<C-d>", "")]), "Half-page down"),
            (Navigation(&[("<C-u>", "")]), "Half-page up"),
            (Navigation(&[("<C-f>", "")]), "Full-page down"),
            (Navigation(&[("<C-b>", "")]), "Full-page up"),
            (Navigation(&[("H", "")]), "Viewport top"),
            (Navigation(&[("M", "")]), "Viewport middle"),
            (Navigation(&[("L", "")]), "Viewport bottom"),
            (
                Navigation(&[("h", ""), ("<Left>", "")]),
                "Move left across board columns",
            ),
            (
                Navigation(&[("l", ""), ("<Right>", "")]),
                "Move right across board columns",
            ),
            (Navigation(&[("{", ""), ("[", "[")]), "Previous section"),
            (Navigation(&[("}", ""), ("]", "]")]), "Next section"),
            (Navigation(&[("z", "z")]), "Center row in viewport"),
            (Navigation(&[("z", "t")]), "Scroll row to top"),
            (Navigation(&[("z", "b")]), "Scroll row to bottom"),
        ],
    ),
    (
        "Views",
        &[
            (Navigation(&[("<Space>", " 1–5")]), "Switch to view 1–5"),
            (
                Navigation(&[("g", "t")]),
                "Next view or view given by a count",
            ),
            (Navigation(&[("g", "T")]), "Previous view"),
            (Fixed(":inbox … :board"), "Switch view by name"),
        ],
    ),
    (
        "Search & Filter",
        &[
            (Navigation(&[("/", "")]), "Live filter forward"),
            (Navigation(&[("?", "")]), "Live filter backward"),
            (
                Fixed("↑ / ↓ / Ctrl-j / Ctrl-k"),
                "Move selection while filtering",
            ),
            (Fixed("Enter"), "Keep filter and return to Normal"),
            (Navigation(&[("n", "")]), "Next search match"),
            (Navigation(&[("N", "")]), "Previous search match"),
            (
                Navigation(&[("*", "")]),
                "Search forward for word under cursor",
            ),
            (
                Navigation(&[("#", "")]),
                "Search backward for word under cursor",
            ),
            (Fixed("Esc / :noh"), "Clear search filter and highlights"),
        ],
    ),
    (
        "Visual & Yank",
        &[
            (
                Navigation(&[("v", ""), ("V", "")]),
                "Toggle Visual selection",
            ),
            (Navigation(&[("o", "")]), "Swap Visual anchor and cursor"),
            (
                Navigation(&[("y", "y"), ("Y", "")]),
                "Yank selected title(s) in Normal",
            ),
            (
                Navigation(&[("y", ""), ("Y", "")]),
                "Yank selected titles in Visual",
            ),
            (Navigation(&[("<Space>", " y")]), "Yank selected task ID"),
        ],
    ),
    (
        "Marks, Jumps & Macros",
        &[
            (Navigation(&[("m", "a")]), "Set mark a (a–z)"),
            (
                Navigation(&[("'", "a"), ("`", "a")]),
                "Jump to mark a (a–z)",
            ),
            (Navigation(&[("<C-o>", "")]), "Jump back in list"),
            (Navigation(&[("<C-i>", "")]), "Jump forward in list"),
            (Navigation(&[("'", "'")]), "Return to previous jump"),
            (
                Navigation(&[("q", "a")]),
                "Record macro into register a (a–z)",
            ),
            (Navigation(&[("q", "")]), "Stop macro recording"),
            (
                Navigation(&[("@", "a")]),
                "Play macro from register a (a–z)",
            ),
            (Navigation(&[("@", "@")]), "Repeat last macro"),
        ],
    ),
    (
        "Title Editing",
        &[
            (Navigation(&[("i", "")]), "Edit selected title from start"),
            (Navigation(&[("a", "")]), "Edit selected title from end"),
            (Fixed("i / a"), "Re-enter Insert for title edit"),
            (Fixed("Enter"), "Save title from Insert or Draft Normal"),
            (Fixed("Esc"), "Switch from Insert to Draft Normal"),
            (
                Fixed("w / b / 0 / $ / f<c>"),
                "Word, line, and char motions",
            ),
            (
                Fixed("dw / ciw / x / ~"),
                "Delete, change, remove char, toggle case",
            ),
            (
                Fixed("v (visual) / . (repeat)"),
                "Visual select / repeat last edit",
            ),
            (Fixed("u / Ctrl-r"), "Undo / redo draft edit"),
            (Fixed("Esc (in DRAFT)"), "Cancel title edit without writing"),
        ],
    ),
    (
        "Ex Commands (:)",
        &[
            (Fixed(":42 / :$"), "Jump to line 42 / last line"),
            (
                Fixed(":set rnu / nornu / nu"),
                "Toggle relative or absolute numbers",
            ),
            (Fixed(":marks / :reg"), "Show marks / yank register"),
            (
                Fixed(":map x j / :unmap x"),
                "Remap / remove a navigation key",
            ),
            (Fixed(":reload"), "Reload vault files from disk"),
            (Fixed(":help"), "Toggle keybinding help"),
            (
                Navigation(&[("<F1>", ""), ("<Space>", " ?"), ("g", "?")]),
                "Open keybinding help",
            ),
            (Fixed(":q"), "Quit application"),
        ],
    ),
];
