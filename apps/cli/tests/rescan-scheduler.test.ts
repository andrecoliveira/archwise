import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { RescanScheduler, type RescanRequest } from '../src/rescan-scheduler.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A scheduler whose runs stay open until released. */
function harness(options: { overflowEvents?: number } = {}) {
  const runs: RescanRequest[] = [];
  const releases: (() => void)[] = [];
  const scheduler = new RescanScheduler({
    now: () => Date.now(),
    run: (request) => {
      runs.push(request);
      return new Promise<void>((resolve) => releases.push(resolve));
    },
    ...options,
  });
  const release = async () => {
    releases.shift()?.();
    await vi.advanceTimersByTimeAsync(0);
  };
  return { scheduler, runs, release };
}

test('waits for 400 ms of quiet', async () => {
  const { scheduler, runs } = harness();
  scheduler.notify('change');
  await vi.advanceTimersByTimeAsync(300);
  scheduler.notify('change');
  await vi.advanceTimersByTimeAsync(399);
  expect(runs).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(runs).toEqual([{ reason: 'change', fresh: false }]);
});

test('under constant churn it runs at most 5 s after the first event', async () => {
  const { scheduler, runs } = harness();
  for (let t = 0; t < 5000; t += 200) {
    scheduler.notify('change');
    await vi.advanceTimersByTimeAsync(200);
  }
  expect(runs).toHaveLength(1);
});

test('never two scans at once: events during a scan queue exactly one more', async () => {
  const { scheduler, runs, release } = harness();
  scheduler.notify('change');
  await vi.advanceTimersByTimeAsync(400);
  expect(runs).toHaveLength(1);
  for (let i = 0; i < 3; i++) {
    scheduler.notify('change');
    await vi.advanceTimersByTimeAsync(400);
  }
  expect(runs).toHaveLength(1);
  await release();
  expect(runs).toHaveLength(2);
  await release();
  expect(runs).toHaveLength(2);
});

test('a branch switch rescans at once, and so does an overflow', async () => {
  const { scheduler, runs, release } = harness({ overflowEvents: 5 });
  scheduler.notify('head');
  expect(runs).toEqual([{ reason: 'head', fresh: false }]);
  await release();
  for (let i = 0; i < 6; i++) scheduler.notify('change');
  expect(runs[1]).toEqual({ reason: 'overflow', fresh: false });
  await release();
  scheduler.overflow();
  expect(runs[2]).toEqual({ reason: 'overflow', fresh: false });
});

test('paused: nothing runs; resuming with missed events runs once', async () => {
  const { scheduler, runs } = harness();
  scheduler.notify('change');
  scheduler.pause();
  await vi.advanceTimersByTimeAsync(1000);
  scheduler.notify('change');
  scheduler.notify('head');
  await vi.advanceTimersByTimeAsync(6000);
  expect(runs).toEqual([]);
  scheduler.resume();
  expect(runs).toEqual([{ reason: 'head', fresh: false }]);
});

test('paused without events, resuming runs nothing', async () => {
  const { scheduler, runs } = harness();
  scheduler.pause();
  scheduler.resume();
  await vi.advanceTimersByTimeAsync(1000);
  expect(runs).toEqual([]);
});

test('a manual rescan starts at once, or is busy while one runs', async () => {
  const { scheduler, runs, release } = harness();
  expect(scheduler.rescan(true)).toBe('started');
  expect(runs).toEqual([{ reason: 'manual', fresh: true }]);
  expect(scheduler.rescan(false)).toBe('busy');
  await release();
  expect(scheduler.running).toBe(false);
});

test('a failing run does not stop later ones', async () => {
  const runs: string[] = [];
  const scheduler = new RescanScheduler({
    run: async (request) => {
      runs.push(request.reason);
      throw new Error('boom');
    },
  });
  scheduler.rescan(false);
  await scheduler.idle();
  scheduler.notify('head');
  await scheduler.idle();
  expect(runs).toEqual(['manual', 'head']);
});
