# Source Analysis PR 2a (Parser and Facts) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Read TypeScript and JavaScript source as syntax and turn what the files state into evidence with line numbers. That covers:
- import edges between workspace packages;
- routes, environment variable names and outbound HTTP calls, listed in the inspector.

Reading source must never truncate the inventory of manifests.

**Architecture:**
- **Contract.** The analyzer contract gains:
  - input exclusions;
  - three fact variants: `route`, `http-call` and `env-reference`;
  - optional `counts`.
- **Discovery.** Excluded files are skipped without being read. Extension-matched inputs get their own source budget.
- **The `ts-source` analyzer** parses each file with `ts.createSourceFile`, applies literal-only rules, and emits facts.
- **The resolver** merges import relations into the package edges, attaches routes, env names and calls as node fields, and turns counts into summary notes.
- **The Studio** shows the new fields under Details, and groups large gap lists in Scan notes.

**Tech Stack:**
- TypeScript, with `typescript` 5.9.3 promoted to a runtime dependency of `@archwise/analyzers` (parser API only, ADR 0007);
- `yaml`, Node `fs` in discovery only;
- Svelte 5 and Vitest;
- the Playwright smoke.

**Spec:** `docs/superpowers/specs/2026-11-24-source-analysis-design.md`. This plan covers §3, §4, §5.1–§5.3 (imports, routes, HTTP calls, env names), §7 (node fields and contract additions for these facts), §8, §9 (`source-import` only), §10 (Details sections) and §12 PR 2a. Call resolution, topics, jobs and the library note are PR 2b. The parent spec is `docs/superpowers/specs/2026-11-23-architecture-discovery-design.md`.

## Global Constraints

- **Parser use.** Only `ts.createSourceFile` is used: no program, no type checker, no config loading. `typescript` is pinned at exactly `5.9.3`.
- **Inputs.**
  - Extensions: `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`.
  - Excluded names: `*.d.ts`, `*.min.js`, `*.test.*`, `*.spec.*`.
  - Excluded directories: `__tests__`, `__mocks__`, `e2e`.
- **Source budget.** 5,000 files and 32 MiB for the whole workspace, applied to extension-matched inputs. The per-file limit stays 1 MiB. Name-matched inputs stay under the inventory budget.
- **`ts-source` descriptor:** `id: 'ts-source'`, `version: '1.0.0'`, `budget: { timeMs: 30000, maxFiles: 5000 }`.
- **Literal rules** (spec §5.2):
  - a string literal;
  - a template literal with no substitution;
  - for URLs only: a literal prefix up to the first `${`, or a first substitution of `process.env.NAME` or `import.meta.env.NAME`.
- **Path normalization.** `:id`, `[id]`, `{id}` and `${…}` become `:param`. A trailing slash is dropped. A NestJS path is the controller prefix joined with the method path.
- **Values.** Environment variable *values* are never read. Outbound call targets are shown masked with `maskSecretsInValue`.
- **Formats.** `archwise.graph` stays version 1. The view graph stays version 2, with optional node fields only.
- **No `{@html}`.** Literal colours live only in `apps/web/src/styles/tokens.css`.
- **Commits.** Signed off (`git commit -s`), ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Tooling.**
  - Use `npx --yes pnpm@10.34.9`.
  - Vitest commands end with `< /dev/null`.
  - Never run Prettier on `docs/`.
- **Branch.** `feat/source-analysis-pr2a`, cut from `main` after the spec branch merges.

## Review Focus

1. **A repository whose source exceeds the budget.** Every `package.json`, Compose and Prisma file is still inventoried, `truncated` stays `null`, and the extra source files become `budget` gaps. *(Task 2: `source budget never truncates the inventory`.)*
2. **JSX in a `.js` file, and a `.mjs` or `.cjs` file.** These parse without becoming `invalid-syntax`. A real syntax error becomes one `invalid-syntax` gap and no facts for that file. *(Task 3: `script kinds follow the extension and syntax errors are gaps`.)*
3. **A credential inside a literal URL**, such as `fetch('https://user:tok@hooks.example.com/x')`. It is masked in the stored `outboundCalls` and never appears in the graph JSON. *(Task 4: `outbound call targets are masked`.)*
4. **Self-imports and subpath imports.** A package importing itself draws no edge. `@shop/db/client` resolves to `@shop/db`. An import of a non-workspace package (`react`) draws nothing. *(Task 3: `imports resolve workspace packages only`, and Task 4: `import relations merge into the declared dependency edge`.)*
5. **Files outside any package and test files in large numbers.** They appear as one counted note each, never one line per file. *(Task 4: `counts become one note per kind`.)*

