use exponential_org::{
    CheckboxState, Edit, EditError, EditTarget, LogEntry, PlanningKind, Priority, body_text, edit,
};

const FIRST: EditTarget<'_> = EditTarget::HeadlineAt(0);

fn changed(source: &str, target: EditTarget<'_>, change: Edit<'_>, expected: &str) {
    assert_eq!(edit(source, source, target, change).unwrap(), expected);
}

#[test]
fn edits_headline_fields_without_reformatting() {
    let source = "#+TODO: NEXT(n) | DONE(d!)\r\n**\tNEXT  [#B]\tCafé [1/2]   :rust:  \r\n";
    let target = EditTarget::HeadlineAt(source.find("**").unwrap());
    for (change, from, to) in [
        (Edit::Keyword("DONE"), "NEXT  ", "DONE  "),
        (Edit::Priority(Priority::High), "[#B]", "[#A]"),
        (Edit::Title("Straße [1/2]"), "Café [1/2]", "Straße [1/2]"),
        (Edit::Tags(":冬:méta:"), ":rust:", ":冬:méta:"),
        (Edit::Tags(""), "   :rust:", ""),
    ] {
        changed(source, target, change, &source.replace(from, to));
    }
    for (change, expected) in [
        (Edit::Keyword("TODO"), "*\tTODO Café  "),
        (Edit::Priority(Priority::Low), "*\t[#C] Café  "),
        (Edit::Tags(":tag:"), "*\tCafé :tag:  "),
    ] {
        changed("*\tCafé  ", FIRST, change, expected);
    }
    for (before, after) in [
        ("* TODO Buy milk :work:\n", "* TODO Buy milk\n"),
        ("* TODO Buy milk   :a:b:\r\n", "* TODO Buy milk\r\n"),
        ("*\tCafé :tag:  ", "*\tCafé  "),
    ] {
        changed(before, FIRST, Edit::Tags(""), after);
    }
}

#[test]
fn edits_only_requested_planning_token_and_inserts_at_metadata_boundary() {
    let source = "* TODO Café\r\n\tSCHEDULED:  <2026-12-19 Sat .+2d>\tCLOSED: [2026-12-18 Fri]  \r\n:PROPERTIES:\r\n:ID: Café\r\n:END:\r\nBody\r\n";
    let target = EditTarget::Id("Café");
    changed(
        source,
        target,
        Edit::Planning(PlanningKind::Scheduled, "<2026-12-20 Sun .+2d>"),
        &source.replace("<2026-12-19 Sat .+2d>", "<2026-12-20 Sun .+2d>"),
    );
    changed(
        source,
        target,
        Edit::Planning(PlanningKind::Deadline, "<2027-01-02>--<2027-01-04>"),
        &source.replace(
            "[2026-12-18 Fri]  ",
            "[2026-12-18 Fri] DEADLINE: <2027-01-02>--<2027-01-04>  ",
        ),
    );
    changed(
        "* Café\r\n:PROPERTIES:\r\n:ID: Café\r\n:END:",
        FIRST,
        Edit::Planning(PlanningKind::Closed, "[2026-12-19]"),
        "* Café\r\nCLOSED: [2026-12-19]\r\n:PROPERTIES:\r\n:ID: Café\r\n:END:",
    );
    changed(
        "* Café\r\nbody\n",
        FIRST,
        Edit::Planning(PlanningKind::Closed, "[2026-12-19]"),
        "* Café\r\nCLOSED: [2026-12-19]\r\nbody\n",
    );
}

#[test]
fn edits_properties_without_changing_identity_or_other_drawers() {
    let source = "* TODO Café\r\n  :properties:\r\n  :ID: Café\r\n  :Exp_Energy:\tlow  \r\n  :EFFORT:\r\n  :End:\r\n:private:\r\n:EXP_ENERGY: medium\r\n:END:\r\n";
    let target = EditTarget::Id("Café");
    changed(
        source,
        target,
        Edit::Property {
            name: "EXP_ENERGY",
            value: "high",
        },
        &source.replace("\tlow", "\thigh"),
    );
    changed(
        source,
        target,
        Edit::Property {
            name: "effort",
            value: "0:45",
        },
        &source.replace(":EFFORT:\r\n", ":EFFORT: 0:45\r\n"),
    );
    changed(
        source,
        target,
        Edit::Property {
            name: "EXP_RANK",
            value: "m2",
        },
        &source.replace("  :End:", "  :EXP_RANK: m2\r\n  :End:"),
    );
    changed(
        "* Café\r\nSCHEDULED: <2026-12-19>\r\n",
        FIRST,
        Edit::Property {
            name: "EFFORT",
            value: "0:45",
        },
        "* Café\r\nSCHEDULED: <2026-12-19>\r\n:PROPERTIES:\r\n:EFFORT: 0:45\r\n:END:\r\n",
    );
    changed(
        "#+TITLE: Café\r\n",
        EditTarget::File,
        Edit::Property {
            name: "EXP_TYPE",
            value: "project",
        },
        ":PROPERTIES:\r\n:EXP_TYPE: project\r\n:END:\r\n#+TITLE: Café\r\n",
    );
}

