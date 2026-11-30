import type { AnalyzerCount, Fact, GapReason } from './analyzer.js';

/*
 * Analyzer cache (Phase 6a, spec 2026-11-30 §4). One analysis is one analyzer over one
 * repository; a stored output is reused only when the analyzer, its descriptor, the cache format
 * and every input match. Adapters keep one entry per (workspace, repository, analyzer).
 */

/** Bump when the fact schema or the runner's semantics change: every entry becomes a miss. */
export const CACHE_FORMAT = 1;

export interface AnalysisCacheKey {
  readonly workspaceId: string;
  readonly repositoryId: string;
  readonly analyzerId: string;
  readonly analyzerVersion: string;
  readonly format: number;
  /** sha256 of the descriptor's inputs and budget. */
  readonly descriptorDigest: string;
  /** sha256 of the packages and the wanted files (path, problem, text digest). */
  readonly inputDigest: string;
}

/** What an analyzer returned, after validation; reused in place of running it. */
export interface CachedOutput {
  readonly facts: readonly Fact[];
  readonly gaps: readonly { readonly path: string; readonly reason: GapReason }[];
  readonly counts: readonly AnalyzerCount[];
}

export interface AnalysisCache {
  /** The stored output when every key field matches, else null. Never trusted: callers validate. */
  get(key: AnalysisCacheKey): unknown;
  /** Replaces the entry of (workspace, repository, analyzer). */
  set(key: AnalysisCacheKey, output: CachedOutput): void;
}

/** In-memory adapter, for tests and the memory store. */
export function createMemoryAnalysisCache(): AnalysisCache {
  const entries = new Map<string, { key: AnalysisCacheKey; output: string }>();
  const slot = (key: AnalysisCacheKey): string =>
    JSON.stringify([key.workspaceId, key.repositoryId, key.analyzerId]);
  return {
    get(key) {
      const entry = entries.get(slot(key));
      if (!entry) return null;
      const stored = entry.key;
      const matches =
        stored.analyzerVersion === key.analyzerVersion &&
        stored.format === key.format &&
        stored.descriptorDigest === key.descriptorDigest &&
        stored.inputDigest === key.inputDigest;
      return matches ? (JSON.parse(entry.output) as unknown) : null;
    },
    set(key, output) {
      entries.set(slot(key), { key: { ...key }, output: JSON.stringify(output) });
    },
  };
}
