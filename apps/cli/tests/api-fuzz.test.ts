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
let revisionId: string;

const SANDBOX = JSON.stringify({
  format: 'archwise-sandbox',
  version: 1,
  projectSignature: 'sig',
  nodes: [{ id: 'sandbox-0' }],
  connections: [],
  draft: { savedA: null, savedB: null },
});

beforeAll(async () => {
  server = await startLocalGraphServer(graph, { sessions: service(), ai: { provider } });
  cookie = (await fetch(server.bootstrapUrl, { redirect: 'manual' })).headers
    .get('set-cookie')!
    .split(';')[0]!;
  const current = (await (
    await fetch(`${server.address}/api/v1/sessions/current`, { headers: { cookie } })
  ).json()) as {
    id: string;
    revisionId: string;
  };
  sessionId = current.id;
  revisionId = current.revisionId;
  // Persist the session, so the routes that need a stored session get past their lookup.
  const saved = await fetch(`${server.address}/api/v1/sessions/${sessionId}/sandbox`, {
    method: 'PUT',
    headers: { cookie, origin: server.address, 'content-type': 'application/json' },
    body: SANDBOX,
  });
  expect(saved.status).toBe(200);
});
afterAll(() => server.close());

/**
 * One case: a route and method that can reach a handler, with a body built for it, mutated.
 * Never `/sessions/new` or `DELETE` on the session under test: those would end the session
 * every later case relies on.
 */
function caseFor(random: ReturnType<typeof seeded>): {
  method: string;
  path: string;
  body: string;
} {
  const session = `/api/v1/sessions/${sessionId}`;
  const mangle = (value: unknown) =>
    random.chance(0.5)
      ? mutate(random, JSON.stringify(value))
      : JSON.stringify(random.chance(0.5) ? value : jsonValue(random, 4));
  switch (random.int(9)) {
    case 0:
      return {
        method: 'PUT',
        path: `${session}/sandbox`,
        body: random.chance(0.7) ? mutate(random, SANDBOX) : JSON.stringify(jsonValue(random, 4)),
      };
    case 1:
      return {
        method: 'POST',
        path: `${session}/rebase`,
        body: mangle({
          sandbox: mutate(random, SANDBOX),
          plannedOn: random.chance(0.7) ? revisionId : 'rev-x',
        }),
      };
    case 2:
      return { method: 'PATCH', path: session, body: mangle({ label: 'Renamed' }) };
    case 3:
      return {
        method: 'POST',
        path: `${session}/${random.pick(['duplicate', 'resume'])}`,
        body: '{}',
      };
    case 4:
      return {
        method: random.pick(['PUT', 'DELETE']),
        path: `/api/v1/attestations/${random.pick(['node', 'edge'])}/${encodeURIComponent(random.pick(['package:a', 'x', '%']))}`,
        body: mangle({ verdict: random.pick(['confirmed', 'rejected', 'x']), note: 'n' }),
      };
    case 5:
      return {
        method: 'POST',
        path: '/api/v1/ai/preview',
        body: mangle({
          categories: ['graph', 'sandbox'],
          input: {
            sandbox: {
              components: [{ label: 'Cache', kind: 'cache' }],
              connections: [],
              notes: [],
            },
          },
        }),
      };
    case 6:
      return {
        method: 'POST',
        path: '/api/v1/ai/consent',
        body: mangle({ provider: 'fake', categories: ['graph'] }),
      };
    case 7:
      return {
        method: 'POST',
        path: '/api/v1/ai/ask',
        body: mangle({ previewHash: 'x'.repeat(64), message: 'hi' }),
      };
    default:
      return {
        method: random.pick(['POST', 'PUT', 'PATCH', 'DELETE']),
        path: random.pick([
          `${session}/unknown`,
          '/api/v1/watch',
          '/api/v1/sessions/ses-000000000000000000000000/sandbox',
        ]),
        body: mangle({}),
      };
  }
}

test('random writes never get a server error, and most reach a handler', async () => {
  const failures: string[] = [];
  let handled = 0;
  const seeds = fuzzSeeds();
  for (const seed of seeds) {
    const random = seeded(seed);
    const { method, path, body } = caseFor(random);
    const response = await fetch(`${server.address}${path}`, {
      method,
      headers: { cookie, origin: server.address, 'content-type': 'application/json' },
      body,
    });
    await response.arrayBuffer();
    if (response.status >= 500)
      failures.push(`seed ${seed}: ${method} ${path} -> ${response.status}`);
    if (response.status !== 404 && response.status !== 405) handled += 1;
  }
  expect(failures).toEqual([]);
  // Most cases must get past routing and lookup, or the fuzzing proves little.
  expect(handled / seeds.length).toBeGreaterThan(0.75);
  // Still serving, with the session under test intact.
  expect(
    (await fetch(`${server.address}/api/v1/sessions/${sessionId}`, { headers: { cookie } })).status,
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
