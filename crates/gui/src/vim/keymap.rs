use eframe::egui::{Event, ImeEvent, Key, Modifiers};

use super::types::VimKey;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ImeGate {
    composing: bool,
    composition_event: bool,
}

impl ImeGate {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn update(&mut self, events: &[Event]) -> bool {
        let was_composing = self.composing;
        self.composition_event = false;
        for event in events {
            if matches!(event, Event::Ime(_)) {
                self.composition_event = true;
            }
            match event {
                Event::Ime(ImeEvent::Preedit(text)) => {
                    self.composing = !text.is_empty();
                }
                Event::Ime(ImeEvent::Commit(_) | ImeEvent::Disabled) => {
                    self.composing = false;
                }
                _ => {}
            }
        }
        was_composing || self.composing || self.composition_event
    }

    pub fn is_active(&self) -> bool {
        self.composing || self.composition_event
    }
}

pub fn translate_events(events: &[Event]) -> Vec<VimKey> {
    let mut keys = Vec::new();
    let mut consumed = vec![false; events.len()];

    for (index, event) in events.iter().enumerate() {
        if consumed[index] {
            continue;
        }
        match event {
            Event::Key {
                key,
                pressed: true,
                modifiers,
                ..
            } => {
                if is_ignored_modifier(*modifiers) {
                    continue;
                }
                if modifiers.ctrl {
                    if let Some(vim_key) = translate_ctrl_key(*key) {
                        keys.push(vim_key);
                    }
                    continue;
                }
                if let Some(vim_key) = translate_special_key(*key, *modifiers) {
                    keys.push(vim_key);
                    continue;
                }
                if let Some(vim_key) = translate_printable_key(*key, *modifiers) {
                    if let Some(text_index) =
                        find_matching_text(events, &consumed, index + 1, &vim_key)
                    {
                        consumed[text_index] = true;
                    }
                    keys.push(vim_key);
                }
            }
            Event::Text(text) => {
                if let Some(single) = single_text_key(text)
                    && let Some(key_index) =
                        find_matching_printable_key(events, &consumed, index + 1, &single)
                {
                    consumed[key_index] = true;
                }
                keys.extend(text.chars().filter_map(translate_text_char));
            }
            _ => {}
        }
    }

    keys
}

fn is_ignored_modifier(modifiers: Modifiers) -> bool {
    modifiers.mac_cmd || modifiers.alt || (modifiers.command && !modifiers.ctrl)
}

fn find_matching_text(
    events: &[Event],
    consumed: &[bool],
    start: usize,
    expected: &VimKey,
) -> Option<usize> {
    events.iter().enumerate().skip(start).find_map(|(idx, ev)| {
        if consumed[idx] {
            return None;
        }
        let Event::Text(text) = ev else {
            return None;
        };
        (single_text_key(text).as_ref() == Some(expected)).then_some(idx)
    })
}

fn find_matching_printable_key(
    events: &[Event],
    consumed: &[bool],
    start: usize,
    expected: &VimKey,
) -> Option<usize> {
    events.iter().enumerate().skip(start).find_map(|(idx, ev)| {
        if consumed[idx] {
            return None;
        }
        let Event::Key {
            key,
            pressed: true,
            modifiers,
            ..
        } = ev
        else {
            return None;
        };
        if is_ignored_modifier(*modifiers) || modifiers.ctrl {
            return None;
        }
        (translate_printable_key(*key, *modifiers).as_ref() == Some(expected)).then_some(idx)
    })
}

fn single_text_key(text: &str) -> Option<VimKey> {
    let mut keys = text.chars().filter_map(translate_text_char);
    let first = keys.next()?;
    keys.next().is_none().then_some(first)
}

fn translate_text_char(ch: char) -> Option<VimKey> {
    if ch.is_control() {
        return None;
    }
    Some(match ch {
        '<' => VimKey::new("<lt>"),
        ' ' => VimKey::new("<Space>"),
        other => VimKey::new(other.to_string()),
    })
}

