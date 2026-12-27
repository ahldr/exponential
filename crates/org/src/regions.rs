use crate::Text;

#[derive(Clone, Copy)]
pub(crate) enum Region<'a> {
    Line(Text<'a>),
    Drawer {
        source: Text<'a>,
        name: &'a str,
        body: Text<'a>,
    },
    Unclosed(Text<'a>),
    Opaque,
}

pub(crate) fn regions(source: Text<'_>) -> impl Iterator<Item = Region<'_>> {
    let mut lines = source.lines();
    std::iter::from_fn(move || {
        let (full, line) = lines.next()?;
        if local_variables(line.value) {
            lines.by_ref().for_each(drop);
            return Some(Region::Opaque);
        }
        if let Some(block) = Block::opening(line) {
            return Some(if skip_block(block, &mut lines) {
                Region::Opaque
            } else {
                Region::Unclosed(line)
            });
        }
        if let Some(name) = drawer_name(line) {
            if name.eq_ignore_ascii_case("END") {
                return Some(Region::Opaque);
            }
            while let Some((closing, inside)) = lines.next() {
                if drawer_name(inside).is_some_and(|name| name.eq_ignore_ascii_case("END")) {
                    let body_start = full.span().end - source.start;
                    return Some(Region::Drawer {
                        source: source
                            .slice(full.start - source.start..closing.span().end - source.start),
                        name,
                        body: source.slice(body_start..closing.start - source.start),
                    });
                }
                if let Some(block) = Block::opening(inside)
                    && !skip_block(block, &mut lines)
                {
                    return Some(Region::Unclosed(inside));
                }
            }
            return Some(Region::Unclosed(line));
        }
        Some(Region::Line(line))
    })
}

pub(crate) fn non_literal_lines(source: Text<'_>) -> impl Iterator<Item = Text<'_>> {
    let mut lines = source.lines();
    let mut open_blocks: Vec<Block<'_>> = Vec::new();
    std::iter::from_fn(move || {
        loop {
            let (_, line) = lines.next()?;
            if open_blocks.is_empty() && local_variables(line.value) {
                lines.by_ref().for_each(drop);
                return None;
            }
            if open_blocks.last().is_some_and(|top| top.closes(line)) {
                open_blocks.pop();
                continue;
            }
            if let Some(block) = Block::opening(line) {
                if block.literal() || matches!(block, Block::Dynamic) {
                    if !skip_block(block, &mut lines) {
                        lines.by_ref().for_each(drop);
                        return None;
                    }
                } else {
                    open_blocks.push(block);
                }
                continue;
            }
            if open_blocks.is_empty()
                && let Some(name) = drawer_name(line)
            {
                if name.eq_ignore_ascii_case("END") {
                    continue;
                }
                if !skip_drawer(&mut lines) {
                    lines.by_ref().for_each(drop);
                    return None;
                }
                continue;
            }
            return Some(line);
        }
    })
}

pub(crate) fn local_variables_start(source: Text<'_>) -> Option<usize> {
    let mut lines = source.lines();
    while let Some((full, line)) = lines.next() {
        if local_variables(line.value) {
            return Some(full.span().start);
        }
        if let Some(block) = Block::opening(line) {
            if !skip_block(block, &mut lines) {
                return None;
            }
            continue;
        }
        if let Some(name) = drawer_name(line) {
            if name.eq_ignore_ascii_case("END") {
                continue;
            }
            if !skip_drawer(&mut lines) {
                return None;
            }
        }
    }
    None
}

pub(crate) fn local_variables(line: &str) -> bool {
    let line = line.trim_start_matches([' ', '\t']);
    let line = line.strip_prefix('#').map_or(line, str::trim_start);
    line.trim_end().eq_ignore_ascii_case("Local Variables:")
}

fn drawer_name(line: Text<'_>) -> Option<&str> {
    let name = line.trim().value.strip_prefix(':')?.strip_suffix(':')?;
    (!name.is_empty()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')))
    .then_some(name)
}

#[derive(Clone, Copy)]
enum Block<'a> {
    Named(&'a str),
    Dynamic,
}

impl<'a> Block<'a> {
    fn opening(line: Text<'a>) -> Option<Self> {
        let word = line.trim_start().word().value.strip_prefix("#+")?;
        if word.eq_ignore_ascii_case("BEGIN:") {
            return Some(Self::Dynamic);
        }
        let prefix = word.get(..6)?;
        let name = &word[6..];
        (prefix.eq_ignore_ascii_case("BEGIN_") && !name.is_empty()).then_some(Self::Named(name))
    }

    fn closes(self, line: Text<'_>) -> bool {
        let Some(end) = line.trim().value.strip_prefix("#+") else {
            return false;
        };
        match self {
            Self::Dynamic => end.eq_ignore_ascii_case("END:"),
            Self::Named(name) => {
                end.get(..4)
                    .is_some_and(|prefix| prefix.eq_ignore_ascii_case("END_"))
                    && end[4..].eq_ignore_ascii_case(name)
            }
        }
    }

    fn literal(self) -> bool {
        matches!(self, Self::Named(name) if ["SRC", "EXAMPLE", "EXPORT", "COMMENT", "VERSE"]
            .iter().any(|kind| name.eq_ignore_ascii_case(kind)))
    }
}

fn skip_drawer<'a>(lines: &mut impl Iterator<Item = (Text<'a>, Text<'a>)>) -> bool {
    while let Some((_, inside)) = lines.next() {
        if drawer_name(inside).is_some_and(|name| name.eq_ignore_ascii_case("END")) {
            return true;
        }
        if let Some(block) = Block::opening(inside)
            && !skip_block(block, lines)
        {
            return false;
        }
    }
    false
}

fn skip_block<'a>(
    block: Block<'a>,
    lines: &mut impl Iterator<Item = (Text<'a>, Text<'a>)>,
) -> bool {
    let mut open = vec![block];
    for (_, line) in lines {
        let Some(current) = open.last().copied() else {
            break;
        };
        if current.closes(line) {
            open.pop();
            if open.is_empty() {
                return true;
            }
        } else if !current.literal()
            && let Some(nested) = Block::opening(line)
        {
            open.push(nested);
        }
    }
    false
}
