import { SCENARIO_LIMITS, type Input, type Scenario, type ScenarioComponent } from './scenario.js';

/*
 * Scenario templates (Phase 8, spec 2026-12-01 §2): each one is a pure change to a scenario, so
 * applying it is explicit and repeatable. A value a template sets is `assumed`; one it scales
 * stays `unknown` when it was, so a figure built on a default never looks stated.
 */

export const TEMPLATE_IDS = [
  'baseline',
  'growth-10x',
  'dependency-latency',
  'service-failure',
  'datastore-degradation',
  'regional-outage',
  'retry-storm',
] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];

export interface TemplateOptions {
  /** The component a targeted template acts on (dependency latency, service failure). */
  readonly target?: string;
  /** The region a regional outage takes down. */
  readonly region?: string;
  /** Added latency for the dependency-latency template, in milliseconds (default 200). */
  readonly addedLatencyMs?: number;
}

export const TEMPLATE_LABELS: Readonly<Record<TemplateId, string>> = {
  baseline: 'Baseline',
  'growth-10x': '10× traffic growth',
  'dependency-latency': 'Dependency latency',
  'service-failure': 'Service failure',
  'datastore-degradation': 'Datastore degradation',
  'regional-outage': 'Regional outage',
  'retry-storm': 'Retry storm',
};

const assumed = (value: number): Input => ({ value, provenance: 'assumed' });
/** A scaled input: within `max`, and still `unknown` when the original was. */
const scaled = (input: Input, value: number, max: number): Input => ({
  value: Math.min(max, value),
  provenance: input.provenance === 'unknown' ? 'unknown' : 'assumed',
});

const mapComponents = (
  scenario: Scenario,
  change: (component: ScenarioComponent) => ScenarioComponent,
): Scenario => ({ ...scenario, components: scenario.components.map(change) });

/** The scenario with a template applied; throws when a targeted template has no valid target. */
export function applyTemplate(
  scenario: Scenario,
  id: TemplateId,
  options: TemplateOptions = {},
): Scenario {
  const needTarget = (): string => {
    const target = options.target;
    if (!target || !scenario.components.some((component) => component.id === target)) {
      throw new Error('Choose the component this template acts on.');
    }
    return target;
  };
  switch (id) {
    case 'baseline':
      return scenario;
    case 'growth-10x':
      return {
        ...scenario,
        incomingRps: scaled(
          scenario.incomingRps,
          scenario.incomingRps.value * 10,
          SCENARIO_LIMITS.rps,
        ),
      };
    case 'dependency-latency': {
      const target = needTarget();
      const added = options.addedLatencyMs ?? 200;
      return mapComponents(scenario, (component) =>
        component.id === target
          ? {
              ...component,
              baseLatencyMs: scaled(
                component.baseLatencyMs,
                component.baseLatencyMs.value + added,
                SCENARIO_LIMITS.latencyMs,
              ),
            }
          : component,
      );
    }
    case 'service-failure': {
      const target = needTarget();
      return mapComponents(scenario, (component) =>
        component.id === target ? { ...component, failed: true } : component,
      );
    }
    case 'datastore-degradation':
      return mapComponents(scenario, (component) =>
        component.kind === 'database'
          ? {
              ...component,
              capacityRps: scaled(
                component.capacityRps,
                component.capacityRps.value / 2,
                SCENARIO_LIMITS.rps,
              ),
              baseLatencyMs: scaled(
                component.baseLatencyMs,
                component.baseLatencyMs.value * 3,
                SCENARIO_LIMITS.latencyMs,
              ),
            }
          : component,
      );
    case 'regional-outage': {
      const region = options.region;
      if (!region || !scenario.components.some((component) => component.region === region)) {
        throw new Error('Choose a region that some component is in.');
      }
      return mapComponents(scenario, (component) =>
        component.region === region ? { ...component, failed: true } : component,
      );
    }
    case 'retry-storm':
      return { ...scenario, retry: { attempts: assumed(3), failureRate: assumed(0.3) } };
  }
}
