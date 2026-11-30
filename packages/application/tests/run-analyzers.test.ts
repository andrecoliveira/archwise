import { expect, test } from 'vitest';
import {
  analyzerInputs,
  isFact,
  matchesExcludeName,
  matchesInputName,
  runAnalyzers,
  type Analyzer,
  type AnalyzerDescriptor,
  type AnalyzerInput,
  type AnalysisRepositoryInput,
  type Fact,
} from '../src/index.js';

const descriptor = (overrides: Partial<AnalyzerDescriptor> = {}): AnalyzerDescriptor => ({
  id: 'test-analyzer',
  version: '1.0.0',
  inputs: { fileNames: [], extensions: [] },
  budget: { timeMs: 1000, maxFiles: 100 },
  ...overrides,
});

const fact = (technology: string): Fact => ({
  type: 'resource',
  kind: 'datastore',
  technology,
  label: technology,
  confidence: 'inferred',
  compose: null,
  evidence: [{ path: 'package.json', lines: null, ruleId: 'test' }],
});

const repo = (
  id: string,
  files: AnalysisRepositoryInput['files'] = [],
): AnalysisRepositoryInput => ({ repository: { id, label: id }, files, packages: [] });

const analyzer = (
  analyze: (input: AnalyzerInput) => unknown,
  overrides: Partial<AnalyzerDescriptor> = {},
): Analyzer => ({
  descriptor: descriptor(overrides),
  analyze: analyze as Analyzer['analyze'],
});

test('routes files by name and extension and passes repository-relative text', () => {
  let seen: string[] = [];
  const subject = analyzer(
    (input) => {
      seen = input.files.map((file) => file.path);
      return { status: 'complete', facts: [], gaps: [] };
    },
    { inputs: { fileNames: ['compose.yaml'], extensions: ['.prisma'] } },
  );
  runAnalyzers({
    analyzers: [subject],
    repositories: [
      repo('repo-a', [
        { path: 'compose.yaml', text: 'services: {}', problem: null },
        { path: 'db/schema.prisma', text: 'x', problem: null },
        { path: 'x.ts', text: 'x', problem: null },
      ]),
    ],
  });
  expect(seen).toEqual(['compose.yaml', 'db/schema.prisma']);
});

test('a throwing analyzer fails only its own repository', () => {
  const flaky = analyzer(
    (input) => {
      if (input.repository.id === 'repo-b') throw new Error('boom');
      return { status: 'complete', facts: [fact('pg')], gaps: [] };
    },
    { id: 'a-flaky' },
  );
  const healthy = analyzer(() => ({ status: 'complete', facts: [fact('redis')], gaps: [] }), {
    id: 'b-healthy',
  });
  const result = runAnalyzers({
    analyzers: [healthy, flaky],
    repositories: [repo('repo-a'), repo('repo-b')],
  });
  expect(result.coverage.filter((row) => row.analyzerId === 'a-flaky')).toEqual([
    { repositoryId: 'repo-a', analyzerId: 'a-flaky', analyzerVersion: '1.0.0', status: 'complete' },
    { repositoryId: 'repo-b', analyzerId: 'a-flaky', analyzerVersion: '1.0.0', status: 'failed' },
  ]);
  expect(result.failures).toEqual([{ repositoryId: 'repo-b', analyzerId: 'a-flaky' }]);
  expect(result.facts.filter((f) => f.analyzerId === 'a-flaky').map((f) => f.repositoryId)).toEqual(
    ['repo-a'],
  );
  expect(
    result.facts.filter((f) => f.analyzerId === 'b-healthy').map((f) => f.repositoryId),
  ).toEqual(['repo-a', 'repo-b']);
});

test('an invalid fact fails the analyzer', () => {
  const result = runAnalyzers({
    analyzers: [
      analyzer(() => ({
        status: 'complete',
        facts: [fact('pg'), { type: 'resource', kind: 'cache' }],
        gaps: [],
      })),
    ],
    repositories: [repo('repo-a')],
  });
  expect(result.coverage[0]!.status).toBe('failed');
  expect(result.facts).toEqual([]);
});

test('a non-object output fails the analyzer', () => {
  const result = runAnalyzers({
    analyzers: [analyzer(() => null)],
    repositories: [repo('repo-a')],
  });
  expect(result.coverage[0]!.status).toBe('failed');
});

