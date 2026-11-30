import { EXTERNAL_CATEGORIES, type ExternalCategory } from './reason-codes.js';

/*
 * Analyzer contract (Phase 4). Analyzers are pure, synchronous functions over text that
 * discovery has already read within budgets. They never touch the filesystem, execute code or
 * read deny-listed files; they emit facts that the resolver turns into the architecture graph.
 * An analyzer can be written outside the core: it needs only these types.
 */

export const RESOURCE_KINDS = ['datastore', 'queue', 'external-system'] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

/** The only Compose keys whose values are kept (ADR 0008); never environment or commands. */
export const COMPOSE_PROPERTY_NAMES = ['image', 'build', 'ports', 'depends_on'] as const;
export type ComposePropertyName = (typeof COMPOSE_PROPERTY_NAMES)[number];

export const ROUTE_METHODS = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  'ANY',
] as const;
export type RouteMethod = (typeof ROUTE_METHODS)[number];

export const CALL_TARGET_KINDS = ['relative', 'absolute', 'env'] as const;
export type CallTargetKind = (typeof CALL_TARGET_KINDS)[number];

export interface CallTarget {
  readonly kind: CallTargetKind;
  /** Absolute URLs only: the host name, without port or credentials. */
  readonly host: string | null;
  /** Env-prefixed URLs only: the variable name the URL starts from. */
  readonly env: string | null;
  /** Normalized path (see `normalizeRoutePath` in the analyzer). */
  readonly path: string;
}

/** What an analyzer counts instead of listing (spec §8). */
export const COUNT_CODES = [
  'skipped-outside-package',
  'dynamic-target',
  'ambiguous-selector',
] as const;
export type CountCode = (typeof COUNT_CODES)[number];

export interface AnalyzerCount {
  readonly code: CountCode;
  /** Repository-relative manifest path, or null when no package owns what was counted. */
  readonly package: string | null;
  readonly count: number;
}

export const FACT_CONFIDENCES = ['observed', 'inferred'] as const;

/** What deploys a component: a Dockerfile, or a Kubernetes workload kind. */
export const DEPLOYMENT_KINDS = ['dockerfile', 'Deployment', 'StatefulSet', 'CronJob'] as const;
export type DeploymentKind = (typeof DEPLOYMENT_KINDS)[number];

/** Whether a package puts messages on a topic or takes them off it. */
export const TOPIC_DIRECTIONS = ['publishes', 'consumes'] as const;
export type TopicDirection = (typeof TOPIC_DIRECTIONS)[number];
export type FactConfidence = (typeof FACT_CONFIDENCES)[number];

export interface FactEvidence {
  /** Repository-relative, '/'-separated. */
  readonly path: string;
  readonly lines: { readonly start: number; readonly end: number } | null;
  readonly ruleId: string;
}

export interface ComposeRef {
  readonly file: string;
  readonly service: string;
}

export type FactRef =
  /** Repository-relative manifest path, such as 'apps/api/package.json'. */
  | { readonly package: string }
  | { readonly compose: ComposeRef }
  | { readonly resource: { readonly kind: ResourceKind; readonly technology: string } };

