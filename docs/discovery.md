# Automatic discovery and multi-repository workspaces

## Entry points

- `archwise`: analyze the current working directory.
- `archwise --path <directory>`: analyze an explicit root.
- `archwise --repo <directory> --repo <directory>`: compose several repositories into one workspace. `--path` is an alias for one `--repo`, and the two may be mixed.
- `archwise --workspace <file>`: load a reviewed workspace file that lists the repositories and optional labels. It cannot be combined with `--repo` or `--path`.

Every entry point works with `--json`, `--graph`, `--sessions` and `--serve`. Each root is resolved with `realpath` once and must be a readable directory. Duplicate roots, after resolution, are merged silently; the first one keeps its label.

## Safe inventory

The scan runs through `@archwise/discovery`. It lists files without reading them. It reads only `package.json` manifests, `.gitignore` files and the input files analyzers declare, all within the byte budgets.

**Ignore precedence,** highest first:

1. Built-in exclusions: `.git`, `.next`, `.turbo`, `node_modules`, `dist`, `build`, `coverage`, `.venv`, `vendor`, `.cache`, `.output`, `target` and `__pycache__`.
2. The repository's `.gitignore` files, root and nested, with Git semantics. A `!` negation can re-include a path a `.gitignore` excluded, but never one a built-in rule excluded. An invalid pattern matches nothing; the file's other rules still apply. `.gitignore` files above the scanned root and `.git/info/exclude` are not read.
3. Everything else is listed.

**Symlinks and special files** are listed but never followed or opened.

**Nested repositories:** a directory containing `.git` (a directory, or a file for worktrees and submodules) is its own repository with a stable `repo-…` ID. Its `.gitignore` rules start fresh. It does not change node IDs or the workspace identity: a project with submodules is still a single-root workspace.

**Budgets** are fixed defaults, totals for the whole scan across all repositories:

| Budget | Default |
|---|---|
| Listed entries | 200,000 |
| Directory depth | 32 |
| Bytes per read file | 1 MiB |
| Total bytes read | 64 MiB |
| Wall-clock time | 60 s |
| Source files (analyzer inputs matched by extension) | 5,000 files and 32 MiB |

**The source budget is separate.** Inputs of source analyzers (`.ts`, `.js` and the other script extensions, declared with `inputs.source`) are charged to the source budget, never to the total byte budget, so source can never starve manifests, Compose or Prisma. Files are taken in walk order: roots in ID order, then paths in alphabetical order. Once a source file does not fit, it and every later source file are recorded unread with the problem `budget`, which the analyzer reports as a `budget` gap. The scan is **not** truncated. Every other input, such as Compose files, `pnpm-workspace.yaml` and `*.prisma`, stays under the inventory budgets.

When a budget runs out, the scan keeps what it found and marks itself truncated with the budget's name. The depth budget skips only the directories below it, and the scan continues elsewhere. The CLI prints `Scan truncated: <budget> budget reached. Results are partial.` The Studio shows the same line as a diagnostic, and the graph revision is `partial`. A time-truncated scan may differ from run to run. Any other scan of unchanged files gives the same result.

**Every path the scan does not inspect has a reason.** The CLI summary and `--json` report a count per reason, and `--json` adds up to 20 example paths per reason:

| Reason | Meaning |
|---|---|
| `ignored-builtin` | excluded by the built-in list |
| `ignored-gitignore` | excluded by a `.gitignore` rule |
| `symlink` | a symlink inside the root, not followed |
| `outside-root` | a symlink that leaves the root, or a dangling one |
| `nested-repository` | a nested repository, scanned as its own repository |
| `too-deep` | below the depth budget |
| `too-large` | a manifest or `.gitignore` over the per-file byte limit, also reported as a diagnostic |
| `binary` | a manifest with a NUL byte in its first 8 KiB |
| `unreadable` | an entry that could not be read, inspected or parsed |
| `special-file` | a socket, FIFO or device |
| `budget-exhausted` | not reached because a budget ran out |
| `unsupported-name` | a name that cannot be a portable relative path, such as a backslash in a POSIX name |
| `excluded-input` | a source file an analyzer excludes (tests, type declarations, minified files), skipped without reading |

