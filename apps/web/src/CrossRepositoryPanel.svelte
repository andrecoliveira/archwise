<script lang="ts">
  import {
    attestationKey,
    codeLine,
    statusLine,
    verdictLine,
    type Attestation,
    type CrossRepositorySummary,
  } from './cross-repository.js';
  import type { Graph } from './graph-types.js';

  /** Phase 6c: relations across repositories, why each is held, and what is not drawn. */
  let {
    summary,
    graph,
    attestations,
    orphans,
    canAttest,
    onAttest,
  }: {
    summary: CrossRepositorySummary;
    graph: Graph;
    attestations: ReadonlyMap<string, Attestation>;
    orphans: readonly Attestation[];
    /** False without the local store: attestations cannot be saved. */
    canAttest: boolean;
    onAttest: (kind: 'node' | 'edge', id: string, verdict: 'confirmed' | 'rejected' | null) => void;
  } = $props();

  const labels = $derived(new Map(graph.nodes.map((node) => [node.id, node.label])));
  const edges = $derived(new Map(graph.edges.map((edge) => [edge.id, edge])));
  const label = (id: string | null): string => (id === null ? 'A package name' : (labels.get(id) ?? id));
  const more = (shown: number, total: number): string | null =>
    total > shown ? `and ${(total - shown).toLocaleString('en-US')} more` : null;
  const count = (n: number, one: string, many: string): string =>
    `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
  const heading = $derived(
    `Across repositories · ${count(summary.totals.relations, 'relation', 'relations')}, ${summary.totals.ambiguous} ambiguous, ${summary.totals.unresolved} unresolved`,
  );
</script>

<details class="cross-repo-panel">
  <summary>{heading}</summary>
  <section aria-label="Relations across repositories">
    <h3>Relations</h3>
    {#if summary.relations.length === 0}<p>No relation crosses repositories.</p>{/if}
    <ul>
      {#each summary.relations as relation (relation.edgeId)}
        {@const edge = edges.get(relation.edgeId)}
        {@const attestation = attestations.get(attestationKey('edge', relation.edgeId))}
        <li>
          <strong>{edge ? `${label(edge.source)} → ${label(edge.target)}` : relation.edgeId}</strong>
          <span>{statusLine(relation.status)}</span>
          <small>{relation.reasons.join(', ')}</small>
          {#if verdictLine(attestation)}<em>{verdictLine(attestation)}</em>{/if}
          {#if canAttest}
            <span class="attest-actions">
              {#if attestation?.verdict !== 'confirmed'}
                <button type="button" onclick={() => onAttest('edge', relation.edgeId, 'confirmed')}>Confirm</button>
              {/if}
              {#if attestation?.verdict !== 'rejected'}
                <button type="button" onclick={() => onAttest('edge', relation.edgeId, 'rejected')}>Reject</button>
              {/if}
              {#if attestation}
                <button type="button" onclick={() => onAttest('edge', relation.edgeId, null)}>Clear</button>
              {/if}
            </span>
          {/if}
        </li>
      {/each}
    </ul>
    {#if more(summary.relations.length, summary.totals.relations)}<p>{more(summary.relations.length, summary.totals.relations)}</p>{/if}
  </section>
  {#if summary.ambiguous.length > 0}
    <section aria-label="Ambiguous references">
      <h3>Ambiguous</h3>
      <ul>
        {#each summary.ambiguous as item, i (i)}
          <li>{label(item.sourceId)}: <code>{item.reference}</code> {codeLine(item.code)} ({item.candidates.join(', ')})</li>
        {/each}
      </ul>
      {#if more(summary.ambiguous.length, summary.totals.ambiguous)}<p>{more(summary.ambiguous.length, summary.totals.ambiguous)}</p>{/if}
    </section>
  {/if}
  {#if summary.unresolved.length > 0}
    <section aria-label="Unresolved references">
      <h3>Unresolved</h3>
      <ul>
        {#each summary.unresolved as item, i (i)}
          <li>{label(item.sourceId)}: <code>{item.target}</code> {codeLine(item.code)}</li>
        {/each}
      </ul>
      {#if more(summary.unresolved.length, summary.totals.unresolved)}<p>{more(summary.unresolved.length, summary.totals.unresolved)}</p>{/if}
    </section>
  {/if}
  {#if summary.sharedTopics.length > 0}
    <section aria-label="Shared topics">
      <h3>Topics in several repositories</h3>
      <ul>
        {#each summary.sharedTopics as topic (`${topic.technology}:${topic.name}`)}
          <li><strong>{topic.name}</strong> ({topic.technology}) is used in {topic.topicIds.length} repositories; each keeps its own topic.</li>
        {/each}
      </ul>
    </section>
  {/if}
  {#if orphans.length > 0}
    <section aria-label="Attestations no longer found">
      <h3>No longer found</h3>
      <ul>
        {#each orphans as item (attestationKey(item.subjectKind, item.subjectId))}
          <li>
            <code>{item.subjectId}</code> · {verdictLine(item)}
            {#if canAttest}<button type="button" onclick={() => onAttest(item.subjectKind, item.subjectId, null)}>Remove</button>{/if}
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</details>
