# Test files

Where a test takes its prompt, inputs, chat, files and tools from. The basics are in the [README](../README.md#a-test-file); the checks are in
[Checks](checks.md).

- [Prompts and inputs in files](#prompts-and-inputs-in-files)
- [Cases from a CSV or JSONL file](#cases-from-a-csv-or-jsonl-file)
- [Prompts in your code](#prompts-in-your-code)
- [Chats in progress](#chats-in-progress)
- [Images and PDFs](#images-and-pdfs)
- [Tool calls](#tool-calls)
- [Autocomplete in your editor](#autocomplete-in-your-editor)

## Prompts and inputs in files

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

A prompt file that starts with settings between `---` lines (an agent's `name:` and `model:`) is sent whole, unless you say that
the app leaves them out: `{ file: ../agents/reviewer.md, front-matter: false }`. `regressly scan` prints that line for you.

For a Jinja prompt file, write `{ file: ../prompts/reply.md.jinja, jinja: true }`. Each case's vars choose the parts:
`{% if vip %}` is left out when `vip` is `false`, `0` or empty, and `{% for note in notes %}` repeats its part for each item of a
list in the case (`notes: [{ title: Late parcel }, { title: Refund }]`).

Nearly all of Jinja is filled in, and the tests compare it with the real one: conditions, loops with `loop.index` and its kin,
`{% set %}`, `{% with %}`, macros, `{% include "system/rules.md" %}`, `{% import %}`, `{% extends "base.md.j2" %}` with its blocks,
sums such as `{{ loop.index + 1 }}`, parts of a list (`notes[:3]`), the filters for texts, numbers and lists
(`users | map(attribute="name") | join(", ")`), tests such as `is number`, and Python's methods (`name.strip()`). The few filters
left (`wordwrap`, `groupby`) and a function of the app's own, `{{ now() }}`, are a var of that very name. `{% call %}` and
`{{ super() }}` are refused: test the finished text of such a prompt.

Two things a test can't know: a case's vars are text, so `{{ vip }}` prints `true` where Python prints `True`, and a whole list,
`{{ notes }}`, is written as JSON. White space is
kept as Jinja does by default. When the app's Jinja `Environment` sets `trim_blocks` or `lstrip_blocks`, say so, or the test
gets empty lines the app doesn't send: `jinja: { trim-blocks: true, lstrip-blocks: true }`. `regressly scan` prints
this for you when it finds the settings in the code. An included file
is read from the prompt file's own folder or one above it.

For a prompt in a **YAML or JSON config file**, name the keys that lead to it. CrewAI keeps its prompts this way:

```yaml
prompt: { file: ../config/tasks.yaml, name: review_task.description, format: true }   # its {filename} is a var
```

A var can be such a text too (`vars: { goal: { file: ../config/agents.yaml, name: writer.goal, format: true } }`), and its own
`{topic}` is filled with the case's vars. [examples/crewai-config](../examples/crewai-config) tests an agent and its task that way,
with the sentences CrewAI puts around them.

`agents.0.instructions` is the first entry of a list. `format: true` and `jinja: true` work as they do for a prompt file.

Paths must stay
inside the folder you run regressly from. A runnable version is in
[examples/summarize-prompt-file](../examples/summarize-prompt-file).

## Cases from a CSV or JSONL file

Already have a list of questions and expected answers? Use it as it is. Every row becomes a case, and every column a
var:

```yaml
prompt: "{{question}}"
expect:
  - icontains: "{{expected}}"          # the row's own expected column
cases: { file: questions.csv }         # or .tsv, .jsonl, .json, .yaml
```

A case is named after the row's `name` column, or else its first column, so it keeps its place in the baseline when
you add rows above it. Cells separated by semicolons, as Excel writes them in many countries, work too. In JSON and YAML files an entry can also be a full case with `vars` and
`expect`, so several test files, one per prompt or model, can share the same cases: `cases: { file: shared/cases.yaml }`. A YAML file that only holds such a list
is not run as a test file of its own. To mix, list them:
`cases: [{ file: questions.csv }, { name: ..., vars: ... }]`. A runnable version is in
[examples/cases-from-csv](../examples/cases-from-csv).

## Prompts in your code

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

Python `{name}` placeholders (f-strings, `.format`, `%` formatting, LangChain templates) and `$name` ones of a `string.Template`, and JS/TS `${name}` become vars. Constants,
functions, methods and arrow functions work, as do `dedent(...)`, `.strip()`, strings joined inside parentheses and a text that
grows with `+=` (not under an `if` or in a loop, where the text depends on the input).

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
left out. Jinja templates get `jinja: true` in their line; for one that can't be filled in here it says that a test needs the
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

## Chats in progress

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
the user and end with the assistant. When the model called a tool before one of those answers, put `tool-results:` on the user's
message, as the app would send it: `- { user: Where is order 7?, tool-results: [{ call: get_order, args: { id: 7 }, result: shipped }] }`
(more under [Tool calls](#tool-calls)). `judge` checks see the earlier messages too. A runnable version of both is in
[examples/prompts-in-code](../examples/prompts-in-code).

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
early when the model refuses, says nothing or calls a tool without a result under [`mock-tools:`](#tool-calls); what was still to be asked then counts as failed.
[examples/chat-that-remembers](../examples/chat-that-remembers) is a small bot that runs without a key, and the forgotten order that
its test catches.

## Images and PDFs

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

## Tool calls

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
runnable version is in [examples/after-a-tool-call](../examples/after-a-tool-call).

**The whole loop.** `tool-results:` fixes the calls that were made. With `mock-tools:` the model makes them itself: say what each
tool gives back, and regressly hands that over every time the model calls one, until it writes its answer. The app's own tools
still never run.

```yaml
mock-tools:
  get_order:
    - { args: { order_id: "123" }, result: { status: shipped, eta: Tuesday } }
    - { result: { error: order not found } }        # any other order

cases:
  - name: tells when the order arrives
    vars: { question: Where is order 123? }
    expect:
      - tool-call: { name: get_order, args: { order_id: "123" } }
      - contains: Tuesday

  - name: admits it when the order isn't found
    vars: { question: Where is order 77? }
    expect:
      - no-new: [numbers]
      - not-icontains: [arrives, shipped]
```

```
  order-agent   ✗ 1/2     quality  50  openai:shop-bot
    ✗ admits it when the order isn't found
      - answer has 9, which the model was not sent
      - answer contains "arrives"
      called: get_order({"order_id":"77"})
```

*(Real regressly output against a local stand-in model that makes up a day when a lookup fails: "Order 77 arrives on Friday,
May 9." No real model was called.)*

- A tool's result is text, `{ file: fixtures/order.json }`, or any other value, sent as JSON. A list of `{ args, result }`
  picks one by the arguments: the first that fits is used, `args` match as in `tool-call`, and one without `args` fits every call.
- A tool whose answer changes, such as a job that is pending at first, has its results `in-turn:`, the last one for every later call:
  `check_refund: { in-turn: [{ result: pending }, { result: done }] }`. It can have `args` beside it in a list, and then counts the
  calls with these arguments.
- `fails: timed out` in place of a `result` is a call that went wrong, here and in `tool-results:`. Claude is told that it is an error;
  OpenAI's API only takes the text. To see if the agent tries again:
  `get_order: { in-turn: [{ fails: timed out }, { result: { status: shipped } }] }`.
- `mock-tools:` stands at the top of the file or in a case. A tool named in the case doesn't use the file's results.
- Tool checks see every call on the way. The other checks look at the answer after the last one, not at what the model says
  between its calls. Time and cost are those of all calls together.
- `tool-order: [check_identity, refund_order]` checks that one tool waited for the other, and `max-tool-calls: 4` that the model
  doesn't go round in circles.
- A tool that isn't named under `mock-tools:` ends the test there, so you can stop at `refund_order` and check it was called.
  A call whose arguments fit none of the results fails the case, and so does a model that still calls tools after 20 rounds.
- Every round is a call to the model, saved like any other. `regressly show` prints what each tool gave back.
- An `exec:` app calls its own tools, so it doesn't use these.

[examples/agent-with-mock-tools](../examples/agent-with-mock-tools) tests a refund agent this way, with a slow tool and one that breaks.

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
the known limits and results on other real apps are in [docs/tools.md](tools.md).

## Autocomplete in your editor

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
