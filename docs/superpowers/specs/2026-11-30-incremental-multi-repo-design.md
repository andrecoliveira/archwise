# Incremental rescans and multi-repository resolution (Phase 6)

**Status:** accepted for implementation (2026-11-30)
**Roadmap:** Phase 6, the `0.2.0-alpha` marker.
**Builds on:** the sessions and local store spec (2026-11-16), the source analysis spec (2026-11-24), and the local API and live Studio spec (2026-11-30).

## 1. Intent

A graph is useful only while it matches the code. Phase 6 keeps the graph current without full reanalysis:

- An analyzer cache reruns only the analyses whose inputs changed.
- Each rescan produces a child revision that says what changed and what reran.
- A watcher triggers rescans while the Studio is open, and recovers through a consistency scan when events are lost or the branch changes.

Phase 6 also makes relations between repositories explicit:

- Each relation says whether it is confirmed, inferred, ambiguous or unresolved, and why.
- The user can confirm or reject a relation. Those attestations are stored apart from the discovered graph.

## 2. Goals and non-goals

### Goals

- **Analyzer cache.** It is keyed by content, analyzer version, descriptor and cache format.
- **Incremental reanalysis.** One analysis is one analyzer over one repository; only analyses whose inputs changed rerun.
- **Traceable child revisions.** A revision records its parent, which analyses reran and which were reused, and how the graph changed.
- **Watch mode** (`--serve --watch`):
  - debounce;
  - overflow recovery;
  - pause and resume;
  - a clean rescan from the Studio.
- **Branch detection.** Branches are detected by reading `.git/HEAD`, and evidence is marked stale until the rescan after a switch.
- **Cross-repository relations.** Their status and reasons appear in the Studio, along with references that resolve nowhere.
- **Attestations.** The user's confirmations and rejections are kept separately, survive rescans, and list the subjects no longer found.
- **Workspace file export.** `--print-workspace` prints a reviewed `archwise.workspace.json` to stdout and never writes a file.

### Non-goals

- **Per-file caching inside an analyzer.** Analyzers see a repository's files together (import resolution and call contexts need that), so the analysis is the cache unit.
- **Incremental inventory.** Every rescan walks the roots. The walk is the consistency check, and the cache makes analysis cheap.
- **Graph deltas over the wire.** The `graph` event carries a change summary, and the Studio still fetches the whole graph, as in Phase 5.
- **New analyzers.** Terraform outputs and schema registries need analyzers that do not exist yet, so they move out of Phase 6 (§11).
- **Running `git`.** Branches come from reading `.git/HEAD`; no process is spawned.
- **Rebasing a Sandbox onto a new revision.** That is Phase 7. A Sandbox keeps its base, and the existing `baseIsCurrent` flag tells the user.

## 3. Constraints

- **AGENTS.md invariants hold.**
  - Nothing is written into analyzed repositories; watching and `.git/HEAD` reads are read-only.
  - No analyzed code runs.
  - No paths reach the browser.
- **The cache is local data like the store.** It lives in the store's SQLite file, outside every analyzed root, and is off with `--no-store`. Cached outputs hold the same facts the view document already stores: paths, names, masked values. They never hold file text.
- **No new runtime dependency.** Watching uses `node:fs` `watch` with `recursive: true`, which is supported on Node 24 and 26 on all three CI platforms.
- **Domain stays pure.** The cache port and the diff live in `@archwise/application`, SQLite stays in `@archwise/storage`, and the watcher lives in `@archwise/discovery`.

## 4. Analyzer cache (PR 6a)

**Unit.** One analyzer run over one repository, as `runAnalyzers` does today.

**Key.** One row per `(workspaceId, repositoryId, analyzerId)`, which bounds the cache by construction. A row is a hit only when all four of these match:

- `analyzerVersion`;
- `CACHE_FORMAT`, an application constant bumped whenever the fact schema or runner semantics change;
- `descriptorDigest`, the sha256 of the descriptor's `inputs` and `budget` as canonical JSON;
- `inputDigest`, the sha256 of the `PackageFact` list given to the analyzer plus, for each wanted file in path order, its path, its problem, and the sha256 of its text.

