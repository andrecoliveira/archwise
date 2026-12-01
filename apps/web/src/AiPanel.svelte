<script lang="ts">
  import { describeOperation, type SandboxOperation } from '@archwise/domain';
  import { parseProposals, type DataCategory } from '@archwise/ai';
  import {
    AiRequestError,
    aiAsk,
    aiConsent,
    aiDisable,
    aiPreview,
    type AiPreview,
    type AiStatus,
    type BrowserContext,
  } from './ai-client.js';

  /*
   * Optional AI (Phase 9b): pick the data, preview the exact text, consent, ask. The answer is
   * untrusted text; its proposals apply only on Accept, one at a time, through the Sandbox log.
   */
  let {
    status,
    context,
    check,
    onAccept,
    onStatus,
  }: {
    status: AiStatus;
    /** The browser's part of the context, read when previewing. */
    context: () => BrowserContext;
    /** Null when the operation applies to the current Sandbox; otherwise why not. */
    check: (operation: SandboxOperation) => string | null;
    onAccept: (operation: SandboxOperation) => boolean;
    onStatus: (next: AiStatus) => void;
  } = $props();

  let chosen = $state<DataCategory[]>(['sandbox']);
  let message = $state('');
  let preview = $state<AiPreview | null>(null);
  let consentTicked = $state(false);
  let answer = $state('');
  let error = $state('');
  let busy = $state(false);
  let controller = $state.raw<AbortController | null>(null);
  let proposals = $state<{ operation: SandboxOperation; state: 'open' | 'accepted' | 'rejected' }[]>([]);
  let invalidCount = $state(0);

  const provider = $derived(status.provider!);
  const covered = $derived(preview !== null && preview.categories.every((c) => status.consents.includes(c)));
  const prose = $derived(parseProposals(answer).prose);

  function toggle(category: DataCategory, on: boolean): void {
    chosen = on ? [...chosen, category] : chosen.filter((item) => item !== category);
    preview = null; // a changed choice needs a new preview
  }

  async function showPreview(): Promise<void> {
    error = '';
    busy = true;
    try {
      preview = await aiPreview(chosen, context());
      consentTicked = false;
    } catch (failure) {
      error = failure instanceof Error ? failure.message : 'The preview failed.';
    } finally {
      busy = false;
    }
  }

  async function send(): Promise<void> {
    if (!preview) return;
    error = '';
    answer = '';
    proposals = [];
    invalidCount = 0;
    busy = true;
    controller = new AbortController();
    try {
      if (!covered) {
        await aiConsent(provider.id, preview.categories);
        onStatus({ ...status, consents: [...new Set([...status.consents, ...preview.categories])] });
      }
      const text = await aiAsk(preview.hash, message, (partial) => (answer = partial), controller.signal);
      const parsed = parseProposals(text);
      proposals = parsed.operations.map((operation) => ({ operation, state: 'open' as const }));
      invalidCount = parsed.invalid.length;
    } catch (failure) {
      error =
        failure instanceof AiRequestError || failure instanceof Error
          ? failure.name === 'AbortError'
            ? 'The request was cancelled. Nothing was changed.'
            : failure.message
          : 'The AI request failed. Nothing was changed.';
      if (failure instanceof AiRequestError && failure.kind === 'stale-preview') preview = null;
    } finally {
      busy = false;
      controller = null;
    }
  }

  function accept(index: number): void {
    const item = proposals[index]!;
    if (onAccept(item.operation)) proposals[index] = { ...item, state: 'accepted' };
  }

  async function disable(): Promise<void> {
    controller?.abort();
    try {
      await aiDisable();
      onStatus({ ...status, disabled: true, consents: [] });
      preview = null;
    } catch (failure) {
      error = failure instanceof Error ? failure.message : 'AI could not be turned off.';
    }
  }
</script>

<section class="ai-panel" aria-label="AI assistant">
  {#if status.disabled}
    <p>AI is turned off for this session. The offline interviewer still works.</p>
  {:else}
    <p class="ai-provider">
      {provider.displayName} · {provider.model} ·
      {#if provider.kind === 'remote'}<strong>remote: what you send leaves this computer</strong>{:else}local{/if}
    </p>
    <fieldset class="ai-categories">
      <legend>Data to include</legend>
      {#each status.categories as category (category.id)}
        <label>
          <input type="checkbox" checked={chosen.includes(category.id)}
            onchange={(event) => toggle(category.id, (event.currentTarget as HTMLInputElement).checked)} />
          {category.label}
        </label>
      {/each}
      <p class="ai-note">Source code and code excerpts are never sent.</p>
    </fieldset>
    <label>Your question
      <textarea bind:value={message} rows="3" maxlength="4000"></textarea>
    </label>
    <div class="ai-actions">
      <button type="button" onclick={showPreview} disabled={busy || chosen.length === 0}>Preview what will be sent</button>
    </div>
    {#if preview}
      <div class="ai-preview" aria-label="Preview of what will be sent" role="region">
        <p>
          {preview.characters.toLocaleString()} characters (about {preview.tokens.toLocaleString()} tokens) ·
          {preview.items.map((item) => `${item.count} ${item.category}`).join(', ') || 'nothing'}
          {#if preview.omitted > 0} · {preview.omitted} lines left out (over budget or sensitive){/if}
        </p>
        <pre>{preview.text || '(empty)'}</pre>
        {#if !covered}
          <label>
            <input type="checkbox" bind:checked={consentTicked} />
            Send {preview.categories.join(', ') || 'this'} to {provider.displayName} for this session
          </label>
        {/if}
        <div class="ai-actions">
          <button type="button" onclick={send}
            disabled={busy || message.trim().length === 0 || (!covered && !consentTicked)}>Send</button>
          {#if busy && controller}<button type="button" onclick={() => controller?.abort()}>Cancel</button>{/if}
        </div>
      </div>
    {/if}
    {#if error}<p role="alert">{error}</p>{/if}
    {#if answer}
      <article class="ai-answer" aria-label="Model output">
        <p class="ai-label">Model output — not verified</p>
        <p class="ai-text">{prose}</p>
      </article>
    {/if}
    {#if proposals.length > 0 || invalidCount > 0}
      <ul class="ai-proposals" aria-label="Proposed changes">
        {#each proposals as item, i (i)}
          {@const problem = item.state === 'open' ? check(item.operation) : null}
          <li>
            <span>{describeOperation(item.operation)}</span>
            {#if item.state === 'accepted'}
              <span>Accepted</span>
            {:else if item.state === 'rejected'}
              <span>Rejected</span>
            {:else if problem}
              <span>Does not apply: {problem}</span>
            {:else}
              <button type="button" onclick={() => accept(i)}>Accept</button>
              <button type="button" onclick={() => (proposals[i] = { ...item, state: 'rejected' })}>Reject</button>
            {/if}
          </li>
        {/each}
      </ul>
      {#if invalidCount > 0}<p>{invalidCount} proposals were not valid Sandbox changes and were ignored.</p>{/if}
    {/if}
    <button type="button" onclick={disable}>Turn off AI for this session</button>
  {/if}
</section>
