import { describe, expect, it } from "vitest";
import { compare } from "../src/compare.js";
import { formatJUnit } from "../src/junit.js";
import type { CaseResult, RunResult } from "../src/run.js";

const kase = (name: string, pass: boolean, extra: Partial<CaseResult> = {}): CaseResult => ({
  name,
  pass,
  output: `answer to ${name}`,
  ms: 1500,
  checks: [{ check: 'contains "30 days"', pass, ...(pass ? {} : { reason: 'answer does not contain "30 days"' }) }],
  ...extra,
});

const runOf = (cases: CaseResult[]): RunResult => {
  const passed = cases.filter((c) => c.pass).length;
  return {
    version: 1,
    ranAt: "2026-12-08T00:00:00Z",
    quality: 50,
    passed,
    total: cases.length,
    cost: 0.002,
    suites: [{ name: "support <bot>", file: "regressly/support.yaml", model: "anthropic:claude-haiku-5-5", quality: 50, passed, total: cases.length, cost: 0.002, ms: 1500, cases }],
  };
};

describe("junit report", () => {
  it("writes a testsuite per file and a testcase per case, with failures, errors and answers", () => {
    const xml = formatJUnit(
      runOf([
        kase("refund & returns", true),
        kase("hours", false),
        kase("flaky one", false, { flaky: true, runs: 3, passes: 2 }),
        kase("down", false, { error: "529 overloaded", output: "", ms: 0 }),
      ]),
    );
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="regressly" tests="4" failures="2" errors="1" time="4.500">')).toBe(true);
    expect(xml).toContain('<testsuite name="support &lt;bot&gt;" file="regressly/support.yaml" tests="4" failures="2" errors="1" skipped="0" time="4.500" timestamp="2026-12-08T00:00:00Z">');
    expect(xml).toContain('<property name="model" value="anthropic:claude-haiku-5-5"/>');
    expect(xml).toContain('<property name="cost" value="0.002"/>');
    expect(xml).toContain('<testcase classname="support &lt;bot&gt;" name="refund &amp; returns" file="regressly/support.yaml" time="1.500">\n      <system-out>answer to refund &amp; returns</system-out>\n    </testcase>');
    expect(xml).toContain('<failure message="answer does not contain &quot;30 days&quot;" type="regression">contains &quot;30 days&quot;: answer does not contain &quot;30 days&quot;</failure>');
    expect(xml).toContain("passed 2 of 3 runs</failure>");
    expect(xml).toContain('<testcase classname="support &lt;bot&gt;" name="down" file="regressly/support.yaml" time="0.000">\n      <error message="529 overloaded" type="model-error">529 overloaded</error>\n    </testcase>');
  });

  it("marks failures the baseline had too as known, since they don't fail the run", () => {
    const before = runOf([kase("hours", false), kase("refund", true)]);
    const after = runOf([kase("hours", false), kase("refund", false)]);
    const xml = formatJUnit(after, compare(before, after));
    expect(xml).toContain('name="hours" file="regressly/support.yaml" time="1.500">\n      <failure message="answer does not contain &quot;30 days&quot; (also failed in the baseline, so not a regression)" type="known-failure">');
    expect(xml).toContain('name="refund" file="regressly/support.yaml" time="1.500">\n      <failure message="answer does not contain &quot;30 days&quot;" type="regression">');
  });

  it("puts the tool calls after the answer, so CI logs show what the model tried to do", () => {
    const xml = formatJUnit(runOf([kase("lookup", false, { output: "", toolCalls: [{ name: "refund", input: { order: "1" } }] })]));
    expect(xml).toContain('<system-out>[called refund({&quot;order&quot;:&quot;1&quot;})]</system-out>');
  });

  it("drops characters XML can't hold", () => {
    const xml = formatJUnit(runOf([kase("bell", true, { output: "ding\u0007 done\ttab" })]));
    expect(xml).toContain("<system-out>ding done\ttab</system-out>");
  });
});

it("leaves no color codes of an app's output behind", () => {
  const xml = formatJUnit(runOf([kase("a", false, { output: "\x1b[31mNo\x1b[0m refund\n\tor so" })]));
  expect(xml).toContain("<system-out>No refund\n\tor so</system-out>");
});
