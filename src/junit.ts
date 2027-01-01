import { answerWithCalls, plain } from "./checks.js";
import type { Comparison } from "./compare.js";
import type { CaseResult, RunResult } from "./run.js";

/** XML 1.0 can't hold most control characters at all, so they are dropped, with the color codes they start; the rest is escaped. */
function xml(text: string): string {
  return plain(text)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const seconds = (ms: number) => (ms / 1000).toFixed(3);

function testcase(suite: string, file: string, c: CaseResult, known: boolean, added = false): string {
  const open = `    <testcase classname="${xml(suite)}" name="${xml(c.name)}" file="${xml(file)}" time="${seconds(c.ms)}">`;
  const answer = answerWithCalls(c.output, c.toolCalls);
  const out = answer ? `\n      <system-out>${xml(answer)}</system-out>` : "";
  if (c.error) return `${open}\n      <error message="${xml(c.error)}" type="model-error">${xml(c.error)}</error>${out}\n    </testcase>`;
  if (c.pass) return `${open}${out}${out ? "\n    " : ""}</testcase>`;
  const failed = c.checks.filter((r) => !r.pass);
  const first = failed[0]?.reason ?? "failed";
  // with a baseline, a case that also failed there doesn't fail the run; say so where CI tools show the failure
  const note = known ? " (also failed in the baseline, so not a regression)" : added ? " (a new case, so not a regression)" : "";
  const flaky = c.flaky ? `\npassed ${c.passes} of ${c.runs} runs` : "";
  const body = failed.map((r) => `${r.check}: ${r.reason ?? "failed"}`).join("\n") + flaky;
  return `${open}\n      <failure message="${xml(first + note)}" type="${known ? "known-failure" : added ? "new-failure" : "regression"}">${xml(body)}</failure>${out}\n    </testcase>`;
}

/**
 * The run as a JUnit XML report, the test-report format GitLab, Jenkins, CircleCI, Azure Pipelines and most CI
 * tools can show. Each test file is a testsuite and each case a testcase, with the failing checks and the answer.
 */
export function formatJUnit(result: RunResult, comparison?: Comparison): string {
  const known = new Map(comparison?.suites.map((s) => [s.name, new Set(s.stillFailing)]) ?? []);
  const added = new Map(comparison?.suites.map((s) => [s.name, new Set(s.added)]) ?? []);
  const count = (cases: CaseResult[]) => ({
    tests: cases.length,
    failures: cases.filter((c) => !c.pass && !c.error).length,
    errors: cases.filter((c) => c.error).length,
    ms: cases.reduce((t, c) => t + c.ms, 0),
  });
  const suites = result.suites.map((s) => {
    const n = count(s.cases);
    const props = ([["model", s.model], ["quality", String(s.quality)], ...(s.cost === undefined ? [] : [["cost", String(s.cost)]])] as const)
      .map(([k, v]) => `      <property name="${k}" value="${xml(v)}"/>`)
      .join("\n");
    const cases = s.cases.map((c) => testcase(s.name, s.file, c, known.get(s.name)?.has(c.name) ?? false, added.get(s.name)?.has(c.name))).join("\n");
    return `  <testsuite name="${xml(s.name)}" file="${xml(s.file)}" tests="${n.tests}" failures="${n.failures}" errors="${n.errors}" skipped="0" time="${seconds(n.ms)}" timestamp="${xml(result.ranAt)}">\n    <properties>\n${props}\n    </properties>\n${cases}\n  </testsuite>`;
  });
  const all = count(result.suites.flatMap((s) => s.cases));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="regressly" tests="${all.tests}" failures="${all.failures}" errors="${all.errors}" time="${seconds(all.ms)}">\n${suites.join("\n")}\n</testsuites>\n`;
}
