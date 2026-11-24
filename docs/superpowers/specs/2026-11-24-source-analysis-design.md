# Source analysis of TypeScript and JavaScript (Phase 4 PR 2)

- Status: approved by the owner on 2026-11-24 (builder check applied; library ownership decided by the owner)
- Date: 2026-11-24
- Parent spec: [`2026-11-23-architecture-discovery-design.md`](2026-11-23-architecture-discovery-design.md) ("Source analysis (PR 2, outline)"). That outline stays binding. This document settles the decisions it left open, as the parent spec requires before a plan.
- Studio rules: [`2026-11-23-studio-redesign-design.md`](2026-11-23-studio-redesign-design.md) §5 (comprehension). Every new claim follows them.
- Glossary: [`CONTEXT.md`](../../../CONTEXT.md).

## 1. Intent

Today the System view knows *what* exists (frontends, services, datastores, queues, external services) but connects them only through declared dependencies, client libraries and Compose. The owner wants the real system design:
- the web app calls the API;
- the API publishes jobs that the worker consumes;
- a cron job runs inside the worker;
- each service exposes its routes.

PR 2 reads TypeScript and JavaScript source as syntax, with literal arguments only, and turns what the files state into evidence-backed edges with line numbers.

## 2. Goals, non-goals, anti-goals

**Goals**
- **Call edges.** `calls` edges between services, from HTTP client calls that resolve to exactly one route or host.
- **Queue topics.** Topics with `publishes` and `consumes` edges.
- **Scheduled jobs,** as nodes contained by their service.
- **Routes,** listed per service in the inspector.
- **Import edges** between workspace packages, with line evidence.
- **Environment variable names,** listed per service, as names only.
- **Every source claim carries lines,** and reads as a sentence in the Studio (redesign §5.3).

**Non-goals**
- Type checking, module resolution through `tsconfig` paths, or following re-export chains across files.
- Evaluating anything: no constant folding beyond the literal rules in §5, no reading of config files such as `next.config.js`.
- Languages other than TypeScript and JavaScript.
- Routes as graph nodes. They are listed in the inspector (parent spec).

**Anti-goals**
- **An edge from a guess.** A call whose target is not literal, or matches more than one route or service, draws no edge.
- **Reading values.** Environment variable *values* are never read; `.env*` stays on the deny list.
- **A truncated inventory.** Reading source files must never truncate the inventory of manifests (§4).
- **A flood of notes.** Thousands of test files or dynamic calls must not turn Scan notes into a wall of text (§8).

## 3. Constraints

- **AGENTS.md invariants hold.**
- **Parser dependency.** `typescript` 5.9.3 becomes a runtime dependency of `@archwise/analyzers`, pinned exactly, as ADR 0007 already records. Only `ts.createSourceFile` is used: no program, no type checker, no config loading.
- **Analyzers stay pure.** The boundary rule (no Node built-ins in `@archwise/analyzers`) holds.
- **Formats.** `archwise.graph` stays version 1. The view graph stays version 2, with optional fields and two added enum values (§7).
- **Determinism.** The same files give the same graph byte for byte, with stable ordering.

## 4. Inputs and budgets

- **Extensions:** `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`.
- **Excluded by the analyzer, as skipped rather than as gaps:**
  - `*.d.ts`;
  - `*.min.js`;
  - test files: `*.test.*`, `*.spec.*`, and anything under `__tests__/`, `__mocks__/` or `e2e/`.
- **Already excluded by discovery:** `node_modules`, `dist`, `build`, `.next`, `coverage` and the rest of the built-in list, plus `.gitignore` rules.
- **Exclusions happen in discovery, before reading (builder check).** The analyzer descriptor gains an optional `inputs.exclude`: name patterns (`*.d.ts`, `*.min.js`, `*.test.*`, `*.spec.*`) and directory names (`__tests__`, `__mocks__`, `e2e`). Discovery skips matching files without reading them, counts them per analyzer, and never charges them to any budget.
- **A separate source budget (decision).** Discovery gives analyzer inputs matched by extension their own limits, apart from the inventory's total byte budget:
  - at most 5,000 files and 32 MiB for the whole workspace, across every root (the walk order, roots in id order then paths in alphabetical order, decides which files fit);
  - the per-file limit stays 1 MiB;
  - inputs matched by exact file name (Compose, `pnpm-workspace.yaml`) stay under the inventory budget. Inputs matched by extension (including `.prisma`) share the source budget.

  The analyzer's own `maxFiles: 5000` is per repository. Discovery's budget already bounds the workspace total, so it can only bind first.

  A source file past either limit is recorded with the problem `budget`, which becomes a `budget` gap. The analyzer's coverage is then `partial`. The inventory is **not** truncated, so manifests, Compose and Prisma are never starved by source.
