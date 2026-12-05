# Example: test the prompts that live in your code

Most LLM apps keep their prompts in the code: a constant, or a function that returns an f-string or a template
literal. A test that copies that text keeps passing after the real prompt changes. Point the test at the code
instead, by the function or variable name:

```yaml
system: { file: ../app/prompts.py, name: SYSTEM_PROMPT }
prompt: { file: ../app/prompts.py, name: answer_prompt }   # its {notes} and {question} become vars
```

```
prompts-in-code/
  app/prompts.py              the app's prompts (a constant and a function)
  regressly/bakery-bot.yaml   the test
```

This works for Python (`{name}` placeholders in f-strings, `.format` and LangChain templates) and for
JavaScript/TypeScript (`${name}` in template literals). A prompt that fills in code instead of a plain name,
like `{datetime.now()}`, can't be read; regressly says so, and the test copies that one instead.

## Find the prompts

`regressly scan` lists the prompts it can read, each with the line to paste into a test. Real output, from
this folder:

```
$ npx regressly scan app
Found 2 prompts regressly can read from the code:

  app/prompts.py:4  SYSTEM_PROMPT
    "You are the help bot for Maple Street Bakery. Answer in at most three sentences. Only s..."
    prompt: { file: ../app/prompts.py, name: SYSTEM_PROMPT }

  app/prompts.py:13  answer_prompt  (vars: notes, question)
    "Shop notes: {notes} Customer question: {question} Reply to the customer. Do not mention..."
    prompt: { file: ../app/prompts.py, name: answer_prompt }
```

## A chat in progress

The last case tests the bot in the middle of a conversation. `history` holds the earlier messages; the prompt
is the customer's next message:

```yaml
  - name: remembers the order
    history:
      - user: I'd like to order two sourdough loaves for Saturday.
      - assistant: Two sourdough loaves for Saturday, that's $12. Anything else?
    vars: { question: How much was that again? }
    expect:
      - contains: $12
```

## Run it

```bash
npx regressly test
```

The file uses the free `echo` model, which only repeats the prompt. That's enough to check the wiring (the
prompts were found in the code, every placeholder was filled). This is the real output; the checks fail because
echo repeats the shop notes instead of answering:

```
  bakery-bot   ✗ 0/3     quality  40  echo
    ✗ opening hours
      - answer matches /shop notes/i in "Shop notes:"
    ✗ allergen not in the notes
      - answer matches /shop notes/i in "Shop notes:"
      - answer does not contain "call"
      - the echo model can't judge. Set "judge-model" (e.g. anthropic:claude-haiku-5-5)
    ✗ remembers the order
      - answer matches /shop notes/i in "Shop notes:"
      - answer does not contain "$12"
```

Set `model:` to a real model to test the prompts themselves, save a baseline, and compare each prompt edit
with it (`--compare main` reads `app/prompts.py` as it is on main):

```bash
npx regressly test --out .regressly/baseline.json
npx regressly test --compare main
```
