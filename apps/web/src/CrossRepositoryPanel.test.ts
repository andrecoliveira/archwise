import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, expect, test, vi } from 'vitest';
import CrossRepositoryPanel from './CrossRepositoryPanel.svelte';
import { crossRepositorySummary as summary, discoveredNode } from './graph-fixtures.js';
import type { Graph } from './graph-types.js';

afterEach(cleanup);

const graph: Graph = {
  version: 2,
  nodes: [
    discoveredNode('a', { label: '@shop/web' }),
    discoveredNode('b', { label: '@billing/api' }),
  ],
  edges: [
    {
      id: 'calls:a->b',
      type: 'calls',
      source: 'a',
      target: 'b',
      confidence: 'inferred',
      reasons: ['http-env:BILLING_URL'],
      origin: 'discovered',
      evidence: [],
    },
  ],
  diagnostics: [],
  gaps: [],
  inspectedEntries: 0,
};

test('explains each relation, ambiguity and unresolved reference, and attests', async () => {
  const onAttest = vi.fn();
  render(CrossRepositoryPanel, {
    summary,
    graph,
    attestations: new Map(),
    orphans: [],
    canAttest: true,
    onAttest,
  });
  const relations = screen.getByRole('region', { name: 'Relations across repositories' });
  expect(relations.textContent).toContain('@shop/web → @billing/api');
  expect(relations.textContent).toContain('Inferred: a rule matched declared names');
  expect(screen.getByRole('region', { name: 'Ambiguous references' }).textContent).toContain(
    'matches several services, so nothing is drawn',
  );
  expect(screen.getByRole('region', { name: 'Unresolved references' }).textContent).toContain(
    'http://nowhere/x matches no service in the workspace',
  );
  expect(screen.getByRole('region', { name: 'Shared topics' }).textContent).toContain(
    'orders (kafka) is used in 2 repositories',
  );
  await fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
  expect(onAttest).toHaveBeenCalledWith('edge', 'calls:a->b', 'rejected');
});

test('shows verdicts and orphans; without the store there are no controls', () => {
  render(CrossRepositoryPanel, {
    summary,
    graph,
    attestations: new Map([
      [
        'edge:calls:a->b',
        {
          subjectKind: 'edge' as const,
          subjectId: 'calls:a->b',
          verdict: 'confirmed' as const,
          note: null,
          createdAt: 'x',
          updatedAt: 'x',
        },
      ],
    ]),
    orphans: [
      {
        subjectKind: 'node' as const,
        subjectId: 'package:gone',
        verdict: 'rejected' as const,
        note: null,
        createdAt: 'x',
        updatedAt: 'x',
      },
    ],
    canAttest: false,
    onAttest: vi.fn(),
  });
  expect(screen.getByText('Confirmed by you')).toBeTruthy();
  expect(
    screen.getByRole('region', { name: 'Attestations no longer found' }).textContent,
  ).toContain('package:gone');
  expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull();
});
