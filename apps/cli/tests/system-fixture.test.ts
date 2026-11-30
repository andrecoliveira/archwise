import { readFile, writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  EXTERNAL_CATEGORIES,
  REASON_CODE_FAMILIES,
  reasonFamily,
  analysisInputs,
  analyzerInputs,
  runAnalyzers,
  type Analyzer,
  type InventoryResult,
} from '@archwise/application';
import { BUILTIN_ANALYZERS } from '@archwise/analyzers';
import { filesystemInventory } from '@archwise/discovery';
import { SYSTEM_FIXTURE, createFixture, type Fixture } from '@archwise/test-fixtures';
import { createRevision } from '@archwise/domain';
import { serializeGraphRevision } from '@archwise/schemas';
import { buildArchitectureGraph, type ArchitectureGraph } from '../src/graph.js';
import { buildGraphRevision } from '../src/revision.js';

const GOLDEN_GRAPH = new URL('./golden/system-fixture.graph.json', import.meta.url);
const GOLDEN_REVISION = new URL('./golden/system-fixture.revision.json', import.meta.url);
const IDS = {
  revisionId: 'rev-1',
  workspaceId: 'ws-1',
  parentRevisionId: null,
  createdAt: '2026-11-23T00:00:00.000Z',
};
const update = process.env.UPDATE_GOLDEN === '1';

async function scanFixture(files: Readonly<Record<string, string>>): Promise<{
  fixture: Fixture;
  inventory: InventoryResult;
}> {
  const fixture = await createFixture(files);
  const inventory = await filesystemInventory.inspect({
    roots: [{ path: fixture.root }],
    knownHomes: [],
    inputs: analyzerInputs(BUILTIN_ANALYZERS),
  });
  return { fixture, inventory };
}

function analyze(inventory: InventoryResult, analyzers: readonly Analyzer[] = BUILTIN_ANALYZERS) {
  return runAnalyzers({ analyzers, repositories: analysisInputs(inventory) });
}

function graphOf(inventory: InventoryResult, analyzers: readonly Analyzer[] = BUILTIN_ANALYZERS) {
  return buildArchitectureGraph(inventory, analyze(inventory, analyzers));
}

const WEB = 'package:apps/web/package.json';
const ADMIN = 'package:apps/admin/package.json';
const API = 'package:apps/api/package.json';
const WORKER = 'package:apps/worker/package.json';
const JOB = `job:${WORKER}#apps/worker/src/index.ts#0 * * * *`;
const CRON = `job:${WORKER}#k8s/report.yaml#30 2 * * *`;

