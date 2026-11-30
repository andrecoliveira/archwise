# Precision review (Phase 4 exit gate)

Date: 2026-11-30. Analyzer versions:
- `docker-compose` 1.2.0;
- `dockerfile` 1.0.0;
- `kubernetes-manifest` 1.0.0;
- `node-roles` 1.1.0;
- `node-workspace` 1.0.0;
- `prisma-schema` 1.0.0;
- `ts-source` 1.2.0.

The parent spec ([architecture discovery](superpowers/specs/2026-11-23-architecture-discovery-design.md), "Deployment and closing") asks for:
- three to five open-source projects under compatible licenses;
- a hand-checked expected graph for each;
- a report of true, false and missed items.

The gate: **no false `observed` item.** Inferred precision is reported, not gated.

## Method

- **Projects.** Each is a trimmed copy in `packages/test-fixtures/src/oss/` at a pinned commit. It keeps only the files the analyzers read, unmodified ([licenses](../packages/test-fixtures/src/oss/LICENSES.md)). `scripts/vendor-precision-fixtures.mjs` regenerates the copies.
- **Review.** Each graph was produced by the built-in analyzers and reviewed against the project's files: every node, edge and route, and every deployment and Compose link on a component.
- **Counting.**
  - One item per node, per edge and per route.
  - A component's own Dockerfile, its Compose build link and the copies of one workload across manifest files are part of the claim about that component. They are checked with it, not counted again.
  - A workload or Compose service attached to another component *by name or image* is a separate, inferred item, because the match is Archwise's inference.
  - A reason on an edge (such as the `pg` client library on `result → db`) is checked, not counted.
- **Pinning.** `apps/cli/tests/precision.test.ts` pins the reviewed graphs: every node with its confidence, reasons and deployment count; every edge; and the routes it lists. Any change fails CI, and each revision is checked valid.
- **Not a held-out measurement.** The same three projects were used to find defects and then to measure. The defects below were fixed between the two, some in PR #22 (Kubernetes identity and name matching) and the rest in PR #23. So 100% observed precision is what these projects show after the fixes, not an estimate for unseen projects. The pinned graphs keep it from regressing. Future reviews should add projects that were not used for fixing.
- **What counts as a miss.** A miss is a relation or component the files state in a form Archwise claims to support. Relations stated only in languages or protocols outside Phase 4's scope (Python, .NET, Go, gRPC) are listed as out of scope, not as misses.

The first runs found the following defects. **All were fixed before this report.** The numbers below are after the fixes.

