// Builds the publishable `archwise` package (Phase 11a, spec 2026-12-01 packaging §2): the CLI,
// bundled from the private workspace packages with esbuild, plus the built Studio, a README and
// the licence. Third-party runtime packages stay real dependencies at exact versions. Writes
// release/archwise-<version>.tgz and release/SHA256SUMS.
// Usage: pnpm build && node scripts/pack-release.mjs
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'release');
const STAGE = join(OUT, 'package');
const read = async (path) => JSON.parse(await readFile(join(ROOT, path), 'utf8'));

const cli = await read('apps/cli/package.json');
const root = await read('package.json');

/** The third-party packages the bundle leaves external, at the exact versions the workspace pins. */
const EXTERNAL = {
  typescript: 'packages/analyzers/package.json',
  yaml: 'packages/analyzers/package.json',
  zod: 'packages/schemas/package.json',
  '@anthropic-ai/sdk': 'packages/ai-anthropic/package.json',
};
const dependencies = {};
for (const [name, manifest] of Object.entries(EXTERNAL)) {
  const version = (await read(manifest)).dependencies[name];
  if (!/^\d+\.\d+\.\d+$/.test(version))
    throw new Error(`${name} must be pinned exactly, not ${version}`);
  dependencies[name] = version;
}

await rm(OUT, { recursive: true, force: true });
await mkdir(join(STAGE, 'dist'), { recursive: true });

// One ESM file; node: built-ins and the external packages are imported at run time.
await build({
  entryPoints: [join(ROOT, 'apps/cli/dist/bin.js')],
  outfile: join(STAGE, 'dist/bin.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: Object.keys(dependencies),
  // Deterministic output: no timestamps, sorted input, no source maps with absolute paths.
  legalComments: 'linked',
  banner: {
    // Bundled CommonJS helpers may call require(); give the ESM bundle one.
    js: "import { createRequire as __archwiseCreateRequire } from 'node:module'; const require = __archwiseCreateRequire(import.meta.url);",
  },
  logLevel: 'warning',
});

await cp(join(ROOT, 'apps/web/dist'), join(STAGE, 'web'), { recursive: true });
await cp(join(ROOT, 'LICENSE'), join(STAGE, 'LICENSE'));
// The Studio ships JetBrains Mono (SIL OFL 1.1); its licence travels with it.
await cp(
  join(ROOT, 'apps/web/node_modules/@fontsource/jetbrains-mono/LICENSE'),
  join(STAGE, 'web/FONT-LICENSE-OFL.txt'),
);

const manifest = {
  name: 'archwise',
  version: cli.version,
  description:
    'Local-first architecture discovery and design studio: an evidence-backed graph of your repositories, a Sandbox to propose changes, a deterministic simulator and an offline interviewer.',
  license: 'Apache-2.0',
  type: 'module',
  bin: { archwise: 'dist/bin.js' },
  files: ['dist', 'web', 'LICENSE', 'README.md'],
  engines: root.engines,
  repository: { type: 'git', url: 'git+https://github.com/andrecoliveira/archwise.git' },
  homepage: 'https://github.com/andrecoliveira/archwise#readme',
  bugs: 'https://github.com/andrecoliveira/archwise/issues',
  keywords: ['architecture', 'system-design', 'local-first', 'monorepo', 'graph', 'simulation'],
  dependencies,
};
await writeFile(join(STAGE, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
await writeFile(
  join(STAGE, 'README.md'),
  await readFile(join(ROOT, 'docs/user-readme.md'), 'utf8'),
);

// npm pack writes the tarball; its name is fixed by name and version.
execFileSync(
  process.platform === 'win32' ? 'npm.cmd' : 'npm',
  ['pack', '--pack-destination', OUT],
  {
    cwd: STAGE,
    stdio: ['ignore', 'ignore', 'inherit'],
    shell: process.platform === 'win32',
  },
);
const tarballs = (await readdir(OUT)).filter((name) => name.endsWith('.tgz'));
const sums = [];
for (const name of tarballs.sort()) {
  const digest = createHash('sha256')
    .update(await readFile(join(OUT, name)))
    .digest('hex');
  sums.push(`${digest}  ${name}`);
}
await writeFile(join(OUT, 'SHA256SUMS'), `${sums.join('\n')}\n`);
process.stdout.write(`${sums.join('\n')}\n`);
