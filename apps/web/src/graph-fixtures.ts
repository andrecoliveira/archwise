import type { CrossRepositorySummary } from './cross-repository.js';
import type { Graph, GraphEdge, GraphNode } from './graph-types.js';

/** Test helpers: a discovered v2 node or edge with sensible defaults. */
export function discoveredNode(id: string, overrides: Partial<GraphNode> = {}): GraphNode {
  return {
    id,
    type: 'module',
    label: id,
    technology: null,
    confidence: 'observed',
    reasons: ['manifest-declared'],
    outsideWorkspace: false,
    aliases: [],
    origin: 'discovered',
    evidence: [
      { path: 'package.json', kind: 'package-manifest', lines: null, analyzer: 'node-manifest' },
    ],
    ...overrides,
  };
}

export function discoveredEdge(
  source: string,
  target: string,
  overrides: Partial<GraphEdge> = {},
): GraphEdge {
  return {
    id: `depends-on:${source}->${target}`,
    type: 'depends-on',
    source,
    target,
    confidence: 'observed',
    reasons: ['dependency-declared'],
    origin: 'discovered',
    evidence: [
      { path: 'package.json', kind: 'package-dependency', lines: null, analyzer: 'node-manifest' },
    ],
    ...overrides,
  };
}

export function graphOf(
  nodes: GraphNode[],
  edges: GraphEdge[] = [],
  overrides: Partial<Graph> = {},
): Graph {
  return {
    version: 2,
    nodes,
    edges,
    diagnostics: [],
    gaps: [],
    inspectedEntries: nodes.length,
    ...overrides,
  };
}

/** A cross-repository summary with one item of each kind (Phase 6c). */
export const crossRepositorySummary: CrossRepositorySummary = {
  relations: [{ edgeId: 'calls:a->b', status: 'inferred', reasons: ['http-env:BILLING_URL'] }],
  ambiguous: [
    {
      sourceId: 'a',
      reference: '${process.env.API_URL}/x',
      candidates: ['x', 'y'],
      code: 'ambiguous-call',
    },
  ],
  unresolved: [
    { sourceId: 'a', kind: 'call', target: 'http://nowhere/x', code: 'no-matching-service' },
  ],
  sharedTopics: [{ technology: 'kafka', name: 'orders', topicIds: ['t1', 't2'] }],
  totals: { relations: 1, ambiguous: 1, unresolved: 1, sharedTopics: 1 },
};
