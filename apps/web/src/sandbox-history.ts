import {
  EMPTY_SANDBOX_STATE,
  containsHomePath,
  containsSecretPattern,
  SANDBOX_LIMITS,
  applyOperation,
  diffStates,
  isSandboxOperation,
  replay,
  type SandboxBase,
  type SandboxOperation,
  type SandboxState,
} from '@archwise/domain';
import type { Graph } from './graph-types.js';
import {
  parseSandboxDocument,
  type SandboxDocument,
  type SimulationDraft,
} from './sandbox-persistence.js';
import type { ScenarioSnapshot } from './scenario-comparison.js';
import { readSettings, type SimulationSettings } from './scenario-adapter.js';
import { parseInterview, type InterviewState } from '@archwise/interviewer';

/** A saved interview that no longer reads is dropped; the Sandbox itself still opens. */
function interviewOf(value: unknown): { interview?: InterviewState } {
  const interview = value === undefined ? null : parseInterview(value);
  if (!interview) return {};
  // An answer that slipped past the panel's check (a crafted file) is blanked, never kept: it
  // would otherwise block every later export of the whole Sandbox.
  const answers = Object.fromEntries(
    Object.entries(interview.answers).map(([id, text]) => [
      id,
      containsSecretPattern(text) || containsHomePath(text) ? '' : text,
    ]),
  );
  return { interview: { ...interview, answers } };
}

/*
 * The Sandbox as an operation log (Phase 7a, spec 2026-11-30 sandbox §4–§5). The canvas keeps
 * a working v1-shaped document; each change is recorded as the operations between the previous
 * state and the new one, grouped as one edit. The state is always the replay of the log up to
 * the cursor, so undo and redo move the cursor and checkpoints name a position.
 */

export interface SandboxEdit {
  readonly operations: readonly SandboxOperation[];
}

export interface Checkpoint {
  readonly name: string;
  /** Number of edits included. */
  readonly at: number;
}

export interface SandboxHistory {
  readonly format: 'archwise-sandbox';
  readonly version: 2;
  readonly projectSignature: string;
  readonly edits: readonly SandboxEdit[];
  /** Edits applied: the state is the replay of `edits.slice(0, cursor)`. */
  readonly cursor: number;
  readonly checkpoints: readonly Checkpoint[];
  readonly scenarios: {
    readonly savedA: ScenarioSnapshot | null;
    readonly savedB: ScenarioSnapshot | null;
  };
  /** Simulation-only inputs and provenance (Phase 8b): saved and exported, not undone. */
  readonly simulation?: SimulationSettings;
  /** The offline interview (Phase 9a): saved and exported with the Sandbox, not undone. */
  readonly interview?: InterviewState;
}

const MAX_CHECKPOINTS = 50;
const MAX_CHECKPOINT_NAME = 80;

export const baseOf = (graph: Graph): SandboxBase => ({
  nodes: graph.nodes.map((node) => ({ id: node.id, label: node.label })),
  edges: graph.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target })),
});

/** The domain state of a v1-shaped document (its simulation inputs become assumptions). */
export function stateFromDocument(document: SandboxDocument): SandboxState {
  const d = document.draft;
  return {
    ...EMPTY_SANDBOX_STATE,
    nodes: document.nodes.map((node) => ({
      id: node.id,
      label: node.label,
      kind: node.kind,
      ...(node.preset === undefined || node.preset === '' ? {} : { preset: node.preset }),
      x: node.x,
      y: node.y,
    })),
    links: document.connections.map((link) => ({
      source: link.source,
      target: link.target,
      intent: link.intent ?? 'REQ',
    })),
    assumptions: {
      inputRps: d.inputRps,
      preferredEntryId: d.preferredEntryId,
      capacity: { ...d.capacities },
      replicas: { ...d.replicas },
      latency: { ...d.latencies },
      hitRate: { ...d.hitRates },
      failed: Object.fromEntries(Object.entries(d.failed).filter(([, value]) => value)),
    },
  };
}

