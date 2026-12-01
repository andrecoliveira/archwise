---
'@archwise/storage': patch
---

Two Archwise processes opening a new local store at the same moment no longer fail with "database is locked": switching the store to WAL mode and reading its schema version now retry while the other process holds the lock, for up to the usual 5-second wait.
