import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, relative, resolve, sep } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { ArchitectureGraph, GraphChanges, SessionService } from '@archwise/application';
import { json } from './http.js';
import type { ExcerptSource } from './excerpt-source.js';
import { StudioFeed, type FeedEvent } from './feed.js';
import { handleSessionRoute, isSessionRoute } from './session-routes.js';
import { handleControlRoute, isControlRoute, type WatchControl } from './control-routes.js';
import { handleAttestationRoute, isAttestationRoute } from './attestation-routes.js';
import { AiRoutes, isAiRoute, type AiOptions } from './ai-routes.js';

const HOST = '127.0.0.1';
const MAX_PATH_LENGTH = 2048;
const MAX_COOKIE_LENGTH = 4096;
const MAX_ASSET_BYTES = 5 * 1024 * 1024;
const ASSET_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export interface LocalServer {
  readonly address: string;
  readonly bootstrapUrl: string;
  readonly port: number;
  close(): Promise<void>;
}
export interface ServerOptions {
  readonly webDistPath?: string;
  /** Local session store; null or absent runs without persistence. */
  readonly sessions?: SessionService | null;
  /** Counts of the scan that produced the graph, served at /api/v1/scan as JSON. */
  readonly scan?: object;
  /** Evidence excerpts of the latest scan; absent serves no excerpts. */
  readonly excerpts?: ExcerptSource;
  /** How the graph differs from the previous revision, served at /api/v1/changes. */
  readonly changes?: GraphChanges | null;
  /** Optional AI behind `/api/v1/ai/*`; absent reports no provider configured. */
  readonly ai?: AiOptions;
}

/** Options of the live server; the graph, scan, excerpts and sessions come from the feed. */
export interface StudioServerOptions {
  readonly webDistPath?: string;
  /** Watch-mode controls behind `/api/v1/watch` and `/api/v1/rescan`; absent answers 404. */
  readonly control?: WatchControl;
  /** Milliseconds between `ping` events on open streams (default 15 s). */
  readonly heartbeatMs?: number;
  /** Concurrent event streams; more are refused with 429 (default 8). */
  readonly maxStreams?: number;
  /** Optional AI behind `/api/v1/ai/*`; absent reports no provider configured. */
  readonly ai?: AiOptions;
}

const EXCERPT_ROUTE = /^\/api\/v1\/evidence\/excerpt\/([0-9a-f]{64})$/;

function equalSecret(value: string | undefined, secret: string): boolean {
  if (!value) return false;
  const a = Buffer.from(value, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * A store that cannot write (a full disk, a lock held too long, a failing device) answers 503
 * with a stable code, never a generic 500. Nothing is lost: the Studio keeps the change and
 * saves it on the next one (Phase 10b). No error text is sent: it can name paths.
 */
export async function storeGuarded(res: ServerResponse, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    // Only the store's own failures; a programming error still surfaces as a 500.
    if (!isStoreError(error)) throw error;
    const code = (error as { errcode?: unknown }).errcode;
    process.stderr.write(
      `Local store write failed (SQLite code ${typeof code === 'number' ? code : 'unknown'}).\n`,
    );
    if (!res.headersSent) json(res, 503, { error: 'store-unavailable' });
    else res.end();
  }
}

/** node:sqlite reports every database failure (full, busy, locked, I/O) with this code. */
function isStoreError(error: unknown): boolean {
  return error instanceof Error && (error as { code?: unknown }).code === 'ERR_SQLITE_ERROR';
}

function securityHeaders(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  );
}

function authorized(req: IncomingMessage, secret: string): boolean {
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ') && equalSecret(auth.slice(7), secret)) return true;
  const raw = req.headers.cookie;
  if (!raw || raw.length > MAX_COOKIE_LENGTH) return false;
  const cookie = raw
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('archwise_session='));
  return equalSecret(cookie?.slice('archwise_session='.length), secret);
}

async function asset(
  res: ServerResponse,
  rootInput: string,
  pathname: string,
  head: boolean,
): Promise<void> {
  const file = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (
    !file ||
    file.includes('\\') ||
    file.split('/').some((part) => !part || part === '.' || part === '..' || part.startsWith('.'))
  ) {
    json(res, 404, { error: 'Not found' }, head);
    return;
  }
  const mime = ASSET_TYPES[extname(file).toLowerCase()];
  if (!mime) {
    json(res, 404, { error: 'Not found' }, head);
    return;
  }
  try {
    const root = await realpath(rootInput);
    const target = await realpath(resolve(root, file));
    const rel = relative(root, target);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith(sep)) {
      json(res, 404, { error: 'Not found' }, head);
      return;
    }
    const info = await stat(target);
    if (!info.isFile() || info.size > MAX_ASSET_BYTES) {
      json(res, 404, { error: 'Not found' }, head);
      return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', mime);
    res.end(head ? undefined : await readFile(target));
  } catch {
    json(res, 404, { error: 'Not found' }, head);
  }
}

