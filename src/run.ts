import { cacheKey, type AnswerCache } from "./cache.js";
import { runCheck, type CheckResult } from "./checks.js";
import { providerFor, ProviderError, type Completion, type Provider, type Request } from "./providers.js";
import { render, type Suite } from "./suite.js";

export interface CaseResult {
  name: string;
  pass: boolean;
  checks: CheckResult[];
  output: string;
  ms: number;
  inputTokens?: number;
  outputTokens?: number;
  cost?: number;
  /** Set when the model could not be called at all. */
  error?: string;
  refused?: boolean;
  truncated?: boolean;
  /** The answer came from the cache: no model call, no cost this time. */
  cached?: boolean;
}

export interface SuiteResult {
  name: string;
  file: string;
  model: string;
  /** Share of checks passed, 0 to 100. */
  quality: number;
  passed: number;
  total: number;
  /** Total cost in US dollars, when every case's price was known. */
  cost?: number;
  /** Median answer time in milliseconds. */
  ms: number;
  cases: CaseResult[];
}

export interface RunResult {
  version: 1;
  ranAt: string;
  quality: number;
  passed: number;
  total: number;
  cost?: number;
  /** How many answers came from the cache instead of the model. */
  cached?: number;
  suites: SuiteResult[];
}

export interface RunOptions {
  /** Overrides each suite's own model, e.g. to try a cheaper one. */
  model?: string;
  /** How many model calls run at once (default 4). */
  concurrency?: number;
  /** Reuse saved answers for unchanged cases. The free echo model is never cached. */
  cache?: AnswerCache;
  /** For tests: build providers some other way. */
  providerFor?: (spec: string) => Provider;
  onCase?: (suite: Suite, result: CaseResult) => void;
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function sum(values: (number | undefined)[]): number | undefined {
  if (!values.length || values.some((v) => v === undefined)) return undefined;
  return values.reduce<number>((a, b) => a + (b as number), 0);
}

/** Run tasks with at most `limit` in flight, keeping results in input order. */
async function pool<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await task(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function complete(provider: Provider, request: Request, cache?: AnswerCache): Promise<Completion & { cached?: boolean }> {
  if (!cache || provider.id === "echo") return provider.complete(request);
  const key = cacheKey(provider.id, request);
  const saved = await cache.get(key);
  if (saved) return { ...saved, cached: true };
  const answer = await provider.complete(request);
  await cache.set(key, answer);
  return answer;
}

async function runCase(suite: Suite, provider: Provider, index: number, cache?: AnswerCache): Promise<CaseResult> {
  const c = suite.cases[index];
  const where = `${suite.file}, case "${c.name}"`;
  const request: Request = {
    system: suite.system === undefined ? undefined : render(suite.system, c.vars, where),
    prompt: render(suite.prompt, c.vars, where),
    temperature: suite.temperature,
    maxTokens: suite.maxTokens,
    effort: suite.effort,
  };
  const checks = [...suite.expect, ...c.expect];
  try {
    const answer = await complete(provider, request, cache);
    const results = checks.map((check) => runCheck(check, answer.text));
    if (answer.refused) results.unshift({ check: "answered", pass: false, reason: "the model refused to answer" });
    else if (answer.truncated) results.unshift({ check: "complete", pass: false, reason: "the answer was cut off at max-tokens" });
    return {
      name: c.name,
      pass: results.every((r) => r.pass),
      checks: results,
      output: answer.text,
      ms: answer.ms,
      inputTokens: answer.inputTokens,
      outputTokens: answer.outputTokens,
      cost: answer.cost,
      refused: answer.refused,
      truncated: answer.truncated,
      cached: answer.cached,
    };
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    return {
      name: c.name,
      pass: false,
      checks: checks.map((check) => ({ check: runCheck(check, "").check, pass: false, reason: "not run" })),
      output: "",
      ms: 0,
      error: error.message,
    };
  }
}

/** Run every case of every suite against its model and score the answers. */
export async function run(suites: Suite[], options: RunOptions = {}): Promise<RunResult> {
  const makeProvider = options.providerFor ?? ((spec: string) => providerFor(spec));
  const providers = new Map<string, Provider>();
  const jobs: { suite: Suite; provider: Provider; index: number }[] = [];
  for (const suite of suites) {
    const spec = options.model ?? suite.model;
    if (!spec) throw new ProviderError(`${suite.file} has no "model". Add one (e.g. model: anthropic:claude-opus-5-5) or pass --model.`);
    if (!providers.has(spec)) providers.set(spec, makeProvider(spec));
    suite.cases.forEach((_, index) => jobs.push({ suite, provider: providers.get(spec)!, index }));
  }

  const results = await pool(jobs, Math.max(1, options.concurrency ?? 4), async (job) => {
    const result = await runCase(job.suite, job.provider, job.index, options.cache);
    options.onCase?.(job.suite, result);
    return result;
  });

  const suiteResults = suites.map((suite): SuiteResult => {
    const cases = results.filter((_, i) => jobs[i].suite === suite);
    const checks = cases.flatMap((c) => c.checks);
    return {
      name: suite.name,
      file: suite.file,
      model: options.model ?? suite.model!,
      quality: checks.length ? Math.round((100 * checks.filter((r) => r.pass).length) / checks.length) : 0,
      passed: cases.filter((c) => c.pass).length,
      total: cases.length,
      cost: sum(cases.map((c) => c.cost)),
      ms: median(cases.filter((c) => !c.error).map((c) => c.ms)),
      cases,
    };
  });

  const allChecks = results.flatMap((c) => c.checks);
  const cached = results.filter((c) => c.cached).length;
  return {
    version: 1,
    ranAt: new Date().toISOString(),
    quality: allChecks.length ? Math.round((100 * allChecks.filter((r) => r.pass).length) / allChecks.length) : 0,
    passed: results.filter((c) => c.pass).length,
    total: results.length,
    cost: sum(suiteResults.map((s) => s.cost)),
    ...(cached ? { cached } : {}),
    suites: suiteResults,
  };
}
