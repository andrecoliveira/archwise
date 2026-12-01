import { expect, test } from 'vitest';
import {
  planRebase,
  replay,
  resolveRebase,
  type SandboxBase,
  type SandboxOperation,
} from '../src/index.js';

const oldBase: SandboxBase = {
  nodes: [
    { id: 'package:api', label: 'api' },
    { id: 'package:legacy', label: 'legacy' },
  ],
  edges: [
    {
      id: 'dependency:package:api->package:legacy',
      source: 'package:api',
      target: 'package:legacy',
    },
  ],
};
const newBase: SandboxBase = { nodes: [{ id: 'package:api', label: 'api' }], edges: [] };

const operations: SandboxOperation[] = [
  { op: 'add-node', id: 'sandbox-1', label: 'Queue', kind: 'queue', x: 0, y: 0 },
  { op: 'mark-removed', subject: 'node', id: 'package:legacy' },
  { op: 'relabel', id: 'package:api', label: 'Orders API' },
  { op: 'mark-removed', subject: 'edge', id: 'dependency:package:api->package:legacy' },
];

test('a rebase keeps what still applies and lists the rest as conflicts', () => {
  expect(replay(oldBase, operations).ok).toBe(true);
  const plan = planRebase(newBase, operations);
  expect(plan.kept.map((item) => item.index)).toEqual([0, 2]);
  expect(plan.conflicts.map((c) => [c.index, c.reason])).toEqual([
    [1, 'target-missing'],
    [3, 'target-missing'],
  ]);
});

test('no conflict means nothing to resolve', () => {
  const plan = planRebase(oldBase, operations);
  expect(plan.conflicts).toEqual([]);
  expect(resolveRebase(plan, new Map(), oldBase)).toEqual({ ok: true, operations });
});

test('every conflict needs an explicit resolution', () => {
  const plan = planRebase(newBase, operations);
  expect(resolveRebase(plan, new Map([[1, 'accept']]), newBase)).toEqual({
    ok: false,
    unresolved: [3],
  });
});

test('accept drops the operation; keep and discard drop it and leave a question note', () => {
  const plan = planRebase(newBase, operations);
  const outcome = resolveRebase(
    plan,
    new Map([
      [1, 'keep'],
      [3, 'accept'],
    ]),
    newBase,
  );
  if (!outcome.ok) throw new Error('unresolved');
  const result = replay(newBase, outcome.operations);
  if (!result.ok) throw new Error(result.issue);
  expect(result.state.nodes.map((n) => n.id)).toEqual(['sandbox-1']);
  expect(result.state.relabelled).toEqual({ 'package:api': 'Orders API' });
  expect(result.state.annotations).toEqual([
    {
      id: 'note-1',
      target: null,
      kind: 'question',
      text: 'Kept for review after a rebase: remove node package:legacy',
    },
  ]);
  const discarded = resolveRebase(
    plan,
    new Map([
      [1, 'discard'],
      [3, 'discard'],
    ]),
    newBase,
  );
  if (!discarded.ok) throw new Error('unresolved');
  expect(
    replay(newBase, discarded.operations).ok &&
      discarded.operations.filter((op) => op.op === 'annotate'),
  ).toHaveLength(2);
});

test('a proposed id that the new base now discovers is a duplicate conflict', () => {
  const clash: SandboxBase = { nodes: [{ id: 'sandbox-1', label: 'x' }], edges: [] };
  expect(planRebase(clash, operations.slice(0, 1)).conflicts).toMatchObject([
    { reason: 'duplicate' },
  ]);
});

test('steps that refer to a clashing proposed id are conflicts too', () => {
  const clash: SandboxBase = { nodes: [{ id: 'sandbox-1', label: 'x' }], edges: [] };
  const plan = planRebase(clash, [
    { op: 'add-node', id: 'sandbox-1', label: 'Queue', kind: 'queue', x: 0, y: 0 },
    { op: 'annotate', id: 'note-1', target: 'sandbox-1', kind: 'risk', text: 'Single broker' },
  ]);
  expect(plan.kept).toEqual([]);
  expect(plan.conflicts.map((c) => [c.index, c.reason])).toEqual([
    [0, 'duplicate'],
    [1, 'target-missing'],
  ]);
});

test('a kept proposal that cannot be noted stops the rebase instead of vanishing', () => {
  const notes: SandboxOperation[] = Array.from({ length: 200 }, (_, i) => ({
    op: 'annotate',
    id: `note-${i + 1}`,
    target: null,
    kind: 'question',
    text: `n${i}`,
  }));
  const plan = planRebase(newBase, [
    ...notes,
    { op: 'mark-removed', subject: 'node', id: 'package:legacy' },
  ]);
  expect(resolveRebase(plan, new Map([[200, 'keep']]), newBase)).toEqual({
    ok: false,
    unresolved: [],
    notesFull: true,
  });
});
