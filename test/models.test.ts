import { execFile } from "node:child_process";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatModelsHtml } from "../src/html.js";

// a stand-in for an OpenAI-compatible server: "good" knows the refund window, "bad" doesn't, "down" always fails
let server: Server;
let dir: string;
const asked: string[] = [];

beforeAll(async () => {
  server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    const { model, messages } = JSON.parse(body);
    const question = messages.at(-1).content as string;
    asked.push(model);
    if (model === "down") return void res.writeHead(400).end('{"error":{"message":"no such model"}}');
    const content = question.includes("refund") ? (model === "good" ? "Within 30 days." : "Sure!") : "We open at 9.";
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 0 } }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  dir = await mkdtemp(join(tmpdir(), "regressly-models-"));
  await writeFile(
    join(dir, "shop.yaml"),
    `model: echo
prompt: "{{q}}"
cases:
  - { name: refund, vars: { q: refund? }, expect: [{ contains: 30 days }] }
  - { name: hours, vars: { q: open? }, expect: [{ contains: "9" }] }
  - { name: address, vars: { q: where? }, expect: [{ contains: Main Street }] }
`,
  );
  await writeFile(join(dir, ".regressly.yaml"), "prices: { openai:good: { input: 10, output: 1 }, openai:bad: { input: 1, output: 1 } }\n");
});
afterAll(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

function cli(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const env = { PATH: process.env.PATH, NO_COLOR: "1", OPENAI_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
  return promisify(execFile)("node", [resolve("dist/cli.js"), "test", ...args], { cwd: dir, env }).then(
    (r) => ({ code: 0, ...r }),
    (e) => e,
  );
}
const both = ["--model", "openai:good", "--model", "openai:bad"];

describe("several models side by side", () => {
  it("shows a row per model and the cases that tell them apart", async () => {
    const out = await cli("shop.yaml", ...both, "--markdown", "out.md");
    expect(out.code).toBe(1);
    expect(out.stderr).toContain("Running 3 cases from 1 file on 2 models...");
    expect(out.stdout).toMatch(/openai:good +✗ 2\/3 +67 +\$0\.03/);
    expect(out.stdout).toMatch(/openai:bad +✗ 1\/3 +33 +\$0\.0030/);
    expect(out.stdout).toMatch(/Where they differ\n  shop: refund\n    ✓ openai:good\n    ✗ openai:bad +answer does not contain "30 days"/);
    expect(out.stdout).toMatch(/Failed by every model.*\n  shop: address\n    - answer does not contain "Main Street"\n/);
    expect(out.stdout).not.toContain("shop: hours");
    const md = await readFile(join(dir, "out.md"), "utf8");
    expect(md).toContain("| `openai:good` | 2/3 | 67 | $0.03 |");
    expect(md).toContain('  - ❌ `openai:bad` `answer does not contain "30 days"`');
    // one run per model: neither is "the last run" that --failed goes back to
    await expect(access(join(dir, ".regressly/last.json"))).rejects.toThrow();
  });

  it("--html puts the models' full answers to each case next to each other", async () => {
    const out = await cli("shop.yaml", ...both, "--html", "models.html");
    expect(out.code).toBe(1);
    const html = await readFile(join(dir, "models.html"), "utf8");
    expect(html).toContain("<title>regressly: 2 models on the same 3 cases</title>");
    expect(html).toMatch(/<code>openai:good<\/code><\/td><td class="fail">2\/3<\/td><td>67<\/td>/);
    const order = ["Where they differ", "shop: refund", "Within 30 days.", "Sure!", "Failed by every model", "shop: address", "Passed by every model", "shop: hours"].map((text) => html.indexOf(text));
    expect(order.every((n) => n > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain("<details open><summary><b>shop: refund</b>");
    expect(html).toContain("<details><summary><b>shop: hours</b>");
  });

  it("a page about models runs nothing from an answer or a model's name", () => {
    const bad = { name: "<b>x</b>", pass: false, checks: [{ check: "c", pass: false, reason: "<i>" }], output: "<script>alert(1)</script>", ms: 1 };
    const run = { version: 1 as const, ranAt: "2026-12-27T09:00:00.000Z", quality: 0, passed: 0, total: 1, suites: [{ name: "s", file: "s.yaml", model: "m", quality: 0, passed: 0, total: 1, ms: 1, cases: [bad] }] };
    const html = formatModelsHtml([{ model: "openai:<img>", run }, { model: "echo", run }]);
    expect(html).not.toMatch(/<script|<img|<i>|<b>x/);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("prints every run as JSON, and passes when every model does", async () => {
    const out = await cli("shop.yaml", ...both, "--filter", "hours", "--json");
    expect(out.code).toBe(0);
    expect(JSON.parse(out.stdout).models.map((m: { model: string; run: { passed: number } }) => [m.model, m.run.passed])).toEqual([["openai:good", 1], ["openai:bad", 1]]);
    expect((await cli("shop.yaml", ...both, "--filter", "hours")).stdout).toContain("Every model passed every case.");
  });

  it("a model that can't be reached doesn't hide the others", async () => {
    const out = await cli("shop.yaml", "--model", "openai:good", "--model", "openai:down", "--filter", "hours");
    expect(out.code).toBe(1);
    expect(out.stdout).toMatch(/openai:down +✗ 0\/1 +- +- +-/);
    expect(out.stdout).toMatch(/✗ openai:down +not run: .*no such model/);
    expect(out.stdout).not.toContain("Failed by every model");
    expect((await cli("shop.yaml", "--model", "openai:down", "--model", "openai:down2", "--filter", "nothing")).code).toBe(2);
  });

  it("finds a missing key or price before paying for any model", async () => {
    asked.length = 0;
    expect(await cli("shop.yaml", "--no-cache", "--model", "openai:good", "--model", "groq:x")).toMatchObject({ code: 2, stderr: expect.stringContaining("Set GROQ_API_KEY") });
    expect(await cli("shop.yaml", "--no-cache", "--budget", "1", "--model", "openai:good", "--model", "openai:new")).toMatchObject({ code: 2, stderr: expect.stringContaining("the price of openai:new") });
    expect(asked).toEqual([]);
  });

  it("refuses what needs a single model, and models that would grade themselves", async () => {
    expect((await cli("shop.yaml", ...both, "--compare", "main")).stderr).toContain("--compare works with one model");
    await writeFile(join(dir, "judged.yaml"), 'prompt: "hi"\ncases: [{ expect: [{ judge: is polite }] }]');
    expect((await cli("judged.yaml", ...both)).stderr).toContain("each model would grade its own answers");
  });

  it("the same model twice is one model", async () => {
    expect((await cli("shop.yaml", "--model", "openai:good", "--model", "openai:good", "--filter", "hours")).stdout).toContain("All cases passed.");
  });
});
