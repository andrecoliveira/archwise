/**
 * The documented Phase 4 fixture: a pnpm monorepo with two Next frontends, a Fastify API, a
 * BullMQ worker, a shared database package with Prisma, Compose infrastructure, a stray
 * example outside the workspace and a `.env` that must never be read. Source files give:
 * - the API two routes, an import of `@shop/db`, an env name and a BullMQ queue `emails`;
 * - the web app a call through `NEXT_PUBLIC_API_URL`, resolved by env name (spec §6 rule 2);
 * - the admin app a relative call to `/orders`, resolved by route (rule 3);
 * - the worker a consumer of `emails`, an hourly cron job and one computed call target;
 * - a test file, skipped unread.
 */
export const SYSTEM_FIXTURE: Readonly<Record<string, string>> = Object.freeze({
  'package.json': `${JSON.stringify({ name: 'shop', private: true }, null, 2)}\n`,
  'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n  - 'packages/*'\n",
  'apps/web/package.json': `${JSON.stringify(
    { name: '@shop/web', dependencies: { next: '15.0.0', 'react-dom': '19.0.0' } },
    null,
    2,
  )}\n`,
  'apps/admin/package.json': `${JSON.stringify(
    { name: '@shop/admin', dependencies: { next: '15.0.0', 'react-dom': '19.0.0' } },
    null,
    2,
  )}\n`,
  'apps/api/package.json': `${JSON.stringify(
    {
      name: '@shop/api',
      dependencies: {
        fastify: '5.0.0',
        bullmq: '5.0.0',
        '@shop/db': 'workspace:*',
        stripe: '17.0.0',
      },
    },
    null,
    2,
  )}\n`,
  'apps/worker/package.json': `${JSON.stringify(
    {
      name: '@shop/worker',
      dependencies: { bullmq: '5.0.0', 'node-cron': '3.0.0', '@shop/db': 'workspace:*' },
    },
    null,
    2,
  )}\n`,
  'packages/db/package.json': `${JSON.stringify(
    { name: '@shop/db', dependencies: { '@prisma/client': '6.0.0', pg: '8.0.0' } },
    null,
    2,
  )}\n`,
  'packages/db/prisma/schema.prisma': [
    'datasource db {',
    '  provider = "postgresql"',
    '  url      = env("DATABASE_URL")',
    '}',
    '',
  ].join('\n'),
  'compose.yaml': [
    'services:',
    '  db:',
    '    image: postgres:16',
    '    environment:',
    '      POSTGRES_PASSWORD: example-only',
    '  cache:',
    '    image: redis:7',
    '  api:',
    '    build: ./apps/api',
    '    depends_on: [db, cache]',
    '  worker:',
    '    build: ./apps/worker',
    '    depends_on: [cache]',
    '',
  ].join('\n'),
  'apps/api/src/server.ts': [
    "import Fastify from 'fastify';",
    "import { Queue } from 'bullmq';",
    "import { db } from '@shop/db';",
    '',
    'const app = Fastify();',
    "const emails = new Queue('emails');",
    "app.get('/orders', async () => db.orders());",
    "app.post('/orders', async (request) => emails.add('receipt', await db.create(request.body)));",
    'const databaseUrl = process.env.DATABASE_URL;',
    'export { app, databaseUrl };',
    '',
  ].join('\n'),
  'apps/admin/src/orders.ts': [
    'export async function listOrders() {',
    "  const response = await fetch('/orders');",
    '  return response.json();',
    '}',
    '',
  ].join('\n'),
  'apps/api/src/server.test.ts': "import { app } from './server';\nvoid app;\n",
  'apps/web/src/api.ts': [
    'export async function loadOrders() {',
    '  const response = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/orders`);',
    '  return response.json();',
    '}',
    '',
  ].join('\n'),
  'apps/worker/src/index.ts': [
    "import cron from 'node-cron';",
    "import { Worker } from 'bullmq';",
    '',
    "new Worker('emails', async (job) => job.data);",
    "cron.schedule('0 * * * *', async () => ping(process.env.HEARTBEAT_URL ?? ''));",
    '',
    'export async function ping(url: string) {',
    '  await fetch(url);',
    '}',
    '',
  ].join('\n'),
  'examples/demo/package.json': `${JSON.stringify(
    { name: 'demo', dependencies: { express: '5.0.0' } },
    null,
    2,
  )}\n`,
  '.env': 'DATABASE_URL=postgres://u:secret@h/db\n',
});