- **Analyzer budget:** `ts-source` declares `timeMs: 30000` and `maxFiles: 5000`.
- **Gap rows (builder check).** Per-file `budget` and `invalid-syntax` gaps are stored as today: they are the record. The Studio groups any gap reason with more than 10 files into one line ("1,204 files not analyzed: source budget reached"), expandable to the list.

## 5. What the analyzer reads

### 5.1 Package ownership

A source file belongs to the workspace package whose directory is its nearest ancestor in the same repository. Files under no package directory are skipped and counted.

**Facts in a library stay on the library (owner decision, 2026-11-24).** A route, call, topic, job or env name found in a `module` package belongs to that library node, because the library owns the code. The System view never lifts `calls`, `publishes`, `consumes` or `contains` through a hidden library: lifting would claim that every dependent service makes the connection, which is often false (a worker that imports a shared queue package does not publish to it). Instead the System view shows one note, "N connections live in libraries", which lists them as "@shop/queue publishes to emails" and offers **All packages**, where they are drawn. Only `depends-on` keeps being lifted as an indirect relation, as today.

### 5.2 Literal rules

A value counts as literal when it is one of these:
- a string literal;
- a template literal with no substitutions;
- for URLs only, a template literal whose leading text up to the first `${` is a literal prefix, or whose first substitution is `process.env.NAME` or `import.meta.env.NAME` followed by a literal remainder.

Anything else is dynamic: it draws nothing and is counted (§8).

### 5.3 Detections

| Detection | Syntax recognized | Emits | Confidence |
|---|---|---|---|
| Import | `import … from 'x'`, `export … from 'x'`, `import('x')` and `require('x')` with a literal specifier equal to a workspace package name or `name/subpath` | relation `depends-on`, package → package, reason `source-import:<specifier>` | observed |
| Route | Express, Koa and Router (`app.get('/p', …)`, `router.post`, `.route('/p').get`); Fastify (`fastify.get`, `.route({ method, url })`); NestJS (`@Controller('p')` plus `@Get('q')`, …); Next.js `app/**/route.{ts,js}` exported `GET`/`POST`/… and `pages/api/**` (method `ANY`) | route `{ method, path }` on the package | observed |
| HTTP call | `fetch(url)`, `axios.get/post/…(url)`, `axios({ url, method })`, `ky.get/…(url)`, `ky(url)` | outbound call `{ method or null, target }` on the package | observed (the call), resolution in §6 |
| Topic | BullMQ `new Queue('n')` (publishes), `new Worker('n', …)` (consumes); KafkaJS `producer.send({ topic: 'n' })` (publishes), `consumer.subscribe({ topic: 'n' })` or `{ topics: ['n'] }` (consumes); amqplib `sendToQueue('n', …)` and `publish(exchange, 'n', …)` (publishes), `consume('n', …)` (consumes) | topic `{ technology, name, direction }` | publishes from `new Queue`: inferred (creating a queue handle implies adding jobs); every other row: observed |
| Scheduled job | `cron.schedule('expr', …)` (node-cron), `@Cron('expr')` (NestJS), BullMQ `repeat: { pattern: 'expr' }` | job `{ schedule, technology }` | observed |
| Environment name | `process.env.NAME`, `process.env['NAME']`, `import.meta.env.NAME`, and destructuring `const { NAME } = process.env` | env name `{ name }` | observed |

- **Line evidence.** Every fact carries its line range, with rule ids equal to the reason families of §9.
- **Normalized path parameters.** `:id`, `[id]`, `{id}` and `${…}` all normalize to `:param`. Trailing slashes are dropped. A NestJS path is the controller prefix joined with the method path.

## 6. Resolving calls

An outbound call resolves to **one** other service, or to none. These rules run in order:
- a rule with **no** candidate passes to the next rule;
- a rule with **exactly one** candidate wins;
- a rule with **two or more** candidates stops resolution as ambiguous. A later rule never overrides an ambiguity (builder check).

1. **Host literal.** The URL's host (`http://api:3000/…`) equals a Compose service name linked to a package. The reason is `http-host:<host>`.
2. **Environment name.** The URL starts from `process.env.NAME` or `import.meta.env.NAME`. Compute a service name from NAME:
   1. drop a framework prefix: `NEXT_PUBLIC_`, `NUXT_PUBLIC_`, `VITE_`, `REACT_APP_`, `PUBLIC_`;
   2. drop the longest suffix among `_BASE_URL`, `_API_URL`, `_URL`, `_HOST` and `_ORIGIN` that leaves something behind;
   3. lowercase it, with `_` → `-`.

   The rule matches when that name equals a Compose alias or the last segment of a workspace package name. For example, `NEXT_PUBLIC_API_URL` → `API_URL` → `API` → `api`. The reason is `http-env:<NAME>`.