/** Bind a read-only API on loopback; never expose workspace filesystem paths as routes. */
export async function startLocalGraphServer(
  graph: ArchitectureGraph,
  options: ServerOptions = {},
): Promise<LocalServer> {
  const feed = new StudioFeed();
  feed.publish({
    graph,
    stage: 'complete',
    ...(options.scan ? { scan: options.scan } : {}),
    ...(options.excerpts ? { excerpts: options.excerpts } : {}),
    sessions: options.sessions ?? null,
    changes: options.changes ?? null,
  });
  feed.finish({ ok: true });
  return startStudioServer(feed, {
    ...(options.webDistPath ? { webDistPath: options.webDistPath } : {}),
    ...(options.ai ? { ai: options.ai } : {}),
  });
}

/**
 * Bind the Studio's read-only API on loopback for a live scan: every request reads the feed's
 * current state, and `/api/v1/events` streams its changes. Never exposes filesystem paths.
 */
export async function startStudioServer(
  feed: StudioFeed,
  options: StudioServerOptions = {},
): Promise<LocalServer> {
  if (options.webDistPath) {
    try {
      if (!(await stat(resolve(options.webDistPath, 'index.html'))).isFile())
        throw new Error('Invalid assets');
    } catch {
      throw new Error(
        'Browser assets unavailable. Build @archwise/web before starting the Studio.',
      );
    }
  }
  // The served graph carries excerpt ids; the caller's graph (stored in sessions) does not.
  let served: { number: number; graph: ArchitectureGraph } | null = null;
  const servedGraph = (): ArchitectureGraph => {
    const state = feed.state();
    if (served?.number !== state.number) {
      served = {
        number: state.number,
        graph: state.excerpts ? state.excerpts.decorate(state.graph) : state.graph,
      };
    }
    return served.graph;
  };
  const heartbeatMs = options.heartbeatMs ?? 15_000;
  const maxStreams = options.maxStreams ?? 8;
  /** Open streams with their cleanup, so closing never writes to an ended response. */
  const streams = new Map<ServerResponse, () => void>();
  /** A client that stops reading is dropped once this much is buffered for it. */
  const MAX_BUFFERED = 1_048_576;
  let eventId = 0;
  const frame = (event: string, data: unknown): string =>
    `id: ${++eventId}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const frameOf = (event: FeedEvent): string => {
    switch (event.type) {
      case 'progress':
        return frame('progress', event.progress);
      case 'graph':
        return frame('graph', { number: event.number, stage: event.stage, changes: event.changes });
      case 'done':
        return frame('done', event.outcome);
      case 'begin':
        return frame('begin', {});
      case 'watch':
        return frame('watch', event.watch);
    }
  };
  const stream = (req: IncomingMessage, res: ServerResponse): void => {
    if (streams.size >= maxStreams) {
      json(res, 429, { error: 'Too many event streams' });
      return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    // A (re)connect gets the latest state, never a replay of history (`Last-Event-ID` is moot).
    const state = feed.state();
    res.write('retry: 2000\n\n');
    res.write(
      frame('graph', {
        number: state.number,
        stage: state.stage,
        changes: state.changes?.totals ?? null,
      }),
    );
    const progress = feed.progress();
    if (progress) res.write(frame('progress', progress));
    const outcome = feed.outcome();
    if (outcome) res.write(frame('done', outcome));
    res.write(frame('watch', feed.watch()));
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      clearInterval(heartbeat);
      unsubscribe();
      streams.delete(res);
    };
    const send = (text: string): void => {
      if (ended || res.writableEnded || res.destroyed) return;
      res.write(text);
      // A stalled client must not make the server buffer without bound.
      if (res.writableLength > MAX_BUFFERED) {
        end();
        res.destroy();
      }
    };
    const unsubscribe = feed.subscribe((event) => send(frameOf(event)));
    const heartbeat = setInterval(() => send(frame('ping', {})), heartbeatMs);
    streams.set(res, end);
    req.once('close', end);
    res.once('close', end);
  };
  const ai = new AiRoutes(options.ai ?? { provider: null });
  const session = randomBytes(32).toString('hex');
  const bootstrap = randomBytes(32).toString('hex');
  let bootstrapUsed = false;
  let address = '';
  const server = createServer((req, res) => {
    void (async () => {
      securityHeaders(res);
      if (!req.url || req.url.length > MAX_PATH_LENGTH) {
        json(res, 400, { error: 'Invalid request' });
        return;
      }
      if (req.headers.host !== address) {
        json(res, 403, { error: 'Invalid host' });
        return;
      }
      const origin = req.headers.origin;
      if (origin && origin !== `http://${address}`) {
        json(res, 403, { error: 'Invalid origin' });
        return;
      }
      if (req.headers['sec-fetch-site'] === 'cross-site') {
        json(res, 403, { error: 'Cross-site denied' });
        return;
      }
      const head = req.method === 'HEAD';
      let url: URL;
      try {
        url = new URL(req.url, `http://${address}`);
      } catch {
        json(res, 400, { error: 'Invalid URL' });
        return;
      }
      const sessionRoute = isSessionRoute(url.pathname);
      const controlRoute = isControlRoute(url.pathname);
      const attestationRoute = isAttestationRoute(url.pathname);
      const aiRoute = isAiRoute(url.pathname);
      if (
        req.method !== 'GET' &&
        !head &&
        !sessionRoute &&
        !controlRoute &&
        !attestationRoute &&
        !aiRoute
      ) {
        json(res, 405, { error: 'Method not allowed' });
        return;
      }
      if (url.pathname.startsWith('/session/')) {
        const submitted = url.pathname.slice('/session/'.length);
        if (
          req.method !== 'GET' ||
          bootstrapUsed ||
          url.search ||
          !equalSecret(submitted, bootstrap)
        ) {
          json(res, 403, { error: 'Invalid or used bootstrap token' });
          return;
        }
        bootstrapUsed = true;
        res.statusCode = 303;
        res.setHeader(
          'Set-Cookie',
          `archwise_session=${session}; HttpOnly; SameSite=Strict; Path=/`,
        );
        res.setHeader('Location', '/');
        res.end();
        return;
      }
      if (!authorized(req, session)) {
        json(res, 401, { error: 'Unauthorized' }, head);
        return;
      }
      if (url.search) {
        json(res, 400, { error: 'Query parameters not supported' }, head);
        return;
      }
      if (aiRoute) {
        await ai.handle(req, res, url.pathname, {
          graph: servedGraph,
          origin: `http://${address}`,
        });
        return;
      }
      if (attestationRoute) {
        await storeGuarded(res, () =>
          handleAttestationRoute(req, res, url.pathname, {
            sessions: feed.state().sessions,
            origin: `http://${address}`,
          }),
        );
        return;
      }
      if (controlRoute) {
        await handleControlRoute(req, res, url.pathname, {
          control: options.control ?? null,
          origin: `http://${address}`,
        });
        return;
      }
      if (sessionRoute) {
        await storeGuarded(res, () =>
          handleSessionRoute(req, res, url.pathname, {
            sessions: feed.state().sessions,
            origin: `http://${address}`,
          }),
        );
        return;
      }
      if (url.pathname === '/api/v1/events' && !head) {
        stream(req, res);
        return;
      }
      if (url.pathname === '/api/v1/status') {
        const state = feed.state();
        json(
          res,
          200,
          {
            graph: {
              number: state.number,
              stage: state.stage,
              changes: state.changes?.totals ?? null,
            },
            progress: feed.progress(),
            done: feed.outcome(),
            watch: feed.watch(),
          },
          head,
        );
        return;
      }
      if (url.pathname === '/api/v1/graph') {
        json(res, 200, servedGraph(), head);
        return;
      }
      if (url.pathname === '/api/v1/revisions') {
        // The revision timeline (Phase 7c): ids, parents and labels from scan records.
        const sessions = feed.state().sessions;
        json(
          res,
          200,
          sessions
            ? { storeEnabled: true, revisions: sessions.timeline() }
            : { storeEnabled: false, revisions: [] },
          head,
        );
        return;
      }
      if (url.pathname === '/api/v1/changes') {
        // Ids only: the same ids the graph already serves.
        json(res, 200, { number: feed.state().number, changes: feed.state().changes }, head);
        return;
      }
      const excerpt = EXCERPT_ROUTE.exec(url.pathname);
      const excerpts = feed.state().excerpts;
      if (excerpt && excerpts) {
        const result = await excerpts.read(excerpt[1]!);
        if (!result) {
          json(res, 404, { error: 'Not found' }, head);
          return;
        }
        json(res, result.available ? 200 : 422, result.body, head);
        return;
      }
      const scan = feed.state().scan;
      if (url.pathname === '/api/v1/scan' && scan) {
        json(res, 200, scan, head);
        return;
      }
      if (url.pathname === '/api/v1/health') {
        json(res, 200, { name: 'archwise', status: 'ready', graphVersion: 2 }, head);
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        json(res, 404, { error: 'Not found' }, head);
        return;
      }
      if (options.webDistPath) {
        await asset(res, options.webDistPath, url.pathname, head);
        return;
      }
      json(res, 503, { error: 'Browser bundle is not built; API is ready' }, head);
    })().catch(() => {
      if (!res.headersSent) json(res, 500, { error: 'Internal server error' });
      else res.end();
    });
  });
  try {
    await new Promise<void>((accept, reject) => {
      server.once('error', reject);
      server.listen(0, HOST, () => {
        server.off('error', reject);
        accept();
      });
    });
    const port = (server.address() as AddressInfo).port;
    address = `${HOST}:${port}`;
    return Object.freeze({
      address: `http://${address}`,
      bootstrapUrl: `http://${address}/session/${bootstrap}`,
      port,
      close: () =>
        new Promise<void>((accept, reject) => {
          // Open event streams would keep the server open: end them first.
          for (const [response, end] of [...streams]) {
            end();
            response.end();
          }
          server.close((error) => (error ? reject(error) : accept()));
          server.closeAllConnections();
        }),
    });
  } catch (error) {
    server.close();
    throw error;
  }
}
