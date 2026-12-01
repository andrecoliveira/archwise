import {
  LIMITS,
  compareCodeUnits,
  maskConfigValue,
  maskImageReference,
  maskSecretsInValue,
  maskUrlText,
  redactSensitiveText,
} from '@archwise/domain';
import type { ExternalCategory } from './reason-codes.js';
import { COMPOSE_PROPERTY_NAMES } from './analyzer.js';
import type {
  ComposePropertyName,
  ComposeRef,
  DeploymentKind,
  Fact,
  FactEvidence,
  FactRef,
  GapReason,
  ResourceKind,
} from './analyzer.js';
import { createCallResolver, type CallCandidate } from './call-resolution.js';
import type { InventoryManifest, InventoryResult } from './inventory.js';
import type { AnalysisResult } from './run-analyzers.js';

/*
 * View graph v2: what the Studio and `--graph` show. Built from the inventory (packages and
 * declared dependencies) plus analyzer facts. Every node and edge carries its evidence and
 * confidence; ambiguity draws no edge and becomes a diagnostic.
 */

export type ViewNodeType =
  'frontend' | 'service' | 'module' | 'datastore' | 'queue' | 'external-system' | 'job' | 'topic';
export type ViewEdgeType =
  'contains' | 'depends-on' | 'calls' | 'publishes' | 'consumes' | 'reads' | 'writes';
export type ViewConfidence = 'observed' | 'inferred';

export interface ViewEvidence {
  /** Path relative to the user root, '/'-separated. */
  readonly path: string;
  readonly kind: string;
  readonly lines: { readonly start: number; readonly end: number } | null;
  readonly analyzer: string;
  /**
   * Served graphs only: the latest scan's opaque key for reading this item's lines
   * (`/api/v1/evidence/excerpt/<id>`). Never stored or exported.
   */
  readonly excerptId?: string;
}

export interface ArchitectureNode {
  readonly id: string;
  readonly type: ViewNodeType;
  readonly label: string;
  readonly technology: string | null;
  readonly confidence: ViewConfidence;
  readonly reasons: readonly string[];
  readonly outsideWorkspace: boolean;
  /** Compose service names linked to a package. */
  readonly aliases: readonly string[];
  readonly origin: 'discovered';
  readonly evidence: readonly ViewEvidence[];
  /** The owning repository; present only in multi-root workspaces. */
  readonly repository?: { readonly id: string; readonly label: string };
  /** External systems only: what it is for, from the analyzer catalog. */
  readonly category?: ExternalCategory;
  /** Allowlisted Compose values, masked, each with its evidence (ADR 0008). */
  readonly properties?: readonly ViewProperty[];
  /** Routes the package's source declares, sorted by path then method. */
  readonly routes?: readonly ViewRoute[];
  /** Environment variable names the source reads (never values), by name then place. */
  readonly envNames?: readonly ViewEnvName[];
  /** Outbound HTTP calls no rule resolved, targets masked, sorted by place. */
  readonly outboundCalls?: readonly ViewOutboundCall[];
  /** Dockerfiles and Kubernetes workloads that deploy it, sorted by place. */
  readonly deployments?: readonly ViewDeployment[];
}

export interface ViewRoute {
  readonly method: string;
  readonly path: string;
  readonly framework: string;
  readonly evidence: ViewEvidence;
}

export interface ViewEnvName {
  readonly name: string;
  readonly evidence: ViewEvidence;
}

export interface ViewOutboundCall {
  readonly method: string | null;
  /** The call target as written, masked with `maskUrlText` (query and fragment dropped). */
  readonly target: string;
  readonly evidence: ViewEvidence;
}

/** A Dockerfile or a Kubernetes workload that deploys a component (spec 2026-11-30 §7). */
export interface ViewDeployment {
  readonly kind: DeploymentKind;
  readonly name: string;
  /** As written, masked with `maskSecretsInValue`; null when not a literal. */
  readonly image: string | null;
  readonly ports: readonly number[];
  readonly replicas: number | null;
  readonly schedule: string | null;
  readonly evidence: ViewEvidence;
}

export interface ViewProperty {
  readonly name: ComposePropertyName;
  readonly value: string;
  readonly evidence: ViewEvidence;
}

export interface ArchitectureEdge {
  readonly id: string;
  readonly type: ViewEdgeType;
  readonly source: string;
  readonly target: string;
  readonly confidence: ViewConfidence;
  readonly reasons: readonly string[];
  readonly origin: 'discovered';
  readonly evidence: readonly ViewEvidence[];
}

export interface ViewGap {
  readonly path: string;
  readonly analyzer: string;
  readonly reason: GapReason;
}

export interface ArchitectureGraph {
  readonly version: 2;
  readonly nodes: readonly ArchitectureNode[];
  readonly edges: readonly ArchitectureEdge[];
  readonly diagnostics: readonly string[];
  readonly gaps: readonly ViewGap[];
  readonly inspectedEntries: number;
  /** Multi-root workspaces only (spec 2026-11-30 §8): how repositories relate, and why. */
  readonly crossRepository?: CrossRepositorySummary;
}

/** Items listed per category of `crossRepository`; the totals stay exact. */
export const MAX_CROSS_REPOSITORY_ITEMS = 500;

/**
 * Relations whose ends are in different repositories, with why Archwise holds each:
 * `confirmed` when evidence names both ends (observed), `inferred` when a rule matched names.
 * Ambiguous references match several candidates and draw nothing; unresolved ones match none.
 */
export interface CrossRepositorySummary {
  readonly relations: readonly {
    readonly edgeId: string;
    readonly status: 'confirmed' | 'inferred';
    readonly reasons: readonly string[];
  }[];
  readonly ambiguous: readonly {
    /** The component holding the reference; null for an ambiguous package name. */
    readonly sourceId: string | null;
    readonly reference: string;
    readonly candidates: readonly string[];
    readonly code: 'ambiguous-call' | 'ambiguous-package-name';
  }[];
  readonly unresolved: readonly {
    readonly sourceId: string;
    readonly kind: 'call';
    /** The call target as written, masked. */
    readonly target: string;
    readonly code: 'no-matching-service';
  }[];
  /**
   * One topic name used in several repositories: listed, never merged into one node, because
   * each repository's evidence (and excerpt) belongs to its own topic node.
   */
  readonly sharedTopics: readonly {
    readonly technology: string;
    readonly name: string;
    readonly topicIds: readonly string[];
  }[];
  readonly totals: {
    readonly relations: number;
    readonly ambiguous: number;
    readonly unresolved: number;
    readonly sharedTopics: number;
  };
}

export const MANIFEST_ANALYZER_ID = 'node-manifest';

const RESOURCE_PREFIX: Readonly<Record<ResourceKind, string>> = {
  datastore: 'datastore',
  queue: 'queue',
  'external-system': 'external',
};

