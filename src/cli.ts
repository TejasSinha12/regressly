#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs as nodeParseArgs, type ParseArgsConfig } from "node:util";
import { AGENT_NAMES, installAgent } from "./agents.js";
import { type Attachment, bytesOf } from "./attach.js";
import { Budget } from "./budget.js";
import { cacheContents, fileCache } from "./cache.js";
import { type Check, CheckError, describe, flatChecks, formatToolCall } from "./checks.js";
import { amountOf, CONFIG_FILES, ConfigError, loadConfig, passRateOf, percentOf } from "./config.js";
import { compare, type Comparison } from "./compare.js";
import { formatModels, formatModelsMarkdown, type ModelRun } from "./models.js";
import { providerFor, ProviderError } from "./providers.js";
import { bold, dim, formatAnswers, formatComparison, formatCost, formatMarkdown, formatRun, green, red } from "./report.js";
import { loadEnv } from "./env.js";
import { formatJUnit } from "./junit.js";
import { formatHtml, formatModelsHtml } from "./html.js";
import { isExec } from "./exec.js";
import { repoOf, resolveRef, suitesAtRef } from "./git.js";
import { requestOf, run, type RunOptions, type RunResult } from "./run.js";
import { formatPlan, planRun } from "./plan.js";
import { formatCoverage, markTested, untested } from "./coverage.js";
import { formatScan, promptRef, scan } from "./scan.js";
import { fromPromptfoo, ImportError } from "./promptfoo.js";
import { githubWorkflow, WRITTEN_BY } from "./workflow.js";
import { findPrompt, starterFile, starterName } from "./starter.js";
import { checksFor, filterSuites, findSuiteFiles, loadSuites, parseSuite, pickCases, render, SuiteError, type Case, type Suite } from "./suite.js";
import { closest } from "./typo.js";
import { filesIn, MOST_FILES, nextChange } from "./watch.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_DIR = "regressly";

const HELP = `regressly: regression tests for prompts and LLM apps

Usage
  regressly test [files or folders]     Run the test files (default: ./${DEFAULT_DIR})
      --model <provider:model>   use this model for every file, e.g. anthropic:claude-haiku-5-5;
                                 give it more than once to see the models side by side
      --compare <run.json|ref>   compare with an earlier run, or with the same tests at a git commit or
                                 branch (e.g. main); fail only if something got worse
      --max-cost-increase <pct>  with --compare, also fail if the same tests cost more than pct% above the
                                 baseline (e.g. 20)
      --max-slower <pct>         with --compare, also fail if the median answer time of the same cases rose
                                 more than pct% (e.g. 50; use --no-cache so answers are timed again)
      --budget <dollars>         stop calling models once this run has spent this much (e.g. 0.50); cases left over
                                 are reported as not run, and answers already paid for are saved
      --filter <text>            run only the cases (or test files) whose name contains the text; give it
                                 more than once to run what matches any of them
      --failed                   run only the cases that failed in the last run (from .regressly/last.json)
      --watch                    stay open and run again when a test file, a file the tests read, or one of
                                 their app-files is saved;
                                 unchanged cases cost nothing, and --budget counts for the whole session
      --list                     list the files and cases that would run, without calling any model
                                 (also checks every file loads and every case has its vars); with --verbose,
                                 show the full text each case sends, its placeholders filled in
      --out <file>               also save the results as JSON (always saved to .regressly/last.json)
      --no-cache                 call the model even for unchanged cases (answers are reused by default)
      --env <file>               read API keys from this file, e.g. .env (keys already set win)
      --concurrency <n>          model calls at once (default 4)
      --judge-model <p:model>    model that grades "judge" checks (default: each file's judge-model, then its model)
      --repeat <n>               run every case n times; it passes only if every run passes
      --pass-rate <pct>          with --repeat, a case passes when this percent of its runs do (e.g. 80)
      --markdown <file>          also write a Markdown summary, for a PR comment or $GITHUB_STEP_SUMMARY
      --junit <file>             also write a JUnit XML report, for GitLab, Jenkins, CircleCI and other CI tools
      --html <file>              also write a one-file HTML report with every case, its checks and full answer
      --json                     print JSON instead of the summary
      --verbose                  show passing cases and each answer; with --compare, also how the answers of
                                 cases that still pass have changed
  regressly compare <before.json> <after.json>
                                        Show what changed between two saved runs
      --max-cost-increase, --max-slower, --markdown, --junit, --html, --json, --verbose   as for test
  regressly show [run.json]             Read the answers of a saved run in full, without calling a model
                                        (default: the last run)
      --failed, --filter <text>  only the cases that failed, or whose name (or test file) contains the text
      --markdown, --junit, --html, --json   write the run's reports, as test does
  regressly scan [folders]              List the prompts and tool lists in the app's Python and JS/TS code, and
                                        prompts in files of their own or in YAML and JSON files
                                        (default: .), each with the line that points a test at it
      --untested                 only the prompts no test file points at
      --json                     print JSON, for scripts and agents
  regressly import <promptfooconfig.yaml>
                                        Write test files from a promptfoo config, one per prompt, and say what
                                        could not be brought over
  regressly init                        Create ${DEFAULT_DIR}/example.yaml and a commented .regressly.yaml
                                        to start from (files that exist are left alone)
      --prompt <name>            instead write a test file for a prompt of the app that scan found, with every
                                 var it needs, e.g. answer_prompt or prompts/reply.md (more than once for several)
      --ci                       instead write a GitHub workflow that runs the tests on pull requests that change
                                 them or a file they read a prompt from
      --agent <name>             also teach your coding agent to write the tests: claude, codex or cursor
                                 (several with commas). Run it again to update its instructions
  regressly cache                       Show how many answers are saved and the space they take
  regressly cache clear                 Delete the saved answers; the next run calls the model for every case
      --unused <days>            only those no run has used for this many days (e.g. 30)

Models
  anthropic:<model>   Claude (ANTHROPIC_API_KEY)       openai:<model>   OpenAI (OPENAI_API_KEY)
  gemini:<model>      Gemini (GEMINI_API_KEY)          groq:<model>     Groq (GROQ_API_KEY)
  mistral:<model>     Mistral (MISTRAL_API_KEY)        deepseek:<model> DeepSeek (DEEPSEEK_API_KEY)
  xai:<model>         xAI (XAI_API_KEY)                together:<model> Together AI (TOGETHER_API_KEY)
  openrouter:<model>  OpenRouter (OPENROUTER_API_KEY)  cerebras:<model> Cerebras (CEREBRAS_API_KEY)
  fireworks:<model>   Fireworks AI (FIREWORKS_API_KEY) nvidia:<model>   NVIDIA (NVIDIA_API_KEY)
  perplexity:<model>  Perplexity (PERPLEXITY_API_KEY)  huggingface:<m>  Hugging Face (HF_TOKEN)
  azure:<deployment>  OpenAI models on Azure (AZURE_OPENAI_API_KEY and AZURE_OPENAI_ENDPOINT)
  bedrock:<model id>  Claude and others on Amazon Bedrock (AWS_REGION and AWS credentials)
  vertex:<model>      Claude on Google Vertex AI (Google credentials)
  ollama:<model>      local Ollama (OLLAMA_HOST)       echo             returns the prompt, free
  exec:<command>      your app: gets the prompt as standard input, and what it prints is the answer

Settings
  .regressly.yaml in the project folder sets defaults: model, judge-model, concurrency, tests (folders),
  max-cost-increase, max-slower, pass-rate, budget, env, and prices (dollars per million tokens) for models regressly has no price for.
  Flags win over the file.

Exit codes: 0 all good, 1 a test failed or quality dropped, 2 the run could not start

Examples
  regressly init && regressly test
  regressly init --prompt answer_prompt       start tests for a prompt that is in the app's code
  regressly test --out .regressly/baseline.json
  regressly test --compare .regressly/baseline.json
  regressly test --compare main               did this branch make any answer worse?
  regressly test --model anthropic:claude-haiku-5-5 --compare .regressly/baseline.json
  regressly test --model anthropic:claude-haiku-5-5 --model anthropic:claude-sonnet-5-5
                                              which model is good enough, and what does it cost?
  regressly test --repeat 5 --no-cache        find answers that pass only sometimes
  regressly test --failed --compare main     after a fix, rerun only what failed
  regressly test --filter refund --compare main   rerun only the refund cases while fixing them
`;

