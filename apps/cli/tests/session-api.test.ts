import { createMemoryStore, SessionService, type IdGenerator } from '@archwise/application';
import { afterEach, expect, test } from 'vitest';
import type { ArchitectureGraph } from '../src/graph.js';
import { startLocalGraphServer, type LocalServer } from '@archwise/server';
import { buildGraphRevision } from '../src/revision.js';

const graph: ArchitectureGraph = {
  version: 2,
  nodes: [],
  edges: [],
  diagnostics: [],
  gaps: [],
  inspectedEntries: 0,
};

const hexIds = (): IdGenerator => {
  let n = 0;
  return { next: (prefix) => `${prefix}-${(++n).toString(16).padStart(24, '0')}` };
};

function service(): SessionService {
  let second = 0;
  const opened = SessionService.open(
    {
      store: createMemoryStore(),
      clock: { now: () => new Date(Date.UTC(2026, 10, 16, 0, 0, second++)).toISOString() },
      ids: hexIds(),
      digest: { sha256Hex: (text) => text },
    },
    {
      rootPath: '/secret/absolute/root',
      view: JSON.stringify(graph),
      viewIdentity: JSON.stringify(graph),
      build: (ids) =>
        buildGraphRevision(
          graph,
          {
            roots: ['/secret/absolute/root'],
            repositories: [{ id: 'repo-root', label: 'root', path: '', nested: false }],
            manifests: [],
            truncated: null,
          },
          ids,
        ),
    },
  );
  if (!opened.ok) throw new Error(opened.error);
  return opened.value;
}

const sandbox = (components = 1) =>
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