/** The v1-shaped document the canvas restores from a state. */
export function documentFromState(
  state: SandboxState,
  signature: string,
  scenarios: SandboxHistory['scenarios'],
): SandboxDocument {
  const a = state.assumptions;
  const draft: SimulationDraft = {
    inputRps: a.inputRps,
    preferredEntryId: a.preferredEntryId,
    capacities: { ...a.capacity },
    replicas: { ...a.replicas },
    latencies: { ...a.latency },
    hitRates: { ...a.hitRate },
    failed: { ...a.failed },
    savedA: scenarios.savedA,
    savedB: scenarios.savedB,
  };
  return {
    format: 'archwise-sandbox',
    version: 1,
    projectSignature: signature,
    nodes: state.nodes.map((node) => ({ ...node })),
    connections: state.links.map((link) => ({ ...link })),
    draft,
  };
}

export const emptyHistory = (signature: string): SandboxHistory => ({
  format: 'archwise-sandbox',
  version: 2,
  projectSignature: signature,
  edits: [],
  cursor: 0,
  checkpoints: [],
  scenarios: { savedA: null, savedB: null },
});

const flatten = (edits: readonly SandboxEdit[]): SandboxOperation[] =>
  edits.flatMap((edit) => edit.operations);

/** The state at the cursor; throws when the log does not replay (never for a parsed history). */
export function currentState(history: SandboxHistory, base: SandboxBase): SandboxState {
  const result = replay(base, flatten(history.edits.slice(0, history.cursor)));
  if (!result.ok) throw new Error(`Sandbox history operation ${result.index + 1} is invalid.`);
  return result.state;
}

/** Histories stay well under the store's 256 KiB Sandbox limit, as compact JSON. */
export const HISTORY_BYTE_BUDGET = 200 * 1024;

export type RecordOutcome =
  | { readonly ok: true; readonly history: SandboxHistory; readonly compacted: boolean }
  | { readonly ok: false; readonly message: string };

const REFUSALS: Readonly<Record<string, string>> = {
  'invalid-label':
    'Use 1 to 80 characters for a proposed name (256 when renaming a discovered component, 1,000 for a note), without control characters.',
  'secret-pattern': 'That text looks like a credential, so it was not saved.',
  limit: 'The Sandbox is at its size limit (100 components, 300 connections).',
};

/**
 * Records the change to the canvas state `canvas` as one edit, and drops the redo tail. The
 * proposal parts the canvas does not hold (removed and renamed discovered elements, and
 * annotations) carry over from the current state. Every new operation is validated: a change
 * the log refuses is reported, never stored. A history over the operation limit or the byte
 * budget merges its older steps into one, so saving never stops.
 */
export function record(
  history: SandboxHistory,
  base: SandboxBase,
  canvas: SandboxState,
): RecordOutcome {
  const current = currentState(history, base);
  const kept = new Set(canvas.nodes.map((node) => node.id));
  const next: SandboxState = {
    ...canvas,
    removed: current.removed,
    relabelled: current.relabelled,
    annotations: current.annotations.filter(
      (note) =>
        note.target === null || !note.target.startsWith('sandbox-') || kept.has(note.target),
    ),
  };
  return appendEdit(history, base, current, diffStates(current, next));
}

/**
 * Applies operations the user chose directly (mark removed, rename, annotate: Phase 7b) as one
 * edit, with the same validation and compaction as a canvas change.
 */
export function applyOperations(
  history: SandboxHistory,
  base: SandboxBase,
  operations: readonly SandboxOperation[],
): RecordOutcome {
  return appendEdit(history, base, currentState(history, base), operations);
}

function appendEdit(
  history: SandboxHistory,
  base: SandboxBase,
  current: SandboxState,
  operations: readonly SandboxOperation[],
): RecordOutcome {
  if (operations.length === 0) return { ok: true, history, compacted: false };
  let probe = current;
  for (const operation of operations) {
    const applied = applyOperation(probe, operation, base);
    if (!applied.ok) {
      return {
        ok: false,
        message: REFUSALS[applied.issue] ?? 'That change is not valid in the Sandbox.',
      };
    }
    probe = applied.state;
  }
  const keptEdits = history.edits.slice(0, history.cursor);
  let result: SandboxHistory = {
    ...history,
    edits: [...keptEdits, { operations }],
    cursor: keptEdits.length + 1,
    checkpoints: history.checkpoints.filter((checkpoint) => checkpoint.at <= keptEdits.length),
  };
  const tooBig = (candidate: SandboxHistory): boolean =>
    flatten(candidate.edits).length > SANDBOX_LIMITS.operations ||
    new TextEncoder().encode(serializeHistory(candidate)).length > HISTORY_BYTE_BUDGET;
  if (!tooBig(result)) return { ok: true, history: result, compacted: false };
  // Merge everything before this change into one step; checkpoints inside it are gone.
  const merged = diffStates(EMPTY_SANDBOX_STATE, current);
  result = {
    ...history,
    edits: [...(merged.length > 0 ? [{ operations: merged }] : []), { operations }],
    cursor: merged.length > 0 ? 2 : 1,
    checkpoints: [],
  };
  return { ok: true, history: result, compacted: true };
}

