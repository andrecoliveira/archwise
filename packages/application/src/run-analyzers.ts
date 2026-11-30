import { compareCodeUnits } from '@archwise/domain';
import {
  isAnalyzerCount,
  isCoverageGap,
  hasContentMarkers,
  isExcludedInput,
  isFact,
  matchesInputName,
  type Analyzer,
  type AnalyzerCount,
  type CountCode,
  type Fact,
  type GapReason,
  type PackageFact,
} from './analyzer.js';
import {
  CACHE_FORMAT,
  type AnalysisCache,
  type AnalysisCacheKey,
  type CachedOutput,
} from './analysis-cache.js';
import type { Digest } from './ports.js';

export interface AnalyzerFileCandidate {
  /** Repository-relative, '/'-separated. */
  readonly path: string;
  readonly text: string | null;
  readonly problem: 'too-large' | 'binary' | 'unreadable' | 'budget' | null;
}

export interface AnalysisRepositoryInput {
  readonly repository: { readonly id: string; readonly label: string };
  readonly files: readonly AnalyzerFileCandidate[];
  readonly packages: readonly PackageFact[];
}

export interface AnalysisFact {
  readonly analyzerId: string;
  readonly analyzerVersion: string;
  readonly repositoryId: string;
  readonly fact: Fact;
}

export interface AnalysisCoverage {
  readonly repositoryId: string;
  readonly analyzerId: string;
  readonly analyzerVersion: string;
  readonly status: 'complete' | 'partial' | 'failed';
}

export interface AnalysisGap {
  readonly repositoryId: string;
  readonly analyzerId: string;
  readonly path: string;
  readonly reason: GapReason;
}

export interface AnalysisCount {
  readonly repositoryId: string;
  readonly analyzerId: string;
  readonly code: CountCode;
  readonly package: string | null;
  readonly count: number;
}

export interface AnalysisResult {
  readonly facts: readonly AnalysisFact[];
  readonly coverage: readonly AnalysisCoverage[];
  readonly gaps: readonly AnalysisGap[];
  readonly counts: readonly AnalysisCount[];
  readonly failures: readonly { readonly repositoryId: string; readonly analyzerId: string }[];
  /** Every analysis of this run, and whether its output came from the cache. */
  readonly runs: readonly AnalysisRun[];
}

export interface AnalysisRun {
  readonly repositoryId: string;
  readonly analyzerId: string;
  readonly reused: boolean;
}

export const EMPTY_ANALYSIS: AnalysisResult = Object.freeze({
  facts: [],
  coverage: [],
  gaps: [],
  counts: [],
  failures: [],
  runs: [],
});

export interface RunAnalyzersRequest {
  readonly analyzers: readonly Analyzer[];
  readonly repositories: readonly AnalysisRepositoryInput[];
  readonly now?: () => number;
  readonly signal?: AbortSignal;
  /** Reuses unchanged analyses (spec 2026-11-30 §4); `fresh` skips reads but still writes. */
  readonly cache?: {
    readonly store: AnalysisCache;
    readonly workspaceId: string;
    readonly digest: Digest;
    readonly fresh?: boolean;
    /** Overrides `CACHE_FORMAT`; for upgrade tests. */
    readonly format?: number;
  };
}

