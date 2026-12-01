import { describe, expect, test } from 'vitest';
import { buildRequest } from '@archwise/ai';
import { createOpenAiCompatibleAdapter, isLoopback } from '../src/index.js';

const chunks = (texts: string[]): string =>
  texts
    .map((text) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`)
    .join('') + 'data: [DONE]\n\n';

function fakeFetch(respond: () => Response) {
  const seen: { url: string; init: RequestInit }[] = [];
  const doFetch = ((url: string, init: RequestInit) => {
    seen.push({ url, init });
    return Promise.resolve(respond());
  }) as unknown as typeof fetch;
  return { doFetch, seen };
}

async function collect(iterable: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const chunk of iterable) out.push(chunk);
  return out;
}

describe('the OpenAI-compatible adapter', () => {
  test('a loopback endpoint is local; anything else is remote', () => {
    expect(isLoopback('http://127.0.0.1:11434/v1')).toBe(true);
    expect(isLoopback('http://localhost:8080/v1')).toBe(true);
    expect(isLoopback('http://[::1]:8080/v1')).toBe(true);
    expect(isLoopback('https://models.example.com/v1')).toBe(false);
    expect(createOpenAiCompatibleAdapter({ model: 'm' }).kind).toBe('local');
    expect(
      createOpenAiCompatibleAdapter({ model: 'm', baseUrl: 'https://models.example.com/v1' }).kind,
    ).toBe('remote');
    expect(() => createOpenAiCompatibleAdapter({ model: 'm', baseUrl: 'file:///etc' })).toThrow(
      /http or https/,
    );
  });

  test('streams deltas, with the system prompt first and no tools', async () => {
    const { doFetch, seen } = fakeFetch(() => new Response(chunks(['Hel', 'lo'])));
    const adapter = createOpenAiCompatibleAdapter({ model: 'llama', fetch: doFetch, apiKey: 'k' });
    expect(
      await collect(adapter.complete(buildRequest('## ctx', 'hi'), new AbortController().signal)),
    ).toEqual(['Hel', 'lo']);
    expect(seen[0]!.url).toBe('http://127.0.0.1:11434/v1/chat/completions');
    const body = JSON.parse(seen[0]!.init.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({ model: 'llama', stream: true });
    expect((body.messages as { role: string }[]).map((m) => m.role)).toEqual(['system', 'user']);
    expect(body.tools).toBeUndefined();
    expect((seen[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer k');
  });

  test('status codes and broken output map to fixed kinds', async () => {
    for (const [status, kind] of [
      [429, 'rate-limited'],
      [401, 'unconfigured'],
      [500, 'unreachable'],
    ] as const) {
      const { doFetch } = fakeFetch(() => new Response('provider detail', { status }));
      const adapter = createOpenAiCompatibleAdapter({ model: 'm', fetch: doFetch });
      await expect(
        collect(adapter.complete(buildRequest('', 'hi'), new AbortController().signal)),
      ).rejects.toMatchObject({
        kind,
      });
    }
    const { doFetch } = fakeFetch(() => new Response('data: {not json\n\n'));
    const adapter = createOpenAiCompatibleAdapter({ model: 'm', fetch: doFetch });
    await expect(
      collect(adapter.complete(buildRequest('', 'hi'), new AbortController().signal)),
    ).rejects.toMatchObject({
      kind: 'invalid-output',
    });
  });

  test('a refused connection is unreachable', async () => {
    const doFetch = (() =>
      Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch;
    const adapter = createOpenAiCompatibleAdapter({ model: 'm', fetch: doFetch });
    await expect(
      collect(adapter.complete(buildRequest('', 'hi'), new AbortController().signal)),
    ).rejects.toMatchObject({
      kind: 'unreachable',
    });
  });
});

describe('hardening', () => {
  test('a redirect is refused, so the context never follows it to another host', async () => {
    const { createServer } = await import('node:http');
    let followed = 0;
    const target = createServer((_req, res) => {
      followed += 1;
      res.end('data: [DONE]\n\n');
    });
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    const targetPort = (target.address() as { port: number }).port;
    const redirector = createServer((_req, res) => {
      res.statusCode = 307;
      res.setHeader('location', `http://localhost:${targetPort}/v1/chat/completions`);
      res.end();
    });
    await new Promise<void>((resolve) => redirector.listen(0, '127.0.0.1', resolve));
    const port = (redirector.address() as { port: number }).port;
    try {
      const adapter = createOpenAiCompatibleAdapter({
        model: 'm',
        baseUrl: `http://127.0.0.1:${port}/v1`,
      });
      await expect(
        collect(adapter.complete(buildRequest('ctx', 'hi'), new AbortController().signal)),
      ).rejects.toMatchObject({
        kind: 'unreachable',
      });
      expect(followed).toBe(0);
    } finally {
      redirector.close();
      target.close();
    }
  });

  test('credentials in the URL, or a key over plain HTTP to another machine, are refused', () => {
    expect(() =>
      createOpenAiCompatibleAdapter({ model: 'm', baseUrl: 'http://user:pass@127.0.0.1:1/v1' }),
    ).toThrow(/ARCHWISE_AI_API_KEY/);
    expect(() =>
      createOpenAiCompatibleAdapter({
        model: 'm',
        baseUrl: 'http://models.example.com/v1',
        apiKey: 'k',
      }),
    ).toThrow(/only over https/);
    expect(
      createOpenAiCompatibleAdapter({ model: 'm', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k' })
        .kind,
    ).toBe('local');
  });

  test('an endless line and an in-stream error end the answer with fixed kinds', async () => {
    const endless = fakeFetch(() => new Response('data: ' + 'x'.repeat(1_100_000)));
    await expect(
      collect(
        createOpenAiCompatibleAdapter({ model: 'm', fetch: endless.doFetch }).complete(
          buildRequest('', 'hi'),
          new AbortController().signal,
        ),
      ),
    ).rejects.toMatchObject({ kind: 'invalid-output' });
    const failing = fakeFetch(
      () => new Response('data: {"error":{"message":"upstream detail"}}\n\n'),
    );
    await expect(
      collect(
        createOpenAiCompatibleAdapter({ model: 'm', fetch: failing.doFetch }).complete(
          buildRequest('', 'hi'),
          new AbortController().signal,
        ),
      ),
    ).rejects.toMatchObject({ kind: 'unreachable' });
  });
});

test('trailing slashes are trimmed in linear time', () => {
  const started = performance.now();
  const adapter = createOpenAiCompatibleAdapter({
    model: 'm',
    baseUrl: `http://127.0.0.1:1/v1${'/'.repeat(100_000)}`,
  });
  expect(adapter.kind).toBe('local');
  expect(performance.now() - started).toBeLessThan(500);
});
