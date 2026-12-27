use std::io::Write;
use std::path::Path;

use exponential_org::{
    AttachmentPathError, CheckboxState, Document, PlanningKind, Priority, RelationshipKind,
    RoamAliasError, Section, Text, Workflow, attachment_base_dir, diagnose, parse,
    parse_roam_aliases, resolve_attachment_path, section_attach_dir, section_roam_aliases,
};

fn property<'a>(section: &Section<'a>, name: &str) -> Option<&'a str> {
    section
        .properties
        .as_ref()?
        .entries
        .iter()
        .find(|property| property.name.as_str() == name)
        .map(|property| property.value.as_str())
}

#[test]
fn diagnoses_conflicts_even_in_opaque_blocks_and_names_conflict_copies() {
    let source = "#+begin_src text\r\n<<<<<<< HEAD\r\nbefore\r\n||||||| base\r\n=======\r\nafter\r\n>>>>>>> branch\r\n#+end_src\r\n";
    let copy = "notes.sync-conflict-20261219-120001-ABC123.org";
    let diagnostics = diagnose(&[(copy, source), ("normal.sync-conflict-notes.org", "")]);
    assert_eq!(diagnostics.len(), 5);
    assert_eq!(diagnostics[0].path, copy);
    assert_eq!(diagnostics[0].source, 0..0);
    assert_eq!(diagnostics[0].message, "Syncthing conflict copy");
    let markers: Vec<_> = diagnostics[1..]
        .iter()
        .map(|diagnostic| {
            assert_eq!(diagnostic.message, "Git conflict marker");
            &source[diagnostic.source.clone()]
        })
        .collect();
    assert_eq!(
        markers,
        ["<<<<<<< HEAD", "||||||| base", "=======", ">>>>>>> branch"]
    );
}

#[test]
fn diagnostics_locate_cross_document_duplicates_and_opaque_structures() {
    let first = ":PROPERTIES:\r\n:ID: café\r\n:EXP_KEY: K-1\r\n:END:\r\n";
    let second = "* TODO Other\r\n:PROPERTIES:\r\n:ID: café\r\n:EXP_KEY: K-1\r\n:EXP_ENERGY: urgent\r\n:END:\r\n#+BEGIN_SRC\r\n:PROPERTIES:\r\n:ID: ignored\r\n";
    let diagnostics = diagnose(&[("a.org", first), ("b.org", second)]);
    assert_eq!(
        diagnostics
            .iter()
            .filter(|item| item.message.contains("duplicate ID"))
            .count(),
        2
    );
    assert_eq!(
        diagnostics
            .iter()
            .filter(|item| item.message.contains("duplicate key"))
            .count(),
        2
    );
    let energy = diagnostics
        .iter()
        .find(|item| item.message == "malformed managed property value")
        .unwrap();
    assert_eq!(energy.path, "b.org");
    assert_eq!(&second[energy.source.clone()], "urgent");
    let block = diagnostics
        .iter()
        .find(|item| item.message == "unclosed Org structure")
        .unwrap();
    assert_eq!(&second[block.source.clone()], "#+BEGIN_SRC");
    assert!(
        !diagnostics
            .iter()
            .any(|item| item.message.contains("ignored"))
    );
}

#[test]
fn template_diagnostics_check_both_kind_and_file() {
    let prefix = "* Template\n:PROPERTIES:\n:EXP_TYPE: note\n";
    let invalid_kind = format!("{prefix}:EXP_TEMPLATE: epic\n:END:\n");
    let valid_kind = format!("{prefix}:EXP_TEMPLATE: task\n:END:\n");
    let diagnostics = diagnose(&[
        ("templates.org", invalid_kind.as_str()),
        ("tasks.org", valid_kind.as_str()),
    ]);
    assert_eq!(diagnostics.len(), 2);
    assert!(diagnostics.iter().any(|item| item.path == "templates.org"
        && item.message == "malformed managed property value"
        && &invalid_kind[item.source.clone()] == "epic"));
    assert!(diagnostics.iter().any(|item| item.path == "tasks.org"
        && item.message == "EXP_TEMPLATE is only allowed in templates.org"
        && &valid_kind[item.source.clone()] == "EXP_TEMPLATE"));
    assert!(diagnose(&[("templates.org", &valid_kind)]).is_empty());
}

