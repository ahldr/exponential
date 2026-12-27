use std::collections::BTreeMap;

use exponential_org::{
    DuplicatePlacement, EditError, EditTarget, ExtractKind, FoldState, ReorderPlacement,
    delete_subtree, demote_subtree, duplicate_subtree, extract_subtree, fold_visibility,
    inline_subtree, parse, promote_subtree, refile_subtree, refile_subtree_to, reorder_subtree,
};

fn visible_text(source: &str, hidden: &[std::ops::Range<usize>]) -> String {
    let mut out = String::new();
    let mut cursor = 0;
    for span in hidden {
        out.push_str(&source[cursor..span.start]);
        cursor = span.end;
    }
    out.push_str(&source[cursor..]);
    out
}

#[test]
fn fold_visibility_handles_folded_children_expanded_and_nested_states() {
    assert_eq!(FoldState::Folded.cycle(), FoldState::Children);
    assert_eq!(FoldState::Children.cycle(), FoldState::Expanded);
    assert_eq!(FoldState::Expanded.cycle(), FoldState::Folded);

    let source = concat!(
        "#+TITLE: Outline\r\n",
        "* A\r\n",
        "body A\r\n",
        "** B\r\n",
        "body B\r\n",
        "*** C\r\n",
        "body C\r\n",
        "** D\r\n",
        "body D\r\n",
        "* E",
    );
    let doc = parse(source);
    let run = |pairs: &[(usize, FoldState)]| {
        let map: BTreeMap<usize, FoldState> = pairs.iter().copied().collect();
        fold_visibility(&doc, |idx| {
            map.get(&idx).copied().unwrap_or(FoldState::Expanded)
        })
    };

    let all_open = run(&[]);
    assert_eq!(all_open.visible_headlines, vec![0, 1, 2, 3, 4]);
    assert!(all_open.hidden_headlines.is_empty());
    assert!(all_open.hidden_spans.is_empty());

    let a_folded = run(&[(0, FoldState::Folded), (1, FoldState::Expanded)]);
    assert_eq!(a_folded.visible_headlines, vec![0, 4]);
    assert_eq!(a_folded.hidden_headlines, vec![1, 2, 3]);
    assert_eq!(
        visible_text(source, &a_folded.hidden_spans),
        "#+TITLE: Outline\r\n* A\r\n* E"
    );

    let a_children = run(&[(0, FoldState::Children), (1, FoldState::Expanded)]);
    assert_eq!(a_children.visible_headlines, vec![0, 1, 3, 4]);
    assert_eq!(a_children.hidden_headlines, vec![2]);
    assert_eq!(
        visible_text(source, &a_children.hidden_spans),
        "#+TITLE: Outline\r\n* A\r\n** B\r\n** D\r\n* E"
    );

    let b_children = run(&[(1, FoldState::Children)]);
    assert_eq!(b_children.visible_headlines, vec![0, 1, 2, 3, 4]);
    assert!(b_children.hidden_headlines.is_empty());
    assert_eq!(
        visible_text(source, &b_children.hidden_spans),
        "#+TITLE: Outline\r\n* A\r\nbody A\r\n** B\r\n*** C\r\n** D\r\nbody D\r\n* E"
    );

    let b_folded = run(&[(1, FoldState::Folded)]);
    assert_eq!(b_folded.visible_headlines, vec![0, 1, 3, 4]);
    assert_eq!(b_folded.hidden_headlines, vec![2]);
    assert_eq!(
        visible_text(source, &b_folded.hidden_spans),
        "#+TITLE: Outline\r\n* A\r\nbody A\r\n** B\r\n** D\r\nbody D\r\n* E"
    );

    let leaf_folded = run(&[(4, FoldState::Folded)]);
    assert_eq!(leaf_folded.visible_headlines, vec![0, 1, 2, 3, 4]);
    assert!(leaf_folded.hidden_spans.is_empty());
}

