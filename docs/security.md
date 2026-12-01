# Security and privacy

The release-candidate [threat-model review](threat-model.md) lists each trust boundary with its evidence, and every finding with its owner and status.

## Threat model

Archwise analyzes untrusted repositories that may contain malicious files, oversized inputs, symlink traps, parser exploits, prompt injection, and secrets. It also exposes a local web service and may connect to model providers. These are trust boundaries, even on a single-user machine.

## Default controls

- Static inspection only; do not execute build scripts, project binaries, package hooks, containers, templates, or application imports.
- Open files with size, type, count, depth, and time budgets. Analyzers run in-process with per-analyzer deadlines and cancellation; worker isolation with memory limits is not implemented (an accepted risk, [threat model](threat-model.md) F-1).
- Canonicalize roots and reject path traversal. Do not follow symlinks outside registered roots.
- Bind the API to loopback. Require a high-entropy session capability, validate `Origin`/`Host`, use restrictive CORS, and set a strict Content Security Policy.
- The live scan stream (`/api/v1/events`) has the same protections. It sends only progress counts, repository labels, graph numbers and stages, and the scan's outcome. A failed scan's message in the browser is generic ("The scan failed; see the terminal for details."), because the detailed text can name paths. It never sends paths or contents. A client that stops reading is disconnected once 1 MiB is buffered for it. A server keeps at most eight streams open (`429` beyond) and ends them when it closes.
- **The Studio loads nothing remote.**
  - Its font (JetBrains Mono, SIL OFL 1.1) and its icon ship with the app.
  - The Content Security Policy keeps `default-src 'none'`. Scripts, fonts and connections are allowed only from `'self'`, and images from `'self'` and `data:`.
  - Styles are allowed from `'self'` and also `'unsafe-inline'`, because Svelte Flow and Svelte `style:` directives set inline styles. No inline scripts are allowed.
  - The browser smoke test fails if the Studio requests anything outside its own local server.
- Give the browser opaque workspace IDs, never arbitrary filesystem APIs.
- Escape all repository-derived labels and render untrusted Markdown without raw HTML.
- Redact common credential patterns and sensitive filenames before persistence, logs, exports, or provider context.
- Disable telemetry by default. If introduced, make it opt-in, documented, inspectable, and free of file paths or graph content.

## Local store

The local SQLite store ([ADR 0006](decisions/0006-local-store-node-sqlite.md)) lives in the user's application-data directory, which is created with mode `0700` on POSIX. It holds:

- absolute workspace root paths (several, for a multi-repository workspace);
- discovered package names and manifest-relative paths;
- the closed list of Compose configuration values, masked (see below);
- what source files state, with file and line: routes, environment variable **names**, outbound call targets, queue topic names and job schedules, masked (see below);
- deployments: Dockerfile base images and exposed ports, and Kubernetes workload names, images, replicas, ports and CronJob schedules, with images masked;
- attestations: view ids, a verdict and the user's optional note (at most 500 characters, refused when it matches a secret pattern);
- the analyzer cache: each analysis's last complete output, which holds the same facts as above (paths, names, masked values) and one sha256 digest of its inputs, never file text;
- Sandbox documents.

It never contains source file contents, environment variable values or commands. It is not synchronized or exported, and the API never returns root paths. Session routes require the local session capability. Mutations also require a same-origin `Origin` header, a JSON content type and a body under 300,000 bytes. The watch-mode controls (`/api/v1/watch`, `/api/v1/rescan`) take the same checks with a 1 KiB limit. Attestation changes (`PUT`/`DELETE /api/v1/attestations/{node|edge}/{id}`) need the same origin, and `PUT` a JSON body of at most 4 KiB. They can pause watching or start a scan of the roots given on the command line; they never accept a path. File watching only triggers rescans: the watcher reads no file. Branch detection reads `.git/HEAD` (under 1 KiB, never through a symlink) and never runs `git`. Users can delete the directory to remove all stored data.

## Safe scanning

