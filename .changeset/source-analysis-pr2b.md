---
'@archwise/application': patch
'@archwise/analyzers': patch
'@archwise/cli': patch
'@archwise/web': patch
'@archwise/test-fixtures': patch
---

The System view now shows how services connect. Outbound HTTP calls resolve into `calls` edges when exactly one service matches: by a Compose host (`http://api:3000`), by an env name (`NEXT_PUBLIC_API_URL` → `api`), or by a single matching route for a relative URL. Ambiguous calls draw nothing and say so, and public API calls never become internal edges. Queue topics from BullMQ, KafkaJS and amqplib become topic nodes with `publishes` and `consumes` edges and a link to their broker, drawn as a conveyor in their own colour. Scheduled jobs from node-cron, NestJS `@Cron` and BullMQ repeat options become job nodes contained by their service. Connections that a library states are not lifted onto the services that import it; a note lists them and opens All packages. The analyzer also skips `*.e2e-spec.*`, `*.d.mts`, `*.d.cts` and `test/` and `tests/` directories, and ignores imports whose names are all types. Because the analyzer version changes, every project records a new revision.
