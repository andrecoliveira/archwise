import {
  createMemoryStore,
  SessionService,
  type IdGenerator,
  type Store,
} from '@archwise/application';
import { afterEach, expect, test } from 'vitest';
import type { ArchitectureGraph } from '../src/graph.js';
import { startLocalGraphServer, type LocalServer } from '@archwise/server';
import { buildGraphRevision } from '../src/revision.js';

/*
 * Reliability (Phase 10b): a store that cannot write (a full disk, a lock held too long) answers
 * 503 with a stable code, never a 500, keeps the last good save, and recovers when space returns.
 */

const graph: ArchitectureGraph = {
  version: 2,
  nodes: [],
  edges: [],
  diagnostics: [],
  gaps: [],
  inspectedEntries: 0,
};

/**
 * A memory store whose writes fail while `full` is set, as node:sqlite does on a full disk
 * (code ERR_SQLITE_ERROR, errcode 13). `bug` makes them throw a plain programming error instead.
 */
function fillableStore() {
  const store = createMemoryStore();
  const state = { full: false, bug: false };
  const fail = () => {
    if (state.full)
      throw Object.assign(new Error('database or disk is full'), {
        code: 'ERR_SQLITE_ERROR',
        errcode: 13,
      });
    if (state.bug) throw new TypeError('a programming error');
  };
  const WRITES = ['insert', 'update', 'delete', 'put', 'rename'];
  const guard = <T extends object>(repository: T): T =>
    new Proxy(repository, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver) as unknown;
        if (typeof value !== 'function') return value;
        const write = WRITES.some((name) => String(key).startsWith(name));
        return (...args: unknown[]) => {
          if (write) fail();
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  const guarded: Store = {
    ...store,
    sessions: guard(store.sessions),
    attestations: guard(store.attestations),
  };
  return { store: guarded, state };
}

function service(store: Store): SessionService {
  let n = 0;
  let second = 0;
  const ids: IdGenerator = {
    next: (prefix) => `${prefix}-${(++n).toString(16).padStart(24, '0')}`,
  };
  const opened = SessionService.open(
    {
      store,
      clock: { now: () => new Date(Date.UTC(2026, 11, 1, 0, 0, second++)).toISOString() },
      ids,
      digest: { sha256Hex: (t) => t },
    },
    {
      rootPath: '/r',
      view: JSON.stringify(graph),
      viewIdentity: JSON.stringify(graph),
      build: (revisionIds) =>
        buildGraphRevision(
          graph,
          {
            roots: ['/r'],
            repositories: [{ id: 'repo-root', label: 'root', path: '', nested: false }],
            manifests: [],
            truncated: null,
          },
          revisionIds,
        ),
    },
  );
  if (!opened.ok) throw new Error(opened.error);
  return opened.value;
}

const sandbox = (components: number) =>
  JSON.stringify({
    format: 'archwise-sandbox',
    version: 1,
    projectSignature: 'sig',
    nodes: Array.from({ length: components }, (_, i) => ({ id: `sandbox-${i}` })),
    connections: [],
    draft: { savedA: null, savedB: null },
  });

let server: LocalServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});

test('a full disk answers 503, keeps the last good save, and recovers', async () => {
  const { store, state } = fillableStore();
  server = await startLocalGraphServer(graph, { sessions: service(store) });
  const cookie = (await fetch(server.bootstrapUrl, { redirect: 'manual' })).headers
    .get('set-cookie')!
    .split(';')[0]!;
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`${server!.address}${path}`, {
      ...init,
      headers: { cookie, origin: server!.address, 'content-type': 'application/json' },
    });
  const { id } = (await (await call('/api/v1/sessions/current')).json()) as { id: string };
  expect(
    (await call(`/api/v1/sessions/${id}/sandbox`, { method: 'PUT', body: sandbox(1) })).status,
  ).toBe(200);

  state.full = true;
  const refused = await call(`/api/v1/sessions/${id}/sandbox`, { method: 'PUT', body: sandbox(2) });
  expect(refused.status).toBe(503);
  expect(await refused.json()).toEqual({ error: 'store-unavailable' });
  // The last good save is intact.
  const kept = (await (await call(`/api/v1/sessions/${id}`)).json()) as { sandbox: string };
  expect(JSON.parse(kept.sandbox)).toMatchObject({ nodes: [{ id: 'sandbox-0' }] });

  state.full = false;
  expect(
    (await call(`/api/v1/sessions/${id}/sandbox`, { method: 'PUT', body: sandbox(2) })).status,
  ).toBe(200);
  // The server kept answering throughout.
  expect((await call('/api/v1/sessions/current')).status).toBe(200);
});

test('attestations get the same 503; a programming error is still a 500', async () => {
  const { store, state } = fillableStore();
  server = await startLocalGraphServer(graph, { sessions: service(store) });
  const cookie = (await fetch(server.bootstrapUrl, { redirect: 'manual' })).headers
    .get('set-cookie')!
    .split(';')[0]!;
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`${server!.address}${path}`, {
      ...init,
      headers: { cookie, origin: server!.address, 'content-type': 'application/json' },
    });
  const { id } = (await (await call('/api/v1/sessions/current')).json()) as { id: string };
  state.full = true;
  const attest = await call('/api/v1/attestations/node/package%3Aa', {
    method: 'PUT',
    body: JSON.stringify({ verdict: 'confirmed' }),
  });
  expect(attest.status).toBe(503);
  expect(await attest.json()).toEqual({ error: 'store-unavailable' });
  state.full = false;
  state.bug = true;
  const broken = await call(`/api/v1/sessions/${id}/sandbox`, { method: 'PUT', body: sandbox(1) });
  expect(broken.status).toBe(500);
});