**What is cached.** Only outputs whose own status is `complete`: facts, gaps and counts after validation. A `partial` output can come from a deadline, which depends on timing, so it is never cached. A failure is never cached. Outputs larger than 8 MiB are not stored.

**Reading back.** A cached output is revalidated with the same checks as a fresh one: `isFact`, `isCoverageGap` and `isAnalyzerCount`. A row that fails them is a miss and gets overwritten. Reuse never changes the result: the facts, coverage, gaps and counts equal those of a fresh run (tested).

**Ports.**

```ts
interface AnalysisCacheKey {
  workspaceId;
  repositoryId;
  analyzerId;
  analyzerVersion;
  format;
  descriptorDigest;
  inputDigest;
}

interface AnalysisCache {
  get(key: AnalysisCacheKey): unknown | null;
  set(key: AnalysisCacheKey, output: unknown): void;
}
```

The interface has a memory adapter and a SQLite adapter (migration 3, table `analysis_cache`). `runAnalyzers` takes an optional `cache: { store: AnalysisCache; workspaceId; digest: Digest; fresh?: boolean }`. `fresh` skips reads but still writes. A cache that throws counts as a miss, or as a skipped write: the cache may save work but never fail a scan. The input digest also covers the repository's id and label, which analyzers receive. The result gains `runs: { repositoryId, analyzerId, reused: boolean }[]`.

**CLI.**

- With the store on, scans use the cache; `--fresh` ignores it for one run.
- The summary prints "Reanalyzed 1 of 14 analyses (13 reused)".

## 5. Child revisions and change summaries (PR 6a)

- **Parents.** Revisions already take the latest stored revision as their parent, and an unchanged fingerprint reuses it.
- **What the scan record adds.** `analyses` (`total`, `reused`, and the `reran` pairs, at most 500) and `changes` (totals), saved in the existing JSON `summary` column, so no migration is needed.
- **`diffGraphs(previous, next)`** in `@archwise/application` compares two `ArchitectureGraph` views:
  - by node and edge id;
  - a node or edge has "changed" when its label, type, confidence, reasons or evidence differ.
  - It returns `{ added, removed, changed }` id lists. Each category lists at most 500 ids, nodes first and then edges, and the totals stay exact.
- **The CLI after a store-backed scan** prints "Revision rev-… (child of rev-…): 2 added, 1 changed, 0 removed".
- **The server.**
  - The `graph` event and `/api/v1/status` carry `changes` with totals only.
  - `GET /api/v1/changes` returns `{ number, changes }`: the id lists against the workspace's previous stored revision, or `null` for a first revision or with the store off. The Studio uses them only when `number` is the graph it loaded.
- **The Studio.**
  - It tags components that were added or changed "Changed". The tag is text, so it needs no legend.
  - **Scan details** says "Since the previous revision: A added, C changed, R removed".
  - Revision ids stay in the terminal, because the served graph does not carry them.

## 6. Watch mode (PR 6b)

**Flag.** `--watch` is accepted only with `--serve` and without `--resume`; otherwise it exits 2 with a message.

**Watcher.**

- `watchRoots(roots, onEvent)` in `@archwise/discovery` wraps one recursive `fs.watch` per user root and reports relative paths only.
- It drops events under built-in ignored directories (the deny list: `node_modules`, `dist`, `.git`, and the rest), except `.git/HEAD` of a repository.
- An event is only a trigger; the watcher reads no file.

**Scheduler.** `RescanScheduler` in `apps/cli`, pure and with an injected clock:

- It waits for 400 ms of quiet, and at most 5 s under constant churn.
- Rescans never overlap; events during a scan queue exactly one more.

**Recovery.** A watcher `error` (for example `EMFILE`, `ENOSPC` or a removed root), or more than 10,000 events in one window, counts as an overflow:

- The watcher restarts once.
- A consistency scan runs. A consistency scan is a normal rescan: a full walk with content-keyed cache reuse, which cannot reuse stale results.
- If the restart fails, the watch state becomes `stopped`, with the reason. Rescans then stay available from the Studio.

**Pause, resume and clean rescan.**

