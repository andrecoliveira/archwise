<script lang="ts">
  import type { TimelineEntry } from './timeline-client.js';
  import RevisionChip from './RevisionChip.svelte';
  import type { AutosaveStatus } from './autosave.js';
  import type { Chip } from './scan-status.js';
  import type { ScanSummaryView } from './scan-summary.js';
  import type { StudioMode } from './studio-mode.js';
  import type { Theme } from './theme.js';
  import type { NodeStyle } from './node-style.js';

  let {
    workspace,
    chip,
    scan,
    changesText = null,
    timeline = [],
    mode = $bindable<StudioMode>('explore'),
    search = $bindable(''),
    searchInput = $bindable<HTMLInputElement | null>(null),
    theme,
    onToggleTheme,
    saveStatus,
    onRetrySave,
    storeEnabled,
    sessionsOpen = $bindable(false),
    nodeStyle = $bindable<NodeStyle>('cards'),
  }: {
    workspace: string;
    chip: Chip;
    scan: ScanSummaryView | null;
    /** "Since the previous revision: …", or null. */
    changesText?: string | null;
    timeline?: readonly TimelineEntry[];
    mode: StudioMode;
    search: string;
    searchInput?: HTMLInputElement | null;
    theme: Theme;
    onToggleTheme: () => void;
    saveStatus: AutosaveStatus;
    onRetrySave: () => void;
    storeEnabled: boolean;
    sessionsOpen: boolean;
    nodeStyle?: NodeStyle;
  } = $props();

  const otherTheme = $derived(theme === 'dark' ? 'light' : 'dark');
</script>

<header class="topbar">
  <div class="topbar-brand">
    <svg viewBox="0 0 32 32" aria-hidden="true" class="topbar-logo">
      <path d="M16 3 28 10v12L16 29 4 22V10Z" fill="var(--accent)" stroke="var(--stroke)" stroke-width="1.8" stroke-linejoin="round" />
      <path d="M16 16 28 10M16 16 4 10M16 16v13" stroke="var(--stroke)" stroke-width="1.8" />
    </svg>
    <strong>Archwise</strong>
    <span class="topbar-workspace" title={workspace}>/ <span>{workspace}</span></span>
  </div>
  <RevisionChip {chip} {scan} {changesText} {timeline} />
  <div class="topbar-modes" role="group" aria-label="Studio mode">
    <button type="button" aria-pressed={mode === 'explore'} onclick={() => (mode = 'explore')}>Explore</button>
    <button type="button" aria-pressed={mode === 'sandbox'} onclick={() => (mode = 'sandbox')}>Sandbox</button>
  </div>
  <div class="topbar-modes topbar-style" role="group" aria-label="Node style">
    <button type="button" aria-pressed={nodeStyle === 'pieces'} onclick={() => (nodeStyle = 'pieces')}>Pieces</button>
    <button type="button" aria-pressed={nodeStyle === 'cards'} onclick={() => (nodeStyle = 'cards')}>Cards</button>
  </div>
  <div class="topbar-spacer"></div>
  {#if mode === 'explore'}
    <input class="topbar-search" type="search" bind:value={search} bind:this={searchInput}
      placeholder="Find component…  /" aria-label="Find component" aria-keyshortcuts="/ Control+K Meta+K" />
  {/if}
  <span class="save-indicator" data-state={saveStatus.state} role="status" aria-live="polite" title={saveStatus.message}>{saveStatus.message}</span>
  {#if saveStatus.state === 'unsaved' && !saveStatus.message.includes('Reload')}
    <button type="button" onclick={onRetrySave}>Retry</button>
  {/if}
  {#if storeEnabled}
    <button type="button" onclick={() => (sessionsOpen = !sessionsOpen)} aria-expanded={sessionsOpen}>Sessions</button>
  {/if}
  <button type="button" class="topbar-theme" onclick={onToggleTheme} aria-label={`Switch to ${otherTheme} theme`}
    title={`Switch to ${otherTheme} theme`}>◐</button>
</header>
