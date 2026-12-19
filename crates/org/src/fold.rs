use std::ops::Range;

use crate::Document;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FoldState {
    Folded,
    Children,
    Expanded,
}

impl FoldState {
    pub fn cycle(self) -> Self {
        match self {
            Self::Folded => Self::Children,
            Self::Children => Self::Expanded,
            Self::Expanded => Self::Folded,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Visibility {
    pub visible_headlines: Vec<usize>,
    pub hidden_headlines: Vec<usize>,
    pub hidden_spans: Vec<Range<usize>>,
}

#[derive(Clone, Copy)]
enum SubtreeAccess {
    Open,
    ChildrenOnly,
    Closed,
}

pub fn fold_visibility(doc: &Document<'_>, state_for: impl Fn(usize) -> FoldState) -> Visibility {
    let mut visible_headlines = Vec::new();
    let mut hidden_headlines = Vec::new();
    let mut hidden_spans = Vec::new();
    // `doc.headlines` is in preorder, so each parent index is strictly smaller than its child's.
    let mut access = Vec::with_capacity(doc.headlines.len());

    for (index, headline) in doc.headlines.iter().enumerate() {
        let parent_access = headline
            .parent
            .map_or(SubtreeAccess::Open, |parent| access[parent]);
        let current_access = match parent_access {
            SubtreeAccess::Closed => {
                hidden_headlines.push(index);
                SubtreeAccess::Closed
            }
            SubtreeAccess::ChildrenOnly => {
                visible_headlines.push(index);
                push_non_empty(
                    &mut hidden_spans,
                    headline.section.source.start..headline.subtree.span().end,
                );
                SubtreeAccess::Closed
            }
            SubtreeAccess::Open => {
                visible_headlines.push(index);
                match state_for(index) {
                    FoldState::Expanded => SubtreeAccess::Open,
                    FoldState::Children => {
                        push_non_empty(&mut hidden_spans, headline.section.source.span());
                        SubtreeAccess::ChildrenOnly
                    }
                    FoldState::Folded => {
                        push_non_empty(
                            &mut hidden_spans,
                            headline.section.source.start..headline.subtree.span().end,
                        );
                        SubtreeAccess::Closed
                    }
                }
            }
        };
        access.push(current_access);
    }

    Visibility {
        visible_headlines,
        hidden_headlines,
        hidden_spans,
    }
}

fn push_non_empty(spans: &mut Vec<Range<usize>>, span: Range<usize>) {
    if span.start < span.end {
        spans.push(span);
    }
}
