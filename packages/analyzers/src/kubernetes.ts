import { maskImageReference } from '@archwise/domain';
import type {
  Analyzer,
  AnalyzerCount,
  AnalyzerInput,
  AnalyzerOutput,
  CoverageGap,
  DeploymentKind,
  Fact,
} from '@archwise/application';
import { shouldStop } from '@archwise/application';
import { IMAGE_CATALOG } from './catalog.js';
import { normalizeImage } from './docker-compose.js';
import { basenamePosix } from './paths.js';
import { parseYamlDocumentsWithLines } from './yaml.js';

type Mapping = Record<string, unknown>;
const isMapping = (value: unknown): value is Mapping =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const at = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((current, key) => (isMapping(current) ? current[key] : undefined), value);

const WORKLOADS: ReadonlySet<string> = new Set(['Deployment', 'StatefulSet', 'CronJob']);
const API_VERSION = /^apiVersion:/m;
const KIND = /^kind:/m;

const isPort = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) > 0 && (value as number) <= 65535;

/** Literal string labels only. */
function labelsOf(value: unknown): Record<string, string> {
  if (!isMapping(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

interface Workload {
  fact: Extract<Fact, { type: 'deployment' }>;
  ports: Set<number>;
}

interface Service {
  readonly namespace: string;
  readonly selector: Record<string, string>;
  readonly ports: number[];
}

/** Workloads are one per namespace, kind and name, whichever files declare them. */
const workloadKey = (fact: Extract<Fact, { type: 'deployment' }>): string =>
  `${fact.namespace ?? ''}\u0000${fact.kind}\u0000${fact.name}`;

/**
 * Kubernetes manifests as data (spec 2026-11-30 §5.2): `Deployment`, `StatefulSet` and `CronJob`
 * containers with a literal image, and `Service` ports for the one workload a selector matches.
 * Environment, commands, volumes, annotations and every `Secret` are never read into facts.
 * YAML that is not a Kubernetes manifest is ignored; Helm templates and Kustomize are gaps.
 */
export const kubernetesManifest: Analyzer = Object.freeze({
  descriptor: Object.freeze({
    id: 'kubernetes-manifest',
    version: '1.0.0',
    inputs: Object.freeze({
      fileNames: [],
      extensions: ['.yaml', '.yml'],
      source: true,
      // Only YAML with top-level `apiVersion:` and `kind:` lines is read, charged or reported.
      contentMarkers: ['apiVersion:', 'kind:'],
    }),
    budget: Object.freeze({ timeMs: 10000, maxFiles: 5000 }),
  }),
  analyze(input: AnalyzerInput): AnalyzerOutput {
    const gaps: CoverageGap[] = [];
    const workloads: Workload[] = [];
    const services: Service[] = [];
    let status: 'complete' | 'partial' = 'complete';
    for (const file of input.files) {
      if (shouldStop(input)) {
        status = 'partial';
        break;
      }
      const name = basenamePosix(file.path);
      if (name === 'kustomization.yaml' || name === 'kustomization.yml') {
        gaps.push({ path: file.path, reason: 'unsupported' });
        continue;
      }
      if (!API_VERSION.test(file.text) || !KIND.test(file.text)) continue;
      if (file.text.includes('{{')) {
        gaps.push({ path: file.path, reason: 'unsupported' });
        continue;
      }
      const documents = parseYamlDocumentsWithLines(file.text);
      if (documents === null) {
        gaps.push({ path: file.path, reason: 'invalid-syntax' });
        continue;
      }
      for (const document of documents) {
        const value = document.value;
        const kind = at(value, 'kind');
        const declared = at(value, 'metadata', 'namespace');
        const namespace = typeof declared === 'string' && declared !== '' ? declared : null;
        if (kind === 'Service') {
          const selector = labelsOf(at(value, 'spec', 'selector'));
          const list = at(value, 'spec', 'ports');
          const ports = (Array.isArray(list) ? list : []).flatMap((entry: unknown) =>
            [at(entry, 'port'), at(entry, 'targetPort')].filter(isPort),
          );
          if (Object.keys(selector).length > 0) {
            services.push({ namespace: namespace ?? '', selector, ports });
          }
          continue;
        }
        if (typeof kind !== 'string' || !WORKLOADS.has(kind)) continue;
        const workloadName = at(value, 'metadata', 'name');
        if (typeof workloadName !== 'string' || workloadName === '') continue;
        const cron = kind === 'CronJob';
        const pod = cron
          ? at(value, 'spec', 'jobTemplate', 'spec', 'template')
          : at(value, 'spec', 'template');
        const containers = at(pod, 'spec', 'containers');
        const replicas = at(value, 'spec', 'replicas');
        const schedule = at(value, 'spec', 'schedule');
        const labels = cron ? {} : labelsOf(at(pod, 'metadata', 'labels'));
        const lines = document.lines([]);
        for (const container of Array.isArray(containers) ? containers : []) {
          const image = at(container, 'image');
          if (typeof image !== 'string' || image === '') continue;
          const portList = at(container, 'ports');
          const ports = new Set(
            (Array.isArray(portList) ? portList : [])
              .map((entry: unknown) => at(entry, 'containerPort'))
              .filter(isPort),
          );
          const entry = IMAGE_CATALOG.find((item) => item.image === normalizeImage(image));
          workloads.push({
            ports,
            fact: {
              type: 'deployment',
              package: null,
              file: file.path,
              kind: kind as DeploymentKind,
              name: workloadName,
              namespace,
              image: maskImageReference(image),
              resource: entry
                ? { kind: entry.kind, technology: entry.technology, label: entry.label }
                : null,
              ports: [],
              replicas:
                Number.isInteger(replicas) && (replicas as number) >= 0
                  ? (replicas as number)
                  : null,
              schedule:
                cron && typeof schedule === 'string' && schedule.trim() !== '' ? schedule : null,
              labels,
              evidence: [{ path: file.path, lines, ruleId: 'kubernetes-workload' }],
            },
          });
        }
      }
    }
    // A Service's ports belong to the one workload (namespace, kind, name) its selector matches
    // by label containment, in the same namespace. Workloads are indexed by label, so each
    // selector costs the size of its rarest label's workload list, never every workload.
    const byLabel = new Map<string, Workload[]>();
    for (const workload of workloads) {
      for (const [key, value] of Object.entries(workload.fact.labels)) {
        const index = `${workload.fact.namespace ?? ''}\u0000${key}\u0000${value}`;
        const list = byLabel.get(index);
        if (list) list.push(workload);
        else byLabel.set(index, [workload]);
      }
    }
    let ambiguous = 0;
    for (const service of services) {
      if (shouldStop(input)) {
        status = 'partial';
        break;
      }
      const lists = Object.entries(service.selector).map(
        ([key, value]) => byLabel.get(`${service.namespace}\u0000${key}\u0000${value}`) ?? [],
      );
      const [rarest] = [...lists].sort((a, b) => a.length - b.length);
      const matches = (rarest ?? []).filter((workload) =>
        Object.entries(service.selector).every(
          ([key, value]) => workload.fact.labels[key] === value,
        ),
      );
      const names = new Set(matches.map((workload) => workloadKey(workload.fact)));
      if (names.size === 1) {
        for (const match of matches) for (const port of service.ports) match.ports.add(port);
      } else if (names.size > 1) ambiguous += 1;
    }
    const counts: AnalyzerCount[] =
      ambiguous > 0 ? [{ code: 'ambiguous-selector', package: null, count: ambiguous }] : [];
    const facts: Fact[] = workloads.map((workload) => ({
      ...workload.fact,
      ports: [...workload.ports].sort((a, b) => a - b),
    }));
    return { status, facts, gaps, counts };
  },
});
