---
'@archwise/server': patch
'@archwise/web': patch
---

When the local store cannot write (a full disk, for example), the API now answers `503 store-unavailable` instead of a generic error. The last good save stays intact, and the Studio says your changes are kept and will be saved on the next change. Performance budgets for startup, scanning, the store, diffs, Sandbox replay and the simulator are now checked in CI.
