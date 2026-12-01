/*
 * Question packs (Phase 9a, spec 2026-12-01 interviewer §4): one dimension of the rubric each,
 * three difficulties, a hint ladder (question → concept → concrete suggestion), and an optional
 * trigger that ties the question to something in the user's own work, which it then cites.
 */

export const DIMENSIONS = [
  'requirements',
  'decomposition',
  'data-model',
  'interfaces',
  'scalability',
  'reliability',
  'security',
  'observability',
  'cost',
  'trade-offs',
  'communication',
] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export const DIMENSION_LABELS: Readonly<Record<Dimension, string>> = {
  requirements: 'Requirements',
  decomposition: 'Decomposition',
  'data-model': 'Data model',
  interfaces: 'Interfaces',
  scalability: 'Scalability',
  reliability: 'Reliability',
  security: 'Security and privacy',
  observability: 'Observability',
  cost: 'Cost',
  'trade-offs': 'Trade-offs',
  communication: 'Communication',
};

export const DIFFICULTIES = ['intro', 'core', 'deep'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];

/**
 * What the interviewer knows about the user's work: counts and names only, never source. Built
 * by the Studio from the discovered graph, the Sandbox, its comparison and the simulator.
 */
export interface InterviewFacts {
  readonly discovered: {
    readonly components: number;
    readonly relations: number;
    readonly gaps: number;
  };
  readonly kinds: Readonly<Partial<Record<string, number>>>;
  readonly proposal: {
    readonly components: number;
    readonly notes: number;
    readonly removed: number;
  };
  /** Labels of components every path from the entries depends on (Sandbox comparison). */
  readonly singlePointsOfFailure: readonly string[];
  readonly cycles: number;
  readonly crossRepositoryRelations: number;
  /** The scenario model's results for the Sandbox, when it can run. */
  readonly simulation: {
    readonly availability: number;
    readonly droppedRps: number;
    readonly p95Ms: number | null;
    readonly unknownInputs: number;
    /** Requests dropped under the 10× growth template. */
    readonly droppedAtGrowth: number;
  } | null;
}

export interface Question {
  readonly id: string;
  readonly dimension: Dimension;
  readonly difficulty: Difficulty;
  readonly prompt: string;
  /** Question, then concept, then concrete suggestion. */
  readonly hints: readonly [string, string, string];
  /** When set, the question applies only when this returns a citation. */
  readonly trigger?: (facts: InterviewFacts) => string | null;
}

const list = (labels: readonly string[]): string => labels.slice(0, 3).join(', ');

