import { afterEach, expect, test, vi } from 'vitest';
import {
  changesLine,
  fetchChanges,
  isGraphChanges,
  markedComponents,
  type GraphChanges,
} from './changes-client.js';

const changes: GraphChanges = {
  added: { nodes: ['package:a'], edges: ['e1'] },
  removed: { nodes: ['package:gone'], edges: [] },
  changed: { nodes: ['package:b'], edges: [] },
  totals: { added: 2, removed: 1, changed: 1 },
};

afterEach(() => vi.unstubAllGlobals());

test('validates the payload strictly', () => {
  expect(isGraphChanges(changes)).toBe(true);
  expect(isGraphChanges({ ...changes, totals: { added: -1, removed: 0, changed: 0 } })).toBe(false);
  expect(isGraphChanges({ ...changes, added: { nodes: [1], edges: [] } })).toBe(false);
  expect(isGraphChanges(null)).toBe(false);
});

test('marks added and changed components, never removed ones', () => {
  expect([...markedComponents(changes)]).toEqual(['package:a', 'package:b']);
  expect(markedComponents(null).size).toBe(0);
});

test('says what changed since the previous revision', () => {
  expect(changesLine(changes)).toBe('Since the previous revision: 2 added, 1 changed, 1 removed.');
  expect(changesLine({ ...changes, totals: { added: 0, removed: 0, changed: 0 } })).toBe(
    'No changes since the previous revision.',
  );
  expect(changesLine(null)).toBeNull();
});

test('reads the route, and treats errors and older servers as unknown', async () => {
  const respond = (status: number, body: unknown) =>
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
  vi.stubGlobal('fetch', respond(200, { number: 2, changes }));
  expect(await fetchChanges()).toEqual(changes);
  vi.stubGlobal('fetch', respond(200, { number: 1, changes: null }));
  expect(await fetchChanges()).toBeNull();
  vi.stubGlobal('fetch', respond(404, { error: 'Not found' }));
  expect(await fetchChanges()).toBeNull();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Promise.reject(new Error('offline'))),
  );
  expect(await fetchChanges()).toBeNull();
});

test('changes of another live graph are ignored', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(new Response(JSON.stringify({ number: 2, changes }), { status: 200 })),
    ),
  );
  expect(await fetchChanges(undefined, 1)).toBeNull();
  expect(await fetchChanges(undefined, 2)).toEqual(changes);
});
