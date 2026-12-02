# @archwise/web

## 1.0.0

### Patch Changes

- d339051: Accessibility (WCAG 2.2 AA):

  - **Keyboard moves.** In Sandbox, Shift and an arrow key move the selected proposed component 20 px, as one undoable step, so nothing needs dragging.
  - **Catalog buttons.** Their names now start with their visible text.
  - **Disclosure toggles** are at least 24 px.

  The release candidate also documents its accessibility review, supported platforms, frozen public formats with a deprecation policy, and how to back up, recover, upgrade and uninstall.

- d177b04: Optional AI groundwork, consent first.

  - **Contracts.** A provider-neutral `@archwise/ai` package.
  - **Server.** Local routes that send nothing until a provider is configured, you have previewed the exact text, and you have consented for that provider and every kind of data in it. The ask must also follow its preview within 10 minutes.
  - **Studio.** An **AI assistant** in the Sandbox that appears only when a provider is configured. It shows the preview, then streams the answer labelled "Model output — not verified". Each proposed change waits for **Accept**.
  - **Never sent.** Source and code excerpts.
  - **Turning it off.** **Turn off AI for this session** drops all consent.

  Provider adapters come in the next release.

- 133cbea: Rescans are incremental. With the local store on, an analyzer reruns only for a repository whose input files changed; everything else reuses the cached result, which is reused only when the analyzer version, its declared inputs and every file's content hash match. Each recorded scan says which analyses reran and what changed against the previous revision, and the terminal prints both. The Studio tags added or changed components "Changed" and says what changed in Scan details. `--fresh` reanalyzes everything once. The store gains schema version 3 (backed up before upgrading).
- d81df75: Discover architecture, not only packages. Built-in analyzers recognize frontends and services from their frameworks, datastores, queues and external services from client libraries, workspace membership, Docker Compose services and Prisma datasources. Every item carries evidence and is marked `observed` or `inferred`. The Studio opens on a System view and lists inputs it did not analyze.

  `--graph` now prints view graph version 2. Projects where the analyzers find something record a new revision, so a resumed session shows the "architecture changed" notice once, and older Sandbox JSON exports of those projects stop matching. Stored Phase 3 views are upgraded on read. A revision with a `frontend` node does not import into an older Archwise.

