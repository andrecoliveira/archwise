import ELK from 'elkjs/lib/elk.bundled.js';
import type { Node, Edge } from '@xyflow/svelte';

const elk = new ELK();

/** Recent layouts by graph signature, so switching views or styles back is instant. */
const cache = new Map<string, Map<string, { x: number; y: number }>>();
const CACHE_SIZE = 8;

/** The layout's input: node ids, edge endpoints and the node size. */
export function layoutSignature(
  nodes: readonly Node[],
  edges: readonly Edge[],
  size: { readonly width: number; readonly height: number },
): string {
  return JSON.stringify([
    size.width,
    size.height,
    nodes.map((node) => node.id),
    edges.map((edge) => `${edge.source}>${edge.target}`),
  ]);
}

export async function layoutNodes(
  nodes: Node[],
  edges: Edge[],
  size: { readonly width: number; readonly height: number } = { width: 200, height: 72 },
): Promise<Node[]> {
  if (nodes.length === 0) return nodes;
  const signature = layoutSignature(nodes, edges, size);
  const known = cache.get(signature);
  if (known) {
    return nodes.map((node) => ({ ...node, position: known.get(node.id) ?? node.position }));
  }
  const result = await elk.layout({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.spacing.nodeNode': '45',
      'elk.layered.spacing.nodeNodeBetweenLayers': '90',
      // Unconnected components (a frontend with no detected relation) get the same breathing room.
      'elk.spacing.componentComponent': '60',
    },
    children: nodes.map((node) => ({ id: node.id, width: size.width, height: size.height })),
    edges: edges.map((edge) => ({
      id: edge.id,
      sources: [edge.source],
      targets: [edge.target],
    })),
  });
  const positions = new Map(
    result.children?.map((child) => [child.id, { x: child.x ?? 0, y: child.y ?? 0 }]),
  );
  cache.set(signature, positions);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return nodes.map((node) => ({
    ...node,
    position: positions.get(node.id) ?? node.position,
  }));
}
