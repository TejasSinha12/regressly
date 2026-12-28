import { answerWithCalls } from "./checks.js";
import { median, qualityOf, type CaseResult, type RunResult, type SuiteResult } from "./run.js";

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
  /** Cases that pass in both runs, with another answer: nothing a check minds, but worth a look before a prompt change ships. */
  changed: string[];
  /** The answers of each case in `broke` and `changed`, tool calls included: what it said before, and what it says now. */
  answers: Record<string, { before: string; after: string }>;
  /** Cases that failed before and pass now. */
  fixed: string[];
  /** Cases that fail in both runs: known problems, not regressions. */
  stillFailing: string[];
  /** Cases the baseline doesn't have. They count toward the run, not toward what got worse. */
  added: string[];
  /** Those of `added` that fail. */
  addedFailing: string[];
  /** Cases the baseline has and this run doesn't: deleted or renamed, so what they checked is no longer checked. */
  removed: string[];
  /**
   * Cases that can't be judged because the model could not be called: in this run, or in the baseline when the case
   * fails now. That is no verdict on the prompt, but the run can't be called good either.
   */
  notCompared: string[];
}

export interface Comparison {
  /** Quality of the cases both runs have. undefined when the baseline has no tests at all, e.g. on the pull request that adds the first ones. */
  qualityBefore?: number;
  qualityAfter: number;
  /** What the cases both runs share cost, so a new test doesn't show up as a price rise. Each run's own cost when they share none. */
  costBefore?: number;
  costAfter?: number;
  /** Median answer time of the cases both runs share, in ms; undefined when they share none. */
  msBefore?: number;
  msAfter?: number;
  suites: SuiteChange[];
  /** Suites in the first run that are gone from the second. */
  removed: string[];
  /**
   * Set when the tests both runs share cost more than the allowed increase (`--max-cost-increase`). Only cases in
   * both runs count, so adding a test never looks like a cost jump.
   */
  costRise?: { before: number; after: number; percent: number; limit: number };
  /**
   * Set when the median answer time of the cases both runs share rose more than the allowed percent
   * (`--max-slower`). Cases that could not call the model don't count.
   */
  slower?: { before: number; after: number; percent: number; limit: number };
  /**
   * true when any case that passed now fails, a suite's quality dropped, cost or speed got worse than allowed, or
   * some cases could not be compared because the model could not be called.
   */
  regressed: boolean;
}

export interface CompareOptions {
  /** Fail when the shared tests cost more than this many percent above the baseline, e.g. 20. */
  maxCostIncrease?: number;
  /** Fail when the shared cases' median answer time is more than this many percent above the baseline, e.g. 50. */
  maxSlower?: number;
}

