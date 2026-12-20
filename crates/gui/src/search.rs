use std::ops::Range;

use eframe::egui::{Color32, FontId, TextFormat, text::LayoutJob};

use crate::source::Node;
use crate::theme::palette;
use crate::views::{BoardColumn, EvaluatedView, ViewSection};

pub fn find_match_ranges(text: &str, query: &str) -> Vec<Range<usize>> {
    if query.is_empty() || text.is_empty() {
        return Vec::new();
    }
    let case_sensitive = query.chars().any(char::is_uppercase);
    if case_sensitive {
        return text
            .match_indices(query)
            .map(|(start, slice)| start..start + slice.len())
            .collect();
    }

    let query_lower: Vec<char> = query.chars().flat_map(char::to_lowercase).collect();
    if query_lower.is_empty() {
        return Vec::new();
    }

    let mut lowered_chars: Vec<(char, usize, usize)> = Vec::with_capacity(text.len());
    for (byte_start, ch) in text.char_indices() {
        let byte_end = byte_start + ch.len_utf8();
        for lower in ch.to_lowercase() {
            lowered_chars.push((lower, byte_start, byte_end));
        }
    }

    let mut ranges = Vec::new();
    let qlen = query_lower.len();
    let mut i = 0;
    while i + qlen <= lowered_chars.len() {
        let matched = (0..qlen).all(|offset| lowered_chars[i + offset].0 == query_lower[offset]);
        if matched {
            let start = lowered_chars[i].1;
            let end = lowered_chars[i + qlen - 1].2;
            ranges.push(start..end);
            i += qlen;
            while i < lowered_chars.len() && lowered_chars[i].1 < end {
                i += 1;
            }
        } else {
            i += 1;
        }
    }
    ranges
}

pub fn matches_query(text: &str, query: &str) -> bool {
    !query.is_empty() && !find_match_ranges(text, query).is_empty()
}

pub fn filter_evaluated_view(
    evaluated: &EvaluatedView,
    nodes: &[Node],
    query: &str,
) -> EvaluatedView {
    if query.is_empty() {
        return evaluated.clone();
    }
    let matches_node = |&index: &usize| matches_query(&nodes[index].title, query);
    match evaluated {
        EvaluatedView::Flat(items) => {
            EvaluatedView::Flat(items.iter().copied().filter(matches_node).collect())
        }
        EvaluatedView::Grouped(sections) => EvaluatedView::Grouped(
            sections
                .iter()
                .filter_map(|section| {
                    let items: Vec<usize> =
                        section.items.iter().copied().filter(matches_node).collect();
                    (!items.is_empty()).then(|| ViewSection {
                        label: section.label.clone(),
                        items,
                    })
                })
                .collect(),
        ),
        EvaluatedView::Board(columns) => EvaluatedView::Board(std::array::from_fn(|idx| {
            let column = &columns[idx];
            BoardColumn {
                category: column.category,
                items: column.items.iter().copied().filter(matches_node).collect(),
            }
        })),
    }
}

pub fn escape_vim_smartcase_literal(query: &str) -> String {
    let case_flag = if query.chars().any(char::is_uppercase) {
        "\\C"
    } else {
        "\\c"
    };
    let escaped = query.replace('\\', "\\\\");
    // Anchor at column 0 so `n`/`N` steps one task row per press even when a title matches twice.
    format!("{case_flag}^.*\\V{escaped}")
}

pub fn highlighted_title_job(
    title: &str,
    query: Option<&str>,
    base_color: Color32,
    font_id: FontId,
) -> LayoutJob {
    let mut job = LayoutJob::default();
    let base_format = TextFormat {
        font_id: font_id.clone(),
        color: base_color,
        ..Default::default()
    };
    let Some(query) = query.filter(|q| !q.is_empty()) else {
        job.append(title, 0.0, base_format);
        return job;
    };

    let ranges = find_match_ranges(title, query);
    if ranges.is_empty() {
        job.append(title, 0.0, base_format);
        return job;
    }

    let match_format = TextFormat {
        font_id,
        color: palette::SEARCH_MATCH_FG,
        background: palette::SEARCH_MATCH_BG,
        ..Default::default()
    };

    let mut cursor = 0;
    for range in ranges {
        if range.start > cursor {
            job.append(&title[cursor..range.start], 0.0, base_format.clone());
        }
        job.append(&title[range.start..range.end], 0.0, match_format.clone());
        cursor = range.end;
    }
    if cursor < title.len() {
        job.append(&title[cursor..], 0.0, base_format);
    }
    job
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::source::parse_snapshot;
    use crate::views::{BuiltInView, evaluate_view};
    use exponential_core::LocalDate;
    use exponential_index::Index;

    #[test]
    fn find_match_ranges_uses_smartcase_and_handles_unicode() {
        assert_eq!(
            find_match_ranges("Vim motions for vim", "vim"),
            vec![0..3, 16..19]
        );
        assert_eq!(find_match_ranges("Vim motions for vim", "Vim"), vec![0..3]);
        assert_eq!(
            find_match_ranges("Ärger über äpfel", "ä"),
            vec![0..2, 13..15]
        );
        assert!(find_match_ranges("anything", "").is_empty());
    }

    #[test]
    fn highlighted_title_job_preserves_full_text_and_marks_match_background() {
        let job = highlighted_title_job(
            "Build Vim daemon",
            Some("vim"),
            palette::TEXT_PRIMARY,
            FontId::proportional(13.0),
        );
        assert_eq!(job.text, "Build Vim daemon");
        assert_eq!(job.sections.len(), 3);
        assert_eq!(job.sections[1].byte_range, 6..9);
        assert_eq!(job.sections[1].format.background, palette::SEARCH_MATCH_BG);
        assert_eq!(job.sections[1].format.color, palette::SEARCH_MATCH_FG);
    }

    #[test]
    fn filter_evaluated_view_drops_empty_groups_and_preserves_board_columns() {
        let org = "\
#+TODO: TODO ACTIVE | DONE
* Alpha
** TODO Ship vim search
:PROPERTIES:
:ID: t1
:END:
* Beta
** ACTIVE Unrelated work
:PROPERTIES:
:ID: t2
:END:
";
        let loaded = parse_snapshot(org);
        let index = Index::from_files(
            loaded
                .files
                .iter()
                .map(|(path, content)| (path.as_str(), content.as_str())),
        )
        .unwrap();

        let backlog_def = BuiltInView::Backlog.definition();
        let backlog_res = index
            .query(&backlog_def.query, LocalDate::from_day_number(0))
            .unwrap();
        let backlog = evaluate_view(&loaded.nodes, &backlog_def, loaded.file_count, &backlog_res);
        let narrowed = filter_evaluated_view(&backlog, &loaded.nodes, "vim");
        let EvaluatedView::Grouped(sections) = narrowed else {
            panic!("expected grouped backlog");
        };
        assert_eq!(sections.len(), 1);
        assert_eq!(sections[0].label, "Alpha");
        assert_eq!(sections[0].items.len(), 1);

        let board_def = BuiltInView::Board.definition();
        let board_res = index
            .query(&board_def.query, LocalDate::from_day_number(0))
            .unwrap();
        let board = evaluate_view(&loaded.nodes, &board_def, loaded.file_count, &board_res);
        let narrowed_board = filter_evaluated_view(&board, &loaded.nodes, "vim");
        let EvaluatedView::Board(columns) = narrowed_board else {
            panic!("expected board");
        };
        assert_eq!(columns.len(), 4);
        assert_eq!(columns[0].items.len(), 1);
        assert!(columns[1].items.is_empty());
    }
}
