import ts from 'typescript';
import {
  shouldStop,
  type Analyzer,
  type AnalyzerCount,
  type AnalyzerInput,
  type AnalyzerOutput,
  type CoverageGap,
  type Fact,
  type PackageFact,
} from '@archwise/application';
import { compareCodeUnits } from '@archwise/domain';
import { frameworksOf, lineRange, type FileContext } from './context.js';
import { detectEnv } from './env.js';
import { detectCall } from './http-calls.js';
import { detectImport } from './imports.js';
import { collectCron, detectJob } from './jobs.js';
import { collectQueueLibrary, detectTopic } from './topics.js';
import { collectRouter, detectNextRoutes, detectRoute } from './routes.js';
import { ownerOf } from './ownership.js';

export { normalizeRoutePath } from './literals.js';
export { ownerOf } from './ownership.js';

function scriptKind(path: string): ts.ScriptKind {
  if (path.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (path.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (path.endsWith('.js') || path.endsWith('.mjs') || path.endsWith('.cjs')) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

/** The parser's own syntax diagnostics; `createSourceFile` records them without a program. */
const hasSyntaxErrors = (source: ts.SourceFile): boolean =>
  ((source as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics?.length ?? 0) >
  0;

interface Placed {
  readonly fact: Fact;
  readonly path: string;
  readonly line: number;
  readonly at: number;
}

/** Visits every node in source order without recursion, so deep nesting cannot overflow. */
function walk(source: ts.SourceFile, visit: (node: ts.Node) => void): void {
  const stack: ts.Node[] = [source];
  const children: ts.Node[] = [];
  while (stack.length > 0) {
    const node = stack.pop()!;
    visit(node);
    children.length = 0;
    ts.forEachChild(node, (child) => {
      children.push(child);
    });
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]!);
  }
}

/** Parses one file and returns its facts and computed-target count, or a gap reason. */
function analyzeFile(
  file: { readonly path: string; readonly text: string },
  owner: PackageFact,
  byName: ReadonlyMap<string, PackageFact>,
): { facts: Placed[]; dynamic: number } | { gap: CoverageGap } {
  const facts: Placed[] = [];
  let dynamic = 0;
  try {
    const source = ts.createSourceFile(
      file.path,
      file.text,
      ts.ScriptTarget.Latest,
      true,
      scriptKind(file.path),
    );
    if (hasSyntaxErrors(source)) return { gap: { path: file.path, reason: 'invalid-syntax' } };
    const context: FileContext = {
      source,
      path: file.path,
      owner,
      byName,
      frameworks: frameworksOf(owner),
      routers: new Set(),
      bullmq: new Map(),
      queues: new Map(),
      clients: { kafka: new Set(), amqp: new Set() },
      cron: { modules: new Set(), functions: new Set() },
      emit: (fact, at) =>
        facts.push({
          fact,
          path: file.path,
          line: fact.evidence[0]?.lines?.start ?? 0,
          at,
        }),
      dynamic: () => {
        dynamic += 1;
      },
      evidence: (node, ruleId) => [{ path: file.path, lines: lineRange(node, source), ruleId }],
    };
    // Call-style routes wait for the walk, so a router bound later in the file still counts.
    // Topics and jobs too: a queue or a library binding may be declared after its use.
    const calls: ts.CallExpression[] = [];
    const later: ts.Node[] = [];
    walk(source, (node) => {
      detectImport(node, context);
      collectRouter(node, context);
      collectQueueLibrary(node, context);
      collectCron(node, context);
      if (!detectCall(node, context)) {
        if (ts.isCallExpression(node)) calls.push(node);
        else detectRoute(node, context);
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isClassDeclaration(node)) {
        later.push(node);
      }
      detectEnv(node, context);
    });
    for (const call of calls) detectRoute(call, context);
    // Queue handles first, so `q.add(…, { repeat })` knows `q` wherever it is declared.
    for (const node of later) if (ts.isNewExpression(node)) detectTopic(node, context);
    for (const node of later) {
      if (!ts.isNewExpression(node)) detectTopic(node, context);
      detectJob(node, context);
    }
    detectNextRoutes(context);
  } catch {
    // The parser recurses; input it cannot handle (such as extreme nesting) is a gap.
    return { gap: { path: file.path, reason: 'unsupported' } };
  }
  return { facts, dynamic };
}

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

/**
 * TypeScript and JavaScript source read as syntax (spec 2026-11-24 §5): imports of workspace
 * packages, routes, outbound HTTP calls with literal targets, environment variable names, queue
 * topics and scheduled jobs.
 * Only `ts.createSourceFile` is used: no program, no type checker, nothing executed.
 */
export const tsSource: Analyzer = Object.freeze({
  descriptor: Object.freeze({
    id: 'ts-source',
    version: '1.2.0',
    inputs: Object.freeze({
      fileNames: [],
      extensions: EXTENSIONS,
      source: true,
      exclude: Object.freeze({
        names: ['*.d.ts', '*.d.mts', '*.d.cts', '*.min.js', '*.test.*', '*.spec.*', '*.e2e-spec.*'],
        directories: ['__tests__', '__mocks__', 'e2e', 'test', 'tests'],
      }),
    }),
    budget: Object.freeze({ timeMs: 30000, maxFiles: 5000 }),
  }),
  analyze(input: AnalyzerInput): AnalyzerOutput {
    const byName = new Map(input.packages.map((pkg) => [pkg.name, pkg]));
    const placed: Placed[] = [];
    const gaps: CoverageGap[] = [];
    const dynamic = new Map<string, number>();
    let outside = 0;
    let status: 'complete' | 'partial' = 'complete';
    for (const file of input.files) {
      if (shouldStop(input)) {
        status = 'partial';
        break;
      }
      const owner = ownerOf(file.path, input.packages);
      if (owner === null) {
        outside += 1;
        continue;
      }
      const result = analyzeFile(file, owner, byName);
      if ('gap' in result) {
        gaps.push(result.gap);
        continue;
      }
      placed.push(...result.facts);
      if (result.dynamic > 0) {
        dynamic.set(owner.path, (dynamic.get(owner.path) ?? 0) + result.dynamic);
      }
    }
    placed.sort((a, b) => compareCodeUnits(a.path, b.path) || a.line - b.line || a.at - b.at);
    const counts: AnalyzerCount[] = [
      ...(outside > 0
        ? [{ code: 'skipped-outside-package' as const, package: null, count: outside }]
        : []),
      ...[...dynamic]
        .sort(([a], [b]) => compareCodeUnits(a, b))
        .map(([pkg, count]) => ({ code: 'dynamic-target' as const, package: pkg, count })),
    ];
    return { status, facts: placed.map((entry) => entry.fact), gaps, counts };
  },
});
