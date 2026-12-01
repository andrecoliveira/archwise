import { expect, test } from 'vitest';
import { fuzzSeeds, jsonValue, mutate, mutateJson, seeded } from '@archwise/fuzz';
import { importGraphJson, parseGraphEnvelope, parseWorkspaceFile } from '../src/index.js';
import { validEnvelope } from './fixtures.js';
import { GOLDEN_REVISION_JSON } from './golden.js';

/*
 * Fuzzing (Phase 10a): the untrusted entry points (graph JSON, the graph envelope and the
 * workspace file) return a result for any input; they never throw.
 */

const WORKSPACE = JSON.stringify({
  format: 'archwise-workspace',
  version: 1,
  repositories: [{ path: '../api', label: 'API' }, { path: '../web' }],
});

const settles = (name: string, seed: number, run: () => { ok: boolean }) => {
  let result: { ok: boolean };
  try {
    result = run();
  } catch (error) {
    throw new Error(`${name} threw on fuzz seed ${seed}: ${String(error)}`, { cause: error });
  }
  expect(typeof result.ok, `${name} on seed ${seed}`).toBe('boolean');
};

test('graph JSON, envelopes and workspace files settle on any input', () => {
  for (const seed of fuzzSeeds()) {
    const random = seeded(seed);
    settles('importGraphJson (text)', seed, () =>
      importGraphJson(mutate(random, GOLDEN_REVISION_JSON)),
    );
    settles('importGraphJson (structure)', seed, () =>
      importGraphJson(JSON.stringify(mutateJson(random, JSON.parse(GOLDEN_REVISION_JSON)))),
    );
    settles('parseGraphEnvelope', seed, () =>
      parseGraphEnvelope(mutateJson(random, validEnvelope())),
    );
    settles('parseGraphEnvelope (random)', seed, () => parseGraphEnvelope(jsonValue(random, 5)));
    settles('parseWorkspaceFile', seed, () => parseWorkspaceFile(mutate(random, WORKSPACE)));
    settles('parseWorkspaceFile (structure)', seed, () =>
      parseWorkspaceFile(JSON.stringify(mutateJson(random, JSON.parse(WORKSPACE)))),
    );
  }
}, 120_000);
