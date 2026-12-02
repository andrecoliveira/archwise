# @archwise/analyzers

## 1.0.0

### Patch Changes

- d81df75: Discover architecture, not only packages. Built-in analyzers recognize frontends and services from their frameworks, datastores, queues and external services from client libraries, workspace membership, Docker Compose services and Prisma datasources. Every item carries evidence and is marked `observed` or `inferred`. The Studio opens on a System view and lists inputs it did not analyze.

  `--graph` now prints view graph version 2. Projects where the analyzers find something record a new revision, so a resumed session shows the "architecture changed" notice once, and older Sandbox JSON exports of those projects stop matching. Stored Phase 3 views are upgraded on read. A revision with a `frontend` node does not import into an older Archwise.

- eb73a3d: Archwise reads Dockerfiles and Kubernetes manifests as data. A Dockerfile lists its base image and exposed ports on the package in its directory and makes a library a deployable service. A Kubernetes `Deployment`, `StatefulSet` or `CronJob` attaches to the package its image is named like, with replicas and ports (a `Service` adds its ports to the one workload it selects). Otherwise, a workload with a known infrastructure image (`postgres`, `rabbitmq`, …) is an observed datastore or queue, and any other is a service of its own. A CronJob is a scheduled job. Deployments appear under a new Deployment heading in the inspector's Details. Environment variables, commands, volumes, Secrets and Dockerfile `ENV`, `ARG` and `RUN` lines are never stored; Helm templates and Kustomize overlays are reported as not analyzed. Because the analyzer set changes, every project records a new revision.
- b75d090: Phase 4 closes with a precision review on three open-source projects (the Docker voting app, Google's microservices demo and Turborepo's with-docker example): every observed item is true. The review fixed three defects first. A Compose service built with `context: .` and `dockerfile: apps/web/Dockerfile` now links to `apps/web`, not to the workspace root. Express routes declared after `app.use(…)` in a chain are found. Image digests (`node:20@sha256:…`) are no longer masked as credentials. Because analyzer versions change, every project records a new revision.
- f1e1b1e: Archwise reads TypeScript and JavaScript source as syntax. The new `ts-source` analyzer uses the `typescript` parser API only (no type checker, nothing executed). It finds imports of workspace packages, routes (Express, Fastify, Koa, NestJS and Next.js), outbound HTTP calls with literal targets (`fetch`, `axios`, `ky`) and environment variable names, each with its file and line. Import edges merge into the declared dependency edge or draw an observed `depends-on`. Routes, env names and unresolved calls appear under the inspector's Details. Call targets are masked and lose their query strings, and env values are never read.

  Discovery skips test files, type declarations and minified files without reading them, and gives source files their own budget (5,000 files and 32 MiB), so source never truncates the inventory of manifests. Large gap lists and skipped files read as single, counted lines in Scan notes. Because the analyzer set changes, every project records a new revision, and a resumed session shows the "architecture changed" notice once.

- 9033531: The System view now shows how services connect. Outbound HTTP calls resolve into `calls` edges when exactly one service matches: by a Compose host (`http://api:3000`), by an env name (`NEXT_PUBLIC_API_URL` → `api`), or by a single matching route for a relative URL. Ambiguous calls draw nothing and say so, and public API calls never become internal edges. Queue topics from BullMQ, KafkaJS and amqplib become topic nodes with `publishes` and `consumes` edges and a link to their broker, drawn as a conveyor in their own colour. Scheduled jobs from node-cron, NestJS `@Cron` and BullMQ repeat options become job nodes contained by their service. Connections that a library states are not lifted onto the services that import it; a note lists them and opens All packages. The analyzer also skips `*.e2e-spec.*`, `*.d.mts`, `*.d.cts` and `test/` and `tests/` directories, and ignores imports whose names are all types. Because the analyzer version changes, every project records a new revision.
- e727678: The Studio explains every claim. Reason codes read as sentences with their file and line; the inspector has a text-only header, a confidence band ("Observed because:" / "Inferred because:") and Details, Relations and Evidence tabs; summary lines state only claims; relations read by their kind; relations across hidden libraries keep their chain of steps; counters state units and filter; Stripe draws as a payments terminal through the new external-system categories.

  Docker Compose evidence now carries line ranges, and the analyzer keeps the image, build context, published ports and `depends_on` of each service as masked properties (ADR 0008). "Show lines" reads at most 40 masked lines of an evidence item through `GET /api/v1/evidence/excerpt/<id>`, keyed by the latest scan and never cached. Because evidence and analyzer versions change, projects with Compose files or external services record a new revision, and a resumed session shows the "architecture changed" notice once.

- Updated dependencies [133cbea]
- Updated dependencies [d81df75]
- Updated dependencies [514a2c9]
- Updated dependencies [5c4c20b]
- Updated dependencies [eb73a3d]
- Updated dependencies [3b783e6]
- Updated dependencies [a4eab10]
- Updated dependencies [b75d090]
- Updated dependencies [658b4f0]
- Updated dependencies [312d480]
- Updated dependencies [e707545]
- Updated dependencies [da5aecf]
- Updated dependencies [f1e1b1e]
- Updated dependencies [9033531]
- Updated dependencies [e727678]
- Updated dependencies [69a409e]
- Updated dependencies [99ed581]
  - @archwise/application@1.0.0
  - @archwise/domain@1.0.0
