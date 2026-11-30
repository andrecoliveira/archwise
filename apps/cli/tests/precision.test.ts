import { describe, expect, test } from 'vitest';
import {
  analysisInputs,
  analyzerInputs,
  runAnalyzers,
  type ArchitectureGraph,
} from '@archwise/application';
import { BUILTIN_ANALYZERS } from '@archwise/analyzers';
import { filesystemInventory } from '@archwise/discovery';
import { createRevision } from '@archwise/domain';
import {
  MICROSERVICES_DEMO_FIXTURE,
  TURBOREPO_DOCKER_FIXTURE,
  VOTING_APP_FIXTURE,
  createFixture,
} from '@archwise/test-fixtures';
import { buildArchitectureGraph } from '../src/graph.js';
import { buildGraphRevision } from '../src/revision.js';

/*
 * The Phase 4 precision review (docs/precision-review.md): three open-source projects, each
 * graph reviewed item by item by hand and pinned here. A change to any node, edge or
 * deployment fails, so a precision regression never lands silently. Every `observed` item
 * below was checked against the project's files; the gate is zero false observed items.
 */

async function graphOf(
  files: Readonly<Record<string, string>>,
): Promise<{ graph: ArchitectureGraph; valid: boolean }> {
  const fixture = await createFixture(files);
  try {
    const inventory = await filesystemInventory.inspect({
      roots: [{ path: fixture.root }],
      knownHomes: [],
      inputs: analyzerInputs(BUILTIN_ANALYZERS),
    });
    const analysis = runAnalyzers({
      analyzers: BUILTIN_ANALYZERS,
      repositories: analysisInputs(inventory),
    });
    const graph = buildArchitectureGraph(inventory, analysis);
    const revision = buildGraphRevision(
      graph,
      inventory,
      {
        revisionId: 'r',
        workspaceId: 'w',
        parentRevisionId: null,
        createdAt: '2026-11-30T00:00:00.000Z',
      },
      analysis,
    );
    return { graph, valid: createRevision(revision).ok };
  } finally {
    await fixture.dispose();
  }
}

const nodes = (graph: ArchitectureGraph): string[] =>
  graph.nodes.map(
    (node) =>
      `${node.type} ${node.confidence} ${node.id} [${(node.deployments ?? []).length} deployments]`,
  );
/** Node reasons by id, so inferred attachments (`k8s-image-match`, `k8s-workload`) are pinned. */
const reasons = (graph: ArchitectureGraph): Record<string, string> =>
  Object.fromEntries(graph.nodes.map((node) => [node.id, node.reasons.join(', ')]));
const edges = (graph: ArchitectureGraph): string[] =>
  graph.edges.map((edge) => `${edge.type} ${edge.confidence} ${edge.source} -> ${edge.target}`);

