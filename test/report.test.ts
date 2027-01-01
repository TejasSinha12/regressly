import { describe, expect, it } from "vitest";
import { compare } from "../src/compare.js";
import { formatCost, formatMarkdown, formatRun, shorten } from "../src/report.js";
import type { CaseResult, RunResult } from "../src/run.js";

const kase = (name: string, pass: boolean, reason?: string): CaseResult => ({
  name,
  pass,
  output: "",
  ms: 10,
  checks: [{ check: "contains", pass, ...(reason ? { reason } : {}) }],
});

const runOf = (cases: CaseResult[], cost?: number): RunResult => {
  const passed = cases.filter((c) => c.pass).length;
  const quality = Math.round((100 * passed) / cases.length);
  return {
    version: 1,
    ranAt: "2026-12-02T00:00:00Z",
    quality,
    passed,
    total: cases.length,
    cost,
    suites: [{ name: "support|bot", file: "s.yaml", model: "anthropic:claude-haiku-5-5", quality, passed, total: cases.length, cost, ms: 10, cases }],
  };
};

describe("markdown report", () => {
  it("summarises a plain run, with failing cases folded away", () => {
    const md = formatMarkdown(runOf([kase("refund", true), kase("hours", false, 'answer does not contain "9am"')], 0.004));
    expect(md).toContain("❌ **regressly: 1 of 2 cases failed**");
    expect(md).toContain("Cost $0.0040 per run");
    // a | in a name would break the table
    expect(md).toContain("| support\\|bot | 1/2 | 50 | `anthropic:claude-haiku-5-5` |  |");
    expect(md).toContain("<details><summary>1 failing case</summary>");
    expect(md).toContain('  - `answer does not contain "9am"`');
  });

  it("shows what broke and what got fixed against a baseline", () => {
    const before = runOf([kase("refund", true), kase("hours", false, "x")], 0.01);
    const after = runOf([kase("refund", false, "answer does not contain \"30 days\""), kase("hours", true)], 0.005);
    const md = formatMarkdown(after, compare(before, after), "main (abc1234)");
    expect(md).toContain("❌ **regressly: quality dropped**");
    expect(md).toContain("Quality 50 → **50**/100");
    expect(md).toContain("Cost $0.01 → $0.0050 per run · Median answer 10 ms → 10 ms · compared with `main (abc1234)`");
    expect(md).toContain("| 1 broke |");
    expect(md).toContain("**Passed before, fail now:**\n- support\\|bot: refund");
    expect(md).toContain("**Fixed:**\n- support\\|bot: hours");
  });

  it("says so plainly when nothing got worse", () => {
    const r = runOf([kase("refund", true)]);
    const md = formatMarkdown(r, compare(r, r), "base.json");
    expect(md.startsWith("✅ **regressly: no regressions**")).toBe(true);
    expect(md).toContain("| no change |");
    expect(md).not.toContain("<details>");
    // no price known: say nothing rather than "Cost -"
    expect(md).not.toContain("Cost");
  });
});

describe("small amounts", () => {
  it("shows what a cheap answer costs instead of $0.0000", () => {
    expect([0, 0.00001, 0.000123, 0.0005, 0.0000004, 0.0042, 0.05, 1.5].map((n) => formatCost(n))).toEqual(["$0", "$0.00001", "$0.00012", "$0.0005", "$0.0000004", "$0.0042", "$0.05", "$1.50"]);
    expect(formatCost(undefined)).toBe("-");
  });
});

describe("terminal output", () => {
  it("drops escape codes in an answer, which could clear the screen or hide a failure", () => {
    const bad = kase("refund", false, 'answer was "\x1b[2J\x1b[32mok\x1b]0;title\x07"');
    const text = formatRun(runOf([{ ...bad, output: "a\x1b[1Ab" }]), { verbose: true });
    expect(text).toContain('- answer was "ok"');
    expect(text).toContain("answer: ab");
    expect(text).not.toMatch(/\x1b|\x07/);
  });
});

describe("text from a model in a pull request comment", () => {
  it("can't post images, links or mentions through a failure's reason", () => {
    const md = formatMarkdown(runOf([kase("ask @team <b>", false, 'answer was "@someone ![x](http://example.com/a.png) `code`"')]));
    expect(md).toContain('  - `` answer was "@someone ![x](http://example.com/a.png) `code`" ``');
    expect(md).toContain("ask @\u200bteam &lt;b>");
  });
});

describe("several checks that fail for one reason", () => {
  const broken: CaseResult = {
    ...kase("ticket", false),
    checks: [
      { check: "json-schema", pass: false, reason: "answer is not valid JSON" },
      { check: "max-words 5", pass: false, reason: "answer has 9 words (max 5)" },
      { check: "json-field a exists", pass: false, reason: "answer is not valid JSON" },
      { check: "judge", pass: false, reason: "not run" },
    ],
  };

  it("say it once, with how many", () => {
    expect(formatRun(runOf([broken]))).toContain("✗ ticket\n      - answer is not valid JSON (2 checks)\n      - answer has 9 words (max 5)\n\n");
    expect(formatMarkdown(runOf([broken]))).toContain("  - `answer is not valid JSON (2 checks)`\n  - `answer has 9 words (max 5)`\n\n");
  });
});

it("never cuts an emoji in half", () => {
  for (const at of [7, 8, 9]) expect(shorten(`${"a".repeat(at)}🎉🎉🎉`, 10)).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  expect(shorten("aaaaaaaa🎉🎉🎉", 10)).toBe("aaaaaaaa…");
});
