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

/** Same number of segments; `:param` on either side matches any one segment. */
export function pathsMatch(call: string, route: string): boolean {
  const a = call.split('/');
  const b = route.split('/');
  return (
    a.length === b.length &&
    a.every((segment, index) => {
      const other = b[index]!;
      return segment === other || segment === ':param' || other === ':param';
    })
  );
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

/**
 * Resolves one call made by `self` against the packages of its own user root (cross-root
 * resolution is Phase 6). Candidates other than `self` decide; `self` alone is dropped.
 */
export function resolveCall<R extends RouteLike>(
  call: { readonly method: string | null; readonly target: CallTarget },
  self: string,
  candidates: readonly CallCandidate<R>[],
): CallResolution<R> {
  const { target } = call;
  let matches: { candidate: CallCandidate<R>; route: R | null }[];
  let reason: (match: { route: R | null }) => string;
  if (target.kind === 'absolute' && target.host !== null) {
    const host = target.host;
    matches = candidates
      .filter((candidate) => candidate.aliases.has(host))
      .map((candidate) => ({ candidate, route: null }));
    reason = () => `http-host:${host}`;
  } else if (target.kind === 'env' && target.env !== null) {
    const env = target.env;
    const name = serviceNameFromEnv(env);
    matches =
      name === null
        ? []
        : candidates
            .filter(
              (candidate) => candidate.aliases.has(name) || lastSegment(candidate.label) === name,
            )
            .map((candidate) => ({ candidate, route: null }));
    reason = () => `http-env:${env}`;
  } else if (target.kind === 'relative') {
    matches = candidates.flatMap((candidate) => {
      const route = candidate.routes.find(
        (item) => pathsMatch(target.path, item.path) && methodMatches(call.method, item.method),
      );
      return route === undefined ? [] : [{ candidate, route }];
    });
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
}
