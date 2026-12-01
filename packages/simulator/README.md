# @archwise/simulator

A deterministic simulator for Sandbox proposals (Phase 8), with no dependencies. It is pure TypeScript: no filesystem, network, clock or app code. The boundary rule `simulator-inward-only` enforces this.

- `scenario.ts`: the `archwise-scenario` v1 format. Every numeric input carries a provenance (`measured`, `estimated`, `assumed` or `unknown`); `unknown` values hold the documented `DEFAULTS`. `validateScenario` returns every problem as a path.
- `engine.ts`: `simulate(scenario)` returns an envelope with the results and the material to judge them.
  - The results are throughput and drops, the p50, p95 and p99 latency of the critical path (2,000 seeded log-normal samples), availability, retry amplification, queue backlog and drain time, and relative cost.
  - The envelope also carries the model version `archwise-sim-2`, the seed, an input digest, the formulas, the assumptions, the missing inputs, the warnings, the three strongest sensitivity drivers, and the weakest provenance behind each result.
  - The same scenario, version and seed always give the same envelope.
- `templates.ts`: `applyTemplate` covers baseline, 10× growth, dependency latency, service failure, datastore degradation, regional outage and retry storm. Each template is a pure change, and the values it sets are marked `assumed`.

Results are estimates for comparing designs; they are never measurements or guarantees. Tests live in `tests/`, and include property tests for conservation and monotonicity. Run `pnpm --filter @archwise/simulator test`.
