/*
 * The protected loopback server of the Studio (ADR 0005, Phase 5): capability bootstrap, host,
 * origin and fetch-site checks, CSP, the session routes, evidence excerpts and static assets.
 * Importing this module never opens a listener; `startLocalGraphServer` does.
 */
export {
  startLocalGraphServer,
  type ExcerptSource,
  type LocalServer,
  type ServerOptions,
} from './local-server.js';
export { json } from './http.js';
export { handleSessionRoute, isSessionRoute } from './session-routes.js';

/** Metadata only: importing this module never opens a listener. */
export function healthPayload(): Readonly<{ name: 'archwise'; status: 'foundation' }> {
  return Object.freeze({ name: 'archwise', status: 'foundation' });
}
