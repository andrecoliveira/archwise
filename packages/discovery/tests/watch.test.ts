import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { classifyWatchPath, watchRoots, type WatchEventKind } from '../src/index.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

test('built-in excluded directories are ignored, except a repository HEAD', () => {
  expect(classifyWatchPath('src/a.ts')).toBe('change');
  expect(classifyWatchPath('src\\a.ts')).toBe('change');
  expect(classifyWatchPath(null)).toBe('change');
  expect(classifyWatchPath('node_modules/x/index.js')).toBeNull();
  expect(classifyWatchPath('apps/web/dist/main.js')).toBeNull();
  expect(classifyWatchPath('.git/index')).toBeNull();
  expect(classifyWatchPath('.git/refs/heads/main')).toBeNull();
  expect(classifyWatchPath('.git/HEAD')).toBe('head');
  expect(classifyWatchPath('libs/vendored/.git/HEAD')).toBe('head');
  expect(classifyWatchPath('node_modules/x/.git/HEAD')).toBeNull();
});

test('a real edit is reported and ignored directories stay quiet', async () => {
  const root = mkdtempSync(join(tmpdir(), 'archwise-watch-'));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'node_modules'));
  const seen: WatchEventKind[] = [];
  const watcher = watchRoots([root], {
    onEvent: (event) => seen.push(event.kind),
    onError: () => undefined,
  });
  cleanups.unshift(() => watcher.close());
  // FSEvents may still deliver the directory creations above; start counting after them.
  await new Promise((resolve) => setTimeout(resolve, 500));
  seen.length = 0;
  writeFileSync(join(root, 'node_modules', 'x.js'), 'x');
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(seen).toEqual([]);
  writeFileSync(join(root, 'src', 'a.ts'), 'export {}');
  const deadline = Date.now() + 5000;
  while (seen.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  expect(seen.length).toBeGreaterThan(0);
  expect(new Set(seen)).toEqual(new Set(['change']));
}, 15_000);

test('a watcher error closes that watcher and is reported with its code', () => {
  const listeners: Record<string, (error: NodeJS.ErrnoException) => void> = {};
  let closed = 0;
  const fake = (() => ({
    on: (event: string, listener: (error: NodeJS.ErrnoException) => void) => {
      listeners[event] = listener;
    },
    close: () => {
      closed += 1;
    },
  })) as unknown as typeof import('node:fs').watch;
  const errors: string[] = [];
  watchRoots(['/a'], { onEvent: () => undefined, onError: (e) => errors.push(e.code) }, fake);
  const error = Object.assign(new Error('too many'), { code: 'EMFILE' });
  listeners.error!(error);
  expect(errors).toEqual(['EMFILE']);
  expect(closed).toBe(1);
});
