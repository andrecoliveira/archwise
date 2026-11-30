import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import {
  analysisInputs,
  analyzerInputs,
  runAnalyzers,
  type Analyzer,
  type StoredScan,
} from '@archwise/application';
import { BUILTIN_ANALYZERS } from '@archwise/analyzers';
import { filesystemInventory } from '@archwise/discovery';
import { buildArchitectureGraph } from '../src/graph.js';
import { scanRecord } from '../src/inventory-output.js';
import { openScanStore, recordDiscovery, scanCache } from '../src/store-runtime.js';

/*
 * Phase 6 exit gate (spec 2026-11-30 §14): a one-file change reruns only the analyses that read
 * that file and records a traceable child revision; analyzer and format upgrades invalidate.
 */

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});
const temp = (prefix: string): string => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
};

function write(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

function project(): string {
  const root = temp('archwise-incremental-');
  write(root, {
    'package.json': JSON.stringify({ name: 'shop', private: true, workspaces: ['apps/*'] }),
    'apps/api/package.json': JSON.stringify({
      name: '@shop/api',
      dependencies: { express: '^4.0.0' },
    }),
    'apps/api/src/server.ts':
      "import express from 'express';\nconst app = express();\napp.get('/orders', h);\n",
    'apps/web/package.json': JSON.stringify({ name: '@shop/web', dependencies: { react: '^18' } }),
    'apps/web/src/main.ts': "fetch('/orders');\n",
    'compose.yaml': 'services:\n  db:\n    image: postgres:16\n',
  });
  return root;
}

let clock = 0;
const stamp = (): string => new Date(Date.UTC(2026, 10, 30) + 1000 * ++clock).toISOString();

async function scan(
  root: string,
  dataDir: string,
  options: { fresh?: boolean; analyzers?: readonly Analyzer[]; format?: number } = {},
) {
  const analyzers = options.analyzers ?? BUILTIN_ANALYZERS;
  const result = await filesystemInventory.inspect({
    roots: [{ path: root }],
    knownHomes: [],
    inputs: analyzerInputs(analyzers),
  });
  const opened = await openScanStore({ enabled: true, dataDir, rootPaths: result.roots });
  const cache = scanCache(opened, options.fresh ?? false);
  const analysis = runAnalyzers({
    analyzers,
    repositories: analysisInputs(result),
    ...(cache
      ? { cache: { ...cache, ...(options.format ? { format: options.format } : {}) } }
      : {}),
  });
  const graph = buildArchitectureGraph(result, analysis);
  const runtime = recordDiscovery(opened, {
    rootPaths: result.roots,
    scan: result,
    scanRecord: scanRecord(result, stamp(), stamp()),
    graph,
    analysis,
  });
  if (runtime.kind !== 'ready') throw new Error('store not ready');
  const service = runtime.service;
  const scanned = service.lastScan() as StoredScan;
  const revisionId = service.currentRevisionId;
  const stored = runtime.store.revisions.get(service.workspaceId, revisionId)!;
  runtime.store.close();
  return { analysis, graph, scanned, revisionId, stored, notices: runtime.notices };
}

const reran = (scanned: StoredScan) =>
  scanned.analyses!.reran.map((run) => `${run.repositoryId}:${run.analyzerId}`);

test('a one-file change reruns only the analyses reading it, as a traceable child revision', async () => {
  const root = project();
  const data = temp('archwise-data-');
  const first = await scan(root, data);
  expect(first.scanned.analyses!.reused).toBe(0);
  expect(first.scanned.analyses!.total).toBe(first.analysis.runs.length);
  expect(first.scanned.changes).toBeUndefined();
  expect(first.notices).toContain(`Revision ${first.revisionId} (first revision).`);

  write(root, {
    'apps/api/src/server.ts':
      "import express from 'express';\nconst app = express();\napp.get('/orders', h);\napp.post('/refunds', h);\n",
  });
  const second = await scan(root, data);
  expect(reran(second.scanned)).toEqual(['repo-root:ts-source']);
  expect(second.scanned.analyses!.reused).toBe(second.scanned.analyses!.total - 1);
  expect(second.stored.revision.parentRevisionId).toBe(first.revisionId);
  expect(second.revisionId).not.toBe(first.revisionId);
  expect(second.scanned.changes!.changed).toBeGreaterThan(0);
  expect(second.notices).toContain(
    `Reanalyzed 1 of ${second.scanned.analyses!.total} analyses (${second.scanned.analyses!.total - 1} reused).`,
  );
  expect(second.notices.some((line) => line.includes(`(child of ${first.revisionId})`))).toBe(true);
  const api = second.graph.nodes.find((node) => node.label === '@shop/api')!;
  expect(api.routes?.map((route) => `${route.method} ${route.path}`)).toEqual([
    'GET /orders',
    'POST /refunds',
  ]);

  const third = await scan(root, data);
  expect(third.scanned.analyses!.reused).toBe(third.scanned.analyses!.total);
  expect(third.revisionId).toBe(second.revisionId);
  expect(third.scanned.changes).toEqual({ added: 0, removed: 0, changed: 0 });
  expect(third.notices).toContain(`Revision ${second.revisionId} unchanged.`);
});

test('a cached rescan produces the same graph as a fresh one', async () => {
  const root = project();
  const data = temp('archwise-data-');
  await scan(root, data);
  const cached = await scan(root, data);
  const fresh = await scan(root, data, { fresh: true });
  expect(cached.scanned.analyses!.reused).toBe(cached.scanned.analyses!.total);
  expect(fresh.scanned.analyses!.reused).toBe(0);
  expect(cached.graph).toEqual(fresh.graph);
});

test('an analyzer upgrade or a cache format upgrade reanalyzes', async () => {
  const root = project();
  const data = temp('archwise-data-');
  await scan(root, data);
  const upgraded = BUILTIN_ANALYZERS.map((analyzer) =>
    analyzer.descriptor.id === 'docker-compose'
      ? { ...analyzer, descriptor: { ...analyzer.descriptor, version: '99.0.0' } }
      : analyzer,
  );
  const afterUpgrade = await scan(root, data, { analyzers: upgraded });
  expect(reran(afterUpgrade.scanned)).toEqual(['repo-root:docker-compose']);
  const afterFormat = await scan(root, data, { analyzers: upgraded, format: 999 });
  expect(afterFormat.scanned.analyses!.reused).toBe(0);
});
