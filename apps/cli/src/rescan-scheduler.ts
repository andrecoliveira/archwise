/*
 * When watch mode rescans (spec 2026-11-30 §6): after 400 ms without events, at most 5 s after
 * the first one under constant churn, never two scans at once (events during a scan queue one
 * more), nothing while paused. A branch switch or an overflow rescans at once.
 */

export type RescanReason = 'change' | 'head' | 'overflow' | 'manual';

export interface RescanRequest {
  readonly reason: RescanReason;
  readonly fresh: boolean;
}

export interface SchedulerDeps {
  readonly run: (request: RescanRequest) => Promise<void>;
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  readonly quietMs?: number;
  readonly maxWaitMs?: number;
  /** Events in one window above which the watcher counts as overflowed. */
  readonly overflowEvents?: number;
}

export const QUIET_MS = 400;
export const MAX_WAIT_MS = 5000;
export const OVERFLOW_EVENTS = 10_000;

const rank: Readonly<Record<RescanReason, number>> = { change: 0, head: 1, overflow: 2, manual: 3 };

export class RescanScheduler {
  readonly #deps: Required<Omit<SchedulerDeps, 'run'>> & Pick<SchedulerDeps, 'run'>;
  #timer: unknown = null;
  #firstEventAt: number | null = null;
  #events = 0;
  #running: Promise<void> | null = null;
  #queued: RescanRequest | null = null;
  #paused = false;
  /** Set while paused: what to run on resume. */
  #missed: RescanRequest | null = null;
  #window: RescanRequest | null = null;

  constructor(deps: SchedulerDeps) {
    this.#deps = {
      now: Date.now,
      setTimer: (callback, ms) => setTimeout(callback, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      quietMs: QUIET_MS,
      maxWaitMs: MAX_WAIT_MS,
      overflowEvents: OVERFLOW_EVENTS,
      ...deps,
    };
  }

  get paused(): boolean {
    return this.#paused;
  }

  get running(): boolean {
    return this.#running !== null;
  }

  /** One watcher event. */
  notify(kind: 'change' | 'head'): void {
    if (kind === 'head') {
      this.#now({ reason: 'head', fresh: false });
      return;
    }
    if (this.#paused) {
      this.#missed = merge(this.#missed, { reason: 'change', fresh: false });
      return;
    }
    this.#events += 1;
    const reason: RescanReason = this.#events > this.#deps.overflowEvents ? 'overflow' : 'change';
    this.#window = merge(this.#window, { reason, fresh: false });
    if (reason === 'overflow') {
      this.#fire();
      return;
    }
    const now = this.#deps.now();
    this.#firstEventAt ??= now;
    const ceiling = this.#firstEventAt + this.#deps.maxWaitMs - now;
    this.#clear();
    this.#timer = this.#deps.setTimer(
      () => this.#fire(),
      Math.max(0, Math.min(this.#deps.quietMs, ceiling)),
    );
  }

  /** The watcher lost events (an error, a restart): rescan now. */
  overflow(): void {
    this.#now({ reason: 'overflow', fresh: false });
  }

  /** A rescan asked for in the Studio; `busy` while one runs. */
  rescan(fresh: boolean): 'started' | 'busy' {
    if (this.#running !== null) return 'busy';
    this.#clear();
    this.#window = null;
    this.#firstEventAt = null;
    this.#events = 0;
    this.#start({ reason: 'manual', fresh });
    return 'started';
  }

  pause(): void {
    this.#paused = true;
    if (this.#timer !== null || this.#window !== null) {
      this.#missed = merge(this.#missed, this.#window ?? { reason: 'change', fresh: false });
    }
    this.#clear();
    this.#window = null;
    this.#firstEventAt = null;
    this.#events = 0;
  }

  resume(): void {
    if (!this.#paused) return;
    this.#paused = false;
    const missed = this.#missed;
    this.#missed = null;
    if (missed !== null) this.#request(missed);
  }

  /** Resolves when no scan runs or is queued; for tests and shutdown. */
  async idle(): Promise<void> {
    while (this.#running !== null) await this.#running;
  }

  stop(): void {
    this.#clear();
    this.#queued = null;
    this.#missed = null;
    this.#window = null;
  }

  #now(request: RescanRequest): void {
    if (this.#paused) {
      this.#missed = merge(this.#missed, request);
      return;
    }
    this.#window = merge(this.#window, request);
    this.#fire();
  }

  #fire(): void {
    this.#clear();
    const request = this.#window ?? { reason: 'change', fresh: false };
    this.#window = null;
    this.#firstEventAt = null;
    this.#events = 0;
    this.#request(request);
  }

  #request(request: RescanRequest): void {
    if (this.#running !== null) {
      this.#queued = merge(this.#queued, request);
      return;
    }
    this.#start(request);
  }

  #start(request: RescanRequest): void {
    const run = (async () => {
      try {
        await this.#deps.run(request);
      } catch {
        // The run reports its own failure; the scheduler keeps going.
      }
    })();
    this.#running = run.finally(() => {
      this.#running = null;
      const next = this.#queued;
      this.#queued = null;
      if (next !== null && !this.#paused) this.#start(next);
      else if (next !== null) this.#missed = merge(this.#missed, next);
    });
  }

  #clear(): void {
    if (this.#timer !== null) this.#deps.clearTimer(this.#timer);
    this.#timer = null;
  }
}

/** Two pending requests become one: the stronger reason, fresh if either was. */
function merge(a: RescanRequest | null, b: RescanRequest): RescanRequest {
  if (a === null) return b;
  return {
    reason: rank[b.reason] > rank[a.reason] ? b.reason : a.reason,
    fresh: a.fresh || b.fresh,
  };
}