/** JSON with object keys sorted, so equal values always hash alike. */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => compareCodeUnits(a, b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Stores an output; a failed write only means the next scan reanalyzes. */
function saveQuietly(store: AnalysisCache, key: AnalysisCacheKey, output: CachedOutput): void {
  try {
    store.set(key, output);
  } catch {
    // Disk full, a busy database or a read-only file: skip the write.
  }
}

function isCachedOutput(value: unknown): value is {
  facts: Fact[];
  gaps: { path: string; reason: GapReason }[];
  counts: AnalyzerCount[];
} {
  if (value === null || typeof value !== 'object') return false;
  const output = value as Record<string, unknown>;
  return (
    Array.isArray(output.facts) &&
    output.facts.every(isFact) &&
    Array.isArray(output.gaps) &&
    output.gaps.every(isCoverageGap) &&
    Array.isArray(output.counts) &&
    output.counts.every(isAnalyzerCount)
  );
}

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

function wants(analyzer: Analyzer, file: { path: string; text: string | null }): boolean {
  const name = baseName(file.path);
  const { fileNames, extensions, exclude, contentMarkers } = analyzer.descriptor.inputs;
  if (fileNames.some((pattern) => matchesInputName(name, pattern))) return true;
  if (!extensions.some((extension) => name.endsWith(extension))) return false;
  if (isExcludedInput(file.path, exclude)) return false;
  // A marker analyzer only sees files whose text it can check and that match.
  return (
    contentMarkers === undefined ||
    (file.text !== null && hasContentMarkers(file.text, contentMarkers))
  );
}

/** The union of every analyzer's declared inputs, sorted and unique. */
export function analyzerInputs(analyzers: readonly Analyzer[]): {
  fileNames: string[];
  extensions: string[];
  sourceExtensions: string[];
  exclude: { names: string[]; directories: string[]; extensions: string[] };
  contentMarkers: Record<string, string[][]>;
} {
  const unique = (values: string[]): string[] => [...new Set(values)].sort(compareCodeUnits);
  // Per extension, the marker sets of the analyzers reading it: a file is an input when it
  // matches any one set. An extension that some analyzer reads without markers has none.
  const contentMarkers: Record<string, string[][]> = {};
  const unfiltered = new Set<string>();
  for (const analyzer of analyzers) {
    const { extensions, contentMarkers: markers } = analyzer.descriptor.inputs;
    for (const extension of extensions) {
      if (markers === undefined) unfiltered.add(extension);
      else (contentMarkers[extension] ??= []).push([...markers]);
    }
  }
  for (const extension of unfiltered) delete contentMarkers[extension];
  return {
    fileNames: unique(analyzers.flatMap((a) => [...a.descriptor.inputs.fileNames])),
    extensions: unique(analyzers.flatMap((a) => [...a.descriptor.inputs.extensions])),
    sourceExtensions: unique(
      analyzers.flatMap((a) =>
        a.descriptor.inputs.source === true ? [...a.descriptor.inputs.extensions] : [],
      ),
    ),
    exclude: {
      names: unique(analyzers.flatMap((a) => [...(a.descriptor.inputs.exclude?.names ?? [])])),
      directories: unique(
        analyzers.flatMap((a) => [...(a.descriptor.inputs.exclude?.directories ?? [])]),
      ),
      // Exclusions apply only to the extensions of the analyzers that declare them.
      extensions: unique(
        analyzers.flatMap((a) =>
          a.descriptor.inputs.exclude === undefined ? [] : [...a.descriptor.inputs.extensions],
        ),
      ),
    },
    contentMarkers: Object.fromEntries(
      Object.entries(contentMarkers).sort(([a], [b]) => compareCodeUnits(a, b)),
    ),
  };
}

function isOutput(value: unknown): value is {
  status: 'complete' | 'partial';
  facts: unknown[];
  gaps: unknown[];
  counts?: unknown[];
} {
  if (value === null || typeof value !== 'object') return false;
  const output = value as Record<string, unknown>;
  return (
    (output.status === 'complete' || output.status === 'partial') &&
    Array.isArray(output.facts) &&
    Array.isArray(output.gaps) &&
    (output.counts === undefined ||
      (Array.isArray(output.counts) && output.counts.every(isAnalyzerCount)))
  );
}

/**
 * Runs each analyzer once per repository, in analyzer-ID order. A failure (exception, invalid
 * output, or a return after the deadline) discards only that analyzer's findings for that
 * repository; everything else is kept. An abort rethrows.
 */
export function runAnalyzers(request: RunAnalyzersRequest): AnalysisResult {
  const now = request.now ?? Date.now;
  const signal = request.signal ?? new AbortController().signal;
  const analyzers = [...request.analyzers].sort((a, b) =>
    compareCodeUnits(a.descriptor.id, b.descriptor.id),
  );
  const facts: AnalysisFact[] = [];
  const coverage: AnalysisCoverage[] = [];
  const gaps: AnalysisGap[] = [];
  const counts: AnalysisCount[] = [];
  const failures: { repositoryId: string; analyzerId: string }[] = [];
  const runs: AnalysisRun[] = [];
  const cache = request.cache;
  const descriptorDigests = new Map<string, string>();
  const descriptorDigest = (analyzer: Analyzer, digest: Digest): string => {
    const id = analyzer.descriptor.id;
    let value = descriptorDigests.get(id);
    if (value === undefined) {
      const { inputs, budget } = analyzer.descriptor;
      value = digest.sha256Hex(stableJson({ inputs, budget }));
      descriptorDigests.set(id, value);
    }
    return value;
  };
  const textDigests = new Map<string, string>();

  for (const input of request.repositories) {
    const repositoryId = input.repository.id;
    const files = [...input.files].sort((a, b) => compareCodeUnits(a.path, b.path));
    for (const analyzer of analyzers) {
      signal.throwIfAborted();
      const { id: analyzerId, version: analyzerVersion, budget } = analyzer.descriptor;
      const own: AnalysisGap[] = [];
      const usable: { path: string; text: string }[] = [];
      let status: 'complete' | 'partial' = 'complete';
      const wanted = files.filter((candidate) => wants(analyzer, candidate));
      let key: AnalysisCacheKey | null = null;
      if (cache) {
        // Relative paths repeat across repositories, so the memo is per repository.
        const textDigest = (path: string, text: string): string => {
          const slot = `${repositoryId}\u0000${path}`;
          let value = textDigests.get(slot);
          if (value === undefined) {
            value = cache.digest.sha256Hex(text);
            textDigests.set(slot, value);
          }
          return value;
        };
        key = {
          workspaceId: cache.workspaceId,
          repositoryId,
          analyzerId,
          analyzerVersion,
          format: cache.format ?? CACHE_FORMAT,
          descriptorDigest: descriptorDigest(analyzer, cache.digest),
          inputDigest: cache.digest.sha256Hex(
            stableJson([
              input.repository,
              input.packages,
              wanted.map((file) => [
                file.path,
                file.problem,
                file.text === null ? null : textDigest(file.path, file.text),
              ]),
            ]),
          ),
        };
      }
      for (const file of wanted) {
        if (file.problem !== null || file.text === null) {
          own.push({
            repositoryId,
            analyzerId,
            path: file.path,
            reason: file.problem ?? 'unreadable',
          });
          if (file.problem === 'budget') status = 'partial';
        } else if (usable.length >= budget.maxFiles) {
          own.push({ repositoryId, analyzerId, path: file.path, reason: 'budget' });
          status = 'partial';
        } else {
          usable.push({ path: file.path, text: file.text });
        }
      }
      // A cache fault is a miss: the cache may only save work, never fail a scan.
      let cached: unknown = null;
      if (key && !cache!.fresh) {
        try {
          cached = cache!.store.get(key);
        } catch {
          cached = null;
        }
      }
      if (cached !== null && isCachedOutput(cached)) {
        coverage.push({ repositoryId, analyzerId, analyzerVersion, status });
        runs.push({ repositoryId, analyzerId, reused: true });
        for (const fact of cached.facts) {
          facts.push({ analyzerId, analyzerVersion, repositoryId, fact });
        }
        gaps.push(...own);
        for (const gap of cached.gaps) {
          gaps.push({ repositoryId, analyzerId, path: gap.path, reason: gap.reason });
        }
        for (const count of cached.counts) counts.push({ repositoryId, analyzerId, ...count });
        continue;
      }
      runs.push({ repositoryId, analyzerId, reused: false });
      const deadline = now() + budget.timeMs;
      let output: unknown;
      let failed = false;
      try {
        output = analyzer.analyze({
          repository: input.repository,
          files: usable,
          packages: input.packages,
          deadline,
          signal,
          now,
        });
      } catch {
        failed = true;
      }
      signal.throwIfAborted();
      if (
        failed ||
        now() > deadline ||
        !isOutput(output) ||
        !output.facts.every(isFact) ||
        !output.gaps.every(isCoverageGap)
      ) {
        coverage.push({ repositoryId, analyzerId, analyzerVersion, status: 'failed' });
        failures.push({ repositoryId, analyzerId });
        continue;
      }
      // Only an output the analyzer itself called complete is reproducible (a deadline is not).
      if (key && output.status === 'complete') {
        saveQuietly(cache!.store, key, {
          facts: output.facts,
          gaps: (output.gaps as { path: string; reason: GapReason }[]).map(({ path, reason }) => ({
            path,
            reason,
          })),
          counts: (output.counts ?? []) as AnalyzerCount[],
        });
      }
      if (output.status === 'partial') status = 'partial';
      coverage.push({ repositoryId, analyzerId, analyzerVersion, status });
      for (const fact of output.facts) {
        facts.push({ analyzerId, analyzerVersion, repositoryId, fact });
      }
      gaps.push(...own);
      for (const gap of output.gaps as { path: string; reason: GapReason }[]) {
        gaps.push({ repositoryId, analyzerId, path: gap.path, reason: gap.reason });
      }
      for (const count of (output.counts ?? []) as AnalyzerCount[]) {
        counts.push({ repositoryId, analyzerId, ...count });
      }
    }
  }
  const byOwner = (
    a: { repositoryId: string; analyzerId: string },
    b: { repositoryId: string; analyzerId: string },
  ): number =>
    compareCodeUnits(a.repositoryId, b.repositoryId) ||
    compareCodeUnits(a.analyzerId, b.analyzerId);
  return {
    facts: facts.sort(byOwner),
    coverage: coverage.sort(byOwner),
    gaps: gaps.sort(byOwner),
    counts: counts.sort(byOwner),
    failures: failures.sort(byOwner),
    runs: runs.sort(byOwner),
  };
}
