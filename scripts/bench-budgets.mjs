// Performance budgets (Phase 10b, spec 2026-12-01 hardening §2). Each scenario runs in a fresh
// child process and reports its time and peak memory; `--ci` fails a scenario beyond 2× its
// budget (shared runners are noisy), otherwise the table shows the 1× budget.
// Usage: pnpm build && node scripts/bench-budgets.mjs [--ci] [--scenario NAME]
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUDGETS = JSON.parse(await readFile(join(ROOT, 'scripts/budgets.json'), 'utf8'));
const CLI = join(ROOT, 'apps/cli/dist/bin.js');
const PROBE = pathToFileURL(join(ROOT, 'scripts/bench-probe.mjs')).href;
const pkg = (name) => pathToFileURL(join(ROOT, name)).href;

/** A release-sized workspace: 300 packages with sources, Compose, Dockerfiles and Prisma. */
async function workspace(root) {
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'shop', private: true, workspaces: ['services/*', 'libs/*'] }),
  );
  const services = [];
  for (let i = 0; i < 300; i++) {
    const kind = i < 40 ? 'services' : 'libs';
    const dir = join(root, kind, `p${i}`);
    await mkdir(join(dir, 'src'), { recursive: true });
    const deps = { express: '5', pg: '8', [`@shop/p${(i + 1) % 300}`]: 'workspace:*' };
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({ name: `@shop/p${i}`, dependencies: deps }),
    );
    for (let f = 0; f < 8; f++) {
      await writeFile(
        join(dir, 'src', `f${f}.ts`),
        [
          "import express from 'express';",
          `export const handler${f} = express();`,
          `handler${f}.get('/r${i}/${f}/:id', (req, res) => res.json({}));`,
          `await fetch(\`\${process.env.P${(i + 7) % 40}_URL}/r${(i + 7) % 40}/${f}/1\`);`,
          ...Array.from(
            { length: 40 },
            (_, n) => `export function f${n}(x: number): number { return x * ${n}; }`,
          ),
        ].join('\n'),
      );
    }
    if (kind === 'services') {
      services.push(`  p${i}:\n    build: ./services/p${i}\n    depends_on: [db]`);
      await writeFile(join(dir, 'Dockerfile'), 'FROM node:24-alpine\nEXPOSE 3000\n');
    }
  }
  await writeFile(
    join(root, 'docker-compose.yml'),
    `services:\n${services.join('\n')}\n  db:\n    image: postgres:16\n`,
  );
  await mkdir(join(root, 'services/p0/prisma'), { recursive: true });
  await writeFile(
    join(root, 'services/p0/prisma/schema.prisma'),
    'datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\n',
  );
}

/** A view graph of n nodes and about 2n edges, with labels that differ by `salt`. */
function viewGraph(n, salt) {
  const nodes = Array.from({ length: n }, (_, i) => ({
    id: `package:p${i}/package.json`,
    type: i % 10 === 0 ? 'service' : 'module',
    label: `p${i}${i % 50 === 0 ? salt : ''}`,
    technology: null,
    confidence: 'observed',
    reasons: ['manifest-declared'],
    outsideWorkspace: false,
    aliases: [],
    origin: 'discovered',
    evidence: [{ path: `p${i}/package.json`, lines: null, ruleId: 'manifest' }],
  }));
  const edges = nodes.flatMap((node, i) =>
    [1, 7].map((step) => ({
      id: `depends-on:${node.id}->${nodes[(i + step) % n].id}`,
      type: 'depends-on',
      source: node.id,
      target: nodes[(i + step) % n].id,
      confidence: 'observed',
      reasons: ['dependency-declared'],
      origin: 'discovered',
      evidence: [],
    })),
  );
  return { version: 2, nodes, edges, diagnostics: [], gaps: [], inspectedEntries: n };
}

