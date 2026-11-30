import type { ArchitectureGraph, SessionService } from '@archwise/application';
import type { ExcerptSource } from './excerpt-source.js';

/*
 * The live state of a scan that the server publishes (Phase 5b, spec 2026-11-30 §5): the graph
 * at its stage, the latest progress and the outcome. The CLI writes it; the server reads it on
 * every request and streams its changes as server-sent events.
 */

export type GraphStage = 'scanning' | 'packages' | 'complete';

export interface ScanProgress {
  readonly phase: 'inventory' | 'analysis' | 'resolve';
  readonly listedEntries: number;
  /** Repository label, never a path. */
  readonly repository: string;
  readonly elapsedMs: number;
}

export type ScanOutcome = { readonly ok: true } | { readonly ok: false; readonly message: string };

export interface StudioState {
  readonly graph: ArchitectureGraph;
  /** Increases with every published graph; 0 before the first. */
  readonly number: number;
  readonly stage: GraphStage;
  /** Counts of the scan that produced the graph, served at /api/v1/scan. */
  readonly scan?: object;
  readonly excerpts?: ExcerptSource;
  /** Null until the store is ready (the complete graph) or when it is disabled. */
  readonly sessions: SessionService | null;
}

export type FeedEvent =
  | { readonly type: 'progress'; readonly progress: ScanProgress }
  | { readonly type: 'graph'; readonly number: number; readonly stage: GraphStage }
  | { readonly type: 'done'; readonly outcome: ScanOutcome };

export const EMPTY_GRAPH: ArchitectureGraph = Object.freeze({
  version: 2,
  nodes: [],
  edges: [],
  diagnostics: [],
  gaps: [],
  inspectedEntries: 0,
});

/** At most one progress event per interval; the latest value always gets through. */
export const PROGRESS_INTERVAL_MS = 100;

export class StudioFeed {
  #state: StudioState = { graph: EMPTY_GRAPH, number: 0, stage: 'scanning', sessions: null };
  #progress: ScanProgress | null = null;
  #outcome: ScanOutcome | null = null;
  #listeners = new Set<(event: FeedEvent) => void>();
  #lastProgressAt = -Infinity;
  #pending: ReturnType<typeof setTimeout> | null = null;

  state(): StudioState {
    return this.#state;
  }

  progress(): ScanProgress | null {
    return this.#progress;
  }

  outcome(): ScanOutcome | null {
    return this.#outcome;
  }

  subscribe(listener: (event: FeedEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Publishes the next graph; fields not given keep their value except the graph and stage. */
  publish(update: Omit<StudioState, 'number' | 'sessions'> & { sessions?: SessionService | null }) {
    this.#state = {
      ...this.#state,
      ...update,
      sessions: update.sessions === undefined ? this.#state.sessions : update.sessions,
      number: this.#state.number + 1,
    };
    this.#emit({ type: 'graph', number: this.#state.number, stage: this.#state.stage });
  }

  /** Records progress; listeners hear at most one event per PROGRESS_INTERVAL_MS. */
  report(progress: ScanProgress): void {
    // Whole milliseconds: clocks may be fractional, and the stream carries counts.
    progress = { ...progress, elapsedMs: Math.round(progress.elapsedMs) };
    this.#progress = progress;
    const now = Date.now();
    const wait = this.#lastProgressAt + PROGRESS_INTERVAL_MS - now;
    if (wait <= 0) {
      this.#lastProgressAt = now;
      this.#emit({ type: 'progress', progress });
    } else if (this.#pending === null) {
      this.#pending = setTimeout(() => {
        this.#pending = null;
        this.#lastProgressAt = Date.now();
        if (this.#progress) this.#emit({ type: 'progress', progress: this.#progress });
      }, wait);
    }
  }

  /** The scan's outcome; only the first one counts. */
  finish(outcome: ScanOutcome): void {
    if (this.#outcome !== null) return;
    this.#outcome = outcome;
    if (this.#pending !== null) clearTimeout(this.#pending);
    this.#pending = null;
    this.#emit({ type: 'done', outcome });
  }

  #emit(event: FeedEvent): void {
    for (const listener of [...this.#listeners]) listener(event);
  }
}