**Manifests** carry a SHA-256 of their bytes in `--json`. Package and dependency names are redacted ([Security](security.md#redaction-at-the-discovery-boundary)).

**Cancellation:** Ctrl+C during a scan prints `Scan cancelled.` and exits with code 130, and no scan is recorded. With `--serve`, the Studio is already open during the scan (Phase 5b); Ctrl+C also stops its server. Roots and the data directory are checked before the server starts, so the errors below still exit with code 2 before anything opens.

**Errors** exit with code 2 and a stable message. `<flag>` is the flag that named the root (`--path`, `--repo`, or `--workspace` for an entry of a workspace file), and paths are echoed as typed:

- `Workspace root not found: <path>. Pass an existing directory with <flag>.`
- `Workspace root is not a directory: <path>. Pass a directory with <flag>.`
- `Workspace root is not readable: <path>. Check its permissions.`
- `--repo expects a directory.`, `--path expects a directory.`, `--workspace expects a file.`
- `--workspace cannot be combined with --repo or --path.`
- `Workspace file not found: <file>. Pass an existing file with --workspace.`
- `Workspace file is not readable: <file>. Check its permissions.`
- `Workspace file is too large: <file>. The limit is 1 MiB.`
- `Workspace file is not valid: <file>: <problem>.`, where `<problem>` names the field, for example `repositories[0].path must be a non-empty string`.
- `Workspace entry <n> not found: <path>. Fix repositories[<n>].path in <file>.`
- `Workspace entry <n> is not readable: <path>. Check its permissions.`
- `Workspace entry <n> is not a directory: <path>. Fix repositories[<n>].path in <file>.`
- `Workspace entry <n> is a filesystem root: <path>. Point it at a repository directory.`

`<n>` counts from 0.

## Several repositories

Pass `--repo` more than once, or a workspace file, to see one system across repositories. The Studio shows the packages of every repository in one graph.

**Workspace file** (`archwise.workspace` v1). Archwise reads it and never creates or changes it:

```json
{
  "format": "archwise.workspace",
  "version": 1,
  "repositories": [
    { "path": "../api", "label": "API" },
    { "path": "../web" }
  ]
}
```

- `path` is relative to the file's directory (after resolving the file's own symlinks), or absolute. `..` is allowed, because you review the file; a path that resolves to a filesystem root is rejected.
- `label` is optional. It must be a valid label (1 to 256 characters, no control characters, no home-directory or secret shapes). Without it, the directory name is used.
- Unknown fields are rejected. A file lists 1 to 64 repositories and is at most 1 MiB.
- Before scanning, the CLI prints `Workspace: <label>, <label>…` to stderr.

**Repository IDs and labels:**

- One user root keeps the ID `repo-root`. With several, each user root's ID is `repo-` plus the first 16 hex characters of SHA-256 over its path relative to the roots' common ancestor. Roots with no common ancestor, such as Windows roots on different drives, hash their full path with a lowercased drive letter. IDs never contain the path itself.
- A nested Git repository hashes its path relative to the same common ancestor.
- Equal labels are made unique by prefixing the parent directory name, as in `services/api` and `web/api`, then by a ` #2` suffix if needed. A root that is the home directory is labelled `home`.

**Scan order:** user roots are scanned in the code-unit order of their IDs, and the budgets are shared. If a budget runs out, every later repository is still listed with its label, zero counts and the diagnostic `Repository not scanned: <label>. A budget ran out first.` The revision is then `partial`.

**Overlapping roots:** a root inside another root is skipped there as `nested-repository` and scanned once, as its own repository.

**Paths in output:** with several roots, skip examples and diagnostics start with the root label, as in `web/node_modules`. Manifest paths stay relative to their own root.

**Graph IDs:** with several roots, view node IDs are `package:<root ID>/<path>` and revision node IDs hash `<root ID>/<path>`. Each node carries a `repository` with its ID and label. A single root keeps `package:<path>` and has no `repository` field, even with nested repositories, so existing sessions and Sandbox exports keep working.

**Cross-repository edges:** a declared dependency resolves by exact package name across all repositories. Two packages with the same name produce the `Ambiguous package name` diagnostic, and no edge is drawn.

**Output:** the summary lists each repository with its manifests, entries and skipped paths. `--json` repositories carry `id`, `rootId`, `label`, `path`, `nested`, `reached`, `listedEntries`, `manifests` and `skipped` counts. The Studio's revision chip reads `GET /api/v1/scan`: when the scan started (`scannedAt`), plus repositories, entries, skipped paths by reason and truncation, as counts only. It shows how long ago the scan ran and whether it is complete or partial, with the reasons. Files that were not analyzed and other diagnostics are listed under **Scan notes** in the left column.

**Sessions:** a set of repositories is its own project in the store. Adding or removing a repository starts a different session history ([Sessions](sessions.md)).

**Performance:** `pnpm bench:inventory` scans generated trees. On an Apple Silicon Mac with Node 26.4:

| Tree | Files | Listed entries | Manifests | Scan |
|---|---|---|---|---|
| small | 1,000 | 1,062 | 10 | 14 ms |
| medium | 20,000 | 20,452 | 200 | 80 ms |
| large | 200,000 | 202,252 | 2,000 | 979 ms |

The large tree exceeds the default entries budget, so the benchmark raises that budget.

## Architecture analyzers

Phase 4 turns the inventory into a system-level graph ([spec](superpowers/specs/2026-11-23-architecture-discovery-design.md)). Implemented so far:
- PR 1: package roles, workspace membership, Docker Compose and Prisma;
- PR 2a: source analysis of TypeScript and JavaScript for imports, routes, environment variable names and outbound HTTP calls ([spec](superpowers/specs/2026-11-24-source-analysis-design.md));
- PR 2b: call resolution into `calls` edges, queue topics with `publishes` and `consumes`, and scheduled jobs;
- PR 3a: Dockerfiles and Kubernetes manifests as deployments ([spec](superpowers/specs/2026-11-30-deployment-manifests-design.md));
- PR 3b: the [precision review](precision-review.md) on three open-source projects, which closed Phase 4.

**Contract.** An analyzer implements `Analyzer` from `@archwise/application`. It is a pure, synchronous function that receives the text of the files it declares, by base name (one `*` wildcard allowed, as in `compose.*.yaml`) or name suffix, plus the repository's parsed `package.json` files. It may also declare `inputs.exclude`: name patterns (any number of `*`) and directory names whose extension-matched files discovery skips unread. It returns facts, coverage gaps, a `complete` or `partial` status and, optionally, `counts` of what it did not list (`skipped-outside-package`, `dynamic-target`). Analyzers never touch the filesystem or execute anything. A boundary rule forbids Node built-ins in `@archwise/analyzers`. `packages/test-fixtures/src/demo-analyzer.ts` shows that an analyzer can be written outside the core with only the public contract.

**Isolation.** The runner calls each analyzer once per repository, in ID order, with a time budget and a file budget. An analyzer fails for a repository when it throws, returns output that fails the fact schema, or finishes after its deadline. Its findings for that repository are then discarded, its coverage is `failed`, and the Studio shows `Analyzer failed: <id> in <repository>. Its findings were discarded.` Every other analyzer's findings, and every package, are kept.

**Built-in analyzers:**

| Analyzer | Version | Reads | Produces |
|---|---|---|---|
| `node-roles` | 1.1.0 | parsed `package.json` only | package roles and client-library infrastructure |
| `node-workspace` | 1.0.0 | `pnpm-workspace.yaml`; `nx.json`, `project.json`, `lerna.json` as gaps | packages outside the declared workspace |
| `docker-compose` | 1.2.0 | `compose.yaml`, `compose.yml`, `docker-compose.yaml`, `docker-compose.yml`; `compose.<name>.yaml` and `docker-compose.<name>.yml` variants as gaps | Compose services, images, `depends_on` and the allowlisted properties, with line ranges |
| `prisma-schema` | 1.0.0 | `*.prisma` | the `datasource` provider |
| `dockerfile` | 1.0.0 | `Dockerfile`, `Dockerfile.*`, `*.Dockerfile`, `Containerfile` | the final stage's base image and exposed ports, and the deployable role of the package in the same directory |
| `kubernetes-manifest` | 1.0.0 | `*.yaml`, `*.yml` with top-level `apiVersion:` and `kind:` lines (source budget) | `Deployment`, `StatefulSet` and `CronJob` containers with a literal image, replicas, ports and schedules, and `Service` ports |
| `ts-source` | 1.2.0 | `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`, except `*.d.ts`, `*.d.mts`, `*.d.cts`, `*.min.js`, `*.test.*`, `*.spec.*`, `*.e2e-spec.*` and anything under `__tests__/`, `__mocks__/`, `e2e/`, `test/` or `tests/` | imports of workspace packages, routes, outbound HTTP calls, environment variable names, queue topics and scheduled jobs, with line ranges |

The catalogs of frameworks, client libraries and container images live in `packages/analyzers/src/catalog.ts`. Each external-system entry has a **category**: `payments` (Stripe), `email` (SendGrid, Resend), `storage` (Amazon S3), `monitoring` (Sentry), `ai` (OpenAI, Anthropic) or `other` (Twilio, Firebase, Slack); `auth` is reserved. The category reaches the view graph as the node's optional `category`. The Studio uses it to choose the piece (Stripe is a payments terminal) and for the summary line ("Payments API").

**Roles.** A package depending on a frontend framework (Next, Nuxt, SvelteKit, Remix, Astro, Angular, Vue, Svelte, Solid, React DOM, Expo, React Native) is a frontend. A package depending on a server framework (Express, Fastify, NestJS, Koa, Hono, hapi, Apollo Server, tRPC) is a service. Both kinds of dependency count, development ones included, and frontend wins when both are present. A role from a dependency is `inferred`. A package that a Compose service builds is an `observed` service. Every other package is a library (`module`).

**Client libraries.** A runtime dependency in the catalog, such as `pg`, `ioredis`, `bullmq`, `kafkajs`, `stripe` or `@aws-sdk/client-s3`, adds an `inferred` datastore, queue or external system and a `depends-on` edge from the package. Development dependencies never do, so test-only drivers do not create phantom databases. An ORM without a known engine (`@prisma/client`, TypeORM, Sequelize, Drizzle, Knex) targets "Database (unknown engine)" and the gap `unidentified-datastore`. A Prisma `datasource` provider in the same package names the engine instead.

**Docker Compose.** Compose files are parsed as data with the YAML 1.2 core schema, merge keys, unique keys and at most 100 aliases. A file with any error is the gap `invalid-syntax`. Only `image`, `build`, `ports` and `depends_on` are read. `environment`, `env_file`, `secrets`, `configs`, `labels`, `command` and `entrypoint` are never looked at, and `${…}` interpolation is never resolved. Evidence carries line ranges: a service's own lines, and the lines of its `depends_on`. A key a service inherits through a `<<` merge key or an alias cites the lines where it is written.
- An image in the catalog, such as `postgres`, `redis`, `rabbitmq` or `bitnami/kafka`, becomes an `observed` datastore or queue, named after the Compose service. The registry host, tag and digest are ignored.
- A `build` context that is a package directory links that package to the Compose service. When `build.dockerfile` is a literal path inside a package directory, that package is linked instead: a monorepo builds `apps/web` with `context: .` and `dockerfile: apps/web/Dockerfile`. The package keeps its node, and the inspector lists every Compose service that builds it as "Also called".
- A build context matching no package is a service with the gap `unmatched-build-context`.
- Any other image is a service whose technology is the image name.
- `depends_on`, in list or map form, becomes `observed` edges.
- **Properties** ([ADR 0008](decisions/0008-excerpts-and-stored-config-values.md)). The values of `image`, the `build` context, published `ports` (host and container numbers only; interpolated parts are dropped) and `depends_on` attach to the component the service resolves to, each with its line evidence. They are masked (credentials in URLs, values of keys named like passwords, secrets, tokens or keys) and shown under the inspector's **Details**.
- Override and environment variants (`compose.<name>.yaml`, `compose.<name>.yml`, `docker-compose.<name>.yaml` and `docker-compose.<name>.yml`, such as `docker-compose.override.yml` or `compose.prod.yaml`) are the gap `unsupported`: they are listed under "Not analyzed", never merged.

**Source analysis (TypeScript and JavaScript).** Each file is parsed as syntax with `ts.createSourceFile` alone: no program, no type checker, no `tsconfig`, nothing executed ([ADR 0007](decisions/0007-parser-dependencies.md)). The script kind follows the extension, so JSX in a `.js` file parses.
- **Ownership.** A file belongs to the package whose directory is its nearest ancestor. A file under no package is skipped and counted.
- **Literal rules.** A value counts only when it is a string literal or a template literal with no substitution. For URLs, a template also counts when its text before the first `${` is not empty, or when it starts from `process.env.NAME` or `import.meta.env.NAME`. Anything else is a computed target: it draws nothing and is counted per package.
- **Imports.** `import … from 'x'`, `export … from 'x'`, `import('x')`, `require('x')` and `import x = require('x')`, where `x` is a workspace package name or `name/subpath`, become an `observed` `depends-on` relation with the reason `source-import:<specifier>` and the statement's lines. It merges into the declared dependency edge when there is one. Type-only imports (`import type`, or `import { type A, type B }` where every name is a type), relative paths, external packages and imports of the package itself draw nothing.
- **Routes,** only in a package that depends on the framework:
  - Express, Fastify and Koa: `app.get('/p', handler)` and the other methods (`all` is `ANY`), `router.route('/p').post(h)`, and `fastify.route({ method, url })`. A method call counts only on an app or router (followed back through a method chain, as in `app.use(json()).get('/p', h)`): a name the file binds to `express()`, `express.Router()`, `fastify()`, `new Koa()` or `new Router()`, or a name such as `app`, `router`, `server`, `fastify`, `instance` or `…Router`. It also needs a handler as its last argument, and calls on `axios` or `ky` are never routes;
  - NestJS: `@Controller('p')` classes with `@Get('q')`-style methods;
  - Next.js: `app/**/route.*` files exporting `GET`, `POST` and the other methods, with route groups dropped, and `pages/api/**` files with a default export (method `ANY`).

  Paths normalize `:id`, `[id]`, `{id}` and `${…}` to `:param` and drop a trailing slash. Mount prefixes (`app.use('/api', router)`) are not followed, so a route is listed with the path its file states.
- **Outbound HTTP calls:** `fetch(url, init)`, `axios.get/post/…(url)`, `axios(url)`, `axios({ url, method })`, `axios.request({ … })`, `ky.get/…(url)` and `ky(url)`. The method comes from the call name or a literal `method` option, otherwise it is unknown. The target keeps its text, with each substitution shown as `${…}` except a leading env name.
- **Environment variable names:** `process.env.NAME`, `process.env['NAME']`, `import.meta.env.NAME` and `const { NAME } = process.env`. Only names are kept; values are never read. A name read several times in one file is listed once, at its first line.
- **Queue topics,** only in a package that depends on the library, with a literal name:
  - BullMQ (`bullmq` or `bull`): `new Queue('n')` publishes (`inferred`: creating a queue handle implies adding jobs), and `new Worker('n', …)` consumes. `Queue` and `Worker` count only when the file imports them from `bullmq` (or Bull's default export from `bull`). With Bull, `q.process(…)` on a queue handle bound in the file consumes;
  - KafkaJS: `x.send({ topic: 'n' })` publishes; `x.subscribe({ topic: 'n' })` and `{ topics: ['a', 'b'] }` consume;
  - amqplib: `x.sendToQueue('n', …)` and `x.publish(exchange, 'n', …)` (the routing key; with an empty key, as on a fanout exchange, the exchange) publish; `x.consume('n', …)` consumes.

  KafkaJS and amqplib calls count only on a client: a name the file binds to `kafka.producer()`, `kafka.consumer(…)` or `await connection.createChannel()` (as a variable or a `this.x` field), or a name such as `producer`, `consumer`, `channel`, `ch` or `…Channel`. So `res.send({ topic })` in a web handler is not a topic. An empty name is counted, like a computed one.
- **Scheduled jobs:** `cron.schedule('expr', …)` or `schedule('expr', …)` imported from `node-cron`; NestJS `@Cron('expr')` with `@nestjs/schedule`; and BullMQ `q.add(name, data, { repeat: { pattern: 'expr' } })` (Bull: `{ repeat: { cron: 'expr' } }`, also as `q.add(data, options)`), which knows its queue when `q` is bound to `new Queue('n')` in the file. A computed or empty topic name or schedule is counted, like a computed URL; that includes NestJS `@Cron(CronExpression.EVERY_HOUR)`, whose value is a constant Archwise does not evaluate.
- **Gaps.** A file with a syntax error is the gap `invalid-syntax` and yields no facts. A file the parser cannot handle at all, such as extreme nesting, is the gap `unsupported`.
- **Notes,** counted instead of listed, so thousands of files never flood Scan notes: `<N> files skipped by source analysis (tests, type declarations, minified)`, `<N> source files outside any package` and `<package>: <N> computed targets in imports, routes, calls, topics or schedules`. They are `info` diagnostics in the revision (`source-excluded`, `source-outside-package`, `dynamic-target`) and never make it `partial`.
- **Where facts live.** Routes, env names and unresolved calls are listed on their package node as `routes`, `envNames` and `outboundCalls`, in the view graph only, like Compose properties. A fact found in a library (`module`) stays on the library (see "Library connections" below). Call targets drop their query string and fragment (shown as `?…`), lose credentials in URLs, bearer tokens and payment keys, and show a token-like path segment (a webhook or bot token) as `[redacted]`. A relation keeps at most 20 import statements as evidence, the first by file and line, so a package imported in thousands of files stays recordable.

**Deployments** ([spec](superpowers/specs/2026-11-30-deployment-manifests-design.md)).
- **Dockerfile.** Only `FROM` and `EXPOSE` are read, line by line, with continuations joined and heredoc bodies skipped. The image is the final stage's base, followed back through stage names (`FROM build`). `ARG` substitution is never evaluated, so `FROM ${BASE}` is kept as text. Ports are the literal `EXPOSE` ports of that chain; `EXPOSE $PORT` is counted as a computed target. A Dockerfile belongs to the package in its own directory, never an ancestor; elsewhere it is the gap `unmatched-build-context`, and without `FROM` it is `invalid-syntax`. It makes a library an `observed` service (reason `dockerfile:<image>`), except a workspace root, whose Dockerfile usually builds one app of the monorepo. A frontend stays a frontend, and the framework keeps naming the technology.
- **Kubernetes.** A YAML file is an input only when lines start with `apiVersion:` and `kind:`: discovery reads it to check, and only a matching file is kept and charged to the source budget. Any other YAML (a CI workflow, an OpenAPI file, translations, `pnpm-lock.yaml`), and any YAML over the 1 MiB file limit, is never an input, a gap or a charge. Source exclusions (`test/`, `*.test.*` and the rest) apply to TypeScript and JavaScript only. A file with `{{` (a Helm template) or named `kustomization.yaml` is the gap `unsupported`. Documents are parsed like Compose (core schema, unique keys, at most 100 aliases). Only `Deployment`, `StatefulSet`, `CronJob` and `Service` are read. Each container with a literal `image` gives the workload's namespace, name, replicas, container ports and, for a CronJob, its schedule. A `Service` adds its `port` and `targetPort` to the one workload of its namespace whose template labels contain its selector; one that selects several is counted ("N Kubernetes services select more than one workload"). `env`, `envFrom`, `command`, `args`, `volumes`, annotations and every `Secret` are never read into facts.
- **Identity.** A workload is one per namespace, kind and name in a user root, whichever files declare it: environment copies, Kustomize bases and release bundles of the same `Deployment` are one component listing every file.
- **Resolution.**
  - A workload whose image is in the catalog (`postgres`, `rabbitmq`, …) and whose name equals a Compose service of the same technology is that Compose component. Otherwise it is an `observed` datastore or queue `k8s:<namespace>/<Kind>/<name>` (reason `k8s-image:<image>`). Client libraries attach to Compose resources first, and to a Kubernetes one only when Compose runs none of that technology, so production manifests never make a local Compose datastore ambiguous.
  - Otherwise, a workload attaches to the one package of the same root that an image is named like: the image's last path segment without tag or digest (`ghcr.io/acme/shop-api:1.2` → `shop-api`) equals a Compose alias, the last segment of the package name, the package name without its scope and with `/` as `-`, or the package directory's name. Reasons `k8s-workload:<Kind>/<name>` and `k8s-image-match:<image>`; a library becomes an `inferred` service.
  - With no image match, it attaches to the one package or Compose service named like the workload itself (`Deployment vote` → Compose `vote`).
  - Two or more candidates give `Ambiguous Kubernetes workload: <Kind>/<name> matches <A>, <B>` (revision warning `ambiguous-k8s-workload`). Any other workload is an `observed` service `k8s:…` whose technology is its image repository.
  - A CronJob with a literal schedule is a job (technology "Kubernetes CronJob") contained, `inferred`, by the component it attaches to, or standalone.
- **Roles.** A Dockerfile or workload shows a package is deployable, not what kind it is: a frontend stays a frontend, and its confidence comes from its own signals.
- **Where they show.** Deployments are listed on their component as `deployments` (view graph only, images masked), under the inspector's **Deployment** heading, and the summary line says "runs in Kubernetes".

**Call resolution** (spec §6). An outbound call resolves to one service of the caller's repository root, or to none. Each rule applies to one kind of target:
1. **Host literal.** `http://api:3000/…`: the host equals a Compose service name linked to a package. Reason `http-host:<host>`.
2. **Environment name.** A URL that starts from `process.env.NAME` or `import.meta.env.NAME`. The name drops a framework prefix (`NEXT_PUBLIC_`, `NUXT_PUBLIC_`, `VITE_`, `REACT_APP_`, `PUBLIC_`), then the longest of `_BASE_URL`, `_API_URL`, `_URL`, `_HOST` and `_ORIGIN` that leaves something, and is lowercased with `_` → `-`. It matches a Compose alias or the last segment of a package name: `NEXT_PUBLIC_API_URL` → `api`. Reason `http-env:<NAME>`.
3. **Route match, relative URLs only.** `/orders` matches the routes of exactly one other package, with the same method when the call states one. `:param` matches any one segment, but at least one literal segment must match, so a computed path such as `/${x}` matches nothing. Reason `http-route:<METHOD> <path>`. A relative URL is same-origin: when the caller's own package serves a matching route, the call is dropped, whatever else matches. An absolute URL with an unknown host, such as `https://api.github.com/users`, never route-matches.

One candidate draws an `inferred` `calls` edge whose evidence is the call site, plus the matched route. Several calls between the same pair merge into one edge. Two or more candidates draw nothing and give `Ambiguous call: <file>:<line> matches <A>, <B>` (revision warning `ambiguous-call`). A call whose only match is its own package, such as a Next.js page fetching its own `/api` route, is dropped. Every other call stays listed under **Calls not resolved**. Cross-repository resolution is Phase 6.

**Topics and jobs.** A topic is a node `topic:<technology>:<name>` (prefixed with the root ID when there are several roots), labelled with its name. Its packages draw `publishes` and `consumes` edges to it, and the topic draws an `inferred` `depends-on` to its broker (`queue:bullmq`, or the single Compose broker of that technology) with reason `topic-broker:<technology>`. A job is a node `job:<owner>#<file>#<schedule>` labelled with its schedule and contained (`contains`, `observed`) by the package that declares it. A BullMQ repeat job belongs to the single package that consumes its queue; with none or several, to the topic. Two jobs on one schedule in one file merge; in two files they stay apart. Topic names and schedules are masked, stripped of control characters and bounded to the revision's label limit, in labels and in node IDs; an empty one reads "(unnamed)".

**Library connections** (spec §5.1). A call, topic or job found in a library stays on the library node: the System view never lifts `calls`, `publishes`, `consumes` or `contains` through a hidden library, because a service that imports a shared queue package does not necessarily publish to it. It shows one note instead, "N connections live in libraries", listing every such relation to or from a library ("@shop/queue publishes to emails") with a button to **All packages**, where they are drawn. Only `depends-on` is lifted as an indirect relation. A job contained by a hidden library hides with it, and so does a topic that only hidden libraries publish to or consume from.

**Merging.** Infrastructure inferred from client libraries attaches to the Compose service of the same technology when the workspace has exactly one. With none, Archwise draws a workspace-wide node such as `datastore:postgresql`. With several, it draws that node, reports `Ambiguous resource: <label> (<candidates>)`, and draws no edge to any of the candidates.

**Workspace membership.** When the repository root declares workspaces (the `package.json` `workspaces` field, or `pnpm-workspace.yaml` `packages`), a `package.json` outside those globs is flagged as outside the workspace. Examples and test fixtures are typical. It stays in the graph and is hidden in the System view. Globs support `*`, `**` and `!` exclusions.

**Identity.** Package nodes keep their Phase 3 IDs. Compose nodes are `compose:<path>#<service>`, prefixed with the root ID when there are several roots. Workspace-wide technology nodes are `datastore:`, `queue:` or `external:` plus the technology. Topic and job nodes are described under "Topics and jobs", and Kubernetes nodes (`k8s:<namespace>/<Kind>/<name>`, prefixed with the root ID when there are several roots) under "Deployments". Edges are keyed by (source, target, kind), so a `depends-on` and a `calls` between the same two packages are two edges. Declared dependencies between packages keep `dependency:<source>-><target>`, and every other edge is `<kind>:<source>-><target>`. In the revision, modules keep `mod-` IDs. Frontends, services, datastores, queues, external systems, topics and jobs get `fe-`, `svc-`, `ds-`, `q-`, `ext-`, `tp-` and `job-`; edges keep their kinds (`calls`, `publishes`, `consumes`, `contains`, `depends-on`).

**Gaps.** Inputs that are recognized but not analyzed appear in the Studio's scan summary under "Not analyzed", and in the revision as `info` diagnostics. A gap alone does not make a revision `partial`. A failed analyzer does, and so does an analyzer that stopped at its file budget (its coverage is `partial`, and the skipped files are `budget` gaps).

| Gap reason | Revision code |
|---|---|
| `unsupported` | `unsupported-input` |
| `invalid-syntax` | `invalid-syntax` |
| `unmatched-build-context` | `unmatched-build-context` |
| `unidentified-datastore` | `unidentified-datastore` |
| `too-large`, `binary`, `unreadable`, `budget` | `input-skipped` |

**Files that are never read.** Whatever an analyzer declares, discovery never reads:
- `.env` and `.env.*`, `*.pem`, `*.key` and `id_rsa*`;
- `.npmrc` and `.netrc`;
- anything under `.ssh/`, `.aws/` or `.gnupg/`.

`package.json` stays parsed by discovery. Analyzer input files obey the per-file byte budget and the binary check, like manifests. Source-analyzer inputs use the source budget; every other input shares the total byte budget.

**Output.** `--graph` prints the view graph version 2. Nodes carry `type`, `technology`, `confidence` (`observed` or `inferred`), `reasons`, `outsideWorkspace`, `aliases` and evidence with `lines` and `analyzer`, plus the optional `category` (external systems), `properties` (Compose values), `routes`, `envNames` and `outboundCalls` (source facts), and `deployments` (Dockerfiles and Kubernetes workloads). Node types include `topic` and `job`; edge types include `calls`, `publishes`, `consumes` and `contains`. The graph also has a `gaps` list. Reason codes are `<family>` or `<family>:<parameter>`; the closed list of families is `REASON_CODE_FAMILIES` in `@archwise/application`, and the Studio reads each one as a sentence. `--json` (inventory version 2) keeps its shape and gains the skip reason `excluded-input`.

**Studio.** Explore opens on the **System** view, which hides libraries and packages outside the workspace; "Libraries · N hidden" lists them and offers **All packages**, which shows everything. Topics draw the queue conveyor in their own fill, and jobs the clock cube. A `depends-on` that runs through hidden libraries is an **indirect relation**, for example `api → PostgreSQL` labelled "depends on · through @app/db". It keeps every step with its own level and reasons, takes the weakest step's confidence, and carries the union of the steps' evidence. With several chains it uses the one with the fewest inferred steps, then the shortest, and lists the others under "Also through …". A direct relation hides an indirect one of the same kind only. When nothing is recognized, the Studio opens on All packages and says so. Line style carries confidence: solid Observed, dashed Inferred, dotted Unknown. Every claim shows its level and its reasons as sentences. The inspector's **Details** tab lists **Routes** (with the hint "Paths as the file states them; a router may be mounted under a prefix."), **Environment variables** and **Calls not resolved**, each item with its file and line. In Scan notes, a gap reason with more than 10 files reads as one line, such as "1,204 files — not analyzed: the analyzer ran out of budget", which expands to the list.

## Repository detection

The resolver searches from each input root for VCS boundaries and ecosystem/workspace manifests, including `package.json`, npm/pnpm/yarn workspaces, Turborepo/Nx configuration, Maven/Gradle, Go workspaces/modules, Cargo, Python project files, Docker Compose, Kubernetes manifests, Terraform, and CI definitions. Support is analyzer-based and incremental; unsupported ecosystems produce coverage diagnostics rather than invented relationships.

Nested repositories are separate roots unless explicitly absorbed. Generated directories, dependencies, build outputs, VCS internals, large binaries, and user ignore rules are excluded. The inventory has configurable file-count, depth, and byte limits with visible truncation diagnostics.

## Static analysis stages

1. **Inventory:** paths, types, sizes, hashes, and manifest candidates.
2. **Manifest parsing:** packages, scripts as text, dependencies, workspace membership, deployment declarations.
3. **Syntax analysis:** imports, exports, endpoints, events, database clients, and framework conventions through safe parsers.
4. **Infrastructure analysis:** containers, services, networks, queues, stores, public entry points, and deployment targets.
5. **Resolution:** map normalized facts across repositories and mark ambiguous or unresolved relations.
6. **Graph build:** aggregate facts into architectural views without discarding underlying evidence.

No stage runs package-manager scripts, imports application modules, starts containers, evaluates templates, or loads repository `.env` files.

## Cross-repository resolution

**Implemented (Phase 6c).** In a multi-root workspace, relations use declared identifiers across roots:

- **Package names.** A dependency resolves to the manifest that declares the name, in any root.
- **Calls with a declared target.** A call with a host literal or an env name that matches nothing in its own repository is resolved against the other repositories (`inferred`). A relative URL is same-origin, so it never resolves into another repository. A match in the caller's own repository always wins.
- **Topics.** Topic names stay one node per repository, because each repository's evidence belongs to its own node. The same name in several repositories is listed as a shared topic.

API schemas and Terraform outputs need analyzers that do not exist yet; they are planned for a post-1.0 analyzer pack.

The view graph's `crossRepository` summary, shown in the Studio's **Across repositories** panel, explains each relation:
- **confirmed:** evidence names both ends;
- **inferred:** a rule matched declared names, and the panel gives its reasons;
- **ambiguous:** several candidates match, so nothing is drawn;
- **unresolved:** a call with a declared target (host or env name) matches no service. Relative calls, which could never cross, are not listed.

Repositories here mean user roots: a root and its own nested repository, such as a submodule, count as one, as in a single-root workspace.

Each list is capped at 500 items, with exact totals.

Users can **Confirm** or **Reject** a relation, or a component in the inspector. These attestations live in the local store, apart from the discovered graph and its revisions. They are keyed by view id, so they survive rescans. One whose subject disappears is listed under "No longer found", never dropped silently.

Repository-specific configuration lives in the Archwise application store by default. `--print-workspace` prints a reviewed `archwise.workspace` file for the given roots, with paths relative to the current directory. It never writes a file: save it yourself in that directory, after reviewing it. Repositories are listed in the order the scan uses (by repository id), not necessarily the order you gave.

## Incremental rescans

**Implemented (Phase 6a and 6b).**

- **The cache key.** It is made of the content hashes of an analysis's inputs, the analyzer version, its declared inputs and budget, and a cache format. Only analyses whose inputs changed rerun (see [Architecture](architecture.md#local-persistence)).
- **`--serve --watch`** keeps the Studio current. One recursive watcher per root triggers rescans and reads no file. It ignores built-in excluded directories (`node_modules`, `dist`, `.git`, and the rest), except a repository's `.git/HEAD`.
- **Timing.** Events are batched: a rescan starts after 400 ms of quiet, and at most 5 s after the first event. Rescans never overlap.
- **Consistency scans.** Every rescan walks the roots in full; this is the consistency scan, and the content-keyed cache keeps it cheap.
- **Branch switches.** A change to `.git/HEAD` rescans at once and marks evidence stale until the rescan completes.
- **Lost events.** More than 10,000 events in one window, or a watcher error such as `EMFILE` or `ENOSPC`, count as lost events. The watcher restarts once and Archwise rescans. A second failure stops watching, and rescans stay available from the Studio.
- **In the Studio,** users can pause and resume watching, or request a rescan or a clean rescan that ignores cached results. Each recorded rescan is a child revision that says what changed.

**Branches.** Discovery reads each repository's `.git/HEAD`. It never runs `git`.
- It reads `HEAD` only when `.git` is a directory, and only when `HEAD` is a regular file under 1 KiB; it never follows a symlink.
- `ref: refs/heads/<name>` gives the branch, and a commit id gives `detached at <7 characters>`.
- A worktree or submodule (a `.git` file) reports no branch.
- **Scan details** in the Studio names each repository's branch.

## Evidence and confidence

Every node and edge carries evidence: the path, the analyzer, the rule (`kind`) and, when known, the line range. In the revision, evidence is relative to the repository that owns it. Confidence is either `observed` (a file states it, such as a Compose image or a declared workspace dependency) or `inferred` (deduced, such as a database from the `pg` client library), with stable reason codes. Ambiguous evidence draws no edge. User confirmations, a future feature, will be separate attestations and will never rewrite original evidence.
