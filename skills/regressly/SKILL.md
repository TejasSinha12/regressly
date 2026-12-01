---
name: regressly
description: Write and run regression tests for the prompts and LLM calls in a codebase, so a prompt edit or a model switch can't quietly make answers worse. Use when the user asks to test prompts, add evals or LLM tests, check whether a prompt or model change broke anything, compare models or their cost, or before changing a prompt in an app that calls an LLM.
---

# regressly: test the prompts, so changes can't quietly break them

You find the prompts the app sends to a model, write test cases for them, save a baseline, and from then on check
every prompt or model change against it. Never claim a change is safe without running the tests.

## 1. Find the prompts
- Search the code for LLM calls: `messages.create`, `chat.completions.create`, `generateText`, `invoke(`, prompt
  template files, and strings sent as `system` or `user` content.
- For each prompt, note what it's for, what varies (the user's question, a document, a language), and what a good
  answer must always do or never do. Read nearby code that parses the answer: if the app runs `JSON.parse` on it,
  the answer must be valid JSON with the keys the code reads.

## 2. Write the test files
One YAML file per prompt in `regressly/`, named after what the prompt does (`regressly/summarize-ticket.yaml`).
Copy the prompt text **exactly** as the app sends it, turning the parts that vary into `{{placeholders}}`.

```yaml
model: anthropic:claude-opus-5-5    # the model the app really uses (anthropic:, openai:, ollama:)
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

Checks: `contains`, `icontains`, `not-contains`, `equals`, `regex` (`/pattern/flags`), `max-words`, `min-words`,
`json` (`true`, or a list of keys the object must have).

Good cases:
- **Real inputs.** Take them from fixtures, seed data, tests, docs or support examples in the repo. Don't invent
  what users "might" say when real examples exist.
- **What the code relies on.** Format the parser needs, length limits the UI has, facts the answer must keep.
- **The awkward ones.** Empty or very long input, another language, a question the bot must refuse or redirect.
- **Checks that are true of every good answer,** not one exact wording. `icontains: 30 days` survives a rewording;
  `equals: "Yes, within 30 days."` breaks on the first harmless change.
- 5 to 15 cases per prompt is plenty to start.

## 3. Save a baseline
- `npx regressly test --out .regressly/baseline.json`
- If a case fails on the **current** prompt, first check the case: is the expectation really right? Fix the test, not
  the prompt, unless the user agrees the current answer is wrong. Cases that fail today stay marked as known
  failures and don't block later changes.
- Running against a real model costs money. Tell the user how many cases will run before the first real run. The
  report shows the cost of each run for Claude models.

## 4. Check every change
- After changing a prompt, a model, or code that builds the prompt:
  `npx regressly test --compare .regressly/baseline.json`
- Exit code 1 means a case that used to pass now fails, or quality dropped. Show the user which cases broke and why,
  then fix the change or undo it. Don't edit a test just to make it pass.
- To compare models or cost: `npx regressly test --model <provider:model> --compare .regressly/baseline.json`
- When the user accepts a change as the new normal, save a new baseline with `--out .regressly/baseline.json`.

## Rules
- Never put API keys in test files. regressly reads `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and `OLLAMA_HOST` from the
  environment.
- Keep the prompts in the test files in sync with the app. If the app's prompt changes, change the test file too.
- `model: echo` returns the prompt without calling a model: free, and useful for checking that test files and
  placeholders are right before a paid run.
