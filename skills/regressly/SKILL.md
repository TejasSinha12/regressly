---
name: regressly
description: Write and run regression tests for the prompts and LLM calls in a codebase, so a prompt edit or a model switch can't quietly make answers worse. Use when the user asks to test prompts, add evals or LLM tests, check whether a prompt or model change broke anything, compare models or their cost, or before changing a prompt in an app that calls an LLM.
---

# regressly: test the prompts, so changes can't quietly break them

You find the prompts the app sends to a model, write test cases for them, save a baseline, and from then on check
every prompt or model change against it. Never claim a change is safe without running the tests.

## 1. Find the prompts
- Start with `npx regressly scan` (or `npx regressly scan src app`). It lists the prompts in the Python and JS/TS
  code with their file, line and placeholders, and prints the line that points a test at each one. It also lists
  prompts kept in files (`prompts/triage.md`) or in YAML and JSON ones (`config/tasks.yaml`), prompts it found but can't read because code builds them, and the tool lists the app gives the model (with the
  `tools:` line to paste, or the reason it can't read one, such as an enum imported from a package), and the Pydantic
  models and zod schemas the app asks its answers in (with the `output-schema:` line).
- When the project has tests already, `npx regressly scan --untested` lists only the prompts none of them points at.
- When the project has a `promptfooconfig.yaml`, start with `npx regressly import promptfooconfig.yaml`: it writes a test file per
  prompt. Work through what it lists as not brought over, and leave the promptfoo files for the user to delete.
- Then search the code for LLM calls scan can't see: `messages.create`, `chat.completions.create`, `generateText`, `invoke(`, prompt
  template files, and strings sent as `system` or `user` content.
- For each prompt, note what it's for, what varies (the user's question, a document, a language), and what a good
  answer must always do or never do. Read nearby code that parses the answer: if the app runs `JSON.parse` on it,
  the answer must be valid JSON with the keys the code reads.

## 2. Write the test files
One YAML file per prompt in `regressly/`, named after what the prompt does (`regressly/summarize-ticket.yaml`).
`npx regressly init --prompt summarize_ticket` (a name or file from scan; `file:name` when two share a name) writes one
with the reference, every var the prompt needs and the tools beside it. Then fill in real values, replace
the TODO check, which fails until you do, and add cases.

- **If the app keeps the prompt in its own file** (`prompts/summarize.md`, a `system.md`, a template), point at it
  instead of copying it: `system: { file: ../prompts/summarize.md }` or `prompt: { file: ... }`, relative to the
  test file. The test then always uses the real prompt, and `--compare main` reads the prompt file as it is on main.
  `{{placeholders}}` in the file are filled like inline ones. Paths must stay inside the project folder.
