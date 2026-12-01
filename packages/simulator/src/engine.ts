import {
  DEFAULTS,
  validateScenario,
  type Input,
  type Provenance,
  type Scenario,
  type ScenarioComponent,
  type ScenarioIssue,
} from './scenario.js';

/*
 * The deterministic simulator (Phase 8, spec 2026-12-01 §4). Analytic load, saturation,
 * availability, retries, queues and cost; latency percentiles from seeded log-normal sampling of
 * the critical path. Same scenario, same model version, same seed: identical envelope.
 * These are estimates for reasoning about trade-offs, never production measurements.
 */

export const MODEL_VERSION = 'archwise-sim-2' as const;
export const LATENCY_SAMPLES = 2000;

export class SimulationError extends Error {
  readonly issues: readonly ScenarioIssue[];
  constructor(issues: readonly ScenarioIssue[]) {
    super(issues.map((issue) => `${issue.path || 'scenario'} ${issue.problem}`).join('; '));
    this.name = 'SimulationError';
    this.issues = issues;
  }
}

export interface NodeResult {
  readonly id: string;
  readonly label: string;
  readonly arrivalsRps: number;
  readonly servedRps: number;
  readonly droppedRps: number;
  readonly utilization: number;
  /** null when the component cannot answer (failed, or no capacity under load). */
  readonly latencyMs: number | null;
  readonly availability: number;
}

export interface QueueResult {
  readonly id: string;
  readonly backlogPerMinute: number;
  /** Seconds to drain a one-minute burst at the spare drain rate; null when there is no spare. */
  readonly drainSeconds: number | null;
}

export interface SensitivityDriver {
  readonly input: string;
  readonly metric: 'served' | 'latency' | 'availability';
  /** Relative change of the metric, in percent, for a +10 % change of the input. */
  readonly changePercent: number;
}

export interface SimulationEnvelope {
  readonly model: typeof MODEL_VERSION;
  readonly seed: number;
  /** FNV-1a (32-bit) of the normalized scenario: a quick equality check, not a proof. */
  readonly inputDigest: string;
  readonly results: {
    readonly incomingRps: number;
    readonly servedRps: number;
    readonly droppedRps: number;
    readonly exitRps: number;
    readonly latencyMs: { readonly p50: number; readonly p95: number; readonly p99: number } | null;
    readonly criticalPath: readonly string[];
    readonly availability: number;
    readonly retryAmplification: number;
    readonly queues: readonly QueueResult[];
    readonly cost: number;
    readonly nodes: readonly NodeResult[];
  };
  /** The weakest provenance among the inputs each result depends on. */
  readonly basis: {
    readonly throughput: Provenance;
    readonly latency: Provenance;
    readonly availability: Provenance;
    readonly queues: Provenance;
    readonly cost: Provenance;
  };
  readonly formulas: readonly string[];
  readonly assumptions: readonly string[];
  /** Inputs left `unknown`: the model used a default for each. */
  readonly missingInputs: readonly string[];
  readonly warnings: readonly string[];
  readonly sensitivity: readonly SensitivityDriver[];
}

export const FORMULAS: readonly string[] = [
  'served = min(arrivals × retry amplification, capacity per replica × replicas); dropped = the rest',
  'client retry amplification A = Σ_{k=0}^{attempts−1} f^k, f = max(failure rate, dropped ÷ (incoming × A)), solved as a fixed point',
  'node latency = base × (1 + 2 × utilization²)',
  'critical path = the slowest chain of sync connections from the entry; after a cache only its miss share continues',
  'latency percentiles = 2,000 seeded samples; each draws every sync-reached component (log-normal, median = node latency, σ = spread) and takes its slowest sync chain',
  'availability = Π over every component the entry reaches by sync connections of 1 − (1 − a)^replicas',
  'queue backlog per minute = 60 × max(0, arrivals − drain rate)',
  'cost = Σ replicas × unit cost (a relative unit)',
];

