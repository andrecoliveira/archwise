/*
 * Relations across repositories and the user's attestations (Phase 6c, spec 2026-11-30 §8–§9).
 * The graph's `crossRepository` summary and `/api/v1/attestations` are validated as unknown JSON.
 */

export interface CrossRepositorySummary {
  readonly relations: readonly {
    readonly edgeId: string;
    readonly status: 'confirmed' | 'inferred';
    readonly reasons: readonly string[];
  }[];
  readonly ambiguous: readonly {
    readonly sourceId: string | null;
    readonly reference: string;
    readonly candidates: readonly string[];
    readonly code: string;
  }[];
  readonly unresolved: readonly {
    readonly sourceId: string;
    readonly kind: 'call';
    readonly target: string;
    readonly code: string;
  }[];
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

export interface Attestation {
  readonly subjectKind: 'node' | 'edge';
  readonly subjectId: string;
  readonly verdict: 'confirmed' | 'rejected';
  readonly note: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

type Shape = Record<string, unknown>;
const isRecord = (value: unknown): value is Shape =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === 'string';
const isStrings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isString);
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;
const listOf = (value: unknown, item: (entry: Shape) => boolean): boolean =>
  Array.isArray(value) && value.every((entry) => isRecord(entry) && item(entry));

export function isCrossRepositorySummary(value: unknown): value is CrossRepositorySummary {
  if (!isRecord(value) || !isRecord(value.totals)) return false;
  const totals = value.totals;
  return (
    listOf(
      value.relations,
      (r) =>
        isString(r.edgeId) &&
        (r.status === 'confirmed' || r.status === 'inferred') &&
        isStrings(r.reasons),
    ) &&
    listOf(
      value.ambiguous,
      (a) =>
        (a.sourceId === null || isString(a.sourceId)) &&
        isString(a.reference) &&
        isStrings(a.candidates) &&
        isString(a.code),
    ) &&
    listOf(
      value.unresolved,
      (u) => isString(u.sourceId) && u.kind === 'call' && isString(u.target) && isString(u.code),
    ) &&
    listOf(
      value.sharedTopics,
      (t) => isString(t.technology) && isString(t.name) && isStrings(t.topicIds),
    ) &&
    isCount(totals.relations) &&
    isCount(totals.ambiguous) &&
    isCount(totals.unresolved) &&
    isCount(totals.sharedTopics)
  );
}

/** The summary of a served graph, or null (single root, older server, or invalid). */
export function crossRepositoryOf(graph: unknown): CrossRepositorySummary | null {
  return isRecord(graph) && isCrossRepositorySummary(graph.crossRepository)
    ? graph.crossRepository
    : null;
}

export function isAttestation(value: unknown): value is Attestation {
  return (
    isRecord(value) &&
    (value.subjectKind === 'node' || value.subjectKind === 'edge') &&
    isString(value.subjectId) &&
    (value.verdict === 'confirmed' || value.verdict === 'rejected') &&
    (value.note === null || isString(value.note)) &&
    isString(value.createdAt) &&
    isString(value.updatedAt)
  );
}

/** `edge:<id>` or `node:<id>`: one key per subject. */
export const attestationKey = (kind: 'node' | 'edge', id: string): string => `${kind}:${id}`;

/** The attestations by subject key; empty when the store is off or the server is older. */
export async function fetchAttestations(): Promise<ReadonlyMap<string, Attestation> | null> {
  try {
    const response = await fetch('/api/v1/attestations', { credentials: 'same-origin' });
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok || !isRecord(body) || !Array.isArray(body.attestations)) return null;
    const valid = body.attestations.filter(isAttestation);
    return new Map(valid.map((item) => [attestationKey(item.subjectKind, item.subjectId), item]));
  } catch {
    return null;
  }
}

/** Sets (or, with null, removes) the user's verdict on a subject; false when refused. */
export async function sendAttestation(
  kind: 'node' | 'edge',
  id: string,
  verdict: 'confirmed' | 'rejected' | null,
): Promise<boolean> {
  try {
    const response = await fetch(`/api/v1/attestations/${kind}/${encodeURIComponent(id)}`, {
      method: verdict === null ? 'DELETE' : 'PUT',
      credentials: 'same-origin',
      ...(verdict === null
        ? {}
        : {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ verdict }),
          }),
    });
    return response.ok || (verdict === null && response.status === 404);
  } catch {
    return false;
  }
}

/** Attestations whose subject is not in this graph: listed so they are never lost silently. */
export function orphanAttestations(
  attestations: ReadonlyMap<string, Attestation>,
  graph: { readonly nodes: readonly { id: string }[]; readonly edges: readonly { id: string }[] },
): Attestation[] {
  const present = new Set([
    ...graph.nodes.map((node) => attestationKey('node', node.id)),
    ...graph.edges.map((edge) => attestationKey('edge', edge.id)),
  ]);
  return [...attestations].filter(([key]) => !present.has(key)).map(([, item]) => item);
}

/** Ids the canvas draws as rejected by the user. */
export function rejectedIds(attestations: ReadonlyMap<string, Attestation>): ReadonlySet<string> {
  return new Set(
    [...attestations.values()]
      .filter((item) => item.verdict === 'rejected')
      .map((item) => item.subjectId),
  );
}

/** "Confirmed by you" or "Rejected by you", or null. */
export function verdictLine(attestation: Attestation | undefined): string | null {
  if (!attestation) return null;
  return attestation.verdict === 'confirmed' ? 'Confirmed by you' : 'Rejected by you';
}

const STATUS_LINES: Readonly<Record<string, string>> = {
  confirmed: 'Confirmed: evidence names both ends',
  inferred: 'Inferred: a rule matched declared names',
};

/** How the panel words a relation's status. */
export const statusLine = (status: 'confirmed' | 'inferred'): string => STATUS_LINES[status]!;

const CODE_LINES: Readonly<Record<string, string>> = {
  'ambiguous-call': 'matches several services, so nothing is drawn',
  'ambiguous-package-name': 'is declared by several packages, so dependencies on it are not drawn',
  'no-matching-service': 'matches no service in the workspace',
};

/** Why an ambiguous or unresolved reference is not drawn. */
export const codeLine = (code: string): string => CODE_LINES[code] ?? code;
