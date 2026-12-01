# Sandbox operations, comparison and portability (Phase 7)

**Status:** accepted for implementation (2026-11-30)
**Roadmap:** Phase 7, the `0.3.0-alpha` marker.
**Builds on:** the sessions and local store spec (2026-11-16), the Studio redesign spec (2026-11-23, §5.12, revision timeline), and the incremental multi-repo spec (2026-11-30: child revisions, change summaries, attestations).

## 1. Intent

**Today.** The Sandbox is a v1 JSON snapshot of proposed nodes, links and simulation inputs. It lives in `apps/web`, which is accepted debt under ADR 0005.

**Phase 7** moves it behind a domain contract:

- An **operation log** in `@archwise/domain` is the source of truth. Every edit is a validated operation.
- **Materializing** the log over a frozen base view graph yields the derived graph, and never changes the base.
- The log enables undo and redo, named checkpoints, discard and duplicate.
- **Discovered elements can be marked removed, or annotated, in a proposal.**
- **Comparing** a Sandbox with its base gives a structural diff, deterministic risk metrics and a narrative summary.
- **A revision timeline** labels each revision from its real change summary.
- **Stale bases rebase explicitly.** Every conflict needs a choice from the user.
- **Exports carry a checksum, size limits and a schema version.** They never carry source, secrets or machine paths. Screenshots and exports always say "Sandbox" and name the base revision.

## 2. Goals and non-goals

### Goals

- A domain operation log, with these properties:
  - pure functions, with no browser or Node API;
  - closed operation types, each validated against the state it applies to;
  - deterministic materialization;
  - a diff between two states that, applied, reproduces the second (`apply(a, diff(a, b)) = b`).
- `archwise-sandbox` **v2**: an operation log, a cursor, checkpoints and the A/B scenarios. v1 documents migrate on read.
- The Studio records edits as operations. It gains undo and redo (buttons, plus `Ctrl/Cmd+Z` and `Shift+Ctrl/Cmd+Z`), checkpoints, discard, and duplicating a session.
- Distinct, accessible rendering, by text and line style and never by colour alone, of:
  - **discovered:** observed;
  - **inferred:** a dashed outline;
  - **confirmed by you:** an attestation;
  - **proposed:** added in the Sandbox;
  - **changed:** a proposed edit to a discovered element's label;
  - **removed:** marked removed in the Sandbox.
- **Comparison.** Added, removed and changed elements. New and broken cycles. Single points of failure (a node whose removal disconnects an entry from what it reaches). Boundary crossings (relations between repositories, or between proposed and discovered elements). A narrative built from fixed sentence rules.
- **Revision timeline.** A list of the workspace's recorded revisions, each labelled from its scan's stored change totals and analyses. No text is written by hand.
- **Rebase.** When the session's base is older than the current revision, the Studio offers a rebase:
  - operations whose targets still exist are kept;
  - each conflict is resolved explicitly, with **keep proposal**, **accept reality** or **discard operation**;
  - nothing is decided silently.
- **Export and import.**
  - A file holds the log, its base, its status and a sha256 checksum of its canonical content.
  - It is at most 256 KiB, with a schema version and migrations.
  - It contains no paths other than workspace-relative ids, no secrets, and no source.
  - Re-exporting an imported file gives the same bytes.

### Non-goals

- **Collaborative or remote sandboxes.**
- **Grouping proposed components into boundaries.** Annotations cover decisions, questions and risks; grouping is deferred to after 1.0. This is recorded in the roadmap.
- **Retargeting an operation onto a different element during rebase.** The three resolutions above are complete and explicit. A retarget is "discard" plus a new edit.
- **Cost or latency metrics in the comparison.** These belong to Phase 8 (the simulator).

## 3. Constraints

- **The domain stays pure** (AGENTS.md), and the Studio imports `@archwise/domain` for the log.
- **The discovered graph is never mutated.** A test hashes the base before and after every materialization and every operation sequence.
- **Limits.**
  - At most 2,000 operations per document, 100 proposed nodes and 300 proposed links.
  - Labels and annotation texts follow the domain limits: a label is at most 256 characters and an annotation text at most 1,000. Both pass the secret-pattern check.
  - A document is at most 256 KiB.
- **No new runtime dependency.** sha256 in the browser uses `crypto.subtle`; the server uses `node:crypto`.

## 4. The operation log (PR 7a)

### State

`SandboxState` holds:

- `nodes`: proposed nodes `{ id, label, kind, preset?, x, y }`;
- `links`: proposed links `{ source, target, intent }`;
- `assumptions`, the simulation inputs: `inputRps`, `preferredEntryId`, and per-node `capacity`, `replicas`, `latency`, `hitRate` and `failed`;
- `removed`: the discovered node and edge ids marked removed;
- `relabelled`: a discovered id mapped to its proposed label;
- `annotations`: `{ id, target | null, kind: 'decision' | 'question' | 'risk', text }`.

