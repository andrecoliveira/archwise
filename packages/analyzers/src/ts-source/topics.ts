import ts from 'typescript';
import type { FactConfidence, TopicDirection } from '@archwise/application';
import type { FileContext } from './context.js';
import { calledMethod, property } from './context.js';
import { literalText } from './literals.js';

/** The module a static import or a `require` reads, with the declaration that binds it. */
export function moduleBinding(
  node: ts.Node,
): { module: string; bindings: { local: string; imported: string }[] } | null {
  if (ts.isImportDeclaration(node)) {
    const module = literalText(node.moduleSpecifier);
    const clause = node.importClause;
    if (module === null || clause === undefined || clause.isTypeOnly) return null;
    const bindings: { local: string; imported: string }[] = [];
    if (clause.name !== undefined) bindings.push({ local: clause.name.text, imported: 'default' });
    const named = clause.namedBindings;
    if (named !== undefined && ts.isNamespaceImport(named)) {
      bindings.push({ local: named.name.text, imported: '*' });
    } else if (named !== undefined) {
      for (const element of named.elements) {
        if (element.isTypeOnly) continue;
        bindings.push({
          local: element.name.text,
          imported: (element.propertyName ?? element.name).text,
        });
      }
    }
    return { module, bindings };
  }
  if (
    ts.isVariableDeclaration(node) &&
    node.initializer !== undefined &&
    ts.isCallExpression(node.initializer) &&
    ts.isIdentifier(node.initializer.expression) &&
    node.initializer.expression.text === 'require'
  ) {
    const module = literalText(node.initializer.arguments[0]);
    if (module === null) return null;
    if (ts.isIdentifier(node.name)) {
      return { module, bindings: [{ local: node.name.text, imported: '*' }] };
    }
    if (ts.isObjectBindingPattern(node.name)) {
      const bindings: { local: string; imported: string }[] = [];
      for (const element of node.name.elements) {
        const key = element.propertyName ?? element.name;
        if (ts.isIdentifier(element.name) && ts.isIdentifier(key)) {
          bindings.push({ local: element.name.text, imported: key.text });
        }
      }
      return { module, bindings };
    }
  }
  return null;
}

/** Records the local names of BullMQ's `Queue` and `Worker`, and Bull's default export. */
export function collectQueueLibrary(node: ts.Node, context: FileContext): void {
  if (!context.frameworks.queues.bullmq) return;
  const binding = moduleBinding(node);
  if (binding === null) return;
  for (const { local, imported } of binding.bindings) {
    if (binding.module === 'bullmq' && (imported === 'Queue' || imported === 'Worker')) {
      context.bullmq.set(local, imported);
    } else if (binding.module === 'bull' && (imported === 'default' || imported === '*')) {
      context.bullmq.set(local, 'Queue');
    }
  }
}

function emitTopic(
  context: FileContext,
  node: ts.Node,
  technology: string,
  name: string,
  direction: TopicDirection,
  confidence: FactConfidence,
): void {
  context.emit(
    {
      type: 'topic',
      package: context.owner.path,
      technology,
      name,
      direction,
      confidence,
      evidence: context.evidence(
        node,
        direction === 'publishes' ? 'topic-publish' : 'topic-consume',
      ),
    },
    node.getStart(context.source),
  );
}

/** Emits one topic per literal name; counts a computed one. */
function named(
  context: FileContext,
  node: ts.Node,
  value: ts.Expression | undefined,
  technology: string,
  direction: TopicDirection,
  confidence: FactConfidence = 'observed',
): void {
  const name = literalText(value);
  if (name === null) context.dynamic();
  else emitTopic(context, node, technology, name, direction, confidence);
}

/** `new Queue('n')` and `new Worker('n', …)` from BullMQ; records `const q = new Queue('n')`. */
function detectBullmq(node: ts.NewExpression, context: FileContext): void {
  if (!ts.isIdentifier(node.expression)) return;
  const kind = context.bullmq.get(node.expression.text);
  const [first] = node.arguments ?? [];
  if (kind === undefined || first === undefined) return;
  if (kind === 'Queue') {
    // Creating a queue handle implies adding jobs to it (spec §5.3): inferred.
    named(context, node, first, 'bullmq', 'publishes', 'inferred');
    const name = literalText(first);
    const parent = node.parent;
    if (name !== null && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
      context.queues.set(parent.name.text, name);
    }
  } else {
    named(context, node, first, 'bullmq', 'consumes');
  }
}

/** KafkaJS `send({ topic })` and `subscribe({ topic | topics })`. */
function detectKafka(call: ts.CallExpression, method: string, context: FileContext): void {
  const [options] = call.arguments;
  if (options === undefined || !ts.isObjectLiteralExpression(options)) return;
  if (method === 'send') {
    const topic = property(options, 'topic');
    if (topic !== undefined) named(context, call, topic, 'kafka', 'publishes');
    return;
  }
  const topic = property(options, 'topic');
  if (topic !== undefined) {
    named(context, call, topic, 'kafka', 'consumes');
    return;
  }
  const list = property(options, 'topics');
  if (list === undefined) return;
  if (!ts.isArrayLiteralExpression(list)) {
    context.dynamic();
    return;
  }
  for (const element of list.elements) named(context, call, element, 'kafka', 'consumes');
}

/** amqplib `sendToQueue(q, …)`, `publish(exchange, routingKey, …)` and `consume(q, …)`. */
function detectAmqp(call: ts.CallExpression, method: string, context: FileContext): void {
  const [first, second] = call.arguments;
  if (method === 'sendToQueue' && call.arguments.length >= 2) {
    named(context, call, first, 'rabbitmq', 'publishes');
  } else if (method === 'publish' && call.arguments.length >= 3) {
    named(context, call, second, 'rabbitmq', 'publishes');
  } else if (method === 'consume' && call.arguments.length >= 2) {
    named(context, call, first, 'rabbitmq', 'consumes');
  }
}

/**
 * Queue topics (spec §5.3): BullMQ, KafkaJS and amqplib, each only when the owning package
 * depends on that library. Names must be literal; a computed one is counted.
 */
export function detectTopic(node: ts.Node, context: FileContext): void {
  const { queues } = context.frameworks;
  if (ts.isNewExpression(node)) {
    if (queues.bullmq) detectBullmq(node, context);
    return;
  }
  if (!ts.isCallExpression(node)) return;
  const method = calledMethod(node);
  if (method === null) return;
  if (queues.kafka && (method === 'send' || method === 'subscribe')) {
    detectKafka(node, method, context);
  } else if (
    queues.rabbitmq &&
    (method === 'sendToQueue' || method === 'publish' || method === 'consume')
  ) {
    detectAmqp(node, method, context);
  }
}
