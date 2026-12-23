use std::{collections::HashSet, ops::Range, path::Path};

use crate::{
    Document, Headline, Section,
    outline::directive,
    regions::{Region, local_variables, regions},
};

use super::{
    EditError, Node,
    preserve::{
        check_filetags, check_workflow_compatible, effective_attach_dir, effective_property,
        effective_tags, inherited_attach_dir, inherited_property, inherited_tags, local_property,
    },
};

pub(super) fn check_refile_context(
    doc: &Document<'_>,
    moving: Range<usize>,
    destination: Node<'_, '_>,
) -> Result<(), EditError> {
    let subtree = &doc.headlines[moving];
    let root = &subtree[0];
    check_directives(doc)?;
    check_filetags(doc)?;
    check_workflow_compatible(&doc.workflow, &doc.workflow, subtree)?;

    check_properties(&doc.preamble)?;
    for headline in subtree
        .iter()
        .chain(ancestors(doc, root.parent.map(|idx| &doc.headlines[idx])))
        .chain(ancestors(doc, destination.headline().ok()))
    {
        check_properties(&headline.section)?;
    }

    // The subtree's internal ancestry and local metadata do not change, so
    // equal inputs at its root preserve inheritance for every descendant.
    let source_tags = inherited_tags(doc, root);
    let destination_tags = effective_tags(doc, destination);
    if source_tags != destination_tags {
        return Err(EditError::Unsupported("refile would change inherited tags"));
    }
    if inherited_property(doc, root, "EXP_ENERGY")?
        != effective_property(doc, destination, "EXP_ENERGY")?
    {
        return Err(EditError::Unsupported(
            "refile would change inherited EXP_ENERGY",
        ));
    }
    if inherited_attach_dir(doc, root)? != effective_attach_dir(doc, destination)? {
        return Err(EditError::Unsupported(
            "refile would change inherited attachment directory",
        ));
    }
    Ok(())
}

pub(super) fn check_cross_file_refile_context(
    source: &Document<'_>,
    moving: Range<usize>,
    destination: &Document<'_>,
    same_directory: bool,
) -> Result<(), EditError> {
    check_directives(source)?;
    check_directives(destination)?;
    for headline in &source.headlines[moving] {
        if local_property(&headline.section, "EXP_PARENT")?.is_some() {
            return Err(EditError::Unsupported("EXP_PARENT in the moved subtree"));
        }
        if !same_directory
            && !headline.section.attachments.is_empty()
            && !effective_attach_dir(source, Node::Heading(headline))?
                .is_some_and(|directory| Path::new(directory).is_absolute())
        {
            return Err(EditError::Unsupported(
                "cannot preserve a relative or implicit attachment directory across directories",
            ));
        }
    }
    Ok(())
}

fn ancestors<'a, 's>(
    doc: &'a Document<'s>,
    first: Option<&'a Headline<'s>>,
) -> impl Iterator<Item = &'a Headline<'s>> {
    std::iter::successors(first, |heading| {
        heading.parent.map(|idx| &doc.headlines[idx])
    })
}

fn check_properties(section: &Section<'_>) -> Result<(), EditError> {
    let Some(drawer) = &section.properties else {
        return Ok(());
    };
    let mut names = HashSet::new();
    for property in &drawer.entries {
        let name = property.name.as_str().to_ascii_uppercase();
        if !names.insert(name.clone()) || name.ends_with('+') {
            return Err(EditError::Ambiguous(
                "duplicate or additive refile property",
            ));
        }
        match name.as_str() {
            "ID" | "ROAM_ALIASES" | "EXP_SCHEMA" | "EXP_TYPE" | "EXP_KEY" | "EXP_RANK"
            | "EXP_MODEL" | "EXP_REQUIRES" => {}
            "EXP_PARENT" => return Err(EditError::Unsupported("EXP_PARENT in refile context")),
            "EXP_ENERGY" if matches!(property.value.as_str(), "low" | "medium" | "high") => {}
            "DIR" | "ATTACH_DIR" if !property.value.as_str().is_empty() => {}
            _ => {
                return Err(EditError::Unsupported(
                    "property not supported in refile context",
                ));
            }
        }
    }
    if local_property(section, "DIR")?.is_some() && local_property(section, "ATTACH_DIR")?.is_some()
    {
        return Err(EditError::Ambiguous(
            "both DIR and ATTACH_DIR in refile context",
        ));
    }
    Ok(())
}

fn check_directives(doc: &Document<'_>) -> Result<(), EditError> {
    if doc
        .source
        .lines()
        .any(|(_, line)| local_variables(line.as_str()) || line.as_str().contains("-*-"))
    {
        return Err(EditError::Unsupported(
            "file-local settings in refile context",
        ));
    }
    for region in regions(doc.source) {
        let Region::Line(raw) = region else { continue };
        let line = raw.trim_start();
        if !line.as_str().starts_with("#+") {
            continue;
        }
        let key = directive(line).map(|(key, _)| key.as_str().to_ascii_uppercase());
        match key.as_deref() {
            Some("TITLE" | "TODO" | "SEQ_TODO" | "TYP_TODO" | "FILETAGS")
                if raw.start == line.start && line.start < doc.preamble.source.span().end => {}
            Some("NAME" | "CAPTION" | "RESULTS" | "HEADER") => {}
            _ => {
                return Err(EditError::Unsupported(
                    "directive not supported in refile context",
                ));
            }
        }
    }
    Ok(())
}
