import { compareCodeUnits, containsSecretPattern, isValidLabel } from './primitives.js';

/*
 * The Sandbox operation log (Phase 7, spec 2026-11-30 sandbox §4). Every edit is one validated
 * operation; the state is always the replay of the log. Materializing a state over a base view
 * graph copies the base and never mutates it. Pure: no browser or Node API.
 */

export const SANDBOX_LIMITS = Object.freeze({
  operations: 2000,
  nodes: 100,
  links: 300,
  annotations: 200,
  annotationText: 1000,
  proposedLabel: 80,
  rps: 1_000_000,
  latencyMs: 120_000,
  replicas: 16,
  coordinate: 1_000_000,
});

export const SANDBOX_NODE_KINDS = ['service', 'cache', 'database', 'queue'] as const;
export type SandboxNodeKind = (typeof SANDBOX_NODE_KINDS)[number];
export const LINK_INTENTS = ['REQ', 'CACHE', 'DB', 'ASYNC', 'WORK'] as const;
export type LinkIntent = (typeof LINK_INTENTS)[number];
export const ANNOTATION_KINDS = ['decision', 'question', 'risk'] as const;
export type AnnotationKind = (typeof ANNOTATION_KINDS)[number];

const PROPOSED_ID = /^sandbox-[1-9][0-9]*$/;
const ANNOTATION_ID = /^note-[1-9][0-9]*$/;

export interface ProposedNode {
  readonly id: string;
  readonly label: string;
  readonly kind: SandboxNodeKind;
  readonly preset?: string;
  readonly x: number;
  readonly y: number;
}

export interface ProposedLink {
  readonly source: string;
  readonly target: string;
  readonly intent: LinkIntent;
}

export interface Annotation {
  readonly id: string;
  /** A proposed or discovered id; null for the whole Sandbox. */
  readonly target: string | null;
  readonly kind: AnnotationKind;
  readonly text: string;
}

export type NumericAssumption = 'capacity' | 'replicas' | 'latency' | 'hitRate';

export interface Assumptions {
  readonly inputRps: number;
  readonly preferredEntryId: string;
  readonly capacity: Readonly<Record<string, number>>;
  readonly replicas: Readonly<Record<string, number>>;
  readonly latency: Readonly<Record<string, number>>;
  readonly hitRate: Readonly<Record<string, number>>;
  readonly failed: Readonly<Record<string, boolean>>;
}

export interface SandboxState {
  readonly nodes: readonly ProposedNode[];
  readonly links: readonly ProposedLink[];
  readonly assumptions: Assumptions;
  /** Discovered ids marked removed in this proposal, sorted. */
  readonly removed: { readonly nodes: readonly string[]; readonly edges: readonly string[] };
  /** Discovered node ids renamed in this proposal. */
  readonly relabelled: Readonly<Record<string, string>>;
  readonly annotations: readonly Annotation[];
}

export type SandboxOperation =
  | ({ readonly op: 'add-node' } & ProposedNode)
  | {
      readonly op: 'update-node';
      readonly id: string;
      readonly label?: string;
      readonly kind?: SandboxNodeKind;
      readonly preset?: string | null;
      readonly x?: number;
      readonly y?: number;
    }
  | { readonly op: 'remove-node'; readonly id: string }
  | ({ readonly op: 'add-link' } & ProposedLink)
  | {
      readonly op: 'update-link';
      readonly source: string;
      readonly target: string;
      readonly intent: LinkIntent;
    }
  | { readonly op: 'remove-link'; readonly source: string; readonly target: string }
  | { readonly op: 'set-input-rps'; readonly value: number }
  | { readonly op: 'set-entry'; readonly id: string }
  | {
      readonly op: 'set-assumption';
      readonly key: NumericAssumption;
      readonly id: string;
      readonly value: number | null;
    }
  | { readonly op: 'set-failed'; readonly id: string; readonly value: boolean }
  | { readonly op: 'mark-removed'; readonly subject: 'node' | 'edge'; readonly id: string }
  | { readonly op: 'restore'; readonly subject: 'node' | 'edge'; readonly id: string }
  | { readonly op: 'relabel'; readonly id: string; readonly label: string | null }
  | ({ readonly op: 'annotate' } & Annotation)
  | { readonly op: 'remove-annotation'; readonly id: string };