- `POST /api/v1/watch` with `{"paused": boolean}`, and `POST /api/v1/rescan` with `{"fresh": boolean}`.
- Both need the session cookie and a same origin, take a JSON body of at most 1 KiB, and return 204. A rescan during a scan returns 409.
- While paused, events trigger nothing; the scheduler only remembers that some arrived. Resuming with missed events starts one rescan.

**The feed.**

- `StudioFeed.begin()` starts a new scan: it clears `progress` and `done`, and keeps the current graph shown.
- `/api/v1/status` gains `watch: { state: 'off' | 'watching' | 'paused' | 'stopped', reason: string | null, stale: boolean }`.
- New events: `watch` carries that state, and `begin` marks the start of a rescan.

**Store.**

- Every complete rescan records its revision and scan.
- The server switches to a `SessionService` for the new revision.
- The Studio's open Sandbox keeps its base revision and shows the existing "based on an older revision" notice.

**Studio.**

- A watch bar above the canvas says Watching, Paused, or why watching stopped. It has a pause/resume button and two buttons, Rescan and Clean rescan (decided during 6b: the top bar is full).
- While the user is in Sandbox mode, a new graph is announced ("Real graph updated") and not applied until the user returns to Explore.

## 7. Branches and stale evidence (PR 6b)

**Reading the branch.**

- Discovery reads `<repository>/.git/HEAD` when `.git` is a directory: at most 1 KiB, with no symlinks followed.
- `ref: refs/heads/<name>` gives the branch. A 40- or 64-character hex id gives `detached at <first 7>`. Anything else, or a `.git` file (a worktree or submodule), gives `null`.
- `InventoryRepository` gains `branch?: string | null`. The scan summary served at `/api/v1/scan` carries it per repository; the view graph and the stored scan record do not.

**On a branch change.** When a `.git/HEAD` event fires:

- the feed sets `stale: true` at once and the Studio shows "The checked-out branch changed; evidence may be stale until the rescan completes";
- the rescan runs without waiting for the debounce;
- `stale` clears when it completes.

**Stale excerpts.** Excerpts already answer `changed` when a file's hash differs, and the inspector says so. No change there.

## 8. Cross-repository relations (PR 6c)

**Which relations.** A relation is cross-repository when its two ends belong to different user roots of a multi-root workspace. A root and its own nested repository count as one, as they would in a single-root workspace (decided in the 6c review).

**What resolves across roots.** Before 6c, only package names resolved across roots; calls and topics stayed within their own root. 6c adds:

- **Calls with a declared target.** A call with a host literal or an env name that has no candidate in its own root is resolved against the other roots. One match draws an `inferred` `calls` edge, and several are ambiguous. A relative URL is same-origin, so it never resolves into another repository, and a match in the caller's own root always wins.
- **Topics.** A topic stays one node per root, because each root's evidence and excerpts belong to its own node. A name used in several repositories is listed in `sharedTopics`.
- **Images.** Images are not linked across roots in Phase 6.

**Status of each cross-repository edge.**

- `confirmed` when its confidence is observed (the evidence names both ends);
- `inferred` when its confidence is inferred, with the edge's reason codes as the why.

The user's own verdict (§9) is shown beside the status and never replaces it.

**Ambiguous and unresolved references.**

- `ambiguous` lists ambiguous calls (`ambiguous-call`, with the masked target and the candidate labels) and ambiguous package names (`ambiguous-package-name`). They are listed, not drawn.
- `unresolved` lists outbound calls with a declared target (host or env name) that match no service (`no-matching-service`), once per source and target. Relative calls could never cross, so they stay only in the component's Details. Ambiguous entries are also listed once per reference.
- A dependency on a name no root declares stays an external, such as `express`, and is not listed.

**The data.** `ArchitectureGraph` gains `crossRepository`, present only for multi-root workspaces:

```ts
{
  relations: { edgeId; status: 'confirmed' | 'inferred'; reasons }[];
  ambiguous: { sourceId: string | null; reference; candidates: string[]; code }[];
  unresolved: { sourceId; kind: 'call'; target; code: 'no-matching-service' }[];
  sharedTopics: { technology; name; topicIds: string[] }[];
  totals: { relations; ambiguous; unresolved; sharedTopics };
}
```

