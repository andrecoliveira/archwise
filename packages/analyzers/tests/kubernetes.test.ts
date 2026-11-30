import { expect, test } from 'vitest';
import { isFact, type AnalyzerOutput, type Fact } from '@archwise/application';
import { kubernetesManifest } from '../src/kubernetes.js';

const run = (files: Record<string, string>): AnalyzerOutput =>
  kubernetesManifest.analyze({
    repository: { id: 'repo-root', label: 'shop' },
    files: Object.entries(files)
      .map(([path, text]) => ({ path, text }))
      .sort((a, b) => (a.path < b.path ? -1 : 1)),
    packages: [],
    deadline: Number.MAX_SAFE_INTEGER,
    signal: new AbortController().signal,
    now: () => 0,
  });
const deployments = (output: AnalyzerOutput) =>
  output.facts.filter(
    (fact): fact is Extract<Fact, { type: 'deployment' }> => fact.type === 'deployment',
  );

const API = [
  'apiVersion: apps/v1',
  'kind: Deployment',
  'metadata:',
  '  name: api',
  'spec:',
  '  replicas: 2',
  '  template:',
  '    metadata:',
  '      labels: { app: api, tier: web }',
  '    spec:',
  '      containers:',
  '        - name: api',
  '          image: ghcr.io/shop/api:1.0',
  '          ports: [{ containerPort: 3000 }]',
  '          env:',
  '            - { name: DB_PASSWORD, value: hunter2 }',
  '---',
  'apiVersion: v1',
  'kind: Service',
  'metadata: { name: api }',
  'spec:',
  '  selector: { app: api }',
  '  ports: [{ port: 80, targetPort: 3000 }]',
  '',
].join('\n');

test('descriptor reads YAML as a source analyzer', () => {
  expect(kubernetesManifest.descriptor).toEqual({
    id: 'kubernetes-manifest',
    version: '1.0.0',
    inputs: {
      fileNames: [],
      extensions: ['.yaml', '.yml'],
      source: true,
      contentMarkers: ['apiVersion:', 'kind:'],
    },
    budget: { timeMs: 10000, maxFiles: 5000 },
  });
});

test('reads Deployment, StatefulSet and CronJob containers', () => {
  const output = run({
    'k8s/api.yaml': API,
    'k8s/db.yml': [
      'apiVersion: apps/v1',
      'kind: StatefulSet',
      'metadata: { name: postgres }',
      'spec:',
      '  template:',
      '    spec:',
      '      containers: [{ name: pg, image: "postgres:16" }]',
      '',
    ].join('\n'),
    'k8s/report.yaml': [
      'apiVersion: batch/v1',
      'kind: CronJob',
      'metadata: { name: nightly-report }',
      'spec:',
      '  schedule: "30 2 * * *"',
      '  jobTemplate:',
      '    spec:',
      '      template:',
      '        spec:',
      '          containers: [{ name: r, image: ghcr.io/shop/worker:1.0 }]',
      '',
    ].join('\n'),
  });
  expect(
    deployments(output).map((f) => ({
      file: f.file,
      kind: f.kind,
      name: f.name,
      image: f.image,
      resource: f.resource,
      ports: f.ports,
      replicas: f.replicas,
      schedule: f.schedule,
      labels: f.labels,
      lines: f.evidence[0]!.lines,
      rule: f.evidence[0]!.ruleId,
    })),
  ).toEqual([
    {
      file: 'k8s/api.yaml',
      kind: 'Deployment',
      name: 'api',
      image: 'ghcr.io/shop/api:1.0',
      resource: null,
      ports: [80, 3000],
      replicas: 2,
      schedule: null,
      labels: { app: 'api', tier: 'web' },
      lines: { start: 1, end: 16 },
      rule: 'kubernetes-workload',
    },
    {
      file: 'k8s/db.yml',
      kind: 'StatefulSet',
      name: 'postgres',
      image: 'postgres:16',
      resource: { kind: 'datastore', technology: 'postgresql', label: 'PostgreSQL' },
      ports: [],
      replicas: null,
      schedule: null,
      labels: {},
      lines: { start: 1, end: 7 },
      rule: 'kubernetes-workload',
    },
    {
      file: 'k8s/report.yaml',
      kind: 'CronJob',
      name: 'nightly-report',
      image: 'ghcr.io/shop/worker:1.0',
      resource: null,
      ports: [],
      replicas: null,
      schedule: '30 2 * * *',
      labels: {},
      lines: { start: 1, end: 10 },
      rule: 'kubernetes-workload',
    },
  ]);
  for (const fact of output.facts) expect(isFact(fact)).toBe(true);
  expect(output.gaps).toEqual([]);
});

