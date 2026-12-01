# Archwise

Archwise is a local-first, open-source workspace for discovering, understanding, explaining, and safely experimenting with software architecture.

> **Project status (`main`, release candidate for 1.0):** every roadmap phase is implemented, and its automated gates pass in CI.
> - **Discovery.** Static analysis of Node manifests and workspaces, Docker Compose, Prisma, TypeScript and JavaScript sources (routes, calls, environment variable names, topics, jobs), Dockerfiles and Kubernetes manifests. It produces an evidence-backed graph across one or several repositories, with incremental rescans and `--watch`.
> - **Studio.** Explore with evidence, and a Sandbox with undo, comparison and rebase.
> - **Simulation.** A deterministic, seeded scenario model with provenance.
> - **Practice.** An offline interviewer, plus optional, consent-gated AI.
> - **Hardening.** Fuzzing, performance budgets, WCAG 2.2 AA checks, frozen formats, and a signed release pipeline.
>
> The 1.0.0 release waits on the owner's actions, listed in the [roadmap](docs/implementation-roadmap.md#phase-11--packaging-community-launch-and-10): the npm publisher setup, assistive-technology passes, and the first tagged release.

## Use

Once published: `npm install -g archwise`, then `archwise --serve --path /path/to/project`. Start with the [user guide](docs/user-guide.md); if something goes wrong, see [troubleshooting](docs/troubleshooting.md).

## Development

Use Node 26 (or 24) and pnpm 10.34.9. Run `pnpm install --frozen-lockfile --ignore-scripts`, then `pnpm check`. The [contributor quick start](docs/development/quick-start.md) goes from a clean machine to a pull request. [Testing](docs/development/testing.md) covers the test suites, and [writing an analyzer](docs/analyzer-authoring.md) covers the most common extension.

From a repository build, run `node apps/cli/dist/bin.js --serve --path /absolute/path/to/project`. Standalone `pnpm dev` does not provide the authenticated local graph API.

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

- [User guide](docs/user-guide.md), [troubleshooting](docs/troubleshooting.md) and [migrating to 1.0](docs/migrating-to-1.0.md)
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
- [Writing an analyzer](docs/analyzer-authoring.md) and the [contributor quick start](docs/development/quick-start.md)
- [Governance: triage, releases, support windows](GOVERNANCE.md) and [after 1.0 (ideas, not commitments)](docs/roadmap-after-1.0.md)
- [Original README preserved as history](docs/history/README-saas-original.md)

## Contributing

Start with the [contribution guide](CONTRIBUTING.md) for the current workflow and verification instructions. Participation is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).

The specification is the current source of truth. Before implementing a feature, read [AGENTS.md](AGENTS.md), identify the relevant document, and propose an ADR when changing an invariant or major boundary. Keep local-only workflows functional and do not make a cloud account a prerequisite for core features.

## License

Licensed under [Apache-2.0](LICENSE). Contributions use the [DCO process](CONTRIBUTING.md#contribution-certification). The repository is public. No release has been published yet.
