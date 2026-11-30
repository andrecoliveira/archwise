import { describe, expect, test } from 'vitest';
import {
  EMPTY_ANALYSIS,
  type AnalysisResult,
  type Fact,
  type InventoryManifest,
  type InventoryResult,
} from '@archwise/application';
import { createRevision } from '@archwise/domain';
import { buildArchitectureGraph } from '../src/graph.js';
import { buildGraphRevision } from '../src/revision.js';
import { repository } from './inventory-fixture.js';

/* Deployments: Dockerfiles and Kubernetes workloads (spec 2026-11-30 §6, §7). */

const manifest = (path: string, name: string, dependencies: string[] = []): InventoryManifest => ({
  repositoryId: 'repo-root',
  rootId: 'repo-root',
  path,
  name,
  framework: null,
  dependencies,
  runtimeDependencies: dependencies,
  devDependencies: [],
  workspaces: null,
  sha256: '0',
});
const API = 'apps/api/package.json';
const WORKER = 'apps/worker/package.json';
const id = (path: string): string => `package:${path}`;
const inventory = (extra: InventoryManifest[] = []): InventoryResult => ({
  version: 2,
  roots: ['/private/home/developer'],
  repositories: [repository({ id: 'repo-root', label: 'shop', path: '', nested: false })],
  listedEntries: 10,
  files: [],
  bytesRead: 0,
  skipped: {},
  truncated: null,
  durationMs: 0,
  diagnostics: [],
  manifests: [manifest(API, '@shop/api'), manifest(WORKER, '@shop/worker'), ...extra],
});
const analysis = (facts: Fact[], counts: AnalysisResult['counts'] = []): AnalysisResult => ({
  ...EMPTY_ANALYSIS,
  counts,
  facts: facts.map((fact) => ({
    analyzerId:
      fact.type === 'deployment' && fact.kind !== 'dockerfile'
        ? 'kubernetes-manifest'
        : 'dockerfile',
    analyzerVersion: '1.0.0',
    repositoryId: 'repo-root',
    fact,
  })),
});
const workload = (
  file: string,
  kind: 'Deployment' | 'StatefulSet' | 'CronJob',
  name: string,
  image: string,
  extra: Partial<Extract<Fact, { type: 'deployment' }>> = {},
): Fact => ({
  type: 'deployment',
  package: null,
  file,
  kind,
  name,
  image,
  namespace: null,
  resource: null,
  ports: [],
  replicas: null,
  schedule: null,
  labels: {},
  evidence: [{ path: file, lines: { start: 1, end: 20 }, ruleId: 'kubernetes-workload' }],
  ...extra,
});
const dockerfileFact = (pkg: string, file: string, image: string): Fact[] => [
  {
    type: 'deployment',
    package: pkg,
    file,
    kind: 'dockerfile',
    name: 'Dockerfile',
    namespace: null,
    image,
    resource: null,
    ports: [3000],
    replicas: null,
    schedule: null,
    labels: {},
    evidence: [{ path: file, lines: { start: 2, end: 2 }, ruleId: 'dockerfile' }],
  },
  {
    type: 'package-role',
    package: pkg,
    role: 'service',
    technology: '',
    confidence: 'observed',
    reason: `dockerfile:${image}`,
    evidence: [{ path: file, lines: { start: 2, end: 2 }, ruleId: 'dockerfile' }],
  },
];
const node = (graph: ReturnType<typeof buildArchitectureGraph>, nodeId: string) =>
  graph.nodes.find((item) => item.id === nodeId);

const compose = (service: string, pkg: string | null, image: string | null = null): Fact => ({
  type: 'compose-service',
  file: 'compose.yaml',
  service,
  package: pkg,
  image,
  evidence: [{ path: 'compose.yaml', lines: { start: 2, end: 3 }, ruleId: 'compose-service' }],
});
const composeResource = (service: string, technology: string, label: string): Fact => ({
  type: 'resource',
  kind: 'datastore',
  technology,
  label,
  confidence: 'observed',
  compose: { file: 'compose.yaml', service },
  evidence: [{ path: 'compose.yaml', lines: { start: 5, end: 6 }, ruleId: 'compose-image' }],
});
const pgClient: Fact = {
  type: 'relation',
  kind: 'depends-on',
  from: { package: API },
  to: { resource: { kind: 'datastore', technology: 'postgresql' } },
  confidence: 'inferred',
  reason: 'client-library:pg',
  evidence: [{ path: API, lines: null, ruleId: 'client-library' }],
};
const postgres = (name: string, file = 'k8s/db.yaml') =>
  workload(file, 'StatefulSet', name, 'postgres:16', {
    resource: { kind: 'datastore', technology: 'postgresql', label: 'PostgreSQL' },
  });

