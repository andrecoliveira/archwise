import { isSandboxOperation, type SandboxOperation } from '@archwise/domain';

/*
 * Typed proposals (Phase 9b, spec §3): a model may suggest Sandbox operations in one fenced
 * `archwise-proposals` block. Each is validated as an operation; the Studio then checks that it
 * applies to the current Sandbox, and nothing is applied without the user's Accept.
 */

export const MAX_PROPOSALS = 20;
const OPEN = '```archwise-proposals';
const CLOSE = '\n```';

/** Finds the block with plain index scans: linear in the answer, whatever it holds. */
function findBlock(text: string): { readonly whole: string; readonly body: string } | null {
  const start = text.indexOf(OPEN);
  if (start < 0) return null;
  const newline = text.indexOf('\n', start + OPEN.length);
  if (newline < 0 || text.slice(start + OPEN.length, newline).trim() !== '') return null;
  const end = text.indexOf(CLOSE, newline);
  if (end < 0) return null;
  return { whole: text.slice(start, end + CLOSE.length), body: text.slice(newline + 1, end) };
}

export interface ParsedProposals {
  readonly operations: readonly SandboxOperation[];
  readonly invalid: readonly { readonly index: number; readonly reason: string }[];
  /** The answer without the proposals block, to show as text. */
  readonly prose: string;
}

export function parseProposals(text: string): ParsedProposals {
  const block = findBlock(text);
  if (!block) return { operations: [], invalid: [], prose: text };
  const prose = text.replace(block.whole, '').trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(block.body);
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
