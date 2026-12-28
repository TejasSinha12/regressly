import { describe, expect, it } from "vitest";
import { compare } from "../src/compare.js";
import { formatHtml } from "../src/html.js";
import { formatJUnit } from "../src/junit.js";
import { answerChange, formatComparison, formatMarkdown, formatRun } from "../src/report.js";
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

  it("counts answers that changed and still pass, and shows them on request", () => {
    const run = (answers: Record<string, string>) => {
      const s = suite("support", 100, Object.fromEntries(Object.keys(answers).map((n) => [n, true])));
      s.cases.forEach((c) => (c.output = answers[c.name]));
      return result([s]);
    };
    const after = run({ refund: "Yes, 30 days.", hours: "9 to 5\n", tone: "Hi", list: "a\nb" });
    const c = compare(run({ refund: "Sure, 30 days.", hours: "9 to 5", tone: "Hi", list: "a b" }), after);
    // a line break at the end is no other answer
    expect(c.suites[0].changed).toEqual(["refund", "list"]);
    expect(Object.keys(c.suites[0].answers)).toEqual(["refund", "list"]);
    expect(c.regressed).toBe(false);
    const short = formatComparison(c);
    expect(short).toContain("support  quality 100 -> 100  2 answers changed\n    still passing, with another answer: refund, list (--verbose shows them)");
    expect(short).not.toContain("before:");
    const long = formatComparison(c, { verbose: true });
    expect(long).toContain("refund still passes, with another answer\n      before: Sure, 30 days.\n      now:    Yes, 30 days.");
    expect(long).toContain("list still passes, with another answer\n      only spaces or line breaks changed");
    const markdown = formatMarkdown(after, c);
    expect(markdown).toContain("| support | 4/4 | 100 | `echo` | 2 answers changed |");
    expect(markdown).toContain("<details><summary>2 answers changed and still pass</summary>\n\n- **support: refund**\n  - before: `Sure, 30 days.`\n  - now: `Yes, 30 days.`");
    expect(formatHtml(after, c).match(/another answer than before/g)).toHaveLength(2);
    expect(formatMarkdown(after, compare(after, after))).not.toContain("changed");
  });

  it("keeps a comment with many changed answers short", () => {
    const run = (text: string) => {
      const s = suite("support", 100, Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`case ${i}`, true])));
      s.cases.forEach((c) => (c.output = `${text} ${"long answer ".repeat(60)}`));
      return result([s]);
    };
    const text = formatMarkdown(run("new"), compare(run("old"), run("new")));
    expect(text).toContain("- and 470 more; the HTML report (`--html`) has every case");
    expect(text.length).toBeLessThan(65_536);
  });

  it("shows what a broken case answered before and what it answers now", () => {
    const with_ = (pass: boolean, output: string) => {
      const s = suite("support", pass ? 100 : 0, { refund: pass });
      s.cases[0].output = output;
      return result([s]);
    };
    const c = compare(with_(true, "Refunds take 30 days."), with_(false, "Ask `support` <b>@team</b>."));
    expect(c.suites[0].answers).toEqual({ refund: { before: "Refunds take 30 days.", after: "Ask `support` <b>@team</b>." } });
    expect(formatComparison(c)).toContain("      before: Refunds take 30 days.\n      now:    Ask `support` <b>@team</b>.");
    const after = with_(false, "Ask `support` <b>@team</b>.");
    // inside code, so a mention or a tag in an answer does nothing in the pull request comment
    expect(formatMarkdown(after, c)).toContain("  - now: `` Ask `support` <b>@team</b>. ``");
    const html = formatHtml(after, c);
    expect(html).toContain("<pre>Refunds take 30 days.</pre>");
    expect(html).not.toContain("<b>@team");
    // a failing case that didn't break has nothing to compare
    expect(formatMarkdown(after, compare(after, after))).not.toContain("before:");

    const same = compare(with_(true, "Hi"), with_(false, "Hi"));
    expect(formatComparison(same)).toContain("the answer is the same as before, so a check");
  });

  it("keeps the Markdown summary short enough for a GitHub comment, broken cases first", () => {
    const names = Array.from({ length: 900 }, (_, i) => `case ${i}`);
    const run = (pass: (name: string) => boolean) => {
      const s = suite("big", 0, Object.fromEntries(names.map((n) => [n, pass(n)])));
      for (const c of s.cases) if (!c.pass) c.checks[0].reason = "answer does not contain " + "x".repeat(200);
      return result([s]);
    };
    const after = run(() => false);
    const text = formatMarkdown(after, compare(run((n) => n === "case 899"), after));
    expect(text.length).toBeLessThan(65_000);
    const listed = text.slice(text.indexOf("<details>"));
    expect(listed.indexOf("big: case 899")).toBeLessThan(listed.indexOf("big: case 0"));
    expect(listed).toMatch(/- and \d+ more; the HTML report/);
    expect(listed).toContain("</details>");
  });

  it("cuts two long answers to where they start to differ", () => {
    const start = "word ".repeat(60);
    const change = answerChange(`${start}thirty days ${"x ".repeat(200)}`, `${start}ninety days ${"x ".repeat(200)}`)!;
    expect(change.before).toMatch(/^…(word )+thirty days/);
    expect(change.after).toMatch(/^…(word )+ninety days/);
    expect(change.before.length).toBeLessThanOrEqual(141);
    expect(answerChange("a  b\n", "a b")).toBeUndefined();
    expect(answerChange("yes", "")).toEqual({ before: "yes", after: "(empty)" });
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

describe("cases that were added or deleted", () => {
  const before = result([suite("support", 100, { refund: true, hours: true })]);

  it("does not call a new failing case a regression, and scores only the cases both runs have", () => {
    const after = result([suite("support", 67, { refund: true, hours: true, "known bug": false })]);
    const c = compare(before, after);
    expect(c.suites[0]).toMatchObject({ qualityBefore: 100, qualityAfter: 100, added: ["known bug"], addedFailing: ["known bug"], removed: [], broke: [] });
    expect(c).toMatchObject({ qualityBefore: 100, qualityAfter: 100, regressed: false });
    const text = formatComparison(c);
    expect(text).toContain("support  quality 100 -> 100  1 new case");
    expect(text).toContain("new and failing (not a regression): known bug");
    expect(formatMarkdown(after, c)).toContain("**New and failing (not a regression):**\n- support: known bug");
    expect(formatHtml(after, c)).toContain('<span class="tag">new</span>');
    expect(formatJUnit(after, c)).toContain('type="new-failure"');
  });

  it("is not fooled by easy new cases: a shared case that got worse still fails the run", () => {
    const old = result([suite("support", 50, { refund: false, hours: true })]);
    old.suites[0].cases[0].checks = [{ check: "a", pass: true }, { check: "b", pass: false }];
    old.suites[0].quality = 67;
    const after = result([suite("support", 75, { refund: false, hours: true, easy1: true, easy2: true })]);
    const c = compare(old, after);
    expect(c.suites[0]).toMatchObject({ qualityBefore: 67, qualityAfter: 50 });
    expect(c.regressed).toBe(true);
  });

  it("names deleted cases in every report without failing the run", () => {
    const after = result([suite("support", 100, { refund: true })]);
    const c = compare(before, after);
    expect(c.suites[0].removed).toEqual(["hours"]);
    expect(c.regressed).toBe(false);
    expect(formatComparison(c)).toContain("no longer tested (deleted or renamed): hours");
    expect(formatMarkdown(after, c)).toContain("**No longer tested (deleted or renamed):**\n- support: hours");
    expect(formatHtml(after, c)).toContain("No longer tested (deleted or renamed): support: hours");
  });

  it("does not count a new case in an old file as a cost jump", () => {
    const priced = (names: string[]) => {
      const s = suite("support", 100, Object.fromEntries(names.map((n) => [n, true])), names.length);
      s.cases.forEach((c) => (c.cost = 1));
      return result([s]);
    };
    expect(compare(priced(["a", "b"]), priced(["a", "b", "c", "d"]), { maxCostIncrease: 20 }).costRise).toBeUndefined();
  });

  it("treats a file whose cases were all replaced as new", () => {
    const c = compare(before, result([suite("support", 0, { other: false })]));
    expect(c.suites[0]).toMatchObject({ qualityBefore: undefined, qualityAfter: 0, removed: ["refund", "hours"], addedFailing: ["other"] });
    expect(c.regressed).toBe(false);
  });
});

describe("cases that could not reach the model", () => {
  const withError = (r: RunResult, name: string) => {
    for (const c of r.suites[0].cases) if (c.name === name) Object.assign(c, { pass: false, error: "rate limit", checks: [{ check: "contains", pass: false, reason: "not run" }] });
    return r;
  };
  const fine = () => result([suite("support", 100, { refund: true, hours: true })]);

  it("are not called broken, but the run still fails since they were not checked", () => {
    const after = withError(result([suite("support", 50, { refund: true, hours: true })]), "hours");
    const c = compare(fine(), after);
    expect(c.suites[0]).toMatchObject({ broke: [], notCompared: ["hours"], qualityBefore: 100, qualityAfter: 100 });
    expect(c.regressed).toBe(true);
    const text = formatComparison(c);
    expect(text).toContain("not compared, the model could not be called (run again): hours");
    expect(text).toContain("1 case could not be compared. Failing.");
    expect(text).not.toContain("Quality dropped");
    expect(formatMarkdown(after, c)).toContain("❌ **regressly: 1 case could not be compared**");
    expect(formatHtml(after, c)).toContain("Could not compare every case");
  });

  it("say so next to a real regression", () => {
    const after = withError(result([suite("support", 0, { refund: false, hours: true })]), "hours");
    expect(formatComparison(compare(fine(), after))).toContain("Quality dropped and 1 case could not be compared. Failing.");
  });

  it("in the baseline are not called fixed or already failing", () => {
    const old = withError(fine(), "hours");
    expect(compare(old, fine())).toMatchObject({ regressed: false, suites: [{ fixed: [], notCompared: [] }] });
    const fails = compare(old, result([suite("support", 50, { refund: true, hours: false })]));
    expect(fails).toMatchObject({ regressed: true, suites: [{ stillFailing: [], notCompared: ["hours"] }] });
    // failing to answer both times is a known problem, like any case that fails in both
    expect(compare(old, withError(fine(), "hours"))).toMatchObject({ regressed: false, suites: [{ stillFailing: ["hours"] }] });
  });

  it("don't pass unnoticed when the case is new, or when no case of a file was answered", () => {
    const added = withError(result([suite("support", 67, { refund: true, hours: true, fresh: true })]), "fresh");
    expect(compare(fine(), added)).toMatchObject({ regressed: true, suites: [{ addedFailing: [], notCompared: ["fresh"] }] });
    const none = withError(withError(fine(), "hours"), "refund");
    const c = compare(fine(), none);
    expect(c.suites[0]).toMatchObject({ qualityBefore: undefined, notCompared: ["refund", "hours"] });
    expect(formatComparison(c)).toContain("support  quality not compared");
  });
});

describe("filtered runs", () => {
  it("compare only the cases that ran, and don't call the others removed or the quality dropped", () => {
    const before = result([suite("support", 50, { refund: true, hours: false }), suite("extract", 100, { b: true })]);
    const after = { ...result([suite("support", 100, { refund: true })]), filter: "refund" };
    const c = compare(before, after);
    expect(c.removed).toEqual([]);
    expect(c.suites[0]).toMatchObject({ qualityBefore: 100, qualityAfter: 100, broke: [] });
    expect(c.regressed).toBe(false);
    const broken = { ...result([suite("support", 0, { refund: false })]), filter: "refund" };
    expect(compare(before, broken).suites[0]).toMatchObject({ qualityBefore: 100, qualityAfter: 0, broke: ["refund"] });
  });
});

describe("cost limit", () => {
  const before = result([suite("support", 100, { a: true }, 0.1), suite("extract", 100, { b: true }, 0.1)]);

  it("fails when the same tests cost more than the allowed increase, even with every case passing", () => {
    const after = result([suite("support", 100, { a: true }, 0.15), suite("extract", 100, { b: true }, 0.1)]);
    const c = compare(before, after, { maxCostIncrease: 20 });
    expect(c.costRise).toEqual({ before: 0.2, after: 0.25, percent: 25, limit: 20 });
    expect(c.regressed).toBe(true);
    const text = formatComparison(c);
    expect(text).toContain("Cost rose 25% ($0.20 -> $0.25 for the same tests), more than the 20% allowed");
    expect(text).toContain("Cost rose too much. Failing.");
    const md = formatMarkdown(after, c, "main");
    expect(md).toContain("❌ **regressly: cost rose too much**");
    expect(md).toContain("**Cost rose 25%** ($0.20 → $0.25 for the same tests), more than the 20% allowed.");
  });

  it("passes within the limit, and without a limit cost never fails the run", () => {
    const after = result([suite("support", 100, { a: true }, 0.11), suite("extract", 100, { b: true }, 0.1)]);
    expect(compare(before, after, { maxCostIncrease: 20 }).regressed).toBe(false);
    const doubled = result([suite("support", 100, { a: true }, 0.3), suite("extract", 100, { b: true }, 0.3)]);
    expect(compare(before, doubled).regressed).toBe(false);
  });

  it("counts only test files both runs have, so a new file is not a cost jump", () => {
    const after = result([suite("support", 100, { a: true }, 0.1), suite("extract", 100, { b: true }, 0.1), suite("new", 100, { c: true }, 5)]);
    expect(compare(before, after, { maxCostIncrease: 0 }).costRise).toBeUndefined();
  });

  it("says nothing when a cost is unknown or the baseline was free", () => {
    const unknown = result([suite("support", 100, { a: true }), suite("extract", 100, { b: true }, 1)]);
    expect(compare(before, unknown, { maxCostIncrease: 0 }).costRise).toBeUndefined();
    const free = result([suite("support", 100, { a: true }, 0), suite("extract", 100, { b: true }, 0)]);
    expect(compare(free, before, { maxCostIncrease: 0 }).costRise).toBeUndefined();
  });

  it("names both reasons when answers got worse and cost rose", () => {
    const after = result([suite("support", 0, { a: false }, 1), suite("extract", 100, { b: true }, 1)]);
    expect(formatComparison(compare(before, after, { maxCostIncrease: 20 }))).toContain("Quality dropped and cost rose. Failing.");
  });
});

describe("speed limit", () => {
  const timed = (name: string, times: Record<string, number>, errors: string[] = []): SuiteResult => ({
    ...suite(name, 100, Object.fromEntries(Object.keys(times).map((k) => [k, true]))),
    cases: Object.entries(times).map(([n, ms]) => ({ name: n, pass: true, output: "a", ms, checks: [], ...(errors.includes(n) ? { error: "timeout" } : {}) })),
  });
  const before = result([timed("support", { a: 1000, b: 1200, c: 1400 })]);

  it("fails when the shared cases' median answer time rose past the limit, even with every case passing", () => {
    const after = result([timed("support", { a: 1500, b: 1800, c: 2100 })]);
    const c = compare(before, after, { maxSlower: 30 });
    expect(c.slower).toEqual({ before: 1200, after: 1800, percent: 50, limit: 30 });
    expect(c.regressed).toBe(true);
    const text = formatComparison(c);
    expect(text).toContain("Answers got 50% slower (median 1.2 s -> 1.8 s for the same cases), more than the 30% allowed");
    expect(text).toContain("Answers got too slow. Failing.");
    const md = formatMarkdown(after, c, "main");
    expect(md).toContain("❌ **regressly: answers got too slow**");
    expect(md).toContain("**Answers got 50% slower** (median 1.2 s → 1.8 s for the same cases), more than the 30% allowed.");
  });

  it("shows the median answer time before and after in every comparison, without failing it", () => {
    const after = result([timed("support", { a: 1500, b: 1800, c: 2100 })]);
    const c = compare(before, after);
    expect(c).toMatchObject({ msBefore: 1200, msAfter: 1800, regressed: false });
    expect(formatComparison(c)).toMatch(/Speed {4}1\.2 s -> 1\.8 s median answer .*\+50%/);
    expect(formatMarkdown(after, c)).toContain("· Median answer 1.2 s → 1.8 s");
    const echo = result([timed("support", { a: 0, b: 0, c: 0 })]);
    expect(formatComparison(compare(echo, echo))).not.toContain("Speed");
  });

  it("passes within the limit, and without a limit speed never fails the run", () => {
    const after = result([timed("support", { a: 1100, b: 1300, c: 1500 })]);
    expect(compare(before, after, { maxSlower: 30 }).regressed).toBe(false);
    const doubled = result([timed("support", { a: 2000, b: 2400, c: 2800 })]);
    expect(compare(before, doubled).regressed).toBe(false);
  });

  it("counts only cases both runs have and that reached the model, and ignores a 0 ms baseline", () => {
    const added = result([timed("support", { a: 1000, b: 1200, c: 1400, slow: 9000 }), timed("new", { x: 9000 })]);
    expect(compare(before, added, { maxSlower: 0 }).slower).toBeUndefined();
    const failed = result([timed("support", { a: 1000, b: 1200, c: 60000 }, ["c"])]);
    expect(compare(before, failed, { maxSlower: 0 }).slower).toBeUndefined();
    const echo = result([timed("support", { a: 0, b: 0, c: 0 })]);
    expect(compare(echo, before, { maxSlower: 0 }).slower).toBeUndefined();
  });

  it("names every reason when answers got worse, cost rose and answers got slower", () => {
    const b = result([{ ...timed("support", { a: 1000 }), cost: 0.1 }]);
    const a = result([{ ...timed("support", { a: 3000 }), cost: 1, quality: 0, cases: [{ name: "a", pass: false, output: "", ms: 3000, checks: [] }] }]);
    const c = compare(b, a, { maxSlower: 50, maxCostIncrease: 20 });
    expect(formatComparison(c)).toContain("Quality dropped, cost rose and answers got slower. Failing.");
  });
});

describe("cost in a comparison", () => {
  it("shows what the shared cases cost, so a new test is not shown as a price rise", () => {
    const priced = (s: SuiteResult, each: number): SuiteResult => ({ ...s, cost: each * s.cases.length, cases: s.cases.map((c) => ({ ...c, cost: each })) });
    const before = result([priced(suite("support", 100, { a: true, b: true }), 0.01)]);
    const after = result([priced(suite("support", 100, { a: true, b: true, c: true }), 0.01), priced(suite("extra", 100, { x: true }), 5)]);
    const c = compare(before, after);
    expect(c.costBefore).toBeCloseTo(0.02);
    expect(c.costAfter).toBeCloseTo(0.02);
    expect(formatComparison(c)).toContain("Cost     $0.02 -> $0.02  (same)");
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

  it("shows the tool calls of a failing case", () => {
    const r = result([suite("support", 50, { refund: true, hours: false })]);
    r.suites[0].cases[1].toolCalls = [{ name: "get_hours", input: { day: "monday" } }];
    expect(formatRun(r)).toContain('called: get_hours({"day":"monday"})');
  });
});

describe("a rise just over the limit", () => {
  it("is shown with a decimal, not as 20% being more than 20%", () => {
    const cost = (total: number) => result([suite("a", 100, { x: true }, total)]);
    const priced = (n: number) => { const r = cost(n); r.suites[0].cases[0].cost = n; return r; };
    expect(compare(priced(0.1), priced(0.12004), { maxCostIncrease: 20 }).costRise?.percent).toBe(20.1);
    expect(compare(priced(0.1), priced(0.15), { maxCostIncrease: 20 }).costRise?.percent).toBe(50);
  });
});
