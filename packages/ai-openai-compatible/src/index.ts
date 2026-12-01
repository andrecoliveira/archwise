import {
  AiError,
  estimateTokens,
  type CompletionRequest,
  type ProviderAdapter,
} from '@archwise/ai';

/*
 * The local adapter (Phase 9c, spec 2026-12-01 interviewer §6): any OpenAI-compatible
 * `/chat/completions` endpoint, such as a local model server. Plain fetch and SSE, no SDK: the
 * endpoint is generic. It is `local` only when the host is loopback; anything else is `remote`.
 */

export const DEFAULT_LOCAL_BASE_URL = 'http://127.0.0.1:11434/v1';

export interface OpenAiCompatibleOptions {
  readonly baseUrl?: string;
  readonly model: string;
  readonly apiKey?: string;
  readonly fetch?: typeof fetch;
}

const MAX_LINE_BUFFER = 1024 * 1024;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function isLoopback(url: string): boolean {
  try {
    return LOOPBACK.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

function kindOfStatus(status: number): AiError['kind'] {
  if (status === 429) return 'rate-limited';
  if (status === 401 || status === 403 || status === 404) return 'unconfigured';
  if (status === 408 || status === 504) return 'timeout';
  return 'unreachable';
}

export function createOpenAiCompatibleAdapter(options: OpenAiCompatibleOptions): ProviderAdapter {
  let baseUrl = options.baseUrl ?? DEFAULT_LOCAL_BASE_URL;
  // Trailing slashes trimmed by a loop: linear whatever the setting holds.
  while (baseUrl.endsWith('/')) baseUrl = baseUrl.slice(0, -1);
  const parsed = new URL(baseUrl); // throws on a malformed URL: configuration fails loudly, at start
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    throw new Error('The AI base URL must be http or https.');
  if (parsed.username || parsed.password) {
    throw new Error('Put the key in ARCHWISE_AI_API_KEY, not in the base URL.');
  }
  // A key over plain HTTP to another machine would travel in the clear.
  if (options.apiKey && parsed.protocol === 'http:' && !isLoopback(baseUrl)) {
    throw new Error('A key may be sent to a remote endpoint only over https.');
  }
  const doFetch = options.fetch ?? fetch;
  const kind = isLoopback(baseUrl) ? 'local' : 'remote';
  return {
    id: 'openai-compatible',
    kind,
    displayName:
      kind === 'local'
        ? `Local model (${parsed.host})`
        : `OpenAI-compatible endpoint (${parsed.host})`,
    model: options.model,
    capabilities: { streaming: true, structured: false },
    estimateTokens,
    async *complete(request: CompletionRequest, signal: AbortSignal): AsyncIterable<string> {
      let response: Response;
      try {
        response = await doFetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          signal,
          // A redirect could carry the context to another host while the adapter says "local".
          redirect: 'error',
          headers: {
            'content-type': 'application/json',
            ...(options.apiKey ? { authorization: `Bearer ${options.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: options.model,
            stream: true,
            max_tokens: request.maxTokens,
            messages: [{ role: 'system', content: request.system }, ...request.messages],
          }),
        });
      } catch {
        throw new AiError(signal.aborted ? 'cancelled' : 'unreachable');
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => undefined);
        throw new AiError(kindOfStatus(response.status));
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buffer += value;
          // A stream that never ends a line must not grow without bound.
          if (buffer.length > MAX_LINE_BUFFER) throw new AiError('invalid-output');
          let end: number;
          while ((end = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, end).trim();
            buffer = buffer.slice(end + 1);
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '[DONE]') return;
            let chunk: unknown;
            try {
              chunk = JSON.parse(data);
            } catch {
              throw new AiError('invalid-output');
            }
            // An error reported inside the stream ends the answer with a fixed message.
            if (chunk !== null && typeof chunk === 'object' && 'error' in chunk) {
              throw new AiError('unreachable');
            }
            const text = (chunk as { choices?: { delta?: { content?: unknown } }[] }).choices?.[0]
              ?.delta?.content;
            if (typeof text === 'string' && text.length > 0) yield text;
          }
        }
      } catch (error) {
        if (error instanceof AiError) throw error;
        throw new AiError(signal.aborted ? 'cancelled' : 'unreachable');
      } finally {
        reader.releaseLock();
      }
    },
  };
}