export const ASSUMPTIONS: readonly string[] = [
  'Only proposed Sandbox components are simulated; discovered packages are not traffic.',
  'Load splits equally across a component’s outgoing connections; caches forward only misses.',
  'Async connections hand load to a queue and end the latency path.',
  'Component failures are independent; regions fail only when a scenario says so.',
  'Values marked unknown use documented defaults and are listed as missing inputs.',
  'Results are estimates for comparing designs, not measurements or guarantees.',
];

const RANK: Readonly<Record<Provenance, number>> = {
  measured: 3,
  estimated: 2,
  assumed: 1,
  unknown: 0,
};
const weakest = (inputs: readonly Input[]): Provenance =>
  inputs.reduce<Provenance>(
    (worst, input) => (RANK[input.provenance] < RANK[worst] ? input.provenance : worst),
    'measured',
  );

const round = (value: number): number => Math.round(value * 1e6) / 1e6;

/** mulberry32: a small, well-known 32-bit PRNG; deterministic across platforms. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

interface Topology {
  readonly order: readonly string[];
  readonly outgoing: ReadonlyMap<string, readonly { target: string; mode: 'sync' | 'async' }[]>;
  readonly byId: ReadonlyMap<string, ScenarioComponent>;
}

function topology(scenario: Scenario): Topology {
  const byId = new Map(scenario.components.map((component) => [component.id, component]));
  const outgoing = new Map<string, { target: string; mode: 'sync' | 'async' }[]>(
    scenario.components.map((component) => [component.id, []]),
  );
  const indegree = new Map(scenario.components.map((component) => [component.id, 0]));
  for (const link of scenario.connections) {
    outgoing.get(link.source)!.push({ target: link.target, mode: link.mode });
    indegree.set(link.target, indegree.get(link.target)! + 1);
  }
  for (const list of outgoing.values()) list.sort((a, b) => (a.target < b.target ? -1 : 1));
  const ready = [...indegree]
    .filter(([, count]) => count === 0)
    .map(([id]) => id)
    .sort();
  const order: string[] = [];
  while (ready.length > 0) {
    const id = ready.shift()!;
    order.push(id);
    for (const { target } of outgoing.get(id)!) {
      const left = indegree.get(target)! - 1;
      indegree.set(target, left);
      if (left === 0) {
        ready.push(target);
        ready.sort();
      }
    }
  }
  if (order.length !== byId.size) {
    throw new SimulationError([
      { path: 'connections', problem: 'form a cycle; the model needs an acyclic topology' },
    ]);
  }
  return { order, outgoing, byId };
}

interface Analysis {
  readonly nodes: Map<string, NodeResult>;
  readonly exitRps: number;
  readonly queues: QueueResult[];
  readonly path: string[];
  readonly medianLatency: number | null;
  readonly availability: number;
  readonly amplification: number;
}

/** One load propagation with the entry's arrivals multiplied by the retry amplification. */
function propagate(scenario: Scenario, topo: Topology, amplification: number) {
  const arrivals = new Map(topo.order.map((id) => [id, 0]));
  arrivals.set(scenario.entryId, scenario.incomingRps.value * amplification);
  const nodes = new Map<string, NodeResult>();
  const queues: QueueResult[] = [];
  let exitRps = 0;
  let dropped = 0;
  for (const id of topo.order) {
    const node = topo.byId.get(id)!;
    const offered = arrivals.get(id)!;
    const capacity = node.failed ? 0 : node.capacityRps.value * node.replicas.value;
    const served = Math.min(offered, capacity);
    dropped += offered - served;
    const utilization = capacity > 0 ? served / capacity : offered > 0 ? 1 : 0;
    const hit = node.kind === 'cache' ? node.cacheHitRate.value : 0;
    let forwarded = served * (1 - hit);
    if (node.kind === 'queue') {
      const drain = node.drainRps.value;
      const spare = drain - served;
      queues.push({
        id,
        backlogPerMinute: round(Math.max(0, served - drain) * 60),
        // A one-minute burst of arrivals drains at the spare rate; with no spare it never does.
        drainSeconds: spare > 0 ? round((served * 60) / spare) : null,
      });
      // Consumers take at most the drain rate; the rest waits in the backlog.
      forwarded = Math.min(served, drain);
    }
    const destinations = topo.outgoing.get(id)!;
    exitRps += served * hit;
    if (destinations.length === 0) exitRps += forwarded;
    else {
      for (const { target } of destinations) {
        arrivals.set(target, arrivals.get(target)! + forwarded / destinations.length);
      }
    }
    nodes.set(id, {
      id,
      label: node.label,
      arrivalsRps: round(offered),
      servedRps: round(served),
      droppedRps: round(offered - served),
      utilization: round(utilization),
      latencyMs:
        node.failed || (offered > 0 && capacity === 0)
          ? null
          : round(node.baseLatencyMs.value * (1 + 2 * utilization * utilization)),
      availability: node.failed ? 0 : 1 - (1 - node.availability.value) ** node.replicas.value,
    });
  }
  const offeredTotal = scenario.incomingRps.value * amplification;
  return {
    nodes,
    queues,
    exitRps,
    dropShare: offeredTotal > 0 ? Math.min(1, dropped / offeredTotal) : 0,
  };
}