The inventory lists files with `lstat`. It never follows symlinks, so a link cannot lead it outside a root or into a cycle. It never opens sockets, FIFOs or devices. It reads `package.json` manifests, `.gitignore` files and the files the built-in analyzers declare (Compose files, `pnpm-workspace.yaml`, Prisma schemas, Dockerfiles, TypeScript and JavaScript source, YAML files for Kubernetes manifests, and Nx and Lerna configuration names, which are only reported as unsupported). All of these have a per-file budget of 1 MiB. TypeScript and JavaScript source and Kubernetes YAML share a separate source budget (5,000 files and 32 MiB); YAML counts only when it has top-level `apiVersion:` and `kind:` lines, and other YAML is read to check that, then dropped and everything else, Prisma schemas included, shares the total byte budget, so source can never crowd out manifests. Test files, type declarations and minified files (`*.test.*`, `*.spec.*`, `*.e2e-spec.*`, `*.d.ts`, `*.d.mts`, `*.d.cts`, `*.min.js`, and anything under `__tests__/`, `__mocks__/`, `e2e/`, `test/` or `tests/`) are skipped without being opened. Whatever an analyzer declares, discovery never reads `.env` or `.env.*` files, `*.pem`, `*.key`, `id_rsa*`, `.npmrc`, `.netrc`, or anything under `.ssh/`, `.aws/` or `.gnupg/`.

Analyzers are pure functions over text. A boundary rule forbids Node built-ins in `@archwise/analyzers`, so they cannot open files, the network or processes. YAML is parsed as data (core schema, unique keys, at most 100 aliases), and Compose interpolation is never resolved. The Docker Compose analyzer reads only `image`, `build`, `ports` and `depends_on`: `environment`, `env_file`, `secrets`, `configs`, `labels`, `command` and `entrypoint` are never looked at. The Prisma analyzer reads only the `provider` literal of a `datasource`, never its connection `url`. The `ts-source` analyzer parses source as syntax with `ts.createSourceFile` only: no type checker, no module resolution, no configuration loading, nothing evaluated or executed. It keeps routes, import targets, environment variable **names** (never values: `.env*` files stay on the deny list and no value is ever evaluated), outbound call targets, and the literal names of queue topics and job schedules. Topic names and schedules pass through the same secret masking as labels and are cut to the revision's 256-character label limit. The Dockerfile analyzer keeps only `FROM` and `EXPOSE`: `ENV`, `ARG` values, `RUN`, `COPY`, `CMD`, `ENTRYPOINT` and labels are never stored, and `ARG` substitution is never evaluated. The Kubernetes analyzer keeps only workload names, container images, replicas, ports, CronJob schedules and Service ports: `env`, `envFrom`, `command`, `args`, `volumes`, annotations and every `Secret` document are never read into facts, and Helm templates are never rendered. Resolving a call into a `calls` edge compares only those stored literals (host, env name, path) with Compose service names, package names and routes; nothing is fetched or evaluated. A call target is the literal text of the URL. The resolver drops its query string and fragment, masks credentials, bearer tokens and payment keys, and replaces a token-like path segment with `[redacted]`. So `https://user:token@host/x?api_key=…` is stored as `https://[redacted]@host/x?…`.

The graph stores only this closed list of configuration values, masked, and the source facts above. It never stores environment variable values, commands or source content. The values are a Compose service's image, build context, published ports (host and container numbers only) and `depends_on` names, kept as view-graph properties with their line evidence ([ADR 0008](decisions/0008-excerpts-and-stored-config-values.md)). Each value is masked twice, once in the analyzer and once in the resolver. Image and build values lose payment API keys, bearer tokens, credentials in URLs and the patterns of [Secret handling](#secret-handling), and keep their name and tag. Ports and `depends_on` also lose the value of any key named like a password, secret, token, key, auth, credential, private key or DSN, and the argument of a flag named like one. These values appear in the view graph, in sessions and in `--graph`. They do not appear in the `archwise.graph` revision format or in `--json`. See [Discovery](discovery.md#architecture-analyzers). Ignore patterns are matched without regular expressions, so a hostile `.gitignore` cannot stall a scan. See [Discovery](discovery.md#safe-inventory).

