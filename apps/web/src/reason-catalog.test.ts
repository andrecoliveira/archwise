import { describe, expect, test } from 'vitest';
import { REASON_CODE_FAMILIES } from '@archwise/application';
import { discoveredNode } from './graph-fixtures.js';
import type { GraphEvidence } from './graph-types.js';
import { REASON_SENTENCE_FAMILIES, describeReason, evidenceKey } from './reason-catalog.js';

const text = (view: { readonly parts: readonly { readonly text: string }[] }): string =>
  view.parts.map((part) => part.text).join('');
const at = (path: string, kind: string, lines: GraphEvidence['lines'] = null): GraphEvidence => ({
  path,
  kind,
  lines,
  analyzer: 'test',
});

const api = discoveredNode('api', { type: 'service', label: '@shop/api', technology: 'fastify' });
const web = discoveredNode('web', { type: 'frontend', label: '@shop/web', technology: 'next' });
const postgres = discoveredNode('pg', {
  type: 'datastore',
  label: 'PostgreSQL',
  technology: 'PostgreSQL',
});

test('every reason family has a sentence', () => {
  expect([...REASON_SENTENCE_FAMILIES].sort()).toEqual([...REASON_CODE_FAMILIES].sort());
});

test('client-library names the library and the target technology', () => {
  const view = describeReason('client-library:pg', {
    subject: api,
    target: postgres,
    evidence: [at('apps/api/package.json', 'client-library')],
  });
  expect(text(view)).toBe('depends on pg, a PostgreSQL client library');
  expect(view.parts.find((part) => part.text === 'pg')?.strong).toBe(true);
  expect(view.file).toBe('apps/api/package.json');
  expect(view.code).toBe('client-library:pg');
  expect(view.known).toBe(true);
});

test('source-import reads as a sentence', () => {
  const view = describeReason('source-import:@shop/db', {
    subject: api,
    target: discoveredNode('db', { label: '@shop/db' }),
    evidence: [
      at('apps/api/package.json', 'package-dependency'),
      at('apps/api/src/app.ts', 'source-import', { start: 3, end: 3 }),
    ],
  });
  expect(text(view)).toBe('imports @shop/db');
  expect(view.parts.find((part) => part.text === '@shop/db')?.strong).toBe(true);
  expect(view.file).toBe('apps/api/src/app.ts · line 3');
});

test('compose-depends-on names the target and the line', () => {
  const view = describeReason('compose-depends-on', {
    subject: api,
    target: discoveredNode('cache', { label: 'cache' }),
    evidence: [at('compose.yaml', 'compose-depends-on', { start: 14, end: 14 })],
  });
  expect(text(view)).toBe('Compose starts it after cache');
  expect(view.file).toBe('compose.yaml · line 14');
});

describe('the other sentences', () => {
  test.each([
    ['framework-dependency:fastify', api, undefined, 'depends on fastify, a server framework'],
    [
      'framework-dependency:next,express',
      web,
      undefined,
      'depends on next and express; the frontend framework wins',
    ],
    ['compose-build:api', api, undefined, 'Compose builds it as service api'],
    ['compose-image', postgres, undefined, 'Compose runs the PostgreSQL image'],
    ['compose-service', api, undefined, 'Compose declares it as a service'],
    ['manifest-declared', api, undefined, 'its package.json declares it'],
    [
      'dependency-declared',
      api,
      discoveredNode('db', { label: '@shop/db' }),
      'package.json lists @shop/db as a dependency',
    ],
    ['prisma-datasource', api, postgres, 'Prisma datasource is PostgreSQL'],
    ['client-library', postgres, undefined, 'a package depends on its client library'],
  ] as const)('%s', (code, subject, target, sentence) => {
    expect(
      text(describeReason(code, { subject, ...(target ? { target } : {}), evidence: [] })),
    ).toBe(sentence);
  });
});

test('a reason with no matching evidence shows no file', () => {
  const view = describeReason('compose-image', {
    subject: postgres,
    evidence: [at('package.json', 'package-manifest')],
  });
  expect(view.file).toBeNull();
});

test('a multi-line range names its lines', () => {
  const view = describeReason('compose-image', {
    subject: postgres,
    evidence: [at('compose.yaml', 'compose-image', { start: 2, end: 4 })],
  });
  expect(view.file).toBe('compose.yaml · lines 2–4');
});

test('unknown codes render as the raw code', () => {
  expect(describeReason('via @shop/db', { subject: api, evidence: [] })).toEqual({
    code: 'via @shop/db',
    parts: [{ text: 'via @shop/db' }],
    file: null,
    known: false,
  });
  expect(text(describeReason('', { subject: api, evidence: [] }))).toBe('(no reason recorded)');
});

