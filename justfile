mod gleam '.just/gleam.just'
mod ts '.just/ts.just'
mod bun '.just/bun.just'
mod tools '.just/tools.just'

import '.just/parallel.just'

setup:
    just gleam::build
    just ts::install
    just git-hooks

check:
    just gleam::check
    just ts::check

fix:
    just gleam::format
    just ts::fix

test:
    just gleam::test
    just parallel \
        ts::test \
        bun::test

extensions-test:
    just gleam::test
    just ts::vitest-run extensions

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