#[test]
fn diagnostics_share_region_and_property_parsing() {
    let source = concat!(
        "#+begin_quote\n",
        "#+BEGIN_EXAMPLE\n",
        "# Local Variables:\n",
        "#+END_EXAMPLE\n",
        "#+end_quote\n",
        "* TODO Data\n",
        ":PROPERTIES:\n",
        ":ID:missing-space\n",
        ":EXP_KEY broken\n",
        ":END:\n",
    );
    let diagnostics = diagnose(&[("unicode.org", source)]);
    let malformed: Vec<_> = diagnostics
        .iter()
        .filter(|item| item.message == "malformed managed property syntax")
        .collect();
    assert_eq!(malformed.len(), 2);
    assert_eq!(&source[malformed[0].source.clone()], ":ID:missing-space");
    assert_eq!(&source[malformed[1].source.clone()], ":EXP_KEY broken");
    assert!(
        !diagnostics
            .iter()
            .any(|item| item.message == "unclosed Org structure")
    );
}

#[test]
fn diagnoses_only_active_malformed_filetags_directives() {
    let source = concat!(
        "#+FILETAGS: :bad-tag:\n",
        "#+BEGIN_SRC org\n",
        "#+FILETAGS: :bad-tag:\n",
        "#+END_SRC\n",
        "# #+FILETAGS: :bad-tag:\n",
        "#+FILETAGS: :valid_tag:work2:\n",
    );
    let diagnostics = diagnose(&[("tags.org", source)]);
    assert_eq!(diagnostics.len(), 1);
    assert_eq!(diagnostics[0].path, "tags.org");
    assert_eq!(diagnostics[0].message, "malformed #+FILETAGS directive");
    assert_eq!(
        &source[diagnostics[0].source.clone()],
        "#+FILETAGS: :bad-tag:"
    );
}

#[test]
fn diagnostics_use_shared_unclosed_region_locations() {
    let block = "#+begin_src rust\n# Local Variables:\n";
    let drawer = "* TODO Node\n:PROPERTIES:\n:ID: unfinished\n";
    let diagnostics = diagnose(&[("block.org", block), ("drawer.org", drawer)]);
    assert_eq!(diagnostics.len(), 2);
    assert_eq!(diagnostics[0].path, "block.org");
    assert_eq!(&block[diagnostics[0].source.clone()], "#+begin_src rust");
    assert_eq!(diagnostics[1].path, "drawer.org");
    assert_eq!(&drawer[diagnostics[1].source.clone()], ":PROPERTIES:");
}

#[test]
fn duplicate_diagnostics_are_deterministic_and_bounded() {
    let sources = [
        ("a.org", ":PROPERTIES:\n:ID: same\n:END:\n"),
        ("b.org", ":PROPERTIES:\n:ID: same\n:END:\n"),
        ("c.org", ":PROPERTIES:\n:ID: same\n:END:\n"),
    ];
    let diagnostics = diagnose(&sources);
    let duplicates: Vec<_> = diagnostics
        .iter()
        .filter(|item| item.message.starts_with("duplicate ID"))
        .collect();
    assert_eq!(duplicates.len(), 3);
    assert!(
        duplicates
            .iter()
            .all(|item| item.message == "duplicate ID \"same\" (3 locations)")
    );
    assert_eq!(
        duplicates
            .iter()
            .map(|item| item.path.as_str())
            .collect::<Vec<_>>(),
        ["a.org", "b.org", "c.org"]
    );
}

#[test]
fn rejected_drawers_cannot_introduce_duplicate_identities() {
    let source = concat!(
        "* Broken\n:PROPERTIES:\n#+begin_src org\n:ID: real\n#+end_src\n:END:\n",
        "* Misplaced\ntext\n:PROPERTIES:\n:ID: real\n:END:\n",
        "* Valid\n:PROPERTIES:\n:ID: real\n:END:\n",
    );
    let diagnostics = diagnose(&[("notes.org", source)]);
    assert_eq!(diagnostics.len(), 2);
    assert_eq!(&source[diagnostics[0].source.clone()], "#+begin_src org");
    assert_eq!(diagnostics[1].message, "misplaced property drawer");
}

