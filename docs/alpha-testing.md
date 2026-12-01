# Archwise Alpha — Local test guide

> **Development preview:** this runs from the `main` branch source; it is not a published npm release. The core is local-first and works without a cloud login or external AI account. Please do not describe it as a stable public release.

## Prerequisites

- Node.js 24 or 26 (Node.js 26 recommended).
- pnpm 10.34.9, via Corepack or another trusted package manager.
- A local Node.js/TypeScript project containing one or more `package.json` files.
- Linux, macOS or Windows with a modern browser.

## Test Architecture Studio

```bash
git clone https://github.com/andrecoliveira/archwise.git
cd archwise
corepack enable
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
node apps/cli/dist/bin.js --serve --path /absolute/path/to/your/project
```

On Windows, use the equivalent absolute path, e.g. `C:\\work\\example`, and run the commands in a terminal where Node and pnpm are available.

The CLI starts a server bound to `127.0.0.1` on an available port and opens the Studio at once, while it scans. The Studio shows the progress ("Scanning · 12,340 entries · your-project", then "Analyzing files…"). It shows the packages as soon as the inventory is done, with the notice "Packages found; analyzing files…", and replaces them with the full architecture when the analyzers finish. If the scan fails, the Studio says so and the terminal prints the details. The Sandbox opens once the scan is complete, because its session starts then. With `--resume`, the Studio opens after the scan, because it needs the saved session first. If the browser does not open automatically, copy the **Local session URL** printed in the terminal into the browser. The URL includes a sensitive one-time local session capability: do not share it.

Run `--serve` again after editing a file. Only the analyses that read the changed files rerun. The terminal says how many, for example "Reanalyzed 1 of 7 analyses (6 reused)", and names the new revision and its parent with what changed. In the Studio, added or changed components carry a "Changed" tag, and **Scan details** says "Since the previous revision: 0 added, 1 changed, 0 removed". `--fresh` reanalyzes everything once. **Scan details** also lists the **History** of revisions, each labelled from its scan, such as "1 changed · reanalyzed 1 of 7".

Add `--watch` to keep the Studio current while you work: `--serve --watch --path /absolute/path/to/your/project`. The Studio's watch bar says "Watching for changes". Edit or add a file and the graph updates without a reload. Switch branches and the Studio says evidence may be stale until the rescan finishes. **Pause watching** holds rescans until you resume, **Rescan** runs one now, and **Clean rescan** also ignores cached results. While you are in Sandbox, a new real graph waits until you return to Explore, and your Sandbox keeps its base.
- **After you save a Sandbox,** Explore keeps showing the graph that Sandbox started from, with the notice "Architecture changed since this session started". Choose **Start a new session on the current graph** to follow the live graph again. Your saved Sandbox stays in Sessions. Rebasing a Sandbox onto a new graph is planned for Phase 7.
- **On Linux,** watching a very large project can exceed the system's file watch limit (`fs.inotify.max_user_watches`). The Studio then says that watching stopped, and **Rescan** still works. Raise the limit, or rescan by hand.

## Inspect the graph using the CLI

```bash
node apps/cli/dist/bin.js --path /absolute/path/to/your/project --graph
```