test('finishing after the deadline fails the analyzer', () => {
  let clock = 0;
  const result = runAnalyzers({
    analyzers: [
      analyzer(() => {
        clock += 1001;
        return { status: 'complete', facts: [fact('pg')], gaps: [] };
      }),
    ],
    repositories: [repo('repo-a')],
    now: () => clock,
  });
  expect(result.coverage[0]!.status).toBe('failed');
  expect(result.facts).toEqual([]);
});

test('partial status is kept', () => {
  const result = runAnalyzers({
    analyzers: [analyzer(() => ({ status: 'partial', facts: [], gaps: [] }))],
    repositories: [repo('repo-a')],
  });
  expect(result.coverage[0]!.status).toBe('partial');
});

test('problem files become gaps', () => {
  let received = -1;
  const result = runAnalyzers({
    analyzers: [
      analyzer(
        (input) => {
          received = input.files.length;
          return { status: 'complete', facts: [], gaps: [] };
        },
        { inputs: { fileNames: ['compose.yaml'], extensions: [] } },
      ),
    ],
    repositories: [repo('repo-a', [{ path: 'compose.yaml', text: null, problem: 'too-large' }])],
  });
  expect(received).toBe(0);
  expect(result.gaps).toEqual([
    {
      repositoryId: 'repo-a',
      analyzerId: 'test-analyzer',
      path: 'compose.yaml',
      reason: 'too-large',
    },
  ]);
});

test('maxFiles overflow becomes budget gaps', () => {
  let received: string[] = [];
  const result = runAnalyzers({
    analyzers: [
      analyzer(
        (input) => {
          received = input.files.map((file) => file.path);
          return { status: 'complete', facts: [], gaps: [] };
        },
        {
          inputs: { fileNames: [], extensions: ['.prisma'] },
          budget: { timeMs: 1000, maxFiles: 1 },
        },
      ),
    ],
    repositories: [
      repo('repo-a', [
        { path: 'b.prisma', text: 'x', problem: null },
        { path: 'a.prisma', text: 'x', problem: null },
      ]),
    ],
  });
  expect(received).toEqual(['a.prisma']);
  expect(result.gaps.map((gap) => [gap.path, gap.reason])).toEqual([['b.prisma', 'budget']]);
  expect(result.coverage[0]!.status).toBe('partial');
});

test("an analyzer's own gaps are kept", () => {
  const result = runAnalyzers({
    analyzers: [
      analyzer(() => ({
        status: 'complete',
        facts: [],
        gaps: [{ path: 'nx.json', reason: 'unsupported' }],
      })),
    ],
    repositories: [repo('repo-a')],
  });
  expect(result.gaps).toEqual([
    { repositoryId: 'repo-a', analyzerId: 'test-analyzer', path: 'nx.json', reason: 'unsupported' },
  ]);
});

test('abort rethrows', () => {
  const controller = new AbortController();
  controller.abort();
  expect(() =>
    runAnalyzers({
      analyzers: [analyzer(() => ({ status: 'complete', facts: [], gaps: [] }))],
      repositories: [repo('repo-a')],
      signal: controller.signal,
    }),
  ).toThrow(expect.objectContaining({ name: 'AbortError' }));
});

test('version is carried', () => {
  const result = runAnalyzers({
    analyzers: [
      analyzer(() => ({ status: 'complete', facts: [fact('pg')], gaps: [] }), {
        version: '2.0.0',
      }),
    ],
    repositories: [repo('repo-a')],
  });
  expect(result.coverage[0]!.analyzerVersion).toBe('2.0.0');
  expect(result.facts[0]!.analyzerVersion).toBe('2.0.0');
});

test('isFact rejects unknown keys', () => {
  const relation: Fact = {
    type: 'relation',
    kind: 'depends-on',
    from: { package: 'package.json' },
    to: { resource: { kind: 'datastore', technology: 'postgresql' } },
    confidence: 'inferred',
    reason: 'client-library:pg',
    evidence: [{ path: 'package.json', lines: { start: 1, end: 2 }, ruleId: 'client-library' }],
  };
  expect(isFact(relation)).toBe(true);
  expect(isFact({ ...relation, extra: 1 })).toBe(false);
  expect(
    isFact({ ...relation, evidence: [{ path: 'a', lines: { start: 3, end: 2 }, ruleId: 'r' }] }),
  ).toBe(false);
  expect(isFact({ ...relation, to: { compose: { file: 'compose.yaml', service: 'db' } } })).toBe(
    true,
  );
});

