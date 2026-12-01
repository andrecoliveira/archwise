import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ArchitectureGraph } from '@archwise/application';
import {
  AiError,
  CATEGORY_LABELS,
  ConsentLedger,
  DATA_CATEGORIES,
  MAX_MESSAGE_LENGTH,
  buildContext,
  buildRequest,
  type ContextInput,
  type DataCategory,
  type ProviderAdapter,
} from '@archwise/ai';
import { containsHomePath, containsSecretPattern, redactSensitiveText } from '@archwise/domain';
import { json } from './http.js';
import { BodyTooLarge, readBody } from './session-routes.js';

/*
 * Optional AI (Phase 9b, spec 2026-12-01 interviewer §3, §5). Nothing reaches a provider unless
 * one is configured, AI is not disabled, the user previewed the exact context, and this process
 * holds their consent for that provider and every data category in it. Consent lives in memory.
 */

export const MAX_AI_BODY_BYTES = 64 * 1024;
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const MAX_PREVIEWS = 8;
const MAX_ANSWER_CHARS = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;

export interface AiOptions {
  /** The configured adapter; null when none is (AI then reports `unconfigured`). */
  readonly provider: ProviderAdapter | null;
  /** `--no-ai`: every AI route refuses, and status says so. */
  readonly disabled?: boolean;
  readonly timeoutMs?: number;
  readonly now?: () => number;
}

interface Preview {
  readonly text: string;
  readonly categories: readonly DataCategory[];
  readonly at: number;
}

const ROUTES = new Set([
  '/api/v1/ai/status',
  '/api/v1/ai/preview',
  '/api/v1/ai/consent',
  '/api/v1/ai/ask',
  '/api/v1/ai/disable',
]);

