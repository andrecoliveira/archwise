import { expect, test } from 'vitest';
import { isFact, type AnalyzerOutput, type Fact, type PackageFact } from '@archwise/application';
import { normalizeRoutePath, ownerOf, tsSource } from '../src/index.js';

const pkg = (
  name: string,
  directory: string,
  dependencies: string[] = [],
  devDependencies: string[] = [],
): PackageFact => ({
  path: directory === '' ? 'package.json' : `${directory}/package.json`,
  directory,
  name,
  dependencies,
  devDependencies,
  workspaces: null,
});

const API = pkg('@shop/api', 'apps/api', ['express', '@shop/db']);
const DB = pkg('@shop/db', 'packages/db');
const PACKAGES = [API, DB];

const run = (
  files: Record<string, string>,
  packages: readonly PackageFact[] = PACKAGES,
): AnalyzerOutput =>
  tsSource.analyze({
    repository: { id: 'repo-root', label: 'shop' },
    files: Object.entries(files)
      .map(([path, text]) => ({ path, text }))
      .sort((a, b) => (a.path < b.path ? -1 : 1)),
    packages,
    deadline: Number.MAX_SAFE_INTEGER,
    signal: new AbortController().signal,
    now: () => 0,
  });

const ofType = <T extends Fact['type']>(output: AnalyzerOutput, type: T) =>
  output.facts.filter((fact): fact is Extract<Fact, { type: T }> => fact.type === type);

const routes = (output: AnalyzerOutput) =>
  ofType(output, 'route').map((f) => `${f.method} ${f.path} ${f.framework}`);

const dynamic = (output: AnalyzerOutput, pkgPath = API.path) =>
  output.counts?.find((c) => c.code === 'dynamic-target' && c.package === pkgPath)?.count ?? 0;

test('descriptor declares the source inputs and exclusions', () => {
  expect(tsSource.descriptor).toEqual({
    id: 'ts-source',
    version: '1.2.0',
    inputs: {
      fileNames: [],
      extensions: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
      source: true,
      exclude: {
        names: ['*.d.ts', '*.d.mts', '*.d.cts', '*.min.js', '*.test.*', '*.spec.*', '*.e2e-spec.*'],
        directories: ['__tests__', '__mocks__', 'e2e', 'test', 'tests'],
      },
    },
    budget: { timeMs: 30000, maxFiles: 5000 },
  });
});

test('script kinds follow the extension and syntax errors are gaps', () => {
  const output = run({
    'apps/api/src/a.js': 'export const A = () => <div className="x">{1}</div>;\n',
    'apps/api/src/b.jsx': 'export default function B() { return <span />; }\n',
    'apps/api/src/c.mjs': 'const r = await fetch("/c");\nexport { r };\n',
    'apps/api/src/d.cjs': 'const db = require("@shop/db");\nmodule.exports = db;\n',
    'apps/api/src/e.ts': 'import "@shop/db";\nconst = ;\n',
    'apps/api/src/f.mts': 'export const f: number = 1;\n',
    'apps/api/src/g.cts': 'export = 1;\n',
    'apps/api/src/h.tsx': 'export const H = () => <b>{process.env.H}</b>;\n',
  });
  expect(output.gaps).toEqual([{ path: 'apps/api/src/e.ts', reason: 'invalid-syntax' }]);
  expect(output.facts.some((f) => f.evidence[0]!.path === 'apps/api/src/e.ts')).toBe(false);
  expect(output.facts.map((f) => [f.type, f.evidence[0]!.path])).toEqual([
    ['http-call', 'apps/api/src/c.mjs'],
    ['relation', 'apps/api/src/d.cjs'],
    ['env-reference', 'apps/api/src/h.tsx'],
  ]);
  expect(output.status).toBe('complete');
});

test('a file too deeply nested to parse is a gap, not a failure', () => {
  const deep = `export const x = ${'['.repeat(20000)}${']'.repeat(20000)};\n`;
  const output = run({ 'apps/api/src/deep.ts': deep, 'apps/api/src/ok.ts': 'process.env.OK;\n' });
  expect(output.gaps).toEqual([{ path: 'apps/api/src/deep.ts', reason: 'unsupported' }]);
  expect(ofType(output, 'env-reference').map((f) => f.name)).toEqual(['OK']);
});

