import type { AiOptions } from '@archwise/server';
import { createAnthropicAdapter } from '@archwise/ai-anthropic';
import { createOpenAiCompatibleAdapter } from '@archwise/ai-openai-compatible';

/*
 * The composition root for optional AI (Phase 9c, spec 2026-12-01 interviewer §6). The provider
 * comes only from the process environment; values never appear in notices, logs or the browser.
 * Nothing is sent until the user previews the context and consents in the Studio.
 */

export interface AiConfiguration {
  readonly options: AiOptions;
  /** One line for the terminal: names, never values. */
  readonly notice: string | null;
}

export function configureAi(
  env: Readonly<Record<string, string | undefined>>,
  enabled: boolean,
): AiConfiguration {
  const choice = env.ARCHWISE_AI_PROVIDER?.trim();
  if (!enabled) {
    return {
      options: { provider: null, disabled: true },
      notice: 'AI is off for this session (--no-ai).',
    };
  }
  if (!choice) return { options: { provider: null }, notice: null };
  const model = env.ARCHWISE_AI_MODEL?.trim() || undefined;
  try {
    if (choice === 'anthropic') {
      const apiKey = env.ANTHROPIC_API_KEY?.trim();
      if (!apiKey) return unconfigured('ARCHWISE_AI_PROVIDER=anthropic needs ANTHROPIC_API_KEY.');
      const provider = createAnthropicAdapter({ apiKey, ...(model ? { model } : {}) });
      return configured(provider.displayName, provider.model, provider.kind, provider);
    }
    if (choice === 'openai-compatible') {
      if (!model)
        return unconfigured('ARCHWISE_AI_PROVIDER=openai-compatible needs ARCHWISE_AI_MODEL.');
      const baseUrl = env.ARCHWISE_AI_BASE_URL?.trim() || undefined;
      const apiKey = env.ARCHWISE_AI_API_KEY?.trim() || undefined;
      const provider = createOpenAiCompatibleAdapter({
        model,
        ...(baseUrl ? { baseUrl } : {}),
        ...(apiKey ? { apiKey } : {}),
      });
      return configured(provider.displayName, provider.model, provider.kind, provider);
    }
  } catch {
    return unconfigured('The AI configuration is not valid (check ARCHWISE_AI_BASE_URL).');
  }
  return unconfigured('ARCHWISE_AI_PROVIDER must be "openai-compatible" or "anthropic".');
}

function unconfigured(reason: string): AiConfiguration {
  return { options: { provider: null }, notice: `AI not configured: ${reason}` };
}

function configured(
  name: string,
  model: string,
  kind: 'local' | 'remote',
  provider: AiOptions['provider'],
): AiConfiguration {
  return {
    options: { provider },
    notice:
      `AI available: ${name}, ${model} (${kind === 'remote' ? 'remote: what you send leaves this computer' : 'local'}). ` +
      'Nothing is sent until you preview it and consent in the Studio.',
  };
}

/** Variables that carry provider credentials: never inherited by a process Archwise starts. */
export const AI_CREDENTIAL_VARIABLES = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ARCHWISE_AI_API_KEY',
] as const;

/** The environment for a child process (the browser launcher), without provider credentials. */
export function withoutAiCredentials(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env };
  for (const name of AI_CREDENTIAL_VARIABLES) delete copy[name];
  return copy;
}