test('evidenceKey distinguishes path, kind, analyzer and lines', () => {
  const a = at('compose.yaml', 'compose-image', { start: 2, end: 4 });
  expect(evidenceKey(a)).toBe(evidenceKey({ ...a }));
  expect(evidenceKey(a)).not.toBe(evidenceKey({ ...a, lines: { start: 2, end: 5 } }));
  expect(evidenceKey(a)).not.toBe(evidenceKey({ ...a, analyzer: 'other' }));
  expect(evidenceKey({ ...a, excerptId: 'x' })).toBe(evidenceKey(a));
});

test('a framework reason without a parameter still reads as a sentence', () => {
  expect(text(describeReason('framework-dependency:', { subject: api, evidence: [] }))).toBe(
    'depends on a server framework',
  );
});

describe('connection reasons (source analysis PR 2b)', () => {
  const emails = discoveredNode('topic', { type: 'topic', label: 'emails', technology: 'BullMQ' });
  const orders = discoveredNode('topic2', { type: 'topic', label: 'orders', technology: 'Kafka' });
  const broker = discoveredNode('broker', { type: 'queue', label: 'BullMQ', technology: 'BullMQ' });
  const worker = discoveredNode('worker', { type: 'service', label: '@shop/worker' });
  const job = discoveredNode('job', { type: 'job', label: '0 * * * *', technology: 'node-cron' });
  const call = at('apps/web/src/api.ts', 'http-call', { start: 2, end: 2 });

  test('http reasons name the route, the host or the env name', () => {
    expect(
      text(
        describeReason('http-route:GET /orders', { subject: web, target: api, evidence: [call] }),
      ),
    ).toBe('calls GET /orders, a route of @shop/api');
    expect(
      text(describeReason('http-host:api', { subject: web, target: api, evidence: [call] })),
    ).toBe('calls host api, a Compose service');
    const env = describeReason('http-env:API_URL', { subject: web, target: api, evidence: [call] });
    expect(text(env)).toBe('calls the URL in API_URL');
    expect(env.file).toBe('apps/web/src/api.ts · line 2');
  });

  test('topic-publish wording follows the technology', () => {
    const publish = at('apps/api/src/server.ts', 'topic-publish', { start: 4, end: 4 });
    expect(
      text(
        describeReason('topic-publish:emails', {
          subject: api,
          target: emails,
          evidence: [publish],
        }),
      ),
    ).toBe('adds jobs to emails');
    expect(
      text(
        describeReason('topic-publish:orders', {
          subject: api,
          target: orders,
          evidence: [publish],
        }),
      ),
    ).toBe('sends to orders');
    expect(
      text(
        describeReason('topic-consume:emails', { subject: worker, target: emails, evidence: [] }),
      ),
    ).toBe('consumes emails');
  });

  test('topic-broker reads its file from either direction', () => {
    const consume = at('apps/worker/src/index.ts', 'topic-consume', { start: 5, end: 5 });
    const view = describeReason('topic-broker:bullmq', {
      subject: emails,
      target: broker,
      evidence: [consume],
    });
    expect(text(view)).toBe('a BullMQ queue');
    expect(view.file).toBe('apps/worker/src/index.ts · line 5');
  });

  test('job-schedule names the schedule', () => {
    expect(
      text(
        describeReason('job-schedule:0 * * * *', { subject: worker, target: job, evidence: [] }),
      ),
    ).toBe('runs on schedule 0 * * * *');
  });
});

describe('deployment reasons (PR 3a)', () => {
  test('Dockerfile and Kubernetes reasons read as sentences', () => {
    const file = at('k8s/api.yaml', 'kubernetes-workload', { start: 1, end: 24 });
    const say = (code: string) => text(describeReason(code, { subject: api, evidence: [file] }));
    expect(say('dockerfile:node:22')).toBe('a Dockerfile builds it from node:22');
    expect(say('k8s-workload:Deployment/api')).toBe('Kubernetes runs it as Deployment api');
    expect(say('k8s-image:postgres:16')).toBe('Kubernetes runs the postgres:16 image');
    expect(say('k8s-image-match:ghcr.io/acme/api:1')).toBe(
      'its Kubernetes image ghcr.io/acme/api:1 is named like this package',
    );
    expect(
      describeReason('k8s-workload:Deployment/api', { subject: api, evidence: [file] }).file,
    ).toBe('k8s/api.yaml · lines 1–24');
  });
});
