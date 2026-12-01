# Packaging, launch and 1.0 (Phase 11)

**Status:** accepted for implementation (2026-12-01)
**Roadmap:** Phase 11, the `1.0.0` marker.

## 1. Intent

Publish a verifiable release that installs and works on a clean machine. Everything that can be automated is: the package, its checks, the signed artifacts and the documents. The steps that need the owner's accounts and judgement are spelled out as owner actions, and never claimed as done: the npm account and trusted publisher, the first publish, the `v1.0.0` tag, and the announcement.

## 2. PRs

### PR 11a: package and release pipeline

- **One package, `archwise` on npm.**
  - The CLI is bundled with esbuild from the 14 private workspace packages into one ESM file (`dist/bin.js`).
  - The built Studio sits beside it (`web/`), with the font's OFL licence.
  - The package also carries the Apache-2.0 licence and a user README.
  - Third-party runtime packages stay real dependencies at exact versions: `typescript`, `yaml`, `zod` and `@anthropic-ai/sdk`.
  - `scripts/pack-release.mjs` writes the tarball and `SHA256SUMS`.
- **Release smoke** (`scripts/release-smoke.mjs`), in CI on Linux, macOS and Windows:
  1. install the tarball into an empty prefix, with lifecycle scripts disabled;
  2. check `--version` and `--help`;
  3. scan a project with `--graph`;
  4. start the Studio with `--serve`, which must serve its page from the package;
  5. save a Sandbox, then list it with `--sessions`;
  6. run **the licence gate** over every installed package (an allow-list; closes threat-model F-10);
  7. uninstall, leaving the data directory for the user.
- **The release workflow** (`release.yml`), on a `v*` tag:
  1. the full CI matrix and the release smoke;
  2. a check that the tag matches the package version;
  3. a CycloneDX SBOM (`npm sbom`) of the installed package;
  4. a Sigstore build-provenance attestation for the tarball (`actions/attest-build-provenance`);
  5. `npm publish --provenance` through npm trusted publishing (OIDC, no stored token);
  6. a GitHub Release carrying the tarball, `SHA256SUMS` and the SBOM.

  The publish job runs in a protected `release` environment. This closes F-9 once the first release runs.
- **`docs/releasing.md`.** The release procedure, how to verify a download (checksum, `gh attestation verify`, `npm audit signatures`), rollback and advisories, and the owner actions.

### PR 11b: documents for users and contributors

- A user guide, a troubleshooting guide and an analyzer authoring guide.
- A contributor quick start.
- A governance document: triage, release cadence, support windows, maintainer rotation and channels.
- A clearly labelled post-1.0 roadmap.
- The supported-runtime matrix.
- Migration notes for 1.0.
- The roadmap's final-gate table, with evidence and owner actions.

## 3. Final-gate mapping

| Final gate | Evidence or owner action |
|---|---|
| Finalization criteria have fresh verification evidence | The roadmap's criteria table (11b), and CI on the release commit |
| Artifacts resolve to the tagged source and pass checksum and signature validation | `release.yml`: the provenance attestation and npm provenance. `docs/releasing.md` gives the verification commands. **Owner action:** the first release run. |
| The offline workflow and the provider-consent workflow are independently demonstrated | The browser smoke (an interview with the network denied), the AI route tests, the evaluation suite. **Owner action:** a live demonstration with a real provider. |
| `main`, the tag, the packages, the docs and the changelog agree | The tag and version check in `release.yml`; Changesets |
| A rollback or advisory process exists before the announcement | `docs/releasing.md` (rollback with `npm deprecate` and a new patch; GitHub Security Advisories) |

## 4. Calls made by Claude (owner may overturn)

- **The package is named `archwise`.** It is unscoped, and the name was free on npm on 2026-12-01.
- **esbuild bundles the internal packages.** pnpm workspaces cannot ship `bundledDependencies` reliably, and publishing 14 internal packages would freeze APIs nobody needs. esbuild (MIT) was already in the tree through Vite, so it adds no new transitive packages.
- **The licence policy** (`scripts/licenses.mjs`): MIT, Apache-2.0, ISC, BSD-2-Clause, BSD-3-Clause, 0BSD, BlueOak-1.0.0, CC0-1.0, CC-BY-4.0, OFL-1.1, Unlicense, and the file-level copyleft MPL-2.0 and EPL-2.0.
  - It is applied to the Studio's bundled packages and to every installed package. Anything else fails the build until reviewed.
  - **elkjs** (the Studio's layout engine) is `EPL-2.0 OR GPL-3.0-or-later`. Archwise takes it under EPL-2.0: unmodified, with its notice and a link to its source in `web/THIRD-PARTY-NOTICES.txt`. This is recorded here for the owner, who may prefer another layout engine.
- **The GitHub Release is created with the runner's `gh`.** No third-party release action.
