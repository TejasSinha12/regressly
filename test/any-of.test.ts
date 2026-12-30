import { describe, expect, it } from "vitest";
import { runCheck } from "../src/checks.js";
import { planRun } from "../src/plan.js";
import { ProviderError, type Provider } from "../src/providers.js";
import { run } from "../src/run.js";
import { parseSuite } from "../src/suite.js";

const suite = (expect: string, more = "") => parseSuite(`model: fake:a\njudge-model: fake:judge\nprompt: Hi\n${more}cases:\n  - name: one\n    vars: { days: "007" }\n    expect: ${expect}`, "a.yaml");

/** The model says `answer`, the judge `verdict`, or it fails when there is none. */
function models(answer: string, verdict?: string) {
  let judged = 0;
  const providerFor = (id: string): Provider => ({
    id,
    async complete() {
      if (id !== "fake:judge") return { text: answer, ms: 1, cost: 1 };
      judged++;
      if (!verdict) throw new ProviderError("no judge today");
      return { text: verdict, ms: 1, cost: 2 };
    },
  });
  return { providerFor, judged: () => judged };
}

describe("any-of", () => {
  it("passes when one of its checks does, and says what was wrong with each when none does", () => {
    const [check] = suite("[{ any-of: [{ icontains: 30 days }, { regex: /order number/i }] }]").cases[0].expect;
    expect(runCheck(check, "What is your order number?").pass).toBe(true);
    expect(runCheck(check, "Within 30 DAYS").pass).toBe(true);
    expect(runCheck(check, "No idea")).toEqual({
      check: 'any-of (icontains "30 days" | regex /order number/i)',
      pass: false,
      reason: 'none of these passed: answer does not contain "30 days"; answer does not match /order number/i',
    });
  });

  it("fills in vars and keeps numbers as written", () => {
    const [check] = suite('[{ any-of: [{ contains: "{{days}}" }, { contains: 1.10 }] }]').cases[0].expect;
    expect(check).toMatchObject({ checks: [{ value: "007" }, { value: "1.10" }] });
  });

  it("pays the judge only when the free checks fail, wherever the judge is written", async () => {
    const s = suite("[{ any-of: [{ judge: is kind }, { contains: hello }] }]");
    const free = models("hello", "PASS");
    const first = await run([s], { providerFor: free.providerFor });
    expect([first.passed, free.judged(), first.cost]).toEqual([1, 0, 1]);
    const paid = models("hey", "PASS");
    const second = await run([s], { providerFor: paid.providerFor });
    expect([second.passed, paid.judged(), second.cost]).toEqual([1, 1, 3]);
    expect((await planRun([s], () => ["fake:a"], { useSaved: false }))[0].judged).toBe(1);
  });

  it("has no verdict when its judge can't be called and nothing else passed", async () => {
    const result = await run([suite("[{ any-of: [{ contains: hello }, { judge: is kind }] }]")], { providerFor: models("hey").providerFor });
    expect(result.suites[0].cases[0].error).toMatch(/judge could not be called: no judge today/);
  });

  it("refuses a list of one, a wrong check inside, and a tool the file doesn't have", () => {
    expect(() => suite("[{ any-of: [{ contains: a }] }]")).toThrow(/needs a list of two or more checks/);
    expect(() => suite("[{ any-of: [{ contains: a }, { contain: b }] }]")).toThrow(/any-of 2: unknown check "contain"/);
    expect(() => suite("[{ any-of: [{ contains: a }, { tool-call: nope }] }]", "tools: [{ name: get_order }]\n")).toThrow(/names "nope"/);
    expect(() => suite('[{ any-of: [{ contains: a }, { run: "echo {{days}}" }] }]')).toThrow(/"run" can't hold/);
  });
});
