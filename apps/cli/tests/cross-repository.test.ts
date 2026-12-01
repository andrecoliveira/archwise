import { describe, expect, test } from 'vitest';
import {
  EMPTY_ANALYSIS,
  MAX_CROSS_REPOSITORY_ITEMS,
  type AnalysisResult,
  type Fact,
  type InventoryManifest,
  type InventoryResult,
} from '@archwise/application';
import { buildArchitectureGraph } from '../src/graph.js';
import { repository } from './inventory-fixture.js';

/* Relations across repositories (spec 2026-11-30 §8): why each is held, and what is not. */

const SHOP = 'repo-1111111111111111';
const BILLING = 'repo-2222222222222222';
const WEB = 'repo-3333333333333333';

const manifest = (
  rootId: string,
  path: string,
  name: string,
  deps: string[] = [],
): InventoryManifest => ({
  repositoryId: rootId,
  rootId,
  path,
  name,
  framework: null,
  dependencies: deps,
  runtimeDependencies: deps,
  devDependencies: [],
  workspaces: null,
  sha256: '0',
});

const scan = (manifests: InventoryManifest[]): InventoryResult => ({
  version: 2,
  roots: ['/w/shop', '/w/billing', '/w/web'],
  repositories: [
    repository({ id: SHOP, rootId: SHOP, label: 'shop', path: '', nested: false }),
    repository({ id: BILLING, rootId: BILLING, label: 'billing', path: '', nested: false }),
    repository({ id: WEB, rootId: WEB, label: 'web', path: '', nested: false }),
  ],
  manifests,
  files: [],
  listedEntries: 3,
  bytesRead: 0,
  skipped: {},
  truncated: null,
  durationMs: 0,
  diagnostics: [],
});

const call = (env: string | null, host: string | null, path = '/x'): Fact => ({
  type: 'http-call',
  package: 'package.json',
  method: null,
  target: {
    kind: env ? 'env' : host ? 'absolute' : 'relative',
    host,
    env,
    path,
  },
  text: env ? `\${process.env.${env}}${path}` : host ? `http://${host}${path}` : path,
  evidence: [{ path: 'src/a.ts', lines: { start: 1, end: 1 }, ruleId: 'http-call' }],
});

const facts = (items: { repositoryId: string; fact: Fact }[]): AnalysisResult => ({
  ...EMPTY_ANALYSIS,
  facts: items.map((item) => ({ analyzerId: 'ts-source', analyzerVersion: '1.2.0', ...item })),
});

const pkg = (rootId: string): string => `package:${rootId}/package.json`;

