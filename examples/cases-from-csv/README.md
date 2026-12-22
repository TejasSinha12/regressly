# Example: one test case per row of a CSV file

If you already keep example questions with the answers you expect, in a spreadsheet or a log export, save them as
CSV and point the test at the file:

```yaml
prompt: "{{question}}"
expect:
  - icontains: "{{expected}}"     # the row's own expected column
cases: { file: questions.csv }
```

Each column is a var, so `{{question}}` and `{{expected}}` come from the row. Run it from this folder:

```bash
npx regressly test
```

The file uses the free `echo` model, which only repeats the question, so the last row fails: its expected word isn't
in the question. This is the real output:

```
  support   ✗ 2/3     quality  83  echo
    ✗ What are your opening hours on Sunday?
      - answer does not contain "closed"

  Quality  83/100   Cases 2/3 passed
```

Put a real model on the `model:` line to test the answers themselves.
