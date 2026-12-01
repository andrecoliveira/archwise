import { isSandboxOperation, type SandboxOperation } from '@archwise/domain';

/** Size limit shared with the Studio's archwise-sandbox import. */
export const MAX_SANDBOX_BYTES = 262_144;

export interface SandboxSummary {
  readonly componentCount: number;
  readonly hasSnapshots: boolean;
}

export type SandboxInspection =
  | { readonly ok: true; readonly summary: SandboxSummary }
  | { readonly ok: false; readonly code: 'too-large' | 'invalid-sandbox' };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Envelope check only. The Studio performs full archwise-sandbox validation before applying a
 * document; the store must merely refuse oversized or non-sandbox payloads.
 */
export function inspectSandboxText(text: string): SandboxInspection {
  if (new TextEncoder().encode(text).byteLength > MAX_SANDBOX_BYTES) {
    return { ok: false, code: 'too-large' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, code: 'invalid-sandbox' };
  }
  if (isObject(parsed) && parsed.format === 'archwise-sandbox' && parsed.version === 2) {
    return inspectHistory(parsed);
  }
  if (
    !isObject(parsed) ||
    parsed.format !== 'archwise-sandbox' ||
    parsed.version !== 1 ||
    !Array.isArray(parsed.nodes) ||
    !isObject(parsed.draft)
  ) {
    return { ok: false, code: 'invalid-sandbox' };
  }
  const draft = parsed.draft;
  return {
    ok: true,
    summary: {
      componentCount: parsed.nodes.length,
      hasSnapshots:
        (draft.savedA !== null && draft.savedA !== undefined) ||
        (draft.savedB !== null && draft.savedB !== undefined),
    },
  };
}

/**
 * A v2 history (Phase 7a): edits of operations and a cursor. An envelope check: the shape of the
 * edits up to the cursor, and the component count there. The redo edits, checkpoints and
 * scenarios are only checked by the Studio, which replays and validates everything against its
 * base before restoring.
 */
function inspectHistory(parsed: Record<string, unknown>): SandboxInspection {
  const edits = parsed.edits;
  const cursor = parsed.cursor;
  if (
    !Array.isArray(edits) ||
    typeof cursor !== 'number' ||
    !Number.isInteger(cursor) ||
    cursor < 0 ||
    cursor > edits.length ||
    !Array.isArray(parsed.checkpoints) ||
    !isObject(parsed.scenarios)
  ) {
    return { ok: false, code: 'invalid-sandbox' };
  }
  const operations: SandboxOperation[] = [];
  for (const edit of edits.slice(0, cursor) as unknown[]) {
    if (!isObject(edit) || !Array.isArray(edit.operations)) {
      return { ok: false, code: 'invalid-sandbox' };
    }
    for (const operation of edit.operations as unknown[]) {
      if (!isSandboxOperation(operation)) return { ok: false, code: 'invalid-sandbox' };
      operations.push(operation);
    }
  }
  const components = new Set<string>();
  for (const operation of operations) {
    if (operation.op === 'add-node') components.add(operation.id);
    else if (operation.op === 'remove-node') components.delete(operation.id);
  }
  const scenarios = parsed.scenarios;
  return {
    ok: true,
    summary: {
      componentCount: components.size,
      hasSnapshots:
        (scenarios.savedA !== null && scenarios.savedA !== undefined) ||
        (scenarios.savedB !== null && scenarios.savedB !== undefined),
    },
  };
}
