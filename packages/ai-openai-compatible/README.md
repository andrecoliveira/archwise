# @archwise/ai-openai-compatible

The **local** AI adapter (Phase 9c): any OpenAI-compatible `/chat/completions` endpoint, such as a model server on this machine. It uses plain `fetch` and server-sent events, with no SDK and no new dependency. Only the CLI composition root imports it.

- **Configuration:**
  - `ARCHWISE_AI_PROVIDER=openai-compatible`.
  - `ARCHWISE_AI_MODEL` (required).
  - `ARCHWISE_AI_BASE_URL` (default `http://127.0.0.1:11434/v1`).
  - `ARCHWISE_AI_API_KEY` (optional), which is sent as a bearer token.
- **Local or remote:** the adapter is **local** only when the base URL's host is loopback (`127.0.0.1`, `localhost`, `::1`). Any other host is labelled **remote** in the terminal and the Studio, because what you send leaves this computer.
- **Data sent:** only the previewed, consented context and the user's message. There are no tools and no source.
- **Retention:** whatever the endpoint you configure does.

- **Redirects are refused.** An endpoint cannot forward the context to another host while it is labelled local.
- **A base URL that is malformed, not HTTP, or carries credentials leaves AI unconfigured,** and the terminal names the setting to fix. So does a key over plain `http` to another machine.
- **Limits.** A line longer than 1 MiB, or an error reported inside the stream, ends the answer with a fixed message.
