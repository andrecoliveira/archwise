# @archwise/ai-anthropic

The optional **remote** AI adapter (Phase 9c): Claude through the official `@anthropic-ai/sdk` (pinned to 1.9.0, Apache-2.0). Only the CLI composition root imports it; the boundary rule `ai-adapters-cli-only` enforces this.

- **Configuration:** set `ARCHWISE_AI_PROVIDER=anthropic` and `ANTHROPIC_API_KEY` in the environment that starts `archwise --serve`. `ARCHWISE_AI_MODEL` is optional (default `claude-opus-5-5`). The key stays in the server process: never in the browser, the store, logs or exports.
- **Endpoint:** `https://api.anthropic.com/v1/messages` (or `ANTHROPIC_BASE_URL` if you set it), streamed. The adapter sets no retries and offers no tools.
- **Policy declines:** a declined request is retried server-side on Anthropic's recommended fallback model (beta `server-side-fallback-2026-07-01`, `fallbacks: "default"`). If the whole chain declines, the Studio shows "The AI provider declined to answer this request."
- **Data sent:** only the context the user previewed and consented to, in the categories they ticked, plus their message. Never source or code excerpts. See [Security](../../docs/security.md#remote-providers).
- **Retention:** whatever your Anthropic account's data-retention terms say. Archwise keeps no copy of the answer beyond the Studio page.

Tests use the SDK's `fetch` hook, so nothing reaches the network. The opt-in live check runs with `ARCHWISE_AI_LIVE=1` and a real key, and never runs in CI.
