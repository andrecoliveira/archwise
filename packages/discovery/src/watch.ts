import { watch, type FSWatcher } from 'node:fs';
import { BUILTIN_EXCLUSIONS } from './walker.js';

/*
 * Change triggers for watch mode (spec 2026-11-30 §6). One recursive watcher per user root
 * reports root-relative paths; it reads no file. Events under built-in excluded directories are
 * dropped, except a repository's `.git/HEAD`, which signals a branch switch.
 */

export type WatchEventKind = 'change' | 'head';

/** What an event at a root-relative path means, or null when it is ignored. */
export function classifyWatchPath(relativePath: string | null): WatchEventKind | null {
  // Some platforms omit the name; the rescan decides what changed.
  if (relativePath === null || relativePath === '') return 'change';
  const segments = relativePath.split(/[\\/]/);
  const last = segments.length - 1;
  if (segments[last] === 'HEAD' && segments[last - 1] === '.git') {
    const above = segments.slice(0, last - 1);
    return above.some((segment) => BUILTIN_EXCLUSIONS.has(segment)) ? null : 'head';
  }
  return segments.some((segment) => BUILTIN_EXCLUSIONS.has(segment)) ? null : 'change';
}

export interface WatchHandlers {
  readonly onEvent: (event: { readonly root: number; readonly kind: WatchEventKind }) => void;
  /** The watcher of a root failed (too many files, a removed root); it is closed. */
  readonly onError: (error: { readonly root: number; readonly code: string }) => void;
}

export interface RootWatcher {
  close(): void;
}

/** Starts one recursive watcher per root; throws when a root cannot be watched at all. */
export function watchRoots(
  roots: readonly string[],
  handlers: WatchHandlers,
  open: typeof watch = watch,
): RootWatcher {
  const watchers: FSWatcher[] = [];
  const close = (): void => {
    for (const watcher of watchers.splice(0)) watcher.close();
  };
  try {
    roots.forEach((root, index) => {
      const watcher = open(root, { recursive: true, persistent: false }, (_type, name) => {
        const kind = classifyWatchPath(name === null ? null : String(name));
        if (kind !== null) handlers.onEvent({ root: index, kind });
      });
      watcher.on('error', (error: NodeJS.ErrnoException) => {
        watcher.close();
        handlers.onError({ root: index, code: error.code ?? 'EWATCH' });
      });
      watchers.push(watcher);
    });
  } catch (error) {
    close();
    throw error;
  }
  return { close };
}