/**
 * The analytic part. Clients retry end to end: a request that fails anywhere (the configured
 * failure rate, or a drop) is sent again, up to `attempts` times. The amplification is solved
 * as a fixed point (it rises with drops, and is bounded by `attempts`).
 */
function analyze(scenario: Scenario, topo: Topology): Analysis {
  const attempts = scenario.retry.attempts.value;
  const baseFailure = scenario.retry.failureRate.value;
  const amplificationFor = (share: number): number => {
    const f = Math.min(1, Math.max(baseFailure, share));
    let total = 0;
    for (let k = 0; k < attempts; k++) total += f ** k;
    return total;
  };
  let amplification = amplificationFor(0);
  let pass = propagate(scenario, topo, amplification);
  for (let iteration = 0; iteration < 100; iteration++) {
    const next = amplificationFor(pass.dropShare);
    if (Math.abs(next - amplification) < 1e-12) break;
    amplification = next;
    pass = propagate(scenario, topo, amplification);
  }
  const { nodes } = pass;
  // Critical path: the slowest chain of sync connections; a cache's misses alone continue.
  const best = new Map<string, { latency: number | null; next: string | null }>();
  for (const id of [...topo.order].reverse()) {
    const own = nodes.get(id)!.latencyMs;
    const component = topo.byId.get(id)!;
    const missShare = component.kind === 'cache' ? 1 - component.cacheHitRate.value : 1;
    let worst: { latency: number | null; next: string | null } = { latency: 0, next: null };
    for (const { target, mode } of topo.outgoing.get(id)!) {
      if (mode !== 'sync') continue;
      const after = best.get(target)!;
      if (after.latency === null) {
        worst = { latency: null, next: target };
        break;
      }
      if (worst.latency !== null && after.latency > worst.latency)
        worst = { latency: after.latency, next: target };
    }
    best.set(id, {
      latency: own === null || worst.latency === null ? null : own + missShare * worst.latency,
      next: worst.next,
    });
  }
  const path: string[] = [];
  for (let at: string | null = scenario.entryId; at !== null; at = best.get(at)!.next)
    path.push(at);
  // A request depends in series on every component its sync connections reach.
  const reached = new Set<string>([scenario.entryId]);
  const stack = [scenario.entryId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    for (const { target, mode } of topo.outgoing.get(id)!) {
      if (mode === 'sync' && !reached.has(target)) {
        reached.add(target);
        stack.push(target);
      }
    }
  }
  const availability = [...reached].reduce(
    (product, id) => product * nodes.get(id)!.availability,
    1,
  );
  return {
    nodes,
    exitRps: pass.exitRps,
    queues: pass.queues,
    path,
    medianLatency: best.get(scenario.entryId)!.latency,
    availability,
    amplification,
  };
}

