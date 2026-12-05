mod ts '.just/ts.just'
mod bun '.just/bun.just'
mod tools '.just/tools.just'

setup:
    just ts::install
    git config core.hooksPath .githooks

check:
    just ts::check

fix:
    just ts::fix

test:
    just ts::test
    just bun::test
    just node-test

node-test:
    sandbox pnpm exec vitest run

background-test NODE:
    "{{ NODE }}" scripts/background-test.ts

[positional-arguments]
tools-report *ARGS:
    #!/usr/bin/env nu
    let sessions = "/home/jruz/.pi/agent/sessions"
    let args = ("{{ ARGS }}" | split row ' ' | where { |arg| $arg != "" })
    (^sandbox --network none
        --mount $"type=bind,src=($sessions),dst=($sessions),readonly"
        -- bun scripts/tools-report.ts ...$args)

mermaid-preview:
    nu scripts/mermaid-preview.nu

git-hooks:
    git config --local core.hooksPath .githooks