#[test]
fn promote_and_demote_preserve_crlf_comments_drawers_and_opaque_stars() {
    let source = concat!(
        "* Keep\r\n",
        "**\tTODO  Parent [1/2] :tag:\r\n",
        "# comment\r\n",
        ":private:\r\n",
        "* decoy in drawer\r\n",
        ":END:\r\n",
        "#+begin_src org\r\n",
        "* decoy in block\r\n",
        "#+end_src\r\n",
        "**** Skipped child\r\n",
        "* Sibling\r\n",
    );
    let target = EditTarget::HeadlineAt(source.find("**\tTODO").unwrap());
    let demoted = demote_subtree(source, source, target).unwrap();
    let expected_demoted = source
        .replace("**\tTODO", "***\tTODO")
        .replace("**** Skipped child", "***** Skipped child");
    assert_eq!(demoted, expected_demoted);

    let demoted_target = EditTarget::HeadlineAt(demoted.find("***\tTODO").unwrap());
    assert_eq!(
        promote_subtree(&demoted, &demoted, demoted_target).unwrap(),
        source
    );

    assert_eq!(
        promote_subtree(source, source, EditTarget::HeadlineAt(0)),
        Err(EditError::Invalid("cannot promote a level-1 headline"))
    );
}

#[test]
fn reorder_subtree_moves_siblings_and_preserves_exact_bytes() {
    let source = concat!(
        "* One\r\n",
        ":PROPERTIES:\r\n",
        ":ID: one\r\n",
        ":END:\r\n",
        "body one\r\n",
        "* Two\r\n",
        ":PROPERTIES:\r\n",
        ":ID: two\r\n",
        ":END:\r\n",
        "** Child\r\n",
        ":PROPERTIES:\r\n",
        ":ID: child\r\n",
        ":END:\r\n",
        "#+begin_src org\r\n",
        "* decoy\r\n",
        "#+end_src\r\n",
        "* Three\r\n",
    );
    let one = EditTarget::Id("one");
    let child = EditTarget::Id("child");
    let two = EditTarget::Id("two");
    let moved_after = reorder_subtree(source, source, one, two, ReorderPlacement::After).unwrap();
    assert_eq!(
        moved_after,
        concat!(
            "* Two\r\n",
            ":PROPERTIES:\r\n",
            ":ID: two\r\n",
            ":END:\r\n",
            "** Child\r\n",
            ":PROPERTIES:\r\n",
            ":ID: child\r\n",
            ":END:\r\n",
            "#+begin_src org\r\n",
            "* decoy\r\n",
            "#+end_src\r\n",
            "* One\r\n",
            ":PROPERTIES:\r\n",
            ":ID: one\r\n",
            ":END:\r\n",
            "body one\r\n",
            "* Three\r\n",
        )
    );
    assert_eq!(
        reorder_subtree(
            &moved_after,
            &moved_after,
            one,
            two,
            ReorderPlacement::After
        )
        .unwrap(),
        moved_after
    );
    assert_eq!(
        reorder_subtree(source, source, one, two, ReorderPlacement::Before).unwrap(),
        source
    );
    assert_eq!(
        reorder_subtree(source, "changed", one, two, ReorderPlacement::After),
        Err(EditError::StaleRevision)
    );
    assert!(matches!(
        reorder_subtree(source, source, one, one, ReorderPlacement::After),
        Err(EditError::Invalid(_))
    ));
    assert!(matches!(
        reorder_subtree(source, source, one, child, ReorderPlacement::After),
        Err(EditError::Invalid(_))
    ));
    let nested = "* Root\n** Child\n:PROPERTIES:\n:ID: kid\n:END:\n* Other\n";
    assert!(matches!(
        reorder_subtree(
            nested,
            nested,
            EditTarget::Id("kid"),
            EditTarget::HeadlineAt(nested.find("* Other").unwrap()),
            ReorderPlacement::After
        ),
        Err(EditError::Invalid(_))
    ));
}

