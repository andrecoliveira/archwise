<script lang="ts">
  /*
   * The System view's note on connections that libraries state (spec 2026-11-24 §5.1): they are
   * not lifted onto services, so the note lists them and offers All packages, where they are drawn.
   */
  let { connections, onShowAll }: { connections: readonly string[]; onShowAll: () => void } = $props();
  const summary = $derived(
    connections.length === 1
      ? '1 connection lives in a library'
      : `${connections.length.toLocaleString('en-US')} connections live in libraries`,
  );
</script>

{#if connections.length > 0}
  <details class="view-notice library-note">
    <summary>{summary}</summary>
    <ul>
      {#each connections as text, i (i)}<li>{text}</li>{/each}
    </ul>
    <button type="button" onclick={onShowAll}>All packages</button>
  </details>
{/if}
