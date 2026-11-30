# Source Analysis PR 2b (Connections) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the facts PR 2a reads into connections:
- `calls` edges from HTTP calls that resolve to exactly one service;
- queue topics with `publishes` and `consumes` edges, linked to their broker;
- scheduled jobs contained by their service;
- the topic piece in the Studio, and the System view note "N connections live in libraries".

**Architecture:**
- **Contract.** Two new fact variants: `topic` and `job`.
- **The `ts-source` analyzer** (version `1.1.0`) detects topics and jobs, gated by the owning package's dependencies.
- **The resolver** keys edges by (source, target, kind), resolves calls with the three ordered rules of spec §6, and adds topic and job nodes.
- **The revision** maps topics and jobs to the domain kinds `topic` and `job`.
- **The Studio:**
  - draws topics with the queue conveyor in a fill token of their own;
  - lifts only `depends-on` through hidden libraries;
  - lists library-owned connections in one note.

**Tech Stack:** TypeScript (`typescript` 5.9.3 parser API only), Svelte 5, Vitest, the Playwright smoke.

**Spec:** `docs/superpowers/specs/2026-11-24-source-analysis-design.md`. This plan covers:
- §5.1 (library ownership and the note);
- §5.3 (topic and scheduled-job rows);
- §6;
- §7 (topic, job, `contains`, `calls`, edge identity, revision);
- §9 (the remaining families);
- §10;
- §11 (the full fixture);
- §12 PR 2b.

The PR 2a plan is `docs/superpowers/plans/2026-11-24-source-analysis-pr2a.md`.

## Global Constraints

- **Fact shapes** (spec §7):
  - `topic` `{ type, package, technology, name, direction: 'publishes' | 'consumes', confidence, evidence }`;
  - `job` `{ type, package, technology, schedule, queue: string | null, evidence }`.
- **Analyzer.** `ts-source` version `1.1.0`.
- **Technology ids** must equal the catalog's `queue` technologies: `bullmq`, `kafka`, `rabbitmq`. Job technologies are `node-cron`, `nestjs` and `bullmq`.
- **Detection gates.** A detection runs only when the owning package depends on (`dependencies` or `devDependencies`) one of:
  - `bullmq` or `bull`;
  - `kafkajs`;
  - `amqplib`;
  - `node-cron`;
  - `@nestjs/schedule`.
- **Confidence.** `new Queue('n')` is `inferred`. Every other topic and job detection is `observed`.
- **Rule ids** equal the reason families: `topic-publish`, `topic-consume` and `job-schedule`. HTTP calls keep `http-call`.
- **Node ids:**
  - topic: `topic:<technology>:<name>`, prefixed with `<rootId>/` after `topic:` in multi-root workspaces, as Compose ids are;
  - job: `job:<owner node id>#<file path>#<schedule>`.
  - Revision prefixes are `tp-` and `job-`.
- **Edge ids.** `<kind>:<source>-><target>`. `dependency:` stays for declared package dependencies, and imports keep merging into that edge.
- **Resolution order** (spec §6): host, then env name, then route (relative URLs only).
  - Exactly one candidate wins.
  - Two or more stop resolution as ambiguous.
  - When the only match is the caller's own package, nothing is drawn or listed.
  - Every rule looks only within the caller's user root. Cross-repository resolution is Phase 6.
- **Env-name derivation.**
  1. Drop a framework prefix: `NEXT_PUBLIC_`, `NUXT_PUBLIC_`, `VITE_`, `REACT_APP_`, `PUBLIC_`.
  2. Drop the longest suffix among `_BASE_URL`, `_API_URL`, `_URL`, `_HOST` and `_ORIGIN` that leaves something behind.
  3. Lowercase the result, with `_` → `-`.
- **Ambiguity diagnostic.** `Ambiguous call: <file>:<line> matches <A>, <B>`, with labels sorted. The revision code is `ambiguous-call`, a warning.
- **System view.**
  - Only `depends-on` edges form indirect chains.
  - A direct edge suppresses an indirect one of the same kind only.
  - A job whose containing node is hidden is hidden too.
- **Formats.**
  - `archwise.graph` stays version 1.
  - The view graph stays version 2. It adds the node type `topic` and the edge type `contains`.
