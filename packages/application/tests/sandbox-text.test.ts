import { expect, test } from 'vitest';
import { inspectSandboxText, MAX_SANDBOX_BYTES } from '../src/index.js';

test('summarizes a minimal valid sandbox document', () => {
  expect(
    inspectSandboxText(
      '{"format":"archwise-sandbox","version":1,"nodes":[{}],"draft":{"savedA":null,"savedB":{}}}',
    ),
  ).toEqual({ ok: true, summary: { componentCount: 1, hasSnapshots: true } });
});

test('reports no snapshots when both slots are null', () => {
  expect(
    inspectSandboxText(
      '{"format":"archwise-sandbox","version":1,"nodes":[],"draft":{"savedA":null,"savedB":null}}',
    ),
  ).toEqual({ ok: true, summary: { componentCount: 0, hasSnapshots: false } });
});

test.each([
  'not json',
  '[]',
  'null',
  '{"format":"other","version":1,"nodes":[],"draft":{}}',
  '{"format":"archwise-sandbox","version":2,"nodes":[],"draft":{}}',
  '{"format":"archwise-sandbox","version":1,"nodes":{},"draft":{}}',
  '{"format":"archwise-sandbox","version":1,"nodes":[]}',
  '{"format":"archwise-sandbox","version":1,"nodes":[],"draft":[]}',
  '{"__proto__":{}}',
])('rejects %s without throwing', (text) => {
  expect(inspectSandboxText(text)).toEqual({ ok: false, code: 'invalid-sandbox' });
});

test('rejects documents above the byte limit', () => {
  const padding = ' '.repeat(MAX_SANDBOX_BYTES + 1);
  expect(inspectSandboxText(`${padding}{}`)).toEqual({ ok: false, code: 'too-large' });
});

test('a v2 history counts the components at its cursor', () => {
  const add = (n: number) => ({
    op: 'add-node',
    id: `sandbox-${n}`,
    label: `N${n}`,
    kind: 'service',
    x: 0,
    y: 0,
  });
  const history = (cursor: number, extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      format: 'archwise-sandbox',
      version: 2,
      projectSignature: 'sig',
      edits: [
        { operations: [add(1), add(2)] },
        { operations: [{ op: 'remove-node', id: 'sandbox-1' }] },
      ],
      cursor,
      checkpoints: [],
      scenarios: { savedA: null, savedB: null },
      ...extra,
    });
  expect(inspectSandboxText(history(2))).toEqual({
    ok: true,
    summary: { componentCount: 1, hasSnapshots: false },
  });
  expect(inspectSandboxText(history(1))).toMatchObject({ summary: { componentCount: 2 } });
  expect(inspectSandboxText(history(3)).ok).toBe(false);
  expect(inspectSandboxText(history(1, { edits: [{ operations: [{ op: 'nope' }] }] })).ok).toBe(
    false,
  );
  expect(
    inspectSandboxText(history(0, { scenarios: { savedA: { slot: 'A' }, savedB: null } })),
  ).toMatchObject({ summary: { hasSnapshots: true } });
});
