# Deterministic simulator (Phase 8)

**Status:** accepted for implementation (2026-12-01)
**Roadmap:** Phase 8, the `0.4.0-alpha` marker.
**Builds on:** `docs/simulator.md` (the intent), `docs/simulation.md` (the alpha), and the Sandbox operation log (Phase 7).

## 1. Intent

**Today.** The Sandbox simulation is a capacity-only model (`deterministic-capacity-v1`) in `apps/web`. That placement is accepted debt under ADR 0005.

**Phase 8** moves it into `@archwise/simulator`, a pure package, and widens the model. It adds:

- critical-path latency with percentiles from seeded sampling;
- saturation;
- availability from topology and replicas;
- retry amplification;
- queue backlog and recovery;
- relative cost from user unit prices.

Every result is an **envelope** carrying:

- the model version and the seed;
- the formulas;
- the assumptions and the missing inputs;
- the warnings;
- the sensitivity drivers.

Every input carries its **provenance**: `measured`, `estimated`, `assumed` or `unknown`. The Studio shows it, so an estimate is never read as a measurement.

## 2. Goals and non-goals

### Goals

- **A versioned, validated scenario** (`archwise-scenario` v1):
  - components: kind, capacity per replica, replicas, base latency, latency spread, availability, cache hit rate, queue drain rate, unit cost, region, failed;
  - connections, each with a **sync** or **async** intent;
  - traffic, the entry point, the retry policy and the seed;
  - a provenance for every numeric input.
- **Models:**
  - throughput and saturation, with drops;
  - critical-path latency (p50, p95, p99) over sync paths, from 2,000 seeded log-normal samples;
  - availability from series dependencies and replicated components;
  - retry amplification;
  - async queue backlog and the time to drain;
  - relative cost.
- **The envelope:**
  - the model version `archwise-sim-2` and the seed;
  - an input digest;
  - the formulas;
  - the assumptions;
  - the missing inputs, which are values left `unknown` and given a default;
  - the warnings;
  - the sensitivity drivers: the three inputs whose +10 % change moves the p95 latency, the served throughput or the availability the most.
- **Templates:**
  - baseline;
  - 10× growth;
  - dependency latency (+X ms on one component);
  - service failure;
  - datastore degradation (half the capacity, three times the latency);
  - regional outage (every component in one region fails);
  - retry storm (3 attempts with a 30 % failure rate).
- **Studio:**
  - a scenario editor with a template, a seed, and inputs with provenance badges;
  - a results dashboard;
  - overlays: utilization, drops and backlog on proposed nodes;
  - A/B comparison of envelopes;
  - an envelope export.
- **The exit gate:**
  - same inputs, version and seed give identical results;
  - property tests;
  - provenance in the UI;
  - documented limits.

### Non-goals

- Production traffic replay, measured telemetry and cloud billing.
- Discrete-event simulation of individual requests. The model is analytic, plus seeded sampling for latency percentiles.
- Cycles in the simulated topology. They are refused, as today.
- Simulating discovered components. Only proposed Sandbox components are simulated, as today, because discovered relations are not traffic.

## 3. Constraints

- **`@archwise/simulator` is pure TypeScript.** It depends on nothing, not even the domain package, and has no Node or browser API. The boundary rule `simulator-inward-only` enforces this.
- **No new runtime dependency.** The PRNG is mulberry32, inline.
- **Results are rounded to 6 significant decimals,** so equality is exact across platforms.
- **Limits:** 100 components, 300 connections, 1,000,000 rps and 120,000 ms.

## 4. Models (PR 8a)

**Load.**

- Load enters the entry point and splits equally across outgoing connections, as in v1.
- A cache forwards only its misses.
- **Retries** amplify the load a component receives from callers that retry. With a failure share `f` (drops over arrivals, at least the configured `failureRate`) and `attempts` = n, the amplification is `Σ_{k=0}^{n-1} f^k`. This needs a fixed point: two passes, because the amplification depends on drops.

**Throughput.** Each node serves `min(arrivals, capacity × replicas)`, and the rest is dropped. A failed node serves nothing. For every node, served plus dropped equals its arrivals.

**Latency.**

- Per node, the latency is `base × (1 + 2u²)`, where `u` is the utilization (served over capacity).
- Samples are log-normal, with σ equal to the spread (default 0.25) and the median at that latency.
- The critical path is the maximum, over sync paths from the entry point, of the sum of node latencies. Async edges end a sync path.
- The percentiles come from 2,000 samples of the critical-path sum, seeded.

