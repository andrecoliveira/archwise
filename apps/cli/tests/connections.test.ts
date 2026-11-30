import { describe, expect, test } from 'vitest';
import {
  EMPTY_ANALYSIS,
  type AnalysisFact,
  type AnalysisResult,
  type Fact,
  type InventoryManifest,
  type InventoryResult,
} from '@archwise/application';
import { createRevision } from '@archwise/domain';
import { buildArchitectureGraph } from '../src/graph.js';
import { buildGraphRevision } from '../src/revision.js';
import { repository } from './inventory-fixture.js';

/* Resolution of source facts into connections (spec 2026-11-24 §6, §7). */

const manifest = (path: string, name: string, dependencies: string[] = []): InventoryManifest => ({
  repositoryId: 'repo-root',
  rootId: 'repo-root',
  path,
  name,
  framework: null,
  dependencies,
  runtimeDependencies: dependencies,
  devDependencies: [],
  workspaces: null,
  sha256: '0',
});

const WEB = 'apps/web/package.json';
const API = 'apps/api/package.json';
const ADMIN = 'apps/admin/package.json';
const OTHER = 'apps/other/package.json';
const id = (path: string): string => `package:${path}`;

const inventory = (extra: InventoryManifest[] = []): InventoryResult => ({
  version: 2,
  roots: ['/private/home/developer'],
  repositories: [repository({ id: 'repo-root', label: 'shop', path: '', nested: false })],
  listedEntries: 10,
  files: [],
  bytesRead: 0,
  skipped: {},
  truncated: null,
  durationMs: 0,
  diagnostics: [],
  manifests: [
    manifest(WEB, '@shop/web'),
    manifest(API, '@shop/api'),
    manifest(ADMIN, '@shop/admin'),
    ...extra,
  ],
});

const at = (path: string, line: number, ruleId: string) => [
  { path, lines: { start: line, end: line }, ruleId },
];
const analysis = (facts: Fact[]): AnalysisResult => ({
  ...EMPTY_ANALYSIS,
  facts: facts.map((fact): AnalysisFact => ({
    analyzerId: fact.type === 'compose-service' ? 'docker-compose' : 'ts-source',
    analyzerVersion: '1.1.0',
    repositoryId: 'repo-root',
    fact,
  })),
});

const call = (
  pkg: string,
  file: string,
  line: number,
  target: { kind: 'relative' | 'absolute' | 'env'; host?: string; env?: string; path: string },
  method: string | null = null,
  text = target.path,
): Fact => ({
  type: 'http-call',
  package: pkg,
  method,
  target: {
    kind: target.kind,
    host: target.host ?? null,
    env: target.env ?? null,
    path: target.path,
  },
  text,
  evidence: at(file, line, 'http-call'),
});
const route = (pkg: string, file: string, line: number, method: string, path: string): Fact => ({
  type: 'route',
  package: pkg,
  method: method as 'GET',
  path,
  framework: 'fastify',
  evidence: at(file, line, 'route'),
});
const compose = (service: string, pkg: string): Fact => ({
  type: 'compose-service',
  file: 'compose.yaml',
  service,
  package: pkg,
  image: null,
  evidence: [{ path: 'compose.yaml', lines: { start: 2, end: 3 }, ruleId: 'compose-build' }],
});

const callsEdges = (graph: ReturnType<typeof buildArchitectureGraph>) =>
  graph.edges.filter((edge) => edge.type === 'calls');

