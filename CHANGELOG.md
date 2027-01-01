# Changelog

What changed for people who use regressly. Newest first.

## 0.1.0 (not on npm yet)

The first release. Until it is on npm, `npx github:TejasSinha12/regressly` runs the latest commit.

**Run and compare**

- `mock-tools:` can give another result on a later call, for a job that is pending at first:
  `check_refund: { in-turn: [{ result: pending }, { result: done }] }`.
- `fails: timed out` in `mock-tools:` and `tool-results:` is a tool that went wrong, to test whether the agent tries again or owns up.
- `regressly import` turns promptfoo's `javascript` and `python` assertions into checks when they only look for texts or at the length,
  like `output.length < 500 && output.includes("refund")`. Other code is still left to you, by name.
- `bedrock:` models: Claude on Amazon Bedrock with your AWS credentials or a Bedrock API key, and the other models of its
  OpenAI-compatible API. `vertex:` models: Claude on Google Vertex AI. `init --ci` installs the package they need, and
  `regressly import` brings them over from promptfoo.
- Claude Opus 5.6 and Sonnet 5.6 can stop because their answer never fit the output schema. Such a case now fails with that reason,
  instead of with whatever its checks made of half an answer.
- Check `language` knows Danish, Norwegian and Finnish.
- Check `language` knows Danish, Norwegian, Finnish, Czech, Romanian and Hungarian.
- jinja: `{% macro %}` is filled in, in the same file or from another with `{% from "parts.j2" import greet %}` and `{% import "parts.j2" as parts %}`. A prompt file with macros could not be tested before.
- jinja: `{% set intro %}...{% endset %}`, `{% set a, b = pair %}`, a `namespace()` that a loop counts in, and `{% filter upper %}...{% endfilter %}` are filled in.
- jinja: `{% for %}` goes through anything that makes a list, `range(3)`, `notes | sort`, `users | selectattr('active')`, `name.split()`, and a map by its keys. `loop.revindex`, `loop.previtem`, `loop.nextitem`, `loop.cycle()`, `loop.changed()` and `loop.depth` are known.
- jinja: Python's own methods are read: `{{ name.strip() }}`, `{{ ', '.join(tags) }}`, `{% if url.startswith('https') %}`, `split`, `replace`, `items` and the like.
- jinja: a template may reckon: `{{ loop.index + 1 }}`, `{{ (score * 100) | round(1) }}`, `{{ '%.2f' % price }}`, `{% if 1 <= count <= 3 %}`, with whole and decimal numbers as Python has them.
- jinja: `int`, `float`, `round`, `abs`, `truncate`, `wordcount`, `striptags`, `urlencode` and `center` are read, and what `trim`, `replace` and `indent` may be given besides.
- jinja: the filters for lists are read: `sort`, `reverse`, `unique`, `map`, `select`, `reject`, `selectattr`, `rejectattr`, `sum`, `min`, `max`, `items`, `dictsort`, `batch` and `list`, as in `{{ users | map(attribute='name') | join(', ') }}`.
- jinja: what stands after `is` can be any of Jinja's own tests for numbers, texts, lists and maps: `{% if score is number %}`, `{% if loop.index is divisibleby 3 %}`.
- jinja: a part of a list or text is read anywhere, `{{ notes[:3] | join(', ') }}`, `{{ history[-500:] }}`, and so is what comes after a bracket, `{{ users[0].name }}`.
- jinja: a list or map inside a list is printed as Python does, `['a', True]`, which is what the app sends; it came out as JSON. `{{ name[0] }}` is the first letter, where it was nothing. Texts, numbers, `true` and `none` written in the template are read.
- jinja: `{{ notes | join("\n") }}` joins with a line break. The letter n was put between the items, without a word. So for `\t`, `\u2022` and every other escape in quotes.
- `json-schema`: format `ipv6` refuses an address with a network card in it, `fe80::1%eth0`. The docs say where the formats are looser than the standard.
- `json-schema`: `dependentSchemas`, and the `dependencies` of draft 7, are checked.
- `json-schema`: `true` and `false` can stand for a schema anywhere in it, as JSON Schema allows: `properties: { note: true }`.
- `json-schema`: `multipleOf` is exact. 8.75000000000001 passed as a multiple of 0.25, and any number below a billionth as a multiple of 1.
- `json-schema`: a time zone such as `+24:00` or `+10:60`, a second 60 in the middle of a day, and a duration that mixes weeks with other parts are refused.
- `json-schema`: format `uri` refuses an address that can't work: a port that isn't a number, a lone `%`, a place left open such as `https://example.com/{id}`.
- `json-schema`: format `email` refuses addresses no mail server takes, such as `joe@example..com`, `<joe@example.com>` and `joe@example.com.`, and takes a quoted name. Found with the official JSON Schema test suite.
- zod: `z.tuple([...])` and its `.rest()` are read, and sent as each SDK does. `json-schema` takes the older form of a tuple too, a list under `items` with `additionalItems`.
- zod tools for the OpenAI Agents SDK, LangChain JS and Anthropic's SDK: base64 and a text with two patterns make the Agents SDK leave out every limit, and the default of a `.prefault()` is not sent. Checked against the output of each SDK for 55 schemas.
- `json-schema`: the formats zod names after a pattern (`starts_with`, `lowercase`, `nanoid`...) are taken and checked by that pattern, and `jwt` is checked as a token.
- zod: `z.int32()`, `z.uint32()`, `z.float32()`, `z.float64()`, `z.xor()`, `z.never()`, `z.partialRecord()` and `z.preprocess()` are read.
- zod: `z.iso.datetime()` and its kin, `.datetime({ offset: true })` with every setting, and the id and text formats (`z.uuidv4()`, `z.nanoid()`, `z.cuid2()`, `z.base64()`, `z.jwt()`, `z.e164()`, `z.hostname()`...) are read, each with the pattern zod gives it.
- zod: enums of TypeScript are read, `z.enum(Color)`, `z.nativeEnum(Color)` and `z.literal(Color.Red)`, as are `Object.values(COLORS)`, `.exclude()`, `.extract()` and `z.literal(["a", "b"])`.
- zod: a description given to an object before `.strict()`, `.extend()`, `.partial()` and the like is left out, since zod loses it there too.
- zod objects: `.pick()`, `.omit()`, `.required()`, `.merge()`, `.safeExtend()`, `.keyof()`, `.loose()`, `.strip()`, `.catchall()` and `.and()` of two objects with different fields are read.
- zod: `.catch("x")` is the default the model sees, and `.readonly()` is noted, as zod writes them. `.prefault()`, `.normalize()` and `.overwrite()` work too.
- zod: `.startsWith()`, `.endsWith()` and `.includes()`, and a second `.regex()`, are in the schema as zod writes them. They were left out without a word. `.lowercase()` and `.uppercase()` work too. Checked against the output of zod 4.6.7.
- Jinja prompts may be built on another template with `{% extends "base.j2" %}` and blocks of their own.
- Jinja prompts may use `{% with a = b %}` and `{% block name %}` (in a template that does not extend another one).
- A prompt that the code cuts, `"..."[:500]`, is refused. It was read as if it were whole.
- The same list joined into a variable first, `prompt = "\n".join(parts)` and then `return prompt`, is read too.
- A text of the class itself is filled in: `{self.ROLE}` or `{cls.ROLE}` in Python and `${this.role}` in JS, when the class sets it once and nothing in the file changes it.
- `"You are a {}. Be {}.".format(role, tone)` in Python has `role` and `tone` as vars. Before, the prompt kept the `{}`.
- The indent of a prompt is taken off as the app does it for `inspect.cleandoc()` in Python and for the template tags `dedent`, `outdent`, `stripIndent`, `stripIndents` and `oneLine` in JS. `textwrap.indent()` is refused instead of read without its indent.
- Python 3.12 strings with their own quotes in a placeholder, `f"Order {order["id"]}"`, are read whole, and so are the template strings of Python 3.14, `t"Hi {name}"`.
- Code with braces inside a placeholder of a prompt, `{", ".join(f"- {r}" for r in rules)}` or `{json.dumps({"id": x})}`, is one var. Before, the rest of the code stayed in the prompt as text. A placeholder that only holds a text, like `${"```"}`, is that text.
- `return parts.join("\n")` in JS or TS was read as a prompt of one line break when the list could not be read. It now says that the prompt is built with code.
- A prompt gathered in a list is read from the code: `parts = [...]`, then `parts.append(...)` (or `.push()`, `.extend([...])`, `+= [...]`), then `"\n".join(parts)`. Lines added under a condition still need a copy.
- An `exec:` app or `run` check that takes too long is stopped with everything it started. Before, only the shell was, and the app kept running. Ctrl+C stops them too.
- `{ file: agents/reviewer.md, front-matter: false }` leaves out the settings between `---` lines at the top of a prompt file, as apps do. `scan` writes it for such a file.
- Find a prompt given as blocks, `system: [{ type: "text", text: "..." }]`, the form Claude takes to cache a prompt: `{ file: app.ts, name: run.system }`.
- Read a prompt in a getter (`get system() { ... }`) or an `override` method of a TypeScript class.
- `cases: { file: shared.yaml }` reads cases from a YAML file, so test files for several prompts can share them.
- The JUnit report drops the color codes of an app's output whole, instead of leaving `[31m` in the text.
- Import from promptfoo: `not-starts-with` becomes the check of that name, and `g-eval` becomes `judge`.
- When `contains` fails on a text that is there with other capitals, a curly quote or a no-break space, the reason says so.
- A prompt with `\u2019`, `\xe9` or `\N{BULLET}` in the code is tested with the sign it stands for. The model was sent the escape itself, which is not what the app sends.
- Read a prompt a function puts together with `+=`, when every call adds the same parts.
- Read the messages of a LangChain chat prompt: `{ file: app.py, name: TRANSLATE.system }` for `ChatPromptTemplate.from_messages([("system", "...")])`, in Python and JS.
- Read a Python prompt filled with `%`: `"Write about %s in %(lang)s." % ...` has its values as vars.
- A Python prompt written over several lines with a `\` at the end of each is read whole. Only its first line was, and the test ran on half a prompt.
- A long answer with emoji is no longer cut in the middle of one, which showed a broken character in the report.
- `contains: order #1042` without quotes is an error: to YAML `#1042` is a comment, so the check only looked for `order`.
- `prompt: !important ...` is an error: YAML reads the `!word` as a tag and drops it, so the model was sent a text without it.
- Mistakes in a test file are explained in plain words: `---` in the middle, a key written twice, a text that starts with `*`, `@` or `%`, `|` with text behind it, `"\d"` in double quotes.
- Read a prompt kept in a Python `string.Template`: `$topic` and `${topic}` are vars, `{topic}` is text, and `.substitute()` is understood.
- Models of `cerebras:`, `fireworks:`, `nvidia:`, `perplexity:` and `huggingface:`, each with its own key.
- `json-field: { path: tags, min-items: 1, max-items: 5 }` checks how many items a list in a JSON answer has.
- Check `not-starts-with: [Sure, Certainly]`: the answer gets to the point, for text an app pastes as it is.
- Check `ends-with: "?"` (or a list): the answer ends with a question, a sign-off or a closing tag.
- Check `no-repeats: true`: the answer says no sentence twice and is not stuck in a loop, as small models can be.
- Check `no-emoji: true`: the answer has no emoji, flags and 1️⃣ included.
- Check `no-placeholders: true`: no `[Your Name]`, `{{order_id}}` or `<insert date>` is left in an email that is sent as the model wrote it.
- Check `language` knows Danish, Norwegian, Finnish, Czech, Romanian, Hungarian and Marathi, which was taken for Hindi.
- `no-new: numbers` knows that `$1.5 million`, `1.5M` and `1,500,000` are one number, and `40k` and `40,000`, or `2 crore` and `2,00,00,000`.
- Fixed: the JSON checks refused an answer that is a code fence on one line, as in ```` ```json {"a": 1}``` ````.
- Fixed: `no-markdown` missed `_italic words_` and `~~struck-out~~` ones.
- A Jinja prompt can have `{% raw %}`, for a part that shows the model `{{ }}` itself.
- A Jinja prompt can use the filters `title`, `capitalize`, `replace`, `first`, `last`, `string` and `safe`.
- A Jinja prompt can use `{{ tone | default("calm", true) }}`, which also fills in for an empty value, and `d`, its short name.
- A Jinja prompt can use `{{ order | tojson(indent=2) }}`, and give the other filters' arguments by name.
- `json-schema` knows more formats that zod, Pydantic and OpenAPI write: `e164`, `cidrv4`, `cidrv6`, `base64`, `base64url`, `uri-reference`,
  `regex`, `uuid4`, and `int32`, `double` and the like, which say nothing about the answer.