/** The first line of a YAML file that gives an editor its settings to complete and check, as the YAML plugins read it. */
const editorLine = (schema: string) => `# yaml-language-server: $schema=https://raw.githubusercontent.com/TejasSinha12/regressly/main/schemas/${schema}.json\n`;

const EXAMPLE = `${editorLine("test-file")}# A regressly test file. Each case fills the {{placeholders}} in the prompt, calls the model,
# and checks the answer. Change "model" to a real one, e.g. anthropic:claude-opus-5-5,
# openai:<model> or ollama:<model>. "echo" just returns the prompt, so this file runs for free.
model: echo

system: You are the support assistant for Acme. Answer in under 60 words.
prompt: "Customer question: {{question}}"

# checks every case must pass
expect:
  - max-words: 60
  - not-contains: As an AI

cases:
  - name: refund policy
    vars:
      question: Can I get a refund within 30 days?
    expect:
      - icontains: 30 days

  - name: opening hours
    vars:
      question: When are you open?
    expect:
      - regex: /open|hours/i
`;

const CONFIG = `${editorLine("settings")}# regressly project settings. Every line is optional; flags on the command line win.
# Uncomment what you need.

# model for test files that don't name one
# model: anthropic:claude-haiku-5-5

# model that grades "judge" checks in files that don't name a judge-model
# judge-model: anthropic:claude-sonnet-5-5

# model calls at once
# concurrency: 4

# where the test files are (default: regressly)
# tests: [regressly]

# with --compare, also fail if the same tests cost more than this many percent above the baseline
# max-cost-increase: 20

# with --compare, also fail if answers got this many percent slower (median time of the same cases)
# max-slower: 50

# with --repeat, a case passes when this percent of its runs do (default 100)
# pass-rate: 80

# stop calling models once a run has spent this many US dollars
# budget: 0.50

# read API keys from this file when it exists; keys already set win
# env: .env

# US dollars per million tokens, for models regressly has no price for (Claude prices are built in)
# prices:
#   openai:my-model: { input: 1, output: 4 }
`;

class UsageError extends Error {}

/** Node's parseArgs, with an unknown or incomplete option explained in a line, and the option that was probably meant. */
function parseArgs<T extends ParseArgsConfig>(config: T): ReturnType<typeof nodeParseArgs<T>> {
  try {
    return nodeParseArgs(config);
  } catch (error) {
    const { code, message } = error as { code?: string; message: string };
    if (!code?.startsWith("ERR_PARSE_ARGS")) throw error;
    const unknown = code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ? /'(-[^']*)'/.exec(message)?.[1] : undefined;
    if (!unknown) throw new UsageError(message.split(". ")[0] + ".");
    const meant = closest(unknown.replace(/^-+/, ""), Object.keys(config.options ?? {}));
    throw new UsageError(`Unknown option ${unknown}. ${meant ? `Did you mean --${meant}?` : "Run regressly help to see the options."}`);
  }
}

async function exists(path: string) {
  return access(path).then(
    () => true,
    () => false,
  );
}

/** Every run is saved here, whatever --out says. */
const LAST_RUN = join(".regressly", "last.json");

/** Keep the answer cache and the last run out of git; a saved baseline in the same folder is still committed. */
const GITIGNORE = "# written by regressly: commit your baseline, not the cache\ncache/\nlast.json\n";

