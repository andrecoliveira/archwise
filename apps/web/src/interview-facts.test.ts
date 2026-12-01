import { compareSandbox, EMPTY_SANDBOX_STATE } from '@archwise/domain';
import { expect, test } from 'vitest';
import { discoveredNode, graphOf } from './graph-fixtures.js';
import { interviewFacts } from './interview-facts.js';
import { DEFAULT_SETTINGS } from './scenario-adapter.js';
import { defaultSimulationDraft, type SandboxDocument } from './sandbox-persistence.js';

const document: SandboxDocument = {
  format: 'archwise-sandbox',
  version: 1,
  projectSignature: 'sig',
  nodes: [
    { id: 'sandbox-1', label: 'Gateway', kind: 'service', x: 0, y: 0 },
    { id: 'sandbox-2', label: 'Store', kind: 'database', x: 0, y: 0 },
  ],
  connections: [{ source: 'sandbox-1', target: 'sandbox-2', intent: 'DB' }],
  draft: { ...defaultSimulationDraft(), inputRps: 150, capacities: { 'sandbox-2': 100 } },
};

test('facts hold counts, kinds, names and scenario results; never paths or evidence', () => {
  const graph = graphOf(
    [discoveredNode('a'), discoveredNode('b', { type: 'datastore' }), discoveredNode('c')],
    [],
    {
      gaps: [{ path: 'secret/dir/x.ts', reason: 'unsupported-language' } as never],
    },
  );
  const facts = interviewFacts({
    graph,
    rejected: new Set(['c']),
    document,
    comparison: compareSandbox({ nodes: [], edges: [] }, EMPTY_SANDBOX_STATE),
    notes: 2,
    settings: DEFAULT_SETTINGS,
    label: (id) => id,
  });
  expect(facts.discovered).toEqual({ components: 2, relations: 0, gaps: 1 });
  expect(facts.kinds).toEqual({ module: 1, datastore: 2 });
  expect(facts.proposal).toEqual({ components: 2, notes: 2, removed: 0 });
  expect(facts.simulation!.droppedRps).toBeGreaterThan(0);
  expect(facts.simulation!.droppedAtGrowth).toBeGreaterThan(facts.simulation!.droppedRps);
  expect(JSON.stringify(facts)).not.toMatch(/secret\/dir|x\.ts/);
});

test('an empty Sandbox has no scenario results', () => {
  const facts = interviewFacts({
    graph: graphOf([]),
    rejected: new Set(),
    document: { ...document, nodes: [], connections: [] },
    comparison: compareSandbox({ nodes: [], edges: [] }, EMPTY_SANDBOX_STATE),
    notes: 0,
    settings: DEFAULT_SETTINGS,
    label: (id) => id,
  });
  expect(facts.simulation).toBeNull();
});