- **If the prompt is in a YAML or JSON config file** (CrewAI's `config/agents.yaml` and `tasks.yaml`), name its keys:
  `prompt: { file: ../config/tasks.yaml, name: review_task.description, format: true }`; `format: true` makes its `{topic}` a var. A var can be such a text too. CrewAI sends `You are {role}. {backstory}` and `Your personal
  goal is: {goal}` as the system prompt: write that sentence in the test, with role, backstory and goal as vars read from the file.
- **If the app joins the prompt from parts when it runs**, give the parts as a list, `system: [{ file: ... }, { file: ..., name: ... }]`:
  they are joined with an empty line. Pick the parts the app would send for that case.
- **If the prompt is a string in the code** (a constant, or a function that returns an f-string or template
  literal), point at it by name: `prompt: { file: ../app/prompts.py, name: answer_prompt }`. Its own placeholders
  (`{question}` in Python, `${question}` in JS/TS) become vars, so each case sets `vars: { question: ... }`.
  `dedent(...)`, `.strip()` and strings joined inside parentheses are handled, and a value joined to the text
  (`"Rules: " + rules`) becomes a var. A prompt in a class, object or dict is `name: Prompts.ask`; use that form when
  two of them have a prompt of the same name, since a plain name reads the first.
- **If the prompt is written straight into a call** (`messages=[{"role": "system", "content": "..."}]`,
  `generateText({ system: "..." })`, `Agent(instructions="...")`), name the function or constant around it and what the
  text is given as: `name: plan.system`, `name: triage_agent.instructions` (scan prints it). A DSPy signature's docstring
  is `name: ClassName`. A list of lines joined with `.join("\n")` / `"\n".join([...])` is read when each line is
  written out.
- **A function that returns a different prompt in each branch** (scan says `returns a prompt in 2 places`) is read
  up to its first return. For a prompt file or JS constant whose `{x}` the app fills with `.format()` or `.replace()`, add `format: true`. For a Jinja file with `{% if vip %}`, add `jinja: true` and set `vip` in each case, `false` to leave the part out; a `{% for %}` takes a YAML list. Add `return: 2` (and so on) to read another: `{ file: ..., name: systemPrompt, return: 2 }`.
  Test each branch the app really uses, one test file per branch.
- **Code inside a placeholder** (`{date.today()}`, `${user.name}`) becomes a var named after the code
  (`date_today`, `user_name`); scan shows each as `date_today = {date.today()}`. Give it a fixed, realistic value
  (in the file-level `vars:` if every case shares it), so the test doesn't change with the date. A placeholder that
  names another constant prompt, in the same file or imported from another file of the app, is filled in with that
  prompt (scan says `built from: ...`). Two placeholders that differ only in a string get names of their own:
  `{task['title']}` and `{task['query']}` become `task` and `task_query`.
  If a case misses vars, the error lists all of them at once: add them, don't remove the prompt.
- **If code builds the prompt in other ways** (joins a list made by a loop, adds pieces with `if`, uses `%`), regressly says so;
  then copy the prompt **exactly** as the app sends it, turning the parts that vary into `{{placeholders}}`, and
  add a comment naming the function it came from.
- Values every case shares (a company name, the same shop notes) go in a file-level `vars:` block; a case's own
  vars win.
- **Apps that read images or PDFs** (receipts, screenshots, contracts): put sample files next to the tests and send them with
  `attach: fixtures/receipt.jpg` (or a list) in the case, or `attach: "photos/{{photo}}"` at the top of the file with a
  `photo` var or CSV column. PNG, JPEG, GIF, WebP and PDF. A user's message in `history:` can have its own (`- { user: ..., attach: ... }`), for
  questions asked after the file was sent. Use only files the user may share: they go to the model and into git.
- **Chat apps:** to test a reply in the middle of a conversation, give the case a `history:` of earlier messages
  (`- user: ...` / `- assistant: ...`, taking turns, starting with the user and ending with the assistant). The
  prompt is the user's next message. A `history:` at the top of the file applies to every case without its own.
  Use it for what depends on earlier turns: remembering an order number, not asking again, staying in a role.
- Long inputs (an article, a transcript, a document) go in files next to the test, e.g.
  `vars: { article: { file: fixtures/article.txt } }`.
- **Chats of several messages:** `then: [{ user: Make it three., expect: [{ contains: $18 }] }, ...]` in a case sends the user's next
  messages, each after the model's own answer to the one before. Use it for what has to survive a whole chat (an order, a name, a rule from the system
  prompt); use `history:` when only one reply matters, since it costs one call instead of one per message. The file's `expect` counts for every answer.
