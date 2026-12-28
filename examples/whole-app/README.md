# Example: test the whole app, not only its prompt

Many wrong answers don't come from the prompt. The search picked the wrong page, or a tool was never called. `exec:` runs the
app itself, so a change to that code is tested too.

[app/answer.mjs](app/answer.mjs) is a small help bot for a bike shop. It reads a question from standard input, finds the help
page that shares the most words with it, and prints the answer. A real app would hand the page to a model; this one prints
it, so the example runs without a key.

[help-bot.yaml](regressly/help-bot.yaml) runs it for every case:

```yaml
model: exec:node app/answer.mjs
tools: { file: ../app/tools.json }
prompt: "{{question}}"
```

The app also writes the tool it used to the file `$REGRESSLY_RESULT`. That takes three lines, and `tool-call` checks can then see
which page the search found, not only what came out in the end.

## A run

Save a baseline first:

```bash
npx regressly test --out .regressly/baseline.json
```

Now break the search without touching any text the user sees. In `app/answer.mjs`, delete the `.filter(...)` that leaves out small
words like "do" and "you". Real output of `npx regressly test --compare .regressly/baseline.json`:

```
  help-bot  quality 100 -> 67  1 broke
    ✗ says so when no page fits passed before, fails now
      before: I don't know. Please call the shop.
      now:    A repair takes 3 working days. We call you when the bike is ready. [called search_help({"page":"repairs.md"})]

Quality dropped. Failing.
```

"Do you sell helmets?" now matches the repairs page through the word "you". No prompt changed, so a test of the prompt alone would
have passed.
