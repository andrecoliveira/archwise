# Product hardening (Phase 10)

**Status:** accepted for implementation (2026-12-01)
**Roadmap:** Phase 10, the release-candidate marker.
**Builds on:** `docs/security.md`, the Phase 5 large-graph budget, and the Phase 7–9 formats and routes.

## 1. Intent

Turn the complete feature set into a dependable release candidate. Find what breaks under hostile, corrupt or large input. State budgets the CI enforces. Make failures recoverable. Review accessibility. Freeze the public formats. Document everything a user needs to install, upgrade, back up, recover and remove Archwise.

Some exit-gate work needs the owner's hands and machines:
- assistive-technology passes;
- a clean-machine onboarding rehearsal;
- Linux desktop launch.

The PRs ship the checklists and record each such item as **owner action** in the roadmap. None of it is described as done.

## 2. PRs

### PR 10a: threat-model review and fuzzing

- **Threat-model review** (`docs/threat-model.md`). It covers each trust boundary:
  - analyzed files;
  - the workspace file;
  - the local API;
  - Sandbox imports and exports;
  - the store;
  - AI prompts and provider output;
  - credentials;
  - the update and install path.

  For each, it lists the threat, the mitigation, the test that proves the mitigation, and the residual risk. Every finding gets a severity, an owner and a status. No critical or high finding may stay open, and accepted lower risks carry a rationale.
- **A seeded fuzz harness**, `@archwise/fuzz` (its own package, to avoid a cycle with the test fixtures), with no dependencies:
  - a mulberry32 PRNG;
  - text mutators: flips, truncation, splices, deep nesting, long lines, Unicode and control characters, YAML and JSON hazards;
  - a JSON generator.

  `ARCHWISE_FUZZ_RUNS` scales the runs; the CI default is 150 per target. A failure prints its seed so it can be replayed.
- **Fuzz targets.** Each one must never throw an unexpected error, must keep its declared shape, and must finish within a time bound.

  | Target | What it must do |
  |---|---|
  | Every built-in analyzer, on mutated real seeds | Facts pass `isFact`, gaps pass `isCoverageGap`; at most 2 s per input |
  | Graph and snapshot schemas | Random JSON is rejected, never crashed on |
  | The Sandbox operation log | Random operations either apply or are refused; replay matches the stepwise state, and the limits hold |
  | Sandbox import (`parseSandboxText` and `verifySandboxText`) | Mutated exports either import or are refused with a message, never another error |
  | Local API payloads | Random bodies on every POST route never return 5xx |

- **Fixes** for everything the fuzzing finds, each with a regression test that names its seed.

### PR 10b: reliability and performance budgets

- **Budgets** (`docs/performance.md`), checked by `scripts/bench-*.mjs` against stored thresholds. CI fails beyond 2× the threshold, which allows for shared-runner noise. The budgets cover:
  - startup to the first served graph;
  - inventory and analysis on the release fixtures;
  - store open and save;
  - System-view layout at 1,500 nodes;
  - diff;
  - one simulator run;
  - memory high-water during a scan.
- **Failure tests.** Each scenario must preserve data and give an actionable message:
  - a locked database;
  - disk full (`ENOSPC`, injected);
  - an interrupted schema migration (atomic, so the previous version stays readable);
  - a port collision;
  - a stale process holding the store;
  - a corrupt analysis cache, which is dropped and rebuilt;
  - a crash mid-autosave, which keeps the last good save.

### PR 10c: accessibility, platforms, freeze and operations docs

- **WCAG 2.2 AA review** (`docs/accessibility.md`).
  - An automated check runs in the browser smoke on each Studio surface, using `axe-core` vendored at a pinned version as a dev-only script asset. It has no runtime dependency, and the smoke fails on any serious or critical violation.
  - A manual checklist covers keyboard, focus, target size, reflow, contrast in both themes, reduced motion and status messages.
  - A supported browser and assistive-technology matrix lists screen-reader passes as owner actions.
- **Platforms** (`docs/platforms.md`):
  - Windows paths and process behaviour, as CI already covers;
  - macOS permissions;
  - Linux desktop and browser launch;
  - proxies, which matter only for optional AI;
  - offline installation.
- **Freeze** (`docs/compatibility.md`). It lists every public format and API with its version and what readers accept:
  - CLI flags and exit codes;
  - `/api/v1` routes;
  - the graph JSON;
  - Sandbox exports v1 and v2;
  - simulation exports;
  - the interview state;
  - the workspace file;
  - the store schema.

  It also states the deprecation policy.
- **Operations** (`docs/operations.md`):
  - data locations per OS;
  - backup and restore of the store;
  - recovery from each failure in 10b;
  - upgrade and downgrade limits, including the newest store schema a version can read;
  - uninstall.
- **Onboarding rehearsal checklist** (`docs/development/onboarding-rehearsal.md`). The rehearsal itself is an owner action.

## 3. Exit-gate mapping

| Criterion | Evidence |
|---|---|
| No open critical/high security findings; accepted lower risks have owners and rationale | `docs/threat-model.md` findings table (10a) |
| Performance and reliability suites pass on release fixtures | `scripts/bench-*.mjs` thresholds in CI and the failure tests (10b) |
| Accessibility review has no blocking defects | The axe check in the smoke and the manual checklist (10c). Screen-reader passes are owner actions. |
| Upgrade, downgrade limits, backup, recovery, uninstall and data location are documented | `docs/operations.md`, `docs/compatibility.md` (10c) |

## 4. Calls made by Claude (owner may overturn)

- **No new fuzzing dependency.** A seeded harness in the test fixtures is enough: shrinking is traded for zero supply-chain cost.
- **Benchmarks fail only beyond 2× their threshold** in CI, so shared runners do not flake. The local `bench:*` output shows the 1× budget.
- **`axe-core` is vendored, pinned and dev-only** for the smoke; it is never shipped to users.
- **Items needing the owner's machines or assistive technology are tracked as owner actions,** never marked done.
- **The benchmark workspace is synthetic (decided in 10b),** not the precision-review fixtures. It is release-sized (300 packages with sources, Compose, Dockerfiles and Prisma) and reproducible without vendored trees.
- **axe-core is installed beside Playwright in the smoke workflow (decided in 10c), not vendored into the repository.** It is the same pinned, temporary install pattern as Playwright. CI fails when it is missing.
- **Shift+Arrow moves a proposed component 20 px (10c).** This is the WCAG 2.5.7 alternative to dragging. Plain arrows still pan.
- **A store failure is a SQLite error (`ERR_SQLITE_ERROR`), mapped to 503 `store-unavailable`.** Every other error stays a 500, so bugs are not disguised as a full disk.