#[test]
fn refile_within_document_adjusts_levels_and_rejects_cycles() {
    let source = concat!(
        "* Source\r\n",
        "** Moving\r\n",
        "body\r\n",
        "*** Nested\r\n",
        "* Dest\r\n",
        "** Existing",
    );
    let moving = EditTarget::HeadlineAt(source.find("** Moving").unwrap());
    let dest = EditTarget::HeadlineAt(source.find("** Existing").unwrap());
    let refiled = refile_subtree(source, source, moving, dest).unwrap();
    assert_eq!(
        refiled,
        concat!(
            "* Source\r\n",
            "* Dest\r\n",
            "** Existing\r\n",
            "*** Moving\r\n",
            "body\r\n",
            "**** Nested\r\n",
        )
    );

    let top = refile_subtree(
        &refiled,
        &refiled,
        moving_at(&refiled, "*** Moving"),
        EditTarget::File,
    )
    .unwrap();
    assert_eq!(
        top,
        concat!(
            "* Source\r\n",
            "* Dest\r\n",
            "** Existing\r\n",
            "* Moving\r\n",
            "body\r\n",
            "** Nested\r\n",
        )
    );

    let into_parent = "* Dest\n** First\n** Second\n";
    assert_eq!(
        refile_subtree(
            into_parent,
            into_parent,
            moving_at(into_parent, "** First"),
            moving_at(into_parent, "* Dest"),
        )
        .unwrap(),
        "* Dest\n** Second\n** First\n"
    );
    assert_eq!(
        refile_subtree(
            into_parent,
            into_parent,
            moving_at(into_parent, "** Second"),
            moving_at(into_parent, "* Dest"),
        )
        .unwrap(),
        into_parent
    );

    assert!(matches!(
        refile_subtree(source, source, moving, moving),
        Err(EditError::Invalid(_))
    ));
    assert!(matches!(
        refile_subtree(source, source, moving, moving_at(source, "*** Nested")),
        Err(EditError::Invalid(_))
    ));
}

#[test]
fn refile_across_documents_moves_without_duplicating_and_checks_collisions() {
    let source = concat!(
        "* Keep\n",
        "** Move\n",
        ":PROPERTIES:\n",
        ":ID: move-1\n",
        ":END:\n",
        "*** Child\n",
    );
    let dest = "* Target";
    let result = refile_subtree_to(
        source,
        source,
        EditTarget::Id("move-1"),
        dest,
        dest,
        EditTarget::HeadlineAt(0),
    )
    .unwrap();
    assert_eq!(result.source, "* Keep\n");
    assert_eq!(
        result.destination,
        concat!(
            "* Target\n",
            "** Move\n",
            ":PROPERTIES:\n",
            ":ID: move-1\n",
            ":END:\n",
            "*** Child\n",
        )
    );

    assert!(matches!(
        refile_subtree_to(
            source,
            source,
            EditTarget::Id("move-1"),
            &result.destination,
            &result.destination,
            EditTarget::File,
        ),
        Err(EditError::Ambiguous(_))
    ));
}

