import type { RunResult } from "./run.js";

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
  suites: SuiteChange[];
  /** Suites in the first run that are gone from the second. */
  removed: string[];
  /** true when any case that passed now fails, or a suite's quality dropped. */
  regressed: boolean;
}

/**
 * Compare a baseline run with a new one, suite by suite and case by case (matched by name). A case that was already
 * failing doesn't count as a regression, so a known problem never blocks an unrelated change.
 */
export function compare(before: RunResult, after: RunResult): Comparison {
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
  return {
    qualityBefore: before.quality,
    qualityAfter: after.quality,
    costBefore: before.cost,
    costAfter: after.cost,
    suites,
    removed: before.suites.filter((s) => !now.has(s.name)).map((s) => s.name),
    regressed: suites.some((s) => s.broke.length > 0 || (s.qualityBefore !== undefined && s.qualityAfter < s.qualityBefore)),
  };
}
