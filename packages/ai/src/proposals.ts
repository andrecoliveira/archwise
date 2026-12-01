import { isSandboxOperation, type SandboxOperation } from '@archwise/domain';

/*
 * Typed proposals (Phase 9b, spec §3): a model may suggest Sandbox operations in one fenced
 * `archwise-proposals` block. Each is validated as an operation; the Studio then checks that it
 * applies to the current Sandbox, and nothing is applied without the user's Accept.
 */

export const MAX_PROPOSALS = 20;
const FENCE = /```archwise-proposals\s*\n([\s\S]*?)\n```/;

export interface ParsedProposals {
  readonly operations: readonly SandboxOperation[];
  readonly invalid: readonly { readonly index: number; readonly reason: string }[];
  /** The answer without the proposals block, to show as text. */
  readonly prose: string;
}

export function parseProposals(text: string): ParsedProposals {
  const match = FENCE.exec(text);
  if (!match) return { operations: [], invalid: [], prose: text };
  const prose = text.replace(match[0], '').trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[1]!);
  } catch {
    return {
      operations: [],
      invalid: [{ index: -1, reason: 'The proposals block is not valid JSON.' }],
      prose,
    };
  }
  if (!Array.isArray(parsed)) {
    return {
      operations: [],
      invalid: [{ index: -1, reason: 'The proposals block is not a list.' }],
      prose,
    };
  }
  const operations: SandboxOperation[] = [];
  const invalid: { index: number; reason: string }[] = [];
  parsed.forEach((item: unknown, index) => {
    if (index >= MAX_PROPOSALS)
      invalid.push({ index, reason: `Only the first ${MAX_PROPOSALS} proposals are read.` });
    else if (isSandboxOperation(item)) operations.push(item);
    else invalid.push({ index, reason: 'Not a valid Sandbox operation.' });
  });
  return { operations, invalid, prose };
}