- **Fill colours.** No `{@html}`. Literal colours live only in `apps/web/src/styles/tokens.css`. `--kind-topic` is distinct from `--kind-queue` in both themes.
- **Commits and tooling.**
  - Commits are signed off (`git commit -s`) and end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
  - Use `npx --yes pnpm@10.34.9`.
  - Vitest commands end with `< /dev/null`.
  - Never run Prettier on `docs/`.
  - Build synthetic secrets at runtime.
- **Branch.** `feat/source-analysis-pr2b`, cut from `main`.

## Review Focus

1. **A public API call** (`fetch('https://api.github.com/users')`) never becomes an internal edge, even when a package is named `github` or a route `/users` exists. *(Task 3: `absolute URLs with unknown hosts never route-match`.)*
2. **Two services exposing the same route.** A relative call to it draws no edge and gives one ambiguity diagnostic. A later rule never overrides it. *(Task 3: `ambiguity stops resolution`.)*
3. **A Next.js page fetching its own `/api` route** draws no edge and is not listed. *(Task 3: `same-package calls are dropped`.)*
4. **A worker importing a shared queue library.** The library's publish stays on the library node. The System view draws no lifted `publishes` and shows the library note. *(Task 6: `library connections are not lifted and are noted`.)*
5. **A topic name or schedule that is computed or very long.** A computed one is counted as `dynamic-target`. A long one is truncated to the label limit, so the revision stays valid. *(Task 2: `computed topic names are counted`; Task 5: `long topic labels keep the revision valid`.)*

---

### Task 1: Contract for topics and jobs

**Files:**
- Modify: `packages/application/src/analyzer.ts` (the `Fact` union and `isFact`)
- Modify: `packages/application/src/reason-codes.ts` (`REASON_CODE_FAMILIES`)
- Test: `packages/application/tests/analyzer.test.ts`, or the existing contract test file that covers `isFact`

**Interfaces:**
- Produces:
  - the fact variants above;
  - `TOPIC_DIRECTIONS = ['publishes', 'consumes'] as const`;
  - the reason families `http-env`, `http-host`, `http-route`, `job-schedule`, `topic-broker`, `topic-consume` and `topic-publish`, kept in sorted order.

- [ ] **Step 1: Failing tests.**
  - `isFact accepts topic and job facts`: valid examples of each pass.
  - `isFact rejects malformed topic and job facts`: each case returns false:
    - an extra key;
    - `direction: 'reads'`;
    - `queue: 3`;
    - a missing `schedule`;
    - `confidence: 'maybe'`.
- [ ] **Step 2: Run** `npx --yes pnpm@10.34.9 vitest run --project application < /dev/null`. Expect FAIL.
- [ ] **Step 3: Implement** the variants and their `isFact` cases with `hasKeys`, and add the families.
- [ ] **Step 4: Run** again. Expect PASS.
- [ ] **Step 5: Commit** `feat(application): topic and job facts`.

### Task 2: Topic and job detection in `ts-source`, plus the 2a minors

**Files:**
- Create: `packages/analyzers/src/ts-source/topics.ts`, `packages/analyzers/src/ts-source/jobs.ts`
- Modify:
  - `packages/analyzers/src/ts-source/context.ts`: `Frameworks` gains `queues: { bullmq: boolean; kafka: boolean; rabbitmq: boolean }`, `cron: boolean` and `nestSchedule: boolean`, and `FileContext` gains `queues: Map<string, string>` (identifier → literal BullMQ queue name);
  - `packages/analyzers/src/ts-source/index.ts`: wire both detectors into the walk, version `1.1.0`, and the exclusions;
  - `packages/analyzers/src/ts-source/imports.ts`: an import whose named elements are all `type` draws no edge.
- Test: `packages/analyzers/tests/ts-source.test.ts`

**Interfaces:**
- Produces:
  - `detectTopic(node: ts.Node, context: FileContext): void`;
  - `detectJob(node: ts.Node, context: FileContext): void`;
  - `collectQueue(node: ts.Node, context: FileContext): void` (records `const q = new Queue('emails')`).
- Consumes: `literalText`, `property`, `calledMethod`, `receiverName`, `context.dynamic()`.

**Detections** (spec §5.3):

| Technology | Publishes | Consumes |
|---|---|---|
| BullMQ | `new Queue(name)`, inferred | `new Worker(name, …)` |
| Kafka | `x.send({ topic })` | `x.subscribe({ topic })`, or `{ topics: [...] }` with one fact per literal element |
| RabbitMQ | `x.sendToQueue(name, …)` and `x.publish(exchange, routingKey, …)`, with the routing key as the name | `x.consume(name, …)` |

