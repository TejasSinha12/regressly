import { describe, expect, it } from "vitest";
import { compare } from "../src/compare.js";
import { formatHtml } from "../src/html.js";
import type { RunResult } from "../src/run.js";

const run = (cases: { name: string; pass: boolean; output: string; ms?: number }[], cost?: number): RunResult => ({
  version: 1,
  ranAt: "2026-12-10T09:30:00.123Z",
  quality: Math.round((100 * cases.filter((c) => c.pass).length) / cases.length),
  passed: cases.filter((c) => c.pass).length,
  total: cases.length,
  cost,
  suites: [
    {
      name: "support <bot>",
      file: "regressly/support.yaml",
      model: "echo",
      quality: Math.round((100 * cases.filter((c) => c.pass).length) / cases.length),
      passed: cases.filter((c) => c.pass).length,
      total: cases.length,
      cost,
      ms: 1200,
      cases: cases.map((c) => ({
        name: c.name,
        pass: c.pass,
        output: c.output,
        ms: c.ms ?? 1200,
        checks: [{ check: 'contains "30 days"', pass: c.pass, reason: c.pass ? undefined : 'answer does not contain "30 days"' }],
      })),
    },
  ],
});

describe("html report", () => {
  it("is one page with no scripts or outside files, and escapes answers and names", () => {
    const html = formatHtml(run([{ name: "xss <img>", pass: false, output: `<script>alert("hi")</script> & more` }]));
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).not.toMatch(/<script|<link|src=|https?:\/\//i);
    expect(html).toContain("&lt;script&gt;alert(&quot;hi&quot;)&lt;/script&gt; &amp; more");
    expect(html).toContain("xss &lt;img&gt;");
    expect(html).toContain("support &lt;bot&gt;");
  });

  it("lists the tool calls of a case, escaped", () => {
    const result = run([{ name: "lookup", pass: false, output: "Checking." }]);
    result.suites[0].cases[0].toolCalls = [{ name: "get_order", input: { note: "<b>" } }];
    expect(formatHtml(result)).toContain('<div class="muted">Tool calls</div><pre>get_order({&quot;note&quot;:&quot;&lt;b&gt;&quot;})</pre>');
  });

  it("shows the totals, opens failing cases first with their reasons, and keeps passing ones folded", () => {
    const html = formatHtml(run([{ name: "hours", pass: true, output: "9 to 5" }, { name: "refund", pass: false, output: "No refunds." }]));
    expect(html).toContain("regressly: 1 of 2 cases failed");
    expect(html).toContain("Ran 2026-12-10 09:30:00 UTC");
    expect(html).toContain("1/2");
    expect(html.indexOf("refund")).toBeLessThan(html.indexOf("hours"));
    expect(html).toContain('<details open><summary><span class="fail">✗</span> <b>refund</b>');
    expect(html).toContain('<details><summary><span class="pass">✓</span> <b>hours</b>');
    expect(html).toContain("answer does not contain &quot;30 days&quot;");
    expect(html).toContain("<pre>No refunds.</pre>");
    expect(html).not.toContain("Cost per run");
  });

  it("with a baseline, marks what broke and says why the comparison failed", () => {
    const before = run([{ name: "refund", pass: true, output: "30 days", ms: 1000 }], 0.01);
    const after = run([{ name: "refund", pass: false, output: "No.", ms: 3000 }], 0.03);
    const html = formatHtml(after, compare(before, after, { maxCostIncrease: 50, maxSlower: 50 }), "main (abc1234)");
    expect(html).toContain("regressly: Got worse");
    expect(html).toContain("compared with <code>main (abc1234)</code>");
    expect(html).toContain("passed before, fails now");
    expect(html).toContain("1 case passed before and fails now: support &lt;bot&gt;: refund");
    expect(html).toContain("Cost per run</span><b>$0.01 → $0.03");
    expect(html).toContain("Quality</span><b>100 → 0");
    expect(html).toContain("Cost rose 200% ($0.01 → $0.03 for the same tests), more than the 50% allowed");
    expect(html).toContain("Answers got 200% slower (median 1.0 s → 3.0 s for the same cases), more than the 50% allowed");
    expect(formatHtml(before, compare(before, before), "main")).toContain("regressly: No regressions");
  });
});
