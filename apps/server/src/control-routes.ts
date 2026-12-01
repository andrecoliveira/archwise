import type { IncomingMessage, ServerResponse } from 'node:http';
import { json } from './http.js';
import { BodyTooLarge, readBody } from './session-routes.js';

/*
 * Watch-mode controls (spec 2026-11-30 §6): pause or resume watching, and rescan. Behind the
 * session capability like every API route; they also need a same-origin `Origin`, a JSON
 * content type and a body of at most 1 KiB.
 */

export const MAX_CONTROL_BODY_BYTES = 1024;

export interface WatchControl {
  setPaused(paused: boolean): void;
  /** `busy` while a scan runs. */
  rescan(fresh: boolean): 'started' | 'busy';
}

const ROUTES = new Set(['/api/v1/watch', '/api/v1/rescan']);

export function isControlRoute(pathname: string): boolean {
  return ROUTES.has(pathname);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export async function handleControlRoute(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  context: { readonly control: WatchControl | null; readonly origin: string },
): Promise<void> {
  if (req.method !== 'POST') {
    json(res, 405, { error: 'Method not allowed' });
    return;
  }
  if (req.headers.origin !== context.origin) {
    json(res, 403, { error: 'Same-origin request required' });
    return;
  }
  if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
    json(res, 415, { error: 'JSON required' });
    return;
  }
  let body: unknown;
  try {
    body = JSON.parse(await readBody(req, MAX_CONTROL_BODY_BYTES));
  } catch (error) {
    if (error instanceof BodyTooLarge) json(res, 413, { error: 'Body too large' });
    else json(res, 400, { error: 'Invalid JSON' });
    return;
  }
  if (context.control === null) {
    json(res, 404, { error: 'Not found' });
    return;
  }
  const key = pathname === '/api/v1/watch' ? 'paused' : 'fresh';
  if (!isRecord(body) || typeof body[key] !== 'boolean' || Object.keys(body).length !== 1) {
    json(res, 422, { error: `Expected {"${key}": boolean}` });
    return;
  }
  if (key === 'paused') {
    context.control.setPaused(body.paused as boolean);
  } else if (context.control.rescan(body.fresh as boolean) === 'busy') {
    json(res, 409, { error: 'A scan is running' });
    return;
  }
  res.statusCode = 204;
  res.end();
}