---

### Task 1: Contract additions

**Files:**
- Modify:
  - `packages/application/src/analyzer.ts`;
  - `packages/application/src/run-analyzers.ts`;
  - `packages/application/src/inventory.ts`.
- Test: `packages/application/tests/run-analyzers.test.ts`.

**Interfaces:**
- Produces:
  - **Exclusions.** `AnalyzerDescriptor.inputs.exclude?: { readonly names: readonly string[]; readonly directories: readonly string[] }`. Each name pattern may hold one `*`, as `matchesInputName` already allows, and `*.test.*` needs two. Use `matchesExcludeName(name, pattern)`, which accepts any number of `*`.
  - **Fact `route`:** `{ type: 'route'; package: string; method: 'GET'|'POST'|'PUT'|'PATCH'|'DELETE'|'HEAD'|'OPTIONS'|'ANY'; path: string; framework: string; evidence }`.
  - **Fact `http-call`:**
    ```ts
    { type: 'http-call'; package: string; method: string | null;
      target: { kind: 'relative' | 'absolute' | 'env'; host: string | null; env: string | null; path: string };
      text: string; evidence }
    ```
    `text` is the call target as written, with each `${…}` shown literally except an env name.
  - **Fact `env-reference`:** `{ type: 'env-reference'; package: string; name: string; evidence }`.
  - **Counts.** `AnalyzerOutput.counts?: readonly { code: 'skipped-outside-package' | 'dynamic-target'; package: string | null; count: number }[]`.
  - **Runner.** `AnalysisResult.counts: readonly { repositoryId; analyzerId; code; package; count }[]`. `EMPTY_ANALYSIS.counts` is `[]`.
  - **`analyzerInputs()`** also returns `exclude: { names: string[]; directories: string[] }`, the union of all analyzers' exclusions.
  - **In `inventory.ts`:**
    - `InventoryInputs.exclude?` with the same shape;
    - `InventoryBudgets.inputFiles` (default 5000) and `InventoryBudgets.inputBytes` (default 33_554_432);
    - `InventoryFile.problem` gains `'budget'`;
    - `SKIP_REASONS` gains `'excluded-input'`.

- [ ] **Step 1: Write the failing tests.**
  - `isFact accepts route, http-call and env-reference with exact keys`. Each shape above is accepted. Each is rejected with an extra key, a bad method or a non-string path. `http-call` is rejected with `target.kind: 'other'`.
  - `the runner passes counts through and rejects malformed counts`:
    - an analyzer returning `counts: [{ code: 'dynamic-target', package: 'apps/api/package.json', count: 4 }]` appears in `result.counts` with its `repositoryId` and `analyzerId`;
    - `count: -1` or an unknown code marks the analyzer failed, like any invalid output.
  - `a file with problem budget becomes a budget gap`.
  - `analyzerInputs unions exclusions`.
  - `matchesExcludeName handles several stars`: `a.test.ts` matches `*.test.*`, and `atest.ts` does not.
- [ ] **Step 2: Run the tests and see them fail.**
  Run: `npx --yes pnpm@10.34.9 build && npx --yes pnpm@10.34.9 exec vitest run packages/application < /dev/null`
  Expected: FAIL.
- [ ] **Step 3: Implement the shapes and validation.**
  - `matchesExcludeName` splits the pattern on `*` and matches the parts in order, in linear time, anchored at both ends.
  - Counts are validated as non-negative integers with a known code.
- [ ] **Step 4: Run the tests and see them pass, then run `npx --yes pnpm@10.34.9 exec vitest run packages apps/cli < /dev/null`.**
  Expected: PASS. Existing call sites compile once they add `counts: []` where an `AnalysisResult` is built by hand.
- [ ] **Step 5: Commit.** `feat(application): contract for exclusions, route/http-call/env-reference facts and counts`

### Task 2: Discovery exclusions and the source budget

**Files:**
- Modify:
  - `packages/discovery/src/walker.ts`;
  - `apps/cli/src/inventory-output.ts`, so the summary orders and names `excluded-input`.
- Test:
  - `packages/discovery/tests/walker.test.ts`;
  - `apps/cli/tests/inventory-output.test.ts`.

**Interfaces:**
- Consumes: Task 1's `InventoryInputs.exclude`, `InventoryBudgets.inputFiles` and `inputBytes`, `matchesExcludeName`, and `'excluded-input'`.
- Produces: walker behaviour only.

