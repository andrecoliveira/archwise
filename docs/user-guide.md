# User guide

Archwise reads your repositories, draws their architecture with the evidence behind every claim, and gives you a Sandbox for proposing changes. It works on your machine. It never runs your code, never writes into your projects, and sends nothing anywhere unless you set up an AI provider and consent.

## Install and start

Requires Node.js 24 or 26 ([platforms](platforms.md)).

```sh
npm install -g archwise
archwise --serve --path /path/to/project
```

The Studio opens in your browser through a one-time local link. Stop it with Ctrl+C.

| Command | What it does |
|---|---|
| `archwise --serve --path DIR` | Open the Studio for one repository |
| `archwise --serve --repo A --repo B` | Several repositories as one workspace |
| `archwise --serve --workspace FILE` | Repositories listed in a reviewed `archwise.workspace` file (`--print-workspace` prints one for you to review and save) |
| `archwise --serve --watch` | Keep the Studio current while you edit: it rescans on file and branch changes |
| `archwise --serve --resume latest` | Continue your newest saved session |
| `archwise --sessions` | List the saved sessions for this project |
| `archwise --graph` / `--json` | The evidence-backed graph, or the inventory, as JSON |
| `--no-store`, `--fresh`, `--no-open`, `--no-ai` | Without the local store; reanalyze everything once; don't open a browser; turn AI off |

## Explore: what is really there

**Explore** shows the discovered architecture: frontends, services, datastores, queues, external systems, topics and jobs, and how they relate.
- **Inspector.** Select a component to see why Archwise believes it: the reasons in sentences, its confidence, and the evidence, with the cited lines on request.
- **Gaps.** What could not be analyzed is listed under **Scan notes**, never hidden.
- **Workspaces with several repositories.** **Across repositories** shows the relations between them. You can confirm or reject each one; your verdicts never change the evidence.

Details: [discovery](discovery.md), [graph and Sandbox](graph-and-sandbox.md).

## Sandbox: what you propose

**Sandbox** is where you design. The discovered graph never changes there.
- **Build.** Add components from the catalog, then connect them by dragging or clicking. Move one with Shift and an arrow key.
- **Mark discovered parts.** Mark them removed or renamed, and add notes: decisions, questions and risks.
- **History.** Every change is a step. Use Undo and Redo, checkpoints, and duplicate or discard.
- **Compare with the discovered graph** to see what your proposal changes: new or resolved single points of failure, cycles, and relations across repositories.
- **Rebase.** When the real graph changes, rebase your proposal onto it. Conflicts are shown, never resolved silently.
- **Export and import.** **Export JSON** writes a checksummed file you can share; **Import JSON** checks it before replacing anything.

Details: [sandbox persistence](sandbox-persistence.md), [sessions](sessions.md).

## Simulate: estimates, labelled as such

**Simulation & A/B comparison** has two parts:
- A quick capacity check with saved A and B snapshots.
- The **scenario model**, which gives latency percentiles, availability, retries, queue backlog and relative cost. Templates such as 10× growth, a slow dependency, a failing service or a regional outage appear beside your design.

Mark each input as measured, estimated or assumed. Every result says what it rests on, down to "estimated from defaults". These are estimates for comparing designs, never measurements or guarantees. Details: [simulation](simulation.md), [simulator](simulator.md).

## Practise: the offline interviewer

**Interview practice** asks one system-design question at a time (the reviewer mode only reviews):
- **Mode.** Interviewer, coach or reviewer, at three difficulties.
- **Hints.** Up to three per question.
- **Questions about your project.** Many cite what prompted them, such as "single point of failure Orders API".
- **The review** scores each topic from what your work shows, next to your own rating, and suggests one next practice.

It works with no network. Details: [AI coach](ai-coach.md).

## Optional AI

If you configure a local model or Claude ([how](ai-coach.md#configuring-optional-ai)), the Sandbox gains an **AI assistant**:
1. Choose the kinds of data to include.
2. **Preview** the exact text.
3. Consent for that provider and those kinds of data.
4. Ask.

Answers are marked "not verified", and every change the model proposes waits for **Accept**. Source code is never sent. Details: [security](security.md#remote-providers).

## Your data

Everything is kept in one local folder, never in your projects. For where it is, how to back it up, recover, upgrade and uninstall, see [operations](operations.md). If something goes wrong, see [troubleshooting](troubleshooting.md).
