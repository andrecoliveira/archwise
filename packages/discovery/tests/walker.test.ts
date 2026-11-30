import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import type { InventoryRequest, InventoryResult } from '@archwise/application';
import { filesystemInventory } from '../src/index.js';

const posix = process.platform !== 'win32';
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const cleanups: string[] = [];
afterEach(async () => {
  for (const dir of cleanups.splice(0)) {
    await chmod(dir, 0o755).catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

async function tree(files: Record<string, string | Buffer>): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archwise-walk-')));
  cleanups.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    if (path.endsWith('/')) await mkdir(join(root, path), { recursive: true });
    else await writeFile(join(root, path), content);
  }
  return root;
}

const pkg = (name: string, dependencies: Record<string, string> = {}) =>
  JSON.stringify({ name, dependencies });

const scan = (root: string, extra: Partial<InventoryRequest> = {}): Promise<InventoryResult> =>
  scanRoots([root], extra);

const scanRoots = (
  paths: readonly string[],
  extra: Partial<InventoryRequest> = {},
): Promise<InventoryResult> =>
  filesystemInventory.inspect({ roots: paths.map((path) => ({ path })), knownHomes: [], ...extra });

const repoId = (base: string) =>
  `repo-${createHash('sha256').update(base).digest('hex').slice(0, 16)}`;

const skipped = (result: InventoryResult, reason: keyof InventoryResult['skipped']) =>
  result.skipped[reason] ?? { count: 0, examples: [] };

describe('ignore rules', () => {
  test('built-ins win over gitignore negation, and gitignore excludes manifests', async () => {
    const root = await tree({
      '.gitignore': 'generated/\n!node_modules/x\n',
      'package.json': pkg('root'),
      'node_modules/x/package.json': pkg('x'),
      'generated/package.json': pkg('gen'),
      'src/package.json': pkg('src'),
    });
    const result = await scan(root);
    expect(result.manifests.map((m) => m.path)).toEqual(['package.json', 'src/package.json']);
    expect(skipped(result, 'ignored-builtin').examples).toEqual(['node_modules']);
    expect(skipped(result, 'ignored-gitignore').examples).toEqual(['generated']);
  });

  test('a nested .gitignore applies below its directory', async () => {
    const root = await tree({
      'a/.gitignore': 'package.json\n',
      'a/package.json': pkg('a'),
      'b/package.json': pkg('b'),
    });
    const result = await scan(root);
    expect(result.manifests.map((m) => m.path)).toEqual(['b/package.json']);
    expect(skipped(result, 'ignored-gitignore').examples).toEqual(['a/package.json']);
  });
});

describe('symlinks', () => {
  test('links inside the root are reported and never followed, including cycles', async () => {
    const root = await tree({ 'real/package.json': pkg('real') });
    await symlink(root, join(root, 'cycle'), 'dir');
    await symlink(join(root, 'real'), join(root, 'alias'), 'dir');
    const result = await scan(root);
    expect(result.manifests.map((m) => m.path)).toEqual(['real/package.json']);
    expect(skipped(result, 'symlink').examples).toEqual(['alias', 'cycle']);
  });

  test('links leaving the root, or dangling, are outside-root and never read', async () => {
    const outside = await tree({ 'package.json': pkg('secret-outside') });
    const root = await tree({ 'keep/package.json': pkg('keep') });
    await symlink(outside, join(root, 'escape'), 'dir');
    await symlink(join(outside, 'package.json'), join(root, 'package.json'), 'file');
    await symlink(join(root, 'missing'), join(root, 'dangling'), 'file');
    const result = await scan(root);
    expect(skipped(result, 'outside-root').examples).toEqual([
      'dangling',
      'escape',
      'package.json',
    ]);
    expect(JSON.stringify(result)).not.toContain('secret-outside');
  });
});

describe('nested repositories', () => {
  test.each([
    ['a .git directory', 'libs/sub/.git/HEAD'],
    ['a .git file (worktree or submodule)', 'libs/sub/.git'],
  ])('%s becomes its own repository', async (_name, marker) => {
    const root = await tree({
      '.git/HEAD': 'ref',
      'package.json': pkg('root'),
      [marker]: 'gitdir: x',
      'libs/sub/pkg/package.json': pkg('sub'),
    });
    const result = await scan(root);
    const nestedId = `repo-${createHash('sha256').update('libs/sub').digest('hex').slice(0, 16)}`;
    expect(
      result.repositories.map(({ id, label, path, nested }) => ({ id, label, path, nested })),
    ).toEqual([
      { id: 'repo-root', label: expect.any(String), path: '', nested: false },
      { id: nestedId, label: 'sub', path: 'libs/sub', nested: true },
    ]);
    expect(result.manifests.map((m) => [m.path, m.repositoryId])).toEqual([
      ['libs/sub/pkg/package.json', nestedId],
      ['package.json', 'repo-root'],
    ]);
    expect(skipped(result, 'nested-repository')).toEqual({ count: 1, examples: ['libs/sub'] });
    expect(skipped(result, 'ignored-builtin').examples).toContain('.git');
  });

  test('a nested repository starts a fresh gitignore stack', async () => {
    const root = await tree({
      '.gitignore': '*.json\n',
      'sub/.git/HEAD': 'ref',
      'sub/package.json': pkg('sub'),
    });
    const result = await scan(root);
    expect(result.manifests.map((m) => m.path)).toEqual(['sub/package.json']);
  });
});

describe('file checks', () => {
  test('oversized and binary manifests are skipped with their reason', async () => {
    const root = await tree({
      'big/package.json': ' '.repeat(1_048_577),
      'bin/package.json': Buffer.from([0x7b, 0x00, 0x7d]),
      'ok/package.json': pkg('ok'),
    });
    const result = await scan(root);
    expect(result.manifests.map((m) => m.path)).toEqual(['ok/package.json']);
    expect(skipped(result, 'too-large').examples).toEqual(['big/package.json']);
    expect(skipped(result, 'binary').examples).toEqual(['bin/package.json']);
  });

  test('malformed manifests are unreadable and keep the diagnostic', async () => {
    const root = await tree({ 'package.json': '{oops' });
    const result = await scan(root);
    expect(skipped(result, 'unreadable').examples).toEqual(['package.json']);
    expect(result.diagnostics).toContain('Invalid or unreadable manifest: package.json');
  });

  test.skipIf(!posix || isRoot)('an unreadable directory is reported', async () => {
    const root = await tree({ 'locked/package.json': pkg('x'), 'package.json': pkg('root') });
    await chmod(join(root, 'locked'), 0o000);
    cleanups.unshift(join(root, 'locked'));
    const result = await scan(root);
    expect(skipped(result, 'unreadable').examples).toEqual(['locked']);
  });

  test.skipIf(!posix)('special files are never opened', async () => {
    const root = await tree({ 'package.json': pkg('root') });
    execFileSync('mkfifo', [join(root, 'pipe')]);
    const result = await scan(root);
    expect(skipped(result, 'special-file').examples).toEqual(['pipe']);
  });

  test('Unicode names are preserved', async () => {
    const root = await tree({ 'café/package.json': pkg('a'), '日本/package.json': pkg('b') });
    const result = await scan(root);
    expect(result.manifests.map((m) => m.path)).toEqual(['café/package.json', '日本/package.json']);
  });

  test.skipIf(!posix)('a name that cannot be a portable path is unsupported-name', async () => {
    const root = await tree({ 'a\\b/package.json': pkg('x'), 'package.json': pkg('root') });
    const result = await scan(root);
    expect(skipped(result, 'unsupported-name').examples).toEqual(['a\\b']);
    expect(result.manifests.map((m) => m.path)).toEqual(['package.json']);
  });

  test('the manifest hash is SHA-256 of its bytes', async () => {
    const text = pkg('hashed');
    const root = await tree({ 'package.json': text });
    const result = await scan(root);
    expect(result.manifests[0]?.sha256).toBe(createHash('sha256').update(text).digest('hex'));
  });

  test('names are redacted, including known homes', async () => {
    const token = 'AKIA' + 'ABCDEFGHIJKLMNOP';
    const root = await tree({
      'package.json': pkg('/home/alex/app', { [`dep-${token}`]: '1', fastify: '1' }),
    });
    const result = await scan(root, { knownHomes: ['/home/alex'] });
    expect(result.manifests[0]).toMatchObject({
      name: '~/app',
      dependencies: ['dep-[redacted]', 'fastify'],
      framework: 'fastify',
    });
  });
});

describe('budgets', () => {
  test('depth', async () => {
    const root = await tree({ 'a/b/c/package.json': pkg('deep'), 'a/package.json': pkg('a') });
    const result = await scan(root, { budgets: { depth: 2 } });
    expect(result.manifests.map((m) => m.path)).toEqual(['a/package.json']);
    expect(skipped(result, 'too-deep').examples).toEqual(['a/b/c']);
    expect(result.truncated).toBe('depth');
  });

  test('entries', async () => {
    const files = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`f${i}.txt`, 'x']));
    const result = await scan(await tree(files), { budgets: { entries: 5 } });
    expect(result.truncated).toBe('entries');
    expect(result.listedEntries).toBe(5);
    expect(skipped(result, 'budget-exhausted').count).toBe(5);
  });

  test('total bytes', async () => {
    const root = await tree({ 'a/package.json': pkg('a'), 'b/package.json': pkg('b') });
    const result = await scan(root, { budgets: { bytesTotal: 20 } });
    expect(result.truncated).toBe('bytes-total');
    expect(result.manifests.length).toBeLessThan(2);
  });

  test('time', async () => {
    let clock = 0;
    const root = await tree({ 'a/package.json': pkg('a'), 'b/package.json': pkg('b') });
    const result = await scan(root, { now: () => (clock += 61_000) });
    expect(result.truncated).toBe('time');
  });

  test('examples are capped at 20 and sorted', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`d${String(29 - i).padStart(2, '0')}/x.txt`, 'x']),
    );
    const result = await scan(await tree({ ...files, '.gitignore': 'd*/\n' }));
    const summary = skipped(result, 'ignored-gitignore');
    expect(summary.count).toBe(30);
    expect(summary.examples).toHaveLength(20);
    expect(summary.examples[0]).toBe('d00');
    expect(summary.examples[19]).toBe('d19');
  });
});