fn texts<'a>(parts: &[Text<'a>]) -> Vec<&'a str> {
    parts.iter().map(|text| text.as_str()).collect()
}

fn titles<'a>(document: &Document<'a>) -> Vec<&'a str> {
    document
        .headlines
        .iter()
        .map(|headline| headline.title.as_str())
        .collect()
}

#[test]
fn extracts_workflow_and_uses_utf8_byte_spans_without_normalizing() {
    let input = "前\r\n* NEXT [#A] Café  notes [2/5] :é:rust:  \r\n\
                 DEADLINE: <2026-12-24 Thu 09:00-10:00 ++1w>  CLOSED: [2026-12-21 Mon]\r\n\
                 :PROPERTIES:\r\n:ID: Café-ID\r\n:END:\r\n\
                 *** DONE 子\r\n* Back\r\n#+todo: NEXT(n!) | DONE(d@/!)\r\n";
    let doc = parse(input);
    let [parent, child, sibling] = doc.headlines.as_slice() else {
        panic!("expected three headlines");
    };
    assert_eq!(doc.source.as_str(), input);
    assert_eq!(parent.source.span(), 5..47);
    assert_eq!(parent.title.span(), 17..35);
    assert_eq!(&input[parent.title.span()], "Café  notes [2/5]");
    assert_eq!(parent.keyword.unwrap().span(), 7..11);
    assert_eq!(parent.priority.unwrap().0, Priority::High);
    assert_eq!(texts(&parent.tags), ["é", "rust"]);
    assert_eq!(parent.section.progress[0].source.as_str(), "[2/5]");
    assert_eq!(child.parent, Some(0));
    assert_eq!(child.level, 3);
    assert_eq!(sibling.parent, None);
    assert!(parent.subtree.as_str().ends_with("*** DONE 子\r\n"));
    assert!(parent.section.source.as_str().ends_with(":END:\r\n"));
    assert!(child.section.source.as_str().is_empty());
    assert_eq!(child.keyword.unwrap().as_str(), "DONE");
    assert_eq!(property(&parent.section, "ID"), Some("Café-ID"));
    assert_eq!(parent.section.planning[0].kind, PlanningKind::Deadline);
    assert_eq!(
        parent.section.planning[0].timestamp.as_str(),
        "<2026-12-24 Thu 09:00-10:00 ++1w>"
    );
    assert_eq!(parent.section.planning[1].kind, PlanningKind::Closed);
    let Workflow::Declared(keywords) = doc.workflow else {
        panic!("expected a custom sequence");
    };
    assert_eq!(keywords[0].token.as_str(), "NEXT(n!)");
    assert!(!keywords[0].terminal);
    assert_eq!(keywords[1].token.as_str(), "DONE(d@/!)");
    assert!(keywords[1].terminal);
}

#[test]
fn ignores_outline_and_metadata_in_opaque_regions() {
    let doc = parse(concat!(
        "#+TITLE: Safe\n",
        "* TODO Real\n",
        " #+begin_quote\n",
        "#+BEGIN_SRC emacs-lisp\n",
        "#+END_QUOTE\n",
        "#+END_EXAMPLE\n",
        "* fake code heading\n",
        "#+TODO: FAKE\n",
        "[[id:fake-code]]\n",
        "#+BEGIN_SRC fallback is literal text\n",
        " #+eNd_SrC  \n",
        "* fake quote heading\n",
        "#+end_quote\n",
        "#+BEGIN: clocktable\n",
        "* fake dynamic heading\n",
        "#+END:\n",
        ":CUSTOM:\n",
        "* fake drawer heading\n",
        "Depends on: [[id:fake-drawer]]\n",
        ":END:\n",
        "# [[id:fake-comment]]\n",
        ": [[id:fake-fixed-width]]\n",
        "* DONE Still real\n",
        "# Local Variables:\n",
        "# eval: (message \"never evaluated\")\n",
        "* fake footer heading\n",
        "# End:\n",
    ));
    assert_eq!(titles(&doc), ["Real", "Still real"]);
    assert_eq!(texts(&doc.titles), ["Safe"]);
    assert_eq!(doc.workflow, Workflow::Default);
    assert!(
        doc.headlines
            .iter()
            .all(|headline| headline.section.links.is_empty())
    );
}

