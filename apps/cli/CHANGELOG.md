# @archwise/cli

## 1.0.0

### Major Changes

- **Archwise 1.0.0**, the first stable release.

  Archwise is a local-first architecture studio:
  - static discovery across one or several repositories, as an evidence-backed graph;
  - a Sandbox with history, comparison and rebase;
  - a deterministic scenario model;
  - an offline interviewer;
  - optional, consent-gated AI.

  From this release, the formats, the local API and the command line in `docs/compatibility.md` are stable under its deprecation policy. See `docs/migrating-to-1.0.md` if you ran a pre-release build.

### Patch Changes

- c870c88: Optional AI is now available when you configure a provider in the environment that starts `archwise --serve`:

  - **A local model server:** `ARCHWISE_AI_PROVIDER=openai-compatible` and `ARCHWISE_AI_MODEL`.
  - **Claude:** `ARCHWISE_AI_PROVIDER=anthropic` and `ANTHROPIC_API_KEY`.

  The terminal says whether the provider is local or remote, and never shows a key. `--no-ai` turns AI off. Nothing is sent before you preview the exact context and consent in the Sandbox's AI assistant.

- 133cbea: Rescans are incremental. With the local store on, an analyzer reruns only for a repository whose input files changed; everything else reuses the cached result, which is reused only when the analyzer version, its declared inputs and every file's content hash match. Each recorded scan says which analyses reran and what changed against the previous revision, and the terminal prints both. The Studio tags added or changed components "Changed" and says what changed in Scan details. `--fresh` reanalyzes everything once. The store gains schema version 3 (backed up before upgrading).
- d81df75: Discover architecture, not only packages. Built-in analyzers recognize frontends and services from their frameworks, datastores, queues and external services from client libraries, workspace membership, Docker Compose services and Prisma datasources. Every item carries evidence and is marked `observed` or `inferred`. The Studio opens on a System view and lists inputs it did not analyze.

  `--graph` now prints view graph version 2. Projects where the analyzers find something record a new revision, so a resumed session shows the "architecture changed" notice once, and older Sandbox JSON exports of those projects stop matching. Stored Phase 3 views are upgraded on read. A revision with a `frontend` node does not import into an older Archwise.

- 5c4c20b: Several repositories now connect. A call with a declared host or env name that matches nothing in its own repository resolves to a service in another one; a relative URL never does. The Studio's **Across repositories** panel lists each relation that crosses repositories with its status (confirmed by evidence, or inferred by a rule) and its reasons, plus ambiguous references, unresolved calls and topic names shared by several repositories. **Confirm** or **Reject** a relation there, or a component in the inspector. Your verdicts are kept in the local store (schema 4) apart from the discovered graph, survive rescans, and are listed when their subject disappears. `--print-workspace` prints a reviewed `archwise.workspace` file for the given roots.
- eb73a3d: Archwise reads Dockerfiles and Kubernetes manifests as data. A Dockerfile lists its base image and exposed ports on the package in its directory and makes a library a deployable service. A Kubernetes `Deployment`, `StatefulSet` or `CronJob` attaches to the package its image is named like, with replicas and ports (a `Service` adds its ports to the one workload it selects). Otherwise, a workload with a known infrastructure image (`postgres`, `rabbitmq`, …) is an observed datastore or queue, and any other is a service of its own. A CronJob is a scheduled job. Deployments appear under a new Deployment heading in the inspector's Details. Environment variables, commands, volumes, Secrets and Dockerfile `ENV`, `ARG` and `RUN` lines are never stored; Helm templates and Kustomize overlays are reported as not analyzed. Because the analyzer set changes, every project records a new revision.
- 3b783e6: Establish the private development workspace, contributor quality checks, safe fixture helpers and minimal CLI/server/web shells. Discovery, graph editing, simulation and coaching are not implemented.
- 06ae164: Documentation for 1.0:

  - a user guide, troubleshooting and migration notes;
  - a guide to writing analyzers and a contributor quick start;
  - the project's governance: triage, release cadence and support windows;
  - a clearly labelled list of ideas for after 1.0.

- bc77219: Hardening:

  - **Server fix.** The local API no longer answers 500 when a rebase or rename request body is a JSON `null`, number or list. Fuzzing found it.
  - **Credentials.** The browser launcher no longer inherits AI provider keys from the environment.
  - **Threat-model review.** The release candidate has one, and seeded fuzzing now covers every analyzer, the schemas, the Sandbox log and imports, and the API's write routes.

