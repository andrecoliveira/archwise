/*
 * What the last rescan changed (Phase 6a, spec 2026-11-30 §5): `/api/v1/changes` lists the ids
 * added, removed and changed against the previous revision; null before there is one.
 */

export interface ChangeTotals {
  readonly added: number;
  readonly removed: number;
  readonly changed: number;
}

export interface GraphChanges {
  readonly added: { readonly nodes: readonly string[]; readonly edges: readonly string[] };
  readonly removed: { readonly nodes: readonly string[]; readonly edges: readonly string[] };
  readonly changed: { readonly nodes: readonly string[]; readonly edges: readonly string[] };
  readonly totals: ChangeTotals;
}

type Shape = Record<string, unknown>;
const isRecord = (value: unknown): value is Shape =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;
const isIds = (value: unknown): boolean =>
  isRecord(value) &&
  [value.nodes, value.edges].every(
    (list) => Array.isArray(list) && list.every((id) => typeof id === 'string'),
  );

export function isChangeTotals(value: unknown): value is ChangeTotals {
  return (
    isRecord(value) && isCount(value.added) && isCount(value.removed) && isCount(value.changed)
  );
}

export function isGraphChanges(value: unknown): value is GraphChanges {
  return (
    isRecord(value) &&
    isIds(value.added) &&
    isIds(value.removed) &&
    isIds(value.changed) &&
    isChangeTotals(value.totals)
  );
}

/**
 * The changes of the graph now served, or null (none known, older server, or an error). With
 * `graphNumber`, changes that belong to another live graph are null too.
 */
export async function fetchChanges(
  signal?: AbortSignal,
  graphNumber?: number,
): Promise<GraphChanges | null> {
  try {
    const response = await fetch('/api/v1/changes', {
      credentials: 'same-origin',
      ...(signal ? { signal } : {}),
    });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok || !isRecord(body)) return null;
    if (graphNumber !== undefined && body.number !== graphNumber) return null;
    return isGraphChanges(body.changes) ? body.changes : null;
  } catch {
    return null;
  }
}

/** Components to mark on the canvas: added or changed in the last rescan. */
export function markedComponents(changes: GraphChanges | null): ReadonlySet<string> {
  return new Set(changes === null ? [] : [...changes.added.nodes, ...changes.changed.nodes]);
}

/** "Since the previous revision: 2 added, 1 changed, 0 removed." */
export function changesLine(changes: GraphChanges | null): string | null {
  if (changes === null) return null;
  const { added, changed, removed } = changes.totals;
  if (added + changed + removed === 0) return 'No changes since the previous revision.';
  return `Since the previous revision: ${added} added, ${changed} changed, ${removed} removed.`;
}