export type Fact =
  | {
      readonly type: 'package-role';
      readonly package: string;
      readonly role: 'frontend' | 'service';
      readonly technology: string;
      readonly confidence: FactConfidence;
      readonly reason: string;
      readonly evidence: readonly FactEvidence[];
    }
  | {
      readonly type: 'outside-workspace';
      readonly package: string;
      readonly evidence: readonly FactEvidence[];
    }
  | {
      readonly type: 'resource';
      readonly kind: ResourceKind;
      readonly technology: string;
      readonly label: string;
      readonly confidence: FactConfidence;
      readonly compose: ComposeRef | null;
      /** External systems only: what it is for. Optional; older analyzers omit it. */
      readonly category?: ExternalCategory;
      readonly evidence: readonly FactEvidence[];
    }
  | {
      readonly type: 'compose-service';
      readonly file: string;
      readonly service: string;
      readonly package: string | null;
      readonly image: string | null;
      readonly evidence: readonly FactEvidence[];
    }
  | {
      /** One allowlisted Compose value of a service, masked by the analyzer. */
      readonly type: 'compose-property';
      readonly compose: ComposeRef;
      readonly name: ComposePropertyName;
      readonly value: string;
      readonly evidence: readonly FactEvidence[];
    }
  | {
      readonly type: 'datastore-technology';
      readonly package: string;
      readonly technology: string;
      readonly label: string;
      readonly evidence: readonly FactEvidence[];
    }
  | {
      /** A route the package's source declares, as the file states it. */
      readonly type: 'route';
      readonly package: string;
      readonly method: RouteMethod;
      readonly path: string;
      readonly framework: string;
      readonly evidence: readonly FactEvidence[];
    }
  | {
      /** An outbound HTTP call with a literal target (spec §5.2). */
      readonly type: 'http-call';
      readonly package: string;
      readonly method: string | null;
      readonly target: CallTarget;
      /** The target as written, `${…}` for substitutions except a leading env name. */
      readonly text: string;
      readonly evidence: readonly FactEvidence[];
    }
  | {
      /** An environment variable name the source reads. Never its value. */
      readonly type: 'env-reference';
      readonly package: string;
      readonly name: string;
      readonly evidence: readonly FactEvidence[];
    }
  | {
      /** A queue topic the package publishes to or consumes from, named by a literal. */
      readonly type: 'topic';
      readonly package: string;
      /** The catalog's queue technology: 'bullmq', 'kafka' or 'rabbitmq'. */
      readonly technology: string;
      readonly name: string;
      readonly direction: TopicDirection;
      readonly confidence: FactConfidence;
      readonly evidence: readonly FactEvidence[];
    }
  | {
      /** A scheduled job declared in the package's source. */
      readonly type: 'job';
      readonly package: string;
      /** 'node-cron', 'nestjs' or 'bullmq'. */
      readonly technology: string;
      readonly schedule: string;
      /** BullMQ repeat jobs only: the literal queue name the job is added to. */
      readonly queue: string | null;
      readonly evidence: readonly FactEvidence[];
    }
  | {
      /**
       * A Dockerfile (owned by the package in its directory) or one container of a Kubernetes
       * workload (resolved to a package by image name in the resolver). Data only: no
       * environment, commands or secrets.
       */
      readonly type: 'deployment';
      readonly package: string | null;
      readonly file: string;
      readonly kind: DeploymentKind;
      readonly name: string;
      /** Kubernetes `metadata.namespace` when literal, else null (the default namespace). */
      readonly namespace: string | null;
      /** As written, masked; null when not a literal. */
      readonly image: string | null;
      /** Set when the image is in the infrastructure catalog (`postgres`, `redis`, …). */
      readonly resource: {
        readonly kind: ResourceKind;
        readonly technology: string;
        readonly label: string;
      } | null;
      readonly ports: readonly number[];
      readonly replicas: number | null;
      readonly schedule: string | null;
      /** Workload template labels, literal strings only; used to match Services. */
      readonly labels: Readonly<Record<string, string>>;
      readonly evidence: readonly FactEvidence[];
    }
  | {
      readonly type: 'relation';
      readonly kind: 'depends-on';
      readonly from: FactRef;
      readonly to: FactRef;
      readonly confidence: FactConfidence;
      readonly reason: string;
      readonly evidence: readonly FactEvidence[];
    };

export const GAP_REASONS = [
  'unsupported',
  'invalid-syntax',
  'too-large',
  'binary',
  'unreadable',
  'budget',
  'unmatched-build-context',
  'unidentified-datastore',
] as const;
export type GapReason = (typeof GAP_REASONS)[number];

export interface CoverageGap {
  readonly path: string;
  readonly reason: GapReason;
}

export interface PackageFact {
  /** Repository-relative manifest path. */
  readonly path: string;
  /** Repository-relative directory; '' for the repository root. */
  readonly directory: string;
  readonly name: string;
  /** Runtime `dependencies` only. */
  readonly dependencies: readonly string[];
  readonly devDependencies: readonly string[];
  /** `workspaces` globs from package.json (array or `{ packages }`), else null. */
  readonly workspaces: readonly string[] | null;
}