describe('system fixture', () => {
  let fixture: Fixture;
  let inventory: InventoryResult;
  let graph: ArchitectureGraph;
  beforeAll(async () => {
    ({ fixture, inventory } = await scanFixture(SYSTEM_FIXTURE));
    graph = graphOf(inventory);
  });
  afterAll(async () => fixture.dispose());

  test('matches the golden graph', async () => {
    if (update) await writeFile(GOLDEN_GRAPH, `${JSON.stringify(graph, null, 2)}\n`);
    expect(graph).toEqual(JSON.parse(await readFile(GOLDEN_GRAPH, 'utf8')));
  });

  test('matches the golden revision and is a valid complete revision', async () => {
    const revision = buildGraphRevision(graph, inventory, IDS, analyze(inventory));
    expect(createRevision(revision).ok).toBe(true);
    expect(revision.status).toBe('complete');
    const serialized = serializeGraphRevision(revision);
    if (!serialized.ok) throw new Error(JSON.stringify(serialized.issues));
    // The root label is the temporary directory's name; pin it so the golden is stable.
    const envelope = JSON.parse(serialized.value) as {
      revision: { repositories: { label: string }[] };
    };
    for (const repository of envelope.revision.repositories) repository.label = 'system-fixture';
    if (update) await writeFile(GOLDEN_REVISION, `${JSON.stringify(envelope, null, 2)}\n`);
    expect(envelope).toEqual(JSON.parse(await readFile(GOLDEN_REVISION, 'utf8')));
    expect(serialized.value).not.toContain('secret');
  });

  test('the fixture shows the expected system', () => {
    const triples = graph.nodes.map((node) => [node.id, node.type, node.confidence]);
    expect(triples).toEqual(
      expect.arrayContaining([
        ['package:apps/web/package.json', 'frontend', 'inferred'],
        ['package:apps/admin/package.json', 'frontend', 'inferred'],
        ['package:apps/api/package.json', 'service', 'observed'],
        ['package:apps/worker/package.json', 'service', 'observed'],
        ['package:packages/db/package.json', 'module', 'observed'],
        ['compose:compose.yaml#db', 'datastore', 'observed'],
        ['compose:compose.yaml#cache', 'datastore', 'observed'],
        ['external:stripe', 'external-system', 'inferred'],
        ['queue:bullmq', 'queue', 'inferred'],
        ['topic:bullmq:emails', 'topic', 'observed'],
        [JOB, 'job', 'observed'],
      ]),
    );
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    expect(byId.get('package:apps/api/package.json')!.aliases).toEqual(['api']);
    expect(byId.get('package:examples/demo/package.json')!.outsideWorkspace).toBe(true);
    expect(byId.has('datastore:postgresql')).toBe(false);
  });

  test('the fixture has the expected edges', () => {
    const edges = new Map(graph.edges.map((edge) => [edge.id, edge]));
    const db = edges.get('depends-on:package:packages/db/package.json->compose:compose.yaml#db');
    expect(db?.confidence).toBe('inferred');
    expect(db?.reasons).toEqual(expect.arrayContaining(['client-library:pg', 'prisma-datasource']));
    const cache = edges.get('depends-on:package:apps/api/package.json->compose:compose.yaml#cache');
    expect(cache?.confidence).toBe('observed');
    expect(cache?.reasons).toEqual(['compose-depends-on']);
    expect(
      edges.has('dependency:package:apps/api/package.json->package:packages/db/package.json'),
    ).toBe(true);
  });

  test('the fixture shows its deployments (spec 2026-11-30 §11)', () => {
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    const api = byId.get(API)!;
    expect(
      api.deployments?.map((d) => [d.kind, d.name, d.image, d.ports, d.replicas, d.evidence.path]),
    ).toEqual([
      ['dockerfile', 'Dockerfile', 'node:22-alpine', [3000], null, 'apps/api/Dockerfile'],
      ['Deployment', 'api', 'ghcr.io/shop/api:1.0', [80, 3000], 2, 'k8s/api.yaml'],
    ]);
    expect(api.reasons).toEqual(
      expect.arrayContaining([
        'dockerfile:node:22-alpine',
        'k8s-image-match:ghcr.io/shop/api:1.0',
        'k8s-workload:Deployment/api',
      ]),
    );
    expect(byId.get('k8s:k8s/rabbitmq.yaml#StatefulSet/rabbitmq')).toMatchObject({
      type: 'queue',
      technology: 'RabbitMQ',
      confidence: 'observed',
    });
    expect(byId.get(CRON)).toMatchObject({ type: 'job', technology: 'Kubernetes CronJob' });
    expect(graph.edges.find((edge) => edge.target === CRON)?.confidence).toBe('inferred');
    expect(JSON.stringify(graph)).not.toContain('api-secrets');
    expect(JSON.stringify(graph)).not.toContain('npm ci');
    expect(JSON.stringify(graph)).not.toContain('ci.yml');
  });

  test('the fixture has the expected connections (spec §11)', () => {
    const shown = graph.edges
      .filter((edge) => edge.type !== 'depends-on' || edge.source.startsWith('topic:'))
      .map((edge) => `${edge.type} ${edge.source} -> ${edge.target} · ${edge.reasons.join(', ')}`);
    expect(shown).toEqual([
      `calls ${ADMIN} -> ${API} · http-route:GET /orders`,
      `calls ${WEB} -> ${API} · http-env:NEXT_PUBLIC_API_URL`,
      `consumes ${WORKER} -> topic:bullmq:emails · topic-consume:emails`,
      `contains ${WORKER} -> ${JOB} · job-schedule:0 * * * *`,
      `contains ${WORKER} -> ${CRON} · job-schedule:30 2 * * *`,
      'depends-on topic:bullmq:emails -> queue:bullmq · topic-broker:bullmq',
      `publishes ${API} -> topic:bullmq:emails · topic-publish:emails`,
    ]);
    const byId = new Map(graph.edges.map((edge) => [edge.id, edge]));
    expect(byId.get(`publishes:${API}->topic:bullmq:emails`)?.confidence).toBe('inferred');
    expect(byId.get(`consumes:${WORKER}->topic:bullmq:emails`)?.confidence).toBe('observed');
    for (const edge of graph.edges.filter((item) => item.type !== 'depends-on')) {
      for (const item of edge.evidence) expect(item.lines, edge.id).not.toBeNull();
    }
  });

  test('a complete scan has only the source notes and no gaps', () => {
    expect(graph.diagnostics).toEqual([
      '1 file skipped by source analysis (tests, type declarations, minified)',
      '@shop/worker: 1 computed target in imports, routes, calls, topics or schedules',
    ]);
    expect(graph.gaps).toEqual([]);
  });

  test('the source facts land on their components', () => {
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    const api = byId.get('package:apps/api/package.json')!;
    expect(
      api.routes?.map(
        (r) => `${r.method} ${r.path} · ${r.evidence.path}:${r.evidence.lines?.start}`,
      ),
    ).toEqual([
      'GET /orders · apps/api/src/server.ts:7',
      'POST /orders · apps/api/src/server.ts:8',
    ]);
    expect(api.envNames?.map((e) => e.name)).toEqual(['DATABASE_URL']);
    const web = byId.get('package:apps/web/package.json')!;
    expect(web.outboundCalls).toBeUndefined();
    expect(
      graph.edges.find(
        (edge) => edge.id === 'calls:package:apps/web/package.json->package:apps/api/package.json',
      )?.reasons,
    ).toEqual(['http-env:NEXT_PUBLIC_API_URL']);
    const toDb = graph.edges.find(
      (edge) =>
        edge.id === 'dependency:package:apps/api/package.json->package:packages/db/package.json',
    )!;
    expect(toDb.reasons).toEqual(['dependency-declared', 'source-import:@shop/db']);
  });

  test('the graph contains no secret, and env names only as names', () => {
    const text = JSON.stringify(graph);
    expect(text).not.toContain('secret');
    expect(text).not.toContain('postgres://');
    expect(text).not.toContain('example-only');
    expect(text).not.toContain('server.test.ts');
    // DATABASE_URL appears only as the API's env name, never from `.env` or a value.
    expect(text.split('DATABASE_URL').length - 1).toBe(1);
  });

  test('two runs are byte-identical', async () => {
    const again = await scanFixture(SYSTEM_FIXTURE);
    try {
      expect(JSON.stringify(graphOf(again.inventory))).toBe(JSON.stringify(graph));
    } finally {
      await again.fixture.dispose();
    }
  });
});