describe('call resolution', () => {
  test('host rule resolves a Compose alias', () => {
    const graph = buildArchitectureGraph(
      inventory(),
      analysis([
        compose('api', API),
        call(WEB, 'apps/web/src/a.ts', 3, { kind: 'absolute', host: 'api', path: '/orders' }),
      ]),
    );
    const [edge] = callsEdges(graph);
    expect(edge).toMatchObject({
      id: `calls:${id(WEB)}->${id(API)}`,
      type: 'calls',
      source: id(WEB),
      target: id(API),
      confidence: 'inferred',
      reasons: ['http-host:api'],
    });
    expect(edge!.evidence.map((item) => `${item.path}:${item.lines?.start}:${item.kind}`)).toEqual([
      'apps/web/src/a.ts:3:http-call',
    ]);
    expect(graph.nodes.find((node) => node.id === id(WEB))!.outboundCalls).toBeUndefined();
  });

  test('env rule resolves an alias or the package name', () => {
    const graph = buildArchitectureGraph(
      inventory(),
      analysis([
        call(WEB, 'apps/web/src/a.ts', 2, {
          kind: 'env',
          env: 'NEXT_PUBLIC_API_URL',
          path: '/orders',
        }),
      ]),
    );
    expect(callsEdges(graph).map((edge) => `${edge.target} ${edge.reasons.join()}`)).toEqual([
      `${id(API)} http-env:NEXT_PUBLIC_API_URL`,
    ]);
  });

  test('route rule resolves relative calls and keeps the route as evidence', () => {
    const graph = buildArchitectureGraph(
      inventory(),
      analysis([
        route(API, 'apps/api/src/server.ts', 6, 'POST', '/orders'),
        route(API, 'apps/api/src/server.ts', 5, 'GET', '/orders'),
        call(ADMIN, 'apps/admin/src/o.ts', 4, { kind: 'relative', path: '/orders' }, 'POST'),
      ]),
    );
    const [edge] = callsEdges(graph);
    expect(edge!.source).toBe(id(ADMIN));
    expect(edge!.reasons).toEqual(['http-route:POST /orders']);
    expect(edge!.evidence.map((item) => `${item.path}:${item.lines?.start}`)).toEqual([
      'apps/admin/src/o.ts:4',
      'apps/api/src/server.ts:6',
    ]);
  });

  test('a call with no method matches a route of any method, and names that method', () => {
    const graph = buildArchitectureGraph(
      inventory(),
      analysis([
        route(API, 'apps/api/src/server.ts', 5, 'GET', '/orders/:param'),
        call(ADMIN, 'apps/admin/src/o.ts', 4, { kind: 'relative', path: '/orders/:param' }),
      ]),
    );
    expect(callsEdges(graph)[0]!.reasons).toEqual(['http-route:GET /orders/:param']);
  });

  test('absolute URLs with unknown hosts never route-match', () => {
    const graph = buildArchitectureGraph(
      inventory([manifest('apps/github/package.json', '@shop/github')]),
      analysis([
        route(API, 'apps/api/src/server.ts', 5, 'GET', '/users'),
        call(
          WEB,
          'apps/web/src/a.ts',
          7,
          { kind: 'absolute', host: 'api.github.com', path: '/users' },
          null,
          'https://api.github.com/users',
        ),
      ]),
    );
    expect(callsEdges(graph)).toEqual([]);
    expect(graph.nodes.find((node) => node.id === id(WEB))!.outboundCalls).toEqual([
      {
        method: null,
        target: 'https://api.github.com/users',
        evidence: {
          path: 'apps/web/src/a.ts',
          kind: 'http-call',
          lines: { start: 7, end: 7 },
          analyzer: 'ts-source',
        },
      },
    ]);
  });

  test('ambiguity stops resolution', () => {
    const graph = buildArchitectureGraph(
      inventory([manifest(OTHER, '@shop/other')]),
      analysis([
        route(API, 'apps/api/src/a.ts', 1, 'GET', '/orders'),
        route(OTHER, 'apps/other/src/a.ts', 1, 'GET', '/orders'),
        call(ADMIN, 'apps/admin/src/a.ts', 1, { kind: 'relative', path: '/orders' }, 'GET'),
      ]),
    );
    expect(callsEdges(graph)).toEqual([]);
    expect(graph.diagnostics).toContain(
      'Ambiguous call: apps/admin/src/a.ts:1 matches @shop/api, @shop/other',
    );
    expect(graph.nodes.find((node) => node.id === id(ADMIN))!.outboundCalls).toBeUndefined();
  });

  test('an ambiguous earlier rule is never overridden by a later one', () => {
    const graph = buildArchitectureGraph(
      inventory([manifest(OTHER, '@shop/other')]),
      analysis([
        compose('api', API),
        compose('api', OTHER),
        call(WEB, 'apps/web/src/a.ts', 1, { kind: 'absolute', host: 'api', path: '/x' }),
      ]),
    );
    expect(callsEdges(graph)).toEqual([]);
    expect(graph.diagnostics).toContain(
      'Ambiguous call: apps/web/src/a.ts:1 matches @shop/api, @shop/other',
    );
  });

  test('same-package calls are dropped', () => {
    const graph = buildArchitectureGraph(
      inventory(),
      analysis([
        route(WEB, 'apps/web/app/api/orders/route.ts', 1, 'GET', '/api/orders'),
        call(WEB, 'apps/web/src/a.ts', 1, { kind: 'relative', path: '/api/orders' }),
      ]),
    );
    expect(callsEdges(graph)).toEqual([]);
    expect(graph.nodes.find((node) => node.id === id(WEB))!.outboundCalls).toBeUndefined();
  });

  test('calls and depends-on between one pair are two edges', () => {
    const graph = buildArchitectureGraph(
      inventory().manifests.length > 0
        ? {
            ...inventory(),
            manifests: [manifest(WEB, '@shop/web', ['@shop/api']), manifest(API, '@shop/api')],
          }
        : inventory(),
      analysis([call(WEB, 'apps/web/src/a.ts', 1, { kind: 'env', env: 'API_URL', path: '/' })]),
    );
    expect(
      graph.edges
        .filter((edge) => edge.source === id(WEB))
        .map((edge) => `${edge.id} ${edge.type}`),
    ).toEqual([
      `calls:${id(WEB)}->${id(API)} calls`,
      `dependency:${id(WEB)}->${id(API)} depends-on`,
    ]);
  });

  test('several calls merge into one edge', () => {
    const graph = buildArchitectureGraph(
      inventory(),
      analysis([
        call(WEB, 'apps/web/src/b.ts', 9, { kind: 'env', env: 'API_URL', path: '/b' }),
        call(WEB, 'apps/web/src/a.ts', 2, { kind: 'env', env: 'API_URL', path: '/a' }),
      ]),
    );
    const edges = callsEdges(graph);
    expect(edges).toHaveLength(1);
    expect(edges[0]!.evidence.map((item) => item.path)).toEqual([
      'apps/web/src/a.ts',
      'apps/web/src/b.ts',
    ]);
  });

  test('env names keep one entry per file', () => {
    const env = (line: number, path = 'apps/api/src/a.ts'): Fact => ({
      type: 'env-reference',
      package: API,
      name: 'NODE_ENV',
      evidence: at(path, line, 'env-reference'),
    });
    const graph = buildArchitectureGraph(
      inventory(),
      analysis([env(5), env(2), env(9), env(1, 'apps/api/src/b.ts')]),
    );
    expect(
      graph.nodes
        .find((node) => node.id === id(API))!
        .envNames!.map(
          (item) => `${item.name} ${item.evidence.path}:${item.evidence.lines?.start}`,
        ),
    ).toEqual(['NODE_ENV apps/api/src/a.ts:2', 'NODE_ENV apps/api/src/b.ts:1']);
  });
});

