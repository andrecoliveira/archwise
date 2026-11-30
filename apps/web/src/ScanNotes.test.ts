import { cleanup, render } from '@testing-library/svelte';
import { afterEach, expect, test } from 'vitest';
import ScanNotes from './ScanNotes.svelte';

afterEach(cleanup);

test('a grouped reason renders as an expandable list of its files', () => {
  const files = ['src/a.ts', 'src/<b>.ts'];
  const { container } = render(ScanNotes, {
    props: {
      view: {
        gaps: [
          { path: '2 files', reason: 'the analyzer ran out of budget', files },
          { path: 'compose.prod.yaml', reason: 'not supported yet' },
        ],
        notes: ['1 note'],
        headline: '3 files not analyzed · 1 note',
      },
    },
  });
  const group = container.querySelector('details.gap-group')!;
  expect(group.querySelector('summary')!.textContent).toBe(
    '2 files — not analyzed: the analyzer ran out of budget',
  );
  expect([...group.querySelectorAll('li')].map((li) => li.textContent)).toEqual(files);
  expect(group.querySelector('b')).toBeNull();
  expect(container.textContent).toContain('compose.prod.yaml — not analyzed: not supported yet');
});

test('a large group lists its first 200 files and counts the rest', () => {
  const files = Array.from({ length: 250 }, (_, i) => `src/f${i}.ts`);
  const { container } = render(ScanNotes, {
    props: {
      view: {
        gaps: [{ path: '250 files', reason: 'the analyzer ran out of budget', files }],
        notes: [],
        headline: '250 files not analyzed',
      },
    },
  });
  const items = [...container.querySelectorAll('details.gap-group li')];
  expect(items).toHaveLength(201);
  expect(items[200]!.textContent).toBe('…and 50 more');
});