async function save(result: RunResult, out?: string) {
  const text = JSON.stringify(result, null, 2) + "\n";
  try {
    await mkdir(".regressly", { recursive: true });
    const ignore = join(".regressly", ".gitignore");
    if (!(await exists(ignore))) await writeFile(ignore, GITIGNORE);
    await writeFile(LAST_RUN, text);
  } catch (error) {
    // the answers are already paid for: show them, whatever happened to this copy
    console.error(`Could not write .regressly/last.json: ${(error as Error).message}`);
  }
  if (out) await writeOutput(out, text);
}

/**
 * Write a file the user asked for. When that fails (a full disk, a folder that can't be made) the run goes on, so the
 * answers already paid for are still shown, and it ends with exit code 2: CI would miss the file.
 */
async function writeOutput(file: string, text: string) {
  try {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  } catch (error) {
    notWritten = true;
    console.error(`Could not write ${file}: ${(error as Error).message}`);
  }
}
let notWritten = false;

/** The cases that failed in a run, by test file name. */
function failedCases(run: RunResult): Map<string, Set<string>> {
  return new Map(run.suites.map((s) => [s.name, new Set(s.cases.filter((c) => !c.pass).map((c) => c.name))]));
}

async function load(file: string, missing = `Could not read ${file}. Save a run with: regressly test --out ${file}`): Promise<RunResult> {
  let data: RunResult;
  try {
    data = JSON.parse(await readFile(file, "utf8"));
  } catch {
    throw new UsageError(missing);
  }
  if (data?.version !== 1 || !Array.isArray(data.suites)) throw new UsageError(`${file} is not a regressly run.`);
  return data;
}

/** An error the user can do something about: its message is enough. */
const isKnown = (error: unknown) => [UsageError, ConfigError, ImportError, SuiteError, CheckError, ProviderError].some((kind) => error instanceof kind);

/** What one `test --watch` keeps between its runs. */
interface Watching {
  /** The files the last run read. */
  used: Set<string>;
  /** The files and folders their `app-files` name. */
  app: string[];
  /** --budget is for the whole session: a new one at every save would be no limit. */
  budget?: Budget;
}

/** regressly test --watch: run again when a test file, or a file the tests read, is saved. */
async function watch(args: string[], paths: string[]) {
  if (process.env.CI) throw new UsageError("--watch runs until you stop it, so it can't be used in CI");
  const session: Watching = { used: new Set(), app: [] };
  for (;;) {
    const started = Date.now();
    session.used.clear();
    try {
      await test(args, session);
    } catch (error) {
      // a half-written test file is no reason to stop
      if (!isKnown(error)) throw error;
      console.error(red((error as Error).message));
    }
    process.exitCode = 0;
    const read = [...session.used, ...CONFIG_FILES].map((file) => relative(".", file));
    // looked up again each time, so a new file of the app is seen
    const appFiles = async () => ((await filesIn(session.app)) ?? []).map((file) => relative(".", file)).filter((file) => !read.includes(file));
    const app = new Set(await appFiles());
    if (session.app.length && !(await filesIn(session.app))) console.error(red(`app-files: ${session.app.join(", ")} has more than ${MOST_FILES} files, so they are not watched. Name the folder that holds the app's own code.`));
    const count = new Set(read).size - CONFIG_FILES.length + app.size;
    console.error(dim(`Watching ${count} file${count === 1 ? "" : "s"}. Save one to run again, Ctrl+C to stop.`));
    const list = async () => [...new Set([...read, ...(await findSuiteFiles(paths).catch(() => [])).map((file) => relative(".", file)), ...(await appFiles())])];
    const changed = await nextChange(list, started, undefined, (file) => app.has(file));
    console.error(dim(`\n${changed.slice(0, 3).join(", ")}${changed.length > 3 ? ` and ${changed.length - 3} more` : ""} changed.`));
  }
}