test('a file name with one wildcard routes matching names only', () => {
  expect(matchesInputName('compose.prod.yaml', 'compose.*.yaml')).toBe(true);
  expect(matchesInputName('compose.yaml', 'compose.*.yaml')).toBe(false);
  expect(matchesInputName('docker-compose.yaml', 'compose.*.yaml')).toBe(false);
  expect(matchesInputName('compose.yaml', 'compose.yaml')).toBe(true);
  let seen: string[] = [];
  runAnalyzers({
    analyzers: [
      analyzer(
        (input) => {
          seen = input.files.map((file) => file.path);
          return { status: 'complete', facts: [], gaps: [] };
        },
        { inputs: { fileNames: ['compose.*.yaml'], extensions: [] } },
      ),
    ],
    repositories: [
      repo('repo-a', [
        { path: 'compose.yaml', text: 'x', problem: null },
        { path: 'deploy/compose.dev.yaml', text: 'x', problem: null },
      ]),
    ],
  });
  expect(seen).toEqual(['deploy/compose.dev.yaml']);
});

test('isFact accepts an optional external category only on external resources', () => {
  const resource = {
    type: 'resource',
    kind: 'external-system',
    technology: 'stripe',
    label: 'Stripe',
    confidence: 'inferred',
    compose: null,
    evidence: [{ path: 'package.json', lines: null, ruleId: 'client-library' }],
  };
  expect(isFact(resource)).toBe(true);
  expect(isFact({ ...resource, category: 'payments' })).toBe(true);
  expect(isFact({ ...resource, category: 'banking' })).toBe(false);
  expect(isFact({ ...resource, kind: 'datastore', category: 'payments' })).toBe(false);
});

test('isFact accepts compose-property facts with an allowlisted name only', () => {
  const property = {
    type: 'compose-property',
    compose: { file: 'compose.yaml', service: 'api' },
    name: 'ports',
    value: '8080:80',
    evidence: [{ path: 'compose.yaml', lines: { start: 4, end: 5 }, ruleId: 'compose-property' }],
  };
  expect(isFact(property)).toBe(true);
  expect(isFact({ ...property, name: 'environment' })).toBe(false);
  expect(isFact({ ...property, value: 1 })).toBe(false);
});

const ev = [{ path: 'apps/api/src/a.ts', lines: { start: 1, end: 1 }, ruleId: 'route' }];

test('isFact accepts route, http-call and env-reference with exact keys', () => {
  const route = {
    type: 'route',
    package: 'apps/api/package.json',
    method: 'GET',
    path: '/orders',
    framework: 'express',
    evidence: ev,
  };
  const call = {
    type: 'http-call',
    package: 'apps/web/package.json',
    method: null,
    target: { kind: 'env', host: null, env: 'API_URL', path: '/orders' },
    text: '${API_URL}/orders',
    evidence: ev,
  };
  const env = {
    type: 'env-reference',
    package: 'apps/api/package.json',
    name: 'PORT',
    evidence: ev,
  };
  for (const good of [route, call, env, { ...route, method: 'ANY' }, { ...call, method: 'POST' }]) {
    expect(isFact(good)).toBe(true);
  }
  for (const bad of [
    { ...route, extra: 1 },
    { ...route, method: 'FETCH' },
    { ...route, path: 3 },
    { ...call, extra: 1 },
    { ...call, path: 3 },
    { ...call, target: { ...call.target, kind: 'other' } },
    { ...call, target: { ...call.target, extra: 1 } },
    { ...call, text: null },
    { ...env, extra: 1 },
    { ...env, name: 3 },
  ]) {
    expect(isFact(bad)).toBe(false);
  }
});

test('isFact accepts topic and job facts', () => {
  const topic = {
    type: 'topic',
    package: 'apps/api/package.json',
    technology: 'bullmq',
    name: 'emails',
    direction: 'publishes',
    confidence: 'inferred',
    evidence: ev,
  };
  const job = {
    type: 'job',
    package: 'apps/worker/package.json',
    technology: 'node-cron',
    schedule: '0 * * * *',
    queue: null,
    evidence: ev,
  };
  for (const good of [
    topic,
    job,
    { ...topic, direction: 'consumes' },
    { ...job, queue: 'emails' },
  ]) {
    expect(isFact(good)).toBe(true);
  }
  const noSchedule: Record<string, unknown> = { ...job };
  delete noSchedule.schedule;
  for (const bad of [
    { ...topic, extra: 1 },
    { ...topic, direction: 'reads' },
    { ...topic, confidence: 'maybe' },
    { ...topic, name: 3 },
    { ...job, queue: 3 },
    { ...job, extra: 1 },
    noSchedule,
  ]) {
    expect(isFact(bad)).toBe(false);
  }
});

