// Licence policy for what Archwise ships (Phase 11a; threat model F-10): what npm installs with
// the package (checked by release-smoke.mjs) and what is bundled into the Studio (checked when
// pack-release.mjs writes web/THIRD-PARTY-NOTICES.txt).
import { existsSync } from 'node:fs';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** Permissive licences, plus file-level copyleft (MPL-2.0, EPL-2.0) shipped unmodified with notices and a source link. */
export const ALLOWED_LICENSES = new Set([
  'MIT',
  'Apache-2.0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'BlueOak-1.0.0',
  'MPL-2.0',
  'EPL-2.0',
  'CC0-1.0',
  'CC-BY-4.0',
  'OFL-1.1',
  'Unlicense',
]);

/** A package's licence as an SPDX expression; `licenses` arrays are read as alternatives. */
export function licenseOf(pkg) {
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license && typeof pkg.license.type === 'string') return pkg.license.type;
  if (Array.isArray(pkg.licenses)) {
    const types = pkg.licenses
      .map((item) => (typeof item === 'string' ? item : item?.type))
      .filter(Boolean);
    return types.length > 0 ? types.join(' OR ') : null;
  }
  return null;
}

/** True when some alternative of the expression has every part allowed (AND within, OR across). */
export function isAllowed(expression) {
  if (!expression) return false;
  const flat = expression.replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
  return flat
    .split(/ OR /i)
    .some((alternative) =>
      alternative.split(/ AND /i).every((id) => ALLOWED_LICENSES.has(id.trim().replace(/\+$/, ''))),
    );
}

const NOTICE_FILE = /^(licen[cs]e|copying|notice)(\.|$)/i;

/**
 * The production dependency closure of a package directory, following pnpm's layout (each
 * package's dependencies are its siblings in the same node_modules). Skips workspace packages
 * (`@archwise/*`) after walking their own dependencies, and type-only packages.
 */
export async function productionClosure(startDir) {
  const found = new Map();
  const visit = async (dir, manifest) => {
    for (const name of Object.keys({
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
    })) {
      if (name.startsWith('@types/')) continue;
      // The start package resolves from its own node_modules; any other package from the
      // node_modules folder it sits in (one level up, or two for a scoped name).
      const parent =
        manifest === startManifest
          ? join(dir, 'node_modules')
          : manifest.name.startsWith('@')
            ? dirname(dirname(dir))
            : dirname(dir);
      const candidate = join(parent, name);
      if (!existsSync(join(candidate, 'package.json'))) continue; // an optional dependency not installed here
      const real = await realpath(candidate);
      const pkg = JSON.parse(await readFile(join(real, 'package.json'), 'utf8'));
      const key = `${pkg.name}@${pkg.version}`;
      if (found.has(key)) continue;
      if (!pkg.name.startsWith('@archwise/')) found.set(key, { dir: real, pkg });
      await visit(real, pkg);
    }
  };
  const startManifest = JSON.parse(await readFile(join(startDir, 'package.json'), 'utf8'));
  await visit(startDir, startManifest);
  return [...found.values()].sort((a, b) =>
    a.pkg.name < b.pkg.name ? -1 : a.pkg.name > b.pkg.name ? 1 : 0,
  );
}

/** The text of a package's licence and notice files, if it ships any. */
export async function noticeText(dir) {
  const names = (await readdir(dir)).filter((name) => NOTICE_FILE.test(name)).sort();
  const parts = [];
  for (const name of names) parts.push((await readFile(join(dir, name), 'utf8')).trim());
  return parts.join('\n\n');
}
