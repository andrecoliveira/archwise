import {
  containsSecretPattern,
  createRevision,
  isValidLabel,
  type GraphRevision,
  type ValidationIssue,
} from '@archwise/domain';
import { serializeGraphRevision } from '@archwise/schemas';
import type {
  Attestation,
  Clock,
  RevisionEntry,
  Digest,
  IdGenerator,
  Store,
  StoredRevision,
  StoredScan,
  StoredSession,
} from './ports.js';
import { inspectSandboxText } from './sandbox-text.js';

export interface SessionSummary {
  readonly id: string;
  readonly label: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly componentCount: number;
  readonly hasSnapshots: boolean;
  readonly baseIsCurrent: boolean;
}

export interface SessionDetail extends SessionSummary {
  readonly sandbox: string;
  readonly view: string;
}

export type ServiceError =
  | 'not-found'
  | 'too-large'
  | 'invalid-sandbox'
  | 'invalid-label'
  | 'invalid-attestation'
  | 'stale-base';

export const MAX_TIMELINE = 100;

export interface TimelineEntry extends RevisionEntry {
  readonly current: boolean;
  readonly label: string;
}

/** "First revision", "2 added · 1 changed · reanalyzed 1 of 7", "No graph changes", or "Recorded". */
export function revisionLabel(entry: RevisionEntry, scan: StoredScan | null): string {
  if (entry.parentRevisionId === null) return 'First revision';
  if (!scan?.changes) return 'Recorded';
  const { added, changed, removed } = scan.changes;
  const parts = [
    ...(added > 0 ? [`${added} added`] : []),
    ...(changed > 0 ? [`${changed} changed`] : []),
    ...(removed > 0 ? [`${removed} removed`] : []),
  ];
  if (scan.analyses && scan.analyses.total > 0) {
    parts.push(
      `reanalyzed ${scan.analyses.total - scan.analyses.reused} of ${scan.analyses.total}`,
    );
  }
  return parts.length === 0 ? 'No graph changes' : parts.join(' · ');
}

/** Limits of an attestation (spec 2026-11-30 §9). */
export const MAX_ATTESTATION_SUBJECT_BYTES = 512;
export const MAX_ATTESTATION_NOTE_LENGTH = 500;

/** An attestation as the API returns it. */
export type AttestationView = Omit<Attestation, 'workspaceId'>;
export type ServiceResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: ServiceError };

export interface RevisionIds {
  readonly revisionId: string;
  readonly workspaceId: string;
  readonly parentRevisionId: string | null;
  readonly createdAt: string;
}

export interface DiscoveryInput {
  readonly rootPath: string;
  readonly view: string;
  /**
   * The view content that must match for a revision to be reused (e.g. framework labels and
   * diagnostic text the canonical revision does not carry), excluding volatile counters.
   */
  readonly viewIdentity: string;
  readonly build: (ids: RevisionIds) => GraphRevision;
  /** The scan that produced this discovery; recorded against the resolved revision. */
  readonly scan?: Omit<StoredScan, 'id' | 'workspaceId' | 'revisionId'>;
}

export interface SessionServiceDeps {
  readonly store: Store;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly digest: Digest;
}

export class RevisionInvalidError extends Error {
  readonly issues: readonly ValidationIssue[];
  constructor(issues: readonly ValidationIssue[]) {
    super('Discovered graph is not a valid archwise.graph revision');
    this.name = 'RevisionInvalidError';
    this.issues = issues;
  }
}

const fail = (error: ServiceError): { readonly ok: false; readonly error: ServiceError } => ({
  ok: false,
  error,
});

const viewOf = (attestation: Attestation): AttestationView => ({
  subjectKind: attestation.subjectKind,
  subjectId: attestation.subjectId,
  verdict: attestation.verdict,
  note: attestation.note,
  createdAt: attestation.createdAt,
  updatedAt: attestation.updatedAt,
});

const defaultLabel = (count: number): string =>
  `Sandbox · ${count} component${count === 1 ? '' : 's'}`;