- **Apps that give the model tools (function calling, agents):** add the same tools to the test file under
  `tools:`. If the app keeps them in a JSON or YAML file, point at it: `tools: { file: ../app/tools.json }` (a list,
  or a request body with a `tools` list). If they are a constant written out in Python or JS/TS code, point at it
  by name: `tools: { file: ../app/agent.py, name: TOOLS }`, or `name: [SEARCH_TOOL, BOOK_TOOL]` when each tool is
  its own constant (scan prints this line). When the tools live in several files, make `tools:` a list of these
  references (it may also hold tools written out): `tools: [{ file: ../lib/orders.ts, name: getOrder }, { file:
  ../app/agent.py, name: TOOLS }]`. Tools made with `tool({ description, inputSchema: z.object(...) })`
  (Vercel AI SDK, OpenAI Agents SDK, LangChain JS) work the same way: point at the constant, at a function that
  returns `tool(...)`, or at a map of tools (`name: tools` for `{ getWeather, search }`); LangChain JS's
  `new DynamicStructuredTool({...})` and `new DynamicTool({...})` too, and LangChain JS tool classes (`class
  LookupTool extends StructuredTool` or `Tool`, with `name`, `description` and `schema` fields): point at the class
  or at a constant or list holding `new LookupTool(...)`, and use its `name` field in `tool-call:` checks. regressly turns the zod
  schema into the JSON Schema the library really sends (the AI SDK and LangChain JS close every object; LangChain
  requires fields with a `.default()`) and names each tool after its constant or key, like the AI SDK does
  (`name:` inside the call wins). `z.date()` and `z.bigint()` are refused because zod can't write them as JSON
  Schema, so the app can't send that tool either: tell the user. OpenAI Agents SDK tools (`import { tool } from
  "@openai/agents"`) get the SDK's strict schema (every field required, optional ones nullable; with a plain
  `.optional()`, a record or a loose object the SDK also drops limits and formats and sends integers as numbers),
  plain JSON Schema `parameters` work too, and the tool is named as the SDK names it: `name:` with dashes and spaces
  turned into `_`, or with no `name:` the `execute` function's name (`execute` for an arrow function). Use that
  name in `tool-call:` checks (`test --list` shows it). In Python, point at a function marked `@tool` (LangChain, or the OpenAI Agents
  SDK's `@tool` / `@function_tool`) or a Pydantic model the app gives the model as a tool (`bind_tools([...])`,
  `pydantic_function_tool(...)`), or at a list of them: `tools: { file: ../app/tools.py, name: [search, CreateTicket] }`.
  An Agents SDK `@function_tool` with `**kwargs` and no `strict_mode=False` is refused: the SDK itself refuses it when
  the app makes the tool, so tell the user the app has a bug there.
  LangChain constants made with `StructuredTool.from_function(func=...)` (read like `@tool` on that function) or
  `Tool(name=, func=, description=)` (one text input, `__arg1`) work too; they must be top-level, with the function
  defined in the same file. So do LangChain tool classes (`class SearchTool(BaseTool)` with `name: str = ...`,
  `description: str = ...` and an `args_schema` model or `_run`'s parameters): point at the class, or at a constant
  or list holding an instance (`SearchTool(name="docs")`); the model sees the `name:` field, so use it in
  `tool-call:` checks.
  A list constant may wrap them: `TOOLS = [pydantic_function_tool(Lookup), convert_to_openai_tool(search)]` is read
  with the strict schema openai-python sends for the first, so point at that list rather than at the model alone.
  When the call is made inside the request (`tools=[openai.pydantic_function_tool(Query)]`), add `strict: true`:
  `tools: { file: ../app/agent.py, name: Query, strict: true }` (scan prints it).
  Tools given to an MCP server (`server.registerTool("search", {...})`, `@mcp.tool()`), Anthropic's `betaZodTool({...})`,
  Mastra's `createTool({...})`, tools made inside a function and tool classes with `name`, `description` and
  `input_schema` work too: use the name scan prints.
  regressly reads the type hints, `Field(...)`, `Annotated[...]` and docstring the way the framework does, and leaves
  out parameters the framework fills in (`RunnableConfig`, `InjectedToolArg`, `RunContextWrapper`, `ToolContext`).
  Names imported from the app's own files are followed: JS/TS relative imports and tsconfig.json path aliases
  (`@/lib/x`), Python modules (`from .schemas import SearchInput`, a package's `__init__.py`). Point the test at the
  file that defines the tool or list, not one that only imports it. `import type` is never followed.
  When scan says it can't read one (an enum or type from a package, a zod method it doesn't know, a default made by code),
  copy the definitions: Claude's shape (`name`, `description`,
  `input_schema`), OpenAI's (`parameters`) and OpenAI's `type: function` entries of its chat and Responses APIs all work.
  regressly never runs the tools; it records which ones the model asked to call and with what arguments, and
  checks them with `tool-call` and `no-tool-call` (below). `regressly test --list` shows the tools each file loaded.

```yaml
model: anthropic:claude-opus-5-5    # the model the app really uses (anthropic:, openai:, azure:, bedrock:, vertex:, gemini:, groq:, mistral:, deepseek:, xai:, together:, openrouter:, cerebras:, fireworks:, nvidia:, perplexity:, huggingface:, ollama:)
system: You are the support assistant for Acme...
prompt: "Customer question: {{question}}"
expect:                            # checks for every case
  - max-words: 80