describe('deployments next to Compose (review of PR 3a)', () => {
  test('a Kubernetes datastore never makes the Compose one ambiguous', () => {
    const graph = buildArchitectureGraph(
      inventory(),
      analysis([composeResource('db', 'postgresql', 'PostgreSQL'), postgres('postgres'), pgClient]),
    );
    expect(graph.diagnostics).toEqual([]);
    expect(graph.edges.find((edge) => edge.source === id(API))?.target).toBe(
      'compose:compose.yaml#db',
    );
  });

  test('a Kubernetes datastore named like the Compose one is the same component', () => {
    const graph = buildArchitectureGraph(
      inventory(),
      analysis([composeResource('db', 'postgresql', 'PostgreSQL'), postgres('db')]),
    );
    expect(graph.nodes.some((item) => item.id.startsWith('k8s:'))).toBe(false);
    expect(node(graph, 'compose:compose.yaml#db')?.deployments?.map((d) => d.kind)).toEqual([
      'StatefulSet',
    ]);
  });

  test('copies of one workload in several files are one component', () => {
    const graph = buildArchitectureGraph(
      inventory(),
      analysis([
        postgres('postgres', 'k8s/base/db.yaml'),
        postgres('postgres', 'release/all.yaml'),
      ]),
    );
    const k8s = graph.nodes.filter((item) => item.id.startsWith('k8s:'));
    expect(k8s.map((item) => item.id)).toEqual(['k8s:default/StatefulSet/postgres']);
    expect(k8s[0]!.deployments?.map((d) => d.evidence.path)).toEqual([
      'k8s/base/db.yaml',
      'release/all.yaml',
    ]);
  });

  test('namespaces keep workloads apart', () => {
    const graph = buildArchitectureGraph(
      inventory(),
      analysis([
        workload('k8s/a.yaml', 'Deployment', 'api', 'ghcr.io/acme/api', { namespace: 'default' }),
        workload('k8s/a.yaml', 'Deployment', 'api', 'ghcr.io/acme/worker', { namespace: 'other' }),
      ]),
    );
    expect(node(graph, id(API))?.deployments).toHaveLength(1);
    expect(node(graph, id(WORKER))?.deployments).toHaveLength(1);
    expect(graph.diagnostics).toEqual([]);
  });

  test('a workload attaches by its name to a package directory or a Compose service', () => {
    const graph = buildArchitectureGraph(
      inventory([manifest('src/currencyservice/package.json', 'grpc-currency-service')]),
      analysis([
        compose('vote', null, 'python'),
        workload('k8s/c.yaml', 'Deployment', 'currencyservice', 'gcr.io/x/currencyservice:v1'),
        workload('k8s/v.yaml', 'Deployment', 'vote', 'dockersamples/examplevotingapp_vote'),
      ]),
    );
    expect(node(graph, id('src/currencyservice/package.json'))?.deployments?.[0]?.name).toBe(
      'currencyservice',
    );
    expect(node(graph, 'compose:compose.yaml#vote')?.deployments?.[0]?.name).toBe('vote');
    expect(graph.nodes.some((item) => item.id.startsWith('k8s:'))).toBe(false);
  });

  test('a Dockerfile does not make a frontend observed', () => {
    const facts: Fact[] = [
      ...dockerfileFact(API, 'apps/api/Dockerfile', 'node:22'),
      {
        type: 'package-role',
        package: API,
        role: 'frontend',
        technology: 'next',
        confidence: 'inferred',
        reason: 'framework-dependency:next',
        evidence: [{ path: API, lines: null, ruleId: 'framework-dependency' }],
      },
    ];
    expect(node(buildArchitectureGraph(inventory(), analysis(facts)), id(API))).toMatchObject({
      type: 'frontend',
      confidence: 'inferred',
    });
  });
});

