import ts from 'typescript';
import type { RouteMethod } from '@archwise/application';
import type { FileContext } from './context.js';
import { calledMethod, property, receiverName } from './context.js';
import { CLIENTS } from './http-calls.js';
import { literalText, normalizeRoutePath } from './literals.js';

const CALL_METHODS: ReadonlyMap<string, RouteMethod> = new Map([
  ['get', 'GET'],
  ['post', 'POST'],
  ['put', 'PUT'],
  ['patch', 'PATCH'],
  ['delete', 'DELETE'],
  ['head', 'HEAD'],
  ['options', 'OPTIONS'],
  ['all', 'ANY'],
]);
const NEST_METHODS: ReadonlyMap<string, RouteMethod> = new Map([
  ['Get', 'GET'],
  ['Post', 'POST'],
  ['Put', 'PUT'],
  ['Patch', 'PATCH'],
  ['Delete', 'DELETE'],
  ['Head', 'HEAD'],
  ['Options', 'OPTIONS'],
  ['All', 'ANY'],
]);
const HTTP_METHODS: readonly RouteMethod[] = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
];
const SCRIPT = '\\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$';
const APP_ROUTE = new RegExp(`^(?:src/)?app/(?:(.*)/)?route${SCRIPT}`);
const PAGES_API = new RegExp(`^(?:src/)?pages/(api(?:/.*)?)${SCRIPT}`);

function route(
  context: FileContext,
  method: RouteMethod,
  path: string,
  framework: string,
  node: ts.Node,
  at: number,
): void {
  context.emit(
    {
      type: 'route',
      package: context.owner.path,
      method,
      path: normalizeRoutePath(path),
      framework,
      evidence: context.evidence(node, 'route'),
    },
    at,
  );
}

/** Factories whose result is an app or a router. */
const ROUTER_FACTORIES: ReadonlySet<string> = new Set([
  'express',
  'Router',
  'fastify',
  'Fastify',
  'Koa',
  'KoaRouter',
]);
/** Receiver names that conventionally hold an app or a router. */
const ROUTER_NAMES: ReadonlySet<string> = new Set([
  'app',
  'router',
  'server',
  'fastify',
  'instance',
]);

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (ts.isAwaitExpression(current) || ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }
  return current;
}

/** Records `const name = express()`, `express.Router()`, `new Router()` and the like. */
export function collectRouter(node: ts.Node, context: FileContext): void {
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || !node.initializer) return;
  const value = unwrap(node.initializer);
  if (!ts.isCallExpression(value) && !ts.isNewExpression(value)) return;
  const callee = value.expression;
  const name = ts.isIdentifier(callee)
    ? callee.text
    : ts.isPropertyAccessExpression(callee)
      ? callee.name.text
      : null;
  if (name !== null && ROUTER_FACTORIES.has(name)) context.routers.add(node.name.text);
}

/** Express, Koa and Fastify methods that return the app or router they are called on. */
const CHAINABLE: ReadonlySet<string> = new Set([
  'use',
  'disable',
  'enable',
  'engine',
  'param',
  'register',
  'addHook',
  'decorate',
  'basePath',
]);

/** True when a call in a chain returns its receiver: chainable methods, `set(k, v)`, routes. */
function returnsReceiver(call: ts.CallExpression): boolean {
  const name = calledMethod(call) ?? '';
  if (CHAINABLE.has(name)) return true;
  if (name === 'set') return call.arguments.length === 2;
  return CALL_METHODS.has(name) && call.arguments.length >= 2 && isHandler(call.arguments.at(-1));
}

/**
 * True when `x` in `x.get(…)` is an app or router: bound in this file, or named like one. A
 * receiver that is itself a method chain (`app.disable(…).use(…).get(…)`) is followed back to
 * the name it starts from.
 */
