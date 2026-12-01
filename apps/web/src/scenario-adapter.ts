import {
  DEFAULTS,
  PROVENANCES,
  SCENARIO_LIMITS,
  type Input,
  type Provenance,
  type Scenario,
  type ScenarioComponent,
} from '@archwise/simulator';
import { canScaleComponent, replicaCount } from './replica-model.js';
import type { SandboxDocument } from './sandbox-persistence.js';

/*
 * The Sandbox as a simulation scenario (Phase 8b, spec 2026-12-01 §5). Capacity, replicas,
 * latency, cache hits and failures come from the Sandbox history (undoable); the inputs only
 * the simulator uses, and every input's provenance, live in `SimulationSettings`, saved with the
 * Sandbox but outside its history.
 */

export type ExtraField = 'availability' | 'latencySpread' | 'unitCost' | 'drainRps';

export interface SimulationSettings {
  readonly seed: number;
  readonly retry: { readonly attempts: Input; readonly failureRate: Input };
  /** Per component: values only the simulator uses, and the region. */
  readonly components: Readonly<
    Record<string, { readonly region?: string } & Partial<Record<ExtraField, Input>>>
  >;
  /**
   * Provenance of Sandbox values, by `incomingRps` or `<component>.<field>` with field one of
   * capacityRps, replicas, baseLatencyMs, cacheHitRate. A value without one is `assumed`.
   */
  readonly provenance: Readonly<Record<string, Provenance>>;
}

