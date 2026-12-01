import { expect, test } from 'vitest';
import {
  baseOf,
  canRedo,
  canUndo,
  currentState,
  documentFromState,
  emptyHistory,
  jumpTo,
  parseSandboxText,
  HISTORY_BYTE_BUDGET,
  record,
  redo,
  saveCheckpoint,
  serializeHistory,
  stateFromDocument,
  undo,
} from './sandbox-history.js';
import { defaultSimulationDraft, type SandboxDocument } from './sandbox-persistence.js';
import { discoveredNode, graphOf } from './graph-fixtures.js';

const graph = graphOf([discoveredNode('package:api', { label: '@shop/api' })]);
const base = baseOf(graph);
const SIG = 'sig';

const doc = (
  labels: string[],
  overrides: Partial<SandboxDocument['draft']> = {},
): SandboxDocument => ({
  format: 'archwise-sandbox',
  version: 1,
  projectSignature: SIG,
  nodes: labels.map((label, index) => ({
    id: `sandbox-${index + 1}`,
    label,
    kind: 'service',
    x: index * 100,
    y: 0,
  })),
  connections: [],
  draft: { ...defaultSimulationDraft(), ...overrides },
});

const step = (history: ReturnType<typeof emptyHistory>, labels: string[]) => {
  const outcome = record(history, base, stateFromDocument(doc(labels)));
  if (!outcome.ok) throw new Error(outcome.message);
  return outcome.history;
};
const labels = (history: ReturnType<typeof emptyHistory>) =>
  currentState(history, base).nodes.map((node) => node.label);

test('each change is one edit; undo and redo move the cursor', () => {
  let history = emptyHistory(SIG);
  expect(canUndo(history)).toBe(false);
  history = step(history, ['Api']);
  history = step(history, ['Api', 'Cache']);
  history = step(history, ['Api gateway', 'Cache']);
  expect(history.edits).toHaveLength(3);
  expect(labels(history)).toEqual(['Api gateway', 'Cache']);
  history = undo(history);
  expect(labels(history)).toEqual(['Api', 'Cache']);
  history = undo(undo(history));
  expect(labels(history)).toEqual([]);
  expect(canUndo(history)).toBe(false);
  history = redo(history);
  expect(labels(history)).toEqual(['Api']);
  expect(canRedo(history)).toBe(true);
});

test('an unchanged state records nothing; a new edit after undo drops the redo tail', () => {
  let history = step(step(emptyHistory(SIG), ['A']), ['A', 'B']);
  expect(step(history, ['A', 'B'])).toBe(history);
  history = saveCheckpoint(history, 'two');
  history = undo(history);
  history = saveCheckpoint(history, 'one');
  history = step(history, ['A', 'C']);
  expect(history.edits).toHaveLength(2);
  expect(canRedo(history)).toBe(false);
  expect(history.checkpoints.map((c) => c.name)).toEqual(['one']);
});

test('checkpoints name a position and can be jumped to', () => {
  let history = step(emptyHistory(SIG), ['A']);
  history = saveCheckpoint(history, '  first  ');
  history = step(history, ['A', 'B']);
  expect(() => saveCheckpoint(history, ' ')).toThrow(/1 to 80/);
  history = jumpTo(history, history.checkpoints[0]!.at);
  expect(labels(history)).toEqual(['A']);
  expect(history.checkpoints).toEqual([{ name: 'first', at: 1 }]);
});

test('a v1 document migrates into a one-edit log with its scenarios', () => {
  const v1 = doc(['Api', 'Cache'], { inputRps: 250, capacities: { 'sandbox-1': 300 } });
  const history = parseSandboxText(JSON.stringify(v1), SIG, base);
  expect(history.version).toBe(2);
  expect(history.edits).toHaveLength(1);
  const restored = documentFromState(currentState(history, base), SIG, history.scenarios);
  expect(restored.nodes).toEqual(v1.nodes);
  expect(restored.draft.inputRps).toBe(250);
  expect(restored.draft.capacities).toEqual({ 'sandbox-1': 300 });
});

