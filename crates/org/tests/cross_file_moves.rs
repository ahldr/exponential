use exponential_org::{
    EditError, EditTarget, ExtractKind, extract_subtree, inline_subtree, refile_subtree_to,
};

#[test]
fn extract_and_inline_personal_project_materializes_tags_and_energy() {
    let project = concat!(
        ":PROPERTIES:\n",
        ":ID: 01a28f3f-29fa-7638-b952-78212d35e00b\n",
        ":EXP_SCHEMA: 1\n",
        ":EXP_TYPE: project\n",
        ":EXP_ENERGY: high\n",
        ":END:\n",
        "#+TITLE: Run a half marathon\n",
        "#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED\n",
        "#+FILETAGS: :health:\n",
        "\n",
        "* Training plan :cardio:\n",
        ":PROPERTIES:\n",
        ":ID: 01a28f3f-29fa-7638-b952-78226f263d11\n",
        ":EXP_TYPE: epic\n",
        ":END:\n",
        "\n",
        "** NEXT [#A] Morning run :outdoors:\n",
        "SCHEDULED: <2026-12-21 Mon .+2d>\n",
        ":PROPERTIES:\n",
        ":ID: 01a28f3f-29fa-7638-b952-782342943517\n",
        ":STYLE: habit\n",
        ":EFFORT: 0:45\n",
        ":END:\n",
    );
    let epic_id = "01a28f3f-29fa-7638-b952-78226f263d11";
    let run_id = "01a28f3f-29fa-7638-b952-782342943517";

    let task = extract_subtree(
        project,
        project,
        EditTarget::Id(run_id),
        ExtractKind::Headline,
    )
    .unwrap();
    let expected_task = concat!(
        ":PROPERTIES:\n",
        ":EXP_SCHEMA: 1\n",
        ":END:\n",
        "#+TITLE: Morning run\n",
        "#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED\n",
        "\n",
        "* NEXT [#A] Morning run :health:cardio:outdoors:\n",
        "SCHEDULED: <2026-12-21 Mon .+2d>\n",
        ":PROPERTIES:\n",
        ":ID: 01a28f3f-29fa-7638-b952-782342943517\n",
        ":STYLE: habit\n",
        ":EFFORT: 0:45\n",
        ":EXP_PARENT: 01a28f3f-29fa-7638-b952-78226f263d11\n",
        ":EXP_ENERGY: high\n",
        ":END:\n",
    );
    assert_eq!(task.extracted, expected_task);

    let task_round_trip = inline_subtree(
        &task.source,
        &task.source,
        EditTarget::Id(epic_id),
        &task.extracted,
        &task.extracted,
    )
    .unwrap();
    assert_eq!(task_round_trip, project);

    let epic = extract_subtree(
        project,
        project,
        EditTarget::Id(epic_id),
        ExtractKind::ContainerFile,
    )
    .unwrap();
    let expected_epic = concat!(
        ":PROPERTIES:\n",
        ":EXP_SCHEMA: 1\n",
        ":ID: 01a28f3f-29fa-7638-b952-78226f263d11\n",
        ":EXP_TYPE: epic\n",
        ":EXP_PARENT: 01a28f3f-29fa-7638-b952-78212d35e00b\n",
        ":EXP_ENERGY: high\n",
        ":END:\n",
        "#+TITLE: Training plan\n",
        "#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED\n",
        "#+FILETAGS: :health:cardio:\n",
        "\n",
        "* NEXT [#A] Morning run :outdoors:\n",
        "SCHEDULED: <2026-12-21 Mon .+2d>\n",
        ":PROPERTIES:\n",
        ":ID: 01a28f3f-29fa-7638-b952-782342943517\n",
        ":STYLE: habit\n",
        ":EFFORT: 0:45\n",
        ":END:\n",
    );
    assert_eq!(epic.extracted, expected_epic);

    let epic_round_trip = inline_subtree(
        &epic.source,
        &epic.source,
        EditTarget::File,
        &epic.extracted,
        &epic.extracted,
    )
    .unwrap();
    assert_eq!(epic_round_trip, project);

    let with_existing_tag = project.replace(":outdoors:", ":health:outdoors:");
    let deduped = extract_subtree(
        &with_existing_tag,
        &with_existing_tag,
        EditTarget::Id(run_id),
        ExtractKind::Headline,
    )
    .unwrap();
    assert!(
        deduped
            .extracted
            .contains("* NEXT [#A] Morning run :cardio:health:outdoors:\n")
    );
}

