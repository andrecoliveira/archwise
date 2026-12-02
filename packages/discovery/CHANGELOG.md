# @archwise/discovery

## 1.0.0

### Patch Changes

- d81df75: Discover architecture, not only packages. Built-in analyzers recognize frontends and services from their frameworks, datastores, queues and external services from client libraries, workspace membership, Docker Compose services and Prisma datasources. Every item carries evidence and is marked `observed` or `inferred`. The Studio opens on a System view and lists inputs it did not analyze.

  `--graph` now prints view graph version 2. Projects where the analyzers find something record a new revision, so a resumed session shows the "architecture changed" notice once, and older Sandbox JSON exports of those projects stop matching. Stored Phase 3 views are upgraded on read. A revision with a `frontend` node does not import into an older Archwise.

- f1e1b1e: Archwise reads TypeScript and JavaScript source as syntax. The new `ts-source` analyzer uses the `typescript` parser API only (no type checker, nothing executed). It finds imports of workspace packages, routes (Express, Fastify, Koa, NestJS and Next.js), outbound HTTP calls with literal targets (`fetch`, `axios`, `ky`) and environment variable names, each with its file and line. Import edges merge into the declared dependency edge or draw an observed `depends-on`. Routes, env names and unresolved calls appear under the inspector's Details. Call targets are masked and lose their query strings, and env values are never read.

  Discovery skips test files, type declarations and minified files without reading them, and gives source files their own budget (5,000 files and 32 MiB), so source never truncates the inventory of manifests. Large gap lists and skipped files read as single, counted lines in Scan notes. Because the analyzer set changes, every project records a new revision, and a resumed session shows the "architecture changed" notice once.

- 99ed581: `--serve --watch` keeps the Studio current. Edits rescan after 400 ms of quiet, at most 5 s under constant churn, and never two scans at once. A branch switch rescans at once and marks evidence stale until it completes. A watcher error restarts watching once and rescans, and a second one stops watching with rescans still available. The Studio's watch bar can pause, resume, rescan, or rescan ignoring cached results. While you are in Sandbox, a new real graph waits until you return to Explore. Scan details now name each repository's branch, read from `.git/HEAD` without running `git`.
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
