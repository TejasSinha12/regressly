import { describe, expect, it } from "vitest";
import { compare } from "../src/compare.js";
import { formatComparison, formatRun } from "../src/report.js";
import type { RunResult, SuiteResult } from "../src/run.js";

const suite = (name: string, quality: number, cases: Record<string, boolean>, cost?: number): SuiteResult => ({
  name,
  file: `${name}.yaml`,
  model: "echo",
  quality,
  passed: Object.values(cases).filter(Boolean).length,
  total: Object.keys(cases).length,
  cost,
  ms: 100,
  cases: Object.entries(cases).map(([n, pass]) => ({
    name: n,
    pass,
    output: "answer",
    ms: 100,
    checks: [{ check: "contains", pass, reason: pass ? undefined : 'answer does not contain "x"' }],
  })),
});
const result = (suites: SuiteResult[]): RunResult => ({
  version: 1,
  ranAt: "2026-12-01T00:00:00Z",
  quality: Math.round(suites.reduce((a, s) => a + s.quality, 0) / suites.length),
  passed: suites.reduce((a, s) => a + s.passed, 0),
  total: suites.reduce((a, s) => a + s.total, 0),
  cost: suites.every((s) => s.cost !== undefined) ? suites.reduce((a, s) => a + (s.cost ?? 0), 0) : undefined,
  suites,
});

describe("compare", () => {
  it("finds cases that broke and cases that got fixed", () => {
    const before = result([suite("support", 90, { refund: true, hours: false, tone: true }, 0.5), suite("old", 100, { a: true })]);
    const after = result([suite("support", 80, { refund: false, hours: true, tone: true }, 0.4), suite("extract", 100, { b: true })]);
    const c = compare(before, after);
    expect(c.suites[0]).toMatchObject({ broke: ["refund"], fixed: ["hours"], stillFailing: [] });
    expect(c.suites[1].qualityBefore).toBeUndefined();
    expect(c.removed).toEqual(["old"]);
    expect(c.regressed).toBe(true);
    const text = formatComparison(c);
    expect(text).toContain("refund passed before, fails now");
    expect(text).toContain("Quality dropped. Failing.");
  });

  it("does not call a case that was already failing a regression", () => {
    const before = result([suite("support", 50, { refund: true, hours: false })]);
    const after = result([suite("support", 50, { refund: true, hours: false })]);
    const c = compare(before, after);
    expect(c.regressed).toBe(false);
    expect(c.suites[0].stillFailing).toEqual(["hours"]);
    expect(formatComparison(c)).toContain("No regressions.");
  });

  it("counts a quality drop as a regression even when every case still passes or fails the same", () => {
    const c = compare(result([suite("s", 80, { a: false })]), result([suite("s", 60, { a: false })]));
    expect(c.regressed).toBe(true);
  });
});

describe("run report", () => {
  it("lists failing cases with reasons, and hides passing ones unless verbose", () => {
    const r = result([suite("support", 50, { refund: true, hours: false }, 0.0042)]);
    const text = formatRun(r);
    expect(text).toContain("✗ 1/2");
    expect(text).toContain('answer does not contain "x"');
    expect(text).not.toContain("✓ refund");
    expect(text).toContain("$0.0042 per run");
    expect(formatRun(r, { verbose: true })).toContain("✓ refund");
  });
});
