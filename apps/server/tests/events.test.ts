import { afterEach, expect, test, vi } from 'vitest';
import type { ArchitectureGraph } from '@archwise/application';
import { StudioFeed, startStudioServer, type LocalServer } from '../src/index.js';

/* Live scans (Phase 5b): the feed, /api/v1/status and the /api/v1/events stream. */

const graphOf = (labels: string[]): ArchitectureGraph => ({
  version: 2,
  nodes: labels.map((label) => ({
    id: `package:${label}/package.json`,
    type: 'module',
    label,
    technology: null,
    confidence: 'observed',
    reasons: ['manifest-declared'],
    outsideWorkspace: false,
    aliases: [],
    origin: 'discovered',
    evidence: [],
  })),
  edges: [],
  diagnostics: [],
  gaps: [],
  inspectedEntries: labels.length,
});

const servers: LocalServer[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

async function started(feed: StudioFeed, options: { heartbeatMs?: number } = {}) {
  const server = await startStudioServer(feed, options);
  servers.push(server);
  const bootstrap = await fetch(server.bootstrapUrl, { redirect: 'manual' });
  const cookie = bootstrap.headers.get('set-cookie')!.split(';')[0]!;
  return { server, cookie };
}

/** Reads SSE frames from a stream until `count` events arrived. */
async function events(
  response: Response,
  count: number,
): Promise<{ id: string; event: string; data: unknown }[]> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const found: { id: string; event: string; data: unknown }[] = [];
  while (found.length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end: number;
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const fields = Object.fromEntries(
        frame
          .split('\n')
          .filter((line) => !line.startsWith(':') && line.includes(': '))
          .map((line) => [line.slice(0, line.indexOf(': ')), line.slice(line.indexOf(': ') + 2)]),
      );
      if (fields.event) {
        found.push({
          id: fields.id ?? '',
          event: fields.event,
          data: JSON.parse(fields.data ?? 'null'),
        });
      }
    }
  }
  await reader.cancel();
  return found;
}

test('the feed numbers graphs and keeps the latest state', () => {
  const feed = new StudioFeed();
  expect(feed.state()).toMatchObject({ number: 0, stage: 'scanning' });
  const seen: string[] = [];
  const stop = feed.subscribe((event) => seen.push(event.type));
  feed.publish({ graph: graphOf(['a']), stage: 'packages' });
  feed.publish({ graph: graphOf(['a', 'b']), stage: 'complete' });
  feed.finish({ ok: true });
  stop();
  feed.finish({ ok: false, message: 'ignored after the first outcome' });
  expect(seen).toEqual(['graph', 'graph', 'done']);
  expect(feed.state()).toMatchObject({ number: 2, stage: 'complete' });
  expect(feed.outcome()).toEqual({ ok: true });
});

test('progress is throttled to ten events a second, keeping the latest', () => {
  vi.useFakeTimers();
  const feed = new StudioFeed();
  const seen: number[] = [];
  feed.subscribe((event) => {
    if (event.type === 'progress') seen.push(event.progress.listedEntries);
  });
  const progress = (listedEntries: number) =>
    feed.report({ phase: 'inventory', listedEntries, repository: 'shop', elapsedMs: 0 });
  progress(1);
  progress(2);
  progress(3);
  expect(seen).toEqual([1]);
  vi.advanceTimersByTime(100);
  expect(seen).toEqual([1, 3]);
  expect(feed.progress()?.listedEntries).toBe(3);
});

test('status and graph follow the feed; the session routes wait for the store', async () => {
  const feed = new StudioFeed();
  const { server, cookie } = await started(feed);
  const get = async (path: string) =>
    (await fetch(`${server.address}${path}`, { headers: { cookie } })).json();
  expect(await get('/api/v1/status')).toEqual({
    graph: { number: 0, stage: 'scanning', changes: null },
    progress: null,
    done: null,
  });
  feed.report({ phase: 'inventory', listedEntries: 12, repository: 'shop', elapsedMs: 5 });
  feed.publish({ graph: graphOf(['a']), stage: 'packages' });
  expect(await get('/api/v1/status')).toMatchObject({
    graph: { number: 1, stage: 'packages', changes: null },
    progress: { listedEntries: 12 },
  });
  expect(((await get('/api/v1/graph')) as ArchitectureGraph).nodes).toHaveLength(1);
  expect(await get('/api/v1/sessions/current')).toMatchObject({ storeEnabled: false });
});

