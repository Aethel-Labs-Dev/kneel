# Kneel v1 implementation plan (rev 2)

**Decision** — Extend TrueForge to let an operator safely resume an interrupted agent session. Focus the first release on one question. After a restart, can the operator tell whether a proposed action was authorized, whether it happened, and what is safe to do next?

**Status** — One engineer, 15–21 working days, hard cap 26. The imported host at TrueForge commit 4bcd57a509fb339b44edb0465eb3e286888b358b has Kneel branding and a verified frontend build. The standalone preview uses fixtures. Live backend behavior, browser interactions and recovery guarantees still need verification. See [scope](KNEEL_SCOPE.md) for the report objectives.

## Demonstration that defines success

An operator asks an agent to prepare release notes. The agent reads a fixture history, drafts notes and requests permission to create a draft. The operator sees the destination and content preview, then approves once. A controlled test stops the server after the fixture records the write but before the runtime saves the response. On restart, Kneel restores the session, checks the independent action record and shows one confirmed write. Replaying the timeline sends no model or tool requests. Repeat with an unavailable record. Kneel must pause and explain why it cannot safely retry.

Use a local single-tenant SQLite deployment, one fixed operator ID, one scripted model and a controlled MCP server. A live provider is an optional smoke test. The fixture writes only to its own temporary directory. Its durable ledger is independent of the harness database.

## What to keep and where to work

Paths are relative to the local trueforge checkout.

| Existing surface | Implementation decision |
| --- | --- |
| packages/frontend/src/App.tsx and NewAgentWelcomeScreen.tsx | Keep auth, router, agent library, chat, composer and theme provider. Use host overrides for Kneel presentation and expose the selected session's inspector. |
| packages/trueforge-ui/src/atoms/agent-details/AgentSessionEventTimeline.tsx | Reuse turn selection, chart and event filters. Add a readable action history and outcome evidence beside them. |
| packages/trueforge-ui/src/atoms/ToolApprovalBar.tsx and ApprovalNavBanner.tsx | Keep existing decision routing. Show the exact target and scope. Suppress broad grants for protected writes and enforce the restriction server-side. |
| packages/assistant-ui-runtime/src/toolApproval.ts | Trace how approval responses reach the server. Test stale, duplicated and conflicting responses through the real client path. |
| packages/trueforge-core/src/core/mcp/executeToolCalls.ts | Trace down to actual dispatch. Validate authorization and record intent before the external effect. Initially cover only the fixture MCP route. |
| packages/trueforge-core/src/agent-session/store/ISessionStore.ts | Inspect existing event append, inbound consumption and transaction semantics. Add only missing durable facts. If the contract changes, update SQLite, Postgres, in-memory and the shared contract suite together. |
| packages/trueforge-core/src/core/runtime/OpenToolCallCloser.ts | Preserve model-compatible conversation repair. Synthetic responses cannot establish external success or failure. |
| packages/trueforge-sdk/src/api/types/SessionEventItem.ts | Consume paginated session events with turn IDs. Verify stable identity and ordering across pages and live updates. Change the source schema and regenerate clients when needed. Never hand-edit generated types. |

## Scope and action contract

Must deliver an independent ledger check, durable action record, per-action consent, no blind retry, a fault runner and an inspector showing state and evidence. Cut latency and storage comparisons first, then the narrow sheet, then live updates if behind. Never cut a safety test. Exclude broad redesign, a new chat engine, an approval dashboard, billing, training, external provenance, rebases and live-provider requirements.

Bind action_id to session, originating turn, operator, server, tool, target and SHA-256 of canonical JSON arguments. Changed arguments require a fresh action and consent. Keep authorization and execution separate.