export const QUESTIONS: readonly Question[] = [
  {
    id: 'req-critical-flow',
    dimension: 'requirements',
    difficulty: 'intro',
    prompt: 'What is the most critical user flow, and what failure would users notice first?',
    hints: [
      'Who are the users, and what do they do most often?',
      'Functional requirements say what happens; non-functional ones say how fast, how often, how reliably.',
      'Write one flow as steps, then put a latency and an availability target next to it.',
    ],
  },
  {
    id: 'req-scale-numbers',
    dimension: 'requirements',
    difficulty: 'core',
    prompt:
      'Estimate peak requests per second and data growth per day. Which number drives the design most?',
    hints: [
      'How many daily users, and how many actions each?',
      'Peak is often 2–10× the average; storage grows with writes, not reads.',
      'State the estimate in the Scenario model as incoming traffic and mark it estimated.',
    ],
  },
  {
    id: 'dec-boundaries',
    dimension: 'decomposition',
    difficulty: 'intro',
    prompt: 'Where would you draw the service boundaries, and why there?',
    hints: [
      'Which parts change together, and which parts scale differently?',
      'Boundaries follow ownership and data: a service owns its data and its reasons to change.',
      'Name each boundary and the one piece of data it owns; check that no two own the same.',
    ],
  },
  {
    id: 'dec-gaps',
    dimension: 'decomposition',
    difficulty: 'core',
    prompt:
      'Some inputs could not be analyzed. Which missing evidence would change your picture of the system most?',
    hints: [
      'Which kind of file was skipped, and what could it hide?',
      'Coverage gaps are unknowns, not absences: a missing analyzer is not a missing service.',
      'Open Scan notes, pick the gap nearest a critical flow, and decide how you would confirm it.',
    ],
    trigger: (facts) =>
      facts.discovered.gaps > 0 ? `${facts.discovered.gaps} inputs were not analyzed` : null,
  },
  {
    id: 'data-entities',
    dimension: 'data-model',
    difficulty: 'intro',
    prompt: 'What are the main entities, and which component owns each one?',
    hints: [
      'Which nouns come up in every user flow?',
      'One owner per entity keeps writes simple; everyone else reads through it or a copy.',
      'List three entities with their owner and the access pattern that matters most.',
    ],
  },
  {
    id: 'data-store-choice',
    dimension: 'data-model',
    difficulty: 'core',
    prompt: 'What does each datastore hold, and what consistency does each piece of data need?',
    hints: [
      'Which data must never be lost or read stale?',
      'Strong consistency costs latency and availability; much data tolerates being briefly stale.',
      'Classify the main entities as strongly or eventually consistent and note who writes each.',
    ],
    trigger: (facts) =>
      (facts.kinds.datastore ?? 0) > 0
        ? `${facts.kinds.datastore} datastores in the project or the proposal`
        : null,
  },
  {
    id: 'data-no-store',
    dimension: 'data-model',
    difficulty: 'intro',
    prompt:
      'Where does the system keep its state? Nothing discovered or proposed looks like a datastore.',
    hints: [
      'Is the state in memory, in a managed service, or not discovered?',
      'Stateless services scale easily; the state still lives somewhere and limits you there.',
      'Add the store you expect in the Sandbox and say what it holds.',
    ],
    trigger: (facts) =>
      facts.discovered.components > 0 && (facts.kinds.datastore ?? 0) === 0
        ? 'no datastore discovered or proposed'
        : null,
  },
  {
    id: 'if-contracts',
    dimension: 'interfaces',
    difficulty: 'core',
    prompt: 'Which interfaces between components are synchronous, and which could be asynchronous?',
    hints: [
      'Which callers need the answer before they can respond?',
      'Asynchronous hand-offs (queues, events) decouple failure and load at the cost of latency and ordering.',
      'Mark one connection ASYNC into a queue in the Sandbox and compare the scenario results.',
    ],
  },
  {
    id: 'if-cross-repo',
    dimension: 'interfaces',
    difficulty: 'deep',
    prompt: 'Relations cross repositories here. How are those contracts versioned and owned?',
    hints: [
      'Which team owns each side of the relation?',
      'A contract between repositories needs versioning, compatibility rules and an owner.',
      'Pick one cross-repository relation and write its compatibility rule.',
    ],
    trigger: (facts) =>
      facts.crossRepositoryRelations > 0
        ? `${facts.crossRepositoryRelations} relations cross repositories`
        : null,
  },
  {
    id: 'scale-stateful',
    dimension: 'scalability',
    difficulty: 'intro',
    prompt: 'Which parts of the design scale by adding copies, and which do not?',
    hints: [
      'Which components keep state between requests?',
      'Stateless components scale out; stateful ones need partitioning, replication or a cache.',
      'Mark each component stateless or stateful and name how the stateful ones grow.',
    ],
  },
  {
    id: 'scale-growth',
    dimension: 'scalability',
    difficulty: 'core',
    prompt: 'At ten times today’s traffic, which component gives out first, and what would you do?',
    hints: [
      'Which component runs closest to its capacity now?',
      'Scale out stateless parts; partition or cache in front of stateful ones.',
      'Apply the 10× growth template and fix the first component that drops requests.',
    ],
    trigger: (facts) =>
      facts.simulation && facts.simulation.droppedAtGrowth > 0
        ? `the 10× template drops ${Math.round(facts.simulation.droppedAtGrowth)} requests/s`
        : null,
  },
  {
    id: 'scale-now',
    dimension: 'scalability',
    difficulty: 'intro',
    prompt: 'The proposal already drops requests at today’s traffic. Where, and why?',
    hints: [
      'Which component has the highest utilization?',
      'A component past its capacity drops (or queues) the excess; adding replicas raises capacity.',
      'Raise the capacity or replicas of the saturated component and watch the drops.',
    ],
    trigger: (facts) =>
      facts.simulation && facts.simulation.droppedRps > 0
        ? `${Math.round(facts.simulation.droppedRps)} requests/s dropped`
        : null,
  },
  {
    id: 'rel-failure-modes',
    dimension: 'reliability',
    difficulty: 'intro',
    prompt: 'Pick one dependency of the critical flow. What do users see when it fails?',
    hints: [
      'Does the flow stop, slow down, or degrade?',
      'Timeouts, retries with backoff, fallbacks and circuit breakers bound the damage.',
      'Set that component failed in the Sandbox and read what the scenario model reports.',
    ],
  },
  {
    id: 'rel-spof',
    dimension: 'reliability',
    difficulty: 'core',
    prompt:
      'What happens to users when each single point of failure goes down, and how would you remove it?',
    hints: [
      'Which paths go through it, and is there any way around?',
      'Redundancy (replicas, failover, a second path) removes a single point of failure.',
      'Add a second path or replicas in the Sandbox and check the comparison no longer lists it.',
    ],
    trigger: (facts) =>
      facts.singlePointsOfFailure.length > 0
        ? `single point of failure ${list(facts.singlePointsOfFailure)}`
        : null,
  },
  {
    id: 'rel-availability',
    dimension: 'reliability',
    difficulty: 'deep',
    prompt: 'What availability target do you need, and does the modeled availability meet it?',
    hints: [
      'How many minutes of downtime a month can users accept?',
      'Serial dependencies multiply: five components at 99.9 % give about 99.5 %.',
      'Set measured or estimated availabilities in the Scenario model and compare with the target.',
    ],
    trigger: (facts) =>
      facts.simulation && facts.simulation.availability < 0.999
        ? `modeled availability ${(facts.simulation.availability * 100).toFixed(2)} %`
        : null,
  },
  {
    id: 'rel-cycles',
    dimension: 'reliability',
    difficulty: 'deep',
    prompt: 'Your proposal has a dependency cycle. What happens during a cold start or a cascade?',
    hints: [
      'Which component must be up first?',
      'Cycles make start-up order and failure propagation hard to reason about.',
      'Break the cycle with an asynchronous hand-off or by moving shared logic.',
    ],
    trigger: (facts) => (facts.cycles > 0 ? `${facts.cycles} cycles in the proposal` : null),
  },
  {
    id: 'sec-boundaries',
    dimension: 'security',
    difficulty: 'core',
    prompt: 'Where are the trust boundaries, and how is each crossing authenticated?',
    hints: [
      'Which components face the internet, and which hold sensitive data?',
      'Authenticate at the edge, authorize near the data, and encrypt crossings.',
      'Mark the internet-facing component and note the check each crossing needs.',
    ],
  },
  {
    id: 'obs-signals',
    dimension: 'observability',
    difficulty: 'core',
    prompt: 'Which three signals would tell you the critical flow is healthy?',
    hints: [
      'How would you know users are affected before they tell you?',
      'Latency, errors, traffic and saturation per service cover most failures.',
      'Name one alert per signal with a threshold taken from your targets.',
    ],
  },
  {
    id: 'cost-drivers',
    dimension: 'cost',
    difficulty: 'core',
    prompt: 'Which components drive cost, and what would you trade to halve it?',
    hints: [
      'Which components run the most replicas or the most expensive units?',
      'Cost follows capacity: over-provisioning buys headroom, not speed.',
      'Set unit costs in the Scenario model and compare two designs by relative cost.',
    ],
  },
  {
    id: 'tradeoff-justify',
    dimension: 'trade-offs',
    difficulty: 'intro',
    prompt:
      'Before adding a cache, a queue or a load balancer, which measurable requirement justifies it?',
    hints: [
      'Which target does it improve: latency, throughput, availability?',
      'Every component adds operations and failure modes; it must pay for itself.',
      'State the target, add the component, and show the scenario result that meets it.',
    ],
  },
  {
    id: 'tradeoff-unknowns',
    dimension: 'trade-offs',
    difficulty: 'deep',
    prompt: 'Your scenario rests on unknown inputs. Which unknown would most change your decision?',
    hints: [
      'Which inputs are still on their defaults?',
      'Sensitivity shows which inputs move the results most; measure those first.',
      'Mark the most sensitive input measured or estimated and rerun the scenario.',
    ],
    trigger: (facts) =>
      facts.simulation && facts.simulation.unknownInputs > 0
        ? `${facts.simulation.unknownInputs} unknown inputs`
        : null,
  },
  {
    id: 'comm-summary',
    dimension: 'communication',
    difficulty: 'intro',
    prompt:
      'Summarize your design in three sentences: what it does, how it scales, and its biggest risk.',
    hints: [
      'What is the one thing an interviewer must remember?',
      'Lead with the requirement, then the structure, then the trade-off you accepted.',
      'Write the three sentences as a decision note in the Sandbox.',
    ],
  },
];
