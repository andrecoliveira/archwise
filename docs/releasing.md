# Releasing Archwise

Releases come only from the `Release` workflow on a `v*` tag. Nothing is built or published by hand. The workflow holds no long-lived secret: npm accepts the job's OIDC identity (trusted publishing), and the provenance attestation is signed by Sigstore with the same identity.

## What a release publishes

| Artifact | Where | Made by |
|---|---|---|
| `archwise-<version>.tgz` (the npm package) | npm, and the GitHub Release | `scripts/pack-release.mjs` |
| `SHA256SUMS` | GitHub Release | `scripts/pack-release.mjs` |
| `archwise-<version>.cdx.json` (CycloneDX SBOM: the package and its runtime dependencies) | GitHub Release | `npm sbom`. The Studio's bundled packages are listed, with their licences and notices, in `web/THIRD-PARTY-NOTICES.txt` inside the package. |
| Build-provenance attestation (Sigstore) | GitHub attestations for the repository | `actions/attest-build-provenance` |
| npm provenance statement | npm | `npm publish --provenance` |
| Release notes | GitHub Release, and the packages' `CHANGELOG.md` files through Changesets | Changesets and `gh release create --generate-notes` |

Before anything is published, the workflow:
- runs the whole CI matrix (Linux, macOS and Windows on Node 24 and 26), including the performance budgets and the **release smoke**: install, scan, serve, save, list sessions, the licence gate and uninstall;
- checks that the tag equals the package version;
- runs the release smoke again on the **exact tarball it then signs and publishes**.

A prerelease version (`1.0.0-rc.1`) is published to npm's `next` tag and marked as a prerelease on GitHub, never as `latest`.

Licences are checked in two places, against one policy (`scripts/licenses.mjs`):
- `pack-release.mjs` checks the Studio's bundled packages and writes their notices, with a source link for the copyleft ones (MPL-2.0, EPL-2.0);
- the release smoke checks every package npm installs.

## Procedure

1. **Versions.** Run `pnpm changeset version` on a branch. To reach 1.0.0 from 0.x, the release needs a `major` changeset. Every `@archwise/*` package moves to one version together (a fixed group), and that version is the published package's (`apps/cli/package.json`). Each package's `CHANGELOG.md` gets its entries. Open a PR and merge it once CI is green.
2. **Tag.** On the merge commit, `git tag -s v<version> && git push origin v<version>`.
3. **Approve.** The `publish` job waits in the protected `release` environment. Check that the verify jobs passed, then approve.
4. **Check.** Confirm the npm page, the GitHub Release and the commands below.

## Verifying a download

```sh
# The tarball matches the published checksum:
shasum -a 256 -c SHA256SUMS

# The tarball was built by this repository's release workflow, from the tagged commit:
gh attestation verify archwise-<version>.tgz --repo andrecoliveira/archwise

# What npm installed carries valid registry signatures and provenance:
npm audit signatures
```

## Rollback and advisories

- **A broken release.** Run `npm deprecate archwise@<version> "<reason>; use <fixed version>"`, then release a fixed patch at once. Do not unpublish: other users may already depend on the version.
- **A security issue.** Report it privately through GitHub's private vulnerability reporting (see `SECURITY.md`). The fix ships as a patch release, with a GitHub Security Advisory published when the fix is out.
- **A bad tag before publishing.** Reject the `release` environment approval, delete the tag, fix it and tag again.

## Owner actions (one-time, before 1.0.0)

These need the owner's accounts, and are not done until the owner reports them:

1. **npm.** Trusted publishing can only be configured for a package that already exists, so this is done in two steps:
   - **First,** reserve the name with a placeholder published by hand: version `0.0.1`, no code, with `repository.url` set to this repository.
   - **Then, on the day of the release,** run `npm trust github archwise --file release.yml --repository andrecoliveira/archwise --env release --allow-publish` (npm 11.15 or later), or use the package's **Settings → Trusted Publisher** page. A new trusted-publisher configuration expires unless it publishes successfully within **2 days**, so do this only when you are about to tag.
2. **GitHub.** *Done on 2026-12-02:*
   - The `release` environment exists, with the owner as required reviewer, and accepts `v*` tags only.
   - Private vulnerability reporting is on.

   The workflow requests `contents: write` itself, so creating the GitHub Release needs no other setting.
3. **The first release.** Tag `v1.0.0` after the final gate in the [roadmap](implementation-roadmap.md) is met, approve the run, and verify the download as above.
