use exponential_index::Index;

#[test]
fn template_file_is_never_indexed_as_work_or_notes() {
    let templates = concat!(
        ":PROPERTIES:\n:ID: template-file-node\n:EXP_TYPE: note\n:END:\n",
        "#+TITLE: Hidden template file title\n",
        "* Definition title with secretword\n",
        ":PROPERTIES:\n",
        ":ID: tpl-definition\n",
        ":EXP_TYPE: note\n",
        ":EXP_TEMPLATE: task\n",
        ":END:\n",
        "#+BEGIN_EXAMPLE\n",
        "* TODO Secret payload task\n",
        "SECRETBODY\n",
        "#+END_EXAMPLE\n",
        "* Malformed stray headline\n",
    );
    let tasks = "* TODO Visible\n:PROPERTIES:\n:ID: visible-task\n:END:\n";
    let index = Index::from_files([("templates.org", templates), ("tasks.org", tasks)]).unwrap();
    let nodes = index.all_nodes().unwrap();
    assert_eq!(nodes.len(), 1);
    assert_eq!(nodes[0].id.as_deref(), Some("visible-task"));
    assert!(index.search("secretword").unwrap().is_empty());
    assert!(index.search("SECRETBODY").unwrap().is_empty());
    assert!(index.search("Hidden").unwrap().is_empty());
    assert!(index.nodes_in_file("templates.org").unwrap().is_empty());
}