test('the runner passes counts through and rejects malformed counts', () => {
  const counting = (counts: unknown): Analyzer =>
    analyzer(() => ({ status: 'complete', facts: [], gaps: [], counts }));
  const ok = runAnalyzers({
    analyzers: [counting([{ code: 'dynamic-target', package: 'apps/api/package.json', count: 4 }])],
    repositories: [repo('repo-a')],
  });
  expect(ok.counts).toEqual([
    {
      repositoryId: 'repo-a',
      analyzerId: 'test-analyzer',
      code: 'dynamic-target',
      package: 'apps/api/package.json',
      count: 4,
    },
  ]);
  for (const bad of [
    [{ code: 'dynamic-target', package: null, count: -1 }],
    [{ code: 'dynamic-target', package: null, count: 1.5 }],
    [{ code: 'mystery', package: null, count: 1 }],
    [{ code: 'dynamic-target', package: null, count: 1, extra: true }],
    'nope',
  ]) {
    const result = runAnalyzers({ analyzers: [counting(bad)], repositories: [repo('repo-a')] });
    expect(result.failures).toEqual([{ repositoryId: 'repo-a', analyzerId: 'test-analyzer' }]);
    expect(result.counts).toEqual([]);
  }
  const none = runAnalyzers({
    analyzers: [analyzer(() => ({ status: 'complete', facts: [], gaps: [] }))],
    repositories: [repo('repo-a')],
  });
  expect(none.counts).toEqual([]);
  expect(none.failures).toEqual([]);
});

test('a file with problem budget becomes a budget gap', () => {
  const result = runAnalyzers({
    analyzers: [
      analyzer(() => ({ status: 'complete', facts: [], gaps: [] }), {
        inputs: { fileNames: [], extensions: ['.ts'] },
      }),
    ],
    repositories: [repo('repo-a', [{ path: 'src/a.ts', text: null, problem: 'budget' }])],
  });
  expect(result.gaps.map((gap) => [gap.path, gap.reason])).toEqual([['src/a.ts', 'budget']]);
  expect(result.coverage[0]!.status).toBe('partial');
});

test('analyzerInputs unions exclusions', () => {
  const a = analyzer(() => null, {
    id: 'a',
    inputs: {
      fileNames: [],
      extensions: ['.ts'],
      exclude: { names: ['*.test.*', '*.d.ts'], directories: ['e2e'] },
    },
  });
  const b = analyzer(() => null, {
    id: 'b',
    inputs: {
      fileNames: [],
      extensions: ['.js'],
      exclude: { names: ['*.min.js', '*.d.ts'], directories: ['__tests__'] },
    },
  });
  const c = analyzer(() => null, { id: 'c' });
  expect(analyzerInputs([a, b, c]).exclude).toEqual({
    names: ['*.d.ts', '*.min.js', '*.test.*'],
    directories: ['__tests__', 'e2e'],
    extensions: ['.js', '.ts'],
  });
  expect(analyzerInputs([c]).exclude).toEqual({ names: [], directories: [], extensions: [] });
});

test('content markers are per extension, and an unfiltered reader lifts them', () => {
  const k8s = analyzer(() => null, {
    id: 'k8s',
    inputs: { fileNames: [], extensions: ['.yaml'], contentMarkers: ['apiVersion:', 'kind:'] },
  });
  const other = analyzer(() => null, {
    id: 'other',
    inputs: { fileNames: [], extensions: ['.yaml'], contentMarkers: ['openapi:'] },
  });
  const plain = analyzer(() => null, {
    id: 'plain',
    inputs: { fileNames: [], extensions: ['.yaml'] },
  });
  expect(analyzerInputs([k8s, other]).contentMarkers).toEqual({
    '.yaml': [['apiVersion:', 'kind:'], ['openapi:']],
  });
  expect(analyzerInputs([k8s, plain]).contentMarkers).toEqual({});
});

