import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import {
  CACHE_FORMAT,
  createMemoryAnalysisCache,
  runAnalyzers,
  type AnalysisCache,
  type AnalysisCacheKey,
  type AnalysisRepositoryInput,
  type Analyzer,
  type AnalyzerDescriptor,
  type AnalyzerInput,
  type Fact,
} from '../src/index.js';

const digest = { sha256Hex: (text: string) => createHash('sha256').update(text).digest('hex') };

const fact = (path: string): Fact => ({
  type: 'resource',
  kind: 'datastore',
  technology: 'postgres',
  label: path,
  confidence: 'inferred',
  compose: null,
  evidence: [{ path, lines: null, ruleId: 'test' }],
});

/** An analyzer that reports one fact per file and counts its calls. */
function counting(id: string, extension: string, overrides: Partial<AnalyzerDescriptor> = {}) {
  const calls: string[] = [];
  const analyzer: Analyzer = {
    descriptor: {
      id,
      version: '1.0.0',
      inputs: { fileNames: [], extensions: [extension] },
      budget: { timeMs: 1000, maxFiles: 100 },
      ...overrides,
    },
    analyze: ((input: AnalyzerInput) => {
      calls.push(input.repository.id);
      return {
        status: 'complete',
        facts: input.files.map((file) => fact(file.path)),
        gaps: [{ path: input.files[0]?.path ?? 'none', reason: 'unsupported' }],
        counts: [{ code: 'dynamic-target', package: null, count: input.files.length }],
      };
    }) as Analyzer['analyze'],
  };
  return { analyzer, calls };
}

const repo = (
  id: string,
  files: Record<string, string | null>,
  packages: AnalysisRepositoryInput['packages'] = [],
): AnalysisRepositoryInput => ({
  repository: { id, label: id },
  files: Object.entries(files).map(([path, text]) => ({
    path,
    text,
    problem: text === null ? 'too-large' : null,
  })),
  packages,
});

const workspace = (store: AnalysisCache, extra: { fresh?: boolean; format?: number } = {}) => ({
  store,
  workspaceId: 'ws-1',
  digest,
  ...extra,
});

const strip = (result: ReturnType<typeof runAnalyzers>) => ({
  facts: result.facts,
  coverage: result.coverage,
  gaps: result.gaps,
  counts: result.counts,
  failures: result.failures,
});

test('an unchanged rerun reuses every analysis and returns the same result', () => {
  const store = createMemoryAnalysisCache();
  const ts = counting('ts', '.ts');
  const yaml = counting('yaml', '.yaml');
  const repositories = [
    repo('repo-a', { 'a.ts': 'one', 'big.ts': null, 'c.yaml': 'k: v' }),
    repo('repo-b', { 'a.ts': 'two' }),
  ];
  const request = { analyzers: [ts.analyzer, yaml.analyzer], repositories };
  const first = runAnalyzers({ ...request, cache: workspace(store) });
  const second = runAnalyzers({ ...request, cache: workspace(store) });
  expect(first.runs.every((run) => !run.reused)).toBe(true);
  expect(second.runs).toEqual([
    { repositoryId: 'repo-a', analyzerId: 'ts', reused: true },
    { repositoryId: 'repo-a', analyzerId: 'yaml', reused: true },
    { repositoryId: 'repo-b', analyzerId: 'ts', reused: true },
    { repositoryId: 'repo-b', analyzerId: 'yaml', reused: true },
  ]);
  expect(ts.calls).toEqual(['repo-a', 'repo-b']);
  expect(strip(second)).toEqual(strip(first));
  expect(strip(second)).toEqual(strip(runAnalyzers(request)));
});