test('an ambiguous Service attaches nothing and is counted', () => {
  const twin = API.split('---')[0]!.replace('name: api\n', 'name: api-canary\n');
  const output = run({ 'k8s/api.yaml': API, 'k8s/canary.yaml': twin });
  expect(deployments(output).map((f) => [f.name, f.ports])).toEqual([
    ['api', [3000]],
    ['api-canary', [3000]],
  ]);
  expect(output.counts).toEqual([{ code: 'ambiguous-selector', package: null, count: 1 }]);
});

test('non-Kubernetes YAML is ignored silently', () => {
  const output = run({
    '.github/workflows/ci.yml': 'name: ci\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n',
    'openapi.yaml': 'openapi: 3.1.0\ninfo: { title: x, version: "1" }\n',
    'locales/en.yaml': 'kind: of a greeting\nhello: Hello\n',
  });
  expect(output.facts).toEqual([]);
  expect(output.gaps).toEqual([]);
});

test('helm and kustomize are unsupported', () => {
  const output = run({
    'chart/templates/deploy.yaml':
      'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: {{ .Release.Name }}\n',
    'k8s/kustomization.yaml':
      'apiVersion: kustomize.config.k8s.io/v1beta1\nkind: Kustomization\nresources: [api.yaml]\n',
  });
  expect(output.facts).toEqual([]);
  expect(output.gaps).toEqual([
    { path: 'chart/templates/deploy.yaml', reason: 'unsupported' },
    { path: 'k8s/kustomization.yaml', reason: 'unsupported' },
  ]);
});

test('invalid YAML in a manifest is invalid-syntax', () => {
  const output = run({
    'k8s/bad.yaml': 'apiVersion: v1\nkind: Deployment\nmetadata: { name: a\n',
    'k8s/dup.yaml': 'apiVersion: v1\nkind: Deployment\nkind: Service\n',
  });
  expect(output.gaps).toEqual([
    { path: 'k8s/bad.yaml', reason: 'invalid-syntax' },
    { path: 'k8s/dup.yaml', reason: 'invalid-syntax' },
  ]);
});

test('secrets and env never reach facts', () => {
  const output = run({
    'k8s/api.yaml': API,
    'k8s/secret.yaml': [
      'apiVersion: v1',
      'kind: Secret',
      'metadata: { name: db }',
      'stringData: { password: s3cr3t-value }',
      '',
    ].join('\n'),
  });
  const text = JSON.stringify(output);
  expect(text).not.toContain('hunter2');
  expect(text).not.toContain('DB_PASSWORD');
  expect(text).not.toContain('s3cr3t-value');
});

test('computed names and images are skipped', () => {
  const output = run({
    'k8s/a.yaml': [
      'apiVersion: apps/v1',
      'kind: Deployment',
      'metadata: { name: 3 }',
      'spec: { template: { spec: { containers: [{ name: a, image: x:1 }] } } }',
      '---',
      'apiVersion: apps/v1',
      'kind: Deployment',
      'metadata: { name: b }',
      'spec: { template: { spec: { containers: [{ name: b }] } } }',
      '',
    ].join('\n'),
  });
  expect(deployments(output)).toEqual([]);
});

test('Services match only in their namespace, and copies of one workload are one match', () => {
  const inNamespace = (namespace: string) =>
    API.replace('  name: api\n', `  name: api\n  namespace: ${namespace}\n`).replace(
      'metadata: { name: api }',
      `metadata: { name: api, namespace: ${namespace} }`,
    );
  const output = run({
    'k8s/prod/api.yaml': inNamespace('prod'),
    'k8s/staging/api.yaml': inNamespace('staging'),
    'k8s/staging/api-copy.yaml': inNamespace('staging').split('---')[0]!,
  });
  expect(deployments(output).map((f) => [f.file, f.namespace, f.ports])).toEqual([
    ['k8s/prod/api.yaml', 'prod', [80, 3000]],
    ['k8s/staging/api-copy.yaml', 'staging', [80, 3000]],
    ['k8s/staging/api.yaml', 'staging', [80, 3000]],
  ]);
  expect(output.counts).toEqual([]);
});

test('matching Services stays fast with many workloads', () => {
  const docs: string[] = [];
  for (let i = 0; i < 4000; i += 1) {
    docs.push(
      [
        'apiVersion: apps/v1',
        'kind: Deployment',
        `metadata: { name: w${i} }`,
        `spec: { template: { metadata: { labels: { app: w${i}, tier: web } }, spec: { containers: [{ name: c, image: "img${i}:1" }] } } }`,
        '---',
        'apiVersion: v1',
        'kind: Service',
        `metadata: { name: s${i} }`,
        `spec: { selector: { app: w${i}, tier: web }, ports: [{ port: 80 }] }`,
      ].join('\n'),
    );
  }
  const started = performance.now();
  const output = run({ 'k8s/all.yaml': docs.join('\n---\n') });
  expect(deployments(output)).toHaveLength(4000);
  expect(deployments(output)[3999]!.ports).toEqual([80]);
  expect(performance.now() - started).toBeLessThan(5000);
});
