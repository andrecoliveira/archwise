import { describe, expect, test } from 'vitest';
import {
  DIMENSIONS,
  QUESTIONS,
  answer,
  answeredCount,
  ask,
  evidenceScores,
  newInterview,
  nextQuestion,
  parseInterview,
  rate,
  revealHint,
  review,
  type InterviewFacts,
  type InterviewState,
} from '../src/index.js';

const empty: InterviewFacts = {
  discovered: { components: 0, relations: 0, gaps: 0 },
  kinds: {},
  proposal: { components: 0, notes: 0, removed: 0 },
  singlePointsOfFailure: [],
  cycles: 0,
  crossRepositoryRelations: 0,
  simulation: null,
};

const busy: InterviewFacts = {
  discovered: { components: 6, relations: 7, gaps: 2 },
  kinds: { service: 4, datastore: 2 },
  proposal: { components: 2, notes: 0, removed: 0 },
  singlePointsOfFailure: ['Orders API'],
  cycles: 1,
  crossRepositoryRelations: 3,
  simulation: {
    availability: 0.995,
    droppedRps: 20,
    p95Ms: 180,
    unknownInputs: 4,
    droppedAtGrowth: 900,
  },
};

/** Runs a whole interview: ask every question the mode offers, answering each. */
function run(state: InterviewState, facts: InterviewFacts): InterviewState {
  for (let turn = 0; turn < 50; turn += 1) {
    const next = nextQuestion(state, facts);
    if (!next) return state;
    state = answer(ask(state, next.question.id), next.question.id, `answer ${turn}`);
  }
  throw new Error('the interview never ended');
}

describe('question packs', () => {
  test('every question has a unique id, a known dimension and three hints', () => {
    expect(new Set(QUESTIONS.map((q) => q.id)).size).toBe(QUESTIONS.length);
    for (const question of QUESTIONS) {
      expect(DIMENSIONS).toContain(question.dimension);
      expect(question.hints).toHaveLength(3);
      expect(question.hints.every((hint) => hint.length > 0)).toBe(true);
    }
  });

  test('every dimension has an untriggered question at the core difficulty, so no interview is empty', () => {
    for (const dimension of DIMENSIONS) {
      expect(
        QUESTIONS.some((q) => q.dimension === dimension && !q.trigger && q.difficulty !== 'deep'),
      ).toBe(true);
    }
  });
});

describe('the interviewer', () => {
  test('asks one question per dimension, in order, then stops', () => {
    const state = run(newInterview('interviewer', 'core'), empty);
    const dimensions = state.asked.map((id) => QUESTIONS.find((q) => q.id === id)!.dimension);
    expect(dimensions).toEqual([...DIMENSIONS]);
    expect(nextQuestion(state, empty)).toBeNull();
  });

  test('prefers a question tied to the user’s work, and cites what prompted it', () => {
    const state = newInterview('interviewer', 'deep');
    const first = nextQuestion(ask(state, 'req-critical-flow'), busy)!;
    expect(first.question.id).toBe('dec-gaps');
    expect(first.citation).toBe('2 inputs were not analyzed');
    const reliability = nextQuestion(
      {
        ...state,
        asked: QUESTIONS.filter((q) => DIMENSIONS.indexOf(q.dimension) < 5).map((q) => q.id),
      },
      busy,
    )!;
    expect(reliability.question.dimension).toBe('reliability');
    expect(reliability.citation).toMatch(/single point of failure Orders API|cycles|availability/);
  });

  test('never asks above the chosen difficulty', () => {
    const state = run(newInterview('interviewer', 'intro'), busy);
    for (const id of state.asked)
      expect(QUESTIONS.find((q) => q.id === id)!.difficulty).toBe('intro');
  });

  test('every triggered question it asks carries a citation', () => {
    for (const facts of [empty, busy]) {
      let state = newInterview('interviewer', 'deep');
      for (let turn = 0; turn < 20; turn += 1) {
        const next = nextQuestion(state, facts);
        if (!next) break;
        if (next.question.trigger) expect(next.citation).not.toBeNull();
        else expect(next.citation).toBeNull();
        state = ask(state, next.question.id);
      }
    }
  });
});

describe('the coach and the reviewer', () => {
  test('the coach goes to the weakest dimension first', () => {
    const first = nextQuestion(newInterview('coach', 'core'), busy)!;
    const scores = evidenceScores(busy, newInterview('coach', 'core'));
    const weakest = Math.min(...DIMENSIONS.map((d) => scores[d].points));
    expect(scores[first.question.dimension].points).toBe(weakest);
  });

  test('the reviewer asks nothing', () => {
    expect(nextQuestion(newInterview('reviewer', 'deep'), busy)).toBeNull();
  });
});

