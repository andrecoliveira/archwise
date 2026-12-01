import { compareCodeUnits } from './primitives.js';
import type { SandboxState } from './sandbox-log.js';

/*
 * Comparing a Sandbox with its base (Phase 7c, spec 2026-11-30 sandbox §6): what it adds,
 * removes and renames, which cycles it creates or breaks, which components become or stop
 * being single points of failure, and which relations between repositories it removes. The
 * narrative is built from fixed sentence rules; nothing is written by hand.
 */

export interface CompareNode {
  readonly id: string;
  readonly label: string;
  /** Where reachability starts (frontends and services). */
  readonly entry?: boolean;
  /** The owning repository, for boundary crossings. */
  readonly group?: string | null;
}

export interface CompareEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  /** `contains` never carries traffic or dependency, so it is left out of cycles and paths. */
  readonly type: string;
}

export interface SandboxComparison {
  readonly added: { readonly nodes: readonly string[]; readonly links: number };
  readonly removed: { readonly nodes: readonly string[]; readonly edges: readonly string[] };
  readonly renamed: readonly string[];
  /** Cycles as paths of ids, first id repeated at the end. */
  readonly cycles: {
    readonly introduced: readonly string[][];
    readonly broken: readonly string[][];
  };
  readonly singlePointsOfFailure: {
    readonly introduced: readonly string[];
    readonly resolved: readonly string[];
  };
  /** Relations between repositories: before, after. */
  readonly crossings: { readonly before: number; readonly after: number };
  /** Exact counts; the lists above are capped. */
  readonly totals: {
    readonly added: number;
    readonly removedNodes: number;
    readonly removedEdges: number;
    readonly renamed: number;
  };
}

/** Lists in a comparison and sentences in a narrative are capped. */
export const MAX_COMPARISON_ITEMS = 50;

interface Graph {
  readonly nodes: readonly string[];
  readonly adjacency: ReadonlyMap<string, readonly string[]>;
  readonly entries: readonly string[];
}

const PROPOSED_EDGE = 'proposed';

function graphOf(
  nodes: readonly CompareNode[],
  edges: readonly { source: string; target: string; type: string }[],
  entries: readonly string[],
): Graph {
  const ids = new Set(nodes.map((node) => node.id));
  const adjacency = new Map<string, string[]>(nodes.map((node) => [node.id, []]));
  for (const edge of edges) {
    if (edge.type === 'contains' || !ids.has(edge.source) || !ids.has(edge.target)) continue;
    adjacency.get(edge.source)!.push(edge.target);
  }
  for (const list of adjacency.values()) list.sort(compareCodeUnits);
  return {
    nodes: [...ids].sort(compareCodeUnits),
    adjacency,
    entries: entries.filter((id) => ids.has(id)),
  };
}

/** Strongly connected components with a cycle (two or more members, or a self loop). */
function cyclicComponents(graph: Graph): string[][] {
  // Iterative Tarjan, so a long chain never overflows the stack.
  let index = 0;
  const indexOf = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const result: string[][] = [];
  for (const start of graph.nodes) {
    if (indexOf.has(start)) continue;
    const work: { id: string; next: number }[] = [{ id: start, next: 0 }];
    indexOf.set(start, index);
    low.set(start, index++);
    stack.push(start);
    onStack.add(start);
    while (work.length > 0) {
      const frame = work[work.length - 1]!;
      const neighbours = graph.adjacency.get(frame.id) ?? [];
      if (frame.next < neighbours.length) {
        const to = neighbours[frame.next++]!;
        if (!indexOf.has(to)) {
          indexOf.set(to, index);
          low.set(to, index++);
          stack.push(to);
          onStack.add(to);
          work.push({ id: to, next: 0 });
        } else if (onStack.has(to)) {
          low.set(frame.id, Math.min(low.get(frame.id)!, indexOf.get(to)!));
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent) low.set(parent.id, Math.min(low.get(parent.id)!, low.get(frame.id)!));
      if (low.get(frame.id) === indexOf.get(frame.id)) {
        const members: string[] = [];
        let member: string;
        do {
          member = stack.pop()!;
          onStack.delete(member);
          members.push(member);
        } while (member !== frame.id);
        const selfLoop = (graph.adjacency.get(frame.id) ?? []).includes(frame.id);
        if (members.length > 1 || selfLoop) result.push(members.sort(compareCodeUnits));
      }
    }
  }
  return result;
}

/** One concrete cycle through the component's smallest member, as a path. */
function cyclePath(graph: Graph, members: readonly string[]): string[] {
  const inside = new Set(members);
  const start = members[0]!;
  const previous = new Map<string, string>();
  const queue = [start];
  const seen = new Set([start]);
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const to of graph.adjacency.get(current) ?? []) {
      if (!inside.has(to)) continue;
      if (to === start) {
        const path = [start];
        for (let at = current; at !== start; at = previous.get(at)!) path.splice(1, 0, at);
        return [...path, start];
      }
      if (!seen.has(to)) {
        seen.add(to);
        previous.set(to, current);
        queue.push(to);
      }
    }
  }
  return [start, start];
}

