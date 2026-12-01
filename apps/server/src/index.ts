/*
 * The protected loopback server of the Studio (ADR 0005, Phase 5): capability bootstrap, host,
 * origin and fetch-site checks, CSP, the session routes, evidence excerpts and static assets.
 * Importing this module never opens a listener; `startLocalGraphServer` does.
 */
export {
  startLocalGraphServer,
  startStudioServer,
  type LocalServer,
  type ServerOptions,
  type StudioServerOptions,
} from './local-server.js';
export {
  EMPTY_GRAPH,
  PROGRESS_INTERVAL_MS,
  StudioFeed,
  type ChangeTotals,
  type FeedEvent,
  type WatchStatus,
  WATCH_OFF,
  type GraphStage,
  type ScanOutcome,
  type ScanProgress,
  type StudioState,
} from './feed.js';
export type { ExcerptSource } from './excerpt-source.js';
export { json } from './http.js';
export {
  MAX_CONTROL_BODY_BYTES,
  handleControlRoute,
  isControlRoute,
  type WatchControl,
} from './control-routes.js';
export { handleSessionRoute, isSessionRoute } from './session-routes.js';

/** Metadata only: importing this module never opens a listener. */
export function healthPayload(): Readonly<{ name: 'archwise'; status: 'foundation' }> {
  return Object.freeze({ name: 'archwise', status: 'foundation' });
}
export { AiRoutes, isAiRoute, type AiOptions } from './ai-routes.js';