#[test]
fn a_task_type_requires_a_headline_with_a_recognized_state() {
    let source = "* Plain note\n";
    let change = Edit::Property {
        name: "exp_type",
        value: "task",
    };
    for target in [EditTarget::File, EditTarget::HeadlineAt(0)] {
        assert!(edit(source, source, target, change).is_err());
    }
}

#[test]
fn checklist_selection_is_local_and_never_enters_opaque_regions() {
    let source = concat!(
        "* Café [0/1]\r\n  +\t[ ] local é\r\n#+begin_src\r\n- [ ] opaque\r\n#+end_src\r\n",
        "** Child\r\n- [ ] child\r\n# Local Variables:\r\n- [ ] footer\r\n",
    );
    let change = |text| Edit::Checkbox {
        line: source.find(text).unwrap(),
        state: CheckboxState::Checked,
    };
    changed(
        source,
        FIRST,
        change("  +"),
        &source.replace("[ ] local", "[X] local"),
    );
    for text in ["- [ ] opaque", "- [ ] child", "- [ ] footer"] {
        assert_eq!(
            edit(source, source, FIRST, change(text)),
            Err(EditError::TargetNotFound)
        );
    }
}

#[test]
fn edits_log_entries_without_touching_neighbors_or_line_endings() {
    let source = concat!(
        "* TODO Node\r\n:LOGBOOK:\r\n  -\tNote café  \r\n",
        "  CLOCK:\t[2026-12-19 Sat 11:00]  \r\n#+begin_example\r\n- hidden\r\n",
        ":END:\r\n#+end_example\r\n:END:\r\nBody\r\n",
    );
    changed(
        source,
        FIRST,
        Edit::ReplaceLog {
            line: source.find("  -\t").unwrap(),
            entry: LogEntry::Note("Note 東京"),
        },
        &source.replace("Note café", "Note 東京"),
    );
    let clock = "[2026-12-19 Sat 11:00]--[2026-12-19 Sat 11:30] => 0:30";
    changed(
        source,
        FIRST,
        Edit::ReplaceLog {
            line: source.find("  CLOCK:").unwrap(),
            entry: LogEntry::Clock(clock),
        },
        &source.replace("[2026-12-19 Sat 11:00]", clock),
    );
    changed(
        source,
        FIRST,
        Edit::PrependLog(LogEntry::Note("New note")),
        &source.replace(":LOGBOOK:\r\n", ":LOGBOOK:\r\n- New note\r\n"),
    );
    changed(
        "* Node",
        FIRST,
        Edit::PrependLog(LogEntry::Note("New note")),
        "* Node\n:LOGBOOK:\n- New note\n:END:",
    );
    assert_eq!(
        edit(
            source,
            source,
            FIRST,
            Edit::ReplaceLog {
                line: source.find("- hidden").unwrap(),
                entry: LogEntry::Note("Not exposed"),
            }
        ),
        Err(EditError::TargetNotFound),
    );
}

#[test]
fn revision_check_precedes_even_id_based_edits() {
    let expected = "* Café\n:PROPERTIES:\n:ID: node\n:END:\n";
    let current = "* Café\n:PROPERTIES:\n:ID: node\n:END:\nConcurrent body change\n";
    assert_eq!(
        edit(
            current,
            expected,
            EditTarget::Id("node"),
            Edit::Title("Updated")
        ),
        Err(EditError::StaleRevision),
    );
}

