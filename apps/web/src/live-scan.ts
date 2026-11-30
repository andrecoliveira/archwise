/*
 * The Studio side of live scans (Phase 5b, spec 2026-11-30 §6): `/api/v1/status` says where the
 * scan is, and `/api/v1/events` streams it. Payloads are validated as unknown JSON.
 */

export type GraphStage = 'scanning' | 'packages' | 'complete';

export interface LiveProgress {
  readonly phase: 'inventory' | 'analysis' | 'resolve';
  readonly listedEntries: number;
  readonly repository: string;
  readonly elapsedMs: number;
}

export type LiveOutcome = { readonly ok: true } | { readonly ok: false; readonly message: string };

export interface LiveGraph {
  readonly number: number;
  readonly stage: GraphStage;
}

export interface LiveStatus {
  readonly graph: LiveGraph;
  readonly progress: LiveProgress | null;
  readonly done: LiveOutcome | null;
}

type Shape = Record<string, unknown>;
const isRecord = (value: unknown): value is Shape =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

export function isLiveGraph(value: unknown): value is LiveGraph {
  return (
    isRecord(value) &&
    isCount(value.number) &&
    (value.stage === 'scanning' || value.stage === 'packages' || value.stage === 'complete')
  );
}

export function isLiveProgress(value: unknown): value is LiveProgress {
  return (
    isRecord(value) &&
    (value.phase === 'inventory' || value.phase === 'analysis' || value.phase === 'resolve') &&
    isCount(value.listedEntries) &&
    typeof value.repository === 'string' &&
    isCount(value.elapsedMs)
  );
}

export function isLiveOutcome(value: unknown): value is LiveOutcome {
  return (
    isRecord(value) &&
    (value.ok === true || (value.ok === false && typeof value.message === 'string'))
  );
}

export function isLiveStatus(value: unknown): value is LiveStatus {
  return (
    isRecord(value) &&
    isLiveGraph(value.graph) &&
    (value.progress === null || isLiveProgress(value.progress)) &&
    (value.done === null || isLiveOutcome(value.done))
  );
}

/** "Scanning · 12,340 entries · shop", "Analyzing files…", "Scan failed: …"; '' when done. */
export function liveLine(status: LiveStatus): string {
  if (status.done && !status.done.ok) return `Scan failed: ${status.done.message}`;
  if (status.graph.stage === 'complete') return '';
  const progress = status.progress;
  if (progress === null) return 'Scanning…';
  if (progress.phase !== 'inventory') return 'Analyzing files…';
  return `Scanning · ${progress.listedEntries.toLocaleString('en-US')} entries · ${progress.repository}`;
}

/** The notice over a preliminary graph, or null. */
export function liveBanner(status: LiveStatus): string | null {
  return status.graph.stage === 'packages' ? 'Packages found; analyzing files…' : null;
}

export interface LiveHandlers {
  readonly onGraph: (graph: LiveGraph) => void;
  readonly onProgress: (progress: LiveProgress) => void;
  readonly onDone: (outcome: LiveOutcome) => void;
  /** False when the stream dropped (the browser reconnects on its own), true when it is back. */
  readonly onConnection: (connected: boolean) => void;
}

/** Subscribes to `/api/v1/events`; returns a function that closes the stream. */
export function connectLive(
  handlers: LiveHandlers,
  open: (url: string) => EventSource = (url) => new EventSource(url),
): () => void {
  const source = open('/api/v1/events');
  let connected = true;
  const alive = (): void => {
    if (!connected) {
      connected = true;
      handlers.onConnection(true);
    }
  };
  const listen = <T>(
    type: string,
    valid: (value: unknown) => value is T,
    use: (value: T) => void,
  ) =>
    source.addEventListener(type, (event: MessageEvent) => {
      alive();
      let value: unknown;
      try {
        value = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (valid(value)) use(value);
    });
  listen('graph', isLiveGraph, handlers.onGraph);
  listen('progress', isLiveProgress, handlers.onProgress);
  listen('done', isLiveOutcome, handlers.onDone);
  // A heartbeat only proves the stream is alive.
  source.addEventListener('ping', alive);
  source.onerror = () => {
    if (connected) {
      connected = false;
      handlers.onConnection(false);
    }
  };
  return () => source.close();
}
