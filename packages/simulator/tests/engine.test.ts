import { describe, expect, test } from 'vitest';
import {
  MODEL_VERSION,
  SimulationError,
  TEMPLATE_IDS,
  applyTemplate,
  defaultComponent,
  simulate,
  validateScenario,
  type Input,
  type Scenario,
  type ScenarioComponent,
} from '../src/index.js';

const measured = (value: number): Input => ({ value, provenance: 'measured' });
const component = (
  id: string,
  kind: ScenarioComponent['kind'],
  values: Partial<
    Record<
      | 'capacityRps'
      | 'replicas'
      | 'baseLatencyMs'
      | 'availability'
      | 'cacheHitRate'
      | 'drainRps'
      | 'unitCost'
      | 'latencySpread',
      number
    >
  > = {},
  extra: Partial<ScenarioComponent> = {},
): ScenarioComponent => {
  const base = defaultComponent(id, id, kind);
  const set = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, measured(value)]),
  );
  return { ...base, ...set, ...extra };
};

/** gateway → api (sync) → db (sync); api → queue (async) → worker (sync). */
const shop = (overrides: Partial<Scenario> = {}): Scenario => ({
  format: 'archwise-scenario',
  version: 1,
  entryId: 'gateway',
  incomingRps: measured(200),
  components: [
    component('gateway', 'service', {
      capacityRps: 500,
      baseLatencyMs: 5,
      availability: 0.9995,
      unitCost: 2,
    }),
    component('api', 'service', {
      capacityRps: 150,
      replicas: 2,
      baseLatencyMs: 20,
      availability: 0.999,
      unitCost: 3,
    }),
    component('db', 'database', {
      capacityRps: 400,
      baseLatencyMs: 8,
      availability: 0.9999,
      unitCost: 10,
    }),
    component('queue', 'queue', {
      capacityRps: 1000,
      drainRps: 50,
      baseLatencyMs: 1,
      availability: 0.9999,
      unitCost: 1,
    }),
    component('worker', 'service', {
      capacityRps: 100,
      baseLatencyMs: 50,
      availability: 0.999,
      unitCost: 2,
    }),
  ],
  connections: [
    { source: 'gateway', target: 'api', mode: 'sync' },
    { source: 'api', target: 'db', mode: 'sync' },
    { source: 'api', target: 'queue', mode: 'async' },
    { source: 'queue', target: 'worker', mode: 'sync' },
  ],
  retry: { attempts: measured(1), failureRate: measured(0) },
  seed: 42,
  ...overrides,
});

describe('determinism', () => {
  test('the same scenario and seed give an identical envelope', () => {
    expect(simulate(shop())).toEqual(simulate(shop()));
    expect(simulate(shop()).model).toBe(MODEL_VERSION);
  });

  test('component order does not matter; the seed changes only the percentiles', () => {
    const reversed = shop({ components: [...shop().components].reverse() });
    expect(simulate(reversed).results).toEqual(simulate(shop()).results);
    const other = simulate(shop({ seed: 7 }));
    expect(other.results.servedRps).toBe(simulate(shop()).results.servedRps);
    expect(other.results.latencyMs).not.toEqual(simulate(shop()).results.latencyMs);
  });

  test('a known scenario gives known numbers', () => {
    const { results, basis } = simulate(shop());
    // api: 200 rps over 300 capacity; half goes to db, half to the queue.
    const api = results.nodes.find((node) => node.id === 'api')!;
    expect(api).toMatchObject({ arrivalsRps: 200, servedRps: 200, droppedRps: 0 });
    expect(api.utilization).toBeCloseTo(200 / 300, 6);
    expect(results.criticalPath).toEqual(['gateway', 'api', 'db']);
    expect(results.queues).toEqual([{ id: 'queue', backlogPerMinute: 3000, drainSeconds: null }]);
    expect(results.cost).toBe(2 + 6 + 10 + 1 + 2);
    expect(results.availability).toBeCloseTo(0.9995 * (1 - 0.001 ** 2) * 0.9999, 6);
    expect(basis.throughput).toBe('unknown');
    const latency = results.latencyMs!;
    expect(latency.p50).toBeLessThan(latency.p95);
    expect(latency.p95).toBeLessThan(latency.p99);
  });
});

