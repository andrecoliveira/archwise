import { EMPTY_SANDBOX_STATE } from '@archwise/domain';
import { answer, ask, newInterview } from '@archwise/interviewer';
import { expect, test } from 'vitest';
import { browserContext } from './ai-context.js';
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
  draft: defaultSimulationDraft(),
};

test('the browser context names the Sandbox, the results with their basis, and the interview', () => {
  const proposal = {
    ...EMPTY_SANDBOX_STATE,
    nodes: [
      { id: 'sandbox-1', label: 'Gateway', kind: 'service' as const, x: 0, y: 0 },
      { id: 'sandbox-2', label: 'Store', kind: 'database' as const, x: 0, y: 0 },
    ],
    links: [{ source: 'sandbox-1', target: 'sandbox-2', intent: 'DB' as const }],
    annotations: [{ id: 'note-1', target: null, kind: 'risk' as const, text: 'One store' }],
  };
  const interview = answer(
    ask(newInterview('coach', 'core'), 'obs-signals'),
    'obs-signals',
    'errors',
  );
  const context = browserContext({
    proposal,
    label: (id) => (id === 'sandbox-1' ? 'Gateway' : 'Store'),
    document,
    settings: DEFAULT_SETTINGS,
    interview,
  });
  expect(context.sandbox!.connections).toEqual([{ from: 'Gateway', to: 'Store', intent: 'DB' }]);
  expect(context.sandbox!.notes).toEqual([{ kind: 'risk', text: 'One store' }]);
  expect(context.simulation!.lines[1]).toMatch(/^availability .* % \(estimated from defaults\)$/);
  expect(context.interview).toEqual([
    {
      question: 'Which three signals would tell you the critical flow is healthy?',
      answer: 'errors',
    },
  ]);
  // Ids and positions never leave; only labels and kinds.
  expect(JSON.stringify(context)).not.toMatch(/sandbox-1|"x"/);
});
