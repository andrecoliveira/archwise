import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, expect, test, vi } from 'vitest';
import LibraryNote from './LibraryNote.svelte';

afterEach(cleanup);

test('lists library connections and offers All packages', async () => {
  const onShowAll = vi.fn();
  const connections = ['@shop/queue contains 0 * * * *', '@shop/queue publishes to <emails>'];
  const { container, getByRole } = render(LibraryNote, { props: { connections, onShowAll } });
  expect(container.querySelector('summary')!.textContent).toBe('2 connections live in libraries');
  expect([...container.querySelectorAll('li')].map((li) => li.textContent)).toEqual(connections);
  expect(container.querySelector('emails')).toBeNull();
  await fireEvent.click(getByRole('button', { name: 'All packages' }));
  expect(onShowAll).toHaveBeenCalledOnce();
});

test('uses the singular for one and renders nothing for none', () => {
  const one = render(LibraryNote, {
    props: { connections: ['@shop/a calls @shop/b'], onShowAll: () => {} },
  });
  expect(one.container.querySelector('summary')!.textContent).toBe(
    '1 connection lives in a library',
  );
  cleanup();
  const none = render(LibraryNote, { props: { connections: [], onShowAll: () => {} } });
  expect(none.container.querySelector('details')).toBeNull();
});