describe('conservation and monotonicity (properties)', () => {
  /** Random acyclic scenarios: edges only go from a lower to a higher index. */
  function generated(seed: number): Scenario {
    let x = seed;
    const next = (n: number): number => {
      x = (Math.imul(x, 1103515245) + 12345) >>> 0;
      return x % n;
    };
    const count = 2 + next(8);
    const kinds: ScenarioComponent['kind'][] = ['service', 'cache', 'database', 'queue'];
    const components = Array.from({ length: count }, (_, i) =>
      component(`c${i}`, kinds[next(4)]!, {
        capacityRps: 10 + next(500),
        replicas: 1 + next(3),
        baseLatencyMs: next(100),
        availability: 0.9 + next(100) / 1000,
        cacheHitRate: next(100) / 100,
        drainRps: next(300),
      }),
    );
    const connections: Scenario['connections'][number][] = [];
    const seen = new Set<string>();
    for (let i = 0; i < count; i++) {
      for (let j = i + 1; j < count; j++) {
        if (next(3) === 0 && !seen.has(`${i}>${j}`)) {
          seen.add(`${i}>${j}`);
          connections.push({
            source: `c${i}`,
            target: `c${j}`,
            // Async only into queues, as the scenario rules require.
            mode: components[j]!.kind === 'queue' && next(2) === 0 ? 'async' : 'sync',
          });
        }
      }
    }
    return {
      ...shop(),
      entryId: 'c0',
      incomingRps: measured(next(2000)),
      components,
      connections,
      retry: { attempts: measured(1 + next(3)), failureRate: measured(next(30) / 100) },
      seed,
    };
  }
  const tweak = (
    scenario: Scenario,
    id: string,
    field: 'capacityRps' | 'baseLatencyMs' | 'replicas',
    factor: number,
  ): Scenario => ({
    ...scenario,
    components: scenario.components.map((c) =>
      c.id === id
        ? {
            ...c,
            [field]: measured(
              field === 'replicas' ? c.replicas.value + 1 : c[field].value * factor,
            ),
          }
        : c,
    ),
  });

  test('every node: served + dropped = arrivals; nothing exits that never entered', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const scenario = generated(seed);
      const { results } = simulate(scenario);
      for (const node of results.nodes) {
        expect(node.servedRps + node.droppedRps).toBeCloseTo(node.arrivalsRps, 4);
        expect(node.servedRps).toBeGreaterThanOrEqual(0);
      }
      const maxAmplification = scenario.retry.attempts.value;
      expect(results.exitRps).toBeLessThanOrEqual(
        scenario.incomingRps.value * maxAmplification + 1e-6,
      );
    }
  });

  test('more base latency never lowers the latency; more capacity never lowers served load', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const scenario = generated(seed);
      const before = simulate(scenario).results;
      const target = scenario.components[seed % scenario.components.length]!.id;
      const slower = simulate(tweak(scenario, target, 'baseLatencyMs', 2)).results;
      if (before.latencyMs && slower.latencyMs) {
        expect(slower.latencyMs.p95).toBeGreaterThanOrEqual(before.latencyMs.p95 - 1e-6);
      }
      if (scenario.retry.attempts.value === 1) {
        const bigger = simulate(tweak(scenario, target, 'capacityRps', 2)).results;
        expect(bigger.nodes.find((n) => n.id === target)!.servedRps).toBeGreaterThanOrEqual(
          before.nodes.find((n) => n.id === target)!.servedRps - 1e-6,
        );
      }
    }
  });

  test('more replicas never lower availability; more retries never lower load', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const scenario = generated(seed);
      const before = simulate(scenario).results;
      for (const target of scenario.components.map((c) => c.id)) {
        expect(
          simulate(tweak(scenario, target, 'replicas', 1)).results.availability,
        ).toBeGreaterThanOrEqual(before.availability - 1e-9);
      }
      const retrying = simulate({
        ...scenario,
        retry: {
          ...scenario.retry,
          attempts: measured(Math.min(5, scenario.retry.attempts.value + 1)),
        },
      }).results;
      retrying.nodes.forEach((node, index) => {
        expect(node.arrivalsRps).toBeGreaterThanOrEqual(before.nodes[index]!.arrivalsRps - 1e-6);
      });
    }
  }, 30_000);
});