describe('cancellation and determinism', () => {
  test('a pre-aborted signal rejects with AbortError', async () => {
    const root = await tree({ 'package.json': pkg('x') });
    const controller = new AbortController();
    controller.abort();
    await expect(scan(root, { signal: controller.signal })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  // Writing 600 files dominates this test and can take several seconds on Windows runners, so
  // it gets a longer timeout than the default 5 s; the abort itself is immediate.
  test('aborting during the scan rejects', { timeout: 20_000 }, async () => {
    const files = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`f${i}.txt`, 'x']));
    const root = await tree(files);
    const controller = new AbortController();
    await expect(
      scan(root, { signal: controller.signal, onProgress: () => controller.abort() }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  test('the same tree yields the same result', async () => {
    const root = await tree({
      'z/package.json': pkg('z', { a: '1' }),
      'a/package.json': pkg('a'),
      'B/package.json': pkg('B'),
      'node_modules/q/package.json': pkg('q'),
    });
    const strip = (result: InventoryResult) => ({ ...result, durationMs: 0 });
    const first = strip(await scan(root));
    expect(strip(await scan(root))).toEqual(first);
    expect(first.manifests.map((m) => m.path)).toEqual([
      'B/package.json',
      'a/package.json',
      'z/package.json',
    ]);
  });

  test('the root label is the redacted directory name, or home for the home directory', async () => {
    const root = await tree({ 'package.json': pkg('x') });
    expect((await scan(root)).repositories[0]?.label).toMatch(/^archwise-walk-/);
    expect((await scan(root, { knownHomes: [root] })).repositories[0]?.label).toBe('home');
  });
});

describe('root errors', () => {
  test.each([
    ['missing', async () => join(await tree({}), 'nope'), 'not-found'],
    ['a file', async () => join(await tree({ f: 'x' }), 'f'), 'not-directory'],
  ])('%s root rejects with a typed reason', async (_name, make, reason) => {
    await expect(scan(await make())).rejects.toMatchObject({
      name: 'InventoryRootError',
      reason,
    });
  });
});

describe('review fixes', () => {
  test('hitting the depth budget marks the scan truncated but keeps scanning', async () => {
    const root = await tree({ 'packages/a/package.json': pkg('a'), 'z/package.json': pkg('z') });
    const result = await scan(root, { budgets: { depth: 1 } });
    expect(result.truncated).toBe('depth');
    expect(skipped(result, 'too-deep').examples).toEqual(['packages/a']);
    expect(result.manifests.map((m) => m.path)).toEqual(['z/package.json']);
  });

  test('an oversized manifest leaves a diagnostic', async () => {
    const root = await tree({ 'package.json': ' '.repeat(1_048_577) });
    const result = await scan(root);
    expect(result.diagnostics).toContain('Manifest exceeds size limit: package.json');
  });

  test.skipIf(!posix || isRoot)(
    'an entry that cannot be stat-ed is skipped, not fatal',
    async () => {
      const root = await tree({ 'ro/package.json': pkg('ro'), 'ok/package.json': pkg('ok') });
      await chmod(join(root, 'ro'), 0o444);
      cleanups.unshift(join(root, 'ro'));
      const result = await scan(root);
      expect(result.manifests.map((m) => m.path)).toEqual(['ok/package.json']);
      expect(skipped(result, 'unreadable').examples).toEqual(['ro/package.json']);
      expect(JSON.stringify(result.diagnostics)).not.toContain(root);
    },
  );

  test('an oversized .gitignore is reported instead of silently ignored', async () => {
    const root = await tree({ '.gitignore': 'ignored/\n', 'ignored/package.json': pkg('i') });
    const result = await scan(root, { budgets: { bytesPerFile: 5 } });
    expect(result.diagnostics).toContain('Ignore file exceeds size limit: .gitignore');
    expect(skipped(result, 'too-large').examples).toContain('.gitignore');
  });

  test('a budget that runs out while reading a .gitignore still accounts for the entries', async () => {
    const root = await tree({ '.gitignore': `${'x'.repeat(80)}\n`, 'a.txt': 'a', 'b.txt': 'b' });
    const result = await scan(root, { budgets: { bytesTotal: 60 } });
    expect(result.truncated).toBe('bytes-total');
    expect(skipped(result, 'budget-exhausted').count).toBe(3);
  });
});

describe('several roots', () => {
  test('sibling roots share one result with per-repository counts', async () => {
    const base = await tree({
      'api/package.json': pkg('@shop/api'),
      'api/src/a.ts': 'x',
      'web/package.json': pkg('@shop/web', { '@shop/api': '1' }),
    });
    const result = await scanRoots([join(base, 'web'), join(base, 'api')]);
    expect(result.roots).toHaveLength(2);
    const ids = new Map(result.repositories.map((r) => [r.label, r.id]));
    expect(ids.get('api')).toBe(repoId('api'));
    expect(ids.get('web')).toBe(repoId('web'));
    for (const manifest of result.manifests) {
      expect(manifest.path).toBe('package.json');
      expect(manifest.rootId).toBe(manifest.repositoryId);
    }
    expect(result.manifests.map((m) => m.name).sort()).toEqual(['@shop/api', '@shop/web']);
    const sum = (key: 'listedEntries' | 'manifests') =>
      result.repositories.reduce((total, r) => total + r[key], 0);
    expect(sum('listedEntries')).toBe(result.listedEntries);
    expect(sum('manifests')).toBe(result.manifests.length);
    expect(result.repositories.every((r) => r.reached && r.rootId === r.id)).toBe(true);
  });

  test('an inner root is skipped in the outer root and scanned once on its own', async () => {
    const base = await tree({
      'w/package.json': pkg('outer'),
      'w/libs/x/package.json': pkg('inner'),
    });
    const result = await scanRoots([join(base, 'w'), join(base, 'w/libs/x')]);
    expect(skipped(result, 'nested-repository').examples).toEqual(['w/libs/x']);
    const inner = result.manifests.filter((m) => m.name === 'inner');
    expect(inner).toHaveLength(1);
    expect(inner[0]).toMatchObject({ rootId: repoId('libs/x'), path: 'package.json' });
  });

  test('a budget that runs out in the first root leaves later roots listed, not scanned', async () => {
    const files: Record<string, string> = {};
    const [first, second] = ['one', 'two'].sort((a, b) => (repoId(a) < repoId(b) ? -1 : 1));
    for (let i = 0; i < 10; i++) files[`${first}/f${i}.txt`] = 'x';
    files[`${second}/package.json`] = pkg('late');
    const base = await tree(files);
    const result = await scanRoots([join(base, 'one'), join(base, 'two')], {
      budgets: { entries: 3 },
    });
    expect(result.truncated).toBe('entries');
    const late = result.repositories.find((r) => r.label === second)!;
    expect(late).toMatchObject({ reached: false, listedEntries: 0, manifests: 0, skipped: {} });
    expect(result.diagnostics).toContain(
      `Repository not scanned: ${second}. A budget ran out first.`,
    );
    expect(result.manifests).toEqual([]);
  });

  test('examples and diagnostics carry the root label in a multi-root scan', async () => {
    const base = await tree({
      'web/node_modules/x/package.json': pkg('x'),
      'web/package.json': '{',
      'api/package.json': pkg('api'),
    });
    const result = await scanRoots([join(base, 'web'), join(base, 'api')]);
    expect(skipped(result, 'ignored-builtin').examples).toEqual(['web/node_modules']);
    expect(result.diagnostics).toContain('Invalid or unreadable manifest: web/package.json');
    const web = result.repositories.find((r) => r.label === 'web')!;
    expect(web.skipped).toEqual({ 'ignored-builtin': 1, unreadable: 1 });
  });

  test('a nested repository hashes its path from the common ancestor', async () => {
    const base = await tree({
      'api/libs/sub/.git': 'gitdir: x',
      'api/libs/sub/package.json': pkg('sub'),
      'web/package.json': pkg('web'),
    });
    const result = await scanRoots([join(base, 'api'), join(base, 'web')]);
    const sub = result.repositories.find((r) => r.nested)!;
    expect(sub).toMatchObject({
      id: repoId('api/libs/sub'),
      rootId: repoId('api'),
      path: 'libs/sub',
    });
    expect(result.manifests.find((m) => m.name === 'sub')).toMatchObject({
      repositoryId: repoId('api/libs/sub'),
      rootId: repoId('api'),
      path: 'libs/sub/package.json',
    });
  });

  test('progress names the repository being scanned', async () => {
    const base = await tree({ 'api/a.txt': 'x', 'web/b.txt': 'x' });
    const seen = new Set<string>();
    await scanRoots([join(base, 'api'), join(base, 'web')], {
      onProgress: (progress) => seen.add(progress.repository),
    });
    expect([...seen].sort()).toEqual(['api', 'web']);
  });

  test('a failing second root reports its index', async () => {
    const base = await tree({ 'api/a.txt': 'x' });
    await expect(scanRoots([join(base, 'api'), join(base, 'missing')])).rejects.toMatchObject({
      name: 'InventoryRootError',
      reason: 'not-found',
      index: 1,
    });
  });
});

describe('final review fixes', () => {
  test('a root the time budget stops before listing anything is not scanned', async () => {
    const base = await tree({ 'a/x.txt': 'x', 'b/y.txt': 'y', 'c/z.txt': 'z' });
    const order = ['a', 'b', 'c'].sort((p, q) => (repoId(p) < repoId(q) ? -1 : 1));
    let clock = 0;
    const result = await scanRoots(
      order.map((name) => join(base, name)),
      {
        budgets: { timeMs: 10 },
        // Time passes only once the first root has been listed.
        now: () => clock,
        onProgress: (progress) => {
          if (progress.repository !== order[0]) clock = 100;
        },
      },
    );
    expect(result.truncated).toBe('time');
    for (const name of order.slice(1)) {
      expect(result.repositories.find((r) => r.label === name)).toMatchObject({
        reached: false,
        listedEntries: 0,
      });
      expect(result.diagnostics).toContain(
        `Repository not scanned: ${name}. A budget ran out first.`,
      );
    }
  });

  test('a root reached when the entries budget is already spent is not scanned', async () => {
    const order = ['a', 'b'].sort((p, q) => (repoId(p) < repoId(q) ? -1 : 1));
    const base = await tree({ [`${order[0]}/x.txt`]: 'x', [`${order[1]}/y.txt`]: 'y' });
    const result = await scanRoots(
      order.map((name) => join(base, name)),
      { budgets: { entries: 1 } },
    );
    expect(result.repositories.find((r) => r.label === order[1])).toMatchObject({
      reached: false,
      listedEntries: 0,
    });
  });
});

describe('analyzer inputs', () => {
  const inputs = { fileNames: ['compose.yaml', '.env'], extensions: ['.prisma'] };

  test('reads declared inputs and never deny-listed files', async () => {
    const root = await tree({
      'package.json': pkg('root'),
      'compose.yaml': 'services: {}\n',
      'db/schema.prisma': 'datasource db {}\n',
      '.env': 'SECRET=1\n',
      'src/a.ts': 'export {}\n',
    });
    const result = await scan(root, { inputs });
    expect(result.files.map((file) => file.path)).toEqual(['compose.yaml', 'db/schema.prisma']);
    expect(result.files.map((file) => [file.text, file.problem])).toEqual([
      ['services: {}\n', null],
      ['datasource db {}\n', null],
    ]);
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });

  test('a wildcard input name reads matching files', async () => {
    const root = await tree({ 'compose.yaml': 'a', 'compose.prod.yaml': 'b', 'other.yaml': 'c' });
    const result = await scan(root, { inputs: { fileNames: ['compose.*.yaml'], extensions: [] } });
    expect(result.files.map((file) => file.path)).toEqual(['compose.prod.yaml']);
  });

  test('an oversized input is reported, not read', async () => {
    const root = await tree({ 'compose.yaml': 'services: {}\n# padding\n' });
    const result = await scan(root, { inputs, budgets: { bytesPerFile: 10 } });
    expect(result.files).toEqual([
      expect.objectContaining({ path: 'compose.yaml', text: null, problem: 'too-large' }),
    ]);
    expect(result.skipped['too-large']?.count).toBe(1);
  });

  test('a binary input is reported', async () => {
    const root = await tree({ 'compose.yaml': Buffer.from([0x61, 0x00, 0x62]) });
    const result = await scan(root, { inputs });
    expect(result.files).toEqual([
      expect.objectContaining({ path: 'compose.yaml', text: null, problem: 'binary' }),
    ]);
  });

  test('without inputs nothing extra is read', async () => {
    const manifest = pkg('root');
    const root = await tree({ 'package.json': manifest, 'compose.yaml': 'services: {}\n' });
    const result = await scan(root);
    expect(result.files).toEqual([]);
    expect(result.bytesRead).toBe(Buffer.byteLength(manifest));
  });

  test('manifests keep runtime dependencies, dev dependencies and workspaces', async () => {
    const root = await tree({
      'package.json': JSON.stringify({
        name: 'root',
        dependencies: { pg: '1' },
        devDependencies: { vitest: '1' },
        workspaces: { packages: ['apps/*', 7] },
      }),
      'apps/a/package.json': JSON.stringify({ name: 'a', workspaces: ['x/*'] }),
    });
    const result = await scan(root);
    const [first, second] = result.manifests;
    expect(first).toMatchObject({
      path: 'apps/a/package.json',
      runtimeDependencies: [],
      devDependencies: [],
      workspaces: ['x/*'],
    });
    expect(second).toMatchObject({
      path: 'package.json',
      runtimeDependencies: ['pg'],
      devDependencies: ['vitest'],
      dependencies: ['pg', 'vitest'],
      workspaces: ['apps/*'],
    });
  });
});

describe('source inputs', () => {
  const source = {
    fileNames: ['compose.yaml'],
    extensions: ['.ts'],
    sourceExtensions: ['.ts'],
    exclude: { names: ['*.test.*', '*.d.ts'], directories: ['__tests__'] },
  };

  test('excluded inputs are skipped without reading', async () => {
    const manifest = pkg('root');
    const root = await tree({
      'package.json': manifest,
      'src/a.ts': 'export const a = 1;\n',
      'src/a.test.ts': 'x'.repeat(100),
      'src/types.d.ts': 'y'.repeat(100),
      'src/__tests__/b.ts': 'z'.repeat(100),
    });
    const result = await scan(root, { inputs: source });
    expect(result.files.map((file) => file.path)).toEqual(['src/a.ts']);
    expect(skipped(result, 'excluded-input').count).toBe(3);
    expect(result.repositories[0]!.skipped['excluded-input']).toBe(3);
    expect(result.bytesRead).toBe(
      Buffer.byteLength(manifest) + Buffer.byteLength('export const a = 1;\n'),
    );
  });

  test('an exclusion never hides a name-matched input', async () => {
    const root = await tree({ 'e2e/compose.yaml': 'services: {}\n' });
    const result = await scan(root, {
      inputs: { ...source, exclude: { names: [], directories: ['e2e'] } },
    });
    expect(result.files.map((file) => file.path)).toEqual(['e2e/compose.yaml']);
  });

  // Kubernetes-style filtered YAML next to TypeScript source (spec 2026-11-30 §4, review of PR 3a).
  const withYaml = {
    fileNames: ['compose.yaml'],
    extensions: ['.ts', '.yaml'],
    sourceExtensions: ['.ts', '.yaml'],
    exclude: { names: ['*.test.*'], directories: ['tests'], extensions: ['.ts'] },
    contentMarkers: { '.yaml': [['apiVersion:', 'kind:']] },
  };
  const K8S = 'apiVersion: v1\nkind: Service\n';

  test('only YAML with the markers is an input, and only it is charged', async () => {
    const root = await tree({
      'package.json': pkg('root'),
      '.github/workflows/ci.yaml': 'name: ci\non: push\n',
      'big.yaml': `apiVersion: v1\nkind: List\n${'#'.repeat(1_100_000)}\n`,
      'k8s/a.yaml': K8S,
      'locales/en.yaml': 'kind: greeting\n',
      'src/a.ts': 'x',
      'tests/k8s/b.yaml': K8S,
      'tests/c.ts': 'y',
    });
    const result = await scan(root, { inputs: withYaml, budgets: { inputFiles: 3 } });
    // The workflow, the locale and the oversized file are not inputs, gaps or charges; the
    // `tests/` exclusion applies to TypeScript only.
    expect(result.files.map((file) => [file.path, file.problem])).toEqual([
      ['k8s/a.yaml', null],
      ['src/a.ts', null],
      ['tests/k8s/b.yaml', null],
    ]);
    expect(result.skipped['excluded-input']?.count).toBe(1);
    expect(result.skipped['too-large']).toBeUndefined();
  });

  test('YAML without markers never exhausts the source budget', async () => {
    const files: Record<string, string> = { 'package.json': pkg('root'), 'z/src/a.ts': 'x' };
    for (let i = 0; i < 5; i += 1) files[`a/config/${i}.yaml`] = 'key: value\n';
    const root = await tree(files);
    const result = await scan(root, { inputs: withYaml, budgets: { inputFiles: 1 } });
    expect(result.files.map((file) => [file.path, file.problem])).toEqual([['z/src/a.ts', null]]);
  });

  test('source budget never truncates the inventory', async () => {
    const root = await tree({
      'package.json': pkg('root'),
      'apps/a/package.json': pkg('a'),
      'apps/a/src/1.ts': 'one',
      'apps/a/src/2.ts': 'two',
      'apps/a/src/3.ts': 'three',
      'zz/compose.yaml': 'services: {}\n',
      'zz/package.json': pkg('zz'),
    });
    const result = await scan(root, { inputs: source, budgets: { inputFiles: 2 } });
    expect(result.truncated).toBeNull();
    expect(result.manifests.map((m) => m.path)).toEqual([
      'apps/a/package.json',
      'package.json',
      'zz/package.json',
    ]);
    expect(result.files.map((file) => [file.path, file.problem, file.text])).toEqual([
      ['apps/a/src/1.ts', null, 'one'],
      ['apps/a/src/2.ts', null, 'two'],
      ['apps/a/src/3.ts', 'budget', null],
      ['zz/compose.yaml', null, 'services: {}\n'],
    ]);
  });

  test('source byte budget', async () => {
    const root = await tree({
      'package.json': pkg('root'),
      'src/1.ts': 'aaaa',
      'src/2.ts': 'bbbb',
      'src/3.ts': 'cccc',
      'src/4.ts': 'd',
      'z/compose.yaml': 'services: {}\n',
    });
    const result = await scan(root, { inputs: source, budgets: { inputBytes: 10 } });
    expect(result.truncated).toBeNull();
    // Once the source budget is reached, later source files are not read, even small ones.
    expect(result.files.map((file) => [file.path, file.problem])).toEqual([
      ['src/1.ts', null],
      ['src/2.ts', null],
      ['src/3.ts', 'budget'],
      ['src/4.ts', 'budget'],
      ['z/compose.yaml', null],
    ]);
  });

  test('name-matched inputs stay on the inventory budget', async () => {
    const root = await tree({ 'compose.yaml': 'services: {}\n', 'src/a.ts': 'x' });
    const result = await scan(root, { inputs: source, budgets: { inputFiles: 0 } });
    expect(result.files.map((file) => [file.path, file.problem])).toEqual([
      ['compose.yaml', null],
      ['src/a.ts', 'budget'],
    ]);
  });

  test('source bytes do not count against the inventory byte budget', async () => {
    const manifest = pkg('root');
    const root = await tree({ 'a/big.ts': 'x'.repeat(200), 'z/package.json': manifest });
    const result = await scan(root, {
      inputs: source,
      budgets: { bytesTotal: Buffer.byteLength(manifest) },
    });
    expect(result.truncated).toBeNull();
    expect(result.manifests.map((m) => m.path)).toEqual(['z/package.json']);
    expect(result.files.map((file) => file.problem)).toEqual([null]);
  });
});

test('a Prisma schema after the source cutoff is still read', async () => {
  const root = await tree({
    'apps/web/src/1.ts': 'one',
    'apps/web/src/2.ts': 'two',
    'packages/db/prisma/schema.prisma': 'datasource db { provider = "postgresql" }\n',
  });
  const result = await scan(root, {
    inputs: { fileNames: [], extensions: ['.prisma', '.ts'], sourceExtensions: ['.ts'] },
    budgets: { inputFiles: 1 },
  });
  expect(result.files.map((file) => [file.path, file.problem])).toEqual([
    ['apps/web/src/1.ts', null],
    ['apps/web/src/2.ts', 'budget'],
    ['packages/db/prisma/schema.prisma', null],
  ]);
});