const topic = (
  pkg: string,
  file: string,
  line: number,
  name: string,
  direction: 'publishes' | 'consumes',
  technology = 'bullmq',
  confidence: 'observed' | 'inferred' = direction === 'publishes' ? 'inferred' : 'observed',
): Fact => ({
  type: 'topic',
  package: pkg,
  technology,
  name,
  direction,
  confidence,
  evidence: at(file, line, direction === 'publishes' ? 'topic-publish' : 'topic-consume'),
});
const job = (
  pkg: string,
  file: string,
  line: number,
  schedule: string,
  technology = 'node-cron',
  queue: string | null = null,
): Fact => ({
  type: 'job',
  package: pkg,
  technology,
  schedule,
  queue,
  evidence: at(file, line, 'job-schedule'),
});
const WORKER = 'apps/worker/package.json';
const withWorker = (): InventoryResult => inventory([manifest(WORKER, '@shop/worker')]);
const TOPIC = 'topic:bullmq:emails';

describe('topics and jobs', () => {
  test('publish and consume draw topic edges and the broker link', () => {
    const graph = buildArchitectureGraph(
      withWorker(),
      analysis([
        topic(API, 'apps/api/src/server.ts', 4, 'emails', 'publishes'),
        topic(WORKER, 'apps/worker/src/index.ts', 3, 'emails', 'consumes'),
      ]),
    );
    const node = graph.nodes.find((item) => item.id === TOPIC)!;
    expect(node).toMatchObject({
      type: 'topic',
      label: 'emails',
      technology: 'BullMQ',
      confidence: 'observed',
      reasons: ['topic-consume:emails', 'topic-publish:emails'],
    });
    const edges = new Map(graph.edges.map((edge) => [edge.id, edge]));
    expect(edges.get(`publishes:${id(API)}->${TOPIC}`)).toMatchObject({
      type: 'publishes',
      confidence: 'inferred',
      reasons: ['topic-publish:emails'],
    });
    expect(edges.get(`consumes:${id(WORKER)}->${TOPIC}`)).toMatchObject({
      type: 'consumes',
      confidence: 'observed',
      reasons: ['topic-consume:emails'],
    });
    const broker = edges.get(`depends-on:${TOPIC}->queue:bullmq`)!;
    expect(broker).toMatchObject({
      type: 'depends-on',
      confidence: 'inferred',
      reasons: ['topic-broker:bullmq'],
    });
    expect(broker.evidence.map((item) => item.kind)).toEqual(['topic-publish', 'topic-consume']);
    expect(graph.nodes.find((item) => item.id === 'queue:bullmq')?.label).toBe('BullMQ');
  });

  test('a topic only created by a queue handle is inferred', () => {
    const graph = buildArchitectureGraph(
      inventory(),
      analysis([topic(API, 'apps/api/src/server.ts', 4, 'emails', 'publishes')]),
    );
    expect(graph.nodes.find((item) => item.id === TOPIC)?.confidence).toBe('inferred');
  });

  test('the broker link uses a unique Compose broker', () => {
    const graph = buildArchitectureGraph(
      withWorker(),
      analysis([
        {
          type: 'resource',
          kind: 'queue',
          technology: 'rabbitmq',
          label: 'RabbitMQ',
          confidence: 'observed',
          compose: { file: 'compose.yaml', service: 'mq' },
          evidence: [
            { path: 'compose.yaml', lines: { start: 5, end: 6 }, ruleId: 'compose-image' },
          ],
        },
        topic(API, 'apps/api/src/q.ts', 2, 'tasks', 'publishes', 'rabbitmq', 'observed'),
      ]),
    );
    expect(graph.edges.find((edge) => edge.source === 'topic:rabbitmq:tasks')?.target).toBe(
      'compose:compose.yaml#mq',
    );
    expect(graph.nodes.find((item) => item.id === 'topic:rabbitmq:tasks')?.technology).toBe(
      'RabbitMQ',
    );
  });

  test('topic labels are masked and bounded', () => {
    const long = 'x'.repeat(300);
    // The revision's label limit (`LIMITS.label`).
    const graph = buildArchitectureGraph(
      inventory(),
      analysis([topic(API, 'apps/api/src/q.ts', 2, long, 'publishes', 'kafka', 'observed')]),
    );
    const node = graph.nodes.find((item) => item.type === 'topic')!;
    expect(node.id).toBe(`topic:kafka:${'x'.repeat(256)}`);
    expect(Array.from(node.label)).toHaveLength(256);
  });

  test('cron jobs are contained by their package', () => {
    const graph = buildArchitectureGraph(
      withWorker(),
      analysis([job(WORKER, 'apps/worker/src/index.ts', 7, '0 * * * *')]),
    );
    const jobId = `job:${id(WORKER)}#apps/worker/src/index.ts#0 * * * *`;
    expect(graph.nodes.find((item) => item.id === jobId)).toMatchObject({
      type: 'job',
      label: '0 * * * *',
      technology: 'node-cron',
      confidence: 'observed',
      reasons: ['job-schedule:0 * * * *'],
    });
    expect(graph.edges.find((edge) => edge.target === jobId)).toMatchObject({
      id: `contains:${id(WORKER)}->${jobId}`,
      type: 'contains',
      source: id(WORKER),
      confidence: 'observed',
      reasons: ['job-schedule:0 * * * *'],
    });
  });

  test('BullMQ repeat jobs belong to the single consumer', () => {
    const graph = buildArchitectureGraph(
      withWorker(),
      analysis([
        topic(API, 'apps/api/src/q.ts', 1, 'emails', 'publishes'),
        topic(WORKER, 'apps/worker/src/w.ts', 1, 'emails', 'consumes'),
        job(API, 'apps/api/src/q.ts', 2, '0 8 * * *', 'bullmq', 'emails'),
      ]),
    );
    const contains = graph.edges.filter((edge) => edge.type === 'contains');
    expect(contains.map((edge) => `${edge.source} ${edge.target}`)).toEqual([
      `${id(WORKER)} job:${id(WORKER)}#apps/api/src/q.ts#0 8 * * *`,
    ]);
    expect(graph.nodes.find((item) => item.type === 'job')?.technology).toBe('BullMQ');
  });

  test('BullMQ repeat jobs belong to the topic when no single consumer exists', () => {
    const graph = buildArchitectureGraph(
      withWorker(),
      analysis([
        topic(API, 'apps/api/src/q.ts', 1, 'emails', 'publishes'),
        topic(WORKER, 'apps/worker/src/w.ts', 1, 'emails', 'consumes'),
        topic(ADMIN, 'apps/admin/src/w.ts', 1, 'emails', 'consumes'),
        job(API, 'apps/api/src/q.ts', 2, '0 8 * * *', 'bullmq', 'emails'),
        job(API, 'apps/api/src/q.ts', 3, '0 9 * * *', 'bullmq', null),
      ]),
    );
    expect(
      graph.edges.filter((edge) => edge.type === 'contains').map((edge) => edge.source),
    ).toEqual([id(API), TOPIC]);
  });

  test('two jobs on one schedule merge in one file and stay apart in two', () => {
    const graph = buildArchitectureGraph(
      withWorker(),
      analysis([
        job(WORKER, 'apps/worker/src/a.ts', 3, '0 * * * *'),
        job(WORKER, 'apps/worker/src/a.ts', 9, '0 * * * *'),
        job(WORKER, 'apps/worker/src/b.ts', 1, '0 * * * *'),
      ]),
    );
    const jobs = graph.nodes.filter((item) => item.type === 'job');
    expect(jobs.map((item) => item.evidence.map((e) => `${e.path}:${e.lines?.start}`))).toEqual([
      ['apps/worker/src/a.ts:3', 'apps/worker/src/a.ts:9'],
      ['apps/worker/src/b.ts:1'],
    ]);
  });
});

