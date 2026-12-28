import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plain } from "./checks.js";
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

function answerOf(command: string, request: Request, env: Record<string, string>, maxTime: number): Promise<string> {
  return new Promise((resolve, reject) => {
    // through the shell, as in package.json scripts, so quotes, && and $VARS work
    const child = spawn(command, { shell: true, env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let errors = "";
    const fail = (why: string) => {
      // the last lines say what went wrong: a Python traceback ends with the error. Node writes where it happened after it
      const last = plain(errors).split("\n").filter((line) => line.trim() && !/^\s+at |^\s*[\^~]+\s*$|^Node\.js v/.test(line)).slice(-3).join(" ").replace(/\s+/g, " ").slice(-300);
      reject(new ProviderError(`${command} ${why}${last ? `: ${last}` : ""}`));
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      // a process the command started may still hold these open
      child.stdout.destroy();
      child.stderr.destroy();
      fail(`gave no answer in ${maxTime / 1000} seconds`);
    }, maxTime);
    child.stdout.on("data", (data: Buffer) => out.push(data));
    child.stderr.on("data", (data: Buffer) => (errors = (errors + data).slice(-4000)));
    // a command that doesn't read its input closes it early
    child.stdin.on("error", () => {});
    child.stdin.end(request.prompt);
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(`could not be started (${error.message})`);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out).toString("utf8").replace(/\r?\n$/, ""));
      else fail(signal ? `was stopped by ${signal}` : `ended with exit code ${code}`);
    });
  });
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
