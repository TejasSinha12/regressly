import { plain } from "./checks.js";
import { bold, cell, code, dim, failReasons, formatCost, formatMs, green, oneLine, red, shorten } from "./report.js";
import { median, type CaseResult, type RunResult } from "./run.js";

/** The same tests run on several models (`--model` given more than once), to help choose one. */
export interface ModelRun {
  model: string;
  run: RunResult;
}

const casesOf = (run: RunResult) => run.suites.flatMap((s) => s.cases);
export const answered = (run: RunResult) => casesOf(run).filter((c) => !c.error);

/** Median answer time over all cases that got an answer; undefined when none did, or for the echo model (0 ms). */
export const speed = (run: RunResult) => median(answered(run).map((c) => c.ms)) || undefined;

/** Why a case failed, in one line. */
function why(c: CaseResult): string {
  if (c.error) return `not run: ${c.error}`;
  const reasons = failReasons(c.checks);
  const more = reasons.length > 1 ? ` (and ${reasons.length - 1} more)` : "";
  const runs = c.runs && c.runs > 1 ? `passed ${c.passes} of ${c.runs} runs: ` : "";
  return `${runs}${reasons[0] ?? "failed"}${more}`;
}

export interface Row {
  suite: string;
  name: string;
  /** One result per model, in the order the models were given. */
  results: CaseResult[];
}

/** The cases, by how the models did on them. Every run has the same cases in the same order. */
export function groupCases(runs: ModelRun[]): { differ: Row[]; allFail: Row[]; allPass: Row[] } {
  const rows = runs[0].run.suites.flatMap((s, i) => s.cases.map((c, j): Row => ({ suite: s.name, name: c.name, results: runs.map((r) => r.run.suites[i].cases[j]) })));
  const failed = rows.filter((r) => r.results.some((c) => !c.pass));
  // a call that failed says nothing about the model, so such a case is never "failed by every model"
  const all = (r: Row) => r.results.every((c) => !c.pass && !c.error);
  return { differ: failed.filter((r) => !all(r)), allFail: failed.filter(all), allPass: rows.filter((r) => !failed.includes(r)) };
}

/** The terminal summary: a row per model, then the cases that tell the models apart. */
export function formatModels(runs: ModelRun[]): string {
  const width = Math.max(5, ...runs.map((r) => r.model.length)) + 2;
  const lines = ["", dim(`  ${"Model".padEnd(width)}${"Cases".padEnd(10)}${"Quality".padEnd(10)}${"Cost".padEnd(12)}Median answer`)];
  for (const { model, run } of runs) {
    const none = !answered(run).length;
    const ok = run.passed === run.total;
    const cases = `${ok ? "✓" : "✗"} ${run.passed}/${run.total}`.padEnd(10);
    const ms = speed(run);
    lines.push(`  ${model.padEnd(width)}${(ok ? green : red)(cases)}${(none ? "-" : String(run.quality)).padEnd(10)}${(none ? "-" : formatCost(run.cost)).padEnd(12)}${ms ? formatMs(ms) : "-"}`);
  }
  const { differ, allFail } = groupCases(runs);
  if (differ.length) lines.push("", bold("Where they differ"));
  for (const row of differ) {
    lines.push(`  ${row.suite}: ${row.name}`);
    row.results.forEach((c, i) => {
      const model = runs[i].model.padEnd(width);
      lines.push(c.pass ? `    ${green("✓")} ${dim(model.trimEnd())}` : `    ${red("✗")} ${model}${red(shorten(why(c), 160))}`);
    });
  }
  if (allFail.length) {
    lines.push("", bold("Failed by every model") + dim(" (the prompt or the check may be the problem)"));
    for (const row of allFail) lines.push(`  ${row.suite}: ${row.name}`, ...[...new Set(row.results.map(why))].map((text) => red(`    - ${shorten(text, 160)}`)));
  }
  if (!differ.length && !allFail.length) lines.push("", green("Every model passed every case."));
  lines.push("");
  return lines.join("\n");
}

const MAX_ROWS = 100;

/** The same as Markdown, for a pull request or a decision written down. */
export function formatModelsMarkdown(runs: ModelRun[]): string {
  const lines = [`**regressly: ${runs.length} models on the same ${runs[0].run.total} case${runs[0].run.total === 1 ? "" : "s"}**`, ""];
  lines.push("| Model | Cases | Quality | Cost | Median answer |", "|---|---|---|---|---|");
  for (const { model, run } of runs) {
    const none = !answered(run).length;
    const ms = speed(run);
    lines.push(`| \`${cell(model)}\` | ${run.passed}/${run.total} | ${none ? "-" : run.quality} | ${none ? "-" : formatCost(run.cost)} | ${ms ? formatMs(ms) : "-"} |`);
  }
  const { differ, allFail } = groupCases(runs);
  const rows = [...differ, ...allFail];
  if (rows.length) {
    lines.push("", `<details><summary>${rows.length} case${rows.length === 1 ? "" : "s"} not passed by every model</summary>`, "");
    for (const row of rows.slice(0, MAX_ROWS)) {
      lines.push(`- **${cell(`${row.suite}: ${row.name}`)}**`);
      row.results.forEach((c, i) => lines.push(`  - ${c.pass ? "✅" : "❌"} \`${cell(runs[i].model)}\`${c.pass ? "" : ` ${code(shorten(oneLine(why(c)), 200))}`}`));
    }
    if (rows.length > MAX_ROWS) lines.push(`- and ${rows.length - MAX_ROWS} more`);
    lines.push("", "</details>");
  }
  return lines.join("\n") + "\n";
}