test('a changed file reruns only the analyzers that want it, in its repository', () => {
  const store = createMemoryAnalysisCache();
  const ts = counting('ts', '.ts');
  const yaml = counting('yaml', '.yaml');
  const analyzers = [ts.analyzer, yaml.analyzer];
  const before = [
    repo('repo-a', { 'a.ts': 'one', 'c.yaml': 'k' }),
    repo('repo-b', { 'a.ts': 'one' }),
  ];
  runAnalyzers({ analyzers, repositories: before, cache: workspace(store) });
  const after = [repo('repo-a', { 'a.ts': 'changed', 'c.yaml': 'k' }), before[1]!];
  const result = runAnalyzers({ analyzers, repositories: after, cache: workspace(store) });
  expect(result.runs.filter((run) => !run.reused)).toEqual([
    { repositoryId: 'repo-a', analyzerId: 'ts', reused: false },
  ]);
});

test('equal paths in different repositories never share a digest', () => {
  const store = createMemoryAnalysisCache();
  const ts = counting('ts', '.ts');
  const repositories = [repo('repo-a', { 'a.ts': 'one' }), repo('repo-b', { 'a.ts': 'two' })];
  runAnalyzers({ analyzers: [ts.analyzer], repositories, cache: workspace(store) });
  const swapped = [repo('repo-a', { 'a.ts': 'two' }), repo('repo-b', { 'a.ts': 'one' })];
  const result = runAnalyzers({
    analyzers: [ts.analyzer],
    repositories: swapped,
    cache: workspace(store),
  });
  expect(result.runs.map((run) => run.reused)).toEqual([false, false]);
});

test('analyzer version, cache format, descriptor and packages each invalidate', () => {
  const store = createMemoryAnalysisCache();
  const repositories = [repo('repo-a', { 'a.ts': 'one' })];
  const reused = (analyzer: Analyzer, extra: { format?: number } = {}, repos = repositories) =>
    runAnalyzers({ analyzers: [analyzer], repositories: repos, cache: workspace(store, extra) })
      .runs[0]!.reused;
  expect(reused(counting('ts', '.ts').analyzer)).toBe(false);
  expect(reused(counting('ts', '.ts').analyzer)).toBe(true);
  expect(reused(counting('ts', '.ts', { version: '1.1.0' }).analyzer)).toBe(false);
  expect(reused(counting('ts', '.ts', { version: '1.1.0' }).analyzer)).toBe(true);
  expect(
    reused(counting('ts', '.ts', { version: '1.1.0' }).analyzer, { format: CACHE_FORMAT + 1 }),
  ).toBe(false);
  const budget = { timeMs: 1000, maxFiles: 7 };
  expect(reused(counting('ts', '.ts', { version: '1.1.0', budget }).analyzer)).toBe(false);
  const withPackage = [
    repo('repo-a', { 'a.ts': 'one' }, [
      {
        path: 'package.json',
        directory: '',
        name: 'a',
        dependencies: [],
        devDependencies: [],
        workspaces: null,
      },
    ]),
  ];
  expect(
    reused(counting('ts', '.ts', { version: '1.1.0', budget }).analyzer, {}, withPackage),
  ).toBe(false);
});

test('partial, failed and late outputs are never cached', () => {
  let clock = 0;
  const outputs: Record<string, (input: AnalyzerInput) => unknown> = {
    partial: () => ({ status: 'partial', facts: [], gaps: [] }),
    throws: () => {
      throw new Error('boom');
    },
    invalid: () => ({ status: 'complete', facts: [{ type: 'nope' }], gaps: [] }),
    late: () => {
      clock += 5000;
      return { status: 'complete', facts: [], gaps: [] };
    },
  };
  const store = createMemoryAnalysisCache();
  const sets: string[] = [];
  const spy: AnalysisCache = {
    get: (key) => store.get(key),
    set: (key, output) => {
      sets.push(key.analyzerId);
      store.set(key, output);
    },
  };
  const analyzers: Analyzer[] = Object.entries(outputs).map(([id, analyze]) => ({
    descriptor: {
      id,
      version: '1.0.0',
      inputs: { fileNames: [], extensions: ['.ts'] },
      budget: { timeMs: 1000, maxFiles: 100 },
    },
    analyze: analyze as Analyzer['analyze'],
  }));
  const request = {
    analyzers,
    repositories: [repo('repo-a', { 'a.ts': 'one' })],
    now: () => clock,
    cache: workspace(spy),
  };
  runAnalyzers(request);
  const second = runAnalyzers(request);
  expect(sets).toEqual([]);
  expect(second.runs.every((run) => !run.reused)).toBe(true);
});

