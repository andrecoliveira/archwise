---
'@archwise/server': patch
'@archwise/cli': patch
---

The protected loopback server of the Studio moved from the CLI into `@archwise/server`, behind a contract that depends only on the application and domain packages. Behaviour is unchanged; the CLI composes the server with the graph, the session service and an excerpt source.
