import type {
  Attestation,
  SessionChanges,
  Store,
  StoredRevision,
  StoredScan,
  StoredSession,
  Workspace,
} from '@archwise/application';
import { importGraphJson, serializeGraphRevision } from '@archwise/schemas';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { Buffer } from 'node:buffer';
import { join } from 'node:path';
import { backup, DatabaseSync, type StatementSync } from 'node:sqlite';
import { MIGRATIONS, type Migration } from './migrations.js';

/** Outputs larger than this are not cached. */
export const MAX_CACHED_OUTPUT_BYTES = 8 * 1024 * 1024;

export type StoreUnavailableReason = 'newer-schema' | 'migration-failed' | 'unwritable';

/** The store cannot be used safely; the file (if any) was left unchanged. */
export class StoreUnavailableError extends Error {
  readonly reason: StoreUnavailableReason;
  constructor(reason: StoreUnavailableReason) {
    super(`Archwise local store unavailable: ${reason}`);
    this.name = 'StoreUnavailableError';
    this.reason = reason;
  }
}

export interface OpenedStore extends Store {
  readonly path: string;
  readonly quarantinedPath: string | null;
  readonly backupPath: string | null;
  close(): void;
}

export interface OpenStoreOptions {
  readonly now?: () => Date;
  readonly migrations?: readonly Migration[];
}

const DB_FILE = 'archwise.db';
const KEPT_BACKUPS = 3;
const CORRUPTION_CODES = new Set([11, 26]); // SQLITE_CORRUPT, SQLITE_NOTADB
const READONLY_CODE = 8; // SQLITE_READONLY
const BUSY_TIMEOUT_MS = 5000;
const COMPANION_SUFFIXES = ['-wal', '-shm'] as const;
const BACKUP_NAME = /^archwise\.db\.backup-v(\d+)-(.+)$/;

/** Every connection waits for locks held by other Archwise processes before failing. */
function connect(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  return db;
}

const stampOf = (date: Date): string => date.toISOString().replace(/:/g, '-');

const BUSY_CODES = new Set([5, 6]); // SQLITE_BUSY, SQLITE_LOCKED
const isBusy = (error: unknown): boolean =>
  BUSY_CODES.has(errcodeOf(error) ?? -1) ||
  (error instanceof Error && /database (table )?is locked/.test(error.message));
const pause = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/**
 * Runs a step another Archwise process can briefly block without SQLite waiting for it: the
 * switch to WAL needs an exclusive lock and fails at once with SQLITE_BUSY while another
 * connection opens the same new file. Retries for up to the busy timeout.
 */
function retryBusy<T>(step: () => T): T {
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      return step();
    } catch (error) {
      if (!isBusy(error) || Date.now() > deadline) throw error;
      pause(25);
    }
  }
}

const errcodeOf = (error: unknown): number | null =>
  typeof error === 'object' && error !== null && 'errcode' in error
    ? (error as { errcode: number }).errcode
    : null;

const isCorruption = (error: unknown): boolean => CORRUPTION_CODES.has(errcodeOf(error) ?? -1);

function ensureWritableDirectory(dataDir: string): void {
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    if (!statSync(dataDir).isDirectory()) throw new Error('not a directory');
    accessSync(dataDir, constants.W_OK);
  } catch {
    throw new StoreUnavailableError('unwritable');
  }
}

function schemaVersion(db: DatabaseSync): number {
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  if (!table) return 0;
  const row = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as {
    version: number | null;
  };
  return row.version ?? 0;
}

/**
 * Checks an existing file through a read-only connection, then opens it for writing. A
 * read-write connection to a corrupt file would delete its WAL and shared-memory companions on
 * close, losing committed frames before they could be quarantined. Returns null when corrupt.
 */
function openChecked(path: string): DatabaseSync | null {
  let probe: DatabaseSync | undefined;
  try {
    probe = new DatabaseSync(path, { readOnly: true });
    probe.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    const rows = probe.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[];
    if (rows.length !== 1 || rows[0]!.integrity_check !== 'ok') return null;
  } catch (error) {
    if (isCorruption(error)) return null;
    throw error;
  } finally {
    probe?.close();
  }
  return connect(path);
}

/** Keeps the newest backups, ordered by schema version and then by timestamp. */
export function pruneBackups(dataDir: string): void {
  const backups = readdirSync(dataDir)
    .map((name) => ({ name, match: BACKUP_NAME.exec(name) }))
    .filter((entry): entry is { name: string; match: RegExpExecArray } => entry.match !== null)
    .sort(
      (a, b) =>
        Number(a.match[1]) - Number(b.match[1]) ||
        (a.match[2]! < b.match[2]! ? -1 : a.match[2]! > b.match[2]! ? 1 : 0),
    );
  for (const { name } of backups.slice(0, Math.max(0, backups.length - KEPT_BACKUPS))) {
    rmSync(join(dataDir, name), { force: true });
  }
}

