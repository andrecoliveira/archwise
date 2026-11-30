import { maskImageReference } from '@archwise/domain';
import type {
  Analyzer,
  AnalyzerCount,
  AnalyzerInput,
  AnalyzerOutput,
  CoverageGap,
  Fact,
  FactEvidence,
} from '@archwise/application';
import { basenamePosix, dirnamePosix } from './paths.js';

interface Stage {
  readonly base: string;
  readonly name: string | null;
  readonly line: number;
  readonly ports: number[];
  dynamicPorts: number;
}

export interface ParsedDockerfile {
  /** The final stage's base image, followed back through stage names. */
  readonly image: string;
  /** Line of the final stage's `FROM`. */
  readonly line: number;
  /** Literal ports of the final stage and the stages it builds on, ascending. */
  readonly ports: number[];
  readonly dynamicPorts: number;
}

const HEREDOC_INSTRUCTIONS: ReadonlySet<string> = new Set(['RUN', 'COPY', 'ADD']);
const HEREDOC = /<<-?\s*(["']?)([A-Za-z_][A-Za-z0-9_]*)\1/g;

/** The text with quoted parts blanked, in one linear pass (no backtracking regex). */
function unquoted(text: string): string {
  let result = '';
  let quote: string | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quote === null) {
      if (char === '"' || char === "'") quote = char;
      else result += char;
    } else if (char === '\\' && quote === '"') {
      index += 1;
    } else if (char === quote) {
      quote = null;
      result += ' ';
    }
  }
  return result;
}

/** Heredoc terminators an instruction opens, in order; quoted text never opens one. */
function heredocs(instruction: string): string[] {
  const keyword = instruction.split(/\s+/, 1)[0]!.toUpperCase();
  if (!HEREDOC_INSTRUCTIONS.has(keyword)) return [];
  return [...unquoted(instruction).matchAll(HEREDOC)].map((match) => match[2]!);
}

/**
 * Logical instructions with their first line: continuations joined (with the `# escape=`
 * parser directive's character), comments and heredoc bodies dropped.
 */
function instructions(text: string): { line: number; text: string }[] {
  const lines = text.split(/\r?\n/);
  // Parser directives come first, before any instruction or other comment.
  let escape = '\\';
  for (const line of lines) {
    const directive = /^#\s*([a-z]+)\s*=\s*(\S+)\s*$/i.exec(line.trim());
    if (directive === null) break;
    if (
      directive[1]!.toLowerCase() === 'escape' &&
      (directive[2] === '`' || directive[2] === '\\')
    ) {
      escape = directive[2]!;
    }
  }
  const result: { line: number; text: string }[] = [];
  const pending: string[] = [];
  // The instruction being joined across continuations; line 0 when there is none.
  let pendingLine = 0;
  let pendingText = '';
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!;
    if (pending.length > 0) {
      if (raw.trim() === pending[0]) pending.shift();
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed.startsWith('#') || (pendingLine === 0 && trimmed === '')) continue;
    const continued = trimmed.endsWith(escape);
    const part = continued ? trimmed.slice(0, -1) : trimmed;
    if (pendingLine === 0) {
      pendingLine = index + 1;
      pendingText = part;
    } else {
      pendingText = `${pendingText} ${part}`;
    }
    if (continued) continue;
    result.push({ line: pendingLine, text: pendingText });
    pending.push(...heredocs(pendingText));
    pendingLine = 0;
  }
  if (pendingLine !== 0) result.push({ line: pendingLine, text: pendingText });
  return result;
}

/**
 * Reads only `FROM` and `EXPOSE` (spec 2026-11-30 §5.1). Nothing else is kept, and `ARG`
 * substitution is never evaluated. Null when the file has no `FROM`.
 */