describe('deployments', () => {
  test('a Dockerfile deployment is listed on its package and makes a library an observed service', () => {
    const graph = buildArchitectureGraph(
      inventory(),
      analysis(dockerfileFact(API, 'apps/api/Dockerfile', 'node:22-alpine')),
    );
    expect(node(graph, id(API))).toMatchObject({
      type: 'service',
      confidence: 'observed',
      technology: null,
      reasons: ['dockerfile:node:22-alpine'],
      deployments: [
        {
          kind: 'dockerfile',
          name: 'Dockerfile',
          image: 'node:22-alpine',
          ports: [3000],
          replicas: null,
          schedule: null,
          evidence: {
            path: 'apps/api/Dockerfile',
            kind: 'dockerfile',
            lines: { start: 2, end: 2 },
            analyzer: 'dockerfile',
          },
        },
      ],
    });
  });

  test("a framework's technology wins over a Dockerfile's empty one", () => {
    const facts: Fact[] = [
      ...dockerfileFact(API, 'apps/api/Dockerfile', 'node:22'),
      {
        type: 'package-role',
        package: API,
        role: 'service',
        technology: 'fastify',
        confidence: 'inferred',
        reason: 'framework-dependency:fastify',
        evidence: [{ path: API, lines: null, ruleId: 'framework-dependency' }],
      },
    ];
    expect(node(buildArchitectureGraph(inventory(), analysis(facts)), id(API))).toMatchObject({
      technology: 'fastify',
      confidence: 'observed',
    });
  });

  test('a catalog workload is an observed resource node that client libraries attach to', () => {
    const graph = buildArchitectureGraph(
      inventory([manifest('packages/db/package.json', '@shop/db', ['pg'])]),
      {
        ...analysis([
          workload('k8s/db.yaml', 'StatefulSet', 'postgres', 'postgres:16', {
            resource: { kind: 'datastore', technology: 'postgresql', label: 'PostgreSQL' },
          }),
        ]),
        facts: [
          ...analysis([
            workload('k8s/db.yaml', 'StatefulSet', 'postgres', 'postgres:16', {
              resource: { kind: 'datastore', technology: 'postgresql', label: 'PostgreSQL' },
            }),
          ]).facts,
          {
            analyzerId: 'node-roles',
            analyzerVersion: '1.1.0',
            repositoryId: 'repo-root',
            fact: {
              type: 'relation',
              kind: 'depends-on',
              from: { package: 'packages/db/package.json' },
              to: { resource: { kind: 'datastore', technology: 'postgresql' } },
              confidence: 'inferred',
              reason: 'client-library:pg',
              evidence: [
                { path: 'packages/db/package.json', lines: null, ruleId: 'client-library' },
              ],
            },
          },
        ],
      },
    );
    const k8s = 'k8s:default/StatefulSet/postgres';
    expect(node(graph, k8s)).toMatchObject({
      type: 'datastore',
      label: 'postgres',
      technology: 'PostgreSQL',
      confidence: 'observed',
      reasons: ['k8s-image:postgres:16'],
    });
    expect(node(graph, k8s)?.deployments?.[0]?.kind).toBe('StatefulSet');
    expect(graph.edges.find((edge) => edge.source === id('packages/db/package.json'))?.target).toBe(
      k8s,
    );
  });

  test('a workload named like one package attaches to it, by each name form', () => {
    for (const image of [
      'ghcr.io/acme/api:1.2',
      'registry.local:5000/shop-api@sha256:abc',
      'API',
    ]) {
      const graph = buildArchitectureGraph(
        inventory(),
        analysis([
          workload('k8s/api.yaml', 'Deployment', 'api', image, { replicas: 3, ports: [3000] }),
        ]),
      );
      expect(node(graph, id(API)), image).toMatchObject({
        type: 'service',
        confidence: 'inferred',
        reasons: [`k8s-image-match:${image}`, 'k8s-workload:Deployment/api'],
      });
      expect(node(graph, id(API))?.deployments?.map((d) => [d.kind, d.name, d.replicas])).toEqual([
        ['Deployment', 'api', 3],
      ]);
      expect(graph.nodes.some((item) => item.id.startsWith('k8s:'))).toBe(false);
    }
  });

  test('ambiguous image names link nothing', () => {
    const graph = buildArchitectureGraph(
      inventory([manifest('libs/api/package.json', '@other/api')]),
      analysis([workload('k8s/api.yaml', 'Deployment', 'api', 'ghcr.io/acme/api:1')]),
    );
    expect(graph.diagnostics).toContain(
      'Ambiguous Kubernetes workload: Deployment/api matches @other/api, @shop/api',
    );
    expect(node(graph, 'k8s:default/Deployment/api')).toMatchObject({
      type: 'service',
      confidence: 'observed',
      technology: 'acme/api',
    });
  });

  test('an unmatched workload is an observed service', () => {
    const graph = buildArchitectureGraph(
      inventory(),
      analysis([workload('k8s/proxy.yaml', 'Deployment', 'edge', 'envoyproxy/envoy:v1.31')]),
    );
    expect(node(graph, 'k8s:default/Deployment/edge')).toMatchObject({
      type: 'service',
      label: 'edge',
      technology: 'envoyproxy/envoy',
      reasons: ['k8s-workload:Deployment/edge'],
    });
  });

  test('a CronJob is a job contained by its package, or standalone', () => {
    const graph = buildArchitectureGraph(
      inventory(),
      analysis([
        workload('k8s/report.yaml', 'CronJob', 'nightly', 'ghcr.io/shop/worker:1', {
          schedule: '30 2 * * *',
        }),
        workload('k8s/backup.yaml', 'CronJob', 'backup', 'restic/restic:0.17', {
          schedule: '0 3 * * *',
        }),
      ]),
    );
    const owned = `job:${id(WORKER)}#k8s/report.yaml#30 2 * * *`;
    expect(node(graph, owned)).toMatchObject({
      type: 'job',
      label: '30 2 * * *',
      technology: 'Kubernetes CronJob',
    });
    expect(graph.edges.find((edge) => edge.target === owned)).toMatchObject({
      type: 'contains',
      source: id(WORKER),
      confidence: 'inferred',
    });
    const standalone = 'job:k8s:default/CronJob/backup#k8s/backup.yaml#0 3 * * *';
    expect(node(graph, standalone)?.type).toBe('job');
    expect(graph.edges.some((edge) => edge.target === standalone)).toBe(false);
    expect(node(graph, id(WORKER))?.deployments?.[0]?.schedule).toBe('30 2 * * *');
  });

  test('the ambiguous-selector count becomes one note', () => {
    const graph = buildArchitectureGraph(
      inventory(),
      analysis(
        [],
        [
          {
            repositoryId: 'repo-root',
            analyzerId: 'kubernetes-manifest',
            code: 'ambiguous-selector',
            package: null,
            count: 2,
          },
        ],
      ),
    );
    expect(graph.diagnostics).toEqual(['2 Kubernetes services select more than one workload']);
  });

  test('the revision is valid with k8s nodes in several roots', () => {
    const a = 'repo-1111111111111111';
    const b = 'repo-2222222222222222';
    const scan: InventoryResult = {
      ...inventory(),
      roots: ['/w/a', '/w/b'],
      repositories: [
        repository({ id: a, rootId: a, label: 'a', path: '', nested: false }),
        repository({ id: b, rootId: b, label: 'b', path: '', nested: false }),
      ],
      manifests: [{ ...manifest('package.json', '@shop/api'), repositoryId: a, rootId: a }],
    };
    const result: AnalysisResult = {
      ...EMPTY_ANALYSIS,
      counts: [
        {
          repositoryId: b,
          analyzerId: 'kubernetes-manifest',
          code: 'ambiguous-selector',
          package: null,
          count: 1,
        },
      ],
      facts: [
        workload('deploy/q.yaml', 'StatefulSet', 'mq', 'rabbitmq:3', {
          resource: { kind: 'queue', technology: 'rabbitmq', label: 'RabbitMQ' },
        }),
        workload('deploy/cron.yaml', 'CronJob', 'sweep', 'busybox:1', { schedule: '* * * * *' }),
        workload('deploy/api.yaml', 'Deployment', 'api', 'acme/api:1'),
      ].map((fact) => ({
        analyzerId: 'kubernetes-manifest',
        analyzerVersion: '1.0.0',
        repositoryId: b,
        fact,
      })),
    };
    const graph = buildArchitectureGraph(scan, result);
    // The api image is in root b, the package in root a: no cross-root link (Phase 6).
    expect(graph.nodes.filter((n) => n.id.startsWith('k8s:')).map((n) => n.id)).toEqual([
      `k8s:${b}/default/Deployment/api`,
      `k8s:${b}/default/StatefulSet/mq`,
    ]);
    const revision = buildGraphRevision(
      graph,
      scan,
      {
        revisionId: 'r',
        workspaceId: 'w',
        parentRevisionId: null,
        createdAt: '2026-11-30T00:00:00.000Z',
      },
      result,
    );
    const created = createRevision(revision);
    expect(created.ok ? [] : created.issues).toEqual([]);
    expect(
      revision.nodes
        .filter((n) => n.repositoryId === b)
        .map((n) => n.kind)
        .sort(),
    ).toEqual(['job', 'queue', 'service']);
    expect(revision.diagnostics.map((d) => `${d.severity} ${d.code}`)).toContain(
      'info k8s-ambiguous-selector',
    );
  });
});
