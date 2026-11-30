import ts from 'typescript';
import type { PackageFact } from '@archwise/application';
import type { FileContext } from './context.js';
import { literalText } from './literals.js';

/** The workspace package a specifier names: `name` or `name/subpath`. */
function packageOf(
  specifier: string,
  byName: ReadonlyMap<string, PackageFact>,
): PackageFact | null {
  const exact = byName.get(specifier);
  if (exact !== undefined) return exact;
  // `@scope/name/sub` → `@scope/name`; `name/sub` → `name`.
  const parts = specifier.split('/');
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
  return name !== specifier ? (byName.get(name) ?? null) : null;
}

/** The specifier node of an import, export, `import()` or `require()`; undefined if none. */
function specifierOf(node: ts.Node): ts.Expression | null | undefined {
  if (ts.isImportDeclaration(node)) {
    const clause = node.importClause;
    if (clause?.isTypeOnly === true) return undefined;
    // `import { type A, type B } from 'x'` imports types only, like `import type`.
    const named = clause?.namedBindings;
    if (
      clause !== undefined &&
      clause.name === undefined &&
      named !== undefined &&
      ts.isNamedImports(named) &&
      named.elements.length > 0 &&
      named.elements.every((element) => element.isTypeOnly)
    ) {
      return undefined;
    }
    return node.moduleSpecifier;
  }
  if (ts.isExportDeclaration(node)) {
    return node.isTypeOnly || node.moduleSpecifier === undefined ? undefined : node.moduleSpecifier;
  }
  if (ts.isImportEqualsDeclaration(node)) {
    return !node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)
      ? node.moduleReference.expression
      : undefined;
  }
  if (ts.isCallExpression(node)) {
    const callee = node.expression;
    const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
    const isRequire = ts.isIdentifier(callee) && callee.text === 'require';
    if (!isImport && !isRequire) return undefined;
    return node.arguments[0] ?? null;
  }
  return undefined;
}

/**
 * An import of another workspace package draws an observed `depends-on` relation with the
 * statement's lines. Type-only imports, relative paths, external packages and self-imports
 * draw nothing; a computed specifier is counted.
 */
export function detectImport(node: ts.Node, context: FileContext): void {
  const specifierNode = specifierOf(node);
  if (specifierNode === undefined) return;
  const specifier = specifierNode === null ? null : literalText(specifierNode);
  if (specifier === null) {
    context.dynamic();
    return;
  }
  const target = packageOf(specifier, context.byName);
  if (target === null || target.path === context.owner.path) return;
  context.emit(
    {
      type: 'relation',
      kind: 'depends-on',
      from: { package: context.owner.path },
      to: { package: target.path },
      confidence: 'observed',
      reason: `source-import:${specifier}`,
      evidence: context.evidence(node, 'source-import'),
    },
    node.getStart(context.source),
  );
}