/**
 * Nodes that dominate another node reachable from some entry: every path from that entry to it
 * passes through them, so losing one cuts the entry off (Cooper, Harvey and Kennedy).
 */
function singlePointsOfFailure(graph: Graph): Set<string> {
  // One pass from a virtual root linked to every entry: a node is a single point of failure when
  // every path from the entries to some other node passes through it.
  const ROOT = '\u0000root';
  const successors = (id: string): readonly string[] =>
    id === ROOT ? graph.entries : (graph.adjacency.get(id) ?? []);
  const order: string[] = [];
  const seen = new Set<string>([ROOT]);
  const work: { id: string; next: number }[] = [{ id: ROOT, next: 0 }];
  while (work.length > 0) {
    const frame = work[work.length - 1]!;
    const neighbours = successors(frame.id);
    if (frame.next < neighbours.length) {
      const to = neighbours[frame.next++]!;
      if (!seen.has(to)) {
        seen.add(to);
        work.push({ id: to, next: 0 });
      }
      continue;
    }
    order.push(frame.id);
    work.pop();
  }
  const postorder = new Map(order.map((id, position) => [id, position]));
  const reversePostorder = [...order].reverse();
  const predecessors = new Map<string, string[]>();
  for (const from of order) {
    for (const to of successors(from)) {
      if (postorder.has(to)) (predecessors.get(to) ?? predecessors.set(to, []).get(to)!).push(from);
    }
  }
  const idom = new Map<string, string>([[ROOT, ROOT]]);
  const intersect = (a: string, b: string): string => {
    while (a !== b) {
      while (postorder.get(a)! < postorder.get(b)!) a = idom.get(a)!;
      while (postorder.get(b)! < postorder.get(a)!) b = idom.get(b)!;
    }
    return a;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const node of reversePostorder) {
      if (node === ROOT) continue;
      const processed = (predecessors.get(node) ?? []).filter((p) => idom.has(p));
      if (processed.length === 0) continue;
      let candidate = processed[0]!;
      for (const other of processed.slice(1)) candidate = intersect(candidate, other);
      if (idom.get(node) !== candidate) {
        idom.set(node, candidate);
        changed = true;
      }
    }
  }
  // Entries are where traffic starts, so an entry is never reported as one.
  const entries = new Set(graph.entries);
  const result = new Set<string>();
  for (const [node, dominator] of idom) {
    if (node !== ROOT && dominator !== ROOT && !entries.has(dominator)) result.add(dominator);
  }
  return result;
}

/** Cycles are compared by overlap, so a cycle that shrinks or splits is neither new nor broken. */
const overlaps = (a: readonly string[], others: readonly (readonly string[])[]): boolean =>
  others.some((other) => other.some((id) => a.includes(id)));

const cap = <T>(list: readonly T[]): T[] => list.slice(0, MAX_COMPARISON_ITEMS);

