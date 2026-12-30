# Commands and settings

- [Commands](#commands)
- [Project settings](#project-settings)

## Commands

```
regressly test [files or folders]   run tests (default ./regressly)
    --compare <run.json|ref>  fail only if something got worse than a saved run, or than the same tests at a
                              git branch or commit (e.g. main)
    --out <file>              save the results (always saved to .regressly/last.json)
    --model <p:model>         use one model for every file; repeat it to see several models side by side
    --judge-model <p:model>   grade judge checks with this model
    --max-cost-increase <pct> with --compare, also fail if the same tests cost more than pct% over the baseline
    --max-slower <pct>        with --compare, also fail if the median answer time of the same cases rose over pct%
    --budget <dollars>        stop calling models once this run has spent this much
    --filter <text>           run only the cases (or test files) whose name contains the text (repeat it for several)
    --failed                  run only the cases that failed in the last run
    --watch                   stay open and run again when a test file, a file the tests read, or one of their app-files is saved
    --list                    show the files and cases that would run, without calling a model
                              (with --verbose, the full text each case sends)
    --repeat <n>              run every case n times; a case passes only if every run passes
    --pass-rate <pct>         with --repeat, a case passes when this percent of its runs do
    --no-cache                call the model even for unchanged cases
    --markdown <file>         also write a Markdown summary (PR comment, GitHub job summary)
    --junit <file>            also write a JUnit XML report (GitLab, Jenkins, CircleCI, Azure...)
    --html <file>             also write a one-page HTML report with every case and its full answer
    --env <file>              read API keys from this file, e.g. .env (keys already set win)
    --concurrency <n>         model calls at once (default 4)
    --json / --verbose
regressly compare <before.json> <after.json>   the same limits and report files as test
regressly show [run.json]            read every answer of the last run (or a saved one) in full, for free
    --failed, --filter <text>  only those cases
    --html, --markdown, --junit, --json   write a report of a run after the fact
regressly scan [folders]            list the prompts and tool lists in Python and JS/TS code, prompt files and YAML/JSON files, with the line to paste (--json)
    --untested                only the prompts no test file points at
regressly import <promptfooconfig.yaml>        write test files from a promptfoo config, one per prompt
regressly init                      create regressly/example.yaml and a commented .regressly.yaml
    --prompt <name>           instead write a test file for a prompt scan found: answer_prompt, app/b.py:greet, prompts/reply.md
    --ci                      instead write the GitHub workflow that runs the tests on pull requests
    --agent <name>            also install the instructions for claude, codex or cursor
regressly cache                     show the space saved answers take
regressly cache clear               delete them; --unused <days> only those no run has used for that long
```

**Comparing with a branch.** `--compare main` reads your test files, and the prompt and input files they point to,
as they are on `main` (with `git show`, without touching your working tree), runs them, runs the current ones, and compares. No baseline file to keep up to date.

**Answers that changed and still pass.** Checks can't see everything, so a comparison also counts the cases that pass in both
runs with another answer. `--verbose` shows them, the pull request comment has them folded away, and `--html` has them in full:

```
  support-bot  quality 100 -> 100  1 answer changed
    ✓ refund still passes, with another answer
      before: Hi! Refunds are possible within 30 days. Bring the receipt.
      now:    You can return it within 30 days. Bring the receipt.
```

**New and deleted tests.** A comparison scores the cases both runs have. A new case that fails (say, one you wrote for
a known bug) is listed as "new and failing" and doesn't fail the run, and an easy new one can't hide a drop
elsewhere. Cases that are gone are named too, so a failing test that was deleted instead of fixed doesn't go
unnoticed:

```
  a  quality 100 -> 100  1 removed
    no longer tested (deleted or renamed): two
```

The change that adds your first tests has nothing to compare with yet. Every case counts as new, so that pull request
passes, and the next one is compared with it.

**When the model can't be reached.** A case whose model call failed (a rate limit, an outage) says nothing about your
prompt, so it is listed as "not compared" instead of "broke". The run still fails, because that case wasn't checked;
run it again, and the answers that did arrive come from the cache. Before giving up, regressly retries, and waits as
long as a rate-limited server asks (up to 90 seconds a time). On a free tier, `--concurrency 1` helps too.

**Caching.** Every answer is saved in `.regressly/cache`, keyed by the model, the full prompt and the settings (and the
server, if you set `OPENAI_BASE_URL` or `OLLAMA_HOST`). A case
whose prompt didn't change is not sent again, so the `main` side of `--compare main` is usually free after the first
run. Reports still show what a run costs without the cache, so cost comparisons stay fair. `.regressly/` gets its own
`.gitignore` that keeps the cache out of git. `regressly cache` shows the space it takes, and
`regressly cache clear --unused 30` deletes the answers no run has used for 30 days (without `--unused`, all of them).

**Cost jumps.** A longer prompt or a chattier model can keep every answer right and still double the bill.
`--max-cost-increase 20` (or `max-cost-increase: 20` in `.regressly.yaml`) makes the comparison fail when the same
tests cost more than 20% above the baseline, and says by how much. Only cases in both runs count, so adding a
test is never a cost jump. It needs prices: Claude models, `ollama:` (free) and models priced in
`.regressly.yaml`.

**A spending limit.** `--budget 0.50` (or `budget: 0.50` in `.regressly.yaml`) stops calling models once a run has paid
$0.50, both sides of `--compare main` and the judge's calls included. Saved answers cost nothing. The cases left over are
reported as not run and the run fails, but every answer already paid for is saved, so running again goes on from there.
Calls already on their way still finish, so a run can end a few answers over the limit; `--concurrency 1` keeps that to
one. It needs prices: a model without one is refused before any call.

**Slower answers.** A new tool call, more retrieved context or a bigger model can make every answer right and slow.
Every comparison shows the median answer time of the cases both runs share, before and after. `--max-slower 50`
(or `max-slower: 50` in `.regressly.yaml`) also makes it fail when that median rose more than 50%. API response
times vary from run to run, so keep the limit loose, and add `--no-cache`: a saved answer keeps the time of the call
that made it. Cases that couldn't reach the model don't count, and the echo model (0 ms) never fails it.

**Reading the answers.** `--html report.html` writes one page you can open anywhere or keep as a CI artifact: the
totals, why a comparison failed, a row per test file, then every case with its checks and the model's full answer.
Failing cases come first and start unfolded; cases that broke since the baseline are marked and show the answer from
when they passed, too. The terminal and the pull request comment show both answers in short, cut to where they differ. The page has no
scripts and loads nothing from the web, and everything from answers and test files is escaped.

**One case at a time.** While fixing a case, `--filter refund` reruns only the cases (or test files) whose name
contains "refund", and compares them with the same cases of the baseline, so the cases you skipped don't count as
removed:

```
$ regressly test --filter opening --compare .regressly/baseline.json

  example   ✓ 1/1     quality 100  echo

  Quality  100/100   Cases 1/1 passed
  Filter   only cases matching "opening"

Compared with .regressly/baseline.json
  Quality  100 -> 100  ±0

  example  quality 100 -> 100  no change

No regressions.
```

`--failed` does the same with the cases that failed in the last run, so while fixing several you rerun only what is left.
After each fix the list gets shorter, until it says no case failed.

`--watch` stays open while you work and runs again each time you save a test file, a file the tests read their prompts
from, or one of their [`app-files`](models.md#your-whole-app). Cases that didn't change cost nothing, and `--budget 0.50` is then the limit for the whole session.

Run the whole suite before you call the change done. A run of only some cases can't be saved with `--out`, since a baseline
should hold every case.

**See before you spend.** `--list` loads every test file, checks every case has the vars its prompt needs, and
shows what a run would cover, without a single model call:

```
$ regressly test --list
regressly/example.yaml  example  echo
  refund policy  3 checks
  opening hours  3 checks
regressly/sentiment.yaml  sentiment  echo
  happy customer  1 check
  mixed review    1 check
  late order      1 check

5 cases in 2 files. Nothing was run.
```

With a real model, a last line says what a run would pay for: how many answers are already saved, and about how much
text the model would read in the calls that are left.

```
anthropic:claude-haiku-5-5: 3 of 5 answers are saved and free. 2 calls to make, about 900 tokens to read ($0.00009) plus what the model writes.
```

The tokens are an estimate (each model counts them its own way), and nobody knows beforehand how much a model will write.

It works with `--filter`, `--model`, `--repeat` and `--no-cache`, and `--json` prints the same for scripts and agents.

Add `--verbose` to read what a case really sends: the system prompt from your code, the chat so far and the question,
with every placeholder filled in and nothing cut.

```
$ regressly test --list --verbose --filter "opening"
regressly/example.yaml  example  echo
  opening hours  3 checks
    system
      You are the support assistant for Acme. Answer in under 60 words.
    user
      Customer question: When are you open?
    checks
      max-words 60
      not-contains "As an AI"
      regex /open|hours/i

1 case matching "opening" in 1 file. Nothing was run.
```

**Flaky answers.** A case that passes once can still fail one time in three. `--repeat 5 --no-cache` runs each case
five times and lists the ones that passed some runs and failed others.

A case fails when any run fails. Where one slip in five is fine, say so: `--repeat 5 --pass-rate 80` passes a case that
passes 4 of its 5 runs, and still lists it as flaky. `pass-rate: 80` in `.regressly.yaml` sets it for every run with `--repeat`.

Exit codes: `0` all good, `1` a case failed (or, with `--compare`, something got worse), `2` the run couldn't start.

## Project settings

A `.regressly.yaml` next to your `package.json` sets defaults for everyone who runs the tests: you, your agent and
CI. Flags on the command line win over it.

```yaml
model: anthropic:claude-haiku-5-5        # for test files that name no model
judge-model: anthropic:claude-haiku-5-5  # for judge checks in files that name none
concurrency: 8
tests: [prompts/tests]                   # where the test files are (default: ./regressly)
max-cost-increase: 20                    # with --compare, fail if the same tests cost 20% more
max-slower: 50                           # with --compare, fail if the median answer got 50% slower
pass-rate: 80                            # with --repeat, a case passes when 80% of its runs do
budget: 0.50                             # stop calling models once a run has spent this many US dollars
env: .env                                # read API keys from this file, when it exists
prices:                                  # US dollars per million tokens
  openai:<model>: { input: 1, output: 4 }    # copy the numbers from your provider's pricing page
```
