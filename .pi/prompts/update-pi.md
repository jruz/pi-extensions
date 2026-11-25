---
description: Review, test, and update Pi across extensions and dotfiles
---

Coordinate a Pi update from this repository. Do not update the installed Pi until extension compatibility checks pass.

## Identify the target

- Read the `@earendil-works/*` pins in `package.json`.
- Read the installed `pi --version`.
- Read the Pi input in `~/dev/dotfiles/home/.config/home-manager/flake.nix`.
- Inspect both working trees without stashing, reverting, or overwriting unrelated changes.
- Query the latest stable release with `sandbox pnpm view @earendil-works/pi-coding-agent version`.
- Report that no update is needed if the dependency pins, installed version, and dotfiles input already match.

## Verify compatibility

- Read `packages/coding-agent/CHANGELOG.md` on GitHub for each release after the oldest current version through the target.
- Compare relevant changes against `extensions/`.
- Report breaking changes, deprecated APIs in use, and new APIs that could simplify extensions.
- Read the relevant target-release API docs before making compatibility changes.
- Discuss blockers before proceeding.
- Pin `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, and `@earendil-works/pi-tui` to the exact target with `sandbox pnpm add --save-dev --save-exact`.
- `just check test` verifies compatibility before installation.
- Fix compatibility failures only.
- Report unrelated failures without hiding them.
- Do not proceed while checks fail.

## Update dotfiles

- Read the dotfiles instructions and update recipes.
- Recheck the latest release before installation.
- Stop and review again if that release differs from the tested target.
- Check whether unrelated Home Manager changes are already applied.
- Ask before activating unrelated changes if their activation status is unclear.
- `just pi-update` runs from `~/dev/dotfiles` using that repository's development shell and sandbox.
- Allow at least 20 minutes for Nix builds.
- Confirm that the Pi input and installed `pi --version` match the tested target.
- Use the documented dotfiles apply recipe if the update skips activation and the installed version is older.
- After an interruption following pinning, inspect the logs and installed version before using the documented apply recipe to finish.
- Check both activation logs and exit status.
- Report build and activation failures clearly.
- Report unrelated service failures separately.

## Report the result

- Summarize compatibility changes, check results, and the installed version.
- Tell the user to restart Pi after an installed update.
- Propose useful API adoption opportunities as phases in `PLAN.md` using the plan-md skill.
- Discuss proposed phases before implementing them.
- State when there are no worthwhile opportunities instead of adding phases.
- Do not commit unless asked.
