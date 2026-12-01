import { describe, expect, test } from 'vitest';
import {
  MAX_COMPARISON_ITEMS,
  compareSandbox,
  narrative,
  replay,
  type CompareEdge,
  type CompareNode,
  type SandboxOperation,
} from '../src/index.js';

const node = (id: string, extra: Partial<CompareNode> = {}): CompareNode => ({
  id,
  label: id,
  ...extra,
});
const edge = (source: string, target: string, type = 'calls'): CompareEdge => ({
  id: `${type}:${source}->${target}`,
  source,
  target,
  type,
});

/** web → api → db, api → queue → worker, worker → api (a cycle), api ⊃ lib. */
const base = {
  nodes: [
    node('web', { entry: true, group: 'r1' }),
    node('api', { entry: true, group: 'r2' }),
    node('db', { group: 'r2' }),
    node('queue', { group: 'r2' }),
    node('worker', { group: 'r2' }),
    node('lib', { group: 'r2' }),
  ],
  edges: [
    edge('web', 'api'),
    edge('api', 'db'),
    edge('api', 'queue'),
    edge('queue', 'worker'),
    edge('worker', 'api'),
    edge('api', 'lib', 'contains'),
  ],
};

const stateOf = (operations: SandboxOperation[]) => {
  const result = replay(
    { nodes: base.nodes.map(({ id, label }) => ({ id, label })), edges: base.edges },
    operations,
  );
  if (!result.ok) throw new Error(result.issue);
  return result.state;
};

const labelOf = (id: string): string => id;

describe('compareSandbox', () => {
  test('an empty Sandbox changes nothing', () => {
    const comparison = compareSandbox(base, stateOf([]));
    expect(comparison.cycles).toEqual({ introduced: [], broken: [] });
    expect(comparison.singlePointsOfFailure).toEqual({ introduced: [], resolved: [] });
    expect(narrative(comparison, labelOf)).toEqual([
      'No structural change from the discovered graph.',
    ]);
  });

  test('removing a relation breaks a cycle and is told so', () => {
    const comparison = compareSandbox(
      base,
      stateOf([{ op: 'mark-removed', subject: 'edge', id: 'calls:worker->api' }]),
    );
    expect(comparison.cycles.broken).toEqual([['api', 'queue', 'worker', 'api']]);
    expect(comparison.removed.edges).toEqual(['calls:worker->api']);
    expect(narrative(comparison, labelOf)).toContain(
      'Breaks the cycle api → queue → worker → api.',
    );
  });

  test('a removed component takes its relations; contains never counts as a path', () => {
    const comparison = compareSandbox(
      base,
      stateOf([{ op: 'mark-removed', subject: 'node', id: 'queue' }]),
    );
    expect(comparison.removed.nodes).toEqual(['queue']);
    expect(comparison.removed.edges).toEqual(['calls:api->queue', 'calls:queue->worker']);
    expect(comparison.cycles.broken).toHaveLength(1);
    // queue was the only way to worker from the entries.
    expect(comparison.singlePointsOfFailure.resolved).toEqual([]);
  });

  test('single points of failure: a chain introduces them, a bypass resolves them', () => {
    // Base: web reaches db only through api, so api dominates db (api is also an entry).
    const chain = compareSandbox(
      base,
      stateOf([
        { op: 'add-node', id: 'sandbox-1', label: 'gateway', kind: 'service', x: 0, y: 0 },
        { op: 'add-node', id: 'sandbox-2', label: 'cache', kind: 'cache', x: 0, y: 0 },
        { op: 'add-node', id: 'sandbox-3', label: 'store', kind: 'database', x: 0, y: 0 },
        { op: 'add-link', source: 'sandbox-1', target: 'sandbox-2', intent: 'REQ' },
        { op: 'add-link', source: 'sandbox-2', target: 'sandbox-3', intent: 'DB' },
      ]),
    );
    expect(chain.singlePointsOfFailure.introduced).toEqual(['sandbox-2']);
    expect(narrative(chain, labelOf)).toEqual(
      expect.arrayContaining([
        'Adds 3 components and 2 connections.',
        'Makes sandbox-2 a single point of failure: some paths now depend on it alone.',
      ]),
    );
    const bypass = compareSandbox(
      base,
      stateOf([
        { op: 'add-node', id: 'sandbox-1', label: 'gateway', kind: 'service', x: 0, y: 0 },
        { op: 'add-node', id: 'sandbox-2', label: 'cache', kind: 'cache', x: 0, y: 0 },
        { op: 'add-node', id: 'sandbox-3', label: 'store', kind: 'database', x: 0, y: 0 },
        { op: 'add-link', source: 'sandbox-1', target: 'sandbox-2', intent: 'REQ' },
        { op: 'add-link', source: 'sandbox-2', target: 'sandbox-3', intent: 'DB' },
        { op: 'add-link', source: 'sandbox-1', target: 'sandbox-3', intent: 'DB' },
      ]),
    );
    expect(bypass.singlePointsOfFailure.introduced).toEqual([]);
  });

  test('a single point of failure in the base is resolved by removing what depends on it', () => {
    const tail = {
      nodes: [node('web', { entry: true }), node('api'), node('db')],
      edges: [edge('web', 'api'), edge('api', 'db')],
    };
    const before = compareSandbox(tail, replayOn(tail, []));
    expect(before.singlePointsOfFailure).toEqual({ introduced: [], resolved: [] });
    const after = compareSandbox(
      tail,
      replayOn(tail, [{ op: 'mark-removed', subject: 'node', id: 'db' }]),
    );
    expect(after.singlePointsOfFailure.resolved).toEqual(['api']);
    expect(narrative(after, labelOf)).toContain('api is no longer a single point of failure.');
  });

  test('relations between repositories are counted before and after', () => {
    const comparison = compareSandbox(
      base,
      stateOf([{ op: 'mark-removed', subject: 'edge', id: 'calls:web->api' }]),
    );
    expect(comparison.crossings).toEqual({ before: 1, after: 0 });
    expect(narrative(comparison, labelOf)).toContain('Removes 1 relation between repositories.');
  });

  test('renames are listed; lists are capped', () => {
    const comparison = compareSandbox(
      base,
      stateOf([{ op: 'relabel', id: 'api', label: 'Orders' }]),
    );
    expect(comparison.renamed).toEqual(['api']);
    expect(narrative(comparison, labelOf)).toEqual(['Renames 1 discovered component.']);
    const many = Array.from({ length: MAX_COMPARISON_ITEMS + 5 }, (_, i): SandboxOperation => ({
      op: 'add-node',
      id: `sandbox-${i + 1}`,
      label: `n${i}`,
      kind: 'service',
      x: 0,
      y: 0,
    }));
    expect(compareSandbox(base, stateOf(many)).added.nodes).toHaveLength(MAX_COMPARISON_ITEMS);
  });

  test('a long chain does not overflow the stack', () => {
    const count = 20_000;
    const long = {
      nodes: Array.from({ length: count }, (_, i) => node(`n${i}`, { entry: i === 0 })),
      edges: Array.from({ length: count - 1 }, (_, i) => edge(`n${i}`, `n${i + 1}`)),
    };
    const comparison = compareSandbox(long, replayOn(long, []));
    expect(comparison.cycles.introduced).toEqual([]);
  });
});

