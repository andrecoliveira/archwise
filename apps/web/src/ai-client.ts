import type { ContextInput, DataCategory } from '@archwise/ai';

/*
 * The Studio side of optional AI (Phase 9b): status, preview, consent, a streamed ask and
 * disable. The browser never holds a credential and never talks to a provider; the local server
 * does, and only after a fresh preview and consent.
 */

export interface AiStatus {
  readonly configured: boolean;
  readonly disabled: boolean;
  readonly provider: {
    readonly id: string;
    readonly kind: 'local' | 'remote';
    readonly displayName: string;
    readonly model: string;
  } | null;
  readonly consents: readonly DataCategory[];
  readonly categories: readonly { readonly id: DataCategory; readonly label: string }[];
}

export interface AiPreview {
  readonly hash: string;
  readonly text: string;
  readonly categories: readonly DataCategory[];
  readonly items: readonly {
    readonly category: DataCategory;
    readonly count: number;
    readonly reason: string;
  }[];
  readonly characters: number;
  readonly tokens: number;
  readonly omitted: number;
}

/** The browser's part of the context; the server adds the graph and evidence paths itself. */
export type BrowserContext = Pick<ContextInput, 'sandbox' | 'simulation' | 'interview'>;

export class AiRequestError extends Error {
  constructor(
    message: string,
    readonly kind: string | null,
  ) {
    super(message);
  }
}

const JSON_POST = (body: unknown): RequestInit => ({
  method: 'POST',
  credentials: 'same-origin',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

async function failure(response: Response): Promise<AiRequestError> {
  try {
    const body = (await response.json()) as { error?: unknown; kind?: unknown };
    return new AiRequestError(
      typeof body.error === 'string' ? body.error : `The request failed (${response.status}).`,
      typeof body.kind === 'string' ? body.kind : null,
    );
  } catch {
    return new AiRequestError(`The request failed (${response.status}).`, null);
  }
}

export async function aiStatus(): Promise<AiStatus | null> {
  try {
    const response = await fetch('/api/v1/ai/status', { credentials: 'same-origin' });
    return response.ok ? ((await response.json()) as AiStatus) : null;
  } catch {
    return null;
  }
}

export async function aiPreview(
  categories: readonly DataCategory[],
  input: BrowserContext,
): Promise<AiPreview> {
  const response = await fetch('/api/v1/ai/preview', JSON_POST({ categories, input }));
  if (!response.ok) throw await failure(response);
  return (await response.json()) as AiPreview;
}

export async function aiConsent(
  provider: string,
  categories: readonly DataCategory[],
): Promise<void> {
  const response = await fetch('/api/v1/ai/consent', JSON_POST({ provider, categories }));
  if (!response.ok) throw await failure(response);
}

export async function aiDisable(): Promise<void> {
  const response = await fetch('/api/v1/ai/disable', JSON_POST({}));
  if (!response.ok) throw await failure(response);
}

/** Streams the answer; resolves with the full text, or throws `AiRequestError` with its kind. */
export async function aiAsk(
  previewHash: string,
  message: string,
  onChunk: (text: string) => void,
  signal: AbortSignal,
): Promise<string> {
  const response = await fetch('/api/v1/ai/ask', {
    ...JSON_POST({ previewHash, message }),
    signal,
  });
  if (!response.ok || !response.body) throw await failure(response);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      // Split on \n only: a regex `.` would stop at U+2028 inside the JSON.
      const lines = block.split('\n');
      const event = lines.find((line) => line.startsWith('event: '))?.slice(7);
      const data = JSON.parse(
        lines.find((line) => line.startsWith('data: '))?.slice(6) ?? '{}',
      ) as {
        text?: string;
        kind?: string;
        message?: string;
      };
      if (event === 'chunk' && typeof data.text === 'string') {
        text += data.text;
        onChunk(text);
      } else if (event === 'error') {
        throw new AiRequestError(data.message ?? 'The AI request failed.', data.kind ?? null);
      } else if (event === 'done') {
        return text;
      }
    }
  }
  throw new AiRequestError('The answer ended early. Nothing was changed.', 'unreachable');
}