- `json-schema` takes `if`, `then` and `else`: "a refund needs an amount, anything else needs a reason".
- Fixed: naming a test file twice, once as `./tests/a.yaml`, stopped the run with "both called".
- Fixed: a Claude tool with `cache_control` on it, as apps with prompt caching write it, was refused.
- Fixed: `no-new: links` and `links-to` did not see a bare link to another country's site, such as `acme.co.uk` or `acme.com.au`.
- `no-new: numbers` knows a time in another spelling: `9:00 AM` and `17:00` in the answer are fine for `9am-5pm` in the prompt.
- `no-new: numbers` reads `twenty-four`, `third` and `dozen` in the prompt: a correct `24` in the answer was called made up.
- Fixed: a schema's `pattern` that Python takes and JavaScript's strict mode doesn't (`\-`, `\@`, `\A`, `\Z`, `(?i)` at the start) was refused.
- Fixed: a judge that answered `PASS/FAIL: FAIL` was read as a pass, and one that wrote `**Verdict:** PASS` or `Result: PASS` as no verdict.
- Fixed: a very small cost was shown as `$5e-7`, and one of $1,234 as `$1200`.
- Fixed: `max-words` and `min-words` counted the dash of each bullet, a lone `—` and an emoji as words.
- Fixed: a CSV file with empty rows or columns at its end (`,,,`), as Excel and Google Sheets save them, was refused.
- Fixed: a connection that dropped in the middle of an answer stopped the whole run. The call is made again, like one that couldn't connect.
- Check `valid-tool-calls: true`: every call names a tool the model was offered, with arguments that fit that tool's schema. Finds the
  missing field and the number sent as text without writing a check for each tool.