#[test]
fn extract_and_inline_standalone_task_matches_schema_v1() {
    let project = concat!(
        ":PROPERTIES:\n",
        ":ID: 01a28f3f-29fa-7638-b952-7824ed323b7c\n",
        ":EXP_SCHEMA: 1\n",
        ":EXP_TYPE: project\n",
        ":END:\n",
        "#+TITLE: Exponential\n",
        "#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED\n",
        "\n",
        "* Org parsing and editing\n",
        ":PROPERTIES:\n",
        ":ID: 01a28f3f-29fa-7638-b952-7825610691e5\n",
        ":EXP_TYPE: epic\n",
        ":END:\n",
        "\n",
        "** ACTIVE Evaluate orgize [1/2] :rust:\n",
        "DEADLINE: <2026-12-24 Thu>\n",
        ":PROPERTIES:\n",
        ":ID: 01a28f3f-29fa-7638-b952-782620487077\n",
        ":EXP_KEY: EXP-42\n",
        ":END:\n",
        "- [X] Check source spans\n",
        "- [ ] Check malformed input\n",
        "\n",
        "** TODO Implement targeted edits\n",
        "Depends on: [[id:01a28f3f-29fa-7638-b952-782620487077][Evaluate orgize]]\n",
    );
    let task_id = "01a28f3f-29fa-7638-b952-782620487077";
    let epic_id = "01a28f3f-29fa-7638-b952-7825610691e5";

    let extracted = extract_subtree(
        project,
        project,
        EditTarget::Id(task_id),
        ExtractKind::Headline,
    )
    .unwrap();
    let expected_task_file = concat!(
        ":PROPERTIES:\n",
        ":EXP_SCHEMA: 1\n",
        ":END:\n",
        "#+TITLE: Evaluate orgize\n",
        "#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED\n",
        "\n",
        "* ACTIVE Evaluate orgize [1/2] :rust:\n",
        "DEADLINE: <2026-12-24 Thu>\n",
        ":PROPERTIES:\n",
        ":ID: 01a28f3f-29fa-7638-b952-782620487077\n",
        ":EXP_KEY: EXP-42\n",
        ":EXP_PARENT: 01a28f3f-29fa-7638-b952-7825610691e5\n",
        ":END:\n",
        "- [X] Check source spans\n",
        "- [ ] Check malformed input\n",
        "\n",
    );
    let expected_source = concat!(
        ":PROPERTIES:\n",
        ":ID: 01a28f3f-29fa-7638-b952-7824ed323b7c\n",
        ":EXP_SCHEMA: 1\n",
        ":EXP_TYPE: project\n",
        ":END:\n",
        "#+TITLE: Exponential\n",
        "#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED\n",
        "\n",
        "* Org parsing and editing\n",
        ":PROPERTIES:\n",
        ":ID: 01a28f3f-29fa-7638-b952-7825610691e5\n",
        ":EXP_TYPE: epic\n",
        ":END:\n",
        "\n",
        "** TODO Implement targeted edits\n",
        "Depends on: [[id:01a28f3f-29fa-7638-b952-782620487077][Evaluate orgize]]\n",
    );
    assert_eq!(extracted.source, expected_source);
    assert_eq!(extracted.extracted, expected_task_file);

    let inlined = inline_subtree(
        &extracted.source,
        &extracted.source,
        EditTarget::Id(epic_id),
        &extracted.extracted,
        &extracted.extracted,
    )
    .unwrap();
    let expected_inlined = concat!(
        ":PROPERTIES:\n",
        ":ID: 01a28f3f-29fa-7638-b952-7824ed323b7c\n",
        ":EXP_SCHEMA: 1\n",
        ":EXP_TYPE: project\n",
        ":END:\n",
        "#+TITLE: Exponential\n",
        "#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED\n",
        "\n",
        "* Org parsing and editing\n",
        ":PROPERTIES:\n",
        ":ID: 01a28f3f-29fa-7638-b952-7825610691e5\n",
        ":EXP_TYPE: epic\n",
        ":END:\n",
        "\n",
        "** TODO Implement targeted edits\n",
        "Depends on: [[id:01a28f3f-29fa-7638-b952-782620487077][Evaluate orgize]]\n",
        "** ACTIVE Evaluate orgize [1/2] :rust:\n",
        "DEADLINE: <2026-12-24 Thu>\n",
        ":PROPERTIES:\n",
        ":ID: 01a28f3f-29fa-7638-b952-782620487077\n",
        ":EXP_KEY: EXP-42\n",
        ":END:\n",
        "- [X] Check source spans\n",
        "- [ ] Check malformed input\n",
        "\n",
    );
    assert_eq!(inlined, expected_inlined);

    let untyped_host = "#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED\n* Inbox\n";
    let kept_parent = inline_subtree(
        untyped_host,
        untyped_host,
        moving_at(untyped_host, "* Inbox"),
        &extracted.extracted,
        &extracted.extracted,
    )
    .unwrap();
    assert!(kept_parent.contains(&format!(":EXP_PARENT: {epic_id}\n")));

    let only_parent = concat!(
        "* Plain task\n",
        ":PROPERTIES:\n",
        ":EXP_PARENT: epic-1\n",
        ":END:\n",
        "body\n",
    );
    let host_with_id = "* Epic\n:PROPERTIES:\n:ID: epic-1\n:END:\n";
    assert_eq!(
        inline_subtree(
            host_with_id,
            host_with_id,
            EditTarget::Id("epic-1"),
            only_parent,
            only_parent,
        )
        .unwrap(),
        "* Epic\n:PROPERTIES:\n:ID: epic-1\n:END:\n** Plain task\nbody\n"
    );
}