/** Scenarios that run inside this (child) process. */
const IN_PROCESS = {
  async diff() {
    const { diffGraphs } = await import(pkg('packages/application/dist/index.js'));
    const before = viewGraph(1500, '');
    const after = viewGraph(1500, '-renamed');
    const started = performance.now();
    for (let i = 0; i < 10; i++) diffGraphs(before, after);
    return (performance.now() - started) / 10;
  },
  async replay() {
    const { replay } = await import(pkg('packages/domain/dist/index.js'));
    const operations = [];
    for (let i = 1; i <= 100; i++)
      operations.push({
        op: 'add-node',
        id: `sandbox-${i}`,
        label: `N${i}`,
        kind: 'service',
        x: i,
        y: 0,
      });
    for (let i = 1; i < 100; i++)
      operations.push({
        op: 'add-link',
        source: `sandbox-${i}`,
        target: `sandbox-${i + 1}`,
        intent: 'REQ',
      });
    while (operations.length < 2000)
      operations.push({
        op: 'update-node',
        id: `sandbox-${1 + (operations.length % 100)}`,
        x: operations.length,
      });
    const started = performance.now();
    const result = replay({ nodes: [], edges: [] }, operations);
    if (!result.ok) throw new Error('replay refused the benchmark log');
    return performance.now() - started;
  },
  async simulate() {
    const { simulate, defaultComponent } = await import(pkg('packages/simulator/dist/index.js'));
    const components = Array.from({ length: 100 }, (_, i) =>
      defaultComponent(`c${i}`, `C${i}`, i % 10 === 9 ? 'database' : 'service'),
    );
    const connections = components
      .slice(1)
      .map((c, i) => ({ source: components[Math.floor(i / 2)].id, target: c.id, mode: 'sync' }));
    const scenario = {
      format: 'archwise-scenario',
      version: 1,
      entryId: 'c0',
      incomingRps: { value: 500, provenance: 'assumed' },
      components,
      connections,
      retry: {
        attempts: { value: 2, provenance: 'assumed' },
        failureRate: { value: 0.01, provenance: 'assumed' },
      },
      seed: 7,
    };
    const started = performance.now();
    simulate(scenario);
    return performance.now() - started;
  },
  async store() {
    const { openStore } = await import(pkg('packages/storage/dist/index.js'));
    const { SessionService } = await import(pkg('packages/application/dist/index.js'));
    const { buildGraphRevision } = await import(pkg('apps/cli/dist/revision.js'));
    const dir = await mkdtemp(join(tmpdir(), 'archwise-bench-store-'));
    try {
      // The scenario measures opening the store and saving Sandboxes; the graph stays small.
      const graph = {
        version: 2,
        nodes: [],
        edges: [],
        diagnostics: [],
        gaps: [],
        inspectedEntries: 0,
      };
      const started = performance.now();
      const store = await openStore(dir);
      let n = 0;
      const opened = SessionService.open(
        {
          store,
          clock: { now: () => new Date().toISOString() },
          ids: { next: (p) => `${p}-${(++n).toString(16).padStart(24, '0')}` },
          digest: { sha256Hex: (t) => String(t.length) },
        },
        {
          rootPath: dir,
          view: JSON.stringify(graph),
          viewIdentity: JSON.stringify(graph),
          build: (ids) =>
            buildGraphRevision(
              graph,
              {
                roots: [dir],
                repositories: [{ id: 'repo-root', label: 'root', path: '', nested: false }],
                manifests: [],
                truncated: null,
              },
              ids,
            ),
        },
      );
      if (!opened.ok) throw new Error(opened.error);
      const service = opened.value;
      const id = service.current().id;
      for (let i = 0; i < 50; i++) {
        const text = JSON.stringify({
          format: 'archwise-sandbox',
          version: 1,
          projectSignature: 'sig',
          nodes: Array.from({ length: 1 + (i % 20) }, (_, k) => ({ id: `sandbox-${k}` })),
          connections: [],
          draft: { savedA: null, savedB: null },
        });
        const saved = service.saveSandbox(id, text);
        if (!saved.ok) throw new Error(saved.error);
      }
      store.close();
      return performance.now() - started;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
};

/** Scenarios that time the CLI as a user runs it. */
const CHILD = {
  async scan(fixture, budget) {
    const started = performance.now();
    const run = spawnSync(
      process.execPath,
      ['--import', PROBE, CLI, '--path', fixture, '--graph'],
      { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
    );
    const ms = performance.now() - started;
    if (run.status !== 0) throw new Error(`scan exited ${run.status}: ${run.stderr.slice(0, 500)}`);
    const rss = /ARCHWISE_MAXRSS=(\d+)/.exec(run.stderr)?.[1];
    // A memory budget that measured nothing must not pass.
    if (rss === undefined && budget.rssMiB)
      throw new Error('scan: the memory probe reported nothing');
    return { ms, rss: Number(rss ?? 0) };
  },
  async startup(fixture, budget) {
    const started = performance.now();
    // stderr is not read, so it must not be piped: a full pipe would block the child.
    const child = spawn(
      process.execPath,
      [CLI, '--path', fixture, '--serve', '--no-open', '--no-store'],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    // Never hang a CI job: give up at 4× the budget.
    const deadline = started + budget.ms * 4;
    const timeLeft = () => {
      if (performance.now() > deadline) {
        throw new Error(`startup: no complete graph within ${budget.ms * 4} ms`);
      }
    };
    try {
      const url = await new Promise((resolve, reject) => {
        let out = '';
        child.stdout.on('data', (chunk) => {
          out += chunk;
          const match = /Local session URL: (\S+)/.exec(out);
          if (match) resolve(match[1]);
        });
        child.once('exit', (code) => reject(new Error(`serve exited ${code}`)));
        setTimeout(
          () => reject(new Error('startup: no session URL in time')),
          budget.ms * 4,
        ).unref();
      });
      const bootstrap = await fetch(url, { redirect: 'manual' });
      const cookie = bootstrap.headers.get('set-cookie').split(';')[0];
      const origin = new URL(url).origin;
      for (;;) {
        const status = await (
          await fetch(`${origin}/api/v1/status`, { headers: { cookie } })
        ).json();
        if (status.graph.stage === 'complete') break;
        timeLeft();
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return { ms: performance.now() - started, rss: 0 };
    } finally {
      child.kill();
    }
  },
};

// Child mode: run one in-process scenario and print its result.
const childIndex = process.argv.indexOf('--run');
if (childIndex >= 0) {
  const name = process.argv[childIndex + 1];
  const ms = await IN_PROCESS[name]();
  process.stdout.write(JSON.stringify({ ms, rss: process.resourceUsage().maxRSS }) + '\n');
  process.exit(0);
}

const ci = process.argv.includes('--ci');
const only = process.argv.includes('--scenario')
  ? process.argv[process.argv.indexOf('--scenario') + 1]
  : null;
const fixture = await mkdtemp(join(tmpdir(), 'archwise-bench-fixture-'));
const rows = [];
let failed = false;
try {
  await workspace(fixture);
  for (const [name, budget] of Object.entries(BUDGETS)) {
    if (only && name !== only) continue;
    let result;
    if (CHILD[name]) {
      result = await CHILD[name](fixture, budget);
    } else {
      const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--run', name], {
        encoding: 'utf8',
      });
      if (run.status !== 0) throw new Error(`${name} failed: ${run.stderr.slice(0, 500)}`);
      result = JSON.parse(run.stdout.trim().split('\n').pop());
    }
    const limit = ci ? budget.ms * 2 : budget.ms;
    const rssMiB = result.rss / 1024;
    const rssLimit = budget.rssMiB ? (ci ? budget.rssMiB * 2 : budget.rssMiB) : null;
    const over = result.ms > limit || (rssLimit !== null && rssMiB > rssLimit);
    if (over && ci) failed = true;
    rows.push({
      scenario: name,
      ms: Math.round(result.ms),
      budgetMs: budget.ms,
      peakMiB: result.rss ? Math.round(rssMiB) : '—',
      budgetMiB: budget.rssMiB ?? '—',
      status: over ? (ci ? 'FAIL' : 'over') : 'ok',
    });
  }
} finally {
  await rm(fixture, { recursive: true, force: true });
}
console.table(rows);
if (ci) console.log('CI mode: a scenario fails only beyond 2× its budget.');
if (failed) process.exitCode = 1;
