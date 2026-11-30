import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, relative, resolve, sep } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { ArchitectureGraph, SessionService } from '@archwise/application';
import { json } from './http.js';
import { handleSessionRoute, isSessionRoute } from './session-routes.js';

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
/**
 * Evidence excerpts of the latest scan (ADR 0008). The server never touches the scanned
 * files: the composition root (the CLI) reads them behind opaque ids.
 */
export interface ExcerptSource {
  /** The served graph: the given graph with an `excerptId` on each evidence item it can read. */
  decorate(graph: ArchitectureGraph): ArchitectureGraph;
  /** The excerpt for an id: null when unknown; `available: false` when the file changed. */
  read(id: string): Promise<{ readonly available: boolean; readonly body: unknown } | null>;
}

export interface ServerOptions {
  readonly webDistPath?: string;
  /** Local session store; null or absent runs without persistence. */
  readonly sessions?: SessionService | null;
  /** Counts of the scan that produced the graph, served at /api/v1/scan as JSON. */
  readonly scan?: object;
  /** Evidence excerpts of the latest scan; absent serves no excerpts. */
  readonly excerpts?: ExcerptSource;
}

const EXCERPT_ROUTE = /^\/api\/v1\/evidence\/excerpt\/([0-9a-f]{64})$/;

function equalSecret(value: string | undefined, secret: string): boolean {
  if (!value) return false;
  const a = Buffer.from(value, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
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
  const served = options.excerpts ? options.excerpts.decorate(graph) : graph;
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
      if (req.method !== 'GET' && !head && !sessionRoute) {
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
      if (sessionRoute) {
        await handleSessionRoute(req, res, url.pathname, {
          sessions: options.sessions ?? null,
          origin: `http://${address}`,
        });
        return;
      }
      if (url.pathname === '/api/v1/graph') {
        json(res, 200, served, head);
        return;
      }
      const excerpt = EXCERPT_ROUTE.exec(url.pathname);
      if (excerpt && options.excerpts) {
        const result = await options.excerpts.read(excerpt[1]!);
        if (!result) {
          json(res, 404, { error: 'Not found' }, head);
          return;
        }
        json(res, result.available ? 200 : 422, result.body, head);
        return;
      }
      if (url.pathname === '/api/v1/scan' && options.scan) {
        json(res, 200, options.scan, head);
        return;
      }
      if (url.pathname === '/api/v1/health') {
        json(res, 200, { name: 'archwise', status: 'ready', graphVersion: graph.version }, head);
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
        new Promise<void>((accept, reject) =>
          server.close((error) => (error ? reject(error) : accept())),
        ),
    });
  } catch (error) {
    server.close();
    throw error;
  }
}
