# Deployment manifests and the Phase 4 exit gate (Phase 4 PR 3)

- **Status:** written by Claude on 2026-11-30 under the owner's standing instruction to continue to 1.0 without stopping. Every decision is Claude's call, listed in §11 for the owner to overturn.
- **Parent spec:** [`2026-11-23-architecture-discovery-design.md`](2026-11-23-architecture-discovery-design.md), "Deployment and closing (PR 3, outline)". That outline stays binding; this document settles what it left open.
- **Studio rules:** [`2026-11-23-studio-redesign-design.md`](2026-11-23-studio-redesign-design.md) §5.
- **Glossary:** [`CONTEXT.md`](../../../CONTEXT.md).

## 1. Intent

After PR 2 the System view shows what the code says: services, their calls, topics and jobs. It still does not show **how the system is deployed**: which packages are built into images, which images Kubernetes runs, with how many replicas, and on which ports. PR 3 reads Dockerfiles and Kubernetes manifests as data and attaches that to the components the person already sees. It then measures precision on real open-source projects and closes Phase 4.

## 2. Goals, non-goals, anti-goals

**Goals**
- **A deployable package is visible.** A package with a Dockerfile in its directory is a service. The inspector lists its base image and exposed ports.
- **Kubernetes workloads attach to their package.**
  - A `Deployment`, `StatefulSet` or `CronJob` whose image is named like exactly one package attaches to it, with replicas and ports.
  - A workload running a known infrastructure image (`postgres`, `redis` and the like) becomes an observed datastore or queue, as in Compose.
  - Any other workload is a service of its own.
- **Scheduled jobs from Kubernetes.** A `CronJob` with a literal schedule is a job.
- **Ports from Services.** A Kubernetes `Service` adds its ports to the one workload its selector matches.
- **A measured precision report** on three open-source projects, with **zero false `observed` items** as the gate (parent spec).
- **Phase 4 closed,** with exit-gate evidence in the roadmap.

**Non-goals**
- Evaluating anything:
  - Helm templates, Kustomize overlays, Dockerfile `ARG` substitution;
  - `${…}` in manifests;
  - `envsubst`;
  - Jsonnet;
  - CUE.
- Ingress, NetworkPolicy, ConfigMap, Secret, HPA, operators and CRDs.
- Kubernetes Service names as call hosts. Resolving `http://api` through a Service is Phase 6 cross-artifact resolution.
- Terraform, Pulumi, serverless frameworks and CI pipelines.

**Anti-goals**
- **Reading secrets.**
  - `Secret` documents are never read past their `kind`.
  - `env`, `envFrom`, `command`, `args`, `volumes` and annotations are never stored.
  - A Dockerfile's `ENV`, `ARG` values, `RUN`, `COPY` and `CMD` are never stored.
- **A box per YAML file.** A workload that belongs to a package is not a second box; it attaches to the package.
- **Starving manifests.** YAML scanning never truncates the inventory (§4).

## 3. Constraints

- AGENTS.md invariants and the analyzer contract are unchanged. Both analyzers are pure and use only existing dependencies (`yaml` 2.x), so this PR adds no new runtime dependency.
- `archwise.graph` stays version 1. The view graph stays version 2, with additive optional fields only.
- Determinism: the same files give byte-identical graphs.

## 4. Inputs and budgets

**`dockerfile` 1.0.0**
- Reads files named `Dockerfile`, `Dockerfile.*`, `*.Dockerfile` or `Containerfile`.
- They are name-matched, so they use the inventory budget, like Compose.

**`kubernetes-manifest` 1.0.0**
- Reads `.yaml` and `.yml` files, as a **source** analyzer. They share the source budget (5,000 files and 32 MiB), so a repository full of YAML never truncates the inventory.
- Name-matched YAML (Compose, `pnpm-workspace.yaml`) stays on the inventory budget. The runner may hand it to this analyzer by extension, and the pre-check below ignores it.
- The source exclusions apply: test directories, `e2e/` and the rest.
- A YAML file without a top-level `apiVersion:` and `kind:` line is ignored silently, without parsing. Most YAML (CI workflows, i18n) is not Kubernetes, and listing it would flood Scan notes.

## 5. What the analyzers read

### 5.1 Dockerfile

**Parsing.** The file is parsed line by line:
- `\` continuations are joined;
- `#` comment lines are dropped;
- heredoc bodies (`<<EOF` … `EOF`) are skipped;
- instructions are case-insensitive.

**What is kept.** Only two instructions:
- **`FROM [--platform=…] <image> [AS <name>]`.** The deployment's image is the **final stage's** base. When that base names an earlier stage, its base is followed back. An image containing `$` is kept as text, masked, and its technology is unknown.
- **`EXPOSE`.** Literal ports (`3000`, `3000/tcp`, `80 443`) of the final stage and the stages it builds on. A computed port (`$PORT`) is counted as `dynamic-target`.