- [ ] **Step 1: Write the failing tests** (with real temporary trees, as the existing walker tests do).
  - `excluded inputs are skipped without reading`:
    - `src/a.test.ts`, `src/types.d.ts` and `src/__tests__/b.ts` are absent from `files`;
    - `skipped['excluded-input'].count === 3`;
    - `bytesRead` does not include their sizes;
    - `src/a.ts` is present.
  - `source budget never truncates the inventory`:
    - with `budgets: { inputFiles: 2 }` and three `.ts` files plus a `compose.yaml` and two manifests, every manifest and `compose.yaml` is read;
    - `truncated === null`;
    - the third `.ts` file in walk order is present with `problem: 'budget'` and `text: null`.
  - `source byte budget`: the same check with `inputBytes` smaller than the third file.
  - `name-matched inputs stay on the inventory budget`: `compose.yaml` is read even when `inputFiles: 0`.
  - The CLI summary lists "excluded-input" after the existing reasons, with the label "excluded from analysis".
- [ ] **Step 2: Run the tests and see them fail.**
  Run: `npx --yes pnpm@10.34.9 build && npx --yes pnpm@10.34.9 exec vitest run packages/discovery apps/cli/tests/inventory-output.test.ts < /dev/null`
  Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Exclusion is checked in `isInput` before `lstat` or read, and only for files that match by extension.
  - Counters `inputFilesRead` and `inputBytesRead` are workspace-wide.
  - A budgeted file is pushed with `problem: 'budget'` and never read.
- [ ] **Step 4: Run the tests and see them pass, then run the discovery, CLI and application suites.**
- [ ] **Step 5: Commit.** `feat(discovery): exclude analyzer-declared files unread and give source inputs their own budget`

### Task 3: The `ts-source` analyzer

**Files:**
- Create:
  - `packages/analyzers/src/ts-source/index.ts`, holding the analyzer and the orchestration;
  - `literals.ts`, for literal and URL-target rules and path normalization;
  - `ownership.ts`, for the nearest package;
  - `imports.ts`;
  - `routes.ts`;
  - `http-calls.ts`;
  - `env.ts`.
- Modify:
  - `packages/analyzers/src/index.ts`, adding the analyzer to `BUILTIN_ANALYZERS`;
  - `packages/analyzers/package.json`, adding `"typescript": "5.9.3"` to `dependencies`;
  - `.dependency-cruiser.mjs`, allowing `node_modules/typescript/` and `node_modules/[.]pnpm/typescript@` in `analyzers-inward-only`;
  - `docs/decisions/0007-parser-dependencies.md`, recording that `typescript` is a runtime dependency as of PR 2a.
- Test: `packages/analyzers/tests/ts-source.test.ts`. Use a `run(files, packages)` helper like the one in `docker-compose.test.ts`.

**Interfaces:**
- Consumes: Task 1's fact shapes, `counts` and `exclude`.
- Produces:
  - `tsSource: Analyzer`;
  - `normalizeRoutePath(path: string): string`;
  - `ownerOf(path: string, packages: readonly PackageFact[]): PackageFact | null`.

