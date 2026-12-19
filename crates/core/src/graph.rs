use std::collections::{HashMap, HashSet, VecDeque};

use crate::{DomainNode, NodeRef, NodeRelationship, Relationship};

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DependencyStatus {
    /// Every prerequisite is delivered, or there are no dependencies.
    Ready,
    /// At least one prerequisite is missing, cancelled, unfinished or stateless.
    Blocked(Vec<DependencyBlocker>),
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DependencyBlocker {
    /// The linked prerequisite is absent; deletion leaves incoming links observable.
    Missing(NodeRef),
    Cancelled(NodeRef),
    Unfinished(NodeRef),
    NoWorkflowState(NodeRef),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PrerequisiteStatus {
    Delivered,
    Cancelled,
    Unfinished,
    NoWorkflowState,
}

pub fn prerequisite_status(state: Option<(&str, bool)>) -> PrerequisiteStatus {
    match state {
        None => PrerequisiteStatus::NoWorkflowState,
        Some((_, false)) => PrerequisiteStatus::Unfinished,
        Some(("CANCELLED", true)) => PrerequisiteStatus::Cancelled,
        Some((_, true)) => PrerequisiteStatus::Delivered,
    }
}

pub(crate) fn ordered<'a>(
    nodes: impl Iterator<Item = &'a DomainNode>,
    path_and_position: &HashMap<NodeRef, (String, usize)>,
) -> Vec<&'a DomainNode> {
    let mut nodes: Vec<_> = nodes.collect();
    nodes.sort_by(|left, right| {
        rank_order(left, right).then_with(|| {
            path_and_position
                .get(&left.id)
                .cmp(&path_and_position.get(&right.id))
                .then_with(|| left.id.cmp(&right.id))
        })
    });
    nodes
}

fn rank_order(left: &DomainNode, right: &DomainNode) -> std::cmp::Ordering {
    match (&left.rank, &right.rank) {
        (Some(a), Some(b)) => a.as_bytes().cmp(b.as_bytes()),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => std::cmp::Ordering::Equal,
    }
}

pub(crate) fn blocked_status(
    target: &NodeRef,
    nodes: &HashMap<NodeRef, DomainNode>,
    relationships: &[NodeRelationship],
) -> DependencyStatus {
    let mut blockers = Vec::new();
    for edge in relationships
        .iter()
        .filter(|edge| edge.kind == Relationship::DependsOn && &edge.source == target)
    {
        match nodes.get(&edge.target) {
            None => blockers.push(DependencyBlocker::Missing(edge.target.clone())),
            Some(node) => match prerequisite_status(
                node.entity_type
                    .state()
                    .map(|state| (state.keyword(), state.is_terminal())),
            ) {
                PrerequisiteStatus::NoWorkflowState => {
                    blockers.push(DependencyBlocker::NoWorkflowState(edge.target.clone()))
                }
                PrerequisiteStatus::Unfinished => {
                    blockers.push(DependencyBlocker::Unfinished(edge.target.clone()))
                }
                PrerequisiteStatus::Cancelled => {
                    blockers.push(DependencyBlocker::Cancelled(edge.target.clone()))
                }
                PrerequisiteStatus::Delivered => {}
            },
        }
    }
    if blockers.is_empty() {
        DependencyStatus::Ready
    } else {
        DependencyStatus::Blocked(blockers)
    }
}

pub(crate) fn parent_cycle(nodes: &HashMap<NodeRef, DomainNode>) -> Option<Vec<NodeRef>> {
    let mut starts: Vec<_> = nodes.keys().collect();
    starts.sort();
    let mut globally_visited = HashSet::new();
    for start in starts {
        if globally_visited.contains(start) {
            continue;
        }
        let mut path = Vec::new();
        let mut positions = HashMap::new();
        let mut current = start.clone();
        loop {
            if let Some(position) = positions.get(&current) {
                let mut cycle = path[*position..].to_vec();
                cycle.push(current);
                return Some(cycle);
            }
            if !globally_visited.insert(current.clone()) {
                break;
            }
            positions.insert(current.clone(), path.len());
            path.push(current.clone());
            match nodes.get(&current).and_then(|node| node.parent.as_ref()) {
                Some(parent) => current = parent.clone(),
                None => break,
            }
        }
    }
    None
}

pub(crate) fn parent_cycle_if_changed(
    target: &NodeRef,
    parent: Option<&NodeRef>,
    nodes: &HashMap<NodeRef, DomainNode>,
) -> Option<Vec<NodeRef>> {
    let mut path = vec![target.clone()];
    let mut current = parent?;
    loop {
        path.push(current.clone());
        if current == target {
            return Some(path);
        }
        current = nodes.get(current).and_then(|node| node.parent.as_ref())?;
    }
}

pub(crate) fn dependency_cycle_if_added(
    source: &NodeRef,
    target: &NodeRef,
    nodes: &HashMap<NodeRef, DomainNode>,
    relationships: &[NodeRelationship],
) -> Option<Vec<NodeRef>> {
    let mut outgoing: HashMap<&NodeRef, Vec<&NodeRef>> = HashMap::new();
    for edge in relationships.iter().filter(|edge| {
        edge.kind == Relationship::DependsOn
            && nodes.contains_key(&edge.source)
            && nodes.contains_key(&edge.target)
    }) {
        outgoing.entry(&edge.source).or_default().push(&edge.target);
    }
    let path = reachable_path(target, source, &outgoing)?;
    Some(
        std::iter::once(source.clone())
            .chain(path.into_iter().cloned())
            .collect(),
    )
}

