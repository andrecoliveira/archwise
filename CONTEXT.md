# Archwise

Archwise turns local code and configuration into an evidence-backed architecture model that people can inspect, question and change in a separate sandbox.

## Language

### Studio

**Explore**:
The Studio mode that shows the discovered architecture, read-only, with its evidence.
_Avoid_: Discover (as a mode name), inspect mode, real view

**Sandbox**:
The Studio mode for hypothetical changes, kept apart from the discovered architecture and never written into analyzed repositories.
_Avoid_: Playground, draft, design mode

**Piece**:
The isometric drawing that shows a component's kind on the canvas, such as a server cabinet for a service or a cylinder for a datastore.
_Avoid_: Icon, tile, block

**Card**:
The flat rectangle form of a component on the canvas, used where density matters.
_Avoid_: Tile, box, node card

**System view**:
The Explore view that shows frontends, services and infrastructure and hides internal libraries. **All packages** is the view that shows every package.
_Avoid_: Simplified view, overview

### Evidence

**Evidence**:
A pointer to where a claim comes from: a file, the rule that read it and, when known, a line range. It points to the file; it is not the file's content.
_Avoid_: Proof, source, citation

**Excerpt**:
The read-only lines an evidence points to, shown on request. Denied files are never excerpted, and secret-looking values are masked.
_Avoid_: Snippet, preview

### Model

**Component**:
A part of the system shown as one node: a frontend, service, module, datastore, queue, topic, external system or job.
_Avoid_: Node, item, element (in user-facing text)

**Alias**:
Another name for a component taken from another source, such as its Compose service name. The primary name is the package name when one exists.
_Avoid_: Nickname, label

**Relation**:
A directed claim between two components. Its wording is its kind (depends on, calls, publishes to, consumes from, contains, reads, writes), never an interpretation.
_Avoid_: Edge, link, connection (in user-facing text)

**Coverage gap**:
A file Archwise saw but did not analyze, always with its reason, such as an unsupported format or invalid syntax. Shown to people as "not analyzed".
_Avoid_: Error, skipped file, warning

**Indirect relation**:
A `depends on` relation the System view draws across hidden libraries. Its reasons are the chain of steps, and its confidence is that of the weakest step.
_Avoid_: Lifted edge, via-edge

**Topic**:
A named queue or channel on a broker, such as the BullMQ queue `emails` or a Kafka topic. Packages publish to it and consume from it; it depends on its broker.
_Avoid_: Channel, stream (unless the technology uses that word)

**Job**:
Work that runs on a schedule, such as a node-cron task. Its name is its schedule, and the component that declares it contains it.
_Avoid_: Task, cron (as a noun for the component)

**Deployment**:
How a component is built or run, as a file states it: a Dockerfile in the package's directory, or a Kubernetes workload whose image is named like the package. Listed in the inspector's Details, not drawn as its own box.
_Avoid_: Deployment unit (in user-facing text), pod, container

**Library folder**:
In a large graph's All packages view, the libraries of one workspace folder shown as a single box until expanded. It folds the display only; the graph and the component list keep every library.
_Avoid_: Cluster, bucket

**Library connection**:
A calls, publishes, consumes or contains relation to or from a library. The System view does not lift it onto the services that use the library; one note, "N connections live in libraries", lists them. The only user-facing use of "connection".
_Avoid_: Hidden edge

### Annotations

**Note**:
Text a person writes about a component, such as its purpose. It is labeled as theirs and is never evidence.
_Avoid_: Comment, description

**Suggestion**:
Text an AI provider proposes, only after the person consents to send context. It is labeled as a suggestion and is never evidence.
_Avoid_: Insight, recommendation

### Confidence

**Claim**:
Something the architecture model asserts: a component, a relation, or a property of either. Every claim has one confidence level and at least one reason, whatever the level.
_Avoid_: Finding, fact (in user-facing text)

**Observed**:
A claim that a file states directly, such as a Compose image or a declared workspace dependency.
_Avoid_: Confirmed, verified, detected

**Inferred**:
A claim Archwise deduced from other facts, such as a database from a client library. It is always shown with its reasons.
_Avoid_: Deduced, guessed, probable

**Unknown**:
Something Archwise found but could not classify.
_Avoid_: Unrecognized, other

**Attestation**:
A user's statement about one discovered component or relation: **confirmed** or **rejected**, with an optional note. It is stored apart from the evidence and the revisions, and never rewrites them. A rejected component or relation is drawn faded, not removed.
_Avoid_: Approval, verification, override

**Cross-repository relation**:
A relation whose two ends are in different user roots of a multi-root workspace (a root and its own nested repository count as one). It is **confirmed** when evidence names both ends, and **inferred** when a rule matched declared names.
_Avoid_: External link, cross-link

**Analysis**:
One analyzer run over one repository; the unit that the analyzer cache reuses when none of its inputs changed.
_Avoid_: Job, task (a **Job** is a scheduled workload)

**Child revision**:
A revision recorded after another one of the same workspace; it names its parent, and its scan says which analyses reran and what changed.
_Avoid_: Version, snapshot

**Consistency scan**:
A full walk of the roots after events may have been lost (a watcher error, a burst, a branch switch); with content-keyed reuse it cannot keep stale results. Every watch-mode rescan is one.
_Avoid_: Deep scan, full rebuild

**Operation log**:
The Sandbox's ordered list of validated operations, grouped into steps. The Sandbox shown is always its replay up to the current step, so undo and redo move that step and never edit the past. The discovered graph is never touched.
_Avoid_: Changelog, journal

**Proposal state**:
How the Sandbox shows an element: discovered, inferred, confirmed by you, proposed, renamed in Sandbox, or removed in Sandbox. Each state has a text tag or a line style, never colour alone. Only the Sandbox shows renamed and removed; the real graph never has them.
_Avoid_: Status, diff state

**Single point of failure**:
A component that every path from the entry points (frontends, services, and the Sandbox's entry) to some other component passes through; losing it cuts that component off. An entry point itself is never one. Archwise finds them structurally, from relations, not from traffic.
_Avoid_: Bottleneck (a capacity limit, found by the simulator)

**Rebase**:
Moving a Sandbox onto a newer revision by replaying its proposal there. Steps that still apply are kept, and every one that no longer does needs the user's choice: keep (as a question note), accept reality, or discard. Nothing is decided silently.
_Avoid_: Merge, sync

**Provenance**:
Where a simulation input came from: **measured** (observed), **estimated** (reasoned), **assumed** (a template or a guess), or **unknown** (not given; a documented default is used and listed as missing). Every result says the weakest provenance it rests on.
_Avoid_: Confidence (that word is for discovered claims), source

**Checkpoint**:
A named step of the operation log that the user can return to.
_Avoid_: Snapshot (an A/B **snapshot** stores simulation results), save point

**Reason**:
A stable code stating why Archwise holds a claim at its confidence level, such as `client-library:pg`. People read it as a sentence that names the file it comes from; the code stays visible beside it for tracing.
_Avoid_: Justification, explanation