test('ambiguous compose resources draw no edge', async () => {
  const compose = SYSTEM_FIXTURE['compose.yaml']!.replace(
    'services:\n',
    'services:\n  analytics:\n    image: postgres:16\n',
  );
  const { fixture, inventory } = await scanFixture({ ...SYSTEM_FIXTURE, 'compose.yaml': compose });
  try {
    const graph = graphOf(inventory);
    expect(graph.nodes.some((node) => node.id === 'datastore:postgresql')).toBe(true);
    const fromDb = graph.edges.filter((edge) => edge.source === 'package:packages/db/package.json');
    expect(fromDb.map((edge) => edge.target)).toEqual(['datastore:postgresql']);
    expect(graph.diagnostics).toContain(
      'Ambiguous resource: PostgreSQL (compose:compose.yaml#analytics, compose:compose.yaml#db)',
    );
  } finally {
    await fixture.dispose();
  }
});

test('a failing analyzer keeps packages', async () => {
  const { fixture, inventory } = await scanFixture(SYSTEM_FIXTURE);
  try {
    const failing: Analyzer = {
      descriptor: BUILTIN_ANALYZERS.find((a) => a.descriptor.id === 'docker-compose')!.descriptor,
      analyze() {
        throw new Error('boom');
      },
    };
    const analyzers = BUILTIN_ANALYZERS.map((a) =>
      a.descriptor.id === 'docker-compose' ? failing : a,
    );
    const graph = graphOf(inventory, analyzers);
    expect(graph.nodes.filter((node) => node.id.startsWith('package:'))).toHaveLength(7);
    expect(graph.nodes.some((node) => node.id.startsWith('compose:'))).toBe(false);
    const label = inventory.repositories[0]!.label;
    expect(graph.diagnostics).toContain(
      `Analyzer failed: docker-compose in ${label}. Its findings were discarded.`,
    );
  } finally {
    await fixture.dispose();
  }
});

