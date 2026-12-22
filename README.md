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
- **Any model**: Claude, OpenAI, Gemini, Groq, OpenRouter, local models through Ollama, or anything OpenAI-compatible.
- **Your agent writes the tests.** The included skill teaches Claude Code, Cursor and Codex how.

## Quick start

```bash
npx github:TejasSinha12/regressly init      # creates regressly/example.yaml and a commented .regressly.yaml
npx github:TejasSinha12/regressly test      # runs it (free: the example uses the echo model)
```

To watch it work first, `scripts/demo.sh` in a clone runs a one-minute demo on the echo model (no API key): it saves
a baseline, rewords a question, and shows regressly catching the case that broke.

Node 20 or newer. (An npm release is coming; until then the GitHub address works with `npx`.)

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
| `contains-all: [a, b]` | includes every one of them (the failure names the missing ones) |
| `contains-any: [a, b]` | includes at least one of them |
| `equals: text` | is exactly the text (surrounding spaces ignored) |
| `one-of: [a, b, c]` | is exactly one of these labels (ignores case, quotes and a final period) |
| `starts-with: text` / `starts-with: [a, b]` | begins with the text (or one of them) |
| `regex: /pattern/flags` | matches the pattern |
| `not-regex: /pattern/flags` | doesn't match it anywhere (the failure shows the line that did) |
| `max-words: n` / `min-words: n` | has at most / at least n words |
| `max-chars: n` / `min-chars: n` | has at most / at least n characters (an emoji counts as one) |
| `json: true` / `json: [keys]` | is valid JSON (a \`\`\`json fence is fine), with these keys |
| `json-schema: {schema}` | is JSON that fits the schema |
| `json-field: { path, equals \| one-of \| contains }` | is JSON whose field at `path` (`ticket.tags[0]`) has that value, or just exists |
| `language: es` / `language: [hi, en]` | is written in that language (16 languages, no model call) |
| `similar-to: text` / `similar-to: { text, threshold }` | shares enough words with a known good answer (default 0.6) |
| `max-ms: n` | came back within n milliseconds |
| `max-cost: dollars` | cost at most this much (needs a known price; the echo model is free) |
| `tool-call: name` / `tool-call: { name, args }` | came with a call to that tool (with these arguments, exact or loose); needs `tools:`, see [Tool calls](#tool-calls) |
| `no-tool-call: true` / `no-tool-call: [names]` | came with no tool call (or none to these tools) |
| `judge: rule in words` | follows the rule, as graded by `judge-model` |

A check can use the case's vars, so one shared check can hold a different answer for every case:

```yaml
expect:
  - icontains: "{{expected}}"
cases:
  - { name: refund, vars: { question: Can I get a refund?, expected: 30 days } }
  - { name: shipping, vars: { question: Do you ship abroad?, expected: Canada } }
```

A misspelled setting or check (`expects:`, `max_tokens:`) is an error that names the right one, so a check never goes
missing without a word. Names starting with `x-` are yours to use, for example to hold a YAML anchor.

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
`main`, so you see what the edit changed. `{{placeholders}}` in a prompt file work like inline ones. Paths must stay
inside the folder you run regressly from. A runnable version is in
[examples/summarize-prompt-file](examples/summarize-prompt-file).

### Cases from a CSV or JSONL file

Already have a list of questions and expected answers? Use it as it is. Every row becomes a case, and every column a
var:

```yaml
prompt: "{{question}}"
expect:
  - icontains: "{{expected}}"          # the row's own expected column
cases: { file: questions.csv }         # or .jsonl, .json
```

A case is named after the row's `name` column, or else its first column, so it keeps its place in the baseline when
you add rows above it. In JSON files an entry can also be a full case with `vars` and `expect`. To mix, list them:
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

**Prompts built from other prompts** in the same file are filled in. If `systemPrompt` returns
`` `${regularPrompt}\n\n${requestPrompt}` `` and `regularPrompt` is a constant in that file, the test sends the real
`regularPrompt` text. Parameters, local variables and functions stay vars for the test to set.

When code builds the prompt in other ways (joins a list, adds parts with `if`, uses `%`), regressly says so instead
of guessing, and the test copies that prompt.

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

On Vercel's [ai-chatbot](https://github.com/vercel/ai-chatbot) (TypeScript) it finds 10 prompts in `lib/ai` (plus 4 tools, see [Tool calls](#tool-calls)), including the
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
  arguments with those values (other arguments may be there too).
- `no-tool-call: [names]` fails if the model called any of them; `no-tool-call: true` fails on any tool call.
- `tools:` takes Claude's shape (`name`, `description`, `input_schema`), OpenAI's (`parameters`), or OpenAI's
  `{ type: function, function: {...} }` entries, so definitions can be pasted from the app. `{ file: tools.json }`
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

**Tools kept in code.** Most apps define their tools in code, not in a JSON file. When the list is a constant
written out in full, point at it by name, the same way as prompts:

```yaml
tools: { file: ../app/agent.py, name: TOOLS }                  # a list, one tool, or a request body with tools
tools: { file: ../lib/tools.ts, name: [searchTool, bookTool] } # one constant per tool
```

When the tools live in several files, list them; a list can also mix in tools written out in the test:

```yaml
tools:
  - { file: ../lib/tools/orders.ts, name: [getOrder, refund] }
  - { file: ../app/agent.py, name: TOOLS }
  - { name: escalate, description: Hand the chat over to a person }
```

Python (`True`, `None`, tuples, strings split over lines) and JS/TS (bare keys, `+` joins, trailing commas,
`as const`, `satisfies`) are read as data, and a name that is another constant in the same file is read in its
place. So is a name imported from another file of the app: JS/TS relative imports (`./schemas.js` finds
`schemas.ts`; index files with `export *` are followed), path aliases from tsconfig.json's `paths` (`@/lib/x`),
and Python's own modules (`from .schemas import X`, `from app.tools import search`, a package's `__init__.py`).
`import type` is never followed (it brings in a type, not a value), and nothing outside the folder regressly runs
in is read. A value that runs code, such as a function call or an f-string, is refused with its line number, and the
test needs a copy of the definitions instead.

**Tools made with `tool()` and zod** (Vercel AI SDK, OpenAI Agents SDK, LangChain JS) are read too. regressly takes
the name, description and zod input schema, turns the schema into the JSON Schema the model sees, and skips
`execute` and the rest of the code:

```ts
// lib/ai/tools/get-weather.ts (from vercel/ai-chatbot, shortened)
export const getWeather = tool({
  description: "Get the current weather at a location. You can provide either coordinates or a city name.",
  execute: async (input) => { /* ... */ },
  inputSchema: z.object({
    city: z.string().describe("City name (e.g., 'San Francisco', 'New York', 'London')").optional(),
    latitude: z.number().optional(),
    longitude: z.number().optional(),
  }),
});
```

```yaml
tools: { file: ../lib/ai/tools/get-weather.ts, name: getWeather }
cases:
  - name: weather in Paris
    vars: { question: What's the weather in Paris? }
    expect:
      - tool-call: { name: getWeather, args: { city: { icontains: paris } } }
```

A tool is named after its constant, or its key when `name:` points at a map of tools (`{ getWeather, search }`),
like the AI SDK does; a `name:` inside the call wins. An OpenAI Agents SDK tool (told apart by its
`import { tool } from "@openai/agents"`) is named as that SDK names it: its `name:` with spaces and dashes turned into
`_` (`"get-weather"` is sent as `get_weather`), or, with no `name:`, its `execute` function's name (`execute` for an
arrow function). A constant that is a function returning `tool(...)` (a tool that needs the session) works the same
way, and so does a zod schema kept in a constant, even with more calls on it (`sku.describe("SKU")`). Common zod types and methods are known (`string`, `number`, `int`,
`enum`, `array`, `object`, `union`, `discriminatedUnion`, `record`, `literal`, `optional`, `nullable`, `default`,
`describe`, `min`/`max`, `regex`, `email`, `uuid`, `datetime`, `extend`, `partial`, ...). Anything else, or an enum
imported from a package, is refused by name, never guessed, so a test never offers the model a different tool
than the app does. Checks JSON Schema can't say (`refine`, `transform`) are left out; the model doesn't see them
either.

The schema is the one each library really sends, not just what zod would write:

| Library | What it sends | Checked against |
| --- | --- | --- |
| Vercel AI SDK `tool({ inputSchema })` | zod 4's input schema, with `additionalProperties: false` added to every object | real `ai` 7.1 + zod 4.6 output |
| LangChain JS `tool(fn, { schema })` and `new DynamicStructuredTool({ schema })` | zod 4's output schema made strict: a field with a `.default()` is required, every object is closed. A JSON Schema written out is sent as it is | real `@langchain/core` 1.5 + zod 4.6 output |
| LangChain JS `tool(fn, {...})` with parts left out, `new DynamicTool({...})` | no `schema`, or a `z.string()` one: one text field called `input`. `tool()` with no description sends the schema's description, or "`<name>` tool" | real `@langchain/core` 1.5 output |
| LangChain JS tool classes: `class X extends StructuredTool` / `Tool`, a `DynamicStructuredTool` subclass | the class's `schema` field, sent like `tool(fn, { schema })`; a `Tool` subclass takes one text field, `input`. No description field means none is sent | real `@langchain/core` 1.5 + zod 4.6 output |
| OpenAI Agents SDK `tool({ name, parameters })` | always strict. zod 4's schema with every field required and every object closed, when every optional field is also nullable; otherwise (a plain `.optional()`, a record, a loose object) the SDK's own converter for the whole tool: no limits, formats or defaults, integers as numbers, optional fields as `anyOf [field, null]` | real `@openai/agents` 0.23 + zod 4.6 output, both routes |
| OpenAI Agents SDK, plain JSON Schema `parameters` | strict unless `strict: false`: every object with properties closed and fully required, optional fields made nullable, limits kept. `oneOf`, `allOf` and other keywords the SDK refuses in strict mode are refused | real `@openai/agents` 0.23 output |

The check lives in `test/fixtures/zod/`: a file of tools using every zod type and method regressly knows, and the
output the real libraries gave for it (saved by `scripts/zod-schemas.mjs`). regressly's schemas are identical,
apart from the `$schema` line the libraries add. That check found and fixed real differences: integers get zod's
safe-integer range, string formats get zod's patterns, a union of plain types becomes a type list, `.partial({ a:
true })` makes only the fields it lists optional, and `z.date()` and `z.bigint()` are refused, because zod itself
can't write them as JSON Schema (so the app can't send that tool either).

On [OctagonAI/kalshi-trading-bot-cli](https://github.com/OctagonAI/kalshi-trading-bot-cli), whose tools are made
with `new DynamicStructuredTool({...})`, scan reads all 9 in the four files tried, and a test using three of them
from two files loads and runs:

```
  src/tools/kalshi/markets.ts:6  getMarkets  (1 tool: get_markets)
    tools: { file: ../src/tools/kalshi/markets.ts, name: getMarkets }
```

LangChain JS tools written as a class are read too. Point at the class, or at a constant or list holding an
instance:

```ts
export class LookupTool extends StructuredTool<typeof lookupSchema> {
  static lc_name() { return "LookupTool"; }
  override name = "lookup";
  description = "Look up a product. Returns stock and price.";
  schema = lookupSchema;                  // a zod schema or a JSON Schema in the file
  constructor(fields?: { client?: Db }) { super(); this.client = fields?.client ?? db; }
  async _call({ sku }) { ... }
}

export const tools = [new LookupTool({ client: db }), new CalculatorTool()];
```

The model sees the class's `name`, `description` and `schema` fields (TypeScript types and `override`/`readonly`
are fine), with what a parent tool class in the same file sets, and `this.description = "..."` in the constructor
on top. What `new LookupTool({...})` is given doesn't change the tool: LangChain sets the class's own fields after
the constructor's settings, so even a `name` given there is replaced (checked against real `@langchain/core`). A
`Tool` subclass takes one text field, `input`; a `DynamicStructuredTool` subclass is read from what its constructor
passes to `super({...})`. Refused by name: a constructor that sets `this.name` (or `description`, `schema`) from
code, a getter for one of them, a `StructuredTool` with no `schema` or a schema that isn't an object, and a parent
class imported from another file.

On eight tool files of [langchain-ai/langchainjs](https://github.com/langchain-ai/langchainjs) (file read/write,
JSON, HTTP requests, SQL, web browser, vector store, Tavily search), `regressly scan` reads 11 of the 13 tool classes.
The two it names are `TavilySearch` and `VectorStoreQATool`, whose constructors set `this.name` from the settings
they are given, so the name depends on how the app makes them:

```
  sql.ts:22  QuerySqlTool  (1 tool: query-sql)
    tools: { file: ../sql.ts, name: QuerySqlTool }

2 tool lists are built with code regressly can't read, so a test needs a copy in its tools: list:

  tavily-search.ts:312  TavilySearch: built with code (TavilySearch's constructor sets this.name from code)
```

On openai/openai-agents-js's `examples` folder, `regressly scan` reads 71 tool lists and names 6 it can't, with the reason
(three are built with `toolNamespace(...)`, two use a schema that `schemas.ts` builds with
`toStandardJsonSchema(...)`, one uses valibot). The tool
`get_inventory` there keeps its zod schema in a constant built from another one (`sku.describe(...)`), and
`docs/tools/nonStrictSchemaTools.ts` has a tool with no name and plain JSON Schema, sent as `execute`:

```
  tools/programmatic-tool-calling.ts:44  getInventory  (1 tool: get_inventory)
    tools: { file: ../tools/programmatic-tool-calling.ts, name: getInventory }

  docs/tools/nonStrictSchemaTools.ts:7  looseTool  (1 tool: execute)
    tools: { file: ../docs/tools/nonStrictSchemaTools.ts, name: looseTool }
```

**Python tools** are read from the code the same way: a function marked `@tool` (LangChain) or `@function_tool` /
`@tool` from the OpenAI Agents SDK, and Pydantic models the app gives the model as tools (`bind_tools([...])`,
`pydantic_function_tool(...)`). The type hints, `Field(...)`, `Annotated[...]` and the docstring become the JSON
Schema the framework would send, and parameters the framework fills in (`RunnableConfig`, `InjectedToolArg`,
`RunContextWrapper`, `ToolContext`) are left out:

```python
# src/open_deep_research/state.py (from langchain-ai/open_deep_research)
class ConductResearch(BaseModel):
    """Call this tool to conduct research on a specific topic."""
    research_topic: str = Field(
        description="The topic to research. Should be a single topic, and should be described in high detail (at least a paragraph).",
    )
```

```yaml
tools: { file: ../src/open_deep_research/state.py, name: [ConductResearch, ResearchComplete] }
cases:
  - name: delegates a broad question
    vars: { question: Compare the battery chemistries used in 2026 electric cars. }
    expect:
      - tool-call: { name: ConductResearch, args: { research_topic: { icontains: battery } } }
```

Known types are `str`, `int`, `float`, `bool`, `list[...]`, `dict[...]`, `set`, `tuple`, `Optional` and unions,
`Literal`, `datetime`/`date`/`UUID`, Enum classes, type aliases and other models in the same file. Like the
LangChain and Agents SDK readers, `@tool(parse_docstring=True)` and the Agents SDK take each parameter's
description from the docstring's `Args:` section, and the Agents SDK's schemas are strict (every field required,
nothing else allowed). A model or Enum imported from another file of the app is read
there (relative and absolute imports, `as`, a package's `__init__.py`; checked against real langchain-core 1.9.6 in
[test/fixtures/langchain/app](test/fixtures/langchain/app)). A type from a package regressly doesn't know, or a
default made by calling code, is refused by name.
Two small differences from pydantic's own output: nested models are written in place instead of `$defs`/`$ref`, and
the `title` labels pydantic adds are left out. Apart from those, the schemas are tested against real pydantic 2.12
output for models that use every type above ([test/fixtures/pydantic](test/fixtures/pydantic); rerun
`scripts/pydantic-schemas.py` with another pydantic version to check it).

The Agents SDK's `@function_tool` is checked the same way, against real `openai-agents` 0.28 output
([test/fixtures/agents](test/fixtures/agents), saved by `scripts/agents-schemas.py`): docstring `Args:`,
`name_override=` / `description_override=`, a run context left out, a Pydantic model as a parameter, and
`strict_mode=False`. A function's `*args` is sent as a list field (`*tags: str` as a list of strings). `**kwargs`
is refused in a strict tool, because the SDK itself refuses it when the app makes the tool; with
`strict_mode=False` it is sent as an object field.

LangChain tools made with a call are read too. `StructuredTool.from_function(func=lookup_stock)` is read like
`@tool` on `lookup_stock` (its name, docstring and parameters), with `name=`, `description=`, `args_schema=` (a
Pydantic model in the file) and `parse_docstring=` on top; `coroutine=` works for an async function. `Tool(name=...,
func=..., description=...)` and `Tool.from_function(...)` always take one text input, which LangChain calls
`__arg1`. Point at the constant, or at a list holding it. A function imported from another file, or one with no
docstring and no `description=` (LangChain refuses it), is refused by name. A function's `*args` and `**kwargs`
are sent as LangChain sends them, as an optional list and object.

So are LangChain tools written as a class. Point at the class, or at a constant or list holding an instance:

```python
class ResumeExtractorTool(BaseTool):
    name: str = "resume_extractor"
    description: str = "Pull the text out of a resume"
    args_schema: Type[BaseModel] = ResumeInput      # left out: _run's parameters are the input

    def _run(self, path: str, run_manager: Optional[CallbackManagerForToolRun] = None) -> str: ...

TOOLS = [ResumeExtractorTool(), SearchTool(name="docs_search")]
```

The model sees `name`, `description` and `args_schema` (a Pydantic model in the file, or a JSON Schema written out),
with fields from a parent tool class in the same file and settings given to the instance on top. With no
`args_schema`, LangChain builds the input from `_run`'s parameters (leaving out `run_manager`, `callbacks` and
injected arguments; `*args` and `**kwargs` become an optional list and object), and so does regressly. The class's
and `_run`'s docstrings are not sent. Refused by name: a field written without a type (`name = "x"`, which pydantic
refuses), a missing `name` or `description` (LangChain refuses it), and a `config: RunnableConfig` parameter in
`_run` with no `args_schema` (LangChain would send the whole RunnableConfig to the model as a field). A parent
class imported from another file is not read, so a `name` or `args_schema` set there is missed.

On six tool files of [langchain-ai/langchain-community](https://github.com/langchain-ai/langchain-community)
(DuckDuckGo, Wikipedia, Tavily, file read/write, shell), `regressly scan` reads 7 of the 8 tool classes; the shell
tool's description is an f-string built with code:

```
  ddg_search_tool.py:77  DuckDuckGoSearchResults  (1 tool: duckduckgo_results_json)
    tools: { file: ../ddg_search_tool.py, name: DuckDuckGoSearchResults }

  file_management_write.py:24  WriteFileTool  (1 tool: write_file)
    tools: { file: ../file_management_write.py, name: WriteFileTool }
```

These Python LangChain tools (`@tool` with every option above, a bound Pydantic model, `from_function()`, `Tool()`,
and tool classes and their instances) are tested against what real langchain-core 1.9 sends from `bind_tools()`: 22
tools, identical ([test/fixtures/langchain](test/fixtures/langchain); rerun `scripts/langchain-schemas.py` in a
virtualenv with another langchain-core to check it).

A tools list may wrap its tools in the call that sends them:

```python
TOOLS = [
    openai.pydantic_function_tool(Lookup, name="lookup_order"),   # strict, as openai-python sends it
    convert_to_openai_tool(search_help),                          # LangChain: same as bind_tools([search_help])
]
```

Point the test at `TOOLS` and it gets the strict schema `pydantic_function_tool()` makes (every field required,
no other keys, `default: None` dropped), tested against openai-python 2.21's real output. scan points at the list,
not at the model alone, for this reason. `convert_to_openai_tool(..., strict=True)` is refused for now.

When the app makes that call inside the request instead (`tools=[openai.pydantic_function_tool(Query)]`), point at
the model and add `strict: true`. scan does this for you. On
[openai/openai-python](https://github.com/openai/openai-python)'s `examples` folder:

```
  examples/parsing_tools.py:51  Query  (1 tool: Query)
    tools: { file: ../examples/parsing_tools.py, name: Query, strict: true }
```

The schema regressly sends for that `Query` (four Enums, a nested model, a union) is the same as the one
openai-python 2.21 makes from it. `strict: true` works on JSON tool files too.

On open_deep_research, scan finds the Pydantic tools in `state.py` even though they are given to the model in
another file, and reads all four tools:

```
Found 4 tool lists the app gives the model:

  src/open_deep_research/state.py:15  ConductResearch  (1 tool: ConductResearch)
    tools: { file: ../src/open_deep_research/state.py, name: ConductResearch }

  src/open_deep_research/state.py:21  ResearchComplete  (1 tool: ResearchComplete)
    tools: { file: ../src/open_deep_research/state.py, name: ResearchComplete }

  src/open_deep_research/utils.py:44  tavily_search  (1 tool: tavily_search)
    tools: { file: ../src/open_deep_research/utils.py, name: tavily_search }

  src/open_deep_research/utils.py:220  think_tool  (1 tool: think_tool)
    tools: { file: ../src/open_deep_research/utils.py, name: think_tool }
```

On [openai/openai-agents-python](https://github.com/openai/openai-agents-python)'s `examples` folder scan reads 79
tools and tool lists, and names 2 it can't read: they are built by calling a function (`tool_namespace(...)`), so a
test needs a copy of those.

A small agent with two `@tool` functions and a Pydantic tool, and a test pointing at them, is in
[examples/python-tools](examples/python-tools).

`regressly scan` lists all of these. On [vercel/ai-chatbot](https://github.com/vercel/ai-chatbot)'s `lib/ai/tools`
it reads all 5 tools. `createDocument`'s enum, `z.enum(artifactKinds)`, comes from `@/lib/artifacts/server`, which
regressly finds through the `"@/*"` path in the app's tsconfig.json:

```
Found 5 tool lists the app gives the model:

  lib/ai/tools/create-document.ts:17  createDocument  (1 tool: createDocument)
    tools: { file: ../lib/ai/tools/create-document.ts, name: createDocument }

  lib/ai/tools/edit-document.ts:12  editDocument  (1 tool: editDocument)
    tools: { file: ../lib/ai/tools/edit-document.ts, name: editDocument }

  lib/ai/tools/get-weather.ts:32  getWeather  (1 tool: getWeather)
    tools: { file: ../lib/ai/tools/get-weather.ts, name: getWeather }

  lib/ai/tools/request-suggestions.ts:16  requestSuggestions  (1 tool: requestSuggestions)
    tools: { file: ../lib/ai/tools/request-suggestions.ts, name: requestSuggestions }

  lib/ai/tools/update-document.ts:14  updateDocument  (1 tool: updateDocument)
    tools: { file: ../lib/ai/tools/update-document.ts, name: updateDocument }
```

On [anthropics/claude-quickstarts](https://github.com/anthropics/claude-quickstarts)
scan reads 3 tool lists (one is the financial data analyst's `tools` in `app/api/finance/route.ts`; `vizTools` keeps
a `handler` function next to each definition, which is skipped) and names 1 built with code:

```
Found 3 tool lists the app gives the model:

  computer-use-best-practices/dev_ui/localization_demo/server.py:43  _POINT_AT_TOOL  (1 tool: point_at)
    tools: { file: ../computer-use-best-practices/dev_ui/localization_demo/server.py, name: _POINT_AT_TOOL }

  financial-data-analyst/app/api/finance/route.ts:27  tools  (1 tool: generate_graph_data)
    tools: { file: ../financial-data-analyst/app/api/finance/route.ts, name: tools }

  managed-agents/copilot-kit-ag-ui/server/src/vizTools.ts:15  vizTools  (4 tools: show_payoff_timeline, show_growth_projection, show_budget_breakdown, show_comparison)
    tools: { file: ../managed-agents/copilot-kit-ag-ui/server/src/vizTools.ts, name: vizTools }

1 tool list is built with code regressly can't read, so a test needs a copy in its tools: list:

  computer-use-best-practices/dev_ui/tool_panel/server.py:26  _tools: built with code ("build_tools" is a name, not a value)
```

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
the shape every answer must have. `equals` compares JSON values, so `2` and `"2"` differ, as they would in code. Put
quotes around a path with `[0]` inside `{ ... }`, or YAML reads the bracket as a list. `max-ms` uses the time of the
model call; a cached answer keeps the time of the call that made it, so add `--no-cache` to time it again. `max-cost`
counts the answer, not the judge's calls, and fails when the model has no known price (add one under `prices:`).

`json-schema` supports `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`,
`minLength`/`maxLength`, `minimum`/`maximum` (and the exclusive ones), `minItems`/`maxItems` and `pattern`. Any other
keyword is an error rather than silently skipped. `language` knows en, es, fr, de, pt, it, nl, hi, ru, ar, he, el,
th, zh, ja and ko. `similar-to` compares words, not meaning: it catches an answer drifting away from a known good one,
and a `judge` check is the better tool when the wording is free to change.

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
OpenAI-compatible models (default 0; OpenAI's reasoning models only take their own temperature, so it is left out for
them). A refused or cut-off answer fails its case with that reason.

## Models

| Write | Uses | Needs |
|---|---|---|
| `anthropic:claude-opus-5-5` | Claude, through Anthropic's official SDK | `ANTHROPIC_API_KEY` |
| `openai:<model>` | OpenAI, or any compatible server | `OPENAI_API_KEY`, optional `OPENAI_BASE_URL` |
| `gemini:<model>` | Google Gemini | `GEMINI_API_KEY` |
| `groq:<model>` | models hosted by Groq | `GROQ_API_KEY` |
| `openrouter:<vendor/model>` | any model on OpenRouter | `OPENROUTER_API_KEY` |
| `ollama:llama3.2` | a local Ollama | Ollama running (`OLLAMA_HOST` if not on 127.0.0.1:11434) |
| `echo` | no model: returns the prompt | nothing; free, for checking test files |

`--model` overrides every file's model, which is how you compare models:

```bash
npx regressly test --model anthropic:claude-haiku-5-5 --compare .regressly/baseline.json
```

Cost is reported for Claude models from Anthropic's published prices, and local `ollama:` models cost $0. For other
models, add their price to `.regressly.yaml` (below); until then they report tokens only.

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
prices:                                  # US dollars per million tokens
  openai:<model>: { input: 1, output: 4 }    # copy the numbers from your provider's pricing page
```

## Commands

```
regressly test [files or folders]   run tests (default ./regressly)
    --compare <run.json|ref>  fail only if something got worse than a saved run, or than the same tests at a
                              git branch or commit (e.g. main)
    --out <file>              save the results (always saved to .regressly/last.json)
    --model <p:model>         use one model for every file
    --judge-model <p:model>   grade judge checks with this model
    --max-cost-increase <pct> with --compare, also fail if the same tests cost more than pct% over the baseline
    --max-slower <pct>        with --compare, also fail if the median answer time of the same cases rose over pct%
    --filter <text>           run only the cases (or test files) whose name contains the text
    --list                    show the files and cases that would run, without calling a model
    --repeat <n>              run every case n times; a case passes only if every run passes
    --no-cache                call the model even for unchanged cases
    --markdown <file>         also write a Markdown summary (PR comment, GitHub job summary)
    --junit <file>            also write a JUnit XML report (GitLab, Jenkins, CircleCI, Azure...)
    --html <file>             also write a one-page HTML report with every case and its full answer
    --concurrency <n>         model calls at once (default 4)
    --json / --verbose
regressly compare <before.json> <after.json>   the same limits and report files as test
regressly scan [folders]            list the prompts and tool lists in Python and JS/TS code, with the line to paste (--json)
regressly init                      create regressly/example.yaml and a commented .regressly.yaml
```

**Comparing with a branch.** `--compare main` reads your test files, and the prompt and input files they point to,
as they are on `main` (with `git show`, without touching your working tree), runs them, runs the current ones, and compares. No baseline file to keep up to date.

**New and deleted tests.** A comparison scores the cases both runs have. A new case that fails (say, one you wrote for
a known bug) is listed as "new and failing" and doesn't fail the run, and an easy new one can't hide a drop
elsewhere. Cases that are gone are named too, so a failing test that was deleted instead of fixed doesn't go
unnoticed:

```
  a  quality 100 -> 100  1 removed
    no longer tested (deleted or renamed): two
```

**When the model can't be reached.** A case whose model call failed (a rate limit, an outage) says nothing about your
prompt, so it is listed as "not compared" instead of "broke". The run still fails, because that case wasn't checked;
run it again, and the answers that did arrive come from the cache.

**Caching.** Every answer is saved in `.regressly/cache`, keyed by the model, the full prompt and the settings. A case
whose prompt didn't change is not sent again, so the `main` side of `--compare main` is usually free after the first
run. Reports still show what a run costs without the cache, so cost comparisons stay fair. `.regressly/` gets its own
`.gitignore` that keeps the cache out of git.

**Cost jumps.** A longer prompt or a chattier model can keep every answer right and still double the bill.
`--max-cost-increase 20` (or `max-cost-increase: 20` in `.regressly.yaml`) makes the comparison fail when the same
tests cost more than 20% above the baseline, and says by how much. Only cases in both runs count, so adding a
test is never a cost jump. It needs prices: Claude models, `ollama:` (free) and models priced in
`.regressly.yaml`.

**Slower answers.** A new tool call, more retrieved context or a bigger model can make every answer right and slow.
Every comparison shows the median answer time of the cases both runs share, before and after. `--max-slower 50`
(or `max-slower: 50` in `.regressly.yaml`) also makes it fail when that median rose more than 50%. API response
times vary from run to run, so keep the limit loose, and add `--no-cache`: a saved answer keeps the time of the call
that made it. Cases that couldn't reach the model don't count, and the echo model (0 ms) never fails it.

**Reading the answers.** `--html report.html` writes one page you can open anywhere or keep as a CI artifact: the
totals, why a comparison failed, a row per test file, then every case with its checks and the model's full answer.
Failing cases come first and start unfolded; cases that broke since the baseline are marked. The page has no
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

Run the whole suite before you call the change done. A filtered run can't be saved with `--out`, since a baseline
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

It works with `--filter` and `--model`, and `--json` prints the same for scripts and agents.

**Flaky answers.** A case that passes once can still fail one time in three. `--repeat 5 --no-cache` runs each case
five times and lists the ones that passed some runs and failed others.

Exit codes: `0` all good, `1` a case failed (or, with `--compare`, something got worse), `2` the run couldn't start.

## Let your agent write the tests

| Agent | Install |
|---|---|
| Claude Code | copy `skills/regressly` into `.claude/skills/` (project) or `~/.claude/skills/` |
| Codex and other AGENTS.md agents | add `agents/AGENTS.md` to your project's `AGENTS.md` |
| Cursor | copy `agents/cursor/regressly.mdc` into `.cursor/rules/` |

Then ask: *"Add regression tests for the prompts in this app."* The agent starts from `regressly scan`, writes a test file
with real inputs from your repo, runs it, and saves a baseline. Later, *"Shorten the system prompt"* comes with a
check that nothing broke.

## In CI

On GitHub, use the action. On every pull request it runs your tests against the branch the PR merges into, fails
only if an answer got worse, and posts the results as one comment that it updates on each push:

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
