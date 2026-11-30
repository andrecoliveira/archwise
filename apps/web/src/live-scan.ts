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
    typeof value.elapsedMs === 'number' &&
    Number.isFinite(value.elapsedMs) &&
    value.elapsedMs >= 0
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

/** The notice over a preliminary graph, or null (also once the scan has ended). */
export function liveBanner(status: LiveStatus): string | null {
  return status.graph.stage === 'packages' && status.done === null
    ? 'Packages found; analyzing files…'
    : null;
}

/** True while the graph shown is not final and the scan is still running. */
export function isPreliminary(status: LiveStatus | null): boolean {
  return status !== null && status.graph.stage !== 'complete' && status.done === null;
}

/** What the Studio says about the event stream, or null when it is fine. */
export function connectionLine(state: 'open' | 'reconnecting' | 'closed'): string | null {
  if (state === 'reconnecting') return 'Connection lost; reconnecting…';
  if (state === 'closed') {
    return 'The connection to Archwise ended. Restart Archwise, or close other Studio tabs, then reload.';
  }
  return null;
}

export interface LiveHandlers {
  readonly onGraph: (graph: LiveGraph) => void;
  readonly onProgress: (progress: LiveProgress) => void;
  readonly onDone: (outcome: LiveOutcome) => void;
  /**
   * `reconnecting` when the stream dropped (the browser retries on its own), `open` when it is
   * back, `closed` when the browser gave up (the server refused the stream: a restarted server
   * or too many tabs).
   */
  readonly onConnection: (state: 'open' | 'reconnecting' | 'closed') => void;
}

/** `EventSource.CLOSED`, without needing the global in tests. */
const CLOSED = 2;

/** Subscribes to `/api/v1/events`; returns a function that closes the stream. */
export function connectLive(
  handlers: LiveHandlers,
  open: (url: string) => EventSource = (url) => new EventSource(url),
): () => void {
  const source = open('/api/v1/events');
  let state: 'open' | 'reconnecting' | 'closed' = 'open';
  const alive = (): void => {
    if (state !== 'open') {
      state = 'open';
      handlers.onConnection('open');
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
    const next = source.readyState === CLOSED ? 'closed' : 'reconnecting';
    if (state !== next) {
      state = next;
      handlers.onConnection(next);
    }
  };
  return () => source.close();
}
