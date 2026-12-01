---
'@archwise/web': patch
'@archwise/server': patch
---

Optional AI groundwork, consent first.

- **Contracts.** A provider-neutral `@archwise/ai` package.
- **Server.** Local routes that send nothing until a provider is configured, you have previewed the exact text, and you have consented for that provider and every kind of data in it. The ask must also follow its preview within 10 minutes.
- **Studio.** An **AI assistant** in the Sandbox that appears only when a provider is configured. It shows the preview, then streams the answer labelled "Model output — not verified". Each proposed change waits for **Accept**.
- **Never sent.** Source and code excerpts.
- **Turning it off.** **Turn off AI for this session** drops all consent.

Provider adapters come in the next release.
