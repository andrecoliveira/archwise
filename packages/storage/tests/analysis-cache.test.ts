import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { CACHE_FORMAT, type AnalysisCacheKey, type CachedOutput } from '@archwise/application';
import { MAX_CACHED_OUTPUT_BYTES, MIGRATIONS, openStore, SCHEMA_VERSION } from '../src/index.js';
import { tempDir } from './helpers.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});
const dir = () => {
  const d = tempDir();
  cleanups.push(d.dispose);
  return d.path;
};

const key: AnalysisCacheKey = {
  workspaceId: 'ws-a',
  repositoryId: 'repo-root',
  analyzerId: 'ts-source',
  analyzerVersion: '1.2.0',
  format: CACHE_FORMAT,
  descriptorDigest: 'd'.repeat(64),
  inputDigest: 'i'.repeat(64),
};
const output: CachedOutput = {
  facts: [],
  gaps: [{ path: 'src/a.ts', reason: 'invalid-syntax' }],
  counts: [{ code: 'dynamic-target', package: null, count: 2 }],
};

async function storeWithWorkspace() {
  const store = await openStore(dir());
  cleanups.push(() => store.close());
  store.workspaces.resolve('/root/a', 'ws-a', '2026-11-30T00:00:00.000Z');
  return store;
}

test('an entry round-trips only when every key field matches', async () => {
  const store = await storeWithWorkspace();
  store.analysisCache.set(key, output);
  expect(store.analysisCache.get(key)).toEqual(output);
  for (const change of [
    { analyzerVersion: '1.3.0' },
    { format: CACHE_FORMAT + 1 },
    { descriptorDigest: 'x'.repeat(64) },
    { inputDigest: 'x'.repeat(64) },
    { repositoryId: 'repo-other' },
    { analyzerId: 'dockerfile' },
  ]) {
    expect(store.analysisCache.get({ ...key, ...change })).toBeNull();
  }
});

test('one entry per analysis: a new input replaces the old one', async () => {
  const store = await storeWithWorkspace();
  store.analysisCache.set(key, output);
  const next = { ...key, inputDigest: 'n'.repeat(64) };
  store.analysisCache.set(next, { ...output, gaps: [] });
  expect(store.analysisCache.get(key)).toBeNull();
  expect(store.analysisCache.get(next)).toEqual({ ...output, gaps: [] });
});

test('an oversized output is not stored', async () => {
  const store = await storeWithWorkspace();
  const huge: CachedOutput = {
    ...output,
    gaps: [{ path: 'x'.repeat(MAX_CACHED_OUTPUT_BYTES), reason: 'invalid-syntax' }],
  };
  store.analysisCache.set(key, huge);
  expect(store.analysisCache.get(key)).toBeNull();
});

test('a corrupt row reads as a miss', async () => {
  const d = dir();
  const store = await openStore(d);
  store.workspaces.resolve('/root/a', 'ws-a', '2026-11-30T00:00:00.000Z');
  store.analysisCache.set(key, output);
  store.close();
  const db = new DatabaseSync(join(d, 'archwise.db'));
  db.exec("UPDATE analysis_cache SET output = '{not json'");
  db.close();
  const reopened = await openStore(d);
  cleanups.push(() => reopened.close());
  expect(reopened.analysisCache.get(key)).toBeNull();
});

test('a version 2 store upgrades with an empty cache and keeps its workspaces', async () => {
  const d = dir();
  const v2 = await openStore(d, { migrations: MIGRATIONS.slice(0, 2) });
  v2.workspaces.resolve('/root/a', 'ws-a', '2026-11-16T00:00:00.000Z');
  v2.close();
  const current = await openStore(d);
  cleanups.push(() => current.close());
  expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(3);
  expect(current.backupPath).toMatch(/backup-v2-/);
  expect(current.workspaces.resolve('/root/a', 'ws-new', '2026-11-30T00:00:00.000Z').id).toBe(
    'ws-a',
  );
  expect(current.analysisCache.get(key)).toBeNull();
  current.analysisCache.set(key, output);
  expect(current.analysisCache.get(key)).toEqual(output);
});
