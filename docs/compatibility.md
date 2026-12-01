# Compatibility and the release-candidate freeze

From the release candidate (Phase 10c), these are Archwise's **public contracts**. A change that breaks one needs a new version and a migration path, under the deprecation policy below. Anything not listed here is internal and may change without notice. That covers package APIs, the Studio's markup and internal store tables.

## Command line

| Contract | Frozen form |
|---|---|
| Flags | `--path`, `--repo` (repeatable), `--workspace FILE`, `--json`, `--graph`, `--sessions`, `--print-workspace`, `--serve`, `--no-open`, `--watch`, `--no-store`, `--resume latest\|SESSION_ID`, `--fresh`, `--no-ai`, `--help`, `--version`; the combinations `--help` lists |
| Exit codes | <ul><li>`0`: success.</li><li>`1`: the workspace could not be inspected, or `--sessions` with the data directory inside the project.</li><li>`2`: a usage error; a missing or invalid root or workspace file; an unknown `--resume` session; or a store refused (newer schema, failed upgrade, unwritable).</li><li>`130`: cancelled (Ctrl+C).</li></ul> |
| Environment | `ARCHWISE_DATA_DIR`. For optional AI: `ARCHWISE_AI_PROVIDER`, `ARCHWISE_AI_MODEL`, `ARCHWISE_AI_BASE_URL`, `ARCHWISE_AI_API_KEY`, `ANTHROPIC_API_KEY`. |
| Output | `--graph` writes an `archwise.graph` v1 revision. `--json` writes the inventory summary. `--print-workspace` writes an `archwise.workspace` v1 file. |

## Files and formats

| Format | Version | Readers accept |
|---|---|---|
| `archwise.graph` (graph revision) | 1 | v1 |
| `archwise.workspace` (repositories of a workspace) | 1 | v1 |
| `archwise-sandbox` (Sandbox export) | 2 (operation history, checksum) | v1 (converted to a one-step history) and v2 |
| `archwise-scenario` (simulator input) | 1 | v1 |
| `archwise-simulation-results` (Export results) | 1 | Written only; Archwise does not read it back |
| `archwise-interview` (inside a Sandbox) | 1 | v1; an unreadable interview is dropped and the Sandbox still opens |
| The Studio view of a graph | 2 | v1, converted on read |
| The local store (`archwise.db`, SQLite) | Schema 4 | Schemas 1–4, migrated on open with a backup first. A newer schema is refused untouched. |

A reader never guesses at an unknown future version: it refuses with a message, and nothing is replaced.

## Local API (`/api/v1`)

The API is loopback-only and serves the Studio. It is versioned so that scripts written against it can rely on it. The frozen routes are:
- the graph, scan, changes, status, health and events routes;
- the evidence excerpt;
- the sessions and revisions routes (see [Sessions](sessions.md));
- attestations;
- the watch controls;
- the AI routes (see [Security](security.md#remote-providers)).

Error bodies are `{"error": "…"}`. The status code is the contract. The `error` text is a human message and may change, **except** for these stable codes, which scripts may rely on:
- `not-found`, `invalid-sandbox`, `invalid-label`, `invalid-attestation`, `too-large` and `stale-base` (session and attestation results);
- `store-unavailable` (the store cannot write).

AI routes add a stable `kind`: `unconfigured`, `disabled`, `refused-consent`, `stale-preview` or `sensitive-message`. A failed AI stream ends with an `error` event carrying one of the `AiError` kinds.

New fields may be added to responses. Fields, stable codes and kinds are not removed or renamed within `/api/v1`.

## Deprecation policy

- A breaking change to a contract above gets a **new version**, such as `/api/v2` or `archwise-sandbox` v3. The old version stays readable for at least **one minor release** after the new one ships, and the changelog says so.
- Files are migrated forward on read, never in place without a backup. A store upgrade always writes a backup first and keeps the three newest.
- Archwise does not read data written by a *newer* version. It refuses with a clear message instead.
- Deprecations are listed in the changelog (Changesets) and in this file.

### Currently deprecated

- **`archwise-sandbox` v1 exports.** Still imported (as a one-step history). They will stay importable through 1.x.
