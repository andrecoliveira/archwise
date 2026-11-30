# Deployment Manifests PR 3a Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Read Dockerfiles and Kubernetes manifests as data and attach deployments to the components the Studio already shows:
- base images, ports, replicas and schedules;
- Kubernetes infrastructure workloads as datastores and queues;
- CronJobs as jobs.

**Architecture:**
- Two pure analyzers emit a new `deployment` fact.
- The resolver:
  - attaches Dockerfile deployments to their package;
  - links Kubernetes workloads to packages by image name;
  - otherwise creates `k8s:` nodes.
- The Studio lists deployments in Details.

**Tech Stack:** TypeScript, `yaml` 2.x (existing dependency), Svelte 5, Vitest, Playwright smoke.

**Spec:** `docs/superpowers/specs/2026-11-30-deployment-manifests-design.md` §1–§8 and §10, PR 3a. Parent: `docs/superpowers/specs/2026-11-23-architecture-discovery-design.md`.

## Global Constraints

- **Analyzer descriptors.**
  - `dockerfile` 1.0.0 reads the file names `Dockerfile`, `Dockerfile.*`, `*.Dockerfile` and `Containerfile`. Budget: `timeMs: 3000`, `maxFiles: 500`.
  - `kubernetes-manifest` 1.0.0 reads the extensions `.yaml` and `.yml`, with `source: true`. Budget: `timeMs: 10000`, `maxFiles: 5000`.
- **Never stored:**
  - in a Dockerfile: `ENV`, `ARG`, `RUN`, `COPY`, `CMD`, `ENTRYPOINT`, labels;
  - in a manifest: `env`, `envFrom`, `command`, `args`, `volumes`, annotations, and anything in a `Secret`.
- **Images** are stored masked with `maskSecretsInValue`.
- **Node ids.** `k8s:<rootPrefix><repo-relative file>#<Kind>/<name>`, where `<rootPrefix>` is `<rootId>/` only with several roots.
- **Reason families:** `dockerfile`, `k8s-workload`, `k8s-image` and `k8s-image-match`.
- **Count code `ambiguous-selector`.** It becomes the note "N Kubernetes services select more than one workload", with the info code `k8s-ambiguous-selector`.
- **Diagnostic.** `Ambiguous Kubernetes image: <image> matches <A>, <B>`, a warning with code `ambiguous-k8s-image`.
- **Formats.** No new runtime dependency. `archwise.graph` stays version 1, and the view graph stays version 2 with the additive field `deployments`.
- **Process.** Signed-off commits with the Co-Authored-By trailer, `npx --yes pnpm@10.34.9`, and `< /dev/null` after vitest.

## Review Focus

1. **A non-Kubernetes YAML file** (a GitHub workflow, an OpenAPI file, i18n) is never parsed into facts and gives no gap. *(Task 2: `non-Kubernetes YAML is ignored silently`.)*
2. **A Secret document with literal data** is never stored, and a container `env` with a password never reaches the graph. *(Task 2: `secrets and env never reach facts`.)*
3. **A multi-stage Dockerfile** whose final stage is `FROM build AS runtime` resolves the image through the stages. A Dockerfile with `ARG` in its `FROM` keeps the text and invents no technology. *(Task 1: `final stage image follows stage names`.)*
4. **Two packages named like one image** (`@a/api`, `@b/api`) draw no link and give one ambiguity warning. The workload becomes its own `k8s:` service. *(Task 3: `ambiguous image names link nothing`.)*
5. **A Helm template with `{{ .Values.image }}`** is an `unsupported` gap, never a parse error or a fact. *(Task 2: `helm and kustomize are unsupported`.)*

---

### Task 1: Contract and the `dockerfile` analyzer

**Files:**
- Modify: `packages/application/src/analyzer.ts` (the `deployment` fact, `isFact`, `COUNT_CODES += 'ambiguous-selector'`, `DEPLOYMENT_KINDS`)
- Modify: `packages/application/src/reason-codes.ts`
- Create: `packages/analyzers/src/dockerfile.ts`
- Modify: `packages/analyzers/src/index.ts` (built-ins)
- Tests: `packages/application/tests/run-analyzers.test.ts`, `packages/analyzers/tests/dockerfile.test.ts`, `packages/analyzers/tests/builtins.test.ts`

**Interfaces.** The fact:

```text
{ type: 'deployment', package: string | null, file, kind: 'dockerfile' | 'Deployment' | 'StatefulSet' | 'CronJob',
  name, image: string | null,
  resource: { kind: ResourceKind, technology, label } | null,
  ports: number[], replicas: number | null, schedule: string | null, labels: Record<string,string>, evidence }
```

