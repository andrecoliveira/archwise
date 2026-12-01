import { Buffer } from 'node:buffer';
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';

/*
 * The checked-out branch, read from `.git/HEAD` (spec 2026-11-30 §7). Archwise never runs
 * `git`. Only a `.git` directory counts: a worktree or submodule (a `.git` file) has no branch
 * here, and neither has a symlinked, oversized or unreadable HEAD.
 */

/** HEAD is one short line; anything larger is not a HEAD file. */
export const MAX_HEAD_BYTES = 1024;

/** `main`, `detached at 1a2b3c4`, or null when the text is not a HEAD. */
export function parseGitHead(text: string): string | null {
  const line = text.trim();
  const ref = /^ref: refs\/heads\/(\S+)$/.exec(line);
  if (ref) return ref[1]!;
  if (/^[0-9a-f]{40}$/.test(line) || /^[0-9a-f]{64}$/.test(line)) {
    return `detached at ${line.slice(0, 7)}`;
  }
  return null;
}

/** The branch of the repository at `directory`, or null. Read-only; never follows symlinks. */
export async function readGitHead(directory: string): Promise<string | null> {
  try {
    const git = await lstat(join(directory, '.git'));
    if (!git.isDirectory()) return null;
    const path = join(directory, '.git', 'HEAD');
    const info = await lstat(path);
    if (!info.isFile() || info.size > MAX_HEAD_BYTES) return null;
    // O_NOFOLLOW closes the gap between the check above and the open (absent on Windows).
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const buffer = Buffer.alloc(MAX_HEAD_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > MAX_HEAD_BYTES) return null;
      return parseGitHead(buffer.subarray(0, bytesRead).toString('utf8'));
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}
