# Example: a chat that must not forget

Many chat apps send the model only the last few messages, to save tokens. One question in a test doesn't show what that breaks.
You see it in the third message, when the bot has forgotten the order.

[order-bot.yaml](regressly/order-bot.yaml) holds a whole chat. After each answer it sends the customer's next message, and checks
every answer:

```yaml
cases:
  - name: keeps the order in mind
    vars: { first: "Hi! I'd like two loaves for Saturday, please." }
    expect:
      - contains: $12
    then:
      - user: Make it three.
        expect:
          - contains: $18
          - contains: Saturday
      - user: Great. What do I pay, and when can I pick them up?
        expect:
          - contains: $18
          - contains: Saturday
```

`no-new: [numbers]` at the top of the file counts for all three answers. It fails when the bot names a price that is neither in its
[prompt](prompts/shop.md) nor in the chat.

[app/order-bot.mjs](app/order-bot.mjs) is a small bot that follows simple rules, so the example runs without a key and without a
model.

## A run

```bash
npx regressly test
```

passes. Now "save tokens": in `app/order-bot.mjs`, change `KEEP = 20` to `KEEP = 1`, so the bot reads only the newest message. Real
output:

```
  order-bot   ✗ 0/1     quality  64  exec:node app/order-bot.mjs
    ✗ keeps the order in mind
      - answer 2 does not contain "Saturday"
      - answer 3 has 60, which the model was not sent
      - answer 3 does not contain "$18"
      - answer 3 does not contain "Saturday"
```

The first answer is still right, so a test with one question would have passed. `npx regressly show` prints the chat as it went:

```
      That is $12 for Saturday. Anything else?

      [user] Make it three.

      That is $18 for Friday. Anything else?

      [user] Great. What do I pay, and when can I pick them up?

      That is $60 for Friday. Anything else?
```

To test a prompt instead of an app, set `model:` to a real model such as `anthropic:claude-haiku-5-5`. The rest of the file stays the
same.
