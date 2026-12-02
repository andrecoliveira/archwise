# End-to-end implementation roadmap

## Purpose

This roadmap turns the Archwise specification into an ordered delivery program from an empty documentation repository to a stable public `1.0.0` release. It is the sequencing source of truth, not a substitute for phase-level implementation plans. Every phase receives a focused plan with exact files, tests, migrations, and review steps immediately before execution.

## Definition of finalization

Archwise reaches the end of this roadmap when version `1.0.0` is publicly released and all of the following are true:

- a developer can install and run Archwise on supported Linux, macOS, and Windows environments;
- running from `cwd` or an explicit multi-repository workspace produces an evidence-backed graph;
- the graph opens automatically in a local Svelte Flow browser workspace (ADR 0005);
- discovery never executes analyzed project code and does not modify analyzed repositories;
- real graph revisions, sandbox operations, comparisons, simulations, and exports work offline;
- deterministic interview packs work offline and optional AI providers require explicit configuration and consent;
- security, compatibility, accessibility, performance, packaging, contribution, and release gates pass;
- public APIs and portable formats have a documented compatibility policy;
- contributors can understand, test, extend, and release the project from repository documentation;
- the repository carries an OSI-approved license and community/security policies.

Finalization does not mean development stops. It establishes a reliable open-source core and a versioned foundation for post-1.0 analyzers, integrations, collaboration, and optional commercial services.

## Program rules

1. Deliver a working vertical slice at the end of each phase; do not build disconnected layers for several phases.
2. Use test-driven development for domain rules, security boundaries, parsers, migrations, and compatibility behavior.
3. Keep `main` releasable. Work through small branches and reviewed pull requests.
4. Record changes to invariants, formats, trust boundaries, or package direction in ADRs.
5. Prefer stable contracts and adapters over shared mutable utilities.
6. A phase cannot close with known critical security defects, undocumented migrations, failing tests, or placeholder behavior.
7. Preserve the offline path. New networked capabilities must degrade cleanly when unavailable.
8. Measure before optimizing; keep performance fixtures and budgets reproducible.

## Current state

Snapshot as of 2026-12-01, after PRs #5 to #44 (including the three Studio redesign PRs): every phase's repository work is done, and 1.0.0 waits on the owner actions in Phase 11. Issues and milestones remain the live tracker.

