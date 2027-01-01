import { readFile } from "node:fs/promises";
import { answerFile, cacheKey } from "./cache.js";
import { flatChecks } from "./checks.js";
import { type Prices } from "./config.js";
import { isExec } from "./exec.js";
import { azureUrl, type Completion, type Request } from "./providers.js";
import { formatCost } from "./report.js";
import { chatEnd, madeSince, MAX_ROUNDS, mockResults, nextRequest, requestOf, stopped, withPrice } from "./run.js";
import { checksFor, type Suite } from "./suite.js";

/** What a run would do with one model. */
export interface Plan {
  model: string;
  /** Answers it needs. */
  answers: number;
  /** Of those, the ones saved from an earlier run, which are free. */
  saved: number;
  /** About how many tokens the model would read in the calls left to make. */
  tokens: number;
  /** Images and PDFs in those calls. What they count for depends on their size and the model, so it isn't in `tokens`. */
  files?: number;
  /** What reading them costs, when the price is known. */
  cost?: number;
  /** The model may call tools that have a result under mock-tools, and every round of that is one more call than counted here. */
  mocked?: true;
  /** Checks a judge model grades: each is a call of its own, saved or not. */
  judged: number;
}

/** About how many tokens a text is: 4 letters each in English, fewer in most other scripts. No tokenizer is the same for all models. */
export function aboutTokens(text: string): number {
  const other = [...text].filter((c) => c > "\u024f").length;
  return Math.ceil((text.length - other) / 4 + other / 1.5);
}

const textOf = (r: Request) =>
  [r.system, ...(r.history ?? []).map((t) => t.content), r.prompt, r.tools && JSON.stringify(r.tools), r.outputSchema && JSON.stringify(r.outputSchema), ...[...(r.history ?? []), r].flatMap((m) => m.toolResults ?? []).map((t) => t.result)].filter(Boolean).join("\n");

/** The server a model is asked at, when the user chose one: it is part of what a saved answer is found by. */
const serverOf = (model: string, env: NodeJS.ProcessEnv) => (model.startsWith("openai:") ? env.OPENAI_BASE_URL : model.startsWith("azure:") ? azureUrl(env.AZURE_OPENAI_ENDPOINT) : model.startsWith("ollama:") ? env.OLLAMA_HOST : undefined)?.replace(/\/+$/, "") || undefined;

async function savedAnswer(key: string, dir?: string): Promise<Completion | undefined> {
  try {
    const data = JSON.parse(await readFile(answerFile(key, dir), "utf8")) as Completion;
    return typeof data?.text === "string" ? data : undefined;
  } catch {
    return undefined;
  }
}

/** What `regressly test` would do now, by model. The echo model and files without a model are left out: there is nothing to pay. */
export async function planRun(suites: Suite[], modelsOf: (s: Suite) => string[], options: { repeat?: number; prices?: Prices; env?: NodeJS.ProcessEnv; useSaved?: boolean; cacheDir?: string } = {}): Promise<Plan[]> {
  const plans = new Map<string, Plan>();
  const asked = new Set<string>();
  for (const s of suites) {
    for (const model of modelsOf(s)) {
      if (!/^[a-z]+:./.test(model)) continue;
      const plan = plans.get(model) ?? { model, answers: 0, saved: 0, tokens: 0, judged: 0 };
      plans.set(model, plan);
      for (const c of s.cases) {
        for (let round = 0; round < (options.repeat ?? 1); round++) {
          plan.judged += flatChecks(checksFor(s, c)).filter((check) => check.type === "judge").length;
          let request = requestOf(s, c);
          // the later messages of a chat hold the answers before them, so they are only known when those are saved
          let known = true;
          let answer: Completion | undefined;
          for (const step of [undefined, ...(c.then ?? [])]) {
            if (step) request = nextRequest(request, answer?.text ?? "", step, c.vars, s.file);
            // one call, and one more for each round of tool calls that the test answers
            for (let calls = 1; ; calls++) {
              plan.answers++;
              const key = cacheKey(model, request, round, serverOf(model, options.env ?? process.env));
              const saved: Completion | undefined = options.useSaved === false || !known ? undefined : await savedAnswer(key, options.cacheDir);
              // two cases that send the very same text share one call
              const free = !!saved || (options.useSaved !== false && known && asked.has(key));
              if (known) asked.add(key);
              if (free) plan.saved++;
              else {
                plan.tokens += aboutTokens(textOf(request));
                const files = [request, ...(request.history ?? [])].reduce((n, m) => n + (m.attachments?.length ?? 0), 0);
                if (files) plan.files = (plan.files ?? 0) + files;
              }
              answer = saved;
              known = !!saved;
              if (!saved && c.mocks?.length && !isExec(model)) plan.mocked = true;
              const results = saved && !stopped(saved) && calls <= MAX_ROUNDS && !isExec(model) ? mockResults(saved, c.mocks, madeSince(requestOf(s, c), request)) : undefined;
              if (!results) break;
              request = { ...request, toolResults: [...(request.toolResults ?? []), ...results] };
            }
            // the run would end the chat here as well
            if (answer && chatEnd(answer)) break;
          }
        }
      }
    }
  }
  return [...plans.values()].map((p) => {
    const cost = withPrice<Completion>(p.model, { text: "", ms: 0, inputTokens: p.tokens, outputTokens: 0 }, options.prices).cost;
    return cost === undefined ? p : { ...p, cost };
  });
}

/** "anthropic:x: 3 of 5 answers are saved and free. 2 calls to make, about 900 tokens to read ($0.0001) plus what the model writes." */
export function formatPlan({ model, answers, saved, tokens, files, cost, judged, mocked }: Plan): string {
  if (isExec(model)) return `${model}: runs ${answers === 1 ? "once" : `${answers} times`}. What the app pays for its own model calls is not known here.${judged ? ` ${judged} judge check${judged === 1 ? "" : "s"} can add ${judged === 1 ? "a call" : "a call each"}.` : ""}`;
  const judge = judged ? ` ${judged} judge check${judged === 1 ? "" : "s"} can add ${judged === 1 ? "a call" : "a call each"}.` : "";
  const calls = answers - saved;
  const rounds = mocked ? " Every time the model calls tools from mock-tools adds a call." : "";
  if (!calls) return `${model}: ${answers === 1 ? "the answer is" : `all ${answers} answers are`} saved, so a run is free.${judge}`;
  const some = saved ? `${saved} of ${answers} answers ${saved === 1 ? "is" : "are"} saved and free. ` : "";
  return `${model}: ${some}${calls} call${calls === 1 ? "" : "s"} to make, about ${rounded(tokens).toLocaleString("en-US")} tokens to read${cost ? ` (${formatCost(cost)})` : ""} plus ${files ? `${files} image${files === 1 ? "" : "s"} or PDF${files === 1 ? "" : "s"} and ` : ""}what the model writes.${rounds}${judge}`;
}

/** An estimate with two digits that count, so it doesn't look exact. */
function rounded(n: number): number {
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(n, 1))) - 1);
  return Math.round(n / unit) * unit;
}