A non-literal name calls `context.dynamic()`.

Jobs:
- `cron.schedule(expr, …)`, where the receiver is any identifier bound to the `node-cron` import, or literally `cron`;
- `@Cron(expr)` on a class member;
- `x.add(name, data, { repeat: { pattern: expr } })` on a BullMQ queue. `queue` is the literal name `context.queues` records for `x`, else null.

A non-literal schedule is counted.

- [ ] **Step 1: Failing tests:**
  - `detects BullMQ queues and workers`: `new Queue('emails')` gives `{direction:'publishes', confidence:'inferred', technology:'bullmq', name:'emails'}`, and `new Worker('emails', fn)` gives `consumes`/`observed`.
  - `detects Kafka producers and consumers`: send, subscribe with `topic`, and `topics: ['a','b']` (two facts).
  - `detects amqplib queues`: sendToQueue, publish with routing key, consume.
  - `topic detection needs the library dependency`: with no `bullmq` dependency, `new Queue('x')` gives no fact.
  - `computed topic names are counted`: `new Queue(name)` gives no fact and `counts` includes `dynamic-target` 1 for the package.
  - `detects cron, Nest and BullMQ repeat jobs`:
    - `cron.schedule('0 * * * *', fn)` gives `{technology:'node-cron', schedule:'0 * * * *', queue:null}`;
    - `@Cron('*/5 * * * *')` gives `nestjs`;
    - `const q = new Queue('emails'); q.add('digest', {}, { repeat: { pattern: '0 8 * * *' } })` gives `{technology:'bullmq', queue:'emails'}`.
  - `topic and job evidence uses the reason families as rule ids`.
  - `excludes e2e-spec, d.mts, d.cts and test directories`: the descriptor's `exclude` matches `a.e2e-spec.ts`, `x.d.mts`, `x.d.cts`, `test/a.ts` and `tests/a.ts`.
  - `inline type-only imports draw no edge`: `import { type A, type B } from '@shop/db'` gives no relation, but `import { type A, b } from '@shop/db'` does.
- [ ] **Step 2: Run** `npx --yes pnpm@10.34.9 vitest run --project analyzers < /dev/null`. Expect FAIL.
- [ ] **Step 3: Implement.**
  - Exclusion names gain `*.e2e-spec.*`, `*.d.mts` and `*.d.cts`. Directories gain `test` and `tests`.
  - Emit the facts with `context.emit(fact, node.getStart(source))`.
- [ ] **Step 4: Run.** Expect PASS. Then run `npx --yes pnpm@10.34.9 vitest run --project analyzers --project application < /dev/null`.
- [ ] **Step 5: Commit** `feat(analyzers): detect queue topics and scheduled jobs`.

### Task 3: Edge identity by kind and call resolution

**Files:**
- Modify: `packages/application/src/architecture.ts`
- Create: `packages/application/src/call-resolution.ts` (pure helpers)
- Test:
  - `packages/application/tests/call-resolution.test.ts`
  - `packages/application/tests/architecture.test.ts`, or the existing resolver test file

**Interfaces:**
- Produces:
  - `serviceNameFromEnv(name: string): string | null`;
  - `pathsMatch(call: string, route: string): boolean` (same segment count; `:param` on either side matches any one segment);
  - `ArchitectureEdge.type` taking the edge's real kind;
  - `EdgeDraft` gaining `type: ViewEdgeType`.
- The edge map key is `source\0target\0kind`. Imports still merge into the `dependency:` edge.

The `calls` edge:
- source is the caller's package node and target is the matched node;
- `inferred`;
- reasons are `http-host:<host>`, `http-env:<NAME>` or `http-route:<METHOD> <path>`. METHOD is the call's method, else the route's.
- Evidence is the call site, plus the matched route's evidence.

`outboundCalls` lists only calls that no rule resolved and that are not self-only. `envNames` keeps one entry per (name, path), the first by place.

