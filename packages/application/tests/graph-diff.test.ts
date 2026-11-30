import { expect, test } from 'vitest';
import {
  MAX_CHANGE_IDS,
  diffGraphs,
  type ArchitectureEdge,
  type ArchitectureGraph,
  type ArchitectureNode,
} from '../src/index.js';

const node = (id: string, label = id, excerptId?: string): ArchitectureNode => ({
  id,
  type: 'module',
  label,
  technology: null,
  confidence: 'observed',
  reasons: ['manifest-declared'],
  outsideWorkspace: false,
  aliases: [],
  origin: 'discovered',
  evidence: [
    {
      path: `${id}/package.json`,
      kind: 'package-manifest',
      lines: null,
      analyzer: 'node-manifest',
      ...(excerptId ? { excerptId } : {}),
    },
  ],
});
const edge = (source: string, target: string): ArchitectureEdge => ({
  id: `${source}->${target}`,
  type: 'depends-on',
  source,
  target,
  confidence: 'observed',
  reasons: ['manifest-declared'],
  origin: 'discovered',
  evidence: [],
});
const graph = (nodes: ArchitectureNode[], edges: ArchitectureEdge[] = []): ArchitectureGraph => ({
  version: 2,
  nodes,
  edges,
  diagnostics: [],
  gaps: [],
  inspectedEntries: 0,
});

test('lists added, removed and changed nodes and edges', () => {
  const before = graph([node('a'), node('b'), node('c')], [edge('a', 'b')]);
  const after = graph([node('a'), node('b', 'renamed'), node('d')], [edge('a', 'd')]);
  expect(diffGraphs(before, after)).toEqual({
    added: { nodes: ['d'], edges: ['a->d'] },
    removed: { nodes: ['c'], edges: ['a->b'] },
    changed: { nodes: ['b'], edges: [] },
    totals: { added: 2, removed: 2, changed: 1 },
  });
});

test('served excerpt keys alone are not a change', () => {
  const before = graph([node('a', 'a', 'k1')]);
  const after = graph([node('a', 'a', 'k2')]);
  expect(diffGraphs(before, after).totals).toEqual({ added: 0, removed: 0, changed: 0 });
});

test('without a previous view everything is added', () => {
  const after = graph([node('a')], [edge('a', 'a')]);
  expect(diffGraphs(null, after).totals).toEqual({ added: 2, removed: 0, changed: 0 });
});

test('lists are capped and totals stay exact', () => {
  const many = Array.from({ length: MAX_CHANGE_IDS + 20 }, (_, i) => node(`n${i}`));
  const result = diffGraphs(graph([]), graph(many, [edge('n0', 'n1')]));
  expect(result.added.nodes).toHaveLength(MAX_CHANGE_IDS);
  expect(result.added.edges).toHaveLength(0);
  expect(result.totals.added).toBe(MAX_CHANGE_IDS + 21);
});
