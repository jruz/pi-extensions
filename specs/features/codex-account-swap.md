# Codex account swap

## Overview

Account swapping replaces the active Codex credentials without changing the conversation or model namespace. Account status follows the [status-line failure conventions](status-line.md).

## Account names

THE extension SHALL derive account names from the keys inside `auth.json`'s `codex-account-swap` object.

THE extension SHALL accept exactly two configured accounts.

THE extension SHALL require `type: "oauth"`, `access`, `refresh`, `expires`, and `accountId` in each saved credential.

THE extension SHALL read the active credential from the `openai-codex` entry.

THE extension SHALL treat `account-1` and `account-2` as example names rather than required names.

THE command completion SHALL suggest the configured account names.

THE account status SHALL display the configured name matching the active account ID.

IF the saved accounts identify the same account ID, THEN THE extension SHALL reject the configuration clearly.

IF the active login matches neither saved account, THEN THE extension SHALL reject the configuration clearly.

## Swapping

THE extension SHALL expose `/codex-account-swap` as the toggle command.

THE extension SHALL accept `/codex-account-swap <name>` for explicit selection.

WHEN the toggle command runs while idle, THE extension SHALL select the other configured account.

WHEN a configured name is supplied while idle, THE extension SHALL select that account.

WHEN a swap begins, THE extension SHALL preserve the latest active credentials in the matching named entry before replacing them.

THE swap SHALL hold Pi's auth-file lock while updating credentials.

THE swap SHALL replace `auth.json` atomically.

THE swap SHALL write the replacement with owner-only access.

THE swap SHALL preserve unrelated auth-file entries.

THE swap SHALL preserve the conversation history.

THE swap SHALL preserve the selected model.

WHEN a swap succeeds, THE footer SHALL invalidate the previous quota reading.

WHEN account selection succeeds, THE extension SHALL display `Codex account swapped: <previous> -> <selected>` using the warning color.

THE displayed previous account SHALL come from the locked credential swap.

WHEN account selection succeeds, THE extension SHALL send exactly one `continue` user message to resume the agent.

WHEN account selection fails, THE extension SHALL NOT send a continuation message.

## Failure reporting

IF account-status reading fails, THEN THE extension SHALL expose `err` to the footer.

WHEN account-status reading fails, THE extension SHALL log the operation as `read`.

WHEN credential swapping fails, THE extension SHALL log the operation as `swap`.

THE account failure log SHALL include the project directory.

## References

- [Implementation](../../extensions/codex-account-swap.ts)
- [Storage](../../extensions/codex-account-swap/storage.ts)
- [Tests](../../integration/codex-account-swap.test.ts)
