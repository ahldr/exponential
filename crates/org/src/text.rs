use std::ops::Range;

/// A borrowed source slice and its half-open UTF-8 byte range.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Text<'a> {
    pub(crate) start: usize,
    pub(crate) value: &'a str,
}

impl<'a> Text<'a> {
    pub fn as_str(self) -> &'a str {
        self.value
    }

    pub fn span(self) -> Range<usize> {
        self.start..self.start + self.value.len()
    }

    pub(crate) fn slice(self, range: Range<usize>) -> Self {
        Self {
            start: self.start + range.start,
            value: &self.value[range],
        }
    }

    pub(crate) fn tail(self, start: usize) -> Self {
        self.slice(start..self.value.len())
    }

    pub(crate) fn trim_start(self) -> Self {
        let trimmed = self.value.trim_start_matches([' ', '\t']);
        self.tail(self.value.len() - trimmed.len())
    }

    pub(crate) fn trim(self) -> Self {
        let start = self.trim_start();
        start.slice(0..start.value.trim_end_matches([' ', '\t']).len())
    }

    pub(crate) fn word(self) -> Self {
        self.slice(0..self.value.find([' ', '\t']).unwrap_or(self.value.len()))
    }

    pub(crate) fn lines(self) -> impl Iterator<Item = (Self, Self)> {
        let mut start = 0;
        self.value.split_inclusive('\n').map(move |line| {
            let full = self.slice(start..start + line.len());
            start += line.len();
            let content = line
                .strip_suffix('\n')
                .map_or(line, |line| line.strip_suffix('\r').unwrap_or(line));
            (full, full.slice(0..content.len()))
        })
    }
}
