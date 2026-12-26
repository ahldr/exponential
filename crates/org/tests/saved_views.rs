use exponential_core::{
    CalendarMode, CompletedWindow, DisplayProperty, SavedViewGrouping, SavedViewOrdering,
    TimelineZoom,
};
use exponential_org::{
    diagnose, format_saved_view, parse_saved_views, parse_saved_views_documents,
};

fn note(definitions: &str) -> String {
    format!("* Views :exp-views:\n{definitions}")
}

fn valid_definition(label: &str, id: &str) -> String {
    format!(
        "** {label}\n:PROPERTIES:\n:ID: {id}\n:EXP_VIEW_SCOPE: tasks\n:EXP_VIEW_QUERY: kind:task archived:false\n:EXP_VIEW_LAYOUT: list\n:EXP_VIEW_GROUPING: none\n:EXP_VIEW_ORDERING: title\n:EXP_VIEW_DIRECTION: asc\n:EXP_VIEW_DISPLAY: priority,deadline\n:END:\n"
    )
}

#[test]
fn parses_valid_view_notes_without_touching_unrelated_bytes() {
    let source = concat!(
        ":PROPERTIES:\n",
        ":ID: 019b3f90-0000-7000-8000-000000000010\n",
        ":EXP_SCHEMA: 1\n",
        ":EXP_TYPE: note\n",
        ":END:\n",
        "#+TITLE: Saved views\n",
        "#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED\n",
        "\n",
        "* Views :exp-views:\n",
        ":PROPERTIES:\n",
        ":ID: 019b3f90-0000-7000-8000-000000000011\n",
        ":EXP_TYPE: note\n",
        ":END:\n",
        "** This week\n",
        ":PROPERTIES:\n",
        ":ID: view-this-week\n",
        ":EXP_TYPE: note\n",
        ":EXP_VIEW_SCOPE: tasks\n",
        ":EXP_VIEW_QUERY: kind:task filter:(state:NEXT OR state:ACTIVE) deadline:+7d group:state sort:-priority\n",
        ":EXP_VIEW_LAYOUT: list\n",
        ":EXP_VIEW_GROUPING: state\n",
        ":EXP_VIEW_SUBGROUPING: priority\n",
        ":EXP_VIEW_ORDERING: priority\n",
        ":EXP_VIEW_DIRECTION: descending\n",
        ":EXP_VIEW_DISPLAY: priority,deadline,project\n",
        ":EXP_VIEW_NESTED: true\n",
        ":EXP_VIEW_EMPTY: false\n",
        ":EXP_VIEW_COMPLETED: 30d\n",
        ":EXP_VIEW_HIDDEN_COLUMNS: INBOX,CANCELLED\n",
        ":EXP_VIEW_ZOOM: quarter\n",
        ":EXP_VIEW_MODE: agenda\n",
        ":END:\n",
        "** Roadmap\n",
        ":PROPERTIES:\n",
        ":ID: view-roadmap\n",
        ":EXP_VIEW_SCOPE: projects\n",
        ":EXP_VIEW_QUERY: kind:project archived:false\n",
        ":EXP_VIEW_LAYOUT: timeline\n",
        ":EXP_VIEW_GROUPING: goal\n",
        ":EXP_VIEW_ORDERING: manual\n",
        ":EXP_VIEW_DISPLAY: id,project,deadline\n",
        ":END:\n",
    );
    let parsed = parse_saved_views("views.org", source);
    assert!(parsed.diagnostics.is_empty(), "{:?}", parsed.diagnostics);
    assert_eq!(parsed.views.len(), 2);

    let first = &parsed.views[0];
    assert_eq!(first.path, "views.org");
    assert_eq!(first.line, 14);
    assert_eq!(first.level, 2);
    assert_eq!(first.byte_start, source.find("** This week").unwrap());
    assert_eq!(first.byte_end, source.find("** Roadmap").unwrap());
    assert_eq!(first.view.id, "view-this-week");
    assert_eq!(first.view.label, "This week");
    assert_eq!(
        first.view.query.to_string(),
        "kind:task filter:(state:NEXT OR state:ACTIVE) deadline:+7d group:state sort:-priority"
    );
    assert_eq!(first.view.grouping, SavedViewGrouping::State);
    assert_eq!(first.view.ordering, SavedViewOrdering::Priority);
    assert_eq!(
        first.view.display_properties,
        [
            DisplayProperty::Priority,
            DisplayProperty::Deadline,
            DisplayProperty::Project
        ]
    );
    assert_eq!(first.view.direction.as_str(), "desc");
    assert!(first.view.flags.nested_subtasks);
    assert_eq!(
        first.view.flags.completed_window,
        CompletedWindow::Last30Days
    );
    assert_eq!(first.view.flags.hidden_columns, ["INBOX", "CANCELLED"]);
    assert_eq!(first.view.flags.timeline_zoom, Some(TimelineZoom::Quarter));
    assert_eq!(first.view.flags.calendar_mode, Some(CalendarMode::Agenda));

    let second = &parsed.views[1];
    assert_eq!(second.view.label, "Roadmap");
    assert_eq!(second.view.ordering, SavedViewOrdering::Manual);
    assert_eq!(second.view.direction.as_str(), "asc");
    assert_eq!(second.view.flags.completed_window, CompletedWindow::All);
    assert!(second.unknown_properties.is_empty());

    let canonical = format_saved_view(&first.view, first.level).unwrap();
    let expected = concat!(
        "** This week\n",
        ":PROPERTIES:\n",
        ":ID: view-this-week\n",
        ":EXP_TYPE: note\n",
        ":EXP_VIEW_SCOPE: tasks\n",
        ":EXP_VIEW_QUERY: kind:task filter:(state:NEXT OR state:ACTIVE) deadline:+7d group:state sort:-priority\n",
        ":EXP_VIEW_LAYOUT: list\n",
        ":EXP_VIEW_GROUPING: state\n",
        ":EXP_VIEW_SUBGROUPING: priority\n",
        ":EXP_VIEW_ORDERING: priority\n",
        ":EXP_VIEW_DIRECTION: desc\n",
        ":EXP_VIEW_DISPLAY: priority,deadline,project\n",
        ":EXP_VIEW_NESTED: true\n",
        ":EXP_VIEW_EMPTY: false\n",
        ":EXP_VIEW_COMPLETED: 30d\n",
        ":EXP_VIEW_HIDDEN_COLUMNS: INBOX,CANCELLED\n",
        ":EXP_VIEW_ZOOM: quarter\n",
        ":EXP_VIEW_MODE: agenda\n",
        ":END:\n",
    );
    assert_eq!(canonical, expected);
    let reparsed = parse_saved_views("views.org", &note(&canonical));
    assert!(reparsed.diagnostics.is_empty());
    assert_eq!(reparsed.views[0].view, first.view);
    assert_eq!(reparsed.views[0].format(), canonical);
}

