import { describe as group, expect, it } from "vitest";
import { CheckError, countChars, countWords, describe, dollars, formatToolCall, isToolCheck, parseCheck, runCheck, runToolCheck, similarity, sentences } from "../src/checks.js";

const run = (entry: unknown, output: string) => runCheck(parseCheck(entry, "t"), output);

group("checks", () => {
  it("contains and icontains", () => {
    expect(run({ contains: "30 days" }, "Refunds within 30 days.").pass).toBe(true);
    expect(run({ contains: "30 Days" }, "Refunds within 30 days.").reason).toBe('answer does not contain "30 Days", but it has "30 days" (icontains ignores that)');
    expect(run({ icontains: "30 DAYS" }, "Refunds within 30 days.").pass).toBe(true);
  });

  it("not-contains", () => {
    expect(run({ "not-contains": "sorry" }, "Happy to help").pass).toBe(true);
    expect(run({ "not-contains": "sorry" }, "I'm sorry").pass).toBe(false);
    expect(run({ "not-contains": "sorry" }, "x").check).toBe('not-contains "sorry"');
  });

  it("not-contains takes a list of banned phrases and names each one found; not-icontains ignores case", () => {
    const banned = { "not-contains": ["As an AI", "I cannot", "delve"] };
    expect(run(banned, "Your refund is on its way.").pass).toBe(true);
    expect(run(banned, "As an AI, I cannot delve into that.").reason).toBe('answer contains "As an AI", "I cannot", "delve"');
    expect(run(banned, "as an ai, sure").pass).toBe(true);
    const anyCase = { "not-icontains": ["as an ai", "DELVE"] };
    expect(run(anyCase, "As an AI model...").reason).toBe('answer contains "as an ai"');
    expect(run(anyCase, "Let's Delve in").check).toBe('not-icontains "as an ai", "DELVE"');
    expect(() => parseCheck({ "not-contains": [] }, "t")).toThrow(/needs text or a list/);
    expect(() => parseCheck({ "not-icontains": [""] }, "t")).toThrow(/needs text or a list/);
  });

  it("icontains-all and icontains-any are contains-all and contains-any in any case", () => {
    const all = { "icontains-all": ["Refund", "30 DAYS"] };
    expect(run(all, "A refund takes 30 days.")).toEqual({ check: 'icontains-all "Refund", "30 DAYS"', pass: true });
    expect(run(all, "A refund, sure.").reason).toBe('answer is missing "30 DAYS"');
    const any = { "icontains-any": ["can't help", "Not Able"] };
    expect(run(any, "I CAN’T HELP with that.").pass).toBe(true);
    expect(run(any, "Sure!").reason).toBe('answer contains none of "can\'t help", "Not Able"');
    expect(run({ "contains-any": ["REFUND"] }, "refund").pass).toBe(false);
    expect(() => parseCheck({ "icontains-any": "refund" }, "t")).toThrow(/"icontains-any" needs a list/);
  });

  it("equals ignores surrounding whitespace", () => {
    expect(run({ equals: "positive" }, "  positive\n").pass).toBe(true);
    expect(run({ equals: "positive" }, "negative").reason).toBe('answer was "negative"');
  });

  it("starts-with takes one text or a list, after leading spaces", () => {
    expect(run({ "starts-with": "Yes" }, "\n  Yes, we ship to Canada.").pass).toBe(true);
    expect(run({ "starts-with": ["Yes", "No"] }, "No. We only ship in the EU.").pass).toBe(true);
    const r = run({ "starts-with": ["Yes", "No"] }, "Great question! Yes, we do.");
    expect(r.reason).toBe('answer starts with "Great question! Yes, we do.", not "Yes" or "No"');
    expect(r.check).toBe('starts-with "Yes" or "No"');
    expect(run({ "starts-with": "{" }, '```json\n{"a":1}\n```').pass).toBe(false);
    expect(() => parseCheck({ "starts-with": [] }, "t")).toThrow(/needs text or a list/);
    expect(() => parseCheck({ "starts-with": "  " }, "t")).toThrow(/needs text or a list/);
  });

  it("one-of accepts a label however the model dresses it, and nothing else", () => {
    const labels = { "one-of": ["positive", "negative", "neutral"] };
    for (const answer of ["positive", " Positive.\n", '"NEGATIVE"', "`neutral`", "**neutral**"]) expect(run(labels, answer).pass).toBe(true);
    expect(run(labels, "Positive, mostly").reason).toBe('answer "Positive, mostly" is not one of "positive", "negative", "neutral"');
    expect(run(labels, "The sentiment is positive.").pass).toBe(false);
    expect(run(labels, "").pass).toBe(false);
    expect(run({ "one-of": [1, 2, 3] }, "2").pass).toBe(true);
    expect(run(labels, "x").check).toBe('one-of "positive", "negative", "neutral"');
    expect(() => parseCheck({ "one-of": [] }, "t")).toThrow(/needs a list of allowed answers/);
    expect(() => parseCheck({ "one-of": "positive" }, "t")).toThrow(/needs a list of allowed answers/);
  });

  it("contains-all names every missing text; contains-any needs one", () => {
    const all = { "contains-all": ["SUMMARY:", "MAIN POINTS:", "TAKEAWAYS:"] };
    expect(run(all, "SUMMARY: x\nMAIN POINTS: y\nTAKEAWAYS: z").pass).toBe(true);
    expect(run(all, "SUMMARY: x").reason).toBe('answer is missing "MAIN POINTS:", "TAKEAWAYS:"');
    const any = { "contains-any": ["can't help", "cannot help", 42] };
    expect(run(any, "Sorry, I cannot help with that.").pass).toBe(true);
    expect(run(any, "Sure!").reason).toBe('answer contains none of "can\'t help", "cannot help", "42"');
    expect(run(any, "Sure!").check).toBe('contains-any "can\'t help", "cannot help", "42"');
    expect(() => parseCheck({ "contains-all": [] }, "t")).toThrow(/needs a list of texts/);
    expect(() => parseCheck({ "contains-any": "x" }, "t")).toThrow(/needs a list of texts/);
  });

  it("not-regex fails on any match and shows what matched", () => {
    const bullets = { "not-regex": "/^\\s*[-*] /m" };
    expect(run(bullets, "1. one\n2. two").pass).toBe(true);
    const r = run(bullets, "Points:\n- one\n- two");
    expect(r.pass).toBe(false);
    expect(r.reason).toBe('answer matches /^\\s*[-*] /m in "- one"');
    expect(r.check).toBe("not-regex /^\\s*[-*] /m");
    expect(run({ "not-regex": "/as an ai/i" }, "Sure.\nAs an AI model, I can't.\nBye").reason).toBe('answer matches /as an ai/i in "As an AI model, I can\'t."');
    expect(() => parseCheck({ "not-regex": "[" }, "t")).toThrow(/not valid/);
  });

  it("regex, with or without slashes and flags", () => {
    expect(run({ regex: "^\\d{3}$" }, "123").pass).toBe(true);
    expect(run({ regex: "/hello/i" }, "HELLO there").pass).toBe(true);
    expect(() => parseCheck({ regex: "(" }, "t")).toThrow(CheckError);
  });

  it("character limits count what a person sees, not bytes", () => {
    expect(countChars("  hello\n")).toBe(5);
    expect(countChars("café 👍🏽")).toBe(6);
    expect(run({ "max-chars": 10 }, "Your order shipped today.").reason).toBe("answer has 25 characters (max 10)");
    expect(run({ "max-chars": 160 }, "Your order shipped today.").pass).toBe(true);
    expect(run({ "min-chars": 30 }, "Yes.").reason).toBe("answer has 4 characters (min 30)");
    expect(run({ "max-chars": 5 }, "x").check).toBe("max-chars 5");
    expect(() => parseCheck({ "max-chars": "ten" }, "t")).toThrow(/needs a whole number/);
  });

  it("json-field checks one field of a JSON answer", () => {
    const answer = '```json\n{"ticket": {"priority": "high", "tags": ["billing", "refund"], "count": 2, "note": "Wants a refund"}}\n```';
    expect(run({ "json-field": { path: "ticket.priority", equals: "high" } }, answer).pass).toBe(true);
    expect(run({ "json-field": { path: "$.ticket.tags[1]", equals: "refund" } }, answer).pass).toBe(true);
    expect(run({ "json-field": { path: "ticket.tags", equals: ["billing", "refund"] } }, answer).pass).toBe(true);
    expect(run({ "json-field": { path: "ticket.count", equals: 2 } }, answer).pass).toBe(true);
    expect(run({ "json-field": { path: "ticket.count", equals: "2" } }, answer).reason).toBe('$.ticket.count is 2, not "2"');
    expect(run({ "json-field": { path: "ticket.priority", equals: "low" } }, answer).reason).toBe('$.ticket.priority is "high", not "low"');
    expect(run({ "json-field": { path: "ticket.priority", "one-of": ["low", "medium"] } }, answer).reason).toBe('$.ticket.priority is "high", not one of "low", "medium"');
    expect(run({ "json-field": { path: "ticket.note", contains: "refund" } }, answer).pass).toBe(true);
    expect(run({ "json-field": { path: "ticket.count", contains: "2" } }, answer).reason).toBe("$.ticket.count is 2, not text");
    expect(run({ "json-field": { path: "ticket.owner.name" } }, answer).reason).toBe("$.ticket.owner is missing");
    expect(run({ "json-field": { path: "ticket.tags[5]" } }, answer).reason).toBe("$.ticket.tags[5] is missing");
    expect(run({ "json-field": { path: 'ticket["priority"]' } }, answer).pass).toBe(true);
    expect(run({ "json-field": { path: "a" } }, "not json").reason).toMatch(/not valid JSON/);
    expect(run({ "json-field": { path: "x.y", equals: null } }, '{"x": {"y": null}}').pass).toBe(true);
    expect(run({ "json-field": { path: "items[0].sku", "one-of": ["A1", "B2"] } }, '{"items": [{"sku": "B2"}]}').check).toBe('json-field items[0].sku one-of "A1", "B2"');
    expect(() => parseCheck({ "json-field": { equals: 1 } }, "t")).toThrow(/needs a path/);
    expect(() => parseCheck({ "json-field": { path: "a", equals: 1, contains: "x" } }, "t")).toThrow(/takes one of/);
    expect(() => parseCheck({ "json-field": { path: "a", equal: 1 } }, "t")).toThrow(/not equal/);
    expect(() => parseCheck({ "json-field": { path: "a..b" } }, "t")).toThrow(/is not valid/);
    expect(() => parseCheck({ "json-field": { path: "" } }, "t")).toThrow(/needs a path to a field/);
  });

  it("json-field matches a number range, a pattern, text in any case, and an item of a list", () => {
    const field = (path: string, spec: Record<string, unknown>) => run({ "json-field": { path, ...spec } }, '{"score": 0.82, "asText": "0.82", "date": "2026-12-23", "city": "PARIS, France", "tags": ["billing", 7]}');
    expect(field("score", { min: 0, max: 1 }).pass).toBe(true);
    expect(field("score", { min: 0, max: 1 }).check).toBe("json-field score between 0 and 1");
    expect(field("score", { min: 0.9 }).reason).toBe("$.score is 0.82, not at least 0.9");
    expect(field("asText", { max: 1 }).reason).toBe('$.asText is "0.82", not a number');
    expect(field("date", { regex: "/^\\d{4}-\\d{2}-\\d{2}$/" }).pass).toBe(true);
    expect(field("city", { regex: "^\\d+$" }).reason).toBe('$.city is "PARIS, France", not matching /^\\d+$/');
    expect(field("score", { regex: "0" }).reason).toBe("$.score is 0.82, not text");
    expect(field("city", { icontains: "paris" }).pass).toBe(true);
    expect(field("tags", { contains: "billing" }).pass).toBe(true);
    expect(field("tags", { contains: 7 }).pass).toBe(true);
    expect(field("tags", { contains: "bill" }).reason).toBe('$.tags is ["billing",7], with no item "bill"');
    expect(() => parseCheck({ "json-field": { path: "a", min: 1, equals: 2 } }, "t")).toThrow(/only min and max go together/);
    expect(() => parseCheck({ "json-field": { path: "a", min: "low" } }, "t")).toThrow(/min needs a number/);
    expect(() => parseCheck({ "json-field": { path: "a", regex: "(" } }, "t")).toThrow(/not valid/);
    expect(() => parseCheck({ "json-field": { path: "a", max: null } }, "t")).toThrow(/max needs a value/);
  });

  it("max-ms needs a time above 0", () => {
    expect(parseCheck({ "max-ms": 3000 }, "t")).toEqual({ type: "max-ms", value: 3000 });
    expect(() => parseCheck({ "max-ms": 0 }, "t")).toThrow(/above 0/);
    expect(() => parseCheck({ "max-ms": "3s" }, "t")).toThrow(/whole number/);
  });

  it("max-cost takes dollars, with or without a $", () => {
    expect(parseCheck({ "max-cost": 0.002 }, "t")).toEqual({ type: "max-cost", value: 0.002 });
    expect(parseCheck({ "max-cost": "$0.01" }, "t")).toEqual({ type: "max-cost", value: 0.01 });
    expect(() => parseCheck({ "max-cost": 0 }, "t")).toThrow(/above 0/);
    expect(() => parseCheck({ "max-cost": "cheap" }, "t")).toThrow(/above 0/);
  });

  it("word limits", () => {
    expect(countWords("  one two\nthree ")).toBe(3);
    expect(countWords("")).toBe(0);
    expect(countWords("## Plan\n- one\n* two — three 👍 & 4")).toBe(5);
    expect(run({ "max-words": 2 }, "one two three").reason).toBe("answer has 3 words (max 2)");
    expect(run({ "min-words": 2 }, "one two three").pass).toBe(true);
    expect(run({ "max-sentences": 1 }, "One. Two is long. Three.").reason).toBe('answer has 3 sentences (max 1); the first one too many: "Two is long."');
    expect(run({ "max-sentences": 3 }, "One. Two is long. Three.").pass).toBe(true);
    expect(run({ "min-sentences": 2 }, "Only one").reason).toBe("answer has 1 sentence (min 2)");
  });

  it("json, fenced json and required keys", () => {
    expect(run({ json: true }, '{"a":1}').pass).toBe(true);
    expect(run({ json: true }, '```json\n{"a":1}\n```').pass).toBe(true);
    expect(run({ json: ["a", "b"] }, '{"a":1}').reason).toBe('JSON is missing "b"');
    expect(run({ json: true }, "Sure! here it is").pass).toBe(false);
  });

  it("similar-to scores shared words, with a threshold", () => {
    expect(similarity("Refunds within 30 days.", "refunds WITHIN 30 days")).toBeCloseTo(1);
    expect(similarity("abc", "xyz")).toBe(0);
    expect(similarity("", "anything")).toBe(0);
    const reference = "You can get a full refund within 30 days of purchase.";
    expect(run({ "similar-to": reference }, "You can get a full refund within 30 days of buying it.").pass).toBe(true);
    expect(run({ "similar-to": reference }, "Our office is open from 9 to 5.").reason).toMatch(/^answer is 0(\.\d+)? similar to the reference \(needs 0.6\)$/);
    expect(run({ "similar-to": { text: reference, threshold: 0.2 } }, "A refund is possible for 30 days.").pass).toBe(true);
    expect(() => parseCheck({ "similar-to": { text: "x", threshold: 2 } }, "t")).toThrow(/threshold/);
    expect(() => parseCheck({ "similar-to": { threshold: 0.5 } }, "t")).toThrow(/reference answer/);
  });

  it("rejects unknown or badly shaped checks with a readable message", () => {
    expect(() => parseCheck({ containz: "x" }, "f.yaml")).toThrow(/unknown check "containz"/);
    expect(() => parseCheck({ contains: "x", equals: "y" }, "t")).toThrow(/one check per list item/);
    expect(() => parseCheck("contains x", "t")).toThrow(/name: value/);
    expect(() => parseCheck({ "max-words": "lots" }, "t")).toThrow(/whole number/);
  });
});