test('imports resolve workspace packages only', () => {
  const output = run({
    'apps/api/src/x.ts': [
      "import { a } from '@shop/db';",
      "export * from '@shop/db/client';",
      "const lazy = await import('@shop/db');",
      "const req = require('@shop/db');",
      "import x from 'react';",
      "import y from './local';",
      "import z from '@shop/api';",
      "import type { T } from '@shop/db';",
      'const name = "m";',
      'const d = await import(name);',
      "import w from '@shop/dbx';",
    ].join('\n'),
  });
  const relations = ofType(output, 'relation');
  expect(relations.map((f) => [f.reason, f.evidence[0]!.lines?.start])).toEqual([
    ['source-import:@shop/db', 1],
    ['source-import:@shop/db/client', 2],
    ['source-import:@shop/db', 3],
    ['source-import:@shop/db', 4],
  ]);
  expect(relations[0]).toEqual({
    type: 'relation',
    kind: 'depends-on',
    from: { package: 'apps/api/package.json' },
    to: { package: 'packages/db/package.json' },
    confidence: 'observed',
    reason: 'source-import:@shop/db',
    evidence: [{ path: 'apps/api/src/x.ts', lines: { start: 1, end: 1 }, ruleId: 'source-import' }],
  });
  expect(relations[1]!.to).toEqual({ package: 'packages/db/package.json' });
  expect(dynamic(output)).toBe(1);
});

test('routes from Express, Fastify, Koa, NestJS and Next.js', () => {
  const express = run({
    'apps/api/src/r.ts': [
      'app.get("/orders/:id", h);',
      'router.route("/orders").post(h).get(h);',
      'server.delete("/orders/:id/", h);',
      'app.all("/health", (req, res) => res.end());',
      'app.get(path, h);',
      'app.use("/api", router);',
      'cache.get("/key");',
      'app.get("/orders", { schema }, async () => []);',
    ].join('\n'),
  });
  expect(routes(express)).toEqual([
    'GET /orders/:param express',
    'POST /orders express',
    'GET /orders express',
    'DELETE /orders/:param express',
    'ANY /health express',
    'GET /orders express',
  ]);
  expect(dynamic(express)).toBe(1);
  expect(ofType(express, 'route')[0]!.evidence).toEqual([
    { path: 'apps/api/src/r.ts', lines: { start: 1, end: 1 }, ruleId: 'route' },
  ]);

  const fastifyPkg = pkg('@shop/api', 'apps/api', ['fastify']);
  const fastify = run(
    {
      'apps/api/src/f.ts': [
        "fastify.route({ method: 'PUT', url: '/orders/{id}', handler });",
        "fastify.route({ method: ['GET', 'HEAD'], url: '/items', handler });",
        "fastify.route({ method: verb, url: '/x', handler });",
      ].join('\n'),
    },
    [fastifyPkg],
  );
  expect(routes(fastify)).toEqual([
    'PUT /orders/:param fastify',
    'GET /items fastify',
    'HEAD /items fastify',
  ]);
  expect(dynamic(fastify)).toBe(1);

  const koa = run({ 'apps/api/src/k.ts': 'router.patch("/orders/:id", h);\n' }, [
    pkg('@shop/api', 'apps/api', ['koa', '@koa/router']),
  ]);
  expect(routes(koa)).toEqual(['PATCH /orders/:param koa']);

  const nest = run(
    {
      'apps/api/src/orders.controller.ts': [
        "@Controller('orders')",
        'export class OrdersController {',
        "  @Get(':id')",
        '  one() {}',
        '  @Post()',
        '  create() {}',
        '  @Delete(id)',
        '  remove() {}',
        '}',
        '@Controller()',
        'export class RootController {',
        "  @Get('health')",
        '  health() {}',
        '}',
      ].join('\n'),
    },
    [pkg('@shop/api', 'apps/api', ['@nestjs/core', '@nestjs/common'])],
  );
  expect(routes(nest)).toEqual([
    'GET /orders/:param nestjs',
    'POST /orders nestjs',
    'GET /health nestjs',
  ]);
  expect(ofType(nest, 'route')[0]!.evidence[0]!.lines).toEqual({ start: 3, end: 3 });
  expect(dynamic(nest)).toBe(1);

  const WEB = pkg('@shop/web', 'apps/web', ['next', 'react']);
  const next = run(
    {
      'apps/web/app/api/orders/[id]/route.ts': [
        'export async function GET() {}',
        'export const POST = async () => {};',
        'export function helper() {}',
      ].join('\n'),
      'apps/web/src/app/(shop)/cart/route.js': 'export { handler as DELETE };\n',
      'apps/web/pages/api/health.ts': 'export default function handler() {}\n',
      'apps/web/pages/api/index.ts': 'export default (req, res) => res.end();\n',
      'apps/web/pages/about.tsx': 'export default function About() { return null; }\n',
      'apps/web/app/page.tsx': 'export async function GET() {}\n',
    },
    [WEB],
  );
  expect(routes(next)).toEqual([
    'GET /api/orders/:param next',
    'POST /api/orders/:param next',
    'ANY /api/health next',
    'ANY /api next',
    'DELETE /cart next',
  ]);

  // No framework dependency: method calls are not routes.
  const plain = run({ 'packages/db/src/m.ts': 'map.get("/orders", h);\n' }, [
    pkg('@shop/db', 'packages/db'),
  ]);
  expect(routes(plain)).toEqual([]);
});