test('the event stream replays the latest state, then follows the feed', async () => {
  const feed = new StudioFeed();
  feed.publish({ graph: graphOf(['a']), stage: 'packages' });
  const { server, cookie } = await started(feed);
  const response = await fetch(`${server.address}/api/v1/events`, {
    headers: { cookie, 'last-event-id': '41' },
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
  expect(response.headers.get('cache-control')).toBe('no-store');
  const pending = events(response, 3);
  setTimeout(() => {
    feed.publish({ graph: graphOf(['a', 'b']), stage: 'complete' });
    feed.finish({ ok: true });
  }, 50);
  const received = await pending;
  expect(received.map((e) => [e.event, e.data])).toEqual([
    ['graph', { number: 1, stage: 'packages', changes: null }],
    ['graph', { number: 2, stage: 'complete', changes: null }],
    ['done', { ok: true }],
  ]);
  const ids = received.map((e) => Number(e.id));
  expect(ids).toEqual([...ids].sort((a, b) => a - b));
  expect(new Set(ids).size).toBe(3);
});

test('the stream sends a ping heartbeat', async () => {
  const feed = new StudioFeed();
  const { server, cookie } = await started(feed, { heartbeatMs: 30 });
  const response = await fetch(`${server.address}/api/v1/events`, { headers: { cookie } });
  const received = await events(response, 2);
  expect(received.map((e) => e.event)).toEqual(['graph', 'ping']);
});

test('streams need the session, refuse foreign origins and are capped at eight', async () => {
  const feed = new StudioFeed();
  const { server, cookie } = await started(feed);
  const url = `${server.address}/api/v1/events`;
  expect((await fetch(url)).status).toBe(401);
  expect((await fetch(url, { headers: { cookie, origin: 'http://evil.test' } })).status).toBe(403);
  const open = await Promise.all(
    Array.from({ length: 8 }, () => fetch(url, { headers: { cookie } })),
  );
  expect(open.map((r) => r.status)).toEqual(Array(8).fill(200));
  expect((await fetch(url, { headers: { cookie } })).status).toBe(429);
  await Promise.all(open.map((r) => r.body!.cancel()));
});

test('closing the server ends open streams', async () => {
  const feed = new StudioFeed();
  const server = await startStudioServer(feed);
  const bootstrap = await fetch(server.bootstrapUrl, { redirect: 'manual' });
  const cookie = bootstrap.headers.get('set-cookie')!.split(';')[0]!;
  const response = await fetch(`${server.address}/api/v1/events`, { headers: { cookie } });
  const reader = response.body!.getReader();
  await reader.read();
  await server.close();
  let done = false;
  for (let i = 0; i < 10 && !done; i += 1) done = (await reader.read()).done;
  expect(done).toBe(true);
});

test('feed events after the server closed never write to ended streams', async () => {
  const feed = new StudioFeed();
  const server = await startStudioServer(feed, { heartbeatMs: 5 });
  const bootstrap = await fetch(server.bootstrapUrl, { redirect: 'manual' });
  const cookie = bootstrap.headers.get('set-cookie')!.split(';')[0]!;
  const response = await fetch(`${server.address}/api/v1/events`, { headers: { cookie } });
  const reader = response.body!.getReader();
  await reader.read();
  const errors: unknown[] = [];
  const record = (error: unknown) => errors.push(error);
  process.on('uncaughtException', record);
  try {
    await server.close();
    feed.report({ phase: 'inventory', listedEntries: 1, repository: 'shop', elapsedMs: 1 });
    feed.publish({ graph: graphOf(['a']), stage: 'complete' });
    feed.finish({ ok: true });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(errors).toEqual([]);
  } finally {
    process.off('uncaughtException', record);
  }
});

test('progress elapsed time is whole milliseconds', () => {
  const feed = new StudioFeed();
  feed.report({ phase: 'inventory', listedEntries: 1, repository: 'shop', elapsedMs: 12.6 });
  expect(feed.progress()?.elapsedMs).toBe(13);
});
