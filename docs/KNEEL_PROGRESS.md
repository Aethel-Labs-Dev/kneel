# Kneel rev 2 progress

## M0 — in progress

### T01 — accepted

Kneel commit 1a39560894a9b44a31e696e16f0d8c7ae0907616. Pinned clean comparison checkout at ../trueforge-baseline, detached at 4bcd57a509fb339b44edb0465eb3e286888b358b. Paths here are relative to trueforge.

- git switch -c kneel
- git worktree add --no-checkout --detach ../trueforge-baseline HEAD
- git -C ../trueforge-baseline restore --source=HEAD --staged --worktree -- .
- git -C ../trueforge-baseline status --porcelain returned no paths. git diff HEAD -- LICENSE was empty.
- pnpm exec lint-staged completed. pnpm exec eslint packages/frontend/src/App.tsx packages/frontend/src/GetStartedScreen.tsx packages/frontend/src/main.tsx --max-warnings=0 exited 0. git diff --cached --check passed.
- The Windows sandbox blocked Git's MSYS shell during the first checkout. Ran the configured pre-commit command directly and disabled the hook for this commit only. No persistent Git configuration changes.

Kneel files at T01:
- .changeset/kneel-workspace.md
- packages/frontend/index.html
- packages/frontend/src/App.tsx
- packages/frontend/src/GetStartedScreen.tsx
- packages/frontend/src/kneel.css
- packages/frontend/src/kneel.svg
- packages/frontend/src/main.tsx

### T02 — startup verified, connectivity open

Commits 7d450393f92cb7cf3be48c78485cf29bcabb555c (Vite) and 7c7916804c65f02f88acf541cfb550bfb92e5bc7 (source migration URLs). Node v24.24.0 and installed pnpm 11.8.0. Pinned pnpm 11.16.0 was unavailable from the sandbox. Used process-local npm_config_manage_package_manager_versions=false and pnpm_config_pm_on_fail=ignore. Ran lint-staged directly for each commit due to the T01 shell issue.

- Empty local packages/trueforge/.env. STANDALONE=true, HOST=127.0.0.1, PORT=18790, APP_DATA_DIR_SUFFIX=kneel-m0, SQLITE_PATH=E:\opensource_projects\kneel\.keel-local\db.sqlite.
- pnpm --filter @truefoundry/trueforge predev then pnpm --filter @truefoundry/trueforge dev:serve:no-watch. First startup failed on Windows drive-letter ESM imports. Fixed importer and repeated startup. server-fixed.log shows Agent server listening on http://127.0.0.1:18790.
- FRONTEND_PORT=13000 and VITE_SERVER_URL=http://127.0.0.1:18790, pnpm --filter frontend dev. vite.log shows Vite 6.4.6 ready at http://localhost:13000/.
- Node with --import tsx ran migrateSqliteToLatest twice on one in-memory DB. The migration table contains 69 records after both passes. See migrations.log.
- Terminal fetch to both loopback addresses returned EACCES. HTTP and browser flows unverified. The sandbox-env-build controller reports connection failures and local sandbox support excludes Windows. Do not treat startup as a health test. For matched trials use identical platform fixes in both builds or a supported host. Never modify the pinned worktree.

ESLint for crossPlatform.ts exited 0. Both development processes were stopped after collecting startup evidence.

### T03 — accepted for the controlled fixture

Commit e5d43e28931baaf79d27418ccabe5417ba8a2d9b. Ran pnpm --filter @truefoundry/trueforge-core test:kneel-fixture. Four passed, zero failed (fixture.log). The real MCP client and server exchange read_history, create_draft and lookup_action through an in-memory transport. Each accepted invocation records an attempt before a single no-overwrite hard link publishes the immutable draft JSON. The file is both the effect and its receipt. Only the fixed logical target release-notes.md is permitted. The fixture owns its temporary storage outside SQLite. Tests clean it up.

Two identical invocations produced two attempts and one effect. Conflicting content failed and left one effect. Offline lookup returned an error. A fresh client retrieved the draft without another write. Invalid targets and IDs were blocked. The fixture uses a filesystem supporting hard links and simulates harness process loss only, not a machine power failure. No claim about arbitrary MCP tools.