test('HTTP calls with literal targets', () => {
  const WEB = pkg('@shop/web', 'apps/web', ['next']);
  const output = run(
    {
      'apps/web/src/api.ts': [
        "fetch('/orders');",
        "axios.post('http://api:3000/orders/' + id);",
        'axios.post(`http://api:3000/orders/${id}`);',
        'fetch(`${process.env.NEXT_PUBLIC_API_URL}/orders`);',
        "ky.get('https://hooks.example.com/x');",
        "axios({ url: '/a', method: 'delete' });",
        "fetch('/b', { method: 'put' });",
        'fetch(`${base}/c`);',
        'fetch(`https://${host}/d?x=1`);',
        "ky('/e');",
        'fetch(`${import.meta.env.VITE_API_URL}`);',
        "axios.get('/f', { headers });",
      ].join('\n'),
    },
    [WEB],
  );
  const calls = ofType(output, 'http-call').map((f) => [
    f.evidence[0]!.lines?.start,
    f.method,
    f.target,
    f.text,
  ]);
  expect(calls).toEqual([
    [1, null, { kind: 'relative', host: null, env: null, path: '/orders' }, '/orders'],
    [
      3,
      'POST',
      { kind: 'absolute', host: 'api', env: null, path: '/orders/:param' },
      'http://api:3000/orders/${…}',
    ],
    [
      4,
      null,
      { kind: 'env', host: null, env: 'NEXT_PUBLIC_API_URL', path: '/orders' },
      '${NEXT_PUBLIC_API_URL}/orders',
    ],
    [
      5,
      'GET',
      { kind: 'absolute', host: 'hooks.example.com', env: null, path: '/x' },
      'https://hooks.example.com/x',
    ],
    [6, 'DELETE', { kind: 'relative', host: null, env: null, path: '/a' }, '/a'],
    [7, 'PUT', { kind: 'relative', host: null, env: null, path: '/b' }, '/b'],
    [9, null, { kind: 'absolute', host: null, env: null, path: '/d' }, 'https://${…}/d?x=1'],
    [10, null, { kind: 'relative', host: null, env: null, path: '/e' }, '/e'],
    [11, null, { kind: 'env', host: null, env: 'VITE_API_URL', path: '/' }, '${VITE_API_URL}'],
    [12, 'GET', { kind: 'relative', host: null, env: null, path: '/f' }, '/f'],
  ]);
  expect(dynamic(output, WEB.path)).toBe(2);
  // An HTTP client call in a server package is a call, never a route.
  const server = run({ 'apps/api/src/c.ts': "axios.post('/orders', body);\n" });
  expect(routes(server)).toEqual([]);
  expect(ofType(server, 'http-call')).toHaveLength(1);
});

test('credentials in a literal URL stay out of the host', () => {
  const output = run({
    'apps/api/src/h.ts': "fetch('https://user:tok@hooks.example.com:8443/x');\n",
  });
  expect(ofType(output, 'http-call')[0]!.target).toEqual({
    kind: 'absolute',
    host: 'hooks.example.com',
    env: null,
    path: '/x',
  });
});

test('environment names only', () => {
  const output = run({
    'apps/api/src/env.ts': [
      'const url = process.env.DATABASE_URL;',
      "const key = process.env['API_KEY'];",
      'const x = import.meta.env.VITE_X;',
      'const { PORT, HOST: host, ...rest } = process.env;',
      'const again = process.env.DATABASE_URL;',
      'const dyn = process.env[name];',
    ].join('\n'),
  });
  expect(ofType(output, 'env-reference').map((f) => [f.name, f.evidence[0]!.lines?.start])).toEqual(
    [
      ['DATABASE_URL', 1],
      ['API_KEY', 2],
      ['VITE_X', 3],
      ['PORT', 4],
      ['HOST', 4],
      ['DATABASE_URL', 5],
    ],
  );
});

