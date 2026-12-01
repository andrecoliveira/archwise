# Architecture

## Runtime shape

Archwise is a local Node.js/TypeScript application with a browser UI. A single CLI command starts an application service bound to loopback and opens a capability-scoped browser URL.

```text
Developer repositories (read-only)
          │
          ▼
Discovery adapters ──> normalized evidence ──> graph builder
                                                  │
                                                  ▼
                                      local snapshot store
                                                  │
                         ┌────────────────────────┼─────────────────────┐
                         ▼                        ▼                     ▼
                  local HTTP API            simulator           optional AI
                         │                                          adapters
                         ▼
              Svelte + Svelte Flow UI
```

## Components

### CLI and workspace resolver

The CLI owns path resolution, startup options, lifecycle, browser launch, and human-readable diagnostics. Default invocation analyzes `cwd`; repeated `--repo` arguments or a workspace manifest add repositories. The CLI never changes process-wide working directory after paths are resolved.

### Discovery engine

Discovery is a pipeline of independently testable analyzers.
- `@archwise/discovery` inventories files and manifests and reads only the files analyzers declare, never deny-listed ones.
- `@archwise/analyzers` holds the built-in analyzers: `node-roles`, `node-workspace`, `docker-compose`, `prisma-schema`, `ts-source` (TypeScript and JavaScript parsed as syntax with the `typescript` parser API only), `dockerfile` and `kubernetes-manifest` (deployments read as data). They are pure functions over that text, with no Node built-ins, that emit normalized facts with evidence.
- `@archwise/application` defines the analyzer contract and runs analyzers in isolation, with per-analyzer time and file budgets. Its `resolveArchitecture` merges inventory and facts into the view graph: packages, services, frontends, datastores, queues, external systems, topics and jobs, with typed edges keyed by (source, target, kind): `depends-on`, `calls` (outbound HTTP calls resolved by host, env name or route), `publishes`, `consumes` and `contains`. Connections a library states stay on the library; the Studio's System view lifts only `depends-on` through hidden libraries.

