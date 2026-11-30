import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { MAX_HEAD_BYTES, parseGitHead, readGitHead } from '../src/index.js';
import { filesystemInventory } from '../src/index.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});
const temp = (): string => {
  const path = mkdtempSync(join(tmpdir(), 'archwise-head-'));
  cleanups.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
};
const withHead = (text: string): string => {
  const root = temp();
  mkdirSync(join(root, '.git'));
  writeFileSync(join(root, '.git', 'HEAD'), text);
  return root;
};

test('parses a branch ref and a detached commit, and nothing else', () => {
  expect(parseGitHead('ref: refs/heads/main\n')).toBe('main');
  expect(parseGitHead('ref: refs/heads/feat/watch-mode\n')).toBe('feat/watch-mode');
  expect(parseGitHead(`${'a1b2c3d4e5'.repeat(4)}\n`)).toBe('detached at a1b2c3d');
  expect(parseGitHead(`${'ab'.repeat(32)}\n`)).toBe('detached at abababa');
  expect(parseGitHead('ref: refs/remotes/origin/main')).toBeNull();
  expect(parseGitHead('hello')).toBeNull();
  expect(parseGitHead('')).toBeNull();
});

test('reads HEAD from a .git directory', async () => {
  expect(await readGitHead(withHead('ref: refs/heads/main\n'))).toBe('main');
});

test('a .git file, no .git, an oversized or a symlinked HEAD give no branch', async () => {
  const worktree = temp();
  writeFileSync(join(worktree, '.git'), 'gitdir: /elsewhere/.git/worktrees/x\n');
  expect(await readGitHead(worktree)).toBeNull();
  expect(await readGitHead(temp())).toBeNull();
  expect(await readGitHead(withHead(`ref: refs/heads/${'x'.repeat(MAX_HEAD_BYTES)}`))).toBeNull();
  const linked = temp();
  mkdirSync(join(linked, '.git'));
  const target = join(temp(), 'HEAD');
  writeFileSync(target, 'ref: refs/heads/main\n');
  try {
    symlinkSync(target, join(linked, '.git', 'HEAD'));
  } catch {
    return; // Symlinks need privileges on some Windows runners.
  }
  expect(await readGitHead(linked)).toBeNull();
});

test('the inventory reports each repository branch', async () => {
  const root = withHead('ref: refs/heads/main\n');
  writeFileSync(join(root, 'package.json'), '{"name":"shop"}');
  mkdirSync(join(root, 'vendor-lib', '.git'), { recursive: true });
  writeFileSync(join(root, 'vendor-lib', '.git', 'HEAD'), `${'f'.repeat(40)}\n`);
  writeFileSync(join(root, 'vendor-lib', 'package.json'), '{"name":"lib"}');
  const result = await filesystemInventory.inspect({ roots: [{ path: root }], knownHomes: [] });
  expect(result.repositories.map((r) => [r.path, r.branch])).toEqual([
    ['', 'main'],
    ['vendor-lib', 'detached at fffffff'],
  ]);
});