test('a corrupt or hand-edited entry is a miss, not a crash', () => {
  const ts = counting('ts', '.ts');
  const keys: AnalysisCacheKey[] = [];
  const corrupt: AnalysisCache = {
    get: (key) => {
      keys.push(key);
      return { facts: [{ type: 'resource' }], gaps: [], counts: [] };
    },
    set: () => undefined,
  };
  const result = runAnalyzers({
    analyzers: [ts.analyzer],
    repositories: [repo('repo-a', { 'a.ts': 'one' })],
    cache: workspace(corrupt),
  });
  expect(keys).toHaveLength(1);
  expect(result.runs[0]!.reused).toBe(false);
  expect(result.facts).toHaveLength(1);
});

test('fresh skips reads but still writes', () => {
  const store = createMemoryAnalysisCache();
  const ts = counting('ts', '.ts');
  const request = { analyzers: [ts.analyzer], repositories: [repo('repo-a', { 'a.ts': 'one' })] };
  runAnalyzers({ ...request, cache: workspace(store) });
  const fresh = runAnalyzers({ ...request, cache: workspace(store, { fresh: true }) });
  expect(fresh.runs[0]!.reused).toBe(false);
  expect(ts.calls).toHaveLength(2);
  expect(runAnalyzers({ ...request, cache: workspace(store) }).runs[0]!.reused).toBe(true);
});

test('the runner budget still applies to a reused analysis', () => {
  const store = createMemoryAnalysisCache();
  const ts = counting('ts', '.ts', { budget: { timeMs: 1000, maxFiles: 1 } });
  const request = {
    analyzers: [ts.analyzer],
    repositories: [repo('repo-a', { 'a.ts': 'one', 'b.ts': 'two' })],
  };
  const first = runAnalyzers({ ...request, cache: workspace(store) });
  const second = runAnalyzers({ ...request, cache: workspace(store) });
  expect(second.runs[0]!.reused).toBe(true);
  expect(second.coverage).toEqual(first.coverage);
  expect(second.coverage[0]!.status).toBe('partial');
  expect(second.gaps).toEqual(first.gaps);
});

test('a failing cache never fails the analysis', () => {
  const ts = counting('ts', '.ts');
  const broken: AnalysisCache = {
    get: () => {
      throw new Error('SQLITE_BUSY');
    },
    set: () => {
      throw new Error('disk full');
    },
  };
  const request = { analyzers: [ts.analyzer], repositories: [repo('repo-a', { 'a.ts': 'one' })] };
  const result = runAnalyzers({ ...request, cache: workspace(broken) });
  expect(result.runs).toEqual([{ repositoryId: 'repo-a', analyzerId: 'ts', reused: false }]);
  expect(strip(result)).toEqual(strip(runAnalyzers(request)));
});

test('a relabelled repository is reanalyzed', () => {
  const store = createMemoryAnalysisCache();
  const ts = counting('ts', '.ts');
  const files = { 'a.ts': 'one' };
  runAnalyzers({
    analyzers: [ts.analyzer],
    repositories: [repo('repo-a', files)],
    cache: workspace(store),
  });
  const renamed = { ...repo('repo-a', files), repository: { id: 'repo-a', label: 'renamed' } };
  const result = runAnalyzers({
    analyzers: [ts.analyzer],
    repositories: [renamed],
    cache: workspace(store),
  });
  expect(result.runs[0]!.reused).toBe(false);
});
