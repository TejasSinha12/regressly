import { describe, expect, it } from "vitest";
import { parseCheck, runCheck } from "../src/checks.js";
import { markdownIn } from "../src/markdown.js";

const kinds = (text: string) => markdownIn(text).map((m) => m.kind);

describe("no-markdown", () => {
  it("finds each kind", () => {
    expect(kinds("## Returns\ntext")).toEqual(["a heading"]);
    expect(kinds("within **30 days**")).toEqual(["bold text"]);
    expect(kinds("within __30 days__ of it")).toEqual(["bold text"]);
    expect(kinds("*really* good")).toEqual(["italic text"]);
    expect(kinds("You need:\n  - a receipt")).toEqual(["a list"]);
    expect(kinds("run `npm test`")).toEqual(["code"]);
    expect(kinds("```\nx\n```")).toEqual(["code"]);
    expect(kinds("see [help](https://acme.com)")).toEqual(["a link"]);
    expect(kinds("| a | b |\n|---|---|")).toEqual(["a table"]);
    expect(kinds("> as you said")).toEqual(["a quote"]);
    expect(kinds("one\n\n---\n\ntwo")).toEqual(["a line"]);
  });

  it("leaves plain text alone", () => {
    for (const text of ["1. Pack it\n2. Send it", "2 * 3 * 4 = 24 and 2 ** 3 ** 2", "Room #4 is -5 degrees", "the __init__ method of snake_case_name", "a - b, I <3 you", "[1] is a footnote (see below)", "5* hotel, 4* food"]) {
      expect(markdownIn(text), text).toEqual([]);
    }
  });

  it("shows what it found", () => {
    expect(runCheck(parseCheck({ "no-markdown": true }, "a"), "**Hi**\n- one\n- two")).toEqual({ check: "no-markdown", pass: false, reason: 'answer has bold text ("**Hi**"), a list ("- one")' });
    expect(runCheck(parseCheck({ "no-markdown": true }, "a"), "Hi").pass).toBe(true);
    expect(() => parseCheck({ "no-markdown": false }, "a")).toThrow(/takes true/);
  });
});

it("finds _italic words_ and ~~struck-out~~ ones, once each", () => {
  expect(markdownIn("It is *free* and _really quick_, not ~~$9~~.")).toEqual([{ kind: "italic text", example: "*free*" }, { kind: "struck-out text", example: "~~$9~~" }]);
  expect(kinds("It is _really quick_.")).toEqual(["italic text"]);
  // names in code, a blank to fill in, and about 5
  expect(kinds("Set my_var and your_other_var, or _name_. Sign here: ____ or ~5 ~ 6")).toEqual([]);
});
