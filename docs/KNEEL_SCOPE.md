# Kneel v1 | Product scope and delivery backlog

Proposed for the 2026-27 final-year project. Kneel follows the paper title. The local project directory remains kneel. All acceptance tests below are planned.

## Product decision

Build an attended, single-tenant workspace where an operator can inspect an agent's progress, approve a specific action, survive a server restart and determine what actually happened. A developer should be able to reproduce the same workflow through TypeScript.

Research question: Compared with an unchanged TrueForge build, does Kneel reduce duplicate actions and lost approvals under interruption, and what latency and storage overhead does it add?

The report describes expected outcomes as delivered in sections 9-10. Treat them as hypotheses until measured. Attribute the runtime, UI and SDK to TrueForge, preserve its MIT notice and document our changes separately. If upstream already passes a test, record that result and reuse the behavior. Do not claim the underlying feature as original work.

## Baseline and integration

Start with a pinned upstream revision, local SQLite, one test model and a controlled MCP server with a read tool and a simulated write tool. Keep the unchanged baseline available for comparison. Prefer a TypeScript extension around trueforge-core and the existing UI. Modify core only if a necessary lifecycle boundary is missing. A chat event listener alone cannot enforce a pre-dispatch decision.

| Report requirement | Upstream starting point | Kneel work and evidence |
|---|---|---|
| ReAct loop and streaming | Runtime loop, HTTP API, SDK and chat | Test provider failure, cancellation and reconnection. Verify one terminal outcome per completed turn and no uncaught provider exception. |
| Durable sessions | ISessionStore and SQLite | Inspect persisted events and registers. Demonstrate rebuild and interrupted-action handling. Persistence alone does not establish either property. |
| MCP, skills and sandbox | MCP registry, on-demand skills, Daytona | Test duplicate tool names across servers, namespace skills and gate each actual invocation. Verify sandbox policy separately for code and remote MCP actions. |
| Human oversight | Existing approval UI | Bind decisions to exact calls, persist pending decisions, display the reason and block stale approvals. |
| Long context | Compaction, deferred loading and result offloading | Track token use, preserve unresolved work and verify artifact access after restart. |
| Delegation | Subagents | Verify child context projection, independent execution and ordered merge under failure. |
| Model portability | Provider catalogs | Validate compatibility settings across two model configurations without branching the task prompt. |
| Evaluation | Session and turn interfaces | Capture checkpoints, export redacted traces and compare matched trials. |

Upstream documents Daytona. Local hosting does not prove local sandboxing. Use a simulated tool for the initial demo. Gate real code execution on an isolation test. Treat Linux bwrap/Landlock as a separate backend milestone if required by the department. Docker deployment alone does not satisfy that test.

## Delivery scope

[Revision 2](KNEEL_IMPLEMENTATION_PLAN.md) controls delivery order, the action contract and the 200-run fault matrix. Context, delegation, portability, sandbox expansion and DeepEval follow v1.

## Boundaries and references

Exclude model training, multi-tenant hosting, billing, independently verifiable provenance and self-modifying harnesses from v1. Defer visual redesign and additional sandbox vendors until the core experiment works.

- kneel_v1.pdf, pp. 5-6 and 9-13, objectives, scope, architecture and evaluation.
- [TrueForge baseline](https://github.com/truefoundry/trueforge)
- [Core](https://github.com/truefoundry/trueforge/tree/main/packages/trueforge-core)
- [Store contract guidance](https://github.com/truefoundry/trueforge/blob/main/packages/trueforge-core/src/agent-session/store/AGENTS.md)
- [Contribution rules](https://github.com/truefoundry/trueforge/blob/main/AGENTS.md)