describe('hints, answers and ratings', () => {
  test('hints come one at a time, never skip, and stop at three', () => {
    let state = ask(newInterview('coach', 'core'), 'obs-signals');
    const seen: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      state = revealHint(state, 'obs-signals');
      seen.push(state.hints['obs-signals']!);
    }
    expect(seen).toEqual([1, 2, 3, 3, 3]);
    expect(revealHint(state, 'cost-drivers')).toBe(state);
  });

  test('answers are kept only for asked questions and are capped', () => {
    const state = ask(newInterview('interviewer', 'core'), 'obs-signals');
    expect(answer(state, 'cost-drivers', 'x')).toBe(state);
    expect(answer(state, 'obs-signals', 'y'.repeat(5000)).answers['obs-signals']).toHaveLength(
      2000,
    );
  });

  test('ratings are clamped to 0–3', () => {
    const state = newInterview('reviewer', 'core');
    expect(rate(state, 'cost', 9).ratings.cost).toBe(3);
    expect(rate(state, 'cost', -2).ratings.cost).toBe(0);
  });
});

describe('the review', () => {
  test('scores each dimension from evidence, shows the evidence, and is deterministic', () => {
    const facts: InterviewFacts = {
      ...busy,
      singlePointsOfFailure: [],
      cycles: 0,
      simulation: {
        availability: 0.9995,
        droppedRps: 0,
        p95Ms: 90,
        unknownInputs: 0,
        droppedAtGrowth: 0,
      },
    };
    const state = run(newInterview('interviewer', 'core'), facts);
    const first = review(state, facts);
    expect(review(state, facts)).toEqual(first);
    const reliability = first.dimensions.find((d) => d.dimension === 'reliability')!;
    expect(reliability.score).toBe(3);
    expect(reliability.evidence[0]).toMatch(/adds no single point of failure/);
    expect(first.dimensions.find((d) => d.dimension === 'scalability')!.score).toBe(3);
    expect(first.strengths).toContain('Reliability');
    expect(
      first.dimensions.find((d) => d.dimension === 'communication')!.evidence.join(' '),
    ).toMatch(/questions answered/);
  });

  test('the self-rating shows beside the evidence; gaps lead to one next objective', () => {
    const state = rate(newInterview('reviewer', 'core'), 'security', 2);
    const result = review(state, empty);
    const security = result.dimensions.find((d) => d.dimension === 'security')!;
    expect(security).toMatchObject({ score: 2, rating: 2, evidence: [] });
    expect(result.gaps).toContain('Requirements');
    expect(result.nextObjective).toMatch(/^Requirements: /);
  });

  test('counts the hints used per dimension', () => {
    let state = ask(newInterview('coach', 'core'), 'obs-signals');
    state = revealHint(revealHint(state, 'obs-signals'), 'obs-signals');
    expect(
      review(state, empty).dimensions.find((d) => d.dimension === 'observability')!.hintsUsed,
    ).toBe(2);
  });
});

describe('saved sessions', () => {
  test('round-trip, and drop anything unknown or out of range', () => {
    let state = ask(newInterview('coach', 'deep'), 'obs-signals');
    state = rate(
      answer(revealHint(state, 'obs-signals'), 'obs-signals', 'latency, errors'),
      'cost',
      1,
    );
    expect(parseInterview(JSON.parse(JSON.stringify(state)))).toEqual(state);
    expect(
      parseInterview({
        ...state,
        asked: ['obs-signals', 'obs-signals', 'made-up', 7],
        answers: { 'made-up': 'x', 'obs-signals': 4 },
        hints: { 'obs-signals': 9 },
        ratings: { cost: 1.5, nope: 2 },
      }),
    ).toEqual({ ...state, asked: ['obs-signals'], answers: {}, hints: {}, ratings: {} });
    expect(parseInterview({ ...state, mode: 'oracle' })).toBeNull();
    expect(parseInterview({ ...state, version: 2 })).toBeNull();
    expect(parseInterview(null)).toBeNull();
  });
});

describe('review honesty', () => {
  test('facts that hold for any project earn nothing', () => {
    const scan: InterviewFacts = {
      ...empty,
      discovered: { components: 9, relations: 12, gaps: 0 },
      kinds: { datastore: 1 },
    };
    const result = review(newInterview('reviewer', 'core'), scan);
    expect(result.dimensions.every((d) => d.evidencePoints === 0)).toBe(true);
    expect(result.strengths).toEqual([]);
  });

  test('a self-rating alone never makes a strength, and can be cleared', () => {
    let state = rate(newInterview('reviewer', 'core'), 'cost', 3);
    expect(review(state, empty).strengths).toEqual([]);
    expect(review(state, empty).dimensions.find((d) => d.dimension === 'cost')).toMatchObject({
      score: 3,
      evidencePoints: 0,
    });
    state = rate(state, 'cost', null);
    expect(state.ratings.cost).toBeUndefined();
  });

  test('a skip is not an answer, and the next practice is never a question already asked', () => {
    const state = answer(
      ask(newInterview('interviewer', 'intro'), 'req-critical-flow'),
      'req-critical-flow',
      '  ',
    );
    expect(answeredCount(state)).toBe(0);
    expect(review(state, empty).nextObjective).not.toMatch(/critical user flow/);
  });
});
