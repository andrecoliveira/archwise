import type { Confidence, Graph, GraphEdge, GraphNode } from './graph-types.js';

/*
 * Large graphs (Phase 5c, spec 2026-11-30 §2). Above GROUP_THRESHOLD components, the All
 * packages view folds libraries by workspace folder (`packages/*`, `libs/*`) into one group
 * node each; relations to members are merged onto the group. Frontends, services and
 * infrastructure are never grouped, and an expanded folder shows its members again.
 */

export const GROUP_THRESHOLD = 300;

/**
 * At most this many components are laid out at once when a folder opens: the layout runs on the
 * main thread and grows quickly with size (1,500 libraries take tens of seconds).
 */
export const EXPAND_LIMIT = 300;

/**
 * `packages` for `packages/ui/package.json` (level `folder`), or the first path segment (level
 * `top`); the repository label leads in multi-root graphs.
 */
export function groupKeyOf(node: GraphNode, level: 'folder' | 'top' = 'folder'): string | null {
  if (node.type !== 'module') return null;
  const manifest = node.evidence.find((item) => item.kind === 'package-manifest')?.path;
  if (manifest === undefined) return null;
  const directory = manifest.slice(0, Math.max(0, manifest.lastIndexOf('/')));
  const slash = directory.lastIndexOf('/');
  if (slash === -1) return null;
  const folder = level === 'folder' ? directory.slice(0, slash) : directory.split('/')[0]!;
  return node.repository ? `${node.repository.label}/${folder}` : folder;
}

/** True when opening `group` keeps the canvas within EXPAND_LIMIT components. */
export function canExpand(
  group: { readonly members: readonly string[] },
  canvasNodes: number,
): boolean {
  return canvasNodes - 1 + group.members.length < EXPAND_LIMIT;
}

const weaker = (a: Confidence, b: Confidence): Confidence =>
  a === 'inferred' || b === 'inferred' ? 'inferred' : 'observed';

export function groupLibraries(
  graph: Graph,
  expanded: ReadonlySet<string>,
  threshold: number = GROUP_THRESHOLD,
): Graph {
  if (graph.nodes.length <= threshold) return graph;
  const byFolder = foldBy(graph, expanded, 'folder');
  // Many small folders (`packages/team-a/*`, `packages/team-b/*`) fold by the top-level folder.
  return byFolder.nodes.length <= threshold ? byFolder : foldBy(graph, expanded, 'top');
}

function foldBy(graph: Graph, expanded: ReadonlySet<string>, level: 'folder' | 'top'): Graph {
  const members = new Map<string, string[]>();
  for (const node of graph.nodes) {
    const key = groupKeyOf(node, level);
    if (key === null || expanded.has(key)) continue;
    const list = members.get(key);
    if (list) list.push(node.id);
    else members.set(key, [node.id]);
  }
  const groupOf = new Map<string, string>();
  for (const [key, ids] of members) {
    if (ids.length < 2) continue;
    for (const id of ids) groupOf.set(id, `group:${key}`);
  }
  if (groupOf.size === 0) return graph;
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const nodes: GraphNode[] = [];
  const placed = new Set<string>();
  for (const node of graph.nodes) {
    const group = groupOf.get(node.id);
    if (group === undefined) {
      nodes.push(node);
    } else if (!placed.has(group)) {
      placed.add(group);
      const key = group.slice('group:'.length);
      const ids = members.get(key)!;
      nodes.push({
        id: group,
        type: 'module',
        label: `${key}/ · ${ids.length.toLocaleString('en-US')} libraries`,
        technology: null,
        // An aggregate claims no more than its weakest library.
        confidence: ids.some((member) => byId.get(member)?.confidence === 'inferred')
          ? 'inferred'
          : 'observed',
        reasons: [],
        outsideWorkspace: false,
        aliases: [],
        origin: 'discovered',
        evidence: [],
        ...(node.repository ? { repository: node.repository } : {}),
        group: { key, members: ids },
      });
    }
  }
  type Draft = Omit<GraphEdge, 'confidence' | 'merged'> & {
    confidence: Confidence;
    merged: number;
  };
  const edges: (GraphEdge | Draft)[] = [];
  const merged = new Map<string, Draft>();
  for (const edge of graph.edges) {
    const source = groupOf.get(edge.source) ?? edge.source;
    const target = groupOf.get(edge.target) ?? edge.target;
    if (source === edge.source && target === edge.target) {
      edges.push(edge);
      continue;
    }
    if (source === target) continue;
    const id = `group-edge:${edge.type}:${source}->${target}`;
    const current = merged.get(id);
    if (current) {
      current.merged += 1;
      current.confidence = weaker(current.confidence, edge.confidence);
      continue;
    }
    const next: Draft = { ...edge, id, source, target, reasons: [], evidence: [], merged: 1 };
    merged.set(id, next);
    edges.push(next);
  }
  return { ...graph, nodes, edges };
}