function isRouterReceiver(target: ts.Expression, context: FileContext): boolean {
  let receiver = target;
  for (let depth = 0; depth < 64; depth += 1) {
    if (!ts.isCallExpression(receiver) || !ts.isPropertyAccessExpression(receiver.expression)) {
      break;
    }
    // Only calls that return the app or router itself keep the chain; `app.get(Token)` or
    // `server.cache('x')` return something else, so what follows is not a route.
    if (!returnsReceiver(receiver)) return false;
    receiver = receiver.expression.expression;
  }
  const name = ts.isIdentifier(receiver)
    ? receiver.text
    : ts.isPropertyAccessExpression(receiver)
      ? receiver.name.text
      : null;
  return (
    name !== null &&
    (context.routers.has(name) || ROUTER_NAMES.has(name) || /(?:^r|R)outer$/.test(name))
  );
}

/** A route handler argument: anything but a literal or an options object. */
function isHandler(node: ts.Expression | undefined): boolean {
  return (
    node !== undefined &&
    !ts.isStringLiteral(node) &&
    !ts.isNoSubstitutionTemplateLiteral(node) &&
    !ts.isTemplateExpression(node) &&
    !ts.isNumericLiteral(node) &&
    !ts.isObjectLiteralExpression(node)
  );
}

/** `x.route('/p')` at the base of `x.route('/p').get(h).post(h)`, else null. */
function chainBase(call: ts.CallExpression): ts.CallExpression | null {
  let base: ts.Expression = (call.expression as ts.PropertyAccessExpression).expression;
  while (ts.isCallExpression(base) && CALL_METHODS.has(calledMethod(base) ?? '')) {
    base = (base.expression as ts.PropertyAccessExpression).expression;
  }
  return ts.isCallExpression(base) && calledMethod(base) === 'route' ? base : null;
}

/** Express, Koa and Fastify method calls, route chains and `fastify.route({ … })`. */
function detectCallRoute(call: ts.CallExpression, framework: string, context: FileContext): void {
  const name = calledMethod(call);
  if (name === null) return;
  const receiver = receiverName(call);
  if (receiver !== null && CLIENTS.has(receiver)) return;
  const method = CALL_METHODS.get(name);
  const at = (call.expression as ts.PropertyAccessExpression).name.getStart(context.source);
  if (method !== undefined) {
    const base = chainBase(call);
    const owner = (base ?? call).expression as ts.PropertyAccessExpression;
    if (!isRouterReceiver(owner.expression, context)) return;
    if (base !== null) {
      const path = literalText(base.arguments[0]);
      if (path !== null) route(context, method, path, framework, call, at);
      return;
    }
    if (call.arguments.length < 2 || !isHandler(call.arguments[call.arguments.length - 1])) return;
    const path = literalText(call.arguments[0]);
    if (path === null) context.dynamic();
    else if (path.startsWith('/')) route(context, method, path, framework, call, at);
    return;
  }
  if (name !== 'route' || call.arguments.length !== 1) return;
  if (!isRouterReceiver((call.expression as ts.PropertyAccessExpression).expression, context)) {
    return;
  }
  const [options] = call.arguments;
  if (options !== undefined && ts.isObjectLiteralExpression(options)) {
    const url = property(options, 'url') ?? property(options, 'path');
    const methodNode = property(options, 'method');
    if (url === undefined || methodNode === undefined) return;
    const path = literalText(url);
    const methods =
      methodNode !== undefined && ts.isArrayLiteralExpression(methodNode)
        ? methodNode.elements.map((element) => literalText(element))
        : [literalText(methodNode)];
    if (path === null || methods.some((value) => value === null)) {
      context.dynamic();
      return;
    }
    for (const value of methods) {
      const upper = value!.toUpperCase() as RouteMethod;
      if (HTTP_METHODS.includes(upper)) route(context, upper, path, framework, call, at);
    }
    return;
  }
  // `x.route(computed).get(h)`: one computed route path.
  const parent = call.parent;
  if (
    literalText(options) === null &&
    ts.isPropertyAccessExpression(parent) &&
    CALL_METHODS.has(parent.name.text)
  ) {
    context.dynamic();
  }
}

