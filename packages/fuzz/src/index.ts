/*
 * A seeded fuzz harness (Phase 10a, spec 2026-12-01 hardening §2): no dependencies, deterministic,
 * replayable. A failing case reports its seed; rerun it with ARCHWISE_FUZZ_SEED.
 */

export interface Random {
  /** A float in [0, 1). */
  next(): number;
  int(max: number): number;
  pick<T>(items: readonly T[]): T;
  chance(p: number): boolean;
}

/** mulberry32: small, fast and good enough to explore inputs. */
export function seeded(seed: number): Random {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (max) => Math.floor(next() * max),
    pick: (items) => items[Math.floor(next() * items.length)]!,
    chance: (p) => next() < p,
  };
}

/** How many cases each target runs: `ARCHWISE_FUZZ_RUNS`, default 150. */
export function fuzzRuns(fallback = 150): number {
  const value = Number(process.env.ARCHWISE_FUZZ_RUNS);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** The seeds to run: one fixed seed when `ARCHWISE_FUZZ_SEED` is set, else 1..runs. */
export function fuzzSeeds(runs = fuzzRuns()): number[] {
  const fixed = Number(process.env.ARCHWISE_FUZZ_SEED);
  if (Number.isInteger(fixed) && fixed > 0) return [fixed];
  return Array.from({ length: runs }, (_, i) => i + 1);
}

const HAZARDS = [
  '\u0000',
  '\u202e',
  '\ud800',
  '\uffff',
  '\r\n',
  '\t',
  '"',
  "'",
  '\\',
  '{',
  '}',
  '[',
  ']',
  ':',
  '- ',
  '---\n',
  '&anchor ',
  '*anchor',
  '<<: *a\n',
  '!!binary ',
  '${',
  '`',
  '/*',
  '*/',
  '//',
  '#',
  '..',
  '/../../',
  'C:\\',
  '~/',
  'é',
  '😀',
  '\u00a0',
  'null',
  'true',
  '1e309',
  '-0',
  '0x10',
  '__proto__',
  'constructor',
];

/** Applies 1–8 random mutations to a text. */
export function mutate(random: Random, text: string): string {
  let out = text;
  const steps = 1 + random.int(8);
  for (let i = 0; i < steps; i += 1) {
    const at = random.int(out.length + 1);
    switch (random.int(8)) {
      case 0: // delete a span
        out = out.slice(0, at) + out.slice(at + random.int(32));
        break;
      case 1: // insert a hazard
        out = out.slice(0, at) + random.pick(HAZARDS) + out.slice(at);
        break;
      case 2: // flip a character
        out = out.slice(0, at) + String.fromCharCode(random.int(0x3000)) + out.slice(at + 1);
        break;
      case 3: // truncate
        out = out.slice(0, at);
        break;
      case 4: // duplicate a span
        out =
          out.slice(0, at) +
          out.slice(at, at + random.int(200)).repeat(1 + random.int(4)) +
          out.slice(at);
        break;
      case 5: // deep nesting
        out = out.slice(0, at) + '['.repeat(random.int(2000)) + out.slice(at);
        break;
      case 6: // a very long line
        out = out.slice(0, at) + 'x'.repeat(random.int(200_000)) + out.slice(at);
        break;
      default: // indentation shift
        out = out.replace(/\n/g, random.chance(0.5) ? '\n ' : '\n\t');
    }
  }
  return out;
}

/** A random JSON-compatible value, up to `depth` levels deep. */
export function jsonValue(random: Random, depth = 4): unknown {
  const kind = depth <= 0 ? random.int(5) : random.int(7);
  switch (kind) {
    case 0:
      return null;
    case 1:
      return random.chance(0.5);
    case 2:
      return random.pick([0, -1, 1.5, 1e308, -1e308, Number.MAX_SAFE_INTEGER, 2 ** 53 + 1, 42]);
    case 3:
      return random.pick(['', 'a', ...HAZARDS, 'x'.repeat(random.int(5000))]);
    case 4:
      return random.pick([
        'sandbox-1',
        'note-1',
        'package:a/package.json',
        'archwise-sandbox',
        'service',
      ]);
    case 5:
      return Array.from({ length: random.int(6) }, () => jsonValue(random, depth - 1));
    default: {
      const keys = [
        'id',
        'op',
        'type',
        'label',
        'kind',
        'version',
        'format',
        'nodes',
        'edges',
        'source',
        'target',
        'value',
        '__proto__',
        'constructor',
        'text',
      ];
      return Object.fromEntries(
        Array.from({ length: random.int(6) }, () => [
          random.pick(keys),
          jsonValue(random, depth - 1),
        ]),
      );
    }
  }
}

/** Mutates a parsed JSON value structurally: drop, replace or add one field somewhere. */
export function mutateJson(random: Random, value: unknown): unknown {
  if (Array.isArray(value)) {
    const list = value as unknown[];
    if (list.length === 0 || random.chance(0.2)) return [...list, jsonValue(random, 2)];
    const index = random.int(list.length);
    const copy = [...list];
    if (random.chance(0.2)) copy.splice(index, 1);
    else copy[index] = mutateJson(random, copy[index]);
    return copy;
  }
  if (value !== null && typeof value === 'object') {
    const entries: [string, unknown][] = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0 || random.chance(0.15))
      return { ...value, [random.pick(['extra', 'version', 'id'])]: jsonValue(random, 2) };
    const [key, inner] = random.pick(entries);
    const copy: Record<string, unknown> = { ...value };
    if (random.chance(0.2)) delete copy[key];
    else copy[key] = random.chance(0.3) ? jsonValue(random, 2) : mutateJson(random, inner);
    return copy;
  }
  return random.chance(0.5) ? jsonValue(random, 1) : value;
}