export interface AnalyzerDescriptor {
  /** Kebab-case, unique. */
  readonly id: string;
  /** Semver; recorded in evidence and coverage. */
  readonly version: string;
  readonly inputs: {
    /** Base names; one `*` matches one or more characters, as in `compose.*.yaml`. */
    readonly fileNames: readonly string[];
    /** Name suffixes such as '.prisma'. */
    readonly extensions: readonly string[];
    /**
     * True for source-code analyzers: their extension-matched inputs are charged to the
     * workspace source budget, which never truncates the inventory. Other inputs stay on the
     * inventory budget, so source can never starve them.
     */
    readonly source?: boolean;
    /**
     * Extension-matched files discovery skips unread: base-name patterns (any number of `*`,
     * see `matchesExcludeName`) and directory names anywhere on the path.
     */
    readonly exclude?: {
      readonly names: readonly string[];
      readonly directories: readonly string[];
    };
    /**
     * Extension-matched files are inputs only when every marker starts a line of their text,
     * such as `apiVersion:` and `kind:` for Kubernetes YAML. Discovery reads such a file, keeps
     * it only when it matches, and charges only matching files to a budget; a file it cannot
     * read in full (too large, binary) is not an input at all, so it is never a gap.
     */
    readonly contentMarkers?: readonly string[];
  };
  readonly budget: { readonly timeMs: number; readonly maxFiles: number };
}

export interface AnalyzerInput {
  readonly repository: { readonly id: string; readonly label: string };
  /** Repository-relative, '/'-separated, sorted by path. */
  readonly files: readonly { readonly path: string; readonly text: string }[];
  readonly packages: readonly PackageFact[];
  /** Epoch milliseconds; check with `shouldStop`. */
  readonly deadline: number;
  readonly signal: AbortSignal;
  readonly now: () => number;
}

export interface AnalyzerOutput {
  readonly status: 'complete' | 'partial';
  readonly facts: readonly Fact[];
  readonly gaps: readonly CoverageGap[];
  /** Optional; older analyzers omit it. */
  readonly counts?: readonly AnalyzerCount[];
}

export interface Analyzer {
  readonly descriptor: AnalyzerDescriptor;
  analyze(input: AnalyzerInput): AnalyzerOutput;
}

/**
 * True when a base name matches a declared file name. A pattern may contain one `*`, which
 * matches one or more characters; anything else is compared exactly. Linear time.
 */
export function matchesInputName(name: string, pattern: string): boolean {
  const star = pattern.indexOf('*');
  if (star === -1) return name === pattern;
  const prefix = pattern.slice(0, star);
  const suffix = pattern.slice(star + 1);
  return (
    name.length > prefix.length + suffix.length && name.startsWith(prefix) && name.endsWith(suffix)
  );
}

/**
 * True when a base name matches an exclusion pattern. Each `*` matches one or more characters;
 * the parts between stars must appear in order, anchored at both ends. Linear time.
 */
export function matchesExcludeName(name: string, pattern: string): boolean {
  const parts = pattern.split('*');
  if (parts.length === 1) return name === pattern;
  const first = parts[0]!;
  const last = parts[parts.length - 1]!;
  if (!name.startsWith(first)) return false;
  // Each star consumes at least one character.
  let at = first.length;
  const end = name.length - last.length;
  for (let index = 1; index < parts.length - 1; index += 1) {
    const found = name.indexOf(parts[index]!, at + 1);
    if (found === -1) return false;
    at = found + parts[index]!.length;
  }
  return end >= at + 1 && name.endsWith(last);
}

/** True when `text` has a line starting with each marker. Linear in the text per marker. */
export function hasContentMarkers(text: string, markers: readonly string[]): boolean {
  return markers.every((marker) => text.startsWith(marker) || text.includes(`\n${marker}`));
}

