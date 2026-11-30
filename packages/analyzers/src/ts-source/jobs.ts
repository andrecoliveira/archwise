import ts from 'typescript';
import type { FileContext } from './context.js';
import { calledMethod, property, receiverName } from './context.js';
import { literalText } from './literals.js';
import { moduleBinding } from './topics.js';

function emitJob(
  context: FileContext,
  node: ts.Node,
  technology: string,
  schedule: ts.Expression | undefined,
  queue: string | null,
): void {
  const expression = literalText(schedule);
  if (expression === null || expression.trim() === '') {
    context.dynamic();
    return;
  }
  context.emit(
    {
      type: 'job',
      package: context.owner.path,
      technology,
      schedule: expression,
      queue,
      evidence: context.evidence(node, 'job-schedule'),
    },
    node.getStart(context.source),
  );
}

/** Records the local names bound to the `node-cron` module and its `schedule` function. */
export function collectCron(node: ts.Node, context: FileContext): void {
  if (!context.frameworks.cron) return;
  const binding = moduleBinding(node);
  if (binding === null || binding.module !== 'node-cron') return;
  for (const { local, imported } of binding.bindings) {
    if (imported === 'default' || imported === '*') context.cron.modules.add(local);
    else if (imported === 'schedule') context.cron.functions.add(local);
  }
}

/** `cron.schedule(expr, …)`, or `schedule(expr, …)` imported from `node-cron`. */
function detectCron(call: ts.CallExpression, context: FileContext): void {
  const callee = call.expression;
  const direct = ts.isIdentifier(callee) && context.cron.functions.has(callee.text);
  const receiver = receiverName(call);
  const method =
    receiver !== null &&
    calledMethod(call) === 'schedule' &&
    (context.cron.modules.has(receiver) || receiver === 'cron');
  if (direct || method) emitJob(context, call, 'node-cron', call.arguments[0], null);
}

/** BullMQ `x.add(name, data, { repeat: { pattern } })`; the queue is known when `x` is bound. */
function detectRepeat(call: ts.CallExpression, context: FileContext): void {
  if (calledMethod(call) !== 'add') return;
  // `add(name, data, options)`; Bull also takes `add(data, options)`.
  const options =
    call.arguments[2] ?? (call.arguments.length === 2 ? call.arguments[1] : undefined);
  if (options === undefined || !ts.isObjectLiteralExpression(options)) return;
  const repeat = property(options, 'repeat');
  if (repeat === undefined || !ts.isObjectLiteralExpression(repeat)) return;
  // BullMQ names it `pattern`; Bull, `cron`.
  const pattern = property(repeat, 'pattern') ?? property(repeat, 'cron');
  if (pattern === undefined) return;
  const receiver = receiverName(call);
  const queue = receiver === null ? null : (context.queues.get(receiver) ?? null);
  emitJob(context, call, 'bullmq', pattern, queue);
}

/** NestJS `@Cron(expr)` on class members. */
function detectNestCron(node: ts.ClassDeclaration, context: FileContext): void {
  for (const member of node.members) {
    if (!ts.canHaveDecorators(member)) continue;
    for (const decorator of ts.getDecorators(member) ?? []) {
      const expression = decorator.expression;
      if (
        ts.isCallExpression(expression) &&
        ts.isIdentifier(expression.expression) &&
        expression.expression.text === 'Cron'
      ) {
        emitJob(context, decorator, 'nestjs', expression.arguments[0], null);
      }
    }
  }
}

/** Scheduled jobs (spec §5.3), each only when the package depends on its library. */
export function detectJob(node: ts.Node, context: FileContext): void {
  const { cron, nestSchedule, queues } = context.frameworks;
  if (ts.isCallExpression(node)) {
    if (cron) detectCron(node, context);
    if (queues.bullmq) detectRepeat(node, context);
  } else if (nestSchedule && ts.isClassDeclaration(node)) {
    detectNestCron(node, context);
  }
}