- [ ] **Step 1: Failing tests:**
  - `serviceNameFromEnv`: `NEXT_PUBLIC_API_URL` gives `api`; `VITE_ORDERS_SERVICE_BASE_URL` gives `orders-service`; `API` gives `api`; `URL` gives `url` (no empty name); `PUBLIC_` gives null.
  - `pathsMatch`:
    - `('/orders/:param', '/orders/:param')` → true;
    - `('/orders/42', '/orders/:param')` → true;
    - `('/orders', '/orders/:param')` → false.
  - `host rule resolves a Compose alias`: `fetch('http://api:3000/orders')` gives the edge `calls:package:apps/web/package.json->package:apps/api/package.json` with reason `http-host:api`.
  - `env rule resolves the package name`: the fixture's web call gives `http-env:NEXT_PUBLIC_API_URL`.
  - `route rule resolves relative calls`: `fetch('/orders', { method: 'POST' })` gives `http-route:POST /orders` and evidence including the route line.
  - `absolute URLs with unknown hosts never route-match`: `fetch('https://api.github.com/users')` with an `/users` route in another package gives no edge, and the call stays in `outboundCalls`.
  - `ambiguity stops resolution`: two packages with `GET /orders` give no edge, one diagnostic `Ambiguous call: apps/admin/src/a.ts:1 matches @shop/a, @shop/b`, and no outbound listing.
  - `same-package calls are dropped`: only the caller declares the route, so there is no edge and no listing.
  - `calls and depends-on between one pair are two edges`.
  - `several calls merge into one edge` whose evidence includes both call sites.
  - `env names keep one entry per file`: three `NODE_ENV` reads in one file give one entry.
- [ ] **Step 2: Run** `npx --yes pnpm@10.34.9 vitest run --project application < /dev/null`. Expect FAIL.
- [ ] **Step 3: Implement.**
  - Run the rules in `resolveArchitecture` after roles and aliases are known.
  - Candidates are package nodes in the caller's root. The host rule uses `aliases`. The env rule uses `aliases` or the last `/`-segment of `label`. The route rule uses `routes`.
  - Dedupe candidates by node id.
- [ ] **Step 4: Run.** Expect PASS. Then run the whole `application` project, the `cli` project and `scripts/tests`. Golden updates wait for Task 7.
- [ ] **Step 5: Commit** `feat(application): resolve HTTP calls into calls edges`.

### Task 4: Topics, broker links, jobs and `contains`

**Files:**
- Modify:
  - `packages/application/src/architecture.ts`: `ViewNodeType` gains `'topic'`; `ViewEdgeType` gains `'contains'`.
- Test: the resolver test file

**Interfaces:**
- Topic node:
  - id per the Global Constraints;
  - `label` is the name, passed through `redactSensitiveText` and truncated to `LIMITS.label` (256 code points);
  - `technology` is the catalog label: the `queue:<tech>` resource label when known, else a fixed map (`bullmq` → `BullMQ`, `kafka` → `Kafka`, `rabbitmq` → `RabbitMQ`);
  - `confidence` is `observed` when any fact on it is observed;
  - reasons `topic-publish:<name>` and/or `topic-consume:<name>`.
- Edges package → topic, of kind `publishes` or `consumes`, with the fact's confidence and reason.
- Broker edge: topic → `technologyNode('queue', tech)`, `depends-on`, `inferred`, reason `topic-broker:<tech>`, with the topic facts' evidence.
- Job owner:
  - cron and Nest: the declaring package;
  - BullMQ with a `queue`: the single package that consumes `topic:bullmq:<queue>`. Failing that, the topic node when it exists, else the declaring package.
- Job node:
  - label is the schedule (truncated); technology is `node-cron`, `NestJS` or `BullMQ`;
  - `observed`, with reason `job-schedule:<schedule>`.
  - Jobs with the same id merge their evidence.
- Edge `contains:<owner>-><job>`, `observed`, reason `job-schedule:<schedule>`.
- Facts found in a `module` package stay on it (spec §5.1). The resolver does nothing special.

- [ ] **Step 1: Failing tests:**
  - `publish and consume draw topic edges and the broker link`: api `new Queue('emails')` and worker `new Worker('emails')` give the node `topic:bullmq:emails` (label `emails`, technology `BullMQ`); `publishes` inferred and `consumes` observed; and `depends-on:topic:bullmq:emails->queue:bullmq` with `topic-broker:bullmq`.
  - `the broker link uses a unique Compose broker`: with a Compose `rabbitmq` image, an amqplib topic links to that Compose node.
  - `cron jobs are contained by their package`.
  - `BullMQ repeat jobs belong to the single consumer`, and `to the topic when no single consumer exists`.
  - `two jobs on one schedule in one file merge`, while `in two files they stay apart`.
