import { expect, test, vi } from 'vitest';
import {
  connectLive,
  connectionLine,
  isLiveStatus,
  isPreliminary,
  liveBanner,
  liveLine,
  type LiveStatus,
} from './live-scan.js';

const status = (overrides: Partial<LiveStatus> = {}): LiveStatus => ({
  graph: { number: 0, stage: 'scanning' },
  progress: null,
  done: null,
  ...overrides,
});

test('isLiveStatus validates the status payload', () => {
  expect(isLiveStatus(status())).toBe(true);
  expect(
    isLiveStatus(
      status({
        progress: { phase: 'inventory', listedEntries: 3, repository: 'shop', elapsedMs: 1 },
        done: { ok: false, message: 'x' },
      }),
    ),
  ).toBe(true);
  expect(isLiveStatus({ graph: { number: 0, stage: 'later' }, progress: null, done: null })).toBe(
    false,
  );
  expect(
    isLiveStatus({ graph: { number: -1, stage: 'complete' }, progress: null, done: null }),
  ).toBe(false);
  expect(isLiveStatus(null)).toBe(false);
  // Elapsed time is a duration, not a count: a fractional value is valid (a live scan sent one).
  expect(
    isLiveStatus(
      status({
        progress: { phase: 'inventory', listedEntries: 3, repository: 'shop', elapsedMs: 12.5 },
      }),
    ),
  ).toBe(true);
});

test('the status line follows the phase, and is empty once complete', () => {
  expect(liveLine(status())).toBe('Scanning…');
  expect(
    liveLine(
      status({
        progress: { phase: 'inventory', listedEntries: 12340, repository: 'shop', elapsedMs: 1 },
      }),
    ),
  ).toBe('Scanning · 12,340 entries · shop');
  expect(
    liveLine(
      status({
        graph: { number: 1, stage: 'packages' },
        progress: { phase: 'analysis', listedEntries: 3, repository: 'shop', elapsedMs: 1 },
      }),
    ),
  ).toBe('Analyzing files…');
  expect(liveLine(status({ graph: { number: 2, stage: 'complete' }, done: { ok: true } }))).toBe(
    '',
  );
  expect(liveLine(status({ done: { ok: false, message: 'Path does not exist' } }))).toBe(
    'Scan failed: Path does not exist',
  );
});

test('the banner explains a packages-only graph', () => {
  expect(liveBanner(status({ graph: { number: 1, stage: 'packages' } }))).toBe(
    'Packages found; analyzing files…',
  );
  expect(liveBanner(status({ graph: { number: 2, stage: 'complete' } }))).toBeNull();
  // A scan that failed after the packages graph says so, not "analyzing".
  expect(
    liveBanner(
      status({ graph: { number: 1, stage: 'packages' }, done: { ok: false, message: 'x' } }),
    ),
  ).toBeNull();
});

test('a graph is preliminary only while the scan runs', () => {
  expect(isPreliminary(null)).toBe(false);
  expect(isPreliminary(status({ graph: { number: 1, stage: 'packages' } }))).toBe(true);
  expect(isPreliminary(status({ graph: { number: 2, stage: 'complete' } }))).toBe(false);
  expect(
    isPreliminary(
      status({ graph: { number: 1, stage: 'packages' }, done: { ok: false, message: 'x' } }),
    ),
  ).toBe(false);
});

test('connection lines say what to do', () => {
  expect(connectionLine('open')).toBeNull();
  expect(connectionLine('reconnecting')).toBe('Connection lost; reconnecting…');
  expect(connectionLine('closed')).toContain('Restart Archwise');
});

class FakeSource {
  static last: FakeSource;
  listeners = new Map<string, ((event: MessageEvent) => void)[]>();
  onerror: (() => void) | null = null;
  readyState = 1;
  closed = false;
  constructor(readonly url: string) {
    FakeSource.last = this;
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(new MessageEvent(type, { data: JSON.stringify(data) }));
    }
  }
}

test('connectLive forwards events, reports a lost connection and ignores bad data', () => {
  const onGraph = vi.fn();
  const onProgress = vi.fn();
  const onDone = vi.fn();
  const onConnection = vi.fn();
  const stop = connectLive(
    { onGraph, onProgress, onDone, onConnection },
    (url) => new FakeSource(url) as unknown as EventSource,
  );
  const source = FakeSource.last;
  expect(source.url).toBe('/api/v1/events');
  source.emit('graph', { number: 1, stage: 'packages' });
  source.emit('progress', {
    phase: 'analysis',
    listedEntries: 3,
    repository: 'shop',
    elapsedMs: 1,
  });
  source.emit('graph', { number: 'x', stage: 'packages' });
  source.onerror?.();
  source.emit('ping', {});
  source.emit('done', { ok: true });
  source.readyState = 2;
  source.onerror?.();
  expect(onGraph.mock.calls).toEqual([[{ number: 1, stage: 'packages' }]]);
  expect(onProgress).toHaveBeenCalledOnce();
  expect(onDone).toHaveBeenCalledWith({ ok: true });
  expect(onConnection.mock.calls).toEqual([['reconnecting'], ['open'], ['closed']]);
  stop();
  expect(source.closed).toBe(true);
});