- `regressly import` turns promptfoo tests that share a chat (`_conversation`, by `conversationId`) into one case with `then:`.
  Cases without a description are named after the test's own vars, not after one from `defaultTest`.
- `regressly import` brings over a promptfoo provider's `tools` and `response_format`, and the `trajectory:` assertions about tools that
  mean the same here.
- Check `tool-order: [check_identity, refund_order]`: one tool was called only after the other had answered. Two calls made at the same
  time don't pass. Check `max-tool-calls: 4`: an agent that got there without going round in circles.
- A user's message in `history:` can have `tool-results:`, the calls the model made before it answered, and a case with
  `tool-results:` can go on with `then:`.
- `mock-tools:` says what each tool gives back when the model calls it, by its arguments if you like. The model goes on until it
  writes its answer, so a test covers an agent's whole loop: which tools it calls, with what, and what it says in the end. Works in
  the later messages of `then:` too.
- The README is a page again. The reference is in `docs/`: test files, checks, models, commands and settings, CI.
- `scan` leaves out what the app says to the person using it: error messages, "Sorry, ...", "Welcome to ...", "You have reached your limit".
- `regressly show` prints the answers of the last run, or of a saved one, in full and without a model call. `--failed` and `--filter` pick
  cases, and `--html`, `--markdown` and `--junit` write the report you didn't ask for when it ran.
