import { formatToolCall, plain, type CheckResult } from "./checks.js";
import type { Comparison, SuiteChange } from "./compare.js";
import type { RunResult } from "./run.js";

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: string) => (text: string | number) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : String(text));
export const green = paint("32");
export const red = paint("31");
export const yellow = paint("33");
export const dim = paint("2");
export const bold = paint("1");

export function formatCost(dollars?: number): string {
  if (dollars === undefined) return "-";
  if (dollars === 0) return "$0";
  if (dollars >= 0.01) return `$${dollars.toFixed(2)}`;
  // a short answer from a small model costs $0.00001: four decimals would call that free
  return dollars >= 0.001 ? `$${dollars.toFixed(4)}` : `$${dollars.toFixed(Math.min(12, 1 - Math.floor(Math.log10(dollars)))).replace(/(\.\d{4}\d*?)0+$/, "$1")}`;
}

export function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
}

export function shorten(text: string, max = 100): string {
  const one = plain(text).replace(/\s+/g, " ").trim();
  return one.length > max ? one.slice(0, max - 1) + "…" : one;
}

/**
 * Why a case failed, a line per reason. Several checks can fail for the same one, e.g. when the answer isn't JSON at
 * all: it is said once, with the number of checks.
 */
export function failReasons(checks: CheckResult[]): string[] {
  const counts = new Map<string, number>();
  for (const c of checks) if (!c.pass && c.reason !== "not run") counts.set(c.reason ?? c.check, (counts.get(c.reason ?? c.check) ?? 0) + 1);
  return [...counts].map(([reason, n]) => (n > 1 ? `${reason} (${n} checks)` : reason));
}

/**
 * Two answers on one line each, short enough to compare by eye. Long answers often start the same, so both are cut to
 * begin a little before the first difference. undefined when the answers are the same.
 */
export function answerChange(before: string, after: string, max = 140): { before: string; after: string } | undefined {
  const [a, b] = [before, after].map((t) => t.replace(/\s+/g, " ").trim());
  if (a === b) return undefined;
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same++;
  // short enough to show from the start, or from a word shortly before the difference
  const from = Math.max(a.length, b.length) <= max || same < max / 2 ? 0 : a.lastIndexOf(" ", same - 30) + 1;
  const cut = (text: string) => (text ? (from ? "…" : "") + shorten(text.slice(from), max) : "(empty)");
  return { before: cut(a), after: cut(b) };
}

/** Why a case broke though its answer didn't change: only the checks, a limit or the judge's opinion can have. */
const SAME_ANSWER = "the answer is the same as before, so a check, a limit or the judge's verdict changed";

function percentChange(before?: number, after?: number): string {
  if (before === undefined || after === undefined || before === 0) return "";
  const p = Math.round((100 * (after - before)) / before);
  if (p === 0) return dim("(same)");
  return p < 0 ? green(`(${p}%)`) : red(`(+${p}%)`);
}

