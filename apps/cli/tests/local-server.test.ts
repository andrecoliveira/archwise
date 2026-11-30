import { expect, test } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startLocalGraphServer } from '@archwise/server';
import { buildExcerptIndex, excerptSource } from '../src/excerpts.js';
import { repository } from './inventory-fixture.js';
import type { ArchitectureGraph } from '../src/graph.js';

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

async function excerptServer() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archwise-server-')));
  const text = '{\n  "name": "example"\n}\n';
  await writeFile(join(root, 'package.json'), text);
  const index = buildExcerptIndex(graph, {
    version: 2,
    roots: [root],
    repositories: [repository({ id: 'repo-root', label: 'repo', path: '', nested: false })],
    manifests: [
      {
        repositoryId: 'repo-root',
        rootId: 'repo-root',
        path: 'package.json',
        name: 'example',
        framework: null,
        dependencies: [],
        runtimeDependencies: [],
        devDependencies: [],
        workspaces: null,
        sha256: createHash('sha256').update(text).digest('hex'),
      },
    ],
    files: [],
    listedEntries: 0,
    bytesRead: 0,
    skipped: {},
    truncated: null,
    diagnostics: [],
    durationMs: 0,
  });
  const server = await startLocalGraphServer(graph, {
    excerpts: excerptSource(index, 1_048_576),
  });
  const bootstrap = await fetch(server.bootstrapUrl, { redirect: 'manual' });
  const cookie = bootstrap.headers.get('set-cookie')!.split(';')[0]!;
  return {
    server,
    cookie,
    root,
    dispose: async () => {
      await server.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('excerpt route requires the session, sets no-store and refuses query strings', async () => {
  const { server, cookie, dispose } = await excerptServer();
  try {
    const served = (await (
      await fetch(`${server.address}/api/v1/graph`, { headers: { cookie } })
    ).json()) as ArchitectureGraph;
    const id = served.nodes[0]!.evidence[0]!.excerptId!;
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    const url = `${server.address}/api/v1/evidence/excerpt/${id}`;
    expect((await fetch(url)).status).toBe(401);
    const ok = await fetch(url, { headers: { cookie } });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect(await ok.json()).toEqual({
      status: 'ok',
      path: 'package.json',
      start: 1,
      end: 3,
      lines: ['{', '  "name": "example"', '}'],
      truncatedLines: [],
    });
    expect((await fetch(`${url}?x=1`, { headers: { cookie } })).status).toBe(400);
    const unknown = await fetch(`${server.address}/api/v1/evidence/excerpt/${'0'.repeat(64)}`, {
      headers: { cookie },
    });
    expect(unknown.status).toBe(404);
    const malformed = await fetch(`${server.address}/api/v1/evidence/excerpt/../graph`, {
      headers: { cookie },
    });
    expect(malformed.status).not.toBe(200);
  } finally {
    await dispose();
  }
});

test('through the real excerpt source, a changed file says so and a too-large one is 422', async () => {
  const { server, cookie, root, dispose } = await excerptServer();
  try {
    const served = (await (
      await fetch(`${server.address}/api/v1/graph`, { headers: { cookie } })
    ).json()) as ArchitectureGraph;
    const id = served.nodes[0]!.evidence[0]!.excerptId!;
    const read = () =>
      fetch(`${server.address}/api/v1/evidence/excerpt/${id}`, { headers: { cookie } });
    await writeFile(join(root, 'package.json'), '{ "name": "changed" }\n');
    const changed = await read();
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({ status: 'changed' });
    await writeFile(join(root, 'package.json'), 'x'.repeat(1_048_577));
    const tooLarge = await read();
    expect(tooLarge.status).toBe(422);
    expect(await tooLarge.json()).toEqual({ status: 'unavailable', reason: 'too-large' });
  } finally {
    await dispose();
  }
});

test('served graph carries excerpt ids; the stored graph does not', async () => {
  const { server, cookie, dispose } = await excerptServer();
  try {
    const served = (await (
      await fetch(`${server.address}/api/v1/graph`, { headers: { cookie } })
    ).json()) as ArchitectureGraph;
    expect(served.nodes[0]!.evidence[0]!.excerptId).toBeDefined();
    expect('excerptId' in graph.nodes[0]!.evidence[0]!).toBe(false);
  } finally {
    await dispose();
  }
});