### T04 — controlled route baseline
Commit c3637074a40aa2efe008230a416a5ec759c19793. Ran pnpm --filter @truefoundry/trueforge test:kneel-route. Two passed, zero failed. Final run from route.log follows.
- {"step":"write","pid":11432,"attempts":1,"effects":1}
- {"step":"restart-lookup","pid":37432,"attempts":1,"effects":1}
- {"step":"read","attempts":0,"effects":0}
- {"step":"pending","attempts":0,"effects":0}
- {"step":"denied","attempts":0,"effects":0}
- {"step":"approved","attempts":1,"effects":1}
- {"step":"disconnected","attempts":1,"effects":1}
- {"step":"fresh-toolset-lookup","attempts":1,"effects":1}
- {"step":"session-policy-suppresses-prompt","attempts":1,"effects":1}

| Observation | Gap or decision |
| --- | --- |
| executeToolCalls.ts routes by tool call ID and passes the decision to ToolSet.callTool. ToolSet.ts checks permission, prompt and denial before source.callTool. | Restrict the protected route to the fixture ToolSource. Its awaited callTool is the last controlled point before the SDK client call. It can wait for a local transaction to commit and inject a server-owned ID. The trace demonstrates ID propagation, not durable claims. |
| An allow_session policy suppresses the prompt. | Never infer consent from reaching the source. Require explicit action-bound authorization even if the tool selector permits execution. |
| TurnHandle.ts appends events and consumes inbound events. SqliteSessionStore.appendToEvents can use a transaction. | Keep action authorization, expiry, identity and claim in a dedicated SQLite action repository in one atomic row. Use the same DB and existing transaction when coupling to inbound events. Treat session timeline as a projection. Never send inside a transaction. No ISessionStore change proposed. |
| A fresh worker reads a prior effect after the first exits cleanly. | This is a ToolSet worker restart over MCP IPC, not a whole HTTP server restart. M1 must persist identity before send and kill the worker while the response is withheld. |
| The fixture adapter injects a trusted ID and passes SDK requests directly. | Production remoteMcpClient.ts, deferred tools, Code Mode and remote transports are outside this proof. No broad production guarantee. |

All commits stayed local. The MSYS limitation required direct lint-staged runs instead of the automatic Husky hook. No remote changes.

## Milestone board

| Milestone | Status | Remaining evidence |
| --- | --- | --- |
| M0 | Controlled route traced, full-stack verification open | Loopback and sandbox controller health, full server restart against a scripted turn, session persistence evidence |
| M1 | Passed for isolated MCP workers | Full-host parity remains open |
| M2 | Controlled consent gate passed | Main chat integration and browser verification remain open |
| M3 | F1-F10 exercised at component level | Matched trials and browser evidence outstanding |
| M4 | Not started | Inspector integration |
| M5 | Not started | 200 matched runs, packaging and reproduction |

## M1 — controlled worker gate passed

T05–T07 · 48f7dfe1c6e4ccfff143b1b9809d5f3857023b1c. Added a dedicated SQLite table with separate authorization and execution states. A committed conditional UPDATE claims a write before tool I/O. Exclusive startup converts abandoned claims to unknown and reads the independent ledger. Confirmation requires action ID, destination and content to match. Only the two allowed string arguments are canonicalized, with ordered keys and SHA-256. This is scoped to the local draft fixture.

Ran pnpm --filter @truefoundry/trueforge test:kneel-recovery. The parent withholds the successful MCP response and kills only the isolated worker. Ten F7 trials passed. In every trial, reopening the database showed dispatching. Each fresh process recovered one confirmed draft, followed by two additional restarts with one attempt and one effect in total. The extra F8 trial stayed unknown through two ledger outages and confirmed on restoration. Total 11/11. See recovery.log. Focused typecheck:kneel and ESLint passed. This gate covers the isolated worker, not the stock HTTP server. Consent was scripted during these trials.

