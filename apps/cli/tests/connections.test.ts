import { describe, expect, test } from 'vitest';
import {
  EMPTY_ANALYSIS,
  type AnalysisFact,
  type AnalysisResult,
  type Fact,
  type InventoryManifest,
  type InventoryResult,
} from '@archwise/application';
import { buildArchitectureGraph } from '../src/graph.js';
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
