import { compareCodeUnits } from '@archwise/domain';
import type { CallTarget } from './analyzer.js';

/** What resolution reads of a route; the resolver passes its own route records through. */
export interface RouteLike {
  readonly method: string;
  readonly path: string;
}

/*
 * Resolving an outbound HTTP call to one service (spec 2026-11-24 §6). The rules are tried in
 * order: host literal, environment name, then route match for relative URLs. Each applies to
 * one kind of target, so at most one rule speaks for a call: no candidate leaves the call
 * unresolved, one candidate wins, two or more are ambiguous and draw nothing.
 */

const FRAMEWORK_PREFIXES = ['NEXT_PUBLIC_', 'NUXT_PUBLIC_', 'VITE_', 'REACT_APP_', 'PUBLIC_'];
const URL_SUFFIXES = ['_BASE_URL', '_API_URL', '_URL', '_HOST', '_ORIGIN'];

/**
 * The service name an env name points at: `NEXT_PUBLIC_API_URL` → `api`. Drops one framework
 * prefix, then the longest URL suffix that leaves something behind; null when nothing is left.
 */
export function serviceNameFromEnv(name: string): string | null {
  let rest = name;
  const prefix = FRAMEWORK_PREFIXES.find((candidate) => rest.startsWith(candidate));
  if (prefix !== undefined) rest = rest.slice(prefix.length);
  const suffix = URL_SUFFIXES.filter(
    (candidate) => rest.endsWith(candidate) && rest.length > candidate.length,
  ).sort((a, b) => b.length - a.length)[0];
  if (suffix !== undefined) rest = rest.slice(0, -suffix.length);
  return rest === '' ? null : rest.toLowerCase().replaceAll('_', '-');
}

const PARAM = ':param';

/**
 * Same number of segments, `:param` on either side matching any one segment, and at least one
 * literal segment equal on both sides: a path that is all parameters (`/${x}`) matches nothing,
 * so a computed URL never lands on an arbitrary route.
 */
export function pathsMatch(call: string, route: string): boolean {
  return segmentsMatch(call.split('/').slice(1), route.split('/').slice(1));
}

function segmentsMatch(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  if (a.length === 1 && a[0] === '' && b[0] === '') return true; // both are '/'
  let literal = false;
  for (let index = 0; index < a.length; index += 1) {
    const x = a[index]!;
    const y = b[index]!;
    if (x === y && x !== PARAM) literal = true;
    else if (x !== PARAM && y !== PARAM) return false;
  }
  return literal;
}

export interface CallCandidate<R extends RouteLike = RouteLike> {
  readonly id: string;
  readonly label: string;
  /** Compose service names linked to the package. */
  readonly aliases: ReadonlySet<string>;
  /** Sorted by path, then method, then place. */
  readonly routes: readonly R[];
}

export type CallResolution<R extends RouteLike = RouteLike> =
  | {
      readonly kind: 'resolved';
      readonly target: string;
      readonly reason: string;
      readonly route: R | null;
    }
  | { readonly kind: 'ambiguous'; readonly labels: readonly string[] }
  /** The only match is the caller itself: nothing is drawn or listed. */
  | { readonly kind: 'self' }
  | { readonly kind: 'unresolved' };

const lastSegment = (name: string): string => name.slice(name.lastIndexOf('/') + 1);

const methodMatches = (call: string | null, route: string): boolean =>
  call === null || route === 'ANY' || route === call.toUpperCase();

interface IndexedRoute<R extends RouteLike> {
  readonly candidate: CallCandidate<R>;
  readonly route: R;
  readonly segments: readonly string[];
}

/**
 * Resolves the calls of one user root (cross-root resolution is Phase 6). The candidates are
 * indexed once, so each call costs a lookup by alias or name plus a scan of the routes with the
 * same segment count and first segment, never every route of the workspace.
 */
