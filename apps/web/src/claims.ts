import { describeReason, type ReasonView } from './reason-catalog.js';
import {
  NODE_TYPES,
  kindLabel,
  type EdgeType,
  type GraphDeployment,
  type Graph,
  type GraphEdge,
  type GraphNode,
} from './graph-types.js';

/*
 * What the Studio says about a component, built only from claims (spec §5.5–§5.7): kind,
 * technology, where it runs, relation counts and relation kinds. No purposes, no adjectives.
 */

export type ConfidenceLevel = 'observed' | 'inferred' | 'unknown';

/** The resolver already names packages by package name, Compose nodes by service, resources by technology. */
export function primaryName(node: GraphNode): string {
  return node.label;
}

/** The package folder; the repository root has none worth showing. */
const dirname = (path: string): string => {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? '' : path.slice(0, slash);
};

/** "fastify · apps/api": technology, package folder, then repository in multi-root workspaces. */
export function secondLine(node: GraphNode): string {
  const manifest = node.evidence.find((item) => item.kind === 'package-manifest');
  return [node.technology, manifest ? dirname(manifest.path) : null, node.repository?.label]
    .filter((part): part is string => typeof part === 'string' && part !== '')
    .join(' · ');
}

const CATEGORY_WORDS: Readonly<Record<string, string>> = {
  payments: 'Payments',
  email: 'Email',
  storage: 'Storage',
  auth: 'Auth',
  ai: 'AI',
  monitoring: 'Monitoring',
};

const COMPOSE_KINDS = new Set(['compose-build', 'compose-service', 'compose-image']);

export function summaryLine(node: GraphNode, view: Graph): string {
  let kind: string;
  let technology = node.technology;
  if (node.type === 'datastore' && node.technology) {
    kind = `${node.technology} datastore`;
    technology = null;
  } else if (node.type === 'external-system' && node.category && CATEGORY_WORDS[node.category]) {
    kind = `${CATEGORY_WORDS[node.category]} API`;
  } else {
    kind = kindLabel(node.type);
  }
  const compose = node.evidence.find((item) => COMPOSE_KINDS.has(item.kind));
  const kubernetes = (node.deployments ?? []).some((item) => item.kind !== 'dockerfile');
  const uses = view.edges.filter((edge) => edge.source === node.id).length;
  const usedBy = view.edges.filter((edge) => edge.target === node.id).length;
  return [
    kind,
    technology,
    compose ? `runs in ${compose.path}` : null,
    kubernetes ? 'runs in Kubernetes' : null,
    confidenceLevel(node) === 'inferred' ? 'inferred' : null,
    uses > 0 ? `uses ${uses}` : null,
    usedBy > 0 ? `used by ${usedBy}` : null,
  ]
    .filter((part): part is string => typeof part === 'string' && part !== '')
    .join(' · ');
}

/**
 * One deployment as Details shows it, without its source: "Dockerfile · node:22 · port 3000" or
 * "Kubernetes Deployment api · ghcr.io/acme/api:1 · 3 replicas · ports 80, 3000".
 */
export function deploymentLine(item: GraphDeployment): string {
  const ports =
    item.ports.length === 0
      ? null
      : `${item.ports.length === 1 ? 'port' : 'ports'} ${item.ports.join(', ')}`;
  return [
    item.kind === 'dockerfile' ? item.name : `Kubernetes ${item.kind} ${item.name}`,
    item.image,
    item.replicas === null
      ? null
      : `${item.replicas} ${item.replicas === 1 ? 'replica' : 'replicas'}`,
    item.schedule === null ? null : `schedule ${item.schedule}`,
    ports,
  ]
    .filter((part): part is string => part !== null && part !== '')
    .join(' · ');
}

const WORDING: Readonly<Record<EdgeType, string>> = {
  contains: 'contains',
  'depends-on': 'depends on',
  calls: 'calls',
  publishes: 'publishes to',
  consumes: 'consumes from',
  reads: 'reads',
  writes: 'writes',
};

export function relationWording(type: EdgeType): string {
  return WORDING[type];
}

/** Unknown is render-only today: a node of a kind this Studio does not know (spec §12.1, 5). */
export function confidenceLevel(item: GraphNode | GraphEdge): ConfidenceLevel {
  if ('outsideWorkspace' in item && !(NODE_TYPES as readonly string[]).includes(item.type)) {
    return 'unknown';
  }
  return item.confidence;
}

export function lineStyle(level: ConfidenceLevel): 'solid' | 'dashed' | 'dotted' {
  return level === 'observed' ? 'solid' : level === 'inferred' ? 'dashed' : 'dotted';
}

export function levelWord(level: ConfidenceLevel): 'Observed' | 'Inferred' | 'Unknown' {
  return level === 'observed' ? 'Observed' : level === 'inferred' ? 'Inferred' : 'Unknown';
}

const KIND_TOKENS: Readonly<Record<string, string>> = {
  frontend: 'var(--kind-frontend)',
  service: 'var(--kind-service)',
  module: 'var(--kind-module)',
  datastore: 'var(--kind-datastore)',
  queue: 'var(--kind-queue)',
  'external-system': 'var(--kind-external)',
  job: 'var(--kind-job)',
  topic: 'var(--kind-topic)',
};

/** The kind's fill token, for swatches: fill answers "what is it?" (spec §5.10). */
export function kindToken(type: string): string {
  return KIND_TOKENS[type] ?? 'var(--kind-module)';
}

const sentenceOf = (view: ReasonView): string => view.parts.map((part) => part.text).join('');

/** "Inferred because: <first reason>" for anything not Observed; null when Observed. */
export function nodeReasonLine(node: GraphNode): string | null {
  const level = confidenceLevel(node);
  if (level === 'observed') return null;
  const first = node.reasons[0];
  const reason =
    first === undefined
      ? 'no reason recorded'
      : sentenceOf(describeReason(first, { subject: node, evidence: node.evidence }));
  return `${levelWord(level)} because: ${reason}`;
}

/**
 * A relation's canvas label (spec §5.7, §5.8): its wording, plus the hidden libraries an
 * indirect relation runs through; in focus it adds "because <first reason sentence>".
 */
export function edgeLabels(
  edge: GraphEdge,
  nodes: ReadonlyMap<string, GraphNode>,
): { label: string; focusLabel: string } {
  const label = edge.indirect
    ? `${relationWording(edge.type)} · through ${edge.indirect.through.join(', ')}`
    : edge.merged !== undefined && edge.merged > 1
      ? `${relationWording(edge.type)} · ${edge.merged.toLocaleString('en-US')} relations`
      : relationWording(edge.type);
  const step = edge.indirect ? edge.indirect.steps[0] : edge;
  const code = step?.reasons[0];
  const subject = step ? nodes.get(step.source) : undefined;
  if (!step || code === undefined || !subject) return { label, focusLabel: label };
  const target = nodes.get(step.target);
  const view = describeReason(code, {
    subject,
    ...(target ? { target } : {}),
    evidence: step.evidence,
  });
  return { label, focusLabel: `${label} · because ${sentenceOf(view)}` };
}
