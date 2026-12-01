<script lang="ts">
  import { Handle, Position } from '@xyflow/svelte';
  import { kindLabel, type GraphNode } from './graph-types.js';
  import { confidenceLevel, lineStyle, nodeReasonLine, secondLine } from './claims.js';

  let { data, selected = false }: { data: { node: GraphNode; dimmed?: boolean; changed?: boolean; rejected?: boolean; sandboxOrigin?: 'discovered' | 'removed' | 'changed'; sandboxLabel?: string }; selected?: boolean } = $props();

  const node = $derived(data.node);
  /** Second line: technology, folder and, in multi-root workspaces, the repository. */
  const detail = $derived(secondLine(node));
  const reason = $derived(nodeReasonLine(node));
  const style = $derived(lineStyle(confidenceLevel(node)));
</script>

<!-- The fill says what the component is; the outline style says how sure Archwise is (solid,
     dashed, dotted), and the first reason says why. Only selection uses the accent colour. -->
<div class={`archwise-node discovered-node ${style}`} class:chosen={selected} class:dimmed={data.dimmed} class:rejected={data.rejected} class:sandbox-removed={data.sandboxOrigin === 'removed'} class:inferred={node.confidence === 'inferred'}
  data-kind={node.type} data-confidence={node.confidence}>
  <Handle type="target" position={Position.Left} class="archwise-handle archwise-handle-in" isConnectable={false} />
  <div class="discovered-kind">{kindLabel(node.type)}</div>
  <strong class="discovered-label" title={data.sandboxLabel ?? node.label}>{data.sandboxLabel ?? node.label}</strong>
  {#if detail}<small class="discovered-detail" title={detail}>{detail}</small>{/if}
  {#if reason}<small class="discovered-reason" title={reason}>{reason}</small>{/if}
  {#if data.changed}<span class="changed-tag" title="Added or changed in the last rescan">Changed</span>{/if}
  {#if data.sandboxOrigin === 'removed'}<span class="sandbox-tag">Removed in Sandbox</span>
  {:else if data.sandboxOrigin === 'changed'}<span class="sandbox-tag" title={`Discovered as ${node.label}`}>Renamed in Sandbox</span>{/if}
  <Handle type="source" position={Position.Right} class="archwise-handle archwise-handle-out" isConnectable={false} />
</div>