#[test]
fn refile_across_files_materializes_missing_metadata_and_preserves_links_and_aliases() {
    let source = concat!(
        ":PROPERTIES:\n",
        ":EXP_ENERGY: high\n",
        ":END:\n",
        "#+TODO: INBOX TODO NEXT ACTIVE | DONE CANCELLED\n",
        "#+FILETAGS: :health:fitness:\n",
        "\n",
        "* Training :cardio:\n",
        "** ACTIVE Morning run  :outdoors:fitness:\n",
        ":PROPERTIES:\n",
        ":ID: run-1\n",
        ":ROAM_ALIASES: \"Morning jog\" run\n",
        ":ROAM_ALIASES+: sprint\n",
        ":END:\n",
        "Depends on: [[id:prereq-1][Warm up]]\n",
        "*** Stretch\n",
        ":PROPERTIES:\n",
        ":ID: stretch-1\n",
        ":END:\n",
    );
    let dest_partial = concat!(
        ":PROPERTIES:\n",
        ":EXP_ENERGY: low\n",
        ":END:\n",
        "#+TODO: INBOX TODO NEXT ACTIVE | DONE CANCELLED\n",
        "#+FILETAGS: :fitness:\n",
        "\n",
        "* Weekly :cardio:\n",
    );

    let moved = refile_subtree_to(
        source,
        source,
        EditTarget::Id("run-1"),
        dest_partial,
        dest_partial,
        EditTarget::HeadlineAt(dest_partial.find("* Weekly").unwrap()),
    )
    .unwrap();
    assert_eq!(
        moved.destination,
        concat!(
            ":PROPERTIES:\n",
            ":EXP_ENERGY: low\n",
            ":END:\n",
            "#+TODO: INBOX TODO NEXT ACTIVE | DONE CANCELLED\n",
            "#+FILETAGS: :fitness:\n",
            "\n",
            "* Weekly :cardio:\n",
            "** ACTIVE Morning run  :health:outdoors:fitness:\n",
            ":PROPERTIES:\n",
            ":ID: run-1\n",
            ":ROAM_ALIASES: \"Morning jog\" run\n",
            ":ROAM_ALIASES+: sprint\n",
            ":EXP_ENERGY: high\n",
            ":END:\n",
            "Depends on: [[id:prereq-1][Warm up]]\n",
            "*** Stretch\n",
            ":PROPERTIES:\n",
            ":ID: stretch-1\n",
            ":END:\n",
        )
    );
    assert!(!moved.source.contains("run-1"));
    assert!(!moved.source.contains("stretch-1"));

    let dest_matching = concat!(
        ":PROPERTIES:\n",
        ":EXP_ENERGY: high\n",
        ":END:\n",
        "#+TODO: INBOX TODO NEXT ACTIVE | DONE CANCELLED\n",
        "#+FILETAGS: :health:fitness:\n",
        "\n",
        "* Weekly :cardio:\n",
    );
    let skipped = refile_subtree_to(
        source,
        source,
        EditTarget::Id("run-1"),
        dest_matching,
        dest_matching,
        EditTarget::HeadlineAt(dest_matching.find("* Weekly").unwrap()),
    )
    .unwrap();
    assert_eq!(
        skipped.destination,
        concat!(
            ":PROPERTIES:\n",
            ":EXP_ENERGY: high\n",
            ":END:\n",
            "#+TODO: INBOX TODO NEXT ACTIVE | DONE CANCELLED\n",
            "#+FILETAGS: :health:fitness:\n",
            "\n",
            "* Weekly :cardio:\n",
            "** ACTIVE Morning run  :outdoors:fitness:\n",
            ":PROPERTIES:\n",
            ":ID: run-1\n",
            ":ROAM_ALIASES: \"Morning jog\" run\n",
            ":ROAM_ALIASES+: sprint\n",
            ":END:\n",
            "Depends on: [[id:prereq-1][Warm up]]\n",
            "*** Stretch\n",
            ":PROPERTIES:\n",
            ":ID: stretch-1\n",
            ":END:\n",
        )
    );

    let crlf_source = ":PROPERTIES:\r\n:EXP_ENERGY: high\r\n:END:\r\n* Parent\r\n** Task";
    let crlf_dest = "* Target\r\n";
    let crlf_moved = refile_subtree_to(
        crlf_source,
        crlf_source,
        EditTarget::HeadlineAt(crlf_source.find("** Task").unwrap()),
        crlf_dest,
        crlf_dest,
        EditTarget::HeadlineAt(0),
    )
    .unwrap();
    assert_eq!(
        crlf_moved.destination,
        "* Target\r\n** Task\r\n:PROPERTIES:\r\n:EXP_ENERGY: high\r\n:END:"
    );
}