- [ ] **Step 2: Run** the application project. Expect FAIL.
- [ ] **Step 3: Implement** after the relations pass, so `technologyNode` and the consumers are known.
- [ ] **Step 4: Run.** Expect PASS.
- [ ] **Step 5: Commit** `feat(application): topics, broker links and scheduled jobs`.

### Task 5: Revision mapping

**Files:**
- Modify: `apps/cli/src/revision.ts`
- Test: `apps/cli/tests/revision.test.ts`

**Interfaces:**
- `KINDS` gains `topic: { kind: 'topic', prefix: 'tp' }`. `job` already exists.
- Root of a node:
  - a topic is parsed like a Compose id (single root: the non-nested repository);
  - a job takes the root of the source of its incoming `contains` edge.
- `DIAGNOSTIC_CODES` gains `['Ambiguous call', 'ambiguous-call']`.
- Edge revision ids stay `dep-<hash(edge.id)>`, so earlier ids hold.

- [ ] **Step 1: Failing tests:**
  - `topics, jobs and new edges map to domain kinds`: the revision validates, with node kinds `topic` and `job`, edge kinds `calls`, `publishes`, `consumes` and `contains`, and ids starting `tp-` and `job-`.
  - `long topic labels keep the revision valid`: a 300-character topic name gives a valid revision.
  - `ambiguous calls are a warning`.
  - `multi-root topics keep evidence in their repository`.
- [ ] **Step 2: Run** `npx --yes pnpm@10.34.9 vitest run --project cli < /dev/null`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expect PASS, apart from the goldens Task 7 regenerates.
- [ ] **Step 5: Commit** `feat(cli): map topics, jobs and connections into the revision`.

### Task 6: Studio

**Files:**
- Modify:
  - `apps/web/src/graph-types.ts`: `NODE_TYPES` gains `topic`; `EDGE_TYPES` gains `contains`; `KIND_LABELS.topic = 'Topic'`;
  - `apps/web/src/claims.ts`: `WORDING.contains = 'contains'`; `KIND_TOKENS.topic`;
  - `apps/web/src/reason-catalog.ts`: the seven sentences of spec §9. `REASON_EVIDENCE_KIND` values may be lists.
  - `apps/web/src/iso/piece-map.ts`: piece `topic`, drawn by `QueuePiece` with `var(--kind-topic)`;
  - `apps/web/src/iso/Piece.svelte`;
  - `apps/web/src/styles/tokens.css`: `--kind-topic` in both themes;
  - `apps/web/src/studio.css`: `.discovered-node[data-kind='topic']`;
  - `apps/web/src/system-view.ts`;
  - `apps/web/src/App.svelte`: the library note.
- Test:
  - `apps/web/src/reason-catalog.test.ts`
  - `apps/web/src/system-view.test.ts`
  - `apps/web/src/iso/piece-map.test.ts`
  - `apps/web/src/graph-types.test.ts`
  - `apps/web/src/styles/tokens.test.ts`, which must hold for the new token

**Interfaces:**
- Produces `libraryConnections(full: Graph): LibraryConnection[]` with `LibraryConnection { readonly text: string }`, sorted:
  - `"@shop/queue publishes to emails"`;
  - `"@shop/jobs contains 0 * * * *"`.
  It covers every `calls`, `publishes`, `consumes` or `contains` edge whose source is a `module` node.
- Sentences:
  - `http-route`: "calls **GET /orders**, a route of <target label>";
  - `http-host`: "calls host **api**, a Compose service";
  - `http-env`: "calls the URL in **API_URL**";
  - `topic-publish`: "adds jobs to **emails**" when the target technology is BullMQ, else "sends to **emails**";
  - `topic-consume`: "consumes **emails**";
  - `topic-broker`: "a **BullMQ** queue", using the target's technology or label;
  - `job-schedule`: "runs on schedule **0 * * * \***".
- Evidence kinds:
  - `http-*`: `http-call`;
  - `topic-publish`: `topic-publish`;
  - `topic-consume`: `topic-consume`;
  - `topic-broker`: `['topic-publish', 'topic-consume']`;
  - `job-schedule`: `job-schedule`.

