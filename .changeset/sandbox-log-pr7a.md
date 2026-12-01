---
'@archwise/domain': patch
'@archwise/application': patch
'@archwise/server': patch
'@archwise/web': patch
---

The Sandbox has a history. Every change is one step of a validated operation log, and the Sandbox shown is always the replay up to the current step. **Undo** and **Redo** (also `Ctrl/Cmd+Z` and `Shift+Ctrl/Cmd+Z`) move through it, **Save checkpoint** names a step to return to, and **Discard Sandbox** clears it after a confirmation in the page. **Duplicate** in Sessions copies a saved session. Exports are `archwise-sandbox` version 2, the history itself; version 1 files and sessions still open.
