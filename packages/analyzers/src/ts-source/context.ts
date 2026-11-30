import ts from 'typescript';
import type { Fact, FactEvidence, PackageFact } from '@archwise/application';

/** Route frameworks a package's dependencies name (spec §5.3). */
export interface Frameworks {
  /** Express-style method calls (`app.get('/p', h)`): 'express', 'fastify' or 'koa'. */
  readonly calls: string | null;
  readonly nest: boolean;
  readonly next: boolean;
  /** Queue libraries the package depends on (spec §5.3, topic rows). */
  readonly queues: {
    readonly bullmq: boolean;
    readonly kafka: boolean;
    readonly rabbitmq: boolean;
  };
  /** `node-cron` is a dependency. */
  readonly cron: boolean;
  /** `@nestjs/schedule` is a dependency. */
  readonly nestSchedule: boolean;
}

export interface FileContext {
  readonly source: ts.SourceFile;
  /** Repository-relative path. */
  readonly path: string;
  readonly owner: PackageFact;
  /** Same-repository packages by name. */
  readonly byName: ReadonlyMap<string, PackageFact>;
  readonly frameworks: Frameworks;
  /** Names this file binds to `express()`, `Router()`, `fastify()`, `new Koa()` and the like. */
  readonly routers: Set<string>;
  /** Local names bound to BullMQ's `Queue` or `Worker` (or Bull's default export, a queue). */
  readonly bullmq: Map<string, 'Queue' | 'Worker'>;
  /** Identifiers bound to a literal BullMQ queue: `const q = new Queue('emails')`. */
  readonly queues: Map<string, string>;
  /** Names bound to a KafkaJS producer or consumer, and to an amqplib channel. */
  readonly clients: { readonly kafka: Set<string>; readonly amqp: Set<string> };
  /** Local names bound to the `node-cron` module, and to its `schedule` function. */
  readonly cron: { readonly modules: Set<string>; readonly functions: Set<string> };
  /** Emits a fact; `at` is the text position that orders facts on the same line. */
  emit(fact: Fact, at: number): void;
  /** Counts a call, route or import whose target is not literal. */
  dynamic(): void;
  /** One evidence item for a node's line range. */
  evidence(node: ts.Node, ruleId: string): FactEvidence[];
}

const CALL_FRAMEWORKS: readonly (readonly [string, readonly string[]])[] = [
  ['express', ['express']],
  ['fastify', ['fastify']],
  ['koa', ['koa', '@koa/router', 'koa-router']],
];

export function frameworksOf(owner: PackageFact): Frameworks {
  const all = new Set([...owner.dependencies, ...owner.devDependencies]);
  const calls = CALL_FRAMEWORKS.find(([, names]) => names.some((name) => all.has(name)));
  return {
    calls: calls?.[0] ?? null,
    nest: all.has('@nestjs/core') || all.has('@nestjs/common'),
    next: all.has('next'),
    queues: {
      bullmq: all.has('bullmq') || all.has('bull'),
      kafka: all.has('kafkajs'),
      rabbitmq: all.has('amqplib'),
    },
    cron: all.has('node-cron'),
    nestSchedule: all.has('@nestjs/schedule'),
  };
}

export function lineRange(node: ts.Node, source: ts.SourceFile): { start: number; end: number } {
  return {
    start: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
    end: source.getLineAndCharacterOfPosition(node.end).line + 1,
  };
}

/** The method name of `x.name(…)`, else null. */
export function calledMethod(call: ts.CallExpression): string | null {
  const callee = call.expression;
  return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name)
    ? callee.name.text
    : null;
}

/** The receiver identifier of `name.method(…)`, else null. */
export function receiverName(call: ts.CallExpression): string | null {
  const callee = call.expression;
  return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
    ? callee.expression.text
    : null;
}

/** A property of an object literal by name, ignoring spreads and computed keys. */
export function property(
  object: ts.ObjectLiteralExpression,
  name: string,
): ts.Expression | undefined {
  for (const item of object.properties) {
    if (
      ts.isPropertyAssignment(item) &&
      (ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) &&
      item.name.text === name
    ) {
      return item.initializer;
    }
    if (ts.isShorthandPropertyAssignment(item) && item.name.text === name) return item.name;
  }
  return undefined;
}

/** The name a call is made on: `x` in `x.m()`, or `y` in `this.y.m()` and `a.y.m()`; else null. */
export function receiverText(call: ts.CallExpression): string | null {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee)) return null;
  const receiver = callee.expression;
  if (ts.isIdentifier(receiver)) return receiver.text;
  if (ts.isPropertyAccessExpression(receiver) && ts.isIdentifier(receiver.name)) {
    return receiver.name.text;
  }
  return null;
}