## Evidence excerpts

The Studio's "Show lines" reads the lines an evidence item cites, through `GET /api/v1/evidence/excerpt/<id>` ([ADR 0008](decisions/0008-excerpts-and-stored-config-values.md)). The server returns lines only when every check passes, in this order:

1. **Known id.** The id is one the server computed for an evidence item of its latest scan: a sha256 of root, path, rule and line range, held in memory. The browser never sends a path.
2. **Clean path.** It is relative, with no empty, `.` or `..` segments, no drive letter and no backslash.
3. **Not denied.** It is not on the discovery deny list (see [Safe scanning](#safe-scanning)).
4. **Short range.** The cited range is at most 40 lines. A whole-file item shows its first 40 lines.
5. **No links.** No path segment from the root to the file is a symbolic link (checked with `lstat`), and the file is a regular file.
6. **Small enough.** The file is no larger than the inventory's per-file budget (1 MiB).
7. **Text.** The file decodes as UTF-8, strictly. This is checked before the hash, so a file that was never valid UTF-8 reads as "not UTF-8", not as "changed".
8. **Unchanged.** The file's sha256 still equals the one the scan recorded. Otherwise the response says "changed" and returns no lines.
9. **Masked and bounded.** Every returned line is masked like a Compose value (keys and flags named like secrets, URL credentials, bearer tokens, payment keys and the patterns of [Secret handling](#secret-handling)). The continuation lines of a YAML block scalar that a secret-named key opens are masked too, even when the block starts above the cited range. Lines split on `\n`, `\r\n` or `\r`, and each shown line is cut at 400 characters after masking, so a minified file cannot return one huge line. The response lists the cut lines (`truncatedLines`), and the Studio says which ones were cut and how to open them in an editor.

An evidence item whose repository cannot be determined in a multi-root workspace gets no id. In a resumed historical session, the Studio reuses an id only for the same component citing the same item in the latest scan. So the Studio never shows lines from the wrong repository. Responses use `Cache-Control: no-store`. Excerpts are never logged, stored in sessions or exported. The route requires the local session cookie and refuses query strings, like every API route.

A workspace file may point at any directory the user chooses, including outside its own folder. Safety does not depend on where roots point: the scan never reads outside its roots and never writes in them, and a workspace-file entry that resolves to a filesystem root is rejected. Archwise never creates or changes a workspace file.

## Redaction at the discovery boundary

Text read from analyzed manifests (package and dependency names) is untrusted. Before it reaches the graph, the store, the API or any output, the CLI inventory:

- replaces known secret shapes with `[redacted]`, removing the whole token (a private-key block up to its end marker, a JWT including its signature);
- replaces home directories with `~`: the running user's real home directory, plus the generic `/Users/<name>` and `X:\Users\<name>` shapes;
- repeats until nothing changes, so removing one piece cannot reassemble another.

The `archwise.graph` validator rejects labels that still contain a secret shape or a generic home-directory shape. Linux `/home/<name>` is redacted only for the running user, because route labels such as `/home/feed` share its shape. `--json` and `--graph` output use repository-relative paths and never print the absolute workspace root. Directory names are not redacted: a directory named like a secret appears in evidence paths, and the graph validator then rejects that revision, so sessions are not saved for that run.

Tests cover the domain primitives and validation, the inventory adapter, and the built CLI output.

Pattern matching is defense in depth. It does not prove that text is free of sensitive data.

## Secret handling

Archwise inventories the existence of sensitive configuration only when useful; it does not read `.env` values, private keys, credential directories, or known secret files by default. Provider credentials come from the process environment only (Phase 9): `ANTHROPIC_API_KEY`, or `ARCHWISE_AI_API_KEY` for an OpenAI-compatible endpoint. The Claude adapter pins its endpoint (ignoring `ANTHROPIC_BASE_URL`) and turns the SDK's logging off. The OpenAI-compatible adapter refuses redirects, credentials in the URL, and keys over plain HTTP to another machine. The OS credential store is deferred. The browser never receives a credential, and terminal notices name settings, never values. Diagnostic bundles require preview and explicit export, with a second redaction pass.

## Remote providers

Remote transmission is deny-by-default. Enabling a provider does not enable source sharing. Each provider adapter documents endpoint, retention assumptions, supported data controls, and exact data categories sent. Enterprise proxies and local endpoints are configuration choices, not separate core behavior.

Implemented (Phase 9b): `/api/v1/ai/*` on the loopback server, behind the session capability, a same `Origin`, JSON and a 64 KiB body limit.
- **Nothing is sent before all four checks pass.** `ask` refuses unless:
  - a provider is configured;
  - AI is not disabled (`disable` in the Studio, or `--no-ai` on the command line);
  - the request names a preview made in the last 10 minutes;
  - this process holds the user's consent for that provider and every data category in the preview.

  Consent lives in memory and is never persisted.
- **Context.** The context is plain lines in five categories:
  - discovered names and kinds;
  - the Sandbox and its notes;
  - scenario results;
  - the interview;
  - workspace-relative evidence paths.

  Each field is redacted before any length cut. Each line passes `redactSensitiveText`, and a line that still looks like a credential or a home path is dropped. Each line is then made plain data: line breaks are collapsed, and `<` and `>` are replaced. Context text therefore cannot forge a heading or close the untrusted block.

  The context is capped at 24,000 characters. The user sees exactly this context before consenting. The fixed system prompt and the wrapper are documented in `prompt.ts`, and the user's message is the one they typed. Source and code excerpts are never sent.
- **Model text is untrusted.**
  - The context is wrapped as untrusted data, and the system prompt forbids following instructions inside it.
  - No tools are offered.
  - The answer is shown as text labelled "Model output — not verified".
  - Proposals must parse as Sandbox operations and apply to the current Sandbox; each one waits for **Accept**.
- **Failures and limits.**
  - A provider failure ends the stream with a fixed message per kind, never the provider's own text, and nothing is changed.
  - Answers are capped at 65,536 characters.
  - A request times out after 60 s. The server enforces this even against an adapter that ignores its abort signal.
  - Non-text chunks are refused.
  - Turning AI off cancels any answer still streaming.

## Supply chain

- Commit lockfiles and use reproducible builds.
- Pin GitHub Actions to immutable commit SHAs.
- Run dependency (vulnerability review on pull requests and `pnpm audit`), secret, and static-analysis (CodeQL) scans in CI. Licences are reviewed by hand when a dependency is added; there is no automated licence gate yet ([threat model](threat-model.md) F-10). Secret scanning uses gitleaks' default rules (`.gitleaks.toml`). Its one path exception is the generated precision-review fixtures in `packages/test-fixtures/src/oss/`, public upstream examples whose sample credentials are not secrets.
- Generate SBOMs and signed checksums for releases; adopt artifact provenance as the release pipeline matures.
- Require review for changes to parsers, provider boundaries, persistence migrations, export formats, and local-server security.

## Accepted dependency risks

Each accepted advisory has a rationale, an owner and an exit condition. CI fails on moderate or higher audit findings, and dependency review blocks pull requests that introduce them.

| Advisory | Package and path | Severity | Rationale | Exit condition | Owner |
|---|---|---|---|---|---|
| [GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4) | `deepmerge` 4.3.1, via `@sveltejs/vite-plugin-svelte` (web devDependency) | Low | Build-time only. The plugin merges its own configuration, never untrusted input, and the code is not shipped in the analyzed-repository path. No patched version exists (accepted 2026-11-15). | Upgrade when a patched `deepmerge` or a plugin release without it is available | Maintainer |

## Vulnerability response

[`SECURITY.md`](../SECURITY.md) defines the private reporting channel (GitHub Private Vulnerability Reporting), supported versions, disclosure expectations and response targets. Security reports must not be filed as public issues when they contain exploit details or secrets.

## Out-of-scope guarantees

Archwise cannot prove a repository is safe, guarantee detection of all secrets, or replace sandboxing for intentionally executing untrusted projects. The UI and documentation must avoid implying otherwise.
