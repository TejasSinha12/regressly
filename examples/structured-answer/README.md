# Example: test an answer your code parses

When an app asks for structured output, the shape of the answer is part of the prompt: the model sees the field names,
their descriptions and the allowed values. This test asks for the answer the way the app does, with the schema of the
app's own Pydantic model, so a changed field is tested on the next run:

```yaml
output-schema: { file: ../app/triage.py, name: Ticket }       # sent with the prompt, as parse(response_format=Ticket) does
expect:
  - json-schema: { file: ../app/triage.py, name: Ticket }     # what comes back must fit it
```

```
structured-answer/
  app/triage.py            the app: a prompt and the Ticket model the answer is read into
  regressly/triage.yaml    the test
```

Structured output makes sure the shape is right. It says nothing about the values, which is where such answers go wrong,
so each case also checks the fields it can know:

```yaml
- json-field: { path: "items[*].problem", equals: broken }    # every item, not just the first
- json-field: { path: order_id, equals: null }                # the customer named no order: don't make one up
```

## Run it

```bash
npx regressly test --model openai:<model>        # or anthropic:claude-haiku-5-5, ollama:<model>
```

With the `echo` model in the file, which only repeats the email, both cases fail with "answer is not valid JSON". This is
the output with a small local stand-in for a model that fills in the shape well and two values badly (no real model was
called):

```
  triage   ✗ 0/2     quality  71  openai:sorter
    ✗ two broken parts
      - $.items[1].problem is "question", not "broken"
    ✗ refund without an order number
      - $.order_id is "SC-1000", not null
```

`npx regressly scan app` finds the prompt and the model, with the lines to paste. zod schemas in TypeScript work the same
way: `output-schema: { file: ../lib/ticket.ts, name: ticketSchema }`.
