# Operations: data, backup, recovery, upgrade and uninstall

Everything Archwise keeps is local. It never writes inside an analyzed project.

## Where data lives

| Platform | Directory |
|---|---|
| macOS | `~/Library/Application Support/Archwise` |
| Linux | `$XDG_DATA_HOME/archwise`, or `~/.local/share/archwise` |
| Windows | `%LOCALAPPDATA%\Archwise` |

`ARCHWISE_DATA_DIR` overrides it. A data directory inside an analyzed project is refused for that run, and nothing is written in the project.

The directory holds:
- `archwise.db`, the SQLite store, with its `-wal` and `-shm` companions while Archwise runs;
- `archwise.db.backup-v<old>-<time>`, kept from store upgrades (the three newest);
- `archwise.db.corrupt-<time>`, a quarantined file, if one was ever found.

What the store holds, and what it never holds, is listed in [Sessions](sessions.md#what-is-stored-and-where) and [Security](security.md#local-store).

Nothing else is kept on disk. Sandbox exports and simulation results are files you save yourself. Optional AI keeps consent in memory only, and its credentials stay in your environment. The browser keeps two Studio preferences in its local storage for the Studio's page: the theme (`archwise.theme`) and the component style per view (`archwise.nodeStyle.<view>`).

## Back up and restore

- **Back up:**
  1. Stop every `archwise --serve` with Ctrl+C. Closing folds the write-ahead log into `archwise.db`; a test checks that no `-wal` is left.
  2. Copy `archwise.db`.

  If a process may still be running, or was killed rather than stopped, copy `archwise.db`, `archwise.db-wal` and `archwise.db-shm` together. Or, with the SQLite shell, run `sqlite3 archwise.db ".backup backup.db"`, which is safe while Archwise runs.
- **Restore:** stop Archwise, delete any `-wal` and `-shm` files, then put back the backup: `archwise.db` alone, or all three files if that is what you copied.
- **Per Sandbox:** **Export JSON** in the Studio writes a checksummed, self-contained file that any Archwise of the same or a newer version imports.

## Recovery

Each failure, what Archwise does, and what you do:

| Failure | Archwise | You |
|---|---|---|
| The store file is corrupt | Moves it (and its companions) aside as `archwise.db.corrupt-<time>` and starts a fresh store | Keep the quarantined file for support, or delete it |
| A store upgrade fails | Rolls back, keeps the backup, exits with code 2 | Report it; meanwhile run with `--no-store`, or restore the backup with the previous version |
| A store from a newer Archwise | Refuses it untouched, exits with code 2 | Upgrade Archwise, or use `--no-store` |
| The data directory is not writable | Exits with code 2 | Fix the permissions, or set `ARCHWISE_DATA_DIR` |
| The disk fills during a session | Saves answer `503`. The Studio keeps your changes and saves them on the next change. | Free space; the next change saves |
| A crash or a killed process | SQLite keeps the last committed save | Restart; the session resumes from the last save |

More detail, with evidence: [Performance and reliability](performance.md#reliability).

## Upgrade and downgrade

- **Upgrade.** Install the new version and run it. The store migrates on first open, after writing a backup. Sandbox exports from older versions keep importing; see [Compatibility](compatibility.md).
- **Downgrade.** An older Archwise refuses a store a newer one has upgraded, and changes nothing. To go back, keep the newer store aside and restore the backup the upgrade wrote (`archwise.db.backup-v<old>-<time>`). Sessions saved after that upgrade are lost. Export the Sandboxes you need first: a Sandbox export can be imported by any version that reads its format.
- **Schema versions.**

  | Store schema | Added in |
  |---|---|
  | 1 | Workspaces, revisions and sessions |
  | 2 | Scans |
  | 3 | Analyzer cache (Phase 6) |
  | 4 | Attestations (Phase 6) |

  A version reads every schema up to its own.

## Uninstall

1. Stop any running `archwise --serve`.
2. Remove the program (`npm uninstall -g archwise` once packages are published, which is Phase 11).
3. Delete the data directory above to remove every saved session, revision and cache. Archwise has no registry entries, services or caches elsewhere. The browser's two Studio preferences go when you clear that site's data in the browser.
