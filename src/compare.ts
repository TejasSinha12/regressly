import { median, type CaseResult, type RunResult, type SuiteResult } from "./run.js";

export interface SuiteChange {
  name: string;
  /** undefined when the suite is new in the second run. */
  qualityBefore?: number;
  qualityAfter: number;
  costBefore?: number;
  costAfter?: number;
  msBefore?: number;
  msAfter: number;
  /** Cases that passed before and fail now. These are the regressions. */
  broke: string[];
  /** Cases that failed before and pass now. */
  fixed: string[];
  /** Cases that fail in both runs: known problems, not regressions. */
  stillFailing: string[];
}

export interface Comparison {
  qualityBefore: number;
  qualityAfter: number;
  costBefore?: number;
  costAfter?: number;
  /** Median answer time of the cases both runs share, in ms; undefined when they share none. */
  msBefore?: number;
  msAfter?: number;
  suites: SuiteChange[];
  /** Suites in the first run that are gone from the second. */
  removed: string[];
  /**
   * Set when the tests both runs share cost more than the allowed increase (`--max-cost-increase`). Only suites in
   * both runs count, so adding a test file never looks like a cost jump.
   */
  costRise?: { before: number; after: number; percent: number; limit: number };
  /**
   * Set when the median answer time of the cases both runs share rose more than the allowed percent
   * (`--max-slower`). Cases that could not call the model don't count.
   */
  slower?: { before: number; after: number; percent: number; limit: number };
  /** true when any case that passed now fails, a suite's quality dropped, or cost or speed got worse than allowed. */
  regressed: boolean;
}

export interface CompareOptions {
  /** Fail when the shared tests cost more than this many percent above the baseline, e.g. 20. */
  maxCostIncrease?: number;
  /** Fail when the shared cases' median answer time is more than this many percent above the baseline, e.g. 50. */
  maxSlower?: number;
}

function score(cases: CaseResult[]): number {
  const checks = cases.flatMap((c) => c.checks);
  return checks.length ? Math.round((100 * checks.filter((r) => r.pass).length) / checks.length) : 0;
}

function total(values: (number | undefined)[]): number | undefined {
  return values.some((v) => v === undefined) ? undefined : values.reduce<number>((a, v) => a + (v as number), 0);
}

/**
 * Cut `run` down to the cases `only` has, and score both the same way (from each case's checks), so a filtered
 * run's quality is compared with the same cases' quality in the baseline.
 */
function narrow(run: RunResult, only: RunResult): RunResult {
  const wanted = new Map(only.suites.map((s) => [s.name, new Set(s.cases.map((c) => c.name))]));
  const suites = run.suites
    .filter((s) => wanted.has(s.name))
    .map((s): SuiteResult => {
      const cases = s.cases.filter((c) => wanted.get(s.name)!.has(c.name));
      return { ...s, cases, quality: score(cases), passed: cases.filter((c) => c.pass).length, total: cases.length, cost: total(cases.map((c) => c.cost)) };
    });
  const cases = suites.flatMap((s) => s.cases);
  return { ...run, suites, quality: score(cases), passed: cases.filter((c) => c.pass).length, total: cases.length, cost: suites.length ? total(suites.map((s) => s.cost)) : undefined };
}

/** What the shared suites cost in each run, or undefined when any of them has no known price. */
function sharedCost(before: RunResult, after: RunResult): { before: number; after: number } | undefined {
  const old = new Map(before.suites.map((s) => [s.name, s.cost]));
  const shared = after.suites.filter((s) => old.has(s.name));
  if (!shared.length || shared.some((s) => s.cost === undefined || old.get(s.name) === undefined)) return undefined;
  return {
    before: shared.reduce((a, s) => a + (old.get(s.name) as number), 0),
    after: shared.reduce((a, s) => a + (s.cost as number), 0),
  };
}

/** The median answer time of the cases both runs have (same file, same case name), in each run. */
function sharedSpeed(before: RunResult, after: RunResult): { before: number; after: number } | undefined {
  const old = new Map(before.suites.flatMap((s) => s.cases.filter((c) => !c.error).map((c) => [`${s.name}\u0000${c.name}`, c.ms] as const)));
  const pairs = after.suites.flatMap((s) => s.cases.filter((c) => !c.error && old.has(`${s.name}\u0000${c.name}`)).map((c) => [old.get(`${s.name}\u0000${c.name}`)!, c.ms]));
  if (!pairs.length) return undefined;
  return { before: median(pairs.map((p) => p[0])), after: median(pairs.map((p) => p[1])) };
}

/**
 * Compare a baseline run with a new one, suite by suite and case by case (matched by name). A case that was already
 * failing doesn't count as a regression, so a known problem never blocks an unrelated change.
 */
export function compare(before: RunResult, after: RunResult, options: CompareOptions = {}): Comparison {
  // a run of only some cases is compared with the same cases of the baseline, not with all of it
  if (after.filter !== undefined) [before, after] = [narrow(before, after), narrow(after, after)];
  const old = new Map(before.suites.map((s) => [s.name, s]));
  const suites = after.suites.map((s): SuiteChange => {
    const b = old.get(s.name);
    const was = new Map(b?.cases.map((c) => [c.name, c.pass]) ?? []);
    const broke: string[] = [];
    const fixed: string[] = [];
    const stillFailing: string[] = [];
    for (const c of s.cases) {
      const prev = was.get(c.name);
      if (prev === true && !c.pass) broke.push(c.name);
      else if (prev === false && c.pass) fixed.push(c.name);
      else if (prev === false && !c.pass) stillFailing.push(c.name);
    }
    return {
      name: s.name,
      qualityBefore: b?.quality,
      qualityAfter: s.quality,
      costBefore: b?.cost,
      costAfter: s.cost,
      msBefore: b?.ms,
      msAfter: s.ms,
      broke,
      fixed,
      stillFailing,
    };
  });
  const now = new Set(after.suites.map((s) => s.name));
  let costRise: Comparison["costRise"];
  const limit = options.maxCostIncrease;
  const cost = limit === undefined ? undefined : sharedCost(before, after);
  // a baseline that cost nothing (echo, local models) can't rise by a percentage
  if (limit !== undefined && cost && cost.before > 0 && cost.after > cost.before * (1 + limit / 100)) {
    costRise = { ...cost, percent: Math.round((100 * (cost.after - cost.before)) / cost.before), limit };
  }
  let slower: Comparison["slower"];
  const slowLimit = options.maxSlower;
  const speed = sharedSpeed(before, after);
  // the echo model answers in 0 ms, and nothing is a percent slower than 0
  if (slowLimit !== undefined && speed && speed.before > 0 && speed.after > speed.before * (1 + slowLimit / 100)) {
    slower = { ...speed, percent: Math.round((100 * (speed.after - speed.before)) / speed.before), limit: slowLimit };
  }
  const worse = suites.some((s) => s.broke.length > 0 || (s.qualityBefore !== undefined && s.qualityAfter < s.qualityBefore));
  return {
    qualityBefore: before.quality,
    qualityAfter: after.quality,
    costBefore: before.cost,
    costAfter: after.cost,
    ...(speed ? { msBefore: speed.before, msAfter: speed.after } : {}),
    suites,
    removed: after.filter !== undefined ? [] : before.suites.filter((s) => !now.has(s.name)).map((s) => s.name),
    ...(costRise ? { costRise } : {}),
    ...(slower ? { slower } : {}),
    regressed: worse || !!costRise || !!slower,
  };
}
