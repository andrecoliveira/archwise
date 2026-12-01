import {
  DIFFICULTIES,
  DIMENSIONS,
  DIMENSION_LABELS,
  QUESTIONS,
  type Difficulty,
  type Dimension,
  type InterviewFacts,
  type Question,
} from './packs.js';

/*
 * An interview session (Phase 9a, spec 2026-12-01 interviewer §4): one focused question at a
 * time, a hint ladder, the user's answers and self-ratings, and a review scored from visible
 * evidence. Deterministic: the same state and facts always give the same question and review.
 */

export const MODES = ['interviewer', 'coach', 'reviewer'] as const;
export type Mode = (typeof MODES)[number];

export const MAX_ANSWER_LENGTH = 2000;

export interface InterviewState {
  readonly format: 'archwise-interview';
  readonly version: 1;
  readonly mode: Mode;
  readonly difficulty: Difficulty;
  /** Question ids in the order they were asked. */
  readonly asked: readonly string[];
  readonly answers: Readonly<Record<string, string>>;
  /** Hints revealed per question, 0–3. */
  readonly hints: Readonly<Record<string, number>>;
  /** The user's own rating per dimension, 0–3. */
  readonly ratings: Readonly<Partial<Record<Dimension, number>>>;
}

export interface AskedQuestion {
  readonly question: Question;
  /** What in the user's work prompted the question; null for a general one. */
  readonly citation: string | null;
}

export interface DimensionReview {
  readonly dimension: Dimension;
  readonly label: string;
  /** The higher of `evidencePoints` and `rating`. */
  readonly score: number;
  /** Points from what the work and the answers show, 0–3. */
  readonly evidencePoints: number;
  readonly rating: number | null;
  readonly evidence: readonly string[];
  readonly hintsUsed: number;
}

export interface Review {
  readonly dimensions: readonly DimensionReview[];
  readonly strengths: readonly string[];
  readonly gaps: readonly string[];
  readonly nextObjective: string;
}

export function newInterview(mode: Mode, difficulty: Difficulty): InterviewState {
  return {
    format: 'archwise-interview',
    version: 1,
    mode,
    difficulty,
    asked: [],
    answers: {},
    hints: {},
    ratings: {},
  };
}

const rank = (difficulty: Difficulty): number => DIFFICULTIES.indexOf(difficulty);

/** The questions that apply now, with their citations: untriggered ones always, triggered ones when they fire. */
function candidates(
  state: InterviewState,
  facts: InterviewFacts,
  dimension: Dimension,
): AskedQuestion[] {
  const result: AskedQuestion[] = [];
  for (const question of QUESTIONS) {
    if (question.dimension !== dimension || state.asked.includes(question.id)) continue;
    if (rank(question.difficulty) > rank(state.difficulty)) continue;
    const citation = question.trigger ? question.trigger(facts) : null;
    if (question.trigger && citation === null) continue;
    result.push({ question, citation });
  }
  // A question tied to the user's own work comes first.
  return result.sort((a, b) => Number(b.citation !== null) - Number(a.citation !== null));
}

/**
 * The next question, or null when the mode has none left (and always null for the reviewer).
 * The interviewer walks the dimensions in order, one question each; the coach goes to the
 * dimension with the weakest evidence.
 */
export function nextQuestion(state: InterviewState, facts: InterviewFacts): AskedQuestion | null {
  if (state.mode === 'reviewer') return null;
  const askedDimensions = new Set(
    state.asked.map((id) => QUESTIONS.find((question) => question.id === id)?.dimension),
  );
  let order: Dimension[] = DIMENSIONS.filter((dimension) => !askedDimensions.has(dimension));
  if (state.mode === 'coach') {
    const scores = evidenceScores(facts, state);
    order = [...DIMENSIONS].sort(
      (a, b) =>
        scores[a].points - scores[b].points || DIMENSIONS.indexOf(a) - DIMENSIONS.indexOf(b),
    );
  }
  for (const dimension of order) {
    const [first] = candidates(state, facts, dimension);
    if (first) return first;
  }
  return null;
}

