set working-directory := '..'

compiler := 'sandbox --network none --workdir /app/gleam -- gleam'

build:
    {{compiler}} build --warnings-as-errors

check:
    just gleam::build
    {{compiler}} format --check src test

format:
    {{compiler}} format src test

test:
    just gleam::build
    sandbox \
        --network none \
        --workdir /app/gleam/build/dev/javascript/activity \
        -- node \
        --input-type=module \
        --eval 'import { main } from "./activity_test.mjs"; main()'
