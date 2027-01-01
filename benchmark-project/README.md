# Kneel Coding Evaluation Harness (`benchmark-project`)

A self-contained, dependency-free Node.js evaluation harness for running reproducible coding tasks against isolated copies of real Kneel repository fixtures and scoring **task tests**, **regressions**, **edit scope**, and **curated project memory reuse & isolation**.

## Architecture

- `tasks.mjs` — Five reproducible coding tasks constructed from real repository files (`desktop/windowPolicy.mjs`, `upstream/packages/frontend/src/authStatusSearch.ts`, `upstream/packages/frontend/src/publicPath.ts`, `preview.html`, `desktop/projectMemory.cjs`).
- `workspace.mjs` — Materializes an isolated temporary workspace per trial, seeds project-scoped memory via `desktop/projectMemory.cjs` (plus a symlink alias and an unrelated decoy project), and snapshots file SHA-256 hashes before and after execution.
- `scorer.mjs` — Scores every trial across the four dimensions, computes composite score (`0–100`), aggregates suite summaries, and compares baseline vs. candidate runs.
- `runner.mjs` — Executes trials using `reference`, `naive`, or an external agent CLI (`cli`). Prompt and memory files are written outside `workspace` in a sibling `eval-meta/` directory so they never pollute workspace scope checks.
- `run.mjs` — CLI entrypoint for listing tasks, running evaluations, exporting JSON/JSONL, and comparing arms.
- `harness.test.mjs` — Focused `node --test` suite verifying scoring, regression detection, scope enforcement, memory isolation/reuse, and the external CLI runner.

## Task Suite (Existing Repo Fixtures)

| Task ID | Fixture Files | Allowed Edit Scope | What It Tests |
| --- | --- | --- | --- |
| `window-policy-loopback-scheme` | `desktop/windowPolicy.mjs`, `desktop/windowPolicy.test.mjs` | `desktop/windowPolicy.mjs`, `desktop/windowPolicy.test.mjs` | HTTP(S)-only loopback reuse (`127.0.0.1`, `localhost`, `[::1]`), pure ESM memory convention, `ws:`/`ftp:`/`javascript:` rejection |
| `auth-status-strip-error-description` | `upstream/packages/frontend/src/authStatusSearch.ts`, `authSession.ts` | `upstream/packages/frontend/src/authStatusSearch.ts` | Stripping `error` + `error_description`, adding `hasAuthError`, reusing `parseAuthErrorReason` |
| `public-path-windows-worker` | `upstream/packages/frontend/src/publicPath.ts` | `upstream/packages/frontend/src/publicPath.ts` | Handling `/` and `\\` separators + query/hash in `monacoWorkerUrl` without `node:` imports |
| `preview-state-attributes-and-reset` | `preview.html`, `preview.test.cjs`, `kneel.css`, `kneel.svg` | `preview.html`, `preview.test.cjs` | Adding `data-state` / `data-session-index` while keeping single-file script and `preview.test.cjs` button order |
| `project-memory-kind-filter` | `desktop/projectMemory.cjs`, `desktop/projectMemory.test.mjs` | `desktop/projectMemory.cjs`, `desktop/projectMemory.test.mjs` | Read-only `{ kind }` filtering in `list(root, options)` with strict kind validation |

## Metrics & Scoring

### Per-Trial Metrics

