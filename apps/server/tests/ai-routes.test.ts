import { afterEach, expect, test } from 'vitest';
import type { ArchitectureGraph } from '@archwise/application';
import { AiError, type CompletionRequest, type ProviderAdapter } from '@archwise/ai';
import { StudioFeed, startStudioServer, type AiOptions, type LocalServer } from '../src/index.js';

/* Optional AI (Phase 9b): nothing leaves before configuration, a fresh preview and consent. */

const graph: ArchitectureGraph = {
  version: 2,
  nodes: [
    {
      id: 'package:orders/package.json',
      type: 'service',
      label: 'orders',
      technology: null,
      confidence: 'observed',
      reasons: ['manifest-declared'],
      outsideWorkspace: false,
      aliases: [],
      origin: 'discovered',
      evidence: [
        { path: 'services/orders/package.json', line: 1, column: 1, excerptId: null } as never,
      ],
    },
  ],
  edges: [],
  diagnostics: [],
  gaps: [],
  inspectedEntries: 1,
};

/** A provider that records every request and answers from a script. */
function fakeProvider(script: (signal: AbortSignal) => AsyncIterable<string>) {
  const requests: CompletionRequest[] = [];
  const provider: ProviderAdapter = {
    id: 'fake',
    kind: 'remote',
    displayName: 'Fake',
    model: 'fake-1',
    capabilities: { streaming: true, structured: false },
    complete(request, signal) {
      requests.push(request);
      return script(signal);
    },
    estimateTokens: (text) => Math.ceil(text.length / 4),
  };
  return { provider, requests };
}

async function* answer(...chunks: string[]): AsyncIterable<string> {
  for (const chunk of chunks) yield chunk;
}