/** The terminal summary of one run: a line per suite, then the failing cases with their reasons. */
export function formatRun(result: RunResult, options: { verbose?: boolean } = {}): string {
  const lines: string[] = [""];
  const width = Math.max(...result.suites.map((s) => s.name.length), 5) + 2;
  for (const s of result.suites) {
    const ok = s.passed === s.total;
    const mark = (ok ? green : red)(`${ok ? "✓" : "✗"} ${s.passed}/${s.total}`.padEnd(8));
    lines.push(`  ${s.name.padEnd(width)} ${mark}  quality ${String(s.quality).padStart(3)}  ${dim(s.model)}`);
    for (const c of s.cases) {
      if (c.pass && !options.verbose) continue;
      const runs = c.runs && c.runs > 1 ? dim(`  passed ${c.passes} of ${c.runs} runs${c.flaky ? " (flaky)" : ""}`) : "";
      lines.push(`    ${c.pass ? green("✓") : red("✗")} ${c.name}${runs}`);
      if (c.error) lines.push(red(`      ${plain(c.error)}`));
      for (const reason of failReasons(c.checks)) lines.push(red(`      - ${plain(reason)}`));
      if (options.verbose && c.output) lines.push(dim(`      answer: ${shorten(c.output)}`));
      if (options.verbose || !c.pass) for (const call of c.toolCalls ?? []) lines.push(dim(`      called: ${formatToolCall(call)}`));
    }
  }
  lines.push("");
  lines.push(`  Quality  ${bold(result.quality)}/100   Cases ${result.passed}/${result.total} passed`);
  if (result.filter !== undefined) lines.push(dim(`  Filter   only cases matching "${result.filter}"`));
  if (result.failedOnly) lines.push(dim("  Filter   only cases that failed in the last run"));
  const flaky = result.suites.flatMap((s) => s.cases.filter((c) => c.flaky));
  if (flaky.length) lines.push(yellow(`  Flaky    ${flaky.length} case${flaky.length === 1 ? "" : "s"} passed some runs and failed others: ${flaky.map((c) => c.name).join(", ")}`));
  const costs = result.suites.map((s) => s.cost);
  if (result.cost !== undefined) lines.push(`  Cost     ${formatCost(result.cost)} per run`);
  else if (costs.some((c) => c !== undefined)) lines.push(dim("  Cost     unknown for some models (set their prices in .regressly.yaml)"));
  if (result.cached) lines.push(dim(`  Cache    ${result.cached} of ${result.total} answers reused, not paid for again (--no-cache to call the model)`));
  const times = result.suites.map((s) => s.ms).filter((ms) => ms > 0);
  if (times.length) lines.push(`  Speed    ${formatMs(Math.max(...times))} median answer (slowest suite)`);
  lines.push("");
  return lines.join("\n");
}

/** `regressly show`: every case with its whole answer, uncut, for reading. */
export function formatAnswers(result: RunResult): string {
  const lines: string[] = [];
  const add = (label: string, text: string) => lines.push(`    ${dim(label)}`, ...plain(text).trimEnd().split("\n").map((line) => (line ? `      ${line}` : "")));
  for (const s of result.suites) {
    if (!s.cases.length) continue;
    lines.push(`${bold(s.name)}  ${dim(`${s.file}  ${s.model}`)}`);
    for (const c of s.cases) {
      const runs = c.runs && c.runs > 1 ? dim(`  passed ${c.passes} of ${c.runs} runs`) : "";
      lines.push(`  ${c.pass ? green("✓") : red("✗")} ${plain(c.name)}${runs}`);
      if (c.error) lines.push(red(`    ${plain(c.error)}`));
      for (const reason of failReasons(c.checks)) lines.push(red(`    - ${plain(reason)}`));
      if (c.output.trim()) add("answer", c.output);
      if (c.toolCalls?.length) add("called", c.toolCalls.map((call) => `${formatToolCall(call, Infinity)}${call.result === undefined ? "" : ` -> ${call.failed ? "failed: " : ""}${call.result}`}`).join("\n"));
      if (!c.output.trim() && !c.toolCalls?.length && !c.error) lines.push(dim("    no answer"));
      lines.push("");
    }
  }
  return lines.join("\n");
}

function costRiseText(r: NonNullable<Comparison["costRise"]>): string {
  return `  Cost rose ${r.percent}% (${formatCost(r.before)} -> ${formatCost(r.after)} for the same tests), more than the ${r.limit}% allowed`;
}

function slowerText(r: NonNullable<Comparison["slower"]>): string {
  return `  Answers got ${r.percent}% slower (median ${formatMs(r.before)} -> ${formatMs(r.after)} for the same cases), more than the ${r.limit}% allowed`;
}

/** Why a comparison fails: worse answers, a cost jump, slower answers, or several of these. */
function verdict(c: Comparison): string {
  const worse = c.suites.some((s) => s.broke.length > 0 || (s.qualityBefore !== undefined && s.qualityAfter < s.qualityBefore));
  const reasons = [worse && "quality dropped", c.costRise && "cost rose", c.slower && "answers got slower"].filter(Boolean) as string[];
  if (reasons.length === 1 && !worse && !c.suites.some((s) => s.notCompared.length)) return `${reasons[0] === "cost rose" ? "Cost rose too much" : "Answers got too slow"}. Failing.`;
  const missing = c.suites.reduce((n, s) => n + s.notCompared.length, 0);
  if (missing) {
    const text = `${missing} case${missing === 1 ? "" : "s"} could not be compared`;
    if (!reasons.length) return `${text}. Failing.`;
    reasons.push(text);
  }
  const text = reasons.length > 1 ? `${reasons.slice(0, -1).join(", ")} and ${reasons[reasons.length - 1]}` : "quality dropped";
  return `${text[0].toUpperCase()}${text.slice(1)}. Failing.`;
}

