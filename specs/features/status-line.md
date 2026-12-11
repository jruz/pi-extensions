# Status line

## Overview

The footer displays session status. Failure presentation applies to every module, including account status supplied by another extension.

## Context budget

THE status line SHALL cap the model context window at 400,000 input tokens when calculating usage.

THE status line SHALL count uncached input, cache reads, and cache writes from the latest completed model response on the active context branch.

THE status line SHALL exclude output tokens.

WHEN input usage reaches 50% of the budget, THE status line SHALL show warning color until input usage reaches 75%.

WHILE input usage is at least 75% of the budget, THE status line SHALL show error color.

THE status line SHALL compare unrounded counts when choosing a color.

## Provider modules

THE footer SHALL render plan-window modules for Codex and Claude.

WHEN the active provider is Anthropic, THE usage service SHALL use Pi's Anthropic OAuth credential to fetch Claude usage.

WHERE Anthropic authentication uses an API key, THE usage service SHALL supply empty Claude windows without requesting OAuth usage.

WHERE the active provider is neither Anthropic nor DeepSeek, THE usage service SHALL select the Codex companion.

THE Claude windows SHALL show remaining quota and reset time.

THE plan-window modules SHALL be labelled `5h` and `7d`.

WHEN the footer displays Codex usage, THE footer SHALL match each window to its label by the reported duration.

IF reported quota data does not include usage for a window, THEN THE footer SHALL display only that window's label and an empty progress bar.

THE footer SHALL render `Spent` and `Balance` modules for the DeepSeek provider.

THE `Spent` module SHALL sum `usage.cost.total` across the session's DeepSeek assistant messages.

THE `Spent` module SHALL double a message's cost when its timestamp falls in a DeepSeek peak window.

WHILE the current time falls in a DeepSeek peak window, THE `Spent` value SHALL render in the theme's `warning` foreground color.

THE spend estimate SHALL use 01:00-04:00 and 06:00-10:00 UTC on weekdays as peak windows.

The estimate does not account for DeepSeek's Chinese public holiday exceptions.

WHEN a DeepSeek subscription starts, THE usage service SHALL resolve the balance snapshot immediately.

THE `Balance` module SHALL prefix the reported total with the symbol for the reported currency.

IF the balance response reports `is_available` as false, THEN THE `Balance` module SHALL display `unavailable` in the error color.

## Usage subscriptions

THE footer SHALL consume renderable usage snapshots through a read-only subscription.

WHEN the footer mounts in TUI mode, THE footer SHALL subscribe for its current model context.

WHEN the model context changes to another usage source, THE footer SHALL replace its usage subscription.

WHEN the model changes within one usage source, THE footer SHALL keep its usage subscription.

WHEN the selected Codex account changes, THE footer SHALL replace its Codex companion subscription.

WHEN the footer is disposed, THE footer SHALL unsubscribe from usage.

WHEN the session shuts down, THE footer SHALL unsubscribe from usage.

WHERE Pi is not in TUI mode, THE status line SHALL perform no usage work.

WHEN a session turn ends, THE footer SHALL leave usage scheduling unchanged.

WHEN a subscription ends, THE usage service SHALL stop scheduling work for that subscription.

WHEN a subscription ends during a shared refresh, THE usage service SHALL finish recording the refresh decision without publishing to that subscriber.

WHEN the service discovers a different usage identity, THE service SHALL clear the previous identity's snapshot before delivering another result.

## Shared usage decisions

THE local usage service SHALL coordinate through the shared store without a daemon.

THE shared store SHALL isolate entries by provider, credential, and endpoint.

THE usage service SHALL reuse successful Claude responses for 60 seconds and successful Codex and DeepSeek responses for 30 seconds.

THE Claude usage request SHALL send `User-Agent: claude-code/2.1.332`.

WHILE another process refreshes an identity, THE usage service SHALL wait for the shared decision instead of sending a duplicate request.

WHEN a refresh settles, THE usage service SHALL atomically persist its decision before releasing the identity lock.

WHILE a process owns the identity lock, THE usage service SHALL prevent other processes from taking ownership while it is alive.

IF a provider responds with HTTP 401, THEN THE usage service SHALL stop upstream polling for that identity.

WHILE upstream polling is blocked, THE usage service SHALL continue checking for a credential change.

WHEN checking Codex or Claude credentials, THE usage service SHALL use the OAuth credential already stored by Pi.

THE usage service SHALL NOT refresh OAuth credentials.

IF Pi has no usable stored OAuth credential for a subscription, THEN THE usage service SHALL wait for Pi to provide one.

IF a provider responds with HTTP 429, THEN THE usage service SHALL suspend requests for that identity for 3 minutes, doubling on consecutive 429 responses up to 15 minutes.

WHERE a valid future `Retry-After` exceeds the exponential delay, THE usage service SHALL use the indicated time.

THE shared store SHALL persist the consecutive rate-limit count while accepting legacy decisions without a count.

WHEN a request succeeds, THE usage service SHALL clear the consecutive rate-limit count.

THE usage service SHALL NOT surface rate-limit warnings to the user.

THE usage service SHALL accept both delay seconds and valid HTTP dates in `Retry-After`.

