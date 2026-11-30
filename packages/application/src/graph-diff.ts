import type { ArchitectureGraph } from './architecture.js';

/*
 * How a rescan changed the view (spec 2026-11-30 §5): ids added, removed and changed, for nodes
 * and edges. An item changed when anything but its served-only excerpt keys differs.
 */

/** Ids listed per category; totals stay exact. */
export const MAX_CHANGE_IDS = 500;

export interface ChangeIds {
  readonly nodes: readonly string[];
  readonly edges: readonly string[];
}

export interface GraphChanges {
  readonly added: ChangeIds;
  readonly removed: ChangeIds;
  readonly changed: ChangeIds;
  readonly totals: { readonly added: number; readonly removed: number; readonly changed: number };
}

/** JSON of an item without `excerptId`, which changes with every served scan. */
const comparable = (item: unknown): string =>
  JSON.stringify(item, (key, value: unknown) => (key === 'excerptId' ? undefined : value));

function compare<T extends { readonly id: string }>(
  previous: readonly T[],
  next: readonly T[],
): { added: string[]; removed: string[]; changed: string[] } {
  const before = new Map(previous.map((item) => [item.id, item]));
  const after = new Set(next.map((item) => item.id));
  const added: string[] = [];
  const changed: string[] = [];
  for (const item of next) {
    const old = before.get(item.id);
    if (old === undefined) added.push(item.id);
    else if (comparable(old) !== comparable(item)) changed.push(item.id);
  }
  const removed = previous.filter((item) => !after.has(item.id)).map((item) => item.id);
  return { added, removed, changed };
}

/** Compares two views by id; a missing previous view makes everything added. */
export function diffGraphs(
  previous: ArchitectureGraph | null,
  next: ArchitectureGraph,
): GraphChanges {
  const nodes = compare(previous?.nodes ?? [], next.nodes);
  const edges = compare(previous?.edges ?? [], next.edges);
  const ids = (kind: 'added' | 'removed' | 'changed'): ChangeIds => {
    const nodeIds = nodes[kind].slice(0, MAX_CHANGE_IDS);
    return {
      nodes: nodeIds,
      edges: edges[kind].slice(0, MAX_CHANGE_IDS - nodeIds.length),
    };
  };
  return {
    added: ids('added'),
    removed: ids('removed'),
    changed: ids('changed'),
    totals: {
      added: nodes.added.length + edges.added.length,
      removed: nodes.removed.length + edges.removed.length,
      changed: nodes.changed.length + edges.changed.length,
    },
  };
}
