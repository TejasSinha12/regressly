import type { Prices } from "./config.js";
import { isExec } from "./exec.js";
import { priceOf, ProviderError, type Completion } from "./providers.js";

/**
 * `--budget 0.50`: the most a run may pay for model calls, both sides of a `--compare main` and the judge's calls
 * included. Saved answers cost nothing. Calls already on their way when the limit is reached still finish, so a run
 * can end a few answers over it (at most --concurrency of them).
 */
export class Budget {
  spent = 0;
  private unknown?: string;

  constructor(
    readonly limit: number,
    private prices?: Prices,
  ) {}

  /** Refuse a model whose price isn't known before anything is paid: a limit that can't be counted is no limit. */
  needsPrice(model: string): void {
    // an app says itself what an answer cost; when the first one doesn't, no other is asked for
    if (isExec(model)) return;
    if (model === "echo" || model.startsWith("ollama:") || this.prices?.[model]) return;
    if (model.startsWith("anthropic:") && priceOf(model.slice("anthropic:".length), 0, 0) !== undefined) return;
    throw new ProviderError(`a budget needs the price of ${model}. Add it under "prices:" in .regressly.yaml, e.g. "${model}: { input: 1, output: 4 }" (dollars per million tokens)`);
  }

  /** Called before each paid call. */
  check(): void {
    if (this.unknown && isExec(this.unknown)) throw new ProviderError('not run, to stay in the budget: the app didn\'t say what its answer cost. Have it write { "cost": 0.002 } to the file $REGRESSLY_RESULT');
    if (this.unknown) throw new ProviderError(`not called, to stay in the budget: ${this.unknown} didn't say how many tokens it used, so its cost is unknown`);
    if (this.spent >= this.limit) throw new ProviderError(`not called: the budget of $${this.limit} is used up. The answers so far are saved, so run again with a higher budget (--budget, or budget: in .regressly.yaml) to go on from here`);
  }

  add(model: string, answer: Completion): void {
    if (model === "echo") return;
    if (answer.cost === undefined) this.unknown = model;
    else this.spent += answer.cost;
  }
}
