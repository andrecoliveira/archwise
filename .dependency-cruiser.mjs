export default {
  forbidden: [
    { name: 'no-circular', severity: 'error', from: {}, to: { circular: true } },
    { name: 'no-unresolved', severity: 'error', from: {}, to: { couldNotResolve: true } },
    {
      name: 'no-undeclared',
      severity: 'error',
      from: {},
      to: { dependencyTypes: ['npm-no-pkg', 'npm-unknown'] },
    },
    {
      name: 'domain-is-pure',
      severity: 'error',
      from: { path: '^packages/domain/src/' },
      to: { pathNot: '^packages/domain/src/' },
    },
    {
      name: 'application-inward-only',
      severity: 'error',
      from: { path: '^packages/application/src/' },
      to: { pathNot: '^packages/(application|domain|schemas)/' },
    },
    {
      name: 'storage-inward-only',
      severity: 'error',
      from: { path: '^packages/storage/src/' },
      to: {
        pathNot: '^packages/(storage|application|domain|schemas)/',
        dependencyTypesNot: ['core'],
      },
    },
    {
      name: 'discovery-inward-only',
      severity: 'error',
      from: { path: '^packages/discovery/src/' },
      to: {
        pathNot: '^packages/(discovery|application|domain|schemas)/',
        dependencyTypesNot: ['core'],
      },
    },
    {
      name: 'analyzers-inward-only',
      comment: 'Analyzers are pure: no Node built-ins, no filesystem, no apps or adapters.',
      severity: 'error',
      from: { path: '^packages/analyzers/src/' },
      to: {
        pathNot: [
          '^packages/(analyzers|application|domain)/',
          'node_modules/yaml/',
          'node_modules/[.]pnpm/yaml@',
          'node_modules/typescript/',
          'node_modules/[.]pnpm/typescript@',
        ],
      },
    },
    {
      name: 'demo-analyzer-uses-contract-only',
      comment: 'Proves an analyzer can be written outside the core with only the public contract.',
      severity: 'error',
      from: { path: '^packages/test-fixtures/src/demo-analyzer' },
      to: { pathNot: '^packages/(application|domain)/' },
    },
    {
      // The simulator is pure arithmetic over a scenario: no filesystem, network or app code.
      name: 'simulator-inward-only',
      severity: 'error',
      from: { path: '^packages/simulator/src/' },
      to: { pathNot: '^packages/simulator/src/' },
    },
    {
      // Provider adapters are wired only by the CLI composition root (spec 2026-12-01 §3).
      name: 'ai-adapters-cli-only',
      severity: 'error',
      from: { pathNot: '^(apps/cli/src/|packages/ai-(anthropic|openai-compatible)/)' },
      to: { path: '^packages/ai-(anthropic|openai-compatible)/' },
    },
    {
      // An adapter translates the contracts for one vendor; it knows nothing else of Archwise.
      name: 'ai-adapters-contracts-only',
      severity: 'error',
      from: { path: '^packages/ai-(anthropic|openai-compatible)/src/' },
      to: { path: '^(apps/|packages/(?!ai/|ai-anthropic/|ai-openai-compatible/))' },
    },
    {
      // AI contracts are provider-neutral: they may use the domain, nothing else.
      name: 'ai-contracts-core-only',
      severity: 'error',
      from: { path: '^packages/ai/src/' },
      to: { pathNot: '^packages/(ai|domain)/' },
    },
    {
      // The interviewer is pure rules over a summary of the work: no AI, network or app code.
      name: 'interviewer-inward-only',
      severity: 'error',
      from: { path: '^packages/interviewer/src/' },
      to: { pathNot: '^packages/interviewer/src/' },
    },
    {
      name: 'server-inward-only',
      comment:
        'The loopback server depends only on contracts (AI contracts included); files are read by its caller.',
      severity: 'error',
      from: { path: '^apps/server/src/' },
      to: { path: '^(apps/(?!server/)|packages/(?!application/|domain/|schemas/|ai/))' },
    },
    {
      name: 'schemas-inward-only',
      severity: 'error',
      from: { path: '^packages/schemas/src/' },
      to: { path: '^(apps/|packages/(?!schemas/|domain/))' },
    },
    {
      name: 'browser-no-node',
      severity: 'error',
      from: { path: '^apps/web/src/' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'no-private-cross-package',
      severity: 'error',
      from: { path: '^(packages/[^/]+|apps/[^/]+)/src/' },
      to: { path: '^(packages/[^/]+|apps/[^/]+)/src/', pathNot: '^$1/' },
    },
    {
      name: 'no-test-helpers-in-production',
      severity: 'error',
      from: { path: '^(apps|packages)/[^/]+/src/', pathNot: '^packages/test-fixtures/' },
      to: { path: '^packages/test-fixtures/' },
    },
    {
      name: 'no-relative-cross-package',
      severity: 'error',
      from: { path: '^(packages/[^/]+|apps/[^/]+)/src/' },
      to: {
        path: '^(packages/[^/]+|apps/[^/]+)/',
        pathNot: '^$1/',
        dependencyTypes: ['local'],
      },
    },
  ],
};