- [ ] **Step 1: Failing tests:**
  - `every reason family has a sentence`: the existing completeness test, now with the seven new families.
  - `topic-publish wording follows the technology`.
  - `only depends-on is lifted through libraries`: a `module` with `publishes` to a topic, plus a service depending on it, gives no indirect `publishes`; the indirect `depends-on` to the library's own visible targets is kept.
  - `library connections are not lifted and are noted`: `libraryConnections` returns `["@shop/queue publishes to emails"]`.
  - `a job hidden with its library is hidden`: the System view drops a job contained by a module.
  - `a direct calls edge does not suppress an indirect depends-on`.
  - `topics use the conveyor in their own fill`: `pieceForNode({type:'topic'})` is `'topic'`, and `PIECE_FILL.topic` is `'var(--kind-topic)'`.
  - `isGraph accepts topic nodes and contains edges`.
- [ ] **Step 2: Run** `npx --yes pnpm@10.34.9 vitest run --project web < /dev/null`. Expect FAIL.
- [ ] **Step 3: Implement.**
  - **Library note.** In `App.svelte`, when `graphView === 'system'` and `libraryConnections(graph).length > 0`, show a `<details class="view-notice">` with the summary "N connections live in libraries", the list, and a button `All packages` that sets `graphView = 'all'`. Use "1 connection lives in a library" for one.
  - **Token.** `--kind-topic` is a distinct warm amber-brown that passes the token test in both themes.
  - **Header.** The workspace subtitle names source files.
- [ ] **Step 4: Run.** Expect PASS. Also run `npx --yes pnpm@10.34.9 -r typecheck`, which includes `svelte-check`.
- [ ] **Step 5: Commit** `feat(web): topics, jobs, calls and the library note in the Studio`.

### Task 7: Fixture, goldens, smoke, docs and changeset

**Files:**
- Modify:
  - `packages/test-fixtures/src/system-fixture.ts`
  - `apps/cli/tests/golden/system-fixture.{graph,revision}.json`, regenerated
  - `apps/cli/tests/system-fixture.test.ts`
  - `scripts/tests/cli-smoke.test.mjs`
  - `scripts/browser-smoke.mjs`
  - `docs/discovery.md`, `docs/security.md`, `docs/architecture.md`, `docs/alpha-testing.md`, `docs/implementation-roadmap.md`
  - `README.md` and `apps/cli/README.md`, where they list what is detected
- Create: `.changeset/source-analysis-pr2b.md`

**Fixture changes** (spec §11):
- api depends on `bullmq`, and `server.ts` adds `import { Queue } from 'bullmq'; const emails = new Queue('emails');`.
- New `apps/admin` (`@shop/admin`, `next`) with `src/orders.ts` calling `fetch('/orders')`.
- Compose has no admin service.
- worker depends on `node-cron`, and `src/index.ts` adds `new Worker('emails', async () => {})` and `cron.schedule('0 * * * *', …)`, keeping the dynamic `fetch(url)`.

**Expected graph:**
- web `calls` api (`http-env:NEXT_PUBLIC_API_URL`);
- admin `calls` api (`http-route:GET /orders`);
- api `publishes` `topic:bullmq:emails`; worker `consumes` it; topic → `queue:bullmq`;
- worker `contains` `job:package:apps/worker/package.json#apps/worker/src/index.ts#0 * * * *`;
- `outboundCalls` empty on web, which is resolved now;
- the worker's dynamic call stays counted.

- [ ] **Step 1: Failing tests.** Update `system-fixture.test.ts` assertions for the expected graph above, and update the cli smoke test.
- [ ] **Step 2: Run.** Expect FAIL.
- [ ] **Step 3: Update the fixture.** Regenerate the goldens with the repository's documented golden-update command, then review the diff by hand.
- [ ] **Step 4: Update the browser smoke.**
  - Selecting web shows a "calls" relation to @shop/api.
  - The System view shows a node labelled `emails` and a job labelled `0 * * * *`.
  - Prove one check fails by mutation, then revert.
- [ ] **Step 5: Docs and changeset.** The changeset is a `minor` for the analyzers, application, cli and web packages, as in 2a. The docs cover:
  - **`discovery.md`:** the topic and job rows, the resolution rules, the library rule and its note;
  - **`security.md`:** topic names and schedules are literals from source, masked and truncated;
  - **`architecture.md`:** the edge identity by kind;
  - **`alpha-testing.md`:** what to check;
  - **The roadmap:** PR 2b done, PR 3 next.
- [ ] **Step 6: Full verification.**
  - `npx --yes pnpm@10.34.9 lint`, `typecheck` and `vitest run < /dev/null`;
  - the integration tests;
  - the cli smoke;
  - the browser smoke in real Chrome.
- [ ] **Step 7: Commit** `test: full source-analysis fixture graph; docs for connections`.