fn translate_ctrl_key(key: Key) -> Option<VimKey> {
    let notation = match key {
        Key::A => "<C-a>",
        Key::B => "<C-b>",
        Key::C => "<C-c>",
        Key::D => "<C-d>",
        Key::E => "<C-e>",
        Key::F => "<C-f>",
        Key::G => "<C-g>",
        Key::H => "<C-h>",
        Key::I => "<C-i>",
        Key::J => "<C-j>",
        Key::K => "<C-k>",
        Key::L => "<C-l>",
        Key::M => "<C-m>",
        Key::N => "<C-n>",
        Key::O => "<C-o>",
        Key::P => "<C-p>",
        Key::Q => "<C-q>",
        Key::R => "<C-r>",
        Key::S => "<C-s>",
        Key::T => "<C-t>",
        Key::U => "<C-u>",
        Key::V => "<C-v>",
        Key::W => "<C-w>",
        Key::X => "<C-x>",
        Key::Y => "<C-y>",
        Key::Z => "<C-z>",
        _ => return None,
    };
    Some(VimKey::new(notation))
}

fn translate_special_key(key: Key, modifiers: Modifiers) -> Option<VimKey> {
    let notation = match key {
        Key::Escape => "<Esc>",
        Key::Enter => "<CR>",
        Key::Backspace => "<BS>",
        Key::Delete => "<Del>",
        Key::Tab if modifiers.shift => "<S-Tab>",
        Key::Tab => "<Tab>",
        Key::ArrowUp => "<Up>",
        Key::ArrowDown => "<Down>",
        Key::ArrowLeft => "<Left>",
        Key::ArrowRight => "<Right>",
        Key::PageUp => "<PageUp>",
        Key::PageDown => "<PageDown>",
        Key::Home => "<Home>",
        Key::End => "<End>",
        Key::F1 => "<F1>",
        _ => return None,
    };
    Some(VimKey::new(notation))
}

fn translate_printable_key(key: Key, modifiers: Modifiers) -> Option<VimKey> {
    let shift = modifiers.shift;
    let notation = match key {
        Key::Space => "<Space>",
        Key::A => shifted(shift, "a", "A"),
        Key::B => shifted(shift, "b", "B"),
        Key::C => shifted(shift, "c", "C"),
        Key::D => shifted(shift, "d", "D"),
        Key::E => shifted(shift, "e", "E"),
        Key::F => shifted(shift, "f", "F"),
        Key::G => shifted(shift, "g", "G"),
        Key::H => shifted(shift, "h", "H"),
        Key::I => shifted(shift, "i", "I"),
        Key::J => shifted(shift, "j", "J"),
        Key::K => shifted(shift, "k", "K"),
        Key::L => shifted(shift, "l", "L"),
        Key::M => shifted(shift, "m", "M"),
        Key::N => shifted(shift, "n", "N"),
        Key::O => shifted(shift, "o", "O"),
        Key::P => shifted(shift, "p", "P"),
        Key::Q => shifted(shift, "q", "Q"),
        Key::R => shifted(shift, "r", "R"),
        Key::S => shifted(shift, "s", "S"),
        Key::T => shifted(shift, "t", "T"),
        Key::U => shifted(shift, "u", "U"),
        Key::V => shifted(shift, "v", "V"),
        Key::W => shifted(shift, "w", "W"),
        Key::X => shifted(shift, "x", "X"),
        Key::Y => shifted(shift, "y", "Y"),
        Key::Z => shifted(shift, "z", "Z"),
        Key::Num0 => shifted(shift, "0", ")"),
        Key::Num1 => shifted(shift, "1", "!"),
        Key::Num2 => shifted(shift, "2", "@"),
        Key::Num3 => shifted(shift, "3", "#"),
        Key::Num4 => shifted(shift, "4", "$"),
        Key::Num5 => shifted(shift, "5", "%"),
        Key::Num6 => shifted(shift, "6", "^"),
        Key::Num7 => shifted(shift, "7", "&"),
        Key::Num8 => shifted(shift, "8", "*"),
        Key::Num9 => shifted(shift, "9", "("),
        Key::Colon => ":",
        Key::Semicolon => shifted(shift, ";", ":"),
        Key::Slash => shifted(shift, "/", "?"),
        Key::Questionmark => "?",
        Key::Exclamationmark => "!",
        Key::Comma => shifted(shift, ",", "<lt>"),
        Key::Period => shifted(shift, ".", ">"),
        Key::Backslash => shifted(shift, "\\", "|"),
        Key::Pipe => "|",
        Key::OpenBracket => shifted(shift, "[", "{"),
        Key::CloseBracket => shifted(shift, "]", "}"),
        Key::OpenCurlyBracket => "{",
        Key::CloseCurlyBracket => "}",
        Key::Backtick => shifted(shift, "`", "~"),
        Key::Minus => shifted(shift, "-", "_"),
        Key::Equals => shifted(shift, "=", "+"),
        Key::Plus => "+",
        Key::Quote => shifted(shift, "'", "\""),
        _ => return None,
    };
    Some(VimKey::new(notation))
}

