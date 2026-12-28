import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { aboutTokens, formatPlan } from "../src/plan.js";

describe("aboutTokens", () => {
  it("counts 4 English letters as a token, and other scripts as more", () => {
    expect(aboutTokens("a".repeat(400))).toBe(100);
    expect(aboutTokens("é".repeat(400))).toBe(100);
    expect(aboutTokens("नमस्ते".repeat(10))).toBeGreaterThan(30);
    expect(aboutTokens("")).toBe(0);
  });
});

describe("formatPlan", () => {
  it("says what is free and what is left", () => {
    const plan = { model: "anthropic:x", answers: 5, saved: 3, tokens: 912, cost: 0.0000912, judged: 0 };
    expect(formatPlan(plan)).toBe("anthropic:x: 3 of 5 answers are saved and free. 2 calls to make, about 910 tokens to read ($0.000091) plus what the model writes.");
    expect(formatPlan({ ...plan, saved: 0, cost: undefined, judged: 1 })).toBe("anthropic:x: 5 calls to make, about 910 tokens to read plus what the model writes. 1 judge check can add a call.");
    expect(formatPlan({ ...plan, saved: 5 })).toBe("anthropic:x: all 5 answers are saved, so a run is free.");
  });
});

describe("test --list before and after a run (built)", () => {
  let dir: string;
  let server: Server;
  let calls = 0;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "regressly-plan-"));
    server = createServer((_, res) => {
      calls++;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }));
    }).listen(0, "127.0.0.1");
    await new Promise((done) => server.once("listening", done));
    await writeFile(join(dir, "t.yaml"), "model: openai:x\nprompt: Say {{w}}\nexpect: [{ contains: ok }]\ncases:\n  - { name: a, vars: { w: hi } }\n  - { name: b, vars: { w: yo } }\n  - { name: c, vars: { w: hi } }\n");
  });
  afterAll(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const cli = async (...args: string[]) =>
    (await promisify(execFile)("node", [resolve("dist/cli.js"), "test", "t.yaml", ...args], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, NO_COLOR: "1", OPENAI_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/` } })).stdout;

  it("foretells the calls the run then makes", async () => {
    expect(await cli("--list")).toContain("openai:x: 1 of 3 answers is saved and free. 2 calls to make");
    expect(calls).toBe(0);
    await cli("--filter", "a");
    expect(calls).toBe(1);
    expect(await cli("--list")).toContain("2 of 3 answers are saved and free. 1 call to make");
    await cli();
    expect(calls).toBe(2);
    expect(await cli("--list")).toContain("openai:x: all 3 answers are saved, so a run is free.");
    expect(await cli("--list", "--no-cache")).toContain("openai:x: 3 calls to make");
    expect(await cli("--list", "--repeat", "2")).toContain("4 of 6 answers are saved and free. 2 calls");
  });
});