Lists are capped at 500 each, with exact totals. The view document version stays at 2, because the field is additive and optional. A multi-root workspace records one new revision after the upgrade, because its view changes.

**Studio.** An **Across repositories** panel opens above the canvas in Explore. It describes the graph on the canvas, which is a resumed historical session's own view when there is one. It lists:
- relations, with their status, reasons and verdict;
- ambiguous and unresolved references, saying why nothing is drawn;
- shared topics;
- attestations whose subject is no longer found.

## 9. Attestations (PR 6c)

**What an attestation is.** A user statement about one discovered subject: `confirmed` or `rejected`, with an optional note. A note has at most 500 characters and no control characters; one that matches a secret pattern is refused (422). Attestations never change the discovered graph or its revisions.

**Storage.** Migration 4 adds the table `attestations`:

- columns `workspace_id`, `subject_kind` (`edge` or `node`), `subject_id` (the view id), `verdict`, `note`, `created_at` and `updated_at`;
- the key is `(workspace_id, subject_kind, subject_id)`.

View ids derive from evidence-stable node ids, so attestations survive rescans.

**API.** All endpoints need the session:

- `GET /api/v1/attestations`;
- `PUT /api/v1/attestations/{kind}/{id}` with `{verdict, note?}`, returning 200 with the attestation (same origin, JSON, at most 4 KiB);
- `DELETE` of the same path (same origin), returning 204, or 404 when there was none;
- a subject id is at most 512 bytes, URL-encoded.

With `--no-store`, the endpoints return 503 and the Studio hides the controls.

**Studio.**

- **Components:** the inspector shows Confirm, Reject and Clear, and "Confirmed by you" or "Rejected by you".
- **Cross-repository relations:** the panel offers the same controls.
- A rejected component or relation is drawn faded; a relation is also dashed. Simulation inputs are unchanged in Phase 6.
- Attestations whose subject is no longer found are listed with a Remove action.

## 10. Workspace file export (PR 6c)

The format already exists (`parseWorkspaceFile`, `--workspace`). `--print-workspace`:

- prints a workspace file for the given roots, or for a `--workspace` file;
- uses paths relative to the current directory and the labels the scan would use;
- exits.

It writes no file; the user reviews and redirects it. The API never offers it, because it contains paths.

## 11. Roadmap changes

The work package "Resolve … schemas … Terraform outputs" moves to a post-1.0 analyzer pack in the roadmap, because no analyzer produces those facts. Phase 6 resolves the coordinates the current analyzers emit.

## 12. Tests

**6a**

- **Cache unit tests (application):**
  - hit, plus misses on version, format, descriptor and input digest;
  - partial and failed outputs are not cached;
  - a corrupt row is a miss;
  - `fresh`;
  - reuse equals a fresh run.
- **SQLite adapter:** migration 3 upgrade from version 2, and the round trip.
- **`diffGraphs` unit tests.**
- **CLI integration:**
  - scan, change one `.ts` file, rescan;
  - only the analyses wanting `.ts` in that repository rerun;
  - the child revision's parent is the first one;
  - changes list the affected component;
  - an unchanged rescan reuses the revision.
- **Invalidation integration:** a bumped analyzer version and a bumped `CACHE_FORMAT` rerun everything.

**6b**

- **Scheduler unit tests** (fake clock):
  - debounce;
  - max wait;
  - no overlap;
  - pause and resume;
  - overflow and restart;
  - stopped.
- **Watcher integration:** a real file edit triggers one event batch, and ignored directories trigger nothing.
- **`.git/HEAD` parsing:** branch, detached, worktree file, oversized, symlink.
- **Server:**
  - `/api/v1/watch` and `/api/v1/rescan`: auth, origin, body limit, 409;
  - the `watch` event;
  - `stale`.
- **Browser smoke:** with `--watch` on a temporary copy, an edit adds a component without a reload, and pause stops it.

**6c**

- **Cross-repository resolution** on a two-root fixture: confirmed, inferred, ambiguous and unresolved, each with its reason, plus caps.
- **Attestation service and SQLite** (migration 4): put, update, delete, survive a rescan, orphans.
- **API:** auth, 503 without the store, secret notes refused.
- **Studio unit tests:** the panel and the inspector controls.
- **`--print-workspace`** output round-trips through `parseWorkspaceFile`.

