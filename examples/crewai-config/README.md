# Example: test the prompts of a CrewAI app

A CrewAI app keeps its prompts in `config/agents.yaml` and `config/tasks.yaml`. The test reads them there by their keys, so
it sends the texts the crew sends, and a reworded backstory is tested on the next run:

```yaml
backstory: { file: ../config/agents.yaml, name: reply_writer.backstory, format: true }   # its {shop} is a var
```

```
crewai-config/
  config/agents.yaml            the app: one agent
  config/tasks.yaml             and its task
  regressly/write-reply.yaml    the test
```

CrewAI puts sentences of its own around these texts ("Your personal goal is: ..."). The test has them written out, copied from
CrewAI's `translations/en.json`. They can differ in your version; the texts that you change are read from your files.
This is the prompt of an agent without tools: with tools, CrewAI also explains how to call them.

## Run it

```bash
npx regressly test --list --verbose              # shows the full prompt of each case, free
npx regressly test --model anthropic:claude-haiku-5-5
npx regressly test --compare main                # did the new wording make a reply worse?
```

`npx regressly scan` lists the agents and tasks of your own app, and `npx regressly init --prompt write_reply.description`
starts a test file for one.