test('files outside any package are counted', () => {
  const output = run({ 'scripts/tool.ts': 'process.env.X;\n', 'apps/api/src/a.ts': '' });
  expect(output.counts).toEqual([{ code: 'skipped-outside-package', package: null, count: 1 }]);
  expect(output.facts).toEqual([]);
});

test('a file belongs to its nearest package', () => {
  const ROOT = pkg('shop', '');
  const NESTED = pkg('@shop/api-admin', 'apps/api/admin');
  expect(ownerOf('apps/api/admin/src/a.ts', [ROOT, API, NESTED])).toBe(NESTED);
  expect(ownerOf('apps/api/src/a.ts', [ROOT, API, NESTED])).toBe(API);
  expect(ownerOf('apps/apix/a.ts', [ROOT, API])).toBe(ROOT);
  expect(ownerOf('apps/apix/a.ts', [API])).toBeNull();
});

test('route paths normalize parameters and trailing slashes', () => {
  expect(normalizeRoutePath('/orders/:id/')).toBe('/orders/:param');
  expect(normalizeRoutePath('orders/[id]/items/{itemId}')).toBe('/orders/:param/items/:param');
  expect(normalizeRoutePath('/a/${…}/b')).toBe('/a/:param/b');
  expect(normalizeRoutePath('/files/[...slug]')).toBe('/files/:param');
  expect(normalizeRoutePath('//a//b')).toBe('/a/b');
  expect(normalizeRoutePath('/')).toBe('/');
  expect(normalizeRoutePath('')).toBe('/');
});

test('a stop request returns partial results', () => {
  let calls = 0;
  const output = tsSource.analyze({
    repository: { id: 'repo-root', label: 'shop' },
    files: [
      { path: 'apps/api/a.ts', text: 'process.env.A;' },
      { path: 'apps/api/b.ts', text: 'process.env.B;' },
    ],
    packages: PACKAGES,
    deadline: 1,
    signal: new AbortController().signal,
    now: () => (calls++ === 0 ? 0 : 2),
  });
  expect(output.status).toBe('partial');
  expect(ofType(output, 'env-reference').map((f) => f.name)).toEqual(['A']);
});

test('every emitted fact passes isFact', () => {
  const output = run({
    'apps/api/src/all.ts': [
      "import { a } from '@shop/db';",
      'app.get("/orders/:id", h);',
      'fetch(`${process.env.API_URL}/x`);',
      "axios.post('http://api/orders');",
      'const { PORT } = process.env;',
    ].join('\n'),
  });
  expect(output.facts.length).toBeGreaterThanOrEqual(5);
  for (const fact of output.facts) expect(isFact(fact)).toBe(true);
});

test('a huge single-line file is read in bounded time', () => {
  const line = 'process.env.A;fetch("/x");'.repeat(40000);
  const started = performance.now();
  const output = run({ 'apps/api/src/min.js': line });
  // About 1 s locally; a quadratic scan would take minutes. Shared CI runners can be 5× slower.
  expect(performance.now() - started).toBeLessThan(15_000);
  expect(ofType(output, 'env-reference')).toHaveLength(40000);
  expect(ofType(output, 'http-call')[0]!.evidence[0]!.lines).toEqual({ start: 1, end: 1 });
}, 30_000);

test('only app and router receivers declare routes', () => {
  const output = run({
    'apps/api/src/r.ts': [
      "m.get('/cache', fallback);",
      "params.delete('/x', y);",
      "store.put('/k', value);",
      'const api = express.Router();',
      "api.get('/a', h);",
      'const web = express();',
      "web.post('/b', h);",
      "ordersRouter.patch('/c', h);",
      "this.app.get('/d', h);",
      "instance.get('/e', h);",
      "cache.route('/f').get(h);",
      'const later = new Router();',
      "later.get('/g', h);",
    ].join('\n'),
  });
  expect(routes(output)).toEqual([
    'GET /a express',
    'POST /b express',
    'PATCH /c express',
    'GET /d express',
    'GET /e express',
    'GET /g express',
  ]);
  expect(dynamic(output)).toBe(0);
});