const NOT_COMPARED = "not compared, the model could not be called (run again)";

/** "2 new cases, 1 removed, 3 answers changed", or undefined when both runs have the same cases and answers. */
export function caseChanges(s: SuiteChange): string | undefined {
  const parts = [s.notCompared.length && `${s.notCompared.length} not compared`, s.added.length && `${s.added.length} new case${s.added.length === 1 ? "" : "s"}`, s.removed.length && `${s.removed.length} removed`, s.changed.length && `${s.changed.length} answer${s.changed.length === 1 ? "" : "s"} changed`];
  return parts.filter(Boolean).join(", ") || undefined;
}

/** The terminal summary of a comparison: what broke, what got fixed, and how quality and cost moved. */
export function formatComparison(c: Comparison, options: { verbose?: boolean } = {}): string {
  const lines: string[] = [""];
  if (c.qualityBefore === undefined) lines.push(`  Quality  ${bold(c.qualityAfter)}  ${dim("(no earlier tests to compare with)")}`);
  else {
    const diff = c.qualityAfter - c.qualityBefore;
    const arrow = diff > 0 ? green(`+${diff}`) : diff < 0 ? red(String(diff)) : dim("±0");
    lines.push(`  Quality  ${c.qualityBefore} -> ${bold(c.qualityAfter)}  ${arrow}`);
  }
  if (c.costBefore !== undefined || c.costAfter !== undefined) {
    lines.push(`  Cost     ${formatCost(c.costBefore)} -> ${formatCost(c.costAfter)}  ${percentChange(c.costBefore, c.costAfter)}`);
  }
  // the echo model answers in 0 ms: a speed line would say nothing
  if (c.msBefore && c.msAfter) lines.push(`  Speed    ${formatMs(c.msBefore)} -> ${formatMs(c.msAfter)} median answer  ${percentChange(c.msBefore, c.msAfter)}`);
  lines.push("");
  for (const s of c.suites) {
    const q = s.qualityBefore === undefined ? dim(s.notCompared.length ? "not compared" : "new") : `${s.qualityBefore} -> ${s.qualityAfter}`;
    const status = s.broke.length ? red(`${s.broke.length} broke`) : s.fixed.length ? green(`${s.fixed.length} fixed`) : dim(caseChanges(s) ?? "no change");
    lines.push(`  ${s.name}  quality ${q}  ${status}`);
    for (const name of s.broke) {
      lines.push(red(`    ✗ ${name} passed before, fails now`));
      const answers = s.answers[name];
      const change = answers && answerChange(answers.before, answers.after);
      if (change) lines.push(dim(`      before: ${change.before}`), `      now:    ${change.after}`);
      else if (answers) lines.push(dim(`      ${SAME_ANSWER}`));
    }
    for (const name of s.fixed) lines.push(green(`    ✓ ${name} failed before, passes now`));
    if (s.changed.length && !options.verbose) lines.push(dim(`    still passing, with another answer: ${s.changed.join(", ")} (--verbose shows them)`));
    for (const name of options.verbose ? s.changed : []) {
      lines.push(`    ${green("✓")} ${name} still passes, with another answer`);
      const change = answerChange(s.answers[name].before, s.answers[name].after);
      if (change) lines.push(dim(`      before: ${change.before}`), `      now:    ${change.after}`);
      else lines.push(dim("      only spaces or line breaks changed"));
    }
    if (s.notCompared.length) lines.push(red(`    ${NOT_COMPARED}: ${s.notCompared.join(", ")}`));
    if (s.stillFailing.length) lines.push(dim(`    still failing (not a regression): ${s.stillFailing.join(", ")}`));
    if (s.addedFailing.length) lines.push(yellow(`    new and failing (not a regression): ${s.addedFailing.join(", ")}`));
    if (s.removed.length) lines.push(yellow(`    no longer tested (deleted or renamed): ${s.removed.join(", ")}`));
  }
  for (const name of c.removed) lines.push(dim(`  ${name}  removed`));
  if (c.costRise) lines.push("", red(costRiseText(c.costRise)));
  if (c.slower) lines.push(...(c.costRise ? [] : [""]), red(slowerText(c.slower)));
  lines.push("", c.regressed ? red(verdict(c)) : green(c.qualityBefore === undefined ? "Every case is new, so nothing got worse." : "No regressions."), "");
  return lines.join("\n");
}

