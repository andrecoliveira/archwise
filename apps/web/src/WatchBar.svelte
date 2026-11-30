<script lang="ts">
  import { sendWatchControl, watchLine, type WatchStatus } from './live-scan.js';

  /** Watch mode (Phase 6b): what it is doing, pause or resume, and rescans. */
  let { watch, rescanning = false }: { watch: WatchStatus; rescanning?: boolean } = $props();
  let refused = $state<string | null>(null);

  async function send(action: { paused: boolean } | { fresh: boolean }): Promise<void> {
    refused = null;
    if (!(await sendWatchControl(action))) {
      refused = 'paused' in action ? 'Archwise could not change watching.' : 'A scan is already running.';
    }
  }
</script>

<section class="watch-bar" aria-label="Watch mode" data-state={watch.state}>
  <span class="watch-state" role="status">{watchLine(watch)}</span>
  {#if watch.state !== 'stopped'}
    <button type="button" onclick={() => void send({ paused: watch.state !== 'paused' })}>
      {watch.state === 'paused' ? 'Resume watching' : 'Pause watching'}
    </button>
  {/if}
  <button type="button" disabled={rescanning} onclick={() => void send({ fresh: false })}>Rescan</button>
  <button type="button" disabled={rescanning} title="Reanalyze every file, ignoring cached results"
    onclick={() => void send({ fresh: true })}>Clean rescan</button>
  {#if refused}<span class="watch-refused" role="alert">{refused}</span>{/if}
</section>