export function ask(state: InterviewState, id: string): InterviewState {
  if (state.asked.includes(id) || !QUESTIONS.some((question) => question.id === id)) return state;
  return { ...state, asked: [...state.asked, id] };
}

/** Reveals the next hint (question, then concept, then suggestion); never skips one. */
export function revealHint(state: InterviewState, id: string): InterviewState {
  const shown = state.hints[id] ?? 0;
  if (shown >= 3 || !state.asked.includes(id)) return state;
  return { ...state, hints: { ...state.hints, [id]: shown + 1 } };
}

export function answer(state: InterviewState, id: string, text: string): InterviewState {
  if (!state.asked.includes(id)) return state;
  return { ...state, answers: { ...state.answers, [id]: text.slice(0, MAX_ANSWER_LENGTH) } };
}

/** Questions with a non-empty answer; a skip is not an answer. */
export function answeredCount(state: InterviewState): number {
  return Object.values(state.answers).filter((text) => text.trim().length > 0).length;
}

/** A rating of null clears it. */
export function rate(
  state: InterviewState,
  dimension: Dimension,
  value: number | null,
): InterviewState {
  if (value === null) {
    const ratings = Object.fromEntries(
      Object.entries(state.ratings).filter(([key]) => key !== dimension),
    );
    return { ...state, ratings };
  }
  const clamped = Math.max(0, Math.min(3, Math.round(value)));
  return { ...state, ratings: { ...state.ratings, [dimension]: clamped } };
}

/** Points per dimension from what the user's work shows, with the reason for each point. */
export function evidenceScores(
  facts: InterviewFacts,
  state: InterviewState,
): Record<Dimension, { points: number; evidence: string[] }> {
  const scores = Object.fromEntries(
    DIMENSIONS.map((d) => [d, { points: 0, evidence: [] as string[] }]),
  ) as Record<Dimension, { points: number; evidence: string[] }>;
  const add = (dimension: Dimension, reason: string): void => {
    scores[dimension].points = Math.min(3, scores[dimension].points + 1);
    scores[dimension].evidence.push(reason);
  };
  const sim = facts.simulation;
  // Only what the user's own work shows: the proposal, its notes and the scenario model built on
  // it. Facts that hold for any project (a scan with relations, a model that merely ran) earn nothing.
  const designed = facts.proposal.components > 0;
  if (facts.proposal.notes > 0)
    add('requirements', 'decisions or questions are noted in the Sandbox');
  if (facts.proposal.components >= 2) add('decomposition', 'the proposal has separate components');
  if (designed && (facts.kinds.datastore ?? 0) > 0)
    add('data-model', 'the design names where its data lives');
  if (sim && sim.droppedRps === 0)
    add('scalability', 'the scenario model drops nothing at today’s traffic');
  if (sim && sim.droppedAtGrowth === 0)
    add('scalability', 'the scenario model drops nothing at 10× traffic');
  if (designed && sim && facts.singlePointsOfFailure.length === 0 && sim.availability >= 0.999)
    add(
      'reliability',
      'the proposal adds no single point of failure and models at least 99.9 % availability',
    );
  if (designed && sim && sim.availability >= 0.999 && sim.unknownInputs === 0)
    add('reliability', 'that availability rests on stated inputs, not defaults');
  if (sim && sim.unknownInputs === 0) add('trade-offs', 'no scenario input is left unknown');
  if (facts.proposal.notes > 0) add('trade-offs', 'trade-offs are written down');
  // Answering a topic's question is evidence of having thought about it.
  for (const dimension of DIMENSIONS) {
    const answeredHere = state.asked.some(
      (id) =>
        QUESTIONS.find((q) => q.id === id)?.dimension === dimension &&
        (state.answers[id] ?? '').trim().length > 0,
    );
    if (answeredHere) add(dimension, 'you answered a question on this topic');
  }
  const answered = answeredCount(state);
  if (answered >= 3) add('communication', `${answered} questions answered`);
  return scores;
}