#[test]
fn extract_and_inline_container_file_preserves_drawer_body_and_blocks() {
    let project = concat!(
        ":PROPERTIES:\r\n",
        ":ID: proj-1\r\n",
        ":EXP_SCHEMA: 1\r\n",
        ":EXP_TYPE: project\r\n",
        ":END:\r\n",
        "#+TITLE: Project\r\n",
        "#+TODO: INBOX TODO | DONE\r\n",
        "\r\n",
        "* Parsing :core:org:\r\n",
        ":PROPERTIES:\r\n",
        ":ID: epic-1\r\n",
        ":EXP_TYPE: epic\r\n",
        ":END:\r\n",
        "Epic notes.\r\n",
        "#+begin_src org\r\n",
        "#+TITLE: decoy\r\n",
        "#+end_src\r\n",
        "\r\n",
        "*** TODO Deep task\r\n",
        ":PROPERTIES:\r\n",
        ":ID: task-1\r\n",
        ":END:\r\n",
    );
    let result = extract_subtree(
        project,
        project,
        EditTarget::Id("epic-1"),
        ExtractKind::ContainerFile,
    )
    .unwrap();
    let expected_source = concat!(
        ":PROPERTIES:\r\n",
        ":ID: proj-1\r\n",
        ":EXP_SCHEMA: 1\r\n",
        ":EXP_TYPE: project\r\n",
        ":END:\r\n",
        "#+TITLE: Project\r\n",
        "#+TODO: INBOX TODO | DONE\r\n",
        "\r\n",
    );
    let expected_extracted = concat!(
        ":PROPERTIES:\r\n",
        ":EXP_SCHEMA: 1\r\n",
        ":ID: epic-1\r\n",
        ":EXP_TYPE: epic\r\n",
        ":EXP_PARENT: proj-1\r\n",
        ":END:\r\n",
        "#+TITLE: Parsing\r\n",
        "#+TODO: INBOX TODO | DONE\r\n",
        "#+FILETAGS: :core:org:\r\n",
        "Epic notes.\r\n",
        "#+begin_src org\r\n",
        "#+TITLE: decoy\r\n",
        "#+end_src\r\n",
        "\r\n",
        "* TODO Deep task\r\n",
        ":PROPERTIES:\r\n",
        ":ID: task-1\r\n",
        ":END:\r\n",
    );
    assert_eq!(result.source, expected_source);
    assert_eq!(result.extracted, expected_extracted);

    let restored = inline_subtree(
        &result.source,
        &result.source,
        EditTarget::File,
        &result.extracted,
        &result.extracted,
    )
    .unwrap();
    assert_eq!(
        restored,
        project.replace("*** TODO Deep task", "** TODO Deep task")
    );

    let typed_workflow_epic = "* TODO Active epic\n:PROPERTIES:\n:ID: e1\n:EXP_TYPE: epic\n:END:\n";
    assert_eq!(
        extract_subtree(
            typed_workflow_epic,
            typed_workflow_epic,
            EditTarget::Id("e1"),
            ExtractKind::ContainerFile,
        ),
        Err(EditError::Unsupported(
            "headline with workflow keyword must be extracted as a headline"
        ))
    );

    let dated_epic = "* Planned epic\nDEADLINE: <2026-12-24 Thu>\n:PROPERTIES:\n:ID: e2\n:END:\n";
    assert!(matches!(
        extract_subtree(
            dated_epic,
            dated_epic,
            EditTarget::Id("e2"),
            ExtractKind::ContainerFile,
        ),
        Err(EditError::Unsupported(_))
    ));
}

