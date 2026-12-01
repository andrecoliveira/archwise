import { expect, test } from 'vitest';
import {
  DIMENSIONS,
  QUESTIONS,
  ask,
  newInterview,
  nextQuestion,
  type InterviewFacts,
} from '../src/index.js';

/*
 * Synthetic evaluation (Phase 9c, spec §6): on three made-up projects, the interviewer asks what
 * the project calls for (relevance), says why (citation), and never asks a triggered question
 * whose trigger does not hold.
 */

const base: InterviewFacts = {
  discovered: { components: 4, relations: 3, gaps: 0 },
  kinds: { service: 3, datastore: 1 },
  proposal: { components: 2, notes: 0, removed: 0 },
  singlePointsOfFailure: [],
  cycles: 0,
  crossRepositoryRelations: 0,
  simulation: {
    availability: 0.9999,
    droppedRps: 0,
    p95Ms: 50,
    unknownInputs: 0,
    droppedAtGrowth: 0,
  },
};

const fixtures: { name: string; facts: InterviewFacts; expect: Record<string, RegExp> }[] = [
  {
    name: 'a fragile proposal',
    facts: { ...base, singlePointsOfFailure: ['Payments'], cycles: 2 },
    expect: { reliability: /single point of failure Payments/ },
  },
  {
    name: 'a saturated proposal',
    facts: { ...base, simulation: { ...base.simulation!, droppedRps: 40, droppedAtGrowth: 900 } },
    expect: { scalability: /requests\/s/ },
  },
  {
    name: 'a split workspace with gaps',
    facts: {
      ...base,
      discovered: { components: 9, relations: 8, gaps: 3 },
      crossRepositoryRelations: 4,
    },
    expect: {
      decomposition: /3 inputs were not analyzed/,
      interfaces: /4 relations cross repositories/,
    },
  },
];

for (const fixture of fixtures) {
  test(`relevance and citation: ${fixture.name}`, () => {
    let state = newInterview('interviewer', 'deep');
    const cited: Record<string, string> = {};
    for (let turn = 0; turn < DIMENSIONS.length; turn += 1) {
      const next = nextQuestion(state, fixture.facts);
      if (!next) break;
      // Never a triggered question whose trigger does not hold, and always a citation when it does.
      expect(next.question.trigger === undefined).toBe(next.citation === null);
      if (next.citation) cited[next.question.dimension] = next.citation;
      state = ask(state, next.question.id);
    }
    for (const [dimension, pattern] of Object.entries(fixture.expect)) {
      expect(cited[dimension]).toMatch(pattern);
    }
  });
}

test('every hint ladder goes from a question to a concrete suggestion', () => {
  for (const question of QUESTIONS) {
    expect(question.hints[0]).toMatch(/\?$/);
    expect(question.hints[2]).not.toMatch(/\?$/);
  }
});
