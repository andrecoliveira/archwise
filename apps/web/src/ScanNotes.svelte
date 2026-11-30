<script lang="ts">
  import { GROUP_LIST_LIMIT, type ScanNotesView } from './scan-notes.js';

  let { view }: { view: ScanNotesView } = $props();
  const empty = $derived(view.gaps.length === 0 && view.notes.length === 0);
</script>

<section class="scan-notes" aria-label="Scan notes">
  <h2 id="scan-notes-heading" tabindex="-1">Scan notes</h2>
  <p class="scan-notes-headline">{view.headline}</p>
  {#if !empty}
    <ul>
      {#each view.gaps as gap, i (i)}
        {#if gap.files}
          <li>
            <details class="gap-group">
              <summary>{gap.path} — not analyzed: {gap.reason}</summary>
              <ul>
                {#each gap.files.slice(0, GROUP_LIST_LIMIT) as file, j (j)}<li><code title={file}>{file}</code></li>{/each}
                {#if gap.files.length > GROUP_LIST_LIMIT}<li>…and {(gap.files.length - GROUP_LIST_LIMIT).toLocaleString('en-US')} more</li>{/if}
              </ul>
            </details>
          </li>
        {:else}
          <li><code title={gap.path}>{gap.path}</code> <span>— not analyzed: {gap.reason}</span></li>
        {/if}
      {/each}
      {#each view.notes as note, i (i)}
        <li>{note}</li>
      {/each}
    </ul>
  {/if}
</section>