#[test]
fn structural_ops_reject_stale_revisions_duplicate_ids_and_unsupported_inputs() {
    let doc = "* A\n:PROPERTIES:\n:ID: a\n:END:\n** B\n:PROPERTIES:\n:ID: b\n:END:\n";
    let stale = "* A\n:PROPERTIES:\n:ID: a\n:END:\n";
    assert_eq!(
        promote_subtree(doc, stale, EditTarget::Id("b")),
        Err(EditError::StaleRevision)
    );
    assert_eq!(
        demote_subtree(doc, stale, EditTarget::Id("a")),
        Err(EditError::StaleRevision)
    );
    assert_eq!(
        refile_subtree(doc, stale, EditTarget::Id("b"), EditTarget::File),
        Err(EditError::StaleRevision)
    );
    assert_eq!(
        refile_subtree_to(doc, doc, EditTarget::Id("b"), doc, stale, EditTarget::File),
        Err(EditError::StaleRevision)
    );
    assert_eq!(
        extract_subtree(doc, stale, EditTarget::Id("b"), ExtractKind::Headline),
        Err(EditError::StaleRevision)
    );
    assert_eq!(
        inline_subtree(doc, doc, EditTarget::File, doc, stale),
        Err(EditError::StaleRevision)
    );

    let dup_descendant = concat!(
        "* Root\n",
        "** Child\n",
        ":PROPERTIES:\n",
        ":ID: dup\n",
        ":END:\n",
        "* Other\n",
        ":PROPERTIES:\n",
        ":ID: dup\n",
        ":END:\n",
    );
    assert!(matches!(
        refile_subtree(
            dup_descendant,
            dup_descendant,
            EditTarget::HeadlineAt(0),
            EditTarget::File,
        ),
        Err(EditError::Ambiguous(_))
    ));
    assert!(matches!(
        extract_subtree(
            dup_descendant,
            dup_descendant,
            EditTarget::HeadlineAt(0),
            ExtractKind::Headline,
        ),
        Err(EditError::Ambiguous(_))
    ));

    let dup_extracted = concat!(
        "* One\n:PROPERTIES:\n:ID: x\n:END:\n",
        "* Two\n:PROPERTIES:\n:ID: x\n:END:\n",
    );
    assert!(matches!(
        inline_subtree(
            "* Host\n",
            "* Host\n",
            EditTarget::File,
            dup_extracted,
            dup_extracted,
        ),
        Err(EditError::Ambiguous(_))
    ));

    let commented = "* COMMENT Draft\n** Sub\n";
    assert_eq!(
        demote_subtree(commented, commented, moving_at(commented, "** Sub")),
        Err(EditError::Unsupported("COMMENT subtree"))
    );
    assert_eq!(
        extract_subtree(doc, doc, EditTarget::File, ExtractKind::Headline),
        Err(EditError::Unsupported("this edit requires a headline"))
    );
    let orphan_parent = ":PROPERTIES:\n:EXP_PARENT: p1\n:END:\n* Task\n";
    assert!(matches!(
        inline_subtree(
            "* Host\n",
            "* Host\n",
            EditTarget::File,
            orphan_parent,
            orphan_parent,
        ),
        Err(EditError::Unsupported(_))
    ));
}

fn moving_at(source: &str, needle: &str) -> EditTarget<'static> {
    EditTarget::HeadlineAt(source.find(needle).unwrap())
}

#[test]
fn delete_subtree_validates_ids_and_preserves_unrelated_bytes() {
    let source = concat!(
        "#+TITLE: Tree\r\n",
        "* TODO Parent\r\n",
        ":PROPERTIES:\r\n",
        ":ID: parent\r\n",
        ":EXTRA: keep\r\n",
        ":END:\r\n",
        "Parent body\r\n",
        "#+begin_src org\r\n",
        "* decoy\r\n",
        "#+end_src\r\n",
        "** NEXT Child\r\n",
        ":PROPERTIES:\r\n",
        ":ID: child\r\n",
        ":END:\r\n",
        "Child body\r\n",
        "* TODO Sibling\r\n",
        ":PROPERTIES:\r\n",
        ":ID: sibling\r\n",
        ":END:\r\n",
    );
    let deleted = delete_subtree(source, source, EditTarget::Id("parent")).unwrap();
    assert_eq!(
        deleted,
        concat!(
            "#+TITLE: Tree\r\n",
            "* TODO Sibling\r\n",
            ":PROPERTIES:\r\n",
            ":ID: sibling\r\n",
            ":END:\r\n",
        )
    );
    assert_eq!(
        delete_subtree(source, "other", EditTarget::Id("parent")),
        Err(EditError::StaleRevision)
    );
    let duplicate = source.replace(":ID: child", ":ID: parent");
    assert!(matches!(
        delete_subtree(&duplicate, &duplicate, EditTarget::Id("parent")),
        Err(EditError::Ambiguous("duplicate ID"))
    ));
    let additive = source.replace(":EXTRA: keep", ":ID+: extra");
    assert!(matches!(
        delete_subtree(&additive, &additive, EditTarget::Id("parent")),
        Err(EditError::Ambiguous(_) | EditError::Invalid(_))
    ));
}