#[test]
fn preserves_unknown_properties_and_definition_body_across_canonical_formatting() {
    let definition = concat!(
        "** Keep extras\n",
        ":PROPERTIES:\n",
        ":ID: view-extras\n",
        ":EXP_TYPE: note\n",
        ":CUSTOM_FIELD: untouched value\n",
        ":EXP_VIEW_SCOPE: tasks\n",
        ":EXP_VIEW_QUERY: kind:task\n",
        ":EXP_VIEW_LAYOUT: board\n",
        ":EXP_VIEW_GROUPING: none\n",
        ":EXP_VIEW_ORDERING: title\n",
        ":EXP_VIEW_DIRECTION: asc\n",
        ":EXP_VIEW_DISPLAY: none\n",
        ":EXP_VIEW_FUTURE: keep  spacing\n",
        ":END:\n",
        "Plain notes about this saved view.\n",
        "- [ ] still ordinary Org\n",
    );
    let source = note(definition);
    let parsed = parse_saved_views("views.org", &source);
    assert!(parsed.diagnostics.is_empty(), "{:?}", parsed.diagnostics);
    assert_eq!(parsed.views.len(), 1);
    let entry = &parsed.views[0];
    assert_eq!(entry.unknown_properties.len(), 2);
    assert_eq!(entry.unknown_properties[0].name, "CUSTOM_FIELD");
    assert_eq!(entry.unknown_properties[1].name, "EXP_VIEW_FUTURE");
    assert_eq!(
        entry.body,
        "Plain notes about this saved view.\n- [ ] still ordinary Org\n"
    );
    assert!(entry.view.display_properties.is_empty());

    let formatted = entry.format();
    assert!(formatted.contains(":CUSTOM_FIELD: untouched value\n"));
    assert!(formatted.contains(":EXP_VIEW_FUTURE: keep  spacing\n"));
    assert!(formatted.contains(":EXP_VIEW_DISPLAY: none\n"));
    assert!(
        formatted
            .ends_with(":END:\nPlain notes about this saved view.\n- [ ] still ordinary Org\n")
    );

    let reparsed = parse_saved_views("views.org", &note(&formatted));
    assert!(
        reparsed.diagnostics.is_empty(),
        "{:?}",
        reparsed.diagnostics
    );
    assert_eq!(reparsed.views.len(), 1);
    assert_eq!(
        reparsed.views[0].unknown_properties,
        entry.unknown_properties
    );
    assert_eq!(reparsed.views[0].body, entry.body);
    assert_eq!(reparsed.views[0].format(), formatted);
}

