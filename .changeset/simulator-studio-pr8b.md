---
'@archwise/web': patch
---

The Sandbox has a **scenario model**, inside Simulation & A/B comparison. It reports latency percentiles, availability, retries, queue backlog and relative cost for your proposal, and can apply a template (10× growth, a dependency's latency, a service failure, datastore degradation, a regional outage or a retry storm) beside the current results. Mark each input as measured, estimated or assumed; an empty value is unknown and uses a listed default. Every result says what it rests on, down to "estimated from defaults". The panel also shows warnings, the most sensitive inputs, the formulas, and **Export results**. These are estimates for comparing designs, never measurements or guarantees.