#[test]
fn malformed_regions_and_fields_do_not_promote_text_to_metadata() {
    for unterminated in ["#+BEGIN_SRC sh\n", ":PROPERTIES:\n:ID: incomplete\n"] {
        let input = format!("* TODO Known\n{unterminated}* TODO Uncertain\n#+TITLE: Uncertain");
        let doc = parse(&input);
        assert_eq!(titles(&doc), ["Known"]);
        assert!(doc.titles.is_empty());
        assert!(doc.headlines[0].section.properties.is_none());
    }

    let doc = parse(concat!(
        "#+TODO: WAIT | WAIT\n",
        "* WAIT [#Z] Keep literal :bad-tag:\n",
        "SCHEDULED: <soon>\n",
        ":PROPERTIES:\n:ID: misplaced\n:END:\n",
        "* TODO Another\n",
        ":PROPERTIES:\n:ID: partial\nnot a property\n:END:\n",
    ));
    assert_eq!(doc.workflow, Workflow::Unsupported);
    assert_eq!(
        titles(&doc),
        ["WAIT [#Z] Keep literal :bad-tag:", "TODO Another"]
    );
    assert!(doc.headlines.iter().all(|heading| {
        heading.keyword.is_none()
            && heading.priority.is_none()
            && heading.section.planning.is_empty()
            && heading.section.properties.is_none()
    }));
    let custom = parse("#+TODO: ready(r) completed(c)\n* completed Delivered\n* TODO Plain");
    assert_eq!(custom.workflow.terminal("ready"), Some(false));
    assert_eq!(custom.workflow.terminal("completed"), Some(true));
    assert_eq!(titles(&custom), ["Delivered", "TODO Plain"]);
}

#[test]
fn extracts_local_properties_clocks_checkboxes_and_explicit_relationships() {
    let doc = parse(concat!(
        "# preface\n:PROPERTIES:\n:EXP_SCHEMA: 1\n:ID: Project\n:END:\n",
        "#+TITLE: Training\n#+FILETAGS: :health:soon:\n",
        "* TODO Run\n",
        "SCHEDULED: <2026-12-21 Mon .+2d>\n",
        ":PROPERTIES:\n:STYLE: habit\n:EFFORT: 0:45\n:ID: Run\n:ID: Also-Run\n:END:\n",
        ":LOGBOOK:\n",
        "CLOCK: [2026-12-20 Sun 08:00]--[2026-12-20 Sun 08:45] => 0:45\n",
        "CLOCK: [2026-12-21 Mon 08:00]\n",
        "- State \"DONE\" from \"TODO\" [2026-12-20 Sun]\n",
        ":END:\n",
        "- [X] Shoes\n  - [-] Water\n- [ ] Snack\n",
        "Depends on: [[id:Plan][Choose a route]]\n",
        "Related to: [[id:Notes]] followed by text\n",
        "- Part of: [[id:List]]\n",
        "  Part of: [[id:Indented]]\n",
        "Part of: [[id:First]] [[id:Second]]\n",
        "Discuss [[id:Run]] and [[file:plan.org][Plan]].\n",
        "** Child\n",
        "Part of: [[id:Plan]]",
    ));
    assert_eq!(property(&doc.preamble, "EXP_SCHEMA"), Some("1"));
    assert_eq!(property(&doc.preamble, "ID"), Some("Project"));
    assert_eq!(texts(&doc.file_tags), ["health", "soon"]);
    let run = &doc.headlines[0].section;
    assert_eq!(property(run, "STYLE"), Some("habit"));
    assert_eq!(property(run, "EFFORT"), Some("0:45"));
    let ids: Vec<_> = run
        .properties
        .as_ref()
        .unwrap()
        .entries
        .iter()
        .filter(|entry| entry.name.as_str() == "ID")
        .map(|entry| entry.value.as_str())
        .collect();
    assert_eq!(ids, ["Run", "Also-Run"]);
    assert_eq!(run.logbooks.len(), 1);
    assert!(run.logbooks[0].as_str().contains("- State \"DONE\""));
    assert_eq!(run.clocks[0].elapsed.unwrap().as_str(), "0:45");
    assert_eq!(
        run.clocks[0].end.unwrap().as_str(),
        "[2026-12-20 Sun 08:45]"
    );
    assert_eq!(run.clocks[1].start.as_str(), "[2026-12-21 Mon 08:00]");
    assert!(run.clocks[1].end.is_none());
    assert_eq!(
        run.checkboxes
            .iter()
            .map(|item| item.state)
            .collect::<Vec<_>>(),
        [
            CheckboxState::Checked,
            CheckboxState::Partial,
            CheckboxState::Unchecked
        ],
    );
    assert_eq!(run.links.len(), 7);
    let [dependency] = run.relationships.as_slice() else {
        panic!("expected only the column-one single-link declaration");
    };
    assert_eq!(dependency.kind, RelationshipKind::DependsOn);
    assert_eq!(run.links[dependency.link].target.as_str(), "Plan");
    assert_eq!(
        run.links[dependency.link].description.unwrap().as_str(),
        "Choose a route"
    );
    assert_eq!(
        doc.headlines[1].section.relationships[0].kind,
        RelationshipKind::PartOf
    );
}

