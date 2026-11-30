import ts from 'typescript';
import type { FileContext } from './context.js';
import { envName, isEnvObject } from './literals.js';

function emit(name: string, node: ts.Node, context: FileContext): void {
  context.emit(
    {
      type: 'env-reference',
      package: context.owner.path,
      name,
      evidence: context.evidence(node, 'env-reference'),
    },
    node.getStart(context.source),
  );
}

/**
 * Environment variable names: `process.env.NAME`, `process.env['NAME']`, `import.meta.env.NAME`
 * and `const { NAME } = process.env`. Only names are kept; values are never read.
 */
export function detectEnv(node: ts.Node, context: FileContext): void {
  const name = envName(node);
  if (name !== null) {
    emit(name, node, context);
    return;
  }
  if (
    ts.isVariableDeclaration(node) &&
    ts.isObjectBindingPattern(node.name) &&
    node.initializer !== undefined &&
    isEnvObject(node.initializer)
  ) {
    for (const element of node.name.elements) {
      if (element.dotDotDotToken !== undefined) continue;
      const key = element.propertyName ?? element.name;
      if (ts.isIdentifier(key) || ts.isStringLiteral(key)) emit(key.text, element, context);
    }
  }
}