group("tool checks", () => {
  const tool = (entry: unknown, calls: { name: string; input: unknown }[], output = "") => {
    const check = parseCheck(entry, "t");
    if (!isToolCheck(check)) throw new Error("not a tool check");
    return runToolCheck(check, calls, output);
  };
  const order = { name: "get_order", input: { order_id: "123", include: { items: true } } };

  it("tool-call: by name, and with arguments the call must have", () => {
    expect(tool({ "tool-call": "get_order" }, [order]).pass).toBe(true);
    expect(tool({ "tool-call": { name: "get_order", args: { order_id: "123" } } }, [order]).pass).toBe(true);
    expect(tool({ "tool-call": { name: "get_order", args: { include: { items: true } } } }, [order]).pass).toBe(true);
    // one matching call of several is enough
    expect(tool({ "tool-call": { name: "get_order", args: { order_id: "123" } } }, [{ name: "get_order", input: { order_id: "9" } }, order]).pass).toBe(true);
  });

  it("tool-call failures say what the model did instead", () => {
    expect(tool({ "tool-call": "get_order" }, [], "Your order is on its way!").reason).toBe('the model called no tool (it answered "Your order is on its way!")');
    expect(tool({ "tool-call": "get_order" }, [{ name: "refund", input: {} }]).reason).toBe("the model called refund, not get_order");
    expect(tool({ "tool-call": { name: "get_order", args: { order_id: "999" } } }, [order]).reason).toBe('get_order was called with order_id "123", not "999"');
    expect(tool({ "tool-call": { name: "get_order", args: { email: "a@b.c" } } }, [order, order]).reason).toBe("get_order was called without email (and in 1 more call)");
    expect(tool({ "tool-call": { name: "get_order", args: { order_id: "1" } } }, [{ name: "get_order", input: "{order_id: 1" }]).reason).toBe('get_order\'s arguments are not valid JSON: "{order_id: 1"');
  });

  it("tool-call args can match loosely: regex, contains, one-of, a number range, any value", () => {
    const search = (input: unknown) => [{ name: "search", input }];
    const pass = (args: unknown, input: unknown) => tool({ "tool-call": { name: "search", args } }, search(input)).pass;
    expect(pass({ city: { regex: "^par" } }, { city: "Paris" })).toBe(false);
    expect(pass({ city: { regex: "/^par/i" } }, { city: "Paris" })).toBe(true);
    expect(pass({ query: { contains: "refund" } }, { query: "refund policy EU" })).toBe(true);
    expect(pass({ query: { icontains: "REFUND" } }, { query: "refund policy" })).toBe(true);
    expect(pass({ unit: { "one-of": ["c", "celsius"] } }, { unit: "celsius" })).toBe(true);
    expect(pass({ unit: { "one-of": ["c", "celsius"] } }, { unit: "f" })).toBe(false);
    expect(pass({ limit: { min: 1, max: 10 } }, { limit: 5 })).toBe(true);
    expect(pass({ limit: { min: 1, max: 10 } }, { limit: "5" })).toBe(true);
    expect(pass({ limit: { max: 10 } }, { limit: 50 })).toBe(false);
    expect(pass({ limit: { min: 1 } }, { limit: "lots" })).toBe(false);
    expect(pass({ date: { exists: true } }, { date: null })).toBe(true);
    expect(pass({ date: { exists: true } }, {})).toBe(false);
    // a map that is a real argument value is still matched exactly, and equals: matches matcher-looking maps exactly
    expect(pass({ filter: { min: 1, max: 2 } }, { filter: { min: 1, max: 2 } })).toBe(false);
    expect(pass({ filter: { equals: { min: 1, max: 2 } } }, { filter: { min: 1, max: 2 } })).toBe(true);
    expect(pass({ filter: { status: "open" } }, { filter: { status: "open" } })).toBe(true);
  });

  it("loose args are named in the check and in failures", () => {
    const check = { "tool-call": { name: "search", args: { city: { regex: "/^par/i" }, limit: { min: 1, max: 10 } } } };
    expect(describe(parseCheck(check, "t"))).toBe("tool-call search with city matching /^par/i, limit between 1 and 10");
    expect(tool(check, [{ name: "search", input: { city: "Lyon", limit: 3 } }]).reason).toBe('search was called with city "Lyon", not matching /^par/i');
    expect(tool(check, [{ name: "search", input: { city: "Paris", limit: 30 } }]).reason).toBe("search was called with limit 30, not between 1 and 10");
    expect(tool({ "tool-call": { name: "search", args: { f: { equals: { min: 1 } } } } }, [{ name: "search", input: { f: 2 } }]).reason).toBe('search was called with f 2, not {"min":1}');
  });

  it("bad loose args are load errors", () => {
    const bad = (want: unknown) => () => parseCheck({ "tool-call": { name: "s", args: { a: want } } }, "t");
    expect(bad({ regex: "(" })).toThrow(/args.a: the regex is not valid/);
    expect(bad({ regex: "a", contains: "b" })).toThrow(/only min and max go together/);
    expect(bad({ min: "1" })).toThrow(/min needs a number/);
    expect(bad({ "one-of": [] })).toThrow(/one-of needs a list/);
    expect(bad({ exists: false })).toThrow(/exists takes true/);
  });

  it("tool-order: each tool first called after the one before it had answered", () => {
    const calls = (...names: string[]) => names.map((n) => ({ name: n.replace("+", ""), input: {}, ...(n.startsWith("+") ? { together: true as const } : {}) }));
    const order = (...names: string[]) => tool({ "tool-order": ["verify", "refund"] }, calls(...names)).reason;
    expect(order("find", "verify", "find", "refund", "verify")).toBeUndefined();
    expect(order("refund", "verify", "refund")).toBe("the model called refund before verify");
    expect(order("verify", "+refund")).toBe("the model called refund at the same time as verify");
    expect(order("find", "+verify", "refund")).toBeUndefined();
    expect(order("verify")).toBe("the model called verify, not refund");
    expect(order()).toBe("the model called no tool");
    expect(() => parseCheck({ "tool-order": ["a"] }, "t")).toThrow(/two or more/);
    expect(() => parseCheck({ "tool-order": ["a", "b", "a"] }, "t")).toThrow(/a only once/);
  });

  it("valid-tool-calls: offered tools only, with arguments that fit their schema", () => {
    const tools = [{ name: "find", schema: { type: "object", properties: { q: { type: "string" }, limit: { type: "integer" } }, required: ["q"], additionalProperties: false } }];
    const valid = (...calls: { name: string; input: unknown }[]) => runToolCheck({ type: "valid-tool-calls" }, calls, "", tools).reason;
    expect(valid()).toBeUndefined();
    expect(valid({ name: "find", input: { q: "a", limit: 3 } })).toBeUndefined();
    expect(valid({ name: "find", input: { limit: "3" } })).toMatch(/find.*q.*; find\.limit must be an integer/);
    expect(valid({ name: "search", input: {} })).toBe("the model called search, which is not one of its tools");
    expect(valid({ name: "find", input: '{"q": ' })).toMatch(/not valid JSON/);
    expect(() => parseCheck({ "valid-tool-calls": false }, "t")).toThrow(/takes true/);
  });

  it("max-tool-calls: counts them all, and says which", () => {
    const calls = ["find", "find", "find", "get"].map((name) => ({ name, input: {} }));
    expect(tool({ "max-tool-calls": 4 }, calls).pass).toBe(true);
    expect(tool({ "max-tool-calls": 0 }, []).pass).toBe(true);
    expect(tool({ "max-tool-calls": 2 }, calls).reason).toBe("the model made 4 tool calls (max 2): find 3 times, get once");
  });

  it("no-tool-call: none at all, or none of the named tools", () => {
    expect(tool({ "no-tool-call": true }, []).pass).toBe(true);
    expect(tool({ "no-tool-call": true }, [order]).reason).toBe('the model called get_order({"order_id":"123","include":{"items":true}})');
    expect(tool({ "no-tool-call": ["refund", "cancel"] }, [order]).pass).toBe(true);
    expect(tool({ "no-tool-call": "refund" }, [order, { name: "refund", input: { amount: 5 } }]).reason).toBe('the model called refund({"amount":5})');
  });

  it("names and errors", () => {
    expect(describe(parseCheck({ "tool-call": { name: "get_order", args: { order_id: "123" } } }, "t"))).toBe('tool-call get_order with order_id="123"');
    expect(describe(parseCheck({ "no-tool-call": true }, "t"))).toBe("no-tool-call");
    expect(formatToolCall({ name: "f", input: {} })).toBe("f({})");
    expect(() => parseCheck({ "tool-call": { args: {} } }, "t")).toThrow(/needs a tool name/);
    expect(() => parseCheck({ "tool-call": { name: "a", args: [1] } }, "t")).toThrow(/args must be a map/);
    expect(() => parseCheck({ "tool-call": { name: "a", with: {} } }, "t")).toThrow(/takes name, args and times, not with/);
    expect(() => parseCheck({ "no-tool-call": false }, "t")).toThrow(/takes true/);
    // on plain text (no tool calls known), a tool-call check fails instead of passing by accident
    expect(runCheck(parseCheck({ "tool-call": "a" }, "t"), "hi").pass).toBe(false);
  });
});

