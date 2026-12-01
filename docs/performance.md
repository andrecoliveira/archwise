# Performance and reliability budgets

Archwise measures before it optimizes. These budgets are checked on every CI run (Phase 10b).

## Budgets

`node scripts/bench-budgets.mjs` (or `pnpm bench:budgets` after `pnpm build`) generates a release-sized workspace:
- 300 packages, 40 of them services, each with 8 TypeScript sources of routes and calls;
- a Compose file;
- Dockerfiles;
- a Prisma schema.

Each scenario runs in its own process and reports its time and peak memory. The budgets live in `scripts/budgets.json`. In CI (`--ci`), a scenario fails only beyond **2× its budget**, so shared runners do not flake.

| Scenario | What it measures | Budget | Measured (2026 laptop) |
|---|---|---|---|
| `startup` | `archwise --serve` from launch to a complete first graph served at `/api/v1/status` | 5 s | 1.1 s |
| `scan` | `archwise --graph` on the workspace: inventory, every analyzer and the revision | 5 s, 512 MiB peak | 1.1 s, 232 MiB |
| `store` | Open the SQLite store and save 50 Sandboxes | 1 s | 14 ms |
| `diff` | Compare two 1,500-component graphs | 200 ms | 8 ms |
| `replay` | Replay a 2,000-operation Sandbox log (the maximum) | 300 ms | 36 ms |
| `simulate` | One scenario-model run of 100 components, with sensitivity | 500 ms | 71 ms |

The Studio's own budget for large graphs is checked by the browser smoke: 1,500 libraries and 4,000 dependencies, the first view under 5 s and a selection under 500 ms. See [Architecture](architecture.md) (Large graphs).

To change a budget, change `scripts/budgets.json` in a pull request that says why. Raising a budget needs a measurement, not a guess.

## Reliability

Each failure keeps the user's data and says what to do.

| Failure | Behaviour | Evidence |
|---|---|---|
| The store cannot write (a full disk, a lock held past the busy timeout, a failing device) | The API answers `503 {"error":"store-unavailable"}`, never a 500, and the last good save stays intact. The Studio says "Not saved — the local store could not write (is the disk full?). Your changes stay here; retrying on next change." and saves on the next change. | `apps/cli/tests/reliability.test.ts`, `apps/web/src/autosave.test.ts` |
| A corrupt database | It is moved aside with its WAL and shared-memory files, nothing deleted, and a fresh store starts | `packages/storage/tests/sqlite-store.test.ts` |
| An interrupted or failing migration | It rolls back and leaves the file unchanged. A backup is written before any migration. | The same file |
| A store from a newer Archwise | It is refused untouched. The Studio runs without persistence and says so. | The same file |
| A locked database, or concurrent processes | WAL mode with a busy timeout. Parallel first opens and interleaved writes succeed. | The same file |
| A corrupt analysis-cache row | It reads as a miss, and the analysis runs again | `packages/storage/tests/analysis-cache.test.ts` |
| A port collision | It cannot happen: the server binds a free loopback port chosen by the system | `local-server.ts` |
| A stale process holding the store | It is just another WAL reader or writer; a second Archwise process works alongside it | The concurrency tests above |
| A crash during an autosave | SQLite commits each save in one transaction, so the previous save survives. The browser still holds the change and saves it on the next one. | The atomicity of SQLite transactions, plus the autosave tests |
| A data directory that is a file, or unwritable | Reported as `unwritable`. The Studio runs without persistence. | `packages/storage/tests/sqlite-store.test.ts` |