#[test]
fn reading_an_unmanaged_capture_keeps_it_anonymous() {
    let doc = parse("* TODO Café\r\n");
    assert_eq!(titles(&doc), ["Café"]);
    assert!(doc.headlines[0].section.properties.is_none());
    assert!(doc.preamble.properties.is_none());
}

#[test]
fn reads_a_temporary_backlog_copy() {
    let original = include_str!("../../../TODO.org");
    let path = std::env::temp_dir().join(format!("exp-org-backlog-{}.org", std::process::id()));
    let mut copy = std::fs::File::create_new(&path).unwrap();
    copy.write_all(original.as_bytes()).unwrap();
    drop(copy);
    let input = std::fs::read_to_string(&path).unwrap();
    std::fs::remove_file(path).unwrap();
    assert!(diagnose(&[("TODO.org", &input)]).is_empty());
    let doc = parse(&input);
    assert_eq!(doc.source.as_str(), original);
    assert_eq!(texts(&doc.titles), ["Exponential backlog"]);
    assert_eq!(doc.workflow.terminal("WAITING"), Some(false));
    assert_eq!(doc.workflow.terminal("CANCELLED"), Some(true));
    let parser = doc
        .headlines
        .iter()
        .find(|headline| property(&headline.section, "EXP_KEY") == Some("ORG-2"))
        .unwrap();
    assert_eq!(
        doc.headlines[parser.parent.unwrap()].title.as_str(),
        "Org parsing and editing"
    );
    let dependencies = parser
        .section
        .relationships
        .iter()
        .map(|edge| {
            assert_eq!(edge.kind, RelationshipKind::DependsOn);
            parser.section.links[edge.link]
                .description
                .unwrap()
                .as_str()
        })
        .collect::<Vec<_>>();
    assert_eq!(dependencies, ["ORG-1", "CORE-1"]);

    let edited = exponential_org::edit(
        &input,
        &input,
        exponential_org::EditTarget::Id("01a28f40-cd26-7769-b37d-4f974ab59c2c"),
        exponential_org::Edit::Keyword("TODO"),
    )
    .unwrap();
    assert_eq!(
        edited,
        input.replacen(
            "** DONE Parse agreed constructs",
            "** TODO Parse agreed constructs",
            1,
        )
    );
}