const QUEUES = pkg('@shop/queues', 'apps/q', ['bullmq', 'kafkajs', 'amqplib', 'node-cron']);
const NEST = pkg('@shop/nest', 'apps/nest', ['@nestjs/core', '@nestjs/schedule']);
const topics = (output: AnalyzerOutput) =>
  ofType(output, 'topic').map(
    (f) => `${f.technology} ${f.direction} ${f.name} ${f.confidence} ${f.evidence[0]!.ruleId}`,
  );
const jobs = (output: AnalyzerOutput) =>
  ofType(output, 'job').map(
    (f) => `${f.technology} ${f.schedule} ${f.queue ?? '-'} ${f.evidence[0]!.ruleId}`,
  );

test('detects BullMQ queues and workers', () => {
  const output = run(
    {
      'apps/q/src/a.ts': [
        "import { Queue, Worker } from 'bullmq';",
        "const emails = new Queue('emails');",
        "new Worker('emails', async () => {});",
        '',
      ].join('\n'),
    },
    [QUEUES],
  );
  expect(topics(output)).toEqual([
    'bullmq publishes emails inferred topic-publish',
    'bullmq consumes emails observed topic-consume',
  ]);
});

test('detects Kafka producers and consumers', () => {
  const output = run(
    {
      'apps/q/src/k.ts': [
        "await producer.send({ topic: 'orders', messages: [] });",
        "await consumer.subscribe({ topic: 'orders' });",
        "await consumer.subscribe({ topics: ['a', 'b'] });",
        '',
      ].join('\n'),
    },
    [QUEUES],
  );
  expect(topics(output)).toEqual([
    'kafka publishes orders observed topic-publish',
    'kafka consumes orders observed topic-consume',
    'kafka consumes a observed topic-consume',
    'kafka consumes b observed topic-consume',
  ]);
});

test('detects amqplib queues', () => {
  const output = run(
    {
      'apps/q/src/r.ts': [
        "channel.sendToQueue('tasks', Buffer.from('x'));",
        "channel.publish('events', 'user.created', Buffer.from('x'));",
        "channel.consume('tasks', () => {});",
        '',
      ].join('\n'),
    },
    [QUEUES],
  );
  expect(topics(output)).toEqual([
    'rabbitmq publishes tasks observed topic-publish',
    'rabbitmq publishes user.created observed topic-publish',
    'rabbitmq consumes tasks observed topic-consume',
  ]);
});

test('topic detection needs the library dependency', () => {
  const output = run({
    'apps/api/src/a.ts': [
      "new Queue('x');",
      "producer.send({ topic: 't' });",
      "channel.consume('c', () => {});",
      "cron.schedule('* * * * *', () => {});",
      '',
    ].join('\n'),
  });
  expect(topics(output)).toEqual([]);
  expect(jobs(output)).toEqual([]);
});

test('computed topic names and schedules are counted', () => {
  const output = run(
    {
      'apps/q/src/a.ts': [
        "import { Queue } from 'bullmq';",
        'new Queue(name);',
        'producer.send({ topic: prefix + "x" });',
        'cron.schedule(expression, () => {});',
        '',
      ].join('\n'),
    },
    [QUEUES],
  );
  expect(topics(output)).toEqual([]);
  expect(jobs(output)).toEqual([]);
  expect(dynamic(output, QUEUES.path)).toBe(3);
});

test('detects cron, Nest and BullMQ repeat jobs', () => {
  const cron = run(
    {
      'apps/q/src/jobs.ts': [
        "import cron from 'node-cron';",
        "import { Queue } from 'bullmq';",
        "cron.schedule('0 * * * *', () => {});",
        "const q = new Queue('emails');",
        "await q.add('digest', {}, { repeat: { pattern: '0 8 * * *' } });",
        "await unknown.add('x', {}, { repeat: { pattern: '0 9 * * *' } });",
        '',
      ].join('\n'),
    },
    [QUEUES],
  );
  expect(jobs(cron)).toEqual([
    'node-cron 0 * * * * - job-schedule',
    'bullmq 0 8 * * * emails job-schedule',
    'bullmq 0 9 * * * - job-schedule',
  ]);
  const nest = run(
    {
      'apps/nest/src/tasks.ts': [
        'export class Tasks {',
        "  @Cron('*/5 * * * *')",
        '  sweep() {}',
        '}',
        '',
      ].join('\n'),
    },
    [NEST],
  );
  expect(jobs(nest)).toEqual(['nestjs */5 * * * * - job-schedule']);
  expect(ofType(nest, 'job')[0]!.evidence[0]!.lines).toEqual({ start: 2, end: 2 });
});