3. **Route match, relative URLs only (builder check).** A relative URL (`/orders`, same origin) whose normalized path matches the routes of exactly one *other* package, with the same method when the call's method is known. The reason is `http-route:<METHOD> <path>`. An absolute URL with an unknown host (`https://api.github.com/users`) or an unresolved env prefix never route-matches, so a public API call cannot become a false internal edge. Mount prefixes (`app.use('/api', router)`, Fastify `register(…, { prefix })`) are not followed in PR 2: a route behind one is listed with the path the file states, and the Studio says "may be mounted under a prefix".

**What a resolved call draws.** A `calls` edge from the caller to that service:
- `inferred`;
- evidence: the call site, plus the matched route when there is one;
- several calls between the same pair merge into one edge.

**When more than one candidate matches.** No edge. The diagnostic reads `Ambiguous call: <file>:<line> matches <A>, <B>`.

**When no rule matches.** The call is listed on its service as an unresolved outbound call, shown in the inspector (§10).

**Same-package calls.** A call whose only match is its own package, such as a Next.js page fetching its own `/api` route, draws no edge and is not listed.

## 7. Model

**View graph v2 additions,** all optional or additive:
- **Node type `topic`.** Id `topic:<technology>:<name>`, label the topic name, technology the catalog label ("BullMQ").
- **Node type `job`** (already in the enum). Id `job:<owner node id>#<file path>#<schedule>`: it stays stable when lines move, and two jobs on one schedule in different files stay apart. Two on one schedule in the same file merge, with both line ranges as evidence. The label is the schedule ("0 * * * *"), the technology "node-cron" and similar.
- **Which service owns a job (builder check).** For `cron.schedule` and `@Cron`, the job belongs to the package whose file declares it. For a BullMQ `repeat` job, it belongs to the package that *consumes* that queue's topic, when exactly one does. Otherwise it is contained by the topic node, because the schedule sits on the queue, not on a known worker.
- **Edge type `contains`.** Service → job, observed.
- **Edges `publishes` and `consumes`.** Package → topic, and also consumer package → topic. The wording is "publishes to" and "consumes from" (redesign §5.7).
- **Edge topic → broker.** A topic → its technology node (`queue:bullmq` and the like), `depends-on`, inferred, with reason `topic-broker`. The topic is attached where the broker exists.
- **Edge `calls`.** As in §6.
- **Edge identity (builder check).** Edges are keyed by (source, target, kind). Ids are `<kind>:<source>-><target>`, and `dependency:` stays for declared package dependencies. A `depends-on` and a `calls` between the same two services are two edges, so the resolver's pair key gains the kind. In the System view, a direct edge suppresses an indirect one only of the same kind.
- **Node fields:**
  - `routes?: { method, path, evidence }[]`;
  - `envNames?: { name, evidence }[]`;
  - `outboundCalls?: { method, target, evidence }[]`, unresolved only. `target` is the literal text with interpolations shown as `${…}` and env names kept.

**Analyzer contract additions (builder check).** All are additive and validated by `isFact`:
- **New fact variants:**
  - `route` `{ package, method, path, evidence }`;
  - `http-call` `{ package, method | null, target, evidence }`;
  - `topic` `{ package, technology, name, direction: 'publishes' | 'consumes', confidence, evidence }`;
  - `job` `{ package, technology, schedule, queue: string | null, evidence }`;
  - `env-reference` `{ package, name, evidence }`, the variant the parent spec already names.
- **Relation kinds.** The `relation` fact's `kind` stays `depends-on`. Imports use it.
- **Counts.** `AnalyzerOutput` gains an optional `counts?: readonly { code: string; package: string | null; count: number }[]`. The codes are `skipped-test`, `skipped-outside-package` and `dynamic-target`. They become summary notes. An analyzer that omits `counts` stays valid, and older analyzers are unaffected.

**Revision (`archwise.graph` v1).**
- Topic, job and the new edges map to existing domain kinds: `topic`, `job`, `calls`, `publishes`, `consumes` and `contains`.
- Revision id prefixes are `tp-` and `job-`.
- Routes, env names and unresolved calls stay in the view graph only, as Compose properties do (ADR 0008).

## 8. Gaps and notes