WHEN the service records a rate-limit cooldown, THE shared store SHALL preserve the cooldown timestamp for Pi sessions running the previous extension version.

WHILE a rate-limit decision is active, THE footer SHALL display the last cached response for that identity when available.

WHILE displaying rate-limited cached usage, THE footer SHALL color only the usage value text with the theme warning color, preserve normal label and bar colors, and omit age text.

IF a rate-limited identity has no cached response, THEN THE footer SHALL display `err`.

IF a provider request fails transiently, THEN THE usage service SHALL apply capped exponential backoff shared by all subscribers for that identity.

WHEN an upstream request fails, THE usage service SHALL log the failure only from the process that attempted the request.

WHEN a Codex or DeepSeek usage endpoint redirects within its origin, THE usage service SHALL follow a bounded number of redirects.

THE usage service SHALL NOT forward credential headers to a different origin.

## Usage lifecycle model

A subscription binds a session to a provider source. Its snapshots are loading, data, or error values. It resolves the identity, reads the shared decision, then publishes a snapshot.

A timer checks for updated credentials while subscribed. Unsubscribing clears the timer without cancelling an admitted request. An ended subscription cannot publish into a replacement binding.

The usage identity derives from the provider, endpoint, and resolved credentials. A shared decision is missing, fresh, rate-limited, backed off, or blocked. When the decision expires, the identity lock admits one request.

Success resets the failure streak. A rate limit retains the last successful value.

Authorization rejection blocks that identity indefinitely. A credential change binds to a different identity.

Transport failures, timeouts, and 5xx enter transient backoff. Every 429 enters rate-limit cooldown, including missing, zero, invalid, or past timing. Invalid payloads are errors, not usage data.

## Prompt cache

THE `Cache` module SHALL render for every provider.

THE `Cache` share SHALL be `cacheRead` divided by the sum of `input`, `cacheRead`, and `cacheWrite`.

THE `Model` module SHALL omit the `deepseek-` prefix from DeepSeek model ids.

THE `Model` module SHALL render the `luna` and `flash` suffixes in the theme's `accent` color.

THE `Model` module SHALL render the `sol` suffix in the theme's `warning` color.

THE `Model` module SHALL display `opus-5-5` for `anthropic/claude-opus-5-5`.

## Account

THE `Account` label SHALL use the theme's `muted` foreground color.

WHILE a Codex session is active, THE `Account` module SHALL show `Codex` in the theme's `accent` color.

WHILE a Codex account is selected, THE `Account` module SHALL append `/<account>` in the default terminal foreground color.

WHILE an Anthropic session is active, THE `Account` module SHALL show `Claude` in muted terracotta (`#c86c51`).

WHILE the DeepSeek account status is available, THE `Account` module SHALL show `DeepSeek` in blue, with its OKLCH lightness matched to the theme's `accent` color.

## Process

THE status line SHALL keep the Process label visible when its count is zero.

WHILE background jobs are running THE Process count SHALL include each running background job.

WHILE a top-level `codemode` script has nested tools running THE Process count SHALL include each active nested tool call descended from that script.

THE Process count SHALL exclude the top-level `codemode` script and unrelated top-level tools with their descendants.

THE Process count SHALL clear each nested call by its `toolCallId` when execution ends.

THE Process count SHALL render in the theme's `warning` foreground color when positive.

## Agents

WHEN the Subagents extension is enabled THE footer SHALL show `Agents:` directly below `Path:`.

WHILE workers have active turns THE `Agents` module SHALL show their count in the theme's `warning` foreground color.

WHEN no workers have active turns THE `Agents` module SHALL show only its label.

## Failures

IF a status-line module fails, THEN THE status line SHALL display `err` for that module.

WHILE a module displays `err`, THE status line SHALL render that value using the theme's `error` foreground color.

WHEN a module fails, THE responsible extension SHALL record the diagnostic failure in its extension log.

THE diagnostic log SHALL identify the failed module.

THE diagnostic log SHALL identify the failed operation.

THE diagnostic log SHALL include the failure timestamp.

THE diagnostic log SHALL include the failure message.

WHERE an extension log is shared across projects, THE diagnostic log SHALL identify the project directory.

THE diagnostic log SHALL exclude credential values.

IF diagnostic logging fails, THEN THE responsible extension SHALL report the logging failure visibly.

## Verification

THE status-line tests SHALL verify the error foreground color for failed modules.

THE status-line tests SHALL verify failure logging at the responsible boundary.

THE status-line tests SHALL verify the provider-specific usage modules.

THE status-line tests SHALL verify the `Cache` share includes `cacheWrite`.

WHEN footer presentation changes, THE verification SHALL include capturing Pi's rendered footer in tmux.

## References

- [Implementation](../../extensions/status-line.ts)
- [DeepSeek pricing](../../extensions/deepseek/pricing.ts)
- [DeepSeek balance](../../extensions/deepseek/balance.ts)
- [Shared usage cache](../../extensions/shared/usage-cache.ts)
- [Shared usage cache tests](../../extensions/shared/usage-cache.test.ts)
- [Unit tests](../../extensions/status-line.test.ts)
- [Lifecycle tests](../../integration/status-line-lifecycle.test.ts)
- [Codex account swap](codex-account-swap.md)