async function test(args: string[], session?: Watching) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      model: { type: "string", multiple: true },
      compare: { type: "string" },
      out: { type: "string" },
      concurrency: { type: "string" },
      json: { type: "boolean" },
      verbose: { type: "boolean" },
      "no-cache": { type: "boolean" },
      repeat: { type: "string" },
      "pass-rate": { type: "string" },
      "judge-model": { type: "string" },
      markdown: { type: "string" },
      junit: { type: "string" },
      html: { type: "string" },
      "max-cost-increase": { type: "string" },
      "max-slower": { type: "string" },
      filter: { type: "string", multiple: true },
      list: { type: "boolean" },
      failed: { type: "boolean" },
      env: { type: "string" },
      budget: { type: "string" },
      watch: { type: "boolean" },
    },
  });
  if (values.watch && !session) {
    const not = (["list", "json", "failed", "out"] as const).find((name) => values[name]);
    if (not) throw new UsageError(`--watch doesn't work with --${not}`);
    // settings with a mistake are reported by the first run, which then waits for the fix
    const config = await loadConfig().catch(() => undefined);
    return watch(args, positionals.length ? positionals : (config?.tests ?? [DEFAULT_DIR]));
  }
  const config = await loadConfig();
  const models = [...new Set(values.model ?? [])];
  // not called --env-file: node takes that option for itself, even after the script name
  // the settings file is shared with CI, which has its keys set and no .env; a file named on the command line must exist
  const envFile = values.env ?? config.envFile;
  if (envFile && !(await loadEnv(envFile)) && values.env) throw new UsageError(`--env: ${envFile} does not exist`);
  const filters = (values.filter ?? []).map((text) => text.trim());
  if (filters.some((text) => !text)) throw new UsageError("--filter takes part of a case or test file name");
  const filter = filters.length ? filters.join('" or "') : undefined;
  // read now: this run writes its own results over the last ones
  const failed = values.failed ? failedCases(await load(LAST_RUN, "There is no last run to take the failed cases from. Run: regressly test")) : undefined;
  const chosen = (suites: Suite[]) => {
    const picked = failed ? pickCases(suites, failed) : suites;
    return filter ? filterSuites(picked, filters) : picked;
  };
  if (values.list) {
    const paths = positionals.length ? positionals : (config.tests ?? [DEFAULT_DIR]);
    if (!positionals.length && !config.tests && !(await exists(DEFAULT_DIR))) throw new UsageError(`No ./${DEFAULT_DIR} folder. Create one with: regressly init`);
    const suites = await loadSuites(paths);
    const shown = chosen(suites);
    const model = (s: Suite) => (models.length ? models.join(", ") : undefined) ?? s.model ?? config.model ?? "(no model set)";
    if (values.json) {
      const list = shown.map((s) => ({
        file: s.file,
        name: s.name,
        model: model(s),
        ...(s.tools.length ? { tools: s.tools.map((t) => t.name) } : {}),
        cases: s.cases.map((c) => {
          const checks = checksFor(s, c);
          return { name: c.name, checks: checks.length, ...(values.verbose ? { expect: checks.map(describe), request: shownRequest(s, c) } : {}) };
        }),
      }));
      return console.log(JSON.stringify(list, null, 2));
    }
    console.log(formatList(shown, model, filter, values.verbose));
    const rounds = Number(values.repeat ?? 1);
    const of = (s: Suite) => (models.length ? models : [s.model ?? config.model ?? ""]);
    // with --no-cache nothing saved is used
    const plans = await planRun(shown, of, { repeat: Number.isInteger(rounds) && rounds > 0 ? rounds : 1, prices: config.prices, useSaved: !values["no-cache"] });
    if (plans.length) console.log(plans.map(formatPlan).join("\n"));
    return;
  }
  // a saved run is a baseline for later runs, so it should hold every case
  if ((filter || failed) && values.out) throw new UsageError(`--out saves a baseline, which should hold every case. Run without --${filter ? "filter" : "failed"} to save one.`);
  if (models.length > 1) {
    const single = (["compare", "out", "junit"] as const).find((name) => values[name]);
    if (single) throw new UsageError(`--${single} works with one model. To see several side by side, leave it out.`);
  }
  const maxCostIncrease = limitOf("--max-cost-increase", values["max-cost-increase"], config.maxCostIncrease);
  const maxSlower = limitOf("--max-slower", values["max-slower"], config.maxSlower);
  const concurrency = values.concurrency === undefined ? (config.concurrency ?? 4) : Number(values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64) throw new UsageError("--concurrency takes a number from 1 to 64");
  const limit = values.budget === undefined ? config.budget : amountOf(values.budget);
  if (values.budget !== undefined && limit === undefined) throw new UsageError("--budget takes US dollars above 0, e.g. 0.50");
  const budget = limit === undefined ? undefined : (session?.budget ?? new Budget(limit, config.prices));
  if (session) session.budget = budget;
  const repeat = values.repeat === undefined ? 1 : Number(values.repeat);
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 20) throw new UsageError("--repeat takes a number from 1 to 20");
  const passRate = values["pass-rate"] === undefined ? config.passRate : passRateOf(values["pass-rate"]);
  if (values["pass-rate"] !== undefined && passRate === undefined) throw new UsageError("--pass-rate takes a percent from 1 to 100, e.g. 80");
  if (values["pass-rate"] !== undefined && repeat === 1) throw new UsageError("--pass-rate is for cases that run several times: add --repeat, e.g. --repeat 5 --pass-rate 80");
  let paths = positionals.length ? positionals : (config.tests ?? []);
  if (!paths.length) {
    if (!(await exists(DEFAULT_DIR))) throw new UsageError(`No ./${DEFAULT_DIR} folder. Create one with: regressly init`);
    paths = [DEFAULT_DIR];
  }
  // --compare takes a saved run, or a git commit/branch whose test files are run as the baseline
  let baseline: RunResult | undefined;
  let baseSuites: Suite[] | undefined;
  let label = values.compare;
  if (values.compare && !(await exists(values.compare))) {
    const commit = await resolveRef(values.compare);
    if (!commit) throw new UsageError(`${values.compare} is not a saved run or a git commit. Save a run with: regressly test --out ${values.compare}`);
    baseSuites = await suitesAtRef(values.compare, paths);
    baseSuites = chosen(baseSuites);
    label = `${values.compare} (${commit})`;
  } else if (values.compare) baseline = await load(values.compare);
  let suites = await loadSuites(paths, session?.used);
  if (session) session.app = [...new Set(suites.flatMap((s) => s.appFiles ?? []))];
  if (failed) {
    suites = pickCases(suites, failed);
    const names = [...failed.values()].flatMap((cases) => [...cases]);
    if (!suites.length && names.length) {
      throw new UsageError(`These test files don't have the case${names.length === 1 ? "" : "s"} that failed in the last run (${names.slice(0, 5).join(", ")}${names.length > 5 ? ", ..." : ""}): renamed, deleted, or in other files. Run all cases with: regressly test`);
    }
    // the end of fixing them one by one, so not an error
    if (!suites.length) return console.log("No case failed in the last run. Run all of them with: regressly test");
  }
  if (filter) {
    const all = suites;
    suites = filterSuites(suites, filters);
    if (!suites.length) {
      const names = all.flatMap((s) => s.cases.map((c) => `${s.name}: ${c.name}`));
      throw new UsageError(`No case or test file name contains "${filter}". Cases: ${names.slice(0, 20).join(", ")}${names.length > 20 ? ", ..." : ""}`);
    }
  }
  // the old test files can be read from git, but the command runs the app as it is now: both sides would be the same
  const app = baseSuites && suites.find((s) => isExec(models[0] ?? s.model ?? config.model));
  if (app) {
    throw new UsageError(`${app.file} runs your app (exec:), and --compare ${values.compare} can't run the app as it was there. Save a run with that version checked out: regressly test --out .regressly/baseline.json. Then use --compare .regressly/baseline.json`);
  }
  const count = (list: Suite[]) => list.reduce((n, s) => n + s.cases.length, 0);
  const cases = count(suites);
  const calls = (cases * Math.max(1, models.length) + (baseSuites ? count(baseSuites) : 0)) * repeat;
  const quiet = values.json || !process.stderr.isTTY;
  if (!values.json) {
    const extra = baseSuites?.length ? `, and the same tests at ${label}` : models.length > 1 ? ` on ${models.length} models` : "";
    console.error(dim(`Running ${cases} case${cases === 1 ? "" : "s"} from ${suites.length} file${suites.length === 1 ? "" : "s"}${extra}...`));
    // the change that adds the first tests has nothing to compare with, and must not fail for it
    if (baseSuites && !baseSuites.length) console.error(dim(`${label} has none of these tests yet, so every case counts as new.`));
  }
  let done = 0;
  const options: RunOptions = {
    model: models[0],
    defaultModel: config.model,
    defaultJudgeModel: config.judgeModel,
    prices: config.prices,
    budget,
    concurrency,
    repeat,
    passRate,
    judgeModel: values["judge-model"],
    cache: values["no-cache"] ? undefined : fileCache(undefined, (error) => console.error(`Could not save answers for the next run, so it will pay for them again: ${error.message}`)),
    onCase: () => {
      done++;
      if (!quiet) process.stderr.write(`\r${dim(`${done}/${calls}`)}`);
    },
  };
  if (models.length > 1) return testModels(models, suites, options, { json: values.json, markdown: values.markdown, html: values.html, clear: () => quiet || process.stderr.write("\r\x1b[K") });
  // unchanged cases come from the cache, so the baseline is usually free after the first time
  if (baseSuites) baseline = await run(baseSuites, options);
  const result: RunResult = { ...(await run(suites, options)), ...(filter ? { filter } : {}), ...(failed ? { failedOnly: true as const } : {}) };
  if (!quiet) process.stderr.write("\r\x1b[K");
  await save(result, values.out);
  if (budget && !values.json) console.error(dim(`Spent ${formatCost(budget.spent)} of the $${budget.limit} budget.`));

  const comparison = baseline ? compare(baseline, result, { maxCostIncrease, maxSlower }) : undefined;
  // before the error below: without them a pull request keeps the comment of an earlier, good run
  await writeReports(values, result, comparison, label);
  if (result.total > 0 && result.suites.every((s) => s.cases.every((c) => c.error))) {
    const first = result.suites[0].cases[0].error;
    throw new ProviderError(`Every model call failed. First error: ${first}`);
  }
  if (values.json) console.log(JSON.stringify(comparison ? { run: result, comparison } : result, null, 2));
  else {
    console.log(formatRun(result, { verbose: values.verbose }));
    if (comparison) console.log(bold("Compared with " + label) + formatComparison(comparison, { verbose: values.verbose }));
    else if (result.passed === result.total) console.log(green("All cases passed.\n"));
    else console.log(red(`${result.total - result.passed} case${result.total - result.passed === 1 ? "" : "s"} failed.\n`));
  }
  // with a baseline, only getting worse fails the build; known failures don't block unrelated changes
  if (comparison ? comparison.regressed : result.passed < result.total) process.exitCode = 1;
}