Analyzers declare their file names, extensions, exclusions, version and budget. Discovery skips excluded files unread and gives extension-matched inputs their own source budget, so source never truncates the inventory. See [Discovery](discovery.md#architecture-analyzers).

### Domain and application services

The domain defines versioned graph, evidence, scenario, diagnostic, and coaching types. Application services coordinate scans, revisions, sandboxes, simulations, imports/exports, and provider calls. They enforce invariants independent of UI or transport.

### Local persistence

SQLite is the local index ([ADR 0006](decisions/0006-local-store-node-sqlite.md)). `@archwise/storage` implements the application store ports on `node:sqlite`. It is implemented today for workspaces, graph revisions, Sandbox sessions, scan records and the analyzer cache; scenarios are a future table.

**Incremental analysis (Phase 6a).** One analysis is one analyzer over one repository, which is how `runAnalyzers` already worked. With the store on, the CLI opens it once per scan, after the inventory and before the analyzers. `runAnalyzers` then reuses an analysis whose key matches:
- the analyzer version;
- `CACHE_FORMAT`;
- the digest of the descriptor's inputs and budget;
- the digest of the package list and of each wanted file's path, problem and text hash.

Only outputs the analyzer itself reported `complete` are stored, so a deadline-partial result is never reused. A reused output is validated like a fresh one, and gives the same facts, coverage, gaps and counts. Every rescan still walks the roots in full; the walk is the consistency check.

**Child revisions.** Each recorded scan keeps which analyses reran. `diffGraphs` compares the view with the previous revision's view, and the scan record keeps the totals. The terminal prints both: "Reanalyzed 1 of 7 analyses (6 reused)", then "Revision rev-… (child of rev-…): 0 added, 1 changed, 0 removed". The server serves the id lists at `/api/v1/changes`, and the Studio tags those components "Changed". Content-addressed blobs may later hold larger derived artifacts.

Storage lives in an OS-appropriate application data directory, not inside analyzed repositories. On open the store does the following:
- runs an integrity check and quarantines a corrupt file;
- refuses a store written by a newer Archwise;
- backs up the file before migrating;
- applies migrations in one transaction.

See [Sessions and the local store](sessions.md).

### Local API

The server exposes versioned JSON endpoints and Server-Sent Events initially for scan progress and graph patches. It binds to `127.0.0.1` by default, validates `Origin`, requires a random per-session capability token, limits request size, and accepts only registered workspace identifiers rather than arbitrary paths.

The server lives in `@archwise/server` (`apps/server`). It depends only on the application and domain contracts. It never reads the scanned files: the CLI, as the composition root, hands it the graph, the session service and an `ExcerptSource` that reads excerpts behind opaque ids. **Live scans** (Phase 5b). `--serve` starts the server before scanning. The scan publishes to a `StudioFeed`: progress, the packages-only graph after the inventory (stage `packages`), then the complete graph with excerpts and sessions after the analyzers and the store (stage `complete`).
- `GET /api/v1/status` returns `{ graph: { number, stage }, progress, done }`.
- `GET /api/v1/events` streams `progress`, `graph` and `done` as server-sent events, with monotonic ids and a `ping` every 15 s:
  - a (re)connect replays the latest state;
  - progress is throttled to ten events a second.
- The Studio refetches the graph on each newer `graph` event. It picks its opening mode for good only on the complete graph.
- Sessions and revisions are recorded only for the complete graph.

**Cross-repository relations** (Phase 6c). `resolveArchitecture` resolves a call with a declared host or env name against the other roots when its own root has no match. It also adds `crossRepository` to multi-root view graphs: relations with status and reasons, ambiguous references, unresolved calls and shared topic names. **Attestations** are a separate store table, served behind the session at `/api/v1/attestations`; the Studio overlays them on the graph and never sends them back into a revision.

**Watch mode** (Phase 6b, `--serve --watch`) runs every scan, the first included, through one `RescanScheduler`. A rescan is driven by four parts:
- **`watchRoots`** in `@archwise/discovery` triggers it.
- **`StudioFeed.begin()`** starts it: the previous complete graph stays served, and no packages-only graph is published.
- **The store.** The rescan reuses the process's store and cache. The new `SessionService` continues the Studio's current session.
- **The status.** `/api/v1/status` and the `watch` event carry `{ state, reason, stale }`.

`POST /api/v1/watch` with `{"paused": boolean}` and `POST /api/v1/rescan` with `{"fresh": boolean}` drive it. Both need the session, a same origin, JSON and a body of at most 1 KiB; a rescan during a scan returns 409. While the Sandbox is open, the Studio holds a new real graph until the user returns to Explore.

Today it serves the view graph (`/api/v1/graph`), the scan summary (`/api/v1/scan`), health, the session routes and evidence excerpts (`/api/v1/evidence/excerpt/<id>`). The served graph's evidence items carry an `excerptId`: an opaque key for an evidence item of the latest scan, held only in server memory. An excerpt is at most 40 lines, masked and never cached. The graph stored in sessions never carries these ids. See [ADR 0008](decisions/0008-excerpts-and-stored-config-values.md) and [Security](security.md#evidence-excerpts).

### Browser workspace

Svelte 5 renders the application shell; Svelte Flow renders interactive graphs (see ADR 0005). Since Phase 7a, the Sandbox's source of truth is the `@archwise/domain` operation log (`sandbox-log.ts`): validated operations, replay, `diffStates` and `materialize`. The canvas keeps a working state, and each change is recorded as the diff from the previous state, as one step. This pays the Sandbox model part of the ADR 0005 debt; the canvas and simulation inputs remain in the app.

**Comparison** (Phase 7c). `compareSandbox` in `@archwise/domain` compares the base with the replayed proposal and finds:
- cycles, using iterative Tarjan over every relation except `contains`;
- single points of failure, as non-entry nodes that dominate another node from a virtual root linked to every entry (frontends, services, the proposed entry). One pass of iterative Cooper–Harvey–Kennedy dominators runs per graph; relations the user rejected are left out;
- relations between repositories, before and after.

`narrative` turns the result into fixed sentences. The Studio runs the comparison only while its panel is open.

**Simulator** (Phase 8a). `@archwise/simulator` is pure and depends on nothing; the boundary rule `simulator-inward-only` enforces this. It turns an `archwise-scenario` (proposed components, sync and async connections, traffic, retries and a seed, every number with its provenance) into an envelope. The envelope carries the results, the formulas, the assumptions, the missing inputs, the warnings and the sensitivity drivers. The Studio's scenario model uses it (8b). The A/B snapshots keep the v1 capacity model.

**Interviewer** (Phase 9a). `@archwise/interviewer` is pure and depends on nothing; the boundary rule `interviewer-inward-only` enforces this. It holds:
- the question packs, by rubric dimension and difficulty;
- the hint ladder;
- the interviewer, coach and reviewer modes;
- triggers that cite the user's work;
- the scored review.

It reads only **interview facts**, which the Studio builds from the discovered graph, the Sandbox comparison and the scenario model: counts, kinds, component names and results, never source or paths. No model or network is involved.

**AI contracts** (Phase 9b). `@archwise/ai` depends only on the domain; the boundary rule `ai-contracts-core-only` enforces this. It holds:
- `ProviderAdapter`, with streaming completion, token estimation and cancellation;
- `AiError`, with fixed messages per kind;
- `buildContext`: categories, redaction and a budget;
- `ConsentLedger`;
- `buildRequest`: the untrusted-context prompt, with no tools;
- `parseProposals`.

The server's `AiRoutes` holds the provider, the ledger and recent previews in memory.

**Adapters** (Phase 9c): `@archwise/ai-openai-compatible` (plain `fetch`) and `@archwise/ai-anthropic` (the official SDK).
- Only the CLI composition root (`apps/cli/src/ai-config.ts`) imports them.
- They depend only on `@archwise/ai`.

Two boundary rules enforce this: `ai-adapters-cli-only` and `ai-adapters-contracts-only`.

**Revision timeline.** `GET /api/v1/revisions` lists the stored revisions with labels from `revisionLabel(scan)`. The UI never receives unrestricted filesystem access.

**The Studio layout:**
- A top bar holds the workspace name, the revision chip, the **Explore** and **Sandbox** tabs, component search, the save status, Sessions and the theme toggle.
- Three columns sit below it:
  - **left:** the component list and Scan notes in Explore, the catalog in Sandbox;
  - **center:** the canvas;
  - **right:** the inspector.

  The side columns collapse, and below 1100 px of viewport width they become drawers.

**Opening mode.** When the page loads, the Studio opens in Explore if the scan found components, and in Sandbox otherwise. Refreshing the graph, resuming a session, or starting or deleting one keeps the mode the person chose. A browser reload opens Explore again.

**Design tokens.**
- Every colour is a token in `apps/web/src/styles/tokens.css`, with a dark theme (the default) and a light theme. A test fails on any literal colour elsewhere.
- The tokens follow one rule: the fill colour says what a component is, the line style says how sure Archwise is, and the accent marks only selection and focus.

**Pieces and cards.**
- Components are drawn as isometric **pieces** (`apps/web/src/iso/`) or as flat **cards**. A pure geometry kit (`iso/kit.ts`) projects true 30° isometric shapes, and one Svelte component draws each kind.
- Pieces are the default in the System view; cards are the default in All packages, in Sandbox and in any view with more than 80 components. A person's choice is remembered per view.
- Selecting a component lights its plinth and dims what it does not connect to. Focused relations show a dot that stops before the arrowhead.
- Animations are decorative. They never encode data, and they never run when the operating system asks for reduced motion.
- The canvas region is focusable:
  - arrow keys pan;
  - `+` and `-` zoom;
  - `0` fits;
  - Enter or Space selects the focused component;
  - Esc clears the selection.
- The Studio's selection is the only source of what the canvas marks as selected, whether it comes from a click, the list or the keyboard. Zoom stays between 25% and 300%.

The design decisions are in the [Studio redesign spec](superpowers/specs/2026-11-23-studio-redesign-design.md). The words the UI uses are in [`CONTEXT.md`](../CONTEXT.md).

**Large graphs** (Phase 5c):
- **Folding.** The System view already hides libraries. Above 300 components, All packages folds libraries by workspace folder into one group node each (`packages/ · 1,500 libraries`), and merges their relations onto it. Frontends, services and infrastructure stay individual.
- **Grouping key.** Grouping uses the search's results, so a folder's count and relations match the search. Many small folders fold by their top-level folder.
- **Expanding.**
  - Selecting a group lists its libraries. It offers to show them only while the canvas stays under 300 components, because the layout runs on the main thread and 1,500 libraries would take tens of seconds.
  - **Fold libraries again** closes opened folders.
  - Selecting a folded library in the component list shows it in the inspector and keeps its folder folded.
- **Keyboard.** Off-screen components are not in the page, so the keyboard route to every component is the component list.
- **Rendering.** The canvas renders only the elements in view, and layouts are cached by graph signature.
- **Budget.** The browser smoke checks it on a generated workspace of 1,500 libraries and 4,000 dependencies:
  - the first view is under 5 s;
  - switching to All packages is under 5 s;
  - a selection updates the inspector within 500 ms of the click (1,000 ms on CI runners), measured from the test driver, including for a folded library.

  Both 5 s timers stop when the layout settles. On a 2026 laptop with Chrome, the measurements were 323 ms, 141 ms, 154 ms and 149 ms.
- **Not yet built.** Server-side filtering is not implemented.

## Core data flow

1. Resolve and validate workspace roots.
2. Inventory allowed files while respecting ignore and safety rules.
3. Run analyzers and store normalized evidence with diagnostics.
4. Build a new immutable graph revision.
5. Stream progress and patches to the UI.
6. Render the newest complete or partial revision with provenance.
7. Base sandboxes on an explicit revision and detect stale bases after rescans.

## Failure behavior

Analyzer failures are isolated and become diagnostics; they do not invalidate facts produced by other analyzers. Cancellation leaves the last complete graph revision available. Corrupt local state is quarantined and reported, not silently overwritten. Unsupported files appear as coverage gaps. Remote-provider failures never prevent local inspection or deterministic simulation. The store's failure modes, and the budgets CI enforces, are in [Performance and reliability](performance.md).

## Versioned contracts

Snapshots, sandbox operations, simulator inputs, and provider request envelopes each carry a schema version. Readers accept supported older versions through explicit migrations and reject unknown future versions with a recovery message. Package interfaces use shared runtime validation rather than TypeScript types alone.