/** Moves a corrupt database and its WAL/shared-memory companions aside; nothing is deleted. */
function quarantine(path: string, target: string): void {
  renameSync(path, target);
  for (const suffix of COMPANION_SUFFIXES) {
    if (existsSync(`${path}${suffix}`)) renameSync(`${path}${suffix}`, `${target}${suffix}`);
  }
}

/**
 * Applies pending migrations under a write lock. The version is re-read after acquiring the
 * lock so a process that lost a race skips migrations another process already applied.
 */
function migrate(db: DatabaseSync, migrations: readonly Migration[], now: Date): void {
  const target = migrations[migrations.length - 1]?.version ?? 0;
  if (schemaVersion(db) >= target) return;
  try {
    db.exec('BEGIN IMMEDIATE');
    const pending = migrations.filter((migration) => migration.version > schemaVersion(db));
    db.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)',
    );
    for (const migration of pending) {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        migration.version,
        now.toISOString(),
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    if (errcodeOf(error) === READONLY_CODE) throw new StoreUnavailableError('unwritable');
    try {
      db.exec('ROLLBACK');
    } catch {
      // The transaction may already be closed by SQLite.
    }
    throw new StoreUnavailableError('migration-failed');
  }
}

/**
 * Opens the local store: integrity check with quarantine, refusal of newer schemas, backup
 * before migrating, transactional migrations, then WAL and a busy timeout for concurrent
 * Archwise processes. WAL is enabled only after migrating so a failed migration leaves the
 * original file bytes untouched.
 */
export async function openStore(
  dataDir: string,
  options: OpenStoreOptions = {},
): Promise<OpenedStore> {
  const now = options.now ?? (() => new Date());
  const migrations = options.migrations ?? MIGRATIONS;
  const target = migrations[migrations.length - 1]?.version ?? 0;
  ensureWritableDirectory(dataDir);
  const path = join(dataDir, DB_FILE);

  let quarantinedPath: string | null = null;
  let db: DatabaseSync | null = null;
  if (existsSync(path)) {
    try {
      accessSync(path, constants.W_OK);
    } catch {
      throw new StoreUnavailableError('unwritable');
    }
    db = openChecked(path);
    if (!db) {
      quarantinedPath = `${path}.corrupt-${stampOf(now())}`;
      quarantine(path, quarantinedPath);
    }
  }
  db ??= connect(path);

  let backupPath: string | null = null;
  try {
    const version = retryBusy(() => schemaVersion(db));
    if (version > target) throw new StoreUnavailableError('newer-schema');
    if (version < target && quarantinedPath === null && statSync(path).size > 0) {
      backupPath = `${path}.backup-v${version}-${stampOf(now())}`;
      await backup(db, backupPath);
      pruneBackups(dataDir);
    }
    migrate(db, migrations, now());
    // A store already in WAL needs no switch, so a second handle never asks for that lock.
    const mode = (db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined)
      ?.journal_mode;
    if (mode !== 'wal') retryBusy(() => db.exec('PRAGMA journal_mode = WAL'));
    db.exec('PRAGMA foreign_keys = ON');
  } catch (error) {
    db.close();
    if (errcodeOf(error) === READONLY_CODE) throw new StoreUnavailableError('unwritable');
    throw error;
  }
  return createSqliteStore(db, path, quarantinedPath, backupPath);
}

interface RevisionRow {
  id: string;
  workspace_id: string;
  fingerprint: string;
  created_at: string;
  document: string;
  view_document: string;
}
interface SessionRow {
  id: string;
  workspace_id: string;
  base_revision_id: string;
  created_at: string;
  updated_at: string;
  label: string;
  sandbox_document: string;
}

function toRevision(row: RevisionRow | undefined): StoredRevision | null {
  if (!row) return null;
  const imported = importGraphJson(row.document);
  if (!imported.ok) return null;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    fingerprint: row.fingerprint,
    createdAt: row.created_at,
    revision: imported.value,
    view: row.view_document,
  };
}

function toSession(row: SessionRow | undefined): StoredSession | null {
  if (!row) return null;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    baseRevisionId: row.base_revision_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    label: row.label,
    sandbox: row.sandbox_document,
  };
}

interface AttestationRow {
  workspace_id: string;
  subject_kind: 'node' | 'edge';
  subject_id: string;
  verdict: 'confirmed' | 'rejected';
  note: string | null;
  created_at: string;
  updated_at: string;
}

interface ScanRow {
  id: string;
  workspace_id: string;
  revision_id: string;
  started_at: string;
  finished_at: string;
  summary: string;
}
type ScanSummary = Omit<
  StoredScan,
  'id' | 'workspaceId' | 'revisionId' | 'startedAt' | 'finishedAt'
