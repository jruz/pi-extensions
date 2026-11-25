mod ts '.just/ts.justfile'
mod bun '.just/bun.justfile'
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

mermaid-preview:
    sandbox bun scripts/mermaid-preview.ts
