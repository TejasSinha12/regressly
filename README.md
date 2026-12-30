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
  mustn't (`no-tool-call: refund_order`).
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

| Check | Passes when the answer |
|---|---|
| `contains: text` / `icontains: text` | includes the text (`icontains` ignores case) |
| `not-contains: text` / `not-contains: [a, b]` | includes none of them (`not-icontains` ignores case; the failure names each one found) |
| `contains-all: [a, b]` | includes every one of them (`icontains-all` ignores case; the failure names the missing ones) |
| `contains-any: [a, b]` | includes at least one of them (`icontains-any` ignores case) |
| `equals: text` | is exactly the text (surrounding spaces ignored) |
| `one-of: [a, b, c]` | is exactly one of these labels (ignores case, quotes and a final period) |
| `starts-with: text` / `starts-with: [a, b]` | begins with the text (or one of them) |
| `regex: /pattern/flags` | matches the pattern |
| `not-regex: /pattern/flags` | doesn't match it anywhere (the failure shows the line that did) |
| `max-sentences: n` / `min-sentences: n` | has at most / at least n sentences; a list item or a heading counts as one, and "Dr." or "e.g." ends none |
| `max-words: n` / `min-words: n` | has at most / at least n words |
| `max-chars: n` / `min-chars: n` | has at most / at least n characters (an emoji counts as one) |
| `json: true` / `json: [keys]` | is valid JSON (a \`\`\`json fence is fine), with these keys |
| `json-schema: {schema}` | is JSON that fits the schema |
| `json-field: { path, equals: value }` | is JSON whose field at `path` (`ticket.tags[0]`) has that value; also `one-of`, `contains`, `icontains`, `regex`, `min` / `max`, or only a `path` to check it exists. `items[*].price` checks every item, `items[-1]` the last one |
| `language: es` / `language: [hi, en]` | is written in that language (31 languages, no model call) |
| `similar-to: text` / `similar-to: { text, threshold }` | shares enough words with a known good answer (default 0.6) |
| `max-ms: n` | came back within n milliseconds |
| `max-cost: dollars` | cost at most this much (needs a known price; the echo model is free) |
| `tool-call: name` / `tool-call: { name, args, times }` | came with a call to that tool (with these arguments, exact or loose; exactly so many times); needs `tools:`, see [Tool calls](#tool-calls) |
| `no-tool-call: true` / `no-tool-call: [names]` | came with no tool call (or none to these tools) |
| `no-new: [numbers, links, emails]` | has no number, link or email address the model wasn't sent, see [below](#made-up-numbers-and-links) |
| `links-to: acme.com` / `links-to: [acme.com, github.com/acme]` | links only to these sites, their subdomains, or pages under that path (no link at all is fine) |
| `no-markdown: true` | is plain text, for SMS, email, voice or a text field: no `**bold**`, headings, bullets, code, links or tables (`1.` lists are fine) |
| `any-of: [checks]` | passes at least one of these checks, see [below](#either-of-several-answers) |
| `run: command` | satisfies your own script, see [below](#your-own-checks) |
| `judge: rule in words` | follows the rule, as graded by `judge-model` |

A check can use the case's vars, so one shared check can hold a different answer for every case:

```yaml
expect:
  - icontains: "{{expected}}"
cases:
  - { name: refund, vars: { question: Can I get a refund?, expected: 30 days } }
  - { name: shipping, vars: { question: Do you ship abroad?, expected: Canada } }
```

A var can also hold the whole list for `contains-all`, `contains-any` (and their `icontains-` forms), `one-of`, `starts-with` or `not-contains`, so each
case brings its own: `contains-all: "{{must_mention}}"` with `must_mention: [30 days, receipt]`.

Vars are text, but the fields of a JSON answer and the arguments of a tool call can be numbers, true/false or lists.
Where `json-field` or `tool-call` compares a value, a var that reads as one of those matches either way, so
`json-field: { path: priority, equals: "{{priority}}" }` with `2` in a CSV column accepts both `2` and `"2"`.

A misspelled setting or check (`expects:`, `max_tokens:`) is an error that names the right one, so a check never goes
missing without a word. An empty answer fails its case, unless a check asks for one with `equals: ""`. Names starting with `x-` are yours to use, for example to hold a YAML anchor.

### Autocomplete in your editor

regressly comes with a schema for its test files, so an editor can complete the names of settings and checks, explain
each one on hover, and underline a misspelled one while you type. In VS Code, install the
[YAML extension](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-yaml) and add this to
`.vscode/settings.json`:

```json
{
  "yaml.schemas": {
    "https://raw.githubusercontent.com/TejasSinha12/regressly/main/schemas/test-file.json": "regressly/**/*.yaml",
    "https://raw.githubusercontent.com/TejasSinha12/regressly/main/schemas/settings.json": ".regressly.yaml"
  }
}
```

Other editors that use the YAML language server read it from the first line of a file, which `regressly init` writes:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/TejasSinha12/regressly/main/schemas/test-file.json
```

### Prompts and inputs in files

If your app keeps its prompts in files, test those files instead of a copy. Long inputs can live in files too:

```yaml
# regressly/summarize.yaml
model: anthropic:claude-haiku-5-5
system: { file: ../prompts/summarize.md }     # relative to this test file
prompt: "{{article}}"
expect:
  - contains-all: ["ONE SENTENCE SUMMARY:", "MAIN POINTS:", "TAKEAWAYS:"]
  - not-regex: /^\s*[-*] /m                    # numbered lists, never bullets
cases:
  - name: tide pools article
    vars:
      article: { file: fixtures/tide-pools.txt }
```

Edit `prompts/summarize.md` and the next run tests the new text; `--compare main` reads the prompt file as it is on
`main`, so you see what the edit changed. `{{placeholders}}` in a prompt file work like inline ones. If the app fills
`{topic}` with Python's `.format()` or `.replace()`, write `{ file: ../prompts/answer.md, format: true }` and `topic` is a
var. The same goes for a constant in JS or TS that the app fills with `.replace("{topic}", topic)`:
`{ file: ../lib/prompts.ts, name: SORT_PROMPT, format: true }`.

For a Jinja prompt file, write `{ file: ../prompts/reply.md.jinja, jinja: true }`. Each case's vars choose the parts:
`{% if vip %}` is left out when `vip` is `false`, `0` or empty, and `{% elif tone == "warm" %}`, `{% else %}`, `not`, `and`, `or`,
`in`, `<`, `| length` and `is defined` work too. `{% for note in notes %}` repeats its part for each item of a list in the case
(`notes: [{ title: Late parcel }, { title: Refund }]`). The filters `join`, `length`, `default`, `tojson`, `indent`,
`upper`, `lower`, `trim` and `escape` do what they do in Jinja; `{{ day | title }}`, with any other, is a var of that very name. White space is
kept as Jinja does by default. When the app's Jinja `Environment` sets `trim_blocks` or `lstrip_blocks`, say so, or the test
gets empty lines the app doesn't send: `jinja: { trim-blocks: true, lstrip-blocks: true }`. `regressly scan` prints
this for you when it finds the settings in the code. `{% include "system/rules.md" %}`
is read from the file's own folder or one above it. `{{ tone if tone else "calm" }}`, `{% set who = name ~ "!" %}`
(also with a list or a map) and `words[tone]` are filled in too. A file with macros or `{% extends %}` is refused: test its
finished text.

For a prompt in a **YAML or JSON config file**, name the keys that lead to it. CrewAI keeps its prompts this way:

```yaml
prompt: { file: ../config/tasks.yaml, name: review_task.description, format: true }   # its {filename} is a var
```

A var can be such a text too (`vars: { goal: { file: ../config/agents.yaml, name: writer.goal, format: true } }`), and its own
`{topic}` is filled with the case's vars. [examples/crewai-config](examples/crewai-config) tests an agent and its task that way,
with the sentences CrewAI puts around them.

`agents.0.instructions` is the first entry of a list. `format: true` and `jinja: true` work as they do for a prompt file.

Paths must stay
inside the folder you run regressly from. A runnable version is in
[examples/summarize-prompt-file](examples/summarize-prompt-file).

### Cases from a CSV or JSONL file

Already have a list of questions and expected answers? Use it as it is. Every row becomes a case, and every column a
var:

```yaml
prompt: "{{question}}"
expect:
  - icontains: "{{expected}}"          # the row's own expected column
cases: { file: questions.csv }         # or .tsv, .jsonl, .json
```

A case is named after the row's `name` column, or else its first column, so it keeps its place in the baseline when
you add rows above it. Cells separated by semicolons, as Excel writes them in many countries, work too. In JSON files an entry can also be a full case with `vars` and `expect`. To mix, list them:
`cases: [{ file: questions.csv }, { name: ..., vars: ... }]`. A runnable version is in
[examples/cases-from-csv](examples/cases-from-csv).

### Prompts in your code

Most apps keep prompts in the code. Point the test at the function or variable by name, and regressly reads the
string from the code itself (Python, JavaScript, TypeScript):

```python
# app/prompts.py
def answer_prompt(notes: str, question: str) -> str:
    return f"""Shop notes:
{notes}

Customer question: {question}"""
```

```yaml
# regressly/bakery-bot.yaml
system: { file: ../app/prompts.py, name: SYSTEM_PROMPT }
prompt: { file: ../app/prompts.py, name: answer_prompt }   # {notes} and {question} become vars
vars:                                                       # shared by every case; a case's own vars win
  notes: "Open Tue-Sun 7:00-15:00, closed Mondays."
cases:
  - name: opening hours
    vars: { question: Are you open on Monday? }
    expect: [{ icontains: closed }]
```

Python `{name}` placeholders (f-strings, `.format`, LangChain templates) and JS/TS `${name}` become vars. Constants,
functions, methods and arrow functions work, as do `dedent(...)`, `.strip()` and strings joined inside parentheses.

**Code inside a placeholder** becomes a var named after the code, and the test gives it a fixed value. That also
makes the test repeatable: the answer no longer depends on today's date.

```python
def report_prompt(question):
    return f"Today is {date.today()}. Answer: {question}"
```

```yaml
prompt: { file: ../app/prompts.py, name: report_prompt }
vars: { date_today: "March 3, 2026" }                     # {date.today()} -> date_today
```

`${user.name}` becomes `user_name`, `{report_format.upper()}` becomes `report_format_upper`. If a case leaves one
out, the error lists every missing var at once and the code each one stands for.

**Prompts built from other prompts** are filled in. If `systemPrompt` returns
`` `${regularPrompt}\n\n${requestPrompt}` `` and `regularPrompt` is a constant in that file, or one it imports from
another file of the app (`from .rules import RULES`, `import { rules } from "@/lib/rules"`), the test sends the real
`regularPrompt` text. So a change to a shared rule is tested in every prompt that uses it. Parameters, local variables and functions stay vars for the test to set.

Prompts kept together work too: a field of an object (`${PROMPTS.rules}`), of a class or `Enum` (`{Prompts.RULES}`), a
key of a dict (`{PROMPTS['rules']}`), and a constant of a file imported whole (`import * as prompts`,
`from app import prompts`). To point a test at one of them, or at one of two classes with the same method, name both:

```yaml
prompt: { file: ../app/prompts.py, name: ShortPrompts.ask }
```

**Prompts joined when the app runs** (`"\n\n".join([BASE, RULES])`, or parts chosen by code) can be given as a list. Each
part is text or a reference, with an empty line between them:

```yaml
system:
  - { file: ../prompts/base.md }
  - { file: ../app/rules.py, name: REFUND_RULES }
  - Answer in {{language}}.
```

**Prompts written straight into a call** have no name of their own. They are called by the function around them, or the
constant the call is kept in, and what the text is given as:

```python
def plan(task):
    return client.chat.completions.create(messages=[
        {"role": "system", "content": "You are a planner. Answer in JSON."},      # plan.system
        {"role": "user", "content": f"Plan this: {task}"},                         # plan.user
    ])

triage = Agent(name="Triage", instructions="You send the customer on.")         # triage.instructions
```

When one function gives the same key several texts, `return: 2` reads the second. The docstring of a DSPy signature is
its prompt, and is called by the class (`name: PolishPage`). When the app reads a prompt from a file
(`Path("system.md").read_text()`, `readFileSync(...)`), regressly names that file, and the test points there. It holds the instructions; the fields DSPy adds are not in it.

A value joined to the text (`"Rules: " + rules`) becomes a var as well, and a list of lines is joined as the app joins it
(`[ROLE, "Answer in JSON."].join("\n")`, `"\n".join([...])`) when every line is written out. When code builds the prompt
in other ways (adds lines in a loop or with `if`, uses `%`), regressly says so instead of guessing, and the test copies
that prompt.

`regressly scan` lists every prompt it can read, with the line to paste. On
[gpt-researcher](https://github.com/assafelovic/gpt-researcher)'s `prompts.py` it finds 20 prompts it can read,
8 of them with code placeholders like today's date:

```
$ regressly scan
Found 20 prompts regressly can read from the code:

  gpt_researcher/prompts.py:293  generate_report_prompt  (vars: context, question, total_words, report_format, reference_prompt, tone_prompt, language, date_today = {date.today()})
    "Information: "{context}" --- Using the above information, answer the following query or..."
    prompt: { file: ../gpt_researcher/prompts.py, name: generate_report_prompt }
  ...
```

Each prompt a test points at says `tested in regressly/report.yaml`, and `regressly scan --untested` lists only the others, so
a new prompt without a test doesn't go unnoticed. A test that holds a copy of the text doesn't count: it can't see the app change.

It also lists prompts kept in files of their own, such as `prompts/triage.md`, `query.prompt` or `system_prompt.txt`, with
their `{{placeholders}}` or `{placeholders}`, and prompts in YAML and JSON config files, such as the tasks and agents of a
CrewAI app. Code, SQL, error messages and stand-ins of the tests that sit in strings are
left out. Jinja templates get `jinja: true` in their line; for one with macros it says that a test needs the
finished text.

On Vercel's [ai-chatbot](https://github.com/vercel/ai-chatbot) (TypeScript) it finds 9 prompts in `lib/ai` (plus 5 tools, see [Tool calls](#tool-calls)), including the
system prompt the app builds from its parts:

```
  lib/ai/prompts.ts:76  systemPrompt  (vars: requestPrompt; built from: regularPrompt; returns a prompt in 2 places; this is the first, add return: 2 (and so on) to test another)
```

Only top-level constants are filled in. A function that returns a different prompt in each branch is read up to its
first `return`, and scan says so. Add `return: 2` (and so on) to test another branch:

```yaml
system: { file: ../lib/ai/prompts.ts, name: systemPrompt, return: 2 }   # the branch for models with tools
vars: { requestPrompt: "User is in Berlin, Germany." }
```

On ai-chatbot this reads the second branch, `regularPrompt` + the request hints + `artifactsPrompt`, with both
constant parts filled in.

### Chats in progress

To test a reply in the middle of a conversation, give the case the earlier messages. The prompt is the user's next
message:

```yaml
  - name: remembers the order
    history:
      - user: I'd like two sourdough loaves for Saturday.
      - assistant: Two sourdough loaves for Saturday, that's $12. Anything else?
    vars: { question: How much was that again? }
    expect:
      - contains: $12
```

A `history:` at the top of the file applies to every case that has none of its own. Messages take turns, start with
the user and end with the assistant. `judge` checks see the earlier messages too. A runnable version of both is in
[examples/prompts-in-code](examples/prompts-in-code).

To let the model hold the whole conversation, say what the user writes next in `then:`. Each message is sent after the model's
own answer to the one before, with its own checks:

```yaml
  - name: keeps the order in mind
    vars: { question: "I'd like two sourdough loaves for Saturday." }
    expect:
      - contains: $12
    then:
      - user: Make it three.
        expect:
          - contains: $18
      - user: And what day was that for?
        expect:
          - icontains: Saturday
```

The checks at the top of the file count for every answer. A failure says which one it was (`answer 2 does not contain "$18"`), and
`regressly show` prints the whole chat. Each answer is a call to the model; all of them are saved like any other. The chat ends
early when the model refuses, says nothing or calls a tool; what was still to be asked then counts as failed.

### Images and PDFs

For an app that reads receipts, screenshots or contracts, `attach:` sends the file with the prompt:

```yaml
prompt: What is the total on this receipt? Answer with the number only.
cases:
  - name: crumpled receipt
    attach: fixtures/receipt.jpg      # or a list of files
    expect:
      - equals: "23.40"
```

It takes PNG, JPEG, GIF, WebP and PDF files, as paths from the test file. An `attach:` at the top of the file goes with every
case that has none of its own, and it can use vars: `attach: "photos/{{photo}}"` with a `photo` column in a CSV. The files
are sent before the text, and `judge` checks see them too. A changed file is a new question, so its saved answer isn't used.
The model must be one that reads images or PDFs.

In a chat, a file can belong to an earlier message, to test the questions people ask after it:

```yaml
  - name: asks about the tax later
    history:
      - user: What is the total on this receipt?
        attach: fixtures/receipt.jpg
      - assistant: The total is $23.40.
    vars: { question: And how much of that is tax? }
```

### Tool calls

If your app gives the model tools (function calling, agents), test which tool it picks. Give the test the same tools
the app offers, and check the calls. regressly never runs a tool; it records what the model asked to call and with
which arguments.

```yaml
# regressly/orders.yaml
model: openai:shop-bot
system: You are the order assistant for Acme. Use the tools to look orders up. Never refund without a person's OK.
prompt: "{{question}}"
tools: { file: ../tools.json }   # the app's own definitions, or write them here

cases:
  - name: looks up the order
    vars: { question: Where is order 123? }
    expect:
      - tool-call: { name: get_order, args: { order_id: "123" } }
      - no-tool-call: refund_order

  - name: asks before refunding
    vars: { question: I want a refund for order 77. }
    expect:
      - no-tool-call: refund_order

  - name: small talk uses no tools
    vars: { question: Hello! }
    expect:
      - no-tool-call: true
```

```
  orders   ✗ 1/3     quality  25  openai:shop-bot
    ✗ looks up the order
      - the model called refund_order, not get_order
      - the model called refund_order({"order_id":"123"})
      called: refund_order({"order_id":"123"})
    ✗ asks before refunding
      - the model called refund_order({"order_id":"77"})
      called: refund_order({"order_id":"77"})

  Quality  25/100   Cases 1/3 passed
```

*(Real regressly output, run against a small local stand-in for an OpenAI-compatible model that reaches for
`refund_order` too eagerly. No real model was called.)*

- `tool-call: name` passes when the model asked to call that tool. With `args`, one of its calls must have those
  arguments with those values (other arguments may be there too). `times: 1` also fails a second matching call, like a
  refund paid twice: `tool-call: { name: refund_order, times: 1 }`.
- `no-tool-call: [names]` fails if the model called any of them; `no-tool-call: true` fails on any tool call.
- `tools:` takes Claude's shape (`name`, `description`, `input_schema`), OpenAI's (`parameters`), or OpenAI's
  `type: function` entries of its chat and Responses APIs, so definitions can be pasted from the app. `{ file: tools.json }`
  reads a list, or a request body with a `tools` list, from JSON or YAML. For tools kept in code, see below.
- A tool check can only name a tool in the file's `tools:`, so a typo fails before any model call, and
  `regressly test --list` shows the tools each file loaded.
- Tool calls are sent to Claude and to OpenAI-compatible APIs (OpenAI, Ollama, vLLM...). They appear in the HTML
  and JUnit reports, and `judge` checks see them, so a rule like "looks the order up before answering" works.
  Changing a tool's name, description or schema counts as a new question, so cached answers aren't reused for it.

**Arguments that may vary.** A search query the model writes itself is never word for word the same. Match such
arguments loosely, and keep exact values for ids and amounts the app acts on:

```yaml
cases:
  - name: refund question searches for refunds
    vars: { question: How do I get my money back? }
    expect:
      - tool-call: { name: search_help, args: { query: { icontains: refund }, limit: { max: 10 } } }

  - name: shipping question searches for shipping
    vars: { question: Do you ship to Canada? }
    expect:
      - tool-call: { name: search_help, args: { query: { regex: "/ship|deliver/i" } } }

  - name: order question keeps the limit small
    vars: { question: Where is order 88? }
    expect:
      - tool-call: { name: search_help, args: { query: { contains: "88" }, limit: { min: 1, max: 10 } } }
```

```
  help    ✗ 2/3     quality  67  openai:help-bot
    ✗ order question keeps the limit small
      - search_help was called with limit 50, not between 1 and 10
      called: search_help({"query":"order 88 status","limit":50})
```

*(Real regressly output against a local stand-in model that rewords queries and asks for 50 results on one
question. No real model was called.)*

| Argument match | passes when the argument |
|---|---|
| `"123"`, `{ items: true }` | is exactly this value |
| `{ contains: text }` / `{ icontains: text }` | contains the text (any case) |
| `{ regex: "/^par/i" }` | matches the pattern |
| `{ one-of: [c, celsius] }` | is one of these values |
| `{ min: 1, max: 10 }` | is a number in range (either end alone works) |
| `{ exists: true }` | is there, with any value |
| `{ equals: { min: 1 } }` | is exactly this map, for values that look like the matches above |

**After the tool has run.** An agent's next step is to answer from what the tool returned, and that breaks too: the
lookup finds nothing, and the model makes something up. `tool-results:` gives a case the calls already made and what
came back, and the checks look at what the model does next:

```yaml
  - name: admits it when the order isn't found
    vars: { question: Where is order 77? }
    tool-results:
      - { call: get_order, args: { order_id: "77" }, result: { error: order not found } }
    expect:
      - contains-any: [not found, "couldn't find"]
      - not-icontains: [shipped, arrives]
```

A `result` is text, `{ file: fixtures/order.json }`, or a map or list, which is sent as JSON. Several entries are sent
one after the other, as steps. Tools the model asked for at once, in one message, go in a list of their own:
`- [{ call: get_order, ... }, { call: get_customer, ... }]`. `judge` checks see the results, so `judge: says only what the lookup returned` works. A
runnable version is in [examples/after-a-tool-call](examples/after-a-tool-call).

**Tools kept in code.** Most apps define their tools in code, not in a JSON file. Point the test at them by name, the
same way as prompts, and it always offers the model what the app offers:

```yaml
tools: { file: ../app/agent.py, name: TOOLS }                  # a list, one tool, or a request body with tools
tools: { file: ../lib/tools.ts, name: [searchTool, bookTool] } # one constant per tool
```

| Your tools are | Read from |
|---|---|
| plain definitions | lists and objects written out in Python, JS or TS |
| Vercel AI SDK | `tool({ inputSchema })` with zod |
| Mastra | `createTool({ inputSchema })` with zod |
| Anthropic's SDK | `betaZodTool()` and `betaTool()` in JS |
| an MCP server | `server.registerTool("search", {...})` in JS and `@mcp.tool()` in Python, by the tool's name |
| LangChain | `@tool`, `StructuredTool`, `Tool`, tool classes, bound Pydantic models; `tool()` and tool classes in JS |
| OpenAI Agents SDK | `@function_tool` in Python, `tool()` in JS |
| OpenAI in Python | `pydantic_function_tool(...)` |
| the app's own | tool classes with `name`, `description` and `input_schema`, `createTool({...})` with JSON Schema |

regressly turns these into the JSON Schema the library itself sends. The test suite compares them with saved output
of the real libraries. Imports from other files of the app are followed, no app code is run, and anything regressly
can't read is refused by name instead of guessed. `regressly scan` lists the tools it finds, with the line to paste:

```
  lib/ai/tools/get-weather.ts:32  getWeather  (1 tool: getWeather)
    tools: { file: ../lib/ai/tools/get-weather.ts, name: getWeather }
```

*(From [vercel/ai-chatbot](https://github.com/vercel/ai-chatbot), where it reads all 5 tools.)* Every supported form,
the known limits and results on other real apps are in [docs/tools.md](docs/tools.md).

### Structured answers and languages

When your code parses the answer, test the shape it reads, not just that it's JSON:

```yaml
# regressly/triage.yaml
model: echo   # stands in for the model here, so the output below is free to reproduce
prompt: "{{answer}}"
expect:
  - json-schema:
      type: object
      required: [category, priority]
      properties:
        category: { enum: [billing, bug, other] }
        priority: { type: integer, minimum: 1, maximum: 5 }
cases:
  - name: login bug
    vars: { answer: '{"category": "bug", "priority": 2}' }
  - name: refund request
    vars: { answer: '{"category": "refund", "priority": "high"}' }
  - name: spanish customer
    vars: { answer: '{"category": "other", "priority": 3, "reply": "Thanks, we will look into it."}' }
    expect:
      - language: es
```

```
  triage   ✗ 1/3     quality  50  echo
    ✗ refund request
      - $.category must be one of "billing", "bug", "other", got "refund"; $.priority must be an integer, got string
    ✗ spanish customer
      - answer looks like English (en), not Spanish (es)
```

**If the app asks for structured output** (Claude's `output_config.format`, OpenAI's `response_format`), the test should
ask the same way, or it tests a different request:

```yaml
output-schema: { file: ../schemas/ticket.json }   # or the schema written here
```

It takes the bare JSON Schema, or the whole `format` / `response_format` value pasted from the app, and sends it in the
form each API wants. A bare schema goes to OpenAI-compatible APIs in strict mode. The answer then has the right shape,
so spend the checks on the values: `json-field: { path: category, equals: billing }`.

**If the shape is a Pydantic model or a zod schema**, point at it by name instead of copying it, in `output-schema`, in a
`json-schema` check, or in both:

```yaml
output-schema: { file: ../app/models.py, name: Ticket }        # ask for it, as the app does
expect:
  - json-schema: { file: ../app/models.py, name: Ticket }      # check it, limits like max_length included
```

It is sent as OpenAI's and Anthropic's own helpers send it (`parse()` with a Pydantic model, `zodResponseFormat`,
`zodOutputFormat`): OpenAI's strict mode requires every field, and for Claude the limits its API refuses move into the
description. The test suite compares this with saved output of the real SDKs. Add a field to the model, and the next
run tests the new shape. A runnable version is in [examples/structured-answer](examples/structured-answer). A `TypedDict` and a constant that holds a JSON Schema work too. `regressly scan` lists the
models an app passes to `parse()`, `generateObject`, `zodResponseFormat` or an agent's `output_type`, with the line to
paste. In the examples of [openai-agents-python](https://github.com/openai/openai-agents-python) it reads 27 of 29:

```
  agent_patterns/deterministic.py:24  OutlineCheckerOutput
    output-schema: { file: ../agent_patterns/deterministic.py, name: OutlineCheckerOutput }
```

Prompts that answer with a single label (a classifier, a router, a yes/no grader) get `one-of`, which accepts the
label however the model dresses it (`"Positive."`, `**positive**`) but not a sentence around it, just like code
that compares the label would. `starts-with` is for answers that must open with a verdict:

```yaml
# regressly/sentiment.yaml
model: echo
prompt: "{{answer}}"
cases:
  - name: happy customer
    vars: { answer: "Positive." }
    expect: [{ one-of: [positive, negative, neutral] }]
  - name: mixed review
    vars: { answer: "Mostly positive, but shipping was slow." }
    expect: [{ one-of: [positive, negative, neutral] }]
  - name: late order
    vars: { answer: "Unfortunately, no. It left the warehouse on Monday." }
    expect: [{ starts-with: [Yes, No] }]
```

```
  sentiment   ✗ 1/3     quality  33  echo
    ✗ mixed review
      - answer "Mostly positive, but shipping was slow." is not one of "positive", "negative", "neutral"
    ✗ late order
      - answer starts with "Unfortunately, no. It left th…", not "Yes" or "No"
```

Banned phrases, one field of a JSON answer, length in characters, speed and cost per answer:

```yaml
# regressly/ticket.yaml
model: echo
prompt: "{{answer}}"
expect:
  - not-icontains: [as an ai, i cannot]   # phrases the app must never say
  - max-ms: 3000                          # how fast the model must answer
  - max-cost: 0.002                       # US dollars per answer
cases:
  - name: refund ticket
    vars: { answer: '{"ticket": {"category": "billing", "priority": "high", "tags": ["refund"]}}' }
    expect:
      - json-field: { path: ticket.category, equals: billing }
      - json-field: { path: "ticket.tags[0]", one-of: [refund, return] }
  - name: login ticket
    vars: { answer: '{"ticket": {"category": "bug", "tags": []}}' }
    expect:
      - json-field: { path: ticket.priority, one-of: [low, medium, high] }
      - json-field: { path: ticket.category, equals: billing }
  - name: sms reply
    vars: { answer: "As an AI, I cannot see your order, but refunds usually take 5 to 7 business days after we receive the item back at our warehouse." }
    expect:
      - max-chars: 120
```

```
  ticket   ✗ 1/3     quality  71  echo
    ✗ login ticket
      - $.ticket.priority is missing
      - $.ticket.category is "bug", not "billing"
    ✗ sms reply
      - answer contains "as an ai", "i cannot"
      - answer has 129 characters (max 120)
```

`json-field` is the short way to check what one input should produce (this ticket is `billing`); `json-schema` checks
the shape every answer must have. For values that vary, `{ path: confidence, min: 0, max: 1 }` checks a number range,
`{ path: due, regex: "/^\\d{4}-/" }` a pattern, and `{ path: ticket.tags, contains: refund }` that a list has an
item. `steps[-1]` is a list's last item. `equals` compares JSON values, so `2` and `"2"` differ, as they would in code. Put
quotes around a path with `[0]` inside `{ ... }`, or YAML reads the bracket as a list. `max-ms` uses the time of the
model call; a cached answer keeps the time of the call that made it, so add `--no-cache` to time it again. `max-cost`
counts the answer, not the judge's calls, and fails when the model has no known price (add one under `prices:`).

`json-schema` supports what Pydantic and zod write: `type`, `properties`, `required`, `additionalProperties`, `items`,
`prefixItems`, `enum`, `const`, the length, range and item limits, `multipleOf`, `uniqueItems`, `pattern`, `format` (dates,
email, uuid, uri...), `$ref` to `$defs`, `anyOf`, `oneOf`, `allOf`, `not`, `contains`, `patternProperties`, `dependentRequired`
and the property counts. Any other keyword is an error rather than
silently skipped. `language` knows en, es, fr, de, pt, it, nl, pl, sv, tr, id, vi, hi, bn, ta, te, gu, pa, kn, ml, ur,
fa, ar, he, ru, uk, el, th, zh, ja and ko; code blocks and links in the answer don't count. `similar-to` compares words, not meaning: it catches an answer drifting away from a known good one,
and a `judge` check is the better tool when the wording is free to change.

### Either of several answers

Sometimes two different answers are both right. `any-of` holds a list of checks and passes when one of them does:

```yaml
expect:
  - any-of:
      - icontains: 30 days                 # it knows the answer
      - regex: /order (number|id)/i        # or it asks for what it needs
      - judge: says it will ask a colleague
```

Any check can go in the list. The free ones are tried first, so a `judge` in it only costs a call when none of them
passed. When all fail, the reason names what was wrong with each.

### Made-up numbers and links

A summary with a wrong amount, or a support answer with a page that doesn't exist, reads as well as a right one. `no-new` finds
them without a second model:

```yaml
expect:
  - no-new: [numbers, links, emails]       # or one: no-new: links
```

Every number, link and address in the answer must be somewhere in what the model was sent: the system prompt, the chat so far, the
prompt, tool results. `1,200.00` and `1200` are the same number, `three` in the prompt allows `3` in the answer, and the numbers of a list
(`1.`, `2.`) don't count. Leave `numbers` out when the answer is meant to calculate or count, or to know things the prompt doesn't say.

With `exec:` models, only what the test sends is known, not what your app looked up.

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

Other settings: `max-tokens` (default 16000), `effort` for Claude (`low` to `max`; left out for Haiku 4.5 and Sonnet 4.5,
which don't have it), and `temperature` for
OpenAI-compatible models (default 0; OpenAI's reasoning models only take their own temperature, so it is left out for
them). A refused or cut-off answer fails its case with that reason.

### Your own checks

For a rule no other check knows, `run:` gives the answer to a script of yours:

```yaml
expect:
  - run: node regressly/sums-up.mjs
```

```js
// regressly/sums-up.mjs
import { readFileSync } from "node:fs";
const { items, total } = JSON.parse(readFileSync(0, "utf8")); // the answer
const sum = items.reduce((all, item) => all + item.price, 0);
if (sum !== total) {
  console.log(`the items add up to ${sum}, but the total says ${total}`);
  process.exit(1);
}
```

Exit code 0 passes. Any other fails the case, with what the script printed as the reason. The case's `name`, `vars`, `prompt` and
`toolCalls` are in the JSON file `$REGRESSLY_CASE`; a var can't be put into the command itself, where the shell would run it. A
script that isn't there says nothing about the answer, so the case counts as not run. With `--compare main`, today's script
checks both sides. Like `exec:` models, these run commands from the test file on your machine.

## Models

| Write | Uses | Needs |
|---|---|---|
| `anthropic:claude-opus-5-5` | Claude, through Anthropic's official SDK | `ANTHROPIC_API_KEY` |
| `openai:<model>` | OpenAI, or any compatible server | `OPENAI_API_KEY`, optional `OPENAI_BASE_URL` |
| `azure:<deployment>` | OpenAI models on Azure, by the name of your deployment | `AZURE_OPENAI_API_KEY` and `AZURE_OPENAI_ENDPOINT` (`https://my-resource.openai.azure.com`) |
| `gemini:<model>` | Google Gemini | `GEMINI_API_KEY` |
| `groq:<model>` | models hosted by Groq | `GROQ_API_KEY` |
| `mistral:<model>` | Mistral | `MISTRAL_API_KEY` |
| `deepseek:<model>` | DeepSeek | `DEEPSEEK_API_KEY` |
| `xai:<model>` | xAI's Grok | `XAI_API_KEY` |
| `together:<vendor/model>` | open models hosted by Together AI | `TOGETHER_API_KEY` |
| `openrouter:<vendor/model>` | any model on OpenRouter | `OPENROUTER_API_KEY` |
| `ollama:llama3.2` | a local Ollama | Ollama running (`OLLAMA_HOST` if not on 127.0.0.1:11434) |
| `exec:<command>` | your whole app, see [below](#your-whole-app) | nothing |
| `echo` | no model: returns the prompt | nothing; free, for checking test files |

Keys come from your environment. If your app keeps them in a `.env`, add `--env .env`, or `env: .env` in
`.regressly.yaml`. A key that is already set wins, and CI without that file is fine.

`--model` overrides every file's model, which is how you compare models:

```bash
npx regressly test --model anthropic:claude-haiku-5-5 --compare .regressly/baseline.json
```

Give `--model` more than once to see them side by side, with the cases that tell them apart:

```
$ regressly test --model openai:large --model openai:small

  Model         Cases     Quality   Cost        Median answer
  openai:large  ✓ 2/2     100       $0.0027     924 ms
  openai:small  ✗ 1/2     83        $0.00027    305 ms

Where they differ
  example: refund policy
    ✓ openai:large
    ✗ openai:small  answer does not contain "30 days"
```

*(Real regressly output against a local stand-in server with made-up prices. No real model was called.)*

`--html <file>` writes a page with every case and the models' full answers next to each other, for choosing by reading.
`--markdown <file>` writes the same table for a pull request, and `--json` prints every run in full. One judge grades all
the models, so a file with `judge` checks needs a `judge-model` (or a `model` of its own).

Cost is reported for Claude models from Anthropic's published prices, and local `ollama:` models cost $0. For other
models, add their price to `.regressly.yaml` (below); until then they report tokens only.

### Your whole app

A prompt can be fine and the app still answer wrong, because the search found the wrong page or a tool was never called.
`exec:` runs the app itself. The prompt is the command's standard input, and what it prints is the answer:

```yaml
# regressly/support-app.yaml
model: exec:python app/answer.py
judge-model: anthropic:claude-haiku-5-5   # only for judge checks; the app can't grade itself
prompt: "{{question}}"
cases:
  - name: refund
    vars: { question: Can I get a refund? }
    expect:
      - contains: 30 days
```

[examples/whole-app](examples/whole-app) is a small app that runs without a key, and a broken search that its tests catch.

The command runs in the folder you start regressly in, once per case. Exit code 0 means it answered; anything else is reported
with the last lines of its error output. Two files are there for apps that need more:

- `$REGRESSLY_REQUEST` holds everything the case sends, as JSON: `prompt`, `system`, `history`, `attachments` and so on.
- To `$REGRESSLY_RESULT` the app can write what else happened, as JSON:
  `{ "toolCalls": [{ "name": "get_order", "input": { "id": "123" } }], "inputTokens": 900, "outputTokens": 80, "cost": 0.002 }`.
  `tool-call` checks (with the `tools:` in the test file), `max-cost` and `--budget` use it.

Two things differ from a model. Answers are never saved, since the app can change while the command stays the same. And
`--compare main` can't run the app as it was on main, so compare with a saved run instead:

```bash
npx regressly test --out .regressly/baseline.json        # on main; commit the file
npx regressly test --compare .regressly/baseline.json    # on your branch
```

In the GitHub Action that is `with: { compare: .regressly/baseline.json }`. A test file with `exec:` runs a command on your machine,
like a script in `package.json`, so read test files from others before you run them.

regressly doesn't know which files are behind the command. Name them, and `--watch` runs the tests again when you save one:

```yaml
model: exec:python app/answer.py
app-files: ../app          # a file, a folder, or a list, from the test file
```

Hidden files and folders like `node_modules` are left out, and so is what the app writes there while it answers. `init --ci` also
reads `app-files`, so the script behind a `run:` check can start the tests on a pull request.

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
from, or one of their [`app-files`](#your-whole-app). Cases that didn't change cost nothing, and `--budget 0.50` is then the limit for the whole session.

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

## In CI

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

## How it compares

[promptfoo](https://github.com/promptfoo/promptfoo) and [DeepEval](https://github.com/confident-ai/deepeval) are
bigger, more mature eval frameworks with many more providers and metrics. If you need those, use them.

Coming from promptfoo, `regressly import promptfooconfig.yaml` writes a test file for each of its prompts: the prompts are read
from where they are, tests from the YAML and from CSV files become cases, and assertions the checks with the same meaning
(`icontains-any`, `is-json`, `llm-rubric`, `latency` and so on). What can't be turned into a check, such as Python assertions
(rewrite those as [`run:` scripts](#your-own-checks)), is listed when it runs and at the top of each file. A case that loses its only assertion gets a check that fails until you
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