describe('cross-repository relations', () => {
  test('a declared env name resolves into another repository, as inferred', () => {
    const graph = buildArchitectureGraph(
      scan([
        manifest(SHOP, 'package.json', '@shop/orders'),
        manifest(WEB, 'package.json', '@shop/web'),
      ]),
      facts([{ repositoryId: WEB, fact: call('ORDERS_API_URL', null) }]),
    );
    expect(graph.edges.filter((edge) => edge.type === 'calls')).toMatchObject([
      {
        source: pkg(WEB),
        target: pkg(SHOP),
        confidence: 'inferred',
        reasons: ['http-env:ORDERS_API_URL'],
      },
    ]);
    expect(graph.crossRepository!.relations).toEqual([
      {
        edgeId: `calls:${pkg(WEB)}->${pkg(SHOP)}`,
        status: 'inferred',
        reasons: ['http-env:ORDERS_API_URL'],
      },
    ]);
  });

  test('a declared dependency on another repository is confirmed', () => {
    const graph = buildArchitectureGraph(
      scan([
        manifest(SHOP, 'package.json', '@shop/orders', ['@shop/money']),
        manifest(BILLING, 'package.json', '@shop/money'),
      ]),
      EMPTY_ANALYSIS,
    );
    expect(graph.crossRepository!.relations).toMatchObject([
      { status: 'confirmed', reasons: ['dependency-declared'] },
    ]);
  });

  test('a relative URL never resolves into another repository', () => {
    const graph = buildArchitectureGraph(
      scan([
        manifest(SHOP, 'package.json', '@shop/orders'),
        manifest(WEB, 'package.json', '@shop/web'),
      ]),
      facts([
        {
          repositoryId: SHOP,
          fact: {
            type: 'route',
            package: 'package.json',
            method: 'GET',
            path: '/orders',
            framework: 'fastify',
            evidence: [{ path: 'src/r.ts', lines: { start: 2, end: 2 }, ruleId: 'route' }],
          },
        },
        { repositoryId: WEB, fact: call(null, null, '/orders') },
      ]),
    );
    expect(graph.edges.filter((edge) => edge.type === 'calls')).toEqual([]);
    // A relative call could never cross repositories, so the summary does not list it.
    expect(graph.crossRepository!.unresolved).toEqual([]);
  });

  test('a host literal resolves into another repository through a Compose alias', () => {
    const graph = buildArchitectureGraph(
      scan([
        manifest(SHOP, 'package.json', '@shop/orders'),
        manifest(WEB, 'package.json', '@shop/web'),
      ]),
      facts([
        {
          repositoryId: SHOP,
          fact: {
            type: 'compose-service',
            file: 'compose.yaml',
            service: 'orders-svc',
            package: 'package.json',
            image: null,
            evidence: [
              { path: 'compose.yaml', lines: { start: 2, end: 3 }, ruleId: 'compose-build' },
            ],
          },
        },
        { repositoryId: WEB, fact: call(null, 'orders-svc') },
        { repositoryId: WEB, fact: call(null, 'nowhere.example') },
      ]),
    );
    expect(graph.edges.filter((edge) => edge.type === 'calls')).toMatchObject([
      { source: pkg(WEB), target: pkg(SHOP), reasons: ['http-host:orders-svc'] },
    ]);
    expect(graph.crossRepository!.unresolved).toEqual([
      {
        sourceId: pkg(WEB),
        kind: 'call',
        target: 'http://nowhere.example/x',
        code: 'no-matching-service',
      },
    ]);
  });

  test("a root's own nested repository is not another repository", () => {
    const nested = 'repo-4444444444444444';
    const inventory: InventoryResult = {
      ...scan([
        manifest(SHOP, 'package.json', '@shop/orders', ['@shop/vendor']),
        { ...manifest(SHOP, 'vendor/package.json', '@shop/vendor'), repositoryId: nested },
        manifest(WEB, 'package.json', '@shop/web'),
      ]),
    };
    const withNested: InventoryResult = {
      ...inventory,
      repositories: [
        ...inventory.repositories,
        repository({ id: nested, rootId: SHOP, label: 'vendor', path: 'vendor', nested: true }),
      ],
    };
    const graph = buildArchitectureGraph(withNested, EMPTY_ANALYSIS);
    expect(graph.edges.filter((edge) => edge.type === 'depends-on')).toHaveLength(1);
    expect(graph.crossRepository!.relations).toEqual([]);
  });

  test('several candidates in other repositories are ambiguous and draw nothing', () => {
    const graph = buildArchitectureGraph(
      scan([
        manifest(SHOP, 'package.json', '@shop/api'),
        manifest(BILLING, 'package.json', '@billing/api'),
        manifest(WEB, 'package.json', '@shop/web'),
      ]),
      // The same reference twice is listed once.
      facts([
        { repositoryId: WEB, fact: call('API_URL', null) },
        { repositoryId: WEB, fact: call('API_URL', null) },
      ]),
    );
    expect(graph.edges.filter((edge) => edge.type === 'calls')).toEqual([]);
    expect(graph.crossRepository!.ambiguous).toEqual([
      {
        sourceId: pkg(WEB),
        reference: '${process.env.API_URL}/x',
        candidates: ['@billing/api', '@shop/api'],
        code: 'ambiguous-call',
      },
    ]);
  });

  test('a match in its own repository wins over other repositories', () => {
    const graph = buildArchitectureGraph(
      scan([
        manifest(SHOP, 'package.json', '@shop/api'),
        manifest(WEB, 'apps/api/package.json', '@web/api'),
        manifest(WEB, 'package.json', '@shop/web'),
      ]),
      facts([{ repositoryId: WEB, fact: call('API_URL', null) }]),
    );
    expect(graph.edges.filter((edge) => edge.type === 'calls').map((edge) => edge.target)).toEqual([
      `package:${WEB}/apps/api/package.json`,
    ]);
    expect(graph.crossRepository!.relations).toEqual([]);
  });

  test('topics of the same name in several repositories are listed, not merged', () => {
    const topic = (direction: 'publishes' | 'consumes'): Fact => ({
      type: 'topic',
      package: 'package.json',
      technology: 'kafka',
      name: 'orders.created',
      direction,
      confidence: 'observed',
      evidence: [{ path: 'src/q.ts', lines: { start: 1, end: 1 }, ruleId: 'topic' }],
    });
    const graph = buildArchitectureGraph(
      scan([
        manifest(SHOP, 'package.json', '@shop/orders'),
        manifest(BILLING, 'package.json', '@billing/invoices'),
      ]),
      facts([
        { repositoryId: SHOP, fact: topic('publishes') },
        { repositoryId: BILLING, fact: topic('consumes') },
      ]),
    );
    expect(graph.crossRepository!.sharedTopics).toEqual([
      {
        technology: 'kafka',
        name: 'orders.created',
        topicIds: [
          `topic:${SHOP}/kafka:orders.created`,
          `topic:${BILLING}/kafka:orders.created`,
        ].sort(),
      },
    ]);
  });

  test('a single-root graph has no cross-repository summary', () => {
    const single: InventoryResult = {
      ...scan([manifest(SHOP, 'package.json', '@shop/orders')]),
      roots: ['/w/shop'],
      repositories: [
        repository({ id: SHOP, rootId: SHOP, label: 'shop', path: '', nested: false }),
      ],
    };
    expect(buildArchitectureGraph(single, EMPTY_ANALYSIS).crossRepository).toBeUndefined();
  });

  test('lists are capped and totals stay exact', () => {
    const calls = Array.from({ length: MAX_CROSS_REPOSITORY_ITEMS + 5 }, (_, index) => ({
      repositoryId: WEB,
      fact: call(null, `nowhere-${index}.example`),
    }));
    const graph = buildArchitectureGraph(
      scan([manifest(WEB, 'package.json', '@shop/web'), manifest(SHOP, 'package.json', '@shop/x')]),
      facts(calls),
    );
    expect(graph.crossRepository!.unresolved).toHaveLength(MAX_CROSS_REPOSITORY_ITEMS);
    expect(graph.crossRepository!.totals.unresolved).toBe(MAX_CROSS_REPOSITORY_ITEMS + 5);
  });
});