/**
 * Latency percentiles from seeded samples. Each sample draws every component the entry reaches
 * by sync connections (log-normal around its latency) and takes the slowest sync chain for that
 * sample; a cache answers a sample with its hit rate, ending the chain there. Draws are made in a
 * fixed order whatever the values, so a slower component can never make a sample faster.
 */
function percentiles(
  scenario: Scenario,
  analysis: Analysis,
  topo: Topology,
): { p50: number; p95: number; p99: number } | null {
  if (analysis.medianLatency === null) return null;
  const random = mulberry32(scenario.seed);
  const normal = (): number => {
    const u = Math.max(random(), Number.EPSILON);
    const v = random();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const reached = new Set<string>([scenario.entryId]);
  for (const id of topo.order) {
    if (!reached.has(id)) continue;
    for (const { target, mode } of topo.outgoing.get(id)!) if (mode === 'sync') reached.add(target);
  }
  const order = topo.order.filter((id) => reached.has(id));
  const steps = order.map((id) => {
    const component = topo.byId.get(id)!;
    return {
      id,
      median: analysis.nodes.get(id)!.latencyMs ?? 0,
      sigma: component.latencySpread.value,
      hit: component.kind === 'cache' ? component.cacheHitRate.value : 0,
      next: topo.outgoing
        .get(id)!
        .filter((link) => link.mode === 'sync')
        .map((link) => link.target),
    };
  });
  const position = new Map(order.map((id, index) => [id, index]));
  const own = new Float64Array(order.length);
  const stops = new Uint8Array(order.length);
  const longest = new Float64Array(order.length);
  const samples = new Float64Array(LATENCY_SAMPLES);
  for (let index = 0; index < LATENCY_SAMPLES; index++) {
    steps.forEach((step, at) => {
      own[at] = step.median * Math.exp(step.sigma * normal());
      stops[at] = random() < step.hit ? 1 : 0;
    });
    for (let at = steps.length - 1; at >= 0; at--) {
      let after = 0;
      if (stops[at] === 0) {
        for (const target of steps[at]!.next)
          after = Math.max(after, longest[position.get(target)!]!);
      }
      longest[at] = own[at]! + after;
    }
    samples[index] = longest[position.get(scenario.entryId)!]!;
  }
  samples.sort();
  const at = (q: number): number =>
    round(samples[Math.min(LATENCY_SAMPLES - 1, Math.ceil(q * LATENCY_SAMPLES) - 1)]!);
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99) };
}

type Perturbable = 'capacityRps' | 'baseLatencyMs' | 'cacheHitRate' | 'drainRps' | 'availability';

function withComponent(scenario: Scenario, id: string, field: Perturbable): Scenario {
  return {
    ...scenario,
    components: scenario.components.map((component) => {
      if (component.id !== id) return component;
      const input = component[field];
      // Every perturbation is a 10 % improvement or increase: availability gets 10 % less
      // downtime; a hit rate is capped at 1; the others grow by 10 %.
      const value =
        field === 'availability'
          ? 1 - (1 - input.value) * 0.9
          : field === 'cacheHitRate'
            ? Math.min(1, input.value * 1.1)
            : input.value * 1.1;
      return { ...component, [field]: { ...input, value } };
    }),
  };
}

