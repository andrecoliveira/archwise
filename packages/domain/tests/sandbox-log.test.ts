import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import {
  EMPTY_SANDBOX_STATE,
  SANDBOX_LIMITS,
  applyOperation,
  diffStates,
  materialize,
  replay,
  type SandboxBase,
  type SandboxOperation,
  type SandboxState,
} from '../src/index.js';

const base: SandboxBase = {
  nodes: [
    { id: 'package:web', label: '@shop/web' },
    { id: 'package:api', label: '@shop/api' },
  ],
  edges: [
    { id: 'dependency:package:web->package:api', source: 'package:web', target: 'package:api' },
  ],
};

const run = (operations: SandboxOperation[]): SandboxState => {
  const result = replay(base, operations);
  if (!result.ok) throw new Error(`${result.index}: ${result.issue}`);
  return result.state;
};

const node = (n: number, label = `Cache ${n}`): SandboxOperation => ({
  op: 'add-node',
  id: `sandbox-${n}`,
  label,
  kind: 'cache',
  x: n * 10,
  y: 0,
});

describe('operations', () => {
  test('nodes, links and assumptions apply in order', () => {
    const state = run([
      node(1),
      node(2, 'Orders'),
      { op: 'add-link', source: 'sandbox-1', target: 'sandbox-2', intent: 'REQ' },
      { op: 'update-link', source: 'sandbox-1', target: 'sandbox-2', intent: 'CACHE' },
      { op: 'set-assumption', key: 'capacity', id: 'sandbox-1', value: 250 },
      { op: 'set-failed', id: 'sandbox-2', value: true },
      { op: 'set-entry', id: 'sandbox-1' },
      { op: 'set-input-rps', value: 40 },
      { op: 'update-node', id: 'sandbox-2', label: 'Order service', x: 99 },
    ]);
    expect(state.nodes.map((n) => [n.id, n.label, n.x])).toEqual([
      ['sandbox-1', 'Cache 1', 10],
      ['sandbox-2', 'Order service', 99],
    ]);
    expect(state.links).toEqual([{ source: 'sandbox-1', target: 'sandbox-2', intent: 'CACHE' }]);
    expect(state.assumptions).toMatchObject({
      inputRps: 40,
      preferredEntryId: 'sandbox-1',
      capacity: { 'sandbox-1': 250 },
      failed: { 'sandbox-2': true },
    });
  });

  test('removing a proposed node drops its links, settings and annotations', () => {
    const state = run([
      node(1),
      node(2),
      { op: 'add-link', source: 'sandbox-1', target: 'sandbox-2', intent: 'REQ' },
      { op: 'set-entry', id: 'sandbox-1' },
      { op: 'set-assumption', key: 'latency', id: 'sandbox-1', value: 5 },
      { op: 'annotate', id: 'note-1', target: 'sandbox-1', kind: 'risk', text: 'single replica' },
      { op: 'remove-node', id: 'sandbox-1' },
    ]);
    expect(state.links).toEqual([]);
    expect(state.assumptions.preferredEntryId).toBe('');
    expect(state.assumptions.latency).toEqual({});
    expect(state.annotations).toEqual([]);
  });

  test('discovered elements can be marked removed, restored, renamed and annotated', () => {
    const state = run([
      { op: 'mark-removed', subject: 'edge', id: 'dependency:package:web->package:api' },
      { op: 'mark-removed', subject: 'node', id: 'package:api' },
      { op: 'restore', subject: 'node', id: 'package:api' },
      { op: 'relabel', id: 'package:web', label: 'Storefront' },
      {
        op: 'annotate',
        id: 'note-1',
        target: 'package:api',
        kind: 'question',
        text: '  Split it?  ',
      },
      { op: 'annotate', id: 'note-2', target: null, kind: 'decision', text: 'Use a queue' },
    ]);
    expect(state.removed).toEqual({ nodes: [], edges: ['dependency:package:web->package:api'] });
    expect(state.relabelled).toEqual({ 'package:web': 'Storefront' });
    expect(state.annotations.map((n) => n.text)).toEqual(['Split it?', 'Use a queue']);
  });

  test.each<[string, SandboxOperation[], string]>([
    ['an unknown proposed node', [{ op: 'remove-node', id: 'sandbox-9' }], 'unknown-target'],
    ['a duplicate id', [node(1), node(1)], 'duplicate'],
    [
      'an id that is not a proposed id',
      [{ ...node(1), id: 'package:x' } as SandboxOperation],
      'invalid-operation',
    ],
    [
      'a link to an unknown node',
      [node(1), { op: 'add-link', source: 'sandbox-1', target: 'sandbox-2', intent: 'REQ' }],
      'unknown-target',
    ],
    [
      'a self link',
      [node(1), { op: 'add-link', source: 'sandbox-1', target: 'sandbox-1', intent: 'REQ' }],
      'invalid-operation',
    ],
    [
      'marking a proposed node removed',
      [node(1), { op: 'mark-removed', subject: 'node', id: 'sandbox-1' }],
      'not-discovered',
    ],
    [
      'renaming an unknown element',
      [{ op: 'relabel', id: 'package:gone', label: 'x' }],
      'unknown-target',
    ],
    [
      'restoring what was not removed',
      [{ op: 'restore', subject: 'node', id: 'package:web' }],
      'unknown-target',
    ],
    ['a label with a secret', [node(1, `key ghp_${'a'.repeat(36)}`)], 'secret-pattern'],
    ['an empty label', [node(1, '')], 'invalid-label'],
    [
      'too many replicas',
      [node(1), { op: 'set-assumption', key: 'replicas', id: 'sandbox-1', value: 17 }],
      'out-of-range',
    ],
    [
      'fractional replicas',
      [node(1), { op: 'set-assumption', key: 'replicas', id: 'sandbox-1', value: 1.5 }],
      'out-of-range',
    ],
    [
      'a hit rate above 1',
      [node(1), { op: 'set-assumption', key: 'hitRate', id: 'sandbox-1', value: 2 }],
      'out-of-range',
    ],
    ['negative traffic', [{ op: 'set-input-rps', value: -1 }], 'out-of-range'],
    [
      'a blank annotation',
      [{ op: 'annotate', id: 'note-1', target: null, kind: 'risk', text: '   ' }],
      'invalid-label',
    ],
    [
      'an annotation on nothing',
      [{ op: 'annotate', id: 'note-1', target: 'package:gone', kind: 'risk', text: 'x' }],
      'unknown-target',
    ],
  ])('refuses %s', (_name, operations, issue) => {
    const result = replay(base, operations);
    expect(result).toMatchObject({ ok: false, index: operations.length - 1, issue });
  });

  test('replay refuses malformed JSON operations and too long a log', () => {
    expect(replay(base, [{ op: 'explode' }])).toMatchObject({
      ok: false,
      issue: 'invalid-operation',
    });
    expect(replay(base, [null])).toMatchObject({ ok: false, index: 0 });
    const many = Array.from({ length: SANDBOX_LIMITS.operations + 1 }, () => ({
      op: 'set-input-rps',
      value: 1,
    }));
    expect(replay(base, many)).toMatchObject({ ok: false, issue: 'limit' });
  });

  test('a refused operation leaves the state as it was', () => {
    const state = run([node(1)]);
    const result = applyOperation(state, node(1), base);
    expect(result.ok).toBe(false);
    expect(state.nodes).toHaveLength(1);
  });
});