/** `test --model a --model b`: the same cases on each model, side by side. .regressly/last.json stays as it was. */
async function testModels(models: string[], suites: Suite[], options: RunOptions, output: { json?: boolean; markdown?: string; html?: string; clear: () => unknown }) {
  // a missing key or price for the last model must not show up after the first ones are paid for
  for (const model of models) {
    options.budget?.needsPrice(model);
    providerFor(model);
  }
  // a file that names no model at all would have each model grade its own answers
  const own = suites.find((s) => !(options.judgeModel ?? s.judgeModel ?? options.defaultJudgeModel ?? s.model ?? options.defaultModel) && flatChecks(s.cases.flatMap((c) => checksFor(s, c))).some((c) => c.type === "judge"));
  if (own) throw new UsageError(`${own.file} has judge checks but names no judge, so each model would grade its own answers. Pass --judge-model, or set judge-model in the file.`);
  const runs: ModelRun[] = [];
  for (const model of models) runs.push({ model, run: await run(suites, { ...options, model }) });
  output.clear();
  if (options.budget && !output.json) console.error(dim(`Spent ${formatCost(options.budget.spent)} of the $${options.budget.limit} budget.`));
  if (output.markdown) await writeOutput(output.markdown, formatModelsMarkdown(runs));
  if (output.html) await writeOutput(output.html, formatModelsHtml(runs));
  const cases = runs.flatMap((r) => r.run.suites.flatMap((s) => s.cases));
  if (cases.length && cases.every((c) => c.error)) throw new ProviderError(`Every model call failed. First error: ${cases[0].error}`);
  console.log(output.json ? JSON.stringify({ models: runs }, null, 2) : formatModels(runs));
  if (cases.some((c) => !c.pass)) process.exitCode = 1;
}

/** What a case sends, for `--list --json`: an attached file by its size, not its bytes. */
function shownRequest(suite: Suite, c: Case) {
  const request = requestOf(suite, c);
  const sized = <T extends { attachments?: Attachment[] }>(message: T) => (message.attachments ? { ...message, attachments: message.attachments.map((a) => ({ name: a.name, type: a.type, bytes: bytesOf(a) })) } : message);
  const then = c.then?.map((step) => sized({ user: render(step.user, c.vars, suite.file), attachments: step.attachments }));
  return { ...sized(request), ...(request.history ? { history: request.history.map(sized) } : {}), ...(c.mocks ? { mockTools: c.mocks } : {}), ...(then ? { then } : {}) };
}

