# cli

Argument parsing (`--path`, repeated `--repo`, `--workspace` files), composition of the read-only inventory from `@archwise/discovery` (per-repository summary, `--json` v2, progress and Ctrl+C cancellation), running the built-in analyzers from `@archwise/analyzers` (Docker Compose, workspaces, Prisma, package roles and client libraries, and TypeScript/JavaScript source read as syntax: imports, routes, env names, outbound calls resolved into `calls` edges, queue topics and scheduled jobs; Dockerfiles and Kubernetes manifests) into the view graph v2, mapping it to `archwise.graph` revisions with analyzer coverage, and starting the protected loopback server from `@archwise/server` before the scan (`--serve` streams the scan to the Studio; `--resume` scans first) with the graph, the session service, the scan summary and an excerpt source that reads bounded, masked evidence excerpts (see [ADR 0008](../../docs/decisions/0008-excerpts-and-stored-config-values.md)) (`--json`, `--graph`, `--serve`, `--no-open`). It never executes or imports code from the inspected project.

With `--serve`, it also records the discovered graph as an `archwise.graph` revision and serves the protected session API (see `docs/sessions.md`). `--sessions` lists saved sessions, `--resume latest|SESSION_ID` continues one, and `--no-store` disables the local store.

Inventory, graph and server logic live here temporarily during the Alpha; ADR 0005 records the planned extraction into discovery, domain/schemas and server packages.

Source lives in `src/`. Tests ship alongside the package and run with `pnpm --filter @archwise/cli test`. Public package exports (where applicable) point only to built `dist/index.js` and its declarations.
