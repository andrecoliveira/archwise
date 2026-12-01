---
'@archwise/simulator': minor
'@archwise/domain': patch
---

New `@archwise/simulator`: a deterministic, dependency-free simulator for Sandbox proposals. A scenario names each input's provenance (measured, estimated, assumed or unknown). The engine reports throughput and drops, seeded p50/p95/p99 latency of the critical path, availability from replicas, retry amplification, queue backlog and drain time, and relative cost, with its formulas, assumptions, missing inputs, warnings and the inputs the results are most sensitive to. Templates cover baseline, 10× growth, dependency latency, service failure, datastore degradation, regional outage and retry storm. The same inputs, version and seed always give the same result.
