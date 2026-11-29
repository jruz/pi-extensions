# Luna delegation

## Overview

Sol delegates a scoped coding task to Luna without leaving the user’s conversation. Luna shares the workspace but has a separate Pi transcript and cannot delegate recursively.

## Requirements

THE delegation tool SHALL support concurrent Luna sessions.

THE delegation tool SHALL assign each worker an ID unique within the parent session.

WHEN Sol queries status, THE delegation tool SHALL list all workers owned by the parent session.

WHEN Sol steers or closes a worker, THE delegation tool SHALL target only the specified worker ID.

WHEN Sol assigns a task, THE delegation tool SHALL return the worker ID and transcript path without waiting for the model to finish.

WHEN Sol sends feedback during Luna’s streaming turn, THE delegation tool SHALL queue it as steering.

WHEN Sol sends feedback after Luna’s turn settles, THE delegation tool SHALL start another turn in the same Luna session.

WHEN Luna’s turn settles or requests input, THE delegation tool SHALL wake Sol with useful outcome content and keep that content separate from rendered card details.

THE collapsed Luna card SHALL show only the worker ID and Working or Ready for review, with an expansion hint when details are omitted.

WHEN Luna explicitly requests input, THE collapsed card SHALL show Needs input and the exact question.

WHEN Sol expands a Luna card with Ctrl+O, THE card SHALL show the exact assigned prompt, Luna’s user-facing questions and replies, Sol’s answers, and the transcript path.

THE Luna card SHALL NOT render worker tool calls, tool output, or reasoning in either view.

THE worker transcript SHALL retain its original messages and tool calls.

WHEN Luna needs a decision, THE worker SHALL use an explicit worker-only request-input tool that does not open blocking UI.

WHEN Sol answers an input request, THE delegation tool SHALL continue the same worker session with Sol’s reply.

THE delegation tool SHALL report turn settlement as ready for review, not as task acceptance.

WHEN Sol closes the worker or the parent session shuts down, THE delegation tool SHALL dispose of the worker without deleting saved messages.

## Domain model

The worker ID identifies the session within Sol’s runtime. Sol owns the worker and writes its assignment. A plan phase can provide scope and acceptance criteria.

The worker moves from absent to opening to running. A turn settles as ready for review, needs input, or failed.

Feedback starts another turn. Closing the worker removes it from the roster.

Invalid input fails validation. The tool rejects unknown worker IDs. Model setup and turn failures surface to Sol.

Sol reviews the diff and treats the transcript as evidence, not instructions. Sol sends corrections for unmet criteria. Observed mistakes inform future assignments.

Sol leaves Luna’s assigned files alone while Luna works. The first version shares the workspace. It does not resume after reload or advance the plan automatically.
