import { expect, test } from 'vitest';
import { simulate } from '@archwise/simulator';
import {
  DEFAULT_SETTINGS,
  basisLabel,
  isStated,
  pruneSettings,
  readSettings,
  toScenario,
} from './scenario-adapter.js';
import { defaultSimulationDraft, type SandboxDocument } from './sandbox-persistence.js';

const sandbox = (overrides: Partial<SandboxDocument['draft']> = {}): SandboxDocument => ({
  format: 'archwise-sandbox',
  version: 1,
  projectSignature: 'sig',
  nodes: [
    { id: 'sandbox-1', label: 'Gateway', kind: 'service', x: 0, y: 0 },
    { id: 'sandbox-2', label: 'Orders', kind: 'queue', x: 0, y: 0 },
  ],
  connections: [{ source: 'sandbox-1', target: 'sandbox-2', intent: 'ASYNC' }],
  draft: { ...defaultSimulationDraft(), ...overrides },
});

test('values the Sandbox states are assumed unless marked; unset ones are unknown', () => {
  const scenario = toScenario(sandbox({ capacities: { 'sandbox-1': 300 } }), {
    ...DEFAULT_SETTINGS,
    provenance: { 'sandbox-1.capacityRps': 'measured' },
  })!;
  const gateway = scenario.components[0]!;
  expect(gateway.capacityRps).toEqual({ value: 300, provenance: 'measured' });
  expect(gateway.baseLatencyMs).toEqual({ value: 20, provenance: 'unknown' });
  // Traffic always has a value in the Sandbox: it stays unknown until marked.
  expect(scenario.incomingRps).toEqual({ value: 100, provenance: 'unknown' });
  // A component that cannot scale runs one replica by design.
  expect(scenario.components[1]!.replicas).toEqual({ value: 1, provenance: 'assumed' });
  expect(scenario.connections).toEqual([
    { source: 'sandbox-1', target: 'sandbox-2', mode: 'async' },
  ]);
  expect(simulate(scenario).missingInputs).toContain('sandbox-1.baseLatencyMs');
});

test('settings add the simulator-only inputs; an empty Sandbox has no scenario', () => {
  const scenario = toScenario(sandbox(), {
    ...DEFAULT_SETTINGS,
    seed: 9,
    components: { 'sandbox-2': { drainRps: { value: 40, provenance: 'estimated' }, region: 'eu' } },
  })!;
  expect(scenario.seed).toBe(9);
  expect(scenario.components[1]).toMatchObject({
    drainRps: { value: 40, provenance: 'estimated' },
    region: 'eu',
  });
  expect(toScenario({ ...sandbox(), nodes: [], connections: [] }, DEFAULT_SETTINGS)).toBeNull();
});

test('saved settings are read defensively', () => {
  expect(readSettings(null)).toEqual(DEFAULT_SETTINGS);
  const read = readSettings({
    seed: -1,
    retry: { attempts: { value: 2, provenance: 'guess' } },
    components: {
      'sandbox-1': {
        availability: { value: 0.99, provenance: 'measured' },
        unitCost: 'x',
        region: 'eu',
      },
    },
    provenance: { incomingRps: 'measured', bad: 'maybe' },
  });
  expect(read.seed).toBe(DEFAULT_SETTINGS.seed);
  expect(read.retry).toEqual(DEFAULT_SETTINGS.retry);
  expect(read.components).toEqual({
    'sandbox-1': { availability: { value: 0.99, provenance: 'measured' }, region: 'eu' },
  });
  expect(read.provenance).toEqual({ incomingRps: 'measured' });
});

test('basis labels never call an estimate a measurement', () => {
  expect(basisLabel('measured')).toBe('from measured inputs');
  expect(basisLabel('estimated')).toBe('from estimated inputs');
  expect(basisLabel('assumed')).toBe('from assumptions');
  expect(basisLabel('unknown')).toBe('estimated from defaults');
});

test('settings of removed components are dropped; stated values are told from defaults', () => {
  const settings = {
    ...DEFAULT_SETTINGS,
    components: { 'sandbox-1': { region: 'eu' }, 'sandbox-9': { region: 'us' } },
    provenance: { incomingRps: 'measured' as const, 'sandbox-9.capacityRps': 'measured' as const },
  };
  const pruned = pruneSettings(settings, new Set(['sandbox-1']));
  expect(pruned.components).toEqual({ 'sandbox-1': { region: 'eu' } });
  expect(pruned.provenance).toEqual({ incomingRps: 'measured' });
  expect(pruneSettings(pruned, new Set(['sandbox-1']))).toBe(pruned);
  const doc = sandbox({ capacities: { 'sandbox-1': 300 } });
  expect(isStated(doc, 'sandbox-1', 'capacityRps')).toBe(true);
  expect(isStated(doc, 'sandbox-1', 'baseLatencyMs')).toBe(false);
});