### Operations

The operations are a closed union:

- `add-node`, `update-node` (label, kind, preset, position) and `remove-node`, which also removes its links and assumptions;
- `add-link`, `update-link` (intent) and `remove-link`;
- `set-assumption` `{ key, target?, value | null }`;
- `mark-removed` and `restore` `{ subject: 'node' | 'edge', id }`, for discovered elements only;
- `relabel` `{ id, label | null }`, for discovered elements only;
- `annotate` `{ id, target, kind, text }` and `remove-annotation` `{ id }`.

### Functions

- `applyOperation(state, op, base)` returns `{ ok, state }` or `{ ok: false, issue }`. The checks:
  - unknown targets are refused;
  - a duplicate id is refused;
  - a `mark-removed` on a proposed id, or a `relabel` on one, is refused;
  - labels are checked, and the secret pattern is refused.
- `replay(base, operations)` folds the operations from the empty state and stops at the first invalid one, reporting its index.
- `diffStates(a, b)` returns the minimal ordered operations, removals before additions.
- `materialize(base, state)` returns a `DerivedGraph`. It contains the base nodes and edges, each tagged with an origin, plus the proposed nodes and links and the annotations. The base is untouched: the function copies and never mutates.

### The document

The v2 document is:

```
{
  format: 'archwise-sandbox',
  version: 2,
  projectSignature,
  edits: [{ operations }],
  cursor,
  checkpoints: [{ name, at }],
  scenarios: { savedA, savedB },
}
```

- An **edit** is the group of operations that one user change produced (decided during 7a: undo steps back one change, not one operation).
- The current state is the replay of the operations of `edits.slice(0, cursor)`.
- Undo moves the cursor back by one edit, and redo moves it forward.
- A new edit after an undo drops the redo tail, and the checkpoints beyond it.
- The base revision id joins the document in 7d, with export.
- `migrateV1(document)` gives v1 nodes, links and draft values as operations, and the cursor sits at the end.

### Server

`inspectSandboxText` accepts v1 and v2. It counts components through the domain replay, and still rejects anything else.

## 5. Studio (PR 7a, PR 7b)

**7a.** The canvas keeps its working state. After each edit, the Studio:

- computes `diffStates(previous, next)`;
- appends the operations;
- autosaves v2.

Undo and redo replay to the cursor and restore the canvas.

- **Checkpoints:** "Save checkpoint" names the current cursor, and the list jumps to one.
- **Discard:** "Discard Sandbox" clears the log, after a confirmation in the page (no browser dialog).
- **Duplicate:** "Duplicate session" sends `POST /api/v1/sessions/{id}/duplicate` (same origin, JSON). The copy keeps the base, gets a new id, and is labelled "<label> (copy)".

**7b.**

- **Mark removed** and **Restore** on a discovered component or relation in Sandbox mode.
- **Rename in this proposal** for a discovered component.
- **Annotations:** add a decision, question or risk to a component or to the Sandbox. They are listed in the inspector and in an Annotations panel.
- **States.** Each node and edge carries one state, shown by a text tag and a line style:
  - Proposed: a dotted outline and a "Proposed" tag;
  - Removed: struck and faded, with a "Removed in Sandbox" tag;
  - Changed: a "Renamed in Sandbox" tag;
  - Confirmed by you: a tag.

  A legend lists the states. The smoke checks the styles in both themes.

## 6. Comparison and timeline (PR 7c)

**`compareSandbox(base, derived)`** in `@archwise/domain` returns:

- **`added`, `removed` and `changed`:** node and edge ids;
- **`cycles`:** cycles in the derived graph, compared with the base: new ones and broken ones, by Tarjan SCC over `calls`, `depends-on`, `publishes`, `consumes`, `reads` and `writes`;
- **`singlePointsOfFailure`:** nodes whose removal disconnects some frontend or service, or proposed entry, from a node it reached before; new and resolved ones are listed against the base;
- **`boundaryCrossings`:** links between proposed and discovered elements, and relations between repositories.

**`narrative(comparison)`** gives sentences from fixed rules, for example:

- "Adds 2 components and 3 relations."
- "Removes the only path from web to billing."
- "Introduces a cycle: api → queue → worker → api."

Lists are capped at 50, with totals.

**The Studio's Compare tab** (in Sandbox mode) shows the narrative, the lists and the metrics. Selecting an item highlights it on the canvas.

**The timeline.** `GET /api/v1/revisions` lists the workspace's revisions, newest first, at most 100. Each entry has:

- the id, the parent and the time;
- the change totals and analyses from its scan record;
- the label, made by `revisionLabel(scan)`, for example "1 changed · reanalyzed 1 of 7", "First revision" or "Unchanged".

The revision chip's panel lists the timeline. It is read-only in Phase 7.

