import { expect, test } from 'vitest';
import type { WatchHandlers, watchRoots } from '@archwise/discovery';
import { StudioFeed, type FeedEvent } from '@archwise/server';
import { BRANCH_STALE_REASON, createWatchMode } from '../src/watch-mode.js';

/** A fake watcher factory that hands back its handlers; `fail` makes the next call throw. */
function fakeWatcher() {
  const handlers: WatchHandlers[] = [];
  let closed = 0;
  let fail = false;
  const open = ((_roots: readonly string[], h: WatchHandlers) => {
    if (fail) throw Object.assign(new Error('nope'), { code: 'ENOSPC' });
    handlers.push(h);
    return { close: () => (closed += 1) };
  }) as unknown as typeof watchRoots;
  return {
    open,
    handlers,
    closed: () => closed,
    failNext: () => {
      fail = true;
    },
  };
}

function setup() {
  const feed = new StudioFeed();
  const events: string[] = [];
  feed.subscribe((event: FeedEvent) =>
    events.push(
      event.type === 'watch' ? `watch:${event.watch.state}:${event.watch.stale}` : event.type,
    ),
  );
  const scans: { first: boolean; reason: string; stale: boolean }[] = [];
  const watcher = fakeWatcher();
  const notices: string[] = [];
  const mode = createWatchMode({
    feed,
    roots: ['/w/shop'],
    watchRoots: watcher.open,
    scheduler: { quietMs: 5, maxWaitMs: 50 },
    notify: (message) => notices.push(message),
    scan: async (request) => {
      scans.push({ first: request.first, reason: request.reason, stale: feed.watch().stale });
    },
  });
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
    await mode.scheduler.idle();
  };
  return { feed, events, scans, watcher, notices, mode, settle };
}

test('the first scan runs before watching starts; changes rescan after the debounce', async () => {
  const { feed, events, scans, watcher, mode, settle } = setup();
  await mode.start();
  expect(scans).toEqual([{ first: true, reason: 'manual', stale: false }]);
  expect(feed.watch().state).toBe('watching');
  watcher.handlers[0]!.onEvent({ root: 0, kind: 'change' });
  watcher.handlers[0]!.onEvent({ root: 0, kind: 'change' });
  await settle();
  expect(scans.slice(1)).toEqual([{ first: false, reason: 'change', stale: false }]);
  expect(events).toEqual(['watch:watching:false', 'begin']);
  mode.stop();
});

test('a branch switch marks evidence stale until its rescan completes', async () => {
  const { feed, scans, watcher, mode, settle } = setup();
  await mode.start();
  watcher.handlers[0]!.onEvent({ root: 0, kind: 'head' });
  await settle();
  expect(scans[1]).toEqual({ first: false, reason: 'head', stale: true });
  expect(feed.watch()).toEqual({ state: 'watching', reason: null, stale: false });
  expect(BRANCH_STALE_REASON).toMatch(/branch changed/);
  mode.stop();
});

test('a watcher error restarts once and rescans; a second one stops watching', async () => {
  const { feed, scans, watcher, notices, mode, settle } = setup();
  await mode.start();
  watcher.handlers[0]!.onError({ root: 0, code: 'EMFILE' });
  await settle();
  expect(watcher.handlers).toHaveLength(2);
  expect(scans[1]!.reason).toBe('overflow');
  expect(notices).toEqual(['File watching restarted after EMFILE; rescanning.']);
  watcher.handlers[1]!.onError({ root: 0, code: 'EMFILE' });
  await settle();
  expect(feed.watch()).toMatchObject({ state: 'stopped' });
  expect(feed.watch().reason).toContain('Use Rescan');
  expect(scans[2]!.reason).toBe('overflow');
  expect(mode.control.rescan(false)).toBe('started');
  await settle();
  expect(scans).toHaveLength(4);
  mode.control.setPaused(true);
  expect(feed.watch().state).toBe('stopped');
  mode.stop();
});

test('pause stops rescans and resume catches up once', async () => {
  const { feed, scans, watcher, mode, settle } = setup();
  await mode.start();
  mode.control.setPaused(true);
  expect(feed.watch().state).toBe('paused');
  watcher.handlers[0]!.onEvent({ root: 0, kind: 'change' });
  watcher.handlers[0]!.onEvent({ root: 0, kind: 'head' });
  await settle();
  expect(scans).toHaveLength(1);
  expect(feed.watch().stale).toBe(false);
  mode.control.setPaused(false);
  await settle();
  expect(scans).toHaveLength(2);
  expect(feed.watch().state).toBe('watching');
  mode.stop();
});

test('a root that cannot be watched leaves rescans available', async () => {
  const { feed, watcher, mode } = setup();
  watcher.failNext();
  await mode.start();
  expect(feed.watch()).toMatchObject({ state: 'stopped' });
  expect(feed.watch().reason).toContain('ENOSPC');
  mode.stop();
});

test('a branch switch during a running scan stays stale until its own rescan', async () => {
  const feed = new StudioFeed();
  const watcher = fakeWatcher();
  const stale: boolean[] = [];
  let releaseFirstRescan: (() => void) | null = null;
  let runs = 0;
  const mode = createWatchMode({
    feed,
    roots: ['/w'],
    watchRoots: watcher.open,
    scheduler: { quietMs: 5, maxWaitMs: 50 },
    scan: async () => {
      runs += 1;
      if (runs === 2) await new Promise<void>((resolve) => (releaseFirstRescan = resolve));
      stale.push(feed.watch().stale);
    },
  });
  await mode.start();
  watcher.handlers[0]!.onEvent({ root: 0, kind: 'change' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(runs).toBe(2);
  watcher.handlers[0]!.onEvent({ root: 0, kind: 'head' });
  releaseFirstRescan!();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await mode.scheduler.idle();
  // The change rescan ended while the switch was pending: still stale then, cleared after.
  expect(stale).toEqual([false, true, true]);
  expect(feed.watch().stale).toBe(false);
  mode.stop();
});

test('a pause during the first scan holds once watching starts', async () => {
  const feed = new StudioFeed();
  const watcher = fakeWatcher();
  const mode = createWatchMode({
    feed,
    roots: ['/w'],
    watchRoots: watcher.open,
    scan: async () => {
      mode.control.setPaused(true);
    },
  });
  await mode.start();
  expect(feed.watch().state).toBe('paused');
  expect(mode.scheduler.paused).toBe(true);
  mode.stop();
});

test('clearing a stale branch keeps a stop message', async () => {
  const { feed, watcher, mode, settle } = setup();
  await mode.start();
  watcher.handlers[0]!.onEvent({ root: 0, kind: 'head' });
  watcher.handlers[0]!.onError({ root: 0, code: 'EMFILE' });
  watcher.handlers[1]!.onError({ root: 0, code: 'EMFILE' });
  await settle();
  expect(feed.watch()).toMatchObject({ state: 'stopped', stale: false });
  expect(feed.watch().reason).toContain('File watching stopped (EMFILE)');
  mode.stop();
});
