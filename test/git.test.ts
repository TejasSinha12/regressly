import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { resolveRef, suitesAtRef } from "../src/git.js";

const exec = promisify(execFile);
const suite = (word: string) => `model: echo\nprompt: "${word} {{q}}"\ncases:\n  - vars: { q: x }\n    expect: [{ contains: x }]\n`;

describe("reading test files at a git commit", () => {
  it("reads the committed version, relative to the folder regressly runs in", async () => {
    const repo = await mkdtemp(join(tmpdir(), "regressly-ref-"));
    const git = (...args: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
    await git("init", "-q", "-b", "main");
    await mkdir(join(repo, "app/regressly/.hidden"), { recursive: true });
    await writeFile(join(repo, "app/regressly/bot.yaml"), suite("old") + "max_tokens: 5\n"); // a typo already committed doesn't stop the comparison
    await writeFile(join(repo, "app/regressly/notes.md"), "not a test");
    await writeFile(join(repo, "app/regressly/.hidden/skip.yaml"), suite("hidden"));
    await git("add", "-A");
    await git("commit", "-qm", "first");
    await writeFile(join(repo, "app/regressly/bot.yaml"), suite("new"));

    const app = join(repo, "app");
    expect(await resolveRef("main", app)).toMatch(/^[0-9a-f]{7,}$/);
    expect(await resolveRef("nope", app)).toBeUndefined();
    expect(await resolveRef("--output=x", app)).toBeUndefined();

    const suites = await suitesAtRef("main", ["regressly"], app);
    expect(suites.map((s) => s.file)).toEqual(["regressly/bot.yaml"]);
    expect(suites[0].prompt).toBe("old {{q}}");
    expect(await suitesAtRef("main", ["missing"], app)).toEqual([]);
  });

  it("finds test files whose names are not plain ASCII", async () => {
    const repo = await mkdtemp(join(tmpdir(), "regressly-ref-names-"));
    const git = (...args: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
    await git("init", "-q", "-b", "main");
    await mkdir(join(repo, "regressly"));
    await writeFile(join(repo, "regressly/caf\u00e9 menu.yaml"), suite("old"));
    await git("add", "-A");
    await git("commit", "-qm", "first");
    const suites = await suitesAtRef("main", ["regressly"], repo);
    expect(suites.map((s) => [s.name.normalize("NFC"), s.prompt])).toEqual([["caf\u00e9 menu", "old {{q}}"]]);
  });

  it("reads prompt files at the same commit as the test files", async () => {
    const repo = await mkdtemp(join(tmpdir(), "regressly-ref-files-"));
    const git = (...args: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
    await git("init", "-q", "-b", "main");
    await mkdir(join(repo, "prompts"));
    await mkdir(join(repo, "regressly"));
    await writeFile(join(repo, "prompts/bot.md"), "old prompt {{q}}");
    await writeFile(join(repo, "regressly/bot.yaml"), "model: echo\nprompt: { file: ../prompts/bot.md }\ncases:\n  - vars: { q: x }\n    expect: [{ contains: x }]\n");
    await git("add", "-A");
    await git("commit", "-qm", "first");
    await writeFile(join(repo, "prompts/bot.md"), "new prompt {{q}}");

    const [suite] = await suitesAtRef("main", ["regressly"], repo);
    expect(suite.prompt).toBe("old prompt {{q}}");
  });

  it("reads tools kept in code at the same commit, so a renamed tool shows up in the comparison", async () => {
    const repo = await mkdtemp(join(tmpdir(), "regressly-ref-tools-"));
    const git = (...args: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
    const tools = (name: string) => `TOOLS = [{"name": "${name}", "input_schema": {"type": "object", "properties": {}}}]\n`;
    await git("init", "-q", "-b", "main");
    await mkdir(join(repo, "app"));
    await mkdir(join(repo, "regressly"));
    await writeFile(join(repo, "app/agent.py"), tools("get_order"));
    await writeFile(join(repo, "regressly/bot.yaml"), "model: echo\nprompt: \"{{q}}\"\ntools: { file: ../app/agent.py, name: TOOLS }\ncases:\n  - vars: { q: x }\n    expect: [{ contains: x }]\n");
    await git("add", "-A");
    await git("commit", "-qm", "first");
    await writeFile(join(repo, "app/agent.py"), tools("lookup_order"));

    const [suite] = await suitesAtRef("main", ["regressly"], repo);
    expect(suite.tools.map((t) => t.name)).toEqual(["get_order"]);
  });

  it("reads Python @tool functions and Pydantic tools at the same commit, so a changed parameter is compared", async () => {
    const repo = await mkdtemp(join(tmpdir(), "regressly-ref-pytools-"));
    const git = (...args: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
    const agent = (param: string, about: string) =>
      `from langchain_core.tools import tool\nfrom pydantic import BaseModel, Field\n\n\n@tool\ndef get_order(${param}: str) -> str:\n    """Look up an order."""\n\n\nclass HandOff(BaseModel):\n    """Pass the chat to a person."""\n    reason: str = Field(description="${about}")\n\n\nTOOLS = [get_order, HandOff]\n`;
    await git("init", "-q", "-b", "main");
    await mkdir(join(repo, "app"));
    await mkdir(join(repo, "regressly"));
    await writeFile(join(repo, "app/agent.py"), agent("order_id", "Why a person is needed"));
    await writeFile(join(repo, "regressly/bot.yaml"), "model: echo\nprompt: \"{{q}}\"\ntools: { file: ../app/agent.py, name: TOOLS }\ncases:\n  - vars: { q: x }\n    expect: [{ contains: x }]\n");
    await git("add", "-A");
    await git("commit", "-qm", "first");
    await writeFile(join(repo, "app/agent.py"), agent("id", "Short reason"));

    const [before] = await suitesAtRef("main", ["regressly"], repo);
    expect(before.tools.map((t) => Object.keys(t.schema.properties as object))).toEqual([["order_id"], ["reason"]]);
    const handOff = before.tools[1].schema.properties as Record<string, { description: string }>;
    expect(handOff.reason.description).toBe("Why a person is needed");
  });

  it("is not a commit outside a git repo", async () => {
    expect(await resolveRef("main", await mkdtemp(join(tmpdir(), "regressly-nogit-")))).toBeUndefined();
  });

  it("reads a hidden folder or a folder above when it is the one given, as a run on disk does", async () => {
    const repo = await mkdtemp(join(tmpdir(), "regressly-ref-hidden-"));
    const git = (...args: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
    await git("init", "-q", "-b", "main");
    await mkdir(join(repo, ".prompts/tests/.drafts"), { recursive: true });
    await mkdir(join(repo, "app"));
    await writeFile(join(repo, ".prompts/tests/bot.yaml"), suite("old"));
    await writeFile(join(repo, ".prompts/tests/.drafts/skip.yaml"), suite("draft"));
    await git("add", "-A");
    await git("commit", "-qm", "first");
    const files = async (path: string, cwd = repo) => (await suitesAtRef("main", [path], cwd)).map((s) => s.file);
    expect(await files(".prompts/tests")).toEqual([".prompts/tests/bot.yaml"]);
    expect(await files("./.prompts/tests/")).toEqual([".prompts/tests/bot.yaml"]);
    expect(await files(".prompts/tests/bot.yaml")).toEqual([".prompts/tests/bot.yaml"]);
    expect(await files("../.prompts/tests", join(repo, "app"))).toEqual(["../.prompts/tests/bot.yaml"]);
  });
});