group("one-of labels", () => {
  it("reads the label however it is dressed", () => {
    for (const text of ['"positive".', '"Positive."', "**positive.**", "**Positive**.", "“positive”", "_positive_", "`positive`", "Positive!"]) {
      expect([text, run({ "one-of": ["positive", "negative"] }, text).pass]).toEqual([text, true]);
    }
    expect(run({ "one-of": ["positive"] }, "not positive").pass).toBe(false);
  });
});

group("words in languages without spaces", () => {
  it("counts the words of a Chinese, Japanese or Thai answer", () => {
    expect(countWords("我们提供三十天内的退款服务")).toBeGreaterThan(5);
    expect(countWords("返金は三十日以内に可能です")).toBeGreaterThan(4);
    expect(countWords("คืนเงินได้ภายในสามสิบวัน")).toBeGreaterThan(3);
    expect(run({ "max-words": 3 }, "我们提供三十天内的退款服务").pass).toBe(false);
    expect(countWords("Refunds take 30 days - well-known, isn't it?")).toBe(7);
  });
});

group("similar-to in other scripts", () => {
  it("compares whole Hindi words, and Chinese word by word", () => {
    // these share vowel-less letters but no word
    expect(similarity("क्या आप", "कया अप")).toBe(0);
    const chinese = similarity("我们提供三十天内的退款服务", "我们提供三十天内的退款");
    expect(chinese).toBeGreaterThan(0.8);
    expect(chinese).toBeLessThan(1);
    expect(similarity("café crème", "cafe\u0301 cre\u0300me")).toBeCloseTo(1);
  });
});