/**
 * Fingerprint of the discovered content: the canonical revision (independent of identity,
 * time and parent) plus the view identity, so a changed view never reuses a stale stored view.
 */
function fingerprint(revision: GraphRevision, viewIdentity: string, digest: Digest): string {
  const serialized = serializeGraphRevision({
    ...revision,
    id: 'rev-fingerprint',
    createdAt: '1970-01-01T00:00:00.000Z',
    parentRevisionId: null,
  });
  if (!serialized.ok) throw new RevisionInvalidError(serialized.issues);
  return digest.sha256Hex(`${serialized.value}\n${viewIdentity}`);
}

/**
 * Sessions for one workspace and one discovery run. Each run reserves a fresh session that is
 * persisted only on its first Sandbox save; resuming continues a stored session in place.
 */
export class SessionService {
  readonly workspaceId: string;
  readonly currentRevisionId: string;
  readonly #deps: SessionServiceDeps;
  #current: { id: string; persisted: boolean };
  /** The revision a continued reserved session was started on; null for this one's own. */
  #reservedBase: string | null = null;

  private constructor(deps: SessionServiceDeps, workspaceId: string, revisionId: string) {
    this.#deps = deps;
    this.workspaceId = workspaceId;
    this.currentRevisionId = revisionId;
    this.#current = { id: deps.ids.next('ses'), persisted: false };
  }

  static open(deps: SessionServiceDeps, discovery: DiscoveryInput): ServiceResult<SessionService> {
    const { store, clock, ids, digest } = deps;
    const workspace = store.workspaces.resolve(discovery.rootPath, ids.next('ws'), clock.now());
    const latest = store.revisions.latest(workspace.id);
    const created = createRevision(
      discovery.build({
        revisionId: ids.next('rev'),
        workspaceId: workspace.id,
        parentRevisionId: latest?.id ?? null,
        createdAt: clock.now(),
      }),
    );
    if (!created.ok) throw new RevisionInvalidError(created.issues);
    const print = fingerprint(created.value, discovery.viewIdentity, digest);
    let revisionId = created.value.id;
    if (latest && latest.fingerprint === print) {
      revisionId = latest.id;
    } else {
      store.revisions.insert({
        id: created.value.id,
        workspaceId: workspace.id,
        fingerprint: print,
        createdAt: created.value.createdAt,
        revision: created.value,
        view: discovery.view,
      });
    }
    if (discovery.scan) {
      store.scans.record({
        ...discovery.scan,
        id: ids.next('scan'),
        workspaceId: workspace.id,
        revisionId,
      });
    }
    return { ok: true, value: new SessionService(deps, workspace.id, revisionId) };
  }

  /** The user's confirmations and rejections in this workspace, by kind then subject id. */
  attestations(): readonly AttestationView[] {
    return this.#deps.store.attestations.list(this.workspaceId).map(viewOf);
  }

