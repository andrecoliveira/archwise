---
'@archwise/cli': patch
---

Archwise now has an installable package, `archwise`. It bundles the CLI and ships the Studio inside it, so it works after `npm install -g archwise` with nothing else to build. A signed release workflow publishes it, with checksums, an SBOM and build provenance. Every pull request installs, uses and uninstalls the packed release on Linux, macOS and Windows.