#[test]
fn preserves_crlf_and_definition_boundaries_when_formatting() {
    let source = concat!(
        "* Views :exp-views:\r\n",
        "** First\r\n",
        ":PROPERTIES:\r\n",
        ":ID: first\r\n",
        ":EXP_VIEW_SCOPE: tasks\r\n",
        ":EXP_VIEW_QUERY: kind:task\r\n",
        ":EXP_VIEW_LAYOUT: list\r\n",
        ":EXP_VIEW_GROUPING: none\r\n",
        ":EXP_VIEW_ORDERING: title\r\n",
        ":EXP_VIEW_DIRECTION: asc\r\n",
        ":EXP_VIEW_DISPLAY: priority\r\n",
        ":END:\r\n",
        "** Second\r\n",
        ":PROPERTIES:\r\n",
        ":ID: second\r\n",
        ":EXP_VIEW_SCOPE: tasks\r\n",
        ":EXP_VIEW_QUERY: kind:task\r\n",
        ":EXP_VIEW_LAYOUT: list\r\n",
        ":EXP_VIEW_GROUPING: none\r\n",
        ":EXP_VIEW_ORDERING: title\r\n",
        ":EXP_VIEW_DIRECTION: asc\r\n",
        ":EXP_VIEW_DISPLAY: deadline\r\n",
        ":END:",
    );
    let parsed = parse_saved_views("views.org", source);
    assert!(parsed.diagnostics.is_empty(), "{:?}", parsed.diagnostics);
    assert_eq!(parsed.views.len(), 2);
    let first = parsed.views[0].format();
    assert!(first.ends_with(":END:\r\n"));
    assert!(first.contains(":EXP_VIEW_COMPLETED: all\r\n"));
    assert!(!first.contains(":EXP_VIEW_ZOOM"));
    let second = parsed.views[1].format();
    assert!(second.ends_with(":END:"));
    let reparsed = parse_saved_views(
        "views.org",
        &format!("* Views :exp-views:\r\n{first}{second}"),
    );
    assert!(
        reparsed.diagnostics.is_empty(),
        "{:?}",
        reparsed.diagnostics
    );
    assert_eq!(reparsed.views[0].format(), first);
    assert_eq!(reparsed.views[1].format(), second);
}

#[test]
fn view_fields_may_supply_grouping_and_sort_omitted_from_query() {
    let source = note(concat!(
        "** Fields first\n",
        ":PROPERTIES:\n",
        ":ID: fields-first\n",
        ":EXP_VIEW_SCOPE: tasks\n",
        ":EXP_VIEW_QUERY: kind:task filter:(state:NEXT OR state:ACTIVE) deadline:+7d\n",
        ":EXP_VIEW_LAYOUT: board\n",
        ":EXP_VIEW_GROUPING: state\n",
        ":EXP_VIEW_ORDERING: priority\n",
        ":EXP_VIEW_DIRECTION: desc\n",
        ":EXP_VIEW_DISPLAY: priority,deadline,project\n",
        ":END:\n",
    ));
    let parsed = parse_saved_views("views.org", &source);
    assert!(parsed.diagnostics.is_empty(), "{:?}", parsed.diagnostics);
    assert_eq!(parsed.views.len(), 1);
    let view = &parsed.views[0].view;
    assert_eq!(
        view.query.to_string(),
        "kind:task filter:(state:NEXT OR state:ACTIVE) deadline:+7d"
    );
    assert_eq!(view.grouping, SavedViewGrouping::State);
    assert_eq!(view.ordering, SavedViewOrdering::Priority);
    assert_eq!(view.direction.as_str(), "desc");
}