const servers: LocalServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function started(ai?: AiOptions) {
  const feed = new StudioFeed();
  feed.publish({ graph, stage: 'complete', sessions: null, changes: null });
  const server = await startStudioServer(feed, ai ? { ai } : {});
  servers.push(server);
  const cookie = (await fetch(server.bootstrapUrl, { redirect: 'manual' })).headers
    .get('set-cookie')!
    .split(';')[0]!;
  const post = (path: string, body: unknown) =>
    fetch(`${server.address}/api/v1/ai/${path}`, {
      method: 'POST',
      headers: { cookie, origin: server.address, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const get = async (path: string) =>
    (await fetch(`${server.address}/api/v1/ai/${path}`, { headers: { cookie } })).json();
  return { server, cookie, post, get };
}

/** Reads a server-sent event stream to the end. */
async function events(response: Response): Promise<{ event: string; data: unknown }[]> {
  const text = await response.text();
  return text
    .split('\n\n')
    .filter(Boolean)
    .map((block) => {
      const [event, data] = block.split('\n');
      return {
        event: event!.slice('event: '.length),
        data: JSON.parse(data!.slice('data: '.length)),
      };
    });
}

test('without a provider, status says so and every AI route refuses', async () => {
  const { post, get } = await started();
  expect(await get('status')).toMatchObject({ configured: false, provider: null, disabled: false });
  const preview = await post('preview', { categories: ['graph'] });
  expect(preview.status).toBe(409);
  expect(await preview.json()).toMatchObject({ kind: 'unconfigured' });
  expect((await post('ask', { previewHash: 'x', message: 'hi' })).status).toBe(409);
});

test('the full path: preview, consent, ask, a streamed answer', async () => {
  const { provider, requests } = fakeProvider(() => answer('Consider ', 'a replica.'));
  const { post, get } = await started({ provider });
  const preview = await (
    await post('preview', {
      categories: ['graph', 'sandbox'],
      input: {
        sandbox: { components: [{ label: 'Cache', kind: 'cache' }], connections: [], notes: [] },
      },
    })
  ).json();
  expect(preview.text).toMatch(/component orders \(service\)/);
  expect(preview.text).toMatch(/proposed Cache \(cache\)/);
  expect(preview.categories).toEqual(['graph', 'sandbox']);
  expect(
    (await post('consent', { provider: 'fake', categories: ['graph', 'sandbox'] })).status,
  ).toBe(204);
  expect((await get('status')).consents).toEqual(['graph', 'sandbox']);
  const response = await post('ask', {
    previewHash: preview.hash,
    message: 'What would you change?',
  });
  expect(response.headers.get('content-type')).toMatch(/text\/event-stream/);
  expect(await events(response)).toEqual([
    { event: 'chunk', data: { text: 'Consider ' } },
    { event: 'chunk', data: { text: 'a replica.' } },
    { event: 'done', data: {} },
  ]);
  // Exactly the previewed text was sent, inside the untrusted block.
  expect(requests).toHaveLength(1);
  expect(requests[0]!.messages[0]!.content).toContain(preview.text);
});

test('nothing is sent without consent covering every category, or with a stale preview', async () => {
  let now = 1_000;
  const { provider, requests } = fakeProvider(() => answer('x'));
  const { post } = await started({ provider, now: () => now });
  const preview = await (await post('preview', { categories: ['graph', 'evidence-paths'] })).json();
  expect(preview.text).toContain('services/orders/package.json');

  const noConsent = await post('ask', { previewHash: preview.hash, message: 'hi' });
  expect(noConsent.status).toBe(403);
  expect(await noConsent.json()).toMatchObject({ kind: 'refused-consent' });

  await post('consent', { provider: 'fake', categories: ['graph'] });
  expect((await post('ask', { previewHash: preview.hash, message: 'hi' })).status).toBe(403);

  await post('consent', { provider: 'fake', categories: ['evidence-paths'] });
  expect((await post('ask', { previewHash: 'not-a-preview', message: 'hi' })).status).toBe(409);
  now += 11 * 60 * 1000;
  expect((await post('ask', { previewHash: preview.hash, message: 'hi' })).status).toBe(409);

  // Consent for another provider never counts.
  expect((await post('consent', { provider: 'other', categories: ['graph'] })).status).toBe(422);
  expect(requests).toEqual([]);
});

test('a message holding a credential is never sent', async () => {
  const { provider, requests } = fakeProvider(() => answer('x'));
  const { post } = await started({ provider });
  const preview = await (await post('preview', { categories: ['graph'] })).json();
  await post('consent', { provider: 'fake', categories: ['graph'] });
  const token = ['ghp', '_', 'd'.repeat(36)].join('');
  const response = await post('ask', { previewHash: preview.hash, message: `use ${token}` });
  expect(response.status).toBe(422);
  expect(requests).toEqual([]);
});

test('disable turns AI off, drops consent and previews, and holds until restart', async () => {
  const { provider, requests } = fakeProvider(() => answer('x'));
  const { post, get } = await started({ provider });
  const preview = await (await post('preview', { categories: ['graph'] })).json();
  await post('consent', { provider: 'fake', categories: ['graph'] });
  expect((await post('disable', {})).status).toBe(204);
  expect(await get('status')).toMatchObject({ disabled: true, consents: [] });
  expect((await post('ask', { previewHash: preview.hash, message: 'hi' })).status).toBe(403);
  expect((await post('preview', { categories: ['graph'] })).status).toBe(403);
  expect(requests).toEqual([]);
});

test('--no-ai starts disabled', async () => {
  const { provider } = fakeProvider(() => answer('x'));
  const { post, get } = await started({ provider, disabled: true });
  expect(await get('status')).toMatchObject({ configured: true, disabled: true });
  expect((await post('preview', { categories: ['graph'] })).status).toBe(403);
});

test('provider failures end the stream with a fixed message, never the provider’s text', async () => {
  for (const [script, kind] of [
    [
      // eslint-disable-next-line require-yield
      async function* () {
        throw new AiError('rate-limited');
      },
      'rate-limited',
    ],
    [
      // eslint-disable-next-line require-yield
      async function* () {
        throw new Error('upstream said: secret-ish details');
      },
      'unreachable',
    ],
    [
      async function* (signal: AbortSignal) {
        yield 'partial ';
        await new Promise((resolve) => signal.addEventListener('abort', resolve));
        throw new AiError('cancelled');
      },
      'timeout',
    ],
  ] as const) {
    const { provider } = fakeProvider(script as (signal: AbortSignal) => AsyncIterable<string>);
    const { post } = await started({ provider, timeoutMs: 50 });
    const preview = await (await post('preview', { categories: ['graph'] })).json();
    await post('consent', { provider: 'fake', categories: ['graph'] });
    const stream = await events(await post('ask', { previewHash: preview.hash, message: 'hi' }));
    const last = stream.at(-1)!;
    expect(last.event).toBe('error');
    expect(last.data).toMatchObject({ kind });
    expect(JSON.stringify(stream)).not.toMatch(/secret-ish/);
  }
});

test('AI routes need the session and a same origin', async () => {
  const { provider } = fakeProvider(() => answer('x'));
  const { server, cookie } = await started({ provider });
  expect((await fetch(`${server.address}/api/v1/ai/status`)).status).toBe(401);
  const crossOrigin = await fetch(`${server.address}/api/v1/ai/preview`, {
    method: 'POST',
    headers: { cookie, origin: 'http://evil.test', 'content-type': 'application/json' },
    body: '{"categories":["graph"]}',
  });
  expect(crossOrigin.status).toBe(403);
  const noOrigin = await fetch(`${server.address}/api/v1/ai/preview`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: '{"categories":["graph"]}',
  });
  expect(noOrigin.status).toBe(403);
});

test('a token cut by the field limit is redacted first, never sent as a prefix', async () => {
  const { provider } = fakeProvider(() => answer('x'));
  const { post } = await started({ provider });
  const token = ['ghp', '_', 'e'.repeat(40)].join('');
  const note = `${'n'.repeat(470)} ${token}`; // the 500-character cut falls inside the token
  const preview = await (
    await post('preview', {
      categories: ['sandbox'],
      input: {
        sandbox: { components: [], connections: [], notes: [{ kind: 'risk', text: note }] },
      },
    })
  ).json();
  expect(preview.text).not.toMatch(/ghp_/);
  expect(preview.text).toContain('[redacted]');
});

test('turning AI off cancels an answer that is streaming', async () => {
  let release: () => void = () => undefined;
  const { provider } = fakeProvider(async function* (signal) {
    yield 'first ';
    await new Promise<void>((resolve) => {
      release = resolve;
      signal.addEventListener('abort', () => resolve());
    });
    yield 'never sent';
  });
  const { post } = await started({ provider });
  const preview = await (await post('preview', { categories: ['graph'] })).json();
  await post('consent', { provider: 'fake', categories: ['graph'] });
  const pending = post('ask', { previewHash: preview.hash, message: 'hi' });
  const response = await pending;
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect((await post('disable', {})).status).toBe(204);
  release();
  const stream = await events(response);
  expect(stream.at(-1)).toMatchObject({ event: 'error', data: { kind: 'cancelled' } });
  expect(JSON.stringify(stream)).not.toMatch(/never sent/);
});

test('an adapter that ignores its signal still times out; non-text output is refused', async () => {
  const stuck = fakeProvider(async function* () {
    yield 'a';
    await new Promise(() => undefined); // never resolves, never looks at the signal
  });
  const first = await started({ provider: stuck.provider, timeoutMs: 50 });
  let preview = await (await first.post('preview', { categories: ['graph'] })).json();
  await first.post('consent', { provider: 'fake', categories: ['graph'] });
  expect(
    (await events(await first.post('ask', { previewHash: preview.hash, message: 'hi' }))).at(-1),
  ).toMatchObject({
    event: 'error',
    data: { kind: 'timeout' },
  });

  const odd = fakeProvider(async function* () {
    yield { not: 'text' } as unknown as string;
  });
  const second = await started({ provider: odd.provider });
  preview = await (await second.post('preview', { categories: ['graph'] })).json();
  await second.post('consent', { provider: 'fake', categories: ['graph'] });
  expect(
    (await events(await second.post('ask', { previewHash: preview.hash, message: 'hi' }))).at(-1),
  ).toMatchObject({
    event: 'error',
    data: { kind: 'invalid-output' },
  });
});

test('line and paragraph separators in an answer arrive intact', async () => {
  const { provider } = fakeProvider(() => answer('one\u2028two\u2029three'));
  const { post } = await started({ provider });
  const preview = await (await post('preview', { categories: ['graph'] })).json();
  await post('consent', { provider: 'fake', categories: ['graph'] });
  const raw = await (await post('ask', { previewHash: preview.hash, message: 'hi' })).text();
  expect(raw).not.toMatch(/[\u2028\u2029]/);
  expect(raw).toContain('one\\u2028two');
});
