import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, expect, test, vi } from 'vitest';
import WatchBar from './WatchBar.svelte';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const respond = (status: number) => {
  const fetch = vi.fn<(path: string, init: RequestInit) => Promise<Response>>(() =>
    Promise.resolve(new Response(null, { status })),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
};

test('says what watching does and pauses it', async () => {
  const fetch = respond(204);
  render(WatchBar, { watch: { state: 'watching', reason: null, stale: false } });
  expect(screen.getByRole('status').textContent).toBe('Watching for changes');
  await fireEvent.click(screen.getByRole('button', { name: 'Pause watching' }));
  expect(fetch.mock.calls[0]![0]).toBe('/api/v1/watch');
  expect(fetch.mock.calls[0]![1].body).toBe('{"paused":true}');
});

test('paused offers resume; a stopped watcher offers only rescans', () => {
  render(WatchBar, { watch: { state: 'paused', reason: null, stale: false } });
  expect(screen.getByRole('button', { name: 'Resume watching' })).toBeTruthy();
  cleanup();
  render(WatchBar, {
    watch: { state: 'stopped', reason: 'File watching stopped (EMFILE).', stale: false },
  });
  expect(screen.getByRole('status').textContent).toBe('File watching stopped (EMFILE).');
  expect(screen.queryByRole('button', { name: /watching/ })).toBeNull();
  expect(screen.getByRole('button', { name: 'Rescan' })).toBeTruthy();
});

test('a refused rescan says a scan is running; rescans wait while one runs', async () => {
  respond(409);
  render(WatchBar, { watch: { state: 'watching', reason: null, stale: false } });
  await fireEvent.click(screen.getByRole('button', { name: 'Clean rescan' }));
  expect((await screen.findByRole('alert')).textContent).toBe('A scan is already running.');
  cleanup();
  render(WatchBar, { watch: { state: 'watching', reason: null, stale: false }, rescanning: true });
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Rescan' }).disabled).toBe(true);
});
