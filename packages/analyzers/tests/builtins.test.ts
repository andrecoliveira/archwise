import { expect, test } from 'vitest';
import { analyzerInputs } from '@archwise/application';
import { BUILTIN_ANALYZERS } from '../src/index.js';

test('BUILTIN_ANALYZERS are sorted, unique and versioned semver', () => {
  const ids = BUILTIN_ANALYZERS.map((analyzer) => analyzer.descriptor.id);
  expect(ids).toEqual([
    'docker-compose',
    'dockerfile',
    'kubernetes-manifest',
    'node-roles',
    'node-workspace',
    'prisma-schema',
    'ts-source',
  ]);
  for (const analyzer of BUILTIN_ANALYZERS) {
    expect(analyzer.descriptor.version).toMatch(/^\d+\.\d+\.\d+$/);
  }
});

test('the built-in inputs are the exact sorted union', () => {
  expect(analyzerInputs(BUILTIN_ANALYZERS)).toEqual({
    fileNames: [
      '*.Dockerfile',
      'Containerfile',
      'Dockerfile',
      'Dockerfile.*',
      'compose.*.yaml',
      'compose.*.yml',
      'compose.yaml',
      'compose.yml',
      'docker-compose.*.yaml',
      'docker-compose.*.yml',
      'docker-compose.yaml',
      'docker-compose.yml',
      'lerna.json',
      'nx.json',
      'pnpm-workspace.yaml',
      'project.json',
    ],
    extensions: [
      '.cjs',
      '.cts',
      '.js',
      '.jsx',
      '.mjs',
      '.mts',
      '.prisma',
      '.ts',
      '.tsx',
      '.yaml',
      '.yml',
    ],
    sourceExtensions: [
      '.cjs',
      '.cts',
      '.js',
      '.jsx',
      '.mjs',
      '.mts',
      '.ts',
      '.tsx',
      '.yaml',
      '.yml',
    ],
    exclude: {
      names: ['*.d.cts', '*.d.mts', '*.d.ts', '*.e2e-spec.*', '*.min.js', '*.spec.*', '*.test.*'],
      directories: ['__mocks__', '__tests__', 'e2e', 'test', 'tests'],
      extensions: ['.cjs', '.cts', '.js', '.jsx', '.mjs', '.mts', '.ts', '.tsx'],
    },
    contentMarkers: { '.yaml': [['apiVersion:', 'kind:']], '.yml': [['apiVersion:', 'kind:']] },
  });
});