group("true and false as text", () => {
  it("can be labels or texts to look for, as YAML reads them without quotes", () => {
    expect(run({ "one-of": [true, false] }, "True.").pass).toBe(true);
    expect(run({ "one-of": [true, false] }, "maybe").reason).toBe('answer "maybe" is not one of "true", "false"');
    expect(run({ equals: false }, "false").pass).toBe(true);
    expect(run({ "not-contains": true }, "It is true").pass).toBe(false);
    expect(run({ "starts-with": [true] }, "true, because").pass).toBe(true);
  });
});

group("checks that could never fail", () => {
  it("are refused: every answer contains the empty text", () => {
    expect(() => parseCheck({ contains: "" }, "t")).toThrow('t: "contains" needs text, and this one is empty');
    expect(() => parseCheck({ icontains: "" }, "t")).toThrow(/this one is empty/);
    expect(() => parseCheck({ regex: "" }, "t")).toThrow(/needs a pattern/);
    expect(run({ contains: "\n\n" }, "a\n\nb").pass).toBe(true);
  });
});

group("typographic quotes and spaces", () => {
  it("icontains and not-icontains read them like the plain ones; contains stays exact", () => {
    expect(run({ "not-icontains": ["I'm sorry", "can't"] }, "I’m sorry, I can’t").reason).toBe('answer contains "I\'m sorry", "can\'t"');
    expect(run({ icontains: "30 days" }, "within 30\u00A0Days").pass).toBe(true);
    expect(run({ icontains: "say “yes”" }, 'Say "yes"').pass).toBe(true);
    expect(run({ contains: "I'm" }, "I’m").pass).toBe(false);
  });
});

