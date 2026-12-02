# @archwise/storage

## 1.0.0

### Patch Changes

- 133cbea: Rescans are incremental. With the local store on, an analyzer reruns only for a repository whose input files changed; everything else reuses the cached result, which is reused only when the analyzer version, its declared inputs and every file's content hash match. Each recorded scan says which analyses reran and what changed against the previous revision, and the terminal prints both. The Studio tags added or changed components "Changed" and says what changed in Scan details. `--fresh` reanalyzes everything once. The store gains schema version 3 (backed up before upgrading).
- 514a2c9: **Compare with the discovered graph**, in the Sandbox, explains a proposal in plain sentences from fixed rules. It says what the proposal adds, removes and renames, the cycles it introduces or breaks, the components that become or stop being single points of failure, and the relations between repositories it removes. **Scan details** now lists the **History** of revisions, each labelled from its scan, such as "1 changed · reanalyzed 1 of 7".
- 5c4c20b: Several repositories now connect. A call with a declared host or env name that matches nothing in its own repository resolves to a service in another one; a relative URL never does. The Studio's **Across repositories** panel lists each relation that crosses repositories with its status (confirmed by evidence, or inferred by a rule) and its reasons, plus ambiguous references, unresolved calls and topic names shared by several repositories. **Confirm** or **Reject** a relation there, or a component in the inspector. Your verdicts are kept in the local store (schema 4) apart from the discovered graph, survive rescans, and are listed when their subject disappears. `--print-workspace` prints a reviewed `archwise.workspace` file for the given roots.
- 658b4f0: A Sandbox based on an older revision can now be **rebased onto the current graph**. Steps that still apply are kept, and each one that no longer does is listed with why, for you to keep as a question note, accept the new reality, or discard; nothing is decided for you. Exports are marked as a proposal, name their base revision and carry a sha256 checksum: a file changed after export is refused, and re-exporting gives the same bytes. In Sandbox, a band over the canvas says "Sandbox proposal · based on revision …", so screenshots keep that context.
- e707545: Add the local session store. Discovered graphs are recorded as `archwise.graph` revisions in a SQLite store outside the project. The store has migrations, backups and corruption recovery. The CLI gains a protected session API, `--sessions` and `--no-store`. The Studio session UI follows separately.
- c51e81f: Two Archwise processes opening a new local store at the same moment no longer fail with "database is locked": switching the store to WAL mode and reading its schema version now retry while the other process holds the lock, for up to the usual 5-second wait.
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
  - @archwise/schemas@1.0.0