/** True when a path is excluded by a descriptor's `inputs.exclude`. */
export function isExcludedInput(
  path: string,
  exclude: AnalyzerDescriptor['inputs']['exclude'],
): boolean {
  if (exclude === undefined) return false;
  const segments = path.split('/');
  const name = segments[segments.length - 1]!;
  return (
    exclude.names.some((pattern) => matchesExcludeName(name, pattern)) ||
    segments.slice(0, -1).some((segment) => exclude.directories.includes(segment))
  );
}

/** Cooperative stop check for long analyzers. */
export function shouldStop(input: AnalyzerInput): boolean {
  return input.signal.aborted || input.now() > input.deadline;
}

type Shape = Record<string, unknown>;

function isRecord(value: unknown): value is Shape {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasKeys(value: Shape, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isLine = (value: unknown): boolean => Number.isInteger(value) && (value as number) >= 1;
const oneOf = <T extends string>(value: unknown, options: readonly T[]): value is T =>
  typeof value === 'string' && (options as readonly string[]).includes(value);

function isEvidenceList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (item: unknown) =>
        isRecord(item) &&
        hasKeys(item, ['path', 'lines', 'ruleId']) &&
        isString(item.path) &&
        isString(item.ruleId) &&
        (item.lines === null ||
          (isRecord(item.lines) &&
            hasKeys(item.lines, ['start', 'end']) &&
            isLine(item.lines.start) &&
            isLine(item.lines.end) &&
            (item.lines.end as number) >= (item.lines.start as number))),
    )
  );
}

function isComposeRef(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasKeys(value, ['file', 'service']) &&
    isString(value.file) &&
    isString(value.service)
  );
}

function isRef(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (hasKeys(value, ['package'])) return isString(value.package);
  if (hasKeys(value, ['compose'])) return isComposeRef(value.compose);
  if (hasKeys(value, ['resource'])) {
    const resource = value.resource;
    return (
      isRecord(resource) &&
      hasKeys(resource, ['kind', 'technology']) &&
      oneOf(resource.kind, RESOURCE_KINDS) &&
      isString(resource.technology)
    );
  }
  return false;
}

function isCallTarget(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasKeys(value, ['kind', 'host', 'env', 'path']) &&
    oneOf(value.kind, CALL_TARGET_KINDS) &&
    (value.host === null || isString(value.host)) &&
    (value.env === null || isString(value.env)) &&
    isString(value.path)
  );
}

/** Strict structural check of one analyzer count. */
export function isAnalyzerCount(value: unknown): value is AnalyzerCount {
  return (
    isRecord(value) &&
    hasKeys(value, ['code', 'package', 'count']) &&
    oneOf(value.code, COUNT_CODES) &&
    (value.package === null || isString(value.package)) &&
    Number.isInteger(value.count) &&
    (value.count as number) >= 0
  );
}