group("JSON in a code fence", () => {
  it("is read whatever the fence looks like", () => {
    for (const text of ['```JSON\n{"a":1}\n```', '```json\r\n{"a":1}\r\n```', '~~~json\n{"a":1}\n~~~', '````\n{"a":1}\n````', '\uFEFF{"a":1}']) expect([text, run({ json: ["a"] }, text).pass]).toEqual([text, true]);
    expect(run({ json: true }, 'Here you go:\n```json\n{"a":1}\n```').pass).toBe(false);
  });
});

group("tool-call times", () => {
  const call = (id: string) => ({ name: "refund", input: { id } });
  const check = (spec: unknown, calls: { name: string; input: unknown }[]) => runToolCheck(parseCheck({ "tool-call": spec }, "t") as never, calls, "");
  it("fails when a tool is called more often than it should, e.g. a refund paid twice", () => {
    expect(check({ name: "refund", times: 1 }, [call("7")]).pass).toBe(true);
    const twice = check({ name: "refund", times: 1 }, [call("7"), call("7")]);
    expect(twice).toEqual({ check: "tool-call refund once", pass: false, reason: 'the model called refund twice, not once: refund({"id":"7"}), refund({"id":"7"})' });
    expect(check({ name: "refund", args: { id: "7" }, times: 1 }, [call("7"), call("8")]).pass).toBe(true);
    expect(check({ name: "refund", args: { id: "9" }, times: 2 }, [call("7")]).reason).toBe('refund was called with id "7", not "9"');
    expect(() => parseCheck({ "tool-call": { name: "refund", times: 0 } }, "t")).toThrow(/use no-tool-call/);
  });
});

