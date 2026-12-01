// Clean-install smoke of the packed release (Phase 11a): install the tarball into an empty
// prefix as a user would, then version, help, a graph, the served Studio, a saved Sandbox,
// sessions, the licence gate over every installed package, and uninstall.
// Usage: node scripts/pack-release.mjs && node scripts/release-smoke.mjs
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE = join(ROOT, 'release');
const tarball = (await readdir(RELEASE)).find((name) => name.endsWith('.tgz'));
assert(tarball, 'Run scripts/pack-release.mjs first');

/** Licences Archwise accepts in what it installs (threat model F-10). */
const ALLOWED_LICENSES = new Set([
  'MIT',
  'Apache-2.0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'BlueOak-1.0.0',
  'MPL-2.0',
  'CC0-1.0',
  'Unlicense',
]);

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const prefix = await mkdtemp(join(tmpdir(), 'archwise-install-'));
const dataDir = await mkdtemp(join(tmpdir(), 'archwise-release-data-'));
const project = await mkdtemp(join(tmpdir(), 'archwise-release-project-'));
const write = async (path, text) => {
  await mkdir(dirname(join(project, path)), { recursive: true });
  await writeFile(join(project, path), text);
};

try {
  // 1. Install exactly as a user would, from the tarball, with lifecycle scripts disabled.
  execFileSync(
    npm,
    [
      'install',
      '--prefix',
      prefix,
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      join(RELEASE, tarball),
    ],
    {
      stdio: ['ignore', 'ignore', 'inherit'],
      shell: process.platform === 'win32',
    },
  );
  const installed = join(prefix, 'node_modules', 'archwise');
  const bin = join(installed, 'dist', 'bin.js');
  const run = (args, env = {}) =>
    spawnSync(process.execPath, [bin, ...args], {
      encoding: 'utf8',
      env: { ...process.env, ARCHWISE_DATA_DIR: dataDir, ...env },
      timeout: 60_000,
    });
  const manifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));

  // 2. Version and help.
  assert.equal(run(['--version']).stdout.trim(), manifest.version);
  assert.match(run(['--help']).stdout, /Usage: archwise/);

  // 3. A graph of a small project: services, Compose, a route and a call between them.
  await write(
    'package.json',
    JSON.stringify({ name: 'shop', private: true, workspaces: ['services/*'] }),
  );
  await write(
    'services/api/package.json',
    JSON.stringify({ name: '@shop/api', dependencies: { express: '5' } }),
  );
  await write(
    'services/api/src/server.ts',
    "import express from 'express';\nconst app = express();\napp.get('/orders', (q, r) => r.json([]));\nawait fetch(`${process.env.BILLING_URL}/charge`);\n",
  );
  await write(
    'services/billing/package.json',
    JSON.stringify({ name: '@shop/billing', dependencies: { express: '5' } }),
  );
  await write(
    'services/billing/src/server.ts',
    "import express from 'express';\nconst app = express();\napp.post('/charge', (q, r) => r.json({}));\n",
  );
  await write(
    'docker-compose.yml',
    'services:\n  api:\n    build: ./services/api\n  billing:\n    build: ./services/billing\n  db:\n    image: postgres:16\n',
  );
  const graph = run(['--graph', '--path', project]);
  assert.equal(graph.status, 0, graph.stderr);
  const revision = JSON.parse(graph.stdout);
  assert.ok(revision.nodes.length >= 3, 'the graph has the services and the database');

  // 4. The served Studio comes from the package, and a Sandbox saves to the store.
  const child = spawn(process.execPath, [bin, '--serve', '--no-open', '--path', project], {
    env: { ...process.env, ARCHWISE_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  try {
    const url = await new Promise((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error('the Studio did not start')), 60_000);
      child.stdout.on('data', (chunk) => {
        out += chunk;
        const match = /Local session URL: (\S+)/.exec(out);
        if (match && out.includes('Press Ctrl+C to stop.')) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.once('exit', (code) => reject(new Error(`serve exited ${code}`)));
    });
    const origin = new URL(url).origin;
    const cookie = (await fetch(url, { redirect: 'manual' })).headers
      .get('set-cookie')
      .split(';')[0];
    const page = await (await fetch(`${origin}/`, { headers: { cookie } })).text();
    assert.match(page, /<html/i, 'the Studio page is served from the package');
    const current = await (
      await fetch(`${origin}/api/v1/sessions/current`, { headers: { cookie } })
    ).json();
    const saved = await fetch(`${origin}/api/v1/sessions/${current.id}/sandbox`, {
      method: 'PUT',
      headers: { cookie, origin, 'content-type': 'application/json' },
      body: JSON.stringify({
        format: 'archwise-sandbox',
        version: 1,
        nodes: [{ id: 'sandbox-1' }],
        connections: [],
        draft: { savedA: null, savedB: null },
      }),
    });
    assert.equal(saved.status, 200);
  } finally {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill(process.platform === 'win32' ? undefined : 'SIGINT');
    await exited;
  }
  const sessions = run(['--sessions', '--path', project]);
  assert.match(sessions.stdout, /Sandbox · 1 component/);

  // 5. The licence gate: every installed package's licence is on the allow-list.
  const offenders = [];
  const visit = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === '.bin') continue;
      const path = join(dir, entry.name);
      if (entry.name.startsWith('@')) {
        await visit(path);
        continue;
      }
      if (existsSync(join(path, 'package.json'))) {
        const pkg = JSON.parse(await readFile(join(path, 'package.json'), 'utf8'));
        const license = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type;
        const ok =
          license &&
          license
            .replace(/[()]/g, '')
            .split(/ OR /)
            .some((id) => ALLOWED_LICENSES.has(id.trim()));
        if (!ok) offenders.push(`${pkg.name}@${pkg.version}: ${license ?? 'none'}`);
        if (existsSync(join(path, 'node_modules'))) await visit(join(path, 'node_modules'));
      }
    }
  };
  await visit(join(prefix, 'node_modules'));
  assert.deepEqual(offenders, [], 'every installed package has an allowed licence');

  // 6. Uninstall removes the program; the data directory is the user's to delete.
  execFileSync(npm, ['uninstall', '--prefix', prefix, 'archwise'], {
    stdio: 'ignore',
    shell: process.platform === 'win32',
  });
  assert.ok(!existsSync(installed), 'uninstall removes the package');
  assert.ok(
    existsSync(join(dataDir, 'archwise.db')),
    'the data directory stays until the user deletes it',
  );

  process.stdout.write(
    `Release smoke passed: ${tarball} installs, scans, serves the Studio, saves and lists a session, has only allowed licences, and uninstalls.\n`,
  );
} finally {
  for (const dir of [prefix, dataDir, project])
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