#[test]
fn duplicate_subtree_rewrites_internal_links_and_allocates_fresh_ids() {
    let source = concat!(
        "#+TITLE: Tree\r\n",
        "* TODO Parent :tag:\r\n",
        ":PROPERTIES:\r\n",
        ":ID: parent\r\n",
        ":EXTRA: keep [[id:child][drawer child]]\r\n",
        ":END:\r\n",
        "Parent body [[id:child][child link]] and [[https://example.invalid][site]].\r\n",
        "# comment [[id:outside]] stays literal \r\n",
        "#+begin_src org\r\n",
        "[[id:outside]]\r\n",
        "#+end_src\r\n",
        "** TODO Child\r\n",
        ":PROPERTIES:\r\n",
        ":ID: child\r\n",
        ":NOTE: [[id:parent][drawer root]]\r\n",
        ":END:\r\n",
        "See [[id:parent][root]].\r\n",
        "** TODO Unmanaged child\r\n",
        "No drawer yet.\r\n",
        "* TODO Sibling\r\n",
        ":PROPERTIES:\r\n",
        ":ID: sibling\r\n",
        ":END:\r\n",
    );
    let mut next = 0usize;
    let ids = [
        "00000000-0000-7000-8000-000000000001",
        "00000000-0000-7000-8000-000000000002",
        "00000000-0000-7000-8000-000000000003",
    ];
    let mut allocate = || {
        let id = ids[next].to_owned();
        next += 1;
        id
    };
    let result = duplicate_subtree(
        source,
        source,
        EditTarget::Id("parent"),
        EditTarget::Id("parent"),
        DuplicatePlacement::After,
        &mut allocate,
    )
    .unwrap();
    assert_eq!(result.root_id, "00000000-0000-7000-8000-000000000001");
    assert_eq!(result.nodes.len(), 3);
    assert_eq!(result.nodes[0].old_id.as_deref(), Some("parent"));
    assert_eq!(result.nodes[2].old_id, None);
    let expected_copy = concat!(
        "* TODO Parent :tag:\r\n",
        ":PROPERTIES:\r\n",
        ":ID: 00000000-0000-7000-8000-000000000001\r\n",
        ":EXTRA: keep [[id:00000000-0000-7000-8000-000000000002][drawer child]]\r\n",
        ":END:\r\n",
        "Parent body [[id:00000000-0000-7000-8000-000000000002][child link]] and [[https://example.invalid][site]].\r\n",
        "# comment [[id:outside]] stays literal \r\n",
        "#+begin_src org\r\n",
        "[[id:outside]]\r\n",
        "#+end_src\r\n",
        "** TODO Child\r\n",
        ":PROPERTIES:\r\n",
        ":ID: 00000000-0000-7000-8000-000000000002\r\n",
        ":NOTE: [[id:00000000-0000-7000-8000-000000000001][drawer root]]\r\n",
        ":END:\r\n",
        "See [[id:00000000-0000-7000-8000-000000000001][root]].\r\n",
        "** TODO Unmanaged child\r\n",
        ":PROPERTIES:\r\n",
        ":ID: 00000000-0000-7000-8000-000000000003\r\n",
        ":END:\r\n",
        "No drawer yet.\r\n",
    );
    let expected = source.replace("* TODO Sibling", &format!("{expected_copy}* TODO Sibling"));
    assert_eq!(result.source, expected);
    let parsed = parse(&result.source);
    assert_eq!(parsed.headlines.len(), 7);
    assert_eq!(
        duplicate_subtree(
            source,
            "changed",
            EditTarget::Id("parent"),
            EditTarget::Id("parent"),
            DuplicatePlacement::After,
            &mut || "00000000-0000-7000-8000-000000000009".to_owned(),
        ),
        Err(EditError::StaleRevision)
    );
}

