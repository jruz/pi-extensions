set working-directory := '..'

compiler := 'sandbox --network none --workdir /app/gleam -- gleam'
src := 'type=bind,readonly,src=' + justfile_directory() / 'gleam/boundary'
dst := 'dst=/app/extensions/activity-status'

build:
    {{compiler}} build --warnings-as-errors

check:
    just gleam::build
    {{compiler}} format --check src

format:
    {{compiler}} format src

vitest-run *ARGS:
    just gleam::build
    sandbox \
        --mount "{{src}}/model.ts,{{dst}}/model.ts" \
        --mount "{{src}}/source-model.ts,{{dst}}/source-model.ts" \
        -- pnpm exec vitest run {{ARGS}}

test:
    just gleam::vitest-run
    just ts::oxlint-rules-test
    just bun::test
