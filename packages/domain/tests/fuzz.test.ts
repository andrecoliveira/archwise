import { expect, test } from 'vitest';
import { fuzzSeeds, jsonValue, seeded, type Random } from '@archwise/fuzz';
import {
  ANNOTATION_KINDS,
  EMPTY_SANDBOX_STATE,
  LINK_INTENTS,
  SANDBOX_LIMITS,
  SANDBOX_NODE_KINDS,
  applyOperation,
  diffStates,
  isSandboxOperation,
  replay,
  type SandboxOperation,
  type SandboxState,
} from '../src/index.js';

/*
 * Fuzzing (Phase 10a): the operation log never throws. (Revision validation takes schema-parsed
 * input only; untrusted JSON is fuzzed at the schema entry points in @archwise/schemas.) Random
 * operations either apply or are refused; replay matches the stepwise state; limits hold; the
 * diff of two states replays from one to the other.
 */

const base = {
  nodes: [
    { id: 'a', label: 'orders' },
    { id: 'b', label: 'billing' },
  ],
  edges: [{ id: 'e1', source: 'a', target: 'b' }],
};

const id = (random: Random) => `sandbox-${1 + random.int(12)}`;
const anyId = (random: Random) =>
  random.pick([id(random), 'a', 'b', 'e1', 'note-1', 'missing', '']);

/** A plausible operation, sometimes subtly invalid. */
function operation(random: Random): unknown {
  switch (random.int(14)) {
    case 0:
      return {
        op: 'add-node',
        id: id(random),
        label: random.pick(['Api', '', 'x'.repeat(100), 'Cache']),
        kind: random.pick(SANDBOX_NODE_KINDS),
        x: random.int(2000) - 1000,
        y: random.pick([0, 1e9, -5]),
      };
    case 1:
      return {
        op: 'update-node',
        id: id(random),
        label: random.pick(['Renamed', undefined]),
        x: random.int(500),
      };
    case 2:
      return { op: 'remove-node', id: id(random) };
    case 3:
      return {
        op: 'add-link',
        source: id(random),
        target: id(random),
        intent: random.pick(LINK_INTENTS),
      };
    case 4:
      return {
        op: 'update-link',
        source: id(random),
        target: id(random),
        intent: random.pick(LINK_INTENTS),
      };
    case 5:
      return { op: 'remove-link', source: id(random), target: id(random) };
    case 6:
      return { op: 'set-input-rps', value: random.pick([0, 100, -1, 2e6, 1.5, Number.NaN]) };
    case 7:
      return { op: 'set-entry', id: id(random) };
    case 8:
      return {
        op: 'set-assumption',
        key: random.pick(['capacity', 'replicas', 'latency', 'hitRate', 'bogus']),
        id: id(random),
        value: random.pick([null, 1, 0, 17, 0.5, 2, 1e9]),
      };
    case 9:
      return { op: 'set-failed', id: id(random), value: random.chance(0.5) };
    case 10:
      return {
        op: random.pick(['mark-removed', 'restore']),
        subject: random.pick(['node', 'edge']),
        id: anyId(random),
      };
    case 11:
      return { op: 'relabel', id: anyId(random), label: random.pick([null, 'New name', '']) };
    case 12:
      return {
        op: 'annotate',
        id: `note-${1 + random.int(6)}`,
        kind: random.pick(ANNOTATION_KINDS),
        text: random.pick(['why', '', 'x'.repeat(1200)]),
        target: random.pick([null, anyId(random)]),
      };
    default:
      return random.chance(0.5)
        ? { op: 'remove-annotation', id: `note-${1 + random.int(6)}` }
        : jsonValue(random, 3);
  }
}

function withinLimits(state: SandboxState): boolean {
  return (
    state.nodes.length <= SANDBOX_LIMITS.nodes &&
    state.links.length <= SANDBOX_LIMITS.links &&
    state.annotations.length <= SANDBOX_LIMITS.annotations &&
    state.annotations.every((note) => note.text.length <= SANDBOX_LIMITS.annotationText)
  );
}

test('random operation sequences apply or are refused, and replay agrees', () => {
  for (const caseSeed of fuzzSeeds()) {
    const random = seeded(caseSeed);
    let state = EMPTY_SANDBOX_STATE;
    const applied: SandboxOperation[] = [];
    const snapshots: SandboxState[] = [state];
    for (let step = 0; step < 60; step += 1) {
      const candidate = operation(random);
      let result;
      try {
        expect(typeof isSandboxOperation(candidate)).toBe('boolean');
        result = applyOperation(state, candidate as SandboxOperation, base);
      } catch (error) {
        throw new Error(
          `applyOperation threw on fuzz seed ${caseSeed}, step ${step}: ${String(error)}`,
          { cause: error },
        );
      }
      if (result.ok) {
        state = result.state;
        applied.push(candidate as SandboxOperation);
        snapshots.push(state);
        expect(withinLimits(state), `limits on seed ${caseSeed}`).toBe(true);
      }
    }
    const replayed = replay(base, applied);
    expect(replayed.ok, `replay on seed ${caseSeed}`).toBe(true);
    expect(replayed.ok && replayed.state).toEqual(state);
    // The diff between any two states replays from the first to the second.
    const from = random.pick(snapshots);
    const to = random.pick(snapshots);
    let probe = from;
    for (const op of diffStates(from, to)) {
      const step = applyOperation(probe, op, base);
      expect(step.ok, `diff step on seed ${caseSeed}: ${JSON.stringify(op)}`).toBe(true);
      if (step.ok) probe = step.state;
    }
    expect(probe, `diff result on seed ${caseSeed}`).toEqual(to);
  }
}, 120_000);