#[test]
fn property_edit_preserves_mixed_org_bytes_and_ignores_decoy_text() {
    let source = concat!(
        "#+TITLE: 東京\r\n",
        "# A comment with :EXP_RANK: decoy\r\n",
        "* TODO Café\r\n",
        ":PROPERTIES:\r\n:ID: node\r\n:EFFORT: 0:30\r\n:END:\r\n",
        "| Café | :EXP_RANK: decoy |\r\n",
        "$$\\alpha + \\beta$$\r\n",
        "#+begin_src text\r\n:EXP_RANK: decoy\r\n#+end_src\r\n",
        "#+begin_comment\r\n:EXP_RANK: decoy\r\n#+end_comment\r\n",
        ":private:\r\n:EXP_RANK: decoy\r\n:END:\r\n",
        "Tail without newline café",
    );
    let expected = concat!(
        "#+TITLE: 東京\r\n",
        "# A comment with :EXP_RANK: decoy\r\n",
        "* TODO Café\r\n",
        ":PROPERTIES:\r\n:ID: node\r\n:EFFORT: 0:30\r\n:EXP_RANK: m2\r\n:END:\r\n",
        "| Café | :EXP_RANK: decoy |\r\n",
        "$$\\alpha + \\beta$$\r\n",
        "#+begin_src text\r\n:EXP_RANK: decoy\r\n#+end_src\r\n",
        "#+begin_comment\r\n:EXP_RANK: decoy\r\n#+end_comment\r\n",
        ":private:\r\n:EXP_RANK: decoy\r\n:END:\r\n",
        "Tail without newline café",
    );
    assert_eq!(
        edit(
            source,
            source,
            EditTarget::Id("node"),
            Edit::Property {
                name: "EXP_RANK",
                value: "m2",
            },
        )
        .unwrap(),
        expected
    );
}

#[test]
fn refuses_duplicate_targets_and_fields() {
    let source =
        "* Café\n:PROPERTIES:\n:ID: dup\n:END:\n* Another\n:PROPERTIES:\n:id: dup\n:END:\n";
    for target in [FIRST, EditTarget::Id("dup")] {
        assert!(matches!(
            edit(source, source, target, Edit::Title("New")),
            Err(EditError::Ambiguous(_))
        ));
    }
    for (source, change) in [
        (
            "* Node\n:PROPERTIES:\n:EFFORT: 0:30\n:effort+: 0:15\n:END:\n",
            Edit::Property {
                name: "EFFORT",
                value: "1:30",
            },
        ),
        (
            "* Node\nDEADLINE: <2026-12-19> DEADLINE: <2026-12-20>\n",
            Edit::Planning(PlanningKind::Deadline, "<2026-12-21>"),
        ),
        (
            "* Node\n:LOGBOOK:\n:END:\n:LOGBOOK:\n:END:\n",
            Edit::PrependLog(LogEntry::Note("Ambiguous")),
        ),
    ] {
        assert!(matches!(
            edit(source, source, FIRST, change),
            Err(EditError::Ambiguous(_))
        ));
    }
}

#[test]
fn refuses_edits_that_guess_syntax_or_change_structure() {
    for (source, change) in [
        ("* Café\n", Edit::Title("TODO reinterpret")),
        ("* Café\n", Edit::Title("Café :tag:")),
        ("* Café :literal: :tag:\n", Edit::Tags("")),
        ("* Café\n", Edit::Title("New\n* Node")),
        (
            "* Café\n",
            Edit::Property {
                name: "ID",
                value: "new",
            },
        ),
        (
            "* Café\n",
            Edit::Property {
                name: "EFFORT",
                value: "1:30\n:END:",
            },
        ),
        (
            "* Café\n",
            Edit::Planning(PlanningKind::Closed, "<2026-12-19>"),
        ),
        (
            "* Café\nSCHEDULED: <bad>\n",
            Edit::Planning(PlanningKind::Closed, "[2026-12-19]"),
        ),
        (
            "* Café\nscheduled: <2026-12-19>\n",
            Edit::PrependLog(LogEntry::Note("New note")),
        ),
        ("* Café\n:PRIVATE:\n* hidden\n", Edit::Title("New")),
        (
            "* Café\n<<<<<<< HEAD\n=======\n>>>>>>> other\n",
            Edit::Title("New"),
        ),
        (
            "* Café\n\n:PROPERTIES:\n:ID: hidden\n:END:\n",
            Edit::Title("New"),
        ),
        (
            "* Café\n#+TODO: TODO | DONE\n#+TODO: OPEN | CLOSED\n",
            Edit::Keyword("DONE"),
        ),
        ("* COMMENT Café\n", Edit::Title("New")),
        (
            "* Café\n",
            Edit::PrependLog(LogEntry::Note("unfinished \\\\")),
        ),
    ] {
        assert!(
            matches!(
                edit(source, source, FIRST, change),
                Err(EditError::Unsupported(_) | EditError::Invalid(_)),
            ),
            "{source:?} {change:?}"
        );
    }

    let source = ":PROPERTIES:\n:EXP_SCHEMA: 2\n:END:\n#+TITLE: Café\n";
    assert!(matches!(
        edit(
            source,
            source,
            EditTarget::File,
            Edit::Property {
                name: "EFFORT",
                value: "0:30"
            }
        ),
        Err(EditError::Unsupported(_)),
    ));
}