**Studio redesign (interlude before Phase 4 PR 2), done.** PR 3 added the comprehension rules: reason codes read as sentences with their file and line, a fixed inspector (text-only header, confidence band, Details, Relations and Evidence tabs), summary lines that state only claims, relation wording from the relation kind, indirect relations that keep their chain of steps, labelled counters that filter, external-system categories (Stripe as a payments terminal), stored and masked Compose properties, and bounded, masked evidence excerpts ([ADR 0008](decisions/0008-excerpts-and-stored-config-values.md)). PR 2 had added the isometric pieces with a pieces/cards toggle, focus and travelling relation dots, the canvas keyboard, and reduced-motion support. PR 1 had added design tokens with dark and light themes, the bundled font, the three-column layout with a top bar, Explore and Sandbox tabs, the revision chip, Scan notes and flat component cards. See the [spec](superpowers/specs/2026-11-23-studio-redesign-design.md). Phase 4 then completed with source analysis (PRs 2a and 2b), deployments (PR 3a) and the precision review that closed its exit gate (PR 3b). Phase 5 completed with the server package, live scans, and large graphs with accessibility checks (PRs #24–#26). Phase 6 completed with incremental rescans, watch mode and relations across repositories with user attestations (PRs #27–#29). Phase 7 ([spec](superpowers/specs/2026-11-30-sandbox-operations-design.md)). PR 7a made the Sandbox an operation log in `@archwise/domain`, with undo, redo, checkpoints, discard and duplicate. PR 7b added proposal states: discovered components and relations marked removed or renamed in the Sandbox, notes, and a legend. PR 7c added the structural comparison and the revision timeline. Phase 7 completed with PR 7d: rebase with explicit conflict resolution, checksummed exports and the canvas band (PRs #30–#34). Phase 8 ([spec](superpowers/specs/2026-12-01-deterministic-simulator-design.md)). PR 8a added `@archwise/simulator`: validated scenarios with provenance, the seeded engine, its envelope and the templates. Phase 8 completed with PR 8b, the Studio's scenario model (PRs #35–#36). Phase 9 ([spec](superpowers/specs/2026-12-01-interviewer-and-ai-design.md)). PR 9a added `@archwise/interviewer` and the Sandbox's offline interview practice: question packs, a hint ladder, questions that cite the user's work, and a review scored from evidence. PR 9b added `@archwise/ai` (provider-neutral contracts), the server's preview-and-consent AI routes, and the Sandbox's AI assistant with proposals that apply only on Accept. Phase 9 completed with PR 9c: the local OpenAI-compatible and remote Claude adapters, configuration from the environment, `--no-ai`, and the synthetic evaluation suite (PRs #37–#39). Phase 10 completed its automated gates with PRs #40–#42 ([spec](superpowers/specs/2026-12-01-product-hardening-design.md)): the threat-model review and fuzzing, performance budgets and reliability, accessibility, and the compatibility freeze; its owner actions are listed in the phase. Phase 11 completed its repository work with PRs #43–#44: the package, the signed release pipeline, and the guides and governance. 1.0.0 waits on the owner actions listed there.

| Phase | State on `main` | What is missing for the exit gate |
|---|---|---|
| 0 | Complete (2026-11-15) | — |
| 1 | Complete (2026-11-15) | — |
| 2 | Complete (2026-11-16) | — |
| 3 | Complete (2026-11-22) | — |
| 4 | Complete (2026-11-30) | — |
| 5 | Complete (2026-11-30) | — |
| 6 | Complete (2026-11-30) | — |
| 7 | Complete (2026-12-01) | — |
| 8 | Complete (2026-12-01) | — |
| 9 | Complete (2026-12-01) | — |
| 10 | Complete for automated gates (2026-12-01) | Owner actions: assistive-technology and browser passes, desktop launch, onboarding rehearsal |
| 11 | Repository work complete (2026-12-01) | Owner actions: the npm publisher, the GitHub environment, the Phase 10 passes, the live AI demonstration, the 1.0.0 release and the announcement |

Alpha slices were delivered ahead of the phase order. Their placement in apps is accepted debt ([ADR 0005](decisions/0005-svelte-flow-browser-workspace.md)). Each later phase must move that logic behind package contracts.

## Delivery map

| Phase | Outcome | Depends on | Release marker |
|---|---|---|---|
| 0 | Governance and decisions | Specification | repository ready |
| 1 | Monorepo and quality foundation | 0 | `0.1.0-dev` |
| 2 | Domain contracts and local storage | 1 | internal contracts v1 |
| 3 | Safe workspace inventory | 2 | CLI inventory preview |
| 4 | Node/TypeScript and infrastructure discovery | 3 | useful graph fixture |
| 5 | Local API and browser inspection | 4 | first end-to-end alpha |
| 6 | Incremental rescans and multi-repo resolution | 5 | `0.2.0-alpha` |
| 7 | Sandbox, comparison, and portability | 6 | `0.3.0-alpha` |
| 8 | Deterministic simulator | 7 | `0.4.0-alpha` |
| 9 | Offline interviewer and optional AI | 8 | `0.5.0-beta` |
| 10 | Hardening, accessibility, and performance | 9 | release candidate |
| 11 | Packaging, community launch, and `1.0.0` | 10 | `1.0.0` |

---

## Phase 0 — Governance and irreversible decisions

Status: complete. The following are in place:

- contribution guidelines, issue forms, a PR template and initial code ownership;
- Apache-2.0, DCO and the security policy, with GitHub Private Vulnerability Reporting enabled and verified;
- accepted ADRs 0001–0005.

The repository is public. Completed 2026-11-15:

- [Code of Conduct](../CODE_OF_CONDUCT.md) (Contributor Covenant 2.1) with a private enforcement contact;
- `main` is protected by required PRs, required checks and resolved conversations.

### Goal

Make legal, contribution, compatibility, and architectural expectations explicit before code attracts dependencies and contributors.

### Work packages

- Select an OSI-approved license after evaluating contribution and open-core goals. Apache-2.0 is the recommended default because it provides an explicit patent grant; the owner makes the final legal decision.
- Add `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, issue templates, pull-request template, and code-ownership rules.
- Decide Node LTS support, package manager, monorepo tool, module format, minimum browser targets, and versioning policy in ADRs.
- Define maintainer roles, review expectations, decision process, DCO or contributor agreement policy, and security response channel.
- Convert the proposed local-first ADR to accepted after reviewing the selected license and boundaries. Done: ADR 0001 is accepted.
- Create a public roadmap label/milestone structure without presenting dates as commitments.

### Exit gate

- License and policies are visible from the README.
- A clean contributor can understand how to propose, test, review, and report a vulnerability.
- Architecture and tooling decisions are accepted ADRs with consequences and alternatives.
- Branch protection requirements are documented and enabled where the GitHub plan permits.

---

## Phase 1 — Monorepo and quality foundation

Status: complete. The foundation from PR #4 is on `main`:

- seven private packages with strict TypeScript, lint, tested import boundaries and Changesets;
- component and process tests;
- cross-platform CI, dependency auditing and redacted secret scanning.

Completed 2026-11-15: CodeQL and dependency review are running, and the required branch checks are enforced on `main` (see [CI/CD](ci-cd.md)). No application release has been published.

### Goal

Create the smallest buildable TypeScript workspace with enforceable package boundaries and a CI pipeline that future contributors can trust.

### Work packages

- Bootstrap pnpm workspaces with Turborepo, Node LTS, strict TypeScript, ESM, ESLint, Prettier, Vitest, Changesets, and dependency-boundary checks.
- Create empty but compilable `domain`, `schemas`, `application`, `cli`, `server`, and `web` packages/apps.
- Add a shared test fixture package and deterministic temporary-workspace helpers.
- Establish commands: `format`, `lint`, `typecheck`, `test`, `test:integration`, `build`, `check`, and `dev`.
- Add CI for lockfile install, formatting, linting, type checking, unit tests, build, dependency review, secret scan, and CodeQL.
- Add architectural tests that prevent domain imports from framework, filesystem, database, UI, or provider packages.

### Exit gate

- A clean clone can install and run `pnpm check` from documented prerequisites.
- Every package builds independently and exposes only declared entry points.
- CI uses least privileges and pinned actions.
- No production feature is claimed; the first release is development-only.

Detailed execution plan: [`superpowers/plans/2026-11-08-archwise-foundation.md`](superpowers/plans/2026-11-08-archwise-foundation.md).

---

## Phase 2 — Domain contracts and local persistence

Status: complete (2026-11-16). The graph-contracts slice is implemented in `@archwise/domain` and `@archwise/schemas`. It covers the validated, immutable and canonically serialized `archwise.graph` v1 revision, strict import, and sandbox base references; see the [spec](superpowers/specs/2026-11-11-graph-contracts-design.md). The sessions slice adds the following (see [Sessions](sessions.md) and [ADR 0006](decisions/0006-local-store-node-sqlite.md)):

- application store ports and a `SessionService`;
- the `@archwise/storage` SQLite adapter, with transactional migrations, pre-migration backup, corruption quarantine and refusal of newer schemas;
- revision recording from discovery;
- the protected session API and `--sessions` / `--no-store`.

The Studio uses the store: autosave, a session list, resume, a changed-architecture notice and `--resume`. Manifest text is redacted at the discovery boundary, and the graph validator rejects labels with home directories or secret shapes ([Security](security.md#redaction-at-the-discovery-boundary)).

Exit-gate evidence:

| Exit criterion | Evidence |
|---|---|
| Domain and schemas stay independent of Node APIs and frameworks | `scripts/check-boundaries.mjs` rules with regression tests in `scripts/tests/boundaries.test.mjs`, run by `pnpm check` |
| The same fixture serializes identically across platforms | The golden canonical-bytes test in `packages/schemas/tests/graph-json.test.ts` passes on the CI matrix (Linux, macOS, Windows × Node 24, 26) |
| Corrupt or future-version data fails safely with actionable diagnostics | Graph import rejects future versions (`unsupported-future-version`); the store quarantines corrupt files and refuses newer schemas untouched (`packages/storage/tests/lifecycle.test.ts`) |
| Storage recovery is documented and tested | [Sessions: recovery and failures](sessions.md#recovery-and-failures), the user guide's [store failure section](alpha-testing.md#if-the-local-store-fails), and the lifecycle tests |
| Redaction tests (required tests) | Domain primitive and validation tests, the inventory adapter test and the built-CLI test in `scripts/tests/cli-smoke.test.mjs` |

Work packages moved to the phase that first needs them, so no port exists without a caller: the filesystem inventory port and scan repositories (Phase 3), scan lifecycle events and event publication (Phase 5), and the provider port (Phase 9). Browser launch stays in `apps/cli`, the composition root, now that the server lives in `@archwise/server` (Phase 5).

### Goal

Implement the stable vocabulary and revision model used by every later capability.

### Work packages

- Define runtime-validated IDs, workspace roots, evidence, diagnostics, normalized facts, graph nodes/edges, graph revisions, views, analyzer capabilities, and scan lifecycle events.
- Model confidence as explainable categories plus supporting reasons.
- Define version envelopes for snapshots, sandbox operations, scenarios, coaching sessions, and exports.
- Implement immutable graph-revision construction and validation.
- Define application ports for clock, ID generation, filesystem inventory, storage, event publication, browser launch, and provider access.
- Implement SQLite workspace, scan, revision, and diagnostic repositories with transactional migrations and backup behavior.
- Add JSON export/import for a minimal graph revision with path normalization and schema checks.

### Required tests

- Unit tests for every invariant and invalid transition.
- Property tests for graph identity, deterministic serialization, and immutable revisions.
- Contract tests for in-memory and SQLite repositories.
- Migration tests from every supported schema fixture.
- Redaction tests proving secrets and absolute home paths cannot enter exports.

### Exit gate

- Domain and schemas remain independent of Node APIs and frameworks.
- The same fixture serializes identically across supported platforms.
- Corrupt or future-version data fails safely with actionable diagnostics.
- Storage recovery behavior is documented and tested.

---

## Phase 3 — Safe workspace inventory

Status: complete (2026-11-22, PRs #14 and #15; [spec](superpowers/specs/2026-11-19-safe-workspace-inventory-design.md)). The safe inventory is implemented in `@archwise/discovery`:

- one or several user roots (`--path`, repeated `--repo`, or a reviewed `--workspace` file), resolved, deduplicated and given stable IDs and unique labels;
- gitignore and built-in ignore rules;
- symlinks that are never followed;
- nested repositories and overlapping roots;
- budgets shared across repositories, with a reason category for every skipped path;
- manifest hashing and cancellation;
- the per-repository CLI summary and `--json` v2;
- scan records in the store (schema v2), and a multi-repository workspace identity without a schema change.

The Studio shows one graph across repositories, with cross-repository dependency edges, each node's repository label, and a scan summary in the header ([Discovery](discovery.md#several-repositories)).

Exit-gate evidence:

| Exit criterion | Evidence |
|---|---|
| Default scan performs no project execution, network access, or writes inside roots | `@archwise/discovery` imports only `node:fs`, `node:path`, `node:crypto` and `node:buffer` among Node built-ins (Phase 6 adds read-only `fs.watch` and a `.git/HEAD` read), and the boundary rule `discovery-inward-only` keeps app code out of it; `scripts/tests/session-store-integration.test.mjs` proves fixtures byte-identical, including file modification times: a single root after `--serve`, `--sessions`, `--json` and `--graph`, and two roots after `--sessions`, `--json` and `--graph` |
| Every skipped path has a reason category | `packages/discovery/tests/walker.test.ts` asserts the reason of each skipped fixture path, including budgets, nested repositories, overlapping roots and repositories a budget left unscanned |
| Inventory results are deterministic for unchanged files and analyzer versions | The determinism test in `walker.test.ts`, and `apps/cli/tests/compat.test.ts`, which pins single-root view, revision and evidence IDs to the pre-Phase-3 baseline, also with a submodule |
| CLI errors are actionable and stable enough for documentation | Every root and workspace-file message is listed in [Discovery](discovery.md#safe-inventory) and asserted in `apps/cli/tests/` and `scripts/tests/cli-smoke.test.mjs` |
| Required tests | Fixture tests for unreadable roots, nested repositories, symlink cycles and escapes, workspace-file traversal to a filesystem root, huge and binary manifests, Unicode and Windows paths, cancellation and ignore precedence; the benchmark in [Discovery](discovery.md#safe-inventory); the browser smoke with two repositories |

### Goal

Resolve `cwd` and explicit roots, inventory repositories safely, and show explainable scan progress without interpreting application semantics yet.

### Work packages

- Implement CLI argument parsing for `cwd`, `--path`, repeated `--repo`, `--workspace`, `--no-open`, and diagnostic output.
- Canonicalize, deduplicate, and validate roots without changing process-wide `cwd`.
- Detect VCS and common workspace boundaries; represent nested repositories explicitly.
- Implement ignore rules, binary detection, file/depth/byte/time budgets, cancellation, hashing, and symlink-escape prevention.
- Persist scan metadata and emit structured progress/coverage diagnostics.
- Add a human-readable inventory preview and machine-readable JSON mode.

### Required tests

- Fixture tests for unreadable roots, nested repositories, cyclic symlinks, path traversal, huge files, Unicode paths, Windows paths, cancellation, and ignore precedence.
- End-to-end test proving fixture repositories are byte-identical after scanning.
- Performance benchmark over small, medium, and large synthetic trees.

### Exit gate

- Default scan performs no project execution, network access, or writes inside roots.
- Every skipped path has a reason category.
- Inventory results are deterministic for unchanged files and analyzer versions.
- CLI errors are actionable and stable enough for documentation.

---

## Phase 4 — Useful architecture discovery

Status: complete (2026-11-30, PRs #16, #20, #21, #22 and #23; [spec](superpowers/specs/2026-11-23-architecture-discovery-design.md)). PR 1 of 3 implements:
- the analyzer contract and isolated runner in `@archwise/application`;
- the built-in analyzers in `@archwise/analyzers`: `node-roles`, `node-workspace`, `docker-compose` and `prisma-schema`;
- the resolver into the view graph v2, with revision mapping, coverage gaps and ambiguity diagnostics;
- the Studio's System view;
- a golden graph and revision for the documented `system-fixture`.

PR 2a adds source analysis of TypeScript and JavaScript ([spec](superpowers/specs/2026-11-24-source-analysis-design.md)):
- the `ts-source` analyzer, with `typescript` as a runtime dependency (parser API only, [ADR 0007](decisions/0007-parser-dependencies.md));
- exclusions skipped unread and a separate source budget in discovery;
- import edges with line evidence, and routes, environment variable names and unresolved outbound calls listed in the inspector's Details;
- counted notes and grouped gap lines in Scan notes.

PR 2b adds the connections ([plan](superpowers/plans/2026-11-30-source-analysis-pr2b.md)):
- `calls` edges from outbound calls resolved by host, env name or route, with ambiguity reported, never guessed;
- queue topics (BullMQ, KafkaJS, amqplib) with `publishes` and `consumes` edges and a link to their broker;
- scheduled jobs (node-cron, NestJS `@Cron`, BullMQ repeat) contained by their service;
- edges keyed by kind, the topic piece, and the System view note "N connections live in libraries".

PR 3a adds deployments ([spec](superpowers/specs/2026-11-30-deployment-manifests-design.md), [plan](superpowers/plans/2026-11-30-deployment-manifests-pr3a.md)): the `dockerfile` and `kubernetes-manifest` analyzers, workloads attached to packages by image name or shown as their own services and infrastructure, CronJobs as jobs, and a Deployment section in Details.

PR 3b runs the [precision review](precision-review.md) on three open-source projects, vendored as trimmed copies at pinned commits: 47 of 47 observed items true, 7 of 7 inferred, one documented miss. The defects it found were fixed first: Compose `build.dockerfile` links, chained Express routes, and digests in image references. Its graphs are pinned by `apps/cli/tests/precision.test.ts`.

See [Discovery](discovery.md#architecture-analyzers).

Exit-gate evidence:

| Exit criterion | Evidence |
|---|---|
| A documented supported fixture produces a useful graph with source evidence for every visible item | `system-fixture` (`packages/test-fixtures/src/system-fixture.ts`): its golden graph and revision in `apps/cli/tests/golden/`; `apps/cli/tests/system-fixture.test.ts` asserts the expected components, connections and deployments and line evidence on every source edge; the browser smoke opens it in Chrome |
| Unsupported patterns appear as coverage gaps, not guessed facts | Gap tests per analyzer (Compose variants, Helm and Kustomize, invalid syntax, unmatched build contexts and Dockerfiles, budgets); computed URLs, topics and schedules counted, never drawn; every gap in the precision review checked as correct |
| One analyzer failure does not discard other valid evidence | `packages/application/tests/run-analyzers.test.ts` (throwing, invalid output, past the deadline, partial status) and `a failing analyzer keeps packages` in `system-fixture.test.ts` |
| Analyzer interfaces can be implemented outside the core package | `packages/test-fixtures/src/demo-analyzer.ts` imports only `@archwise/application`'s public contract; the dependency-cruiser boundary rules check it |
| Required tests | One synthetic fixture per analyzer behaviour and threat case (alias bombs, duplicate keys, deny-listed files, huge single-line files, binary files, secrets in Compose, manifests and Dockerfiles); golden snapshots; contract tests for timeouts, invalid syntax, partial results and version changes; the [precision review](precision-review.md) |

### Goal

Turn supported Node.js/TypeScript and infrastructure files into an evidence-backed architecture graph.

### Work packages

- Define the analyzer SDK: capability declaration, inputs, evidence emission, budgets, cancellation, version, and diagnostics.
- Parse package manifests and pnpm/npm/yarn/Turborepo/Nx workspace relationships without evaluating scripts.
- Parse TypeScript/JavaScript imports/exports and selected framework conventions through safe syntax parsers.
- Add initial HTTP endpoint/client, database-client, queue/topic, scheduled-job, and environment-variable-name detectors.
- Parse Docker Compose and selected deployment manifests as data, never templates or commands.
- Resolve normalized facts into repositories, services, modules, APIs, stores, queues, jobs, deployment units, and typed edges.
- Preserve ambiguous and unresolved candidates rather than forcing a relationship.

### Required tests

- One synthetic fixture per analyzer behavior and threat case.
- Golden graph snapshots with normalized paths and stable ordering.
- Analyzer contract tests for timeouts, invalid syntax, partial results, and version changes.
- Precision review against representative open-source fixtures checked into or generated by the test package under compatible licenses.

### Exit gate

- A documented supported fixture produces a useful graph with source evidence for every visible item.
- Unsupported patterns appear as coverage gaps, not guessed facts.
- One analyzer failure does not discard other valid evidence.
- Analyzer interfaces can be implemented outside the core package without importing app internals.

---

## Phase 5 — Local API and browser inspection

Status: complete (2026-11-30, PRs #24, #25 and #26; [spec](superpowers/specs/2026-11-30-local-api-live-studio-design.md), [plan](superpowers/plans/2026-11-30-phase5.md)).
- **PR 5a.** The loopback server moved into `@archwise/server`, behind a contract, with no change in behaviour. This pays the server part of the ADR 0005 debt.
- **PR 5b (done).** Live scans:
  - `--serve` opens the Studio before scanning;
  - `/api/v1/status` and `/api/v1/events` stream progress, the packages graph and the complete graph;
  - the Studio shows the progress, a preliminary banner and a lost-connection notice.
- **PR 5c (done).** Large graphs:
  - libraries fold by folder, with merged relations;
  - only visible elements are rendered;
  - layouts are cached;
  - a measured budget.

  Accessibility checks in the browser smoke:
  - accessible names;
  - a skip link and the keyboard path;
  - visible focus;
  - line styles by confidence in both themes.

Exit-gate evidence:

| Exit criterion | Evidence |
|---|---|
| Browser has no arbitrary filesystem capability | Excerpts are read only by opaque id through an `ExcerptSource`. `@archwise/server` cannot import file readers (`server-inward-only` rule). Asset paths reject traversal, encoded dots and dotfiles (`static assets never leave the built bundle` in `apps/server/tests/local-server.test.ts`). Scan failures reach the browser as a generic message |
| A useful partial graph appears while discovery continues | `runLiveScan` tests (`apps/cli/tests/serve.test.ts`), the end-to-end event-stream test in `scripts/tests/session-store-integration.test.mjs`, and the browser smoke checking the completed live scan |
| The server is unreachable without the session capability and rejects untrusted origins | `apps/server/tests/local-server.test.ts` and `events.test.ts`: bootstrap, 401, 403 for a foreign origin, host and fetch-site checks, the stream cap |
| Large-fixture interaction stays within the documented performance budget | The browser smoke's 1,500-library workspace against the budget in [Architecture](architecture.md) |
| Required tests: accessibility | Browser smoke:
- accessible names of every visible control and canvas node, ignoring `aria-hidden` glyphs (a removed name was shown to fail the smoke during review);
- the skip link and keyboard path;
- a visible focus outline;
- drawers that take and return focus;
- reduced motion;
- line styles in both themes.

Token tests check contrast |

### Goal

Open the discovered architecture automatically in a safe, accessible local browser workspace.

### Work packages

- Implement loopback server startup, random port selection, capability-scoped session URL, origin/host validation, request limits, CSP, and graceful shutdown.
- Expose versioned workspace, scan, revision, graph, evidence, diagnostic, and progress endpoints.
- Stream progress and graph patches using Server-Sent Events with reconnect semantics.
- Build the Svelte application shell, router, error boundaries, keyboard navigation, theme tokens, and local-only status indicators.
- Render Svelte Flow system/repository/service/module and data-flow views with stable automatic layout.
- Add search, filters, breadcrumbs, confidence/origin legend, revision selector, evidence inspector, diagnostics panel, and coverage summary.
- Add aggregation, progressive expansion, viewport rendering, and layout caching for large graphs.

### Required tests

- API contract tests and browser tests for startup, reconnect, expired capability, malicious labels, XSS payloads, and error recovery.
- Accessibility tests for keyboard-only navigation, focus order, labels, contrast, and reduced motion.
- Visual regression tests for origin/confidence states and partial scans.
- End-to-end test: CLI scans fixture, opens a scoped URL, graph appears, evidence navigates to a normalized source reference.

### Exit gate

- Browser has no arbitrary filesystem capability.
- A useful partial graph appears while discovery continues.
- The server is unreachable without the session capability and rejects untrusted origins.
- Large-fixture interaction stays within the documented performance budget.

---

## Phase 6 — Incremental rescans and multi-repository resolution

Status: complete (2026-11-30, PRs #27, #28 and #29; [spec](superpowers/specs/2026-11-30-incremental-multi-repo-design.md), [plan](superpowers/plans/2026-11-30-phase6.md)).
- **PR 6a.** The analyzer cache (store schema 3), with child revisions that record which analyses reran and what changed. The Studio tags changed components.
- **PR 6b.** `--watch`:
  - debounced rescans that never overlap;
  - lost-event and branch-switch recovery through consistency scans;
  - pause, resume and clean rescans in the Studio;
  - branches read from `.git/HEAD`.
- **PR 6c.** Relations across repositories:
  - calls with a declared host or env name resolve across roots;
  - the "Across repositories" panel gives each relation's status and reasons, plus ambiguous and unresolved references and shared topic names;
  - user attestations live apart from the graph (store schema 4), with Confirm, Reject and orphan listing;
  - `--print-workspace`.

Exit-gate evidence:

| Exit criterion | Evidence |
|---|---|
| A one-file change reruns only affected analyzers and produces a traceable child revision | `apps/cli/tests/incremental.test.ts`: a real scan with the store; editing one `.ts` file reruns only `repo-root:ts-source`; the new revision's parent is the first one and `changes` names the changed component; an unchanged rescan reuses the revision |
| Watch overflow and branch switches recover through a consistency scan | `apps/cli/tests/rescan-scheduler.test.ts` (an overflow or a HEAD event rescans at once), `apps/cli/tests/watch-mode.test.ts` (a watcher error restarts and rescans, a second one stops watching with rescans left; a branch switch stays stale until its own rescan), `packages/discovery/tests/watch.test.ts`, and the browser smoke's live edit, pause and resume. Every rescan walks the roots in full with content-keyed reuse |
| Multi-repo relations expose why they are confirmed, inferred, ambiguous, or unresolved | `apps/cli/tests/cross-repository.test.ts` (each status with its reasons, ambiguous candidates, unresolved calls, shared topics, caps), the attestation tests in `packages/application/tests/session-service.test.ts`, the store contract and `apps/cli/tests/session-api.test.ts`, and the panel test `apps/web/src/CrossRepositoryPanel.test.ts` |
| Cache invalidation tests cover analyzer and schema upgrades | `apps/cli/tests/incremental.test.ts` (a bumped analyzer version reruns only that analyzer; a bumped cache format reruns everything) and `packages/application/tests/analysis-cache.test.ts` (version, format, descriptor, packages, repository label) |

### Goal

Keep graphs current and resolve relationships across repositories without losing provenance.

### Work packages

- Add file watching with debounce, overflow recovery, pause/resume, and clean rescan.
- Cache analyzer output by content hash, analyzer version, and relevant configuration.
- Build atomic child revisions and publish patches only after invariant validation.
- Resolve declared package coordinates, service names, images and topics across roots. Schemas and Terraform outputs need analyzers that do not exist yet; they move to a post-1.0 analyzer pack (spec 2026-11-30 §11).
- Add user confirmations/rejections as separate attestations.
- Detect Git branch changes and stale evidence.
- Add a reviewed, exportable `archwise.workspace.json` format without creating it automatically.

### Exit gate

- A one-file change reruns only affected analyzers and produces a traceable child revision.
- Watch overflow and branch switches recover through a consistency scan.
- Multi-repo relations expose why they are confirmed, inferred, ambiguous, or unresolved.
- Cache invalidation tests cover analyzer and schema upgrades.

---

## Phase 7 — Sandbox, comparison, and portability

Status: complete (2026-12-01, PRs #30, #31, #33 and #34; [spec](superpowers/specs/2026-11-30-sandbox-operations-design.md), [plan](superpowers/plans/2026-11-30-phase7.md)).
- **PR 7a.** The `@archwise/domain` operation log: validated operations, replay, diff and materialize. Undo, redo, checkpoints, discard and duplicate.
- **PR 7b.** Proposal states:
  - discovered elements can be marked removed or renamed in the Sandbox;
  - notes;
  - a legend.
- **PR 7c.** The structural comparison (cycles, single points of failure, relations between repositories, a narrative) and the revision timeline.
- **PR 7d.** Rebase with explicit conflict resolution, checksummed exports with status and base, and the canvas band.

Exit-gate evidence:

| Exit criterion | Evidence |
|---|---|
| Hashes prove a base revision cannot change through sandbox operations | `packages/domain/tests/sandbox-log.test.ts`: a frozen base keeps its sha256 through 1,000 random operations and a materialization |
| Screenshots and exports always retain sandbox status and base revision | Exports carry `status: "proposal"`, `baseRevisionId` and a checksum (`sandbox-history.test.ts`). In Sandbox the canvas band "Sandbox proposal · based on revision …" is part of the canvas, and the browser smoke checks it and its change after a rebase |
| Every conflict requires an explicit resolution | `packages/domain/tests/sandbox-rebase.test.ts`: `resolveRebase` refuses while any conflict lacks a choice. The Studio's **Finish rebase** stays disabled until each conflict has one |
| Round-trip export/import is deterministic and contains no secret values or absolute machine paths | `sandbox-history.test.ts`: export, import and export give the same bytes; a changed file fails its checksum; an export with a home path or a credential is refused. Labels and notes are checked against secret patterns when they enter the log |

### Goal

Allow safe architectural experimentation while making proposed changes impossible to confuse with discovered reality.

### Work packages

- Implement validated operation-log commands for nodes, edges, attributes, and annotations. Proposed grouping moves to after 1.0 (spec 2026-11-30 sandbox §2).
- Materialize derived graphs without mutating their base revision.
- Add undo/redo, named checkpoints, autosave, discard, and duplicate sandbox.
- Render discovered, inferred, confirmed, proposed, changed, and removed states distinctly and accessibly.
- Implement structural comparison, boundary/cycle/single-point-of-failure metrics, and narrative change summaries from deterministic rules.
- Add a revision timeline to the Studio whose labels come from real revision diffs and are never hand-written (Studio redesign spec §5.12).
- Detect stale bases and implement explicit rebase mapping/conflict resolution.
- Export/import snapshots and sandboxes with checksums, size limits, schema migrations, and source-free portability.

### Exit gate

- Hashes prove a base revision cannot change through sandbox operations.
- Screenshots and exports always retain sandbox status and base revision.
- Every conflict requires an explicit resolution.
- Round-trip export/import is deterministic and contains no secret values or absolute machine paths.

---

## Phase 8 — Deterministic simulator

Status: complete (2026-12-01, PRs #35 and #36; [spec](superpowers/specs/2026-12-01-deterministic-simulator-design.md)).
- **PR 8a.** `@archwise/simulator`:
  - validated scenarios, with provenance;
  - the seeded engine (throughput, latency percentiles, availability, retries, queues and cost), with its envelope;
  - the templates;
  - property tests.
- **PR 8b.** The Studio's scenario model:
  - templates, the seed and retries;
  - inputs with provenance;
  - results labelled by basis;
  - the template comparison;
  - warnings, sensitivity, formulas and export;
  - documented limits.

Exit-gate evidence:

| Exit criterion | Evidence |
|---|---|
| Same inputs, version, and seed produce identical results | `packages/simulator/tests/engine.test.ts` (determinism: an identical envelope; component order irrelevant; the seed changes only percentiles) |
| Property tests enforce monotonic and conservation expectations | The same file: 150 generated scenarios per property (conservation, exit bound, latency, capacity, replicas, retries), plus a 3,000-scenario fuzz during review with no violation |
| The UI distinguishes unknown, assumed, estimated, and measured values | The scenario model's provenance selects, "unknown" for empty values, and a basis label on every result. Tests: `scenario-adapter.test.ts`, `ScenarioWorkbench.test.ts`, and the browser smoke ("estimated from defaults") |
| Documentation states limitations and never represents estimates as production guarantees | `docs/simulation.md` (Limits), `docs/simulator.md`, the package README, and the dashboard footer "Estimates for comparing designs: not measurements, forecasts or guarantees" |

### Goal

Provide transparent, reproducible reasoning about traffic, latency, saturation, resilience, queues, and relative cost.

### Work packages

- Define validated scenario inputs, distributions, units, seeds, topology, failure assumptions, and result envelopes.
- Implement critical-path latency, utilization/saturation, bottleneck throughput, topology availability, retry amplification, queue backlog, recovery, and user-supplied relative-cost models.
- Include model version, formulas, assumptions, missing inputs, uncertainty, warnings, and sensitivity drivers in every result.
- Add baseline, 10× growth, dependency latency, service failure, datastore degradation, regional outage, and retry-storm templates.
- Build scenario editor, results dashboard, graph overlays, comparison, and export.

### Exit gate

- Same inputs, version, and seed produce identical results.
- Property tests enforce monotonic and conservation expectations.
- The UI distinguishes unknown, assumed, estimated, and measured values.
- Documentation states limitations and never represents estimates as production guarantees.

---

## Phase 9 — Offline interviewer and optional AI

Status: complete (2026-12-01, PRs #37–#39; [spec](superpowers/specs/2026-12-01-interviewer-and-ai-design.md)).
- **PR 9a.** The offline interviewer: `@archwise/interviewer` and the Sandbox's **Interview practice**.
- **PR 9b.** The contracts, the consent-gated server routes and the AI assistant.
- **PR 9c.** The adapters, configuration from the environment, `--no-ai`, and the synthetic evaluation suite.

The OS credential store is deferred: Phase 9 reads provider credentials only from the process environment.

Exit-gate evidence:

| Exit criterion | Evidence |
|---|---|
| Full interview workflow succeeds with networking denied | The browser smoke refuses every request (HTTP and WebSocket) that leaves the machine, and completes an interview through its review. Interviewer tests: `packages/interviewer/tests/`. |
| Provider failures preserve the session and fall back to offline tools | `apps/server/tests/ai-routes.test.ts`: rate-limited, unreachable, timeout (even from an adapter that ignores its signal), non-text output, and disable mid-stream, each ending with a fixed message. `AiPanel.test.ts`: a failure applies nothing. The adapter tests map each HTTP failure to its kind. The interviewer needs no provider. |
| Remote transmission cannot occur before provider configuration and per-boundary consent | `ai-routes.test.ts`: no provider, no or partial consent, another provider's consent, a stale or unknown preview, disabled, `--no-ai`, and a credential in the message. The fake provider records zero requests in each case. `apps/cli/tests/ai-config.test.ts`: AI is off unless configured. |
| AI output never mutates canonical or sandbox graphs without explicit user acceptance | `AiPanel.test.ts`: proposals wait for Accept, one operation per Accept. `apps/server/tests/ai-evaluation.test.ts`: injection, proposal validity and leakage. The discovered graph is never written by any AI path. |

### Goal

Help users practice and review system design without making AI or network access part of the core dependency chain.

### Work packages

- Implement deterministic question packs, hint progression, rubric, session state, scoring evidence, and review summary.
- Add interviewer, coach, and reviewer flows that ask one focused question at a time.
- Define provider-neutral chat, structured-output, streaming, token-estimation, cancellation, and error contracts.
- Implement one local OpenAI-compatible adapter and one optional remote adapter in separate packages.
- Store credentials in OS facilities or process environment; never browser storage or snapshots.
- Build context selection and preview, data-category disclosure, redaction, explicit code-excerpt consent, budgets, and provider disable controls.
- Treat repository/model text as untrusted; validate typed proposals and prevent tools from filesystem, command, graph-write, or arbitrary-network access.
- Add synthetic evaluation fixtures for relevance, citation, hint progression, proposal validity, injection resistance, and leakage prevention.

### Exit gate

- Full interview workflow succeeds with networking denied.
- Provider failures preserve the session and fall back to offline tools.
- Remote transmission cannot occur before provider configuration and per-boundary consent.
- AI output never mutates canonical or sandbox graphs without explicit user acceptance.

---

## Phase 10 — Product hardening

Status: in progress ([spec](superpowers/specs/2026-12-01-product-hardening-design.md)). PR 10a delivered:
- the [threat-model review](threat-model.md), with no open critical or high finding;
- the seeded fuzz harness (`@archwise/fuzz`);
- fuzzing of every analyzer, the schemas, the operation log, Sandbox imports, the small parsers and the local API's write routes;
- the fixes the fuzzing found.

Status: complete for its automated gates (2026-12-01, PRs #40–#42). The owner actions listed below are open.

PR 10b delivered:
- [performance budgets](performance.md) checked in CI (beyond 2× fails);
- a 503 with an actionable message when the store cannot write, which keeps the last good save;
- the reliability table.

PR 10c delivered:
- the [accessibility review](accessibility.md): axe-core in the browser smoke on six Studio surfaces (the System view in both themes), failing on any violation; none remain. It also brought three fixes: label in name, 24 px summaries, and Shift+Arrow component moves;
- [platforms](platforms.md);
- the [compatibility freeze](compatibility.md), with its deprecation policy;
- [operations](operations.md): data location, backup, recovery, upgrade and downgrade limits, uninstall;
- the [onboarding-rehearsal checklist](development/onboarding-rehearsal.md).

Exit-gate evidence:

| Exit criterion | Evidence |
|---|---|
| No open critical/high security findings; accepted lower risks have owners and rationale | [Threat-model review](threat-model.md): F-1 to F-10. None is critical or high; two are scheduled for Phase 11 (signing, the licence gate). |
| Performance and reliability suites pass on release fixtures | `scripts/bench-budgets.mjs --ci` on every CI run, on all three systems; [reliability table](performance.md#reliability) |
| Accessibility review has no blocking defects | axe in the browser smoke, failing on any violation, on six surfaces; and the manual WCAG 2.2 AA table in [Accessibility](accessibility.md) |
| Upgrade, downgrade limits, backup, recovery, uninstall, and data-location behavior are documented | [Operations](operations.md), [Compatibility](compatibility.md) |

**Owner actions (open):**
- screen-reader passes with VoiceOver and NVDA, and magnification;
- Firefox and Safari passes;
- Linux and Windows desktop launch;
- macOS protected-folder access on a fresh account;
- AI behind a corporate proxy;
- the clean-machine onboarding rehearsal.

### Goal

Turn the complete feature set into a dependable release candidate across platforms and realistic project sizes.

### Work packages

- Perform threat-model review and targeted security testing of parsers, local API, imports, exports, prompts, credentials, and update path.
- Add fuzzing for parsers, schemas, operation logs, imports, and API payloads.
- Profile startup, scanning, storage, layout, rendering, watching, and memory; publish budgets and regression thresholds.
- Test crash recovery, disk-full, locked database, interrupted migration, port collision, stale process, and corrupt cache behavior.
- Complete WCAG 2.2 AA review and supported browser/assistive-technology matrix.
- Validate Windows path/process behavior, macOS permissions, Linux desktop/browser launch, proxies, and offline installation.
- Run external contributor onboarding rehearsal from a clean machine and improve documentation based on observed friction.
- Freeze public schemas/APIs for the release candidate and document deprecations.

### Exit gate

- No open critical/high security findings; accepted lower risks have owners and rationale.
- Performance and reliability suites pass on release fixtures.
- Accessibility review has no blocking defects.
- Upgrade, downgrade limits, backup, recovery, uninstall, and data-location behavior are documented.

---

## Phase 11 — Packaging, community launch, and 1.0

Status: everything the repository can do is done (2026-12-01, PRs #43–#44; [spec](superpowers/specs/2026-12-01-packaging-and-1-0-design.md)). **1.0.0 waits on the owner's actions below.**

PR 11a delivered:
- the `archwise` npm package: the bundled CLI, the Studio and its third-party notices;
- the clean-install release smoke on all three systems in CI, with the licence gates;
- the signed release workflow: SBOM, Sigstore provenance, npm trusted publishing, and a GitHub Release published only after the smoke passes on the exact tarball;
- [Releasing](releasing.md).

PR 11b delivered:
- the [user guide](user-guide.md), [troubleshooting](troubleshooting.md) and [migrating to 1.0](migrating-to-1.0.md);
- [writing an analyzer](analyzer-authoring.md) and the [contributor quick start](development/quick-start.md);
- [governance](../GOVERNANCE.md): triage, release cadence, support windows, maintainer rotation and channels;
- [after 1.0](roadmap-after-1.0.md), labelled as ideas, not commitments;
- the README brought up to date.

The supported-runtime matrix is in [platforms](platforms.md).

**Definition of finalization: evidence (2026-12-01).**

| Criterion | Evidence |
|---|---|
| Install and run on supported Linux, macOS and Windows | CI matrix (three systems, Node 24 and 26) with the release smoke: install from the tarball, scan, serve, save, uninstall |
| `cwd` or a multi-repository workspace gives an evidence-backed graph | Discovery and analyzer tests, the precision review (Phase 4), the two-repository browser smoke |
| The graph opens in the local Svelte Flow workspace | Browser smoke; the release smoke serves the Studio from the package |
| Never executes analyzed code; never modifies analyzed repositories | The analyzer boundary rule (no Node built-ins), the session integration test that snapshots the analyzed tree, the threat model |
| Revisions, Sandbox operations, comparisons, simulations and exports work offline | The browser smoke denies every off-machine request during the interview, and checks there are no remote requests overall |
| Offline interview packs; AI only with configuration and consent | Phase 9 exit gate: the interviewer tests, the AI route tests (no request without consent), the evaluation suite |
| Security, compatibility, accessibility, performance, packaging, contribution and release gates pass | Phase 10 exit gate; the release smoke and licence gates (11a). Owner actions are listed below. |
| A documented compatibility policy | [Compatibility](compatibility.md) |
| Contributors can understand, test, extend and release from the docs | The quick start, testing, writing an analyzer, releasing, governance |
| OSI licence and community and security policies | `LICENSE` (Apache-2.0), `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md`, `SECURITY.md`, `GOVERNANCE.md` |

**Final gate.**

| Final gate | Status |
|---|---|
| Finalization criteria have fresh verification evidence | The table above. CI and the browser smoke run on every pull request and on `main`. |
| Release artifacts resolve to the tagged source and pass checksum and signature validation | Built into `release.yml`, with the commands in [releasing](releasing.md). **Owner action:** the first release run. |
| The offline and provider-consent workflows are independently demonstrated | Automated: the browser smoke and the AI route and evaluation tests. **Owner action:** a demonstration with a real provider. |
| `main`, the tag, packages, docs and changelog agree | The tag and version check in `release.yml`, and the fixed Changesets group. **Owner action:** a `major` changeset and the version PR for 1.0.0. |
| A rollback or advisory process exists before the announcement | [Releasing](releasing.md) (rollback and advisories) and [governance](../GOVERNANCE.md) (security) |

**Owner actions before 1.0.0:**
1. **npm.** Publish a placeholder to reserve `archwise` (trusted publishing needs the package to exist). Configure the trusted publisher on release day: it expires unless it is used within 2 days.
2. **GitHub.** *Done on 2026-12-02:* the `release` environment, with the owner as reviewer and `v*` tags only; private vulnerability reporting on. Optionally, enable Discussions.
3. **Phase 10.** The assistive-technology and browser passes, desktop launch on Linux and Windows, macOS folder permissions, the proxy check and the onboarding rehearsal.
4. **A live AI demonstration** with a real provider.
5. **Release.** The version PR (every package at 1.0.0, changelogs written) is ready to merge on release day. Then configure the trusted publisher, tag `v1.0.0`, approve, and verify the download.
6. **The announcement.**

### Goal

Publish a verifiable, maintainable open-source release and establish the operating rhythm after launch.

### Work packages

- Produce platform-appropriate CLI/application packages from reproducible CI builds.
- Publish checksums, signatures, SBOMs, artifact provenance, changelog, migration notes, and supported-runtime matrix.
- Use trusted publishing/OIDC; no long-lived release secrets.
- Run clean-machine install/start/scan/sandbox/simulate/interview/export/uninstall smoke tests on all supported platforms.
- Publish user guide, analyzer authoring guide, architecture guide, troubleshooting, privacy model, security reporting, and contributor quick start.
- Create tagged `1.0.0`, GitHub Release, package-registry artifacts, announcement, and clearly labeled post-1.0 roadmap.
- Establish triage, release cadence, support windows, deprecation policy, maintainer rotation, and community communication channels.

### Final gate

- All finalization criteria at the top of this document have fresh verification evidence.
- Release artifacts resolve to the tagged source and pass checksum/signature validation.
- The offline workflow and provider-consent workflow are independently demonstrated.
- `main`, the tag, published packages, documentation, and changelog agree on version and behavior.
- A rollback or advisory process exists before publishing the release announcement.

---

## Cross-cutting workstreams

These run in every phase rather than being deferred to hardening:

### Security and privacy

Update the threat model with every new trust boundary. Add a regression test with every security fix. Keep source transmission, telemetry, and analyzed-repository writes deny-by-default.

### Documentation and developer experience

Every user-visible command, contract, error class, and configuration option ships with documentation. Each new package has a concise README explaining responsibility, public API, dependencies, and tests.

### Compatibility

Portable formats and public contracts use explicit versions. Maintain old-version fixtures and migrations. Deprecations require warnings, replacements, and removal timing.

### Observability without surveillance

Use structured local diagnostics with redaction and user-controlled export. Local telemetry remains off by default. Hosted metrics, if introduced after core completion, are separate and opt-in.

### Community health

Label approachable issues, document expected scope, acknowledge contributors, and keep review feedback instructional. Automate consistency checks while keeping project conventions understandable without specialized tooling.

## Phase planning template

Before implementation begins on each phase, create `docs/superpowers/plans/YYYY-MM-DD-<phase>.md` containing:

1. exact files created or modified and their single responsibilities;
2. public types and interfaces with complete definitions;
3. test-first steps with expected failing and passing commands;
4. fixtures and threat cases;
5. migrations and compatibility behavior;
6. documentation changes;
7. small commit boundaries;
8. a requirement-to-task coverage checklist;
9. rollback and recovery behavior where state can change;
10. final verification commands and expected evidence.

Do not begin a phase merely because the prior phase has code merged. Begin only after its exit gate is verified and the next plan is reviewed against the current repository state.

## Progress reporting

Maintain a GitHub milestone per phase and issues per work package. The roadmap records outcome and ordering; issues record current status. A phase is marked complete only when its exit gate links to CI runs, tests, benchmarks, security evidence, documentation, and the release or commit that delivered it.
