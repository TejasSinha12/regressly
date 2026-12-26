import { execFile } from "node:child_process";
import { access, mkdtemp, readdir, stat, utimes, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { cacheContents, cacheKey, fileCache, memoryCache } from "../src/cache.js";
import { providerFor, ProviderError, type Provider } from "../src/providers.js";
import { run } from "../src/run.js";
import { parseSuite } from "../src/suite.js";

const request = { system: "Be brief.", prompt: "Hi", temperature: 0, maxTokens: 100 };

describe("cache keys", () => {
  it("change when anything sent to the model changes", () => {
    const base = cacheKey("anthropic:claude-opus-5-5", request);
    expect(cacheKey("anthropic:claude-opus-5-5", { ...request })).toBe(base);
    expect(cacheKey("anthropic:claude-haiku-5-5", request)).not.toBe(base);
    expect(cacheKey("anthropic:claude-opus-5-5", { ...request, prompt: "Hi!" })).not.toBe(base);
    expect(cacheKey("anthropic:claude-opus-5-5", { ...request, system: undefined })).not.toBe(base);
    expect(cacheKey("anthropic:claude-opus-5-5", { ...request, effort: "low" })).not.toBe(base);
    expect(cacheKey("anthropic:claude-opus-5-5", { ...request, maxTokens: 50 })).not.toBe(base);
    expect(cacheKey("anthropic:claude-opus-5-5", request, 1)).not.toBe(base);
    expect(cacheKey("anthropic:claude-opus-5-5", { ...request, history: [] })).toBe(base);
    // tools, like history, only change the key when there are some
    const tool = { name: "get_order", schema: { type: "object" } };
    expect(cacheKey("anthropic:claude-opus-5-5", { ...request, tools: [] })).toBe(base);
    expect(cacheKey("anthropic:claude-opus-5-5", { ...request, tools: [tool] })).not.toBe(base);
    expect(cacheKey("anthropic:claude-opus-5-5", { ...request, tools: [{ ...tool, description: "Find an order" }] })).not.toBe(cacheKey("anthropic:claude-opus-5-5", { ...request, tools: [tool] }));
    const outputSchema = { name: "answer", schema: { type: "object" }, strict: true };
    expect(cacheKey("anthropic:claude-opus-5-5", { ...request, outputSchema })).not.toBe(base);
    const toolResults = [{ name: "get_order", input: {}, result: "shipped" }];
    expect(cacheKey("anthropic:claude-opus-5-5", { ...request, toolResults })).not.toBe(base);
    expect(cacheKey("anthropic:claude-opus-5-5", { ...request, toolResults: [{ ...toolResults[0], result: "lost" }] })).not.toBe(cacheKey("anthropic:claude-opus-5-5", { ...request, toolResults }));
    const history = [
      { role: "user" as const, content: "a" },
      { role: "assistant" as const, content: "b" },
    ];
    expect(cacheKey("anthropic:claude-opus-5-5", { ...request, history })).not.toBe(base);
    expect(cacheKey("anthropic:claude-opus-5-5", { ...request, history: [history[0], { ...history[1], content: "c" }] })).not.toBe(
      cacheKey("anthropic:claude-opus-5-5", { ...request, history }),
    );
  });
});

describe("file cache", () => {
  it("saves and reads answers, and treats a broken file as a miss", async () => {
    const dir = await mkdtemp(join(tmpdir(), "regressly-cache-"));
    const cache = fileCache(dir);
    const key = cacheKey("x", request);
    expect(await cache.get(key)).toBeUndefined();
    await cache.set(key, { text: "Hello", ms: 120, cost: 0.002 });
    expect(await fileCache(dir).get(key)).toEqual({ text: "Hello", ms: 120, cost: 0.002 });

    const broken = cacheKey("y", request);
    await mkdir(join(dir, broken.slice(0, 2)), { recursive: true });
    await writeFile(join(dir, broken.slice(0, 2), `${broken}.json`), "{not json");
    expect(await cache.get(broken)).toBeUndefined();
  });
});

describe("a cache that can't be written", () => {
  it("doesn't stop the run, and says so once", async () => {
    // a file where the cache folder should be: nothing can be created under it
    const blocked = join(await mkdtemp(join(tmpdir(), "regressly-cache-")), "file");
    await writeFile(blocked, "");
    const errors: string[] = [];
    const cache = fileCache(blocked, (error) => errors.push(error.message));
    const suite = parseSuite("model: x:y\nprompt: '{{q}}'\nexpect: [{ min-words: 1 }]\ncases: [{ vars: { q: a } }, { vars: { q: b } }]", "s.yaml");
    const result = await run([suite], { cache, providerFor: (id) => ({ id, complete: async (r) => ({ text: r.prompt, ms: 1 }) }) });
    expect(result.passed).toBe(2);
    expect(errors).toHaveLength(1);
  });
});

describe("run with a cache", () => {
  const suite = parseSuite("model: anthropic:claude-haiku-5-5\nprompt: '{{q}}'\ncases:\n  - vars: { q: a }\n    expect: [{ contains: a }]\n  - vars: { q: b }\n    expect: [{ contains: b }]\n", "s.yaml");

  it("calls the model once per unchanged case and keeps the original cost", async () => {
    let calls = 0;
    const fake = (spec: string): Provider => ({
      id: spec,
      async complete(r) {
        calls++;
        return { text: r.prompt, ms: 5, cost: 0.01 };
      },
    });
    const cache = memoryCache();
    const first = await run([suite], { providerFor: fake, cache });
    expect(calls).toBe(2);
    expect(first.cached).toBeUndefined();
    const second = await run([suite], { providerFor: fake, cache });
    expect(calls).toBe(2);
    expect(second.cached).toBe(2);
    expect(second.suites[0].cases.every((c) => c.cached && c.pass)).toBe(true);
    // the run still reports what it costs without the cache, so comparisons stay fair
    expect(second.cost).toBeCloseTo(0.02);
  });

  it("asks once when several cases send the same prompt at the same time", async () => {
    const same = parseSuite(`model: x:y\nprompt: hi\ncases:\n${[1, 2, 3, 4, 5].map((n) => `  - { name: c${n}, expect: [{ contains: h }] }`).join("\n")}`, "same.yaml");
    let calls = 0;
    let fail = false;
    const fake = (spec: string): Provider => ({
      id: spec,
      async complete(r) {
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (fail) throw new ProviderError("down");
        return { text: r.prompt, ms: 5, cost: 0.01 };
      },
    });
    const cache = fileCache(await mkdtemp(join(tmpdir(), "regressly-cache-")));
    const result = await run([same], { providerFor: fake, cache, concurrency: 5 });
    expect(result.passed).toBe(5);
    expect(calls).toBe(1);
    expect(result.cached).toBe(4);
    // a failed call is reported for every case that waited for it, and isn't kept
    fail = true;
    const other = memoryCache();
    const down = await run([same], { providerFor: fake, cache: other, concurrency: 5 });
    expect(down.suites[0].cases.map((c) => c.error)).toEqual(Array(5).fill("down"));
    fail = false;
    expect((await run([same], { providerFor: fake, cache: other })).passed).toBe(5);
  });

  it("keeps the answers of two servers apart, even for the same model name", async () => {
    const server = (name: string) => (async () => Response.json({ choices: [{ message: { content: `from ${name}` } }] })) as unknown as typeof fetch;
    const local = parseSuite("model: openai:local-model\nprompt: hi\ncases: [{ expect: [{ contains: from }] }]", "s.yaml");
    const cache = memoryCache();
    const answer = async (url: string, name: string) => {
      const result = await run([local], { cache, providerFor: (spec) => providerFor(spec, { OPENAI_BASE_URL: url }, server(name)) });
      return result.suites[0].cases[0].output;
    };
    expect(await answer("http://a/v1", "a")).toBe("from a");
    expect(await answer("http://b/v1", "b")).toBe("from b");
    // the same server, written with a slash at the end
    expect(await answer("http://a/v1/", "new a")).toBe("from a");
  });

  it("does not cache failed calls or the echo model", async () => {
    const cache = memoryCache();
    await run([suite], { model: "echo", cache });
    expect(cache.size()).toBe(0);
    const failing = (spec: string): Provider => ({
      id: spec,
      async complete() {
        throw new ProviderError("Claude API error 529: overloaded");
      },
    });
    const result = await run([suite], { providerFor: failing, cache });
    expect(result.suites[0].cases[0].error).toContain("overloaded");
    expect(cache.size()).toBe(0);
  });
});

describe("cleaning up the cache", () => {
  const key = (n: number) => String(n).repeat(64);
  const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);
  const answer = { text: "hello", ms: 1 };
  async function filled() {
    const home = await mkdtemp(join(tmpdir(), "regressly-cache-"));
    const dir = join(home, ".regressly", "cache");
    const cache = fileCache(dir);
    for (const n of [1, 2, 3]) await cache.set(key(n), answer);
    const file = (n: number) => join(dir, key(n).slice(0, 2), `${key(n)}.json`);
    await utimes(file(1), daysAgo(40), daysAgo(40));
    await utimes(file(2), daysAgo(40), daysAgo(40));
    return { home, dir, cache, file };
  }

  it("deletes what no run has used for a while; reading an answer counts as using it", async () => {
    const { dir, cache, file } = await filled();
    await cache.get(key(2));
    expect((await stat(file(2))).mtimeMs).toBeGreaterThan(daysAgo(1).getTime());
    expect(await cacheContents({ dir, unusedDays: 30, remove: true })).toEqual({ answers: 1, bytes: JSON.stringify(answer).length });
    expect(await cache.get(key(1))).toBeUndefined();
    expect(await cache.get(key(2))).toEqual(answer);
    expect((await cacheContents({ dir })).answers).toBe(2);
    // the emptied folder is gone too
    expect((await readdir(dir)).sort()).toEqual(["22", "33"]);
  });

  it("leaves files that are not its own alone, and removes what a stopped run left", async () => {
    const { dir } = await filled();
    await writeFile(join(dir, "11", "notes.txt"), "mine");
    await writeFile(join(dir, "11", `${key(1)}.json.123.0b1c-2d.tmp`), "half");
    await mkdir(join(dir, "other"));
    await writeFile(join(dir, "other", `${key(4)}.json`), "mine too");
    expect((await cacheContents({ dir, remove: true })).answers).toBe(3);
    expect((await readdir(dir)).sort()).toEqual(["11", "other"]);
    expect(await readdir(join(dir, "11"))).toEqual(["notes.txt"]);
    await access(join(dir, "other", `${key(4)}.json`));
  });

  it("regressly cache shows and clears them", async () => {
    const { home } = await filled();
    const cli = (...args: string[]) =>
      promisify(execFile)("node", [resolve("dist/cli.js"), "cache", ...args], { cwd: home }).then(
        (r) => r.stdout.trim(),
        (e: { code: number; stderr: string }) => `${e.code} ${e.stderr.trim()}`,
      );
    expect(await cli()).toBe("3 saved answers in .regressly/cache (69 bytes). Delete them with: regressly cache clear");
    expect(await cli("clear", "--unused", "30")).toBe("Deleted 2 saved answers not used for 30 days (46 bytes).");
    expect(await cli("clear", "--unused", "30")).toBe("Nothing to delete: no saved answer went unused for 30 days.");
    // asking for a clean-up the wrong way must not delete anything
    expect(await cli("--unused", "30")).toMatch(/^2 --unused goes with clear/);
    expect(await cli("clear", "--unused", "0")).toMatch(/^2 --unused takes a number of days/);
    expect(await cli("clear", "everything")).toMatch(/^2 Use: regressly cache/);
    expect(await cli("clear")).toBe("Deleted 1 saved answer (23 bytes).");
    expect(await cli()).toBe("No answers are saved yet.");
  });
});
