# @archwise/simulator

A deterministic simulator for Sandbox proposals (Phase 8), with no dependencies. It is pure TypeScript: no filesystem, network, clock or app code. The boundary rule `simulator-inward-only` enforces this.

- `scenario.ts`: the `archwise-scenario` v1 format. Every numeric input carries a provenance (`measured`, `estimated`, `assumed` or `unknown`); `unknown` values hold the documented `DEFAULTS`. `validateScenario` returns every problem as a path.
- `engine.ts`: `simulate(scenario)` returns an envelope with the results and the material to judge them.
  - **Throughput and drops.**
  - **Latency.** The p50, p95 and p99 come from 2,000 seeded samples. Each sample draws every component the entry reaches by sync connections and takes its slowest chain; a cache hit ends the chain.
  - **Availability.** The product over every sync dependency, with `1 − (1 − a)^replicas` per component.
  - **Retries.** Client retries end to end. The amplification is solved as a fixed point and is never more than the attempts.
  - **Queues and cost.** The queue backlog and drain time, and the relative cost.
  - The envelope also carries the model version `archwise-sim-2`, the seed, an input digest, the formulas, the assumptions, the missing inputs, the warnings, the three strongest sensitivity drivers, and the weakest provenance behind each result.
  - The same scenario, version and seed always give the same envelope on one JavaScript engine. Outputs are rounded to 6 decimal places, and availability to 9, so engines that differ only in the last bit of `Math.exp` agree. Bit-for-bit agreement across engines is not guaranteed.
  - The input digest is FNV-1a (32-bit) over the fields the model reads: a quick equality check, not a proof.
- `templates.ts`: `applyTemplate` covers baseline, 10× growth, dependency latency, service failure, datastore degradation, regional outage and retry storm. Each template is a pure change, and the values it sets are marked `assumed`.

Results are estimates for comparing designs; they are never measurements or guarantees. Tests live in `tests/`, and include property tests for conservation and monotonicity. A scratch fuzz of 3,000 generated scenarios found no violation of any of them. Run `pnpm --filter @archwise/simulator test`.