/** A small deterministic generator of valid operation sequences. */
function randomOperations(seed: number, count: number): SandboxOperation[] {
  let x = seed;
  const next = (n: number): number => {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    return x % n;
  };
  let state = EMPTY_SANDBOX_STATE;
  let counter = 0;
  const ops: SandboxOperation[] = [];
  for (let i = 0; ops.length < count && i < count * 20; i++) {
    const ids = state.nodes.map((n) => n.id);
    const pick = (): string => ids[next(ids.length)]!;
    const candidates: SandboxOperation[] = [
      {
        op: 'add-node',
        id: `sandbox-${++counter}`,
        label: `N${counter}`,
        kind: 'service',
        x: next(500),
        y: next(500),
      },
      { op: 'set-input-rps', value: next(1000) },
      { op: 'mark-removed', subject: 'node', id: base.nodes[next(2)]!.id },
      { op: 'restore', subject: 'node', id: base.nodes[next(2)]!.id },
      { op: 'relabel', id: base.nodes[next(2)]!.id, label: next(2) ? `R${next(9)}` : null },
      {
        op: 'annotate',
        id: `note-${++counter}`,
        target: next(2) ? null : 'package:web',
        kind: 'risk',
        text: `t${next(9)}`,
      },
    ];
    if (ids.length > 0) {
      candidates.push(
        { op: 'remove-node', id: pick() },
        { op: 'update-node', id: pick(), x: next(500), label: `U${next(9)}` },
        { op: 'add-link', source: pick(), target: pick(), intent: 'REQ' },
        { op: 'set-assumption', key: 'capacity', id: pick(), value: next(2) ? next(900) : null },
        { op: 'set-failed', id: pick(), value: next(2) === 0 },
        { op: 'set-entry', id: next(3) ? pick() : '' },
      );
    }
    if (state.links.length > 0) {
      const link = state.links[next(state.links.length)]!;
      candidates.push(
        { op: 'remove-link', source: link.source, target: link.target },
        { op: 'update-link', source: link.source, target: link.target, intent: 'ASYNC' },
      );
    }
    if (state.annotations.length > 0) {
      candidates.push({
        op: 'remove-annotation',
        id: state.annotations[next(state.annotations.length)]!.id,
      });
    }
    const op = candidates[next(candidates.length)]!;
    const result = applyOperation(state, op, base);
    if (result.ok) {
      state = result.state;
      ops.push(op);
    }
  }
  return ops;
}

