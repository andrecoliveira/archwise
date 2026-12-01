import Anthropic from '@anthropic-ai/sdk';
import {
  AiError,
  estimateTokens,
  type CompletionRequest,
  type ProviderAdapter,
} from '@archwise/ai';

/*
 * The optional remote adapter (Phase 9c, spec 2026-12-01 interviewer §6): Claude through the
 * official SDK, streaming. Only the CLI composition root imports it; the key comes from the
 * process environment and never leaves this module. No tools are offered to the model.
 */

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';

export interface AnthropicAdapterOptions {
  readonly apiKey: string;
  readonly model?: string;
  /** For tests: the SDK's own fetch hook, so nothing reaches the network. */
  readonly fetch?: typeof fetch;
  readonly baseURL?: string;
}

/** Maps an SDK failure to a fixed kind; the provider's own text is never passed on. */
export function anthropicErrorKind(error: unknown): AiError['kind'] {
  if (error instanceof AiError) return error.kind;
  if (error instanceof Anthropic.APIUserAbortError) return 'cancelled';
  if (error instanceof Anthropic.APIConnectionTimeoutError) return 'timeout';
  if (error instanceof Anthropic.RateLimitError) return 'rate-limited';
  if (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError
  ) {
    return 'unconfigured';
  }
  return 'unreachable';
}

export function createAnthropicAdapter(options: AnthropicAdapterOptions): ProviderAdapter {
  const model = options.model ?? DEFAULT_ANTHROPIC_MODEL;
  const client = new Anthropic({
    apiKey: options.apiKey,
    // Retries are the user's call: a failure ends the answer and the offline tools remain.
    maxRetries: 0,
    // Never the SDK's own logging: at debug it would print raw provider responses.
    logLevel: 'off',
    // Pinned, so a leftover ANTHROPIC_BASE_URL can never send the key and context elsewhere.
    baseURL: options.baseURL ?? 'https://api.anthropic.com',
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });
  return {
    id: 'anthropic',
    kind: 'remote',
    displayName: 'Anthropic Claude',
    model,
    capabilities: { streaming: true, structured: false },
    estimateTokens,
    async *complete(request: CompletionRequest, signal: AbortSignal): AsyncIterable<string> {
      try {
        const stream = client.beta.messages.stream(
          {
            model,
            max_tokens: request.maxTokens,
            system: request.system,
            messages: request.messages.map((message) => ({
              role: message.role,
              content: message.content,
            })),
            // A policy decline is retried server-side on Anthropic's recommended model.
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
          },
          { signal },
        );
        // A server-side fallback may follow partial text from the model that declined. That text
        // must never be shown, so the answer is held until the turn ends and only the text after
        // the last fallback block is passed on (the answer then arrives at once).
        let kept: string[] = [];
        for await (const event of stream) {
          if (
            event.type === 'content_block_start' &&
            (event.content_block.type as string) === 'fallback'
          ) {
            kept = [];
          } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            kept.push(event.delta.text);
          }
        }
        const final = await stream.finalMessage();
        if (final.stop_reason === 'refusal') throw new AiError('declined');
        const text = kept.join('');
        if (text.length > 0) yield text;
      } catch (error) {
        throw new AiError(anthropicErrorKind(error));
      }
    },
  };
}