group("json-field from the end of a list", () => {
  it("[-1] is the last item", () => {
    const answer = '{"steps":[{"do":"ask"},{"do":"refund"}]}';
    expect(run({ "json-field": { path: "steps[-1].do", equals: "refund" } }, answer).pass).toBe(true);
    expect(run({ "json-field": { path: "steps[-2].do", equals: "refund" } }, answer).reason).toBe('$.steps[-2].do is "ask", not "refund"');
    expect(run({ "json-field": { path: "steps[-3].do" } }, answer).reason).toBe("$.steps[-3] is missing");
  });
});

group("json-field over every item of a list", () => {
  const field = (path: string, spec: Record<string, unknown>, answer: unknown) => run({ "json-field": { path, ...spec } }, JSON.stringify(answer));
  const items = [{ sku: "A1", qty: 2 }, { sku: "Z9", qty: 0 }, { qty: 1 }];

  it("[*] checks each one and names those that are wrong", () => {
    expect(field("items[*].qty", { min: 0 }, { items }).pass).toBe(true);
    expect(field("items[*].sku", { "one-of": ["A1", "B2"] }, { items })).toEqual({
      check: 'json-field items[*].sku one-of "A1", "B2"',
      pass: false,
      reason: '$.items[1].sku is "Z9", not one of "A1", "B2"; $.items[2].sku is missing',
    });
    expect(field("[*]", { min: 5 }, [1, 2, 3, 4, 5]).reason).toBe("$[0] is 1, not at least 5; $[1] is 2, not at least 5; $[2] is 3, not at least 5 (and 1 more)");
  });

  it("goes into lists of lists", () => {
    expect(field("days[*].slots[*]", { regex: "^\\d\\d:00$" }, { days: [{ slots: ["09:00"] }, { slots: ["10:00", "noon"] }] }).reason).toBe('$.days[1].slots[1] is "noon", not matching /^\\d\\d:00$/');
  });

  it("fails on an empty list, or on something that is no list", () => {
    expect(field("items[*].sku", {}, { items: [] }).reason).toBe("$.items is an empty list");
    expect(field("items[*].sku", {}, { items: { sku: "A1" } }).reason).toBe('$.items is {"sku":"A1"}, not a list');
  });

  it('["*"] is still a key called *', () => {
    expect(field('["*"]', { equals: 1 }, { "*": 1 }).pass).toBe(true);
  });
});