#[test]
fn cross_file_moves_reject_incompatible_workflows() {
    let custom = "#+TODO: TODO ACTIVE | DONE CANCELLED\n* ACTIVE Build\n";
    let default_dest = "* Inbox\n";
    assert_eq!(
        refile_subtree_to(
            custom,
            custom,
            EditTarget::HeadlineAt(custom.find("* ACTIVE").unwrap()),
            default_dest,
            default_dest,
            EditTarget::File,
        ),
        Err(EditError::Unsupported(
            "destination workflow does not recognize moving keyword"
        ))
    );
    assert_eq!(
        inline_subtree(default_dest, default_dest, EditTarget::File, custom, custom),
        Err(EditError::Unsupported(
            "destination workflow does not recognize moving keyword"
        ))
    );

    let flipped_dest = "#+TODO: DONE | TODO\n* Inbox\n";
    let todo_src = "* TODO Ship\n";
    assert_eq!(
        refile_subtree_to(
            todo_src,
            todo_src,
            EditTarget::HeadlineAt(0),
            flipped_dest,
            flipped_dest,
            EditTarget::File,
        ),
        Err(EditError::Unsupported(
            "destination workflow gives moving keyword different terminal semantics"
        ))
    );
    assert_eq!(
        inline_subtree(
            flipped_dest,
            flipped_dest,
            EditTarget::File,
            todo_src,
            todo_src
        ),
        Err(EditError::Unsupported(
            "destination workflow gives moving keyword different terminal semantics"
        ))
    );

    let ambiguous = "#+SEQ_TODO: TODO | DONE\n* TODO Ambiguous\n";
    assert_eq!(
        refile_subtree_to(
            ambiguous,
            ambiguous,
            EditTarget::HeadlineAt(ambiguous.find("* TODO").unwrap()),
            default_dest,
            default_dest,
            EditTarget::File,
        ),
        Err(EditError::Unsupported("ambiguous workflow declaration"))
    );
}

#[test]
fn inline_subtree_materializes_file_metadata_and_strips_redundant_values() {
    let standalone = concat!(
        ":PROPERTIES:\n",
        ":EXP_SCHEMA: 1\n",
        ":EXP_ENERGY: high\n",
        ":DIR: assets/shared\n",
        ":END:\n",
        "#+FILETAGS: :health:solo:\n",
        "\n",
        "* Task one :health:\n",
        "See [[attachment:plan.pdf]].\n",
        "\n",
        "* Task two\n",
        "No attachments.\n",
    );
    let target = "#+FILETAGS: :health:\n* Host\n";
    let inlined = inline_subtree(
        target,
        target,
        EditTarget::HeadlineAt(target.find("* Host").unwrap()),
        standalone,
        standalone,
    )
    .unwrap();
    assert_eq!(
        inlined,
        concat!(
            "#+FILETAGS: :health:\n",
            "* Host\n",
            "** Task one :solo:\n",
            ":PROPERTIES:\n",
            ":EXP_ENERGY: high\n",
            ":DIR: assets/shared\n",
            ":END:\n",
            "See [[attachment:plan.pdf]].\n",
            "\n",
            "** Task two :solo:\n",
            ":PROPERTIES:\n",
            ":EXP_ENERGY: high\n",
            ":END:\n",
            "No attachments.\n",
        )
    );

    let only_inherited_tag = "* Task :health:\n";
    let stripped_tag = inline_subtree(
        target,
        target,
        EditTarget::File,
        only_inherited_tag,
        only_inherited_tag,
    )
    .unwrap();
    assert_eq!(stripped_tag, "#+FILETAGS: :health:\n* Host\n* Task\n");

    let shadowed_container = concat!(
        ":PROPERTIES:\n",
        ":ID: cont-1\n",
        ":EXP_SCHEMA: 1\n",
        ":EXP_TYPE: epic\n",
        ":DIR: shared\n",
        ":ATTACH_DIR: legacy\n",
        ":END:\n",
        "#+TITLE: Shadowed\n",
    );
    let dir_target = ":PROPERTIES:\n:DIR: shared\n:END:\n* Host\n";
    let kept_shadowed = inline_subtree(
        dir_target,
        dir_target,
        EditTarget::File,
        shadowed_container,
        shadowed_container,
    )
    .unwrap();
    assert!(kept_shadowed.contains(":DIR: shared\n:ATTACH_DIR: legacy\n"));
}

