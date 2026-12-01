import type {
  Attestation,
  SessionChanges,
  Store,
  StoredRevision,
  StoredScan,
  StoredSession,
  Workspace,
} from './ports.js';
import { createMemoryAnalysisCache } from './analysis-cache.js';

const byUpdatedDesc = (a: StoredSession, b: StoredSession): number =>
  a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.id < b.id ? -1 : 1;

/** In-memory adapter used by tests and by contract verification. */
export function createMemoryStore(): Store {
  const workspaces = new Map<string, Workspace>();
  const revisions = new Map<string, StoredRevision>();
  const sessions = new Map<string, StoredSession>();
  const scans = new Map<string, StoredScan>();
  const attestations = new Map<string, Attestation>();
  const subjectKey = (workspaceId: string, kind: string, id: string): string =>
    JSON.stringify([workspaceId, kind, id]);
  const inWorkspace = <T extends { workspaceId: string }>(value: T | undefined, ws: string) =>
    value && value.workspaceId === ws ? value : null;

  return {
    workspaces: {
      resolve(rootPath, id, createdAt) {
        const existing = workspaces.get(rootPath);
        if (existing) return existing;
        const created = Object.freeze({ id, rootPath, createdAt });
        workspaces.set(rootPath, created);
        return created;
      },
    },
    revisions: {
      history(workspaceId, limit) {
        return [...revisions.values()]
          .filter((revision) => revision.workspaceId === workspaceId)
          .sort((a, b) =>
            a.createdAt === b.createdAt
              ? a.id < b.id
                ? 1
                : -1
              : a.createdAt < b.createdAt
                ? 1
                : -1,
          )
          .slice(0, limit)
          .map((revision) => ({
            id: revision.id,
            parentRevisionId: revision.revision.parentRevisionId,
            createdAt: revision.createdAt,
          }));
      },
      latest(workspaceId) {
        let best: StoredRevision | null = null;
        for (const revision of revisions.values()) {
          if (revision.workspaceId !== workspaceId) continue;
          if (
            !best ||
            revision.createdAt > best.createdAt ||
            (revision.createdAt === best.createdAt && revision.id > best.id)
          ) {
            best = revision;
          }
        }
        return best;
      },
      get: (workspaceId, id) => inWorkspace(revisions.get(id), workspaceId),
      insert(revision) {
        if (revisions.has(revision.id)) throw new Error('Duplicate revision');
        revisions.set(revision.id, Object.freeze({ ...revision }));
      },
    },
    sessions: {
      get: (workspaceId, id) => inWorkspace(sessions.get(id), workspaceId),
      list: (workspaceId) =>
        [...sessions.values()].filter((s) => s.workspaceId === workspaceId).sort(byUpdatedDesc),
      insert(session) {
        if (sessions.has(session.id)) throw new Error('Duplicate session');
        sessions.set(session.id, Object.freeze({ ...session }));
      },
      update(workspaceId, id, changes: SessionChanges) {
        const existing = inWorkspace(sessions.get(id), workspaceId);
        if (!existing) return false;
        sessions.set(id, Object.freeze({ ...existing, ...changes }));
        return true;
      },
      delete(workspaceId, id) {
        if (!inWorkspace(sessions.get(id), workspaceId)) return false;
        return sessions.delete(id);
      },
    },
    scans: {
      firstFor(workspaceId, revisionId) {
        let best: StoredScan | null = null;
        for (const scan of scans.values()) {
          if (scan.workspaceId !== workspaceId || scan.revisionId !== revisionId) continue;
          if (
            !best ||
            scan.finishedAt < best.finishedAt ||
            (scan.finishedAt === best.finishedAt && scan.id < best.id)
          ) {
            best = scan;
          }
        }
        return best;
      },
      record(scan) {
        if (scans.has(scan.id)) throw new Error('Duplicate scan');
        scans.set(scan.id, Object.freeze({ ...scan }));
      },
      latest(workspaceId) {
        let best: StoredScan | null = null;
        for (const scan of scans.values()) {
          if (scan.workspaceId !== workspaceId) continue;
          if (
            !best ||
            scan.finishedAt > best.finishedAt ||
            (scan.finishedAt === best.finishedAt && scan.id > best.id)
          ) {
            best = scan;
          }
        }
        return best;
      },
    },
    analysisCache: createMemoryAnalysisCache(),
    attestations: {
      list: (workspaceId) =>
        [...attestations.values()]
          .filter((item) => item.workspaceId === workspaceId)
          .sort(
            (a, b) =>
              (a.subjectKind < b.subjectKind ? -1 : a.subjectKind > b.subjectKind ? 1 : 0) ||
              (a.subjectId < b.subjectId ? -1 : a.subjectId > b.subjectId ? 1 : 0),
          ),
      put(attestation) {
        const key = subjectKey(
          attestation.workspaceId,
          attestation.subjectKind,
          attestation.subjectId,
        );
        const existing = attestations.get(key);
        attestations.set(
          key,
          Object.freeze({
            ...attestation,
            createdAt: existing?.createdAt ?? attestation.createdAt,
          }),
        );
      },
      delete: (workspaceId, kind, id) => attestations.delete(subjectKey(workspaceId, kind, id)),
    },
  };
}