## 7. Rebase and portability (PR 7d)

### Stale base

`SessionDetail.baseIsCurrent` already says when a base is stale. The historical notice gains **Rebase onto the current graph**, which runs `rebase(operations, newBase)`:

- every operation is replayed against the new base;
- an operation that fails becomes a **conflict** `{ index, op, reason }`.

The reasons are:

- `target-missing`: a discovered element was removed or renamed away;
- `kind-changed`;
- `duplicate`: the new base now discovers a component with the proposed id or label.

### Resolution

A dialog in the page lists every conflict. Rebase finishes only when each one has a choice:

- **Keep proposal** turns a `mark-removed` or `relabel` on a missing target into an annotation of kind `question` that records it. A proposed node keeps its own id.
- **Accept reality** drops the operation.
- **Discard operation** also drops it, and records the drop as a `question` annotation.

Every choice is kept in the rebased log as annotations. The rebased session gets the new base revision.

### Export and import

`exportSandbox` writes:

```
{
  format: 'archwise-sandbox',
  version: 2,
  status: 'proposal',
  baseRevisionId,
  projectSignature,
  operations,
  cursor,
  checkpoints,
  scenarios,
  checksum: 'sha256:<hex>',
}
```

- The checksum covers the canonical JSON of every other field.
- On import, the Studio verifies the checksum, the size, the version (migrating v1), the project signature and every operation, before replacing anything.
- A v1 file has no checksum, and is accepted as before.

### Screenshots

A canvas export or screenshot in Sandbox mode carries the band "Sandbox proposal · based on revision <short id>". The page header shows the same text while in Sandbox. The smoke checks the band.

## 8. Tests

- **7a**
  - Domain: every operation, valid and invalid; replay stops at the first invalid; `apply(a, diff(a, b)) = b` over generated pairs; base hash unchanged after a thousand random operations; v1 migration; limits.
  - Application: `inspectSandboxText` for v2.
  - Web: undo and redo, the cursor, checkpoints and discard.
  - Server: duplicate (auth, origin, a new id, the base kept).
  - Smoke: undo and redo of an added component, and the session survives a reload.
- **7b:** state tags and styles; mark removed, restore, rename and annotate; the legend; both themes.
- **7c:** cycles, single points of failure and crossings on fixtures; narrative strings; the revisions route; the timeline labels.
- **7d:**
  - rebase without conflicts, and with each conflict reason;
  - no completion while a conflict is unresolved;
  - checksum mismatch, size, migrations, a foreign signature;
  - round-trip byte identity;
  - export free of absolute paths and secrets;
  - the screenshot band in the smoke.

## 9. Exit-gate mapping

| Exit criterion | Evidence |
|---|---|
| Hashes prove a base revision cannot change through sandbox operations | 7a domain hash test (random sequences) |
| Screenshots and exports always retain sandbox status and base revision | 7d export fields, and the screenshot band in the smoke |
| Every conflict requires an explicit resolution | 7d rebase tests and the Studio dialog test |
| Round-trip export/import is deterministic and contains no secret values or absolute machine paths | 7d round-trip and scan tests |

## 10. Calls made by Claude (owner may overturn)

- **The log is a diff of canvas states,** so the canvas code stays. The log is still the source of truth: the state is always replayed from it.
- **Proposed grouping is deferred;** annotations cover decisions, questions and risks.
- **Rebase offers keep, accept or discard,** without retargeting; every choice is recorded as an annotation.
- **The comparison metrics are structural** (cycles, single points of failure, crossings). Cost and latency are Phase 8.
- **The timeline is read-only** and labelled from stored scan records.
- **One undo step is one user change** (an edit of several operations), not one operation.
- **The browser smoke reads a v2 history by replaying it with the domain build.**
- **The discovered graph in the Sandbox is a toggle,** "Show the discovered graph", off by default. It is laid out once, left of the proposal, fixed and unconnectable (decided during 7b; the proposal stays the focus).
- **The Sandbox actions on discovered elements live in canvas panels**, beside the history, not in the inspector; the inspector stays the reading view.
- **The comparison is a panel in the Sandbox, not a tab,** and it runs only while open. Selecting a listed single point of failure selects it on the canvas. Boundary crossings are counted as relations between repositories before and after; proposed links connect only proposed components, so they never cross.
- **A revision's label comes from the first scan that recorded it**, the one that produced it.
- **The rebase reasons are `target-missing`, `duplicate` and `invalid`.** The domain base carries ids and labels, not kinds, so `kind-changed` shows as `target-missing` (decided during 7d).
- **A rebased session is one history step:** its earlier steps and checkpoints were positions on the old base.
- **Keep proposal records a question note and does not reapply** the operation, because its target is gone.
- **Four PRs:** 7a (log, undo, checkpoints, duplicate), 7b (states and annotations), 7c (comparison and timeline), 7d (rebase, export, band).