describe('envelope', () => {
  test('missing inputs, warnings, formulas and sensitivity are reported', () => {
    const envelope = simulate(applyTemplate(shop(), 'growth-10x'));
    expect(envelope.missingInputs).toContain('gateway.latencySpread');
    expect(envelope.warnings.some((w) => /api drops .* requests\/s/.test(w))).toBe(true);
    expect(envelope.warnings.some((w) => /queue grows a backlog/.test(w))).toBe(true);
    expect(envelope.formulas.length).toBeGreaterThan(5);
    expect(envelope.sensitivity.length).toBeGreaterThan(0);
    expect(envelope.sensitivity.length).toBeLessThanOrEqual(3);
    const sorted = [...envelope.sensitivity].sort(
      (a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent),
    );
    expect(envelope.sensitivity).toEqual(sorted);
  });

  test('a failed component has no latency and zero availability on the path', () => {
    const { results } = simulate(applyTemplate(shop(), 'service-failure', { target: 'db' }));
    expect(results.latencyMs).toBeNull();
    expect(results.availability).toBe(0);
  });
});

describe('templates', () => {
  test('every template applies and marks what it sets as assumed', () => {
    const scenario = shop({
      components: shop().components.map((c) => ({ ...c, region: c.id === 'db' ? 'eu' : 'us' })),
    });
    for (const id of TEMPLATE_IDS) {
      const applied = applyTemplate(scenario, id, { target: 'api', region: 'eu' });
      expect(() => simulate(applied)).not.toThrow();
    }
    expect(applyTemplate(scenario, 'growth-10x').incomingRps).toEqual({
      value: 2000,
      provenance: 'assumed',
    });
    const degraded = applyTemplate(scenario, 'datastore-degradation').components.find(
      (c) => c.id === 'db',
    )!;
    expect(degraded.capacityRps).toEqual({ value: 200, provenance: 'assumed' });
    expect(degraded.baseLatencyMs).toEqual({ value: 24, provenance: 'assumed' });
    expect(
      applyTemplate(scenario, 'regional-outage', { region: 'eu' }).components.find(
        (c) => c.id === 'db',
      )!.failed,
    ).toBe(true);
    expect(applyTemplate(scenario, 'retry-storm').retry).toEqual({
      attempts: { value: 3, provenance: 'assumed' },
      failureRate: { value: 0.3, provenance: 'assumed' },
    });
    expect(() => applyTemplate(scenario, 'service-failure')).toThrow(/Choose the component/);
    expect(() => applyTemplate(scenario, 'regional-outage', { region: 'mars' })).toThrow(/region/);
  });

  test('a retry storm amplifies the load on saturated components', () => {
    const storm = simulate(
      applyTemplate(applyTemplate(shop(), 'growth-10x'), 'retry-storm'),
    ).results;
    const calm = simulate(applyTemplate(shop(), 'growth-10x')).results;
    expect(storm.retryAmplification).toBeGreaterThan(1);
    // Clients retry end to end: the entry takes the extra load.
    expect(storm.nodes.find((n) => n.id === 'gateway')!.arrivalsRps).toBeGreaterThan(
      calm.nodes.find((n) => n.id === 'gateway')!.arrivalsRps,
    );
  });
});

describe('validation', () => {
  test('impossible values, unknown provenances and cycles are refused with paths', () => {
    expect(validateScenario({})).toEqual([
      { path: '', problem: 'must be archwise-scenario version 1' },
    ]);
    const bad = shop({
      incomingRps: measured(-1),
      components: [{ ...shop().components[0]!, replicas: { value: 1.5, provenance: 'measured' } }],
    });
    const paths = validateScenario(bad).map((issue) => issue.path);
    expect(paths).toEqual(
      expect.arrayContaining(['incomingRps', 'components[0].replicas', 'connections[1]']),
    );
    expect(() => simulate(bad)).toThrow(SimulationError);
    const odd = shop({
      components: shop().components.map((c, i) =>
        i === 0 ? { ...c, availability: { value: 0.9, provenance: 'guessed' as never } } : c,
      ),
    });
    expect(validateScenario(odd).map((issue) => issue.problem)).toContain(
      'has an unknown provenance',
    );
    const cyclic = shop({
      connections: [...shop().connections, { source: 'db', target: 'gateway', mode: 'sync' }],
    });
    expect(() => simulate(cyclic)).toThrow(/cycle/);
  });
});

