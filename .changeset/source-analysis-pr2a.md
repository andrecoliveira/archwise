---
'@archwise/application': patch
'@archwise/discovery': patch
'@archwise/analyzers': patch
'@archwise/cli': patch
'@archwise/web': patch
'@archwise/test-fixtures': patch
---

Archwise reads TypeScript and JavaScript source as syntax. The new `ts-source` analyzer uses the `typescript` parser API only (no type checker, nothing executed). It finds imports of workspace packages, routes (Express, Fastify, Koa, NestJS and Next.js), outbound HTTP calls with literal targets (`fetch`, `axios`, `ky`) and environment variable names, each with its file and line. Import edges merge into the declared dependency edge or draw an observed `depends-on`. Routes, env names and unresolved calls appear under the inspector's Details. Call targets are masked and lose their query strings, and env values are never read.

Discovery skips test files, type declarations and minified files without reading them, and gives source files their own budget (5,000 files and 32 MiB), so source never truncates the inventory of manifests. Large gap lists and skipped files read as single, counted lines in Scan notes. Because the analyzer set changes, every project records a new revision, and a resumed session shows the "architecture changed" notice once.
