---
'@archwise/cli': patch
---

Optional AI is now available when you configure a provider in the environment that starts `archwise --serve`:

- **A local model server:** `ARCHWISE_AI_PROVIDER=openai-compatible` and `ARCHWISE_AI_MODEL`.
- **Claude:** `ARCHWISE_AI_PROVIDER=anthropic` and `ANTHROPIC_API_KEY`.

The terminal says whether the provider is local or remote, and never shows a key. `--no-ai` turns AI off. Nothing is sent before you preview the exact context and consent in the Sandbox's AI assistant.
