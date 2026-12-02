# regressly

**Regression tests for prompts and LLM apps.** Change a prompt, switch models, or tweak the code that builds a
prompt, and regressly tells you which answers got worse before your users do.

Your coding agent (Claude Code, Cursor, Codex) can write the tests for you: it finds the prompts in your code, writes
cases from real inputs in your repo, saves a baseline, and checks every change against it.

```
$ npx regressly test --compare .regressly/baseline.json

  example   ✗ 1/2     quality  83  echo
    ✗ refund policy
      - answer does not contain "30 days"

  Quality  83/100   Cases 1/2 passed

Compared with .regressly/baseline.json
  Quality  100 -> 83  -17

  example  quality 100 -> 83  1 broke
    ✗ refund policy passed before, fails now

Quality dropped. Failing.
```

*(Real output from `regressly init`'s example after editing one question, run with the free `echo` model.)*

## Why

Prompts break quietly. You shorten a system prompt to save tokens and the bot stops mentioning the refund window.
You move to a cheaper model and JSON output starts arriving wrapped in prose. Nothing crashes, so nothing tells you.

regressly is the test suite for that:

- **Plain YAML test files** next to your code: the prompt, some inputs, and what every good answer must do.
- **Fast exact checks**: contains, not-contains, regex, valid JSON with the keys your code reads, word limits.
- **AI-judged checks** for what exact checks can't see: `judge: never promises a refund after 30 days`.
- **A baseline, not a pass mark.** `--compare main` fails only when something that passed on `main` now fails, or
  quality drops. Known problems never block an unrelated change.
- **Pay once per answer.** Unchanged cases are cached, so rerunning the suite after a one-line prompt edit only
  calls the model for the cases that edit touched.
- **Cost and speed** on every run, so "the cheaper model saved 40% but broke two cases" is one command.
- **Any model**: Claude, OpenAI, local models through Ollama, or anything OpenAI-compatible.
- **Your agent writes the tests.** The included skill teaches Claude Code, Cursor and Codex how.

## Quick start

```bash
npx github:TejasSinha12/regressly init      # creates regressly/example.yaml
npx github:TejasSinha12/regressly test      # runs it (free: the example uses the echo model)
```

Node 20 or newer. (An npm release is coming; until then the GitHub address works with `npx`.)

## A test file

```yaml
# regressly/support-bot.yaml
model: anthropic:claude-opus-5-5
system: You are the support assistant for Acme. Answer in under 60 words.
prompt: "Customer question: {{question}}"

expect:                    # every case must pass these
  - max-words: 60
  - not-contains: As an AI

cases:
  - name: refund policy
    vars: { question: Can I get a refund? }
    expect:
      - icontains: 30 days

  - name: order lookup needs an order number
    vars: { question: Where is my order? }
    expect:
      - regex: /order (number|id)/i
```

| Check | Passes when the answer |
|---|---|
| `contains: text` / `icontains: text` | includes the text (`icontains` ignores case) |
| `not-contains: text` | doesn't include the text |
| `equals: text` | is exactly the text (surrounding spaces ignored) |
| `regex: /pattern/flags` | matches the pattern |
| `max-words: n` / `min-words: n` | has at most / at least n words |
| `json: true` / `json: [keys]` | is valid JSON (a \`\`\`json fence is fine), with these keys |
| `judge: rule in words` | follows the rule, as graded by `judge-model` |

### Judge checks

```yaml
judge-model: anthropic:claude-haiku-5-5   # grades the judge checks (default: the file's own model)
cases:
  - name: angry customer
    vars: { question: This is the third time my order is late!! }
    expect:
      - judge: apologises and offers a concrete next step
      - judge: does not promise compensation
```

The judge model reads the rule, the question and the answer, and replies PASS or FAIL with one sentence why. That
sentence is the failure reason in the report. Each judge check is one more model call, so prefer exact checks where
they work. The judge stays the same when you try another model with `--model`, so scores stay comparable.

Other settings: `max-tokens` (default 16000), `effort` for Claude (`low` to `max`), and `temperature` for
OpenAI-compatible models (default 0). A refused or cut-off answer fails its case with that reason.

## Models

| Write | Uses | Needs |
|---|---|---|
| `anthropic:claude-opus-5-5` | Claude, through Anthropic's official SDK | `ANTHROPIC_API_KEY` |
| `openai:<model>` | OpenAI, or any compatible server | `OPENAI_API_KEY`, optional `OPENAI_BASE_URL` |
| `ollama:llama3.2` | a local Ollama | Ollama running (`OLLAMA_HOST` if not on 127.0.0.1:11434) |
| `echo` | no model: returns the prompt | nothing; free, for checking test files |

`--model` overrides every file's model, which is how you compare models:

```bash
npx regressly test --model anthropic:claude-haiku-5-5 --compare .regressly/baseline.json
```

Cost is reported for Claude models from Anthropic's published prices. Other providers report tokens.

## Commands

```
regressly test [files or folders]   run tests (default ./regressly)
    --compare <run.json|ref>  fail only if something got worse than a saved run, or than the same tests at a
                              git branch or commit (e.g. main)
    --out <file>              save the results (always saved to .regressly/last.json)
    --model <p:model>         use one model for every file
    --judge-model <p:model>   grade judge checks with this model
    --repeat <n>              run every case n times; a case passes only if every run passes
    --no-cache                call the model even for unchanged cases
    --markdown <file>         also write a Markdown summary (PR comment, GitHub job summary)
    --concurrency <n>         model calls at once (default 4)
    --json / --verbose
regressly compare <before.json> <after.json>
regressly init
```

**Comparing with a branch.** `--compare main` reads your test files as they are on `main` (with `git show`, without
touching your working tree), runs them, runs the current ones, and compares. No baseline file to keep up to date.

**Caching.** Every answer is saved in `.regressly/cache`, keyed by the model, the full prompt and the settings. A case
whose prompt didn't change is not sent again, so the `main` side of `--compare main` is usually free after the first
run. Reports still show what a run costs without the cache, so cost comparisons stay fair. `.regressly/` gets its own
`.gitignore` that keeps the cache out of git.

**Flaky answers.** A case that passes once can still fail one time in three. `--repeat 5 --no-cache` runs each case
five times and lists the ones that passed some runs and failed others.

Exit codes: `0` all good, `1` a case failed (or, with `--compare`, something got worse), `2` the run couldn't start.

## Let your agent write the tests

| Agent | Install |
|---|---|
| Claude Code | copy `skills/regressly` into `.claude/skills/` (project) or `~/.claude/skills/` |
| Codex and other AGENTS.md agents | add `agents/AGENTS.md` to your project's `AGENTS.md` |
| Cursor | copy `agents/cursor/regressly.mdc` into `.cursor/rules/` |

Then ask: *"Add regression tests for the prompts in this app."* The agent finds each LLM call, writes a test file
with real inputs from your repo, runs it, and saves a baseline. Later, *"Shorten the system prompt"* comes with a
check that nothing broke.

## In CI

```yaml
on:
  pull_request:
    paths: ["regressly/**", "src/prompts/**"]   # only when prompts or their tests change
jobs:
  prompts:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }                # so main is there to compare with
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npx github:TejasSinha12/regressly test --compare origin/main --markdown "$GITHUB_STEP_SUMMARY"
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

The job fails only if the pull request made an answer worse, and the run's summary page shows which cases broke and
why. Every run against a real model costs money, so run it on pull requests that touch prompts rather than on every
push. To keep the cache between CI runs, cache the `.regressly/cache` folder with `actions/cache`.

## Roadmap

- More checks: language, similar-to a reference answer, JSON schema
- Cost for OpenAI models, from a price table you can extend
- Reading prompts straight from your code, so test files never drift from the app

Ideas and bug reports are welcome in [issues](https://github.com/TejasSinha12/regressly/issues).

## License

MIT
