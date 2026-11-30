import { expect, test } from 'vitest';
import { discoveredEdge, discoveredNode, graphOf } from './graph-fixtures.js';
import type { GraphNode } from './graph-types.js';
import {
  EXPAND_LIMIT,
  GROUP_THRESHOLD,
  canExpand,
  groupLibraries,
  groupKeyOf,
} from './library-groups.js';

/* Large graphs (Phase 5c, spec 2026-11-30 §2): libraries fold by workspace folder. */

const library = (path: string, label = path): GraphNode =>
  discoveredNode(`package:${path}/package.json`, {
    label,
    evidence: [
      {
        path: `${path}/package.json`,
        kind: 'package-manifest',
        lines: null,
        analyzer: 'node-manifest',
      },
    ],
  });
const api = discoveredNode('package:apps/api/package.json', {
  type: 'service',
  label: '@shop/api',
  evidence: [
    {
      path: 'apps/api/package.json',
      kind: 'package-manifest',
      lines: null,
      analyzer: 'node-manifest',
    },
  ],
});

test('the group of a library is its workspace folder', () => {
  expect(groupKeyOf(library('packages/ui'))).toBe('packages');
  expect(groupKeyOf(library('libs/data/orders'))).toBe('libs/data');
  expect(groupKeyOf(library(''))).toBeNull();
  expect(groupKeyOf(api)).toBeNull();
  expect(
    groupKeyOf(
      discoveredNode('x', {
        repository: { id: 'r', label: 'shop' },
        evidence: [
          { path: 'packages/a/package.json', kind: 'package-manifest', lines: null, analyzer: 'm' },
        ],
      }),
    ),
  ).toBe('shop/packages');
});

test('small graphs are not grouped', () => {
  const graph = graphOf([api, library('packages/a'), library('packages/b')]);
  expect(groupLibraries(graph, new Set(), GROUP_THRESHOLD)).toBe(graph);
});

test('libraries fold into one node per folder, with merged relations', () => {
  const a = library('packages/a');
  const b = library('packages/b');
  const lone = library('tools/cli');
  const graph = graphOf(
    [api, a, b, lone],
    [
      discoveredEdge(api.id, a.id),
      discoveredEdge(api.id, b.id, { confidence: 'inferred' }),
      discoveredEdge(a.id, b.id),
      discoveredEdge(b.id, lone.id),
    ],
  );
  const grouped = groupLibraries(graph, new Set(), 2);
  expect(grouped.nodes.map((node) => node.id)).toEqual([api.id, 'group:packages', lone.id]);
  const group = grouped.nodes.find((node) => node.id === 'group:packages')!;
  expect(group).toMatchObject({ type: 'module', label: 'packages/ · 2 libraries' });
  expect(group.group).toEqual({ key: 'packages', members: [a.id, b.id] });
  expect(
    grouped.edges.map(
      (edge) => `${edge.source} -> ${edge.target} ×${edge.merged ?? 1} ${edge.confidence}`,
    ),
  ).toEqual([
    `${api.id} -> group:packages ×2 inferred`,
    `group:packages -> ${lone.id} ×1 observed`,
  ]);
});

test('frontends, services and infrastructure are never grouped, and expanded folders stay open', () => {
  const a = library('packages/a');
  const b = library('packages/b');
  const graph = graphOf([api, a, b], [discoveredEdge(a.id, b.id)]);
  const open = groupLibraries(graph, new Set(['packages']), 1);
  expect(open.nodes.map((node) => node.id)).toEqual([api.id, a.id, b.id]);
  expect(open.edges).toHaveLength(1);
});

test('a folder with a single library is not a group', () => {
  const graph = graphOf([api, library('packages/a'), library('tools/b')]);
  expect(groupLibraries(graph, new Set(), 1).nodes.map((node) => node.id)).toEqual(
    graph.nodes.map((node) => node.id),
  );
});

test('grouping 1,500 libraries is fast', () => {
  const nodes = Array.from({ length: 1500 }, (_, i) => library(`packages/p${i}`));
  const edges = Array.from({ length: 4000 }, (_, i) =>
    discoveredEdge(nodes[i % 1500]!.id, nodes[(i * 7 + 1) % 1500]!.id, { id: `e${i}` }),
  );
  const started = performance.now();
  const grouped = groupLibraries(graphOf([api, ...nodes], edges), new Set(), GROUP_THRESHOLD);
  expect(grouped.nodes).toHaveLength(2);
  expect(performance.now() - started).toBeLessThan(500);
});

test('a folder takes the weakest confidence of its libraries', () => {
  const a = library('packages/a');
  const b = discoveredNode('package:packages/b/package.json', {
    confidence: 'inferred',
    evidence: [
      { path: 'packages/b/package.json', kind: 'package-manifest', lines: null, analyzer: 'm' },
    ],
  });
  const grouped = groupLibraries(graphOf([api, a, b]), new Set(), 1);
  expect(grouped.nodes.find((node) => node.group)?.confidence).toBe('inferred');
});

test('many small folders fold by their top-level folder, keeping the layout bounded', () => {
  const nodes = Array.from({ length: 900 }, (_, i) => library(`packages/team${i % 300}/lib${i}`));
  const grouped = groupLibraries(graphOf([api, ...nodes]), new Set(), GROUP_THRESHOLD);
  expect(grouped.nodes.length).toBeLessThanOrEqual(GROUP_THRESHOLD);
  expect(grouped.nodes.find((node) => node.group)?.group?.key).toBe('packages');
});

test('a folder opens only when the result stays drawable', () => {
  const small = { key: 'libs', members: Array.from({ length: 20 }, (_, i) => `l${i}`) };
  const large = { key: 'packages', members: Array.from({ length: 1500 }, (_, i) => `p${i}`) };
  expect(canExpand(small, 30)).toBe(true);
  expect(canExpand(large, 3)).toBe(false);
  expect(canExpand({ members: Array<string>(EXPAND_LIMIT).fill('m') }, EXPAND_LIMIT)).toBe(false);
});
