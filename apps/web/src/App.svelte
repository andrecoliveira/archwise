<script lang="ts">
  import { onMount, tick } from 'svelte';
  import ArchitectureCanvas from './ArchitectureCanvas.svelte';
  import SessionsPanel from './SessionsPanel.svelte';
  import { createAutosave, type Autosave, type AutosaveStatus } from './autosave.js';
  import {
    deleteSession,
    getCurrent,
    getSession,
    renameSession,
    duplicateSession,
    rebaseSession,
    resumeSession,
    saveSandbox,
    startNewSession,
  } from './session-client.js';
  import { chooseWorkspaceGraph } from './session-view.js';
  import { CATALOG_GROUPS, searchCatalog } from './component-catalog.js';
  import { kindLabel, matchesSearch, upgradeGraph, type Graph } from './graph-types.js';
  import {
    graphForView,
    initialView,
    libraryConnections,
    showsNothingRecognized,
    type StudioView,
  } from './system-view.js';
  import LibraryNote from './LibraryNote.svelte';
  import { isScanSummary, type ScanSummaryView } from './scan-summary.js';
  import { scanNotes } from './scan-notes.js';
  import { placeholderChip, revisionChip, workspaceName } from './scan-status.js';
  import { initialMode, isSearchShortcut, isTextField, type StudioMode } from './studio-mode.js';
  import { applyTheme, nextTheme, readTheme, safeStorage, writeTheme, type Theme } from './theme.js';
  import { nodeStyleFor, readNodeStyle, writeNodeStyle, type NodeStyle, type StyleView } from './node-style.js';
  import ScanNotes from './ScanNotes.svelte';
  import ComponentList from './ComponentList.svelte';
  import CounterBar from './CounterBar.svelte';
  import { countersFor, hiddenLibraries, type Filter } from './counters.js';
  import Inspector, { type InspectorTab } from './Inspector.svelte';
  import { excerptIdsFrom } from './excerpt-client.js';
  import StudioTopBar from './StudioTopBar.svelte';
  import { canExpand, groupLibraries } from './library-groups.js';
  import {
    connectLive,
    connectionLine,
    isLiveStatus,
    isPreliminary,
    isRescanning,
    liveBanner,
    liveLine,
    type LiveStatus,
  } from './live-scan.js';
  import { changesLine, fetchChanges, markedComponents, type GraphChanges } from './changes-client.js';
  import WatchBar from './WatchBar.svelte';
  import {
    describeOperation,
    planRebase,
    resolveRebase,
    type RebasePlan,
    type RebaseResolution,
  } from '@archwise/domain';
  import {
    baseOf,
    emptyHistory,
    operationsAt,
    parseSandboxText,
    serializeHistory,
    type SandboxHistory,
  } from './sandbox-history.js';
  import { projectSignature } from './sandbox-persistence.js';
  import { fetchTimeline, type TimelineEntry } from './timeline-client.js';
  import CrossRepositoryPanel from './CrossRepositoryPanel.svelte';
  import {
    attestationKey,
    crossRepositoryOf,
    fetchAttestations,
    orphanAttestations,
    rejectedIds,
    sendAttestation,
    type Attestation,
    type CrossRepositorySummary,
  } from './cross-repository.js';
  import './studio.css';

  let graphData = $state<Graph | null>(null);
  /** The latest served graph: its evidence carries the excerpt ids "Show lines" uses. */
  let latestGraph = $state<Graph | null>(null);
  let inspectorTab: InspectorTab = $state('details');
  const excerptIds = $derived(excerptIdsFrom(latestGraph));
  let scan = $state<ScanSummaryView | null>(null);
  /** What the last rescan changed against the previous revision (Phase 6a). */
  let changes = $state<GraphChanges | null>(null);
  const changedIds = $derived(markedComponents(changes));
  // Relations across repositories and the user's verdicts (Phase 6c).
  let crossRepository = $state<CrossRepositorySummary | null>(null);
  let attestations = $state<ReadonlyMap<string, Attestation>>(new Map());
  let timeline = $state<readonly TimelineEntry[]>([]);
  const rejected = $derived(rejectedIds(attestations));
  async function loadAttestations(signal?: AbortSignal): Promise<void> {
    const loaded = (await fetchAttestations()) ?? new Map();
    // A slower answer for a previous load must not overwrite a newer workspace's verdicts.
    if (!signal?.aborted) attestations = loaded;
  }
  async function attest(
    kind: 'node' | 'edge',
    id: string,
    verdict: 'confirmed' | 'rejected' | null,
  ): Promise<void> {
    if (await sendAttestation(kind, id, verdict)) await loadAttestations();
  }
  let loading = $state(true);
  let loadError = $state<string | null>(null);
  let selectedId: string | null = $state(null);
  let filter = $state('');
  let catalogFilter = $state('');
  let studioMode: StudioMode = $state('sandbox');
  let modeChosen = false;

  // Live scans (Phase 5b): the server may still be scanning when the Studio opens.
  let live = $state<LiveStatus | null>(null);
  let connection = $state<'open' | 'reconnecting' | 'closed'>('open');
  /** The Sandbox waits for the complete graph: its session, and autosave, start only then. */
  const preliminary = $derived(isPreliminary(live));
  /** A mode the person picked is never overridden by a later graph. */
  let modeTouched = false;
  function chooseMode(mode: StudioMode): void {
    studioMode = mode;
    modeTouched = true;
    // A rescan's graph waited while the Sandbox was open (Phase 6b): show it now.
    if (mode === 'explore' && pendingGraph !== null) {
      const number = pendingGraph;
      pendingGraph = null;
      void loadLive(number);
    }
  }
  let loadedNumber = 0;
  /** A newer complete graph not applied yet because the Sandbox is open. */
  let pendingGraph = $state<number | null>(null);
  let completeLoaded = false;
  let stopLive: (() => void) | null = null;

  /** Follows `/api/v1/events` when the server offers it; otherwise loads the graph once. */
  async function startLive(): Promise<void> {
    let initial: unknown = null;
    try {
      const response = await fetch('/api/v1/status', { credentials: 'same-origin' });
      initial = response.ok ? await response.json() : null;
    } catch {
      initial = null;
    }
    if (!isLiveStatus(initial) || typeof EventSource === 'undefined') {
      void loadGraph();
      return;
    }
    live = initial;
    if (initial.graph.stage === 'complete') completeLoaded = true;
    if (initial.graph.stage !== 'scanning') void loadLive(initial.graph.number);
    stopLive = connectLive({
      onGraph: (next) => {
        if (live) live = { ...live, graph: next };
        if (next.stage === 'scanning' || next.number <= loadedNumber) return;
        if (next.stage === 'complete') {
          // Never swap the real graph under someone editing the Sandbox.
          if (completeLoaded && studioMode === 'sandbox') {
            pendingGraph = next.number;
            return;
          }
          completeLoaded = true;
        }
        void loadLive(next.number);
      },
      onBegin: () => {
        if (live) live = { ...live, progress: null, done: null, rescanning: true };
      },
      onWatch: (watch) => {
        if (live) live = { ...live, watch };
      },
      onProgress: (progress) => {
        if (live) live = { ...live, progress };
      },
      onDone: (done) => {
        if (live) live = { ...live, done, rescanning: false };
      },
      onConnection: (state) => (connection = state),
    });
  }

  async function loadLive(number: number): Promise<void> {
    loadedNumber = Math.max(loadedNumber, number);
    await loadGraph();
  }

  // Theme: dark by default, remembered per browser.
  let theme: Theme = $state(readTheme(safeStorage()));
  function toggleTheme(): void {
    theme = nextTheme(theme);
    writeTheme(safeStorage(), theme);
    applyTheme(document.documentElement, theme);
  }

  // Side columns: open by default on wide screens, drawers (closed) below 1100 px.
  const WIDE = '(min-width: 1100px)';
  const startsWide = typeof window !== 'undefined' && window.matchMedia?.(WIDE).matches !== false;
  let wide = $state(startsWide);
  let leftShown = $state(startsWide);
  let rightShown = $state(startsWide);
  let searchInput: HTMLInputElement | null = $state(null);
  let leftToggle: HTMLButtonElement | null = $state(null);
  let rightToggle: HTMLButtonElement | null = $state(null);
  let leftClose: HTMLButtonElement | null = $state(null);
  let rightClose: HTMLButtonElement | null = $state(null);
  const drawerOpen = $derived.by(() => !wide && (leftShown || (rightShown && studioMode === 'explore')));

  /** On wide screens a toggle collapses its column; on narrow ones it opens a modal drawer. */
  async function toggleColumn(side: 'left' | 'right'): Promise<void> {
    const opening = side === 'left' ? !leftShown : !rightShown;
    if (side === 'left') leftShown = opening;
    else rightShown = opening;
    if (wide || !opening) return;
    await tick();
    (side === 'left' ? leftClose : rightClose)?.focus();
  }

  /** Closes any open drawer and returns focus to the toggle that opened it. */
  async function closeDrawers(): Promise<void> {
    const opener = leftShown ? leftToggle : rightToggle;
    leftShown = false;
    rightShown = false;
    await tick();
    opener?.focus();
  }
  let now = $state(Date.now());
  let addRequest: { id: number; preset: string } | null = $state(null);
  let catalogCounter = 0;
  const filteredCatalog = $derived(searchCatalog(catalogFilter));
  function requestAdd(preset: string): void {
    catalogCounter += 1;
    chooseMode('sandbox');
    addRequest = { id: catalogCounter, preset };
  }
  let controller: AbortController | null = null;

  // Session state: the local store autosaves the Sandbox of the current session.
  let sessionId: string | null = $state(null);
  let storeEnabled = $state(false);
  let initialDocument: string | null = $state(null);
  let historical = $state(false);
  let baseRevisionId = $state<string | null>(null);
  /** The revision `latestGraph` came from; a rebase is planned against it. */
  let serverRevisionId: string | null = null;
  /** A rebase in progress (Phase 7d): every conflict needs a choice before it finishes. */
  let rebaseState = $state<{
    plan: RebasePlan;
    resolutions: Map<number, RebaseResolution>;
    scenarios: SandboxHistory['scenarios'];
    plannedOn: string;
    error: string;
  } | null>(null);

  async function startRebase(): Promise<void> {
    noticeError = '';
    if (!sessionId || !graphData || !latestGraph || !serverRevisionId) return;
    if (pendingGraph !== null) {
      noticeError = 'The graph changed again. Return to Explore to load it, then rebase.';
      return;
    }
    if (autosave && !(await autosave.flush())) {
      noticeError = UNSAVED_SWITCH;
      return;
    }
    try {
      // The stored Sandbox, not the one loaded with the page: edits since then are included.
      const stored = await getSession(sessionId);
      if (!stored.ok) throw new Error('The session could not be read for the rebase.');
      const history = parseSandboxText(stored.value.sandbox, projectSignature(graphData), baseOf(graphData));
      const plan = planRebase(baseOf(latestGraph), operationsAt(history));
      rebaseState = {
        plan,
        resolutions: new Map(),
        scenarios: history.scenarios,
        plannedOn: serverRevisionId,
        error: '',
      };
      if (plan.conflicts.length === 0) await finishRebase();
    } catch (error) {
      noticeError = error instanceof Error ? error.message : 'This session cannot be rebased.';
    }
  }

  async function finishRebase(): Promise<void> {
    const state = rebaseState;
    if (!state || !sessionId || !latestGraph) return;
    const base = baseOf(latestGraph);
    const outcome = resolveRebase(state.plan, state.resolutions, base);
    if (!outcome.ok) {
      const error = outcome.notesFull
        ? 'The Sandbox has 200 notes, so a kept proposal cannot be recorded. Remove some notes first.'
        : `Choose what to do with every conflict (${outcome.unresolved.length} left).`;
      if (state.plan.conflicts.length === 0) {
        noticeError = error;
        rebaseState = null;
      } else {
        rebaseState = { ...state, error };
      }
      return;
    }
    const signature = projectSignature(latestGraph);
    const history: SandboxHistory = {
      ...emptyHistory(signature),
      edits: outcome.operations.length > 0 ? [{ operations: outcome.operations }] : [],
      cursor: outcome.operations.length > 0 ? 1 : 0,
      scenarios: state.scenarios,
    };
    try {
      const text = serializeHistory(parseSandboxText(serializeHistory(history), signature, base));
      const saved = await rebaseSession(sessionId, text, state.plannedOn);
      if (!saved.ok) {
        throw new Error(
          saved.status === 409
            ? 'The graph changed during the rebase. Reload it, then rebase again.'
            : 'The rebased session could not be saved.',
        );
      }
      rebaseState = null;
      await loadGraph();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Rebase failed.';
      // Without conflicts there is no panel: the notice shows what went wrong.
      if (state.plan.conflicts.length === 0) {
        noticeError = message;
        rebaseState = null;
      } else {
        rebaseState = { ...state, error: message };
      }
    }
  }

  function chooseResolution(index: number, choice: RebaseResolution): void {
    if (!rebaseState) return;
    const resolutions = new Map(rebaseState.resolutions);
    resolutions.set(index, choice);
    rebaseState = { ...rebaseState, resolutions, error: '' };
  }
  let workspaceKey = $state(0);
  let sessionsOpen = $state(false);
  let saveStatus: AutosaveStatus = $state({ state: 'disabled', message: 'Connecting to the local store…' });
  let autosave: Autosave | null = null;

  function setupAutosave(id: string | null, enabled: boolean): void {
    autosave?.dispose();
    autosave = null;
    if (!enabled || id === null) {
      saveStatus = {
        state: 'disabled',
        message: isPreliminary(live) ? 'Saving starts when the scan finishes' : 'Not saving (store disabled)',
      };
      return;
    }
    saveStatus = { state: 'saved', message: 'Changes save automatically' };
    autosave = createAutosave({
      save: (text, keepalive) => saveSandbox(id, text, fetch, { keepalive }),
      onStatus: (status) => (saveStatus = status),
      ignoreFirst: true,
    });
  }

  const graph = $derived(graphData);
  let graphView = $state<StudioView>('system');
  /** True when the System view would be empty, so the Studio opened on All packages. */
  const nothingRecognized = $derived(graph !== null && showsNothingRecognized(graph, historical));
  const shownGraph = $derived(graph ? graphForView(graph, graphView) : null);
  const libraryNotes = $derived(graph && graphView === 'system' ? libraryConnections(graph) : []);
  const visible = $derived(
    shownGraph?.nodes.filter((node) =>
      matchesSearch(node, filter),
    ) ?? [],
  );
  const visibleIds = $derived(new Set(visible.map((node) => node.id)));
  // Large graphs (Phase 5c): the canvas folds libraries by folder in All packages; the component
  // list keeps every package, and selecting a folded one opens its folder.
  let expandedGroups = $state<ReadonlySet<string>>(new Set());
  // Folding runs on what the search keeps, so a folder's count and relations match the search.
  const canvasGraph = $derived.by(() => {
    if (!shownGraph || graphView !== 'all') return shownGraph;
    const kept = {
      ...shownGraph,
      nodes: visible,
      edges: shownGraph.edges.filter((edge) => visibleIds.has(edge.source) && visibleIds.has(edge.target)),
    };
    return groupLibraries(kept, expandedGroups);
  });
  const canvasVisibleIds = $derived(new Set((canvasGraph?.nodes ?? []).map((node) => node.id)));
  const selectedGroup = $derived(
    canvasGraph?.nodes.find((node) => node.id === selectedId && node.group) ?? null,
  );
  const labelOf = $derived(new Map((graph?.nodes ?? []).map((node) => [node.id, node.label])));
  function expandGroup(key: string): void {
    expandedGroups = new Set([...expandedGroups, key]);
  }
  /** The folder a selected library is folded into, for the inspector's note. */
  const foldedInto = $derived(
    selectedId === null
      ? null
      : (canvasGraph?.nodes.find((node) => node.group?.members.includes(selectedId!)) ?? null),
  );
  const selected = $derived(graph?.nodes.find((node) => node.id === selectedId) ?? null);
  const chip = $derived(
    graph ? revisionChip({ scan, graph, storeEnabled, historical, now }) : null,
  );
  const notes = $derived(graph ? scanNotes(graph) : null);
  // Counters (spec §5.9): each count is a filter; Esc or a second activation clears it.
  let countFilter: Filter | null = $state(null);
  const counters = $derived(shownGraph && notes ? countersFor(shownGraph, notes) : null);
  const hidden = $derived(graph && graphView === 'system' ? hiddenLibraries(graph) : []);
  $effect(() => {
    void graphView;
    countFilter = null;
  });
  async function showScanNotes(): Promise<void> {
    leftShown = true;
    await tick();
    document.getElementById('scan-notes-heading')?.focus();
  }
  // Pieces or cards: derived per view (System, All packages, Sandbox); a person's choice is remembered.
  const styleView: StyleView = $derived.by(() =>
    studioMode === 'sandbox' ? 'sandbox' : graphView === 'all' ? 'all' : 'system',
  );
  let styleRevision = $state(0);
  const nodeStyle: NodeStyle = $derived.by(() => {
    void styleRevision;
    return nodeStyleFor(styleView, shownGraph?.nodes.length ?? 0, readNodeStyle(safeStorage(), styleView));
  });
  function chooseNodeStyle(style: NodeStyle): void {
    writeNodeStyle(safeStorage(), styleView, style);
    styleRevision += 1;
  }

  const UNSAVED_SWITCH =
    'Your latest changes are not saved yet. Retry saving, or export them as JSON, before switching.';
  let noticeError = $state('');

  /** The scan summary is optional: an older server or a failed request just hides it. */
  async function loadScan(signal: AbortSignal): Promise<void> {
    try {
      const response = await fetch('/api/v1/scan', { credentials: 'same-origin', signal });
      // Always read the body, so a 404 from an older server does not leave the request open.
      const body: unknown = await response.json().catch(() => null);
      const payload = response.ok ? body : null;
      if (!signal.aborted) scan = isScanSummary(payload) ? payload : null;
    } catch {
      if (!signal.aborted) scan = null;
    }
  }

  async function loadGraph() {
    // Never drop an edit made just before a refresh or a session switch.
    if (autosave && !(await autosave.flush())) return;
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    loading = true;
    loadError = null;
    try {
      const response = await fetch('/api/v1/graph', {
        credentials: 'same-origin',
        signal,
      });
      if (!response.ok) {
        throw new Error(
          response.status === 401
            ? 'Local session expired. Restart Archwise.'
            : `Local API returned HTTP ${response.status}.`,
        );
      }
      const raw: unknown = await response.json();
      const payload = upgradeGraph(raw);
      if (payload === null) throw new Error('Unsupported graph format.');
      void loadScan(signal);
      void fetchChanges(signal, live ? loadedNumber : undefined).then((next) => {
        if (!signal.aborted) changes = next;
      });
      const current = await getCurrent();
      let detail: { baseIsCurrent: boolean; view: unknown; sandbox: string } | null = null;
      if (current.ok && current.value.storeEnabled && current.value.persisted && current.value.id) {
        const loaded = await getSession(current.value.id);
        if (loaded.ok) detail = loaded.value;
      }
      if (!signal.aborted) {
        const chosen = chooseWorkspaceGraph(detail, payload);
        graphData = chosen.graph;
        // The panel describes the graph on the canvas: a historical session's own view.
        crossRepository = crossRepositoryOf(chosen.historical ? detail?.view : raw);
        expandedGroups = new Set();
        latestGraph = payload;
        // Any load fetches the newest graph, so nothing waits any more.
        pendingGraph = null;
        graphView = initialView(chosen.graph);
        // Only the first complete load picks the mode for good; a preliminary packages graph
        // picks one that the complete graph may still change. Later reloads keep the choice.
        if (!modeChosen && !modeTouched) studioMode = initialMode(chosen.graph);
        modeChosen = live === null || live.graph.stage === 'complete';
        historical = chosen.historical;
        initialDocument = detail?.sandbox ?? null;
        sessionId = current.ok ? current.value.id : null;
        baseRevisionId = current.ok ? (current.value.baseRevisionId ?? null) : null;
        serverRevisionId = current.ok ? (current.value.revisionId ?? null) : null;
        rebaseState = null;
        storeEnabled = current.ok && current.value.storeEnabled;
        // Attestations live in the store; without it there are none to ask for.
        if (storeEnabled) {
          void loadAttestations(signal);
          void fetchTimeline(signal).then((entries) => {
            if (!signal.aborted) timeline = entries;
          });
        } else {
          attestations = new Map();
          timeline = [];
        }
        setupAutosave(sessionId, storeEnabled);
        workspaceKey += 1;
        loading = false;
      }
    } catch (error) {
      if (!signal.aborted) {
        loadError = error instanceof Error ? error.message : 'Unable to load graph.';
        loading = false;
      }
    }
  }

  /** Saves pending edits first so switching sessions never drops the last change. */
  async function switchSession(action: () => Promise<{ ok: boolean }>, failure: string): Promise<string | null> {
    if (autosave && !(await autosave.flush())) return UNSAVED_SWITCH;
    const result = await action();
    if (!result.ok) return failure;
    await loadGraph();
    return null;
  }

  const resume = (id: string) => switchSession(() => resumeSession(id), 'Unable to resume that session.');
  const startNew = () => switchSession(() => startNewSession(), 'Unable to start a new session.');

  async function remove(id: string): Promise<string | null> {
    const result = await deleteSession(id);
    if (!result.ok) return 'Unable to delete that session.';
    if (id === sessionId) await loadGraph();
    return null;
  }

  async function duplicate(id: string): Promise<string | null> {
    // Pending edits first, so the copy holds the latest Sandbox.
    if (autosave && !(await autosave.flush())) return UNSAVED_SWITCH;
    const result = await duplicateSession(id);
    if (result.ok) return null;
    return result.status === 404 ? 'That session no longer exists.' : 'Unable to duplicate that session.';
  }

  async function rename(id: string, label: string): Promise<string | null> {
    const result = await renameSession(id, label);
    if (result.ok) return null;
    if (result.status === 422) {
      return 'Use a name of 1–256 characters, without control characters or credential-like text.';
    }
    if (result.status === 404) return 'That session no longer exists.';
    return 'Unable to rename that session.';
  }

  async function startNewFromNotice(): Promise<void> {
    noticeError = (await startNew()) ?? '';
  }

  function restoreFailed(): void {
    autosave?.halt(
      'Saved session could not be restored, so changes are not saved. Start a new session from Sessions.',
    );
  }

  onMount(() => {
    void startLive();
    const flush = () => void autosave?.flush({ keepalive: true });
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    const clock = window.setInterval(() => (now = Date.now()), 60_000);
    const media = window.matchMedia?.(WIDE);
    const onMedia = (event: MediaQueryListEvent) => {
      wide = event.matches;
      leftShown = event.matches;
      rightShown = event.matches;
    };
    media?.addEventListener('change', onMedia);
    const onKey = (event: KeyboardEvent) => {
      if (isSearchShortcut(event) && studioMode === 'explore' && searchInput) {
        event.preventDefault();
        searchInput.focus();
      } else if (event.key === 'Escape' && drawerOpen) {
        void closeDrawers();
      } else if (event.key === 'Escape' && countFilter !== null && !isTextField(event.target)) {
        countFilter = null;
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      stopLive?.();
      controller?.abort();
      autosave?.dispose();
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(clock);
      media?.removeEventListener('change', onMedia);
      document.removeEventListener('keydown', onKey);
    };
  });
</script>

<svelte:head><title>Archwise — Architecture Studio</title></svelte:head>
<div class="studio">
  {#if !drawerOpen}<a class="skip-link" href="#architecture-workspace">Skip to the architecture</a>{/if}
  <div class="topbar-wrap" inert={drawerOpen}>
  <StudioTopBar workspace={workspaceName(scan)} chip={chip ?? placeholderChip(loading)}
    {scan} changesText={changesLine(changes)} {timeline} bind:mode={() => studioMode, chooseMode} bind:search={filter} bind:searchInput {theme} onToggleTheme={toggleTheme}
    {saveStatus} onRetrySave={() => autosave?.retry()} {storeEnabled} bind:sessionsOpen
    bind:nodeStyle={() => nodeStyle, chooseNodeStyle} />
  </div>
  <SessionsPanel bind:open={sessionsOpen} currentId={sessionId}
    onResume={resume} onNew={startNew} onDelete={remove} onRename={rename} onDuplicate={duplicate} />
  <main class:sandbox-workspace={studioMode === 'sandbox'} class:narrow={!wide}
    class:left-hidden={!leftShown} class:right-hidden={!rightShown || studioMode === 'sandbox'}>
    <aside class="studio-sidebar" id="components-column" aria-label="Component library" class:drawer-open={!wide && leftShown}>
      {#if !wide}<button type="button" class="drawer-close" bind:this={leftClose} onclick={() => void closeDrawers()}>Close components</button>{/if}
      <div class="sidebar-heading">
        <h1>{studioMode === 'sandbox' ? 'Components' : 'Discovered components'}</h1>
        <p>{studioMode === 'sandbox' ? 'Choose a component to add it to your canvas.' : 'Frontends, services and infrastructure found in your project.'}</p>
      </div>
      {#if studioMode === 'sandbox'}
        <label for="catalog-filter">Find a component</label>
        <input id="catalog-filter" type="search" bind:value={catalogFilter} placeholder="Search components…" />
        <nav class="catalog" aria-label="Add architecture components">
          {#each CATALOG_GROUPS as group (group)}
            {#if filteredCatalog.some((item) => item.group === group)}
              <h2 class="catalog-group">{group}</h2>
              {#each filteredCatalog.filter((item) => item.group === group) as item (item.id)}
                <!-- The name is the visible text with an "Add" prefix (WCAG 2.5.3); the description
                     is the button's description, not part of its name. -->
                <button class="catalog-item" type="button" onclick={() => requestAdd(item.id)}
                  title={item.description}>
                  <span class="catalog-symbol" aria-hidden="true">{item.symbol}</span>
                  <span class="catalog-description">
                    <strong><span class="visually-hidden">Add </span>{item.name}</strong>
                    <small aria-hidden="true">{item.description}</small>
                  </span>
                  <span class="catalog-plus" aria-hidden="true">+</span>
                </button>
              {/each}
            {/if}
          {/each}
          {#if filteredCatalog.length === 0}
            <p role="status">No components match your search.</p>
          {/if}
        </nav>
        <p class="sidebar-hint">Components are hypothetical. Their capacity and traffic are modeled, not observed.</p>
      {:else}
        {#if shownGraph}
          <p class="list-count">{visible.length} of {shownGraph.nodes.length} components</p>
        {/if}
        <ComponentList nodes={visible} {selectedId} onSelect={(id) => (selectedId = id)} filter={countFilter} {hidden}
          onShowAll={() => (graphView = 'all')} />
        {#if notes}<ScanNotes view={notes} />{/if}
      {/if}
    </aside>
    <section class="workspace" id="architecture-workspace" tabindex="-1" aria-label="Architecture workspace" inert={drawerOpen}>
      <div class="workspace-header">
        <div class="workspace-title">
          <h1>{studioMode === 'sandbox' ? 'Your architecture playground' : 'Discovered architecture'}</h1>
          <p>{studioMode === 'sandbox'
            ? 'Build a hypothetical system, connect components, then explore modeled outcomes.'
            : 'Evidence from manifests, workspaces, Docker Compose, Prisma and source files. Dashed items are inferred.'}</p>
        </div>
        <div class="workspace-actions">
          <button type="button" class="column-toggle" aria-controls="components-column" aria-expanded={leftShown}
            bind:this={leftToggle} onclick={() => void toggleColumn('left')}>{leftShown ? 'Hide components' : 'Show components'}</button>
          {#if graph && studioMode === 'explore'}
            <div class="graph-view-switch" role="group" aria-label="Graph view">
              <button type="button" aria-pressed={graphView === 'system'} onclick={() => (graphView = 'system')}>System</button>
              <button type="button" aria-pressed={graphView === 'all'} onclick={() => (graphView = 'all')}>All packages</button>
            </div>
          {/if}
          <button type="button" onclick={() => void loadGraph()}>Refresh graph</button>
          {#if studioMode === 'explore'}
            <button type="button" class="column-toggle" aria-controls="inspector-column" aria-expanded={rightShown}
              bind:this={rightToggle} onclick={() => void toggleColumn('right')}>{rightShown ? 'Hide inspector' : 'Show inspector'}</button>
          {/if}
        </div>
      </div>
      {#if counters && studioMode === 'explore' && graph && graph.nodes.length > 0}
        <CounterBar {counters} filter={countFilter} onFilter={(next) => (countFilter = next)} onShowNotes={() => void showScanNotes()} />
      {/if}
      {#if nothingRecognized && studioMode === 'explore'}
        <p class="view-notice" role="status">No frontends, services or infrastructure were recognized; showing all packages.</p>
      {/if}
      {#if studioMode === 'explore' && graphView === 'all' && expandedGroups.size > 0}
        <p class="view-notice" role="status">
          Showing the libraries of {[...expandedGroups].join(', ')}.
          <button type="button" onclick={() => (expandedGroups = new Set())}>Fold libraries again</button>
        </p>
      {/if}
      {#if studioMode === 'explore'}
        <LibraryNote connections={libraryNotes} onShowAll={() => (graphView = 'all')} />
        {#if crossRepository && graph}
          <CrossRepositoryPanel summary={crossRepository} {graph} {attestations}
            orphans={orphanAttestations(attestations, graph)} canAttest={storeEnabled}
            onAttest={(kind, id, verdict) => void attest(kind, id, verdict)} />
        {/if}
      {/if}
      {#if live?.watch && live.watch.state !== 'off'}
        <WatchBar watch={live.watch} rescanning={isRescanning(live)} />
      {/if}
      {#if pendingGraph !== null}
        <p class="view-notice" role="status">The real graph was updated; it loads when you return to Explore. A saved Sandbox stays on the revision it started from, so the Studio then offers a new session on the current graph.</p>
      {/if}
      {#if connectionLine(connection)}
        <p class="view-notice" role={connection === 'closed' ? 'alert' : 'status'}>{connectionLine(connection)}</p>
      {/if}
      {#if live && liveBanner(live) && !loading}
        <p class="view-notice live-banner" role="status">{liveBanner(live)}</p>
      {/if}
      {#if live?.done && !live.done.ok && !loading}
        <div class="alert" role="alert">{liveLine(live)}</div>
      {/if}
      {#if loading}
        {#if live?.done && !live.done.ok}
          <div class="alert" role="alert">{liveLine(live)}</div>
        {:else}
          <div class="alert live-status" role="status">{(live && liveLine(live)) || 'Discovering architecture…'}</div>
        {/if}
      {:else if loadError}
        <div class="alert" role="alert">{loadError} <button type="button" onclick={() => void loadGraph()}>Retry</button></div>
      {:else if graph}
        {#if graph.nodes.length === 0 && studioMode === 'explore'}
          <div role="status" class="empty-state">
            <strong>No package manifests found.</strong>
            <p>Archwise found nothing to show here. You can still design a hypothetical architecture.</p>
            <button type="button" onclick={() => (studioMode = 'sandbox')}>Open Sandbox</button>
          </div>
        {/if}
        {#if historical}
          <div class="historical-notice" role="status">
            Architecture changed since this session started. You are viewing the graph as it was then.
            <button type="button" onclick={() => void startNewFromNotice()}>Start a new session on the current graph</button>
            {#if storeEnabled}<button type="button" onclick={() => void startRebase()}>Rebase onto the current graph</button>{/if}
            {#if noticeError}<span role="alert">{noticeError}</span>{/if}
          </div>
        {/if}
        {#if rebaseState && rebaseState.plan.conflicts.length > 0}
          <section class="rebase-panel" aria-label="Rebase conflicts">
            <h2>Rebase onto the current graph</h2>
            <p>{rebaseState.plan.kept.length} steps still apply. These {rebaseState.plan.conflicts.length} no longer do; choose for each one. Nothing is decided for you.</p>
            <ol>
              {#each rebaseState.plan.conflicts as conflict (conflict.index)}
                {@const choice = rebaseState.resolutions.get(conflict.index)}
                <li>
                  <span>{describeOperation(conflict.operation)} — {conflict.reason === 'target-missing' ? 'what it refers to is no longer discovered' : conflict.reason === 'duplicate' ? 'its id is now taken by a discovered component' : 'it is no longer valid'}</span>
                  <fieldset>
                    <legend class="visually-hidden">Resolution for: {describeOperation(conflict.operation)}</legend>
                    <label><input type="radio" name={`conflict-${conflict.index}`} checked={choice === 'keep'} onchange={() => chooseResolution(conflict.index, 'keep')} /> Keep proposal (as a question note)</label>
                    <label><input type="radio" name={`conflict-${conflict.index}`} checked={choice === 'accept'} onchange={() => chooseResolution(conflict.index, 'accept')} /> Accept reality</label>
                    <label><input type="radio" name={`conflict-${conflict.index}`} checked={choice === 'discard'} onchange={() => chooseResolution(conflict.index, 'discard')} /> Discard operation (noted)</label>
                  </fieldset>
                </li>
              {/each}
            </ol>
            {#if rebaseState.error}<p role="alert">{rebaseState.error}</p>{/if}
            <button type="button" disabled={rebaseState.resolutions.size < rebaseState.plan.conflicts.length} onclick={() => void finishRebase()}>Finish rebase</button>
            <button type="button" onclick={() => (rebaseState = null)}>Cancel</button>
          </section>
        {/if}
        {#if studioMode === 'sandbox' && preliminary}
          <div role="status" class="empty-state">
            <strong>Sandbox opens when the scan finishes.</strong>
            <p>Your Sandbox is saved with the session, which starts once the architecture is complete.</p>
          </div>
        {:else}
        {#key workspaceKey}
          <ArchitectureCanvas {graph} view={canvasGraph} visibleIds={canvasVisibleIds} bind:selectedId bind:mode={studioMode} {addRequest} {nodeStyle} filter={countFilter} changed={changedIds} {rejected} {baseRevisionId}
            {initialDocument} onDocumentChange={(text) => autosave?.schedule(text)}
            onRestoreFailed={restoreFailed} />
        {/key}
        {/if}
      {/if}
    </section>
    <aside aria-label="Component inspector" class="discovered-inspector" id="inspector-column" class:drawer-open={!wide && rightShown}>
      {#if !wide}<button type="button" class="drawer-close" bind:this={rightClose} onclick={() => void closeDrawers()}>Close inspector</button>{/if}
      <h1>Inspector</h1>
      {#if selectedId?.startsWith('sandbox-')}
        <h2>Hypothetical component</h2>
        <p>This component exists only in Sandbox; it does not modify repository files.</p>
      {:else if selectedGroup?.group}
        <section class="group-panel" aria-label="Library folder">
          <h2>{selectedGroup.group.key}/</h2>
          <p>{selectedGroup.group.members.length.toLocaleString('en-US')} libraries, folded to keep a large graph readable.</p>
          {#if canExpand(selectedGroup.group, canvasGraph?.nodes.length ?? 0)}
            <button type="button" onclick={() => expandGroup(selectedGroup.group!.key)}>Show these libraries</button>
          {:else}
            <p class="quiet">Too many libraries to draw at once. Select one below or in the component list to inspect it.</p>
          {/if}
          <ul>
            {#each selectedGroup.group.members.slice(0, 200) as id (id)}
              <li><button type="button" class="link" onclick={() => (selectedId = id)}>{labelOf.get(id) ?? id}</button></li>
            {/each}
            {#if selectedGroup.group.members.length > 200}<li>…and {(selectedGroup.group.members.length - 200).toLocaleString('en-US')} more</li>{/if}
          </ul>
        </section>
      {:else if graph && shownGraph}
        {#if foldedInto?.group}<p class="quiet">Shown on the canvas inside {foldedInto.group.key}/.</p>{/if}
        <Inspector node={selected} view={shownGraph} full={graph} {excerptIds} {historical}
          bind:tab={inspectorTab} onSelect={(id) => (selectedId = id)}
          attestation={selected ? attestations.get(attestationKey('node', selected.id)) : undefined}
          onAttest={storeEnabled && selected ? (verdict) => void attest('node', selected!.id, verdict) : undefined} />
      {/if}
      {#if graph && studioMode !== 'sandbox'}
        <section aria-label="Interview practice">
          <h2>Interview practice · Offline</h2>
          <p>Practise system design on this project: questions tied to what Archwise found, hints, and a scored review. It lives in the Sandbox, beside your proposal.</p>
          <button type="button" onclick={() => (studioMode = 'sandbox')}>Practise in the Sandbox</button>
        </section>
      {/if}
    </aside>
    {#if drawerOpen}
      <!-- Pointer-only backdrop; keyboard users close the drawer with Esc or its Close button. -->
      <div class="drawer-scrim" aria-hidden="true" onclick={() => void closeDrawers()}></div>
    {/if}
  </main>
</div>