/** Compares the base graph with the Sandbox applied to it. Deterministic; the base is read only. */
export function compareSandbox(
  base: { readonly nodes: readonly CompareNode[]; readonly edges: readonly CompareEdge[] },
  state: SandboxState,
): SandboxComparison {
  const removedNodes = new Set(state.removed.nodes);
  const removedEdgeIds = new Set(state.removed.edges);
  const keptNodes = base.nodes.filter((node) => !removedNodes.has(node.id));
  const keptEdges = base.edges.filter(
    (edge) =>
      !removedEdgeIds.has(edge.id) &&
      !removedNodes.has(edge.source) &&
      !removedNodes.has(edge.target),
  );
  const proposedEntry = state.assumptions.preferredEntryId || state.nodes[0]?.id;
  const proposedNodes: CompareNode[] = state.nodes.map((node) => ({
    id: node.id,
    label: node.label,
    entry: node.id === proposedEntry,
    group: null,
  }));
  const entries = (nodes: readonly CompareNode[]) =>
    nodes.filter((node) => node.entry).map((node) => node.id);
  const before = graphOf(base.nodes, base.edges, entries(base.nodes));
  const afterNodes = [...keptNodes, ...proposedNodes];
  const afterEdges = [
    ...keptEdges,
    ...state.links.map((link) => ({
      source: link.source,
      target: link.target,
      type: PROPOSED_EDGE,
    })),
  ];
  const after = graphOf(afterNodes, afterEdges, entries(afterNodes));

  const cyclesBefore = cyclicComponents(before);
  const cyclesAfter = cyclicComponents(after);
  const spofBefore = singlePointsOfFailure(before);
  const spofAfter = singlePointsOfFailure(after);
  const groupOf = new Map(
    [...base.nodes, ...proposedNodes].map((node) => [node.id, node.group ?? null]),
  );
  const crossing = (edges: readonly { source: string; target: string; type: string }[]): number =>
    edges.filter((edge) => {
      if (edge.type === 'contains') return false;
      const a = groupOf.get(edge.source);
      const b = groupOf.get(edge.target);
      return a != null && b != null && a !== b;
    }).length;

  // `contains` is structure, not a relation the comparison follows, so it is not counted.
  const impliedEdges = base.edges
    .filter(
      (edge) =>
        edge.type !== 'contains' &&
        (removedEdgeIds.has(edge.id) ||
          removedNodes.has(edge.source) ||
          removedNodes.has(edge.target)),
    )
    .map((edge) => edge.id)
    .sort(compareCodeUnits);
  const baseIds = new Set(base.nodes.map((n) => n.id));
  const removedList = [...removedNodes].filter((id) => baseIds.has(id)).sort(compareCodeUnits);
  const renamedList = Object.keys(state.relabelled).sort(compareCodeUnits);
  return {
    added: { nodes: cap(state.nodes.map((node) => node.id)), links: state.links.length },
    removed: {
      nodes: cap(removedList),
      edges: cap(impliedEdges),
    },
    renamed: cap(renamedList),
    totals: {
      added: state.nodes.length,
      removedNodes: removedList.length,
      removedEdges: impliedEdges.length,
      renamed: renamedList.length,
    },
    cycles: {
      introduced: cap(
        cyclesAfter.filter((c) => !overlaps(c, cyclesBefore)).map((c) => cyclePath(after, c)),
      ),
      broken: cap(
        cyclesBefore.filter((c) => !overlaps(c, cyclesAfter)).map((c) => cyclePath(before, c)),
      ),
    },
    singlePointsOfFailure: {
      introduced: cap([...spofAfter].filter((id) => !spofBefore.has(id)).sort(compareCodeUnits)),
      resolved: cap(
        [...spofBefore]
          .filter((id) => !spofAfter.has(id) && !removedNodes.has(id))
          .sort(compareCodeUnits),
      ),
    },
    crossings: { before: crossing(base.edges), after: crossing(afterEdges) },
  };
}

const plural = (count: number, one: string, many: string): string =>
  `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

/** The comparison in sentences, from fixed rules; labels come from `labelOf`. */
export function narrative(
  comparison: SandboxComparison,
  labelOf: (id: string) => string,
): string[] {
  const lines: string[] = [];
  const { added, cycles, singlePointsOfFailure: spof, crossings, totals } = comparison;
  const path = (ids: readonly string[]): string => ids.map(labelOf).join(' → ');
  if (totals.added > 0 || added.links > 0) {
    lines.push(
      `Adds ${plural(totals.added, 'component', 'components')} and ${plural(added.links, 'connection', 'connections')}.`,
    );
  }
  if (totals.removedNodes > 0 || totals.removedEdges > 0) {
    lines.push(
      `Removes ${plural(totals.removedNodes, 'discovered component', 'discovered components')} and ${plural(totals.removedEdges, 'relation', 'relations')}.`,
    );
  }
  if (totals.renamed > 0) {
    lines.push(
      `Renames ${plural(totals.renamed, 'discovered component', 'discovered components')}.`,
    );
  }
  for (const cycle of cycles.introduced.slice(0, 3))
    lines.push(`Introduces a cycle: ${path(cycle)}.`);
  for (const cycle of cycles.broken.slice(0, 3)) lines.push(`Breaks the cycle ${path(cycle)}.`);
  for (const id of spof.introduced.slice(0, 3)) {
    lines.push(
      `Makes ${labelOf(id)} a single point of failure: some paths now depend on it alone.`,
    );
  }
  for (const id of spof.resolved.slice(0, 3)) {
    lines.push(`${labelOf(id)} is no longer a single point of failure.`);
  }
  if (crossings.after < crossings.before) {
    lines.push(
      `Removes ${plural(crossings.before - crossings.after, 'relation', 'relations')} between repositories.`,
    );
  }
  if (lines.length === 0) lines.push('No structural change from the discovered graph.');
  return lines;
}