/** The literal path argument of a NestJS decorator: '' with no argument, null when computed. */
function decoratorPath(call: ts.CallExpression): string | null {
  const [first] = call.arguments;
  if (first === undefined) return '';
  if (ts.isObjectLiteralExpression(first)) return literalText(property(first, 'path'));
  return literalText(first);
}

function decoratorCall(decorator: ts.Decorator): { name: string; call: ts.CallExpression } | null {
  const expression = decorator.expression;
  if (!ts.isCallExpression(expression) || !ts.isIdentifier(expression.expression)) return null;
  return { name: expression.expression.text, call: expression };
}

/** `@Controller('p')` classes with `@Get('q')`-style methods. */
function detectNest(node: ts.ClassDeclaration, context: FileContext): void {
  const controller = (ts.getDecorators(node) ?? [])
    .map(decoratorCall)
    .find((entry) => entry?.name === 'Controller');
  if (controller == null) return;
  const prefix = decoratorPath(controller.call);
  if (prefix === null) {
    context.dynamic();
    return;
  }
  for (const member of node.members) {
    if (!ts.canHaveDecorators(member)) continue;
    for (const decorator of ts.getDecorators(member) ?? []) {
      const entry = decoratorCall(decorator);
      const method = entry === null ? undefined : NEST_METHODS.get(entry.name);
      if (entry === null || method === undefined) continue;
      const path = decoratorPath(entry.call);
      if (path === null) context.dynamic();
      else {
        route(
          context,
          method,
          `${prefix}/${path}`,
          'nestjs',
          decorator,
          decorator.getStart(context.source),
        );
      }
    }
  }
}

/** Node-level route detection, for the frameworks the owning package depends on. */
export function detectRoute(node: ts.Node, context: FileContext): void {
  const { calls, nest } = context.frameworks;
  if (calls !== null && ts.isCallExpression(node)) detectCallRoute(node, calls, context);
  else if (nest && ts.isClassDeclaration(node)) detectNest(node, context);
}

const hasExport = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) &&
  (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
const hasDefault = (node: ts.Node): boolean =>
  ts.canHaveModifiers(node) &&
  (ts.getModifiers(node) ?? []).some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);

/** Exported names a statement declares, with the statement. */
function exportedNames(statement: ts.Statement): string[] {
  if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
    if (!hasExport(statement)) return [];
    if (hasDefault(statement)) return ['default'];
    return statement.name === undefined ? [] : [statement.name.text];
  }
  if (ts.isVariableStatement(statement) && hasExport(statement)) {
    return statement.declarationList.declarations.flatMap((declaration) =>
      ts.isIdentifier(declaration.name) ? [declaration.name.text] : [],
    );
  }
  if (ts.isExportAssignment(statement) && statement.isExportEquals !== true) return ['default'];
  if (
    ts.isExportDeclaration(statement) &&
    !statement.isTypeOnly &&
    statement.exportClause !== undefined &&
    ts.isNamedExports(statement.exportClause)
  ) {
    return statement.exportClause.elements.map((element) => element.name.text);
  }
  return [];
}

/** Next.js file-based routes: `app/**\/route.*` exported methods and `pages/api/**` (`ANY`). */
export function detectNextRoutes(context: FileContext): void {
  if (!context.frameworks.next) return;
  const directory = context.owner.directory;
  const local = directory === '' ? context.path : context.path.slice(directory.length + 1);
  const app = APP_ROUTE.exec(local);
  const pages = app === null ? PAGES_API.exec(local) : null;
  if (app === null && pages === null) return;
  for (const statement of context.source.statements) {
    for (const name of exportedNames(statement)) {
      const at = statement.getStart(context.source);
      if (app !== null && (HTTP_METHODS as readonly string[]).includes(name)) {
        const segments = (app[1] ?? '')
          .split('/')
          .filter((segment) => !(segment.startsWith('(') && segment.endsWith(')')));
        route(context, name as RouteMethod, segments.join('/'), 'next', statement, at);
      } else if (pages !== null && name === 'default') {
        const path = pages[1]!.replace(/(?:^|\/)index$/, '');
        route(context, 'ANY', path === '' ? '/' : path, 'next', statement, at);
      }
    }
  }
}
