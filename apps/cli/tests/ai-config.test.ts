import { describe, expect, test } from 'vitest';
import { configureAi, withoutAiCredentials } from '../src/ai-config.js';
import { parseCli } from '../src/index.js';

const key = ['sk', 'ant', 'config', 'y'.repeat(24)].join('-');

describe('optional AI configuration', () => {
  test('nothing configured means no provider and no notice', () => {
    expect(configureAi({}, true)).toEqual({ options: { provider: null }, notice: null });
  });

  test('--no-ai turns AI off, whatever the environment says', () => {
    const result = configureAi(
      { ARCHWISE_AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: key },
      false,
    );
    expect(result.options).toEqual({ provider: null, disabled: true });
    expect(parseCli(['--serve', '--no-ai'])).toMatchObject({ kind: 'inspect', ai: false });
    expect(parseCli(['--no-ai'])).toMatchObject({ kind: 'output', result: { exitCode: 2 } });
  });

  test('anthropic needs its key; the notice never shows it', () => {
    expect(configureAi({ ARCHWISE_AI_PROVIDER: 'anthropic' }, true).notice).toMatch(
      /needs ANTHROPIC_API_KEY/,
    );
    const result = configureAi({ ARCHWISE_AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: key }, true);
    expect(result.options.provider).toMatchObject({
      id: 'anthropic',
      kind: 'remote',
      model: 'claude-opus-5-5',
    });
    expect(result.notice).toMatch(/remote: what you send leaves this computer/);
    expect(JSON.stringify(result)).not.toContain(key);
  });

  test('openai-compatible needs a model, is local on loopback and remote elsewhere', () => {
    expect(configureAi({ ARCHWISE_AI_PROVIDER: 'openai-compatible' }, true).notice).toMatch(
      /needs ARCHWISE_AI_MODEL/,
    );
    const local = configureAi(
      { ARCHWISE_AI_PROVIDER: 'openai-compatible', ARCHWISE_AI_MODEL: 'llama' },
      true,
    );
    expect(local.options.provider).toMatchObject({ kind: 'local', model: 'llama' });
    const remote = configureAi(
      {
        ARCHWISE_AI_PROVIDER: 'openai-compatible',
        ARCHWISE_AI_MODEL: 'm',
        ARCHWISE_AI_BASE_URL: 'https://models.example.com/v1',
        ARCHWISE_AI_API_KEY: 'secret-value-123',
      },
      true,
    );
    expect(remote.options.provider).toMatchObject({ kind: 'remote' });
    expect(remote.notice).not.toContain('secret-value-123');
  });

  test('a bad base URL or an unknown provider leaves AI unconfigured, naming the setting', () => {
    const bad = configureAi(
      {
        ARCHWISE_AI_PROVIDER: 'openai-compatible',
        ARCHWISE_AI_MODEL: 'm',
        ARCHWISE_AI_BASE_URL: 'not a url',
      },
      true,
    );
    expect(bad.options.provider).toBeNull();
    expect(bad.notice).toMatch(/ARCHWISE_AI_BASE_URL/);
    expect(configureAi({ ARCHWISE_AI_PROVIDER: 'other' }, true).notice).toMatch(
      /must be "openai-compatible" or "anthropic"/,
    );
  });
});

test('a process Archwise starts never inherits a provider credential', () => {
  const env = {
    PATH: '/bin',
    ANTHROPIC_API_KEY: key,
    ARCHWISE_AI_API_KEY: 'k',
    ANTHROPIC_AUTH_TOKEN: 't',
    HOME: '/h',
  };
  expect(withoutAiCredentials(env)).toEqual({ PATH: '/bin', HOME: '/h' });
  expect(env.ANTHROPIC_API_KEY).toBe(key);
});