test('every reason the resolver emits belongs to a declared family', async () => {
  const compose = SYSTEM_FIXTURE['compose.yaml']!.replace(
    'services:\n',
    'services:\n  proxy:\n    image: nginx:1\n',
  );
  const extra = {
    'apps/billing/package.json': `${JSON.stringify({ name: '@shop/billing', dependencies: { pg: '8.0.0', '@sentry/node': '8.0.0' } })}\n`,
    // A literal host names the Compose service `api` (spec §6 rule 1).
    'apps/billing/src/index.ts':
      "import { db } from '@shop/db';\nfetch('http://api:3000/orders');\n",
  };
  const { fixture, inventory } = await scanFixture({
    ...SYSTEM_FIXTURE,
    ...extra,
    'compose.yaml': compose,
  });
  try {
    const graph = graphOf(inventory);
    const codes = [...graph.nodes, ...graph.edges].flatMap((item) => item.reasons);
    const families = new Set(codes.map(reasonFamily));
    for (const family of families) expect(REASON_CODE_FAMILIES).toContain(family);
    expect([...families].sort()).toEqual([...REASON_CODE_FAMILIES].sort());
  } finally {
    await fixture.dispose();
  }
});

test('external nodes carry their catalog category', async () => {
  const extra = {
    'apps/billing/package.json': `${JSON.stringify({ name: '@shop/billing', dependencies: { '@sentry/node': '8.0.0' } })}\n`,
  };
  const { fixture, inventory } = await scanFixture({ ...SYSTEM_FIXTURE, ...extra });
  try {
    const graph = graphOf(inventory);
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    expect(byId.get('external:stripe')?.category).toBe('payments');
    expect(byId.get('external:sentry')?.category).toBe('monitoring');
    for (const node of graph.nodes) {
      if (node.type !== 'external-system') expect('category' in node).toBe(false);
      else expect(EXTERNAL_CATEGORIES).toContain(node.category);
    }
  } finally {
    await fixture.dispose();
  }
});

test('compose properties attach to the resolved component, masked', async () => {
  const compose = SYSTEM_FIXTURE['compose.yaml']!.replace(
    '  api:\n    build: ./apps/api\n',
    '  api:\n    build: ./apps/api\n    ports: ["8080:80"]\n',
  ).replace('services:\n', 'services:\n  legacy:\n    image: postgres://u:p@x\n');
  const { fixture, inventory } = await scanFixture({ ...SYSTEM_FIXTURE, 'compose.yaml': compose });
  try {
    const graph = graphOf(inventory);
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    const api = byId.get('package:apps/api/package.json')!;
    expect(api.properties?.map((p) => [p.name, p.value])).toEqual([
      ['build', './apps/api'],
      ['ports', '8080:80'],
      ['depends_on', 'db, cache'],
    ]);
    for (const property of api.properties ?? []) {
      expect(property.evidence.kind).toBe('compose-property');
      expect(property.evidence.lines).not.toBeNull();
    }
    expect(byId.get('compose:compose.yaml#db')?.properties?.map((p) => p.value)).toEqual([
      'postgres:16',
    ]);
    expect(byId.get('compose:compose.yaml#legacy')?.properties?.[0]?.value).toBe(
      'postgres://[redacted]@x',
    );
    expect(JSON.stringify(graph)).not.toContain('u:p@');
    expect(JSON.stringify(graph)).not.toContain('example-only');
  } finally {
    await fixture.dispose();
  }
});