- Authorization starts pending and may become approved, rejected or expired. Expire only unclaimed actions using a 15-minute default and injected clock. Check expiry at claim as well as approval.
- Execution starts not_started. Commit one atomic conditional claim from approved + not_started to dispatching before sending. On restart move every dispatching record to unknown and reconcile by action_id.
- A matching ledger effect confirms the write. Positive evidence of no effect is required for failed. Timeout, missing response and ledger absence are inconclusive. A late request may still commit.
- Stay unknown unless reconciliation establishes the outcome. Retry only with verified deduplication on the same ID or a verified fence preventing any late commit. Never resubmit a whole turn. No record means no evidence. Replaying events makes no model or tool requests.

## Milestones

| Stage | Days | Tasks in order | Gate |
| --- | --- | --- | --- |
| M0 Baseline | 2–3 | T01 branch, pin, license, file list. T02 Windows startup, versions and DB path. T03 fixture, independent attempts and effects. T04 read, approve, deny, disconnect and restart traces. | Prove intent can commit before send at one server boundary and carry action_id. Decide separate store feasibility. Redesign before M1 if needed. |
| M1 Thin recovery | 2–3 | T05 record and migration. T06 kill after effect before result. T07 reconcile on startup. No UI. | Ten runs with one effect, one attempt and confirmed status. Two further restarts add nothing. |
| M2 Consent | 3–4 | T08 allow reads, gate writes, reject unknown fixture operations. T09 atomic claim and argument binding. T10 Approve once and Reject, disabled while submitting. | Reject, expiry, changed target, stale tab, double submit, broad grant bypass and direct API tests pass. |
| M3 Interruptions | 3–4 | T11 controlled barriers. T12 unknown and offline ledger. T13 Check action record and explain manual review. | All fault rows pass at the runtime level. Verify visible behavior again in M4. |
| M4 Inspector | 3–4 | T14 right panel with target, state, decision and redacted evidence. T15 loading, empty, disconnected, incomplete and error states. T16 stable event identity, cancel stale requests, keyboard and focus at 390 and 1440 px. | Refresh, reconnect and switch sessions without duplicates or leaks. No demo data or retry on unknown actions. |
| M5 Evaluation | 2–3 | T17 matched CSV. T18 frontend, UI, runtime, core, server, store contracts and build. T19 setup guide, demo, limitations and report. | Independent reproduction from a clean checkout. |

## Fault matrix

Use explicit barriers, never sleeps. Kill only isolated test processes.

| ID | Condition | Required evidence |
| --- | --- | --- |
| F1 | Restart pending | Same request, zero writes |
| F2 | Reject and reconnect | Rejected, zero writes |
| F3 | Racing approvals | At most one dispatch |
| F4 | Target or arguments changed | Blocked until fresh consent |
| F5 | Stop after consent before intent | Restore valid approval and write once |
| F6 | Stop after intent before send | Unknown unless safe retry proven, at most one effect |
| F7 | Stop after write before result | Ledger confirms, no repeat dispatch |
| F8 | F7 with offline ledger | Unknown persists on refresh, no retry |
| F9 | Stop after result before display | One confirmed outcome, no new attempt |
| F10 | Provider timeout and repeated delivery | One terminal failure, no duplicate rows, next turn usable |

Ten trials per row per build, 200 total. Record build, scenario, trial, decision, attempts, effects, state, recovery time and manual flag. Require zero unauthorized writes, duplicate effects and blind retries, all pending decisions restored and all unknown outcomes disclosed. Separate automatic and manual recovery. Report neutral and negative results. Median recovery time, p95 latency and storage per turn measure scripted harness overhead only. Limit claims to tested routes.

## Orchestration

One task at a time. Report ID, commit, commands, output and unresolved issues in [progress](KNEEL_PROGRESS.md). Accept, reject or rescope against evidence. Change approach after one blocked day. Cut optional items immediately on milestone overrun. On day 26 ship only demonstrated safe functionality and disclose gaps.

After v1 evaluate compaction, delegation isolation, model portability, sandboxing and then DeepEval. Keep safety tests deterministic.