#[test]
fn attachment_dir_inheritance_is_preserved_across_file_moves() {
    let source = concat!(
        ":PROPERTIES:\n",
        ":ID: proj-1\n",
        ":EXP_SCHEMA: 1\n",
        ":EXP_TYPE: project\n",
        ":ATTACH_DIR: assets/run\n",
        ":END:\n",
        "#+TITLE: Marathon\n",
        "\n",
        "* Training\n",
        ":PROPERTIES:\n",
        ":ID: epic-1\n",
        ":EXP_TYPE: epic\n",
        ":END:\n",
        "** Route\n",
        ":PROPERTIES:\n",
        ":ID: route-1\n",
        ":END:\n",
        "See [[attachment:route.gpx]] and [[id:proj-1][Marathon]].\n",
        "\n",
        "* Local attach\n",
        "** Custom\n",
        ":PROPERTIES:\n",
        ":ID: custom-1\n",
        ":DIR: local/custom\n",
        ":END:\n",
        "See [[attachment:note.pdf]].\n",
        "\n",
        "* Plain note\n",
        ":PROPERTIES:\n",
        ":ID: plain-1\n",
        ":END:\n",
    );

    let extracted_epic = extract_subtree(
        source,
        source,
        EditTarget::Id("epic-1"),
        ExtractKind::ContainerFile,
    )
    .unwrap();
    assert_eq!(
        extracted_epic.extracted,
        concat!(
            ":PROPERTIES:\n",
            ":EXP_SCHEMA: 1\n",
            ":ID: epic-1\n",
            ":EXP_TYPE: epic\n",
            ":EXP_PARENT: proj-1\n",
            ":DIR: assets/run\n",
            ":END:\n",
            "#+TITLE: Training\n",
            "\n",
            "* Route\n",
            ":PROPERTIES:\n",
            ":ID: route-1\n",
            ":END:\n",
            "See [[attachment:route.gpx]] and [[id:proj-1][Marathon]].\n",
            "\n",
        )
    );

    let round_trip = inline_subtree(
        &extracted_epic.source,
        &extracted_epic.source,
        EditTarget::File,
        &extracted_epic.extracted,
        &extracted_epic.extracted,
    )
    .unwrap();
    assert!(!round_trip.contains(":DIR: assets/run\n"));
    assert!(round_trip.contains(":ATTACH_DIR: assets/run\n"));

    let dest_without_dir = "* Target\n";
    let refiled_need_dir = refile_subtree_to(
        source,
        source,
        EditTarget::Id("route-1"),
        dest_without_dir,
        dest_without_dir,
        EditTarget::HeadlineAt(0),
    )
    .unwrap();
    assert_eq!(
        refiled_need_dir.destination,
        concat!(
            "* Target\n",
            "** Route\n",
            ":PROPERTIES:\n",
            ":ID: route-1\n",
            ":DIR: assets/run\n",
            ":END:\n",
            "See [[attachment:route.gpx]] and [[id:proj-1][Marathon]].\n",
            "\n",
        )
    );

    let dest_same_dir = ":PROPERTIES:\n:DIR: assets/run\n:END:\n* Target\n";
    let refiled_same_dir = refile_subtree_to(
        source,
        source,
        EditTarget::Id("route-1"),
        dest_same_dir,
        dest_same_dir,
        EditTarget::File,
    )
    .unwrap();
    assert!(
        !refiled_same_dir
            .destination
            .contains("* Route\n:PROPERTIES:\n:ID: route-1\n:DIR:")
    );

    let refiled_local_dir = refile_subtree_to(
        source,
        source,
        EditTarget::Id("custom-1"),
        dest_without_dir,
        dest_without_dir,
        EditTarget::File,
    )
    .unwrap();
    assert!(
        refiled_local_dir
            .destination
            .contains(":DIR: local/custom\n")
    );
    assert!(!refiled_local_dir.destination.contains(":DIR: assets/run\n"));

    let refiled_plain = refile_subtree_to(
        source,
        source,
        EditTarget::Id("plain-1"),
        dest_without_dir,
        dest_without_dir,
        EditTarget::File,
    )
    .unwrap();
    assert!(!refiled_plain.destination.contains(":DIR:"));
}

