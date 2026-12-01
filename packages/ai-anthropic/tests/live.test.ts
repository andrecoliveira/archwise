import { expect, test } from 'vitest';
import { buildRequest } from '@archwise/ai';
import { createAnthropicAdapter } from '../src/index.js';

/*
 * Live check (spec §6): opt-in only, never in CI. Run with ARCHWISE_AI_LIVE=1 and
 * ANTHROPIC_API_KEY set; it sends one short synthetic request.
 */
const enabled = process.env.ARCHWISE_AI_LIVE === '1' && Boolean(process.env.ANTHROPIC_API_KEY);

test.skipIf(!enabled)(
  'a live answer streams text',
  async () => {
    const adapter = createAnthropicAdapter({ apiKey: process.env.ANTHROPIC_API_KEY! });
    let text = '';
    const request = buildRequest(
      '## Sandbox proposal\n- proposed Cache (cache)',
      'In one sentence: why add a cache?',
      512,
    );
    for await (const chunk of adapter.complete(request, AbortSignal.timeout(60_000))) text += chunk;
    expect(text.length).toBeGreaterThan(0);
  },
  90_000,
);