Without a flag, the CLI prints a summary: manifests, entries and repositories, a count per skip reason, and a warning if a budget truncated the scan. Ctrl+C cancels a scan with exit code 130. See [Discovery](discovery.md#safe-inventory) for the skip reasons and budgets.

To see several repositories as one system, pass `--repo` once per repository, for example `--repo /work/api --repo /work/web`, or list them in a workspace file and pass `--workspace <file>` ([Discovery](discovery.md#several-repositories)). `--print-workspace` prints such a file for the repositories you name: review it, then save it with `> archwise.workspace.json` in the current directory.

With several repositories, the **Across repositories** panel above the canvas lists the relations that cross them, each with its status and reasons. It also lists ambiguous references, unresolved calls and topic names shared by several repositories. **Confirm** or **Reject** a relation there, or a component in the inspector. Rejected components and relations are drawn faded. Your verdicts stay in the local store, never in your repositories.

`--graph` prints the architecture graph (version 2): frontends, services, libraries, datastores, queues and external systems, each with its confidence (`observed` or `inferred`), reasons and evidence, plus the list of inputs that were not analyzed. Use `--json` for the inventory instead of the graph, or `--serve --no-open` to avoid automatic browser launch. Both JSON outputs use repository-relative paths and omit the absolute project root. They still contain your package and Compose service names, so review them before sharing.

## What to verify

1. The Studio opens in **Explore**, on the **System** view, when your project has components (an empty project opens in **Sandbox**). It uses the dark theme; the **◐** button switches to light, and the choice survives a reload. It shows frontends, services, datastores, queues and external services found in package manifests, Docker Compose, Prisma schemas and TypeScript or JavaScript imports. Queue topics (the conveyor in a tan fill, such as `emails`) and scheduled jobs (the clock cube, labelled with the schedule) appear too, with "calls", "publishes to", "consumes from" and "contains" relations. Libraries are hidden ("Libraries · N hidden" in the left column lists them), and their dependencies appear on the services that use them as indirect relations, labelled "depends on · through …". A call, topic or job that a library states is not lifted: a note above the canvas, "N connections live in libraries", lists them and offers **All packages**. Inferred items are dashed, and every Inferred component shows "Inferred because: …" in the list and on the canvas. The counters above the canvas read like "7 components · 3 inferred": activate "3 inferred" to dim everything else, and activate it again or press Esc to clear it. **All packages** shows every package. A project with only libraries opens on All packages and says why.
2. Selecting a component fills the inspector:
   - a text-only header with the name, the kind and a summary line such as "Service · fastify · runs in compose.yaml · uses 4 · used by 1";
   - the confidence band, "Observed because:" or "Inferred because:", with each reason as a sentence, its file and line, and its code;
   - **Details**: Compose values (image, build context, published ports, `depends_on`) with their source, and "Also called" names. From source files: **Routes** such as `GET /orders · apps/api/src/server.ts:5` (paths as the file states them, so check any router prefix), **Environment variables** (names only, never values), **Calls not resolved**, the outbound HTTP calls with a literal target that no rule resolved to a service, and **Deployment**, one line per Dockerfile or Kubernetes workload (`Kubernetes Deployment api · ghcr.io/acme/api:1 · 3 replicas · ports 80, 3000`). Check that a workload is attached to the package you expect, and report any wrong match. Check that each item points at the right file and line, and that no credential appears in a call target;
   - **Relations**: "Uses" and "Used by", each with its wording, level and reasons; an indirect relation lists its steps. A resolved call reads like "calls the URL in NEXT_PUBLIC_API_URL" or "calls GET /orders, a route of @shop/api": check that the target is the service you expect, and report any call to the wrong one. Activating a row selects the other component;
   - **Evidence**: grouped by file, with **Copy `path:line`** and **Show lines**, which shows at most 40 masked lines of at most 400 characters each; a cut line is announced under the excerpt. A file that changed since the scan says so instead.

   With several repositories, each package shows its repository label, the inspector shows the repository, and the top bar shows "N repositories". Open the revision chip ("scanned … · complete") for each repository's counts. **Scan notes**, at the bottom of the left column, list the files that were not analyzed, with the reason, and every other scan note. A reason with more than 10 files is one line that expands to the list. Test files, type declarations and minified files are counted in one note ("312 files skipped by source analysis …"), never read.
   In a large project, All packages folds the libraries of each folder into one box (`packages/ · 120 libraries`). Select it to list them, or choose **Show these libraries**. The first Tab on the page reaches **Skip to the architecture**, which jumps past the top bar and the component list.
3. The **Find component** search in the top bar narrows visible packages and edges; it matches names, technologies and Compose service names (aliases). Press `/` or Cmd/Ctrl+K to focus it.
4. Zoom, pan and automatic layout work on the Svelte Flow canvas.
   - **Pieces and cards.** The System view draws each component as an isometric piece (a server cabinet for a service, a laptop for a frontend, disks for a datastore, a conveyor belt for a queue, a card terminal for a payments service such as Stripe, a globe for any other external service), each on its own plinth. **Cards** in the top bar switches to flat cards, and your choice is remembered for that view. All packages and Sandbox start in cards.
   - **Selection.** Selecting a component lights its plinth in amber and dims everything it does not connect to. Its relations turn amber, and a dot travels along each one, stopping before the arrowhead. Inferred pieces and relations are dashed.
   - **Keyboard.** Click or Tab into the canvas. Arrow keys pan the view. In Sandbox, Shift and an arrow key move the selected proposed component 20 px (one undoable step), `+` and `-` zoom between 25% and 300%, and `0` fits everything. Tab moves through components (relations are not tab stops in Explore), Enter or Space selects one and lights its plinth, and Esc clears the selection. Selecting from the list lights the plinth too.
   - **Reduced motion.** With your operating system's "reduce motion" setting on, nothing animates.
5. Switching to Sandbox permits proposed nodes and connections, visibly distinct from discovered items. In pieces, proposed components stand on a hatched plinth with a **Proposed** tag.
6. Switching back to Explore shows the source-backed graph without the proposed items.
7. In Sandbox, build a proposed topology, then set hypothetical load, capacity, cache-hit ratios and simulated failure in the Simulation panel. Check the displayed assumptions and results.
8. Confirm that connections involving discovered packages are excluded from the simulation and a cyclic proposed topology reports a validation error.
9. Save the current hypothetical simulation as scenario A, modify the Sandbox topology and inputs, then save scenario B. Compare modeled output, bottlenecks and per-node differences. Replace B to compare another design.
10. Verify that A/B snapshots survive switching to Explore and back **and persist after page reload**. The header indicator should read **All changes saved**. Stop the server, start it again, open **Sessions** and **Resume** the previous session (or start with `--resume latest`). Its components and snapshots must return.
11. Export the Sandbox as versioned JSON; reset it; import the JSON and verify your components, parameters, and A/B snapshots are restored. Invalid files must not replace the current design.
12. In Sandbox, open **Interview practice**.
    - Choose a mode (Interviewer, Coach or Reviewer) and a difficulty, then **Start interview**.
    - Questions come one at a time. Some cite your project (for example "Cites: single point of failure Orders API").
    - **Hint** and **Stronger hint** reveal up to three hints.
    - Saving an answer that contains a credential or a home-folder path is refused.
    - **Finish and review** scores each topic from 0 to 3, with the evidence for each score and your own rating beside it, then suggests one next practice.
    - The interview is saved with the Sandbox and comes back after a reload.
    - It works with the network off.
13. Narrow the window below 1100 px.
    - The component list and the inspector become drawers. **Show components** and **Show inspector** open them, and focus moves to the drawer's **Close** button.
    - While a drawer is open, the rest of the page is inactive.
    - Esc, **Close** or a click outside the drawer shuts it, and focus returns to the button that opened it.
    - The top bar wraps onto a second row rather than cutting off the scan status.
    - The page never scrolls sideways.
14. **Keyboard walkthrough** (a manual accessibility check; there is no automated accessibility audit yet):
    - Tab reaches the top bar first: the revision chip, Explore, Sandbox, the search, any Retry button, Sessions and the theme toggle.
    - It then moves through the left column (the component list and Scan notes), the workspace controls and the canvas, and finally the inspector.
    - Every control shows a visible focus ring.
    - Enter or Space activates buttons.
    - `/` focuses the search, except while you type in a field.
    - Esc closes drawers and the Sessions panel, and clears a counter filter.
    - In the inspector, Tab reaches the tabs; Left and Right switch between Details, Relations and Evidence. Relation rows and the evidence buttons are reachable with Tab, and a property's source opens with Enter.
15. Stop the local server with Ctrl+C. No project files should have been modified.

## Current limits and safety

- Discovery currently covers Node package manifests, declared dependencies between uniquely identified local packages, workspace membership, Docker Compose services and Prisma datasources. Datastores, queues and external services found only through client libraries are **inferred**, not proven deployments. Source analysis reads TypeScript and JavaScript imports, routes, environment variable names, outbound HTTP calls with literal targets, queue topics (BullMQ, KafkaJS, amqplib) and scheduled jobs (node-cron, NestJS `@Cron`, BullMQ repeat). A call becomes a `calls` edge only when one rule names exactly one service of the same repository: a Compose host, an env name such as `API_URL`, or a single matching route for a relative URL. Everything else stays listed. Routes behind a mount prefix (`app.use('/api', router)`) are listed without it, so a call to `/api/orders` will not match them. Archwise does not observe live traffic.
- Sandbox topology, simulation inputs and saved A/B snapshots are autosaved to sessions in the local store outside the project. You can resume them from **Sessions**, `--resume` or `--sessions`, and disable the store with `--no-store`; see [Sessions](sessions.md). A resumed session shows the graph as it was; rebasing onto newer discoveries is future work. The offline Coach question index is not persisted. See [Sandbox persistence](sandbox-persistence.md) and [Scenario comparison](scenario-comparison.md).
- A deterministic Sandbox simulation is available, but it **does not measure production traffic**. It assumes a single entry node, evenly split routing across proposed links, a DAG topology, no retries and modeled capacity drops. See [Simulation assumptions](simulation.md).
- There is no npm-published `npx archwise` package yet; use the compiled CLI.
- The current build includes ELK and Svelte Flow and is not yet bundle-size optimized.
- Default analysis reads project files; it never executes scripts from the inspected repository. No cloud account or remote AI is required.
- Browser access requires a one-time local session URL; do not share the URL or browser session cookie.

## If the local store fails

Archwise never deletes your sessions to recover. When the store is corrupt it moves the file aside, starts a fresh store and prints where the old file is. When the store was written by a newer Archwise, or an upgrade fails, it exits with code 2 and leaves the file untouched. It also exits with code 2 when the data directory is not writable. Run with `--no-store` to keep inspecting without sessions, or set `ARCHWISE_DATA_DIR` to use another directory. The full table is in [Sessions: recovery and failures](sessions.md#recovery-and-failures).

## Verified automated checks

The `main` branch passes the full `pnpm check` matrix on Linux, macOS and Windows using Node 24 and Node 26, including an authenticated HTTP smoke test of discovery → graph → server → compiled Studio assets. The `Browser Studio Smoke` workflow also exercises the Studio in headless Chromium on Ubuntu (see [Browser QA](browser-qa.md)). **Visual review, touch input, Safari/Firefox and OS-specific browser launch are still verified manually.**

The Alpha was reviewed and merged in [PR #6](https://github.com/andrecoliveira/archwise/pull/6). See [GitHub Actions](https://github.com/andrecoliveira/archwise/actions) for current CI status.

## Feedback

When testing, note the OS and Node version, the number of detected packages, any errors/diagnostics, and whether the original source files remained unchanged. Never share repository secrets, local session URLs, or sensitive source files in public bug reports.
