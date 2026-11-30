import { expect, test } from 'vitest';
import { discoveredEdge, discoveredNode, graphOf } from './graph-fixtures.js';
import { isGraph, kindLabel, matchesSearch, upgradeGraph, type NodeType } from './graph-types.js';
import { projectSignature } from './sandbox-persistence.js';

/** A view graph as Phase 3 stored it in sessions. */
const v1 = {
  version: 1,
  nodes: [
    {
      id: 'package:apps/api/package.json',
      type: 'package',
      label: '@demo/api',
      origin: 'discovered',
      framework: 'fastify',
      evidence: [{ path: 'apps/api/package.json', kind: 'package-manifest' }],
    },
    {
      id: 'package:packages/core/package.json',
      type: 'package',
      label: '@demo/core',
      origin: 'discovered',
      framework: null,
      evidence: [{ path: 'packages/core/package.json', kind: 'package-manifest' }],
      repository: { id: 'repo-1', label: 'core' },
    },
  ],
  edges: [
    {
      id: 'dependency:package:apps/api/package.json->package:packages/core/package.json',
      type: 'declared-dependency',
      source: 'package:apps/api/package.json',
      target: 'package:packages/core/package.json',
      origin: 'discovered',
      evidence: [{ path: 'apps/api/package.json', kind: 'package-dependency' }],
    },
  ],
  diagnostics: ['Ambiguous package name: x (a, b)'],
  inspectedEntries: 7,
};

test('accepts a v2 graph', () => {
  const graph = graphOf(
    [
      discoveredNode('a'),
      discoveredNode('b', { type: 'datastore', confidence: 'inferred', evidence: [] }),
    ],
    [
      discoveredEdge('a', 'b', {
        evidence: [
          {
            path: 'compose.yaml',
            kind: 'compose-depends-on',
            lines: { start: 3, end: 4 },
            analyzer: 'docker-compose',
          },
        ],
      }),
    ],
    { gaps: [{ path: 'nx.json', analyzer: 'node-workspace', reason: 'unsupported' }] },
  );
  expect(isGraph(graph)).toBe(true);
});

test('rejects v1 and malformed v2 graphs in isGraph', () => {
  expect(isGraph(v1)).toBe(false);
  expect(isGraph(null)).toBe(false);
  expect(isGraph({ ...graphOf([]), gaps: 'x' })).toBe(false);
  expect(isGraph(graphOf([{ ...discoveredNode('a'), type: 'package' as never }]))).toBe(false);
  expect(isGraph(graphOf([{ ...discoveredNode('a'), confidence: 'maybe' as never }]))).toBe(false);
  expect(isGraph(graphOf([discoveredNode('a', { repository: { id: 'r' } as never })]))).toBe(false);
  expect(isGraph(graphOf([], [{ ...discoveredEdge('a', 'b'), reasons: [1] as never }]))).toBe(
    false,
  );
});

test('upgradeGraph converts a stored Phase 3 view with identical ids', () => {
  const upgraded = upgradeGraph(v1)!;
  expect(isGraph(upgraded)).toBe(true);
  expect(upgraded.nodes.map((n) => n.id)).toEqual(v1.nodes.map((n) => n.id));
  expect(upgraded.edges.map((e) => e.id)).toEqual(v1.edges.map((e) => e.id));
  expect(upgraded.nodes[0]).toEqual({
    id: 'package:apps/api/package.json',
    type: 'module',
    label: '@demo/api',
    technology: 'fastify',
    confidence: 'observed',
    reasons: ['manifest-declared'],
    outsideWorkspace: false,
    aliases: [],
    origin: 'discovered',
    evidence: [
      {
        path: 'apps/api/package.json',
        kind: 'package-manifest',
        lines: null,
        analyzer: 'node-manifest',
      },
    ],
  });
  expect(upgraded.nodes[1]!.repository).toEqual({ id: 'repo-1', label: 'core' });
  expect(upgraded.edges[0]).toMatchObject({ type: 'depends-on', reasons: ['dependency-declared'] });
  expect(upgraded.diagnostics).toEqual(v1.diagnostics);
  expect(upgraded.gaps).toEqual([]);
  expect(upgraded.inspectedEntries).toBe(7);
  // The Sandbox signature hashes IDs and evidence paths only, so it survives the upgrade.
  expect(projectSignature(upgraded)).toBe(projectSignature(v1 as never));
});

test('upgradeGraph keeps a valid v2 graph and rejects garbage', () => {
  const graph = graphOf([discoveredNode('a')]);
  expect(upgradeGraph(graph)).toEqual(graph);
  expect(upgradeGraph(null)).toBeNull();
  expect(
    upgradeGraph({ version: 1, nodes: [null], edges: [], diagnostics: [], inspectedEntries: 0 }),
  ).toBeNull();
  expect(
    upgradeGraph({
      version: 3,
      nodes: [],
      edges: [],
      diagnostics: [],
      gaps: [],
      inspectedEntries: 0,
    }),
  ).toBeNull();
});

