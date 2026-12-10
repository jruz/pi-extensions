set working-directory := '..'

check:
    sandbox pnpm run \
      --parallel \
      --no-bail \
      '/-check$/'

test:
    just ts::oxlint-rules-test
    just ts::vitest-run

fix:
    just ts::oxlint-fix
    just ts::oxfmt-fix

install:
    sandbox pnpm install \
      --frozen-lockfile \
      --strict-peer-dependencies

outdated:
    sandbox pnpm outdated

upgrade +PACKAGES:
    sandbox pnpm \
      --config.save-exact=true \
      --config.strict-peer-dependencies=true \
      update \
      --latest \
      {{ PACKAGES }}

knip-check:
    sandbox pnpm run knip-check

knip-production-check:
    sandbox pnpm run knip-production-check

oxfmt-check:
    sandbox pnpm run oxfmt-check

oxfmt-fix:
    sandbox pnpm exec oxfmt

oxlint-check:
    sandbox pnpm run oxlint-check

oxlint-fix:
    sandbox pnpm exec oxlint --config .oxlintrc.json --fix .

oxlint-rules-test:
    sandbox node --test .oxlint/base/*.test.ts

tsc-check:
    sandbox pnpm run tsc-check

vitest-run *ARGS:
    sandbox pnpm exec vitest run {{ ARGS }}