/** The review: a score per dimension with its evidence, strengths, gaps and one next objective. */
export function review(state: InterviewState, facts: InterviewFacts): Review {
  const scores = evidenceScores(facts, state);
  const dimensions = DIMENSIONS.map((dimension): DimensionReview => {
    const rating = state.ratings[dimension] ?? null;
    const asked = state.asked.filter(
      (id) => QUESTIONS.find((q) => q.id === id)?.dimension === dimension,
    );
    return {
      dimension,
      label: DIMENSION_LABELS[dimension],
      // The higher of what the work shows and what the user claims, both shown side by side.
      score: Math.max(scores[dimension].points, rating ?? 0),
      evidencePoints: scores[dimension].points,
      rating,
      evidence: scores[dimension].evidence,
      hintsUsed: asked.reduce((sum, id) => sum + (state.hints[id] ?? 0), 0),
    };
  });
  // Strengths and gaps follow the evidence; a self-rating alone never makes a strength.
  const strengths = dimensions.filter((d) => d.evidencePoints >= 2).map((d) => d.label);
  const weakest = dimensions.filter((d) => d.evidencePoints <= 1);
  const gaps = weakest.map((d) => d.label);
  const target = weakest[0];
  const next = target
    ? QUESTIONS.find(
        (q) =>
          q.dimension === target.dimension &&
          rank(q.difficulty) <= rank(state.difficulty) &&
          !q.trigger &&
          !state.asked.includes(q.id),
      )
    : undefined;
  const harder = DIFFICULTIES[Math.min(DIFFICULTIES.length - 1, rank(state.difficulty) + 1)]!;
  return {
    dimensions,
    strengths,
    gaps,
    nextObjective: next
      ? `${target!.label}: ${next.prompt}`
      : `Practise again at the ${harder} difficulty.`,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Reads a saved session; anything malformed gives null (the Studio starts a new one). */
export function parseInterview(value: unknown): InterviewState | null {
  if (!isRecord(value) || value.format !== 'archwise-interview' || value.version !== 1) return null;
  if (!(MODES as readonly unknown[]).includes(value.mode)) return null;
  if (!(DIFFICULTIES as readonly unknown[]).includes(value.difficulty)) return null;
  const known = new Set(QUESTIONS.map((question) => question.id));
  const asked = Array.isArray(value.asked)
    ? value.asked.filter((id): id is string => typeof id === 'string' && known.has(id))
    : [];
  const answers: Record<string, string> = {};
  if (isRecord(value.answers)) {
    for (const [id, text] of Object.entries(value.answers)) {
      if (known.has(id) && typeof text === 'string') answers[id] = text.slice(0, MAX_ANSWER_LENGTH);
    }
  }
  const hints: Record<string, number> = {};
  if (isRecord(value.hints)) {
    for (const [id, count] of Object.entries(value.hints)) {
      if (
        known.has(id) &&
        typeof count === 'number' &&
        Number.isInteger(count) &&
        count >= 0 &&
        count <= 3
      )
        hints[id] = count;
    }
  }
  const ratings: Partial<Record<Dimension, number>> = {};
  if (isRecord(value.ratings)) {
    for (const [dimension, score] of Object.entries(value.ratings)) {
      if (
        (DIMENSIONS as readonly string[]).includes(dimension) &&
        typeof score === 'number' &&
        Number.isInteger(score) &&
        score >= 0 &&
        score <= 3
      ) {
        ratings[dimension as Dimension] = score;
      }
    }
  }
  return {
    format: 'archwise-interview',
    version: 1,
    mode: value.mode as Mode,
    difficulty: value.difficulty as Difficulty,
    asked: [...new Set(asked)],
    answers,
    hints,
    ratings,
  };
}