/** What a base view graph offers the log: ids to target, and labels to compare. */
export interface SandboxBase {
  readonly nodes: readonly { readonly id: string; readonly label: string }[];
  readonly edges: readonly {
    readonly id: string;
    readonly source: string;
    readonly target: string;
  }[];
}

export type OperationIssue =
  | 'invalid-operation'
  | 'unknown-target'
  | 'duplicate'
  | 'not-discovered'
  | 'invalid-label'
  | 'secret-pattern'
  | 'out-of-range'
  | 'limit';

export type ApplyResult =
  | { readonly ok: true; readonly state: SandboxState }
  | { readonly ok: false; readonly issue: OperationIssue };

export const EMPTY_ASSUMPTIONS: Assumptions = Object.freeze({
  inputRps: 100,
  preferredEntryId: '',
  capacity: {},
  replicas: {},
  latency: {},
  hitRate: {},
  failed: {},
});

export const EMPTY_SANDBOX_STATE: SandboxState = Object.freeze({
  nodes: [],
  links: [],
  assumptions: EMPTY_ASSUMPTIONS,
  removed: { nodes: [], edges: [] },
  relabelled: {},
  annotations: [],
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const between = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const oneOf = <T extends string>(value: unknown, values: readonly T[]): value is T =>
  typeof value === 'string' && (values as readonly string[]).includes(value);

function labelIssue(label: unknown, max: number): OperationIssue | null {
  if (typeof label !== 'string' || !isValidLabel(label) || label.length > max) {
    return 'invalid-label';
  }
  return containsSecretPattern(label) ? 'secret-pattern' : null;
}

const NUMERIC_RANGES: Readonly<Record<NumericAssumption, readonly [number, number]>> = {
  capacity: [0, SANDBOX_LIMITS.rps],
  replicas: [1, SANDBOX_LIMITS.replicas],
  latency: [0, SANDBOX_LIMITS.latencyMs],
  hitRate: [0, 1],
};

const withoutKey = <T>(map: Readonly<Record<string, T>>, key: string): Record<string, T> => {
  const copy = { ...map };
  delete copy[key];
  return copy;
};
const sortedInsert = (list: readonly string[], id: string): string[] =>
  [...list, id].sort(compareCodeUnits);
const linkKey = (link: { source: string; target: string }): string =>
  JSON.stringify([link.source, link.target]);

/** The base's id sets, built once per base object: a replay applies thousands of operations. */
const baseIndexes = new WeakMap<SandboxBase, { nodes: Set<string>; edges: Set<string> }>();
function indexOf(base: SandboxBase): { nodes: Set<string>; edges: Set<string> } {
  let index = baseIndexes.get(base);
  if (!index) {
    index = {
      nodes: new Set(base.nodes.map((node) => node.id)),
      edges: new Set(base.edges.map((edge) => edge.id)),
    };
    baseIndexes.set(base, index);
  }
  return index;
}

/** `sandbox-12` → 12: ids order by creation, whatever their digit count. */
const serial = (id: string): number => Number(id.slice(id.lastIndexOf('-') + 1));
const bySerial = (a: string, b: string): number => serial(a) - serial(b) || compareCodeUnits(a, b);

/**
 * One order for equal content: nodes and annotations by id, links by endpoints. So a state
 * reached by any sequence of operations, or by a diff, compares equal.
 */
function canonical(state: SandboxState): SandboxState {
  return {
    ...state,
    nodes: [...state.nodes].sort((a, b) => bySerial(a.id, b.id)),
    links: [...state.links].sort(
      (a, b) => bySerial(a.source, b.source) || bySerial(a.target, b.target),
    ),
    annotations: [...state.annotations].sort((a, b) => bySerial(a.id, b.id)),
  };
}

/** Shape check of untrusted JSON, before an operation is applied. */
export function isSandboxOperation(value: unknown): value is SandboxOperation {
  if (!isRecord(value) || typeof value.op !== 'string') return false;
  const str = (key: string) => typeof value[key] === 'string';
  switch (value.op) {
    case 'add-node':
      return (
        str('id') &&
        str('label') &&
        oneOf(value.kind, SANDBOX_NODE_KINDS) &&
        (value.preset === undefined || str('preset')) &&
        typeof value.x === 'number' &&
        typeof value.y === 'number'
      );
    case 'update-node':
      return (
        str('id') &&
        (value.label === undefined || str('label')) &&
        (value.kind === undefined || oneOf(value.kind, SANDBOX_NODE_KINDS)) &&
        (value.preset === undefined || value.preset === null || str('preset')) &&
        (value.x === undefined || typeof value.x === 'number') &&
        (value.y === undefined || typeof value.y === 'number')
      );
    case 'remove-node':
    case 'set-entry':
    case 'remove-annotation':
      return str('id');
    case 'add-link':
    case 'update-link':
      return str('source') && str('target') && oneOf(value.intent, LINK_INTENTS);
    case 'remove-link':
      return str('source') && str('target');
    case 'set-input-rps':
      return typeof value.value === 'number';
    case 'set-assumption':
      return (
        oneOf(value.key, ['capacity', 'replicas', 'latency', 'hitRate'] as const) &&
        str('id') &&
        (value.value === null || typeof value.value === 'number')
      );
    case 'set-failed':
      return str('id') && typeof value.value === 'boolean';
    case 'mark-removed':
    case 'restore':
      return (value.subject === 'node' || value.subject === 'edge') && str('id');
    case 'relabel':
      return str('id') && (value.label === null || str('label'));
    case 'annotate':
      return (
        str('id') &&
        (value.target === null || str('target')) &&
        oneOf(value.kind, ANNOTATION_KINDS) &&
        str('text')
      );
    default:
      return false;
  }
}

/** Applies one operation; refuses it (with a reason) instead of producing an invalid state. */
export function applyOperation(
  state: SandboxState,
  operation: SandboxOperation,
  base: SandboxBase,
): ApplyResult {
  const fail = (issue: OperationIssue): ApplyResult => ({ ok: false, issue });
  const ok = (next: SandboxState): ApplyResult => ({ ok: true, state: canonical(next) });
  if (!isSandboxOperation(operation)) return fail('invalid-operation');
  const proposed = new Map(state.nodes.map((node) => [node.id, node]));
  const { nodes: discoveredNodes, edges: discoveredEdges } = indexOf(base);
  const a = state.assumptions;
  switch (operation.op) {
    case 'add-node': {
      if (!PROPOSED_ID.test(operation.id)) return fail('invalid-operation');
      if (proposed.has(operation.id) || discoveredNodes.has(operation.id)) return fail('duplicate');
      if (state.nodes.length >= SANDBOX_LIMITS.nodes) return fail('limit');
      const issue = labelIssue(operation.label, SANDBOX_LIMITS.proposedLabel);
      if (issue) return fail(issue);
      const c = SANDBOX_LIMITS.coordinate;
      if (!between(operation.x, -c, c) || !between(operation.y, -c, c)) return fail('out-of-range');
      const node: ProposedNode = {
        id: operation.id,
        label: operation.label,
        kind: operation.kind,
        ...(operation.preset === undefined ? {} : { preset: operation.preset }),
        x: operation.x,
        y: operation.y,
      };
      return ok({ ...state, nodes: [...state.nodes, node] });
    }
    case 'update-node': {
      const node = proposed.get(operation.id);
      if (!node) return fail('unknown-target');
      if (operation.label !== undefined) {
        const issue = labelIssue(operation.label, SANDBOX_LIMITS.proposedLabel);
        if (issue) return fail(issue);
      }
      const c = SANDBOX_LIMITS.coordinate;
      if (
        (operation.x !== undefined && !between(operation.x, -c, c)) ||
        (operation.y !== undefined && !between(operation.y, -c, c))
      ) {
        return fail('out-of-range');
      }
      const preset = operation.preset === undefined ? node.preset : (operation.preset ?? undefined);
      const next: ProposedNode = {
        id: node.id,
        label: node.label,
        kind: node.kind,
        x: node.x,
        y: node.y,
        ...(operation.label === undefined ? {} : { label: operation.label }),
        ...(operation.kind === undefined ? {} : { kind: operation.kind }),
        ...(preset === undefined ? {} : { preset }),
        ...(operation.x === undefined ? {} : { x: operation.x }),
        ...(operation.y === undefined ? {} : { y: operation.y }),
      };
      return ok({
        ...state,
        nodes: state.nodes.map((item) => (item.id === node.id ? next : item)),
      });
    }
    case 'remove-node': {
      if (!proposed.has(operation.id)) return fail('unknown-target');
      const id = operation.id;
      return ok({
        ...state,
        nodes: state.nodes.filter((node) => node.id !== id),
        links: state.links.filter((link) => link.source !== id && link.target !== id),
        assumptions: {
          ...a,
          preferredEntryId: a.preferredEntryId === id ? '' : a.preferredEntryId,
          capacity: withoutKey(a.capacity, id),
          replicas: withoutKey(a.replicas, id),
          latency: withoutKey(a.latency, id),
          hitRate: withoutKey(a.hitRate, id),
          failed: withoutKey(a.failed, id),
        },
        annotations: state.annotations.filter((note) => note.target !== id),
      });
    }
    case 'add-link': {
      if (!proposed.has(operation.source) || !proposed.has(operation.target)) {
        return fail('unknown-target');
      }
      if (operation.source === operation.target) return fail('invalid-operation');
      if (state.links.some((link) => linkKey(link) === linkKey(operation)))
        return fail('duplicate');
      if (state.links.length >= SANDBOX_LIMITS.links) return fail('limit');
      const link: ProposedLink = {
        source: operation.source,
        target: operation.target,
        intent: operation.intent,
      };
      return ok({ ...state, links: [...state.links, link] });
    }
    case 'update-link': {
      const key = linkKey(operation);
      if (!state.links.some((link) => linkKey(link) === key)) return fail('unknown-target');
      return ok({
        ...state,
        links: state.links.map((link) =>
          linkKey(link) === key ? { ...link, intent: operation.intent } : link,
        ),
      });
    }
    case 'remove-link': {
      const key = linkKey(operation);
      if (!state.links.some((link) => linkKey(link) === key)) return fail('unknown-target');
      return ok({ ...state, links: state.links.filter((link) => linkKey(link) !== key) });
    }
    case 'set-input-rps':
      if (!between(operation.value, 0, SANDBOX_LIMITS.rps)) return fail('out-of-range');
      return ok({ ...state, assumptions: { ...a, inputRps: operation.value } });
    case 'set-entry':
      if (operation.id !== '' && !proposed.has(operation.id)) return fail('unknown-target');
      return ok({ ...state, assumptions: { ...a, preferredEntryId: operation.id } });
    case 'set-assumption': {
      if (!proposed.has(operation.id)) return fail('unknown-target');
      const [min, max] = NUMERIC_RANGES[operation.key];
      if (operation.value !== null) {
        if (!between(operation.value, min, max)) return fail('out-of-range');
        if (operation.key === 'replicas' && !Number.isInteger(operation.value)) {
          return fail('out-of-range');
        }
      }
      const map = a[operation.key];
      const next =
        operation.value === null
          ? withoutKey(map, operation.id)
          : { ...map, [operation.id]: operation.value };
      return ok({ ...state, assumptions: { ...a, [operation.key]: next } });
    }
    case 'set-failed': {
      if (!proposed.has(operation.id)) return fail('unknown-target');
      const failed = operation.value
        ? { ...a.failed, [operation.id]: true }
        : withoutKey(a.failed, operation.id);
      return ok({ ...state, assumptions: { ...a, failed } });
    }
    case 'mark-removed':
    case 'restore': {
      const known = operation.subject === 'node' ? discoveredNodes : discoveredEdges;
      if (!known.has(operation.id)) {
        return fail(proposed.has(operation.id) ? 'not-discovered' : 'unknown-target');
      }
      const key = operation.subject === 'node' ? 'nodes' : 'edges';
      const list = state.removed[key];
      const present = list.includes(operation.id);
      if (operation.op === 'mark-removed' && present) return fail('duplicate');
      if (operation.op === 'restore' && !present) return fail('unknown-target');
      const next =
        operation.op === 'mark-removed'
          ? sortedInsert(list, operation.id)
          : list.filter((id) => id !== operation.id);
      return ok({ ...state, removed: { ...state.removed, [key]: next } });
    }
    case 'relabel': {
      if (!discoveredNodes.has(operation.id)) {
        return fail(proposed.has(operation.id) ? 'not-discovered' : 'unknown-target');
      }
      if (operation.label === null) {
        if (!(operation.id in state.relabelled)) return fail('unknown-target');
        return ok({ ...state, relabelled: withoutKey(state.relabelled, operation.id) });
      }
      const issue = labelIssue(operation.label, 256);
      if (issue) return fail(issue);
      return ok({ ...state, relabelled: { ...state.relabelled, [operation.id]: operation.label } });
    }
    case 'annotate': {
      if (!ANNOTATION_ID.test(operation.id)) return fail('invalid-operation');
      if (state.annotations.some((note) => note.id === operation.id)) return fail('duplicate');
      if (state.annotations.length >= SANDBOX_LIMITS.annotations) return fail('limit');
      if (
        operation.target !== null &&
        !proposed.has(operation.target) &&
        !discoveredNodes.has(operation.target) &&
        !discoveredEdges.has(operation.target)
      ) {
        return fail('unknown-target');
      }
      const text = operation.text.trim();
      if (text.length === 0 || text.length > SANDBOX_LIMITS.annotationText)
        return fail('invalid-label');
      // eslint-disable-next-line no-control-regex
      if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(text)) return fail('invalid-label');
      if (containsSecretPattern(text)) return fail('secret-pattern');
      const note: Annotation = {
        id: operation.id,
        target: operation.target,
        kind: operation.kind,
        text,
      };
      return ok({ ...state, annotations: [...state.annotations, note] });
    }
    case 'remove-annotation':
      if (!state.annotations.some((note) => note.id === operation.id))
        return fail('unknown-target');
      return ok({
        ...state,
        annotations: state.annotations.filter((note) => note.id !== operation.id),
      });
  }
}

export type ReplayResult =
  | { readonly ok: true; readonly state: SandboxState }
  | { readonly ok: false; readonly index: number; readonly issue: OperationIssue };

/** Folds operations from the empty state; stops at the first refused one. */
export function replay(base: SandboxBase, operations: readonly unknown[]): ReplayResult {
  if (operations.length > SANDBOX_LIMITS.operations) {
    return { ok: false, index: SANDBOX_LIMITS.operations, issue: 'limit' };
  }
  let state = EMPTY_SANDBOX_STATE;
  for (const [index, operation] of operations.entries()) {
    if (!isSandboxOperation(operation)) return { ok: false, index, issue: 'invalid-operation' };
    const result = applyOperation(state, operation, base);
    if (!result.ok) return { ok: false, index, issue: result.issue };
    state = result.state;
  }
  return { ok: true, state };
}

/**
 * The operations that turn `from` into `to`, in an order that always applies: removals and
 * restores first, then additions, then updates and settings.
 */
export function diffStates(from: SandboxState, to: SandboxState): SandboxOperation[] {
  const ops: SandboxOperation[] = [];
  const fromNodes = new Map(from.nodes.map((node) => [node.id, node]));
  const toNodes = new Map(to.nodes.map((node) => [node.id, node]));
  const fromLinks = new Map(from.links.map((link) => [linkKey(link), link]));
  const toLinks = new Map(to.links.map((link) => [linkKey(link), link]));
  const fromNotes = new Map(from.annotations.map((note) => [note.id, note]));
  const toNotes = new Map(to.annotations.map((note) => [note.id, note]));

  // Removals: annotations, links, then nodes (a node removal also drops its links).
  for (const note of from.annotations) {
    const next = toNotes.get(note.id);
    if (!next || JSON.stringify(next) !== JSON.stringify(note)) {
      ops.push({ op: 'remove-annotation', id: note.id });
    }
  }
  for (const [key, link] of fromLinks) {
    if (!toLinks.has(key) && toNodes.has(link.source) && toNodes.has(link.target)) {
      ops.push({ op: 'remove-link', source: link.source, target: link.target });
    }
  }
  for (const node of from.nodes) {
    if (!toNodes.has(node.id)) ops.push({ op: 'remove-node', id: node.id });
  }
  for (const subject of ['node', 'edge'] as const) {
    const key = subject === 'node' ? 'nodes' : 'edges';
    const target = new Set(to.removed[key]);
    const source = new Set(from.removed[key]);
    for (const id of from.removed[key])
      if (!target.has(id)) ops.push({ op: 'restore', subject, id });
    for (const id of to.removed[key])
      if (!source.has(id)) ops.push({ op: 'mark-removed', subject, id });
  }
  for (const id of Object.keys(from.relabelled)) {
    if (!(id in to.relabelled)) ops.push({ op: 'relabel', id, label: null });
  }
  for (const [id, label] of Object.entries(to.relabelled)) {
    if (from.relabelled[id] !== label) ops.push({ op: 'relabel', id, label });
  }

  // Additions and updates.
  for (const node of to.nodes) {
    const old = fromNodes.get(node.id);
    if (!old) {
      ops.push({ op: 'add-node', ...node });
      continue;
    }
    const changes: {
      label?: string;
      kind?: SandboxNodeKind;
      preset?: string | null;
      x?: number;
      y?: number;
    } = {};
    if (old.label !== node.label) changes.label = node.label;
    if (old.kind !== node.kind) changes.kind = node.kind;
    if (old.preset !== node.preset) changes.preset = node.preset ?? null;
    if (old.x !== node.x) changes.x = node.x;
    if (old.y !== node.y) changes.y = node.y;
    if (Object.keys(changes).length > 0) ops.push({ op: 'update-node', id: node.id, ...changes });
  }
  for (const [key, link] of toLinks) {
    const old = fromLinks.get(key);
    const oldUsable =
      old && fromNodes.has(old.source) && toNodes.has(old.source) && toNodes.has(old.target);
    if (!old || !oldUsable) ops.push({ op: 'add-link', ...link });
    else if (old.intent !== link.intent) {
      ops.push({
        op: 'update-link',
        source: link.source,
        target: link.target,
        intent: link.intent,
      });
    }
  }
  for (const note of to.annotations) {
    const old = fromNotes.get(note.id);
    if (!old || JSON.stringify(old) !== JSON.stringify(note)) ops.push({ op: 'annotate', ...note });
  }

  // Settings.
  const fa = from.assumptions;
  const ta = to.assumptions;
  if (fa.inputRps !== ta.inputRps) ops.push({ op: 'set-input-rps', value: ta.inputRps });
  // An entry that pointed at a removed node was already cleared by the removal.
  const entryAfterRemovals = toNodes.has(fa.preferredEntryId) ? fa.preferredEntryId : '';
  if (entryAfterRemovals !== ta.preferredEntryId)
    ops.push({ op: 'set-entry', id: ta.preferredEntryId });
  for (const key of ['capacity', 'replicas', 'latency', 'hitRate'] as const) {
    const ids = new Set([...Object.keys(fa[key]), ...Object.keys(ta[key])]);
    for (const id of [...ids].sort(compareCodeUnits)) {
      if (!toNodes.has(id)) continue;
      const before = fromNodes.has(id) ? fa[key][id] : undefined;
      const after = ta[key][id];
      if (before !== after) ops.push({ op: 'set-assumption', key, id, value: after ?? null });
    }
  }
  const failedIds = new Set([...Object.keys(fa.failed), ...Object.keys(ta.failed)]);
  for (const id of [...failedIds].sort(compareCodeUnits)) {
    if (!toNodes.has(id)) continue;
    const before = fromNodes.has(id) && fa.failed[id] === true;
    const after = ta.failed[id] === true;
    if (before !== after) ops.push({ op: 'set-failed', id, value: after });
  }
  return ops;
}

export type ElementOrigin = 'discovered' | 'proposed' | 'removed' | 'changed';

export interface DerivedGraph<N, E> {
  readonly nodes: readonly {
    readonly node: N;
    readonly origin: ElementOrigin;
    readonly label: string;
  }[];
  readonly edges: readonly { readonly edge: E; readonly origin: ElementOrigin }[];
  readonly proposed: readonly ProposedNode[];
  readonly links: readonly ProposedLink[];
  readonly annotations: readonly Annotation[];
}

/**
 * The base with the proposal applied: each discovered element tagged with its origin, plus the
 * proposed nodes and links. The base objects are referenced, never copied into or changed.
 */
export function materialize<
  N extends { readonly id: string; readonly label: string },
  E extends { readonly id: string; readonly source: string; readonly target: string },
>(
  base: { readonly nodes: readonly N[]; readonly edges: readonly E[] },
  state: SandboxState,
): DerivedGraph<N, E> {
  const removedNodes = new Set(state.removed.nodes);
  const removedEdges = new Set(state.removed.edges);
  return {
    nodes: base.nodes.map((node) => {
      const relabel = state.relabelled[node.id];
      return {
        node,
        origin: removedNodes.has(node.id)
          ? 'removed'
          : relabel !== undefined
            ? 'changed'
            : 'discovered',
        label: relabel ?? node.label,
      };
    }),
    edges: base.edges.map((edge) => ({
      edge,
      origin:
        removedEdges.has(edge.id) || removedNodes.has(edge.source) || removedNodes.has(edge.target)
          ? 'removed'
          : 'discovered',
    })),
    proposed: state.nodes,
    links: state.links,
    annotations: state.annotations,
  };
}

export type RebaseReason = 'target-missing' | 'duplicate' | 'invalid';

export interface RebaseConflict {
  /** Position of the operation in the replayed log. */
  readonly index: number;
  readonly operation: SandboxOperation;
  readonly reason: RebaseReason;
}

export interface RebasePlan {
  /** Operations that still apply to the new base, in order. */
  readonly kept: readonly { readonly index: number; readonly operation: SandboxOperation }[];
  readonly conflicts: readonly RebaseConflict[];
}

/**
 * Replays a proposal over a newer base (Phase 7d). An operation that still applies is kept; one
 * that does not (its discovered target is gone, its id now clashes) becomes a conflict for the
 * user to resolve. Nothing is decided here.
 */
export function planRebase(base: SandboxBase, operations: readonly SandboxOperation[]): RebasePlan {
  let state = EMPTY_SANDBOX_STATE;
  const kept: { index: number; operation: SandboxOperation }[] = [];
  const conflicts: RebaseConflict[] = [];
  // A proposed id the new base now discovers is not that component: later steps that refer to
  // it are conflicts too, never silently re-aimed at the discovered one.
  const clashing = new Set<string>();
  operations.forEach((operation, index) => {
    if (referencedIds(operation).some((id) => clashing.has(id))) {
      conflicts.push({ index, operation, reason: 'target-missing' });
      return;
    }
    const applied = applyOperation(state, operation, base);
    if (applied.ok) {
      state = applied.state;
      kept.push({ index, operation });
    } else {
      const reason: RebaseReason =
        applied.issue === 'unknown-target' || applied.issue === 'not-discovered'
          ? 'target-missing'
          : applied.issue === 'duplicate'
            ? 'duplicate'
            : 'invalid';
      if (reason === 'duplicate' && operation.op === 'add-node') clashing.add(operation.id);
      conflicts.push({ index, operation, reason });
    }
  });
  return { kept, conflicts };
}

export type RebaseResolution = 'keep' | 'accept' | 'discard';

/** One line naming what an operation proposed, for the notes a rebase leaves. */
export function describeOperation(operation: SandboxOperation): string {
  switch (operation.op) {
    case 'mark-removed':
      return `remove ${operation.subject} ${operation.id}`;
    case 'restore':
      return `restore ${operation.subject} ${operation.id}`;
    case 'relabel':
      return operation.label === null
        ? `use the discovered name of ${operation.id}`
        : `rename ${operation.id} to “${operation.label}”`;
    case 'annotate':
      return `note on ${operation.target ?? 'the Sandbox'}: ${operation.text}`;
    case 'add-node':
      return `add ${operation.label}`;
    default:
      return operation.op;
  }
}

export type RebaseOutcome =
  | { readonly ok: true; readonly operations: readonly SandboxOperation[] }
  | { readonly ok: false; readonly unresolved: readonly number[]; readonly notesFull?: boolean };

/** The ids an operation refers to (its own, its endpoints, its target). */
function referencedIds(operation: SandboxOperation): string[] {
  switch (operation.op) {
    case 'add-link':
    case 'update-link':
    case 'remove-link':
      return [operation.source, operation.target];
    case 'annotate':
      return operation.target === null ? [] : [operation.target];
    case 'remove-annotation':
    case 'set-input-rps':
      return [];
    default:
      return 'id' in operation ? [operation.id] : [];
  }
}

/**
 * Finishes a rebase once every conflict has a resolution (none is chosen silently). Kept
 * operations stay; "accept" drops a conflicting one in favour of the new reality; "keep" and
 * "discard" also drop it, and leave a question note recording what it proposed.
 */
export function resolveRebase(
  plan: RebasePlan,
  resolutions: ReadonlyMap<number, RebaseResolution>,
  base: SandboxBase,
): RebaseOutcome {
  const unresolved = plan.conflicts
    .filter((conflict) => !resolutions.has(conflict.index))
    .map((conflict) => conflict.index);
  if (unresolved.length > 0) return { ok: false, unresolved };
  const operations: SandboxOperation[] = plan.kept.map((item) => item.operation);
  let state = EMPTY_SANDBOX_STATE;
  for (const operation of operations) {
    const applied = applyOperation(state, operation, base);
    if (applied.ok) state = applied.state;
  }
  let serial = Math.max(0, ...state.annotations.map((note) => Number(note.id.slice(5))));
  for (const conflict of plan.conflicts) {
    const choice = resolutions.get(conflict.index)!;
    if (choice === 'accept') continue;
    const verb = choice === 'keep' ? 'Kept for review after a rebase' : 'Discarded in a rebase';
    const text = `${verb}: ${describeOperation(conflict.operation)}`.slice(
      0,
      SANDBOX_LIMITS.annotationText,
    );
    const note: SandboxOperation = {
      op: 'annotate',
      id: `note-${++serial}`,
      target: null,
      kind: 'question',
      text,
    };
    const applied = applyOperation(state, note, base);
    // The note records the user's choice; when there is no room for it, the rebase stops.
    if (!applied.ok) return { ok: false, unresolved: [], notesFull: true };
    state = applied.state;
    operations.push(note);
  }
  return { ok: true, operations };
}
