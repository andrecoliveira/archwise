# @archwise/ai-anthropic

The optional **remote** AI adapter (Phase 9c): Claude through the official `@anthropic-ai/sdk` (pinned to 1.9.0, Apache-2.0). Only the CLI composition root imports it; the boundary rule `ai-adapters-cli-only` enforces this.

- **Configuration:** set `ARCHWISE_AI_PROVIDER=anthropic` and `ANTHROPIC_API_KEY` in the environment that starts `archwise --serve`. `ARCHWISE_AI_MODEL` is optional (default `claude-opus-5-5`). The key stays in the server process: never in the browser, the store, logs or exports.
- **Endpoint:** always `https://api.anthropic.com/v1/messages`. `ANTHROPIC_BASE_URL` is ignored, so a leftover value cannot send the key and context elsewhere. The SDK's own logging is off, so `ANTHROPIC_LOG` cannot print responses. The SDK still adds any headers in `ANTHROPIC_CUSTOM_HEADERS`; leave it unset unless you mean it. The adapter sets no retries and offers no tools.
- **Policy declines:** a declined request is retried server-side on Anthropic's recommended fallback model (beta `server-side-fallback-2026-07-01`, `fallbacks: "default"`). Text the declining model wrote before the switch is discarded, so the answer is held until the turn ends and then shown whole. If the whole chain declines, the Studio shows "The AI provider declined to answer this request."
- **Data sent:** only the context the user previewed and consented to, in the categories they ticked, plus their message. Never source or code excerpts. See [Security](../../docs/security.md#remote-providers).
- **Retention:** whatever your Anthropic account's data-retention terms say. Archwise keeps no copy of the answer beyond the Studio page.

Tests use the SDK's `fetch` hook, so nothing reaches the network. The opt-in live check runs with `ARCHWISE_AI_LIVE=1` and a real key, and never runs in CI.