/** Model text as inline code, so nothing in it is read as Markdown: links, @mentions, images. */
export function code(text: string): string {
  const ticks = "`".repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map((t) => t.length)) + 1);
  return ticks.length > 1 ? `${ticks} ${text} ${ticks}` : `\`${text}\``;
}

export const oneLine = (text: string) => plain(text).replace(/\s+/g, " ").trim();

/** Names from the test files: a | would break the table, and <b> or @name would be read as HTML or a mention. */
export function cell(text: string): string {
  return oneLine(text).replace(/\|/g, "\\|").replace(/</g, "&lt;").replace(/@(?=\w)/g, "@\u200b");
}

/** GitHub refuses a comment over 65,536 characters, and then nobody sees any result. Some room is left for the action's own line. */
const MAX_COMMENT = 60_000;

/** More changed answers than this in a comment and nobody reads them. */
const MAX_CHANGED = 30;

/**
 * The same results as Markdown, for a pull request comment or a GitHub Actions job summary. No colors, short
 * enough to read in a PR, with the details of failing cases folded away.
 */
export function formatMarkdown(result: RunResult, comparison?: Comparison, label?: string): string {
  const lines: string[] = [];
  const headline = comparison
    ? comparison.regressed
      ? `❌ **regressly: ${verdict(comparison).replace(". Failing.", "").toLowerCase()}**`
      : comparison.qualityBefore === undefined
        ? "✅ **regressly: first tests, nothing to compare with yet**"
        : "✅ **regressly: no regressions**"
    : result.passed === result.total
      ? "✅ **regressly: all cases passed**"
      : `❌ **regressly: ${result.total - result.passed} of ${result.total} cases failed**`;
  lines.push(headline, "");
  const q = comparison?.qualityBefore !== undefined ? `${comparison.qualityBefore} → **${comparison.qualityAfter}**` : `**${result.quality}**`;
  const cost = comparison && (comparison.costBefore !== undefined || comparison.costAfter !== undefined)
    ? `${formatCost(comparison.costBefore)} → ${formatCost(comparison.costAfter)}`
    : formatCost(result.cost);
  const costPart = cost === "-" || cost === "- → -" ? "" : ` · Cost ${cost} per run`;
  const speedPart = comparison?.msBefore && comparison.msAfter ? ` · Median answer ${formatMs(comparison.msBefore)} → ${formatMs(comparison.msAfter)}` : "";
  lines.push(`Quality ${q}/100 · Cases ${result.passed}/${result.total} passed${costPart}${speedPart}${label ? ` · compared with \`${label}\`` : ""}${result.filter !== undefined ? ` · only cases matching \`${cell(result.filter)}\`` : ""}${result.failedOnly ? " · only cases that failed in the last run" : ""}`, "");

  const changes = new Map(comparison?.suites.map((s) => [s.name, s]));
  lines.push("| Test file | Cases | Quality | Model | Change |", "|---|---|---|---|---|");
  for (const s of result.suites) {
    const c = changes.get(s.name);
    const now = c?.qualityAfter ?? s.quality;
    const quality = c?.qualityBefore !== undefined && c.qualityBefore !== now ? `${c.qualityBefore} → ${now}` : String(now);
    const change = !c ? "" : c.qualityBefore === undefined && !c.notCompared.length ? "new" : c.broke.length ? `${c.broke.length} broke` : c.fixed.length ? `${c.fixed.length} fixed` : (caseChanges(c) ?? "no change");
    lines.push(`| ${cell(s.name)} | ${s.passed}/${s.total} | ${quality} | \`${cell(s.model)}\` | ${change} |`);
  }
  for (const name of comparison?.removed ?? []) lines.push(`| ${cell(name)} | | | | removed |`);

  if (comparison?.costRise) {
    const r = comparison.costRise;
    lines.push("", `**Cost rose ${r.percent}%** (${formatCost(r.before)} → ${formatCost(r.after)} for the same tests), more than the ${r.limit}% allowed.`);
  }
  if (comparison?.slower) {
    const r = comparison.slower;
    lines.push("", `**Answers got ${r.percent}% slower** (median ${formatMs(r.before)} → ${formatMs(r.after)} for the same cases), more than the ${r.limit}% allowed.`);
  }
  const broke = comparison?.suites.flatMap((s) => s.broke.map((name) => `${s.name}: ${name}`)) ?? [];
  if (broke.length) lines.push("", "**Passed before, fail now:**", ...broke.map((b) => `- ${cell(b)}`));
  const fixed = comparison?.suites.flatMap((s) => s.fixed.map((name) => `${s.name}: ${name}`)) ?? [];
  if (fixed.length) lines.push("", "**Fixed:**", ...fixed.map((f) => `- ${cell(f)}`));

  const list = (key: "addedFailing" | "removed" | "notCompared") => comparison?.suites.flatMap((s) => s[key].map((name) => `- ${cell(`${s.name}: ${name}`)}`)) ?? [];
  const missing = list("notCompared");
  if (missing.length) lines.push("", "**Not compared, the model could not be called (run again):**", ...missing);
  const added = list("addedFailing");
  if (added.length) lines.push("", "**New and failing (not a regression):**", ...added);
  const removed = list("removed");
  if (removed.length) lines.push("", "**No longer tested (deleted or renamed):**", ...removed);

  const failing = result.suites.flatMap((s) => s.cases.filter((c) => !c.pass).map((c) => ({ suite: s.name, c })));
  if (failing.length) {
    lines.push("", `<details><summary>${failing.length} failing case${failing.length === 1 ? "" : "s"}</summary>`, "");
    let room = MAX_COMMENT - lines.join("\n").length;
    // the cases that broke first: with many failures, not all may fit
    const first = failing.filter(({ suite, c }) => changes.get(suite)?.broke.includes(c.name));
    const ordered = [...first, ...failing.filter((f) => !first.includes(f))];
    for (const [i, { suite, c }] of ordered.entries()) {
      const start = lines.length;
      const runs = c.runs && c.runs > 1 ? ` (passed ${c.passes} of ${c.runs} runs)` : "";
      lines.push(`- **${cell(suite)}: ${cell(c.name)}**${runs}`);
      // a reason quotes the answer, so it is shown as code too
      if (c.error) lines.push(`  - ${code(oneLine(c.error))}`);
      for (const reason of failReasons(c.checks)) lines.push(`  - ${code(oneLine(reason))}`);
      const answers = changes.get(suite)?.answers[c.name];
      const change = answers && answerChange(answers.before, answers.after, 300);
      if (change) lines.push(`  - before: ${code(change.before)}`, `  - now: ${code(change.after)}`);
      else if (answers) lines.push(`  - ${SAME_ANSWER}`);
      room -= lines.slice(start).join("\n").length + 1;
      if (room < 0) {
        lines.length = start;
        lines.push(`- and ${failing.length - i} more; the HTML report (\`--html\`) has every case`);
        break;
      }
    }
    lines.push("", "</details>");
  }

  // what a reviewer would ask after "no regressions": so what does it say now?
  const changed = comparison?.suites.flatMap((s) => s.changed.map((name) => ({ suite: s, name }))) ?? [];
  let room = MAX_COMMENT - lines.join("\n").length - 200;
  const shown: string[] = [];
  for (const [i, { suite, name }] of changed.entries()) {
    const change = answerChange(suite.answers[name].before, suite.answers[name].after, 300);
    const entry = [`- **${cell(suite.name)}: ${cell(name)}**`, ...(change ? [`  - before: ${code(change.before)}`, `  - now: ${code(change.after)}`] : ["  - only spaces or line breaks changed"])].join("\n");
    room -= entry.length + 1;
    if (room < 0 || i >= MAX_CHANGED) {
      shown.push(`- and ${changed.length - i} more; the HTML report (\`--html\`) has every case`);
      break;
    }
    shown.push(entry);
  }
  if (shown.length) lines.push("", `<details><summary>${changed.length} answer${changed.length === 1 ? "" : "s"} changed and still pass${changed.length === 1 ? "es" : ""}</summary>`, "", ...shown, "", "</details>");
  return lines.join("\n") + "\n";
}
