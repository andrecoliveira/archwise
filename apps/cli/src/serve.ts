import {
  analysisInputs,
  runAnalyzers,
  type AnalysisResult,
  type Analyzer,
  type InventoryRequest,
  type InventoryResult,
  type GraphChanges,
  type RunAnalyzersRequest,
  type SessionService,
  type WorkspaceInventory,
} from '@archwise/application';
import type { StudioFeed } from '@archwise/server';
import { buildExcerptIndex, excerptSource } from './excerpts.js';
import { buildArchitectureGraph, type ArchitectureGraph } from './graph.js';
import { runScan, scanRecord, scanSummary } from './inventory-output.js';

/*
 * The scan behind `--serve` (Phase 5b, spec 2026-11-30 §2): it runs while the Studio is already
 * open and publishes to the feed, the packages graph after the inventory and the complete graph
 * after the analyzers. The store records only the complete graph.
 */

export interface LiveScanDeps {
  readonly inventory: WorkspaceInventory;
  readonly request: Omit<InventoryRequest, 'onProgress' | 'signal'>;
  readonly analyzers: readonly Analyzer[];
  readonly signal: AbortSignal;
  readonly startedAt: string;
  /** Per-file limit for evidence excerpts. */
  readonly bytesPerFile: number;
  /**
   * Publish the packages graph after the inventory (default). A rescan does not: the Studio
   * keeps the previous complete graph until the next one is ready.
   */
  readonly preliminary?: boolean;
  /**
   * Opens the store after the inventory, before the analyzers: its cache serves the analysis,
   * and `record` stores the complete graph and returns the sessions to serve.
   */
  readonly openStore: (result: InventoryResult) => Promise<{
    readonly cache: RunAnalyzersRequest['cache'];
    readonly record: (scan: {
      readonly record: ReturnType<typeof scanRecord>;
      readonly graph: ArchitectureGraph;
      readonly analysis: AnalysisResult;
    }) => {
      readonly sessions: SessionService | null;
      readonly notices: readonly string[];
      readonly changes?: GraphChanges | null;
    };
    /** Closes the store after a failed or cancelled scan; returns its pending notices. */
    readonly abandon?: () => readonly string[];
  }>;
  /**
   * A scan error as the terminal prints it (actionable, may name paths) and as the browser shows
   * it (never a path: the API never returns filesystem paths).
   */
  readonly describeError: (error: unknown) => {
    readonly terminal: string;
    readonly browser: string;
  };
}

export type LiveScanOutcome =
  | { readonly kind: 'complete'; readonly notices: readonly string[] }
  | { readonly kind: 'cancelled' }
  | {
      readonly kind: 'failed';
      readonly message: string;
      /** Store notices (quarantine, backup) that the failed scan would otherwise lose. */
      readonly notices: readonly string[];
    };

const isAbort = (error: unknown): boolean => error instanceof Error && error.name === 'AbortError';

/** Lets pending stream writes go out before a synchronous step blocks the event loop. */
const yieldToEvents = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export async function runLiveScan(feed: StudioFeed, deps: LiveScanDeps): Promise<LiveScanOutcome> {
  const started = Date.now();
  let store: Awaited<ReturnType<LiveScanDeps['openStore']>> | null = null;
  const abandon = (): readonly string[] => store?.abandon?.() ?? [];
  const cancelled = (): LiveScanOutcome => {
    abandon();
    feed.finish({ ok: false, message: 'Scan cancelled.' });
    return { kind: 'cancelled' };
  };
  try {
    const outcome = await runScan(deps.inventory, {
      ...deps.request,
      signal: deps.signal,
      onProgress: (progress) => feed.report({ phase: 'inventory', ...progress }),
    });
    if (outcome.kind === 'cancelled') return cancelled();
    const result = outcome.result;
    const summary = scanSummary(result, deps.startedAt);
    if (deps.preliminary !== false) {
      feed.publish({ graph: buildArchitectureGraph(result), stage: 'packages', scan: summary });
    }
    const progress = (phase: 'analysis' | 'resolve'): void =>
      feed.report({
        phase,
        listedEntries: result.listedEntries,
        repository: result.repositories[0]?.label ?? '',
        elapsedMs: Date.now() - started,
      });
    progress('analysis');
    store = await deps.openStore(result);
    await yieldToEvents();
    const analysis = runAnalyzers({
      analyzers: deps.analyzers,
      repositories: analysisInputs(result),
      signal: deps.signal,
      ...(store.cache ? { cache: store.cache } : {}),
    });
    progress('resolve');
    await yieldToEvents();
    const graph = buildArchitectureGraph(result, analysis);
    const record = scanRecord(
      result,
      deps.startedAt,
      new Date().toISOString(),
      deps.analyzers.map((a) => ({ id: a.descriptor.id, version: a.descriptor.version })),
    );
    const recorded = store.record({ record, graph, analysis });
    store = null;
    const { sessions, notices, changes } = recorded;
    feed.publish({
      graph,
      stage: 'complete',
      scan: summary,
      excerpts: excerptSource(buildExcerptIndex(graph, result), deps.bytesPerFile),
      sessions,
      changes: changes ?? null,
    });
    feed.finish({ ok: true });
    return { kind: 'complete', notices };
  } catch (error) {
    if (isAbort(error)) return cancelled();
    const notices = abandon();
    const message = deps.describeError(error);
    feed.finish({ ok: false, message: message.browser });
    return { kind: 'failed', message: message.terminal, notices };
  }
}
