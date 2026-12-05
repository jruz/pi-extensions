# Status line

## Overview

The footer displays session status. Failure presentation applies to every module, including account status supplied by another extension.

## Provider modules

THE footer SHALL render plan-window modules for Codex and Claude.

WHEN the active provider is Anthropic, THE footer SHALL use Pi's Anthropic OAuth credential to fetch Claude usage.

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

THE `Balance` module SHALL request `GET /user/balance`.

WHEN model selection switches to DeepSeek, THE footer SHALL refresh the balance immediately.

THE `Balance` module SHALL prefix the reported total with the symbol for the reported currency.

IF the balance response reports `is_available` as false, THEN THE `Balance` module SHALL display `unavailable` in the error color.

## Shared usage cache

THE `5h`, `7d`, and `Balance` modules SHALL read provider responses through one cache shared by every Pi process.

THE shared cache SHALL keep a separate entry for each provider, credential, and endpoint.

THE shared cache SHALL reuse a response for 30 seconds.

WHILE another process refreshes an entry, THE footer SHALL wait for that refresh instead of sending its own request.

WHEN a provider responds with HTTP 429 and a `Retry-After` header, THE shared cache SHALL suspend requests for that entry in every process until the indicated time.

WHILE requests are suspended by a rate limit, THE footer SHALL keep rendering the last cached response.

IF a rate-limited entry has no cached response, THEN THE module SHALL display `err`.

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