export function parseDockerfile(text: string): ParsedDockerfile | null {
  const stages: Stage[] = [];
  for (const instruction of instructions(text)) {
    const [keyword = '', ...words] = instruction.text.split(/\s+/);
    const upper = keyword.toUpperCase();
    if (upper === 'FROM') {
      const args = words.filter((word) => !word.startsWith('--'));
      const base = args[0];
      if (base === undefined) continue;
      const as = args.findIndex((word) => word.toUpperCase() === 'AS');
      stages.push({
        base,
        name: as !== -1 && args[as + 1] ? args[as + 1]!.toLowerCase() : null,
        line: instruction.line,
        ports: [],
        dynamicPorts: 0,
      });
    } else if (upper === 'EXPOSE' && stages.length > 0) {
      const stage = stages[stages.length - 1]!;
      for (const word of words) {
        const port = /^(\d{1,5})(?:\/(?:tcp|udp))?$/i.exec(word);
        const value = port === null ? NaN : Number(port[1]);
        if (Number.isInteger(value) && value > 0 && value <= 65535) stage.ports.push(value);
        else stage.dynamicPorts += 1;
      }
    }
  }
  const final = stages[stages.length - 1];
  if (final === undefined) return null;
  // Follow the final stage back through stage names; each step goes to an earlier stage.
  const ports = new Set<number>();
  let dynamicPorts = 0;
  let stage: Stage | undefined = final;
  let index = stages.length - 1;
  while (stage !== undefined) {
    for (const port of stage.ports) ports.add(port);
    dynamicPorts += stage.dynamicPorts;
    const base = stage.base.toLowerCase();
    let earlier = index - 1;
    while (earlier >= 0 && stages[earlier]!.name !== base) earlier -= 1;
    if (earlier === -1) break;
    index = earlier;
    stage = stages[earlier];
  }
  return {
    image: stage!.base,
    line: final.line,
    ports: [...ports].sort((a, b) => a - b),
    dynamicPorts,
  };
}

/**
 * Dockerfiles as data (spec 2026-11-30 §5.1): the final stage's base image and its exposed
 * ports. A Dockerfile belongs to the package in its own directory, which it makes a deployable
 * service; a workspace root keeps its role. `ENV`, `ARG`, `RUN`, `COPY`, `CMD` and labels are
 * never stored.
 */
export const dockerfile: Analyzer = Object.freeze({
  descriptor: Object.freeze({
    id: 'dockerfile',
    version: '1.0.0',
    inputs: Object.freeze({
      fileNames: ['*.Dockerfile', 'Containerfile', 'Dockerfile', 'Dockerfile.*'],
      extensions: [],
    }),
    budget: Object.freeze({ timeMs: 3000, maxFiles: 500 }),
  }),
  analyze(input: AnalyzerInput): AnalyzerOutput {
    const facts: Fact[] = [];
    const gaps: CoverageGap[] = [];
    const dynamic = new Map<string, number>();
    const byDirectory = new Map(input.packages.map((pkg) => [pkg.directory, pkg]));
    for (const file of input.files) {
      const owner = byDirectory.get(dirnamePosix(file.path));
      const parsed = parseDockerfile(file.text);
      if (parsed === null) {
        gaps.push({ path: file.path, reason: 'invalid-syntax' });
        continue;
      }
      if (owner === undefined) {
        gaps.push({ path: file.path, reason: 'unmatched-build-context' });
        continue;
      }
      const image = maskImageReference(parsed.image);
      const evidence: FactEvidence[] = [
        { path: file.path, lines: { start: parsed.line, end: parsed.line }, ruleId: 'dockerfile' },
      ];
      facts.push({
        type: 'deployment',
        package: owner.path,
        file: file.path,
        kind: 'dockerfile',
        name: basenamePosix(file.path),
        namespace: null,
        image,
        resource: null,
        ports: parsed.ports,
        replicas: null,
        schedule: null,
        labels: {},
        evidence,
      });
      const workspaceRoot = owner.directory === '' && input.packages.length > 1;
      if (!workspaceRoot) {
        facts.push({
          type: 'package-role',
          package: owner.path,
          role: 'service',
          technology: '',
          confidence: 'observed',
          reason: `dockerfile:${image}`,
          evidence,
        });
      }
      if (parsed.dynamicPorts > 0) {
        dynamic.set(owner.path, (dynamic.get(owner.path) ?? 0) + parsed.dynamicPorts);
      }
    }
    const counts: AnalyzerCount[] = [...dynamic]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([pkg, count]) => ({ code: 'dynamic-target', package: pkg, count }));
    gaps.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { status: 'complete', facts, gaps, counts };
  },
});