describe('precision review', () => {
  test('dockersamples/example-voting-app', async () => {
    const { graph, valid } = await graphOf(VOTING_APP_FIXTURE);
    expect(valid).toBe(true);
    expect(nodes(graph)).toEqual([
      'datastore observed compose:docker-compose.yml#db [1 deployments]',
      'datastore observed compose:docker-compose.yml#redis [1 deployments]',
      'service observed compose:docker-compose.yml#seed [0 deployments]',
      'service observed compose:docker-compose.yml#vote [1 deployments]',
      'service observed compose:docker-compose.yml#worker [1 deployments]',
      'service observed package:result/package.json [2 deployments]',
    ]);
    expect(edges(graph)).toEqual([
      'depends-on observed compose:docker-compose.yml#seed -> compose:docker-compose.yml#vote',
      'depends-on observed compose:docker-compose.yml#vote -> compose:docker-compose.yml#redis',
      'depends-on observed compose:docker-compose.yml#worker -> compose:docker-compose.yml#db',
      'depends-on observed compose:docker-compose.yml#worker -> compose:docker-compose.yml#redis',
      'depends-on observed package:result/package.json -> compose:docker-compose.yml#db',
    ]);
    // The inferred attachments the review counts: Deployments matched by name and technology.
    expect(reasons(graph)).toMatchObject({
      'compose:docker-compose.yml#db': 'compose-image, k8s-image:postgres:15-alpine',
      'compose:docker-compose.yml#redis': 'compose-image, k8s-image:redis:alpine',
      'compose:docker-compose.yml#vote': 'compose-service, k8s-workload:Deployment/vote',
      'compose:docker-compose.yml#worker': 'compose-service, k8s-workload:Deployment/worker',
      'package:result/package.json':
        'compose-build:result, dockerfile:node:18-slim, framework-dependency:express, k8s-workload:Deployment/result',
    });
    expect(graph.nodes.find((n) => n.id === 'package:result/package.json')?.routes).toEqual([
      expect.objectContaining({ method: 'GET', path: '/' }),
    ]);
    expect(graph.diagnostics.filter((d) => d.startsWith('Ambiguous'))).toEqual([]);
  });

  test('GoogleCloudPlatform/microservices-demo', async () => {
    const { graph, valid } = await graphOf(MICROSERVICES_DEMO_FIXTURE);
    expect(valid).toBe(true);
    const workload = (name: string) =>
      `service observed k8s:default/Deployment/${name} [3 deployments]`;
    expect(nodes(graph)).toEqual([
      workload('adservice'),
      workload('cartservice'),
      workload('checkoutservice'),
      workload('emailservice'),
      workload('frontend'),
      workload('loadgenerator'),
      workload('productcatalogservice'),
      workload('recommendationservice'),
      'datastore observed k8s:default/Deployment/redis-cart [3 deployments]',
      workload('shippingservice'),
      'service observed package:src/currencyservice/package.json [4 deployments]',
      'service observed package:src/paymentservice/package.json [4 deployments]',
    ]);
    const digest =
      'dockerfile:alpine:3.24.1@sha256:28bd5fe8b56d1bd048e5babf5b10710ebe0bae67db86916198a6eec434943f8b';
    expect(reasons(graph)).toMatchObject({
      'package:src/currencyservice/package.json': `${digest}, k8s-image-match:currencyservice, k8s-workload:Deployment/currencyservice`,
      'package:src/paymentservice/package.json': `${digest}, k8s-image-match:paymentservice, k8s-workload:Deployment/paymentservice`,
    });
    // gRPC calls between services are not analyzed (Phase 4 reads HTTP clients only): out of scope.
    expect(edges(graph)).toEqual([]);
    expect(graph.diagnostics).toEqual([]);
  });

  test('vercel/turborepo examples/with-docker', async () => {
    const { graph, valid } = await graphOf(TURBOREPO_DOCKER_FIXTURE);
    expect(valid).toBe(true);
    expect(nodes(graph)).toEqual([
      'service observed package:apps/api/package.json [1 deployments]',
      'frontend observed package:apps/web/package.json [1 deployments]',
      'module observed package:package.json [0 deployments]',
      'module observed package:packages/eslint-config/package.json [0 deployments]',
      'module observed package:packages/jest-presets/package.json [0 deployments]',
      'module observed package:packages/logger/package.json [0 deployments]',
      'module observed package:packages/typescript-config/package.json [0 deployments]',
      'module observed package:packages/ui/package.json [0 deployments]',
    ]);
    expect(reasons(graph)).toMatchObject({
      'package:apps/api/package.json':
        'compose-build:api, dockerfile:node:${NODE_VERSION}-alpine, framework-dependency:express',
      'package:apps/web/package.json':
        'compose-build:web, dockerfile:node:${NODE_VERSION}-alpine, framework-dependency:next',
      'package:package.json': 'manifest-declared',
    });
    const declared = (source: string, target: string) =>
      `depends-on observed package:${source}/package.json -> package:packages/${target}/package.json`;
    expect(edges(graph)).toEqual([
      declared('apps/api', 'eslint-config'),
      declared('apps/api', 'jest-presets'),
      declared('apps/api', 'logger'),
      declared('apps/api', 'typescript-config'),
      declared('apps/web', 'eslint-config'),
      declared('apps/web', 'typescript-config'),
      declared('apps/web', 'ui'),
      declared('packages/logger', 'eslint-config'),
      declared('packages/logger', 'jest-presets'),
      declared('packages/logger', 'typescript-config'),
      declared('packages/ui', 'eslint-config'),
      declared('packages/ui', 'typescript-config'),
    ]);
    // Routes declared in a chain after app.disable(...).use(...) (found by this review).
    expect(
      graph.nodes
        .find((n) => n.id === 'package:apps/api/package.json')
        ?.routes?.map((r) => `${r.method} ${r.path}`),
    ).toEqual(['GET /message/:param', 'GET /status']);
    // A miss by design (spec 2026-11-24 §5.2): the web app's URL comes from a constant
    // (`const API_HOST = process.env.NEXT_PUBLIC_API_HOST || '…'`), which is not followed.
    expect(graph.diagnostics).toContain(
      'web: 1 computed target in imports, routes, calls, topics or schedules',
    );
  });
});