/** One case as `--list --verbose` shows it: every message as the model would get it, uncut, then the checks. */
function sentLines(suite: Suite, c: Case): string[] {
  const request = requestOf(suite, c);
  const lines: string[] = [];
  const add = (who: string, text: string) => lines.push(`    ${dim(who)}`, ...text.trimEnd().split("\n").map((line) => (line ? `      ${line}` : "")));
  if (request.system) add("system", request.system);
  const addFiles = (files: Attachment[] = []) => files.forEach((a) => add("user attached", `${a.name} (${a.type}, ${formatBytes(bytesOf(a))})`));
  for (const turn of request.history ?? []) {
    addFiles(turn.attachments);
    add(turn.role, turn.content);
    for (const t of turn.toolResults ?? []) add(`assistant called ${formatToolCall(t, Infinity)}, which ${t.failed ? "failed with" : "returned"}`, t.result);
  }
  addFiles(request.attachments);
  add("user", request.prompt);
  for (const t of request.toolResults ?? []) add(`assistant called ${formatToolCall(t, Infinity)}, which ${t.failed ? "failed with" : "returned"}`, t.result);
  for (const m of c.mocks ?? []) {
    const call = `if the model calls ${m.tool}${m.args ? ` with ${JSON.stringify(m.args)}` : ""}`;
    m.gives.forEach((g, i) => add(`${call}${m.gives.length > 1 ? `, time ${i + 1}${i === m.gives.length - 1 ? " and later" : ""}` : ""}, it ${g.failed ? "fails with" : "gets"}`, g.result));
  }
  if (request.outputSchema) add("answer must fit the schema", request.outputSchema.name);
  const addChecks = (own: Check[]) => add("checks", [...suite.expect, ...own].map(describe).join("\n"));
  addChecks(c.expect);
  for (const step of c.then ?? []) {
    addFiles(step.attachments);
    add("user, after the answer", render(step.user, c.vars, suite.file));
    addChecks(step.expect);
  }
  return [...lines, ""];
}

/** What `test --list` prints: each file with its model and tools, then its cases and how many checks each has. */
function formatList(suites: Suite[], model: (s: Suite) => string, filter?: string, verbose?: boolean): string {
  const lines: string[] = [];
  for (const s of suites) {
    lines.push(`${bold(s.file)}  ${s.name}  ${dim(model(s))}`);
    // so a tools file that loaded the wrong list shows up before any model call
    if (s.tools.length) lines.push(dim(`  tools: ${s.tools.map((t) => t.name).join(", ")}`));
    const width = Math.max(...s.cases.map((c) => c.name.length), 4) + 2;
    for (const c of s.cases) {
      const n = checksFor(s, c).length;
      lines.push(`  ${c.name.padEnd(width)}${dim(`${n} check${n === 1 ? "" : "s"}`)}`);
      if (verbose) lines.push(...sentLines(s, c));
    }
  }
  if (lines.at(-1) === "") lines.pop();
  const cases = suites.reduce((n, s) => n + s.cases.length, 0);
  const matched = filter ? ` matching "${filter}"` : "";
  lines.push("", `${cases} case${cases === 1 ? "" : "s"}${matched} in ${suites.length} file${suites.length === 1 ? "" : "s"}. Nothing was run.`);
  return lines.join("\n");
}

/** A percent limit flag (--max-cost-increase, --max-slower) wins over its setting in .regressly.yaml. */
function limitOf(name: string, flag: string | undefined, setting: number | undefined): number | undefined {
  if (flag === undefined) return setting;
  const p = percentOf(flag);
  if (p === undefined) throw new UsageError(`${name} takes a percent of 0 or more, e.g. 20`);
  return p;
}

async function compareCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      verbose: { type: "boolean" },
      "max-cost-increase": { type: "string" },
      "max-slower": { type: "string" },
      markdown: { type: "string" },
      junit: { type: "string" },
      html: { type: "string" },
    },
  });
  if (positionals.length !== 2) throw new UsageError("Give two saved runs: regressly compare before.json after.json");
  const config = await loadConfig();
  const maxCostIncrease = limitOf("--max-cost-increase", values["max-cost-increase"], config.maxCostIncrease);
  const maxSlower = limitOf("--max-slower", values["max-slower"], config.maxSlower);
  const after = await load(positionals[1]);
  const result = compare(await load(positionals[0]), after, { maxCostIncrease, maxSlower });
  await writeReports(values, after, result, positionals[0]);
  if (values.json) console.log(JSON.stringify(result, null, 2));
  else console.log(formatComparison(result, { verbose: values.verbose }));
  if (result.regressed) process.exitCode = 1;
}

/** regressly show: a saved run again, with every answer in full. It only reads, so its exit code says nothing about the tests. */
async function showCommand(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      failed: { type: "boolean" },
      filter: { type: "string", multiple: true },
      json: { type: "boolean" },
      markdown: { type: "string" },
      junit: { type: "string" },
      html: { type: "string" },
    },
  });
  if (positionals.length > 1) throw new UsageError("Give one saved run: regressly show .regressly/baseline.json");
  const [file = LAST_RUN] = positionals;
  const result = await load(file, positionals.length ? `Could not read ${file}.` : "There is no last run to show. Run: regressly test");
  const filters = (values.filter ?? []).map((text) => text.trim().toLowerCase());
  if (filters.some((text) => !text)) throw new UsageError("--filter takes part of a case or test file name");
  const report = (["json", "markdown", "junit", "html"] as const).find((name) => values[name]);
  // their totals are those of the whole run
  if (report && (values.failed || filters.length)) throw new UsageError(`--${report} writes the whole run. Leave out --${values.failed ? "failed" : "filter"}.`);
  await writeReports(values, result);
  if (values.json) return console.log(JSON.stringify(result, null, 2));
  if (report) return;
  const named = (name: string) => !filters.length || filters.some((text) => name.toLowerCase().includes(text));
  const suites = result.suites.map((s) => ({ ...s, cases: s.cases.filter((c) => (!values.failed || !c.pass) && (named(s.name) || named(c.name))) }));
  const shown = suites.reduce((n, s) => n + s.cases.length, 0);
  if (!shown && filters.length) throw new UsageError(`No ${values.failed ? "failed " : ""}case or test file name in ${file} contains "${filters.join('" or "')}".`);
  if (!shown) return console.log(`No case failed in ${file}.`);
  console.log(formatAnswers({ ...result, suites }));
  console.log(dim(`${shown === result.total ? `${shown} case${shown === 1 ? "" : "s"}` : `${shown} of ${result.total} cases`} of the run saved ${result.ranAt.slice(0, 16).replace("T", " ")} UTC. Quality ${result.quality}/100, ${result.passed} passed.`));
}

