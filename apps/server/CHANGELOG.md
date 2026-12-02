# @archwise/server

## 1.0.0

### Patch Changes

- d177b04: Optional AI groundwork, consent first.

  - **Contracts.** A provider-neutral `@archwise/ai` package.
  - **Server.** Local routes that send nothing until a provider is configured, you have previewed the exact text, and you have consented for that provider and every kind of data in it. The ask must also follow its preview within 10 minutes.
  - **Studio.** An **AI assistant** in the Sandbox that appears only when a provider is configured. It shows the preview, then streams the answer labelled "Model output — not verified". Each proposed change waits for **Accept**.
  - **Never sent.** Source and code excerpts.
  - **Turning it off.** **Turn off AI for this session** drops all consent.

  Provider adapters come in the next release.

- 133cbea: Rescans are incremental. With the local store on, an analyzer reruns only for a repository whose input files changed; everything else reuses the cached result, which is reused only when the analyzer version, its declared inputs and every file's content hash match. Each recorded scan says which analyses reran and what changed against the previous revision, and the terminal prints both. The Studio tags added or changed components "Changed" and says what changed in Scan details. `--fresh` reanalyzes everything once. The store gains schema version 3 (backed up before upgrading).
- 514a2c9: **Compare with the discovered graph**, in the Sandbox, explains a proposal in plain sentences from fixed rules. It says what the proposal adds, removes and renames, the cycles it introduces or breaks, the components that become or stop being single points of failure, and the relations between repositories it removes. **Scan details** now lists the **History** of revisions, each labelled from its scan, such as "1 changed · reanalyzed 1 of 7".
- 5c4c20b: Several repositories now connect. A call with a declared host or env name that matches nothing in its own repository resolves to a service in another one; a relative URL never does. The Studio's **Across repositories** panel lists each relation that crosses repositories with its status (confirmed by evidence, or inferred by a rule) and its reasons, plus ambiguous references, unresolved calls and topic names shared by several repositories. **Confirm** or **Reject** a relation there, or a component in the inspector. Your verdicts are kept in the local store (schema 4) apart from the discovered graph, survive rescans, and are listed when their subject disappears. `--print-workspace` prints a reviewed `archwise.workspace` file for the given roots.
- 3b783e6: Establish the private development workspace, contributor quality checks, safe fixture helpers and minimal CLI/server/web shells. Discovery, graph editing, simulation and coaching are not implemented.
- bc77219: Hardening:

  - **Server fix.** The local API no longer answers 500 when a rebase or rename request body is a JSON `null`, number or list. Fuzzing found it.
  - **Credentials.** The browser launcher no longer inherits AI provider keys from the environment.
  - **Threat-model review.** The release candidate has one, and seeded fuzzing now covers every analyzer, the schemas, the Sandbox log and imports, and the API's write routes.

- 68e5a6e: Large projects stay readable and fast. Above 300 components, All packages folds the libraries of each workspace folder into one box with merged relations; select it to list or show its libraries. The canvas renders only what is in view, and layouts are cached. On a 1,500-library workspace the Studio opens in well under a second. A "Skip to the architecture" link leads keyboard users past the top bar, and the browser checks now cover accessible names, visible focus and line styles in both themes. A live scan's progress no longer makes the Studio fall back to an empty graph.
- 80e2ead: `--serve` now opens the Studio right away and scans while you watch. The Studio shows live progress, then the packages as soon as they are found ("Packages found; analyzing files…"), then the full architecture when the analyzers finish. The server streams the scan as server-sent events at `/api/v1/events` (with `/api/v1/status` for the latest state), with the same session and origin protections as the rest of the API. Sessions are recorded for the complete graph only. `--resume` still scans first.
- 658b4f0: A Sandbox based on an older revision can now be **rebased onto the current graph**. Steps that still apply are kept, and each one that no longer does is listed with why, for you to keep as a question note, accept the new reality, or discard; nothing is decided for you. Exports are marked as a proposal, name their base revision and carry a sha256 checksum: a file changed after export is refused, and re-exporting gives the same bytes. In Sandbox, a band over the canvas says "Sandbox proposal · based on revision …", so screenshots keep that context.
- 2f5f2ec: When the local store cannot write (a full disk, for example), the API now answers `503 store-unavailable` instead of a generic error. The last good save stays intact, and the Studio says your changes are kept and will be saved on the next change. Performance budgets for startup, scanning, the store, diffs, Sandbox replay and the simulator are now checked in CI.
- 312d480: The Sandbox has a history. Every change is one step of a validated operation log, and the Sandbox shown is always the replay up to the current step. **Undo** and **Redo** (also `Ctrl/Cmd+Z` and `Shift+Ctrl/Cmd+Z`) move through it, **Save checkpoint** names a step to return to, and **Discard Sandbox** clears it after a confirmation in the page. **Duplicate** in Sessions copies a saved session. Exports are `archwise-sandbox` version 2, the history itself; version 1 files and sessions still open.
- 161cede: The protected loopback server of the Studio moved from the CLI into `@archwise/server`, behind a contract that depends only on the application and domain packages. Behaviour is unchanged; the CLI composes the server with the graph, the session service and an excerpt source.
- 99ed581: `--serve --watch` keeps the Studio current. Edits rescan after 400 ms of quiet, at most 5 s under constant churn, and never two scans at once. A branch switch rescans at once and marks evidence stale until it completes. A watcher error restarts watching once and rescans, and a second one stops watching with rescans still available. The Studio's watch bar can pause, resume, rescan, or rescan ignoring cached results. While you are in Sandbox, a new real graph waits until you return to Explore. Scan details now name each repository's branch, read from `.git/HEAD` without running `git`.
- Updated dependencies [133cbea]
- Updated dependencies [d81df75]
- Updated dependencies [514a2c9]
- Updated dependencies [5c4c20b]
- Updated dependencies [eb73a3d]
- Updated dependencies [3b783e6]
- Updated dependencies [a4eab10]
- Updated dependencies [b75d090]
- Updated dependencies [658b4f0]
- Updated dependencies [312d480]
- Updated dependencies [e707545]
- Updated dependencies [da5aecf]
- Updated dependencies [f1e1b1e]
- Updated dependencies [9033531]
- Updated dependencies [e727678]
- Updated dependencies [69a409e]
- Updated dependencies [99ed581]
  - @archwise/application@1.0.0
  - @archwise/domain@1.0.0
  - @archwise/ai@1.0.0
