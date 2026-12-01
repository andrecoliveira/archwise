# Writing an analyzer

An analyzer turns the text of some project files into **facts**: what a file states, with evidence. Archwise's built-in analyzers live in `packages/analyzers`, and this guide is how to add one.

## The rules

- **Pure.** An analyzer receives file text and returns facts. It never touches the filesystem, the network, processes or the clock. The boundary rule for `packages/analyzers` forbids Node built-ins, so this is checked, not just asked.
- **Static.** Parse the text as data. Never evaluate, import, require or template it, and never resolve interpolation. Files are untrusted. Prefer linear scans to regular expressions with nested quantifiers (CodeQL checks for ReDoS).
- **Evidence for every fact.** Each fact carries `{ path, lines, ruleId }`: the repository-relative path, the line range or `null`, and the rule that produced it.
- **Say what you could not read.** Return a coverage gap (`unsupported`, `invalid-syntax`, `too-large` and so on) instead of guessing.
- **Keep only what a fact needs.** Never store values of environment variables, secrets, commands or source text. Mask anything shaped like a credential. [Security](security.md) lists what each built-in analyzer reads and never reads.

## The contract

From `@archwise/application`:

```ts
export interface Analyzer {
  readonly descriptor: AnalyzerDescriptor;
  analyze(input: AnalyzerInput): AnalyzerOutput;
}
```

- **`descriptor`:**
  - `id` (kebab-case, unique) and `version` (semver, recorded in evidence and the analysis cache);
  - `inputs`: the file names, where one `*` matches one or more characters, and the extensions it reads. Optionally, `source: true` for code, which is charged to the separate source budget; `exclude` names or directories; and `contentMarkers`: a matched file is an input only when each marker starts one of its lines, such as `apiVersion:` and `kind:`;
  - `budget`: `{ timeMs, maxFiles }`.
- **`input`:**
  - the repository id and label;
  - the matched `files`, as `{ path, text }` sorted by path;
  - the repository's `packages` (manifest facts);
  - a `deadline`, a `signal` and `now`. Check `shouldStop(input)` in long loops, and return `status: 'partial'` when it says stop.
- **`output`:** `{ status: 'complete' | 'partial', facts, gaps, counts? }`. Every fact must pass `isFact`, and every gap `isCoverageGap`.

The fact types are in `packages/application/src/analyzer.ts`:
- `package-role`, `outside-workspace`, `resource`;
- `compose-service`, `compose-property`, `datastore-technology`;
- `route`, `http-call`, `env-reference`, `topic`, `job`, `deployment`;
- `relation`.

If an analyzer needs a new kind of fact, that is a change to the domain contract: propose it in an issue first.

`packages/analyzers/src/prisma-schema.ts` is a small, complete example. It reads only the `provider` literal of each `datasource` block, attributes it to the enclosing package, and reports an `env(...)` provider as unsupported.

## Add one

1. Create `packages/analyzers/src/<name>.ts`, exporting a frozen `Analyzer`.
2. Register it in `BUILTIN_ANALYZERS` (`packages/analyzers/src/index.ts`), sorted by id.
3. **Tests** in `packages/analyzers/tests/<name>.test.ts`:
   - the descriptor;
   - each fact kind, with its evidence lines;
   - each gap reason;
   - what it must **never** read or keep (a fixture with a secret that must not appear in the output);
   - the deadline path.
4. **Fuzzing.** Add a seed to `packages/analyzers/tests/fuzz.test.ts`, inside a package the fixture knows, so that the unmutated seed produces facts. The fuzz test then checks well-formed output in under 2 s on mutated inputs. Run it deeper locally with `ARCHWISE_FUZZ_RUNS=2000`.
5. **Resolution.** If its facts become graph nodes or edges, follow how `resolveArchitecture` (`packages/application/src/architecture.ts`) maps existing fact types, and add a CLI golden test.
6. **Docs.**
   - [Discovery](discovery.md): what it reads.
   - [Security](security.md): what it never reads.
   - A changeset.

Bump an analyzer's `version` whenever its output for the same input can change. The analysis cache is keyed on it, so an old result is never reused.
