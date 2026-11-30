---
'@archwise/application': patch
'@archwise/storage': patch
'@archwise/server': patch
'@archwise/web': patch
'@archwise/cli': patch
---

Rescans are incremental. With the local store on, an analyzer reruns only for a repository whose input files changed; everything else reuses the cached result, which is reused only when the analyzer version, its declared inputs and every file's content hash match. Each recorded scan says which analyses reran and what changed against the previous revision, and the terminal prints both. The Studio tags added or changed components "Changed" and says what changed in Scan details. `--fresh` reanalyzes everything once. The store gains schema version 3 (backed up before upgrading).