- 80e2ead: `--serve` now opens the Studio right away and scans while you watch. The Studio shows live progress, then the packages as soon as they are found ("Packages found; analyzing files…"), then the full architecture when the analyzers finish. The server streams the scan as server-sent events at `/api/v1/events` (with `/api/v1/status` for the latest state), with the same session and origin protections as the rest of the API. Sessions are recorded for the complete graph only. `--resume` still scans first.
- fa82355: Archwise now has an installable package, `archwise`. It bundles the CLI and ships the Studio inside it, so it works after `npm install -g archwise` with nothing else to build. A signed release workflow publishes it, with checksums, an SBOM and build provenance. Every pull request installs, uses and uninstalls the packed release on Linux, macOS and Windows.
- b75d090: Phase 4 closes with a precision review on three open-source projects (the Docker voting app, Google's microservices demo and Turborepo's with-docker example): every observed item is true. The review fixed three defects first. A Compose service built with `context: .` and `dockerfile: apps/web/Dockerfile` now links to `apps/web`, not to the workspace root. Express routes declared after `app.use(…)` in a chain are found. Image digests (`node:20@sha256:…`) are no longer masked as credentials. Because analyzer versions change, every project records a new revision.
- 161cede: The protected loopback server of the Studio moved from the CLI into `@archwise/server`, behind a contract that depends only on the application and domain packages. Behaviour is unchanged; the CLI composes the server with the graph, the session service and an excerpt source.
- e707545: Add the local session store. Discovered graphs are recorded as `archwise.graph` revisions in a SQLite store outside the project. The store has migrations, backups and corruption recovery. The CLI gains a protected session API, `--sessions` and `--no-store`. The Studio session UI follows separately.
- f1e1b1e: Archwise reads TypeScript and JavaScript source as syntax. The new `ts-source` analyzer uses the `typescript` parser API only (no type checker, nothing executed). It finds imports of workspace packages, routes (Express, Fastify, Koa, NestJS and Next.js), outbound HTTP calls with literal targets (`fetch`, `axios`, `ky`) and environment variable names, each with its file and line. Import edges merge into the declared dependency edge or draw an observed `depends-on`. Routes, env names and unresolved calls appear under the inspector's Details. Call targets are masked and lose their query strings, and env values are never read.

  Discovery skips test files, type declarations and minified files without reading them, and gives source files their own budget (5,000 files and 32 MiB), so source never truncates the inventory of manifests. Large gap lists and skipped files read as single, counted lines in Scan notes. Because the analyzer set changes, every project records a new revision, and a resumed session shows the "architecture changed" notice once.

- 9033531: The System view now shows how services connect. Outbound HTTP calls resolve into `calls` edges when exactly one service matches: by a Compose host (`http://api:3000`), by an env name (`NEXT_PUBLIC_API_URL` → `api`), or by a single matching route for a relative URL. Ambiguous calls draw nothing and say so, and public API calls never become internal edges. Queue topics from BullMQ, KafkaJS and amqplib become topic nodes with `publishes` and `consumes` edges and a link to their broker, drawn as a conveyor in their own colour. Scheduled jobs from node-cron, NestJS `@Cron` and BullMQ repeat options become job nodes contained by their service. Connections that a library states are not lifted onto the services that import it; a note lists them and opens All packages. The analyzer also skips `*.e2e-spec.*`, `*.d.mts`, `*.d.cts` and `test/` and `tests/` directories, and ignores imports whose names are all types. Because the analyzer version changes, every project records a new revision.
- e727678: The Studio explains every claim. Reason codes read as sentences with their file and line; the inspector has a text-only header, a confidence band ("Observed because:" / "Inferred because:") and Details, Relations and Evidence tabs; summary lines state only claims; relations read by their kind; relations across hidden libraries keep their chain of steps; counters state units and filter; Stripe draws as a payments terminal through the new external-system categories.

  Docker Compose evidence now carries line ranges, and the analyzer keeps the image, build context, published ports and `depends_on` of each service as masked properties (ADR 0008). "Show lines" reads at most 40 masked lines of an evidence item through `GET /api/v1/evidence/excerpt/<id>`, keyed by the latest scan and never cached. Because evidence and analyzer versions change, projects with Compose files or external services record a new revision, and a resumed session shows the "architecture changed" notice once.

- 705a569: Studio redesign, foundation: design tokens with dark (default) and light themes, a bundled JetBrains Mono font, a three-column layout with a top bar, Explore and Sandbox tabs (opening in Explore when the project has components), a revision chip with the scan time, Scan notes, and flat component cards. `/api/v1/scan` now includes `scannedAt`, and the local server's CSP allows `font-src 'self'`.
- 69a409e: The Studio autosaves the Sandbox to the local session store. It adds a Sessions panel (resume, rename, delete, new session), a notice when a resumed session's architecture has since changed, and `archwise --serve --resume latest|SESSION_ID`. Browser `localStorage` is no longer used for Sandbox state.
- 99ed581: `--serve --watch` keeps the Studio current. Edits rescan after 400 ms of quiet, at most 5 s under constant churn, and never two scans at once. A branch switch rescans at once and marks evidence stale until it completes. A watcher error restarts watching once and rescans, and a second one stops watching with rescans still available. The Studio's watch bar can pause, resume, rescan, or rescan ignoring cached results. While you are in Sandbox, a new real graph waits until you return to Explore. Scan details now name each repository's branch, read from `.git/HEAD` without running `git`.
- Updated dependencies [d177b04]
- Updated dependencies [133cbea]
- Updated dependencies [d81df75]
- Updated dependencies [514a2c9]
- Updated dependencies [5c4c20b]
- Updated dependencies [eb73a3d]
- Updated dependencies [3b783e6]
- Updated dependencies [a4eab10]
- Updated dependencies [bc77219]
- Updated dependencies [68e5a6e]
- Updated dependencies [80e2ead]
- Updated dependencies [b75d090]
- Updated dependencies [658b4f0]
- Updated dependencies [2f5f2ec]
- Updated dependencies [312d480]
- Updated dependencies [161cede]
- Updated dependencies [e707545]
- Updated dependencies [da5aecf]
- Updated dependencies [f1e1b1e]
- Updated dependencies [9033531]
- Updated dependencies [c51e81f]
- Updated dependencies [e727678]
- Updated dependencies [69a409e]
- Updated dependencies [99ed581]
  - @archwise/server@1.0.0
  - @archwise/application@1.0.0
  - @archwise/storage@1.0.0
  - @archwise/domain@1.0.0
  - @archwise/analyzers@1.0.0
  - @archwise/discovery@1.0.0
  - @archwise/schemas@1.0.0
  - @archwise/ai-anthropic@1.0.0
  - @archwise/ai-openai-compatible@1.0.0
