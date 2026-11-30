# Local API, live scans and large graphs (Phase 5)

- **Status:** written by Claude on 2026-11-30 under the owner's standing instruction to continue to 1.0 without stopping. Every decision is Claude's call, listed in §10 for the owner to overturn.
- **Roadmap:** [Phase 5 — Local API and browser inspection](../../implementation-roadmap.md#phase-5--local-api-and-browser-inspection).
- **Debt to pay:** [ADR 0005](../../decisions/0005-svelte-flow-browser-workspace.md) records that the protected loopback server lives in `apps/cli` while `apps/server` is a metadata shell. Phase 5 must move it behind a package contract.

## 1. Intent

Today `archwise --serve` scans first and only then starts the server and opens the browser. On a large monorepo the person stares at a terminal. Phase 5 makes the Studio the first thing they see:
- the server starts at once;
- the browser opens on a scanning view with live progress;
- a useful partial graph appears as soon as packages are known;
- the full graph replaces it when the analyzers finish.

Large graphs stay usable through aggregation and a measured performance budget. Keyboard, screen-reader and contrast rules are checked by tests, not by hope.

## 2. Goals and non-goals

**Goals**
- **`@archwise/server`.**
  - It owns the loopback HTTP server: capability bootstrap, host, origin and fetch-site checks, CSP, size limits, the session routes, excerpts and static assets.
  - `apps/cli` composes it.
  - The behaviour is unchanged and existing tests move with it.
- **Live scan.**
  - `--serve` starts the server before scanning.
  - `GET /api/v1/events` is a Server-Sent Events stream with three events:
    - `progress`: phase, entries listed, repository, elapsed time;
    - `graph`: a monotonically increasing graph number and the stage (`packages` or `complete`);
    - `done`: success or the error message.
  - The Studio fetches `/api/v1/graph` whenever a `graph` event arrives.
- **Reconnect.** The stream sends `id:` on every event. A reconnect with `Last-Event-ID` receives the latest `progress`, `graph` and `done` state at once, never a replay of history. The Studio's `EventSource` reconnects by itself.
- **Partial graph.** After the inventory, the packages-only graph is served (stage `packages`). After the analyzers, the full graph is served (stage `complete`). Sessions and revisions are recorded only for the complete graph.
- **Large graphs.**
  - Above 300 visible components, the All packages view groups libraries by their workspace folder (`packages/*`, `libs/*`) into one expandable group node each. Frontends, services and infrastructure stay individual.
  - Edges to members are drawn to the group, merged, with the number of relations.
  - Expanding a group shows its members.
  - Only visible nodes and edges are rendered (Svelte Flow `onlyRenderVisibleElements`).
- **Performance budget, documented and tested.** On a generated graph of 1,500 packages and 4,000 dependencies:
  - the Studio shows the first view within 5 s in the browser smoke;
  - selecting a component updates the inspector within 200 ms.
- **Accessibility checks in the browser smoke:**
  - a keyboard-only path: skip to content, top bar, component list, canvas, inspector tabs;
  - every interactive element has an accessible name;
  - visible focus;
  - no keyboard trap in the drawer;
  - reduced motion stops animation.

  The existing token tests keep checking contrast.

**Non-goals**
- Graph *patches*: a graph is bounded (it is already sent whole), so `graph` events say "fetch the new one". Diffing is Phase 6 (incremental rescans).
- Visual pixel diffs across platforms. State-level checks replace them (§7).
- Opening files in an editor: that would hand absolute paths to the browser.

## 3. Constraints

- AGENTS.md invariants:
  - the server stays loopback-only and capability-scoped;
  - the browser never gets filesystem access or absolute paths.
- No new runtime dependency. SSE is plain `text/event-stream` over `node:http`.
- The `/api/v1/*` JSON shapes stay compatible. `graph` gains nothing. `/api/v1/scan` gains `stage`.

## 4. `@archwise/server`

- **API.** `startLocalServer(options): Promise<LocalServer>`, where `options` includes:
  - a `GraphSource`, with `current(): { graph, number, stage }` and `subscribe(listener)`;
  - the `ScanStatus` source;
  - `sessions`, `excerpts` and `webDistPath`.
- **What moves** from `apps/cli/src`:
  - `local-server.ts`;
  - `session-routes.ts`;
  - `http.ts`;
  - excerpt serving (the excerpt index stays with the scan, in the CLI, because it needs file access to the scanned roots; the server receives a read function).
- **Boundaries.** `@archwise/server` depends on `@archwise/application` and `@archwise/domain` only. The dependency rules are updated.

## 5. Events

```text
event: progress   data: {"phase":"inventory"|"analysis"|"resolve","listedEntries":N,"repository":"label","elapsedMs":N}
event: graph      data: {"number":N,"stage":"packages"|"complete"}
event: done       data: {"ok":true} | {"ok":false,"message":"…"}
```

- **Throttling.** Progress events are throttled to at most 10 per second.
- **Limits.**
  - At most 8 concurrent streams per server; more get `429`.
  - The stream sends a comment heartbeat every 15 s.
  - Streams close when the server closes.
- **Errors.** A scan error ends with `done` `{ok:false}`. The Studio shows the message (the CLI's existing actionable text) and keeps any partial graph.

## 6. Studio

- **While scanning:** a status line, "Scanning · 12,340 entries · apps/web …", in the scan chip, with `role="status"` and `aria-live="polite"`.
- **Stage `packages`:** the canvas shows the packages graph with a banner, "Packages found; analyzing files…". Inspector claims are labelled as preliminary.
- **Stage `complete`:** the graph replaces the preliminary one, keeping the selection when the id still exists.
- **Disconnection:** "Connection lost; reconnecting" after 3 s without a heartbeat or event.
- **Grouping (§2):** a group node shows its folder, its member count and its relations. Enter or a click expands it. The component list keeps listing every package.

## 7. Tests

- **Server unit tests** move to `apps/server/tests` unchanged. Events tests cover:
  - order;
  - throttling;
  - `Last-Event-ID` state replay;
  - the stream cap;
  - an unauthorized stream (401);
  - a foreign origin (403).
- **CLI integration.** `--serve --no-open` answers `/api/v1/health` before the scan finishes, on a fixture with a delayed inventory (an injectable clock or hook). The events then deliver `packages`, then `complete`.
- **Browser smoke:**
  - the live progress status;
  - the partial-then-complete graph;
  - a reconnect after a forced stream close;
  - the keyboard-only path;
  - accessible names (Playwright's accessibility snapshot: no unnamed buttons, links or tabs);
  - the large generated graph within the budget.
- **State checks** in place of visual diffs: the confidence line style (solid/dashed/dotted), the origin badges and the partial-scan banner, asserted as attributes and computed styles in both themes.

## 8. Delivery

Three pull requests, each shippable:
1. **5a: `@archwise/server`.** Move the server behind the package contract, with no behaviour change, and update ADR 0005.
2. **5b: live scans.** Events, the start-before-scan flow, the partial graph and the Studio status.
3. **5c: large graphs and accessibility.** Grouping, viewport rendering, the performance budget and the accessibility checks. It closes the Phase 5 exit gate.

## 8a. Changes during 5b (2026-11-30)

- **Status endpoint and first stage.** `GET /api/v1/status` returns the latest state. The Studio reads it first and falls back to loading the graph once when the server is older. The feed starts at stage `scanning` with an empty graph, number 0.
- **Heartbeat.** It is a `ping` event, not an SSE comment, because comments never reach `EventSource` listeners.
- **`--resume`.** It keeps the scan-first flow, because it needs the store before serving.
- **Unusable data directory.** It still stops `--serve` before anything opens. A store probe, which never touches a data directory inside an analyzed root, does that.
- **Browser smoke.** It waits for `load`, not `networkidle`, because an open event stream keeps the network busy.

**After review:**
- **Checks before opening.** Roots are resolved before the server opens, so a bad root still exits 2.
- **Probe side effect.** The store probe reports a quarantined or migrated store. It creates the data directory even when the scan later fails, which is a new side effect.
- **Failure message in the browser.** It is generic. The details, which can name paths, go to the terminal only.
- **Sandbox.** It waits for the complete graph, because its session and autosave start then. A mode the person picked is never overridden.
- **Connection notice.** The Studio says "reconnecting" on a stream error. When the browser gives up (a restarted server, or too many tabs), it says to restart and reload.
- **Stalled clients.** A client that stops reading is dropped past 1 MiB buffered. Closing the server cleans up every stream before ending it.
- **Simplified from §2 and §6:**
  - `/api/v1/scan` keeps its shape: the stage is in `/api/v1/status`.
  - The preliminary state is a banner over the canvas, not a label on each claim.
  - The progress is a status pane, not the chip.
  - A lost connection is detected from `EventSource` errors, not from a missing heartbeat.

## 8b. Changes during 5c (2026-11-30)

- **Selection budget.** It is 500 ms measured from the test driver, which includes the automation round trip, instead of 200 ms. Local measurements were 139 to 171 ms; CI runners are slower.
- **Skip link.** The Studio gains a "Skip to the architecture" link, the first stop of the keyboard path.
- **Opening folders, after review.** Opening a folder is limited to a canvas under 300 components, because the main-thread layout of 1,500 nodes took about 28 s. Selecting a folded library no longer opens its folder. **Fold libraries again** closes opened folders. Grouping uses the search's results, and a folder takes its weakest library's confidence.
- **Validation found by the budget run.** Progress `elapsedMs` can be fractional. The Studio rejected such a status and loaded the empty scanning graph once. The server now rounds the value, and the Studio accepts any non-negative duration.

## 9. Exit-gate mapping

| Exit criterion | How |
|---|---|
| Browser has no arbitrary filesystem capability | Unchanged: excerpts by opaque id only, no path parameters (tests move with the server) |
| A useful partial graph appears while discovery continues | 5b |
| Unreachable without the session capability; rejects untrusted origins | Existing tests, moved, plus events tests |
| Large-fixture interaction within the documented budget | 5c |

## 10. Calls made by Claude (owner may overturn)

- Full-graph `graph` events instead of patches. Patches belong to Phase 6.
- Two graph stages: packages, then complete.
- State-level checks instead of pixel diffs.
- Grouping at 300 components, by workspace folder.
- A budget of 1,500 packages: 5 s to first view and 200 ms per selection in the smoke.
- Three PRs.
