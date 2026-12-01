# Performance and reliability budgets

Archwise measures before it optimizes. The budgets below run on every CI run (Phase 10b). The Studio's large-graph budget runs in the browser smoke workflow, which runs when the Studio, the server or the smoke changes.

## Budgets

`node scripts/bench-budgets.mjs` (or `pnpm bench:budgets` after `pnpm build`) generates a release-sized workspace:
- 300 packages, 40 of them services, each with 8 TypeScript sources of routes and calls;
- a Compose file;
- Dockerfiles;
- a Prisma schema.

Each scenario runs in its own process and reports its time and peak memory. The budgets live in `scripts/budgets.json`. Each is set at about 1.5 times the slowest CI runner (Windows for disk-bound scenarios) and 3 to 5 times a 2026 laptop. In CI (`--ci`), a scenario fails only beyond **2× its budget**, so shared runners do not flake. The startup scenario gives up at 4× its budget, so a CI job never hangs, and a scan whose memory probe reports nothing fails.

| Scenario | What it measures | Budget | 2026 laptop | Slowest CI runner (2026-12-01) |
|---|---|---|---|---|
| `startup` | `archwise --serve` from launch to a complete first graph served at `/api/v1/status` | 5 s | 1.2 s | 3.2 s (Windows) |
| `scan` | `archwise --graph` on the workspace: inventory, every analyzer and the revision | 5 s, 512 MiB peak | 1.1 s, 232 MiB | 3.1 s (Windows), 232 MiB (macOS) |
| `store` | Open the SQLite store and save 50 Sandboxes | 400 ms | 9 ms | 235 ms (Windows) |
| `diff` | Compare two 1,500-component graphs | 50 ms | 8 ms | 15 ms (Windows) |
| `replay` | Replay a 2,000-operation Sandbox log (the maximum) | 150 ms | 35 ms | 90 ms (macOS) |
| `simulate` | One scenario-model run of 100 components, with sensitivity | 300 ms | 70 ms | 196 ms (macOS) |

The Studio's own budget for large graphs is checked by the browser smoke: 1,500 libraries and 4,000 dependencies, the first view under 5 s and a selection under 500 ms. See [Architecture](architecture.md) (Large graphs).

To change a budget, change `scripts/budgets.json` in a pull request that says why. Raising a budget needs a measurement, not a guess.

## Reliability

Each failure keeps the user's data and says what to do. **Tested** rows are backed by a test. **By design** rows rest on how the component works, with no test of their own.

| Failure | Behaviour | Evidence |
|---|---|---|
| The store cannot write (a full disk, a lock held past the busy timeout, a failing device) | **Tested.**<ul><li>A SQLite failure (`ERR_SQLITE_ERROR`) on a session or attestation route answers `503 {"error":"store-unavailable"}`, with one terminal line naming the SQLite code and no path.</li><li>A programming error is still a 500.</li><li>The Studio says "Not saved — the local store could not write (is the disk full, or another program holding it?). Your changes stay here; retrying on next change." and saves on the next change.</li></ul> | `apps/cli/tests/reliability.test.ts` (an injected failing store: the last good save stays readable and saving resumes), `apps/web/src/autosave.test.ts` |
| A corrupt database | **Tested.** It is moved aside with its WAL and shared-memory files, nothing deleted, and a fresh store starts | `packages/storage/tests/lifecycle.test.ts` |
| An interrupted or failing migration | **Tested.** It rolls back and leaves the file unchanged. A backup is written before any migration. | The same file |
| A store from a newer Archwise | **Tested** (the refusal). It is refused untouched: the CLI exits with code 2 and says to upgrade, or to run with `--no-store`. | `packages/storage/tests/lifecycle.test.ts` |
| Concurrent processes | **Tested.** WAL mode with a busy timeout. Parallel first opens and interleaved writes succeed. | The same file |
| A corrupt analysis-cache row | **Tested.** It reads as a miss, and the analysis runs again | `packages/storage/tests/analysis-cache.test.ts` |
| A port collision | **By design.** It cannot happen: the server binds a free loopback port chosen by the system (port 0). | `local-server.ts` |
| A stale process holding the store | **By design.** It is just another WAL reader or writer, so a second Archwise process works alongside it. A lock held past the busy timeout is the 503 row above. | The concurrency tests above |
| A crash during an autosave | **By design.** SQLite commits each save in one transaction, so the previous save survives. The browser still holds the change and saves it on the next one. | The atomicity of SQLite transactions; the autosave tests |
| A data directory that is a file, or unwritable | **Tested.** Reported as `unwritable`: the CLI exits with code 2 and says to fix the permissions or set `ARCHWISE_DATA_DIR`. | `packages/storage/tests/lifecycle.test.ts` |
