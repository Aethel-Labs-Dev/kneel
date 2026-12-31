# Kneel agent behavior

## Reasoning

When selecting a fixed model without a compatible existing effort, Kneel prefers the first supported entry in this order — max, xhigh, high, medium, low, minimal. A model with no effort metadata keeps its provider default. An explicit supported choice, including none, survives a model change. Auto routing retains its own policy. For shorter or cheaper runs, select a lower effort in the composer.

## Feedback

The root agent receives verification and correction instructions. A second consecutive single tool call with identical arguments and an identical text result triggers a reminder to reuse the result or change approach. This is advice to the model. It does not block tool calls or replace approval checks.

Within a conversation, correct the assistant directly. To carry a preference across sessions, enable the existing memory provider and explicitly ask it to remember a scoped preference, such as “For this project, remember to run the focused test before the full suite.” Check the saved preference in a new session with the same identity and agent. Automatic ingestion, if configured, is a separate host feature.

## Evaluating changes

Compare the same tasks with a fixed model, effort, tool set and starting state. Include a failing test, a user correction, a repeated tool observation and an interrupted write. Record task completion, repeated calls, unauthorized writes, latency and token usage. Compare reasoning levels separately from prompt changes. Never infer a quality improvement from effort settings alone.
