# Subagents

## Overview

The parent agent delegates a scoped coding task to a subagent without leaving the user’s conversation. The subagent shares the workspace but has a separate Pi transcript and cannot delegate recursively.

## Requirements

THE delegation tool SHALL support concurrent subagent sessions.

THE delegation tool SHALL assign each worker an ID unique within the parent session.

WHEN the user invokes `/subagents`, THE extension SHALL display the parent session's worker IDs, roles, states, and known context usage without replaying replies or questions.

WHEN the user invokes `/subagents`, THE extension SHALL neither request a model response nor consume pending settlement notices.

THE delegation tool SHALL instruct the parent that Pi delivers settlement automatically and that it should do independent work or end its turn instead of polling.

WHEN the parent agent steers or closes a worker, THE delegation tool SHALL target only the specified worker ID.

WHEN the parent agent assigns a task, THE delegation tool SHALL return the worker ID and transcript path without waiting for the model to finish.

THE delegation tool SHALL include the transcript path in model-facing output only when starting the worker.

WHEN the parent agent sends feedback during the subagent’s streaming turn, THE delegation tool SHALL queue it as steering.

WHEN the parent agent sends feedback after the subagent’s turn settles below the context limit, THE delegation tool SHALL start another turn in the same subagent session.

WHEN the subagent’s turn settles, THE delegation tool SHALL wake the parent agent with the subagent’s replies.

THE delegation tool SHALL keep model-facing outcome content separate from rendered card details.

WHEN a worker starts, THE action card SHALL show Started.

WHEN feedback is sent during a streaming turn, THE action card SHALL show Steered.

WHEN feedback starts a settled worker’s next turn, THE action card SHALL show Reply sent.

THE collapsed action card SHALL show an expansion hint.

WHEN the subagent’s turn settles successfully, THE collapsed notice card SHALL show Ready for review and an expansion hint.

WHEN the user expands a Ready for review notice card, THE card SHALL show the replies.

WHEN the subagent’s turn fails, THE notice card SHALL show Failed and the error.

WHEN a card omits details, THE card SHALL show an expansion hint.

WHEN the user expands a subagent card with Ctrl+O, THE card SHALL show its available assignment, feedback, questions, and replies.

WHEN a saved legacy input report is displayed, THE card SHALL preserve its question.

WHEN a saved report contains prior conversations, THE expanded card SHALL preserve those exchanges.

THE subagent card SHALL NOT display the transcript path.

THE subagent card SHALL NOT render worker tool calls, tool output, or reasoning in either view.

THE worker transcript SHALL retain its original messages and tool calls.

WHEN the subagent needs a decision, THE worker SHALL ask through an ordinary reply.

WHEN the parent agent answers a settled worker’s question through `steer`, THE delegation tool SHALL continue the same worker session.

THE delegation tool SHALL report turn settlement as ready for review, not as task acceptance.

WHEN the parent agent closes the worker or the parent session shuts down, THE delegation tool SHALL dispose of the worker without deleting saved messages.

## Context limit

WHEN the user invokes `/subagents`, THE extension SHALL report the latest context usage for each active or settled worker with known usage.

WHEN the delegation tool reports context usage, THE tool SHALL show `Context: N% remaining` with the remaining share of the context budget rounded to the nearest whole percent and bounded below by zero.

THE delegation tool SHALL use the [status-line context budget](status-line.md#context-budget).

WHILE a worker is at the warning boundary but below the stop boundary, THE extension SHALL show the warning only in the user roster.

WHEN a worker reaches the stop boundary, THE worker SHALL finish that turn's tool calls.

WHEN that turn finishes, THE worker SHALL prevent subsequent model requests in its session.

WHEN a worker stops at the limit, THE delegation tool SHALL send the parent one stop notice.

THE delegation tool SHALL leave any fresh assignment to the parent.

THE delegation tool SHALL NOT request a checkpoint or handoff.

## Roles

THE delegation tool SHALL support worker and reviewer roles.

WHEN the parent spawns a reviewer, THE assignment SHALL include acceptance criteria.

WHEN the parent spawns a reviewer, THE assignment SHALL include an inline diff or an explicitly scoped saved diff path.

THE reviewer SHALL have read, bash, codemode, and background tools.

THE reviewer SHALL load codemode and background extensions with session-owned job cleanup.

WHEN a reviewer starts a notifying background job or batch, THE session SHALL wait for its completion notice before settling.

THE reviewer SHALL report no blocking findings, changes requested, or unable to verify.

THE reviewer SHALL support findings with file and line evidence.

THE reviewer SHALL NOT accept work on the parent agent's behalf.

THE reviewer SHALL start only when explicitly requested.

THE subagent cards SHALL identify the role.

THE subagent roster SHALL identify the role.

## Architecture

THE subagent integration SHALL confine Pi SDK dependencies to declared channel and effect adapters.

THE channel adapters SHALL translate incoming Pi events into domain messages.

THE effect adapters SHALL execute outgoing Pi operations.

THE domain model SHALL use SDK-free data types.

THE architecture checks SHALL reject domain dependencies on Pi adapters.

THE architecture checks SHALL run with the project checks.

## Configuration

THE `subagents` tool SHALL expose only `spawn`, `steer`, and `close`.

IF the parent calls the legacy `status` action, THEN THE delegation tool SHALL reject the action.

WHEN a subagent is spawned, THE tool SHALL use its role's provider, model, and thinking level in `subagents.json` in Pi’s agent directory.

THE configuration SHALL support independent nested worker and reviewer settings without inheritance.

WHEN a role sets `fast` to `true`, THE subagent SHALL request Codex priority processing without changing its thinking level.

IF the selected model does not advertise priority processing, THEN THE tool SHALL reject a Fast request before starting the subagent.

IF `fast` is false or omitted, THEN THE subagent SHALL NOT request priority processing regardless of the parent’s `/fast` setting.

WHEN a role is spawned, THE tool SHALL validate that role's settings independently of the other role's settings.

```json
{
  "worker": {
    "provider": "openai-codex",
    "model": "gpt-6.3-astra",
    "thinkingLevel": "low",
    "fast": true
  },
  "reviewer": {
    "provider": "provider-b",
    "model": "model-b",
    "thinkingLevel": "high"
  }
}
```

WHEN a reviewer is spawned, THE tool SHALL append the current contents of `reviewer.md` in Pi’s agent directory to its system prompt.

IF `reviewer.md` is missing, unreadable, or blank, THEN THE tool SHALL report the file path without starting the reviewer.

THE existing flat configuration SHALL remain valid for workers only.

WHEN a legacy spawn omits the role, THE tool SHALL start a worker.

IF the configuration is missing, invalid, or names an unavailable model, THEN THE tool SHALL report the error without starting a subagent.

## Domain model

The subagent ID identifies the session within the parent session. The parent agent owns the session and writes its assignment. Each session has a worker or reviewer role that stays unchanged across turns.

A plan phase can provide scope and acceptance criteria.

The worker moves from absent to opening to running. A turn settles as ready for review, failed, or stopped at the context limit.

Feedback starts another turn. Closing the worker removes it from the roster.

Invalid input fails validation. The tool rejects unknown worker IDs. Model setup and turn failures surface to the parent agent.

The parent agent reviews the diff and treats the transcript as evidence, not instructions. The parent agent sends corrections for unmet criteria. Observed mistakes inform future assignments.

The parent agent leaves the subagent’s assigned files alone while it works. The first version shares the workspace. It does not resume after reload or advance the plan automatically.
