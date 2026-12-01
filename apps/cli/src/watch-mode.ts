import { watchRoots as defaultWatchRoots, type RootWatcher } from '@archwise/discovery';
import type { StudioFeed, WatchControl } from '@archwise/server';
import { RescanScheduler, type RescanRequest, type SchedulerDeps } from './rescan-scheduler.js';

/*
 * `--serve --watch` (spec 2026-11-30 §6–§7): every scan, the first included, goes through one
 * scheduler, so scans never overlap. The watcher only triggers; each rescan walks the roots in
 * full (the consistency scan), and the content-keyed cache keeps it cheap.
 */

export const BRANCH_STALE_REASON =
  'The checked-out branch changed; evidence may be stale until the rescan completes.';

export interface WatchModeDeps {
  readonly feed: StudioFeed;
  /** Canonical absolute user roots. */
  readonly roots: readonly string[];
  /** Runs one scan into the feed; `first` publishes the preliminary packages graph too. */
  readonly scan: (request: RescanRequest & { readonly first: boolean }) => Promise<void>;
  readonly watchRoots?: typeof defaultWatchRoots;
  readonly scheduler?: Omit<SchedulerDeps, 'run'>;
  /** Terminal notices (watch stopped, restarted); never paths. */
  readonly notify?: (message: string) => void;
}

export interface WatchMode {
  readonly control: WatchControl;
  /** Runs the first scan, then starts watching. */
  start(): Promise<void>;
  stop(): void;
  readonly scheduler: RescanScheduler;
}

export function createWatchMode(deps: WatchModeDeps): WatchMode {
  const watchRoots = deps.watchRoots ?? defaultWatchRoots;
  const notify = deps.notify ?? (() => undefined);
  let first = true;
  let watcher: RootWatcher | null = null;
  let restarts = 0;
  let stopped = false;
  /** Branch switches seen; a scan clears `stale` only if none arrived after it started. */
  let heads = 0;

  const scheduler = new RescanScheduler({
    ...deps.scheduler,
    run: async (request) => {
      const isFirst = first;
      first = false;
      const headsAtStart = heads;
      if (!isFirst) deps.feed.begin();
      try {
        await deps.scan({ ...request, first: isFirst });
      } finally {
        const watch = deps.feed.watch();
        if (watch.stale && heads === headsAtStart) {
          // A stop message stays; only the stale notice clears.
          deps.feed.setWatch({
            stale: false,
            reason: watch.state === 'stopped' ? watch.reason : null,
          });
        }
      }
    },
  });

  const open = (): void => {
    watcher = watchRoots(deps.roots, {
      onEvent: (event) => {
        if (event.kind === 'head' && !scheduler.paused) {
          heads += 1;
          deps.feed.setWatch({ stale: true, reason: BRANCH_STALE_REASON });
        }
        scheduler.notify(event.kind);
      },
      onError: (error) => {
        watcher?.close();
        watcher = null;
        if (stopped) return;
        // Events may be lost: restart once, and rescan from scratch either way.
        if (restarts === 0) {
          restarts += 1;
          try {
            open();
            notify(`File watching restarted after ${error.code}; rescanning.`);
          } catch {
            stop(error.code);
          }
        } else {
          stop(error.code);
        }
        scheduler.overflow();
      },
    });
  };

  const stop = (code: string): void => {
    deps.feed.setWatch({
      state: 'stopped',
      reason: `File watching stopped (${code}). Use Rescan to update the graph.`,
    });
    notify(`File watching stopped (${code}); rescans stay available from the Studio.`);
  };

  return {
    scheduler,
    control: {
      setPaused(paused) {
        if (deps.feed.watch().state === 'stopped') return;
        if (paused) scheduler.pause();
        else scheduler.resume();
        deps.feed.setWatch({ state: paused ? 'paused' : 'watching' });
      },
      rescan: (fresh) => scheduler.rescan(fresh),
    },
    async start() {
      scheduler.rescan(false);
      await scheduler.idle();
      if (stopped) return;
      try {
        open();
        // A pause asked for during the first scan holds.
        deps.feed.setWatch({ state: scheduler.paused ? 'paused' : 'watching', reason: null });
      } catch (error) {
        stop((error as NodeJS.ErrnoException).code ?? 'EWATCH');
      }
    },
    stop() {
      stopped = true;
      watcher?.close();
      watcher = null;
      scheduler.stop();
    },
  };
}
