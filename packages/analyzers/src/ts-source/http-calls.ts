import ts from 'typescript';
import type { FileContext } from './context.js';
import { calledMethod, property, receiverName } from './context.js';
import { literalText, urlTarget } from './literals.js';

/** HTTP client receivers whose method calls are calls, never routes. */
export const CLIENTS: ReadonlySet<string> = new Set(['axios', 'ky']);
const CLIENT_METHODS: ReadonlySet<string> = new Set([
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'head',
  'options',
]);

/** The literal `method` of an options object, upper-cased, else null. */
function methodOf(options: ts.Expression | undefined): string | null {
  if (options === undefined || !ts.isObjectLiteralExpression(options)) return null;
  const method = literalText(property(options, 'method'));
  return method === null ? null : method.toUpperCase();
}

/** Where the URL and the method of a recognized client call are. */
function callShape(
  call: ts.CallExpression,
): { url: ts.Expression | undefined; method: string | null } | null {
  const [first, second] = call.arguments;
  const callee = call.expression;
  if (ts.isIdentifier(callee)) {
    if (callee.text === 'fetch') return { url: first, method: methodOf(second) };
    if (callee.text === 'ky') return { url: first, method: methodOf(second) };
    if (callee.text === 'axios') {
      // axios(config) or axios(url, config)
      if (first !== undefined && ts.isObjectLiteralExpression(first)) {
        return { url: property(first, 'url'), method: methodOf(first) };
      }
      return { url: first, method: methodOf(second) };
    }
    return null;
  }
  const receiver = receiverName(call);
  const method = calledMethod(call);
  if (receiver === null || method === null || !CLIENTS.has(receiver)) return null;
  if (method === 'request' && receiver === 'axios') {
    return first !== undefined && ts.isObjectLiteralExpression(first)
      ? { url: property(first, 'url'), method: methodOf(first) }
      : null;
  }
  return CLIENT_METHODS.has(method) ? { url: first, method: method.toUpperCase() } : null;
}

/**
 * `fetch`, `axios` and `ky` calls with a literal target (spec §5.2) become `http-call` facts; a
 * computed target is counted. Returns true when the node is a client call, so it is never read
 * as a route.
 */
export function detectCall(node: ts.Node, context: FileContext): boolean {
  if (!ts.isCallExpression(node)) return false;
  const shape = callShape(node);
  if (shape === null) return false;
  if (shape.url === undefined) return true;
  const resolved = urlTarget(shape.url);
  if (resolved === null) {
    context.dynamic();
    return true;
  }
  context.emit(
    {
      type: 'http-call',
      package: context.owner.path,
      method: shape.method,
      target: resolved.target,
      text: resolved.text,
      evidence: context.evidence(node, 'http-call'),
    },
    node.getStart(context.source),
  );
  return true;
}