- [ ] **Step 1: Write the failing tests.**
  - **`script kinds follow the extension and syntax errors are gaps`:**
    - JSX in `a.js` and `b.jsx`, top-level await in `c.mjs`, and `require` in `d.cjs` all parse with no gap;
    - `e.ts` containing `const = ;` gives exactly one gap `{ path: 'apps/api/src/e.ts', reason: 'invalid-syntax' }` and no facts from that file.

    Syntax errors are detected through the source file's `parseDiagnostics`.
  - **`imports resolve workspace packages only`.** With packages `@shop/api` (`apps/api`) and `@shop/db` (`packages/db`):

    | Statement in `apps/api/src/x.ts` | Result |
    |---|---|
    | `import { a } from '@shop/db'` | one `relation` fact: `from: { package: 'apps/api/package.json' }`, `to: { package: 'packages/db/package.json' }`, `confidence: 'observed'`, `reason: 'source-import:@shop/db'`, evidence lines 1–1, `ruleId: 'source-import'` |
    | `export * from '@shop/db/client'` | `reason: 'source-import:@shop/db/client'`, target `@shop/db` |
    | `await import('@shop/db')` and `require('@shop/db')` | facts |
    | `import x from 'react'`, `import y from './local'`, `import z from '@shop/api'` (self) | no fact |
    | `import(name)` (dynamic) | no fact, and adds to the `dynamic-target` count |

  - **`routes from Express, Fastify, Koa, NestJS and Next.js`.** Each case gives exactly the route listed, with lines:

    | Input | Route |
    |---|---|
    | `app.get('/orders/:id', h)` | `GET /orders/:param`, framework `express` |
    | `router.route('/orders').post(h)` | `POST /orders` |
    | `fastify.route({ method: 'PUT', url: '/orders/{id}' })` | `PUT /orders/:param` |
    | `server.delete('/orders/:id/', h)` | `DELETE /orders/:param` |
    | `@Controller('orders')` class with `@Get(':id')` | `GET /orders/:param`, framework `nestjs` |
    | `apps/web/app/api/orders/[id]/route.ts` exporting `GET` and `POST` | `GET /api/orders/:param` and `POST /api/orders/:param`, framework `next` |
    | `apps/web/pages/api/health.ts` | `ANY /api/health` |
    | `app.get(path, h)` (non-literal) | no route, and one `dynamic-target` count |

    The framework name follows the package's role dependency. The receiver name does not matter.
  - **`HTTP calls with literal targets`:**

    | Call | `target` | `text` |
    |---|---|---|
    | `fetch('/orders')` | `{ kind: 'relative', host: null, env: null, path: '/orders' }`, `method: null` | `/orders` |
    | `axios.post('http://api:3000/orders/' + id)` | not literal: no fact, count `dynamic-target` | — |
    | `` axios.post(`http://api:3000/orders/${id}`) `` | `{ kind: 'absolute', host: 'api', env: null, path: '/orders/:param' }`, `method: 'POST'` | `` http://api:3000/orders/${…} `` |
    | `` fetch(`${process.env.NEXT_PUBLIC_API_URL}/orders`) `` | `{ kind: 'env', host: null, env: 'NEXT_PUBLIC_API_URL', path: '/orders' }` | `` ${NEXT_PUBLIC_API_URL}/orders `` |
    | `ky.get('https://hooks.example.com/x')` | `{ kind: 'absolute', host: 'hooks.example.com', … }` | — |
    | `axios({ url: '/a', method: 'delete' })` | `method: 'DELETE'` | — |

  - **`environment names only`.** `process.env.DATABASE_URL`, `process.env['API_KEY']`, `import.meta.env.VITE_X` and `const { PORT } = process.env` give `env-reference` facts with those names. The same name twice in one file gives two facts, one per line.
  - **`files outside any package are counted`.** `scripts/tool.ts` with no package above it gives `counts: [{ code: 'skipped-outside-package', package: null, count: 1 }]`.
  - **`every emitted fact passes isFact`**, over all the inputs above.
  - **`descriptor declares the source inputs and exclusions`.** It has the exact extension list, the exclusion names and the exclusion directories from Global Constraints.
- [ ] **Step 2: Run the tests and see them fail.**
  Run: `npx --yes pnpm@10.34.9 install && npx --yes pnpm@10.34.9 build && npx --yes pnpm@10.34.9 exec vitest run packages/analyzers/tests/ts-source.test.ts < /dev/null`
  Expected: FAIL, because the module is missing.
- [ ] **Step 3: Implement.**
  - **Parsing.** One `createSourceFile(path, text, ScriptTarget.Latest, true, kind)` per file, with `kind` from the extension: `.tsx`/`.jsx` → TSX/JSX, `.js`/`.mjs`/`.cjs` → JS, otherwise TS. A single `forEachChild` walk dispatches nodes to the detector modules.
  - **Lines.** They come from `getLineAndCharacterOfPosition(node.getStart())` and `node.end`.
  - **Cooperation.** Call `shouldStop(input)` between files. If it stops, return `status: 'partial'` with the facts so far.
  - **Order.** Sort facts by path, then line.
- [ ] **Step 4: Run the tests and see them pass.** Then run `npx --yes pnpm@10.34.9 exec vitest run packages < /dev/null` and `npx --yes pnpm@10.34.9 boundaries`.
  Expected: PASS, and "Architecture boundaries passed".
- [ ] **Step 5: Commit.** `feat(analyzers): ts-source reads imports, routes, HTTP calls and env names as syntax`

### Task 4: Resolver: import edges, node fields and notes

**Files:**
- Modify:
  - `packages/application/src/architecture.ts`;
  - `packages/application/src/reason-codes.ts`, adding `'source-import'`.
