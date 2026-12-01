---
'@archwise/application': patch
'@archwise/storage': patch
'@archwise/server': patch
'@archwise/web': patch
'@archwise/cli': patch
---

Several repositories now connect. A call with a declared host or env name that matches nothing in its own repository resolves to a service in another one; a relative URL never does. The Studio's **Across repositories** panel lists each relation that crosses repositories with its status (confirmed by evidence, or inferred by a rule) and its reasons, plus ambiguous references, unresolved calls and topic names shared by several repositories. **Confirm** or **Reject** a relation there, or a component in the inspector. Your verdicts are kept in the local store (schema 4) apart from the discovered graph, survive rescans, and are listed when their subject disappears. `--print-workspace` prints a reviewed `archwise.workspace` file for the given roots.