**Owning package.** The Dockerfile belongs to the package whose directory **is** its directory, not an ancestor. Otherwise it is the gap `unmatched-build-context`. The fact is `deployment` with `kind: 'dockerfile'` (§7).

**Role.** A package that a Dockerfile builds is a deployable service:
- a `module` becomes an `observed` `service`, with reason `dockerfile`;
- a frontend stays a frontend;
- a workspace root (with `workspaces` or `pnpm-workspace.yaml`) never changes role, because a root Dockerfile usually builds one app of the monorepo. It still lists the deployment.

**Invalid input.** A Dockerfile with no `FROM` is the gap `invalid-syntax`.

### 5.2 Kubernetes

**Parsing.**
- Each file is split into documents with `yaml` `parseAllDocuments`, with the Compose limits: core schema, unique keys, at most 100 aliases.
- A document that fails is the gap `invalid-syntax` for the file.
- A file with `{{` (a Helm template), or named `kustomization.yaml` / `kustomization.yml`, is the gap `unsupported`.

**Kinds read.** Only `Deployment`, `StatefulSet`, `CronJob` and `Service`, from any `apiVersion`. Any other kind is ignored. A `Secret` is not read past its `kind`.

**Workload fields.**
- **Name:** `metadata.name`, which must be a literal string.
- **Containers:**
  - `spec.template.spec.containers` for a `Deployment` or `StatefulSet`;
  - `spec.jobTemplate.spec.template.spec.containers` for a `CronJob`.

  Each container with a literal `image` is one deployment fact.
- **Ports:** each container's `ports[].containerPort`.
- **Replicas:** `spec.replicas` when it is a literal integer, else null.
- **Schedule:** a `CronJob`'s literal `spec.schedule`.

**Service.** `spec.selector`, as literal labels, matches the workloads in the same repository whose `spec.template.metadata.labels` contain every selector label.
- **Exactly one match:** its `ports[].port` and `targetPort` numbers are added to that workload.
- **Two or more:** no ports are attached, and the analyzer counts it (count code `ambiguous-selector`). Analyzers return facts, gaps and counts, not diagnostics, so this becomes the info note "N Kubernetes services select more than one workload".
- **None:** nothing happens.

**Image catalog.** An image found in the catalog (`postgres`, `redis`, `rabbitmq`, `bitnami/kafka`, …) is marked with its resource kind and technology, as Compose images are.

**Evidence.** Line ranges cover the workload document and, for ports, the `ports` entries.

## 6. Resolving deployments

A `dockerfile` deployment attaches to its package (§5.1).

A Kubernetes workload resolves in this order:
1. **Catalog image.** An `observed` resource node `k8s:<rootPrefix><file>#<Kind>/<name>`. It takes the resource kind, is labelled with the workload name, and has the reason `k8s-image:<image>`. Client-library relations of that technology attach to it when it is the workspace's only node of that technology, Compose and Kubernetes together (the existing merge rule).
2. **Named like one package.**
   - The image's repository name is its last path segment, without registry, tag or digest: `ghcr.io/acme/shop-api:1.2` → `shop-api`.
   - It matches a package in the same user root when it equals one of:
     - a Compose service name linked to that package;
     - the last segment of the package name;
     - the package name with its scope dropped and `/` replaced by `-` (`@shop/api` → `shop-api`).
   - **Exactly one package matches:** the workload attaches to it as a deployment. A `module` becomes an `inferred` `service`. The reasons are `k8s-workload:<Kind>/<name>` and `k8s-image-match:<image>`.
   - **Two or more match:** the diagnostic `Ambiguous Kubernetes image: <image> matches <A>, <B>`, and the workload falls to rule 3.
3. **Otherwise,** an `observed` service node `k8s:…`, whose technology is the image repository name, with the reason `k8s-workload:<Kind>/<name>`.

**A `CronJob`** with a literal schedule becomes a job node:
- its id is `job:<owner>#<file>#<schedule>`, as in PR 2;
- its technology is "Kubernetes CronJob";
- its owner is the package of rule 2; failing that, the job stands alone, contained by nothing;
- the `contains` edge is `inferred` when the owner came from an image match.

## 7. Model

**Fact `deployment`:**

```text
{ type, package: string | null, file, kind: 'dockerfile' | 'Deployment' | 'StatefulSet' | 'CronJob',
  name, image: string | null, resource: { kind, technology, label } | null,
  ports: number[], replicas: number | null, schedule: string | null, evidence }
```

- A Kubernetes `Service` contributes ports to a workload's fact and has no fact of its own.
- `package` is set only by `dockerfile`. Kubernetes workloads resolve in the resolver (§6).