/** --markdown, --junit and --html: the same run and comparison written as files for CI. */
async function writeReports(files: { markdown?: string; junit?: string; html?: string }, result: RunResult, comparison?: Comparison, label?: string) {
  const write = async (file: string | undefined, text: () => string) => {
    if (file) await writeOutput(file, text());
  };
  await write(files.markdown, () => formatMarkdown(result, comparison, label));
  await write(files.junit, () => formatJUnit(result, comparison));
  await write(files.html, () => formatHtml(result, comparison, label));
}

async function scanCommand(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { json: { type: "boolean" }, untested: { type: "boolean" } } });
  const config = await loadConfig();
  let found;
  try {
    found = await scan(positionals.length ? positionals : ["."]);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const folders: string[] = [];
  for (const folder of config.tests ?? [DEFAULT_DIR]) if (await exists(folder)) folders.push(folder);
  const marked = await markTested(found, folders);
  for (const file of marked.skipped) console.error(`${file} is not valid YAML, so the prompts it tests are not counted.`);
  const shown = values.untested ? untested(marked.found) : marked.found;
  if (values.json) return console.log(JSON.stringify(shown, null, 2));
  const coverage = formatCoverage(marked.found);
  if (values.untested && !shown.length) return console.log(coverage || formatScan([]));
  console.log(formatScan(shown, config.tests?.[0] ?? DEFAULT_DIR));
  // before the first test there is nothing to count
  if (coverage && folders.length) console.log(`\n${coverage}`);
}

/** regressly init --prompt answer_prompt: a test file for a prompt of the app, with its vars to fill in. */
async function startTests(wanted: string[]) {
  const config = await loadConfig();
  const folder = config.tests?.[0] ?? DEFAULT_DIR;
  const up = folder.split("/").filter((part) => part && part !== ".").map(() => "..").join("/") || ".";
  let found = await scan(["."]);
  // scan lists what reads like a prompt. A person who names a text knows that it is one: TRIAGE, "Sort this ticket: ..."
  const unknown = wanted.filter((name) => findPrompt(found, name).missing);
  if (unknown.length) found = await scan(["."], new Set(unknown.map((name) => name.split(":").at(-1)!)));
  // every name is checked before a file is written
  const files: { file: string; text: string }[] = [];
  for (const name of new Set(wanted)) {
    const { prompt, problem } = findPrompt(found, name);
    if (!prompt) throw new UsageError(problem!);
    const text = starterFile(prompt, found, { up, first: editorLine("test-file").trimEnd(), model: config.model });
    // another prompt of the same name may have the short file name already; a file for this very prompt is not made twice
    let file = join(folder, starterName(prompt));
    if (files.some((f) => f.file === file) || ((await exists(file)) && !(await readFile(file, "utf8")).includes(promptRef(prompt, up)))) file = join(folder, starterName(prompt, true));
    if (await exists(file)) throw new UsageError(`${file} already exists. Add cases to it, or delete it first.`);
    files.push({ file, text });
  }
  for (const { file, text } of files) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  console.log(`Created ${files.map((f) => f.file).join(", ")}. Fill in the vars and the TODO, then run: regressly test`);
}

/** regressly import: promptfoo's tests as regressly's, one file per prompt. Nothing that exists is overwritten. */
async function importCommand(args: string[]) {
  const { positionals } = parseArgs({ args, allowPositionals: true, options: {} });
  if (positionals.length !== 1) throw new UsageError("Give one promptfoo config: regressly import promptfooconfig.yaml");
  const [file] = positionals;
  if (!(await exists(file))) throw new UsageError(`${file} does not exist`);
  const made = fromPromptfoo(await readFile(file, "utf8"), file, DEFAULT_DIR, (path) => readFileSync(path, "utf8"));
  for (const { name } of made) if (await exists(join(DEFAULT_DIR, name))) throw new UsageError(`${join(DEFAULT_DIR, name)} already exists. Delete or rename it first.`);
  await mkdir(DEFAULT_DIR, { recursive: true });
  const broken: string[] = [];
  let cases = 0;
  for (const { name, text } of made) {
    const path = join(DEFAULT_DIR, name);
    await writeFile(path, text);
    try {
      cases += parseSuite(text, path).cases.length;
    } catch (error) {
      if (!(error instanceof SuiteError)) throw error;
      broken.push(error.message);
    }
  }
  console.log(`Wrote ${made.length} test file${made.length === 1 ? "" : "s"} to ${DEFAULT_DIR}: ${made.map((m) => m.name).join(", ")}. ${cases} case${cases === 1 ? "" : "s"} ready.`);
  const left = [...new Set(made.flatMap((m) => m.left))];
  if (left.length) console.log(`\nNot brought over (also at the top of each file):\n${left.slice(0, 12).map((l) => `  ${l}`).join("\n")}${left.length > 12 ? `\n  and ${left.length - 12} more` : ""}`);
  if (broken.length) console.log(`\nTo finish by hand:\n${broken.map((b) => `  ${b}`).join("\n")}`);
  console.log("\nRead them through, then see what a run would cost: regressly test --list");
}

