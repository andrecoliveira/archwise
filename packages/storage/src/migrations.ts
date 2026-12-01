export interface Migration {
  readonly version: number;
  readonly sql: string;
}

/** Ordered schema migrations. Never edit an applied migration; append a new version instead. */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    sql: `
      CREATE TABLE workspaces (
        id TEXT PRIMARY KEY,
        root_path TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL
      );
      CREATE TABLE revisions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),
        fingerprint TEXT NOT NULL,
        created_at TEXT NOT NULL,
        document TEXT NOT NULL,
        view_document TEXT NOT NULL
      );
      CREATE INDEX revisions_by_workspace ON revisions(workspace_id, created_at);
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),
        base_revision_id TEXT NOT NULL REFERENCES revisions(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        label TEXT NOT NULL,
        sandbox_document TEXT NOT NULL
      );
      CREATE INDEX sessions_by_workspace ON sessions(workspace_id, updated_at);
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE scans (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),
        revision_id TEXT NOT NULL REFERENCES revisions(id),
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        summary TEXT NOT NULL
      );
      CREATE INDEX scans_by_workspace ON scans(workspace_id, finished_at);
    `,
  },
  {
    // Analyzer cache (spec 2026-11-30 §4): one reusable output per analysis.
    version: 3,
    sql: `
      CREATE TABLE analysis_cache (
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),
        repository_id TEXT NOT NULL,
        analyzer_id TEXT NOT NULL,
        analyzer_version TEXT NOT NULL,
        format INTEGER NOT NULL,
        descriptor_digest TEXT NOT NULL,
        input_digest TEXT NOT NULL,
        output TEXT NOT NULL,
        PRIMARY KEY (workspace_id, repository_id, analyzer_id)
      );
    `,
  },
  {
    // Attestations (spec 2026-11-30 §9): a user's confirmations and rejections, by view id.
    version: 4,
    sql: `
      CREATE TABLE attestations (
        workspace_id TEXT NOT NULL REFERENCES workspaces(id),
        subject_kind TEXT NOT NULL CHECK (subject_kind IN ('node', 'edge')),
        subject_id TEXT NOT NULL,
        verdict TEXT NOT NULL CHECK (verdict IN ('confirmed', 'rejected')),
        note TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (workspace_id, subject_kind, subject_id)
      );
    `,
  },
];

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;