export function createCallResolver<R extends RouteLike>(
  candidates: readonly CallCandidate<R>[],
): (
  call: { readonly method: string | null; readonly target: CallTarget },
  self: string,
) => CallResolution<R> {
  const byAlias = new Map<string, CallCandidate<R>[]>();
  const byName = new Map<string, CallCandidate<R>[]>();
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  // Routes by segment count, then by first segment (`:param` first segments under PARAM).
  const routes = new Map<number, Map<string, IndexedRoute<R>[]>>();
  for (const candidate of candidates) {
    for (const alias of candidate.aliases) push(byAlias, alias, candidate);
    push(byName, lastSegment(candidate.label), candidate);
    for (const route of candidate.routes) {
      const segments = route.path.split('/').slice(1);
      const byFirst = routes.get(segments.length) ?? new Map<string, IndexedRoute<R>[]>();
      routes.set(segments.length, byFirst);
      push(byFirst, segments[0]!, { candidate, route, segments });
    }
  }
  const routesFor = (segments: readonly string[]): IndexedRoute<R>[] => {
    const byFirst = routes.get(segments.length);
    if (!byFirst) return [];
    const first = segments[0]!;
    if (first === PARAM) return [...byFirst.values()].flat();
    return [...(byFirst.get(first) ?? []), ...(byFirst.get(PARAM) ?? [])];
  };
  return (call, self) => {
    const { target } = call;
    let matches: { candidate: CallCandidate<R>; route: R | null }[];
    let reason: (match: { route: R | null }) => string;
    if (target.kind === 'absolute' && target.host !== null) {
      const host = target.host;
      matches = (byAlias.get(host) ?? []).map((candidate) => ({ candidate, route: null }));
      reason = () => `http-host:${host}`;
    } else if (target.kind === 'env' && target.env !== null) {
      const env = target.env;
      const name = serviceNameFromEnv(env);
      const found =
        name === null ? [] : [...(byAlias.get(name) ?? []), ...(byName.get(name) ?? [])];
      matches = [...new Set(found)].map((candidate) => ({ candidate, route: null }));
      reason = () => `http-env:${env}`;
    } else if (target.kind === 'relative') {
      const segments = target.path.split('/').slice(1);
      // First matching route per candidate, in the candidate's route order.
      const best = new Map<CallCandidate<R>, { route: R; rank: number }>();
      for (const item of routesFor(segments)) {
        if (!methodMatches(call.method, item.route.method)) continue;
        if (!segmentsMatch(segments, item.segments)) continue;
        const rank = item.candidate.routes.indexOf(item.route);
        const current = best.get(item.candidate);
        if (!current || rank < current.rank) best.set(item.candidate, { route: item.route, rank });
      }
      // A relative URL is same-origin: when the caller serves a match itself, that is the
      // call's most likely target, so nothing is drawn or listed (review of PR 2b).
      if ([...best.keys()].some((candidate) => candidate.id === self)) return { kind: 'self' };
      matches = [...best].map(([candidate, { route }]) => ({ candidate, route }));
      reason = ({ route }) =>
        `http-route:${call.method?.toUpperCase() ?? route?.method ?? 'ANY'} ${route?.path ?? target.path}`;
    } else {
      return { kind: 'unresolved' };
    }
    const others = matches.filter((match) => match.candidate.id !== self);
    if (others.length === 1) {
      const [only] = others;
      return {
        kind: 'resolved',
        target: only!.candidate.id,
        reason: reason(only!),
        route: only!.route,
      };
    }
    if (others.length > 1) {
      return {
        kind: 'ambiguous',
        labels: [...new Set(others.map((match) => match.candidate.label))].sort(compareCodeUnits),
      };
    }
    return matches.length > 0 ? { kind: 'self' } : { kind: 'unresolved' };
  };
}

/** One call against `candidates`; `createCallResolver` is the form to use for many calls. */
export function resolveCall<R extends RouteLike>(
  call: { readonly method: string | null; readonly target: CallTarget },
  self: string,
  candidates: readonly CallCandidate<R>[],
): CallResolution<R> {
  return createCallResolver(candidates)(call, self);
}