cases:
  - name: refund policy
    vars: { question: Can I get a refund? }
    expect:
      - icontains: 30 days
```

Checks: `contains`, `icontains`, `not-contains` and `not-icontains` (text or a list), `contains-all`, `contains-any`, `icontains-all` and `icontains-any` (lists), `equals`, `one-of`, `starts-with`, `not-starts-with`, `ends-with`, `regex` and
`not-regex` (`/pattern/flags`), `max-sentences`, `min-sentences` (when the prompt says "in two sentences"), `max-words`, `min-words`, `max-chars`, `min-chars`, `json` (`true`, or a list of keys the object must have),
`json-schema`, `json-field`, `language`, `similar-to`, `max-ms`, `max-cost`, `tool-call`, `no-tool-call`, `tool-order`, `max-tool-calls`, `valid-tool-calls`, `no-new`, `links-to`, `no-markdown`, `no-placeholders`, `no-emoji`, `no-repeats`, `any-of`, `run`, and `judge`.

- `contains-all: [SUMMARY:, MAIN POINTS:]` when the prompt asks for fixed sections or labels; the failure names
  every missing one. `contains-any:` for the several ways a model may say the same thing (`[can't help, cannot help]`);
  `icontains-any:` and `icontains-all:` when upper and lower case don't matter.
- `no-new: [numbers, links]` (also `emails`) for summaries, extraction and answers from documents: anything of that kind in the answer
  that was not in the prompt, history or tool results is made up. Use it before a paid `judge: doesn't invent facts`. Leave out `numbers` when
  the answer calculates or counts, and don't use it on cases with `attach:` or for an `exec:` app that looks things up itself.
- `links-to: [acme.com]` when the app may only send people to its own pages. Subdomains count, `github.com/acme` allows only what is
  under that path, and an answer without links passes. `no-new: links` is stricter: the very page must have been in the prompt.
- `no-markdown: true` when the answer is shown as it is: SMS, plain email, voice, a text field. Look at how the app shows the answer; if
  it renders Markdown, leave this out.
- `no-placeholders: true` when what the model writes is sent as it is (emails, letters, messages): it finds a leftover `[Your Name]`,
  `{{order_id}}` or `<insert date>`. Leave it out when the answer is meant to be a template.
- `no-emoji: true` when the prompt says "no emoji", or the answer goes where they look wrong (legal text, a formal email, a voice).
- `no-repeats: true` for long answers, and for small or local models: it finds a sentence said twice and a model stuck in a loop,
  which `max-words` and `contains` don't see.
- `any-of: [{ icontains: 30 days }, { regex: /order (number|id)/i }]` when two different answers are both right (it answers, or it asks
  for what is missing). Any check can be in the list; a `judge` there is only paid when the free ones fail. For several wordings of the
  same answer, `icontains-any` is shorter.
- `run: node regressly/sums-up.mjs` for a rule only code can check (totals that add up, SQL that parses, ids that exist): the
  script gets the answer as standard input, exits with 0 when it is good, and otherwise prints the reason. The case's vars are in the
  JSON file `$REGRESSLY_CASE`. Keep the script next to the tests, and use it only when no check above does the job.
- `one-of: [positive, negative, neutral]` when the prompt asks for a single label (classifiers, routers, yes/no
  graders): the whole answer must be one of them. Case, quotes and a final period are ignored, so `"Positive."`
  passes, but `The sentiment is positive` fails, as it would in code that compares the label.
- `starts-with: [Yes, No]` (or one text) when the answer must open with a verdict or a fixed heading.
- `not-starts-with: [Sure, Certainly, Great question, Here is]` when the app shows or pastes the answer as it is, so it must not open with chat.
- `ends-with: "?"` (or a list) when the answer must end with a question, a sign-off or a closing tag.
- `not-icontains: [as an ai, i cannot]` for phrases the app must never say; the failure names each one found.
- `max-chars: 160` when the answer goes somewhere with a character limit (SMS, a title field, a push notification).
- `not-regex:` for what the prompt forbids in a shape, not a word: `not-regex: /^\s*[-*] /m` for "no bullet points".
  The failure shows the line that matched.

- `json-schema:` when the code parses the answer. If the shape is a Pydantic model or a zod schema in the code, point
  at it: `json-schema: { file: ../app/models.py, name: Ticket }`. Otherwise write the shape the code really reads (often
  a TypeScript type next to the call) as JSON Schema; `$ref`, `anyOf`, `oneOf` and `format` work too. A keyword
  regressly doesn't support is an error, not skipped.
- If the app sends a schema with the request (`output_config.format`, `response_format`, a `parse()` helper), send the
  same one. When a helper builds it from a Pydantic or zod model (`parse(response_format=Ticket)`,
  `zodResponseFormat(Ticket, ...)`, `generateObject({ schema })`), name the model: `output-schema: { file:
  ../app/models.py, name: Ticket }`. It is sent as the OpenAI and Anthropic SDKs send it. A schema file
  (`{ file: ../schemas/ticket.json }`), a schema written in the test file and a pasted `response_format` work too.
  A TypedDict works like a model, and a model may hold itself (a comment with replies). A dataclass works inside either of them, but as the whole answer it is refused with
  the wrapper to add (SDKs ask for one in different ways). For models that hold themselves, write out the JSON Schema.
- `json-field: { path: ticket.category, equals: billing }` for what this case's input should produce in one field
  (also `one-of: [...]`, `contains: text` (or an item of a list), `icontains: text`, `regex: "/^\\d{4}-/"`, `min` and
  `max` for a number like a confidence score, or no test to just require the field). Quote paths with brackets inside
  `{ }`: `path: "items[0].sku"`; `[*]` checks every item of a list (`"items[*].price"` with `min: 0`; an empty list
  fails) and `[-1]` the last one. Use `json-schema` in the file-level `expect` for the shape, `json-field` per case.
- `language: es` (or a list, `[hi, en]`) when the app must answer in the user's language. Codes: en es fr de pt it
  nl pl sv tr id vi hi bn ta te gu pa kn ml ur fa ar he ru uk el th zh ja ko. Very short answers pass if at least the script is right.
- `similar-to: <a known good answer>` (or `{ text: ..., threshold: 0.6 }`) catches an answer drifting away from one
  that was right. It compares words, not meaning, so take the reference from a real good answer and keep the
  threshold modest; use `judge` when the meaning matters and the wording can vary.

For files with `tools:`:
- `tool-call: get_order` when the input should make the model use that tool, and
  `tool-call: { name: get_order, args: { order_id: "123" } }` when the arguments matter (the call must have these
  arguments with these values; other arguments may be there too). Quote ids and numbers the app sends as text.
- When an argument is free text or can vary harmlessly, match it loosely instead of exactly:
  `args: { query: { icontains: refund }, city: { regex: "/^par/i" }, unit: { one-of: [c, celsius] },
  limit: { min: 1, max: 10 }, date: { exists: true } }`. Use exact values for ids, amounts and anything the app acts
  on. To match a map that looks like these (`{ min: 1 }`) exactly, wrap it: `{ equals: { min: 1 } }`.
- `no-tool-call: [refund_order]` for tools the model must not use on this input (a refund without a person's OK, a
  delete), and `no-tool-call: true` when it should just answer (small talk, a question the prompt already answers).
- `tool-order: [check_identity, refund_order]` when the prompt says one tool must come before another, and `max-tool-calls: 4` to
  catch an agent that repeats itself. Both need `mock-tools` (or an `exec:` app), since they look at several steps.
- `valid-tool-calls: true` in the file's `expect` of every file with `tools:`: each call must fit the tool's own schema. It is free.
- A tool check can only name a tool in the file's `tools:`; a typo is an error before any model call.
- **Test the step after the tool too.** Give the case `tool-results:`, the calls already made and what came back, and
  check what the model does next: `tool-results: [{ call: get_order, args: { order_id: "77" }, result: { error: order
  not found } }]`. `result` is text, `{ file: fixtures/order.json }`, or a map or list (sent as JSON). Copy the shape
  the app's tool really returns. Cover the normal result, an empty one and an error: that is where models make things
  up. `judge: says only what the lookup returned` sees the results. If the app lets the model call several tools in one
  message, put those calls in a list of their own inside the list: `[[{ call: a, ... }, { call: b, ... }]]`.
- Tools called earlier in the chat go on the user's message in `history:`: `- { user: ..., tool-results: [...] }`.
- **Test an agent's whole loop** with `mock-tools:` (file or case): what each tool gives back when the model calls it, until the model
  writes its answer. `mock-tools: { get_order: { status: shipped } }` for every call, or by arguments, first fit wins:
  `get_order: [{ args: { order_id: "123" }, result: {...} }, { result: { error: not found } }]`. Tool checks see all calls, the other
  checks the final answer. Prefer it to `tool-results` when the choice of tools matters too. End each list with an entry without
  `args`: a call that fits none fails the case. For a tool the agent asks again
  until something is done: `check_refund: { in-turn: [{ result: pending }, { result: done }] }`. A tool that breaks is
  `{ fails: timed out }`: cover it for each tool the app calls over a network. Leave out tools that act (a refund): the test stops there, and `tool-call` can check it.

`max-ms: 3000` and `max-cost: 0.002` (US dollars per answer, judge calls not counted) when the app has a speed or
cost budget. Put them in the file-level `expect`. `max-cost` fails when the model has no known price, so add the
price under `prices:` in `.regressly.yaml` first (never guess one). A cached answer keeps its first call's time; use
`--no-cache` when timing matters.

`judge: <rule in plain words>` asks a model to grade the answer, for what exact checks can't see: tone, staying on
topic, not inventing facts. Each judge check is an extra paid call, so use exact checks wherever they work, and write
the rule as one clear yes/no question about the answer ("does not promise a refund longer than 30 days"). Set
`judge-model:` in the file (a cheap model like `anthropic:claude-haiku-5-5` is usually enough). The judge stays the
same when `--model` changes, so scores stay comparable.

A check can use the case's vars: a file-level `- icontains: "{{expected}}"` checks each case against its own
`expected` var. In `json-field` and `tool-call` args, a var that reads as a number, true/false or a list matches the
answer as that value or as text, so a CSV column works for `equals: "{{priority}}"`. A var can hold a whole list too:
`contains-all: "{{must_mention}}"` with `must_mention: [30 days, receipt]`. Settings and checks are spelled with dashes (`max-tokens`, `judge-model`); a name regressly doesn't
know is an error that suggests the right one.

**If the repo already has a list of example inputs** (a CSV, JSONL or JSON file of questions, tickets, labelled
examples; `.tsv` and semicolon files work too), don't retype it: `cases: { file: ../data/questions.csv }`, relative to the test file. Every row is a case
and every column a var. Rows are named by a `name` column, or else by their first column. Mix with written cases in a
list: `cases: [{ file: questions.csv }, { name: ..., vars: ... }]`. For a long file, tell the user how many cases
`--list` counts before a paid run, or make a smaller file with a good spread of rows.

Good cases:
- **Real inputs.** Take them from fixtures, seed data, tests, docs or support examples in the repo. Don't invent
  what users "might" say when real examples exist.
- **What the code relies on.** Format the parser needs, length limits the UI has, facts the answer must keep.
- **The awkward ones.** Empty or very long input, another language, a question the bot must refuse or redirect.
- **Checks that are true of every good answer,** not one exact wording. `icontains: 30 days` survives a rewording;
  `equals: "Yes, within 30 days."` breaks on the first harmless change.
- 5 to 15 cases per prompt is plenty to start.

## 3. Save a baseline
- If the project uses git and the test files are committed, you don't need a saved file:
  `npx regressly test --compare main` runs the same tests as they are on `main` and compares.
- Otherwise: `npx regressly test --out .regressly/baseline.json`, and commit that file (`.regressly/` has its own
  `.gitignore` that keeps the answer cache out of git).
- If a case fails on the **current** prompt, first check the case: is the expectation really right? Fix the test, not
  the prompt, unless the user agrees the current answer is wrong. Cases that fail today stay marked as known
  failures and don't block later changes.
- Running against a real model costs money. Tell the user how many cases will run before the first real run. The
  report shows the cost of each run for Claude models. If the user names an amount, pass it: `--budget 0.50` stops
  calling models once the run has spent that many dollars. Cases left over are reported as not run; the answers paid for
  are saved, so a later run goes on from there. Don't raise a budget without asking.

## 4. Check every change
- After changing a prompt, a model, or code that builds the prompt:
  `npx regressly test --compare main` (or `--compare .regressly/baseline.json`)
- Exit code 1 means a case that used to pass now fails, or quality dropped. The report shows what each broken case
  answered before and what it answers now: tell the user which cases broke and what changed in the answer, then fix the change or undo it. Don't edit a test just to make it pass, and don't delete or rename one to hide a
  failure: the comparison names every case that is no longer tested.
- "3 answers changed" means those cases still pass, with another answer. After a prompt change, rerun with `--verbose` (the answers
  are saved, so it is free), read the before and now of each, and tell the user about any that got worse in a way no check
  sees. Then add the check that would have seen it.
- "Not compared, the model could not be called" is not a prompt problem (a rate limit, an outage, a missing key). The
  run fails because those cases weren't checked: run it again, with a lower `--concurrency` for rate limits.
- "Every case is new" means the baseline has no tests yet (the branch that adds the first ones). It passes; check that
  the cases themselves pass with a plain `npx regressly test`.
- A new case that fails is listed as "new and failing" and doesn't fail the comparison, so it's fine to add a case
  for a known bug before fixing it.
- While fixing one case, rerun only it: `npx regressly test --filter "refund" --compare main` runs the cases (or
  test files) whose name contains the text (give `--filter` again for a second case), and compares them with the same cases of the baseline. Run the whole
  suite once more before saying the change is safe. `npx regressly show --failed` prints the whole answers of the last run's failed cases,
  which `test` cuts to a line; read them before changing a prompt or a check. `--failed` reruns only the cases that failed in the last run, which
  suits fixing several one after another. Neither can be combined with `--out`: a baseline holds every case. Don't use `--watch`,
  which is for people and never ends.
- `npx regressly test --list` shows the files and cases that would run (with `--filter`, the ones that match), how many calls a run would pay for, and
  checks every file loads and every case has its vars, without calling a model. Add `--verbose` to read the full text
  each case sends, placeholders filled in: check it against what the app sends. Run it after writing or editing
  tests, before the first paid run, and use the case count when telling the user what the run will cost.
- To compare models or cost: `npx regressly test --model <provider:model> --compare .regressly/baseline.json`
- To help the user choose a model, give `--model` several times: a table shows cases passed, quality, cost and speed for
  each, then the cases that tell them apart. Every model answers every case, so count the paid calls as cases x models
  when you say what it will cost. Add `--html models.html` for the user to read the answers next to each other. Files with `judge` checks need a `judge-model`, so one judge grades them all.
- When cost matters (the user asked to keep it down, or a prompt grew), add `--max-cost-increase 20` (or
  `max-cost-increase: 20` in `.regressly.yaml`): the comparison then also fails if the same tests cost more than
  20% above the baseline, even when every answer is still right. It needs prices, so it works for Claude, `ollama:`
  and models priced in `.regressly.yaml`.
- When speed matters (the user complained about slow answers, or a change adds tools, retrieval or a longer prompt),
  add `--max-slower 50 --no-cache` (or `max-slower: 50` in `.regressly.yaml`): the comparison then also fails if
  the median answer time of the same cases rose more than 50%. Times from real APIs vary from run to run, so keep
  the limit loose (30% or more) and use `--no-cache`, since a saved answer keeps the time of its first call. Every
  comparison shows the median time before and after, even without a limit.
- When the user wants to read the answers, add `--html report.html`: one page with every case, its checks and the
  full answer, failing cases first. Send them the path; don't paste long answers into chat.
- When the user accepts a change as the new normal, save a new baseline with `--out .regressly/baseline.json`
  (with `--compare main`, merging the change is the new baseline).
- In CI that isn't GitHub (GitLab, Jenkins, CircleCI, Azure), add `--junit regressly.xml` and point the CI's test
  report setting at that file; failures the baseline also had are marked as known.
- If a case passes on one run and fails on the next, run `npx regressly test --repeat 5 --no-cache` to see which
  cases are flaky, then make the prompt more reliable or the check less brittle.
  `--pass-rate 80` lets a case pass with 4 of 5 runs: only when the user says such a slip is fine, never to turn a red run green.
- Answers are cached: a case whose model, prompt and settings didn't change costs nothing the second time. Use
  `--no-cache` only when you need fresh answers. Don't delete `.regressly/cache` by hand: `npx regressly cache clear
  --unused 30` removes answers no run has used for 30 days, and the user pays again for whatever is deleted.
- In CI, `--markdown summary.md` writes the results for a pull request comment or `$GITHUB_STEP_SUMMARY`. On
  GitHub, `npx regressly init --ci` writes the workflow. The action does all of it: `uses: TejasSinha12/regressly@main` in a pull request job compares with the
  target branch and posts one comment that it updates on each push. Its `report` output is the HTML report's
  path, for `actions/upload-artifact`. `regressly compare a.json b.json` writes the same `--markdown`, `--junit`
  and `--html` files when CI saves runs instead.

## Project settings
Put shared defaults in `.regressly.yaml` at the project root, so you, CI and the user run the same thing
(`npx regressly init` writes a commented one, and leaves files that exist alone):

```yaml
model: anthropic:claude-haiku-5-5        # for test files that name no model
judge-model: anthropic:claude-haiku-5-5
concurrency: 8
tests: [regressly]                        # where the test files are
max-cost-increase: 20                     # with --compare, fail if the same tests cost 20% more
max-slower: 50                            # with --compare, fail if the median answer got 50% slower
budget: 0.50                              # stop calling models once a run has spent this many dollars
env: .env                                 # read API keys from this file, when it exists
prices:                                   # dollars per million tokens, for models without a built-in price
  openai:<model>: { input: 1, output: 4 }
```

Claude models are priced already and local `ollama:` models cost $0. For OpenAI or other paid models, ask the user
for the current price (or read it from the provider's pricing page) before adding it; never guess a price.

## Rules
- Never put API keys in test files. regressly reads `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`,
  `GROQ_API_KEY`, `MISTRAL_API_KEY`, `DEEPSEEK_API_KEY`, `XAI_API_KEY`, `TOGETHER_API_KEY`, `OPENROUTER_API_KEY` and `OLLAMA_HOST` from the environment. If the app keeps them in a `.env`,
  add `--env .env` (or `env: .env` in `.regressly.yaml`) instead of opening that file or copying a key out of it.
- Keep the prompts in the test files in sync with the app. If the app's prompt changes, change the test file too.
- `model: exec:python app/answer.py` tests the whole app (its search, tools and code) instead of one prompt: the case's prompt
  is the command's standard input and what it prints is the answer. Use it when wrong answers come from the code around the
  prompt. If the app has no such command, write a small script that reads the question from standard input, calls the app's own
  function and prints the answer. For `tool-call` checks the script writes `{ "toolCalls": [{ "name": ..., "input": {...} }] }` to the
  file `$REGRESSLY_RESULT`. Answers are not saved, and `--compare main` doesn't work: compare with a run saved by `--out`.
- `model: echo` returns the prompt without calling a model: free, and useful for checking that test files and
  placeholders are right before a paid run.