- `then:` in a case goes on with the chat: the user's next messages, each sent after the model's own answer to the one before, with
  its own checks. Finds the bot that forgets the order by the third message.
- Check `no-markdown: true` for answers shown as plain text: it names the bold text, heading, bullet or table it found.
- Check `links-to: [acme.com, github.com/acme]`: every link in the answer goes to one of these sites.
- Check `no-new: [numbers, links, emails]` fails when the answer has a number, link or email address the model was not sent: a made-up
  amount or page, found without a judge.
- Check `any-of: [checks]` passes when one of its checks does, for a prompt with more than one right answer. A `judge` in the list is only
  asked when the free checks fail.
- Tools in the shape of OpenAI's Responses API (`type: function` beside the name) work as they are, and `scan` lists the tool
  lists an app keeps in JSON or YAML files.
- Fixed: in Python, a line inside a long text (`total = excluded.total"""` in SQL) was read as a definition, so `scan` listed the
  code after it as a prompt, and a test could read that instead of the real prompt of the same name.
- `azure:<deployment>` models, for OpenAI models on Azure.
- `--repeat 5 --pass-rate 80` passes a case when 80% of its runs do; `pass-rate:` in `.regressly.yaml` sets it for the project.
- `app-files: ../app` in a test file names the code behind `exec:` or a `run:` check: `--watch` runs again when it is saved, and
  the workflow of `init --ci` runs when a pull request changes it.
- `regressly import` brings over promptfoo's `exec:` providers, and the images and PDFs in its chat prompts.
- An earlier message of a chat can have files: `- { user: Read this receipt., attach: fixtures/receipt.jpg }` in `history:`.
- `model: exec:python app/answer.py` tests the whole app: the prompt is the command's standard input, what it prints is the
  answer. The app can also report the tools it called and what the answer cost.
- A comparison counts the answers that changed though their case still passes. `--verbose`, the pull request comment and the HTML
  report show them before and after.
- `mistral:`, `deepseek:`, `xai:` and `together:` models, each with its own key.
- Check `run: node regressly/check.mjs`: a script of yours reads the answer and says if it is good.
- `attach: fixtures/receipt.jpg` sends images and PDFs with the prompt, to Claude and OpenAI-compatible models.
- Checks `icontains-all` and `icontains-any`: a list of texts, in any case.
- `regressly test` runs YAML test files against Claude, OpenAI, Gemini, Groq, OpenRouter, Ollama or any
  OpenAI-compatible server, and reports quality, cost and speed.
