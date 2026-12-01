import { describe, expect, test } from 'vitest';
import { isCoverageGap, isFact, type Analyzer } from '@archwise/application';
import { fuzzSeeds, mutate, seeded } from '@archwise/fuzz';
import { BUILTIN_ANALYZERS } from '../src/index.js';

/*
 * Fuzzing (Phase 10a, spec 2026-12-01 hardening §2): every built-in analyzer, on mutated real
 * inputs, returns a well-formed output in bounded time and never throws.
 */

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
  'node-roles': {
    path: 'package.json',
    text: '{"name":"web","dependencies":{"react":"19","express":"5","pg":"8","kafkajs":"2"},"scripts":{"start":"node server.js"}}',
  },
  'node-workspace': {
    path: 'package.json',
    text: '{"name":"root","private":true,"workspaces":["packages/*","apps/**"],"dependencies":{"a":"workspace:*"}}',
  },
  'prisma-schema': {
    path: 'prisma/schema.prisma',
    text: 'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\nmodel User { id Int @id }\n',
  },
  'ts-source': {
    path: 'src/server.ts',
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

function run(analyzer: Analyzer, file: { path: string; text: string }) {
  return analyzer.analyze({
    repository: { id: 'repo-root', label: 'fuzz' },
    files: [file],
    packages: [],
    deadline: Date.now() + 5_000,
    signal: new AbortController().signal,
    now: Date.now,
  });
}

describe.each(BUILTIN_ANALYZERS.map((analyzer) => [analyzer.descriptor.id, analyzer] as const))(
  'fuzzing %s',
  (id, analyzer) => {
    const seed = SEEDS[id];
    test('has a seed input', () => expect(seed).toBeDefined());
    test('mutated inputs give well-formed output in bounded time', () => {
      for (const caseSeed of fuzzSeeds()) {
        const random = seeded(caseSeed);
        const text = mutate(random, seed!.text);
        const started = performance.now();
        let output;
        try {
          output = run(analyzer, { path: seed!.path, text });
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