describe('diff and materialization', () => {
  test('applying diff(a, b) to a always gives b', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const ops = randomOperations(seed, 40);
      const cut = seed % ops.length;
      const a = run(ops.slice(0, cut));
      const b = run(ops);
      const result = replay(base, [...ops.slice(0, cut), ...diffStates(a, b)]);
      expect(result.ok && result.state).toEqual(b);
      // And back again.
      const back = replay(base, [...ops, ...diffStates(b, a)]);
      expect(back.ok && back.state).toEqual(a);
    }
  });

  test('identical states have an empty diff', () => {
    const state = run(randomOperations(7, 30));
    expect(diffStates(state, state)).toEqual([]);
  });

  test('a thousand operations never change the base revision (hash check)', () => {
    const hash = () => createHash('sha256').update(JSON.stringify(base)).digest('hex');
    const before = hash();
    Object.freeze(base);
    for (const graph of [base.nodes, base.edges]) graph.forEach((item) => Object.freeze(item));
    const ops = randomOperations(42, 1000);
    const state = run(ops);
    const derived = materialize(base, state);
    expect(hash()).toBe(before);
    expect(derived.nodes.map((n) => n.node)).toEqual(base.nodes);
  });

  test('materialization tags each discovered element and carries the proposal', () => {
    const state = run([
      node(1),
      { op: 'mark-removed', subject: 'node', id: 'package:api' },
      { op: 'relabel', id: 'package:web', label: 'Storefront' },
    ]);
    const derived = materialize(base, state);
    expect(derived.nodes.map((n) => [n.node.id, n.origin, n.label])).toEqual([
      ['package:web', 'changed', 'Storefront'],
      ['package:api', 'removed', '@shop/api'],
    ]);
    // A relation to a removed component is removed with it.
    expect(derived.edges.map((e) => e.origin)).toEqual(['removed']);
    expect(derived.proposed.map((n) => n.id)).toEqual(['sandbox-1']);
  });
});
