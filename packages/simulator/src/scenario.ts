/*
 * The simulation scenario (Phase 8, spec 2026-12-01 §2): proposed components and connections, the
 * traffic, the retry policy and the seed. Every numeric input says where it came from, so a
 * result can say how much it can be trusted.
 */

export const SCENARIO_FORMAT = 'archwise-scenario' as const;
export const SCENARIO_VERSION = 1 as const;

export const COMPONENT_KINDS = ['service', 'cache', 'database', 'queue'] as const;
export type ComponentKind = (typeof COMPONENT_KINDS)[number];

/** Where a value came from: never present an estimate as a measurement. */
export const PROVENANCES = ['measured', 'estimated', 'assumed', 'unknown'] as const;
export type Provenance = (typeof PROVENANCES)[number];

/** A number and its provenance. `unknown` values carry the default the model used. */
export interface Input {
  readonly value: number;
  readonly provenance: Provenance;
}

export interface ScenarioComponent {
  readonly id: string;
  readonly label: string;
  readonly kind: ComponentKind;
  /** Requests per second one replica serves. */
  readonly capacityRps: Input;
  readonly replicas: Input;
  /** Median service latency at no load, in milliseconds. */
  readonly baseLatencyMs: Input;
  /** Log-normal σ of latency (0 means none). */
  readonly latencySpread: Input;
  /** Probability one replica is up, 0–1. */
  readonly availability: Input;
  /** Caches only: share of requests answered locally. */
  readonly cacheHitRate: Input;
  /** Queues only: messages per second consumers take off the queue. */
  readonly drainRps: Input;
  /** Relative cost of one replica, in the user's own unit. */
  readonly unitCost: Input;
  /** Free-form region label, for the regional outage template. */
  readonly region: string;
  readonly failed: boolean;
}

/** `sync` waits for the answer (on the latency path); `async` hands off to a queue. */
export interface ScenarioConnection {
  readonly source: string;
  readonly target: string;
  readonly mode: 'sync' | 'async';
}

export interface Scenario {
  readonly format: typeof SCENARIO_FORMAT;
  readonly version: typeof SCENARIO_VERSION;
  readonly entryId: string;
  readonly incomingRps: Input;
  readonly components: readonly ScenarioComponent[];
  readonly connections: readonly ScenarioConnection[];
  /** Attempts per request, 1 = no retry; and the base failure rate retries react to. */
  readonly retry: { readonly attempts: Input; readonly failureRate: Input };
  /** Seeds the latency sampling; same seed, same percentiles. */
  readonly seed: number;
}

export const SCENARIO_LIMITS = Object.freeze({
  components: 100,
  connections: 300,
  rps: 1_000_000,
  latencyMs: 120_000,
  replicas: 64,
  attempts: 5,
  spread: 2,
  unitCost: 1_000_000,
});

/** Defaults for values left `unknown`; the result lists every one used. */
export const DEFAULTS = Object.freeze({
  capacityRps: 100,
  replicas: 1,
  baseLatencyMs: 20,
  latencySpread: 0.25,
  availability: 0.999,
  cacheHitRate: 0.5,
  drainRps: 100,
  unitCost: 1,
  incomingRps: 100,
  attempts: 1,
  failureRate: 0,
});

const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  capacityRps: [0, SCENARIO_LIMITS.rps],
  replicas: [1, SCENARIO_LIMITS.replicas],
  baseLatencyMs: [0, SCENARIO_LIMITS.latencyMs],
  latencySpread: [0, SCENARIO_LIMITS.spread],
  availability: [0, 1],
  cacheHitRate: [0, 1],
  drainRps: [0, SCENARIO_LIMITS.rps],
  unitCost: [0, SCENARIO_LIMITS.unitCost],
  incomingRps: [0, SCENARIO_LIMITS.rps],
  attempts: [1, SCENARIO_LIMITS.attempts],
  failureRate: [0, 1],
};

export type ScenarioIssue = { readonly path: string; readonly problem: string };

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function checkInput(value: unknown, name: string, path: string, issues: ScenarioIssue[]): void {
  if (!isRecord(value) || typeof value.value !== 'number' || !Number.isFinite(value.value)) {
    issues.push({ path, problem: 'must be { value, provenance } with a finite number' });
    return;
  }
  if (!(PROVENANCES as readonly string[]).includes(String(value.provenance))) {
    issues.push({ path, problem: 'has an unknown provenance' });
  }
  const [min, max] = RANGES[name]!;
  if (value.value < min || value.value > max) {
    issues.push({ path, problem: `must be between ${min} and ${max}` });
  }
  if ((name === 'replicas' || name === 'attempts') && !Number.isInteger(value.value)) {
    issues.push({ path, problem: 'must be a whole number' });
  }
}

