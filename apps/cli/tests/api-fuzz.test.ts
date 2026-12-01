import { createMemoryStore, SessionService, type IdGenerator } from '@archwise/application';
import { fuzzSeeds, jsonValue, mutate, seeded } from '@archwise/fuzz';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { ArchitectureGraph } from '../src/graph.js';
import { startLocalGraphServer, type AiOptions, type LocalServer } from '@archwise/server';
import { buildGraphRevision } from '../src/revision.js';

/*
 * Fuzzing (Phase 10a): random bodies, methods and paths on every route that writes never get a
 * 5xx from the local API; the server keeps answering afterwards.
 */

const graph: ArchitectureGraph = {
  version: 2,
  nodes: [],
  edges: [],
  diagnostics: [],
  gaps: [],
  inspectedEntries: 0,
};

function service(): SessionService {
  let n = 0;
  let second = 0;
  const ids: IdGenerator = {
    next: (prefix) => `${prefix}-${(++n).toString(16).padStart(24, '0')}`,
  };
  const opened = SessionService.open(
    {
      store: createMemoryStore(),
      clock: { now: () => new Date(Date.UTC(2026, 10, 16, 0, 0, second++)).toISOString() },
      ids,
      digest: { sha256Hex: (text) => text },
    },
    {
      rootPath: '/fuzz/root',
      view: JSON.stringify(graph),
      viewIdentity: JSON.stringify(graph),
      build: (revisionIds) =>
        buildGraphRevision(
          graph,
          {
            roots: ['/fuzz/root'],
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

const provider: NonNullable<AiOptions['provider']> = {
  id: 'fake',
  kind: 'local',
  displayName: 'Fake',
  model: 'fake',
  capabilities: { streaming: true, structured: false },
  async *complete() {
    yield 'ok';
  },
  estimateTokens: (text) => text.length,
};

let server: LocalServer;
let cookie: string;
let sessionId: string;

beforeAll(async () => {
  server = await startLocalGraphServer(graph, { sessions: service(), ai: { provider } });
  cookie = (await fetch(server.bootstrapUrl, { redirect: 'manual' })).headers
    .get('set-cookie')!
    .split(';')[0]!;
  const current = (await (
    await fetch(`${server.address}/api/v1/sessions/current`, { headers: { cookie } })
  ).json()) as {
    id: string;
  };
  sessionId = current.id;
});
afterAll(() => server.close());

const PATHS = () => [
  '/api/v1/sessions/new',
  `/api/v1/sessions/${sessionId}`,
  `/api/v1/sessions/${sessionId}/sandbox`,
  `/api/v1/sessions/${sessionId}/rebase`,
  `/api/v1/sessions/${sessionId}/duplicate`,
  `/api/v1/sessions/${sessionId}/resume`,
  '/api/v1/sessions/ses-000000000000000000000000/sandbox',
  '/api/v1/attestations/node/package%3Aa',
  '/api/v1/attestations/edge/%E0%A4%A',
  '/api/v1/ai/preview',
  '/api/v1/ai/consent',
  '/api/v1/ai/ask',
  '/api/v1/watch',
  '/api/v1/rescan',
];

test('random writes never get a server error', async () => {
  const failures: string[] = [];
  const sandbox = JSON.stringify({
    format: 'archwise-sandbox',
    version: 1,
    projectSignature: 'sig',
    nodes: [],
    connections: [],
    draft: {},
  });
  for (const seed of fuzzSeeds()) {
    const random = seeded(seed);
    const path = random.pick(PATHS());
    const method = random.pick(['POST', 'PUT', 'PATCH', 'DELETE']);
    const body = random.chance(0.3)
      ? mutate(
          random,
          JSON.stringify({ sandbox, plannedOn: 'rev-1', name: 'x', categories: ['graph'] }),
        )
      : JSON.stringify(jsonValue(random, 4));
    const response = await fetch(`${server.address}${path}`, {
      method,
      headers: { cookie, origin: server.address, 'content-type': 'application/json' },
      body,
    });
    await response.arrayBuffer();
    if (response.status >= 500)
      failures.push(`seed ${seed}: ${method} ${path} -> ${response.status}`);
  }
  expect(failures).toEqual([]);
  // Still serving.
  expect(
    (await fetch(`${server.address}/api/v1/sessions/current`, { headers: { cookie } })).status,
  ).toBe(200);
}, 120_000);

test('regression (fuzz seed 75): a JSON null, number or list body is refused, not a crash', async () => {
  for (const [method, path] of [
    ['POST', `/api/v1/sessions/${sessionId}/rebase`],
    ['PATCH', `/api/v1/sessions/${sessionId}`],
  ] as const) {
    for (const body of ['null', '7', '[]']) {
      const response = await fetch(`${server.address}${path}`, {
        method,
        headers: { cookie, origin: server.address, 'content-type': 'application/json' },
        body,
      });
      expect(response.status, `${method} ${path} with ${body}`).toBe(422);
    }
  }
});
