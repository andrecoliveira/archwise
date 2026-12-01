# Migrating to 1.0

For anyone who ran Archwise from a repository build during the alpha and release-candidate phases.

## Install

1.0 is an npm package (`npm install -g archwise`), not a repository build. Running from a clone still works the same way for contributors. It needs **Node.js 24 or 26**.

## Your data

- **The local store** upgrades on first open, after a backup: schema 1–3 to 4, adding attestations. Nothing you saved is lost. The backup sits beside the store as `archwise.db.backup-v<old>-<time>`, and the three newest are kept. Details: [operations](operations.md#upgrade-and-downgrade).
- **Sessions.** Earlier sessions resume. A project whose analyzers find more than before records one new revision, and a resumed session shows the "Architecture changed" notice until you rebase it or start a new session.
- **Sandbox exports.**
  - Version 1 files (before the Phase 7 history) still import, as a one-step history.
  - Version 2 files carry a checksum. A file edited after export is refused.
- **Interview state** is saved with the Sandbox (`interview`). An unreadable one is dropped, and the Sandbox still opens.

## Behaviour that changed

- **Explore's sidebar** no longer has the old offline coach questions. **Interview practice** in the Sandbox replaces them.
- **Simulation** has the scenario model beside the capacity check. The A/B snapshots keep the capacity-only model.
- **Keyboard.** Shift and an arrow key move the selected Sandbox component. Plain arrows still pan.
- **Store failures.** When the store cannot write, the API answers 503 `store-unavailable`, and the Studio says your change is kept.
- **Ctrl+C** now closes the store cleanly, so `archwise.db` alone is a complete backup.
- **Optional AI** is new and off by default ([AI coach](ai-coach.md#configuring-optional-ai)).

## Contracts

From 1.0, the formats, the API and the command line in [compatibility](compatibility.md) are frozen under its deprecation policy.
