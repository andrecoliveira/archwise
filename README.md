# Archwise

Archwise is a local-first, open-source workspace for discovering, understanding, explaining, and safely experimenting with software architecture.

> **Project status (`main`, pre-release):** local Alpha preview. Node package-manifest, Docker Compose, Prisma and TypeScript/JavaScript source discovery (imports, routes, environment variable names, outbound calls resolved into service-to-service edges, queue topics and scheduled jobs, read as syntax), Dockerfile and Kubernetes deployment discovery, an evidence-backed architecture graph, a protected loopback API, a Svelte 5/Svelte Flow Architecture Studio (dark and light themes, Explore and Sandbox tabs, offline fonts, isometric pieces, and an inspector that shows every claim's level and reasons in sentences, with bounded evidence excerpts), incremental rescans that reuse unchanged analyses, a `--watch` mode that keeps the Studio current, relations across repositories with user confirmations and rejections, an autosaved Sandbox with resumable sessions and versioned JSON import/export, and deterministic offline coaching questions are implemented. A deterministic **hypothetical Sandbox capacity simulation** is now available with visible assumptions; production-traffic observation, deep infrastructure discovery, multi-revision history, and AI interviewing remain future work. Discovered graphs are recorded as versioned `archwise.graph` v1 revisions, and Sandbox sessions autosave to a local SQLite store outside the project, so you can resume them from the Studio, `--resume` or `--sessions`. No package or npm CLI has been published. See the [roadmap status](docs/implementation-roadmap.md#current-state) for what is delivered, what is partial, and what comes next.

## Development

Use Node 26 and pnpm 10.34.9. Run `pnpm install --frozen-lockfile --ignore-scripts`, then `pnpm check`. See the [development guide](docs/development/testing.md) for package tests and current verification limits.

After building, run `node apps/cli/dist/bin.js --serve --path /absolute/path/to/project` to start the protected local Studio, or use `--graph` to inspect the discovered architecture graph (frontends, services, datastores, queues and external services, with evidence) as JSON. See the [Alpha testing guide](docs/alpha-testing.md), [sandbox persistence guide](docs/sandbox-persistence.md) and [simulation model](docs/simulation.md) for step-by-step instructions and current limitations. Standalone `pnpm dev` does not provide the authenticated local graph API.

The product starts from code already on a developer's machine. From a selected working directory, Archwise discovers one or more repositories, builds an evidence-backed architecture graph, opens it in a browser, and lets the user explore a separate sandbox without changing source code. An optional AI interviewer acts like a system-design recruiter: it asks focused questions, challenges assumptions, and turns answers into reviewable suggestions.

## Principles

- **Local-first:** source code and derived architecture data remain on the user's machine by default.
- **Open-source core:** discovery, graphing, browser exploration, sandboxing, and deterministic simulation are usable without an account or paid service.
- **Evidence over guesses:** every inferred node and edge carries provenance, confidence, and diagnostics.
- **Real graph stays immutable:** experiments happen in a separate sandbox layer and never masquerade as discovered facts.
- **AI is optional:** the product works without a model provider; users explicitly configure local or remote providers.
- **Safe by default:** static inspection is read-only, secrets are redacted, and project code is never executed implicitly.

## Intended experience

1. Run Archwise from a project directory or explicitly pass one or more paths.
2. Review detected repositories, packages, services, data stores, APIs, queues, and infrastructure.
3. Open the browser workspace with the discovered system design already loaded.
4. Inspect evidence and confidence for each architectural claim.
5. Fork the real graph into a sandbox, propose changes, and compare scenarios.
6. Use deterministic simulations and the optional interviewer/coach to expose trade-offs.
7. Export a portable architecture snapshot without modifying the repositories.

## Documentation map

- [Product specification](docs/product-specification.md)
- [Architecture and local data flow](docs/architecture.md)
- [Automatic discovery and multi-repository workspaces](docs/discovery.md)
- [Real graph, sandbox, and provenance model](docs/graph-and-sandbox.md)
- [Sessions and the local store](docs/sessions.md)
- [Simulation model](docs/simulator.md)
- [AI interviewer and coach](docs/ai-coach.md)
- [Security and privacy](docs/security.md) and the [threat-model review](docs/threat-model.md)
- [Accessibility](docs/accessibility.md), [platforms](docs/platforms.md) and [performance and reliability](docs/performance.md)
- [Compatibility and deprecation policy](docs/compatibility.md) and [operations: data, backup, recovery, upgrade, uninstall](docs/operations.md)
- [MVP scope and delivery phases](docs/mvp.md)
- [End-to-end implementation roadmap](docs/implementation-roadmap.md)
- [Code organization: current and target](docs/code-organization.md)
- [CI/CD and release strategy](docs/ci-cd.md) and [releasing](docs/releasing.md)
- [Optional open-core business strategies](docs/business.md)
- [Architecture decision](docs/decisions/0001-local-first-open-source.md)
- [Browser workspace decision: Svelte Flow](docs/decisions/0005-svelte-flow-browser-workspace.md)
- [Local store decision: node:sqlite](docs/decisions/0006-local-store-node-sqlite.md)
- [Alpha testing guide](docs/alpha-testing.md)
- [Original README preserved as history](docs/history/README-saas-original.md)

## Contributing

Start with the [contribution guide](CONTRIBUTING.md) for the current workflow and verification instructions. Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).

The specification is the current source of truth. Before implementing a feature, read [AGENTS.md](AGENTS.md), identify the relevant document, and propose an ADR when changing an invariant or major boundary. Keep local-only workflows functional and do not make a cloud account a prerequisite for core features.

## License

Licensed under [Apache-2.0](LICENSE). Contributions use the [DCO process](CONTRIBUTING.md#contribution-certification). The repository is public. No release has been published yet.
