import { afterEach, expect, test, vi } from 'vitest';
import {
  attestationKey,
  codeLine,
  crossRepositoryOf,
  fetchAttestations,
  orphanAttestations,
  rejectedIds,
  sendAttestation,
  statusLine,
  verdictLine,
  type Attestation,
} from './cross-repository.js';
import { crossRepositorySummary as summary } from './graph-fixtures.js';

afterEach(() => vi.unstubAllGlobals());

const attestation = (subjectId: string, verdict: 'confirmed' | 'rejected'): Attestation => ({
  subjectKind: 'edge',
  subjectId,
  verdict,
  note: null,
  createdAt: '2026-11-30T00:00:00.000Z',
  updatedAt: '2026-11-30T00:00:00.000Z',
});

test('reads the summary of a served graph, and nothing from an invalid one', () => {
  expect(crossRepositoryOf({ crossRepository: summary })).toEqual(summary);
  expect(crossRepositoryOf({})).toBeNull();
  expect(crossRepositoryOf({ crossRepository: { ...summary, totals: {} } })).toBeNull();
  expect(
    crossRepositoryOf({
      crossRepository: { ...summary, relations: [{ edgeId: 'x', status: 'maybe', reasons: [] }] },
    }),
  ).toBeNull();
});

test('words statuses, codes and verdicts', () => {
  expect(statusLine('confirmed')).toBe('Confirmed: evidence names both ends');
  expect(statusLine('inferred')).toBe('Inferred: a rule matched declared names');
  expect(codeLine('no-matching-service')).toBe('matches no service in the workspace');
  expect(codeLine('future-code')).toBe('future-code');
  expect(verdictLine(attestation('x', 'confirmed'))).toBe('Confirmed by you');
  expect(verdictLine(attestation('x', 'rejected'))).toBe('Rejected by you');
  expect(verdictLine(undefined)).toBeNull();
});

test('orphans are attestations whose subject left the graph; rejections are drawn', () => {
  const map = new Map([
    [attestationKey('edge', 'calls:a->b'), attestation('calls:a->b', 'rejected')],
    [attestationKey('edge', 'gone'), attestation('gone', 'confirmed')],
  ]);
  expect(
    orphanAttestations(map, { nodes: [{ id: 'a' }], edges: [{ id: 'calls:a->b' }] }).map(
      (item) => item.subjectId,
    ),
  ).toEqual(['gone']);
  expect([...rejectedIds(map)]).toEqual(['calls:a->b']);
});

test('the client lists, puts and deletes; a store-less server lists nothing', async () => {
  const calls: [string, RequestInit | undefined][] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init?: RequestInit) => {
      calls.push([path, init]);
      if (path === '/api/v1/attestations') {
        return Promise.resolve(
          new Response(
            JSON.stringify({ attestations: [attestation('e', 'confirmed'), { junk: true }] }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(null, { status: init?.method === 'DELETE' ? 404 : 200 }));
    }),
  );
  const listed = await fetchAttestations();
  expect([...listed!.keys()]).toEqual(['edge:e']);
  expect(await sendAttestation('edge', 'calls:a->b', 'rejected')).toBe(true);
  expect(await sendAttestation('edge', 'calls:a->b', null)).toBe(true);
  expect(calls.slice(1).map(([path, init]) => [path, init?.method, init?.body])).toEqual([
    ['/api/v1/attestations/edge/calls%3Aa-%3Eb', 'PUT', '{"verdict":"rejected"}'],
    ['/api/v1/attestations/edge/calls%3Aa-%3Eb', 'DELETE', undefined],
  ]);
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response('{}', { status: 503 }))),
  );
  expect(await fetchAttestations()).toBeNull();
});
