# Example: test the tools your Python agent gives the model

An agent's tools are part of its prompt: the model picks a tool from its name, its description and its parameters.
Rename a parameter, reword a docstring or tighten a `Literal`, and the model may stop calling the tool, or call it
with the wrong arguments. Nothing crashes. This test points at the app's real tools, so it sees every such change:

```yaml
system: { file: ../app/agent.py, name: SYSTEM_PROMPT }
tools: { file: ../app/agent.py, name: TOOLS }   # [get_order, search_help, HandOff]
```

```
python-tools/
  app/agent.py                  the app: a prompt, two @tool functions and a Pydantic model given as a tool
  regressly/support-agent.yaml  the test
```

regressly reads the tools from the code without running Python. `@tool` functions (LangChain) become tools named
after the function, with the docstring as the description and the type hints as parameters; `config:
RunnableConfig` is left out, as LangChain does. `@tool(parse_docstring=True)` takes each parameter's description
from `Args:`. The Pydantic model `HandOff` becomes a tool named `HandOff`, its `Literal` an enum and its `Field`
description the parameter's description. The OpenAI Agents SDK's `@function_tool` works too.

## Find the tools

`regressly scan` lists the prompts and tools it can read, each with the line to paste into a test. Real output,
from this folder:

```
$ npx regressly scan app
Found 1 prompt regressly can read from the code:

  app/agent.py:9  SYSTEM_PROMPT
    "You are the support agent for Spoke & Chain, a bike shop. Look up orders before you tal..."
    prompt: { file: ../app/agent.py, name: SYSTEM_PROMPT }

Found 4 tool lists the app gives the model:

  app/agent.py:15  get_order  (1 tool: get_order)
    tools: { file: ../app/agent.py, name: get_order }

  app/agent.py:21  search_help  (1 tool: search_help)
    tools: { file: ../app/agent.py, name: search_help }

  app/agent.py:31  HandOff  (1 tool: HandOff)
    tools: { file: ../app/agent.py, name: HandOff }

  app/agent.py:38  TOOLS  (3 tools: get_order, search_help, HandOff)
    tools: { file: ../app/agent.py, name: TOOLS }
```

`regressly test --list` shows what the test file loaded, without calling a model:

```
$ npx regressly test --list
regressly/support-agent.yaml  support-agent  echo
  tools: get_order, search_help, HandOff
  looks up the order before answering  2 checks
  searches help for a how-to question  1 check
  hands refunds to a person            1 check

3 cases in 1 file. Nothing was run.
```

## Run it

```bash
npx regressly test
```

The file uses the free `echo` model, which repeats the message and never calls a tool, so every tool check fails.
That still proves the wiring: the prompt and all three tools load from the code. Real output:

```
Running 3 cases from 1 file...

  support-agent   ✗ 0/3     quality  25  echo
    ✗ looks up the order before answering
      - the model called no tool (it answered "Where is my order SC-1042?")
    ✗ searches help for a how-to question
      - the model called no tool (it answered "How do I adjust my rear brakes?")
    ✗ hands refunds to a person
      - the model called no tool (it answered "The frame arrived cracked and I want my money bac…")

  Quality  25/100   Cases 0/3 passed

3 cases failed.
```

Set `model:` to a model that calls tools (Claude, OpenAI, or an Ollama model with tool support) to test the agent
itself. Then save a baseline and compare each change to a tool against it:

```bash
npx regressly test --out baseline.json
# edit a docstring or a parameter in app/agent.py
npx regressly test --compare baseline.json
```