#[test]
fn extracts_attachment_links_with_spans_and_ignores_opaque_regions() {
    let input = concat!(
        ":PROPERTIES:\n:ID: file-1\n:END:\n",
        "#+TITLE: Spec\n",
        "Preamble [[attachment:overview.pdf][Overview PDF]] and [[attachment:raw.txt]].\n",
        "* Review [[attachment:slides/deck v2.pdf][Deck]]\n",
        ":PROPERTIES:\n:ID: head-1\n:NOTE: [[attachment:in-props.pdf]]\n:END:\n",
        "See [[id:file-1][Spec]] and \\\\[[attachment:nested/report final.pdf][Final]] plus [[attachment:img.png]].\n",
        "Skip \\[[attachment:escaped.pdf]], [[attachment:]], and [[attachment:   ]].\n",
        "#+BEGIN_SRC text\n[[attachment:in-src.pdf]]\n#+END_SRC\n",
        ":CUSTOM:\n[[attachment:in-drawer.pdf]]\n:END:\n",
        "# [[attachment:in-comment.pdf]]\n",
        "#+CAPTION: [[attachment:in-directive.pdf]]\n",
        ": [[attachment:in-fixed.pdf]]\n",
    );
    let doc = parse(input);

    assert_eq!(doc.preamble.attachments.len(), 2);
    assert_eq!(doc.preamble.attachments[0].target.as_str(), "overview.pdf");
    assert_eq!(
        doc.preamble.attachments[0].description.unwrap().as_str(),
        "Overview PDF"
    );
    assert_eq!(
        &input[doc.preamble.attachments[0].source.span()],
        "[[attachment:overview.pdf][Overview PDF]]"
    );
    assert_eq!(doc.preamble.attachments[1].target.as_str(), "raw.txt");
    assert_eq!(doc.preamble.attachments[1].description, None);

    let attachments = &doc.headlines[0].section.attachments;
    assert_eq!(attachments.len(), 3);
    assert_eq!(attachments[0].target.as_str(), "slides/deck v2.pdf");
    assert_eq!(attachments[0].description.unwrap().as_str(), "Deck");
    assert_eq!(attachments[1].target.as_str(), "nested/report final.pdf");
    assert_eq!(attachments[1].description.unwrap().as_str(), "Final");
    assert_eq!(
        &input[attachments[1].source.span()],
        "[[attachment:nested/report final.pdf][Final]]"
    );
    assert_eq!(attachments[2].target.as_str(), "img.png");
    assert_eq!(attachments[2].description, None);
}