function replayOn(
  graph: { nodes: readonly CompareNode[]; edges: readonly CompareEdge[] },
  operations: SandboxOperation[],
) {
  const result = replay(
    { nodes: graph.nodes.map(({ id, label }) => ({ id, label })), edges: graph.edges },
    operations,
  );
  if (!result.ok) throw new Error(result.issue);
  return result.state;
}

describe('review cases', () => {
  test('a cycle that shrinks is neither broken nor introduced; one that disappears is broken', () => {
    const ring = {
      nodes: ['a', 'b', 'c', 'd'].map((id) => node(id, { entry: id === 'a' })),
      edges: [edge('a', 'b'), edge('b', 'c'), edge('c', 'd'), edge('d', 'a'), edge('b', 'd')],
    };
    const shrunk = compareSandbox(
      ring,
      replayOn(ring, [{ op: 'mark-removed', subject: 'node', id: 'c' }]),
    );
    expect(shrunk.cycles).toEqual({ introduced: [], broken: [] });
    const gone = compareSandbox(
      ring,
      replayOn(ring, [{ op: 'mark-removed', subject: 'edge', id: 'calls:d->a' }]),
    );
    expect(gone.cycles.broken).toHaveLength(1);
    expect(gone.cycles.introduced).toEqual([]);
  });

  test('counts in the narrative are exact past the list cap; contains is not a relation', () => {
    const wide = {
      nodes: [
        node('hub', { entry: true }),
        ...Array.from({ length: 120 }, (_, i) => node(`n${i}`)),
      ],
      edges: [
        ...Array.from({ length: 120 }, (_, i) => edge('hub', `n${i}`)),
        edge('n0', 'n1', 'contains'),
      ],
    };
    const comparison = compareSandbox(
      wide,
      replayOn(
        wide,
        Array.from({ length: 120 }, (_, i): SandboxOperation => ({
          op: 'mark-removed',
          subject: 'node',
          id: `n${i}`,
        })),
      ),
    );
    expect(comparison.removed.nodes).toHaveLength(MAX_COMPARISON_ITEMS);
    expect(comparison.totals).toMatchObject({ removedNodes: 120, removedEdges: 120 });
    expect(narrative(comparison, labelOf)[0]).toBe(
      'Removes 120 discovered components and 120 relations.',
    );
  });

  test('a large graph with many entries compares quickly', () => {
    let seed = 7;
    const random = (n: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      return seed % n;
    };
    const big = {
      nodes: Array.from({ length: 1500 }, (_, i) => node(`n${i}`, { entry: i % 5 === 0 })),
      edges: Array.from({ length: 4000 }, (_, i) =>
        edge(`n${random(1500)}`, `n${random(1500)}`, `t${i}`),
      ),
    };
    const started = performance.now();
    compareSandbox(big, replayOn(big, []));
    expect(performance.now() - started).toBeLessThan(1500);
  });
});