test('a v2 history round-trips and every invalid part is refused', () => {
  let history = step(step(emptyHistory(SIG), ['A']), ['A', 'B']);
  history = saveCheckpoint(undo(history), 'one');
  const text = serializeHistory(history);
  expect(parseSandboxText(text, SIG, base)).toEqual(history);
  const broken = (patch: Record<string, unknown>) =>
    JSON.stringify({ ...JSON.parse(text), ...patch });
  expect(() => parseSandboxText(text, 'other', base)).toThrow(/different discovered project/);
  expect(() => parseSandboxText(broken({ cursor: 9 }), SIG, base)).toThrow(/position/);
  expect(() =>
    parseSandboxText(
      broken({ edits: [{ operations: [{ op: 'remove-node', id: 'sandbox-1' }] }] }),
      SIG,
      base,
    ),
  ).toThrow(/operation 1 is invalid/);
  expect(() => parseSandboxText(broken({ edits: [{ operations: [] }] }), SIG, base)).toThrow(
    /history/,
  );
  expect(() =>
    parseSandboxText(broken({ checkpoints: [{ name: 'x', at: 99 }] }), SIG, base),
  ).toThrow(/checkpoints/);
  expect(() => parseSandboxText(broken({ version: 3 }), SIG, base)).toThrow(/version/);
  expect(() => parseSandboxText('x'.repeat(300_000), SIG, base)).toThrow(/256 KiB/);
});

test('a discovered element in the log needs the same base', () => {
  const history = {
    ...emptyHistory(SIG),
    edits: [
      {
        operations: [{ op: 'mark-removed' as const, subject: 'node' as const, id: 'package:api' }],
      },
    ],
    cursor: 1,
  };
  const text = serializeHistory(history);
  expect(currentState(parseSandboxText(text, SIG, base), base).removed.nodes).toEqual([
    'package:api',
  ]);
  expect(() => parseSandboxText(text, SIG, baseOf(graphOf([])))).toThrow(/invalid/);
});

test('a change the log refuses is reported and never stored', () => {
  const history = step(emptyHistory(SIG), ['Api']);
  const outcome = record(history, base, stateFromDocument(doc([''])));
  expect(outcome.ok).toBe(false);
  expect(!outcome.ok && outcome.message).toMatch(/1 to 80 characters for a proposed name/);
  const secret = record(history, base, stateFromDocument(doc([`ghp_${'a'.repeat(36)}`])));
  expect(secret.ok).toBe(false);
  expect(labels(history)).toEqual(['Api']);
});

test('a v1 session with a name the log refuses still opens, under a neutral name', () => {
  const v1 = doc(['', 'Cache']);
  const history = parseSandboxText(JSON.stringify(v1), SIG, base);
  expect(labels(history)).toEqual(['Component 1', 'Cache']);
});

test('proposal parts the canvas does not hold survive a canvas change', () => {
  const marked = {
    ...emptyHistory(SIG),
    edits: [
      {
        operations: [
          { op: 'mark-removed' as const, subject: 'node' as const, id: 'package:api' },
          {
            op: 'annotate' as const,
            id: 'note-1',
            target: null,
            kind: 'risk' as const,
            text: 'Single region',
          },
        ],
      },
    ],
    cursor: 1,
  };
  const next = step(marked, ['Cache']);
  const state = currentState(next, base);
  expect(state.removed.nodes).toEqual(['package:api']);
  expect(state.annotations.map((note) => note.text)).toEqual(['Single region']);
  expect(next.edits).toHaveLength(2);
});

test('a long history merges its older steps instead of refusing to save', () => {
  let history = emptyHistory(SIG);
  let compacted = false;
  for (let i = 0; i < 2500 && !compacted; i++) {
    const outcome = record(
      history,
      base,
      stateFromDocument({ ...doc(['Api']), nodes: [{ ...doc(['Api']).nodes[0]!, x: i + 1 }] }),
    );
    if (!outcome.ok) throw new Error(outcome.message);
    compacted = outcome.compacted;
    history = outcome.history;
  }
  expect(compacted).toBe(true);
  expect(history.edits.length).toBeLessThanOrEqual(2);
  expect(new TextEncoder().encode(serializeHistory(history)).length).toBeLessThan(
    HISTORY_BYTE_BUDGET,
  );
  expect(currentState(history, base).nodes[0]!.x).toBeGreaterThan(1);
}, 30_000);

test('a preset-less node never records a spurious preset change', () => {
  const history = step(emptyHistory(SIG), ['Api']);
  const withEmpty = doc(['Api']);
  const outcome = record(
    history,
    base,
    stateFromDocument({ ...withEmpty, nodes: [{ ...withEmpty.nodes[0]!, preset: '' }] }),
  );
  expect(outcome.ok && outcome.history).toBe(history);
});

