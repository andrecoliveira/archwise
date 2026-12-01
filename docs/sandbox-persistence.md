# Block 8 — Local Sandbox persistence and versioned JSON

Archwise persists **only hypothetical Sandbox content**, as a versioned JSON document. It is autosaved to the current session in the local store outside your project (see [Sessions](sessions.md)). Discovery and source code remain untouched.

## Using the feature

1. Run the [local Alpha](alpha-testing.md), open the Architecture Studio and enter **Sandbox**.
2. Add proposed components, set their capacities and other simulation values, connect proposed nodes and optionally save scenarios A and B.
3. Changes are saved automatically to the current session in the local store. A page reload restores them, and later launches can resume the session from **Sessions** or with `--resume`. Browser `localStorage` is no longer used.
4. Every change is one step of the Sandbox **history** (Phase 7). A drag is one step, recorded when you drop the component. **Undo** and **Redo**, in the toolbar or with `Ctrl/Cmd+Z` and `Shift+Ctrl/Cmd+Z` (or `Ctrl+Y`) while the canvas has focus, move through it. The toolbar shows "Step N of M".
   - **Refused changes.** A change the history refuses is undone at once with a message, so a saved session always opens again. Examples are an empty name and credential-like text.
   - **Long histories.** A history near its limits (2,000 operations, about 200 KiB) merges its older steps into one and says so. Saving never stops, but checkpoints before the merge are gone.
   - **Save checkpoint** names the current step, and **Go to checkpoint** returns to one.
   - **Discard Sandbox** empties the Sandbox and its history after you confirm in the page; the A/B snapshots stay.
   - **Duplicate**, in Sessions, copies a saved session.
5. **Propose changes to what was discovered** (Phase 7b).
   - **Show the discovered graph** places the discovered components left of your proposal, fixed and unconnectable.
   - Select one, in the canvas or the component list, to **Mark removed**, **Restore** or rename it in this proposal. A discovered relation can be marked removed too.
   - **Notes** records a decision, question or risk about the selection or the whole Sandbox.
   - Removed items are struck through, faded and tagged "Removed in Sandbox"; renamed ones are tagged "Renamed in Sandbox"; proposed cards have a dotted outline and a "Proposed" tag. **Legend** lists every state.
   - All of these are steps of the history (undo applies), and the real graph never changes.
   - **Compare with the discovered graph** (Phase 7c) explains the proposal in sentences built from fixed rules: what it adds, removes and renames, the cycles it introduces or breaks, the components that become or stop being single points of failure, and the relations between repositories it removes. Latency and cost come from the simulator, not the comparison.
6. **Rebase** (Phase 7d). A session based on an older revision opens on that revision, with the notice "Architecture changed since this session started". **Rebase onto the current graph** replays the proposal over the current graph.
   - Steps that still apply are kept.
   - Each step that no longer applies is listed with why. Its discovered target may be gone, or its ID may now be taken.
   - For each one choose **Keep proposal**, which keeps it as a question note; **Accept reality**, which drops it; or **Discard operation**, which drops it with a note. **Finish rebase** stays disabled until every step has a choice.
   - The rebased session moves onto the current revision, as a single history step. Its earlier steps, redo steps and checkpoints are replaced; use **Duplicate** in Sessions first to keep a copy. A/B snapshots are kept as they were.
   - A rebase uses the latest saved Sandbox, and is refused if the graph changes again before it finishes. Plan it again.
7. **The canvas always says what it shows.** In Sandbox, a band over the canvas reads "Sandbox proposal · based on revision … · not the discovered graph", so screenshots keep the proposal's status.
8. Select **Export JSON** to download `archwise-sandbox.json`. It contains the history: each step's operations on proposed node IDs, names, types, approximate canvas positions, proposed-to-proposed connections and simulation parameters. It also holds the discovered components and relations marked removed or renamed (by their view IDs), and the notes. It also holds the scenario model's settings (Phase 8): the seed, the retry policy, simulator-only inputs and every input's provenance. These are saved and exported with the Sandbox but are not steps of its history, so undo does not change them. The offline interview (Phase 9a) is saved the same way, as `interview`:
- the mode and difficulty;
- the questions asked, the answers (each at most 2,000 characters; an answer that looks like a credential or a home-folder path is refused before it is saved);
- the hints revealed and the self-ratings.

An interview that no longer reads is dropped, and the Sandbox still opens. An imported answer that looks like a credential or a home-folder path is blanked, so it can never block an export. The answers stay well inside the history's size budget (48 KiB in all). **Discard** clears the interview with the rest of the Sandbox.

The history also holds the current step, the checkpoints and the saved A/B snapshots.
9. Select **Import JSON** to choose the file. An export carries `status: "proposal"`, its `baseRevisionId` and a `sha256` checksum of everything else (canonical JSON). A file changed after export, or one whose checksum was removed, is refused before anything is replaced. The checksum guards against accidental edits, not deliberate forgery. Exports never carry a home-folder path or credential-like text, and re-exporting an imported file gives the same bytes. Files exported before Phase 7 (`archwise-sandbox` version 1) are still accepted; they become a one-step history. The import validates format, version, project signature, IDs, bounds, numeric values and simulated topology *before replacing the current Sandbox*. If validation fails, nothing is replaced.
10. **Clear canvas** clears current hypothetical components and simulation inputs but intentionally retains saved A/B snapshots for later comparison. Use **Clear snapshots** in the Simulation panel to clear those too.

## Safety and limitations

- Everything stays local. No cloud account, remote API or source modification is involved.
- **The format (version 2)** is `{ format: "archwise-sandbox", version: 2, projectSignature, edits: [{ operations }], cursor, checkpoints, scenarios }`.
  - The operations are the closed list of the `@archwise/domain` operation log: proposed nodes and links, simulation assumptions, and (from Phase 7b) discovered elements marked removed or renamed and annotations.
  - The Sandbox is always the replay of `edits` up to `cursor`. Every operation is validated before anything is replaced.
  - At most 2,000 operations.
- **Version 1** (`{ format, version: 1, projectSignature, nodes, connections, draft }`) is read and migrated, never written.
- The project signature is a deterministic, non-cryptographic identifier from the evidence-backed package graph. It is not a source-code hash. An imported file from a different discovered graph is rejected.
- If two projects have identical discovered package graphs, a Sandbox file exported from one can be imported into the other. Empty-discovery projects share a generic scratchpad signature. Saved sessions are kept per project root, so they never mix.
- The imported file must be 256 KiB or less. Maximums: 100 proposed nodes and 300 proposed connections.
- Only proposed-to-proposed links are stored in this format. Visual links from proposed to discovered package nodes remain transient, because package dependencies are not runtime network traffic.
- Snapshot A/B comparisons are educational model estimates, never observed production metrics.
- The local store can be disabled (`--no-store`) or deleted by the user; an exported JSON file is the portable backup.
- Automated tests verify round trips and reject malformed, oversized, foreign-project, cyclic and invalid files. The real-browser smoke test covers autosave, reload, export download and import (see [Browser QA](browser-qa.md)).

## Testing

```bash
pnpm check
node apps/cli/dist/bin.js --serve --path /absolute/path/to/project
```

Then create an A/B comparison, refresh the browser, and confirm it is restored. Export it, reset the Sandbox, import the file and confirm the numbers match. Try an invalid or unrelated project file and verify the current Sandbox is preserved.
