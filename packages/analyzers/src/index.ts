import type { Analyzer } from '@archwise/application';
import { dockerCompose } from './docker-compose.js';
import { dockerfile } from './dockerfile.js';
import { kubernetesManifest } from './kubernetes.js';
import { nodeRoles } from './node-roles.js';
import { nodeWorkspace } from './node-workspace.js';
import { prismaSchema } from './prisma-schema.js';
import { tsSource } from './ts-source/index.js';

export * from './catalog.js';
export * from './paths.js';
export { dockerCompose, normalizeImage } from './docker-compose.js';
export { dockerfile, parseDockerfile, type ParsedDockerfile } from './dockerfile.js';
export { kubernetesManifest } from './kubernetes.js';
export { nodeRoles } from './node-roles.js';
export { nodeWorkspace } from './node-workspace.js';
export { prismaSchema } from './prisma-schema.js';
export { normalizeRoutePath, ownerOf, tsSource } from './ts-source/index.js';
export { matchesWorkspaceGlob } from './workspace-globs.js';
export { parseYaml, type YamlResult } from './yaml.js';

/** The built-in analyzers, sorted by ID. */
export const BUILTIN_ANALYZERS: readonly Analyzer[] = Object.freeze([
  dockerCompose,
  dockerfile,
  kubernetesManifest,
  nodeRoles,
  nodeWorkspace,
  prismaSchema,
  tsSource,
]);
