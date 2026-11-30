import { createHash, randomBytes } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import {
  MAX_CHANGE_IDS,
  RevisionInvalidError,
  SessionService,
  diffGraphs,
  workspaceKey,
  type GraphChanges,
  type RunAnalyzersRequest,
  type DiscoveryInput,
  type AnalysisResult,
  type SessionSummary,
  type StoredScan,
} from '@archwise/application';
import { openStore, type OpenedStore, type StoreUnavailableReason } from '@archwise/storage';
import type { ArchitectureGraph } from './graph.js';
import { buildGraphRevision, type RevisionAnalysis, type RevisionScan } from './revision.js';

export type StoreRuntime =
  | { readonly kind: 'disabled'; readonly notices: readonly string[] }
  | {
      readonly kind: 'ready';
      readonly service: SessionService;
      readonly store: OpenedStore;
      readonly notices: readonly string[];
      /** Against the previous revision; null for the first one. */
      readonly changes: GraphChanges | null;
    };

export interface PrepareStoreOptions {
  readonly enabled: boolean;
  readonly dataDir: string;
  /** Canonical user roots; the workspace identity is `workspaceKey(rootPaths)`. */
  readonly rootPaths: readonly string[];
  /** Repositories, manifest ownership and truncation from the inventory. */
  readonly scan: RevisionScan;
  /** Scan metadata to record with the revision (counts and codes only). */
  readonly scanRecord?: DiscoveryInput['scan'];
  readonly graph: ArchitectureGraph;
  /** Analyzer coverage, failures and gaps recorded in the revision; runs for the scan record. */
  readonly analysis?: RevisionAnalysis & { readonly runs?: AnalysisResult['runs'] };
}

/**
 * Opens the local store and records this discovery run. Throws `StoreUnavailableError` for
 * newer-schema, failed-migration and unwritable stores; the caller exits with code 2.
 */
/** Resolves symlinks through the nearest existing ancestor, for paths that may not exist yet. */
function canonical(path: string): string {
  let current = resolve(path);
  const missing: string[] = [];
  while (!existsSync(current) && dirname(current) !== current) {
    missing.unshift(current.slice(dirname(current).length + 1));
    current = dirname(current);
  }
  return resolve(realpathSync(current), ...missing);
}