#[test]
fn reads_minimal_and_legacy_definitions_with_defaults_without_rewriting() {
    let source = note(concat!(
        "** Minimal\n",
        ":PROPERTIES:\n",
        ":ID: minimal\n",
        ":EXP_VIEW_SCOPE: tasks\n",
        ":EXP_VIEW_QUERY: kind:task\n",
        ":EXP_VIEW_LAYOUT: list\n",
        ":EXP_VIEW_GROUPING: none\n",
        ":EXP_VIEW_ORDERING: manual\n",
        ":EXP_VIEW_DISPLAY:\n",
        ":END:\n",
    ));
    let parsed = parse_saved_views("views.org", &source);
    assert!(parsed.diagnostics.is_empty(), "{:?}", parsed.diagnostics);
    assert_eq!(parsed.views.len(), 1);
    let view = &parsed.views[0].view;
    assert_eq!(view.direction.as_str(), "asc");
    assert!(!view.flags.nested_subtasks);
    assert!(!view.flags.show_empty);
    assert_eq!(view.flags.completed_window, CompletedWindow::All);
    assert!(view.flags.hidden_columns.is_empty());
    assert!(view.flags.timeline_zoom.is_none());
    assert!(view.flags.calendar_mode.is_none());
    let canonical = parsed.views[0].format();
    assert!(canonical.contains(":EXP_VIEW_DISPLAY: none\n"));
    assert!(canonical.contains(":EXP_VIEW_COMPLETED: all\n"));
    assert!(canonical.contains(":EXP_VIEW_HIDDEN_COLUMNS: none\n"));
    let reparsed = parse_saved_views("views.org", &note(&canonical));
    assert_eq!(reparsed.views[0].view, *view);
    assert_eq!(reparsed.views[0].format(), canonical);
}

#[test]
fn ignores_plain_org_notes_that_are_not_tagged_as_views() {
    let source = concat!(
        "#+TITLE: Notes\n",
        "* Plain note\n",
        ":PROPERTIES:\n",
        ":EXP_VIEW_SCOPE: tasks\n",
        ":END:\n",
        "** Child headline\n",
    );
    let parsed = parse_saved_views("notes.org", source);
    assert!(parsed.views.is_empty());
    assert!(parsed.diagnostics.is_empty());
    let file_container = concat!(
        "#+FILETAGS: :exp-views:\n",
        "* Alpha\n",
        ":PROPERTIES:\n",
        ":ID: file-alpha\n",
        ":EXP_VIEW_SCOPE: tasks\n",
        ":EXP_VIEW_QUERY: kind:task\n",
        ":EXP_VIEW_LAYOUT: list\n",
        ":EXP_VIEW_GROUPING: none\n",
        ":EXP_VIEW_ORDERING: title\n",
        ":EXP_VIEW_DIRECTION: asc\n",
        ":EXP_VIEW_DISPLAY: none\n",
        ":END:\n",
    );
    let parsed = parse_saved_views("views.org", file_container);
    assert!(parsed.diagnostics.is_empty(), "{:?}", parsed.diagnostics);
    assert_eq!(parsed.views.len(), 1);
    assert_eq!(parsed.views[0].view.label, "Alpha");
}

