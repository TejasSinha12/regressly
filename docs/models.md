# Models

- [Providers](#providers)
- [Claude on AWS and Google Cloud](#claude-on-aws-and-google-cloud)
- [Your whole app](#your-whole-app)

## Providers

| Write | Uses | Needs |
|---|---|---|
| `anthropic:claude-opus-5-5` | Claude, through Anthropic's official SDK | `ANTHROPIC_API_KEY` |
| `openai:<model>` | OpenAI, or any compatible server | `OPENAI_API_KEY`, optional `OPENAI_BASE_URL` |
| `azure:<deployment>` | OpenAI models on Azure, by the name of your deployment | `AZURE_OPENAI_API_KEY` and `AZURE_OPENAI_ENDPOINT` (`https://my-resource.openai.azure.com`) |
| `bedrock:<model id>` | Claude and other models on Amazon Bedrock, see [below](#claude-on-aws-and-google-cloud) | `AWS_REGION`, and your AWS credentials or `AWS_BEARER_TOKEN_BEDROCK` |
| `vertex:<claude model>` | Claude on Google Vertex AI, see [below](#claude-on-aws-and-google-cloud) | your Google credentials and `ANTHROPIC_VERTEX_PROJECT_ID` |
| `gemini:<model>` | Google Gemini | `GEMINI_API_KEY` |
| `groq:<model>` | models hosted by Groq | `GROQ_API_KEY` |
| `mistral:<model>` | Mistral | `MISTRAL_API_KEY` |
| `deepseek:<model>` | DeepSeek | `DEEPSEEK_API_KEY` |
| `xai:<model>` | xAI's Grok | `XAI_API_KEY` |
| `together:<vendor/model>` | open models hosted by Together AI | `TOGETHER_API_KEY` |
| `openrouter:<vendor/model>` | any model on OpenRouter | `OPENROUTER_API_KEY` |
| `cerebras:<model>` | open models hosted by Cerebras | `CEREBRAS_API_KEY` |
| `fireworks:<model>` | open models hosted by Fireworks AI (`fireworks:accounts/fireworks/models/<model>`) | `FIREWORKS_API_KEY` |
| `nvidia:<vendor/model>` | open models hosted by NVIDIA | `NVIDIA_API_KEY` |
| `perplexity:<model>` | Perplexity's Sonar models, which search the web | `PERPLEXITY_API_KEY` |
| `huggingface:<vendor/model>` | open models through Hugging Face | `HF_TOKEN` |
| `ollama:llama3.2` | a local Ollama | Ollama running (`OLLAMA_HOST` if not on 127.0.0.1:11434) |
| `exec:<command>` | your whole app, see [below](#your-whole-app) | nothing |
| `echo` | no model: returns the prompt | nothing; free, for checking test files |

Keys come from your environment. If your app keeps them in a `.env`, add `--env .env`, or `env: .env` in
`.regressly.yaml`. A key that is already set wins, and CI without that file is fine.

`--model` overrides every file's model, which is how you compare models:

```bash
npx regressly test --model anthropic:claude-haiku-5-5 --compare .regressly/baseline.json
```

Give `--model` more than once to see them side by side, with the cases that tell them apart:

```
$ regressly test --model openai:large --model openai:small

  Model         Cases     Quality   Cost        Median answer
  openai:large  ✓ 2/2     100       $0.0027     924 ms
  openai:small  ✗ 1/2     83        $0.00027    305 ms

Where they differ
  example: refund policy
    ✓ openai:large
    ✗ openai:small  answer does not contain "30 days"
```

*(Real regressly output against a local stand-in server with made-up prices. No real model was called.)*

`--html <file>` writes a page with every case and the models' full answers next to each other, for choosing by reading.
`--markdown <file>` writes the same table for a pull request, and `--json` prints every run in full. One judge grades all
the models, so a file with `judge` checks needs a `judge-model` (or a `model` of its own).

Cost is reported for Claude models from Anthropic's published prices, and local `ollama:` models cost $0. For other
models, add their price to `.regressly.yaml` ([Project settings](commands.md#project-settings)); until then they report tokens only.

## Claude on AWS and Google Cloud

An app that calls Claude through a cloud should be tested there too, with the model id it uses:

```yaml
model: bedrock:us.anthropic.claude-sonnet-5-6    # an inference profile, or anthropic.claude-opus-5-5
model: vertex:claude-opus-5-5                    # older models have a date: claude-haiku-4-5@20251001
```

Both go through Anthropic's SDK for that cloud, which isn't installed with regressly because it brings the cloud's own libraries
along. If your app doesn't have it yet:

```bash
npm install --save-dev @anthropic-ai/bedrock-sdk    # or @anthropic-ai/vertex-sdk
```

- **Bedrock** uses `AWS_BEARER_TOKEN_BEDROCK` (a Bedrock API key) when it is set, and otherwise the AWS credentials of the machine.
  An id with a region or a version in it is asked at `bedrock-runtime`, and a plain `anthropic.claude-...` at `bedrock-mantle`.
  Version 1 of Anthropic's package works with Claude 4.7 and newer. For an older Claude, install `@anthropic-ai/bedrock-sdk@0`.
- **Other models on Bedrock**, such as `bedrock:openai.gpt-oss-120b-1:0`, need no package but always the API key. They must be ones
  that Bedrock offers through its OpenAI-compatible Chat Completions API.
- **Vertex** uses the login of `gcloud auth application-default login`. `CLOUD_ML_REGION` is `global` unless you set it. For Gemini,
  use `gemini:`.
- The clouds have prices of their own, so cost is only shown after you add them to `prices:` in `.regressly.yaml`.

## Your whole app

A prompt can be fine and the app still answer wrong, because the search found the wrong page or a tool was never called.
`exec:` runs the app itself. The prompt is the command's standard input, and what it prints is the answer:

```yaml
# regressly/support-app.yaml
model: exec:python app/answer.py
judge-model: anthropic:claude-haiku-5-5   # only for judge checks; the app can't grade itself
prompt: "{{question}}"
cases:
  - name: refund
    vars: { question: Can I get a refund? }
    expect:
      - contains: 30 days
```

[examples/whole-app](../examples/whole-app) is a small app that runs without a key, and a broken search that its tests catch.

The command runs in the folder you start regressly in, once per case. Exit code 0 means it answered; anything else is reported
with the last lines of its error output. Two files are there for apps that need more:

- `$REGRESSLY_REQUEST` holds everything the case sends, as JSON: `prompt`, `system`, `history`, `attachments` and so on.
- To `$REGRESSLY_RESULT` the app can write what else happened, as JSON:
  `{ "toolCalls": [{ "name": "get_order", "input": { "id": "123" } }], "inputTokens": 900, "outputTokens": 80, "cost": 0.002 }`.
  `tool-call` checks (with the `tools:` in the test file), `max-cost` and `--budget` use it.

Two things differ from a model. Answers are never saved, since the app can change while the command stays the same. And
`--compare main` can't run the app as it was on main, so compare with a saved run instead:

```bash
npx regressly test --out .regressly/baseline.json        # on main; commit the file
npx regressly test --compare .regressly/baseline.json    # on your branch
```

In the GitHub Action that is `with: { compare: .regressly/baseline.json }`. A test file with `exec:` runs a command on your machine,
like a script in `package.json`, so read test files from others before you run them.

regressly doesn't know which files are behind the command. Name them, and `--watch` runs the tests again when you save one:

```yaml
model: exec:python app/answer.py
app-files: ../app          # a file, a folder, or a list, from the test file
```

Hidden files and folders like `node_modules` are left out, and so is what the app writes there while it answers. `init --ci` also
reads `app-files`, so the script behind a `run:` check can start the tests on a pull request.
