import type { ArchitectureGraph } from '@archwise/application';

/**
 * Evidence excerpts of the latest scan (ADR 0008). The server never touches the scanned
 * files: the composition root (the CLI) reads them behind opaque ids.
 */
export interface ExcerptSource {
  /** The served graph: the given graph with an `excerptId` on each evidence item it can read. */
  decorate(graph: ArchitectureGraph): ArchitectureGraph;
  /** The excerpt for an id: null when unknown; `available: false` when the file changed. */
  read(id: string): Promise<{ readonly available: boolean; readonly body: unknown } | null>;
}
