import { describe, expect, test } from 'vitest';
import { createHash } from 'node:crypto';
import { createMemoryAnalysisCache } from '@archwise/application';
import type {
  AnalysisResult,
  InventoryRequest,
  InventoryResult,
  WorkspaceInventory,
} from '@archwise/application';
import { BUILTIN_ANALYZERS } from '@archwise/analyzers';
import { StudioFeed, type FeedEvent } from '@archwise/server';
import { runLiveScan, type LiveScanDeps } from '../src/serve.js';
import { repository } from './inventory-fixture.js';

/* The live scan behind `--serve` (Phase 5b): progress, packages graph, complete graph, outcome. */

const result: InventoryResult = {
  version: 2,
  roots: ['/w/shop'],
  repositories: [repository({ id: 'repo-root', label: 'shop', path: '', nested: false })],
  listedEntries: 3,
  files: [],
  bytesRead: 0,
  skipped: {},
  truncated: null,
  durationMs: 1,
  diagnostics: [],
  manifests: [
    {
      repositoryId: 'repo-root',
      rootId: 'repo-root',
      path: 'package.json',
      name: 'shop',
      framework: null,
      dependencies: [],
      runtimeDependencies: [],
      devDependencies: [],
      workspaces: null,
      sha256: '0',
    },
  ],
};

/** An inventory that reports progress, then waits until released. */
function gatedInventory(): { inventory: WorkspaceInventory; release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  return {
    release,
    inventory: {
      async inspect(request: InventoryRequest) {
        request.onProgress?.({ listedEntries: 3, repository: 'shop', elapsedMs: 1 });
        await gate;
        request.signal?.throwIfAborted();
        return result;
      },
    },
  };
}

const deps = (inventory: WorkspaceInventory, extra: Partial<LiveScanDeps> = {}): LiveScanDeps => ({
  inventory,
  request: { roots: [{ path: '/w/shop' }], knownHomes: [] },
  analyzers: BUILTIN_ANALYZERS,
  signal: new AbortController().signal,
  startedAt: '2026-11-30T00:00:00.000Z',
  bytesPerFile: 1_048_576,
  openStore: async () => ({
    cache: undefined,
    record: () => ({ sessions: null, notices: ['Local session store disabled for this run.'] }),
  }),
  describeError: (error) => ({
    terminal: error instanceof Error ? error.message : 'Unknown error',
    browser: 'The scan failed; see the terminal for details.',
  }),
  ...extra,
});

describe('runLiveScan', () => {
  test('publishes progress, then the packages graph, then the complete graph', async () => {
    const feed = new StudioFeed();
    const seen: string[] = [];
    feed.subscribe((event: FeedEvent) =>
      seen.push(event.type === 'graph' ? `graph:${event.stage}` : event.type),
    );
    const { inventory, release } = gatedInventory();
    const running = runLiveScan(feed, deps(inventory));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(feed.state().stage).toBe('scanning');
    expect(feed.progress()).toMatchObject({
      phase: 'inventory',
      listedEntries: 3,
      repository: 'shop',
    });
    release();
    const outcome = await running;
    expect(outcome).toEqual({
      kind: 'complete',
      notices: ['Local session store disabled for this run.'],
    });
    expect(seen.filter((type) => type !== 'progress')).toEqual([
      'graph:packages',
      'graph:complete',
      'done',
    ]);
    expect(feed.state()).toMatchObject({ stage: 'complete', number: 2 });
    expect(feed.state().scan).toMatchObject({ listedEntries: 3 });
    expect(feed.state().excerpts).toBeDefined();
    expect(feed.outcome()).toEqual({ ok: true });
  });

  test('the store is prepared with the complete graph and its analysis', async () => {
    const feed = new StudioFeed();
    const { inventory, release } = gatedInventory();
    let prepared: { graph: unknown; analysis: AnalysisResult } | null = null;
    const running = runLiveScan(
      feed,
      deps(inventory, {
        openStore: async () => ({
          cache: undefined,
          record: (scan) => {
            prepared = { graph: scan.graph, analysis: scan.analysis };
            return { sessions: null, notices: [] };
          },
        }),
      }),
    );
    release();
    await running;
    expect(prepared!.graph).toBe(feed.state().graph);
    expect(prepared!.analysis.coverage.length).toBeGreaterThan(0);
  });

  test('the store opens before the analyzers and its cache serves them', async () => {
    const feed = new StudioFeed();
    const { inventory, release } = gatedInventory();
    const order: string[] = [];
    const cache = createMemoryAnalysisCache();
    const digest = { sha256Hex: (text: string) => createHash('sha256').update(text).digest('hex') };
    const scan = (into: StudioFeed) =>
      runLiveScan(
        into,
        deps(inventory, {
          openStore: async () => {
            order.push('open');
            return {
              cache: { store: cache, workspaceId: 'ws-1', digest },
              record: (recorded) => {
                order.push(
                  `record:${recorded.analysis.runs.filter((run) => run.reused).length}/${recorded.analysis.runs.length}`,
                );
                return { sessions: null, notices: [] };
              },
            };
          },
        }),
      );
    release();
    await scan(feed);
    await scan(new StudioFeed());
    expect(order[0]).toBe('open');
    const [, first, , second] = order;
    expect(first).toMatch(/^record:0\/\d+$/);
    const total = Number(first!.split('/')[1]);
    expect(total).toBeGreaterThan(0);
    expect(second).toBe(`record:${total}/${total}`);
  });

  test('a scan failing after the store opened closes it and keeps its notices', async () => {
    const feed = new StudioFeed();
    const { inventory, release } = gatedInventory();
    let closed = false;
    const broken = BUILTIN_ANALYZERS.map((analyzer) => ({
      ...analyzer,
      analyze: () => {
        throw new Error('never reached');
      },
    }));
    const running = runLiveScan(
      feed,
      deps(inventory, {
        analyzers: broken,
        openStore: async () => ({
          cache: undefined,
          record: () => {
            throw new Error('revision write failed');
          },
          abandon: () => {
            closed = true;
            return ['Store migrated; backup at /data/archwise.db.backup-v2-x.'];
          },
        }),
      }),
    );
    release();
    expect(await running).toEqual({
      kind: 'failed',
      message: 'revision write failed',
      notices: ['Store migrated; backup at /data/archwise.db.backup-v2-x.'],
    });
    expect(closed).toBe(true);
  });

  test('a failing scan finishes the feed with its message and publishes nothing', async () => {
    const feed = new StudioFeed();
    const inventory: WorkspaceInventory = {
      inspect: async () => {
        throw new Error('Path does not exist: --path /missing');
      },
    };
    expect(await runLiveScan(feed, deps(inventory))).toEqual({
      kind: 'failed',
      message: 'Path does not exist: --path /missing',
      notices: [],
    });
    expect(feed.state().stage).toBe('scanning');
    // The browser never gets the path; the terminal does.
    expect(feed.outcome()).toEqual({
      ok: false,
      message: 'The scan failed; see the terminal for details.',
    });
  });

  test('an aborted scan is cancelled', async () => {
    const feed = new StudioFeed();
    const controller = new AbortController();
    const { inventory, release } = gatedInventory();
    const running = runLiveScan(feed, deps(inventory, { signal: controller.signal }));
    controller.abort();
    release();
    expect(await running).toEqual({ kind: 'cancelled' });
    expect(feed.outcome()).toEqual({ ok: false, message: 'Scan cancelled.' });
  });
});
