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
      before: Customer question: Can I get a refund within 30 days?
      now:    Customer question: Can I get a refund on a lamp?

Quality dropped. Failing.
```

*(Real output from `regressly init`'s example after editing one question, run with the free `echo` model.)*

## Why

Prompts break quietly. You shorten a system prompt to save tokens and the bot stops mentioning the refund window.
You move to a cheaper model and JSON output starts arriving wrapped in prose. Nothing crashes, so nothing tells you.

regressly is the test suite for that:

- **Plain YAML test files** next to your code: the prompt, some inputs, and what every good answer must do.
- **Tests the prompt and tools your app really sends.** Point a test at `prompts/summarize.md`, at a prompt string
  in your Python or TypeScript code, or at your `tool()` + zod, `@tool` or Pydantic tool definitions, instead of
  copying them, so the test can't drift from the app. `regressly scan` finds them and prints the line to paste.
- **Fast exact checks**: contains, not-contains, regex, valid JSON with the keys your code reads, word limits.
- **Tool calls**: check that an agent picks the right tool with the right arguments, and never calls the ones it
  mustn't (`no-tool-call: refund_order`). With `mock-tools:` it runs an agent's whole loop on results you write, up to the answer.
- **AI-judged checks** for what exact checks can't see: `judge: never promises a refund after 30 days`.
- **A baseline, not a pass mark.** `--compare main` fails only when something that passed on `main` now fails, or
  quality drops. Known problems never block an unrelated change.
- **Pay once per answer.** Unchanged cases are cached, so rerunning the suite after a one-line prompt edit only
  calls the model for the cases that edit touched.
- **Cost and speed** on every run, so "the cheaper model saved 40% but broke two cases" is one command.
- **Any model**: Claude, OpenAI, Gemini, Groq, Mistral, DeepSeek, xAI, Together AI, OpenRouter, local models through Ollama, or anything OpenAI-compatible.
- **Your agent writes the tests.** The included skill teaches Claude Code, Cursor and Codex how.

## Quick start

```bash
npx github:TejasSinha12/regressly init      # creates regressly/example.yaml and a commented .regressly.yaml
npx github:TejasSinha12/regressly test      # runs it (free: the example uses the echo model)
```

In your own app, start from a prompt it already has:

```bash
npx github:TejasSinha12/regressly scan                          # lists the prompts in the code
npx github:TejasSinha12/regressly init --prompt answer_prompt   # writes a test file for one, with every var it needs
```

To watch it work first, `scripts/demo.sh` in a clone runs a one-minute demo on the echo model (no API key): it saves
a baseline, rewords a question, and shows regressly catching the case that broke.

Node 20.12 or newer. (An npm release is coming; until then the GitHub address works with `npx`.)

To keep it in your project, so everyone on the team and CI runs the same version, add it as a dev dependency
straight from GitHub. npm builds it on install:

```bash
npm install -D github:TejasSinha12/regressly        # or pin a commit: github:TejasSinha12/regressly#<commit>
npx regressly test                                 # now runs the installed copy
```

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

The prompt can stay where your app keeps it: `prompt: { file: ../app/prompts.py, name: answer_prompt }`. Then the test always
sends what the app sends.

Some of the [checks](docs/checks.md), all free but the last:

| To check that the answer | Write |
|---|---|
| says or never says something | `icontains: 30 days`, `not-icontains: [as an ai]`, `regex: /order (number\|id)/i` |
| makes up no numbers or links | `no-new: [numbers, links]` |
| fits where it is shown | `max-chars: 160`, `no-markdown: true`, `language: es` |
| is JSON your code can read | `json-schema: { file: ../app/models.py, name: Ticket }` |
| is the right label | `one-of: [billing, bug, other]` |
| came with the right tool call | `tool-call: { name: get_order, args: { id: "123" } }` |
| holds up when the chat goes on | `then: [{ user: Make it three., expect: [{ contains: $18 }] }]` |
| follows a rule in words | `judge: never promises a refund after 30 days` |

## Everyday commands

```bash
npx regressly test --compare main        # did this branch make any answer worse?
npx regressly test --failed              # after a fix, only what failed
npx regressly show --failed              # read those answers in full, without a model call
npx regressly test --list                # what a run would call and cost, before you pay for it
npx regressly test --model anthropic:claude-haiku-5-5 --model anthropic:claude-sonnet-5-5   # side by side
```

On GitHub, `npx regressly init --ci` writes a workflow that runs the tests on pull requests and posts what changed as a comment.

## Documentation

| | |
|---|---|
| [Test files](docs/test-files.md) | prompts from files and code, cases from a CSV, chats, images and PDFs, tool calls, editor autocomplete |
| [Checks](docs/checks.md) | every check, structured answers, judges, your own scripts |
| [Models](docs/models.md) | providers and their keys, comparing models, testing your whole app |
| [Commands and settings](docs/commands.md) | every option, comparing with a branch, the cache, budgets, flaky answers, `.regressly.yaml` |
| [In CI](docs/ci.md) | the GitHub Action, GitLab and others |
| [Tools in your code](docs/tools.md) | how tool definitions are read from Python and JS/TS, and what is refused |
| [Examples](examples) | small projects you can run |

## Let your agent write the tests

```bash
npx github:TejasSinha12/regressly init --agent claude      # or codex, cursor; several with commas
```

| Agent | What it writes |
|---|---|
| `claude` (Claude Code) | the skill, in `.claude/skills/regressly/` |
| `codex` (and other agents that read AGENTS.md) | a marked section in your project's `AGENTS.md`; the rest of the file is untouched |
| `cursor` | a rule, in `.cursor/rules/regressly.mdc` |

Run it again after updating regressly to update the instructions.

Then ask: *"Add regression tests for the prompts in this app."* The agent starts from `regressly scan`, writes a test file
with real inputs from your repo, runs it, and saves a baseline. Later, *"Shorten the system prompt"* comes with a
check that nothing broke.

## How it compares

[promptfoo](https://github.com/promptfoo/promptfoo) and [DeepEval](https://github.com/confident-ai/deepeval) are
bigger, more mature eval frameworks with many more providers and metrics. If you need those, use them.

Coming from promptfoo, `regressly import promptfooconfig.yaml` writes a test file for each of its prompts: the prompts are read
from where they are, tests from the YAML and from CSV files become cases, and assertions the checks with the same meaning
(`icontains-any`, `is-json`, `llm-rubric`, `latency` and so on). What can't be turned into a check, such as Python assertions
(rewrite those as [`run:` scripts](docs/checks.md#your-own-checks)), is listed when it runs and at the top of each file. A case that loses its only assertion gets a check that fails until you
write one, so nothing passes by accident.

regressly is narrower on purpose. It is one small CLI with no account or server, and it is built around three
choices:

- **Your coding agent writes and keeps up the tests.** The skill, AGENTS.md and Cursor rule in this repo teach it
  how: find the prompts, write cases from real inputs, save a baseline, and update the tests when the app changes.
- **Tests read the app's own prompts and tools** from its files and code, so there's no second copy to keep in sync.
- **A baseline, not a pass mark.** A change fails only when it makes something worse than before, so a suite with
  known failures still guards every pull request.

## Roadmap

- An npm release (until then, install from GitHub as shown above)
- More examples on real open-source LLM apps

Ideas and bug reports are welcome in [issues](https://github.com/TejasSinha12/regressly/issues).

## License

MIT