- **Parse errors.** A syntax error in a file becomes the gap `invalid-syntax`.
- **Budget.** Files past the source budget are `budget` gaps, summarised as one note: "1,204 source files not analyzed: source budget reached".
- **Skipped files.** Test files, `.d.ts` and files outside packages are **counted, not listed**, in one note each: "312 test files skipped".
- **Dynamic targets.** URLs and topic names that are not literal are counted per package in one note: "@shop/api: 4 calls with a computed URL". This is the meaning of "dynamic URLs … become gaps" in the parent outline: visible and counted, without one line per call.

## 9. Reasons

New reason-code families join `REASON_CODE_FAMILIES`, and each gets a sentence in the Studio catalog:

| Family | Sentence |
|---|---|
| `source-import` | "imports **x** · apps/api/src/app.ts · line 3" |
| `http-route` | "calls **GET /orders**, a route of @shop/api" |
| `http-host` | "calls host **api**, a Compose service" |
| `http-env` | "calls the URL in **API_URL**" |
| `topic-publish` | "adds jobs to **emails**" / "sends to **orders**" |
| `topic-consume` | "consumes **emails**" |
| `topic-broker` | "a **BullMQ** queue" |
| `job-schedule` | "runs on schedule **0 * * * \***" |

## 10. Studio

- **Pieces.** A topic uses the queue conveyor piece in the topic's own fill token `--kind-topic`, distinct from the broker's. A job uses the existing clock cube.
- **Details tab, new sections, each item with its source:**
  - **Routes**, for example `GET /orders · apps/api/src/routes.ts:12`;
  - **Environment variables**, names only;
  - **Calls not resolved**, for example `fetch ${API_URL}/health · line 40`.
- **Relations** show `calls`, `publishes to`, `consumes from` and `contains` with their reasons.
- **The System view** shows topics and jobs. A job hidden with its service is not lifted.
- **The All packages view** shows everything.

## 11. Fixture and tests

**`system-fixture` grows** (the goldens change):
- `apps/web` fetches `` `${process.env.NEXT_PUBLIC_API_URL}/orders` ``, and Compose names the service `api`, so rule 2 resolves it (builder check: the earlier draft used `/api/orders` against `GET /orders`, which no rule can match);
- `apps/admin`, a second frontend served from the same origin, fetches the relative `/orders`, which exercises rule 3;
- `apps/api` has Fastify routes `GET /orders` and `POST /orders`, a BullMQ `new Queue('emails')`, and reads `process.env.DATABASE_URL`;
- `apps/worker` has `new Worker('emails')` and a `cron.schedule('0 * * * *')`;
- there is a test file and a dynamic `fetch(url)`.

**Expected graph:**
- web `calls` api (env name) and admin `calls` api (route match);
- api `publishes` emails, worker `consumes` emails, emails → BullMQ;
- worker `contains` a job;
- the routes, the env name and the unresolved dynamic call are counted, not drawn.

**Unit tests**, per detection and per literal rule:
- every row of §5.3;
- each resolution rule of §6, plus the ambiguity case and the same-package case;
- the source budget: the inventory is not truncated and the gap is recorded;
- a syntax error in a file, and a huge single-line file.

**Security and determinism:**
- `.env` is never read;
- two runs are byte-identical.

**Browser smoke:** web → api shows "calls", Details lists the routes, and the topic and the job appear in the System view.

## 12. Delivery

Two pull requests, each shippable:

1. **PR 2a: parser and facts.**
   - The `typescript` runtime dependency;
   - the source budget in discovery;
   - the `ts-source` analyzer for imports, routes, env names and outbound calls;
   - routes, env names and unresolved calls in the inspector;
   - import edges.
2. **PR 2b: connections.**
   - Call resolution and `calls` edges;
   - topics with publish/consume, and the broker link;
   - jobs and `contains`;
   - the topic piece;
   - the fixture's full expected graph.

The docs change with each: `discovery.md`, `security.md` (source files and the env-names guarantee), `architecture.md`, `alpha-testing.md`, the roadmap, and the reason catalog.

## 13. Calls made by Claude (owner may overturn)

- The separate source budget: 5,000 files and 32 MiB.
- Test files excluded and counted, not listed.
- Literal rules exactly as in §5.2. URL templates may start from an env name.
- Call resolution order: host, then env name, then route. First unique match wins.
- `new Queue('n')` is an inferred publish; every other topic detection is observed.
- Routes, env names and unresolved calls are view-graph only, not in the revision.
- Topics as nodes linked to their broker, with a fill of their own.
- Owner decision: connections found in libraries stay on the library, with a note in the System view (§5.1).
- Two PRs (2a and 2b).
