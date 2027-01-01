import type { Budget } from "./budget.js";
import { cacheKey, type AnswerCache } from "./cache.js";
import type { Prices } from "./config.js";
import { calledWith, describe, dollars, formatToolCall, flatChecks, isToolCheck, nonePassed, runCheck, runNewCheck, runToolCheck, type Check, type CheckResult } from "./checks.js";
import { isExec, runScript } from "./exec.js";
import { judgeRequest, judgeResult } from "./judge.js";
import { priceOf, providerFor, ProviderError, type Completion, type Provider, type Request, type ToolCall, type ToolResult } from "./providers.js";
import { checksFor, render, type Case, type Mock, type Step, type Suite } from "./suite.js";

/** A tool call of the model, with what mock-tools gave back. `together`: made in the same message as the one before it. */
export type MadeCall = ToolCall & { result?: string; failed?: true; together?: true };

export interface CaseResult {
  name: string;
  pass: boolean;
  checks: CheckResult[];
  output: string;
  /** The tools the model asked to call, with their arguments, and with mock-tools what they gave back. */
  toolCalls?: MadeCall[];
  ms: number;
  inputTokens?: number;
  outputTokens?: number;
  cost?: number;
  /** Set when the model could not be called at all. */
  error?: string;
  refused?: boolean;
  truncated?: boolean;
  offSchema?: boolean;
  /** The answer came from the cache: no model call, no cost this time. */
  cached?: boolean;
  /** With --repeat: how many times the case ran, and how many of those passed. */
  runs?: number;
  passes?: number;
  /** Passed some runs and failed others: the answer is not reliable. */
  flaky?: boolean;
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
  /** Set when only some cases ran (--filter): the text they matched. */
  filter?: string;
  /** Set when only the cases that failed in the run before this one ran (--failed). */
  failedOnly?: true;
  suites: SuiteResult[];
}

