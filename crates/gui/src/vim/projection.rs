use std::collections::{HashMap, HashSet};

use crate::source::Node;
use crate::views::{EvaluatedView, ViewLayout};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ColSpan {
    pub start: usize,
    pub len: usize,
}

impl ColSpan {
    pub const fn end_exclusive(self) -> usize {
        self.start + self.len
    }

    pub const fn contains(self, line: usize) -> bool {
        line >= self.start && line < self.end_exclusive()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProjectionLayout {
    Linear,
    Outline { levels: Vec<usize> },
    Board { columns: Vec<ColSpan> },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ViewProjection {
    pub layout: ProjectionLayout,
    pub line_to_id: Vec<String>,
    pub id_to_line: HashMap<String, usize>,
    pub search_lines: Vec<String>,
    pub section_starts: Vec<usize>,
}

impl ViewProjection {
    pub fn from_evaluated(nodes: &[Node], evaluated: &EvaluatedView, layout: ViewLayout) -> Self {
        let order = evaluated.visible_order();
        let mut line_to_id = Vec::with_capacity(order.len());
        let mut id_to_line = HashMap::with_capacity(order.len());
        let mut search_lines = Vec::with_capacity(order.len());

        for (line, &node_index) in order.iter().enumerate() {
            let node = &nodes[node_index];
            line_to_id.push(node.id.clone());
            id_to_line.insert(node.id.clone(), line);
            search_lines.push(sanitize_line(&node.title));
        }

        let projection_layout = match (layout, evaluated) {
            (ViewLayout::Outline, _) => ProjectionLayout::Outline {
                levels: order.iter().map(|&idx| nodes[idx].level).collect(),
            },
            (ViewLayout::Board, EvaluatedView::Board(columns)) => {
                let mut offset = 0usize;
                let spans = columns
                    .iter()
                    .map(|column| {
                        let len = column.items.len();
                        let span = ColSpan { start: offset, len };
                        offset += len;
                        span
                    })
                    .collect();
                ProjectionLayout::Board { columns: spans }
            }
            _ => ProjectionLayout::Linear,
        };

        let section_starts = match (layout, evaluated) {
            (_, EvaluatedView::Grouped(sections)) => {
                let mut offset = 0usize;
                let mut starts = Vec::new();
                for section in sections {
                    if !section.items.is_empty() {
                        starts.push(offset);
                        offset += section.items.len();
                    }
                }
                starts
            }
            (_, EvaluatedView::Board(columns)) => {
                let mut offset = 0usize;
                let mut starts = Vec::new();
                for column in columns {
                    if !column.items.is_empty() {
                        starts.push(offset);
                        offset += column.items.len();
                    }
                }
                starts
            }
            (ViewLayout::Outline, EvaluatedView::Flat(_)) => {
                let min_level = order.iter().map(|&idx| nodes[idx].level).min().unwrap_or(1);
                order
                    .iter()
                    .enumerate()
                    .filter_map(|(line, &idx)| (nodes[idx].level == min_level).then_some(line))
                    .collect()
            }
            _ => Vec::new(),
        };

        Self {
            layout: projection_layout,
            line_to_id,
            id_to_line,
            search_lines,
            section_starts,
        }
    }

    pub fn next_section_line(&self, current: usize, count: usize) -> Option<usize> {
        if self.is_empty() {
            return None;
        }
        let mut cur = current;
        for _ in 0..count.max(1) {
            if let Some(&next) = self.section_starts.iter().find(|&&start| start > cur) {
                cur = next;
            } else {
                cur = self.len() - 1;
                break;
            }
        }
        (cur != current).then_some(cur)
    }

    pub fn prev_section_line(&self, current: usize, count: usize) -> Option<usize> {
        if self.is_empty() {
            return None;
        }
        let mut cur = current;
        for _ in 0..count.max(1) {
            if let Some(&prev) = self.section_starts.iter().rev().find(|&&start| start < cur) {
                cur = prev;
            } else {
                cur = 0;
                break;
            }
        }
        (cur != current).then_some(cur)
    }

    pub fn is_empty(&self) -> bool {
        self.line_to_id.is_empty()
    }

    pub fn len(&self) -> usize {
        self.line_to_id.len()
    }

    pub fn line_of(&self, id: &str) -> Option<usize> {
        self.id_to_line.get(id).copied()
    }

    pub fn id_at(&self, line: usize) -> Option<&str> {
        self.line_to_id.get(line).map(String::as_str)
    }

    pub fn visual_ids(&self, anchor_id: &str, selected_id: &str) -> HashSet<String> {
        let (Some(start), Some(end)) = (self.line_of(anchor_id), self.line_of(selected_id)) else {
            return HashSet::new();
        };
        let lo = start.min(end);
        let hi = start.max(end);
        self.line_to_id[lo..=hi].iter().cloned().collect()
    }

    pub fn board_column_for_line(&self, line: usize) -> Option<(usize, usize)> {
        let ProjectionLayout::Board { columns } = &self.layout else {
            return None;
        };
        columns
            .iter()
            .enumerate()
            .find(|(_, span)| span.contains(line))
            .map(|(col_idx, span)| (col_idx, line - span.start))
    }

    pub fn board_horizontal_target(
        &self,
        current_line: usize,
        preferred_row: usize,
        delta_cols: isize,
    ) -> Option<usize> {
        let ProjectionLayout::Board { columns } = &self.layout else {
            return None;
        };
        if delta_cols == 0 {
            return Some(current_line);
        }
        let (current_col, _) = self.board_column_for_line(current_line)?;
        let non_empty: Vec<usize> = columns
            .iter()
            .enumerate()
            .filter_map(|(idx, span)| (span.len > 0).then_some(idx))
            .collect();
        let pos = non_empty.iter().position(|&idx| idx == current_col)?;
        let target_pos =
            (pos as isize + delta_cols).clamp(0, non_empty.len().saturating_sub(1) as isize);
        let target_span = columns[non_empty[target_pos as usize]];
        let row = preferred_row.min(target_span.len.saturating_sub(1));
        Some(target_span.start + row)
    }

    pub fn outline_parent(&self, line: usize) -> Option<usize> {
        let ProjectionLayout::Outline { levels } = &self.layout else {
            return None;
        };
        let current_level = *levels.get(line)?;
        (0..line).rev().find(|&idx| levels[idx] < current_level)
    }

    pub fn outline_first_child(&self, line: usize) -> Option<usize> {
        let ProjectionLayout::Outline { levels } = &self.layout else {
            return None;
        };
        let current_level = *levels.get(line)?;
        let next = line + 1;
        (next < levels.len() && levels[next] > current_level).then_some(next)
    }
}

pub fn sanitize_line(text: &str) -> String {
    text.chars()
        .map(|ch| if matches!(ch, '\r' | '\n') { ' ' } else { ch })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::source::parse_snapshot;
    use crate::views::{BuiltInView, evaluate_view};
    use exponential_core::LocalDate;
    use exponential_index::Index;

    const FIXTURE: &str = "\
#+TODO: INBOX TODO NEXT ACTIVE WAITING | DONE CANCELLED

* Epic
:PROPERTIES:
:ID: epic-1
:EXP_TYPE: epic
:END:
** TODO First todo
:PROPERTIES:
:ID: todo-1
:END:
** TODO Second todo
:PROPERTIES:
:ID: todo-2
:END:
** ACTIVE Doing one
:PROPERTIES:
:ID: active-1
:END:
** DONE Finished one
:PROPERTIES:
:ID: done-1
:END:
";

    fn project_view(view: BuiltInView) -> ViewProjection {
        let loaded = parse_snapshot(FIXTURE);
        let def = view.definition();
        let index = Index::from_files(
            loaded
                .files
                .iter()
                .map(|(path, content)| (path.as_str(), content.as_str())),
        )
        .unwrap();
        let results = index
            .query(&def.query, LocalDate::from_day_number(0))
            .unwrap();
        let evaluated = evaluate_view(&loaded, &def, &results);
        ViewProjection::from_evaluated(&loaded.nodes, &evaluated, def.layout)
    }

    #[test]
    fn board_projection_skips_empty_columns_and_preserves_preferred_row() {
        let projection = project_view(BuiltInView::Board);
        // Columns: TO DO=[todo-1, todo-2], IN PROGRESS=[active-1], WAITING=[], COMPLETE=[done-1]
        assert_eq!(projection.line_of("todo-2"), Some(1));
        // From row 1 in TO DO, moving right lands on active-1 (row 0, clamped).
        assert_eq!(projection.board_horizontal_target(1, 1, 1), Some(2));
        // Moving right again skips empty WAITING column and lands on done-1.
        assert_eq!(projection.board_horizontal_target(2, 1, 1), Some(3));
        // Moving left twice returns to todo-2 using preserved preferred_row=1.
        assert_eq!(projection.board_horizontal_target(3, 1, -2), Some(1));
    }

    #[test]
    fn outline_projection_navigates_parent_and_first_child() {
        let projection = project_view(BuiltInView::Outline);
        assert_eq!(projection.line_of("epic-1"), Some(0));
        assert_eq!(projection.line_of("todo-1"), Some(1));
        assert_eq!(projection.outline_first_child(0), Some(1));
        assert_eq!(projection.outline_parent(1), Some(0));
        assert_eq!(projection.outline_parent(0), None);
        assert_eq!(projection.outline_first_child(1), None);
    }

    #[test]
    fn sanitize_line_flattens_newlines() {
        assert_eq!(sanitize_line("alpha\nbeta\r\ngamma"), "alpha beta  gamma");
    }
}