  /** Confirms or rejects one discovered subject; the discovered graph never changes. */
  attest(
    subjectKind: 'node' | 'edge',
    subjectId: string,
    input: { readonly verdict: unknown; readonly note?: unknown },
  ): ServiceResult<AttestationView> {
    const note = input.note ?? null;
    if (
      subjectId.length === 0 ||
      new TextEncoder().encode(subjectId).length > MAX_ATTESTATION_SUBJECT_BYTES ||
      (input.verdict !== 'confirmed' && input.verdict !== 'rejected') ||
      (note !== null &&
        (typeof note !== 'string' ||
          note.length > MAX_ATTESTATION_NOTE_LENGTH ||
          // eslint-disable-next-line no-control-regex
          /[\u0000-\u0008\u000b-\u001f\u007f]/.test(note) ||
          containsSecretPattern(note)))
    ) {
      return fail('invalid-attestation');
    }
    const now = this.#deps.clock.now();
    const existing = this.#deps.store.attestations
      .list(this.workspaceId)
      .find((item) => item.subjectKind === subjectKind && item.subjectId === subjectId);
    const attestation: Attestation = {
      workspaceId: this.workspaceId,
      subjectKind,
      subjectId,
      verdict: input.verdict,
      note: note === null || note.trim() === '' ? null : note.trim(),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.#deps.store.attestations.put(attestation);
    return { ok: true, value: viewOf(attestation) };
  }

  /** Removes an attestation; false when there was none. */
  unattest(subjectKind: 'node' | 'edge', subjectId: string): boolean {
    return this.#deps.store.attestations.delete(this.workspaceId, subjectKind, subjectId);
  }

  /**
   * The workspace's revisions, newest first (at most 100), each labelled from its scan record
   * (Phase 7c): what changed and what reran. Never written by hand.
   */
  timeline(): readonly TimelineEntry[] {
    return this.#deps.store.revisions.history(this.workspaceId, MAX_TIMELINE).map((entry) => ({
      ...entry,
      current: entry.id === this.currentRevisionId,
      label: revisionLabel(entry, this.#deps.store.scans.firstFor(this.workspaceId, entry.id)),
    }));
  }

  /** The most recent recorded scan of this workspace, or null. */
  lastScan(): StoredScan | null {
    return this.#deps.store.scans.latest(this.workspaceId);
  }

  current(): { readonly id: string; readonly persisted: boolean } {
    return { ...this.#current };
  }

  /** Reserves a fresh, unpersisted session as current (e.g. "New session" in the Studio). */
  startNew(): { readonly id: string; readonly persisted: boolean } {
    this.#current = { id: this.#deps.ids.next('ses'), persisted: false };
    this.#reservedBase = null;
    return { ...this.#current };
  }

  list(): readonly SessionSummary[] {
    return this.#deps.store.sessions
      .list(this.workspaceId)
      .map((session) => this.#summary(session));
  }

  get(id: string): ServiceResult<SessionDetail> {
    const session = this.#deps.store.sessions.get(this.workspaceId, id);
    if (!session) return fail('not-found');
    const base = this.#deps.store.revisions.get(this.workspaceId, session.baseRevisionId);
    if (!base) return fail('not-found');
    return { ok: true, value: this.#detail(session, base) };
  }

  /**
   * Continues the current session of another service of this workspace (a watch-mode rescan
   * opens a new service per revision): a stored one is resumed in place; a reserved one keeps
   * its ID and its base revision, so the Studio's next save lands on the graph it was edited on.
   */
  continueFrom(previous: SessionService): void {
    const current = previous.current();
    if (current.persisted) {
      this.resume(current.id);
    } else {
      this.#current = { id: current.id, persisted: false };
      this.#reservedBase = previous.#reservedBase ?? previous.currentRevisionId;
    }
  }

  /**
   * Continues a stored session in place. A reserved, never-persisted current ID is discarded:
   * nothing was stored under it, and later saves to it are rejected as not-found.
   */
  resume(id: string): ServiceResult<SessionDetail> {
    const detail = this.get(id);
    if (detail.ok) {
      this.#current = { id, persisted: true };
      this.#reservedBase = null;
    }
    return detail;
  }

  saveSandbox(id: string, text: string): ServiceResult<SessionSummary> {
    const isReserved = id === this.#current.id && !this.#current.persisted;
    const existing = isReserved ? null : this.#deps.store.sessions.get(this.workspaceId, id);
    if (!isReserved && !existing) return fail('not-found');
    const inspection = inspectSandboxText(text);
    if (!inspection.ok) return fail(inspection.code);
    const now = this.#deps.clock.now();
    if (isReserved) {
      this.#deps.store.sessions.insert({
        id,
        workspaceId: this.workspaceId,
        baseRevisionId: this.#reservedBase ?? this.currentRevisionId,
        createdAt: now,
        updatedAt: now,
        label: defaultLabel(inspection.summary.componentCount),
        sandbox: text,
      });
      this.#current = { id, persisted: true };
    } else {
      this.#deps.store.sessions.update(this.workspaceId, id, { sandbox: text, updatedAt: now });
    }
    return this.#summaryById(id);
  }

  /**
   * Rebases a stored session onto this service's revision (Phase 7d): the Studio replays its
   * proposal over the newer graph, the user resolves every conflict, and this stores the result
   * with the new base. The session becomes current.
   */
  rebase(id: string, text: string, plannedOn: string): ServiceResult<SessionSummary> {
    if (!this.#deps.store.sessions.get(this.workspaceId, id)) return fail('not-found');
    // The Studio planned the rebase on one revision; a newer one (a rescan meanwhile) would get a
    // proposal signed for another graph, so it is refused and the Studio plans again.
    if (plannedOn !== this.currentRevisionId) return fail('stale-base');
    const inspection = inspectSandboxText(text);
    if (!inspection.ok) return fail(inspection.code);
    this.#deps.store.sessions.update(this.workspaceId, id, {
      sandbox: text,
      baseRevisionId: this.currentRevisionId,
      updatedAt: this.#deps.clock.now(),
    });
    this.#current = { id, persisted: true };
    this.#reservedBase = null;
    return this.#summaryById(id);
  }

  /** The revision the current session is based on (exports name it). */
  currentBase(): string {
    if (this.#current.persisted) {
      return (
        this.#deps.store.sessions.get(this.workspaceId, this.#current.id)?.baseRevisionId ??
        this.currentRevisionId
      );
    }
    return this.#reservedBase ?? this.currentRevisionId;
  }

  /**
   * Copies a stored session (Phase 7a): same base revision and Sandbox, a new id, the label
   * "<label> (copy)". The copy is not made current; the Studio resumes it if asked.
   */
  duplicate(id: string): ServiceResult<SessionSummary> {
    const session = this.#deps.store.sessions.get(this.workspaceId, id);
    if (!session) return fail('not-found');
    const suffix = ' (copy)';
    const room = 256 - suffix.length;
    const label = `${Array.from(session.label).slice(0, room).join('')}${suffix}`;
    const now = this.#deps.clock.now();
    const copy: StoredSession = {
      id: this.#deps.ids.next('ses'),
      workspaceId: this.workspaceId,
      baseRevisionId: session.baseRevisionId,
      createdAt: now,
      updatedAt: now,
      label,
      sandbox: session.sandbox,
    };
    this.#deps.store.sessions.insert(copy);
    return { ok: true, value: this.#summary(copy) };
  }

  rename(id: string, label: string): ServiceResult<SessionSummary> {
    if (!this.#deps.store.sessions.get(this.workspaceId, id)) return fail('not-found');
    if (!isValidLabel(label) || containsSecretPattern(label)) return fail('invalid-label');
    this.#deps.store.sessions.update(this.workspaceId, id, {
      label,
      updatedAt: this.#deps.clock.now(),
    });
    return this.#summaryById(id);
  }

  delete(id: string): ServiceResult<null> {
    if (!this.#deps.store.sessions.delete(this.workspaceId, id)) return fail('not-found');
    if (id === this.#current.id) {
      this.#current = { id: this.#deps.ids.next('ses'), persisted: false };
    }
    return { ok: true, value: null };
  }

  #summaryById(id: string): ServiceResult<SessionSummary> {
    const session = this.#deps.store.sessions.get(this.workspaceId, id);
    return session ? { ok: true, value: this.#summary(session) } : fail('not-found');
  }

  #summary(session: StoredSession): SessionSummary {
    const inspection = inspectSandboxText(session.sandbox);
    const summary = inspection.ok ? inspection.summary : { componentCount: 0, hasSnapshots: false };
    return {
      id: session.id,
      label: session.label,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      componentCount: summary.componentCount,
      hasSnapshots: summary.hasSnapshots,
      baseIsCurrent: session.baseRevisionId === this.currentRevisionId,
    };
  }

  #detail(session: StoredSession, base: StoredRevision): SessionDetail {
    return { ...this.#summary(session), sandbox: session.sandbox, view: base.view };
  }
}
