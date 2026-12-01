## Prompt regression tests (regressly)

This project tests its LLM prompts with [regressly](https://github.com/TejasSinha12/regressly). Test files live in
`regressly/`, one YAML file per prompt, copying the prompt exactly as the app sends it.

- Before changing a prompt, the model, or code that builds a prompt, make sure `.regressly/baseline.json` exists
  (`npx regressly test --out .regressly/baseline.json`).
- After the change, run `npx regressly test --compare .regressly/baseline.json`. Exit code 1 means a case that
  passed now fails, or quality dropped: fix or undo the change. Don't edit tests just to make them pass.
- When adding a new LLM call, add a test file for it: real inputs from the repo, checks for what the code relies on
  (JSON keys, length limits, required facts), and a few awkward cases.
- Never put API keys in test files. Running against a real model costs money; say how many cases will run first.
