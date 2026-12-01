# After 1.0: ideas, not commitments

> **This is not a plan of record.** It lists directions the 1.0 work pointed to. None is scheduled, and each would get a design spec before work starts. The shipped behaviour of 1.0 is described in the rest of the documentation.

- **Analysis**
  - **More ecosystems.** Python, Go and Java/Kotlin manifests and sources, as analyzers ([writing an analyzer](analyzer-authoring.md)).
  - **Deeper infrastructure.** Terraform and Helm values, read as data.
  - **Parser isolation.** Run analyzers in workers with memory limits (threat-model F-1).
- **Studio**
  - **Server-side filtering** for very large graphs.
  - **Screen-reader passes** and Firefox and Safari checks folded into the routine (the owner actions of Phase 10).
- **Simulator**
  - **Richer inputs:** payload size, read/write mix, concurrency limits, percentile ranges per component.
  - **Regional topology** beyond a label.
- **Interviewer and AI**
  - **Time boxes and role levels** in interview practice.
  - **The OS credential store** for AI keys.
  - **Code excerpts** in AI context, behind their own consent and redaction. They are never sent in 1.0.
- **Distribution**
  - **Standalone binaries**, so no Node.js install is needed.
  - **A smaller install:** load the AI SDK only when it is configured.
