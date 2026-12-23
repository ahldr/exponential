pub use exponential_index::views::*;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::source::{local_date_from_ymd, parse_org_files, parse_snapshot};
    use exponential_core::{LocalDate, parse_query};
    use exponential_index::Index;

    #[test]
    fn custom_saved_query_matches_core_parse_query_evaluation() {
        let org = "\
#+TODO: INBOX TODO NEXT ACTIVE WAITING | DONE CANCELLED

* Work
:PROPERTIES:
:ID: epic-work
:EXP_TYPE: epic
:END:
** ACTIVE [#B] Beta release :backend:
DEADLINE: <2026-12-22 Tue>
:PROPERTIES:
:ID: task-beta
:END:
** ACTIVE [#A] Alpha hotfix :backend:
DEADLINE: <2026-12-21 Mon>
:PROPERTIES:
:ID: task-alpha
:END:
** TODO [#A] Unmatched state :backend:
DEADLINE: <2026-12-21 Mon>
:PROPERTIES:
:ID: task-todo
:END:
** ACTIVE [#A] Archived hotfix :backend:ARCHIVE:
DEADLINE: <2026-12-21 Mon>
:PROPERTIES:
:ID: task-archived
:END:
** ACTIVE [#A] Late hotfix :backend:
DEADLINE: <2026-12-30 Wed>
:PROPERTIES:
:ID: task-late
:END:
";
        let loaded = parse_snapshot(org);
        let query_str = "kind:task state:ACTIVE tag:backend deadline:+3d archived:false group:priority sort:deadline";

        let view =
            ViewDefinition::from_query("custom", "Urgent active", query_str, ViewLayout::List)
                .unwrap();
        assert_eq!(view.query, parse_query(query_str).unwrap());

        let index = Index::from_files(
            loaded
                .files
                .iter()
                .map(|(path, content)| (path.as_str(), content.as_str())),
        )
        .unwrap();
        let results = index
            .query(&view.query, local_date_from_ymd(2026, 12, 20).unwrap())
            .unwrap();
        let evaluated = evaluate_view(&loaded, &view, &results);
        let EvaluatedView::Grouped(sections) = evaluated else {
            panic!("expected grouped results for group:priority");
        };

        let view_groups: Vec<(String, Vec<&str>)> = sections
            .iter()
            .map(|section| {
                (
                    section.label.clone(),
                    section
                        .items
                        .iter()
                        .map(|&index| loaded.nodes[index].title.as_str())
                        .collect(),
                )
            })
            .collect();

        assert_eq!(
            view_groups,
            vec![
                ("PRIORITY A".to_owned(), vec!["Alpha hotfix"]),
                ("PRIORITY B".to_owned(), vec!["Beta release"]),
            ]
        );
    }

    #[test]
    fn board_orders_ranked_cards_before_unranked_and_breaks_ties_by_path_and_position() {
        let files = [
            (
                "b.org",
                "\
#+TODO: INBOX TODO NEXT ACTIVE WAITING | DONE CANCELLED
* TODO Unranked B
:PROPERTIES:
:ID: b-unranked
:END:
* TODO Rank 20
:PROPERTIES:
:ID: b-rank-20
:EXP_RANK: 0020
:END:
* TODO Rank 10 from B
:PROPERTIES:
:ID: b-rank-10
:EXP_RANK: 0010
:END:
",
            ),
            (
                "a.org",
                "\
#+TODO: INBOX TODO NEXT ACTIVE WAITING | DONE CANCELLED
* TODO Unranked A
:PROPERTIES:
:ID: a-unranked
:END:
* TODO Rank 10 from A
:PROPERTIES:
:ID: a-rank-10
:EXP_RANK: 0010
:END:
",
            ),
        ];
        let source = LoadedSource {
            title: "Test".to_owned(),
            badge: "TEST",
            file_count: files.len(),
            files: files
                .iter()
                .map(|&(path, contents)| (path.to_owned(), contents.to_owned()))
                .collect(),
            nodes: parse_org_files(files),
        };
        let index = Index::from_files(files).unwrap();

        let view = BuiltInView::Board.definition();
        let results = index
            .query(&view.query, LocalDate::from_day_number(0))
            .unwrap();
        let EvaluatedView::Board(columns) = evaluate_view(&source, &view, &results) else {
            panic!("expected board evaluation");
        };

        let todo_ids: Vec<&str> = columns[0]
            .items
            .iter()
            .map(|&index| source.nodes[index].id.as_str())
            .collect();
        assert_eq!(
            todo_ids,
            [
                "a-rank-10",
                "b-rank-10",
                "b-rank-20",
                "a-unranked",
                "b-unranked"
            ]
        );
    }
}