test('a renamed node-cron import still schedules', () => {
  const output = run(
    {
      'apps/q/src/a.ts': [
        "import * as scheduler from 'node-cron';",
        "scheduler.schedule('0 0 * * *', () => {});",
        "other.schedule('1 1 * * *', () => {});",
        '',
      ].join('\n'),
    },
    [QUEUES],
  );
  expect(jobs(output)).toEqual(['node-cron 0 0 * * * - job-schedule']);
});

test('inline type-only imports draw no edge', () => {
  const output = run({
    'apps/api/src/a.ts': "import { type A, type B } from '@shop/db';\n",
    'apps/api/src/b.ts': "import { type A, b } from '@shop/db';\n",
  });
  expect(ofType(output, 'relation').map((f) => f.evidence[0]!.path)).toEqual(['apps/api/src/b.ts']);
});

test('empty topic names and schedules are counted, and a fanout publishes to its exchange', () => {
  const output = run(
    {
      'apps/q/src/a.ts': [
        "import { Queue } from 'bullmq';",
        "import cron from 'node-cron';",
        "new Queue('');",
        "channel.publish('logs', '', Buffer.from('x'));",
        "channel.sendToQueue(' ', Buffer.from('x'));",
        "cron.schedule('', () => {});",
        '',
      ].join('\n'),
    },
    [QUEUES],
  );
  expect(topics(output)).toEqual(['rabbitmq publishes logs observed topic-publish']);
  expect(jobs(output)).toEqual([]);
  expect(dynamic(output, QUEUES.path)).toBe(3);
});

test('Kafka and amqplib calls count only on their clients', () => {
  const output = run(
    {
      'apps/q/src/a.ts': [
        'const kafkaOut = kafka.producer();',
        'const mq = await connection.createChannel();',
        "res.send({ topic: 'hello' });",
        "emitter.publish('a', 'b', c);",
        "queue.consume('x', () => {});",
        "await kafkaOut.send({ topic: 'orders' });",
        "await this.producer.send({ topic: 'audit' });",
        "mq.consume('tasks', () => {});",
        '',
      ].join('\n'),
    },
    [QUEUES],
  );
  expect(topics(output)).toEqual([
    'kafka publishes orders observed topic-publish',
    'kafka publishes audit observed topic-publish',
    'rabbitmq consumes tasks observed topic-consume',
  ]);
});

test('Bull queues consume with process and repeat with cron', () => {
  const BULL = pkg('@shop/bull', 'apps/b', ['bull']);
  const output = run(
    {
      'apps/b/src/a.ts': [
        "import Queue from 'bull';",
        "const mail = new Queue('mail');",
        'mail.process(async () => {});',
        "mail.add({}, { repeat: { cron: '0 6 * * *' } });",
        "mail.add('x', {}, { repeat: { cron: '0 7 * * *' } });",
        '',
      ].join('\n'),
    },
    [BULL],
  );
  expect(topics(output)).toEqual([
    'bullmq publishes mail inferred topic-publish',
    'bullmq consumes mail observed topic-consume',
  ]);
  expect(jobs(output)).toEqual([
    'bullmq 0 6 * * * mail job-schedule',
    'bullmq 0 7 * * * mail job-schedule',
  ]);
});

test('routes chained after other app calls still count', () => {
  const output = run({
    'apps/api/src/server.ts': [
      "import express from 'express';",
      'const app = express();',
      'app',
      "  .disable('x-powered-by')",
      '  .use(json())',
      "  .get('/message/:name', (req, res) => res.json({}))",
      "  .get('/status', (_, res) => res.json({}));",
      "cache.wrap(1).get('/k', handler);",
      '',
    ].join('\n'),
  });
  expect(routes(output)).toEqual(['GET /message/:param express', 'GET /status express']);
});

test('chains count only through methods that return the app or router', () => {
  const output = run({
    'apps/api/src/server.ts': [
      "import express from 'express';",
      'const app = express();',
      'const server = app;',
      "app.get(ConfigService).get('/k', fallback);",
      "app.get(Redis).get('/cache/key', (e, v) => {});",
      "server.cache('x').get('/k2', cb);",
      "router.getRoutes().get('/users', handler);",
      "app.service('users').get('/1', params);",
      "app.set('trust proxy', 1).get('/ok', handler);",
      "app.get('/a', h).post('/b', h);",
      '',
    ].join('\n'),
  });
  expect(routes(output)).toEqual(['GET /ok express', 'GET /a express', 'POST /b express']);
});