## 13. Delivery

| PR | Scope |
|---|---|
| 6a | Cache port, SQLite migration 3, cached `runAnalyzers`, `--fresh`, `diffGraphs`, scan `runs` and `changes`, Studio change marks |
| 6b | Watcher, scheduler, watch/rescan endpoints, feed `begin`, branch detection, stale state, smoke |
| 6c | Cross-repository statuses, unresolved references, attestations (migration 4), Studio panel, `--print-workspace`, exit-gate table |

Docs move with each PR: `architecture.md`, `security.md` (cache contents, new endpoints), `sessions.md` (migrations), `alpha-testing.md`, `CONTEXT.md` (Analysis, Attestation, Consistency scan), the roadmap and changesets.

## 14. Exit-gate mapping

| Exit criterion | Evidence |
|---|---|
| A one-file change reruns only affected analyzers and produces a traceable child revision | 6a CLI integration test (`runs`, parent id, `changes`) |
| Watch overflow and branch switches recover through a consistency scan | 6b scheduler and watcher tests, and the smoke |
| Multi-repo relations expose why they are confirmed, inferred, ambiguous, or unresolved | 6c resolution tests and the panel |
| Cache invalidation tests cover analyzer and schema upgrades | 6a invalidation tests |

## 15. Calls made by Claude (owner may overturn)

- **The cache unit is one analyzer over one repository, not one file.** It matches the analyzer contract and still meets "only affected analyzers".
- **The cache lives in the store's SQLite file**, one row per (workspace, repository, analyzer), and is off with `--no-store`.
- **Only `complete` outputs are cached,** because a deadline-partial output is not reproducible.
- **Change summaries plus a full refetch, not wire patches,** because graphs fit and a patch protocol adds failure modes.
- **A consistency scan is a full walk with content-keyed reuse.** No separate deep mode.
- **Debounce of 400 ms with a 5 s ceiling; overflow above 10,000 events per window.**
- **Branches come from reading `.git/HEAD` only.** Worktrees and submodules report no branch.
- **A Sandbox keeps its base on rescans.** Rebase is Phase 7.
- **Cross-repository status derives from existing confidence, reason codes and ambiguity diagnostics.** There is no new inference.
- **Attestations are keyed by view id;** a subject that disappears is listed, never silently dropped.
- **Terraform outputs and schema registries leave Phase 6** for a post-1.0 analyzer pack.
- **`--print-workspace` prints to stdout only.**
- **The Studio's change marks are a text tag and a line in Scan details,** not a legend and a parent id on the chip (decided during 6a).
- **Plain scans (`--graph`, `--json`, the summary) still never open the store,** so they never use the cache. Only `--serve` and `--sessions` do.
- **A `.git/HEAD` event always marks evidence stale and rescans at once,** without comparing branch names first. The rescan itself reads the new branch (decided during 6b: simpler, and a HEAD rewrite is rare).
- **Every scan in watch mode, the first included, runs through one scheduler,** so the Studio's Rescan never overlaps the initial scan.
- **A rescan continues the Studio's current session** (`SessionService.continueFrom`), so autosave keeps working across revisions.
  - A reserved one keeps its ID and the revision it was edited on.
  - A stored one is resumed, and keeps its base. So after a saved Sandbox, Explore shows that base with the existing "Architecture changed since this session started" notice and its "Start a new session on the current graph" action, until Phase 7 adds rebasing.
- **`--fresh --watch` reanalyzes everything on the first scan only;** Clean rescan asks for it again.
- **A rescan that cannot be recorded keeps serving the previous session service.**
- **Cross-root calls use only declared targets (host, env name).** Relative URLs stay same-origin (decided during 6c, when it turned out calls had resolved per root only).
- **Topics are listed as shared, not merged across roots,** because evidence and excerpts are per repository. Images are not linked across roots in Phase 6.
- **Unresolved references are calls only;** unknown dependency names stay externals.
- **Attestations mark the graph and leave simulation inputs unchanged.** Relations are attested in the Across repositories panel, and components in the inspector.
- **Three PRs.**