#[test]
fn reports_malformed_definitions_with_precise_locations_and_keeps_valid_ones() {
    let source = note(&format!(
        "{}{}",
        valid_definition("Good", "good"),
        concat!(
            "** Bad scope\n",
            ":PROPERTIES:\n",
            ":ID: bad-scope\n",
            ":EXP_VIEW_SCOPE: everything\n",
            ":EXP_VIEW_QUERY: kind:task\n",
            ":EXP_VIEW_LAYOUT: list\n",
            ":EXP_VIEW_GROUPING: none\n",
            ":EXP_VIEW_ORDERING: title\n",
            ":EXP_VIEW_DIRECTION: asc\n",
            ":EXP_VIEW_DISPLAY: none\n",
            ":END:\n",
            "** Bad query\n",
            ":PROPERTIES:\n",
            ":ID: bad-query\n",
            ":EXP_VIEW_SCOPE: tasks\n",
            ":EXP_VIEW_QUERY: kind:bogus\n",
            ":EXP_VIEW_LAYOUT: list\n",
            ":EXP_VIEW_GROUPING: none\n",
            ":EXP_VIEW_ORDERING: title\n",
            ":EXP_VIEW_DIRECTION: asc\n",
            ":EXP_VIEW_DISPLAY: none\n",
            ":END:\n",
            "** Duplicate field\n",
            ":PROPERTIES:\n",
            ":ID: dup-field\n",
            ":EXP_VIEW_SCOPE: tasks\n",
            ":EXP_VIEW_SCOPE: projects\n",
            ":EXP_VIEW_QUERY: kind:task\n",
            ":EXP_VIEW_LAYOUT: list\n",
            ":EXP_VIEW_GROUPING: none\n",
            ":EXP_VIEW_ORDERING: title\n",
            ":EXP_VIEW_DIRECTION: asc\n",
            ":EXP_VIEW_DISPLAY: none\n",
            ":END:\n",
            "** Missing field\n",
            ":PROPERTIES:\n",
            ":ID: missing\n",
            ":EXP_VIEW_SCOPE: tasks\n",
            ":EXP_VIEW_LAYOUT: list\n",
            ":EXP_VIEW_GROUPING: none\n",
            ":EXP_VIEW_ORDERING: title\n",
            ":EXP_VIEW_DIRECTION: asc\n",
            ":EXP_VIEW_DISPLAY: none\n",
            ":END:\n",
            "** Wrong layout\n",
            ":PROPERTIES:\n",
            ":ID: wrong-layout\n",
            ":EXP_VIEW_SCOPE: tasks\n",
            ":EXP_VIEW_QUERY: kind:task\n",
            ":EXP_VIEW_LAYOUT: timeline\n",
            ":EXP_VIEW_GROUPING: none\n",
            ":EXP_VIEW_ORDERING: title\n",
            ":EXP_VIEW_DIRECTION: asc\n",
            ":EXP_VIEW_DISPLAY: none\n",
            ":END:\n",
            "** Mismatched query\n",
            ":PROPERTIES:\n",
            ":ID: mismatch\n",
            ":EXP_VIEW_SCOPE: tasks\n",
            ":EXP_VIEW_QUERY: kind:task group:state\n",
            ":EXP_VIEW_LAYOUT: list\n",
            ":EXP_VIEW_GROUPING: none\n",
            ":EXP_VIEW_ORDERING: title\n",
            ":EXP_VIEW_DIRECTION: asc\n",
            ":EXP_VIEW_DISPLAY: none\n",
            ":END:\n",
            "** TODO Not a plain heading\n",
            ":PROPERTIES:\n",
            ":ID: keyword\n",
            ":END:\n",
        )
    ));
    let parsed = parse_saved_views("views.org", &source);
    assert_eq!(parsed.views.len(), 1);
    assert_eq!(parsed.views[0].view.label, "Good");

    let find = |needle: &str| source.find(needle).unwrap();
    let assert_diag = |needle: &str, message: &str, slice: &str| {
        let diagnostic = parsed
            .diagnostics
            .iter()
            .find(|diagnostic| diagnostic.message.contains(message))
            .unwrap_or_else(|| panic!("missing diagnostic {message:?}: {:?}", parsed.diagnostics));
        let start = find(needle);
        assert_eq!(diagnostic.source.start, start, "{message}");
        assert_eq!(&source[diagnostic.source.clone()], slice, "{message}");
    };
    assert_diag("everything", "invalid EXP_VIEW_SCOPE", "everything");
    assert_diag("bogus", "invalid saved view query", "bogus");
    let duplicate = parsed
        .diagnostics
        .iter()
        .find(|diagnostic| diagnostic.message == "duplicate property")
        .unwrap();
    assert_eq!(
        &source[duplicate.source.clone()],
        "EXP_VIEW_SCOPE",
        "duplicate property diagnostic points at the duplicate name"
    );
    assert_diag(
        "** Missing field",
        "missing required saved view property EXP_VIEW_QUERY",
        "** Missing field",
    );
    assert_diag("timeline", "layout timeline is not supported", "timeline");
    assert_diag(
        "kind:task group:state",
        "group clause does not match",
        "kind:task group:state",
    );
    assert_diag(
        "** TODO Not a plain heading",
        "plain note title",
        "** TODO Not a plain heading",
    );
    let line_of = |needle: &str| {
        source[..source.find(needle).unwrap()]
            .bytes()
            .filter(|&byte| byte == b'\n')
            .count()
            + 1
    };
    let lines: Vec<usize> = parsed
        .diagnostics
        .iter()
        .map(|diagnostic| {
            source[..diagnostic.source.start]
                .bytes()
                .filter(|&byte| byte == b'\n')
                .count()
                + 1
        })
        .collect();
    assert!(lines.contains(&line_of("everything")));
    assert!(lines.contains(&line_of("bogus")));
}