/** True when `child` is `parent` or lies beneath it. */
export function isWithin(child: string, parent: string): boolean {
  const rel = relative(canonical(parent), canonical(child));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Opens and closes the store before a live `--serve` starts, so an unusable data directory still
 * stops it with `StoreUnavailableError`. Never touches a data directory inside an analyzed root
 * (the scan then disables the store, as `prepareStore` does).
 */
export async function probeStore(
  dataDir: string,
  rootPaths: readonly string[],
): Promise<readonly string[]> {
  if (rootPaths.some((root) => isWithin(dataDir, root))) return [];
  const store = await openStore(dataDir);
  // The probe is the first open: it reports a quarantined or migrated store, not prepareStore.
  const notices = [
    ...(store.quarantinedPath
      ? [`Store file was corrupt; moved to ${store.quarantinedPath}. Started a fresh store.`]
      : []),
    ...(store.backupPath ? [`Store migrated; backup at ${store.backupPath}.`] : []),
  ];
  store.close();
  return notices;
}

/** The store opened for one scan, before its analyzers run, or why it is not used. */
export type ScanStore =
  | { readonly kind: 'disabled'; readonly notices: readonly string[] }
  | {
      readonly kind: 'open';
      readonly store: OpenedStore;
      readonly workspaceId: string;
      readonly notices: readonly string[];
    };

const serviceDeps = (store: OpenedStore) => ({
  store,
  clock: { now: () => new Date().toISOString() },
  ids: { next: (prefix: string) => `${prefix}-${randomBytes(12).toString('hex')}` },
  digest: { sha256Hex: (text: string) => createHash('sha256').update(text, 'utf8').digest('hex') },
});

/**
 * Opens the local store for a scan (once), so the analyzers can use its cache. Throws
 * `StoreUnavailableError` for newer-schema, failed-migration and unwritable stores.
 */
export async function openScanStore(options: {
  readonly enabled: boolean;
  readonly dataDir: string;
  readonly rootPaths: readonly string[];
}): Promise<ScanStore> {
  if (!options.enabled) return { kind: 'disabled', notices: [] };
  if (options.rootPaths.some((root) => isWithin(options.dataDir, root))) {
    return {
      kind: 'disabled',
      notices: [
        'The local store directory is inside the analyzed project; sessions are not saved in this run. Set ARCHWISE_DATA_DIR to a directory outside the project.',
      ],
    };
  }
  const store = await openStore(options.dataDir);
  const notices: string[] = [];
  if (store.quarantinedPath) {
    notices.push(
      `Store file was corrupt; moved to ${store.quarantinedPath}. Started a fresh store.`,
    );
  }
  if (store.backupPath) notices.push(`Store migrated; backup at ${store.backupPath}.`);
  const deps = serviceDeps(store);
  const workspace = store.workspaces.resolve(
    workspaceKey(options.rootPaths),
    deps.ids.next('ws'),
    deps.clock.now(),
  );
  return { kind: 'open', store, workspaceId: workspace.id, notices };
}

/** The analyzer cache of an open scan store; `fresh` (from `--fresh`) skips reads. */
export function scanCache(opened: ScanStore, fresh: boolean): RunAnalyzersRequest['cache'] {
  if (opened.kind !== 'open') return undefined;
  return {
    store: opened.store.analysisCache,
    workspaceId: opened.workspaceId,
    digest: serviceDeps(opened.store).digest,
    fresh,
  };
}

/** "Reanalyzed 1 of 14 analyses (13 reused)". */
export function analysesLine(analyses: NonNullable<StoredScan['analyses']>): string {
  const ran = analyses.total - analyses.reused;
  return `Reanalyzed ${ran} of ${analyses.total} analys${analyses.total === 1 ? 'is' : 'es'} (${analyses.reused} reused).`;
}

/** Records this discovery run in an open scan store; closes the store when it cannot. */
export function recordDiscovery(
  opened: ScanStore,
  options: Omit<PrepareStoreOptions, 'enabled' | 'dataDir' | 'rootPaths'> & {
    readonly rootPaths: readonly string[];
    /** Keep the store open on failure: an earlier session of this process still uses it. */
    readonly keepOpen?: boolean;
  },
): StoreRuntime {
  if (opened.kind === 'disabled') return opened;
  const { store } = opened;
  const notices = [...opened.notices];
  try {
    const previous = store.revisions.latest(opened.workspaceId);
    const previousView = previous === null ? null : parseView(previous.view);
    const diff = previous === null ? null : diffGraphs(previousView, options.graph);
    const changes = diff?.totals ?? { added: 0, removed: 0, changed: 0 };
    const runs = options.analysis?.runs;
    const analyses =
      runs === undefined
        ? undefined
        : {
            total: runs.length,
            reused: runs.filter((run) => run.reused).length,
            reran: runs
              .filter((run) => !run.reused)
              .slice(0, MAX_CHANGE_IDS)
              .map(({ repositoryId, analyzerId }) => ({ repositoryId, analyzerId })),
          };
    const recorded = SessionService.open(serviceDeps(store), {
      rootPath: workspaceKey(options.rootPaths),
      view: JSON.stringify(options.graph),
      viewIdentity: JSON.stringify({ ...options.graph, inspectedEntries: 0 }),
      build: (ids) => buildGraphRevision(options.graph, options.scan, ids, options.analysis),
      ...(options.scanRecord
        ? {
            scan: {
              ...options.scanRecord,
              ...(analyses ? { analyses } : {}),
              ...(previous ? { changes } : {}),
            },
          }
        : {}),
    });
    if (!recorded.ok) throw new Error(recorded.error);
    const service = recorded.value;
    if (analyses && analyses.total > 0) notices.push(analysesLine(analyses));
    notices.push(revisionLine(service.currentRevisionId, previous?.id ?? null, changes));
    return { kind: 'ready', service, store, notices, changes: diff };
  } catch (error) {
    if (options.keepOpen !== true) store.close();
    if (error instanceof RevisionInvalidError) {
      return {
        kind: 'disabled',
        notices: [
          ...notices,
          'The discovered graph could not be recorded as a revision; sessions are not saved in this run.',
        ],
      };
    }
    throw error;
  }
}

/** "Revision rev-b (child of rev-a): 2 added, 1 changed, 0 removed", or first/unchanged. */
export function revisionLine(
  revisionId: string,
  previousId: string | null,
  changes: { readonly added: number; readonly removed: number; readonly changed: number },
): string {
  if (previousId === null) return `Revision ${revisionId} (first revision).`;
  if (revisionId === previousId) return `Revision ${revisionId} unchanged.`;
  return `Revision ${revisionId} (child of ${previousId}): ${changes.added} added, ${changes.changed} changed, ${changes.removed} removed.`;
}

function parseView(text: string): ArchitectureGraph | null {
  try {
    const value = JSON.parse(text) as ArchitectureGraph;
    return Array.isArray(value.nodes) && Array.isArray(value.edges) ? value : null;
  } catch {
    return null;
  }
}

/** Opens the store and records this discovery run (the scan-first flow). */
export async function prepareStore(options: PrepareStoreOptions): Promise<StoreRuntime> {
  const opened = await openScanStore(options);
  return recordDiscovery(opened, options);
}

/** Resolves `latest` or a session ID to a stored session of this workspace, or null. */
export function resumeTarget(service: SessionService, value: string): string | null {
  if (value === 'latest') return service.list()[0]?.id ?? null;
  return service.get(value).ok ? value : null;
}

/**
 * Makes the requested session current before serving. Returns an actionable error message
 * when it cannot, in which case the caller exits with code 2 without starting a server.
 */
export function applyResume(runtime: StoreRuntime, value: string): string | null {
  if (runtime.kind !== 'ready') {
    return 'The local store is unavailable in this run, so no session can be resumed.';
  }
  const target = resumeTarget(runtime.service, value);
  if (target === null) return `No saved session matches "${value}". Run --sessions to list them.`;
  runtime.service.resume(target);
  return null;
}

export function storeUnavailableMessage(reason: StoreUnavailableReason, dataDir: string): string {
  switch (reason) {
    case 'newer-schema':
      return `The local store in ${dataDir} was written by a newer Archwise. Upgrade Archwise, or run with --no-store.`;
    case 'migration-failed':
      return `Upgrading the local store in ${dataDir} failed; the file was left unchanged. Please report a bug, and run with --no-store meanwhile.`;
    case 'unwritable':
      return `The local store directory ${dataDir} is not writable. Fix its permissions, or set ARCHWISE_DATA_DIR to a writable directory.`;
  }
}

export function formatSessionList(
  sessions: readonly SessionSummary[],
  lastScan: StoredScan | null = null,
): string {
  const footer = lastScan === null ? '' : `Last scan: ${lastScan.finishedAt}\n`;
  if (sessions.length === 0) return `No saved sessions for this project.\n${footer}`;
  return sessions
    .map((session) => {
      const flags = [session.hasSnapshots ? 'A/B' : '', session.baseIsCurrent ? '' : 'changed']
        .filter(Boolean)
        .join(' ');
      const count = `${session.componentCount} component${session.componentCount === 1 ? '' : 's'}`;
      return [session.updatedAt, session.label, count, flags, session.id]
        .filter(Boolean)
        .join('  ');
    })
    .join('\n')
    .concat('\n', footer);
}