#[test]
fn parses_roam_aliases_and_diagnoses_malformed_values() {
    assert_eq!(parse_roam_aliases("").unwrap(), Vec::<String>::new());
    assert_eq!(parse_roam_aliases("  \t ").unwrap(), Vec::<String>::new());
    assert_eq!(
        parse_roam_aliases(r#""Project Alpha" alpha-1 "Say \"hi\"" "a\\b" "Café résumé""#).unwrap(),
        [
            "Project Alpha",
            "alpha-1",
            "Say \"hi\"",
            "a\\b",
            "Café résumé"
        ]
    );

    assert_eq!(
        parse_roam_aliases(r#"ok "unterminated"#),
        Err(RoamAliasError::UnterminatedQuote { offset: 3 })
    );
    assert_eq!(
        parse_roam_aliases(r#""bad\"#),
        Err(RoamAliasError::UnterminatedEscape { offset: 4 })
    );
    assert_eq!(
        parse_roam_aliases(r#""bad\n""#),
        Err(RoamAliasError::InvalidEscape {
            offset: 4,
            escape: 'n',
        })
    );
    assert_eq!(
        parse_roam_aliases(r#"foo"bar""#),
        Err(RoamAliasError::UnexpectedQuote { offset: 3 })
    );
    assert_eq!(
        parse_roam_aliases(r#""foo"bar"#),
        Err(RoamAliasError::UnexpectedTrailingChars { offset: 5 })
    );
    assert_eq!(
        parse_roam_aliases(r#""""#),
        Err(RoamAliasError::EmptyAlias { offset: 0 })
    );
    assert_eq!(
        parse_roam_aliases(r#""   ""#),
        Err(RoamAliasError::EmptyAlias { offset: 0 })
    );

    let source = concat!(
        ":PROPERTIES:\n:ID: node-1\n",
        ":roam_aliases: \"Project Alpha\" alpha-1\n",
        ":ROAM_ALIASES+: alpha-1 \"Alpha One\"\n",
        ":END:\n",
        "* Bad\n:PROPERTIES:\n:ID: node-2\n:ROAM_ALIASES: \"unclosed\n:END:\n",
    );
    let doc = parse(source);
    assert_eq!(
        section_roam_aliases(&doc.preamble),
        ["Project Alpha", "alpha-1", "Alpha One"]
    );
    assert!(section_roam_aliases(&doc.headlines[0].section).is_empty());

    let diagnostics = diagnose(&[("notes.org", source)]);
    assert_eq!(diagnostics.len(), 1);
    assert_eq!(diagnostics[0].message, "malformed managed property value");
    assert_eq!(&source[diagnostics[0].source.clone()], "\"unclosed");
}

#[test]
fn resolves_attachment_paths_deterministically_and_rejects_traversal() {
    let doc = parse(concat!(
        "* Both\n:PROPERTIES:\n:ATTACH_DIR: legacy\n:dir: modern/sub\n:END:\n",
        "* Legacy\n:PROPERTIES:\n:attach_dir: old/dir\n:END:\n",
        "* Empty\n:PROPERTIES:\n:DIR:\n:END:\n",
    ));
    assert_eq!(
        section_attach_dir(&doc.headlines[0].section),
        Some("modern/sub")
    );
    assert_eq!(
        section_attach_dir(&doc.headlines[1].section),
        Some("old/dir")
    );
    assert_eq!(section_attach_dir(&doc.headlines[2].section), None);

    let vault = Path::new("/vault");
    let attach_root = Path::new("/vault/data");
    let base = attachment_base_dir(vault, "notes/spec.org").unwrap();
    assert_eq!(base, Path::new("/vault/notes"));

    assert_eq!(
        resolve_attachment_path(
            &base,
            attach_root,
            Some("assets/spec"),
            Some("01a28f40-cd26"),
            "./diagrams/flow.png",
        )
        .unwrap(),
        Path::new("/vault/notes/assets/spec/diagrams/flow.png")
    );
    assert_eq!(
        resolve_attachment_path(&base, attach_root, Some("."), None, "local.pdf").unwrap(),
        Path::new("/vault/notes/local.pdf")
    );
    assert_eq!(
        resolve_attachment_path(
            &base,
            attach_root,
            None,
            Some("01a28f40-cd26"),
            "report.pdf",
        )
        .unwrap(),
        Path::new("/vault/data/01/a28f40-cd26/report.pdf")
    );
    assert_eq!(
        resolve_attachment_path(&base, attach_root, None, Some("日本語ID"), "note.txt").unwrap(),
        Path::new("/vault/data/日本/語ID/note.txt")
    );

    assert_eq!(
        resolve_attachment_path(&base, attach_root, Some("assets"), None, "../secret.txt"),
        Err(AttachmentPathError::PathTraversal)
    );
    assert_eq!(
        resolve_attachment_path(&base, attach_root, Some("assets"), None, r"..\secret.txt"),
        Err(AttachmentPathError::PathTraversal)
    );
    assert_eq!(
        resolve_attachment_path(&base, attach_root, Some("../outside"), None, "file.pdf"),
        Err(AttachmentPathError::PathTraversal)
    );
    assert_eq!(
        resolve_attachment_path(&base, attach_root, Some("/etc"), None, "passwd"),
        Err(AttachmentPathError::AbsolutePath)
    );
    assert_eq!(
        resolve_attachment_path(&base, attach_root, Some("assets"), None, "C:/secret.txt"),
        Err(AttachmentPathError::AbsolutePath)
    );
    assert_eq!(
        resolve_attachment_path(&base, attach_root, None, Some("...."), "file.pdf"),
        Err(AttachmentPathError::PathTraversal)
    );
    assert_eq!(
        resolve_attachment_path(&base, attach_root, None, Some("ab"), "file.pdf"),
        Err(AttachmentPathError::InvalidNodeId)
    );
    assert_eq!(
        resolve_attachment_path(&base, attach_root, None, None, "file.pdf"),
        Err(AttachmentPathError::MissingDirectory)
    );
    assert_eq!(
        attachment_base_dir(vault, "../escape.org"),
        Err(AttachmentPathError::PathTraversal)
    );
}
