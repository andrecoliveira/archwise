<script lang="ts">
  import {
    MODEL_VERSION,
    TEMPLATE_IDS,
    TEMPLATE_LABELS,
    applyTemplate,
    simulate,
    type Input,
    type Provenance,
    type SimulationEnvelope,
    type TemplateId,
  } from '@archwise/simulator';
  import { containsHomePath, containsSecretPattern } from '@archwise/domain';
  import { canScaleComponent } from './replica-model.js';
  import {
    basisLabel,
    isStated,
    toScenario,
    type ExtraField,
    type SimulationSettings,
  } from './scenario-adapter.js';
  import type { SandboxDocument } from './sandbox-persistence.js';

  /** Phase 8b: the scenario model, its inputs with provenance, and the results it supports. */
  let {
    document: sandbox,
    settings,
    onSettings,
  }: {
    document: SandboxDocument;
    settings: SimulationSettings;
    onSettings: (next: SimulationSettings) => void;
  } = $props();

  let template = $state<TemplateId>('baseline');
  let target = $state('');
  let region = $state('');
  let exportError = $state('');
  // A new template, or a target that is gone, starts the choice again.
  $effect(() => {
    void template;
    target = '';
    region = '';
  });
  $effect(() => {
    if (target && !sandbox.nodes.some((node) => node.id === target)) target = '';
  });

  const scenario = $derived(toScenario(sandbox, settings));
  const run = (build: () => ReturnType<typeof toScenario>): { envelope: SimulationEnvelope | null; error: string | null } => {
    try {
      const value = build();
      return value ? { envelope: simulate(value), error: null } : { envelope: null, error: null };
    } catch (error) {
      return { envelope: null, error: error instanceof Error ? error.message : 'This scenario cannot be simulated.' };
    }
  };
  const current = $derived(run(() => scenario));
  const variant = $derived(
    template === 'baseline' || !scenario
      ? null
      : run(() => applyTemplate(scenario, template, { target, region })),
  );
  const regions = $derived([...new Set(sandbox.nodes.map((node) => settings.components[node.id]?.region ?? '').filter(Boolean))]);

  const PROVENANCE_OPTIONS: Provenance[] = ['measured', 'estimated', 'assumed'];
  const EXTRA_LABELS: Record<ExtraField, string> = {
    availability: 'Availability (0–1)',
    latencySpread: 'Latency spread σ',
    unitCost: 'Unit cost',
    drainRps: 'Drain rate (msg/s)',
  };

  function setExtra(id: string, field: ExtraField, raw: string, provenance: Provenance): void {
    const entry = { ...(settings.components[id] ?? {}) };
    const value = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(value)) delete entry[field];
    else entry[field] = { value, provenance };
    onSettings({ ...settings, components: { ...settings.components, [id]: entry } });
  }
  function setRegion(id: string, value: string): void {
    const entry = { ...(settings.components[id] ?? {}), region: value.slice(0, 40) };
    onSettings({ ...settings, components: { ...settings.components, [id]: entry } });
  }
  function setProvenance(key: string, provenance: Provenance): void {
    onSettings({ ...settings, provenance: { ...settings.provenance, [key]: provenance } });
  }
  function setRetryProvenance(field: 'attempts' | 'failureRate', provenance: Provenance): void {
    const input = settings.retry[field];
    onSettings({ ...settings, retry: { ...settings.retry, [field]: { ...input, provenance } } });
  }
  function setRetry(field: 'attempts' | 'failureRate', raw: string, provenance: Provenance): void {
    const value = Number(raw);
    const fallback = field === 'attempts' ? 1 : 0;
    const input: Input =
      raw.trim() === '' || !Number.isFinite(value) ? { value: fallback, provenance: 'unknown' } : { value, provenance };
    onSettings({ ...settings, retry: { ...settings.retry, [field]: input } });
  }
  function setSeed(raw: string): void {
    const value = Number(raw);
    if (Number.isInteger(value) && value >= 0 && value <= 0xffffffff) onSettings({ ...settings, seed: value });
  }

  const ms = (value: number): string => `${value.toLocaleString('en-US', { maximumFractionDigits: 1 })} ms`;
  const rps = (value: number): string => `${value.toLocaleString('en-US', { maximumFractionDigits: 1 })}/s`;
  const percent = (value: number): string => `${(value * 100).toLocaleString('en-US', { maximumFractionDigits: 4 })} %`;
  const rows = (envelope: SimulationEnvelope) => {
    const { results, basis } = envelope;
    const backlog = results.queues.reduce((sum, queue) => sum + queue.backlogPerMinute, 0);
    return [
      { label: 'Served', value: rps(results.servedRps), basis: basis.throughput },
      { label: 'Dropped', value: rps(results.droppedRps), basis: basis.throughput },
      { label: 'Latency p50', value: results.latencyMs ? ms(results.latencyMs.p50) : 'unavailable', basis: basis.latency },
      { label: 'Latency p95', value: results.latencyMs ? ms(results.latencyMs.p95) : 'unavailable', basis: basis.latency },
      { label: 'Latency p99', value: results.latencyMs ? ms(results.latencyMs.p99) : 'unavailable', basis: basis.latency },
      { label: 'Availability', value: percent(results.availability), basis: basis.availability },
      { label: 'Queue backlog', value: `${backlog.toLocaleString('en-US')} /min`, basis: basis.queues },
      { label: 'Relative cost', value: results.cost.toLocaleString('en-US'), basis: basis.cost },
    ];
  };

  function exportResults(): void {
    if (!scenario || !current.envelope) return;
    exportError = '';
    const variantScenario = variant?.envelope ? applyTemplate(scenario, template, { target, region }) : null;
    const text = JSON.stringify(
      {
        format: 'archwise-simulation-results',
        version: 1,
        note: 'Estimates for comparing designs; not measurements, forecasts or guarantees.',
        scenario,
        envelope: current.envelope,
        ...(variantScenario && variant?.envelope
          ? { template: { id: template, scenario: variantScenario, envelope: variant.envelope } }
          : {}),
      },
      null,
      2,
    );
    // Like the Sandbox export: never write a home folder or a credential into a shared file.
    if (containsHomePath(text) || containsSecretPattern(text)) {
      exportError = 'A name or region mentions a home folder or a credential, so the results were not exported.';
      return;
    }
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const anchor = globalThis.document.createElement('a');
    anchor.href = url;
    anchor.download = 'archwise-simulation.json';
    globalThis.document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
</script>

<section class="scenario-workbench" aria-label="Scenario model">
  <h3>Scenario model · {MODEL_VERSION}</h3>
  {#if !scenario}
    <p>Add proposed components to simulate them.</p>
  {:else}
    <div class="scenario-controls">
      <label>Template
        <select bind:value={template}>
          {#each TEMPLATE_IDS as id (id)}<option value={id}>{TEMPLATE_LABELS[id]}</option>{/each}
        </select>
      </label>
      {#if template === 'dependency-latency' || template === 'service-failure'}
        <label>Component
          <select bind:value={target}>
            <option value="">Choose…</option>
            {#each sandbox.nodes as node (node.id)}<option value={node.id}>{node.label}</option>{/each}
          </select>
        </label>
      {/if}
      {#if template === 'regional-outage'}
        <label>Region
          <select bind:value={region}>
            <option value="">Choose…</option>
            {#each regions as name (name)}<option value={name}>{name}</option>{/each}
          </select>
        </label>
      {/if}
      <label>Seed <input type="number" min="0" step="1" value={settings.seed} onchange={(event) => setSeed((event.currentTarget as HTMLInputElement).value)} /></label>
      <label>Retry attempts
        <input type="number" min="1" max="5" step="1" value={settings.retry.attempts.provenance === 'unknown' ? '' : settings.retry.attempts.value}
          onchange={(event) => setRetry('attempts', (event.currentTarget as HTMLInputElement).value, settings.retry.attempts.provenance === 'unknown' ? 'assumed' : settings.retry.attempts.provenance)} />
      </label>
      <label>Failure rate
        <input type="number" min="0" max="1" step="0.01" value={settings.retry.failureRate.provenance === 'unknown' ? '' : settings.retry.failureRate.value}
          onchange={(event) => setRetry('failureRate', (event.currentTarget as HTMLInputElement).value, settings.retry.failureRate.provenance === 'unknown' ? 'assumed' : settings.retry.failureRate.provenance)} />
      </label>
    </div>

    <details class="scenario-inputs">
      <summary>Inputs and where they come from</summary>
      <p>An empty value is <strong>unknown</strong>: the model uses a default and lists it as missing. Mark each value measured, estimated or assumed.</p>
      <label>Incoming traffic is
        <select value={settings.provenance.incomingRps ?? 'unknown'} onchange={(event) => setProvenance('incomingRps', (event.currentTarget as HTMLSelectElement).value as Provenance)}>
          <option value="unknown">unknown</option>
          {#each PROVENANCE_OPTIONS as option (option)}<option value={option}>{option}</option>{/each}
        </select>
      </label>
      {#each [['attempts', 'Retry attempts'], ['failureRate', 'Failure rate']] as [field, name] (field)}
        {@const input = settings.retry[field as 'attempts' | 'failureRate']}
        {#if input.provenance === 'unknown'}
          <p>{name}: unknown (default {input.value})</p>
        {:else}
          <label>{name} is
            <select value={input.provenance} onchange={(event) => setRetryProvenance(field as 'attempts' | 'failureRate', (event.currentTarget as HTMLSelectElement).value as Provenance)}>
              {#each PROVENANCE_OPTIONS as option (option)}<option value={option}>{option}</option>{/each}
            </select>
          </label>
        {/if}
      {/each}
      {#each sandbox.nodes as node (node.id)}
        {@const extra = settings.components[node.id] ?? {}}
        <fieldset class="scenario-component">
          <legend>{node.label}</legend>
          {#each [['capacityRps', 'Capacity'], ...(canScaleComponent(node.kind, node.preset ?? '') ? [['replicas', 'Replicas']] : []), ['baseLatencyMs', 'Latency'], ...(node.kind === 'cache' ? [['cacheHitRate', 'Hit rate']] : [])] as [field, name] (field)}
            {@const key = `${node.id}.${field}`}
            {#if isStated(sandbox, node.id, field!)}
              <label>{name} is
                <select value={settings.provenance[key] ?? 'assumed'} onchange={(event) => setProvenance(key, (event.currentTarget as HTMLSelectElement).value as Provenance)}>
                  {#each PROVENANCE_OPTIONS as option (option)}<option value={option}>{option}</option>{/each}
                </select>
              </label>
            {:else}
              <span class="unknown-input">{name}: unknown (default); set it in the component's properties</span>
            {/if}
          {/each}
          {#each (['availability', 'latencySpread', 'unitCost', ...(node.kind === 'queue' ? ['drainRps'] : [])] as ExtraField[]) as field (field)}
            {@const input = extra[field]}
            <label>{EXTRA_LABELS[field]}
              <input type="number" step="any" value={input ? input.value : ''} placeholder="unknown"
                onchange={(event) => setExtra(node.id, field, (event.currentTarget as HTMLInputElement).value, input?.provenance ?? 'assumed')} />
            </label>
            {#if input}
              <select aria-label={`${EXTRA_LABELS[field]} provenance`} value={input.provenance}
                onchange={(event) => setExtra(node.id, field, String(input.value), (event.currentTarget as HTMLSelectElement).value as Provenance)}>
                {#each PROVENANCE_OPTIONS as option (option)}<option value={option}>{option}</option>{/each}
              </select>
            {/if}
          {/each}
          <label>Region <input maxlength="40" value={extra.region ?? ''} onchange={(event) => setRegion(node.id, (event.currentTarget as HTMLInputElement).value)} /></label>
        </fieldset>
      {/each}
    </details>

    {#if current.error}<p role="alert">{current.error}</p>{/if}
    {#if variant?.error}<p role="alert">{variant.error}</p>{/if}
    {#if current.envelope}
      {@const base = rows(current.envelope)}
      {@const other = variant?.envelope ? rows(variant.envelope) : null}
      <table class="scenario-results">
        <caption>Results (estimates)</caption>
        <thead><tr><th scope="col">Result</th><th scope="col">This Sandbox</th>{#if other}<th scope="col">{TEMPLATE_LABELS[template]}</th>{/if}<th scope="col">Basis</th></tr></thead>
        <tbody>
          {#each base as row, i (row.label)}
            <tr><th scope="row">{row.label}</th><td>{row.value}</td>{#if other}<td>{other[i]!.value}</td>{/if}<td><span class={`basis basis-${row.basis}`}>{basisLabel(row.basis)}</span></td></tr>
          {/each}
        </tbody>
      </table>
      {#each [current.envelope, ...(variant?.envelope ? [variant.envelope] : [])] as envelope, index (index)}
        {#if envelope.warnings.length > 0}
          <ul aria-label={index === 0 ? 'Warnings for this Sandbox' : `Warnings for ${TEMPLATE_LABELS[template]}`} class="scenario-warnings">
            {#each envelope.warnings as warning, i (i)}<li>{warning}</li>{/each}
          </ul>
        {/if}
      {/each}
      {#if current.envelope.sensitivity.length > 0}
        <p>Most sensitive to:
          {#each current.envelope.sensitivity as driver, i (driver.input)}{i > 0 ? '; ' : ''}{driver.input} (+10 % moves {driver.metric} by {driver.changePercent > 0 ? '+' : ''}{driver.changePercent.toFixed(1)} %){/each}
        </p>
      {/if}
      <details>
        <summary>Formulas, assumptions and missing inputs</summary>
        <ul>{#each current.envelope.formulas as formula, i (i)}<li><code>{formula}</code></li>{/each}</ul>
        <ul>{#each current.envelope.assumptions as assumption, i (i)}<li>{assumption}</li>{/each}</ul>
        <p>{current.envelope.missingInputs.length} missing inputs{current.envelope.missingInputs.length > 0 ? `: ${current.envelope.missingInputs.join(', ')}` : '.'}</p>
      </details>
      <button type="button" onclick={exportResults}>Export results</button>
      {#if exportError}<p role="alert">{exportError}</p>{/if}
    {/if}
    <p class="scenario-footer">Estimates for comparing designs: not measurements, forecasts or guarantees.</p>
  {/if}
</section>
