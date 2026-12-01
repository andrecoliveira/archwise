# Governance

Archwise is an Apache-2.0 open-source project. This document says how it is run after 1.0.

## Roles

- **Maintainers** review and merge pull requests, cut releases, triage issues and handle security reports. The current maintainer is the repository owner.
- **Contributors** are anyone who opens an issue or a pull request. Contributions follow [CONTRIBUTING](CONTRIBUTING.md), including the DCO sign-off, and the [Code of Conduct](CODE_OF_CONDUCT.md).
- **Becoming a maintainer.** After a sustained record of reviewed contributions, a maintainer may invite a contributor. Maintainers who step back keep their credit and lose merge rights.
- **Rotation.** With more than one maintainer, a weekly "first responder" rota triages new issues and pull requests. Any maintainer can cut a release.

## Triage

- **Timing.** New issues get a first response within **5 working days**: labelled, then asked for detail, accepted or closed with a reason.
- **Labels.**
  - Kind: `bug`, `enhancement`, `documentation`, `question`, `accessibility`.
  - Contribution: `good first issue`, `help wanted`.
  - Area labels (`analyzer`, `studio`, `simulator` and so on) are added as issues need them.
  - Security issues never go in public issues; they go through private reporting.
- **Bugs.** A bug report needs a version, a platform and a reproduction without private source.
- **Scope.** Archwise stays local-first: no telemetry, no required cloud, and no execution of analyzed code. Requests against these invariants are closed with that reason.

## Releases

- **Cadence.** A **minor release about every six weeks**, when there is user-visible change. **Patch releases** go out as needed, and security fixes as soon as they are ready.
- **Procedure.** Releases come only from the signed release workflow ([releasing](docs/releasing.md)), on a `v*` tag. The owner approves the `release` environment; once there are several maintainers, a maintainer other than the one who tagged may approve.
- **Versions.** Semantic versioning. Breaking changes to the [frozen contracts](docs/compatibility.md) need a major version, under the deprecation policy there.

## Support windows

- **Supported.** The newest minor release gets bug and security fixes. The previous minor gets **security fixes only** for **three months** after the next minor ships.
- **Node.js.** Archwise supports the Node.js versions in `engines` (24 and 26 at 1.0). A Node.js release leaves the range in a minor release after it reaches end of life upstream.

## Security

Report vulnerabilities privately ([SECURITY](SECURITY.md)). A maintainer acknowledges within 5 working days. The fix ships as a patch release with a GitHub Security Advisory.

## Decisions

- **Small changes** are decided in pull request review.
- **Larger ones** get a design spec (`docs/superpowers/specs/`) or an ADR (`docs/decisions/`) in a pull request, open for comment for at least a week. These cover new trust boundaries, file formats, public contracts and dependencies with a runtime footprint.

## Channels

- **GitHub Issues:** bugs and requests.
- **GitHub Discussions:** questions and ideas, once enabled by the owner.
- **Release notes:** on GitHub Releases.
- **No private channel decides** anything about the project.