const fn shifted(shift: bool, lower: &'static str, upper: &'static str) -> &'static str {
    if shift { upper } else { lower }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key_event(key: Key, modifiers: Modifiers) -> Event {
        Event::Key {
            key,
            physical_key: Some(key),
            pressed: true,
            repeat: false,
            modifiers,
        }
    }

    fn released_key_event(key: Key) -> Event {
        Event::Key {
            key,
            physical_key: Some(key),
            pressed: false,
            repeat: false,
            modifiers: Modifiers::NONE,
        }
    }

    fn key_strings(events: &[Event]) -> Vec<String> {
        translate_events(events).into_iter().map(|k| k.0).collect()
    }

    #[test]
    fn deduplicates_paired_key_and_text_events() {
        let shift = Modifiers {
            shift: true,
            ..Default::default()
        };

        assert_eq!(
            key_strings(&[key_event(Key::J, Modifiers::NONE), Event::Text("j".into())]),
            ["j"]
        );
        assert_eq!(
            key_strings(&[key_event(Key::G, shift), Event::Text("G".into())]),
            ["G"]
        );
        assert_eq!(
            key_strings(&[key_event(Key::Colon, shift), Event::Text(":".into())]),
            [":"]
        );
        assert_eq!(
            key_strings(&[key_event(Key::Semicolon, shift), Event::Text(":".into())]),
            [":"]
        );
        assert_eq!(
            key_strings(&[key_event(Key::Slash, shift), Event::Text("?".into())]),
            ["?"]
        );
        assert_eq!(
            key_strings(&[
                key_event(Key::Space, Modifiers::NONE),
                Event::Text(" ".into())
            ]),
            ["<Space>"]
        );
        assert_eq!(
            key_strings(&[
                Event::Text("j".into()),
                key_event(Key::J, Modifiers::NONE),
                key_event(Key::J, Modifiers::NONE),
                Event::Text("j".into()),
            ]),
            ["j", "j"]
        );
    }

    #[test]
    fn translates_synthetic_key_only_events() {
        let shift = Modifiers {
            shift: true,
            ..Default::default()
        };
        let ctrl = Modifiers {
            ctrl: true,
            ..Default::default()
        };
        let linux_ctrl = Modifiers {
            ctrl: true,
            command: true,
            ..Default::default()
        };

        let events = [
            key_event(Key::G, shift),
            key_event(Key::Colon, Modifiers::NONE),
            key_event(Key::Semicolon, shift),
            key_event(Key::Slash, shift),
            key_event(Key::Num5, shift),
            key_event(Key::D, ctrl),
            key_event(Key::U, linux_ctrl),
            key_event(Key::Tab, shift),
            key_event(Key::Escape, Modifiers::NONE),
            released_key_event(Key::J),
        ];

        assert_eq!(
            key_strings(&events),
            [
                "G", ":", ":", "?", "%", "<C-d>", "<C-u>", "<S-Tab>", "<Esc>"
            ]
        );
    }

    #[test]
    fn translates_extended_vim_punctuation_and_f1() {
        let shift = Modifiers {
            shift: true,
            ..Default::default()
        };

        let synthetic = [
            key_event(Key::OpenBracket, shift),
            key_event(Key::CloseBracket, shift),
            key_event(Key::OpenBracket, Modifiers::NONE),
            key_event(Key::CloseBracket, Modifiers::NONE),
            key_event(Key::Num8, shift),
            key_event(Key::Num3, shift),
            key_event(Key::Num2, shift),
            key_event(Key::Num4, shift),
            key_event(Key::Num6, shift),
            key_event(Key::F1, Modifiers::NONE),
            key_event(Key::Quote, Modifiers::NONE),
            key_event(Key::Quote, shift),
            key_event(Key::Backtick, Modifiers::NONE),
            key_event(Key::Backtick, shift),
            key_event(Key::Period, Modifiers::NONE),
            key_event(Key::Period, shift),
            key_event(Key::Comma, Modifiers::NONE),
            key_event(Key::Comma, shift),
        ];

        assert_eq!(
            key_strings(&synthetic),
            [
                "{", "}", "[", "]", "*", "#", "@", "$", "^", "<F1>", "'", "\"", "`", "~", ".", ">",
                ",", "<lt>",
            ]
        );

        let paired = [
            key_event(Key::OpenBracket, shift),
            Event::Text("{".into()),
            key_event(Key::CloseBracket, shift),
            Event::Text("}".into()),
            key_event(Key::OpenBracket, Modifiers::NONE),
            Event::Text("[".into()),
            key_event(Key::CloseBracket, Modifiers::NONE),
            Event::Text("]".into()),
            key_event(Key::Num8, shift),
            Event::Text("*".into()),
            key_event(Key::Num3, shift),
            Event::Text("#".into()),
            key_event(Key::Quote, Modifiers::NONE),
            Event::Text("'".into()),
            key_event(Key::Comma, shift),
            Event::Text("<".into()),
        ];

        assert_eq!(
            key_strings(&paired),
            ["{", "}", "[", "]", "*", "#", "'", "<lt>"]
        );
    }

    #[test]
    fn escapes_literal_angle_bracket_and_space_in_text() {
        assert_eq!(
            key_strings(&[Event::Text("< ".into())]),
            ["<lt>", "<Space>"]
        );
    }

    #[test]
    fn ignores_mac_cmd_and_alt_chords() {
        let mac_cmd = Modifiers {
            mac_cmd: true,
            command: true,
            ..Default::default()
        };
        let alt = Modifiers {
            alt: true,
            ..Default::default()
        };

        assert!(translate_events(&[key_event(Key::J, mac_cmd), key_event(Key::K, alt)]).is_empty());
    }

    #[test]
    fn ime_gate_suppresses_preedit_and_commit_frames_then_clears() {
        let mut gate = ImeGate::new();
        assert!(!gate.is_active());
        assert!(!gate.update(&[]));

        assert!(gate.update(&[Event::Ime(ImeEvent::Preedit("ni".into()))]));
        assert!(gate.is_active());

        assert!(gate.update(&[key_event(Key::Escape, Modifiers::NONE)]));
        assert!(gate.is_active());

        assert!(gate.update(&[Event::Ime(ImeEvent::Commit("你".into()))]));
        assert!(gate.is_active());

        assert!(!gate.update(&[key_event(Key::J, Modifiers::NONE)]));
        assert!(!gate.is_active());
    }
}