- 514a2c9: **Compare with the discovered graph**, in the Sandbox, explains a proposal in plain sentences from fixed rules. It says what the proposal adds, removes and renames, the cycles it introduces or breaks, the components that become or stop being single points of failure, and the relations between repositories it removes. **Scan details** now lists the **History** of revisions, each labelled from its scan, such as "1 changed · reanalyzed 1 of 7".
- 5c4c20b: Several repositories now connect. A call with a declared host or env name that matches nothing in its own repository resolves to a service in another one; a relative URL never does. The Studio's **Across repositories** panel lists each relation that crosses repositories with its status (confirmed by evidence, or inferred by a rule) and its reasons, plus ambiguous references, unresolved calls and topic names shared by several repositories. **Confirm** or **Reject** a relation there, or a component in the inspector. Your verdicts are kept in the local store (schema 4) apart from the discovered graph, survive rescans, and are listed when their subject disappears. `--print-workspace` prints a reviewed `archwise.workspace` file for the given roots.
- eb73a3d: Archwise reads Dockerfiles and Kubernetes manifests as data. A Dockerfile lists its base image and exposed ports on the package in its directory and makes a library a deployable service. A Kubernetes `Deployment`, `StatefulSet` or `CronJob` attaches to the package its image is named like, with replicas and ports (a `Service` adds its ports to the one workload it selects). Otherwise, a workload with a known infrastructure image (`postgres`, `rabbitmq`, …) is an observed datastore or queue, and any other is a service of its own. A CronJob is a scheduled job. Deployments appear under a new Deployment heading in the inspector's Details. Environment variables, commands, volumes, Secrets and Dockerfile `ENV`, `ARG` and `RUN` lines are never stored; Helm templates and Kustomize overlays are reported as not analyzed. Because the analyzer set changes, every project records a new revision.
- 3b783e6: Establish the private development workspace, contributor quality checks, safe fixture helpers and minimal CLI/server/web shells. Discovery, graph editing, simulation and coaching are not implemented.
- 99784ec: The Sandbox has **Interview practice**, which works offline. Pick a mode (Interviewer, Coach or Reviewer) and a difficulty, then answer one question at a time. Up to three hints are available for each question, and questions tied to your project say what they cite. The review scores each topic from what your work shows, beside your own rating, and suggests one next practice. The interview is saved with the Sandbox and needs no network or model. It replaces the Explore sidebar's offline coach questions.
- 68e5a6e: Large projects stay readable and fast. Above 300 components, All packages folds the libraries of each workspace folder into one box with merged relations; select it to list or show its libraries. The canvas renders only what is in view, and layouts are cached. On a 1,500-library workspace the Studio opens in well under a second. A "Skip to the architecture" link leads keyboard users past the top bar, and the browser checks now cover accessible names, visible focus and line styles in both themes. A live scan's progress no longer makes the Studio fall back to an empty graph.
- 80e2ead: `--serve` now opens the Studio right away and scans while you watch. The Studio shows live progress, then the packages as soon as they are found ("Packages found; analyzing files…"), then the full architecture when the analyzers finish. The server streams the scan as server-sent events at `/api/v1/events` (with `/api/v1/status` for the latest state), with the same session and origin protections as the rest of the API. Sessions are recorded for the complete graph only. `--resume` still scans first.
- 34b0ade: A Sandbox can now propose changes to what was discovered. **Show the discovered graph** places it beside your proposal. Select a discovered component or relation to **Mark removed**, **Restore** or rename it in this proposal, and record decisions, questions or risks in **Notes**. Removed items are struck through and tagged "Removed in Sandbox", renamed ones "Renamed in Sandbox", and proposed cards carry a dotted outline and a "Proposed" tag; a **Legend** lists every state. Every change is a step of the history and can be undone, and the real graph never changes.
- 658b4f0: A Sandbox based on an older revision can now be **rebased onto the current graph**. Steps that still apply are kept, and each one that no longer does is listed with why, for you to keep as a question note, accept the new reality, or discard; nothing is decided for you. Exports are marked as a proposal, name their base revision and carry a sha256 checksum: a file changed after export is refused, and re-exporting gives the same bytes. In Sandbox, a band over the canvas says "Sandbox proposal · based on revision …", so screenshots keep that context.
- 2f5f2ec: When the local store cannot write (a full disk, for example), the API now answers `503 store-unavailable` instead of a generic error. The last good save stays intact, and the Studio says your changes are kept and will be saved on the next change. Performance budgets for startup, scanning, the store, diffs, Sandbox replay and the simulator are now checked in CI.
- 312d480: The Sandbox has a history. Every change is one step of a validated operation log, and the Sandbox shown is always the replay up to the current step. **Undo** and **Redo** (also `Ctrl/Cmd+Z` and `Shift+Ctrl/Cmd+Z`) move through it, **Save checkpoint** names a step to return to, and **Discard Sandbox** clears it after a confirmation in the page. **Duplicate** in Sessions copies a saved session. Exports are `archwise-sandbox` version 2, the history itself; version 1 files and sessions still open.
- 421a7e5: The Sandbox has a **scenario model**, inside Simulation & A/B comparison. It reports latency percentiles, availability, retries, queue backlog and relative cost for your proposal, and can apply a template (10× growth, a dependency's latency, a service failure, datastore degradation, a regional outage or a retry storm) beside the current results. Mark each input as measured, estimated or assumed; an empty value is unknown and uses a listed default. Every result says what it rests on, down to "estimated from defaults". The panel also shows warnings, the most sensitive inputs, the formulas, and **Export results**. These are estimates for comparing designs, never measurements or guarantees.
- f1e1b1e: Archwise reads TypeScript and JavaScript source as syntax. The new `ts-source` analyzer uses the `typescript` parser API only (no type checker, nothing executed). It finds imports of workspace packages, routes (Express, Fastify, Koa, NestJS and Next.js), outbound HTTP calls with literal targets (`fetch`, `axios`, `ky`) and environment variable names, each with its file and line. Import edges merge into the declared dependency edge or draw an observed `depends-on`. Routes, env names and unresolved calls appear under the inspector's Details. Call targets are masked and lose their query strings, and env values are never read.

  Discovery skips test files, type declarations and minified files without reading them, and gives source files their own budget (5,000 files and 32 MiB), so source never truncates the inventory of manifests. Large gap lists and skipped files read as single, counted lines in Scan notes. Because the analyzer set changes, every project records a new revision, and a resumed session shows the "architecture changed" notice once.

- 9033531: The System view now shows how services connect. Outbound HTTP calls resolve into `calls` edges when exactly one service matches: by a Compose host (`http://api:3000`), by an env name (`NEXT_PUBLIC_API_URL` → `api`), or by a single matching route for a relative URL. Ambiguous calls draw nothing and say so, and public API calls never become internal edges. Queue topics from BullMQ, KafkaJS and amqplib become topic nodes with `publishes` and `consumes` edges and a link to their broker, drawn as a conveyor in their own colour. Scheduled jobs from node-cron, NestJS `@Cron` and BullMQ repeat options become job nodes contained by their service. Connections that a library states are not lifted onto the services that import it; a note lists them and opens All packages. The analyzer also skips `*.e2e-spec.*`, `*.d.mts`, `*.d.cts` and `test/` and `tests/` directories, and ignores imports whose names are all types. Because the analyzer version changes, every project records a new revision.
- e727678: The Studio explains every claim. Reason codes read as sentences with their file and line; the inspector has a text-only header, a confidence band ("Observed because:" / "Inferred because:") and Details, Relations and Evidence tabs; summary lines state only claims; relations read by their kind; relations across hidden libraries keep their chain of steps; counters state units and filter; Stripe draws as a payments terminal through the new external-system categories.

  Docker Compose evidence now carries line ranges, and the analyzer keeps the image, build context, published ports and `depends_on` of each service as masked properties (ADR 0008). "Show lines" reads at most 40 masked lines of an evidence item through `GET /api/v1/evidence/excerpt/<id>`, keyed by the latest scan and never cached. Because evidence and analyzer versions change, projects with Compose files or external services record a new revision, and a resumed session shows the "architecture changed" notice once.

- 705a569: Studio redesign, foundation: design tokens with dark (default) and light themes, a bundled JetBrains Mono font, a three-column layout with a top bar, Explore and Sandbox tabs (opening in Explore when the project has components), a revision chip with the scan time, Scan notes, and flat component cards. `/api/v1/scan` now includes `scannedAt`, and the local server's CSP allows `font-src 'self'`.
- c3b2eca: Studio redesign, pieces and canvas:

  - Components are drawn as isometric pieces on plinths, with a Pieces/Cards toggle remembered per view.
  - Selecting a component lights its plinth and dims the rest; focused relations show a dot that stops before the arrowhead.
  - The canvas has keyboard control: arrow keys pan, `+` and `-` zoom, `0` fits, and Enter selects.
  - Proposed Sandbox components stand on hatched plinths with a Proposed tag.
  - Nothing animates when the operating system asks for reduced motion.

- 69a409e: The Studio autosaves the Sandbox to the local session store. It adds a Sessions panel (resume, rename, delete, new session), a notice when a resumed session's architecture has since changed, and `archwise --serve --resume latest|SESSION_ID`. Browser `localStorage` is no longer used for Sandbox state.
- 99ed581: `--serve --watch` keeps the Studio current. Edits rescan after 400 ms of quiet, at most 5 s under constant churn, and never two scans at once. A branch switch rescans at once and marks evidence stale until it completes. A watcher error restarts watching once and rescans, and a second one stops watching with rescans still available. The Studio's watch bar can pause, resume, rescan, or rescan ignoring cached results. While you are in Sandbox, a new real graph waits until you return to Explore. Scan details now name each repository's branch, read from `.git/HEAD` without running `git`.
- Updated dependencies [d81df75]
- Updated dependencies [514a2c9]
- Updated dependencies [3b783e6]
- Updated dependencies [a4eab10]
- Updated dependencies [b75d090]
- Updated dependencies [658b4f0]
- Updated dependencies [312d480]
- Updated dependencies [da5aecf]
- Updated dependencies [e727678]
  - @archwise/domain@1.0.0
  - @archwise/simulator@1.0.0
  - @archwise/ai@1.0.0
  - @archwise/interviewer@1.0.0
