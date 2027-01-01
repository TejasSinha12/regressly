# Checks

What a test can ask of an answer. All of them are exact and free, except `judge`, which asks a model.

- [All checks](#all-checks)
- [Structured answers and languages](#structured-answers-and-languages)
- [Either of several answers](#either-of-several-answers)
- [Made-up numbers and links](#made-up-numbers-and-links)
- [Judge checks](#judge-checks)
- [Your own checks](#your-own-checks)

## All checks

| Check | Passes when the answer |
|---|---|
| `contains: text` / `icontains: text` | includes the text (`icontains` ignores case) |
| `not-contains: text` / `not-contains: [a, b]` | includes none of them (`not-icontains` ignores case; the failure names each one found) |
| `contains-all: [a, b]` | includes every one of them (`icontains-all` ignores case; the failure names the missing ones) |
| `contains-any: [a, b]` | includes at least one of them (`icontains-any` ignores case) |
| `equals: text` | is exactly the text (surrounding spaces ignored) |
| `one-of: [a, b, c]` | is exactly one of these labels (ignores case, quotes and a final period) |
| `starts-with: text` / `starts-with: [a, b]` | begins with the text (or one of them) |
| `ends-with: text` / `ends-with: [a, b]` | ends with the text (or one of them): a question mark, a sign-off, a closing tag |
| `not-starts-with: text` / `not-starts-with: [a, b]` | begins with none of them: no `Sure,` or `Great question` before the answer |
| `regex: /pattern/flags` | matches the pattern |
| `not-regex: /pattern/flags` | doesn't match it anywhere (the failure shows the line that did) |
| `max-sentences: n` / `min-sentences: n` | has at most / at least n sentences; a list item or a heading counts as one, and "Dr." or "e.g." ends none |
| `max-words: n` / `min-words: n` | has at most / at least n words |
| `max-chars: n` / `min-chars: n` | has at most / at least n characters (an emoji counts as one) |
| `json: true` / `json: [keys]` | is valid JSON (a \`\`\`json fence is fine), with these keys |
| `json-schema: {schema}` | is JSON that fits the schema |
| `json-field: { path, equals: value }` | is JSON whose field at `path` (`ticket.tags[0]`) has that value; also `one-of`, `contains`, `icontains`, `regex`, `min` / `max`, `min-items` / `max-items` for how long a list is, or only a `path` to check it exists. `items[*].price` checks every item, `items[-1]` the last one |
| `language: es` / `language: [hi, en]` | is written in that language (38 languages, no model call) |
| `similar-to: text` / `similar-to: { text, threshold }` | shares enough words with a known good answer (default 0.6) |
| `max-ms: n` | came back within n milliseconds |
| `max-cost: dollars` | cost at most this much (needs a known price; the echo model is free) |
| `tool-call: name` / `tool-call: { name, args, times }` | came with a call to that tool (with these arguments, exact or loose; exactly so many times); needs `tools:`, see [Tool calls](test-files.md#tool-calls) |
| `no-tool-call: true` / `no-tool-call: [names]` | came with no tool call (or none to these tools) |
| `tool-order: [check_identity, refund_order]` | called all of these tools, each for the first time after the one before it had given its result; other calls may come between |
| `max-tool-calls: n` | took at most n tool calls in all, for an agent that searches again and again |
| `valid-tool-calls: true` | made no call the app would choke on: each one names a tool from `tools:`, with arguments that fit its schema (no call at all is fine) |
| `no-new: [numbers, links, emails]` | has no number, link or email address the model wasn't sent, see [below](#made-up-numbers-and-links) |
| `links-to: acme.com` / `links-to: [acme.com, github.com/acme]` | links only to these sites, their subdomains, or pages under that path (no link at all is fine) |
| `no-markdown: true` | is plain text, for SMS, email, voice or a text field: no `**bold**`, headings, bullets, code, links or tables (`1.` lists are fine) |
| `no-placeholders: true` | has nothing left to fill in: no `[Your Name]`, `{{order_id}}`, `<insert date>` or `Signed: ____`, for emails and letters that are sent as they are |
| `no-emoji: true` | has no emoji (`©`, `™` and `→` are text) |
| `no-repeats: true` | says no sentence of four words or more twice, and is not stuck in a loop ("and then and then and then") |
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

## Structured answers and languages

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
run tests the new shape. A runnable version is in [examples/structured-answer](../examples/structured-answer). A `TypedDict` and a constant that holds a JSON Schema work too. `regressly scan` lists the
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
`prefixItems`, `additionalItems`, `enum`, `const`, the length, range and item limits, `multipleOf`, `uniqueItems`, `pattern`, `format` (dates,
email, uuid, uri...), `$ref` to `$defs`, `anyOf`, `oneOf`, `allOf`, `not`, `if` / `then` / `else`, `contains`, `patternProperties`, `dependentRequired`,
`dependentSchemas` and the property counts, and `true` or `false` in place of a schema. Any other keyword is an error rather than
silently skipped. It gives the answers of the official JSON Schema test suite for these, but is looser with a few formats on
purpose: a time may leave out its seconds or zone, and a link may hold letters such as é. `language` knows en, es, fr, de, pt, it, nl, pl, sv, da, no, fi, cs, ro, hu, tr, id, vi, hi, mr, bn, ta, te, gu, pa, kn, ml, ur,
fa, ar, he, ru, uk, el, th, zh, ja and ko; code blocks and links in the answer don't count. `similar-to` compares words, not meaning: it catches an answer drifting away from a known good one,
and a `judge` check is the better tool when the wording is free to change.

## Either of several answers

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

## Made-up numbers and links

A summary with a wrong amount, or a support answer with a page that doesn't exist, reads as well as a right one. `no-new` finds
them without a second model:

```yaml
expect:
  - no-new: [numbers, links, emails]       # or one: no-new: links
```

Every number, link and address in the answer must be somewhere in what the model was sent: the system prompt, the chat so far, the
prompt, tool results. `1,200.00` and `1200` are the same number, as are
`1.5 million` and `1,500,000`, `three`, `third` or
`twenty-four` in the prompt allows `3` or `24` in the answer, `5pm` allows `17:00`, and the numbers of a list
(`1.`, `2.`) don't count. Leave `numbers` out when the answer is meant to calculate or count, or to know things the prompt doesn't say.

With `exec:` models, only what the test sends is known, not what your app looked up.

## Judge checks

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
them). A refused or cut-off answer fails its case with that reason, and so does one that Claude could not fit into
the [`output-schema`](test-files.md), which Opus 5.6 and Sonnet 5.6 report instead of sending an answer that breaks it.

## Your own checks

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