export function isAiRoute(pathname: string): boolean {
  return ROUTES.has(pathname);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isCategoryList = (value: unknown): value is DataCategory[] =>
  Array.isArray(value) &&
  value.length <= DATA_CATEGORIES.length &&
  value.every((item) => (DATA_CATEGORIES as readonly unknown[]).includes(item));

// Redact before cutting: a cut through a token would leave a prefix no pattern recognizes.
const str = (value: unknown, max = 500): string =>
  typeof value === 'string' ? redactSensitiveText(value).slice(0, max) : '';
const list = (value: unknown, max = 400): unknown[] =>
  Array.isArray(value) ? value.slice(0, max) : [];

/** What the browser may add to the context: its Sandbox, scenario results and interview. */
function readBrowserInput(value: unknown): ContextInput {
  if (!isRecord(value)) return {};
  const out: { -readonly [K in keyof ContextInput]: ContextInput[K] } = {};
  if (isRecord(value.sandbox)) {
    const sandbox = value.sandbox;
    out.sandbox = {
      components: list(sandbox.components)
        .filter(isRecord)
        .map((c) => ({ label: str(c.label, 80), kind: str(c.kind, 40) })),
      connections: list(sandbox.connections)
        .filter(isRecord)
        .map((c) => ({ from: str(c.from, 80), to: str(c.to, 80), intent: str(c.intent, 20) })),
      notes: list(sandbox.notes)
        .filter(isRecord)
        .map((n) => ({ kind: str(n.kind, 20), text: str(n.text) })),
    };
  }
  if (isRecord(value.simulation))
    out.simulation = { lines: list(value.simulation.lines, 60).map((line) => str(line, 200)) };
  if (Array.isArray(value.interview)) {
    out.interview = list(value.interview, 40)
      .filter(isRecord)
      .map((turn) => ({ question: str(turn.question), answer: str(turn.answer, 2000) }));
  }
  return out;
}

/** The discovered graph as names and kinds, and evidence paths (workspace-relative already). */
function graphInput(graph: ArchitectureGraph): ContextInput {
  const label = new Map(graph.nodes.map((node) => [node.id, node.label]));
  const paths = new Set<string>();
  for (const node of graph.nodes) for (const evidence of node.evidence) paths.add(evidence.path);
  return {
    graph: {
      components: graph.nodes.map((node) => ({ label: node.label, kind: node.type })),
      relations: graph.edges.map((edge) => ({
        from: label.get(edge.source) ?? edge.source,
        to: label.get(edge.target) ?? edge.target,
        kind: edge.type,
      })),
    },
    evidencePaths: [...paths].sort(),
  };
}

export class AiRoutes {
  private readonly ledger = new ConsentLedger();
  private readonly previews = new Map<string, Preview>();
  /** Answers streaming now: `disable` cancels them all. */
  private readonly inFlight = new Set<AbortController>();
  private disabled: boolean;
  private readonly now: () => number;

  constructor(private readonly options: AiOptions) {
    this.disabled = options.disabled ?? false;
    this.now = options.now ?? Date.now;
  }

  status(): object {
    const provider = this.options.provider;
    return {
      configured: provider !== null,
      disabled: this.disabled,
      provider: provider
        ? {
            id: provider.id,
            kind: provider.kind,
            displayName: provider.displayName,
            model: provider.model,
          }
        : null,
      consents: provider ? this.ledger.of(provider.id) : [],
      categories: DATA_CATEGORIES.map((id) => ({ id, label: CATEGORY_LABELS[id] })),
    };
  }

  async handle(
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    context: { readonly graph: () => ArchitectureGraph; readonly origin: string },
  ): Promise<void> {
    if (pathname === '/api/v1/ai/status') {
      if (req.method !== 'GET' && req.method !== 'HEAD')
        return json(res, 405, { error: 'Method not allowed' });
      return json(res, 200, this.status(), req.method === 'HEAD');
    }
    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
    if (req.headers.origin !== context.origin)
      return json(res, 403, { error: 'Same-origin request required' });
    if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
      return json(res, 415, { error: 'JSON required' });
    }
    let body: unknown;
    try {
      body = JSON.parse(await readBody(req, MAX_AI_BODY_BYTES));
    } catch (error) {
      return json(res, error instanceof BodyTooLarge ? 413 : 400, {
        error: error instanceof BodyTooLarge ? 'Body too large' : 'Invalid JSON',
      });
    }
    if (pathname === '/api/v1/ai/disable') {
      // Always allowed: turning AI off never needs a provider.
      this.disabled = true;
      this.ledger.revokeAll();
      this.previews.clear();
      for (const controller of this.inFlight) controller.abort();
      res.statusCode = 204;
      res.end();
      return;
    }
    const provider = this.options.provider;
    if (this.disabled) return refuse(res, 403, 'AI is turned off for this session.', 'disabled');
    if (!provider) return refuse(res, 409, new AiError('unconfigured').message, 'unconfigured');
    if (!isRecord(body)) return json(res, 422, { error: 'Expected a JSON object' });

    if (pathname === '/api/v1/ai/preview') {
      if (!isCategoryList(body.categories))
        return json(res, 422, { error: 'Unknown data category' });
      const input = { ...graphInput(context.graph()), ...readBrowserInput(body.input) };
      const built = buildContext(input, body.categories);
      const hash = createHash('sha256')
        .update(JSON.stringify([built.text, built.categories]))
        .digest('hex');
      this.prune();
      // Delete first so a refreshed preview moves to the end of the eviction order.
      this.previews.delete(hash);
      this.previews.set(hash, { text: built.text, categories: built.categories, at: this.now() });
      return json(res, 200, { hash, provider: { id: provider.id, kind: provider.kind }, ...built });
    }

    if (pathname === '/api/v1/ai/consent') {
      if (
        body.provider !== provider.id ||
        !isCategoryList(body.categories) ||
        body.categories.length === 0
      ) {
        return json(res, 422, {
          error: 'Expected {"provider": the configured provider, "categories": [...]}',
        });
      }
      this.ledger.grant(provider.id, body.categories);
      res.statusCode = 204;
      res.end();
      return;
    }

    // ask
    const preview =
      typeof body.previewHash === 'string' ? this.previews.get(body.previewHash) : undefined;
    if (!preview || this.now() - preview.at > PREVIEW_TTL_MS) {
      return refuse(
        res,
        409,
        'Preview the context again before asking: the last preview is missing or stale.',
        'stale-preview',
      );
    }
    if (!this.ledger.covers(provider.id, preview.categories)) {
      return refuse(res, 403, new AiError('refused-consent').message, 'refused-consent');
    }
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (message.length === 0 || message.length > MAX_MESSAGE_LENGTH) {
      return json(res, 422, {
        error: `A message of 1 to ${MAX_MESSAGE_LENGTH} characters is required`,
      });
    }
    if (containsSecretPattern(message) || containsHomePath(message)) {
      return refuse(
        res,
        422,
        'The message looks like it contains a credential or a home folder path, so it was not sent.',
        'sensitive-message',
      );
    }
    await this.stream(req, res, provider, buildRequest(preview.text, message));
  }

  private async stream(
    req: IncomingMessage,
    res: ServerResponse,
    provider: ProviderAdapter,
    request: ReturnType<typeof buildRequest>,
  ): Promise<void> {
    const controller = new AbortController();
    this.inFlight.add(controller);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const cancel = (): void => controller.abort();
    req.once('close', cancel);
    res.once('close', cancel);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.flushHeaders();
    const send = (event: string, data: unknown): void => {
      if (res.writableEnded || res.destroyed) return;
      // U+2028 and U+2029 survive JSON.stringify but end a line for some readers: escape them.
      const payload = JSON.stringify(data)
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
      res.write(`event: ${event}\ndata: ${payload}\n\n`);
    };
    // The abort is enforced here too: an adapter that ignores its signal still stops.
    const aborted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new AiError('cancelled')), {
        once: true,
      });
    });
    aborted.catch(() => undefined);
    const iterator = provider.complete(request, controller.signal)[Symbol.asyncIterator]();
    let total = 0;
    try {
      for (;;) {
        const step = await Promise.race([iterator.next(), aborted]);
        if (step.done) break;
        if (typeof step.value !== 'string') throw new AiError('invalid-output');
        total += step.value.length;
        if (total > MAX_ANSWER_CHARS) throw new AiError('invalid-output');
        send('chunk', { text: step.value });
      }
      send('done', {});
    } catch (error) {
      const kind = timedOut
        ? 'timeout'
        : error instanceof AiError
          ? error.kind
          : controller.signal.aborted
            ? 'cancelled'
            : 'unreachable';
      // A fixed message per kind: never the provider's own text, which may echo the request.
      send('error', { kind, message: new AiError(kind).message });
    } finally {
      this.inFlight.delete(controller);
      controller.abort();
      void Promise.resolve(iterator.return?.()).catch(() => undefined);
      clearTimeout(timer);
      req.off('close', cancel);
      res.off('close', cancel);
      res.end();
    }
  }

  private prune(): void {
    const now = this.now();
    for (const [hash, preview] of this.previews)
      if (now - preview.at > PREVIEW_TTL_MS) this.previews.delete(hash);
    while (this.previews.size >= MAX_PREVIEWS)
      this.previews.delete(this.previews.keys().next().value!);
  }
}

function refuse(res: ServerResponse, status: number, message: string, kind: string): void {
  json(res, status, { error: message, kind });
}
