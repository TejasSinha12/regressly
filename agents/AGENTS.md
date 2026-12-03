## Prompt regression tests (regressly)

This project tests its LLM prompts with [regressly](https://github.com/TejasSinha12/regressly). Test files live in
`regressly/`, one YAML file per prompt, copying the prompt exactly as the app sends it.

- After changing a prompt, the model, or code that builds a prompt, run `npx regressly test --compare main` (it runs
  the same tests as they are on `main`). Without git, compare with a saved run instead:
  `npx regressly test --out .regressly/baseline.json` before the change, `--compare .regressly/baseline.json` after.
- Exit code 1 means a case that passed now fails, or quality dropped: fix or undo the change. Don't edit tests just
  to make them pass.
- Use exact checks first (`contains`, `regex`, `json`, `max-words`...). When code parses the answer, use
  `json-schema:` with the shape the code reads. Use `language: <code>` when the app must answer in the user's
  language, and `similar-to: <known good answer>` to catch answers drifting (it compares words, not meaning). For tone or "doesn't invent facts", add
  `judge: <one clear yes/no rule>` and a cheap `judge-model:`; each judge check is an extra paid call.
- If results change from run to run, `npx regressly test --repeat 5 --no-cache` names the flaky cases. Unchanged
  cases are cached and cost nothing to rerun.
- When adding a new LLM call, add a test file for it: real inputs from the repo, checks for what the code relies on
  (JSON keys, length limits, required facts), and a few awkward cases.
- Never put API keys in test files. Running against a real model costs money; say how many cases will run first.
- Shared defaults (model, judge-model, concurrency, test folders, prices for models without a built-in price) go in
  `.regressly.yaml`. Never guess a price: ask the user or read the provider's pricing page.
- On GitHub, `uses: TejasSinha12/regressly@main` in a pull request job runs the tests against the target branch and
  posts the results as one PR comment.
