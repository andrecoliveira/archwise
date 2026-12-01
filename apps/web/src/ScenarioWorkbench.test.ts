import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, expect, test, vi } from 'vitest';
import ScenarioWorkbench from './ScenarioWorkbench.svelte';
import { DEFAULT_SETTINGS } from './scenario-adapter.js';
import { defaultSimulationDraft, type SandboxDocument } from './sandbox-persistence.js';

afterEach(cleanup);

const sandbox: SandboxDocument = {
  format: 'archwise-sandbox',
  version: 1,
  projectSignature: 'sig',
  nodes: [
    { id: 'sandbox-1', label: 'Gateway', kind: 'service', x: 0, y: 0 },
    { id: 'sandbox-2', label: 'Store', kind: 'database', x: 0, y: 0 },
  ],
  connections: [{ source: 'sandbox-1', target: 'sandbox-2', intent: 'DB' }],
  draft: { ...defaultSimulationDraft(), inputRps: 150, capacities: { 'sandbox-2': 100 } },
};

test('results name their basis, and defaults read as estimated from defaults', () => {
  render(ScenarioWorkbench, { document: sandbox, settings: DEFAULT_SETTINGS, onSettings: vi.fn() });
  const table = screen.getByRole('table', { name: 'Results (estimates)' });
  expect(within(table).getAllByText('estimated from defaults').length).toBeGreaterThan(0);
  expect(screen.getByText(/not measurements, forecasts or guarantees/)).toBeTruthy();
  expect(screen.getByRole('list', { name: 'Warnings for this Sandbox' }).textContent).toMatch(
    /Gateway drops 50 requests\/s/,
  );
});

test('a template adds a column and its own warnings', async () => {
  render(ScenarioWorkbench, { document: sandbox, settings: DEFAULT_SETTINGS, onSettings: vi.fn() });
  await fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'growth-10x' } });
  expect(screen.getByRole('columnheader', { name: '10× traffic growth' })).toBeTruthy();
  expect(screen.getByRole('list', { name: 'Warnings for 10× traffic growth' })).toBeTruthy();
});

test('marking a value measured stores its provenance', async () => {
  const onSettings = vi.fn();
  render(ScenarioWorkbench, { document: sandbox, settings: DEFAULT_SETTINGS, onSettings });
  await fireEvent.change(screen.getByLabelText('Incoming traffic is'), {
    target: { value: 'measured' },
  });
  expect(onSettings).toHaveBeenCalledWith(
    expect.objectContaining({ provenance: { incomingRps: 'measured' } }),
  );
});

test('a value the Sandbox does not state reads unknown, with no provenance to pick', async () => {
  render(ScenarioWorkbench, { document: sandbox, settings: DEFAULT_SETTINGS, onSettings: vi.fn() });
  await fireEvent.click(screen.getByText('Inputs and where they come from'));
  expect(screen.getAllByText(/Latency: unknown \(default\)/).length).toBe(2);
  expect(screen.getByLabelText('Capacity is')).toBeTruthy();
  expect(screen.getByText('Retry attempts: unknown (default 1)')).toBeTruthy();
  expect(screen.getByLabelText<HTMLSelectElement>('Incoming traffic is').value).toBe('unknown');
});

test('results naming a home folder are not exported', async () => {
  render(ScenarioWorkbench, {
    document: {
      ...sandbox,
      nodes: [{ ...sandbox.nodes[0]!, label: '/Users/alex/gateway' }, sandbox.nodes[1]!],
    },
    settings: DEFAULT_SETTINGS,
    onSettings: vi.fn(),
  });
  await fireEvent.click(screen.getByRole('button', { name: 'Export results' }));
  expect(screen.getByRole('alert').textContent).toMatch(/home folder or a credential/);
});
