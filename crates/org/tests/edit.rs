use exponential_org::{
    CheckboxState, Edit, EditError, EditTarget, LogEntry, PlanningKind, Priority, edit,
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
        (Edit::Tags(""), ":rust:", ""),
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