#[test]
fn relationship_and_body_and_delete_edits_patch_exact_spans() {
    use exponential_org::{RelationshipKind, parse};
    let source = concat!(
        "* TODO Alpha :tag:\n:PROPERTIES:\n:ID: alpha\n:END:\nBody\n\n",
        "* NEXT Beta\n:PROPERTIES:\n:ID: beta\n:END:\n",
        "* NEXT Created\n:PROPERTIES:\n:ID: created\n:END:\n",
    );
    let with_relation = edit(
        source,
        source,
        EditTarget::Id("beta"),
        Edit::AddRelationship {
            kind: RelationshipKind::DependsOn,
            target: "alpha",
        },
    )
    .unwrap();
    assert_eq!(
        with_relation,
        source.replace("* NEXT Created", "Depends on: [[id:alpha]]\n* NEXT Created")
    );
    assert_eq!(
        parse(&with_relation).headlines[1]
            .section
            .relationships
            .len(),
        1
    );
    let removed = edit(
        &with_relation,
        &with_relation,
        EditTarget::Id("beta"),
        Edit::RemoveRelationship {
            kind: RelationshipKind::DependsOn,
            target: "alpha",
        },
    )
    .unwrap();
    assert_eq!(removed, source);
    let with_body = edit(
        source,
        source,
        EditTarget::Id("alpha"),
        Edit::Body("New body\n- [ ] item\n"),
    )
    .unwrap();
    assert_eq!(
        with_body,
        source.replace("Body\n", "New body\n- [ ] item\n")
    );
    let deleted = edit(&with_body, &with_body, EditTarget::Id("beta"), Edit::Delete).unwrap();
    assert_eq!(
        deleted,
        with_body.replace("* NEXT Beta\n:PROPERTIES:\n:ID: beta\n:END:\n", "")
    );
}

#[test]
fn body_edit_preserves_eof_newlines_and_rejects_structural_injection() {
    use exponential_org::EditTarget;

    let lf_end = "* TODO Node\n:PROPERTIES:\n:ID: node\n:END:\nOld\n";
    let crlf_end = "* TODO Node\r\n:PROPERTIES:\r\n:ID: node\r\n:END:\r\nOld\r\n";
    for (source, newline, old_line) in [(lf_end, "\n", "Old\n"), (crlf_end, "\r\n", "Old\r\n")] {
        assert_eq!(
            edit(source, source, EditTarget::Id("node"), Edit::Body("New")),
            Ok(source.replace(old_line, &format!("New{newline}")))
        );
        assert_eq!(
            edit(
                source,
                source,
                EditTarget::Id("node"),
                Edit::Body(&format!("New{newline}"))
            ),
            Ok(source.replace(old_line, &format!("New{newline}")))
        );
        assert_eq!(
            edit(source, source, EditTarget::Id("node"), Edit::Body("")),
            Ok(source.replace(old_line, ""))
        );
    }
    let lf_no_end = "* TODO Node\n:PROPERTIES:\n:ID: node\n:END:\nOld";
    let crlf_no_end = "* TODO Node\r\n:PROPERTIES:\r\n:ID: node\r\n:END:\r\nOld";
    for source in [lf_no_end, crlf_no_end] {
        assert_eq!(
            edit(source, source, EditTarget::Id("node"), Edit::Body("New")),
            Ok(source.replace("Old", "New"))
        );
    }
    let valid = "Text\n- [ ] item\n";
    assert_eq!(
        edit(lf_end, lf_end, EditTarget::Id("node"), Edit::Body(valid)),
        Ok(lf_end.replace("Old\n", valid))
    );
    for bad in [
        ":LOGBOOK:\n- State (\"DONE\")\n:END:\n",
        "Body\n:LOGBOOK:\n- State (\"DONE\")\n:END:\n",
        ":PROPERTIES:\n:X: 1\n:END:\n",
        "#+begin_src sh\necho x\n#+end_src\n",
        "# comment\n",
        "** Injected\n",
        "SCHEDULED: <2026-12-26 Sat>\n",
        ":SECRET:  \nsecret\n:END:  ",
        "Local Variables:\nmode: text\nEnd:",
        "text\nLocal Variables:  \nmode: text\nEnd:",
    ] {
        assert!(
            edit(lf_end, lf_end, EditTarget::Id("node"), Edit::Body(bad)).is_err(),
            "accepted structural body injection {bad:?}"
        );
    }
}