describe('revision', () => {
  const ids = {
    revisionId: 'r',
    workspaceId: 'w',
    parentRevisionId: null,
    createdAt: '2026-11-30T00:00:00.000Z',
  };
  const revisionOf = (scan: InventoryResult, facts: Fact[]) => {
    const result = analysis(facts);
    return buildGraphRevision(buildArchitectureGraph(scan, result), scan, ids, result);
  };

  test('topics, jobs and new edges map to domain kinds', () => {
    const revision = revisionOf(withWorker(), [
      route(API, 'apps/api/src/server.ts', 5, 'GET', '/orders'),
      call(ADMIN, 'apps/admin/src/o.ts', 4, { kind: 'relative', path: '/orders' }),
      topic(API, 'apps/api/src/server.ts', 4, 'emails', 'publishes'),
      topic(WORKER, 'apps/worker/src/index.ts', 3, 'emails', 'consumes'),
      job(WORKER, 'apps/worker/src/index.ts', 7, '0 * * * *'),
    ]);
    const created = createRevision(revision);
    expect(created.ok).toBe(true);
    expect(revision.nodes.filter((n) => n.kind === 'topic').map((n) => n.id.slice(0, 3))).toEqual([
      'tp-',
    ]);
    const jobNode = revision.nodes.find((n) => n.kind === 'job')!;
    expect(jobNode.id.startsWith('job-')).toBe(true);
    expect(jobNode.repositoryId).toBe('repo-root');
    expect(jobNode.label).toBe('0 * * * *');
    expect([...new Set(revision.edges.map((e) => e.kind))].sort()).toEqual([
      'calls',
      'consumes',
      'contains',
      'depends-on',
      'publishes',
    ]);
    const jobEvidence = revision.evidence.filter((e) => jobNode.evidenceIds.includes(e.id));
    expect(jobEvidence.map((e) => `${e.path}:${e.lines?.start}:${e.ruleId}`)).toEqual([
      'apps/worker/src/index.ts:7:job-schedule',
    ]);
    expect(revision.status).toBe('complete');
  });

  test('long topic labels keep the revision valid', () => {
    const revision = revisionOf(inventory(), [
      topic(API, 'apps/api/src/q.ts', 2, 'y'.repeat(300), 'publishes', 'kafka', 'observed'),
    ]);
    expect(createRevision(revision).ok).toBe(true);
  });

  test('empty, control-character and secret-shaped names keep the revision valid', () => {
    const token = ['sk', 'live', 'a1B2c3D4e5F6g7H8i9J0k1L2'].join('_');
    const revision = revisionOf(withWorker(), [
      topic(API, 'apps/api/src/q.ts', 2, '', 'publishes', 'kafka', 'observed'),
      topic(API, 'apps/api/src/q.ts', 3, 'a\nb\tc', 'publishes', 'kafka', 'observed'),
      topic(API, 'apps/api/src/q.ts', 4, token, 'publishes', 'kafka', 'observed'),
      job(WORKER, 'apps/worker/src/i.ts', 5, '\u0007'),
    ]);
    expect(createRevision(revision).ok).toBe(true);
    const labels = revision.nodes.map((node) => node.label);
    expect(labels).toEqual(expect.arrayContaining(['(unnamed)', 'a b c']));
    expect(JSON.stringify(revision)).not.toContain(token);
    const graph = buildArchitectureGraph(
      withWorker(),
      analysis([topic(API, 'apps/api/src/q.ts', 4, token, 'publishes', 'kafka', 'observed')]),
    );
    expect(JSON.stringify(graph)).not.toContain(token);
  });

  test('ambiguous calls are a warning', () => {
    const revision = revisionOf(inventory([manifest(OTHER, '@shop/other')]), [
      route(API, 'apps/api/src/a.ts', 1, 'GET', '/orders'),
      route(OTHER, 'apps/other/src/a.ts', 1, 'GET', '/orders'),
      call(ADMIN, 'apps/admin/src/a.ts', 1, { kind: 'relative', path: '/orders' }, 'GET'),
    ]);
    expect(revision.diagnostics.map((d) => `${d.severity} ${d.code}`)).toContain(
      'warning ambiguous-call',
    );
    expect(revision.status).toBe('partial');
  });

  test('multi-root topics and jobs keep evidence in their repository', () => {
    const apiId = 'repo-1111111111111111';
    const workerId = 'repo-2222222222222222';
    const inRoot = (rootId: string, name: string): InventoryManifest => ({
      ...manifest('package.json', name),
      repositoryId: rootId,
      rootId,
    });
    const scan: InventoryResult = {
      ...inventory(),
      roots: ['/w/api', '/w/worker'],
      repositories: [
        repository({ id: apiId, rootId: apiId, label: 'api', path: '', nested: false }),
        repository({ id: workerId, rootId: workerId, label: 'worker', path: '', nested: false }),
      ],
      manifests: [inRoot(apiId, '@shop/api'), inRoot(workerId, '@shop/worker')],
    };
    const result: AnalysisResult = {
      ...EMPTY_ANALYSIS,
      facts: [
        { repositoryId: apiId, fact: topic('package.json', 'src/q.ts', 2, 'emails', 'publishes') },
        { repositoryId: workerId, fact: job('package.json', 'src/i.ts', 3, '0 * * * *') },
      ].map((item) => ({ analyzerId: 'ts-source', analyzerVersion: '1.1.0', ...item })),
    };
    const graph = buildArchitectureGraph(scan, result);
    expect(graph.nodes.filter((n) => n.type === 'topic').map((n) => n.id)).toEqual([
      `topic:${apiId}/bullmq:emails`,
    ]);
    const revision = buildGraphRevision(graph, scan, ids, result);
    expect(createRevision(revision).ok).toBe(true);
    const topicNode = revision.nodes.find((n) => n.kind === 'topic')!;
    expect(topicNode.repositoryId).toBe(apiId);
    expect(revision.nodes.find((n) => n.kind === 'job')!.repositoryId).toBe(workerId);
    const pathsOf = (node: { evidenceIds: readonly string[] }) =>
      revision.evidence
        .filter((e) => node.evidenceIds.includes(e.id))
        .map((e) => `${e.repositoryId}:${e.path}`);
    expect(pathsOf(topicNode)).toEqual([`${apiId}:src/q.ts`]);
  });
});
