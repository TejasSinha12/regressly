import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plain, type CheckResult } from "./checks.js";
import { ProviderError, type Completion, type Provider, type Request, type ToolCall } from "./providers.js";

/** `exec:python app/answer.py`: the app itself answers, with its own search, tools and model calls. */
export const isExec = (model: string | undefined) => !!model?.startsWith("exec:");

/** As long as a model may take. An app that hangs must not hang the run. */
const MAX_TIME = 300_000;

/**
 * Runs a command and takes what it prints as the answer. The prompt is its standard input. An app that needs more finds
 * the whole request (system, history, attached files...) as JSON in the file $REGRESSLY_REQUEST, and one that can say
 * more, like the tools it called or what it cost, writes that as JSON to the file $REGRESSLY_RESULT.
 *
 * The answers are never saved: the command stays the same when the app behind it changes.
 */
export function execProvider(command: string, maxTime = MAX_TIME): Provider {
  return {
    id: `exec:${command}`,
    neverSaved: true,
    async complete(request) {
      const dir = await mkdtemp(join(tmpdir(), "regressly-exec-"));
      try {
        const files = { REGRESSLY_REQUEST: join(dir, "request.json"), REGRESSLY_RESULT: join(dir, "result.json") };
        await writeFile(files.REGRESSLY_REQUEST, JSON.stringify(request));
        const start = performance.now();
        const text = await answerOf(command, request, files, maxTime);
        const ms = Math.round(performance.now() - start);
        return { text, ms, ...(await extras(files.REGRESSLY_RESULT)) };
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

/** How a command ended, and what it printed. */
interface Ended {
  code: number | null;
  signal: NodeJS.Signals | null;
  out: string;
  errors: string;
}

/** Commands that still run. Each is a process group of its own, so Ctrl+C in the terminal doesn't reach them by itself. */
const running = new Set<ChildProcess>();
const GROUPS = process.platform !== "win32";

/** Stops a command and everything it started: the shell alone would leave the app behind it running. */
function stop(child: ChildProcess): void {
  try {
    if (GROUPS && child.pid) process.kill(-child.pid, "SIGKILL");
    else child.kill("SIGKILL");
  } catch {
    // it ended by itself
  }
}

const stopAll = () => running.forEach(stop);
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
function onSignal(signal: NodeJS.Signals): void {
  stopAll();
  stopListening();
  // as if nobody had listened: regressly ends, and the shell sees why
  process.kill(process.pid, signal);
}
function stopListening(): void {
  for (const signal of SIGNALS) process.off(signal, onSignal);
  process.off("exit", stopAll);
}
function started(child: ChildProcess): void {
  if (!running.size) {
    for (const signal of SIGNALS) process.on(signal, onSignal);
    process.on("exit", stopAll);
  }
  running.add(child);
}
function ended(child: ChildProcess): void {
  if (running.delete(child) && !running.size) stopListening();
}

/** Runs a command with `input` as its standard input. It rejects only when the command could not run to its end. */
function runCommand(command: string, input: string, env: Record<string, string>, maxTime: number): Promise<Ended> {
  return new Promise((resolve, reject) => {
    // through the shell, as in package.json scripts, so quotes, && and $VARS work
    const child = spawn(command, { shell: true, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"], detached: GROUPS });
    started(child);
    const out: Buffer[] = [];
    let errors = "";
    const timer = setTimeout(() => {
      stop(child);
      // a process the command started may still hold these open
      child.stdout.destroy();
      child.stderr.destroy();
      reject(new ProviderError(`${command} gave no answer in ${maxTime / 1000} seconds${lastLines(errors)}`));
    }, maxTime);
    child.stdout.on("data", (data: Buffer) => out.push(data));
    child.stderr.on("data", (data: Buffer) => (errors = (errors + data).slice(-4000)));
    // a command that doesn't read its input closes it early
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.on("error", (error) => {
      clearTimeout(timer);
      ended(child);
      reject(new ProviderError(`${command} could not be started (${error.message})`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      ended(child);
      resolve({ code, signal, out: Buffer.concat(out).toString("utf8").replace(/\r?\n$/, ""), errors });
    });
  });
}

/** ": " and the last lines, which say what went wrong: a Python traceback ends with the error. Node writes where it happened after it. */
function lastLines(text: string): string {
  const last = plain(text).split("\n").filter((line) => line.trim() && !/^\s+at |^\s*[\^~]+\s*$|^Node\.js v/.test(line)).slice(-3).join(" ").replace(/\s+/g, " ").trim().slice(-300);
  return last && `: ${last}`;
}

const howItEnded = ({ code, signal }: Ended) => (signal ? `was stopped by ${signal}` : `ended with exit code ${code}`);

async function answerOf(command: string, request: Request, env: Record<string, string>, maxTime: number): Promise<string> {
  const ended = await runCommand(command, request.prompt, env, maxTime);
  if (ended.code !== 0) throw new ProviderError(`${command} ${howItEnded(ended)}${lastLines(ended.errors)}`);
  return ended.out;
}

/** A check may take this long: it reads one answer. */
const MAX_CHECK_TIME = 60_000;

/**
 * The `run` check: a script of the project says if the answer is good, for rules no other check knows ("this SQL runs").
 * The answer is its standard input, and exit code 0 passes. What it prints otherwise is the reason. The case's vars, prompt and
 * tool calls are in the JSON file $REGRESSLY_CASE.
 */
export async function runScript(name: string, command: string, answer: string, about: object, maxTime = MAX_CHECK_TIME): Promise<CheckResult> {
  const dir = await mkdtemp(join(tmpdir(), "regressly-exec-"));
  try {
    const file = join(dir, "case.json");
    await writeFile(file, JSON.stringify(about));
    const ended = await runCommand(command, answer, { REGRESSLY_CASE: file }, maxTime);
    if (ended.code === 0) return { check: name, pass: true };
    // the shell's own codes for a program that isn't there or can't be run: that says nothing about the answer
    if (ended.code === 126 || ended.code === 127) throw new ProviderError(`${command} ${howItEnded(ended)}${lastLines(ended.errors)}`);
    return { check: name, pass: false, reason: lastLines(ended.out || ended.errors).slice(2) || `${command} ${howItEnded(ended)}` };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const SHAPE = `{ "toolCalls": [{ "name": "get_order", "input": { "id": "123" } }], "inputTokens": 900, "outputTokens": 80, "cost": 0.002 }, each of them optional`;

/** What the app wrote to $REGRESSLY_RESULT. A mistake there is an error: a tool check would fail for the wrong reason. */
async function extras(file: string): Promise<Partial<Completion>> {
  const text = await readFile(file, "utf8").catch(() => "");
  if (!text.trim()) return {};
  const wrong = (what: string) => new ProviderError(`the app wrote ${what} to $REGRESSLY_RESULT. It takes ${SHAPE}`);
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text);
  } catch {
    throw wrong("something that is not JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw wrong("no JSON object");
  const out: Partial<Completion> = {};
  for (const [key, value] of Object.entries(data)) {
    if (key === "toolCalls") {
      const calls = Array.isArray(value) ? value : [undefined];
      if (!calls.every((c) => c && typeof c === "object" && typeof c.name === "string" && c.name)) throw wrong(`"toolCalls" that is not a list of { name, input }`);
      if (calls.length) out.toolCalls = calls.map((c): ToolCall => ({ name: c.name, input: c.input ?? {} }));
    } else if (key === "inputTokens" || key === "outputTokens" || key === "cost") {
      if (typeof value !== "number" || !(value >= 0)) throw wrong(`"${key}" that is not a number`);
      out[key] = value;
    } else throw wrong(`"${key}", which regressly doesn't know,`);
  }
  return out;
}