#[test]
fn relationship_edits_preserve_no_final_newline_lf_and_crlf() {
    use exponential_org::{EditTarget, RelationshipKind};

    for newline in ["\n", "\r\n"] {
        let source = format!("* TODO Node{newline}:PROPERTIES:{newline}:ID: node{newline}:END:");
        let with_relation = edit(
            &source,
            &source,
            EditTarget::Id("node"),
            Edit::AddRelationship {
                kind: RelationshipKind::DependsOn,
                target: "other",
            },
        )
        .unwrap();
        assert_eq!(
            with_relation,
            format!("{source}{newline}Depends on: [[id:other]]")
        );
        let removed = edit(
            &with_relation,
            &with_relation,
            EditTarget::Id("node"),
            Edit::RemoveRelationship {
                kind: RelationshipKind::DependsOn,
                target: "other",
            },
        )
        .unwrap();
        assert_eq!(removed, source);

        let source_end = format!("{source}{newline}");
        let added = edit(
            &source_end,
            &source_end,
            EditTarget::Id("node"),
            Edit::AddRelationship {
                kind: RelationshipKind::RelatedTo,
                target: "other",
            },
        )
        .unwrap();
        assert_eq!(
            added,
            format!("{source_end}Related to: [[id:other]]{newline}")
        );
        let removed = edit(
            &added,
            &added,
            EditTarget::Id("node"),
            Edit::RemoveRelationship {
                kind: RelationshipKind::RelatedTo,
                target: "other",
            },
        )
        .unwrap();
        assert_eq!(removed, source_end);
    }
}

#[test]
fn managed_property_bounds_apply_to_generic_edits() {
    let source = "* TODO Node\n:PROPERTIES:\n:ID: node\n:END:\n";
    let too_long = "a".repeat(65);
    for (name, value) in [
        ("EXP_RANK", too_long.as_str()),
        ("EFFORT", "1234567:00"),
        ("EFFORT", "1:60"),
        ("EXP_ENERGY", "extreme"),
    ] {
        assert!(
            edit(
                source,
                source,
                EditTarget::Id("node"),
                Edit::Property { name, value },
            )
            .is_err(),
            "accepted {name}={value:?}"
        );
    }
    for (name, value) in [
        ("EXP_RANK", "a1"),
        ("EFFORT", "1:30"),
        ("EXP_ENERGY", "high"),
    ] {
        assert!(
            edit(
                source,
                source,
                EditTarget::Id("node"),
                Edit::Property { name, value },
            )
            .is_ok()
        );
    }
}