/** Every problem with a scenario, as paths; an empty list means it can be simulated. */
export function validateScenario(input: unknown): ScenarioIssue[] {
  const issues: ScenarioIssue[] = [];
  if (!isRecord(input) || input.format !== SCENARIO_FORMAT || input.version !== SCENARIO_VERSION) {
    return [{ path: '', problem: `must be ${SCENARIO_FORMAT} version ${SCENARIO_VERSION}` }];
  }
  const components = Array.isArray(input.components) ? input.components : null;
  const connections = Array.isArray(input.connections) ? input.connections : null;
  if (!components || components.length === 0 || components.length > SCENARIO_LIMITS.components) {
    issues.push({ path: 'components', problem: `must list 1 to ${SCENARIO_LIMITS.components}` });
  }
  if (!connections || connections.length > SCENARIO_LIMITS.connections) {
    issues.push({
      path: 'connections',
      problem: `must list at most ${SCENARIO_LIMITS.connections}`,
    });
  }
  if (
    typeof input.seed !== 'number' ||
    !Number.isInteger(input.seed) ||
    input.seed < 0 ||
    input.seed > 0xffffffff
  ) {
    issues.push({ path: 'seed', problem: 'must be a whole number from 0 to 4294967295' });
  }
  checkInput(input.incomingRps, 'incomingRps', 'incomingRps', issues);
  const retry = isRecord(input.retry) ? input.retry : {};
  checkInput(retry.attempts, 'attempts', 'retry.attempts', issues);
  checkInput(retry.failureRate, 'failureRate', 'retry.failureRate', issues);
  const ids = new Set<string>();
  const kinds = new Map<string, unknown>();
  for (const [index, component] of (components ?? []).entries()) {
    const at = `components[${index}]`;
    if (!isRecord(component)) {
      issues.push({ path: at, problem: 'must be an object' });
      continue;
    }
    if (typeof component.id !== 'string' || component.id === '' || ids.has(component.id)) {
      issues.push({ path: `${at}.id`, problem: 'must be a unique, non-empty string' });
    } else {
      ids.add(component.id);
      kinds.set(component.id, component.kind);
    }
    if (
      typeof component.label !== 'string' ||
      component.label.length > 80 ||
      CONTROL.test(component.label)
    ) {
      issues.push({ path: `${at}.label`, problem: 'must be text of at most 80 characters' });
    }
    if (!(COMPONENT_KINDS as readonly string[]).includes(String(component.kind))) {
      issues.push({ path: `${at}.kind`, problem: 'is not a known kind' });
    }
    for (const name of [
      'capacityRps',
      'replicas',
      'baseLatencyMs',
      'latencySpread',
      'availability',
      'cacheHitRate',
      'drainRps',
      'unitCost',
    ]) {
      checkInput(component[name], name, `${at}.${name}`, issues);
    }
    if (
      typeof component.region !== 'string' ||
      component.region.length > 40 ||
      CONTROL.test(component.region)
    ) {
      issues.push({ path: `${at}.region`, problem: 'must be text of at most 40 characters' });
    }
    if (typeof component.failed !== 'boolean')
      issues.push({ path: `${at}.failed`, problem: 'must be true or false' });
  }
  if (typeof input.entryId !== 'string' || !ids.has(input.entryId)) {
    issues.push({ path: 'entryId', problem: 'must name a component' });
  }
  const seen = new Set<string>();
  for (const [index, link] of (connections ?? []).entries()) {
    const at = `connections[${index}]`;
    if (
      !isRecord(link) ||
      typeof link.source !== 'string' ||
      typeof link.target !== 'string' ||
      !ids.has(link.source) ||
      !ids.has(link.target) ||
      link.source === link.target
    ) {
      issues.push({ path: at, problem: 'must link two different components' });
      continue;
    }
    if (link.mode !== 'sync' && link.mode !== 'async') {
      issues.push({ path: `${at}.mode`, problem: 'must be sync or async' });
    } else if (link.mode === 'async' && kinds.get(link.target) !== 'queue') {
      issues.push({ path: `${at}.mode`, problem: 'async connections must lead to a queue' });
    }
    const key = JSON.stringify([link.source, link.target]);
    if (seen.has(key)) issues.push({ path: at, problem: 'duplicates another connection' });
    seen.add(key);
  }
  return issues;
}