export interface RunOptions {
  /** Overrides each suite's own model, e.g. to try a cheaper one. */
  model?: string;
  /** For test files that name no model, e.g. from .regressly.yaml. */
  defaultModel?: string;
  /** For judge checks in files that name no judge-model, e.g. from .regressly.yaml. */
  defaultJudgeModel?: string;
  /** How many model calls run at once (default 4). */
  concurrency?: number;
  /** Grades `judge` checks, over each suite's judge-model. Default: the suite's own model, not --model, so scores stay comparable when you try another model. */
  judgeModel?: string;
  /** Run every case this many times (default 1). A case passes only if every run passes, or as many as passRate asks. */
  repeat?: number;
  /** The percent of a case's runs that must pass (default 100). */
  passRate?: number;
  /** Dollars per million tokens by "provider:model", from .regressly.yaml. Wins over built-in prices. */
  prices?: Prices;
  /** Reuse saved answers for unchanged cases. The echo model and exec: commands are never cached. */
  cache?: AnswerCache;
  /** Stop calling models once this much is spent. Give the same one to both runs of a comparison. */
  budget?: Budget;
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

/**
 * The share of checks that passed, 0 to 100. Only a run without a failed check scores 100, and only one without a
 * passed check scores 0: 299 of 300 is 99, not a rounded 100.
 */
export function qualityOf(checks: CheckResult[]): number {
  if (!checks.length) return 0;
  const passed = checks.filter((r) => r.pass).length;
  const score = Math.round((100 * passed) / checks.length);
  if (passed === checks.length || passed === 0) return score;
  return Math.min(99, Math.max(1, score));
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

/** Put a price on an answer: the user's price for the model if set, and nothing to pay for a local Ollama model. */
export function withPrice<T extends Completion>(id: string, answer: T, prices?: Prices): T {
  const price = prices?.[id];
  if (price && answer.inputTokens !== undefined && answer.outputTokens !== undefined) {
    return { ...answer, cost: (answer.inputTokens * price.input + answer.outputTokens * price.output) / 1_000_000 };
  }
  // worked out again for a saved answer, which may be older than the model's price in regressly
  if (id.startsWith("anthropic:")) return { ...answer, cost: priceOf(id.slice("anthropic:".length), answer.inputTokens, answer.outputTokens) ?? answer.cost };
  if (answer.cost === undefined && id.startsWith("ollama:")) return { ...answer, cost: 0 };
  return answer;
}

/** One real model call, counted against the budget. */
async function pay(provider: Provider, request: Request, { budget, prices }: RunOptions): Promise<Completion> {
  if (provider.id !== "echo") budget?.check();
  const answer = await provider.complete(request);
  budget?.add(provider.id, withPrice(provider.id, answer, prices));
  return answer;
}

async function complete(provider: Provider, request: Request, round: number, options: RunOptions): Promise<Completion & { cached?: boolean }> {
  const { cache, prices } = options;
  if (!cache || provider.neverSaved) return withPrice(provider.id, await pay(provider, request, options), prices);
  const key = cacheKey(provider.id, request, round, provider.server);
  const saved = await cache.get(key);
  // priced after reading, so a changed price applies to saved answers too
  if (saved) return withPrice(provider.id, { ...saved, cached: true }, prices);
  // another case may be sending this very prompt right now: wait for its answer instead of paying for a second one
  const calls = inFlight.get(cache) ?? new Map<string, Promise<Completion>>();
  inFlight.set(cache, calls);
  const asked = calls.get(key);
  if (asked) return withPrice(provider.id, { ...(await asked), cached: true }, prices);
  const call = pay(provider, request, options).then(async (answer) => {
    await cache.set(key, answer);
    return answer;
  });
  calls.set(key, call);
  try {
    return withPrice(provider.id, await call, prices);
  } finally {
    calls.delete(key);
  }
}

/** The model calls being made right now, by cache key, for each cache. */
const inFlight = new WeakMap<AnswerCache, Map<string, Promise<Completion>>>();

interface Job {
  suite: Suite;
  provider: Provider;
  judge?: Provider;
  index: number;
  round: number;
}

interface Graded {
  result: CheckResult;
  judged?: { cost?: number };
  error?: string;
}

/**
 * The checks of an any-of one after the other, until one passes. Those that need a judge or a script come last: a judge is
 * only paid when the free checks could not settle it.
 */
async function gradeAny(name: string, checks: Check[], gradeOne: (check: Check) => Promise<Graded>): Promise<Graded> {
  const slow = (c: Check) => Number(flatChecks([c]).some((x) => x.type === "judge")) * 2 + Number(flatChecks([c]).some((x) => x.type === "run"));
  const tried = new Map<Check, Graded>();
  let judged: { cost?: number } | undefined;
  let passed = false;
  for (const check of [...checks].sort((a, b) => slow(a) - slow(b))) {
    const graded = await gradeOne(check);
    tried.set(check, graded);
    if (graded.judged) judged = { cost: judged ? sum([judged.cost, graded.judged.cost]) : graded.judged.cost };
    passed = graded.result.pass;
    if (passed) break;
  }
  const paid = judged ? { judged } : {};
  if (passed) return { result: { check: name, pass: true }, ...paid };
  // in the order they are written; one that could not be run might have passed, so then there is no verdict
  const all = checks.map((c) => tried.get(c)!);
  const error = all.find((g) => g.error)?.error;
  return { result: { check: name, pass: false, reason: error ? "not run" : nonePassed(all.map((g) => g.result)) }, ...paid, ...(error ? { error } : {}) };
}

async function grade(check: Check, request: Request, answer: Answer, job: Job, options: RunOptions): Promise<Graded> {
  const name = describe(check);
  if (check.type === "any-of") return gradeAny(name, check.checks, (c) => grade(c, request, answer, job, options));
  if (check.type === "max-ms") {
    if (answer.ms <= check.value) return { result: { check: name, pass: true } };
    // a saved answer keeps the time of the call that made it
    const saved = answer.cached ? ", time of the saved answer; --no-cache to time it again" : "";
    return { result: { check: name, pass: false, reason: `answer took ${answer.ms} ms (max ${check.value}${saved})` } };
  }
  if (check.type === "max-cost") {
    // the echo model is free; any other model needs a known price, or the limit means nothing
    const cost = job.provider.id === "echo" ? 0 : answer.cost;
    if (cost === undefined && isExec(job.provider.id)) return { result: { check: name, pass: false, reason: 'cost unknown: have the app write { "cost": 0.002 } to the file $REGRESSLY_RESULT' } };
    if (cost === undefined) return { result: { check: name, pass: false, reason: `cost unknown for ${job.provider.id}: add its price under "prices:" in .regressly.yaml` } };
    if (cost <= check.value) return { result: { check: name, pass: true } };
    return { result: { check: name, pass: false, reason: `answer cost ${dollars(cost)} (max ${dollars(check.value)})` } };
  }
  if (isToolCheck(check)) return { result: runToolCheck(check, answer.toolCalls ?? [], answer.text, request.tools) };
  if (check.type === "no-new") return { result: runNewCheck(check, answer.text, textSent(request)) };
  if (check.type === "run") {
    const c = job.suite.cases[job.index];
    try {
      return { result: await runScript(name, check.command, answer.text, { name: c.name, vars: c.vars, prompt: request.prompt, toolCalls: answer.toolCalls ?? [] }) };
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      return { result: { check: name, pass: false, reason: "not run" }, error: `a check could not be run: ${error.message}` };
    }
  }
  if (check.type !== "judge") return { result: runCheck(check, answer.text) };
  // no point paying a judge to grade an answer that never came
  if (answer.refused) return { result: { check: name, pass: false, reason: "not judged: the model refused" } };
  if (!job.judge || job.judge.id === "echo") {
    return { result: { check: name, pass: false, reason: 'the echo model can\'t judge. Set "judge-model" (e.g. anthropic:claude-haiku-5-5)' } };
  }
  if (isExec(job.judge.id)) {
    return { result: { check: name, pass: false, reason: 'the app can\'t judge its own answers. Set "judge-model" (e.g. anthropic:claude-haiku-5-5)' } };
  }
  try {
    const reply = await complete(job.judge, judgeRequest(check.rule, request.prompt, answer.text, request.history, answer.open, request.toolResults, request.attachments), job.round, options);
    return { result: judgeResult(name, reply), judged: { cost: reply.cost } };
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    return { result: { check: name, pass: false, reason: "not run" }, error: `the judge could not be called: ${error.message}` };
  }
}

/** Every text a request sends, for no-new. A number in a tool's description or in the schema was sent as well. */
function textSent(r: Request): string {
  const results = [...(r.history ?? []), r].flatMap((m) => m.toolResults ?? []).flatMap((t) => [JSON.stringify(t.input), t.result]);
  return [r.system, ...(r.history ?? []).map((t) => t.content), r.prompt, ...results, r.tools && JSON.stringify(r.tools), r.outputSchema && JSON.stringify(r.outputSchema)].filter(Boolean).join("\n");
}

/** What one case sends to the model, with its vars filled in. */
export function requestOf(suite: Suite, c: Case): Request {
  const where = `${suite.file}, case "${c.name}"`;
  const history = c.history ?? suite.history ?? [];
  return {
    system: suite.system === undefined ? undefined : render(suite.system, c.vars, where),
    ...(history.length ? { history: history.map((turn) => ({ ...turn, content: render(turn.content, c.vars, where) })) } : {}),
    prompt: render(suite.prompt, c.vars, where),
    temperature: suite.temperature,
    maxTokens: suite.maxTokens,
    effort: suite.effort,
    ...(c.attachments?.length ? { attachments: c.attachments } : {}),
    ...(suite.tools?.length ? { tools: suite.tools } : {}),
    ...(suite.outputSchema ? { outputSchema: suite.outputSchema } : {}),
    ...(c.toolResults?.length ? { toolResults: c.toolResults } : {}),
  };
}

/** The user's next message in a chat: what was sent before, and the answer to it, become its history. */
export function nextRequest(request: Request, answer: string, step: Step, vars: Record<string, string>, where: string): Request {
  const { history = [], prompt, attachments, toolResults, ...rest } = request;
  return {
    ...rest,
    history: [...history, { role: "user", content: prompt, ...(attachments?.length ? { attachments } : {}), ...(toolResults?.length ? { toolResults } : {}) }, { role: "assistant", content: answer }],
    prompt: render(step.user, vars, where),
    ...(step.attachments?.length ? { attachments: step.attachments } : {}),
  };
}

const OFF_SCHEMA = "the model could not fit its answer into the output schema";

/** An answer that stopped before it was done. An app uses nothing of it, so the tools it calls are not answered either. */
export const stopped = (answer: Pick<Completion, "refused" | "truncated" | "offSchema">) => !!(answer.refused || answer.truncated || answer.offSchema);

/** Why a chat can't go on after this answer, or undefined when it can. */
export function chatEnd(answer: Pick<Completion, "text" | "refused" | "truncated" | "offSchema" | "toolCalls">): string | undefined {
  if (answer.refused) return "the model refused to answer";
  if (answer.truncated) return "the answer was cut off";
  if (answer.offSchema) return OFF_SCHEMA;
  if (answer.toolCalls?.length) return `the model called ${answer.toolCalls.map((c) => c.name).join(", ")}, and the test doesn't say what the tool gives back. Add it under mock-tools`;
  return answer.text.trim() ? undefined : "the answer is empty";
}

/** How often in a row the model may call tools. One that goes on after that is most likely going round in circles. */
export const MAX_ROUNDS = 20;

/** Every tool call in a request that already has its result, the oldest first. */
const callsIn = (r: Request): ToolCall[] => [...(r.history ?? []).flatMap((t) => t.toolResults ?? []), ...(r.toolResults ?? [])];

/** The tool calls the model made in this run, without those the test began with. */
export const madeSince = (start: Request, now: Request): ToolCall[] => callsIn(now).slice(callsIn(start).length);

/**
 * What the test gives back for these calls, made in one message; undefined when it has nothing for one of them. `before` are the
 * calls the model made earlier, for a result that is not the same every time.
 */
export function mockResults(answer: Pick<Completion, "toolCalls" | "message">, mocks: Mock[] = [], before: ToolCall[] = []): ToolResult[] | undefined {
  const mockFor = (call: ToolCall) => mocks.find((m) => m.tool === call.name && (!m.args || calledWith(call, m.args)));
  const calls = answer.toolCalls ?? [];
  const results = calls.map((call, i): ToolResult | undefined => {
    const mock = mockFor(call);
    if (!mock) return undefined;
    const nth = mock.gives.length > 1 ? [...before, ...calls.slice(0, i)].filter((c) => mockFor(c) === mock).length : 0;
    return { ...call, ...mock.gives[Math.min(nth, mock.gives.length - 1)], ...(i ? { together: true as const } : answer.message ? { message: answer.message } : {}) };
  });
  return results.length && results.every((r) => r !== undefined) ? results : undefined;
}

/** The model's answer, after all the tools it called on the way. Tokens, cost and time are those of every call to it. */
interface Answer extends Completion {
  cached?: boolean;
  toolCalls?: MadeCall[];
  /** The calls of its last message: the tools it still waits for. */
  open?: ToolCall[];
}

/** Ask the model, and as long as it calls tools the test has results for, give it those and ask again. */
async function converse(job: Job, first: Request, options: RunOptions): Promise<{ answer: Answer; request: Request }> {
  // an app calls its own tools: what it reports has already happened
  const c = job.suite.cases[job.index];
  const mocks = isExec(job.provider.id) ? [] : c.mocks;
  const start = requestOf(job.suite, c);
  let request = first;
  const answers: Answer[] = [];
  const calls: MadeCall[] = [];
  for (;;) {
    const answer = await complete(job.provider, request, job.round, options);
    answers.push(answer);
    const results = stopped(answer) || answers.length > MAX_ROUNDS ? undefined : mockResults(answer, mocks, madeSince(start, request));
    // an app only says which tools it called, one after the other
    calls.push(...(answer.toolCalls ?? []).map((call, i) => ({ ...call, ...(results ? { result: results[i].result, ...(results[i].failed ? { failed: true as const } : {}) } : {}), ...(i && !isExec(job.provider.id) ? { together: true as const } : {}) })));
    if (!results) break;
    request = { ...request, toolResults: [...(request.toolResults ?? []), ...results] };
  }
  const last = answers.at(-1)!;
  return {
    request,
    answer: {
      ...last,
      inputTokens: sum(answers.map((a) => a.inputTokens)),
      outputTokens: sum(answers.map((a) => a.outputTokens)),
      cost: sum(answers.map((a) => a.cost)),
      ms: answers.reduce((n, a) => n + a.ms, 0),
      cached: answers.every((a) => a.cached) || undefined,
      ...(calls.length ? { toolCalls: calls } : {}),
      open: last.toolCalls,
    },
  };
}

/** Why a model that waits for a tool gets no further, when that is a mistake of the model or a gap in the test. */
function stuck(open: ToolCall[], mocks: Mock[] = [], rounds: number): CheckResult | undefined {
  if (rounds > MAX_ROUNDS) return { check: "finished", pass: false, reason: `the model still calls tools after ${MAX_ROUNDS} rounds of them` };
  // a tool without any result is where the test wants to stop, e.g. before the refund
  if (open.some((call) => !mocks.some((m) => m.tool === call.name))) return undefined;
  const call = open.find((c) => !mocks.some((m) => m.tool === c.name && (!m.args || calledWith(c, m.args))));
  return call && { check: "mock-tools", pass: false, reason: `the model called ${formatToolCall(call)}, and no result under mock-tools fits these arguments. Add one without args for any other call` };
}

/** The result of one question, the request with every tool result it took, and the calls the model still waits for. */
interface Asked {
  result: Answered;
  request: Request;
  open?: ToolCall[];
}

type Answered = Omit<CaseResult, "name">;

const notRun = (checks: Check[], reason = "not run"): CheckResult[] => checks.map((check) => ({ check: describe(check), pass: false, reason }));

/** One question to the model, and what the checks say about the answer. */
async function ask(job: Job, request: Request, checks: Check[], options: RunOptions): Promise<Asked> {
  try {
    const { answer, request: sent } = await converse(job, request, options);
    const graded = await Promise.all(checks.map((check) => grade(check, sent, answer, job, options)));
    const results = graded.map((g) => g.result);
    // the judge's calls are part of what the case costs. If either price is unknown so is the total: half a cost
    // would pass for the whole one
    const judged = graded.flatMap((g) => (g.judged ? [g.judged.cost] : []));
    const cost = judged.length ? sum([job.provider.id === "echo" ? 0 : answer.cost, ...judged]) : answer.cost;
    if (answer.refused) results.unshift({ check: "answered", pass: false, reason: "the model refused to answer" });
    else if (answer.truncated) results.unshift({ check: "complete", pass: false, reason: "the answer was cut off at max-tokens" });
    else if (answer.offSchema) results.unshift({ check: "output-schema", pass: false, reason: OFF_SCHEMA });
    // max-words and not-contains pass on nothing at all, so an empty answer needs its own verdict, unless a check asks for it
    else if (!answer.text.trim() && !answer.toolCalls?.length && !checks.some((c) => c.type === "equals" && !c.value.trim())) {
      results.unshift({ check: "answered", pass: false, reason: "the answer is empty" });
    }
    const mocks = isExec(job.provider.id) ? undefined : job.suite.cases[job.index].mocks;
    const rounds = mocks ? (sent.toolResults ?? []).slice(request.toolResults?.length ?? 0).filter((t) => !t.together).length + 1 : 0;
    const gap = mocks && answer.open?.length && !stopped(answer) ? stuck(answer.open, mocks, rounds) : undefined;
    if (gap) results.unshift(gap);
    // without its judge a case has no verdict, so it must not count as broken; unless another check failed anyway
    const unjudged = graded.find((g) => g.error)?.error;
    const failed = results.some((r) => !r.pass && !graded.some((g) => g.error && g.result === r));
    if (unjudged && failed) for (const g of graded) if (g.error) g.result.reason = g.error;
    const result: Answered = {
      pass: results.every((r) => r.pass),
      ...(unjudged && !failed ? { error: unjudged } : {}),
      checks: results,
      output: answer.text,
      ...(answer.toolCalls?.length ? { toolCalls: answer.toolCalls } : {}),
      ms: answer.ms,
      inputTokens: answer.inputTokens,
      outputTokens: answer.outputTokens,
      cost,
      refused: answer.refused,
      truncated: answer.truncated,
      ...(answer.offSchema ? { offSchema: true } : {}),
      cached: answer.cached,
    };
    return { result, request: sent, open: answer.open };
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error;
    return { request, result: { pass: false, checks: notRun(checks), output: "", ms: 0, error: error.message } };
  }
}

async function runCase(job: Job, options: RunOptions): Promise<CaseResult> {
  const { suite } = job;
  const c = suite.cases[job.index];
  let { result: first, request, open } = await ask(job, requestOf(suite, c), [...suite.expect, ...c.expect], options);
  if (!c.then?.length) return { name: c.name, ...first };
  const parts = [first];
  let asked = 1;
  const said = [first.output];
  let end = first.error ? "not run" : chatEnd({ ...first, text: first.output, toolCalls: open });
  for (const step of c.then) {
    const checks = [...suite.expect, ...step.expect];
    if (end) {
      // counted as failed, or a chat that ends early would score better than one that goes wrong later
      parts.push({ pass: false, checks: checks.length ? notRun(checks, end === "not run" ? end : `not asked: ${end}`) : [{ check: "answered", pass: false, reason: `not asked: ${end}` }], output: "", ms: 0 });
      continue;
    }
    request = nextRequest(request, parts.at(-1)!.output, step, c.vars, `${suite.file}, case "${c.name}"`);
    const next = await ask(job, request, checks, options);
    const part = next.result;
    request = next.request;
    parts.push(part);
    asked++;
    said.push(`[user] ${request.prompt}`, part.output);
    end = part.error ? "not run" : chatEnd({ ...part, text: part.output, toolCalls: next.open });
  }
  return { name: c.name, ...joinChat(parts, asked, said) };
}

/** The answers of one chat as one result, of which the first `count` were asked for. What it cost and how long it took is their sum. */
function joinChat(parts: Answered[], count: number, said: string[]): Answered {
  const asked = parts.slice(0, count);
  const error = parts.find((p) => p.error)?.error;
  // an answer that was wrong before the call failed is a verdict: the case is broken, whatever would have come next
  const failed = asked.some((p) => !p.error && !p.pass);
  const toolCalls = parts.flatMap((p) => p.toolCalls ?? []);
  return {
    pass: parts.every((p) => p.pass),
    ...(error && !failed ? { error } : {}),
    checks: parts.flatMap((p, i) =>
      p.checks.map((r) => {
        const reason = p.error && failed && r.reason === "not run" ? p.error : r.reason;
        // "answer does not contain x" says which one: "answer 2 does not contain x"
        const numbered = reason?.startsWith("answer ") ? `answer ${i + 1} ${reason.slice("answer ".length)}` : `answer ${i + 1}: ${reason}`;
        return { ...r, check: `answer ${i + 1}: ${r.check}`, ...(reason ? { reason: numbered } : {}) };
      }),
    ),
    output: said.filter((text) => text.trim()).join("\n\n"),
    ...(toolCalls.length ? { toolCalls } : {}),
    ms: asked.reduce((n, p) => n + p.ms, 0),
    inputTokens: sum(asked.map((p) => p.inputTokens)),
    outputTokens: sum(asked.map((p) => p.outputTokens)),
    cost: sum(asked.map((p) => p.cost)),
    refused: parts.some((p) => p.refused) || undefined,
    truncated: parts.some((p) => p.truncated) || undefined,
    ...(parts.some((p) => p.offSchema) ? { offSchema: true } : {}),
    cached: asked.every((p) => p.cached) || undefined,
  };
}

/**
 * Fold the runs of one case into a single result. It shows the first failing run (or the first run when all
 * passed), and adds up tokens and cost, since every run was a real call. With a `passRate` below 100, a case that passed
 * often enough shows a run that passed.
 */
export function mergeRuns(runs: CaseResult[], passRate = 100): CaseResult {
  if (runs.length === 1) return runs[0];
  const passes = runs.filter((r) => r.pass).length;
  const enough = (n: number) => 100 * n >= passRate * runs.length;
  const pass = enough(passes);
  // a call that failed could have been the pass that was missing: then the case has no verdict, rather than a bad one
  const open = !pass && enough(passes + runs.filter((r) => r.error).length);
  // otherwise a real failing answer tells more than a failed call
  const shown = runs.find((r) => (pass ? r.pass : open ? r.error : !r.pass && !r.error)) ?? runs[0];
  const total = (key: "inputTokens" | "outputTokens" | "cost") => sum(runs.map((r) => r[key]));
  return {
    ...shown,
    pass,
    ms: median(runs.filter((r) => !r.error).map((r) => r.ms)),
    inputTokens: total("inputTokens"),
    outputTokens: total("outputTokens"),
    cost: total("cost"),
    cached: runs.every((r) => r.cached) || undefined,
    runs: runs.length,
    passes,
    // a call that never reached the model says nothing about how steady the answers are
    flaky: (passes > 0 && runs.some((r) => !r.pass && !r.error)) || undefined,
  };
}

/** Run every case of every suite against its model and score the answers. */
export async function run(suites: Suite[], options: RunOptions = {}): Promise<RunResult> {
  const makeProvider = options.providerFor ?? ((spec: string) => providerFor(spec));
  const providers = new Map<string, Provider>();
  const repeat = Math.max(1, options.repeat ?? 1);
  const jobs: Job[] = [];
  const get = (spec: string) => {
    if (!providers.has(spec)) {
      options.budget?.needsPrice(spec);
      providers.set(spec, makeProvider(spec));
    }
    return providers.get(spec)!;
  };
  for (const suite of suites) {
    const spec = options.model ?? suite.model ?? options.defaultModel;
    if (!spec) {
      throw new ProviderError(`${suite.file} has no "model". Add one (e.g. model: anthropic:claude-opus-5-5), set "model" in .regressly.yaml, or pass --model.`);
    }
    const provider = get(spec);
    const usesJudge = flatChecks(suite.cases.flatMap((c) => checksFor(suite, c))).some((c) => c.type === "judge");
    const judge = usesJudge ? get(options.judgeModel ?? suite.judgeModel ?? options.defaultJudgeModel ?? suite.model ?? options.defaultModel ?? spec) : undefined;
    for (let round = 0; round < repeat; round++) {
      suite.cases.forEach((_, index) => jobs.push({ suite, provider, judge, index, round }));
    }
  }

  const rounds = await pool(jobs, Math.max(1, options.concurrency ?? 4), async (job) => {
    const result = await runCase(job, options);
    options.onCase?.(job.suite, result);
    return result;
  });

  const results: CaseResult[] = [];
  const allChecks: CheckResult[] = [];
  const suiteResults = suites.map((suite): SuiteResult => {
    const mine = rounds.filter((_, i) => jobs[i].suite === suite);
    const cases = suite.cases.map((_, index) => mergeRuns(mine.filter((_, i) => i % suite.cases.length === index), options.passRate));
    results.push(...cases);
    // quality counts the checks of every run, so a case that passes 2 runs of 3 scores between pass and fail
    // a case that passed often enough counts as passed whole: else a slip that is allowed would be a quality drop in --compare
    const checks = mine.flatMap((c, i) => (cases[i % cases.length].pass ? cases[i % cases.length] : c).checks);
    allChecks.push(...checks);
    return {
      name: suite.name,
      file: suite.file,
      model: options.model ?? suite.model ?? options.defaultModel!,
      quality: qualityOf(checks),
      passed: cases.filter((c) => c.pass).length,
      total: cases.length,
      cost: sum(cases.map((c) => c.cost)),
      ms: median(cases.filter((c) => !c.error).map((c) => c.ms)),
      cases,
    };
  });

  const cached = results.filter((c) => c.cached).length;
  return {
    version: 1,
    ranAt: new Date().toISOString(),
    quality: qualityOf(allChecks),
    passed: results.filter((c) => c.pass).length,
    total: results.length,
    cost: sum(suiteResults.map((s) => s.cost)),
    ...(cached ? { cached } : {}),
    suites: suiteResults,
  };
}