#[test]
fn cross_file_moves_reject_malformed_filetags_and_duplicate_inherited_energy() {
    let bad_tags = "#+FILETAGS: broken\n* Task\n";
    let clean = "* Host\n";
    assert_eq!(
        extract_subtree(
            bad_tags,
            bad_tags,
            EditTarget::HeadlineAt(bad_tags.find("* Task").unwrap()),
            ExtractKind::Headline,
        ),
        Err(EditError::Unsupported("malformed #+FILETAGS directive"))
    );
    assert_eq!(
        refile_subtree_to(
            clean,
            clean,
            EditTarget::HeadlineAt(0),
            bad_tags,
            bad_tags,
            EditTarget::File,
        ),
        Err(EditError::Unsupported("malformed #+FILETAGS directive"))
    );

    let dup_energy = concat!(
        ":PROPERTIES:\n",
        ":EXP_ENERGY: low\n",
        ":EXP_ENERGY: high\n",
        ":END:\n",
        "* Task\n",
    );
    assert_eq!(
        refile_subtree_to(
            dup_energy,
            dup_energy,
            EditTarget::HeadlineAt(dup_energy.find("* Task").unwrap()),
            clean,
            clean,
            EditTarget::File,
        ),
        Err(EditError::Ambiguous("duplicate or additive property"))
    );
}

#[test]
fn moving_notes_cannot_turn_title_words_into_workflow_keywords() {
    let source = "* Plan\n** NEXT Steps\n";
    let target = "#+TODO: TODO NEXT | DONE\n* Target\n";
    let heading = EditTarget::HeadlineAt(target.find("* Target").unwrap());
    let expected =
        EditError::Unsupported("destination workflow would assign a keyword to a moved note");
    assert_eq!(
        refile_subtree_to(
            source,
            source,
            EditTarget::HeadlineAt(0),
            target,
            target,
            heading
        ),
        Err(expected)
    );
    assert_eq!(
        inline_subtree(target, target, heading, source, source),
        Err(expected)
    );

    let container = ":PROPERTIES:\n:ID: plan\n:END:\n#+TITLE: NEXT Steps\n";
    assert_eq!(
        inline_subtree(target, target, heading, container, container),
        Err(expected)
    );
}

#[test]
fn moving_an_implicit_attachment_store_cannot_inherit_an_explicit_directory() {
    let source = "* Plan\n** Run\n:PROPERTIES:\n:ID: run\n:END:\n[[attachment:route.gpx]]\n";
    let target = "* Target\n:PROPERTIES:\n:DIR: assets\n:END:\n";
    let heading = EditTarget::HeadlineAt(0);
    let expected =
        EditError::Unsupported("destination would override the implicit attachment directory");
    assert_eq!(
        refile_subtree_to(source, source, heading, target, target, heading),
        Err(expected)
    );
    assert_eq!(
        inline_subtree(target, target, heading, source, source),
        Err(expected)
    );

    let container = ":PROPERTIES:\n:ID: run\n:END:\n#+TITLE: Run\n\n[[attachment:route.gpx]]\n";
    assert_eq!(
        inline_subtree(target, target, heading, container, container),
        Err(expected)
    );
}

#[test]
fn container_title_attachment_keeps_its_inherited_directory() {
    let source = "* Plan\n** [[attachment:route.gpx][Run]]\n:PROPERTIES:\n:ID: route\n:END:\n";
    let target = "* Target\n:PROPERTIES:\n:DIR: target-assets\n:END:\n";
    let extract = |source: &str| {
        extract_subtree(
            source,
            source,
            EditTarget::Id("route"),
            ExtractKind::ContainerFile,
        )
        .unwrap()
        .extracted
    };
    let implicit = extract(source);
    assert_eq!(
        inline_subtree(
            target,
            target,
            EditTarget::HeadlineAt(0),
            &implicit,
            &implicit
        ),
        Err(EditError::Unsupported(
            "destination would override the implicit attachment directory"
        ))
    );

    let explicit = extract(&source.replace(
        "* Plan\n",
        "* Plan\n:PROPERTIES:\n:DIR: source-assets\n:END:\n",
    ));
    let inlined = inline_subtree(
        target,
        target,
        EditTarget::HeadlineAt(0),
        &explicit,
        &explicit,
    )
    .unwrap();
    assert_eq!(
        inlined,
        format!(
            "{target}** [[attachment:route.gpx][Run]]\n:PROPERTIES:\n:ID: route\n:DIR: source-assets\n:END:\n"
        )
    );
}

