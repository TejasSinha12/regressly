## Prompt regression tests (regressly)

This project tests its LLM prompts with [regressly](https://github.com/TejasSinha12/regressly). Test files live in
`regressly/`, one YAML file per prompt. If the repo has a `promptfooconfig.yaml`, start with `npx regressly import promptfooconfig.yaml`: it writes
one per prompt and says what is left to do by hand. Tests point at the real prompt instead of a copy, relative to the test
file: a prompt file (`system: { file: ../prompts/x.md }`), or a prompt in Python or JS/TS code by its function or
variable name (`prompt: { file: ../app/prompts.py, name: answer_prompt }`, or `Class.method` / `OBJECT.key`; its `{question}` or `${question}`
placeholders become vars; add `return: 2` to read a function's second returned prompt instead of its first).
`npx regressly init --prompt <name>` starts a test file for a prompt; `npx regressly scan` lists the prompts in the code and in prompt files (`prompts/triage.md`; `format: true` makes its `{x}`, or those of a JS constant, vars, and `jinja: true` fills in a Jinja file's ifs and loops; copy the settings scan prints with it) with the line to paste, the tool lists the app gives the model, and the
Pydantic or zod models it asks its answers in. Code in a
placeholder becomes a var named after it (`{date.today()}` -> `date_today`); give it a fixed value. Other constant
prompts a prompt uses by name are filled in. A prompt written straight into a call is named by the function or constant
around it and what it is given as (`plan.system`, `triage_agent.instructions`). Only prompts that code assembles (loops, `if`, `%`) are copied
exactly as the app sends them. Long inputs live in files
too: `vars: { article: { file: fixtures/article.txt } }`. Values every case shares go in a file-level `vars:` block.
`model: exec:python app/answer.py` tests the whole app instead of one prompt: the prompt is the command's standard input, what
it prints is the answer. Such answers are not saved; compare with a run saved by `--out`, not with a branch.
Name the code behind it in `app-files: ../app` (also for the script of a `run:` check), for the user's `--watch` and `init --ci`.
For apps that read images or PDFs, `attach: fixtures/receipt.jpg` (or a list) in a case, or at the top of the file, sends the
files with the prompt, and next to a `user:` message in `history:` with that message; use only files the user may share.
For a chat that goes on, `then: [{ user: Make it three., expect: [...] }]` in a case sends the user's next messages after the model's own answers (a call each).
For chat apps, a case's `history:` (`- user: ...` / `- assistant: ...`, taking turns, ending with the assistant)
holds the earlier messages; the prompt is the user's next one. For apps that give the model tools (function
calling, agents), add them under `tools:` (or `tools: { file: ../app/tools.json }` when the app keeps them in a
file, or `tools: { file: ../app/agent.py, name: TOOLS }` for a constant written out in code, `name: [A, B]` for
several; Claude's `input_schema` and OpenAI's `parameters` shapes both work; tools from several files go in a list
of these references, which may also hold tools written out). Tools made with `tool()` and zod
(Vercel AI SDK, OpenAI Agents SDK, LangChain JS) work the same way: name the constant, a function returning
`tool(...)`, or a map of tools; each is named after its constant or key. LangChain JS's `new DynamicStructuredTool({...})`
and `new DynamicTool({...})` constants work too (a tool with no schema gets one text field, `input`), and so do
LangChain JS tool classes (`class LookupTool extends StructuredTool` or `Tool`: name the class or a constant holding
`new LookupTool(...)`; checks use its `name` field). The schema is the one the AI SDK or
LangChain JS really sends (objects closed; LangChain requires fields with a default). `z.date()` / `z.bigint()` are
refused: zod can't write them, so the app can't send that tool either. OpenAI Agents SDK tools (`tool` imported from
`@openai/agents`) get the SDK's strict schema (every field required, optional ones nullable; with a plain
`.optional()`, a record or a loose object, no limits or formats and integers as numbers), plain JSON Schema
`parameters` work too, and the name is the SDK's: `name:` with dashes/spaces as `_`, or the `execute` function's name
(`execute` for an arrow function); use it in `tool-call:` checks. In Python, name a `@tool` /
`@function_tool` function or a Pydantic model the app gives the model as a tool (type hints, `Field(...)` and the
docstring are read; injected parameters like `RunnableConfig` are left out; an Agents SDK `@function_tool` with
`**kwargs` and no `strict_mode=False` is refused because the SDK refuses it too: tell the user), or a top-level LangChain
`StructuredTool.from_function(func=...)` (read like `@tool` on that function) or `Tool(...)` constant (one text
input, `__arg1`), or a LangChain tool class (`class SearchTool(BaseTool)`: its `name`, `description` and
`args_schema`, or `_run`'s parameters) or an instance of one (`SearchTool(name="docs")`); checks use the `name:`
field. A list such as
`TOOLS = [pydantic_function_tool(Lookup)]` is read with the strict schema openai-python sends; point at the list.
When the call is made inside the request, point at the model with `strict: true` (scan prints it). Names imported from
the app's own files (JS/TS relative imports and tsconfig.json path aliases like `@/lib/x`; Python `from .schemas import
X` and package `__init__.py` files) are read from those files; point at the file that defines the tool or list.
Tools of an MCP server, Anthropic's `betaZodTool()`, Mastra's `createTool()` and tools made inside a function are read by
the name scan prints. regressly never runs the tools; it checks which ones the model asked to call.

- After changing a prompt, the model, or code that builds a prompt, run `npx regressly test --compare main` (it runs
  the same tests as they are on `main`). Without git, compare with a saved run instead:
  `npx regressly test --out .regressly/baseline.json` before the change, `--compare .regressly/baseline.json` after.
- Exit code 1 means a case that passed now fails, or quality dropped (or, with `--max-cost-increase 20` or
  `max-cost-increase: 20` in `.regressly.yaml`, the same tests cost more than 20% above the baseline; with
  `--max-slower 50`, the median answer time of the same cases rose more than 50%): fix or undo
  the change. Don't edit tests just to make them pass, or delete or rename one to hide a failure (the comparison
  names cases that are no longer tested). A new failing case doesn't fail the comparison. "Not compared, the model
  could not be called" is a rate limit or an outage, not a prompt problem: run it again. "Every case is new" means the
  baseline has no tests yet, which passes. "3 answers changed" are cases that still pass with another answer: read them with
  `--verbose`, and add a check for any that got worse.
- The report shows what a broken case answered before and what it answers now; use that to explain the change.
- While fixing one case, `--filter <part of its name>` (repeat it for several) reruns only the matching cases and compares them with the
  same cases of the baseline; `--failed` reruns only what failed in the last run, and `npx regressly show --failed` prints those answers in full, without a model call. Run the whole suite before calling the change safe. Don't use `--watch`: it is for
  people and never ends.
- `npx regressly test --list` shows the cases that would run and checks every file loads and has its vars, and says how many calls a run would pay for, without
  calling a model. With `--verbose` it prints the full text each case sends: check it against what the app sends. Run it
  after editing tests and before a paid run.
- Use exact checks first (`contains`, `regex`, `json`, `max-words`, `max-sentences`...). `contains-all: [...]` for required
  sections or labels, `contains-any: [...]` for several acceptable phrasings (`icontains-all` / `icontains-any` ignore case), `no-new: [numbers, links, emails]` for summaries and answers from documents (fails on one the model was not sent; leave out `numbers` when it calculates), `links-to: [acme.com]` when links may only go to the app's own sites, `no-markdown: true` when the app shows the answer as plain text (SMS, email, voice), `no-placeholders: true` when an email, letter or message is sent as the model wrote it (finds a leftover `[Your Name]`), `no-emoji: true` when the prompt or the brand's tone forbids emoji, `no-repeats: true` for long answers and small models, which can get stuck in a loop, `any-of: [{ icontains: 30 days }, { regex: /order (number|id)/i }]` when two different answers are both right (any checks; a `judge` in it is only paid when the free ones fail), `run: node regressly/check.mjs` for a rule only code can check (answer on standard input, exit 0 passes, the printed text is the reason), `not-regex:` for forbidden shapes
  (e.g. `/^\s*[-*] /m` for "no bullet points"). For prompts that answer with one label (classifiers, routers), use
  `one-of: [positive, negative, neutral]` (ignores case, quotes and a final period); `starts-with: [Yes, No]` when
  the answer must open with a verdict, `not-starts-with: [Sure, Certainly, Great question]` when it must get to the point, and `ends-with: "?"` when it must end with a question or a fixed line. `not-icontains: [as an ai, ...]` for banned phrases, `max-chars: n` for
  character limits (SMS, titles). When code parses the answer, use
  `json-schema:` with the shape the code reads (`{ file: ../app/models.py, name: Ticket }` for a Pydantic model or zod
  schema), and `json-field: { path: ticket.category, equals: billing }` for
  what one case should produce in one field (or `one-of`, `contains`, `icontains`, `regex`, `min` / `max`; quote paths with brackets: `"items[0].sku"`, or `"items[*].sku"` for every item). `max-ms: n` and
  `max-cost: dollars` per answer when the app has a speed or cost budget (`max-cost` needs a known price). Use `language: <code>` when the app must answer in the user's
  language, and `similar-to: <known good answer>` to catch answers drifting (it compares words, not meaning).
  With `tools:`, use `tool-call: { name: get_order, args: { order_id: "123" } }` when an input must make the model
  call a tool (args are optional; listed ones must match; free-text args can match loosely with
  `{ icontains: x }`, `{ regex: x }`, `{ one-of: [...] }`, `{ min, max }` or `{ exists: true }`), `no-tool-call: [refund_order]` for tools it must not use on
  that input, and `no-tool-call: true` when it should just answer. Test the reply after a tool returned as well: a
  case's `tool-results: [{ call: get_order, args: {...}, result: {...} }]` holds the calls already made and their
  results (text, `{ file: ... }`, or a map sent as JSON; calls made at once go in a list inside the list); cover an empty
  result and an error. To test an agent's whole loop, say what each tool gives back in `mock-tools:` (file or case):
  `mock-tools: { get_order: [{ args: { order_id: "123" }, result: {...} }, { result: { error: not found } }] }`, or just the result
  for every call, or `{ in-turn: [{ result: pending }, { result: done }] }` when a later call gets another result, or `{ fails: timed out }` for a tool that breaks; the model goes on until it answers, tool checks see all its calls, the others the final answer. `tool-order: [check_identity, refund_order]` and `max-tool-calls: 4` check the steps, and `valid-tool-calls: true` in the file's `expect` holds every call to its tool's schema. If the app sends a schema for structured output, send the same one with `output-schema:` (the
  schema, `{ file: schema.json }`, or `{ file: ../app/models.py, name: Ticket }` for the Pydantic model, TypedDict or zod schema a
  helper like `parse()`, `zodResponseFormat` or `generateObject` is given). For tone or "doesn't invent facts", add
  `judge: <one clear yes/no rule>` and a cheap `judge-model:`; each judge check is an extra paid call.
- If results change from run to run, `npx regressly test --repeat 5 --no-cache` names the flaky cases (add
  `--pass-rate 80` only when the user says one slip in five is fine). Unchanged
  cases are cached and cost nothing to rerun. `npx regressly cache clear --unused 30` deletes old saved answers.
- To choose a model, give `--model` several times: a table compares them, with the cases that tell them apart (`--html models.html`: the full
  answers next to each other). Paid calls
  are cases x models. Files with `judge` checks need a `judge-model` for this.
- If the repo already has example inputs in a CSV, JSONL or JSON file, use it: `cases: { file: ../data/questions.csv }`
  makes a case of every row and a var of every column, and a shared check can use them (`- icontains: "{{expected}}"`).
  In `json-field` and `tool-call` args a var like `2` matches the number and the text. A var can hold a whole list:
  `contains-all: "{{must_mention}}"`.
- Models: `anthropic:`, `openai:`, `azure:` (then the deployment name), `bedrock:` (then the model id; Claude needs `@anthropic-ai/bedrock-sdk` in the project), `vertex:` (Claude only, with `@anthropic-ai/vertex-sdk`), `gemini:`, `groq:`, `mistral:`, `deepseek:`, `xai:`, `together:`, `openrouter:`, `cerebras:`, `fireworks:`, `nvidia:`, `perplexity:`, `huggingface:` and `ollama:`, each followed by the model name.
- When adding a new LLM call, add a test file for it: real inputs from the repo, checks for what the code relies on
  (JSON keys, length limits, required facts), and a few awkward cases.
- Never put API keys in test files. If the app keeps them in a `.env`, run with `--env .env` (or set `env: .env` in
  `.regressly.yaml`) instead of opening that file. Running against a real model costs money; say how many cases will run first. `--budget 0.50`
  stops calling models once a run has spent that many dollars (paid answers are saved); don't raise it without asking.
- Use `--max-slower 50 --no-cache` when speed matters (a saved answer keeps its first call's time; real API times
  vary, so keep the limit at 30% or more). `--html report.html` writes one page with every case and full answer
  for the user to read.
- Shared defaults (model, judge-model, concurrency, test folders, max-cost-increase, max-slower, budget, prices for models without a built-in price) go in
  `.regressly.yaml`. Never guess a price: ask the user or read the provider's pricing page.
- On GitHub, `npx regressly init --ci` writes a workflow that runs when a pull request changes a test or a file the tests read. It uses the action:
  `uses: TejasSinha12/regressly@main` in a pull request job runs the tests against the target branch and
  posts the results as one PR comment (its `report` output is the HTML report, for `actions/upload-artifact`). Other
  CI tools: add `--junit regressly.xml` and point the test report at it.