#[test]
fn diagnoses_and_skips_duplicate_ids_and_case_insensitive_labels() {
    let source = note(&format!(
        "{}{}{}{}",
        valid_definition("Same", "dup-id"),
        valid_definition("Other", "dup-id"),
        valid_definition("Case", "case-label"),
        valid_definition("case", "case-label-2"),
    ));
    let parsed = parse_saved_views("views.org", &source);
    assert!(parsed.views.is_empty(), "{:?}", parsed.views);
    let id_diagnostics: Vec<_> = parsed
        .diagnostics
        .iter()
        .filter(|diagnostic| diagnostic.message.starts_with("duplicate ID "))
        .collect();
    assert_eq!(id_diagnostics.len(), 2);
    assert!(id_diagnostics[0].message.contains("(2 locations)"));
    let label_diagnostics: Vec<_> = parsed
        .diagnostics
        .iter()
        .filter(|diagnostic| diagnostic.message.starts_with("duplicate saved view label"))
        .collect();
    assert_eq!(label_diagnostics.len(), 2);
    assert!(label_diagnostics[0].message.contains("(2 locations)"));
}

#[test]
fn duplicate_detection_is_deterministic_across_documents() {
    let first = note(&format!(
        "{}{}",
        valid_definition("One", "same"),
        valid_definition("Two", "other")
    ));
    let second = note(&format!(
        "{}{}",
        valid_definition("Three", "same"),
        valid_definition("Four", "third")
    ));
    let parsed = parse_saved_views_documents(&[("b.org", &second), ("a.org", &first)]);
    let labels: Vec<_> = parsed
        .views
        .iter()
        .map(|entry| entry.view.label.as_str())
        .collect();
    assert_eq!(labels, ["Two", "Four"]);
    assert!(parsed.views[0].path == "a.org");
    assert!(parsed.views[1].path == "b.org");
    let duplicates: Vec<_> = parsed
        .diagnostics
        .iter()
        .filter(|diagnostic| diagnostic.message.starts_with("duplicate ID "))
        .collect();
    assert_eq!(duplicates.len(), 2);
    assert_eq!(duplicates[0].path, "a.org");
    assert_eq!(duplicates[1].path, "b.org");
    assert_eq!(duplicates[0].message, duplicates[1].message);
}

#[test]
fn rejects_headline_metadata_labels_and_untrimmed_ids_and_round_trips_valid_labels() {
    let source = note(&valid_definition("Safe view", "safe-id"));
    let parsed = parse_saved_views("views.org", &source);
    assert_eq!(parsed.views.len(), 1);
    let base = parsed.views[0].view.clone();

    for label in ["TODO plan", "[#A] plan", "Plan :work:"] {
        let mut view = base.clone();
        view.label = label.into();
        assert!(
            view.validate().is_err(),
            "label {label:?} must be rejected as headline metadata"
        );
        assert!(
            format_saved_view(&view, 2).is_err(),
            "formatter must validate label {label:?}"
        );
    }
    for label in [
        "Plan",
        "Plan TODO [A]",
        "Plan :not a tag:",
        "Plan :work: extra",
    ] {
        let mut view = base.clone();
        view.label = label.into();
        view.validate()
            .unwrap_or_else(|error| panic!("label {label:?} should be valid: {error}"));
        let block = format_saved_view(&view, 2).unwrap();
        let reparsed = parse_saved_views("views.org", &note(&block));
        assert!(
            reparsed.diagnostics.is_empty(),
            "{:?}",
            reparsed.diagnostics
        );
        assert_eq!(reparsed.views.len(), 1);
        assert_eq!(reparsed.views[0].view.label, label);
        assert_eq!(reparsed.views[0].view, view);
    }

    let mut untrimmed = base.clone();
    untrimmed.id = " safe-id ".into();
    assert!(untrimmed.validate().is_err());
    assert!(format_saved_view(&untrimmed, 2).is_err());
}