/** Strict structural check of one fact: exact keys, enum values and evidence shapes. */
export function isFact(value: unknown): value is Fact {
  if (!isRecord(value) || !isEvidenceList(value.evidence)) return false;
  switch (value.type) {
    case 'package-role':
      return (
        hasKeys(value, [
          'type',
          'package',
          'role',
          'technology',
          'confidence',
          'reason',
          'evidence',
        ]) &&
        isString(value.package) &&
        oneOf(value.role, ['frontend', 'service'] as const) &&
        isString(value.technology) &&
        oneOf(value.confidence, FACT_CONFIDENCES) &&
        isString(value.reason)
      );
    case 'outside-workspace':
      return hasKeys(value, ['type', 'package', 'evidence']) && isString(value.package);
    case 'resource':
      return (
        hasKeys(value, [
          'type',
          'kind',
          'technology',
          'label',
          'confidence',
          'compose',
          'evidence',
          ...(Object.hasOwn(value, 'category') ? ['category'] : []),
        ]) &&
        (!Object.hasOwn(value, 'category') ||
          (value.kind === 'external-system' && oneOf(value.category, EXTERNAL_CATEGORIES))) &&
        oneOf(value.kind, RESOURCE_KINDS) &&
        isString(value.technology) &&
        isString(value.label) &&
        oneOf(value.confidence, FACT_CONFIDENCES) &&
        (value.compose === null || isComposeRef(value.compose))
      );
    case 'compose-service':
      return (
        hasKeys(value, ['type', 'file', 'service', 'package', 'image', 'evidence']) &&
        isString(value.file) &&
        isString(value.service) &&
        (value.package === null || isString(value.package)) &&
        (value.image === null || isString(value.image))
      );
    case 'compose-property':
      return (
        hasKeys(value, ['type', 'compose', 'name', 'value', 'evidence']) &&
        isComposeRef(value.compose) &&
        oneOf(value.name, COMPOSE_PROPERTY_NAMES) &&
        isString(value.value)
      );
    case 'datastore-technology':
      return (
        hasKeys(value, ['type', 'package', 'technology', 'label', 'evidence']) &&
        isString(value.package) &&
        isString(value.technology) &&
        isString(value.label)
      );
    case 'route':
      return (
        hasKeys(value, ['type', 'package', 'method', 'path', 'framework', 'evidence']) &&
        isString(value.package) &&
        oneOf(value.method, ROUTE_METHODS) &&
        isString(value.path) &&
        isString(value.framework)
      );
    case 'http-call':
      return (
        hasKeys(value, ['type', 'package', 'method', 'target', 'text', 'evidence']) &&
        isString(value.package) &&
        (value.method === null || isString(value.method)) &&
        isCallTarget(value.target) &&
        isString(value.text)
      );
    case 'env-reference':
      return (
        hasKeys(value, ['type', 'package', 'name', 'evidence']) &&
        isString(value.package) &&
        isString(value.name)
      );
    case 'topic':
      return (
        hasKeys(value, [
          'type',
          'package',
          'technology',
          'name',
          'direction',
          'confidence',
          'evidence',
        ]) &&
        isString(value.package) &&
        isString(value.technology) &&
        isString(value.name) &&
        oneOf(value.direction, TOPIC_DIRECTIONS) &&
        oneOf(value.confidence, FACT_CONFIDENCES)
      );
    case 'job':
      return (
        hasKeys(value, ['type', 'package', 'technology', 'schedule', 'queue', 'evidence']) &&
        isString(value.package) &&
        isString(value.technology) &&
        isString(value.schedule) &&
        (value.queue === null || isString(value.queue))
      );
    case 'deployment':
      return (
        hasKeys(value, [
          'type',
          'package',
          'file',
          'kind',
          'name',
          'namespace',
          'image',
          'resource',
          'ports',
          'replicas',
          'schedule',
          'labels',
          'evidence',
        ]) &&
        (value.package === null || isString(value.package)) &&
        isString(value.file) &&
        oneOf(value.kind, DEPLOYMENT_KINDS) &&
        isString(value.name) &&
        (value.namespace === null || isString(value.namespace)) &&
        (value.image === null || isString(value.image)) &&
        (value.resource === null ||
          (isRecord(value.resource) &&
            hasKeys(value.resource, ['kind', 'technology', 'label']) &&
            oneOf(value.resource.kind, RESOURCE_KINDS) &&
            isString(value.resource.technology) &&
            isString(value.resource.label))) &&
        Array.isArray(value.ports) &&
        value.ports.every((port: unknown) => Number.isInteger(port) && (port as number) > 0) &&
        (value.replicas === null ||
          (Number.isInteger(value.replicas) && (value.replicas as number) >= 0)) &&
        (value.schedule === null || isString(value.schedule)) &&
        isRecord(value.labels) &&
        Object.values(value.labels).every(isString)
      );
    case 'relation':
      return (
        hasKeys(value, ['type', 'kind', 'from', 'to', 'confidence', 'reason', 'evidence']) &&
        value.kind === 'depends-on' &&
        isRef(value.from) &&
        isRef(value.to) &&
        oneOf(value.confidence, FACT_CONFIDENCES) &&
        isString(value.reason)
      );
    default:
      return false;
  }
}

/** Strict structural check of one analyzer-emitted gap. */
export function isCoverageGap(value: unknown): value is CoverageGap {
  return (
    isRecord(value) &&
    hasKeys(value, ['path', 'reason']) &&
    isString(value.path) &&
    oneOf(value.reason, GAP_REASONS)
  );
}
