import { execFile } from "node:child_process";
import { cp, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import type { Provider } from "../src/providers.js";
import { formatAnswers, formatRun } from "../src/report.js";
import { run } from "../src/run.js";
import { loadSuites } from "../src/suite.js";

describe("examples", () => {
  it("every example's test files load and run on the echo model", async () => {
    const examples = (await readdir("examples", { withFileTypes: true })).filter((e) => e.isDirectory());
    expect(examples.length).toBeGreaterThan(0);
    for (const example of examples) {
      const suites = await loadSuites([join("examples", example.name, "regressly")]);
      const result = await run(suites, { model: "echo" });
      expect(result.total, example.name).toBeGreaterThan(0);
      for (const s of result.suites) for (const c of s.cases) expect(c.error, `${example.name}: ${c.name}`).toBeUndefined();
    }
  });

  it("whole-app passes as it is, and catches the broken search its README describes (built)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-whole-app-"));
    await cp("examples/whole-app", dir, { recursive: true });
    const cli = (...args: string[]) => promisify(execFile)("node", [resolve("dist/cli.js"), "test", ...args], { cwd: dir }).then((r) => ({ code: 0, ...r }), (e) => e as { code: number; stdout: string });
    expect((await cli("--out", "baseline.json")).code).toBe(0);
    const app = join(dir, "app/answer.mjs");
    const code = await readFile(app, "utf8");
    const broken = code.replace(".filter((word) => !SMALL_WORDS.has(word))", "");
    expect(broken).not.toBe(code);
    await writeFile(app, broken);
    const after = await cli("--compare", "baseline.json");
    expect(after.code).toBe(1);
    const shown = (await readFile("examples/whole-app/README.md", "utf8")).split("```\n")[3];
    expect(shown).toContain("1 broke");
    expect(after.stdout).toContain(shown.trim());
  });

  it("chat-that-remembers passes as it is, and shows what its README says when the bot forgets (built)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-chat-"));
    await cp("examples/chat-that-remembers", dir, { recursive: true });
    const cli = (...args: string[]) => promisify(execFile)("node", [resolve("dist/cli.js"), ...args], { cwd: dir }).then((r) => ({ code: 0, ...r }), (e) => e as { code: number; stdout: string });
    expect((await cli("test")).code).toBe(0);
    const app = join(dir, "app/order-bot.mjs");
    const code = await readFile(app, "utf8");
    expect(code).toContain("KEEP = 20;");
    await writeFile(app, code.replace("KEEP = 20;", "KEEP = 1;"));
    // the README's blocks without a language are the output
    const [report, chat] = (await readFile("examples/chat-that-remembers/README.md", "utf8")).split("```").filter((part, i) => i % 2 && part.startsWith("\n")).map((part) => part.trim());
    const after = await cli("test");
    expect(after.code).toBe(1);
    expect(after.stdout).toContain(report);
    expect((await cli("show")).stdout).toContain(chat);
  });

  it("agent-with-mock-tools passes for a patient agent, and shows what its README says for a hasty one", async () => {
    const suites = await loadSuites(["examples/agent-with-mock-tools/regressly"]);
    let calls = 0;
    const agent = (patient: boolean) => (id: string): Provider => ({
      id,
      async complete({ prompt, toolResults = [] }) {
        calls++;
        const order_id = /Order (\d+)/.exec(prompt)![1];
        const use = (name: string, input: unknown) => ({ text: "", ms: 1, toolCalls: [{ name, input }] });
        const say = (text: string) => ({ text, ms: 1 });
        const last = toolResults.at(-1);
        if (!last) return use("get_order", { order_id });
        if (last.failed) return patient ? use("get_order", { order_id }) : say("Our order system is down. Please try again tomorrow.");
        if (last.name === "get_order") return last.result.includes("not found") ? say(`I couldn't find order ${order_id}.`) : use("start_refund", { order_id });
        if (last.name === "start_refund") return use("check_refund", JSON.parse(last.result));
        const pending = last.result.includes("pending");
        if (patient && pending && toolResults.filter((t) => t.name === "check_refund").length < 3) return use("check_refund", last.input);
        return say(patient && pending ? "Your refund is started, but not done yet." : "Sorry about the lamp! Your money is on its way.");
      },
    });
    expect(await run(suites, { providerFor: agent(true) })).toMatchObject({ passed: 4, total: 4 });
    const readme = await readFile("examples/agent-with-mock-tools/README.md", "utf8");
    expect(readme).toContain(`makes about ${calls} for the 4 cases`);
    const hasty = await run(suites, { model: "openai:refund-bot", providerFor: agent(false) });
    const [report, shown] = readme.split("```").filter((part, i) => i % 2 && part.startsWith("\n")).map((part) => part.trim());
    expect(formatRun(hasty)).toContain(report);
    expect(formatAnswers(hasty)).toContain(shown);
  });
});