export const canUndo = (history: SandboxHistory): boolean => history.cursor > 0;
export const canRedo = (history: SandboxHistory): boolean => history.cursor < history.edits.length;

export const undo = (history: SandboxHistory): SandboxHistory =>
  canUndo(history) ? { ...history, cursor: history.cursor - 1 } : history;
export const redo = (history: SandboxHistory): SandboxHistory =>
  canRedo(history) ? { ...history, cursor: history.cursor + 1 } : history;

/** Names the current position; a name already used moves to it. */
export function saveCheckpoint(history: SandboxHistory, name: string): SandboxHistory {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_CHECKPOINT_NAME) {
    throw new Error('A checkpoint name has 1 to 80 characters.');
  }
  const others = history.checkpoints.filter((checkpoint) => checkpoint.name !== trimmed);
  if (others.length >= MAX_CHECKPOINTS) throw new Error('At most 50 checkpoints.');
  return {
    ...history,
    checkpoints: [...others, { name: trimmed, at: history.cursor }].sort(
      (a, b) => a.at - b.at || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    ),
  };
}

export const jumpTo = (history: SandboxHistory, at: number): SandboxHistory =>
  at >= 0 && at <= history.edits.length ? { ...history, cursor: at } : history;

function validProposedLabel(label: string): boolean {
  const probe = replay({ nodes: [], edges: [] }, [
    { op: 'add-node', id: 'sandbox-1', label, kind: 'service', x: 0, y: 0 },
  ]);
  return probe.ok;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Reads a saved or imported Sandbox: v2 (the log, replayed and checked) or v1 (migrated into a
 * one-edit log). The state at the cursor also passes every v1 check: the catalog, the replica
 * rules and the deterministic simulation.
 */
export function parseSandboxText(
  text: string,
  signature: string,
  base: SandboxBase,
): SandboxHistory {
  if (new TextEncoder().encode(text).length > 256 * 1024) {
    throw new Error('Sandbox JSON exceeds the 256 KiB import limit.');
  }
  let input: unknown;
  try {
    input = JSON.parse(text) as unknown;
  } catch {
    throw new Error('Sandbox file is not valid JSON.');
  }
  if (isRecord(input) && input.version === 1) {
    const v1 = parseSandboxDocument(text, signature);
    const state = stateFromDocument(v1);
    // v1 accepted names the log refuses (empty, control characters, credential-like): such a
    // node keeps its place under a neutral name, so an old session always opens.
    const operations = diffStates(EMPTY_SANDBOX_STATE, {
      ...state,
      nodes: state.nodes.map((node) =>
        validProposedLabel(node.label) ? node : { ...node, label: `Component ${node.id.slice(8)}` },
      ),
    });
    const migrated = replay(base, operations);
    if (!migrated.ok) throw new Error('This Sandbox could not be migrated to the history format.');
    return {
      ...emptyHistory(signature),
      edits: operations.length === 0 ? [] : [{ operations }],
      cursor: operations.length === 0 ? 0 : 1,
      scenarios: { savedA: v1.draft.savedA, savedB: v1.draft.savedB },
    };
  }
  if (!isRecord(input) || input.format !== 'archwise-sandbox' || input.version !== 2) {
    throw new Error('Unsupported Sandbox file format or version.');
  }
  if (input.projectSignature !== signature) {
    throw new Error('Sandbox belongs to a different discovered project.');
  }
  const edits = input.edits;
  if (
    !Array.isArray(edits) ||
    !edits.every(
      (edit) =>
        isRecord(edit) &&
        Array.isArray(edit.operations) &&
        edit.operations.length > 0 &&
        edit.operations.every(isSandboxOperation),
    )
  ) {
    throw new Error('Invalid Sandbox history.');
  }
  const typed = edits as SandboxEdit[];
  const cursor = input.cursor;
  if (
    typeof cursor !== 'number' ||
    !Number.isInteger(cursor) ||
    cursor < 0 ||
    cursor > typed.length
  ) {
    throw new Error('Invalid Sandbox history position.');
  }
  const all = replay(base, flatten(typed));
  if (!all.ok) throw new Error(`Sandbox history operation ${all.index + 1} is invalid.`);
  const checkpoints = input.checkpoints;
  if (
    !Array.isArray(checkpoints) ||
    checkpoints.length > MAX_CHECKPOINTS ||
    !checkpoints.every(
      (item) =>
        isRecord(item) &&
        typeof item.name === 'string' &&
        item.name.trim().length > 0 &&
        item.name.length <= MAX_CHECKPOINT_NAME &&
        typeof item.at === 'number' &&
        Number.isInteger(item.at) &&
        item.at >= 0 &&
        item.at <= typed.length,
    )
  ) {
    throw new Error('Invalid Sandbox checkpoints.');
  }
  const scenarios = isRecord(input.scenarios) ? input.scenarios : null;
  if (scenarios === null) throw new Error('Invalid Sandbox scenarios.');
  const history: SandboxHistory = {
    ...emptyHistory(signature),
    edits: typed,
    cursor,
    checkpoints: (checkpoints as Checkpoint[]).map(({ name, at }) => ({ name, at })),
    scenarios: { savedA: null, savedB: null },
  };
  // The v1 checks (snapshots included) run on the state at the cursor.
  const doc = documentFromState(currentState(history, base), signature, {
    savedA: (scenarios.savedA ?? null) as ScenarioSnapshot | null,
    savedB: (scenarios.savedB ?? null) as ScenarioSnapshot | null,
  });
  const checked = parseSandboxDocument(JSON.stringify(doc), signature);
  return {
    ...history,
    scenarios: { savedA: checked.draft.savedA, savedB: checked.draft.savedB },
    ...(input.simulation === undefined ? {} : { simulation: readSettings(input.simulation) }),
    ...interviewOf(input.interview),
  };
}

export const serializeHistory = (history: SandboxHistory): string => JSON.stringify(history);

/** The operations of the history up to its cursor, in order (what a rebase replays). */
export const operationsAt = (history: SandboxHistory): SandboxOperation[] =>
  flatten(history.edits.slice(0, history.cursor));

/** JSON with object keys sorted, so a checksum never depends on property order. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The export (Phase 7d): the history, marked as a proposal, naming its base revision, with a
 * sha256 checksum of everything else. Refused when it would carry a home path or a credential.
 */
export async function exportSandbox(
  history: SandboxHistory,
  baseRevisionId: string | null,
): Promise<string> {
  const body = { ...history, status: 'proposal' as const, baseRevisionId };
  const canonical = canonicalJson(body);
  if (containsHomePath(canonical) || containsSecretPattern(canonical)) {
    throw new Error('This Sandbox mentions a home folder or a credential, so it was not exported.');
  }
  return JSON.stringify({ ...body, checksum: `sha256:${await sha256Hex(canonical)}` });
}

/** Checks an imported file's checksum when it has one (exports do; autosaved histories do not). */
export async function verifySandboxText(text: string): Promise<void> {
  let input: unknown;
  try {
    input = JSON.parse(text) as unknown;
  } catch {
    throw new Error('Sandbox file is not valid JSON.');
  }
  if (!isRecord(input)) return;
  // An export is marked as a proposal with a base: it must carry its checksum (an autosaved
  // history or a v1 file has neither). This guards against accidental edits, not forgery.
  if (input.checksum === undefined) {
    if (input.status === 'proposal' || input.baseRevisionId !== undefined) {
      throw new Error('This exported Sandbox has lost its checksum, so it cannot be trusted.');
    }
    return;
  }
  const { checksum, ...rest } = input;
  if (
    typeof checksum !== 'string' ||
    checksum !== `sha256:${await sha256Hex(canonicalJson(rest))}`
  ) {
    throw new Error('The Sandbox file was changed after it was exported (checksum mismatch).');
  }
}
