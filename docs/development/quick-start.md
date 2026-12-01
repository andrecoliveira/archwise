# Contributor quick start

From a clean machine to a merged pull request.

1. **Tools.** Node.js 26 (or 24), plus pnpm 10.34.9: `npm i -g pnpm@10.34.9`. Corepack also works, but Node 26 no longer bundles it; install it first with `npm i -g corepack`.
2. **Get the code.** Clone it, then `pnpm install --frozen-lockfile --ignore-scripts`.
3. **Check everything.** `pnpm check` runs format, build, lint, typecheck, the boundary rules, the unit tests and the integration tests. It must pass before you change anything.
4. **Run it.** `pnpm build`, then `node apps/cli/dist/bin.js --serve --path <a project>`.
5. **Read before changing.** [AGENTS.md](../../AGENTS.md) holds the invariants. Also read the [architecture](../architecture.md), the package boundaries ([architecture boundaries](architecture-boundaries.md)) and [testing](testing.md).
6. **Change something.**
   - Work on a branch, never on `main`.
   - Write the test first.
   - Keep the change small.
   - Update the docs it touches, and add a changeset (`pnpm changeset`) for anything a user would notice.
7. **Commit.** Sign off each commit (`git commit -s`, under the DCO in [CONTRIBUTING](../../CONTRIBUTING.md)), then open a pull request. CI runs the whole matrix on Linux, macOS and Windows, the performance budgets and the release smoke.
8. **Optional checks.**
   - The browser smoke ([testing](testing.md)).
   - `pnpm bench:budgets`.
   - Deeper fuzzing with `ARCHWISE_FUZZ_RUNS=2000`.

Good first issues are labelled `good first issue`. Analyzers are a good place to start ([writing an analyzer](../analyzer-authoring.md)).
