import { describe, expect, test } from 'vitest';
import { isCoverageGap, isFact, type Analyzer, type PackageFact } from '@archwise/application';
import { fuzzSeeds, mutate, seeded, type Random } from '@archwise/fuzz';
import { BUILTIN_ANALYZERS } from '../src/index.js';

/*
 * Fuzzing (Phase 10a, spec 2026-12-01 hardening §2): every built-in analyzer, on mutated real
 * inputs, returns a well-formed output in bounded time and never throws.
 */

// Each seed lives inside a package the analyzers know, so every analyzer does real work on it
// (the unmutated seed must produce facts: see the first test).
const PACKAGES: PackageFact[] = [
  {
    path: 'package.json',
    directory: '',
    name: 'shop',
    dependencies: [],
    devDependencies: ['typescript'],
    workspaces: ['api', 'web'],
  },
  {
    path: 'api/package.json',
    directory: 'api',
    name: '@shop/api',
    dependencies: ['express', 'pg', 'kafkajs', 'node-cron', '@prisma/client'],
    devDependencies: [],
    workspaces: null,
  },
  // Outside every workspace glob: node-workspace reports it.
  {
    path: 'examples/demo/package.json',
    directory: 'examples/demo',
    name: 'demo',
    dependencies: [],
    devDependencies: [],
    workspaces: null,
  },
  {
    path: 'web/package.json',
    directory: 'web',
    name: '@shop/web',
    dependencies: ['react', 'react-dom'],
    devDependencies: ['vite'],
    workspaces: null,
  },
];

const SEEDS: Record<string, { path: string; text: string }> = {
  'docker-compose': {
    path: 'docker-compose.yml',
    text: 'services:\n  api:\n    build: ./api\n    ports: ["3000:3000"]\n    depends_on: [db]\n  db:\n    image: postgres:16\nx-anchors: &a\n  image: redis:7\n',
  },
  dockerfile: {
    path: 'api/Dockerfile',
    text: 'FROM node:24-alpine AS build\nARG V=1\nEXPOSE 3000/tcp 9229\nFROM build\nCMD ["node"]\n',
  },
  'kubernetes-manifest': {
    path: 'deploy/api.yaml',
    text: 'apiVersion: apps/v1\nkind: Deployment\nmetadata: { name: api }\nspec:\n  replicas: 2\n  template:\n    spec:\n      containers:\n        - { name: api, image: ghcr.io/x/api:1, ports: [{ containerPort: 3000 }] }\n---\napiVersion: batch/v1\nkind: CronJob\nmetadata: { name: nightly }\nspec: { schedule: "0 3 * * *" }\n',
  },
  // node-roles reads package facts, not files: its fuzzing mutates those facts (below).
  'node-roles': { path: 'package.json', text: '{}' },
  'node-workspace': {
    path: 'pnpm-workspace.yaml',
    text: "packages:\n  - 'api'\n  - web\n  - '!examples/**'\n",
  },
  'prisma-schema': {
    path: 'api/prisma/schema.prisma',
    text: 'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\nmodel User { id Int @id }\n',
  },
  'ts-source': {
    path: 'api/src/server.ts',
    text: [
      "import express from 'express';",
      'const app = express();',
      "app.get('/orders/:id', (req, res) => res.json({}));",
      "await fetch(`${process.env.BILLING_URL}/charge`, { method: 'POST' });",
      "producer.send({ topic: 'orders.created', messages: [] });",
      "cron.schedule('*/5 * * * *', () => {});",
      'export default app;',
    ].join('\n'),
  },
};

function run(
  analyzer: Analyzer,
  file: { path: string; text: string },
  packages: readonly PackageFact[] = PACKAGES,
) {
  return analyzer.analyze({
    repository: { id: 'repo-root', label: 'fuzz' },
    files: [file],
    packages,
    deadline: Date.now() + 5_000,
    signal: new AbortController().signal,
    now: Date.now,
  });
}

/** Package facts with mutated names and dependencies, for node-roles. */
const mutatedPackages = (random: Random): PackageFact[] =>
  PACKAGES.map((pkg) => ({
    ...pkg,
    name: mutate(random, pkg.name),
    dependencies: pkg.dependencies.map((name) =>
      random.chance(0.5) ? mutate(random, name) : name,
    ),
  }));

describe.each(BUILTIN_ANALYZERS.map((analyzer) => [analyzer.descriptor.id, analyzer] as const))(
  'fuzzing %s',
  (id, analyzer) => {
    const seed = SEEDS[id];
    test('its unmutated seed produces facts, so the fuzzing reaches the parser', () => {
      expect(seed).toBeDefined();
      expect(run(analyzer, seed!).facts.length).toBeGreaterThan(0);
    });
    test('mutated inputs give well-formed output in bounded time', () => {
      for (const caseSeed of fuzzSeeds()) {
        const random = seeded(caseSeed);
        const text = mutate(random, seed!.text);
        const packages = id === 'node-roles' ? mutatedPackages(random) : PACKAGES;
        const started = performance.now();
        let output;
        try {
          output = run(analyzer, { path: seed!.path, text }, packages);
        } catch (error) {
          throw new Error(`${id} threw on fuzz seed ${caseSeed}: ${String(error)}`, {
            cause: error,
          });
        }
        const elapsed = performance.now() - started;
        expect(
          elapsed,
          `${id} took ${Math.round(elapsed)} ms on fuzz seed ${caseSeed}`,
        ).toBeLessThan(2_000);
        expect(['complete', 'partial'], `seed ${caseSeed}`).toContain(output.status);
        for (const fact of output.facts)
          expect(isFact(fact), `${id} fact on seed ${caseSeed}`).toBe(true);
        for (const gap of output.gaps)
          expect(isCoverageGap(gap), `${id} gap on seed ${caseSeed}`).toBe(true);
      }
    }, 120_000);
  },
);