test('accepts optional category, properties and excerptId', () => {
  const evidence = {
    path: 'compose.yaml',
    kind: 'compose-property',
    lines: { start: 4, end: 4 },
    analyzer: 'docker-compose',
    excerptId: 'a'.repeat(64),
  };
  const graph = graphOf([
    discoveredNode('stripe', { type: 'external-system', category: 'payments' }),
    discoveredNode('api', { properties: [{ name: 'ports', value: '8080:80', evidence }] }),
  ]);
  expect(isGraph(graph)).toBe(true);
});

test('rejects a property without evidence', () => {
  const graph = graphOf([
    discoveredNode('api', {
      properties: [{ name: 'ports', value: '8080:80' } as never],
    }),
  ]);
  expect(isGraph(graph)).toBe(false);
});

test('rejects a non-string excerptId or category', () => {
  const node = discoveredNode('api');
  const evidence = [{ ...node.evidence[0]!, excerptId: 7 as never }];
  expect(isGraph(graphOf([{ ...node, evidence }]))).toBe(false);
  expect(isGraph(graphOf([{ ...node, category: 3 as never }]))).toBe(false);
});

test('graph-types accepts the optional fields and rejects malformed ones', () => {
  const evidence = {
    path: 'apps/api/src/app.ts',
    kind: 'route',
    lines: { start: 5, end: 5 },
    analyzer: 'ts-source',
  };
  const fields = {
    routes: [{ method: 'GET', path: '/orders', framework: 'fastify', evidence }],
    envNames: [{ name: 'PORT', evidence }],
    outboundCalls: [
      { method: null, target: '/orders', evidence },
      { method: 'POST', target: 'http://api/x', evidence },
    ],
  };
  expect(isGraph(graphOf([discoveredNode('api', fields)]))).toBe(true);
  for (const bad of [
    { routes: [{ method: 'GET', path: '/orders', framework: 'fastify' }] },
    { routes: [{ method: 1, path: '/orders', framework: 'fastify', evidence }] },
    { routes: 'GET /orders' },
    { envNames: [{ name: 3, evidence }] },
    { outboundCalls: [{ method: 7, target: '/x', evidence }] },
    { outboundCalls: [{ method: null, target: null, evidence }] },
  ]) {
    expect(isGraph(graphOf([discoveredNode('api', bad as never)]))).toBe(false);
  }
});

test('search matches aliases as well as names and technology', () => {
  const node = discoveredNode('package:apps/api/package.json', {
    label: '@shop/api',
    technology: 'fastify',
    aliases: ['backend'],
  });
  expect(matchesSearch(node, 'BACKEND')).toBe(true);
  expect(matchesSearch(node, 'fastify')).toBe(true);
  expect(matchesSearch(node, 'worker')).toBe(false);
});

test('an unknown kind has a label', () => {
  expect(kindLabel('kubernetes' as NodeType)).toBe('Unknown kind');
});

test('isGraph accepts topic nodes and contains edges', () => {
  const topic = {
    id: 'topic:bullmq:emails',
    type: 'topic',
    label: 'emails',
    technology: 'BullMQ',
    confidence: 'inferred',
    reasons: ['topic-publish:emails'],
    outsideWorkspace: false,
    aliases: [],
    origin: 'discovered',
    evidence: [],
  };
  const job = { ...topic, id: 'job:x#a.ts#0 * * * *', type: 'job', label: '0 * * * *' };
  const contains = {
    id: 'contains:topic:bullmq:emails->job:x#a.ts#0 * * * *',
    type: 'contains',
    source: topic.id,
    target: job.id,
    confidence: 'observed',
    reasons: ['job-schedule:0 * * * *'],
    origin: 'discovered',
    evidence: [],
  };
  expect(
    isGraph({
      version: 2,
      nodes: [topic, job],
      edges: [contains],
      diagnostics: [],
      gaps: [],
      inspectedEntries: 1,
    }),
  ).toBe(true);
  expect(kindLabel('topic')).toBe('Topic');
});

test('isGraph checks deployments', () => {
  const node = {
    id: 'package:a',
    type: 'service',
    label: 'a',
    technology: null,
    confidence: 'observed',
    reasons: [],
    outsideWorkspace: false,
    aliases: [],
    origin: 'discovered',
    evidence: [],
    deployments: [
      {
        kind: 'Deployment',
        name: 'a',
        image: null,
        ports: [3000],
        replicas: 2,
        schedule: null,
        evidence: { path: 'k8s/a.yaml', kind: 'kubernetes-workload', lines: null, analyzer: 'k' },
      },
    ],
  };
  const graph = (n: unknown) => ({
    version: 2,
    nodes: [n],
    edges: [],
    diagnostics: [],
    gaps: [],
    inspectedEntries: 1,
  });
  expect(isGraph(graph(node))).toBe(true);
  const bad = { ...node.deployments[0], ports: ['x'] };
  expect(isGraph(graph({ ...node, deployments: [bad] }))).toBe(false);
  expect(isGraph(graph({ ...node, deployments: [{ ...bad, ports: [1], replicas: 'x' }] }))).toBe(
    false,
  );
});