/**
 * View node ID of a manifest. A single root keeps `package:<path>`; several roots prefix the
 * user-root ID, so equal relative paths in different repositories stay distinct.
 */
export function viewNodeId(
  manifest: { readonly rootId: string; readonly path: string },
  multiRoot: boolean,
): string {
  return multiRoot ? `package:${manifest.rootId}/${manifest.path}` : `package:${manifest.path}`;
}

interface NodeDraft {
  id: string;
  /** User root the node's evidence paths are relative to; null for workspace-wide nodes. */
  rootId: string | null;
  type: ViewNodeType;
  label: string;
  technology: string | null;
  confidence: ViewConfidence;
  reasons: Set<string>;
  outsideWorkspace: boolean;
  aliases: Set<string>;
  evidence: ViewEvidence[];
  repository?: { id: string; label: string };
  category?: ExternalCategory;
  properties: ViewProperty[];
  routes?: ViewRoute[];
  envNames?: ViewEnvName[];
  outboundCalls?: ViewOutboundCall[];
  deployments?: ViewDeployment[];
}

interface EdgeDraft {
  id: string;
  type: ViewEdgeType;
  source: string;
  target: string;
  confidence: ViewConfidence;
  reasons: Set<string>;
  evidence: ViewEvidence[];
}

/**
 * Labels taken from source text: well-formed, masked, without control characters, bounded to
 * the revision's label limit and never empty, so any literal yields a valid revision label.
 */
function sourceLabel(text: string): string {
  const wellFormed = text.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    '\uFFFD',
  );
  const clean = redactSensitiveText(maskSecretsInValue(wellFormed))
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .trim();
  const bounded = Array.from(clean).slice(0, LIMITS.label).join('').trim();
  return bounded === '' ? '(unnamed)' : bounded;
}

/** Catalog labels of queue technologies, for topics whose broker the catalog did not name. */
const TOPIC_TECHNOLOGY_LABELS: Readonly<Record<string, string>> = {
  bullmq: 'BullMQ',
  kafka: 'Kafka',
  rabbitmq: 'RabbitMQ',
};
const JOB_TECHNOLOGY_LABELS: Readonly<Record<string, string>> = {
  'node-cron': 'node-cron',
  nestjs: 'NestJS',
  bullmq: 'BullMQ',
};

/** `1,204`: digits grouped by thousands, independent of the locale. */
const grouped = (count: number): string => String(count).replace(/\B(?=(\d{3})+$)/g, ',');
const counted = (count: number, one: string, many: string): string =>
  `${grouped(count)} ${count === 1 ? one : many}`;

const byPlace = (a: ViewEvidence, b: ViewEvidence): number =>
  compareCodeUnits(a.path, b.path) || (a.lines?.start ?? 0) - (b.lines?.start ?? 0);

const evidenceKey = (item: ViewEvidence): string =>
  `${item.path}\u0000${item.kind}\u0000${item.analyzer}\u0000${item.lines?.start ?? ''}-${item.lines?.end ?? ''}`;

function byEvidence(a: ViewEvidence, b: ViewEvidence): number {
  return (
    compareCodeUnits(a.path, b.path) ||
    compareCodeUnits(a.kind, b.kind) ||
    compareCodeUnits(a.analyzer, b.analyzer) ||
    (a.lines?.start ?? 0) - (b.lines?.start ?? 0)
  );
}

/**
 * Import statements kept as evidence per relation. A package imported in thousands of files
 * would otherwise overflow the revision's reference limits; the first ones by place suffice.
 */
export const MAX_IMPORT_EVIDENCE = 20;

function capImports(items: ViewEvidence[]): ViewEvidence[] {
  let kept = 0;
  return items.filter((item) => item.kind !== 'source-import' || ++kept <= MAX_IMPORT_EVIDENCE);
}