/** regressly init --ci: the GitHub workflow that runs the tests when a pull request changes a file they read. */
async function writeWorkflow() {
  const config = await loadConfig();
  const folders = config.tests ?? [DEFAULT_DIR];
  for (const folder of folders) if (!(await exists(folder))) throw new UsageError(`No ${folder} here, and a workflow needs tests to run. Start with: regressly init`);
  // the project may be a folder of a bigger repo, whose workflows are all at its top
  const { top, prefix } = await repoOf();
  const { text, files, secrets, local, google, apps } = await githubWorkflow(folders, { model: config.model, judgeModel: config.judgeModel, file: config.file, prefix });
  // this workflow compares with the branch the pull request goes to, and an app can't be run as it was there
  if (apps.length) throw new UsageError(`init --ci can't write a workflow for tests that run your app (${apps[0]}). Save a baseline and give the action "compare: .regressly/baseline.json": https://github.com/TejasSinha12/regressly/blob/main/docs/models.md#your-whole-app`);
  const file = join(top, ".github/workflows/prompts.yml");
  if ((await exists(file)) && !(await readFile(file, "utf8")).includes(WRITTEN_BY)) throw new UsageError(`${file} already exists and was not written by regressly. Rename it first.`);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text);
  console.log(`Wrote ${file}. It runs when a pull request changes the tests${files.length ? ` or one of the ${files.length} file${files.length === 1 ? "" : "s"} they read: ${files.slice(0, 8).join(", ")}${files.length > 8 ? ", ..." : ""}` : ""}.`);
  if (secrets.length) console.log(`Add ${secrets.join(", ").replace(/, (?=[^,]*$)/, " and ")} to the repo's secrets on GitHub: Settings, Secrets and variables, Actions.`);
  if (google.length) console.log(`${google.join(" and ")} needs a login to Google Cloud: add a step with google-github-actions/auth before the regressly step, and "id-token: write" to permissions.`);
  if (local.length) console.log(`${local.join(" and ")} runs on your own machine, which GitHub can't reach: set a hosted model for the workflow with "args: --model <provider:model>".`);
}

async function init(args: string[]) {
  const { values } = parseArgs({ args, options: { agent: { type: "string", multiple: true }, prompt: { type: "string", multiple: true }, ci: { type: "boolean" } } });
  const agents = [...new Set((values.agent ?? []).flatMap((a) => a.split(",")).map((a) => a.trim().toLowerCase()))];
  const unknown = agents.find((a) => !AGENT_NAMES.includes(a));
  if (unknown !== undefined) throw new UsageError(`--agent takes ${AGENT_NAMES.join(", ")}, not "${unknown}". For another agent that reads AGENTS.md, use codex.`);
  if (values.prompt) await startTests(values.prompt);
  if (values.ci) await writeWorkflow();
  if (values.prompt || values.ci) {
    for (const agent of agents) console.log(await installAgent(agent, ROOT));
    return;
  }
  const files: [string, string][] = [
    [join(DEFAULT_DIR, "example.yaml"), EXAMPLE],
    [".regressly.yaml", CONFIG],
  ];
  const created: string[] = [];
  for (const [file, text] of files) {
    // .regressly.yml counts as an existing settings file too
    if ((await exists(file)) || (file === ".regressly.yaml" && (await exists(".regressly.yml")))) continue;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text);
    created.push(file);
  }
  if (!created.length && !agents.length) throw new UsageError(`${files.map(([f]) => f).join(" and ")} already exist.`);
  if (created.length) console.log(`Created ${created.join(" and ")}. Run the tests with: regressly test`);
  for (const agent of agents) console.log(await installAgent(agent, ROOT));
  if (agents.length) console.log('Now ask your agent: "Add regression tests for the prompts in this app."');
}

/** 1.4 MB, 12 KB: disk space, as Finder and most tools count it. */
function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  return bytes < 1_000_000 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}

async function cacheCommand(args: string[]) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { unused: { type: "string" } } });
  const clear = positionals[0] === "clear";
  if (positionals.length > (clear ? 1 : 0)) throw new UsageError("Use: regressly cache, or regressly cache clear [--unused 30]");
  if (values.unused !== undefined && !clear) throw new UsageError("--unused goes with clear: regressly cache clear --unused 30");
  const unusedDays = values.unused === undefined ? undefined : Number(values.unused);
  if (unusedDays !== undefined && !(Number.isInteger(unusedDays) && unusedDays >= 1)) throw new UsageError("--unused takes a number of days from 1, e.g. 30");
  const { answers, bytes } = await cacheContents({ remove: clear, unusedDays });
  const what = `${answers} saved answer${answers === 1 ? "" : "s"}${unusedDays ? ` not used for ${unusedDays} day${unusedDays === 1 ? "" : "s"}` : ""}`;
  if (clear) return console.log(answers || bytes ? `Deleted ${what} (${formatBytes(bytes)}).` : `Nothing to delete: ${unusedDays ? `no saved answer went unused for ${unusedDays} day${unusedDays === 1 ? "" : "s"}` : "no answers are saved"}.`);
  console.log(answers ? `${what} in .regressly/cache (${formatBytes(bytes)}). Delete them with: regressly cache clear` : "No answers are saved yet.");
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  // regressly test --help too; after "--" it would be a file name
  const flags = rest.includes("--") ? rest.slice(0, rest.indexOf("--")) : rest;
  if (!command || command === "help" || command === "--help" || command === "-h" || flags.includes("--help") || flags.includes("-h")) return console.log(HELP);
  if (command === "--version" || command === "-v") {
    const pkg = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8"));
    return console.log(pkg.version);
  }
  if (command === "test") return test(rest);
  if (command === "compare") return compareCommand(rest);
  if (command === "show") return showCommand(rest);
  if (command === "init") return init(rest);
  if (command === "scan") return scanCommand(rest);
  if (command === "import") return importCommand(rest);
  if (command === "cache") return cacheCommand(rest);
  const meant = closest(command, ["test", "compare", "show", "init", "scan", "import", "cache", "help"]);
  throw new UsageError(`Unknown command "${command}". ${meant ? `Did you mean regressly ${meant}? ` : ""}Run regressly help to see the commands.`);
}

main().then(() => {
  if (notWritten) process.exitCode = 2;
}, (error: unknown) => {
  console.error(isKnown(error) ? (error as Error).message : `regressly failed: ${(error as Error).message}`);
  process.exitCode = 2;
});
