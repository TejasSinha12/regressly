import { describe as group, expect, it } from "vitest";
import { CheckError, countWords, parseCheck, runCheck } from "../src/checks.js";

const run = (entry: unknown, output: string) => runCheck(parseCheck(entry, "t"), output);

group("checks", () => {
  it("contains and icontains", () => {
    expect(run({ contains: "30 days" }, "Refunds within 30 days.").pass).toBe(true);
    expect(run({ contains: "30 Days" }, "Refunds within 30 days.").reason).toBe('answer does not contain "30 Days"');
    expect(run({ icontains: "30 DAYS" }, "Refunds within 30 days.").pass).toBe(true);
  });

  it("not-contains", () => {
    expect(run({ "not-contains": "sorry" }, "Happy to help").pass).toBe(true);
    expect(run({ "not-contains": "sorry" }, "I'm sorry").pass).toBe(false);
  });

  it("equals ignores surrounding whitespace", () => {
    expect(run({ equals: "positive" }, "  positive\n").pass).toBe(true);
    expect(run({ equals: "positive" }, "negative").reason).toBe('answer was "negative"');
  });

  it("regex, with or without slashes and flags", () => {
    expect(run({ regex: "^\\d{3}$" }, "123").pass).toBe(true);
    expect(run({ regex: "/hello/i" }, "HELLO there").pass).toBe(true);
    expect(() => parseCheck({ regex: "(" }, "t")).toThrow(CheckError);
  });

  it("word limits", () => {
    expect(countWords("  one two\nthree ")).toBe(3);
    expect(countWords("")).toBe(0);
    expect(run({ "max-words": 2 }, "one two three").reason).toBe("answer has 3 words (max 2)");
    expect(run({ "min-words": 2 }, "one two three").pass).toBe(true);
  });

  it("json, fenced json and required keys", () => {
    expect(run({ json: true }, '{"a":1}').pass).toBe(true);
    expect(run({ json: true }, '```json\n{"a":1}\n```').pass).toBe(true);
    expect(run({ json: ["a", "b"] }, '{"a":1}').reason).toBe('JSON is missing "b"');
    expect(run({ json: true }, "Sure! here it is").pass).toBe(false);
  });

  it("rejects unknown or badly shaped checks with a readable message", () => {
    expect(() => parseCheck({ containz: "x" }, "f.yaml")).toThrow(/unknown check "containz"/);
    expect(() => parseCheck({ contains: "x", equals: "y" }, "t")).toThrow(/one check per list item/);
    expect(() => parseCheck("contains x", "t")).toThrow(/name: value/);
    expect(() => parseCheck({ "max-words": "lots" }, "t")).toThrow(/whole number/);
  });
});