| Found in | Defect | Fix |
|---|---|---|
| voting app | Kubernetes workloads and Compose services were the same components drawn twice, and the duplicate PostgreSQL made the `pg` client edge ambiguous. | A catalog workload named like a Compose resource is that component. Workloads attach by name to Compose services. Client libraries prefer Compose resources. |
| microservices-demo | The same workloads in `kubernetes-manifests/`, `kustomize/base/` and `release/` became three boxes each. 37 false "ambiguous selector" notes. | A workload is one per namespace, kind and name. Services match in their namespace. |
| microservices-demo | `currencyservice` (package `grpc-currency-service`) was not linked to its Deployment. | Packages also answer to their directory name (fixed in PR #22, like the two rows above). |
| microservices-demo | `node:20-alpine@sha256:…` was masked as if it carried credentials. | Credentials in an image are masked only before a registry host and a path. |
| with-docker | Compose `context: .` with `dockerfile: apps/web/Dockerfile` linked both services to the workspace root package (false `observed` services). | A Dockerfile inside a package directory names the package (`docker-compose` 1.2.0). |
| with-docker | Express routes declared after `app.disable(…).use(…)` were missed. | The router receiver is followed back through method chains, but only through calls that return the app or router (`use`, `set(k, v)`, a route with a handler…), so `app.get(Token).get('/k', fn)` stays a non-route (`ts-source` 1.2.0). |

## dockersamples/example-voting-app

- Commit `63e9150`, Apache-2.0.
- Stack: Python vote app, Node result app, .NET worker, Redis, PostgreSQL, Compose and Kubernetes.

| Item | Level | Verdict |
|---|---|---|
| `db`: PostgreSQL (Compose) | observed | true |
| `redis`: Redis (Compose) | observed | true |
| Deployments `db` and `redis` attached to those Compose datastores by name and technology | inferred | true ×2 |
| `seed`, `vote`, `worker`: Compose services | observed | true ×3 |
| Deployments `vote` and `worker` attached to their Compose services by name | inferred | true ×2 |
| `result`: Node service (Express), built by Compose and by its Dockerfile | observed | true ×2 (node, Dockerfile) |
| Deployment `result` attached to it by name | inferred | true |
| Route `GET /` of `result` | observed | true |
| `depends_on` edges: seed→vote, vote→redis, worker→db, worker→redis, result→db | observed | true ×5 |
| `result` → `db` also through the `pg` client library | inferred reason on the observed edge | true |

- **Gaps:**
  - `docker-compose.images.yml` and `result/docker-compose.test.yml` are unsupported variants.
  - Compose build contexts and Dockerfiles without a `package.json` (`vote`, `worker`, `seed-data`, `result/tests`) are `unmatched-build-context`.
  - All are correct.
- **Misses:** none in scope.
- **Out of scope:** what the Python vote app and the .NET worker do in code.

## GoogleCloudPlatform/microservices-demo

- Commit `c7cb6d5`, Apache-2.0.
- Stack: eleven services in five languages, plain Kubernetes manifests, a Kustomize base and a release bundle. Only the two Node services' source is vendored.

| Item | Level | Verdict |
|---|---|---|
| Nine Kubernetes Deployments as services (adservice, cartservice, checkoutservice, emailservice, frontend, loadgenerator, productcatalogservice, recommendationservice, shippingservice), each listing its three manifest files | observed | true ×9 |
| `redis-cart`: Redis datastore from its Kubernetes Deployment | observed | true |
| `currencyservice` and `paymentservice` packages: services built by their Dockerfiles | observed | true ×2 |
| Their Deployments attached by image or directory name | inferred | true ×2 |

- **Gaps:**
  - The two `kustomization.yaml` files are unsupported.
  - Dockerfiles of the services without a `package.json` are `unmatched-build-context`.
  - All are correct.
- **Misses:** none in scope.
- **Out of scope:**
  - every service-to-service call (gRPC);
  - cartservice's use of Redis (C#);
  - the frontend being a web frontend (Go).

## vercel/turborepo `examples/with-docker`

- Commit `fce8bbd`, MIT.
- Stack: a Turborepo with a Next app, an Express API, shared packages, Dockerfiles and Compose.

| Item | Level | Verdict |
|---|---|---|
| `web`: frontend (Next), built by Compose and its Dockerfile | observed | true |
| `api`: service (Express), built by Compose and its Dockerfile | observed | true |
| Root and five shared packages as libraries | observed | true ×6 |
| Twelve declared dependency edges, four also stated by imports | observed | true ×12 |
| Routes `GET /message/:param` and `GET /status` of `api` | observed | true ×2 |

- **Gaps:** none.
- **Miss: web → api.** The web app calls `fetch(`${API_HOST}/message/${name}`)` with `const API_HOST = process.env.NEXT_PUBLIC_API_HOST || "http://localhost:3001"`.
  - By design, the literal rules do not follow constants (spec 2026-11-24 §5.2). The call is therefore counted as a computed target, and no edge is drawn.
  - A later phase may follow `const X = process.env.Y || '…'` in the same file.

## Summary

| Project | Observed items | False observed | Inferred items | False inferred | Misses in scope |
|---|---|---|---|---|---|
| example-voting-app | 13 | 0 | 5 | 0 | 0 |
| microservices-demo | 12 | 0 | 2 | 0 | 0 |
| with-docker | 22 | 0 | 0 | 0 | 1 |
| **Total** | **47** | **0** | **7** | **0** | **1** |

- **Observed precision: 47 of 47 (100%). The gate holds.**
- **Inferred precision:** 7 of 7.
- **Recall in scope:** 54 of 55 items, about 98%. The one miss is a design limit, documented above.
