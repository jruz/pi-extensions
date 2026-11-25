# Background jobs

## Overview

Agents can run local builds, watchers, and development servers without blocking a Pi turn. Jobs run in private tmux sessions.

## Tools

WHEN an agent starts a background job THE extension SHALL return a job ID without waiting for the command to finish.

WHEN a job starts THE tool result SHALL show the exact command as readable text.

THE extension SHALL run the command in the Pi workspace unless the caller supplies a working directory.

WHEN an agent lists jobs THE extension SHALL return only jobs owned by the current Pi process.

WHEN an agent checks a job THE extension SHALL report its state and a bounded terminal output tail.

WHEN a job exits normally THE extension SHALL retain its exit code until the job is removed or Pi quits.

WHEN a job started with `notify_on_exit: true` finishes THE extension SHALL send one completion message to the active conversation.

THE completion message SHALL identify the job and include its outcome and a bounded output tail.

WHEN the active agent is idle THE completion message SHALL start a turn.

WHILE the active agent is busy THE completion message SHALL queue a follow-up.

THE extension SHALL suppress completion messages for explicitly stopped jobs.

WHEN an agent stops a job THE extension SHALL clean up that job.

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

WHILE jobs are running in an interactive Pi session THE Process section SHALL show only the number of running background jobs.

THE status line SHALL render the Process count in the theme's warning color.

WHEN the last job exits THE extension SHALL clear the background count without waiting for another agent turn.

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