`labels` holds the workload template labels (literal strings only). They are used for Service matching in the analyzer, not kept in the view graph.

The Dockerfile is parsed by `parseDockerfile(text): { stages: { image: string; name: string | null; ports: number[]; dynamicPorts: number }[] } | null`.

**Steps:**
- [ ] **Write the tests.**
  - `isFact accepts deployment facts`, with bad cases: an unknown kind, ports that are not integers, a non-string label value.
  - `final stage image follows stage names`:
    - `FROM node:22 AS build` … `FROM build AS runtime` gives `node:22`;
    - `FROM ${BASE}` gives the image `${BASE}` and a null resource.
  - `EXPOSE literal ports`:
    - `EXPOSE 3000 8080/tcp` gives `[3000, 8080]`;
    - `EXPOSE $PORT` adds a `dynamic-target` count.
  - `continuations, comments and heredocs`.
  - `a Dockerfile links only to the package in its directory`:
    - in `apps/api/Dockerfile`, the package's role is `service`, `observed`, with reason `dockerfile:node:22`;
    - in `docker/api/Dockerfile`, the gap is `unmatched-build-context`;
    - with no `FROM`, the gap is `invalid-syntax`.
  - `a workspace root's Dockerfile adds no role`.
  - `a frontend keeps its role`. The analyzer emits the role. The resolver keeps frontend over service.
  - `never stores ENV, ARG or RUN text`.