describe('source facts', () => {
  const SOURCE = {
    'apps/api/src/app.ts': [
      '// api entry',
      'import fastify from "fastify";',
      "import { db } from '@shop/db';",
      'const app = fastify();',
      "app.post('/orders', create);",
      "app.get('/orders', list);",
      "app.get('/health', health);",
      'const url = process.env.DATABASE_URL;',
      'const { PORT } = process.env;',
    ].join('\n'),
    'apps/api/src/hooks.ts': [
      "fetch('https://user:tok@hooks.example.com/x');",
      "fetch('https://maps.example.com/v1/geo?api_key=abc123SECRETvalue&q=1');",
    ].join('\n'),
    'apps/web/src/api.ts': [
      "import { db } from '@shop/db';",
      'export const load = () => fetch(`${process.env.NEXT_PUBLIC_API_URL}/orders`);',
      "export const save = () => fetch('/orders', { method: 'POST' });",
    ].join('\n'),
  };
  let fixture: Fixture;
  let graph: ArchitectureGraph;
  beforeAll(async () => {
    // The fixture's own source files are left out, so only SOURCE states facts here.
    const manifestsOnly = Object.fromEntries(
      Object.entries(SYSTEM_FIXTURE).filter(([path]) => !path.includes('/src/')),
    );
    const scanned = await scanFixture({ ...manifestsOnly, ...SOURCE });
    fixture = scanned.fixture;
    graph = graphOf(scanned.inventory);
  });
  afterAll(async () => fixture.dispose());
  const node = (id: string) => graph.nodes.find((item) => item.id === id)!;
  const API = 'package:apps/api/package.json';
  const WEB = 'package:apps/web/package.json';
  const DB = 'package:packages/db/package.json';

  test('import relations merge into the declared dependency edge', () => {
    const matching = graph.edges.filter((edge) => edge.source === API && edge.target === DB);
    expect(matching.map((edge) => edge.id)).toEqual([`dependency:${API}->${DB}`]);
    expect(matching[0]!.reasons).toEqual(['dependency-declared', 'source-import:@shop/db']);
    expect(matching[0]!.evidence).toEqual([
      {
        path: 'apps/api/package.json',
        kind: 'package-dependency',
        lines: null,
        analyzer: 'node-manifest',
      },
      {
        path: 'apps/api/src/app.ts',
        kind: 'source-import',
        lines: { start: 3, end: 3 },
        analyzer: 'ts-source',
      },
    ]);
  });

  test('an undeclared import draws an observed depends-on edge', () => {
    const edge = graph.edges.find((item) => item.source === WEB && item.target === DB)!;
    expect(edge).toMatchObject({
      id: `depends-on:${WEB}->${DB}`,
      confidence: 'observed',
      reasons: ['source-import:@shop/db'],
    });
  });

  test('routes, env names and calls attach to their package', () => {
    const api = node(API);
    expect(api.routes?.map((r) => [r.method, r.path, r.framework, r.evidence.lines])).toEqual([
      ['GET', '/health', 'fastify', { start: 7, end: 7 }],
      ['GET', '/orders', 'fastify', { start: 6, end: 6 }],
      ['POST', '/orders', 'fastify', { start: 5, end: 5 }],
    ]);
    expect(api.routes?.[0]?.evidence).toEqual({
      path: 'apps/api/src/app.ts',
      kind: 'route',
      lines: { start: 7, end: 7 },
      analyzer: 'ts-source',
    });
    expect(api.envNames?.map((e) => [e.name, e.evidence.path, e.evidence.lines?.start])).toEqual([
      ['DATABASE_URL', 'apps/api/src/app.ts', 8],
      ['PORT', 'apps/api/src/app.ts', 9],
    ]);
    const web = node(WEB);
    // Both calls resolve to the API (spec §6), so neither is listed as unresolved.
    expect(web.outboundCalls).toBeUndefined();
    const calls = graph.edges.find((edge) => edge.id === `calls:${WEB}->${API}`)!;
    expect(calls.reasons).toEqual(['http-env:NEXT_PUBLIC_API_URL', 'http-route:POST /orders']);
    expect(calls.evidence.map((e) => `${e.path}:${e.lines?.start}:${e.kind}`)).toEqual([
      'apps/api/src/app.ts:5:route',
      'apps/web/src/api.ts:2:http-call',
      'apps/web/src/api.ts:3:http-call',
    ]);
    expect(web.envNames?.map((e) => e.name)).toEqual(['NEXT_PUBLIC_API_URL']);
    expect(web.routes).toBeUndefined();
    expect(node(DB).routes).toBeUndefined();
    expect(node(DB).envNames).toBeUndefined();
    expect(node(DB).outboundCalls).toBeUndefined();
    for (const item of [...api.routes!, ...api.envNames!]) {
      expect(item.evidence.lines).not.toBeNull();
    }
    for (const item of calls.evidence) expect(item.lines).not.toBeNull();
  });

  test('outbound call targets are masked', () => {
    expect(node(API).outboundCalls?.map((c) => c.target)).toEqual([
      'https://[redacted]@hooks.example.com/x',
      'https://maps.example.com/v1/geo?…',
    ]);
    expect(JSON.stringify(graph)).not.toContain('tok@');
    expect(JSON.stringify(graph)).not.toContain('abc123SECRETvalue');
  });
});
