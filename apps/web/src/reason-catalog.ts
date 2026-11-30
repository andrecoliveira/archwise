import type { GraphEvidence, GraphNode } from './graph-types.js';

/*
 * The reason catalog (spec §5.3): reason codes stay the stored data; the Studio reads each one
 * as a sentence that names its parameter and, when it can, the file and line that state it.
 * A code the catalog does not know renders as the raw code, never as an empty line.
 */

export type SentencePart = { readonly text: string; readonly strong?: true };

export interface ReasonView {
  readonly code: string;
  readonly parts: readonly SentencePart[];
  /** "apps/api/package.json" or "compose.yaml · line 14"; null when no evidence matches. */
  readonly file: string | null;
  readonly known: boolean;
}

export interface ReasonContext {
  /** The component the reason is about, or a relation's source. */
  readonly subject: GraphNode;
  /** A relation's target. */
  readonly target?: GraphNode;
  readonly evidence: readonly GraphEvidence[];
}

type Sentence = (param: string, context: ReasonContext) => SentencePart[];

const plain = (text: string): SentencePart => ({ text });
const strong = (text: string): SentencePart => ({ text, strong: true });
const nameOf = (node: GraphNode | undefined): string => node?.technology ?? node?.label ?? '';

const SENTENCES: Readonly<Record<string, Sentence>> = {
  'client-library': (param, { target }) =>
    param === ''
      ? [plain('a package depends on its client library')]
      : [
          plain('depends on '),
          strong(param),
          plain(target ? `, a ${nameOf(target)} client library` : ', a client library'),
        ],
  'compose-build': (param) => [plain('Compose builds it as service '), strong(param)],
  'compose-depends-on': (_param, { target }) => [
    plain('Compose starts it after '),
    strong(target?.label ?? 'another service'),
  ],
  'compose-image': (_param, { subject }) => [
    plain('Compose runs the '),
    strong(subject.technology ?? subject.label),
    plain(' image'),
  ],
  'compose-service': () => [plain('Compose declares it as a service')],
  'dependency-declared': (_param, { target }) => [
    plain('package.json lists '),
    strong(target?.label ?? 'a workspace package'),
    plain(' as a dependency'),
  ],
  'framework-dependency': (param, { subject }) => {
    const names = param.split(',').filter((name) => name !== '');
    const role = subject.type === 'frontend' ? 'frontend' : 'server';
    if (names.length === 0) return [plain(`depends on a ${role} framework`)];
    if (names.length === 1) {
      return [plain('depends on '), strong(names[0] ?? ''), plain(`, a ${role} framework`)];
    }
    const parts: SentencePart[] = [plain('depends on ')];
    names.forEach((name, index) => {
      if (index > 0) parts.push(plain(index === names.length - 1 ? ' and ' : ', '));
      parts.push(strong(name));
    });
    parts.push(plain(`; the ${role} framework wins`));
    return parts;
  },
  'manifest-declared': () => [plain('its package.json declares it')],
  'prisma-datasource': (_param, { subject, target }) => [
    plain('Prisma datasource is '),
    strong(nameOf(target ?? subject)),
  ],
  'source-import': (param) => [plain('imports '), strong(param)],
  'http-route': (param, { target }) => [
    plain('calls '),
    strong(param),
    plain(target ? `, a route of ${target.label}` : ', a route of another service'),
  ],
  'http-host': (param) => [plain('calls host '), strong(param), plain(', a Compose service')],
  'http-env': (param) => [plain('calls the URL in '), strong(param)],
  'topic-publish': (param, { target }) => [
    plain(target?.technology === 'BullMQ' ? 'adds jobs to ' : 'sends to '),
    strong(param),
  ],
  'topic-consume': (param) => [plain('consumes '), strong(param)],
  'topic-broker': (param, { target }) => [
    plain('a '),
    strong(target?.technology ?? target?.label ?? param),
    plain(' queue'),
  ],
  'job-schedule': (param) => [plain('runs on schedule '), strong(param)],
  dockerfile: (param) =>
    param === ''
      ? [plain('a Dockerfile builds it')]
      : [plain('a Dockerfile builds it from '), strong(param)],
  'k8s-workload': (param) => [plain('Kubernetes runs it as '), strong(param.replace('/', ' '))],
  'k8s-image': (param) => [plain('Kubernetes runs the '), strong(param), plain(' image')],
  'k8s-image-match': (param) => [
    plain('its Kubernetes image '),
    strong(param),
    plain(' is named like this package'),
  ],
};

export const REASON_SENTENCE_FAMILIES: readonly string[] = Object.keys(SENTENCES);

/**
 * Which evidence rules state each family; a reason shows the file of the first item whose rule
 * is listed.
 */
export const REASON_EVIDENCE_KIND: Readonly<Record<string, string | readonly string[]>> = {
  'client-library': 'client-library',
  'compose-build': 'compose-build',
  'compose-depends-on': 'compose-depends-on',
  'compose-image': 'compose-image',
  'compose-service': 'compose-service',
  'dependency-declared': 'package-dependency',
  'framework-dependency': 'framework-dependency',
  'manifest-declared': 'package-manifest',
  'prisma-datasource': 'prisma-datasource',
  'source-import': 'source-import',
  'http-route': 'http-call',
  'http-host': 'http-call',
  'http-env': 'http-call',
  'topic-publish': 'topic-publish',
  'topic-consume': 'topic-consume',
  'topic-broker': ['topic-publish', 'topic-consume'],
  'job-schedule': 'job-schedule',
  dockerfile: 'dockerfile',
  'k8s-workload': 'kubernetes-workload',
  'k8s-image': 'kubernetes-workload',
  'k8s-image-match': 'kubernetes-workload',
};

export function evidenceFile(item: GraphEvidence): string {
  if (item.lines === null) return item.path;
  return item.lines.start === item.lines.end
    ? `${item.path} · line ${item.lines.start}`
    : `${item.path} · lines ${item.lines.start}–${item.lines.end}`;
}

/** Identity of an evidence item across scans: path, rule, analyzer and lines. */
export function evidenceKey(item: GraphEvidence): string {
  return [item.path, item.kind, item.analyzer, item.lines?.start ?? '', item.lines?.end ?? ''].join(
    '\u0000',
  );
}

export function describeReason(code: string, context: ReasonContext): ReasonView {
  const colon = code.indexOf(':');
  const family = colon === -1 ? code : code.slice(0, colon);
  const param = colon === -1 ? '' : code.slice(colon + 1);
  const sentence = Object.hasOwn(SENTENCES, family) ? SENTENCES[family] : undefined;
  if (!sentence) {
    return {
      code,
      parts: [plain(code === '' ? '(no reason recorded)' : code)],
      file: null,
      known: false,
    };
  }
  const kinds = REASON_EVIDENCE_KIND[family] ?? [];
  const item = context.evidence.find((candidate) =>
    typeof kinds === 'string' ? candidate.kind === kinds : kinds.includes(candidate.kind),
  );
  return {
    code,
    parts: sentence(param, context),
    file: item ? evidenceFile(item) : null,
    known: true,
  };
}
