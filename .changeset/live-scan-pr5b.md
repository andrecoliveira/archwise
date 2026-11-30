---
'@archwise/server': patch
'@archwise/cli': patch
'@archwise/web': patch
---

`--serve` now opens the Studio right away and scans while you watch. The Studio shows live progress, then the packages as soon as they are found ("Packages found; analyzing files…"), then the full architecture when the analyzers finish. The server streams the scan as server-sent events at `/api/v1/events` (with `/api/v1/status` for the latest state), with the same session and origin protections as the rest of the API. Sessions are recorded for the complete graph only. `--resume` still scans first.