- [ ] **Run** them and see them FAIL.
- [ ] **Implement.**
  - `dockerfile.ts` emits a `deployment` fact (`kind: 'dockerfile'`, `name` = the file's base name, `replicas`/`schedule` null, `labels` `{}`) and a `package-role` fact (`service`, `observed`, reason `dockerfile:<image>`) when the package is not a workspace root.
  - A workspace root is a package with directory `''`, when other packages exist in the repository.
- [ ] **Run** them and see them PASS. **Commit:** `feat(analyzers): read Dockerfiles as data`.

### Task 2: The `kubernetes-manifest` analyzer

**Files:**
- Create: `packages/analyzers/src/kubernetes.ts`
- Modify: `packages/analyzers/src/yaml.ts`: add `parseYamlDocumentsWithLines(text): YamlLinesResult[] | null`, the same limits per document, null on any error.
- Modify: `packages/analyzers/src/index.ts`
- Tests: `packages/analyzers/tests/kubernetes.test.ts`, `builtins.test.ts`

**Steps:**
- [ ] **Write the tests.**
  - `reads Deployment, StatefulSet and CronJob containers`: name, image, ports, replicas, schedule and line ranges.
  - `catalog images carry their resource`: `postgres:16` gives `{ kind: 'datastore', technology: 'postgresql' }`.
  - `a Service adds its ports to the one workload it selects`.
  - `an ambiguous Service attaches nothing and is counted`: `ambiguous-selector` 1.
  - `non-Kubernetes YAML is ignored silently`: a GitHub workflow gives no fact and no gap.
  - `helm and kustomize are unsupported`: `{{` and `kustomization.yaml`.
  - `invalid YAML in a manifest is invalid-syntax`.
  - `secrets and env never reach facts`: a Secret with `stringData` and a container `env` with `value: hunter2`; `JSON.stringify(output)` has neither.
  - `computed names and images are skipped`: a non-string `metadata.name`.
- [ ] **Run** them and see them FAIL.
- [ ] **Implement.**
  - **Pre-check.** A file needs `/^apiVersion:/m` and `/^kind:/m`, else it is skipped.
  - **Gaps.** A file with `{{`, or named `kustomization.y*ml`, is `unsupported`.
  - **Documents.** Each document gives `kind`, `metadata.name` and its container list.
  - **Services.** Match them after all the repository's files are read.
  - **Ports.** Deduplicate and sort them ascending.
- [ ] **Run** them and see them PASS. **Commit:** `feat(analyzers): read Kubernetes workloads as data`.

### Task 3: Resolver and revision

**Files:**
- Modify:
  - `packages/application/src/architecture.ts`: the `ViewDeployment` type, node field `deployments`, the role confidence from facts, k8s resolution, the CronJob job, the note;
  - `apps/cli/src/revision.ts`: `k8s:` roots, the `ambiguous-k8s-image` code, the note code;
  - `docs/discovery.md` and the others, in Task 5.
- Tests: `apps/cli/tests/deployments.test.ts`

**Interfaces.** `ViewDeployment { kind, name, image: string | null, ports: number[], replicas: number | null, schedule: string | null, evidence }`.

**Steps:**
- [ ] **Write the tests.**
  - `a Dockerfile deployment is listed on its package and makes a library an observed service`.
  - `a role fact's confidence counts`: a Dockerfile role is observed even without Compose.
  - `a catalog workload is an observed resource node that client libraries attach to`: `k8s:k8s/db.yaml#StatefulSet/postgres`, datastore; the `pg` client edge targets it.
  - `a workload named like one package attaches to it`, through all three name forms. The package lists the deployment and gains the reasons `k8s-workload:Deployment/api` and `k8s-image-match:<image>`. A `module` becomes an `inferred` `service`.
  - `ambiguous image names link nothing`: one warning, and the workload becomes a `k8s:` service.
  - `an unmatched workload is an observed service`.
  - `a CronJob is a job contained by its package, or standalone`.
  - `the ambiguous-selector count becomes one note`.
  - `the revision is valid with k8s nodes in several roots`.
- [ ] **Run** them and see them FAIL.
- [ ] **Implement.**
  - Roles become observed when any role fact is observed or the package has aliases.
  - k8s resolution runs after the Compose loop.
  - `k8s:` resource nodes join `composeResources`.
  - Standalone CronJob ids are `job:k8s:<…>#<schedule>`. The revision finds their root through the `k8s:` part.
- [ ] **Run** them and see them PASS, together with the cli and application projects. **Commit:** `feat(application): attach deployments and resolve Kubernetes workloads`.

### Task 4: Studio

**Files:**
- Modify: `apps/web/src/graph-types.ts` (`deployments` validation), `Inspector.svelte` (the Deployment section), `claims.ts` (summary "runs in Kubernetes"), `reason-catalog.ts` (four sentences)
- Tests: the matching `*.test.ts` files

**Steps:**
- [ ] **Write the tests.**
  - Sentences (spec §7):
    - `dockerfile:node:22` reads "a Dockerfile builds it from **node:22**";
    - `k8s-workload:Deployment/api` reads "Kubernetes runs it as **Deployment api**";
    - `k8s-image:postgres:16` reads "Kubernetes runs the **postgres:16** image";
    - `k8s-image-match:ghcr.io/acme/api:1` reads "its Kubernetes image **ghcr.io/acme/api:1** is named like this package".
  - Details lists `Kubernetes Deployment api · ghcr.io/acme/api:1 · 3 replicas · ports 3000 · k8s/api.yaml · lines 1–24`.
  - The summary contains "runs in Kubernetes".
  - `isGraph` rejects `ports: ['x']`.
- [ ] **Run** them and see them FAIL.
- [ ] **Implement.**
- [ ] **Run** them and see them PASS. **Commit:** `feat(web): deployments in Details`.

### Task 5: Fixture, goldens, smoke, docs

- [ ] **Fixture.**
  - `apps/api/Dockerfile`: `FROM node:22-alpine AS build`, `FROM build`, `EXPOSE 3000`.
  - `k8s/api.yaml`: a Deployment `api` with image `ghcr.io/shop/api:1.0`, 2 replicas and `containerPort: 3000`, plus a Service.
  - `k8s/rabbitmq.yaml`: a StatefulSet `rabbitmq` with image `rabbitmq:3-management`.
  - `k8s/report.yaml`: a CronJob `nightly-report` with image `ghcr.io/shop/worker:1.0` and schedule `30 2 * * *`.
  - The `.github/workflows/ci.yml` workflow is ignored.
- [ ] **Goldens.** Expect the `k8s:k8s/rabbitmq.yaml#StatefulSet/rabbitmq` queue node, `observed`. No technology appears both in Compose and in Kubernetes, so the fixture stays a `complete` revision. Unit tests cover the ambiguous-resource case.
- [ ] **Browser smoke.** The API's Details shows "Kubernetes Deployment api"; the CronJob appears as a job labelled `30 2 * * *`. Prove it by mutation.
- [ ] **Docs.** `discovery.md` (analyzers table, the Deployments section, ids), `security.md` (never-stored lists), `architecture.md`, `alpha-testing.md`, `CONTEXT.md` (Deployment), the roadmap, the READMEs and a changeset.
- [ ] **Full check:** `npx --yes pnpm@10.34.9 check < /dev/null` and the browser smoke. **Commit:** `test: deployment fixture, goldens and docs`.
