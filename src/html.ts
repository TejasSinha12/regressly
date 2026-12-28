import { formatToolCall } from "./checks.js";
import type { Comparison } from "./compare.js";
import { answered, groupCases, speed, type ModelRun, type Row } from "./models.js";
import { caseChanges, formatCost, formatMs } from "./report.js";
import type { CaseResult, RunResult } from "./run.js";

/** Everything from a model answer or a test file goes through here: the page must never run what it shows. */
function esc(text: string | number): string {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const STYLE = `
:root { color-scheme: light dark; --bg: #fafaf9; --fg: #1c1917; --muted: #78716c; --line: #e7e5e4; --card: #fff;
  --pass: #15803d; --fail: #b91c1c; --warn: #a16207; --code: #f5f5f4; }
@media (prefers-color-scheme: dark) { :root { --bg: #1c1917; --fg: #f5f5f4; --muted: #a8a29e; --line: #44403c;
  --card: #292524; --pass: #4ade80; --fail: #f87171; --warn: #facc15; --code: #1c1917; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 960px; margin: 0 auto; padding: 24px 16px 48px; }
h1 { font-size: 22px; margin: 0 0 4px; }
h2 { font-size: 17px; margin: 28px 0 8px; display: flex; gap: 10px; align-items: baseline; flex-wrap: wrap; }
.muted { color: var(--muted); }
.pass { color: var(--pass); } .fail { color: var(--fail); } .warn { color: var(--warn); }
.stats { display: flex; flex-wrap: wrap; gap: 8px 24px; margin: 16px 0; }
.stats div { min-width: 110px; } .stats b { display: block; font-size: 20px; }
.reasons { border-left: 3px solid var(--fail); padding: 4px 12px; margin: 12px 0; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-weight: 600; color: var(--muted); font-size: 13px; }
details { background: var(--card); border: 1px solid var(--line); border-radius: 6px; margin: 6px 0; }
summary { cursor: pointer; padding: 8px 12px; display: flex; gap: 10px; flex-wrap: wrap; }
.case { padding: 0 12px 12px; }
.case ul { margin: 4px 0 8px; padding-left: 20px; }
pre { background: var(--code); border: 1px solid var(--line); border-radius: 4px; padding: 8px; margin: 4px 0 0;
  white-space: pre-wrap; overflow-wrap: anywhere; font: 13px/1.45 ui-monospace, Menlo, monospace; max-height: 420px; overflow: auto; }
.models { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
.models > div { min-width: 0; }
.tag { font-size: 12px; border: 1px solid var(--line); border-radius: 10px; padding: 0 8px; }
`;

function caseBlock(c: CaseResult, change?: "broke" | "fixed" | "known" | "added" | "changed", answers?: { before: string; after: string }): string {
  const mark = c.pass ? `<span class="pass">✓</span>` : `<span class="fail">✗</span>`;
  const tags = [
    change === "broke" && `<span class="tag fail">passed before, fails now</span>`,
    change === "fixed" && `<span class="tag pass">fixed</span>`,
    change === "known" && `<span class="tag">failed before too</span>`,
    change === "changed" && `<span class="tag">another answer than before</span>`,
    change === "added" && `<span class="tag">new</span>`,
    c.flaky && `<span class="tag warn">flaky: passed ${c.passes} of ${c.runs} runs</span>`,
    c.cached && `<span class="tag">saved answer</span>`,
  ].filter(Boolean);
  // what it said when it still passed, next to what it says now
  const before = !answers ? "" : answers.before === answers.after ? `<p class="muted">The answer is the same as before: a check, a limit or the judge's verdict changed.</p>` : `<div class="muted">Answer before, when it passed</div><pre>${esc(answers.before || "(empty)")}</pre>`;
  // failing cases start open, so the page opens on what needs fixing
  return `<details${c.pass ? "" : " open"}><summary>${mark} <b>${esc(c.name)}</b> ${tags.join(" ")} <span class="muted">${facts(c)}</span></summary><div class="case">${caseBody(c)}${before}</div></details>`;
}

const facts = (c: CaseResult) => [formatMs(c.ms), c.cost === undefined ? undefined : formatCost(c.cost)].filter(Boolean).join(" · ");

/** A case's error, its checks, and the answer and tool calls in full. */
function caseBody(c: CaseResult): string {
  const checks = c.checks
    .filter((r) => r.reason !== "not run")
    .map((r) => `<li class="${r.pass ? "pass" : "fail"}">${r.pass ? "✓" : "✗"} ${esc(r.check)}${r.pass ? "" : `: ${esc(r.reason ?? "failed")}`}</li>`)
    .join("");
  const error = c.error ? `<p class="fail">${esc(c.error)}</p>` : "";
  const answer = c.output ? `<div class="muted">Answer</div><pre>${esc(c.output)}</pre>` : "";
  const calls = c.toolCalls?.length ? `<div class="muted">Tool calls</div><pre>${esc(c.toolCalls.map((call) => formatToolCall(call, 2000)).join("\n"))}</pre>` : "";
  return `${error}${checks ? `<ul>${checks}</ul>` : ""}${answer}${calls}`;
}

/**
 * The run as one self-contained HTML page: no scripts, no outside files, so it can be saved as a CI artifact or
 * sent to someone and opened anywhere. Every case is listed with its checks and the model's full answer.
 */
export function formatHtml(result: RunResult, comparison?: Comparison, label?: string): string {
  const ok = comparison ? !comparison.regressed : result.passed === result.total;
  const headline = comparison
    ? comparison.regressed
      ? comparison.suites.every((s) => !s.broke.length && !(s.qualityBefore !== undefined && s.qualityAfter < s.qualityBefore)) && comparison.suites.some((s) => s.notCompared.length) && !comparison.costRise && !comparison.slower
        ? "Could not compare every case"
        : "Got worse"
      : comparison.qualityBefore === undefined
        ? "First tests, nothing to compare with yet"
        : "No regressions"
    : ok
      ? "All cases passed"
      : `${result.total - result.passed} of ${result.total} cases failed`;
  const quality = comparison?.qualityBefore !== undefined && comparison.qualityBefore !== comparison.qualityAfter ? `${comparison.qualityBefore} → ${comparison.qualityAfter}` : String(comparison?.qualityAfter ?? result.quality);
  const cost = comparison && (comparison.costBefore !== undefined || comparison.costAfter !== undefined)
    ? `${formatCost(comparison.costBefore)} → ${formatCost(comparison.costAfter)}`
    : formatCost(result.cost);
  const stats = [
    ["Quality", `${esc(quality)}<span class="muted">/100</span>`],
    ["Cases passed", `${result.passed}/${result.total}`],
    // no price known (echo, models without a price): say nothing rather than show a dash
    ...(cost === "-" || cost === "- → -" ? [] : [["Cost per run", esc(cost)]]),
    ...(result.cached ? [["Saved answers", `${result.cached} of ${result.total}`]] : []),
  ];

  const reasons: string[] = [];
  const broke = comparison?.suites.flatMap((s) => s.broke.map((n) => `${s.name}: ${n}`)) ?? [];
  if (broke.length) reasons.push(`${broke.length} case${broke.length === 1 ? "" : "s"} passed before and fail${broke.length === 1 ? "s" : ""} now: ${esc(broke.join(", "))}`);
  for (const s of comparison?.suites ?? []) {
    if (!s.broke.length && s.qualityBefore !== undefined && s.qualityAfter < s.qualityBefore) reasons.push(`${esc(s.name)}: quality ${s.qualityBefore} → ${s.qualityAfter}`);
  }
  const missing = comparison?.suites.flatMap((s) => s.notCompared.map((n) => `${s.name}: ${n}`)) ?? [];
  if (missing.length) reasons.push(`Not compared, the model could not be called (run again): ${esc(missing.join(", "))}`);
  const r = comparison?.costRise;
  if (r) reasons.push(`Cost rose ${r.percent}% (${formatCost(r.before)} → ${formatCost(r.after)} for the same tests), more than the ${r.limit}% allowed`);
  const sl = comparison?.slower;
  if (sl) reasons.push(`Answers got ${sl.percent}% slower (median ${formatMs(sl.before)} → ${formatMs(sl.after)} for the same cases), more than the ${sl.limit}% allowed`);

  // not a reason to fail, but a deleted test is something a reviewer should see
  const removed = comparison?.suites.flatMap((s) => s.removed.map((n) => `${s.name}: ${n}`)) ?? [];
  const note = removed.length ? `<p class="warn">No longer tested (deleted or renamed): ${esc(removed.join(", "))}</p>` : "";

  const changes = new Map(comparison?.suites.map((s) => [s.name, s]));
  const rows = result.suites
    .map((s) => {
      const c = changes.get(s.name);
      const now = c?.qualityAfter ?? s.quality;
      const q = c?.qualityBefore !== undefined && c.qualityBefore !== now ? `${c.qualityBefore} → ${now}` : String(now);
      const change = !c ? "" : c.qualityBefore === undefined && !c.notCompared.length ? "new" : c.broke.length ? `<span class="fail">${c.broke.length} broke</span>` : c.fixed.length ? `<span class="pass">${c.fixed.length} fixed</span>` : (caseChanges(c) ?? "no change");
      return `<tr><td>${esc(s.name)}</td><td class="${s.passed === s.total ? "pass" : "fail"}">${s.passed}/${s.total}</td><td>${esc(q)}</td><td>${esc(formatCost(s.cost))}</td><td>${esc(formatMs(s.ms))}</td><td><code>${esc(s.model)}</code></td>${comparison ? `<td>${change}</td>` : ""}</tr>`;
    })
    .concat((comparison?.removed ?? []).map((n) => `<tr><td>${esc(n)}</td><td colspan="5"></td><td>removed</td></tr>`))
    .join("");

  const sections = result.suites
    .map((s) => {
      const c = changes.get(s.name);
      const kind = (name: string) => (c?.broke.includes(name) ? "broke" : c?.fixed.includes(name) ? "fixed" : c?.stillFailing.includes(name) ? "known" : c?.added.includes(name) ? "added" : c?.changed.includes(name) ? "changed" : undefined);
      // failing cases first: they are what the reader came for
      const cases = [...s.cases.filter((x) => !x.pass), ...s.cases.filter((x) => x.pass)].map((x) => caseBlock(x, kind(x.name), c?.answers[x.name])).join("");
      return `<h2>${esc(s.name)} <span class="muted">${esc(s.file)}</span></h2>${cases}`;
    })
    .join("");

  const sub = [
    `Ran ${esc(result.ranAt.replace("T", " ").replace(/\.\d+Z$/, " UTC"))}`,
    label && `compared with <code>${esc(label)}</code>`,
    result.filter !== undefined && `only cases matching <code>${esc(result.filter)}</code>`,
    result.failedOnly && "only cases that failed in the last run",
  ].filter(Boolean);

  return page(
    headline,
    `<h1 class="${ok ? "pass" : "fail"}">${ok ? "✓" : "✗"} regressly: ${esc(headline)}</h1>
<div class="muted">${sub.join(" · ")}</div>
<div class="stats">${stats.map(([k, v]) => `<div><span class="muted">${k}</span><b>${v}</b></div>`).join("")}</div>
${reasons.length ? `<div class="reasons">${reasons.map((x) => `<div class="fail">${x}</div>`).join("")}</div>` : ""}
${note}
<table><thead><tr><th>Test file</th><th>Cases</th><th>Quality</th><th>Cost</th><th>Median time</th><th>Model</th>${comparison ? "<th>Change</th>" : ""}</tr></thead><tbody>${rows}</tbody></table>
${sections}`,
  );
}

/** The whole page around `body`, which is HTML already. */
function page(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>regressly: ${esc(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

/**
 * `--model` given several times with `--html`: a row per model, then every case with the models' full answers next to
 * each other. The cases that tell the models apart come first, and start open.
 */
export function formatModelsHtml(runs: ModelRun[]): string {
  const title = `${runs.length} models on the same ${runs[0].run.total} case${runs[0].run.total === 1 ? "" : "s"}`;
  const rows = runs
    .map(({ model, run }) => {
      const none = !answered(run).length;
      const ms = speed(run);
      return `<tr><td><code>${esc(model)}</code></td><td class="${run.passed === run.total ? "pass" : "fail"}">${run.passed}/${run.total}</td><td>${none ? "-" : run.quality}</td><td>${none ? "-" : esc(formatCost(run.cost))}</td><td>${ms ? esc(formatMs(ms)) : "-"}</td></tr>`;
    })
    .join("");
  const block = (row: Row, open: boolean) => {
    const marks = row.results.map((c, i) => `<span class="${c.pass ? "pass" : "fail"}">${c.pass ? "✓" : "✗"} ${esc(runs[i].model)}</span>`).join(" ");
    const answers = row.results.map((c, i) => {
      const flaky = c.flaky ? ` <span class="tag warn">flaky: passed ${c.passes} of ${c.runs} runs</span>` : "";
      return `<div><b class="${c.pass ? "pass" : "fail"}">${c.pass ? "✓" : "✗"} ${esc(runs[i].model)}</b>${flaky} <span class="muted">${c.error ? "" : facts(c)}</span>${caseBody(c)}</div>`;
    });
    return `<details${open ? " open" : ""}><summary><b>${esc(`${row.suite}: ${row.name}`)}</b> ${marks}</summary><div class="case models">${answers.join("")}</div></details>`;
  };
  const { differ, allFail, allPass } = groupCases(runs);
  const group = (heading: string, list: Row[], open: boolean, hint = "") => (list.length ? `<h2>${heading}${hint ? ` <span class="muted">${hint}</span>` : ""}</h2>${list.map((r) => block(r, open)).join("")}` : "");
  return page(
    title,
    `<h1>regressly: ${title}</h1>
<div class="muted">Ran ${esc(runs[0].run.ranAt.replace("T", " ").replace(/\.\d+Z$/, " UTC"))}</div>
<table><thead><tr><th>Model</th><th>Cases</th><th>Quality</th><th>Cost</th><th>Median answer</th></tr></thead><tbody>${rows}</tbody></table>
${group("Where they differ", differ, true)}
${group("Failed by every model", allFail, true, "the prompt or the check may be the problem")}
${group("Passed by every model", allPass, false)}`,
  );
}