- Test:
  - `apps/cli/tests/system-fixture.test.ts`;
  - `apps/cli/tests/graph.test.ts`.

**Interfaces:**
- Consumes: Task 1's facts and `AnalysisResult.counts`, Task 3's facts, and the inventory's `skipped['excluded-input']`.
- Produces:
  - `ArchitectureNode.routes?: readonly { method: string; path: string; framework: string; evidence: ViewEvidence }[]`, sorted by path then method;
  - `ArchitectureNode.envNames?: readonly { name: string; evidence: ViewEvidence }[]`, sorted by name then path then line;
  - `ArchitectureNode.outboundCalls?: readonly { method: string | null; target: string; evidence: ViewEvidence }[]`, sorted by path then line. `target` is `maskSecretsInValue(fact.text)`. In 2a every call is listed; 2b removes the resolved ones.
  - **New diagnostics, exact copy:**
    - `"<N> files skipped by source analysis (tests, type declarations, minified)"`, from `skipped['excluded-input']`;
    - `"<N> source files outside any package"`;
    - `"<package label>: <N> computed targets in imports, routes or calls"`.

    With N = 1, the words "files" and "targets" become "file" and "target". Each note appears only when N > 0.

- [ ] **Step 1: Write the failing tests.**
  - **`import relations merge into the declared dependency edge`.** `@shop/api` declares `@shop/db` and imports it on line 3. There is still exactly one edge, `dependency:package:apps/api/package.json->package:packages/db/package.json`, with:
    - reasons `['dependency-declared', 'source-import:@shop/db']`;
    - evidence holding the manifest item and `{ path: 'apps/api/src/app.ts', kind: 'source-import', lines: { start: 3, end: 3 }, analyzer: 'ts-source' }`.
  - **`an undeclared import draws an observed depends-on edge`**, with id `depends-on:…`.
  - **`routes, env names and calls attach to their package`.** Each field is sorted, and every evidence item has lines.
  - **`outbound call targets are masked`.** `fetch('https://user:tok@hooks.example.com/x')` is listed as `https://[redacted]@hooks.example.com/x`, and the graph JSON does not contain `tok@`.
  - **`counts become one note per kind`.** With 312 excluded files, 2 files outside packages and 4 dynamic targets in `@shop/api`, the diagnostics contain exactly:
    - `312 files skipped by source analysis (tests, type declarations, minified)`;
    - `2 source files outside any package`;
    - `@shop/api: 4 computed targets in imports, routes or calls`.
  - **`notes use the singular for one`.** The notes read `1 file skipped by source analysis (tests, type declarations, minified)` and `@shop/worker: 1 computed target in imports, routes or calls`.
  - **`every reason the resolver emits belongs to a declared family`** (existing test). Extend the fixture so `source-import` appears.
- [ ] **Step 2: Run the tests and see them fail.**
  Run: `npx --yes pnpm@10.34.9 build && npx --yes pnpm@10.34.9 exec vitest run apps/cli/tests/system-fixture.test.ts apps/cli/tests/graph.test.ts < /dev/null`
  Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **Import relations.** They already flow through the `relation` path (`resolveRef` with `package`), so add only the evidence kind `source-import`.
  - **Node fields.** Collect them like the Compose properties, by `packageNode(at, fact.package)`.
  - **Notes.** Build them from `analysis.counts` and the inventory.
- [ ] **Step 4: Run the tests and see them pass.** Regenerate the goldens with `UPDATE_GOLDEN=1`, Prettier them, read the diff, then run the packages and CLI suites.
- [ ] **Step 5: Commit.** `feat(application): import edges, routes, env names and outbound calls on components`

### Task 5: Studio: Details sections, the import reason, and grouped gaps

**Files:**
- Modify:
  - `apps/web/src/graph-types.ts`, with validation of the three optional fields;
  - `apps/web/src/reason-catalog.ts`;
  - `apps/web/src/Inspector.svelte`;
  - `apps/web/src/scan-notes.ts`;
  - `apps/web/src/ScanNotes.svelte`;
  - `apps/web/src/studio.css`.
- Test:
  - `graph-types.test.ts`;
  - `reason-catalog.test.ts`;
  - `Inspector.test.ts`;
  - `scan-notes.test.ts`.

**Interfaces:**
- Consumes: Task 4's node fields.
- Produces:
  - `ScanNotesView.gaps` items become `{ path: string; reason: string; files?: readonly string[] }`. When a reason has more than 10 distinct files, there is a single item `{ path: '<N> files', reason, files }`.