fn reachable_path<'a>(
    start: &'a NodeRef,
    target: &'a NodeRef,
    outgoing: &HashMap<&'a NodeRef, Vec<&'a NodeRef>>,
) -> Option<Vec<&'a NodeRef>> {
    let mut pending = VecDeque::from([start]);
    let mut previous: HashMap<&NodeRef, Option<&NodeRef>> = HashMap::from([(start, None)]);
    while let Some(current) = pending.pop_front() {
        if current == target {
            let mut path = vec![current];
            let mut cursor = current;
            while let Some(Some(parent)) = previous.get(cursor) {
                path.push(*parent);
                cursor = parent;
            }
            path.reverse();
            return Some(path);
        }
        if let Some(next_nodes) = outgoing.get(current) {
            for next in next_nodes {
                if !previous.contains_key(next) {
                    previous.insert(next, Some(current));
                    pending.push_back(next);
                }
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{EntityKind, EntityType, NodeId, Workflow, WorkflowDeclaration};

    fn id(value: &str) -> NodeRef {
        NodeId::parse(value).unwrap().into()
    }

    fn task(id_value: &str, state: Option<crate::WorkflowState>) -> DomainNode {
        DomainNode {
            id: id(id_value),
            title: id_value.into(),
            entity_type: EntityType::new(EntityKind::Task, state).unwrap(),
            parent: None,
            archived: false,
            rank: None,
        }
    }

    fn workflow() -> Workflow {
        Workflow::new(WorkflowDeclaration {
            active: vec!["TODO".into(), "ACTIVE".into()],
            terminal: vec!["DONE".into(), "CANCELLED".into()],
        })
        .unwrap()
    }

    fn depends(source: &str, target: &str) -> NodeRelationship {
        NodeRelationship {
            source: id(source),
            kind: Relationship::DependsOn,
            target: id(target),
        }
    }

    #[test]
    fn dependency_status_blocks_missing_cancelled_unfinished_and_stateless_prerequisites() {
        let workflow = workflow();
        let nodes = [
            task("dependent", Some(workflow.recognize("DONE").unwrap())),
            task("active", Some(workflow.recognize("ACTIVE").unwrap())),
            task("cancelled", Some(workflow.recognize("CANCELLED").unwrap())),
            task("delivered", Some(workflow.recognize("DONE").unwrap())),
            DomainNode {
                id: id("note"),
                title: "note".into(),
                entity_type: EntityType::new(EntityKind::Note, None).unwrap(),
                parent: None,
                archived: false,
                rank: None,
            },
        ]
        .into_iter()
        .map(|node| (node.id.clone(), node))
        .collect();
        let edges = [
            depends("dependent", "active"),
            depends("dependent", "cancelled"),
            depends("dependent", "missing"),
            depends("dependent", "note"),
            depends("dependent", "delivered"),
        ];
        assert_eq!(
            blocked_status(&id("dependent"), &nodes, &edges),
            DependencyStatus::Blocked(vec![
                DependencyBlocker::Unfinished(id("active")),
                DependencyBlocker::Cancelled(id("cancelled")),
                DependencyBlocker::Missing(id("missing")),
                DependencyBlocker::NoWorkflowState(id("note")),
            ])
        );
        assert_eq!(
            blocked_status(&id("delivered"), &nodes, &edges),
            DependencyStatus::Ready
        );
    }

    #[test]
    fn cycle_paths_include_the_proposed_edge_and_close_at_the_source() {
        let workflow = workflow();
        let nodes: HashMap<_, _> = ["a", "b", "c"]
            .into_iter()
            .map(|name| {
                let mut node = task(name, Some(workflow.recognize("TODO").unwrap()));
                node.parent = match name {
                    "b" => Some(id("a")),
                    "c" => Some(id("b")),
                    _ => None,
                };
                (node.id.clone(), node)
            })
            .collect();
        assert_eq!(
            parent_cycle_if_changed(&id("a"), Some(&id("c")), &nodes),
            Some(vec![id("a"), id("c"), id("b"), id("a")])
        );
        let edges = [depends("a", "b"), depends("b", "c")];
        assert_eq!(
            dependency_cycle_if_added(&id("c"), &id("a"), &nodes, &edges),
            Some(vec![id("c"), id("a"), id("b"), id("c")])
        );
    }

    #[test]
    fn equal_or_missing_locations_have_stable_identity_fallback() {
        let workflow = workflow();
        let mut a = task("a", Some(workflow.recognize("TODO").unwrap()));
        let mut b = task("b", Some(workflow.recognize("TODO").unwrap()));
        a.rank = Some("A".into());
        b.rank = Some("A".into());
        let nodes = [b, a];
        let sorted = ordered(nodes.iter(), &HashMap::new());
        assert_eq!(
            sorted
                .iter()
                .map(|node| node.id.clone())
                .collect::<Vec<_>>(),
            [id("a"), id("b")]
        );
    }
}
