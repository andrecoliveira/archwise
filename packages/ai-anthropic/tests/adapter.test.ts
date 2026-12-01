import { describe, expect, test } from 'vitest';
import { AiError, buildRequest } from '@archwise/ai';
import { DEFAULT_ANTHROPIC_MODEL, createAnthropicAdapter } from '../src/index.js';

const key = ['sk', 'ant', 'test', 'x'.repeat(24)].join('-');

const sse = (events: object[]): string =>
  events
    .map(
      (event) => `event: ${(event as { type: string }).type}\ndata: ${JSON.stringify(event)}\n\n`,
    )
    .join('');

function stream(text: string[], stopReason = 'end_turn'): string {
  return sse([
    {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: DEFAULT_ANTHROPIC_MODEL,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    ...text.map((chunk) => ({
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: chunk },
    })),
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: 2 },
    },
    { type: 'message_stop' },
  ]);
}

/** A fetch that records the request and answers with a fixed response. */
function fakeFetch(respond: () => Response) {
  const seen: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const doFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    seen.push({
      url: request.url,
      headers: request.headers,
      body: (await request.json()) as Record<string, unknown>,
    });
    return respond();
  }) as typeof fetch;
  return { doFetch, seen };
}

async function collect(iterable: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const chunk of iterable) out.push(chunk);
  return out;
}

describe('the Anthropic adapter', () => {
  test('streams text, sends no tools, and opts into server-side fallback', async () => {
    const { doFetch, seen } = fakeFetch(
      () =>
        new Response(stream(['Hello', ' there']), {
          headers: { 'content-type': 'text/event-stream' },
        }),
    );
    const adapter = createAnthropicAdapter({ apiKey: key, fetch: doFetch });
    expect(adapter).toMatchObject({ id: 'anthropic', kind: 'remote', model: 'claude-opus-5-5' });
    const chunks = await collect(
      adapter.complete(buildRequest('## ctx', 'hi'), new AbortController().signal),
    );
    // Held until the turn ends (a fallback may discard earlier text), then passed on whole.
    expect(chunks).toEqual(['Hello there']);
    const [request] = seen;
    expect(request!.url).toMatch(/\/v1\/messages/);
    // SDK 1.x sends the key as a bearer token.
    expect(request!.headers.get('authorization')).toBe(`Bearer ${key}`);
    expect(request!.headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    expect(request!.body).toMatchObject({
      model: 'claude-opus-5-5',
      fallbacks: 'default',
      stream: true,
    });
    expect(request!.body.tools).toBeUndefined();
    expect(request!.body.system).toMatch(/untrusted data/);
  });

  test('a refusal is a fixed "declined" error', async () => {
    const { doFetch } = fakeFetch(
      () =>
        new Response(stream([], 'refusal'), { headers: { 'content-type': 'text/event-stream' } }),
    );
    const adapter = createAnthropicAdapter({ apiKey: key, fetch: doFetch });
    await expect(
      collect(adapter.complete(buildRequest('', 'hi'), new AbortController().signal)),
    ).rejects.toMatchObject({
      kind: 'declined',
    });
  });

  test('HTTP failures map to fixed kinds, never the provider text', async () => {
    for (const [status, kind] of [
      [429, 'rate-limited'],
      [401, 'unconfigured'],
      [529, 'unreachable'],
    ] as const) {
      const { doFetch } = fakeFetch(
        () =>
          new Response(
            JSON.stringify({
              type: 'error',
              error: { type: 'x', message: 'provider secret detail' },
            }),
            {
              status,
              headers: { 'content-type': 'application/json' },
            },
          ),
      );
      const adapter = createAnthropicAdapter({ apiKey: key, fetch: doFetch });
      const failure = await collect(
        adapter.complete(buildRequest('', 'hi'), new AbortController().signal),
      ).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(AiError);
      expect(failure).toMatchObject({ kind });
      expect((failure as Error).message).not.toMatch(/provider secret detail/);
    }
  });

  test('an aborted request is cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const { doFetch } = fakeFetch(() => new Response(stream(['x'])));
    const adapter = createAnthropicAdapter({ apiKey: key, fetch: doFetch });
    await expect(
      collect(adapter.complete(buildRequest('', 'hi'), controller.signal)),
    ).rejects.toMatchObject({
      kind: 'cancelled',
    });
  });
});

describe('hardening', () => {
  test('text from a model that declined before a fallback is never passed on', async () => {
    const body = stream(['partial from the declining model']).replace(
      'event: content_block_stop',
      [
        `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`,
        `event: content_block_start\ndata: ${JSON.stringify({
          type: 'content_block_start',
          index: 1,
          content_block: {
            type: 'fallback',
            from: { model: 'claude-opus-5-5' },
            to: { model: 'claude-opus-4-8' },
          },
        })}\n\n`,
        `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 1 })}\n\n`,
        `event: content_block_start\ndata: ${JSON.stringify({ type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: 'the answer' } })}\n\n`,
        'event: content_block_stop_IGNORED',
      ].join(''),
    );
    const cleaned = body.replace(
      /event: content_block_stop_IGNORED\ndata: [^\n]*\n\n/,
      `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 2 })}\n\n`,
    );
    const { doFetch } = fakeFetch(
      () => new Response(cleaned, { headers: { 'content-type': 'text/event-stream' } }),
    );
    const adapter = createAnthropicAdapter({ apiKey: key, fetch: doFetch });
    expect(
      await collect(adapter.complete(buildRequest('', 'hi'), new AbortController().signal)),
    ).toEqual(['the answer']);
  });

  test('ANTHROPIC_BASE_URL in the environment never redirects the key', async () => {
    process.env.ANTHROPIC_BASE_URL = 'https://elsewhere.example.com';
    try {
      const { doFetch, seen } = fakeFetch(
        () => new Response(stream(['x']), { headers: { 'content-type': 'text/event-stream' } }),
      );
      const adapter = createAnthropicAdapter({ apiKey: key, fetch: doFetch });
      await collect(adapter.complete(buildRequest('', 'hi'), new AbortController().signal));
      expect(new URL(seen[0]!.url).host).toBe('api.anthropic.com');
    } finally {
      delete process.env.ANTHROPIC_BASE_URL;
    }
  });
});
