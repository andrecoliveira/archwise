import { expect, test } from 'vitest';
import { request } from 'node:http';
import type { ArchitectureGraph } from '@archwise/application';
import { startLocalGraphServer, type ExcerptSource } from '../src/index.js';

/* The loopback server on its own (Phase 5a): capability, origin, assets, CSP and routes. */

const graph: ArchitectureGraph = {
  version: 2,
  gaps: [],
  nodes: [
    {
      id: 'package:package.json',
      type: 'module',
      label: 'example',
      technology: null,
      confidence: 'observed',
      reasons: ['manifest-declared'],
      outsideWorkspace: false,
      aliases: [],
      origin: 'discovered',
      evidence: [
        { path: 'package.json', kind: 'package-manifest', lines: null, analyzer: 'node-manifest' },
      ],
    },
  ],
  edges: [],
  inspectedEntries: 1,
  diagnostics: [],
};

test('requires a one-time session bootstrap before exposing graph data', async () => {
  const server = await startLocalGraphServer(graph);
  try {
    const unauthorized = await fetch(`${server.address}/api/v1/graph`);
    expect(unauthorized.status).toBe(401);

    const bootstrap = await fetch(server.bootstrapUrl, { redirect: 'manual' });
    expect(bootstrap.status).toBe(303);
    expect(bootstrap.headers.get('location')).toBe('/');
    const cookie = bootstrap.headers.get('set-cookie')?.split(';')[0];
    expect(cookie).toMatch(/^archwise_session=/);

    const replay = await fetch(server.bootstrapUrl, { redirect: 'manual' });
    expect(replay.status).toBe(403);

    const authorized = await fetch(`${server.address}/api/v1/graph`, {
      headers: { cookie: cookie! },
    });
    expect(authorized.status).toBe(200);
    expect(await authorized.json()).toEqual(graph);
  } finally {
    await server.close();
  }
});

