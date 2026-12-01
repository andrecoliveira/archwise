import type { IncomingMessage, ServerResponse } from 'node:http';
import type { SessionService } from '@archwise/application';
import { json } from './http.js';
import { BodyTooLarge, readBody } from './session-routes.js';

/*
 * Attestations (spec 2026-11-30 §9): `GET /api/v1/attestations`, and `PUT` or `DELETE`
 * `/api/v1/attestations/{node|edge}/{url-encoded view id}`. Behind the session capability;
 * mutations also need a same-origin `Origin`, and `PUT` a JSON body of at most 4 KiB.
 */

const PREFIX = '/api/v1/attestations';
const MAX_ATTESTATION_BODY_BYTES = 4096;

export function isAttestationRoute(pathname: string): boolean {
  return pathname === PREFIX || pathname.startsWith(`${PREFIX}/`);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export async function handleAttestationRoute(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  context: { readonly sessions: SessionService | null; readonly origin: string },
): Promise<void> {
  const head = req.method === 'HEAD';
  if (pathname === PREFIX) {
    if (req.method !== 'GET' && !head) {
      json(res, 405, { error: 'Method not allowed' });
      return;
    }
    if (context.sessions === null) {
      json(res, 503, { error: 'The local store is disabled in this run' }, head);
      return;
    }
    json(res, 200, { attestations: context.sessions.attestations() }, head);
    return;
  }
  const match = /^\/api\/v1\/attestations\/(node|edge)\/([^/]+)$/.exec(pathname);
  if (!match) {
    json(res, 404, { error: 'Not found' });
    return;
  }
  if (req.method !== 'PUT' && req.method !== 'DELETE') {
    json(res, 405, { error: 'Method not allowed' });
    return;
  }
  if (req.headers.origin !== context.origin) {
    json(res, 403, { error: 'Same-origin request required' });
    return;
  }
  let subjectId: string;
  try {
    subjectId = decodeURIComponent(match[2]!);
  } catch {
    json(res, 400, { error: 'Invalid subject' });
    return;
  }
  const kind = match[1] as 'node' | 'edge';
  if (context.sessions === null) {
    json(res, 503, { error: 'The local store is disabled in this run' });
    return;
  }
  if (req.method === 'DELETE') {
    if (context.sessions.unattest(kind, subjectId)) {
      res.statusCode = 204;
      res.end();
    } else {
      json(res, 404, { error: 'Not found' });
    }
    return;
  }
  if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
    json(res, 415, { error: 'JSON required' });
    return;
  }
  let body: unknown;
  try {
    body = JSON.parse(await readBody(req, MAX_ATTESTATION_BODY_BYTES));
  } catch (error) {
    if (error instanceof BodyTooLarge) json(res, 413, { error: 'Body too large' });
    else json(res, 400, { error: 'Invalid JSON' });
    return;
  }
  if (!isRecord(body)) {
    json(res, 422, { error: 'invalid-attestation' });
    return;
  }
  const result = context.sessions.attest(kind, subjectId, {
    verdict: body.verdict,
    note: body.note,
  });
  if (result.ok) json(res, 200, result.value);
  else json(res, 422, { error: result.error });
}
