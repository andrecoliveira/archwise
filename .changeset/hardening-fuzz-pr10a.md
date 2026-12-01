---
'@archwise/server': patch
'@archwise/cli': patch
---

Hardening:

- **Server fix.** The local API no longer answers 500 when a rebase or rename request body is a JSON `null`, number or list. Fuzzing found it.
- **Credentials.** The browser launcher no longer inherits AI provider keys from the environment.
- **Threat-model review.** The release candidate has one, and seeded fuzzing now covers every analyzer, the schemas, the Sandbox log and imports, and the API's write routes.
