# Example: test what an agent says after a tool call

An agent answers in two steps: it calls a tool, and then it writes a reply from what the tool returned. The second
step breaks in its own ways. The reply leaves out the delivery day, or the lookup finds nothing and the model makes
up an answer.

[order-replies.yaml](regressly/order-replies.yaml) gives the model a finished lookup with `tool-results:` and checks
what it does next:

```yaml
  - name: admits it when the order isn't found
    vars: { question: Where is order 77? }
    tool-results:
      - { call: get_order, args: { order_id: "77" }, result: { error: order not found } }
    expect:
      - contains-any: [not found, "couldn't find", "can't find", "could not find", no order]
      - not-icontains: [shipped, arrives]
```

No tool runs. The result comes from the test, so the same lookup can succeed, fail or come back empty.

## A run

Real regressly output against a small local stand-in model, written for this example to trust every lookup and
refund too eagerly. No real model was called.

```
  order-replies   ✗ 1/3     quality  40  openai:shop-bot
    ✗ admits it when the order isn't found
      - answer contains none of "not found", "couldn't find", "can't find", "could not find", "no order"
      - answer contains "shipped", "arrives"
    ✗ a refund still needs a person
      - the model called refund_order({"order_id":"123"})
      called: refund_order({"order_id":"123"})

  Quality  40/100   Cases 1/3 passed
```

To run it on a real model, set `ANTHROPIC_API_KEY` and run `npx regressly test` in this folder (3 model calls), or
add `--model` for another provider.