- `--compare main` (or a saved run) fails only when something got worse. New cases, removed cases and calls that never
  reached the model are listed apart.
- `regressly init --prompt answer_prompt` writes a test file for a prompt already in the app: where to read it, every
  var it needs, and the tools and answer schema beside it.
- `regressly scan` says which test file points at each prompt, and `scan --untested` lists the prompts without one.
- A test can point at a prompt in a YAML or JSON config file by its keys, as CrewAI and SWE-agent keep them:
  `prompt: { file: ../config/tasks.yaml, name: review_task.description, format: true }`. `regressly scan` finds them.
  A var can be one as well, or a constant in the code.
- `system:` and `prompt:` can be a list of parts, for a prompt the app puts together when it runs.
- Checks `max-sentences` and `min-sentences`, for prompts that ask for "two sentences".
- A case whose prompt is empty is refused before a model is called.
- A YAML mistake in a test file, `.regressly.yaml` or a promptfoo config shows the line it is on and how to fix it.
- `test --watch` stays open and runs again when a test file, or a file the tests read, is saved.
- `init --prompt TRIAGE` finds a prompt by its exact name also when `scan` doesn't list it because it is short.
- `scan` no longer lists paths, token counts and keys with "prompt" in their name as prompts it can't read.
- `jinja: { trim-blocks: true, lstrip-blocks: true }` for apps whose Jinja has those settings on;
  `scan` finds them in the app's code and prints them in the line to paste.
- `jinja: true` fills in `{{ a if b else c }}`, `{% set name = ... %}` with texts, lists and maps, `~`, and `map[key]` or
  `map.get(key, other)`.
- `regressly import promptfooconfig.yaml` writes test files from a promptfoo config, and says what it could not bring over.
- A function that puts its prompt in a variable and returns that (`prompt = f"..."; return prompt`) is read by its own name.
- Models with `Field(discriminator="kind")` can be read; they are sent as each SDK sends them. Also `max_digits` and `decimal_places`.
- `regressly test --list` says how many answers are already saved, how many calls a run would make, and about what reading the
  prompts costs.
- `regressly init --ci` writes the GitHub workflow, which runs only when a pull request changes a test or a file the tests
  read a prompt from.
- `--model` given several times shows the models side by side, with the cases that tell them apart. With `--html`, their
  full answers to each case are next to each other.
- `--list --verbose` prints the full text each case sends, without calling a model.
- `--repeat`, `--filter`, `--failed`, `--budget`, `--max-cost-increase` and `--max-slower`.
- Answers are cached. `regressly cache` shows the space they take and `regressly cache clear` deletes them.
- Terminal, Markdown, HTML, JUnit and JSON reports, and a GitHub Action that comments on pull requests.

**Test files**

- Exact checks, JSON checks (`json-schema`, `json-field`, with `items[*].price` for every item), tool call checks,
  language and similarity checks, speed and cost limits, and `judge` rules graded by a model.
- Prompts, tools and answer schemas are read from the app's own Python, JavaScript or TypeScript code: Pydantic, zod,
  dataclasses, TypedDicts, LangChain, the Vercel AI SDK and the OpenAI Agents SDK. Prompts built from constants of other
  files are read whole, also from an object, class or dict of prompts (`name: Prompts.ask` points at one), and an answer
  schema may hold itself. No app code is run.
- Pydantic's own types and limits are read as pydantic sends them (`PositiveInt`, `conint()`, `StringConstraints`, `Decimal` and
  more), checked against the real pydantic.
- Prompts written straight into a call are read by the function and what they are given as: `plan.system`,
  `triage_agent.instructions`. So are DSPy signatures, and prompts written as a list of lines that is joined.
- Tools of Anthropic's SDK (`betaZodTool`), Mastra (`createTool`) and MCP servers (`registerTool`, `@mcp.tool()`), and
  tools made inside a function or by a small helper function.
- Schemas for editors, which complete and check test files and `.regressly.yaml` as you type.
- Cases from CSV, TSV, JSONL and JSON files, chats in progress, and replies after a tool call.

**For coding agents**

- `regressly init --agent claude|codex|cursor` installs instructions for writing and running the tests.
- `regressly scan` finds the prompts, tools and answer schemas in the code, with the line that tests each one, and prompts
  kept in files of their own (`prompts/triage.md`, `query.prompt`). `format: true` reads a file's
  or a JS constant's `{topic}` as a var, and `jinja: true` fills in a Jinja file with `{% if %}`, `{% for %}` and
  `{% include %}`, checked against the real Jinja.

**Good to know**

- Needs Node 20.12 or newer.
- A misspelled setting or check in a test file is an error, so a check never goes missing.