#[test]
fn duplicate_subtree_refuses_external_links_duplicate_ids_and_inheritance_changes() {
    let external = concat!(
        "* TODO Parent\r\n",
        ":PROPERTIES:\r\n",
        ":ID: parent\r\n",
        ":END:\r\n",
        "See [[id:outside]].\r\n",
        "* TODO Outside\r\n",
        ":PROPERTIES:\r\n",
        ":ID: outside\r\n",
        ":END:\r\n",
    );
    let mut allocate = || "00000000-0000-7000-8000-000000000001".to_owned();
    assert!(matches!(
        duplicate_subtree(
            external,
            external,
            EditTarget::Id("parent"),
            EditTarget::Id("parent"),
            DuplicatePlacement::After,
            &mut allocate,
        ),
        Err(EditError::Invalid(_))
    ));
    let drawer_external = concat!(
        "* TODO Parent\r\n",
        ":PROPERTIES:\r\n",
        ":ID: parent\r\n",
        ":NOTE: [[id:outside]]\r\n",
        ":END:\r\n",
    );
    assert!(matches!(
        duplicate_subtree(
            drawer_external,
            drawer_external,
            EditTarget::Id("parent"),
            EditTarget::Id("parent"),
            DuplicatePlacement::After,
            &mut allocate,
        ),
        Err(EditError::Invalid(_))
    ));
    let duplicate_ids = concat!(
        "* TODO Parent\r\n",
        ":PROPERTIES:\r\n",
        ":ID: same\r\n",
        ":END:\r\n",
        "** TODO Child\r\n",
        ":PROPERTIES:\r\n",
        ":ID: same\r\n",
        ":END:\r\n",
    );
    assert!(matches!(
        duplicate_subtree(
            duplicate_ids,
            duplicate_ids,
            EditTarget::Id("same"),
            EditTarget::Id("same"),
            DuplicatePlacement::After,
            &mut allocate,
        ),
        Err(EditError::Ambiguous("duplicate ID"))
    ));
    let inherited = concat!(
        "* TODO Parent :outer:\r\n",
        ":PROPERTIES:\r\n",
        ":ID: parent\r\n",
        ":END:\r\n",
        "** TODO Child\r\n",
        ":PROPERTIES:\r\n",
        ":ID: child\r\n",
        ":END:\r\n",
        "* TODO Other\r\n",
        ":PROPERTIES:\r\n",
        ":ID: other\r\n",
        ":END:\r\n",
    );
    assert!(matches!(
        duplicate_subtree(
            inherited,
            inherited,
            EditTarget::Id("child"),
            EditTarget::Id("other"),
            DuplicatePlacement::LastChild,
            &mut || "00000000-0000-7000-8000-000000000001".to_owned(),
        ),
        Err(EditError::Unsupported(_))
    ));
}

#[test]
fn tree_api_refuses_mixed_id_and_additive_id_properties() {
    let mixed = concat!(
        "* TODO Parent\r\n",
        ":PROPERTIES:\r\n",
        ":ID: parent\r\n",
        ":END:\r\n",
        "** TODO Child\r\n",
        ":PROPERTIES:\r\n",
        ":ID: child\r\n",
        ":ID+: extra\r\n",
        ":END:\r\n",
    );
    assert!(matches!(
        delete_subtree(mixed, mixed, EditTarget::Id("parent")),
        Err(EditError::Invalid(_))
    ));
    assert!(matches!(
        duplicate_subtree(
            mixed,
            mixed,
            EditTarget::Id("parent"),
            EditTarget::Id("parent"),
            DuplicatePlacement::After,
            &mut || "00000000-0000-7000-8000-000000000001".to_owned(),
        ),
        Err(EditError::Invalid(_))
    ));
    let mixed_without_id = mixed.replace(":ID: child\r\n", "");
    assert!(matches!(
        delete_subtree(
            &mixed_without_id,
            &mixed_without_id,
            EditTarget::Id("parent")
        ),
        Err(EditError::Invalid(_))
    ));
}