#[test]
fn append_capture_and_append_task_enforce_structure_and_single_line_invariants() {
    use exponential_org::{append_capture, append_task};

    let clean = "* TODO Existing\n";
    for bad_title in ["Buy\rmilk", "Buy\nmilk", "Buy\r\nmilk", "Buy\0milk"] {
        assert!(
            matches!(append_capture(clean, bad_title), Err(EditError::Invalid(_))),
            "append_capture accepted {bad_title:?}"
        );
        assert!(
            matches!(
                append_task(clean, "TODO", bad_title, "task-1"),
                Err(EditError::Invalid(_))
            ),
            "append_task accepted {bad_title:?}"
        );
    }

    for malformed in [
        "\u{feff}* TODO Existing\n",
        "* TODO Existing\r* TODO Second\n",
        "* TODO Existing\r",
        "* TODO Existing\nLocal Variables:\nmode: org\nEnd:\n",
        "* TODO Existing\n  local variables:  \nmode: org\nEnd:\n",
        "* TODO Existing\n# Local Variables:\n# eval: nil\n# End:\n",
        "* TODO Existing\n<<<<<<< HEAD\n=======\n>>>>>>> other\n",
        "* TODO Existing\n#+BEGIN_SRC sh\necho unclosed\n",
        "* TODO Existing\n:CUSTOM:\nunclosed drawer\n",
        "* TODO Existing\n\n:PROPERTIES:\n:ID: misplaced\n:END:\n",
        ":PROPERTIES:\n:EXP_SCHEMA: 2\n:END:\n* TODO Existing\n",
    ] {
        assert!(
            matches!(
                append_capture(malformed, "Buy milk"),
                Err(EditError::Unsupported(_))
            ),
            "append_capture accepted malformed source {malformed:?}"
        );
        assert!(
            matches!(
                append_task(malformed, "TODO", "Buy milk", "task-1"),
                Err(EditError::Unsupported(_))
            ),
            "append_task accepted malformed source {malformed:?}"
        );
    }

    let from_empty = append_capture("", "Buy milk").unwrap();
    assert!(from_empty.created);
    assert_eq!(from_empty.state, "TODO");
    assert_eq!(from_empty.source, "* TODO Buy milk\n");
    assert_eq!(
        edit(
            &from_empty.source,
            &from_empty.source,
            FIRST,
            Edit::Title("Buy oat milk")
        )
        .unwrap(),
        "* TODO Buy oat milk\n"
    );

    let no_eof_nl = append_capture("* TODO Existing", "Buy milk").unwrap();
    assert!(no_eof_nl.created);
    assert_eq!(no_eof_nl.source, "* TODO Existing\n* TODO Buy milk\n");

    let crlf = "#+TODO: INBOX TODO | DONE\r\n* Notes\r\n";
    let captured = append_capture(crlf, "Buy milk").unwrap();
    assert!(captured.created);
    assert_eq!(captured.state, "INBOX");
    assert_eq!(
        captured.source,
        "#+TODO: INBOX TODO | DONE\r\n* Notes\r\n* INBOX Buy milk\r\n"
    );
    let duplicate = append_capture(&captured.source, "Buy milk").unwrap();
    assert!(!duplicate.created);
    assert_eq!(duplicate.source, captured.source);

    let created_task = append_task(clean, "TODO", "Write tests", "id-1").unwrap();
    assert_eq!(
        created_task,
        concat!(
            "* TODO Existing\n",
            "* TODO Write tests\n",
            ":PROPERTIES:\n",
            ":ID: id-1\n",
            ":EXP_TYPE: task\n",
            ":END:\n",
        )
    );
}

#[test]
fn relationship_edits_insert_before_local_variables_footer_and_round_trip() {
    use exponential_org::{RelationshipKind, parse};

    for eol in ["\n", "\r\n"] {
        let with_blank = format!(
            "* TODO Alpha{eol}:PROPERTIES:{eol}:ID: alpha{eol}:END:{eol}Body{eol}{eol}# Local Variables:{eol}# fill-column: 80{eol}# End:{eol}"
        );
        let added = edit(
            &with_blank,
            &with_blank,
            EditTarget::Id("alpha"),
            Edit::AddRelationship {
                kind: RelationshipKind::DependsOn,
                target: "beta",
            },
        )
        .unwrap();
        assert_eq!(
            added,
            format!(
                "* TODO Alpha{eol}:PROPERTIES:{eol}:ID: alpha{eol}:END:{eol}Body{eol}Depends on: [[id:beta]]{eol}{eol}# Local Variables:{eol}# fill-column: 80{eol}# End:{eol}"
            )
        );
        assert_eq!(parse(&added).headlines[0].section.relationships.len(), 1);

        let idempotent = edit(
            &added,
            &added,
            EditTarget::Id("alpha"),
            Edit::AddRelationship {
                kind: RelationshipKind::DependsOn,
                target: "beta",
            },
        )
        .unwrap();
        assert_eq!(idempotent, added);

        let removed = edit(
            &added,
            &added,
            EditTarget::Id("alpha"),
            Edit::RemoveRelationship {
                kind: RelationshipKind::DependsOn,
                target: "beta",
            },
        )
        .unwrap();
        assert_eq!(removed, with_blank);

        let bare_footer = format!(
            "* TODO Alpha{eol}:PROPERTIES:{eol}:ID: alpha{eol}:END:{eol}Local Variables:{eol}mode: org{eol}End:{eol}"
        );
        let added_bare = edit(
            &bare_footer,
            &bare_footer,
            EditTarget::Id("alpha"),
            Edit::AddRelationship {
                kind: RelationshipKind::RelatedTo,
                target: "gamma",
            },
        )
        .unwrap();
        assert_eq!(
            added_bare,
            format!(
                "* TODO Alpha{eol}:PROPERTIES:{eol}:ID: alpha{eol}:END:{eol}Related to: [[id:gamma]]{eol}Local Variables:{eol}mode: org{eol}End:{eol}"
            )
        );
    }

    let empty_body = "* TODO Alpha\n# Local Variables:\n# End:\n";
    let added_empty = edit(
        empty_body,
        empty_body,
        FIRST,
        Edit::AddRelationship {
            kind: RelationshipKind::DependsOn,
            target: "beta",
        },
    )
    .unwrap();
    assert_eq!(
        added_empty,
        "* TODO Alpha\nDepends on: [[id:beta]]\n# Local Variables:\n# End:\n"
    );

    let in_src_block = concat!(
        "* TODO Alpha\n",
        ":PROPERTIES:\n:ID: alpha\n:END:\n",
        "#+BEGIN_SRC org\n",
        "# Local Variables:\n",
        "#+END_SRC\n",
    );
    let after_src = edit(
        in_src_block,
        in_src_block,
        EditTarget::Id("alpha"),
        Edit::AddRelationship {
            kind: RelationshipKind::DependsOn,
            target: "beta",
        },
    )
    .unwrap();
    assert_eq!(
        after_src,
        format!("{in_src_block}Depends on: [[id:beta]]\n")
    );
}

