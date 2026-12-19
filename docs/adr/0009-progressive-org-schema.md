# 0009. Adopt native Org with typed nodes

**Status:** Accepted

## Context

Capturing a reminder should take one line. Agents and cross-file boards also
need stable references after moving or renaming tasks. The same vault holds
ordinary Org-roam notes that should never become work by accident.

## Decision

Adopt [Org schema v1](../org-schema.md), option B. Recognize tasks by workflow
keywords. Manage identity through native Org IDs and express additional entity
types through `EXP_TYPE`. Allow one-line captures without IDs until promotion
or persistent linking. Use physical nesting by default and `EXP_PARENT` at
file boundaries. Keep workflow, planning, tags, clocks and links native.

## Alternatives and consequences

Inferring all semantics from tags and depth (A) makes refiling ambiguous.
Declaring every edge and type explicitly (C) duplicates the outline and makes
routine edits noisier. Typed nodes add drawers only where needed. Tools must
handle both provisional and durable identities, report ambiguous references
and preserve inherited meaning when splitting a file.