describe('review cases', () => {
  const two = (a: number, b: number): Scenario => ({
    ...shop(),
    entryId: 'entry',
    components: [
      component('entry', 'service', { capacityRps: 1000, availability: 1 }),
      component('x', 'service', { capacityRps: 1000, availability: a, baseLatencyMs: 50 }),
      component('y', 'service', { capacityRps: 1000, availability: b, baseLatencyMs: 10 }),
    ],
    connections: [
      { source: 'entry', target: 'x', mode: 'sync' },
      { source: 'entry', target: 'y', mode: 'sync' },
    ],
  });

  test('availability depends on every sync dependency, not only the slowest branch', () => {
    expect(simulate(two(0.9999, 0.9)).results.availability).toBeCloseTo(0.9999 * 0.9, 9);
  });

  test('a cache answers its hits: the path after it counts only for misses', () => {
    const cached: Scenario = {
      ...shop(),
      entryId: 'cache',
      components: [
        component('cache', 'cache', {
          capacityRps: 1000,
          baseLatencyMs: 1,
          cacheHitRate: 0.9,
          latencySpread: 0,
        }),
        component('db', 'database', { capacityRps: 1000, baseLatencyMs: 100, latencySpread: 0 }),
      ],
      connections: [{ source: 'cache', target: 'db', mode: 'sync' }],
    };
    const latency = simulate(cached).results.latencyMs!;
    expect(latency.p50).toBeLessThan(10);
    expect(latency.p99).toBeGreaterThan(50);
  });

  test('retries are solved to a fixed point, bounded by the attempts', () => {
    const saturated: Scenario = {
      ...shop(),
      entryId: 'only',
      incomingRps: measured(100),
      components: [component('only', 'service', { capacityRps: 50 })],
      connections: [],
      retry: { attempts: measured(5), failureRate: measured(0) },
    };
    const { results } = simulate(saturated);
    expect(results.retryAmplification).toBeGreaterThan(3.5);
    expect(results.retryAmplification).toBeLessThanOrEqual(5);
  });

  test('sensitivity never reports a meaningless ±100 % from a zero', () => {
    const envelope = simulate(two(0, 0.9));
    for (const driver of envelope.sensitivity)
      expect(Number.isFinite(driver.changePercent)).toBe(true);
    expect(envelope.sensitivity.every((driver) => Math.abs(driver.changePercent) !== 100)).toBe(
      true,
    );
  });

  test('templates keep unknown inputs unknown; scaled values stay within limits', () => {
    const unknownTraffic: Scenario = {
      ...shop(),
      incomingRps: { value: 200_000, provenance: 'unknown' },
    };
    const grown = applyTemplate(unknownTraffic, 'growth-10x');
    expect(grown.incomingRps).toEqual({ value: 1_000_000, provenance: 'unknown' });
    expect(simulate(grown).missingInputs).toContain('incomingRps');
    expect(simulate(grown).basis.throughput).toBe('unknown');
  });

  test('the digest ignores fields the model does not read; async must lead to a queue', () => {
    const extra = { ...shop(), ui: { open: true } } as Scenario;
    expect(simulate(extra).inputDigest).toBe(simulate(shop()).inputDigest);
    const bad = shop({ connections: [{ source: 'gateway', target: 'api', mode: 'async' }] });
    expect(validateScenario(bad).map((issue) => issue.problem)).toContain(
      'async connections must lead to a queue',
    );
  });

  test('the basis is never better than the retry inputs it depends on', () => {
    const fields = [
      'capacityRps',
      'replicas',
      'baseLatencyMs',
      'latencySpread',
      'availability',
      'cacheHitRate',
      'drainRps',
      'unitCost',
    ] as const;
    const known = shop().components.map((c) => ({
      ...c,
      ...Object.fromEntries(fields.map((field) => [field, measured(c[field].value)])),
    }));
    const envelope = simulate(
      shop({
        components: known,
        retry: { attempts: { value: 1, provenance: 'unknown' }, failureRate: measured(0) },
      }),
    );
    expect(envelope.basis.throughput).toBe('unknown');
    expect(envelope.basis.cost).toBe('measured');
  });
});
