import { containsHomePath, containsSecretPattern, redactSensitiveText } from '@archwise/domain';

/*
 * Context selection and disclosure (Phase 9b, spec §3, §5): only the categories the user ticks,
 * as plain lines, each redacted and secret-checked, within a character budget. The user sees
 * exactly this text before anything is sent. No source and no code excerpts, ever.
 */

export const DATA_CATEGORIES = [
  'graph',
  'sandbox',
  'simulation',
  'interview',
  'evidence-paths',
] as const;
export type DataCategory = (typeof DATA_CATEGORIES)[number];

export const CATEGORY_LABELS: Readonly<Record<DataCategory, string>> = {
  graph: 'Discovered components and relations (names and kinds)',
  sandbox: 'Your Sandbox proposal and its notes',
  simulation: 'Scenario model results',
  interview: 'Your interview questions and answers',
  'evidence-paths': 'Evidence file paths (relative to the workspace)',
};

export const DEFAULT_CONTEXT_BUDGET = 24_000;
const MAX_ITEMS = 400;
const MAX_LINE = 500;

export interface ContextInput {
  readonly graph?: {
    readonly components: readonly { readonly label: string; readonly kind: string }[];
    readonly relations: readonly {
      readonly from: string;
      readonly to: string;
      readonly kind: string;
    }[];
  };
  readonly sandbox?: {
    readonly components: readonly { readonly label: string; readonly kind: string }[];
    readonly connections: readonly {
      readonly from: string;
      readonly to: string;
      readonly intent: string;
    }[];
    readonly notes: readonly { readonly kind: string; readonly text: string }[];
  };
  readonly simulation?: { readonly lines: readonly string[] };
  readonly interview?: readonly { readonly question: string; readonly answer: string }[];
  readonly evidencePaths?: readonly string[];
}

export interface BuiltContext {
  readonly text: string;
  readonly categories: readonly DataCategory[];
  readonly items: readonly {
    readonly category: DataCategory;
    readonly count: number;
    readonly reason: string;
  }[];
  readonly characters: number;
  readonly tokens: number;
  /** Lines left out: over the budget, or still looking sensitive after redaction. */
  readonly omitted: number;
}

/**
 * One line of data, never markup: no line breaks (no forged headings) and no angle brackets (no
 * forged end of the untrusted block).
 */
const neutralize = (text: string): string =>
  text
    .replace(/[\r\n\u2028\u2029\t\v\f]+/g, ' ')
    .replace(/</g, '‹')
    .replace(/>/g, '›');

const clip = (text: string): string =>
  text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}…` : text;

export function buildContext(
  input: ContextInput,
  categories: readonly DataCategory[],
  budget = DEFAULT_CONTEXT_BUDGET,
): BuiltContext {
  const chosen = DATA_CATEGORIES.filter((category) => categories.includes(category));
  const sections: { category: DataCategory; title: string; lines: string[]; reason: string }[] = [];
  const take = <T>(list: readonly T[] | undefined): readonly T[] =>
    (list ?? []).slice(0, MAX_ITEMS);
  for (const category of chosen) {
    switch (category) {
      case 'graph':
        if (!input.graph) break;
        sections.push({
          category,
          title: 'Discovered components and relations',
          reason: 'what Archwise found in the workspace',
          lines: [
            ...take(input.graph.components).map((c) => `- component ${c.label} (${c.kind})`),
            ...take(input.graph.relations).map((r) => `- ${r.from} ${r.kind} ${r.to}`),
          ],
        });
        break;
      case 'sandbox':
        if (!input.sandbox) break;
        sections.push({
          category,
          title: 'Sandbox proposal',
          reason: 'the design under discussion',
          lines: [
            ...take(input.sandbox.components).map((c) => `- proposed ${c.label} (${c.kind})`),
            ...take(input.sandbox.connections).map((c) => `- ${c.from} → ${c.to} (${c.intent})`),
            ...take(input.sandbox.notes).map((n) => `- ${n.kind}: ${n.text}`),
          ],
        });
        break;
      case 'simulation':
        if (!input.simulation) break;
        sections.push({
          category,
          title: 'Scenario model results (estimates)',
          reason: 'the modeled behaviour of the proposal',
          lines: take(input.simulation.lines).map((line) => `- ${line}`),
        });
        break;
      case 'interview':
        if (!input.interview) break;
        sections.push({
          category,
          title: 'Interview so far',
          reason: 'the practice session',
          lines: take(input.interview).flatMap((turn) => [
            `- Q: ${turn.question}`,
            `  A: ${turn.answer || '(skipped)'}`,
          ]),
        });
        break;
      case 'evidence-paths':
        if (!input.evidencePaths) break;
        sections.push({
          category,
          title: 'Evidence files (workspace-relative)',
          reason: 'where the discovered components were found',
          lines: take(input.evidencePaths).map((path) => `- ${path}`),
        });
        break;
    }
  }
  const out: string[] = [];
  const items: { category: DataCategory; count: number; reason: string }[] = [];
  let size = 0;
  let omitted = 0;
  for (const section of sections) {
    let count = 0;
    const heading = `## ${section.title}`;
    for (const raw of section.lines) {
      const line = neutralize(clip(redactSensitiveText(raw)));
      // Redaction is best effort; what still looks sensitive is dropped, never sent.
      if (containsSecretPattern(line) || containsHomePath(line)) {
        omitted += 1;
        continue;
      }
      const extra = (count === 0 ? heading.length + 1 : 0) + line.length + 1;
      if (size + extra > budget) {
        omitted += 1;
        continue;
      }
      if (count === 0) out.push(heading);
      out.push(line);
      size += extra;
      count += 1;
    }
    if (count > 0) items.push({ category: section.category, count, reason: section.reason });
  }
  const text = out.join('\n');
  return {
    text,
    categories: items.map((item) => item.category),
    items,
    characters: text.length,
    tokens: Math.ceil(text.length / 4),
    omitted,
  };
}
