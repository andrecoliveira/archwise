# Simulation Engine — deterministic Sandbox model

This increment provides a **local-only teaching simulation**, not a production observability or benchmarking tool.

## How to try it

1. Build and launch the Architecture Studio by following [Alpha testing](alpha-testing.md).
2. Switch to **Sandbox**.
3. Add hypothetical nodes (Service, Cache, Database or Queue). Give each one a name.
4. Drag connections **between proposed nodes**, from the upstream output handle to the downstream input handle.
5. Open **Simulation & A/B comparison** below the canvas.
6. Set the incoming requests per second, select an entry component, and configure capacity and baseline latency for each node.
7. Optionally set a cache-hit rate or simulate a component failure.
8. Review modeled throughput, dropped requests and utilization, then expand **Model assumptions and limitations**.

The model recalculates immediately when topology or inputs change. No source files are modified. Sandbox inputs are saved with the session in the local store; see [Sandbox persistence](sandbox-persistence.md).

## The scenario model (Phase 8)

Inside **Simulation & A/B comparison**, open **Scenario model: latency, availability, retries, queues and cost**. It runs the same Sandbox through `@archwise/simulator` (model `archwise-sim-2`):

- **Template.** Baseline, 10× growth, dependency latency (pick the component), service failure (pick the component), datastore degradation, regional outage (pick a region set on components), or retry storm. A template adds a column next to the current results, with its own warnings.
- **Seed, retry attempts and failure rate.** The same seed always gives the same percentiles.
- **Inputs and where they come from.** Mark each value **measured**, **estimated** or **assumed**.
  - A value you never set is **unknown**: the model uses a documented default and lists it under missing inputs.
  - Capacity, latency and hit rate count as set once you change them in the component's properties; until then the list says "unknown (default)", even though the properties panel shows the default number.
  - Incoming traffic is unknown until you mark it.
  - A component that cannot scale runs one replica by design.
  - Settings of a removed component are dropped.
  - Availability, latency spread, unit cost, a queue's drain rate and a region are set here.
  - Capacity, replicas, latency and hit rate stay in the component inspector.
- **Results.**
  - Served and dropped requests per second.
  - The p50, p95 and p99 latency, from 2,000 seeded samples of the slowest sync chain.
  - Availability, over every sync dependency.
  - Queue backlog, and relative cost in your own unit.
  - Each result names its **basis**, the weakest provenance it rests on: "from measured inputs", "from estimated inputs", "from assumptions", or "estimated from defaults" when any input behind it is unknown.
- **Warnings, the inputs the results are most sensitive to, and the formulas, assumptions and missing inputs.** **Export results** saves the scenario and its envelope (and the template's) as `archwise-simulation.json`, a file separate from the Sandbox export.

Connections drawn with the **ASYNC** intent into a queue are asynchronous: they hand load to the queue and end the latency path. Every other connection waits for the answer.

### Limits

These are estimates for comparing designs. They are **not measurements, forecasts or guarantees**, and the dashboard says so.

- The model is analytic, plus seeded sampling for latency.
- It has no traffic replay, no measured telemetry, no autoscaling, no backpressure between hops, and no cloud billing.
- Failures are independent unless a template says otherwise.
- The A/B snapshots above still use the capacity-only model (`deterministic-capacity-v1`) and are labelled as such.
- The canvas colours come from that model too.

See [Simulator](simulator.md) for the formulas.

## Model contract

Only nodes with IDs prefixed `sandbox-` participate. Connections to discovered package nodes are explicitly **excluded** and reported in the UI. All other validation rejects cycles, duplicate links, unknown nodes, non-finite inputs and oversized scenarios (100 nodes, 300 connections).

The model supports a directed acyclic graph (DAG):

- At each node, `servedRps = min(incomingRps, capacityRps)`, and `droppedRps = incomingRps - servedRps`.
- Failed nodes have zero capacity. Baseline latency is multiplied by `1 + 2 × utilization²` for a **per-node approximation**, not end-to-end latency.
- Outgoing traffic is split evenly between a node's modeled downstream links. This is a routing assumption, not a detected load-balancing algorithm.
- Cache hits terminate locally, while cache misses continue toward downstream components.
- Output is the sum of request throughput completing at terminal nodes or on cache hits.
- A Queue node currently uses the same capacity/drop model as other components. **Buffering, retries, queue depth and worker semantics are not implemented**.

## Why this cannot be interpreted as production data

Project `package.json` dependencies cannot reveal network requests, application traffic, service capacity or failure rates. The simulation uses **only manually proposed topology and values**; its results are reproducible estimates under the listed assumptions.

This initial simulation does not include fan-out duplication, propagation delays, independent distributions, burst traffic, backpressure, autoscaling, retries or measured real-world SLOs.

## Testing

`apps/web/src/simulation.test.ts` includes deterministic regressions for throughput propagation, capacity limits, cache hit behavior, failure, cyclic topology and source-isolation rules.

Run `pnpm check` for all repository validation. This PR must also pass visual interaction testing in a real browser before merging.