#[test]
fn malformed_property_drawers_report_the_malformed_line_not_missing_drawer() {
    let source = note(&format!(
        "{}** Broken drawer\n:PROPERTIES:\n:ID: broken\n:EXP_VIEW_SCOPE tasks\n:END:\n",
        valid_definition("Good", "good")
    ));
    let parsed = parse_saved_views("views.org", &source);
    assert_eq!(parsed.views.len(), 1);
    assert_eq!(parsed.views[0].view.label, "Good");
    assert_eq!(parsed.diagnostics.len(), 1, "{:?}", parsed.diagnostics);
    let diagnostic = &parsed.diagnostics[0];
    assert_eq!(diagnostic.message, "malformed managed property syntax");
    assert_eq!(&source[diagnostic.source.clone()], ":EXP_VIEW_SCOPE tasks");
    assert!(
        !parsed
            .diagnostics
            .iter()
            .any(|diagnostic| diagnostic.message.contains("requires a property drawer"))
    );
    let line = source[..diagnostic.source.start]
        .bytes()
        .filter(|&byte| byte == b'\n')
        .count()
        + 1;
    assert_eq!(
        line,
        source[..source.find(":EXP_VIEW_SCOPE tasks").unwrap()]
            .bytes()
            .filter(|&byte| byte == b'\n')
            .count()
            + 1
    );

    let diagnostics = diagnose(&[("views.org", &source)]);
    assert_eq!(
        diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.message == "malformed managed property syntax")
            .count(),
        1
    );
    assert!(
        !diagnostics
            .iter()
            .any(|diagnostic| diagnostic.message.contains("requires a property drawer"))
    );
}

#[test]
fn view_ids_must_not_collide_with_non_view_vault_nodes() {
    let views = note(&format!(
        "{}{}",
        valid_definition("Colliding", "shared"),
        valid_definition("Unique", "view-only")
    ));
    let tasks = concat!(
        "* TODO Task\n",
        ":PROPERTIES:\n",
        ":ID: shared\n",
        ":EXP_TYPE: task\n",
        ":END:\n",
    );
    let parsed = parse_saved_views_documents(&[("views.org", &views), ("tasks.org", tasks)]);
    let labels: Vec<_> = parsed
        .views
        .iter()
        .map(|entry| entry.view.label.as_str())
        .collect();
    assert_eq!(labels, ["Unique"]);
    let duplicate = parsed
        .diagnostics
        .iter()
        .find(|diagnostic| diagnostic.message == "duplicate ID \"shared\" (2 locations)")
        .unwrap();
    assert_eq!(duplicate.path, "tasks.org");
    assert_eq!(&tasks[duplicate.source.clone()], "shared");
    let view_duplicate = parsed
        .diagnostics
        .iter()
        .find(|diagnostic| {
            diagnostic.path == "views.org"
                && diagnostic.message == "duplicate ID \"shared\" (2 locations)"
        })
        .unwrap();
    assert_eq!(&views[view_duplicate.source.clone()], "shared");

    let diagnostics = diagnose(&[("views.org", &views), ("tasks.org", tasks)]);
    assert_eq!(
        diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.message == "duplicate ID \"shared\" (2 locations)")
            .count(),
        2
    );
}

#[test]
fn diagnose_reports_malformed_views_without_duplicating_property_or_id_errors() {
    let source = note(concat!(
        "** Bad\n",
        ":PROPERTIES:\n",
        ":ID: same\n",
        ":EXP_TYPE: task\n",
        ":EXP_VIEW_SCOPE: tasks\n",
        ":EXP_VIEW_SCOPE: projects\n",
        ":END:\n",
    ));
    let diagnostics = diagnose(&[("views.org", &source)]);
    assert_eq!(
        diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.message == "duplicate property")
            .count(),
        1
    );
    assert!(
        diagnostics
            .iter()
            .any(|diagnostic| diagnostic.message.contains("EXP_TYPE must be note"))
    );
    assert!(diagnostics.iter().any(|diagnostic| {
        diagnostic
            .message
            .contains("missing required saved view property")
    }));
    let duplicated = note(&format!(
        "{}{}",
        valid_definition("Same", "same"),
        valid_definition("Other", "same")
    ));
    let diagnostics = diagnose(&[("views.org", &duplicated)]);
    assert_eq!(
        diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.message.starts_with("duplicate ID "))
            .count(),
        2
    );
}