function sensitivity(scenario: Scenario, base: Analysis): SensitivityDriver[] {
  const served = (analysis: Analysis): number =>
    [...analysis.nodes.values()].reduce((sum, node) => sum + node.servedRps, 0);
  // A metric at zero has no relative change: it is left out rather than reported as ±100 %.
  const change = (before: number, after: number): number =>
    before === 0 ? 0 : ((after - before) / before) * 100;
  const candidates: { input: string; scenario: Scenario }[] = [
    {
      input: 'incomingRps',
      scenario: {
        ...scenario,
        incomingRps: { ...scenario.incomingRps, value: scenario.incomingRps.value * 1.1 },
      },
    },
  ];
  for (const component of scenario.components) {
    const fields: Perturbable[] = ['capacityRps', 'baseLatencyMs', 'availability'];
    if (component.kind === 'cache') fields.push('cacheHitRate');
    if (component.kind === 'queue') fields.push('drainRps');
    for (const field of fields) {
      candidates.push({
        input: `${component.id}.${field}`,
        scenario: withComponent(scenario, component.id, field),
      });
    }
  }
  const drivers: SensitivityDriver[] = [];
  for (const candidate of candidates) {
    // Each variant has its own components: its topology must read them, not the base ones.
    const after = analyze(candidate.scenario, topology(candidate.scenario));
    const options: SensitivityDriver[] = [
      {
        input: candidate.input,
        metric: 'served',
        changePercent: change(served(base), served(after)),
      },
      {
        input: candidate.input,
        metric: 'latency',
        changePercent:
          base.medianLatency === null || after.medianLatency === null
            ? 0
            : change(base.medianLatency, after.medianLatency),
      },
      {
        input: candidate.input,
        metric: 'availability',
        changePercent: change(base.availability, after.availability),
      },
    ];
    const strongest = options.reduce((a, b) =>
      Math.abs(b.changePercent) > Math.abs(a.changePercent) ? b : a,
    );
    if (Math.abs(strongest.changePercent) > 1e-9) {
      drivers.push({ ...strongest, changePercent: round(strongest.changePercent) });
    }
  }
  return drivers
    .sort(
      (a, b) =>
        Math.abs(b.changePercent) - Math.abs(a.changePercent) || (a.input < b.input ? -1 : 1),
    )
    .slice(0, 3);
}

function missingInputs(scenario: Scenario): string[] {
  const missing: string[] = [];
  const check = (input: Input, path: string): void => {
    if (input.provenance === 'unknown') missing.push(path);
  };
  check(scenario.incomingRps, 'incomingRps');
  check(scenario.retry.attempts, 'retry.attempts');
  check(scenario.retry.failureRate, 'retry.failureRate');
  for (const component of scenario.components) {
    const fields = [
      'capacityRps',
      'replicas',
      'baseLatencyMs',
      'latencySpread',
      'availability',
      'unitCost',
    ] as const;
    for (const field of fields) check(component[field], `${component.id}.${field}`);
    if (component.kind === 'cache') check(component.cacheHitRate, `${component.id}.cacheHitRate`);
    if (component.kind === 'queue') check(component.drainRps, `${component.id}.drainRps`);
  }
  return missing;
}

/** Only the fields the model reads, so extra properties never change the digest. */
function normalized(scenario: Scenario): unknown {
  const input = ({ value, provenance }: Input) => ({ value, provenance });
  return {
    entryId: scenario.entryId,
    incomingRps: input(scenario.incomingRps),
    retry: {
      attempts: input(scenario.retry.attempts),
      failureRate: input(scenario.retry.failureRate),
    },
    seed: scenario.seed,
    components: [...scenario.components]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((c) => ({
        id: c.id,
        label: c.label,
        kind: c.kind,
        region: c.region,
        failed: c.failed,
        capacityRps: input(c.capacityRps),
        replicas: input(c.replicas),
        baseLatencyMs: input(c.baseLatencyMs),
        latencySpread: input(c.latencySpread),
        availability: input(c.availability),
        cacheHitRate: input(c.cacheHitRate),
        drainRps: input(c.drainRps),
        unitCost: input(c.unitCost),
      })),
    connections: [...scenario.connections]
      .map(({ source, target, mode }) => ({ source, target, mode }))
      .sort((a, b) => (a.source + a.target < b.source + b.target ? -1 : 1)),
  };
}