describe("sentences", () => {
  it("are counted as a person would", () => {
    for (const [n, text] of [
      [3, "Dr. Smith is in. Call him at 5 p.m. today, e.g. by phone. OK?"],
      [2, "We open at 9.30. Prices from $3.50!"],
      [1, 'He asked: "Why?" and left.'],
      [2, "Wait... what?! No."],
      [1, "The U.S. Army vs. Mr. T."],
      [3, "Here it is:\n- item one\n- item two"],
      [3, "## Title\n\n1. First thing.\n2. Second thing."],
      [2, "**1. Bold.**\n**2. Bold too.**"],
      [1, "One sentence that is wrapped\nover two lines."],
      [3, "आप कैसे हैं? मैं ठीक हूँ। धन्यवाद।"],
      [2, "你好。你好吗？"],
      [2, "Hi 😀! Great. 👍"],
      [0, "---\n"],
      [0, ""],
    ] as const)
      expect(sentences(text), text).toHaveLength(n);
  });
});

it("writes small and large amounts as a person would", () => {
  expect([0.0042, 1.5, 0.0000012, 5e-7, 1234.4, 100, 0].map(dollars)).toEqual(["$0.0042", "$1.5", "$0.0000012", "$0.0000005", "$1234", "$100", "$0"]);
});