function score(cases: CaseResult[]): number {
  return qualityOf(cases.flatMap((c) => c.checks));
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

/** The cases both suites have an answer for, or undefined when that is all of them and nothing needs cutting down. */
function sharedCases(a: SuiteResult, b: SuiteResult): Set<string> | undefined {
  const inB = new Set(b.cases.filter((c) => !c.error).map((c) => c.name));
  const shared = new Set(a.cases.filter((c) => !c.error && inB.has(c.name)).map((c) => c.name));
  return shared.size === b.cases.length && shared.size === a.cases.length ? undefined : shared;
}

/**
 * Both runs cut down to the cases they share, so a new test (often one for a known bug) can't look like a quality
 * drop, and an easy new one can't hide a real drop. A suite whose cases didn't change keeps its own score.
 */
function shareCases(before: RunResult, after: RunResult): [RunResult, RunResult] {
  const cut = (run: RunResult, other: RunResult): RunResult => {
    const others = new Map(other.suites.map((s) => [s.name, s]));
    let changed = false;
    const suites = run.suites.flatMap((s): SuiteResult[] => {
      const o = others.get(s.name);
      const shared = o ? sharedCases(s, o) : new Set<string>();
      if (!shared) return [s];
      changed = true;
      const cases = s.cases.filter((c) => shared.has(c.name));
      return cases.length ? [{ ...s, cases, quality: score(cases), cost: total(cases.map((c) => c.cost)) }] : [];
    });
    return changed ? { ...run, suites, quality: score(suites.flatMap((s) => s.cases)) } : run;
  };
  const cutBefore = cut(before, after);
  // nothing in common: there is no fairer score than each run's own
  return cutBefore.suites.length ? [cutBefore, cut(after, before)] : [before, after];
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

/** How much higher, in percent. One decimal when a whole number would read as no more than the limit: "rose 20%, more than the 20% allowed". */
function risePercent(before: number, after: number, limit: number): number {
  const exact = (100 * (after - before)) / before;
  if (Math.round(exact) > limit) return Math.round(exact);
  return Math.max(Math.ceil(exact * 10) / 10, 0.1);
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
  const partial = after.filter !== undefined || after.failedOnly;
  if (partial) [before, after] = [narrow(before, after), narrow(after, after)];
  const [sharedBefore, sharedAfter] = shareCases(before, after);
  const scoreIn = (run: RunResult) => new Map(run.suites.map((s) => [s.name, s.quality]));
  const [scoredBefore, scoredAfter] = [scoreIn(sharedBefore), scoreIn(sharedAfter)];
  const old = new Map(before.suites.map((s) => [s.name, s]));
  const suites = after.suites.map((s): SuiteChange => {
    const b = old.get(s.name);
    const was = new Map(b?.cases.map((c) => [c.name, c]) ?? []);
    const broke: string[] = [];
    const answers: SuiteChange["answers"] = Object.create(null);
    const fixed: string[] = [];
    const changed: string[] = [];
    const stillFailing: string[] = [];
    const notCompared: string[] = [];
    const added = b ? s.cases.filter((c) => !was.has(c.name)) : [];
    const has = new Set(s.cases.map((c) => c.name));
    // a file with no case in common has nothing to compare, like a new one
    const comparable = b !== undefined && s.cases.some((c) => !c.error && was.has(c.name) && !was.get(c.name)!.error);
    for (const c of s.cases) {
      const prev = was.get(c.name);
      const keepAnswers = (before: CaseResult) => {
        answers[c.name] = { before: answerWithCalls(before.output, before.toolCalls), after: answerWithCalls(c.output, c.toolCalls) };
        return answers[c.name].before.trim() !== answers[c.name].after.trim();
      };
      // the model could not be called in either run: a known problem, e.g. an input too long for the model
      if (prev?.error && c.error) stillFailing.push(c.name);
      else if (c.error || (prev?.error && !c.pass)) notCompared.push(c.name);
      else if (prev?.error) continue;
      else if (prev?.pass && !c.pass) {
        broke.push(c.name);
        keepAnswers(prev);
      } else if (prev?.pass && c.pass) {
        if (keepAnswers(prev)) changed.push(c.name);
        else delete answers[c.name];
      }
      else if (prev && !prev.pass && c.pass) fixed.push(c.name);
      else if (prev && !c.pass) stillFailing.push(c.name);
    }
    return {
      name: s.name,
      qualityBefore: comparable ? scoredBefore.get(s.name) : undefined,
      qualityAfter: comparable ? scoredAfter.get(s.name)! : s.quality,
      costBefore: b?.cost,
      costAfter: s.cost,
      msBefore: b?.ms,
      msAfter: s.ms,
      broke,
      changed,
      answers: { ...answers },
      fixed,
      stillFailing,
      added: added.map((c) => c.name),
      addedFailing: added.filter((c) => !c.pass && !c.error).map((c) => c.name),
      removed: b ? b.cases.filter((c) => !has.has(c.name)).map((c) => c.name) : [],
      notCompared,
    };
  });
  const now = new Set(after.suites.map((s) => s.name));
  let costRise: Comparison["costRise"];
  const limit = options.maxCostIncrease;
  const cost = sharedCost(sharedBefore, sharedAfter);
  // a baseline that cost nothing (echo, local models) can't rise by a percentage
  if (limit !== undefined && cost && cost.before > 0 && cost.after > cost.before * (1 + limit / 100)) {
    costRise = { ...cost, percent: risePercent(cost.before, cost.after, limit), limit };
  }
  let slower: Comparison["slower"];
  const slowLimit = options.maxSlower;
  const speed = sharedSpeed(before, after);
  // the echo model answers in 0 ms, and nothing is a percent slower than 0
  if (slowLimit !== undefined && speed && speed.before > 0 && speed.after > speed.before * (1 + slowLimit / 100)) {
    slower = { ...speed, percent: risePercent(speed.before, speed.after, slowLimit), limit: slowLimit };
  }
  const worse = suites.some((s) => s.broke.length > 0 || (s.qualityBefore !== undefined && s.qualityAfter < s.qualityBefore));
  return {
    qualityBefore: before.suites.length ? sharedBefore.quality : undefined,
    qualityAfter: sharedAfter.quality,
    costBefore: cost ? cost.before : before.cost,
    costAfter: cost ? cost.after : after.cost,
    ...(speed ? { msBefore: speed.before, msAfter: speed.after } : {}),
    suites,
    removed: partial ? [] : before.suites.filter((s) => !now.has(s.name)).map((s) => s.name),
    ...(costRise ? { costRise } : {}),
    ...(slower ? { slower } : {}),
    regressed: worse || suites.some((s) => s.notCompared.length > 0) || !!costRise || !!slower,
  };
}