>;

function toScan(row: ScanRow | undefined): StoredScan | null {
  if (!row) return null;
  const summary = JSON.parse(row.summary) as ScanSummary;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    revisionId: row.revision_id,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    ...summary,
  };
}

function createSqliteStore(
  db: DatabaseSync,
  path: string,
  quarantinedPath: string | null,
  backupPath: string | null,
): OpenedStore {
  const q = {
    findWorkspace: db.prepare(
      'SELECT id, root_path, created_at FROM workspaces WHERE root_path = ?',
    ),
    insertWorkspace: db.prepare(
      'INSERT INTO workspaces (id, root_path, created_at) VALUES (?, ?, ?) ON CONFLICT(root_path) DO NOTHING',
    ),
    revisionHistory: db.prepare(
      "SELECT id, created_at, json_extract(document, '$.revision.parentRevisionId') AS parent FROM revisions WHERE workspace_id = ? ORDER BY created_at DESC, id DESC LIMIT ?",
    ),
    latestRevision: db.prepare(
      'SELECT * FROM revisions WHERE workspace_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
    ),
    getRevision: db.prepare('SELECT * FROM revisions WHERE workspace_id = ? AND id = ?'),
    insertRevision: db.prepare(
      'INSERT INTO revisions (id, workspace_id, fingerprint, created_at, document, view_document) VALUES (?, ?, ?, ?, ?, ?)',
    ),
    getSession: db.prepare('SELECT * FROM sessions WHERE workspace_id = ? AND id = ?'),
    listSessions: db.prepare(
      'SELECT * FROM sessions WHERE workspace_id = ? ORDER BY updated_at DESC, id ASC',
    ),
    insertSession: db.prepare(
      'INSERT INTO sessions (id, workspace_id, base_revision_id, created_at, updated_at, label, sandbox_document) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ),
    updateSession: db.prepare(
      'UPDATE sessions SET sandbox_document = COALESCE(?, sandbox_document), label = COALESCE(?, label), base_revision_id = COALESCE(?, base_revision_id), updated_at = ? WHERE workspace_id = ? AND id = ?',
    ),
    deleteSession: db.prepare('DELETE FROM sessions WHERE workspace_id = ? AND id = ?'),
  };

  // Prepared on first use, so a store opened at an older schema (tests) still opens.
  let scanStatements: {
    insert: StatementSync;
    latest: StatementSync;
    firstFor: StatementSync;
  } | null = null;
  const scanQueries = () =>
    (scanStatements ??= {
      insert: db.prepare(
        'INSERT INTO scans (id, workspace_id, revision_id, started_at, finished_at, summary) VALUES (?, ?, ?, ?, ?, ?)',
      ),
      latest: db.prepare(
        'SELECT * FROM scans WHERE workspace_id = ? ORDER BY finished_at DESC, id DESC LIMIT 1',
      ),
      firstFor: db.prepare(
        'SELECT * FROM scans WHERE workspace_id = ? AND revision_id = ? ORDER BY finished_at ASC, id ASC LIMIT 1',
      ),
    });

  let cacheStatements: { get: StatementSync; set: StatementSync } | null = null;
  const cacheQueries = () =>
    (cacheStatements ??= {
      get: db.prepare(
        'SELECT output FROM analysis_cache WHERE workspace_id = ? AND repository_id = ? AND analyzer_id = ? AND analyzer_version = ? AND format = ? AND descriptor_digest = ? AND input_digest = ?',
      ),
      set: db.prepare(
        `INSERT INTO analysis_cache (workspace_id, repository_id, analyzer_id, analyzer_version, format, descriptor_digest, input_digest, output)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (workspace_id, repository_id, analyzer_id) DO UPDATE SET
           analyzer_version = excluded.analyzer_version, format = excluded.format,
           descriptor_digest = excluded.descriptor_digest, input_digest = excluded.input_digest,
           output = excluded.output`,
      ),
    });

  let attestationStatements: {
    list: StatementSync;
    put: StatementSync;
    remove: StatementSync;
  } | null = null;
  const attestationQueries = () =>
    (attestationStatements ??= {
      list: db.prepare(
        'SELECT * FROM attestations WHERE workspace_id = ? ORDER BY subject_kind, subject_id',
      ),
      put: db.prepare(
        `INSERT INTO attestations (workspace_id, subject_kind, subject_id, verdict, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (workspace_id, subject_kind, subject_id) DO UPDATE SET
           verdict = excluded.verdict, note = excluded.note, updated_at = excluded.updated_at`,
      ),
      remove: db.prepare(
        'DELETE FROM attestations WHERE workspace_id = ? AND subject_kind = ? AND subject_id = ?',
      ),
    });

  return {
    path,
    quarantinedPath,
    backupPath,
    close: () => db.close(),
    workspaces: {
      resolve(rootPath, id, createdAt): Workspace {
        q.insertWorkspace.run(id, rootPath, createdAt);
        const row = q.findWorkspace.get(rootPath) as
          { id: string; root_path: string; created_at: string } | undefined;
        if (!row) throw new Error('Workspace resolution failed');
        return { id: row.id, rootPath: row.root_path, createdAt: row.created_at };
      },
    },
    revisions: {
      latest: (workspaceId) =>
        toRevision(q.latestRevision.get(workspaceId) as RevisionRow | undefined),
      history: (workspaceId, limit) =>
        (
          q.revisionHistory.all(workspaceId, limit) as unknown as {
            id: string;
            created_at: string;
            parent: string | null;
          }[]
        ).map((row) => ({ id: row.id, parentRevisionId: row.parent, createdAt: row.created_at })),
      get: (workspaceId, id) =>
        toRevision(q.getRevision.get(workspaceId, id) as RevisionRow | undefined),
      insert(revision) {
        const document = serializeGraphRevision(revision.revision);
        if (!document.ok) throw new Error('Refusing to store an invalid revision');
        q.insertRevision.run(
          revision.id,
          revision.workspaceId,
          revision.fingerprint,
          revision.createdAt,
          document.value,
          revision.view,
        );
      },
    },
    sessions: {
      get: (workspaceId, id) =>
        toSession(q.getSession.get(workspaceId, id) as SessionRow | undefined),
      list: (workspaceId) =>
        (q.listSessions.all(workspaceId) as unknown as SessionRow[]).map((row) => toSession(row)!),
      insert(session) {
        q.insertSession.run(
          session.id,
          session.workspaceId,
          session.baseRevisionId,
          session.createdAt,
          session.updatedAt,
          session.label,
          session.sandbox,
        );
      },
      update(workspaceId, id, changes: SessionChanges) {
        const result = q.updateSession.run(
          changes.sandbox ?? null,
          changes.label ?? null,
          changes.baseRevisionId ?? null,
          changes.updatedAt,
          workspaceId,
          id,
        );
        return Number(result.changes) > 0;
      },
      delete: (workspaceId, id) => Number(q.deleteSession.run(workspaceId, id).changes) > 0,
    },
    scans: {
      record(scan) {
        const summary: ScanSummary = {
          listedEntries: scan.listedEntries,
          bytesRead: scan.bytesRead,
          skipped: scan.skipped,
          truncated: scan.truncated,
          analyzers: scan.analyzers,
          ...(scan.analyses ? { analyses: scan.analyses } : {}),
          ...(scan.changes ? { changes: scan.changes } : {}),
        };
        scanQueries().insert.run(
          scan.id,
          scan.workspaceId,
          scan.revisionId,
          scan.startedAt,
          scan.finishedAt,
          JSON.stringify(summary),
        );
      },
      latest: (workspaceId) => toScan(scanQueries().latest.get(workspaceId) as ScanRow | undefined),
      firstFor: (workspaceId, revisionId) =>
        toScan(scanQueries().firstFor.get(workspaceId, revisionId) as ScanRow | undefined),
    },
    attestations: {
      list: (workspaceId) =>
        (attestationQueries().list.all(workspaceId) as unknown as AttestationRow[]).map(
          (row): Attestation => ({
            workspaceId: row.workspace_id,
            subjectKind: row.subject_kind,
            subjectId: row.subject_id,
            verdict: row.verdict,
            note: row.note,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
          }),
        ),
      put(attestation) {
        attestationQueries().put.run(
          attestation.workspaceId,
          attestation.subjectKind,
          attestation.subjectId,
          attestation.verdict,
          attestation.note,
          attestation.createdAt,
          attestation.updatedAt,
        );
      },
      delete: (workspaceId, kind, id) =>
        Number(attestationQueries().remove.run(workspaceId, kind, id).changes) > 0,
    },
    analysisCache: {
      get(key) {
        const row = cacheQueries().get.get(
          key.workspaceId,
          key.repositoryId,
          key.analyzerId,
          key.analyzerVersion,
          key.format,
          key.descriptorDigest,
          key.inputDigest,
        ) as { output: string } | undefined;
        if (!row) return null;
        try {
          return JSON.parse(row.output) as unknown;
        } catch {
          return null;
        }
      },
      set(key, output) {
        const text = JSON.stringify(output);
        // A huge output is cheaper to recompute than to keep (spec 2026-11-30 §4).
        if (Buffer.byteLength(text, 'utf8') > MAX_CACHED_OUTPUT_BYTES) return;
        cacheQueries().set.run(
          key.workspaceId,
          key.repositoryId,
          key.analyzerId,
          key.analyzerVersion,
          key.format,
          key.descriptorDigest,
          key.inputDigest,
          text,
        );
      },
    },
  };
}