- [ ] **Step 1: Write the failing tests.**
  - **`source-import reads as a sentence`.** `source-import:@shop/db` gives "imports **@shop/db**" with `file` `apps/api/src/app.ts · line 3`. The completeness test now passes only with the new family.
  - **`Details lists routes, environment variables and unresolved calls with their source`:**
    - the headings are "Routes", "Environment variables" and "Calls not resolved";
    - a route row reads `GET /orders · apps/api/src/routes.ts:12`;
    - below the routes, the hint reads "Paths as the file states them; a router may be mounted under a prefix.";
    - an env row reads `DATABASE_URL · apps/api/src/db.ts:4`;
    - a call row reads `POST http://api:3000/orders/${…} · apps/web/src/api.ts:9`;
    - a section with no items is absent.
  - **`a reason with more than 10 files is one expandable line`.** Twelve `budget` gaps become one item `{ path: '12 files', reason: 'the analyzer ran out of budget', files: [...12 sorted] }`. Ten stay listed one by one.
  - **`graph-types accepts the optional fields and rejects malformed ones`.**
- [ ] **Step 2: Run the tests and see them fail.**
  Run: `npx --yes pnpm@10.34.9 --filter @archwise/web exec vitest run < /dev/null`
- [ ] **Step 3: Implement.** In `ScanNotes.svelte`, a grouped item renders as `<details><summary>{path} — not analyzed: {reason}</summary><ul>…</ul></details>`, as text only.
- [ ] **Step 4: Run the tests and see them pass, then typecheck.** Run `npx --yes pnpm@10.34.9 --filter @archwise/web typecheck`.
- [ ] **Step 5: Commit.** `feat(web): routes, env names and unresolved calls in Details; grouped scan notes`

### Task 6: Fixture, smoke, docs and changeset

**Files:**
- Modify:
  - `packages/test-fixtures/src/system-fixture.ts`;
  - `apps/cli/tests/golden/*.json`, regenerated;
  - `scripts/browser-smoke.mjs`;
  - `docs/discovery.md`;
  - `docs/security.md`;
  - `docs/architecture.md`;
  - `docs/alpha-testing.md`;
  - `docs/implementation-roadmap.md`;
  - `packages/analyzers/README.md`, if it exists, or the analyzers section of `docs/discovery.md`.
- Create: `.changeset/source-analysis-pr2a.md`.

- [ ] **Step 1: Extend `SYSTEM_FIXTURE`** with:
  - `apps/api/src/server.ts`: Fastify `GET /orders` and `POST /orders`, `process.env.DATABASE_URL`, and `import { db } from '@shop/db'` on a known line;
  - `` apps/web/src/api.ts `` calling `` fetch(`${process.env.NEXT_PUBLIC_API_URL}/orders`) ``;
  - `apps/api/src/server.test.ts`;
  - `apps/worker/src/index.ts` with a dynamic `fetch(url)`.

  Update the system-fixture expectations. `@shop/api` must list both routes and `DATABASE_URL`, and `@shop/web` must list the unresolved call. Assert the notes `1 file skipped by source analysis (tests, type declarations, minified)` and `@shop/worker: 1 computed target in imports, routes or calls`. Regenerate and read the goldens.
- [ ] **Step 2: Add smoke checks** and prove each by a mutation recorded in the ledger:
  - selecting `@shop/api` shows "Routes" with `GET /orders` in Details;
  - `@shop/web` shows "Calls not resolved".
- [ ] **Step 3: Update the docs.**
  - `discovery.md`: the `ts-source` row in the analyzer table (version `1.0.0`), the inputs, exclusions and source budget, and the detections with literal rules.
  - `security.md`: source files are read as syntax within the source budget. Only env *names* are kept. Outbound targets are masked. Excluded files are never read.
  - `architecture.md`: the analyzer list.
  - `alpha-testing.md`: what to verify in Details.
  - The roadmap: Phase 4 PR 2a done.
  - ADR 0007 was already updated in Task 3.

  Write the changeset, noting that projects with source record a new revision.
- [ ] **Step 4: Run the full check and the smoke.**
  - Run: `npx --yes pnpm@10.34.9 check < /dev/null`. Expected: PASS.
  - Run the smoke with `ARCHWISE_BROWSER_CHANNEL=chrome`. Expected: "Browser smoke passed".
- [ ] **Step 5: Commit.** `docs: source analysis PR 2a; fixture and smoke coverage`
