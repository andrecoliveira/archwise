# server

`@archwise/server` is the protected loopback HTTP server of the Studio ([ADR 0005](../../docs/decisions/0005-svelte-flow-browser-workspace.md), Phase 5). It provides:

- the one-time capability bootstrap and the session cookie;
- host, origin and fetch-site checks, CSP and size limits;
- the session routes;
- evidence excerpts through an `ExcerptSource`;
- the built Studio assets.

It depends only on the `@archwise/application` contracts. It never reads scanned files: `apps/cli` composes it with the graph, the session service and an excerpt source.

Importing the module never opens a listener; `startLocalGraphServer(graph, options)` does. Tests run with `pnpm --filter @archwise/server test`.