test('a marker analyzer never receives files it cannot check or that do not match', () => {
  const seen: string[] = [];
  const k8s = analyzer(
    (input) => {
      seen.push(...input.files.map((file) => file.path));
      return { status: 'complete', facts: [], gaps: [] };
    },
    {
      id: 'k8s',
      inputs: { fileNames: [], extensions: ['.yaml'], contentMarkers: ['apiVersion:', 'kind:'] },
    },
  );
  const result = runAnalyzers({
    analyzers: [k8s],
    repositories: [
      {
        repository: { id: 'r', label: 'r' },
        packages: [],
        files: [
          { path: 'compose.yaml', text: 'services: {}\n', problem: null },
          { path: 'big.yaml', text: null, problem: 'too-large' },
          { path: 'k8s/a.yaml', text: 'apiVersion: v1\nkind: Service\n', problem: null },
        ],
      },
    ],
  });
  expect(seen).toEqual(['k8s/a.yaml']);
  expect(result.gaps).toEqual([]);
});

test('matchesExcludeName handles several stars', () => {
  expect(matchesExcludeName('a.test.ts', '*.test.*')).toBe(true);
  expect(matchesExcludeName('a.test.tsx', '*.test.*')).toBe(true);
  expect(matchesExcludeName('atest.ts', '*.test.*')).toBe(false);
  expect(matchesExcludeName('.test.ts', '*.test.*')).toBe(false);
  expect(matchesExcludeName('a.test.', '*.test.*')).toBe(false);
  expect(matchesExcludeName('types.d.ts', '*.d.ts')).toBe(true);
  expect(matchesExcludeName('d.ts', '*.d.ts')).toBe(false);
  expect(matchesExcludeName('app.min.js', '*.min.js')).toBe(true);
  expect(matchesExcludeName('exact.ts', 'exact.ts')).toBe(true);
  expect(matchesExcludeName('exact.tsx', 'exact.ts')).toBe(false);
  expect(matchesExcludeName('a.spec.test.ts', '*.test.*')).toBe(true);
});

test('excluded files never reach the analyzer', () => {
  let seen: string[] = [];
  runAnalyzers({
    analyzers: [
      analyzer(
        (input) => {
          seen = input.files.map((file) => file.path);
          return { status: 'complete', facts: [], gaps: [] };
        },
        {
          inputs: {
            fileNames: [],
            extensions: ['.ts'],
            exclude: { names: ['*.test.*'], directories: ['__tests__'] },
          },
        },
      ),
    ],
    repositories: [
      repo('repo-a', [
        { path: 'src/a.ts', text: 'x', problem: null },
        { path: 'src/a.test.ts', text: 'x', problem: null },
        { path: 'src/__tests__/b.ts', text: 'x', problem: null },
      ]),
    ],
  });
  expect(seen).toEqual(['src/a.ts']);
});

test('analyzerInputs lists the extensions of source analyzers only', () => {
  const source = analyzer(() => null, {
    id: 'source',
    inputs: { fileNames: [], extensions: ['.ts', '.js'], source: true },
  });
  const prisma = analyzer(() => null, {
    id: 'prisma',
    inputs: { fileNames: [], extensions: ['.prisma'] },
  });
  expect(analyzerInputs([source, prisma]).sourceExtensions).toEqual(['.js', '.ts']);
});

test('isFact accepts deployment facts', () => {
  const deployment = {
    type: 'deployment',
    package: null,
    file: 'k8s/api.yaml',
    kind: 'Deployment',
    name: 'api',
    namespace: null,
    image: 'ghcr.io/shop/api:1.0',
    resource: null,
    ports: [3000],
    replicas: 2,
    schedule: null,
    labels: { app: 'api' },
    evidence: ev,
  };
  for (const good of [
    deployment,
    { ...deployment, kind: 'dockerfile', package: 'apps/api/package.json', labels: {} },
    {
      ...deployment,
      resource: { kind: 'datastore', technology: 'postgresql', label: 'PostgreSQL' },
    },
    { ...deployment, kind: 'CronJob', schedule: '0 * * * *', replicas: null },
  ]) {
    expect(isFact(good)).toBe(true);
  }
  for (const bad of [
    { ...deployment, kind: 'Pod' },
    { ...deployment, namespace: 3 },
    { ...deployment, ports: ['3000'] },
    { ...deployment, ports: [1.5] },
    { ...deployment, labels: { app: 3 } },
    { ...deployment, replicas: -1 },
    { ...deployment, resource: { kind: 'cache', technology: 'x', label: 'x' } },
    { ...deployment, extra: 1 },
  ]) {
    expect(isFact(bad)).toBe(false);
  }
});
