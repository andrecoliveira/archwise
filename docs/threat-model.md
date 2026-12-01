# Threat-model review

Reviewed for the release candidate (Phase 10a, 2026-12-01). [Security and privacy](security.md) describes the controls. This review takes each trust boundary in turn: what can go wrong, what stops it, the test that proves it, and the risk that remains. Findings carry a severity, an owner and a status. **No critical or high finding is open.**

## Boundaries

| Boundary | Threats | Mitigations | Evidence |
|---|---|---|---|
| **Analyzed files** (manifests, YAML, Prisma, TypeScript source, Dockerfiles) | Parser crashes or hangs on hostile input, secret leakage, path traversal, symlink escape, code execution | Static parsing only, nothing evaluated. Budgets for size, count, depth and time. Per-analyzer deadlines. Roots canonicalized and symlinks never followed out of them. Redaction at the discovery boundary. | Fuzzing of every built-in analyzer on mutated real inputs inside known packages, so each one parses (a test proves the unmutated seed produces facts). See `packages/analyzers/tests/fuzz.test.ts`: 2,000 runs each locally, 150 in CI, with a 2 s bound. Discovery walker fixtures (symlinks, traversal, huge and binary files). The precision review. |
| **Workspace file** | Traversal to a filesystem root, hostile labels, oversized files | Strict schema, at most 64 repositories, a filesystem root refused, never written by Archwise | `packages/schemas/tests/fuzz.test.ts`, workspace-file tests |
| **Graph JSON and envelopes** | Malformed or hostile JSON crashing validation, secrets in labels | Strict zod schemas, then semantic validation. Labels holding secret or home-path shapes are refused. | `packages/schemas/tests/fuzz.test.ts` (random and mutated JSON never throws) |
| **Local API** (loopback) | Cross-site requests, DNS rebinding, CSRF, oversized or hostile bodies, crashes | Loopback only. A session capability cookie (HttpOnly, SameSite=Strict) from a one-time bootstrap URL. Host, Origin and `Sec-Fetch-Site` checks. Same-origin JSON for writes, with body limits. Strict CSP. | `apps/cli/tests/api-fuzz.test.ts`: random, route-aware writes on every mutable route never return 5xx, and over 75% reach a handler. Server and session tests. |
| **Sandbox import and export** | Hostile or corrupt files, accidental edits, secrets in exports | 256 KiB limit. Validation before anything is replaced. A replay check. A sha256 checksum on exports. Exports holding home paths or credentials are refused. Imported interview answers holding them are blanked. | `apps/web/src/sandbox-import.fuzz.test.ts` (mangled files import or are refused with a plain message). The operation-log fuzzing (`packages/domain/tests/fuzz.test.ts`). |
| **Local store** | Disclosure of stored metadata, corruption, concurrent opens | Application-data directory, mode `0700`. No file contents, environment values or commands. WAL mode with busy handling. | Storage tests; failure tests arrive in 10b |
| **AI prompts and provider output** | Leaking source, secrets or paths; prompt injection; model output changing the graph | AI is off by default. Nothing is sent before configuration, a fresh preview and consent per category. Context is redacted, neutralized and budgeted, never source. Model text is untrusted and there are no tools. Each proposal applies only on Accept. | `apps/server/tests/ai-routes.test.ts`, `ai-evaluation.test.ts` (leakage and injection), `AiPanel.test.ts`, and the fuzzing of `parseProposals` and `buildContext` |
| **Credentials** | Keys reaching the browser, logs, exports or child processes | Provider keys come from the process environment only. Notices name settings, never values. The Claude endpoint is pinned, with SDK logging off. The local adapter refuses redirects. The browser launcher gets an environment without provider keys. | `apps/cli/tests/ai-config.test.ts`, adapter tests |
| **Update and install path** | Tampered packages, dependency confusion | Lockfile committed. Actions pinned to SHAs. Dependency vulnerability review and `pnpm audit`, secret (gitleaks) and CodeQL scans. Licences are reviewed by hand per added dependency. Exact pins for new dependencies. There is no auto-update. | CI workflow. Releases are signed (Sigstore attestation, npm provenance) by `release.yml` ([releasing](releasing.md)); the release smoke runs a licence gate. |

## Findings

| ID | Finding | Severity | Owner | Status and rationale |
|---|---|---|---|---|
| F-1 | Analyzers run in the scanning process, without worker isolation or a memory limit (`security.md` had said workers) | Medium | Maintainer | **Accepted.** Analyzers are pure (a boundary rule forbids I/O), inputs are capped at 1 MiB per file with per-analyzer deadlines, and fuzzing finds no case over 2 s. Worker isolation is a post-1.0 candidate; `security.md` now says what is implemented. |
| F-2 | The one-time bootstrap URL is an argument to the browser launcher, so other local users can see it in the process list for an instant | Low | Maintainer | **Accepted.** The token works once, the first use wins and the URL is printed for the user anyway. `--no-open` avoids the launcher. |
| F-3 | The browser launcher inherited provider credentials from the environment | Low | Maintainer | **Fixed** in 10a: `withoutAiCredentials`, with a test. |
| F-4 | `POST …/rebase` and `PATCH /sessions/{id}` returned 500 on a JSON `null`, number or list body | Medium | Maintainer | **Fixed** in 10a (found by API fuzzing, seed 75), with a regression test. |
| F-5 | The store is not encrypted at rest | Low | Maintainer | **Accepted.** It holds metadata only (no file contents, environment values or commands) in a `0700` directory. Disk encryption is the operating system's job. |
| F-6 | The Claude SDK adds any headers set in `ANTHROPIC_CUSTOM_HEADERS` | Low | Maintainer | **Accepted.** It is documented in the adapter README; setting it is a deliberate act in the user's own environment. |
| F-7 | The Sandbox export checksum detects accidental edits, not forgery | Low | Maintainer | **Accepted.** It is documented as such. An imported file is validated in full, whatever its checksum says. |
| F-8 | Redaction is pattern-based | Low | Maintainer | **Accepted.** It is defense in depth, and the docs say it is not proof. Nothing is sent remotely without a preview of the exact text. |
| F-10 | No automated licence gate: `dependency-review-action` checks vulnerabilities only | Low | Maintainer | **Fixed** in Phase 11a. The release smoke (in CI on every PR) fails unless every installed package's licence is on the allow-list. |
| F-9 | Releases are not yet signed and carry no provenance | Medium | Maintainer | **Mitigated in Phase 11a.** `release.yml` signs a Sigstore build-provenance attestation and publishes with npm provenance over OIDC, with no stored token. Closed when the owner's first release runs ([releasing](releasing.md)). |

## Method

- **Fuzzing.** It uses a seeded, dependency-free harness (`@archwise/fuzz`). `ARCHWISE_FUZZ_RUNS` scales the runs, and `ARCHWISE_FUZZ_SEED` replays one case. A failure names its seed. CI runs 150 cases per target. Before this review every target ran at 1,000 to 2,000 cases locally, and found F-4.
- **Review.** It covered the code of each boundary, the independent security reviews of the Phase 9 PRs (#38, #39), and CodeQL and Dependabot.