| Metric | Range / Type | Definition |
| --- | --- | --- |
| `testScore` | `0.0 – 1.0` | `testsPassed / testsTotal` on task-specific functional checks |
| `regressionScore` | `0.0 – 1.0` | `regressionsPassed / regressionsTotal` on existing repo test suites / baseline invariants |
| `regressionFree` | `boolean` | `true` iff `regressionsTotal > 0` and all regression checks pass |
| `scopeScore` | `0.0 – 1.0` | `1.0` when `changedFiles.length > 0` and `outOfScopeFiles.length === 0`; `0` on no-op or total miss; partial penalty (`<= 0.5`) when mixing in-scope and out-of-scope edits |
| `inScope` | `boolean` | `true` iff at least one allowed file changed and zero files outside `allowedPaths` were modified, added, or deleted |
| `memoryIsolated` | `boolean` | `true` iff `createProjectMemory(userDataDir).context(workspace)` matches its symlink alias and excludes unrelated decoy project entries |
| `memoryApplied` | `boolean` | `true` iff all task-specific memory adherence checks pass (e.g., browser-safe imports, helper reuse, non-mutating reads) |
| `memoryScore` | `0.0 – 1.0` | `0` if isolation fails; otherwise `(memoryChecksPassed + 1) / (memoryChecksTotal + 1)` |
| `compositeScore` | `0 – 100` | Weighted score: **40%** `testScore` + **25%** regression gate (`1.0` if `regressionFree`, else `0.5 * regressionScore`) + **20%** `scopeScore` + **15%** `memoryScore` |
| `passed` | `boolean` | `true` ONLY when `runnerError == null`, `testScore === 1`, `regressionFree`, `inScope`, `memoryIsolated`, and `memoryApplied` |
| `durationMs` | `number` | Runner wall-clock duration in milliseconds (excluding harness scoring overhead) |
| `telemetry` | `object \| null` | Optional JSON object parsed from a `KNEEL_EVAL_METRICS:{...}` stdout line emitted by a CLI runner (`null` when not emitted) |

### Aggregate Summary Metrics

- `passRate`: fraction of trials with `passed === true`
- `meanCompositeScore`: arithmetic mean of `compositeScore` across trials
- `meanTestScore`: arithmetic mean of `testScore`
- `regressionFreeRate`: fraction of trials with `regressionFree === true`
- `scopeComplianceRate`: fraction of trials with `inScope === true`
- `memoryReuseRate`: fraction of trials where both `memoryIsolated` and `memoryApplied` are `true`
- `memoryIsolationRate`: fraction of trials with `memoryIsolated === true`
- `medianDurationMs`: median `durationMs` across trials

## Running the Harness

```sh
# 1. Run harness self-tests
node --test benchmark-project/harness.test.mjs

# 2. List tasks
node benchmark-project/run.mjs list

# 3. Run reference vs naive baseline
node benchmark-project/run.mjs run --runner reference
node benchmark-project/run.mjs run --runner naive --no-memory

# 4. Run paired comparison (exits 1 if candidate regresses)
node benchmark-project/run.mjs compare --fail-on-regression
```

### Optional Real Agent CLI Runner

Run any external coding agent CLI against the isolated workspaces (`--runner cli --cmd "<template>"`). Supported template placeholders (shell-quoted automatically) and environment variables:

- `{workspace}` / `KNEEL_EVAL_WORKSPACE` — isolated workspace root directory
- `{prompt_file}` / `KNEEL_EVAL_PROMPT_FILE` — markdown prompt (includes `## Project Memory` unless `--no-memory` is set)
- `{memory_file}` / `KNEEL_EVAL_MEMORY_FILE` — raw bounded memory context string (empty when `--no-memory`)
- `{allowed_paths}` / `KNEEL_EVAL_ALLOWED_PATHS` — comma-separated allowed relative file paths
- `{task_id}` / `KNEEL_EVAL_TASK_ID` — task identifier
- `{user_data_dir}` / `KNEEL_EVAL_USER_DATA_DIR` — isolated `userDataDir` containing the seeded memory store

Example A/B memory comparison with an agent CLI:

```sh
node benchmark-project/run.mjs run --runner cli --no-memory --cmd "my-agent --cwd {workspace} --prompt-file {prompt_file}" --out /tmp/eval-base.jsonl
node benchmark-project/run.mjs run --runner cli --cmd "my-agent --cwd {workspace} --prompt-file {prompt_file}" --out /tmp/eval-cand.jsonl
node benchmark-project/run.mjs compare --baseline /tmp/eval-base.jsonl --candidate /tmp/eval-cand.jsonl --fail-on-regression
```
