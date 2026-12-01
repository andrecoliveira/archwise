import { afterEach, expect, test, vi } from 'vitest';
import {
  fetchTimeline,
  isTimelineEntry,
  timelineLine,
  type TimelineEntry,
} from './timeline-client.js';

afterEach(() => vi.unstubAllGlobals());

const entry: TimelineEntry = {
  id: 'rev-2',
  parentRevisionId: 'rev-1',
  createdAt: '2026-11-30T14:02:00.000Z',
  current: true,
  label: '1 added · reanalyzed 1 of 7',
};

test('validates entries and words a line', () => {
  expect(isTimelineEntry(entry)).toBe(true);
  expect(isTimelineEntry({ ...entry, current: 'yes' })).toBe(false);
  expect(timelineLine(entry)).toMatch(/1 added · reanalyzed 1 of 7 \(current\)$/);
  expect(timelineLine({ ...entry, current: false })).not.toMatch(/current/);
});

test('reads the route, dropping invalid entries; failures give an empty list', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ storeEnabled: true, revisions: [entry, { id: 1 }] }), {
          status: 200,
        }),
      ),
    ),
  );
  expect(await fetchTimeline()).toEqual([entry]);
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('offline'))),
  );
  expect(await fetchTimeline()).toEqual([]);
});