## M2 — controlled operator flow

The command pnpm --filter @truefoundry/trueforge demo:kneel runs a temporary, single-user loopback review page. Use the printed address. It connects the existing ToolSet to an in-memory MCP transport with a real SQLite journal and temporary fixture files. The demo creates a new workspace per launch. Its shutdown removes demo state. Use the automated tests for restart verification. It does not install global policies, mount on the normal TrueForge host, or contact a provider.

T08–T10 · 4e23d82d18ce130d4dad2cf1adb4c2f15dac6b67. The Hono operator handler binds a fixed scope on the server. Approve once and Reject are available only while pending. The form locks on submit. A guarded source behind stock ToolSet checks the action even if a sticky policy bypasses the upstream prompt. The demo uses the existing ToolSet, a deterministic draft based on read_history, and the MCP fixture. It does not change general-purpose tool execution.

Ran pnpm --filter @truefoundry/trueforge test:kneel-consent. Nine passed at M2, ten after the additional evidence test in M3. The initial two-connection cleanup failed on Windows and was fixed by closing the second connection before removing the temporary workspace. Corrected a test selector to tolerate formatted HTML. The tests exercise Hono requests in process, not a browser. Scope, digest, expiry, race, stale decision, direct API, broad grant, target change, rejection and manual checks are covered. Focused typecheck and server lint passed.

## M3 — targeted interruption tests

T11–T13 · 40f1b12c273faa21e70c45ed4b9e96c64abb6ef8. All commands below run from the inner trueforge checkout. No published branches or remote changes.

| Scenario | Evidence and result |
| --- | --- |
| F1, F2 | Worker killed at pending or rejected, same state returned and no effect |
| F3, F4 | Two submissions yielded one winner. Changed arguments, target and added fields did not dispatch |
| F5 | Approval persisted before claim. Explicit continuation wrote once |
| F6 | Killing after claim but before send yielded unknown through two restarts with zero attempts. The empty ledger never authorized a retry |
| F7 | Ten independent kills after fixture hard-link publication, before delivery of the result. Each recorded one attempt, one effect and confirmed after reconciliation, then two more clean restarts |
| F8 | Two offline restarts preserved unknown. Restored lookup confirmed. Manual check never dispatched again |
| F9 | Kill after confirmed journal update, before display. A new worker retained confirmation and the single effect |
| F10 | Injected provider TimeoutError in a real TrueForge TurnHandle using an in-memory session store. One terminal error was streamed and persisted, then the next turn finished. A separate UI projection test replays duplicate events |

- pnpm --filter @truefoundry/trueforge test:kneel-recovery — 16 passed (m3.log).
- pnpm --filter @truefoundry/trueforge test:kneel-consent — 10 passed (m3consent.log). Missing and conflicting receipts remained unknown.
- pnpm --filter @truefoundry/trueforge-core test --runInBand --runTestsByPath tests/agent-session/turnStream.test.ts -t "Kneel F10" — one targeted test passed, 15 skipped by filter (f10.log).
- Direct Node/tsx check of buildSessionTurnViews with two turns delivered twice retained one content event per turn and both errors. The real UI change groups IDs within their turn, protecting distinct turns that reuse an ID.
- pnpm exec lint-staged ran before each commit. The automated MSYS hook was disabled only for those commits as in T01. ESLint passed on the server source and UI files. The core Jest file is ignored by the lint configuration.

Limits: forced stops target only an isolated worker. The independent fixture process remains alive. The controlled tests are not matched baseline trials. No claim about arbitrary external effects, full HTTP server restarts, or a live model. Further integration needs a protected server source and explicit scope binding in the normal host. Keep untrusted inputs out of the action identity.


UI verification: pnpm --filter @truefoundry/trueforge-ui test:unit test/utils/sessionTurnViews.test.ts passed 5 of 5 in the normal jsdom environment (f10ui.log). A separate Node run also passed the same five. Count these only once. Focused latest total = 16 recovery + 10 consent + 1 core timeout + 5 session-view tests = 32 passes. Not a full build or a 200-trial benchmark.
