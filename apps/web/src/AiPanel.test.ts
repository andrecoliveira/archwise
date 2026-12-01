import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, expect, test, vi } from 'vitest';
import type { SandboxOperation } from '@archwise/domain';
import AiPanel from './AiPanel.svelte';
import type { AiStatus } from './ai-client.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const status: AiStatus = {
  configured: true,
  disabled: false,
  provider: { id: 'fake', kind: 'remote', displayName: 'Fake AI', model: 'fake-1' },
  consents: [],
  categories: [
    { id: 'graph', label: 'Discovered components and relations (names and kinds)' },
    { id: 'sandbox', label: 'Your Sandbox proposal and its notes' },
  ],
};

const sse = (...events: [string, unknown][]) =>
  new Response(
    events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''),
    {
      headers: { 'content-type': 'text/event-stream' },
    },
  );

const proposalsAnswer = [
  'Add a note about the store. ',
  '```archwise-proposals\n',
  JSON.stringify([
    { op: 'annotate', id: 'note-1', kind: 'risk', text: 'Single store', target: null },
    { op: 'annotate', id: 'note-2', kind: 'risk', text: 'Clash', target: null },
    { op: 'delete-everything' },
  ]),
  '\n```',
];

/** A fetch that answers each AI route and records the calls. */
function stubServer(askResponse: () => Response) {
  const calls: { path: string; body: unknown }[] = [];
  const respond = (path: string, init?: RequestInit): Response => {
    const body: unknown = init?.body ? JSON.parse(init.body as string) : null;
    calls.push({ path, body });
    if (path === '/api/v1/ai/preview') {
      return Response.json({
        hash: 'h1',
        text: '## Sandbox proposal\n- proposed Cache (cache)',
        categories: ['sandbox'],
        items: [{ category: 'sandbox', count: 1, reason: 'the design under discussion' }],
        characters: 42,
        tokens: 11,
        omitted: 0,
      });
    }
    if (path === '/api/v1/ai/consent') return new Response(null, { status: 204 });
    if (path === '/api/v1/ai/ask') return askResponse();
    if (path === '/api/v1/ai/disable') return new Response(null, { status: 204 });
    return new Response('{}', { status: 404 });
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((path: string, init?: RequestInit) => Promise.resolve(respond(path, init))),
  );
  return calls;
}

function mount(onAccept = vi.fn<(operation: SandboxOperation) => boolean>(() => true)) {
  const check = (operation: SandboxOperation) =>
    operation.op === 'annotate' && operation.id === 'note-2'
      ? 'it conflicts with the current Sandbox (duplicate)'
      : null;
  render(AiPanel, {
    props: {
      status,
      context: () => ({
        sandbox: { components: [{ label: 'Cache', kind: 'cache' }], connections: [], notes: [] },
      }),
      check,
      onAccept,
      onStatus: vi.fn(),
    },
  });
  return { onAccept };
}

test('nothing is sent before a preview and a ticked consent; then the answer streams, labelled', async () => {
  const calls = stubServer(() =>
    sse(...proposalsAnswer.map((text) => ['chunk', { text }] as [string, unknown]), ['done', {}]),
  );
  const { onAccept } = mount();
  expect(screen.getByText(/remote: what you send leaves this computer/)).toBeTruthy();
  expect(screen.getByText('Source code and code excerpts are never sent.')).toBeTruthy();
  await fireEvent.input(screen.getByLabelText('Your question'), {
    target: { value: 'Is one store enough?' },
  });
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();

  await fireEvent.click(screen.getByRole('button', { name: 'Preview what will be sent' }));
  const preview = await screen.findByRole('region', { name: 'Preview of what will be sent' });
  expect(preview.textContent).toMatch(/proposed Cache \(cache\)/);
  expect(preview.textContent).toMatch(/42 characters \(about 11 tokens\)/);
  const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' });
  expect(send.disabled).toBe(true);

  await fireEvent.click(screen.getByLabelText(/Send sandbox to Fake AI for this session/));
  await fireEvent.click(send);
  const output = await screen.findByRole('article', { name: 'Model output' });
  expect(output.textContent).toMatch(/Model output — not verified/);
  expect(output.textContent).toMatch(/Add a note about the store/);
  expect(output.textContent).not.toMatch(/archwise-proposals/);
  expect(calls.map((call) => call.path)).toEqual([
    '/api/v1/ai/preview',
    '/api/v1/ai/consent',
    '/api/v1/ai/ask',
  ]);
  expect(calls[2]!.body).toEqual({ previewHash: 'h1', message: 'Is one store enough?' });

  // Proposals wait for the user: nothing was applied by the answer itself.
  const list = await screen.findByRole('list', { name: 'Proposed changes' });
  expect(onAccept).not.toHaveBeenCalled();
  expect(within(list).getByText(/Does not apply: it conflicts/)).toBeTruthy();
  expect(
    screen.getByText('1 proposals were not valid Sandbox changes and were ignored.'),
  ).toBeTruthy();
  await fireEvent.click(within(list).getAllByRole('button', { name: 'Accept' })[0]!);
  expect(onAccept).toHaveBeenCalledTimes(1);
  expect(onAccept.mock.calls[0]![0]).toMatchObject({ op: 'annotate', id: 'note-1' });
  expect(within(list).getByText('Accepted')).toBeTruthy();
});

