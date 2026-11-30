---
'@archwise/analyzers': patch
'@archwise/domain': patch
'@archwise/cli': patch
'@archwise/test-fixtures': patch
---

Phase 4 closes with a precision review on three open-source projects (the Docker voting app, Google's microservices demo and Turborepo's with-docker example): every observed item is true. The review fixed three defects first. A Compose service built with `context: .` and `dockerfile: apps/web/Dockerfile` now links to `apps/web`, not to the workspace root. Express routes declared after `app.use(…)` in a chain are found. Image digests (`node:20@sha256:…`) are no longer masked as credentials. Because analyzer versions change, every project records a new revision.