/** Simulates a validated scenario. Throws `SimulationError` with every problem otherwise. */
export function simulate(input: Scenario): SimulationEnvelope {
  const issues = validateScenario(input);
  if (issues.length > 0) throw new SimulationError(issues);
  const scenario = input;
  const topo = topology(scenario);
  const analysis = analyze(scenario, topo);
  const nodes = topo.order.map((id) => {
    const node = analysis.nodes.get(id)!;
    return { ...node, availability: Math.round(node.availability * 1e9) / 1e9 };
  });
  const served = nodes.reduce((sum, node) => sum + node.servedRps, 0);
  const dropped = nodes.reduce((sum, node) => sum + node.droppedRps, 0);
  const pathComponents = analysis.path.map((id) => topo.byId.get(id)!);
  const all = scenario.components;
  const warnings: string[] = [];
  for (const node of nodes) {
    const component = topo.byId.get(node.id)!;
    if (component.failed) warnings.push(`${node.label} is failed in this scenario.`);
    else if (node.droppedRps > 0) {
      warnings.push(`${node.label} drops ${round(node.droppedRps)} requests/s: it is saturated.`);
    } else if (node.utilization >= 0.8) {
      warnings.push(`${node.label} runs at ${Math.round(node.utilization * 100)} % of capacity.`);
    }
  }
  for (const queue of analysis.queues) {
    if (queue.backlogPerMinute > 0) {
      warnings.push(
        `${topo.byId.get(queue.id)!.label} grows a backlog of ${queue.backlogPerMinute} messages a minute.`,
      );
    }
  }
  const missing = missingInputs(scenario);
  if (missing.length > 0) {
    warnings.push(
      `${missing.length} inputs are unknown and use defaults; results built on them are rough.`,
    );
  }
  if (analysis.amplification >= 1.5) {
    warnings.push(`Client retries multiply the incoming load by ${round(analysis.amplification)}.`);
  }
  return {
    model: MODEL_VERSION,
    seed: scenario.seed,
    inputDigest: fnv1a(canonical(normalized(scenario))),
    results: {
      incomingRps: round(scenario.incomingRps.value),
      servedRps: round(served),
      droppedRps: round(dropped),
      exitRps: round(analysis.exitRps),
      latencyMs: percentiles(scenario, analysis, topo),
      criticalPath: analysis.path,
      // Availability keeps 9 decimals: 0.999 with three replicas is not 1.
      availability: Math.round(analysis.availability * 1e9) / 1e9,
      retryAmplification: round(analysis.amplification),
      queues: analysis.queues,
      cost: round(
        all.reduce(
          (sum, component) => sum + component.replicas.value * component.unitCost.value,
          0,
        ),
      ),
      nodes,
    },
    basis: (() => {
      const retry = [scenario.retry.attempts, scenario.retry.failureRate];
      const caches = all.filter((c) => c.kind === 'cache').map((c) => c.cacheHitRate);
      const drains = all.filter((c) => c.kind === 'queue').map((c) => c.drainRps);
      const load = [
        scenario.incomingRps,
        ...retry,
        ...all.flatMap((c) => [c.capacityRps, c.replicas]),
        ...caches,
        ...drains,
      ];
      return {
        throughput: weakest(load),
        latency: weakest([
          ...load,
          ...pathComponents.flatMap((c) => [c.baseLatencyMs, c.latencySpread]),
        ]),
        availability: weakest(all.flatMap((c) => [c.availability, c.replicas])),
        queues: weakest(load),
        cost: weakest(all.flatMap((c) => [c.replicas, c.unitCost])),
      };
    })(),
    formulas: FORMULAS,
    assumptions: ASSUMPTIONS,
    missingInputs: missing,
    warnings,
    sensitivity: sensitivity(scenario, analysis),
  };
}

/** A component with every input `unknown` at its default: a starting point for editors. */
export function defaultComponent(
  id: string,
  label: string,
  kind: ScenarioComponent['kind'],
): ScenarioComponent {
  const unknown = (value: number): Input => ({ value, provenance: 'unknown' });
  return {
    id,
    label,
    kind,
    capacityRps: unknown(DEFAULTS.capacityRps),
    replicas: unknown(DEFAULTS.replicas),
    baseLatencyMs: unknown(DEFAULTS.baseLatencyMs),
    latencySpread: unknown(DEFAULTS.latencySpread),
    availability: unknown(DEFAULTS.availability),
    cacheHitRate: unknown(DEFAULTS.cacheHitRate),
    drainRps: unknown(DEFAULTS.drainRps),
    unitCost: unknown(DEFAULTS.unitCost),
    region: '',
    failed: false,
  };
}
