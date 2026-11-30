import ts from 'typescript';
import type { CallTarget } from '@archwise/application';

/** How a substitution other than a leading env name is shown in a call's text. */
export const SUBSTITUTION = '${…}';

/** A string literal or a template literal with no substitution (spec §5.2), else null. */
export function literalText(node: ts.Node | undefined): string | null {
  if (node === undefined) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

/** `NAME` for `process.env.NAME`, `process.env['NAME']` or `import.meta.env.NAME`, else null. */
export function envName(node: ts.Node): string | null {
  let object: ts.Expression;
  let name: string | null;
  if (ts.isPropertyAccessExpression(node)) {
    object = node.expression;
    name = ts.isIdentifier(node.name) ? node.name.text : null;
  } else if (ts.isElementAccessExpression(node)) {
    object = node.expression;
    name = literalText(node.argumentExpression);
  } else {
    return null;
  }
  return name !== null && isEnvObject(object) ? name : null;
}

/** `process.env` or `import.meta.env`. */
export function isEnvObject(node: ts.Node): boolean {
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'env') return false;
  const base = node.expression;
  if (ts.isIdentifier(base)) return base.text === 'process';
  return (
    ts.isMetaProperty(base) &&
    base.keywordToken === ts.SyntaxKind.ImportKeyword &&
    base.name.text === 'meta'
  );
}

/**
 * Route and URL path normalization: `:id`, `[id]`, `{id}` and `${…}` segments become `:param`,
 * empty segments and a trailing slash are dropped, and the path starts with `/`.
 */
export function normalizeRoutePath(path: string): string {
  const segments = path
    .split('/')
    .filter((segment) => segment !== '')
    .map((segment) =>
      segment.startsWith(':') ||
      (segment.startsWith('[') && segment.endsWith(']')) ||
      (segment.startsWith('{') && segment.endsWith('}')) ||
      segment.includes(SUBSTITUTION)
        ? ':param'
        : segment,
    );
  return `/${segments.join('/')}`;
}

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/** The path part of a URL remainder: up to `?` or `#`, normalized. */
const pathOf = (rest: string): string => normalizeRoutePath(rest.split(/[?#]/, 1)[0]!);

/** Classifies a URL text (substitutions already shown as `${…}`). */
function classify(text: string): CallTarget {
  const scheme = SCHEME.exec(text);
  if (scheme !== null || text.startsWith('//')) {
    const rest = text.slice(scheme !== null ? scheme[0].length : 2);
    const end = rest.search(/[/?#]/);
    const authority = end === -1 ? rest : rest.slice(0, end);
    // Credentials end at the last '@'; the port starts at the last ':' after them.
    const hostPort = authority.slice(authority.lastIndexOf('@') + 1);
    const host = hostPort.replace(/:\d*$/, '').toLowerCase();
    return {
      kind: 'absolute',
      host: host === '' || host.includes(SUBSTITUTION) ? null : host,
      env: null,
      path: pathOf(end === -1 ? '' : rest.slice(end)),
    };
  }
  return { kind: 'relative', host: null, env: null, path: pathOf(text) };
}

/**
 * A call target under the literal rules (spec §5.2), or null when it is dynamic:
 * - a literal string;
 * - a template whose leading text before the first `${` is not empty;
 * - a template that starts from `process.env.NAME` or `import.meta.env.NAME`.
 */
export function urlTarget(node: ts.Node | undefined): { target: CallTarget; text: string } | null {
  if (node === undefined) return null;
  const literal = literalText(node);
  if (literal !== null) return { target: classify(literal), text: literal };
  if (!ts.isTemplateExpression(node)) return null;
  const shown = node.templateSpans.map((span) => {
    const env = envName(span.expression);
    return { env, text: env !== null ? `\${${env}}` : SUBSTITUTION, tail: span.literal.text };
  });
  const head = node.head.text;
  const text = head + shown.map((span) => span.text + span.tail).join('');
  if (head !== '') {
    const plain = head + shown.map((span) => SUBSTITUTION + span.tail).join('');
    return { target: classify(plain), text };
  }
  const [first, ...rest] = shown;
  if (first === undefined || first.env === null) return null;
  const remainder = first.tail + rest.map((span) => SUBSTITUTION + span.tail).join('');
  return { target: { kind: 'env', host: null, env: first.env, path: pathOf(remainder) }, text };
}