**View graph v2 additions.**
- Node field `deployments?: { kind, name, image, ports, replicas, schedule, evidence }[]`, sorted by place. Images are masked with `maskSecretsInValue`.
- Nodes `k8s:…` of type `service`, `datastore` or `queue`.
- Jobs from `CronJob`s.

**Revision.**
- `k8s:` nodes map like `compose:` ones, by type.
- The deployment lists are view-only, like Compose properties (ADR 0008).
- The diagnostic code `ambiguous-k8s-image` is a warning.
- The note code `k8s-ambiguous-selector` is info.

**Reason families**, each with a Studio sentence:

| Family | Sentence |
|---|---|
| `dockerfile` | "a Dockerfile builds it from **node:22-alpine**" |
| `k8s-workload` | "Kubernetes runs it as **Deployment api**" |
| `k8s-image` | "Kubernetes runs the **postgres** image" |
| `k8s-image-match` | "its Kubernetes image **ghcr.io/acme/api** is named like this package" |

## 8. Studio

- **Details gains a Deployment section,** one line per deployment, each with its source:
  - `Dockerfile · node:22-alpine · ports 3000 · apps/api/Dockerfile:1`;
  - `Kubernetes Deployment api · ghcr.io/acme/api:1.2 · 3 replicas · ports 3000 · k8s/api.yaml:1–24`.
- **Pieces.**
  - A Kubernetes-only service uses the service piece.
  - A catalog workload uses its resource piece.
  - A CronJob uses the job's clock.
- **The summary line** adds "runs in Kubernetes" when a component has a Kubernetes deployment, as it says "runs in compose.yaml" today.

## 9. Precision review (PR 3b)

- **Projects.** Three open-source projects under MIT or Apache-2.0, chosen in the PR 3b plan. Each must:
  - be a Node or TypeScript project;
  - include Compose or Kubernetes;
  - have a frontend and at least one service.
- **Fixtures.** Each is vendored as a trimmed copy in `packages/test-fixtures`, with its license and attribution. Only the files the analyzers read, cut to what the review needs.
- **Expected graphs.** Each is checked by hand into the repository. Its review lists every node and edge as true or false, and every expected item the graph missed.
- **Report.** `docs/precision-review.md` has one table per project and a summary:
  - observed precision;
  - inferred precision;
  - recall.
- **Gate.** Any false `observed` item blocks the exit gate. Inferred precision is reported, not gated. A test pins each project's graph, so a regression fails CI.

## 10. Delivery

Two pull requests, each shippable:
1. **PR 3a: deployment manifests.** Both analyzers, the resolver, the revision, the Studio Details section, the fixture (the API gains a Dockerfile, and `k8s/` gains a Deployment for the API, a StatefulSet for Postgres, a Service and a CronJob), and the docs.
2. **PR 3b: precision review and the exit gate.** The vendored fixtures, the expected graphs, the report, fixes for any false positives found, and the roadmap's Phase 4 exit-gate evidence.

## 10a. Changes after review (2026-11-30)

The independent review and runs on three open-source projects (the voting app, `microservices-demo` and Turborepo's `with-docker`) changed §4 and §6:
- **Content markers.** YAML is an input only when it has top-level `apiVersion:` and `kind:` lines: discovery checks before charging the source budget, so lockfiles, workflows and translations never cost budget or become gaps. Source exclusions apply only to the extensions of the analyzer that declares them.
- **Identity.** A workload is one per namespace, kind and name, whichever files declare it; ids are `k8s:<namespace>/<Kind>/<name>`. Services match within their namespace through a label index.
- **Matching.** Packages also answer to their directory name, and a workload without an image match attaches to the one package or Compose service named like the workload. A catalog workload named like a Compose resource of its technology is that component, and client libraries prefer Compose resources. The diagnostic is `Ambiguous Kubernetes workload` (`ambiguous-k8s-workload`).
- **Roles.** A Dockerfile's observed role counts only for the role it decides.

## 11. Calls made by Claude (owner may overturn)

- Deployments attach to packages as Details lines, not as separate deployment-unit nodes, to keep one box per component (the parent spec's "deployment units" are these lines).
- A Dockerfile makes a library an observed service. A workspace root's role never changes.
- Kubernetes YAML shares the source budget, and YAML without `apiVersion`/`kind` lines is ignored without a gap.
- Kubernetes images link to packages by repository name (three name forms), as inferred.
- Service selectors match by label containment within one repository. Kubernetes Service names are not call hosts until Phase 6.
- Helm and Kustomize files are `unsupported` gaps. Only `Deployment`, `StatefulSet`, `CronJob` and `Service` are read.
- Two PRs (3a and 3b).