test('rejects cross-origin, cross-site, invalid-host and mutating requests', async () => {
  const server = await startLocalGraphServer(graph);
  try {
    expect(
      (
        await fetch(`${server.address}/api/v1/graph`, {
          headers: { origin: 'https://example.com' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${server.address}/api/v1/graph`, {
          headers: { 'sec-fetch-site': 'cross-site' },
        })
      ).status,
    ).toBe(403);
    const invalidHostStatus = await new Promise<number>((resolve, reject) => {
      const req = request(
        `${server.address}/api/v1/graph`,
        {
          headers: { host: 'localhost:4321' },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(invalidHostStatus).toBe(403);
    expect(
      (
        await fetch(`${server.address}/api/v1/graph`, {
          method: 'POST',
        })
      ).status,
    ).toBe(405);
  } finally {
    await server.close();
  }
});

test('rejects missing compiled browser assets with actionable error', async () => {
  await expect(
    startLocalGraphServer(graph, { webDistPath: '/archwise/not-built' }),
  ).rejects.toThrow('Build @archwise/web');
});

const summary = {
  version: 1,
  scannedAt: '2026-11-23T00:00:00.000Z',
  listedEntries: 120,
  skipped: { 'ignored-builtin': 3 },
  truncated: null,
  repositories: [
    {
      id: 'repo-root',
      label: 'shop',
      nested: false,
      reached: true,
      listedEntries: 120,
      manifests: 1,
      skipped: { 'ignored-builtin': 3 },
    },
  ],
};

async function signIn(server: { bootstrapUrl: string }): Promise<string> {
  const bootstrap = await fetch(server.bootstrapUrl, { redirect: 'manual' });
  return bootstrap.headers.get('set-cookie')!.split(';')[0]!;
}

test('the scan summary is served behind the session like the graph', async () => {
  const server = await startLocalGraphServer(graph, { scan: summary });
  try {
    expect((await fetch(`${server.address}/api/v1/scan`)).status).toBe(401);
    const cookie = await signIn(server);
    const response = await fetch(`${server.address}/api/v1/scan`, { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(summary);
  } finally {
    await server.close();
  }
});

test('without a scan summary the route is not found', async () => {
  const server = await startLocalGraphServer(graph);
  try {
    const cookie = await signIn(server);
    const response = await fetch(`${server.address}/api/v1/scan`, { headers: { cookie } });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'Not found' });
  } finally {
    await server.close();
  }
});

test('the CSP allows only self-hosted fonts', async () => {
  const server = await startLocalGraphServer(graph);
  try {
    const cookie = await signIn(server);
    const response = await fetch(`${server.address}/api/v1/health`, { headers: { cookie } });
    await response.json();
    const csp = response.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("font-src 'self'");
    expect(csp).toContain("default-src 'none'");
  } finally {
    await server.close();
  }
});

test('excerpts come from the source by opaque id; unknown is 404, changed is 422', async () => {
  const id = 'a'.repeat(64);
  const changed = 'b'.repeat(64);
  const source: ExcerptSource = {
    decorate: (value) => value,
    read: async (key) =>
      key === id
        ? { available: true, body: { status: 'ok', lines: [] } }
        : key === changed
          ? { available: false, body: { status: 'unavailable' } }
          : null,
  };
  const server = await startLocalGraphServer(graph, { excerpts: source });
  try {
    const cookie = await signIn(server);
    const get = (key: string) =>
      fetch(`${server.address}/api/v1/evidence/excerpt/${key}`, { headers: { cookie } });
    expect((await get(id)).status).toBe(200);
    expect((await get(changed)).status).toBe(422);
    expect((await get('c'.repeat(64))).status).toBe(404);
    expect((await get('not-hex')).status).toBe(404);
  } finally {
    await server.close();
  }
});

test('static assets never leave the built bundle', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const parent = await mkdtemp(join(tmpdir(), 'archwise-assets-'));
  const dist = join(parent, 'dist');
  await mkdir(dist);
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>Studio</title>');
  await writeFile(join(dist, '.env'), 'SECRET=1');
  await writeFile(join(parent, 'outside.js'), 'leak()');
  const server = await startLocalGraphServer(graph, { webDistPath: dist });
  try {
    const cookie = await signIn(server);
    const get = async (path: string) => {
      const { status } = await new Promise<{ status: number }>((resolve, reject) => {
        // A raw request keeps `..` and encoded dots in the path, unlike fetch's URL parser.
        const req = request(
          `${server.address}${path}`,
          { method: 'GET', headers: { cookie }, path },
          (res) => {
            res.resume();
            resolve({ status: res.statusCode ?? 0 });
          },
        );
        req.on('error', reject);
        req.end();
      });
      return status;
    };
    expect(await get('/')).toBe(200);
    for (const path of ['/../outside.js', '/%2e%2e/outside.js', '/.env', '/sub/../../outside.js']) {
      expect(await get(path), path).toBe(404);
    }
  } finally {
    await server.close();
    await rm(parent, { recursive: true, force: true });
  }
});

test('change lists are served behind the session; totals ride on the status', async () => {
  const changes = {
    added: { nodes: ['package:package.json'], edges: [] },
    removed: { nodes: [], edges: [] },
    changed: { nodes: [], edges: [] },
    totals: { added: 1, removed: 0, changed: 0 },
  };
  const server = await startLocalGraphServer(graph, { changes });
  try {
    expect((await fetch(`${server.address}/api/v1/changes`)).status).toBe(401);
    const cookie = await signIn(server);
    const response = await fetch(`${server.address}/api/v1/changes`, { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ number: 1, changes });
    expect(
      (await fetch(`${server.address}/api/v1/changes?x=1`, { headers: { cookie } })).status,
    ).toBe(400);
    const status = (await (
      await fetch(`${server.address}/api/v1/status`, { headers: { cookie } })
    ).json()) as { graph: unknown };
    expect(status.graph).toEqual({
      number: 1,
      stage: 'complete',
      changes: { added: 1, removed: 0, changed: 0 },
    });
  } finally {
    await server.close();
  }
});

test('without a previous revision the changes are null', async () => {
  const server = await startLocalGraphServer(graph);
  try {
    const cookie = await signIn(server);
    const response = await fetch(`${server.address}/api/v1/changes`, { headers: { cookie } });
    expect(await response.json()).toEqual({ number: 1, changes: null });
  } finally {
    await server.close();
  }
});
