import type { PackageFact } from '@archwise/application';

/** The package whose directory is the nearest ancestor of a repository-relative path. */
export function ownerOf(path: string, packages: readonly PackageFact[]): PackageFact | null {
  let best: PackageFact | null = null;
  for (const candidate of packages) {
    const inside = candidate.directory === '' || path.startsWith(`${candidate.directory}/`);
    if (inside && (best === null || candidate.directory.length > best.directory.length)) {
      best = candidate;
    }
  }
  return best;
}
