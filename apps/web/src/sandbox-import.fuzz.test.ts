import { expect, test } from 'vitest';
import { answer, ask, newInterview } from '@archwise/interviewer';
import { fuzzRuns, fuzzSeeds, mutate, mutateJson, seeded } from '@archwise/fuzz';
import {
  baseOf,
  emptyHistory,
  exportSandbox,
  parseSandboxText,
  record,
  serializeHistory,
  stateFromDocument,
  verifySandboxText,
} from './sandbox-history.js';
import { defaultSimulationDraft, type SandboxDocument } from './sandbox-persistence.js';
import { discoveredNode, graphOf } from './graph-fixtures.js';

/*
 * Fuzzing (Phase 10a): a Sandbox file, however mangled, is either imported or refused with a
 * plain message (an `Error`). Never a TypeError, a RangeError or a hang.
 */

const graph = graphOf([discoveredNode('package:api', { label: '@shop/api' })]);
const base = baseOf(graph);
const SIG = 'sig';

const doc = (labels: string[]): SandboxDocument => ({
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
  connections:
    labels.length > 1 ? [{ source: 'sandbox-1', target: 'sandbox-2', intent: 'REQ' }] : [],
  draft: { ...defaultSimulationDraft(), capacities: { 'sandbox-1': 300 } },
});

function seedHistory() {
  let history = emptyHistory(SIG);
  for (const labels of [['Api'], ['Api', 'Cache'], ['Api gateway', 'Cache']]) {
    const outcome = record(history, base, stateFromDocument(doc(labels)));
    if (!outcome.ok) throw new Error(outcome.message);
    history = outcome.history;
  }
  return {
    ...history,
    interview: answer(ask(newInterview('coach', 'core'), 'obs-signals'), 'obs-signals', 'errors'),
  };
}

/** A refusal is a plain Error with a message; anything else is a crash. */
function refusedCleanly(error: unknown): boolean {
  return error instanceof Error && error.constructor === Error && error.message.length > 0;
}

test('mangled histories import or are refused with a message', () => {
  const text = serializeHistory(seedHistory());
  const parsed: unknown = JSON.parse(text);
  for (const seed of fuzzSeeds()) {
    const random = seeded(seed);
    for (const candidate of [mutate(random, text), JSON.stringify(mutateJson(random, parsed))]) {
      try {
        parseSandboxText(candidate, SIG, base);
      } catch (error) {
        expect(
          refusedCleanly(error),
          `parseSandboxText on fuzz seed ${seed}: ${String(error)}`,
        ).toBe(true);
      }
    }
  }
}, 120_000);

test('mangled exports verify or are refused with a message', async () => {
  const text = await exportSandbox(seedHistory(), 'rev-1');
  const parsed: unknown = JSON.parse(text);
  for (const seed of fuzzSeeds(Math.min(fuzzRuns(), 300))) {
    const random = seeded(seed);
    for (const candidate of [mutate(random, text), JSON.stringify(mutateJson(random, parsed))]) {
      try {
        await verifySandboxText(candidate);
      } catch (error) {
        expect(
          refusedCleanly(error),
          `verifySandboxText on fuzz seed ${seed}: ${String(error)}`,
        ).toBe(true);
      }
    }
  }
}, 120_000);

test('saved settings, interviews and model proposals read defensively', async () => {
  const { readSettings, DEFAULT_SETTINGS } = await import('./scenario-adapter.js');
  const { parseInterview } = await import('@archwise/interviewer');
  const { parseProposals, buildContext } = await import('@archwise/ai');
  const { jsonValue } = await import('@archwise/fuzz');
  const interview = answer(
    ask(newInterview('coach', 'core'), 'obs-signals'),
    'obs-signals',
    'errors',
  );
  for (const seed of fuzzSeeds()) {
    const random = seeded(seed);
    const where = `on fuzz seed ${seed}`;
    expect(
      () => readSettings(mutateJson(random, DEFAULT_SETTINGS)),
      `readSettings ${where}`,
    ).not.toThrow();
    expect(() => readSettings(jsonValue(random, 4)), `readSettings ${where}`).not.toThrow();
    expect(
      () => parseInterview(mutateJson(random, interview)),
      `parseInterview ${where}`,
    ).not.toThrow();
    const reply = mutate(
      random,
      '```archwise-proposals\n[{"op":"annotate","id":"note-1","kind":"risk","text":"x","target":null}]\n```',
    );
    expect(() => parseProposals(reply), `parseProposals ${where}`).not.toThrow();
    expect(
      () =>
        buildContext(
          {
            sandbox: {
              components: [{ label: mutate(random, 'Cache'), kind: 'cache' }],
              connections: [],
              notes: [],
            },
          },
          ['sandbox'],
        ),
      `buildContext ${where}`,
    ).not.toThrow();
  }
}, 120_000);