test('a provider failure shows a fixed message and changes nothing', async () => {
  stubServer(() =>
    sse(
      ['chunk', { text: 'partial' }],
      [
        'error',
        {
          kind: 'unreachable',
          message:
            'The AI provider could not be reached. Nothing was changed; try again or keep working offline.',
        },
      ],
    ),
  );
  const { onAccept } = mount();
  await fireEvent.input(screen.getByLabelText('Your question'), { target: { value: 'Hi' } });
  await fireEvent.click(screen.getByRole('button', { name: 'Preview what will be sent' }));
  await screen.findByRole('region', { name: 'Preview of what will be sent' });
  await fireEvent.click(screen.getByLabelText(/Send sandbox to Fake AI/));
  await fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toMatch(/could not be reached/),
  );
  expect(onAccept).not.toHaveBeenCalled();
});

test('a refused ask (stale preview) asks for a new preview', async () => {
  stubServer(() =>
    Response.json(
      { error: 'Preview the context again before asking.', kind: 'stale-preview' },
      { status: 409 },
    ),
  );
  mount();
  await fireEvent.input(screen.getByLabelText('Your question'), { target: { value: 'Hi' } });
  await fireEvent.click(screen.getByRole('button', { name: 'Preview what will be sent' }));
  await screen.findByRole('region', { name: 'Preview of what will be sent' });
  await fireEvent.click(screen.getByLabelText(/Send sandbox to Fake AI/));
  await fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toMatch(/Preview the context again/),
  );
  expect(screen.queryByRole('region', { name: 'Preview of what will be sent' })).toBeNull();
});

test('changing the data choice drops the preview', async () => {
  stubServer(() => sse(['done', {}]));
  mount();
  await fireEvent.click(screen.getByRole('button', { name: 'Preview what will be sent' }));
  await screen.findByRole('region', { name: 'Preview of what will be sent' });
  await fireEvent.click(screen.getByLabelText(/Discovered components and relations/));
  expect(screen.queryByRole('region', { name: 'Preview of what will be sent' })).toBeNull();
});

test('an answer holding a line separator streams without breaking', async () => {
  stubServer(
    () =>
      new Response(
        'event: chunk\ndata: {"text":"a\\u2028b"}\n\nevent: chunk\ndata: {"text":"c\u2028d"}\n\nevent: done\ndata: {}\n\n',
        {
          headers: { 'content-type': 'text/event-stream' },
        },
      ),
  );
  mount();
  await fireEvent.input(screen.getByLabelText('Your question'), { target: { value: 'Hi' } });
  await fireEvent.click(screen.getByRole('button', { name: 'Preview what will be sent' }));
  await screen.findByRole('region', { name: 'Preview of what will be sent' });
  await fireEvent.click(screen.getByLabelText(/Send sandbox to Fake AI/));
  await fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  const output = await screen.findByRole('article', { name: 'Model output' });
  await waitFor(() => expect(output.textContent).toContain('a\u2028bc\u2028d'));
  expect(screen.queryByRole('alert')).toBeNull();
});
