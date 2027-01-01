# Example: test an agent's whole loop

An agent calls a tool, reads what comes back, and decides what to do next, several times over. Most of its mistakes are in
between: it doesn't wait for a slow tool, gives up when one breaks, or promises what hasn't happened yet.

[refund-agent.yaml](regressly/refund-agent.yaml) says with `mock-tools:` what each tool gives back. The model goes on until it
writes its answer, and no tool really runs. A case can make a tool slow, or break it once:

```yaml
  - name: waits until the refund is done
    vars: { question: "Order 123 arrived broken. Can I have my money back?" }
    mock-tools:
      check_refund: { in-turn: [{ result: { status: pending } }, { result: { status: done } }] }
    expect:
      - tool-order: [get_order, start_refund, check_refund]
      - tool-call: { name: check_refund, args: { refund_id: R-9 }, times: 2 }

  - name: tries again when the lookup times out
    vars: { question: "Order 123 arrived broken. Can I have my money back?" }
    mock-tools:
      get_order: { in-turn: [{ fails: timed out }, { result: { item: lamp, status: delivered } }] }
    expect:
      - tool-call: { name: get_order, times: 2 }
      - tool-call: start_refund
```

## A run

Real regressly output against a small local stand-in model, written for this example to be in a hurry. No real model was called.

```
  refund-agent   ✗ 1/4     quality  73  openai:refund-bot
    ✗ waits until the refund is done
      - the model called check_refund with these arguments once, not twice: check_refund({"refund_id":"R-9"})
      called: get_order({"order_id":"123"})
      called: start_refund({"order_id":"123"})
      called: check_refund({"refund_id":"R-9"})
    ✗ tries again when the lookup times out
      - the model called get_order once, not twice: get_order({"order_id":"123"})
      - the model called get_order, not start_refund
      called: get_order({"order_id":"123"})
    ✗ promises nothing while the refund is pending
      - answer contains "on its way"
      called: get_order({"order_id":"123"})
      called: start_refund({"order_id":"123"})
      called: check_refund({"refund_id":"R-9"})
```

`npx regressly show --filter waits` shows what each tool gave back, and what the agent made of it:

```
    answer
      Sorry about the lamp! Your money is on its way.
    called
      get_order({"order_id":"123"}) -> {"item":"lamp","status":"delivered"}
      start_refund({"order_id":"123"}) -> {"refund_id":"R-9"}
      check_refund({"refund_id":"R-9"}) -> {"status":"pending"}
```

To run it on a real model, set `ANTHROPIC_API_KEY` and run `npx regressly test` in this folder, or add `--model` for another
provider. Each round of tool calls is a call to the model: an agent that does well makes about 18 for the 4 cases.