test('operations chosen directly are one validated step, undone like any other', async () => {
  const { applyOperations } = await import('./sandbox-history.js');
  const start = step(emptyHistory(SIG), ['Api']);
  const outcome = applyOperations(start, base, [
    { op: 'mark-removed', subject: 'node', id: 'package:api' },
    { op: 'annotate', id: 'note-1', target: 'package:api', kind: 'risk', text: 'Owned by billing' },
  ]);
  if (!outcome.ok) throw new Error(outcome.message);
  expect(outcome.history.edits).toHaveLength(2);
  expect(currentState(outcome.history, base).removed.nodes).toEqual(['package:api']);
  expect(currentState(undo(outcome.history), base).removed.nodes).toEqual([]);
  const refused = applyOperations(start, base, [
    { op: 'mark-removed', subject: 'node', id: 'package:gone' },
  ]);
  expect(refused.ok).toBe(false);
});

test('an export names its status and base, and round-trips byte for byte', async () => {
  const { exportSandbox, verifySandboxText } = await import('./sandbox-history.js');
  const history = saveCheckpoint(step(step(emptyHistory(SIG), ['Api']), ['Api', 'Cache']), 'two');
  const text = await exportSandbox(history, 'rev-000000000000000000000002');
  const parsed = JSON.parse(text) as Record<string, unknown>;
  expect(parsed).toMatchObject({
    status: 'proposal',
    baseRevisionId: 'rev-000000000000000000000002',
    checksum: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) as unknown,
  });
  await verifySandboxText(text);
  const imported = parseSandboxText(text, SIG, base);
  expect(await exportSandbox(imported, 'rev-000000000000000000000002')).toBe(text);
});

test('a changed export is refused; histories without a checksum still open', async () => {
  const { exportSandbox, verifySandboxText } = await import('./sandbox-history.js');
  const text = await exportSandbox(step(emptyHistory(SIG), ['Api']), null);
  const tampered = text.replace('"Api"', '"Apx"');
  await expect(verifySandboxText(tampered)).rejects.toThrow(/checksum mismatch/);
  await expect(
    verifySandboxText(serializeHistory(step(emptyHistory(SIG), ['Api']))),
  ).resolves.toBeUndefined();
});

test('an export never carries a home folder', async () => {
  const { exportSandbox } = await import('./sandbox-history.js');
  const history = step(emptyHistory(SIG), ['Api']);
  const withHome = {
    ...history,
    checkpoints: [{ name: '/Users/alex/notes', at: 1 }],
  };
  await expect(exportSandbox(withHome, null)).rejects.toThrow(/home folder or a credential/);
});

test('an export whose checksum was removed is refused', async () => {
  const { exportSandbox, verifySandboxText } = await import('./sandbox-history.js');
  const text = await exportSandbox(step(emptyHistory(SIG), ['Api']), 'rev-1');
  const stripped = JSON.parse(text) as Record<string, unknown>;
  delete stripped.checksum;
  await expect(verifySandboxText(JSON.stringify(stripped))).rejects.toThrow(/lost its checksum/);
});

test('simulation settings are saved with the history and read back defensively', () => {
  const history = {
    ...step(emptyHistory(SIG), ['Api']),
    simulation: {
      seed: 5,
      retry: {
        attempts: { value: 2, provenance: 'assumed' as const },
        failureRate: { value: 0.1, provenance: 'measured' as const },
      },
      components: {},
      provenance: { incomingRps: 'measured' as const },
    },
  };
  const parsed = parseSandboxText(serializeHistory(history), SIG, base);
  expect(parsed.simulation).toEqual(history.simulation);
});

test('the interview is saved with the history; one that no longer reads is dropped', async () => {
  const { answer, ask, newInterview } = await import('@archwise/interviewer');
  const interview = answer(
    ask(newInterview('coach', 'core'), 'obs-signals'),
    'obs-signals',
    'errors',
  );
  const history = { ...step(emptyHistory(SIG), ['Api']), interview };
  expect(parseSandboxText(serializeHistory(history), SIG, base).interview).toEqual(interview);
  const broken = { ...history, interview: { ...interview, mode: 'oracle' } };
  const parsed = parseSandboxText(JSON.stringify(broken), SIG, base);
  expect(parsed.interview).toBeUndefined();
  expect(parsed.edits).toHaveLength(history.edits.length);
});

test('an imported answer that looks like a credential is blanked, so exports still work', async () => {
  const { answer, ask, newInterview } = await import('@archwise/interviewer');
  const token = ['ghp', '_', 'b'.repeat(36)].join('');
  const interview = answer(
    ask(newInterview('coach', 'core'), 'obs-signals'),
    'obs-signals',
    `key ${token}`,
  );
  const history = { ...step(emptyHistory(SIG), ['Api']), interview };
  const parsed = parseSandboxText(serializeHistory(history), SIG, base);
  expect(parsed.interview!.answers['obs-signals']).toBe('');
});