#[test]
fn body_text_reports_the_editable_region_without_metadata_or_trailing_blank_lines() {
    let lf = "* TODO Node\nSCHEDULED: <2026-12-20 Sun 09:30> DEADLINE: <2026-12-24 Thu>\n:PROPERTIES:\n:ID: node\n:EFFORT: 0:45\n:END:\nLine one\nLine two\n\n\n";
    let text = body_text(lf, EditTarget::Id("node")).unwrap();
    assert_eq!(text, "Line one\nLine two\n");
    assert!(!text.contains("SCHEDULED"));
    assert!(!text.contains("DEADLINE"));
    assert!(!text.contains(":PROPERTIES:"));
    assert!(!text.contains(":EFFORT:"));

    let crlf = "* TODO Node\r\n:PROPERTIES:\r\n:ID: node\r\n:END:\r\nLine one\r\nLine two\r\n\r\n";
    let text = body_text(crlf, EditTarget::Id("node")).unwrap();
    assert_eq!(text, "Line one\r\nLine two\r\n");
    assert!(text.contains("\r\n"));
    assert!(!text.replace("\r\n", "").contains('\n'));

    let empty = "* TODO Node\n:PROPERTIES:\n:ID: node\n:END:\n";
    assert_eq!(body_text(empty, EditTarget::Id("node")).unwrap(), "");

    let no_final_newline = "* TODO Node\n:PROPERTIES:\n:ID: node\n:END:\nOnly line";
    assert_eq!(
        body_text(no_final_newline, EditTarget::Id("node")).unwrap(),
        "Only line"
    );
}

#[test]
fn body_text_refuses_unsupported_body_structures_and_file_level_targets() {
    let task = |body: &str| format!("* TODO Node\n:PROPERTIES:\n:ID: node\n:END:\n{body}");
    for body in [
        "# comment\n",
        "#+BEGIN_SRC sh\necho x\n#+END_SRC\n",
        "Body\n:LOGBOOK:\n- State \"DONE\"\n:END:\n",
        "Body\n:NOTES:\nnote\n:END:\n",
        "[[id:other][link]]\n",
        "Depends on: [[id:other]]\n",
        "[[attachment:file.txt]]\n",
    ] {
        let source = task(body);
        let result = body_text(&source, EditTarget::Id("node"));
        assert!(
            matches!(result, Err(EditError::Unsupported(_))),
            "body {body:?} should be refused: {result:?}"
        );
    }
    let file_level = ":PROPERTIES:\n:ID: node\n:END:\nBody\n";
    assert!(matches!(
        body_text(file_level, EditTarget::File),
        Err(EditError::Unsupported(_))
    ));
    let by_file_id = body_text(file_level, EditTarget::Id("node"));
    assert!(
        matches!(&by_file_id, Err(EditError::Unsupported(message)) if message.contains("headline")),
        "{by_file_id:?}"
    );
}
