import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, expect, test } from 'vitest';
import type { InterviewFacts, InterviewState } from '@archwise/interviewer';
import InterviewPanel from './InterviewPanel.svelte';

afterEach(cleanup);

const facts: InterviewFacts = {
  discovered: { components: 3, relations: 2, gaps: 1 },
  kinds: { service: 3 },
  proposal: { components: 1, notes: 0, removed: 0 },
  singlePointsOfFailure: ['Orders API'],
  cycles: 0,
  crossRepositoryRelations: 0,
  simulation: null,
};

test('a whole interview runs offline: question, hints, answer, review', async () => {
  let interview: InterviewState | undefined;
  const props = {
    facts,
    interview,
    onInterview: (next: InterviewState | undefined) => {
      interview = next;
    },
  };
  const view = render(InterviewPanel, props);
  const sync = () => view.rerender({ ...props, interview });

  expect(screen.getByText(/Nothing is sent anywhere/)).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: 'Start interview' }));
  await sync();
  await fireEvent.click(screen.getByRole('button', { name: 'First question' }));
  await sync();
  const question = screen.getByRole('article', { name: 'Current question' });
  expect(question.textContent).toMatch(/critical user flow/);

  await fireEvent.click(within(question).getByRole('button', { name: 'Hint' }));
  await sync();
  await fireEvent.click(screen.getByRole('button', { name: 'Stronger hint' }));
  await sync();
  expect(within(screen.getByRole('list', { name: 'Hints' })).getAllByRole('listitem')).toHaveLength(
    2,
  );

  await fireEvent.input(screen.getByLabelText('Your answer'), {
    target: { value: 'Checkout; users see failed payments.' },
  });
  await fireEvent.click(screen.getByRole('button', { name: 'Save answer' }));
  await sync();
  expect(interview!.answers['req-critical-flow']).toBe('Checkout; users see failed payments.');

  // The next question is tied to the work, and says so.
  await fireEvent.click(screen.getByRole('button', { name: 'Next question' }));
  await sync();
  expect(screen.getByText('Cites: 1 inputs were not analyzed')).toBeTruthy();

  await fireEvent.click(screen.getByRole('button', { name: 'Finish and review' }));
  const table = screen.getByRole('table', { name: /Review/ });
  const requirements = within(table).getByRole('row', { name: /Requirements/ });
  expect(requirements.textContent).toMatch(/2$/); // two hints used
  expect(screen.getByText(/Next practice:/)).toBeTruthy();
});

test('an answer that looks like a credential is not saved', async () => {
  let interview: InterviewState | undefined;
  const props = {
    facts,
    interview,
    onInterview: (next: InterviewState | undefined) => (interview = next),
  };
  const view = render(InterviewPanel, props);
  const sync = () => view.rerender({ ...props, interview });
  await fireEvent.click(screen.getByRole('button', { name: 'Start interview' }));
  await sync();
  await fireEvent.click(screen.getByRole('button', { name: 'First question' }));
  await sync();
  const token = ['ghp', '_', 'a'.repeat(36)].join('');
  await fireEvent.input(screen.getByLabelText('Your answer'), {
    target: { value: `use ${token}` },
  });
  await fireEvent.click(screen.getByRole('button', { name: 'Save answer' }));
  expect(screen.getByRole('alert').textContent).toMatch(/credential/);
  expect(interview!.answers).toEqual({});
});

test('the reviewer mode scores at once, and a rating shows beside the evidence', async () => {
  let interview: InterviewState | undefined;
  const props = {
    facts,
    interview,
    onInterview: (next: InterviewState | undefined) => (interview = next),
  };
  const view = render(InterviewPanel, props);
  const sync = () => view.rerender({ ...props, interview });
  await fireEvent.change(screen.getByLabelText('Mode'), { target: { value: 'reviewer' } });
  await fireEvent.click(screen.getByRole('button', { name: 'Start interview' }));
  await sync();
  expect(screen.queryByRole('button', { name: 'First question' })).toBeNull();
  await fireEvent.change(screen.getByLabelText('Your rating for Security and privacy'), {
    target: { value: '2' },
  });
  await sync();
  expect(interview!.ratings.security).toBe(2);
  const row = within(screen.getByRole('table', { name: /Review/ })).getByRole('row', {
    name: /Security and privacy/,
  });
  expect(row.textContent).toMatch(/2 \/ 3/);
});
