# In CI

On GitHub, use the action. On every pull request it runs your tests against the branch the PR merges into, fails
only if an answer got worse, and posts the results as one comment that it updates on each push. `regressly init --ci` writes the
workflow for your project: with the files your tests read their prompts from (also ones those import) under `paths`, and the
secrets your models need. Run it again when a test points at a new file.

```yaml
# .github/workflows/prompts.yml
on:
  pull_request:
    paths: ["regressly/**", "src/prompts/**"]   # only when prompts or their tests change
permissions:
  contents: read
  pull-requests: write                          # to post the comment
jobs:
  prompts:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - uses: actions/cache@v4                  # reuse answers between runs, so unchanged cases are free
        with:
          path: .regressly/cache
          key: regressly-${{ github.head_ref }}-${{ github.sha }}
          restore-keys: regressly-
      - uses: TejasSinha12/regressly@main
        id: regressly
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

| Input | Default | |
|---|---|---|
| `compare` | the PR's target branch | a git ref or a saved run file; `none` to only run the tests |
| `tests` | `.regressly.yaml`, then `./regressly` | test files or folders, separated by spaces |
| `args` | | more options, e.g. `--repeat 3` |
| `comment` | `true` | post the results on the pull request |
| `working-directory` | `.` | for a project in a subfolder |

Outputs: `quality`, `passed`, `total`, and `report`, the path of the HTML report. To keep it, add a step after the
action:

```yaml
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: regressly-report
          path: ${{ steps.regressly.outputs.report }}
```

The results also go to the job's summary page, which is where they end up
for pull requests from forks (their token can't comment).

Other CI systems run the CLI directly. `--junit` writes the JUnit XML report most of them can show as test
results: each test file is a suite, each case a test, with the failing checks and the answer. Failures the baseline
had too are marked as known, since they don't fail the run. On GitLab:

```yaml
# .gitlab-ci.yml
prompts:
  image: node:22
  script:
    - git fetch origin main
    - npx github:TejasSinha12/regressly test --compare origin/main --junit regressly.xml
  artifacts:
    when: always
    reports:
      junit: regressly.xml
```

Every run against a real model costs money, so run it on pull requests that touch prompts rather than on every
push.