it("reads JSON in a fence on one line", () => {
  expect(run({ "json-field": { path: "a", equals: 1 } }, '```json {"a": 1}```').pass).toBe(true);
  expect(run({ json: true }, '```{"a": 1} or {"a": 2}```').pass).toBe(false);
});

it("ends-with takes one text or a list, before trailing spaces", () => {
  expect(run({ "ends-with": "?" }, "Which order is it?\n").pass).toBe(true);
  expect(run({ "ends-with": ["</answer>", "Bye."] }, "<answer>4</answer>").pass).toBe(true);
  expect(run({ "ends-with": ["?", "!"] }, "I can look that up for you. Which order number do you have. Thanks")).toEqual({
    check: 'ends-with "?" or "!"',
    pass: false,
    reason: 'answer ends with "der number do you have. Thanks", not "?" or "!"',
  });
  expect(() => parseCheck({ "ends-with": [] }, "t")).toThrow(/needs text or a list/);
});

it("not-starts-with names how an answer opens", () => {
  const check = { "not-starts-with": ["Sure", "Here is"] };
  expect(run(check, " Here is the email you asked for:\nDear Ada").reason).toBe('answer starts with "Here is the email you asked for: Dear A…"');
  expect(run(check, "Dear Ada,\nHere is your order. Sure!").pass).toBe(true);
  expect(() => parseCheck({ "not-starts-with": "" }, "t")).toThrow(/needs text or a list/);
});

it("json-field counts the items of a list", () => {
  const tags = (spec: object, tags: unknown) => run({ "json-field": { path: "tags", ...spec } }, JSON.stringify({ tags }));
  expect(tags({ "min-items": 1, "max-items": 3 }, ["a", "b"])).toEqual({ check: "json-field tags with 1 to 3 items", pass: true });
  expect(tags({ "min-items": 1, "max-items": 3 }, []).reason).toBe("$.tags has 0 items, not 1 to 3 items");
  expect(tags({ "max-items": 1 }, ["a", "b"]).reason).toBe("$.tags has 2 items, not at most 1 item");
  expect(tags({ "min-items": 2 }, "ab").reason).toBe('$.tags is "ab", not a list');
  expect(() => parseCheck({ "json-field": { path: "a", "min-items": 1, max: 3 } }, "t")).toThrow(/only min and max go together, and min-items and max-items/);
  expect(() => parseCheck({ "json-field": { path: "a", "max-items": "few" } }, "t")).toThrow('"json-field" max-items needs a whole number, got "few"');
});

it("contains says when the text is there, written another way", () => {
  const why = (check: object, text: string) => run(check, text).reason;
  expect(why({ contains: "30 days" }, "Within 30\u202Fdays.")).toBe('answer does not contain "30 days", but it has it with a no-break space (icontains ignores that)');
  expect(why({ contains: "don't" }, "I don’t know")).toBe('answer does not contain "don\'t", but it has "don’t" (icontains ignores that)');
  expect(why({ "contains-all": ["Summary", "Next"] }, "SUMMARY: ok. Next: go.")).toBe('answer is missing "Summary", but it has "SUMMARY" (icontains-all ignores that)');
  expect(why({ contains: "refund" }, "No.")).toBe('answer does not contain "refund"');
});
