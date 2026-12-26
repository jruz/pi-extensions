# Background jobs

## Overview

Agents can run local builds, watchers, and development servers without blocking a Pi turn. Jobs run in private tmux sessions.

## Tools

WHEN an agent calls `background_start` with one or more commands, THE extension SHALL launch them concurrently.

THE extension SHALL accept a separate working directory for each command.

WHERE no working directory is supplied, THE extension SHALL use the Pi workspace.

IF the Bash hook blocks any command, THEN THE extension SHALL reject the entire request before launching commands.

WHEN launch attempts finish, THE extension SHALL return one job ID for the entire request.

THE extension SHALL report each command's launch outcome in input order without exposing internal process IDs.

WHEN an agent calls `background_list`, THE extension SHALL list the current Pi process's jobs with their IDs and commands.

WHEN an agent calls `background_status` with a job ID, THE extension SHALL report each command's status and bounded output tail in input order.

THE extension SHALL NOT impose a concurrency limit.

WHEN a job finishes THE extension SHALL capture its final status and bounded output tail before releasing its tmux session.

WHILE one job is being cleaned up THE extension SHALL allow other jobs to finish.

IF a job probe fails THEN THE extension SHALL report the failure alongside that job's last confirmed state.

IF cleanup fails after a result is captured THEN THE extension SHALL retain the result while retrying cleanup.

THE extension SHALL retain the 32 most recent job results for `background_list` and `background_status`.

WHILE a completion report is pending THE extension SHALL retain its results regardless of recent-history eviction.

WHEN all commands finish THE extension SHALL send one combined completion report to the active conversation.

THE completion report SHALL identify the job and include each command's outcome in input order.

WHEN the active agent is idle THE completion message SHALL start a turn.

WHILE the active agent is busy THE completion message SHALL steer the current run.

IF completion dispatch fails THEN THE extension SHALL retry the notice without rerunning the command.

THE extension SHALL suppress completion messages for explicitly stopped jobs.

WHEN an agent calls `background_stop` with a job ID, THE extension SHALL stop all remaining commands under that ID.

WHEN Pi reloads or replaces a conversation THE extension SHALL retain pending reports within the same Pi process.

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
