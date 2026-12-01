/*
 * Provider-neutral contracts (Phase 9b, spec 2026-12-01 interviewer §5). Adapters live in their
 * own packages and translate to and from these types; nothing here knows a vendor.
 */

export type ProviderKind = 'local' | 'remote';

export interface ChatMessage {
  readonly role: 'user' | 'assistant';
  readonly content: string;
}

export interface CompletionRequest {
  readonly system: string;
  readonly messages: readonly ChatMessage[];
  readonly maxTokens: number;
}

export interface ProviderAdapter {
  readonly id: string;
  /** `local` when the endpoint is on this machine; anything else is `remote`. */
  readonly kind: ProviderKind;
  readonly displayName: string;
  readonly model: string;
  readonly capabilities: { readonly streaming: boolean; readonly structured: boolean };
  /** Streams the answer as text chunks; throws `AiError` on failure, `cancelled` on abort. */
  complete(request: CompletionRequest, signal: AbortSignal): AsyncIterable<string>;
  estimateTokens(text: string): number;
}

export const AI_ERROR_KINDS = [
  'unconfigured',
  'unreachable',
  'timeout',
  'rate-limited',
  'invalid-output',
  'cancelled',
  'refused-consent',
  'declined',
] as const;
export type AiErrorKind = (typeof AI_ERROR_KINDS)[number];

const MESSAGES: Readonly<Record<AiErrorKind, string>> = {
  unconfigured: 'No AI provider is configured. The offline interviewer is still available.',
  unreachable:
    'The AI provider could not be reached. Nothing was changed; try again or keep working offline.',
  timeout: 'The AI provider took too long. Nothing was changed.',
  'rate-limited': 'The AI provider is limiting requests. Wait a moment, then try again.',
  'invalid-output':
    'The AI provider returned something Archwise could not read. Nothing was changed.',
  cancelled: 'The request was cancelled. Nothing was changed.',
  'refused-consent':
    'Nothing was sent: this request needs your consent for every kind of data it includes.',
  declined: 'The AI provider declined to answer this request. Nothing was changed.',
};

/** A typed failure whose message is safe to show: never a provider response or a credential. */
export class AiError extends Error {
  readonly kind: AiErrorKind;
  constructor(kind: AiErrorKind) {
    super(MESSAGES[kind]);
    this.name = 'AiError';
    this.kind = kind;
  }
}

/** A rough, provider-neutral estimate: about four characters a token. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);
