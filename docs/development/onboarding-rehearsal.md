# Contributor onboarding rehearsal

A release-candidate check (Phase 10c): someone who has never built Archwise follows the docs on a clean machine, and every point of friction becomes a docs or tooling fix. The rehearsal itself is an **owner action**; it is recorded in the roadmap when done.

## Setup

- A clean user account or virtual machine (macOS, Windows or Linux), with no Node, pnpm or Archwise data.
- Only the repository URL and the README. No other help.
- Time each step and write down every question you had to answer yourself.

## Steps

1. Install Node 26 and pnpm 10.34.9 as the README says.
2. Clone, then `pnpm install --frozen-lockfile --ignore-scripts`.
3. `pnpm check`: everything passes.
4. `pnpm build`, then `node apps/cli/dist/bin.js --serve --path <a real project>`. The Studio opens.
5. Follow [alpha testing](../alpha-testing.md) steps 1–14.
6. Make a one-line change in `packages/simulator` with a test, then follow [CONTRIBUTING](../../CONTRIBUTING.md): a branch, a signed-off commit and a pull request.
7. Optional: configure a local model ([AI coach](../ai-coach.md#configuring-optional-ai)) and ask the AI assistant one question.

## Record

| Step | Minutes | Friction (what was unclear, missing or wrong) | Fix (PR) |
|---|---|---|---|
| | | | |

The rehearsal passes when steps 1–6 succeed without outside help and every friction row has a fix or an accepted reason.