**Availability.**

- A component with `replicas` copies has availability `1 − (1 − a)^replicas`.
- A request depends, in series, on the nodes of its sync paths.
- The availability is the product along the critical path.

**Queues.** For an async edge into a queue:

- the backlog grows by `max(0, arrivals − drainRate)` per second, reported per minute;
- the time to drain a one-minute backlog at normal load is reported.

**Cost.** The cost is `Σ replicas × unitCost`. It has no currency, and is a relative unit the user supplies.

**Sensitivity.** Each numeric input is perturbed by +10 % in turn, and the three that move the three key outputs the most are reported with their deltas.

## 5. Studio (PR 8b)

- **Simulation panel → Scenario editor.**
  - A template selector applies the template's changes.
  - A seed field.
  - Per component: capacity, replicas, latency and spread, availability, region and unit cost.
  - Every number has a provenance select (`measured`, `estimated`, `assumed`), and an empty value means `unknown`.
- **Results dashboard.**
  - Key numbers: served, dropped, the p50, p95 and p99 latency, the availability, the backlog and the cost.
  - Each key number is labelled with the provenance it depends on most weakly. A number that depends on any `unknown` input reads "estimated from defaults".
  - Warnings, the missing inputs, the drivers, and the formulas in a details element.
- **Overlays.** The existing canvas feedback is fed from the envelope: utilization, drops and backlog.
- **A/B.** The A and B snapshots store envelopes. The comparison shows the deltas of the key numbers. v1 snapshots stay readable and are compared with the v1 model, labelled.
- **Export.** "Export results" writes the scenario and the envelope as JSON. This is a separate file from the Sandbox export.

## 6. Tests

- **8a**
  - The determinism golden: a fixture scenario gives a stored envelope, and the same seed gives the same envelope.
  - Properties, over generated topologies:
    - served plus dropped equals arrivals at every node;
    - the exit throughput is at most the input amplified;
    - a higher base latency never lowers the p95;
    - more capacity never lowers the served load;
    - more replicas never lower availability;
    - more retries never lower load.
  - Each template.
  - Validation refusals.
  - Sensitivity ordering.
- **8b:** the editor's provenance, the dashboard labels, v1 snapshot compatibility, the export, and a smoke that applies the 10× template and checks a warning.

## 7. Exit-gate mapping

| Exit criterion | Evidence |
|---|---|
| Same inputs, version and seed produce identical results | the 8a golden and determinism tests |
| Property tests enforce monotonic and conservation expectations | the 8a property tests |
| The UI distinguishes unknown, assumed, estimated and measured values | the 8b provenance badges, the dashboard labels and tests |
| Documentation states limitations and never represents estimates as production guarantees | `docs/simulator.md`, `docs/simulation.md`, and the dashboard footer |

## 8. Calls made by Claude (owner may overturn)

- **The model is analytic, with seeded log-normal sampling only for latency percentiles,** not discrete-event simulation.
- **A critical path ends at an async edge;** queues are reported separately.
- **Retries are end to end:** clients resend a request that failed anywhere. The amplification `A = Σ f^k`, with `f = max(failure rate, dropped ÷ (incoming × A))`, is iterated to its fixed point and bounded by the attempts (decided in the 8a review; per-hop compounding broke the bound).
- **Availability is the product over every sync dependency** of the entry, not only the critical path (8a review: this is what makes it monotonic in replicas).
- **Latency percentiles take the slowest sync chain within each sample,** with a cache hit ending the chain. This makes them monotonic in every component's latency (8a review).
- **Templates keep `unknown` inputs `unknown` when they scale them,** and clamp to the limits.
- **Async connections must lead to a queue.**
- **Cost has no currency:** it is a relative unit the user supplies.
- **v1 snapshots stay readable** with the v1 model, labelled.
- **Sensitivity uses the analytic median latency,** not the sampled p95, so that 800 perturbations stay fast (decided during 8a).
- **A queue's drain time is the seconds to drain a one-minute burst at the spare drain rate,** and null when there is no spare.
- **The A/B snapshots and the canvas colours keep the v1 capacity model,** labelled in the docs. The scenario model compares the Sandbox with a template, side by side (decided during 8b, to keep A/B files compatible).
- **The simulator-only inputs and every input's provenance are saved with the Sandbox, outside its history,** like the A/B snapshots: undo does not change them.
- **The scenario model sits inside the Simulation panel,** collapsed, so the canvas keeps its space.
- **Two PRs:** 8a (the engine and templates) and 8b (the Studio).
