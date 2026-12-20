# Pi Extensions

Global Pi extensions, loaded explicitly from `~/dev/projects/agent-config/pi/settings.json`.

- Keep `agent-hooks.ts` before `context-handoff.ts` in the configured loading order.
- `pi-debug` adds `chat-preview.ts` to normal startup.
- `pi-no-hooks` loads only `status-line.ts`, excluding built-in extensions.
- Shell aliases live in the dotfiles repository's Nushell and Zsh alias files.

## Layout

- `extensions/` — extensions loaded by Pi and their unit tests
- `integration/` — integration tests and fixtures
- `specs/` — feature requirements, diagrams, and HTML previews
- `scripts/` — repository scripts
- `~/.local/state/pi/log/` — extension logs
- `~/.pi/agent/agent-config-hooks` — shared hooks used by `extensions/agent-hooks.ts`

## Runtimes

- Extensions run on Node and use Vitest for tests.
- `engines` in `package.json` pins the runtime versions.
- Scripts run on Bun.
- pnpm is the only package manager.

## Subprocesses

- Use `lib/subprocess.ts` for subprocesses launched by extensions.
- Consume piped output concurrently with execution.
- Preserve diagnostics in failure results or logs inside the Pi TUI.
- Forward diagnostics to stderr only outside the Pi TUI.
- Keep stdout reserved for protocol output.
- `no-restricted-imports` enforces the extension boundary in `.oxlintrc.json`.
- Regression coverage lives in `integration/subprocess.test.ts`.

## Tool cards

- Use `registerCardTool` from `extensions/pi/shared/tool-card.ts` for extension tools.
- Use `registerCardNotice` for notices that wake the agent.
- Use `registerCardPreview` for transcript previews.
- Provide a semantic state, a short status label, and plain-text details.
- Leave circles, colors, indentation, and wrapping to the shared renderer.
- Keep the collapsed card useful.
- Keep omitted details available on Ctrl+O.
- Show an expansion hint when details are omitted.
- Keep model-facing content separate from display data.

## Status-line verification

Visually verify changes to `extensions/status-line.ts` with Pi in tmux:

```bash
tmux new-session -d -s pi-check -c /tmp/test-project 'pi --no-session --offline --no-tools --extension /path/to/status-line.ts'
sleep 2
tmux capture-pane -p -t pi-check
tmux kill-session -t pi-check
```

Check the captured footer, not only unit tests.

## Tools report

- `just tools-report` — rank tool errors across saved Pi sessions
- `just tools-report cv --latest` — inspect the newest session for a project
- Add `--json` for structured output with file and line references.

## Recipes

- `just setup` — install dependencies and enable git hooks
- `just check` — run checks
- `just fix` — format and fix files
- `just test` — run tests
- `just mermaid-preview` — serve diagrams and HTML previews from `specs/`
