---
'@archwise/application': patch
'@archwise/discovery': patch
'@archwise/server': patch
'@archwise/web': patch
'@archwise/cli': patch
---

`--serve --watch` keeps the Studio current. Edits rescan after 400 ms of quiet, at most 5 s under constant churn, and never two scans at once. A branch switch rescans at once and marks evidence stale until it completes. A watcher error restarts watching once and rescans, and a second one stops watching with rescans still available. The Studio's watch bar can pause, resume, rescan, or rescan ignoring cached results. While you are in Sandbox, a new real graph waits until you return to Explore. Scan details now name each repository's branch, read from `.git/HEAD` without running `git`.
