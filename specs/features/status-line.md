# Status line

## Overview

The footer displays session status. Failure presentation applies to every module, including account status supplied by another extension.

## Provider modules

THE footer SHALL render plan-window modules for Codex and Claude.

WHEN the active provider is Anthropic, THE footer SHALL use Pi's Anthropic OAuth credential to fetch Claude usage.

THE Claude windows SHALL show remaining quota and reset time.

IF Claude subscription usage does not apply or a window is missing, THEN THE footer SHALL show that window as unavailable.

THE plan-window modules SHALL be labelled `5h` and `7d`.

THE footer SHALL render `Spent` and `Balance` modules for the DeepSeek provider.

THE `Spent` module SHALL sum `usage.cost.total` across the session's DeepSeek assistant messages.

THE `Spent` module SHALL double a message's cost when its timestamp falls in a DeepSeek peak window.

WHILE the current time falls in a DeepSeek peak window, THE `Spent` value SHALL render in the theme's `warning` foreground color.

THE spend estimate SHALL use 01:00-04:00 and 06:00-10:00 UTC on weekdays as peak windows.

The estimate does not account for DeepSeek's Chinese public holiday exceptions.

THE `Balance` module SHALL request `GET /user/balance`.

THE `Balance` module SHALL cache the response in memory for 60 seconds within the current session.

THE `Balance` module SHALL reuse a response only for the same resolved credential and endpoint.

WHEN model selection switches to DeepSeek, THE footer SHALL refresh the balance immediately.

THE `Balance` module SHALL prefix the reported total with the symbol for the reported currency.

IF the balance response reports `is_available` as false, THEN THE `Balance` module SHALL display `unavailable` in the error color.

THE `Cache` module SHALL render for every provider.

THE `Cache` share SHALL be `cacheRead` divided by the sum of `input`, `cacheRead`, and `cacheWrite`.

THE `Model` module SHALL omit the `deepseek-` prefix from DeepSeek model ids.

THE `Model` module SHALL render the `luna` and `flash` suffixes in the theme's `accent` color.

THE `Model` module SHALL render the `sol` suffix in the theme's `warning` color.

THE `Model` module SHALL display `opus-5-5` for `anthropic/claude-opus-5-5`.

THE `Account` module SHALL show `Codex/<account>` for Codex sessions.

THE `Account` module SHALL show `Claude` for Anthropic sessions.

THE `Account` module SHALL show `DeepSeek` for DeepSeek sessions.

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
- [Unit tests](../../tests/status-line.test.ts)
- [Lifecycle tests](../../tests/status-line-lifecycle.test.ts)
- [Codex account swap](codex-account-swap.md)
