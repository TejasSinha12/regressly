# Example: test the prompt file your app really uses

Many apps keep prompts in their own files (`prompts/summarize.md`, or one `system.md` per pattern, as
[fabric](https://github.com/danielmiessler/fabric) does). Copying that text into a test means the test keeps
passing while the real prompt changes. Point the test at the file instead:

```yaml
system: { file: ../prompts/summarize.md }   # relative to the test file
prompt: "{{article}}"
cases:
  - name: tide pools article
    vars:
      article: { file: fixtures/tide-pools.txt }   # long inputs live in files too
```

```
summarize-prompt-file/
  prompts/summarize.md            the app's prompt
  regressly/summarize.yaml        the test
  regressly/fixtures/*.txt        inputs
```

Run it from this folder:

```bash
npx regressly test
```

The file uses the free `echo` model, which only repeats the input. That's enough to check the test file is
wired up (files found, placeholders filled), and this is the real output:

```
  summarize   ✗ 0/2     quality  64  echo
    ✗ tide pools article
      - answer is missing "ONE SENTENCE SUMMARY:", "MAIN POINTS:", "TAKEAWAYS:"
      - the echo model can't judge. Set "judge-model" (e.g. anthropic:claude-haiku-5-5)
    ✗ too short to summarize
      - answer is missing "ONE SENTENCE SUMMARY:", "MAIN POINTS:", "TAKEAWAYS:"
      - the echo model can't judge. Set "judge-model" (e.g. anthropic:claude-haiku-5-5)
```

Set `model:` to a real model to test the prompt itself. Then save a baseline and compare every prompt edit with it:

```bash
npx regressly test --out .regressly/baseline.json
# edit prompts/summarize.md
npx regressly test --compare .regressly/baseline.json   # or --compare main
```

With `--compare main`, regressly reads both the test file and `prompts/summarize.md` as they are on main, so
the comparison is old prompt against new prompt.

Paths must be relative and stay inside the folder you run regressly from, so a test file can't send files
from elsewhere on your machine to a model.