async function start(sessions: SessionService | null = service()) {
  server = await startLocalGraphServer(graph, { sessions });
  const bootstrap = await fetch(server.bootstrapUrl, { redirect: 'manual' });
  const cookie = bootstrap.headers.get('set-cookie')!.split(';')[0]!;
  const call = (path: string, init: RequestInit & { json?: boolean } = {}) =>
    fetch(`${server!.address}${path}`, {
      ...init,
      headers: {
        cookie,
        ...(init.method && init.method !== 'GET' ? { origin: server!.address } : {}),
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  return { call, address: server.address };
}

test('session routes require the session capability', async () => {
  server = await startLocalGraphServer(graph, { sessions: service() });
  for (const path of ['/api/v1/sessions/current', '/api/v1/sessions']) {
    expect((await fetch(`${server.address}${path}`)).status).toBe(401);
  }
});

test('a reserved session is persisted on first save and then listed', async () => {
  const { call } = await start();
  const current = (await (await call('/api/v1/sessions/current')).json()) as {
    id: string;
    persisted: boolean;
    storeEnabled: boolean;
  };
  expect(current).toMatchObject({ persisted: false, storeEnabled: true });
  expect((await call(`/api/v1/sessions/${current.id}`)).status).toBe(404);

  const saved = await call(`/api/v1/sessions/${current.id}/sandbox`, {
    method: 'PUT',
    body: sandbox(2),
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({ id: current.id, componentCount: 2 });

  const list = (await (await call('/api/v1/sessions')).json()) as { sessions: { id: string }[] };
  expect(list.sessions.map((s) => s.id)).toEqual([current.id]);

  const detail = await call(`/api/v1/sessions/${current.id}`);
  expect(detail.status).toBe(200);
  const body = (await detail.json()) as { sandbox: string; view: unknown; baseIsCurrent: boolean };
  expect(body.sandbox).toBe(sandbox(2));
  expect(body.view).toEqual(graph);
  expect(body.baseIsCurrent).toBe(true);
});

test('rename, resume and delete', async () => {
  const { call } = await start();
  const { id } = (await (await call('/api/v1/sessions/current')).json()) as { id: string };
  await call(`/api/v1/sessions/${id}/sandbox`, { method: 'PUT', body: sandbox() });

  const renamed = await call(`/api/v1/sessions/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ label: 'Cache experiment' }),
  });
  expect(renamed.status).toBe(200);
  expect(await renamed.json()).toMatchObject({ label: 'Cache experiment' });

  const badLabel = await call(`/api/v1/sessions/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ label: '' }),
  });
  expect(badLabel.status).toBe(422);
  expect(await badLabel.json()).toEqual({ error: 'invalid-label' });

  const resumed = await call(`/api/v1/sessions/${id}/resume`, { method: 'POST' });
  expect(resumed.status).toBe(200);

  expect((await call(`/api/v1/sessions/${id}`, { method: 'DELETE' })).status).toBe(204);
  expect((await call(`/api/v1/sessions/${id}`)).status).toBe(404);
  const current = (await (await call('/api/v1/sessions/current')).json()) as { id: string };
  expect(current.id).not.toBe(id);
});

test('invalid sandbox payloads are rejected with stable codes', async () => {
  const { call } = await start();
  const { id } = (await (await call('/api/v1/sessions/current')).json()) as { id: string };
  const invalid = await call(`/api/v1/sessions/${id}/sandbox`, { method: 'PUT', body: '{}' });
  expect(invalid.status).toBe(422);
  expect(await invalid.json()).toEqual({ error: 'invalid-sandbox' });

  const tooLarge = await call(`/api/v1/sessions/${id}/sandbox`, {
    method: 'PUT',
    body: ' '.repeat(300_001),
  });
  expect(tooLarge.status).toBe(413);
});

test('mutations require same-origin requests with JSON bodies', async () => {
  const { call, address } = await start();
  const { id } = (await (await call('/api/v1/sessions/current')).json()) as { id: string };
  const noOrigin = await call(`/api/v1/sessions/${id}/sandbox`, {
    method: 'PUT',
    body: sandbox(),
    headers: { origin: '' },
  });
  expect(noOrigin.status).toBe(403);

  const wrongType = await call(`/api/v1/sessions/${id}/sandbox`, {
    method: 'PUT',
    body: sandbox(),
    headers: { 'content-type': 'text/plain', origin: address },
  });
  expect(wrongType.status).toBe(415);
});

test.each(['/api/v1/sessions/..%2F..%2Fetc', `/api/v1/sessions/ses-${'a'.repeat(200)}`])(
  'path-like or oversized ids are 404 without echo: %s',
  async (path) => {
    const { call } = await start();
    const response = await call(path);
    expect(response.status).toBe(404);
    const text = await response.text();
    expect(text).not.toContain('etc');
    expect(text).not.toContain('aaaaaaaa');
  },
);

test('responses never contain the absolute workspace root', async () => {
  const { call } = await start();
  const { id } = (await (await call('/api/v1/sessions/current')).json()) as { id: string };
  await call(`/api/v1/sessions/${id}/sandbox`, { method: 'PUT', body: sandbox() });
  for (const path of ['/api/v1/sessions/current', '/api/v1/sessions', `/api/v1/sessions/${id}`]) {
    expect(await (await call(path)).text()).not.toContain('/secret/absolute/root');
  }
});

test('without a store the API reports it is disabled', async () => {
  const { call } = await start(null);
  expect(await (await call('/api/v1/sessions/current')).json()).toEqual({
    id: null,
    persisted: false,
    storeEnabled: false,
  });
  expect((await call('/api/v1/sessions')).status).toBe(404);
});

test('non-session routes still reject mutating methods', async () => {
  const { call } = await start();
  expect((await call('/api/v1/graph', { method: 'POST' })).status).toBe(405);
});

test('POST /new reserves a fresh current session for same-origin callers', async () => {
  const { call } = await start();
  const before = (await (await call('/api/v1/sessions/current')).json()) as { id: string };
  const denied = await call('/api/v1/sessions/new', { method: 'POST', headers: { origin: '' } });
  expect(denied.status).toBe(403);
  const created = await call('/api/v1/sessions/new', { method: 'POST' });
  expect(created.status).toBe(200);
  const body = (await created.json()) as { id: string; persisted: boolean; storeEnabled: boolean };
  expect(body).toMatchObject({ persisted: false, storeEnabled: true });
  expect(body.id).not.toBe(before.id);
});

test('attestations: put, list, replace and delete by view id, behind the session', async () => {
  const { call, address } = await start();
  const id = encodeURIComponent('calls:package:repo-a/package.json->package:repo-b/package.json');
  const path = `/api/v1/attestations/edge/${id}`;
  expect((await fetch(`${address}/api/v1/attestations`)).status).toBe(401);
  const put = await call(path, {
    method: 'PUT',
    body: JSON.stringify({ verdict: 'confirmed', note: 'we call billing here' }),
  });
  expect(put.status).toBe(200);
  expect(await put.json()).toMatchObject({
    subjectKind: 'edge',
    subjectId: 'calls:package:repo-a/package.json->package:repo-b/package.json',
    verdict: 'confirmed',
    note: 'we call billing here',
  });
  await call(path, { method: 'PUT', body: JSON.stringify({ verdict: 'rejected' }) });
  const listed = (await (await call('/api/v1/attestations')).json()) as {
    attestations: { verdict: string; note: unknown }[];
  };
  expect(listed.attestations).toMatchObject([{ verdict: 'rejected', note: null }]);
  expect(JSON.stringify(listed)).not.toContain('/secret/absolute/root');
  expect((await call(path, { method: 'DELETE' })).status).toBe(204);
  expect((await call(path, { method: 'DELETE' })).status).toBe(404);
});

test('attestation mutations need a same origin, JSON and a valid body', async () => {
  const { call } = await start();
  const path = '/api/v1/attestations/node/package%3Aa';
  const status = async (init: RequestInit) => (await call(path, init)).status;
  expect(
    await status({
      method: 'PUT',
      body: '{"verdict":"confirmed"}',
      headers: { origin: 'http://evil.test' },
    }),
  ).toBe(403);
  expect(
    await status({
      method: 'PUT',
      body: '{"verdict":"confirmed"}',
      headers: { 'content-type': 'text/plain' },
    }),
  ).toBe(415);
  expect(await status({ method: 'PUT', body: '{"verdict":"maybe"}' })).toBe(422);
  expect(await status({ method: 'PUT', body: 'nope' })).toBe(400);
  expect(
    await status({
      method: 'PUT',
      body: JSON.stringify({ verdict: 'confirmed', note: 'x'.repeat(5000) }),
    }),
  ).toBe(413);
  expect(await status({ method: 'POST', body: '{}' })).toBe(405);
  expect((await call('/api/v1/attestations/thing/x')).status).toBe(404);
  expect((await call('/api/v1/attestations/node/%E0%A4%A')).status).not.toBe(200);
});

test('without the store, attestations are unavailable', async () => {
  const { call } = await start(null);
  expect((await call('/api/v1/attestations')).status).toBe(503);
  expect(
    (await call('/api/v1/attestations/node/x', { method: 'PUT', body: '{"verdict":"confirmed"}' }))
      .status,
  ).toBe(503);
});

test('a stored session duplicates behind the session, with a same origin', async () => {
  const { call, address } = await start();
  const current = (await (await call('/api/v1/sessions/current')).json()) as { id: string };
  await call(`/api/v1/sessions/${current.id}/sandbox`, { method: 'PUT', body: sandbox(2) });
  const path = `/api/v1/sessions/${current.id}/duplicate`;
  expect((await fetch(`${address}${path}`, { method: 'POST' })).status).toBe(401);
  expect(
    (await call(path, { method: 'POST', headers: { origin: 'http://evil.test' } })).status,
  ).toBe(403);
  const copied = await call(path, { method: 'POST' });
  expect(copied.status).toBe(200);
  const copy = (await copied.json()) as { id: string; label: string; componentCount: number };
  expect(copy.id).not.toBe(current.id);
  expect(copy.label).toMatch(/\(copy\)$/);
  expect(copy.componentCount).toBe(2);
  const list = (await (await call('/api/v1/sessions')).json()) as { sessions: unknown[] };
  expect(list.sessions).toHaveLength(2);
  expect(
    (await call(`/api/v1/sessions/ses-${'0'.repeat(24)}/duplicate`, { method: 'POST' })).status,
  ).toBe(404);
});

test('the revision timeline is served behind the session; without the store it is empty', async () => {
  const { call, address } = await start();
  expect((await fetch(`${address}/api/v1/revisions`)).status).toBe(401);
  const body = (await (await call('/api/v1/revisions')).json()) as {
    storeEnabled: boolean;
    revisions: { label: string; current: boolean }[];
  };
  expect(body.storeEnabled).toBe(true);
  expect(body.revisions).toMatchObject([{ label: 'First revision', current: true }]);
  await server?.close();
  server = null;
  const none = await start(null);
  expect(await (await none.call('/api/v1/revisions')).json()).toEqual({
    storeEnabled: false,
    revisions: [],
  });
});

test('a rebase needs the session, a same origin, the planned revision, and a valid Sandbox', async () => {
  const { call, address } = await start();
  const current = (await (await call('/api/v1/sessions/current')).json()) as {
    id: string;
    revisionId: string;
  };
  await call(`/api/v1/sessions/${current.id}/sandbox`, { method: 'PUT', body: sandbox(1) });
  const path = `/api/v1/sessions/${current.id}/rebase`;
  const body = (plannedOn: string, text = sandbox(2)) =>
    JSON.stringify({ sandbox: text, plannedOn });
  expect(
    (await fetch(`${address}${path}`, { method: 'POST', body: body(current.revisionId) })).status,
  ).toBe(401);
  expect(
    (
      await call(path, {
        method: 'POST',
        body: body(current.revisionId),
        headers: { origin: 'http://evil.test' },
      })
    ).status,
  ).toBe(403);
  expect(
    (await call(path, { method: 'POST', body: body('rev-000000000000000000000099') })).status,
  ).toBe(409);
  expect((await call(path, { method: 'POST', body: '{"sandbox":1}' })).status).toBe(422);
  expect((await call(path, { method: 'POST', body: body(current.revisionId, '{}') })).status).toBe(
    422,
  );
  const ok = await call(path, { method: 'POST', body: body(current.revisionId) });
  expect(ok.status).toBe(200);
  expect(((await ok.json()) as { componentCount: number }).componentCount).toBe(2);
});