#[test]
fn moving_an_attachment_free_root_still_checks_directory_properties() {
    let target = "* Target\n";
    for properties in [":DIR: one\n:DIR: two\n", ":DIR+: assets\n"] {
        let source = format!("* Move\n:PROPERTIES:\n:ID: move\n{properties}:END:\n");
        let err = EditError::Ambiguous("duplicate or additive property");
        assert_eq!(
            refile_subtree_to(
                &source,
                &source,
                EditTarget::Id("move"),
                target,
                target,
                EditTarget::HeadlineAt(0)
            ),
            Err(err)
        );
        assert_eq!(
            extract_subtree(
                &source,
                &source,
                EditTarget::Id("move"),
                ExtractKind::ContainerFile
            ),
            Err(err)
        );
    }
}

#[test]
fn inline_container_preserves_pre_drawer_preamble_and_rejects_title_injection() {
    let target = "* Host\n";
    let heading = EditTarget::HeadlineAt(0);
    let container_with_preamble = concat!(
        "# -*- mode: org -*-\n",
        "# File author comment\n",
        "\n",
        ":PROPERTIES:\n",
        ":ID: cont-1\n",
        ":EXP_SCHEMA: 1\n",
        ":EXP_TYPE: epic\n",
        ":END:\n",
        "#+TITLE: Training plan\n",
        "#+FILETAGS: :cardio:\n",
        "\n",
        "Intro body\n",
    );
    let inlined = inline_subtree(
        target,
        target,
        heading,
        container_with_preamble,
        container_with_preamble,
    )
    .unwrap();
    assert_eq!(
        inlined,
        concat!(
            "* Host\n",
            "** Training plan :cardio:\n",
            ":PROPERTIES:\n",
            ":ID: cont-1\n",
            ":EXP_TYPE: epic\n",
            ":END:\n",
            "# -*- mode: org -*-\n",
            "# File author comment\n",
            "\n",
            "\n",
            "Intro body\n",
        )
    );

    for bad_title in [
        "[#A] Priority injection",
        "[#Z] Priority-like injection",
        "Title :injected:",
    ] {
        for extra in ["", "#+FILETAGS: :real:\n"] {
            let container =
                format!(":PROPERTIES:\n:ID: cont-bad\n:END:\n#+TITLE: {bad_title}\n{extra}");
            assert!(
                matches!(
                    inline_subtree(target, target, heading, &container, &container),
                    Err(EditError::Invalid(_))
                ),
                "expected metadata injection rejection for {bad_title:?} ({extra:?})"
            );
        }
    }

    for comment_title in ["COMMENT", "COMMENT Secret", "COMMENT\tSecret"] {
        let container =
            format!(":PROPERTIES:\n:ID: cont-comment\n:END:\n#+TITLE: {comment_title}\n");
        assert_eq!(
            inline_subtree(target, target, heading, &container, &container),
            Err(EditError::Unsupported("COMMENT subtree"))
        );
    }
}

#[test]
fn inline_headlines_uses_source_workflow_for_comment_and_validates_fields() {
    let custom_target = "#+TODO: OPEN NEXT | DONE\n#+FILETAGS: :health:\n* Host\n";
    let host = EditTarget::HeadlineAt(custom_target.find("* Host").unwrap());

    for commented in [
        "#+TODO: OPEN NEXT | DONE\n* OPEN COMMENT Secret\n",
        "#+TODO: OPEN NEXT | DONE\n* OPEN [#A] COMMENT Secret\n",
    ] {
        assert_eq!(
            inline_subtree(custom_target, custom_target, host, commented, commented),
            Err(EditError::Unsupported("COMMENT subtree"))
        );
    }

    let tag_reinterpretation = "* Task :literal: :health:\n";
    assert!(matches!(
        inline_subtree(
            custom_target,
            custom_target,
            host,
            tag_reinterpretation,
            tag_reinterpretation,
        ),
        Err(EditError::Invalid(_))
    ));

    let valid_custom = "#+TODO: OPEN NEXT | DONE\n* OPEN Morning run :health:\n";
    assert_eq!(
        inline_subtree(
            custom_target,
            custom_target,
            host,
            valid_custom,
            valid_custom
        )
        .unwrap(),
        concat!(
            "#+TODO: OPEN NEXT | DONE\n",
            "#+FILETAGS: :health:\n",
            "* Host\n",
            "** OPEN Morning run\n",
        )
    );
}