export const DEFAULT_SETTINGS: SimulationSettings = Object.freeze({
  seed: 1,
  retry: {
    attempts: { value: DEFAULTS.attempts, provenance: 'unknown' as const },
    failureRate: { value: DEFAULTS.failureRate, provenance: 'unknown' as const },
  },
  components: {},
  provenance: {},
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isProvenance = (value: unknown): value is Provenance =>
  typeof value === 'string' && (PROVENANCES as readonly string[]).includes(value);
const isInput = (value: unknown): value is Input =>
  isRecord(value) &&
  typeof value.value === 'number' &&
  Number.isFinite(value.value) &&
  isProvenance(value.provenance);

/** Reads saved settings; anything malformed falls back to the defaults, never throws. */
export function readSettings(value: unknown): SimulationSettings {
  if (!isRecord(value)) return DEFAULT_SETTINGS;
  const seed =
    typeof value.seed === 'number' &&
    Number.isInteger(value.seed) &&
    value.seed >= 0 &&
    value.seed <= 0xffffffff
      ? value.seed
      : DEFAULT_SETTINGS.seed;
  const retry =
    isRecord(value.retry) && isInput(value.retry.attempts) && isInput(value.retry.failureRate)
      ? { attempts: value.retry.attempts, failureRate: value.retry.failureRate }
      : DEFAULT_SETTINGS.retry;
  const components: Record<string, { region?: string } & Partial<Record<ExtraField, Input>>> = {};
  if (isRecord(value.components)) {
    for (const [id, entry] of Object.entries(value.components)) {
      if (!isRecord(entry)) continue;
      const clean: { region?: string } & Partial<Record<ExtraField, Input>> = {};
      for (const field of ['availability', 'latencySpread', 'unitCost', 'drainRps'] as const) {
        if (isInput(entry[field])) clean[field] = entry[field];
      }
      if (typeof entry.region === 'string' && entry.region.length <= 40)
        clean.region = entry.region;
      components[id] = clean;
    }
  }
  const provenance: Record<string, Provenance> = {};
  if (isRecord(value.provenance)) {
    for (const [key, entry] of Object.entries(value.provenance))
      if (isProvenance(entry)) provenance[key] = entry;
  }
  return { seed, retry, components, provenance };
}

const unknown = (value: number): Input => ({ value, provenance: 'unknown' });

/** The scenario the simulator runs for this Sandbox; null when there is nothing to run. */
export function toScenario(
  document: SandboxDocument,
  settings: SimulationSettings,
): Scenario | null {
  if (document.nodes.length === 0) return null;
  const { draft } = document;
  const stated = (key: string, value: number | undefined, fallback: number): Input =>
    value === undefined
      ? unknown(fallback)
      : { value, provenance: settings.provenance[key] ?? 'assumed' };
  const kinds = new Map(document.nodes.map((node) => [node.id, node.kind]));
  const components: ScenarioComponent[] = document.nodes.map((node) => {
    const extra = settings.components[node.id] ?? {};
    const replicas = draft.replicas[node.id];
    return {
      id: node.id,
      label: node.label.slice(0, 80),
      kind: node.kind,
      capacityRps: stated(
        `${node.id}.capacityRps`,
        draft.capacities[node.id],
        DEFAULTS.capacityRps,
      ),
      // A component that cannot scale runs one replica by design: a model fact, not a gap.
      replicas: !canScaleComponent(node.kind, node.preset ?? '')
        ? { value: 1, provenance: 'assumed' }
        : replicas === undefined
          ? unknown(DEFAULTS.replicas)
          : {
              value: replicaCount(node.kind, node.preset ?? '', replicas),
              provenance: settings.provenance[`${node.id}.replicas`] ?? 'assumed',
            },
      baseLatencyMs: stated(
        `${node.id}.baseLatencyMs`,
        draft.latencies[node.id],
        DEFAULTS.baseLatencyMs,
      ),
      latencySpread: extra.latencySpread ?? unknown(DEFAULTS.latencySpread),
      availability: extra.availability ?? unknown(DEFAULTS.availability),
      cacheHitRate: stated(
        `${node.id}.cacheHitRate`,
        draft.hitRates[node.id],
        DEFAULTS.cacheHitRate,
      ),
      drainRps: extra.drainRps ?? unknown(DEFAULTS.drainRps),
      unitCost: extra.unitCost ?? unknown(DEFAULTS.unitCost),
      region: extra.region ?? '',
      failed: draft.failed[node.id] === true,
    };
  });
  const ids = new Set(document.nodes.map((node) => node.id));
  const entryId = ids.has(draft.preferredEntryId) ? draft.preferredEntryId : document.nodes[0]!.id;
  return {
    format: 'archwise-scenario',
    version: 1,
    entryId,
    // The Sandbox always holds a traffic value (100 by default): it is unknown until marked.
    incomingRps: {
      value: Math.min(draft.inputRps, SCENARIO_LIMITS.rps),
      provenance: settings.provenance.incomingRps ?? 'unknown',
    },
    components,
    // An ASYNC connection into a queue hands off; every other connection waits for the answer.
    connections: document.connections.map((link) => ({
      source: link.source,
      target: link.target,
      mode:
        link.intent === 'ASYNC' && kinds.get(link.target) === 'queue'
          ? ('async' as const)
          : ('sync' as const),
    })),
    retry: settings.retry,
    seed: settings.seed,
  };
}

/** How a result's basis reads in the dashboard: an estimate is never shown as a measurement. */
export function basisLabel(basis: Provenance): string {
  switch (basis) {
    case 'measured':
      return 'from measured inputs';
    case 'estimated':
      return 'from estimated inputs';
    case 'assumed':
      return 'from assumptions';
    case 'unknown':
      return 'estimated from defaults';
  }
}

/** Settings of components that no longer exist are dropped, so a reused id starts clean. */
export function pruneSettings(
  settings: SimulationSettings,
  ids: ReadonlySet<string>,
): SimulationSettings {
  const keep = (key: string): boolean =>
    key === 'incomingRps' || ids.has(key.slice(0, key.indexOf('.')));
  const components = Object.fromEntries(
    Object.entries(settings.components).filter(([id]) => ids.has(id)),
  );
  const provenance = Object.fromEntries(
    Object.entries(settings.provenance).filter(([key]) => keep(key)),
  );
  const unchanged =
    Object.keys(components).length === Object.keys(settings.components).length &&
    Object.keys(provenance).length === Object.keys(settings.provenance).length;
  return unchanged ? settings : { ...settings, components, provenance };
}

/** Whether the Sandbox states this value (a provenance applies) or the model uses a default. */
export function isStated(document: SandboxDocument, id: string, field: string): boolean {
  const { draft } = document;
  switch (field) {
    case 'capacityRps':
      return draft.capacities[id] !== undefined;
    case 'replicas':
      return draft.replicas[id] !== undefined;
    case 'baseLatencyMs':
      return draft.latencies[id] !== undefined;
    case 'cacheHitRate':
      return draft.hitRates[id] !== undefined;
    default:
      return false;
  }
}