/** Unique evidence; `keepFirst` pins the first item (a package's manifest) in place. */
function tidyEvidence(items: readonly ViewEvidence[], keepFirst: boolean): ViewEvidence[] {
  const seen = new Set<string>();
  const unique = items.filter((item) => {
    const key = evidenceKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!keepFirst) return unique.sort(byEvidence);
  const [first, ...rest] = unique;
  return first ? [first, ...rest.sort(byEvidence)] : [];
}

/** Env names by name then place, one entry per (name, file): the first read in each file. */
function firstPerFile(items: readonly ViewEnvName[]): ViewEnvName[] {
  const seen = new Set<string>();
  return [...items]
    .sort((a, b) => compareCodeUnits(a.name, b.name) || byPlace(a.evidence, b.evidence))
    .filter((item) => {
      const key = `${item.name}\u0000${item.evidence.path}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** Merge the inventory and analyzer facts into the view graph v2. Deterministic. */
export function resolveArchitecture(
  inventory: InventoryResult,
  analysis: AnalysisResult,
): ArchitectureGraph {
  const multiRoot = inventory.roots.length > 1;
  const repositories = new Map(inventory.repositories.map((r) => [r.id, r]));
  const rootLabel = (rootId: string): string => repositories.get(rootId)?.label ?? rootId;
  /** Paths in messages name the user root in multi-root workspaces. */
  const shownPath = (rootId: string, path: string): string =>
    multiRoot ? `${rootLabel(rootId)}/${path}` : path;
  const shown = (item: InventoryManifest): string => shownPath(item.rootId, item.path);
  const nodeIdOf = (item: InventoryManifest): string => viewNodeId(item, multiRoot);

  // ---- Packages and declared dependencies (Phase 3 rules, unchanged IDs) ----
  const sorted = [...inventory.manifests].sort((a, b) =>
    compareCodeUnits(nodeIdOf(a), nodeIdOf(b)),
  );
  const names = new Map<string, InventoryManifest[]>();
  for (const manifest of sorted) {
    const candidates = names.get(manifest.name) ?? [];
    candidates.push(manifest);
    names.set(manifest.name, candidates);
  }
  const diagnostics = new Set(inventory.diagnostics);
  if (inventory.truncated !== null) {
    diagnostics.add(`Scan truncated: ${inventory.truncated} budget reached. Results are partial.`);
  }
  const ambiguous = new Set<string>();
  const ambiguities: CrossRepositorySummary['ambiguous'][number][] = [];
  /** Unresolved calls with a declared target: the ones another repository could have served. */
  const unresolvedDeclared: CrossRepositorySummary['unresolved'][number][] = [];
  for (const [name, candidates] of names) {
    if (candidates.length > 1) {
      ambiguous.add(name);
      diagnostics.add(`Ambiguous package name: ${name} (${candidates.map(shown).join(', ')})`);
      ambiguities.push({
        sourceId: null,
        reference: name,
        candidates: candidates.map(shown),
        code: 'ambiguous-package-name',
      });
    }
  }
  const nodes = new Map<string, NodeDraft>();
  const manifestsByKey = new Map<string, InventoryManifest>();
  for (const item of sorted) {
    manifestsByKey.set(`${item.rootId}\u0000${item.path}`, item);
    const owner = repositories.get(item.repositoryId);
    nodes.set(nodeIdOf(item), {
      id: nodeIdOf(item),
      rootId: item.rootId,
      type: 'module',
      label: item.name,
      technology: item.framework,
      confidence: 'observed',
      reasons: new Set(),
      outsideWorkspace: false,
      aliases: new Set(),
      properties: [],
      evidence: [
        { path: item.path, kind: 'package-manifest', lines: null, analyzer: MANIFEST_ANALYZER_ID },
      ],
      ...(multiRoot && owner ? { repository: { id: owner.id, label: owner.label } } : {}),
    });
  }
  // Edges are keyed by (source, target, kind): a `depends-on` and a `calls` between the same two
  // nodes are two edges (spec §7).
  const edges = new Map<string, EdgeDraft>();
  const pairKey = (source: string, target: string, kind: ViewEdgeType): string =>
    `${source}\u0000${target}\u0000${kind}`;
  for (const manifest of sorted) {
    for (const dependency of [...new Set(manifest.dependencies)].sort()) {
      if (ambiguous.has(dependency)) {
        diagnostics.add(
          `Unresolved dependency ${dependency} in ${shown(manifest)}: multiple workspace matches`,
        );
        continue;
      }
      const target = names.get(dependency)?.[0];
      if (!target || target === manifest) continue;
      const source = nodeIdOf(manifest);
      edges.set(pairKey(source, nodeIdOf(target), 'depends-on'), {
        id: `dependency:${source}->${nodeIdOf(target)}`,
        type: 'depends-on',
        source,
        target: nodeIdOf(target),
        confidence: 'observed',
        reasons: new Set(['dependency-declared']),
        evidence: [
          {
            path: manifest.path,
            kind: 'package-dependency',
            lines: null,
            analyzer: MANIFEST_ANALYZER_ID,
          },
        ],
      });
    }
  }

  // ---- Facts, located in their user root ----
  interface Located {
    readonly analyzerId: string;
    readonly repositoryId: string;
    readonly rootId: string;
    readonly fact: Fact;
  }
  const located: Located[] = [];
  for (const item of analysis.facts) {
    const repository = repositories.get(item.repositoryId);
    if (!repository) continue;
    located.push({
      analyzerId: item.analyzerId,
      repositoryId: item.repositoryId,
      rootId: repository.rootId,
      fact: item.fact,
    });
  }
  const rootRelative = (repositoryId: string, path: string): string => {
    const base = repositories.get(repositoryId)?.path ?? '';
    return base === '' ? path : `${base}/${path}`;
  };
  const view = (at: Located, item: FactEvidence): ViewEvidence => ({
    path: rootRelative(at.repositoryId, item.path),
    kind: item.ruleId,
    lines: item.lines,
    analyzer: at.analyzerId,
  });
  const packageNode = (
    at: { readonly rootId: string; readonly repositoryId: string },
    path: string,
  ): NodeDraft | undefined => {
    const manifest = manifestsByKey.get(`${at.rootId}\u0000${rootRelative(at.repositoryId, path)}`);
    return manifest ? nodes.get(nodeIdOf(manifest)) : undefined;
  };
  const composeKey = (at: Located, ref: ComposeRef): string =>
    `${at.rootId}\u0000${rootRelative(at.repositoryId, ref.file)}#${ref.service}`;
  const composeNodeId = (at: Located, ref: ComposeRef): string =>
    `compose:${multiRoot ? `${at.rootId}/` : ''}${rootRelative(at.repositoryId, ref.file)}#${ref.service}`;
  const repositoryOf = (at: Located): { id: string; label: string } | undefined => {
    const owner = repositories.get(at.repositoryId);
    return multiRoot && owner ? { id: owner.id, label: owner.label } : undefined;
  };

  // Roles, membership and Compose links on package nodes.
  const roles = new Map<
    string,
    {
      role: 'frontend' | 'service';
      reason: string;
      technology: string;
      confidence: 'observed' | 'inferred';
    }[]
  >();
  const composeTargets = new Map<string, string>();
  const composeResources = new Map<string, string[]>();
  const labels = new Map<string, string>();
  const categories = new Map<string, ExternalCategory>();
  const technologyOf = new Map<
    string,
    { technology: string; label: string; evidence: ViewEvidence[] }
  >();
  for (const at of located) {
    const { fact } = at;
    if (fact.type === 'package-role') {
      const node = packageNode(at, fact.package);
      if (!node) continue;
      const list = roles.get(node.id) ?? [];
      list.push({
        role: fact.role,
        reason: fact.reason,
        technology: fact.technology,
        confidence: fact.confidence,
      });
      roles.set(node.id, list);
      node.evidence.push(...fact.evidence.map((item) => view(at, item)));
    } else if (fact.type === 'outside-workspace') {
      const node = packageNode(at, fact.package);
      if (node) node.outsideWorkspace = true;
    } else if (fact.type === 'compose-service') {
      const ref = { file: fact.file, service: fact.service };
      const linked = fact.package === null ? undefined : packageNode(at, fact.package);
      if (linked) {
        linked.aliases.add(fact.service);
        linked.reasons.add(`compose-build:${fact.service}`);
        linked.evidence.push(...fact.evidence.map((item) => view(at, item)));
        composeTargets.set(composeKey(at, ref), linked.id);
        continue;
      }
      const id = composeNodeId(at, ref);
      const repository = repositoryOf(at);
      nodes.set(id, {
        id,
        rootId: at.rootId,
        type: 'service',
        label: redactSensitiveText(fact.service),
        technology: fact.image,
        confidence: 'observed',
        reasons: new Set(['compose-service']),
        outsideWorkspace: false,
        aliases: new Set(),
        properties: [],
        evidence: fact.evidence.map((item) => view(at, item)),
        ...(repository ? { repository } : {}),
      });
      composeTargets.set(composeKey(at, ref), id);
    } else if (fact.type === 'resource') {
      labels.set(`${fact.kind}:${fact.technology}`, fact.label);
      const categoryKey = `${fact.kind}:${fact.technology}`;
      if (fact.category !== undefined && !categories.has(categoryKey)) {
        categories.set(categoryKey, fact.category);
      }
      if (fact.compose === null) continue;
      const id = composeNodeId(at, fact.compose);
      const repository = repositoryOf(at);
      nodes.set(id, {
        id,
        rootId: at.rootId,
        type: fact.kind,
        label: redactSensitiveText(fact.compose.service),
        technology: fact.label,
        confidence: fact.confidence,
        reasons: new Set(['compose-image']),
        outsideWorkspace: false,
        aliases: new Set(),
        properties: [],
        evidence: fact.evidence.map((item) => view(at, item)),
        ...(repository ? { repository } : {}),
      });
      composeTargets.set(composeKey(at, fact.compose), id);
      const key = `${fact.kind}:${fact.technology}`;
      composeResources.set(key, [...(composeResources.get(key) ?? []), id]);
    } else if (fact.type === 'datastore-technology') {
      const node = packageNode(at, fact.package);
      if (!node) continue;
      labels.set(`datastore:${fact.technology}`, fact.label);
      const current = technologyOf.get(node.id);
      technologyOf.set(node.id, {
        technology: current?.technology ?? fact.technology,
        label: current?.label ?? fact.label,
        evidence: [...(current?.evidence ?? []), ...fact.evidence.map((item) => view(at, item))],
      });
    }
  }
  for (const at of located) {
    const { fact } = at;
    if (fact.type !== 'compose-property') continue;
    const target = nodes.get(composeTargets.get(composeKey(at, fact.compose)) ?? '');
    const item = fact.evidence[0];
    if (!target || !item) continue;
    target.properties.push({
      name: fact.name,
      value:
        fact.name === 'image' || fact.name === 'build'
          ? maskSecretsInValue(fact.value)
          : maskConfigValue(fact.value),
      evidence: view(at, item),
    });
  }
  // ---- Deployments (spec 2026-11-30 §6): Dockerfiles on their package. A Kubernetes workload is
  // one per namespace, kind and name, whichever files declare it (environment copies, bases,
  // release bundles); it attaches to the one component it is named like, else stands alone.
  const viewDeployment = (
    at: Located,
    fact: Extract<Fact, { type: 'deployment' }>,
  ): ViewDeployment | null => {
    const item = fact.evidence[0];
    return item
      ? {
          kind: fact.kind,
          name: sourceLabel(fact.name),
          image: fact.image === null ? null : maskImageReference(fact.image),
          ports: [...fact.ports],
          replicas: fact.replicas,
          schedule: fact.schedule === null ? null : sourceLabel(fact.schedule),
          evidence: view(at, item),
        }
      : null;
  };
  /** Image repository name: no registry, path, tag or digest, lowercased. */
  const imageName = (image: string): string => {
    const path = image.split('@')[0]!;
    const last = path.slice(path.lastIndexOf('/') + 1);
    return last.split(':')[0]!.toLowerCase();
  };
  const imageRepository = (image: string): string => {
    const segments = image.split('@')[0]!.split('/');
    if (segments.length >= 2 && /[.:]|^localhost$/.test(segments[0]!)) segments.shift();
    segments[segments.length - 1] = segments[segments.length - 1]!.split(':')[0]!;
    return segments.join('/').toLowerCase();
  };
  /**
   * The names a package answers to: Compose aliases, its name's last segment, its unscoped name
   * with `/` as `-`, and its directory's last segment.
   */
  const packageNames = (node: NodeDraft): Set<string> => {
    const label = node.label.toLowerCase();
    const manifest = node.evidence.find((item) => item.kind === 'package-manifest')?.path ?? '';
    const directory = manifest.split('/').slice(-2, -1)[0];
    return new Set(
      [
        ...node.aliases,
        label.slice(label.lastIndexOf('/') + 1),
        label.replace(/^@/, '').replaceAll('/', '-'),
        ...(directory === undefined ? [] : [directory.toLowerCase()]),
      ].filter((name) => name !== ''),
    );
  };
  interface PendingCron {
    readonly at: Located;
    readonly owner: string | null;
    readonly workloadId: string;
    readonly fact: Extract<Fact, { type: 'deployment' }>;
    readonly evidence: ViewEvidence[];
  }
  const pendingCrons: PendingCron[] = [];
  const k8sResources = new Map<string, string[]>();
  const workloads = new Map<
    string,
    { at: Located; fact: Extract<Fact, { type: 'deployment' }> }[]
  >();
  for (const at of located) {
    const { fact } = at;
    if (fact.type !== 'deployment') continue;
    if (fact.kind === 'dockerfile') {
      const target = fact.package === null ? undefined : packageNode(at, fact.package);
      const entry = viewDeployment(at, fact);
      if (target && entry) (target.deployments ??= []).push(entry);
      continue;
    }
    const key = `${multiRoot ? `${at.rootId}/` : ''}${sourceLabel(fact.namespace ?? 'default')}/${fact.kind}/${sourceLabel(fact.name)}`;
    const items = workloads.get(key) ?? [];
    items.push({ at, fact });
    workloads.set(key, items);
  }
  for (const [key, items] of workloads) {
    const { at, fact: main } = items[0]!;
    const id = `k8s:${key}`;
    const label = sourceLabel(main.name);
    const name = label.toLowerCase();
    const evidence = items.flatMap((item) => item.fact.evidence.map((e) => view(item.at, e)));
    const entries = items.flatMap((item) => viewDeployment(item.at, item.fact) ?? []);
    const workloadReason = `k8s-workload:${main.kind}/${label}`;
    const cron = main.kind === 'CronJob' && main.schedule !== null;
    const inRoot = [...nodes.values()].filter((node) => node.rootId === at.rootId);
    const attach = (node: NodeDraft, reasons: readonly string[]): void => {
      (node.deployments ??= []).push(...entries);
      for (const reason of reasons) node.reasons.add(reason);
      node.evidence.push(...evidence);
    };
    if (main.resource !== null && !cron) {
      // The same datastore or queue that Compose runs under this name is one component.
      const resource = main.resource;
      const twins = inRoot.filter(
        (node) =>
          node.id.startsWith('compose:') &&
          node.type === resource.kind &&
          node.technology === resource.label &&
          node.label.toLowerCase() === name,
      );
      if (twins.length === 1) {
        attach(twins[0]!, [`k8s-image:${maskImageReference(main.image ?? '')}`]);
        continue;
      }
      const repository = repositoryOf(at);
      labels.set(`${resource.kind}:${resource.technology}`, resource.label);
      nodes.set(id, {
        id,
        rootId: at.rootId,
        type: resource.kind,
        label,
        technology: resource.label,
        confidence: 'observed',
        reasons: new Set([`k8s-image:${maskImageReference(main.image ?? '')}`]),
        outsideWorkspace: false,
        aliases: new Set(),
        properties: [],
        evidence,
        deployments: entries,
        ...(repository ? { repository } : {}),
      });
      const resourceKey = `${resource.kind}:${resource.technology}`;
      k8sResources.set(resourceKey, [...(k8sResources.get(resourceKey) ?? []), id]);
      continue;
    }
    // 1. The one package named like a container image; 2. else the one package or Compose
    // service named like the workload. Two or more candidates stop resolution.
    const packages = inRoot.filter((node) => node.id.startsWith('package:'));
    const byImage = new Map<string, { node: NodeDraft; image: string }>();
    for (const { fact } of items) {
      if (fact.image === null) continue;
      const image = imageName(fact.image);
      for (const node of packages) {
        if (!byImage.has(node.id) && packageNames(node).has(image)) {
          byImage.set(node.id, { node, image: maskImageReference(fact.image) });
        }
      }
    }
    let linked: { node: NodeDraft; reasons: string[] } | undefined;
    let ambiguous: string[] = [];
    if (byImage.size === 1) {
      const only = [...byImage.values()][0]!;
      linked = { node: only.node, reasons: [workloadReason, `k8s-image-match:${only.image}`] };
    } else if (byImage.size > 1) {
      ambiguous = [...byImage.values()].map(({ node }) => node.label);
    } else {
      const byName = inRoot.filter(
        (node) =>
          (node.id.startsWith('package:') && packageNames(node).has(name)) ||
          (node.id.startsWith('compose:') &&
            node.type === 'service' &&
            node.label.toLowerCase() === name),
      );
      if (byName.length === 1) linked = { node: byName[0]!, reasons: [workloadReason] };
      else ambiguous = byName.map((node) => node.label);
    }
    if (ambiguous.length > 1) {
      diagnostics.add(
        `Ambiguous Kubernetes workload: ${main.kind}/${label} matches ${[...new Set(ambiguous)]
          .sort(compareCodeUnits)
          .join(', ')}`,
      );
    }
    if (linked) {
      attach(linked.node, cron ? [] : linked.reasons);
      if (!cron && linked.node.id.startsWith('package:')) {
        const list = roles.get(linked.node.id) ?? [];
        list.push({
          role: 'service',
          reason: workloadReason,
          technology: '',
          confidence: 'inferred',
        });
        roles.set(linked.node.id, list);
      }
    }
    if (cron) {
      pendingCrons.push({
        at,
        owner: linked?.node.id ?? null,
        workloadId: id,
        fact: main,
        evidence,
      });
      continue;
    }
    if (linked) continue;
    const repository = repositoryOf(at);
    nodes.set(id, {
      id,
      rootId: at.rootId,
      type: 'service',
      label,
      technology: main.image === null ? null : imageRepository(maskImageReference(main.image)),
      confidence: 'observed',
      reasons: new Set([workloadReason]),
      outsideWorkspace: false,
      aliases: new Set(),
      properties: [],
      evidence,
      deployments: entries,
      ...(repository ? { repository } : {}),
    });
  }
  const selectors = analysis.counts
    .filter((count) => count.code === 'ambiguous-selector')
    .reduce((sum, count) => sum + count.count, 0);
  if (selectors > 0) {
    diagnostics.add(
      `${counted(selectors, 'Kubernetes service selects', 'Kubernetes services select')} more than one workload`,
    );
  }

  // Source facts listed on their package (spec 2026-11-24 §7); view graph only. HTTP calls wait
  // for the roles and Compose links, then resolve (§6); only unresolved ones are listed.
  const httpCalls: {
    readonly at: Located;
    readonly fact: Extract<Fact, { type: 'http-call' }>;
    readonly node: NodeDraft;
    readonly evidence: ViewEvidence;
  }[] = [];
  for (const at of located) {
    const { fact } = at;
    if (fact.type !== 'route' && fact.type !== 'env-reference' && fact.type !== 'http-call') {
      continue;
    }
    const target = packageNode(at, fact.package);
    const item = fact.evidence[0];
    if (!target || !item) continue;
    const evidence = view(at, item);
    if (fact.type === 'route') {
      (target.routes ??= []).push({
        method: fact.method,
        path: maskSecretsInValue(fact.path),
        framework: fact.framework,
        evidence,
      });
    } else if (fact.type === 'env-reference') {
      (target.envNames ??= []).push({ name: fact.name, evidence });
    } else {
      httpCalls.push({ at, fact, node: target, evidence });
    }
  }
  const excluded = inventory.skipped['excluded-input']?.count ?? 0;
  if (excluded > 0) {
    diagnostics.add(
      `${counted(excluded, 'file', 'files')} skipped by source analysis (tests, type declarations, minified)`,
    );
  }
  const outside = analysis.counts
    .filter((count) => count.code === 'skipped-outside-package')
    .reduce((sum, count) => sum + count.count, 0);
  if (outside > 0) {
    diagnostics.add(`${counted(outside, 'source file', 'source files')} outside any package`);
  }
  const dynamic = new Map<string, number>();
  for (const count of analysis.counts) {
    if (count.code !== 'dynamic-target' || count.package === null || count.count === 0) continue;
    const repository = repositories.get(count.repositoryId);
    if (!repository) continue;
    const target = packageNode(
      { rootId: repository.rootId, repositoryId: count.repositoryId },
      count.package,
    );
    if (target) dynamic.set(target.id, (dynamic.get(target.id) ?? 0) + count.count);
  }
  for (const [id, total] of dynamic) {
    diagnostics.add(
      `${nodes.get(id)!.label}: ${counted(total, 'computed target', 'computed targets')} in imports, routes, calls, topics or schedules`,
    );
  }

  for (const [id, list] of roles) {
    const node = nodes.get(id)!;
    // Frontend wins; the technology is the first framework named for that role. A Dockerfile or
    // a Kubernetes workload states a role without a framework, so it keeps the manifest's.
    const role = list.some((r) => r.role === 'frontend') ? 'frontend' : 'service';
    const technology = list.find((r) => r.role === role && r.technology !== '')?.technology;
    node.type = role;
    if (technology !== undefined) node.technology = technology;
    // Observed when Compose builds it or a fact observes this very role: a Dockerfile shows a
    // package is deployable, not that it is a frontend.
    node.confidence =
      node.aliases.size > 0 || list.some((r) => r.role === role && r.confidence === 'observed')
        ? 'observed'
        : 'inferred';
    for (const item of list) node.reasons.add(item.reason);
  }
  for (const node of nodes.values()) {
    if (node.type === 'module' && node.aliases.size > 0) {
      node.type = 'service';
      node.confidence = 'observed';
    }
    if (node.id.startsWith('package:') && node.reasons.size === 0)
      node.reasons.add('manifest-declared');
  }

  // ---- Calls (spec §6): one service, or none ----
  const candidatesByRoot = new Map<string, CallCandidate<ViewRoute>[]>();
  for (const node of nodes.values()) {
    if (!node.id.startsWith('package:') || node.rootId === null) continue;
    const list = candidatesByRoot.get(node.rootId) ?? [];
    list.push({
      id: node.id,
      label: node.label,
      aliases: node.aliases,
      routes: [...(node.routes ?? [])].sort(
        (a, b) =>
          compareCodeUnits(a.path, b.path) ||
          compareCodeUnits(a.method, b.method) ||
          byPlace(a.evidence, b.evidence),
      ),
    });
    candidatesByRoot.set(node.rootId, list);
  }
  const resolvers = new Map(
    [...candidatesByRoot].map(([rootId, list]) => [rootId, createCallResolver(list)]),
  );
  // Across roots (spec 2026-11-30 §8), only declared names count: a host literal or an env
  // name. A relative URL is same-origin, so it never resolves into another repository.
  const otherRoots = new Map(
    multiRoot
      ? [...candidatesByRoot.keys()].map((rootId) => [
          rootId,
          createCallResolver(
            [...candidatesByRoot].filter(([other]) => other !== rootId).flatMap(([, list]) => list),
          ),
        ])
      : [],
  );
  for (const { at, fact, node, evidence } of httpCalls) {
    const resolve = resolvers.get(at.rootId);
    let result = resolve ? resolve(fact, node.id) : ({ kind: 'unresolved' } as const);
    const declared =
      (fact.target.kind === 'absolute' && fact.target.host !== null) ||
      (fact.target.kind === 'env' && fact.target.env !== null);
    const across = otherRoots.get(at.rootId);
    if (result.kind === 'unresolved' && declared && across) result = across(fact, node.id);
    if (result.kind === 'resolved') {
      const key = pairKey(node.id, result.target, 'calls');
      const edge = edges.get(key) ?? {
        id: `calls:${node.id}->${result.target}`,
        type: 'calls' as const,
        source: node.id,
        target: result.target,
        confidence: 'inferred' as ViewConfidence,
        reasons: new Set<string>(),
        evidence: [],
      };
      edge.reasons.add(result.reason);
      edge.evidence.push(evidence, ...(result.route ? [result.route.evidence] : []));
      edges.set(key, edge);
    } else if (result.kind === 'ambiguous') {
      diagnostics.add(
        `Ambiguous call: ${shownPath(at.rootId, evidence.path)}:${evidence.lines?.start ?? 0} matches ${result.labels.join(', ')}`,
      );
      ambiguities.push({
        sourceId: node.id,
        reference: maskUrlText(fact.text),
        candidates: [...result.labels],
        code: 'ambiguous-call',
      });
    } else if (result.kind === 'unresolved') {
      if (declared) {
        unresolvedDeclared.push({
          sourceId: node.id,
          kind: 'call',
          target: maskUrlText(fact.text),
          code: 'no-matching-service',
        });
      }
      (node.outboundCalls ??= []).push({
        method: fact.method,
        target: maskUrlText(fact.text),
        evidence,
      });
    }
  }

  // ---- Relations ----
  const gaps: ViewGap[] = analysis.gaps.flatMap((gap) => {
    const repository = repositories.get(gap.repositoryId);
    if (!repository) return [];
    return [
      {
        path: shownPath(repository.rootId, rootRelative(gap.repositoryId, gap.path)),
        analyzer: gap.analyzerId,
        reason: gap.reason,
      },
    ];
  });
  interface Pending {
    source: string;
    target: { kind: ResourceKind; technology: string } | string;
    confidence: ViewConfidence;
    reasons: string[];
    evidence: ViewEvidence[];
  }
  const pending: Pending[] = [];
  const resolveRef = (at: Located, ref: FactRef): Pending['target'] | undefined => {
    if ('package' in ref) return packageNode(at, ref.package)?.id;
    if ('compose' in ref) return composeTargets.get(composeKey(at, ref.compose));
    return { kind: ref.resource.kind, technology: ref.resource.technology };
  };
  const prismaLinked = new Set<string>();
  for (const at of located) {
    const { fact } = at;
    if (fact.type !== 'relation') continue;
    const source = resolveRef(at, fact.from);
    let target = resolveRef(at, fact.to);
    if (typeof source !== 'string' || target === undefined) continue;
    const reasons = [fact.reason];
    const evidence = fact.evidence.map((item) => view(at, item));
    if (typeof target !== 'string' && target.kind === 'datastore') {
      const prisma = technologyOf.get(source);
      if (prisma && target.technology === 'unknown-sql') {
        target = { kind: 'datastore', technology: prisma.technology };
        reasons.push('prisma-datasource');
        evidence.push(...prisma.evidence);
      }
      if (prisma && target.technology === prisma.technology) prismaLinked.add(source);
    }
    pending.push({ source, target, confidence: fact.confidence, reasons, evidence });
  }
  for (const [source, prisma] of technologyOf) {
    if (prismaLinked.has(source)) continue;
    pending.push({
      source,
      target: { kind: 'datastore', technology: prisma.technology },
      confidence: 'inferred',
      reasons: ['prisma-datasource'],
      evidence: prisma.evidence,
    });
  }
  for (const item of pending) {
    if (typeof item.target !== 'string' && item.target.technology === 'unknown-sql') {
      const node = nodes.get(item.source);
      const path = node?.evidence[0]?.path;
      if (node?.rootId && path !== undefined) {
        gaps.push({
          path: shownPath(node.rootId, path),
          analyzer: 'node-roles',
          reason: 'unidentified-datastore',
        });
      }
    }
  }
  const technologyNode = (kind: ResourceKind, technology: string): string => {
    const key = `${kind}:${technology}`;
    // Compose resources first; Kubernetes ones only when Compose runs none of this technology,
    // so a production manifest never makes a local Compose datastore ambiguous.
    const compose = composeResources.get(key) ?? [];
    const candidates = compose.length > 0 ? compose : (k8sResources.get(key) ?? []);
    if (candidates.length === 1) return candidates[0]!;
    const id = `${RESOURCE_PREFIX[kind]}:${technology}`;
    const label = labels.get(key) ?? technology;
    const category = kind === 'external-system' ? categories.get(key) : undefined;
    if (!nodes.has(id)) {
      nodes.set(id, {
        id,
        rootId: null,
        type: kind,
        label,
        technology: label,
        confidence: 'inferred',
        reasons: new Set(['client-library']),
        outsideWorkspace: false,
        aliases: new Set(),
        properties: [],
        evidence: [],
        ...(category ? { category } : {}),
      });
      if (candidates.length > 1) {
        diagnostics.add(
          `Ambiguous resource: ${label} (${[...candidates].sort(compareCodeUnits).join(', ')})`,
        );
      }
    }
    return id;
  };
  for (const item of pending) {
    const target =
      typeof item.target === 'string'
        ? item.target
        : technologyNode(item.target.kind, item.target.technology);
    if (target === item.source || !nodes.has(item.source) || !nodes.has(target)) continue;
    const targetNode = nodes.get(target)!;
    if (
      target.startsWith('datastore:') ||
      target.startsWith('queue:') ||
      target.startsWith('external:')
    ) {
      targetNode.evidence.push(...item.evidence);
    }
    const key = pairKey(item.source, target, 'depends-on');
    const edge = edges.get(key) ?? {
      id: `depends-on:${item.source}->${target}`,
      type: 'depends-on' as const,
      source: item.source,
      target,
      confidence: 'inferred' as ViewConfidence,
      reasons: new Set<string>(),
      evidence: [],
    };
    if (item.confidence === 'observed') edge.confidence = 'observed';
    for (const reason of item.reasons) edge.reasons.add(reason);
    edge.evidence.push(...item.evidence);
    edges.set(key, edge);
  }

  // ---- Topics and jobs (spec §7): nodes of their own, facts stay on the package that states them ----
  const addEdge = (
    type: ViewEdgeType,
    source: string,
    target: string,
    confidence: ViewConfidence,
    reason: string,
    evidence: readonly ViewEvidence[],
  ): void => {
    const key = pairKey(source, target, type);
    const edge = edges.get(key) ?? {
      id: `${type}:${source}->${target}`,
      type,
      source,
      target,
      confidence,
      reasons: new Set<string>(),
      evidence: [],
    };
    if (confidence === 'observed') edge.confidence = 'observed';
    edge.reasons.add(reason);
    edge.evidence.push(...evidence);
    edges.set(key, edge);
  };
  // Ids use the masked, bounded label too: the view graph is printed and stored.
  const topicId = (rootId: string, technology: string, name: string): string =>
    `topic:${multiRoot ? `${rootId}/` : ''}${technology}:${sourceLabel(name)}`;
  const topicTechnologies = new Map<string, string>();
  for (const at of located) {
    const { fact } = at;
    if (fact.type !== 'topic') continue;
    const owner = packageNode(at, fact.package);
    if (!owner) continue;
    const id = topicId(at.rootId, fact.technology, fact.name);
    const evidence = fact.evidence.map((item) => view(at, item));
    const reason = `topic-${fact.direction === 'publishes' ? 'publish' : 'consume'}:${sourceLabel(fact.name)}`;
    const existing = nodes.get(id);
    if (existing) {
      if (fact.confidence === 'observed') existing.confidence = 'observed';
      existing.reasons.add(reason);
      existing.evidence.push(...evidence);
    } else {
      const repository = repositoryOf(at);
      nodes.set(id, {
        id,
        rootId: at.rootId,
        type: 'topic',
        label: sourceLabel(fact.name),
        technology:
          labels.get(`queue:${fact.technology}`) ??
          TOPIC_TECHNOLOGY_LABELS[fact.technology] ??
          fact.technology,
        confidence: fact.confidence,
        reasons: new Set([reason]),
        outsideWorkspace: false,
        aliases: new Set(),
        properties: [],
        evidence,
        ...(repository ? { repository } : {}),
      });
      topicTechnologies.set(id, fact.technology);
    }
    addEdge(fact.direction, owner.id, id, fact.confidence, reason, evidence);
  }
  for (const [id, technology] of topicTechnologies) {
    const key = `queue:${technology}`;
    if (!labels.has(key)) labels.set(key, TOPIC_TECHNOLOGY_LABELS[technology] ?? technology);
    const broker = technologyNode('queue', technology);
    const topic = nodes.get(id)!;
    nodes.get(broker)!.evidence.push(...topic.evidence);
    addEdge('depends-on', id, broker, 'inferred', `topic-broker:${technology}`, topic.evidence);
  }
  const consumersOf = (topic: string): string[] =>
    [...edges.values()]
      .filter((edge) => edge.type === 'consumes' && edge.target === topic)
      .map((edge) => edge.source);
  for (const at of located) {
    const { fact } = at;
    if (fact.type !== 'job') continue;
    const declaring = packageNode(at, fact.package);
    if (!declaring) continue;
    // A BullMQ repeat job runs where its queue is consumed; without one consumer, on the queue.
    let owner = declaring.id;
    if (fact.technology === 'bullmq' && fact.queue !== null) {
      const topic = topicId(at.rootId, 'bullmq', fact.queue);
      const consumers = consumersOf(topic);
      if (consumers.length === 1) owner = consumers[0]!;
      else if (nodes.has(topic)) owner = topic;
    }
    const evidence = fact.evidence.map((item) => view(at, item));
    const id = `job:${owner}#${evidence[0]?.path ?? ''}#${sourceLabel(fact.schedule)}`;
    const reason = `job-schedule:${sourceLabel(fact.schedule)}`;
    const existing = nodes.get(id);
    if (existing) existing.evidence.push(...evidence);
    else {
      const repository = repositoryOf(at);
      nodes.set(id, {
        id,
        rootId: at.rootId,
        type: 'job',
        label: sourceLabel(fact.schedule),
        technology: JOB_TECHNOLOGY_LABELS[fact.technology] ?? fact.technology,
        confidence: 'observed',
        reasons: new Set([reason]),
        outsideWorkspace: false,
        aliases: new Set(),
        properties: [],
        evidence,
        ...(repository ? { repository } : {}),
      });
    }
    addEdge('contains', owner, id, 'observed', reason, evidence);
  }
  // Kubernetes CronJobs: contained (inferred) by the package their image is named like, else
  // standalone, keyed by their workload.
  for (const { at, owner, workloadId, fact, evidence } of pendingCrons) {
    const schedule = sourceLabel(fact.schedule ?? '');
    const id = `job:${owner ?? workloadId}#${evidence[0]?.path ?? ''}#${schedule}`;
    const reason = `job-schedule:${schedule}`;
    const entry = viewDeployment(at, fact);
    const workloadReason = `k8s-workload:CronJob/${sourceLabel(fact.name)}`;
    const existing = nodes.get(id);
    if (existing) {
      existing.evidence.push(...evidence);
      existing.reasons.add(workloadReason);
    } else {
      const repository = repositoryOf(at);
      nodes.set(id, {
        id,
        rootId: at.rootId,
        type: 'job',
        label: schedule,
        technology: 'Kubernetes CronJob',
        confidence: 'observed',
        reasons: new Set([reason, workloadReason]),
        outsideWorkspace: false,
        aliases: new Set(),
        properties: [],
        evidence,
        ...(owner === null && entry ? { deployments: [entry] } : {}),
        ...(repository ? { repository } : {}),
      });
    }
    if (owner !== null) addEdge('contains', owner, id, 'inferred', reason, evidence);
  }

  // ---- Failures and output ----
  for (const failure of analysis.failures) {
    const label = repositories.get(failure.repositoryId)?.label ?? failure.repositoryId;
    diagnostics.add(
      `Analyzer failed: ${failure.analyzerId} in ${label}. Its findings were discarded.`,
    );
  }
  const gapKeys = new Set<string>();
  const uniqueGaps = gaps
    .filter((gap) => {
      const key = `${gap.path}\u0000${gap.analyzer}\u0000${gap.reason}`;
      if (gapKeys.has(key)) return false;
      gapKeys.add(key);
      return true;
    })
    .sort(
      (a, b) =>
        compareCodeUnits(a.path, b.path) ||
        compareCodeUnits(a.analyzer, b.analyzer) ||
        compareCodeUnits(a.reason, b.reason),
    );
  const crossRepository = multiRoot
    ? crossRepositorySummary(nodes, [...edges.values()], ambiguities, unresolvedDeclared)
    : undefined;
  return {
    version: 2,
    nodes: [...nodes.values()]
      .sort((a, b) => compareCodeUnits(a.id, b.id))
      .map((node): ArchitectureNode => ({
        id: node.id,
        type: node.type,
        label: node.label,
        technology: node.technology,
        confidence: node.confidence,
        reasons: [...node.reasons].sort(compareCodeUnits),
        outsideWorkspace: node.outsideWorkspace,
        aliases: [...node.aliases].sort(compareCodeUnits),
        origin: 'discovered',
        evidence: tidyEvidence(node.evidence, node.id.startsWith('package:')),
        ...(node.repository ? { repository: node.repository } : {}),
        ...(node.category ? { category: node.category } : {}),
        ...(node.properties.length > 0
          ? {
              properties: [...node.properties].sort(
                (a, b) =>
                  COMPOSE_PROPERTY_NAMES.indexOf(a.name) - COMPOSE_PROPERTY_NAMES.indexOf(b.name) ||
                  compareCodeUnits(a.evidence.path, b.evidence.path),
              ),
            }
          : {}),
        ...(node.routes
          ? {
              routes: [...node.routes].sort(
                (a, b) =>
                  compareCodeUnits(a.path, b.path) ||
                  compareCodeUnits(a.method, b.method) ||
                  byPlace(a.evidence, b.evidence),
              ),
            }
          : {}),
        ...(node.envNames ? { envNames: firstPerFile(node.envNames) } : {}),
        ...(node.deployments && node.deployments.length > 0
          ? {
              deployments: [...node.deployments].sort(
                (a, b) => byPlace(a.evidence, b.evidence) || compareCodeUnits(a.name, b.name),
              ),
            }
          : {}),
        ...(node.outboundCalls
          ? {
              outboundCalls: [...node.outboundCalls].sort((a, b) =>
                byPlace(a.evidence, b.evidence),
              ),
            }
          : {}),
      })),
    edges: [...edges.values()]
      .sort((a, b) => compareCodeUnits(a.id, b.id))
      .map((edge): ArchitectureEdge => ({
        id: edge.id,
        type: edge.type,
        source: edge.source,
        target: edge.target,
        confidence: edge.confidence,
        reasons: [...edge.reasons].sort(compareCodeUnits),
        origin: 'discovered',
        evidence: capImports(tidyEvidence(edge.evidence, edge.id.startsWith('dependency:'))),
      })),
    diagnostics: [...diagnostics].sort(compareCodeUnits),
    gaps: uniqueGaps,
    inspectedEntries: inventory.listedEntries,
    ...(crossRepository ? { crossRepository } : {}),
  };
}

/** The `crossRepository` summary of a multi-root graph; lists capped, totals exact. */
function crossRepositorySummary(
  nodes: ReadonlyMap<string, NodeDraft>,
  edges: readonly EdgeDraft[],
  ambiguities: readonly CrossRepositorySummary['ambiguous'][number][],
  unresolvedCalls: readonly CrossRepositorySummary['unresolved'][number][],
): CrossRepositorySummary {
  // User roots, not owning repositories: a root and its own nested repository (a submodule)
  // are one project, as in a single-root workspace.
  const repositoryOf = (id: string): string | undefined => nodes.get(id)?.rootId ?? undefined;
  const relations = edges
    .filter((edge) => {
      const source = repositoryOf(edge.source);
      const target = repositoryOf(edge.target);
      return source !== undefined && target !== undefined && source !== target;
    })
    .map((edge) => ({
      edgeId: edge.id,
      status: edge.confidence === 'observed' ? ('confirmed' as const) : ('inferred' as const),
      reasons: [...edge.reasons].sort(compareCodeUnits),
    }))
    .sort((a, b) => compareCodeUnits(a.edgeId, b.edgeId));
  const seen = new Set<string>();
  const ambiguous = ambiguities
    .filter((item) => {
      // One entry per reference, however many call sites repeat it.
      const key = JSON.stringify([item.code, item.sourceId, item.reference]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(
      (a, b) =>
        compareCodeUnits(a.code, b.code) ||
        compareCodeUnits(a.sourceId ?? '', b.sourceId ?? '') ||
        compareCodeUnits(a.reference, b.reference),
    );
  const unresolvedSeen = new Set<string>();
  const unresolved = unresolvedCalls
    .filter((item) => {
      const key = JSON.stringify([item.sourceId, item.target]);
      if (unresolvedSeen.has(key)) return false;
      unresolvedSeen.add(key);
      return true;
    })
    .sort(
      (a, b) => compareCodeUnits(a.sourceId, b.sourceId) || compareCodeUnits(a.target, b.target),
    );
  const topics = new Map<
    string,
    { technology: string; name: string; ids: string[]; repos: Set<string> }
  >();
  for (const node of nodes.values()) {
    if (node.type !== 'topic' || node.rootId === null) continue;
    // Ids are `topic:<root>/<technology>:<name>`; a name may contain '/' or ':'.
    const technology = node.id.slice(`topic:${node.rootId}/`.length).split(':')[0] ?? '';
    const key = `${technology}\u0000${node.label}`;
    const entry = topics.get(key) ?? { technology, name: node.label, ids: [], repos: new Set() };
    entry.ids.push(node.id);
    entry.repos.add(node.rootId);
    topics.set(key, entry);
  }
  const sharedTopics = [...topics.values()]
    .filter((entry) => entry.repos.size > 1)
    .map((entry) => ({
      technology: entry.technology,
      name: entry.name,
      topicIds: entry.ids.sort(compareCodeUnits),
    }))
    .sort(
      (a, b) => compareCodeUnits(a.technology, b.technology) || compareCodeUnits(a.name, b.name),
    );
  const cap = <T>(items: readonly T[]): T[] => items.slice(0, MAX_CROSS_REPOSITORY_ITEMS);
  return {
    relations: cap(relations),
    ambiguous: cap(ambiguous),
    unresolved: cap(unresolved),
    sharedTopics: cap(sharedTopics),
    totals: {
      relations: relations.length,
      ambiguous: ambiguous.length,
      unresolved: unresolved.length,
      sharedTopics: sharedTopics.length,
    },
  };
}
