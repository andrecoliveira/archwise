<script lang="ts">
  import type { Chip } from './scan-status.js';
  import { timelineLine, type TimelineEntry } from './timeline-client.js';
  import { repositoryLines, skippedLine, type ScanSummaryView } from './scan-summary.js';

  let {
    chip,
    scan,
    changesText = null,
    timeline = [],
  }: {
    chip: Chip;
    scan: ScanSummaryView | null;
    changesText?: string | null;
    timeline?: readonly TimelineEntry[];
  } = $props();
  /** The full text, and why a scan is partial, on hover even when the chip is truncated. */
  const tooltip = $derived(
    chip.reasons.length > 0 ? `${chip.text} — partial because ${chip.reasons.join('; ')}` : chip.text,
  );
</script>

<details class="revision-chip" data-status={chip.status}>
  <summary title={tooltip}>
    <span class="revision-chip-status" aria-hidden="true">{chip.status === 'complete' ? '✓' : chip.status === 'partial' ? '!' : ''}</span>
    {chip.text}
  </summary>
  <div class="revision-chip-panel" role="group" aria-label="Scan details">
    <h2>Scan details</h2>
    {#if chip.reasons.length > 0}
      <p>Partial because:</p>
      <ul>{#each chip.reasons as reason, i (i)}<li>{reason}</li>{/each}</ul>
    {/if}
    {#if changesText}<p class="revision-changes">{changesText}</p>{/if}
    {#if scan}
      <ul>{#each repositoryLines(scan) as line, i (i)}<li>{line}</li>{/each}</ul>
      {#if skippedLine(scan)}<p>{skippedLine(scan)}</p>{/if}
    {:else}
      <p>No scan summary from the local server.</p>
    {/if}
    {#if timeline.length > 0}
      <h3>History</h3>
      <ol class="revision-timeline" aria-label="Revision history">
        {#each timeline as entry (entry.id)}<li>{timelineLine(entry)}</li>{/each}
      </ol>
    {/if}
  </div>
</details>
