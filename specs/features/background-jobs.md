# Background jobs

## Overview

Agents can run local builds, watchers, and development servers without blocking a Pi turn. Jobs run in private tmux sessions.

## Tools

WHEN an agent starts a background job THE extension SHALL return a job ID without waiting for the command to finish.

WHEN a job starts THE tool result SHALL show the exact command as readable text.

THE extension SHALL run the command in the Pi workspace unless the caller supplies a working directory.

WHEN an agent lists jobs THE extension SHALL return only jobs owned by the current Pi process.

WHEN an agent checks a job THE extension SHALL report its state and a bounded terminal output tail.

THE extension SHALL limit new launches to eight concurrent running jobs.

WHEN a job finishes THE extension SHALL capture its final status and bounded output tail before releasing its tmux session.

WHILE one job is being cleaned up THE extension SHALL allow other jobs to finish and free their slots.

IF a job probe fails THEN THE extension SHALL report the failure alongside that job's last confirmed state.

IF cleanup fails after a result is captured THEN THE extension SHALL retain the result while retrying cleanup.

THE extension SHALL keep the 32 most recent completed results available to `list` and `status` within the Pi process.

WHILE a completion notice or batch report is pending THE extension SHALL retain its completed results regardless of recent-history eviction.

WHEN a job started with `notify_on_exit: true` finishes THE extension SHALL send one completion message to the active conversation.

THE completion message SHALL identify the job and include its outcome and a bounded output tail.

WHEN the active agent is idle THE completion message SHALL start a turn.

WHILE the active agent is busy THE completion message SHALL steer the current run.

IF completion dispatch fails THEN THE extension SHALL retry the notice without rerunning the command.

THE extension SHALL suppress completion messages for explicitly stopped jobs.

WHEN an agent stops a job THE extension SHALL clean up that job.

## Batches

WHEN an agent calls `start_batch` with one to eight `commands` entries containing a Bash `command` and optional `cwd`, THE extension SHALL attempt each launch without waiting for any command to exit.

WHEN the Bash hook blocks any batch command THE extension SHALL reject the entire batch before launching jobs.

WHEN batch launch attempts finish THE tool SHALL return the batch ID, each exact command, and either a job ID or a launch failure for each entry in input order.

WHEN a batch is submitted THE tool result SHALL explain that the completion report arrives automatically without polling.

WHEN `status` receives a batch ID THE tool SHALL return the current outcomes in input order.

THE extension SHALL keep the 32 most recent completed batch reports available to `status` within the Pi process.

WHEN an agent checks a batch THE extension SHALL leave its automatic completion delivery unchanged.

WHILE any batch job is running THE extension SHALL withhold its batch completion message.

WHEN all batch entries have exited, been interrupted, been removed by `stop`, or failed to launch THE extension SHALL send one batch completion message instead of individual notifications.

THE batch completion message SHALL show each outcome in input order with the runtime where available and a bounded diagnostic tail for failures.

WHEN Pi reloads or replaces a conversation THE extension SHALL retain pending batch reports within the same Pi process.

WHEN a batch report is ready while the agent is busy THE extension SHALL deliver the report as a steering message.

WHEN a batch report is ready while the agent is idle THE extension SHALL start a turn.

A batch has a batch ID and ordered launch outcomes. A started entry references an ordinary job by ID; a failed launch is already terminal. A batch goes from launching to pending to reported.

A removed job is reported as stopped if removed before the report is collected. Batch reports are not reconstructed from orphaned jobs after a process exit.

The eight-running-job capacity applies to all launches; capacity and I/O failures affect individual entries.

## Tool cards

THE card SHALL show a bold lowercase `background` title.

THE card SHALL show a status-colored dot between the title and the regular-weight status.

THE card SHALL use the theme's pending tool background for every status.

WHEN the card shows a launch command THE card SHALL render the command in gray below the heading.

THE tool card SHALL omit job IDs in both views.

WHEN Pi displays a completion notice THE notice SHALL use the background status card styling.

THE completion card SHALL show the outcome and captured output without repeating the command.

WHEN elapsed runtime is available THE completion and status cards SHALL show it in a muted footer separated from the output by one blank row.

THE agent-facing result SHALL retain full job IDs.

THE card SHALL use Pi's standard tool padding.

THE card SHALL align the heading, job rows, command, and captured output at the same left column.

WHEN a card has content below its heading THE card SHALL separate them with one blank row.

WHILE a status card is collapsed THE card SHALL show at most three wrapped rows of captured output.

WHEN a user expands a status card THE card SHALL show all captured output returned by the tool.

## Status line

THE status line SHALL keep the Process label visible when the count is blank.

WHILE jobs are running in an interactive Pi session THE Process section SHALL include the number of running background jobs alongside active nested tool calls made by codemode scripts.

THE status line SHALL render a positive Process count in the theme's warning color.

WHEN the last job exits THE extension SHALL clear the background contribution without waiting for another agent turn.

## Cleanup

WHEN cleaning up a live job THE extension SHALL send SIGTERM to its process group.

IF job processes are still running after three seconds THEN THE extension SHALL send SIGKILL to the process group.

WHEN cleanup finishes THE extension SHALL release the job's resources.

## Ownership

WHEN Pi reloads or replaces a conversation THE extension SHALL retain its jobs with their original IDs.

WHEN Pi quits THE extension SHALL clean up its jobs.

THE extension SHALL leave unrelated tmux servers untouched.

Commands must stay in their job's process group. Daemonizing and interactive input are not supported.

## Orphan recovery

WHEN a Linux Pi session starts THE extension SHALL claim surviving jobs from the same workspace whose previous owner has exited or released them after failed cleanup.

THE extension SHALL allow only one session to claim each orphan.

THE extension SHALL leave jobs owned by live sessions untouched.

WHEN a job is recovered THE extension SHALL expose it through the normal job tools using its original ID.
