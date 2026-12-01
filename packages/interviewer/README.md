# @archwise/interviewer

The offline system-design interviewer (Phase 9a). It has no dependencies and is pure TypeScript: no network, model, clock or app code. The boundary rule `interviewer-inward-only` enforces this.

- `packs.ts`:
  - the rubric dimensions and difficulties;
  - the question packs, each with three hints (question, then concept, then concrete suggestion);
  - optional triggers that read **interview facts** (counts, kinds, names and scenario results, never source) and return what they cite.
- `session.ts`:
  - `newInterview`, `nextQuestion` (interviewer, coach, reviewer), `ask`, `revealHint`, `answer` and `rate`;
  - `evidenceScores` and `review`;
  - `parseInterview` for saved sessions (`archwise-interview` v1).

Everything is deterministic: the same state and facts always give the same question and review. Run `pnpm --filter @archwise/interviewer test`.
