<script lang="ts">
  import { Background, Controls, MiniMap, SvelteFlow, MarkerType, type Connection, type Edge, type Node } from '@xyflow/svelte';
  import '@xyflow/svelte/dist/style.css';
  import { onMount, untrack } from 'svelte';
  import { layoutNodes } from './graph-layout.js';
  import { suggestedNodePosition } from './node-placement.js';
  import { canScaleComponent, modeledCapacityRps, replicaCount } from './replica-model.js';
  import { getCanvasFeedback } from './canvas-feedback.js';
  import { findCatalogComponent } from './component-catalog.js';
  import SimulationPanel from './SimulationPanel.svelte';
  import ScenarioWorkbench from './ScenarioWorkbench.svelte';
  import { DEFAULT_SETTINGS, pruneSettings, type SimulationSettings } from './scenario-adapter.js';
  import { answeredCount, type InterviewState } from '@archwise/interviewer';
  import InterviewPanel from './InterviewPanel.svelte';
  import AiPanel from './AiPanel.svelte';
  import { aiStatus, type AiStatus } from './ai-client.js';
  import { browserContext } from './ai-context.js';
  import { interviewFacts } from './interview-facts.js';
  import ArchitectureNode from './ArchitectureNode.svelte';
  import DiscoveredNode from './DiscoveredNode.svelte';
  import IsoNode from './IsoNode.svelte';
  import DiscoveredEdge from './DiscoveredEdge.svelte';
  import { CANVAS_A11Y, decorate } from './canvas-decoration.js';
  import CanvasKeys from './CanvasKeys.svelte';
  import { canvasKeyAction, moveKeyDelta } from './canvas-keys.js';
  import { NODE_SIZE, type NodeStyle } from './node-style.js';
  import type { Filter } from './counters.js';
  import { kindLabel } from './graph-types.js';
  import { edgeLabels } from './claims.js';
  import FitViewOnLayout from './FitViewOnLayout.svelte';
  import ArchitectureEdge from './ArchitectureEdge.svelte';
  import { validateProposedConnection, CONNECTION_HELP_TEXT } from './connection-validation.js';
  import {
    defaultSimulationDraft,
    parseSandboxDocument,
    projectSignature,
    type SimulationDraft,
    type SandboxDocument,
  } from './sandbox-persistence.js';
  import type { SimulatedKind } from './simulation.js';
  import {
    EMPTY_SANDBOX_STATE,
    applyOperation,
    compareSandbox,
    narrative,
    type AnnotationKind,
    type SandboxOperation,
  } from '@archwise/domain';
  import SandboxLegend from './SandboxLegend.svelte';
  import {
    applyOperations,
    baseOf,
    canRedo,
    canUndo,
    currentState,
    documentFromState,
    emptyHistory,
    exportSandbox,
    verifySandboxText,
    jumpTo,
    parseSandboxText,
    record,
    redo,
    saveCheckpoint,
    serializeHistory,
    stateFromDocument,
    undo,
    type SandboxHistory,
  } from './sandbox-history.js';
  import type { Graph } from './graph-types.js';
  import {
    CONNECTION_INTENTS,
    CONNECTION_STYLES,
    explainConnection,
    suggestedIntent,
    type ConnectionIntent,
  } from './connection-intents.js';

  type Mode = 'explore' | 'sandbox';
  let {
    graph,
    view = null,
    visibleIds,
    selectedId = $bindable(null),
    mode = $bindable<Mode>('sandbox'),
    addRequest = null,
    initialDocument = null,
    onDocumentChange = () => {},
    onRestoreFailed = () => {},
    nodeStyle = 'cards',
    filter = null,
    changed = new Set<string>(),
    baseRevisionId = null,
    rejected = new Set<string>(),
  }: {
    /** The discovered graph; the Sandbox signature always hashes this full graph. */
    graph: Graph;
    /** What the canvas draws (the System view, for example); defaults to `graph`. */
    view?: Graph | null;
    visibleIds: Set<string>;
    selectedId: string | null;
    mode: Mode;
    addRequest: { id: number; preset: string } | null;
    /** Saved archwise-sandbox text restored once on mount (from the local session store). */
    initialDocument?: string | null;
    /** Receives the serialized Sandbox after every change, for autosave. */
    onDocumentChange?: (text: string) => void;
    /** Called when the saved Sandbox cannot be restored, so it is never overwritten. */
    onRestoreFailed?: (message: string) => void;
    /** Isometric pieces or flat cards (spec §4.3). */
    nodeStyle?: NodeStyle;
    /** A counter filter (spec §5.9): dims what it does not count, in Explore only. */
    filter?: Filter | null;
    /** Components added or changed by the last rescan, tagged "Changed". */
    changed?: ReadonlySet<string>;
    /** Components and relations the user rejected, drawn dimmed. */
    rejected?: ReadonlySet<string>;
    /** The revision this Sandbox is based on: named on the canvas band and in exports. */
    baseRevisionId?: string | null;
  } = $props();
  let counter = $state(0);
  // A remount (session switch) must not replay a catalog request the previous canvas handled.
  let lastHandledRequest = untrack(() => addRequest?.id ?? 0);
  let hasRequestedLayout = 0;
  let selectedEdgeId = $state<string | null>(null);
  let connectionNotice = $state('');
  let selectedNodeInsight = $state('');
  let proposedNodes: Node[] = $state.raw([]);
  let proposedEdges: Edge[] = $state.raw([]);
  let nodes: Node[] = $state.raw([]);
  let edges: Edge[] = $state.raw([]);
  let layoutNonce = $state(0);
  /** Bumped after each automatic layout in Explore, so the viewport refits. */
  let fitTrigger = $state(0);
  let layoutError: string | null = $state(null);
  let draft: SimulationDraft = $state.raw(defaultSimulationDraft());
  let storageReady = $state(false);
  let persistenceStatus = $state('');
  const signature = $derived(projectSignature(graph));
  const sandboxBase = $derived(baseOf(graph));
  // The operation log (Phase 7a): the canvas state is always the replay at its cursor.
  let history: SandboxHistory = $state.raw(emptyHistory(untrack(() => projectSignature(graph))));
  let checkpointName = $state('');
  let confirmingDiscard = $state(false);
  /** The proposal at the cursor: proposed parts, and what it does to discovered ones (7b). */
  const proposal = $derived.by(() => {
    try {
      return currentState(history, sandboxBase);
    } catch {
      return EMPTY_SANDBOX_STATE;
    }
  });
  /** Discovered components in Sandbox: laid out once, left of the proposal, as context. */
  let discoveredLayout = $state.raw(new Map<string, { x: number; y: number }>());
  let selectedDiscoveredEdgeId = $state<string | null>(null);
  /** Shows the discovered graph beside the proposal, to remove, rename or annotate it. */
  let showContext = $state(false);
  /** The comparison runs only while its panel is open: it walks the whole graph (Phase 7c). */
  let compareOpen = $state(false);
  // The panel only exists in Sandbox; leaving it closes it, so nothing computes in the background.
  $effect(() => {
    if (mode !== 'sandbox') untrack(() => (compareOpen = false));
  });
  /** What the user rejected is not part of the graph being compared (Phase 6c attestations). */
  function comparisonBase() {
    return {
      nodes: graph.nodes.filter((item) => !rejected.has(item.id)).map((item) => ({
        id: item.id,
        label: item.label,
        entry: item.type === 'frontend' || item.type === 'service',
        group: item.repository?.id ?? null,
      })),
      edges: graph.edges.filter((item) => !rejected.has(item.id)).map((item) => ({
        id: item.id,
        source: item.source,
        target: item.target,
        type: item.type,
      })),
    };
  }
  const comparison = $derived.by(() => {
    if (!compareOpen || mode !== 'sandbox') return null;
    const result = compareSandbox(comparisonBase(), proposal);
    return { result, lines: narrative(result, nodeLabel) };
  });
  /** Interview practice (Phase 9a): its facts are computed only while the panel is open. */
  let interviewOpen = $state(false);
  $effect(() => {
    if (mode !== 'sandbox') untrack(() => (interviewOpen = false));
  });
  const facts = $derived.by(() => {
    if (!interviewOpen || mode !== 'sandbox') return null;
    return interviewFacts({
      graph,
      // Discovered components the Sandbox removes are not part of the design under discussion.
      rejected: new Set([...rejected, ...proposal.removed.nodes, ...proposal.removed.edges]),
      document: currentDocument,
      comparison: compareSandbox(comparisonBase(), proposal),
      notes: proposal.annotations.length,
      settings: history.simulation ?? DEFAULT_SETTINGS,
      label: nodeLabel,
    });
  });
  /** Optional AI (Phase 9b): shown only when the local server has a provider configured. */
  let aiState = $state<AiStatus | null>(null);
  const aiContext = () =>
    browserContext({
      proposal,
      label: nodeLabel,
      document: currentDocument,
      settings: history.simulation ?? DEFAULT_SETTINGS,
      interview: history.interview,
    });
  /** A model's proposal applies only if it applies to the Sandbox as it is now. */
  function checkProposal(operation: SandboxOperation): string | null {
    const result = applyOperation(proposal, operation, sandboxBase);
    return result.ok ? null : `it conflicts with the current Sandbox (${result.issue})`;
  }
  function updateInterview(next: InterviewState | undefined): void {
    const { interview: _previous, ...rest } = history;
    history = next ? { ...rest, interview: next } : rest;
    onDocumentChange(serializeHistory(history));
  }
  let renameValue = $state('');
  let noteKind = $state<AnnotationKind>('question');
  let noteText = $state('');
  let noteOnSelection = $state(true);

  /** The Sandbox as the simulator sees it (Phase 8b). */
  const currentDocument = $derived(createDocument());
  /** Simulation-only inputs and provenance: saved with the Sandbox, outside its history. */
  let scenarioOpen = $state(false);
  function updateSimulationSettings(next: SimulationSettings): void {
    history = { ...history, simulation: pruneSettings(next, new Set(proposedNodes.map((node) => node.id))) };
    onDocumentChange(serializeHistory(history));
  }

  /** Applies operations the user chose (mark removed, rename, annotate) as one history step. */
  function propose(operations: SandboxOperation[]): boolean {
    const outcome = applyOperations(history, sandboxBase, operations);
    if (!outcome.ok) {
      persistenceStatus = outcome.message;
      return false;
    }
    history = outcome.history;
    persistenceStatus = outcome.compacted
      ? 'The Sandbox history was long, so its older steps were merged into one.'
      : '';
    onDocumentChange(serializeHistory(history));
    return true;
  }

  const discoveredSelection = $derived(
    mode === 'sandbox' && selectedId && !selectedId.startsWith('sandbox-')
      ? (graph.nodes.find((item) => item.id === selectedId) ?? null)
      : null,
  );
  const discoveredEdgeSelection = $derived(
    mode === 'sandbox' && selectedDiscoveredEdgeId
      ? (graph.edges.find((item) => item.id === selectedDiscoveredEdgeId) ?? null)
      : null,
  );
  $effect(() => {
    const node = discoveredSelection;
    const proposed = node ? proposal.relabelled[node.id] : undefined;
    untrack(() => (renameValue = node ? (proposed ?? node.label) : ''));
  });
  // One selection at a time: a component, a proposed connection, or a discovered relation.
  $effect(() => {
    if (selectedId !== null || selectedEdgeId !== null) untrack(() => (selectedDiscoveredEdgeId = null));
  });
  /** A note can be about a proposed or discovered element, not a folded folder or merged relation. */
  const annotatable = (id: string | null): boolean =>
    id !== null &&
    (proposal.nodes.some((item) => item.id === id) ||
      graph.nodes.some((item) => item.id === id) ||
      graph.edges.some((item) => item.id === id));
  const noteSubject = $derived(selectedId ?? selectedDiscoveredEdgeId);
  const nodeLabel = (id: string | null): string => {
    if (id === null) return 'the whole Sandbox';
    const proposed = proposal.nodes.find((item) => item.id === id);
    if (proposed) return proposed.label;
    return proposal.relabelled[id] ?? graph.nodes.find((item) => item.id === id)?.label ?? id;
  };
  /** Renames the selected discovered component in this proposal; its own name clears it. */
  function renameDiscovered(): void {
    const node = discoveredSelection;
    const label = renameValue.trim();
    if (!node || label === '') return;
    const current = proposal.relabelled[node.id];
    if (label === node.label) {
      if (current !== undefined) propose([{ op: 'relabel', id: node.id, label: null }]);
    } else if (label !== current) {
      propose([{ op: 'relabel', id: node.id, label }]);
    }
  }

  function addNote(): void {
    const serial = Math.max(0, ...proposal.annotations.map((note) => Number(note.id.slice(5)))) + 1;
    const target = noteOnSelection && annotatable(noteSubject) ? noteSubject : null;
    if (propose([{ op: 'annotate', id: `note-${serial}`, target, kind: noteKind, text: noteText }])) {
      noteText = '';
    }
  }
  const nodeTypes = { architecture: ArchitectureNode, discovered: DiscoveredNode, iso: IsoNode };
  const shown = $derived(view ?? graph);
  const edgeTypes = { semantic: ArchitectureEdge, discovered: DiscoveredEdge };
  // Switching pieces/cards re-frames the view. Explore also re-lays out; Sandbox keeps positions.
  let previousStyle = untrack(() => nodeStyle);
  $effect(() => {
    const style = nodeStyle;
    untrack(() => {
      if (style === previousStyle) return;
      previousStyle = style;
      if (mode === 'sandbox') fitTrigger += 1;
    });
  });
  let keys: CanvasKeys | null = $state(null);
  /** Canvas keys run in the capture phase so arrow keys pan the view and never move a node. */
  function onCanvasKey(event: KeyboardEvent): void {
    // Undo and redo the Sandbox (Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z, Ctrl+Y), never inside a text field.
    const field = event.target instanceof HTMLElement && event.target.closest('input, textarea, select');
    if (mode === 'sandbox' && !field && (event.ctrlKey || event.metaKey)) {
      const key = event.key.toLowerCase();
      if ((key === 'z' && event.shiftKey) || key === 'y') {
        event.preventDefault();
        moveHistory(redo(history));
        return;
      }
      if (key === 'z') {
        event.preventDefault();
        moveHistory(undo(history));
        return;
      }
    }
    // Shift+Arrow moves the selected proposed component, the keyboard alternative to dragging.
    const move = mode === 'sandbox' && selectedId?.startsWith('sandbox-') ? moveKeyDelta(event) : null;
    if (move) {
      event.preventDefault();
      event.stopPropagation();
      const target = proposedNodes.find((item) => item.id === selectedId);
      // One step per press: a held key's auto-repeat would flood the 2,000-step history.
      if (target && !event.repeat) {
        rememberDragPosition({ ...target, position: { x: target.position.x + move[0], y: target.position.y + move[1] } });
      }
      return;
    }
    if (keys?.apply(canvasKeyAction(event))) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  $effect(() => {
    const options = { selected: selectedId, focus: mode === 'explore', filter: mode === 'explore' ? filter : null, changed, rejected };
    untrack(() => {
      const next = decorate(nodes, edges, options);
      nodes = next.nodes;
      edges = next.edges;
    });
  });
  const selectedProposed = $derived(proposedNodes.find((node) => node.id === selectedId));
  const selectedPreset = $derived(findCatalogComponent(String(selectedProposed?.data.preset ?? '')));

  function renameSelected(value: string): void {
    if (!selectedProposed) return;
    const label = value.slice(0, 80);
    // Clearing the field to retype keeps the old name until there is a new one.
    if (label.trim() === '') return;
    proposedNodes = proposedNodes.map((node) => node.id === selectedProposed.id
      ? { ...node, data: { ...node.data, label } } : node);
  }

  function updateNumeric(setting: 'capacities' | 'latencies' | 'hitRates', value: number): void {
    if (!selectedProposed || !Number.isFinite(value)) return;
    const max = setting === 'hitRates' ? 1 : setting === 'latencies' ? 120000 : 1000000;
    if (value < 0 || value > max) return;
    draft = { ...draft, [setting]: { ...draft[setting], [selectedProposed.id]: value } };
  }

  function updateReplicas(value: number): void {
    if (!selectedProposed || !Number.isInteger(value) || value < 1 || value > 16) return;
    draft = { ...draft, replicas: { ...draft.replicas, [selectedProposed.id]: value } };
  }

  function updateFailure(failed: boolean): void {
    if (!selectedProposed) return;
    draft = { ...draft, failed: { ...draft.failed, [selectedProposed.id]: failed } };
  }


  function createDocument(): SandboxDocument {
    const ids = new Set(proposedNodes.map((node) => node.id));
    const validMap = <T,>(values: Readonly<Record<string, T>>): Record<string, T> =>
      Object.fromEntries(Object.entries(values).filter(([key]) => ids.has(key)));
    const document: SandboxDocument = {
      format: 'archwise-sandbox',
      version: 1,
      projectSignature: signature,
      // Positions come from the model, which a drag updates once, when it stops: so a drag is
      // one history step, and reading the canvas nodes here never re-runs this per frame.
      nodes: proposedNodes.map((node) => ({
        id: node.id,
        label: typeof node.data.label === 'string' ? node.data.label : node.id,
        kind: (node.data.kind ?? 'service') as SimulatedKind,
        ...(typeof node.data.preset === 'string' && node.data.preset !== ''
          ? { preset: node.data.preset }
          : {}),
        x: node.position.x,
        y: node.position.y,
      })),
      connections: proposedEdges
        .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
        .map((edge) => ({
          source: edge.source,
          target: edge.target,
          ...(edge.data?.intent === undefined ? {} : { intent: edge.data.intent as ConnectionIntent }),
        })),
      draft: {
        ...draft,
        capacities: validMap(draft.capacities),
        replicas: validMap(draft.replicas),
        latencies: validMap(draft.latencies),
        hitRates: validMap(draft.hitRates),
        failed: validMap(draft.failed),
        preferredEntryId: ids.has(draft.preferredEntryId) ? draft.preferredEntryId : '',
      },
    };
    return document;
  }

  function restoreDocument(document: SandboxDocument): void {
    const parsed = parseSandboxDocument(JSON.stringify(document), signature);
    proposedNodes = parsed.nodes.map((item) => ({
      id: item.id,
      type: 'architecture',
      position: { x: item.x, y: item.y },
      data: { label: item.label, kind: item.kind, origin: 'proposed', preset: item.preset ?? '' },
    }));
    proposedEdges = parsed.connections.map((edge, index) => ({
      id: `proposed-edge-${index + 1}`,
      source: edge.source,
      target: edge.target,
      type: 'semantic',
      markerEnd: { type: MarkerType.ArrowClosed, color: CONNECTION_STYLES[edge.intent ?? 'REQ'].color },
      interactionWidth: 28,
      data: { origin: 'proposed', intent: edge.intent ?? 'REQ' },
      label: edge.intent ?? 'REQ',
      style: `stroke:${CONNECTION_STYLES[edge.intent ?? 'REQ'].color};stroke-width:2;`,
    }));
    counter = Math.max(
      0,
      parsed.connections.length,
      ...parsed.nodes.map((node) => Number(node.id.slice('sandbox-'.length))),
    );
    draft = parsed.draft;
    selectedId = null;
    selectedEdgeId = null;
  }

  /** Shows the state at another position of the log (undo, redo, a checkpoint). */
  function moveHistory(next: SandboxHistory): void {
    if (next === history) return;
    try {
      const doc = documentFromState(currentState(next, sandboxBase), signature, next.scenarios);
      history = next;
      restoreDocument(doc);
      persistenceStatus = '';
    } catch (error) {
      persistenceStatus = error instanceof Error ? error.message : 'That step cannot be shown.';
    }
  }

  function addCheckpoint(): void {
    try {
      history = saveCheckpoint(history, checkpointName);
      persistenceStatus = `Checkpoint “${checkpointName.trim()}” saved.`;
      checkpointName = '';
    } catch (error) {
      persistenceStatus = error instanceof Error ? error.message : 'Unable to save the checkpoint.';
    }
  }

  /** Discard: an empty Sandbox with no history; the A/B snapshots stay, as with Clear canvas. */
  function discardSandbox(): void {
    const kept = { savedA: draft.savedA, savedB: draft.savedB };
    history = { ...emptyHistory(signature), scenarios: kept };
    restoreDocument(documentFromState(currentState(history, sandboxBase), signature, kept));
    confirmingDiscard = false;
    persistenceStatus = 'Sandbox discarded. Its history is gone.';
  }

  async function exportDocument(): Promise<void> {
    try {
      // Compact, like the stored history, marked as a proposal with its base and a checksum.
      const serialized = await exportSandbox(history, baseRevisionId);
      const blob = new Blob([serialized], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'archwise-sandbox.json';
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      persistenceStatus = 'Sandbox exported as a local JSON file.';
    } catch (error) {
      persistenceStatus = error instanceof Error ? error.message : 'Unable to export Sandbox.';
    }
  }

  async function importDocument(event: Event): Promise<void> {
    const control = event.currentTarget as HTMLInputElement;
    const file = control.files?.[0];
    if (!file) return;
    try {
      if (file.size > 256 * 1024) throw new Error('Sandbox file exceeds the 256 KiB limit.');
      const text = await file.text();
      await verifySandboxText(text);
      const imported = parseSandboxText(text, signature, sandboxBase);
      const doc = documentFromState(currentState(imported, sandboxBase), signature, imported.scenarios);
      history = imported;
      restoreDocument(doc);
      mode = 'sandbox';
      persistenceStatus = 'Sandbox imported and restored locally.';
    } catch (error) {
      persistenceStatus = error instanceof Error ? error.message : 'Unable to import Sandbox.';
    } finally {
      control.value = '';
    }
  }

  onMount(() => {
    void aiStatus().then((status) => (aiState = status));
    const saved = untrack(() => initialDocument);
    try {
      if (saved !== null) {
        const restored = parseSandboxText(saved, signature, sandboxBase);
        const doc = documentFromState(currentState(restored, sandboxBase), signature, restored.scenarios);
        history = restored;
        restoreDocument(doc);
        persistenceStatus = 'Session restored from the local store.';
      }
    } catch (error) {
      persistenceStatus = `Saved session could not be restored: ${
        error instanceof Error ? error.message : 'invalid document'
      }`;
      untrack(() => onRestoreFailed(persistenceStatus));
    } finally {
      storageReady = true;
    }
  });

  // Every Sandbox change is reported upward; the Studio autosaves it to the local store.
  $effect(() => {
    if (!storageReady) return;
    const doc = createDocument();
    untrack(() => {
      try {
        // Each change becomes one edit of the log; undoing and redoing record nothing. A change
        // the log refuses (an empty name, say) is reverted, so the history stays valid.
        const outcome = record(history, sandboxBase, stateFromDocument(doc));
        if (!outcome.ok) {
          persistenceStatus = outcome.message;
          restoreDocument(documentFromState(currentState(history, sandboxBase), signature, history.scenarios));
          return;
        }
        if (outcome.compacted) {
          persistenceStatus = 'The Sandbox history was long, so its older steps were merged into one.';
        }
        // Settings of removed components go too, so a reused id never inherits them.
        const ids = new Set(doc.nodes.map((node) => node.id));
        const next =
          outcome.history.simulation === undefined
            ? outcome.history
            : { ...outcome.history, simulation: pruneSettings(outcome.history.simulation, ids) };
        const scenarios = { savedA: doc.draft.savedA, savedB: doc.draft.savedB };
        history =
          next.scenarios.savedA === scenarios.savedA && next.scenarios.savedB === scenarios.savedB
            ? next
            : { ...next, scenarios };
        onDocumentChange(serializeHistory(history));
      } catch (error) {
        persistenceStatus = error instanceof Error ? error.message : 'Unable to record the change.';
      }
    });
  });

  const visualFeedback = $derived.by(() => {
    if (proposedNodes.length === 0) return new Map<string, { label: string; status: string; detail: string; utilization: number; droppedRps: number }>();
    const ids = new Set(proposedNodes.map((node) => node.id));
    const components = proposedNodes.map((node) => {
      const kind = (node.data.kind ?? 'service') as SimulatedKind;
      return {
        id: node.id,
        label: String(node.data.label ?? node.id),
        kind,
        capacityRps: modeledCapacityRps(kind, String(node.data.preset ?? ''), draft.capacities[node.id] ?? 100, draft.replicas[node.id]),
        baseLatencyMs: draft.latencies[node.id] ?? 20,
        ...(kind === 'cache' ? { cacheHitRate: draft.hitRates[node.id] ?? 0.5 } : {}),
        failed: draft.failed[node.id] === true,
      };
    });
    const connections = proposedEdges
      .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
      .map((edge) => ({ source: edge.source, target: edge.target }));
    const entryNodeId =
      draft.preferredEntryId && ids.has(draft.preferredEntryId)
        ? draft.preferredEntryId
        : proposedNodes[0]!.id;
    try {
      return new Map(getCanvasFeedback(components, connections, entryNodeId, draft.inputRps).map((item) => [item.id, item]));
    } catch {
      return new Map<string, { label: string; status: string; detail: string; utilization: number; droppedRps: number }>();
    }
  });

  $effect(() => {
    const selected = selectedId ? visualFeedback.get(selectedId) : undefined;
    selectedNodeInsight = selected?.detail ?? '';
  });

  // Sandbox context layout: the discovered graph, laid out once per graph and style, then moved
  // left of the origin so the proposal (placed from x = 0) never lands on it.
  $effect(() => {
    if (mode !== 'sandbox' || !showContext) return;
    const list: Node[] = shown.nodes
      .filter((item) => visibleIds.has(item.id))
      .map((item) => ({ id: item.id, position: { x: 0, y: 0 }, data: {} }));
    const ids = new Set(list.map((item) => item.id));
    const links: Edge[] = shown.edges
      .filter((edge) => ids.has(edge.source) && ids.has(edge.target))
      .map((edge) => ({ id: edge.id, source: edge.source, target: edge.target }));
    const size = NODE_SIZE[nodeStyle];
    let cancelled = false;
    void layoutNodes(list, links, size)
      .then((placed) => {
        if (cancelled) return;
        const maxX = Math.max(0, ...placed.map((item) => item.position.x));
        const shift = -(maxX + size.width + 240);
        discoveredLayout = new Map(
          placed.map((item) => [item.id, { x: item.position.x + shift, y: item.position.y }]),
        );
        // Frame the context and the proposal together once it is placed.
        fitTrigger += 1;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  });

  /** Every known component, including hidden libraries, for relation labels. */
  const labelNodes = $derived(new Map([...graph.nodes, ...shown.nodes].map((item) => [item.id, item])));

  $effect(() => {
    const nonce = layoutNonce;
    const pieces = nodeStyle === 'pieces';
    const discoveredNodes: Node[] = shown.nodes
      .filter((item) => visibleIds.has(item.id))
      .map((item) => ({
        id: item.id,
        position: { x: 0, y: 0 },
        data: { node: item, animated: true },
        type: pieces ? 'iso' : 'discovered',
        draggable: true,
        ariaLabel: `${item.label}, ${kindLabel(item.type)}, ${item.confidence}`,
      }));
    const visible = new Set(discoveredNodes.map((item) => item.id));
    const discoveredEdges: Edge[] = shown.edges
      .filter((edge) => visible.has(edge.source) && visible.has(edge.target))
      .map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: 'discovered',
        data: { origin: 'discovered', confidence: edge.confidence, ...edgeLabels(edge, labelNodes) },
      }));
    const decoratedProposed = proposedNodes.map((node) => {
      const feedback = visualFeedback.get(node.id);
      const label = String(node.data.label ?? node.id);
      const preset = String(node.data.preset ?? '');
      const modeled = {
        status: feedback?.status ?? 'normal',
        utilization: feedback?.utilization ?? 0,
        droppedRps: feedback?.droppedRps ?? 0,
      };
      return {
        ...node,
        type: pieces ? 'iso' : 'architecture',
        ariaLabel: `${label}, ${findCatalogComponent(preset)?.name ?? 'component'}, proposed`,
        data: pieces
          ? { ...node.data, animated: true, proposed: { label, preset, ...modeled } }
          : {
              ...node.data,
              name: node.data.label,
              ...modeled,
              replicas: replicaCount(node.data.kind as SimulatedKind, preset, draft.replicas[node.id]),
            },
      };
    });
    // In Sandbox the discovered graph is context: fixed, unconnectable, showing what the
    // proposal removes or renames (Phase 7b).
    const removedNodes = new Set(proposal.removed.nodes);
    const removedEdges = new Set(proposal.removed.edges);
    const layout = discoveredLayout;
    const context: Node[] = discoveredNodes.map((item) => ({
      ...item,
      draggable: false,
      connectable: false,
      // The Sandbox state is read out, not only shown (the tag sits inside the node).
      ariaLabel: removedNodes.has(item.id)
        ? `${item.ariaLabel ?? item.id}, removed in this Sandbox`
        : proposal.relabelled[item.id] !== undefined
          ? `${item.ariaLabel ?? item.id}, renamed in this Sandbox to ${proposal.relabelled[item.id]}`
          : (item.ariaLabel ?? item.id),
      position: layout.get(item.id) ?? item.position,
      data: {
        ...item.data,
        sandboxOrigin: removedNodes.has(item.id)
          ? 'removed'
          : proposal.relabelled[item.id] !== undefined
            ? 'changed'
            : 'discovered',
        sandboxLabel: proposal.relabelled[item.id],
      },
    }));
    const contextEdges: Edge[] = discoveredEdges.map((edge) => ({
      ...edge,
      data: {
        ...edge.data,
        removed:
          removedEdges.has(edge.id) || removedNodes.has(edge.source) || removedNodes.has(edge.target),
      },
    }));
    const withContext = showContext;
    const current =
      mode === 'sandbox'
        ? [...(withContext ? context : []), ...decoratedProposed]
        : discoveredNodes;
    const links = mode === 'sandbox'
      ? [...(withContext ? contextEdges : []), ...proposedEdges.map((edge) => ({
          ...edge,
          data: {
            ...edge.data,
            onSelect: (id: string) => {
              selectedId = null;
              selectedEdgeId = id;
            },
          },
        }))]
      : discoveredEdges;
    const previous = new Map(untrack(() => nodes).map((item) => [item.id, item.position]));
    // In Sandbox the model holds positions (undo moves them back); Explore keeps the canvas's.
    const positioned = current.map((item) => ({
      ...item,
      position: mode === 'sandbox' ? item.position : (previous.get(item.id) ?? item.position),
    }));
    const decorated = decorate(positioned, links, untrack(() => ({ selected: selectedId, focus: mode === 'explore', filter: mode === 'explore' ? filter : null, changed, rejected })));
    nodes = decorated.nodes;
    edges = decorated.edges;
    if (mode === 'sandbox') {
      if (nonce === hasRequestedLayout) return;
      hasRequestedLayout = nonce;
    }
    let cancelled = false;
    // In Sandbox, Auto layout arranges the proposal only; the discovered context keeps its place.
    const toLayout = mode === 'sandbox' ? positioned.filter((item) => item.id.startsWith('sandbox-')) : positioned;
    const layoutLinks = mode === 'sandbox'
      ? links.filter((edge) => edge.source.startsWith('sandbox-') && edge.target.startsWith('sandbox-'))
      : links;
    void layoutNodes(toLayout, layoutLinks, NODE_SIZE[nodeStyle])
      .then((laid) => {
        const byId = new Map(laid.map((item) => [item.id, item]));
        const placed = positioned.map((item) => byId.get(item.id) ?? item);
        if (!cancelled && nonce === layoutNonce) {
          nodes = decorate(placed, untrack(() => edges), untrack(() => ({ selected: selectedId, focus: mode === 'explore', filter: mode === 'explore' ? filter : null, changed, rejected }))).nodes;
          if (mode === 'explore') fitTrigger += 1;
          if (mode === 'sandbox') {
            const positions = new Map(laid.map((item) => [item.id, item.position]));
            proposedNodes = proposedNodes.map((item) => ({ ...item, position: positions.get(item.id) ?? item.position }));
          }
          layoutError = null;
        }
      })
      .catch(() => {
        if (!cancelled) layoutError = 'Automatic layout failed. Drag nodes to position them manually.';
      });
    return () => { cancelled = true; };
  });

  // Switching mode (done from the App's tabs) drops the selected component and connection,
  // as the old in-canvas switch did: a Sandbox selection means nothing in Explore.
  let previousMode = untrack(() => mode);
  $effect(() => {
    const current = mode;
    untrack(() => {
      if (current === previousMode) return;
      previousMode = current;
      selectedId = null;
      selectedEdgeId = null;
    });
  });

  function addNode(preset: string): void {
    const item = findCatalogComponent(preset);
    if (!item) return;
    counter += 1;
    mode = 'sandbox';
    const id = `sandbox-${counter}`;
    const position = suggestedNodePosition(counter - 1, window.innerWidth);
    proposedNodes = [
      ...proposedNodes,
      {
        id,
        type: 'architecture',
        position,
        data: { label: item.name, kind: item.kind, origin: 'proposed', preset: item.id },
      },
    ];
    selectedId = id;
    selectedEdgeId = null;
    connectionNotice = `${item.name} added. Add another component, then click its output port and the next component’s input port to connect.`;
  }

  $effect(() => {
    const request = addRequest;
    if (!request || request.id === lastHandledRequest) return;
    lastHandledRequest = request.id;
    addNode(request.preset);
  });

  function rememberDragPosition(node: Node): void {
    if (mode !== 'sandbox' || !node.id.startsWith('sandbox-')) return;
    proposedNodes = proposedNodes.map((item) =>
      item.id === node.id ? { ...item, position: { ...node.position } } : item,
    );
  }

  function connect(connection: Connection): void {
    if (mode !== 'sandbox' || !connection.source || !connection.target) return;
    const validation = validateProposedConnection(
      connection.source, connection.target,
      new Set(proposedNodes.map((item) => item.id)),
      proposedEdges,
    );
    if (!validation.valid) {
      connectionNotice = validation.reason;
      return;
    }
    const source = proposedNodes.find((node) => node.id === connection.source)!;
    const target = proposedNodes.find((node) => node.id === connection.target)!;
    const intent = suggestedIntent(source.data.kind as SimulatedKind, target.data.kind as SimulatedKind);
    const id = `proposed-edge-${counter++}`;
    proposedEdges = [
      ...proposedEdges,
      {
        id,
        source: connection.source,
        target: connection.target,
        type: 'semantic',
        markerEnd: { type: MarkerType.ArrowClosed, color: CONNECTION_STYLES[intent].color },
        interactionWidth: 28,
        data: { origin: 'proposed', intent },
        label: intent,
        style: `stroke:${CONNECTION_STYLES[intent].color};stroke-width:2;`,
        ariaLabel: `${source.data.label} to ${target.data.label}: ${intent}`,
      },
    ];
    selectedId = null;
    selectedEdgeId = id;
    connectionNotice = `Connected ${source.data.label} → ${target.data.label} as ${intent}. Select the label to change it.`;
  }

  const selectedEdge = $derived(proposedEdges.find((edge) => edge.id === selectedEdgeId));
  const selectedSource = $derived(proposedNodes.find((node) => node.id === selectedEdge?.source));
  const selectedTarget = $derived(proposedNodes.find((node) => node.id === selectedEdge?.target));
  const selectedIntent = $derived((selectedEdge?.data?.intent ?? 'REQ') as ConnectionIntent);
  const selectedWarning = $derived(
    selectedSource && selectedTarget
      ? explainConnection(
          selectedSource.data.kind as SimulatedKind,
          selectedTarget.data.kind as SimulatedKind,
          selectedIntent,
        )
      : null,
  );

  function updateIntent(intent: ConnectionIntent): void {
    if (!selectedEdgeId) return;
    proposedEdges = proposedEdges.map((edge) =>
      edge.id === selectedEdgeId
        ? {
            ...edge,
            data: { ...edge.data, intent },
            label: intent,
            style: `stroke:${CONNECTION_STYLES[intent].color};stroke-width:2;`,
            markerEnd: { type: MarkerType.ArrowClosed, color: CONNECTION_STYLES[intent].color },
          }
        : edge,
    );
  }

  function removeSelectedEdge(): void {
    if (!selectedEdgeId) return;
    proposedEdges = proposedEdges.filter((edge) => edge.id !== selectedEdgeId);
    selectedEdgeId = null;
  }

  function removeSelected() {
    if (!selectedId?.startsWith('sandbox-')) return;
    const removedId = selectedId;
    proposedNodes = proposedNodes.filter((node) => node.id !== removedId);
    proposedEdges = proposedEdges.filter((edge) => edge.source !== removedId && edge.target !== removedId);
    selectedId = null;
    selectedEdgeId = null;
  }
</script>

<div class="toolbar" aria-label="Studio controls">
  <button type="button" onclick={() => (layoutNonce += 1)}>Auto layout</button>
  {#if mode === 'sandbox'}
    <span class="toolbar-count">{proposedNodes.length} components · {proposedEdges.length} connections</span>
    <div class="toolbar-actions">
      <button type="button" disabled={!selectedId?.startsWith('sandbox-')}
        onclick={removeSelected}>Remove selected</button>
      <button type="button" disabled={proposedNodes.length === 0}
        onclick={() => { proposedNodes = []; proposedEdges = []; draft = { ...defaultSimulationDraft(), savedA: draft.savedA, savedB: draft.savedB }; selectedId = null; selectedEdgeId = null; }}>Clear canvas</button>
      <button type="button" disabled={!canUndo(history)} onclick={() => moveHistory(undo(history))}
        title="Undo (Ctrl/Cmd+Z)">Undo</button>
      <button type="button" disabled={!canRedo(history)} onclick={() => moveHistory(redo(history))}
        title="Redo (Shift+Ctrl/Cmd+Z)">Redo</button>
      <span class="toolbar-count" aria-live="polite">Step {history.cursor} of {history.edits.length}</span>
      <button type="button" onclick={() => void exportDocument()}>Export JSON</button>
      <label class="import-label" for="sandbox-import">Import JSON</label>
      <input id="sandbox-import" class="visually-hidden" type="file" accept=".json,application/json" onchange={importDocument} />
    </div>
    <div class="toolbar-actions" role="group" aria-label="Sandbox history">
      <label for="checkpoint-name" class="visually-hidden">Checkpoint name</label>
      <input id="checkpoint-name" placeholder="Checkpoint name" maxlength="80" bind:value={checkpointName} />
      <button type="button" disabled={checkpointName.trim() === ''} onclick={addCheckpoint}>Save checkpoint</button>
      {#if history.checkpoints.length > 0}
        <label for="checkpoint-jump" class="visually-hidden">Go to checkpoint</label>
        <select id="checkpoint-jump" onchange={(event) => {
          const at = Number((event.currentTarget as HTMLSelectElement).value);
          if (Number.isInteger(at)) moveHistory(jumpTo(history, at));
          (event.currentTarget as HTMLSelectElement).value = '';
        }}>
          <option value="">Go to checkpoint…</option>
          {#each history.checkpoints as checkpoint (checkpoint.name)}
            <option value={String(checkpoint.at)}>{checkpoint.name} · step {checkpoint.at}</option>
          {/each}
        </select>
      {/if}
      {#if confirmingDiscard}
        <span role="alert">Discard this Sandbox and its whole history?</span>
        <button type="button" onclick={discardSandbox}>Discard</button>
        <button type="button" onclick={() => (confirmingDiscard = false)}>Keep it</button>
      {:else}
        <button type="button" disabled={history.edits.length === 0} onclick={() => (confirmingDiscard = true)}>Discard Sandbox</button>
      {/if}
    </div>
  {/if}
</div>
{#if mode === 'sandbox'}
  <div class="proposal-panel">
    <label><input type="checkbox" bind:checked={showContext} /> Show the discovered graph</label>
    <span>Remove, rename or annotate discovered components in this proposal; the real graph never changes.</span>
  </div>
  <SandboxLegend />
  {#if discoveredSelection}
    {@const removed = proposal.removed.nodes.includes(discoveredSelection.id)}
    <section class="proposal-panel" aria-label="Discovered component in this Sandbox">
      <strong>{discoveredSelection.label}</strong>
      <span>{removed ? 'Removed in this Sandbox' : proposal.relabelled[discoveredSelection.id] ? `Renamed in this Sandbox to ${proposal.relabelled[discoveredSelection.id]}` : 'Discovered; unchanged in this Sandbox'}</span>
      {#if removed}
        <button type="button" onclick={() => propose([{ op: 'restore', subject: 'node', id: discoveredSelection.id }])}>Restore</button>
      {:else}
        <button type="button" onclick={() => propose([{ op: 'mark-removed', subject: 'node', id: discoveredSelection.id }])}>Mark removed</button>
      {/if}
      <form onsubmit={(event) => { event.preventDefault(); renameDiscovered(); }}>
        <label for="proposal-rename">Name in this Sandbox</label>
        <input id="proposal-rename" maxlength="256" bind:value={renameValue} />
        <button type="submit">Rename</button>
        {#if proposal.relabelled[discoveredSelection.id] !== undefined}
          <button type="button" onclick={() => propose([{ op: 'relabel', id: discoveredSelection.id, label: null }])}>Use the discovered name</button>
        {/if}
      </form>
    </section>
  {/if}
  {#if discoveredEdgeSelection}
    {@const removed = proposal.removed.edges.includes(discoveredEdgeSelection.id)}
    {@const endpoint = [discoveredEdgeSelection.source, discoveredEdgeSelection.target].find((id) => proposal.removed.nodes.includes(id))}
    <section class="proposal-panel" aria-label="Discovered relation in this Sandbox">
      <strong>{nodeLabel(discoveredEdgeSelection.source)} → {nodeLabel(discoveredEdgeSelection.target)}</strong>
      <span>{removed ? 'Removed in this Sandbox' : endpoint ? `Removed with ${nodeLabel(endpoint)}` : 'Discovered; unchanged in this Sandbox'}</span>
      {#if removed}
        <button type="button" onclick={() => propose([{ op: 'restore', subject: 'edge', id: discoveredEdgeSelection.id }])}>Restore</button>
      {:else}
        <button type="button" onclick={() => propose([{ op: 'mark-removed', subject: 'edge', id: discoveredEdgeSelection.id }])}>Mark removed</button>
      {/if}
    </section>
  {/if}
  <!-- One row of closed summaries, so the canvas keeps its height; an open one takes the row. -->
  <div class="sandbox-tools">
    <details class="compare-panel" ontoggle={(event) => (compareOpen = (event.currentTarget as HTMLDetailsElement).open)}>
      <summary>Compare with the discovered graph</summary>
      {#if comparison}
        <ul aria-label="What this Sandbox changes">
          {#each comparison.lines as line, i (i)}<li>{line}</li>{/each}
        </ul>
        {#if comparison.result.singlePointsOfFailure.introduced.length > 0}
          <p>New single points of failure:
            {#each comparison.result.singlePointsOfFailure.introduced as id, i (id)}{i > 0 ? ', ' : ''}<button type="button" class="link-button" onclick={() => { if (!id.startsWith('sandbox-')) showContext = true; selectedId = id; }}>{nodeLabel(id)}</button>{/each}
          </p>
        {/if}
        <p class="compare-note">Structural rules only: cycles, single points of failure and relations between repositories. Latency and cost come from the simulator.</p>
      {/if}
    </details>
    <details class="notes-panel">
      <summary>Notes · {proposal.annotations.length}</summary>
      {#if proposal.annotations.length === 0}<p>No decisions, questions or risks noted yet.</p>{/if}
      <ul aria-label="Sandbox notes">
        {#each proposal.annotations as note (note.id)}
          <li>
            <span class="note-kind">{note.kind === 'decision' ? 'Decision' : note.kind === 'question' ? 'Question' : 'Risk'}</span>
            <span>{note.text}</span>
            <small>about {nodeLabel(note.target)}</small>
            <button type="button" onclick={() => propose([{ op: 'remove-annotation', id: note.id }])} aria-label={`Remove note: ${note.text}`}>Remove</button>
          </li>
        {/each}
      </ul>
      <form onsubmit={(event) => { event.preventDefault(); addNote(); }}>
        <label for="note-kind">Kind</label>
        <select id="note-kind" bind:value={noteKind}>
          <option value="decision">Decision</option>
          <option value="question">Question</option>
          <option value="risk">Risk</option>
        </select>
        <label for="note-text">Note</label>
        <input id="note-text" maxlength="1000" bind:value={noteText} />
        <label><input type="checkbox" bind:checked={noteOnSelection} disabled={!annotatable(noteSubject)} />
          About {annotatable(noteSubject) ? nodeLabel(noteSubject) : 'the whole Sandbox'}</label>
        <button type="submit" disabled={noteText.trim() === ''}>Add note</button>
      </form>
    </details>
    <details class="interview-details" ontoggle={(event) => (interviewOpen = (event.currentTarget as HTMLDetailsElement).open)}>
      <summary>Interview practice{history.interview ? ` · ${answeredCount(history.interview)} answered` : ''}</summary>
      {#if facts}
        <InterviewPanel {facts} interview={history.interview} onInterview={updateInterview} />
      {/if}
    </details>
    {#if aiState?.configured}
      <details class="ai-details">
        <summary>AI assistant · {aiState.provider?.kind === 'remote' ? 'remote' : 'local'}{aiState.disabled ? ' · off' : ''}</summary>
        <AiPanel status={aiState} context={aiContext} check={checkProposal}
          onAccept={(operation) => propose([operation])} onStatus={(next) => (aiState = next)} />
      </details>
    {/if}
  </div>
{/if}
{#if mode === 'sandbox' && selectedEdge}
  <section class="connection-inspector" aria-label="Connection intent editor">
    <strong>Connection intent</strong>
    <span>{selectedSource?.data.label ?? selectedEdge.source} → {selectedTarget?.data.label ?? selectedEdge.target}</span>
    <label for="edge-intent">Intent</label>
    <select id="edge-intent" value={selectedIntent} onchange={(event) => updateIntent(event.currentTarget.value as ConnectionIntent)}>
      {#each CONNECTION_INTENTS as intent (intent)}
        <option value={intent}>{CONNECTION_STYLES[intent].label} · {CONNECTION_STYLES[intent].meaning}</option>
      {/each}
    </select>
    <button type="button" onclick={removeSelectedEdge}>Remove connection</button>
    <button type="button" onclick={() => (selectedEdgeId = null)}>Close</button>
    {#if selectedWarning}<p role="alert">{selectedWarning}</p>{/if}
    <small>{CONNECTION_HELP_TEXT[selectedIntent]} Connection types are descriptive only; modeled traffic still follows simplified equal splitting.</small>
  </section>
{/if}
{#if connectionNotice}<div class="persistence-status" role="status">{connectionNotice}</div>{/if}
{#if persistenceStatus}
  <div class="persistence-status" role="status">{persistenceStatus}</div>
{/if}
{#if layoutError}<div role="alert" class="alert">{layoutError}</div>{/if}
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="viewport" role="region" aria-label="Interactive architecture graph" tabindex="0"
  aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft Shift+ArrowRight Shift+ArrowUp Shift+ArrowDown + - 0 Enter" onkeydowncapture={onCanvasKey}>
  {#if mode === 'sandbox' && proposedNodes.length === 0}
    <div class="canvas-empty-state" role="status">
      <strong>Your canvas is ready</strong>
      <p>Choose a component from the left sidebar to start designing.</p>
      <p>Then click the green output port followed by the blue input port to connect them.</p>
    </div>
  {/if}
  {#if mode === 'sandbox'}
    <!-- Part of the canvas, so a screenshot of it always says what it shows (Phase 7d). -->
    <p class="sandbox-band" role="note">Sandbox proposal · based on revision {baseRevisionId ? baseRevisionId.slice(-8) : 'not yet saved'} · not the discovered graph</p>
  {/if}
  <SvelteFlow
    {nodeTypes}
    {edgeTypes}
    bind:nodes
    bind:edges
    fitView
    colorMode="dark"
    nodesDraggable
    nodesConnectable={mode === 'sandbox'}
    elementsSelectable
    clickConnect
    deleteKey={null}
    minZoom={0.25}
    maxZoom={3}
    onlyRenderVisibleElements
    edgesFocusable={mode === 'sandbox'}
    ariaLabelConfig={CANVAS_A11Y}
    onnodeclick={({ node }) => { selectedId = node.id; selectedEdgeId = null; }}
    onnodedragstop={({ targetNode }) => { if (targetNode) rememberDragPosition(targetNode); }}
    onpaneclick={() => { selectedId = null; selectedEdgeId = null; selectedDiscoveredEdgeId = null; connectionNotice = ''; }}
    onedgeclick={({ edge }) => { selectedId = null; selectedEdgeId = edge.data?.origin === "proposed" ? edge.id : null; selectedDiscoveredEdgeId = mode === 'sandbox' && edge.data?.origin === 'discovered' ? edge.id : null; }}
    onconnect={connect}
  >
    <Background />
    <MiniMap />
    <Controls />
    <FitViewOnLayout trigger={fitTrigger} />
    <CanvasKeys bind:this={keys} onSelect={(id) => { selectedId = id; selectedEdgeId = null; }}
      onClear={() => { selectedId = null; selectedEdgeId = null; selectedDiscoveredEdgeId = null; }} />
  </SvelteFlow>
  {#if mode === 'sandbox' && selectedProposed}
    <section class="floating-inspector" aria-label="Selected component properties">
      <div class="floating-inspector-heading">
        <div>
          <strong>{selectedPreset?.name ?? 'Component properties'}</strong>
          <small>Hypothetical · {selectedProposed.data.kind}</small>
        </div>
        <button type="button" aria-label="Close component inspector" onclick={() => (selectedId = null)}>×</button>
      </div>
      <label for="inspector-name">Name</label>
      <input id="inspector-name" maxlength="80" value={String(selectedProposed.data.label ?? '')}
        oninput={(event) => renameSelected(event.currentTarget.value)} />
      <label for="inspector-capacity">
        {canScaleComponent(selectedProposed.data.kind as SimulatedKind, String(selectedProposed.data.preset ?? ''))
          ? 'Capacity per replica (RPS)'
          : 'Capacity (requests/second)'}
      </label>
      <input id="inspector-capacity" type="number" min="0" max="1000000"
        value={draft.capacities[selectedProposed.id] ?? 100}
        onchange={(event) => updateNumeric('capacities', event.currentTarget.valueAsNumber)} />
      {#if canScaleComponent(selectedProposed.data.kind as SimulatedKind, String(selectedProposed.data.preset ?? ''))}
        <label for="inspector-replicas">Replicas (1–16)</label>
        <input id="inspector-replicas" type="number" min="1" max="16" step="1"
          value={draft.replicas[selectedProposed.id] ?? 1}
          onchange={(event) => updateReplicas(event.currentTarget.valueAsNumber)} />
        <p class="inspector-model-note">Aggregate modeled capacity:
          {modeledCapacityRps(selectedProposed.data.kind as SimulatedKind,
            String(selectedProposed.data.preset ?? ''),
            draft.capacities[selectedProposed.id] ?? 100,
            draft.replicas[selectedProposed.id]).toFixed(0)} RPS.
          Assumes linear scaling, not real-world balancing.</p>
      {/if}
      <label for="inspector-latency">Baseline latency (ms)</label>
      <input id="inspector-latency" type="number" min="0" max="120000"
        value={draft.latencies[selectedProposed.id] ?? 20}
        onchange={(event) => updateNumeric('latencies', event.currentTarget.valueAsNumber)} />
      {#if selectedProposed.data.kind === 'cache'}
        <label for="inspector-hit-rate">Cache hit rate (0–1)</label>
        <input id="inspector-hit-rate" type="number" min="0" max="1" step="0.05"
          value={draft.hitRates[selectedProposed.id] ?? 0.5}
          onchange={(event) => updateNumeric('hitRates', event.currentTarget.valueAsNumber)} />
      {/if}
      <label class="inspector-toggle">
        <input type="checkbox" checked={draft.failed[selectedProposed.id] === true}
          onchange={(event) => updateFailure(event.currentTarget.checked)} />
        Simulate failure
      </label>
      {#if selectedNodeInsight}
        <p class="inspector-model-note" role="status">{selectedNodeInsight}</p>
      {/if}
      <p class="inspector-model-note">Values are hypothetical. The simulation does not observe production traffic.</p>
      <button class="inspector-remove" type="button" onclick={removeSelected}>Remove component</button>
    </section>
  {/if}
</div>
<!-- Keep the simulation mounted when exploring, preserving A/B snapshots. -->
<div hidden={mode !== 'sandbox'} class="simulation-drawer">
  <SimulationPanel {proposedNodes} {proposedEdges} bind:draft>
    <details class="scenario-details" bind:open={scenarioOpen}>
      <summary>Scenario model: latency, availability, retries, queues and cost</summary>
      <!-- Mounted only while open: the model runs on every Sandbox change. -->
      {#if scenarioOpen}
        <ScenarioWorkbench document={currentDocument} settings={history.simulation ?? DEFAULT_SETTINGS}
          onSettings={updateSimulationSettings} />
      {/if}
    </details>
  </SimulationPanel>
</div>
